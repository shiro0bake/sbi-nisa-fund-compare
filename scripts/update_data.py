#!/usr/bin/env python3
"""日次データ更新スクリプト。

設計方針:
- 証券会社ページのスクレイピングは行わない。data/funds_master.json の
  各ファンド data_source に設定された取得先からのみ取得する。
  採用ソースと規約判断は data/SOURCES.md を参照。
- 対応形式:
  - mufg_api: 三菱UFJアセットマネジメント「ファンド情報API」
    （自社サイトへの組み込みを公式用途とする公開API。認証不要）。
    url は最新ファンド情報（指定ファンド）のエンドポイント。
    基準価額は分配金再投資ではない素の基準価額、純資産総額は円→億円換算。
  - generic_csv: 汎用CSV。code,date,nav,aum_oku（日本語ヘッダー可、
    code 列は省略可。省略時はそのファンドのデータとして扱う）。
    aum_oku は億円単位・省略可。
- 取得・検証に失敗したファンドは既存キャッシュを保持し、全体は止めない。
  結果は data/status.json に記録する（最終成功日時・ステータス・エラー概要）。
- --input-csv CODE=path でローカルCSVを取り込める（手動更新・テスト用）。
- --backfill-mufg-weekly は初回構築用。mufg_api 対象ファンドについて
  設定日から直近まで週次（水曜日＋設定日）で基準日指定APIを取得する。
  日次全期間取得はリクエスト数が過大になるため週次サンプリングとし、
  以後の日次更新で直近分は日次に蓄積される。
- --dry-run ではファイルを書き換えず、検証結果だけ表示する。

使い方:
  python3 scripts/update_data.py                # 設定済み取得先から取得してマージ
  python3 scripts/update_data.py --dry-run      # 検証のみ
  python3 scripts/update_data.py --input-csv 0331418A=./nav.csv
  python3 scripts/update_data.py --backfill-mufg-weekly  # 初回履歴構築（週次）
"""
import argparse
import csv
import io
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JST = timezone(timedelta(hours=9))
USER_AGENT = "sbi-nisa-fund-compare/1.0 (personal static site; daily NAV updater)"
MUFG_API_BASE = "https://developer.am.mufg.jp"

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


