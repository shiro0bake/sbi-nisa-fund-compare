"use strict";
const M = window.FundMetrics;
const COMPARE_COLORS = ["#1756a9", "#c0392b", "#1c7a3f", "#8e44ad", "#d4820a"];
const CATEGORY_COLORS = {
  "全世界株式": "#1756a9", "米国株式": "#c0392b", "先進国株式": "#2e86c1",
  "国内株式": "#1c7a3f", "新興国株式": "#d4820a", "バランス型": "#8e44ad",
};
const MEMO_KEY = "sbi-nisa-memos-v1";

const state = {
  funds: [],
  summaries: new Map(),
  compare: new Set(),
  simSelected: new Set(["0331418A", "03311187"]),
  chartPeriod: "3Y",
  scatterYears: 3,
  isSample: true,
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtPct = (v, digits = 3) => (v == null || !isFinite(v) ? "—" : v.toFixed(digits) + "%");
const fmtSignedPct = (ratio, digits = 1) => {
  if (ratio == null || !isFinite(ratio)) return "—";
  const v = ratio * 100;
  return (v > 0 ? "+" : "") + v.toFixed(digits) + "%";
};
const fmtYen = (v) => (v == null ? "—" : Math.round(v).toLocaleString("ja-JP") + "円");
const fmtAum = (oku) => {
  if (oku == null) return "—";
  if (oku >= 10000) return (oku / 10000).toFixed(2) + "兆円";
  return Math.round(oku).toLocaleString("ja-JP") + "億円";
};
const cls = (ratio) => (ratio == null ? "muted" : ratio > 0 ? "pos" : ratio < 0 ? "neg" : "muted");

async function loadJson(path) {
  const res = await fetch(path, { cache: "no-cache" });
  if (!res.ok) throw new Error(path + " の取得に失敗しました (" + res.status + ")");
  return res.json();
}

async function init() {
  try {
    const [master, status] = await Promise.all([
      loadJson("data/funds_master.json"),
      loadJson("data/status.json").catch(() => null),
    ]);
    const dataset = status && status.dataset ? status.dataset : "history_sample.json";
    const history = await loadJson("data/" + dataset);
    state.isSample = !!(history.meta && history.meta.is_sample) || !!(status && status.is_sample);
    state.funds = master.funds;
    for (const fund of state.funds) {
      state.summaries.set(fund.code, M.summarize(fund, (history.series || {})[fund.code] || []));
    }
    renderStatus(status, history);
    buildCategoryFilter();
    buildSimCheckboxes();
    renderAll();
    bindEvents();
  } catch (err) {
    $("#status-bar").textContent = "データの読み込みに失敗しました: " + err.message +
      "（file:// で直接開くとJSONを取得できません。READMEのローカル起動手順でHTTPサーバー経由で開いてください）";
  }
}

function renderStatus(status, history) {
  const bar = $("#status-bar");
  const lastSuccess = status && status.last_success_at ? status.last_success_at.replace("T", " ").replace(/\+09:00$/, " (JST)") : "不明";
  const statusText = status ? status.status : "unknown";
  const message = status && status.message ? "／" + status.message : "";
  bar.textContent = `最終更新（最終成功）: ${lastSuccess}　更新ステータス: ${statusText}${message}`;
  $("#sample-banner").hidden = !state.isSample;
  const dataNote = $("#data-note");
  if (dataNote) dataNote.hidden = state.isSample;
}

function categories() {
  return [...new Set(state.funds.map((f) => f.category))];
}

function buildCategoryFilter() {
  $("#category-checkboxes").innerHTML = categories().map((c) =>
    `<label><input type="checkbox" class="cat-check" value="${esc(c)}" checked> ${esc(c)}</label>`).join("");
}

function buildSimCheckboxes() {
  $("#sim-checkboxes").innerHTML = state.funds.map((f) =>
    `<label><input type="checkbox" class="sim-check" value="${esc(f.code)}" ${state.simSelected.has(f.code) ? "checked" : ""}> ${esc(shortName(f.name))}</label>`).join("");
}

function shortName(name) {
  return name.replace(/＜購入・換金手数料なし＞/g, "").replace(/インデックス・ファンド/g, "").replace(/インデックス/g, "");
}

function filteredSummaries() {
  const checkedCats = new Set([...document.querySelectorAll(".cat-check:checked")].map((el) => el.value));
  const feeCap = $("#fee-cap").value ? parseFloat($("#fee-cap").value) : null;
  const q = $("#search-input").value.trim().toLowerCase();
  let list = state.funds
    .map((f) => state.summaries.get(f.code))
    .filter((s) => checkedCats.has(s.fund.category))
    .filter((s) => feeCap == null || (s.fund.trust_fee_pct != null && s.fund.trust_fee_pct <= feeCap))
    .filter((s) => !q || [s.fund.name, s.fund.company, s.fund.benchmark, s.fund.code, s.fund.category]
      .join(" ").toLowerCase().includes(q));
  const sortKey = $("#sort-select").value;
  const keyFns = {
    effectiveCost: (s) => s.effectiveCostPct,
    aum: (s) => (s.aumOku == null ? null : -s.aumOku),
    trustFee: (s) => s.fund.trust_fee_pct,
    sharpe: (s) => (s.sharpe == null ? null : -s.sharpe),
    return3y: (s) => (s.return3y == null ? null : -s.return3y.annualized),
    risk: (s) => s.risk,
  };
  const keyFn = keyFns[sortKey] || keyFns.effectiveCost;
  list.sort((a, b) => {
    const ka = keyFn(a), kb = keyFn(b);
    if (ka == null && kb == null) return 0;
    if (ka == null) return 1; // 不明は後ろ
    if (kb == null) return -1;
    return ka - kb;
  });
  return list;
}

function renderTable() {
  const list = filteredSummaries();
  const tbody = $("#fund-tbody");
  $("#empty-message").hidden = list.length > 0;
  tbody.innerHTML = list.map((s) => {
    const f = s.fund;
    const ret = (r) => r ? `<span class="${cls(r.annualized)}" title="累積 ${fmtSignedPct(r.cumulative)}（${r.from}〜${r.to}）">${fmtSignedPct(r.annualized)}</span>` : "—";
    return `<tr>
      <td><input type="checkbox" class="compare-check" value="${esc(f.code)}" ${state.compare.has(f.code) ? "checked" : ""}
        aria-label="${esc(f.name)}を比較に追加"></td>
      <td>
        <div class="fund-name">${esc(f.name)}<span class="category-badge">${esc(f.category)}</span></div>
        <div class="fund-meta">${esc(f.company)}｜協会コード ${esc(f.code ?? "要確認")}｜設定日 ${esc(f.inception_date ?? "要確認")}</div>
        <div class="fund-meta">連動指数: ${esc(f.benchmark ?? "要確認")}</div>
      </td>
      <td class="num"><strong>${fmtPct(s.effectiveCostPct, 4)}</strong>
        <div class="fund-meta">信託報酬 ${fmtPct(f.trust_fee_pct, 4)}${f.fee_note ? "（" + esc(f.fee_note) + "）" : ""}</div>
        <div class="fund-meta">マイレージ ${fmtPct(f.mileage_rate_pct, 4)}</div></td>
      <td class="num"><strong>${fmtAum(s.aumOku)}</strong>
        <div class="fund-meta"><span class="${cls(s.aumChange1m)}">${fmtSignedPct(s.aumChange1m)}</span> / <span class="${cls(s.aumChange1y)}">${fmtSignedPct(s.aumChange1y)}</span></div></td>
      <td class="num">${s.latestNav == null ? "—" : Math.round(s.latestNav).toLocaleString("ja-JP") + "円"}
        <div class="day-change">${s.dayChangePct == null ? "" : (s.dayChangePct > 0 ? "+" : "") + s.dayChangePct.toFixed(2) + "%"}${s.latestDate ? "（" + esc(s.latestDate) + "）" : ""}</div></td>
      <td class="num">${ret(s.return1y)} / ${ret(s.return3y)} / ${ret(s.return5y)}</td>
      <td class="num">${s.risk == null ? "—" : fmtPct(s.risk * 100, 1)}
        <div class="fund-meta">${s.sharpe == null ? "—" : s.sharpe.toFixed(2)}</div></td>
      <td><button type="button" class="memo-toggle" data-memo-code="${esc(f.code)}">メモ</button></td>
    </tr>`;
  }).join("");
  renderTray();
}

function renderTray() {
  const tray = $("#compare-tray");
  tray.hidden = state.compare.size === 0;
  $("#tray-label").textContent = `比較トレイ: ${state.compare.size} / 5本`;
}

function compareSummaries() {
  return [...state.compare].map((code) => state.summaries.get(code)).filter(Boolean);
}

function renderCompare() {
  const list = compareSummaries();
  $("#compare-empty").hidden = list.length > 0;
  $("#compare-content").hidden = list.length === 0;
  if (list.length === 0) return;
  const rows = [
    ["カテゴリ", (s) => s.fund.category, null, (v) => esc(v)],
    ["運用会社", (s) => s.fund.company, null, (v) => esc(v)],
    ["協会コード", (s) => s.fund.code, null, (v) => esc(v ?? "要確認")],
    ["設定日", (s) => s.fund.inception_date, null, (v) => esc(v ?? "要確認")],
    ["連動指数", (s) => s.fund.benchmark, null, (v) => esc(v ?? "要確認")],
    ["信託報酬（年率・税込）", (s) => s.fund.trust_fee_pct, "min", (v) => fmtPct(v, 4)],
    ["投信マイレージ付与率", (s) => s.fund.mileage_rate_pct, "max", (v) => fmtPct(v, 4)],
    ["実質コスト目安", (s) => s.effectiveCostPct, "min", (v) => fmtPct(v, 4)],
    ["純資産総額", (s) => s.aumOku, "max", (v) => fmtAum(v)],
    ["純資産増減率（1か月）", (s) => s.aumChange1m, "max", (v) => fmtSignedPct(v)],
    ["純資産増減率（1年）", (s) => s.aumChange1y, "max", (v) => fmtSignedPct(v)],
    ["最新基準価額", (s) => s.latestNav, null, (v) => v == null ? "—" : Math.round(v).toLocaleString("ja-JP") + "円"],
    ["1年リターン（累積）", (s) => s.return1y?.cumulative, "max", (v) => fmtSignedPct(v)],
    ["3年リターン（年率）", (s) => s.return3y?.annualized, "max", (v) => fmtSignedPct(v)],
    ["5年リターン（年率）", (s) => s.return5y?.annualized, "max", (v) => fmtSignedPct(v)],
    ["年率リスク（3年）", (s) => s.risk, "min", (v) => v == null ? "—" : fmtPct(v * 100, 1)],
    ["シャープレシオ（3年）", (s) => s.sharpe, "max", (v) => v == null ? "—" : v.toFixed(2)],
  ];
  let html = "<thead><tr><th scope=\"col\">項目</th>" +
    list.map((s, i) => `<th scope="col"><span class="swatch" style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${COMPARE_COLORS[i]}"></span> ${esc(shortName(s.fund.name))}</th>`).join("") +
    "</tr></thead><tbody>";
  for (const [label, get, best, format] of rows) {
    const values = list.map(get);
    let bestVal = null;
    if (best) {
      const nums = values.filter((v) => typeof v === "number" && isFinite(v));
      if (nums.length > 1) bestVal = best === "min" ? Math.min(...nums) : Math.max(...nums);
    }
    html += `<tr><th scope="row">${esc(label)}</th>` + values.map((v) =>
      `<td class="${bestVal != null && v === bestVal ? "best" : ""}">${format(v)}</td>`).join("") + "</tr>";
  }
  html += "</tbody>";
  $("#compare-table").innerHTML = html;
  renderLineChart(list);
}

function downsample(points, maxPoints) {
  if (points.length <= maxPoints) return points;
  const step = (points.length - 1) / (maxPoints - 1);
  const out = [];
  for (let i = 0; i < maxPoints; i++) out.push(points[Math.round(i * step)]);
  return out;
}

function renderLineChart(list) {
  const W = 900, H = 400, pad = { l: 56, r: 16, t: 16, b: 36 };
  const seriesList = list.map((s, i) => ({
    name: shortName(s.fund.name), color: COMPARE_COLORS[i],
    points: downsample(M.normalizedSeries(s.rows, state.chartPeriod), 320),
  })).filter((s) => s.points.length > 1);
  const el = $("#line-chart");
  if (seriesList.length === 0) { el.innerHTML = "<p class=\"empty\">チャートに使える履歴データがありません。</p>"; $("#line-legend").innerHTML = ""; return; }
  const all = seriesList.flatMap((s) => s.points);
  let minV = Math.min(...all.map((p) => p.value)), maxV = Math.max(...all.map((p) => p.value));
  const span = Math.max(maxV - minV, 1); minV -= span * 0.05; maxV += span * 0.05;
  const minT = Math.min(...all.map((p) => M.parseDate(p.date)));
  const maxT = Math.max(...all.map((p) => M.parseDate(p.date)));
  const x = (t) => pad.l + ((t - minT) / Math.max(maxT - minT, 1)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - minV) / (maxV - minV)) * (H - pad.t - pad.b);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="正規化パフォーマンスチャート">`;
  for (let i = 0; i <= 4; i++) {
    const v = minV + ((maxV - minV) * i) / 4, yy = y(v);
    svg += `<line x1="${pad.l}" y1="${yy}" x2="${W - pad.r}" y2="${yy}" stroke="#e3e8f0"/><text x="${pad.l - 8}" y="${yy + 4}" text-anchor="end" font-size="12" fill="#5b6675">${v.toFixed(0)}</text>`;
  }
  if (minV < 100 && maxV > 100) svg += `<line x1="${pad.l}" y1="${y(100)}" x2="${W - pad.r}" y2="${y(100)}" stroke="#b9c4d4" stroke-dasharray="4 4"/>`;
  const fmtDate = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}`; };
  for (let i = 0; i <= 4; i++) {
    const t = minT + ((maxT - minT) * i) / 4;
    svg += `<text x="${x(t)}" y="${H - 10}" text-anchor="middle" font-size="12" fill="#5b6675">${fmtDate(t)}</text>`;
  }
  for (const s of seriesList) {
    const d = s.points.map((p, i) => `${i === 0 ? "M" : "L"}${x(M.parseDate(p.date)).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
    svg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.2"/>`;
  }
  svg += "</svg>";
  el.innerHTML = svg;
  $("#line-legend").innerHTML = seriesList.map((s) => {
    const last = s.points[s.points.length - 1].value;
    return `<span><span class="swatch" style="background:${s.color}"></span>${esc(s.name)}（現在 ${last.toFixed(1)}）</span>`;
  }).join("");
}

