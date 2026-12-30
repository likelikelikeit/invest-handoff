// M5a 재무·추정 저장. 한 종목의 여러 행을 json_each 한 문장으로 넣어 D1 쿼리 한도를 지킨다.

const FIN_COLS = ["revenue", "operating_income", "net_income", "eps", "bps", "ebitda", "net_debt", "shares_out"];

function dedupeFinancials(rows) {
  const byKey = new Map();
  // 같은 기간이면 DART(공식)의 값이 우선하되, DART에 없는 BPS·EBITDA·주식 수 등은
  // 네이버 폴백으로 채운다. 소스 배열 순서와 무관하게 같은 결과가 나와야 한다.
  for (const row of rows) {
    const key = row.period_end + ":" + row.period_type;
    const old = byKey.get(key);
    if (old && (old.currency ?? null) !== (row.currency ?? null)) {
      if (row.currency != null) byKey.set(key, row);
      continue;
    }
    if (!old) {
      byKey.set(key, row);
      continue;
    }
    const preferred = row.source === "dart" ? row : old.source === "dart" ? old : row;
    const fallback = preferred === row ? old : row;
    const merged = { ...fallback, ...preferred };
    for (const col of FIN_COLS) merged[col] = preferred[col] ?? fallback[col] ?? null;
    byKey.set(key, merged);
  }
  return [...byKey.values()];
}

export function upsertFinancialsStmt(env, securityId, rows, fetchedAt) {
  const packed = JSON.stringify(dedupeFinancials(rows).map((r) => [
    r.period_end, r.period_type, r.revenue, r.operating_income, r.net_income, r.eps, r.bps,
    r.ebitda, r.net_debt, r.shares_out, r.raw, r.source,
    r.currency ?? null, r.source_currency ?? null, r.adr_ratio ?? null, r.fx_rate ?? null, r.balance_fx_rate ?? null,
  ]));
  const sameUnit = "(financials.currency IS excluded.currency AND " +
    "(financials.currency IS NOT NULL OR financials.source_currency IS excluded.source_currency))";
  const mergeCol = (col) => "CASE WHEN NOT " + sameUnit + " THEN excluded." + col +
    " WHEN financials.source = 'dart' AND excluded.source <> 'dart' " +
    "THEN COALESCE(financials." + col + ", excluded." + col + ") " +
    "ELSE COALESCE(excluded." + col + ", financials." + col + ") END";
  return env.DB.prepare(
    "INSERT INTO financials (security_id, period_end, period_type, revenue, operating_income, net_income, eps, bps, ebitda, net_debt, shares_out, raw, source, fetched_at, currency, source_currency, adr_ratio, fx_rate, balance_fx_rate) " +
    "SELECT ?1, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), " +
    "json_extract(value,'$[4]'), json_extract(value,'$[5]'), json_extract(value,'$[6]'), json_extract(value,'$[7]'), " +
    "json_extract(value,'$[8]'), json_extract(value,'$[9]'), json_extract(value,'$[10]'), json_extract(value,'$[11]'), ?3, " +
    "json_extract(value,'$[12]'), json_extract(value,'$[13]'), json_extract(value,'$[14]'), json_extract(value,'$[15]'), json_extract(value,'$[16]') " +
    "FROM json_each(?2) WHERE true ON CONFLICT(security_id, period_end, period_type) DO UPDATE SET " +
    FIN_COLS.map((c) => c + " = " + mergeCol(c)).join(", ") +
    ", raw = CASE WHEN financials.source = 'dart' AND excluded.source <> 'dart' THEN financials.raw ELSE excluded.raw END" +
    ", source = CASE WHEN financials.source = 'dart' AND excluded.source <> 'dart' THEN financials.source ELSE excluded.source END" +
    ", fetched_at = excluded.fetched_at, currency = excluded.currency, source_currency = excluded.source_currency" +
    ", adr_ratio = excluded.adr_ratio, fx_rate = excluded.fx_rate, balance_fx_rate = excluded.balance_fx_rate " +
    "WHERE " + sameUnit + " OR (financials.currency IS NULL AND excluded.currency IS NOT NULL)"
  ).bind(securityId, packed, fetchedAt);
}

export function upsertEstimatesStmt(env, securityId, rows) {
  const packed = JSON.stringify(rows.map((r) => [
    r.source, r.as_of, r.fiscal_year, r.eps, r.revenue, r.target_price, r.rating_mean, r.n_analysts, r.raw,
  ]));
  return env.DB.prepare(
    "INSERT INTO estimates (security_id, source, as_of, fiscal_year, eps, revenue, target_price, rating_mean, n_analysts, raw) " +
    "SELECT ?1, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), " +
    "json_extract(value,'$[4]'), json_extract(value,'$[5]'), json_extract(value,'$[6]'), json_extract(value,'$[7]'), json_extract(value,'$[8]') " +
    "FROM json_each(?2) WHERE true ON CONFLICT DO UPDATE SET eps = COALESCE(excluded.eps, estimates.eps), revenue = COALESCE(excluded.revenue, estimates.revenue), " +
    "target_price = COALESCE(excluded.target_price, estimates.target_price), rating_mean = COALESCE(excluded.rating_mean, estimates.rating_mean), n_analysts = COALESCE(excluded.n_analysts, estimates.n_analysts), raw = COALESCE(excluded.raw, estimates.raw)"
  ).bind(securityId, packed);
}

