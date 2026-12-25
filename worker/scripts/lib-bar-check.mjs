/**
 * 이번 확인을 그날 기록에 덧붙인다. 알림은 그날 0이 처음 보였을 때 한 번만(매시 같은 알림이 오지 않게).
 * at은 '2026-12-28T10:10:05+09:00' 꼴의 KST.
 */
export function nextBarCheck(prev, zero, krToday, at) {
  const day = at.slice(0, 10);
  const before = prev?.day === day ? prev.checks : [];
  const alert = zero.length > 0 && !before.some((c) => c.zero > 0);
  return { alert, report: { at, day, checks: [...before, { t: at.slice(11, 16), zero: zero.length, kr_today: krToday }], zero: zero.slice(0, 20) } };
}
