import assert from "node:assert";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const M = require("../assets/metrics.js");

// 実質コスト目安
assert.ok(Math.abs(M.effectiveCostPct({ trust_fee_pct: 0.05775, mileage_rate_pct: 0.0175 }) - 0.04025) < 1e-9);
assert.strictEqual(M.effectiveCostPct({ trust_fee_pct: null, mileage_rate_pct: 0.05 }), null);
assert.strictEqual(M.effectiveCostPct(null), null);

// 期間リターン: 1年で 10000 -> 11000
const rows = [];
for (let i = 0; i <= 252; i++) {
  const d = new Date(Date.UTC(2025, 0, 1) + i * 86400000 * (365 / 252));
  rows.push({ date: d.toISOString().slice(0, 10), nav: 10000 * Math.pow(1.1, i / 252), aum_oku: 100 * Math.pow(1.2, i / 252) });
}
const r1 = M.periodReturn(rows, 1);
assert.ok(r1 && Math.abs(r1.cumulative - 0.1) < 0.01, JSON.stringify(r1));
assert.strictEqual(M.periodReturn(rows, 5), null); // 履歴不足
assert.strictEqual(M.periodReturn([], 1), null);

// リスク: 一定成長なら標準偏差ほぼ0、シャープは大きい
const risk = M.riskStats(rows, 3);
assert.ok(risk && risk.risk < 0.01, JSON.stringify(risk));
assert.strictEqual(M.riskStats(rows.slice(0, 10), 3), null);

// リスク: 週次履歴でも年率換算が間隔に合う（週次±1%交互 → 年率約7.2%）
const weekly = [];
let wnav = 10000;
for (let i = 0; i <= 156; i++) {
  const d = new Date(Date.UTC(2023, 0, 4) + i * 7 * 86400000);
  weekly.push({ date: d.toISOString().slice(0, 10), nav: wnav, aum_oku: 100 });
  wnav *= Math.exp(i % 2 === 0 ? 0.01 : -0.01);
}
const wrisk = M.riskStats(weekly, 3);
assert.ok(wrisk && Math.abs(wrisk.risk - 0.01 * Math.sqrt(52)) < 0.01, JSON.stringify(wrisk));

// 純資産増減
const aum1y = M.aumChange(rows, 12);
assert.ok(aum1y != null && Math.abs(aum1y - 0.2) < 0.02, String(aum1y));

// 正規化: 開始=100
const norm = M.normalizedSeries(rows, "ALL");
assert.strictEqual(norm[0].value, 100);
assert.ok(Math.abs(norm[norm.length - 1].value - 110) < 1);

// シミュレーション: コスト0・利回り0なら元本どおり
const sim0 = M.simulate({ monthlyYen: 2000, years: 20, grossReturnPct: 0, trustFeePct: 0, mileageRatePct: 0 });
assert.strictEqual(sim0.principal, 480000);
assert.ok(Math.abs(sim0.balance - 480000) < 1e-6);
assert.strictEqual(sim0.points, 0);
// コストが高いほど最終額は小さい / マイレージでポイントが付く
const cheap = M.simulate({ monthlyYen: 2000, years: 20, grossReturnPct: 4, trustFeePct: 0.06, mileageRatePct: 0.02 });
const pricey = M.simulate({ monthlyYen: 2000, years: 20, grossReturnPct: 4, trustFeePct: 0.16, mileageRatePct: 0.02 });
assert.ok(cheap.total > pricey.total);
assert.ok(cheap.points > 0);

console.log("test_metrics.mjs: all passed");
