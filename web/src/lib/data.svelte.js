// 앱 전역 데이터: 보유·현금(D1)과 시세(야후 지연). 화면들은 여기서 읽는다.

import { api } from "./api.js";
import { holdingFromPosition, cashParts } from "./calc/portfolio.js";

export const data = $state({
  positions: [],
  cash: [],
  quotes: {},
  fx: null,
  quoteFrom: null, // 한 번에 받은 시세 중 가장 이른 체결 시각
  quoteAt: null, // 가장 최근 체결 시각 (야후)
  fetchedAt: null, // 우리가 받아온 시각
  loading: false,
  error: "",
  quoteErrors: [],
  market: [], // 시장 띠: 지수·환율 securities
  views: [], // 종목별 현재 투자의견 (/views/latest). 커버리지를 중단한 종목은 빠진다
  suspended: [], // 지금 커버리지 중단 상태인 종목 (SPEC §5.2.9)
  drafts: [], // MCP가 넣은 대기 중 제안 (SPEC §7.9)
  viewsError: "", draftsError: "",
  loaded: false,
  offline: false,
  cachedAt: null,
});

let viewRequest = 0, draftRequest = 0, portfolioRequest = 0, quoteRequest = 0;
const applied = new Map(); // 종목(과 환율)마다 마지막으로 반영한 요청
let portfolioOffline = false;

export function resetData() {
  viewRequest++; draftRequest++; portfolioRequest++; quoteRequest++;
  applied.clear();
  portfolioOffline = false;
  Object.assign(data, {positions:[], cash:[], views:[], drafts:[], suspended:[], quotes:{}, market:[],
    fx:null, quoteFrom:null, quoteAt:null, fetchedAt:null, cachedAt:null, offline:false, loaded:false,
    loading:false, error:"", viewsError:"", draftsError:"", quoteErrors:[]});
}

/** 종목 통화 기준 지금 가격 (의견 상승여력 계산용) */
export function nativePrice(ysym) {
  const q = data.quotes[ysym];
  return q && typeof q.price === "number" ? q.price : null;
}

export async function loadViews() {
  const request = ++viewRequest;
  try {
    const r = await api("/views/latest");
    if (request !== viewRequest) return;
    data.viewsError = "";
    data.views = r.views;
    data.suspended = r.suspended || [];
    const missing = data.views.map((v) => v.ysym).filter((s) => !data.quotes[s]);
    if (missing.length) await refreshQuotes(missing);
  } catch {
    if (request !== viewRequest) return;
    data.viewsError = "의견을 불러오지 못했어요";
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("views-changed"));
}

/** MCP가 넣은 초안. 실패해도 앱은 그대로 돈다. */
export async function loadDrafts() {
  const request = ++draftRequest;
  try {
    const drafts = (await api("/drafts?status=pending")).drafts;
    if (request !== draftRequest) return;
    data.drafts = drafts;
    data.draftsError = "";
  } catch {
    if (request === draftRequest) data.draftsError = "대기 중인 초안을 불러오지 못했어요";
  }
}

/** 보유 → 원화 holding 목록 (평가액 큰 순) */
export function holdings() {
  return data.positions
    .map((p) => holdingFromPosition(p, data.quotes[p.security.ysym], data.fx))
    .sort((a, b) => b.qty * b.price - a.qty * a.price);
}

export function cash() {
  return cashParts(data.cash, data.fx);
}

export async function refreshQuotes(extra = []) {
  const syms = [...new Set(data.positions.map((p) => p.security.ysym).concat(data.market.map((s) => s.ysym), extra))];
  if (!syms.length) return;
  const request = ++quoteRequest;
  try {
    const q = await api("/quotes?symbols=" + encodeURIComponent(syms.join(",")));
    const quotes = { ...data.quotes };
    for (const sym of syms) {
      // 더 늦게 보낸 요청이 이미 넣은 값은 덮지 않는다. 이번에 못 받은 종목은 앞서 받은 시세를 둔다.
      if (q.quotes[sym]?.price > 0 && !(applied.get(sym) > request)) { quotes[sym] = q.quotes[sym]; applied.set(sym, request); }
    }
    data.quotes = quotes;
    if (q.fx?.USDKRW > 0 && !(applied.get("fx") > request)) { data.fx = q.fx.USDKRW; applied.set("fx", request); }
    if (request !== quoteRequest) return;
    data.offline = portfolioOffline || Boolean(q._offline);
    if (q._offline) data.cachedAt = q._cached_at || data.cachedAt;
    const times = Object.values(quotes).map(x => x.time).filter(Boolean).sort();
    data.quoteFrom = times[0] || null;
    data.quoteAt = times.at(-1) || null;
    data.fetchedAt = q.at;
    data.quoteErrors = q.errors || [];
  } catch (e) {
    // 시세 실패는 앱을 죽이지 않는다. 앞서 받은 시세나 평단으로 둔다.
    if (request === quoteRequest) data.quoteErrors = [e.message];
  }
}

// 시장 띠 순서 (SPEC §4.2 블록 1)
const MARKET_ORDER = ["^KS11", "^GSPC", "^VIX", "KRW=X", "^TNX"];

export async function load() {
  const request = ++portfolioRequest;
  data.loading = true;
  data.error = "";
  try {
    const [pf, secs] = await Promise.all([api("/portfolio"), api("/securities")]);
    if (request !== portfolioRequest) return;
    data.offline = portfolioOffline = Boolean(pf._offline || secs._offline);
    data.cachedAt = pf._cached_at || secs._cached_at || null;
    data.positions = pf.positions;
    data.cash = pf.cash;
    data.market = secs.securities
      .filter((s) => MARKET_ORDER.includes(s.ysym))
      .sort((a, b) => MARKET_ORDER.indexOf(a.ysym) - MARKET_ORDER.indexOf(b.ysym));
    data.loaded = true;
    await refreshQuotes(data.market.map((s) => s.ysym));
    if (request !== portfolioRequest) return;
    await loadViews();
    if (request !== portfolioRequest) return;
    await loadDrafts();
  } catch (e) {
    if (request !== portfolioRequest) return;
    if (e.status === 401) resetData();
    data.error = e.message;
  } finally {
    if (request === portfolioRequest) data.loading = false;
  }
}

/** 한 종목 시세만 (검색해서 고를 때) */
export async function quoteOne(ysym) {
  const q = await api("/quotes?symbols=" + encodeURIComponent(ysym));
  return { quote: q.quotes[ysym] || null, fx: q.fx && q.fx.USDKRW };
}
