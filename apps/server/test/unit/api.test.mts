import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { STUDIO_REST_ROUTES, type FeatureManifest } from "@rais/contracts";
import { Database } from "../../dist/storage/database.js";
import { MetricWriter } from "../../dist/storage/metric-writer.js";
import {
    Client,
    EVERYTHING,
    FakeSdk,
    ROBOT,
    startServer,
    temporaryDirectory,
    until,
    type TestServer,
} from "../support.mts";

let server: TestServer;
afterEach(() => server?.close());

const flush = () => server.app.get(MetricWriter).flush();

const FEATURE: FeatureManifest = {
    schemaVersion: 1,
    id: "amr",
    name: "AMR",
    domain: "amr",
    kinematicsProfile: { kind: "diff_drive", parameters: [] },
    topicAdapters: [{ id: "odom", topic: "/odom", messageType: "nav_msgs/msg/Odometry" }],
    metricAdapters: [
        {
            id: "speed",
            topicAdapterId: "odom",
            fieldPath: ["twist", "twist", "linear", "x"],
            unit: "m/s",
        },
        { id: "nothing", topicAdapterId: "odom", fieldPath: ["twist", "missing"], unit: null },
    ],
    alarmRules: [],
    blackboxTriggerRules: [],
    studioWidgets: [],
};

describe("contract", () => {
    test("every route is served", async () => {
        server = await startServer();
        for (const [route, { method, path }] of Object.entries(STUDIO_REST_ROUTES)) {
            const url = server.url + "/api/v1" + path.replaceAll(/\{\w+\}/g, "unknown");
            const response = await fetch(url, { method });
            const body = (await response.json()) as { message: string };
            assert.notEqual(body.message, "No such route", route);
        }
    });

    test("errors have the common form", async () => {
        server = await startServer();
        const missing = await fetch(`${server.url}/api/v1/nothing`);
        assert.equal(missing.status, 404);
        const body = (await missing.json()) as { code: string; requestId: string };
        assert.equal(body.code, "NOT_FOUND");
        assert.equal(missing.headers.get("x-request-id"), body.requestId);

        const badJson = await fetch(`${server.url}/api/v1/sessions`, {
            method: "POST",
            headers: { "content-type": "application/json", "idempotency-key": "k" },
            body: "{",
        });
        assert.equal(badJson.status, 400);
        assert.equal(((await badJson.json()) as { code: string }).code, "INVALID_ARGUMENT");

        for (const query of [
            { limit: 0 },
            { limit: 501 },
            { limit: "x" },
            { other: 1 },
            { cursor: "?" },
        ]) {
            const answer = await server.client.raw("listRobots", { query } as never);
            assert.equal(answer.status, 400, JSON.stringify(query));
        }
    });

    test("other web sites are refused", async () => {
        server = await startServer({ allowedOrigins: ["https://studio.example"] });
        const status = async (origin: string) =>
            (await fetch(`${server.url}/api/v1/robots`, { headers: { origin } })).status;
        assert.equal(await status("https://evil.example"), 403);
        assert.equal(await status("null"), 403);
        assert.equal(await status("https://studio.example"), 200);
        assert.equal(await status("http://localhost:5173"), 200);
    });
});

