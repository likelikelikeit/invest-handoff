// 미국 종목 분기 재무를 SEC EDGAR에서 받는다 (매출·영업이익·순이익·EPS·BPS·희석 주식 수).
// 야후가 2026-12부터 분기 매출·EPS·주식 수를 거의 주지 않아서, 맥 미니가 매일 한 번 돌린다(launchd/dart-sync.sh).
// 새 미국 종목을 추가했을 때 손으로 돌려도 된다. 과거 이력까지 한 번에 들어간다.
//
//   node scripts/sec-sync.mjs [--local] [--dry] [--scheduled]
//
// SEC 정책상 User-Agent에 이름과 이메일이 필요하다. 저장소에 넣지 않고 환경변수 SEC_USER_AGENT로만 받는다.
// 야후 행은 비어 있는 칸만 채우고, SEC 행은 정정 공시까지 새 값으로 고친다. 바뀐 게 없으면 쓰지 않는다.
// 주당 값은 DB의 분할 이력(security_splits, Worker의 시세 대조가 채운다)으로 '제출일 뒤의 분할'만큼 나눠 오늘 단위로 맞춘다.
// 이 스크립트는 야후를 부르지 않는다(맥 미니에서 429). 분할 이력이 아직 없는 종목은 건너뛰고 다음에 받는다.
// EBITDA·순차입금은 받지 않는다(야후 몫).
// 해외 기업(20-F: TSM·NVO 등)과 ETF는 대상이 아니다. 실행 기록은 meta 'cron:sec'.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { SEC_CONCEPTS, quartersFromConcepts, secFinancialRows, secUpsertStmt } from "../src/sources/sec.js";
import { SPLITS_COL } from "../src/lib/fundamentals.js";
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
  "SELECT s.id, s.ticker, s.currency, s.splits_seeded_at, " + SPLITS_COL + " FROM securities s WHERE s.archived_at IS NULL AND s.market = 'US' AND s.asset_class = 'equity' " +
  "AND (s.id IN (SELECT security_id FROM positions) OR s.id IN (SELECT security_id FROM watchlist)) ORDER BY s.id"
);
const tickers = Object.values(await sec("https://www.sec.gov/files/company_tickers.json"));
console.log("미국 종목 " + secs.length + "개 (" + where + (dry ? ", 시험 실행" : "") + ")");

const stmts = [];
const errors = [];
const skipped = [];
const waiting = [];
let done = 0;
for (const s of secs) {
  const hit = tickers.find((t) => t.ticker === s.ticker);
  if (!hit) { skipped.push(s.ticker); continue; }
  if (!s.splits_seeded_at) { waiting.push(s.ticker); continue; }
  const cik = String(hit.cik_str).padStart(10, "0");
  try {
    const splits = JSON.parse(s.splits || "[]").map((x) => ({ date: x.date, ratio: x.numerator / x.denominator }));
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
if (waiting.length) console.log("  분할 이력 대기(다음 실행 때 받음): " + waiting.join(", "));
if (errors.length) console.log("  오류: " + errors.join(" / "));

stmts.push(reportStmt("cron:sec", { at, stocks: secs.length, updated: done, skipped, waiting, errors }));
const wrote = runSql("sec-sync", stmts);
if (!done && errors.length) throw new Error("SEC 재무를 한 종목도 받지 못했습니다: " + errors[0]);
if (wrote && done && day && where === "--remote") {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, day + "\n");
}
