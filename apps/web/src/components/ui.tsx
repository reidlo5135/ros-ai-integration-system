import type { ReactNode } from "react";

export type Tone = "good" | "info" | "warning" | "critical" | "muted";

const ICONS: Record<Tone, string> = {
    good: "●",
    info: "●",
    warning: "▲",
    critical: "✖",
    muted: "○",
};

/** A state is never shown by its color alone. */
export function Badge({
    tone,
    children,
    title,
}: {
    tone: Tone;
    children: ReactNode;
    title?: string;
}) {
    return (
        <span className={`badge badge-${tone}`} title={title}>
            <span aria-hidden="true">{ICONS[tone]}</span> {children}
        </span>
    );
}

export function Panel(props: {
    title: string;
    actions?: ReactNode;
    children: ReactNode;
    className?: string;
}) {
    return (
        <section className={`panel ${props.className ?? ""}`} aria-label={props.title}>
            <header className="panel-header">
                <h2>{props.title}</h2>
                {props.actions}
            </header>
            {props.children}
        </section>
    );
}

export function ErrorText({ children }: { children: string | null | undefined }) {
    return children ? (
        <p className="error" role="alert">
            ✖ {children}
        </p>
    ) : null;
}

export function Empty({ children }: { children: ReactNode }) {
    return <p className="empty">{children}</p>;
}
