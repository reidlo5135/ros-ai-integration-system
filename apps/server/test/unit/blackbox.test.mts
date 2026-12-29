import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import type { AbortBlackboxBundle } from "@rais/contracts";
import { TimeWindowBuffer } from "../../dist/blackbox/time-window-buffer.js";
import { parseConfig } from "../../dist/config.js";
import { Database } from "../../dist/storage/database.js";
import {
    EVERYTHING,
    ROBOT,
    fakeRecorder,
    fixture,
    startServer,
    temporaryDirectory,
    until,
    type TestServer,
} from "../support.mts";

describe("time window buffer", () => {
    const item = (t: bigint, bytes = 1) => ({ receivedUnixNs: t, bytes });

    test("keeps the window", () => {
        const buffer = new TimeWindowBuffer(10n, 1_000);
        for (let t = 0n; t <= 5_000n; t++) buffer.push(item(t));
        assert.equal(buffer.length, 11);
        assert.equal(buffer.bytes, 11);
        const { items, truncated } = buffer.slice(4_995n, 5_000n);
        assert.deepEqual(
            items.map(({ receivedUnixNs }) => receivedUnixNs),
            [4995n, 4996n, 4997n, 4998n, 4999n],
        );
        assert.equal(truncated, false);
    });

    test("the byte limit wins, and tells so only where data is missing", () => {
        const buffer = new TimeWindowBuffer(100n, 30);
        for (let t = 0n; t < 10n; t++) buffer.push(item(t, 10));
        assert.equal(buffer.length, 3);
        assert.equal(buffer.slice(0n, 100n).truncated, true);
        assert.equal(buffer.slice(7n, 100n).truncated, false);
        buffer.push(item(10n, 31));
        assert.equal(buffer.length, 0);
    });
});

let server: TestServer;
afterEach(() => server?.close());

const MANUAL = { controlTrigger: true, preWindowMs: 200, postWindowMs: 100 };

async function abort(sessionId: string, body: object = {}) {
    const response = await fetch(`${server.url}/internal/v1/sessions/${sessionId}/nav2-abort`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
}

async function finished(bundleId: string): Promise<AbortBlackboxBundle> {
    const get = () => server.client.call("getBlackbox", { params: { bundleId } });
    await until("the bundle", async () => (await get()).state !== "CAPTURING");
    return get();
}

const source = (bundle: AbortBlackboxBundle, kind: string) =>
    bundle.sources.find((entry) => entry.kind === kind)!;

const snapshot = (id: string) =>
    readFileSync(join(server.config.dataDir, "blackbox", `${id}.jsonl`), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));

/** Sends odometry all the time, as a robot would. */
function stream(): () => void {
    const timer = setInterval(() => server.sdks[0]!.emit(), 5);
    return () => clearInterval(timer);
}

