import type { Asset, AssetKind, StudioRestResponse } from "@rais/contracts";
import { useState } from "react";
import { api, messageOf, uploadAsset } from "../api/client.ts";
import { usePolling } from "../hooks/use-polling.ts";
import { Badge, Empty, ErrorText, type Tone } from "./ui.tsx";

type Job = StudioRestResponse<"getJob">;

export const ASSET_KINDS: Record<AssetKind, string> = {
    urdf: "URDF",
    step: "STEP",
    gltf: "glTF",
    slam_map_yaml: "SLAM Map YAML",
    slam_map_image: "SLAM Map 이미지",
    gazebo_sdf: "Gazebo SDF",
};

/** The one asset of each kind that the viewport shows. */
export type Selection = Partial<Record<AssetKind, string>>;

const EXTENSIONS: [RegExp, AssetKind][] = [
    [/\.(urdf|xml)$/i, "urdf"],
    [/\.(step|stp)$/i, "step"],
    [/\.(gltf|glb)$/i, "gltf"],
    [/\.ya?ml$/i, "slam_map_yaml"],
    [/\.(pgm|png)$/i, "slam_map_image"],
    [/\.(sdf|world)$/i, "gazebo_sdf"],
];
export const guessKind = (fileName: string): AssetKind | null =>
    EXTENSIONS.find(([pattern]) => pattern.test(fileName))?.[1] ?? null;

const JOB_STATES: Record<Job["state"], [Tone, string]> = {
    QUEUED: ["info", "변환 대기"],
    RUNNING: ["info", "변환 중"],
    SUCCEEDED: ["good", "변환 완료"],
    FAILED: ["critical", "변환 실패"],
    CANCELLED: ["muted", "변환 취소"],
};
const formatSize = (bytes: number) =>
    bytes < 1_000_000 ? `${Math.ceil(bytes / 1_000)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

export function AssetPanel(props: {
    assets: Asset[] | undefined;
    error: string | null;
    onChanged: () => void;
    selection: Selection;
    onSelect: (kind: AssetKind, id: string | null) => void;
}) {
    const { assets, selection, onSelect } = props;
    const [failure, setFailure] = useState<string | null>(null);
    const [uploading, setUploading] = useState(false);

    const upload = async (files: File[]) => {
        setUploading(true);
        setFailure(null);
        try {
            for (const file of files) {
                const kind = guessKind(file.name);
                if (!kind) throw new Error(`${file.name}: 지원하지 않는 확장자입니다`);
                const asset = await uploadAsset(kind, file);
                if (kind !== "step") onSelect(kind, asset.id);
            }
        } catch (error) {
            setFailure(messageOf(error));
        } finally {
            setUploading(false);
            props.onChanged();
        }
    };
    const remove = async ({ id, kind }: Asset) => {
        setFailure(null);
        try {
            await api("deleteAsset", { params: { assetId: id } });
            if (selection[kind] === id) onSelect(kind, null);
        } catch (error) {
            setFailure(messageOf(error));
        }
        props.onChanged();
    };
    return (
        <>
            <label className="upload">
                {uploading ? "업로드 중…" : "파일 추가"}
                <input
                    type="file"
                    multiple
                    disabled={uploading}
                    accept=".urdf,.xml,.step,.stp,.gltf,.glb,.yaml,.yml,.pgm,.png,.sdf,.world"
                    onChange={(event) => {
                        const files = [...(event.target.files ?? [])];
                        event.target.value = ""; // the same file can be chosen again
                        if (files.length > 0) void upload(files);
                    }}
                />
            </label>
            <ErrorText>{failure ?? props.error}</ErrorText>
            {assets?.length === 0 && (
                <Empty>URDF, STEP, glTF, SLAM Map(YAML과 PGM/PNG), SDF 파일을 추가하세요.</Empty>
            )}
            {(Object.keys(ASSET_KINDS) as AssetKind[]).map((kind) => {
                const items = (assets ?? []).filter((asset) => asset.kind === kind);
                if (items.length === 0) return null;
                return (
                    <section key={kind} className="asset-group" aria-label={ASSET_KINDS[kind]}>
                        <h3>{ASSET_KINDS[kind]}</h3>
                        <ul className="list">
                            {items.map((asset) => (
                                <li key={asset.id} className="asset">
                                    <span className="asset-name" title={asset.id}>
                                        {asset.fileName}{" "}
                                        <small>{formatSize(asset.sizeBytes)}</small>
                                    </span>
                                    {kind === "step" ? (
                                        <Conversion
                                            asset={asset}
                                            onDone={(outputId) => {
                                                onSelect("gltf", outputId);
                                                props.onChanged();
                                            }}
                                        />
                                    ) : (
                                        <button
                                            type="button"
                                            aria-pressed={selection[kind] === asset.id}
                                            onClick={() =>
                                                onSelect(
                                                    kind,
                                                    selection[kind] === asset.id ? null : asset.id,
                                                )
                                            }
                                        >
                                            {selection[kind] === asset.id ? "숨기기" : "보기"}
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="quiet"
                                        aria-label={`${asset.fileName} 삭제`}
                                        onClick={() => {
                                            if (confirm(`${asset.fileName}을(를) 삭제할까요?`)) {
                                                void remove(asset);
                                            }
                                        }}
                                    >
                                        삭제
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </section>
                );
            })}
        </>
    );
}

const isOpen = (job: Job | null) => job?.state === "QUEUED" || job?.state === "RUNNING";

function Conversion({ asset, onDone }: { asset: Asset; onDone: (outputId: string) => void }) {
    const [job, setJob] = useState<Job | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const act = async (work: () => Promise<Job>) => {
        setFailure(null);
        try {
            setJob(await work());
        } catch (error) {
            setFailure(messageOf(error));
        }
    };
    const { error } = usePolling(
        job && isOpen(job) ? job.id : null,
        async (signal) => {
            const next = await api("getJob", { params: { jobId: job!.id } }, { signal });
            if (signal.aborted) return;
            setJob(next);
            if (next.state === "SUCCEEDED" && next.outputAssetId) onDone(next.outputAssetId);
        },
        700,
    );
    const start = () =>
        act(() => api("convertAssetToGltf", { params: { assetId: asset.id }, body: undefined }));
    const cancel = () => act(() => api("cancelJob", { params: { jobId: job!.id } }));
    return (
        <>
            {job && (
                <Badge tone={JOB_STATES[job.state][0]} title={job.lastError ?? undefined}>
                    {JOB_STATES[job.state][1]}
                </Badge>
            )}
            <button type="button" onClick={isOpen(job) ? cancel : start}>
                {isOpen(job) ? "취소" : "glTF로 변환"}
            </button>
            <ErrorText>
                {failure ?? error ?? (job?.state === "FAILED" ? job.lastError : null)}
            </ErrorText>
        </>
    );
}
