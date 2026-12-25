import { describe, it, expect } from "vitest";
import { nearestMonthEnd, quarterlyFromFacts, secFinancialRows, pickFacts, SEC_CONCEPTS, splitFactor, quartersFromConcepts, instantsFromFacts, secUpsertStmt } from "../src/sources/sec.js";
import { makeDb } from "./d1shim.js";

describe("nearestMonthEnd", () => {
  it("회계일을 가까운 월말로 (야후와 같은 키)", () => {
    expect(nearestMonthEnd("2026-07-26")).toBe("2026-07-31");
    expect(nearestMonthEnd("2025-10-26")).toBe("2025-10-31");
    expect(nearestMonthEnd("2025-10-03")).toBe("2025-09-30");
    expect(nearestMonthEnd("2024-03-02")).toBe("2024-02-29");
    expect(nearestMonthEnd("2025-12-31")).toBe("2025-12-31");
  });
});

const f = (start, end, val, filed = "2026-01-01") => ({ start, end, val, filed });

describe("quarterlyFromFacts", () => {
  it("분기 사실은 그대로, 4분기는 연간 − 세 분기", () => {
    const facts = [
      f("2025-01-27", "2025-04-27", 0.76), f("2025-04-28", "2025-07-27", 1.08),
      f("2025-07-28", "2025-10-26", 1.3), f("2025-01-27", "2025-10-26", 3.14), // 9개월 누적은 무시
      f("2025-01-27", "2026-01-25", 4.9),
    ];
    const m = quarterlyFromFacts(facts);
    expect([...m.keys()]).toEqual(["2025-04-30", "2025-07-31", "2025-10-31", "2026-01-31"]);
    expect(m.get("2026-01-31")).toBeCloseTo(1.76);
  });
  it("정정 공시가 있으면 늦게 제출된 값", () => {
    const m = quarterlyFromFacts([f("2025-01-01", "2025-03-31", 1, "2025-05-01"), f("2025-01-01", "2025-03-31", 2, "2026-02-01")]);
    expect(m.get("2025-03-31")).toBe(2);
  });
  it("세 분기가 다 없으면 4분기를 만들지 않는다", () => {
    const m = quarterlyFromFacts([f("2025-01-01", "2025-03-31", 1), f("2025-01-01", "2025-12-31", 10)]);
    expect(m.has("2025-12-31")).toBe(false);
  });
});

describe("주식분할 보정", () => {
  const splits = [{ date: "2021-07-20", ratio: 4 }, { date: "2024-06-10", ratio: 10 }];
  it("제출일 뒤의 분할만 곱한다", () => {
    expect(splitFactor("2021-05-01", splits)).toBe(40);
    expect(splitFactor("2023-05-01", splits)).toBe(10);
    expect(splitFactor("2025-05-01", splits)).toBe(1);
  });
  it("분할 전후 제출분이 섞여도 같은 기준으로 맞추고, 4분기 파생도 맞춘 값으로", () => {
    // 엔비디아 FY2024(2023-01-30 ~ 2024-01-28): 분기는 분할 전 제출, 연간은 분할 뒤 재표시분
    const facts = [
      f("2023-01-30", "2023-04-30", 0.82, "2023-05-26"),
      f("2023-05-01", "2023-07-30", 2.48, "2023-08-28"),
      f("2023-07-31", "2023-10-29", 3.71, "2023-11-22"),
      f("2023-01-30", "2024-01-28", 1.19, "2025-02-26"),
    ];
    const m = quarterlyFromFacts(facts, { splits, perShare: true });
    expect(m.get("2023-04-30")).toBeCloseTo(0.082);
    expect(m.get("2023-10-31")).toBeCloseTo(0.371);
    expect(m.get("2024-01-31")).toBeCloseTo(1.19 - 0.082 - 0.248 - 0.371);
  });
  it("주당 값이 아니면 보정하지 않는다", () => {
    const m = quarterlyFromFacts([f("2023-01-01", "2023-03-31", 100, "2020-01-01")], { splits, perShare: false });
    expect(m.get("2023-03-31")).toBe(100);
  });
});

describe("secFinancialRows / pickFacts", () => {
  it("EPS 있는 분기만 행으로, 다른 항목은 같은 월말로 붙인다", () => {
    const rows = secFinancialRows({
      eps: new Map([["2025-07-31", 1.08], ["2025-04-30", 0.76]]),
      revenue: new Map([["2025-07-31", 46700000000]]),
    });
    expect(rows.map((r) => r.period_end)).toEqual(["2025-04-30", "2025-07-31"]);
    expect(rows[1]).toMatchObject({ period_type: "Q", source: "sec", eps: 1.08, revenue: 46700000000, net_income: null });
  });
  it("태그 중 데이터가 있는 첫 번째", () => {
    const resp = { Revenues: { units: { USD: [] } }, RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: [f("a", "b", 1)] } } };
    expect(pickFacts(resp, SEC_CONCEPTS.revenue)).toHaveLength(1);
  });
});

