import { Inject, Injectable, Logger } from "@nestjs/common";
import type { MetricObservation } from "@rais/contracts";
import { errorMessage } from "../common/errors.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { Database } from "./database.js";

interface PendingRow {
    sessionId: string;
    observation: MetricObservation;
}

export interface WriterDiagnostics {
    queued: number;
    capacity: number;
    highWaterMark: number;
    written: number;
    dropped: number;
    batches: number;
    failedBatches: number;
    /** SQLite runs on the event loop, so this is how long a batch blocks it. */
    lastBatchMs: number;
    maxBatchMs: number;
    totalBatchMs: number;
    lastError: string | null;
}

const RETRY_MS = 1_000;

/** Puts metric samples into SQLite in batches. All other tables are written at once. */
@Injectable()
export class MetricWriter {
    readonly #logger = new Logger(MetricWriter.name);
    readonly #options: ServerConfig["writer"];
    readonly #droppedBySession = new Map<string, number>();
    #queue: PendingRow[] = [];
    #timer: NodeJS.Timeout | undefined;
    readonly #stats: WriterDiagnostics;

    constructor(
        private readonly db: Database,
        @Inject(SERVER_CONFIG) config: ServerConfig,
    ) {
        this.#options = config.writer;
        this.#stats = {
            queued: 0,
            capacity: config.writer.capacity,
            highWaterMark: 0,
            written: 0,
            dropped: 0,
            batches: 0,
            failedBatches: 0,
            lastBatchMs: 0,
            maxBatchMs: 0,
            totalBatchMs: 0,
            lastError: null,
        };
    }

    /** Keeps the metrics of one message together: either all fit or all are dropped. */
    enqueue(sessionId: string, observations: MetricObservation[]): boolean {
        if (this.#queue.length + observations.length > this.#options.capacity) {
            this.#drop(sessionId, observations.length);
            return false;
        }
        for (const observation of observations) this.#queue.push({ sessionId, observation });
        this.#stats.highWaterMark = Math.max(this.#stats.highWaterMark, this.#queue.length);
        this.#schedule(this.#options.flushIntervalMs);
        return true;
    }

    /** Metric rows of the session that never reached SQLite. */
    dropped(sessionId: string): number {
        return this.#droppedBySession.get(sessionId) ?? 0;
    }

    diagnostics(): WriterDiagnostics {
        return { ...this.#stats, queued: this.#queue.length };
    }

    /** Writes everything that is queued. Rows that still fail are counted as dropped. */
    async flush(): Promise<void> {
        while (this.#queue.length > 0) {
            if (!this.#writeBatch() && !this.#writeBatch()) {
                for (const { sessionId } of this.#queue) this.#drop(sessionId, 1);
                this.#queue = [];
            }
            await new Promise(setImmediate);
        }
        clearTimeout(this.#timer);
        this.#timer = undefined;
    }

    #schedule(delay: number): void {
        this.#timer ??= setTimeout(() => {
            this.#timer = undefined;
            const ok = this.#writeBatch();
            if (this.#queue.length > 0) this.#schedule(ok ? 0 : RETRY_MS);
        }, delay);
    }

    /** Returns false if SQLite failed. The rows then stay in the queue. */
    #writeBatch(): boolean {
        const batch = this.#queue.slice(0, this.#options.batchSize);
        const start = performance.now();
        let rejected: PendingRow[] = [];
        try {
            try {
                this.db.write(() => batch.forEach((row) => this.#insert(row)));
            } catch (error) {
                if (!isConstraintError(error)) throw error;
                rejected = this.#insertOneByOne(batch);
                this.#stats.lastError = errorMessage(error);
            }
        } catch (error) {
            this.#stats.failedBatches += 1;
            this.#stats.lastError = errorMessage(error);
            this.#logger.error(`Metric batch failed: ${errorMessage(error)}`);
            return false;
        }
        this.#queue = this.#queue.slice(batch.length);
        for (const { sessionId } of rejected) this.#drop(sessionId, 1);
        const elapsed = performance.now() - start;
        this.#stats.written += batch.length - rejected.length;
        this.#stats.batches += 1;
        this.#stats.lastBatchMs = elapsed;
        this.#stats.maxBatchMs = Math.max(this.#stats.maxBatchMs, elapsed);
        this.#stats.totalBatchMs += elapsed;
        return true;
    }

    /** One bad row must not take the rest of the batch with it. */
    #insertOneByOne(batch: PendingRow[]): PendingRow[] {
        return this.db.write(() =>
            batch.filter((row) => {
                try {
                    this.#insert(row);
                    return false;
                } catch (error) {
                    if (!isConstraintError(error)) throw error;
                    return true;
                }
            }),
        );
    }

    #insert({ sessionId, observation: o }: PendingRow): void {
        this.db.run(
            `INSERT INTO metric_samples (session_id, topic_id, metric, unit, quality, value,
                received_unix_ns, source_sec, source_nanosec, source_clock,
                native_subscription_id, native_sequence)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            sessionId,
            o.topicId,
            o.metric,
            o.unit,
            o.reading.quality,
            o.reading.value,
            BigInt(o.receivedUnixNs),
            o.sourceTime?.sec ?? null,
            o.sourceTime?.nanosec ?? null,
            o.sourceClock,
            o.native?.subscriptionId ?? null,
            o.native?.sequence ?? null,
        );
    }

    #drop(sessionId: string, count: number): void {
        this.#stats.dropped += count;
        this.#droppedBySession.set(sessionId, this.dropped(sessionId) + count);
    }
}

function isConstraintError(error: unknown): boolean {
    // The low byte is the primary result code; 19 is SQLITE_CONSTRAINT.
    return ((error as { errcode?: number }).errcode ?? 0) % 256 === 19;
}
