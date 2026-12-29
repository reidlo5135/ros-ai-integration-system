import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { RecordingService } from "../../dist/recording/recording.service.js";
import { Database } from "../../dist/storage/database.js";
import { MetricWriter } from "../../dist/storage/metric-writer.js";
import { parseConfig } from "../../dist/config.js";
import {
    fakeRecorder,
    LiveConnection,
    startServer,
    temporaryDirectory,
    type TestServer,
} from "../support.mts";

let server: TestServer | undefined;
const dataDir = temporaryDirectory();
afterEach(async () => {
    await server?.close();
    server = undefined;
    rmSync(dataDir, { recursive: true, force: true });
});

test("WebSocket 1001, SDK, recorder, storage, HTTP, database", async () => {
    server = await startServer({
        dataDir,
        recorder: { command: fakeRecorder() },
        writer: { flushIntervalMs: 60_000 }, // only the shutdown writes
    });
    const { app, client, sdks, url } = server;
    const { id } = await client.createSession();
    const live = await LiveConnection.open(url);
    await live.subscribe(id, [await client.topicId(id, app.get(Database) as never)]);
    const silent = await LiveConnection.open(url);
    const sdk = sdks[0]!;
    sdk.emit();

    const order: string[] = [];
    const watch = (target: object, method: string, name: string) => {
        const object = target as Record<string, (...args: unknown[]) => unknown>;
        const original = object[method]!.bind(target);
        object[method] = async (...args: unknown[]) => {
            order.push(name);
            const result = await original(...args);
            order.push(`${name} done`);
            return result;
        };
    };
    const refused: Promise<unknown>[] = [];
    sdk.beforeStop = () => {
        sdk.emit(); // the real SDK also delivers what is queued
        refused.push(
            client
                .raw("createSession", {
                    body: { robotId: "robot-1" },
                    headers: { "idempotency-key": "x" },
                })
                .then(({ status }) => status),
            LiveConnection.open(url).then(
                () => "open",
                (error: Error) => error.message,
            ),
        );
    };
    watch(sdk, "stop", "sdk");
    watch(app.get(RecordingService), "stop", "recorder");
    watch(app.get(MetricWriter), "flush", "flush");
    app.getHttpServer().once("close", () => order.push("http closed"));
    watch(app.get(Database), "onApplicationShutdown", "database");
    void Promise.all([live.closed, silent.closed]).then(() => order.push("clients closed"));

    await app.close();
    assert.equal((await live.closed).code, 1001);
    assert.equal((await silent.closed).code, 1001);
    assert.deepEqual(order.slice(0, 7), [
        "clients closed",
        "sdk",
        "sdk done",
        "recorder",
        "recorder done",
        "flush",
        "flush done",
    ]);
    assert.ok(order.indexOf("http closed") > order.lastIndexOf("flush done"), order.join());
    assert.ok(order.indexOf("database") > order.indexOf("http closed"), order.join());
    const [create, connect] = await Promise.all(refused);
    assert.equal(create, 503);
    assert.match(String(connect), /503/);

    const db = new Database(parseConfig({ dataDir }));
    const one = (sql: string) => Object.values(db.get(sql)!)[0];
    assert.equal(one("SELECT state FROM sessions"), "STOPPED");
    assert.equal(one("SELECT state FROM recordings"), "READY");
    assert.equal(one("SELECT state FROM jobs"), "SUCCEEDED");
    assert.equal(one("SELECT count(*) FROM metric_samples"), 26n);
    db.close();
});

test("no session starts while the clients are being closed", async () => {
    server = await startServer({ dataDir });
    const { app, client, sdks, url } = server;
    const stuck = await LiveConnection.open(url);
    stuck.socket.pause(); // never answers the close, so the server gives up after a second
    const closing = app.close();
    const { status } = await client.raw("createSession", {
        body: { robotId: "robot-1" },
        headers: { "idempotency-key": "x" },
    });
    assert.equal(status, 503);
    await closing;
    assert.equal(sdks.length, 0);
    stuck.socket.resume();
});

const MAIN = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

function runMain(env: NodeJS.ProcessEnv) {
    const child = spawn(process.execPath, [MAIN], {
        env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", RAIS_DATA_DIR: dataDir, ...env },
        stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    const exit = new Promise<number | string | null>((resolve) =>
        child.once("exit", (code, signal) => resolve(signal ?? code)),
    );
    return { child, exit, output: () => output };
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
    test(`the process ends with code 0 after ${signal}`, async () => {
        const main = runMain({ RAIS_PORT: "0" });
        await new Promise<void>((resolve) => {
            main.child.stdout.on("data", () => main.output().includes("Listening") && resolve());
            void main.exit.then(() => resolve());
        });
        main.child.kill(signal);
        assert.equal(await main.exit, 0, main.output());
    });
}

test("a start that fails ends with code 1 and the reason", async () => {
    const blocker = createServer().listen(0, "127.0.0.1");
    await new Promise((resolve) => blocker.once("listening", resolve));
    const main = runMain({ RAIS_PORT: String((blocker.address() as AddressInfo).port) });
    assert.equal(await main.exit, 1);
    assert.match(main.output(), /did not start.*EADDRINUSE/);
    blocker.close();

    const file = join(temporaryDirectory(), "config.json");
    writeFileSync(file, JSON.stringify({ robots: [{ id: "x" }] }));
    const bad = runMain({ RAIS_CONFIG: file });
    assert.equal(await bad.exit, 1);
    assert.match(bad.output(), /Invalid server configuration/);
});
