/**
 * Triggers the data refresh from the dashboard (Ctrl+Shift+R).
 *
 *   POST /api/refresh {passcode}  -> dispatches refresh-pacing.yml (status refresh follows it)
 *   GET  /api/refresh             -> { pacing, status } latest run info, so the page knows when it is done
 *
 * Server-only secrets (Vercel env vars): TOGGLE_PASSCODE, GITHUB_DISPATCH_TOKEN
 * (a fine-grained token limited to this repo with "Actions: read and write").
 */
const crypto = require("crypto");

const REPO = "TheREASONAgency/performance-profitandloss";
const GH = "https://api.github.com/repos/" + REPO + "/actions/workflows/";

function sameSecret(a, c) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(c || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function gh(path, init) {
  return fetch(GH + path, Object.assign({
    headers: {
      Authorization: "Bearer " + process.env.GITHUB_DISPATCH_TOKEN,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "dashboard-refresh"
    }
  }, init));
}

async function latest(file) {
  const r = await gh(file + "/runs?per_page=1");
  if (!r.ok) return null;
  const j = await r.json();
  const run = (j.workflow_runs || [])[0];
  return run ? { status: run.status, conclusion: run.conclusion, createdAt: run.created_at } : null;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!process.env.GITHUB_DISPATCH_TOKEN) return res.status(503).json({ error: "Refresh is not set up (GITHUB_DISPATCH_TOKEN missing)." });

    if (req.method === "GET") {
      const [pacing, status] = await Promise.all([latest("refresh-pacing.yml"), latest("refresh-status.yml")]);
      return res.status(200).json({ pacing, status });
    }

    if (req.method === "POST") {
      const expected = process.env.TOGGLE_PASSCODE;
      if (!expected) return res.status(503).json({ error: "TOGGLE_PASSCODE missing." });
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
      if (!sameSecret(body.passcode, expected)) return res.status(401).json({ error: "Wrong passcode." });

      const r = await gh("refresh-pacing.yml/dispatches", {
        method: "POST",
        body: JSON.stringify({ ref: "main" })
      });
      if (!r.ok) return res.status(502).json({ error: "GitHub refused the refresh (HTTP " + r.status + ")." });
      return res.status(200).json({ ok: true, startedAt: new Date().toISOString() });
    }

    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed." });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
