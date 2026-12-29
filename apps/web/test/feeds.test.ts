import type { ReplayFrame } from "@rais/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveFeed } from "../src/feeds/live-feed.ts";
import { ReplayFeed } from "../src/feeds/replay-feed.ts";
import {
    AMR,
    FakeApi,
    FakeSocket,
    framesOf,
    ns,
    ODOM,
    odometry,
    playback,
    recording,
    Refusal,
    run,
    session,
    T0,
    observation,
    storedSample,
    TF_STATIC,
    tfFrame,
    transform,
    windowPage,
    type Call,
} from "./support.ts";

beforeEach(() => FakeSocket.install());
afterEach(() => void vi.useRealTimers());

const context = { schemaVersion: 1, subscriptionId: "sub-1", sessionId: "ses-1" };
const subscribed = {
    ...context,
    type: "subscribed",
    streamSequence: 0,
    requestId: "req-1",
    topicIds: [ODOM],
};

describe("LiveFeed", () => {
    const live = () => FakeSocket.last("/ws/v1/live");
    const sample = (metric: string, value: number | null, sequence: number) => ({
        ...context,
        type: "telemetry",
        streamSequence: sequence,
        sample: observation(metric, sequence, value, sequence),
    });
    const connect = async (feed: LiveFeed) => {
        feed.start("ses-1");
        await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(1));
        live().onopen!();
        live().receive(subscribed);
    };
    const answers = {
        listTelemetry: windowPage([storedSample]),
        getSession: session("ses-1", "RUNNING"),
    };

    it("subscribes to the topic of the first sample and stores what arrives", async () => {
        new FakeApi(answers);
        const feed = new LiveFeed();
        await connect(feed);
        expect(live().sent[0]).toMatchObject({ type: "subscribe", topicIds: [ODOM] });
        expect(feed.status).toBe("live");
        for (const [x, sequence] of [
            [1, 1],
            [2, 2],
            [3, 3],
        ] as const) {
            live().receive(sample("position.x", x, sequence));
            live().receive(sample("position.y", 0, sequence));
        }
        // The pose needs all metrics of one message, so it is one message behind.
        expect(feed.store.pose?.position).toEqual([2, 0, 0]);
        expect(feed.store.latest("position.x")).toBe(3);
        live().receive(sample("position.x", null, 4));
        expect(feed.store.latest("position.x")).toBeNull();
        live().receive({
            ...context,
            type: "gap",
            streamSequence: 9,
            reason: "BACKPRESSURE",
            dropped: 5,
        });
        expect(feed.dropped).toBe(5);
        feed.stop();
        expect(live().closedWith).toBe(1000);
        expect(feed.status).toBe("idle");
    });

    it("waits for the first sample of a session", async () => {
        vi.useFakeTimers();
        let items: (typeof storedSample)[] = [];
        const api = new FakeApi({ listTelemetry: () => windowPage(items) });
        const feed = new LiveFeed();
        feed.start("ses-1");
        await vi.advanceTimersByTimeAsync(2_500);
        expect(feed.status).toBe("waiting");
        expect(api.calls).toHaveLength(3);
        items = [storedSample];
        await vi.advanceTimersByTimeAsync(1_000);
        expect(FakeSocket.all).toHaveLength(1);
        feed.stop();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(api.calls).toHaveLength(4);
    });

    it("reconnects after a lost connection and keeps what it has", async () => {
        new FakeApi(answers);
        const feed = new LiveFeed();
        await connect(feed);
        live().receive(sample("position.x", 1, 1));
        vi.useFakeTimers();
        live().drop(1006);
        expect(feed.status).toBe("reconnecting");
        await vi.advanceTimersByTimeAsync(600);
        expect(FakeSocket.all).toHaveLength(2);
        live().onopen!();
        live().receive(subscribed);
        expect(feed.status).toBe("live");
        expect(feed.store.latest("position.x")).toBe(1);
        feed.stop();
    });

    it("does not reconnect to a session that ended", async () => {
        const api = new FakeApi({ ...answers });
        const feed = new LiveFeed();
        await connect(feed);
        vi.useFakeTimers();
        api.answers.getSession = session("ses-1", "FAILED");
        live().drop(1001);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(feed.status).toBe("ended");
        expect(FakeSocket.all).toHaveLength(1);
    });

    it("ends with the session, and says so when a message breaks the contract", async () => {
        new FakeApi(answers);
        const feed = new LiveFeed();
        await connect(feed);
        live().receive({ type: "something else" });
        expect(feed.lastError).toContain("계약");
        live().drop(1000);
        expect(feed.status).toBe("ended");
    });
});

