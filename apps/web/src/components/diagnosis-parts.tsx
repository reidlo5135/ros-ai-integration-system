import type { ParameterPatch, SlamDefect } from "@rais/contracts";
import type { Tone } from "./ui.tsx";

export const SEVERITY_TONES: Record<SlamDefect["severity"], Tone> = {
    CRITICAL: "critical",
    ERROR: "critical",
    WARNING: "warning",
    INFO: "info",
};
const BASIS: Record<ParameterPatch["basis"], string> = {
    SNAPSHOT: "로봇에서 읽은 값",
    UPSTREAM_DEFAULT: "패키지 기본값, 로봇의 값은 확인하지 못함",
};

/** Recommendations only: there is no way to send them to a robot. */
export function ParameterPatches({ patches }: { patches: ParameterPatch[] }) {
    if (patches.length === 0) return null;
    return (
        <section aria-label="파라미터 추천">
            <h3>파라미터 추천 {patches.length}건</h3>
            <p className="empty">추천일 뿐이며 로봇에 적용하지 않습니다.</p>
            {patches.map(({ node, parameter, unit, reason, basis, ...values }) => (
                <article key={`${node} ${parameter}`} className="patch">
                    <b>
                        {node} · {parameter}
                    </b>
                    <pre>
                        <del>
                            {`- ${format(values.currentValue)}`}
                            <small> {BASIS[basis]}</small>
                        </del>
                        <ins>{`+ ${format(values.recommendedValue)}${unit ? ` ${unit}` : ""}`}</ins>
                    </pre>
                    <p>{reason}</p>
                </article>
            ))}
        </section>
    );
}

const format = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

export function Missing({ entries }: { entries: string[] }) {
    if (entries.length === 0) return null;
    return (
        <section aria-label="확인하지 못한 자료">
            <h3>▲ 확인하지 못한 자료</h3>
            <ul className="notes">
                {entries.map((entry) => (
                    <li key={entry}>{entry}</li>
                ))}
            </ul>
        </section>
    );
}
