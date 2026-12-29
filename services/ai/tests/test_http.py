import json
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import numpy as np
import pytest
import slam_worlds as worlds
from rais_ai.http import Service
from training.abort_data import TRAINING, make


@pytest.fixture
def request_ai(tmp_path):
    with Service(("127.0.0.1", 0), tmp_path) as service:
        thread = Thread(target=service.serve_forever)
        thread.start()

        def request(path, body=None):
            host, port = service.server_address
            req = Request(
                f"http://{host}:{port}{path}",
                data=None if body is None else json.dumps(body).encode(),
                headers={"Content-Type": "application/json"},
            )
            try:
                response = urlopen(req, timeout=10)
            except HTTPError as error:
                response = error
            with response:
                return response.status, json.load(response), response.headers["X-Request-Id"]

        try:
            yield request
        finally:
            service.shutdown()
            thread.join()


def test_health_and_read_only_validation(request_ai):
    status, health, _ = request_ai("/health")
    assert status == 200 and health["schemaVersion"] == 1
    assert {"urdf-tf", "slam-map", "abort"} <= set(health["capabilities"])
    status, result, _ = request_ai(
        "/v1/urdf-tf/validate", {"urdfXml": '<robot name="simple"><link name="base"/></robot>'}
    )
    assert status == 200 and result["status"] == "PASS"
    status, result, _ = request_ai("/v1/urdf-tf/validate", {"urdfXml": "<robot>"})
    assert status == 200 and result["status"] == "FAIL"


def test_openapi_describes_all_internal_routes(request_ai):
    status, document, _ = request_ai("/openapi.json")
    assert status == 200 and document["openapi"] == "3.1.0"
    assert set(document["paths"]) == {
        "/health",
        "/v1/urdf-tf/validate",
        "/v1/cad/step-to-gltf",
        "/v1/slam-map/analyze",
        "/v1/abort/analyze",
    }


def test_errors_use_contract_codes_and_request_ids(request_ai):
    for path, body, expected_status, code in [
        ("/missing", None, 404, "NOT_FOUND"),
        ("/v1/urdf-tf/validate", {"urdfXml": ""}, 400, "INVALID_ARGUMENT"),
        (
            "/v1/urdf-tf/validate",
            {"urdfXml": "<robot/>", "sessionId": "1"},
            400,
            "INVALID_ARGUMENT",
        ),
        (
            "/v1/cad/step-to-gltf",
            {"inputKey": "../a.stp", "outputKey": "a.gltf"},
            400,
            "INVALID_ARGUMENT",
        ),
    ]:
        status, payload, request_id = request_ai(path, body)
        assert status == expected_status and payload["code"] == code
        assert (
            set(payload) == {"code", "message", "requestId"} and request_id == payload["requestId"]
        )


def test_diagnostics(request_ai):
    image = worlds.pgm(worlds.survey(worlds.office(2), 2).image)
    status, result, _ = request_ai("/v1/slam-map/analyze", worlds.request(image))
    assert status == 200 and result["status"] == "OK" and len(result["checks"]) == 4
    body = make("LOCALIZATION_DRIFT", np.random.default_rng(1), TRAINING)
    status, result, _ = request_ai("/v1/abort/analyze", body)
    assert status == 200 and result["analysis"]["rootCause"] == "LOCALIZATION_DRIFT"
    assert result["riskZones"][0]["reportIds"] == ["abr-this"]


@pytest.mark.parametrize(
    "path, change",
    [
        ("slam-map", {"scans": [{}]}),
        ("slam-map", {"parameters": [{"nodeName": "/amcl", "values": {"alpha1": float("inf")}}]}),
        ("slam-map", {"map": {}}),
        ("slam-map", {"extra": 1}),
        ("abort", {"window": {"fromS": 1, "toS": 2}}),
        ("abort", {"odometry": [{"offsetS": 0}]}),
        ("abort", {"costmap": {"width": 1}}),
        ("abort", {"history": [{"x": 0, "y": 0, "reportId": "a", "rootCause": "X", "uncertaintyM": 0}]}),
        ("abort", {"reportId": "no spaces"}),
    ],
)  # fmt: skip
def test_diagnostics_refuse_what_the_contract_refuses(request_ai, path, change):
    if path == "abort":
        body = make(None, np.random.default_rng(1), TRAINING)
    else:
        body = worlds.request(np.zeros((4, 4), np.uint8))
    status, payload, _ = request_ai(f"/v1/{path}/analyze", {**body, **change})
    assert status == 400 and payload["code"] == "INVALID_ARGUMENT"