def fetch_url(url, timeout=30, retries=2):
    last_err = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as res:
                raw = res.read()
            break
        except Exception as e:  # 一時的な失敗は少し待って再試行
            last_err = e
            if attempt < retries:
                time.sleep(1.0 * (attempt + 1))
    else:
        raise last_err
    for enc in ("utf-8-sig", "cp932"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def parse_mufg_api_text(text, default_code=None):
    """三菱UFJアセットマネジメント ファンド情報APIのJSONを検証して行リストを返す。

    datasets[].nav は基準価額（円、分配金再投資ではない）、
    datasets[].netassets は純資産総額（円）→ 億円に換算する。
    休日等の基準日指定では datasets が空になるため、その場合は例外にする。
    """
    data = json.loads(text)
    datasets = data.get("datasets") or []
    if not datasets:
        result = data.get("result") or {}
        raise ValueError(
            f"APIにデータがありません（status={result.get('status')}, "
            f"errmsg={result.get('errmsg')}）")
    out, invalid = [], 0
    for ds in datasets:
        try:
            code = ds.get("association_fund_cd") or default_code
            if default_code and code != default_code:
                invalid += 1
                continue
            base = str(ds["base_date"])
            d = datetime.strptime(base, "%Y%m%d").date()
            nav = float(ds["nav"])
            if nav <= 0:
                raise ValueError("nav <= 0")
            aum = None
            if ds.get("netassets") is not None:
                aum = round(float(ds["netassets"]) / 1e8, 4)  # 円 → 億円
                if aum < 0:
                    raise ValueError("aum < 0")
            out.append({"code": code, "date": d.isoformat(), "nav": nav, "aum_oku": aum})
        except (ValueError, KeyError, TypeError):
            invalid += 1
    if not out:
        raise ValueError(f"有効なデータ行がありません（不正行 {invalid} 件）")
    return out, invalid


def weekly_backfill_dates(inception, end):
    """設定日＋設定日以降の毎週水曜日（休日と重なりにくい曜日）の日付リスト。"""
    dates = [inception]
    # inception 以降で最初の水曜日（weekday: 月=0 ... 水=2）
    offset = (2 - inception.weekday()) % 7
    d = inception + timedelta(days=offset)
    while d <= end:
        if d != inception:
            dates.append(d)
        d += timedelta(days=7)
    return dates


def backfill_mufg_weekly(funds, end_date, workers=3):
    """mufg_api 対象ファンドの週次履歴を取得する。

    戻り値: (rows, skipped, errors)
    休日等でデータが無い基準日は skipped として数え、エラーにはしない。
    """
    jobs = []
    for fund in funds:
        inception = date.fromisoformat(fund["inception_date"])
        for d in weekly_backfill_dates(inception, end_date):
            jobs.append((fund["code"], d))

    def fetch_one(job):
        code, d = job
        url = (f"{MUFG_API_BASE}/fund_information_date/association_fund_cd/{code}"
               f"/base_date/{d.strftime('%Y%m%d')}")
        time.sleep(0.1)  # 取得間隔を空ける
        text = fetch_url(url)
        rows, _ = parse_mufg_api_text(text, default_code=code)
        return rows

    rows, skipped, errors = [], 0, []
    done = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(fetch_one, job): job for job in jobs}
        for fut, job in futures.items():
            done += 1
            try:
                rows.extend(fut.result())
            except ValueError:
                skipped += 1  # 休日等で基準日のデータなし
            except Exception as e:
                errors.append({"code": job[0], "error": f"{job[1]}: {str(e)[:200]}"})
            if done % 500 == 0:
                print(f"[backfill] {done}/{len(jobs)} 件処理（取得 {len(rows)}行, "
                      f"スキップ {skipped}, エラー {len(errors)}）")
    print(f"[backfill] 完了: 取得 {len(rows)}行, スキップ {skipped}件, エラー {len(errors)}件")
    return rows, skipped, errors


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
    ap.add_argument("--backfill-mufg-weekly", action="store_true",
                    help="初回構築用: mufg_api対象ファンドの設定来週次履歴を取得する")
    ap.add_argument("--workers", type=int, default=3,
                    help="バックフィル時の並列数（既定3）")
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

    # 1) マスターに設定された取得先（API / 公開CSV URL）から取得
    for fund in master["funds"]:
        source = fund.get("data_source") or {}
        url = source.get("url")
        if not url:
            continue
        try:
            text = fetch_url(url)
            if source.get("format") == "mufg_api":
                rows, invalid = parse_mufg_api_text(text, default_code=fund["code"])
            else:
                rows, invalid = parse_csv_text(text, default_code=fund["code"])
            rows = [r for r in rows if r["code"] in known_codes]
            changed_total += merge_rows(series, rows)
            fetched += 1
            print(f"[ok] {fund['code']} {fund['name']}: {len(rows)}行（不正行 {invalid}）")
        except Exception as e:  # 失敗しても既存キャッシュを保持して継続
            errors.append({"code": fund["code"], "error": str(e)[:300]})
            print(f"[error] {fund['code']}: {e}", file=sys.stderr)

    # 1b) 初回構築用バックフィル（週次）
    if args.backfill_mufg_weekly:
        mufg_funds = [f for f in master["funds"]
                      if (f.get("data_source") or {}).get("format") == "mufg_api"]
        if mufg_funds:
            try:
                rows, _skipped, bf_errors = backfill_mufg_weekly(
                    mufg_funds, datetime.now(JST).date(), workers=args.workers)
                rows = [r for r in rows if r["code"] in known_codes]
                changed_total += merge_rows(series, rows)
                errors.extend(bf_errors[:20])  # status.json が膨らまないよう上限
            except Exception as e:
                errors.append({"code": None, "error": f"backfill: {str(e)[:300]}"})
                print(f"[error] backfill: {e}", file=sys.stderr)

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
    funds_with_data = sum(1 for c in known_codes if series.get(c))
    coverage = f"履歴あり {funds_with_data}/{len(known_codes)}ファンド"
    attempted = fetched + len(errors)
    if attempted == 0:
        status_name = "sample" if not has_real_data else "no_sources"
        message = ("取得先（data_source.url）が未設定のため更新していません。"
                   + ("サンプルデータを表示中です。" if not has_real_data else "既存データを表示中です。"))
    elif errors and fetched == 0:
        status_name, message = "error", "全ての取得に失敗しました。最後に成功したデータを表示しています。"
    elif errors:
        status_name, message = "partial", f"一部ファンドの取得に失敗しました（{len(errors)}件）。失敗分は既存データを表示しています（{coverage}）。"
    else:
        status_name, message = "ok", f"{fetched}件の取得先から更新しました（変更 {changed_total}行、{coverage}）。"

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
            history["meta"] = {
                "is_sample": False,
                "updated_at": now_jst_iso(),
                "label": "実データ（三菱UFJアセットマネジメント ファンド情報API／手動CSV取込）",
                "source": "三菱UFJアセットマネジメント ファンド情報API（https://www.am.mufg.jp/tool/webapi/）",
                "nav_type": "基準価額（分配金再投資ではない）",
                "note": "履歴があるのはAPI対象の6ファンドのみ。過去分は週次サンプリング、"
                        "日次更新開始後は日次で蓄積。他8ファンドは規約上の理由で履歴未収録"
                        "（data/SOURCES.md参照）。",
            }
            history["series"] = series
            atomic_write_json(args.history, history)
        atomic_write_json(args.status, status, indent=2)

    if args.strict and errors:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
