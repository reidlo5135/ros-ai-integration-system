import { mkdirSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
    AbortBlackboxBundleSchema,
    SCHEMA_VERSION,
    toUnixNs,
    type AbortBlackboxBundle,
    type FeatureManifest,
    type TimeRange,
    type TopicRegistry,
} from "@rais/contracts";
import { ApiException, errorMessage } from "../common/errors.js";
import { newId, nowUnixNs } from "../common/ids.js";
import { SERVER_CONFIG, type ConnectionProfile, type ServerConfig } from "../config.js";
import { RecordingService } from "../recording/recording.service.js";
import type { OdometrySample } from "../sdk/sdk.module.js";
import { Database, type Row } from "../storage/database.js";
import { EventLogStore } from "../storage/event-log.js";
import { Nav2Monitor, OBSERVED_SOURCES, type NodeParameters } from "./nav2-monitor.js";
import { TimeWindowBuffer, type TimedItem } from "./time-window-buffer.js";

type SourceKind = AbortBlackboxBundle["sources"][number]["kind"];
type TriggerRule = Omit<FeatureManifest["blackboxTriggerRules"][number], "eventKind">;

interface BufferedItem extends TimedItem {
    kind: SourceKind;
    /** Absent for sources that are only counted here; their messages are in the recording. */
    data?: OdometrySample | { topic: string; abortedGoals: string[] };
}

interface Capture {
    bundleId: string;
    eventId: string;
    ruleId: string;
    from: bigint;
    to: bigint;
    maxBytes: number;
    items: BufferedItem[];
    bytes: number;
    truncated: boolean;
    /** Whether the recorder was running at the abort. */
    recorded: boolean;
    parameters: Promise<NodeParameters[] | null>;
    timer: NodeJS.Timeout;
    /** Set once: a capture ends by its timer or with the session. */
    finished: Promise<void> | null;
}

export interface BlackboxSession {
    sessionId: string;
    profile: ConnectionProfile;
    feature: FeatureManifest | undefined;
    topics: TopicRegistry[];
}

export interface AbortTrigger {
    receivedUnixNs: bigint;
    source: string;
    topicId: string | null;
    details: Record<string, string>;
}

interface Watch extends BlackboxSession {
    rules: { rule: TriggerRule; buffer: TimeWindowBuffer<BufferedItem> }[];
    captures: Set<Capture>;
    monitor: Nav2Monitor | null;
    /** Since when each source is watched. Absent if it is not. */
    since: Map<SourceKind, bigint>;
    /** Why the monitor sees nothing any more. */
    monitorFailure: string | null;
}

/** Numbers that are not finite are strings, see toJsonLine(). */
export interface SnapshotOdometry {
    receivedUnixNs: string;
    sample: Record<
        "position" | "orientation" | "linearVelocity" | "angularVelocity",
        Record<string, number | string>
    >;
}

const ALL_SOURCES: SourceKind[] = ["odom", "scan", "tf", "costmap", "nav2_status"];
/** An abort storm must not fill the memory. Every abort still gets an event and a bundle row. */
const MAX_CAPTURES = 16;
/** The monitor reports with a delay of up to 0.1 s. */
const REPORT_DELAY_MS = 250;
const ODOMETRY_BYTES = 700;
const COUNTED_BYTES = 80;
const LINES_PER_WRITE = 500;

/** Keeps the time before a Nav2 abort in memory and stores it together with the time after it. */
@Injectable()
export class BlackboxService {
    readonly #logger = new Logger(BlackboxService.name);
    readonly #watches = new Map<string, Watch>();
    readonly #directory: string;

