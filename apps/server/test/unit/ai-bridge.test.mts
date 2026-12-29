import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { STUDIO_REST_ROUTES, type StepToGltfJob } from "@rais/contracts";
import type { ServerConfigInput } from "../../dist/config.js";
import { aiError, FakeAi } from "../fixtures/fake-ai.mts";
import {
    fakeRecorder,
    fixture,
    ROBOT,
    startServer,
    temporaryDirectory,
    until,
    type TestServer,
} from "../support.mts";

let ai: FakeAi;
let server: TestServer;
beforeEach(async () => {
    ai = new FakeAi();
    await ai.listen();
    ai.stagingDir = temporaryDirectory();
});
afterEach(async () => {
    await server.close();
    await ai.close();
});

async function start(input: ServerConfigInput = {}): Promise<void> {
    server = await startServer({
        ...input,
        ai: { url: ai.url, stagingDir: ai.stagingDir, ...input.ai },
    });
}

const ended = ({ state }: { state: string }) => state !== "QUEUED" && state !== "RUNNING";

async function convert(assetId: string, body?: object): Promise<StepToGltfJob> {
    return server.client.call("convertAssetToGltf", { params: { assetId }, body });
}

async function finished(jobId: string): Promise<StepToGltfJob> {
    const read = async () =>
        STUDIO_REST_ROUTES.convertAssetToGltf.response.parse(
            await server.client.call("getJob", { params: { jobId } }),
        );
    await until("the job to end", async () => ended(await read()));
    return read();
}

