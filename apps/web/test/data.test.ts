import { describe, expect, it } from "vitest";
import { defectRegion, locationRegion, regionAt, zoneRegion } from "../src/data/diagnostics.ts";
import { mapTexture, parseMapYaml, parsePgm, stem } from "../src/data/occupancy-map.ts";
import { metricsFromFrame, metricsOf, toPose } from "../src/data/odometry.ts";
import { parseSdf } from "../src/data/sdf.ts";
import { downsample, SeriesBuffer } from "../src/data/series.ts";
import { TelemetryStore } from "../src/data/telemetry-store.ts";
import { TfTree } from "../src/data/tf-tree.ts";
import { formatElapsed, formatValue, msToNs, nsToMs } from "../src/data/time.ts";
import { Trace } from "../src/data/trace.ts";
import { cleanUrdf } from "../src/data/urdf.ts";
import { abortReport, AMR, defect, fixture, odometry, riskZone, transform } from "./support.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("time", () => {
    it("keeps a microsecond of a current time in both directions", () => {
        expect(nsToMs("1798514410090260979")).toBeCloseTo(1_798_514_410_090.26, 2);
        expect(msToNs(1_798_514_410_090.26)).toBe("1798514410090260000");
        expect(nsToMs("5")).toBe(5e-6);
    });
    it("formats durations and values", () => {
        expect(formatElapsed(83_460)).toBe("1:23.4");
        expect(formatElapsed(-5)).toBe("0:00.0");
        expect([0.5, 12.345, 1e-5, null, NaN].map(formatValue)).toEqual([
            "0.500",
            "12.35",
            "1.00e-5",
            "—",
            "—",
        ]);
    });
});

describe("SeriesBuffer", () => {
    it("forgets the oldest samples at its capacity", () => {
        const buffer = new SeriesBuffer(2_000);
        for (let i = 0; i < 5_000; ++i) buffer.push(i, -i);
        expect(buffer.size).toBe(2_000);
        expect([buffer.time(0), buffer.value(1_999)]).toEqual([3_000, -4_999]);
        expect(buffer.lowerBound(3_500.5)).toBe(501);
    });
    it("stays in order when the clock of the server is set back", () => {
        const buffer = new SeriesBuffer();
        for (const ms of [10, 20, 5]) buffer.push(ms, ms);
        expect([0, 1, 2].map((i) => buffer.time(i))).toEqual([10, 20, 20]);
    });
});

describe("downsample", () => {
    it("keeps a single peak among many samples", () => {
        const buffer = new SeriesBuffer();
        for (let i = 0; i < 100_000; ++i) buffer.push(i, i === 43_210 ? 99 : 0);
        const { times, values } = downsample([buffer], 0, 100_000, 100);
        expect(times).toHaveLength(200);
        expect(values[0]!.filter((value) => value === 99)).toHaveLength(1);
        expect(Math.max(...values[0]!.map((value) => value ?? 0))).toBe(99);
        const at = times[values[0]!.indexOf(99)]!;
        expect(Math.abs(at - 43.21)).toBeLessThan(1);
    });
    it("breaks the line at a silence and at samples without a value", () => {
        const buffer = new SeriesBuffer();
        for (const ms of [0, 100, 200, 5_000, 5_100]) buffer.push(ms, 1);
        buffer.push(6_000, NaN);
        const [values] = downsample([buffer], 0, 10_000, 10).values;
        // Buckets of 1 s with two slots each.
        expect(values!.filter((value) => value !== undefined)).toEqual([1, null, 1, null]);
        expect([values![0], values![10], values![12]]).toEqual([1, 1, null]);
    });
    it("shares one time axis, also with a metric that has no samples yet", () => {
        const buffer = new SeriesBuffer();
        buffer.push(5, 1);
        const { times, values } = downsample([buffer, undefined], 0, 10, 4);
        expect(values.map((entry) => entry.length)).toEqual([times.length, times.length]);
        expect(values[1]!.every((value) => value === undefined)).toBe(true);
    });
});

describe("Trace", () => {
    it("thins out a long path but keeps its start and its end", () => {
        const trace = new Trace(64, 0.01);
        for (let i = 0; i < 1_000; ++i) trace.push(i, 0, 0);
        expect(trace.count).toBeLessThanOrEqual(64);
        expect(trace.positions[0]).toBe(0);
        expect(trace.positions[3 * (trace.count - 1)]).toBeGreaterThan(900);
    });
    it("leaves out a robot that stands still", () => {
        const trace = new Trace();
        for (let i = 0; i < 100; ++i) trace.push(1, 2, 0);
        expect(trace.count).toBe(1);
    });
});

