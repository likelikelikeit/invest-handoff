<script>
  import { onMount, tick } from "svelte";

  let {
    value = $bindable(""),
    placeholder = "시각 선택",
    ariaLabel = "시각 선택",
    clearable = true,
    onchange,
  } = $props();

  const pad = (n) => String(n).padStart(2, "0");
  const HOURS = Array.from({ length: 24 }, (_, i) => pad(i));

  let open = $state(false);
  let up = $state(false);
  let root = $state();
  let triggerEl = $state();
  let popEl = $state();
  let hourListEl = $state();
  let minListEl = $state();

  const parsed = $derived.by(() => {
    if (!value || !/^\d{2}:\d{2}$/.test(value)) return { h: "", m: "" };
    return { h: value.slice(0, 2), m: value.slice(3, 5) };
  });

  const MINUTES = $derived.by(() => {
    const base = Array.from({ length: 12 }, (_, i) => pad(i * 5));
    if (parsed.m && !base.includes(parsed.m)) {
      base.push(parsed.m);
      base.sort();
    }
    return base;
  });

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
    const popW = popEl.offsetWidth || 220;
    const popH = popEl.offsetHeight || 280;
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
    open = true;
    await tick();
    if (!open || !popEl) return;
    showTopLayer(popEl);
    place(true);
    hourListEl?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: "center" });
    minListEl?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: "center" });
  }

  function close(refocus = false) {
    if (!open) return;
    hideTopLayer(popEl);
    open = false;
    if (refocus && triggerEl?.isConnected) triggerEl.focus({ preventScroll: true });
  }

  function pickHour(h) {
    const next = `${h}:${parsed.m || "00"}`;
    value = next;
    onchange?.(next);
  }

  function pickMin(m) {
    const next = `${parsed.h || "09"}:${m}`;
    value = next;
    onchange?.(next);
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
    class:empty={!value}
    bind:this={triggerEl}
    aria-label={ariaLabel}
    aria-haspopup="dialog"
    aria-expanded={open}
    onclick={() => (open ? close(false) : openMenu())}
  >
    <span class="num">{value || placeholder}</span>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/>
      <path d="M12 7v5l3.5 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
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
      <div class="cols">
        <div class="col">
          <div class="ch">시</div>
          <div class="clist" bind:this={hourListEl}>
            {#each HOURS as h (h)}
              <button
                type="button"
                class="opt num"
                class:sel={parsed.h === h}
                data-hour={h}
                aria-pressed={parsed.h === h}
                onclick={() => pickHour(h)}
              >{h}</button>
            {/each}
          </div>
        </div>
        <div class="col">
          <div class="ch">분</div>
          <div class="clist" bind:this={minListEl}>
            {#each MINUTES as m (m)}
              <button
                type="button"
                class="opt num"
                class:sel={parsed.m === m}
                data-min={m}
                aria-pressed={parsed.m === m}
                onclick={() => pickMin(m)}
              >{m}</button>
            {/each}
          </div>
        </div>
      </div>

      <div class="foot">
        {#if clearable}
          <button type="button" class="fbtn muted" disabled={!value} onclick={clear}>지우기</button>
        {:else}
          <span></span>
        {/if}
        <button type="button" class="fbtn" onclick={() => close(true)}>완료</button>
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
    width:min(220px,calc(100vw - 16px));padding:10px;color:var(--ink);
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

  .cols{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .col{display:flex;flex-direction:column;min-width:0}
  .ch{font-size:11.5px;font-weight:620;color:var(--sub2);text-align:center;padding:2px 0 6px}
  .clist{
    display:flex;flex-direction:column;gap:2px;max-height:208px;overflow-y:auto;
    overscroll-behavior:contain;padding:2px;
  }
  .opt{
    min-height:34px;border-radius:10px;font-size:14.5px;font-weight:520;color:var(--ink);
    display:grid;place-items:center;transition:background .1s,color .1s;
  }
  .opt:hover{background:color-mix(in srgb,var(--ink) 8%,transparent)}
  .opt.sel{
    background:color-mix(in srgb,var(--accent) 14%,transparent);
    color:var(--accent);font-weight:660;
  }
  .opt:focus-visible{outline:2px solid var(--accent);outline-offset:1px}

  .foot{
    display:flex;align-items:center;justify-content:space-between;gap:8px;
    margin-top:8px;padding-top:8px;border-top:1px solid color-mix(in srgb,var(--line-soft) 90%,transparent);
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