describe("STEP to glTF", () => {
    test("registers the result as an asset of its own", async () => {
        await start();
        const { client } = server;
        const step = await client.upload("step", "로봇 섀시.STEP", "ISO-10303-21;");
        const job = await convert(step.id);
        assert.deepEqual([job.state, job.inputRef, job.outputAssetId], ["QUEUED", step.id, null]);
        const done = await finished(job.id);
        assert.equal(done.state, "SUCCEEDED", done.lastError ?? "");
        const params = { assetId: done.outputAssetId! };
        const gltf = await client.call("getAsset", { params });
        assert.deepEqual(
            [gltf.kind, gltf.fileName, gltf.mediaType, gltf.sourceAssetId],
            ["gltf", "로봇 섀시.gltf", "model/gltf+json", step.id],
        );
        const content = (await (await client.content(gltf.id)).json()) as any;
        assert.equal(content.extras.step, "ISO-10303-21;");
        assert.deepEqual(ai.requests[0]!.body.options, { sourceUnit: "auto", sourceUpAxis: "z" });
        assert.deepEqual(readdirSync(ai.stagingDir), [], "the staging directory is empty again");
        const derived = await client.call("listAssets", { query: { sourceAssetId: step.id } });
        assert.deepEqual(derived.items, [gltf]);

        // The result does not need its source.
        await client.call("deleteAsset", { params: { assetId: step.id } });
        assert.equal((await client.content(gltf.id)).status, 200);
        const options = { sourceUnit: "m", sourceUpAxis: "y" };
        const other = await client.upload("step", "b.stp");
        await finished((await convert(other.id, { options })).id);
        assert.deepEqual(ai.requests[1]!.body.options, options);
    });

    test("only a STEP file can be converted", async () => {
        await start();
        const { client } = server;
        const urdf = await client.upload("urdf", "a.urdf");
        const raw = async (assetId: string) =>
            (await client.raw("convertAssetToGltf", { params: { assetId } })).status;
        assert.equal(await raw(urdf.id), 400);
        assert.equal(await raw("ast-none"), 404);
    });

    const failures: [string, FakeAi["convert"], RegExp][] = [
        ["no CAD kernel", () => aiError(503, "UNAVAILABLE", "No CAD backend"), /No CAD backend/],
        ["an invalid STEP", () => aiError(400, "INVALID_ARGUMENT", "Not a STEP"), /Not a STEP/],
        ["an answer that is not valid", () => ({ status: 200, body: {} }), /not valid/],
        [
            "another key",
            (body) => ai.writeGltf(body, { outputKey: "other/output.gltf" }),
            /output key/,
        ],
        ["another size", (body) => ai.writeGltf(body, { sizeBytes: 3 }), /not the file/],
    ];
    for (const [what, answer, message] of failures) {
        test(`${what} ends the job as FAILED`, async () => {
            ai.convert = answer;
            await start();
            const step = await server.client.upload("step", "a.step");
            const job = await finished((await convert(step.id)).id);
            assert.deepEqual([job.state, job.outputAssetId], ["FAILED", null]);
            assert.match(job.lastError!, message);
            assert.equal((await server.client.call("listAssets")).items.length, 1);
            assert.deepEqual(readdirSync(ai.stagingDir), []);
            await server.client.call("deleteAsset", { params: { assetId: step.id } });
        });
    }

    test("an engine that is off or too slow ends the job as FAILED", async () => {
        ai.convert = () => new Promise(() => {});
        await start({ ai: { conversionTimeoutMs: 100 } });
        const step = await server.client.upload("step", "a.step");
        assert.match((await finished((await convert(step.id)).id)).lastError!, /in time/);
        await ai.close();
        assert.match((await finished((await convert(step.id)).id)).lastError!, /be reached/);
    });

    test("runs one at a time and can be cancelled", async () => {
        const release: (() => void)[] = [];
        ai.convert = (body) =>
            new Promise((resolve) => release.push(() => resolve(ai.writeGltf(body))));
        await start();
        const { client } = server;
        const [first, second, third] = [
            await client.upload("step", "1.step"),
            await client.upload("step", "2.step"),
            await client.upload("step", "3.step"),
        ];
        const jobs = [
            await convert(first!.id),
            await convert(second!.id),
            await convert(third!.id),
        ];
        await until("the first request", () => ai.requests.length === 1);
        const remove = (assetId: string) => client.raw("deleteAsset", { params: { assetId } });
        assert.equal((await remove(first!.id)).status, 409, "it is being converted");
        assert.equal((await remove(second!.id)).status, 409, "it waits");

        const cancel = (jobId: string) => client.call("cancelJob", { params: { jobId } });
        const waiting = await cancel(jobs[1]!.id);
        assert.deepEqual([waiting.state, waiting.startedAtUnixNs], ["CANCELLED", null]);
        assert.equal((await remove(second!.id)).status, 204);
        assert.equal((await cancel(jobs[0]!.id)).state, "CANCELLED");
        await until("the engine to see it", () => ai.aborted === 1);
        await until("the third request", () => ai.requests.length === 2);
        release[1]!();
        assert.equal((await finished(jobs[2]!.id)).state, "SUCCEEDED");
        assert.equal((await cancel(jobs[2]!.id)).state, "SUCCEEDED", "too late");
        assert.equal(ai.requests.length, 2, "the cancelled one was never sent");
    });

    test("a shutdown ends open jobs before the database closes", async () => {
        ai.convert = () => new Promise(() => {});
        const dataDir = temporaryDirectory();
        await start({ dataDir });
        const step = await server.client.upload("step", "a.step");
        const jobs = [await convert(step.id), await convert(step.id)];
        await until("the request", () => ai.requests.length === 1);
        await server.close();
        assert.deepEqual(readdirSync(ai.stagingDir), []);
        const own = join(ai.stagingDir, "job-0mjabcdef-0123456789ab");
        mkdirSync(own); // left by a crash
        writeFileSync(join(ai.stagingDir, "notes.txt"), "not ours");
        await start({ dataDir });
        for (const { id } of jobs) {
            const job = await finished(id);
            assert.deepEqual([job.state, job.lastError], ["CANCELLED", "The server ended"]);
        }
        assert.ok(!existsSync(own));
        assert.deepEqual(readdirSync(ai.stagingDir), ["notes.txt"]);
    });
});

