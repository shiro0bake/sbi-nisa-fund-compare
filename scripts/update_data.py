#!/usr/bin/env python3
"""日次データ更新スクリプト。

設計方針:
- 証券会社ページのスクレイピングは行わない。data/funds_master.json の
  各ファンド data_source.url に、投資信託協会や運用会社が公式に公開する
  CSV 等の URL を設定した場合のみ取得する（規約・利用条件は設定者が確認）。
- 汎用CSV形式: code,date,nav,aum_oku（日本語ヘッダー可、code 列は省略可。
  省略時はそのファンドのデータとして扱う）。aum_oku は億円単位・省略可。
- 取得・検証に失敗したファンドは既存キャッシュを保持し、全体は止めない。
  結果は data/status.json に記録する（最終成功日時・ステータス・エラー概要）。
- --input-csv CODE=path でローカルCSVを取り込める（手動更新・テスト用）。
- --dry-run ではファイルを書き換えず、検証結果だけ表示する。

使い方:
  python3 scripts/update_data.py                # 設定済みURLから取得してマージ
  python3 scripts/update_data.py --dry-run      # 検証のみ
  python3 scripts/update_data.py --input-csv 0331418A=./nav.csv
"""
import argparse
import csv
import io
import json
import os
import sys
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JST = timezone(timedelta(hours=9))
USER_AGENT = "sbi-nisa-fund-compare/1.0 (personal static site; daily NAV updater)"

HEADER_ALIASES = {
    "code": ("code", "協会コード", "ファンドコード", "投信協会コード"),
    "date": ("date", "日付", "基準日"),
    "nav": ("nav", "基準価額"),
    "aum_oku": ("aum_oku", "aum", "純資産総額（億円）", "純資産総額", "純資産"),
}


def now_jst_iso():
    return datetime.now(JST).isoformat(timespec="seconds")


def parse_csv_text(text, default_code=None):
    """汎用CSVを検証して [{code,date,nav,aum_oku}] を返す。不正行は数えて除外。"""
    text = text.lstrip("\ufeff")
    reader = csv.reader(io.StringIO(text))
    rows = [r for r in reader if any(c.strip() for c in r)]
    if len(rows) < 2:
        raise ValueError("CSVにデータ行がありません")
    header = [h.strip().lower() for h in rows[0]]
    col = {}
    for key, aliases in HEADER_ALIASES.items():
        col[key] = next((i for i, h in enumerate(header) if any(a in h for a in aliases)), None)
    if col["date"] is None or col["nav"] is None:
        raise ValueError(f"必須列（date, nav）が見つかりません: header={rows[0]}")
    if col["code"] is None and not default_code:
        raise ValueError("code列が無く、対象ファンドも指定されていません")

    out, invalid = [], 0
    for cells in rows[1:]:
        try:
            code = cells[col["code"]].strip() if col["code"] is not None else default_code
            date = cells[col["date"]].strip().replace("/", "-")
            datetime.strptime(date, "%Y-%m-%d")
            nav = float(cells[col["nav"]].replace(",", "").strip())
            if nav <= 0:
                raise ValueError("nav <= 0")
            aum = None
            if col["aum_oku"] is not None and cells[col["aum_oku"]].strip():
                aum = float(cells[col["aum_oku"]].replace(",", "").strip())
                if aum < 0:
                    raise ValueError("aum < 0")
            out.append({"code": code, "date": date, "nav": nav, "aum_oku": aum})
        except (ValueError, IndexError):
            invalid += 1
    if not out:
        raise ValueError(f"有効なデータ行がありません（不正行 {invalid} 件）")
    return out, invalid


