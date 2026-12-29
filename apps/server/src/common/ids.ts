import { randomBytes } from "node:crypto";

/** The time part makes IDs sort by creation. */
export function newId(prefix: string): string {
    const time = Date.now().toString(36).padStart(9, "0");
    return `${prefix}-${time}-${randomBytes(6).toString("hex")}`;
}

export function nowUnixNs(): bigint {
    return BigInt(Date.now()) * 1_000_000n;
}
