import {
    BoxGeometry,
    CapsuleGeometry,
    CylinderGeometry,
    DoubleSide,
    Euler,
    Group,
    Matrix4,
    Mesh,
    MeshStandardMaterial,
    PlaneGeometry,
    Quaternion,
    SphereGeometry,
    Vector3,
    type BufferGeometry,
} from "three";
import type { SdfPose, SdfShape, SdfWorld } from "../data/sdf.ts";

const UP = new Vector3(0, 0, 1);
/** Ground planes of Gazebo are infinite. They would hide the grid and the map. */
const MAX_PLANE_M = 100;

export function sdfGroup({ items }: SdfWorld): Group {
    const group = new Group();
    for (const { name, poses, shape, color } of items) {
        const mesh = new Mesh(
            geometryOf(shape),
            new MeshStandardMaterial({
                color: 0x7d848c,
                roughness: 0.9,
                side: DoubleSide,
                transparent: true,
                opacity: shape.type === "plane" ? 0.25 : 0.85,
            }),
        );
        if (color) mesh.material.color.setRGB(...color);
        mesh.name = name;
        const matrix = poses.reduce(
            (product, pose) => product.multiply(toMatrix(pose)),
            new Matrix4(),
        );
        if (shape.type === "plane") {
            const normal = new Vector3(...shape.normal).normalize();
            const turn = new Quaternion().setFromUnitVectors(UP, normal);
            matrix.multiply(new Matrix4().makeRotationFromQuaternion(turn));
        }
        matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
        if (shape.type === "ellipsoid") mesh.scale.set(...shape.radii);
        group.add(mesh);
    }
    return group;
}

function toMatrix([x, y, z, roll, pitch, yaw]: SdfPose): Matrix4 {
    const matrix = new Matrix4().makeRotationFromEuler(new Euler(roll, pitch, yaw, "ZYX"));
    return matrix.setPosition(x, y, z);
}

function geometryOf(shape: SdfShape): BufferGeometry {
    switch (shape.type) {
        case "box":
            return new BoxGeometry(...shape.size);
        // three.js puts the axis along y, SDF along z.
        case "cylinder":
            return new CylinderGeometry(shape.radius, shape.radius, shape.length, 32).rotateX(
                Math.PI / 2,
            );
        case "capsule":
            return new CapsuleGeometry(shape.radius, shape.length, 8, 24).rotateX(Math.PI / 2);
        case "sphere":
            return new SphereGeometry(shape.radius, 32, 16);
        case "ellipsoid":
            return new SphereGeometry(1, 32, 16);
        case "plane":
            return new PlaneGeometry(
                Math.min(shape.size[0], MAX_PLANE_M),
                Math.min(shape.size[1], MAX_PLANE_M),
            );
    }
}
