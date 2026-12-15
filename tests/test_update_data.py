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

# 三菱UFJ API JSONパース（純資産は円→億円換算、コード不一致は不正行）
rows, invalid = ud.parse_mufg_api_text(
    json.dumps({"result": {"status": 200}, "datasets": [
        {"association_fund_cd": "0331418A", "base_date": "20261215",
         "nav": 35476, "netassets": 13812926777229},
        {"association_fund_cd": "03311187", "base_date": "20261215",
         "nav": 1, "netassets": 100000000},
    ]}),
    default_code="0331418A",
)
assert len(rows) == 1 and invalid == 1, (rows, invalid)
assert rows[0]["date"] == "2026-12-15" and rows[0]["nav"] == 35476
assert abs(rows[0]["aum_oku"] - 138129.2678) < 0.001, rows[0]

# 休日等で datasets が空なら例外（バックフィルではスキップ扱い）
try:
    ud.parse_mufg_api_text(
        json.dumps({"result": {"status": 404, "errmsg": "業務エラーが発生しました。"},
                    "datasets": []}),
        default_code="0331418A")
    raise AssertionError("should have raised")
except ValueError:
    pass

# 週次バックフィル日付: 設定日＋水曜日
from datetime import date  # noqa: E402
dates = ud.weekly_backfill_dates(date(2018, 10, 31), date(2018, 11, 30))
assert dates[0] == date(2018, 10, 31)  # 設定日（水曜）
assert all(d.weekday() == 2 for d in dates), dates
assert dates == sorted(set(dates))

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
# （実マスターはAPI取得先が設定されているため、テストでは取得先なしの
#   一時マスターを使い、ネットワークに触れない）
with tempfile.TemporaryDirectory() as tmp:
    hist = Path(tmp) / "history.json"
    status = Path(tmp) / "status.json"
    master = Path(tmp) / "funds_master.json"
    real_master = json.loads((ROOT / "data/funds_master.json").read_text(encoding="utf-8"))
    for f in real_master["funds"]:
        f["data_source"] = {"format": "generic_csv", "type": "csv_url", "url": None}
    master.write_text(json.dumps(real_master, ensure_ascii=False), encoding="utf-8")
    cmd = [sys.executable, str(ROOT / "scripts/update_data.py"),
           "--master", str(master),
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
                        "--master", str(master),
                        "--history", str(hist), "--status", str(status),
                        "--input-csv", "0331418A=/nonexistent.csv"],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    st = json.loads(status.read_text(encoding="utf-8"))
    assert st["status"] == "error" and st["errors"]
    assert json.loads(hist.read_text(encoding="utf-8"))["series"]["0331418A"]

print("test_update_data.py: all passed")
