import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { toUnixNs, type Recording, type RestResponse, type TopicRegistry } from "@rais/contracts";
import { ApiException, errorMessage } from "../common/errors.js";
import { newId, nowUnixNs } from "../common/ids.js";
import { within } from "../common/within.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { JobService, type JobProcess, type ProcessExit } from "../job/job.service.js";
import { Database, type Row } from "../storage/database.js";
import { EventLogStore } from "../storage/event-log.js";
import { inspectBag, type BagInfo } from "./bag.js";
import { stopOrphan } from "./process.js";

type Completeness = Recording["loss"]["completeness"];

interface ActiveRecording {
    id: string;
    sessionId: string;
    process: JobProcess;
    ending: "stop" | "cancel" | null;
    killed: boolean;
    /** Resolves when the rows are final. */
    done: Promise<void>;
}

/** Records the topics of a session to MCAP with a separate "ros2 bag record" process. */
@Injectable()
export class RecordingService {
    readonly #logger = new Logger(RecordingService.name);
    readonly #active = new Map<string, ActiveRecording>();
    readonly #root: string;

    constructor(
        private readonly db: Database,
        private readonly jobs: JobService,
        private readonly events: EventLogStore,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {
        this.#root = join(config.dataDir, "recordings");
        mkdirSync(join(this.#root, ".partial"), { recursive: true });
        mkdirSync(join(this.#root, "logs"), { recursive: true });
    }

    /** Never throws: a session is useful without its recording. The rows tell what went wrong. */
    start(sessionId: string, domainId: number, topics: TopicRegistry[]): void {
        if (!this.config.recorder.enabled) return;
        const id = newId("rec");
        let job: JobProcess | undefined;
        try {
            const process = this.db.write(() => {
                job = this.jobs.start({
                    kind: "RECORDING",
                    sessionId,
                    inputRef: null,
                    command: [
                        ...this.config.recorder.command,
                        "-s",
                        "mcap",
                        "-o",
                        this.#partialPath(id),
                        "--disable-keyboard-controls",
                        // Action status topics are hidden.
                        "--include-hidden-topics",
                        "--topics",
                        ...topics.map(({ name }) => name),
                    ],
                    env: { ...globalThis.process.env, ROS_DOMAIN_ID: String(domainId) },
                    logPath: this.#logPath(id),
                    cancel: () => this.#end(sessionId, "cancel"),
                });
                this.db.run(
                    `INSERT INTO recordings (id, session_id, job_id, format, state, storage_key,
                        created_at_unix_ns, topic_ids, completeness, evidence)
                     VALUES (?, ?, ?, 'mcap', 'RECORDING', ?, ?, ?, 'UNKNOWN', '[]')`,
                    id,
                    sessionId,
                    job.jobId,
                    `recordings/${id}`,
                    nowUnixNs(),
                    JSON.stringify(topics.map((topic) => topic.id)),
                );
                return job;
            });
            const recording: ActiveRecording = {
                id,
                sessionId,
                process,
                ending: null,
                killed: false,
                done: Promise.resolve(),
            };
            recording.done = this.#finishAfterExit(recording);
            this.#active.set(sessionId, recording);
        } catch (error) {
            job?.kill("SIGKILL"); // its rows were rolled back
            this.#logger.error(`Recording of ${sessionId} did not start: ${errorMessage(error)}`);
            this.#event(sessionId, "recording.failed", "ERROR", { error: errorMessage(error) });
        }
    }

    stop(sessionId: string): Promise<void> {
        return this.#end(sessionId, "stop");
    }

    isRecording(sessionId: string): boolean {
        const recording = this.#active.get(sessionId);
        return recording !== undefined && !recording.process.exited && recording.ending === null;
    }

    /** Recordings that have, or will have, data of the session. */
    usableIds(sessionId: string): string[] {
        return this.db
            .all(
                "SELECT id FROM recordings WHERE session_id = ? AND state <> 'FAILED' ORDER BY id",
                sessionId,
            )
            .map((row) => row.id as string);
    }

    get(id: string): RestResponse<"getRecording"> {
        const row = this.db.get("SELECT * FROM recordings WHERE id = ?", id);
        if (!row) throw new ApiException("NOT_FOUND", `No recording ${id}`);
        return toRecordingDto(row);
    }

    /** Where the bag of a READY recording is. */
    bagPath(id: string): string {
        const { state } = this.get(id);
        if (state !== "READY") throw new ApiException("CONFLICT", `Recording ${id} is ${state}`);
        return join(this.#root, id);
    }

    /** Deals with what a server that ended without a shutdown left behind. */
    async recover(): Promise<void> {
        const rows = this.db.all(
            `SELECT r.id, r.session_id, r.job_id, j.pid FROM recordings r JOIN jobs j ON j.id = r.job_id
             WHERE r.state IN ('RECORDING', 'FINALIZING') OR j.state IN ('QUEUED', 'RUNNING')`,
        );
        await Promise.all(
            rows.map(async (row) => {
                const id = row.id as string;
                const reason = "The server ended without a shutdown";
                const evidence = [reason];
                try {
                    if (
                        row.pid !== null &&
                        (await stopOrphan(Number(row.pid), id, this.config.recorder.stopTimeoutMs))
                    ) {
                        evidence.push("The recorder was still running and was stopped at restart");
                    }
                } catch (error) {
                    evidence.push(errorMessage(error));
                }
                const failure = await this.#settle(
                    id,
                    row.session_id as string,
                    "PARTIAL",
                    evidence,
                );
                this.db.write(() => {
                    this.jobs.finish(row.job_id as string, "FAILED", null, reason);
                    this.#event(row.session_id as string, "recording.recovered", "WARNING", {
                        recordingId: id,
                        state: failure === null ? "READY" : "FAILED",
                        evidence,
                    });
                });
            }),
        );
        // A job of any other kind cannot be running yet, but its row must not say so either.
        for (const row of this.db.all("SELECT id FROM jobs WHERE state IN ('QUEUED', 'RUNNING')")) {
            this.jobs.finish(row.id as string, "FAILED", null, "The server ended");
        }
    }

    async #end(sessionId: string, ending: "stop" | "cancel"): Promise<void> {
        const recording = this.#active.get(sessionId);
        if (!recording) return;
        if (recording.ending === null) {
            recording.ending = ending;
            const { process } = recording;
            await this.#untilReady(recording);
            process.kill("SIGINT");
            await within(process.exit, this.config.recorder.stopTimeoutMs, () => {
                recording.killed = true;
                process.kill("SIGKILL");
            });
        }
        await recording.done;
    }

    /** Before it has opened its file, a SIGINT ends the recorder without leaving a bag. */
    async #untilReady({ id, process }: ActiveRecording): Promise<void> {
        const deadline = performance.now() + this.config.recorder.readyTimeoutMs;
        while (!process.exited && performance.now() < deadline) {
            const path = this.#partialPath(id);
            if (existsSync(path) && readdirSync(path).some((name) => name.endsWith(".mcap")))
                return;
            await sleep(20);
        }
    }

    async #finishAfterExit(recording: ActiveRecording): Promise<void> {
        const { id, sessionId, process } = recording;
        const exit = await process.exit;
        try {
            this.#setState(id, "FINALIZING");
            const problem = exitProblem(exit, recording);
            const evidence = problem === null ? [] : [problem];
            const lost = await this.#lostMessages(id);
            if (lost !== null) evidence.push(lost);
            const partial = problem !== null || lost !== null;
            const failure = await this.#settle(
                id,
                sessionId,
                partial ? "PARTIAL" : "UNKNOWN",
                evidence,
            );
            const lastError = problem ?? failure;
            const state =
                recording.ending === "cancel"
                    ? "CANCELLED"
                    : lastError === null
                      ? "SUCCEEDED"
                      : "FAILED";
            this.db.write(() => {
                this.jobs.finish(process.jobId, state, exit.code, lastError);
                if (lastError !== null) {
                    this.#event(sessionId, "recording.failed", "ERROR", {
                        recordingId: id,
                        error: lastError,
                    });
                }
            });
        } catch (error) {
            // Only the database can fail here. The next start of the server repairs the rows.
            this.#logger.error(`Recording ${id} was not finalized: ${errorMessage(error)}`);
        } finally {
            if (this.#active.get(sessionId) === recording) this.#active.delete(sessionId);
        }
    }

    /** Checks the bag, moves it to its final place and sets READY or FAILED. Returns the failure. */
    async #settle(
        id: string,
        sessionId: string,
        completeness: Completeness,
        evidence: string[],
    ): Promise<string | null> {
        try {
            const finalPath = join(this.#root, id);
            // After a crash between the rename and the update the bag is already there.
            const moved = existsSync(finalPath);
            const bag = await inspectBag(moved ? finalPath : this.#partialPath(id));
            if (!moved) await rename(this.#partialPath(id), finalPath);
            const late = this.#lateStart(sessionId, bag);
            if (late !== null) {
                evidence = [...evidence, late];
                completeness = "PARTIAL";
            }
            const topics = this.db
                .all(
                    "SELECT id, name FROM topic_registry WHERE session_id = ? ORDER BY id",
                    sessionId,
                )
                .filter(({ name }) => (bag.messagesByTopic.get(name as string) ?? 0n) > 0n);
            this.db.write(() =>
                this.db.run(
                    `UPDATE recordings SET state = 'READY', coverage_from_unix_ns = ?,
                        coverage_to_unix_ns = ?, topic_ids = ?, size_bytes = ?, completeness = ?,
                        evidence = ? WHERE id = ?`,
                    bag.coverage?.from ?? null,
                    bag.coverage?.to ?? null,
                    JSON.stringify(topics.map((topic) => topic.id)),
                    bag.sizeBytes,
                    completeness,
                    JSON.stringify([
                        ...evidence,
                        `The bag has ${bag.messageCount} messages`,
                        "Messages lost in DDS are not counted",
                    ]),
                    id,
                ),
            );
            return null;
        } catch (error) {
            const failure = `No usable bag: ${errorMessage(error)}`;
            this.db.write(() =>
                this.db.run(
                    `UPDATE recordings SET state = 'FAILED', completeness = 'PARTIAL', evidence = ?
                     WHERE id = ?`,
                    JSON.stringify([...evidence, failure]),
                    id,
                ),
            );
            return failure;
        }
    }

    /** The recorder discovers publishers on its own, which can take seconds longer than the SDK. */
    #lateStart(sessionId: string, { coverage }: BagInfo): string | null {
        const first = this.db.get(
            "SELECT min(received_unix_ns) AS t FROM metric_samples WHERE session_id = ?",
            sessionId,
        )?.t as bigint | null;
        if (first === null) return null;
        if (coverage === null) return "The session has samples, but the bag is empty";
        const lateMs = (coverage.from - first) / 1_000_000n;
        return lateMs > 0n ? `The bag starts ${lateMs} ms after the first sample` : null;
    }

    #setState(id: string, state: Recording["state"]): void {
        this.db.write(() => this.db.run("UPDATE recordings SET state = ? WHERE id = ?", state, id));
    }

    /** rosbag2 reports messages that its cache lost only in its log. */
    async #lostMessages(id: string): Promise<string | null> {
        const log = await readFile(this.#logPath(id), "utf8").catch(() => "");
        const line = log.split("\n").find((text) => /\blost\b/i.test(text));
        return line === undefined ? null : `Recorder log: ${line.trim().slice(0, 500)}`;
    }

    #event(
        sessionId: string,
        kind: string,
        severity: "WARNING" | "ERROR",
        details: Record<string, string | string[]>,
    ): void {
        this.events.append({
            sessionId,
            kind,
            severity,
            source: "recorder",
            details,
            receivedUnixNs: nowUnixNs(),
        });
    }

    #partialPath(id: string): string {
        return join(this.#root, ".partial", id);
    }

    #logPath(id: string): string {
        return join(this.#root, "logs", `${id}.log`);
    }
}

function exitProblem(exit: ProcessExit, recording: ActiveRecording): string | null {
    if (exit.error !== null) return `The recorder did not start: ${exit.error}`;
    if (recording.killed) return "The recorder did not end in time and was killed";
    if (recording.ending === null || exit.code !== 0) {
        return `The recorder ended with ${exit.signal ?? `code ${exit.code}`}`;
    }
    return null;
}

export function toRecordingDto(row: Row): RestResponse<"getRecording"> {
    const from = row.coverage_from_unix_ns as bigint | null;
    const to = row.coverage_to_unix_ns as bigint | null;
    return {
        id: row.id as string,
        sessionId: row.session_id as string,
        jobId: row.job_id as string,
        format: "mcap",
        state: row.state as Recording["state"],
        createdAtUnixNs: toUnixNs(row.created_at_unix_ns as bigint),
        coverage: from === null || to === null ? null : { from: toUnixNs(from), to: toUnixNs(to) },
        topicIds: JSON.parse(row.topic_ids as string) as string[],
        sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
        loss: {
            completeness: row.completeness as Completeness,
            evidence: JSON.parse(row.evidence as string) as string[],
        },
        downloadRef: null, // there is no download route yet
    };
}