describe("bundles", () => {
    test("the controlled trigger stores the time before and after", async () => {
        server = await startServer({ blackbox: MANUAL, recorder: { command: fakeRecorder() } });
        const { id: sessionId } = await server.client.createSession();
        const end = stream();
        await until("the window", () => server.sdks[0]!.received > 60);
        const answer = await abort(sessionId, { reason: "drill" });
        assert.equal(answer.status, 202);
        const [bundleId] = answer.body.bundleIds;
        const bundle = await finished(bundleId);
        end();

        const time = BigInt(bundle.trigger.receivedUnixNs);
        assert.equal(bundle.trigger.eventId, answer.body.eventId);
        assert.equal(bundle.trigger.ruleId, "default");
        assert.equal(BigInt(bundle.requestedRange.from), time - 200_000_000n);
        assert.equal(BigInt(bundle.requestedRange.to), time + 100_000_000n);
        const odom = source(bundle, "odom");
        assert.equal(odom.completeness, "COMPLETE");
        assert.ok(odom.sampleCount > 20);
        assert.ok(BigInt(odom.coverage!.from) < time && time < BigInt(odom.coverage!.to));
        assert.equal(bundle.state, "PARTIAL"); // the other sources are not there
        assert.equal(source(bundle, "scan").completeness, "MISSING");
        assert.ok(bundle.issues.includes("scan is not observed"));
        assert.equal(bundle.recordingIds.length, 1);

        const lines = snapshot(bundleId);
        assert.equal(lines.filter(({ kind }) => kind === "odom").length, odom.sampleCount);
        assert.equal(lines.at(-1).data.details.reason, "drill");
        assert.equal(lines[0].data.position.y, "NaN");
        assert.ok(!("receivedMonoNs" in lines[0].data));

        const list = { params: { sessionId } };
        assert.deepEqual((await server.client.call("listSessionBlackbox", list)).items, [bundle]);
        assert.deepEqual((await server.client.call("listBlackbox")).items, [bundle]);
        const ready = await server.client.call("listBlackbox", { query: { state: "READY" } });
        assert.deepEqual(ready.items, []);
        const missing = await server.client.raw("getBlackbox", { params: { bundleId: "no" } });
        assert.equal(missing.status, 404);
    });

    test("a session that ends early still completes its bundles", async () => {
        server = await startServer({ blackbox: { ...MANUAL, postWindowMs: 60_000 } });
        const { id } = await server.client.createSession();
        server.sdks[0]!.emit();
        const { bundleIds } = (await abort(id)).body;
        await server.client.stopSession(id);
        const bundle = await server.client.call("getBlackbox", {
            params: { bundleId: bundleIds[0] },
        });
        assert.equal(bundle.state, "PARTIAL");
        assert.equal(source(bundle, "odom").completeness, "PARTIAL");
        assert.ok(bundle.issues.some((issue) => issue.includes("session ended")));
        assert.equal((await abort(id)).status, 409);
    });

    test("samples that the SDK lost make odometry PARTIAL", async () => {
        server = await startServer({ blackbox: MANUAL });
        const { id } = await server.client.createSession();
        await new Promise((resolve) => setTimeout(resolve, 210));
        server.sdks[0]!.emit();
        server.sdks[0]!.received += 5;
        server.sdks[0]!.emit();
        const bundle = await finished((await abort(id)).body.bundleIds[0]);
        assert.equal(source(bundle, "odom").completeness, "PARTIAL");
        assert.ok(bundle.issues.includes("odom lost samples"), bundle.issues.join());
    });

    test("limits: bytes per bundle, and bundles at a time", async () => {
        server = await startServer({ blackbox: { ...MANUAL, maxBufferBytes: 7_500 } });
        const { id } = await server.client.createSession();
        for (let i = 0; i < 50; i++) server.sdks[0]!.emit();
        const answers = [];
        for (let i = 0; i < 17; i++) answers.push((await abort(id)).body.bundleIds[0]);
        const first = await finished(answers[0]);
        assert.equal(source(first, "odom").sampleCount, 10);
        assert.ok(first.issues.includes("Limited to 7500 bytes"));
        const last = await finished(answers[16]);
        assert.equal(last.state, "FAILED");
        assert.match(last.issues[0]!, /at the same time/);
        const events = await server.client.call("listEvents", {
            params: { sessionId: id },
            query: { ...EVERYTHING, kind: "nav2.abort" },
        });
        assert.equal(events.items.length, 17);
    });

    test("without data there is nothing to keep, and the trigger is off by default", async () => {
        server = await startServer({ blackbox: MANUAL });
        const { id } = await server.client.createSession();
        const bundle = await finished((await abort(id)).body.bundleIds[0]);
        assert.equal(bundle.state, "FAILED");
        assert.equal(bundle.observedRange, null);
        assert.equal((await abort("unknown")).status, 404);
        assert.equal((await abort(id, { other: 1 })).status, 400);
        await server.close();
        server = await startServer();
        const next = await server.client.createSession();
        assert.equal((await abort(next.id)).status, 403);
    });
});

