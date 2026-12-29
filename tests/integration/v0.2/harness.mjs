import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
    LIVE_WS_PATH,
    LiveServerMessageSchema,
    REST_API_PREFIX,
    REST_ROUTES,
} from "@rais/contracts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
export const domainId = Number(process.env.RAIS_TEST_DOMAIN_ID ?? 109);
assert.ok(Number.isInteger(domainId) && domainId >= 0 && domainId <= 232);
const env = {
    ...process.env,
    ROS_DOMAIN_ID: String(domainId),
    ROS_AUTOMATIC_DISCOVERY_RANGE: "LOCALHOST",
    ROS_STATIC_PEERS: "",
    FORCE_COLOR: "0",
    NO_COLOR: "1",
};

export const TOPIC = "/odom";
const features = [
    "@rais/feature-amr",
    fileURLToPath(import.meta.resolve("@rais/feature-vehicle-ackermann/manifest.json")),
];
const robots = ["amr", "vehicle-ackermann"].map((featureId) => ({
    id: featureId,
    displayName: featureId,
    featureId,
    connection: {
        id: `profile-${featureId}`,
        domainId,
        odometry: { topic: TOPIC, sourceClock: "system" },
    },
}));

export async function until(description, check, timeoutMs = 15_000) {
    const deadline = performance.now() + timeoutMs;
    do {
        const result = await check();
        if (result) return result;
        await sleep(25);
    } while (performance.now() < deadline);
    assert.fail(`Timed out waiting for ${description}`);
}

function launch(command, args, options) {
    const child = spawn(command, args, options);
    let output = "";
    const append = (chunk) => {
        output = (output + chunk).slice(-40_000);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", append);
    let result;
    child.once("close", (code, signal) => {
        result = { code, signal };
    });
    return {
        child,
        output: () => output,
        result: () => result,
        wait: () => until(`${command} to exit`, () => result),
        async close(signal) {
            if (result) return;
            if (signal) child.kill(signal);
            else child.stdin?.end();
            try {
                await this.wait();
            } catch (error) {
                child.kill("SIGKILL");
                await this.wait();
                throw error;
            }
        },
    };
}

export function ownsRecorder(pid, partialPath) {
    try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(partialPath);
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ESRCH") return false;
        throw error;
    }
}

