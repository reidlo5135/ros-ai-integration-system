// Runs the addon against a real ROS publisher in another process. Needs npm run build:native.
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
    createSdk,
    type OdometrySample,
    type RaisSdk,
    RaisSdkError,
    type RaisSdkErrorCode,
} from "@rais/sdk";

// Runs that overlap, such as one per RMW, need different domains.
const domainId = Number(process.env.RAIS_TEST_DOMAIN_ID ?? 77);
const topic = "/rais_test/odom";
const spec = { topic, qos: { depth: 1000 } };
const publisherPath = join(
    import.meta.dirname,
    "../../../build/colcon/rais/runtime/odometry_publisher",
);

// Test nodes stay on this host.
process.env.ROS_AUTOMATIC_DISCOVERY_RANGE = "LOCALHOST";
// In a terminal the test runner turns colors on for child processes too, also when their output goes
// to a pipe. console.log(true) would then not print "true".
process.env.FORCE_COLOR = "0";

const sdks: RaisSdk[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
    await Promise.all(sdks.splice(0).map((sdk) => sdk.stop()));
    await Promise.all(children.splice(0).map(end));
});

/** Closing stdin ends a publisher. SIGKILL would leave Fast DDS files behind in /dev/shm. */
async function end(child: ChildProcess): Promise<void> {
    if (child.exitCode === null && child.signalCode === null) {
        if (child.stdin) {
            child.stdin.end();
        } else {
            child.kill("SIGKILL");
        }
        await once(child, "exit");
    }
}

function start(queueCapacity?: number): RaisSdk {
    const sdk = createSdk({ domainId, queueCapacity });
    sdks.push(sdk);
    return sdk;
}

/** Start it after the subscription: Fast DDS can need 3 s to discover it the other way round. */
function publish(periodUs: number, qos = "reliable", longFrameEvery = 0): void {
    const args = [topic, String(periodUs), qos, String(longFrameEvery)];
    const env = { ...process.env, ROS_DOMAIN_ID: String(domainId) };
    children.push(spawn(publisherPath, args, { env, stdio: ["pipe", "inherit", "inherit"] }));
}

async function until(condition: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!condition()) {
        assert.ok(Date.now() < deadline, `timed out: ${what}`);
        await sleep(2);
    }
}

function hasCode(code: RaisSdkErrorCode) {
    return (error: unknown) => {
        assert.ok(error instanceof RaisSdkError, String(error));
        assert.equal(error.code, code, error.message);
        return true;
    };
}

/** Runs a script that receives samples in a process of its own. */
function runChild(script: string, env: NodeJS.ProcessEnv = {}) {
    const prelude = `const { createSdk } = require("@rais/sdk");
        const sdk = createSdk({ domainId: ${domainId} });
        const subscribe = (onSample) => sdk.subscribeOdometry(${JSON.stringify(spec)}, onSample);`;
    const child = spawn(process.execPath, ["-e", prelude + script], {
        cwd: import.meta.dirname,
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 20_000,
    });
    children.push(child);
    const result = { child, stdout: "", stderr: "" };
    child.stdout.on("data", (data) => (result.stdout += data));
    child.stderr.on("data", (data) => (result.stderr += data));
    const closed = once(child, "close").then(([code, signal]) => ({ ...result, code, signal }));
    return Object.assign(result, { closed });
}

// T04: errors at the boundary

test("rejects invalid options and still starts afterwards", () => {
    for (const options of [
        undefined,
        {},
        { domainId: "77" },
        { domainId: 1.5 },
        { domainId: -1 },
        { domainId: 233 },
        { domainId: Number.NaN },
        { domainId, queueCapacity: 0 },
    ]) {
        assert.throws(() => createSdk(options as never), hasCode("INVALID_ARGUMENT"));
    }
    assert.equal(start().state, "RUNNING");
});

