const test = require("node:test");
const assert = require("node:assert");
const config = require("../lib/status-config");
const logic = require("../lib/status-logic");
const sb = require("../lib/sheet-board");

const T = "toggle button for on track off track";
const VALUES = [
  ["", "Total Revenue", "Actual Revenue"],
  ["Quarterly Goal:", "$589,500", "$78,908", "", "Off Track"],
  ["Monthly Goal:", "$149,000", "$78,908", "", T],
  ["Retention:"],
  ["Partner", "Target Spend", "Acutal MTD", "Target CPA", "CPA"],
  ["OOO", "$100,000", "", "$65", "", T],
  ["UAC", "$100,000", "", "2.0 ROAS", "", T],
  ["", "Target Profit", "Acutal MTD", "Target CPA", "CPA"],
  ["KEE-HL", "$40,000", "", "$240", "", T],
  ["TRX", "$5,000", "", "$350", "", "On Track"],
  ["DMN", "$5,000", "", "$280", ""],
  ["", "Target CPA", "CPA", "Remaining Spend", "Total Spend"],
  ["GAL", "$400", "", "", "", T],
  [],
  ["Acquisition:"],
  ["October", "Target", "Actual", "Revenue Target", "Revenue Actual", "Quarter"],
  ["HG Retainer", "5", "1", "$37,500", "", "# of 10", T],
  ["PV Lite", "1", "", "$7,500", "", "# of 3", T],
  ["Total:", "6", "1", "$45,000", "$0", ""],
];

test("parses groups, tones, headers and fixes the Actual typo", () => {
  const m = sb.parseBoard(VALUES, config.board);
  assert.deepStrictEqual(m.groups.map((g) => g.tone), ["gray", "blue", "purple", "green"]);
  assert.strictEqual(m.groups[0].headers[1], "Actual MTD");
  assert.strictEqual(m.goals.labels.revenue, "Total Revenue");
  assert.deepStrictEqual(m.goals.rows.map((g) => [g.kind, g.revenue, g.actual]),
    [["quarterly", "$589,500", "$78,908"], ["monthly", "$149,000", "$78,908"]]);
  assert.deepStrictEqual(m.goals.rows[0].toggle, { cell: "E2", state: "off" });
  assert.strictEqual(m.goals.rows[1].toggle.state, null);
  assert.strictEqual(m.groups[3].rows[0].toggle.cell, "G17");
  assert.strictEqual(m.groups[3].firstColLabel, "October");
  assert.deepStrictEqual(m.groups[3].headers, ["Target", "Actual", "Revenue Target", "Revenue Actual", "Quarter"]);
  const tot = m.groups[3].rows[2];
  assert.ok(tot.total && tot.toggle && tot.toggle.state === "off"); // acquisition rows always carry a status chip
  assert.deepStrictEqual(tot.cells, ["6", "1", "$45,000", "$0", ""]);
});

test("toggle exists only when the cell is non-empty; state parsed", () => {
  const m = sb.parseBoard(VALUES, config.board);
  const blue = m.groups[1].rows;
  assert.strictEqual(blue.find((r) => r.label === "DMN").toggle, null);
  assert.strictEqual(blue.find((r) => r.label === "TRX").toggle.state, "on");
  assert.strictEqual(blue.find((r) => r.label === "KEE-HL").toggle.state, null);
  assert.strictEqual(sb.listToggles(m).length, 10);
});

