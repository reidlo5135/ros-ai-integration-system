import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { MetricObservation } from "@rais/contracts";
import { parseConfig, type ServerConfigInput } from "../../dist/config.js";
import { Database, migrate } from "../../dist/storage/database.js";
import { MetricWriter } from "../../dist/storage/metric-writer.js";
import { MIGRATIONS } from "../../dist/storage/migrations.js";
import { temporaryDirectory, until } from "../support.mts";

let dataDir: string;
let database: Database | undefined;

beforeEach(() => {
    dataDir = temporaryDirectory();
});
afterEach(() => {
    database?.close();
    database = undefined;
    rmSync(dataDir, { recursive: true, force: true });
});

function open(input: ServerConfigInput = {}): { db: Database; writer: MetricWriter } {
    const config = parseConfig({ ...input, dataDir });
    database = new Database(config);
    return { db: database, writer: new MetricWriter(database, config) };
}

function addSession(db: Database, id: string): void {
    db.write(() => {
        db.run("INSERT OR IGNORE INTO robots VALUES ('r', 'R', 'p', NULL)");
        db.run(
            `INSERT INTO sessions (id, robot_id, schema_version, state, started_at_unix_ns)
             VALUES (?, 'r', 1, 'RUNNING', 1)`,
            id,
        );
        db.run(
            "INSERT INTO topic_registry VALUES (?, ?, '/odom', 'T', 'reliable', 'volatile', 10, NULL)",
            `topic-${id}`,
            id,
        );
    });
}

const sample = (topicId: string, receivedUnixNs = "1"): MetricObservation => ({
    topicId,
    metric: "x",
    unit: "m",
    reading: { quality: "VALID", value: 1.5 },
    receivedUnixNs,
    sourceTime: null,
    sourceClock: "unknown",
    native: null,
});

const count = (db: Database): number =>
    Number(db.get("SELECT count(*) AS n FROM metric_samples")!.n);

describe("migrations", () => {
    test("a new database gets all of them, in WAL mode", () => {
        const { db } = open();
        const versions = db.all("SELECT version FROM schema_migrations").map((row) => row.version);
        assert.deepEqual(
            versions,
            MIGRATIONS.map(({ version }) => BigInt(version)),
        );
        assert.equal(db.get("PRAGMA journal_mode")!.journal_mode, "wal");
        const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table'");
        for (const name of [
            "robots",
            "sessions",
            "topic_registry",
            "metric_samples",
            "event_logs",
            "jobs",
            "recordings",
            "abort_blackbox_bundles",
            "assets",
            "urdf_tf_reports",
        ]) {
            assert.ok(
                tables.some((table) => table.name === name),
                name,
            );
        }
    });

    test("the next one runs once and keeps the data", () => {
        const { db } = open();
        addSession(db, "s");
        db.close();
        const raw = new DatabaseSync(join(dataDir, "rais.sqlite"));
        const version = MIGRATIONS.length + 1;
        const next = { version, name: "note", sql: "ALTER TABLE sessions ADD COLUMN note TEXT" };
        migrate(raw, [...MIGRATIONS, next]);
        migrate(raw, [...MIGRATIONS, next]);
        assert.deepEqual(
            { ...raw.prepare("SELECT id, note FROM sessions").get() },
            { id: "s", note: null },
        );
        raw.close();
        // The older server does not know it.
        assert.throws(() => open(), /migration \d+ \(note\), unknown here/);
    });

    test("a v0.2 database keeps its jobs and can get assets", () => {
        const raw = new DatabaseSync(join(dataDir, "rais.sqlite"));
        migrate(raw, MIGRATIONS.slice(0, 1));
        raw.exec(`INSERT INTO jobs (id, kind, state, created_at_unix_ns)
            VALUES ('job-1', 'RECORDING', 'SUCCEEDED', 5)`);
        raw.close();
        const { db } = open();
        const job = db.get("SELECT id, output_asset_id FROM jobs")!;
        assert.deepEqual({ ...job }, { id: "job-1", output_asset_id: null });
        assert.equal(db.all("SELECT * FROM assets").length, 0);
    });

    test("a failing one leaves no trace", () => {
        const raw = new DatabaseSync(":memory:");
        const bad = { version: 1, name: "bad", sql: "CREATE TABLE a (x); SELECT nonsense" };
        assert.throws(() => migrate(raw, [bad]), /Migration 1 \(bad\) failed/);
        assert.equal(raw.prepare("SELECT * FROM sqlite_master WHERE name = 'a'").get(), undefined);
        raw.close();
    });
});

