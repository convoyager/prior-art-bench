# Prior-Art Bench — Novelty & Inventive-Step Search over Google Patents (BigQuery)

A small Vite + React + TypeScript web app that searches the public **Google Patents**
dataset on **BigQuery** for prior art against the claims of an application you are
examining. You decompose a claim into feature groups; the tool scans patent
title/abstract (optionally full claims) for each feature, scores every hit by how many
features it discloses, and triages the results into **X / Y / A** buckets to support a
novelty (Art. 22.2) and inventive-step (Art. 22.3) assessment.

You can build that decomposition by hand, or upload the application **PDF** and let
**Gemini** do it: it extracts the inventive concept (发明构思), breaks it into feature
groups with bilingual synonyms, converts those into RE2 patterns, pulls the
application's IPC/CPC symbols, and suggests classes that match the concept. Everything
it produces lands in the editable fields below, and the filing-date cutoff is set
automatically so only earlier publications are retrieved.

It is built to run on **StackBlitz**, but it is an ordinary Vite project and runs the
same way locally (`npm install && npm run dev`).

> **The X/Y/A label is a search-triage heuristic, not a legal conclusion.** It tells you
> where to look first. Every classification is overridable in the UI, and the real
> feature-by-feature reading is still yours to make.

---

## 1. Get the project into StackBlitz

Pick whichever is convenient:

**A. Import from a GitHub repo (simplest).**
Push this folder to a repo, then open `https://stackblitz.com/github/<user>/<repo>`.
StackBlitz boots it as a Vite project automatically.

