import type {
    AbortCause,
    AbortReport,
    RiskZone,
    SlamDefect,
    SlamDefectKind,
} from "@rais/contracts";

export const DEFECT_NAMES: Record<SlamDefectKind, string> = {
    DRIFT: "위치 어긋남",
    GHOST_OBSTACLE: "유령 장애물",
    DOUBLE_WALL: "이중 벽",
    CORRIDOR_SKEW: "복도 기울어짐",
};
export const CAUSE_NAMES: Record<AbortCause, string> = {
    LOCALIZATION_DRIFT: "위치 추정 이탈",
    COSTMAP_INFLATION: "Costmap 막힘",
    PLANNER_OSCILLATION: "경로 진동",
    KINEMATICS_LIMIT: "기구학 한계",
    SENSOR_TF_FAULT: "센서·TF 이상",
};
export const causeName = (cause: AbortCause | null): string =>
    cause === null ? "원인 미확정" : CAUSE_NAMES[cause];

export const HEAT_COLOR = 0x9887ef;
const WARNING_COLOR = 0xfbb315;
const CRITICAL_COLOR = 0xdc3c3d;
const INFO_COLOR = 0x338ced;
const LOCATION_COLOR = 0xefefef;
const DEFECT_COLORS: Record<SlamDefect["severity"], number> = {
    INFO: INFO_COLOR,
    WARNING: WARNING_COLOR,
    ERROR: CRITICAL_COLOR,
    CRITICAL: CRITICAL_COLOR,
};

export type RegionLayer = "defects" | "zones";

/** A part of the floor that a diagnosis is about, in m in the map frame. */
export interface Region {
    id: string;
    layer: RegionLayer;
    title: string;
    detail: string;
    color: number;
    /** Corners of a closed line. */
    outline: [x: number, y: number][];
    center: [x: number, y: number];
    radiusM: number;
    /** 0 to 1 for a part of the heat map, null for a plain area. */
    heat: number | null;
}

const percent = (ratio: number) => `${Math.round(100 * ratio)}%`;

export function defectRegion(defect: SlamDefect): Region {
    const { minX, minY, maxX, maxY } = defect.region.boundingBox;
    return {
        id: defect.id,
        layer: "defects",
        title: DEFECT_NAMES[defect.kind],
        detail: `${defect.severity} · 신뢰도 ${percent(defect.confidence)}`,
        color: DEFECT_COLORS[defect.severity],
        outline: defect.region.polygon.map(({ x, y }) => [x, y]),
        center: [(minX + maxX) / 2, (minY + maxY) / 2],
        radiusM: Math.hypot(maxX - minX, maxY - minY) / 2,
        heat: null,
    };
}

export function zoneRegion(zone: RiskZone): Region {
    const { x, y } = zone.center;
    return {
        id: zone.id,
        layer: "zones",
        title: `위험 구역 · ${causeName(zone.dominantCause)}`,
        detail: `Abort ${zone.abortCount}건 · 위험 점수 ${zone.riskScore.toFixed(2)}`,
        color: HEAT_COLOR,
        outline: circle(x, y, zone.radiusM),
        center: [x, y],
        radiusM: zone.radiusM,
        heat: zone.riskScore,
    };
}

/** Where the robot was at an abort. The circle is as large as the position is uncertain. */
export function locationRegion({ id, location, rootCause }: AbortReport): Region | null {
    if (!location) return null;
    const radiusM = Math.max(0.15, location.uncertaintyM);
    return {
        id,
        layer: "zones",
        title: `Abort 위치 · ${causeName(rootCause)}`,
        detail: `(${location.x.toFixed(2)}, ${location.y.toFixed(2)}) ± ${location.uncertaintyM.toFixed(2)} m`,
        color: LOCATION_COLOR,
        outline: circle(location.x, location.y, radiusM),
        center: [location.x, location.y],
        radiusM,
        heat: null,
    };
}

/** The smallest region at a point, because it may lie within a larger one. */
export function regionAt(regions: Region[], x: number, y: number): Region | null {
    const hit = regions.filter(({ outline }) => contains(outline, x, y));
    return hit.sort((a, b) => a.radiusM - b.radiusM)[0] ?? null;
}

function circle(x: number, y: number, radius: number): [number, number][] {
    return Array.from({ length: 48 }, (_, i) => {
        const angle = (i * Math.PI) / 24;
        return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
    });
}

function contains(outline: [number, number][], x: number, y: number): boolean {
    let inside = false;
    outline.forEach(([x1, y1], i) => {
        const [x0, y0] = outline.at(i - 1)!;
        if (y0 > y !== y1 > y && x < x0 + ((y - y0) / (y1 - y0)) * (x1 - x0)) inside = !inside;
    });
    return inside;
}