export function harness(t, overrides = {}) {
    const dataDir = mkdtempSync(join(tmpdir(), "rais-v02-e2e-"));
    const config = join(dataDir, "config.json");
    writeFileSync(config, JSON.stringify({ robots, features, ...overrides }));
    const servers = [];
    const publishers = [];
    const orphans = new Map();
    const sockets = [];

    t.after(async () => {
        try {
            for (const socket of sockets) socket.close();
            const results = await Promise.allSettled(
                servers.map((server) => server.close("SIGTERM")),
            );
            for (const [pid, path] of orphans) {
                if (!ownsRecorder(pid, path)) continue;
                process.kill(pid, "SIGINT");
                await until("the owned recorder to exit", () => !ownsRecorder(pid, path));
            }
            const failure = results.find(({ status }) => status === "rejected");
            if (failure) throw failure.reason;
        } finally {
            await Promise.all(publishers.map((publisher) => publisher.close()));
            rmSync(dataDir, { recursive: true, force: true });
        }
    });

    return {
        dataDir,
        dbPath: join(dataDir, "rais.sqlite"),
        async start() {
            const server = launch(process.execPath, [join(root, "apps/server/dist/main.js")], {
                env: {
                    ...env,
                    RAIS_CONFIG: config,
                    RAIS_DATA_DIR: dataDir,
                    RAIS_HOST: "127.0.0.1",
                    RAIS_PORT: "0",
                },
                stdio: ["ignore", "pipe", "pipe"],
            });
            servers.push(server);
            const url = await until("the server to listen", () => {
                assert.equal(server.result(), undefined, server.output());
                return /Listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(server.output())?.[1];
            });
            return { ...server, ...http(url), url };
        },
        publish(hz = 50) {
            const publisher = launch(
                join(root, "build/colcon/rais/runtime/odometry_publisher"),
                [TOPIC, String(1_000_000 / hz), "reliable"],
                { env, stdio: ["pipe", "ignore", "pipe"] },
            );
            publishers.push(publisher);
            return publisher;
        },
        async live(url, sessionId, topicId, { collect = true } = {}) {
            const socket = new WebSocket(url.replace("http:", "ws:") + LIVE_WS_PATH);
            sockets.push(socket);
            const messages = [];
            let subscribed;
            let failure;
            let closed;
            socket.addEventListener("close", ({ code }) => {
                closed = { code };
            });
            socket.addEventListener("error", () => {
                failure ??= new Error("WebSocket error");
            });
            socket.addEventListener("message", ({ data }) => {
                try {
                    if (subscribed && !collect) return;
                    const message = LiveServerMessageSchema.parse(JSON.parse(data));
                    if (message.type === "subscribed") subscribed = message;
                    if (collect) messages.push(message);
                } catch (error) {
                    failure ??= error;
                }
            });
            function healthy() {
                if (failure) throw failure;
                assert.equal(closed, undefined, "WebSocket closed before the expected message");
            }
            await until("WebSocket to connect", () => {
                healthy();
                return socket.readyState === WebSocket.OPEN;
            });
            const requestId = "e2e-subscribe";
            socket.send(
                JSON.stringify({
                    schemaVersion: 1,
                    type: "subscribe",
                    requestId,
                    sessionId,
                    topicIds: [topicId],
                }),
            );
            await until("WebSocket subscription", () => {
                healthy();
                return subscribed;
            });
            assert.deepEqual(
                [subscribed.sessionId, subscribed.topicIds, subscribed.requestId],
                [sessionId, [topicId], requestId],
            );
            return {
                samples: (metric) => {
                    if (failure) throw failure;
                    return messages
                        .filter((m) => m.type === "telemetry" && m.sample.metric === metric)
                        .map((m) => m.sample);
                },
                gaps: () => messages.filter((m) => m.type === "gap"),
                closed: () => until("WebSocket close frame", () => closed),
                close: () => socket.close(),
            };
        },
        row(sql, ...params) {
            const db = new DatabaseSync(join(dataDir, "rais.sqlite"), { readOnly: true });
            try {
                return db.prepare(sql).get(...params);
            } finally {
                db.close();
            }
        },
        async recorder(server, sessionId) {
            const {
                items: [recording],
            } = await server.call("listSessionRecordings", { params: { sessionId } });
            assert.equal(recording?.state, "RECORDING", server.output());
            const log = join(dataDir, "recordings", "logs", `${recording.id}.log`);
            const pid = this.row("SELECT pid FROM jobs WHERE id = ?", recording.jobId)?.pid;
            const partialPath = join(dataDir, "recordings", ".partial", recording.id);
            assert.ok(Number.isInteger(pid) && pid > 1);
            assert.ok(
                ownsRecorder(pid, partialPath),
                "expected the session's recorder command line",
            );
            orphans.set(pid, partialPath);
            await until("MCAP recorder to discover Odometry", () => {
                try {
                    return readFileSync(log, "utf8").includes(`Subscribed to topic '${TOPIC}'`);
                } catch (error) {
                    if (error.code !== "ENOENT") throw error;
                    return false;
                }
            });
            return { recording, pid, partialPath };
        },
        countBag(recordingId) {
            const helper = join(root, "apps/server/test/fixtures/count_bag.py");
            return JSON.parse(
                execFileSync("python3", [helper, join(dataDir, "recordings", recordingId)], {
                    env,
                    encoding: "utf8",
                    timeout: 10_000,
                }),
            );
        },
    };
}

function http(base) {
    async function raw(path, { method = "GET", headers, body } = {}) {
        const response = await fetch(new URL(path, base), {
            method,
            headers: { "content-type": "application/json", ...headers },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
        });
        return { status: response.status, body: await response.json() };
    }
    async function call(name, { params, query, body, headers } = {}) {
        const route = REST_ROUTES[name];
        const path = route.path.replace(/\{(\w+)\}/g, (_, key) => encodeURIComponent(params[key]));
        const qs = new URLSearchParams(query).toString();
        const result = await raw(`${REST_API_PREFIX}${path}${qs ? `?${qs}` : ""}`, {
            method: route.method,
            body,
            headers,
        });
        assert.equal(result.status, route.status, JSON.stringify(result.body));
        return route.response.parse(result.body);
    }
    async function diagnostics(path = "/internal/v1/diagnostics", options) {
        const result = await raw(path, options);
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return result.body;
    }
    return {
        raw,
        call,
        diagnostics,
        createSession: (robotId = "amr") =>
            call("createSession", {
                body: { robotId },
                headers: { "idempotency-key": crypto.randomUUID() },
            }),
        stopSession: (sessionId) => call("stopSession", { params: { sessionId } }),
    };
}
