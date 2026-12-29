import { RaisSdkError } from "./errors";
import { callNative, type NativeRuntime } from "./native";
import type {
    OdometrySample,
    RuntimeState,
    SdkDiagnostics,
    SdkOptions,
    SubscriptionSpec,
    TopicInfo,
} from "./types";

export interface RaisSdk {
    readonly state: RuntimeState;
    /** Can be empty right after createSdk, before discovery has run. */
    listTopics(): TopicInfo[];
    /**
     * Returns an ID greater than 0. Succeeds without a publisher. One subscription at a time.
     * An exception thrown by onSample becomes an "uncaughtException" of the process.
     */
    subscribeOdometry(spec: SubscriptionSpec, onSample: (sample: OdometrySample) => void): number;
    /** onSample is not called any more. Samples that are still queued are discarded. */
    unsubscribe(id: number): void;
    /** Also works after stop. */
    diagnostics(): SdkDiagnostics;
    /** Called once if the runtime ends without stop, also when that happened before this call. */
    onFailure(listener: (error: RaisSdkError) => void): void;
    /** Delivers the queued samples and releases everything. No callback runs once it resolves. */
    stop(): Promise<void>;
}

/** Starts the SDK. Until stop, it keeps the process running. One SDK per process at a time. */
export function createSdk(options: SdkOptions): RaisSdk {
    return new Client(callNative((addon) => new addon.Runtime(options)));
}

class Client implements RaisSdk {
    readonly #native: NativeRuntime;

    constructor(native: NativeRuntime) {
        this.#native = native;
    }

    get state(): RuntimeState {
        return this.diagnostics().state;
    }

    listTopics(): TopicInfo[] {
        return callNative(() => this.#native.listTopics());
    }

    subscribeOdometry(spec: SubscriptionSpec, onSample: (sample: OdometrySample) => void): number {
        return callNative(() => this.#native.subscribeOdometry(spec, onSample));
    }

    unsubscribe(id: number): void {
        callNative(() => this.#native.unsubscribe(id));
    }

    diagnostics(): SdkDiagnostics {
        return callNative(() => this.#native.diagnostics());
    }

    onFailure(listener: (error: RaisSdkError) => void): void {
        callNative(() => this.#native.onFailure((error) => listener(RaisSdkError.from(error))));
    }

    stop(): Promise<void> {
        return this.#native.stop();
    }
}
