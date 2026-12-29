export interface TimedItem {
    receivedUnixNs: bigint;
    /** Approximate memory use. */
    bytes: number;
}

/** Keeps the items of the last windowNs, but never more than maxBytes. */
export class TimeWindowBuffer<T extends TimedItem> {
    #items: T[] = [];
    #head = 0;
    #bytes = 0;
    #truncatedAt: bigint | null = null;

    constructor(
        readonly windowNs: bigint,
        readonly maxBytes: number,
    ) {}

    get bytes(): number {
        return this.#bytes;
    }

    get length(): number {
        return this.#items.length - this.#head;
    }

    push(item: T): void {
        this.#items.push(item);
        this.#bytes += item.bytes;
        const oldest = item.receivedUnixNs - this.windowNs;
        while (this.length > 0 && this.#items[this.#head]!.receivedUnixNs < oldest) this.#shift();
        while (this.#bytes > this.maxBytes) this.#truncatedAt = this.#shift().receivedUnixNs;
        // Releases the removed items now and then instead of moving the array every time.
        if (this.#head > 1024 && this.#head * 2 > this.#items.length) {
            this.#items = this.#items.slice(this.#head);
            this.#head = 0;
        }
    }

    /** Items in [from, to), and whether the byte limit removed some of them. */
    slice(from: bigint, to: bigint): { items: T[]; truncated: boolean } {
        const items = this.#items
            .slice(this.#head)
            .filter(({ receivedUnixNs }) => receivedUnixNs >= from && receivedUnixNs < to);
        return { items, truncated: this.#truncatedAt !== null && this.#truncatedAt >= from };
    }

    #shift(): T {
        const item = this.#items[this.#head]!;
        this.#head += 1;
        this.#bytes -= item.bytes;
        return item;
    }
}