describe("odometry", () => {
    it("derives the metrics of a feature from a replay frame", () => {
        const metrics = new Map(metricsFromFrame(odometry(2_000), "/odom", AMR));
        expect(metrics.get("position.x")).toBe(2);
        expect(metrics.get("amr-odom-x")).toBe(2);
        expect(metrics.get("amr-yaw-rate")).toBe(0.5);
        expect([...metrics.keys()].sort()).toEqual(
            metricsOf(AMR)
                .map(({ metric }) => metric)
                .sort(),
        );
        expect(new Map(metricsFromFrame(odometry(0), "/other", AMR)).has("amr-odom-x")).toBe(false);
    });
    it("shows no pose without x or y, and an upright one without an orientation", () => {
        const from = (values: Record<string, number>) => toPose((metric) => values[metric] ?? NaN);
        expect(from({ "position.x": 1 })).toBeNull();
        expect(from({ "position.x": 1, "position.y": 2 })).toEqual({
            position: [1, 2, 0],
            orientation: [0, 0, 0, 1],
        });
    });
    it("tells a sample without a value from no sample", () => {
        const store = new TelemetryStore();
        store.push("a", 1, NaN);
        expect([store.latest("a"), store.latest("b")]).toEqual([null, undefined]);
    });
});

describe("TfTree", () => {
    it("composes transforms and finds the way between two branches", () => {
        const tf = new TfTree();
        tf.set(transform("map", "odom", 1, 0, Math.PI / 2));
        tf.set(transform("odom", "/base_link", 2, 0));
        tf.set(transform("odom", "tag", 0, 3));
        const { root, matrix } = tf.pose("base_link")!;
        expect(root).toBe("map");
        expect([matrix.elements[12], matrix.elements[13]].map((v) => +v!.toFixed(6))).toEqual([
            1, 2,
        ]);
        const between = tf.relative("base_link", "tag")!;
        expect([between.elements[12], between.elements[13]].map((v) => +v!.toFixed(6))).toEqual([
            -2, 3,
        ]);
        expect(tf.pose("unknown")).toBeNull();
    });
    it("ends at a cycle", () => {
        const tf = new TfTree();
        tf.set(transform("a", "b"));
        tf.set(transform("b", "a"));
        expect(tf.pose("a")).toBeNull();
    });
});

describe("SLAM map", () => {
    const yaml = "image: maps/office.pgm\nresolution: 0.05\norigin: [-1, -2, 0.5]\nnegate: 0\n";
    it("reads the YAML of nav2_map_server", () => {
        expect(parseMapYaml(yaml)).toEqual({
            image: "maps/office.pgm",
            resolution: 0.05,
            origin: [-1, -2, 0.5],
            negate: false,
            occupiedThresh: 0.65,
            freeThresh: 0.25,
        });
        expect(() => parseMapYaml("image: a.pgm\nresolution: 0\n")).toThrow("resolution");
        expect(() => parseMapYaml("image: a.pgm\n")).toThrow("숫자");
    });
    it("reads text, 8 bit and 16 bit PGM, and refuses a cut one", () => {
        const text = parsePgm(bytes("P2\n# made by hand\n2 1\n255\n0 255\n"));
        expect([text.width, text.height, ...text.pixels]).toEqual([2, 1, 0, 255]);
        const head = bytes("P5 2 1 255\n");
        // The first pixel looks like a white space.
        expect([...parsePgm(Uint8Array.from([...head, 32, 7])).pixels]).toEqual([32, 7]);
        const wide = Uint8Array.from([...bytes("P5 1 1 65535\n"), 0xff, 0xff]);
        expect([...parsePgm(wide).pixels]).toEqual([255]);
        expect(() => parsePgm(Uint8Array.from([...head, 1]))).toThrow("끊겼");
        expect(() => parsePgm(bytes("P6 1 1 255\n..."))).toThrow("형식");
        expect(parsePgm(fixture("map.pgm")).width).toBeGreaterThan(0);
    });
    it("puts the first row at the top and tells free, occupied and unknown apart", () => {
        const image = { width: 1, height: 3, pixels: Uint8Array.from([0, 254, 205]) };
        const info = { ...parseMapYaml(yaml), freeThresh: 0.196 };
        const reds = (rgba: Uint8Array) => [rgba[8], rgba[4], rgba[0]];
        const [occupied, free, unknown] = reds(mapTexture(image, info));
        expect(new Set([occupied, free, unknown]).size).toBe(3);
        expect(occupied).toBeGreaterThan(200);
        expect(reds(mapTexture(image, { ...info, negate: true }))[1]).toBe(occupied);
        // The free_thresh of older map_saver versions takes its own unknown cells for free ones.
        const older = { ...info, freeThresh: 0.25 };
        expect(reds(mapTexture(image, older))).toEqual([occupied, free, unknown]);
        const drawn = { ...image, pixels: Uint8Array.from([0, 250, 205]) };
        expect(reds(mapTexture(drawn, older))).toEqual([occupied, free, free]);
    });
    it("compares file names without folder and extension", () => {
        expect(stem("package://robot/meshes/Plate.STEP")).toBe("plate");
    });
});

