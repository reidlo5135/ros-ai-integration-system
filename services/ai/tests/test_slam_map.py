import struct
import zlib

import numpy as np
import pytest
import slam_worlds as worlds
from rais_ai.contracts import ApiError
from rais_ai.diagnostics.grid import Grid, components, distances
from rais_ai.diagnostics.slam_map import analyze

SEED = 2


def kinds(result) -> set:
    return {defect["kind"] for defect in result["defects"]}


def box(defect) -> tuple:
    return tuple(defect["region"]["boundingBox"][key] for key in ("minX", "minY", "maxX", "maxY"))


@pytest.fixture(scope="module")
def world():
    return worlds.office(SEED)


@pytest.fixture(scope="module")
def clean(world):
    return worlds.survey(world, SEED).image


@pytest.fixture(scope="module")
def scans(world):
    return worlds.drive(world, SEED)


def test_a_good_map_has_no_defects(clean, scans):
    result = analyze(worlds.request(clean, scans))
    assert result["status"] == "OK" and result["defects"] == [] == result["parameterPatches"]
    assert [check["state"] for check in result["checks"]] == ["CHECKED"] * 4
    assert result["scanMatch"]["inlierRatio"] > 0.9 and result["scanMatch"]["residualP50M"] < 0.06


def test_false_alarms_are_rare():
    """Eight buildings that were not used to choose the limits."""
    alarms = 0
    for seed in range(3000, 3008):
        world = worlds.office(seed)
        request = worlds.request(worlds.survey(world, seed).image, worlds.drive(world, seed))
        alarms += analyze(request)["status"] != "OK"
    assert alarms <= 1


def test_drift_where_the_robot_was_wrong(world, clean):
    def believed(i, n, pose):
        return (pose[0] + 0.35, pose[1] + 0.2, pose[2]) if 4 <= i < 16 else pose

    drive = worlds.drive(world, SEED, believed)
    result = analyze(worlds.request(clean, drive))
    [drift] = [defect for defect in result["defects"] if defect["kind"] == "DRIFT"]
    assert drift["severity"] == "ERROR" and drift["evidence"]["scans"] == 12
    assert drift["evidence"]["medianOffsetM"] == pytest.approx(0.40, abs=0.08)
    assert (drift["evidence"]["fromS"], drift["evidence"]["toS"]) == (4, 15)
    west, _, east, _ = box(drift)
    assert west < drive[4][0][0] < drive[15][0][0] < east
    assert drift["evidence"]["scope"] == "local"
    patches = {(patch["node"], patch["parameter"]) for patch in result["parameterPatches"]}
    assert ("slam_toolbox", "loop_search_maximum_distance") in patches and (
        "amcl",
        "alpha1",
    ) in patches


def test_ghost_of_something_that_left(world, scans):
    image = worlds.survey(world, SEED, only_early=[(9.0, 5.5, 0.6, 0.6)]).image
    result = analyze(worlds.request(image, scans))
    assert kinds(result) == {"GHOST_OBSTACLE"}
    for defect in result["defects"]:
        west, south, east, north = box(defect)
        assert 8.7 < west < east < 9.9 and 5.2 < south < north < 6.4
    assert {patch["parameter"] for patch in result["parameterPatches"]} == {
        "occupancy_threshold", "min_pass_through", "do_beamskip"
    }  # fmt: skip
    # Without scans nobody can tell a ghost from a box.
    assert "GHOST_OBSTACLE" not in kinds(analyze(worlds.request(image)))


def test_double_wall_needs_only_the_map(world):
    def believed(i, n, pose):
        return worlds.compose(pose, (0, 0.25, 0)) if i >= 2 * n / 3 else pose

    result = analyze(worlds.request(worlds.survey(world, SEED, believed).image))
    assert result["status"] == "DEFECTS_FOUND" and kinds(result) == {"DOUBLE_WALL"}
    assert {check["kind"] for check in result["checks"] if check["state"] == "NO_DATA"} == {
        "DRIFT", "GHOST_OBSTACLE"
    }  # fmt: skip
    longest = max(result["defects"], key=lambda defect: defect["evidence"]["lengthM"])
    assert 0.1 <= longest["evidence"]["gapM"] <= 0.25 and longest["evidence"]["lengthM"] > 3