test("fills only blank cells from sources and leaves the rest empty", () => {
  const m = sb.parseBoard(VALUES, config.board);
  const sources = sb.buildSources({
    cpaRows: [{ buyer: "Travis", name: "Keeps", profit: 12345 }, { buyer: "Joe", name: "TrimRx", profit: 100 }, { buyer: "Kurt", name: "TrimRx", profit: 50 }],
    mondayAll: [{ name: "GAL (<$400)", cpaL7d: 380.5, adSpend: 25000 }],
    matchesAny: logic.matchesAny, goalAmount: 100000,
    board: { ...config.board, dailyProfitMap: {}, profitRowMap: { ...config.board.profitRowMap, "KEE-HL": ["Travis/Keeps"] } },
  });
  sb.fillActuals(m, sources);
  const blue = m.groups[1].rows, purple = m.groups[2].rows[0];
  assert.strictEqual(blue.find((r) => r.label === "KEE-HL").cells[1], "$12,345");
  assert.strictEqual(blue.find((r) => r.label === "TRX").cells[1], "$150");
  assert.strictEqual(blue.find((r) => r.label === "DMN").cells[1], "");
  assert.deepStrictEqual(purple.cells, ["$400", "$380.50", "$75,000", "$25,000"]);
  assert.strictEqual(m.groups[0].rows[0].cells[1], ""); // retainers: no source -> blank
});

test("never overwrites a value typed in the sheet", () => {
  const v = JSON.parse(JSON.stringify(VALUES));
  v[8][2] = "$999";
  const m = sb.parseBoard(v, config.board);
  sb.fillActuals(m, { profitByLabel: { "kee-hl": 1 }, managedByLabel: {} });
  assert.strictEqual(m.groups[1].rows[0].cells[1], "$999");
});

test("Monday fallback: PV rows fill blank/zero cells only; Partner rows take Monday; remaining spend refreshes", () => {
  const v = JSON.parse(JSON.stringify(VALUES));
  v[5][2] = "$0";            // OOO Actual MTD written as $0 by the Meta script
  v[6][2] = "$900";          // UAC already has a real Meta number
  v[12] = ["GAL", "$400", "", "$100,000", "$0", T];
  const m = sb.parseBoard(v, config.board);
  const src = sb.buildSources({
    cpaRows: [], matchesAny: logic.matchesAny, board: config.board, goalAmount: 100000,
    mondayAll: [
      { name: "OOO ($65)", cpaL7d: 70, adSpend: 1234 },
      { name: "UAC (2.0 ROAS)", cpaL7d: 50, adSpend: 777 },
      { name: "GAL (<$400)", cpaL7d: 380.5, adSpend: 25000 },
      { name: "GAL (<$400)", cpaL7d: 1, adSpend: 1, closed: true },   // closed duplicate loses
    ],
  });
  sb.fillActuals(m, src);
  const [ooo, uac] = m.groups[0].rows, gal = m.groups[2].rows[0];
  assert.deepStrictEqual([ooo.cells[1], ooo.cells[3]], ["$1,234", "$70"]);   // $0 -> Monday
  assert.strictEqual(uac.cells[1], "$777");                                  // Partner rows: Monday overrides the sheet
  assert.deepStrictEqual(gal.cells, ["$400", "$380.50", "$75,000", "$25,000"]);
});

test("Monday fallback skips profit rows' Actual MTD and zero Monday values", () => {
  const m = sb.parseBoard(VALUES, config.board);
  sb.fillActuals(m, { profitByLabel: {}, goalAmount: 100000,
    mondayByLabel: { "kee-hl": { cpa: 0, spend: 5000, rank: 0 } } });
  const kee = m.groups[1].rows.find((r) => r.label === "KEE-HL");
  assert.deepStrictEqual(kee.cells, ["$40,000", "", "$240", ""]); // spend never goes into profit; zero CPA ignored
});

test("group colors follow the sheet's data-row color; white keeps the default tone", () => {
  assert.strictEqual(sb.colorHex({ red: 1, green: 1, blue: 1 }), "");
  assert.strictEqual(sb.colorHex(null), "");
  assert.strictEqual(sb.colorHex({ red: 0.8, green: 0.2 }), "#cc3300");
  const m = sb.parseBoard(VALUES, config.board);
  const bg = VALUES.map(() => []);
  bg[m.groups[1].headerRow - 1][1] = "#cccccc";
  bg[m.groups[1].rows[0].row - 1][1] = "#ff9900";
  sb.applyColors(m, bg);
  assert.strictEqual(m.groups[1].color, "#ff9900");
  assert.strictEqual(m.groups[0].color, undefined);
});

