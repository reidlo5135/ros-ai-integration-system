import { useEffect, useRef, useState } from "react";

/** Calls work every intervalMs while the page is visible. */
export function useTicker(work: () => void, intervalMs: number): void {
    const latest = useRef(work);
    useEffect(() => {
        latest.current = work;
    });
    useEffect(() => {
        const timer = setInterval(() => {
            if (!document.hidden) latest.current();
        }, intervalMs);
        return () => clearInterval(timer);
    }, [intervalMs]);
}

/** Renders again when the version changed, but at most every intervalMs. */
export function useVersion(read: () => number, intervalMs: number): number {
    const [version, setVersion] = useState(read);
    useTicker(() => setVersion(read()), intervalMs);
    return version;
}
