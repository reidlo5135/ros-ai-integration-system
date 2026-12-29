import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { Injectable } from "@nestjs/common";
import { toUnixNs, type Job, type RestResponse } from "@rais/contracts";
import { ApiException, errorMessage } from "../common/errors.js";
import { newId, nowUnixNs } from "../common/ids.js";
import { Database, type Row } from "../storage/database.js";

export interface JobSpec {
    kind: Job["kind"];
    sessionId: string | null;
    inputRef: string | null;
    command: string[];
    env: NodeJS.ProcessEnv;
    logPath: string;
    /** Ends the process in the way that suits it, and resolves when the job row is final. */
    cancel: () => Promise<void>;
}

export interface ProcessExit {
    code: number | null;
    signal: NodeJS.Signals | null;
    /** Set when the process could not be started. */
    error: string | null;
}

export interface JobProcess {
    readonly jobId: string;
    readonly exit: Promise<ProcessExit>;
    readonly exited: boolean;
    kill(signal: NodeJS.Signals): void;
}

/** Runs long work in processes of its own and keeps one row per run. */
@Injectable()
export class JobService {
    readonly #cancel = new Map<string, () => Promise<void>>();

    constructor(private readonly db: Database) {}

    /** The caller must call finish() after exit. It can start its own rows in the same write(). */
    start(spec: JobSpec): JobProcess {
        const jobId = this.create(spec);
        const [file, ...args] = spec.command as [string, ...string[]];
        const log = openSync(spec.logPath, "a");
        // In a process group of its own, so that Ctrl+C in the terminal reaches only the server,
        // which then ends the process in order.
        const child = spawn(file, args, {
            env: spec.env,
            detached: true,
            stdio: ["ignore", log, log],
        });
        closeSync(log);
        if (child.pid !== undefined) {
            this.begin(jobId, child.pid);
        }
        let exited = false;
        const exit = new Promise<ProcessExit>((resolve) => {
            child.once("error", (error) => {
                if (child.pid !== undefined) return; // a failed kill; the exit still comes
                exited = true;
                resolve({ code: null, signal: null, error: errorMessage(error) });
            });
            child.once("exit", (code, signal) => {
                exited = true;
                resolve({ code, signal, error: null });
            });
        });
        return {
            jobId,
            exit,
            get exited() {
                return exited;
            },
            kill: (signal) => void child.kill(signal),
        };
    }

    /** A job without a process. It waits as QUEUED until begin(), and needs finish() as well. */
    create(spec: Pick<JobSpec, "kind" | "sessionId" | "inputRef" | "cancel">): string {
        const jobId = newId("job");
        this.db.write(() =>
            this.db.run(
                `INSERT INTO jobs (id, session_id, kind, state, created_at_unix_ns, input_ref)
                 VALUES (?, ?, ?, 'QUEUED', ?, ?)`,
                jobId,
                spec.sessionId,
                spec.kind,
                nowUnixNs(),
                spec.inputRef,
            ),
        );
        this.#cancel.set(jobId, spec.cancel);
        return jobId;
    }

    begin(jobId: string, pid: number | null = null): void {
        this.db.write(() =>
            this.db.run(
                "UPDATE jobs SET state = 'RUNNING', pid = ?, started_at_unix_ns = ? WHERE id = ?",
                pid,
                nowUnixNs(),
                jobId,
            ),
        );
    }

    finish(
        jobId: string,
        state: "SUCCEEDED" | "FAILED" | "CANCELLED",
        exitCode: number | null,
        lastError: string | null,
        outputAssetId: string | null = null,
    ): void {
        this.db.write(() =>
            this.db.run(
                `UPDATE jobs SET state = ?, ended_at_unix_ns = ?, exit_code = ?, last_error = ?,
                    output_asset_id = ?, progress = CASE ? WHEN 'SUCCEEDED' THEN 1.0 ELSE progress END WHERE id = ?`,
                state,
                nowUnixNs(),
                exitCode,
                lastError,
                outputAssetId,
                state,
                jobId,
            ),
        );
        this.#cancel.delete(jobId);
    }

    /** Has no effect on a job that already ended. */
    async cancel(jobId: string): Promise<RestResponse<"cancelJob">> {
        this.get(jobId);
        await this.#cancel.get(jobId)?.();
        return this.get(jobId);
    }

    get(jobId: string): RestResponse<"getJob"> {
        const row = this.db.get("SELECT * FROM jobs WHERE id = ?", jobId);
        if (!row) throw new ApiException("NOT_FOUND", `No job ${jobId}`);
        return toJobDto(row);
    }
}

export function toJobDto(row: Row): RestResponse<"getJob"> {
    const time = (value: Row[string] | undefined) =>
        value == null ? null : toUnixNs(value as bigint);
    return {
        id: row.id as string,
        sessionId: row.session_id as string | null,
        kind: row.kind as Job["kind"],
        state: row.state as Job["state"],
        createdAtUnixNs: toUnixNs(row.created_at_unix_ns as bigint),
        startedAtUnixNs: time(row.started_at_unix_ns),
        endedAtUnixNs: time(row.ended_at_unix_ns),
        progress: row.progress as number | null,
        exitCode: row.exit_code === null ? null : Number(row.exit_code),
        lastError: row.last_error as string | null,
        inputRef: row.input_ref as string | null,
        ...(row.kind === "CONVERSION" && { outputAssetId: row.output_asset_id as string | null }),
    };
}
