import type { AppAnalysis, DerivedFeatures, GeminiConfig } from './types';

// Google AI Studio (Generative Language) REST endpoint. API-key calls are
// CORS-enabled, so this works directly from the browser. The key is supplied
// by the user and is sent with each request — use a key restricted to this API.
const GL_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const MAX_PDF_BYTES = 18 * 1024 * 1024; // inline-data request ceiling, conservatively

type Part =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } };

/** Read a File into a base64 string (no data: prefix). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

/** Best-effort: pull the first JSON value out of a model response. */
function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through to bracket scan */
  }
  const start = trimmed.search(/[[{]/);
  if (start >= 0) {
    const open = trimmed[start];
    const close = open === '{' ? '}' : ']';
    const end = trimmed.lastIndexOf(close);
    if (end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        /* give up below */
      }
    }
  }
  throw new Error(
    'Gemini did not return valid JSON. Try a more capable model (e.g. a -pro variant) and run again.',
  );
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => (typeof v === 'string' ? v.trim() : String(v ?? '').trim()))
    .filter(Boolean);
}

function normalizeDate(value: unknown): string {
  const s = String(value ?? '').trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (iso) return s;
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const dotted = /^(\d{4})[./](\d{1,2})[./](\d{1,2})$/.exec(s);
  if (dotted) {
    const mm = dotted[2].padStart(2, '0');
    const dd = dotted[3].padStart(2, '0');
    return `${dotted[1]}-${mm}-${dd}`;
  }
  return '';
}

/** Low-level call to generateContent; returns the concatenated text output. */
async function generate(config: GeminiConfig, parts: Part[]): Promise<string> {
  const apiKey = config.apiKey.trim();
  const model = config.model.trim();
  if (!apiKey) throw new Error('Enter your Gemini API key.');
  if (!model) throw new Error('Enter a Gemini model name (e.g. gemini-2.5-flash).');

  const url = `${GL_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(
    apiKey,
  )}`;

  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 8192,
      responseMimeType: 'application/json',
    },
  };

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Network error calling the Gemini API. Check your connection and key.');
  }

  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { _raw: text };
  }

  if (!res.ok) {
    const reason =
      data?.error?.message || `Gemini request failed (HTTP ${res.status}).`;
    throw new Error(reason);
  }

  const candidate = data?.candidates?.[0];
  if (!candidate) {
    const blocked = data?.promptFeedback?.blockReason;
    throw new Error(
      blocked
        ? `Gemini blocked the request (${blocked}).`
        : 'Gemini returned no content.',
    );
  }
  if (candidate.finishReason && candidate.finishReason === 'MAX_TOKENS') {
    // Output likely truncated — still try to parse, but warn via the JSON path.
  }
  const out = (candidate.content?.parts || [])
    .map((p: { text?: string }) => p.text || '')
    .join('')
    .trim();
  if (!out) throw new Error('Gemini returned an empty response.');
  return out;
}

/** Stage 1 — read the application PDF and extract the inventive concept. */
export async function analyzeApplication(
  config: GeminiConfig,
  pdfBase64: string,
  mimeType = 'application/pdf',
): Promise<AppAnalysis> {
  const approxBytes = Math.floor((pdfBase64.length * 3) / 4);
  if (approxBytes > MAX_PDF_BYTES) {
    throw new Error(
      'PDF is too large to send inline (>~18 MB). Use a smaller or text-based PDF.',
    );
  }

  const instruction = `You are a patent analyst supporting CNIPA-style examination. Read the attached patent application and return ONLY a JSON object (no prose, no markdown) with exactly these keys:
{
  "title": string,                 // the invention title
  "applicationNumber": string,     // application/publication number as printed, or ""
  "filingDate": string,            // 申请日 in YYYY-MM-DD; if only a priority date is shown, use the earliest filing date; "" if none
  "ipcCodes": string[],            // IPC classification symbols printed on the application
  "cpcCodes": string[],            // CPC classification symbols printed on the application (often none)
  "inventiveConcept": string       // 发明构思: the technical problem solved and the KEY distinguishing technical means, 3-8 sentences, written in the application's own language
}
Be faithful to the document. Do not invent classification codes or dates that are not present.`;

  const raw = await generate(config, [
    { inline_data: { mime_type: mimeType, data: pdfBase64 } },
    { text: instruction },
  ]);
  const obj = extractJson(raw) as Record<string, unknown>;

  return {
    title: String(obj.title ?? '').trim(),
    applicationNumber: String(obj.applicationNumber ?? '').trim(),
    filingDate: normalizeDate(obj.filingDate),
    ipcCodes: asStringArray(obj.ipcCodes),
    cpcCodes: asStringArray(obj.cpcCodes),
    inventiveConcept: String(obj.inventiveConcept ?? '').trim(),
  };
}

