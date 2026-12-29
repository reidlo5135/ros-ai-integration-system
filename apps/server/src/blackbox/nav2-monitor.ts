import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { Logger } from "@nestjs/common";
import { UnixNsSchema } from "@rais/contracts";
import { z } from "zod";
import { errorMessage } from "../common/errors.js";
import { newId } from "../common/ids.js";
import { within } from "../common/within.js";
import type { ConnectionProfile, ServerConfig } from "../config.js";

export type ObservedKind = "scan" | "tf" | "costmap";

export const OBSERVED_SOURCES = {
    scan: { setting: "scanTopic", messageType: "sensor_msgs/msg/LaserScan" },
    tf: { setting: "tfTopic", messageType: "tf2_msgs/msg/TFMessage" },
    costmap: { setting: "costmapTopic", messageType: "nav_msgs/msg/OccupancyGrid" },
} as const satisfies Record<ObservedKind, object>;

const NodeParametersSchema = z.union([
    z.object({ name: z.string(), t: UnixNsSchema, values: z.record(z.string(), z.json()) }),
    z.object({ name: z.string(), error: z.string() }),
]);

// The protocol is described in ros/nav2_monitor.py.
const MonitorMessageSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("ready") }),
    z.object({
        type: z.literal("status"),
        topic: z.string(),
        t: UnixNsSchema,
        aborted: z.array(z.string()),
    }),
    z.object({
        type: z.literal("observed"),
        counts: z.array(
            z.object({ kind: z.enum(["scan", "tf", "costmap"]), t: z.array(UnixNsSchema) }),
        ),
    }),
    z.object({
        type: z.literal("parameters"),
        id: z.string(),
        nodes: z.array(NodeParametersSchema),
    }),
]);

export type NodeParameters = z.infer<typeof NodeParametersSchema>;

export interface MonitorListener {
    onReady(): void;
    onStatus(topic: string, receivedUnixNs: bigint, abortedGoals: string[]): void;
    onObserved(kind: ObservedKind, receivedUnixNs: bigint[]): void;
    /** The monitor ended although nobody asked it to. */
    onExit(reason: string): void;
}

const DEFAULT_COMMAND = [
    "python3",
    fileURLToPath(new URL("../../ros/nav2_monitor.py", import.meta.url)),
];

/** The helper process that sees what @rais/sdk cannot subscribe to yet. */
export class Nav2Monitor {
    readonly #logger = new Logger(Nav2Monitor.name);
    readonly #child: ChildProcess;
    readonly #exited: Promise<void>;
    readonly #requests = new Map<string, (nodes: NodeParameters[] | null) => void>();
    #stopping = false;
    #running = true;

    constructor(
        profile: ConnectionProfile,
        nav2: NonNullable<ConnectionProfile["nav2"]>,
        options: ServerConfig["blackbox"],
        listener: MonitorListener,
    ) {
        const sources = Object.entries(OBSERVED_SOURCES).flatMap(
            ([kind, { setting, messageType }]) => {
                const topic = nav2[setting];
                return topic === undefined ? [] : [{ kind, topic, type: messageType }];
            },
        );
        const [file, ...args] = options.monitorCommand ?? DEFAULT_COMMAND;
        this.#child = spawn(
            file!,
            [...args, JSON.stringify({ statusTopics: nav2.actionStatusTopics, sources })],
            {
                env: { ...process.env, ROS_DOMAIN_ID: String(profile.domainId) },
                detached: true, // Ctrl+C must reach only the server
                stdio: ["pipe", "pipe", "pipe"],
            },
        );
        this.#exited = new Promise((resolve) => {
            const onEnd = (reason: string) => {
                if (!this.#running) return;
                this.#running = false;
                for (const done of this.#requests.values()) done(null);
                this.#requests.clear();
                resolve();
                if (!this.#stopping) listener.onExit(reason);
            };
            this.#child.once("error", (error) => onEnd(errorMessage(error)));
            this.#child.once("exit", (code, signal) => onEnd(`ended with ${signal ?? code}`));
        });
        this.#child.stdin!.on("error", () => {}); // the exit is reported above
        createInterface({ input: this.#child.stderr! }).on("line", (line) =>
            this.#logger.warn(line),
        );
        createInterface({ input: this.#child.stdout! }).on("line", (line) => {
            try {
                this.#receive(MonitorMessageSchema.parse(JSON.parse(line)), listener);
            } catch (error) {
                this.#logger.error(`Monitor message: ${errorMessage(error)}`);
            }
        });
    }

    get running(): boolean {
        return this.#running;
    }

    /** Null if the monitor does not answer. */
    async readParameters(nodes: string[], timeoutMs: number): Promise<NodeParameters[] | null> {
        if (!this.#running || this.#stopping) return null;
        const id = newId("params");
        const answer = new Promise<NodeParameters[] | null>((resolve) =>
            this.#requests.set(id, resolve),
        );
        this.#child.stdin!.write(
            `${JSON.stringify({ type: "parameters", id, nodes, timeoutMs })}\n`,
        );
        // The monitor keeps the timeout itself. This is for a monitor that hangs.
        try {
            return await within(answer, timeoutMs + 1_000, () => null);
        } finally {
            this.#requests.delete(id);
        }
    }

    async stop(): Promise<void> {
        this.#stopping = true;
        for (const done of this.#requests.values()) done(null);
        this.#requests.clear();
        this.#child.stdin!.end();
        const timer = setTimeout(() => this.#child.kill("SIGKILL"), 3_000);
        await this.#exited;
        clearTimeout(timer);
    }

    #receive(message: z.infer<typeof MonitorMessageSchema>, listener: MonitorListener): void {
        switch (message.type) {
            case "ready":
                return listener.onReady();
            case "status":
                return listener.onStatus(message.topic, BigInt(message.t), message.aborted);
            case "observed":
                for (const { kind, t } of message.counts) listener.onObserved(kind, t.map(BigInt));
                return;
            case "parameters":
                this.#requests.get(message.id)?.(message.nodes);
        }
    }
}
