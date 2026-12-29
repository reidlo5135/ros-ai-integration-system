import type { AbortBlackboxBundle, AssetKind, FeatureManifest, Session } from "@rais/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, apiPages } from "./api/client.ts";
import { AbortPanel, newestReports } from "./components/abort-panel.tsx";
import { AssetPanel, type Selection } from "./components/asset-panel.tsx";
import { BlackboxPanel } from "./components/blackbox-panel.tsx";
import { GlobalBar, type Mode } from "./components/global-bar.tsx";
import { byUnit, MetricChart, type Marker } from "./components/metric-chart.tsx";
import { ReplayTimeline } from "./components/replay-timeline.tsx";
import { RiskZonePanel } from "./components/risk-zone-panel.tsx";
import { RobotPanel, ValueTiles } from "./components/robot-panel.tsx";
import { SlamMapPanel } from "./components/slam-map-panel.tsx";
import { ErrorText, Panel } from "./components/ui.tsx";
import { UrdfTfPanel } from "./components/urdf-tf-panel.tsx";
import { Viewport } from "./components/viewport.tsx";
import { defectRegion, locationRegion, zoneRegion, type Region } from "./data/diagnostics.ts";
import { metricsOf } from "./data/odometry.ts";
import { nsToMs } from "./data/time.ts";
import { LiveFeed } from "./feeds/live-feed.ts";
import { ReplayFeed, type ReplayRecording } from "./feeds/replay-feed.ts";
import { usePolling } from "./hooks/use-polling.ts";

const TABS = {
    blackbox: "블랙박스",
    diagnostics: "AI 진단",
    assets: "Asset",
    urdf: "URDF/TF 검증",
};
const DIAGNOSES = { map: "지도 결함", abort: "Abort 원인", zones: "위험 구역" };
const WINDOWS_S = [10, 30, 120];
const ALL_TIME = { from: "0", to: "9223372036854775807" };
/** Replay starts this long before an abort, to show what led to it. */
const ABORT_LEAD_MS = 5_000;
const MAX_ITEMS = 2_000;

const isRunning = (session: Session | null | undefined) =>
    session?.state === "RUNNING" || session?.state === "STARTING";