function renderScatter() {
  const years = state.scatterYears;
  const points = state.funds.map((f) => state.summaries.get(f.code))
    .map((s) => ({ s, risk: s.risk, ret: years === 3 ? s.return3y?.annualized : s.return5y?.annualized }))
    .filter((p) => p.risk != null && p.ret != null);
  const el = $("#scatter-chart");
  if (points.length === 0) { el.innerHTML = "<p class=\"empty\">散布図に使えるデータがありません（履歴不足）。</p>"; return; }
  const W = 900, H = 460, pad = { l: 60, r: 20, t: 18, b: 44 };
  let minX = Math.min(...points.map((p) => p.risk)) * 100, maxX = Math.max(...points.map((p) => p.risk)) * 100;
  let minY = Math.min(...points.map((p) => p.ret)) * 100, maxY = Math.max(...points.map((p) => p.ret)) * 100;
  const padX = Math.max((maxX - minX) * 0.12, 1), padY = Math.max((maxY - minY) * 0.15, 1);
  minX -= padX; maxX += padX; minY -= padY; maxY += padY;
  const x = (v) => pad.l + ((v - minX) / (maxX - minX)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - minY) / (maxY - minY)) * (H - pad.t - pad.b);
  const maxAum = Math.max(...points.map((p) => p.s.aumOku || 0), 1);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="リスク・リターン散布図">`;
  for (let i = 0; i <= 4; i++) {
    const vx = minX + ((maxX - minX) * i) / 4, vy = minY + ((maxY - minY) * i) / 4;
    svg += `<line x1="${x(vx)}" y1="${pad.t}" x2="${x(vx)}" y2="${H - pad.b}" stroke="#eef1f6"/>` +
      `<text x="${x(vx)}" y="${H - pad.b + 20}" text-anchor="middle" font-size="12" fill="#5b6675">${vx.toFixed(0)}%</text>` +
      `<line x1="${pad.l}" y1="${y(vy)}" x2="${W - pad.r}" y2="${y(vy)}" stroke="#e3e8f0"/>` +
      `<text x="${pad.l - 8}" y="${y(vy) + 4}" text-anchor="end" font-size="12" fill="#5b6675">${vy.toFixed(0)}%</text>`;
  }
  svg += `<text x="${(W + pad.l) / 2}" y="${H - 4}" text-anchor="middle" font-size="13" fill="#5b6675">年率リスク（3年・標準偏差）→</text>` +
    `<text x="16" y="${H / 2}" text-anchor="middle" font-size="13" fill="#5b6675" transform="rotate(-90 16 ${H / 2})">年率リターン（${years}年）→</text>`;
  for (const p of points) {
    const r = 7 + 17 * Math.sqrt((p.s.aumOku || 0) / maxAum);
    const color = CATEGORY_COLORS[p.s.fund.category] || "#666";
    svg += `<circle class="scatter-point" data-code="${esc(p.s.fund.code)}" cx="${x(p.risk * 100).toFixed(1)}" cy="${y(p.ret * 100).toFixed(1)}" r="${r.toFixed(1)}" fill="${color}" fill-opacity="0.55" stroke="${color}" stroke-width="1.5" tabindex="0"><title>${esc(p.s.fund.name)}</title></circle>`;
  }
  svg += "</svg>";
  el.innerHTML = svg;
  $("#scatter-legend").innerHTML = categories().map((c) =>
    `<span><span class="swatch" style="background:${CATEGORY_COLORS[c] || "#666"}"></span>${esc(c)}</span>`).join("");
  const tooltip = $("#scatter-tooltip");
  el.querySelectorAll(".scatter-point").forEach((circle) => {
    const show = (ev) => {
      const s = state.summaries.get(circle.dataset.code);
      const ret = years === 3 ? s.return3y : s.return5y;
      tooltip.innerHTML = `<strong>${esc(s.fund.name)}</strong><br>年率リターン（${years}年）: ${fmtSignedPct(ret?.annualized)}<br>年率リスク: ${fmtPct(s.risk * 100, 1)}／シャープレシオ: ${s.sharpe?.toFixed(2) ?? "—"}<br>純資産総額: ${fmtAum(s.aumOku)}／実質コスト目安: ${fmtPct(s.effectiveCostPct, 4)}`;
      tooltip.hidden = false;
      const px = ev.clientX ?? circle.getBoundingClientRect().left;
      const py = ev.clientY ?? circle.getBoundingClientRect().top;
      tooltip.style.left = Math.min(px + 14, window.innerWidth - 300) + "px";
      tooltip.style.top = (py + 14) + "px";
    };
    circle.addEventListener("mouseenter", show);
    circle.addEventListener("mousemove", show);
    circle.addEventListener("click", show);
    circle.addEventListener("focus", show);
    circle.addEventListener("mouseleave", () => { tooltip.hidden = true; });
    circle.addEventListener("blur", () => { tooltip.hidden = true; });
  });
}

