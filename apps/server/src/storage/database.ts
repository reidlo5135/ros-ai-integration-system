import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { Inject, Injectable, type OnApplicationShutdown } from "@nestjs/common";
import { errorMessage } from "../common/errors.js";
import { nowUnixNs } from "../common/ids.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { MIGRATIONS, type Migration } from "./migrations.js";

/** Integers are read as bigint, because Unix ns do not fit a number. */
export type Row = Record<string, null | bigint | number | string | Uint8Array>;

export function migrate(db: DatabaseSync, migrations: readonly Migration[]): void {
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at_unix_ns INTEGER NOT NULL
    ) STRICT`);
    const applied = db
        .prepare("SELECT version, name FROM schema_migrations ORDER BY version")
        .all() as unknown as { version: number; name: string }[];
    for (const [i, { version, name }] of applied.entries()) {
        const known = migrations[i];
        if (known?.version !== version || known.name !== name) {
            throw new Error(`The database has migration ${version} (${name}), unknown here`);
        }
    }
    for (const { version, name, sql } of migrations.slice(applied.length)) {
        db.exec("BEGIN IMMEDIATE");
        try {
            db.exec(sql);
            db.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(
                version,
                name,
                nowUnixNs(),
            );
            db.exec("COMMIT");
        } catch (error) {
            db.exec("ROLLBACK");
            throw new Error(`Migration ${version} (${name}) failed: ${errorMessage(error)}`, {
                cause: error,
            });
        }
    }
}

/** The only SQLite connection. Everything that writes goes through write(). */
@Injectable()
export class Database implements OnApplicationShutdown {
    readonly #db: DatabaseSync;
    readonly #lock: DatabaseSync;
    readonly #statements = new Map<string, StatementSync>();
    #writing = false;

    constructor(@Inject(SERVER_CONFIG) { dataDir }: ServerConfig) {
        mkdirSync(dataDir, { recursive: true });
        this.#lock = lock(join(dataDir, "server.lock"));
        try {
            this.#db = new DatabaseSync(join(dataDir, "rais.sqlite"));
            this.#db.exec("PRAGMA journal_mode = WAL");
            this.#db.exec("PRAGMA synchronous = NORMAL");
            this.#db.exec("PRAGMA foreign_keys = ON");
            this.#db.exec("PRAGMA busy_timeout = 1000");
            migrate(this.#db, MIGRATIONS);
        } catch (error) {
            this.#lock.close();
            throw error;
        }
    }

    all<T extends Row = Row>(sql: string, ...values: SQLInputValue[]): T[] {
        return this.#prepare(sql).all(...values) as T[];
    }

    get<T extends Row = Row>(sql: string, ...values: SQLInputValue[]): T | undefined {
        return this.#prepare(sql).get(...values) as T | undefined;
    }

    /** Only inside write(). Returns the number of changed rows. */
    run(sql: string, ...values: SQLInputValue[]): number {
        if (!this.#writing) throw new Error("Writes need Database.write()");
        return Number(this.#prepare(sql).run(...values).changes);
    }

    /** One transaction. A nested call joins the outer one. */
    write<T>(work: () => T): T {
        if (this.#writing) return work();
        this.#db.exec("BEGIN IMMEDIATE");
        this.#writing = true;
        try {
            const result = work();
            this.#db.exec("COMMIT");
            return result;
        } catch (error) {
            // Some errors, such as a full disk, already ended the transaction.
            if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
            throw error;
        } finally {
            this.#writing = false;
        }
    }

    onApplicationShutdown(): void {
        this.close();
    }

    close(): void {
        if (!this.#db.isOpen) return;
        this.#statements.clear();
        this.#db.close();
        this.#lock.close();
    }

    #prepare(sql: string): StatementSync {
        let statement = this.#statements.get(sql);
        if (!statement) {
            statement = this.#db.prepare(sql);
            statement.setReadBigInts(true);
            this.#statements.set(sql, statement);
        }
        return statement;
    }
}

/**
 * Two servers on one data directory would stop each other's recorders during recovery. The
 * operating system drops this lock when the process ends in any way.
 */
function lock(path: string): DatabaseSync {
    const db = new DatabaseSync(path);
    try {
        db.exec("BEGIN EXCLUSIVE");
        return db;
    } catch (error) {
        db.close();
        throw new Error(`Another server uses this data directory (${path})`, { cause: error });
    }
}
