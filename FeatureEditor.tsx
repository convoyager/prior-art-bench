import { useState } from 'react';
import type { FeatureGroup } from '../lib/types';

interface Props {
  features: FeatureGroup[];
  onChange: (features: FeatureGroup[]) => void;
}

let counter = 0;
function newId(): string {
  counter += 1;
  return `f${Date.now().toString(36)}_${counter}`;
}

export default function FeatureEditor({ features, onChange }: Props) {
  const [claims, setClaims] = useState('');

  const update = (id: string, patch: Partial<FeatureGroup>) =>
    onChange(features.map((f) => (f.id === id ? { ...f, ...patch } : f)));

  const remove = (id: string) => onChange(features.filter((f) => f.id !== id));

  const add = () =>
    onChange([...features, { id: newId(), label: '', synonyms: [], regex: '' }]);

  const splitClaimsToFeatures = () => {
    const lines = claims
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) return;
    const added: FeatureGroup[] = lines.map((line) => ({
      id: newId(),
      label: line.length > 90 ? line.slice(0, 90) + '…' : line,
      synonyms: [],
      regex: '',
    }));
    onChange([
      ...features.filter(
        (f) => f.label.trim() || f.synonyms.length || (f.regex && f.regex.trim()),
      ),
      ...added,
    ]);
  };

  return (
    <div className="grid">
      <details className="subtle">
        <summary>Paste claim text to seed features (one feature per line)</summary>
        <p className="field-hint" style={{ marginTop: 10 }}>
          Each non-empty line becomes a feature. The line is just a label —
          search is driven by the synonyms (or the RE2 pattern) on each feature
          below. Stage 02 can fill all of this in automatically from the PDF, and
          everything stays editable.
        </p>
        <textarea
          className="input mono textarea"
          rows={5}
          placeholder={'其特征在于，氧负转换项…\n双轨并行判定逻辑…\n滑动窗口范围计算…'}
          value={claims}
          onChange={(e) => setClaims(e.target.value)}
        />
        <button type="button" className="btn btn-outline btn-sm" onClick={splitClaimsToFeatures}>
          Add one feature per line
        </button>
      </details>

      {features.length === 0 && (
        <p className="empty">No features yet. Add one to begin decomposing the claim.</p>
      )}

      {features.map((f, i) => (
        <div className="feature-row" key={f.id}>
          <div className="feature-index">F{i + 1}</div>
          <div className="feature-body">
            <input
              className="input"
              placeholder="Feature label (e.g. sliding-window range calculation)"
              value={f.label}
              onChange={(e) => update(f.id, { label: e.target.value })}
            />
            <div className="feature-sub">
              <span className="feature-sub-label">synonyms</span>
              <input
                className="input mono"
                placeholder="keywords / synonyms, comma-separated — sliding window, moving window, 滑动窗口"
                value={f.synonyms.join(', ')}
                onChange={(e) =>
                  update(f.id, {
                    synonyms: e.target.value.split(',').map((s) => s.trim()),
                  })
                }
              />
            </div>
            <div className="feature-sub">
              <span className="feature-sub-label">RE2</span>
              <input
                className="input mono"
                placeholder="(?:sliding window|moving window|滑动窗口) — overrides synonyms when set"
                value={f.regex ?? ''}
                onChange={(e) => update(f.id, { regex: e.target.value })}
              />
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => remove(f.id)}
            aria-label={`Remove feature ${i + 1}`}
            title="Remove feature"
          >
            ×
          </button>
        </div>
      ))}

      <button type="button" className="btn btn-outline" onClick={add}>
        + Add feature
      </button>
    </div>
  );
}
