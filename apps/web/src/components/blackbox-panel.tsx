import type { AbortBlackboxBundle } from "@rais/contracts";
import { useState } from "react";
import { formatDate, nsToMs } from "../data/time.ts";
import { Badge, Empty, ErrorText, type Tone } from "./ui.tsx";

const STATES: Record<AbortBlackboxBundle["state"], [Tone, string]> = {
    CAPTURING: ["info", "수집 중"],
    READY: ["good", "완료"],
    PARTIAL: ["warning", "일부 누락"],
    FAILED: ["critical", "실패"],
};
const COMPLETENESS: Record<AbortBlackboxBundle["sources"][number]["completeness"], [Tone, string]> =
    {
        COMPLETE: ["good", "완전"],
        PARTIAL: ["warning", "일부"],
        MISSING: ["critical", "없음"],
    };

export function BlackboxPanel(props: {
    bundles: AbortBlackboxBundle[] | undefined;
    error: string | null;
    onReplay: (bundle: AbortBlackboxBundle) => void;
}) {
    const [openId, setOpenId] = useState<string | null>(null);
    const bundles = [...(props.bundles ?? [])].reverse();
    return (
        <>
            <ErrorText>{props.error}</ErrorText>
            {props.bundles && bundles.length === 0 && (
                <Empty>이 세션에는 Nav2 Abort 기록이 없습니다.</Empty>
            )}
            <ul className="list">
                {bundles.map((bundle) => {
                    const [tone, label] = STATES[bundle.state];
                    const isOpen = openId === bundle.id;
                    return (
                        <li key={bundle.id}>
                            <button
                                type="button"
                                className="row"
                                aria-expanded={isOpen}
                                onClick={() => setOpenId(isOpen ? null : bundle.id)}
                            >
                                <span>{formatDate(nsToMs(bundle.trigger.receivedUnixNs))}</span>
                                <Badge tone={tone}>{label}</Badge>
                            </button>
                            {isOpen && (
                                <BlackboxDetail
                                    bundle={bundle}
                                    onReplay={() => props.onReplay(bundle)}
                                />
                            )}
                        </li>
                    );
                })}
            </ul>
        </>
    );
}

function BlackboxDetail({
    bundle,
    onReplay,
}: {
    bundle: AbortBlackboxBundle;
    onReplay: () => void;
}) {
    const { requestedRange, trigger } = bundle;
    const seconds = (from: string, to: string) => ((nsToMs(to) - nsToMs(from)) / 1_000).toFixed(1);
    return (
        <div className="detail">
            <p>
                Abort 전 {seconds(requestedRange.from, trigger.receivedUnixNs)}초 · 후{" "}
                {seconds(trigger.receivedUnixNs, requestedRange.to)}초
            </p>
            <button type="button" disabled={bundle.recordingIds.length === 0} onClick={onReplay}>
                Replay에서 보기
            </button>
            <table>
                <thead>
                    <tr>
                        <th scope="col">자료</th>
                        <th scope="col">샘플</th>
                        <th scope="col">상태</th>
                    </tr>
                </thead>
                <tbody>
                    {bundle.sources.map(({ kind, sampleCount, completeness }) => (
                        <tr key={kind}>
                            <th scope="row">{kind}</th>
                            <td>{sampleCount}</td>
                            <td>
                                <Badge tone={COMPLETENESS[completeness][0]}>
                                    {COMPLETENESS[completeness][1]}
                                </Badge>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {bundle.issues.length > 0 && (
                <ul className="notes">
                    {bundle.issues.map((issue, i) => (
                        <li key={i}>{issue}</li>
                    ))}
                </ul>
            )}
            {bundle.parameterSnapshots.map(({ nodeName, values }) => (
                <details key={nodeName}>
                    <summary>
                        {nodeName} 파라미터 {Object.keys(values).length}개
                    </summary>
                    <table>
                        <tbody>
                            {Object.entries(values).map(([name, value]) => (
                                <tr key={name}>
                                    <th scope="row">{name}</th>
                                    <td>{JSON.stringify(value)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </details>
            ))}
        </div>
    );
}
