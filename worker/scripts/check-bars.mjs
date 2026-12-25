// 최근 14일 일봉의 시가·고가·저가가 0으로 덮였는지 본다 (장 시작 무렵 야후가 0을 주던 버그의 재발 감시, 2026-12-25 수정).
// 맥 미니 dart-sync.sh가 매시 :10에 부른다. 장이 닫힌 뒤엔 시세 대조가 봉을 되돌려 놓으므로 장중에 봐야 한다.
// 읽기만 하고 고치지 않는다. 그날의 확인 기록은 meta 'check:bars', 0이 처음 보이면 종료 코드 1 → 알림.
//
//   node scripts/check-bars.mjs [--local] [--dry]

import { nextBarCheck } from "./lib-bar-check.mjs";
import { d1, dry, reportStmt, runSql } from "./lib-local.mjs";

const kst = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 19) + "+09:00";
const at = kst(Date.now());
const since = kst(Date.now() - 14 * 86400e3).slice(0, 10);
const from = "FROM securities s JOIN prices p ON p.security_id = s.id ";

let result;
try {
  const zero = d1("SELECT s.ticker, p.date " + from + "AND p.date >= '" + since + "' WHERE s.archived_at IS NULL AND (p.open <= 0 OR p.high <= 0 OR p.low <= 0) ORDER BY p.date, s.ticker");
  const kr = d1("SELECT COUNT(*) AS n " + from + "AND p.date = '" + at.slice(0, 10) + "' WHERE s.archived_at IS NULL AND s.market = 'KR' AND s.asset_class = 'equity'")[0].n;
  const prev = d1("SELECT value FROM meta WHERE key = 'check:bars'")[0]?.value;
  result = nextBarCheck(prev ? JSON.parse(prev) : null, zero, kr, at);
  runSql("check-bars", [reportStmt("check:bars", result.report)]);
} catch (e) {
  // D1에 잠깐 못 닿은 것까지 매시 알리지 않는다. 오래 막히면 dart·sec 동기화가 알린다
  console.error("일봉 확인을 못 했습니다: " + e.message);
  process.exit(0);
}
const { report, alert } = result;
const last = report.checks[report.checks.length - 1];
console.log("일봉 확인 " + at + (dry ? " (시험 실행)" : "") + ": 0인 봉 " + last.zero + "개, 오늘 한국 종목 봉 " + last.kr_today + "개");
if (alert) {
  console.error("시가·고가·저가가 0인 일봉: " + report.zero.map((z) => z.ticker + " " + z.date).join(", "));
  process.exit(1);
}
