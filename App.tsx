import { useEffect, useMemo, useState } from 'react';
import ConfigPanel from './components/ConfigPanel';
import FeatureEditor from './components/FeatureEditor';
import GeminiPanel from './components/GeminiPanel';
import ResultsTable from './components/ResultsTable';
import { requestAccessToken } from './lib/auth';
import {
  bytesToHuman,
  estimateCostUsd,
  executeQuery,
} from './lib/bigquery';
import {
  analyzeApplication,
  buildRegexes,
  deriveFeatures,
  fileToBase64,
} from './lib/gemini';
import { buildQuery, classify, formatBqDate } from './lib/queryBuilder';
import type {
  AppAnalysis,
  Classification,
  DerivedFeatures,
  FeatureGroup,
  GeminiConfig,
  PatentResult,
  QueryOptions,
  SearchConfig,
} from './lib/types';

const OFFICES = ['US', 'EP', 'WO', 'CN', 'JP', 'KR', 'DE', 'GB', 'FR'];

const DEFAULT_CONFIG: SearchConfig = {
  projectId: '',
  accessToken: '',
  oauthClientId: '',
  pricePerTiB: 6.25,
  maxBytesBilledGiB: 50,
};

const DEFAULT_OPTIONS: QueryOptions = {
  cutoffDate: '',
  dateField: 'publication_date',
  countries: [],
  includeClaims: false,
  cpcPrefixes: [],
  ipcPrefixes: [],
  excludePublications: [],
  requireAllFeatures: false,
  minScore: 1,
  limit: 100,
};

const DEFAULT_GEMINI: GeminiConfig = { apiKey: '', model: '' };

const STORE_KEY = 'priorart-bench-v1';

interface Persisted {
  config: Omit<SearchConfig, 'accessToken'>;
  options: QueryOptions;
  features: FeatureGroup[];
  gemini?: { model: string };
}

function loadPersisted(): Partial<Persisted> {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as Persisted) : {};
  } catch {
    return {};
  }
}

function recordFromRow(fields: string[], row: unknown[]): Record<string, unknown> {
  const rec: Record<string, unknown> = {};
  fields.forEach((name, i) => {
    rec[name] = row[i];
  });
  return rec;
}

let fid = 0;
function genId(): string {
  fid += 1;
  return `g${Date.now().toString(36)}_${fid}`;
}

