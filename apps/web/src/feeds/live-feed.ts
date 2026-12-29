import {
    LIVE_WS_PATH,
    LiveServerMessageSchema,
    SCHEMA_VERSION,
    type LiveSubscribe,
    type MetricObservation,
} from "@rais/contracts";
import { api, messageOf, webSocketUrl } from "../api/client.ts";
import { TelemetryStore } from "../data/telemetry-store.ts";
import { nsToMs } from "../data/time.ts";
import { Observable } from "./observable.ts";

export type LiveStatus = "idle" | "waiting" | "connecting" | "live" | "reconnecting" | "ended";

const NORMAL_CLOSURE = 1000;
const ODOMETRY_TYPE = "nav_msgs/msg/Odometry";
const TOPIC_RETRY_MS = 1_000;
const MAX_RETRY_MS = 10_000;

/** The running session over /ws/v1/live. It reconnects until stop(), or until the session ends. */
export class LiveFeed extends Observable {
    readonly store = new TelemetryStore();
    status: LiveStatus = "idle";
    sessionId: string | null = null;
    /** Samples the server left out, because this client was too slow. */
    dropped = 0;
    lastError: string | null = null;
    #socket: WebSocket | null = null;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #attempts = 0;
    /** Metrics of one message arrive one by one and share the sequence number. */
    #sequence: number | null = null;

    start(sessionId: string): void {
        if (this.sessionId === sessionId && this.status !== "ended") return;
        this.stop();
        this.store.clear();
        this.sessionId = sessionId;
        this.dropped = 0;
        this.#attempts = 0;
        void this.#findTopics(sessionId);
    }

    stop(): void {
        clearTimeout(this.#timer);
        this.sessionId = null;
        const socket = this.#socket;
        this.#socket = null; // its events are ignored from now on
        socket?.close(NORMAL_CLOSURE);
        this.#set("idle", null);
    }

    #set(status: LiveStatus, error: string | null): void {
        this.status = status;
        this.lastError = error;
        this.changed();
    }

    async #findTopics(sessionId: string): Promise<void> {
        this.#set("waiting", null);
        let error: string | null = null;
        try {
            const { topics } = await api("getSession", { params: { sessionId } });
            if (this.sessionId !== sessionId) return;
            // Others may be recorded, but only the one that the SDK observes sends anything.
            const found = topics.filter(({ messageType }) => messageType === ODOMETRY_TYPE);
            if (found.length > 0) {
                return this.#connect(
                    sessionId,
                    found.map(({ id }) => id),
                );
            }
            error = "이 세션에는 Odometry topic이 없습니다";
        } catch (reason) {
            if (this.sessionId !== sessionId) return;
            error = messageOf(reason);
        }
        this.#set("waiting", error);
        this.#timer = setTimeout(() => void this.#findTopics(sessionId), TOPIC_RETRY_MS);
    }

    #connect(sessionId: string, topicIds: string[]): void {
        this.#set(this.#attempts === 0 ? "connecting" : "reconnecting", this.lastError);
        const socket = new WebSocket(webSocketUrl(LIVE_WS_PATH));
        this.#socket = socket;
        this.#sequence = null;
        socket.onopen = () => {
            const message: LiveSubscribe = {
                schemaVersion: SCHEMA_VERSION,
                type: "subscribe",
                requestId: crypto.randomUUID(),
                sessionId,
                topicIds,
            };
            socket.send(JSON.stringify(message));
        };
        socket.onmessage = ({ data }) => {
            if (this.#socket === socket) this.#receive(String(data));
        };
        socket.onclose = ({ code, reason }) => {
            if (this.#socket !== socket) return;
            this.#socket = null;
            if (code === NORMAL_CLOSURE) return this.#set("ended", null);
            const error = this.lastError ?? `연결이 끊겼습니다 (${code}${reason && `, ${reason}`})`;
            this.#set("reconnecting", error);
            const delay = Math.min(MAX_RETRY_MS, 500 * 2 ** this.#attempts++);
            this.#timer = setTimeout(() => void this.#reconnect(sessionId, topicIds), delay);
        };
    }

    /** After a restart of the server the session is over, and no socket would ever say so. */
    async #reconnect(sessionId: string, topicIds: string[]): Promise<void> {
        try {
            const { state } = await api("getSession", { params: { sessionId } });
            if (this.sessionId !== sessionId) return;
            if (state === "STOPPED" || state === "FAILED") return this.#set("ended", null);
        } catch {
            if (this.sessionId !== sessionId) return;
            // The attempt below fails as well, and the next one follows.
        }
        this.#connect(sessionId, topicIds);
    }

    #receive(data: string): void {
        const result = LiveServerMessageSchema.safeParse(JSON.parse(data));
        if (!result.success) return this.#set(this.status, "서버 메시지가 계약과 다릅니다");
        const message = result.data;
        switch (message.type) {
            case "telemetry":
                return this.#add(message.sample);
            case "gap":
                this.dropped += message.dropped;
                return this.changed();
            case "subscribed":
                this.#attempts = 0;
                return this.#set("live", null);
            case "error":
                this.#set(this.status, message.message);
                // Without a subscription this connection is of no use.
                if (message.subscriptionId === null) this.#socket?.close(4000);
        }
    }

    #add({ metric, receivedUnixNs, reading, native }: MetricObservation): void {
        const sequence = native?.sequence ?? null;
        if (sequence !== this.#sequence) {
            this.store.commitPose();
            this.#sequence = sequence;
        }
        this.store.push(metric, nsToMs(receivedUnixNs), reading.value ?? NaN);
    }
}
