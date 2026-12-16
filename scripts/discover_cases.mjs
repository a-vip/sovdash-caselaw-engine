import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DATA_DIR = join(ROOT, 'data');
const OUT_FILE = join(DATA_DIR, 'discovered_candidates.json');

const KEYWORDS = [
  'artificial intelligence',
  'generative ai',
  'large language model',
  'facial recognition',
  'biometric',
  'automated decision',
  'algorithmic',
  'deepfake',
  'copyright training',
  'machine learning',
  'automated processing',
  'scraping'
];

const DEFAULT_TIMEOUT_MS = 12000;

function matchesAiKeywords(text) {
  const lower = String(text || '').toLowerCase();
  return KEYWORDS.filter((kw) => lower.includes(kw));
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssItems(xml, sourceName, region, domainHint) {
  const items = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  for (const block of itemMatches) {
    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const linkHrefMatch = block.match(/<link[^>]+href=["']([^"']+)["']/i);
    const linkTextMatch = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
    const descMatch = block.match(/<(?:description|summary|content)[^>]*>([\s\S]*?)<\/(?:description|summary|content)>/i);
    const dateMatch = block.match(/<(?:pubDate|published|updated|dc:date)[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated|dc:date)>/i);

    const title = stripHtml(titleMatch ? titleMatch[1] : '');
    const summary = stripHtml(descMatch ? descMatch[1] : '').slice(0, 320);
    const link = stripHtml(linkHrefMatch ? linkHrefMatch[1] : (linkTextMatch ? linkTextMatch[1] : ''));
    const publishedAt = stripHtml(dateMatch ? dateMatch[1] : '');

    if (!title || !link || !link.startsWith('http')) continue;
    const matched = matchesAiKeywords(`${title} ${summary}`);
    if (matched.length === 0) continue;

    items.push({
      id: `disc-${Buffer.from(link).toString('base64url').slice(0, 14)}`,
      title,
      source: sourceName,
      region,
      domainHint,
      url: link,
      publishedAt: publishedAt || new Date().toISOString().slice(0, 10),
      matchedKeywords: matched,
      summary,
      discoveredAt: new Date().toISOString()
    });
  }
  return items;
}

async function fetchText(url, headers = {}) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'SovDash-CaseLaw-Engine/1.0 (+https://app.sovdash.com)',
      ...headers
    },
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.text();
}

async function fetchHudocCases() {
  const url =
    'https://hudoc.echr.coe.int/app/query/results?query=contentsitename:ECHR%20AND%20(%22artificial%20intelligence%22%20OR%20%22facial%20recognition%22%20OR%20%22biometric%22)&select=itemid,docname,appno,kpdate,respondent&sort=kpdate%20Descending&start=0&length=12';
  const raw = await fetchText(url, { Accept: 'application/json' });
  const json = JSON.parse(raw);
  const rows = Array.isArray(json.results) ? json.results : [];
  return rows
    .map((r) => {
      const cols = r.columns || r;
      const itemid = cols.itemid;
      const docname = cols.docname || 'ECHR Ruling';
      if (!itemid) return null;
      return {
        id: `echr-${itemid}`,
        title: `${docname} (${cols.appno || 'ECHR'})`,
        source: 'European Court of Human Rights (HUDOC)',
        region: 'Europe & UK',
        domainHint: 'Surveillance & Biometrics',
        url: `https://hudoc.echr.coe.int/eng?i=${encodeURIComponent(itemid)}`,
        publishedAt: String(cols.kpdate || '').slice(0, 10) || new Date().toISOString().slice(0, 10),
        matchedKeywords: ['biometric', 'facial recognition'],
        summary: `ECHR judgment involving respondent state ${cols.respondent || 'Council of Europe member'}.`,
        discoveredAt: new Date().toISOString()
      };
    })
    .filter(Boolean);
}

