/* 指標計算ロジック（ブラウザ / Node テスト共用） */
(function (global) {
  "use strict";

  function effectiveCostPct(fund) {
    if (fund == null || fund.trust_fee_pct == null || fund.mileage_rate_pct == null) return null;
    return fund.trust_fee_pct - fund.mileage_rate_pct;
  }

  function parseDate(s) {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }

  // target 以前で最も新しい行の index（無ければ -1）
  function indexOnOrBefore(rows, targetMs) {
    let lo = 0, hi = rows.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (parseDate(rows[mid].date) <= targetMs) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  function shiftYears(ms, years) {
    const d = new Date(ms);
    d.setUTCFullYear(d.getUTCFullYear() - years);
    return d.getTime();
  }

  // 直近 years 年のリターン。履歴不足（開始が期間の9割未満）なら null。
  function periodReturn(rows, years) {
    if (!rows || rows.length < 2) return null;
    const last = rows[rows.length - 1];
    const lastMs = parseDate(last.date);
    const targetMs = shiftYears(lastMs, years);
    const idx = indexOnOrBefore(rows, targetMs);
    if (idx < 0) return null;
    const start = rows[idx];
    const actualYears = (lastMs - parseDate(start.date)) / (365.25 * 86400000);
    if (actualYears < years * 0.9 || !(start.nav > 0)) return null;
    const cumulative = last.nav / start.nav - 1;
    const annualized = Math.pow(1 + cumulative, 1 / actualYears) - 1;
    return { cumulative, annualized, from: start.date, to: last.date };
  }

  // 年率リスク（標準偏差）とシャープレシオ。直近 maxYears 年のリターンから算出。
  // 履歴の間隔（日次・週次・混在）に合わせて年率換算する:
  // 観測数 ÷ 対象期間（年）＝ 1年あたりの観測回数として √換算する。
  function riskStats(rows, maxYears) {
    if (!rows || rows.length < 30) return null;
    const lastMs = parseDate(rows[rows.length - 1].date);
    const fromMs = shiftYears(lastMs, maxYears || 3);
    const rets = [];
    let firstMs = null;
    for (let i = 1; i < rows.length; i++) {
      if (parseDate(rows[i].date) < fromMs) continue;
      if (rows[i - 1].nav > 0 && rows[i].nav > 0) {
        if (firstMs == null) firstMs = parseDate(rows[i - 1].date);
        rets.push(Math.log(rows[i].nav / rows[i - 1].nav));
      }
    }
    if (rets.length < 24 || firstMs == null) return null;
    const spanYears = (lastMs - firstMs) / (365.25 * 86400000);
    if (!(spanYears >= 0.5)) return null;
    const periodsPerYear = rets.length / spanYears;
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
    const sd = Math.sqrt(variance);
    const risk = sd * Math.sqrt(periodsPerYear);
    const sharpe = sd > 0 ? (mean / sd) * Math.sqrt(periodsPerYear) : null; // 無リスク金利0%前提
    return { risk, sharpe, observations: rets.length };
  }

  function aumChange(rows, months) {
    if (!rows || rows.length < 2) return null;
    const last = rows[rows.length - 1];
    if (last.aum_oku == null) return null;
    const d = new Date(parseDate(last.date));
    d.setUTCMonth(d.getUTCMonth() - months);
    const idx = indexOnOrBefore(rows, d.getTime());
    if (idx < 0 || rows[idx].aum_oku == null || !(rows[idx].aum_oku > 0)) return null;
    // 対象日から大きく離れている（履歴不足）場合は null
    if (d.getTime() - parseDate(rows[idx].date) > 45 * 86400000) return null;
    return last.aum_oku / rows[idx].aum_oku - 1;
  }

  function summarize(fund, rows) {
    const sorted = (rows || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = sorted[sorted.length - 1] || null;
    const prev = sorted[sorted.length - 2] || null;
    const risk3 = riskStats(sorted, 3);
    return {
      fund,
      rows: sorted,
      effectiveCostPct: effectiveCostPct(fund),
      latestNav: last ? last.nav : null,
      latestDate: last ? last.date : null,
      dayChangePct: last && prev && prev.nav > 0 ? (last.nav / prev.nav - 1) * 100 : null,
      aumOku: last ? last.aum_oku : null,
      aumChange1m: aumChange(sorted, 1),
      aumChange1y: aumChange(sorted, 12),
      return1y: periodReturn(sorted, 1),
      return3y: periodReturn(sorted, 3),
      return5y: periodReturn(sorted, 5),
      risk: risk3 ? risk3.risk : null,
      sharpe: risk3 ? risk3.sharpe : null,
    };
  }

  // 期間内の基準価額を開始=100に正規化。period: '6M'|'1Y'|'3Y'|'5Y'|'ALL'
  function normalizedSeries(rows, period) {
    if (!rows || rows.length === 0) return [];
    const lastMs = parseDate(rows[rows.length - 1].date);
    let fromMs = -Infinity;
    if (period !== "ALL") {
      const d = new Date(lastMs);
      if (period === "6M") d.setUTCMonth(d.getUTCMonth() - 6);
      else d.setUTCFullYear(d.getUTCFullYear() - parseInt(period, 10));
      fromMs = d.getTime();
    }
    const slice = rows.filter((r) => parseDate(r.date) >= fromMs && r.nav > 0);
    if (slice.length === 0) return [];
    const base = slice[0].nav;
    return slice.map((r) => ({ date: r.date, value: (r.nav / base) * 100 }));
  }

  // 少額積立シミュレーション。
  // 前提: 毎月初に積立、想定利回り（コスト控除前・年率）が一定、
  // 実質コスト（信託報酬−マイレージ）分だけ利回りが下がる。
  // ポイントは月平均残高×マイレージ率/12 を別途累計（再投資しない）。
  function simulate({ monthlyYen, years, grossReturnPct, trustFeePct, mileageRatePct }) {
    const effCost = (trustFeePct ?? 0) - (mileageRatePct ?? 0);
    const netAnnual = (1 + grossReturnPct / 100) * (1 - effCost / 100) - 1;
    const monthlyRate = Math.pow(1 + netAnnual, 1 / 12) - 1;
    let balance = 0;
    let points = 0;
    const months = Math.round(years * 12);
    for (let m = 0; m < months; m++) {
      balance += monthlyYen;
      points += (balance * ((mileageRatePct ?? 0) / 100)) / 12;
      balance *= 1 + monthlyRate;
    }
    return {
      principal: monthlyYen * months,
      balance,
      points,
      total: balance + points,
      netAnnualPct: netAnnual * 100,
      effectiveCostPct: effCost,
    };
  }

  const api = { effectiveCostPct, periodReturn, riskStats, aumChange, summarize, normalizedSeries, simulate, parseDate };
  global.FundMetrics = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
