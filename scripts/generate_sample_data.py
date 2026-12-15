#!/usr/bin/env python3
"""リアルなサンプル履歴データ（基準価額・純資産総額）を生成する。

実データではない。UI・計算ロジックの動作確認用に、カテゴリごとの
ドリフト／ボラティリティと共通市場ファクターで相関のある系列を作る。
乱数は固定シードで再現可能。
"""
import json
import math
import random
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
END = date(2026, 12, 14)
START = date(2020, 12, 15)

# code: (開始基準価額, 年率ドリフト, 年率ボラ, 市場ベータ, 開始純資産[億円], 純資産月次成長率)
PARAMS = {
    "0331418A": (14500, 0.085, 0.155, 1.00, 16000, 0.018),
    "8931217C": (13800, 0.082, 0.155, 1.00, 700, 0.012),
    "47312197": (11200, 0.084, 0.156, 1.00, 200, 0.010),
    "03311187": (16500, 0.105, 0.175, 1.12, 15000, 0.016),
    "89311199": (14200, 0.104, 0.175, 1.12, 5000, 0.015),
    "89311216": (11800, 0.103, 0.178, 1.13, 300, 0.030),
    "55314241": (10000, 0.104, 0.176, 1.12, 3, 0.045),
    "03319172": (15200, 0.088, 0.160, 1.03, 2800, 0.010),
    "2931113C": (19800, 0.088, 0.160, 1.03, 3200, 0.009),
    "03317172": (16800, 0.075, 0.145, 0.62, 1800, 0.012),
    "89311237": (10000, 0.082, 0.165, 0.70, 60, 0.030),
    "0331C177": (12400, 0.055, 0.185, 0.85, 1200, 0.007),
    "03312175": (12800, 0.042, 0.075, 0.42, 1800, 0.008),
    "29313158": (14200, 0.040, 0.070, 0.40, 400, 0.014),
}


def business_days(start, end):
    d = start
    while d <= end:
        if d.weekday() < 5:
            yield d
        d += timedelta(days=1)


def main():
    master = json.loads((ROOT / "data/funds_master.json").read_text(encoding="utf-8"))
    days = list(business_days(START, END))
    rng_market = random.Random(20261215)
    # 共通市場ファクター（日次リターン）。局面変化を入れるためドリフトを周期変動させる。
    market = []
    for i, _ in enumerate(days):
        regime = 0.00035 * math.sin(i / 260.0 * 2 * math.pi) - 0.00012
        market.append(rng_market.gauss(0.00032 + regime, 0.0098))

    series = {}
    for fund in master["funds"]:
        code = fund["code"]
        nav0, drift, vol, beta, aum0, aum_growth = PARAMS[code]
        inception = date.fromisoformat(fund["inception_date"])
        rng = random.Random(hash(code) & 0xFFFFFFFF)
        idio_vol = math.sqrt(max(vol**2 - (beta * 0.155) ** 2, 0.03**2))
        nav, aum = float(nav0), float(aum0)
        rows = []
        for i, d in enumerate(days):
            if d < inception:
                continue
            if rows:
                r = (drift / 252.0) + beta * (market[i] - 0.00032) + rng.gauss(0, idio_vol / math.sqrt(252))
                nav *= math.exp(r)
                # 純資産: 基準価額変動 + 資金流入（月次成長を日割り＋ノイズ）
                flow = aum_growth / 21.0 + rng.gauss(0, 0.0012)
                aum *= math.exp(r + flow)
            rows.append({"date": d.isoformat(), "nav": round(nav, 1), "aum_oku": round(aum, 1)})
        series[code] = rows

    out = {
        "meta": {
            "is_sample": True,
            "label": "サンプルデータ（実データではありません）",
            "generated_at": "2026-12-15T07:00:00+09:00",
            "frequency": "business_daily",
            "note": "scripts/generate_sample_data.py が固定シードで生成。実データへ差し替える場合は data/history.json を用意し data/status.json の dataset を切り替える。",
        },
        "series": series,
    }
    (ROOT / "data/history_sample.json").write_text(
        json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    status = {
        "dataset": "history_sample.json",
        "is_sample": True,
        "last_success_at": "2026-12-15T07:00:00+09:00",
        "last_attempt_at": "2026-12-15T07:00:00+09:00",
        "status": "sample",
        "message": "サンプルデータを表示中です。実データ取得先（funds_master.json の data_source.url）は未設定です。",
        "errors": [],
    }
    (ROOT / "data/status.json").write_text(
        json.dumps(status, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    total = sum(len(v) for v in series.values())
    print(f"generated {len(series)} funds, {total} rows")


if __name__ == "__main__":
    main()
