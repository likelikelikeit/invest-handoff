<script>
  import { onMount, tick } from "svelte";
  import { todayKst } from "../lib/today.js";

  let {
    value = $bindable(""),
    max = "",
    placeholder = "날짜 선택",
    ariaLabel = "날짜 선택",
    clearable = false,
    onchange,
  } = $props();

  const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
  const pad = (n) => String(n).padStart(2, "0");
  const today = todayKst();

  let open = $state(false);
  let up = $state(false);
  let viewY = $state(Number(today.slice(0, 4)));
  let viewM = $state(Number(today.slice(5, 7)) - 1);
  let root = $state();
  let triggerEl = $state();
  let popEl = $state();

  function parseDate(s) {
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const y = Number(s.slice(0, 4));
    const m = Number(s.slice(5, 7)) - 1;
    const d = Number(s.slice(8, 10));
    const dt = new Date(y, m, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m || dt.getDate() !== d) return null;
    return { y, m, d, dow: dt.getDay() };
  }

  const display = $derived.by(() => {
    const p = parseDate(value);
    if (!p) return "";
    return `${p.y}. ${pad(p.m + 1)}. ${pad(p.d)} (${WEEKDAYS[p.dow]})`;
  });

  const cells = $derived.by(() => {
    const firstDow = new Date(viewY, viewM, 1).getDay();
    const dim = new Date(viewY, viewM + 1, 0).getDate();
    const out = [];
    for (let i = 0; i < firstDow; i++) out.push(null);
    for (let d = 1; d <= dim; d++) {
      const iso = `${viewY}-${pad(viewM + 1)}-${pad(d)}`;
      out.push({
        day: d,
        iso,
        dow: (firstDow + d - 1) % 7,
        isToday: iso === today,
        selected: iso === value,
        disabled: Boolean(max && iso > max),
      });
    }
    return out;
  });

  const canToday = $derived(!max || today <= max);

  function showTopLayer(el) {
    if (!el || typeof el.showPopover !== "function") return;
    try {
      if (!el.matches?.(":popover-open")) el.showPopover();
    } catch { /* ignore */ }
  }

  function hideTopLayer(el) {
    if (!el || typeof el.hidePopover !== "function") return;
    try {
      if (el.matches?.(":popover-open")) el.hidePopover();
    } catch { /* ignore */ }
  }

  function place(first = false) {
    if (!open || !triggerEl || !popEl) return;
    const r = triggerEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vh > 0 && (r.bottom < 0 || r.top > vh)) {
      close(false);
      return;
    }
    const popW = popEl.offsetWidth || 292;
    const popH = popEl.offsetHeight || 320;
    if (first) {
      const below = vh - r.bottom - 12;
      const above = r.top - 12;
      up = below < popH + 8 && above > below;
    }
    const left = Math.max(8, Math.min(r.left, Math.max(8, vw - popW - 8)));
    const top = up ? Math.max(8, r.top - 6 - popH) : Math.max(8, r.bottom + 6);
    popEl.style.left = `${left}px`;
    popEl.style.top = `${top}px`;
  }

  async function openMenu() {
    if (open) return;
    const base = parseDate(value) || parseDate(today);
    if (base) { viewY = base.y; viewM = base.m; }
    open = true;
    await tick();
    if (!open || !popEl) return;
    showTopLayer(popEl);
    place(true);
  }

  function close(refocus = false) {
    if (!open) return;
    hideTopLayer(popEl);
    open = false;
    if (refocus && triggerEl?.isConnected) triggerEl.focus({ preventScroll: true });
  }

  function shiftMonth(delta) {
    const dt = new Date(viewY, viewM + delta, 1);
    viewY = dt.getFullYear();
    viewM = dt.getMonth();
    tick().then(() => place(false));
  }

  function shiftYear(delta) {
    viewY += delta;
    tick().then(() => place(false));
  }

  function pick(iso) {
    if (max && iso > max) return;
    value = iso;
    close(true);
    onchange?.(iso);
  }

  function clear() {
    value = "";
    close(true);
    onchange?.("");
  }

  onMount(() => {
    const outside = (e) => { if (open && root && !root.contains(e.target)) close(false); };
    const onDocKey = (e) => {
      if (!open) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      } else if (e.key === "Tab") {
        close(false);
      }
    };
    const onResize = () => { if (open) place(true); };
    const onScroll = (e) => {
      if (!open) return;
      if (popEl && popEl.contains(e.target)) return;
      place(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onDocKey, true);
    window.addEventListener("resize", onResize);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onDocKey, true);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("scroll", onScroll, true);
    };
  });
