const CONFIG = {
  tab: 'Sheet1',
  managedGoal: 100000,                 // monthly ad spend goal for the "Target CPA" (managed) rows
  resultActions: ['purchase', 'omni_purchase', 'offsite_conversion.fb_pixel_purchase'],
  // sheet label -> text(s) found in the ad account name; used only for labels that are not in "accounts" below
  aliases: { BHA: ['BHA'], UAC: ['UAC'] },
  // sheet label -> exact Meta ad account ID and the conversion event to count (blank event = step06, else purchases)
  accounts: {
    'OOO':    { id: '1037595558708513', event: 'step06' },
    'LFA':    { id: '4473563092902681', event: 'Qualified Lead' },
    'UAC':    { id: '1279763958713303', event: 'Website Completed Registration' },
    'ELE':    { id: '1330604450139037', event: 'purchases' },
    'KEE-HL': { id: '1288223980119767', event: 'TO_05' },
    'KEE-ED': { id: '2288904745242922', event: 'TO_05' },
    // PVs (blank event = each campaign's own Results column)
    'WIN':    { id: '28178024671792492', event: '' },
    'HUM':    { id: '1675259040556527', event: '' },
    'EDEN':   { id: '1472115830895927', event: '' },
    'GAL':    { id: '1477569894238438', event: '' },
  },
};

// Standard Meta events the sheet names in plain words -> the action types Meta reports for them.
const EVENT_TYPES = {
  'purchases': ['purchase', 'omni_purchase', 'offsite_conversion.fb_pixel_purchase'],
  'purchase': ['purchase', 'omni_purchase', 'offsite_conversion.fb_pixel_purchase'],
  'website completed registration': ['complete_registration', 'omni_complete_registration', 'offsite_conversion.fb_pixel_complete_registration'],
  'completed registration': ['complete_registration', 'omni_complete_registration', 'offsite_conversion.fb_pixel_complete_registration'],
};

// Every script property whose name starts with META_TOKEN is used (META_TOKEN, META_TOKEN_BM2, META_TOKEN_BM3 ...).
function tokens_() {
  const p = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(p).filter(k => /^META_TOKEN/.test(k)).sort().map(k => p[k]).filter(Boolean);
}

function graph_(path, token) {
  const sep = path.indexOf('?') >= 0 ? '&' : '?';
  const url = 'https://graph.facebook.com/v23.0/' + path + sep + 'access_token=' + encodeURIComponent(token || tokens_()[0]);
  const r = JSON.parse(UrlFetchApp.fetch(url, { muteHttpExceptions: true }).getContentText());
  if (r.error) throw new Error(r.error.message);
  return r;
}

function adAccounts_() {
  const seen = {}, out = [];
  tokens_().forEach(token => {
    const add = a => { if (a && a.account_id && !seen[a.account_id]) { seen[a.account_id] = 1; out.push({ name: a.name, id: a.account_id, token: token }); } };
    const page_ = first => {
      let r = first;
      while (true) {
        (r.data || []).forEach(add);
        if (!(r.paging && r.paging.next)) break;
        r = JSON.parse(UrlFetchApp.fetch(r.paging.next, { muteHttpExceptions: true }).getContentText());
        if (r.error) throw new Error(r.error.message);
      }
    };
    try { page_(graph_('me/adaccounts?fields=name,account_id&limit=100', token)); }
    catch (e) { Logger.log('me/adaccounts: ' + e.message); }
    try {
      (graph_('me/businesses?fields=id,name&limit=50', token).data || []).forEach(b => {
        ['owned_ad_accounts', 'client_ad_accounts'].forEach(edge => {
          try { page_(graph_(b.id + '/' + edge + '?fields=name,account_id&limit=100', token)); }
          catch (e) { Logger.log(b.name + ' ' + edge + ': ' + e.message); }
        });
      });
    } catch (e) { Logger.log('businesses: ' + e.message); }
  });
  return out;
}

function acctCfg_(label) {
  return CONFIG.accounts[label] || CONFIG.accounts[String(label).toUpperCase()] || null;
}

// All ad accounts that belong to a sheet label. A label listed in CONFIG.accounts is matched by its exact ad account ID.
function findAccounts_(label, accounts) {
  const cfg = acctCfg_(label);
  if (cfg) {
    const hit = accounts.filter(a => String(a.id) === String(cfg.id));
    if (hit.length) return hit;
    // not in the lists above: ask each token for the account directly
    for (const token of tokens_()) {
      try {
        const r = graph_('act_' + cfg.id + '?fields=name,account_id', token);
        const a = { name: r.name, id: r.account_id, token: token };
        accounts.push(a);
        return [a];
      } catch (e) { /* try the next token */ }
    }
    return [];
  }
  let alias = CONFIG.aliases[String(label).toUpperCase()];
  if (alias && !Array.isArray(alias)) alias = [alias];
  return accounts.filter(a => {
    const n = a.name.toLowerCase();
    if (alias) return alias.some(x => n.indexOf(String(x).toLowerCase()) >= 0);
    const esc = label.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|[^a-z0-9])' + esc + '([^a-z0-9]|$)').test(n);
  });
}

