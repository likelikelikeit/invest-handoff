// 일봉 저장·보유 스냅샷. D1 무료 플랜은 호출 1번에 쿼리 50개(batch 안의 문장도 각각 셈)라
// 종목 하나의 이력 전체를 JSON 파라미터 하나로 넘겨 json_each로 한 쿼리에 넣는다.

// 새 값이 비어 있으면(null) 있던 값을 지키고, 달라진 칸이 있을 때만 쓴다
const BAR_COLS = ["open", "high", "low", "close", "volume", "adj_close"];
const keep = (c) => "COALESCE(excluded." + c + ", prices." + c + ")";
const CHANGED = BAR_COLS.map((c) => "prices." + c + " IS NOT " + keep(c)).join(" OR ");

/**
 * 여러 종목의 오늘 봉을 한 문장으로 (장중 5분 크론). bars = [{security_id, date, open, high, low, close, volume}]
 * 종목 수와 상관없이 D1 문장 1개. adj_close는 처음 넣을 때 close로 두고, 이후 일봉 이력이 정확한 값으로 고친다.
 */
export function upsertBarsStmt(env, bars) {
  const packed = JSON.stringify(bars.map((b) => [b.security_id, b.date, b.open, b.high, b.low, b.close, b.volume]));
  return env.DB.prepare(
    "INSERT INTO prices (security_id, date, open, high, low, close, volume, adj_close) " +
    "SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), " +
    "json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[5]') " +
    "FROM json_each(?1) WHERE true " +
    "ON CONFLICT(security_id, date) DO UPDATE SET open = excluded.open, high = excluded.high, low = excluded.low, " +
    "close = excluded.close, volume = COALESCE(excluded.volume,prices.volume) " +
    "WHERE prices.open IS NOT excluded.open OR prices.high IS NOT excluded.high OR prices.low IS NOT excluded.low " +
    "OR prices.close IS NOT excluded.close OR prices.volume IS NOT COALESCE(excluded.volume,prices.volume)"
  ).bind(packed);
}

/** rows(parseChart 결과) → prices upsert 문 하나 */
export function upsertPricesStmt(env, securityId, rows) {
  const packed = JSON.stringify(rows.map((r) => [r.date, r.open, r.high, r.low, r.close, r.volume, r.adj_close]));
  return env.DB.prepare(
    "INSERT INTO prices (security_id, date, open, high, low, close, volume, adj_close) " +
    "SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), " +
    "json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]') " +
    "FROM json_each(?2) WHERE true " +
    "ON CONFLICT(security_id, date) DO UPDATE SET " + BAR_COLS.map((c) => c + " = " + keep(c)).join(", ") + " " +
    // 같은 값이면 쓰지 않는다(D1 쓰기 한도). 5분 크론이 같은 봉을 계속 받아도 바뀐 것만 쓴다.
    "WHERE " + CHANGED
  ).bind(securityId, packed);
}

/** 크론이 시세를 챙기는 종목: 보유 + 관심 + 지수·환율. 숨긴 종목은 뺀다. */
// D1 무료 플랜은 읽은 행 수도 하루 500만 행 한도다. 5분 틱이 하루 288번 부르므로 이력 전체를 세지 않는다:
// n은 BACKFILL_MIN_ROWS까지만 세고(넘으면 충분), last는 기본키(security_id, date)로 한 행만 읽는다.
// light면 둘 다 빼고 종목 목록만 (장중 시세용).
export async function trackedSecurities(env, { light = false } = {}) {
  const { results } = await env.DB.prepare(
    "SELECT s.id, s.ysym, s.market, s.currency, s.asset_class, s.splits_seeded_at" +
    (light ? " " : ", (SELECT COUNT(*) FROM (SELECT 1 FROM prices p WHERE p.security_id = s.id LIMIT " + BACKFILL_MIN_ROWS + ")) AS n, " +
      "(SELECT MAX(date) FROM prices p WHERE p.security_id = s.id) AS last ") +
    "FROM securities s WHERE s.archived_at IS NULL AND (s.asset_class IN ('index', 'fx', 'commodity') " +
    "OR s.id IN (SELECT security_id FROM positions) OR s.id IN (SELECT security_id FROM watchlist)) ORDER BY s.id"
  ).all();
  return results;
}

/** 이력이 이만큼 안 되면 백필 대상 (5년 ≈ 1,250거래일, 막 상장한 종목도 있으니 넉넉히) */
export const BACKFILL_MIN_ROWS = 200;

/**
 * 보유 스냅샷 (SPEC §3.2 position_snapshots). date 이하의 가장 최근 종가와 환율로 원화 평가액을 얼린다.
 * market: 'KR' | 'US' | 'ALL'. 쿼리 하나.
 */
export function snapshotStmt(env, date, market) {
  return env.DB.prepare(
    "INSERT INTO position_snapshots (date, security_id, qty, price, fx_usdkrw, value_krw) " +
    "SELECT ?1, p.security_id, p.qty, px.close, fx.close, " +
    "p.qty * px.close * (CASE s.currency WHEN 'USD' THEN fx.close ELSE 1 END) " +
    "FROM positions p JOIN securities s ON s.id = p.security_id " +
    "JOIN prices px ON px.security_id = p.security_id " +
    "AND px.date = (SELECT MAX(date) FROM prices WHERE security_id = p.security_id AND date <= ?1) " +
    "LEFT JOIN (SELECT close FROM prices WHERE security_id = (SELECT id FROM securities WHERE ysym = 'KRW=X') " +
    "AND date <= ?1 ORDER BY date DESC LIMIT 1) fx ON 1 = 1 " +
    "WHERE (?2 = 'ALL' OR s.market = ?2) AND (s.currency <> 'USD' OR fx.close IS NOT NULL) " +
    "ON CONFLICT(date, security_id) DO UPDATE SET qty = excluded.qty, price = excluded.price, " +
    "fx_usdkrw = excluded.fx_usdkrw, value_krw = excluded.value_krw"
  ).bind(date, market);
}

/** 'YYYY-MM-DD' 기준 range 시작일 */
export function rangeStart(range, today) {
  const d = new Date(today + "T00:00:00Z");
  const years = { "1m": 1 / 12, "3m": 0.25, "1y": 1, "3y": 3, "5y": 5, "10y": 10, max: 100 }[range];
  if (years == null) return null;
  const days = Math.round(years * 365.25);
  return new Date(d.getTime() - days * 86400000).toISOString().slice(0, 10);
}
