import {
    BoxGeometry,
    BufferGeometry,
    Group,
    Mesh,
    MeshBasicMaterial,
    Texture,
    Vector3,
    type Object3D,
} from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defectRegion, zoneRegion } from "../src/data/diagnostics.ts";
import { parseSdf } from "../src/data/sdf.ts";
import { TelemetryStore } from "../src/data/telemetry-store.ts";
import { TfTree } from "../src/data/tf-tree.ts";
import { loadGltf } from "../src/scene/gltf.ts";
import { SceneController } from "../src/scene/scene-controller.ts";
import { sdfGroup } from "../src/scene/sdf-group.ts";
import { UrdfModel } from "../src/scene/urdf-model.ts";
import { defect, fixture, riskZone, transform } from "./support.ts";
import { FakeRenderer } from "./webgl.ts";

vi.mock("three", async (original) => ({
    ...(await original<object>()),
    WebGLRenderer: (await import("./webgl.ts")).FakeRenderer,
}));

const robotUrdf = fixture("robot.urdf").toString();
const where = (object: Object3D): number[] => {
    object.updateWorldMatrix(true, false);
    return new Vector3()
        .setFromMatrixPosition(object.matrixWorld)
        .toArray()
        .map((value) => +value.toFixed(4) + 0);
};
const storeAt = (x: number, y: number): TelemetryStore => {
    const store = new TelemetryStore();
    store.push("position.x", 1, x);
    store.push("position.y", 1, y);
    store.commitPose();
    return store;
};

describe("UrdfModel", () => {
    const load = (text = robotUrdf) => UrdfModel.load(text, () => null);

    it("takes joints from TF, and from the URDF where TF has none", async () => {
        const model = await load();
        const lidar = model.object.links.lidar_link!;
        expect(where(lidar)).toEqual([0.2, 0, 0.28]);
        const tf = new TfTree();
        tf.set(transform("base_link", "lidar_link", 1, 2));
        model.applyTf(tf);
        expect(where(lidar)).toEqual([1, 2, 0]);
        expect(where(model.object.links.left_wheel!)).toEqual([0, 0.3, -0.05]);
        model.applyTf(null);
        expect(where(lidar)).toEqual([0.2, 0, 0.28]);
    });

    it("can be placed by any of its links", async () => {
        const model = await load();
        const tf = new TfTree();
        tf.set(transform("map", "lidar_link", 5, 0));
        model.place("lidar_link", tf.pose("lidar_link")!.matrix);
        expect(where(model.object.links.lidar_link!)).toEqual([5, 0, 0]);
        expect(where(model.object)).toEqual([4.8, 0, -0.28]);
    });

    it("marks one link without those that hang from it, and gives the colors back", async () => {
        const model = await load();
        const meshes: Mesh[] = [];
        model.object.traverse((object) => void (object instanceof Mesh && meshes.push(object)));
        const before = meshes.map(({ material }) => material);
        const changed = () => meshes.filter(({ material }, i) => material !== before[i]);
        expect(model.highlight("base_link")).toBe(model.object.links.base_link);
        expect(changed()).toHaveLength(1);
        // It has to be seen through the parts in front of it.
        expect((changed()[0]!.material as MeshBasicMaterial).depthTest).toBe(false);
        model.highlight("left_wheel");
        expect(changed()).toHaveLength(1);
        expect(model.highlight("nothing")).toBeNull();
        expect(changed()).toEqual([]);
    });

    it("replaces a mesh by its asset, and names the ones without", async () => {
        const text = `<robot name="r"><link name="a">
            <visual><geometry><mesh filename="package://p/plate.stl"/></geometry></visual>
            <visual><geometry><mesh filename="package://p/other.stl"/></geometry></visual>
            </link></robot>`;
        const plate = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
        plate.name = "plate";
        const model = await UrdfModel.load(text, (file) =>
            file.endsWith("plate.stl") ? Promise.resolve(plate) : null,
        );
        expect(model.object.getObjectByName("plate")).toBeInstanceOf(Mesh);
        expect([...model.missingMeshes]).toEqual(["package://p/other.stl"]);
        const broken = await UrdfModel.load(text, () => Promise.reject(new Error("no glTF")));
        expect(broken.problems.join()).toContain("no glTF");
    });

    it("loads a model with mistakes", async () => {
        const model = await load(fixture("robot-invalid.urdf").toString());
        expect(model.links.length).toBeGreaterThan(1);
        expect(model.problems.length).toBeGreaterThan(0);
    });
});

