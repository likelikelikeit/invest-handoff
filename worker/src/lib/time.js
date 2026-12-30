// 시각은 ISO 8601 + KST 오프셋, 초 단위까지 (SPEC §3.2 views.created_at 규칙을 전체에 쓴다).

const KST_MS = 9 * 60 * 60 * 1000;

export function nowIso(d = new Date()) {
  return new Date(d.getTime() + KST_MS).toISOString().slice(0, 19) + "+09:00";
}

/** KST 기준 'YYYY-MM-DD' */
export function todayKst(d = new Date()) {
  return new Date(d.getTime() + KST_MS).toISOString().slice(0, 10);
}

// 같은 초에 두 번 저장해도 다음 편집에서 이전 버전을 구분한다.
export function nextEdit(previous) {
  return nowIso(new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1000)));
}

export function isDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d\d-\d\d$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return Number.isFinite(+d) && d.toISOString().slice(0,10) === s;
}