**B. Start a blank Vite + React + TS project and drop these files in.**
On StackBlitz create a new **Vite → React → TypeScript** project, then recreate the
file tree below (copy each file's contents). Delete any starter files that aren't in
this list.

```
package.json
index.html
vite.config.ts
tsconfig.json
tsconfig.node.json
src/main.tsx
src/App.tsx
src/styles.css
src/lib/types.ts
src/lib/queryBuilder.ts
src/lib/bigquery.ts
src/lib/auth.ts
src/lib/gemini.ts
src/components/ConfigPanel.tsx
src/components/FeatureEditor.tsx
src/components/GeminiPanel.tsx
src/components/ResultsTable.tsx
```

`vite.config.ts` sets `server.host: true` so the preview is reachable inside
StackBlitz's sandbox.

---

## 2. BigQuery prerequisites (one-time)

1. A **Google Cloud project** with the **BigQuery API** enabled.
2. Billing enabled on that project. Query bytes are billed to *your* project even though
   the `patents-public-data` dataset is public and free to store.
3. Your account needs **BigQuery Job User** on the project (to run queries).

You do **not** need to copy or subscribe to the dataset — the app queries
`` `patents-public-data.patents.publications` `` directly.

---

## 3. Authentication — two options

Browser apps can't safely hold a service-account key, so the app authorizes BigQuery
REST calls with a short-lived **OAuth access token**.

### Option 1 — Paste an access token *(default, most reliable on StackBlitz)*

Run this where the gcloud CLI is installed (Cloud Shell works well):

```bash
gcloud auth print-access-token
```

Paste the result into **Access token** in the Configuration panel. Tokens last about an
hour; when calls start returning 401, generate a fresh one and paste it again.

This path is the default precisely because it sidesteps OAuth origin registration —
which is the part that breaks on StackBlitz (see below).

### Option 2 — In-app Google sign-in (optional)

The Configuration panel also accepts an **OAuth client ID**. Click **Sign in with
Google** and the app gets a token via Google Identity Services
(scope `https://www.googleapis.com/auth/bigquery`).

> **StackBlitz caveat.** Google requires the page's exact origin to be registered as an
> *Authorized JavaScript origin* on the OAuth client. StackBlitz preview origins are
> dynamic, so this often fails unless you pin/allow your preview origin in the Google
> Cloud console. If sign-in misbehaves, just use the paste-a-token path — it always
> works.

The token (however obtained) is held in memory and used as a `Bearer` header on the
BigQuery REST call. The token field is never written to `localStorage`.

---

## 4. Cost safety

Querying full-text patent fields can scan a lot of data, so two guards are built in:

- **Byte cap.** Every job is sent with `maximumBytesBilled` (default **50 GiB**,
  configurable). If the query would scan more, BigQuery **fails the job instead of
  billing you**. Raise it deliberately only when you mean to.
- **Dry-run estimate.** **Estimate cost** runs a BigQuery dry run and reports
  `totalBytesProcessed` plus a rough USD figure. The price is configurable
  (default **6.25 USD / TiB**) and is **for orientation only** — confirm the current
  on-demand rate for *your* region before relying on it.

Cost scales hard with what you scan: title + abstract is cheap; **Scan full claims
text** is much costlier. Narrowing by **country/office** and a **date cutoff** also
reduces bytes.

---

## 5. Let Gemini build the search from the PDF (optional)

Stage **02** in the app. Provide a **Gemini API key** (from Google AI Studio) and a
**model name** (e.g. `gemini-2.5-flash`, or a `-pro` model for harder documents), pick
the application **PDF**, and click **Analyze with Gemini**. The pipeline runs three
steps:

1. **Extract the inventive concept.** The PDF is sent inline to Gemini, which returns
   the title, application number, **filing date**, the **IPC/CPC** symbols printed on the
   application, and the inventive concept (发明构思) in the document's own language.
2. **Derive feature groups + synonyms.** The concept is decomposed into 3–7
   distinguishing technical features, each with 4–10 **Chinese + English** synonyms, plus
   suggested **IPC/CPC** classes that match the concept.
3. **Generate RE2 patterns.** Each feature's synonyms are turned into one
   RE2-compatible alternation (`(?:a|b|c)`) for BigQuery's `REGEXP_CONTAINS`.

Everything is then written into the fields below for review:

- **Step 03** is filled with the feature groups — each carries its synonyms **and** an
  explicit **RE2** pattern. When a pattern is present it overrides the synonyms for that
  feature (matched case-insensitively); clear it to fall back to the synonym list. Edit
  either freely.
- **Step 04** gets the **filing-date cutoff** (date basis set to *publication date*, so
  only patents published before the application's filing date are retrieved), and the
  **IPC and CPC filters** pre-filled from the application's own symbols plus Gemini's
  concept-matched suggestions (reduced to subclass level, e.g. `H02H`). The application's
  own number is added to **Exclude publications**.

**Key handling.** The key is sent **from your browser** directly to the Gemini API
(`generativelanguage.googleapis.com`), which is the only way a static StackBlitz app can
call it. Use a key **restricted to the Generative Language API**, and treat it as
disposable. The model name is remembered across sessions; the **API key is never saved**
to `localStorage`. Keep the PDF under ~18 MB (it is sent inline as base64).

Nothing in this stage touches BigQuery — it only prepares the search. You still review,
estimate cost, and run it yourself in steps 04–05.

---

## 6. How the search maps to novelty & inventive step

### Decompose the claim into features
In **Claim features**, paste the independent claim to seed one feature per line, then
fill each feature's **synonyms** (comma-separated), or let Gemini fill them in. Synonyms
are OR-matched within a group and may be **Chinese or English** — e.g. a feature for
"oxygen" might list `oxygen, O2, 氧, 含氧量`. Terms are matched case-insensitively and
regex-escaped for RE2 before being sent as query parameters. A feature may instead carry
an explicit **RE2 pattern** (Gemini supplies one per feature); when present it takes
precedence over the synonyms for that feature.

### Classification (IPC / CPC) filter
The **IPC** and **CPC** prefix fields restrict the scan to documents that share a class
with the application. A hit qualifies if it matches **either** an IPC **or** a CPC prefix
(matched at the start of the code, so subclass-level entries like `H02H` catch the whole
subclass). Leaving both blank disables the filter. Beyond narrowing relevance, a tight
class filter is one of the biggest levers on **bytes scanned** (and therefore cost).

### What gets scanned
For each candidate publication the query builds a lowercased `hay` field from the
English + localized **title and abstract** (and full **claims** if you enable it), then
sets one flag per feature via `REGEXP_CONTAINS`. **Score = number of features
disclosed.**

### Triage thresholds
For an `N`-feature claim:

| Suggested class | Rule | Reading |
|---|---|---|
| **X** | score == N | discloses every feature → potential **novelty** threat (Art. 22.2) |
| **Y** | score ≥ ⌈N/2⌉ | discloses a substantial subset → candidate for an inventive-step **combination** (Art. 22.3) |
| **A** | score > 0 | general background / technical context |
| **–** | score == 0 | not surfaced |

### Controls that shape recall vs. precision
- **Require all features (novelty-strict)** — AND-matches every feature, so only true X
  candidates come back.
- **Minimum score** — raise it to suppress weak A-grade noise and surface Y/X.
- **Date cutoff** applied to **publication / filing / priority** date — keep only art
  that predates your application's relevant date (set automatically from the PDF's filing
  date when you use Gemini).
- **IPC / CPC prefixes** — class filter described above.
- **Exclude publications** — drop the application itself or its family members.
- **Country/office** toggles (US, EP, WO, CN, JP, KR, DE, GB, FR).

Every suggested class is **overridable** per result. Use the suggestions to prioritize
reading, not to replace it.

---

## 7. Reading the results & exporting

Each hit shows a class **stamp** (X/Y/A), the score as `disclosed/total`, per-feature
chips (`F1…Fn`, lit when disclosed), assignee, the three dates, its **CPC and IPC**
codes, and a link to the patent on Google Patents.

**Export CSV** writes one row per result with these columns:

```
classification, publication_number, score, features_disclosed,
matched_features, title, assignees, publication_date, filing_date,
priority_date, cpc, ipc, url
```

`matched_features` is a `;`-separated list of the lit feature slots (`F1;F3;…`) so the
export lines up with your feature decomposition for a claim-chart.

Your configuration, query options, feature list, and the Gemini **model** are saved to
`localStorage` (key `priorart-bench-v1`) — **excluding** the BigQuery access token and
the Gemini API key. The SQL is shown in a collapsible **Query preview** so you can audit
or copy it into the BigQuery console.

---

## 8. Notes, limits, and where to extend

- **Coverage** is whatever `patents-public-data.patents.publications` contains; abstract
  text quality varies by jurisdiction and era, so a thin abstract can hide a feature.
  Enabling claims scan and adding synonyms (incl. CN terms) both help recall.
- **Up to 500 rows** per run; tighten features/score/dates rather than chasing a huge
  result set.
- **The Gemini stage is an assistant, not an oracle.** It proposes the decomposition,
  synonyms, regexes, and classes — all of which remain fully editable and auditable
  before anything runs. Review them the way you would a junior's first pass: the SQL it
  feeds is shown in full, and you stay in control of the search.
- This is a **search and triage** aid for prior-art retrieval. It does not draft the
  三步法 analysis or render an Art. 22.3 obviousness conclusion; it gets you to the right
  documents faster.