describe("robots and features", () => {
    test("the robot shows what its session sees, but not its profile", async () => {
        server = await startServer();
        const { client } = server;
        const list = await client.call("listRobots");
        assert.deepEqual(list, {
            items: [{ id: "robot-1", displayName: "Robot 1", featureId: null }],
            nextCursor: null,
        });
        const detail = () => client.call("getRobot", { params: { robotId: "robot-1" } });
        assert.equal((await detail()).connectionState, "UNKNOWN");
        const session = await client.createSession();
        const { receivedUnixNs } = server.sdks[0]!.emit();
        const online = await detail();
        assert.equal(online.connectionState, "ONLINE");
        assert.equal(online.observedAtUnixNs, String(receivedUnixNs));
        assert.deepEqual(online.supportedTopics, [
            { name: "/odom", messageType: "nav_msgs/msg/Odometry" },
        ]);
        server.sdks[0]!.matchedPublishers = 0;
        assert.equal((await detail()).connectionState, "OFFLINE");
        await client.stopSession(session.id);
        const after = await detail();
        assert.equal(after.connectionState, "UNKNOWN");
        assert.equal(after.observedAtUnixNs, String(receivedUnixNs));
        assert.equal((await client.raw("getRobot", { params: { robotId: "no" } })).status, 404);
    });

    test("pages follow the cursor, which only fits its own query", async () => {
        const robots = ["a", "b", "c"].map((id) => ({
            ...ROBOT,
            id,
            connection: { ...ROBOT.connection, id: `profile-${id}` },
        }));
        server = await startServer({ robots });
        const first = await server.client.call("listRobots", { query: { limit: 2 } });
        assert.deepEqual(
            first.items.map(({ id }) => id),
            ["a", "b"],
        );
        const cursor = first.nextCursor!;
        const second = await server.client.call("listRobots", { query: { limit: 2, cursor } });
        assert.deepEqual(
            second.items.map(({ id }) => id),
            ["c"],
        );
        assert.equal(second.nextCursor, null);
        assert.equal((await server.client.raw("listJobs", { query: { cursor } })).status, 400);
    });

    test("manifests come from the configured files and add their metrics", async () => {
        const file = join(temporaryDirectory(), "amr.json");
        writeFileSync(file, JSON.stringify(FEATURE));
        server = await startServer({ features: [file], robots: [{ ...ROBOT, featureId: "amr" }] });
        const { client } = server;
        assert.deepEqual((await client.call("listFeatures")).items, [FEATURE]);
        assert.deepEqual(
            (await client.call("listFeatures", { query: { domain: "agv" } })).items,
            [],
        );
        assert.deepEqual(
            await client.call("getFeature", { params: { featureId: "amr" } }),
            FEATURE,
        );
        assert.equal((await client.raw("getFeature", { params: { featureId: "no" } })).status, 404);

        const session = await client.createSession();
        server.sdks[0]!.emit();
        await flush();
        const read = async (metric: string) =>
            (
                await client.call("listTelemetry", {
                    params: { sessionId: session.id },
                    query: { ...EVERYTHING, metric },
                })
            ).items[0]!;
        assert.deepEqual((await read("speed")).reading, { quality: "VALID", value: 0.5 });
        assert.deepEqual((await read("nothing")).reading, { quality: "MISSING", value: null });
    });

    test("a bad manifest or an unknown feature stops the start", async () => {
        const file = join(temporaryDirectory(), "bad.json");
        writeFileSync(file, JSON.stringify({ ...FEATURE, domain: "boat" }));
        await assert.rejects(startServer({ features: [file] }), /Invalid feature/);
        await assert.rejects(
            startServer({ robots: [{ ...ROBOT, featureId: "none" }] }),
            /not registered/,
        );
    });
});

