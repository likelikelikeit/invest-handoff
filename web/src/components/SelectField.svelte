<script>
  import { onMount, tick } from "svelte";

  let {
    value = $bindable(), options = [], placeholder = "고르세요", ariaLabel = "옵션 선택",
    compact = false, inline = false, onchange,
  } = $props();

  const SEARCH_THRESHOLD = 12;

  let open = $state(false);
  let up = $state(false);
  let query = $state("");
  let activeIdx = $state(-1);
  let root = $state();
  let triggerEl = $state();
  let popEl = $state();
  let searchEl = $state();
  let listEl = $state();

  const selected = $derived(options.find((o) => String(o.value) === String(value)) || null);
  const showSearch = $derived(options.length >= SEARCH_THRESHOLD);
  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!showSearch || !q) return options;
    return options.filter((o) => String(o.label ?? "").toLowerCase().includes(q));
  });
  const enabledIndices = $derived(
    filtered.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0)
  );

  function showTopLayer(el) {
    if (!el || typeof el.showPopover !== "function") return;
    try {
      if (!el.matches?.(":popover-open")) el.showPopover();
    } catch { /* unsupported or already open */ }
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
    const minW = Math.max(r.width, inline ? 160 : 160);
    popEl.style.minWidth = `${minW}px`;
    if (first) {
      const below = vh - r.bottom - 12;
      const above = r.top - 12;
      up = below < 220 && above > below;
      const maxH = Math.max(160, Math.min(up ? above : below, 340));
      popEl.style.maxHeight = `${maxH}px`;
    }
    const popW = popEl.offsetWidth || minW;
    const maxH = parseFloat(popEl.style.maxHeight) || 340;
    const popH = Math.min(popEl.scrollHeight || 0, maxH);
    let left = inline ? r.right - popW : r.left;
    left = Math.max(8, Math.min(left, Math.max(8, vw - popW - 8)));
    const top = up ? Math.max(8, r.top - 6 - popH) : Math.max(8, r.bottom + 6);
    popEl.style.left = `${left}px`;
    popEl.style.top = `${top}px`;
  }

  async function openMenu() {
    if (open) return;
    query = "";
    open = true;
    const curIdx = options.findIndex((o) => String(o.value) === String(value) && !o.disabled);
    activeIdx = curIdx >= 0 ? curIdx : options.findIndex((o) => !o.disabled);
    await tick();
    if (!open || !popEl) return;
    showTopLayer(popEl);
    place(true);
    if (showSearch && searchEl) {
      searchEl.focus({ preventScroll: true });
      requestAnimationFrame(() => place(false));
    }
    const curEl = listEl?.querySelector('[aria-selected="true"]');
    curEl?.scrollIntoView?.({ block: "nearest" });
  }

  function close(refocus = false) {
    if (!open) return;
    hideTopLayer(popEl);
    open = false;
    query = "";
    activeIdx = -1;
    if (refocus && triggerEl?.isConnected) triggerEl.focus({ preventScroll: true });
  }

  function toggle() {
    if (open) close(false);
    else openMenu();
  }

  function choose(option) {
    if (option.disabled) return;
    value = option.value;
    close(true);
    onchange?.(option.value);
  }

  function moveActive(dir) {
    if (!enabledIndices.length) { activeIdx = -1; return; }
    const pos = enabledIndices.indexOf(activeIdx);
    const nextPos = pos === -1
      ? (dir > 0 ? 0 : enabledIndices.length - 1)
      : (pos + dir + enabledIndices.length) % enabledIndices.length;
    activeIdx = enabledIndices[nextPos];
    tick().then(() => {
      listEl?.querySelector(`[data-idx="${activeIdx}"]`)?.scrollIntoView?.({ block: "nearest" });
    });
  }

  function jumpEdge(end) {
    if (!enabledIndices.length) { activeIdx = -1; return; }
    activeIdx = end ? enabledIndices[enabledIndices.length - 1] : enabledIndices[0];
    tick().then(() => {
      listEl?.querySelector(`[data-idx="${activeIdx}"]`)?.scrollIntoView?.({ block: "nearest" });
    });
  }

  function handleNavKey(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return true;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      moveActive(1);
      return true;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      moveActive(-1);
      return true;
    }
    if (e.key === "Home" && document.activeElement !== searchEl) {
      e.preventDefault();
      e.stopPropagation();
      jumpEdge(false);
      return true;
    }
    if (e.key === "End" && document.activeElement !== searchEl) {
      e.preventDefault();
      e.stopPropagation();
      jumpEdge(true);
      return true;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const target = activeIdx >= 0 ? filtered[activeIdx] : filtered.find((o) => !o.disabled);
      if (target && !target.disabled) choose(target);
      return true;
    }
    if (e.key === "Tab") {
      close(false);
      return false;
    }
    return false;
  }

  function onTriggerKey(e) {
    if (open) {
      handleNavKey(e);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openMenu();
    }
  }

  function onSearchInput() {
    const firstEnabled = filtered.findIndex((o) => !o.disabled);
    activeIdx = firstEnabled;
    tick().then(() => place(false));
  }

  onMount(() => {
    const outside = (e) => {
      if (open && root && !root.contains(e.target)) close(false);
    };
    const onDocKey = (e) => {
      if (!open) return;
      handleNavKey(e);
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

<span class="select" class:compact class:inline bind:this={root}>
  <button
    type="button"
    class="trigger"
    bind:this={triggerEl}
    aria-label={ariaLabel}
    aria-haspopup="listbox"
    aria-expanded={open}
    onclick={toggle}
    onkeydown={onTriggerKey}
  >
    <span>{selected?.label || placeholder}</span>
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
  </button>
  {#if open}
    <span
      class="options"
      class:up
      popover="manual"
      bind:this={popEl}
      role="listbox"
      aria-label={ariaLabel}
    >
      {#if showSearch}
        <span class="sbox">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2.1"/><path d="m20 20-3.5-3.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>
          <input
            type="search"
            class="search"
            bind:this={searchEl}
            bind:value={query}
            oninput={onSearchInput}
            placeholder="검색…"
            aria-label="항목 검색"
          />
        </span>
      {/if}
      <span class="list" bind:this={listEl}>
        {#each filtered as option, i (String(option.value))}
          <button
            type="button"
            role="option"
            data-idx={i}
            class:act={i === activeIdx}
            aria-selected={String(option.value) === String(value)}
            disabled={option.disabled}
            onmouseenter={() => { if (!option.disabled) activeIdx = i; }}
            onclick={() => choose(option)}
          >
            <span>{option.label}</span>
            {#if String(option.value) === String(value)}<b aria-hidden="true">✓</b>{/if}
          </button>
        {:else}
          <span class="empty">일치하는 항목이 없습니다</span>
        {/each}
      </span>
    </span>
  {/if}
</span>

<style>
  .select{position:relative;display:block;min-width:0}
  .trigger{
    width:100%;min-height:44px;display:flex;align-items:center;justify-content:space-between;gap:10px;
    padding:8px 11px 8px 13px;border:1px solid color-mix(in srgb,var(--line) 84%,transparent);border-radius:12px;
    background:color-mix(in srgb,var(--card) 74%,transparent);
    backdrop-filter:blur(16px) saturate(165%);-webkit-backdrop-filter:blur(16px) saturate(165%);
    font-size:15px;text-align:left;
    box-shadow:inset 0 1px 0 color-mix(in srgb,#fff 48%,transparent),0 2px 8px rgba(0,0,0,.04);
    transition:border-color .15s,box-shadow .15s,background .15s,transform .1s;
  }
  .trigger:hover{background:color-mix(in srgb,var(--card) 86%,var(--bg2))}
  .trigger:active{transform:scale(.99)}
  .trigger[aria-expanded="true"]{
    border-color:color-mix(in srgb,var(--accent) 55%,transparent);
    box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 16%,transparent),inset 0 1px 0 color-mix(in srgb,#fff 52%,transparent);
  }
  .trigger span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .trigger svg{width:16px;height:16px;flex:none;color:var(--sub2);transition:transform .2s cubic-bezier(.2,.8,.2,1),color .15s}
  .trigger[aria-expanded="true"] svg{transform:rotate(180deg);color:var(--accent)}
  .trigger:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

  .options,
  .options:popover-open{
    position:fixed;inset:auto;margin:0;z-index:200;
    display:flex;flex-direction:column;
    width:max-content;max-width:min(360px,calc(100vw - 16px));max-height:340px;
    padding:0;overflow:hidden;color:var(--ink);
    border:1px solid color-mix(in srgb,var(--line) 70%,transparent);border-radius:16px;
    background:color-mix(in srgb,var(--card) 82%,transparent);
    backdrop-filter:blur(30px) saturate(195%);-webkit-backdrop-filter:blur(30px) saturate(195%);
    box-shadow:0 20px 52px -12px rgba(0,0,0,.24),0 2px 6px rgba(0,0,0,.08),inset 0 1px 0 color-mix(in srgb,#fff 46%,transparent);
    transform-origin:top center;
    animation:popDown .18s cubic-bezier(.2,.9,.3,1.2);
  }
  .options.up,
  .options.up:popover-open{
    transform-origin:bottom center;
    animation:popUp .18s cubic-bezier(.2,.9,.3,1.2);
  }
  @keyframes popDown{from{opacity:0;transform:scale(.95) translateY(-5px)}to{opacity:1;transform:none}}
  @keyframes popUp{from{opacity:0;transform:scale(.95) translateY(5px)}to{opacity:1;transform:none}}

  .sbox{
    display:flex;align-items:center;gap:7px;padding:8px 10px;flex:none;
    border-bottom:1px solid color-mix(in srgb,var(--line-soft) 90%,transparent);
  }
  .sbox svg{width:14px;height:14px;flex:none;color:var(--sub2)}
  .search{
    flex:1;min-width:0;border:0;background:transparent;outline:none;
    font-size:14px;color:var(--ink);padding:2px 0;-webkit-appearance:none;appearance:none;
  }
  .search::placeholder{color:var(--sub2)}
  .search::-webkit-search-cancel-button,.search::-webkit-search-decoration{-webkit-appearance:none;display:none}
  @media (max-width:860px){.search{font-size:16px}}

  .list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:6px;display:flex;flex-direction:column;gap:1px}
  .list button{
    width:100%;min-height:38px;display:flex;align-items:center;gap:12px;
    padding:8px 10px;border-radius:11px;text-align:left;font-size:14px;color:var(--ink);
    transition:background .1s;
  }
  .list button:hover,.list button.act{background:color-mix(in srgb,var(--ink) 7%,transparent)}
  .list button[aria-selected="true"]{
    color:var(--accent);font-weight:620;
    background:color-mix(in srgb,var(--accent) 11%,transparent);
  }
  .list button[aria-selected="true"]:hover,.list button[aria-selected="true"].act{
    background:color-mix(in srgb,var(--accent) 16%,transparent);
  }
  .list button span{flex:1;min-width:0;white-space:normal;line-height:1.35}
  .list button b{color:var(--accent);font-size:13px;flex:none}
  .list button:disabled{opacity:.38;cursor:not-allowed;background:none}
  .empty{display:block;padding:16px 12px;text-align:center;font-size:13.5px;color:var(--sub2)}

  .compact{display:inline-block;min-width:118px}
  .compact .trigger{min-height:40px;padding:6px 9px 6px 11px;border-radius:11px;font-size:13.5px}
  .inline{display:inline-block;min-width:0}
  .inline .trigger{
    min-height:28px;padding:2px 6px;border:1px solid transparent;border-radius:8px;
    background:transparent;box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none;
    font-size:12px;color:var(--sub2);
  }
  .inline .trigger:hover{background:color-mix(in srgb,var(--ink) 6%,transparent);color:var(--ink)}
  .inline .trigger svg{width:12px;height:12px}
</style>
