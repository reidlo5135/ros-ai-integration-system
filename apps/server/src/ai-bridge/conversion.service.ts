import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { lstat, mkdir, rm } from "node:fs/promises";
import { join, parse } from "node:path";
import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import type { Asset, CadConversionOptions, StepToGltfJob } from "@rais/contracts";
import { AssetStore } from "../asset/asset-store.js";
import { ApiException, errorMessage } from "../common/errors.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { JobService } from "../job/job.service.js";
import { AiClient } from "./ai-client.js";

const OWN_DIRECTORY = /^job-[0-9a-z]{9}-[0-9a-f]{12}$/;

/** STEP to glTF. One conversion runs at a time, because CAD kernels take a lot of memory. */
@Injectable()
export class ConversionService implements OnModuleDestroy {
    readonly #staging: string;
    readonly #open = new Map<string, AbortController>();
    #queue: Promise<void> = Promise.resolve();
    #closing = false;

    constructor(
        private readonly ai: AiClient,
        private readonly assets: AssetStore,
        private readonly jobs: JobService,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {
        this.#staging = config.ai.stagingDir ?? join(config.dataDir, "staging");
        mkdirSync(this.#staging, { recursive: true });
        for (const name of readdirSync(this.#staging)) {
            if (OWN_DIRECTORY.test(name)) {
                rmSync(join(this.#staging, name), { recursive: true, force: true });
            }
        }
    }

    async onModuleDestroy(): Promise<void> {
        this.#closing = true;
        for (const controller of this.#open.values()) controller.abort("The server ended");
        await this.#queue; // the last rows need the database
    }

    start(assetId: string, options: CadConversionOptions): StepToGltfJob {
        const source = this.assets.get(assetId);
        if (source.kind !== "step") {
            throw new ApiException("INVALID_ARGUMENT", `Asset ${assetId} is not a STEP file`);
        }
        if (this.#closing) throw new ApiException("UNAVAILABLE", "The server is shutting down");
        const release = this.assets.hold(assetId);
        const controller = new AbortController();
        let started = false;
        let done: Promise<void> = Promise.resolve();
        const jobId = this.jobs.create({
            kind: "CONVERSION",
            sessionId: null,
            inputRef: assetId,
            cancel: async () => {
                controller.abort("Cancelled");
                if (started) await done;
                else {
                    release();
                    this.jobs.finish(jobId, "CANCELLED", null, "Cancelled");
                }
            },
        });
        this.#open.set(jobId, controller);
        done = this.#queue.then(async () => {
            started = true;
            try {
                await this.#run(jobId, source, options, controller.signal);
            } finally {
                release();
                this.#open.delete(jobId);
            }
        });
        this.#queue = done;
        return this.jobs.get(jobId) as StepToGltfJob;
    }

    /** Never throws; the job row has the reason. */
    async #run(
        jobId: string,
        source: Asset,
        options: CadConversionOptions,
        signal: AbortSignal,
    ): Promise<void> {
        const directory = join(this.#staging, jobId);
        try {
            if (signal.aborted) {
                if (this.#closing)
                    this.jobs.finish(jobId, "CANCELLED", null, String(signal.reason));
                return;
            }
            this.jobs.begin(jobId);
            await mkdir(directory);
            const [inputKey, outputKey] = [`${jobId}/input.step`, `${jobId}/output.gltf`];
            await this.assets.copyTo(source.id, join(this.#staging, inputKey));
            const result = await this.ai.call(
                "stepToGltf",
                { body: { inputKey, outputKey, options } },
                { signal, timeoutMs: this.config.ai.conversionTimeoutMs },
            );
            if (result.outputKey !== outputKey) {
                throw new Error("The AI engine answered with another output key");
            }
            const output = join(this.#staging, outputKey);
            const file = await lstat(output);
            if (!file.isFile() || file.size !== result.sizeBytes) {
                throw new Error("The output of the AI engine is not the file it described");
            }
            signal.throwIfAborted();
            await this.assets.import(
                output,
                {
                    kind: "gltf",
                    fileName: `${parse(source.fileName).name.slice(0, 250)}.gltf`,
                    mediaType: "model/gltf+json",
                    sizeBytes: file.size,
                    sourceAssetId: source.id,
                },
                (asset) => this.jobs.finish(jobId, "SUCCEEDED", null, null, asset.id),
            );
        } catch (error) {
            const [state, reason] = signal.aborted
                ? (["CANCELLED", String(signal.reason)] as const)
                : (["FAILED", errorMessage(error)] as const);
            this.jobs.finish(jobId, state, null, reason);
        } finally {
            await rm(directory, { recursive: true, force: true }).catch(() => {});
        }
    }
}
