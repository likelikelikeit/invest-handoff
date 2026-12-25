import { describe, it, expect, vi } from "vitest";
import { mount, flushSync } from "svelte";
import DateField from "./DateField.svelte";
import TimeField from "./TimeField.svelte";
import MonthField from "./MonthField.svelte";

async function settle() {
  flushSync();
  await Promise.resolve();
  flushSync();
}

describe("DateField", () => {
  it("날짜를 선택하고 max 이후 날짜는 비활성화한다", async () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const change = vi.fn();
    mount(DateField, {
      target,
      props: { value: "2026-05-10", max: "2026-05-15", ariaLabel: "기록 날짜", onchange: change },
    });
    flushSync();
    const trigger = target.querySelector('[aria-haspopup="dialog"]');
    expect(trigger.textContent).toContain("2026. 05. 10");
    trigger.click();
    await settle();

    expect(target.querySelector('[data-date="2026-05-16"]').disabled).toBe(true);
    expect(target.querySelector('[data-date="2026-05-15"]').disabled).toBe(false);

    target.querySelector('[data-date="2026-05-12"]').click();
    await settle();
    expect(change).toHaveBeenCalledWith("2026-05-12");
    expect(trigger.textContent).toContain("2026. 05. 12");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    target.remove();
  });
});

describe("TimeField", () => {
  it("시와 분을 고르고 지울 수 있다", async () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const change = vi.fn();
    mount(TimeField, {
      target,
      props: { value: "", ariaLabel: "일정 시각", clearable: true, onchange: change },
    });
    flushSync();
    const trigger = target.querySelector('[aria-haspopup="dialog"]');
    trigger.click();
    await settle();

    target.querySelector('[data-hour="14"]').click();
    await settle();
    expect(change).toHaveBeenCalledWith("14:00");

    target.querySelector('[data-min="35"]').click();
    await settle();
    expect(change).toHaveBeenCalledWith("14:35");
    expect(trigger.textContent).toContain("14:35");

    [...target.querySelectorAll("button")].find((b) => b.textContent.trim() === "지우기").click();
    await settle();
    expect(change).toHaveBeenCalledWith("");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    target.remove();
  });
});

describe("MonthField", () => {
  it("연도를 바꾸고 월을 선택한다", async () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const change = vi.fn();
    mount(MonthField, {
      target,
      props: { value: "2026-06", ariaLabel: "점도표 FOMC 달", onchange: change },
    });
    flushSync();
    const trigger = target.querySelector('[aria-haspopup="dialog"]');
    expect(trigger.textContent).toContain("2026년 6월");
    trigger.click();
    await settle();

    target.querySelector('[aria-label="다음 해"]').click();
    await settle();
    target.querySelector('[data-month="2027-09"]').click();
    await settle();
    expect(change).toHaveBeenCalledWith("2027-09");
    expect(trigger.textContent).toContain("2027년 9월");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    target.remove();
  });
});
