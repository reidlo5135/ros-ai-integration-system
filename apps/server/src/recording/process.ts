import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

/** Null if the process is gone or is a zombie. */
async function commandLine(pid: number): Promise<string | null> {
    try {
        return (await readFile(`/proc/${pid}/cmdline`, "utf8")) || null;
    } catch {
        return null;
    }
}

/**
 * Ends a process that an earlier server left behind. The PID may belong to something else by now,
 * so the command line has to contain the marker. Returns whether there was such a process.
 */
export async function stopOrphan(pid: number, marker: string, timeoutMs: number): Promise<boolean> {
    const isOurs = async () => (await commandLine(pid))?.includes(marker) ?? false;
    if (!(await isOurs())) return false;
    for (const [signal, wait] of [
        ["SIGINT", timeoutMs],
        ["SIGTERM", 2_000],
        ["SIGKILL", 2_000],
    ] as const) {
        try {
            process.kill(pid, signal);
        } catch {
            return true; // it ended in the meantime
        }
        const deadline = performance.now() + wait;
        while (performance.now() < deadline) {
            if (!(await isOurs())) return true;
            await sleep(50);
        }
    }
    throw new Error(`Process ${pid} does not end`);
}
