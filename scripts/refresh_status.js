#!/usr/bin/env node
/**
 * Rebuilds status.json for the "Account Status" tab.
 *
 *   PV + Managed  <- Monday.com board (needs MONDAY_API_TOKEN)
 *   CPA accounts  <- data.json (already in the repo, built by the pacing job)
 *
 * Run by .github/workflows/refresh-status.yml (Mon/Wed/Fri 6:00 AM Eastern).
 * The token only ever exists in GitHub Actions; it is never sent to the browser.
 *
 * A source that fails keeps its last good rows (marked with an error) and the
 * script exits non-zero AFTER writing, so the failure is red in Actions but
 * the page keeps working.
 */
const fs = require("fs");
const path = require("path");
const config = require("../lib/status-config");
const logic = require("../lib/status-logic");
const sheets = require("../lib/google-sheets");
const sheetBoard = require("../lib/sheet-board");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, config.outputFile);
const MONDAY_URL = "https://api.monday.com/v2";
const PAGE_LIMIT = 200;
const MAX_PAGES = 25;
const TIMEOUT_MS = 20000;

const ITEM_FIELDS = `id name group { id title } column_values(ids: $cols) { id text }`;

async function mondayQuery(token, query, variables) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(MONDAY_URL, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: token,
        "API-Version": config.monday.apiVersion,
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (e) {
    throw new Error(
      e.name === "AbortError"
        ? `Monday.com did not respond within ${TIMEOUT_MS / 1000}s`
        : `Could not reach Monday.com (${e.message})`
    );
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Monday.com rejected the API token (check the ${config.monday.tokenEnv} secret)`);
  }
  if (!res.ok) throw new Error(`Monday.com returned HTTP ${res.status}`);
  const json = await res.json();
  if (json.errors && json.errors.length) {
    throw new Error("Monday.com API error: " + json.errors.map((e) => e.message).join("; "));
  }
  return json.data;
}

async function fetchMondayItems() {
  const token = process.env[config.monday.tokenEnv];
  if (!token) throw new Error(`${config.monday.tokenEnv} is not set`);

  // The spend column is found by its title ("Current MTD Spend"), not the old fixed ID, which pointed
  // at a stale/previous-month column. Falls back to the configured ID if the title is not found.
  try {
    const meta = await mondayQuery(token, `query ($b: [ID!]) { boards(ids: $b) { columns { id title } } }`, { b: [config.monday.boardId] });
    console.log("Monday spend-like columns: " + JSON.stringify(((meta.boards && meta.boards[0] && meta.boards[0].columns) || []).filter((c) => /spend|remaining|conversion/i.test(c.title))));
    const cols = (meta.boards && meta.boards[0] && meta.boards[0].columns) || [];
    console.log("Monday CPA-like columns: " + JSON.stringify(cols.filter((c) => /cpa|cpql|cpl|cost|qualif/i.test(c.title))));
    // Prefer this month's own column ("Dec MTD Spend" / "December MTD Spend"), then "Current MTD Spend".
    const mon = new Date().toLocaleString("en-US", { month: "long", timeZone: "America/Chicago" });
    const monRe = new RegExp("^(" + mon + "|" + mon.slice(0, 3) + ")\\.?\\s+mtd\\s+spend", "i");
    const hit = cols.find((c) => monRe.test(c.title)) || cols.find((c) => /^current\s+mtd\s+spend/i.test(c.title));
    const curHit = cols.find((c) => /^current\s+mtd\s+spend/i.test(c.title)); // PVs always use this column
    if (curHit) config.monday.columns.currentSpend = curHit.id;
    // PV sheet column "Total ... PV Spend" mirrors Monday's "Total Q3 PV Spend" column.
    const pvHit = cols.find((c) => /^total\b.*\bpv\s+spend/i.test(c.title));
    if (pvHit) { config.monday.columns.pvTotal = pvHit.id; console.log(`Monday PV total column: "${pvHit.title}" (${pvHit.id})`); }
    if (hit) { config.monday.columns.adSpend = hit.id; console.log(`Monday spend column: "${hit.title}" (${hit.id})`); }
    else console.warn(`Monday: no "Current MTD Spend" column found, using ${config.monday.columns.adSpend}`);
  } catch (e) { console.warn("Monday column lookup failed: " + e.message); }

  const cols = Object.values(config.monday.columns).filter(Boolean);
  const first = await mondayQuery(
    token,
    `query ($boardId: [ID!], $cols: [String!]) {
       boards(ids: $boardId) { items_page(limit: ${PAGE_LIMIT}) { cursor items { ${ITEM_FIELDS} } } }
     }`,
    { boardId: [config.monday.boardId], cols }
  );
  const board = first.boards && first.boards[0];
  if (!board) throw new Error(`Board ${config.monday.boardId} not found or not visible to this token`);

  let page = board.items_page;
  const items = [...page.items];
  for (let i = 0; page.cursor && i < MAX_PAGES; i++) {
    const next = await mondayQuery(
      token,
      `query ($cursor: String!, $cols: [String!]) {
         next_items_page(limit: ${PAGE_LIMIT}, cursor: $cursor) { cursor items { ${ITEM_FIELDS} } }
       }`,
      { cursor: page.cursor, cols }
    );
    page = next.next_items_page;
    items.push(...page.items);
  }
  return items;
}

function readPrevious() {
  try { return JSON.parse(fs.readFileSync(OUT, "utf8")); } catch (_) { return {}; }
}

const section = (rows, extra) => ({ ok: true, rows, counts: logic.countByStatus(rows), ...extra });

/** A failed source keeps its last good rows so the page is never blank. */
function failedSection(err, prev, prevGeneratedAt) {
  const rows = (prev && prev.rows) || [];
  return {
    ok: false,
    error: err.message,
    rows,
    counts: logic.countByStatus(rows),
    // Keep the original "last good" time across consecutive failures.
    lastGood: (prev && (prev.ok === false ? prev.lastGood : prevGeneratedAt)) || null,
  };
}

async function run() {
  const prev = readPrevious();
  const now = new Date();
  const out = {
    generatedAt: now.toISOString(),
    schedule: config.scheduleLabel,
    statuses: config.statuses,
    ...(process.env.STATUS_SEED ? { seed: true } : {}),
  };
  let failures = 0;
  let data = null;
  let mondayAll = [];

  try {
    if (!config.monday.enabled || !process.env[config.monday.tokenEnv]) {
      // Backup source is off or has no token: not a failure, the sheet just keeps its own values.
      out.pv = section([], { disabled: true });
      out.managed = section([], { disabled: true });
    } else {
      const rows = logic.buildMondayRows(await fetchMondayItems(), config);
      mondayAll = rows.all;
      console.log("Monday CPA L7D by item:\n" + mondayAll.map((r) => `  ${r.name} | L7D=${r.cpaL7d} | spend=${r.adSpend} | today=${r.cpaToday} | closed=${!!r.closed} | excludedGroup=${!!r.groupExcluded}`).join("\n"));
      out.pv = section(rows.pv);
      out.managed = section(rows.managed);
    }
  } catch (e) {
    failures++;
    const err = process.env.STATUS_SEED
      ? new Error(`Waiting for the first scheduled refresh (${config.scheduleLabel}).`)
      : e;
    console.error("Monday section failed:", e.message);
    out.pv = failedSection(err, prev.pv, prev.generatedAt);
    out.managed = failedSection(err, prev.managed, prev.generatedAt);
  }

  try {
    data = JSON.parse(fs.readFileSync(path.join(ROOT, config.cpa.dataFile), "utf8"));
    const warnings = [];
    const monthNow = logic.currentMonthKey(now, config.timezone);
    if (data.currentMonth !== monthNow) {
      warnings.push(
        `Tracker data is for ${data.currentMonth}, but it is now ${monthNow}. ` +
        "CPA figures will update after the next P&L data refresh."
      );
    }
    out.cpa = section(logic.buildCpaRows(data, config), {
      dataUpdated: data.lastUpdated || null,
      monthLabel: data.monthLabel || null,
      daysElapsed: data[config.cpa.daysElapsedField],
      daysBasis: config.cpa.daysBasis,
      warnings,
    });
  } catch (e) {
    failures++;
    console.error("CPA section failed:", e.message);
    out.cpa = failedSection(e, prev.cpa, prev.generatedAt);
  }

  // Headline cards. Needs data.json for the quarter; uses kept rows if a source failed.
  try {
    out.summary = data
      ? logic.buildSummary({
          data, pv: out.pv.rows, managed: out.managed.rows, cpa: out.cpa.rows,
          today: logic.todayParts(now, config.timezone), cfg: config,
        })
      : (prev.summary || null);
  } catch (e) {
    failures++;
    console.error("Summary failed:", e.message);
    out.summary = prev.summary || null;
  }
  // Managed goal progress needs the quarter's elapsed share, so it runs after the summary.
  logic.applyManagedGoal(out.managed.rows, config,
    logic.goalElapsedFraction(data, config, out.summary && out.summary.quarter));

  // Master sheet board: targets from the sheet, blanks filled from P&L / Monday.
  try {
    const values = await sheets.getValues(process.env[config.board.serviceAccountEnv], config.board.sheetId, config.board.range);
    const model = sheetBoard.parseBoard(values, config.board);
    // Group colors follow the sheet's own cell colors; any failure keeps the default tones.
    try {
      const grid = await sheets.getBackgrounds(process.env[config.board.serviceAccountEnv], config.board.sheetId, config.board.range);
      sheetBoard.applyColors(model, grid.map((r) => r.map(sheetBoard.colorHex)));
    } catch (e) { console.warn("Sheet colors not read:", e.message); }
    // A row hidden in the sheet is not shown on the dashboard (and gets no Monday write-back).
    try {
      sheetBoard.dropHidden(model, await sheets.getHiddenRows(process.env[config.board.serviceAccountEnv], config.board.sheetId, config.board.range));
    } catch (e) { console.warn("Hidden rows not read (showing every row):", e.message); }
    // Profit read straight from a cell in a buyer's current-month P&L tab (e.g. Rory's "December | 2026"!D39).
    const cellProfit = {};
    const tabName = (() => {
      const d = new Date();
      const mon = d.toLocaleString("en-US", { month: "long", timeZone: "America/Chicago" });
      const yr = d.toLocaleString("en-US", { year: "numeric", timeZone: "America/Chicago" });
      return `${mon} | ${yr}`;
    })();
    for (const [label, c] of Object.entries(config.board.profitCells || {})) {
      try {
        const tab = c.tab.replace("{tab}", tabName).replace(/'/g, "''");
        const v = await sheets.getValues(process.env[config.board.serviceAccountEnv], c.sheetId, `'${tab}'!${c.cell}`);
        const raw = v && v[0] && v[0][0];
        const n = Number(String(raw == null ? "" : raw).replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1"));
        if (raw != null && String(raw).trim() !== "" && Number.isFinite(n)) { cellProfit[label] = n; console.log(`Profit ${label} = ${n} (from '${tab}'!${c.cell})`); }
        else console.warn(`Profit ${label}: '${tab}'!${c.cell} is empty`);
      } catch (e) { console.warn(`Profit ${label} not read: ${e.message}`); }
    }
    // Meta's own daily spend + conversions (the "Meta Daily" tab written by the Apps Script).
    const metaDaily = {};
    try {
      const mrows = await sheets.getValues(process.env[config.board.serviceAccountEnv], config.board.sheetId, "'Meta Daily'!A2:D2000");
      const num = (v) => Number(String(v == null ? "" : v).replace(/[$,\s]/g, "")) || 0;
      mrows.forEach(([date, label, spend, results]) => { if (date && label) (metaDaily[label] = metaDaily[label] || {})[String(date).slice(0, 10)] = { spend: num(spend), results: num(results) }; });
      console.log(`Meta Daily: ${Object.keys(metaDaily).join(", ")}`);
    } catch (e) { console.warn("Meta Daily not read (partners/PVs use Monday):", e.message); }
    sheetBoard.fillActuals(model, sheetBoard.buildSources({
      metaDaily, cpaRows: out.cpa.rows, mondayAll, matchesAny: logic.matchesAny,
      board: config.board, goalAmount: config.managed.goal.amount, data, cellProfit,
    }));
    // Monday is the second data source for the sheet: write its MTD Spend into blank/$0
    // PV "Total Spend" cells. Never overwrites a real value; a write failure is only a warning.
    try {
      const writes = sheetBoard.mondayWrites(model);
      for (const w of writes) {
        await sheets.setCell(process.env[config.board.serviceAccountEnv], config.board.sheetId, config.board.tab, w.a1, w.value, "USER_ENTERED");
        console.log(`Sheet ${w.a1} (${w.label}) <- written by refresh`);
      }
    } catch (e) { console.warn("Could not write Monday spend into the sheet:", e.message); }
    out.board = { ok: true, ...model };
  } catch (e) {
    failures++;
    const err = process.env.STATUS_SEED ? new Error(`Waiting for the first scheduled refresh (${config.scheduleLabel}).`) : e;
    console.error("Sheet board failed:", e.message);
    out.board = { ok: false, error: err.message, groups: [], quarter: null,
      lastGood: (prev.board && (prev.board.ok === false ? prev.board.lastGood : prev.generatedAt)) || null,
      ...(prev.board && prev.board.groups ? { groups: prev.board.groups, quarter: prev.board.quarter } : {}) };
  }

  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log(
    `Wrote ${config.outputFile}: PV ${out.pv.rows.length}, Managed ${out.managed.rows.length}, ` +
    `CPA ${out.cpa.rows.length}` + (failures ? ` (${failures} source(s) failed)` : "")
  );
  return failures;
}

module.exports = { run, fetchMondayItems };

if (require.main === module) {
  run().then((f) => process.exit(f ? 1 : 0)).catch((e) => { console.error(e); process.exit(1); });
}
