import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const FEED_FILE = join(ROOT, 'dist', 'ai-cases.json');
const OUT_FILE = join(ROOT, 'dist', 'lex-machina-pack.json');

const REGION_TO_CC = {
  'united states': ['us'],
  'united kingdom': ['gb'],
  'european union': ['eu'],
  canada: ['ca'],
  india: ['in'],
  brazil: ['br'],
  colombia: ['co'],
  chile: ['cl'],
  mexico: ['mx'],
  argentina: ['ar'],
  kenya: ['ke'],
  'south africa': ['za'],
  singapore: ['sg'],
  china: ['cn'],
  'south korea': ['kr'],
  japan: ['jp'],
  australia: ['au'],
  france: ['fr'],
  germany: ['de'],
  italy: ['it'],
  netherlands: ['nl'],
  ireland: ['ie'],
  norway: ['no'],
  poland: ['pl'],
  nigeria: ['ng'],
  ecowas: ['ng', 'af']
};

function inferCountryCodes(c) {
  const hay = `${c.jurisdiction || ''} ${c.court || ''} ${c.region || ''}`.toLowerCase();
  const codes = new Set(['caselaw']);
  for (const [k, vals] of Object.entries(REGION_TO_CC)) {
    if (hay.includes(k)) vals.forEach((v) => codes.add(v));
  }
  if (hay.includes('eu') || hay.includes('cjeu') || hay.includes('ecthr')) codes.add('eu');
  return Array.from(codes);
}

function inferLexDomain(domain = '') {
  const low = String(domain).toLowerCase();
  if (low.includes('privacy') || low.includes('data protection') || low.includes('biometric')) return 'privacy';
  if (low.includes('cyber') || low.includes('cfaa') || low.includes('surveillance')) return 'cyber';
  if (low.includes('ihl') || low.includes('weapons') || low.includes('martens')) return 'ihl';
  return 'ai';
}

function mapStatus(status = '') {
  const s = String(status).toLowerCase();
  if (s.includes('pending') || s.includes('bellwether')) return 'active_litigation';
  if (s.includes('constitutional')) return 'constitutional_ruling';
  if (s.includes('settlement') || s.includes('regulatory')) return 'regulatory_enforcement';
  return 'binding_precedent';
}

async function main() {
  await mkdir(join(ROOT, 'dist'), { recursive: true });
  const raw = JSON.parse(await readFile(FEED_FILE, 'utf8'));
  const cases = Array.isArray(raw.cases) ? raw.cases : [];

  const eligible = cases.filter((c) => Number(c.authorityScore || 0) >= 85 && c.sourceUrl);
  const catalogEntries = [];
  const dossierArticles = {};

  for (const c of eligible) {
    const slug = String(c.id).replace(/[^a-z0-9-]/gi, '-').toLowerCase();
    const id = slug.startsWith('caselaw-') ? slug : `caselaw-${slug}`;
    const ccList = inferCountryCodes(c);
    const primaryCc = ccList.find((x) => x !== 'caselaw') || 'global';
    const path = `caselaw/${primaryCc}/${slug}`;
    const stage = 'judgment_final';
    const docUrl = c.sourceUrl || c.url;

    const principles = Array.isArray(c.legalPrinciples) ? c.legalPrinciples : [];
    const statutes = Array.isArray(c.statutesConstrued) ? c.statutesConstrued : [];

    const entry = {
      id,
      path,
      jurisdiction: 'caselaw',
      domain: inferLexDomain(c.domain),
      title: `${c.caseName} — ${c.court}`,
      short_title: c.caseName.length > 56 ? `${c.caseName.slice(0, 53)}...` : c.caseName,
      type: 'judicial_precedent',
      status: mapStatus(c.status),
      in_force_date: c.decisionDate || '2024-01-01',
      authority_score: Number(c.authorityScore || 90),
      court_tier: c.courtTier || 'High Court / Appellate',
      global_south: Boolean(c.globalSouth),
      citation: c.citation || '',
      bluebook_citation: c.bluebookCitation || '',
      cross_references: statutes.slice(0, 3).map((st) => ({
        target: /gdpr/i.test(st) ? 'eu/gdpr' : /ai\s*act/i.test(st) ? 'eu/ai-act' : 'intl/un-human-rights',
        relationship: 'interprets_or_applies',
        provisions: [st],
        note: c.holding
      })),
      versions: [
        {
          stage,
          stage_label: `${c.court} (${c.citation || c.decisionDate})`,
          date: c.decisionDate || '2024-01-01',
          document_symbol: c.citation || c.id,
          author_name: c.court || 'Judiciary',
          author_email: 'caselaw@sovdash.com',
          source_type: 'global_dossier',
          source_url: docUrl,
          summary: `${c.holding} ${c.practitionerTakeaway || ''}`.trim(),
          commit_subject: `[${c.decisionDate || '2024'}] Sync verified AI precedent: ${c.caseName}`
        }
      ],
      country_codes: ccList
    };

    catalogEntries.push(entry);

    dossierArticles[`${id}::${stage}`] = [
      {
        number: '1',
        title: `Holding & Judicial Authority (${c.court})`,
        text: [
          `Case: ${c.caseName}`,
          `Court: ${c.court} (${c.courtTier || 'Precedent Court'} | Authority Score: ${c.authorityScore || 90}/100${c.globalSouth ? ' | Global South Precedent' : ''})`,
          `Jurisdiction: ${c.jurisdiction} (${c.region}) | Decision Date: ${c.decisionDate}`,
          `Citation: ${c.bluebookCitation || c.citation}`,
          '',
          `Core Holding: ${c.holding}`
        ].join('\n')
      },
      {
        number: '2',
        title: 'Practitioner Takeaway, Doctrines & Statutes Construed',
        text: [
          `Practitioner Takeaway: ${c.practitionerTakeaway || c.holding}`,
          `Legal Principles: ${principles.join('; ') || c.domain}`,
          `Statutes / Provisions Construed: ${statutes.join('; ') || 'Constitutional & Statutory AI Governance'}`,
          `Primary Verified Source (${c.primaryDocLabel || c.sourceLabel}): ${docUrl}`,
          c.secondaryUrl ? `Secondary Portal: ${c.secondaryUrl}` : null
        ]
          .filter(Boolean)
          .join('\n')
      }
    ];
  }

  const pack = {
    version: '2.0.0',
    generatedAt: new Date().toISOString(),
    sourceRepo: 'https://github.com/a-vip/sovdash-caselaw-engine',
    count: catalogEntries.length,
    catalogEntries,
    dossierArticles
  };

  await writeFile(OUT_FILE, JSON.stringify(pack, null, 2) + '\n', 'utf8');
  console.log(`[export-lex-machina] Wrote ${catalogEntries.length} verified landmarks to dist/lex-machina-pack.json`);
}

main().catch((err) => {
  console.error('[export-lex-machina] Fatal:', err);
  process.exit(1);
});
