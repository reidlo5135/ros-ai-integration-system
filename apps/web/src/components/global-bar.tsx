import type { Session, StudioRestResponse } from "@rais/contracts";
import { formatDate, nsToMs } from "../data/time.ts";
import type { LiveFeed, LiveStatus } from "../feeds/live-feed.ts";
import { useObservable } from "../feeds/observable.ts";
import type { ReplayFeed } from "../feeds/replay-feed.ts";
import { Badge, type Tone } from "./ui.tsx";

type Robots = StudioRestResponse<"listRobots">["items"];
export type Mode = "live" | "replay";

const LIVE_BADGES: Record<LiveStatus, [Tone, string]> = {
    idle: ["muted", "Live 대기"],
    waiting: ["info", "첫 샘플 대기"],
    connecting: ["info", "Live 연결 중"],
    live: ["good", "Live 수신"],
    reconnecting: ["warning", "Live 재연결 중"],
    ended: ["muted", "Live 종료"],
};

const REPLAY_BADGES: Record<ReplayFeed["status"], [Tone, string]> = {
    idle: ["muted", "Replay 없음"],
    opening: ["info", "Replay 여는 중"],
    ready: ["good", "Replay 연결"],
    failed: ["critical", "Replay 오류"],
};

const SESSION_TONES: Record<Session["state"], Tone> = {
    STARTING: "info",
    RUNNING: "good",
    STOPPING: "info",
    STOPPED: "muted",
    FAILED: "critical",
};

export function GlobalBar(props: {
    robots: Robots;
    robotId: string | null;
    onRobot: (id: string) => void;
    sessions: Session[];
    session: Session | null;
    onSession: (id: string) => void;
    mode: Mode;
    onMode: (mode: Mode) => void;
    live: LiveFeed;
    replay: ReplayFeed;
    serverError: string | null;
}) {
    const { session, mode } = props;
    const live = useObservable(props.live);
    const replay = useObservable(props.replay);
    const [tone, label] = mode === "live" ? LIVE_BADGES[live.status] : REPLAY_BADGES[replay.status];
    const loss = session?.loss;
    const lost = loss ? loss.nativeDropped + loss.nativeRejected + loss.writerDropped : 0;
    return (
        <header className="global-bar">
            <h1>RAIS Studio</h1>
            <label>
                로봇
                <select
                    value={props.robotId ?? ""}
                    onChange={(event) => props.onRobot(event.target.value)}
                >
                    {props.robots.length === 0 && <option value="">없음</option>}
                    {props.robots.map(({ id, displayName }) => (
                        <option key={id} value={id}>
                            {displayName}
                        </option>
                    ))}
                </select>
            </label>
            <label>
                세션
                <select
                    value={session?.id ?? ""}
                    onChange={(event) => props.onSession(event.target.value)}
                >
                    {props.sessions.length === 0 && <option value="">없음</option>}
                    {props.sessions.map(({ id, startedAtUnixNs, state }) => (
                        <option key={id} value={id}>
                            {formatDate(nsToMs(startedAtUnixNs))} · {state}
                        </option>
                    ))}
                </select>
            </label>
            <div className="segmented" role="group" aria-label="모드">
                {(["live", "replay"] as const).map((value) => (
                    <button
                        key={value}
                        type="button"
                        aria-pressed={mode === value}
                        onClick={() => props.onMode(value)}
                    >
                        {value === "live" ? "Live" : "Replay"}
                    </button>
                ))}
            </div>
            <div className="badges" role="status">
                {props.serverError ? (
                    <Badge tone="critical" title={props.serverError}>
                        서버 연결 안 됨
                    </Badge>
                ) : (
                    <Badge tone="good">서버 연결</Badge>
                )}
                <Badge
                    tone={tone}
                    title={(mode === "live" ? live.lastError : replay.lastError) ?? undefined}
                >
                    {label}
                </Badge>
                {session && (
                    <Badge
                        tone={SESSION_TONES[session.state]}
                        title={session.lastError ?? undefined}
                    >
                        세션 {session.state}
                    </Badge>
                )}
                {loss && (
                    <Badge
                        tone={lost > 0 ? "warning" : "good"}
                        title={`Native 유실 ${loss.nativeDropped}, 거부 ${loss.nativeRejected}, 저장 유실 ${loss.writerDropped}`}
                    >
                        유실 {lost}
                    </Badge>
                )}
                {live.dropped > 0 && (
                    <Badge tone="warning" title="이 화면이 느려서 서버가 건너뛴 샘플">
                        화면 유실 {live.dropped}
                    </Badge>
                )}
            </div>
        </header>
    );
}