/** De-duplicate classification codes case-insensitively, preserving order. */
function uniqCodes(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const v = (raw || '').trim();
    if (!v) continue;
    const key = v.toUpperCase().replace(/\s+/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

/** Reduce a classification symbol to its subclass (e.g. "H02H 7/26" → "H02H"). */
function toSubclass(code: string): string {
  return code.trim().toUpperCase().replace(/\s+/g, '').slice(0, 4);
}

function mapResults(
  fields: string[],
  rows: unknown[][],
  featureCount: number,
): PatentResult[] {
  return rows.map((row) => {
    const rec = recordFromRow(fields, row);
    const score = Number(rec.score ?? 0);
    const matched: boolean[] = [];
    for (let i = 0; i < featureCount; i += 1) {
      const v = rec[`f_${i}`];
      matched.push(v === '1' || v === 1 || Number(v) === 1);
    }
    const pub = String(rec.pub ?? '');
    const cpc = Array.isArray(rec.cpc_codes) ? (rec.cpc_codes as unknown[]).map(String) : [];
    const ipc = Array.isArray(rec.ipc_codes) ? (rec.ipc_codes as unknown[]).map(String) : [];
    return {
      publicationNumber: pub,
      title: rec.title ? String(rec.title) : '',
      abstract: rec.abstract ? String(rec.abstract) : '',
      assignees: rec.assignees ? String(rec.assignees) : '',
      publicationDate: formatBqDate(rec.pubdate),
      filingDate: formatBqDate(rec.filedate),
      priorityDate: formatBqDate(rec.priodate),
      cpcCodes: cpc,
      ipcCodes: ipc,
      score,
      matched,
      suggested: classify(score, featureCount),
      url: `https://patents.google.com/patent/${pub.replace(/-/g, '')}/en`,
    };
  });
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export default function App() {
  const persisted = useMemo(loadPersisted, []);

  const [config, setConfig] = useState<SearchConfig>({
    ...DEFAULT_CONFIG,
    ...(persisted.config ?? {}),
  });
  const [options, setOptions] = useState<QueryOptions>({
    ...DEFAULT_OPTIONS,
    ...(persisted.options ?? {}),
  });
  const [features, setFeatures] = useState<FeatureGroup[]>(
    persisted.features ?? [{ id: 'seed1', label: '', synonyms: [] }],
  );

  const [classifications, setClassifications] = useState<Record<string, Classification>>({});
  const [results, setResults] = useState<PatentResult[]>([]);
  const [resultLabels, setResultLabels] = useState<string[]>([]);
  const [phase, setPhase] = useState<'idle' | 'estimating' | 'running'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<{ bytes: number; usd: number } | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [showSql, setShowSql] = useState(false);

  const [gemini, setGemini] = useState<GeminiConfig>({
    ...DEFAULT_GEMINI,
    ...(persisted.gemini ?? {}),
  });
  const [analysis, setAnalysis] = useState<AppAnalysis | null>(null);
  const [derived, setDerived] = useState<DerivedFeatures | null>(null);
  const [geminiBusy, setGeminiBusy] = useState(false);
  const [geminiStage, setGeminiStage] = useState('');
  const [geminiError, setGeminiError] = useState<string | null>(null);

  useEffect(() => {
    const { accessToken, ...safeConfig } = config;
    const payload: Persisted = {
      config: safeConfig,
      options,
      features,
      gemini: { model: gemini.model },
    };
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(payload));
    } catch {
      /* storage may be unavailable; ignore */
    }
  }, [config, options, features, gemini.model]);

  const preview = useMemo(() => {
    try {
      return { ok: true as const, ...buildQuery(features, options) };
    } catch (e) {
      return { ok: false as const, message: (e as Error).message };
    }
  }, [features, options]);

  const patchConfig = (patch: Partial<SearchConfig>) =>
    setConfig((c) => ({ ...c, ...patch }));
  const patchOptions = (patch: Partial<QueryOptions>) =>
    setOptions((o) => ({ ...o, ...patch }));
  const patchGemini = (patch: Partial<GeminiConfig>) =>
    setGemini((g) => ({ ...g, ...patch }));

  const toggleCountry = (code: string) =>
    setOptions((o) => ({
      ...o,
      countries: o.countries.includes(code)
        ? o.countries.filter((c) => c !== code)
        : [...o.countries, code],
    }));

  const handleSignIn = async () => {
    setError(null);
    setSigningIn(true);
    try {
      const token = await requestAccessToken(config.oauthClientId);
      patchConfig({ accessToken: token });
      setNotice('Signed in. Access token captured for this session.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSigningIn(false);
    }
  };

  const handleGeminiRun = async (file: File) => {
    setGeminiError(null);
    setError(null);
    setNotice(null);
    setGeminiBusy(true);
    try {
      setGeminiStage('Reading PDF…');
      const b64 = await fileToBase64(file);

      setGeminiStage('Extracting the inventive concept…');
      const a = await analyzeApplication(gemini, b64, file.type || 'application/pdf');
      setAnalysis(a);

      setGeminiStage('Deriving feature groups and synonyms…');
      const d = await deriveFeatures(gemini, a.inventiveConcept, a.title);

      setGeminiStage('Converting synonyms to RE2 patterns…');
      const regexes = await buildRegexes(gemini, d.features);
      setDerived(d);

      const built: FeatureGroup[] = d.features.map((f, i) => ({
        id: genId(),
        label: f.label,
        synonyms: f.synonyms,
        regex: regexes[i] || '',
      }));
      if (built.length) setFeatures(built);

      const ipc = uniqCodes([...a.ipcCodes, ...d.suggestedIpc]).map(toSubclass);
      const cpc = uniqCodes([...a.cpcCodes, ...d.suggestedCpc]).map(toSubclass);
      setOptions((o) => ({
        ...o,
        cutoffDate: a.filingDate || o.cutoffDate,
        dateField: 'publication_date',
        ipcPrefixes: uniqCodes([...o.ipcPrefixes, ...ipc]),
        cpcPrefixes: uniqCodes([...o.cpcPrefixes, ...cpc]),
        excludePublications: a.applicationNumber
          ? uniqCodes([...o.excludePublications, a.applicationNumber])
          : o.excludePublications,
      }));

      setNotice(
        'Gemini analysis complete — feature groups, RE2 patterns, IPC/CPC filters, and the filing-date cutoff are filled in below. Review and edit before running the search.',
      );
    } catch (e) {
      setGeminiError((e as Error).message);
    } finally {
      setGeminiBusy(false);
      setGeminiStage('');
    }
  };

  const handleEstimate = async () => {
    if (!preview.ok) {
      setError(preview.message);
      return;
    }
    setError(null);
    setNotice(null);
    setPhase('estimating');
    try {
      const res = await executeQuery(config, preview.sql, preview.parameters, true);
      setEstimate({
        bytes: res.totalBytesProcessed,
        usd: estimateCostUsd(res.totalBytesProcessed, config.pricePerTiB),
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPhase('idle');
    }
  };

  const handleRun = async () => {
    if (!preview.ok) {
      setError(preview.message);
      return;
    }
    setError(null);
    setNotice(null);
    setPhase('running');
    try {
      const res = await executeQuery(config, preview.sql, preview.parameters, false);
      const labels = preview.featureLabels;
      const mapped = mapResults(res.schemaFields, res.rows, labels.length);
      setResults(mapped);
      setResultLabels(labels);
      setEstimate({
        bytes: res.totalBytesProcessed,
        usd: estimateCostUsd(res.totalBytesProcessed, config.pricePerTiB),
      });
      const skipNote = preview.skipped.length
        ? ` Skipped ${preview.skipped.length} feature(s) with no keywords.`
        : '';
      setNotice(
        `${mapped.length} document(s) · ${bytesToHuman(res.totalBytesProcessed)} scanned${
          res.cacheHit ? ' · cache hit' : ''
        }.${skipNote}`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPhase('idle');
    }
  };

  const handleClassify = (pub: string, c: Classification) =>
    setClassifications((m) => ({ ...m, [pub]: c }));

  const handleExport = () => {
    const header = [
      'classification',
      'publication_number',
      'score',
      'features_disclosed',
      'matched_features',
      'title',
      'assignees',
      'publication_date',
      'filing_date',
      'priority_date',
      'cpc',
      'ipc',
      'url',
    ];
    const lines = [header.map(csvCell).join(',')];
    for (const r of results) {
      const cls = classifications[r.publicationNumber] ?? r.suggested;
      const matched = resultLabels
        .map((_, i) => (r.matched[i] ? `F${i + 1}` : ''))
        .filter(Boolean)
        .join(';');
      lines.push(
        [
          cls,
          r.publicationNumber,
          String(r.score),
          `${r.score}/${resultLabels.length}`,
          matched,
          r.title,
          r.assignees,
          r.publicationDate,
          r.filingDate,
          r.priorityDate,
          r.cpcCodes.join(' '),
          r.ipcCodes.join(' '),
          r.url,
        ]
          .map((v) => csvCell(String(v)))
          .join(','),
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `prior-art-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const usableFeatureCount = features.filter(
    (f) => (f.regex && f.regex.trim()) || f.synonyms.some((s) => s.trim()),
  ).length;
  const busy = phase !== 'idle';

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark">PA</span>
            <div>
              <h1>Prior-Art Bench</h1>
              <p>Novelty &amp; inventive step over Google Patents · BigQuery</p>
            </div>
          </div>
          <div className="pill-row">
            <span className={gemini.apiKey.trim() ? 'pill pill-ok' : 'pill pill-warn'}>
              {gemini.apiKey.trim() ? 'AI ready' : 'no AI key'}
            </span>
            <span className={config.accessToken.trim() ? 'pill pill-ok' : 'pill pill-warn'}>
              {config.accessToken.trim() ? 'token ready' : 'no token'}
            </span>
          </div>
        </div>
      </header>

      <main className="wrap">
        <section className="stage">
          <div className="stage-eyebrow"><span className="stage-no">01</span> Configure access</div>
          <div className="card">
            <ConfigPanel
              config={config}
              onChange={patchConfig}
              onSignIn={handleSignIn}
              signingIn={signingIn}
            />
          </div>
        </section>

        <section className="stage">
          <div className="stage-eyebrow">
            <span className="stage-no">02</span> Analyze the application with Gemini
            <span className="stage-tag">optional</span>
          </div>
          <div className="card">
            <GeminiPanel
              config={gemini}
              onChange={patchGemini}
              onRun={handleGeminiRun}
              busy={geminiBusy}
              stage={geminiStage}
              analysis={analysis}
              derived={derived}
              error={geminiError}
            />
          </div>
        </section>

        <section className="stage">
          <div className="stage-eyebrow">
            <span className="stage-no">03</span> Decompose the claim
            <span className="stage-tag">{usableFeatureCount} searchable</span>
          </div>
          <div className="card">
            <FeatureEditor features={features} onChange={setFeatures} />
          </div>
        </section>

        <section className="stage">
          <div className="stage-eyebrow"><span className="stage-no">04</span> Scope the search</div>
          <div className="card">
            <div className="two-col">
              <label className="field">
                <span className="field-label">Date cutoff (application priority/filing)</span>
                <input
                  className="input mono"
                  type="date"
                  value={options.cutoffDate}
                  onChange={(e) => patchOptions({ cutoffDate: e.target.value })}
                />
                <span className="field-hint">Only documents dated before this count as prior art. Leave blank for no limit.</span>
              </label>
              <label className="field">
                <span className="field-label">Date basis</span>
                <select
                  className="select"
                  value={options.dateField}
                  onChange={(e) =>
                    patchOptions({ dateField: e.target.value as QueryOptions['dateField'] })
                  }
                >
                  <option value="publication_date">Publication date</option>
                  <option value="filing_date">Filing date</option>
                  <option value="priority_date">Priority date</option>
                </select>
                <span className="field-hint">Which date the cutoff applies to.</span>
              </label>
            </div>

            <div className="field">
              <span className="field-label">Patent offices <span className="field-sub">(none = worldwide)</span></span>
              <div className="toggle-row">
                {OFFICES.map((code) => (
                  <button
                    type="button"
                    key={code}
                    className={`toggle ${options.countries.includes(code) ? 'toggle-on' : ''}`}
                    onClick={() => toggleCountry(code)}
                  >
                    {code}
                  </button>
                ))}
              </div>
            </div>

            <div className="two-col">
              <label className="field">
                <span className="field-label">CPC prefixes <span className="field-sub">(comma-separated)</span></span>
                <input
                  className="input mono"
                  placeholder="H02H, G01R, H02J"
                  value={options.cpcPrefixes.join(', ')}
                  onChange={(e) =>
                    patchOptions({
                      cpcPrefixes: e.target.value.split(',').map((s) => s.trim()),
                    })
                  }
                />
                <span className="field-hint">Subclass level (e.g. H02H) is usual. A hit may match a CPC or an IPC code.</span>
              </label>
              <label className="field">
                <span className="field-label">IPC prefixes <span className="field-sub">(comma-separated)</span></span>
                <input
                  className="input mono"
                  placeholder="H02H, G01R"
                  value={options.ipcPrefixes.join(', ')}
                  onChange={(e) =>
                    patchOptions({
                      ipcPrefixes: e.target.value.split(',').map((s) => s.trim()),
                    })
                  }
                />
                <span className="field-hint">Auto-filled from the application and Gemini's class suggestions.</span>
              </label>
            </div>

            <label className="field">
              <span className="field-label">Exclude publications <span className="field-sub">(comma-separated)</span></span>
              <input
                className="input mono"
                placeholder="CN-121721413-A, US-1234567-B2"
                value={options.excludePublications.join(', ')}
                onChange={(e) =>
                  patchOptions({
                    excludePublications: e.target.value.split(',').map((s) => s.trim()),
                  })
                }
              />
              <span className="field-hint">Drop the application itself or known family members.</span>
            </label>

            <div className="options-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={options.requireAllFeatures}
                  onChange={(e) => patchOptions({ requireAllFeatures: e.target.checked })}
                />
                <span>
                  <strong>Novelty-strict</strong> — require every feature in one document (surfaces X candidates only)
                </span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={options.includeClaims}
                  onChange={(e) => patchOptions({ includeClaims: e.target.checked })}
                />
                <span>
                  <strong>Scan full claims text</strong> — broader recall, much higher bytes scanned
                </span>
              </label>
            </div>

            <div className="two-col">
              <label className="field">
                <span className="field-label">
                  Min features disclosed{' '}
                  <span className="field-sub">(1–{Math.max(1, usableFeatureCount)})</span>
                </span>
                <input
                  className="input mono"
                  type="number"
                  min={1}
                  max={Math.max(1, usableFeatureCount)}
                  value={options.minScore}
                  onChange={(e) => patchOptions({ minScore: Number(e.target.value) })}
                />
                <span className="field-hint">Higher = stricter relevance. Lower it to surface Y/A secondary references.</span>
              </label>
              <label className="field">
                <span className="field-label">Result limit</span>
                <input
                  className="input mono"
                  type="number"
                  min={1}
                  max={500}
                  value={options.limit}
                  onChange={(e) => patchOptions({ limit: Number(e.target.value) })}
                />
                <span className="field-hint">Up to 500 rows per run.</span>
              </label>
            </div>

            <details className="subtle" open={showSql} onToggle={(e) => setShowSql((e.target as HTMLDetailsElement).open)}>
              <summary>Generated SQL{preview.ok ? '' : ' (incomplete)'}</summary>
              {preview.ok ? (
                <pre className="sql">{preview.sql}</pre>
              ) : (
                <p className="field-hint" style={{ marginTop: 10 }}>{preview.message}</p>
              )}
            </details>
          </div>
        </section>

        <section className="stage">
          <div className="stage-eyebrow"><span className="stage-no">05</span> Run &amp; triage</div>
          <div className="card">
            <div className="run-bar">
              <button
                type="button"
                className="btn btn-outline"
                onClick={handleEstimate}
                disabled={busy || !preview.ok}
              >
                {phase === 'estimating' ? 'Estimating…' : 'Estimate cost'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleRun}
                disabled={busy || !preview.ok}
              >
                {phase === 'running' ? 'Searching…' : 'Run search'}
              </button>
              {estimate && (
                <span className="estimate mono">
                  {bytesToHuman(estimate.bytes)} · ≈ ${estimate.usd.toFixed(estimate.usd < 1 ? 4 : 2)}
                </span>
              )}
            </div>

            {error && <div className="banner banner-error">{error}</div>}
            {notice && !error && <div className="banner banner-ok">{notice}</div>}

            <div className="results-wrap">
              <ResultsTable
                results={results}
                featureLabels={resultLabels}
                classifications={classifications}
                onClassify={handleClassify}
                onExport={handleExport}
              />
            </div>
          </div>
        </section>

        <footer className="foot">
          <p>
            Scores count how many claim features a single document discloses. X / Y / A
            suggestions are a heuristic for triage, not a verdict — confirm each
            feature against the document's own text before relying on it.
          </p>
        </footer>
      </main>
    </div>
  );
}
