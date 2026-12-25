// 주식 분할·병합 (SPEC §7.3). 야후 일봉 이력은 분할 뒤 과거 가격을 전부 새 단위로 바꿔 준다.
// 우리 DB도 같은 단위로 맞춘다: 과거 시세(10년 다시 받기), 보유 수량·평단, 분할 뒤 스냅샷, 주당 재무(EPS·BPS).
// 투자의견의 목표가·기록 당시 가격도 환산한다(사용자 결정 2026-12-25: 판단이 아니라 단위만 바꾸는 것이라
// "의견은 덮어쓰지 않는다"의 예외). 바꾼 비율은 views.split_factor에 남긴다. 글(결론·논리)은 그대로 둔다.

/** period_end 뒤에 일어난 분할을 모두 곱한 비율 (8:1이면 8) */
export function splitFactorAfter(splits, date) {
  return (splits || []).reduce((f, s) => (s.date > date ? f * (s.numerator / s.denominator) : f), 1);
}

/**
 * 야후 분기 재무의 주당 값을 지금 주식 단위로. 순수 함수.
 * 야후는 분할 뒤 한동안 분할 전 EPS·주식 수를 그대로 주다가 나중에 고친다. 그래서 무조건 나누지 않고,
 * 그 분기 주식 수가 지금 발행주식 수(sharesNow)와 비율만큼 차이 나는지 보고 아직 안 고쳐진 행만 바꾼다.
 */
export function adjustFinancialsForSplits(rows, splits, sharesNow = null) {
  if (!splits?.length) return rows;
  return rows.map((row) => {
    const f = splitFactorAfter(splits, row.period_end);
    if (f === 1) return row;
    if (row.shares_out > 0 && sharesNow > 0) {
      const gap = Math.log(sharesNow / row.shares_out);
      if (Math.abs(gap) < Math.abs(gap - Math.log(f))) return row; // 이미 지금 단위
    }
    const div = (v) => (typeof v === "number" ? v / f : v);
    return { ...row, eps: div(row.eps), bps: div(row.bps), shares_out: typeof row.shares_out === "number" ? row.shares_out * f : row.shares_out };
  });
}

/**
 * 새 분할 한 건을 적용하는 문장들. 한 batch(트랜잭션)로 돌린다. position = {qty, avg_price, updated_at} 또는 null.
 * 분할일 뒤에 사용자가 보유를 이미 고쳤으면 수량은 건드리지 않는다(두 번 곱하지 않게).
 */
export function applySplitStmts(env, securityId, split, position, at, market = "US") {
  const f = split.numerator / split.denominator;
  // 새 단위로 거래를 시작한 시각(KST). 미국 정규장은 서머타임이면 22:30, 아니면 23:30인데 이른 쪽을 쓴다.
  const start = split.date + (market === "KR" ? "T09:00:00+09:00" : "T22:30:00+09:00");
  const adjustQty = Boolean(position && Date.parse(position.updated_at) < Date.parse(start));
  const per = (expr) => expr + " / ?2";
  // 산출 근거 JSON: EPS·BPS·주당매출은 나누고, EV/EBITDA는 총액이라 주식 수를 곱한다
  const basis = (col) => "CASE WHEN json_valid(" + col + ") THEN json_replace(" + col + ", " +
    "'$.implied_target', json_extract(" + col + ", '$.implied_target') / ?2, " +
    "'$.shares', json_extract(" + col + ", '$.shares') * ?2, " +
    "'$.value', CASE WHEN json_extract(" + col + ", '$.metric') = 'ev_ebitda' THEN json_extract(" + col + ", '$.value') " +
    "ELSE json_extract(" + col + ", '$.value') / ?2 END) ELSE " + col + " END";
  const stmts = [
    env.DB.prepare(
      "INSERT INTO security_splits (security_id, date, numerator, denominator, detected_at, qty_adjusted) VALUES (?1, ?2, ?3, ?4, ?5, ?6)"
    ).bind(securityId, split.date, split.numerator, split.denominator, at, adjustQty ? 1 : 0),
    // 저장돼 있던 분기는 여기서 한 번 바꾼다. 야후가 나중에 옛 단위로 다시 주면 adjustFinancialsForSplits가 맡는다.
    // 국내(DART·네이버)는 맥 미니가 원본 단위로 다시 덮어써서 여기서 바꾸지 않는다 — 국내 분할은 EPS를 직접 확인한다.
    env.DB.prepare(
      "UPDATE financials SET eps = eps / ?3, bps = bps / ?3, shares_out = shares_out * ?3 WHERE security_id = ?1 AND source IN ('sec', 'yahoo') AND period_end < ?2"
    ).bind(securityId, split.date, f),
    env.DB.prepare(
      "UPDATE views SET target_price = " + per("target_price") + ", price_at = " + per("price_at") + ", " +
      "consensus_target_at = " + per("consensus_target_at") + ", price_at_horizon = " + per("price_at_horizon") + ", " +
      "valuation = " + basis("valuation") + ", split_factor = split_factor * ?2 " +
      "WHERE security_id = ?1 AND julianday(created_at) < julianday(?3)"
    ).bind(securityId, f, start),
    env.DB.prepare(
      "UPDATE coverage_suspensions SET price_at = price_at / ?2 WHERE security_id = ?1 AND julianday(created_at) < julianday(?3)"
    ).bind(securityId, f, start),
    env.DB.prepare(
      "UPDATE tech_calls SET price_at = price_at / ?2, price_1w = price_1w / ?2, price_1m = price_1m / ?2 " +
      "WHERE security_id = ?1 AND julianday(called_at) < julianday(?3)"
    ).bind(securityId, f, start),
    env.DB.prepare(
      "UPDATE scenarios SET implied_target = implied_target / ?2, assumptions = " + basis("assumptions") + " " +
      "WHERE security_id = ?1 AND julianday(updated_at) < julianday(?3)"
    ).bind(securityId, f, start),
  ];
  if (adjustQty) {
    stmts.push(
      env.DB.prepare(
        "INSERT INTO position_changes (security_id, detected_at, qty_before, qty_after, reason) VALUES (?1, ?2, ?3, ?4, 'split')"
      ).bind(securityId, at, position.qty, position.qty * f),
      env.DB.prepare(
        "UPDATE positions SET qty = qty * ?2, avg_price = avg_price / ?2, updated_at = ?3 WHERE security_id = ?1"
      ).bind(securityId, f, at),
      // 분할일부터 지금까지 옛 수량으로 찍힌 스냅샷
      env.DB.prepare(
        "UPDATE position_snapshots SET qty = qty * ?4, value_krw = value_krw * ?4 WHERE security_id = ?1 AND date >= ?2 AND qty = ?3"
      ).bind(securityId, split.date, position.qty, f),
    );
  }
  return stmts;
}
