# Growth Learnings — Open Answer Markdown

Durable marketing, conversion, and distribution ledger for [Open Answer Markdown](https://phil8-li.github.io/open-answer-markdown/) (`@phil8-li/open-answer-markdown`, MIT License, TypeScript + Swift).

> **Zero-Product-Analytics Firewall:** All instrumentation in this document applies **strictly to the static marketing landing pages** (`site/index.html` and `site/compare/index.html`) via `site/track.js`. Zero tracking code may ever enter `src/`, `dist/`, `Sources/`, `Tests/`, `schema/`, or `package.json#files` (`["dist", "!dist/answer-engine.d.ts", "!dist/answer-shape.d.ts", "schema"]`).

---

## 1. Funnel Math & Source of Truth

| Funnel Stage | Metric / Formula | Exact Events / Signals | Source of Truth |
| --- | --- | --- | --- |
| **Traffic by channel** | Visits segmented by first-touch channel & campaign | `source:<val>`, `campaign:<val>`, normalized page path `?utm_source=&utm_medium=&utm_campaign=&utm_content=` | GoatCounter |
| **Intent rate** | `engaged:30s / visits`, `scroll:50 / visits`, `demo:interaction / visits` | `engaged:30s` (cumulative visible time), `scroll:50`, `scroll:90`, `demo:interaction` (first use of a control in `#demo`, or of `#hero-run`), plus `click:compare` and `click:docs` (`setup.md`, `llms.txt`, `llms-full.txt`, `index.md`) | GoatCounter |
| **Activation rate** | `(copy:clone-commands + copy:install-commands + download:tarball + download:zip + download:dmg) / visits` | Primary activation: source clone & test command copies (`copy:clone-commands` in `#start`), future package install copies (`copy:install-commands`), and direct downloads. Secondary signals: `copy:snippet`, `click:github-repo`, `click:docs`. | GoatCounter |
| **Downstream proof** | Repo visits, unique cloners, top referrers, stars, forks, SwiftPM / git fetches | `github.com/phil8-li/open-answer-markdown` Traffic & Insights + `click:github-repo` / `click:releases` | GitHub Insights |
| **Search & AI visibility** | Impressions, clicks, CTR, query rankings, AI-assistant citations | `sitemap.xml`, `llms.txt`, `llms-full.txt`, `setup.md`, `compare/` | Google Search Console (once connected) |

---

## 2. Standardized UTM Link Matrix

Base URL: `https://phil8-li.github.io/open-answer-markdown/`
Campaign naming pattern: `oam-launch-v1` (bump suffix per release or campaign). Replace `<post-id>` / `<hook-variant>` with a short lowercase slug (`<= 32` chars).

| Channel (`utm_source`) | `utm_medium` | `utm_campaign` | `utm_content` example | Ready-to-Use URL |
| --- | --- | --- | --- | --- |
| `x` | `social` | `oam-launch-v1` | `streaming-patch-demo` | `https://phil8-li.github.io/open-answer-markdown/?utm_source=x&utm_medium=social&utm_campaign=oam-launch-v1&utm_content=streaming-patch-demo` |
| `linkedin` | `social` | `oam-launch-v1` | `ts-swift-shared-fixtures` | `https://phil8-li.github.io/open-answer-markdown/?utm_source=linkedin&utm_medium=social&utm_campaign=oam-launch-v1&utm_content=ts-swift-shared-fixtures` |
| `hn` | `community` | `oam-launch-v1` | `show-hn-thread` | `https://phil8-li.github.io/open-answer-markdown/?utm_source=hn&utm_medium=community&utm_campaign=oam-launch-v1&utm_content=show-hn-thread` |
| `reddit` | `community` | `oam-launch-v1` | `typescript-swift-post` | `https://phil8-li.github.io/open-answer-markdown/?utm_source=reddit&utm_medium=community&utm_campaign=oam-launch-v1&utm_content=typescript-swift-post` |
| `ruanyifeng` | `newsletter` | `oam-launch-v1` | `weekly-issue` | `https://phil8-li.github.io/open-answer-markdown/?utm_source=ruanyifeng&utm_medium=newsletter&utm_campaign=oam-launch-v1&utm_content=weekly-issue` |
| `github_readme` | `referral` | `oam-launch-v1` | `readme-playground-link` | `https://phil8-li.github.io/open-answer-markdown/?utm_source=github_readme&utm_medium=referral&utm_campaign=oam-launch-v1&utm_content=readme-playground-link` |
| `directory` | `referral` | `oam-launch-v1` | `swift-package-index` | `https://phil8-li.github.io/open-answer-markdown/?utm_source=directory&utm_medium=referral&utm_campaign=oam-launch-v1&utm_content=swift-package-index` |

Comparison deep link template: append the same query string to `https://phil8-li.github.io/open-answer-markdown/compare/`.

---

## 3. Hard Judgment Rules

1. **Boldness bar (`>= 20%` relative activation lift):** Only ship conversion experiments expected to move primary activation by at least `+20%` relative. Skip cosmetic micro-tweaks.
2. **One hypothesis per PR:** Isolate one change per PR so metric impact stays cleanly attributable.
3. **Honest sample-size gate:** Wait **at least 7 full days** AND **at least 100 visits** (or **>= 30 primary conversion events**) before declaring `KEEP` or `REVERT`. Below that threshold, label `EARLY SIGNAL` and focus on objective UX/friction fixes or distribution before concluding.
4. **Zero fabricated numbers:** Never invent metrics, extrapolate tiny samples, or back-fill missing telemetry. Mark uncollected data honestly as `PENDING`.
5. **Non-negotiable technical gates:** Keep `dist/` unchanged (`git diff --exit-code -- dist`), keep `package.json#files` strictly `["dist", "!dist/answer-engine.d.ts", "!dist/answer-shape.d.ts", "schema"]`, keep `site/track.js < 3 KB` and staged Pages bundle `< 700 KiB`, and pass `npm run typecheck`, `npm test`, `site/aeo-gen.mjs --check`, `site/aeo-audit.mjs`, `site/check.mjs`, `site/stage.mjs`, and `site/track-smoke.mjs`.

---

## 4. Experiment Ledger

| ID | Date | Lane (A:Conversion / B:Dist-AEO) | Channel/UTM | Hypothesis | Predicted Lift | PR URL | Target Metric | Window | Baseline | Result | Delta | Prediction Accuracy | Verdict (KEEP / REVERT / INCONCLUSIVE / EARLY SIGNAL) | Distilled Rule |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| EXP-000 | 2026-12-24 | B:Dist-AEO | All (`source:*`, `campaign:*`) | Phase 1 foundation: ship cookieless `site/track.js` (post-load dynamic import, DNT/GPC-aware, UTM-normalized), multi-size `site/favicon.ico`, deterministic `site/llms-full.txt`, Playwright smoke test, and growth ledger to establish trustworthy baseline measurement. | Foundation (enables measurement + single-file AI ingestion) | PENDING | Instrumentation health, AEO audit pass, baseline activation rate | Pre-launch baseline | PENDING OWNER GOATCOUNTER CODE | PENDING OWNER GOATCOUNTER CODE | N/A | N/A | PENDING OWNER GOATCOUNTER CODE | Measure real funnel conversion before running Lane A experiments; keep GoatCounter zero-network until owner enables the site code. |

---

## 5. Proven Rules, Do Not Repeat & Initial ICE-Ranked Experiment Queue

### Proven Rules
- **Allowlist staging guarantees zero leakage:** `site/stage.mjs` explicitly enumerates published files and `site/check.mjs` enforces total bundle `< 700 KiB` plus `package.json#files === ["dist", "!dist/answer-engine.d.ts", "!dist/answer-shape.d.ts", "schema"]`.
- **Single-source AEO verification:** `site/aeo-gen.mjs` + `site/aeo-audit.mjs` keep `index.html`, `compare/index.html`, `llms.txt`, `llms-full.txt`, `setup.md`, and `sitemap.xml` byte-exact with source facts (`139` fixtures, `471` tests, `1000` corpus cases, `0` runtime deps).

### Do Not Repeat
- Do not modify `src/`, `dist/`, `Sources/`, `Tests/`, or `package.json#files` for any marketing or tracking work.
- Do not ship cosmetic micro-tweaks below `>= 20%` predicted relative activation lift.
- Do not declare `KEEP` or `REVERT` before `>= 7` days and `>= 100` visits (or `>= 30` conversions).

### Initial ICE-Ranked Experiment Queue (Top 5 Repo-Specific Hypotheses)

Scored 1–10 on **Impact (I)**, **Confidence (C)**, and **Ease (E)** (`ICE = I x C x E`), each targeting `>= 20%` relative activation lift:

| Rank | Hypothesis | Target Metric | Expected Relative Lift | I | C | E | ICE |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **Add a 1-click "Copy clone" / "TypeScript vs. Swift" install bar directly in the hero or right under `#demo`:** Currently visitors must scroll past `#demo`, `#performance`, and `#facts` before reaching `#start` where the first copyable command appears. Exposing a compact copyable TypeScript / Swift quick-start right below the interactive playground captures developers at peak proof (`demo:interaction`). | `copy:clone-commands / visits` | `+30–55%` | 9 | 8 | 8 | **576** |
| 2 | **Dedicated copyable SwiftPM snippet card alongside TypeScript in `#start`:** Swift/iOS developers currently see `swift test` mentioned only in body prose inside the npm card, with no dedicated copyable `Package.swift` dependency or `swift test` block. Adding a clean Swift tab/card with `[data-copy]` directly increases activation from Apple-platform visitors. | `copy:clone-commands / visits` (esp. Swift traffic) | `+25–40%` | 8 | 8 | 8 | **512** |
| 3 | **Publish `@phil8-li/open-answer-markdown` to npm & tag a semver release for Swift Package Index:** Switching from pinned tarball / `git clone` to `npm i @phil8-li/open-answer-markdown` and `.package(url: ..., from: "0.2.0")` removes the single largest adoption barrier for production web & iOS apps. | `(copy:install-commands + copy:clone-commands) / visits` | `+40–70%` | 10 | 8 | 5 | **400** |
| 4 | **Add a copyable quick-start box directly on `/compare/` (typed blocks vs. HTML vs. AST):** Developers landing on `/compare/` from search or AI citations currently see only navigation links (`Try the playground`, `Read shared fixtures`). Adding the 2-line `git clone` + `npm test` / `swift test` copy box right after the decision section converts high-intent comparison readers directly. | `copy:clone-commands` on `/compare/` | `+25–40%` | 8 | 7 | 7 | **392** |
| 5 | **Add a live "Paste your own streaming Markdown" toggle in `#demo`:** Letting developers paste a real LLM response from their own app (and see the exact v1 block JSON + patch count live) dramatically strengthens `demo:interaction -> copy:clone-commands` conversion compared to preset-only samples. | `copy:clone-commands / demo:interaction` | `+25–40%` | 9 | 7 | 6 | **378** |

---

## 6. Reusable Cross-Project Growth Playbook, Weekly Cycle & Owner Checklist

### Reusable Cross-Project Growth Playbook
1. **Prove first, convert immediately next to proof:** Interactive playgrounds (`#demo`) and in-browser benchmarks (`#performance`) build trust fast — place copyable install/clone commands right where proof lands.
2. **Keep tracking strictly marketing-side and < 3 KB:** Post-load dynamic `import()`, DNT/GPC compliance, UTM-only path normalization, and automated Playwright smoke checks (`site/track-smoke.mjs`) protect both the zero-dependency parser promise and page speed.
3. **Compound AI & search discovery (Lane B):** Keep `llms.txt`, `llms-full.txt`, `setup.md`, `index.md`, `compare/index.md`, JSON-LD `@graph`, and `favicon.ico` generated from `site/entity.json` and checked in CI.
4. **Ship one bold hypothesis per PR (Lane A):** Require `>= 20%` predicted lift and enforce honest sample-size rules before calling winners.

### Autonomous Weekly Cycle (7-Step Loop)
1. **Read this log** (`docs/growth-learnings.md`) to review active experiments, proven rules, and Do Not Repeat constraints.
2. **Pull fresh exports** from GoatCounter, GitHub Traffic/Insights, and Search Console. **Stop and report if GoatCounter is not yet connected or exports are missing** — never invent metrics.
3. **Score Prediction Accuracy & update verdicts** once an experiment reaches `>= 7` full days AND `>= 100` visits (or `>= 30` conversions); otherwise keep `EARLY SIGNAL`.
4. **Diagnose the #1 funnel leak** across channels, `demo:interaction`, `scroll:50`, `engaged:30s`, and activation rate.
5. **Re-rank the top 3 ICE hypotheses** addressing that leak with `>= 20%` relative lift upside.
6. **Execute the #1 hypothesis as a single-hypothesis draft PR** passing `npm run typecheck`, `npm test`, `git diff --exit-code -- dist`, `site/aeo-gen.mjs --check`, `site/aeo-audit.mjs`, `site/check.mjs`, `site/stage.mjs`, and `site/track-smoke.mjs`.
7. **Output a numbers-first weekly brief** with metrics, deltas, verdict changes, and the draft PR link.

### Manual Owner Setup Checklist
- [ ] **Enable GoatCounter:** Create a GoatCounter site for `open-answer-markdown` (or shared portfolio site), set `export const GOATCOUNTER_SITE_CODE = "<your-site-code>"` in `site/track.js`, and verify **"ignore query strings" is turned OFF** in GoatCounter Settings so UTM parameters are preserved in page paths. *(Privacy note: first-party `site/track.js` sets zero cookies, reads/writes zero Web Storage, and stays 100% network- and storage-free while `GOATCOUNTER_SITE_CODE === ""`; once enabled, upstream `gc.zgo.at/count.js` sends standard GoatCounter cookieless telemetry — including referrer, screen width, query string, and checks `localStorage.skipgc` for owner opt-out — strictly on the marketing site, never the product runtime. Never place sensitive data in landing-page URL query strings.)*
- [ ] **Upload GitHub Social Preview:** In GitHub repository `Settings -> General -> Social preview`, upload `site/og.jpg` (`1200x630`).
- [ ] **Connect Google Search Console:** Verify ownership of `https://phil8-li.github.io/open-answer-markdown/` (add the `google-site-verification` meta tag in `site/index.html` if using HTML-tag verification) and submit `https://phil8-li.github.io/open-answer-markdown/sitemap.xml`.
