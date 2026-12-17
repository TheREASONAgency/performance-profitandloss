#!/usr/bin/env node
/**
 * Daily snapshot for trend reporting. Reads the master sheet + Monday (same sources as the
 * Overview), records each account's month-to-date spend and CPA L7D in trends.json, and
 * writes the 7-day / 28-day summaries the dashboard shows. Does NOT touch the sheet or status.json.
 */
const fs = require("fs");
const path = require("path");
const config = require("../lib/status-config");
const logic = require("../lib/status-logic");
const sheets = require("../lib/google-sheets");
const sheetBoard = require("../lib/sheet-board");
const trends = require("../lib/trends");
const statusDays = require("../lib/status-days");
const { fetchMondayItems } = require("./refresh_status");

const OUT = path.join(__dirname, "..", "trends.json");

async function main() {
  const now = new Date();
  const today = statusDays.etDate(now);
  const mondayAll = logic.buildMondayRows(await fetchMondayItems(), config).all;
  const key = process.env[config.board.serviceAccountEnv];
  const model = sheetBoard.parseBoard(await sheets.getValues(key, config.board.sheetId, config.board.range), config.board);
  // Meta's own daily spend/results ("Meta Daily" tab, written by the Apps Script) for exact 7d/28d windows.
  const metaDaily = {};
  try {
    const rows = await sheets.getValues(key, config.board.sheetId, "'Meta Daily'!A2:D2000");
    rows.forEach(([date, label, spend, results]) => {
      if (!date || !label) return;
      const n = (v) => Number(String(v == null ? "" : v).replace(/[$,\s]/g, "")) || 0;
      (metaDaily[label] = metaDaily[label] || {})[String(date).slice(0, 10)] = { spend: n(spend), results: n(results) };
    });
    console.log(`Meta Daily: ${Object.keys(metaDaily).length} account(s)`);
  } catch (e) { console.warn("Meta Daily tab not read:", e.message); }
  let plData = null;
  try { plData = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data.json"), "utf8")); } catch (_) {}
  const sources = sheetBoard.buildSources({ metaDaily, data: plData, cpaRows: [], mondayAll, matchesAny: logic.matchesAny, board: config.board, goalAmount: config.managed.goal.amount });
  sheetBoard.fillActuals(model, sources);

  const snap = {};
  model.groups.forEach((g) => {
    if (!["spend", "pv", "profit"].includes(g.kind)) return;
    g.rows.forEach((r) => {
      const label = r.label;
      const m = sources.mondayByLabel[sheetBoard.norm(label)];
      const num = (i) => (i >= 0 ? sheetBoard.parseMoneyText(r.cells[i]) : null);
      const mtd = g.kind === "spend" ? num(g.actualCol) : g.kind === "pv" ? (g.spendCol >= 0 ? num(g.spendCol) : (num(g.startCol) != null && num(g.remainCol) != null ? num(g.startCol) - num(g.remainCol) : null)) : ((config.board.plCpa || {})[label] ? null : (m && m.spend > 0 ? m.spend : null));
      const cpa = num(g.cpaCol);
      if (mtd == null && cpa == null) return;
      snap[label] = { mtd: mtd == null ? null : mtd, cpa: cpa != null && cpa > 0 ? cpa : null };
    });
  });

  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch (_) {}
  const days = trends.record(prev.days, today, snap);
  // Offers tracked in the buyers' P&L sheets (data.json) have real daily ad spend, which beats Monday's MTD snapshots.
  try {
    const full = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data.json"), "utf8"));
    // P&L-tracked offers: daily spend + purchases (revenue / payout) from the buyer's tracker, with Meta Daily spend as the back-up; never Monday.
    Object.entries(config.board.plCpa || {}).forEach(([label, spec]) => {
      const merged = sheetBoard.plMergedDaily(full, spec, metaDaily[label]);
      const dates = Object.keys(merged).filter((d) => d < today);
      if (!dates.length) return;
      metaDaily[label] = {};
      dates.forEach((d) => { metaDaily[label][d] = { spend: merged[d].spend, results: merged[d].results }; });
    });
  } catch (e) { console.warn("data.json daily spend not read:", e.message); }
  const out = { generatedAt: now.toISOString(), today, days, summary: trends.summarizeAll(days, today, metaDaily) };
  fs.writeFileSync(OUT, JSON.stringify(out) + "\n");
  console.log(`Trend snapshot ${today}: ${Object.keys(snap).length} accounts, ${Object.keys(days).length} day(s) of history`);
}

main().catch((e) => { console.error(e); process.exit(1); });
