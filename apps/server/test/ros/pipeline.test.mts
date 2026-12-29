// The built server as a process of its own, with the real @rais/sdk, "ros2 bag record" and the
// Nav2 monitor. Run with "npm run test:ros".
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ServerConfigInput } from "../../dist/config.js";
import {
    Client,
    EVERYTHING,
    LiveConnection,
    fixture,
    temporaryDirectory,
    until,
} from "../support.mts";

const domainId = Number(process.env.RAIS_TEST_DOMAIN_ID ?? 77);
const env = {
    ...process.env,
    ROS_DOMAIN_ID: String(domainId),
    ROS_AUTOMATIC_DISCOVERY_RANGE: "LOCALHOST",
    FORCE_COLOR: "0",
    NO_COLOR: "1",
};
// The SDK and the recorder of the server read this from the environment as well.
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const MAIN = fileURLToPath(new URL("../../dist/main.js", import.meta.url));
const PUBLISHER = join(ROOT, "build/colcon/rais/runtime/odometry_publisher");
const TOPIC = "/rais_test/odom";
const STATUS = "/navigate_to_pose/_action/status";

const helpers: ChildProcess[] = [];
let dataDir: string;
let server: Awaited<ReturnType<typeof startServer>> | undefined;

beforeEach(() => {
    dataDir = temporaryDirectory();
});

afterEach(async () => {
    if (server && server.child.exitCode === null && server.child.signalCode === null) {
        server.child.kill("SIGTERM");
        await server.exit;
    }
    server = undefined;
    // They end when stdin closes. SIGKILL would leave shared memory of Fast DDS behind.
    await Promise.all(
        helpers.splice(0).map((child) => {
            const exit = new Promise((resolve) => child.once("exit", resolve));
            child.stdin!.end();
            return child.exitCode === null ? exit : undefined;
        }),
    );
    rmSync(dataDir, { recursive: true, force: true });
});

after(() => console.log(`RMW: ${process.env.RMW_IMPLEMENTATION ?? "default"}, domain ${domainId}`));

function publisher(periodUs = 20_000): ChildProcess {
    const child = spawn(PUBLISHER, [TOPIC, String(periodUs), "reliable"], {
        env,
        stdio: ["pipe", "ignore", "inherit"],
    });
    helpers.push(child);
    return child;
}

