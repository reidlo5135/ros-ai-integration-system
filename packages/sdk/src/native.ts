import { join } from "node:path";

/** What binding/addon.cpp exports. Only this package uses it. */
export interface NativeAddon {
    version(): string;
    rmwImplementation(): string;
}

let addon: NativeAddon | undefined;

export function loadAddon(): NativeAddon {
    addon ??= require(join(__dirname, "..", "build", "Release", "rois.node")) as NativeAddon;
    return addon;
}
