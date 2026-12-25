import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeDb } from "./d1shim.js";
import { parseChart, parseSplits, parseQuoteRow } from "../src/sources/yahoo.js";
import { adjustFinancialsForSplits } from "../src/lib/splits.js";
import { replaceEarningsStmts } from "../src/lib/fundamentals.js";

const SPLIT = { date: "2026-11-20", numerator: 8, denominator: 1 };

describe("야후 봉 파서", () => {
  it("개장 직후 빈 시세(0)로는 봉을 만들지 않는다 — 전날 봉을 0으로 덮던 버그", () => {
    const q = {
      symbol: "005930.KS", regularMarketPrice: 214500, regularMarketTime: Date.UTC(2026, 9, 22, 6, 30) / 1000,
      gmtOffSetMilliseconds: 32400000, regularMarketOpen: 0, regularMarketDayHigh: 0, regularMarketDayLow: 0, regularMarketVolume: 0,
    };
    expect(parseQuoteRow(q)).toMatchObject({ price: 214500, bar: null });
    expect(parseQuoteRow({ ...q, regularMarketDayHigh: 194700, regularMarketDayLow: 194700 }).bar).toBeNull(); // 11/18에 있던 모양
    expect(parseQuoteRow({ ...q, regularMarketOpen: 221500, regularMarketDayHigh: 226000, regularMarketDayLow: 212000 }).bar)
      .toMatchObject({ date: "2026-10-22", open: 221500, low: 212000 });
  });

  it("겨울에 받은 이력의 서머타임 봉도 날짜가 밀리지 않는다", () => {
    const ts = [Date.UTC(2026, 6, 15, 4) / 1000, Date.UTC(2026, 9, 30, 4) / 1000, Date.UTC(2026, 11, 15, 5) / 1000]; // 뉴욕 0시
    const chart = { chart: { result: [{
      meta: { gmtoffset: -18000, exchangeTimezoneName: "America/New_York" }, timestamp: ts,
      indicators: { quote: [{ open: [1, 1, 1], high: [1, 0, 1], low: [1, 1, 1], close: [1, 1, 1], volume: [1, 1, 1] }] },
      events: { splits: { a: { date: Date.UTC(2026, 10, 20, 14, 30) / 1000, numerator: 8, denominator: 1 } } },
    }] } };
    const rows = parseChart(chart);
    expect(rows.map((r) => r.date)).toEqual(["2026-07-15", "2026-10-30", "2026-12-15"]);
    expect(rows[1].high).toBeNull();
    expect(parseSplits(chart)).toEqual([SPLIT]);
  });
});

describe("주당 재무의 분할 조정", () => {
  const row = { period_end: "2026-09-30", eps: 40, bps: 80, shares_out: 100e6, revenue: 1 };
  it("야후가 아직 안 고친 분기만 나눈다", () => {
    expect(adjustFinancialsForSplits([row], [SPLIT], 800e6)[0]).toMatchObject({ eps: 40 / 8, bps: 10, shares_out: 800e6, revenue: 1 });
    const fixed = { ...row, eps: 5, shares_out: 800e6 };
    expect(adjustFinancialsForSplits([fixed], [SPLIT], 810e6)[0]).toBe(fixed);
    const later = { ...row, period_end: "2026-12-31" };
    expect(adjustFinancialsForSplits([later], [SPLIT], 810e6)[0]).toBe(later);
  });
});

