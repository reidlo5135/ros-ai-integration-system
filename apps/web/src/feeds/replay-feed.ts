import {
    REPLAY_WS_PATH,
    ReplayServerMessageSchema,
    SCHEMA_VERSION,
    type FeatureManifest,
    type ReplayControl,
    type ReplayFrame,
    type ReplayInfo,
    type ReplayPlayback,
    type ReplayRun,
    type ReplaySubscribe,
} from "@rais/contracts";
import { api, ApiFailure, apiPages, messageOf, webSocketUrl } from "../api/client.ts";
import { metricsFromFrame, type OdometryFrame, type TfFrame } from "../data/odometry.ts";
import { TelemetryStore } from "../data/telemetry-store.ts";
import { TfTree } from "../data/tf-tree.ts";
import { msToNs, nsToMs } from "../data/time.ts";
import { Trace } from "../data/trace.ts";
import { Observable } from "./observable.ts";

export type ReplayRecording = ReplayInfo["recordings"][number];
export type ReplayStatus = "idle" | "opening" | "ready" | "failed";

const PAGE = 500;
/** How much is read back, so that charts are not empty after a seek. */
const BACKFILL_FRAMES = 2_000;
const BACKFILL_MS = 30_000;
const TF_LOOKBACK_MS = 5_000;
/** A longer path is drawn from samples. */
const MAX_PATH_FRAMES = 5_000;
const PATH_SAMPLES = 200;

/** One replay run: its playback, and the data at and before the playhead. */
export class ReplayFeed extends Observable {
    readonly store = new TelemetryStore();
    readonly tf = new TfTree();
    /** The path of the whole recording. */
    readonly path = new Trace(PATH_SAMPLES + MAX_PATH_FRAMES, 0);
    pathVersion = 0;
    status: ReplayStatus = "idle";
    lastError: string | null = null;
    sessionId: string | null = null;
    recording: ReplayRecording | null = null;
    playback: ReplayPlayback | null = null;
    #run: ReplayRun | null = null;
    #socket: WebSocket | null = null;
    #feature: FeatureManifest | null = null;
    /** Everything that belongs to one open(), such as requests, ends with this. */
    #abort = new AbortController();
    #epoch = 0;
    /** Frames that arrive while the ones before them are still being read. */
    #waiting: ReplayFrame[] | null = null;
    #staticTf: TfFrame[] = [];

    get isOpen(): boolean {
        return this.#run !== null;
    }

