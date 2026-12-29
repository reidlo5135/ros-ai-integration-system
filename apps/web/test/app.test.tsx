import type { AbortReport, Asset, ReplayPlayback, Session, UrdfTfReport } from "@rais/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Mesh, type MeshBasicMaterial } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/app.tsx";
import {
    abortBundle,
    abortReport,
    AMR,
    asset,
    defect,
    detail,
    FakeApi,
    FakeSocket,
    fixture,
    framesOf,
    ns,
    observation,
    ODOM,
    odometry,
    page,
    recording,
    Refusal,
    riskZone,
    run,
    session,
    slamReport,
    tfFrame,
    transform,
    windowPage,
    type Call,
} from "./support.ts";
import { FakeRenderer } from "./webgl.ts";

vi.mock("three", async (original) => ({
    ...(await original<object>()),
    WebGLRenderer: (await import("./webgl.ts")).FakeRenderer,
}));

const user = userEvent.setup({ applyAccept: false });
let sessions: Session[];
let assets: Asset[];
let api: FakeApi;

beforeEach(() => {
    FakeSocket.install();
    FakeRenderer.missing = false;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    sessions = [session("ses-1", "STOPPED"), session("ses-2", "RUNNING", 60_000)];
    assets = [asset("ast-urdf", "urdf", "robot.urdf"), asset("ast-step", "step", "plate.step")];
    let playing: ReplayPlayback = run();
    const files: Record<string, Buffer> = {
        "ast-urdf": fixture("robot.urdf"),
        "ast-gltf": fixture("plate.glb"),
    };
    api = new FakeApi({
        listRobots: page([{ id: "amr-1", displayName: "AMR 1호기", featureId: "amr" }]),
        getRobot: {
            id: "amr-1",
            displayName: "AMR 1호기",
            featureId: "amr",
            connectionState: "ONLINE",
            observedAtUnixNs: ns(0),
            lastError: null,
            supportedTopics: [],
        },
        getFeature: AMR,
        listSessions: () => page(sessions),
        getSession: ({ params }: Call) =>
            detail(sessions.find(({ id }) => id === params.sessionId)!),
        listEvents: ({ params }: Call) =>
            windowPage(
                params.sessionId === "ses-1"
                    ? [
                          {
                              id: "evt-1",
                              sessionId: "ses-1",
                              topicId: null,
                              receivedUnixNs: ns(8_000),
                              kind: "nav2.abort",
                              severity: "ERROR",
                              source: "nav2",
                              details: {},
                          },
                      ]
                    : [],
            ),
        listSessionBlackbox: ({ params }: Call) =>
            page(params.sessionId === "ses-1" ? [abortBundle] : []),
        listAssets: () => page(assets),
        getAssetContent: ({ params }: Call) => files[params.assetId!],
        listUrdfTfReports: page([]),
        listAbortReports: page([]),
        listRiskZones: page([]),
        listSlamMapReports: page([]),
        getReplayInfo: ({ params }: Call) => ({
            sessionId: params.sessionId,
            recordings: params.sessionId === "ses-1" ? [recording] : [],
        }),
        createReplayRun: ({ body }: Call) =>
            (playing = run({ positionUnixNs: (body as { startAtUnixNs: string }).startAtUnixNs })),
        controlReplay: ({ body }: Call) => {
            const control = body as { action: string; unixNs: string; speed: number };
            if (control.action === "play") playing = { ...playing, state: "PLAYING" };
            if (control.action === "pause") playing = { ...playing, state: "PAUSED" };
            if (control.action === "speed") playing = { ...playing, speed: control.speed };
            if (control.action === "seek") {
                const epoch = playing.epoch + 1;
                playing = { ...playing, epoch, positionUnixNs: control.unixNs };
            }
            return playing;
        },
        listReplayFrames: framesOf([
            ...Array.from({ length: 100 }, (_, i) => odometry(100 * i)),
            tfFrame(0, [transform("odom", "base_link"), transform("base_link", "laser", 0.3)]),
        ]),
        deleteReplay: undefined,
    });
});
afterEach(() => expect(api.mistakes).toEqual([]));