describe("시세 대조 순환", () => {
  const at = "2026-09-01T00:00:00+09:00";
  const bar = (date, close) => ({ date, open: close, high: close + 1, low: close - 1, close, volume: 5, adj_close: close });
  let env, feed, calls, id, old;

  async function load() {
    vi.resetModules();
    vi.doMock("../src/sources/yahoo.js", () => ({
      splitHistory: async (sym) => { calls.push(sym + ":splits"); return old[sym] || []; },
      historyFull: async (sym, range) => {
        calls.push(sym + ":" + range);
        if (feed[sym] instanceof Error) throw feed[sym];
        return feed[sym]?.[range] || { rows: [bar("2026-12-24", 10)], splits: [] };
      },
    }));
    const mod = await import("../src/cron/history.js");
    vi.doUnmock("../src/sources/yahoo.js");
    return mod;
  }

  beforeEach(() => {
    env = { DB: makeDb() };
    calls = [];
    old = {};
    const db = env.DB.raw;
    id = db.prepare("INSERT INTO securities (name,ticker,ysym,market,currency,created_at,updated_at) VALUES ('가짜분할','FAKE','FAKE','US','USD',?,?) RETURNING id").get(at, at).id;
    db.prepare("INSERT INTO positions VALUES (?, 1, 800000, 'KRW', 'manual', '2026-09-01T00:00:00+09:00')").run(id);
    const px = db.prepare("INSERT INTO prices (security_id,date,open,high,low,close,volume,adj_close) VALUES (?,?,?,?,?,?,?,?)");
    px.run(id, "2026-11-19", 795, 805, 790, 800, 1, 800);
    px.run(id, "2026-11-20", 89, 91, 88, 90, 1, 90);
    const snap = db.prepare("INSERT INTO position_snapshots (date, security_id, qty, price, fx_usdkrw, value_krw) VALUES (?,?,?,?,1300,?)");
    snap.run("2026-11-19", id, 1, 800, 1040000);
    snap.run("2026-11-20", id, 1, 90, 117000);
    db.prepare("INSERT INTO financials (security_id, period_end, period_type, eps, source, fetched_at) VALUES (?, '2025-03-31', 'Q', -8, 'sec', ?), (?, '2026-09-30', 'Q', 40, 'yahoo', ?)").run(id, at, id, at);
    const rows = [bar("2026-11-19", 100), bar("2026-11-20", 90)];
    feed = { FAKE: { "3mo": { rows, splits: [SPLIT] }, "10y": { rows: [bar("2025-02-14", 6), ...rows], splits: [SPLIT] } } };
  });
  const one = (sql) => env.DB.raw.prepare(sql).get(id);

  it("새 분할: 과거 시세·보유·분할 뒤 스냅샷·SEC 분기를 한 번만 새 단위로 맞춘다", async () => {
    const { reconcile } = await load();
    const sec = { id, ysym: "FAKE", asset_class: "equity" };
    const r = await reconcile(env, sec, new Date("2026-12-25T12:00:00Z"));
    expect(r.splits).toEqual(["FAKE 8:1 (2026-11-20)"]);
    const check = () => {
      expect(one("SELECT close FROM prices WHERE security_id = ? AND date = '2026-11-19'").close).toBeCloseTo(100);
      expect(one("SELECT qty, avg_price FROM positions WHERE security_id = ?")).toEqual({ qty: 8, avg_price: 100000 });
      expect(one("SELECT qty, value_krw FROM position_snapshots WHERE security_id = ? AND date = '2026-11-20'")).toEqual({ qty: 8, value_krw: 936000 });
      expect(one("SELECT qty, value_krw FROM position_snapshots WHERE security_id = ? AND date = '2026-11-19'")).toEqual({ qty: 1, value_krw: 1040000 });
      expect(one("SELECT eps FROM financials WHERE security_id = ? AND source = 'sec'").eps).toBeCloseTo(-8 / 8);
      expect(one("SELECT eps FROM financials WHERE security_id = ? AND source = 'yahoo'").eps).toBeCloseTo(5);
      expect(one("SELECT COUNT(*) n, MIN(reason) reason FROM position_changes WHERE security_id = ?")).toEqual({ n: 1, reason: "split" });
    };
    check();
    expect((await reconcile(env, sec, new Date("2026-12-26T12:00:00Z"))).splits).toEqual([]);
    check(); // 다음 날 또 봐도 두 번 곱하지 않는다
  });

  it("과거 분할 이력은 최근 분할을 적용한 뒤에 한 번만 채우고, 보유에는 적용하지 않는다", async () => {
    old.FAKE = [{ date: "2020-08-31", numerator: 5, denominator: 1 }, SPLIT];
    const { reconcile } = await load();
    const sec = () => ({ id, ysym: "FAKE", asset_class: "equity", market: "US", splits_seeded_at: one("SELECT splits_seeded_at s FROM securities WHERE id = ?").s });
    await reconcile(env, sec());                       // 새 분할 적용
    expect(sec().splits_seeded_at).toBeNull();
    await reconcile(env, sec());                       // 이력 채우기
    expect(sec().splits_seeded_at).toBeTruthy();
    expect(env.DB.raw.prepare("SELECT date, qty_adjusted q FROM security_splits ORDER BY date").all()).toEqual([{ date: "2020-08-31", q: 0 }, { date: "2026-11-20", q: 1 }]);
    expect(one("SELECT qty FROM positions WHERE security_id = ?").qty).toBe(8);
    await reconcile(env, sec());
    expect(calls.filter((c) => c.endsWith(":splits"))).toHaveLength(1);
  });

  it("의견은 목표가·당시 가격·산출 근거만 환산하고, 분할 뒤에 쓴 의견과 글은 그대로", async () => {
    const add = env.DB.raw.prepare(
      "INSERT INTO views (security_id, created_at, rating, rating_score, target_price, target_ccy, price_at, upside_pct, consensus_target_at, valuation, thesis) " +
      "VALUES (?, ?, '매수', 3, ?, 'USD', ?, 0.25, ?, ?, '목표 1000달러')"
    );
    add.run(id, "2026-10-01T09:00:00+09:00", 1000, 800, 960, JSON.stringify({ metric: "per", value: 40, multiple: 25, implied_target: 1000 }));
    add.run(id, "2026-11-20T21:00:00+09:00", 1000, 800, null, JSON.stringify({ metric: "ev_ebitda", value: 5e9, multiple: 20, shares: 1e8 })); // 개장 전
    add.run(id, "2026-11-21T09:00:00+09:00", 120, 90, null, null);                                                                            // 분할 뒤
    const { reconcile } = await load();
    await reconcile(env, { id, ysym: "FAKE", asset_class: "equity", market: "US" });
    const v = env.DB.raw.prepare("SELECT target_price t, price_at p, consensus_target_at c, upside_pct u, valuation val, split_factor f, thesis, edited_at e FROM views ORDER BY id").all();
    expect(v[0]).toMatchObject({ t: 125, p: 100, c: 120, u: 0.25, f: 8, thesis: "목표 1000달러", e: null });
    expect(JSON.parse(v[0].val)).toEqual({ metric: "per", value: 5, multiple: 25, implied_target: 125 });
    expect(JSON.parse(v[1].val)).toEqual({ metric: "ev_ebitda", value: 5e9, multiple: 20, shares: 8e8 });
    expect(v[1].f).toBe(8);
    expect(v[2]).toMatchObject({ t: 120, p: 90, f: 1, val: null });
  });

  it("사용자가 분할 뒤 수량을 이미 고쳤으면 보유는 그대로", async () => {
    env.DB.raw.prepare("UPDATE positions SET qty = 8, avg_price = 100000, updated_at = '2026-11-25T00:00:00+09:00' WHERE security_id = ?").run(id);
    const { reconcile } = await load();
    await reconcile(env, { id, ysym: "FAKE", asset_class: "equity" });
    expect(one("SELECT qty FROM positions WHERE security_id = ?").qty).toBe(8);
    expect(one("SELECT qty_adjusted FROM security_splits WHERE security_id = ?").qty_adjusted).toBe(0);
  });

  it("0으로 덮인 봉을 고치고, 받은 값이 비면 있던 값을 지킨다", async () => {
    env.DB.raw.prepare("UPDATE prices SET open = 0, high = 0, low = 0, volume = 0 WHERE date = '2026-11-20' AND security_id = ?").run(id);
    feed.FAKE["3mo"] = { rows: [{ ...bar("2026-11-19", 800), high: null }, bar("2026-11-20", 90)], splits: [] };
    const { reconcile } = await load();
    await reconcile(env, { id, ysym: "FAKE", asset_class: "equity" });
    expect(one("SELECT low, volume FROM prices WHERE date = '2026-11-20' AND security_id = ?")).toEqual({ low: 89, volume: 5 });
    expect(one("SELECT high FROM prices WHERE date = '2026-11-19' AND security_id = ?").high).toBe(805);
  });

  it("하루 한 바퀴, 한 종목이 실패해도 이어서 하고 오류를 남긴다", async () => {
    feed["^KS11"] = new Error("야후가 500 응답");
    const { rotateHistory } = await load();
    const r = await rotateHistory(env, new Date("2026-12-25T12:00:00Z"));
    expect(r).toMatchObject({ done: true, cursor: 5, total: 5, errors: ["^KS11: 야후가 500 응답"] });
    // 여러 틱에 나눠 돌면 기록 시각은 마지막 틱
    env.DB.raw.prepare("UPDATE meta SET value = json_set(value, '$.done', json('false'), '$.cursor', 4) WHERE key = 'cron:hist'").run();
    expect((await rotateHistory(env, new Date("2026-12-25T12:01:00Z"))).at).toBe("2026-12-25T21:01:00+09:00");
    const n = calls.length;
    await rotateHistory(env, new Date("2026-12-25T12:05:00Z"));
    expect(calls).toHaveLength(n);
  });
});

