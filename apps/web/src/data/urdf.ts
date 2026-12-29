export interface CleanUrdf {
    robot: Element;
    /** Repairs that were needed to show the model, for people to read. */
    problems: string[];
}

/**
 * The model to show may be the very one that has mistakes. urdf-loader throws for some of them and
 * never returns for others, so the joints that do not make a tree are taken out first.
 */
export function cleanUrdf(text: string, hasMesh: (file: string) => boolean): CleanUrdf {
    const document = new DOMParser().parseFromString(text, "text/xml");
    const robot = document.documentElement;
    if (document.querySelector("parsererror") || robot.tagName !== "robot") {
        throw new Error("URDF 문서가 아닙니다");
    }
    const problems: string[] = [];
    const elements = (tag: string) => [...robot.children].filter((e) => e.tagName === tag);

    const links = new Set<string>();
    for (const link of elements("link")) {
        const name = link.getAttribute("name") ?? "";
        if (name && !links.has(name)) links.add(name);
        else {
            problems.push(
                name ? `링크 ${name}이(가) 두 번 나옵니다` : "이름이 없는 링크가 있습니다",
            );
            link.remove();
        }
    }
    if (links.size === 0) throw new Error("URDF에 링크가 없습니다");

    const parents = new Map<string, string>();
    const joints = new Set<string>();
    const linkOf = (joint: Element, tag: string) =>
        [...joint.children].find((e) => e.tagName === tag)?.getAttribute("link") ?? "";
    const problemOf = (name: string, parent: string, child: string): string | null => {
        if (!name || joints.has(name)) return "이름이 없거나 겹칩니다";
        const missing = [parent, child].find((link) => !links.has(link));
        if (missing !== undefined) return `링크 ${missing || "(없음)"}이(가) 없습니다`;
        if (parents.has(child)) return `링크 ${child}의 부모가 둘입니다`;
        for (let link: string | undefined = parent; link !== undefined; link = parents.get(link)) {
            if (link === child) return "링크가 순환합니다";
        }
        return null;
    };
    for (const joint of elements("joint")) {
        const name = joint.getAttribute("name") ?? "";
        const [parent, child] = [linkOf(joint, "parent"), linkOf(joint, "child")];
        const problem = problemOf(name, parent, child);
        if (problem !== null) {
            problems.push(`조인트 ${name || "(없음)"}: ${problem}`);
            joint.remove();
            continue;
        }
        joints.add(name);
        parents.set(child, parent);
    }
    for (const mimic of robot.querySelectorAll("joint > mimic")) {
        if (!joints.has(mimic.getAttribute("joint") ?? "")) mimic.remove();
    }

    // The loader knows one root. The others hang from it, at the origin.
    const [root, ...others] = [...links].filter((link) => !parents.has(link));
    for (const link of others) {
        problems.push(`링크 ${link}이(가) 다른 링크와 이어져 있지 않습니다`);
        const joint = document.createElement("joint");
        joint.setAttribute("name", `rais-studio:${link}`);
        joint.setAttribute("type", "fixed");
        for (const [tag, name] of [
            ["parent", root!],
            ["child", link],
        ] as const) {
            const element = document.createElement(tag);
            element.setAttribute("link", name);
            joint.append(element);
        }
        robot.append(joint);
    }

    // Our glTF is in m. A scale that turns the original from mm to m must not be applied to it.
    for (const mesh of robot.querySelectorAll("mesh")) {
        const file = mesh.getAttribute("filename") ?? "";
        if (hasMesh(file) && !/\.(gltf|glb)$/i.test(file)) mesh.removeAttribute("scale");
    }
    return { robot, problems };
}
