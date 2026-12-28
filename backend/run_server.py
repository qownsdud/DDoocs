"""PyInstaller entry point for the DDoocs Studio backend."""
from __future__ import annotations

import argparse
import os


def main() -> None:
    parser = argparse.ArgumentParser(description="DDoocs Studio backend server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--data-dir")
    parser.add_argument("--java-bridge-dir")
    parser.add_argument("--frontend-dist")
    parser.add_argument("--desktop-mode", action="store_true")
    args = parser.parse_args()

    overrides = {
        "DDOOCS_WORKSPACE_DIR": args.data_dir,
        "DDOOCS_JAVA_BRIDGE_DIR": args.java_bridge_dir,
        "DDOOCS_FRONTEND_DIST": args.frontend_dist,
        "DDOOCS_DESKTOP_MODE": "1" if args.desktop_mode else None,
    }
    os.environ.update({key: value for key, value in overrides.items() if value})

    # Imported late: the app reads these variables at import time.
    import uvicorn

    from app.main import app

    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
