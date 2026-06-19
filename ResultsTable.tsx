import type { Classification, PatentResult } from '../lib/types';

interface Props {
  results: PatentResult[];
  featureLabels: string[];
  classifications: Record<string, Classification>;
  onClassify: (pub: string, c: Classification) => void;
  onExport: () => void;
}

const CLASS_OPTIONS: Classification[] = ['X', 'Y', 'A', '-'];

function effectiveClass(r: PatentResult, overrides: Record<string, Classification>): Classification {
  return overrides[r.publicationNumber] ?? r.suggested;
}

export default function ResultsTable({
  results,
  featureLabels,
  classifications,
  onClassify,
  onExport,
}: Props) {
  if (!results.length) {
    return (
      <p className="empty">
        No hits yet. Configure credentials, decompose the claim into features with
        keywords, then run the search.
      </p>
    );
  }

  const counts = { X: 0, Y: 0, A: 0, '-': 0 } as Record<Classification, number>;
  for (const r of results) counts[effectiveClass(r, classifications)] += 1;

  return (
    <div>
      <div className="summary">
        <div className="summary-counts">
          <span className="tally tally-x">X · {counts.X}</span>
          <span className="tally tally-y">Y · {counts.Y}</span>
          <span className="tally tally-a">A · {counts.A}</span>
          <span className="tally tally-n">— · {counts['-']}</span>
          <span className="summary-total">{results.length} documents</span>
        </div>
        <button type="button" className="btn btn-outline btn-sm" onClick={onExport}>
          Export CSV
        </button>
      </div>

      <div className="results">
        {results.map((r) => {
          const cls = effectiveClass(r, classifications);
          return (
            <article key={r.publicationNumber} className="result" data-class={cls}>
              <div className="result-spine" />
              <div className="result-main">
                <header className="result-head">
                  <div className="result-head-left">
                    <span className={`stamp stamp-${cls === '-' ? 'n' : cls}`}>{cls}</span>
                    <a
                      className="result-pub mono"
                      href={r.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {r.publicationNumber}
                    </a>
                    <span className="result-score" title="Features disclosed">
                      {r.score}/{featureLabels.length}
                    </span>
                  </div>
                  <select
                    className="select"
                    value={classifications[r.publicationNumber] ?? r.suggested}
                    onChange={(e) =>
                      onClassify(r.publicationNumber, e.target.value as Classification)
                    }
                    aria-label="Set classification"
                  >
                    {CLASS_OPTIONS.map((c) => (
                      <option key={c} value={c}>
                        {c === '-' ? '— none' : c}
                      </option>
                    ))}
                  </select>
                </header>

                {r.title && <h3 className="result-title">{r.title}</h3>}

                <div className="chips">
                  {featureLabels.map((label, i) => (
                    <span
                      key={i}
                      className={`chip ${r.matched[i] ? 'chip-on' : 'chip-off'}`}
                      title={label}
                    >
                      F{i + 1}
                    </span>
                  ))}
                </div>

                {r.abstract && (
                  <p className="result-abstract">
                    {r.abstract.length > 320 ? r.abstract.slice(0, 320) + '…' : r.abstract}
                  </p>
                )}

                <dl className="result-meta">
                  {r.assignees && (
                    <div>
                      <dt>Assignee</dt>
                      <dd>{r.assignees}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Published</dt>
                    <dd className="mono">{r.publicationDate || '—'}</dd>
                  </div>
                  <div>
                    <dt>Filed</dt>
                    <dd className="mono">{r.filingDate || '—'}</dd>
                  </div>
                  <div>
                    <dt>Priority</dt>
                    <dd className="mono">{r.priorityDate || '—'}</dd>
                  </div>
                  {r.cpcCodes.length > 0 && (
                    <div className="result-meta-wide">
                      <dt>CPC</dt>
                      <dd className="mono">{r.cpcCodes.slice(0, 8).join(', ')}</dd>
                    </div>
                  )}
                  {r.ipcCodes.length > 0 && (
                    <div className="result-meta-wide">
                      <dt>IPC</dt>
                      <dd className="mono">{r.ipcCodes.slice(0, 8).join(', ')}</dd>
                    </div>
                  )}
                </dl>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