test("rejects invalid subscriptions and still subscribes afterwards", () => {
    const sdk = start();
    const ignore = () => {};
    for (const invalid of [
        undefined,
        {},
        { topic: 1, qos: {} },
        { topic },
        { topic: "", qos: {} },
        { topic: "not a topic", qos: {} },
        { topic, qos: { reliability: "sometimes" } },
        { topic, qos: { durability: 1 } },
        { topic, qos: { depth: 0 } },
        { topic, qos: {}, sourceClock: "wall" },
    ]) {
        const call = () => sdk.subscribeOdometry(invalid as never, ignore);
        assert.throws(call, hasCode("INVALID_ARGUMENT"));
    }
    assert.throws(
        () => sdk.subscribeOdometry(spec, undefined as never),
        hasCode("INVALID_ARGUMENT"),
    );
    assert.throws(() => sdk.unsubscribe(1), hasCode("NOT_FOUND"));

    assert.equal(sdk.subscribeOdometry(spec, ignore), 1);
    assert.throws(() => sdk.subscribeOdometry(spec, ignore), hasCode("INVALID_STATE"));
});

test("runs one SDK at a time", async () => {
    const first = start();
    assert.throws(() => start(), hasCode("INVALID_STATE"));
    await first.stop();
    assert.equal(start().state, "RUNNING");
});

test("rejects calls after stop but keeps the diagnostics", async () => {
    const sdk = start();
    const stopped = sdk.stop();
    assert.equal(sdk.state, "STOPPED");
    assert.throws(() => sdk.listTopics(), hasCode("INVALID_STATE"));
    await stopped;
    assert.throws(() => sdk.listTopics(), hasCode("INVALID_STATE"));
    assert.throws(() => sdk.subscribeOdometry(spec, () => {}), hasCode("INVALID_STATE"));
    assert.throws(() => sdk.unsubscribe(1), hasCode("INVALID_STATE"));
    assert.throws(() => sdk.onFailure(() => {}), hasCode("INVALID_STATE"));
    assert.equal(sdk.diagnostics().state, "STOPPED");
    assert.equal(sdk.diagnostics().lastError, null);
    await sdk.stop();
});

test("tells a missing ROS environment apart", () => {
    const script = `try { require("@rais/sdk").version(); } catch (error) { console.log(error.code); }`;
    const output = execFileSync(process.execPath, ["-e", script], {
        cwd: import.meta.dirname,
        env: { PATH: process.env.PATH },
        encoding: "utf8",
    });
    assert.equal(output, "NATIVE_LOAD_FAILED\n");
});

// T05: values

test("delivers the published values", async () => {
    const sdk = start();
    const samples: OdometrySample[] = [];
    const before = { unix: BigInt(Date.now()) * 1_000_000n, mono: process.hrtime.bigint() };
    const id = sdk.subscribeOdometry({ ...spec, sourceClock: "ros" }, (sample) => {
        assert.ok(sample.receivedMonoNs <= process.hrtime.bigint());
        samples.push(sample);
    });
    publish(1000);
    await until(() => samples.length >= 100, "100 samples");

    assert.deepEqual(
        sdk.listTopics().find(({ name }) => name === topic),
        { name: topic, types: ["nav_msgs/msg/Odometry"] },
    );
    // Messages published before the match never arrived, so the first n can be above 1.
    const offset = samples[0]!.position.x - 1;
    samples.forEach((sample, index) => {
        const n = offset + index + 1;
        const { receivedUnixNs, receivedMonoNs, ...values } = sample;
        assert.deepEqual(values, {
            subscriptionId: id,
            sequence: index + 1,
            sourceTime: { sec: n, nanosec: n },
            sourceClock: "ros",
            frameId: "odom",
            childFrameId: "base_link",
            position: { x: n, y: Number.NaN, z: Number.POSITIVE_INFINITY },
            orientation: { x: 0, y: 0, z: 0, w: 1 },
            linearVelocity: { x: -n, y: 0, z: 0 },
            angularVelocity: { x: 0, y: 0, z: Number.NEGATIVE_INFINITY },
        });
        assert.ok(receivedMonoNs > before.mono);
        // Date.now() cuts off the part below 1 ms.
        assert.ok(receivedUnixNs >= before.unix);
        assert.ok(receivedUnixNs - before.unix < 60_000_000_000n);
    });
});

