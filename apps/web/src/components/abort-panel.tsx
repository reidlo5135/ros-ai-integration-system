import type { AbortBlackboxBundle, AbortReport } from "@rais/contracts";
import { useState } from "react";
import { api, messageOf } from "../api/client.ts";
import { CAUSE_NAMES, causeName } from "../data/diagnostics.ts";
import { formatDate, formatValue, nsToMs } from "../data/time.ts";
import type { Polled } from "../hooks/use-polling.ts";
import { Missing, ParameterPatches } from "./diagnosis-parts.tsx";
import { Badge, Empty, ErrorText, type Tone } from "./ui.tsx";

const TONES: Record<AbortReport["status"], Tone> = {
    CLASSIFIED: "info",
    INCONCLUSIVE: "warning",
    NO_DATA: "muted",
};
const labelOf = ({ status, rootCause }: AbortReport) =>
    status === "NO_DATA" ? "자료 부족" : causeName(rootCause);

/** Reports come oldest first, so the newest of each bundle stays. */
export const newestReports = (reports: AbortReport[] | undefined): Map<string, AbortReport> =>
    new Map((reports ?? []).map((report) => [report.bundleId, report]));

export function AbortPanel(props: {
    bundles: AbortBlackboxBundle[] | undefined;
    reports: Polled<AbortReport[]>;
    openId: string | null;
    onOpen: (bundleId: string | null) => void;
    /** The report whose position the viewport marks. */
    focus: string | null;
    onFocus: (reportId: string | null) => void;
    onReplay: (bundle: AbortBlackboxBundle) => void;
    onAnalyzed: () => void;
}) {
    const { openId } = props;
    const [running, setRunning] = useState<string | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const bundles = [...(props.bundles ?? [])].reverse();
    const newest = newestReports(props.reports.data);
    const pending = props.reports.data
        ? bundles.filter(({ id, state }) => state !== "CAPTURING" && !newest.has(id))
        : [];

    const analyze = async (ids: string[]) => {
        setFailure(null);
        try {
            for (const id of ids) {
                setRunning(id);
                await api("analyzeAbort", { body: { bundleId: id } });
                props.reports.refresh();
            }
        } catch (error) {
            setFailure(messageOf(error));
        } finally {
            setRunning(null);
            props.onAnalyzed();
        }
    };
    if (props.bundles && bundles.length === 0) {
        return <Empty>이 세션에는 Nav2 Abort 기록이 없습니다.</Empty>;
    }
    return (
        <>
            {pending.length > 1 && (
                <button
                    type="button"
                    className="primary"
                    disabled={running !== null}
                    onClick={() => void analyze(pending.map(({ id }) => id))}
                >
                    {running ? "분석 중…" : `분석하지 않은 Abort ${pending.length}건 분석`}
                </button>
            )}
            <ErrorText>{failure ?? props.reports.error}</ErrorText>
            <ul className="list">
                {bundles.map((bundle) => {
                    const { id, state, trigger } = bundle;
                    const report = newest.get(id);
                    const isOpen = openId === id;
                    return (
                        <li key={id}>
                            <button
                                type="button"
                                className="row"
                                aria-expanded={isOpen}
                                onClick={() => props.onOpen(isOpen ? null : id)}
                            >
                                <span>{formatDate(nsToMs(trigger.receivedUnixNs))}</span>
                                <Badge tone={report ? TONES[report.status] : "muted"}>
                                    {report ? labelOf(report) : "분석 전"}
                                </Badge>
                            </button>
                            {isOpen && (
                                <div className="detail">
                                    <div className="actions">
                                        <button
                                            type="button"
                                            disabled={running !== null || state === "CAPTURING"}
                                            onClick={() => void analyze([id])}
                                        >
                                            {running === id
                                                ? "분석 중…"
                                                : report
                                                  ? "다시 분석"
                                                  : "원인 분석"}
                                        </button>
                                        <button
                                            type="button"
                                            disabled={bundle.recordingIds.length === 0}
                                            onClick={() => props.onReplay(bundle)}
                                        >
                                            Replay에서 보기
                                        </button>
                                        {report?.location && (
                                            <button
                                                type="button"
                                                aria-pressed={props.focus === report.id}
                                                onClick={() =>
                                                    props.onFocus(
                                                        props.focus === report.id
                                                            ? null
                                                            : report.id,
                                                    )
                                                }
                                            >
                                                위치 보기
                                            </button>
                                        )}
                                    </div>
                                    {state === "CAPTURING" && (
                                        <Empty>자료 수집이 끝나면 분석할 수 있습니다.</Empty>
                                    )}
                                    {report && <Report report={report} />}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        </>
    );
}

function Report({ report }: { report: AbortReport }) {
    const { candidates, evidence, location } = report;
    const exceeded = evidence.filter((entry) => entry.exceeded);
    const normal = evidence.filter((entry) => !entry.exceeded);
    return (
        <div className="report" aria-live="polite">
            <p>
                <Badge tone={TONES[report.status]}>
                    {labelOf(report)}
                    {report.confidence !== null && ` ${Math.round(100 * report.confidence)}%`}
                </Badge>{" "}
                {report.summary}
            </p>
            {candidates.length > 0 && (
                <section aria-label="원인 후보">
                    <h3>원인 후보</h3>
                    <table className="bars">
                        <tbody>
                            {candidates.map(({ cause, score }) => (
                                <tr key={cause}>
                                    <th scope="row">{CAUSE_NAMES[cause]}</th>
                                    <td>
                                        <span
                                            className="bar"
                                            style={{ width: `${100 * score}%` }}
                                            aria-hidden="true"
                                        />
                                    </td>
                                    <td>{score.toFixed(2)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <p className="empty">
                        규칙: {causeName(report.ruleCause)} · 모델: {causeName(report.modelCause)}
                    </p>
                </section>
            )}
            {exceeded.length > 0 && (
                <section aria-label="근거">
                    <h3>근거</h3>
                    <EvidenceTable evidence={exceeded} />
                </section>
            )}
            {normal.length > 0 && (
                <details>
                    <summary>기준 안에 있는 지표 {normal.length}개</summary>
                    <EvidenceTable evidence={normal} />
                </details>
            )}
            <ParameterPatches patches={report.parameterPatches} />
            {location && (
                <p>
                    위치 ({location.x.toFixed(2)}, {location.y.toFixed(2)}) ±{" "}
                    {location.uncertaintyM.toFixed(2)} m <small>{location.frameId}</small>
                </p>
            )}
            <Missing entries={report.missing} />
            <small>
                {report.ruleVersion} · {report.modelVersion} · {report.featureSchemaVersion}
            </small>
        </div>
    );
}

function EvidenceTable({ evidence }: { evidence: AbortReport["evidence"] }) {
    return (
        <table className="numbers">
            <thead>
                <tr>
                    <th scope="col">지표</th>
                    <th scope="col">값</th>
                    <th scope="col">기준</th>
                </tr>
            </thead>
            <tbody>
                {evidence.map(({ feature, value, unit, threshold, supports, message }) => (
                    <tr key={feature} title={`${feature} · ${CAUSE_NAMES[supports]}`}>
                        <th scope="row">{message}</th>
                        <td>
                            {formatValue(value)} {unit}
                        </td>
                        <td>{formatValue(threshold)}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}