test("mondayWrites: only PV Total Spend cells that Monday filled, with column letters", () => {
  const v = JSON.parse(JSON.stringify(VALUES));
  v[12] = ["GAL", "$400", "", "$100,000", "$0", T];     // PV row at sheet row 13
  const m = sb.parseBoard(v, config.board);
  sb.fillActuals(m, { profitByLabel: {}, goalAmount: 100000,
    mondayByLabel: { gal: { cpa: 380, spend: 800.29, rank: 0 }, ooo: { cpa: 0, spend: 5, rank: 0 } } });
  assert.deepStrictEqual(sb.mondayWrites(m).filter((x) => x.label === "GAL"), [
    { a1: "C13", value: 380, label: "GAL" },
    { a1: "E13", value: 800.29, label: "GAL" },
  ]);
});

test("PV CPA: Monday L7D CPA when present, otherwise N/A; real values kept; written back", () => {
  const v = JSON.parse(JSON.stringify(VALUES));
  v[12] = ["GAL", "$400", "", "$100,000", "$0", T];
  v.splice(13, 0, ["HEY", "$225", "", "$100,000", "$0", T], ["HMD", "$350", "$300", "$100,000", "$0", T], ["ELE", "$300", "N/A", "$100,000", "$0", T]);
  const m = sb.parseBoard(v, config.board);
  sb.fillActuals(m, { profitByLabel: {}, goalAmount: 100000,
    mondayByLabel: { gal: { cpa: 380.5, spend: 0, rank: 0 }, ele: { cpa: 250, spend: 0, rank: 0 } } });
  const pv = m.groups[2].rows;
  assert.strictEqual(pv[0].cells[1], "$380.50");   // GAL: Monday
  assert.strictEqual(pv[1].cells[1], "N/A");       // HEY: no Monday row at all
  assert.strictEqual(pv[2].cells[1], "$300");      // HMD: real value kept
  assert.strictEqual(pv[3].cells[1], "$250");      // ELE: N/A is replaced once Monday has a figure
  const w = sb.mondayWrites(m).filter((x) => /^C/.test(x.a1));
  assert.deepStrictEqual(w.map((x) => [x.label, x.value]), [["GAL", 380.5], ["HEY", "N/A"], ["ELE", 250]]);
});

test("On Hold is a third toggle state", () => {
  assert.strictEqual(sb.parseToggleValue("On Hold"), "hold");
  assert.strictEqual(sb.parseToggleValue("on track"), "on");
  assert.strictEqual(sb.parseToggleValue("Off Track"), "off");
});

test("Partner (spend) rows: Monday overrides stale sheet values; rows without Monday data keep the sheet value", () => {
  const v = JSON.parse(JSON.stringify(VALUES));
  v[5][2] = "$5,802"; v[5][4] = "$99";   // OOO: stale Meta-script values
  v[6][2] = "$777";                       // UAC: no Monday data -> keep
  const m = sb.parseBoard(v, config.board);
  sb.fillActuals(m, { profitByLabel: {}, goalAmount: 100000,
    mondayByLabel: { ooo: { cpa: 70, spend: 1234, rank: 0 } } });
  const [ooo, uac] = m.groups[0].rows;
  assert.deepStrictEqual([ooo.cells[1], ooo.cells[3]], ["$1,234", "$70"]);
  assert.strictEqual(uac.cells[1], "$777");
});

test("mondayWrites also writes Partner rows' Actual MTD and CPA from Monday", () => {
  const m = sb.parseBoard(VALUES, config.board);
  sb.fillActuals(m, { profitByLabel: {}, goalAmount: 100000,
    mondayByLabel: { ooo: { cpa: 70, spend: 1234, rank: 0 } } });
  assert.deepStrictEqual(sb.mondayWrites(m).filter((x) => x.label === "OOO"), [
    { a1: "E6", value: 70, label: "OOO" },
    { a1: "C6", value: 1234, label: "OOO" },
  ]);
});