</script>

<span class="picker" bind:this={root}>
  <button
    type="button"
    class="trigger"
    class:empty={!display}
    bind:this={triggerEl}
    aria-label={ariaLabel}
    aria-haspopup="dialog"
    aria-expanded={open}
    onclick={() => (open ? close(false) : openMenu())}
  >
    <span class="num">{display || placeholder}</span>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="5" width="18" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/>
      <path d="M8 3v4M16 3v4M3 10h18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
    </svg>
  </button>

  {#if open}
    <div
      class="pop"
      class:up
      popover="manual"
      bind:this={popEl}
      role="dialog"
      aria-label={ariaLabel}
    >
      <div class="head">
        <div class="nav">
          <button type="button" class="navbtn" aria-label="이전 해" onclick={() => shiftYear(-1)}>«</button>
          <button type="button" class="navbtn" aria-label="이전 달" onclick={() => shiftMonth(-1)}>‹</button>
        </div>
        <strong class="num">{viewY}년 {viewM + 1}월</strong>
        <div class="nav">
          <button type="button" class="navbtn" aria-label="다음 달" onclick={() => shiftMonth(1)}>›</button>
          <button type="button" class="navbtn" aria-label="다음 해" onclick={() => shiftYear(1)}>»</button>
        </div>
      </div>

      <div class="wds" aria-hidden="true">
        {#each WEEKDAYS as w, i}
          <span class:sun={i === 0} class:sat={i === 6}>{w}</span>
        {/each}
      </div>

      <div class="grid">
        {#each cells as cell, idx (idx)}
          {#if cell}
            <button
              type="button"
              class="day num"
              class:today={cell.isToday}
              class:sel={cell.selected}
              class:sun={cell.dow === 0}
              class:sat={cell.dow === 6}
              disabled={cell.disabled}
              data-date={cell.iso}
              aria-label={cell.iso}
              aria-pressed={cell.selected}
              onclick={() => pick(cell.iso)}
            >{cell.day}</button>
          {:else}
            <span class="blank" aria-hidden="true"></span>
          {/if}
        {/each}
      </div>

      <div class="foot">
        <button type="button" class="fbtn" disabled={!canToday} onclick={() => pick(today)}>오늘</button>
        {#if clearable}
          <button type="button" class="fbtn muted" disabled={!value} onclick={clear}>지우기</button>
        {/if}
      </div>
    </div>
  {/if}
</span>

<style>
  .picker{position:relative;display:block;min-width:0}
  .trigger{
    width:100%;min-height:44px;display:flex;align-items:center;justify-content:space-between;gap:10px;
    padding:8px 11px 8px 13px;border:1px solid color-mix(in srgb,var(--line) 84%,transparent);border-radius:12px;
    background:color-mix(in srgb,var(--card) 74%,transparent);
    backdrop-filter:blur(16px) saturate(165%);-webkit-backdrop-filter:blur(16px) saturate(165%);
    font-size:15px;text-align:left;color:var(--ink);
    box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 48%,transparent),0 2px 8px rgba(0,0,0,.04);
    transition:border-color .15s,box-shadow .15s,background .15s,transform .1s;
  }
  .trigger.empty span{color:var(--sub2)}
  .trigger:hover{background:color-mix(in srgb,var(--card) 86%,var(--bg2))}
  .trigger:active{transform:scale(.99)}
  .trigger[aria-expanded="true"]{
    border-color:color-mix(in srgb,var(--accent) 55%,transparent);
    box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 16%,transparent),inset 0 1px 0 color-mix(in srgb,#fff 52%,transparent);
  }
  .trigger span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .trigger svg{width:17px;height:17px;flex:none;color:var(--sub2);transition:color .15s}
  .trigger[aria-expanded="true"] svg{color:var(--accent)}
  .trigger:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

  .pop,
  .pop:popover-open{
    position:fixed;inset:auto;margin:0;z-index:200;
    width:min(300px,calc(100vw - 16px));padding:12px;color:var(--ink);
    border:1px solid color-mix(in srgb,var(--line) 70%,transparent);border-radius:18px;
    background:color-mix(in srgb,var(--card) 84%,transparent);
    backdrop-filter:blur(30px) saturate(195%);-webkit-backdrop-filter:blur(30px) saturate(195%);
    box-shadow:0 22px 54px -12px rgba(0,0,0,.26),0 2px 6px rgba(0,0,0,.08),inset 0 1px 0 color-mix(in srgb,#fff 46%,transparent);
    transform-origin:top center;
    animation:popDown .18s cubic-bezier(.2,.9,.3,1.2);
  }
  .pop.up,
  .pop.up:popover-open{
    transform-origin:bottom center;
    animation:popUp .18s cubic-bezier(.2,.9,.3,1.2);
  }
  @keyframes popDown{from{opacity:0;transform:scale(.95) translateY(-5px)}to{opacity:1;transform:none}}
  @keyframes popUp{from{opacity:0;transform:scale(.95) translateY(5px)}to{opacity:1;transform:none}}

  .head{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:10px}
  .head strong{font-size:15px;font-weight:650;letter-spacing:-.015em}
  .nav{display:flex;gap:2px}
  .navbtn{
    width:30px;height:30px;border-radius:9px;display:grid;place-items:center;
    font-size:17px;line-height:1;color:var(--sub);transition:background .12s,color .12s;
  }
  .navbtn:hover{background:color-mix(in srgb,var(--ink) 8%,transparent);color:var(--ink)}
  .navbtn:focus-visible{outline:2px solid var(--accent);outline-offset:1px}

  .wds,.grid{display:grid;grid-template-columns:repeat(7,1fr);gap:2px;text-align:center}
  .wds{margin-bottom:4px;font-size:11.5px;font-weight:600;color:var(--sub2)}
  .wds .sun{color:color-mix(in srgb,var(--up) 82%,var(--sub2))}
  .wds .sat{color:color-mix(in srgb,var(--down) 82%,var(--sub2))}
  .day{
    height:34px;border-radius:10px;font-size:13.5px;font-weight:520;color:var(--ink);
    display:grid;place-items:center;transition:background .12s,color .12s;
  }
  .day.sun:not(.sel){color:var(--up)}
  .day.sat:not(.sel){color:var(--down)}
  .day:hover:not(:disabled):not(.sel){background:color-mix(in srgb,var(--ink) 8%,transparent)}
  .day.today:not(.sel){box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent) 55%,transparent);color:var(--accent);font-weight:650}
  .day.sel{background:var(--accent);color:#fff;font-weight:650;box-shadow:0 2px 8px color-mix(in srgb,var(--accent) 35%,transparent)}
  .day:disabled{opacity:.28;cursor:not-allowed}
  .day:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
  .blank{height:34px}

  .foot{
    display:flex;align-items:center;justify-content:space-between;gap:8px;
    margin-top:10px;padding-top:9px;border-top:1px solid color-mix(in srgb,var(--line-soft) 90%,transparent);
  }
  .fbtn{
    min-height:30px;padding:0 12px;border-radius:9px;font-size:13px;font-weight:600;
    color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent);
    transition:background .12s;
  }
  .fbtn:hover:not(:disabled){background:color-mix(in srgb,var(--accent) 18%,transparent)}
  .fbtn.muted{color:var(--sub);background:transparent}
  .fbtn.muted:hover:not(:disabled){background:color-mix(in srgb,var(--ink) 7%,transparent);color:var(--ink)}
  .fbtn:disabled{opacity:.35;cursor:not-allowed}
  .fbtn:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
</style>