describe("the Nav2 monitor", () => {
    const now = () => String(BigInt(Date.now()) * 1_000_000n);
    let control: string;

    async function start(nav2: object) {
        const directory = temporaryDirectory();
        control = join(directory, "control");
        server = await startServer({
            recorder: { command: fakeRecorder() },
            blackbox: {
                preWindowMs: 200,
                postWindowMs: 100,
                monitorCommand: [process.execPath, fixture("fake-monitor.mjs"), control],
            },
            robots: [{ ...ROBOT, connection: { ...ROBOT.connection, nav2 } }],
        });
        return server.client.createSession();
    }
    const say = (message: object | "exit") =>
        appendFileSync(control, `${message === "exit" ? message : JSON.stringify(message)}\n`);

    test("an abort with every source gives a READY bundle with parameters", async () => {
        const topic = "/navigate_to_pose/_action/status";
        const { id: sessionId } = await start({
            scanTopic: "/scan",
            tfTopic: "/tf",
            costmapTopic: "/costmap",
            parameterNodes: ["/controller_server"],
        });
        const end = stream();
        const observe = setInterval(() => {
            const counts = ["scan", "tf", "costmap"].map((kind) => ({ kind, t: [now()] }));
            say({ type: "observed", counts });
        }, 10);
        await until("the window", () => server.sdks[0]!.received > 120);
        say({ type: "status", topic, t: now(), aborted: ["goal-1"] });
        const list = () => server.client.call("listSessionBlackbox", { params: { sessionId } });
        await until("a bundle", async () => (await list()).items.length === 1);
        const bundle = await finished((await list()).items[0]!.id);
        end();
        clearInterval(observe);
        assert.deepEqual(bundle.issues, []);
        assert.equal(bundle.state, "READY");
        assert.ok(bundle.sources.every(({ topicId }) => topicId !== null));
        const [parameters] = bundle.parameterSnapshots;
        assert.equal(parameters!.nodeName, "/controller_server");
        assert.deepEqual(parameters!.values, {
            "FollowPath.max_vel_x": 0.5,
            big: "9007199254740993",
        });
        const events = await server.client.call("listEvents", {
            params: { sessionId },
            query: { ...EVERYTHING, kind: "nav2.abort" },
        });
        assert.deepEqual(events.items[0]!.details, { goalId: "goal-1" });
        assert.equal(events.items[0]!.topicId, source(bundle, "nav2_status").topicId);
    });

    test("nodes that do not answer and a monitor that ends are issues", async () => {
        const { id: sessionId } = await start({ parameterNodes: ["/a", "/b"] });
        server.sdks[0]!.emit();
        say({
            type: "status",
            topic: "/navigate_to_pose/_action/status",
            t: now(),
            aborted: ["g"],
        });
        const list = () => server.client.call("listSessionBlackbox", { params: { sessionId } });
        await until("a bundle", async () => (await list()).items.length === 1);
        say("exit");
        const bundle = await finished((await list()).items[0]!.id);
        assert.equal(bundle.state, "PARTIAL");
        assert.ok(
            bundle.issues.includes("Parameters of /b: no answer in time"),
            bundle.issues.join(),
        );
        assert.ok(bundle.issues.includes("The Nav2 monitor ended with 5"));
        const session = await server.client.call("getSession", { params: { sessionId } });
        assert.equal(session.state, "RUNNING");
    });
});

test("a restart closes bundles that were open", async () => {
    const dataDir = temporaryDirectory();
    const db = new Database(parseConfig({ dataDir }));
    db.write(() => {
        db.run("INSERT INTO robots VALUES ('robot-1', 'R', 'p', NULL)");
        db.run(
            `INSERT INTO sessions (id, robot_id, schema_version, state, started_at_unix_ns)
             VALUES ('s', 'robot-1', 1, 'RUNNING', 5)`,
        );
        db.run(
            "INSERT INTO event_logs VALUES ('e', 's', NULL, 10, 'nav2.abort', 'ERROR', 'x', '{}')",
        );
        db.run(
            `INSERT INTO abort_blackbox_bundles (id, session_id, schema_version, event_id, rule_id,
                trigger_received_unix_ns, state, requested_from_unix_ns, requested_to_unix_ns,
                recording_ids, sources, parameter_snapshots, issues)
             VALUES ('b', 's', 1, 'e', 'default', 10, 'CAPTURING', 5, 15, '[]', '[]', '[]', '[]')`,
        );
    });
    db.close();
    server = await startServer({ dataDir });
    const bundle = await server.client.call("getBlackbox", { params: { bundleId: "b" } });
    assert.equal(bundle.state, "FAILED");
    assert.match(bundle.issues[0]!, /server ended/);
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
});