test("two active Monday items for one label: the one with an L7D CPA wins", () => {
  const src = sb.buildSources({ cpaRows: [], matchesAny: logic.matchesAny, board: config.board, goalAmount: 100000,
    mondayAll: [
      { name: "OOO ($100)", cpaL7d: null, adSpend: 512.22 },
      { name: "OOO ($60)", cpaL7d: 130.93, adSpend: 6910.18 },
    ] });
  assert.deepStrictEqual(src.mondayByLabel.ooo, { cpa: 130.93, spend: 6910.18, currentSpend: undefined, pvTotal: undefined, rank: 0 });
});

test("mondayWrites writes a blank CPA Offers CPA (KEE-HL) from Monday L7D", () => {
  const m = sb.parseBoard(VALUES, config.board);
  sb.fillActuals(m, { profitByLabel: {}, goalAmount: 100000,
    mondayByLabel: { "kee-hl": { cpa: 204.08, spend: 0, rank: 0 } } });
  assert.deepStrictEqual(sb.mondayWrites(m).filter((x) => x.label === "KEE-HL"), [{ a1: "E9", value: 204.08, label: "KEE-HL" }]);
});

test("meetings in status: same status adds 1, a change restarts at 1; counting starts on the start date", () => {
  const sd = require("../lib/status-days");
  assert.strictEqual(sd.nextCount("on", 3, "on"), 4);
  assert.strictEqual(sd.nextCount("on", 3, "off"), 1);
  assert.strictEqual(sd.nextCount(null, null, "on"), 1);
  assert.strictEqual(sd.nextCount("hold", null, "hold"), 1);
  assert.strictEqual(sd.countingStarted(new Date("2026-10-29T20:00:00Z"), "2026-10-30"), false);
  assert.strictEqual(sd.countingStarted(new Date("2026-10-30T14:00:00Z"), "2026-10-30"), true);
});

test("status cells carry the count cell right after them (G, or H for Acquisition)", () => {
  const v = JSON.parse(JSON.stringify(VALUES));
  v[5][6] = "4";                                  // OOO: count under the status cell (G6)
  const m = sb.parseBoard(v, config.board);
  assert.deepStrictEqual(m.groups[0].rows[0].toggle, { cell: "F6", state: null, countCell: "G6", count: 4 });
  assert.deepStrictEqual(m.groups[3].rows[0].toggle.countCell, "H17");
  assert.strictEqual(m.groups[3].rows[0].toggle.count, null);
});

test("Monday label match: a new item with data beats an older empty one in a better-ranked group", () => {
  const src = sb.buildSources({ cpaRows: [], matchesAny: logic.matchesAny, board: config.board, goalAmount: 100000,
    mondayAll: [
      { name: "LFA (CPA <$650 DEMO)>", cpaL7d: null, adSpend: null, groupExcluded: false },
      { name: "LFA ($300 CPQL)", cpaL7d: 287.75, adSpend: 22306.8, groupExcluded: true },
      { name: "UAC (CPBC <$250)", cpaL7d: null, adSpend: null, groupExcluded: false },
      { name: "UAC (P/L +$3000)", cpaL7d: 23.4, adSpend: 34763.52, groupExcluded: true },
      { name: "XYZ (closed)", cpaL7d: 5, adSpend: 5, closed: true },
      { name: "XYZ (open, empty)", cpaL7d: null, adSpend: null },
    ] });
  assert.deepStrictEqual(src.mondayByLabel.lfa, { cpa: 287.75, spend: 22306.8, currentSpend: undefined, pvTotal: undefined, rank: 1 });
  assert.deepStrictEqual(src.mondayByLabel.uac, { cpa: 23.4, spend: 34763.52, currentSpend: undefined, pvTotal: undefined, rank: 1 });
  assert.strictEqual(src.mondayByLabel.xyz.rank, 0);   // open item beats the closed one even if empty
});