describe("URDF and TF checks", () => {
    const URDF = '<robot name="r"><link name="base_link"/></robot>';
    const ISSUE = {
        code: "missing-tf",
        severity: "ERROR",
        linkOrFrameId: "laser",
        message: "No transform",
        evidence: { expected: "base_link" },
        suggestion: null,
    };

    test("stores the findings and lists them", async () => {
        await start();
        const { client } = server;
        const urdf = await client.upload("urdf", "r.urdf", URDF);
        const body = { urdfAssetId: urdf.id };
        const pass = await client.call("validateUrdfTf", { body });
        assert.deepEqual([pass.status, pass.sessionId], ["PASS", null]);
        assert.deepEqual(ai.requests[0]!.body, { urdfXml: URDF });
        ai.validate = () => ({
            status: 200,
            body: { status: "FAIL", summary: "1 issue", issues: [ISSUE] },
        });
        const fail = await client.call("validateUrdfTf", { body });
        assert.deepEqual(fail.issues, [ISSUE]);
        const params = { reportId: fail.id };
        assert.deepEqual(await client.call("getUrdfTfReport", { params }), fail);
        const list = async (query: Record<string, string>) =>
            (await client.call("listUrdfTfReports", { query })).items;
        assert.deepEqual(await list({}), [pass, fail]);
        assert.deepEqual(await list({ status: "FAIL", urdfAssetId: urdf.id }), [fail]);
        assert.deepEqual(await list({ sessionId: "ses-1" }), []);
        // A report outlives its asset.
        await client.call("deleteAsset", { params: { assetId: urdf.id } });
        assert.deepEqual(await client.call("getUrdfTfReport", { params }), fail);
        const none = await client.raw("getUrdfTfReport", { params: { reportId: "utr-1" } });
        assert.equal(none.status, 404);
    });

    test("passes on inline observations and the profile of a feature", async () => {
        const manifest = join(
            import.meta.dirname,
            "../../../../packages/features/amr/manifest.json",
        );
        await start({ features: [manifest] });
        const { client } = server;
        const urdfAssetId = (await client.upload("urdf", "r.urdf", URDF)).id;
        const tfSnapshot = { capturedAtUnixNs: "5", transforms: [] };
        await client.call("validateUrdfTf", {
            body: { urdfAssetId, featureId: "amr", tfSnapshot },
        });
        const { body } = ai.requests[0]!;
        assert.deepEqual(Object.keys(body).sort(), ["kinematicsProfile", "tfSnapshot", "urdfXml"]);
        assert.equal(body.kinematicsProfile.kind, "diff_drive");
        const raw = (input: object) =>
            client.raw("validateUrdfTf", { body: { urdfAssetId, ...input } });
        assert.equal((await raw({ featureId: "none" })).status, 404);
        assert.equal((await raw({ sessionId: "ses-1", tfSnapshot })).status, 400);
        assert.equal((await raw({ sessionId: "ses-1" })).status, 404);
    });

    test("reads TF from the recording of a session", async () => {
        await start({
            recorder: { enabled: true, command: fakeRecorder("long") },
            replay: { readerCommand: [process.execPath, fixture("fake-reader.mjs"), "ok"] },
        });
        const { client } = server;
        const urdfAssetId = (await client.upload("urdf", "r.urdf", URDF)).id;
        const session = await client.createSession(ROBOT.id);
        const body = { urdfAssetId, sessionId: session.id };
        assert.equal((await client.raw("validateUrdfTf", { body })).status, 409, "not READY yet");
        await client.stopSession(session.id);
        const report = await client.call("validateUrdfTf", { body });
        assert.equal(report.sessionId, session.id);
        const sent = ai.requests[0]!.body;
        assert.deepEqual(
            sent.tfSnapshot.transforms.map((entry: any) => [entry.childFrameId, entry.isStatic]),
            [
                ["base_link", false],
                ["laser", true],
            ],
        );
        assert.equal(sent.tfLatencyStats[0].frequencyHz, 100);
    });

    test("tells mistakes of the caller from failures of the engine", async () => {
        await start();
        const { client } = server;
        const upload = async (...args: Parameters<typeof client.upload>) =>
            (await client.upload(...args)).id;
        const raw = (urdfAssetId: string) =>
            client.raw("validateUrdfTf", { body: { urdfAssetId } });
        assert.equal((await raw("ast-none")).status, 404);
        assert.equal((await raw(await upload("step", "a.step"))).status, 400);
        assert.equal((await raw(await upload("urdf", "a", Uint8Array.of(0xff, 0xfe)))).status, 400);
        assert.equal((await raw(await upload("urdf", "a", "  \n"))).status, 400);
        assert.equal(ai.requests.length, 0);

        const urdf = await upload("urdf", "a.urdf", URDF);
        const cases: [ReturnType<typeof aiError>, number][] = [
            [aiError(400, "INVALID_ARGUMENT", "Not XML"), 400],
            [aiError(500, "INTERNAL_ERROR", "Bug"), 503],
            [{ status: 502, body: "<html>" }, 503],
            // PASS with an ERROR breaks the contract.
            [{ status: 200, body: { status: "PASS", summary: "s", issues: [ISSUE] } }, 503],
        ];
        for (const [answer, status] of cases) {
            ai.validate = () => answer;
            const response = await raw(urdf);
            assert.equal(response.status, status, JSON.stringify(response.body));
        }
        await ai.close();
        const off = await raw(urdf);
        assert.deepEqual([off.status, off.body.code], [503, "UNAVAILABLE"]);
        assert.equal((await client.call("listUrdfTfReports")).items.length, 0);
    });
});
