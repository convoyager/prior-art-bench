import type {
  BqParameter,
  BuiltQuery,
  Classification,
  FeatureGroup,
  QueryOptions,
} from './types';

const TABLE = '`patents-public-data.patents.publications`';

const DATE_FIELDS = ['publication_date', 'filing_date', 'priority_date'] as const;

export function dateToInt(yyyyMmDd: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd.trim());
  if (!m) return null;
  return Number(`${m[1]}${m[2]}${m[3]}`);
}

export function formatBqDate(raw: unknown): string {
  if (raw == null) return '';
  const s = String(raw);
  if (!/^\d{8}$/.test(s) || s === '00000000') return '';
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** Escape a literal so it is matched verbatim inside an RE2 pattern. */
function escapeRe2(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Turn a synonym list into a single lowercase RE2 alternation. */
function featureRegex(synonyms: string[]): string {
  const parts = synonyms
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map(escapeRe2);
  return `(?:${parts.join('|')})`;
}

function strParam(name: string, value: string): BqParameter {
  return { name, parameterType: { type: 'STRING' }, parameterValue: { value } };
}
function intParam(name: string, value: number): BqParameter {
  return {
    name,
    parameterType: { type: 'INT64' },
    parameterValue: { value: String(Math.trunc(value)) },
  };
}
function strArrayParam(name: string, values: string[]): BqParameter {
  return {
    name,
    parameterType: { type: 'ARRAY', arrayType: { type: 'STRING' } },
    parameterValue: { arrayValues: values.map((v) => ({ value: v })) },
  };
}

export function classify(score: number, featureCount: number): Classification {
  if (featureCount <= 0 || score <= 0) return '-';
  if (score >= featureCount) return 'X';
  if (score >= Math.ceil(featureCount / 2)) return 'Y';
  return 'A';
}

export function buildQuery(
  features: FeatureGroup[],
  options: QueryOptions,
): BuiltQuery {
  const used: FeatureGroup[] = [];
  const skipped: string[] = [];
  for (const f of features) {
    const hasRegex = Boolean(f.regex && f.regex.trim().length > 0);
    const hasKeywords = hasRegex || f.synonyms.some((s) => s.trim().length > 0);
    if (hasKeywords) used.push(f);
    else if (f.label.trim()) skipped.push(f.label.trim());
  }
  if (used.length === 0) {
    throw new Error('Add at least one feature that has search keywords.');
  }

  const dateField = DATE_FIELDS.includes(options.dateField)
    ? options.dateField
    : 'publication_date';

  const params: BqParameter[] = [];

  // ---- base WHERE clauses ----------------------------------------------
  const where: string[] = [`${dateField} > 0`];

  const cutoff = dateToInt(options.cutoffDate);
  if (cutoff) {
    where.push(`${dateField} < @cutoff`);
    params.push(intParam('cutoff', cutoff));
  }

  const countries = options.countries.map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (countries.length) {
    where.push('country_code IN UNNEST(@countries)');
    params.push(strArrayParam('countries', countries));
  }

  const normCode = (c: string) => c.trim().toUpperCase().replace(/\s+/g, '');
  const cpcs = options.cpcPrefixes.map(normCode).filter(Boolean);
  const ipcs = (options.ipcPrefixes || []).map(normCode).filter(Boolean);
  const classClauses: string[] = [];
  if (cpcs.length) {
    classClauses.push(
      "EXISTS (SELECT 1 FROM UNNEST(cpc) AS c, UNNEST(@cpcs) AS p WHERE STARTS_WITH(REPLACE(c.code, ' ', ''), p))",
    );
    params.push(strArrayParam('cpcs', cpcs));
  }
  if (ipcs.length) {
    classClauses.push(
      "EXISTS (SELECT 1 FROM UNNEST(ipc) AS i, UNNEST(@ipcs) AS p WHERE STARTS_WITH(REPLACE(i.code, ' ', ''), p))",
    );
    params.push(strArrayParam('ipcs', ipcs));
  }
  if (classClauses.length) {
    where.push(`(${classClauses.join(' OR ')})`);
  }

  const excludes = options.excludePublications
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  if (excludes.length) {
    where.push('publication_number NOT IN UNNEST(@excludes)');
    params.push(strArrayParam('excludes', excludes));
  }

  // ---- optional full-claims scan ---------------------------------------
  const claimsSelect = options.includeClaims
    ? `,\n    (SELECT STRING_AGG(c.text, ' ') FROM UNNEST(claims_localized) AS c) AS claims_all`
    : '';
  const claimsConcat = options.includeClaims ? `, ' ', IFNULL(claims_all, '')` : '';

  // ---- per-feature flags ------------------------------------------------
  const flagLines: string[] = [];
  const sumTerms: string[] = [];
  used.forEach((f, i) => {
    const name = `feat_${i}`;
    flagLines.push(`    CAST(REGEXP_CONTAINS(hay, @${name}) AS INT64) AS f_${i}`);
    sumTerms.push(`f_${i}`);
    const explicit = f.regex && f.regex.trim();
    // hay is lowercased; (?i) neutralizes any stray casing in a supplied pattern.
    const pattern = explicit ? `(?i)${explicit}` : featureRegex(f.synonyms);
    params.push(strParam(name, pattern));
  });
  const featureSum = sumTerms.join(' + ');

  // ---- scoring filters --------------------------------------------------
  const minScore = Math.max(
    1,
    Math.min(options.minScore || 1, used.length),
  );
  params.push(intParam('minScore', minScore));

  const requireAll = options.requireAllFeatures
    ? ' AND ' + used.map((_, i) => `f_${i} = 1`).join(' AND ')
    : '';

  const limit = Math.max(1, Math.min(options.limit || 100, 500));
  params.push(intParam('limit', limit));

  // ---- assemble ---------------------------------------------------------
  const sql = `WITH base AS (
  SELECT
    publication_number AS pub,
    country_code AS cc,
    publication_date AS pubdate,
    filing_date AS filedate,
    priority_date AS priodate,
    (SELECT t.text FROM UNNEST(title_localized) AS t WHERE t.language = 'en' LIMIT 1) AS title_en,
    (SELECT a.text FROM UNNEST(abstract_localized) AS a WHERE a.language = 'en' LIMIT 1) AS abstract_en,
    (SELECT STRING_AGG(t.text, ' ') FROM UNNEST(title_localized) AS t) AS title_all,
    (SELECT STRING_AGG(a.text, ' ') FROM UNNEST(abstract_localized) AS a) AS abstract_all,
    (SELECT STRING_AGG(DISTINCT h.name, '; ') FROM UNNEST(assignee_harmonized) AS h) AS assignees,
    ARRAY(SELECT DISTINCT c.code FROM UNNEST(cpc) AS c) AS cpc_codes,
    ARRAY(SELECT DISTINCT i.code FROM UNNEST(ipc) AS i) AS ipc_codes${claimsSelect}
  FROM ${TABLE}
  WHERE ${where.join('\n    AND ')}
),
flags AS (
  SELECT
    pub, cc, pubdate, filedate, priodate,
    COALESCE(title_en, title_all) AS title,
    COALESCE(abstract_en, abstract_all) AS abstract,
    assignees, cpc_codes, ipc_codes,
${flagLines.join(',\n')}
  FROM (
    SELECT base.*,
      LOWER(CONCAT(IFNULL(title_all, ''), ' ', IFNULL(abstract_all, '')${claimsConcat})) AS hay
    FROM base
  )
)
SELECT *, (${featureSum}) AS score
FROM flags
WHERE (${featureSum}) >= @minScore${requireAll}
ORDER BY score DESC, pubdate DESC
LIMIT @limit`;

  return {
    sql,
    parameters: params,
    featureLabels: used.map((f) => f.label.trim() || 'feature'),
    skipped,
  };
}
