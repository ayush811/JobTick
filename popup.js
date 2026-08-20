(function () {
  'use strict';

  const groupsEl = document.getElementById('job-groups');
  const emptyEl = document.getElementById('empty-state');
  const summaryEl = document.getElementById('summary');
  const clearBtn = document.getElementById('clear-all');

  const SECTIONS = [
    { status: 'applied', label: 'Applied' },
    { status: 'to_apply', label: 'To Apply' },
  ];

  function isJobEntry(value) {
    return value && typeof value === 'object' && typeof value.url === 'string';
  }

  function buildSection(label, jobs) {
    const section = document.createElement('section');

    const heading = document.createElement('h2');
    heading.textContent = `${label} (${jobs.length})`;
    section.appendChild(heading);

    const list = document.createElement('ul');
    for (const job of jobs) {
      const li = document.createElement('li');

      const link = document.createElement('a');
      link.href = job.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = job.title || job.url;
      li.appendChild(link);

      if (job.updatedAt) {
        const meta = document.createElement('span');
        meta.className = 'updated-at';
        meta.textContent = new Date(job.updatedAt).toLocaleDateString();
        li.appendChild(meta);
      }

      list.appendChild(li);
    }
    section.appendChild(list);
    return section;
  }

  function render() {
    chrome.storage.sync.get(null, (items) => {
      const jobs = Object.values(items || {}).filter(isJobEntry);
      jobs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

      groupsEl.innerHTML = '';
      summaryEl.textContent = `${jobs.length} tracked`;
      emptyEl.style.display = jobs.length === 0 ? 'block' : 'none';
      groupsEl.style.display = jobs.length === 0 ? 'none' : 'block';

      for (const { status, label } of SECTIONS) {
        const matching = jobs.filter((j) => j.status === status);
        if (matching.length === 0) continue;
        groupsEl.appendChild(buildSection(label, matching));
      }
    });
  }

  clearBtn.addEventListener('click', () => {
    if (!confirm('Clear all JobTick data? This cannot be undone.')) return;
    chrome.storage.sync.clear(() => render());
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync') render();
  });

  render();
})();
