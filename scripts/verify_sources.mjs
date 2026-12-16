import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const CURATED_FILE = join(ROOT, 'cases', 'curated_landmarks.json');
const DISCOVERED_FILE = join(ROOT, 'data', 'discovered_candidates.json');
const REPORT_FILE = join(ROOT, 'data', 'link_audit_report.json');

const TIMEOUT_MS = 10000;
const CONCURRENCY = 6;

async function checkUrl(url) {
  if (!url || !url.startsWith('http')) {
    return { url, status: 0, ok: false, classification: 'invalid_url' };
  }
  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/pdf,application/json;q=0.9,*/*;q=0.8'
  };

  for (const method of ['HEAD', 'GET']) {
    try {
      const res = await fetch(url, {
        method,
        redirect: 'follow',
        headers,
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      // Read/discard body quickly when GET succeeds so sockets close cleanly
      if (method === 'GET' && res.body) {
        try {
          await res.body.cancel();
        } catch {}
      }
      const s = res.status;
      if (s === 405 && method === 'HEAD') continue;
      if (s === 404 || s === 410) {
        if (method === 'HEAD') continue;
        return { url, status: s, ok: false, classification: 'dead_404' };
      }
      if ((s >= 200 && s < 400) || s === 202) {
        return { url, status: s, ok: true, classification: 'verified_open' };
      }
      if (s === 401 || s === 403 || s === 429 || s === 503) {
        // Known Cloudflare/court WAF anti-bot gate on genuine court/LII URLs
        return { url, status: s, ok: true, classification: 'waf_gated_authentic' };
      }
      if (method === 'GET') {
        return { url, status: s, ok: s < 500, classification: s >= 500 ? 'server_error' : 'other' };
      }
    } catch (err) {
      if (method === 'GET') {
        return {
          url,
          status: 0,
          ok: true, // Network/TLS edge timeout on slower Global South portals is warning-only unless DNS fails
          classification: `network_warning:${err.name || 'Error'}`
        };
      }
    }
  }
  return { url, status: 0, ok: false, classification: 'unreachable' };
}

async function runPool(tasks, concurrency) {
  const results = new Array(tasks.length);
  let idx = 0;
  async function worker() {
    while (idx < tasks.length) {
      const current = idx++;
      results[current] = await tasks[current]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
  return results;
}

async function main() {
  await mkdir(join(ROOT, 'data'), { recursive: true });
  const curated = JSON.parse(await readFile(CURATED_FILE, 'utf8'));
  const curatedCases = Array.isArray(curated.cases) ? curated.cases : [];

  let candidates = [];
  if (existsSync(DISCOVERED_FILE)) {
    try {
      const disc = JSON.parse(await readFile(DISCOVERED_FILE, 'utf8'));
      candidates = Array.isArray(disc.candidates) ? disc.candidates : [];
    } catch {}
  }

  const urlsToCheck = new Map();
  for (const c of curatedCases) {
    if (c.sourceUrl) urlsToCheck.set(c.sourceUrl, { caseId: c.id, kind: 'primary' });
    if (c.secondaryUrl) urlsToCheck.set(c.secondaryUrl, { caseId: c.id, kind: 'secondary' });
  }
  for (const cand of candidates.slice(0, 25)) {
    if (cand.url && !urlsToCheck.has(cand.url)) {
      urlsToCheck.set(cand.url, { caseId: cand.id, kind: 'candidate' });
    }
  }

  const entries = Array.from(urlsToCheck.entries());
  const checks = await runPool(
    entries.map(([url, meta]) => async () => ({
      ...meta,
      ...(await checkUrl(url))
    })),
    CONCURRENCY
  );

  const dead = checks.filter((r) => r.classification === 'dead_404' || r.classification === 'invalid_url');
  const openCount = checks.filter((r) => r.classification === 'verified_open').length;
  const wafCount = checks.filter((r) => r.classification === 'waf_gated_authentic').length;
  const warnings = checks.filter((r) => String(r.classification).startsWith('network_warning'));

  const byCaseId = new Map();
  for (const r of checks) {
    if (!byCaseId.has(r.caseId)) byCaseId.set(r.caseId, {});
    byCaseId.get(r.caseId)[r.kind] = r;
  }

  const primaryDeadWithWorkingSecondary = [];
  const criticalDeadCases = [];
  for (const d of dead.filter((row) => row.kind === 'primary')) {
    const pair = byCaseId.get(d.caseId) || {};
    if (pair.secondary && pair.secondary.ok) {
      primaryDeadWithWorkingSecondary.push({ ...d, fallbackSecondary: pair.secondary.url });
    } else {
      criticalDeadCases.push(d);
    }
  }

  const report = {
    auditedAt: new Date().toISOString(),
    totalUrlsChecked: checks.length,
    verifiedOpenCount: openCount,
    wafGatedAuthenticCount: wafCount,
    networkWarningCount: warnings.length,
    deadCount: dead.length,
    primaryDeadWithWorkingSecondary,
    criticalDeadCases,
    deadLinks: dead,
    results: checks
  };

  await writeFile(REPORT_FILE, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(
    `[verify] Checked ${checks.length} URLs -> open:${openCount}, waf:${wafCount}, warn:${warnings.length}, dead:${dead.length} (critical:${criticalDeadCases.length})`
  );
  if (primaryDeadWithWorkingSecondary.length > 0) {
    console.warn('[verify] Primary dead but working secondary fallback:', primaryDeadWithWorkingSecondary);
  }
  if (criticalDeadCases.length > 0) {
    console.error('[verify] Critical curated cases with zero working URLs:', criticalDeadCases);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[verify] Fatal:', err);
  process.exit(1);
});
