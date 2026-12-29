const INITIAL_CAPACITY = 1_024;

/** The latest samples of one metric in time order. Grows up to its capacity, then forgets. */
export class SeriesBuffer {
    #times = new Float64Array(INITIAL_CAPACITY);
    #values = new Float64Array(INITIAL_CAPACITY);
    #start = 0;
    #size = 0;

    constructor(private readonly capacity = 120_000) {}

    get size(): number {
        return this.#size;
    }

    /** NaN stands for a sample without a value. */
    push(ms: number, value: number): void {
        if (this.#size === this.#times.length) {
            if (this.#size < this.capacity) this.#grow();
            else {
                this.#start = (this.#start + 1) % this.#times.length;
                this.#size -= 1;
            }
        }
        // The clock of the server can be set back. The order matters more than the exact time.
        const last = this.#size > 0 ? this.time(this.#size - 1) : -Infinity;
        const index = (this.#start + this.#size) % this.#times.length;
        this.#times[index] = Math.max(ms, last);
        this.#values[index] = value;
        this.#size += 1;
    }

    time(i: number): number {
        return this.#times[(this.#start + i) % this.#times.length]!;
    }

    value(i: number): number {
        return this.#values[(this.#start + i) % this.#values.length]!;
    }

    /** The index of the first sample that is not before the time. */
    lowerBound(ms: number): number {
        let [low, high] = [0, this.#size];
        while (low < high) {
            const middle = (low + high) >> 1;
            if (this.time(middle) < ms) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    #grow(): void {
        const length = Math.min(this.#times.length * 2, this.capacity);
        const [times, values] = [new Float64Array(length), new Float64Array(length)];
        for (let i = 0; i < this.#size; ++i) {
            times[i] = this.time(i);
            values[i] = this.value(i);
        }
        [this.#times, this.#values, this.#start] = [times, values, 0];
    }
}

/** null breaks the line, undefined only says that this series has no point here. */
export type PlotValues = (number | null | undefined)[];

/** Longer silences are shown as gaps, not as a line from one end to the other. */
const GAP_MS = 1_000;

/**
 * Reduces series to two points per bucket, the smallest and the largest value, so that peaks stay
 * visible at any rate. All series share the time axis. Times are in seconds, as uPlot expects.
 */
export function downsample(
    series: readonly (SeriesBuffer | undefined)[],
    from: number,
    to: number,
    buckets: number,
): { times: number[]; values: PlotValues[] } {
    const width = (to - from) / buckets;
    const times = Array.from(
        { length: 2 * buckets },
        (_, i) => (from + (i / 2 + 0.25) * width) / 1_000,
    );
    const values = series.map((buffer) => {
        const out: PlotValues = new Array(2 * buckets).fill(undefined);
        if (!buffer || !(width > 0)) return out;
        let previous = -Infinity;
        for (let i = buffer.lowerBound(from); i < buffer.size && buffer.time(i) <= to;) {
            const bucket = Math.min(buckets - 1, Math.floor((buffer.time(i) - from) / width));
            const end = bucket === buckets - 1 ? Infinity : from + (bucket + 1) * width;
            if (buffer.time(i) - previous > GAP_MS) {
                const empty = 2 * Math.floor((previous - from) / width) + 2;
                if (empty >= 0 && empty < 2 * bucket) out[empty] = null;
            }
            let [min, max, minAt, maxAt] = [Infinity, -Infinity, -1, -1];
            let missing = false;
            for (; i < buffer.size && buffer.time(i) < end && buffer.time(i) <= to; ++i) {
                const value = buffer.value(i);
                if (Number.isNaN(value)) missing = true;
                if (value < min) [min, minAt] = [value, i];
                if (value > max) [max, maxAt] = [value, i];
                previous = buffer.time(i);
            }
            const slot = 2 * bucket;
            if (minAt < 0) out[slot] = null;
            else if (minAt === maxAt) {
                out[slot] = min;
                if (missing) out[slot + 1] = null;
            } else [out[slot], out[slot + 1]] = minAt < maxAt ? [min, max] : [max, min];
        }
        return out;
    });
    return { times, values };
}
