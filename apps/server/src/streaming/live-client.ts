import type { ApiError, LiveServerMessage, MetricObservation } from "@rais/contracts";
import { SCHEMA_VERSION } from "@rais/contracts";

/** The part of a WebSocket that is needed here. */
export interface LiveSocket {
    readonly bufferedAmount: number;
    send(data: string, done: (error?: Error) => void): void;
}

export interface Publication {
    key: string;
    topicId: string;
    json: string;
}

export function toPublication(sample: MetricObservation): Publication {
    // Serialized once, however many clients there are.
    return {
        key: `${sample.topicId}/${sample.metric}`,
        topicId: sample.topicId,
        json: JSON.stringify(sample),
    };
}

/** One live subscription. A slow client gets the latest value per metric, and a gap message. */
export class LiveClient {
    readonly #topicIds: Set<string>;
    readonly #waiting = new Map<string, Publication>();
    #sequence = 0;
    #gap = 0;
    dropped = 0;

    constructor(
        private readonly socket: LiveSocket,
        private readonly highWaterBytes: number,
        readonly subscriptionId: string,
        readonly sessionId: string,
        requestId: string,
        topicIds: string[],
    ) {
        this.#topicIds = new Set(topicIds);
        this.#send({ type: "subscribed", requestId, topicIds });
    }

    publish(publication: Publication): void {
        if (!this.#topicIds.has(publication.topicId)) return;
        if (this.#waiting.size === 0 && !this.#isFull()) {
            this.#sendTelemetry(publication);
            return;
        }
        if (this.#waiting.delete(publication.key)) {
            this.#gap += 1;
            this.dropped += 1;
        }
        // Deleted first, so that the map stays in the order of arrival.
        this.#waiting.set(publication.key, publication);
    }

    error(error: ApiError): void {
        this.#send({ type: "error", ...error });
    }

    #isFull(): boolean {
        return this.socket.bufferedAmount > this.highWaterBytes;
    }

    /** Runs after each message has left. A full buffer always has such a message ahead. */
    readonly #drain = (): void => {
        if (this.#waiting.size === 0 || this.#isFull()) return;
        if (this.#gap > 0) {
            const dropped = this.#gap;
            this.#gap = 0;
            this.#send({ type: "gap", reason: "BACKPRESSURE", dropped });
        }
        for (const [key, publication] of this.#waiting) {
            if (this.#isFull()) return;
            this.#waiting.delete(key);
            this.#sendTelemetry(publication);
        }
    };

    #sendTelemetry({ json }: Publication): void {
        const head = JSON.stringify({ ...this.#context(), type: "telemetry" });
        this.socket.send(`${head.slice(0, -1)},"sample":${json}}`, this.#drain);
    }

    #send(
        body: LiveServerMessage extends infer M
            ? M extends LiveServerMessage
                ? Omit<M, "schemaVersion" | "subscriptionId" | "sessionId" | "streamSequence">
                : never
            : never,
    ): void {
        this.socket.send(JSON.stringify({ ...this.#context(), ...body }), this.#drain);
    }

    #context() {
        return {
            schemaVersion: SCHEMA_VERSION,
            subscriptionId: this.subscriptionId,
            sessionId: this.sessionId,
            streamSequence: this.#sequence++,
        };
    }
}