function renderSimulator() {
  const monthly = Math.min(30000, Math.max(1000, Number($("#sim-monthly").value) || 2000));
  const years = Math.min(40, Math.max(10, Number($("#sim-years").value) || 20));
  const gross = Number($("#sim-return").value) || 0;
  const selected = [...state.simSelected].map((c) => state.summaries.get(c)).filter(Boolean);
  const table = $("#sim-table");
  if (selected.length < 2) {
    table.innerHTML = "<tbody><tr><td class=\"empty\">比較するファンドを2〜3本選んでください。</td></tr></tbody>";
    return;
  }
  const results = selected.map((s) => ({
    s,
    r: M.simulate({ monthlyYen: monthly, years, grossReturnPct: gross, trustFeePct: s.fund.trust_fee_pct, mileageRatePct: s.fund.mileage_rate_pct }),
  }));
  const bestTotal = Math.max(...results.map((x) => x.r.total));
  let html = "<thead><tr><th scope=\"col\">項目</th>" + results.map((x) => `<th scope="col">${esc(shortName(x.s.fund.name))}</th>`).join("") + "</tr></thead><tbody>";
  const rows = [
    ["実質コスト目安（年率）", (x) => fmtPct(x.r.effectiveCostPct, 4)],
    ["コスト控除後の想定利回り（年率）", (x) => fmtPct(x.r.netAnnualPct, 3)],
    ["積立元本", (x) => fmtYen(x.r.principal)],
    [`${years}年後の評価額（試算）`, (x) => fmtYen(x.r.balance)],
    ["累計ポイント（試算）", (x) => Math.round(x.r.points).toLocaleString("ja-JP") + "pt"],
    ["評価額＋ポイント", (x) => fmtYen(x.r.total)],
    ["最良との差", (x) => x.r.total >= bestTotal ? "—" : "−" + fmtYen(bestTotal - x.r.total)],
  ];
  for (const [label, format] of rows) {
    html += `<tr><th scope="row">${esc(label)}</th>` + results.map((x) =>
      `<td class="${label.startsWith("評価額＋") && x.r.total === bestTotal ? "best" : ""}">${format(x)}</td>`).join("") + "</tr>";
  }
  table.innerHTML = html + "</tbody>";
}