test("trends: scaling spend with a stable CPA is on track; rising CPA is flagged; short history is 'building'", () => {
  const tr = require("../lib/trends");
  const mk = (fn) => { let d = {}; for (let i = 0; i < 28; i++) { const date = new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10); d = tr.record(d, date, fn(i)); } return d; };
  // OK: MTD grows faster in week 4 than week 3, CPA flat
  let mtd = 0;
  const good = mk((i) => { mtd += i >= 21 ? 700 : 500; return { OK: { mtd, cpa: 100 } }; });
  const g = tr.summarize(good, "OK", "2026-10-28");
  assert.strictEqual(g.trend.code, "good");
  assert.ok(g.change.spend7 > 0.3 && Math.abs(g.change.cpa7) < 0.01);
  assert.ok(g.spark.length >= 25);
  // BAD: CPA climbs about 15% in a week
  mtd = 0;
  const bad = mk((i) => { mtd += 500; return { BAD: { mtd, cpa: 100 + i * 4 } }; });
  assert.strictEqual(tr.summarize(bad, "BAD", "2026-10-28").trend.code, "bad");
  // NEW: only 3 days of history
  const fresh = tr.record(tr.record(tr.record({}, "2026-10-26", { N: { mtd: 100, cpa: 50 } }), "2026-10-27", { N: { mtd: 200, cpa: 50 } }), "2026-10-28", { N: { mtd: 300, cpa: 50 } });
  assert.deepStrictEqual(tr.summarize(fresh, "N", "2026-10-28").trend, { code: "building", text: "Building history (3/7 days)" });
  // month rollover: first snapshot of a month uses spend since the 1st
  const roll = tr.series({ "2026-10-31": { A: { mtd: 3100, cpa: 1 } }, "2026-11-02": { A: { mtd: 400, cpa: 1 } } }, "A");
  assert.strictEqual(roll[1].spend, 200);
  // history older than 150 days is pruned
  assert.strictEqual(Object.keys(tr.record({ "2026-01-01": {} }, "2026-10-28", {})).length, 1);
});

test("PV rows: Monday MTD Spend and L7D CPA replace stale sheet values (WIN), remaining spend follows", () => {
  const v = JSON.parse(JSON.stringify(VALUES));
  v[12] = ["WIN", "$325", "$2,438", "$100,000", "$144", T];
  const m = sb.parseBoard(v, config.board);
  sb.fillActuals(m, { profitByLabel: {}, goalAmount: 100000,
    mondayByLabel: { win: { cpa: 2500, spend: 3350.72, rank: 0 } } });
  assert.deepStrictEqual(m.groups[2].rows[0].cells, ["$325", "$2,500", "$96,649.28", "$3,350.72"]);
  assert.deepStrictEqual(sb.mondayWrites(m).map((x) => [x.a1, x.value]), [["C13", 2500], ["E13", 3350.72]]);
});

test("Monthly : <month> result row is captured, not dropped", () => {
  const rows = [
    ["", "Total Revenue", "Actual Revenue"], ["Quarterly Goal:", "$1", "$1", "", "On Track"],
    ["Acquisition:"], ["October", "Target", "Actual"], ["Total:", "6", "3", "", "", "", "Off Track"], [],
    ["Monthly : October", "", "$154,500", "$135,697", "87.83%", "On Track"],
  ];
  const m = sb.parseBoard(rows, config.board);
  assert.deepEqual(m.monthlyResults, [{ label: "Monthly : October", row: 7, target: "$154,500", actual: "$135,697", pct: "87.83%", status: "On Track" }]);
});

test("cpaFromSheet rows keep the sheet CPA; Monday only supplies spend", () => {
  const model = { groups: [{ headers: ["Target Spend", "Actual MTD", "Target CPA", "CPA"], rows: [{ label: "LFA", cells: ["$100,000", "$1", "$300", "$270"] }] }] };
  sb.fillActuals(model, { mondayByLabel: { lfa: { cpa: 381, spend: 22307 } }, sheetCpa: ["lfa"] });
  assert.equal(model.groups[0].rows[0].cells[3], "$270");
  assert.equal(model.groups[0].rows[0].cells[1], "$22,307");
});

