// Stands in for "ros2 bag record". Usage: fake-recorder.mjs <mode> [recorder arguments]
// modes: ok, hang (ignores SIGINT), crash (ends by itself), broken (leaves no metadata)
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
    nanoseconds: 1000
  starting_time:
    nanoseconds_since_epoch: ${start}
  message_count: 7
  topics_with_message_count:
    - topic_metadata:
        name: ${topics[0]}
        type: nav_msgs/msg/Odometry
      message_count: 7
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
