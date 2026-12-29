import { Global, Module } from "@nestjs/common";
import { createSdk, type RaisSdk, type SdkOptions } from "@rais/sdk";

// No other file of the server imports @rais/sdk. Tests replace the factory with a fake one.
export {
    RaisSdkError,
    type OdometrySample,
    type RaisSdk,
    type SdkDiagnostics,
    type SdkOptions,
    type SubscriptionSpec,
} from "@rais/sdk";

export type SdkFactory = (options: SdkOptions) => RaisSdk;
export const SDK_FACTORY = Symbol("SDK_FACTORY");

@Global()
@Module({
    providers: [{ provide: SDK_FACTORY, useValue: createSdk satisfies SdkFactory }],
    exports: [SDK_FACTORY],
})
export class SdkModule {}