const norm_ = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ccCache_ = {};

// Custom conversions of an ad account: { id: name }
function customConversions_(acct) {
  if (ccCache_[acct.id]) return ccCache_[acct.id];
  const m = {};
  try {
    let r = graph_('act_' + acct.id + '/customconversions?fields=id,name&limit=100', acct.token);
    while (true) {
      (r.data || []).forEach(c => { m[c.id] = c.name; });
      if (!(r.paging && r.paging.next)) break;
      r = JSON.parse(UrlFetchApp.fetch(r.paging.next, { muteHttpExceptions: true }).getContentText());
      if (r.error) break;
    }
  } catch (e) { Logger.log('customconversions ' + acct.name + ': ' + e.message); }
  return (ccCache_[acct.id] = m);
}

// Conversions for one day/period of one account: the event set for the label in CONFIG.accounts.
// Conversions per row (campaign / campaign-day) of one account. The counting method is chosen once for the whole
// account so campaigns are never mixed: the configured event if any campaign has it, else purchases, else Meta's
// own Results column.
function rowCounts_(rows, label, acct) {
  const ev = rows.map(d => countEvent_(d.actions || [], label, acct));
  if (ev.some(n => n > 0)) return ev;
  const cfg = acctCfg_(label);
  if (cfg && cfg.event) {
    // Named event with no action match: use Meta's Results column, but only for campaigns whose result IS that event
    // (judged by the result's indicator). If Meta gives no indicator at all, the whole column is used.
    const key = norm_(cfg.event), cc = customConversions_(acct);
    const ind = rows.map(d => String((d.results && d.results[0] && d.results[0].indicator) || ''));
    if (ind.every(x => !x)) return rows.map(resultsCol_);
    return rows.map((d, i) => {
      const m = /custom\.(\d+)/.exec(ind[i]);
      const nm = m ? cc[m[1]] : '';
      return (norm_(ind[i]).indexOf(key) >= 0 || (nm && norm_(nm).indexOf(key) >= 0)) ? resultsCol_(d) : 0;
    });
  }
  const pu = rows.map(d => {
    for (const t of CONFIG.resultActions) { const h = (d.actions || []).find(x => x.action_type === t); if (h) return Number(h.value) || 0; }
    return 0;
  });
  if (pu.some(n => n > 0)) return pu;
  return rows.map(resultsCol_);
}

function countEvent_(acts, label, acct) {
  const val = x => Number(x.value) || 0;
  const cfg = acctCfg_(label);
  const ev = cfg && cfg.event ? String(cfg.event).trim() : '';
  if (ev) {
    const std = EVENT_TYPES[ev.toLowerCase()];
    if (std) {
      for (const t of std) { const h = acts.find(x => x.action_type === t); if (h) return val(h); }
      return 0;
    }
    // custom event / custom conversion (e.g. step06, TO_05): match by name
    const key = norm_(ev), cc = customConversions_(acct);
    let best = 0;
    acts.forEach(x => {
      const m = /^offsite_conversion\.custom\.(\d+)$/.exec(x.action_type);
      const nm = m ? cc[m[1]] : null;
      if ((nm && norm_(nm).indexOf(key) >= 0) || norm_(x.action_type).indexOf(key) >= 0) best = Math.max(best, val(x));
    });
    return best;
  }
  // no event set: step06 wins if the account has it, else purchases
  const s6 = acts.filter(a => /step_?06/i.test(a.action_type));
  if (s6.length) return Math.max.apply(null, s6.map(val));
  for (const t of CONFIG.resultActions) { const h = acts.find(a => a.action_type === t); if (h) return val(h); }
  return 0;
}

// Campaign-level insights (so each campaign's own "Results" column counts), all pages. Returns an array of rows.
// Retries without the results field if the API rejects it.
function insights_(acct, params) {
  const base = 'act_' + acct.id + '/insights?level=campaign&limit=500&fields=spend,actions';
  let r;
  try { r = graph_(base + ',results&' + params, acct.token); }
  catch (e) { r = graph_(base + '&' + params, acct.token); }
  const rows = (r.data || []).slice();
  while (r.paging && r.paging.next) {
    r = JSON.parse(UrlFetchApp.fetch(r.paging.next, { muteHttpExceptions: true }).getContentText());
    if (r.error) break;
    (r.data || []).forEach(x => rows.push(x));
  }
  return rows;
}

