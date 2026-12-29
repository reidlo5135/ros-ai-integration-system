import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ApiErrorSchema } from "@rais/contracts";
import { manifest as amr } from "@rais/feature-amr";
import { manifest as ackermann } from "@rais/feature-vehicle-ackermann";
import { domainId, harness, ownsRecorder, TOPIC, until } from "./harness.mjs";

const options = { timeout: 90_000 };
const allTime = { from: "0", to: "9223372036854775807" };
const noLoss = { nativeDropped: 0, nativeRejected: 0, writerDropped: 0 };

async function topicId(server, sessionId) {
    const read = () =>
        server.call("listTelemetry", {
            params: { sessionId },
            query: { ...allTime, limit: 1, metric: "position.x" },
        });
    return until(
        "Odometry from the SDK to reach SQLite",
        async () => (await read()).items[0]?.topicId,
    );
}

async function assertPersisted(server, sessionId, samples) {
    assert.ok(samples.length > 0);
    const times = samples
        .map(({ receivedUnixNs }) => BigInt(receivedUnixNs))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const { items } = await server.call("listTelemetry", {
        params: { sessionId },
        query: {
            from: String(times[0]),
            to: String(times.at(-1) + 1n),
            limit: 500,
            metric: samples[0].metric,
        },
    });
    const indexed = new Map(
        items.map(({ id, sessionId: storedSession, ...sample }) => {
            assert.equal(storedSession, sessionId);
            return [sample.native.sequence, sample];
        }),
    );
    for (const sample of samples) {
        assert.deepEqual(indexed.get(sample.native.sequence), sample);
        assert.ok(BigInt(sample.receivedUnixNs) > BigInt(Number.MAX_SAFE_INTEGER));
    }
}

function assertBag(testRig, recording) {
    assert.equal(recording.state, "READY", recording.loss.evidence.join("; "));
    assert.equal(recording.format, "mcap");
    assert.equal(recording.downloadRef, null);
    assert.ok(recording.coverage);
    const directory = join(testRig.dataDir, "recordings", recording.id);
    const files = readdirSync(directory).filter((file) => file.endsWith(".mcap"));
    assert.ok(files.length > 0);
    assert.equal(
        recording.sizeBytes,
        files.reduce((sum, file) => sum + statSync(join(directory, file)).size, 0),
    );
    const { counts, frames } = testRig.countBag(recording.id);
    assert.ok(counts[TOPIC] > 0, JSON.stringify(counts));
    assert.deepEqual(frames, ["base_link"]);
}

test(
    "registers both Feature Packs and maps their Odometry fields into SQLite and live messages",
    options,
    async (t) => {
        const rig = harness(t, { recorder: { enabled: false } });
        const server = await rig.start();
        const { items, nextCursor } = await server.call("listFeatures");
        assert.deepEqual(items, [amr, ackermann]);
        assert.equal(nextCursor, null);

        for (const feature of items) {
            const session = await server.createSession(feature.id);
            if (feature.id === amr.id) rig.publish();
            const live = await rig.live(server.url, session.id, await topicId(server, session.id));
            const x = feature.metricAdapters.find(({ id }) => id.endsWith("-odom-x"));
            const v = feature.metricAdapters.find(({ id }) => id.endsWith("-linear-x"));
            await until(`${feature.id} mapped live metrics`, () =>
                feature.metricAdapters.every(({ id }) => live.samples(id).length >= 5),
            );
            const stopped = await server.stopSession(session.id);
            assert.equal(stopped.state, "STOPPED", stopped.lastError ?? "");
            assert.deepEqual(stopped.loss, noLoss);
            assert.equal((await live.closed()).code, 1000);
            for (const { id, unit } of feature.metricAdapters) {
                const samples = live.samples(id).slice(0, 5);
                assert.ok(samples.every((sample) => sample.unit === unit));
                await assertPersisted(server, session.id, samples);
            }
            for (const sample of live.samples(x.id))
                assert.equal(sample.reading.value, sample.sourceTime.sec);
            for (const sample of live.samples(v.id))
                assert.equal(sample.reading.value, -sample.sourceTime.sec);
            const otherPack = feature.id === amr.id ? ackermann : amr;
            const { items: unrelated } = await server.call("listTelemetry", {
                params: { sessionId: session.id },
                query: { ...allTime, metric: otherPack.metricAdapters[0].id },
            });
            assert.deepEqual(unrelated, []);
            assert.deepEqual(live.gaps(), []);
        }
    },
);

