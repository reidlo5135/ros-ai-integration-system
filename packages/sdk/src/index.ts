import { loadAddon } from "./native";

/** Version of the native core. */
export function version(): string {
    return loadAddon().version();
}

/** The RMW in use, such as "rmw_cyclonedds_cpp". Throws if it cannot be loaded. */
export function rmwImplementation(): string {
    return loadAddon().rmwImplementation();
}
