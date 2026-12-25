<script>
  import { onMount, tick } from "svelte";

  let {
    value = $bindable(""),
    placeholder = "월 선택",
    ariaLabel = "월 선택",
    onchange,
  } = $props();

  const pad = (n) => String(n).padStart(2, "0");
  const nowYear = new Date().getFullYear();

  let open = $state(false);
  let up = $state(false);
  let viewY = $state(nowYear);
  let root = $state();
  let triggerEl = $state();
  let popEl = $state();

  const parsed = $derived.by(() => {
    if (!value || !/^\d{4}-\d{2}$/.test(value)) return null;
    return { y: Number(value.slice(0, 4)), m: Number(value.slice(5, 7)) };
  });

  const display = $derived(parsed ? `${parsed.y}년 ${parsed.m}월` : "");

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
    const popW = popEl.offsetWidth || 264;
    const popH = popEl.offsetHeight || 228;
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
    viewY = parsed ? parsed.y : nowYear;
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

  function pick(m) {
    const next = `${viewY}-${pad(m)}`;
    value = next;
    close(true);
    onchange?.(next);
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
        <button type="button" class="navbtn" aria-label="이전 해" onclick={() => (viewY -= 1)}>‹</button>
        <strong class="num">{viewY}년</strong>
        <button type="button" class="navbtn" aria-label="다음 해" onclick={() => (viewY += 1)}>›</button>
      </div>
      <div class="grid">
        {#each Array.from({ length: 12 }, (_, i) => i + 1) as m (m)}
          {@const iso = `${viewY}-${pad(m)}`}
          <button
            type="button"
            class="mon num"
            class:sel={value === iso}
            data-month={iso}
            aria-pressed={value === iso}
            onclick={() => pick(m)}
          >{m}월</button>
        {/each}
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
    width:min(264px,calc(100vw - 16px));padding:12px;color:var(--ink);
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

  .head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
  .head strong{font-size:15px;font-weight:650;letter-spacing:-.015em}
  .navbtn{
    width:32px;height:32px;border-radius:10px;display:grid;place-items:center;
    font-size:18px;line-height:1;color:var(--sub);transition:background .12s,color .12s;
  }
  .navbtn:hover{background:color-mix(in srgb,var(--ink) 8%,transparent);color:var(--ink)}
  .navbtn:focus-visible{outline:2px solid var(--accent);outline-offset:1px}

  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
  .mon{
    height:38px;border-radius:11px;font-size:14px;font-weight:540;color:var(--ink);
    display:grid;place-items:center;transition:background .12s,color .12s;
  }
  .mon:hover:not(.sel){background:color-mix(in srgb,var(--ink) 8%,transparent)}
  .mon.sel{background:var(--accent);color:#fff;font-weight:650;box-shadow:0 2px 8px color-mix(in srgb,var(--accent) 35%,transparent)}
  .mon:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
</style>
