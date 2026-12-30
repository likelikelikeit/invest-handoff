// /drafts — MCP가 넣은 초안 대기열 (SPEC §7.9, M10).
// MCP 서버는 여기에 제안만 쌓는다. 실제 보유·현금·의견은 이 경로로 사용자가 승인할 때만 바뀐다.

import { json, HttpError, readJson } from "../lib/http.js";
import { nowIso } from "../lib/time.js";
import { insertView, viewFields } from "./views.js";
import { insertNote, noteFields } from "./notes.js";
import { mergeRows } from "./portfolio.js";
import { cashStatements } from "./securities.js";
import { suspendCoverage, suspendFields } from "./coverage.js";

const out = (d) => ({ ...d, payload: JSON.parse(d.payload), result: d.result ? JSON.parse(d.result) : null });

// GET /drafts?status=pending
export async function listDrafts(request, env, headers, _p, url) {
  const status = url.searchParams.get("status") || "pending";
  if (!["pending", "applied", "discarded", "all"].includes(status)) {
    throw new HttpError(400, "status는 pending | applied | discarded | all 중 하나여야 합니다");
  }
  const { results } = await env.DB.prepare(
    "SELECT * FROM import_drafts " + (status === "all" ? "" : "WHERE status = ?1 ") +
    "ORDER BY proposed_at DESC, id DESC LIMIT 50"
  ).bind(...(status === "all" ? [] : [status])).all();
  return json({ ok: true, drafts: results.map(out) }, 200, headers);
}

async function pending(env, id) {
  const d = await env.DB.prepare("SELECT * FROM import_drafts WHERE id = ?1").bind(id).first();
  if (!d) throw new HttpError(404, "초안 " + id + "이(가) 없습니다");
  if (d.status !== "pending") throw new HttpError(409, "이미 " + (d.status === "applied" ? "반영한" : "버린") + " 초안입니다");
  return out(d);
}

// 실제 쓰기와 상태 전이를 같은 D1 batch에 넣는다. 경합하면 status의
// NOT NULL 제약으로 앞선 쓰기도 모두 취소된다. INSERT 바로 뒤에 ID를 기록한다.
function approval(env, id) {
  return (key, result = null) => env.DB.prepare(
    "UPDATE import_drafts SET status = CASE WHEN status = 'pending' THEN 'applied' END, " +
    "resolved_at = ?1, result = CASE WHEN ?2 IS NULL THEN ?3 ELSE json_object(?2,last_insert_rowid()) END WHERE id = ?4"
  ).bind(nowIso(), key, result && JSON.stringify(result), id);
}

/**
 * POST /drafts/:id/apply — 승인.
 * 보유 초안: 사용자가 시트에서 고친 {rows, cash}를 그대로 받아 합친다(초안 원본은 참고용으로 남는다).
 * 의견 초안: 제출 시점에 얼린 가격·컨센서스로 그 시각에 기록한다. 승인이 늦어도 시점이 밀리지 않는다.
 */
export async function applyDraft(request, env, headers, p) {
  const d = await pending(env, p.id);
  try {
    return await applyPending(request, env, headers, p, d);
  } catch (error) {
    await pending(env, p.id);
    throw error;
  }
}

async function applyPending(request, env, headers, p, d) {
  const approve = approval(env, p.id);
  const body = request.body === null ? {} : await readJson(request);

  if (d.kind === "portfolio") {
    const rows = Array.isArray(body.rows) && body.rows.length ? body.rows : d.payload.rows;
    const cash = Array.isArray(body.cash) ? body.cash : d.payload.cash || [];
    const cashRows = cashStatements(env, cash);
    const merged = await mergeRows(env, rows, true, result => [...cashRows, approve(null, {...result, cash:cashRows.length})]);
    const result = { added: merged.added, updated: merged.updated, cash: cashRows.length };
    return json({ ok: true, ...result, changes: merged.changes }, 200, headers);
  }

  if (d.kind === "view") {
    const v = d.payload;
    const sec = await env.DB.prepare("SELECT id, currency FROM securities WHERE id = ?1").bind(v.security_id).first();
    if (!sec) throw new HttpError(404, "종목 " + v.security_id + "이(가) 없습니다");
    const f = viewFields(v, false);
    const view = await insertView(env, {
      approve,
      securityId: sec.id, currency: sec.currency, createdAt: nowIso(new Date(d.proposed_at)), fields: f,
      snapshot: v.snapshot,
    });
    return json({ ok: true, view }, 200, headers);
  }

  if (d.kind === "note") {
    const p2 = d.payload;
    const note = await insertNote(env, {
      approve,
      fields: noteFields(p2, false),
      securities: Array.isArray(p2.securities) ? p2.securities : [],
      createdAt: nowIso(new Date(d.proposed_at)), // 대화에서 정리한 그 시각
    });
    return json({ ok: true, note }, 200, headers);
  }

  if (d.kind === "suspend") {
    // 커버리지 중단 초안 (§5.2.9): 제출 시각과 그때 종가로 중단한다.
    const s = d.payload;
    const suspension = await suspendCoverage(env, {
      approve,
      securityId: s.security_id, createdAt: nowIso(new Date(d.proposed_at)), ...suspendFields(s), snapshot: s.snapshot,
    });
    return json({ ok: true, suspension }, 200, headers);
  }

  throw new HttpError(400, "모르는 초안 종류입니다: " + d.kind);
}

// POST /drafts/:id/discard — 버리기. 기록은 남긴다(무엇이 들어왔었는지 보이게).
export async function discardDraft(request, env, headers, p) {
  await pending(env, p.id);
  const r = await env.DB.prepare("UPDATE import_drafts SET status='discarded', resolved_at=?1 WHERE id=?2 AND status='pending'")
    .bind(nowIso(), p.id).run();
  if (!r.meta.changes) throw new HttpError(409, "이미 처리한 초안이에요");
  return json({ ok: true }, 200, headers);
}
