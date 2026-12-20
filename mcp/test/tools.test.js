import { describe, it, expect, beforeEach } from "vitest";
import { TOOL_BY_NAME } from "../src/mcp.js";
import { seed, env as makeEnv, dayAgo } from "./seed.js";

let env;
const run = (name, args = {}) => TOOL_BY_NAME.get(name).run(env, args);

beforeEach(() => {
  env = makeEnv(seed().db);
});

describe("get_portfolio", () => {
  it("원화 환산·비중·손익을 코드가 계산해 준다", async () => {
    const r = await run("get_portfolio");
    expect(r.fx_usdkrw.rate).toBe(1300);

    const nvda = r.positions.find((p) => p.ticker === "NVDA");
    expect(nvda.qty).toBe(10);
    expect(nvda.last_price).toBeCloseTo(120, 6);
    expect(nvda.value_krw).toBe(1560000); // 10주 × 120달러 × 1300
    expect(nvda.return_pct).toBe(20);
    expect(nvda.last_price_date).toBe(dayAgo(0));

    const sam = r.positions.find((p) => p.ticker === "005930");
    expect(sam.value_krw).toBe(7000000);
    expect(sam.return_pct).toBeCloseTo(16.7, 1);

    expect(r.total.stock_krw).toBe(8560000);
    expect(r.total.cash_krw).toBe(1000000);
    expect(r.total.total_krw).toBe(9560000);
    // 비중은 현금 포함 총자산 기준
    expect(nvda.weight_pct).toBeCloseTo(16.3, 1);
    expect(r.sector_krw["반도체·AI"]).toBe(8560000);
    expect(r.price_basis).toContain("지연");
  });

  it("환율·지수는 보유가 아니므로 나오지 않는다", async () => {
    const r = await run("get_portfolio");
    expect(r.positions.map((p) => p.ticker)).not.toContain("USDKRW");
  });
});

