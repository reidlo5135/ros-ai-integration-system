import type { Camera, Object3D, Scene } from "three";

/** Stands in for WebGLRenderer. It remembers what it was asked to draw. */
export class FakeRenderer {
    static last: FakeRenderer | null = null;
    /** A browser without WebGL. */
    static missing = false;
    readonly domElement = document.createElement("canvas");
    readonly capabilities = { maxTextureSize: 4_096 };
    readonly info = { memory: { geometries: 0, textures: 0 } };
    scene: Scene | null = null;
    camera: Camera | null = null;
    frames = 0;
    disposed = false;

    constructor() {
        if (FakeRenderer.missing) throw new Error("Error creating WebGL context.");
        FakeRenderer.last = this;
    }
    setPixelRatio() {}
    setSize() {}
    render(scene: Scene, camera: Camera) {
        scene.updateMatrixWorld();
        this.scene = scene;
        this.camera = camera;
        this.frames += 1;
    }
    dispose() {
        this.disposed = true;
    }
    forceContextLoss() {}

    layer(name: string): Object3D {
        return this.scene!.children.find((child) => child.name === name)!;
    }
}