describe("실적일 중복", () => {
  it("KIND 확정이 있으면 DART 당일 확정은 안 들어가고, 순서가 반대여도 KIND만 남는다", async () => {
    const add = (env, date, o) => env.DB.batch(replaceEarningsStmts(env, 1, date, "x", "2026-10-28", { confirmed: 1, ...o }));
    for (const order of [["kind", "dart"], ["dart", "kind"]]) {
      const env = { DB: makeDb() };
      for (const source of order) await add(env, "2026-10-28", { source, time: source === "kind" ? "09:00" : null });
      expect(env.DB.raw.prepare("SELECT source, time FROM events WHERE kind = 'earnings'").all()).toEqual([{ source: "kind", time: "09:00" }]);
    }
    // 삼성전자처럼 잠정실적(10/8)과 실적 설명회(10/29)가 따로면 둘 다 남는다
    const env = { DB: makeDb() };
    await env.DB.batch(replaceEarningsStmts(env, 1, "2026-10-29", "x", "2026-10-08", { confirmed: 1, source: "kind" }));
    await env.DB.batch(replaceEarningsStmts(env, 1, "2026-10-08", "x", "2026-10-08", { confirmed: 1, source: "dart" }));
    expect(env.DB.raw.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'earnings'").get().n).toBe(2);
  });
});
