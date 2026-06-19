import { useRef, useState } from 'react';
import type { AppAnalysis, DerivedFeatures, GeminiConfig } from '../lib/types';

interface Props {
  config: GeminiConfig;
  onChange: (patch: Partial<GeminiConfig>) => void;
  onRun: (file: File) => void;
  busy: boolean;
  stage: string;
  analysis: AppAnalysis | null;
  derived: DerivedFeatures | null;
  error: string | null;
}

function CodeList({ label, codes }: { label: string; codes: string[] }) {
  if (!codes.length) return null;
  return (
    <div className="ai-codes">
      <span className="feature-sub-label">{label}</span>
      <div className="code-chips">
        {codes.map((c) => (
          <span key={c} className="code-chip mono">
            {c}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function GeminiPanel({
  config,
  onChange,
  onRun,
  busy,
  stage,
  analysis,
  derived,
  error,
}: Props) {
  const [showKey, setShowKey] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const keySet = config.apiKey.trim().length > 0;
  const ready = keySet && config.model.trim().length > 0 && !!file && !busy;

  return (
    <div className="grid">
      <p className="field-hint">
        Upload the application PDF and let Gemini extract the inventive concept,
        break it into feature groups with bilingual synonyms, turn those into RE2
        patterns, and suggest IPC/CPC classes. The results populate the steps
        below for you to review and edit — nothing runs against BigQuery here.
      </p>

      <div className="two-col">
        <label className="field">
          <span className="field-label">
            Gemini API key
            <span className={keySet ? 'pill pill-ok' : 'pill pill-warn'}>
              {keySet ? 'set' : 'missing'}
            </span>
          </span>
          <div className="input-row">
            <input
              className="input mono"
              type={showKey ? 'text' : 'password'}
              placeholder="AIza…"
              value={config.apiKey}
              onChange={(e) => onChange({ apiKey: e.target.value })}
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowKey((v) => !v)}
            >
              {showKey ? 'Hide' : 'Show'}
            </button>
          </div>
          <span className="field-hint">
            From Google AI Studio. Sent from your browser to the Gemini API — use a
            key restricted to the Generative Language API. Not saved to storage.
          </span>
        </label>

        <label className="field">
          <span className="field-label">Model</span>
          <input
            className="input mono"
            placeholder="gemini-2.5-flash"
            value={config.model}
            onChange={(e) => onChange({ model: e.target.value })}
            autoComplete="off"
            spellCheck={false}
          />
          <span className="field-hint">
            Any current model you have access to (e.g. a -flash for speed, a -pro
            for harder documents). Vision-capable models read the PDF directly.
          </span>
        </label>
      </div>

      <div className="field">
        <span className="field-label">Application PDF</span>
        <div className="file-row">
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
          >
            Choose PDF…
          </button>
          <span className={`file-name mono ${file ? '' : 'file-name-empty'}`}>
            {file ? file.name : 'no file selected'}
          </span>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,.pdf"
            style={{ display: 'none' }}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </div>
        <span className="field-hint">Sent inline, so keep it under ~18 MB.</span>
      </div>

      <div className="run-bar">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => file && onRun(file)}
          disabled={!ready}
        >
          {busy ? 'Analyzing…' : 'Analyze with Gemini'}
        </button>
        {busy && stage && (
          <span className="ai-stage">
            <span className="spinner" aria-hidden="true" />
            {stage}
          </span>
        )}
      </div>

      {error && <div className="banner banner-error">{error}</div>}

      {analysis && (
        <div className="ai-summary">
          <div className="ai-summary-head">
            <span className="feature-sub-label">extracted</span>
            {analysis.title && <h3 className="ai-title">{analysis.title}</h3>}
          </div>

          <div className="ai-facts">
            {analysis.applicationNumber && (
              <span className="ai-fact mono">{analysis.applicationNumber}</span>
            )}
            <span className="ai-fact mono">
              filed {analysis.filingDate || '—'}
            </span>
          </div>

          {analysis.inventiveConcept && (
            <div className="concept-box">{analysis.inventiveConcept}</div>
          )}

          <CodeList label="application IPC" codes={analysis.ipcCodes} />
          <CodeList label="application CPC" codes={analysis.cpcCodes} />
          {derived && <CodeList label="concept-matched IPC" codes={derived.suggestedIpc} />}
          {derived && <CodeList label="concept-matched CPC" codes={derived.suggestedCpc} />}

          {derived && derived.features.length > 0 && (
            <p className="field-hint">
              {derived.features.length} feature group(s), their synonyms, and RE2
              patterns were written into step 03. The filing-date cutoff and the
              IPC/CPC filters in step 04 were set from the values above. Review
              and adjust, then estimate and run.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
