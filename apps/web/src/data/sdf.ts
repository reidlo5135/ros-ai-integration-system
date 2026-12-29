export type SdfShape =
    | { type: "box"; size: [number, number, number] }
    | { type: "cylinder" | "capsule"; radius: number; length: number }
    | { type: "sphere"; radius: number }
    | { type: "ellipsoid"; radii: [number, number, number] }
    | { type: "plane"; size: [number, number]; normal: [number, number, number] };

/** x y z roll pitch yaw, in m and rad. */
export type SdfPose = [number, number, number, number, number, number];

export interface SdfItem {
    name: string;
    /** From the world to the shape, outermost first. */
    poses: SdfPose[];
    shape: SdfShape;
    color: [number, number, number] | null;
}

export interface SdfWorld {
    items: SdfItem[];
    /** What this loader leaves out, for people to read. */
    skipped: string[];
}

const child = (element: Element, tag: string): Element | undefined =>
    [...element.children].find(({ tagName }) => tagName === tag);
const childrenOf = (element: Element, tag: string): Element[] =>
    [...element.children].filter(({ tagName }) => tagName === tag);
const nameOf = (element: Element): string => element.getAttribute("name") ?? element.tagName;

function numbers(text: string | null | undefined, count: number, fallback: number[]): number[] {
    const values = (text ?? "").trim().split(/\s+/).filter(Boolean).map(Number);
    if (values.length === 0) return fallback;
    if (values.length < count || !values.every(Number.isFinite)) {
        throw new Error(`SDF에서 숫자 ${count}개를 읽을 수 없습니다: "${text}"`);
    }
    return values.slice(0, count);
}

/** Primitive shapes of the models in a Gazebo world. Meshes, includes and physics are left out. */
export function parseSdf(text: string): SdfWorld {
    const document = new DOMParser().parseFromString(text, "text/xml");
    const root = document.documentElement;
    if (document.querySelector("parsererror") || root.tagName !== "sdf") {
        throw new Error("SDF 문서가 아닙니다");
    }
    const world: SdfWorld = { items: [], skipped: [] };
    for (const scope of [root, ...childrenOf(root, "world")]) readModels(scope, [], "", world);
    return world;
}

function readModels(scope: Element, poses: SdfPose[], path: string, world: SdfWorld): void {
    for (const include of childrenOf(scope, "include")) {
        world.skipped.push(`include ${child(include, "uri")?.textContent?.trim() ?? ""}`);
    }
    for (const model of childrenOf(scope, "model")) {
        const name = path + nameOf(model);
        const modelPoses = [...poses, readPose(model, name, world)];
        readModels(model, modelPoses, `${name}/`, world);
        for (const link of childrenOf(model, "link")) {
            const linkName = `${name}/${nameOf(link)}`;
            const linkPoses = [...modelPoses, readPose(link, linkName, world)];
            // A link without anything to see still has something to bump into.
            const visuals = childrenOf(link, "visual");
            for (const part of visuals.length > 0 ? visuals : childrenOf(link, "collision")) {
                const partName = `${linkName}/${nameOf(part)}`;
                const shape = readShape(part, partName, world);
                if (!shape) continue;
                world.items.push({
                    name: partName,
                    poses: [...linkPoses, readPose(part, partName, world)],
                    shape,
                    color: readColor(part),
                });
            }
        }
    }
}

function readPose(element: Element, name: string, world: SdfWorld): SdfPose {
    const pose = child(element, "pose");
    if (pose?.getAttribute("relative_to")) world.skipped.push(`${name}: pose relative_to`);
    const values = numbers(pose?.textContent, 6, [0, 0, 0, 0, 0, 0]) as SdfPose;
    if (pose?.getAttribute("degrees") === "true") {
        for (const i of [3, 4, 5]) values[i] = (values[i]! * Math.PI) / 180;
    }
    return values;
}

function readShape(part: Element, name: string, world: SdfWorld): SdfShape | null {
    const shape = child(part, "geometry")?.children[0];
    const read = (tag: string, count: number, fallback: number[]) =>
        numbers(shape && child(shape, tag)?.textContent, count, fallback);
    switch (shape?.tagName) {
        case "box":
            return { type: "box", size: read("size", 3, [1, 1, 1]) as [number, number, number] };
        case "cylinder":
        case "capsule":
            return {
                type: shape.tagName,
                radius: read("radius", 1, [0.5])[0]!,
                length: read("length", 1, [1])[0]!,
            };
        case "sphere":
            return { type: "sphere", radius: read("radius", 1, [0.5])[0]! };
        case "ellipsoid":
            return {
                type: "ellipsoid",
                radii: read("radii", 3, [1, 1, 1]) as [number, number, number],
            };
        case "plane":
            return {
                type: "plane",
                size: read("size", 2, [1, 1]) as [number, number],
                normal: read("normal", 3, [0, 0, 1]) as [number, number, number],
            };
        default:
            world.skipped.push(`${name}: ${shape?.tagName ?? "geometry 없음"}`);
            return null;
    }
}

function readColor(part: Element): [number, number, number] | null {
    const material = child(part, "material");
    const text =
        material && (child(material, "diffuse") ?? child(material, "ambient"))?.textContent;
    return text ? (numbers(text, 3, []) as [number, number, number]) : null;
}
