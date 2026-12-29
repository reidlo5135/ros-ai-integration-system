import { useState } from "react";
import { formatDate, formatElapsed, nsToMs } from "../data/time.ts";
import { useObservable } from "../feeds/observable.ts";
import type { ReplayFeed, ReplayRecording } from "../feeds/replay-feed.ts";
import type { Marker } from "./metric-chart.tsx";
import { Empty, ErrorText } from "./ui.tsx";

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];

export function ReplayTimeline(props: {
    feed: ReplayFeed;
    recordings: ReplayRecording[];
    onRecording: (recording: ReplayRecording) => void;
    markers: Marker[];
}) {
    const feed = useObservable(props.feed);
    /** The position while it is being dragged. */
    const [dragged, setDragged] = useState<number | null>(null);
    const { playback, recording } = feed;
    const usable = props.recordings.filter(({ range }) => range !== null);
    if (usable.length === 0) {
        return (
            <section className="timeline" aria-label="Replay 타임라인">
                <Empty>이 세션에는 재생할 수 있는 READY 기록이 없습니다.</Empty>
            </section>
        );
    }
    const range = recording?.range;
    const [from, to] = range ? [nsToMs(range.from), nsToMs(range.to)] : [0, 1];
    const position = dragged ?? (playback ? nsToMs(playback.positionUnixNs) : from);
    const isPlaying = playback?.state === "PLAYING";
    const enabled = feed.status === "ready";
    const drop = () => {
        if (dragged === null) return;
        void feed.seek(dragged).finally(() => setDragged(null));
    };
    return (
        <section className="timeline" aria-label="Replay 타임라인">
            <div className="timeline-row">
                <button
                    type="button"
                    className="primary"
                    disabled={!enabled}
                    onClick={() => void feed.toggle()}
                >
                    {isPlaying ? "❚❚ 일시정지" : "▶ 재생"}
                </button>
                <span className="time">
                    {formatElapsed(position - from)} / {formatElapsed(to - from)}
                </span>
                <div className="track">
                    <input
                        type="range"
                        aria-label="재생 위치"
                        aria-valuetext={formatDate(position)}
                        min={0}
                        max={to - from}
                        step="any"
                        value={position - from}
                        disabled={!enabled}
                        onChange={(event) => setDragged(from + event.target.valueAsNumber)}
                        onPointerUp={drop}
                        onKeyUp={drop}
                        onBlur={drop}
                    />
                    {props.markers
                        .filter(({ ms }) => ms >= from && ms <= to)
                        .map(({ ms, label }) => (
                            <button
                                key={`${ms}-${label}`}
                                type="button"
                                className="marker"
                                style={{ left: `${(100 * (ms - from)) / (to - from)}%` }}
                                title={`${label} ${formatDate(ms)}`}
                                aria-label={`${label} 시점으로 이동`}
                                disabled={!enabled}
                                onClick={() => void feed.seek(ms)}
                            >
                                ✖
                            </button>
                        ))}
                </div>
                <label>
                    배속
                    <select
                        value={playback?.speed ?? 1}
                        disabled={!enabled}
                        onChange={(event) =>
                            void feed.control({
                                action: "speed",
                                speed: Number(event.target.value),
                            })
                        }
                    >
                        {SPEEDS.map((speed) => (
                            <option key={speed} value={speed}>
                                {speed}×
                            </option>
                        ))}
                    </select>
                </label>
                <label>
                    기록
                    <select
                        value={recording?.recordingId ?? ""}
                        onChange={(event) => {
                            const next = usable.find((r) => r.recordingId === event.target.value);
                            if (next) props.onRecording(next);
                        }}
                    >
                        {usable.map((entry) => (
                            <option key={entry.recordingId} value={entry.recordingId}>
                                {formatDate(nsToMs(entry.range!.from))} ({entry.messageCount}건)
                            </option>
                        ))}
                    </select>
                </label>
                {feed.status === "failed" && (
                    <button type="button" onClick={() => void feed.reopen()}>
                        다시 연결
                    </button>
                )}
            </div>
            <ErrorText>{feed.lastError}</ErrorText>
        </section>
    );
}
