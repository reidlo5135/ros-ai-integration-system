import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { rmwImplementation, version } from "@rois/sdk";

test("reports the native version", () => {
    assert.match(version(), /^\d+\.\d+\.\d+$/);
});

test("reports the RMW implementation", () => {
    assert.match(rmwImplementation(), /^rmw_/);
});

test("turns a C++ exception into a JS Error", () => {
    // A new process, because the RMW is chosen once per process.
    const script = `try { require("@rois/sdk").rmwImplementation(); }
        catch (error) { console.log(error instanceof Error, error.message); }`;
    const output = execFileSync(process.execPath, ["-e", script], {
        cwd: import.meta.dirname,
        env: { ...process.env, RMW_IMPLEMENTATION: "rmw_does_not_exist" },
        encoding: "utf8",
    });
    assert.match(output, /^true cannot load the RMW implementation/);
});
