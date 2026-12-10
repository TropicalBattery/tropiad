#!/usr/bin/env bash
# Local Linux V3 render validation via Docker (no Vercel deploy).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/reports/phase3-acceptance/video-v3-linux"
mkdir -p "$OUT"

echo "=== V3 Linux container validation ==="
echo "host=$(uname -a)"
node -v
FFMPEG_BIN="$(node -e "console.log(require('ffmpeg-static'))")"
echo "ffmpeg=$FFMPEG_BIN"
ls -la "$FFMPEG_BIN" || true
if [ -f "$(dirname "$FFMPEG_BIN")/LICENSE" ]; then
  head -n 5 "$(dirname "$FFMPEG_BIN")/LICENSE"
fi

/usr/bin/time -v node --import tsx "$ROOT/scripts/phase3-video-v3-render.ts" \
  2> "$OUT/time-stderr.txt" | tee "$OUT/render-stdout.txt" || true

# The render script writes to video-v3 by default; copy key metrics.
cp -f "$ROOT/reports/phase3-acceptance/video-v3/metrics.json" "$OUT/metrics-from-engine.json" || true
cp -f "$ROOT/reports/phase3-acceptance/video-v3/v2-vs-v3-performance.json" "$OUT/v2-vs-v3-performance.json" || true

python3 - <<'PY' || true
import json, os, pathlib
out = pathlib.Path(os.environ.get("OUT", "reports/phase3-acceptance/video-v3-linux"))
# capture basic process snapshot
info = {
  "platform": os.uname()._asdict() if hasattr(os, "uname") else {},
  "note": "Linux container run. Not a Vercel runtime acceptance.",
}
pathlib.Path(out / "linux-summary.json").write_text(json.dumps(info, indent=2))
print("wrote", out / "linux-summary.json")
PY

echo "=== done ==="
