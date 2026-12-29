import type { TfTransform } from "@rais/contracts";
import { Matrix4, Quaternion, Vector3 } from "three";

const ONE = new Vector3(1, 1, 1);

/** The latest transform of every frame. A frame has one parent, as in tf2. */
export class TfTree {
    readonly #frames = new Map<string, { parent: string; matrix: Matrix4 }>();
    version = 0;

    set({ parentFrameId, childFrameId, translation, rotation }: TfTransform): void {
        const quaternion = new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);
        if (quaternion.length() < 1e-6) quaternion.identity();
        this.#frames.set(name(childFrameId), {
            parent: name(parentFrameId),
            matrix: new Matrix4().compose(
                new Vector3(translation.x, translation.y, translation.z),
                quaternion.normalize(),
                ONE,
            ),
        });
        this.version += 1;
    }

    clear(): void {
        this.#frames.clear();
        this.version += 1;
    }

    has(frame: string): boolean {
        const id = name(frame);
        return this.#frames.has(id) || [...this.#frames.values()].some((f) => f.parent === id);
    }

    /** The pose of a frame in the root of its tree. Null for an unknown frame or a cycle. */
    pose(frame: string): { root: string; matrix: Matrix4 } | null {
        if (!this.has(frame)) return null;
        const matrix = new Matrix4();
        let current = name(frame);
        for (let steps = 0; steps <= this.#frames.size; ++steps) {
            const entry = this.#frames.get(current);
            if (!entry) return { root: current, matrix };
            matrix.premultiply(entry.matrix);
            current = entry.parent;
        }
        return null;
    }

    /** The pose of the child in the parent, also when there are frames in between. */
    relative(parent: string, child: string): Matrix4 | null {
        const [from, to] = [this.pose(parent), this.pose(child)];
        if (!from || !to || from.root !== to.root) return null;
        return from.matrix.invert().multiply(to.matrix);
    }
}

/** ROS 1 bridges still write "/base_link". */
const name = (frame: string) => frame.replace(/^\/+/, "");
