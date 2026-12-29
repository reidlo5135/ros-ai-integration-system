import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ReplayRun, StudioRestResponse } from "@rais/contracts";
import type { ServerConfigInput } from "../../dist/config.js";
import { ReplayClient } from "../../dist/replay/replay-client.js";
import {
    fakeRecorder,
    fixture,
    ReplayConnection,
    ROBOT,
    startServer,
    until,
    type TestServer,
} from "../support.mts";

const FRAMES = 400;
const STEP_NS = 10_000_000n;

let server: TestServer | undefined;
afterEach(async () => {
    await server?.close();
    server = undefined;
});

/** A server with one session that has a READY recording. */
async function withRecording(mode = "ok", replay: ServerConfigInput["replay"] = {}) {
    server = await startServer({
        robots: [
            {
                ...ROBOT,
                connection: {
                    ...ROBOT.connection,
                    recordTopics: [{ name: "/tf", messageType: "tf2_msgs/msg/TFMessage" }],
                },
            },
        ],
        recorder: { enabled: true, command: fakeRecorder("long") },
        replay: { readerCommand: [process.execPath, fixture("fake-reader.mjs"), mode], ...replay },
    });
    const { client, url, config } = server;
    const session = await client.createSession();
    server.sdks[0]!.emit();
    await until("a sample in SQLite", async () => {
        const query = { from: "0", to: "9000000000000000000" };
        const page = await client.call("listTelemetry", {
            params: { sessionId: session.id },
            query,
        });
        return page.items.length > 0;
    });
    await client.stopSession(session.id);
    const params = { sessionId: session.id };
    const info = await client.call("getReplayInfo", { params });
    const recording = info.recordings[0]!;
    const { recordingId } = recording;
    const range = recording.range!;
    const from = BigInt(range.from);
    return {
        client,
        params,
        recording,
        recordingId,
        range,
        at: (step: number) => String(from + BigInt(step) * STEP_NS),
        create: (body: object = {}) =>
            client.call("createReplayRun", { params, body: { recordingId, ...body } }),
        control: (run: ReplayRun, body: object) =>
            client.call("controlReplay", { params: { replayId: run.id }, body }),
        async watch(run: ReplayRun) {
            const connection = await ReplayConnection.open(url);
            assert.equal((await connection.subscribe(run.id)).type, "replay.ready");
            return connection;
        },
        readerPids: () =>
            readFileSync(join(config.dataDir, "recordings", "readers.log"), "utf8")
                .trim()
                .split("\n")
                .map(Number),
    };
}

async function replayDiagnostics(): Promise<{ runs: number; clients: number; readers: number }> {
    const response = await fetch(new URL("/internal/v1/diagnostics", server!.url));
    return ((await response.json()) as any).replay;
}

const ids = (connection: ReplayConnection) =>
    connection.of("replay.frame").map(({ frame }) => frame.id);
const ended = (connection: ReplayConnection) =>
    until("the end", () => connection.of("replay.ended").length > 0);