describe("get_investment_views", () => {
  it("기본은 종목별 현재 의견", async () => {
    const r = await run("get_investment_views");
    expect(r.views).toHaveLength(2);
    expect(r.views.find((v) => v.ticker === "NVDA").rating).toBe("적극 매수");
    expect(r.views[0].upside_at_record_pct).toBeDefined();
    expect(r.rule).toContain("덮어쓰지 않는");
    expect(r.views.find((v) => v.ticker === "NVDA").rating_score).toBe(3);
    expect(r.rating_scale.order).toBe("적극 매수 +4 > 매수 +3 > 비중 확대 +2 > 보유 +1 > 중립 0 > 비중 축소 -1 > 매도 -2 > 적극 매도 -3");
  });

  it("종목을 주면 이력 전부와 평가 요약을 준다", async () => {
    const r = await run("get_investment_views", { ticker: "엔비디아" });
    expect(r.views).toHaveLength(2);
    expect(r.views[0].created_at > r.views[1].created_at).toBe(true); // 최신 먼저
    expect(r.evaluated_summary.n).toBe(1);
    expect(r.evaluated_summary.hit_rate_pct).toBe(100);
    const done = r.views.find((v) => v.evaluation);
    expect(done.evaluation.actual_return_pct).toBe(20);
    expect(done.evaluation.target_return_pct).toBe(50);
  });

  it("커버리지 중단: 현재 의견에서 빠지고, 철회된 의견은 정규 적중률 밖에서 따로 센다", async () => {
    const nv = env.DB.raw.prepare("SELECT id FROM securities WHERE ticker='NVDA'").get().id;
    const cur = env.DB.raw.prepare("SELECT id FROM views WHERE security_id = ? ORDER BY created_at DESC LIMIT 1").get(nv).id;
    env.DB.raw.prepare("UPDATE views SET withdrawn_at = '2026-09-20T09:00:00+09:00' WHERE id = ?").run(cur);
    env.DB.raw.prepare(
      "INSERT INTO coverage_suspensions (security_id, created_at, reasons, memo, view_id, price_at) VALUES (?, '2026-09-20T09:00:00+09:00', ?, 'M&A', ?, 108)"
    ).run(nv, JSON.stringify(["사업구조 변화"]), cur);

    const latest = await run("get_investment_views");
    expect(latest.views.map((v) => v.ticker)).toEqual(["005930"]);
    expect(latest.suspended_coverage).toEqual([expect.objectContaining({ ticker: "NVDA", reasons: ["사업구조 변화"], memo: "M&A", price_at_suspension: 108 })]);

    const hist = await run("get_investment_views", { ticker: "NVDA" });
    expect(hist.evaluated_summary).toMatchObject({ n: 1, hit_rate_pct: 100, withdrawn: 1, hit_rate_if_withdrawn_missed_pct: 50 });
    expect(hist.views[0].withdrawn).toMatchObject({ price_at_withdrawal: 108, return_to_withdrawal_pct: -10 });

    const c = await run("get_company_view", { ticker: "NVDA" });
    expect(c.coverage).toMatchObject({ status: "suspended", memo: "M&A" });
    expect((await run("get_company_view", { ticker: "005930" })).coverage.status).toBe("active");
  });

  it("없는 종목이면 등록된 종목을 알려준다", async () => {
    await expect(run("get_investment_views", { ticker: "없는회사" })).rejects.toThrow(/엔비디아/);
  });

  it("기간 중 목표가에 닿은 의견은 적중률에 바로 넣고, MAE는 만기 것만", async () => {
    env.DB.raw.prepare(
      "INSERT INTO views (security_id, created_at, rating, rating_score, target_price, target_ccy, horizon_months, " +
      "price_at, price_at_source, upside_pct, hit, hit_date) VALUES ((SELECT id FROM securities WHERE ticker='NVDA'), " +
      "'2026-08-26T00:00:00+09:00', '매수', 3, 118, 'USD', 12, 100, 'close', 0.18, 1, '2026-09-21')"
    ).run();
    const r = await run("get_investment_views", { ticker: "NVDA" });
    expect(r.evaluated_summary.n).toBe(2);             // 만기 1 + 조기 적중 1
    expect(r.evaluated_summary.early_hits).toBe(1);
    expect(r.evaluated_summary.hit_rate_pct).toBe(100);
    expect(r.evaluated_summary.matured).toBe(1);       // MAE 표본
    const v = r.views.find((x) => x.target_reached && x.target_reached.before_horizon_end);
    expect(v.target_reached.hit_date).toBe("2026-09-21");
    expect(v.evaluation).toBeNull();
  });

  it("목표가 근거(EPS × PER)를 같이 준다", async () => {
    env.DB.raw.prepare(
      "INSERT INTO views (security_id, created_at, rating, rating_score, target_price, target_ccy, horizon_months, " +
      "price_at, price_at_source, upside_pct, valuation) VALUES ((SELECT id FROM securities WHERE ticker='005930'), " +
      "'2026-09-21T10:00:00+09:00', '매수', 3, 96000, 'KRW', 12, 70000, 'close 2026-09-18', 0.371, ?)"
    ).run(JSON.stringify({ metric: "per", value: 8000, multiple: 12 }));

    const r = await run("get_investment_views", { ticker: "005930" });
    const v = r.views[0];
    expect(v.target_basis).toMatchObject({ metric: "per", value: 8000, multiple: 12, implied_target: 96000 });
    expect(v.target_basis.text).toBe("EPS 8000 × PER 12");
  });

  it("사후 입력(backdated)도 같은 성적에 넣는다", async () => {
    env.DB.raw.prepare(
      "INSERT INTO views (security_id, created_at, rating, rating_score, target_price, target_ccy, horizon_months, " +
      "price_at, price_at_source, upside_pct, evaluated_at, hit, actual_return, target_return, abs_error, backdated) " +
      "VALUES ((SELECT id FROM securities WHERE ticker='NVDA'), '2025-06-03T00:00:00+09:00', '매수', 3, 150, 'USD', 12, " +
      "120, 'close 2025-06-03', 0.25, '2026-06-03T00:00:00+09:00', 0, 0.1, 0.25, 0.15, 1)"
    ).run();

    const r = await run("get_investment_views", { ticker: "NVDA" });
    expect(r.evaluated_summary.n).toBe(2);           // 실시간 1 + 사후 1
    expect(r.evaluated_summary.hit_rate_pct).toBe(50);
    expect(r.backdated_summary).toBeUndefined();
    expect(r.views.find((v) => v.backdated).created_at).toBe("2025-06-03T00:00:00+09:00");
    expect(r.rule).toContain("소급");
  });

  it("UTC(Z)와 KST(+09:00) 시각이 섞여도 실제 최신 의견을 고른다", async () => {
    // 기존 NVDA 최신은 2026-09-10T09:00:00+09:00 (= 00:00Z). 02:00Z(= 11:00+09:00)는 문자열은 작아도 실제로는 최신
    env.DB.raw.prepare(
      "INSERT INTO views (security_id, created_at, rating, rating_score, target_price, target_ccy, horizon_months, price_at, price_at_source, upside_pct) " +
      "VALUES ((SELECT id FROM securities WHERE ticker='NVDA'), '2026-09-10T02:00:00.000Z', '중립', 0, 130, 'USD', 12, 120, 'test', 0.0833)"
    ).run();
    const r = await run("get_investment_views");
    expect(r.views.find((v) => v.ticker === "NVDA").rating).toBe("중립");
  });
});

