// /portfolio — 현재 보유(positions)와 현금.

import { json, HttpError, readJson } from "../lib/http.js";
import { nowIso, nextEdit } from "../lib/time.js";
import { pickFields, securityOut } from "./securities.js";

const SOURCES = ["screenshot", "manual", "sim"];

function positionFields(body) {
  const qty = Number(body.qty);
  const avg = Number(body.avg_price);
  if (!Number.isFinite(qty) || !(qty > 0)) throw new HttpError(400, "qty는 0보다 커야 합니다");
  if (!String(body.avg_price ?? "").trim() || !Number.isFinite(avg) || !(avg >= 0)) throw new HttpError(400, "avg_price는 0 이상의 숫자여야 합니다");
  if (body.avg_ccy != null && !["KRW", "USD"].includes(body.avg_ccy)) {
    throw new HttpError(400, "avg_ccy는 KRW | USD 중 하나여야 합니다");
  }
  if (body.source != null && !SOURCES.includes(body.source)) {
    throw new HttpError(400, "source는 " + SOURCES.join(" | ") + " 중 하나여야 합니다");
  }
  return { qty, avg_price: avg, avg_ccy: body.avg_ccy || null, source: body.source || "manual" };
}

export async function getPortfolio(request, env, headers) {
  const [pos, cash] = await env.DB.batch([
    env.DB.prepare(
      "SELECT p.security_id, p.qty, p.avg_price, p.avg_ccy, p.source, p.updated_at AS position_updated_at, s.* " +
      "FROM positions p JOIN securities s ON s.id = p.security_id ORDER BY s.name"
    ),
    env.DB.prepare("SELECT * FROM cash ORDER BY currency"),
  ]);
  const positions = pos.results.map((r) => {
    const { security_id, qty, avg_price, avg_ccy, source, position_updated_at, ...sec } = r;
    return { security_id, qty, avg_price, avg_ccy, source, updated_at: position_updated_at, security: securityOut(sec) };
  });
  return json({ ok: true, at: nowIso(), positions, cash: cash.results }, 200, headers);
}

// ── 변화 감지 (SPEC §5.1) ─────────────────────────────
// 보유 수량이 바뀌는 모든 쓰기(merge, put, delete)는 position_changes에 행을 남긴다(reason NULL).
// 앱은 응답의 changes로 "매수/매도/…" 질문을 띄우고 PATCH로 이유를 채운다. 시트를 닫아도 기록은 남는다.

// 역산(평가금액 ÷ 평단)으로 만들어진 수량은 16이 15.999968로 저장되기도 한다.
// 그런 반올림 찌꺼기로 "매수/매도?" 질문을 띄우지 않는다. 수량 자체는 그대로 갱신된다.
// 소수점 거래(0.065주, 4.134주)는 상대 오차가 훨씬 커서 여기에 걸리지 않는다.
export function qtyChanged(a = 0, b = 0) {
  const diff = Math.abs(a - b);
  return diff > Math.max(1e-6, Math.max(Math.abs(a), Math.abs(b)) * 1e-5);
}

// 수량 변경과 변화 이력을 한 번에 기록한다. 먼저 읽은 버전과 다른 경우 둘 다 쓰지 않는다.
async function changePosition(env, id, f, expected) {
  const cur = await env.DB.prepare(
    "SELECT s.name,s.ticker,s.currency,p.qty,p.updated_at FROM securities s LEFT JOIN positions p ON p.security_id=s.id WHERE s.id=?1"
  ).bind(id).first();
  if (!cur || (!f && cur.qty == null)) throw new HttpError(404, "종목을 찾지 못했어요");
  const conflict = () => new HttpError(409, "다른 기기에서 보유를 바꿨어요. 새 값을 확인한 뒤 다시 저장해 주세요");
  if (expected !== undefined && cur.updated_at !== expected) throw conflict();
  const at = nextEdit(cur.updated_at);
  const before = cur.qty ?? 0, after = f?.qty ?? 0;
  const write = f ? env.DB.prepare(
    "INSERT INTO positions(security_id,qty,avg_price,avg_ccy,source,updated_at) " +
    "SELECT ?1,?2,?3,?4,?5,?6 WHERE (SELECT updated_at FROM positions WHERE security_id=?1) IS ?7 " +
    "ON CONFLICT(security_id) DO UPDATE SET qty=excluded.qty,avg_price=excluded.avg_price," +
    "avg_ccy=excluded.avg_ccy,source=excluded.source,updated_at=excluded.updated_at RETURNING security_id"
  ).bind(id,after,f.avg_price,f.avg_ccy || cur.currency,f.source,at,cur.updated_at)
    : env.DB.prepare("DELETE FROM positions WHERE security_id=?1 AND updated_at=?2 RETURNING security_id").bind(id,cur.updated_at);
  const stmts = [write];
  if (qtyChanged(before,after)) stmts.push(env.DB.prepare(
    "INSERT INTO position_changes(security_id,detected_at,qty_before,qty_after) SELECT ?1,?2,?3,?4 WHERE changes()=1 " +
    "RETURNING id,security_id,qty_before,qty_after"
  ).bind(id,at,before,after));
  const [saved,log] = await env.DB.batch(stmts);
  if (!saved.results.length) throw conflict();
  return (log?.results || []).map(r => ({...r,name:cur.name,ticker:cur.ticker}));
}

