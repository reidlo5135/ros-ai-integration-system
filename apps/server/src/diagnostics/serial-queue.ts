import { ApiException } from "../common/errors.js";

/** Runs one job after the other: a diagnosis takes a whole CPU here and in services/ai. */
export class SerialQueue {
    #last: Promise<unknown> = Promise.resolve();
    #size = 0;

    constructor(private readonly capacity: number) {}

    async run<T>(work: () => Promise<T>): Promise<T> {
        if (this.#size >= this.capacity) {
            throw new ApiException("RATE_LIMITED", "Too many diagnoses are waiting");
        }
        this.#size += 1;
        const result = this.#last.then(work);
        this.#last = result.catch(() => {});
        return result.finally(() => (this.#size -= 1));
    }
}
