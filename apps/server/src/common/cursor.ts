import { createHash } from "node:crypto";
import { MAX_PAGE_LIMIT, type CursorPage } from "@rais/contracts";
import { z } from "zod";
import { ApiException } from "./errors.js";

const CursorSchema = z.strictObject({ f: z.string(), k: z.array(z.string()).min(1).max(2) });

/** Identifies what a cursor belongs to: the route, its filters and its range, but not the limit. */
function fingerprint(route: string, filters: object): string {
    const entries = Object.entries(filters)
        .filter(([key, value]) => key !== "cursor" && key !== "limit" && value !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1));
    return createHash("sha256")
        .update(JSON.stringify([route, entries]))
        .digest("base64url");
}

/** Returns the sort key of the last item already sent, or null for the first page. */
export function decodeCursor(
    cursor: string | undefined,
    route: string,
    filters: object,
    keyLength: 1 | 2,
): string[] | null {
    if (cursor === undefined) return null;
    try {
        const { f, k } = CursorSchema.parse(
            JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
        );
        // With two keys the first one is a time.
        if (f === fingerprint(route, filters) && k.length === keyLength) {
            if (keyLength === 2) BigInt.asIntN(64, BigInt(k[0]!));
            return k;
        }
    } catch {
        // reported below
    }
    throw new ApiException("INVALID_ARGUMENT", "The cursor does not belong to this query");
}

/** Takes up to limit + 1 rows; the extra one only tells that there is another page. */
export function toPage<Row, Item>(
    rows: Row[],
    limit: number,
    route: string,
    filters: object,
    key: (row: Row) => string[],
    map: (row: Row) => Item,
): CursorPage<Item> {
    const page = rows.slice(0, Math.min(limit, MAX_PAGE_LIMIT));
    const last = page.at(-1);
    const nextCursor =
        rows.length > page.length && last !== undefined
            ? Buffer.from(
                  JSON.stringify({ f: fingerprint(route, filters), k: key(last) }),
              ).toString("base64url")
            : null;
    return { items: page.map(map), nextCursor };
}
