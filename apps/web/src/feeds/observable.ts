import { useSyncExternalStore } from "react";

/** An object that React components can watch. "revision" changes with everything they can see. */
export abstract class Observable {
    readonly #listeners = new Set<() => void>();
    #revision = 0;

    readonly subscribe = (listener: () => void): (() => void) => {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    };

    readonly revision = (): number => this.#revision;

    protected changed(): void {
        this.#revision += 1;
        for (const listener of this.#listeners) listener();
    }
}

export function useObservable<T extends Observable>(observable: T): T {
    useSyncExternalStore(observable.subscribe, observable.revision);
    return observable;
}
