import { rm } from "node:fs/promises";
import {
    Controller,
    Inject,
    Module,
    Res,
    StreamableFile,
    UploadedFile,
    UseInterceptors,
    type CallHandler,
    type ExecutionContext,
    type NestInterceptor,
} from "@nestjs/common";
import { FileInterceptor, MulterModule } from "@nestjs/platform-express";
import type { Asset, StudioRestRequest, StudioRestResponse } from "@rais/contracts";
import type { Request, Response } from "express";
import { diskStorage } from "multer";
import { finalize, type Observable } from "rxjs";
import { ContractRequest, ContractRoute } from "../common/contract-route.js";
import { decodeCursor, toPage } from "../common/cursor.js";
import { ApiException } from "../common/errors.js";
import { newId } from "../common/ids.js";
import { SERVER_CONFIG, type ServerConfig } from "../config.js";
import { Database } from "../storage/database.js";
import { AssetStore, incomingDirectory, toAssetDto } from "./asset-store.js";

/** An upload that was accepted is no longer in the incoming directory; any other is removed. */
class DiscardUpload implements NestInterceptor {
    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        const { file } = context.switchToHttp().getRequest<Request>();
        if (!file) return next.handle();
        return next.handle().pipe(finalize(() => void rm(file.path, { force: true })));
    }
}

@Controller()
export class AssetController {
    constructor(
        private readonly db: Database,
        private readonly assets: AssetStore,
        @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    ) {}

    @ContractRoute("uploadAsset")
    @UseInterceptors(FileInterceptor("file"), DiscardUpload)
    upload(
        @ContractRequest("uploadAsset") { body }: StudioRestRequest<"uploadAsset">,
        @UploadedFile() file: Express.Multer.File,
    ): Promise<Asset> {
        const { maxStepBytes } = this.config.assets;
        if (body.kind === "step" && body.file.sizeBytes > maxStepBytes) {
            throw new ApiException(
                "INVALID_ARGUMENT",
                `A STEP file can have at most ${maxStepBytes} bytes`,
            );
        }
        return this.assets.add(file.path, { kind: body.kind, ...body.file, sourceAssetId: null });
    }

    @ContractRoute("listAssets")
    list(
        @ContractRequest("listAssets") { query }: StudioRestRequest<"listAssets">,
    ): StudioRestResponse<"listAssets"> {
        const rows = this.db.all(
            `SELECT * FROM assets WHERE id > ?1 AND (?2 IS NULL OR kind = ?2)
                AND (?3 IS NULL OR source_asset_id = ?3) ORDER BY id LIMIT ?4`,
            decodeCursor(query.cursor, "listAssets", query, 1)?.[0] ?? "",
            query.kind ?? null,
            query.sourceAssetId ?? null,
            query.limit + 1,
        );
        const key = (row: (typeof rows)[number]) => [row.id as string];
        return toPage(rows, query.limit, "listAssets", query, key, toAssetDto);
    }

    @ContractRoute("getAsset")
    get(@ContractRequest("getAsset") { params }: StudioRestRequest<"getAsset">): Asset {
        return this.assets.get(params.assetId);
    }

    @ContractRoute("getAssetContent")
    async content(
        @ContractRequest("getAssetContent") { params }: StudioRestRequest<"getAssetContent">,
        @Res({ passthrough: true }) response: Response,
    ): Promise<StreamableFile> {
        const { fileName, mediaType, sizeBytes } = this.assets.get(params.assetId);
        const file = await this.assets.open(params.assetId);
        // Uploaded content must never run as a page of this origin.
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
        return new StreamableFile(file.createReadStream(), {
            type: mediaType,
            length: sizeBytes,
            disposition: `attachment; filename*=UTF-8''${encodeFileName(fileName)}`,
        });
    }

    @ContractRoute("deleteAsset")
    delete(
        @ContractRequest("deleteAsset") { params }: StudioRestRequest<"deleteAsset">,
    ): Promise<void> {
        return this.assets.delete(params.assetId);
    }
}

/** RFC 8187. */
function encodeFileName(name: string): string {
    return encodeURIComponent(name).replaceAll(
        /['()*]/g,
        (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
}

@Module({
    imports: [
        MulterModule.registerAsync({
            inject: [SERVER_CONFIG],
            useFactory: (config: ServerConfig) => ({
                storage: diskStorage({
                    destination: incomingDirectory(config),
                    filename: (_request, _file, done) => done(null, newId("upload")),
                }),
                defParamCharset: "utf8",
                limits: { fileSize: config.assets.maxFileBytes, files: 1, fields: 8 },
            }),
        }),
    ],
    controllers: [AssetController],
    providers: [AssetStore],
    exports: [AssetStore],
})
export class AssetModule {}
