import type { Asset, Session, SlamDefect, SlamMapReport } from "@rais/contracts";
import { useState } from "react";
import { api, messageOf } from "../api/client.ts";
import { DEFECT_NAMES } from "../data/diagnostics.ts";
import { formatDate, nsToMs } from "../data/time.ts";
import type { Polled } from "../hooks/use-polling.ts";
import { Missing, ParameterPatches, SEVERITY_TONES } from "./diagnosis-parts.tsx";
import { Badge, Empty, ErrorText, type Tone } from "./ui.tsx";

const STATES: Record<SlamMapReport["status"], (report: SlamMapReport) => [Tone, string]> = {
    OK: () => ["good", "결함 없음"],
    DEFECTS_FOUND: ({ defects }) => ["warning", `결함 ${defects.length}건`],
    NO_DATA: () => ["muted", "판정 불가"],
};

export function SlamMapPanel(props: {
    maps: Asset[];
    mapId: string | null;
    onMap: (id: string) => void;
    session: Session | null;
    reports: Polled<SlamMapReport[]>;
    report: SlamMapReport | null;
    onReport: (id: string) => void;
    /** The defect that the viewport marks. */
    focus: string | null;
    onFocus: (id: string | null) => void;
}) {
    const { mapId, session, reports, report } = props;
    const [useScans, setUseScans] = useState(true);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);

    const analyze = async () => {
        setBusy(true);
        setFailure(null);
        const sessionId = useScans ? session?.id : undefined;
        try {
            const body = { mapAssetId: mapId!, ...(sessionId && { sessionId }) };
            props.onReport((await api("analyzeSlamMap", { body })).id);
            reports.refresh();
        } catch (error) {
            setFailure(messageOf(error));
        } finally {
            setBusy(false);
        }
    };
    if (props.maps.length === 0) {
        return <Empty>Asset 탭에서 지도 YAML과 이미지를 먼저 추가하세요.</Empty>;
    }
    return (
        <>
            <div className="form">
                <label>
                    지도
                    <select
                        value={mapId ?? ""}
                        onChange={(event) => props.onMap(event.target.value)}
                    >
                        <option value="" disabled>
                            선택
                        </option>
                        {props.maps.map(({ id, fileName }) => (
                            <option key={id} value={id}>
                                {fileName}
                            </option>
                        ))}
                    </select>
                </label>
                <label className="check">
                    <input
                        type="checkbox"
                        checked={useScans && session !== null}
                        disabled={session === null}
                        onChange={(event) => setUseScans(event.target.checked)}
                    />
                    선택한 세션의 스캔과 비교
                </label>
                <button
                    type="button"
                    className="primary"
                    disabled={busy || !mapId}
                    onClick={() => void analyze()}
                >
                    {busy ? "검사 중…" : "지도 검사"}
                </button>
            </div>
            <ErrorText>{failure ?? reports.error}</ErrorText>
            {report && <Report report={report} focus={props.focus} onFocus={props.onFocus} />}
            {(reports.data?.length ?? 0) > 0 && (
                <section aria-label="이전 검사">
                    <h3>이전 검사</h3>
                    <ul className="list">
                        {[...reports.data!].reverse().map((item) => {
                            const [tone, label] = STATES[item.status](item);
                            return (
                                <li key={item.id}>
                                    <button
                                        type="button"
                                        className="row"
                                        aria-pressed={item.id === report?.id}
                                        onClick={() => props.onReport(item.id)}
                                    >
                                        <span>
                                            {formatDate(nsToMs(item.analyzedAtUnixNs))}
                                            {item.sessionId === null && " · 지도만"}
                                        </span>
                                        <Badge tone={tone}>{label}</Badge>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            )}
        </>
    );
}

function Report(props: {
    report: SlamMapReport;
    focus: string | null;
    onFocus: (id: string | null) => void;
}) {
    const { report, focus } = props;
    const { checks, defects, scanMatch } = report;
    const [tone, label] = STATES[report.status](report);
    return (
        <div className="report" aria-live="polite">
            <p>
                <Badge tone={tone}>{label}</Badge> {report.summary}
            </p>
            <table className="facts-table" aria-label="검사 항목">
                <tbody>
                    {checks.map(({ kind, state, reason }) => {
                        const count = defects.filter((defect) => defect.kind === kind).length;
                        return (
                            <tr key={kind}>
                                <th scope="row">{DEFECT_NAMES[kind]}</th>
                                <td>
                                    {state === "NO_DATA" ? (
                                        <>
                                            <Badge tone="muted">자료 없음</Badge> {reason}
                                        </>
                                    ) : count > 0 ? (
                                        <Badge tone="warning">{count}건</Badge>
                                    ) : (
                                        <Badge tone="good">없음</Badge>
                                    )}
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
            {defects.length > 0 && (
                <ul className="list" aria-label="결함">
                    {defects.map((defect) => (
                        <DefectRow
                            key={defect.id}
                            defect={defect}
                            selected={defect.id === focus}
                            onFocus={props.onFocus}
                        />
                    ))}
                </ul>
            )}
            <ParameterPatches patches={report.parameterPatches} />
            {scanMatch && (
                <section aria-label="스캔 정합">
                    <h3>스캔 정합</h3>
                    <dl className="facts">
                        <dt>스캔 · 빔</dt>
                        <dd>
                            {scanMatch.scanCount} · {scanMatch.beamCount.toLocaleString("ko-KR")}
                        </dd>
                        <dt>잔차 p50 · p95</dt>
                        <dd>
                            {scanMatch.residualP50M.toFixed(3)} ·{" "}
                            {scanMatch.residualP95M.toFixed(3)} m
                        </dd>
                        <dt>벽에 맞은 빔</dt>
                        <dd>{(100 * scanMatch.inlierRatio).toFixed(1)}%</dd>
                    </dl>
                </section>
            )}
            <Missing entries={report.missing} />
            <small>{report.engineVersion}</small>
        </div>
    );
}

function DefectRow(props: {
    defect: SlamDefect;
    selected: boolean;
    onFocus: (id: string | null) => void;
}) {
    const { id, kind, severity, confidence, message, suggestion, evidence } = props.defect;
    return (
        <li className="issue">
            <button
                type="button"
                className="row"
                aria-pressed={props.selected}
                title="지도에서 보기"
                onClick={() => props.onFocus(props.selected ? null : id)}
            >
                <Badge tone={SEVERITY_TONES[severity]}>{severity}</Badge>
                <span>
                    <b>{DEFECT_NAMES[kind]}</b> <small>{Math.round(100 * confidence)}%</small>
                    <br />
                    {message}
                </span>
            </button>
            {suggestion && <p className="suggestion">제안: {suggestion}</p>}
            <details>
                <summary>{kind} 근거</summary>
                <pre>{JSON.stringify(evidence, null, 2)}</pre>
            </details>
        </li>
    );
}
