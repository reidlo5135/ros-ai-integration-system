import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { parseConfig } from "../../dist/config.js";
import { Database } from "../../dist/storage/database.js";
import { MetricWriter } from "../../dist/storage/metric-writer.js";
import {
    EVERYTHING,
    ROBOT,
    fakeRecorder,
    startServer,
    temporaryDirectory,
    until,
    type TestServer,
} from "../support.mts";

let server: TestServer;
let dataDir: string | undefined;
afterEach(async () => {
    await server.close();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
});

const recorder = (mode?: string) => ({ command: fakeRecorder(mode), stopTimeoutMs: 300 });
const recordingOf = async (sessionId: string) =>
    (await server.client.call("listSessionRecordings", { params: { sessionId } })).items[0]!;
const jobOf = async (sessionId: string) =>
    (await server.client.call("listJobs", { query: { sessionId } })).items[0]!;

test("a stopped session has a READY recording", async () => {
    server = await startServer({ recorder: recorder() });
    const { id } = await server.client.createSession();
    assert.equal((await recordingOf(id)).state, "RECORDING");
    assert.equal((await jobOf(id)).state, "RUNNING");
    // At once: the recorder has not even opened its file.
    assert.equal((await server.client.stopSession(id)).state, "STOPPED");
    const recording = await recordingOf(id);
    assert.equal(recording.state, "READY");
    assert.equal(recording.sizeBytes, 20);
    assert.equal(BigInt(recording.coverage!.to) - BigInt(recording.coverage!.from), 1001n);
    assert.match(recording.coverage!.from, /331$/);
    assert.equal(recording.topicIds.length, 1);
    assert.equal(recording.loss.completeness, "UNKNOWN");
    assert.ok(!JSON.stringify(recording).includes(server.config.dataDir));
    const job = await jobOf(id);
    assert.deepEqual([job.state, job.exitCode, job.progress], ["SUCCEEDED", 0, 1]);
    assert.ok(!("pid" in job));
    assert.ok(existsSync(join(server.config.dataDir, "recordings", recording.id, "metadata.yaml")));
    const { params } = { params: { recordingId: recording.id } };
    assert.deepEqual(await server.client.call("getRecording", { params }), recording);
});

test("a bag that starts late is PARTIAL", async () => {
    server = await startServer({ recorder: recorder() });
    const { id } = await server.client.createSession();
    server.sdks[0]!.emit({ receivedUnixNs: BigInt(Date.now() - 2_000) * 1_000_000n });
    await server.app.get(MetricWriter).flush();
    await server.client.stopSession(id);
    const { loss, state } = await recordingOf(id);
    assert.equal(state, "READY");
    assert.equal(loss.completeness, "PARTIAL");
    assert.ok(
        loss.evidence.some((text) => /starts 2\d{3} ms after/.test(text)),
        loss.evidence.join(),
    );
});

test("cancelling the job ends the recording but not the session", async () => {
    server = await startServer({ recorder: recorder() });
    const { id } = await server.client.createSession();
    const { id: jobId } = await jobOf(id);
    const job = await server.client.call("cancelJob", { params: { jobId } });
    assert.equal(job.state, "CANCELLED");
    assert.deepEqual(await server.client.call("cancelJob", { params: { jobId } }), job);
    assert.equal((await recordingOf(id)).state, "READY");
    assert.equal(
        (await server.client.call("getSession", { params: { sessionId: id } })).state,
        "RUNNING",
    );
});

for (const [mode, reason] of [
    ["crash", /ended with code 3/],
    ["hang", /was killed/],
    ["broken", /No usable bag/],
] as const) {
    test(`a recorder that does this gives a FAILED recording: ${mode}`, async () => {
        server = await startServer({ recorder: recorder(mode) });
        const { id } = await server.client.createSession();
        if (mode === "crash")
            await until("the job", async () => (await jobOf(id)).state === "FAILED");
        assert.equal((await server.client.stopSession(id)).state, "STOPPED");
        assert.equal((await recordingOf(id)).state, "FAILED");
        const job = await jobOf(id);
        assert.equal(job.state, "FAILED");
        assert.match(job.lastError!, reason);
        const events = await server.client.call("listEvents", {
            params: { sessionId: id },
            query: { ...EVERYTHING, kind: "recording.failed" },
        });
        assert.equal(events.items.length, 1);
    });
}

test("a missing recorder does not keep the session from running", async () => {
    server = await startServer({ recorder: { command: ["/nonexistent/ros2"] } });
    const { id, state } = await server.client.createSession();
    assert.equal(state, "RUNNING");
    await until("the job", async () => (await jobOf(id)).state === "FAILED");
    assert.match((await jobOf(id)).lastError!, /did not start.*ENOENT/);
});

/** Leaves the rows of a server that was killed while it recorded. */
function crashedServer(directory: string, pid: number | null): void {
    const db = new Database(parseConfig({ dataDir: directory }));
    db.write(() => {
        db.run("INSERT INTO robots VALUES (?, 'R', 'p', NULL)", ROBOT.id);
        db.run(
            `INSERT INTO sessions (id, robot_id, schema_version, state, started_at_unix_ns)
             VALUES ('ses-old', ?, 1, 'RUNNING', 5)`,
            ROBOT.id,
        );
        db.run(
            "INSERT INTO topic_registry VALUES ('top', 'ses-old', '/odom', 'T', 'reliable', 'volatile', 1, NULL)",
        );
        db.run(
            `INSERT INTO jobs (id, session_id, kind, state, created_at_unix_ns, pid)
             VALUES ('job-old', 'ses-old', 'RECORDING', 'RUNNING', 5, ?)`,
            pid,
        );
        db.run(
            `INSERT INTO recordings (id, session_id, job_id, format, state, storage_key,
                created_at_unix_ns, topic_ids, completeness, evidence)
             VALUES ('rec-old', 'ses-old', 'job-old', 'mcap', 'RECORDING', 'k', 5, '[]', 'UNKNOWN', '[]')`,
        );
    });
    db.close();
}

test("a restart stops the recorder that was left and keeps its bag", async () => {
    dataDir = temporaryDirectory();
    const partial = join(dataDir, "recordings", ".partial");
    mkdirSync(partial, { recursive: true });
    const [file, ...args] = fakeRecorder();
    const orphan = spawn(file!, [...args, "-o", join(partial, "rec-old"), "--topics", "/odom"], {
        stdio: "ignore",
    });
    const exited = new Promise((resolve) => orphan.once("exit", resolve));
    await until("the bag", () => existsSync(join(partial, "rec-old", "rec-old_0.mcap")));
    crashedServer(dataDir, orphan.pid!);

    server = await startServer({ dataDir });
    assert.equal(await exited, 0);
    const recording = await recordingOf("ses-old");
    assert.equal(recording.state, "READY");
    assert.equal(recording.loss.completeness, "PARTIAL");
    assert.deepEqual(recording.topicIds, ["top"]);
    assert.equal((await jobOf("ses-old")).state, "FAILED");
    const session = await server.client.call("getSession", { params: { sessionId: "ses-old" } });
    assert.equal(session.state, "FAILED");
    assert.match(session.lastError!, /without a shutdown/);
});

test("a restart leaves a process alone that only has the same PID", async () => {
    dataDir = temporaryDirectory();
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
    });
    crashedServer(dataDir, other.pid!);
    server = await startServer({ dataDir });
    await sleep(50);
    assert.equal(other.exitCode ?? other.signalCode, null);
    other.kill();
    assert.equal((await recordingOf("ses-old")).state, "FAILED");
    assert.equal((await jobOf("ses-old")).state, "FAILED");
});
