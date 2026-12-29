// Stands in for services/ai over HTTP. It checks requests with the contract, as the engine does.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { AI_HTTP_ROUTES, type AiHttpRequest } from "@rais/contracts";

type Answer = { status: number; body: unknown };
type Convert = AiHttpRequest<"stepToGltf">["body"];
type Validate = AiHttpRequest<"validateUrdfTf">["body"];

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
                const { stepToGltf, validateUrdfTf } = AI_HTTP_ROUTES;
                const answer =
                    request.url === stepToGltf.path
                        ? await this.convert(stepToGltf.request.parse({ body }).body)
                        : await this.validate(validateUrdfTf.request.parse({ body }).body);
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
