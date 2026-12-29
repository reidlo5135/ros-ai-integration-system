import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
    AiAbortRequestSchema,
    AiSlamMapRequestSchema,
    MAX_AI_BEAMS,
    ReplayFrameSchema,
    TfLatencyStatsSchema,
    TfTransformSchema,
    UnixNsSchema,
} from "@rais/contracts";
import { z } from "zod";
import { errorMessage } from "../common/errors.js";
import { within } from "../common/within.js";

const [OdometryFrameSchema, TfFrameSchema] = ReplayFrameSchema.options;
const position = { t: UnixNsSchema, k: z.int().nonnegative(), topic: z.string() };
const contract = { id: true, topicId: true, recordedAtUnixNs: true } as const;

// The protocol is described in ros/mcap_reader.py.
const BagFrameSchema = z.discriminatedUnion("kind", [
    OdometryFrameSchema.omit({ ...contract, sourceClock: true }).extend(position),
    TfFrameSchema.omit(contract).extend(position),
]);
const FramesSchema = z.object({ frames: z.array(BagFrameSchema), done: z.boolean() });
const TfSchema = z.object({
    capturedAt: UnixNsSchema.nullable(),
    transforms: z.array(TfTransformSchema),
    latency: z.array(TfLatencyStatsSchema),
});

const ScansSchema = AiSlamMapRequestSchema.pick({ scans: true, missing: true }).extend({
    from: UnixNsSchema.nullable(),
    to: UnixNsSchema.nullable(),
});
const WindowSchema = AiAbortRequestSchema.pick({
    streams: true,
    odometry: true,
    command: true,
    localization: true,
    scans: true,
    costmap: true,
    missing: true,
});

/** Enough to compare a map with. More of them only take longer. */
const MAX_SCANS = 400;
const MAX_BEAMS = Math.min(360, MAX_AI_BEAMS);

export type BagScans = z.infer<typeof ScansSchema>;
export type BagWindow = z.infer<typeof WindowSchema>;
export type BagFrame = z.infer<typeof BagFrameSchema>;
export type BagTf = z.infer<typeof TfSchema>;

export interface FrameQuery {
    from: string;
    to: string;
    /** Continues behind this frame. */
    after: { t: string; k: number } | null;
    limit: number;
    topics: string[] | null;
}

/** Topics are guessed from their types where the name is null or not in the bag. */
export interface WindowQuery {
    from: string;
    to: string;
    trigger: string;
    odometryTopic: string | null;
    scanTopic: string | null;
    costmapTopic: string | null;
}

export const DEFAULT_READER_COMMAND = [
    "python3",
    fileURLToPath(new URL("../../ros/mcap_reader.py", import.meta.url)),
];

const STOP_TIMEOUT_MS = 2_000;

/** A process that reads one bag. It answers one request after the other. */
export class McapReader {
    readonly #child: ChildProcess;
    readonly #requests = new Map<
        number,
        { resolve: (answer: unknown) => void; reject: (error: Error) => void }
    >();
    readonly #exited: Promise<void>;
    #lastId = 0;
    #failure: Error | null = null;
    #stderr = "";

    constructor(
        command: string[],
        bagPath: string,
        private readonly timeoutMs: number,
    ) {
        const [file, ...args] = command;
        this.#child = spawn(file!, [...args, bagPath], {
            detached: true, // Ctrl+C must reach only the server
            stdio: ["pipe", "pipe", "pipe"],
        });
        this.#exited = new Promise((resolve) => {
            const onEnd = (reason: string) => {
                const detail = this.#stderr.trim().split("\n").at(-1);
                this.#fail(new Error(`The bag reader ${reason}${detail ? `: ${detail}` : ""}`));
                resolve();
            };
            this.#child.once("error", (error) => onEnd(`failed: ${errorMessage(error)}`));
            this.#child.once("close", (code, signal) => onEnd(`ended with ${signal ?? code}`));
        });
        this.#child.stdin!.on("error", () => {}); // the end is reported above
        this.#child.stderr!.on("data", (data: Buffer) => {
            this.#stderr = (this.#stderr + data.toString()).slice(-4_096);
        });
        createInterface({ input: this.#child.stdout! }).on("line", (line) => this.#receive(line));
    }

    get failed(): boolean {
        return this.#failure !== null;
    }

    async frames(query: FrameQuery): Promise<{ frames: BagFrame[]; done: boolean }> {
        return FramesSchema.parse(await this.#request({ op: "frames", ...query }));
    }

    async tf(): Promise<BagTf> {
        return TfSchema.parse(await this.#request({ op: "tf" }));
    }

    /** Scans of the whole bag with the pose of the sensor in the map. */
    async scans(scanTopic: string | null): Promise<BagScans> {
        const request = { op: "scans", scanTopic, maxScans: MAX_SCANS, maxBeams: MAX_BEAMS };
        const { id: _, ...scans } = (await this.#request(request)) as { id: number };
        return ScansSchema.parse(scans);
    }

    /** What happened around a Nav2 abort. */
    async window(query: WindowQuery): Promise<BagWindow> {
        const { id: _, ...window } = (await this.#request({ op: "window", ...query })) as {
            id: number;
        };
        return WindowSchema.parse(window);
    }

    async close(): Promise<void> {
        this.#fail(new Error("The bag reader was closed"));
        this.#child.stdin!.end();
        await within(this.#exited, STOP_TIMEOUT_MS, () => this.#child.kill("SIGKILL"));
        await this.#exited;
    }

    #request(request: object): Promise<unknown> {
        if (this.#failure) return Promise.reject(this.#failure);
        const id = ++this.#lastId;
        const answer = new Promise<unknown>((resolve, reject) =>
            this.#requests.set(id, { resolve, reject }),
        );
        this.#child.stdin!.write(`${JSON.stringify({ id, ...request })}\n`);
        return within(answer, this.timeoutMs, () => {
            // Later answers would wait for this one as well.
            this.#child.kill("SIGKILL");
            throw new Error("The bag reader did not answer in time");
        }).finally(() => this.#requests.delete(id));
    }

    #receive(line: string): void {
        try {
            const answer = JSON.parse(line) as { id: number; error?: string };
            const request = this.#requests.get(answer.id);
            if (answer.error === undefined) request?.resolve(answer);
            else request?.reject(new Error(answer.error));
        } catch (error) {
            this.#fail(new Error(`Unreadable answer: ${errorMessage(error)}`));
            this.#child.kill("SIGKILL");
        }
    }

    #fail(error: Error): void {
        this.#failure ??= error;
        for (const { reject } of this.#requests.values()) reject(error);
        this.#requests.clear();
    }
}
