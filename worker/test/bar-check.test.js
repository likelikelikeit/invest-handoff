import { describe, it, expect } from "vitest";
import { nextBarCheck } from "../scripts/lib-bar-check.mjs";

describe("0 일봉 확인 기록", () => {
  const z = [{ ticker: "FAKE", date: "2026-12-24" }];
  it("같은 날은 이어 쓰고, 날이 바뀌면 새로 시작한다", () => {
    const a = nextBarCheck(null, [], 0, "2026-12-28T09:10:05+09:00");
    expect(a).toEqual({ alert: false, report: { at: "2026-12-28T09:10:05+09:00", day: "2026-12-28", checks: [{ t: "09:10", zero: 0, kr_today: 0 }], zero: [] } });
    const b = nextBarCheck(a.report, [], 4, "2026-12-28T10:10:05+09:00");
    expect(b.report.checks.map((c) => c.t)).toEqual(["09:10", "10:10"]);
    expect(nextBarCheck(b.report, [], 0, "2026-12-29T00:10:05+09:00").report.checks).toHaveLength(1);
  });
  it("0이 처음 보일 때만 알리고, 다음 날에도 남아 있으면 다시 알린다", () => {
    const a = nextBarCheck(null, z, 4, "2026-12-28T10:10:05+09:00");
    expect(a.alert).toBe(true);
    expect(nextBarCheck(a.report, z, 4, "2026-12-28T11:10:05+09:00").alert).toBe(false);
    expect(nextBarCheck(a.report, z, 4, "2026-12-29T09:10:05+09:00").alert).toBe(true);
  });
});