export async function putPosition(request, env, headers, p) {
  const body = await readJson(request);
  const changes = await changePosition(env,p.id,positionFields(body),body.expected_updated_at);
  return json({ ok: true, changes }, 200, headers);
}

export async function deletePosition(request, env, headers, p) {
  const changes = await changePosition(env,p.id,null,request?.headers?.get("If-Match") ?? undefined);
  return json({ ok: true, changes }, 200, headers);
}

const REASONS = ["buy", "sell", "dividend_reinvest", "split"];

export async function listChanges(request, env, headers, _p, url) {
  const pending = url.searchParams.get("pending") === "1";
  const { results } = await env.DB.prepare(
    "SELECT c.*, s.name, s.ticker FROM position_changes c JOIN securities s ON s.id = c.security_id" +
    (pending ? " WHERE c.reason IS NULL AND c.skipped = 0" : "") +
    " ORDER BY c.detected_at DESC, c.id DESC LIMIT 200"
  ).all();
  return json({ ok: true, changes: results }, 200, headers);
}

/** { reason: 'buy'|'sell'|'dividend_reinvest'|'split' } 또는 { skipped: true } */
export async function patchChange(request, env, headers, p) {
  const body = await readJson(request);
  let reason = null;
  let skipped = 0;
  if (body.skipped) skipped = 1;
  else if (REASONS.includes(body.reason)) reason = body.reason;
  else throw new HttpError(400, "reason은 " + REASONS.join(" | ") + " 중 하나이거나 skipped: true여야 합니다");
  const r = await env.DB.prepare("UPDATE position_changes SET reason = ?1, skipped = ?2 WHERE id = ?3")
    .bind(reason, skipped, p.id).run();
  if (!r.meta.changes) throw new HttpError(404, "변화 기록 " + p.id + "이(가) 없습니다");
  return json({ ok: true }, 200, headers);
}

// ── 시뮬 저장 (portfolio_scenarios, SPEC §5.5) ─────────────────
// 시뮬은 연습장이다. 실제 보유(positions)는 절대 바꾸지 않는다.

export async function listScenarios(request, env, headers) {
  const { results } = await env.DB.prepare(
    "SELECT id, name, deposit, created_at, weights FROM portfolio_scenarios ORDER BY created_at DESC"
  ).all();
  return json({ ok: true, scenarios: results.map((r) => ({ ...r, weights: JSON.parse(r.weights) })) }, 200, headers);
}

export async function createScenario(request, env, headers) {
  const body = await readJson(request);
  const name = String(body.name || "").trim();
  if (!name) throw new HttpError(400, "이름이 필요합니다");
  if (!body.weights || typeof body.weights !== "object") throw new HttpError(400, "weights가 필요합니다");
  const deposit = Number(body.deposit || 0);
  if (!Number.isFinite(deposit)) throw new HttpError(400, "deposit은 숫자여야 합니다");
  const row = await env.DB.prepare(
    "INSERT INTO portfolio_scenarios (name, weights, deposit, created_at) VALUES (?1, ?2, ?3, ?4) RETURNING id"
  ).bind(name, JSON.stringify(body.weights), deposit, nowIso()).first();
  return json({ ok: true, id: row.id }, 200, headers);
}

export async function deleteScenario(request, env, headers, p) {
  const r = await env.DB.prepare("DELETE FROM portfolio_scenarios WHERE id = ?1").bind(p.id).run();
  if (!r.meta.changes) throw new HttpError(404, "시나리오 " + p.id + "이(가) 없습니다");
  return json({ ok: true }, 200, headers);
}

/**
 * 여러 행을 한 번에 합친다 (SPEC §5.1의 merge 서버 쪽).
 * rows: [{name, ticker, ysym, market, currency, sector?, qty, avg_price, avg_ccy?, source?}]
 * 종목은 ysym 기준 upsert. asOwned면 보유도 덮어쓴다. 아니면 종목만 등록한다(시뮬 매수는 프론트 상태).
 * normalize(스크린샷 숫자 → qty/avg/price)는 프론트 lib/calc에서 먼저 거친다.
 */
