// Stands in for services/ai over HTTP. It checks requests with the contract, as the engine does.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { AI_HTTP_ROUTES, type AiHttpRequest } from "@rais/contracts";

type Answer = { status: number; body: unknown };
type Convert = AiHttpRequest<"stepToGltf">["body"];
type Validate = AiHttpRequest<"validateUrdfTf">["body"];
export type SlamMap = AiHttpRequest<"analyzeSlamMap">["body"];
export type Abort = AiHttpRequest<"analyzeAbort">["body"];

export class FakeAi {
    readonly requests: { path: string; body: any }[] = [];
    /** Requests whose client went away before the answer. */
    aborted = 0;
    stagingDir = "";
    convert: (body: Convert) => Answer | Promise<Answer> = (body) => this.writeGltf(body);
    validate: (body: Validate) => Answer | Promise<Answer> = () => ({
        status: 200,
        body: { status: "PASS", summary: "No issues", issues: [] },
    });
    slamMap: (body: SlamMap) => Answer | Promise<Answer> = () => ({
        status: 200,
        body: slamAnalysis(),
    });
    abort: (body: Abort) => Answer | Promise<Answer> = () => ({
        status: 200,
        body: { analysis: abortAnalysis(), riskZones: null },
    });
    readonly #server: Server;
    url = "";

    constructor() {
        this.#server = createServer((request, response) => {
            const chunks: Buffer[] = [];
            response.on("close", () => {
                if (!response.writableFinished) this.aborted += 1;
            });
            request.on("data", (chunk: Buffer) => chunks.push(chunk));
            request.on("end", async () => {
                const body = JSON.parse(Buffer.concat(chunks).toString());
                this.requests.push({ path: request.url!, body });
                const routes = AI_HTTP_ROUTES;
                const answers: Record<string, () => Answer | Promise<Answer>> = {
                    [routes.stepToGltf.path]: () =>
                        this.convert(routes.stepToGltf.request.parse({ body }).body),
                    [routes.validateUrdfTf.path]: () =>
                        this.validate(routes.validateUrdfTf.request.parse({ body }).body),
                    [routes.analyzeSlamMap.path]: () =>
                        this.slamMap(routes.analyzeSlamMap.request.parse({ body }).body),
                    [routes.analyzeAbort.path]: () =>
                        this.abort(routes.analyzeAbort.request.parse({ body }).body),
                };
                const answer = await answers[request.url!]!();
                response.writeHead(answer.status, { "content-type": "application/json" });
                response.end(JSON.stringify(answer.body));
            });
        });
    }

    async listen(): Promise<void> {
        await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
        this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    }

    async close(): Promise<void> {
        this.#server.closeAllConnections();
        await new Promise((resolve) => this.#server.close(resolve));
    }

    writeGltf({ inputKey, outputKey }: Convert, answer: object = {}): Answer {
        const step = readFileSync(join(this.stagingDir, inputKey), "utf8");
        const gltf = JSON.stringify({ asset: { version: "2.0" }, extras: { step } });
        const path = join(this.stagingDir, outputKey);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, gltf);
        const body = {
            outputKey,
            format: "gltf",
            sizeBytes: Buffer.byteLength(gltf),
            sourceUnit: "mm",
            unit: "m",
            upAxis: "y",
            warnings: [],
            ...answer,
        };
        return { status: 200, body };
    }
}

export const aiError = (status: number, code: string, message: string): Answer => ({
    status,
    body: { code, message, requestId: "ai-1" },
});

export const slamAnalysis = (changes: object = {}) => ({
    status: "OK",
    summary: "0 defect(s) found by 2 of 4 checks",
    checks: ["DRIFT", "GHOST_OBSTACLE", "DOUBLE_WALL", "CORRIDOR_SKEW"].map((kind, i) => ({
        kind,
        state: i < 2 ? "NO_DATA" : "CHECKED",
        reason: i < 2 ? "No scans" : null,
    })),
    defects: [],
    parameterPatches: [],
    scanMatch: null,
    missing: [],
    engineVersion: "fake/1",
    ...changes,
});

const CAUSES = [
    "LOCALIZATION_DRIFT",
    "COSTMAP_INFLATION",
    "PLANNER_OSCILLATION",
    "KINEMATICS_LIMIT",
    "SENSOR_TF_FAULT",
];

export const abortAnalysis = (changes: object = {}) => ({
    status: "CLASSIFIED",
    rootCause: CAUSES[0],
    confidence: 0.9,
    summary: "The robot jumped",
    candidates: CAUSES.map((cause, i) => ({ cause, score: 0.9 - i / 10 })),
    ruleCause: CAUSES[0],
    modelCause: CAUSES[0],
    evidence: [],
    parameterPatches: [],
    location: null,
    missing: [],
    sampleCounts: {},
    featureSchemaVersion: "fake/1",
    ruleVersion: "fake/1",
    modelVersion: "fake/1",
    ...changes,
});