function loadMemos() {
  try { return JSON.parse(localStorage.getItem(MEMO_KEY) || "{}"); } catch { return {}; }
}

function renderMemos(focusCode) {
  const memos = loadMemos();
  const current = focusCode || $("#memo-fund-select")?.value || state.funds[0]?.code;
  const memo = memos[current] || { reason: "", rule: "" };
  const saved = Object.entries(memos).filter(([, v]) => v.reason || v.rule);
  $("#memo-list").innerHTML = `
    <div class="control-row">
      <label>ファンド
        <select id="memo-fund-select">${state.funds.map((f) =>
          `<option value="${esc(f.code)}" ${f.code === current ? "selected" : ""}>${esc(shortName(f.name))}</option>`).join("")}</select>
      </label>
    </div>
    <div class="memo-fields" style="margin-top:12px">
      <label>購入理由<textarea id="memo-reason" rows="3" placeholder="例: 全世界株式に低コストで分散できるため">${esc(memo.reason)}</textarea></label>
      <label>保有ルール<textarea id="memo-rule" rows="3" placeholder="例: 年1回だけ見直す。短期下落では売らない">${esc(memo.rule)}</textarea></label>
    </div>
    <p><button type="button" id="memo-save" class="memo-toggle">メモを保存</button><span id="memo-saved" class="memo-saved"></span></p>
    ${saved.length ? "<h3>保存済みメモ</h3>" + saved.map(([code, v]) => {
      const f = state.funds.find((x) => x.code === code);
      return `<div class="memo-item"><div class="fund-name">${esc(f ? shortName(f.name) : code)}</div>
        ${v.reason ? `<div>購入理由: ${esc(v.reason)}</div>` : ""}
        ${v.rule ? `<div>保有ルール: ${esc(v.rule)}</div>` : ""}
        <div class="fund-meta">更新: ${esc(v.updatedAt || "")}</div></div>`;
    }).join("") : "<p class=\"empty\">保存済みメモはまだありません。</p>"}`;
  $("#memo-fund-select").addEventListener("change", (e) => renderMemos(e.target.value));
  $("#memo-save").addEventListener("click", () => {
    const code = $("#memo-fund-select").value;
    const all = loadMemos();
    all[code] = {
      reason: $("#memo-reason").value.trim(),
      rule: $("#memo-rule").value.trim(),
      updatedAt: new Date().toLocaleString("ja-JP"),
    };
    localStorage.setItem(MEMO_KEY, JSON.stringify(all));
    renderMemos(code);
    const savedEl = $("#memo-saved");
    if (savedEl) savedEl.textContent = "保存しました";
  });
}

