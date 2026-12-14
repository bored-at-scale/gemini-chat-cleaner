(() => {
  "use strict";

  if (window.__GCC_LOADED__) return;
  window.__GCC_LOADED__ = true;

  // ============================================================================
  // State
  // ============================================================================
  const state = {
    isOpen: false,
    showInlineCheckboxes: true,
    chats: [], // [{ key, id, href, title, el, rowEl }]
    selectedKeys: new Set(),
    searchQuery: "",
    filterMode: "all", // "all" | "flagged" | "duplicates"
    lastClickedKey: null,
    isLoadingMore: false,
    stopLoadingRequested: false,
    isDeleting: false,
    stopDeleteRequested: false,
    confirmingDelete: false,
    statusMessage: "",
    statusType: "info", // "info" | "success" | "warn" | "error"
    progress: { current: 0, total: 0, currentTitle: "" },
    deleteLog: [], // [{ title, ok, reason }]
  };

  const domKeyMap = new WeakMap();
  let domKeyCounter = 1;

  // ============================================================================
  // Helpers
  // ============================================================================
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function extractCleanText(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    // Remove icons, tooltips, and our own injected elements before reading text
    clone
      .querySelectorAll(
        "mat-icon, .mat-icon, .google-symbols, .material-icons, .material-symbols-outlined, .material-symbols-rounded, svg, button, .gcc-inline-wrap, [aria-hidden='true']"
      )
      .forEach((n) => n.remove());
    return (clone.textContent || "").replace(/\s+/g, " ").trim();
  }

  function extractButtonText(btn) {
    if (!btn) return "";
    const clone = btn.cloneNode(true);
    clone
      .querySelectorAll(
        "mat-icon, .mat-icon, .google-symbols, .material-icons, .material-symbols-outlined, .material-symbols-rounded, svg"
      )
      .forEach((n) => n.remove());
    return (clone.textContent || "").replace(/\s+/g, " ").trim();
  }

  function extractChatIdFromHref(href) {
    if (!href) return null;
    try {
      const url = new URL(href, window.location.origin);
      const match = url.pathname.match(/^(?:\/u\/\d+)?\/app\/([a-zA-Z0-9_-]{6,})\/?$/);
      return match ? match[1] : null;
    } catch {
      return null;
    }
  }

  function getStableKey(el, href) {
    const id = extractChatIdFromHref(href);
    if (id) return `id:${id}`;

    // Only read jslog directly on this element (never an ancestor container!)
    const jslog = el.getAttribute("jslog") || "";
    const jslogId = jslog.match(/c_[a-zA-Z0-9_-]{6,}/);
    if (jslogId) return `jslog:${jslogId[0]}`;

    if (!domKeyMap.has(el)) {
      domKeyMap.set(el, `dom:${domKeyCounter++}`);
    }
    return domKeyMap.get(el);
  }

  function looksLikeNotebookOrNav(el) {
    if (!el) return true;
    // Exclude anything inside a notebooks container or top navigation bar
    const badAncestor = el.closest(
      '[data-test-id*="notebook" i], [class*="notebook" i], [data-test-id="side-nav-menu-button"], [data-test-id="new-chat-button"]'
    );
    if (badAncestor) return true;

    const href = el.getAttribute("href") || el.querySelector("a[href]")?.getAttribute("href") || "";
    if (href) {
      if (/\/(notebook|notebooks|gem|gems|library|images|scheduled|extensions|settings|updates)/i.test(href)) {
        return true;
      }
    }
    return false;
  }

  function containsMultipleChats(container, candidateSet) {
    if (!container) return true;
    if (container.querySelectorAll('[data-test-id="conversation"]').length > 1) return true;

    const uniqueAppIds = new Set();
    container.querySelectorAll('a[href*="/app/"]').forEach((a) => {
      const id = extractChatIdFromHref(a.getAttribute("href"));
      if (id) uniqueAppIds.add(id);
    });
    if (uniqueAppIds.size > 1) return true;

    if (candidateSet) {
      let hits = 0;
      for (const c of candidateSet) {
        if (container.contains(c)) {
          hits++;
          if (hits > 1) return true;
        }
      }
    }
    return false;
  }

  function findRowContainer(chatEl, candidateSet) {
    // Only use a known wrapper class if it wraps THIS single chat (not the whole list!)
    const knownContainer = chatEl.closest(
      '.conversation-items-container, [data-test-id="conversation-item"], .conversation-item'
    );
    if (knownContainer && !containsMultipleChats(knownContainer, candidateSet)) {
      return knownContainer;
    }

    // Check if chatEl itself already contains its actions menu button
    if (findActionsMenuButton(chatEl, true)) {
      return chatEl;
    }

    // Walk up at most 3 levels to find the smallest single-chat parent holding an action button
    let curr = chatEl;
    for (let i = 0; i < 3 && curr && curr.parentElement; i++) {
      const parent = curr.parentElement;
      if (containsMultipleChats(parent, candidateSet)) break;
      if (findActionsMenuButton(parent, true)) {
        return parent;
      }
      curr = parent;
    }

    // Safe fallback: if direct parent holds only this chat, use it; otherwise use chatEl itself
    if (chatEl.parentElement && !containsMultipleChats(chatEl.parentElement, candidateSet)) {
      return chatEl.parentElement;
    }
    return chatEl;
  }

  function findActionsMenuButton(container, allowHidden = false) {
    if (!container) return null;

    // 1. Official Angular data-test-id
    const direct = container.querySelector('button[data-test-id="actions-menu-button"]');
    if (direct) return direct;

    // 2. Aria-label heuristics
    const buttons = Array.from(container.querySelectorAll("button")).filter(
      (b) => !b.closest(".gcc-inline-wrap")
    );
    for (const btn of buttons) {
      const aria = (btn.getAttribute("aria-label") || btn.getAttribute("mattooltip") || "").toLowerCase();
      if (
        aria.includes("more") ||
        aria.includes("option") ||
        aria.includes("action") ||
        aria.includes("menu")
      ) {
        if (allowHidden || btn.offsetParent !== null || btn.getBoundingClientRect().width > 0) {
          return btn;
        }
        return btn;
      }
    }

    // 3. Icon text heuristics (more_vert / more_horiz)
    for (const btn of buttons) {
      const raw = (btn.textContent || "").toLowerCase();
      const iconAttr = btn.querySelector("[fonticon]")?.getAttribute("fonticon") || "";
      if (
        raw.includes("more_vert") ||
        raw.includes("more_horiz") ||
        iconAttr.includes("more_vert") ||
        iconAttr.includes("more_horiz")
      ) {
        return btn;
      }
    }

    return null;
  }

  // ============================================================================
  // Sidebar Scanner
  // ============================================================================
  function collectChatCandidates() {
    const list = [];
    const seen = new Set();

    // Strategy 1: Official Gemini data-test-id="conversation"
    const byTestId = Array.from(document.querySelectorAll('[data-test-id="conversation"]'));
    for (const el of byTestId) {
      if (!seen.has(el)) {
        seen.add(el);
        list.push(el);
      }
    }

    // Strategy 2: Also scan sidebar links pointing to /app/<conversationId>
    // (covers newer sidebar layouts where not all rows carry data-test-id="conversation")
    const sidebarRoot =
      document.querySelector("bard-sidenav, side-navigation-content, conversations-list, nav, [role='navigation']") ||
      document.body;
    const appLinks = Array.from(sidebarRoot.querySelectorAll('a[href*="/app/"]')).filter((a) =>
      Boolean(extractChatIdFromHref(a.getAttribute("href")))
    );
    for (const a of appLinks) {
      // Skip if this link is already covered by a Strategy 1 element
      const alreadyCovered = list.some((existing) => existing === a || existing.contains(a) || a.contains(existing));
      if (!alreadyCovered && !seen.has(a)) {
        seen.add(a);
        list.push(a);
      }
    }

    return list;
  }

  function scanChats() {
    const found = [];
    const seenEls = new Set();
    const seenKeys = new Set();

    const candidates = collectChatCandidates();
    const candidateSet = new Set(candidates);

    for (const el of candidates) {
      if (!el.isConnected) continue;
      if (seenEls.has(el)) continue;
      if (looksLikeNotebookOrNav(el)) continue;

      const rowEl = findRowContainer(el, candidateSet);

      const linkEl = el.tagName === "A" ? el : el.querySelector('a[href*="/app/"]') || el.closest('a[href*="/app/"]');
      const href = linkEl ? linkEl.getAttribute("href") : "";
      const id = extractChatIdFromHref(href);

      // Extract title cleanly
      const titleEl =
        el.querySelector('[data-test-id="conversation-title"], .conversation-title, .gds-label-l') || el;
      let title = extractCleanText(titleEl);
      if (!title) {
        title = (el.getAttribute("title") || el.getAttribute("aria-label") || "").trim();
      }
      if (!title) title = "(Untitled chat)";

      let key = getStableKey(el, href);
      if (seenKeys.has(key)) {
        // Fallback to a unique DOM key if two distinct rows somehow shared a non-URL token
        if (!domKeyMap.has(el)) {
          domKeyMap.set(el, `dom:${domKeyCounter++}`);
        }
        key = domKeyMap.get(el);
        if (seenKeys.has(key)) continue;
      }

      seenEls.add(el);
      seenKeys.add(key);

      found.push({
        key,
        id,
        href,
        title,
        el,
        rowEl,
      });
    }

    state.chats = found;

    // Prune any selected keys that no longer exist in the sidebar
    const currentKeys = new Set(found.map((c) => c.key));
    for (const k of Array.from(state.selectedKeys)) {
      if (!currentKeys.has(k)) {
        state.selectedKeys.delete(k);
      }
    }

    syncInlineCheckboxes();
    renderPanel();
    return found;
  }

  function findScrollableContainer() {
    const firstRow = state.chats[0]?.rowEl;
    if (firstRow) {
      let curr = firstRow.parentElement;
      while (curr && curr !== document.body && curr !== document.documentElement) {
        const style = window.getComputedStyle(curr);
        const overflowY = style.overflowY;
        if (
          (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
          curr.scrollHeight > curr.clientHeight + 20
        ) {
          return curr;
        }
        curr = curr.parentElement;
      }
    }

    // Fallback selectors
    const fallbacks = [
      "infinite-scroller",
      ".overflow-container",
      "side-navigation-content .sidenav-with-history-container",
      "conversations-list",
      "bard-sidenav",
    ];
    for (const sel of fallbacks) {
      const el = document.querySelector(sel);
      if (el && el.scrollHeight > el.clientHeight + 20) return el;
    }
    return null;
  }

  async function loadMoreChats() {
    if (state.isLoadingMore || state.isDeleting) return;
    scanChats();

    const scroller = findScrollableContainer();
    if (!scroller) {
      setStatus("Could not find a scrollable chat sidebar. Make sure the left sidebar is expanded.", "warn");
      return;
    }

    state.isLoadingMore = true;
    state.stopLoadingRequested = false;
    setStatus("Scrolling sidebar to load older chats...", "info");
    renderPanel();

    let stagnantRounds = 0;
    let lastCount = state.chats.length;
    let lastScrollHeight = scroller.scrollHeight;

    try {
      while (!state.stopLoadingRequested && stagnantRounds < 4) {
        // Click any explicit "Show more" button inside the chat history list if present
        const showMoreBtn = scroller.querySelector(
          'button[data-test-id="show-more-button"], button[data-test-id="load-more-button"]'
        );
        if (showMoreBtn && isVisible(showMoreBtn)) {
          showMoreBtn.click();
          await sleep(800);
        }

        scroller.scrollTop = scroller.scrollHeight;
        await sleep(900);

        scanChats();
        const newCount = state.chats.length;
        const newScrollHeight = scroller.scrollHeight;

        if (newCount > lastCount || newScrollHeight > lastScrollHeight + 10) {
          stagnantRounds = 0;
          lastCount = newCount;
          lastScrollHeight = newScrollHeight;
          setStatus(`Loading older chats... (${newCount} found so far)`, "info");
        } else {
          stagnantRounds++;
          setStatus(`Checking for more chats... (${newCount} found)`, "info");
        }
        renderPanel();
      }

      if (state.stopLoadingRequested) {
        setStatus(`Stopped loading. ${state.chats.length} chats ready to review.`, "info");
      } else {
        setStatus(`Finished loading. Found ${state.chats.length} chats in sidebar.`, "success");
      }
    } finally {
      state.isLoadingMore = false;
      state.stopLoadingRequested = false;
      renderPanel();
    }
  }

  // ============================================================================
  // Deletion Automation Engine
  // ============================================================================
  function simulateHover(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(20, rect.width / 2),
      clientY: rect.top + rect.height / 2,
    };
    el.dispatchEvent(new PointerEvent("pointerover", opts));
    el.dispatchEvent(new PointerEvent("pointerenter", { ...opts, bubbles: false }));
    el.dispatchEvent(new MouseEvent("mouseover", opts));
    el.dispatchEvent(new MouseEvent("mouseenter", { ...opts, bubbles: false }));
    el.dispatchEvent(new MouseEvent("mousemove", opts));
  }

  function pressEscape() {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", code: "Escape", bubbles: true }));
  }

  async function waitFor(fn, timeoutMs = 2500, intervalMs = 80) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const res = fn();
      if (res) return res;
      await sleep(intervalMs);
    }
    return null;
  }

  function findDeleteMenuItem() {
    // Search inside Angular Material CDK overlays first
    const roots = Array.from(document.querySelectorAll('.cdk-overlay-container, [role="menu"], .mat-mdc-menu-panel'));
    if (roots.length === 0) roots.push(document);

    for (const root of roots) {
      const byTestId = root.querySelector('[data-test-id="delete-button"]');
      if (byTestId && isVisible(byTestId)) return byTestId;

      const items = root.querySelectorAll('[role="menuitem"], button.mat-mdc-menu-item, .mat-mdc-menu-panel button');
      for (const item of items) {
        if (!isVisible(item)) continue;
        const text = extractButtonText(item).toLowerCase();
        if (text === "delete" || text === "delete chat" || text === "delete conversation") {
          return item;
        }
      }
    }
    return null;
  }

  function findConfirmDeleteButton() {
    const dialogs = Array.from(
      document.querySelectorAll(
        '.cdk-overlay-container [role="dialog"], .cdk-overlay-container [role="alertdialog"], mat-dialog-container, .mat-mdc-dialog-container, message-dialog'
      )
    ).filter(isVisible);

    for (const dlg of dialogs) {
      const byTestId = dlg.querySelector('[data-test-id="confirm-button"]');
      if (byTestId && isVisible(byTestId)) return byTestId;

      const buttons = Array.from(dlg.querySelectorAll("button")).filter(isVisible);
      for (const btn of buttons) {
        const text = extractButtonText(btn).toLowerCase();
        if (text === "delete" || text === "confirm" || text === "delete chat") {
          return btn;
        }
      }
    }
    return null;
  }

  function isAnyDialogOpen() {
    return Array.from(
      document.querySelectorAll(
        '.cdk-overlay-container [role="dialog"], .cdk-overlay-container [role="alertdialog"], mat-dialog-container, .mat-mdc-dialog-container'
      )
    ).some(isVisible);
  }

  function relocateChat(chat) {
    if (chat.rowEl && chat.rowEl.isConnected) return chat;
    // Try re-finding by href ID
    if (chat.id) {
      const link = document.querySelector(`a[href*="/app/${chat.id}"]`);
      if (link) {
        return {
          ...chat,
          el: link,
          rowEl: findRowContainer(link),
        };
      }
    }
    return null;
  }

  async function deleteSingleChat(chat) {
    const liveChat = relocateChat(chat);
    if (!liveChat) {
      return { ok: false, reason: "Chat row no longer in DOM (may already be deleted or scrolled out)." };
    }

    const { el, rowEl } = liveChat;

    // Ensure clean state (no leftover overlay)
    if (findDeleteMenuItem() || isAnyDialogOpen()) {
      pressEscape();
      await sleep(200);
    }

    // Highlight and scroll into view
    rowEl.classList.add("gcc-row-deleting");
    rowEl.scrollIntoView({ block: "center", behavior: "instant" });
    await sleep(160);

    // Hover to reveal the 3-dot menu button
    simulateHover(rowEl);
    simulateHover(el);
    await sleep(180);

    // 1. Find and click the 3-dot actions menu button
    const menuBtn = await waitFor(
      () => findActionsMenuButton(rowEl) || findActionsMenuButton(rowEl.parentElement),
      1500,
      100
    );

    if (!menuBtn) {
      rowEl.classList.remove("gcc-row-deleting");
      return { ok: false, reason: "Could not find the ⋮ menu button for this chat." };
    }

    menuBtn.focus();
    menuBtn.click();

    // 2. Wait for the Delete menu item and click it
    const deleteItem = await waitFor(findDeleteMenuItem, 2500, 80);
    if (!deleteItem) {
      pressEscape();
      rowEl.classList.remove("gcc-row-deleting");
      return { ok: false, reason: "Menu opened, but could not find the 'Delete' option." };
    }

    deleteItem.click();

    // 3. Wait for the confirmation dialog and click Confirm / Delete
    const confirmBtn = await waitFor(findConfirmDeleteButton, 2500, 80);
    if (!confirmBtn) {
      pressEscape();
      rowEl.classList.remove("gcc-row-deleting");
      return { ok: false, reason: "Delete clicked, but could not find the confirmation button." };
    }

    confirmBtn.click();

    // 4. Wait for the dialog to close and the chat row to disappear
    const removed = await waitFor(() => !isAnyDialogOpen() && (!rowEl.isConnected || !el.isConnected), 4000, 100);

    rowEl.classList.remove("gcc-row-deleting");
    if (!removed && isAnyDialogOpen()) {
      pressEscape();
      return { ok: false, reason: "Confirmation dialog did not close in time." };
    }

    return { ok: true };
  }

  async function runBulkDelete() {
    if (state.isDeleting || state.isLoadingMore) return;

    const queue = state.chats.filter((c) => state.selectedKeys.has(c.key));
    if (queue.length === 0) return;

    state.confirmingDelete = false;
    state.isDeleting = true;
    state.stopDeleteRequested = false;
    state.deleteLog = [];
    state.progress = { current: 0, total: queue.length, currentTitle: "" };
    setStatus(`Deleting ${queue.length} flagged chat${queue.length === 1 ? "" : "s"}...`, "info");
    renderPanel();

    let deletedCount = 0;
    let failedCount = 0;
    let consecutiveFailures = 0;

    try {
      for (let i = 0; i < queue.length; i++) {
        if (state.stopDeleteRequested) break;

        const chat = queue[i];
        state.progress = {
          current: i + 1,
          total: queue.length,
          currentTitle: chat.title,
        };
        renderPanel();

        const res = await deleteSingleChat(chat);
        state.deleteLog.push({ title: chat.title, ok: res.ok, reason: res.reason || "" });

        if (res.ok) {
          deletedCount++;
          consecutiveFailures = 0;
          state.selectedKeys.delete(chat.key);
        } else {
          failedCount++;
          consecutiveFailures++;
          if (consecutiveFailures >= 3) {
            setStatus(
              `Stopped after 3 consecutive errors (${res.reason}). Click "Copy DOM Debug Info" below if Gemini changed its layout.`,
              "error"
            );
            break;
          }
        }

        // Polite pause between deletions so Gemini processes cleanly
        if (i < queue.length - 1 && !state.stopDeleteRequested) {
          await sleep(380);
        }
      }

      if (consecutiveFailures < 3) {
        if (state.stopDeleteRequested) {
          setStatus(
            `Stopped early. Deleted ${deletedCount} chat${deletedCount === 1 ? "" : "s"}${failedCount ? `, ${failedCount} failed` : ""
            }.`,
            "warn"
          );
        } else if (failedCount > 0) {
          setStatus(
            `Done: deleted ${deletedCount} chat${deletedCount === 1 ? "" : "s"}, ${failedCount} failed.`,
            "warn"
          );
        } else {
          setStatus(`Successfully deleted ${deletedCount} chat${deletedCount === 1 ? "" : "s"}!`, "success");
        }
      }
    } finally {
      state.isDeleting = false;
      state.stopDeleteRequested = false;
      state.progress = { current: 0, total: 0, currentTitle: "" };
      await sleep(350);
      scanChats();
    }
  }

  // ============================================================================
  // Inline Sidebar Checkboxes (synced 1:1 with the panel)
  // ============================================================================
  function ensurePageStyles() {
    if (document.getElementById("gcc-page-styles")) return;
    const style = document.createElement("style");
    style.id = "gcc-page-styles";
    style.textContent = `
      .gcc-row-has-cb {
        display: flex !important;
        align-items: center !important;
      }
      .gcc-inline-wrap {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        margin-right: 6px;
        margin-left: 4px;
        z-index: 5;
        cursor: pointer;
      }
      .gcc-inline-checkbox {
        width: 16px;
        height: 16px;
        accent-color: #d93025;
        cursor: pointer;
        margin: 0;
      }
      .gcc-row-flagged {
        outline: 1.5px solid rgba(217, 48, 37, 0.55) !important;
        background-color: rgba(217, 48, 37, 0.08) !important;
        border-radius: 10px !important;
      }
      .gcc-row-deleting {
        outline: 2px solid #1a73e8 !important;
        background-color: rgba(26, 115, 232, 0.12) !important;
        border-radius: 10px !important;
      }
      .gcc-row-pulse {
        animation: gccPulse 1.4s ease-out;
      }
      @keyframes gccPulse {
        0% { box-shadow: 0 0 0 0 rgba(26, 115, 232, 0.65); }
        70% { box-shadow: 0 0 0 10px rgba(26, 115, 232, 0); }
        100% { box-shadow: 0 0 0 0 rgba(26, 115, 232, 0); }
      }
    `;
    document.head.appendChild(style);
  }

  function removeAllInlineCheckboxes() {
    document.querySelectorAll(".gcc-inline-wrap").forEach((el) => el.remove());
    document.querySelectorAll(".gcc-row-flagged").forEach((el) => el.classList.remove("gcc-row-flagged"));
    document.querySelectorAll(".gcc-row-has-cb").forEach((el) => el.classList.remove("gcc-row-has-cb"));
  }

  function syncInlineCheckboxes() {
    if (!state.isOpen || !state.showInlineCheckboxes) {
      removeAllInlineCheckboxes();
      return;
    }

    ensurePageStyles();

    for (const chat of state.chats) {
      if (!chat.rowEl || !chat.rowEl.isConnected) continue;
      const isSelected = state.selectedKeys.has(chat.key);
      chat.rowEl.classList.toggle("gcc-row-flagged", isSelected);
      chat.rowEl.classList.add("gcc-row-has-cb");

      let wrap = chat.rowEl.querySelector(":scope > .gcc-inline-wrap, .gcc-inline-wrap");
      if (!wrap) {
        wrap = document.createElement("span");
        wrap.className = "gcc-inline-wrap";
        wrap.title = "Flag chat for bulk deletion";

        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.className = "gcc-inline-checkbox";
        cb.dataset.gccKey = chat.key;

        // Prevent Gemini from opening the chat when clicking the checkbox
        const stop = (e) => e.stopPropagation();
        wrap.addEventListener("pointerdown", stop);
        wrap.addEventListener("mousedown", stop);
        wrap.addEventListener("click", stop);

        cb.addEventListener("click", (e) => {
          e.stopPropagation();
          toggleSelection(chat.key, cb.checked, e.shiftKey);
        });

        wrap.appendChild(cb);
        // Place inside the chat link or at the start of rowEl
        chat.rowEl.insertBefore(wrap, chat.rowEl.firstChild);
      }

      const input = wrap.querySelector("input");
      if (input) {
        input.checked = isSelected;
        input.dataset.gccKey = chat.key;
        input.disabled = state.isDeleting;
      }
    }
  }

  // ============================================================================
  // Filtering & Selection Logic
  // ============================================================================
  function getDuplicateTitleSet() {
    const counts = new Map();
    for (const c of state.chats) {
      const norm = c.title.trim().toLowerCase();
      counts.set(norm, (counts.get(norm) || 0) + 1);
    }
    const dupes = new Set();
    for (const [norm, count] of counts.entries()) {
      if (count > 1) dupes.add(norm);
    }
    return dupes;
  }

  function getFilteredChats() {
    const q = state.searchQuery.trim().toLowerCase();
    const dupes = state.filterMode === "duplicates" ? getDuplicateTitleSet() : null;

    return state.chats.filter((chat) => {
      if (state.filterMode === "flagged" && !state.selectedKeys.has(chat.key)) return false;
      if (state.filterMode === "duplicates" && !dupes.has(chat.title.trim().toLowerCase())) return false;
      if (q && !chat.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function toggleSelection(key, checked, shiftKey = false) {
    if (state.isDeleting) return;

    const visible = getFilteredChats();
    if (shiftKey && state.lastClickedKey) {
      const startIdx = visible.findIndex((c) => c.key === state.lastClickedKey);
      const endIdx = visible.findIndex((c) => c.key === key);
      if (startIdx !== -1 && endIdx !== -1) {
        const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        for (let i = lo; i <= hi; i++) {
          if (checked) state.selectedKeys.add(visible[i].key);
          else state.selectedKeys.delete(visible[i].key);
        }
        state.lastClickedKey = key;
        state.confirmingDelete = false;
        syncInlineCheckboxes();
        renderPanel();
        return;
      }
    }

    if (checked) state.selectedKeys.add(key);
    else state.selectedKeys.delete(key);

    state.lastClickedKey = key;
    state.confirmingDelete = false;
    syncInlineCheckboxes();
    renderPanel();
  }

  function setStatus(message, type = "info") {
    state.statusMessage = message;
    state.statusType = type;
  }

  function buildDomDiagnostics() {
    const first = state.chats[0];
    const sampleConversations = document.querySelectorAll('[data-test-id="conversation"]').length;
    const sampleConvContainers = document.querySelectorAll(".conversation-items-container").length;
    const sampleAppLinks = document.querySelectorAll('a[href*="/app/"]').length;
    const sampleMenuBtns = document.querySelectorAll('button[data-test-id="actions-menu-button"]').length;

    const summarizeEl = (el) => {
      if (!el) return null;
      return {
        tag: el.tagName,
        classes: Array.from(el.classList).slice(0, 8),
        dataTestId: el.getAttribute("data-test-id"),
        role: el.getAttribute("role"),
        hasHref: Boolean(el.getAttribute("href")),
        ariaLabel: el.getAttribute("aria-label") ? "[present]" : null,
      };
    };

    const rowButtons = first?.rowEl
      ? Array.from(first.rowEl.querySelectorAll("button"))
        .filter((b) => !b.closest(".gcc-inline-wrap"))
        .map((b) => ({
          dataTestId: b.getAttribute("data-test-id"),
          ariaLabel: b.getAttribute("aria-label"),
          fontIcon: b.querySelector("[fonticon]")?.getAttribute("fonticon") || null,
        }))
      : [];

    // Sample siblings of first chat parent to see how other chats are structured
    const parentChildren = first?.el?.parentElement
      ? Array.from(first.el.parentElement.children)
        .slice(0, 6)
        .map((ch) => ({
          tag: ch.tagName,
          classes: Array.from(ch.classList).slice(0, 5),
          dataTestId: ch.getAttribute("data-test-id"),
          childLinks: ch.querySelectorAll("a[href]").length,
        }))
      : [];

    return JSON.stringify(
      {
        version: "1.0.1",
        urlHost: window.location.host,
        detectedChats: state.chats.length,
        counts: { sampleConversations, sampleConvContainers, sampleAppLinks, sampleMenuBtns },
        firstChatEl: summarizeEl(first?.el),
        firstRowEl: summarizeEl(first?.rowEl),
        firstRowButtons: rowButtons,
        parentChildrenSample: parentChildren,
        recentErrors: state.deleteLog.filter((l) => !l.ok).map((l) => l.reason),
      },
      null,
      2
    );
  }

  // ============================================================================
  // Shadow DOM UI
  // ============================================================================
  let shadowRoot = null;
  let ui = {};

  function mountUI() {
    if (document.getElementById("gcc-shadow-host")) return;

    const host = document.createElement("div");
    host.id = "gcc-shadow-host";
    host.style.cssText = "position: fixed; z-index: 2147483640; top: 0; left: 0; width: 0; height: 0;";
    document.body.appendChild(host);

    shadowRoot = host.attachShadow({ mode: "open" });

    shadowRoot.innerHTML = `
      <style>
        :host {
          all: initial;
          font-family: "Google Sans", "Segoe UI", Roboto, system-ui, -apple-system, sans-serif;
          color: #1f1f1f;
        }
        * {
          box-sizing: border-box;
        }

        /* Floating Launcher Pill */
        .fab {
          position: fixed;
          right: 20px;
          bottom: 20px;
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 10px 16px;
          border-radius: 999px;
          border: 1px solid #dadce0;
          background: #ffffff;
          color: #1f1f1f;
          font-size: 13.5px;
          font-weight: 600;
          cursor: pointer;
          box-shadow: 0 4px 16px rgba(0, 0, 0, 0.14);
          transition: transform 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
          user-select: none;
        }
        .fab:hover {
          background: #f8f9fa;
          transform: translateY(-1px);
          box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
        }
        .fab.hidden {
          display: none;
        }
        .fab-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: #1a73e8;
        }
        .fab-badge {
          background: #d93025;
          color: #fff;
          font-size: 11px;
          padding: 1px 6px;
          border-radius: 999px;
          display: none;
        }
        .fab-badge.show {
          display: inline-block;
        }

        /* Slide-over Drawer */
        .drawer {
          position: fixed;
          top: 14px;
          right: 14px;
          bottom: 14px;
          width: 400px;
          max-width: calc(100vw - 28px);
          background: #ffffff;
          border: 1px solid #dadce0;
          border-radius: 16px;
          box-shadow: 0 12px 36px rgba(0, 0, 0, 0.2);
          display: none;
          flex-direction: column;
          overflow: hidden;
        }
        .drawer.open {
          display: flex;
        }

        /* Header */
        .header {
          padding: 14px 16px 12px;
          border-bottom: 1px solid #eceff1;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          background: #fafbfc;
        }
        .title-group {
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .title {
          font-size: 15px;
          font-weight: 700;
          color: #1f1f1f;
          display: flex;
          align-items: center;
          gap: 7px;
        }
        .subtitle {
          font-size: 11.5px;
          color: #5f6368;
        }
        .icon-btn {
          border: none;
          background: transparent;
          color: #5f6368;
          width: 30px;
          height: 30px;
          border-radius: 8px;
          cursor: pointer;
          font-size: 18px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
        .icon-btn:hover {
          background: #e8eaed;
          color: #1f1f1f;
        }

        /* Controls */
        .controls {
          padding: 10px 14px;
          border-bottom: 1px solid #eceff1;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .search-row {
          display: flex;
          gap: 6px;
        }
        .search-input {
          flex: 1;
          height: 34px;
          padding: 0 10px;
          border: 1px solid #dadce0;
          border-radius: 8px;
          font-size: 13px;
          outline: none;
          color: #1f1f1f;
          background: #fff;
        }
        .search-input:focus {
          border-color: #1a73e8;
          box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.15);
        }

        .btn {
          height: 32px;
          padding: 0 11px;
          border-radius: 8px;
          border: 1px solid #dadce0;
          background: #ffffff;
          color: #1f1f1f;
          font-size: 12.5px;
          font-weight: 500;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          white-space: nowrap;
        }
        .btn:hover:not(:disabled) {
          background: #f1f3f4;
        }
        .btn:disabled {
          opacity: 0.45;
          cursor: not-allowed;
        }
        .btn-primary {
          background: #1a73e8;
          border-color: #1a73e8;
          color: #ffffff;
        }
        .btn-primary:hover:not(:disabled) {
          background: #1557b0;
        }
        .btn-danger {
          background: #d93025;
          border-color: #d93025;
          color: #ffffff;
        }
        .btn-danger:hover:not(:disabled) {
          background: #b3261e;
        }
        .btn-sm {
          height: 27px;
          padding: 0 8px;
          font-size: 11.5px;
        }

        .toolbar-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          flex-wrap: wrap;
        }
        .chips {
          display: flex;
          gap: 5px;
          flex-wrap: wrap;
        }
        .chip {
          height: 26px;
          padding: 0 9px;
          border-radius: 999px;
          border: 1px solid #dadce0;
          background: #fff;
          color: #3c4043;
          font-size: 11.5px;
          font-weight: 500;
          cursor: pointer;
        }
        .chip:hover {
          background: #f1f3f4;
        }
        .chip.active {
          background: #e8f0fe;
          border-color: #1a73e8;
          color: #174ea6;
          font-weight: 600;
        }

        .toggle-label {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 11.5px;
          color: #5f6368;
          cursor: pointer;
          user-select: none;
        }

        /* Status Banner & Progress */
        .status-bar {
          padding: 8px 14px;
          font-size: 12px;
          line-height: 1.35;
          display: none;
          border-bottom: 1px solid #eceff1;
        }
        .status-bar.show {
          display: block;
        }
        .status-bar.info {
          background: #e8f0fe;
          color: #174ea6;
        }
        .status-bar.success {
          background: #e6f4ea;
          color: #137333;
        }
        .status-bar.warn {
          background: #fef7e0;
          color: #b06000;
        }
        .status-bar.error {
          background: #fce8e6;
          color: #a50e0e;
        }

        .progress-wrap {
          padding: 10px 14px;
          background: #f8f9fa;
          border-bottom: 1px solid #eceff1;
          display: none;
          flex-direction: column;
          gap: 6px;
        }
        .progress-wrap.show {
          display: flex;
        }
        .progress-top {
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 12px;
          font-weight: 600;
          color: #1f1f1f;
          gap: 8px;
        }
        .progress-title {
          font-size: 11.5px;
          color: #5f6368;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .progress-track {
          height: 6px;
          background: #e0e0e0;
          border-radius: 999px;
          overflow: hidden;
        }
        .progress-fill {
          height: 100%;
          width: 0%;
          background: #d93025;
          transition: width 0.2s ease;
        }

        /* Chat List */
        .list-meta {
          padding: 6px 14px;
          background: #fafbfc;
          border-bottom: 1px solid #eceff1;
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 11.5px;
          color: #5f6368;
        }
        .list-actions {
          display: flex;
          gap: 8px;
        }
        .link-btn {
          border: none;
          background: none;
          padding: 0;
          color: #1a73e8;
          font-size: 11.5px;
          font-weight: 500;
          cursor: pointer;
        }
        .link-btn:hover:not(:disabled) {
          text-decoration: underline;
        }
        .link-btn:disabled {
          opacity: 0.4;
          cursor: not-allowed;
        }

        .list {
          flex: 1;
          overflow-y: auto;
          padding: 6px 8px;
        }
        .empty {
          padding: 36px 18px;
          text-align: center;
          color: #5f6368;
          font-size: 13px;
          line-height: 1.5;
        }
        .chat-item {
          display: flex;
          align-items: center;
          gap: 9px;
          padding: 7px 8px;
          border-radius: 8px;
          cursor: pointer;
          user-select: none;
          transition: background 0.1s ease;
        }
        .chat-item:hover {
          background: #f1f3f4;
        }
        .chat-item.selected {
          background: #fce8e6;
        }
        .chat-item.selected:hover {
          background: #fad2cf;
        }
        .chat-checkbox {
          width: 16px;
          height: 16px;
          accent-color: #d93025;
          cursor: pointer;
          flex-shrink: 0;
          margin: 0;
        }
        .chat-title {
          flex: 1;
          font-size: 13px;
          color: #1f1f1f;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .dupe-pill {
          font-size: 10px;
          font-weight: 600;
          padding: 1px 6px;
          border-radius: 999px;
          background: #fef7e0;
          color: #b06000;
          border: 1px solid #fbbc04;
          flex-shrink: 0;
        }
        .locate-btn {
          border: none;
          background: transparent;
          color: #5f6368;
          width: 24px;
          height: 24px;
          border-radius: 6px;
          cursor: pointer;
          font-size: 13px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          opacity: 0.55;
          flex-shrink: 0;
        }
        .chat-item:hover .locate-btn {
          opacity: 1;
        }
        .locate-btn:hover {
          background: rgba(0, 0, 0, 0.08);
          color: #1a73e8;
        }

        /* Confirm Strip */
        .confirm-box {
          padding: 10px 14px;
          background: #fce8e6;
          border-top: 1px solid #f6aea9;
          display: none;
          flex-direction: column;
          gap: 8px;
        }
        .confirm-box.show {
          display: flex;
        }
        .confirm-text {
          font-size: 12.5px;
          color: #a50e0e;
          font-weight: 500;
        }
        .confirm-actions {
          display: flex;
          gap: 8px;
          justify-content: flex-end;
        }

        /* Footer */
        .footer {
          padding: 10px 14px;
          border-top: 1px solid #eceff1;
          background: #fafbfc;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .footer-main {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .footer-sub {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 11px;
          color: #70757a;
        }
      </style>

      <button class="fab" id="gcc-fab" title="Open Gemini Chat Cleaner">
        <span class="fab-dot"></span>
        <span>Clean Chats</span>
        <span class="fab-badge" id="gcc-fab-badge">0</span>
      </button>

      <div class="drawer" id="gcc-drawer" role="dialog" aria-label="Gemini Chat Cleaner">
        <div class="header">
          <div class="title-group">
            <div class="title">Gemini Chat Cleaner</div>
            <div class="subtitle">100% local &bull; Shift+Click to select ranges</div>
          </div>
          <button class="icon-btn" id="gcc-close" title="Close panel">&times;</button>
        </div>

        <div class="controls">
          <div class="search-row">
            <input class="search-input" id="gcc-search" type="text" placeholder="Filter chats by title..." />
            <button class="btn" id="gcc-refresh" title="Re-scan sidebar">Refresh</button>
          </div>

          <div class="toolbar-row">
            <div class="chips" id="gcc-chips">
              <button class="chip active" data-mode="all">All (<span id="gcc-count-all">0</span>)</button>
              <button class="chip" data-mode="flagged">Flagged (<span id="gcc-count-flagged">0</span>)</button>
              <button class="chip" data-mode="duplicates">Duplicates (<span id="gcc-count-dupes">0</span>)</button>
            </div>
          </div>

          <div class="toolbar-row">
            <button class="btn btn-sm" id="gcc-load-more">Load older chats</button>
            <label class="toggle-label">
              <input type="checkbox" id="gcc-inline-toggle" checked />
              Sidebar checkboxes
            </label>
          </div>
        </div>

        <div class="status-bar" id="gcc-status"></div>

        <div class="progress-wrap" id="gcc-progress">
          <div class="progress-top">
            <span id="gcc-progress-label">Deleting 0 of 0...</span>
            <button class="btn btn-sm btn-danger" id="gcc-stop-delete">Stop</button>
          </div>
          <div class="progress-title" id="gcc-progress-title"></div>
          <div class="progress-track"><div class="progress-fill" id="gcc-progress-fill"></div></div>
        </div>

        <div class="list-meta">
          <span id="gcc-visible-summary">Showing 0 chats</span>
          <div class="list-actions">
            <button class="link-btn" id="gcc-select-visible">Select visible</button>
            <button class="link-btn" id="gcc-deselect-visible">Deselect visible</button>
            <button class="link-btn" id="gcc-clear-all">Clear</button>
          </div>
        </div>

        <div class="list" id="gcc-list"></div>

        <div class="confirm-box" id="gcc-confirm-box">
          <div class="confirm-text" id="gcc-confirm-text"></div>
          <div class="confirm-actions">
            <button class="btn btn-sm" id="gcc-cancel-confirm">Cancel</button>
            <button class="btn btn-sm btn-danger" id="gcc-do-delete">Yes, Delete Permanently</button>
          </div>
        </div>

        <div class="footer">
          <div class="footer-main">
            <span style="font-size:12.5px; color:#3c4043;">
              <strong id="gcc-selected-count">0</strong> flagged for deletion
            </span>
            <button class="btn btn-danger" id="gcc-delete-btn" disabled>Delete Selected</button>
          </div>
          <div class="footer-sub">
            <span>Notebooks are excluded automatically</span>
            <button class="link-btn" id="gcc-copy-debug" style="font-size:11px;">Copy DOM Debug Info</button>
          </div>
        </div>
      </div>
    `;

    ui = {
      fab: shadowRoot.getElementById("gcc-fab"),
      fabBadge: shadowRoot.getElementById("gcc-fab-badge"),
      drawer: shadowRoot.getElementById("gcc-drawer"),
      closeBtn: shadowRoot.getElementById("gcc-close"),
      searchInput: shadowRoot.getElementById("gcc-search"),
      refreshBtn: shadowRoot.getElementById("gcc-refresh"),
      chips: shadowRoot.getElementById("gcc-chips"),
      countAll: shadowRoot.getElementById("gcc-count-all"),
      countFlagged: shadowRoot.getElementById("gcc-count-flagged"),
      countDupes: shadowRoot.getElementById("gcc-count-dupes"),
      loadMoreBtn: shadowRoot.getElementById("gcc-load-more"),
      inlineToggle: shadowRoot.getElementById("gcc-inline-toggle"),
      statusBar: shadowRoot.getElementById("gcc-status"),
      progressWrap: shadowRoot.getElementById("gcc-progress"),
      progressLabel: shadowRoot.getElementById("gcc-progress-label"),
      progressTitle: shadowRoot.getElementById("gcc-progress-title"),
      progressFill: shadowRoot.getElementById("gcc-progress-fill"),
      stopDeleteBtn: shadowRoot.getElementById("gcc-stop-delete"),
      visibleSummary: shadowRoot.getElementById("gcc-visible-summary"),
      selectVisibleBtn: shadowRoot.getElementById("gcc-select-visible"),
      deselectVisibleBtn: shadowRoot.getElementById("gcc-deselect-visible"),
      clearAllBtn: shadowRoot.getElementById("gcc-clear-all"),
      list: shadowRoot.getElementById("gcc-list"),
      confirmBox: shadowRoot.getElementById("gcc-confirm-box"),
      confirmText: shadowRoot.getElementById("gcc-confirm-text"),
      cancelConfirmBtn: shadowRoot.getElementById("gcc-cancel-confirm"),
      doDeleteBtn: shadowRoot.getElementById("gcc-do-delete"),
      selectedCount: shadowRoot.getElementById("gcc-selected-count"),
      deleteBtn: shadowRoot.getElementById("gcc-delete-btn"),
      copyDebugBtn: shadowRoot.getElementById("gcc-copy-debug"),
    };

    bindUIEvents();
  }

  function bindUIEvents() {
    ui.fab.addEventListener("click", () => togglePanel(true));
    ui.closeBtn.addEventListener("click", () => togglePanel(false));

    ui.searchInput.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderPanel();
    });

    ui.refreshBtn.addEventListener("click", () => {
      const found = scanChats();
      if (found.length === 0) {
        setStatus("No chats found yet. Make sure the left sidebar is open and chats are visible.", "warn");
      } else {
        setStatus(`Refreshed: found ${found.length} chats in sidebar.`, "info");
      }
      renderPanel();
    });

    ui.chips.addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      state.filterMode = btn.dataset.mode;
      renderPanel();
    });

    ui.loadMoreBtn.addEventListener("click", () => {
      if (state.isLoadingMore) {
        state.stopLoadingRequested = true;
      } else {
        loadMoreChats();
      }
    });

    ui.inlineToggle.addEventListener("change", (e) => {
      state.showInlineCheckboxes = e.target.checked;
      syncInlineCheckboxes();
    });

    ui.selectVisibleBtn.addEventListener("click", () => {
      if (state.isDeleting) return;
      for (const c of getFilteredChats()) state.selectedKeys.add(c.key);
      state.confirmingDelete = false;
      syncInlineCheckboxes();
      renderPanel();
    });

    ui.deselectVisibleBtn.addEventListener("click", () => {
      if (state.isDeleting) return;
      for (const c of getFilteredChats()) state.selectedKeys.delete(c.key);
      state.confirmingDelete = false;
      syncInlineCheckboxes();
      renderPanel();
    });

    ui.clearAllBtn.addEventListener("click", () => {
      if (state.isDeleting) return;
      state.selectedKeys.clear();
      state.confirmingDelete = false;
      syncInlineCheckboxes();
      renderPanel();
    });

    ui.deleteBtn.addEventListener("click", () => {
      if (state.selectedKeys.size === 0 || state.isDeleting) return;
      state.confirmingDelete = true;
      renderPanel();
    });

    ui.cancelConfirmBtn.addEventListener("click", () => {
      state.confirmingDelete = false;
      renderPanel();
    });

    ui.doDeleteBtn.addEventListener("click", () => {
      runBulkDelete();
    });

    ui.stopDeleteBtn.addEventListener("click", () => {
      state.stopDeleteRequested = true;
      setStatus("Stopping after the current chat finishes...", "warn");
      renderPanel();
    });

    ui.copyDebugBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(buildDomDiagnostics());
        setStatus("Copied anonymized DOM debug info to clipboard (no chat titles included).", "success");
      } catch {
        console.log("[Gemini Chat Cleaner Debug]", buildDomDiagnostics());
        setStatus("Logged DOM debug info to DevTools Console (F12).", "info");
      }
      renderPanel();
    });
  }

  function renderPanel() {
    if (!shadowRoot) return;

    const total = state.chats.length;
    const flagged = state.selectedKeys.size;
    const dupes = getDuplicateTitleSet();
    const dupeCount = state.chats.filter((c) => dupes.has(c.title.trim().toLowerCase())).length;
    const visible = getFilteredChats();

    // FAB & Drawer visibility
    ui.drawer.classList.toggle("open", state.isOpen);
    ui.fab.classList.toggle("hidden", state.isOpen);
    ui.fabBadge.textContent = String(flagged);
    ui.fabBadge.classList.toggle("show", flagged > 0);

    if (!state.isOpen) return;

    // Counts & chips
    ui.countAll.textContent = String(total);
    ui.countFlagged.textContent = String(flagged);
    ui.countDupes.textContent = String(dupeCount);
    ui.chips.querySelectorAll(".chip").forEach((chip) => {
      chip.classList.toggle("active", chip.dataset.mode === state.filterMode);
    });

    // Load more button
    ui.loadMoreBtn.textContent = state.isLoadingMore ? "Stop loading" : "Load older chats";
    ui.loadMoreBtn.disabled = state.isDeleting;
    ui.refreshBtn.disabled = state.isDeleting || state.isLoadingMore;

    // Status bar
    if (state.statusMessage) {
      ui.statusBar.textContent = state.statusMessage;
      ui.statusBar.className = `status-bar show ${state.statusType}`;
    } else {
      ui.statusBar.className = "status-bar";
    }

    // Progress bar
    ui.progressWrap.classList.toggle("show", state.isDeleting);
    if (state.isDeleting) {
      const { current, total: pTotal, currentTitle } = state.progress;
      const pct = pTotal > 0 ? Math.round((current / pTotal) * 100) : 0;
      ui.progressLabel.textContent = `Deleting ${current} of ${pTotal}...`;
      ui.progressTitle.textContent = currentTitle;
      ui.progressFill.style.width = `${pct}%`;
      ui.stopDeleteBtn.disabled = state.stopDeleteRequested;
    }

    // List meta
    ui.visibleSummary.textContent = `Showing ${visible.length} of ${total} chats`;
    ui.selectVisibleBtn.disabled = state.isDeleting || visible.length === 0;
    ui.deselectVisibleBtn.disabled = state.isDeleting || visible.length === 0;
    ui.clearAllBtn.disabled = state.isDeleting || flagged === 0;

    // Chat list items (preserve scroll position across updates)
    const prevScrollTop = ui.list.scrollTop;
    ui.list.innerHTML = "";
    if (visible.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty";
      if (total === 0) {
        empty.textContent =
          "No chats detected in the sidebar yet. Expand the Gemini left sidebar and click Refresh.";
      } else if (state.filterMode === "flagged") {
        empty.textContent = "No chats flagged yet. Switch to 'All' to pick chats to delete.";
      } else if (state.filterMode === "duplicates") {
        empty.textContent = "No duplicate chat titles found.";
      } else {
        empty.textContent = `No chats match "${state.searchQuery}".`;
      }
      ui.list.appendChild(empty);
    } else {
      const frag = document.createDocumentFragment();
      for (const chat of visible) {
        const isSelected = state.selectedKeys.has(chat.key);
        const isDupe = dupes.has(chat.title.trim().toLowerCase());

        const row = document.createElement("div");
        row.className = `chat-item${isSelected ? " selected" : ""}`;

        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.className = "chat-checkbox";
        cb.checked = isSelected;
        cb.disabled = state.isDeleting;

        const titleSpan = document.createElement("span");
        titleSpan.className = "chat-title";
        titleSpan.textContent = chat.title;
        titleSpan.title = chat.title;

        const locateBtn = document.createElement("button");
        locateBtn.className = "locate-btn";
        locateBtn.title = "Highlight this chat in the Gemini sidebar";
        locateBtn.textContent = "⌖";
        locateBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const live = relocateChat(chat);
          if (live?.rowEl) {
            live.rowEl.scrollIntoView({ block: "center", behavior: "smooth" });
            live.rowEl.classList.remove("gcc-row-pulse");
            void live.rowEl.offsetWidth;
            live.rowEl.classList.add("gcc-row-pulse");
          }
        });

        row.addEventListener("click", (e) => {
          if (state.isDeleting) return;
          const nextChecked = e.target === cb ? cb.checked : !isSelected;
          toggleSelection(chat.key, nextChecked, e.shiftKey);
        });

        row.appendChild(cb);
        row.appendChild(titleSpan);
        if (isDupe) {
          const pill = document.createElement("span");
          pill.className = "dupe-pill";
          pill.textContent = "dupe";
          row.appendChild(pill);
        }
        row.appendChild(locateBtn);
        frag.appendChild(row);
      }
      ui.list.appendChild(frag);
    }
    ui.list.scrollTop = prevScrollTop;

    // Confirm box & footer
    ui.selectedCount.textContent = String(flagged);
    ui.deleteBtn.disabled = state.isDeleting || state.isLoadingMore || flagged === 0;
    ui.deleteBtn.textContent = flagged > 0 ? `Delete Selected (${flagged})` : "Delete Selected";

    ui.confirmBox.classList.toggle("show", state.confirmingDelete && !state.isDeleting && flagged > 0);
    if (state.confirmingDelete) {
      ui.confirmText.textContent = `Permanently delete ${flagged} flagged chat${flagged === 1 ? "" : "s"
        }? This cannot be undone.`;
    }
  }

  function togglePanel(forceOpen) {
    state.isOpen = typeof forceOpen === "boolean" ? forceOpen : !state.isOpen;
    state.confirmingDelete = false;
    if (state.isOpen) {
      scanChats();
    } else {
      removeAllInlineCheckboxes();
      renderPanel();
    }
  }

  // ============================================================================
  // Chrome Extension Messaging & Lifecycle
  // ============================================================================
  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === "GCC_TOGGLE_PANEL") {
        togglePanel();
      }
    });
  }

  // Re-sync gently if the user manually scrolls the sidebar while the panel is open
  let mutationTimer = null;
  const observer = new MutationObserver((mutations) => {
    if (!state.isOpen || state.isDeleting || state.isLoadingMore) return;
    // Ignore mutations originating from our own injected checkboxes/host
    const relevant = mutations.some((m) => {
      const t = m.target;
      if (!(t instanceof Element)) return false;
      if (t.id === "gcc-shadow-host" || t.closest?.(".gcc-inline-wrap")) return false;
      return m.addedNodes.length > 0 || m.removedNodes.length > 0;
    });
    if (!relevant) return;

    clearTimeout(mutationTimer);
    mutationTimer = setTimeout(() => {
      const prevSig = state.chats.map((c) => `${c.key}|${c.title}`).join("\n");
      scanChats();
      // (scanChats updates state.chats; check was cheap and scrollTop is preserved)
      void prevSig;
    }, 650);
  });

  function init() {
    mountUI();
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
