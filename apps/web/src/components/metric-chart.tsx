import { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import type { MetricInfo } from "../data/odometry.ts";
import { downsample, type PlotValues } from "../data/series.ts";
import type { TelemetryStore } from "../data/telemetry-store.ts";
import { formatClock, formatValue } from "../data/time.ts";
import { useTicker, useVersion } from "../hooks/use-ticker.ts";

/** Validated for color vision deficiency on the chart surface. The order must not change. */
export const SERIES_COLORS = [
    "#338ced",
    "#e76624",
    "#00a888",
    "#d28e05",
    "#e24d8b",
    "#0aac23",
    "#9887ef",
    "#eb6263",
];
const INK = "#9c9c9c";
const GRID = "#2c2c2c";
const CRITICAL = "#dc3c3d";
const REFRESH_MS = 100;
const HEIGHT = 170;
const TABLE_ROWS = 10;

export interface Marker {
    ms: number;
    label: string;
}

/** Splits metrics so that each chart has one axis with one unit. */
export function byUnit(metrics: MetricInfo[]): MetricInfo[][] {
    const groups = new Map<string | null, MetricInfo[]>();
    for (const metric of metrics) {
        const group = groups.get(metric.unit);
        if (group) group.push(metric);
        else groups.set(metric.unit, [metric]);
    }
    return [...groups.values()].flatMap((group) =>
        Array.from({ length: Math.ceil(group.length / SERIES_COLORS.length) }, (_, i) =>
            group.slice(i * SERIES_COLORS.length, (i + 1) * SERIES_COLORS.length),
        ),
    );
}

export function MetricChart(props: {
    title: string;
    metrics: MetricInfo[];
    store: TelemetryStore;
    windowMs: number;
    /** The right edge. Without it the latest sample. */
    endMs?: () => number | null;
    markers: Marker[];
}) {
    const { metrics, store, windowMs } = props;
    const host = useRef<HTMLDivElement>(null);
    const plot = useRef<uPlot | null>(null);
    const drawn = useRef("");
    const markers = useRef(props.markers);
    const [cursor, setCursor] = useState<{ left: number; index: number } | null>(null);
    const [table, setTable] = useState(false);
    const unit = metrics[0]?.unit ?? null;
    const key = metrics.map(({ metric }) => metric).join();

    const refresh = () => {
        const chart = plot.current;
        if (!chart) return;
        const end = props.endMs?.() ?? store.latestMs;
        const state = [store.version, end, windowMs, chart.width, props.markers.length].join();
        if (end === null || drawn.current === state) return;
        drawn.current = state;
        markers.current = props.markers;
        const buckets = Math.max(10, Math.floor(chart.bbox.width / devicePixelRatio / 2));
        const { times, values } = downsample(
            metrics.map(({ metric }) => store.series(metric)),
            end - windowMs,
            end,
            buckets,
        );
        chart.setData([times, ...values] as uPlot.AlignedData, false);
        chart.batch(() => {
            chart.setScale("x", { min: (end - windowMs) / 1_000, max: end / 1_000 });
            chart.setScale("y", rangeOf(values));
        });
    };

    useEffect(() => {
        const element = host.current!;
        const chart = new uPlot(
            {
                width: Math.max(200, element.clientWidth),
                height: HEIGHT,
                legend: { show: false },
                cursor: { y: false, drag: { x: false, y: false }, points: { size: 8 } },
                scales: { x: { time: true, auto: false }, y: { auto: false } },
                axes: [
                    {
                        stroke: INK,
                        grid: { stroke: GRID, width: 1 },
                        ticks: { show: false },
                        space: 90,
                        values: (_, splits) => splits.map((s) => formatClock(s * 1_000)),
                    },
                    {
                        stroke: INK,
                        grid: { stroke: GRID, width: 1 },
                        ticks: { show: false },
                        size: 56,
                        values: (_, splits) => splits.map((value) => String(+value.toPrecision(6))),
                    },
                ],
                series: [
                    {},
                    ...metrics.map(({ label }, i) => ({
                        label,
                        stroke: SERIES_COLORS[i],
                        width: 2,
                        points: { show: false },
                    })),
                ],
                hooks: {
                    draw: [(self) => drawMarkers(self, markers.current)],
                    setCursor: [
                        ({ cursor: { left, idx } }) =>
                            setCursor(
                                left === undefined || left < 0 || idx == null
                                    ? null
                                    : { left, index: idx },
                            ),
                    ],
                },
            },
            [[], ...metrics.map(() => [])] as uPlot.AlignedData,
            element,
        );
        plot.current = chart;
        drawn.current = "";
        const observer = new ResizeObserver(() => {
            chart.setSize({ width: Math.max(200, element.clientWidth), height: HEIGHT });
        });
        observer.observe(element);
        return () => {
            observer.disconnect();
            chart.destroy();
            plot.current = null;
        };
        // "key" stands for the metrics.
    }, [key]);
    useTicker(refresh, REFRESH_MS);

    return (
        <figure className="chart">
            <figcaption>
                <span className="chart-title">
                    {props.title}
                    {unit && <small> ({unit})</small>}
                </span>
                {metrics.length > 1 && (
                    <ul className="legend">
                        {metrics.map(({ metric, label }, i) => (
                            <li key={metric}>
                                <span
                                    className="key"
                                    style={{ background: SERIES_COLORS[i] }}
                                    aria-hidden="true"
                                />
                                {label}
                            </li>
                        ))}
                    </ul>
                )}
                <button
                    type="button"
                    className="quiet"
                    aria-pressed={table}
                    onClick={() => setTable(!table)}
                >
                    표
                </button>
            </figcaption>
            <div className="plot" ref={host}>
                {cursor && plot.current && (
                    <Tooltip plot={plot.current} metrics={metrics} {...cursor} />
                )}
            </div>
            {table && <LatestTable metrics={metrics} store={store} />}
        </figure>
    );
}

function Tooltip(props: { plot: uPlot; metrics: MetricInfo[]; left: number; index: number }) {
    const { plot, metrics, left, index } = props;
    const time = plot.data[0][index];
    if (time === undefined) return null;
    const alignRight = left > plot.over.clientWidth / 2;
    const style = alignRight
        ? { right: plot.over.clientWidth - left + 14 }
        : { left: left + 56 + 14 };
    return (
        <div className="tooltip" style={style}>
            <div>{formatClock(time * 1_000)}</div>
            {metrics.map(({ metric, label, unit }, i) => (
                <div key={metric}>
                    <span
                        className="key"
                        style={{ background: SERIES_COLORS[i] }}
                        aria-hidden="true"
                    />
                    {label} <b>{formatValue(nearest(plot.data[i + 1] as PlotValues, index))}</b>{" "}
                    {unit}
                </div>
            ))}
        </div>
    );
}

/** A bucket can be empty when samples are rare. The next ones on both sides are as good. */
function nearest(values: PlotValues, index: number): number | null | undefined {
    for (let distance = 0; distance <= 4; ++distance) {
        const value = values[index - distance] ?? values[index + distance];
        if (value !== undefined) return value;
    }
    return undefined;
}

/** The numbers behind the lines, for those who cannot use the chart. */
function LatestTable({ metrics, store }: { metrics: MetricInfo[]; store: TelemetryStore }) {
    useVersion(() => store.version, 500);
    const first = metrics[0] && store.series(metrics[0].metric);
    const size = first?.size ?? 0;
    const rows = Array.from({ length: Math.min(TABLE_ROWS, size) }, (_, i) => size - 1 - i);
    return (
        <table>
            <thead>
                <tr>
                    <th scope="col">시각</th>
                    {metrics.map(({ metric, label }) => (
                        <th scope="col" key={metric}>
                            {label}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {rows.map((row) => (
                    <tr key={row}>
                        <td>{formatClock(first!.time(row))}</td>
                        {metrics.map(({ metric }) => {
                            const series = store.series(metric);
                            const at = series?.lowerBound(first!.time(row)) ?? 0;
                            const value = series && at < series.size ? series.value(at) : undefined;
                            return <td key={metric}>{formatValue(value)}</td>;
                        })}
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function rangeOf(values: PlotValues[]): { min: number; max: number } {
    let [min, max] = [Infinity, -Infinity];
    for (const value of values.flat()) {
        if (value == null) continue;
        min = Math.min(min, value);
        max = Math.max(max, value);
    }
    if (min > max) return { min: -1, max: 1 };
    // Without a lower limit the noise of a robot that stands still would fill the chart.
    const padding = Math.max((max - min) * 0.08, 0.05, Math.abs(max) * 1e-6);
    return { min: min - padding, max: max + padding };
}

function drawMarkers(chart: uPlot, markers: Marker[]): void {
    const { ctx, bbox } = chart;
    const ratio = devicePixelRatio;
    const { min, max } = chart.scales.x!;
    ctx.save();
    ctx.font = `${11 * ratio}px system-ui, sans-serif`;
    ctx.textBaseline = "top";
    /** Where the last label ends. One without room is left out: the line says enough. */
    let taken = bbox.left;
    for (const { ms, label } of markers) {
        const seconds = ms / 1_000;
        if (min == null || max == null || seconds < min || seconds > max) continue;
        const x = chart.valToPos(seconds, "x", true);
        ctx.strokeStyle = CRITICAL;
        ctx.lineWidth = 2 * ratio;
        ctx.beginPath();
        ctx.moveTo(x, bbox.top);
        ctx.lineTo(x, bbox.top + bbox.height);
        ctx.stroke();
        ctx.fillStyle = "#efefef";
        const text = `✖ ${label}`;
        const { width } = ctx.measureText(text);
        const start = [x + 5 * ratio, x - 5 * ratio - width].find(
            (from) => from >= taken && from + width <= bbox.left + bbox.width,
        );
        if (start === undefined) continue;
        ctx.fillText(text, start, bbox.top + 2 * ratio);
        taken = start + width;
    }
    ctx.restore();
}