describe("ReplayFeed", () => {
    const socket = () => FakeSocket.last("/ws/v1/replay");
    const frames: ReplayFrame[] = [
        ...Array.from({ length: 100 }, (_, i) => odometry(100 * i)),
        ...Array.from({ length: 100 }, (_, i) => tfFrame(100 * i, [transform("map", "odom", i)])),
        tfFrame(50, [transform("base_link", "laser", 0.2)], TF_STATIC),
    ];
    const message = (type: string, content: object, streamSequence = 1) => ({
        schemaVersion: 1,
        replayId: "rpl-1",
        type,
        streamSequence,
        ...content,
    });
    const ready = message("replay.ready", { requestId: "req-1", playback: playback() }, 0);
    const answers = (control: (call: Call) => unknown = () => run()) => ({
        createReplayRun: ({ body }: Call) =>
            run({ positionUnixNs: (body as { startAtUnixNs: string }).startAtUnixNs }),
        listReplayFrames: framesOf(frames),
        controlReplay: control,
        deleteReplay: undefined,
    });
    const open = async (api: FakeApi, startMs = 0) => {
        const feed = new ReplayFeed();
        await feed.open("ses-1", recording, AMR, T0 + startMs);
        expect(feed.lastError).toBeNull();
        socket().onopen!();
        socket().receive(ready);
        return feed;
    };

    it("fills in what comes before the playhead, with static transforms from any time", async () => {
        const feed = await open(new FakeApi(answers()), 5_000);
        expect(socket().sent[0]).toMatchObject({ type: "replay.subscribe", replayId: "rpl-1" });
        expect(feed.store.latest("position.x")).toBe(5);
        expect(feed.store.latest("amr-odom-x")).toBe(5);
        expect(feed.store.series("position.x")!.size).toBe(51);
        expect(feed.tf.pose("odom")!.matrix.elements[12]).toBe(50);
        expect(feed.tf.has("laser")).toBe(true);
        await vi.waitFor(() => expect(feed.path.count).toBe(100));
    });

    it("drops frames of an old epoch, and adds new ones after the part before them", async () => {
        const api = new FakeApi(
            answers(({ body }) =>
                run({ epoch: 1, positionUnixNs: (body as { unixNs: string }).unixNs }),
            ),
        );
        const feed = await open(api, 5_000);
        let answer = () => {};
        const held = new Promise<void>((resolve) => (answer = resolve));
        api.answers.listReplayFrames = async (call: Call) => {
            await held;
            return framesOf(frames)(call);
        };
        await feed.seek(T0 + 1_000);
        const frame = (epoch: number, ms: number, x: number) =>
            message("replay.frame", { epoch, frame: odometry(ms, x) });
        socket().receive(frame(0, 5_100, 777)); // was on its way when the seek came
        socket().receive(frame(1, 1_100, 1.1));
        expect(feed.store.latest("position.x")).toBeUndefined();
        answer();
        await vi.waitFor(() => expect(feed.store.latest("position.x")).toBe(1.1));
        const series = feed.store.series("position.x")!;
        expect(series.size).toBe(12);
        expect(series.time(0)).toBe(T0);
    });

    it("ignores an answer that is older than the state from the socket", async () => {
        const feed = await open(new FakeApi(answers(() => run({ epoch: 0, state: "PLAYING" }))));
        socket().receive(message("replay.state", { playback: playback({ epoch: 2 }) }));
        await feed.control({ action: "play" });
        expect(feed.playback).toMatchObject({ epoch: 2, state: "PAUSED" });
    });

    it("starts again from the beginning after the end", async () => {
        const api = new FakeApi(answers(() => run({ epoch: 1 })));
        const feed = await open(api, 9_000);
        const ended = playback({ state: "ENDED", positionUnixNs: ns(10_000) });
        socket().receive(message("replay.ended", { reason: "EOF", playback: ended }));
        await feed.toggle();
        expect(api.of("controlReplay").map(({ body }) => body)).toEqual([
            { action: "seek", unixNs: ns(0) },
            { action: "play" },
        ]);
    });

    it("never seeks to the end itself, which is outside of the range", async () => {
        const api = new FakeApi(answers());
        const feed = await open(api);
        await feed.seek(T0 + 99_000);
        const { unixNs } = api.of("controlReplay")[0]!.body as { unixNs: string };
        expect(BigInt(unixNs)).toBe(BigInt(ns(10_000)) - 1n);
    });

    it("deletes its run when it is closed, also when that happens while it opens", async () => {
        const api = new FakeApi(answers());
        const feed = await open(api);
        feed.close();
        expect(api.of("deleteReplay")[0]).toMatchObject({
            params: { replayId: "rpl-1" },
            keepalive: true,
        });
        expect(socket().closedWith).toBe(1000);
        const opening = feed.open("ses-1", recording, AMR);
        feed.close();
        await opening;
        expect(api.of("deleteReplay")).toHaveLength(2);
        expect(feed.status).toBe("idle");
        // Nor does a run stay behind if something else fails.
        api.answers.listReplayFrames = new Refusal(503, "UNAVAILABLE", "The reader ended");
        await feed.open("ses-1", recording, AMR);
        await vi.waitFor(() => expect(api.of("deleteReplay")).toHaveLength(3));
        expect(feed.lastError).toBe("The reader ended");
    });

    it("reports a lost connection and opens again at the same position", async () => {
        const api = new FakeApi(answers());
        const feed = await open(api, 4_000);
        socket().receive(
            message("replay.state", { playback: playback({ positionUnixNs: ns(4_500) }) }),
        );
        socket().drop(1013, "Too slow");
        expect(feed.status).toBe("failed");
        expect(feed.lastError).toContain("Too slow");
        await feed.reopen();
        expect(api.of("createReplayRun")[1]!.body).toMatchObject({ startAtUnixNs: ns(4_500) });
    });

    it("shows why a run could not be made", async () => {
        const refusal = new Refusal(429, "RATE_LIMITED", "Too many replay runs");
        new FakeApi({ ...answers(), createReplayRun: refusal });
        const feed = new ReplayFeed();
        await feed.open("ses-1", recording, null);
        expect([feed.status, feed.lastError]).toEqual(["failed", "Too many replay runs"]);
    });

    it("draws the path of a long recording from samples", async () => {
        const topics = recording.topics.map((topic) => ({ ...topic, messageCount: 50_000 }));
        const api = new FakeApi(answers());
        const feed = new ReplayFeed();
        await feed.open("ses-1", { ...recording, topics }, null);
        await vi.waitFor(() => expect(feed.path.count).toBeGreaterThan(90));
        const single = api.of("listReplayFrames").filter(({ query }) => query.limit === "1");
        expect(single).toHaveLength(200);
        feed.close();
    });
});
