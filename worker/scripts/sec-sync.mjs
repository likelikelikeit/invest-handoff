// 미국 종목 분기 재무를 SEC EDGAR에서 받는다 (매출·영업이익·순이익·EPS·BPS·희석 주식 수).
// 야후가 2026-12부터 분기 매출·EPS·주식 수를 거의 주지 않아서, 맥 미니가 매일 한 번 돌린다(launchd/dart-sync.sh).
// 새 미국 종목을 추가했을 때 손으로 돌려도 된다. 과거 이력까지 한 번에 들어간다.
//
//   node scripts/sec-sync.mjs [--local] [--dry] [--scheduled]
//
// SEC 정책상 User-Agent에 이름과 이메일이 필요하다. 저장소에 넣지 않고 환경변수 SEC_USER_AGENT로만 받는다.
// 야후 행은 비어 있는 칸만 채우고, SEC 행은 정정 공시까지 새 값으로 고친다. 바뀐 게 없으면 쓰지 않는다.
// 주당 값은 야후 분할 이력으로 '제출일 뒤의 분할'만큼 나눠 오늘 단위로 맞춘다. EBITDA·순차입금은 받지 않는다(야후 몫).
// 해외 기업(20-F: TSM·NVO 등)과 ETF는 대상이 아니다. 실행 기록은 meta 'cron:sec'.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { SEC_CONCEPTS, quartersFromConcepts, secFinancialRows, secUpsertStmt } from "../src/sources/sec.js";
import { dartSyncSlot } from "./lib-dart-schedule.mjs";
import { d1, dry, reportStmt, runSql, sleep, sqlEnv, where } from "./lib-local.mjs";

const stateFile = resolve(homedir(), ".local", "state", "invest-handoff", "sec-sync-day");
const slot = dartSyncSlot(); // KST 08:10 이후 그날 처음 한 번
const day = slot ? slot.slice(0, 10) : null;
if (process.argv.includes("--scheduled")) {
  const last = existsSync(stateFile) ? readFileSync(stateFile, "utf8").trim() : "";
  if (!day || day === last) process.exit(0);
}

const UA = process.env.SEC_USER_AGENT;
if (!UA || !/@/.test(UA)) {
  console.error('SEC_USER_AGENT가 없습니다. ~/.invest-handoff.env에 SEC_USER_AGENT="이름 이메일" 줄을 넣어 주세요 (SEC 정책).');
  process.exit(1);
}
const YUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// 야후 분할 이력 → [{date, ratio}]. 야후는 Node fetch를 거르므로 curl (backfill.mjs와 같은 이유).
function yahooSplits(ysym) {
  const body = execFileSync("curl", ["-s", "-f", "-m", "20", "-H", "User-Agent: " + YUA,
    "https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(ysym) + "?range=max&interval=3mo&events=split"],
    { encoding: "utf8", maxBuffer: 32 << 20 });
  const ev = JSON.parse(body)?.chart?.result?.[0]?.events?.splits || {};
  return Object.values(ev).map((x) => ({ date: new Date(x.date * 1000).toISOString().slice(0, 10), ratio: x.numerator / x.denominator }))
    .filter((x) => x.ratio > 0 && x.ratio !== 1);
}

async function sec(url) {
  await sleep(150); // SEC 한도(초당 10회) 안쪽
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("SEC " + res.status);
  return res.json();
}

const at = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19) + "+09:00";
console.log("── sec-sync 시작 " + at + " ──");
const secs = d1(
  "SELECT s.id, s.ticker, s.ysym, s.currency FROM securities s WHERE s.archived_at IS NULL AND s.market = 'US' AND s.asset_class = 'equity' " +
  "AND (s.id IN (SELECT security_id FROM positions) OR s.id IN (SELECT security_id FROM watchlist)) ORDER BY s.id"
);
const tickers = Object.values(await sec("https://www.sec.gov/files/company_tickers.json"));
console.log("미국 종목 " + secs.length + "개 (" + where + (dry ? ", 시험 실행" : "") + ")");

const stmts = [];
const errors = [];
const skipped = [];
let done = 0;
for (const s of secs) {
  const hit = tickers.find((t) => t.ticker === s.ticker);
  if (!hit) { skipped.push(s.ticker); continue; }
  const cik = String(hit.cik_str).padStart(10, "0");
  try {
    const splits = yahooSplits(s.ysym);
    const byField = {};
    for (const [field, spec] of Object.entries(SEC_CONCEPTS)) {
      const responses = {};
      for (const tag of spec.tags) {
        responses[tag] = await sec("https://data.sec.gov/api/xbrl/companyconcept/CIK" + cik + "/us-gaap/" + tag + ".json");
      }
      byField[field] = quartersFromConcepts(responses, spec, splits);
    }
    const rows = secFinancialRows(byField);
    if (!rows.length) { skipped.push(s.ticker); continue; }
    stmts.push(secUpsertStmt(sqlEnv, s.id, s.currency, rows, at));
    done++;
    const last = rows[rows.length - 1];
    console.log("  " + s.ticker + " " + rows.length + "분기, 최신 " + last.period_end + " EPS " + last.eps?.toFixed(2));
  } catch (e) {
    errors.push(s.ticker + ": " + e.message);
  }
}
if (skipped.length) console.log("  대상 아님(20-F 해외 기업·ETF): " + skipped.join(", "));
if (errors.length) console.log("  오류: " + errors.join(" / "));

stmts.push(reportStmt("cron:sec", { at, stocks: secs.length, updated: done, skipped, errors }));
const wrote = runSql("sec-sync", stmts);
if (!done) throw new Error("SEC 재무를 한 종목도 받지 못했습니다: " + (errors[0] || "대상 없음"));
if (wrote && day && where === "--remote") {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, day + "\n");
}
