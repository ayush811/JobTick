(function () {
  'use strict';

  const listEl = document.getElementById('job-list');
  const emptyEl = document.getElementById('empty-state');
  const summaryEl = document.getElementById('summary');
  const clearBtn = document.getElementById('clear-all');

  function isJobEntry(value) {
    return value && typeof value === 'object' && typeof value.url === 'string';
  }

  function render() {
    chrome.storage.sync.get(null, (items) => {
      const jobs = Object.values(items || {})
        .filter(isJobEntry)
        .sort((a, b) => (b.appliedAt || 0) - (a.appliedAt || 0));

      listEl.innerHTML = '';
      summaryEl.textContent = `${jobs.length} job${jobs.length === 1 ? '' : 's'} applied`;
      emptyEl.style.display = jobs.length === 0 ? 'block' : 'none';
      listEl.style.display = jobs.length === 0 ? 'none' : 'block';

      for (const job of jobs) {
        const li = document.createElement('li');

        const link = document.createElement('a');
        link.href = job.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = job.title || job.url;
        li.appendChild(link);

        if (job.appliedAt) {
          const meta = document.createElement('span');
          meta.className = 'applied-at';
          meta.textContent = 'Applied ' + new Date(job.appliedAt).toLocaleDateString();
          li.appendChild(meta);
        }

        listEl.appendChild(li);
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
