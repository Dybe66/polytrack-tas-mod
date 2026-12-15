(function () {
  'use strict';

  const ns = window.__PolyTrackTAS;
  if (!ns || !ns.isTopFrame || ns.uiInitialized) return;

  const { clock, core, orig, TRACKED_KEYS, evolver } = ns;

  let menuVisible = true;
  let activeTab = 'control';
  const el = {};

  function formatMs(ms) {
    const clamped = Math.max(0, ms || 0);
    const totalSec = clamped / 1000;
    const mins = Math.floor(totalSec / 60);
    const secs = (totalSec % 60).toFixed(3).padStart(6, '0');
    return mins > 0 ? `${mins}:${secs}` : `${secs}s`;
  }

  function formatDelta(deltaMs) {
    if (deltaMs === null || deltaMs === undefined) return '--';
    const sign = deltaMs <= 0 ? '-' : '+';
    return `${sign}${(Math.abs(deltaMs) / 1000).toFixed(3)}s`;
  }

  function buildKeyOptions(selectedCode) {
    let html = '';
    for (const [code, info] of TRACKED_KEYS.entries()) {
      const sel = code === selectedCode ? 'selected' : '';
      html += `<option value="${code}" ${sel}>${info.label} (${code})</option>`;
    }
    return html;
  }

  function toggleMenu() {
    menuVisible = !menuVisible;
    if (el.panel) el.panel.style.display = menuVisible ? 'flex' : 'none';
    if (el.openBtn) el.openBtn.style.display = menuVisible ? 'none' : 'block';
  }

  function switchTab(tabName) {
    activeTab = tabName;
    el.root.querySelectorAll('.pt-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    el.root.querySelectorAll('.pt-tab-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.pane === tabName);
    });
  }

  // =========================================================================
  // RENDER FUNCTIES PER MODULE
  // =========================================================================
  function renderControlState() {
    if (!el.speedSlider) return;
    el.speedSlider.value = clock.state.timeScale;
    el.speedVal.textContent = `${clock.state.timeScale.toFixed(2)}x`;
    el.fpsSelect.value = String(clock.state.fixedFps);

    el.pauseBtn.textContent = clock.state.paused ? '▶ Hervatten (P)' : '⏸ Pauzeren (P)';
    el.pauseBtn.classList.toggle('pt-btn-warn', clock.state.paused);

    el.recBtn.textContent = core.state.recording ? '⏹ Stop Opname' : '⏺ Opnemen';
    el.recBtn.classList.toggle('pt-btn-danger', core.state.recording);

    el.playBtn.textContent = core.state.playing ? '⏹ Stop Playback' : '▶ Speel TAS af';
    el.playBtn.classList.toggle('pt-btn-success', core.state.playing);

    el.tasCount.textContent = `Inputs: ${core.state.tasEvents.length}`;
    renderStatusBadge();
  }

  function renderStatusBadge() {
    if (!el.statusBadge) return;
    if (!core.settings.showTimeBadge) {
      el.statusBadge.style.display = 'none';
      return;
    }

    const pills = [];
    if (clock.state.paused) {
      pills.push('<span class="pt-pill pt-pill-amber">PAUSED</span>');
    }
    if (clock.state.timeScale !== 1.0) {
      pills.push(`<span class="pt-pill pt-pill-blue">${clock.state.timeScale.toFixed(2)}x</span>`);
    }
    if (core.state.recording) {
      pills.push('<span class="pt-pill pt-pill-red">● REC</span>');
    }
    if (core.state.playing) {
      pills.push('<span class="pt-pill pt-pill-green">▶ TAS</span>');
    }

    if (pills.length === 0) {
      el.statusBadge.style.display = 'none';
    } else {
      el.statusBadge.style.display = 'flex';
      el.statusBadge.innerHTML = pills.join('') + `<span style="color:#cbd5e1;">F:${clock.state.frameCount}</span>`;
    }
  }

  function renderEditorList() {
    if (!el.editorList) return;
    const events = core.state.tasEvents;
    el.editorSummary.textContent = `${events.length} events`;

    if (events.length === 0) {
      el.editorList.innerHTML = '<div class="pt-muted" style="text-align:center;padding:12px;">Geen TAS-events. Neem een run op of voeg handmatig een frame toe.</div>';
      return;
    }

    el.editorList.innerHTML = events
      .map(
        (ev) => `
      <div class="pt-event-row" data-id="${ev.id}">
        <input type="number" class="pt-input pt-ev-frame" min="0" value="${ev.frame}" title="Frame">
        <select class="pt-select pt-ev-code">${buildKeyOptions(ev.code)}</select>
        <select class="pt-select pt-ev-type">
          <option value="keydown" ${ev.type === 'keydown' ? 'selected' : ''}>DOWN</option>
          <option value="keyup" ${ev.type === 'keyup' ? 'selected' : ''}>UP</option>
        </select>
        <button class="pt-btn pt-btn-sm pt-ev-del" title="Verwijder">×</button>
      </div>`
      )
      .join('');
  }

  function renderRunsList() {
    if (!el.runsList) return;
    const runs = core.state.runs;
    el.runsCount.textContent = `${runs.length} opgeslagen`;

    if (runs.length === 0) {
      el.runsList.innerHTML = '<div class="pt-muted" style="text-align:center;padding:12px;">Nog geen opgeslagen TAS-runs.</div>';
      return;
    }

    el.runsList.innerHTML = runs
      .map((run) => {
        const isActive = run.id === core.state.currentRunId ? 'active' : '';
        return `
        <div class="pt-run-card ${isActive}" data-run-id="${run.id}">
          <div class="pt-row">
            <strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(run.name)}</strong>
            <span class="pt-pill pt-pill-blue">${escapeHtml(run.track || 'Track')}</span>
          </div>
          <div class="pt-row">
            <span class="pt-muted">${(run.events || []).length} events</span>
            <div style="display:flex;gap:4px;">
              <button class="pt-btn pt-btn-sm pt-btn-primary pt-run-load">Laden</button>
              <button class="pt-btn pt-btn-sm pt-run-dup">Kopie</button>
              <button class="pt-btn pt-btn-sm pt-btn-danger pt-run-del">×</button>
            </div>
          </div>
        </div>`;
      })
      .join('');
  }

  function renderSplits() {
    if (!el.splitsList) return;
    const timer = core.state.timer;
    const pbSplits = core.state.pbs[core.state.currentTrack] || [];

    el.splitTrackInput.value = core.state.currentTrack;
    el.splitPbInfo.textContent = pbSplits.length > 0 ? `PB: ${pbSplits.length} splits (${formatMs(pbSplits[pbSplits.length - 1])})` : 'Geen PB opgeslagen';
    el.splitStartBtn.textContent = timer.running ? '⏱ Split (B)' : '▶ Start (B)';

    if (timer.splits.length === 0) {
      el.splitsList.innerHTML = '<div class="pt-muted" style="text-align:center;padding:10px;">Druk op B voor een split tijdens het rijden.</div>';
    } else {
      el.splitsList.innerHTML = timer.splits
        .map((s) => {
          const deltaClass = s.deltaMs === null ? '' : s.deltaMs <= 0 ? 'pt-delta-ahead' : 'pt-delta-behind';
          return `
          <div class="pt-split-row">
            <span>Split #${s.index}</span>
            <span>${formatMs(s.timeMs)}</span>
            <span class="${deltaClass}">${formatDelta(s.deltaMs)}</span>
          </div>`;
        })
        .join('');
    }
  }

  function renderInputHud() {
    if (!el.hudKeys) return;
    const pressed = core.state.pressedKeys;
    const has = (codes) => codes.some((c) => pressed.has(c));

    el.hudKeys.up.classList.toggle('active', has(['KeyW', 'ArrowUp']));
    el.hudKeys.down.classList.toggle('active', has(['KeyS', 'ArrowDown']));
    el.hudKeys.left.classList.toggle('active', has(['KeyA', 'ArrowLeft']));
    el.hudKeys.right.classList.toggle('active', has(['KeyD', 'ArrowRight']));
    el.hudKeys.brake.classList.toggle('active', has(['Space']));

    if (el.historyHud && core.settings.showHistoryHud) {
      const items = core.state.inputHistory.slice(0, 7);
      el.historyHud.innerHTML =
        '<div style="font-size:10px;color:#94a3b8;margin-bottom:2px;">INPUT HISTORY</div>' +
        (items.length === 0
          ? '<div style="color:#64748b;">-</div>'
          : items
              .map(
                (h) =>
                  `<div class="pt-hist-item ${h.active ? 'active' : ''}"><span>${h.label}</span><span>${h.durationFrames}f</span></div>`
              )
              .join(''));
    }
  }

  function renderHudVisibility() {
    if (!el.inputHud) return;
    el.inputHud.style.display = core.settings.showInputHud ? 'flex' : 'none';
    el.historyHud.style.display = core.settings.showHistoryHud ? 'flex' : 'none';
    el.splitHud.style.display = core.settings.showSplitHud ? 'block' : 'none';
    renderStatusBadge();
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // =========================================================================
  // DOM INJECTIE
  // =========================================================================
  function injectUI() {
    if (document.getElementById('pt-tas-root')) return;

    const style = document.createElement('style');
    style.textContent = ns.UI_CSS || '';
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'pt-tas-root';
    root.innerHTML = `
      <button id="pt-open-btn">TAS Menu (F2)</button>
      <div id="pt-status-badge" style="display:none;"></div>

      <div id="pt-tas-panel">
        <div class="pt-header" id="pt-drag-handle">
          <span>PolyTrack Utility <span class="pt-badge">TAS v2</span></span>
          <button class="pt-close" id="pt-close-btn" title="Verbergen (F2)">×</button>
        </div>

        <div class="pt-tabs">
          <button class="pt-tab active" data-tab="control">Control</button>
          <button class="pt-tab" data-tab="editor">Editor</button>
          <button class="pt-tab" data-tab="runs">Runs</button>
          <button class="pt-tab" data-tab="splits">Splits</button>
          <button class="pt-tab" data-tab="ai">AI</button>
          <button class="pt-tab" data-tab="hud">HUD</button>
        </div>

        <div class="pt-body">
          <!-- TAB 1: CONTROL -->
          <div class="pt-tab-pane active" data-pane="control">
            <div class="pt-stats">
              <div id="pt-fps">FPS: --</div>
              <div id="pt-frame">F: 0</div>
              <div id="pt-vtime">0.0s</div>
            </div>

            <div class="pt-section">
              <div class="pt-row">
                <span class="pt-label">Tijdschaal (Slow-Mo)</span>
                <span id="pt-speed-val" style="font-family:monospace;color:#60a5fa;font-weight:700;">1.00x</span>
              </div>
              <input type="range" id="pt-speed-slider" class="pt-slider" min="0.05" max="2.0" step="0.05" value="1.0">
              <div class="pt-presets">
                <button class="pt-preset" data-speed="0.1">0.1x</button>
                <button class="pt-preset" data-speed="0.25">0.25x</button>
                <button class="pt-preset" data-speed="0.5">0.5x</button>
                <button class="pt-preset" data-speed="1.0">1.0x</button>
                <button class="pt-preset" data-speed="1.5">1.5x</button>
              </div>
            </div>

            <div class="pt-section">
              <div class="pt-row">
                <span class="pt-label">Frame Advance</span>
                <select id="pt-fps-select" class="pt-select" title="Vaste stapgrootte bij Frame Advance">
                  <option value="60">60 Hz stap</option>
                  <option value="120">120 Hz stap</option>
                  <option value="30">30 Hz stap</option>
                </select>
              </div>
              <div class="pt-row">
                <button class="pt-btn" id="pt-pause-btn">⏸ Pauzeren (P)</button>
                <button class="pt-btn" id="pt-step1-btn">⏭ +1 (.)</button>
                <button class="pt-btn" id="pt-step5-btn">⏩ +5 (,)</button>
              </div>
            </div>

            <div class="pt-section">
              <div class="pt-row">
                <span class="pt-label">TAS Opname & Playback</span>
                <span id="pt-tas-count" class="pt-muted">Inputs: 0</span>
              </div>
              <div class="pt-row">
                <button class="pt-btn" id="pt-rec-btn">⏺ Opnemen</button>
                <button class="pt-btn" id="pt-play-btn">▶ Speel TAS af</button>
              </div>
              <label class="pt-row" style="cursor:pointer;">
                <span class="pt-muted">Auto-restart (R) bij start playback</span>
                <input type="checkbox" id="pt-autorestart-cb">
              </label>
            </div>
          </div>

          <!-- TAB 2: TAS TIMELINE EDITOR -->
          <div class="pt-tab-pane" data-pane="editor">
            <div class="pt-section">
              <div class="pt-row">
                <span class="pt-label">Event toevoegen</span>
                <span id="pt-editor-summary" class="pt-muted">0 events</span>
              </div>
              <div class="pt-row">
                <input type="number" id="pt-add-frame" class="pt-input" style="width:65px;" min="0" value="0" placeholder="Frame">
                <select id="pt-add-code" class="pt-select" style="flex:1;">${buildKeyOptions('KeyW')}</select>
                <select id="pt-add-type" class="pt-select" style="width:72px;">
                  <option value="keydown">DOWN</option>
                  <option value="keyup">UP</option>
                </select>
                <button class="pt-btn pt-btn-sm pt-btn-primary" id="pt-add-ev-btn">+</button>
              </div>
              <div class="pt-row">
                <button class="pt-btn pt-btn-sm" id="pt-shift-m5">-5f</button>
                <button class="pt-btn pt-btn-sm" id="pt-shift-m1">-1f</button>
                <button class="pt-btn pt-btn-sm" id="pt-shift-p1">+1f</button>
                <button class="pt-btn pt-btn-sm" id="pt-shift-p5">+5f</button>
                <button class="pt-btn pt-btn-sm pt-btn-danger" id="pt-clear-ev-btn">Wis alles</button>
              </div>
            </div>

            <div class="pt-scroll-list" id="pt-editor-list"></div>

            <div class="pt-row">
              <button class="pt-btn" id="pt-export-btn">Export JSON</button>
              <button class="pt-btn" id="pt-import-btn">Import JSON</button>
            </div>
          </div>

          <!-- TAB 3: RUN MANAGER -->
          <div class="pt-tab-pane" data-pane="runs">
            <div class="pt-section">
              <div class="pt-row">
                <span class="pt-label">Huidige TAS opslaan</span>
                <span id="pt-runs-count" class="pt-muted">0 opgeslagen</span>
              </div>
              <input type="text" id="pt-run-track" class="pt-input" placeholder="Track naam (bijv. Summer 1)" value="Track 1">
              <div class="pt-row">
                <input type="text" id="pt-run-name" class="pt-input" style="flex:1;" placeholder="Run naam (bijv. WR-poging)">
                <button class="pt-btn pt-btn-sm pt-btn-primary" id="pt-run-save-btn">Opslaan</button>
              </div>
            </div>

            <div class="pt-scroll-list" id="pt-runs-list"></div>
          </div>

          <!-- TAB 4: LOKALE SPLIT TIMER -->
          <div class="pt-tab-pane" data-pane="splits">
            <div class="pt-section">
              <div class="pt-row">
                <span class="pt-label">Track</span>
                <input type="text" id="pt-split-track" class="pt-input" style="width:150px;" value="Track 1">
              </div>
              <div class="pt-timer-big" id="pt-split-timer-val">00.000s</div>
              <div class="pt-row">
                <button class="pt-btn pt-btn-primary" id="pt-split-start-btn">▶ Start (B)</button>
                <button class="pt-btn" id="pt-split-arm-btn">Arm (W)</button>
                <button class="pt-btn" id="pt-split-reset-btn">Reset</button>
              </div>
              <label class="pt-row" style="cursor:pointer;">
                <span class="pt-muted">Auto-arm op R (start bij W / ↑)</span>
                <input type="checkbox" id="pt-autotimer-cb">
              </label>
            </div>

            <div class="pt-section">
              <div class="pt-row">
                <span class="pt-label">Splits</span>
                <span id="pt-split-pb-info" class="pt-muted">Geen PB</span>
              </div>
              <div class="pt-scroll-list" id="pt-splits-list" style="max-height:130px;"></div>
              <div class="pt-row">
                <button class="pt-btn pt-btn-success" id="pt-split-savepb-btn">Opslaan als PB</button>
                <button class="pt-btn pt-btn-danger" id="pt-split-clearpb-btn">PB wissen</button>
              </div>
            </div>
          </div>

          <!-- TAB 5: AI EVOLVE (GENETISCH ALGORITME) -->
          <div class="pt-tab-pane" data-pane="ai">
            <div class="pt-section">
              <div class="pt-row">
                <span class="pt-label">AI TAS Evolutie (GA)</span>
                <span id="pt-ai-status" class="pt-muted">Klaar</span>
              </div>
              <div class="pt-row">
                <button class="pt-btn pt-btn-primary" id="pt-ai-start-btn">▶ Start Evolutie</button>
                <button class="pt-btn pt-btn-sm" id="pt-ai-arena-btn" title="Toon/verberg parallelle arena">Arena</button>
                <button class="pt-btn pt-btn-danger pt-btn-sm" id="pt-ai-reset-btn">Reset</button>
              </div>
              <div class="pt-row">
                <label class="pt-muted">Bots/Gen
                  <input type="number" id="pt-ai-pop" class="pt-input" style="width:48px;" min="5" max="60" value="25">
                </label>
                <label class="pt-muted">Tegelijk
                  <select id="pt-ai-parallel" class="pt-select" style="width:52px;">
                    <option value="1">1x</option>
                    <option value="4">4x</option>
                    <option value="6" selected>6x</option>
                    <option value="9">9x</option>
                    <option value="12">12x</option>
                  </select>
                </label>
                <label class="pt-muted">Speed
                  <select id="pt-ai-speed" class="pt-select" style="width:54px;">
                    <option value="1">1.0x</option>
                    <option value="1.5">1.5x</option>
                    <option value="2" selected>2.0x</option>
                    <option value="3">3.0x</option>
                  </select>
                </label>
              </div>
              <div class="pt-row">
                <label class="pt-muted">Elites
                  <input type="number" id="pt-ai-elites" class="pt-input" style="width:42px;" min="1" max="15" value="4">
                </label>
                <label class="pt-muted">Mut%
                  <input type="number" id="pt-ai-mut" class="pt-input" style="width:44px;" min="1" max="50" value="12">
                </label>
                <label class="pt-muted">Sec
                  <input type="number" id="pt-ai-horizon" class="pt-input" style="width:46px;" min="3" max="28" step="0.5" value="6">
                </label>
                <label class="pt-muted" style="cursor:pointer;">
                  <input type="checkbox" id="pt-ai-autoext" checked> Auto+
                </label>
              </div>
            </div>

            <div class="pt-stats">
              <div id="pt-ai-gen">Gen: 0</div>
              <div id="pt-ai-bot">Bot: 0/25</div>
              <div id="pt-ai-bestcp">CP: 0</div>
            </div>

            <div class="pt-section" style="gap:4px;">
              <div class="pt-row">
                <span class="pt-muted">25-Bot Swarm (Groen = Beste, Blauw = Actief)</span>
                <span id="pt-ai-bestfit" class="pt-muted" style="color:#4ade80;">Best: 0</span>
              </div>
              <canvas id="pt-ai-swarm-canvas" width="290" height="110" style="width:100%;border-radius:6px;border:1px solid rgba(148,163,184,0.2);"></canvas>
              <canvas id="pt-ai-chart-canvas" width="290" height="58" style="width:100%;border-radius:6px;border:1px solid rgba(148,163,184,0.2);"></canvas>
            </div>

            <div class="pt-row">
              <button class="pt-btn pt-btn-success" id="pt-ai-load-btn">Laad Beste in Editor</button>
              <button class="pt-btn" id="pt-ai-save-btn">Opslaan in Runs</button>
            </div>
          </div>

          <!-- TAB 6: HUD & OPTIES -->
          <div class="pt-tab-pane" data-pane="hud">
            <div class="pt-section">
              <label class="pt-row" style="cursor:pointer;">
                <span class="pt-label">Input Display (WASD / Space)</span>
                <input type="checkbox" id="pt-cb-input-hud">
              </label>
              <label class="pt-row" style="cursor:pointer;">
                <span class="pt-label">Input Geschiedenis Feed</span>
                <input type="checkbox" id="pt-cb-history-hud">
              </label>
              <label class="pt-row" style="cursor:pointer;">
                <span class="pt-label">Mini Split Timer HUD</span>
                <input type="checkbox" id="pt-cb-split-hud">
              </label>
              <label class="pt-row" style="cursor:pointer;">
                <span class="pt-label">Tijdschaal / REC Status Badge</span>
                <input type="checkbox" id="pt-cb-time-badge">
              </label>
              <label class="pt-row" style="cursor:pointer;">
                <span class="pt-label">Sneltoetsen actief</span>
                <input type="checkbox" id="pt-cb-hotkeys">
              </label>
            </div>
            <div class="pt-section pt-muted" style="line-height:1.5;">
              <strong>Sneltoetsen:</strong><br>
              <code>F2</code> Menu | <code>P</code> Pauze | <code>.</code> +1f | <code>,</code> +5f<br>
              <code>[</code> / <code>]</code> Tijdschaal | <code>B</code> Split
            </div>
          </div>
        </div>

        <div class="pt-footer">
          Alleen voor lokale TAS & oefening — niet voor online leaderboards.
        </div>
      </div>

      <!-- EXTENDED HUD -->
      <div id="pt-hud-left">
        <div id="pt-input-hud">
          <div class="pt-hud-row"><div class="pt-key" id="pt-k-up">W</div></div>
          <div class="pt-hud-row">
            <div class="pt-key" id="pt-k-left">A</div>
            <div class="pt-key" id="pt-k-down">S</div>
            <div class="pt-key" id="pt-k-right">D</div>
          </div>
          <div class="pt-hud-row"><div class="pt-key wide" id="pt-k-brake">SPACE</div></div>
        </div>
        <div id="pt-history-hud"></div>
      </div>

      <div id="pt-split-hud">
        <div style="font-size:10px;color:#94a3b8;" id="pt-hud-split-track">Track 1</div>
        <div style="font-size:16px;font-weight:700;" id="pt-hud-split-time">00.000s</div>
        <div style="font-size:11px;" id="pt-hud-split-delta">--</div>
      </div>
    `;

    document.body.appendChild(root);

    // Referenties
    el.root = root;
    el.panel = root.querySelector('#pt-tas-panel');
    el.openBtn = root.querySelector('#pt-open-btn');
    el.statusBadge = root.querySelector('#pt-status-badge');
    el.fps = root.querySelector('#pt-fps');
    el.frame = root.querySelector('#pt-frame');
    el.vtime = root.querySelector('#pt-vtime');
    el.speedSlider = root.querySelector('#pt-speed-slider');
    el.speedVal = root.querySelector('#pt-speed-val');
    el.fpsSelect = root.querySelector('#pt-fps-select');
    el.pauseBtn = root.querySelector('#pt-pause-btn');
    el.recBtn = root.querySelector('#pt-rec-btn');
    el.playBtn = root.querySelector('#pt-play-btn');
    el.tasCount = root.querySelector('#pt-tas-count');
    el.editorList = root.querySelector('#pt-editor-list');
    el.editorSummary = root.querySelector('#pt-editor-summary');
    el.runsList = root.querySelector('#pt-runs-list');
    el.runsCount = root.querySelector('#pt-runs-count');
    el.splitTrackInput = root.querySelector('#pt-split-track');
    el.splitTimerVal = root.querySelector('#pt-split-timer-val');
    el.splitStartBtn = root.querySelector('#pt-split-start-btn');
    el.splitPbInfo = root.querySelector('#pt-split-pb-info');
    el.splitsList = root.querySelector('#pt-splits-list');
    el.inputHud = root.querySelector('#pt-input-hud');
    el.historyHud = root.querySelector('#pt-history-hud');
    el.splitHud = root.querySelector('#pt-split-hud');
    el.hudSplitTrack = root.querySelector('#pt-hud-split-track');
    el.hudSplitTime = root.querySelector('#pt-hud-split-time');
    el.hudSplitDelta = root.querySelector('#pt-hud-split-delta');
    el.hudKeys = {
      up: root.querySelector('#pt-k-up'),
      down: root.querySelector('#pt-k-down'),
      left: root.querySelector('#pt-k-left'),
      right: root.querySelector('#pt-k-right'),
      brake: root.querySelector('#pt-k-brake'),
    };
    el.aiStatus = root.querySelector('#pt-ai-status');
    el.aiStartBtn = root.querySelector('#pt-ai-start-btn');
    el.aiGen = root.querySelector('#pt-ai-gen');
    el.aiBot = root.querySelector('#pt-ai-bot');
    el.aiBestCp = root.querySelector('#pt-ai-bestcp');
    el.aiBestFit = root.querySelector('#pt-ai-bestfit');
    el.aiSwarmCanvas = root.querySelector('#pt-ai-swarm-canvas');
    el.aiChartCanvas = root.querySelector('#pt-ai-chart-canvas');

    // Init checkboxes
    root.querySelector('#pt-autorestart-cb').checked = core.settings.autoRestartOnPlayback;
    root.querySelector('#pt-autotimer-cb').checked = core.settings.autoTimerOnR;
    root.querySelector('#pt-cb-input-hud').checked = core.settings.showInputHud;
    root.querySelector('#pt-cb-history-hud').checked = core.settings.showHistoryHud;
    root.querySelector('#pt-cb-split-hud').checked = core.settings.showSplitHud;
    root.querySelector('#pt-cb-time-badge').checked = core.settings.showTimeBadge;
    root.querySelector('#pt-cb-hotkeys').checked = core.settings.hotkeysEnabled;

    // Tabs & Menu visibility
    root.querySelectorAll('.pt-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    root.querySelector('#pt-close-btn').addEventListener('click', toggleMenu);
    el.openBtn.addEventListener('click', toggleMenu);
    window.addEventListener('pt-tas-toggle-menu', toggleMenu);

    // Control listeners
    el.speedSlider.addEventListener('input', (e) => clock.setTimeScale(parseFloat(e.target.value)));
    root.querySelectorAll('.pt-preset').forEach((btn) => {
      btn.addEventListener('click', () => clock.setTimeScale(parseFloat(btn.dataset.speed)));
    });
    el.fpsSelect.addEventListener('change', (e) => clock.setFixedFps(parseInt(e.target.value, 10)));
    el.pauseBtn.addEventListener('click', () => { clock.togglePause(); el.pauseBtn.blur(); });
    root.querySelector('#pt-step1-btn').addEventListener('click', (e) => { clock.stepFrames(1); e.target.blur(); });
    root.querySelector('#pt-step5-btn').addEventListener('click', (e) => { clock.stepFrames(5); e.target.blur(); });
    el.recBtn.addEventListener('click', () => {
      if (core.state.recording) core.stopRecording();
      else core.startRecording();
      el.recBtn.blur();
    });
    el.playBtn.addEventListener('click', () => {
      if (core.state.playing) core.stopPlayback();
      else core.startPlayback();
      el.playBtn.blur();
    });
    root.querySelector('#pt-autorestart-cb').addEventListener('change', (e) => {
      core.updateSettings({ autoRestartOnPlayback: e.target.checked });
    });

    // Editor listeners
    root.querySelector('#pt-add-ev-btn').addEventListener('click', () => {
      core.addEvent({
        frame: root.querySelector('#pt-add-frame').value,
        code: root.querySelector('#pt-add-code').value,
        type: root.querySelector('#pt-add-type').value,
      });
    });
    root.querySelector('#pt-shift-m5').addEventListener('click', () => core.shiftAllFrames(-5));
    root.querySelector('#pt-shift-m1').addEventListener('click', () => core.shiftAllFrames(-1));
    root.querySelector('#pt-shift-p1').addEventListener('click', () => core.shiftAllFrames(1));
    root.querySelector('#pt-shift-p5').addEventListener('click', () => core.shiftAllFrames(5));
    root.querySelector('#pt-clear-ev-btn').addEventListener('click', () => {
      if (core.state.tasEvents.length && confirm('Alle TAS-events wissen?')) core.clearEvents();
    });

    el.editorList.addEventListener('change', (e) => {
      const row = e.target.closest('.pt-event-row');
      if (!row) return;
      const id = Number(row.dataset.id);
      if (e.target.classList.contains('pt-ev-frame')) {
        core.updateEvent(id, { frame: Number(e.target.value) });
      } else if (e.target.classList.contains('pt-ev-code')) {
        core.updateEvent(id, { code: e.target.value });
      } else if (e.target.classList.contains('pt-ev-type')) {
        core.updateEvent(id, { type: e.target.value });
      }
    });
    el.editorList.addEventListener('click', (e) => {
      if (e.target.classList.contains('pt-ev-del')) {
        const row = e.target.closest('.pt-event-row');
        if (row) core.deleteEvent(Number(row.dataset.id));
      }
    });

    root.querySelector('#pt-export-btn').addEventListener('click', () => {
      const json = JSON.stringify(core.exportEvents(), null, 2);
      navigator.clipboard?.writeText(json).then(
        () => alert(`TAS JSON gekopieerd naar klembord (${core.state.tasEvents.length} events).`),
        () => prompt('Kopieer je TAS JSON:', json)
      );
    });
    root.querySelector('#pt-import-btn').addEventListener('click', () => {
      const raw = prompt('Plak hier je TAS JSON array:');
      if (!raw) return;
      try {
        core.importEvents(JSON.parse(raw));
      } catch (err) {
        alert('Ongeldige JSON: ' + err.message);
      }
    });

    // Run Manager listeners
    root.querySelector('#pt-run-save-btn').addEventListener('click', () => {
      const track = root.querySelector('#pt-run-track').value;
      const name = root.querySelector('#pt-run-name').value;
      core.saveRun(name, track);
      root.querySelector('#pt-run-name').value = '';
    });
    el.runsList.addEventListener('click', (e) => {
      const card = e.target.closest('.pt-run-card');
      if (!card) return;
      const id = card.dataset.runId;
      if (e.target.classList.contains('pt-run-load')) {
        core.loadRun(id);
        switchTab('editor');
      } else if (e.target.classList.contains('pt-run-dup')) {
        core.duplicateRun(id);
      } else if (e.target.classList.contains('pt-run-del')) {
        if (confirm('Deze opgeslagen run verwijderen?')) core.deleteRun(id);
      }
    });

    // Split Timer listeners
    el.splitTrackInput.addEventListener('change', (e) => core.setCurrentTrack(e.target.value));
    el.splitStartBtn.addEventListener('click', () => { core.recordSplit(); el.splitStartBtn.blur(); });
    root.querySelector('#pt-split-arm-btn').addEventListener('click', (e) => { core.armTimer(); e.target.blur(); });
    root.querySelector('#pt-split-reset-btn').addEventListener('click', (e) => { core.resetTimer(); e.target.blur(); });
    root.querySelector('#pt-autotimer-cb').addEventListener('change', (e) => {
      core.updateSettings({ autoTimerOnR: e.target.checked });
    });
    root.querySelector('#pt-split-savepb-btn').addEventListener('click', () => {
      if (!core.saveCurrentSplitsAsPb()) alert('Neem eerst minstens 1 split op.');
    });
    root.querySelector('#pt-split-clearpb-btn').addEventListener('click', () => {
      if (confirm(`PB voor "${core.state.currentTrack}" wissen?`)) core.clearTrackPb();
    });

    // HUD toggles
    root.querySelector('#pt-cb-input-hud').addEventListener('change', (e) => core.updateSettings({ showInputHud: e.target.checked }));

    // AI Evolver listeners
    if (evolver) {
      const renderAiUi = () => {
        const st = evolver.state;
        el.aiStatus.textContent = st.statusText;
        el.aiStartBtn.textContent = st.running ? '⏹ Stop Evolutie' : '▶ Start Evolutie';
        el.aiStartBtn.classList.toggle('pt-btn-danger', st.running);
        el.aiStartBtn.classList.toggle('pt-btn-primary', !st.running);
        el.aiGen.textContent = `Gen: ${st.generation}`;
        el.aiBot.textContent = `Klaar: ${st.completedBots}/${evolver.config.populationSize}`;
        if (st.bestEver) {
          el.aiBestCp.textContent = st.bestEver.finished
            ? `${(st.bestEver.finishMs / 1000).toFixed(2)}s`
            : `CP: ${st.bestEver.maxCp}`;
          el.aiBestFit.textContent = `Best: ${st.bestEver.fitness} (${st.bestEver.usefulDist}m)`;
        } else {
          el.aiBestCp.textContent = 'CP: 0';
          el.aiBestFit.textContent = 'Best: 0';
        }
        root.querySelector('#pt-ai-horizon').value = evolver.config.horizonSec;
        evolver.renderSwarmCanvas(el.aiSwarmCanvas);
        evolver.renderFitnessChart(el.aiChartCanvas);
      };

      el.aiStartBtn.addEventListener('click', () => {
        if (evolver.state.running) {
          evolver.stopEvolution();
        } else {
          evolver.startEvolution({
            populationSize: Math.max(5, Math.min(60, parseInt(root.querySelector('#pt-ai-pop').value, 10) || 25)),
            parallelLanes: Math.max(1, Math.min(12, parseInt(root.querySelector('#pt-ai-parallel').value, 10) || 6)),
            eliteCount: Math.max(1, Math.min(15, parseInt(root.querySelector('#pt-ai-elites').value, 10) || 4)),
            evalTimeScale: parseFloat(root.querySelector('#pt-ai-speed').value) || 2.0,
            mutationRate: Math.max(0.01, Math.min(0.5, (parseFloat(root.querySelector('#pt-ai-mut').value) || 12) / 100)),
            horizonSec: Math.max(3, Math.min(28, parseFloat(root.querySelector('#pt-ai-horizon').value) || 6)),
            autoExtendHorizon: root.querySelector('#pt-ai-autoext').checked,
          });
        }
        el.aiStartBtn.blur();
      });

      root.querySelector('#pt-ai-arena-btn').addEventListener('click', () => {
        evolver.toggleArenaVisibility();
      });

      root.querySelector('#pt-ai-reset-btn').addEventListener('click', () => {
        evolver.resetEvolution();
      });

      root.querySelector('#pt-ai-load-btn').addEventListener('click', () => {
        if (evolver.loadBestIntoEditor()) switchTab('editor');
        else alert('Er is nog geen beste run gevonden.');
      });

      root.querySelector('#pt-ai-save-btn').addEventListener('click', () => {
        if (evolver.saveBestToRuns()) switchTab('runs');
        else alert('Er is nog geen beste run gevonden.');
      });

      evolver.onChange(renderAiUi);
      orig.setInterval(() => {
        if (evolver.state.running && activeTab === 'ai') {
          evolver.renderSwarmCanvas(el.aiSwarmCanvas);
        }
      }, 150);
      renderAiUi();
    }
    root.querySelector('#pt-cb-history-hud').addEventListener('change', (e) => core.updateSettings({ showHistoryHud: e.target.checked }));
    root.querySelector('#pt-cb-split-hud').addEventListener('change', (e) => core.updateSettings({ showSplitHud: e.target.checked }));
    root.querySelector('#pt-cb-time-badge').addEventListener('change', (e) => core.updateSettings({ showTimeBadge: e.target.checked }));
    root.querySelector('#pt-cb-hotkeys').addEventListener('change', (e) => core.updateSettings({ hotkeysEnabled: e.target.checked }));

    // Versleepbaar paneel
    const dragHandle = root.querySelector('#pt-drag-handle');
    let dragging = false;
    let dx = 0;
    let dy = 0;
    dragHandle.addEventListener('mousedown', (e) => {
      if (e.target.id === 'pt-close-btn') return;
      dragging = true;
      const rect = el.panel.getBoundingClientRect();
      dx = e.clientX - rect.left;
      dy = e.clientY - rect.top;
      el.panel.style.right = 'auto';
      el.panel.style.left = rect.left + 'px';
      el.panel.style.top = rect.top + 'px';
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      el.panel.style.left = Math.max(0, e.clientX - dx) + 'px';
      el.panel.style.top = Math.max(0, e.clientY - dy) + 'px';
    });
    window.addEventListener('mouseup', () => { dragging = false; });

    // Subscriptions
    clock.onStateChange(renderControlState);
    core.onChange((topic) => {
      if (topic === 'tas' || topic === 'all') {
        renderControlState();
        renderEditorList();
      }
      if (topic === 'runs' || topic === 'all') renderRunsList();
      if (topic === 'splits' || topic === 'all') renderSplits();
      if (topic === 'input' || topic === 'all') renderInputHud();
      if (topic === 'settings' || topic === 'all') renderHudVisibility();
    });

    // Live UI ticker (onafhankelijk van game pause via orig.setInterval)
    orig.setInterval(() => {
      el.fps.textContent = `FPS: ${clock.state.fps}`;
      el.frame.textContent = `F: ${clock.state.frameCount}`;
      el.vtime.textContent = `${(clock.state.virtualElapsedMs / 1000).toFixed(1)}s`;
      renderStatusBadge();

      // Timer display
      const t = core.state.timer;
      const formatted = formatMs(t.elapsedMs);
      el.splitTimerVal.textContent = t.armed ? 'ARMED (W)' : formatted;
      el.hudSplitTrack.textContent = core.state.currentTrack;
      el.hudSplitTime.textContent = t.armed ? 'ARMED' : formatted;

      const lastSplit = t.splits[t.splits.length - 1];
      if (lastSplit && lastSplit.deltaMs !== null) {
        el.hudSplitDelta.textContent = `S${lastSplit.index}: ${formatDelta(lastSplit.deltaMs)}`;
        el.hudSplitDelta.className = lastSplit.deltaMs <= 0 ? 'pt-delta-ahead' : 'pt-delta-behind';
      } else {
        el.hudSplitDelta.textContent = t.splits.length ? `Split #${t.splits.length}` : '--';
        el.hudSplitDelta.className = '';
      }

      if (core.settings.showHistoryHud && core.state.pressedKeys.size > 0) {
        renderInputHud();
      }
    }, 60);

    // Eerste render
    renderControlState();
    renderEditorList();
    renderRunsList();
    renderSplits();
    renderInputHud();
    renderHudVisibility();
    ns.uiInitialized = true;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectUI);
  } else {
    injectUI();
  }
})();