function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) throw new Error("CSVにデータ行がありません");
  const splitLine = (line) => {
    const out = []; let cur = "", inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === ",") { out.push(cur.trim()); cur = ""; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const header = splitLine(lines[0]).map((h) => h.toLowerCase());
  const col = (...names) => header.findIndex((h) => names.some((n) => h.includes(n)));
  const iCode = col("code", "協会コード", "ファンドコード");
  const iDate = col("date", "日付", "基準日");
  const iNav = col("nav", "基準価額");
  const iAum = col("aum", "純資産");
  if (iCode < 0 || iDate < 0 || iNav < 0) throw new Error("必須列（code, date, nav）が見つかりません");
  const rows = [];
  for (const line of lines.slice(1)) {
    const cells = splitLine(line);
    const code = cells[iCode];
    const date = (cells[iDate] || "").replace(/\//g, "-");
    const nav = parseFloat((cells[iNav] || "").replace(/,/g, ""));
    const aum = iAum >= 0 && cells[iAum] ? parseFloat(cells[iAum].replace(/,/g, "")) : null;
    if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(nav > 0)) continue;
    rows.push({ code, date, nav, aum_oku: aum != null && isFinite(aum) ? aum : null });
  }
  if (rows.length === 0) throw new Error("有効なデータ行がありませんでした");
  return rows;
}