    constructor(
        private readonly db: Database,
        private readonly events: EventLogStore,
        private readonly recordings: RecordingService,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {
        this.#directory = join(config.dataDir, "blackbox");
        mkdirSync(this.#directory, { recursive: true });
    }

    begin(session: BlackboxSession): void {
        const declared = session.feature?.blackboxTriggerRules ?? [];
        const rules: TriggerRule[] =
            declared.length > 0 ? declared : [{ id: "default", ...this.config.blackbox }];
        const watch: Watch = {
            ...session,
            rules: rules.map((rule) => ({
                rule,
                buffer: new TimeWindowBuffer(ms(rule.preWindowMs), rule.maxBufferBytes),
            })),
            captures: new Set(),
            monitor: null,
            since: new Map([["odom", nowUnixNs()]]),
            monitorFailure: null,
        };
        this.#watches.set(session.sessionId, watch);
        const { nav2 } = session.profile;
        if (!nav2) return;
        watch.monitor = new Nav2Monitor(session.profile, nav2, this.config.blackbox, {
            onReady: () => {
                const now = nowUnixNs();
                watch.since.set("nav2_status", now);
                for (const [kind, { setting }] of Object.entries(OBSERVED_SOURCES)) {
                    if (nav2[setting] !== undefined) watch.since.set(kind as SourceKind, now);
                }
            },
            onStatus: (topic, receivedUnixNs, abortedGoals) => {
                this.#record(watch, {
                    kind: "nav2_status",
                    receivedUnixNs,
                    bytes: COUNTED_BYTES + abortedGoals.length * 40,
                    data: { topic, abortedGoals },
                });
                for (const goalId of abortedGoals) {
                    this.trigger(session.sessionId, {
                        receivedUnixNs,
                        source: topic,
                        topicId: session.topics.find(({ name }) => name === topic)?.id ?? null,
                        details: { goalId },
                    });
                }
            },
            onObserved: (kind, times) => {
                for (const receivedUnixNs of times) {
                    this.#record(watch, { kind, receivedUnixNs, bytes: COUNTED_BYTES });
                }
            },
            onExit: (reason) => {
                watch.monitorFailure = `The Nav2 monitor ${reason}`;
                this.#logger.error(watch.monitorFailure);
                this.events.append({
                    sessionId: session.sessionId,
                    receivedUnixNs: nowUnixNs(),
                    kind: "nav2.monitor_failed",
                    severity: "ERROR",
                    source: "blackbox",
                    details: { reason },
                });
            },
        });
    }

