import { toPose, type Pose } from "./odometry.ts";
import { SeriesBuffer } from "./series.ts";
import { Trace } from "./trace.ts";

/**
 * Samples outside of React. Hundreds arrive per second, so views look at "version" at their own
 * pace instead of being rendered for each.
 */
export class TelemetryStore {
    readonly #series = new Map<string, SeriesBuffer>();
    readonly trace = new Trace();
    version = 0;
    latestMs: number | null = null;
    pose: Pose | null = null;
    /** Live samples come without the names of their frames, so these are the usual ones. */
    frameId = "odom";
    childFrameId = "base_link";

    push(metric: string, ms: number, value: number): void {
        let series = this.#series.get(metric);
        if (!series) this.#series.set(metric, (series = new SeriesBuffer()));
        series.push(ms, value);
        this.latestMs = Math.max(this.latestMs ?? ms, ms);
        this.version += 1;
    }

    /** Call it when all metrics of one message are in. */
    commitPose(): void {
        const pose = toPose((metric) => this.latest(metric) ?? NaN);
        if (!pose) return;
        this.pose = pose;
        this.trace.push(...pose.position);
        this.version += 1;
    }

    series(metric: string): SeriesBuffer | undefined {
        return this.#series.get(metric);
    }

    /** null: a sample came but had no finite value. undefined: no sample yet. */
    latest(metric: string): number | null | undefined {
        const series = this.#series.get(metric);
        if (!series || series.size === 0) return undefined;
        const value = series.value(series.size - 1);
        return Number.isNaN(value) ? null : value;
    }

    clear(): void {
        this.#series.clear();
        this.trace.clear();
        this.latestMs = null;
        this.pose = null;
        this.version += 1;
    }
}
