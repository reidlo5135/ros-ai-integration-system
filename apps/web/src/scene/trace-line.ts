import {
    Box3,
    InstancedInterleavedBuffer,
    InterleavedBufferAttribute,
    Vector3,
    type ColorRepresentation,
} from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import type { Trace } from "../data/trace.ts";

/** A line of 2 px that grows without new buffers. Plain lines are 1 px wide in every browser. */
export class TraceLine extends LineSegments2 {
    #segments = new InstancedInterleavedBuffer(new Float32Array(0), 6, 1);

    constructor(color: ColorRepresentation, opacity = 1) {
        super(
            new LineSegmentsGeometry(),
            new LineMaterial({ color, linewidth: 2, opacity, transparent: opacity < 1 }),
        );
        this.frustumCulled = false; // the bounds would have to follow every new point
        this.position.z = 0.01;
        this.geometry.boundingBox = new Box3();
        this.#allocate(1);
        this.geometry.instanceCount = 0;
    }

    set({ positions, count }: Trace): void {
        const segments = Math.max(0, count - 1);
        if (this.#segments.count < segments) {
            this.geometry.dispose(); // frees the old buffer; three.js uploads the new one
            this.#allocate(positions.length / 3 - 1);
        }
        const { array } = this.#segments;
        for (let i = 0; i < segments; ++i) {
            for (let k = 0; k < 6; ++k) array[6 * i + k] = positions[3 * i + k]!;
        }
        this.#segments.needsUpdate = true;
        this.geometry.instanceCount = segments;
        const box = this.geometry.boundingBox!.makeEmpty();
        const point = new Vector3();
        for (let i = 0; i < count; ++i) box.expandByPoint(point.fromArray(positions, 3 * i));
    }

    #allocate(segments: number): void {
        this.#segments = new InstancedInterleavedBuffer(new Float32Array(6 * segments), 6, 1);
        const { geometry } = this;
        geometry.setAttribute(
            "instanceStart",
            new InterleavedBufferAttribute(this.#segments, 3, 0),
        );
        geometry.setAttribute("instanceEnd", new InterleavedBufferAttribute(this.#segments, 3, 3));
    }
}