/** Stage 2 — decompose the inventive concept into feature groups + synonyms,
 *  and suggest IPC/CPC symbols that match the concept. */
export async function deriveFeatures(
  config: GeminiConfig,
  inventiveConcept: string,
  title = '',
): Promise<DerivedFeatures> {
  if (!inventiveConcept.trim()) {
    throw new Error('No inventive concept to decompose — run the PDF analysis first.');
  }

  const instruction = `You decompose a patent's inventive concept into searchable technical features for a prior-art database query. Return ONLY JSON (no prose, no markdown):
{
  "features": [
    { "label": string, "synonyms": string[] }
  ],
  "suggestedIpc": string[],
  "suggestedCpc": string[]
}
Rules:
- Produce 3 to 7 feature groups, each capturing ONE distinguishing technical feature of the concept (prefer the features that make it novel, not generic context).
- "label" is a short human-readable name for the feature.
- "synonyms": 4 to 10 search terms per feature spanning BOTH Chinese and English, including common abbreviations, spelling variants, and equivalent technical terms. These are matched against patent title/abstract/claims text.
- "suggestedIpc" / "suggestedCpc": classification symbols (subclass or group level, e.g. "H02H7/26", "G01R31/00") that an examiner would search for this concept.
Title: ${JSON.stringify(title)}
Inventive concept:
${inventiveConcept}`;

  const raw = await generate(config, [{ text: instruction }]);
  const obj = extractJson(raw) as Record<string, unknown>;

  const featuresRaw = Array.isArray(obj.features) ? obj.features : [];
  const features = featuresRaw
    .map((f) => {
      const rec = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
      return {
        label: String(rec.label ?? '').trim(),
        synonyms: asStringArray(rec.synonyms),
      };
    })
    .filter((f) => f.label || f.synonyms.length);

  if (!features.length) {
    throw new Error('Gemini did not return any feature groups. Try re-running.');
  }

  return {
    features,
    suggestedIpc: asStringArray(obj.suggestedIpc),
    suggestedCpc: asStringArray(obj.suggestedCpc),
  };
}

/** Stage 3 — turn each feature's synonyms into ONE RE2 alternation regex,
 *  returned aligned by index with the input features. */
export async function buildRegexes(
  config: GeminiConfig,
  features: { label: string; synonyms: string[] }[],
): Promise<string[]> {
  if (!features.length) return [];

  const payload = features.map((f, i) => ({
    index: i,
    label: f.label,
    synonyms: f.synonyms,
  }));

  const instruction = `Convert each feature's synonyms into ONE regular expression for Google BigQuery's REGEXP_CONTAINS (RE2 syntax). Return ONLY JSON (no prose, no markdown):
{ "regexes": [ { "index": number, "pattern": string } ] }
Rules for each pattern:
- It must match if ANY of the feature's synonyms appears in a block of text.
- Join the alternatives with "|" inside a non-capturing group: (?:a|b|c).
- Escape regex metacharacters in literal terms (. * + ? ^ $ ( ) [ ] { } | \\).
- Output lowercase; matching is case-insensitive on the caller's side, so do NOT add flags like (?i) and do NOT add anchors.
- RE2 only: no backreferences, no lookahead/lookbehind.
- Return one entry per input index, covering every feature.
Features:
${JSON.stringify(payload)}`;

  const raw = await generate(config, [{ text: instruction }]);
  const obj = extractJson(raw) as Record<string, unknown>;

  const out: string[] = new Array(features.length).fill('');
  const list = Array.isArray(obj.regexes) ? obj.regexes : [];
  for (const entry of list) {
    const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const idx = Number(rec.index);
    const pattern = String(rec.pattern ?? '').trim();
    if (Number.isInteger(idx) && idx >= 0 && idx < out.length && pattern) {
      out[idx] = pattern;
    }
  }
  return out;
}
