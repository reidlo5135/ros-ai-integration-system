import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { STUDIO_REST_ROUTES } from "@rais/contracts";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));

export async function until(description, check, timeoutMs = 20_000) {
    const deadline = performance.now() + timeoutMs;
    do {
        const value = await check();
        if (value) return value;
        await sleep(40);
    } while (performance.now() < deadline);
    assert.fail(`Timed out waiting for ${description}`);
}

export function rig(t) {
    const directory = mkdtempSync(join(tmpdir(), "rais-v03-integration-"));
    const children = [];
    t.after(async () => {
        try {
            for (const process of children.reverse()) await process.close();
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });
    return {
        directory,
        launch(command, args, options = {}) {
            const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], ...options });
            let stdout = "";
            let stderr = "";
            child.stdout.on("data", (data) => {
                stdout = (stdout + data).slice(-40_000);
            });
            child.stderr.on("data", (data) => {
                stderr = (stderr + data).slice(-40_000);
            });
            child.on("error", (error) => {
                stderr += String(error);
            });
            child.stdin.on("error", (error) => {
                stderr += String(error);
            });
            let result;
            child.on("close", (code, signal) => {
                result = { code, signal };
            });
            const process = {
                child,
                stdout: () => stdout,
                output: () => stdout + stderr,
                async ready(match, description) {
                    return until(description, () => {
                        assert.equal(result, undefined, stdout + stderr);
                        return match(stdout);
                    });
                },
                async eof() {
                    child.stdin.end();
                    const ended = await until("fixture to exit", () => result);
                    assert.deepEqual(ended, { code: 0, signal: null }, stdout + stderr);
                },
                async close() {
                    if (result) return;
                    child.kill("SIGTERM");
                    try {
                        await until("service to terminate", () => result, 6000);
                    } catch {
                        child.kill("SIGKILL");
                        await until("service to exit after SIGKILL", () => result, 4000);
                    }
                },
            };
            children.push(process);
            return process;
        },
    };
}

export async function startAi(testRig, staging) {
    const python = process.env.RAIS_TEST_AI_PYTHON ?? "python3";
    const ai = testRig.launch(python, ["-m", "rais_ai", "--port", "0", "--staging-root", staging], {
        cwd: join(ROOT, "services/ai"),
        env: { ...process.env, PYTHONUNBUFFERED: "1" },
    });
    return ai.ready(
        (output) => /Listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1],
        "AI HTTP listener",
    );
}

export async function request(url, route, { params = {}, query, body, headers = {} } = {}) {
    const descriptor = STUDIO_REST_ROUTES[route];
    const path = descriptor.path.replace(/\{(\w+)\}/g, (_, key) => encodeURIComponent(params[key]));
    const target = new URL(`/api/v1${path}`, url);
    for (const [key, value] of Object.entries(query ?? {}))
        target.searchParams.set(key, String(value));
    const multipart = body instanceof FormData;
    const response = await fetch(target, {
        method: descriptor.method,
        headers: { ...(multipart ? {} : { "content-type": "application/json" }), ...headers },
        body: multipart || body === undefined ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
    });
    if (response.status !== descriptor.status)
        assert.fail(`${route}: ${response.status} ${await response.text()}`);
    if (descriptor.status === 204) return descriptor.response.parse(undefined);
    if (descriptor.responseEncoding === "binary") {
        descriptor.response.parse(
            Object.fromEntries(
                ["content-type", "content-length"].map((key) => [key, response.headers.get(key)]),
            ),
        );
        return new Uint8Array(await response.arrayBuffer());
    }
    return descriptor.response.parse(await response.json());
}
