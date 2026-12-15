(function () {
  'use strict';

  const statusDot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const liveStats = document.getElementById('live-stats');
  const controls = document.getElementById('controls');
  const openCard = document.getElementById('open-card');
  const runsCount = document.getElementById('runs-count');
  const runsList = document.getElementById('runs-list');

  let activeTabId = null;

  function sendToTab(action, value) {
    if (!activeTabId) return;
    chrome.tabs.sendMessage(activeTabId, { __ptPopup: true, action, value }, () => {
      void chrome.runtime.lastError;
      refreshStatus();
    });
  }

  function refreshStatus() {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab || !tab.id) return;
      activeTabId = tab.id;

      chrome.tabs.sendMessage(tab.id, { __ptPopup: true, action: 'getStatus' }, (res) => {
        if (chrome.runtime.lastError || !res || !res.active) {
          statusDot.classList.remove('online');
          statusText.textContent = 'Geen actieve PolyTrack-tab gedetecteerd.';
          liveStats.style.display = 'none';
          controls.style.display = 'none';
          openCard.style.display = 'flex';
          return;
        }

        statusDot.classList.add('online');
        statusText.textContent = res.paused ? 'Verbonden — Game gepauzeerd' : 'Verbonden met PolyTrack';
        liveStats.style.display = 'grid';
        controls.style.display = 'flex';
        openCard.style.display = 'none';

        document.getElementById('st-fps').textContent = res.fps ?? '--';
        document.getElementById('st-speed').textContent = `${Number(res.timeScale || 1).toFixed(2)}x`;
        document.getElementById('st-frame').textContent = res.frameCount ?? 0;
      });
    });
  }

  function loadStoredRuns() {
    chrome.storage?.local?.get(['pt_tas_runs_v2'], (data) => {
      const runs = Array.isArray(data?.pt_tas_runs_v2) ? data.pt_tas_runs_v2 : [];
      runsCount.textContent = String(runs.length);
      if (runs.length === 0) {
        runsList.innerHTML = '<div class="muted">Nog geen runs opgeslagen.</div>';
        return;
      }
      runsList.innerHTML = runs
        .slice(0, 6)
        .map(
          (r) =>
            `<div class="run-item"><span>${r.name}</span><span class="muted">${r.track || ''} (${(r.events || []).length})</span></div>`
        )
        .join('');
    });
  }

  document.getElementById('btn-toggle-menu').addEventListener('click', () => sendToTab('toggleMenu'));
  document.getElementById('btn-toggle-pause').addEventListener('click', () => sendToTab('togglePause'));
  document.querySelectorAll('.preset').forEach((btn) => {
    btn.addEventListener('click', () => sendToTab('setTimeScale', parseFloat(btn.dataset.speed)));
  });
  document.getElementById('btn-open-game').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://polytrack-game.com/' });
  });

  refreshStatus();
  loadStoredRuns();
})();