def fetch_url(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        raw = res.read()
    for enc in ("utf-8-sig", "cp932"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def load_json(path, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def atomic_write_json(path, obj, indent=None):
    path = Path(path)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=indent,
                               separators=None if indent else (",", ":")), encoding="utf-8")
    os.replace(tmp, path)


def merge_rows(series, new_rows):
    """series: {code: [{date,nav,aum_oku}]} にマージし、追加/更新件数を返す。"""
    changed = 0
    by_code = {}
    for r in new_rows:
        by_code.setdefault(r["code"], []).append(r)
    for code, rows in by_code.items():
        existing = {r["date"]: r for r in series.get(code, [])}
        for r in rows:
            old = existing.get(r["date"])
            merged = {"date": r["date"], "nav": r["nav"],
                      "aum_oku": r["aum_oku"] if r["aum_oku"] is not None else (old or {}).get("aum_oku")}
            if old != merged:
                changed += 1
            existing[r["date"]] = merged
        series[code] = [existing[d] for d in sorted(existing)]
    return changed


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--master", default=str(ROOT / "data/funds_master.json"))
    ap.add_argument("--history", default=str(ROOT / "data/history.json"),
                    help="実データ履歴の出力先（既存があればマージ元）")
    ap.add_argument("--status", default=str(ROOT / "data/status.json"))
    ap.add_argument("--input-csv", action="append", default=[],
                    metavar="CODE=PATH", help="ローカルCSVを取り込む（複数可）")
    ap.add_argument("--dry-run", action="store_true", help="書き込まず検証のみ")
    ap.add_argument("--strict", action="store_true", help="エラーがあれば終了コード1")
    args = ap.parse_args(argv)

    master = load_json(args.master, None)
    if not master or "funds" not in master:
        print(f"マスターデータを読めません: {args.master}", file=sys.stderr)
        return 2
    known_codes = {f["code"] for f in master["funds"]}

    history = load_json(args.history, {"meta": {"is_sample": False}, "series": {}})
    series = history.get("series", {})
    prev_status = load_json(args.status, {})

    errors, fetched, changed_total = [], 0, 0

    # 1) マスターに設定された公開CSV URLから取得
    for fund in master["funds"]:
        source = fund.get("data_source") or {}
        url = source.get("url")
        if not url:
            continue
        try:
            text = fetch_url(url)
            rows, invalid = parse_csv_text(text, default_code=fund["code"])
            rows = [r for r in rows if r["code"] in known_codes]
            changed_total += merge_rows(series, rows)
            fetched += 1
            print(f"[ok] {fund['code']} {fund['name']}: {len(rows)}行（不正行 {invalid}）")
        except Exception as e:  # 失敗しても既存キャッシュを保持して継続
            errors.append({"code": fund["code"], "error": str(e)[:300]})
            print(f"[error] {fund['code']}: {e}", file=sys.stderr)

    # 2) ローカルCSV取込
    for spec in args.input_csv:
        if "=" not in spec:
            errors.append({"code": None, "error": f"--input-csv の形式が不正です: {spec}"})
            continue
        code, path = spec.split("=", 1)
        try:
            text = Path(path).read_text(encoding="utf-8-sig")
            rows, invalid = parse_csv_text(text, default_code=code)
            unknown = {r["code"] for r in rows} - known_codes
            if unknown:
                print(f"[warn] マスターに無いコードを無視: {sorted(unknown)}", file=sys.stderr)
            rows = [r for r in rows if r["code"] in known_codes]
            changed_total += merge_rows(series, rows)
            fetched += 1
            print(f"[ok] CSV取込 {code}: {len(rows)}行（不正行 {invalid}）")
        except Exception as e:
            errors.append({"code": code, "error": str(e)[:300]})
            print(f"[error] CSV取込 {code}: {e}", file=sys.stderr)

    has_real_data = any(series.get(c) for c in known_codes)
    attempted = fetched + len(errors)
    if attempted == 0:
        status_name = "sample" if not has_real_data else "no_sources"
        message = ("取得先（data_source.url）が未設定のため更新していません。"
                   + ("サンプルデータを表示中です。" if not has_real_data else "既存データを表示中です。"))
    elif errors and fetched == 0:
        status_name, message = "error", "全ての取得に失敗しました。最後に成功したデータを表示しています。"
    elif errors:
        status_name, message = "partial", f"一部ファンドの取得に失敗しました（{len(errors)}件）。失敗分は既存データを表示しています。"
    else:
        status_name, message = "ok", f"{fetched}件の取得先から更新しました（変更 {changed_total}行）。"

    status = {
        "dataset": "history.json" if has_real_data else "history_sample.json",
        "is_sample": not has_real_data,
        "last_success_at": now_jst_iso() if fetched > 0 else prev_status.get("last_success_at"),
        "last_attempt_at": now_jst_iso(),
        "status": status_name,
        "message": message,
        "errors": errors,
    }
    print(json.dumps(status, ensure_ascii=False, indent=2))

    if args.dry_run:
        print("[dry-run] ファイルは書き換えていません")
    else:
        if has_real_data:
            history["meta"] = {"is_sample": False, "updated_at": now_jst_iso(),
                               "label": "実データ（公開CSV/手動CSV取込）"}
            history["series"] = series
            atomic_write_json(args.history, history)
        atomic_write_json(args.status, status, indent=2)

    if args.strict and errors:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