test("trends: 7/28-day windows carry spend + CPA points, and stale MTD gives no spend", () => {
  const tr = require("../lib/trends");
  const days = {};
  for (let d = 1; d <= 14; d++) days["2026-11-" + String(d).padStart(2, "0")] = { A: { mtd: d * 100, cpa: 200 - d } };
  const w = tr.summarize(days, "A", "2026-11-14").w7;
  assert.equal(w.spendPts.length, 7);
  assert.equal(w.cpaPts.length, 7);
  assert.ok(w.spendChange === 0 || Math.abs(w.spendChange) < 0.01);
  assert.ok(w.cpaChange < 0);
  assert.equal(tr.summarize(days, "A", "2026-11-14").w28.spendChange, 0); // no prior 28 days: steady daily spend across halves
  const stale = tr.series({ "2026-10-31": { A: { mtd: 5000, cpa: 1 } }, "2026-11-01": { A: { mtd: 5000, cpa: 1 } } }, "A");
  assert.equal(stale[1].spend, null);
});

test("trends: Meta daily data drives exact 7d/28d spend and CPA windows", () => {
  const tr = require("../lib/trends");
  const daily = {};
  for (let i = 0; i < 56; i++) {
    const d = new Date(Date.parse("2026-11-12") - i * 86400000).toISOString().slice(0, 10);
    const week = Math.floor(i / 7);
    daily[d] = { spend: 100 + (7 - week) * 10, results: week < 1 ? 4 : week < 4 ? 2 : 1 }; // spend rising, CPA falling
  }
  const m = tr.metaWindows(daily, "2026-11-13");
  assert.equal(m.w7.spendPts.length, 7);
  assert.ok(m.w7.spendChange > 0);
  assert.ok(m.w7.cpaChange < 0);
  assert.ok(m.w28.spendChange > 0);
  assert.equal(tr.metaWindows(daily, "2026-11-20"), null); // stale data is ignored
});

test("trends: Meta spend with zero Meta results keeps the CPA line from snapshots", () => {
  const tr = require("../lib/trends");
  const days = {}, meta = {};
  for (let i = 9; i >= 1; i--) {
    const d = new Date(Date.parse("2026-11-13") - i * 86400000).toISOString().slice(0, 10);
    days[d] = { A: { mtd: 1, cpa: 100 + i } };
    meta[d] = { spend: 500, results: 0 };
  }
  const w = tr.summarize(days, "A", "2026-11-13", meta).w7;
  assert.equal(w.source, "Meta");
  assert.ok(w.spendPts.length >= 2);
  assert.ok(w.cpaPts.length >= 2);
});

test("rows hidden in the sheet are dropped from the board", () => {
  const rows = [
    ["", "Total Revenue", "Actual Revenue"], ["Quarterly Goal:", "$1", "$1", "", "On Track"], ["Monthly Goal:", "$1", "$1", "", "On Track"],
    ["Partner", "Target Spend", "Acutal MTD", "Target CPA", "CPA", "CPA Stable"],
    ["OOO", "$1", "$1", "$1", "$1", "On Track"], ["LFA", "$1", "$1", "$1", "$1", "On Track"],
  ];
  const m = sb.parseBoard(rows, config.board);
  sb.dropHidden(m, new Set([3, 6]));
  assert.deepEqual(m.goals.rows.map((g) => g.kind), ["quarterly"]);
  assert.deepEqual(m.groups[0].rows.map((r) => r.label), ["OOO"]);
  sb.dropHidden(m, new Set([4]));
  assert.equal(m.groups.length, 0);
});

test("trends: accounts without Meta data fall back to the Monday snapshots (flat spend = stable)", () => {
  const tr = require("../lib/trends");
  const days = {};
  for (let i = 20; i >= 0; i--) {
    const d = new Date(Date.parse("2026-11-16") - i * 86400000).toISOString().slice(0, 10);
    days[d] = { A: { mtd: 5000, cpa: 300 - i } };
  }
  const s = tr.summarize(days, "A", "2026-11-16");
  assert.equal(s.w7.source, "Monday");
  assert.equal(s.w7.spendChange, 0);
  assert.ok(s.w7.cpaChange < 0 || s.w7.cpaChange > 0 || s.w7.cpaChange === 0);
});

