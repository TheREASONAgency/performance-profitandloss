/**
 * Turns the "Dashboard Data" sheet (a 2-D array of display strings) into the
 * board the Account Status tab draws. Pure functions, no I/O.
 *
 * Layout rules (see config.board):
 *   - Section labels ("Retention:", "Acquisition:") are column A cells ending in ":".
 *   - A header row has column A empty (or "Partner") and text in column B.
 *   - A data row has a label in column A. Blank cells stay blank.
 *   - A toggle lives in a fixed column per group. A row HAS a toggle when that
 *     cell is non-empty; its value is "On Track", "Off Track", or anything else = not set.
 */

const COLS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const colIndex = (letter) => COLS.indexOf(letter.toUpperCase());
const cell = (row, i) => String((row && row[i]) == null ? "" : row[i]).trim();
const isBlankRow = (row) => !row || row.every((c) => String(c == null ? "" : c).trim() === "");

function fixHeader(text) {
  return text.replace(/acutal/i, (m) => (m[0] === "A" ? "Actual" : "actual"));
}

function parseToggleValue(text) {
  const t = String(text || "").trim().toLowerCase();
  if (/^(on\s*hold|hold)\b/.test(t)) return "hold";
  if (/^on\b/.test(t)) return "on";
  if (/^off\b/.test(t)) return "off";
  return null;
}

function parseMoneyText(text) {
  const t = String(text || "").trim();
  if (!/^\$?\s*-?[\d,]+(\.\d+)?$/.test(t)) return null;
  const n = Number(t.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : null;
}

const fmtMoney = (n) =>
  n == null || !Number.isFinite(n)
    ? ""
    : (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: n % 1 ? 2 : 0, minimumFractionDigits: n % 1 ? 2 : 0 });

/** Cell address like "F7" for a 0-based column index and 1-based sheet row. */
const addr = (colIdx, rowNum) => COLS[colIdx] + rowNum;