async function handleCsvImport(file) {
  const msg = $("#import-message");
  try {
    const rows = parseCsv(await file.text());
    const byCode = new Map();
    for (const r of rows) {
      if (!byCode.has(r.code)) byCode.set(r.code, []);
      byCode.get(r.code).push(r);
    }
    let merged = 0, unknown = [];
    for (const [code, newRows] of byCode) {
      const summary = state.summaries.get(code);
      if (!summary) { unknown.push(code); continue; }
      const map = new Map(summary.rows.map((r) => [r.date, r]));
      for (const r of newRows) map.set(r.date, { date: r.date, nav: r.nav, aum_oku: r.aum_oku ?? map.get(r.date)?.aum_oku ?? null });
      state.summaries.set(code, M.summarize(summary.fund, [...map.values()]));
      merged += newRows.length;
    }
    renderAll();
    msg.textContent = `${merged}行を取り込みました。` + (unknown.length ? ` マスターに無いコードは無視しました: ${unknown.join(", ")}` : "");
  } catch (err) {
    msg.textContent = "インポートに失敗しました: " + err.message;
  }
}

function renderAll() {
  renderTable();
  renderCompare();
  renderScatter();
  renderSimulator();
  renderMemos();
}

function bindEvents() {
  $("#sort-select").addEventListener("change", renderTable);
  $("#fee-cap").addEventListener("change", renderTable);
  $("#search-input").addEventListener("input", renderTable);
  document.querySelectorAll(".cat-check").forEach((el) => el.addEventListener("change", renderTable));
  $("#fund-tbody").addEventListener("change", (e) => {
    if (!e.target.classList.contains("compare-check")) return;
    const code = e.target.value;
    if (e.target.checked) {
      if (state.compare.size >= 5) {
        e.target.checked = false;
        alert("比較できるのは最大5本までです。");
        return;
      }
      state.compare.add(code);
    } else state.compare.delete(code);
    renderTray();
    renderCompare();
  });
  $("#fund-tbody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-memo-code]");
    if (!btn) return;
    renderMemos(btn.dataset.memoCode);
    $("#memo-section").scrollIntoView({ behavior: "smooth" });
  });
  $("#tray-go").addEventListener("click", () => $("#compare-section").scrollIntoView({ behavior: "smooth" }));
  $("#tray-clear").addEventListener("click", () => { state.compare.clear(); renderTable(); renderCompare(); });
  document.querySelectorAll("[data-period]").forEach((btn) => btn.addEventListener("click", () => {
    state.chartPeriod = btn.dataset.period;
    document.querySelectorAll("[data-period]").forEach((b) => b.classList.toggle("active", b === btn));
    renderCompare();
  }));
  document.querySelectorAll("[data-scatter-years]").forEach((btn) => btn.addEventListener("click", () => {
    state.scatterYears = Number(btn.dataset.scatterYears);
    document.querySelectorAll("[data-scatter-years]").forEach((b) => b.classList.toggle("active", b === btn));
    renderScatter();
  }));
  ["sim-monthly", "sim-years", "sim-return"].forEach((id) =>
    $("#" + id).addEventListener("input", renderSimulator));
  document.querySelectorAll(".sim-check").forEach((el) => el.addEventListener("change", () => {
    if (el.checked) {
      if (state.simSelected.size >= 3) { el.checked = false; alert("シミュレーターで比較できるのは最大3本までです。"); return; }
      state.simSelected.add(el.value);
    } else state.simSelected.delete(el.value);
    renderSimulator();
  }));
  $("#csv-file").addEventListener("change", (e) => {
    if (e.target.files[0]) handleCsvImport(e.target.files[0]);
  });
}

document.addEventListener("DOMContentLoaded", init);
