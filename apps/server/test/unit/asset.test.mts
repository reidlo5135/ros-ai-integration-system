import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { AssetContentHeadersSchema } from "@rais/contracts";
import { startServer, temporaryDirectory, until, type TestServer } from "../support.mts";

let server: TestServer | undefined;
afterEach(async () => {
    await server?.close();
    server = undefined;
});

const files = () => readdirSync(join(server!.config.dataDir, "assets")).sort();
const incoming = () => readdirSync(join(server!.config.dataDir, "assets", ".incoming"));

describe("assets", () => {
    test("keeps a file as it was uploaded", async () => {
        server = await startServer();
        const { client } = server;
        const bytes = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 7) % 256);
        const asset = await client.upload(
            "slam_map_image",
            "1층 지도 (v2).pgm",
            bytes,
            "image/x-pgm",
        );
        assert.equal(asset.fileName, "1층 지도 (v2).pgm");
        assert.deepEqual(
            [asset.kind, asset.mediaType, asset.sizeBytes, asset.sourceAssetId],
            ["slam_map_image", "image/x-pgm", 300_000, null],
        );
        assert.deepEqual(await client.call("getAsset", { params: { assetId: asset.id } }), asset);

        const response = await client.content(asset.id);
        assert.equal(response.status, 200);
        AssetContentHeadersSchema.parse({
            "content-type": response.headers.get("content-type"),
            "content-length": response.headers.get("content-length"),
        });
        assert.equal(response.headers.get("content-type"), "image/x-pgm");
        assert.equal(response.headers.get("x-content-type-options"), "nosniff");
        assert.match(response.headers.get("content-disposition")!, /^attachment; .*%281%29|v2/);
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
        assert.deepEqual(files(), [".incoming", asset.id]);
        assert.deepEqual(incoming(), []);
    });

    test("lists with filters and pages", async () => {
        server = await startServer();
        const { client } = server;
        for (const kind of ["urdf", "step", "urdf"] as const) await client.upload(kind, "a");
        const list = (query: Record<string, string | number>) =>
            client.call("listAssets", { query });
        assert.equal((await list({})).items.length, 3);
        assert.equal((await list({ kind: "urdf" })).items.length, 2);
        assert.equal((await list({ sourceAssetId: "ast-1" })).items.length, 0);
        const first = await list({ kind: "urdf", limit: 1 });
        const rest = await list({ kind: "urdf", limit: 1, cursor: first.nextCursor! });
        assert.notEqual(first.items[0]!.id, rest.items[0]!.id);
        assert.equal(rest.nextCursor, null);
    });

    test("deletes the file with the row", async () => {
        server = await startServer();
        const { client } = server;
        const params = { assetId: (await client.upload("urdf", "a.urdf")).id };
        await client.call("deleteAsset", { params });
        assert.deepEqual(files(), [".incoming"]);
        for (const route of ["getAsset", "deleteAsset"] as const) {
            assert.equal((await client.raw(route, { params })).status, 404);
        }
        assert.equal((await client.content(params.assetId)).status, 404);
    });

    test("a client cannot choose a path", async () => {
        server = await startServer();
        const { client, config } = server;
        writeFileSync(join(config.dataDir, "secret"), "secret");
        for (const id of [
            "..%2Fsecret",
            "%2e%2e%2fserver.lock",
            ".incoming",
            "..%2F..%2Fetc%2Fpasswd",
        ]) {
            assert.ok([400, 404].includes((await client.content(id)).status), id);
        }
        // multer keeps only the last part of a path. Whatever is left is just a label.
        const asset = await client.upload("urdf", "../../../../tmp/evil.urdf");
        assert.equal(asset.fileName, "evil.urdf");
        assert.deepEqual(files(), [".incoming", asset.id]);
        assert.ok(!existsSync("/tmp/evil.urdf"));
    });

    test("rejects bad uploads and leaves nothing behind", async () => {
        server = await startServer({ assets: { maxFileBytes: 1_000 } });
        const { client } = server;
        const file = new File(["x"], "a.urdf");
        const cases: [string, Record<string, string | File>][] = [
            ["too large", { kind: "urdf", file: new File(["x".repeat(1_001)], "a.urdf") }],
            ["empty", { kind: "urdf", file: new File([], "a.urdf") }],
            ["no file", { kind: "urdf" }],
            ["no kind", { file }],
            ["unknown kind", { kind: "exe", file }],
            ["another field", { kind: "urdf", file, id: "mine" }],
            ["another file", { kind: "urdf", file, more: file }],
            ["file name", { kind: "urdf", file: new File(["x"], "a\u0007b") }],
        ];
        for (const [what, parts] of cases) {
            const { status, body } = await client.uploadRaw(parts);
            assert.equal(status, 400, `${what}: ${JSON.stringify(body)}`);
            assert.equal(body.code, "INVALID_ARGUMENT");
        }
        const response = await client.raw("uploadAsset", { body: { kind: "urdf" } });
        assert.equal(response.status, 400);
        const foreign = await client.uploadRaw(
            { kind: "urdf", file },
            { origin: "https://a.example" },
        );
        assert.equal(foreign.status, 403);
        await until("the uploads to be removed", () => incoming().length === 0);
        assert.deepEqual(files(), [".incoming"]);
        await client.upload("urdf", "a.urdf", "x".repeat(1_000));
    });

    test("limits STEP files to what the AI engine converts", async () => {
        server = await startServer();
        const { client, config } = server;
        assert.equal(config.assets.maxStepBytes, 32 * 1024 * 1024); // MAX_STEP_BYTES of services/ai
        const bytes = new Uint8Array(config.assets.maxStepBytes + 1);
        const refused = await client.uploadRaw({ kind: "step", file: new File([bytes], "a.step") });
        assert.equal(refused.status, 400);
        assert.equal(refused.body.code, "INVALID_ARGUMENT");
        assert.match(refused.body.message, /STEP.*33554432/);
        await until("the upload to be removed", () => incoming().length === 0);
        assert.deepEqual(files(), [".incoming"]);
        const largest = await client.upload("step", "a.step", bytes.subarray(1));
        assert.equal(largest.sizeBytes, config.assets.maxStepBytes);
        // The other kinds keep the general limit.
        await client.upload("gazebo_sdf", "a.sdf", bytes);
    });

    test("removes files without a row at the next start, and no others", async () => {
        const dataDir = temporaryDirectory();
        server = await startServer({ dataDir });
        const asset = await server.client.upload("urdf", "a.urdf");
        await server.close();
        const assets = join(dataDir, "assets");
        writeFileSync(join(assets, "ast-0mjabcdef-0123456789ab"), "orphan");
        writeFileSync(join(assets, "notes.txt"), "not ours");
        writeFileSync(join(assets, ".incoming", "upload-1"), "half");
        server = await startServer({ dataDir });
        assert.deepEqual(files(), [".incoming", asset.id, "notes.txt"].sort());
        assert.deepEqual(incoming(), []);
        assert.equal(await (await server.client.content(asset.id)).text(), "content");
    });
});