def bent_corridor(degrees: float) -> np.ndarray:
    """A hall with a long corridor that leaves it, turned by mistake."""
    turn = np.radians(degrees)
    world = worlds.World(
        20,
        12,
        [(0, 0, 8, 0.2), (0, 0, 0.2, 12), (0, 11.8, 8, 0.2), (7.8, 0, 0.2, 5), (7.8, 7, 0.2, 5)],
    )
    for y in (5.0, 7.0):
        end = (8 + 10 * np.cos(turn), y + 10 * np.sin(turn))
        world.slanted.append((8, y, *end, 0.2))
    rng = np.random.default_rng(0)
    solid = world.solid()
    poses = [(x, y, 0) for x in (2, 4, 6) for y in (3, 6, 9)]
    poses += [(8 + r * np.cos(turn), 6 + r * np.sin(turn), turn) for r in np.arange(0, 9)]
    return worlds.draw([(pose, worlds.ranges(solid, pose, 0.01, rng)) for pose in poses])


def test_corridor_that_is_turned_against_the_building():
    result = analyze(worlds.request(bent_corridor(5.5)))
    skew = [defect for defect in result["defects"] if defect["kind"] == "CORRIDOR_SKEW"]
    assert (
        len(skew) == 1 and skew[0]["evidence"]["wallFaces"] >= 2 and skew[0]["severity"] == "ERROR"
    )
    assert skew[0]["evidence"]["turnDeg"] == pytest.approx(5.5, abs=0.6)
    assert kinds(analyze(worlds.request(bent_corridor(0)))) == set()
    # 30 degrees is architecture.
    assert "CORRIDOR_SKEW" not in kinds(analyze(worlds.request(bent_corridor(30))))


@pytest.mark.parametrize("degrees", [-11, -7.5, -4.5, 4, 6, 9, 11])
def test_corridor_is_found_at_any_angle_that_is_no_architecture(degrees):
    [skew] = analyze(worlds.request(bent_corridor(degrees)))["defects"]
    assert skew["kind"] == "CORRIDOR_SKEW"
    assert skew["evidence"]["turnDeg"] == pytest.approx(degrees, abs=0.6)


@pytest.mark.parametrize("degrees", [-14, -1, 1, 14])
def test_corridor_within_the_noise_or_far_from_the_right_angle(degrees):
    assert "CORRIDOR_SKEW" not in kinds(analyze(worlds.request(bent_corridor(degrees))))


def test_recommendations_start_from_the_values_of_the_robot(world, scans):
    image = worlds.survey(world, SEED, only_early=[(9.0, 5.5, 0.6, 0.6)]).image
    snapshot = [
        {
            "nodeName": "/robot1/slam_toolbox",
            "values": {"occupancy_threshold": 0.4, "min_pass_through": 2},
        }
    ]
    [patch] = analyze(worlds.request(image, scans, snapshot))["parameterPatches"]
    assert patch["parameter"] == "min_pass_through" and patch["basis"] == "SNAPSHOT"
    assert (patch["currentValue"], patch["recommendedValue"]) == (2, 3)


def test_a_map_of_somewhere_else(clean):
    other = worlds.drive(worlds.office(11), 11)
    result = analyze(worlds.request(clean, other))
    drifts = [defect for defect in result["defects"] if defect["kind"] == "DRIFT"]
    assert drifts and all(drift["evidence"]["scope"] == "global" for drift in drifts)
    assert result["checks"][1]["state"] == "NO_DATA" and "GHOST_OBSTACLE" not in kinds(result)


def test_too_little_data_is_no_result(clean, scans):
    result = analyze(worlds.request(clean, scans[:5]))
    assert (
        result["checks"][0]["state"] == "NO_DATA"
        and "5 usable scans" in result["checks"][0]["reason"]
    )
    assert result["scanMatch"] is None and result["missing"]
    unknown = analyze(worlds.request(np.full((40, 40), 205, np.uint8), scans))
    assert unknown["status"] == "NO_DATA" and unknown["defects"] == []