// Meta's own "Results" column value for a row (the campaign objective's result).
function resultsCol_(d) {
  try { return Number(d.results[0].values[0].value) || 0; } catch (e) { return 0; }
}

function monthToDate_(accts, label) {
  let spend = 0, results = 0;
  accts.forEach(acct => {
    try {
      const rows = insights_(acct, 'date_preset=this_month');
      const cnt = rowCounts_(rows, label, acct);
      rows.forEach((d, i) => { spend += Number(d.spend) || 0; results += cnt[i]; });
    } catch (e) { Logger.log(acct.name + ': ' + e.message); }
  });
  return { spend: spend, results: results };
}

function refreshMeta() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(CONFIG.tab);
  const values = sheet.getDataRange().getValues();
  const accounts = adAccounts_();
  let kind = null, cols = {};
  const log = [];

  values.forEach((row, i) => {
    const a = String(row[0] || '').trim();
    const b = String(row[1] || '').trim();
    if (row.every(c => String(c).trim() === '')) { kind = null; return; }

    // header row: label column empty or "Partner", text in column B
    const isHeader = (a === '' || /^partner$/i.test(a) || kind === null) && b !== '' && !/^[\s$#\d.,%-]/.test(b);
    if (isHeader) {
      const h = row.map(c => String(c).trim().toLowerCase());
      kind = /^target spend/.test(b.toLowerCase()) ? 'spend' : /^target cpa/.test(b.toLowerCase()) ? 'managed' : 'skip';
      cols = {
        actual: h.findIndex(x => /^(actual|acutal) mtd/.test(x)),
        cpa: h.findIndex(x => x === 'cpa'),
        remaining: h.findIndex(x => /^remaining spend/.test(x)),
        total: h.findIndex(x => /^total spend/.test(x)),
      };
      return;
    }
    if (!a || kind === null || kind === 'skip' || /:$/.test(a)) return;

    const accts = findAccounts_(a, accounts);
    if (!accts.length) { log.push(a + ': no matching ad account'); return; }
    const m = monthToDate_(accts, a);
    const cpa = m.results > 0 ? m.spend / m.results : '';
    const put = (col, val, fmt) => {
      if (col < 0) return;
      const cell = sheet.getRange(i + 1, col + 1);
      cell.setValue(val);
      if (val !== '') cell.setNumberFormat(fmt);
    };
    if (kind === 'spend') {
      put(cols.actual, m.spend, '$#,##0');
      put(cols.cpa, cpa, '$#,##0.00');
    } else {
      put(cols.cpa, cpa, '$#,##0.00');
      put(cols.total, m.spend, '$#,##0');
      put(cols.remaining, Math.max(0, CONFIG.managedGoal - m.spend), '$#,##0');
    }
    log.push(a + ' -> ' + accts.map(x => x.name).join(' + ') + ': spend ' + m.spend.toFixed(2) + ', results ' + m.results);
  });

  sheet.getRange('A1').setNote('Meta data refreshed ' + new Date());
  Logger.log(log.join('\n'));
}

