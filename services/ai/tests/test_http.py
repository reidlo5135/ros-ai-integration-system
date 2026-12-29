import json
from threading import Thread
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest
from rais_ai.http import Service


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
    assert status == 200 and health["schemaVersion"] == 1 and "urdf-tf" in health["capabilities"]
    status, result, _ = request_ai(
        "/v1/urdf-tf/validate", {"urdfXml": '<robot name="simple"><link name="base"/></robot>'}
    )
    assert status == 200 and result["status"] == "PASS"
    status, result, _ = request_ai("/v1/urdf-tf/validate", {"urdfXml": "<robot>"})
    assert status == 200 and result["status"] == "FAIL"


def test_openapi_describes_all_internal_routes(request_ai):
    status, document, _ = request_ai("/openapi.json")
    assert status == 200 and document["openapi"] == "3.1.0"
    assert set(document["paths"]) == {"/health", "/v1/urdf-tf/validate", "/v1/cad/step-to-gltf"}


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