test("counts messages with a long frame name as rejected", async () => {
    const sdk = start();
    const samples: OdometrySample[] = [];
    sdk.subscribeOdometry(spec, (sample) => samples.push(sample));
    publish(1000, "reliable", 10);
    await until(() => samples.length >= 100, "100 samples");
    await sdk.stop();

    const { received, rejected, dropped } = sdk.diagnostics();
    assert.ok(rejected >= 10);
    assert.equal(dropped, 0);
    assert.equal(samples.length + rejected, received);
    assert.ok(samples.every(({ position }) => position.x % 10 !== 0));
});

test("tells incompatible QoS from a missing publisher", async () => {
    const sdk = start();
    sdk.subscribeOdometry(spec, () => assert.fail("received a sample"));
    await sleep(100);
    assert.equal(sdk.diagnostics().incompatibleQos, 0);
    publish(1000, "best_effort");
    await until(() => sdk.diagnostics().incompatibleQos > 0, "incompatible QoS");
    assert.equal(sdk.diagnostics().matchedPublishers, 0);
});

// T06: threads, overload and the end of the process

test("a blocked JS thread loses samples only where the counters say so", async () => {
    const sdk = start(10);
    const sequences: number[] = [];
    sdk.subscribeOdometry(spec, ({ sequence }) => sequences.push(sequence));
    publish(500);
    await until(() => sequences.length > 0, "the first sample");
    for (let n = 0; n < 5; ++n) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        await sleep(20);
    }
    await sdk.stop();

    const { received, dropped, rejected, queueHighWaterMark, queueSize } = sdk.diagnostics();
    assert.ok(dropped > 0);
    assert.equal(rejected, 0);
    assert.equal(queueHighWaterMark, 10);
    assert.equal(queueSize, 0);
    assert.equal(sequences.length + dropped, received);
    assert.ok(
        sequences.every((sequence, index) => index === 0 || sequence > sequences[index - 1]!),
    );
});

test("stop delivers what is queued and then stays silent", async () => {
    for (let n = 0; n < 15; ++n) {
        const sdk = start();
        let calls = 0;
        sdk.subscribeOdometry(spec, () => ++calls);
        publish(100);
        await until(() => calls > 0, "the first sample");
        await sdk.stop();
        const { received, dropped } = sdk.diagnostics();
        assert.equal(calls + dropped, received);
        await sleep(5);
        assert.equal(calls + dropped, received, "a callback ran after stop");
        await end(children.pop()!);
    }
});

test("stop works inside onSample, repeatedly", async () => {
    const sdk = start();
    const stops: Promise<void>[] = [];
    let resolved = false;
    sdk.subscribeOdometry(spec, () => {
        assert.equal(resolved, false, "a callback ran after stop");
        stops.push(sdk.stop(), sdk.stop());
    });
    publish(100);
    await until(() => stops.length > 0, "the first sample");
    await stops[0];
    resolved = true;
    await Promise.all(stops);
    await sleep(20);
});

test("unsubscribe inside onSample silences it, and a new callback gets its own samples", async () => {
    const sdk = start();
    let second = 0;
    let calls = 0;
    const seen: OdometrySample[] = [];
    const first = sdk.subscribeOdometry(spec, () => {
        ++calls;
        sdk.unsubscribe(first);
        second = sdk.subscribeOdometry(spec, (sample) => seen.push(sample));
    });
    publish(100);
    await until(() => seen.length >= 10, "samples of the second subscription");
    assert.equal(calls, 1);
    assert.notEqual(second, first);
    assert.ok(seen.every((sample) => sample.subscriptionId === second));
    assert.equal(seen[0]!.sequence, 1);
});