describe("replay information and frames", () => {
    test("describes what a recording has", async () => {
        const { recording, client } = await withRecording();
        assert.deepEqual(
            recording.topics.map(({ name, messageCount }) => [name, messageCount]),
            [
                ["/odom", 200],
                ["/tf", 200],
            ],
        );
        assert.equal(recording.messageCount, FRAMES);
        assert.equal(recording.durationNs, "1990000001");
        const missing = await client.raw("getReplayInfo", { params: { sessionId: "ses-none" } });
        assert.equal(missing.status, 404);
    });

    test("pages through all frames once and in order", async () => {
        const { client, params, recordingId, range } = await withRecording();
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
            const query: Record<string, string | number> = { recordingId, ...range, limit: 37 };
            if (cursor !== null) query.cursor = cursor;
            const page: StudioRestResponse<"listReplayFrames"> = await client.call(
                "listReplayFrames",
                { params, query },
            );
            assert.deepEqual(page.range, range);
            seen.push(...page.items.map(({ id }) => id));
            cursor = page.nextCursor;
        } while (cursor !== null);
        assert.equal(seen.length, FRAMES);
        assert.deepEqual(seen, [...new Set(seen)].sort());
    });

    test("filters by time, kind and topic", async () => {
        const { client, params, recordingId, recording, at, range } = await withRecording();
        const read = async (query: object) =>
            (
                await client.call("listReplayFrames", {
                    params,
                    query: { recordingId, ...range, limit: 500, ...query },
                })
            ).items;
        const part = await read({ from: at(3), to: at(5) });
        assert.deepEqual(
            part.map(({ recordedAtUnixNs }) => recordedAtUnixNs),
            [at(3), at(3), at(4), at(4)],
        );
        const tf = await read({ kind: "tf" });
        assert.ok(tf.length === 200 && tf.every(({ kind }) => kind === "tf"));
        const topicId = recording.topics.find(({ name }) => name === "/odom")!.topicId;
        const odometry = await read({ topicId });
        assert.equal(odometry.length, 200);
        assert.ok(odometry[0]?.kind === "odometry" && odometry[0].sourceClock === "ros");
        assert.equal(odometry[0]!.topicId, topicId);
        assert.deepEqual(await read({ topicId, kind: "tf" }), []);
        assert.deepEqual(await read({ topicId: "top-none" }), []);
        // A filter must not change the ID of a frame.
        const everything = new Set((await read({})).map(({ id }) => id));
        assert.ok([...tf, ...odometry].every(({ id }) => everything.has(id)));
    });

    test("rejects a cursor of another query and a recording of another session", async () => {
        const { client, params, recordingId, range } = await withRecording();
        const query = { recordingId, ...range, limit: 5 };
        const { nextCursor } = await client.call("listReplayFrames", { params, query });
        const raw = (input: object) =>
            client.raw("listReplayFrames", { params, query: { ...query, ...input } });
        assert.equal((await raw({ cursor: nextCursor!, kind: "tf" })).status, 400);
        assert.equal((await raw({ recordingId: "rec-none" })).status, 404);
        const other = await client.createSession();
        const response = await client.raw("listReplayFrames", {
            params: { sessionId: other.id },
            query,
        });
        assert.equal(response.status, 404);
        const running = await client.call("listRecordings", { query: { sessionId: other.id } });
        const conflict = await client.raw("listReplayFrames", {
            params: { sessionId: other.id },
            query: { ...query, recordingId: running.items[0]!.id },
        });
        assert.equal(conflict.status, 409, "it is still RECORDING");
        const info = await client.call("getReplayInfo", { params: { sessionId: other.id } });
        assert.deepEqual(info.recordings, []);
    });

    for (const mode of ["dead", "garbage", "silent", "odd"]) {
        test(`a reader that is ${mode} makes the request fail`, async () => {
            const { client, params, recordingId, range } = await withRecording(mode, {
                requestTimeoutMs: 300,
            });
            for (let i = 0; i < 2; ++i) {
                const response = await client.raw("listReplayFrames", {
                    params,
                    query: { recordingId, ...range },
                });
                assert.equal(response.status, 503, JSON.stringify(response.body));
            }
        });
    }
});

