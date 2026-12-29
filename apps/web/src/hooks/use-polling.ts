import { useCallback, useEffect, useRef, useState } from "react";
import { messageOf } from "../api/client.ts";

export interface Polled<T> {
    data: T | undefined;
    error: string | null;
    refresh: () => void;
}

/**
 * Reads now, after refresh(), and every intervalMs after the last answer. A new key throws away the
 * data of the old one. With a null key nothing is read.
 */
export function usePolling<T>(
    key: string | null,
    read: (signal: AbortSignal) => Promise<T>,
    intervalMs: number,
): Polled<T> {
    const [state, setState] = useState<{ key: string | null; data?: T; error: string | null }>({
        key,
        error: null,
    });
    const [revision, setRevision] = useState(0);
    const latest = useRef(read);
    useEffect(() => {
        latest.current = read;
    });
    useEffect(() => {
        if (key === null) return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const run = async () => {
            try {
                // A hidden page has nobody to show it to.
                if (!document.hidden) {
                    const data = await latest.current(controller.signal);
                    if (!controller.signal.aborted) setState({ key, data, error: null });
                }
            } catch (error) {
                if (controller.signal.aborted) return;
                setState((old) => ({
                    key,
                    ...(old.key === key && { data: old.data }),
                    error: messageOf(error),
                }));
            }
            if (!controller.signal.aborted) timer = setTimeout(() => void run(), intervalMs);
        };
        void run();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [key, intervalMs, revision]);
    const refresh = useCallback(() => setRevision((value) => value + 1), []);
    const isCurrent = state.key === key && key !== null;
    return {
        data: isCurrent ? state.data : undefined,
        error: isCurrent ? state.error : null,
        refresh,
    };
}