test("starts and stops 100 times without leaving threads", async () => {
    const threads = () => readdirSync("/proc/self/task").length;
    await start().stop(); // creates threads that ROS keeps
    const before = threads();
    for (let n = 0; n < 100; ++n) {
        await createSdk({ domainId }).stop();
    }
    await until(() => threads() <= before, `threads: ${before} before, ${threads()} now`);
});

test("an exception in onSample reaches uncaughtException and delivery goes on", async () => {
    const run = runChild(`let calls = 0, caught = 0;
        process.on("uncaughtException", (error) => { if (error.message === "user bug") ++caught; });
        subscribe(() => {
            if (++calls === 50) sdk.stop().then(() => console.log(calls >= 50 && calls === caught));
            throw new Error("user bug");
        });`);
    publish(1000);
    const { code, signal, stdout, stderr } = await run.closed;
    assert.deepEqual({ code, signal, stdout }, { code: 0, signal: null, stdout: "true\n" }, stderr);
});

// None of these may end in a crash. DDS libraries fail easily when the process ends around them.
for (const [name, script, expected] of [
    ["the event loop ends after stop", `subscribe(() => sdk.stop());`, 0],
    ["process.exit without stop", `subscribe(() => process.exit(3));`, 3],
    ["process.exit during stop", `subscribe(() => { sdk.stop(); process.exit(3); });`, 3],
    ["an uncaught exception", `subscribe(() => { throw new Error("user bug"); });`, 1],
] as const) {
    test(`exits cleanly: ${name}`, async () => {
        for (let n = 0; n < 5; ++n) {
            const run = runChild(script);
            publish(200);
            const { code, signal, stderr } = await run.closed;
            assert.deepEqual({ code, signal }, { code: expected, signal: null }, stderr);
            await end(children.pop()!);
        }
    });
}

for (const name of ["SIGTERM", "SIGINT"] as const) {
    test(`stops on ${name}`, async () => {
        const run = runChild(`process.once("${name}", async () => {
                await sdk.stop();
                console.log("stopped", sdk.state);
            });
            let calls = 0;
            subscribe(() => { if (++calls === 1) console.log("receiving"); });`);
        publish(200);
        await until(() => run.stdout.includes("receiving"), "the first sample");
        run.child.kill(name);
        const { code, signal, stdout, stderr } = await run.closed;
        const expected = { code: 0, signal: null, stdout: "receiving\nstopped STOPPED\n" };
        assert.deepEqual({ code, signal, stdout }, expected, stderr);
    });
}

test("reports an unexpected end of the runtime once", async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "rais-"));
    t.after(() => rmSync(directory, { recursive: true }));
    const library = join(directory, "fail_rcl_wait.so");
    execFileSync("cc", [
        "-shared",
        "-fPIC",
        "-o",
        library,
        join(import.meta.dirname, "fail_rcl_wait.c"),
        "-ldl",
    ]);
    // A sanitizer run already preloads its own library, which has to stay first.
    const preload = [process.env.LD_PRELOAD, library].filter(Boolean).join(":");
    const run = runChild(
        `let early = 0;
        sdk.onFailure((error) => {
            ++early;
            const { state, lastError } = sdk.diagnostics();
            console.log(error.name, error.code, state, lastError === error.message);
            try { sdk.listTopics(); } catch (e) { console.log(e.code); }
            // A listener that comes late is told as well.
            sdk.onFailure(async () => {
                await sdk.stop();
                console.log(early, sdk.state, sdk.diagnostics().lastError === lastError);
            });
        });
        let calls = 0;
        subscribe(() => {
            if (++calls === 1) require("fs").writeFileSync(process.env.RAIS_TEST_FAIL_FILE, "");
        });`,
        { LD_PRELOAD: preload, RAIS_TEST_FAIL_FILE: join(directory, "fail") },
    );
    publish(1000);
    const { code, signal, stdout, stderr } = await run.closed;
    assert.deepEqual({ code, signal }, { code: 0, signal: null }, stderr);
    assert.equal(
        stdout,
        "RaisSdkError INTERNAL_ERROR FAILED true\nINVALID_STATE\n1 STOPPED true\n",
        stderr,
    );
});