const choose = async (label: string, value: string) => {
    const select = await screen.findByLabelText<HTMLSelectElement>(label);
    await waitFor(() => expect([...select.options].map((o) => o.value)).toContain(value));
    await user.selectOptions(select, value);
};
const tab = (name: RegExp) => user.click(screen.getByRole("tab", { name }));
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => user.click(await button(name));
/** The colors of the highlighted parts that were drawn last. */
const marked = () => {
    let count = 0;
    FakeRenderer.last?.scene?.traverse((object) => {
        const material = object instanceof Mesh && (object.material as MeshBasicMaterial);
        if (material && material.color?.getHex() === 0xfbb315) count += 1;
    });
    return count;
};
const openReplay = async () => {
    await choose("세션", "ses-1");
    await press("Replay");
    await waitFor(() => expect(FakeSocket.last("/ws/v1/replay")).toBeDefined());
    const socket = FakeSocket.last("/ws/v1/replay");
    const created = api.of("createReplayRun").at(-1)!.body as { startAtUnixNs: string };
    act(() => {
        socket.onopen!();
        const { id: _, ...playback } = run({ positionUnixNs: created.startAtUnixNs });
        socket.receive({
            schemaVersion: 1,
            replayId: "rpl-1",
            type: "replay.ready",
            streamSequence: 0,
            requestId: "req-1",
            playback,
        });
    });
    await screen.findByText("Replay 연결");
    return socket;
};

describe("live", () => {
    it("shows the running session, its latest values and the widgets of the feature", async () => {
        render(<App />);
        await waitFor(() => expect(FakeSocket.last("/ws/v1/live")).toBeDefined());
        const socket = FakeSocket.last("/ws/v1/live");
        const context = { schemaVersion: 1, subscriptionId: "sub-1", sessionId: "ses-2" };
        act(() => {
            socket.onopen!();
            socket.receive({
                ...context,
                type: "subscribed",
                streamSequence: 0,
                requestId: "req-1",
                topicIds: [ODOM],
            });
        });
        expect(socket.sent[0]).toMatchObject({ sessionId: "ses-2" });
        expect(await screen.findByText("Live 수신")).toBeDefined();
        for (const [metric, value] of [
            ["position.x", 1.5],
            ["amr-odom-x", 150],
        ] as const) {
            const sample = observation(metric, 0, value, 1);
            socket.receive({ ...context, type: "telemetry", streamSequence: 1, sample });
        }
        const position = await screen.findByRole("group", { name: "위치" });
        expect(await within(position).findByText("1.500")).toBeDefined();
        const alarms = screen.getByRole("group", { name: "알람 대상" });
        await waitFor(() => expect(alarms.textContent).toMatch(/150\.00.*> 100/));
        // One chart per unit, because a chart has one axis.
        expect(screen.getAllByText("AMR motion")).toHaveLength(2);
        expect(screen.queryByText("선속도")).toBeNull();
    });

    it("starts a session, and stops the running one while an older one is shown", async () => {
        sessions = [session("ses-1", "STOPPED")];
        api.answers.createSession = () => {
            const created = session("ses-2", "RUNNING", 60_000);
            sessions = [...sessions, created];
            return created;
        };
        api.answers.stopSession = () => {
            sessions = [sessions[0]!, session("ses-2", "STOPPED", 60_000)];
            return sessions[1];
        };
        render(<App />);
        await press("관측 시작");
        expect(await screen.findByText("세션 RUNNING")).toBeDefined();
        await choose("세션", "ses-1");
        expect(screen.getByText("세션 STOPPED")).toBeDefined();
        await press("관측 중지");
        expect(api.of("stopSession")[0]!.params).toEqual({ sessionId: "ses-2" });
        expect(await button("관측 시작")).toBeDefined();
    });

    it("says why a session cannot start, and that the server is gone", async () => {
        sessions = [];
        api.answers.createSession = new Refusal(409, "CONFLICT", "Another session is active");
        render(<App />);
        await press("관측 시작");
        expect((await screen.findByRole("alert")).textContent).toContain("Another session");
    });

    it("shows that the server cannot be reached", async () => {
        api.offline = true;
        render(<App />);
        expect(await screen.findByText("서버 연결 안 됨")).toBeDefined();
    });

    it("works without WebGL", async () => {
        FakeRenderer.missing = true;
        render(<App />);
        expect(await screen.findByText(/WebGL을 사용할 수 없습니다/)).toBeDefined();
        expect(await screen.findByText("세션 RUNNING")).toBeDefined();
    });
});

