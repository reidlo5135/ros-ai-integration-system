// Stands in for "ros2 bag record". Usage: fake-recorder.mjs <mode> [recorder arguments]
// modes: ok, long (200 messages per topic, 10 ms apart, see fake-reader.mjs), hang (ignores SIGINT), crash (ends by itself), broken (leaves no metadata)
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, join } from "node:path";

const [mode, ...args] = process.argv.slice(2);
const directory = args[args.indexOf("-o") + 1];
const topics = args.slice(args.indexOf("--topics") + 1);
const file = `${basename(directory)}_0.mcap`;
const magic = Buffer.from([0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a]);
const start = BigInt(Date.now()) * 1_000_000n + 331n; // more digits than a number can hold

mkdirSync(directory);
writeFileSync(join(directory, file), magic);

const count = mode === "long" ? 200 : 7;
const duration = mode === "long" ? 1_990_000_000 : 1_000;
const recorded = mode === "long" ? topics : topics.slice(0, 1);

function finish() {
    if (mode === "hang") return;
    if (mode !== "broken") {
        appendFileSync(join(directory, file), Buffer.concat([Buffer.from("data"), magic]));
        writeFileSync(
            join(directory, "metadata.yaml"),
            `rosbag2_bagfile_information:
  version: 9
  storage_identifier: mcap
  duration:
    nanoseconds: ${duration}
  starting_time:
    nanoseconds_since_epoch: ${start}
  message_count: ${count * recorded.length}
  topics_with_message_count:
${recorded
    .map(
        (name) => `    - topic_metadata:
        name: ${name}
        type: unused
      message_count: ${count}`,
    )
    .join("\n")}
  relative_file_paths:
    - ${file}
`,
        );
    }
    process.exit(0);
}
process.on("SIGINT", finish);
if (mode === "crash") setTimeout(() => process.exit(3), 100);
setInterval(() => {}, 1000);