def png(image: np.ndarray, filters, channels: int = 1) -> bytes:
    """Rows from the bottom, like the images of slam_worlds."""
    pixels = np.repeat(image[::-1, :, None], channels, axis=2)
    if channels in (2, 4):
        pixels = pixels.copy()
        pixels[:, :, -1] = 255
    lines = pixels.reshape(len(pixels), -1).astype(int)
    before = np.vstack([np.zeros_like(lines[:1]), lines[:-1]])
    left = np.hstack([np.zeros_like(lines[:, :channels]), lines[:, :-channels]])
    corner = np.hstack([np.zeros_like(lines[:, :channels]), before[:, :-channels]])
    p = left + before - corner
    pa, pb, pc = abs(p - left), abs(p - before), abs(p - corner)
    paeth = np.where((pa <= pb) & (pa <= pc), left, np.where(pb <= pc, before, corner))
    guesses = (0 * lines, left, before, (left + before) // 2, paeth)
    raw = b"".join(
        bytes([kind]) + ((lines[i] - guesses[kind][i]) % 256).astype(np.uint8).tobytes()
        for i, kind in ((i, filters[i % len(filters)]) for i in range(len(lines)))
    )

    def chunk(kind, data):
        return (
            struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        )

    color = {1: 0, 2: 4, 3: 2, 4: 6}[channels]
    header = struct.pack(">IIBBBBB", image.shape[1], image.shape[0], 8, color, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


def test_all_formats_of_map_saver_mean_the_same(clean):
    small = clean[100:180, 60:200]
    expected = Grid.load(worlds.map_request(worlds.pgm(small)))
    assert expected.occupied.any() and expected.free.any()
    ascii_pgm = b"P2 # comment\n%d %d\n255\n" % small.shape[::-1] + b" ".join(
        b"%d" % value for value in small[::-1].ravel()
    )
    images = [ascii_pgm] + [png(small, (0, 1, 2, 3, 4), channels) for channels in (1, 2, 3, 4)]
    for grid in [Grid.load(worlds.map_request(image)) for image in images] + [
        Grid.load(worlds.map_request(worlds.pgm(255 - small), negate=True)),
        # Before Jazzy, map_saver stored this value. 205 still means unknown.
        Grid.load(worlds.map_request(worlds.pgm(small), freeThreshold=0.25)),
    ]:
        assert np.array_equal(grid.occupied, expected.occupied)
        assert np.array_equal(grid.free, expected.free)


@pytest.mark.parametrize(
    "content",
    [b"GIF89a", b"P5\n10 10\n255\nshort", b"P5\n0 10\n255\n", b"P5\n99999 99999\n255\n", b"P5",
     png(np.zeros((4, 4), np.uint8), (0,))[:46]],
)  # fmt: skip
def test_damaged_images_are_refused(content):
    with pytest.raises(ApiError):
        Grid.load(worlds.map_request(content))


def test_regions_follow_the_origin_of_the_map(world, scans):
    """The same map with another origin: every region moves and turns with it."""
    image = worlds.survey(world, SEED, only_early=[(9.0, 5.5, 0.6, 0.6)]).image
    turn = (3.0, -1.0, 0.7)
    moved = [(worlds.compose(pose, turn), seen) for pose, seen in scans]
    x, y, yaw = worlds.compose((-2.0, -2.0, 0.0), turn)
    before = analyze(worlds.request(image, scans))["defects"]
    after = analyze(worlds.request(image, moved, origin={"x": x, "y": y, "yaw": yaw}))["defects"]
    assert len(before) == len(after) > 0
    for old, new in zip(before, after):
        for a, b in zip(old["region"]["polygon"], new["region"]["polygon"]):
            assert worlds.compose((a["x"], a["y"], 0), turn)[:2] == pytest.approx(
                (b["x"], b["y"]), abs=0.01
            )


def test_distances_and_components_agree_with_the_definition():
    rng = np.random.default_rng(0)
    mask = rng.random((23, 31)) < 0.03
    points = np.argwhere(mask)
    y, x = np.mgrid[0:23, 0:31]
    exact = np.hypot(y[..., None] - points[:, 0], x[..., None] - points[:, 1]).min(axis=2)
    found = distances(mask, 5)
    assert np.allclose(np.where(exact <= 5, exact, 6), np.where(found <= 5, found, 6), atol=1e-5)
    cells = np.flatnonzero(
        np.array([[1, 1, 0, 0, 1], [0, 0, 1, 0, 1], [0, 0, 0, 0, 0], [1, 0, 0, 1, 0]])
    )
    assert components(cells, (4, 5)).tolist() == [0, 0, 1, 0, 1, 2, 3]
