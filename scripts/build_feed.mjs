import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const CURATED_FILE = join(ROOT, 'cases', 'curated_landmarks.json');
const DISCOVERED_FILE = join(ROOT, 'data', 'discovered_candidates.json');
const AUDIT_FILE = join(ROOT, 'data', 'link_audit_report.json');
const DIST_DIR = join(ROOT, 'dist');

function escapeBib(val) {
  return String(val || '').replace(/[{}]/g, '').replace(/&/g, '\\&');
}

function buildBibtex(cases) {
  return cases
    .map((c) => {
      const key = String(c.id || 'case').replace(/[^a-zA-Z0-9_-]/g, '_');
      const year = String(c.decisionDate || '').slice(0, 4) || '2025';
      return [
        `@misc{${key},`,
        `  title = {${escapeBib(c.caseName)}},`,
        `  author = {{${escapeBib(c.court)}}},`,
        `  year = {${year}},`,
        `  note = {${escapeBib(c.citation || c.bluebookCitation || '')} -- ${escapeBib(c.holding)}},`,
        `  howpublished = {\\url{${c.sourceUrl}}}`,
        `}`
      ].join('\n');
    })
    .join('\n\n');
}

async function main() {
  await mkdir(DIST_DIR, { recursive: true });
  const curated = JSON.parse(await readFile(CURATED_FILE, 'utf8'));
  const curatedCases = Array.isArray(curated.cases) ? curated.cases : [];

  let candidates = [];
  if (existsSync(DISCOVERED_FILE)) {
    try {
      const disc = JSON.parse(await readFile(DISCOVERED_FILE, 'utf8'));
      candidates = Array.isArray(disc.candidates) ? disc.candidates : [];
    } catch {}
  }

  let auditByUrl = new Map();
  if (existsSync(AUDIT_FILE)) {
    try {
      const audit = JSON.parse(await readFile(AUDIT_FILE, 'utf8'));
      for (const row of audit.results || []) {
        auditByUrl.set(row.url, row);
      }
    } catch {}
  }

const PROMOTABLE_COURT_HOSTS = new Map([
  ['hudoc.echr.coe.int', { jurisdiction: 'Council of Europe', region: 'Europe & UK', lat: 48.5971, lon: 7.7720, courtTier: 'International / Supranational', globalSouth: false }],
  ['judiciary.uk', { jurisdiction: 'United Kingdom', region: 'Europe & UK', lat: 51.5136, lon: -0.1136, courtTier: 'High Court / Appellate', globalSouth: false }],
  ['eur-lex.europa.eu', { jurisdiction: 'European Union', region: 'Europe & UK', lat: 49.6213, lon: 6.1424, courtTier: 'International / Supranational', globalSouth: false }],
  ['courtlistener.com', { jurisdiction: 'United States', region: 'North America', lat: 38.8906, lon: -77.0044, courtTier: 'High Court / Appellate', globalSouth: false }],
  ['globalfreedomofexpression.columbia.edu', { jurisdiction: 'International', region: 'International / Multilateral', lat: 40.8075, lon: -73.9626, courtTier: 'Apex / Constitutional', globalSouth: true }]
]);

function matchPromotableHost(urlStr = '') {
  try {
    const host = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
    for (const [k, meta] of PROMOTABLE_COURT_HOSTS.entries()) {
      if (host === k || host.endsWith(`.${k}`)) return meta;
    }
  } catch {}
  return null;
}

  const enrichedCurated = curatedCases.map((c) => {
    const audit = auditByUrl.get(c.sourceUrl);
    return {
      ...c,
      verificationStatus: audit ? audit.classification : 'verified_curated',
      lastVerifiedAt: new Date().toISOString().slice(0, 10)
    };
  });

  const existingUrls = new Set(enrichedCurated.map((c) => c.sourceUrl).filter(Boolean));
  const existingTitles = new Set(enrichedCurated.map((c) => String(c.caseName || '').toLowerCase().slice(0, 42)));
  const promoted = [];

  for (const cand of candidates) {
    if (!cand?.url || existingUrls.has(cand.url)) continue;
    const tKey = String(cand.title || '').toLowerCase().slice(0, 42);
    if (tKey && existingTitles.has(tKey)) continue;
    const audit = auditByUrl.get(cand.url);
    if (!audit || !audit.ok) continue;
    const meta = matchPromotableHost(cand.url);
    if (!meta) continue;
    existingUrls.add(cand.url);
    if (tKey) existingTitles.add(tKey);
    promoted.push({
      id: `auto-${cand.id || promoted.length}`,
      caseName: cand.title,
      court: cand.source || meta.jurisdiction,
      courtTier: meta.courtTier,
      authorityScore: 86,
      jurisdiction: meta.jurisdiction,
      region: cand.region || meta.region,
      globalSouth: Boolean(meta.globalSouth),
      lat: meta.lat,
      lon: meta.lon,
      decisionDate: String(cand.publishedAt || new Date().toISOString()).slice(0, 10),
      domain: cand.domainHint || 'Constitutional & Public AI',
      status: 'Verified Discovery',
      citation: cand.id || 'Live Docket Discovery',
      bluebookCitation: `${cand.title} (${cand.source || meta.jurisdiction}, ${String(cand.publishedAt || '').slice(0, 10)}).`,
      holding: cand.summary || cand.title,
      practitionerTakeaway: `Auto-discovered via ${cand.source || 'verified judicial monitor'} and HTTP-verified by SovDash Case Law Engine.`,
      legalPrinciples: cand.matchedKeywords || ['Artificial Intelligence'],
      statutesConstrued: [],
      sourceUrl: cand.url,
      secondaryUrl: null,
      primaryDocLabel: cand.source || 'Verified Judicial Source',
      sourceLabel: cand.source || 'Verified Judicial Source',
      autoDiscovered: true,
      verificationStatus: audit.classification,
      lastVerifiedAt: new Date().toISOString().slice(0, 10)
    });
    if (promoted.length >= 25) break;
  }

  const enrichedCases = [...enrichedCurated, ...promoted];

  const payload = {
    version: '2.0.0',
    engineRepo: 'https://github.com/a-vip/sovdash-caselaw-engine',
    generatedAt: new Date().toISOString(),
    count: enrichedCases.length,
    apexCount: enrichedCases.filter((c) => c.courtTier === 'Apex / Constitutional').length,
    globalSouthCount: enrichedCases.filter((c) => Boolean(c.globalSouth)).length,
    discoveredCandidateCount: candidates.length,
    cases: enrichedCases,
    discoveredCandidates: candidates.slice(0, 30)
  };

  const geojson = {
    type: 'FeatureCollection',
    metadata: {
      source: 'SovDash Global AI Case Law Engine',
      engineRepo: payload.engineRepo,
      generatedAt: payload.generatedAt,
      count: enrichedCases.length
    },
    features: enrichedCases.map((c) => ({
      type: 'Feature',
      id: c.id,
      geometry: {
        type: 'Point',
        coordinates: [Number(c.lon), Number(c.lat)]
      },
      properties: {
        id: c.id,
        caseName: c.caseName,
        court: c.court,
        courtTier: c.courtTier,
        authorityScore: c.authorityScore,
        jurisdiction: c.jurisdiction,
        region: c.region,
        globalSouth: Boolean(c.globalSouth),
        domain: c.domain,
        status: c.status,
        decisionDate: c.decisionDate,
        citation: c.citation,
        bluebookCitation: c.bluebookCitation,
        holding: c.holding,
        practitionerTakeaway: c.practitionerTakeaway,
        legalPrinciples: c.legalPrinciples || [],
        statutesConstrued: c.statutesConstrued || [],
        sourceUrl: c.sourceUrl,
        secondaryUrl: c.secondaryUrl || null,
        primaryDocLabel: c.primaryDocLabel || c.sourceLabel,
        sourceLabel: c.sourceLabel
      }
    }))
  };

  await writeFile(join(DIST_DIR, 'ai-cases.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');
  await writeFile(join(DIST_DIR, 'ai-cases.geojson'), JSON.stringify(geojson, null, 2) + '\n', 'utf8');
  await writeFile(join(DIST_DIR, 'ai-cases.bib'), buildBibtex(enrichedCases) + '\n', 'utf8');

  console.log(
    `[build] Generated dist/ai-cases.json (${enrichedCases.length} cases, ${payload.apexCount} apex, ${payload.globalSouthCount} Global South), GeoJSON, and BibTeX`
  );
}

main().catch((err) => {
  console.error('[build] Fatal:', err);
  process.exit(1);
});
