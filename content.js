// JobTick content script — runs on Tesla's careers search page.
//
// Tesla renders the job list with react-virtuoso, a *virtualized* list:
// only rows near the viewport exist in the DOM at any moment, and as the
// user scrolls, React recycles/reuses <li> nodes for different jobs rather
// than always creating fresh ones. That has two consequences we design
// around below:
//   1. New rows can appear at any time -> MutationObserver, not a one-shot scan.
//   2. A row's DOM node can silently start representing a *different* job
//      than it did a moment ago -> we can't just check "does this row
//      already have a checkbox", we must also verify the checkbox still
//      matches the job currently rendered in that row.
//
// We deliberately avoid Tesla's hashed CSS-module class names (e.g.
// "style_SearchListItem__g5cad") since those are build artifacts that can
// change on any Tesla deploy. Instead we key off the one thing that's
// structurally guaranteed: an <a> whose href points at a job posting.

(function () {
  'use strict';

  const JOB_LINK_SELECTOR = 'a[href*="/careers/search/job/"]';
  const CHECKBOX_CLASS = 'jobtick-checkbox';
  const ROW_APPLIED_CLASS = 'jobtick-applied-row';
  const TITLE_WRAP_CLASS = 'jobtick-title-wrap';

  /** @type {Map<string, {title: string, url: string}>} */
  const appliedCache = new Map();

  let observer = null;
  let rescanScheduled = false;

  function jobIdFromAnchor(anchor) {
    try {
      return new URL(anchor.href, location.href).pathname;
    } catch (e) {
      return anchor.getAttribute('href');
    }
  }

  function findRow(anchor) {
    // Highlight only the title+meta content box, not the whole <li>.
    // Tesla's list is virtualized (react-virtuoso): every <li> is padded
    // out to a fixed row slot (measured ~100px) regardless of actual
    // content height (~56px), and the divider between rows is a ::after
    // pseudo-element drawn near that slot's outer edge. A background sized
    // to the <li> either bleeds into the divider/next row or, if inset,
    // still overlaps the "Learn More" button which is also inside the
    // <li>. So instead we climb from the title link until we find the
    // ancestor whose *parent* also has a <button> sibling — that ancestor
    // is the title+meta box, which naturally excludes both the button and
    // the slot's empty padding.
    let el = anchor.parentElement;
    for (let hops = 0; el && el.parentElement && hops < 6; hops++) {
      const parent = el.parentElement;
      const hasButtonSibling = Array.from(parent.children).some((c) => c.tagName === 'BUTTON');
      if (hasButtonSibling) return el;
      el = parent;
    }
    return anchor.closest('li') || anchor.parentElement;
  }

  function ensureCheckbox(anchor) {
    const wrap = anchor.parentElement;
    let checkbox = wrap.querySelector(':scope > input.' + CHECKBOX_CLASS);
    if (checkbox) return checkbox;

    wrap.classList.add(TITLE_WRAP_CLASS);
    checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = CHECKBOX_CLASS;
    checkbox.setAttribute('aria-label', 'Mark job as applied');
    // Prevent the click from bubbling into the row/title link handlers.
    checkbox.addEventListener('click', (e) => e.stopPropagation());
    wrap.insertBefore(checkbox, anchor);
    return checkbox;
  }

  function setChecked(jobId, title, url, checked) {
    if (checked) {
      appliedCache.set(jobId, { title, url });
      chrome.storage.sync.set({
        [jobId]: { title, url, appliedAt: Date.now() },
      });
    } else {
      appliedCache.delete(jobId);
      chrome.storage.sync.remove(jobId);
    }
  }

  function processRow(anchor) {
    const jobId = jobIdFromAnchor(anchor);
    if (!jobId) return;

    const title = anchor.textContent.trim();
    const url = anchor.href;
    const row = findRow(anchor);
    const checkbox = ensureCheckbox(anchor);

    // Re-bind on every pass (row nodes get recycled by virtuoso, so a
    // listener bound to a stale jobId would silently write to the wrong
    // job). Overwriting onchange is cheap and avoids listener buildup.
    checkbox.dataset.jobId = jobId;
    checkbox.onchange = () => {
      setChecked(jobId, title, url, checkbox.checked);
      if (row) row.classList.toggle(ROW_APPLIED_CLASS, checkbox.checked);
    };

    const isApplied = appliedCache.has(jobId);
    checkbox.checked = isApplied;
    if (row) row.classList.toggle(ROW_APPLIED_CLASS, isApplied);
  }

  function scanAllRows() {
    const anchors = document.querySelectorAll(JOB_LINK_SELECTOR);
    anchors.forEach(processRow);
  }

  function scheduleRescan() {
    if (rescanScheduled) return;
    rescanScheduled = true;
    requestAnimationFrame(() => {
      rescanScheduled = false;
      scanAllRows();
    });
  }

  function startObserving() {
    // Prefer watching virtuoso's item-list container directly; fall back
    // to <main>, then <body>, so we degrade gracefully if Tesla changes
    // markup rather than breaking outright.
    const target =
      document.querySelector('[data-testid="virtuoso-item-list"]') ||
      document.querySelector('main') ||
      document.body;

    if (observer) observer.disconnect();
    observer = new MutationObserver(scheduleRescan);
    observer.observe(target, { childList: true, subtree: true });
  }

  function init() {
    chrome.storage.sync.get(null, (items) => {
      for (const [jobId, data] of Object.entries(items || {})) {
        if (data && typeof data === 'object' && data.url) {
          appliedCache.set(jobId, { title: data.title, url: data.url });
        }
      }
      scanAllRows();
      startObserving();
    });
  }

  // Keep in sync if storage changes elsewhere (popup "clear all", or the
  // same account syncing changes from another tab/device).
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync') return;
    for (const [key, change] of Object.entries(changes)) {
      if (change.newValue) {
        appliedCache.set(key, {
          title: change.newValue.title,
          url: change.newValue.url,
        });
      } else {
        appliedCache.delete(key);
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
  // document_idle fires. Retry a couple of times early on in case the
  // very first scan runs before any rows exist yet.
  let bootAttempts = 0;
  const bootInterval = setInterval(() => {
    bootAttempts++;
    if (document.querySelector(JOB_LINK_SELECTOR) || bootAttempts > 20) {
      clearInterval(bootInterval);
      scanAllRows();
      if (!observer) startObserving();
    }
  }, 500);
})();