describe("매일 동기화용 SEC 항목", () => {
  const Q = (n, val, filed) => f("2025-0" + (n * 3 - 2) + "-01", ["2025-03-31", "2025-06-30", "2025-09-30"][n - 1], val, filed);
  it("매출 태그를 바꾼 회사는 뒤 태그로 이어 붙이고, EPS는 한 태그만 쓴다", () => {
    const u = (unit, facts) => ({ units: { [unit]: facts } });
    const rev = quartersFromConcepts({ Revenues: u("USD", [Q(1, 10)]), RevenueFromContractWithCustomerExcludingAssessedTax: u("USD", [Q(1, 9), Q(2, 20)]) }, SEC_CONCEPTS.revenue);
    expect([...rev]).toEqual([["2025-03-31", 10], ["2025-06-30", 20]]);
    const eps = quartersFromConcepts({ EarningsPerShareDiluted: u("USD/shares", [Q(1, 1)]), EarningsPerShareBasic: u("USD/shares", [Q(2, 9)]) }, SEC_CONCEPTS.eps);
    expect([...eps]).toEqual([["2025-03-31", 1]]);
  });
  it("평균 주식 수의 4분기 파생과 분할 보정, 분기 말 자본", () => {
    const facts = [Q(1, 100e6), Q(2, 100e6), Q(3, 104e6), f("2025-01-01", "2025-12-31", 102e6)];
    expect(quarterlyFromFacts(facts, { average: true }).get("2025-12-31")).toBe(104e6);
    expect(quarterlyFromFacts([Q(1, 100e6, "2025-05-01")], { average: true, splits: [{ date: "2025-06-01", ratio: 8 }] }).get("2025-03-31")).toBe(800e6);
    expect([...instantsFromFacts([{ end: "2025-03-30", val: 5, filed: "2025-05-01" }, { end: "2025-03-30", val: 6, filed: "2025-08-01" }])]).toEqual([["2025-03-31", 6]]);
  });
  it("주총 자료(DEF 14A)가 늦게 제출돼도 정기보고서 값을 쓴다", () => {
    const facts = [{ ...Q(1, 10, "2025-05-01"), form: "10-Q" }, { ...Q(1, 12, "2026-10-19"), form: "DEF 14A" }];
    expect(quarterlyFromFacts(facts).get("2025-03-31")).toBe(10);
    expect(quarterlyFromFacts([...facts, { ...Q(1, 11, "2025-08-01"), form: "10-Q/A" }]).get("2025-03-31")).toBe(11);
  });
  it("천 주 단위로 잘못 올린 주식 수를 바로잡는다", () => {
    expect(quarterlyFromFacts([Q(1, 542307)], { average: true }).get("2025-03-31")).toBe(542307000);
  });
  it("지배주주 몫이 없으면 비지배지분을 빼서 자본을, 비지배지분이 없을 때만 전체 순이익을 쓴다", () => {
    const d = "2025-03-31";
    const m = (v) => new Map(v == null ? [] : [[d, v]]);
    const row = (x) => secFinancialRows({ eps: m(1), shares_out: m(10), profit_loss: m(12), equity_total: m(110), ...x })[0];
    expect(row({ minority: m(10) })).toMatchObject({ net_income: null, bps: 10 });
    expect(row({})).toMatchObject({ net_income: 12, bps: 11 });
    expect(row({ minority: new Map([["2024-12-31", 0]]) })).toMatchObject({ net_income: 12, bps: 11 });
    expect(row({ minority: new Map([["2024-12-31", 5]]) })).toMatchObject({ net_income: null, bps: null }); // 있던 회사인데 이번 값 모름
    expect(row({ net_income: m(9), equity: m(90), minority: m(10) })).toMatchObject({ net_income: 9, bps: 9 });
  });
  it("야후 행은 빈 칸만 채우고, 새 분기는 넣고, 같은 값이면 쓰지 않는다", async () => {
    const env = { DB: makeDb() };
    const ins = env.DB.raw.prepare("INSERT INTO financials (security_id, period_end, period_type, revenue, eps, net_debt, source, fetched_at, currency) VALUES (1, ?, 'Q', ?, ?, 7, 'yahoo', 'old', 'USD')");
    ins.run("2025-03-31", 10, 1);
    ins.run("2025-06-30", null, 2);
    const row = (period_end, revenue, eps) => ({ period_end, revenue, eps, net_income: 3, operating_income: 4, shares_out: 5, bps: 6 });
    const rows = [row("2025-03-31", 99, 99), row("2025-06-30", 20, 99), row("2025-09-30", 30, 3)];
    await secUpsertStmt(env, 1, "USD", rows, "new").run();
    const all = env.DB.raw.prepare("SELECT revenue r, eps e, net_debt d, bps b, source s FROM financials ORDER BY period_end").all();
    expect(all).toEqual([{ r: 10, e: 1, d: 7, b: 6, s: "yahoo" }, { r: 20, e: 2, d: 7, b: 6, s: "yahoo" }, { r: 30, e: 3, d: null, b: 6, s: "sec" }]);
    expect((await secUpsertStmt(env, 1, "USD", rows, "again").run()).meta.changes).toBe(0);
    expect((await secUpsertStmt(env, 1, "USD", [row("2025-09-30", 31, 3)], "fix").run()).meta.changes).toBe(1); // 정정 공시
  });
});
