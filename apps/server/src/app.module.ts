import { Global, Module, type DynamicModule, type INestApplication } from "@nestjs/common";
import { ApiExceptionFilter, ContractResponseInterceptor, requestGuard } from "./common/http.js";
import { SERVER_CONFIG, type ServerConfig } from "./config.js";
import { FeatureRegistryModule } from "./feature-registry/feature-registry.module.js";
import { JobModule } from "./job/job.module.js";
import { OpsModule } from "./ops/ops.module.js";
import { SdkModule } from "./sdk/sdk.module.js";
import { SessionModule } from "./session/session.module.js";
import { StorageModule } from "./storage/storage.module.js";
import { StreamingModule } from "./streaming/streaming.module.js";
import { TelemetryModule } from "./telemetry/telemetry.module.js";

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
                SdkModule,
                FeatureRegistryModule,
                JobModule,
                SessionModule,
                TelemetryModule,
                StreamingModule,
                OpsModule,
            ],
        };
    }
}

/** What every instance of the server needs, also the ones in tests. */
export function configureApp(app: INestApplication, config: ServerConfig): void {
    app.use(requestGuard(config.allowedOrigins));
    app.useGlobalFilters(new ApiExceptionFilter());
    app.useGlobalInterceptors(new ContractResponseInterceptor());
    // After shutdown the process ends with code 0 instead of the signal.
    app.enableShutdownHooks(["SIGINT", "SIGTERM"], { useProcessExit: true });
}
