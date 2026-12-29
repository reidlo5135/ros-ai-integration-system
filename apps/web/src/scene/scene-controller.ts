import {
    AmbientLight,
    AxesHelper,
    Box3,
    Color,
    ConeGeometry,
    DataTexture,
    DirectionalLight,
    GridHelper,
    Group,
    Matrix4,
    Mesh,
    MeshBasicMaterial,
    MeshStandardMaterial,
    NearestFilter,
    Object3D,
    OrthographicCamera,
    PerspectiveCamera,
    PlaneGeometry,
    Quaternion,
    Raycaster,
    Scene,
    SRGBColorSpace,
    Vector2,
    Vector3,
    WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { regionAt, type Region, type RegionLayer } from "../data/diagnostics.ts";
import type { GrayImage, MapInfo } from "../data/occupancy-map.ts";
import { mapTexture } from "../data/occupancy-map.ts";
import type { Pose } from "../data/odometry.ts";
import type { SdfWorld } from "../data/sdf.ts";
import type { TelemetryStore } from "../data/telemetry-store.ts";
import type { TfTree } from "../data/tf-tree.ts";
import type { Trace } from "../data/trace.ts";
import { disposeTree } from "./dispose.ts";
import { regionGroup } from "./region-group.ts";
import { sdfGroup } from "./sdf-group.ts";
import { TraceLine } from "./trace-line.ts";
import type { UrdfModel } from "./urdf-model.ts";

export const LIVE_COLOR = 0x338ced;
export const REPLAY_COLOR = 0xe76624;
const BACKGROUND = 0x191919;
const MIN_FRAME_MS = 1_000 / 30;
const MAX_PIXEL_RATIO = 2;

export type ViewMode = "3d" | "2d";
/** What does not move: the root of TF, usually the map, or the odometry. */
export type Reference = "map" | "odom";
export type Source = "live" | "replay";
export type LayerName =
    "grid" | "map" | "world" | "model" | "robot" | "live" | "replay" | "path" | RegionLayer;

/**
 * The three.js scene, without React. It draws only after something changed, at most 30 times per
 * second, and frees everything it took from the GPU in dispose(). x is east, z is up, in m.
 */
export class SceneController {
    readonly #renderer: WebGLRenderer;
    readonly #scene = new Scene();
    readonly #perspective = new PerspectiveCamera(50, 1, 0.05, 2_000);
    readonly #orthographic = new OrthographicCamera(-5, 5, 5, -5, -500, 1_000);
    readonly #controls: Record<ViewMode, OrbitControls>;
    readonly #observer: ResizeObserver;
    readonly #layers: Record<LayerName, Group>;
    readonly #markers: Record<Source, Mesh>;
    readonly #traces: Record<Source, TraceLine>;
    readonly #path: TraceLine;
    readonly #regions: Record<RegionLayer, Region[]> = { defects: [], zones: [] };
    readonly #frameAxes = new AxesHelper(0.6);
    #mode: ViewMode = "3d";
    #urdf: UrdfModel | null = null;
    #highlight: string | null = null;
    /** Where the marked frame was when the camera last looked at it. */
    #followed: Vector3 | null = null;
    #reference: Reference = "map";
    /** From the root of TF to the scene. */
    readonly #world = new Matrix4();
    #request = 0;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #lastFrameMs = -Infinity;
    #disposed = false;
    /** For tests, and to see that nothing is drawn without need. */
    frames = 0;

    constructor(private readonly container: HTMLElement) {
        this.#renderer = new WebGLRenderer({ antialias: true });
        this.#renderer.outputColorSpace = SRGBColorSpace;
        this.#renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
        container.append(this.#renderer.domElement);

        this.#scene.background = new Color(BACKGROUND);
        const sun = new DirectionalLight(0xffffff, 1.7);
        sun.position.set(4, -6, 10);
        this.#scene.add(new AmbientLight(0xffffff, 0.9), sun);
        const layer = (name: LayerName) => {
            const group = new Group();
            group.name = name;
            this.#scene.add(group);
            return group;
        };
        this.#layers = {
            grid: layer("grid"),
            map: layer("map"),
            world: layer("world"),
            model: layer("model"),
            robot: layer("robot"),
            live: layer("live"),
            replay: layer("replay"),
            path: layer("path"),
            defects: layer("defects"),
            zones: layer("zones"),
        };
        const grid = new GridHelper(100, 100, 0x4a4a4a, 0x2a2a2a);
        grid.rotation.x = Math.PI / 2;
        grid.position.z = -0.005;
        this.#layers.grid.add(grid, new AxesHelper(1));

        this.#markers = { live: marker(LIVE_COLOR), replay: marker(REPLAY_COLOR) };
        this.#traces = {
            live: new TraceLine(LIVE_COLOR),
            replay: new TraceLine(REPLAY_COLOR),
        };
        this.#path = new TraceLine(REPLAY_COLOR, 0.4);
        for (const source of ["live", "replay"] as const) {
            this.#layers[source].add(this.#markers[source], this.#traces[source]);
        }
        this.#layers.path.add(this.#path);
        this.#frameAxes.visible = false;
        this.#scene.add(this.#frameAxes);

        this.#perspective.up.set(0, 0, 1);
        this.#perspective.position.set(-4, -5, 4);
        this.#orthographic.up.set(0, 1, 0);
        this.#orthographic.position.set(0, 0, 100);
        this.#controls = {
            "3d": new OrbitControls(this.#perspective, this.#renderer.domElement),
            "2d": new OrbitControls(this.#orthographic, this.#renderer.domElement),
        };
        this.#controls["2d"].enableRotate = false;
        this.#controls["2d"].screenSpacePanning = true;
        for (const controls of Object.values(this.#controls)) {
            controls.addEventListener("change", this.invalidate);
        }
        this.setMode("3d");
        this.#observer = new ResizeObserver(() => this.#resize());
        this.#observer.observe(container);
        this.#resize();
    }

    /** Asks for a new frame. Any number of calls gives one. */
    readonly invalidate = (): void => {
        if (this.#disposed || this.#request !== 0 || this.#timer !== undefined) return;
        const wait = this.#lastFrameMs + MIN_FRAME_MS - performance.now();
        const request = () => {
            this.#timer = undefined;
            this.#request = requestAnimationFrame(() => this.#draw());
        };
        if (wait > 0) this.#timer = setTimeout(request, wait);
        else request();
    };

    setMode(mode: ViewMode): void {
        this.#mode = mode;
        this.#controls["3d"].enabled = mode === "3d";
        this.#controls["2d"].enabled = mode === "2d";
        this.invalidate();
    }

    setVisible(name: LayerName, visible: boolean): void {
        this.#layers[name].visible = visible;
        this.invalidate();
    }

    setMap(map: { image: GrayImage; info: MapInfo } | null): void {
        this.#clear("map");
        if (map) {
            const { width, height } = map.image;
            const limit = this.#renderer.capabilities.maxTextureSize;
            if (Math.max(width, height) > limit) {
                throw new Error(`지도가 이 GPU의 최대 크기 ${limit} px보다 큽니다`);
            }
            const texture = new DataTexture(mapTexture(map.image, map.info), width, height);
            texture.colorSpace = SRGBColorSpace;
            texture.magFilter = NearestFilter;
            texture.generateMipmaps = false;
            texture.needsUpdate = true;
            const [w, h] = [width * map.info.resolution, height * map.info.resolution];
            const plane = new Mesh(
                new PlaneGeometry(w, h).translate(w / 2, h / 2, 0),
                new MeshBasicMaterial({ map: texture }),
            );
            const [x, y, yaw] = map.info.origin;
            plane.position.set(x, y, -0.01);
            plane.rotation.z = yaw;
            this.#layers.map.add(plane);
        }
        this.invalidate();
    }

    setWorld(world: SdfWorld | null): void {
        this.#clear("world");
        if (world) this.#layers.world.add(sdfGroup(world));
        this.invalidate();
    }

    setModel(model: Object3D | null): void {
        this.#clear("model");
        if (model) this.#layers.model.add(model);
        this.invalidate();
    }

    setUrdf(urdf: UrdfModel | null): void {
        this.#urdf?.dispose();
        this.#urdf = urdf;
        if (urdf) this.#layers.robot.add(urdf.object);
        this.invalidate();
    }

    setRegions(layer: RegionLayer, regions: Region[], selectedId: string | null): void {
        this.#clear(layer);
        this.#regions[layer] = regions;
        if (regions.length > 0) this.#layers[layer].add(regionGroup(regions, selectedId));
        this.invalidate();
    }

    /** The region at a point of the page, if its layer is shown. */
    regionAt(clientX: number, clientY: number): Region | null {
        const { left, top, width, height } = this.#renderer.domElement.getBoundingClientRect();
        const camera = this.#mode === "3d" ? this.#perspective : this.#orthographic;
        camera.updateMatrixWorld();
        const caster = new Raycaster();
        const [x, y] = [(clientX - left) / width, (clientY - top) / height];
        caster.setFromCamera(new Vector2(2 * x - 1, 1 - 2 * y), camera);
        const { origin, direction } = caster.ray.applyMatrix4(this.#world.clone().invert());
        const distance = -origin.z / direction.z;
        if (!(distance > 0) || !Number.isFinite(distance)) return null;
        const point = origin.addScaledVector(direction, distance);
        const shown = (["defects", "zones"] as const).filter((name) => this.#layers[name].visible);
        return regionAt(
            shown.flatMap((name) => this.#regions[name]),
            point.x,
            point.y,
        );
    }

    lookAt({ center, radiusM }: Region): void {
        const point = new Vector3(...center, 0).applyMatrix4(this.#world);
        this.#moveTo(point, Math.max(1.5, 2 * radiusM));
        this.invalidate();
    }

    setPath(path: Trace): void {
        this.#path.set(path);
        this.invalidate();
    }

    /**
     * The frame that stays fixed. Live data comes without TF, so only in the odometry frame can both
     * traces be compared; the map then moves instead.
     */
    setReference(reference: Reference): void {
        this.#reference = reference;
    }

    /**
     * Shows where a source says the robot is. The one that drives also moves the URDF, and has to
     * come first; the other one keeps an arrow for comparison.
     */
    update(source: Source, store: TelemetryStore, tf: TfTree | null, drives: boolean): void {
        const { pose, trace, frameId, childFrameId } = store;
        const inTf = tf?.pose(frameId)?.matrix ?? null;
        if (drives) {
            this.#world.identity();
            if (this.#reference === "odom" && inTf) this.#world.copy(inTf).invert();
            for (const name of ["map", "world", "defects", "zones"] as const) {
                setMatrix(this.#layers[name], this.#world);
            }
        }
        // Without TF the odometry is taken for the fixed frame, whichever that is.
        const odom = inTf?.premultiply(this.#world) ?? new Matrix4();
        setMatrix(this.#layers[source], odom);
        if (source === "replay") setMatrix(this.#layers.path, odom);
        this.#traces[source].set(trace);
        const arrow = this.#markers[source];
        arrow.visible = pose !== null && !(drives && this.#urdf);
        if (pose) {
            arrow.position.set(...pose.position);
            arrow.quaternion.set(...pose.orientation).normalize();
        }
        if (drives && this.#urdf) {
            this.#urdf.applyTf(tf);
            const known = this.#urdf.links.find((link) => tf?.has(link));
            const link = known === undefined ? null : tf!.pose(known);
            if (known !== undefined && link) {
                this.#urdf.place(known, link.matrix.premultiply(this.#world));
            } else {
                const base = this.#urdf.links.includes(childFrameId)
                    ? childFrameId
                    : this.#urdf.root;
                this.#urdf.place(base, odom.multiply(toMatrix(pose)));
            }
        }
        if (drives) this.#follow(tf);
        this.invalidate();
    }

    /** False as long as neither the URDF nor TF has what is marked. TF can still bring it. */
    get highlightFound(): boolean {
        return this.#highlight === null || this.#frameAxes.visible;
    }

    /** Marks a link of the URDF, or a frame that only TF has. */
    highlight(name: string | null, tf: TfTree | null): void {
        this.#highlight = name;
        this.#followed = null;
        const link = this.#urdf?.highlight(name) ?? null;
        if (this.#showFrame(tf)) {
            const center = this.#frameAxes.position.clone();
            this.#moveTo(center, link ? Math.max(0.8, 2 * radiusOf(link)) : 1);
            this.#followed = center;
        }
        this.invalidate();
    }

    /** Shows everything that is visible, or the part around the robot if there is only that. */
    fit(): void {
        this.#scene.updateMatrixWorld(true);
        const box = new Box3();
        const part = new Box3();
        for (const [name, layer] of Object.entries(this.#layers)) {
            if (name === "grid" || !layer.visible) continue;
            layer.traverseVisible((object) => {
                const { geometry } = object as Partial<Mesh>;
                if (!geometry) return;
                if (geometry.boundingBox === null) geometry.computeBoundingBox();
                box.union(part.copy(geometry.boundingBox!).applyMatrix4(object.matrixWorld));
            });
        }
        if (box.isEmpty() || !Number.isFinite(box.min.x + box.max.x)) return;
        const size = box.getSize(new Vector3()).length();
        this.#moveTo(box.getCenter(new Vector3()), Math.max(1, size / 2));
        this.invalidate();
    }

    dispose(): void {
        this.#disposed = true;
        cancelAnimationFrame(this.#request);
        clearTimeout(this.#timer);
        this.#observer.disconnect();
        for (const controls of Object.values(this.#controls)) controls.dispose();
        this.setUrdf(null);
        disposeTree(this.#scene);
        this.#renderer.dispose();
        this.#renderer.forceContextLoss(); // browsers allow only a few contexts at a time
        this.#renderer.domElement.remove();
    }

    /** What three.js keeps on the GPU. */
    memory(): { geometries: number; textures: number } {
        const { geometries, textures } = this.#renderer.info.memory;
        return { geometries, textures };
    }

    #showFrame(tf: TfTree | null): boolean {
        const name = this.#highlight;
        const link = name === null ? undefined : this.#urdf?.object.links[name];
        link?.updateWorldMatrix(true, false);
        const matrix =
            link?.matrixWorld ??
            (name === null ? undefined : tf?.pose(name)?.matrix.premultiply(this.#world));
        this.#frameAxes.visible = matrix !== undefined;
        if (matrix) setMatrix(this.#frameAxes, matrix);
        return matrix !== undefined;
    }

    /** Keeps what is marked where it is on the screen while the robot moves. */
    #follow(tf: TfTree | null): void {
        if (!this.#showFrame(tf) || !this.#followed) return;
        const step = this.#frameAxes.position.clone().sub(this.#followed);
        this.#followed.add(step);
        this.#perspective.position.add(step);
        this.#controls["3d"].target.add(step);
        step.z = 0;
        this.#orthographic.position.add(step);
        this.#controls["2d"].target.add(step);
        for (const controls of Object.values(this.#controls)) controls.update();
    }

    #moveTo(center: Vector3, radius: number): void {
        const { target } = this.#controls["3d"];
        const direction = this.#perspective.position.clone().sub(target).normalize();
        this.#perspective.position.copy(center).addScaledVector(direction, 2.6 * radius);
        target.copy(center);
        this.#controls["2d"].target.set(center.x, center.y, 0);
        this.#orthographic.position.set(center.x, center.y, 100);
        const { top, bottom, left, right } = this.#orthographic;
        this.#orthographic.zoom = Math.min(top - bottom, right - left) / (2.2 * radius);
        this.#orthographic.updateProjectionMatrix();
        for (const controls of Object.values(this.#controls)) controls.update();
    }

    #clear(name: LayerName): void {
        for (const child of [...this.#layers[name].children]) disposeTree(child);
    }

    #resize(): void {
        const { clientWidth: width, clientHeight: height } = this.container;
        if (width === 0 || height === 0) return;
        this.#renderer.setSize(width, height);
        this.#perspective.aspect = width / height;
        this.#perspective.updateProjectionMatrix();
        const half = 5;
        Object.assign(this.#orthographic, {
            left: (-half * width) / height,
            right: (half * width) / height,
        });
        this.#orthographic.updateProjectionMatrix();
        this.invalidate();
    }

    #draw(): void {
        this.#request = 0;
        this.#lastFrameMs = performance.now();
        this.frames += 1;
        this.#renderer.render(
            this.#scene,
            this.#mode === "3d" ? this.#perspective : this.#orthographic,
        );
    }
}

function toMatrix(pose: Pose | null): Matrix4 {
    if (!pose) return new Matrix4();
    return new Matrix4().compose(
        new Vector3(...pose.position),
        new Quaternion(...pose.orientation).normalize(),
        new Vector3(1, 1, 1),
    );
}

function radiusOf(object: Object3D): number {
    const box = new Box3();
    for (const child of object.children) if (!("isURDFJoint" in child)) box.expandByObject(child);
    return box.isEmpty() ? 0 : box.getSize(new Vector3()).length() / 2;
}

/** An arrow head that points along x, flat enough to read the heading from above. */
function marker(color: number): Mesh {
    const geometry = new ConeGeometry(0.18, 0.5, 4).rotateZ(-Math.PI / 2).scale(1, 1, 0.5);
    const mesh = new Mesh(geometry, new MeshStandardMaterial({ color, roughness: 0.6 }));
    mesh.visible = false;
    return mesh;
}

function setMatrix(object: Object3D, matrix: Matrix4): void {
    matrix.decompose(object.position, object.quaternion, new Vector3());
}