function parseBoard(values, board) {
  const rows = values || [];
  const tog = board.toggleColumns;
  const palette = board.groupTones;
  const out = { quarter: null, sections: [], groups: [] };

  // --- Goal rows: "Quarterly Goal:" and "Monthly Goal:" each hold Total Revenue (B),
  // Actual Revenue (C) and a toggle (E). Column labels come from the row above them.
  const isGoal = (r) => /^(quarterly|monthly)\s+goal/i.test(cell(r, 0));
  const tcolGoal = colIndex(tog.quarter);
  const goalRows = [];
  rows.forEach((r, i) => {
    if (!isGoal(r)) return;
    const raw = cell(r, tcolGoal);
    goalRows.push({
      kind: /^monthly/i.test(cell(r, 0)) ? "monthly" : "quarterly",
      label: cell(r, 0).replace(/:$/, ""),
      row: i + 1,
      revenue: cell(r, 1),
      actual: cell(r, 2),
      toggle: raw ? { cell: addr(tcolGoal, i + 1), state: parseToggleValue(raw) } : null,
    });
  });
  const lastGoal = rows.reduce((n, r, i) => (isGoal(r) ? i : n), -1);
  if (goalRows.length) {
    const firstGoal = rows.findIndex(isGoal);
    const head = firstGoal > 0 ? rows[firstGoal - 1] || [] : [];
    out.goals = {
      labels: { revenue: cell(head, 1) || "Total Revenue", actual: cell(head, 2) || "Actual Revenue" },
      rows: goalRows,
    };
    out.quarter = goalRows[0]; // kept for older readers of the snapshot
  }

  // --- Groups: each header row starts a new group.
  let current = null;
  let sectionLabel = null;
  const start = lastGoal + 1; // first row after the last goal row (0 when there are none)
  for (let i = start; i < rows.length; i++) {
    const r = rows[i] || [];
    if (isBlankRow(r)) { current = null; continue; }
    const a = cell(r, 0);

    // "Monthly : October" result row: label, (blank), target, actual, % to target, status.
    if (/^monthly\s*:\s*\S/i.test(a)) {
      (out.monthlyResults = out.monthlyResults || []).push({
        label: a.replace(/\s*:\s*/, " : ").trim(), row: i + 1,
        target: cell(r, 2), actual: cell(r, 3), pct: cell(r, 4), status: cell(r, 5),
      });
      current = null;
      continue;
    }

    // "Retention:" / "Acquisition:" alone on a row start a section; "Total:" with numbers beside it is a data row.
    const restBlank = r.slice(1).every((c) => String(c == null ? "" : c).trim() === "");
    if (a.endsWith(":") && restBlank) { sectionLabel = a.replace(/:$/, ""); current = null; continue; }

    // A header row has text (not a number) in column B and either an empty/"Partner" label
    // or a label that starts a fresh group (e.g. "October" right under "Acquisition:").
    const b1 = cell(r, 1);
    const textB = b1 !== "" && !/^[\s$#\d.,%-]/.test(b1);
    // A "Target ..." header also starts a new table even without a blank row above it (e.g. PVs right under CPA Offers).
    const looksLikeHeader = textB && (a === "" || /^partner$/i.test(a) || current === null || /^target\b/i.test(b1));
    if (looksLikeHeader) {
      const isAcq = /^(acquisition)$/i.test(sectionLabel || "");
      const tcol = colIndex(isAcq ? tog.acquisition : tog.default);
      const headers = [];
      for (let c = 1; c < tcol; c++) headers.push(fixHeader(cell(r, c)));
      current = {
        section: sectionLabel,
        tone: isAcq ? palette[palette.length - 1] : palette[out.groups.filter((x) => x.section !== sectionLabel || !isAcq).length % (palette.length - 1)],
        firstColLabel: a || "",
        headers,
        toggleCol: tcol,
        toggleHeader: cell(r, tcol),
        extraHeader: isAcq ? cell(r, tcol + 1) : "", // e.g. "Proposals Out" in the month tables
        headerRow: i + 1,
        rows: [],
      };
      out.groups.push(current);
      continue;
    }

    if (current && a) {
      const cells = [];
      for (let c = 1; c < current.toggleCol; c++) cells.push(cell(r, c));
      const raw = cell(r, current.toggleCol);
      current.rows.push({
        label: a,
        total: /^total\b/i.test(a),
        row: i + 1,
        cells,
        raw,
        extra: cell(r, current.toggleCol + 1),
        // The cell right after the status column holds how many meetings the status has been checked in a row.
        // Acquisition rows always get a status chip; with nothing in the sheet yet they start as Off Track.
        toggle: (raw || (/^acquisition$/i.test(current.section || "") && !/^(actual|target)$/i.test(a))) ? (() => {
          const rc = cell(r, current.toggleCol + 1);
          return { cell: addr(current.toggleCol, i + 1), state: raw ? parseToggleValue(raw) : "off",
            countCell: addr(current.toggleCol + 1, i + 1), count: /^\d+$/.test(rc) ? Number(rc) : null };
        })() : null,
      });
    }
  }
  return out;
}

/** Removes everything on rows hidden in the sheet (hidden = Set of 1-based row numbers). */
function dropHidden(boardModel, hidden) {
  if (!hidden || !hidden.size) return boardModel;
  if (boardModel.goals) {
    boardModel.goals.rows = boardModel.goals.rows.filter((g) => !hidden.has(g.row));
    if (!boardModel.goals.rows.length) delete boardModel.goals;
  }
  boardModel.groups = boardModel.groups.filter((g) => !hidden.has(g.headerRow));
  boardModel.groups.forEach((g) => { g.rows = g.rows.filter((r) => !hidden.has(r.row)); });
  boardModel.groups = boardModel.groups.filter((g) => g.rows.length);
  if (boardModel.monthlyResults) boardModel.monthlyResults = boardModel.monthlyResults.filter((m) => !hidden.has(m.row));
  return boardModel;
}

/** Google color object {red,green,blue} (0-1, missing = 0) -> "#rrggbb"; white / unset -> "". */
function colorHex(c) {
  if (!c) return "";
  const ch = (v) => Math.max(0, Math.min(255, Math.round((Number(v) || 0) * 255)));
  const [r, g, b] = [ch(c.red), ch(c.green), ch(c.blue)];
  if (r > 250 && g > 250 && b > 250) return "";
  return "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
}

/**
 * Colors each group like the sheet: uses the background of the group's first data row
 * (first colored cell), else its header row. A group with no sheet color keeps its tone.
 * bg = 2-D array of "#rrggbb" or "" aligned to the sheet rows (row 1 = bg[0]).
 */
function applyColors(boardModel, bg) {
  const at = (row, col) => (bg && bg[row - 1] && bg[row - 1][col]) || "";
  const firstColor = (row) => { for (let c = 0; c < 6; c++) { const h = at(row, c); if (h) return h; } return ""; };
  boardModel.groups.forEach((g) => {
    const color = (g.rows[0] ? firstColor(g.rows[0].row) : "") || firstColor(g.headerRow);
    if (color) g.color = color;
  });
  return boardModel;
}

/** Positions of every toggle cell, for the live toggle endpoint. */
function listToggles(boardModel) {
  const t = [];
  if (boardModel.goals) {
    boardModel.goals.rows.forEach((g) => { if (g.toggle) t.push({ id: g.kind, ...g.toggle }); });
  } else if (boardModel.quarter && boardModel.quarter.toggle) {
    t.push({ id: "quarter", ...boardModel.quarter.toggle });
  }
  boardModel.groups.forEach((g) =>
    g.rows.forEach((r) => { if (r.toggle) t.push({ id: r.label, ...r.toggle }); })
  );
  return t;
}

const norm = (s) => String(s || "").trim().toLowerCase();

/** A cell counts as "empty" for the Monday fallback when blank or a zero ($0, 0). */
const isEmptyCell = (v) => v === "" || /^\$?\s*0(\.0+)?$/.test(String(v).trim()) || /^n\/?a$/i.test(String(v).trim());

/**
 * Fills cells from the live sources. A cell that already has a value in the
 * sheet is never overwritten (including Meta's numbers), and a cell with no
 * source stays empty. The Monday board is a fallback only: it fills cells that
 * are blank or zero, and only with a real (non-zero) Monday value.
 *
 * sources = { profitByLabel: {label: number},
 *             mondayByLabel: {label: {cpa, spend}}, goalAmount }
 */
function fillActuals(boardModel, sources) {
  boardModel.groups.forEach((g) => {
    const idx = (re) => g.headers.findIndex((h) => re.test(h));
    const iActual = idx(/actual/i);
    const iCpa = g.headers.findIndex((h) => /^cpa$/i.test(h));
    const iRemain = idx(/remaining/i);
    const iStart = idx(/starting spend/i);
    const iSpend = idx(/total.*spend/i); // "Total Spend" or "Total Q3 PV Spend"
    const kind = /target spend/i.test(g.headers[0] || "") ? "spend"
      : /target profit/i.test(g.headers[0] || "") ? "profit"
      : (iSpend >= 0 || (iRemain >= 0 && iStart >= 0 && /target cpa/i.test(g.headers[0] || ""))) ? "pv" : "other";
    g.kind = kind;
    g.spendCol = iSpend;
    g.remainCol = iRemain; // PV tables may now show "Remaining Spend" instead of "Total Spend"
    g.startCol = iStart;
    g.actualCol = iActual;
    g.cpaCol = iCpa;

    g.rows.forEach((row) => {
      const key = norm(row.label);
      const set = (i, text, source, { zeroOk = false, force = false } = {}) => {
        if (i < 0 || text === "") return false;
        const empty = force || (zeroOk ? isEmptyCell(row.cells[i]) : row.cells[i] === "");
        if (!empty) return false;
        row.cells[i] = text;
        (row.filled = row.filled || []).push({ col: i, source });
        return true;
      };

      // Profit rows: Actual MTD is profit from the P&L tracker.
      const profit = sources.profitByLabel && sources.profitByLabel[key];
      if (profit != null && kind === "profit" && set(iActual, fmtMoney(profit), "P&L tracker", { zeroOk: true, force: !!(sources.profitForce && sources.profitForce.has(key)) })) {
        row.filled[row.filled.length - 1].value = Math.round(profit * 100) / 100;
      }

      // P&L-tracked offers (KEE-HL, KEE-ED): CPA comes from the buyer's P&L, never from Monday. Display only.
      const pl = sources.plCpaByLabel && sources.plCpaByLabel[key];
      const plOwned = !!((sources.plCpaKeys || []).includes(key));
      if (pl != null && kind === "profit" && iCpa >= 0) {
        row.cells[iCpa] = fmtMoney(pl);
        (row.filled = row.filled || []).push({ col: iCpa, source: "P&L CPA (display)", value: pl });
      }

      // Partner and PV rows whose ad account Meta reports on: spend and conversions (CPA) come straight from Meta.
      // A zero-conversion account shows N/A. Rows Meta has no recent data for fall back to Monday below.
      const mt = sources.metaByLabel && sources.metaByLabel[key];
      const metaCpa = !!mt && (kind === "spend" || kind === "pv") && iCpa >= 0 && !(sources.sheetCpa || []).includes(key);
      const metaSpend = !!mt && kind === "spend" && iActual >= 0;
      if (metaSpend) set(iActual, fmtMoney(mt.mtd), "Meta (MTD spend)", { zeroOk: true, force: true });
      if (metaCpa) {
        row.cells[iCpa] = mt.cpa != null ? fmtMoney(mt.cpa) : "N/A";
        (row.filled = row.filled || []).push({ col: iCpa, source: "Meta L7D CPA (display)", value: mt.cpa });
      }

      // Monday fallback (blank or zero cells only, real values only).
      const m = plOwned ? null : (sources.mondayByLabel && sources.mondayByLabel[key]);
      if (kind === "pv" && iCpa >= 0 && !metaCpa) {
        // PV CPA is Monday's L7D CPA; with no Monday figure the cell is marked N/A.
        if (m && m.cpa != null && m.cpa > 0) {
          // Monday is the source of truth for PVs: a figure it has replaces whatever the sheet holds (incl. earlier Monday writes).
          if (set(iCpa, fmtMoney(m.cpa), "Monday (L7D CPA)", { zeroOk: true, force: true })) row.filled[row.filled.length - 1].value = m.cpa;
        } else if (row.cells[iCpa] !== "N/A" && isEmptyCell(row.cells[iCpa])) {
          set(iCpa, "N/A", "N/A (no Monday L7D CPA)", { zeroOk: true });
          row.filled[row.filled.length - 1].value = "N/A";
        }
      }
      if (!m) return;
      // Partner (spend) rows: Monday is the source of truth, so it overrides stale sheet values.
      // CPA Offers (profit) rows: Monday's CPA L7D is what the team reads, so it replaces the sheet figure on the
      // dashboard only (display); the sheet cell itself is left alone unless it was blank (handled below).
      if (kind === "profit" && iCpa >= 0 && !(sources.sheetCpa || []).includes(key) && m.cpa != null && m.cpa > 0 && !isEmptyCell(row.cells[iCpa])) {
        row.cells[iCpa] = fmtMoney(m.cpa);
        (row.filled = row.filled || []).push({ col: iCpa, source: "Monday L7D CPA (display)", value: m.cpa });
      }
      if (kind !== "pv" && !metaCpa && !(sources.sheetCpa || []).includes(key) && m.cpa != null && m.cpa > 0 && set(iCpa, fmtMoney(m.cpa), "Monday (L7D CPA)", { zeroOk: true, force: kind === "spend" })) row.filled[row.filled.length - 1].value = m.cpa;
      if (m.spend != null && m.spend > 0 && kind === "spend" && !metaSpend && set(iActual, fmtMoney(m.spend), "Monday (MTD Spend)", { zeroOk: true, force: true })) row.filled[row.filled.length - 1].value = m.spend;
      // PVs always use Monday's "Current MTD Spend" column (not the month-named one). Remaining = starting spend - current spend.
      const pvSpend = m.currentSpend != null ? m.currentSpend : m.spend;
      // The PV spend column ("Total Q3 PV Spend") shows Monday's own total for that item when it has one.
      const colSpend = m.pvTotal != null ? m.pvTotal : pvSpend;
      if (kind === "pv" && iSpend >= 0 && m.pvTotal != null && !(pvSpend > 0)) {
        const filled = set(iSpend, fmtMoney(m.pvTotal), "Monday (MTD Spend)", { zeroOk: true, force: true });
        if (filled) row.filled[row.filled.length - 1].value = m.pvTotal;
      }
      if (kind === "pv" && pvSpend != null && pvSpend > 0) {
        const start = (iStart >= 0 && parseMoneyText(row.cells[iStart])) || sources.goalAmount || 20000;
        const remaining = Math.round(Math.max(0, start - pvSpend) * 100) / 100;
        if (iSpend >= 0) {
          const filled = set(iSpend, fmtMoney(colSpend), "Monday (MTD Spend)", { zeroOk: true, force: true });
          if (filled) row.filled[row.filled.length - 1].value = colSpend;
          if (filled && iRemain >= 0) {
            row.cells[iRemain] = fmtMoney(remaining);
            row.filled.push({ col: iRemain, source: "Goal minus spend" });
          }
        } else if (iRemain >= 0) {
          const filled = set(iRemain, fmtMoney(remaining), "Monday (Remaining Spend)", { zeroOk: true, force: true });
          if (filled) row.filled[row.filled.length - 1].value = remaining;
        }
      }
    });
  });
  return boardModel;
}

/**
 * Cells to write back into the sheet: PV "Total Spend" cells that were blank/$0 and got a
 * Monday MTD Spend, and PV "CPA" cells set to Monday's L7D CPA (or "N/A" when Monday has none). Returns [{ a1, value }] (cells[i] lives in sheet column i+1, i.e. B = cells[0]).
 */
function mondayWrites(boardModel) {
  const out = [];
  boardModel.groups.forEach((g) => {
    if (g.kind !== "pv" && g.kind !== "spend" && g.kind !== "profit") return;
    g.rows.forEach((r) => (r.filled || []).forEach((f) => {
      const cell = COLS[f.col + 1] + r.row;
      if (g.kind === "profit") {
        // CPA Offers rows (e.g. KEE-HL): write Monday L7D CPA into a blank CPA cell.
        if (f.col === g.cpaCol && /^Monday \(L7D CPA\)/.test(f.source) && f.value != null) out.push({ a1: cell, value: f.value, label: r.label });
        // Profit from the buyers' P&L (e.g. KEE-ED, KEE-HL) is written to Actual MTD too.
        else if (f.col === g.actualCol && f.source === "P&L tracker" && typeof f.value === "number") out.push({ a1: cell, value: f.value, label: r.label });
        return;
      }
      if (g.kind === "spend") {
        // Partner rows: write Monday MTD Spend (Actual MTD) and L7D CPA back to the sheet.
        if (f.col === g.actualCol && /^Monday \(MTD Spend\)/.test(f.source) && f.value != null) out.push({ a1: cell, value: f.value, label: r.label });
        else if (f.col === g.cpaCol && /^Monday \(L7D CPA\)/.test(f.source) && f.value != null) out.push({ a1: cell, value: f.value, label: r.label });
        return;
      }
      if (g.spendCol < 0 && f.col === g.remainCol && /^Monday \(Remaining Spend\)/.test(f.source) && typeof f.value === "number") {
        out.push({ a1: cell, value: f.value, label: r.label });
      } else if (f.col === g.spendCol && /^Monday \(MTD Spend\)/.test(f.source) && typeof f.value === "number") {
        out.push({ a1: cell, value: f.value, label: r.label });
      } else if (f.col === g.cpaCol && /^(Monday \(L7D CPA\)|N\/A)/.test(f.source) && f.value != null) {
        out.push({ a1: cell, value: f.value, label: r.label });
      }
    }));
  });
  return out;
}

/** Index source rows by sheet label using the config's label maps. */
/** Daily spend + purchases for one offer from the buyers' P&L (data.json). purchases = revenue / payout per purchase. */
function plDaily(data, spec) {
  if (!data || !data.dailyRevenue || !data.dailySpend || !spec) return [];
  const colIdx = (cols, b, a) => cols.findIndex((c) => c.buyerId === b && c.account === a);
  const byDate = {};
  (spec.buyers || []).forEach(([b, a]) => {
    const ri = colIdx(data.dailyRevenue.columns, b, a), si = colIdx(data.dailySpend.columns, b, a);
    if (ri >= 0) data.dailyRevenue.rows.forEach((r) => { (byDate[r.date] = byDate[r.date] || { spend: 0, revenue: 0 }).revenue += Number(r.revenue[ri]) || 0; });
    if (si >= 0) data.dailySpend.rows.forEach((r) => { (byDate[r.date] = byDate[r.date] || { spend: 0, revenue: 0 }).spend += Number(r.spend[si]) || 0; });
  });
  return Object.keys(byDate).sort().map((d) => ({ date: d, spend: byDate[d].spend, purchases: spec.payout > 0 ? byDate[d].revenue / spec.payout : 0 }));
}

/**
 * Daily spend for P&L-tracked offers comes straight from Meta (Meta Daily tab); the P&L is the back-up when Meta has
 * nothing for a day. Purchases come from the P&L (revenue / payout), scaled to Meta's spend when they differ, or
 * estimated from the trailing 14-day CPA when the P&L has no entry for that day.
 * metaDays = { "YYYY-MM-DD": {spend, results} } from the Meta Daily tab. Returns { date: {spend, results, src} }.
 */
function plMergedDaily(data, spec, metaDays) {
  const pl = {};
  plDaily(data, spec).forEach((d) => { pl[d.date] = d; });
  const dates = [...new Set([...Object.keys(pl), ...Object.keys(metaDays || {})])].sort();
  const ref = (() => {
    const rows = dates.filter((d) => pl[d] && pl[d].spend > 0 && pl[d].purchases > 0).slice(-14);
    const sp = rows.reduce((t, d) => t + pl[d].spend, 0), by = rows.reduce((t, d) => t + pl[d].purchases, 0);
    return by > 0 ? sp / by : null;
  })();
  const out = {};
  dates.forEach((d) => {
    const p = pl[d] && pl[d].spend > 0 ? pl[d] : null, m = metaDays && metaDays[d] && Number(metaDays[d].spend) > 0 ? Number(metaDays[d].spend) : 0;
    if (m > 0 && p) out[d] = { spend: m, results: p.purchases * (m / p.spend), src: "Meta" };
    else if (m > 0) out[d] = { spend: m, results: ref ? m / ref : 0, src: "Meta (est. purchases)" };
    else if (p) out[d] = { spend: p.spend, results: p.purchases, src: "P&L" };
  });
  return out;
}

/**
 * Meta-direct numbers per sheet label from the "Meta Daily" tab: month-to-date spend (complete days) and the last-7-day CPA
 * (spend / conversions). cpa is null when Meta reports no conversions. Labels with no recent Meta rows are left out
 * so the dashboard can fall back to Monday for them.
 */
function metaSummary(metaDaily, month) {
  const all = Object.values(metaDaily || {}).flatMap((m) => Object.keys(m));
  if (!all.length) return {};
  const end = all.sort().pop();
  const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const from7 = addDays(end, -6), stale = addDays(end, -2);
  const out = {};
  Object.entries(metaDaily).forEach(([label, days]) => {
    const dates = Object.keys(days).sort();
    if (!dates.length || dates[dates.length - 1] < stale) return;
    let mtd = 0, s7 = 0, r7 = 0;
    dates.forEach((d) => {
      const e = days[d] || {};
      if (d.startsWith(month)) mtd += Number(e.spend) || 0;
      if (d >= from7 && d <= end) { s7 += Number(e.spend) || 0; r7 += Number(e.results) || 0; }
    });
    out[norm(label)] = { mtd, cpa: r7 > 0 ? s7 / r7 : null, results7: r7, spend7: s7, end };
  });
  return out;
}

/** CPA over the last `n` days that have spend entered (the P&L is filled in a day behind). */
function plCpa(data, spec, n = 7) {
  const days = plDaily(data, spec).filter((d) => d.spend > 0).slice(-n);
  const spend = days.reduce((t, d) => t + d.spend, 0), buys = days.reduce((t, d) => t + d.purchases, 0);
  return days.length && buys > 0 ? spend / buys : null;
}

function buildSources({ metaDaily, cpaRows, mondayAll, matchesAny, board, goalAmount, data, cellProfit }) {
  const profitByLabel = {}, profitForce = new Set();
  Object.entries(cellProfit || {}).forEach(([label, v]) => { if (v != null) { profitByLabel[norm(label)] = v; profitForce.add(norm(label)); } });
  if (data && data.dailyRevenue && data.dailySpend && data.currentMonth) {
    const inMonth = (r) => String(r.date).startsWith(data.currentMonth);
    const colIdx = (cols, b, a) => cols.findIndex((c) => c.buyerId === b && c.account === a);
    Object.entries(board.dailyProfitMap || {}).forEach(([label, accts]) => {
      let total = 0, found = false;
      accts.forEach(([b, a]) => {
        const ri = colIdx(data.dailyRevenue.columns, b, a), si = colIdx(data.dailySpend.columns, b, a);
        if (ri < 0 || si < 0) return;
        found = true;
        total += data.dailyRevenue.rows.filter(inMonth).reduce((t, r) => t + (Number(r.revenue[ri]) || 0), 0);
        total -= data.dailySpend.rows.filter(inMonth).reduce((t, r) => t + (Number(r.spend[si]) || 0), 0);
      });
      if (found && !profitForce.has(norm(label))) { profitByLabel[norm(label)] = total; profitForce.add(norm(label)); }
    });
  }
  Object.entries(board.profitRowMap || {}).forEach(([label, matchers]) => {
    const hits = (cpaRows || []).filter((r) => !r.placeholder && matchesAny(matchers, r.buyer, r.name));
    if (hits.length && !profitForce.has(norm(label))) profitByLabel[norm(label)] = hits.reduce((s, r) => s + (Number(r.profit) || 0), 0);
  });

  // Monday: first word of the account name is the sheet label ("GAL (<$400)" -> GAL);
  // aliases cover accounts named differently. Active rows beat closed / non-account groups.
  const aliases = board.mondayAliases || {};
  const rank = (r) => (r.closed ? 2 : r.groupExcluded ? 1 : 0);
  const mondayByLabel = {};
  const hasDataBy = new Map();
  (mondayAll || []).forEach((r) => {
    const name = norm(r.name);
    const keys = [norm(name.split(/[\s(]/)[0])];
    Object.entries(aliases).forEach(([label, text]) => { if (name.includes(norm(text))) keys.push(norm(label)); });
    // Sheet label -> Monday first word, exact match (e.g. sheet "EDEN" is "EDE" in Monday).
    Object.entries(board.mondayFirstWord || {}).forEach(([label, word]) => { if (keys[0] === norm(word)) keys.push(norm(label)); });
    keys.forEach((k) => {
      if (!k) return;
      const cur = mondayByLabel[k];
      // Several Monday items can share a label (e.g. an old "LFA" and a new Partnerships one).
      // Open items beat closed ones; among open items, one with real data beats an empty one;
      // then the better-ranked group wins; then the one that has an L7D CPA.
      const hasData = r.cpaL7d > 0 || r.adSpend > 0 || r.currentSpend > 0;
      const rk = rank(r);
      const prevHas = cur && hasDataBy.get(cur);
      const better = !cur || (rk < 2 && cur.rank >= 2) || (rk < 2 && cur.rank < 2 && (
        (hasData && !prevHas) ||
        (hasData === prevHas && (rk < cur.rank || (rk === cur.rank && !(cur.cpa > 0) && r.cpaL7d > 0)))));
      if (better) { mondayByLabel[k] = { cpa: r.cpaL7d, spend: r.adSpend, currentSpend: r.currentSpend, pvTotal: r.pvTotal, rank: rk }; hasDataBy.set(mondayByLabel[k], hasData); }
    });
  });
  // Hand-entered MTD spend floors for one month (used while Monday's Dec MTD cell is stale). Never lowers a larger Monday value.
  const man = board.manualSpend;
  if (man && data && data.currentMonth === man.month) {
    Object.entries(man.values || {}).forEach(([label, v]) => {
      const k = norm(label), cur = mondayByLabel[k];
      if (!cur) mondayByLabel[k] = { cpa: null, spend: v, currentSpend: undefined, pvTotal: undefined, rank: 0 };
      else if (!(cur.spend >= v)) cur.spend = v;
    });
  }
  const plCpaByLabel = {};
  Object.entries(board.plCpa || {}).forEach(([label, spec]) => { const v = plCpa(data, spec); if (v != null) plCpaByLabel[norm(label)] = v; });
  const metaByLabel = metaDaily && data && data.currentMonth ? metaSummary(metaDaily, data.currentMonth) : {};
  (board.plCpa ? Object.keys(board.plCpa) : []).forEach((l) => { delete metaByLabel[norm(l)]; });
  return { metaByLabel, plCpaByLabel, plCpaKeys: Object.keys(board.plCpa || {}).map(norm), profitByLabel, profitForce, mondayByLabel, goalAmount, sheetCpa: (board.cpaFromSheet || []).map(norm) };
}

module.exports = { metaSummary, plMergedDaily, plDaily, plCpa, dropHidden, mondayWrites, colorHex, applyColors, parseBoard, listToggles, fillActuals, buildSources, parseToggleValue, parseMoneyText, fmtMoney, colIndex, norm };
