// 시세 대조 순환 (SPEC §7.3). 5분 틱이 장이 닫힌 시간에 부른다. 종목마다 하루 한 번, 야후 일봉 이력 3개월을 다시 받아
//   1) 저장된 봉과 다르면 고친다 (장중 묶음 시세의 빈 값·정산가 차이가 남지 않게)
//   2) 새 주식 분할이 있으면 10년치를 다시 받고 보유 수량·평단·스냅샷·주당 재무·의견 목표가를 새 단위로 맞춘다 (lib/splits.js)
// 분할 전 과거 시세와 수량이 그대로 남던 문제 때문에 넣었다 (2026-12-25).

import { historyFull, splitHistory } from "../sources/yahoo.js";
import { trackedSecurities, upsertPricesStmt } from "../lib/prices.js";
import { applySplitStmts } from "../lib/splits.js";
import { nowIso, todayKst } from "../lib/time.js";
import { meter } from "../lib/budget.js";

const PER_TICK = 8; // CPU 한도(호출당 10ms) 때문에 나눠서

export async function rotateHistory(env, now = new Date(), m = null) {
  const own = !m;
  m ||= meter(env);
  try {
    return await rotate(env, now, m);
  } finally {
    if (own) m.restore();
  }
}

async function rotate(env, now, m) {
  const today = todayKst(now);
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'cron:hist'").first();
  let state = {};
  try { state = row ? JSON.parse(row.value) : {}; } catch { state = {}; }
  if (state.day === today && state.done) return state;
  if (state.day !== today) state = { day: today, cursor: 0, written: 0, splits: [], errors: [] };

  const all = await trackedSecurities(env, { light: true });
  let run = 0;
  while (state.cursor < all.length && run < PER_TICK && m.fetchLeft() > 6 && m.d1Left() > 18) {
    const sec = all[state.cursor];
    try {
      const r = await reconcile(env, sec, now);
      state.written += r.written;
      state.splits.push(...r.splits);
    } catch (e) {
      state.errors.push(sec.ysym + ": " + String(e?.message || e));
    }
    state.cursor++;
    run++;
  }
  if (!run && state.cursor < all.length) return { ...state, done: false };
  const report = { ...state, at: nowIso(now), total: all.length, done: state.cursor >= all.length, errors: state.errors.slice(-20) };
  await env.DB.prepare(
    "INSERT INTO meta (key, value, updated_at) VALUES ('cron:hist', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
  ).bind(JSON.stringify(report), report.at).run();
  return report;
}

/** 과거 분할 이력을 한 번 채운다. 시세·보유는 이미 그 뒤의 단위라 기록만 하고 적용하지 않는다. */
async function seedSplits(env, sec, now) {
  const at = nowIso(now);
  const all = await splitHistory(sec.ysym);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO security_splits (security_id, date, numerator, denominator, detected_at, qty_adjusted) " +
      "SELECT ?1, json_extract(value,'$.date'), json_extract(value,'$.numerator'), json_extract(value,'$.denominator'), ?3, 0 " +
      "FROM json_each(?2) WHERE true ON CONFLICT(security_id, date) DO NOTHING"
    ).bind(sec.id, JSON.stringify(all), at),
    env.DB.prepare("UPDATE securities SET splits_seeded_at = ?2 WHERE id = ?1").bind(sec.id, at),
  ]);
}

/** 한 종목: 3개월 대조, 새 분할이면 10년 다시 받기 + 단위 맞추기 */
export async function reconcile(env, sec, now = new Date()) {
  const recent = await historyFull(sec.ysym, "3mo");
  let fresh = [];
  if (recent.splits.length && sec.asset_class === "equity") {
    const { results } = await env.DB.prepare("SELECT date FROM security_splits WHERE security_id = ?1").bind(sec.id).all();
    const known = new Set(results.map((x) => x.date));
    fresh = recent.splits.filter((s) => !known.has(s.date)).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(0, 1); // 한 번에 하나
  }
  if (!fresh.length) {
    const r = await upsertPricesStmt(env, sec.id, recent.rows).run();
    // 최근 석 달 분할을 다 적용한 뒤에 과거 이력을 채운다. 먼저 채우면 새 분할이 '이미 적용한 것'이 돼 버린다.
    if (sec.market === "US" && sec.asset_class === "equity" && !sec.splits_seeded_at) await seedSplits(env, sec, now);
    return { written: r.meta.changes, splits: [] };
  }
  const split = fresh[0];
  const [full, position] = [
    await historyFull(sec.ysym, "10y"),
    await env.DB.prepare("SELECT qty, avg_price, updated_at FROM positions WHERE security_id = ?1").bind(sec.id).first(),
  ];
  const res = await env.DB.batch([
    upsertPricesStmt(env, sec.id, full.rows),
    ...applySplitStmts(env, sec.id, split, position, nowIso(now), sec.market),
  ]);
  if (sec.market === "KR") throw new Error("분할 " + split.date + " 적용함. DART 주당 재무(EPS)는 옛 단위라 확인 필요");
  return { written: res[0].meta?.changes || 0, splits: [sec.ysym + " " + split.numerator + ":" + split.denominator + " (" + split.date + ")"] };
}
