import { callNative } from "./native";

export { RaisSdkError, type RaisSdkErrorCode } from "./errors";
export { createSdk, type RaisSdk } from "./sdk";
export type * from "./types";

/** Version of the native core. */
export function version(): string {
    return callNative((addon) => addon.version());
}

/** The RMW in use, such as "rmw_cyclonedds_cpp". Throws if it cannot be loaded. */
export function rmwImplementation(): string {
    return callNative((addon) => addon.rmwImplementation());
}