async function startServer(input: ServerConfigInput = {}, nav2?: object) {
    const file = join(dataDir, "config.json");
    writeFileSync(
        file,
        JSON.stringify({
            port: 0,
            dataDir,
            robots: [
                {
                    id: "robot-1",
                    displayName: "Robot 1",
                    connection: {
                        id: "profile-1",
                        domainId,
                        odometry: { topic: TOPIC, sourceClock: "system" },
                        ...(nav2 ? { nav2 } : {}),
                    },
                },
            ],
            ...input,
        }),
    );
    const child = spawn(process.execPath, [MAIN], {
        env: { ...env, RAIS_CONFIG: file },
        stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
        child.once("exit", (code, signal) => resolve({ code, signal })),
    );
    const listening = () => /Listening on (\S+)/.exec(output)?.[1];
    await until("the server", () => {
        assert.equal(child.exitCode, null, output);
        return listening();
    });
    const url = listening()!;
    return { child, exit, url, client: new Client(url), output: () => output };
}

/** Rows of a server that has ended. */
function rows(sql: string): Record<string, unknown>[] {
    const db = new DatabaseSync(join(dataDir, "rais.sqlite"), { readOnly: true });
    try {
        return db.prepare(sql).all();
    } finally {
        db.close();
    }
}

function countBag(recordingId: string): { counts: Record<string, number>; frames: string[] } {
    const path = join(dataDir, "recordings", recordingId);
    const output = execFileSync("python3", [fixture("count_bag.py"), path], { env });
    return JSON.parse(String(output));
}

async function odometryTopic(client: Client, sessionId: string): Promise<string> {
    const query = { ...EVERYTHING, limit: 1 };
    const read = () => client.call("listTelemetry", { params: { sessionId }, query });
    await until("telemetry in SQLite", async () => (await read()).items.length > 0);
    return (await read()).items[0]!.topicId;
}

/** The recorder finds the publisher by itself, with Fast DDS seconds after the SDK. */
async function recorderSubscribed(): Promise<void> {
    const logs = join(dataDir, "recordings", "logs");
    const subscribed = `Subscribed to topic '${TOPIC}'`;
    await until("the recorder to subscribe", () =>
        readdirSync(logs).some((name) =>
            readFileSync(join(logs, name), "utf8").includes(subscribed),
        ),
    );
}

const isAlive = (pid: number) => existsSync(`/proc/${pid}`);

test("one session: SDK, SQLite, WebSocket, MCAP, stop", async () => {
    server = await startServer();
    const { client, url } = server;
    const session = await client.createSession();
    publisher();
    const topicId = await odometryTopic(client, session.id);
    const live = await LiveConnection.open(url);
    assert.equal((await live.subscribe(session.id, [topicId])).type, "subscribed");
    await recorderSubscribed();
    const before = live.of("telemetry").length;
    await until("live samples", () => live.of("telemetry").length >= before + 13 * 50);
    const robot = await client.call("getRobot", { params: { robotId: "robot-1" } });
    assert.equal(robot.connectionState, "ONLINE");

    const stopped = await client.stopSession(session.id);
    assert.equal(stopped.state, "STOPPED", stopped.lastError ?? "");
    assert.deepEqual(stopped.loss, { nativeDropped: 0, nativeRejected: 0, writerDropped: 0 });
    assert.equal((await live.closed).code, 1000);
    assert.equal(live.of("gap").length, 0);

    // The fixture sends (n, NaN, +Inf) as the n-th position.
    const read = async (metric: string) =>
        client.call("listTelemetry", {
            params: { sessionId: session.id },
            query: { ...EVERYTHING, metric, limit: 500 },
        });
    const x = (await read("position.x")).items;
    assert.ok(x.length >= 50);
    assert.deepEqual(
        x.map(({ native }) => native!.sequence),
        x.map((_, i) => i + 1),
    );
    for (const { reading, sourceTime } of x) assert.equal(reading.value, sourceTime!.sec);
    const y = (await read("position.y")).items;
    assert.ok(y.every(({ reading }) => reading.quality === "NON_FINITE"));
    // What the client saw live is what SQLite has.
    const stored = new Map(x.map((item) => [item.native!.sequence, item.receivedUnixNs]));
    const seen = live.of("telemetry").filter(({ sample }) => sample.metric === "position.x");
    for (const { sample } of seen) {
        assert.equal(stored.get(sample.native!.sequence), sample.receivedUnixNs);
    }

    const { items } = await client.call("listRecordings", { query: { sessionId: session.id } });
    const [recording] = items;
    assert.equal(recording!.state, "READY", recording!.loss.evidence.join("; "));
    assert.deepEqual(recording!.topicIds, [topicId]);
    const bag = countBag(recording!.id);
    assert.ok(bag.counts[TOPIC]! > 40, JSON.stringify(bag));
    assert.deepEqual(bag.frames, ["base_link"]);
    assert.ok(recording!.loss.evidence.includes(`The bag has ${bag.counts[TOPIC]} messages`));
    const [job] = (await client.call("listJobs")).items;
    assert.deepEqual([job!.state, job!.exitCode], ["SUCCEEDED", 0]);

    // The process can go on with another session.
    const next = await client.createSession();
    await odometryTopic(client, next.id);
    assert.equal((await client.stopSession(next.id)).state, "STOPPED");
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
    test(`${signal} while a session is running`, async () => {
        server = await startServer();
        const { client, url, child, exit, output } = server;
        const session = await client.createSession();
        publisher(5_000);
        const topicId = await odometryTopic(client, session.id);
        const live = await LiveConnection.open(url);
        await live.subscribe(session.id, [topicId]);
        await recorderSubscribed();
        const before = live.of("telemetry").length;
        await until("live samples", () => live.of("telemetry").length > before + 13 * 50);
        child.kill(signal);
        assert.equal((await live.closed).code, 1001);
        assert.deepEqual(await exit, { code: 0, signal: null }, output());
        assert.doesNotMatch(output(), /ERROR/);

        assert.deepEqual(
            { ...rows("SELECT state, last_error, writer_dropped FROM sessions")[0] },
            {
                state: "STOPPED",
                last_error: null,
                writer_dropped: 0,
            },
        );
        const [{ metrics, last }] = rows(
            "SELECT count(*) AS metrics, max(native_sequence) AS last FROM metric_samples",
        ) as [{ metrics: number; last: number }];
        assert.equal(metrics, last * 13); // everything the SDK delivered was written
        const [recording] = rows("SELECT id, state FROM recordings");
        assert.equal(recording!.state, "READY");
        assert.ok(countBag(recording!.id as string).counts[TOPIC]! > 0);
        const [job] = rows("SELECT pid, state FROM jobs");
        assert.equal(job!.state, "SUCCEEDED");
        assert.equal(isAlive(job!.pid as number), false);
    });
}

test("after SIGKILL the next server ends the recorder and keeps the bag", async () => {
    server = await startServer();
    const session = await server.client.createSession();
    publisher();
    await odometryTopic(server.client, session.id);
    const mcap = () => {
        const [recording] = rows("SELECT id FROM recordings");
        const path = join(dataDir, "recordings", ".partial", recording!.id as string);
        return existsSync(path);
    };
    await until("the bag", mcap);
    await recorderSubscribed();
    await new Promise((resolve) => setTimeout(resolve, 500));
    server.child.kill("SIGKILL");
    await server.exit;
    const pid = rows("SELECT pid FROM jobs")[0]!.pid as number;
    assert.ok(isAlive(pid), "the recorder goes on without the server");

    server = await startServer();
    const { client } = server;
    assert.equal(isAlive(pid), false);
    const old = await client.call("getSession", { params: { sessionId: session.id } });
    assert.equal(old.state, "FAILED");
    const [recording] = (await client.call("listRecordings")).items;
    assert.equal(recording!.state, "READY", recording!.loss.evidence.join("; "));
    assert.equal(recording!.loss.completeness, "PARTIAL");
    assert.ok(countBag(recording!.id).counts[TOPIC]! > 0);
    const next = await client.createSession();
    assert.equal((await client.stopSession(next.id)).state, "STOPPED");
});

test("an aborted NavigateToPose goal gives a bundle", async () => {
    const nav2 = spawn("python3", [fixture("fake_nav2.py")], {
        env,
        stdio: ["pipe", "pipe", "inherit"],
    });
    helpers.push(nav2);
    let said = "";
    nav2.stdout.on("data", (data) => (said += data));
    const goal = async (outcome: "abort" | "succeed") => {
        const before = said.length;
        nav2.stdin.write(`${outcome}\n`);
        await until(outcome, () => said.slice(before).includes("done"));
        return /done (\w+)/.exec(said.slice(before))![1]!;
    };
    await until("the action server", () => said.includes("ready"), 20_000);
    await goal("abort"); // before the session, so it is none of its business

    server = await startServer(
        { blackbox: { preWindowMs: 1_000, postWindowMs: 500 } },
        {
            actionStatusTopics: [STATUS],
            scanTopic: "/rais_test/scan",
            parameterNodes: ["/controller_server", "/not_there"],
        },
    );
    const { client } = server;
    const { id: sessionId } = await client.createSession();
    publisher();
    await odometryTopic(client, sessionId);
    const statusCount = () =>
        client.call("listSessionBlackbox", { params: { sessionId } }).then(({ items }) => items);
    // The monitor has seen the old abort once it counts scans; then the window has to fill up.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    assert.deepEqual(await statusCount(), []);
    await goal("succeed");
    const goalId = await goal("abort");
    await until("one bundle that is complete", async () => {
        const items = await statusCount();
        return items.length === 1 && items[0]!.state !== "CAPTURING";
    });
    const [bundle] = await statusCount();
    const source = (kind: string) => bundle!.sources.find((entry) => entry.kind === kind)!;
    const issues = bundle!.issues.join("; ");
    assert.equal(source("odom").completeness, "COMPLETE", issues);
    assert.ok(source("odom").sampleCount > 50);
    assert.equal(source("scan").completeness, "COMPLETE", issues);
    assert.ok(source("scan").sampleCount > 15);
    assert.equal(source("nav2_status").completeness, "COMPLETE", issues);
    assert.equal(source("costmap").completeness, "MISSING");
    assert.equal(bundle!.state, "PARTIAL");
    assert.ok(bundle!.issues.includes("Parameters of /not_there: no answer in time"), issues);
    const [parameters] = bundle!.parameterSnapshots;
    assert.equal(parameters!.nodeName, "/controller_server");
    assert.equal(parameters!.values["FollowPath.max_vel_x"], 0.26);
    assert.equal(parameters!.values.limit, "inf");

    const events = await client.call("listEvents", {
        params: { sessionId },
        query: { ...EVERYTHING, kind: "nav2.abort" },
    });
    assert.deepEqual(
        events.items.map(({ details }) => details),
        [{ goalId }],
    );
    await client.stopSession(sessionId);
    const { items } = await client.call("listRecordings");
    assert.deepEqual(
        items.map(({ id, state }) => ({ id, state })),
        [{ id: bundle!.recordingIds[0], state: "READY" }],
    );
    const { counts } = countBag(items[0]!.id);
    assert.ok(counts[STATUS]! > 0 && counts["/rais_test/scan"]! > 0, JSON.stringify(counts));
    const snapshot = readFileSync(join(dataDir, "blackbox", `${bundle!.id}.jsonl`), "utf8");
    assert.ok(snapshot.includes(goalId));
});