test(
    "collects one session through SQLite, MCAP and live WS, then closes WS with 1001",
    options,
    async (t) => {
        const rig = harness(t);
        const server = await rig.start();
        const session = await server.createSession();
        const conflict = await server.raw("/api/v1/sessions", {
            method: "POST",
            headers: { "idempotency-key": "other-session" },
            body: { robotId: ackermann.id },
        });
        assert.equal(conflict.status, 409);
        assert.equal(ApiErrorSchema.parse(conflict.body).code, "CONFLICT");
        rig.publish();
        const topic = await topicId(server, session.id);
        const live = await rig.live(server.url, session.id, topic);
        const { recording } = await rig.recorder(server, session.id);
        const metric = "amr-odom-x";
        const before = live.samples(metric).length;
        await until(
            "live samples after recorder discovery",
            () => live.samples(metric).length >= before + 20,
        );

        assert.ok(server.child.kill("SIGTERM"));
        assert.equal((await live.closed()).code, 1001);
        assert.deepEqual(await server.wait(), { code: 0, signal: null }, server.output());
        assert.deepEqual(live.gaps(), []);
        const restarted = await rig.start();
        const stopped = await restarted.call("getSession", { params: { sessionId: session.id } });
        assert.equal(stopped.state, "STOPPED");
        assert.deepEqual(stopped.loss, noLoss);
        await assertPersisted(
            restarted,
            session.id,
            live.samples(metric).slice(before, before + 20),
        );
        const saved = await restarted.call("getRecording", {
            params: { recordingId: recording.id },
        });
        assert.deepEqual(saved.topicIds, [topic]);
        assertBag(rig, saved);
        const job = await restarted.call("getJob", { params: { jobId: saved.jobId } });
        assert.deepEqual([job.state, job.exitCode], ["SUCCEEDED", 0]);
    },
);