describe("database", () => {
    test("two servers cannot share a data directory", () => {
        open();
        assert.throws(() => new Database(parseConfig({ dataDir })), /Another server uses/);
    });

    test("a failed write is rolled back, also a nested one", () => {
        const { db } = open();
        assert.throws(() =>
            db.write(() => {
                addSession(db, "s");
                throw new Error("stop");
            }),
        );
        assert.equal(db.all("SELECT * FROM sessions").length, 0);
        assert.throws(() => db.run("DELETE FROM sessions"), /Database.write/);
    });
});

describe("metric writer", () => {
    test("writes in batches and keeps every digit of the time", async () => {
        const { db, writer } = open({ writer: { batchSize: 10, flushIntervalMs: 5 } });
        addSession(db, "s");
        const time = 1_798_509_660_178_979_331n;
        for (let i = 0n; i < 25n; i++) writer.enqueue("s", [sample("topic-s", String(time + i))]);
        assert.equal(count(db), 0);
        await until("all rows", () => count(db) === 25);
        assert.equal(
            db.get("SELECT max(received_unix_ns) AS t FROM metric_samples")!.t,
            time + 24n,
        );
        const stats = writer.diagnostics();
        assert.equal(stats.batches, 3);
        assert.equal(stats.written, 25);
        assert.equal(stats.highWaterMark, 25);
        assert.ok(stats.maxBatchMs > 0 && stats.totalBatchMs >= stats.maxBatchMs);
    });

    test("a full queue drops whole messages and counts them per session", async () => {
        const { db, writer } = open({ writer: { capacity: 5 } });
        addSession(db, "s");
        const message = [sample("topic-s"), sample("topic-s"), sample("topic-s")];
        assert.equal(writer.enqueue("s", message), true);
        assert.equal(writer.enqueue("s", message), false);
        await writer.flush();
        assert.equal(count(db), 3);
        assert.equal(writer.dropped("s"), 3);
        assert.equal(writer.dropped("other"), 0);
    });

    test("a topic of another session is refused without losing the other rows", async () => {
        const { db, writer } = open();
        addSession(db, "a");
        addSession(db, "b");
        writer.enqueue("a", [sample("topic-a"), sample("topic-b"), sample("topic-a")]);
        await writer.flush();
        assert.equal(count(db), 2);
        assert.equal(writer.dropped("a"), 1);
        assert.match(writer.diagnostics().lastError!, /FOREIGN KEY/);
    });

    test("rows wait while SQLite fails", async () => {
        const { db, writer } = open({ writer: { flushIntervalMs: 5 } });
        addSession(db, "s");
        const other = new DatabaseSync(join(dataDir, "rais.sqlite"));
        db.get("PRAGMA busy_timeout = 1");
        other.exec("BEGIN IMMEDIATE");
        writer.enqueue("s", [sample("topic-s")]);
        await until("a failed batch", () => writer.diagnostics().failedBatches > 0);
        assert.equal(writer.diagnostics().queued, 1);
        other.exec("ROLLBACK");
        other.close();
        await until("the retry", () => count(db) === 1);
        assert.equal(writer.dropped("s"), 0);
    });

    test("a flush that cannot succeed ends and counts the loss", async () => {
        const { db, writer } = open();
        addSession(db, "s");
        const other = new DatabaseSync(join(dataDir, "rais.sqlite"));
        db.get("PRAGMA busy_timeout = 1");
        other.exec("BEGIN IMMEDIATE");
        writer.enqueue("s", [sample("topic-s"), sample("topic-s")]);
        await writer.flush();
        other.close();
        assert.equal(writer.dropped("s"), 2);
        assert.equal(writer.diagnostics().queued, 0);
    });
});
