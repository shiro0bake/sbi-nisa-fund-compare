#!/usr/bin/env python3
"""update_data.py の単体テスト（標準ライブラリのみ）。"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import update_data as ud  # noqa: E402

# CSVパース（英語ヘッダー）
rows, invalid = ud.parse_csv_text(
    "code,date,nav,aum_oku\n0331418A,2026-12-11,36599,142123\n0331418A,bad,1,1\n"
)
assert len(rows) == 1 and invalid == 1, (rows, invalid)
assert rows[0]["nav"] == 36599

# CSVパース（日本語ヘッダー・code列なし）
rows, invalid = ud.parse_csv_text(
    "日付,基準価額,純資産総額（億円）\n2026/12/11,\"36,599\",142123\n",
    default_code="0331418A",
)
assert rows[0]["code"] == "0331418A" and rows[0]["date"] == "2026-12-11"

# 必須列なしはエラー
try:
    ud.parse_csv_text("foo,bar\n1,2\n", default_code="X")
    raise AssertionError("should have raised")
except ValueError:
    pass

# マージ（既存日付は上書き、aum省略時は既存を保持）
series = {"A": [{"date": "2026-12-10", "nav": 100.0, "aum_oku": 50.0}]}
changed = ud.merge_rows(series, [
    {"code": "A", "date": "2026-12-10", "nav": 101.0, "aum_oku": None},
    {"code": "A", "date": "2026-12-11", "nav": 102.0, "aum_oku": 51.0},
])
assert changed == 2
assert series["A"][0] == {"date": "2026-12-10", "nav": 101.0, "aum_oku": 50.0}
assert len(series["A"]) == 2

# CLI: サンプルCSV取込 → history/status 生成、再実行で冪等
with tempfile.TemporaryDirectory() as tmp:
    hist = Path(tmp) / "history.json"
    status = Path(tmp) / "status.json"
    cmd = [sys.executable, str(ROOT / "scripts/update_data.py"),
           "--history", str(hist), "--status", str(status),
           "--input-csv", f"0331418A={ROOT / 'sample_import.csv'}"]
    r = subprocess.run(cmd, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    data = json.loads(hist.read_text(encoding="utf-8"))
    assert data["meta"]["is_sample"] is False
    assert len(data["series"]["0331418A"]) >= 3
    st = json.loads(status.read_text(encoding="utf-8"))
    assert st["status"] == "ok" and st["dataset"] == "history.json" and st["last_success_at"]

    # dry-run は書き換えない
    before = hist.read_text(encoding="utf-8")
    r = subprocess.run(cmd + ["--dry-run"], capture_output=True, text=True)
    assert r.returncode == 0 and hist.read_text(encoding="utf-8") == before

    # 存在しないCSVでもクラッシュせず status=error で既存保持
    r = subprocess.run([sys.executable, str(ROOT / "scripts/update_data.py"),
                        "--history", str(hist), "--status", str(status),
                        "--input-csv", "0331418A=/nonexistent.csv"],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    st = json.loads(status.read_text(encoding="utf-8"))
    assert st["status"] == "error" and st["errors"]
    assert json.loads(hist.read_text(encoding="utf-8"))["series"]["0331418A"]

print("test_update_data.py: all passed")
