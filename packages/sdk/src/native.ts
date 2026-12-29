import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { RaisSdkError } from "./errors";
import type {
    OdometrySample,
    SdkDiagnostics,
    SdkOptions,
    SubscriptionSpec,
    TopicInfo,
} from "./types";

/** The class in binding/runtime_wrap.cpp. The constructor starts it. */
export interface NativeRuntime {
    listTopics(): TopicInfo[];
    subscribeOdometry(spec: SubscriptionSpec, onSample: (sample: OdometrySample) => void): number;
    unsubscribe(id: number): void;
    diagnostics(): SdkDiagnostics;
    onFailure(listener: (error: Error) => void): void;
    stop(): Promise<void>;
}

/** What binding/addon.cpp exports. Only this package uses it. */
export interface NativeAddon {
    version(): string;
    rmwImplementation(): string;
    Runtime: new (options: SdkOptions) => NativeRuntime;
}

let addon: NativeAddon | undefined;

/** librcl checks the RMW while it is loaded and ends the process if that fails, so look first. */
function checkRmw(): void {
    const rmw = process.env.RMW_IMPLEMENTATION;
    const folders = process.env.LD_LIBRARY_PATH;
    if (!rmw || !folders) {
        return; // the default RMW, or no ROS environment, which fails with an error of its own
    }
    if (!folders.split(delimiter).some((folder) => existsSync(join(folder, `lib${rmw}.so`)))) {
        throw new RaisSdkError(
            "NATIVE_LOAD_FAILED",
            `cannot load the RMW implementation: ${rmw} is not installed`,
        );
    }
}

export function loadAddon(): NativeAddon {
    if (addon) {
        return addon;
    }
    checkRmw();
    try {
        addon = require(join(__dirname, "..", "build", "Release", "rais.node")) as NativeAddon;
    } catch (error) {
        throw new RaisSdkError(
            "NATIVE_LOAD_FAILED",
            `cannot load rais.node. Is the ROS 2 environment sourced? ${(error as Error).message}`,
            { cause: error },
        );
    }
    return addon;
}

/** Calls the addon and turns its errors into RaisSdkError. */
export function callNative<T>(call: (addon: NativeAddon) => T): T {
    const loaded = loadAddon();
    try {
        return call(loaded);
    } catch (error) {
        throw RaisSdkError.from(error);
    }
}
