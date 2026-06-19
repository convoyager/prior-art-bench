import type { BqParameter, BqResponse, SearchConfig } from './types';

const BQ_BASE = 'https://bigquery.googleapis.com/bigquery/v2';
const GIB = 1024 ** 3;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** A BigQuery cell is { v: scalar | { f: [...] } | [{ v }, ...] }. */
function parseCell(cell: unknown): unknown {
  if (cell == null || typeof cell !== 'object') return null;
  const v = (cell as { v?: unknown }).v;
  if (Array.isArray(v)) {
    return v.map((x) =>
      x && typeof x === 'object' && 'v' in (x as object)
        ? (x as { v: unknown }).v
        : x,
    );
  }
  return v ?? null;
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { _raw: text };
  }
}

export async function executeQuery(
  config: SearchConfig,
  sql: string,
  parameters: BqParameter[],
  dryRun: boolean,
): Promise<BqResponse> {
  const projectId = config.projectId.trim();
  const token = config.accessToken.trim();
  if (!projectId) throw new Error('Set your Google Cloud billing project ID.');
  if (!token) throw new Error('Provide a Google OAuth access token.');

  const maxBytes = Math.max(1, Math.round(config.maxBytesBilledGiB)) * GIB;

  const body = {
    query: sql,
    useLegacySql: false,
    timeoutMs: 60000,
    maximumBytesBilled: String(maxBytes),
    parameterMode: 'NAMED',
    queryParameters: parameters,
    dryRun,
  };

  const res = await fetch(
    `${BQ_BASE}/projects/${encodeURIComponent(projectId)}/queries`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
  );

  const data = await readJson(res);
  if (!res.ok) {
    const reason =
      data?.error?.errors?.[0]?.message ||
      data?.error?.message ||
      `BigQuery request failed (HTTP ${res.status}).`;
    throw new Error(reason);
  }

  const totalBytesProcessed = Number(data.totalBytesProcessed || 0);
  if (dryRun) {
    return { totalBytesProcessed, jobComplete: true, schemaFields: [], rows: [] };
  }

  let schema = data.schema;
  let rows: any[] = data.rows || [];
  let jobComplete = Boolean(data.jobComplete);
  const jobRef = data.jobReference;

  let guard = 0;
  while (!jobComplete && jobRef?.jobId && guard < 40) {
    guard += 1;
    await sleep(1500);
    const loc = jobRef.location
      ? `&location=${encodeURIComponent(jobRef.location)}`
      : '';
    const pr = await fetch(
      `${BQ_BASE}/projects/${encodeURIComponent(projectId)}/queries/${encodeURIComponent(
        jobRef.jobId,
      )}?timeoutMs=30000&maxResults=500${loc}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const pd = await readJson(pr);
    if (!pr.ok) {
      throw new Error(
        pd?.error?.message || 'Failed while waiting for query results.',
      );
    }
    jobComplete = Boolean(pd.jobComplete);
    schema = pd.schema || schema;
    if (pd.rows) rows = pd.rows;
  }

  if (!jobComplete) {
    throw new Error('Query is still running after the wait window. Try a tighter date or CPC filter.');
  }

  const schemaFields: string[] = (schema?.fields || []).map(
    (f: { name: string }) => f.name,
  );
  const parsedRows: unknown[][] = rows.map((r: { f?: unknown[] }) =>
    (r.f || []).map((cell) => parseCell(cell)),
  );

  return {
    totalBytesProcessed,
    jobComplete,
    schemaFields,
    rows: parsedRows,
    cacheHit: Boolean(data.cacheHit),
  };
}

export function bytesToHuman(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

export function estimateCostUsd(bytes: number, pricePerTiB: number): number {
  const tib = bytes / 1024 ** 4;
  return tib * pricePerTiB;
}