describe("replay", () => {
    it("controls the run, and deletes it when the mode is left", async () => {
        render(<App />);
        await openReplay();
        await press("▶ 재생");
        expect(await button("❚❚ 일시정지")).toBeDefined();
        await choose("배속", "4");
        await press("Nav2 Abort 시점으로 이동");
        expect(api.of("controlReplay").map(({ body }) => body)).toEqual([
            { action: "play" },
            { action: "speed", speed: 4 },
            { action: "seek", unixNs: ns(8_000) },
        ]);
        await waitFor(() => expect(screen.getByText("0:08.0 / 0:10.0")).toBeDefined());
        await press("Live");
        expect(api.of("deleteReplay")).toHaveLength(1);
        expect(screen.queryByLabelText("재생 위치")).toBeNull();
    });

    it("opens five seconds before an abort from the blackbox", async () => {
        render(<App />);
        await choose("세션", "ses-1");
        await user.click((await screen.findByText("일부 누락")).closest("button")!);
        expect(screen.getByText("scan is not observed")).toBeDefined();
        await press("Replay에서 보기");
        await waitFor(() => expect(api.of("createReplayRun")).toHaveLength(1));
        expect(api.of("createReplayRun")[0]!.body).toEqual({
            recordingId: "rec-1",
            startAtUnixNs: ns(3_000),
        });
    });

    it("says that a session has nothing to replay", async () => {
        render(<App />);
        await press("Replay");
        expect(await screen.findByText(/READY 기록이 없습니다/)).toBeDefined();
    });

    it("lists the numbers behind a chart", async () => {
        render(<App />);
        await openReplay();
        await user.click(screen.getAllByRole("button", { name: "표" })[0]!);
        const table = screen.getByRole("columnheader", { name: "amr-linear-x" }).closest("table")!;
        expect(within(table).getAllByRole("row").length).toBeGreaterThan(1);
        expect(table.textContent).toContain("1.000");
    });
});

