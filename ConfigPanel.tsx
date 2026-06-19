import { useState } from 'react';
import type { SearchConfig } from '../lib/types';

interface Props {
  config: SearchConfig;
  onChange: (patch: Partial<SearchConfig>) => void;
  onSignIn: () => void;
  signingIn: boolean;
}

export default function ConfigPanel({ config, onChange, onSignIn, signingIn }: Props) {
  const [showToken, setShowToken] = useState(false);
  const tokenSet = config.accessToken.trim().length > 0;

  return (
    <div className="grid">
      <label className="field">
        <span className="field-label">Google Cloud billing project ID</span>
        <input
          className="input mono"
          placeholder="my-gcp-project"
          value={config.projectId}
          onChange={(e) => onChange({ projectId: e.target.value })}
          autoComplete="off"
          spellCheck={false}
        />
        <span className="field-hint">
          Jobs run and bill under this project. The public data itself is free to query — you pay only for bytes scanned.
        </span>
      </label>

      <label className="field">
        <span className="field-label">
          OAuth access token
          <span className={tokenSet ? 'pill pill-ok' : 'pill pill-warn'}>
            {tokenSet ? 'set' : 'missing'}
          </span>
        </span>
        <div className="input-row">
          <input
            className="input mono"
            type={showToken ? 'text' : 'password'}
            placeholder="ya29.…"
            value={config.accessToken}
            onChange={(e) => onChange({ accessToken: e.target.value })}
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setShowToken((v) => !v)}
          >
            {showToken ? 'Hide' : 'Show'}
          </button>
        </div>
        <span className="field-hint">
          Quickest source: run <code>gcloud auth print-access-token</code> in a terminal and paste the result. Tokens expire after ~1 hour.
        </span>
      </label>

      <details className="subtle">
        <summary>Optional: sign in with Google instead of pasting a token</summary>
        <div className="grid" style={{ marginTop: 12 }}>
          <label className="field">
            <span className="field-label">OAuth Web client ID</span>
            <input
              className="input mono"
              placeholder="1234-abc.apps.googleusercontent.com"
              value={config.oauthClientId}
              onChange={(e) => onChange({ oauthClientId: e.target.value })}
              autoComplete="off"
              spellCheck={false}
            />
            <span className="field-hint">
              The current preview origin must be added as an <em>Authorized JavaScript origin</em> on this client in the Google Cloud console, or sign-in is blocked.
            </span>
          </label>
          <button
            type="button"
            className="btn btn-outline"
            onClick={onSignIn}
            disabled={signingIn || !config.oauthClientId.trim()}
          >
            {signingIn ? 'Opening Google…' : 'Sign in with Google'}
          </button>
        </div>
      </details>

      <div className="two-col">
        <label className="field">
          <span className="field-label">Max bytes billed (GiB)</span>
          <input
            className="input mono"
            type="number"
            min={1}
            value={config.maxBytesBilledGiB}
            onChange={(e) => onChange({ maxBytesBilledGiB: Number(e.target.value) })}
          />
          <span className="field-hint">Safety cap. A query that would scan more than this fails instead of running.</span>
        </label>
        <label className="field">
          <span className="field-label">Price per TiB (USD)</span>
          <input
            className="input mono"
            type="number"
            min={0}
            step="0.25"
            value={config.pricePerTiB}
            onChange={(e) => onChange({ pricePerTiB: Number(e.target.value) })}
          />
          <span className="field-hint">For the cost estimate only. Check your region's current on-demand rate.</span>
        </label>
      </div>
    </div>
  );
}