describe("replay runs", () => {
    test("plays every frame once, then ends at the end of the range", async () => {
        const { create, control, watch, range } = await withRecording();
        const run = await create({ speed: 8 });
        assert.equal(run.state, "PAUSED");
        assert.deepEqual([run.epoch, run.positionUnixNs, run.speed], [0, range.from, 8]);
        const connection = await watch(run);
        await sleep(50);
        assert.equal(connection.of("replay.frame").length, 0, "it is paused");
        assert.equal((await control(run, { action: "play" })).state, "PLAYING");
        await ended(connection);
        assert.equal(ids(connection).length, FRAMES);
        assert.deepEqual(ids(connection), [...new Set(ids(connection))].sort());
        assert.deepEqual(
            connection.messages.map(({ streamSequence }) => streamSequence),
            connection.messages.map((_, i) => i),
        );
        const { reason, playback } = connection.of("replay.ended")[0]!;
        assert.deepEqual([reason, playback.positionUnixNs], ["EOF", range.to]);
        assert.ok(connection.of("replay.state").length >= 1);

        const again = await server!.client.raw("controlReplay", {
            params: { replayId: run.id },
            body: { action: "play" },
        });
        assert.equal(again.status, 409, "it is at its end");
        const back = await control(run, { action: "seek", unixNs: range.from });
        assert.deepEqual([back.state, back.epoch], ["PAUSED", 1]);
        await control(run, { action: "play" });
        await until("the second end", () => connection.of("replay.ended").length === 2);
        assert.equal(ids(connection).length, 2 * FRAMES);
    });

    test("keeps the time of the recording, times the speed", async () => {
        const { create, control, range } = await withRecording();
        const run = await create();
        const position = ({ positionUnixNs }: ReplayRun) =>
            Number(BigInt(positionUnixNs) - BigInt(range.from)) / 1e6;
        await sleep(300); // the clock would wait for the first frames
        const started = performance.now();
        await control(run, { action: "play" });
        await sleep(400);
        const first = await control(run, { action: "speed", speed: 2 });
        const elapsed = performance.now() - started;
        assert.ok(position(first) > 380 && position(first) <= elapsed, String(position(first)));
        await sleep(300);
        const second = await control(run, { action: "pause" });
        const delta = position(second) - position(first);
        assert.ok(delta > 580 && delta < 2 * (performance.now() - started - 400), String(delta));
        await sleep(50);
        assert.equal(
            (await control(run, { action: "pause" })).positionUnixNs,
            second.positionUnixNs,
        );
    });

    test("a pause neither loses nor repeats frames", async () => {
        const { create, control, watch } = await withRecording();
        const run = await create({ speed: 4 });
        const connection = await watch(run);
        for (let i = 0; i < 4; ++i) {
            await control(run, { action: "play" });
            await sleep(60);
            const paused = await control(run, { action: "pause" });
            await sleep(30);
            const count = ids(connection).length;
            const last = connection.of("replay.frame").at(-1)!.frame.recordedAtUnixNs;
            assert.ok(BigInt(last) <= BigInt(paused.positionUnixNs));
            assert.ok(BigInt(paused.positionUnixNs) - BigInt(last) < STEP_NS, "nothing is due");
            await sleep(30);
            assert.equal(ids(connection).length, count);
        }
        await control(run, { action: "play" });
        await ended(connection);
        assert.equal(ids(connection).length, FRAMES);
        assert.equal(new Set(ids(connection)).size, FRAMES);
    });

    test("a seek starts a new epoch at the new position", async () => {
        const { create, control, watch, at, range } = await withRecording("slow");
        const run = await create({ startAtUnixNs: at(100) });
        assert.equal(run.positionUnixNs, at(100));
        const connection = await watch(run);
        await control(run, { action: "play" });
        await until("frames", () => ids(connection).length > 5);
        assert.ok(ids(connection)[0]!.startsWith(at(100)));
        // The second seek comes while the reader still works on the first one.
        await control(run, { action: "seek", unixNs: at(5) });
        const run2 = await control(run, { action: "seek", unixNs: at(180) });
        assert.deepEqual([run2.state, run2.epoch, run2.positionUnixNs], ["PLAYING", 2, at(180)]);
        await ended(connection);
        const seek = connection.messages.findIndex(
            (message) => message.type === "replay.state" && message.playback.epoch === 2,
        );
        const after = connection.messages.slice(seek).filter(({ type }) => type === "replay.frame");
        assert.equal(after.length, 40);
        for (const message of connection.of("replay.frame")) {
            const time = BigInt(message.frame.recordedAtUnixNs);
            assert.ok(message.epoch === 0 || (message.epoch === 2 && time >= BigInt(at(180))));
        }
        for (const unixNs of [range.to, String(BigInt(range.from) - 1n)]) {
            const response = await server!.client.raw("controlReplay", {
                params: { replayId: run.id },
                body: { action: "seek", unixNs },
            });
            assert.equal(response.status, 400);
        }
    });

    test("waits for a slow reader instead of skipping frames", async () => {
        const { create, control, watch } = await withRecording("slow");
        const run = await create({ speed: 8 });
        const connection = await watch(run);
        const started = performance.now();
        await control(run, { action: "play" });
        await ended(connection);
        assert.equal(ids(connection).length, FRAMES);
        assert.ok(performance.now() - started > 1_000, "ten answers take 120 ms each");
    });

    test("a reader that ends makes the run FAILED", async () => {
        const { create, control, watch, client } = await withRecording("crash");
        const run = await create();
        await sleep(200); // the first chunk was read
        const connection = await watch(run);
        await control(run, { action: "seek", unixNs: run.positionUnixNs });
        await until(
            "FAILED",
            () => connection.of("replay.state").at(-1)?.playback.state === "FAILED",
        );
        const params = { replayId: run.id };
        const response = await client.raw("controlReplay", { params, body: { action: "play" } });
        assert.equal(response.status, 409);
        await client.call("deleteReplay", { params });
    });

    test("delete tells the clients and ends the reader", async () => {
        const { create, control, watch, client, readerPids } = await withRecording();
        const run = await create();
        const connection = await watch(run);
        await control(run, { action: "play" });
        const params = { replayId: run.id };
        await client.call("deleteReplay", { params });
        assert.equal((await connection.closed).code, 1000);
        const last = connection.messages.at(-1)!;
        assert.ok(last.type === "replay.ended" && last.reason === "DELETED");
        assert.equal(last.playback.epoch, 0);
        assert.ok(readerPids().every((pid) => !existsSync(`/proc/${pid}`)));
        assert.equal((await client.raw("deleteReplay", { params })).status, 404);
        const body = { action: "play" };
        assert.equal((await client.raw("controlReplay", { params, body })).status, 404);
    });

    test("limits the number of runs and deletes idle ones", async () => {
        const { create, watch, client, params, recordingId } = await withRecording("ok", {
            maxRuns: 2,
            idleTimeoutMs: 150,
        });
        const watched = await create();
        const connection = await watch(watched);
        await create();
        const third = await client.raw("createReplayRun", { params, body: { recordingId } });
        assert.equal(third.status, 429);
        await until("the idle run to end", async () => (await replayDiagnostics()).runs === 1);
        await create();
        assert.equal(connection.socket.readyState, connection.socket.OPEN, "someone watches it");
    });

    test("checks the start of a run", async () => {
        const { client, params, recordingId, range } = await withRecording();
        const raw = async (body: object) =>
            (await client.raw("createReplayRun", { params, body: { recordingId, ...body } }))
                .status;
        assert.equal(await raw({ startAtUnixNs: range.to }), 400);
        assert.equal(await raw({ speed: 9 }), 400);
        assert.equal(await raw({ recordingId: "rec-none" }), 404);
    });

    test("the socket answers mistakes and stays open", async () => {
        const { create } = await withRecording();
        const { url } = server!;
        await assert.rejects(ReplayConnection.open(url, { origin: "https://example.com" }), /403/);
        const run = await create();
        const connection = await ReplayConnection.open(url);
        const request = { schemaVersion: 1, type: "replay.subscribe", requestId: "r-9" };
        for (const [message, code] of [
            ["no json", "INVALID_ARGUMENT"],
            [{ ...request, replayId: 7 }, "INVALID_ARGUMENT"],
            [{ ...request, replayId: "rpl-none" }, "NOT_FOUND"],
        ] as const) {
            const answer = await connection.send(message);
            assert.ok(answer.type === "error" && answer.code === code);
            assert.equal(answer.replayId, null);
            if (typeof message === "object") assert.equal(answer.requestId, "r-9");
        }
        const ready = await connection.subscribe(run.id);
        assert.ok(ready.type === "replay.ready" && ready.playback.state === "PAUSED");
        const second = await connection.subscribe(run.id);
        assert.ok(second.type === "error" && second.code === "CONFLICT");
        assert.equal(second.replayId, run.id);
    });

    test("a shutdown closes the clients with 1001 and ends every reader", async () => {
        const { create, control, watch, client, params, recordingId, range, readerPids } =
            await withRecording();
        const run = await create();
        const connection = await watch(run);
        await control(run, { action: "play" });
        await client.call("listReplayFrames", { params, query: { recordingId, ...range } });
        await server!.app.close();
        assert.equal((await connection.closed).code, 1001);
        assert.equal(connection.of("replay.ended").length, 0);
        const pids = readerPids();
        assert.equal(pids.length, 2);
        assert.ok(pids.every((pid) => !existsSync(`/proc/${pid}`)));
    });
});

test("a client that does not read is disconnected and gets nothing more", () => {
    const sent: any[] = [];
    const closed: number[] = [];
    const socket = {
        OPEN: 1,
        readyState: 1,
        bufferedAmount: 0,
        send: (text: string) => void sent.push(JSON.parse(text)),
        close(code: number) {
            closed.push(code);
            this.readyState = 2;
        },
    };
    const client = new ReplayClient(socket as never, "rpl-1", 100);
    const frame = { type: "replay.frame", epoch: 0, frame: {} } as never;
    client.send(frame);
    socket.bufferedAmount = 100;
    client.send(frame);
    socket.bufferedAmount = 101;
    client.send(frame);
    client.send(frame);
    assert.deepEqual(
        sent.map(({ streamSequence }) => streamSequence),
        [0, 1],
    );
    assert.deepEqual(closed, [1013]);
});