describe("get_company_view", () => {
  it("시세·보유·TTM·밸류에이션·의견·판정·일정을 한 장에", async () => {
    const r = await run("get_company_view", { ticker: "NVDA" });
    expect(r.security.name).toBe("엔비디아");
    expect(r.price.close).toBeCloseTo(120, 6);
    expect(r.price.high_52w).toBeCloseTo(121.2, 1);
    expect(r.price.position_in_52w_pct).toBeGreaterThan(90);
    expect(r.position.qty).toBe(10);
    expect(r.position.value_krw).toBe(1560000);

    expect(r.ttm.eps).toBeCloseTo(4.6, 6); // 최근 4개 분기 합
    expect(r.valuation.per_ttm).toBeCloseTo(26.09, 2);
    expect(r.valuation.pbr).toBeCloseTo(6, 6);

    expect(r.estimates[0].target_price).toBe(160);
    expect(r.views).toHaveLength(2);
    expect(r.recent_tech_calls[0].label).toBe("low");
    expect(r.upcoming_events).toHaveLength(1);
  });

  it("분기가 4개 미만이면 TTM을 비운다", async () => {
    const r = await run("get_company_view", { ticker: "005930" });
    expect(r.ttm).toBeNull();
    expect(r.valuation.per_ttm).toBeNull();
    expect(r.position.qty).toBe(100);
  });

  it("ADR 재무가 상장 통화로 환산되지 않았으면 밸류에이션을 비운다", async () => {
    const at = "2026-09-20T00:00:00+09:00";
    const tsm = env.DB.raw.prepare(
      "INSERT INTO securities (name,ticker,ysym,market,currency,financial_currency,adr_ratio,asset_class,created_at,updated_at) " +
      "VALUES (?,?,?,?,?,?,?,'equity',?,?) RETURNING id"
    ).get("TSMC ADR", "TSM", "TSM", "US", "USD", "TWD", 5, at, at).id;
    env.DB.raw.prepare("INSERT INTO prices (security_id,date,close) VALUES (?,?,?)").run(tsm, dayAgo(0), 477.57);
    const fin = env.DB.raw.prepare(
      "INSERT INTO financials (security_id,period_end,period_type,eps,bps,source,fetched_at,currency,source_currency,adr_ratio) " +
      "VALUES (?,?,'Q',?,?,'yahoo',?,NULL,'TWD',5)"
    );
    [["2025-09-30",87.2],["2025-12-31",97.5],["2026-03-31",110.4],["2026-06-30",136.25]]
      .forEach(([date, eps]) => fin.run(tsm, date, eps, 1240, at));

    const r = await run("get_company_view", { ticker: "TSM" });
    expect(r.ttm).toBeNull();
    expect(r.valuation.ready).toBe(false);
    expect(r.valuation.per_ttm).toBeNull();
    expect(r.valuation.pbr).toBeNull();
    expect(r.valuation.note).toContain("환산되지 않아");
  });

  it("미국 종목의 평단이 KRW로 저장돼 있어도 환율 환산으로 return_pct를 계산한다", async () => {
    // NVDA 현재가 120 USD * 1300 = 156,000 KRW. 평단 130,000 KRW → 수익률 +20%
    env.DB.raw.prepare("UPDATE positions SET avg_price = 130000, avg_ccy = 'KRW' WHERE security_id = (SELECT id FROM securities WHERE ticker='NVDA')").run();
    const r = await run("get_company_view", { ticker: "NVDA" });
    expect(r.position.return_pct).toBe(20);
  });
});