describe("regions", () => {
    const wall = defectRegion(defect("d-1", "DOUBLE_WALL", 2, 1));
    const zone = zoneRegion(riskZone);

    it("finds the smallest one at a point", () => {
        const at = (x: number, y: number) => regionAt([wall, zone], x, y)?.id;
        expect([at(2, 1), at(1.1, 1), at(2, 1.8)]).toEqual(["zone-1", "d-1", undefined]);
    });
    it("knows how large an uncertain position is, and that some are unknown", () => {
        expect(locationRegion(abortReport("abr-1"))).toMatchObject({ radiusM: 0.15, heat: null });
        expect(locationRegion(abortReport("abr-1", { location: null }))).toBeNull();
        const unclear = abortReport("abr-1", { rootCause: null });
        expect(locationRegion(unclear)!.title).toContain("원인 미확정");
    });
});

describe("SDF", () => {
    it("reads the primitives of the fixture", () => {
        const { items, skipped } = parseSdf(fixture("world.sdf").toString());
        expect(items.map(({ name, shape }) => [name, shape.type])).toEqual([
            ["ground/ground_link/plane_visual", "plane"],
            ["fixture_box/box_link/box_visual", "box"],
        ]);
        expect(items[1]!.poses[0]).toEqual([1, 0, 0.25, 0, 0, 0]);
        expect(skipped).toEqual([]);
    });
    it("names what it leaves out, and refuses wrong numbers and other files", () => {
        const model = (inner: string) =>
            `<sdf><include><uri>model://sun</uri></include><model name="m"><link name="l">${inner}</link></model></sdf>`;
        const { items, skipped } = parseSdf(
            model(
                `<pose degrees="true">0 0 0 0 0 180</pose><visual name="v"><geometry><mesh/></geometry></visual>
                 <visual name="s"><geometry><sphere><radius>2</radius></sphere></geometry>
                 <material><diffuse>1 0 0 1</diffuse></material></visual>`,
            ),
        );
        expect(skipped).toEqual(["include model://sun", "m/l/v: mesh"]);
        expect(items).toHaveLength(1);
        expect(items[0]!.color).toEqual([1, 0, 0]);
        expect(items[0]!.poses[1]![5]).toBeCloseTo(Math.PI);
        const broken =
            '<visual name="v"><geometry><box><size>1 x 1</size></box></geometry></visual>';
        expect(() => parseSdf(model(broken))).toThrow("숫자 3개");
        expect(() => parseSdf("<robot/>")).toThrow("SDF");
        expect(() => parseSdf("not xml")).toThrow("SDF");
    });
});

describe("cleanUrdf", () => {
    it("leaves a correct model as it is", () => {
        const { robot, problems } = cleanUrdf(fixture("robot.urdf").toString(), () => false);
        expect(problems).toEqual([]);
        expect(robot.querySelectorAll("joint")).toHaveLength(4);
    });
    it("makes one tree out of a model with a cycle, a missing link and loose parts", () => {
        const { robot, problems } = cleanUrdf(fixture("robot-invalid.urdf").toString(), () => true);
        expect(problems.join("\n")).toMatch(/missing_wheel[^]*순환[^]*이어져 있지 않습니다/);
        const links = [...robot.children].filter(({ tagName }) => tagName === "link");
        const children = [...robot.children]
            .filter(({ tagName }) => tagName === "joint")
            .map((joint) => joint.querySelector("child")!.getAttribute("link"));
        // A tree: every link but the root is the child of exactly one joint.
        expect(new Set(children).size).toBe(children.length);
        expect(children).toHaveLength(links.length - 1);
    });
    it("drops the scale only for a mesh that is replaced by a converted one", () => {
        const text = `<robot name="r"><link name="a"><visual><geometry>
            <mesh filename="a.stl" scale="0.001 0.001 0.001"/><mesh filename="b.stl" scale="2 2 2"/>
            </geometry></visual></link></robot>`;
        const { robot } = cleanUrdf(text, (file) => file === "a.stl");
        const scales = [...robot.querySelectorAll("mesh")].map((m) => m.getAttribute("scale"));
        expect(scales).toEqual([null, "2 2 2"]);
    });
    it("refuses what is not a URDF", () => {
        expect(() => cleanUrdf("<sdf/>", () => false)).toThrow("URDF");
        expect(() => cleanUrdf('<robot name="r"/>', () => false)).toThrow("링크");
    });
});
