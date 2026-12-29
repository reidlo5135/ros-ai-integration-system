import type { Asset } from "@rais/contracts";
import { useEffect, useRef, useState } from "react";
import { assetContent, messageOf } from "../api/client.ts";
import type { Region, RegionLayer } from "../data/diagnostics.ts";
import { parseMapYaml, parsePgm, stem, type GrayImage } from "../data/occupancy-map.ts";
import { parseSdf } from "../data/sdf.ts";
import type { LiveFeed } from "../feeds/live-feed.ts";
import type { ReplayFeed } from "../feeds/replay-feed.ts";
import { useTicker } from "../hooks/use-ticker.ts";
import { loadGltf } from "../scene/gltf.ts";
import {
    SceneController,
    type LayerName,
    type Reference,
    type ViewMode,
} from "../scene/scene-controller.ts";
import { UrdfModel } from "../scene/urdf-model.ts";
import type { Selection } from "./asset-panel.tsx";
import type { Mode } from "./global-bar.tsx";
import { Empty, ErrorText } from "./ui.tsx";

const LAYERS: { name: LayerName; label: string; color?: string }[] = [
    { name: "live", label: "Live 궤적", color: "#338ced" },
    { name: "replay", label: "Replay 궤적", color: "#e76624" },
    { name: "path", label: "기록 전체 경로", color: "#75401f" },
    { name: "robot", label: "URDF" },
    { name: "model", label: "glTF" },
    { name: "map", label: "SLAM Map" },
    {
        name: "defects",
        label: "SLAM 결함 (주의·오류)",
        color: "linear-gradient(90deg, #fbb315 50%, #dc3c3d 50%)",
    },
    {
        name: "zones",
        label: "위험 구역 (낮음–높음)",
        color: "linear-gradient(90deg, #332f45, #9887ef)",
    },
    { name: "world", label: "SDF" },
    { name: "grid", label: "격자" },
];
const UPDATE_MS = 50;
/** A press that moves further than this turns the view and selects nothing. */
const CLICK_PX = 4;
/** Room for the tooltip at the right edge. */
const TOOLTIP_PX = 280;

type AssetSlot = "urdf" | "gltf" | "map" | "world";
interface Note {
    error?: string;
    details?: string[];
}

