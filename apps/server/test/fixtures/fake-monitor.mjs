// Stands in for ros/nav2_monitor.py. Usage: fake-monitor.mjs <control file> <JSON argument>
// Prints every line that a test adds to the control file.
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const control = process.argv[2];
let printed = 0;
console.log(JSON.stringify({ type: "ready" }));
setInterval(() => {
    if (!existsSync(control)) return;
    const lines = readFileSync(control, "utf8").split("\n").slice(0, -1);
    for (const line of lines.slice(printed)) {
        if (line === "exit") process.exit(5);
        console.log(line);
    }
    printed = lines.length;
}, 10);
createInterface({ input: process.stdin })
    .on("line", (line) => {
        const { id, nodes } = JSON.parse(line);
        const t = String(BigInt(Date.now()) * 1_000_000n);
        const [first, ...others] = nodes;
        console.log(
            JSON.stringify({
                type: "parameters",
                id,
                nodes: [
                    {
                        name: first,
                        t,
                        values: { "FollowPath.max_vel_x": 0.5, big: "9007199254740993" },
                    },
                    ...others.map((name) => ({ name, error: "no answer in time" })),
                ],
            }),
        );
    })
    .on("close", () => process.exit(0));
