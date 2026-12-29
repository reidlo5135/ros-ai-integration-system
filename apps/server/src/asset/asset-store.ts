import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { copyFile, open, readFile, rename, rm, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { toUnixNs, type Asset } from "@rais/contracts";
import { ApiException, errorMessage } from "../common/errors.js";
import { newId, nowUnixNs } from "../common/ids.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { Database, type Row } from "../storage/database.js";

const OWN_FILE = /^ast-[0-9a-z]{9}-[0-9a-f]{12}$/;

type NewAsset = Pick<Asset, "kind" | "fileName" | "mediaType" | "sizeBytes" | "sourceAssetId">;

/** Keeps files under names of its own. The name a client gave is only text to show. */
@Injectable()
export class AssetStore {
    readonly #logger = new Logger(AssetStore.name);
    readonly #root: string;
    readonly #inUse = new Map<string, number>();

    constructor(
        private readonly db: Database,
        @Inject(SERVER_CONFIG) config: ServerConfig,
    ) {
        this.#root = assetsRoot(config);
        rmSync(incomingDirectory(config), { recursive: true, force: true });
        mkdirSync(incomingDirectory(config), { recursive: true });
        // Left by a server that ended between the file and its row.
        for (const name of readdirSync(this.#root)) {
            if (OWN_FILE.test(name) && !this.#row(name)) rmSync(this.#path(name));
        }
    }

    get(id: string): Asset {
        const row = this.#row(id);
        if (!row) throw new ApiException("NOT_FOUND", `No asset ${id}`);
        return toAssetDto(row);
    }

    /** Takes over a file of the incoming directory. */
    async add(path: string, asset: NewAsset): Promise<Asset> {
        const id = newId("ast");
        await rename(path, this.#path(id));
        return this.#insert(id, asset, () => {});
    }

    /** Copies a file from elsewhere. "also" runs in the transaction that makes the asset visible. */
    async import(path: string, asset: NewAsset, also: (asset: Asset) => void): Promise<Asset> {
        const id = newId("ast");
        try {
            await copyFile(path, this.#path(id));
        } catch (error) {
            await rm(this.#path(id), { force: true });
            throw error;
        }
        return this.#insert(id, asset, also);
    }

    async open(id: string): Promise<FileHandle> {
        this.get(id);
        return open(this.#path(id)).catch(missing(id));
    }

    async read(id: string): Promise<Buffer> {
        this.get(id);
        return readFile(this.#path(id)).catch(missing(id));
    }

    async copyTo(id: string, path: string): Promise<void> {
        this.get(id);
        await copyFile(this.#path(id), path).catch(missing(id));
    }

    /** The asset cannot be deleted until the returned function is called. */
    hold(id: string): () => void {
        this.#inUse.set(id, (this.#inUse.get(id) ?? 0) + 1);
        let held = true;
        return () => {
            if (!held) return;
            held = false;
            const count = this.#inUse.get(id)! - 1;
            if (count === 0) this.#inUse.delete(id);
            else this.#inUse.set(id, count);
        };
    }

    async delete(id: string): Promise<void> {
        this.get(id);
        if (this.#inUse.has(id)) throw new ApiException("CONFLICT", `Asset ${id} is being used`);
        this.db.write(() => this.db.run("DELETE FROM assets WHERE id = ?", id));
        // Without its row the file is unreachable, and the next start removes it.
        await rm(this.#path(id), { force: true }).catch((error: unknown) =>
            this.#logger.warn(`The file of ${id} was not deleted: ${errorMessage(error)}`),
        );
    }

    #row(id: string): Row | undefined {
        return this.db.get("SELECT * FROM assets WHERE id = ?", id);
    }

    /** IDs come from newId(), or were found in the table. */
    #path(id: string): string {
        return join(this.#root, id);
    }

    #insert(id: string, asset: NewAsset, also: (asset: Asset) => void): Asset {
        const createdAt = nowUnixNs();
        const created: Asset = { id, ...asset, createdAtUnixNs: toUnixNs(createdAt) };
        try {
            this.db.write(() => {
                this.db.run(
                    `INSERT INTO assets (id, kind, file_name, media_type, size_bytes,
                        created_at_unix_ns, source_asset_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    id,
                    asset.kind,
                    asset.fileName,
                    asset.mediaType,
                    asset.sizeBytes,
                    createdAt,
                    asset.sourceAssetId,
                );
                also(created);
            });
        } catch (error) {
            rmSync(this.#path(id), { force: true });
            throw error;
        }
        return created;
    }
}

const assetsRoot = ({ dataDir }: ServerConfig) => join(dataDir, "assets");
export const incomingDirectory = (config: ServerConfig) => join(assetsRoot(config), ".incoming");

function missing(id: string) {
    return (error: unknown): never => {
        throw new ApiException("UNAVAILABLE", `The file of asset ${id} cannot be read`, {
            cause: error,
        });
    };
}

export function toAssetDto(row: Row): Asset {
    return {
        id: row.id as string,
        kind: row.kind as Asset["kind"],
        fileName: row.file_name as string,
        mediaType: row.media_type as string,
        sizeBytes: Number(row.size_bytes),
        createdAtUnixNs: toUnixNs(row.created_at_unix_ns as bigint),
        sourceAssetId: row.source_asset_id as string | null,
    };
}
