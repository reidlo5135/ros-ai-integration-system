#!/usr/bin/env node

import { createSdk } from "@rais/sdk";

const [topic = "/rais_test/odom", domain = "77"] = process.argv.slice(2);
const domainId = Number(domain);
if (!/^\d+$/.test(domain) || domainId > 232 || process.argv.length > 4) {
    console.error("Usage: odometry.mjs [topic] [domain ID (0–232)]");
    process.exitCode = 1;
} else {
    await main();
}

async function main() {
    let sdk;
    let stopping = false;

    async function stop(reason) {
        if (stopping) return;
        stopping = true;
        try {
            await sdk.stop();
            const { state, received, rejected, dropped } = sdk.diagnostics();
            console.log(
                `stopped reason=${reason} state=${state} received=${received} rejected=${rejected} dropped=${dropped}`,
            );
        } catch (error) {
            console.error(error);
            process.exitCode = 1;
        }
    }

    try {
        sdk = createSdk({ domainId });
        process.on("SIGINT", () => void stop("SIGINT"));
        process.on("SIGTERM", () => void stop("SIGTERM"));
        sdk.onFailure((error) => {
            console.error(error);
            process.exitCode = 1;
            void stop("runtime failure");
        });
        sdk.subscribeOdometry({ topic, qos: {} }, (sample) => {
            const latencyNs = process.hrtime.bigint() - sample.receivedMonoNs;
            const { x, y, z } = sample.position;
            console.log(
                `sequence=${sample.sequence} position=(${x}, ${y}, ${z}) ` +
                    `frameId=${JSON.stringify(sample.frameId)} childFrameId=${JSON.stringify(sample.childFrameId)} ` +
                    `latencyNs=${latencyNs}`,
            );
        });
        console.log(`subscribed topic=${topic} domainId=${domainId}`);
    } catch (error) {
        console.error(error);
        process.exitCode = 1;
        if (sdk) await stop("setup failure");
    }
}