describe("get_calendar", () => {
  it("기본은 오늘부터 30일", async () => {
    const r = await run("get_calendar");
    const titles = r.events.map((e) => e.title);
    expect(titles).toContain("엔비디아 실적 발표");
    expect(titles).toContain("FOMC 결과 발표");
    expect(titles).not.toContain("먼 미래 일정"); // 100일 뒤
    expect(r.events.every((e) => e.date >= r.from && e.date <= r.to)).toBe(true);
    expect(r.events.find((e) => e.title === "엔비디아 실적 발표").security.ticker).toBe("NVDA");
    expect(r.timezone).toContain("KST");
  });

  it("실적 발표일은 확정/예상을 구분한다", async () => {
    env.DB.raw.prepare(
      "INSERT INTO events (date, kind, security_id, title, source, detail, created_at, confirmed) VALUES (?, 'earnings', (SELECT id FROM securities WHERE ticker='005930'), '실적 발표 (예상)', 'dart', ?, 'x', 0)"
    ).run(dayAgo(-5), JSON.stringify({ basis: "작년 같은 분기 잠정실적 공시일 + 1년", last_year: "2025-10-08" }));
    const r = await run("get_calendar");
    const sam = r.events.find((e) => e.security?.ticker === "005930");
    expect(sam).toMatchObject({ status: "예상", source: "dart", detail: { last_year: "2025-10-08" } });
    expect(r.events.find((e) => e.kind === "macro").status).toBeUndefined();
    expect(r.note).toContain("예상");
  });

  it("기간을 넓히면 먼 일정도 나온다", async () => {
    const r = await run("get_calendar", { from: dayAgo(0), to: dayAgo(-200) });
    expect(r.events.map((e) => e.title)).toContain("먼 미래 일정");
  });

  it("거꾸로 된 기간은 막는다", async () => {
    await expect(run("get_calendar", { from: "2026-09-20", to: "2026-09-01" })).rejects.toThrow(/빠릅니다/);
  });
});

describe("get_macro", () => {
  it("최신값과 1년 전 대비, 점도표를 준다", async () => {
    const r = await run("get_macro");
    const ff = r.series.find((s) => s.series_id === "FEDFUNDS");
    expect(ff.latest.value).toBe(4);
    expect(ff.year_ago.value).toBe(5);
    expect(ff.change_1y).toBe(-1);
    expect(r.fed_dots.meeting).toBe("2026-09");
    expect(r.fed_dots.median_by_year["2026"]).toBe(3.6);
    expect(r.fed_dots.long_run).toBe(3);
  });
});

describe("get_tech_calls", () => {
  it("판정과 그 뒤 가격, 그리고 섞지 말라는 규칙을 같이 준다", async () => {
    const r = await run("get_tech_calls");
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0].change_1w_pct).toBe(5);
    expect(r.calls[0].change_1m_pct).toBe(10);
    expect(r.calls[0].indicators[0].key).toBe("rsi14");
    expect(r.rule).toContain("예측형");
  });

  it("종목으로 거를 수 있다", async () => {
    expect((await run("get_tech_calls", { ticker: "005930" })).calls).toHaveLength(0);
  });
});
