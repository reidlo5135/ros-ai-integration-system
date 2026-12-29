import { open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

const MCAP_MAGIC = Buffer.from([0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a]);

const Int = z.union([z.int().transform(BigInt), z.bigint()]);
const MetadataSchema = z.object({
    rosbag2_bagfile_information: z.object({
        storage_identifier: z.literal("mcap"),
        duration: z.object({ nanoseconds: Int }),
        starting_time: z.object({ nanoseconds_since_epoch: Int }),
        message_count: Int,
        topics_with_message_count: z.array(
            z.object({ topic_metadata: z.object({ name: z.string() }), message_count: Int }),
        ),
        relative_file_paths: z.array(z.string().regex(/^[^/]+\.mcap$/)).min(1),
    }),
});

export interface BagInfo {
    messageCount: bigint;
    /** Half open; null without messages. */
    coverage: { from: bigint; to: bigint } | null;
    messagesByTopic: Map<string, bigint>;
    sizeBytes: number;
}

/** Throws unless the recorder closed the bag: metadata.yaml is there and every file is complete. */
export async function inspectBag(directory: string): Promise<BagInfo> {
    const yaml = await readFile(join(directory, "metadata.yaml"), "utf8");
    const info = MetadataSchema.parse(
        parse(yaml, { intAsBigInt: true }),
    ).rosbag2_bagfile_information;
    let sizeBytes = 0;
    for (const name of info.relative_file_paths) {
        const path = join(directory, name);
        const { size } = await stat(path);
        if (!(await isCompleteMcap(path, size))) throw new Error(`${name} is not a complete MCAP`);
        sizeBytes += size;
    }
    const from = info.starting_time.nanoseconds_since_epoch;
    return {
        messageCount: info.message_count,
        coverage:
            info.message_count > 0n ? { from, to: from + info.duration.nanoseconds + 1n } : null,
        messagesByTopic: new Map(
            info.topics_with_message_count.map((topic) => [
                topic.topic_metadata.name,
                topic.message_count,
            ]),
        ),
        sizeBytes,
    };
}

/** An MCAP file starts and ends with the same magic bytes. */
async function isCompleteMcap(path: string, size: number): Promise<boolean> {
    if (size < 2 * MCAP_MAGIC.length) return false;
    const file = await open(path);
    try {
        for (const position of [0, size - MCAP_MAGIC.length]) {
            const buffer = Buffer.alloc(MCAP_MAGIC.length);
            await file.read(buffer, 0, buffer.length, position);
            if (!buffer.equals(MCAP_MAGIC)) return false;
        }
        return true;
    } finally {
        await file.close();
    }
}