describe("loadGltf", () => {
    const encode = (json: object) =>
        new TextEncoder().encode(JSON.stringify(json)).buffer as ArrayBuffer;
    it("reads a converted model and turns it to Z up", async () => {
        const glb = fixture("plate.glb");
        const model = await loadGltf(new Uint8Array(glb).buffer);
        let meshes = 0;
        model.traverse((object) => void (object instanceof Mesh && meshes++));
        expect(meshes).toBeGreaterThan(0);
        expect(model.children[0]!.rotation.x).toBeCloseTo(Math.PI / 2);
    });
    it("loads nothing from elsewhere", async () => {
        const fetched = vi.fn();
        vi.stubGlobal("fetch", fetched);
        const buffers = [{ uri: "https://example.com/a.bin", byteLength: 4 }];
        const gltf = encode({ asset: { version: "2.0" }, buffers });
        await expect(loadGltf(gltf)).rejects.toThrow("https://example.com/a.bin");
        expect(fetched).not.toHaveBeenCalled();
    });
});

it("places SDF shapes along the chain of their poses", () => {
    const text = `<sdf><model name="m"><pose>1 0 0 0 0 1.5707963</pose><link name="l">
        <pose>1 0 0 0 0 0</pose><visual name="v"><pose>0 0 2 0 0 0</pose>
        <geometry><cylinder><radius>1</radius><length>4</length></cylinder></geometry>
        </visual></link></model></sdf>`;
    const [mesh] = sdfGroup(parseSdf(text)).children as Mesh[];
    expect(where(mesh!)).toEqual([1, 1, 2]);
    mesh!.geometry.computeBoundingBox();
    expect(mesh!.geometry.boundingBox!.max.z).toBeCloseTo(2);
});