describe("assets", () => {
    it("uploads files by their extension and shows them", async () => {
        api.answers.uploadAsset = ({ body }: Call) => {
            const form = body as FormData;
            const file = form.get("file") as File;
            const created = asset(`ast-${assets.length}`, form.get("kind") as never, file.name);
            assets = [...assets, created];
            return created;
        };
        api.answers.getAssetContent = ({ params }: Call) =>
            fixture(params.assetId === "ast-2" ? "map.yaml" : "map.pgm");
        render(<App />);
        await tab(/Asset/);
        const input = screen.getByLabelText("파일 추가");
        const files = ["map.yaml", "map.pgm"].map((name) => new File(["x"], name));
        await user.upload(input, files);
        expect(api.of("uploadAsset").map(({ body }) => (body as FormData).get("kind"))).toEqual([
            "slam_map_yaml",
            "slam_map_image",
        ]);
        await waitFor(() =>
            expect(FakeRenderer.last!.layer("map").children.length).toBeGreaterThan(0),
        );
        await user.upload(input, new File(["x"], "world.sdf.txt"));
        expect(await screen.findByText(/world.sdf.txt: 지원하지 않는/)).toBeDefined();
    });

    it("converts STEP and shows the result", async () => {
        const job = (state: string, more = {}) => ({
            id: "job-1",
            sessionId: null,
            kind: "CONVERSION",
            state,
            createdAtUnixNs: ns(0),
            startedAtUnixNs: null,
            endedAtUnixNs: null,
            progress: null,
            exitCode: null,
            lastError: null,
            inputRef: "ast-step",
            outputAssetId: null,
            ...more,
        });
        api.answers.convertAssetToGltf = job("QUEUED");
        api.answers.getJob = () => {
            assets = [...assets, asset("ast-gltf", "gltf", "plate.gltf")];
            return job("SUCCEEDED", { outputAssetId: "ast-gltf" });
        };
        render(<App />);
        await tab(/Asset/);
        await press("glTF로 변환");
        expect(await screen.findByText("변환 완료")).toBeDefined();
        expect(await button("숨기기")).toBeDefined();
        await waitFor(() => expect(FakeRenderer.last!.layer("model").children).toHaveLength(1));
        api.answers.convertAssetToGltf = job("FAILED", { lastError: "The AI engine is off" });
        await press("glTF로 변환");
        expect(await screen.findByText(/The AI engine is off/)).toBeDefined();
    });
});

describe("URDF and TF", () => {
    const issue = (severity: string, linkOrFrameId: string | null, message: string) => ({
        code: "MISSING_TF_FRAME",
        severity,
        linkOrFrameId,
        message,
        evidence: {},
        suggestion: "Check robot_state_publisher",
    });
    const report = {
        id: "utr-1",
        urdfAssetId: "ast-urdf",
        sessionId: "ses-1",
        status: "FAIL",
        summary: "2 errors",
        issues: [
            issue("ERROR", "left_wheel", "not in TF"),
            issue("ERROR", "ghost", "unknown"),
            issue("WARNING", "laser", "not in the URDF"),
            issue("INFO", null, "checked"),
        ],
        checkedAtUnixNs: ns(0),
    } as unknown as UrdfTfReport;

    it("groups the issues and marks the frame of one in the 3D view", async () => {
        api.answers.validateUrdfTf = report;
        render(<App />);
        await openReplay();
        await tab(/URDF/);
        const panel = screen.getByRole("tabpanel", { name: /URDF/ });
        await user.selectOptions(within(panel).getByRole("combobox"), "ast-urdf");
        await waitFor(() =>
            expect(FakeRenderer.last!.layer("robot").children.length).toBeGreaterThan(0),
        );
        await press("검증 실행");
        expect(api.of("validateUrdfTf")[0]!.body).toEqual({
            urdfAssetId: "ast-urdf",
            sessionId: "ses-1",
            featureId: "amr",
        });
        const group = (name: string) => screen.findByRole("region", { name });
        expect(within(await group("FAIL 이슈")).getAllByRole("listitem")).toHaveLength(2);
        expect(within(await group("WARN 이슈")).getAllByRole("listitem")).toHaveLength(1);
        expect(within(await group("PASS 이슈")).getAllByRole("listitem")).toHaveLength(1);
        expect(marked()).toBe(0);

        await press(/left_wheel/);
        await waitFor(() => expect(marked()).toBe(1));
        expect((await button(/left_wheel/)).getAttribute("aria-pressed")).toBe("true");
        await press(/ghost/);
        expect(await screen.findByText("3D 화면에 ghost 프레임이 없습니다.")).toBeDefined();
        await waitFor(() => expect(marked()).toBe(0));
        // Only TF knows this one.
        await press(/laser/);
        await waitFor(() => expect(screen.queryByText(/프레임이 없습니다/)).toBeNull());
        expect((await button(/checked/)).hasAttribute("disabled")).toBe(true);
    });

    it("says that the AI engine cannot be reached", async () => {
        api.answers.validateUrdfTf = new Refusal(503, "UNAVAILABLE", "The AI engine is off");
        render(<App />);
        await tab(/URDF/);
        const panel = screen.getByRole("tabpanel", { name: /URDF/ });
        await waitFor(() => within(panel).getByRole("combobox"));
        await user.selectOptions(within(panel).getByRole("combobox"), "ast-urdf");
        await press("검증 실행");
        expect(await screen.findByText(/The AI engine is off/)).toBeDefined();
    });
});

