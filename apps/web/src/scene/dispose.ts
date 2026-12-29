import { Texture, type BufferGeometry, type Material, type Object3D } from "three";

/** The garbage collector does not know about memory on the GPU. */
export function disposeTree(root: Object3D): void {
    root.traverse((object) => {
        const { geometry, material } = object as Partial<{
            geometry: BufferGeometry;
            material: Material | Material[];
        }>;
        geometry?.dispose();
        for (const entry of material ? [material].flat() : []) disposeMaterial(entry);
    });
    root.removeFromParent();
}

function disposeMaterial(material: Material): void {
    for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
    material.dispose();
}
