import {
    DataTexture,
    Group,
    LinearFilter,
    Mesh,
    MeshBasicMaterial,
    PlaneGeometry,
    Shape,
    ShapeGeometry,
    Vector2,
} from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type { Region } from "../data/diagnostics.ts";

const SELECTED_COLOR = 0xffffff;
const HEAT_PIXELS = 64;
/** The heat ends at this many radii. */
const HEAT_REACH = 1.5;

/** Areas on the floor. Where the heat of several overlaps, it adds up. */
export function regionGroup(regions: Region[], selectedId: string | null): Group {
    const group = new Group();
    const heat = regions.some((region) => region.heat !== null) ? heatTexture() : null;
    // The largest first, so that none hides a smaller one.
    [...regions]
        .sort((a, b) => b.radiusM - a.radiusM)
        .forEach((region, i) => {
            const isSelected = region.id === selectedId;
            const { color, outline } = region;
            const base = { color, transparent: true, depthWrite: false };
            const area =
                region.heat === null
                    ? new Mesh(
                          new ShapeGeometry(new Shape(outline.map(([x, y]) => new Vector2(x, y)))),
                          new MeshBasicMaterial({ ...base, opacity: isSelected ? 0.45 : 0.28 }),
                      )
                    : new Mesh(
                          new PlaneGeometry(
                              2 * HEAT_REACH * region.radiusM,
                              2 * HEAT_REACH * region.radiusM,
                          ).translate(...region.center, 0),
                          new MeshBasicMaterial({
                              ...base,
                              map: heat,
                              opacity: 0.25 + 0.7 * region.heat,
                          }),
                      );
            const line = new Line2(
                new LineGeometry().setPositions(
                    [...outline, outline[0]!].flatMap(([x, y]) => [x, y, 0]),
                ),
                new LineMaterial({
                    color: isSelected ? SELECTED_COLOR : color,
                    linewidth: isSelected ? 3 : 2,
                }),
            );
            area.name = region.id;
            area.position.z = 0.004;
            line.position.z = 0.006;
            area.renderOrder = i + 1;
            line.renderOrder = regions.length + 1 + i;
            group.add(area, line);
        });
    return group;
}

/** White, and opaque in the middle. The material gives the color. */
function heatTexture(): DataTexture {
    const pixels = new Uint8Array(4 * HEAT_PIXELS ** 2).fill(255);
    for (let i = 0; i < HEAT_PIXELS ** 2; ++i) {
        const x = (2 * ((i % HEAT_PIXELS) + 0.5)) / HEAT_PIXELS - 1;
        const y = (2 * (Math.floor(i / HEAT_PIXELS) + 0.5)) / HEAT_PIXELS - 1;
        pixels[4 * i + 3] = 255 * Math.max(0, 1 - x * x - y * y) ** 2;
    }
    const texture = new DataTexture(pixels, HEAT_PIXELS, HEAT_PIXELS);
    texture.magFilter = LinearFilter;
    texture.needsUpdate = true;
    return texture;
}
