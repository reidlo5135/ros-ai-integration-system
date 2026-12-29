/** Where a robot has been. A long path keeps its shape with fewer points instead of its start. */
export class Trace {
    readonly positions: Float32Array;
    count = 0;
    /** Points that are closer than this to the last one are not kept. */
    #spacing: number;

    constructor(
        private readonly capacity = 8_192,
        private readonly minSpacing = 0.02,
    ) {
        this.positions = new Float32Array(3 * capacity);
        this.#spacing = minSpacing;
    }

    push(x: number, y: number, z: number): void {
        if (this.count > 0) {
            const last = 3 * (this.count - 1);
            const distance = Math.hypot(
                x - this.positions[last]!,
                y - this.positions[last + 1]!,
                z - this.positions[last + 2]!,
            );
            if (distance < this.#spacing) return;
        }
        if (this.count === this.capacity) this.#thinOut();
        this.positions.set([x, y, z], 3 * this.count);
        this.count += 1;
    }

    clear(): void {
        this.count = 0;
        this.#spacing = this.minSpacing;
    }

    #thinOut(): void {
        const half = Math.ceil(this.count / 2);
        for (let i = 1; i < half; ++i) {
            this.positions.copyWithin(3 * i, 6 * i, 6 * i + 3);
        }
        this.count = half;
        this.#spacing *= 2;
    }
}