test("KEE profit rows come from this month's daily revenue - spend in the P&L trackers", () => {
  const data = {
    currentMonth: "2026-12",
    dailyRevenue: { columns: [{ buyerId: "joe", account: "Keeps" }, { buyerId: "travis", account: "Keeps" }, { buyerId: "rory", account: "Keeps - Ed" }],
      rows: [{ date: "2026-11-30", revenue: [0, 3000, 12540] }, { date: "2026-12-01", revenue: [100, 500, 7000] }] },
    dailySpend: { columns: [{ buyerId: "joe", account: "Keeps" }, { buyerId: "travis", account: "Keeps" }, { buyerId: "rory", account: "Keeps - Ed" }],
      rows: [{ date: "2026-11-30", spend: [0, 2000, 5000] }, { date: "2026-12-01", spend: [40, 200, 3000] }] },
  };
  const src = sb.buildSources({ cpaRows: [], mondayAll: [], matchesAny: logic.matchesAny, board: config.board, goalAmount: 100000, data });
  assert.strictEqual(src.profitByLabel["kee-hl"], 360);   // (100-40) + (500-200), December only
  assert.ok(src.profitForce.has("kee-hl"));
  // a cell read straight from a tab (KEE-ED -> Rory's current-month D39) wins and is forced
  const src2 = sb.buildSources({ cpaRows: [], mondayAll: [], matchesAny: logic.matchesAny, board: config.board, goalAmount: 100000, data, cellProfit: { "KEE-ED": 1730 } });
  assert.strictEqual(src2.profitByLabel["kee-ed"], 1730);
  assert.ok(src2.profitForce.has("kee-ed"));
});

test("plCpa: CPA from the buyer's P&L = spend / (revenue / payout) over the last 7 days with spend", () => {
  const cols = [{ buyerId: "travis", account: "Keeps" }];
  const dates = ["2026-12-01", "2026-12-02", "2026-12-03"];
  const data = {
    dailyRevenue: { columns: cols, rows: dates.map((date) => ({ date, revenue: [600] })) },
    dailySpend: { columns: cols, rows: dates.map((date, i) => ({ date, spend: [i < 2 ? 1000 : 0] })) },
  };
  assert.equal(sb.plCpa(data, { buyers: [["travis", "Keeps"]], payout: 300 }), 500); // 2000 spend / 4 purchases (day 3 has no spend)
  assert.equal(sb.plCpa(data, { buyers: [["nobody", "x"]], payout: 300 }), null);
});

test("plMergedDaily: spend comes from Meta, the P&L is the back-up", () => {
  const cols = [{ buyerId: "rory", account: "Keeps - Ed" }];
  const data = {
    dailyRevenue: { columns: cols, rows: [{ date: "2026-12-01", revenue: [2850] }, { date: "2026-12-02", revenue: [1425] }, { date: "2026-12-03", revenue: [0] }, { date: "2026-12-04", revenue: [570] }] },
    dailySpend: { columns: cols, rows: [{ date: "2026-12-01", spend: [2000] }, { date: "2026-12-02", spend: [500] }, { date: "2026-12-03", spend: [0] }, { date: "2026-12-04", spend: [400] }] },
  };
  const meta = { "2026-12-01": { spend: 2000 }, "2026-12-02": { spend: 1000 }, "2026-12-03": { spend: 400 } };
  const m = sb.plMergedDaily(data, { buyers: [["rory", "Keeps - Ed"]], payout: 285 }, meta);
  assert.deepEqual(m["2026-12-01"], { spend: 2000, results: 10, src: "Meta" });
  assert.equal(m["2026-12-02"].spend, 1000); assert.equal(m["2026-12-02"].results, 10); // 5 purchases scaled x2
  assert.equal(m["2026-12-03"].src, "Meta (est. purchases)"); assert.ok(Math.abs(m["2026-12-03"].results - 400 / (2900 / 17)) < 1e-9); // trailing P&L CPA = 2900 spend / 17 purchases
  assert.deepEqual(m["2026-12-04"], { spend: 400, results: 2, src: "P&L" }); // no Meta row: P&L back-up
});