describe("sessions", () => {
    test("the idempotency key", async () => {
        server = await startServer();
        const { client } = server;
        const first = await client.createSession("robot-1", "key-1");
        assert.equal(first.state, "RUNNING");
        assert.deepEqual(await client.createSession("robot-1", "key-1"), first);
        assert.equal(server.sdks.length, 1);
        const create = (robotId: unknown, key?: string) =>
            client.raw("createSession", {
                body: { robotId },
                headers: key ? { "idempotency-key": key } : {},
            });
        assert.equal((await create("robot-2", "key-1")).status, 409);
        assert.equal((await create("robot-1", "key-2")).status, 409); // one at a time
        assert.equal((await create("robot-2", "key-3")).status, 404);
        assert.equal((await create("robot-1")).status, 400);
        assert.equal((await create(5, "key-4")).status, 400);
    });

    test("stop can be repeated, also at the same time", async () => {
        server = await startServer();
        const { client } = server;
        const { id } = await client.createSession();
        const [a, b] = await Promise.all([client.stopSession(id), client.stopSession(id)]);
        assert.equal(a.state, "STOPPED");
        assert.deepEqual(b, a);
        assert.deepEqual(await client.stopSession(id), a);
        assert.equal(
            (await client.raw("stopSession", { params: { sessionId: "no" } })).status,
            404,
        );
        const next = await client.createSession();
        assert.notEqual(next.id, id);
        const list = await client.call("listSessions");
        assert.deepEqual(
            list.items.map((session) => session.id),
            [id, next.id],
        );
        const running = await client.call("listSessions", { query: { state: "RUNNING" } });
        assert.deepEqual(
            running.items.map((session) => session.id),
            [next.id],
        );
        const page = await client.call("listSessions", { query: { limit: 1 } });
        const rest = await client.call("listSessions", { query: { cursor: page.nextCursor! } });
        assert.deepEqual(
            rest.items.map((session) => session.id),
            [next.id],
        );
    });

    test("an SDK that does not start gives 503, and the key can be used again", async () => {
        let works = false;
        const createSdk = () => {
            if (!works) throw new Error("no RMW");
            return new FakeSdk();
        };
        server = await startServer({}, { createSdk });
        const request = { body: { robotId: "robot-1" }, headers: { "idempotency-key": "k" } };
        const failed = await server.client.raw("createSession", request);
        assert.equal(failed.status, 503);
        assert.match(failed.body.message, /no RMW/);
        const [row] = (await server.client.call("listSessions")).items;
        assert.equal(row!.state, "FAILED");
        assert.match(row!.lastError!, /no RMW/);
        works = true;
        assert.equal((await server.client.call("createSession", request)).state, "RUNNING");
    });

    test("an SDK that fails ends the session with the reason", async () => {
        server = await startServer();
        const { client } = server;
        const { id } = await client.createSession();
        server.sdks[0]!.fail("executor ended");
        const get = () => client.call("getSession", { params: { sessionId: id } });
        await until("FAILED", async () => (await get()).state === "FAILED");
        assert.match((await get()).lastError!, /executor ended/);
        assert.ok(server.sdks[0]!.stopped);
        assert.equal((await client.createSession()).state, "RUNNING");
    });

    test("a problem while stopping does not keep the other steps from running", async () => {
        server = await startServer();
        const { id } = await server.client.createSession();
        server.sdks[0]!.emit();
        server.sdks[0]!.failOnStop = true;
        const session = await server.client.stopSession(id);
        assert.equal(session.state, "FAILED");
        assert.match(session.lastError!, /SDK: stop failed/);
        const { items } = await server.client.call("listTelemetry", {
            params: { sessionId: id },
            query: EVERYTHING,
        });
        assert.equal(items.length, 13);
    });

    test("losses are counted per place", async () => {
        server = await startServer({ writer: { capacity: 13, flushIntervalMs: 60_000 } });
        const { id } = await server.client.createSession();
        const sdk = server.sdks[0]!;
        sdk.emit();
        sdk.emit();
        sdk.dropped = 4;
        const loss = { nativeDropped: 4, nativeRejected: 0, writerDropped: 13 };
        assert.deepEqual((await server.client.stopSession(id)).loss, loss);
    });
});

