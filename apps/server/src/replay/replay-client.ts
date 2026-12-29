import { SCHEMA_VERSION, type ReplayPlayback, type ReplayServerMessage } from "@rais/contracts";
import type { WebSocket } from "ws";

const TRY_AGAIN_LATER = 1013;

export type Body = ReplayServerMessage extends infer M
    ? M extends ReplayServerMessage
        ? Omit<M, "schemaVersion" | "replayId" | "streamSequence">
        : never
    : never;

/** The contract has no gap message for a replay, so a client that is too slow is disconnected. */
export class ReplayClient {
    #sequence = 0;

    constructor(
        private readonly socket: WebSocket,
        private readonly replayId: string,
        private readonly highWaterBytes: number,
    ) {}

    ready(requestId: string, playback: ReplayPlayback): void {
        this.send({ type: "replay.ready", requestId, playback });
    }

    send(body: Body): void {
        if (this.socket.readyState !== this.socket.OPEN) return;
        if (this.socket.bufferedAmount > this.highWaterBytes) {
            this.close(TRY_AGAIN_LATER, "The client is too slow");
            return;
        }
        const context = { schemaVersion: SCHEMA_VERSION, replayId: this.replayId };
        this.socket.send(JSON.stringify({ ...context, streamSequence: this.#sequence++, ...body }));
    }

    close(code: number, reason: string): void {
        this.socket.close(code, reason);
    }
}
