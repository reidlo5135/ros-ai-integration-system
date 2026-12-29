import json
import logging
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.resources import files
from pathlib import Path
from uuid import uuid4

from .cad import CadBackend
from .contracts import ApiError, cad_request, require, urdf_request
from .diagnostics import abort, slam_map
from .diagnostics.requests import abort_request, slam_map_request
from .urdf_tf import validate

MAX_JSON_BYTES = 8 * 1024 * 1024
LOG = logging.getLogger(__name__)


class Service(ThreadingHTTPServer):
    daemon_threads = False

    def __init__(self, address: tuple[str, int], staging: Path):
        self.cad = CadBackend(staging)
        super().__init__(address, Handler)

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(15)
        return connection, address


class Handler(BaseHTTPRequestHandler):
    server: Service

    def do_GET(self):
        self._handle()

    def do_POST(self):
        self._handle()

    def _body(self):
        content_type = self.headers.get_content_type()
        require(content_type == "application/json", "content-type", "expected application/json")
        header = self.headers.get("Content-Length", "")
        require(
            len(header) <= 10 and header.isascii() and header.isdecimal(),
            "content-length",
            "expected a byte count",
        )
        size = int(header)
        require(
            0 < size <= MAX_JSON_BYTES,
            "content-length",
            "JSON body must be between 1 byte and 8 MiB",
        )
        try:
            data = self.rfile.read(size)
            require(len(data) == size, "body", "incomplete request")
            return json.loads(data.decode("utf-8"))
        except (ValueError, RecursionError, TimeoutError) as error:
            raise ApiError("INVALID_ARGUMENT", "Expected a complete UTF-8 JSON body") from error

    def _handle(self):
        request_id = uuid4().hex
        try:
            if self.command == "GET" and self.path == "/health":
                cad = self.server.cad
                payload = {
                    "schemaVersion": 1,
                    "status": "OK" if cad.available else "DEGRADED",
                    "capabilities": [
                        "urdf-tf",
                        "slam-map",
                        "abort",
                        *(["step-to-gltf"] if cad.available else []),
                    ],
                    "cadBackend": cad.status(),
                }
            elif self.command == "GET" and self.path == "/openapi.json":
                payload = json.loads(
                    files("rais_ai").joinpath("openapi.json").read_text(encoding="utf-8")
                )
            elif self.command == "POST" and self.path == "/v1/urdf-tf/validate":
                payload = validate(urdf_request(self._body()))
            elif self.command == "POST" and self.path == "/v1/cad/step-to-gltf":
                payload = self.server.cad.convert(*cad_request(self._body()))
            elif self.command == "POST" and self.path == "/v1/slam-map/analyze":
                payload = slam_map.analyze(slam_map_request(self._body()))
            elif self.command == "POST" and self.path == "/v1/abort/analyze":
                payload = abort.analyze(abort_request(self._body()))
            else:
                raise ApiError("NOT_FOUND", "No such route", 404)
            content = json.dumps(payload, ensure_ascii=True, allow_nan=False).encode("utf-8")
            status = 200
        except ApiError as error:
            status = error.status
            content = json.dumps(
                {"code": error.code, "message": str(error), "requestId": request_id}
            ).encode("utf-8")
        except Exception:
            LOG.exception("Unhandled service error %s", request_id)
            status = 500
            content = json.dumps(
                {"code": "INTERNAL_ERROR", "message": "Internal error", "requestId": request_id}
            ).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("X-Request-Id", request_id)
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(content)
