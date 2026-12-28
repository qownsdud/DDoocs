#!/usr/bin/env bash
# DDoocs Studio: check the build outputs, then serve the app and API on one port.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
missing=0

if [[ ! -f "$ROOT_DIR/java-bridge/build/ddoocs-bridge.jar" ]]; then
  missing=1
  cat >&2 <<'EOF'
[누락] java-bridge/build/ddoocs-bridge.jar — 프로젝트 루트에서 실행하세요:
  mkdir -p java-bridge/build/classes
  javac -encoding UTF-8 -cp "java-bridge/lib/*" -d java-bridge/build/classes $(find java-bridge/src -name '*.java')
  jar cf java-bridge/build/ddoocs-bridge.jar -C java-bridge/build/classes .
EOF
fi

if [[ ! -x "$ROOT_DIR/backend/.venv/bin/uvicorn" ]]; then
  missing=1
  cat >&2 <<'EOF'
[누락] backend/.venv/bin/uvicorn — 프로젝트 루트에서 실행하세요:
  python3 -m venv backend/.venv
  backend/.venv/bin/pip install -e "./backend[dev]"
EOF
fi

if [[ ! -f "$ROOT_DIR/frontend/dist/index.html" ]]; then
  missing=1
  cat >&2 <<'EOF'
[누락] frontend/dist/index.html — 프로젝트 루트에서 실행하세요:
  (cd frontend && npm install && npm run build)
EOF
fi

if (( missing )); then
  exit 1
fi

cat <<'EOF'

  DDoocs Studio
  http://127.0.0.1:8000   (종료: Ctrl+C)

EOF

cd "$ROOT_DIR/backend" && exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
