import argparse
import logging
import os
import signal
from pathlib import Path

from .http import Service


def stop_on_signal(_signum, _frame):
    raise KeyboardInterrupt


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the RAIS internal AI HTTP service")
    parser.add_argument("--host", default=os.environ.get("RAIS_AI_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=os.environ.get("RAIS_AI_PORT", "8000"))
    parser.add_argument(
        "--staging-root", type=Path, default=os.environ.get("RAIS_AI_STAGING_DIR", "data/staging")
    )
    config = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    with Service((config.host, config.port), config.staging_root) as server:
        signal.signal(signal.SIGTERM, stop_on_signal)
        host, port = server.server_address
        print(f"Listening on http://{host}:{port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
