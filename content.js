// JobTick content script.
//
// Runs on multiple job-board sites, each with a different DOM shape, so the
// site-specific bits (how to find a job link, its title element, what to
// highlight, what to hide when filtering) live in SITE_ADAPTERS below. The
// rest of the file is shared logic.
//
// Tesla's job list is virtualized (react-virtuoso): only rows near the
// viewport exist in the DOM, and as the user scrolls, React recycles <li>
// nodes to represent different jobs rather than creating new ones. That
// means a row's DOM node can silently start representing a different job
// than it did a moment ago, so we can't trust "this row already has a
// control" — we re-verify against the currently-rendered job on every pass.
// Zipline's list is a plain CSS grid (not virtualized), so this is mostly a
// non-issue there, but the same code path handles it fine either way.

(function () {
  'use strict';

  const TITLE_WRAP_CLASS = 'jobtick-title-wrap';
  const CONTROL_CLASS = 'jobtick-status-btn';
  const STATE_CLASSES = ['jobtick-state-to-apply', 'jobtick-state-applied'];

  // 'none' -> not tracked. 'to_apply' -> yellow, need to apply.
  // 'applied' -> green, already applied (title struck through).
  function nextState(state) {
    if (state === 'to_apply') return 'applied';
    if (state === 'applied') return 'none';
    return 'to_apply';
  }

  const SITE_ADAPTERS = [
    {
      id: 'tesla',
      matchesHost: (host) => /(^|\.)tesla\.com$/.test(host),
      jobLinkSelector: 'a[href*="/careers/search/job/"]',
      getTitleEl: (anchor) => anchor, // Tesla's <a> wraps only the title text.
      // The row to hide when filtering. The <li> is a virtuoso slot padded
      // well beyond the visible content, but hiding it (not just its
      // content) is what actually removes it from layout.
      getRowEl: (anchor) => anchor.closest('li') || anchor.parentElement,
      // The box to highlight: climb from the title until we find the
      // ancestor whose *parent* also has a <button> sibling ("Learn More")
      // — that ancestor is just the title+meta content, excluding both the
      // button and the virtualized slot's empty padding.
      getHighlightEl: (anchor, titleEl, wrapEl) => {
        let el = wrapEl;
        for (let hops = 0; el && el.parentElement && hops < 6; hops++) {
          const parent = el.parentElement;
          const hasButtonSibling = Array.from(parent.children).some((c) => c.tagName === 'BUTTON');
          if (hasButtonSibling) return el;
          el = parent;
        }
        return anchor.closest('li') || wrapEl;
      },
    },
    {
      id: 'zipline',
      matchesHost: (host) => /(^|\.)zipline\.com$/.test(host),
      jobLinkSelector: 'a[href*="/open-roles/"]',
      // Exclude non-job links that happen to contain "/open-roles/" (e.g. a
      // "skip to content" anchor with a #hash, or the bare listing page).
      isValidLink: (anchor) => /^\/open-roles\/\d+$/.test(new URL(anchor.href).pathname),
      getTitleEl: (anchor) => anchor.querySelector('h3') || anchor,
      // Each card is wrapped in its own single-child grid-item div; hiding
      // that (not the <a> itself) is what cleanly removes it from the grid.
      getRowEl: (anchor) => anchor.parentElement || anchor,
      // The whole card is just [title, company/location] — no extra button
      // to avoid — so the whole anchor is the right thing to highlight.
      getHighlightEl: (anchor) => anchor,
    },
  ];

  const activeAdapter = SITE_ADAPTERS.find((a) => a.matchesHost(location.hostname));
  if (!activeAdapter) return;

  /** @type {Map<string, 'to_apply' | 'applied'>} */
  const stateCache = new Map();

  let observer = null;
  let rescanScheduled = false;
  let currentFilter = 'all'; // 'all' | 'to_apply' | 'applied'
  let filterEl = null;

  function jobIdFromAnchor(anchor) {
    try {
      const u = new URL(anchor.href, location.href);
      return u.origin + u.pathname;
    } catch (e) {
      return anchor.getAttribute('href');
    }
  }

  function ensureWrap(titleEl) {
    let wrap = titleEl.parentElement;
    if (!wrap || !wrap.classList.contains(TITLE_WRAP_CLASS)) {
      wrap = document.createElement('span');
      wrap.className = TITLE_WRAP_CLASS;
      titleEl.parentElement.insertBefore(wrap, titleEl);
      wrap.appendChild(titleEl);
    }
    let control = wrap.querySelector(':scope > button.' + CONTROL_CLASS);
    if (!control) {
      control = document.createElement('button');
      control.type = 'button';
      control.className = CONTROL_CLASS;
      wrap.insertBefore(control, titleEl);
    }
    return { wrap, control };
  }

  function applyVisualState(control, highlightEl, state) {
    control.dataset.state = state;
    control.setAttribute(
      'aria-label',
      state === 'to_apply' ? 'Marked: need to apply' : state === 'applied' ? 'Marked: applied' : 'Mark job status'
    );
    if (highlightEl) {
      highlightEl.classList.remove(...STATE_CLASSES);
      if (state === 'to_apply') highlightEl.classList.add('jobtick-state-to-apply');
      if (state === 'applied') highlightEl.classList.add('jobtick-state-applied');
    }
  }

  function setState(jobId, title, url, state) {
    if (state === 'none') {
      stateCache.delete(jobId);
      chrome.storage.sync.remove(jobId);
    } else {
      stateCache.set(jobId, state);
      chrome.storage.sync.set({ [jobId]: { title, url, status: state, updatedAt: Date.now() } });
    }
  }

  function applyRowFilter(rowEl, state) {
    const visible =
      currentFilter === 'all' ||
      (currentFilter === 'to_apply' && state === 'to_apply') ||
      (currentFilter === 'applied' && state === 'applied');
    rowEl.style.display = visible ? '' : 'none';
  }

  function processRow(anchor) {
    if (activeAdapter.isValidLink && !activeAdapter.isValidLink(anchor)) return;

    const jobId = jobIdFromAnchor(anchor);
    if (!jobId) return;

    const titleEl = activeAdapter.getTitleEl(anchor);
    const title = titleEl.textContent.trim();
    const url = anchor.href;

    const { wrap, control } = ensureWrap(titleEl);
    const highlightEl = activeAdapter.getHighlightEl(anchor, titleEl, wrap);
    const rowEl = activeAdapter.getRowEl(anchor);

    control.dataset.jobId = jobId;
    control.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const state = nextState(control.dataset.state || 'none');
      setState(jobId, title, url, state);
      applyVisualState(control, highlightEl, state);
      if (rowEl) applyRowFilter(rowEl, state);
    };

    const state = stateCache.get(jobId) || 'none';
    applyVisualState(control, highlightEl, state);
    if (rowEl) applyRowFilter(rowEl, state);
  }

  function scanAllRows() {
    document.querySelectorAll(activeAdapter.jobLinkSelector).forEach(processRow);
  }

  function scheduleRescan() {
    if (rescanScheduled) return;
    rescanScheduled = true;
    requestAnimationFrame(() => {
      rescanScheduled = false;
      scanAllRows();
    });
  }

  function ensureFilterWidget() {
    if (filterEl) return filterEl;
    filterEl = document.createElement('div');
    filterEl.id = 'jobtick-filter';
    const options = [
      ['all', 'All'],
      ['to_apply', 'To apply'],
      ['applied', 'Applied'],
    ];
    for (const [value, label] of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.dataset.value = value;
      btn.className = value === currentFilter ? 'active' : '';
      btn.onclick = () => {
        currentFilter = value;
        filterEl.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.value === value));
        scanAllRows();
      };
      filterEl.appendChild(btn);
    }
    document.body.appendChild(filterEl);
    return filterEl;
  }

  function startObserving() {
    const target =
      document.querySelector('[data-testid="virtuoso-item-list"]') ||
      document.querySelector('main') ||
      document.body;

    if (observer) observer.disconnect();
    observer = new MutationObserver(scheduleRescan);
    observer.observe(target, { childList: true, subtree: true });
  }

  // Older versions of this extension keyed storage by URL pathname alone
  // (e.g. "/careers/search/job/xyz-123"), which risks collisions now that
  // multiple sites are supported, and had no tri-state "status" field
  // (a stored entry always meant "applied"). Migrate those forward.
  function migrateLegacyEntries(items) {
    const updates = {};
    const removals = [];
    for (const [key, data] of Object.entries(items)) {
      if (!data || typeof data !== 'object' || !data.url) continue;
      const needsRekey = key.startsWith('/');
      const needsStatus = !data.status;
      if (!needsRekey && !needsStatus) continue;
      let newKey = key;
      if (needsRekey) {
        try {
          const u = new URL(data.url);
          newKey = u.origin + u.pathname;
        } catch (e) {
          continue;
        }
      }
      updates[newKey] = { title: data.title, url: data.url, status: data.status || 'applied', updatedAt: data.updatedAt || Date.now() };
      if (needsRekey) removals.push(key);
    }
    if (Object.keys(updates).length) chrome.storage.sync.set(updates);
    if (removals.length) chrome.storage.sync.remove(removals);
    return updates;
  }

  function init() {
    chrome.storage.sync.get(null, (items) => {
      const migrated = migrateLegacyEntries(items || {});
      const merged = { ...items, ...migrated };
      for (const [jobId, data] of Object.entries(merged)) {
        if (data && typeof data === 'object' && data.url && data.status) {
          stateCache.set(jobId, data.status);
        }
      }
      ensureFilterWidget();
      scanAllRows();
      startObserving();
    });
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync') return;
    for (const [key, change] of Object.entries(changes)) {
      if (change.newValue && change.newValue.status) {
        stateCache.set(key, change.newValue.status);
      } else {
        stateCache.delete(key);
      }
    }
    scanAllRows();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // The job list often finishes its first AJAX load slightly after
  // document_idle fires. Retry a couple of times early on in case the very
  // first scan runs before any rows exist yet.
  let bootAttempts = 0;
  const bootInterval = setInterval(() => {
    bootAttempts++;
    if (document.querySelector(activeAdapter.jobLinkSelector) || bootAttempts > 20) {
      clearInterval(bootInterval);
      scanAllRows();
      if (!observer) startObserving();
    }
  }, 500);
})();