export function Viewport(props: {
    mode: Mode;
    live: LiveFeed;
    replay: ReplayFeed;
    assets: Asset[];
    selection: Selection;
    highlight: string | null;
    onHighlightResult: (found: boolean) => void;
    regions: Record<RegionLayer, Region[]>;
    /** The region to mark and to look at. */
    focus: string | null;
    onRegion: (region: Region) => void;
    children?: React.ReactNode;
}) {
    const { mode, live, replay, assets, selection, highlight, onHighlightResult } = props;
    const { regions, focus } = props;
    const host = useRef<HTMLDivElement>(null);
    const [scene, setScene] = useState<SceneController | null>(null);
    const [webglError, setWebglError] = useState<string | null>(null);
    const [view, setView] = useState<ViewMode>("3d");
    const [reference, setReference] = useState<Reference>("map");
    const [hidden, setHidden] = useState<ReadonlySet<LayerName>>(new Set());
    const [notes, setNotes] = useState<Partial<Record<AssetSlot, Note>>>({});
    /** Counts loaded models, because a new one has to be placed and marked again. */
    const [models, setModels] = useState(0);
    const drawn = useRef("");
    const pressed = useRef<{ x: number; y: number } | null>(null);
    const [pointed, setPointed] = useState<{ region: Region; x: number; y: number } | null>(null);

    useEffect(() => {
        let controller: SceneController;
        try {
            controller = new SceneController(host.current!);
        } catch (error) {
            setWebglError(messageOf(error));
            return;
        }
        setScene(controller);
        return () => {
            controller.dispose();
            setScene(null);
        };
    }, []);

    /** Loads what a slot shows. A newer selection wins over one that is still loading. */
    const useSlot = (
        slot: AssetSlot,
        key: string | null,
        load: (controller: SceneController, signal: AbortSignal) => Promise<Note>,
        clear: (controller: SceneController) => void,
    ) =>
        useEffect(() => {
            if (!scene) return;
            setNotes((old) => ({ ...old, [slot]: undefined }));
            if (key === null) return clear(scene);
            const abort = new AbortController();
            load(scene, abort.signal).then(
                (note) => {
                    if (abort.signal.aborted) return;
                    setNotes((old) => ({ ...old, [slot]: note }));
                    setModels((count) => count + 1);
                    scene.fit();
                },
                (error: unknown) => {
                    if (abort.signal.aborted) return;
                    clear(scene);
                    setNotes((old) => ({ ...old, [slot]: { error: messageOf(error) } }));
                },
            );
            return () => abort.abort();
        }, [scene, key]);

    // The meshes of a URDF are other assets, so it has to be loaded again when they change.
    const meshIds = assets.flatMap(({ id, kind }) => (kind === "gltf" ? id : [])).join();
    useSlot(
        "urdf",
        selection.urdf ? `${selection.urdf} ${meshIds}` : null,
        async (controller, signal) => {
            const text = new TextDecoder().decode(await assetContent(selection.urdf!, signal));
            const model = await UrdfModel.load(text, (file) => {
                const asset = assets.find(
                    ({ kind, fileName }) => kind === "gltf" && stem(fileName) === stem(file),
                );
                return asset ? assetContent(asset.id, signal).then(loadGltf) : null;
            });
            if (signal.aborted) {
                model.dispose();
                return {};
            }
            controller.setUrdf(model);
            const missing = [...model.missingMeshes].map((file) => `메시 glTF 없음: ${file}`);
            return { details: [...model.problems, ...missing] };
        },
        (controller) => controller.setUrdf(null),
    );
    useSlot(
        "gltf",
        selection.gltf ?? null,
        async (controller, signal) => {
            const model = await loadGltf(await assetContent(selection.gltf!, signal));
            if (!signal.aborted) controller.setModel(model);
            return {};
        },
        (controller) => controller.setModel(null),
    );
    const mapKey = selection.slam_map_yaml
        ? `${selection.slam_map_yaml} ${selection.slam_map_image ?? ""} ${assets.length}`
        : null;
    useSlot(
        "map",
        mapKey,
        async (controller, signal) => {
            const yaml = await assetContent(selection.slam_map_yaml!, signal);
            const info = parseMapYaml(new TextDecoder().decode(yaml));
            // The image that the YAML names comes first. One that was chosen by hand is a fallback.
            const images = assets.filter(({ kind }) => kind === "slam_map_image");
            const asset =
                images.findLast(({ fileName }) => fileName === info.image.split("/").at(-1)) ??
                images.find(({ id }) => id === selection.slam_map_image);
            if (!asset) throw new Error(`지도 이미지 ${info.image}을(를) 추가하세요`);
            const image = await decodeImage(await assetContent(asset.id, signal));
            if (!signal.aborted) controller.setMap({ image, info });
            return {};
        },
        (controller) => controller.setMap(null),
    );
    useSlot(
        "world",
        selection.gazebo_sdf ?? null,
        async (controller, signal) => {
            const text = await assetContent(selection.gazebo_sdf!, signal);
            const world = parseSdf(new TextDecoder().decode(text));
            if (!signal.aborted) controller.setWorld(world);
            return { details: world.skipped.map((entry) => `표시하지 않음: ${entry}`) };
        },
        (controller) => controller.setWorld(null),
    );

    useTicker(() => {
        if (!scene) return;
        const state = [
            mode,
            live.store.version,
            replay.store.version,
            replay.tf.version,
            replay.pathVersion,
            models,
            reference,
        ].join();
        if (drawn.current === state) return;
        const isFirst = !drawn.current.startsWith(mode);
        drawn.current = state;
        scene.setReference(reference);
        const updateLive = () => scene.update("live", live.store, null, mode === "live");
        if (mode === "live") updateLive();
        scene.update("replay", replay.store, replay.tf, mode === "replay");
        if (mode === "replay") updateLive();
        scene.setPath(replay.path);
        if (isFirst) scene.fit();
        onHighlightResult(scene.highlightFound);
    }, UPDATE_MS);

    useEffect(() => scene?.setMode(view), [scene, view]);
    useEffect(() => {
        for (const { name } of LAYERS) scene?.setVisible(name, !hidden.has(name));
    }, [scene, hidden]);
    useEffect(() => {
        if (!scene) return;
        scene.highlight(highlight, mode === "replay" ? replay.tf : null);
        onHighlightResult(scene.highlightFound);
    }, [scene, highlight, mode, models, replay, onHighlightResult]);

    useEffect(() => scene?.setRegions("defects", regions.defects, focus), [scene, regions, focus]);
    useEffect(() => scene?.setRegions("zones", regions.zones, focus), [scene, regions, focus]);
    const looked = useRef<string | null>(null);
    useEffect(() => {
        if (!scene) return;
        // New data must not move the camera again.
        const region = [...regions.defects, ...regions.zones].find(({ id }) => id === focus);
        if (region && looked.current !== focus) scene.lookAt(region);
        looked.current = region ? focus : null;
    }, [scene, regions, focus]);

    const point = ({ clientX, clientY, buttons }: React.PointerEvent) => {
        const region = buttons === 0 ? scene?.regionAt(clientX, clientY) : null;
        if (!region) return setPointed(null);
        const { left, top, width } = host.current!.getBoundingClientRect();
        const x = Math.min(clientX - left, width - TOOLTIP_PX);
        setPointed({ region, x, y: clientY - top });
    };
    const click = ({ clientX: x, clientY: y }: React.MouseEvent) => {
        const from = pressed.current;
        if (!from || Math.hypot(x - from.x, y - from.y) > CLICK_PX) return;
        const region = scene?.regionAt(x, y);
        if (!region) return;
        setPointed(null); // the view moves away from under the pointer
        props.onRegion(region);
    };

    const toggle = (name: LayerName) => {
        const next = new Set(hidden);
        if (!next.delete(name)) next.add(name);
        setHidden(next);
    };
    const shownNotes = Object.values(notes).filter((note) => note !== undefined);
    const details = shownNotes.flatMap((note) => note.details ?? []);
    return (
        <section className="viewport" aria-label="디지털 트윈">
            <div
                className={`viewport-canvas ${pointed ? "pointed" : ""}`}
                ref={host}
                onPointerMove={point}
                onPointerLeave={() => setPointed(null)}
                onPointerDownCapture={({ clientX: x, clientY: y }) => (pressed.current = { x, y })}
                onClick={click}
            />
            {pointed && (
                <div
                    className="tooltip"
                    role="tooltip"
                    style={{ left: pointed.x + 14, top: pointed.y + 14 }}
                >
                    <b>{pointed.region.title}</b>
                    <br />
                    {pointed.region.detail}
                </div>
            )}
            {webglError && <Empty>이 브라우저에서 WebGL을 사용할 수 없습니다: {webglError}</Empty>}
            <div className="viewport-tools">
                <div className="segmented" role="group" aria-label="보기">
                    {(["3d", "2d"] as const).map((value) => (
                        <button
                            key={value}
                            type="button"
                            aria-pressed={view === value}
                            onClick={() => setView(value)}
                        >
                            {value.toUpperCase()}
                        </button>
                    ))}
                </div>
                <button type="button" onClick={() => scene?.fit()}>
                    전체 보기
                </button>
                {mode === "replay" && (
                    <label title="Live 샘플에는 TF가 없습니다. 두 궤적을 비교하려면 odom을 고르세요.">
                        기준
                        <select
                            value={reference}
                            onChange={(event) => setReference(event.target.value as Reference)}
                        >
                            <option value="map">map (TF 적용)</option>
                            <option value="odom">odom (Live 비교)</option>
                        </select>
                    </label>
                )}
            </div>
            <div className="layers" role="group" aria-label="레이어">
                {LAYERS.map(({ name, label, color }) => (
                    <label key={name} className="check">
                        <input
                            type="checkbox"
                            checked={!hidden.has(name)}
                            onChange={() => toggle(name)}
                        />
                        {color && (
                            <span
                                className="key"
                                style={{ background: color }}
                                aria-hidden="true"
                            />
                        )}
                        {label}
                    </label>
                ))}
            </div>
            <div className="viewport-notes">
                {shownNotes.map(({ error }, i) => (
                    <ErrorText key={i}>{error}</ErrorText>
                ))}
                {details.length > 0 && (
                    <details>
                        <summary>▲ 모델 참고 사항 {details.length}건</summary>
                        <ul className="notes">
                            {details.map((detail, i) => (
                                <li key={i}>{detail}</li>
                            ))}
                        </ul>
                    </details>
                )}
            </div>
            <div className="viewport-overlay">{props.children}</div>
        </section>
    );
}

async function decodeImage(content: ArrayBuffer): Promise<GrayImage> {
    const bytes = new Uint8Array(content);
    if (bytes[0] === 0x50) return parsePgm(bytes); // "P"
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const { data } = context.getImageData(0, 0, width, height);
    const pixels = new Uint8Array(width * height);
    for (let i = 0; i < pixels.length; ++i) {
        pixels[i] = (data[4 * i]! + data[4 * i + 1]! + data[4 * i + 2]!) / 3;
    }
    return { width, height, pixels };
}