describe("telemetry and events", () => {
    test("values, units, times and the range", async () => {
        server = await startServer();
        const { client } = server;
        const { id: sessionId } = await client.createSession();
        const time = 1_798_509_660_178_979_331n;
        for (let i = 0n; i < 3n; i++) server.sdks[0]!.emit({ receivedUnixNs: time + i });
        server.sdks[0]!.emit({ receivedUnixNs: time + 3n, sourceTime: null });
        await flush();
        const read = (query: object) =>
            client.call("listTelemetry", {
                params: { sessionId },
                query: { ...EVERYTHING, ...query },
            });

        const x = await read({ metric: "position.x", from: String(time), to: String(time + 3n) });
        assert.deepEqual(
            x.items.map((item) => item.reading.value),
            [1, 2, 3],
        );
        assert.deepEqual(
            x.items.map((item) => item.receivedUnixNs),
            ["1798509660178979331", "1798509660178979332", "1798509660178979333"],
        );
        assert.equal(x.dataStatus, "AVAILABLE");
        assert.deepEqual(x.coverage, { from: String(time), to: String(time + 4n) });
        const [item] = x.items;
        assert.equal(item!.unit, "m");
        assert.deepEqual(item!.sourceTime, { sec: 10, nanosec: 1 });
        assert.equal(item!.sourceClock, "ros");
        assert.deepEqual(item!.native, { subscriptionId: 1, sequence: 1 });

        const y = await read({ metric: "position.y" });
        assert.deepEqual(y.items[0]!.reading, { quality: "NON_FINITE", value: null });
        assert.equal(y.items[3]!.sourceTime, null);
        assert.equal(y.dataStatus, "PARTIAL"); // asked for more than there is

        const none = await read({ from: "1", to: "2" });
        assert.equal(none.dataStatus, "NO_DATA");
        assert.deepEqual([none.items, none.nextCursor], [[], null]);
        assert.ok(!JSON.stringify(x).includes("Mono"));
        assert.equal((await client.raw("listTelemetry", { params: { sessionId } })).status, 400);
        const reversed = { from: "2", to: "1" };
        const bad = await client.raw("listTelemetry", { params: { sessionId }, query: reversed });
        assert.equal(bad.status, 400);
    });

    test("the pages have every row once, also with equal times", async () => {
        server = await startServer();
        const { client } = server;
        const { id: sessionId } = await client.createSession();
        for (let i = 0; i < 10; i++) {
            server.sdks[0]!.emit({ receivedUnixNs: 1000n + BigInt(Math.floor(i / 5)) });
        }
        await flush();
        const ids: string[] = [];
        let cursor: string | null = null;
        do {
            const query: Record<string, string | number> = { ...EVERYTHING, limit: 17 };
            if (cursor) query.cursor = cursor;
            const page = await client.call("listTelemetry", { params: { sessionId }, query });
            ids.push(...page.items.map(({ id }) => id));
            cursor = page.nextCursor;
        } while (cursor);
        assert.equal(ids.length, 130);
        assert.deepEqual(ids, [...new Set(ids)].sort());
        const first = await client.call("listTelemetry", {
            params: { sessionId },
            query: { ...EVERYTHING, limit: 1 },
        });
        const other = { ...EVERYTHING, metric: "position.x", cursor: first.nextCursor! };
        assert.equal(
            (await client.raw("listTelemetry", { params: { sessionId }, query: other })).status,
            400,
        );
    });

    test("events", async () => {
        server = await startServer();
        const { client } = server;
        const { id: sessionId } = await client.createSession();
        await client.stopSession(sessionId);
        const read = (query: object) =>
            client.call("listEvents", {
                params: { sessionId },
                query: { ...EVERYTHING, ...query },
            });
        const all = await read({});
        assert.deepEqual(
            all.items.map(({ kind }) => kind),
            ["session.started", "session.stopped"],
        );
        const one = await read({ limit: 1 });
        const two = await read({ limit: 1, cursor: one.nextCursor! });
        assert.deepEqual([...one.items, ...two.items], all.items);
        assert.equal((await read({ kind: "nav2.abort" })).dataStatus, "NO_DATA");
    });

    test("the topic of another session has no data here", async () => {
        server = await startServer();
        const { client } = server;
        const first = await client.createSession();
        server.sdks[0]!.emit();
        await client.stopSession(first.id);
        const second = await client.createSession();
        const topicId = await client.topicId(first.id, server.app.get(Database) as never);
        const page = await client.call("listTelemetry", {
            params: { sessionId: second.id },
            query: { ...EVERYTHING, topicId },
        });
        assert.equal(page.dataStatus, "NO_DATA");
    });
});

test("diagnostics show how SQLite and the event loop do", async () => {
    server = await startServer();
    await server.client.createSession();
    server.sdks[0]!.emit();
    await flush();
    const response = await fetch(`${server.url}/internal/v1/diagnostics`);
    const body = (await response.json()) as any;
    assert.equal(body.writer.written, 13);
    assert.ok(body.writer.maxBatchMs > 0);
    assert.equal(typeof body.eventLoopDelay.p99Ms, "number");
    assert.equal(body.session.sdk.received, 1);
    assert.ok(server.client instanceof Client);
});
