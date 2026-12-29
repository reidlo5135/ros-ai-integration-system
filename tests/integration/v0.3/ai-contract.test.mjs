import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { AI_HTTP_ROUTES, ApiErrorSchema } from "@rais/contracts";
import { FIXTURES, rig, startAi } from "./support.mjs";

async function call(url, route, body) {
    const { method, path, request, response, status } = AI_HTTP_ROUTES[route];
    request.parse(body === undefined ? {} : { body });
    const result = await fetch(url + path, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(65_000),
    });
    const value = await result.json();
    assert.equal(result.status, status, JSON.stringify(value));
    return response.parse(value);
}

test(
    "real Python AI responses match @rais/contracts, including CAD health and errors",
    { timeout: 90_000 },
    async (t) => {
        const resources = rig(t);
        const staging = join(resources.directory, "staging");
        mkdirSync(staging);
        copyFileSync(join(FIXTURES, "plate.step"), join(staging, "plate.step"));
        const url = await startAi(resources, staging);
        const health = await call(url, "health");
        const urdfXml = readFileSync(join(FIXTURES, "robot.urdf"), "utf8");
        assert.equal((await call(url, "validateUrdfTf", { urdfXml })).status, "PASS");
        const broken = readFileSync(join(FIXTURES, "robot-invalid.urdf"), "utf8");
        const diagnostic = await call(url, "validateUrdfTf", { urdfXml: broken });
        assert.equal(diagnostic.status, "FAIL");
        assert.ok(diagnostic.issues.some(({ code }) => code === "URDF_CYCLE"));

        const invalid = await fetch(`${url}/v1/urdf-tf/validate`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ urdfXml, sessionId: "server-only" }),
        });
        assert.equal(invalid.status, 400);
        const error = ApiErrorSchema.parse(await invalid.json());
        assert.equal(error.code, "INVALID_ARGUMENT");
        assert.equal(error.requestId, invalid.headers.get("x-request-id"));

        const body = { inputKey: "plate.step", outputKey: "mesh/plate.gltf" };
        if (health.cadBackend.state === "UNAVAILABLE") {
            assert.notEqual(process.env.RAIS_TEST_REQUIRE_CAD, "1", health.cadBackend.reason);
            const unavailable = await fetch(`${url}/v1/cad/step-to-gltf`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
            });
            assert.equal(unavailable.status, 503);
            const error = ApiErrorSchema.parse(await unavailable.json());
            assert.equal(error.code, "UNAVAILABLE");
            assert.match(error.message, /^CAD_BACKEND_UNAVAILABLE/);
            t.diagnostic("Verified the CAD-less host path");
        } else {
            const result = await call(url, "stepToGltf", body);
            const file = readFileSync(join(staging, body.outputKey));
            assert.equal(result.sizeBytes, file.length);
            assert.equal(result.outputKey, body.outputKey);
            const gltf = JSON.parse(file);
            assert.equal(gltf.asset.version, "2.0");
            assert.ok(gltf.accessors[1].count > 36);
            assert.match(gltf.buffers[0].uri, /^data:application\/octet-stream;base64,/);
            t.diagnostic(
                `Converted the STEP plate using ${health.cadBackend.name} (${file.length} bytes)`,
            );
        }
    },
);