export async function mergePortfolio(request, env, headers) {
  const body = await readJson(request);
  const r = await mergeRows(env, body.rows, body.asOwned !== false);
  return json({ ok: true, ...r }, 200, headers);
}

/** merge의 알맹이. /portfolio/merge와 초안 승인(§7.9)이 같이 쓴다. */
export async function mergeRows(env, rowsIn, asOwned, finish = () => []) {
  const rows = Array.isArray(rowsIn) ? rowsIn : null;
  if (!rows || !rows.length) throw new HttpError(400, "rows가 비어 있습니다");
  if (rows.length > 100) throw new HttpError(400, "한 번에 100행까지 받습니다");
  const at = nowIso();

  const parsed = rows.map((r, i) => {
    try {
      const sec = pickFields(r, { partial: false });
      return { sec, pos: asOwned ? positionFields(r) : null };
    } catch (e) {
      throw new HttpError(400, (i + 1) + "번째 행: " + e.message);
    }
  });

  // 같은 심볼은 마지막 보유량으로 한 번만 기록한다.
  const unique = new Map();
  for (const {sec,pos} of parsed) {
    unique.set(sec.ysym, {...unique.get(sec.ysym), ...sec, pos});
  }
  const items = [...unique.values()];
  const packed = JSON.stringify(items);
  const existing = await env.DB.prepare(
    "SELECT count(*) AS n FROM securities WHERE ysym IN (SELECT value->>'$.ysym' FROM json_each(?1))"
  ).bind(packed).first();
  const counts = {added: items.length - existing.n, updated: parsed.length - items.length + existing.n};

  // 열 이름은 pickFields의 허용 목록에서만 온다. 누락과 명시적인 null을 구별한다.
  const cols = [...new Set(parsed.flatMap(x => Object.keys(x.sec)))];
  const values = cols.map(c => {
    const v = "j.value->>'$." + c + "'";
    if (c === "asset_class") return "coalesce(" + v + ",'equity')";
    if (c === "band_default") return "coalesce(" + v + ",'per')";
    return v;
  });
  const updates = cols.filter(c => c !== "name" && c !== "ysym").map(c =>
    c + " = CASE WHEN EXISTS (SELECT 1 FROM json_each(?1) x WHERE x.value->>'$.ysym'=excluded.ysym " +
    "AND json_type(x.value,'$." + c + "') IS NOT NULL) THEN excluded." + c + " ELSE securities." + c + " END"
  );
  const stmts = [env.DB.prepare(
    "INSERT INTO securities (" + cols.join(",") + ",created_at,updated_at) SELECT " + values.join(",") +
    ",?2,?2 FROM json_each(?1) j WHERE true ON CONFLICT(ysym) DO UPDATE SET " +
    updates.join(",") + ",archived_at=NULL,updated_at=?2 RETURNING id,ysym,name,ticker"
  ).bind(packed, at)];
  const from = " FROM json_each(?1) j JOIN securities s ON s.ysym=j.value->>'$.ysym' ";
  if (asOwned) {
    const qty = "j.value->>'$.pos.qty'";
    stmts.push(env.DB.prepare(
      "INSERT INTO position_changes(security_id,detected_at,qty_before,qty_after) " +
      "SELECT s.id,?2,coalesce(p.qty,0)," + qty + from + "LEFT JOIN positions p ON p.security_id=s.id " +
      "WHERE abs(coalesce(p.qty,0)-(" + qty + ")) > max(1e-6,max(coalesce(p.qty,0)," + qty + ")*1e-5) " +
      "RETURNING id,security_id,qty_before,qty_after"
    ).bind(packed, at), env.DB.prepare(
      "INSERT INTO positions(security_id,qty,avg_price,avg_ccy,source,updated_at) " +
      "SELECT s.id," + qty + ",j.value->>'$.pos.avg_price',coalesce(j.value->>'$.pos.avg_ccy',s.currency),j.value->>'$.pos.source',?2" +
      from + "WHERE true ON CONFLICT(security_id) DO UPDATE SET qty=excluded.qty,avg_price=excluded.avg_price," +
      "avg_ccy=excluded.avg_ccy,source=excluded.source,updated_at=excluded.updated_at"
    ).bind(packed, at));
  }
  const [secs, logged] = await env.DB.batch([...stmts, ...finish(counts)]);
  const ids = parsed.map(x => secs.results.find(s => s.ysym === x.sec.ysym).id);
  const changes = asOwned ? logged.results.map(change => {
    const {name,ticker} = secs.results.find(s => s.id === change.security_id);
    return {...change,name,ticker};
  }) : [];
  return {...counts, ids, changes};
}