describe("diagnostics", () => {
    const layer = (name: string) => FakeRenderer.last!.layer(name).children;
    const openDiagnosis = async (name: string) => {
        await tab(/AI 진단/);
        await press(name);
        return screen.getByRole("tabpanel", { name: "AI 진단" });
    };

    it("checks a map, shows its defects on it and recommends parameters", async () => {
        assets = [
            asset("ast-map", "slam_map_yaml", "map.yaml"),
            asset("ast-image", "slam_map_image", "map.pgm"),
        ];
        const reports = [slamReport("slr-1", [])];
        api.answers.getAssetContent = ({ params }: Call) =>
            fixture(params.assetId === "ast-map" ? "map.yaml" : "map.pgm");
        api.answers.listSlamMapReports = () => page(reports);
        api.answers.analyzeSlamMap = () => {
            const created = slamReport("slr-2", [
                defect("d-1", "DOUBLE_WALL", 3, 1),
                defect("d-2", "CORRIDOR_SKEW", -4, 2),
            ]);
            reports.push(created);
            return created;
        };
        render(<App />);
        await choose("세션", "ses-1");
        const panel = await openDiagnosis("지도 결함");
        await user.selectOptions(await within(panel).findByLabelText("지도"), "ast-map");
        await waitFor(() => expect(layer("map")).toHaveLength(1));
        await press("지도 검사");
        expect(api.of("analyzeSlamMap")[0]!.body).toEqual({
            mapAssetId: "ast-map",
            sessionId: "ses-1",
        });
        const defects = await within(panel).findByRole("list", { name: "결함" });
        expect(within(defects).getAllByRole("listitem")).toHaveLength(2);
        const checks = within(panel).getByRole("table", { name: "검사 항목" });
        expect(checks.textContent).toMatch(/유령 장애물.*자료 없음.*no scans.*이중 벽.*1건/);
        await waitFor(() => expect(layer("defects")[0]!.children).toHaveLength(4));

        const patches = within(panel).getByRole("region", { name: "파라미터 추천" });
        expect(patches.textContent).toMatch(/- 3.*확인하지 못함.*\+ 5 m/);
        expect(within(patches).queryAllByRole("button")).toEqual([]);

        const { x } = FakeRenderer.last!.camera!.position.clone();
        await press(/A defect at -4/);
        await waitFor(() => expect(FakeRenderer.last!.camera!.position.x).toBeLessThan(x));
        expect((await button(/A defect at -4/)).getAttribute("aria-pressed")).toBe("true");

        // Only the map, and an older report without defects
        await user.click(within(panel).getByLabelText(/스캔과 비교/));
        await press("지도 검사");
        await waitFor(() =>
            expect(api.of("analyzeSlamMap").at(-1)!.body).toEqual({ mapAssetId: "ast-map" }),
        );
        const older = within(panel).getByRole("region", { name: "이전 검사" });
        await user.click(within(older).getByRole("button", { name: /결함 없음/ }));
        await waitFor(() => expect(layer("defects")).toEqual([]));
    });

    it("explains an abort and collects the risk zones", async () => {
        let zones: (typeof riskZone)[] = [];
        const reports: AbortReport[] = [];
        api.answers.listAbortReports = () => page(reports);
        api.answers.listRiskZones = () => page(zones);
        api.answers.analyzeAbort = () => {
            zones = [riskZone];
            reports.push(abortReport(`abr-${reports.length + 1}`));
            return reports.at(-1);
        };
        render(<App />);
        await choose("세션", "ses-1");
        const panel = await openDiagnosis("Abort 원인");
        await user.click((await within(panel).findByText("분석 전")).closest("button")!);
        await press("원인 분석");
        expect(api.of("analyzeAbort")[0]!.body).toEqual({ bundleId: "box-1" });
        const causes = await within(panel).findByRole("region", { name: "원인 후보" });
        expect(causes.textContent).toMatch(/센서·TF 이상.*0\.80.*모델: 위치 추정 이탈/);
        const evidence = within(panel).getByRole("region", { name: "근거" });
        expect(evidence.textContent).toMatch(/Longest gap.*2\.100 s.*0\.500/);
        expect(within(panel).getByText(/기준 안에 있는 지표 1개/)).toBeDefined();
        expect(
            within(panel).getByRole("region", { name: "확인하지 못한 자료" }).textContent,
        ).toContain("costmap");
        // The zone, and where the robot was
        await waitFor(() => expect(layer("zones")[0]!.children).toHaveLength(4));
        await press("위치 보기");
        await press("위험 구역");
        const zone = await within(panel).findByRole("button", { name: /센서·TF 이상/ });
        expect(zone.textContent).toMatch(/Abort 2건.*0\.49/);
        await user.click(zone);
        expect(zone.getAttribute("aria-pressed")).toBe("true");
    });

    it("analyzes all aborts that are left, and stops at the first failure", async () => {
        const ids = ["box-1", "box-2", "box-3"];
        api.answers.listSessionBlackbox = page([
            ...ids.map((id) => ({ ...abortBundle, id })),
            { ...abortBundle, id: "box-4", state: "CAPTURING", observedRange: null },
        ]);
        api.answers.analyzeAbort = ({ body }: Call) => {
            const { bundleId } = body as { bundleId: string };
            return bundleId === "box-1"
                ? new Refusal(503, "UNAVAILABLE", "The AI engine is off")
                : abortReport(`abr-${bundleId}`, { bundleId });
        };
        render(<App />);
        await choose("세션", "ses-1");
        await openDiagnosis("Abort 원인");
        await press("분석하지 않은 Abort 3건 분석");
        expect(await screen.findByText(/The AI engine is off/)).toBeDefined();
        expect(api.of("analyzeAbort").map(({ body }) => body)).toEqual(
            ids.toReversed().map((bundleId) => ({ bundleId })),
        );
    });

    it("opens what is pressed in the viewport", async () => {
        api.answers.listRiskZones = page([riskZone]);
        render(<App />);
        await waitFor(() => expect(layer("zones")).toHaveLength(1));
        await press("2D");
        const canvas = FakeRenderer.last!.domElement;
        vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
        await press("전체 보기"); // the zone is all there is
        fireEvent.pointerMove(canvas, { clientX: 400, clientY: 300 });
        expect((await screen.findByRole("tooltip")).textContent).toContain("Abort 2건");
        fireEvent.pointerMove(canvas, { clientX: 1, clientY: 1 });
        expect(screen.queryByRole("tooltip")).toBeNull();
        // Turning the view is no click.
        fireEvent.pointerDown(canvas, { clientX: 300, clientY: 300 });
        fireEvent.click(canvas, { clientX: 400, clientY: 300 });
        expect(screen.queryByRole("tabpanel", { name: "AI 진단" })).toBeNull();
        fireEvent.pointerDown(canvas, { clientX: 400, clientY: 300 });
        fireEvent.click(canvas, { clientX: 400, clientY: 300 });
        const panel = await screen.findByRole("tabpanel", { name: "AI 진단" });
        expect(screen.queryByRole("tooltip")).toBeNull();
        const zone = within(panel).getByRole("button", { name: /센서·TF 이상/ });
        expect(zone.getAttribute("aria-pressed")).toBe("true");
    });
});