test(
    "stores a controlled Nav2 Abort bundle with pre- and post-trigger Odometry",
    options,
    async (t) => {
        const rig = harness(t, { blackbox: { controlTrigger: true } });
        const server = await rig.start();
        const { id: sessionId } = await server.createSession();
        rig.publish();
        const topic = await topicId(server, sessionId);
        const { recording } = await rig.recorder(server, sessionId);
        const [rule] = amr.blackboxTriggerRules;
        await sleep(rule.preWindowMs);

        const reason = "Track B controlled Nav2 Abort";
        const trigger = await server.raw(`/internal/v1/sessions/${sessionId}/nav2-abort`, {
            method: "POST",
            body: { reason },
        });
        assert.equal(trigger.status, 202, JSON.stringify(trigger.body));
        const {
            eventId,
            bundleIds: [bundleId, ...others],
        } = trigger.body;
        assert.ok(bundleId);
        assert.deepEqual(others, []);
        const detail = () => server.call("getBlackbox", { params: { bundleId } });
        const bundle = await until(
            "the post-trigger window to be persisted",
            async () => {
                const value = await detail();
                return value.state !== "CAPTURING" && value;
            },
            rule.postWindowMs + 15_000,
        );
        assert.equal(bundle.state, "PARTIAL", bundle.issues.join("; "));
        assert.deepEqual(
            { sessionId: bundle.sessionId, ...bundle.trigger },
            {
                sessionId,
                kind: "nav2.abort",
                eventId,
                ruleId: rule.id,
                receivedUnixNs: bundle.trigger.receivedUnixNs,
            },
        );
        assert.ok(bundle.recordingIds.includes(recording.id));
        const when = BigInt(bundle.trigger.receivedUnixNs);
        const start = BigInt(bundle.requestedRange.from);
        const end = BigInt(bundle.requestedRange.to);
        assert.equal(when - start, BigInt(rule.preWindowMs) * 1_000_000n);
        assert.equal(end - when, BigInt(rule.postWindowMs) * 1_000_000n);
        const odom = bundle.sources.find(({ kind }) => kind === "odom");
        assert.equal(odom.topicId, topic);
        assert.equal(odom.completeness, "COMPLETE", bundle.issues.join("; "));
        assert.ok(odom.sampleCount > 100);
        assert.ok(BigInt(odom.coverage.from) < when && BigInt(odom.coverage.to) > when);
        assert.equal(bundle.sources.find(({ kind }) => kind === "scan").completeness, "MISSING");
        const list = await server.call("listSessionBlackbox", { params: { sessionId } });
        assert.deepEqual(list.items, [bundle]);
        const {
            items: [event],
        } = await server.call("listEvents", {
            params: { sessionId },
            query: { ...allTime, kind: "nav2.abort" },
        });
        assert.equal(event.id, eventId);
        assert.deepEqual(event.details, { reason });
        const records = readFileSync(join(rig.dataDir, "blackbox", `${bundleId}.jsonl`), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
        const odometry = records
            .filter(({ kind }) => kind === "odom")
            .map(({ receivedUnixNs }) => BigInt(receivedUnixNs));
        assert.equal(odometry.length, odom.sampleCount);
        assert.ok(odometry.every((ns) => start <= ns && ns < end));
        assert.ok(odometry.some((ns) => ns < when) && odometry.some((ns) => ns > when));
        assert.ok(records.some(({ kind, data }) => kind === "event" && data.id === eventId));
        assert.equal((await server.stopSession(sessionId)).state, "STOPPED");
        assertBag(
            rig,
            await server.call("getRecording", { params: { recordingId: recording.id } }),
        );
    },
);

test(
    "recovers a RUNNING session and its orphan MCAP recorder after server SIGKILL",
    options,
    async (t) => {
        const rig = harness(t);
        const server = await rig.start();
        const { id: sessionId } = await server.createSession();
        rig.publish();
        await topicId(server, sessionId);
        const { recording, pid, partialPath } = await rig.recorder(server, sessionId);
        await sleep(600); // Give the independently discovered recorder a nonempty bag.
        assert.equal((await server.call("getSession", { params: { sessionId } })).state, "RUNNING");
        const oldJob = await server.call("getJob", { params: { jobId: recording.jobId } });
        assert.equal(oldJob.state, "RUNNING");
        assert.ok(server.child.kill("SIGKILL"));
        assert.deepEqual(await server.wait(), { code: null, signal: "SIGKILL" });
        assert.ok(ownsRecorder(pid, partialPath), "expected a recorder left by the killed server");

        const restarted = await rig.start();
        assert.equal(ownsRecorder(pid, partialPath), false);
        const recovered = await restarted.call("getSession", { params: { sessionId } });
        assert.equal(recovered.state, "FAILED");
        assert.match(recovered.lastError, /without a shutdown/);
        assert.ok(recovered.endedAtUnixNs);
        const saved = await restarted.call("getRecording", {
            params: { recordingId: recording.id },
        });
        assert.equal(saved.loss.completeness, "PARTIAL");
        assert.ok(saved.loss.evidence.some((entry) => entry.includes("stopped at restart")));
        assertBag(rig, saved);
        const job = await restarted.call("getJob", { params: { jobId: recording.jobId } });
        assert.equal(job.state, "FAILED");
        const { items } = await restarted.call("listEvents", {
            params: { sessionId },
            query: allTime,
        });
        assert.ok(items.some(({ kind }) => kind === "session.recovered"));
        assert.ok(items.some(({ kind }) => kind === "recording.recovered"));
        const next = await restarted.createSession();
        assert.equal(next.state, "RUNNING");
        assert.equal((await restarted.stopSession(next.id)).state, "STOPPED");
    },
);

test("retries a real SQLite writer batch after the write lock is released", options, async (t) => {
    const rig = harness(t, { recorder: { enabled: false } });
    const server = await rig.start();
    const session = await server.createSession();
    rig.publish();
    await topicId(server, session.id);
    const before = (await server.diagnostics()).writer;
    const lock = new DatabaseSync(rig.dbPath);
    try {
        lock.exec("PRAGMA busy_timeout = 2000; BEGIN IMMEDIATE");
        await until(
            "the writer to report SQLITE_BUSY",
            async () => (await server.diagnostics()).writer.failedBatches > before.failedBatches,
        );
    } finally {
        lock.close();
    }
    const after = await until("writes to continue after the SQLite lock", async () => {
        const { writer } = await server.diagnostics();
        return writer.written > before.written && writer;
    });
    assert.equal(after.dropped, 0);
    assert.deepEqual((await server.stopSession(session.id)).loss, noLoss);
    assert.equal((await server.diagnostics()).writer.queued, 0);
});

for (const hz of [200, 1000]) {
    test(`measures SQLite and event-loop diagnostics at ${hz} Hz`, options, async (t) => {
        const rig = harness(t);
        const server = await rig.start();
        const session = await server.createSession();
        rig.publish(hz);
        const topic = await topicId(server, session.id);
        const clients = await Promise.all(
            Array.from({ length: 3 }, () =>
                rig.live(server.url, session.id, topic, { collect: false }),
            ),
        );
        await rig.recorder(server, session.id);
        await sleep(1000);
        await server.diagnostics("/internal/v1/diagnostics/event-loop/reset", { method: "POST" });
        const before = await server.diagnostics();
        const started = performance.now();
        await sleep(10_000);
        const after = await server.diagnostics();
        const elapsedMs = performance.now() - started;
        const batchMs = after.writer.totalBatchMs - before.writer.totalBatchMs;
        const batches = after.writer.batches - before.writer.batches;
        const received = after.session.sdk.received - before.session.sdk.received;
        assert.equal(after.session.sessionId, session.id);
        assert.equal(after.streaming.subscriptions, clients.length);
        assert.equal(after.session.sampleErrors, 0);
        assert.equal(after.writer.failedBatches, before.writer.failedBatches);
        assert.ok(received >= hz * 8, `Expected sustained input, saw ${received} messages`);
        assert.ok(batchMs > 0 && batches > 0);
        assert.ok(
            after.eventLoopDelay.p99Ms >= 0 &&
                after.eventLoopDelay.maxMs >= after.eventLoopDelay.p99Ms,
        );
        const rounded = (value) => Math.round(value * 1000) / 1000;
        t.diagnostic(
            JSON.stringify({
                rmw: process.env.RMW_IMPLEMENTATION,
                domainId,
                hz,
                elapsedMs: rounded(elapsedMs),
                received,
                writtenRows: after.writer.written - before.writer.written,
                batches,
                meanBatchMs: rounded(batchMs / batches),
                lifetimeMaxBatchMs: rounded(after.writer.maxBatchMs),
                writerLoopPct: rounded((batchMs / elapsedMs) * 100),
                loopP99Ms: rounded(after.eventLoopDelay.p99Ms),
                loopMaxMs: rounded(after.eventLoopDelay.maxMs),
                writerDropped: after.writer.dropped - before.writer.dropped,
                nativeDropped: after.session.sdk.dropped - before.session.sdk.dropped,
                nativeRejected: after.session.sdk.rejected - before.session.sdk.rejected,
                wsDropped: after.streaming.dropped - before.streaming.dropped,
            }),
        );
        for (const client of clients) client.close();
        assert.equal((await server.stopSession(session.id)).state, "STOPPED");
    });
}