    recordOdometry(sessionId: string, sample: OdometrySample): void {
        const watch = this.#watches.get(sessionId);
        if (!watch) return;
        this.#record(watch, {
            kind: "odom",
            receivedUnixNs: sample.receivedUnixNs,
            bytes: ODOMETRY_BYTES + 2 * (sample.frameId.length + sample.childFrameId.length),
            data: sample,
        });
    }

    /** Starts one bundle per trigger rule. */
    trigger(sessionId: string, trigger: AbortTrigger): { eventId: string; bundleIds: string[] } {
        const watch = this.#watches.get(sessionId);
        if (!watch) throw new ApiException("CONFLICT", `Session ${sessionId} is not running`);
        const { eventId, captures } = this.db.write(() => {
            const event = this.events.append({
                sessionId,
                topicId: trigger.topicId,
                receivedUnixNs: trigger.receivedUnixNs,
                kind: "nav2.abort",
                severity: "ERROR",
                source: trigger.source,
                details: trigger.details,
            });
            return {
                eventId: event.id,
                captures: watch.rules.map((entry) => this.#open(watch, entry, trigger, event.id)),
            };
        });
        const nodes = watch.profile.nav2?.parameterNodes ?? [];
        const active = captures.filter((capture) => capture !== null);
        if (active.length > 0 && watch.monitor && nodes.length > 0) {
            const parameters = watch.monitor.readParameters(
                nodes,
                this.config.blackbox.parameterTimeoutMs,
            );
            for (const capture of active) capture.parameters = parameters;
        }
        return {
            eventId,
            bundleIds: this.db
                .all(
                    "SELECT id FROM abort_blackbox_bundles WHERE event_id = ? ORDER BY id",
                    eventId,
                )
                .map((row) => row.id as string),
        };
    }

    /** Stops looking at ROS. Bundles that still wait for later data are completed by end(). */
    async stopMonitor(sessionId: string): Promise<void> {
        await this.#watches.get(sessionId)?.monitor?.stop();
    }

    async end(sessionId: string): Promise<void> {
        const watch = this.#watches.get(sessionId);
        if (!watch) return;
        await Promise.all([...watch.captures].map((capture) => this.#finish(watch, capture)));
        this.#watches.delete(sessionId);
    }

    get(id: string): AbortBlackboxBundle {
        const row = this.db.get("SELECT * FROM abort_blackbox_bundles WHERE id = ?", id);
        if (!row) throw new ApiException("NOT_FOUND", `No blackbox bundle ${id}`);
        return toBundle(row);
    }

    /** The odometry around the abort. Empty if the bundle has no snapshot. */
    async odometry(id: string): Promise<SnapshotOdometry[]> {
        this.get(id);
        let text: string;
        try {
            text = await readFile(join(this.#directory, `${id}.jsonl`), "utf8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
            throw new ApiException("UNAVAILABLE", `The snapshot of ${id} cannot be read`, {
                cause: error,
            });
        }
        return text
            .split("\n")
            .filter((line) => line !== "")
            .map(
                (line) => JSON.parse(line) as { kind: string; receivedUnixNs: string; data: never },
            )
            .filter(({ kind }) => kind === "odom")
            .map(({ receivedUnixNs, data }) => ({ receivedUnixNs, sample: data }));
    }

    /** The memory of an earlier server is gone, so its open bundles cannot be completed. */
    recover(): void {
        this.db.write(() =>
            this.db.run(
                `UPDATE abort_blackbox_bundles SET state = 'FAILED', issues = ?
                 WHERE state = 'CAPTURING'`,
                JSON.stringify(["The server ended before the bundle was complete"]),
            ),
        );
    }

    #record(watch: Watch, item: BufferedItem): void {
        for (const { buffer } of watch.rules) buffer.push(item);
        for (const capture of watch.captures) {
            const { receivedUnixNs } = item;
            if (receivedUnixNs < capture.from || receivedUnixNs >= capture.to) continue;
            if (capture.bytes + item.bytes > capture.maxBytes) {
                capture.truncated = true;
                continue;
            }
            capture.items.push(item);
            capture.bytes += item.bytes;
        }
    }

    #open(
        watch: Watch,
        { rule, buffer }: Watch["rules"][number],
        { receivedUnixNs }: AbortTrigger,
        eventId: string,
    ): Capture | null {
        const from = receivedUnixNs - ms(rule.preWindowMs);
        const to = receivedUnixNs + ms(rule.postWindowMs);
        const full = watch.captures.size >= MAX_CAPTURES;
        const bundleId = newId("box");
        this.db.run(
            `INSERT INTO abort_blackbox_bundles (id, session_id, schema_version, event_id, rule_id,
                trigger_received_unix_ns, state, requested_from_unix_ns, requested_to_unix_ns,
                recording_ids, sources, parameter_snapshots, issues)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?)`,
            bundleId,
            watch.sessionId,
            SCHEMA_VERSION,
            eventId,
            rule.id,
            receivedUnixNs,
            full ? "FAILED" : "CAPTURING",
            from,
            to,
            JSON.stringify(this.recordings.usableIds(watch.sessionId)),
            JSON.stringify(full ? [`More than ${MAX_CAPTURES} bundles at the same time`] : []),
        );
        if (full) return null;
        const { items, truncated } = buffer.slice(from, to);
        const capture: Capture = {
            bundleId,
            eventId,
            ruleId: rule.id,
            from,
            to,
            maxBytes: rule.maxBufferBytes,
            items,
            bytes: items.reduce((sum, { bytes }) => sum + bytes, 0),
            truncated,
            recorded: this.recordings.isRecording(watch.sessionId),
            parameters: Promise.resolve(null),
            timer: setTimeout(
                () => void this.#finish(watch, capture),
                rule.postWindowMs + REPORT_DELAY_MS,
            ),
            finished: null,
        };
        watch.captures.add(capture);
        return capture;
    }

    #finish(watch: Watch, capture: Capture): Promise<void> {
        clearTimeout(capture.timer);
        capture.finished ??= this.#save(watch, capture)
            .catch((error: unknown) => this.#fail(capture, error))
            .finally(() => watch.captures.delete(capture));
        return capture.finished;
    }

    async #save(watch: Watch, capture: Capture): Promise<void> {
        // Taken before anything is awaited: later items belong to no capture.
        const endedEarly = nowUnixNs() < capture.to;
        const recordingIds = this.recordings.usableIds(watch.sessionId);
        const parameters = await capture.parameters;

        const issues: string[] = [];
        if (endedEarly) issues.push("The session ended before the time after the abort was over");
        if (capture.truncated) issues.push(`Limited to ${capture.maxBytes} bytes`);
        if (watch.monitorFailure !== null) issues.push(watch.monitorFailure);
        if (!capture.recorded) issues.push("No MCAP recording was running at the abort");

        const sources = ALL_SOURCES.map((kind) => {
            const items = capture.items.filter((item) => item.kind === kind);
            const since = watch.since.get(kind);
            const problems: string[] = [];
            if (since === undefined) problems.push("is not observed");
            else if (since > capture.from) problems.push("was not observed from the start");
            if (since !== undefined && items.length === 0) problems.push("sent nothing");
            if (kind === "odom" && hasSequenceGap(items)) problems.push("lost samples");
            if (kind in OBSERVED_SOURCES && items.length > 0 && !capture.recorded) {
                problems.push("was counted but not recorded");
            }
            issues.push(...problems.map((problem) => `${kind} ${problem}`));
            const complete = problems.length === 0 && !capture.truncated && !endedEarly;
            return {
                kind,
                topicId: topicOf(watch, kind)?.id ?? null,
                sampleCount: items.length,
                coverage: coverage(items),
                completeness:
                    items.length === 0
                        ? ("MISSING" as const)
                        : complete
                          ? ("COMPLETE" as const)
                          : ("PARTIAL" as const),
            };
        });

        const parameterSnapshots: AbortBlackboxBundle["parameterSnapshots"] = [];
        const nodes = watch.profile.nav2?.parameterNodes ?? [];
        if (nodes.length === 0) issues.push("No parameter nodes are configured");
        else if (parameters === null) issues.push("The parameters could not be read");
        for (const node of parameters ?? []) {
            if ("error" in node) issues.push(`Parameters of ${node.name}: ${node.error}`);
            else {
                parameterSnapshots.push({
                    nodeName: node.name,
                    capturedAtUnixNs: node.t,
                    values: node.values,
                });
            }
        }

        const snapshotKey = `blackbox/${capture.bundleId}.jsonl`;
        await this.#writeSnapshot(watch, capture);
        const observed = coverage(capture.items);
        const state =
            observed === null
                ? "FAILED"
                : issues.length === 0 &&
                    sources.every((source) => source.completeness === "COMPLETE")
                  ? "READY"
                  : "PARTIAL";
        this.db.write(() =>
            this.db.run(
                `UPDATE abort_blackbox_bundles SET state = ?, observed_from_unix_ns = ?,
                    observed_to_unix_ns = ?, recording_ids = ?, sources = ?,
                    parameter_snapshots = ?, issues = ?, snapshot_key = ? WHERE id = ?`,
                state,
                observed && BigInt(observed.from),
                observed && BigInt(observed.to),
                JSON.stringify(recordingIds),
                JSON.stringify(sources),
                JSON.stringify(parameterSnapshots),
                JSON.stringify(issues),
                snapshotKey,
                capture.bundleId,
            ),
        );
    }

    /**
     * One JSON object per line: the buffered items in the order of arrival, then the events. The
     * samples are here too, because SQLite may have dropped some of them.
     */
    async #writeSnapshot(watch: Watch, capture: Capture): Promise<void> {
        const lines: object[] = capture.items
            .filter((item) => item.data !== undefined)
            .map(({ kind, receivedUnixNs, data }) => ({ kind, receivedUnixNs, data }));
        for (const event of this.events.between(watch.sessionId, capture.from, capture.to)) {
            lines.push({ kind: "event", receivedUnixNs: event.receivedUnixNs, data: event });
        }
        const file = await open(join(this.#directory, `${capture.bundleId}.jsonl`), "w");
        try {
            for (let i = 0; i < lines.length; i += LINES_PER_WRITE) {
                const part = lines.slice(i, i + LINES_PER_WRITE);
                await file.appendFile(part.map((line) => `${toJsonLine(line)}\n`).join(""));
            }
            await file.sync();
        } finally {
            await file.close();
        }
    }

    #fail(capture: Capture, error: unknown): void {
        this.#logger.error(`Bundle ${capture.bundleId}: ${errorMessage(error)}`);
        try {
            this.db.write(() =>
                this.db.run(
                    "UPDATE abort_blackbox_bundles SET state = 'FAILED', issues = ? WHERE id = ?",
                    JSON.stringify([`The bundle could not be saved: ${errorMessage(error)}`]),
                    capture.bundleId,
                ),
            );
        } catch {
            // The database is what failed. The next start of the server repairs the row.
        }
    }
}

function ms(value: number): bigint {
    return BigInt(value) * 1_000_000n;
}

function coverage(items: BufferedItem[]): TimeRange | null {
    if (items.length === 0) return null;
    let from = items[0]!.receivedUnixNs;
    let to = from;
    for (const { receivedUnixNs } of items) {
        if (receivedUnixNs < from) from = receivedUnixNs;
        if (receivedUnixNs > to) to = receivedUnixNs;
    }
    return { from: toUnixNs(from), to: toUnixNs(to + 1n) };
}

function hasSequenceGap(items: BufferedItem[]): boolean {
    const sequences = items.map((item) => (item.data as OdometrySample).sequence);
    return sequences.some((sequence, i) => i > 0 && sequence !== sequences[i - 1]! + 1);
}

function topicOf({ profile, topics }: Watch, kind: SourceKind): TopicRegistry | undefined {
    const name =
        kind === "odom"
            ? profile.odometry.topic
            : kind === "nav2_status"
              ? profile.nav2?.actionStatusTopics[0]
              : profile.nav2?.[OBSERVED_SOURCES[kind].setting];
    return topics.find((topic) => topic.name === name);
}

/** NaN and infinity become strings: null would hide which of them it was. */
function toJsonLine(value: object): string {
    return JSON.stringify(value, (key, entry: unknown) => {
        if (key === "receivedMonoNs") return undefined; // means nothing outside this process
        if (typeof entry === "bigint") return entry.toString();
        if (typeof entry === "number" && !Number.isFinite(entry)) return String(entry);
        return entry;
    });
}

export function toBundle(row: Row): AbortBlackboxBundle {
    const time = (name: string) => toUnixNs(row[name] as bigint);
    return AbortBlackboxBundleSchema.parse({
        id: row.id,
        sessionId: row.session_id,
        schemaVersion: Number(row.schema_version),
        trigger: {
            kind: "nav2.abort",
            eventId: row.event_id,
            ruleId: row.rule_id,
            receivedUnixNs: time("trigger_received_unix_ns"),
        },
        state: row.state,
        requestedRange: {
            from: time("requested_from_unix_ns"),
            to: time("requested_to_unix_ns"),
        },
        observedRange:
            row.observed_from_unix_ns === null
                ? null
                : { from: time("observed_from_unix_ns"), to: time("observed_to_unix_ns") },
        recordingIds: JSON.parse(row.recording_ids as string),
        sources: JSON.parse(row.sources as string),
        parameterSnapshots: JSON.parse(row.parameter_snapshots as string),
        issues: JSON.parse(row.issues as string),
    });
}