// Writes each label's last 90 days of daily spend + conversions to the "Meta Daily" tab
// (accounts that share a label are added together). The dashboard reads spend and CPA from it.
function refreshSpendDaily() {
  const ss = SpreadsheetApp.getActive();
  const sheet = ss.getSheetByName(CONFIG.tab);
  const values = sheet.getDataRange().getValues();
  const accounts = adAccounts_();
  const tz = Session.getScriptTimeZone();
  const day = n => Utilities.formatDate(new Date(Date.now() - n * 86400000), tz, 'yyyy-MM-dd');
  const range = JSON.stringify({ since: day(90), until: day(1) });
  const out = [['Date', 'Label', 'Spend', 'Results']];
  let kind = null;

  values.forEach(row => {
    const a = String(row[0] || '').trim(), b = String(row[1] || '').trim();
    if (row.every(c => String(c).trim() === '')) { kind = null; return; }
    const isHeader = (a === '' || /^partner$/i.test(a) || kind === null) && b !== '' && !/^[\s$#\d.,%-]/.test(b);
    if (isHeader) { kind = /^target (spend|cpa|profit)/i.test(b) ? 'meta' : 'skip'; return; }
    if (!a || kind !== 'meta' || /:$/.test(a)) return;
    const byDate = {};
    findAccounts_(a, accounts).forEach(acct => {
      try {
        const r = insights_(acct, 'time_increment=1&time_range=' + encodeURIComponent(range));
        const cnt = rowCounts_(r, a, acct);
        r.forEach((d, i) => {
          const e = byDate[d.date_start] || (byDate[d.date_start] = { spend: 0, results: 0 });
          e.spend += Number(d.spend) || 0;
          e.results += cnt[i];
        });
      } catch (e) { Logger.log(a + ' / ' + acct.name + ': ' + e.message); }
    });
    Object.keys(byDate).sort().forEach(date => out.push([date, a, byDate[date].spend, byDate[date].results]));
  });

  const tab = ss.getSheetByName('Meta Daily') || ss.insertSheet('Meta Daily');
  tab.clear();
  tab.getRange(1, 1, out.length, 1).setNumberFormat('@');
  tab.getRange(1, 1, out.length, 4).setValues(out);
  Logger.log('Meta Daily: ' + (out.length - 1) + ' rows');
}

// Logs every sheet label with the ad account(s) it matches, then all ad accounts found.
function showMatches() {
  const values = SpreadsheetApp.getActive().getSheetByName(CONFIG.tab).getDataRange().getValues();
  const accounts = adAccounts_();
  let kind = null;
  values.forEach(row => {
    const a = String(row[0] || '').trim(), b = String(row[1] || '').trim();
    if (row.every(c => String(c).trim() === '')) { kind = null; return; }
    const isHeader = (a === '' || /^partner$/i.test(a) || kind === null) && b !== '' && !/^[\s$#\d.,%-]/.test(b);
    if (isHeader) { kind = /^target (spend|cpa|profit)/i.test(b) ? 'meta' : 'skip'; return; }
    if (!a || kind !== 'meta' || /:$/.test(a)) return;
    const m = findAccounts_(a, accounts);
    Logger.log(a + ' -> ' + (m.length ? m.map(x => x.name + ' (' + x.id + ')').join(' + ') : 'NO MATCH'));
  });
  Logger.log('tokens: ' + tokens_().length + '\n--- ad accounts (' + accounts.length + ') ---\n' + accounts.map(x => x.name + ' (' + x.id + ')').join('\n'));
}

// For each account in CONFIG.accounts: the last 7 days of conversion types Meta reports, the custom conversions,
// and what the script counts for the configured event. Use it to check the event names are right.
function debugConversions() {
  const accounts = adAccounts_();
  Object.keys(CONFIG.accounts).forEach(label => {
    const found = findAccounts_(label, accounts);
    if (!found.length) { Logger.log(label + ': ad account not found by any token'); return; }
    found.forEach(a => {
      try {
        const rows = insights_(a, 'date_preset=last_7d');
        const cnt = rowCounts_(rows, label, a);
        let spend = 0, counted = 0;
        rows.forEach((d, i) => { spend += Number(d.spend) || 0; counted += cnt[i]; });
        const tot = {};
        rows.forEach(d => (d.actions || []).forEach(x => { tot[x.action_type] = (tot[x.action_type] || 0) + (Number(x.value) || 0); }));
        const keep = Object.keys(tot).filter(k => /custom|purchase|lead|registration|step|to_|conversion\.|complete/i.test(k) && !/post_|page_|video|like|comment|link_click|landing/i.test(k));
        Logger.log(label + ' | ' + a.name + ' | ' + rows.length + ' campaigns | spend ' + spend.toFixed(2) + ' | counted "' + CONFIG.accounts[label].event + '" = ' + counted +
          '\n  CONVERSION ACTION TOTALS (all campaigns): ' + JSON.stringify(keep.map(k => k + '=' + tot[k])) +
          '\n  RESULTS COLUMN per campaign (spend, results, indicator): ' + JSON.stringify(rows.filter(d => Number(d.spend) > 0).map(d => [Math.round(d.spend), resultsCol_(d), (d.results && d.results[0] && d.results[0].indicator) || '', cnt[rows.indexOf(d)]])) +
          '\n  CUSTOM CONVERSIONS: ' + JSON.stringify(customConversions_(a)));
      } catch (e) { Logger.log(label + ' ERROR ' + e.message); }
    });
  });
}

function createDailyTrigger() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'refreshMeta')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('refreshMeta').timeBased().everyDays(1).atHour(5).create();
}

function createSpendTrigger() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'refreshSpendDaily')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('refreshSpendDaily').timeBased().everyDays(1).atHour(5).create();
}

function showAccountStatus() {
  adAccounts_().forEach(a => {
    try {
      const i = graph_('act_' + a.id + '?fields=account_status,disable_reason,amount_spent,currency', a.token);
      let sp7 = 'n/a';
      try { const r = graph_('act_' + a.id + '/insights?fields=spend&date_preset=last_7d', a.token); sp7 = (r.data && r.data[0]) ? r.data[0].spend : 0; } catch (e) { sp7 = 'ERR ' + e.message.slice(0, 60); }
      Logger.log(a.name + ' | status ' + i.account_status + ' | lifetime ' + i.amount_spent + ' | last7d ' + sp7);
    } catch (e) { Logger.log(a.name + ' | ERROR ' + e.message.slice(0, 80)); }
  });
}
