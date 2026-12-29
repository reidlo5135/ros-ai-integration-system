import { Global, Module, type DynamicModule } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AiBridgeModule } from "./ai-bridge/ai-bridge.module.js";
import { AssetModule } from "./asset/asset.module.js";
import { ApiExceptionFilter, ContractResponseInterceptor, requestGuard } from "./common/http.js";
import { SERVER_CONFIG, type ServerConfig } from "./config.js";
import { DiagnosticsModule } from "./diagnostics/diagnostics.module.js";
import { FeatureRegistryModule } from "./feature-registry/feature-registry.module.js";
import { JobModule } from "./job/job.module.js";
import { OpsModule } from "./ops/ops.module.js";
import { ReplayModule } from "./replay/replay.module.js";
import { SdkModule } from "./sdk/sdk.module.js";
import { SessionModule } from "./session/session.module.js";
import { StorageModule } from "./storage/storage.module.js";
import { StreamingModule } from "./streaming/streaming.module.js";
import { TelemetryModule } from "./telemetry/telemetry.module.js";
import { WsModule } from "./ws/ws-gateway.js";

const MAX_JSON_BYTES = 10_485_760;

@Global()
@Module({})
class ConfigModule {}

@Module({})
export class AppModule {
    static register(config: ServerConfig): DynamicModule {
        return {
            module: AppModule,
            imports: [
                {
                    module: ConfigModule,
                    providers: [{ provide: SERVER_CONFIG, useValue: config }],
                    exports: [SERVER_CONFIG],
                },
                StorageModule,
                WsModule,
                SdkModule,
                FeatureRegistryModule,
                JobModule,
                SessionModule,
                TelemetryModule,
                StreamingModule,
                ReplayModule,
                AssetModule,
                AiBridgeModule,
                DiagnosticsModule,
                OpsModule,
            ],
        };
    }
}

/** What every instance of the server needs, also the ones in tests. */
export function configureApp(app: NestExpressApplication, config: ServerConfig): void {
    app.use(requestGuard(config.allowedOrigins));
    app.useBodyParser("json", { limit: MAX_JSON_BYTES }); // a TF snapshot can be large
    if (config.webDir !== undefined) app.useStaticAssets(config.webDir);
    app.useGlobalFilters(new ApiExceptionFilter());
    app.useGlobalInterceptors(new ContractResponseInterceptor());
    // After shutdown the process ends with code 0 instead of the signal.
    app.enableShutdownHooks(["SIGINT", "SIGTERM"], { useProcessExit: true });
}
