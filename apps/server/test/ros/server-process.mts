import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerConfigInput } from "../../dist/config.js";
import { Client, until } from "../support.mts";

const MAIN = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

export const domainId = Number(process.env.RAIS_TEST_DOMAIN_ID ?? 77);
/** For every process of a test. The SDK and the recorder of the server read it as well. */
export const env = {
    ...process.env,
    ROS_DOMAIN_ID: String(domainId),
    ROS_AUTOMATIC_DISCOVERY_RANGE: "LOCALHOST",
    FORCE_COLOR: "0",
    NO_COLOR: "1",
};

export interface ServerProcess {
    child: ChildProcess;
    exit: Promise<{ code: number | null; signal: string | null }>;
    url: string;
    client: Client;
    output(): string;
}

export async function startProcess(
    dataDir: string,
    input: ServerConfigInput,
): Promise<ServerProcess> {
    const file = join(dataDir, "config.json");
    writeFileSync(file, JSON.stringify({ port: 0, dataDir, ...input }));
    const child = spawn(process.execPath, [MAIN], {
        env: { ...env, RAIS_CONFIG: file },
        stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
        child.once("exit", (code, signal) => resolve({ code, signal })),
    );
    const listening = () => /Listening on (\S+)/.exec(output)?.[1];
    await until("the server", () => {
        assert.equal(child.exitCode, null, output);
        return listening();
    });
    const url = listening()!;
    return { child, exit, url, client: new Client(url), output: () => output };
}
