import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { JSDOM } from "jsdom";
import { Box3, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import URDFLoader from "urdf-loader";
import { mapTexture, parseMapYaml, parsePgm } from "../../../apps/web/src/data/occupancy-map.ts";
import { parseSdf } from "../../../apps/web/src/data/sdf.ts";
import { TfTree } from "../../../apps/web/src/data/tf-tree.ts";
import { cleanUrdf } from "../../../apps/web/src/data/urdf.ts";
import { FIXTURES } from "./support.mjs";

const dom = new JSDOM();
for (const name of ["DOMParser", "Document", "Element", "ProgressEvent"])
    globalThis[name] ??= dom.window[name];
after(() => dom.window.close());

test("Studio parses occupancy map and SDF fixtures", () => {
    const info = parseMapYaml(readFileSync(join(FIXTURES, "map.yaml"), "utf8"));
    const image = parsePgm(readFileSync(join(FIXTURES, info.image)));
    assert.deepEqual([image.width, image.height, info.resolution], [8, 6, 0.1]);
    const rgba = mapTexture(image, info);
    assert.equal(rgba.length, 8 * 6 * 4);
    assert.equal(new Set(Array.from({ length: 48 }, (_, i) => rgba[i * 4])).size, 3);
    const world = parseSdf(readFileSync(join(FIXTURES, "world.sdf"), "utf8"));
    assert.deepEqual(
        world.items.map(({ shape }) => shape.type),
        ["plane", "box"],
    );
    assert.deepEqual(world.skipped, []);
});

test("Studio loads the URDF and GLB fixtures through their actual model loaders", async () => {
    const urdf = readFileSync(join(FIXTURES, "robot.urdf"), "utf8");
    const cleaned = cleanUrdf(urdf, () => false);
    assert.deepEqual(cleaned.problems, []);
    const robot = new URDFLoader().parse(cleaned.robot);
    assert.ok(robot.links.base_link && robot.links.lidar_link);
    const invalid = cleanUrdf(
        readFileSync(join(FIXTURES, "robot-invalid.urdf"), "utf8"),
        () => false,
    );
    assert.ok(invalid.problems.length >= 2);

    const bytes = readFileSync(join(FIXTURES, "plate.glb"));
    const model = await new GLTFLoader().parseAsync(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        "",
    );
    const extents = new Box3().setFromObject(model.scene).getSize(new Vector3()).toArray();
    assert.ok(extents.every((value, index) => Math.abs(value - [1, 0.2, 0.6][index]) < 1e-5));
});

test("Studio TF tree can clear an old epoch and reconstruct a fresh chain", () => {
    const tree = new TfTree();
    function edge(parentFrameId, childFrameId, x) {
        tree.set({
            parentFrameId,
            childFrameId,
            translation: { x, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
            sourceTime: null,
            isStatic: false,
        });
    }
    edge("map", "odom", 2);
    edge("odom", "base_link", 3);
    assert.equal(tree.relative("map", "base_link").elements[12], 5);
    tree.clear();
    assert.equal(tree.pose("base_link"), null);
    edge("map", "odom", 7);
    edge("odom", "base_link", 1);
    assert.equal(tree.relative("map", "base_link").elements[12], 8);
});