    async open(
        sessionId: string,
        recording: ReplayRecording,
        feature: FeatureManifest | null,
        startMs?: number,
    ): Promise<void> {
        this.close();
        const { signal } = this.#abort;
        this.sessionId = sessionId;
        this.recording = recording;
        this.#feature = feature;
        this.#set("opening", null);
        const { range, recordingId } = recording;
        if (!range) return this.#set("failed", "기록에 메시지가 없습니다");
        const startAtUnixNs = startMs === undefined ? range.from : clampNs(startMs, range);
        const created = api("createReplayRun", {
            params: { sessionId },
            body: { recordingId, startAtUnixNs },
        });
        try {
            const [staticTf, run] = await Promise.all([this.#readStaticTf(signal), created]);
            signal.throwIfAborted();
            this.#staticTf = staticTf;
            this.#run = run;
            this.playback = run;
            this.#epoch = run.epoch;
            this.#connect(run.id, signal);
            void this.#readPath(signal);
            await this.#backfill(run);
        } catch (error) {
            // The server may still have made the run, or may be about to.
            void created.then(({ id }) => deleteRun(id)).catch(() => {});
            if (!signal.aborted) this.#set("failed", messageOf(error));
        }
    }

    close(): void {
        this.#abort.abort();
        this.#abort = new AbortController();
        const socket = this.#socket;
        this.#socket = null;
        socket?.close(1000);
        if (this.#run) void deleteRun(this.#run.id);
        this.#run = null;
        this.sessionId = null;
        this.recording = null;
        this.playback = null;
        this.#waiting = null;
        this.path.clear();
        this.pathVersion += 1;
        this.store.clear();
        this.tf.clear();
        this.#set("idle", null);
    }

    async control(control: ReplayControl): Promise<void> {
        const run = this.#run;
        if (!run) return;
        try {
            const next = await api("controlReplay", {
                params: { replayId: run.id },
                body: control,
            });
            if (this.#run === run) this.#setPlayback(next);
        } catch (error) {
            if (this.#run !== run) return;
            const gone = error instanceof ApiFailure && error.code === "NOT_FOUND";
            this.#set(gone ? "failed" : this.status, messageOf(error));
        }
    }

    seek(ms: number): Promise<void> {
        const range = this.recording?.range;
        if (!range) return Promise.resolve();
        return this.control({ action: "seek", unixNs: clampNs(ms, range) });
    }

    async toggle(): Promise<void> {
        const { playback } = this;
        if (!playback) return;
        if (playback.state === "PLAYING") return this.control({ action: "pause" });
        if (playback.state === "ENDED") {
            await this.control({ action: "seek", unixNs: playback.range.from });
        }
        await this.control({ action: "play" });
    }

    /** Starts over at the last position, after the run or the connection was lost. */
    reopen(): Promise<void> {
        const { sessionId, recording, playback } = this;
        if (!sessionId || !recording) return Promise.resolve();
        const at = playback ? nsToMs(playback.positionUnixNs) : undefined;
        return this.open(sessionId, recording, this.#feature, at);
    }

    #set(status: ReplayStatus, error: string | null): void {
        this.status = status;
        this.lastError = error;
        this.changed();
    }

    #connect(replayId: string, signal: AbortSignal): void {
        const socket = new WebSocket(webSocketUrl(REPLAY_WS_PATH));
        this.#socket = socket;
        socket.onopen = () => {
            const message: ReplaySubscribe = {
                schemaVersion: SCHEMA_VERSION,
                type: "replay.subscribe",
                requestId: crypto.randomUUID(),
                replayId,
            };
            socket.send(JSON.stringify(message));
        };
        socket.onmessage = ({ data }) => {
            if (this.#socket === socket) this.#receive(String(data));
        };
        socket.onclose = ({ code, reason }) => {
            if (this.#socket !== socket || signal.aborted) return;
            this.#socket = null;
            this.#set("failed", `Replay 연결이 끊겼습니다 (${code}${reason && `, ${reason}`})`);
        };
    }

    #receive(data: string): void {
        const result = ReplayServerMessageSchema.safeParse(JSON.parse(data));
        if (!result.success) return this.#set(this.status, "서버 메시지가 계약과 다릅니다");
        const message = result.data;
        switch (message.type) {
            case "replay.frame":
                if (message.epoch !== this.#epoch) return;
                if (this.#waiting) this.#waiting.push(message.frame);
                else this.#add(message.frame);
                return;
            case "replay.ready":
                this.#set("ready", null);
                return this.#setPlayback(message.playback);
            case "replay.state":
                return this.#setPlayback(message.playback);
            case "replay.ended":
                this.#setPlayback(message.playback);
                if (message.reason === "DELETED") this.#set("failed", "Replay가 삭제되었습니다");
                return;
            case "error":
                this.#set("failed", message.message);
        }
    }

    /** Answers to REST calls and messages of the socket can overtake each other. */
    #setPlayback(playback: ReplayPlayback): void {
        if (playback.epoch < this.#epoch) return;
        const sought = playback.epoch > this.#epoch;
        this.#epoch = playback.epoch;
        const { sessionId, recordingId, state, positionUnixNs, range, speed, epoch } = playback;
        this.playback = { sessionId, recordingId, state, positionUnixNs, range, speed, epoch };
        if (state === "FAILED") this.#set("failed", "기록을 읽지 못했습니다");
        if (sought) void this.#backfill(playback);
        this.changed();
    }

    #add(frame: ReplayFrame): void {
        if (frame.kind === "tf") {
            for (const transform of frame.transforms) this.tf.set(transform);
            return;
        }
        const ms = nsToMs(frame.recordedAtUnixNs);
        const topic = this.recording?.topics.find(({ topicId }) => topicId === frame.topicId);
        for (const [metric, value] of metricsFromFrame(frame, topic?.name, this.#feature)) {
            this.store.push(metric, ms, value);
        }
        if (frame.frameId) this.store.frameId = frame.frameId;
        if (frame.childFrameId) this.store.childFrameId = frame.childFrameId;
        this.store.commitPose();
    }

    /** Shows the state at the playhead, then lets the frames through that came in the meantime. */
    async #backfill({ epoch, positionUnixNs, range }: ReplayPlayback): Promise<void> {
        const { signal } = this.#abort;
        const isCurrent = () => !signal.aborted && this.#epoch === epoch;
        this.#waiting = [];
        this.store.clear();
        this.tf.clear();
        const position = nsToMs(positionUnixNs);
        const start = nsToMs(range.from);
        // Pages are in ascending order, so the window has to be short enough to be read fully.
        const window = (kind: "odometry" | "tf", frames: number, limitMs: number) => {
            const perMs = this.#countOf(kind) / Math.max(1, nsToMs(range.to) - start);
            return Math.max(start, position - Math.min(limitMs, frames / Math.max(perMs, 1e-6)));
        };
        try {
            const to = String(BigInt(positionUnixNs) + 1n);
            const [odometry, tf] = await Promise.all([
                this.#read(
                    "odometry",
                    window("odometry", BACKFILL_FRAMES, BACKFILL_MS),
                    to,
                    BACKFILL_FRAMES + PAGE,
                    signal,
                ),
                this.#read("tf", window("tf", PAGE, TF_LOOKBACK_MS), to, 2 * PAGE, signal),
            ]);
            if (!isCurrent()) return;
            for (const { recordedAtUnixNs, transforms } of this.#staticTf) {
                if (nsToMs(recordedAtUnixNs) <= position) {
                    for (const transform of transforms) this.tf.set(transform);
                }
            }
            for (const frame of [...tf, ...odometry]) this.#add(frame);
        } catch (error) {
            if (!isCurrent()) return;
            this.lastError = `이전 구간을 읽지 못했습니다: ${messageOf(error)}`;
        }
        const waiting: ReplayFrame[] = this.#waiting ?? [];
        this.#waiting = null;
        for (const frame of waiting) this.#add(frame);
        this.changed();
    }

    #countOf(kind: ReplayFrame["kind"]): number {
        const type = kind === "tf" ? "tf2_msgs/msg/TFMessage" : "nav_msgs/msg/Odometry";
        return (this.recording?.topics ?? [])
            .filter(({ messageType }) => messageType === type)
            .reduce((sum, { messageCount }) => sum + messageCount, 0);
    }

    async #read<Kind extends ReplayFrame["kind"]>(
        kind: Kind,
        fromMs: number,
        to: string,
        maxItems: number,
        signal: AbortSignal,
        topicId?: string,
    ): Promise<Extract<ReplayFrame, { kind: Kind }>[]> {
        const { sessionId, recording } = this;
        const range = recording!.range!;
        const from = clampNs(fromMs, range);
        if (this.#countOf(kind) === 0 || BigInt(from) >= BigInt(to)) return [];
        const { recordingId } = recording!;
        const limit = Math.min(PAGE, maxItems);
        const frames = await apiPages(
            (cursor) =>
                api(
                    "listReplayFrames",
                    {
                        params: { sessionId: sessionId! },
                        query: { recordingId, from, to, kind, topicId, limit, cursor },
                    },
                    { signal },
                ),
            maxItems,
        );
        return frames as Extract<ReplayFrame, { kind: Kind }>[];
    }

    /** Static transforms are sent once, often long before the playhead. */
    async #readStaticTf(signal: AbortSignal): Promise<TfFrame[]> {
        const { topics, range } = this.recording!;
        const statics = topics.filter(
            ({ name, messageType }) =>
                messageType === "tf2_msgs/msg/TFMessage" && name.endsWith("_static"),
        );
        const frames = await Promise.all(
            statics.map(({ topicId }) =>
                this.#read("tf", nsToMs(range!.from), range!.to, 2 * PAGE, signal, topicId),
            ),
        );
        return frames.flat();
    }

    async #readPath(signal: AbortSignal): Promise<void> {
        const range = this.recording!.range!;
        const [from, to] = [nsToMs(range.from), nsToMs(range.to)];
        const add = (frames: OdometryFrame[]) => {
            if (signal.aborted) return;
            for (const { position } of frames) {
                if (position.x !== null && position.y !== null) {
                    this.path.push(position.x, position.y, position.z ?? 0);
                }
            }
            this.pathVersion += 1;
            this.changed();
        };
        try {
            if (this.#countOf("odometry") <= MAX_PATH_FRAMES) {
                add(await this.#read("odometry", from, range.to, MAX_PATH_FRAMES, signal));
                return;
            }
            const step = (to - from) / PATH_SAMPLES;
            const samples: OdometryFrame[] = [];
            for (let i = 0; i < PATH_SAMPLES && !signal.aborted; ++i) {
                const end = i === PATH_SAMPLES - 1 ? range.to : msToNs(from + (i + 1) * step);
                samples.push(...(await this.#read("odometry", from + i * step, end, 1, signal)));
            }
            add(samples);
        } catch (error) {
            if (signal.aborted) return;
            this.#set(this.status, `전체 경로를 읽지 못했습니다: ${messageOf(error)}`);
        }
    }
}

/** Also while the page is being closed. If it fails, the server deletes the run when it is idle. */
async function deleteRun(replayId: string): Promise<void> {
    await api("deleteReplay", { params: { replayId } }, { keepalive: true }).catch(() => {});
}

/** Milliseconds are less exact than the range, so both ends need a limit. */
function clampNs(ms: number, { from, to }: { from: string; to: string }): string {
    const [ns, first, last] = [BigInt(msToNs(ms)), BigInt(from), BigInt(to) - 1n];
    return String(ns < first ? first : ns > last ? last : ns);
}