async function fetchCourtListenerIfAuthed() {
  const token = process.env.COURTLISTENER_API_TOKEN;
  if (!token) return [];
  const url =
    'https://www.courtlistener.com/api/rest/v4/search/?q=%22artificial+intelligence%22+OR+%22large+language+model%22&type=o&order_by=dateFiled+desc&page_size=10';
  const raw = await fetchText(url, {
    Authorization: `Token ${token}`,
    Accept: 'application/json'
  });
  const json = JSON.parse(raw);
  const results = Array.isArray(json.results) ? json.results : [];
  return results
    .map((r) => {
      const link = r.absolute_url ? `https://www.courtlistener.com${r.absolute_url}` : '';
      if (!link) return null;
      return {
        id: `cl-${r.cluster_id || r.id || Buffer.from(link).toString('base64url').slice(0, 10)}`,
        title: r.caseName || r.caseNameFull || 'US Federal/State Opinion',
        source: `CourtListener (${r.court || 'US Court'})`,
        region: 'North America',
        domainHint: 'AI Copyright & Training Data',
        url: link,
        publishedAt: String(r.dateFiled || '').slice(0, 10) || new Date().toISOString().slice(0, 10),
        matchedKeywords: ['artificial intelligence'],
        summary: stripHtml(r.snippet || '').slice(0, 280),
        discoveredAt: new Date().toISOString()
      };
    })
    .filter(Boolean);
}

async function main() {
  await mkdir(DATA_DIR, { recursive: true });
  let existing = [];
  if (existsSync(OUT_FILE)) {
    try {
      const parsed = JSON.parse(await readFile(OUT_FILE, 'utf8'));
      existing = Array.isArray(parsed.candidates) ? parsed.candidates : [];
    } catch {
      existing = [];
    }
  }

  const feeds = [
    {
      name: 'HUDOC ECHR',
      fn: fetchHudocCases
    },
    {
      name: 'UK Judiciary Judgments',
      fn: async () =>
        parseRssItems(
          await fetchText('https://www.judiciary.uk/judgments/feed/'),
          'Courts and Tribunals Judiciary (UK)',
          'Europe & UK',
          'Constitutional & Public AI'
        )
    },
    {
      name: 'EUR-Lex Official Journal',
      fn: async () =>
        parseRssItems(
          await fetchText('https://eur-lex.europa.eu/EN/display-feed.rss?rssId=162'),
          'EUR-Lex European Union',
          'Europe & UK',
          'Algorithmic Fairness & Rights'
        )
    },
    {
      name: 'EFF Legal Updates',
      fn: async () =>
        parseRssItems(
          await fetchText('https://www.eff.org/rss/updates.xml'),
          'Electronic Frontier Foundation Docket Monitor',
          'North America',
          'Surveillance & Biometrics'
        )
    },
    {
      name: 'Tech Policy Press',
      fn: async () =>
        parseRssItems(
          await fetchText('https://www.techpolicy.press/feed/'),
          'Tech Policy Press Legal Tracker',
          'International / Multilateral',
          'Constitutional & Public AI'
        )
    },
    {
      name: 'Columbia Global Freedom of Expression',
      fn: async () =>
        parseRssItems(
          await fetchText('https://globalfreedomofexpression.columbia.edu/feed/'),
          'Columbia Global Freedom of Expression Case Law',
          'International / Multilateral',
          'Constitutional & Public AI'
        )
    },
    {
      name: 'CourtListener Authenticated API',
      fn: fetchCourtListenerIfAuthed
    }
  ];

  const feedStatus = [];
  const collected = [...existing];
  const byUrl = new Map();
  for (const item of collected) {
    if (item && item.url) byUrl.set(item.url, item);
  }

  for (const feed of feeds) {
    try {
      const found = await feed.fn();
      for (const item of found) {
        if (!byUrl.has(item.url)) {
          byUrl.set(item.url, item);
        }
      }
      feedStatus.push({ source: feed.name, ok: true, foundCount: found.length });
      console.log(`[discover] ${feed.name}: ${found.length} relevant item(s)`);
    } catch (err) {
      feedStatus.push({ source: feed.name, ok: false, error: err.message });
      console.warn(`[discover] ${feed.name} skipped: ${err.message}`);
    }
  }

  const deduped = Array.from(byUrl.values())
    .sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')))
    .slice(0, 80);

  const payload = {
    generatedAt: new Date().toISOString(),
    feedStatus,
    count: deduped.length,
    candidates: deduped
  };

  await writeFile(OUT_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`[discover] Wrote ${deduped.length} candidates to data/discovered_candidates.json`);
}

main().catch((err) => {
  console.error('[discover] Fatal:', err);
  process.exit(1);
});