/**
 * 다음 실적일 하나로 맞춘다: 같은 출처의 앞으로 일정 중 다른 날짜는 지우고 이 날짜를 넣는다.
 * confirmed: 1 확정 · 0 예상 · null 모름. detail은 근거(JSON, 선택).
 */
export function replaceEarningsStmts(env, securityId, date, createdAt, today, { confirmed = null, source = "yahoo", detail = null, time = null } = {}) {
  const stmts = [
    env.DB.prepare(
      "DELETE FROM events WHERE security_id = ?1 AND kind = 'earnings' AND source = ?4 AND date >= ?2 AND date <> ?3"
    ).bind(securityId, today, date, source),
  ];
  // 확정이 나오면 근처(±20일)에 남아 있던 다른 출처의 예상은 지운다(같은 발표를 두 번 보이지 않게)
  if (confirmed === 1) {
    stmts.push(env.DB.prepare(
      "DELETE FROM events WHERE security_id = ?1 AND kind = 'earnings' AND source <> ?2 AND confirmed = 0 " +
      "AND date BETWEEN date(?3, '-20 days') AND date(?3, '+20 days')"
    ).bind(securityId, source, date));
  }
  // KIND가 확정 일시를 주면 같은 발표(±3일)를 가리키는 다른 출처의 확정은 지운다
  if (confirmed === 1 && source === "kind") {
    stmts.push(env.DB.prepare(
      "DELETE FROM events WHERE security_id = ?1 AND kind = 'earnings' AND source <> 'kind' AND confirmed = 1 " +
      "AND date BETWEEN date(?2, '-3 days') AND date(?2, '+3 days')"
    ).bind(securityId, date));
  }
  stmts.push(upsertEarningsStmt(env, securityId, date, createdAt, { confirmed, source, detail, time }));
  return stmts;
}

export function upsertEarningsStmt(env, securityId, date, createdAt, { confirmed = null, source = "yahoo", detail = null, time = null } = {}) {
  const title = confirmed === 1 ? "실적 발표" : confirmed === 0 ? "실적 발표 (예상)" : "실적 발표 예정";
  // 바뀐 게 없으면 쓰지 않는다 (매일 도는 순환이 같은 날짜를 계속 넣는다).
  // 예상 날짜는, 다른 출처(KIND IR 일정 등)의 확정이 근처(±20일)에 있으면 넣지 않는다.
  // 확정이라도 KIND 확정이 ±3일 안에 있으면 같은 발표라 넣지 않는다(발표 당일 DART 공시가 또 들어온다).
  return env.DB.prepare(
    "INSERT INTO events (date, time, kind, security_id, title, source, detail, created_at, confirmed) " +
    "SELECT ?1, ?8, 'earnings', ?2, ?3, ?4, ?5, ?6, ?7 WHERE NOT (?7 IS 0 AND EXISTS (SELECT 1 FROM events o " +
    "WHERE o.security_id = ?2 AND o.kind = 'earnings' AND o.source <> ?4 AND o.confirmed = 1 " +
    "AND o.date BETWEEN date(?1, '-20 days') AND date(?1, '+20 days'))) " +
    "AND NOT (?7 IS 1 AND ?4 <> 'kind' AND EXISTS (SELECT 1 FROM events k " +
    "WHERE k.security_id = ?2 AND k.kind = 'earnings' AND k.source = 'kind' AND k.confirmed = 1 " +
    "AND k.date BETWEEN date(?1, '-3 days') AND date(?1, '+3 days'))) " +
    "ON CONFLICT(security_id, kind, date, source) DO UPDATE SET time = excluded.time, title = excluded.title, " +
    "confirmed = excluded.confirmed, detail = excluded.detail " +
    "WHERE events.time IS NOT excluded.time OR events.title IS NOT excluded.title OR events.confirmed IS NOT excluded.confirmed " +
    "OR events.detail IS NOT excluded.detail"
  ).bind(date, securityId, title, source, detail ? JSON.stringify(detail) : null, createdAt, confirmed, time);
}

/** 종목의 분할 이력을 JSON으로 (securities s에 붙여 쓴다) */
export const SPLITS_COL =
  "(SELECT json_group_array(json_object('date', x.date, 'numerator', x.numerator, 'denominator', x.denominator)) " +
  "FROM security_splits x WHERE x.security_id = s.id) AS splits";

/** 재무 갱신 대상: 보유+관심 equity, 숨김 제외. */
export async function trackedEquities(env) {
  const { results } = await env.DB.prepare(
    "SELECT s.id, s.name, s.ticker, s.ysym, s.market, s.currency, s.financial_currency, s.adr_ratio, " +
    "s.financial_to_listing_rate, s.financial_rate_as_of, s.dart_corp_code, " + SPLITS_COL + " " +
    "FROM securities s WHERE s.archived_at IS NULL AND s.asset_class = 'equity' AND " +
    "(s.id IN (SELECT security_id FROM positions) OR s.id IN (SELECT security_id FROM watchlist)) ORDER BY s.id"
  ).all();
  return results;
}

export function parseRaw(row) {
  if (!row) return row;
  try { return { ...row, raw: row.raw ? JSON.parse(row.raw) : null }; }
  catch { return { ...row, raw: null }; }
}