export function App() {
    // Both stay for as long as the page, so that a mode can be left without losing its data.
    const [live] = useState(() => new LiveFeed());
    const [replay] = useState(() => new ReplayFeed());
    const [mode, setMode] = useState<Mode>("live");
    const [chosenRobot, setChosenRobot] = useState<string | null>(null);
    const [chosenSession, setChosenSession] = useState<string | null>(null);
    const [tab, setTab] = useState<keyof typeof TABS>("blackbox");
    const [windowS, setWindowS] = useState(30);
    const [selection, setSelection] = useState<Selection>({});
    const [highlight, setHighlight] = useState<string | null>(null);
    const [found, setFound] = useState(true);
    const [diagnosis, setDiagnosis] = useState<keyof typeof DIAGNOSES>("map");
    const [mapReportId, setMapReportId] = useState<string | null>(null);
    const [openBundleId, setOpenBundleId] = useState<string | null>(null);
    /** The defect, risk zone or abort report that the viewport marks. */
    const [focus, setFocus] = useState<string | null>(null);
    /** Where the next recording that opens should start. */
    const [startAt, setStartAt] = useState<{ recordingId: string; ms: number } | null>(null);

    const robots = usePolling(
        "robots",
        (signal) => api("listRobots", { query: {} }, { signal }),
        10_000,
    );
    const robotId = chosenRobot ?? robots.data?.items[0]?.id ?? null;
    const robot = usePolling(
        robotId,
        (signal) => api("getRobot", { params: { robotId: robotId! } }, { signal }),
        2_000,
    );
    const featureId = robot.data?.featureId ?? null;
    const featureData = usePolling(
        featureId,
        (signal) => api("getFeature", { params: { featureId: featureId! } }, { signal }),
        600_000,
    ).data;
    const feature: FeatureManifest | null = featureData ?? null;
    const sessionPages = usePolling(
        robotId,
        (signal) =>
            apiPages(
                (cursor) =>
                    api(
                        "listSessions",
                        { query: { robotId: robotId!, limit: 500, cursor } },
                        { signal },
                    ),
                MAX_ITEMS,
            ),
        2_000,
    );
    const sessions = useMemo(() => [...(sessionPages.data ?? [])].reverse(), [sessionPages.data]);
    const session = sessions.find(({ id }) => id === chosenSession) ?? sessions[0] ?? null;
    const sessionId = session?.id ?? null;
    const runningId = sessions.find(isRunning)?.id ?? null;

    const refresh = () => {
        sessionPages.refresh();
        robot.refresh();
    };

    // Live always follows the running session, also while an older one is replayed next to it.
    useEffect(() => {
        if (runningId) live.start(runningId);
    }, [live, runningId]);
    useEffect(() => {
        const close = () => replay.close();
        addEventListener("pagehide", close);
        return () => {
            removeEventListener("pagehide", close);
            live.stop();
            replay.close();
        };
    }, [live, replay]);

    const events = usePolling(
        sessionId,
        (signal) =>
            api(
                "listEvents",
                {
                    params: { sessionId: sessionId! },
                    query: { ...ALL_TIME, kind: "nav2.abort", limit: 500 },
                },
                { signal },
            ),
        3_000,
    );
    const markers: Marker[] = useMemo(
        () =>
            (events.data?.items ?? []).map(({ receivedUnixNs }) => ({
                ms: nsToMs(receivedUnixNs),
                label: "Nav2 Abort",
            })),
        [events.data],
    );
    const bundles = usePolling(
        sessionId,
        (signal) =>
            apiPages(
                (cursor) =>
                    api(
                        "listSessionBlackbox",
                        { params: { sessionId: sessionId! }, query: { limit: 100, cursor } },
                        { signal },
                    ),
                MAX_ITEMS,
            ),
        3_000,
    );
    const info = usePolling(
        // The state is part of the key, because stopping a session is what makes a recording READY.
        mode === "replay" && session ? `${session.id} ${session.state}` : null,
        (signal) => api("getReplayInfo", { params: { sessionId: sessionId! } }, { signal }),
        10_000,
    );
    const assets = usePolling(
        "assets",
        (signal) =>
            apiPages(
                (cursor) => api("listAssets", { query: { limit: 500, cursor } }, { signal }),
                MAX_ITEMS,
            ),
        10_000,
    );

    const mapId = selection.slam_map_yaml ?? null;
    const mapReports = usePolling(
        mapId,
        (signal) =>
            apiPages(
                (cursor) =>
                    api(
                        "listSlamMapReports",
                        { query: { mapAssetId: mapId!, limit: 100, cursor } },
                        { signal },
                    ),
                MAX_ITEMS,
            ),
        30_000,
    );
    const mapReport = mapReports.data?.find(({ id }) => id === mapReportId) ?? null;
    const abortReports = usePolling(
        sessionId,
        (signal) =>
            apiPages(
                (cursor) =>
                    api(
                        "listAbortReports",
                        { query: { sessionId: sessionId!, limit: 100, cursor } },
                        { signal },
                    ),
                MAX_ITEMS,
            ),
        30_000,
    );
    const abortReport = newestReports(abortReports.data).get(openBundleId ?? "") ?? null;
    const zones = usePolling(
        robotId,
        (signal) =>
            apiPages(
                (cursor) =>
                    api(
                        "listRiskZones",
                        { query: { robotId: robotId!, limit: 500, cursor } },
                        { signal },
                    ),
                MAX_ITEMS,
            ),
        30_000,
    );
    const regions = useMemo(() => {
        const location = abortReport && locationRegion(abortReport);
        return {
            defects: (mapReport?.defects ?? []).map(defectRegion),
            zones: [...(zones.data ?? []).map(zoneRegion), ...(location ? [location] : [])],
        };
    }, [mapReport, zones.data, abortReport]);
    const showRegion = ({ id, layer, heat }: Region) => {
        setTab("diagnostics");
        setDiagnosis(layer === "defects" ? "map" : heat === null ? "abort" : "zones");
        setFocus(id);
    };

    const openRecording = useCallback(
        (recording: ReplayRecording, ms?: number) =>
            void replay.open(sessionId!, recording, feature, ms),
        [replay, sessionId, feature],
    );
    const featureReady = featureId === null || feature !== null;
    useEffect(() => {
        if (mode !== "replay" || !info.data || !featureReady) return;
        const usable = info.data.recordings.filter(({ range }) => range !== null);
        const wanted = startAt && usable.find((r) => r.recordingId === startAt.recordingId);
        if (wanted) {
            const isOpen = replay.recording?.recordingId === wanted.recordingId && replay.isOpen;
            if (isOpen) void replay.seek(startAt.ms);
            else openRecording(wanted, startAt.ms);
            setStartAt(null);
        } else if (replay.sessionId !== info.data.sessionId) {
            if (usable[0]) openRecording(usable[0]);
            else replay.close();
        }
    }, [mode, info.data, featureReady, startAt, replay, openRecording]);
    useEffect(() => {
        if (mode !== "replay" || replay.sessionId !== sessionId) replay.close();
    }, [mode, sessionId, replay]);

    const select = useCallback((kind: AssetKind, id: string | null) => {
        setSelection(({ [kind]: _, ...rest }) => (id === null ? rest : { ...rest, [kind]: id }));
        if (kind === "urdf") setHighlight(null);
    }, []);
    const replayAbort = (bundle: AbortBlackboxBundle) => {
        setMode("replay");
        const ms = nsToMs(bundle.trigger.receivedUnixNs) - ABORT_LEAD_MS;
        setStartAt({ recordingId: bundle.recordingIds.at(-1)!, ms });
    };

    const store = mode === "live" ? live.store : replay.store;
    const metrics = useMemo(() => metricsOf(feature), [feature]);
    const pick = (ids: string[]) => metrics.filter(({ metric }) => ids.includes(metric));
    const widgets = feature?.studioWidgets ?? [];
    const featureCharts = widgets
        .filter(({ kind }) => kind === "chart" || kind === "timeline")
        .map(({ title, metricAdapterIds }) => ({ title, metrics: pick(metricAdapterIds) }));
    const charts =
        featureCharts.length > 0
            ? featureCharts
            : [
                  { title: "선속도", metrics: pick(["linearVelocity.x", "linearVelocity.y"]) },
                  { title: "각속도", metrics: pick(["angularVelocity.z"]) },
              ];
    const replayEnd = () => {
        const position = replay.playback && nsToMs(replay.playback.positionUnixNs);
        return position === null ? null : Math.max(position, replay.store.latestMs ?? position);
    };
    return (
        <div className="app">
            <GlobalBar
                robots={robots.data?.items ?? []}
                robotId={robotId}
                onRobot={(id) => {
                    setChosenRobot(id);
                    setChosenSession(null);
                }}
                sessions={sessions}
                session={session}
                onSession={setChosenSession}
                mode={mode}
                onMode={setMode}
                live={live}
                replay={replay}
                serverError={robots.error ?? sessionPages.error}
            />
            <main className="layout">
                <div className="column">
                    <RobotPanel
                        robot={robot.data}
                        session={session}
                        feature={feature}
                        error={robot.error}
                        runningId={runningId}
                        onStarted={({ id }) => {
                            setChosenSession(id);
                            refresh();
                        }}
                        onStopped={refresh}
                    />
                    <Panel title="진단">
                        <ValueTiles
                            title="위치"
                            metrics={pick(["position.x", "position.y"])}
                            store={store}
                        />
                        {widgets
                            .filter(({ kind }) => kind === "card")
                            .map(({ id, title, metricAdapterIds }) => (
                                <div key={id}>
                                    <h3>{title}</h3>
                                    <ValueTiles
                                        title={title}
                                        metrics={pick(metricAdapterIds)}
                                        store={store}
                                        alarmRules={feature!.alarmRules}
                                    />
                                </div>
                            ))}
                        {feature && feature.alarmRules.length > 0 && (
                            <>
                                <h3>알람 대상</h3>
                                <ValueTiles
                                    title="알람 대상"
                                    metrics={pick(
                                        feature.alarmRules.map((rule) => rule.metricAdapterId),
                                    )}
                                    store={store}
                                    alarmRules={feature.alarmRules}
                                />
                            </>
                        )}
                    </Panel>
                </div>
                <div className="column">
                    <Viewport
                        mode={mode}
                        live={live}
                        replay={replay}
                        assets={assets.data ?? []}
                        selection={selection}
                        highlight={highlight}
                        onHighlightResult={setFound}
                        regions={regions}
                        focus={focus}
                        onRegion={showRegion}
                    >
                        {widgets
                            .filter(({ kind }) => kind === "overlay")
                            .map(({ id, title, metricAdapterIds }) => (
                                <ValueTiles
                                    key={id}
                                    title={title}
                                    metrics={pick(metricAdapterIds)}
                                    store={store}
                                />
                            ))}
                    </Viewport>
                    {mode === "replay" && (
                        <>
                            <ErrorText>{info.error}</ErrorText>
                            {info.data && (
                                <ReplayTimeline
                                    feed={replay}
                                    recordings={info.data.recordings}
                                    onRecording={openRecording}
                                    markers={markers}
                                />
                            )}
                        </>
                    )}
                    <Panel
                        title="시계열"
                        actions={
                            <label>
                                구간
                                <select
                                    value={windowS}
                                    onChange={(event) => setWindowS(Number(event.target.value))}
                                >
                                    {WINDOWS_S.map((seconds) => (
                                        <option key={seconds} value={seconds}>
                                            {seconds}초
                                        </option>
                                    ))}
                                </select>
                            </label>
                        }
                    >
                        <ErrorText>{events.error}</ErrorText>
                        <div className="charts">
                            {charts.flatMap(({ title, metrics: shown }) =>
                                byUnit(shown).map((group) => (
                                    <MetricChart
                                        key={`${title} ${group.map(({ metric }) => metric).join()}`}
                                        title={title}
                                        metrics={group}
                                        store={store}
                                        windowMs={windowS * 1_000}
                                        endMs={mode === "replay" ? replayEnd : undefined}
                                        markers={markers}
                                    />
                                )),
                            )}
                        </div>
                    </Panel>
                </div>
                <div className="column">
                    <section className="panel">
                        <div className="tabs" role="tablist">
                            {Object.entries(TABS).map(([id, label]) => (
                                <button
                                    key={id}
                                    type="button"
                                    role="tab"
                                    aria-selected={tab === id}
                                    onClick={() => setTab(id as keyof typeof TABS)}
                                >
                                    {label}
                                    {id === "blackbox" && bundles.data?.length
                                        ? ` ${bundles.data.length}`
                                        : ""}
                                </button>
                            ))}
                        </div>
                        {/* All stay mounted, so that a report or a running conversion is kept. */}
                        <div role="tabpanel" aria-label={TABS.blackbox} hidden={tab !== "blackbox"}>
                            <BlackboxPanel
                                bundles={bundles.data}
                                error={bundles.error}
                                onReplay={replayAbort}
                            />
                        </div>
                        <div
                            role="tabpanel"
                            aria-label={TABS.diagnostics}
                            hidden={tab !== "diagnostics"}
                        >
                            <div className="segmented" role="group" aria-label="진단 종류">
                                {Object.entries(DIAGNOSES).map(([id, label]) => (
                                    <button
                                        key={id}
                                        type="button"
                                        aria-pressed={diagnosis === id}
                                        onClick={() => setDiagnosis(id as keyof typeof DIAGNOSES)}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                            <div hidden={diagnosis !== "map"}>
                                <SlamMapPanel
                                    maps={(assets.data ?? []).filter(
                                        ({ kind }) => kind === "slam_map_yaml",
                                    )}
                                    mapId={mapId}
                                    onMap={(id) => select("slam_map_yaml", id)}
                                    session={session}
                                    reports={mapReports}
                                    report={mapReport}
                                    onReport={(id) => {
                                        setMapReportId(id);
                                        setFocus(null);
                                    }}
                                    focus={focus}
                                    onFocus={setFocus}
                                />
                            </div>
                            <div hidden={diagnosis !== "abort"}>
                                <AbortPanel
                                    bundles={bundles.data}
                                    reports={abortReports}
                                    openId={openBundleId}
                                    onOpen={setOpenBundleId}
                                    focus={focus}
                                    onFocus={setFocus}
                                    onReplay={replayAbort}
                                    onAnalyzed={zones.refresh}
                                />
                            </div>
                            <div hidden={diagnosis !== "zones"}>
                                <RiskZonePanel
                                    zones={zones.data}
                                    error={zones.error}
                                    focus={focus}
                                    onFocus={setFocus}
                                />
                            </div>
                        </div>
                        <div role="tabpanel" aria-label={TABS.assets} hidden={tab !== "assets"}>
                            <AssetPanel
                                assets={assets.data}
                                error={assets.error}
                                onChanged={assets.refresh}
                                selection={selection}
                                onSelect={select}
                            />
                        </div>
                        <div role="tabpanel" aria-label={TABS.urdf} hidden={tab !== "urdf"}>
                            <UrdfTfPanel
                                urdfs={(assets.data ?? []).filter(({ kind }) => kind === "urdf")}
                                urdfId={selection.urdf ?? null}
                                onUrdf={(id) => select("urdf", id)}
                                session={session}
                                feature={feature}
                                highlight={highlight}
                                onHighlight={setHighlight}
                                notFound={!found}
                            />
                        </div>
                    </section>
                </div>
            </main>
        </div>
    );
}
