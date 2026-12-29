import type { FeatureManifest, Session, StudioRestResponse } from "@rais/contracts";
import { useState } from "react";
import { api, messageOf } from "../api/client.ts";
import type { MetricInfo } from "../data/odometry.ts";
import type { TelemetryStore } from "../data/telemetry-store.ts";
import { formatClock, formatValue, nsToMs } from "../data/time.ts";
import { useVersion } from "../hooks/use-ticker.ts";
import { Badge, ErrorText, Panel, type Tone } from "./ui.tsx";

type Robot = StudioRestResponse<"getRobot">;
type AlarmRule = FeatureManifest["alarmRules"][number];

const CONNECTION: Record<Robot["connectionState"], [Tone, string]> = {
    ONLINE: ["good", "수신 중"],
    OFFLINE: ["critical", "수신 끊김"],
    UNKNOWN: ["muted", "알 수 없음"],
};
const SEVERITY_TONES: Record<AlarmRule["severity"], Tone> = {
    INFO: "info",
    WARNING: "warning",
    ERROR: "critical",
    CRITICAL: "critical",
};

export function RobotPanel(props: {
    robot: Robot | undefined;
    session: Session | null;
    /** Often the same session, but not while an older one is looked at. */
    runningId: string | null;
    feature: FeatureManifest | null;
    error: string | null;
    onStarted: (session: Session) => void;
    onStopped: () => void;
}) {
    const { robot, session, runningId, feature } = props;
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const act = async (work: () => Promise<void>) => {
        setBusy(true);
        setFailure(null);
        try {
            await work();
        } catch (error) {
            setFailure(messageOf(error));
        } finally {
            setBusy(false);
        }
    };
    const start = () =>
        act(async () =>
            props.onStarted(
                await api("createSession", {
                    headers: { "idempotency-key": crypto.randomUUID() },
                    body: { robotId: robot!.id },
                }),
            ),
        );
    const stop = () =>
        act(async () => {
            await api("stopSession", { params: { sessionId: runningId! } });
            props.onStopped();
        });
    return (
        <Panel
            title="로봇 상태"
            actions={
                robot && (
                    // It starts or ends the recording of data. The robot gets no command.
                    <button type="button" disabled={busy} onClick={runningId ? stop : start}>
                        {runningId ? "관측 중지" : "관측 시작"}
                    </button>
                )
            }
        >
            <ErrorText>{failure ?? props.error}</ErrorText>
            {robot && (
                <dl className="facts">
                    <dt>연결</dt>
                    <dd>
                        <Badge tone={CONNECTION[robot.connectionState][0]}>
                            {CONNECTION[robot.connectionState][1]}
                        </Badge>
                    </dd>
                    <dt>마지막 샘플</dt>
                    <dd>
                        {robot.observedAtUnixNs ? formatClock(nsToMs(robot.observedAtUnixNs)) : "—"}
                    </dd>
                    <dt>Feature</dt>
                    <dd>
                        {feature ? `${feature.name} (${feature.kinematicsProfile.kind})` : "없음"}
                    </dd>
                    {session && (
                        <>
                            <dt>Native 유실 · 거부</dt>
                            <dd>
                                {session.loss.nativeDropped} · {session.loss.nativeRejected}
                            </dd>
                            <dt>저장 유실</dt>
                            <dd>{session.loss.writerDropped}</dd>
                        </>
                    )}
                    {(robot.lastError ?? session?.lastError) && (
                        <>
                            <dt>마지막 오류</dt>
                            <dd className="error">✖ {robot.lastError ?? session?.lastError}</dd>
                        </>
                    )}
                </dl>
            )}
        </Panel>
    );
}

const OPERATORS: Record<AlarmRule["operator"], [string, (a: number, b: number) => boolean]> = {
    lt: ["<", (a, b) => a < b],
    lte: ["≤", (a, b) => a <= b],
    eq: ["=", (a, b) => a === b],
    gte: ["≥", (a, b) => a >= b],
    gt: [">", (a, b) => a > b],
};

/** The latest values, and the alarm rules of the feature applied to them. */
export function ValueTiles(props: {
    title: string;
    metrics: MetricInfo[];
    store: TelemetryStore;
    alarmRules?: AlarmRule[];
}) {
    useVersion(() => props.store.version, 200);
    return (
        <div className="tiles" role="group" aria-label={props.title}>
            {props.metrics.map(({ metric, label, unit }) => {
                const value = props.store.latest(metric);
                const alarms = (props.alarmRules ?? []).filter(
                    ({ metricAdapterId, operator, threshold }) =>
                        metricAdapterId === metric &&
                        typeof value === "number" &&
                        OPERATORS[operator][1](value, threshold),
                );
                return (
                    <div className="tile" key={metric}>
                        <span className="tile-label">{label}</span>
                        <span className="tile-value">
                            {formatValue(value)} <small>{unit}</small>
                        </span>
                        {value === null && <Badge tone="warning">유효하지 않은 값</Badge>}
                        {alarms.map(({ id, severity, operator, threshold }) => (
                            <Badge key={id} tone={SEVERITY_TONES[severity]} title={id}>
                                {severity} {OPERATORS[operator][0]} {threshold}
                            </Badge>
                        ))}
                    </div>
                );
            })}
        </div>
    );
}
