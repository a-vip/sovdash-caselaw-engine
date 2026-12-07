# SovDash Global AI Case Law Engine

Automated judicial discovery, primary-source HTTP verification, and open static feed generator for landmark global Artificial Intelligence & algorithmic governance legal precedents ([app.sovdash.com](https://app.sovdash.com)).

## Architecture

1. **`cases/curated_landmarks.json`** — Expert-verified corpus of 58+ high-precedent AI legal rulings spanning Supreme/Constitutional Courts, Grand Chambers (CJEU, ECtHR), Global South High Courts, and bellwether trial/appellate litigation across copyright, algorithmic fairness, biometrics/surveillance, autonomous liability, data protection, and constitutional digital rights.
2. **`scripts/discover_cases.mjs`** — Daily crawler querying zero-auth official judicial & regulatory feeds (ECHR HUDOC JSON query, UK Judiciary RSS, EUR-Lex Official Journal RSS, EFF Updates RSS, Tech Policy Press RSS, plus optional authenticated CourtListener v4 API when `COURTLISTENER_API_TOKEN` is configured). Writes normalized candidate records to `data/discovered_candidates.json`.
3. **`scripts/verify_sources.mjs`** — Auditing script checking every primary and secondary court link across both curated landmarks and discovered candidates. Flags any true dead links (`404`/`410`/DNS errors) while recognizing WAF/bot-gated court portals (`403`/`405`) vs open `200`/`202` documents, producing `data/link_audit_report.json`.
4. **`scripts/build_feed.mjs`** — Compiles verified landmarks + candidate index into:
   - `dist/ai-cases.json` (consumed directly by `app.sovdash.com`)
   - `dist/ai-cases.geojson` (RFC 7946 FeatureCollection)
   - `dist/ai-cases.bib` (BibTeX legal/academic export)

## Usage

```bash
npm run sync
```

Automated updates run daily via `.github/workflows/daily-caselaw-sync.yml`.
