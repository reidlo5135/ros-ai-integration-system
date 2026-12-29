import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import {
    LabelSchema,
    QosProfileSchema,
    ResourceIdSchema,
    SourceClockSchema,
} from "@rais/contracts";
import { z } from "zod";

/** Names go to the ros2 command line, so only plain absolute names are accepted. */
const RosNameSchema = z.string().regex(/^(?:\/[A-Za-z_][A-Za-z0-9_]*)+$/);
const RosTypeSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*\/msg\/[A-Za-z][A-Za-z0-9_]*$/);
const CommandSchema = z.array(z.string().min(1)).min(1);

const Nav2Schema = z.strictObject({
    /** Status topics of the actions whose aborts are collected. */
    actionStatusTopics: z.array(RosNameSchema).default(["/navigate_to_pose/_action/status"]),
    /** Counted live for the bundle; the messages themselves are in the MCAP recording. */
    scanTopic: RosNameSchema.optional(),
    tfTopic: RosNameSchema.optional(),
    costmapTopic: RosNameSchema.optional(),
    /** Nodes whose parameters are read, never written, when an abort arrives. */
    parameterNodes: z.array(RosNameSchema).default([]),
});

const ConnectionProfileSchema = z.strictObject({
    id: ResourceIdSchema,
    domainId: z.int().min(0).max(232),
    odometry: z.strictObject({
        topic: RosNameSchema,
        qos: QosProfileSchema.default({
            reliability: "reliable",
            durability: "volatile",
            depth: 10,
        }),
        sourceClock: SourceClockSchema.default("unknown"),
    }),
    nav2: Nav2Schema.optional(),
    /** Topics that are only recorded to MCAP. */
    recordTopics: z
        .array(z.strictObject({ name: RosNameSchema, messageType: RosTypeSchema }))
        .default([]),
});

const RobotConfigSchema = z.strictObject({
    id: ResourceIdSchema,
    displayName: LabelSchema,
    featureId: ResourceIdSchema.nullable().default(null),
    connection: ConnectionProfileSchema,
});

const unique = (ids: string[]) => new Set(ids).size === ids.length;

export const ServerConfigSchema = z.strictObject({
    /** There is no authentication yet, so only this machine can connect by default. */
    host: z.string().min(1).default("127.0.0.1"),
    port: z.int().min(0).max(65535).default(3000),
    dataDir: z.string().min(1).default("data"),
    /** Browser origins allowed besides those on this machine. */
    allowedOrigins: z.array(z.url()).default([]),
    robots: z
        .array(RobotConfigSchema)
        .refine((robots) => unique(robots.map(({ id }) => id)), "Duplicate robot ID")
        .refine(
            (robots) => unique(robots.map(({ connection }) => connection.id)),
            "Duplicate connection profile ID",
        )
        .default([]),
    /** JSON files or modules that export a FeatureManifest as "manifest" or as the default. */
    features: z.array(z.string().min(1)).default([]),
    sdk: z
        .strictObject({ queueCapacity: z.int().min(1).max(1_048_576).default(1024) })
        .prefault({}),
    writer: z
        .strictObject({
            /** Metric rows that may wait for SQLite. A full queue drops new samples. */
            capacity: z.int().min(1).default(50_000),
            /** Rows per transaction. This bounds how long one write blocks the event loop. */
            batchSize: z.int().min(1).default(1_000),
            flushIntervalMs: z.int().min(1).default(100),
        })
        .prefault({}),
    streaming: z
        .strictObject({
            /** Above this many unsent bytes a client only gets the latest value per metric. */
            highWaterBytes: z.int().min(1).default(262_144),
            subscribeTimeoutMs: z.int().min(1).default(10_000),
            pingIntervalMs: z.int().min(1).default(30_000),
        })
        .prefault({}),
    recorder: z
        .strictObject({
            enabled: z.boolean().default(true),
            command: CommandSchema.default(["ros2", "bag", "record"]),
            readyTimeoutMs: z.int().min(0).default(5_000),
            stopTimeoutMs: z.int().min(1).default(10_000),
        })
        .prefault({}),
    blackbox: z
        .strictObject({
            /** Used when the robot's feature declares no trigger rule. */
            preWindowMs: z.int().min(0).default(20_000),
            postWindowMs: z.int().min(1).default(5_000),
            maxBufferBytes: z.int().min(1).default(33_554_432),
            parameterTimeoutMs: z.int().min(1).default(5_000),
            /** Adds POST /internal/v1/sessions/{id}/nav2-abort for tests and drills. */
            controlTrigger: z.boolean().default(false),
            monitorCommand: CommandSchema.optional(),
        })
        .prefault({}),
});

export type ServerConfig = z.infer<typeof ServerConfigSchema>;
export type ServerConfigInput = z.input<typeof ServerConfigSchema>;
export type RobotConfig = ServerConfig["robots"][number];
export type ConnectionProfile = RobotConfig["connection"];

export const SERVER_CONFIG = Symbol("SERVER_CONFIG");

export function parseConfig(input: unknown): ServerConfig {
    const result = ServerConfigSchema.safeParse(input);
    if (!result.success) {
        throw new Error(`Invalid server configuration:\n${z.prettifyError(result.error)}`);
    }
    return result.data;
}

/** Reads the file named by RAIS_CONFIG. RAIS_HOST, RAIS_PORT and RAIS_DATA_DIR override it. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
    let base = process.cwd();
    let input: Record<string, unknown> = {};
    if (env.RAIS_CONFIG) {
        const file = resolve(env.RAIS_CONFIG);
        base = dirname(file);
        input = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    }
    if (env.RAIS_HOST) input.host = env.RAIS_HOST;
    if (env.RAIS_PORT) input.port = Number(env.RAIS_PORT);
    const config = parseConfig(input);
    return {
        ...config,
        dataDir: env.RAIS_DATA_DIR ? resolve(env.RAIS_DATA_DIR) : resolve(base, config.dataDir),
        // Anything that does not look like a path stays a package name.
        features: config.features.map((entry) =>
            entry.startsWith(".") || isAbsolute(entry) ? resolve(base, entry) : entry,
        ),
    };
}
