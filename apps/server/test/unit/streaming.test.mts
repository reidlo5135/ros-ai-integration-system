import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { LiveServerMessageSchema, type MetricObservation } from "@rais/contracts";
import { Database } from "../../dist/storage/database.js";
import { LiveClient, toPublication, type LiveSocket } from "../../dist/streaming/live-client.js";
import { LiveConnection, startServer, until, type TestServer } from "../support.mts";

/** Messages stay in the buffer until the test lets them go. */
class SlowSocket implements LiveSocket {
    bufferedAmount = 0;
    readonly sent: ReturnType<typeof LiveServerMessageSchema.parse>[] = [];
    #waiting: { size: number; done: () => void }[] = [];

    send(data: string, done: () => void): void {
        this.sent.push(LiveServerMessageSchema.parse(JSON.parse(data)));
        this.bufferedAmount += data.length;
        this.#waiting.push({ size: data.length, done });
    }
    release(): void {
        const waiting = this.#waiting;
        this.#waiting = [];
        for (const { size, done } of waiting) {
            this.bufferedAmount -= size;
            done();
        }
    }
}

const observe = (metric: string, value: number): MetricObservation => ({
    topicId: "t",
    metric,
    unit: null,
    reading: { quality: "VALID", value },
    receivedUnixNs: "1",
    sourceTime: null,
    sourceClock: "unknown",
    native: { subscriptionId: 1, sequence: value },
});

describe("a slow client", () => {
    test("gets the latest values and the number of the missing ones", () => {
        const socket = new SlowSocket();
        const client = new LiveClient(socket, 1000, "sub", "ses", "req", ["t"]);
        const publish = (metric: string, value: number) =>
            client.publish(toPublication(observe(metric, value)));
        for (let i = 1; i <= 100; i++) {
            publish("x", i);
            publish("y", i);
        }
        const before = socket.sent.length;
        assert.ok(before < 10, "the buffer is limited");
        socket.release();
        const [gap, ...latest] = socket.sent.slice(before);
        assert.equal(gap!.type, "gap");
        assert.deepEqual(
            latest.map((message) => message.type === "telemetry" && message.sample.reading.value),
            [100, 100],
        );
        const delivered = socket.sent.filter(({ type }) => type === "telemetry").length;
        assert.equal(delivered + client.dropped, 200);
        assert.equal(gap!.type === "gap" && gap!.dropped, client.dropped);
        assert.deepEqual(
            socket.sent.map(({ streamSequence }) => streamSequence),
            socket.sent.map((_, i) => i),
        );
        socket.release();
        publish("x", 101);
        assert.equal(socket.sent.at(-1)!.type, "telemetry");
    });

    test("other topics are not sent", () => {
        const socket = new SlowSocket();
        new LiveClient(socket, 1000, "sub", "ses", "req", ["other"]).publish(
            toPublication(observe("x", 1)),
        );
        assert.deepEqual(
            socket.sent.map(({ type }) => type),
            ["subscribed"],
        );
    });
});

describe("/ws/v1/live", () => {
    let server: TestServer;
    afterEach(() => server.close());

    async function running() {
        const { id } = await server.client.createSession();
        const topicId = await server.client.topicId(id, server.app.get(Database) as never);
        return { id, topicId, sdk: server.sdks.at(-1)! };
    }

    test("subscribed, then telemetry, until the session ends", async () => {
        server = await startServer();
        const { id, topicId, sdk } = await running();
        const live = await LiveConnection.open(server.url);
        const answer = await live.subscribe(id, [topicId], "my-request");
        assert.equal(answer.type, "subscribed");
        assert.equal(answer.type === "subscribed" && answer.requestId, "my-request");
        const sample = sdk.emit();
        await until("13 metrics", () => live.of("telemetry").length === 13);
        const messages = live.of("telemetry");
        assert.deepEqual(
            messages.map((m) => m.streamSequence),
            messages.map((_, i) => i + 1),
        );
        assert.equal(messages[0]!.sample.receivedUnixNs, String(sample.receivedUnixNs));
        assert.deepEqual(messages[1]!.sample.reading, { quality: "NON_FINITE", value: null });
        assert.ok(live.texts.every((text) => !text.includes("Mono")));

        const second = await live.subscribe(id, [topicId], "again");
        assert.equal(second.type === "error" && second.code, "CONFLICT");
        assert.equal(second.streamSequence, 14);
        await server.client.stopSession(id);
        assert.equal((await live.closed).code, 1000);
    });

    test("a request that cannot be served gets an error and may be repeated", async () => {
        server = await startServer();
        const { id, topicId } = await running();
        const live = await LiveConnection.open(server.url);
        live.socket.send("nonsense");
        await until("an error", () => live.messages.length === 1);
        const code = async (sessionId: string, topics: string[]) => {
            const answer = await live.subscribe(sessionId, topics, "r");
            assert.equal(answer.type, "error");
            assert.equal(answer.subscriptionId, null);
            return answer.type === "error" && answer.requestId === "r" && answer.code;
        };
        assert.equal(live.of("error")[0]!.code, "INVALID_ARGUMENT");
        assert.equal(await code(id, []), "INVALID_ARGUMENT");
        assert.equal(await code("unknown", [topicId]), "NOT_FOUND");
        assert.equal(await code(id, ["unknown"]), "NOT_FOUND");
        assert.equal((await live.subscribe(id, [topicId])).type, "subscribed");
        await server.client.stopSession(id);
        const late = await LiveConnection.open(server.url);
        const ended = await late.subscribe(id, [topicId]);
        assert.equal(ended.type === "error" && ended.code, "CONFLICT");
    });

    test("a client that does not read gets a gap and does not slow the others", async () => {
        server = await startServer({ streaming: { highWaterBytes: 20_000 } });
        const { id, topicId, sdk } = await running();
        const slow = await LiveConnection.open(server.url);
        const fast = await LiveConnection.open(server.url);
        await slow.subscribe(id, [topicId]);
        await fast.subscribe(id, [topicId]);
        slow.socket.pause();
        const rounds = 2_000;
        for (let i = 0; i < rounds; i++) {
            sdk.emit();
            if (i % 10 === 0) await new Promise(setImmediate);
        }
        const last = String(rounds);
        const seen = (live: LiveConnection) =>
            live.of("telemetry").some(({ sample }) => String(sample.native?.sequence) === last);
        await until("the fast client to be done", () => seen(fast));
        assert.equal(slow.of("gap").length, 0);
        slow.socket.resume();
        await until("the slow client to catch up", () => seen(slow));
        const dropped = slow.of("gap").reduce((sum, gap) => sum + gap.dropped, 0);
        assert.ok(dropped > 0);
        assert.equal(slow.of("telemetry").length + dropped, rounds * 13);
        const sequences = slow.messages.map(({ streamSequence }) => streamSequence);
        assert.deepEqual(
            sequences,
            sequences.map((_, i) => i),
        );
    });

    test("connections without a subscription or from another site are closed", async () => {
        server = await startServer({ streaming: { subscribeTimeoutMs: 50 } });
        const live = await LiveConnection.open(server.url);
        assert.equal((await live.closed).code, 1008);
        await assert.rejects(
            LiveConnection.open(server.url, { origin: "https://evil.example" }),
            /403/,
        );
    });
});
