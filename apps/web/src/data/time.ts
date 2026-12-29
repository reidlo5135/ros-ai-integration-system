/** Exact to a microsecond, which is what a double can hold for the current time. */
export function nsToMs(ns: string): number {
    return ns.length > 3 ? Number(ns.slice(0, -3)) / 1_000 : Number(ns) / 1e6;
}

export function msToNs(ms: number): string {
    return String(BigInt(Math.round(ms * 1_000)) * 1_000n);
}

const CLOCK = new Intl.DateTimeFormat("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
});
const DATE = new Intl.DateTimeFormat("ko-KR", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
});

export const formatClock = (ms: number): string => CLOCK.format(ms);
export const formatDate = (ms: number): string => DATE.format(ms);

/** m:ss.s from the start of a recording. */
export function formatElapsed(ms: number): string {
    const tenths = Math.floor(Math.max(0, ms) / 100);
    const minutes = Math.floor(tenths / 600);
    const seconds = Math.floor(tenths / 10) % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}.${tenths % 10}`;
}

export function formatValue(value: number | null | undefined): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    const size = Math.abs(value);
    if (size !== 0 && (size < 0.001 || size >= 100_000)) return value.toExponential(2);
    return value.toFixed(size < 10 ? 3 : size < 1_000 ? 2 : 1);
}
