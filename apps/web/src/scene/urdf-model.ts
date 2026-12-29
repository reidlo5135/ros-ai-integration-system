import {
    BoxGeometry,
    EdgesGeometry,
    Group,
    LineBasicMaterial,
    LineSegments,
    Matrix4,
    Mesh,
    MeshBasicMaterial,
    Quaternion,
    Vector3,
    type Material,
    type Object3D,
} from "three";
import URDFLoader, { type URDFRobot } from "urdf-loader";
import { cleanUrdf } from "../data/urdf.ts";
import type { TfTree } from "../data/tf-tree.ts";
import { disposeTree } from "./dispose.ts";
import { embeddedOnly } from "./gltf.ts";

const HIGHLIGHT = 0xfbb315;

/** A URDF robot whose joints follow TF. */
export class UrdfModel {
    readonly links: string[];
    readonly root: string;
    /** Mesh files of the URDF for which there is no glTF asset. */
    readonly missingMeshes = new Set<string>();
    readonly #rest: Map<string, { position: Vector3; quaternion: Quaternion }>;
    readonly #marked = new Map<Mesh, Material | Material[]>();
    #highlight: MeshBasicMaterial | null = null;

    private constructor(
        readonly object: URDFRobot,
        readonly problems: string[],
        missing: Iterable<string>,
    ) {
        this.links = Object.keys(object.links);
        this.root = object.name;
        for (const file of missing) this.missingMeshes.add(file);
        this.#rest = new Map(
            Object.entries(object.joints).map(([name, { position, quaternion }]) => [
                name,
                { position: position.clone(), quaternion: quaternion.clone() },
            ]),
        );
    }

    /** getMesh returns a new object for a mesh file, or null if there is no asset for it. */
    static async load(
        text: string,
        getMesh: (file: string) => Promise<Object3D> | null,
    ): Promise<UrdfModel> {
        const pending: Promise<void>[] = [];
        const missing: string[] = [];
        const loader = new URDFLoader(embeddedOnly());
        const meshes = new Map<string, Promise<Object3D> | null>();
        const meshOf = (file: string) => {
            if (!meshes.has(file)) {
                const mesh = getMesh(file);
                mesh?.catch(() => {}); // it may not be used; whoever uses it handles the error
                meshes.set(file, mesh);
            }
            return meshes.get(file)!;
        };
        const { robot, problems } = cleanUrdf(text, (file) => meshOf(file) !== null);
        loader.packages = (name) => `package://${name}`;
        loader.loadMeshCb = (file, _manager, _material, done) => {
            const mesh = meshOf(file);
            if (!mesh) {
                missing.push(file);
                return done(placeholder());
            }
            pending.push(
                mesh.then(
                    // The loader resets the rotation of what it gets.
                    (object) => done(new Group().add(object.clone())),
                    (error: Error) => {
                        problems.push(`${file}: ${error.message}`);
                        done(placeholder());
                    },
                ),
            );
        };
        const model = loader.parse(robot);
        await Promise.all(pending);
        return new UrdfModel(model, problems, missing);
    }

    /** Places the links as TF says. Joints without TF stay as they are in the URDF. */
    applyTf(tf: TfTree | null): void {
        for (const [name, joint] of Object.entries(this.object.joints)) {
            const child = joint.children.find((entry) => "isURDFLink" in entry)?.name;
            const matrix = child && joint.parent ? tf?.relative(joint.parent.name, child) : null;
            if (matrix) matrix.decompose(joint.position, joint.quaternion, new Vector3());
            else {
                const rest = this.#rest.get(name)!;
                joint.position.copy(rest.position);
                joint.quaternion.copy(rest.quaternion);
            }
        }
    }

    /** Moves the robot so that the link has this pose in the fixed frame. */
    place(link: string, pose: Matrix4): void {
        const object = this.object.links[link] ?? this.object;
        const inRobot = new Matrix4();
        for (let node: Object3D | null = object; node && node !== this.object; node = node.parent) {
            node.updateMatrix();
            inRobot.premultiply(node.matrix);
        }
        pose.clone()
            .multiply(inRobot.invert())
            .decompose(this.object.position, this.object.quaternion, this.object.scale);
    }

    /** Marks what belongs to one link, without the links that hang from it. */
    highlight(link: string | null): Object3D | null {
        for (const [mesh, material] of this.#marked) mesh.material = material;
        this.#marked.clear();
        const target = link === null ? undefined : this.object.links[link];
        if (!target) return null;
        this.#highlight ??= new MeshBasicMaterial({
            color: HIGHLIGHT,
            depthTest: false, // also visible behind the rest of the robot
            transparent: true, // drawn after everything that is not
            opacity: 0.85,
        });
        const visit = (object: Object3D) => {
            if (object instanceof Mesh) {
                this.#marked.set(object, object.material as Material | Material[]);
                object.material = this.#highlight!;
            }
            for (const child of object.children) if (!("isURDFJoint" in child)) visit(child);
        };
        visit(target);
        return target;
    }

    dispose(): void {
        this.highlight(null);
        this.#highlight?.dispose();
        disposeTree(this.object);
    }
}

function placeholder(): Object3D {
    const box = new BoxGeometry(0.1, 0.1, 0.1);
    const lines = new LineSegments(
        new EdgesGeometry(box),
        new LineBasicMaterial({ color: 0x9c9c9c }),
    );
    box.dispose();
    return lines;
}
