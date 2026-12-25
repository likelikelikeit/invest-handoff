import { describe, it, expect, vi } from "vitest";
import { mount, flushSync } from "svelte";
import SelectField from "./SelectField.svelte";

async function settle() {
  flushSync();
  await Promise.resolve();
  flushSync();
}

describe("SelectField", () => {
  it("선택 목록을 열고 값을 고른다", async () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const change = vi.fn();
    mount(SelectField, { target, props: {
      value: "held", ariaLabel: "목록 종류", onchange: change,
      options: [{ value: "held", label: "보유" }, { value: "watch", label: "관심" }],
    } });
    flushSync();
    target.querySelector('[aria-haspopup="listbox"]').click();
    await settle();
    expect(target.querySelectorAll('[role="option"]')).toHaveLength(2);
    target.querySelectorAll('[role="option"]')[1].click();
    await settle();
    expect(change).toHaveBeenCalledWith("watch");
    expect(target.textContent).toContain("관심");
    target.remove();
  });

  it("12개 이상 옵션에서 검색으로 거른다", async () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const options = Array.from({ length: 14 }, (_, i) => ({
      value: String(i),
      label: i === 12 ? "삼성전자" : `종목 ${i + 1}`,
    }));
    mount(SelectField, { target, props: {
      value: "0", ariaLabel: "종목", options,
    } });
    flushSync();
    target.querySelector('[aria-haspopup="listbox"]').click();
    await settle();
    const input = target.querySelector('input[type="search"]');
    expect(input).toBeTruthy();
    input.value = "삼성";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    const opts = target.querySelectorAll('[role="option"]');
    expect(opts).toHaveLength(1);
    expect(opts[0].textContent).toContain("삼성전자");

    input.value = "없는종목";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect(target.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(target.textContent).toContain("일치하는 항목이 없습니다");
    target.remove();
  });

  it("키보드 ArrowDown+Enter로 선택하고 Escape로 닫는다", async () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const change = vi.fn();
    mount(SelectField, { target, props: {
      value: "a", ariaLabel: "정렬", onchange: change,
      options: [
        { value: "a", label: "최신순" },
        { value: "b", label: "이름순", disabled: true },
        { value: "c", label: "점수순" },
      ],
    } });
    flushSync();
    const trigger = target.querySelector('[aria-haspopup="listbox"]');
    trigger.click();
    await settle();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await settle();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    expect(change).toHaveBeenCalledWith("c");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    trigger.click();
    await settle();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    await settle();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(esc.defaultPrevented).toBe(true);
    target.remove();
  });
});