describe("SceneController", () => {
    let scene: SceneController;
    const renderer = () => FakeRenderer.last!;
    const later = (ms = 1_000) => vi.advanceTimersByTime(ms);
    beforeEach(() => {
        vi.useFakeTimers();
        const container = document.createElement("div");
        Object.defineProperties(container, {
            clientWidth: { value: 800 },
            clientHeight: { value: 600 },
        });
        scene = new SceneController(container);
        later();
    });
    afterEach(() => {
        scene.dispose();
        vi.useRealTimers();
    });

    it("draws only after a change, and at most 30 times per second", () => {
        const before = scene.frames;
        later(10_000);
        expect(scene.frames).toBe(before);
        for (let i = 0; i < 1_000; ++i) {
            scene.invalidate();
            later(1);
        }
        expect(scene.frames - before).toBeGreaterThan(15);
        expect(scene.frames - before).toBeLessThanOrEqual(31);
    });

    it("moves the URDF to the odometry of the source that drives", async () => {
        const urdf = await UrdfModel.load(robotUrdf, () => null);
        scene.setUrdf(urdf);
        scene.update("live", storeAt(1, 2), null, true);
        scene.update("replay", storeAt(5, 6), null, false);
        expect(where(urdf.object.links.base_link!)).toEqual([1, 2, 0]);
        later();
        const arrows = ["live", "replay"].map((name) =>
            renderer()
                .layer(name)
                .children.find((child) => child.type === "Mesh")!,
        );
        expect(arrows.map(({ visible }) => visible)).toEqual([false, true]);
        expect(where(arrows[1]!)).toEqual([5, 6, 0]);
    });

    it("applies the TF of a replay, or keeps odometry fixed to compare it with live", async () => {
        const urdf = await UrdfModel.load(robotUrdf, () => null);
        const base = urdf.object.links.base_link!;
        scene.setUrdf(urdf);
        const tf = new TfTree();
        tf.set(transform("map", "odom", 10, 0));
        tf.set(transform("odom", "base_link", 1, 0));
        const update = () => {
            scene.update("replay", storeAt(1, 0), tf, true);
            scene.update("live", storeAt(1, 0), null, false);
            later();
        };
        update();
        expect(where(base)).toEqual([11, 0, 0]);
        expect(where(renderer().layer("replay"))).toEqual([10, 0, 0]);
        scene.setReference("odom");
        update();
        expect(where(base)).toEqual([1, 0, 0]);
        expect(where(renderer().layer("replay"))).toEqual(where(renderer().layer("live")));
        expect(where(renderer().layer("map"))).toEqual([-10, 0, 0]);
    });

    it("follows a marked link with the camera, and finds frames that only TF has", async () => {
        const urdf = await UrdfModel.load(robotUrdf, () => null);
        scene.setUrdf(urdf);
        scene.update("live", storeAt(0, 0), null, true);
        scene.highlight("left_wheel", null);
        expect(scene.highlightFound).toBe(true);
        later();
        const before = where(renderer().camera!);
        scene.update("live", storeAt(3, 0), null, true);
        later();
        const after = where(renderer().camera!);
        expect(after.map((value, i) => +(value - before[i]!).toFixed(3) + 0)).toEqual([3, 0, 0]);
        const tf = new TfTree();
        scene.highlight("laser", tf);
        expect(scene.highlightFound).toBe(false);
        tf.set(transform("base_link", "laser", 1));
        scene.update("live", storeAt(3, 0), tf, true);
        expect(scene.highlightFound).toBe(true);
        scene.highlight(null, tf);
        expect(scene.highlightFound).toBe(true);
    });

    it("grows a trace without losing points, and hides layers", () => {
        const store = new TelemetryStore();
        for (let i = 0; i < 3_000; ++i) store.trace.push(i, 0, 0);
        scene.update("live", store, null, true);
        scene.setVisible("live", false);
        later();
        const line = renderer()
            .layer("live")
            .children.find((child) => "isLineSegments2" in child) as unknown as Mesh & {
            geometry: { instanceCount: number };
        };
        expect(line.geometry.instanceCount).toBe(2_999);
        expect(line.geometry.boundingBox!.max.x).toBe(2_999);
        expect(renderer().layer("live").visible).toBe(false);
    });

    it("finds a region under the pointer, also when the map moves", () => {
        vi.spyOn(renderer().domElement, "getBoundingClientRect").mockReturnValue(
            new DOMRect(0, 0, 800, 600),
        );
        const wall = defectRegion(defect("d-1", "DOUBLE_WALL", 3, 1));
        const zone = zoneRegion({ ...riskZone, center: { x: -20, y: 4 } });
        scene.setRegions("defects", [wall], "d-1");
        scene.setRegions("zones", [zone], null);
        const tf = new TfTree();
        tf.set(transform("map", "odom", 10, 0, 1));
        const middle = () => scene.regionAt(400, 300)?.id;
        for (const reference of ["map", "odom"] as const) {
            scene.setReference(reference);
            scene.update("replay", storeAt(1, 0), tf, true);
            for (const mode of ["3d", "2d"] as const) {
                scene.setMode(mode);
                scene.lookAt(wall);
                expect(middle()).toBe("d-1");
                scene.lookAt(zone);
                expect(middle()).toBe("zone-1");
                expect(scene.regionAt(5, 595)).toBeNull();
            }
        }
        scene.setVisible("zones", false);
        expect(middle()).toBeUndefined();
        scene.setRegions("defects", [], null);
        later();
        expect(renderer().layer("defects").children).toEqual([]);
    });

    it("shows a higher risk with a stronger color", () => {
        const zones = [0.2, 0.9].map((riskScore, i) =>
            zoneRegion({ ...riskZone, id: `zone-${i}`, riskScore }),
        );
        scene.setRegions("zones", zones, null);
        later();
        const [low, high] = zones.map(
            ({ id }) =>
                (renderer().scene!.getObjectByName(id) as Mesh).material as MeshBasicMaterial,
        );
        expect(high!.opacity).toBeGreaterThan(low!.opacity);
        expect(high!.color.getHex()).toBe(low!.color.getHex());
    });

    it("refuses a map that the GPU cannot hold", () => {
        const info = {
            image: "a.pgm",
            resolution: 0.05,
            origin: [0, 0, 0] as [number, number, number],
            negate: false,
            occupiedThresh: 0.65,
            freeThresh: 0.25,
        };
        const image = { width: 5_000, height: 1, pixels: new Uint8Array(5_000) };
        expect(() => scene.setMap({ image, info })).toThrow("4096");
        scene.setMap({ image: { width: 2, height: 1, pixels: new Uint8Array(2) }, info });
        later();
        expect(renderer().layer("map").children).toHaveLength(1);
    });

    it("frees what is replaced, and everything at the end", async () => {
        const freed = vi.spyOn(BufferGeometry.prototype, "dispose");
        const texture = new Texture();
        const textureFreed = vi.spyOn(texture, "dispose");
        const model = new Group().add(
            new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ map: texture })),
        );
        scene.setModel(model);
        scene.setModel(null);
        expect([freed.mock.calls.length, textureFreed.mock.calls.length]).toEqual([1, 1]);
        scene.setUrdf(await UrdfModel.load(robotUrdf, () => null));
        scene.dispose();
        expect(freed.mock.calls.length).toBeGreaterThan(8);
        expect(renderer().disposed).toBe(true);
        const { frames } = scene;
        scene.invalidate();
        later();
        expect(scene.frames).toBe(frames);
    });
});
