import type { RiskZone } from "@rais/contracts";
import { causeName } from "../data/diagnostics.ts";
import { formatDate, nsToMs } from "../data/time.ts";
import { Empty, ErrorText } from "./ui.tsx";

export function RiskZonePanel(props: {
    zones: RiskZone[] | undefined;
    error: string | null;
    focus: string | null;
    onFocus: (id: string | null) => void;
}) {
    const { zones, focus } = props;
    return (
        <>
            <ErrorText>{props.error}</ErrorText>
            {zones?.length === 0 && (
                <Empty>아직 위험 구역이 없습니다. Abort 원인을 분석하면 위치별로 모읍니다.</Empty>
            )}
            {zones && zones.length > 0 && (
                <>
                    <p className="empty">
                        이 로봇의 모든 세션에서 분석한 Abort를 모았습니다. 위험 점수는 순위를 위한
                        값이며 확률이 아닙니다.
                    </p>
                    <ul className="list">
                        {[...zones]
                            .sort((a, b) => b.riskScore - a.riskScore)
                            .map((zone) => (
                                <li key={zone.id} className="zone">
                                    <button
                                        type="button"
                                        className="row"
                                        aria-pressed={zone.id === focus}
                                        title="지도에서 보기"
                                        onClick={() =>
                                            props.onFocus(zone.id === focus ? null : zone.id)
                                        }
                                    >
                                        <span>
                                            <b>{causeName(zone.dominantCause)}</b> · Abort{" "}
                                            {zone.abortCount}건
                                        </span>
                                        <span className="time">{zone.riskScore.toFixed(2)}</span>
                                    </button>
                                    <p>
                                        ({zone.center.x.toFixed(2)}, {zone.center.y.toFixed(2)}) ·
                                        반경 {zone.radiusM.toFixed(2)} m · 최근{" "}
                                        {formatDate(nsToMs(zone.lastSeenAtUnixNs))}
                                    </p>
                                    {zone.causes.length > 1 && (
                                        <p>
                                            {zone.causes
                                                .map(({ cause, count }) =>
                                                    [causeName(cause), count].join(" "),
                                                )
                                                .join(" · ")}
                                        </p>
                                    )}
                                </li>
                            ))}
                    </ul>
                </>
            )}
        </>
    );
}
