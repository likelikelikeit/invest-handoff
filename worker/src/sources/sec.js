// SEC EDGAR XBRL(companyconcept) → 분기 재무. 공식·무료·키 없음. 미국 상장사(10-Q/10-K 제출사)만.
// 해외 기업(20-F: TSMC·노보 등)과 ETF는 대상이 아니다.
// 응답이 커서 Worker(CPU 10ms)에서 부르지 않고 맥 미니의 scripts/sec-sync.mjs가 매일 한 번 받는다. SEC 정책상 User-Agent에 연락처가 필요하다(코드에 넣지 않는다).

export const SEC_CONCEPTS = {
  eps: { unit: "USD/shares", tags: ["EarningsPerShareDiluted", "EarningsPerShareBasic"] },
  revenue: { unit: "USD", tags: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet"] },
  net_income: { unit: "USD", tags: ["NetIncomeLoss"] },
  operating_income: { unit: "USD", tags: ["OperatingIncomeLoss"] },
  // 가중평균이라 4분기는 '연간×4 − 세 분기'로 파생한다
  shares_out: { unit: "shares", tags: ["WeightedAverageNumberOfDilutedSharesOutstanding"], average: true },
  equity: { unit: "USD", tags: ["StockholdersEquity"], instant: true }, // 분기 말 잔액 → BPS 계산용
  // 지배주주 몫을 따로 안 올리는 회사용 (AVGO 순이익·자본, UNH 자본). secFinancialRows가 비지배지분을 보고 쓴다
  profit_loss: { unit: "USD", tags: ["ProfitLoss"] },
  equity_total: { unit: "USD", tags: ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"], instant: true },
  minority: { unit: "USD", tags: ["MinorityInterest"], instant: true },
};

/** 정기보고서(10-K·10-Q와 그 정정)만 쓴다. 주총 자료(DEF 14A)는 같은 태그에 다른 정의의 값을 올린다(TSLA 순이익). */
const periodic = (f) => !f.form || /^10-[KQ]/.test(f.form);

const DAY = 86400000;
const days = (f) => (Date.parse(f.end) - Date.parse(f.start)) / DAY;

/**
 * 회계일(예: 7/26, 1/28)을 가장 가까운 월말로. 야후·네이버 분기 말과 맞추기 위해서다.
 * 15일 이하면 전달 말, 16일 이상이면 그달 말.
 */
export function nearestMonthEnd(date) {
  const d = new Date(date + "T00:00:00Z");
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + (d.getUTCDate() <= 15 ? 0 : 1);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * 주식분할 보정 계수: 제출일 뒤에 일어난 분할 비율의 곱. SEC의 주당 값은 제출 당시 주식 기준이라
 * 오늘(분할 반영된 야후 주가) 기준으로 맞추려면 이 계수로 나눈다. splits = [{ date: 'YYYY-MM-DD', ratio }].
 */
export function splitFactor(filed, splits) {
  return (splits || []).filter((x) => x.date > String(filed)).reduce((p, x) => p * x.ratio, 1);
}

/**
 * companyconcept 응답의 한 단위 사실들 → { 'YYYY-MM-DD'(월말): 값 } 분기값.
 * perShare면(EPS) 각 사실을 제출일 기준으로 분할 보정한 뒤 쓴다(4분기 파생 전에).
 * 분기 = 기간 80~100일 사실. 같은 분기가 여러 번 나오면 가장 늦게 제출된 것(정정 반영).
 * 4분기는 보통 따로 없으므로 연간(350~380일) − 그 회계연도 안의 세 분기로 파생한다.
 */
export function quarterlyFromFacts(facts, { splits = [], perShare = false, average = false } = {}) {
  const latest = (list) => {
    const by = new Map();
    for (const f of list) {
      const k = f.start + "/" + f.end;
      const old = by.get(k);
      if (!old || String(f.filed) > String(old.filed)) by.set(k, f);
    }
    return [...by.values()];
  };
  const valid = (facts || []).filter((f) => periodic(f) && f.start && f.end && Number.isFinite(f.val))
    // 주식 수를 천 주 단위로 잘못 올린 옛 보고서가 있다(NVDA 2009~2011). 희석 주식 100만 주 미만인 대상 종목은 없다
    .map((f) => (average && f.val > 0 && f.val < 1e6 ? { ...f, val: f.val * 1000 } : f))
    .map((f) => (perShare ? { ...f, val: f.val / splitFactor(f.filed, splits) } : average ? { ...f, val: f.val * splitFactor(f.filed, splits) } : f));
  const quarters = latest(valid.filter((f) => days(f) >= 80 && days(f) <= 100));
  const years = latest(valid.filter((f) => days(f) >= 350 && days(f) <= 380));
  const out = new Map();
  for (const q of quarters) out.set(nearestMonthEnd(q.end), q.val);
  for (const fy of years) {
    const key = nearestMonthEnd(fy.end);
    if (out.has(key)) continue;
    const inside = quarters.filter((q) => q.start >= fy.start && q.end <= fy.end && q.end !== fy.end);
    // 같은 분기가 시작일만 달리 두 번 있을 수 있어 월말 기준으로 하나씩만
    const uniq = new Map(inside.map((q) => [nearestMonthEnd(q.end), q.val]));
    if (uniq.size !== 3) continue;
    // 주 단위 결산은 53번째 주가 어느 분기에 들었는지 실제 기간으로 계산한다.
    const duration = days(fy) + 1;
    if (average && duration % 7 === 0) {
      const periods = [...new Map(inside.map(q => [nearestMonthEnd(q.end), q])).values()];
      const remaining = duration - periods.reduce((n, q) => n + days(q) + 1, 0);
      if (remaining >= 80 && remaining <= 101) {
        const used = periods.reduce((n, q) => n + q.val * (days(q) + 1), 0);
        out.set(key, (fy.val * duration - used) / remaining);
      }
    } else {
      out.set(key, fy.val * (average ? 4 : 1) - [...uniq.values()].reduce((s, v) => s + v, 0));
    }
  }
  return out;
}

/** 첫 번째로 데이터가 있는 태그의 사실들 */
export function pickFacts(conceptResponses, spec) {
  for (const tag of spec.tags) {
    const facts = conceptResponses[tag]?.units?.[spec.unit];
    if (facts && facts.length) return facts;
  }
  return [];
}

/** 분기 말 잔액(자본 등) 사실 → { 월말: 값 }. 같은 날이 여러 번 나오면 가장 늦게 제출된 것. */
export function instantsFromFacts(facts) {
  const by = new Map();
  for (const f of facts || []) {
    if (!periodic(f) || f.start || !f.end || !Number.isFinite(f.val)) continue;
    const old = by.get(f.end);
    if (!old || String(f.filed) > String(old.filed)) by.set(f.end, f);
  }
  return new Map([...by.values()].map((f) => [nearestMonthEnd(f.end), f.val]));
}

/**
 * 한 항목의 태그별 응답 → { 월말: 값 }. 회사가 중간에 태그를 바꾸면(매출이 흔하다) 앞 태그에 없는 분기를 뒤 태그로 채운다.
 * EPS는 희석·기본을 섞지 않게, 데이터가 있는 첫 태그만 쓴다.
 */
export function quartersFromConcepts(responses, spec, splits = []) {
  const perShare = spec.unit === "USD/shares";
  const read = (facts) => (spec.instant ? instantsFromFacts(facts) : quarterlyFromFacts(facts, { splits, perShare, average: spec.average }));
  const out = new Map();
  for (const tag of spec.tags) {
    const m = read(responses[tag]?.units?.[spec.unit]);
    for (const [k, v] of m) if (!out.has(k)) out.set(k, v);
    if (perShare && m.size) break;
  }
  return out;
}

/**
 * SEC 행 저장 문장. 이미 야후 행이 있으면 빈 칸만 채우고(야후 값은 그대로), SEC 행이면 새 값으로 고친다.
 * 달라진 게 없으면 쓰지 않는다. 매일 돌아도 D1 쓰기가 거의 없다.
 */
export function secUpsertStmt(env, securityId, currency, rows, at) {
  const cols = ["revenue", "operating_income", "net_income", "eps", "bps", "shares_out"];
  const merged = (c) => "CASE WHEN financials.source = 'sec' THEN COALESCE(excluded." + c + ", financials." + c + ") " +
    "ELSE COALESCE(financials." + c + ", excluded." + c + ") END";
  // 0.1% 안쪽 차이는 같은 값으로 본다 (분할 보정·BPS 나눗셈의 끝자리)
  const differs = (c) => "(financials." + c + " IS NULL AND excluded." + c + " IS NOT NULL) OR (financials.source = 'sec' AND " +
    "ABS(financials." + c + " - excluded." + c + ") > ABS(financials." + c + ") * 0.001)";
  return env.DB.prepare(
    "INSERT INTO financials (security_id, period_end, period_type, " + cols.join(", ") + ", source, fetched_at, currency, source_currency, adr_ratio, fx_rate, balance_fx_rate) " +
    "SELECT ?1, json_extract(value,'$[0]'), 'Q', " + cols.map((_, i) => "json_extract(value,'$[" + (i + 1) + "]')").join(", ") + ", 'sec', ?3, ?4, ?4, 1, 1, 1 " +
    "FROM json_each(?2) WHERE true ON CONFLICT(security_id, period_end, period_type) DO UPDATE SET " +
    cols.map((c) => c + " = " + merged(c)).join(", ") + ", fetched_at = excluded.fetched_at " +
    "WHERE financials.source IN ('sec', 'yahoo') AND financials.currency = excluded.currency AND (" + cols.map(differs).join(" OR ") + ")"
  ).bind(securityId, JSON.stringify(rows.map((r) => [r.period_end, ...cols.map((c) => r[c] ?? null)])), at, currency);
}

/** 그 분기 말의 비지배지분. 안 적힌 분기는 직전 값이 0이거나 적힌 적이 없으면 0, 있던 회사면 모름(null). */
function minorityAt(minority, date) {
  if (minority?.has(date)) return minority.get(date);
  const before = [...(minority?.keys() || [])].filter((d) => d < date).sort().pop();
  return !before || minority.get(before) === 0 ? 0 : null;
}

/** 항목별 분기값을 financials 행으로 합친다. EPS가 있는 분기만. 순이익·자본은 지배주주 몫. */
export function secFinancialRows(byField) {
  const eps = byField.eps || new Map();
  const netIncome = (d) => byField.net_income?.get(d) ?? (minorityAt(byField.minority, d) === 0 ? byField.profit_loss?.get(d) : null) ?? null;
  const equity = (d) => {
    const own = byField.equity?.get(d);
    if (own != null) return own;
    const total = byField.equity_total?.get(d);
    const minority = minorityAt(byField.minority, d);
    return total != null && minority != null ? total - minority : null;
  };
  const rows = [];
  for (const [period_end, v] of [...eps.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    rows.push({
      period_end, period_type: "Q", source: "sec", eps: v,
      revenue: byField.revenue?.get(period_end) ?? null,
      net_income: netIncome(period_end),
      operating_income: byField.operating_income?.get(period_end) ?? null,
      shares_out: byField.shares_out?.get(period_end) ?? null,
      bps: equity(period_end) != null && byField.shares_out?.get(period_end) > 0
        ? equity(period_end) / byField.shares_out.get(period_end) : null,
    });
  }
  return rows;
}
