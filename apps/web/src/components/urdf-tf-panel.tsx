import type {
    Asset,
    FeatureManifest,
    Session,
    StudioRestRequestInput,
    UrdfTfIssue,
    UrdfTfReport,
} from "@rais/contracts";
import { useState } from "react";
import { api, messageOf } from "../api/client.ts";
import { formatDate, nsToMs } from "../data/time.ts";
import { usePolling } from "../hooks/use-polling.ts";
import { Badge, Empty, ErrorText, type Tone } from "./ui.tsx";

const STATUS_TONES: Record<UrdfTfReport["status"], Tone> = {
    PASS: "good",
    WARN: "warning",
    FAIL: "critical",
};
/** Issues of a severity count towards this status of the report. */
const GROUPS: { status: UrdfTfReport["status"]; severities: UrdfTfIssue["severity"][] }[] = [
    { status: "FAIL", severities: ["CRITICAL", "ERROR"] },
    { status: "WARN", severities: ["WARNING"] },
    { status: "PASS", severities: ["INFO"] },
];

export function UrdfTfPanel(props: {
    urdfs: Asset[];
    urdfId: string | null;
    onUrdf: (id: string) => void;
    session: Session | null;
    feature: FeatureManifest | null;
    highlight: string | null;
    /** The frame to show in the viewport. */
    onHighlight: (frame: string | null) => void;
    /** Set when the viewport has no such link or frame. */
    notFound: boolean;
}) {
    const { urdfId, session, feature } = props;
    const [useTf, setUseTf] = useState(true);
    const [useFeature, setUseFeature] = useState(true);
    const [report, setReport] = useState<UrdfTfReport | null>(null);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const reports = usePolling(
        urdfId,
        (signal) =>
            api("listUrdfTfReports", { query: { urdfAssetId: urdfId!, limit: 500 } }, { signal }),
        30_000,
    );
    const shown = report?.urdfAssetId === urdfId ? report : null;

    const show = (next: UrdfTfReport | null) => {
        setReport(next);
        props.onHighlight(null);
    };
    const validate = async () => {
        setBusy(true);
        setFailure(null);
        const body: StudioRestRequestInput<"validateUrdfTf">["body"] = {
            urdfAssetId: urdfId!,
            ...(useTf && session && { sessionId: session.id }),
            ...(useFeature && feature && { featureId: feature.id }),
        };
        try {
            show(await api("validateUrdfTf", { body }));
            reports.refresh();
        } catch (error) {
            setFailure(messageOf(error));
        } finally {
            setBusy(false);
        }
    };
    if (props.urdfs.length === 0) return <Empty>Asset 탭에서 URDF를 먼저 추가하세요.</Empty>;
    return (
        <>
            <div className="form">
                <label>
                    URDF
                    <select
                        value={urdfId ?? ""}
                        onChange={(event) => props.onUrdf(event.target.value)}
                    >
                        <option value="" disabled>
                            선택
                        </option>
                        {props.urdfs.map(({ id, fileName }) => (
                            <option key={id} value={id}>
                                {fileName}
                            </option>
                        ))}
                    </select>
                </label>
                <label className="check">
                    <input
                        type="checkbox"
                        checked={useTf && session !== null}
                        disabled={session === null}
                        onChange={(event) => setUseTf(event.target.checked)}
                    />
                    선택한 세션의 기록에서 TF 비교
                </label>
                <label className="check">
                    <input
                        type="checkbox"
                        checked={useFeature && feature !== null}
                        disabled={feature === null}
                        onChange={(event) => setUseFeature(event.target.checked)}
                    />
                    Kinematics 프로파일 {feature ? `(${feature.kinematicsProfile.kind})` : "없음"}
                </label>
                <button
                    type="button"
                    className="primary"
                    disabled={busy || !urdfId}
                    onClick={() => void validate()}
                >
                    {busy ? "검증 중…" : "검증 실행"}
                </button>
            </div>
            <ErrorText>{failure ?? reports.error}</ErrorText>
            {shown && (
                <div className="report" aria-live="polite">
                    <p>
                        <Badge tone={STATUS_TONES[shown.status]}>{shown.status}</Badge>{" "}
                        {shown.summary}
                    </p>
                    {props.highlight && props.notFound && (
                        <p className="empty">3D 화면에 {props.highlight} 프레임이 없습니다.</p>
                    )}
                    {GROUPS.map(({ status, severities }) => {
                        const issues = shown.issues.filter((i) => severities.includes(i.severity));
                        if (issues.length === 0) return null;
                        return (
                            <section key={status} aria-label={`${status} 이슈`}>
                                <h3>
                                    {status} {issues.length}건
                                </h3>
                                <ul className="list">
                                    {issues.map((issue, i) => (
                                        <IssueRow
                                            key={i}
                                            issue={issue}
                                            selected={
                                                issue.linkOrFrameId !== null &&
                                                issue.linkOrFrameId === props.highlight
                                            }
                                            onHighlight={props.onHighlight}
                                        />
                                    ))}
                                </ul>
                            </section>
                        );
                    })}
                </div>
            )}
            {(reports.data?.items.length ?? 0) > 0 && (
                <section aria-label="이전 검증">
                    <h3>이전 검증</h3>
                    <ul className="list">
                        {[...reports.data!.items].reverse().map((item) => (
                            <li key={item.id}>
                                <button
                                    type="button"
                                    className="row"
                                    aria-pressed={item.id === shown?.id}
                                    onClick={() => show(item)}
                                >
                                    <span>{formatDate(nsToMs(item.checkedAtUnixNs))}</span>
                                    <Badge tone={STATUS_TONES[item.status]}>{item.status}</Badge>
                                </button>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </>
    );
}

const SEVERITY_TONES: Record<UrdfTfIssue["severity"], Tone> = {
    CRITICAL: "critical",
    ERROR: "critical",
    WARNING: "warning",
    INFO: "info",
};

function IssueRow(props: {
    issue: UrdfTfIssue;
    selected: boolean;
    onHighlight: (frame: string | null) => void;
}) {
    const { severity, code, message, suggestion, linkOrFrameId, evidence } = props.issue;
    return (
        <li className="issue">
            <button
                type="button"
                className="row"
                disabled={linkOrFrameId === null}
                aria-pressed={props.selected}
                title={linkOrFrameId === null ? undefined : "3D 화면에서 보기"}
                onClick={() => props.onHighlight(props.selected ? null : linkOrFrameId)}
            >
                <Badge tone={SEVERITY_TONES[severity]}>{severity}</Badge>
                <span>
                    {linkOrFrameId && <b>{linkOrFrameId}</b>} {message}
                </span>
            </button>
            {suggestion && <p className="suggestion">제안: {suggestion}</p>}
            <details>
                <summary>{code} 근거</summary>
                <pre>{JSON.stringify(evidence, null, 2)}</pre>
            </details>
        </li>
    );
}
