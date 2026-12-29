import { parse } from "yaml";

export interface MapInfo {
    image: string;
    resolution: number;
    /** x, y and yaw of the lower left corner. */
    origin: [number, number, number];
    negate: boolean;
    occupiedThresh: number;
    freeThresh: number;
}

export interface GrayImage {
    width: number;
    height: number;
    /** 0 to 255, first row at the top. */
    pixels: Uint8Array;
}

/** The yaml file of nav2_map_server. */
export function parseMapYaml(text: string): MapInfo {
    const yaml = parse(text) as Record<string, unknown> | null;
    const number = (value: unknown, fallback: number) => {
        const result = value === undefined ? fallback : Number(value);
        if (!Number.isFinite(result)) throw new Error("지도 YAML에 숫자가 아닌 값이 있습니다");
        return result;
    };
    const origin = Array.isArray(yaml?.origin) ? yaml.origin : [];
    const info: MapInfo = {
        image: String(yaml?.image ?? ""),
        resolution: number(yaml?.resolution, NaN),
        origin: [number(origin[0], 0), number(origin[1], 0), number(origin[2], 0)],
        negate: Boolean(Number(yaml?.negate ?? 0)),
        occupiedThresh: number(yaml?.occupied_thresh, 0.65),
        freeThresh: number(yaml?.free_thresh, 0.25),
    };
    if (info.resolution <= 0) throw new Error("지도 YAML의 resolution이 0보다 커야 합니다");
    return info;
}

/** Binary (P5) and text (P2) PGM. */
export function parsePgm(bytes: Uint8Array): GrayImage {
    let offset = 0;
    const token = (): string => {
        let text = "";
        for (; offset < bytes.length; ++offset) {
            const char = String.fromCharCode(bytes[offset]!);
            if (char === "#") {
                while (offset < bytes.length && bytes[offset] !== 10) ++offset;
            } else if (!/\s/.test(char)) {
                text += char;
                continue;
            }
            if (text) break;
        }
        return text;
    };
    const magic = token();
    const [width, height, max] = [Number(token()), Number(token()), Number(token())];
    const size = width * height;
    if ((magic !== "P5" && magic !== "P2") || !(size > 0) || !(max > 0 && max < 65_536)) {
        throw new Error("PGM 형식이 아닙니다");
    }
    const pixels = new Uint8Array(size);
    if (magic === "P2") {
        for (let i = 0; i < size; ++i) pixels[i] = (Number(token()) * 255) / max;
        return { width, height, pixels };
    }
    offset += 1; // exactly one white space
    const wide = max > 255 ? 2 : 1;
    if (bytes.length < offset + size * wide) throw new Error("PGM 파일이 중간에 끊겼습니다");
    for (let i = 0; i < size; ++i) {
        const at = offset + i * wide;
        const value = wide === 2 ? bytes[at]! * 256 + bytes[at + 1]! : bytes[at]!;
        pixels[i] = (value * 255) / max;
    }
    return { width, height, pixels };
}

/** What map_saver writes for an unknown cell. */
const UNKNOWN_VALUE = 205;
const SAVED_VALUES = new Set([0, UNKNOWN_VALUE, 254]);

/** Free, occupied and unknown cells as a dark theme shows them. RGBA, first row at the bottom. */
export function mapTexture(image: GrayImage, info: MapInfo): Uint8Array<ArrayBuffer> {
    const { width, height, pixels } = image;
    const rgba = new Uint8Array(4 * width * height);
    // Before Jazzy map_saver stored a free_thresh of 0.25, which turns unknown cells into free ones.
    const isSaved = pixels.every((value) => SAVED_VALUES.has(value));
    const colors = Array.from({ length: 256 }, (_, value) => {
        const occupancy = (info.negate ? value : 255 - value) / 255;
        if (occupancy >= info.occupiedThresh) return [226, 226, 226, 255];
        if (occupancy <= info.freeThresh && !(isSaved && value === UNKNOWN_VALUE)) {
            return [58, 62, 68, 255];
        }
        return [30, 31, 33, 255];
    });
    for (let y = 0; y < height; ++y) {
        for (let x = 0; x < width; ++x) {
            rgba.set(colors[pixels[y * width + x]!]!, 4 * ((height - 1 - y) * width + x));
        }
    }
    return rgba;
}

/** The part of a path after the last slash, in lower case and without its extension. */
export function stem(path: string): string {
    return path
        .split(/[\\/]/)
        .at(-1)!
        .replace(/\.[^.]+$/, "")
        .toLowerCase();
}
