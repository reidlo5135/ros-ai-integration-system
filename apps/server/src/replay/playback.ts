import {
    toUnixNs,
    type ReplayControl,
    type ReplayFrame,
    type ReplayPlayback,
    type ReplayRun,
} from "@rais/contracts";
import { ApiException } from "../common/errors.js";
import type { FrameQuery } from "./mcap-reader.js";

export interface PlaybackSource {
    /** Frames in order. "after" of the next call is the "last" of this one. */
    read(
        after: FrameQuery["after"],
        from: bigint,
    ): Promise<{ frames: ReplayFrame[]; last: FrameQuery["after"]; done: boolean }>;
}

export interface PlaybackListener {
    onFrame(frame: ReplayFrame, epoch: number): void;
    onState(playback: ReplayPlayback): void;
    onEnded(playback: ReplayPlayback & { state: "ENDED" }): void;
}

/** Asks for more when fewer frames than this are left. */
const LOW_WATER_FRAMES = 500;
const STATE_INTERVAL_MS = 250;
const MIN_TICK_MS = 4;

/**
 * The clock of one replay run. It hands out frames when their time has come. If the reader cannot
 * keep up, the clock waits, so no frame is skipped at any speed.
 */
export class Playback {
    #state: ReplayRun["state"] = "PAUSED";
    #epoch = 0;
    /** The position at #anchorMs of performance.now(). */
    #position: bigint;
    #anchorMs = 0;
    #speed: number;
    #buffer: ReplayFrame[] = [];
    #next = 0;
    #after: FrameQuery["after"] = null;
    #from: bigint;
    #done = false;
    #loading = false;
    #timer: NodeJS.Timeout | undefined;
    #lastStateMs = 0;
    #disposed = false;
    readonly #range: { from: bigint; to: bigint };

    constructor(
        private readonly run: Pick<ReplayRun, "id" | "sessionId" | "recordingId" | "range">,
        start: { position: bigint; speed: number },
        private readonly source: PlaybackSource,
        private readonly listener: PlaybackListener,
    ) {
        this.#range = { from: BigInt(run.range.from), to: BigInt(run.range.to) };
        this.#checkPosition(start.position);
        this.#position = start.position;
        this.#from = start.position;
        this.#speed = start.speed;
        void this.#load();
    }

    toRun(): ReplayRun {
        return { id: this.run.id, ...this.playback() };
    }

    playback(): ReplayPlayback {
        const { sessionId, recordingId, range } = this.run;
        return {
            sessionId,
            recordingId,
            state: this.#state,
            positionUnixNs: toUnixNs(this.#position),
            range,
            speed: this.#speed,
            epoch: this.#epoch,
        };
    }

    control(control: ReplayControl): ReplayRun {
        if (this.#state === "FAILED") {
            throw new ApiException("CONFLICT", "The replay failed; create another run");
        }
        this.#emitDue();
        switch (control.action) {
            case "play":
                if (this.#state === "ENDED") {
                    throw new ApiException("CONFLICT", "The replay is at its end; seek first");
                }
                if (this.#state === "PAUSED") this.#setState("PLAYING");
                break;
            case "pause":
                if (this.#state === "PLAYING") this.#setState("PAUSED");
                break;
            case "speed":
                this.#speed = control.speed;
                this.#publishState();
                break;
            case "seek":
                this.#seek(BigInt(control.unixNs));
        }
        this.#schedule();
        return this.toRun();
    }

    /** Ends the clock. Returns the last position, for the clients. */
    dispose(): ReplayPlayback & { state: "ENDED" } {
        this.#advance();
        this.#state = "ENDED";
        this.#disposed = true;
        clearTimeout(this.#timer);
        return { ...this.playback(), state: "ENDED" };
    }

    #seek(position: bigint): void {
        this.#checkPosition(position);
        this.#epoch += 1;
        this.#position = position;
        this.#anchorMs = performance.now();
        this.#from = position;
        this.#after = null;
        this.#buffer = [];
        this.#next = 0;
        this.#done = false;
        this.#loading = false;
        if (this.#state === "ENDED") this.#state = "PAUSED";
        this.#publishState();
        void this.#load();
    }

    #checkPosition(position: bigint): void {
        if (position < this.#range.from || position >= this.#range.to) {
            throw new ApiException("INVALID_ARGUMENT", "The time is outside of the recording");
        }
    }

    async #load(): Promise<void> {
        const epoch = this.#epoch;
        this.#loading = true;
        try {
            const { frames, last, done } = await this.source.read(this.#after, this.#from);
            if (this.#disposed || epoch !== this.#epoch) return;
            this.#advance(); // the time it waited for these frames does not count
            this.#buffer = this.#buffer.slice(this.#next).concat(frames);
            this.#next = 0;
            this.#after = last ?? this.#after;
            this.#done = done;
            this.#loading = false;
            this.#schedule();
        } catch {
            // The source reports the reason; the contract has no place for it.
            if (this.#disposed || epoch !== this.#epoch) return;
            clearTimeout(this.#timer);
            this.#advance();
            this.#setState("FAILED");
        }
    }

    /** Moves the position to now, but not past what is loaded. */
    #advance(): void {
        if (this.#state !== "PLAYING") return;
        const now = performance.now();
        const elapsed = BigInt(Math.round((now - this.#anchorMs) * 1e6 * this.#speed));
        this.#anchorMs = now;
        const last = this.#buffer.at(-1);
        const limit = this.#done
            ? this.#range.to
            : this.#next < this.#buffer.length
              ? BigInt(last!.recordedAtUnixNs)
              : this.#position;
        const target = this.#position + elapsed;
        this.#position = target < limit ? target : limit;
    }

    #emitDue(): void {
        this.#advance();
        for (let frame = this.#buffer[this.#next]; frame; frame = this.#buffer[this.#next]) {
            if (BigInt(frame.recordedAtUnixNs) > this.#position) break;
            this.#next += 1;
            this.listener.onFrame(frame, this.#epoch);
        }
    }

    #tick(): void {
        this.#emitDue();
        const left = this.#buffer.length - this.#next;
        if (left < LOW_WATER_FRAMES && !this.#done && !this.#loading) void this.#load();
        if (this.#done && left === 0 && this.#position >= this.#range.to) {
            this.#state = "ENDED";
            this.listener.onEnded({ ...this.playback(), state: "ENDED" });
            return;
        }
        if (performance.now() - this.#lastStateMs >= STATE_INTERVAL_MS) this.#publishState();
        this.#schedule();
    }

    #schedule(): void {
        clearTimeout(this.#timer);
        if (this.#state !== "PLAYING") return;
        const next = this.#buffer[this.#next];
        const due = next ? BigInt(next.recordedAtUnixNs) : this.#range.to;
        const wait = Number(due - this.#position) / 1e6 / this.#speed;
        const delay = Math.min(Math.max(wait, MIN_TICK_MS), STATE_INTERVAL_MS);
        this.#timer = setTimeout(() => this.#tick(), delay);
    }

    #setState(state: ReplayRun["state"]): void {
        this.#state = state;
        this.#anchorMs = performance.now();
        this.#publishState();
    }

    #publishState(): void {
        this.#lastStateMs = performance.now();
        this.listener.onState(this.playback());
    }
}
