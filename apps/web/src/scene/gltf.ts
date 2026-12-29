import { Group, LoadingManager } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const TRANSPARENT_PIXEL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const isEmbedded = (url: string) => /^(data|blob):/.test(url);

/** Files that somebody uploaded must not make this page load anything from elsewhere. */
export function embeddedOnly(): LoadingManager {
    const manager = new LoadingManager();
    manager.setURLModifier((url) => (isEmbedded(url) ? url : TRANSPARENT_PIXEL));
    return manager;
}

/** Reads glTF or GLB, and turns it from Y up to the Z up of ROS. */
export async function loadGltf(content: ArrayBuffer): Promise<Group> {
    const external = externalResource(content);
    if (external) throw new Error(`단일 파일 glTF가 아닙니다. 외부 리소스: ${external}`);
    const { scene } = await new GLTFLoader(embeddedOnly()).parseAsync(content, "");
    const group = new Group();
    scene.rotation.x = Math.PI / 2;
    group.add(scene);
    return group;
}

function externalResource(content: ArrayBuffer): string | null {
    const isBinary = new TextDecoder().decode(content.slice(0, 4)) === "glTF";
    if (isBinary) return null; // the manager still blocks what it refers to
    const json = JSON.parse(new TextDecoder().decode(content)) as {
        buffers?: { uri?: string }[];
        images?: { uri?: string }[];
    };
    const uris = [...(json.buffers ?? []), ...(json.images ?? [])].map(({ uri }) => uri);
    return uris.find((uri) => uri !== undefined && !isEmbedded(uri)) ?? null;
}
