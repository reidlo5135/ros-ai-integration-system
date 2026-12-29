import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { AI_HTTP_ROUTES } from "@rais/contracts";
import { startAi } from "../v0.3/support.mjs";

export { ROOT, request, rig, until } from "../v0.3/support.mjs";
export const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
export const PYTHON = process.env.RAIS_TEST_AI_PYTHON ?? "python3";

// Every process here uses one core, so NumPy must not start a thread per core in each of them.
process.env.OMP_NUM_THREADS ??= "1";
process.env.OPENBLAS_NUM_THREADS ??= "1";

/** Sends a request that keeps the contract to a real engine, and expects the same of the response. */
export async function callAi(url, route, body) {
    const { method, path, request, response } = AI_HTTP_ROUTES[route];
    request.parse({ body });
    const result = await fetch(url + path, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
    });
    const value = await result.json();
    assert.equal(result.status, 200, JSON.stringify(value));
    return response.parse(value);
}

export async function startEngines(resources, count = Math.min(6, availableParallelism())) {
    const staging = join(resources.directory, "staging");
    mkdirSync(staging);
    return Promise.all(Array.from({ length: count }, () => startAi(resources, staging)));
}

/** Lets the engines judge every case that a generator prints. Returns what score() makes of them. */
export async function evaluate(resources, engines, script, count, route, score) {
    const generator = resources.launch(PYTHON, [join(FIXTURES, script), String(count)]);
    const lines = createInterface({ input: generator.child.stdout })[Symbol.asyncIterator]();
    const results = [];
    await Promise.all(
        engines.map(async (url) => {
            for (let next = await lines.next(); !next.done; next = await lines.next()) {
                const { request, ...known } = JSON.parse(next.value);
                results.push(score(known, await callAi(url, route, request), request));
            }
        }),
    );
    await generator.eof();
    assert.ok(results.length > 0, generator.output());
    return results;
}

/** Shown with the test, and written to RAIS_TEST_REPORT_DIR for whoever wants to compare runs. */
export function publish(t, name, metrics) {
    t.diagnostic(`${name} ${JSON.stringify(metrics)}`);
    const directory = process.env.RAIS_TEST_REPORT_DIR;
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${name}.json`), JSON.stringify(metrics, null, 4) + "\n");
}

/** A share with its 95 % interval (Wilson), because all of these samples are small. */
export function share(items, matches) {
    const [k, n] = [items.filter(matches).length, items.length];
    assert.ok(n > 0, "Nothing to count");
    const [p, z] = [k / n, 1.96];
    const middle = p + (z * z) / (2 * n);
    const reach = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
    const bound = (value) => Number((value / (1 + (z * z) / n)).toFixed(3));
    return {
        k,
        n,
        rate: Number(p.toFixed(3)),
        ci95: [bound(middle - reach), bound(middle + reach)],
    };
}

export function countBy(items, key) {
    const counts = {};
    for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
    // Answers arrive in any order. Sorted, two runs can be compared as text.
    return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
}
