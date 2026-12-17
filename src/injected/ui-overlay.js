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

  const botHudHistory = [];
  let lastBotComboKey = '';
  let lastHistoryHtml = '';

  function formatBotCombo(up, left, down, right) {
    const parts = [];
    if (up) parts.push('W');
    if (down) parts.push('S');
    if (left) parts.push('A');
    if (right) parts.push('D');
    return parts.length ? parts.join('+') : 'IDLE';
  }

  function resolveHudInputState() {
    const pressed = core.state.pressedKeys;
    const has = (codes) => codes.some((c) => pressed.has(c));

    // 1. Handmatige invoer van de speler heeft altijd voorrang als je zelf toetsen indrukt
    if (pressed.size > 0) {
      return {
        up: has(['KeyW', 'ArrowUp']),
        down: has(['KeyS', 'ArrowDown']),
        left: has(['KeyA', 'ArrowLeft']),
        right: has(['KeyD', 'ArrowRight']),
        brake: has(['Space']),
        isBot: false,
        label: 'YOU',
      };
    }

    // 2. Live 1000Hz besturing van de echte auto (bij ▶ Rijd Beste, ▶ #1, ▶ Speel af)
    const tel = clock.getTelemetry();
    const cs = tel?.carState;
    if (cs && cs.hasStarted && cs.frames > 5 && cs.controls) {
      const c = cs.controls;
      const anyCtrl = Boolean(c.up || c.down || c.left || c.right);
      const moving = Math.abs(cs.speedKmh || 0) > 1.5;
      if (anyCtrl || (moving && !cs.finishFrames)) {
        return {
          up: Boolean(c.up),
          down: Boolean(c.down),
          left: Boolean(c.left),
          right: Boolean(c.right),
          brake: false,
          isBot: true,
          label: `BOT LIVE • ${(cs.frames / 1000).toFixed(1)}s`,
        };
      }
    }

    // 3. Live WASD van de ★ BEST AI-bot uit de 3D Swarm tijdens/na training
    const botState = ns.evolver?.getActiveBotInputState?.();
    if (botState) {
      return {
        up: Boolean(botState.up),
        down: Boolean(botState.down),
        left: Boolean(botState.left),
        right: Boolean(botState.right),
        brake: Boolean(botState.brake),
        isBot: true,
        label: botState.label || 'AI BEST',
      };
    }

    return {
      up: false,
      down: false,
      left: false,
      right: false,
      brake: false,
      isBot: false,
      label: 'YOU',
    };
  }

  function renderInputHud() {
    if (!el.hudKeys) return;
    const inp = resolveHudInputState();

    el.hudKeys.up.classList.toggle('active', inp.up);
    el.hudKeys.down.classList.toggle('active', inp.down);
    el.hudKeys.left.classList.toggle('active', inp.left);
    el.hudKeys.right.classList.toggle('active', inp.right);
    el.hudKeys.brake.classList.toggle('active', inp.brake);

    if (el.inputHud) {
      el.inputHud.classList.toggle('bot-active', inp.isBot);
    }
    if (el.hudInputSrc && el.hudInputSrc.textContent !== inp.label) {
      el.hudInputSrc.textContent = inp.label;
    }

    if (inp.isBot) {
      const now = orig.perfNow();
      const combo = formatBotCombo(inp.up, inp.left, inp.down, inp.right);
      if (combo !== lastBotComboKey) {
        if (botHudHistory.length > 0) {
          botHudHistory[0].active = false;
          botHudHistory[0].durationMs = Math.max(1, Math.round(now - botHudHistory[0].startMs));
        }
        botHudHistory.unshift({ label: combo, startMs: now, durationMs: 0, active: true });
        if (botHudHistory.length > 7) botHudHistory.length = 7;
        lastBotComboKey = combo;
      } else if (botHudHistory.length > 0) {
        botHudHistory[0].durationMs = Math.max(0, Math.round(now - botHudHistory[0].startMs));
      }
    } else if (lastBotComboKey) {
      if (botHudHistory.length > 0) botHudHistory[0].active = false;
      lastBotComboKey = '';
    }

    if (el.historyHud && core.settings.showHistoryHud) {
      let html;
      if (inp.isBot) {
        html =
          '<div style="font-size:10px;color:#4ade80;margin-bottom:2px;">BOT INPUTS</div>' +
          (botHudHistory.length === 0
            ? '<div style="color:#64748b;">-</div>'
            : botHudHistory
                .map(
                  (h) =>
                    `<div class="pt-hist-item ${h.active ? 'bot-active' : ''}"><span>${h.label}</span><span>${h.durationMs}ms</span></div>`
                )
                .join(''));
      } else {
        const items = core.state.inputHistory.slice(0, 7);
        html =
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
      if (html !== lastHistoryHtml) {
        el.historyHud.innerHTML = html;
        lastHistoryHtml = html;
      }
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
          <span>PolyTrack Utility <span class="pt-badge">TAS v2.2</span></span>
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
          <!-- TAB 1: CONTROL (2-KOLOMS) -->
          <div class="pt-tab-pane active" data-pane="control">
            <div class="pt-stats">
              <div id="pt-fps">FPS: --</div>
              <div id="pt-frame">F: 0</div>
              <div id="pt-vtime">0.0s</div>
            </div>

            <div class="pt-grid-2">
              <div class="pt-col">
                <div class="pt-section" style="flex:1;">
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
              </div>

              <div class="pt-col">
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
                    <span class="pt-label">TAS Opname &amp; Playback</span>
                    <span id="pt-tas-count" class="pt-muted">Inputs: 0</span>
                  </div>
                  <div class="pt-row">
                    <button class="pt-btn" id="pt-rec-btn">⏺ Opnemen</button>
                    <button class="pt-btn" id="pt-play-btn">▶ Speel TAS af</button>
                  </div>
                  <label class="pt-row" style="cursor:pointer;">
                    <span class="pt-muted">Auto-restart vanaf start (T) bij playback</span>
                    <input type="checkbox" id="pt-autorestart-cb">
                  </label>
                </div>
              </div>
            </div>
          </div>

          <!-- TAB 2: TAS TIMELINE EDITOR (2-KOLOMS) -->
          <div class="pt-tab-pane" data-pane="editor">
            <div class="pt-grid-2">
              <div class="pt-col">
                <div class="pt-section">
                  <div class="pt-row">
                    <span class="pt-label">Event toevoegen</span>
                    <span id="pt-editor-summary" class="pt-muted">0 events</span>
                  </div>
                  <div class="pt-row">
                    <input type="number" id="pt-add-frame" class="pt-input" style="width:62px;" min="0" value="0" placeholder="Frame">
                    <select id="pt-add-code" class="pt-select" style="flex:1;">${buildKeyOptions('KeyW')}</select>
                    <select id="pt-add-type" class="pt-select" style="width:68px;">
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

                <div class="pt-section" style="gap:5px;">
                  <div class="pt-row">
                    <span class="pt-label">✨ Input Smoother (1000Hz)</span>
                    <span id="pt-smooth-info" class="pt-muted pt-line-fixed" style="font-size:10px;max-width:145px;text-align:right;">0ms verlies garantie</span>
                  </div>
                  <div class="pt-param-grid">
                    <label class="pt-param-cell" title="Verwijdert/samenvoegt inputs korter dan dit aantal ms">Hold
                      <input type="number" id="pt-smooth-hold" class="pt-input" min="5" max="500" step="5" value="35">
                    </label>
                    <label class="pt-param-cell" title="Dicht korte loslaat-gaatjes korter dan dit aantal ms">Gap
                      <input type="number" id="pt-smooth-gap" class="pt-input" min="0" max="500" step="5" value="30">
                    </label>
                    <label class="pt-param-cell" title="Maximaal toegestaan tijdverlies in ms (0 = even snel of sneller)">Verl.
                      <input type="number" id="pt-smooth-loss" class="pt-input" min="0" max="2000" step="5" value="0">
                    </label>
                  </div>
                  <div id="pt-smooth-bar-wrap" style="display:none;width:100%;height:5px;background:rgba(15,23,42,0.9);border-radius:999px;overflow:hidden;">
                    <div id="pt-smooth-bar" style="width:0%;height:100%;background:linear-gradient(90deg,#3b82f6,#4ade80);transition:width 0.15s;"></div>
                  </div>
                  <div class="pt-row">
                    <button class="pt-btn pt-btn-primary" id="pt-smooth-btn">✨ Smooth (1000Hz)</button>
                    <button class="pt-btn pt-btn-sm" id="pt-smooth-undo-btn" disabled>↩ Undo</button>
                  </div>
                </div>

                <div class="pt-row">
                  <button class="pt-btn pt-btn-success" id="pt-editor-play-btn" title="Speel deze TAS direct af op exacte 1000Hz fysica">▶ Speel af</button>
                  <button class="pt-btn pt-btn-primary" id="pt-import-btn">Import</button>
                  <button class="pt-btn pt-btn-sm" id="pt-export-btn">Export</button>
                </div>
              </div>

              <div class="pt-col">
                <div class="pt-section" style="flex:1;">
                  <span class="pt-label">Timeline Events</span>
                  <div class="pt-scroll-list" id="pt-editor-list" style="max-height:265px;"></div>
                </div>
              </div>
            </div>
          </div>

          <!-- TAB 3: RUN MANAGER (2-KOLOMS) -->
          <div class="pt-tab-pane" data-pane="runs">
            <div class="pt-grid-2">
              <div class="pt-col">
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
              </div>
              <div class="pt-col">
                <div class="pt-section" style="flex:1;">
                  <span class="pt-label">Opgeslagen Runs</span>
                  <div class="pt-scroll-list" id="pt-runs-list" style="max-height:240px;"></div>
                </div>
              </div>
            </div>
          </div>

          <!-- TAB 4: LOKALE SPLIT TIMER (2-KOLOMS) -->
          <div class="pt-tab-pane" data-pane="splits">
            <div class="pt-grid-2">
              <div class="pt-col">
                <div class="pt-section">
                  <div class="pt-row">
                    <span class="pt-label">Track</span>
                    <input type="text" id="pt-split-track" class="pt-input" style="width:160px;" value="Track 1">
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
              </div>

              <div class="pt-col">
                <div class="pt-section" style="flex:1;">
                  <div class="pt-row">
                    <span class="pt-label">Splits</span>
                    <span id="pt-split-pb-info" class="pt-muted">Geen PB</span>
                  </div>
                  <div class="pt-scroll-list" id="pt-splits-list" style="max-height:150px;"></div>
                  <div class="pt-row">
                    <button class="pt-btn pt-btn-success" id="pt-split-savepb-btn">Opslaan als PB</button>
                    <button class="pt-btn pt-btn-danger" id="pt-split-clearpb-btn">PB wissen</button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- TAB 5: AI EVOLVE — OPTIE A: 2-KOLOMS COMMAND CENTER (ZERO-SCROLL) -->
          <div class="pt-tab-pane" data-pane="ai">
            <div class="pt-grid-2">
              <!-- LINKER KOLOM: ENGINE CONTROLS, PARAMETERS, SEED & HEATMAP -->
              <div class="pt-col">
                <div class="pt-section">
                  <div class="pt-row">
                    <span class="pt-label">AI 1-Map Engine (WASM)</span>
                    <span id="pt-ai-sim-badge" class="pt-pill pt-pill-amber">Wacht op track</span>
                  </div>
                  <div id="pt-ai-status" class="pt-muted pt-line-fixed" style="font-size:10px;">Open een track in PolyTrack</div>
                  <div id="pt-ai-learn-note" class="pt-line-fixed-2" style="font-size:10px;color:#38bdf8;">18-Sensor Neuraal Netwerk + 1000Hz WR-tuner</div>

                  <div class="pt-row">
                    <button class="pt-btn pt-btn-primary" id="pt-ai-start-btn">▶ Start Evolutie</button>
                    <button class="pt-btn pt-btn-sm pt-btn-warn" id="pt-ai-escape-btn" title="Forceer een diepe Crash-Backtrack + Rem/Drift-golf (1.5s–6.5s vóór de muur) en verhoog de horizon">🔓 Escape</button>
                    <button class="pt-btn pt-btn-sm" id="pt-ai-swarm3d-btn" title="Toon/verberg alle AI-auto's live op 1 3D-map">3D: Aan</button>
                    <button class="pt-btn pt-btn-danger pt-btn-sm" id="pt-ai-reset-btn" title="Reset evolutie">↻</button>
                  </div>

                  <div class="pt-row" style="align-items:center;">
                    <span class="pt-muted" style="font-size:10.5px;white-space:nowrap;">Modus</span>
                    <select id="pt-ai-mode" class="pt-select" style="flex:1;padding:3px 6px;font-size:11px;" title="Kies tussen Hybride (eerst Precisie voor de grote lijnen, daarna Neuraal Netwerk), puur Neuraal Netwerk, of puur 1000Hz Precisie">
                      <option value="hybrid" selected>🔀 Hybride (Precisie → NN)</option>
                      <option value="nn">🧠 Neuraal Netwerk (Closed-Loop)</option>
                      <option value="precision">⚡ 1000Hz Precisie (Verbeterd)</option>
                    </select>
                  </div>

                  <div id="pt-ai-nn-row" class="pt-row" style="align-items:center;gap:4px;">
                    <select id="pt-ai-pretrain-src" class="pt-select" style="flex:1;min-width:90px;padding:3px 5px;font-size:10.5px;" title="Kies welke trainingsdata wordt toegevoegd aan de persistente NN Replay Buffer">
                      <option value="all" selected>Alle bronnen</option>
                      <option value="leaderboard">🏆 Leaderboard Top 5</option>
                      <option value="human">🏁 Mijn ronde(s)</option>
                      <option value="editor">📝 Editor / WR</option>
                      <option value="dataset">📚 Alleen dataset</option>
                    </select>
                    <button class="pt-btn pt-btn-sm pt-btn-primary" id="pt-ai-nn-pretrain-btn" title="Voeg nieuwe data toe aan de Replay Buffer en train het Neurale Netwerk door">🎓 Pre-train</button>
                    <button class="pt-btn pt-btn-sm" id="pt-ai-nn-polish-btn" title="Zet de beste NN-ronde over naar de ⚡ 1000Hz WR-tuner">⚡ 1000Hz</button>
                    <button class="pt-btn pt-btn-sm pt-btn-danger" id="pt-ai-nn-clear-ds-btn" title="Wis opgeslagen NN trainings-dataset voor deze map">×</button>
                  </div>
                  <div id="pt-ai-nn-info" class="pt-muted pt-line-fixed" style="font-size:9.5px;color:#a78bfa;">🧠 MLP 18→24→16→3 (907 gewichten) • 📚 0 frames</div>

                  <div class="pt-param-grid">
                    <label class="pt-param-cell">Bots
                      <input type="number" id="pt-ai-pop" class="pt-input" min="10" max="200" value="30">
                    </label>
                    <label class="pt-param-cell" title="Headless WASM CPU-workers">CPU
                      <select id="pt-ai-workers" class="pt-select">
                        <option value="1">1</option>
                        <option value="2">2</option>
                        <option value="4" selected>4</option>
                        <option value="6">6</option>
                        <option value="8">8</option>
                        <option value="12">12</option>
                        <option value="16">16</option>
                      </select>
                    </label>
                    <label class="pt-param-cell">Elites
                      <input type="number" id="pt-ai-elites" class="pt-input" min="1" max="15" value="4">
                    </label>
                    <label class="pt-param-cell">Mut%
                      <input type="number" id="pt-ai-mut" class="pt-input" min="1" max="50" value="14">
                    </label>
                    <label class="pt-param-cell">Sec
                      <input type="number" id="pt-ai-horizon" class="pt-input" min="3" max="120" step="0.5" value="8">
                    </label>
                    <label class="pt-param-cell" style="cursor:pointer;">Auto+
                      <input type="checkbox" id="pt-ai-autoext" checked>
                    </label>
                  </div>

                  <div class="pt-toggle-grid">
                    <label class="pt-toggle-item" title="Voegt automatisch elke nieuwe Champion en eigen ronde toe aan de NN Replay Buffer">
                      <span style="color:#38bdf8;">♻️ Auto-leer</span>
                      <input type="checkbox" id="pt-ai-autolearn" checked>
                    </label>
                    <label class="pt-toggle-item" title="Pauzeert 3D WebGL-renderer (GPU ~0%) voor zuinig door-trainen">
                      <span style="color:#c084fc;">🌙 Eco-Modus</span>
                      <input type="checkbox" id="pt-ai-eco-mode">
                    </label>
                    <label class="pt-toggle-item" title="Automatische respawn van live auto bij crash">
                      <span style="color:#cbd5e1;">Auto-Respawn</span>
                      <input type="checkbox" id="pt-ai-autorespawn">
                    </label>
                    <label class="pt-toggle-item" title="Blokkeert alleen POST-uploads naar het online leaderboard">
                      <span style="color:#4ade80;">🛡️ Upload-Block</span>
                      <input type="checkbox" id="pt-ai-block-upload" checked>
                    </label>
                  </div>
                </div>

                <div class="pt-section" style="gap:4px;">
                  <div class="pt-row">
                    <span class="pt-label" style="white-space:nowrap;">Basisronde &amp; Heatmap</span>
                    <span id="pt-ai-seed-badge" class="pt-muted pt-line-fixed" style="max-width:145px;text-align:right;font-size:10px;">Geen (random)</span>
                  </div>
                  <div class="pt-row">
                    <button class="pt-btn pt-btn-sm pt-btn-primary" id="pt-ai-seed-human-btn" title="Train verder op je eigen gereden ronde">🏁 Mijn</button>
                    <button class="pt-btn pt-btn-sm" id="pt-ai-seed-paste-btn" title="Plak een Pastebin / WR JSON of replay string als AI-basis">📋 Plak WR</button>
                    <button class="pt-btn pt-btn-sm" id="pt-ai-seed-editor-btn" title="Gebruik de geladen TAS-run uit de Editor">Editor</button>
                    <button class="pt-btn pt-btn-sm pt-btn-danger" id="pt-ai-seed-clear-btn" title="Basis wissen">×</button>
                  </div>
                  <div class="pt-row" style="align-items:center;">
                    <label class="pt-muted" style="cursor:pointer;display:flex;align-items:center;gap:4px;font-size:10px;">
                      <input type="checkbox" id="pt-ai-use-lb">
                      <span>Leaderboard</span>
                    </label>
                    <div style="display:flex;gap:4px;">
                      <button class="pt-btn pt-btn-sm" id="pt-ai-seed-lb-btn" title="Haal de openbare Top 5 wereld-runs op">🏆 Top 5</button>
                      <button class="pt-btn pt-btn-sm" id="pt-ai-watch-wr-btn" title="Speel de #1 openbare WR-run af op 1000Hz">▶ #1</button>
                      <button class="pt-btn pt-btn-sm" id="pt-ai-hm-load-btn" title="Vergelijk AI-Champion met #1 Ghost op 1000Hz">🔥 HM</button>
                      <button class="pt-btn pt-btn-sm" id="pt-ai-hm-toggle-btn" title="Toon/verberg 2D + 3D heatmap">Aan</button>
                    </div>
                  </div>
                  <div id="pt-ai-lb-info" class="pt-muted pt-line-fixed" style="font-size:9.5px;">Openbaar leaderboard: klik een map aan in PolyTrack</div>
                  <div id="pt-ai-hm-info" class="pt-muted pt-line-fixed" style="font-size:9.5px;">Heatmap: klik 🔥 HM om tijdverlies-bochten te zien</div>
                </div>
              </div>

              <!-- RECHTER KOLOM: TELEMETRIE, DOEL, WR, 1-MAP SWARM & FITNESS GRAFIEK -->
              <div class="pt-col">
                <div class="pt-stats">
                  <div id="pt-ai-gen">Gen: 0</div>
                  <div id="pt-ai-bot">0/30</div>
                  <div id="pt-ai-bestcp">CP: 0</div>
                </div>

                <div class="pt-section" style="gap:4px;">
                  <div class="pt-row" style="align-items:center;">
                    <span class="pt-muted" style="display:flex;align-items:center;gap:4px;">
                      🎯 Doel:
                      <input type="number" id="pt-ai-target-sec" class="pt-input" style="width:60px;padding:2px 4px;font-family:ui-monospace,monospace;font-size:10.5px;" min="1" max="300" step="0.001" value="21.999" title="Doeltijd in seconden (standaard 21.999s voor Summer 1)">s
                    </span>
                    <span id="pt-ai-target-pct" style="font-family:ui-monospace,monospace;font-size:12px;font-weight:700;color:#60a5fa;">0.0%</span>
                  </div>
                  <div style="width:100%;height:7px;background:rgba(15,23,42,0.9);border:1px solid rgba(148,163,184,0.22);border-radius:999px;overflow:hidden;">
                    <div id="pt-ai-target-bar" style="width:0%;height:100%;background:linear-gradient(90deg,#3b82f6,#22c55e);transition:width 0.2s ease;"></div>
                  </div>
                  <div id="pt-ai-target-detail" class="pt-muted pt-line-fixed" style="font-size:9.5px;font-family:ui-monospace,monospace;">Nog geen finish — wacht op eerste ronde</div>
                </div>

                <div class="pt-section" style="gap:5px;flex:1;">
                  <div class="pt-row">
                    <span class="pt-muted pt-line-fixed" style="flex:1;">1-Map Swarm (Groen=Best, Rood=Crash)</span>
                    <span id="pt-ai-bestfit" class="pt-muted pt-line-fixed" style="color:#4ade80;max-width:120px;text-align:right;">Best: 0</span>
                  </div>
                  <div class="pt-fit-times">
                    <div><span>AI Tijd</span><strong id="pt-ai-fit-time" style="color:#60a5fa;">--</strong></div>
                    <div><span>WR (#1)</span><strong id="pt-ai-fit-wr" style="color:#facc15;">--</strong></div>
                    <div><span>vs WR</span><strong id="pt-ai-fit-delta" style="color:#94a3b8;">--</strong></div>
                  </div>
                  <canvas id="pt-ai-swarm-canvas" width="290" height="128" style="width:100%;height:128px;display:block;border-radius:6px;border:1px solid rgba(148,163,184,0.2);"></canvas>
                  <canvas id="pt-ai-chart-canvas" width="290" height="64" style="width:100%;height:64px;display:block;border-radius:6px;border:1px solid rgba(148,163,184,0.2);"></canvas>
                  <div id="pt-ai-lb-list" style="display:none;max-height:52px;overflow-y:auto;font-family:ui-monospace,monospace;font-size:9.5px;background:rgba(2,6,23,0.45);border-radius:6px;padding:3px 6px;gap:2px;"></div>
                </div>

                <div class="pt-row">
                  <button class="pt-btn pt-btn-success" id="pt-ai-play-btn" title="Rijd de beste AI-run live op de map">▶ Rijd Beste</button>
                  <button class="pt-btn pt-btn-sm" id="pt-ai-load-btn">Editor</button>
                  <button class="pt-btn pt-btn-sm" id="pt-ai-save-btn">Opslaan</button>
                </div>
              </div>
            </div>
          </div>

          <!-- TAB 6: HUD & OPTIES (2-KOLOMS) -->
          <div class="pt-tab-pane" data-pane="hud">
            <div class="pt-grid-2">
              <div class="pt-col">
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
              </div>
              <div class="pt-col">
                <div class="pt-section pt-muted" style="line-height:1.7;flex:1;">
                  <strong style="color:#e2e8f0;">Sneltoetsen:</strong><br>
                  <code>F2</code> Menu tonen / verbergen<br>
                  <code>P</code> Game pauzeren / hervatten<br>
                  <code>.</code> +1 frame vooruit &nbsp;|&nbsp; <code>,</code> +5 frames vooruit<br>
                  <code>[</code> / <code>]</code> Tijdschaal verlagen / verhogen<br>
                  <code>B</code> Start split timer / nieuwe split
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="pt-footer">
          Alleen voor lokale TAS &amp; oefening — niet voor online leaderboards.
        </div>
      </div>

      <!-- EXTENDED HUD -->
      <div id="pt-hud-left">
        <div id="pt-input-hud">
          <div id="pt-hud-input-src" class="pt-hud-src">YOU</div>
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

      <!-- UNIVERSELE PASTEBIN / WR TAS IMPORT MODAL -->
      <div id="pt-import-modal" style="display:none;position:fixed;inset:0;background:rgba(2,6,23,0.72);z-index:2147483647;align-items:center;justify-content:center;pointer-events:auto;">
        <div style="width:460px;max-width:92vw;background:rgba(15,23,42,0.98);border:1px solid rgba(59,130,246,0.45);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px;color:#f1f5f9;font-family:'Segoe UI',system-ui,sans-serif;box-shadow:0 20px 60px rgba(0,0,0,0.75);">
          <div class="pt-row">
            <strong style="font-size:13px;">📋 Universele TAS / Pastebin / WR Importer</strong>
            <button class="pt-close" id="pt-imp-close-btn" title="Sluiten">×</button>
          </div>
          <div class="pt-muted" style="font-size:11px;line-height:1.4;">
            Plak hier een Pastebin WR, JSON (alle gangbare formaten: tuples <code>[frame,"KeyW",true]</code>, per-frame objecten, channel toggles), CSV/tekst of een PolyTrack replay string:
          </div>
          <textarea id="pt-imp-textarea" class="pt-input" rows="9" style="width:100%;font-family:ui-monospace,monospace;font-size:11px;resize:vertical;box-sizing:border-box;" placeholder='Bijv: [[0,"KeyW",true],[150,"KeyA",true],...] of Pastebin tekst per frame...'></textarea>
          <div class="pt-row">
            <label class="pt-muted" style="font-size:11px;">Tijdbasis:
              <select id="pt-imp-fps" class="pt-select">
                <option value="auto" selected>Auto-detect (1000Hz ms / 60Hz)</option>
                <option value="1000">1000 Hz (PolyTrack ms / WR)</option>
                <option value="60">60 Hz (frames)</option>
                <option value="120">120 Hz (frames)</option>
                <option value="30">30 Hz (frames)</option>
              </select>
            </label>
            <label class="pt-btn pt-btn-sm" style="cursor:pointer;">
              📁 Bestand
              <input type="file" id="pt-imp-file" accept=".json,.txt,.csv,.tas" style="display:none;">
            </label>
          </div>
          <div id="pt-imp-feedback" class="pt-muted" style="font-size:11px;min-height:16px;"></div>
          <div class="pt-row">
            <button class="pt-btn pt-btn-primary" id="pt-imp-editor-btn">In Editor</button>
            <button class="pt-btn pt-btn-success" id="pt-imp-play-btn" title="Importeer op 1000Hz en rijd direct af">▶ Import &amp; Speel</button>
            <button class="pt-btn" id="pt-imp-ai-btn">Als AI-basis</button>
          </div>
        </div>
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
    el.hudInputSrc = root.querySelector('#pt-hud-input-src');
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
    el.aiLearnNote = root.querySelector('#pt-ai-learn-note');
    el.aiSimBadge = root.querySelector('#pt-ai-sim-badge');
    el.aiSeedBadge = root.querySelector('#pt-ai-seed-badge');
    el.aiLbInfo = root.querySelector('#pt-ai-lb-info');
    el.aiLbList = root.querySelector('#pt-ai-lb-list');
    el.aiHmInfo = root.querySelector('#pt-ai-hm-info');
    el.aiHmToggleBtn = root.querySelector('#pt-ai-hm-toggle-btn');
    el.aiStartBtn = root.querySelector('#pt-ai-start-btn');
    el.aiSwarm3dBtn = root.querySelector('#pt-ai-swarm3d-btn');
    el.aiGen = root.querySelector('#pt-ai-gen');
    el.aiBot = root.querySelector('#pt-ai-bot');
    el.aiBestCp = root.querySelector('#pt-ai-bestcp');
    el.aiBestFit = root.querySelector('#pt-ai-bestfit');
    el.aiFitTime = root.querySelector('#pt-ai-fit-time');
    el.aiFitWr = root.querySelector('#pt-ai-fit-wr');
    el.aiFitDelta = root.querySelector('#pt-ai-fit-delta');
    el.aiTargetSec = root.querySelector('#pt-ai-target-sec');
    el.aiTargetPct = root.querySelector('#pt-ai-target-pct');
    el.aiTargetBar = root.querySelector('#pt-ai-target-bar');
    el.aiTargetDetail = root.querySelector('#pt-ai-target-detail');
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

    root.querySelector('#pt-editor-play-btn').addEventListener('click', async (e) => {
      e.target.blur();
      const ok = await core.playExactCurrentTas();
      if (!ok) alert('Er zijn nog geen TAS-events geladen om af te spelen.');
    });

    // Input Smoother (1000Hz Physics-Verified) listeners
    const smoothBtn = root.querySelector('#pt-smooth-btn');
    const smoothInfo = root.querySelector('#pt-smooth-info');
    const smoothUndoBtn = root.querySelector('#pt-smooth-undo-btn');
    const smoothBarWrap = root.querySelector('#pt-smooth-bar-wrap');
    const smoothBar = root.querySelector('#pt-smooth-bar');
    let isSmoothing = false;

    smoothBtn.addEventListener('click', async (e) => {
      e.target.blur();
      if (isSmoothing) {
        core.cancelSmooth?.();
        smoothInfo.textContent = 'Stoppen...';
        return;
      }

      const minHoldMs = parseFloat(root.querySelector('#pt-smooth-hold').value);
      const minGapMs = parseFloat(root.querySelector('#pt-smooth-gap').value);
      const maxLossMs = parseFloat(root.querySelector('#pt-smooth-loss').value);

      isSmoothing = true;
      smoothBtn.textContent = '⏹ Stop Smooth';
      smoothBtn.classList.remove('pt-btn-primary');
      smoothBtn.classList.add('pt-btn-danger');
      if (smoothBarWrap) smoothBarWrap.style.display = 'block';
      if (smoothBar) smoothBar.style.width = '5%';
      smoothInfo.textContent = '1000Hz WASM starten...';
      smoothInfo.style.color = '#60a5fa';

      try {
        const res = await core.smoothCurrentTasVerified({
          minHoldMs,
          minGapMs,
          maxLossMs,
          onProgress: (p) => {
            if (p?.text) smoothInfo.textContent = p.text;
            if (smoothBar && typeof p?.pct === 'number') smoothBar.style.width = `${p.pct}%`;
          },
        });

        if (!res.ok) {
          smoothInfo.textContent = res.error || 'Smoothing mislukt';
          smoothInfo.style.color = '#f87171';
          return;
        }

        const removed = Math.max(0, res.beforeTransitions - res.afterTransitions);
        let timeSummary = '';
        if (res.baseFinishMs && res.afterFinishMs) {
          const diff = res.afterFinishMs - res.baseFinishMs;
          const diffStr = diff <= 0 ? `${(diff / 1000).toFixed(3)}s` : `+${(diff / 1000).toFixed(3)}s`;
          timeSummary = ` • ${(res.afterFinishMs / 1000).toFixed(3)}s (${diffStr})`;
        }
        smoothInfo.textContent = res.message
          ? res.message
          : `✓ ${res.beforeTransitions}→${res.afterTransitions} (-${removed})${timeSummary}`;
        smoothInfo.style.color = '#4ade80';
        if (smoothBar) smoothBar.style.width = '100%';
        if (smoothUndoBtn) smoothUndoBtn.disabled = false;
      } catch (err) {
        smoothInfo.textContent = err?.message || 'Fout bij 1000Hz verificatie';
        smoothInfo.style.color = '#f87171';
      } finally {
        isSmoothing = false;
        smoothBtn.textContent = '✨ Smooth (1000Hz)';
        smoothBtn.classList.remove('pt-btn-danger');
        smoothBtn.classList.add('pt-btn-primary');
      }
    });

    if (smoothUndoBtn) {
      smoothUndoBtn.addEventListener('click', (e) => {
        e.target.blur();
        if (core.undoLastSmooth()) {
          smoothInfo.textContent = 'Originele inputs hersteld';
          smoothInfo.style.color = '#60a5fa';
          if (smoothBarWrap) smoothBarWrap.style.display = 'none';
          smoothUndoBtn.disabled = true;
        }
      });
    }

    root.querySelector('#pt-export-btn').addEventListener('click', () => {
      const json = JSON.stringify(core.exportEvents(), null, 2);
      navigator.clipboard?.writeText(json).then(
        () => alert(`TAS JSON gekopieerd naar klembord (${core.state.tasEvents.length} events).`),
        () => prompt('Kopieer je TAS JSON:', json)
      );
    });
    // Universele Import Modal
    const importModal = root.querySelector('#pt-import-modal');
    const impTextarea = root.querySelector('#pt-imp-textarea');
    const impFpsSelect = root.querySelector('#pt-imp-fps');
    const impFeedback = root.querySelector('#pt-imp-feedback');
    const impFileInput = root.querySelector('#pt-imp-file');

    const openImportModal = () => {
      impFeedback.textContent = '';
      impFeedback.style.color = '#94a3b8';
      importModal.style.display = 'flex';
      impTextarea.focus();
    };
    const closeImportModal = () => {
      importModal.style.display = 'none';
    };

    const runModalImport = async (mode) => {
      const raw = impTextarea.value;
      const fpsVal = impFpsSelect.value;
      const sourceFps = fpsVal === 'auto' ? 'auto' : parseInt(fpsVal, 10);
      impFeedback.textContent = 'Analyseren...';
      impFeedback.style.color = '#60a5fa';
      try {
        const res = await core.importUniversalTas(raw, { sourceFps });
        if (mode === 'ai' && evolver) {
          evolver.seedFromImportedTransitions(
            res.transitionsMs,
            res.durationMs,
            `WR/Import (${(res.durationMs / 1000).toFixed(2)}s)`
          );
          switchTab('ai');
        } else {
          switchTab('editor');
        }
        impFeedback.textContent = `✓ ${res.formatName} (${res.sourceFps}Hz → ${res.transitionsMs.length} 1000Hz transities, ${(res.durationMs / 1000).toFixed(2)}s)`;
        impFeedback.style.color = '#4ade80';
        orig.setTimeout(() => {
          closeImportModal();
          if (mode === 'play') {
            core.playExactCurrentTas();
          }
        }, mode === 'play' ? 220 : 450);
      } catch (err) {
        impFeedback.textContent = '✗ ' + (err?.message || String(err));
        impFeedback.style.color = '#f87171';
      }
    };

    root.querySelector('#pt-import-btn').addEventListener('click', openImportModal);
    root.querySelector('#pt-imp-close-btn').addEventListener('click', closeImportModal);
    importModal.addEventListener('click', (e) => {
      if (e.target === importModal) closeImportModal();
    });
    impFileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        impTextarea.value = String(reader.result || '');
        impFeedback.textContent = `Bestand geladen: ${file.name} (${impTextarea.value.length} tekens)`;
        impFeedback.style.color = '#60a5fa';
      };
      reader.readAsText(file);
      e.target.value = '';
    });
    root.querySelector('#pt-imp-editor-btn').addEventListener('click', () => runModalImport('editor'));
    root.querySelector('#pt-imp-play-btn').addEventListener('click', () => runModalImport('play'));
    root.querySelector('#pt-imp-ai-btn').addEventListener('click', () => runModalImport('ai'));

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
      // Vul CPU-worker opties dynamisch tot het echte aantal CPU-threads
      const maxCpu = Math.max(4, Math.min(24, navigator.hardwareConcurrency || 8));
      const workerSel = root.querySelector('#pt-ai-workers');
      const presetCounts = [1, 2, 4, 6, 8, 12, 16, 20, 24].filter((n) => n <= maxCpu);
      if (!presetCounts.includes(maxCpu)) presetCounts.push(maxCpu);
      workerSel.innerHTML = presetCounts
        .map((n) => `<option value="${n}">${n}${n === maxCpu ? ' (max)' : ''}</option>`)
        .join('');
      const defWorkers = Math.min(maxCpu, evolver.config.workerCount || Math.max(2, maxCpu - 2));
      workerSel.value = String(presetCounts.includes(defWorkers) ? defWorkers : presetCounts[presetCounts.length - 1]);
      root.querySelector('#pt-ai-autorespawn').checked = Boolean(evolver.config.autoRespawnLive);

      el.aiModeSelect = root.querySelector('#pt-ai-mode');
      el.aiNnRow = root.querySelector('#pt-ai-nn-row');
      el.aiNnInfo = root.querySelector('#pt-ai-nn-info');
      el.aiModeSelect.value = evolver.config.aiMode || 'hybrid';

      const renderAiUi = () => {
        const st = evolver.state;
        const tel = clock.getTelemetry();
        const ready = st.simReady || Boolean(tel?.simReady);

        if (el.aiModeSelect && el.aiModeSelect.value !== evolver.config.aiMode) {
          el.aiModeSelect.value = evolver.config.aiMode;
        }
        if (el.aiNnInfo && st.nnStats) {
          const nsSt = st.nnStats;
          const oobTag = st.oobCount > 0 ? ` • OOB: ${st.oobCount}` : '';
          const geomTag = nsSt.hasTrackGeom ? ' • 3D ✓' : '';
          const dsTag = nsSt.datasetSamples > 0 ? ` • 📚 ${nsSt.datasetSamples}f (${nsSt.datasetRuns}r)` : '';
          el.aiNnInfo.textContent = nsSt.imitationInfo
            ? `${nsSt.imitationInfo} • σ=${nsSt.sigma}${oobTag}`
            : `🧠 MLP ${nsSt.arch} • σ=${nsSt.sigma}${dsTag}${geomTag}${oobTag}`;
        }
        const polishBtn = root.querySelector('#pt-ai-nn-polish-btn');
        if (polishBtn && !polishBtn.disabled) {
          const inNn = st.learningMode === 'nn-closed-loop';
          polishBtn.textContent = inNn ? '⚡ 1000Hz' : '🧠 Naar NN';
          polishBtn.title = inNn
            ? 'Zet de beste NN-ronde over naar de ⚡ 1000Hz WR-tuner'
            : 'Train het 🧠 Neurale Netwerk direct op de huidige Precisie-lijn en schakel over naar NN';
        }
        const autoLearnCb = root.querySelector('#pt-ai-autolearn');
        if (autoLearnCb) autoLearnCb.checked = Boolean(evolver.config.autoLearnNewData);

        if (el.aiSimBadge) {
          const trackLabel = st.trackName || tel?.trackName || 'Track klaar';
          el.aiSimBadge.textContent = ready ? trackLabel : 'Wacht op track';
          el.aiSimBadge.className = ready ? 'pt-pill pt-pill-green' : 'pt-pill pt-pill-amber';
        }
        if (el.aiSeedBadge) {
          if (st.seedLap) {
            el.aiSeedBadge.textContent = `✓ ${st.seedLap.label}`;
            el.aiSeedBadge.style.color = '#4ade80';
          } else {
            const avail = st.humanLaps?.bestCompleted || st.humanLaps?.lastCompleted || st.humanLaps?.lastPartial;
            el.aiSeedBadge.textContent = avail
              ? `Opgenomen (${((avail.finishMs || avail.durationMs) / 1000).toFixed(1)}s)`
              : 'Geen (random)';
            el.aiSeedBadge.style.color = avail ? '#60a5fa' : '#94a3b8';
          }
        }
        if (el.aiLbInfo) {
          const lb = st.leaderboard || {};
          const entries = lb.topEntries || [];
          const eCnt = lb.entriesCount || entries.length;
          const rCnt = lb.recordingsCount || 0;
          if (eCnt > 0 || rCnt > 0) {
            const top1 = entries[0];
            const wrTxt = top1?.frames ? ` • #1 ${top1.nickname} (${(top1.frames / 1000).toFixed(3)}s)` : '';
            el.aiLbInfo.textContent = `🏆 Openbare Top ${eCnt} (${rCnt} opnames geladen)${wrTxt}`;
            el.aiLbInfo.style.color = '#fbbf24';
            if (el.aiLbList && entries.length > 0) {
              el.aiLbList.style.display = 'block';
              el.aiLbList.innerHTML = entries
                .slice(0, 5)
                .map((e, i) => `<div style="display:flex;justify-content:space-between;color:${i === 0 ? '#fde047' : '#cbd5e1'};"><span>#${i + 1} ${escapeHtml(e.nickname || 'Player')}</span><span>${e.frames ? (e.frames / 1000).toFixed(3) + 's' : '--'}</span></div>`)
                .join('');
            }
          } else {
            el.aiLbInfo.textContent = 'Openbaar leaderboard: klik een track aan in PolyTrack';
            el.aiLbInfo.style.color = '#94a3b8';
            if (el.aiLbList) el.aiLbList.style.display = 'none';
          }
        }
        if (el.aiHmToggleBtn) {
          el.aiHmToggleBtn.textContent = st.heatmap?.enabled ? 'HM: Aan' : 'HM: Uit';
          el.aiHmToggleBtn.classList.toggle('pt-btn-success', Boolean(st.heatmap?.enabled && st.heatmap?.refPath3d));
        }
        if (el.aiHmInfo) {
          const hm = st.heatmap;
          if (hm?.refPath3d) {
            if (hm.hotspots && hm.hotspots.length > 0) {
              const hsTxt = hm.hotspots
                .slice(0, 2)
                .map((h, idx) => `#${idx + 1} @ ${(h.tStart / 1000).toFixed(1)}s (+${(h.lossMs / 1000).toFixed(2)}s${h.maxSpeedDiff > 5 ? `, -${Math.round(h.maxSpeedDiff)}km/h` : ''})`)
                .join(' | ');
              el.aiHmInfo.textContent = `🔥 AI focust op: ${hsTxt}`;
              el.aiHmInfo.style.color = '#fca5a5';
            } else {
              el.aiHmInfo.textContent = `🔥 Heatmap vs ${hm.refLabel} — wacht op Champion-run`;
              el.aiHmInfo.style.color = '#fbbf24';
            }
          } else {
            el.aiHmInfo.textContent = 'Heatmap: klik "Heatmap vs Ghost" om tijdverlies-bochten te zien';
            el.aiHmInfo.style.color = '#94a3b8';
          }
        }
        el.aiStatus.textContent = st.statusText;
        el.aiStatus.title = st.statusText || '';
        if (el.aiLearnNote && st.learningNote) {
          el.aiLearnNote.textContent = st.learningNote;
          el.aiLearnNote.title = st.learningNote;
        }
        el.aiStartBtn.textContent = st.running ? '⏹ Stop Evolutie' : '▶ Start Evolutie';
        el.aiStartBtn.classList.toggle('pt-btn-danger', st.running);
        el.aiStartBtn.classList.toggle('pt-btn-primary', !st.running);
        if (el.aiSwarm3dBtn) {
          el.aiSwarm3dBtn.textContent = evolver.config.showSwarm3d ? '3D: Aan' : '3D: Uit';
          el.aiSwarm3dBtn.classList.toggle('pt-btn-success', evolver.config.showSwarm3d);
        }
        el.aiGen.textContent = st.botsPerSec > 0 ? `Gen ${st.generation} (${st.botsPerSec} b/s)` : `Gen: ${st.generation}`;
        el.aiBot.textContent = `${st.completedBots}/${evolver.config.populationSize}`;
        if (st.bestEver) {
          el.aiBestCp.textContent = st.bestEver.finished
            ? `${(st.bestEver.finishMs / 1000).toFixed(3)}s`
            : `CP: ${st.bestEver.maxCp}`;
          const gainTxt = st.improvementMs > 0 ? ` (-${(st.improvementMs / 1000).toFixed(3)}s!)` : '';
          el.aiBestFit.textContent = st.bestEver.finished
            ? `${(st.bestEver.finishMs / 1000).toFixed(3)}s${gainTxt}`
            : `${st.bestEver.avgSpeedKmh || 0} km/h (${st.bestEver.usefulDist}m)`;
          el.aiBestFit.title = el.aiBestFit.textContent;
        } else {
          el.aiBestCp.textContent = 'CP: 0';
          el.aiBestFit.textContent = 'Best: 0';
        }

        // Fitness-overzicht: AI gereden tijd vs Wereldrecord (#1 leaderboard)
        if (el.aiFitTime && el.aiFitWr && el.aiFitDelta) {
          const wrEntry = st.leaderboard?.topEntries?.[0];
          const wrMs = wrEntry && wrEntry.frames > 0 ? wrEntry.frames : null;

          if (wrMs) {
            el.aiFitWr.textContent = `${(wrMs / 1000).toFixed(3)}s`;
            el.aiFitWr.title = `WR #1: ${wrEntry.nickname || 'Player'} (${(wrMs / 1000).toFixed(3)}s)`;
          } else {
            el.aiFitWr.textContent = '--';
            el.aiFitWr.title = 'Klik op Top 5 of open het track-leaderboard in PolyTrack om het WR te laden';
          }

          if (st.bestEver && st.bestEver.finished && st.bestEver.finishMs > 0) {
            const aiMs = st.bestEver.finishMs;
            el.aiFitTime.textContent = `${(aiMs / 1000).toFixed(3)}s`;
            el.aiFitTime.style.color = '#4ade80';
            if (wrMs) {
              const deltaMs = aiMs - wrMs;
              el.aiFitDelta.textContent = deltaMs <= 0
                ? `${(deltaMs / 1000).toFixed(3)}s 🏆`
                : `+${(deltaMs / 1000).toFixed(3)}s`;
              el.aiFitDelta.style.color = deltaMs <= 0 ? '#4ade80' : deltaMs < 1000 ? '#facc15' : '#f87171';
            } else {
              el.aiFitDelta.textContent = '--';
              el.aiFitDelta.style.color = '#94a3b8';
            }
          } else if (st.bestEver) {
            const survSec = ((st.bestEver.survivedMs || 0) / 1000).toFixed(1);
            el.aiFitTime.textContent = `DNF (${survSec}s)`;
            el.aiFitTime.style.color = '#94a3b8';
            el.aiFitDelta.textContent = `CP ${st.bestEver.maxCp || 0}`;
            el.aiFitDelta.style.color = '#60a5fa';
          } else {
            el.aiFitTime.textContent = '--';
            el.aiFitTime.style.color = '#60a5fa';
            el.aiFitDelta.textContent = '--';
            el.aiFitDelta.style.color = '#94a3b8';
          }
        }

        // Doel-voortgang richting minimumtijd (standaard 21.999s)
        if (el.aiTargetPct && el.aiTargetBar && el.aiTargetDetail) {
          const targetSec = Math.max(1, parseFloat(el.aiTargetSec?.value) || 21.999);
          const targetMs = Math.round(targetSec * 1000);
          let pct = 0;
          let detail = 'Nog geen finish — wacht op eerste ronde';
          let color = '#60a5fa';
          let barBg = 'linear-gradient(90deg,#3b82f6,#22c55e)';

          if (st.bestEver && st.bestEver.finished && st.bestEver.finishMs > 0) {
            const finishMs = st.bestEver.finishMs;
            const diffMs = finishMs - targetMs;
            if (diffMs <= 0) {
              pct = 100;
              detail = `🏆 Doel behaald! ${(finishMs / 1000).toFixed(3)}s (${(diffMs / 1000).toFixed(3)}s onder doel)`;
              color = '#4ade80';
              barBg = 'linear-gradient(90deg,#22c55e,#facc15)';
            } else {
              pct = Math.max(1, Math.min(99.9, (targetMs / finishMs) * 100));
              detail = `Beste: ${(finishMs / 1000).toFixed(3)}s • nog +${(diffMs / 1000).toFixed(3)}s te gaan`;
              color = pct >= 95 ? '#4ade80' : pct >= 80 ? '#facc15' : '#60a5fa';
            }
          } else if (st.bestEver) {
            const tel = clock.getTelemetry?.() || {};
            const cpTotal = Math.max(1, tel.cpTotal || 3);
            const cpRatio = Math.min(1, (st.bestEver.maxCp || 0) / (cpTotal + 1));
            const distBoost = Math.min(0.15, ((st.bestEver.usefulDist || 0) / 1000) * 0.15);
            pct = Math.min(60, (cpRatio * 0.55 + distBoost) * 100);
            detail = `CP ${st.bestEver.maxCp || 0}/${cpTotal} (${st.bestEver.usefulDist || 0}m) — nog niet gefinisht`;
          }

          el.aiTargetPct.textContent = `${pct.toFixed(1)}%`;
          el.aiTargetPct.style.color = color;
          el.aiTargetBar.style.width = `${pct.toFixed(1)}%`;
          el.aiTargetBar.style.background = barBg;
          el.aiTargetDetail.textContent = detail;
          el.aiTargetDetail.style.color = pct >= 100 ? '#4ade80' : '#94a3b8';
        }
        const popInp = root.querySelector('#pt-ai-pop');
        const workSel = root.querySelector('#pt-ai-workers');
        const elitInp = root.querySelector('#pt-ai-elites');
        const mutInp = root.querySelector('#pt-ai-mut');
        const horInp = root.querySelector('#pt-ai-horizon');
        const autoExtCb = root.querySelector('#pt-ai-autoext');
        const ecoCb = root.querySelector('#pt-ai-eco-mode');

        if (popInp && document.activeElement !== popInp) popInp.value = evolver.config.populationSize;
        if (workSel && document.activeElement !== workSel) workSel.value = String(evolver.config.workerCount);
        if (elitInp && document.activeElement !== elitInp) elitInp.value = evolver.config.eliteCount;
        if (mutInp && document.activeElement !== mutInp) mutInp.value = Math.round((evolver.config.mutationRate || 0.14) * 100);
        if (horInp && document.activeElement !== horInp) horInp.value = evolver.config.horizonSec;
        if (autoExtCb) autoExtCb.checked = Boolean(evolver.config.autoExtendHorizon);
        if (ecoCb) ecoCb.checked = Boolean(evolver.config.ecoMode);

        evolver.renderSwarmCanvas(el.aiSwarmCanvas);
        evolver.renderFitnessChart(el.aiChartCanvas);
      };

      // Live aanpassen TIJDENS evolutie (zonder stoppen/herstarten!)
      root.querySelector('#pt-ai-pop').addEventListener('change', (e) => {
        evolver.updateConfigLive({ populationSize: parseInt(e.target.value, 10) || 30 });
      });
      root.querySelector('#pt-ai-workers').addEventListener('change', (e) => {
        evolver.updateConfigLive({ workerCount: parseInt(e.target.value, 10) || 4 });
        e.target.blur();
      });
      root.querySelector('#pt-ai-elites').addEventListener('change', (e) => {
        evolver.updateConfigLive({ eliteCount: parseInt(e.target.value, 10) || 4 });
      });
      root.querySelector('#pt-ai-mut').addEventListener('change', (e) => {
        evolver.updateConfigLive({ mutationRate: (parseFloat(e.target.value) || 14) / 100 });
      });
      root.querySelector('#pt-ai-horizon').addEventListener('change', (e) => {
        evolver.updateConfigLive({ horizonSec: parseFloat(e.target.value) || 8 });
      });
      root.querySelector('#pt-ai-autoext').addEventListener('change', (e) => {
        evolver.updateConfigLive({ autoExtendHorizon: e.target.checked });
      });
      root.querySelector('#pt-ai-eco-mode').addEventListener('change', (e) => {
        evolver.setEcoMode(e.target.checked);
      });

      el.aiModeSelect.addEventListener('change', (e) => {
        evolver.setAiMode(e.target.value);
        el.aiModeSelect.blur();
      });

      if (el.aiTargetSec) {
        el.aiTargetSec.addEventListener('input', renderAiUi);
        el.aiTargetSec.addEventListener('change', renderAiUi);
      }

      root.querySelector('#pt-ai-nn-pretrain-btn').addEventListener('click', async (e) => {
        const btn = e.target;
        const srcMode = root.querySelector('#pt-ai-pretrain-src')?.value || 'all';
        btn.disabled = true;
        btn.textContent = '⏳...';
        try {
          const ok = await evolver.pretrainNnFromReference(srcMode);
          if (!ok) {
            alert('Geen bruikbare trainingsdata gevonden voor deze bron. Rijd eerst 1 ronde of klik een track met een openbaar leaderboard.');
          }
        } finally {
          btn.disabled = false;
          btn.textContent = '🎓 Pre-train';
        }
      });

      root.querySelector('#pt-ai-nn-clear-ds-btn').addEventListener('click', () => {
        if (confirm('Opgeslagen NN trainings-dataset voor deze track wissen?')) {
          evolver.clearNnDataset();
        }
      });

      root.querySelector('#pt-ai-autolearn').addEventListener('change', (e) => {
        evolver.setAutoLearnNewData(e.target.checked);
      });

      root.querySelector('#pt-ai-nn-polish-btn').addEventListener('click', async (e) => {
        const btn = e.target;
        if (evolver.state.learningMode === 'nn-closed-loop') {
          if (!evolver.polishNnOn1000Hz()) {
            alert('Laat het Neurale Netwerk eerst minstens 1 generatie rijden zodat er een beste run is om te polijsten.');
          }
        } else {
          btn.disabled = true;
          btn.textContent = '⏳...';
          try {
            const ok = await evolver.handoffPrecisionToNn(false);
            if (!ok) {
              alert('Laat het Precisie-model eerst minstens 1 generatie rijden zodat er een lijn is om over te dragen aan het Neurale Netwerk.');
            }
          } finally {
            btn.disabled = false;
            btn.textContent = evolver.state.learningMode === 'nn-closed-loop' ? '⚡ 1000Hz' : '🧠 Naar NN';
          }
        }
      });

      el.aiStartBtn.addEventListener('click', () => {
        if (evolver.state.running) {
          evolver.stopEvolution();
        } else {
          evolver.startEvolution({
            aiMode: el.aiModeSelect.value || 'hybrid',
            populationSize: Math.max(10, Math.min(200, parseInt(root.querySelector('#pt-ai-pop').value, 10) || 30)),
            workerCount: Math.max(1, Math.min(maxCpu, parseInt(root.querySelector('#pt-ai-workers').value, 10) || 4)),
            eliteCount: Math.max(1, Math.min(15, parseInt(root.querySelector('#pt-ai-elites').value, 10) || 4)),
            mutationRate: Math.max(0.01, Math.min(0.5, (parseFloat(root.querySelector('#pt-ai-mut').value) || 14) / 100)),
            horizonSec: Math.max(3, Math.min(120, parseFloat(root.querySelector('#pt-ai-horizon').value) || 8)),
            autoExtendHorizon: root.querySelector('#pt-ai-autoext').checked,
            autoRespawnLive: root.querySelector('#pt-ai-autorespawn').checked,
            useLeaderboardSeed: root.querySelector('#pt-ai-use-lb').checked,
          });
        }
        el.aiStartBtn.blur();
      });

      el.aiSwarm3dBtn.addEventListener('click', () => {
        evolver.setSwarm3dVisible();
        el.aiSwarm3dBtn.blur();
      });

      root.querySelector('#pt-ai-autorespawn').addEventListener('change', (e) => {
        evolver.setAutoRespawnLive(e.target.checked);
      });

      root.querySelector('#pt-ai-block-upload').addEventListener('change', (e) => {
        clock.setBlockLeaderboardUploads?.(e.target.checked);
      });

      root.querySelector('#pt-ai-escape-btn').addEventListener('click', (e) => {
        e.target.blur();
        if (!evolver.triggerCrashEscape?.()) {
          alert('Start eerst de evolutie zodat er een Champion is om uit een crash-loop te breken.');
        }
      });

      root.querySelector('#pt-ai-reset-btn').addEventListener('click', () => {
        evolver.resetEvolution();
      });

      root.querySelector('#pt-ai-seed-human-btn').addEventListener('click', () => {
        if (!evolver.seedFromHumanLap()) {
          alert('Rijd eerst zelf (een stukje van) een ronde op deze track — je inputs worden automatisch opgenomen!');
        }
      });

      root.querySelector('#pt-ai-seed-paste-btn').addEventListener('click', openImportModal);

      root.querySelector('#pt-ai-seed-editor-btn').addEventListener('click', () => {
        if (!evolver.seedFromEditor()) {
          alert('Er staan geen TAS-events in de Editor. Neem eerst een run op of laad er een in het Runs-tabblad.');
        }
      });

      root.querySelector('#pt-ai-seed-clear-btn').addEventListener('click', () => {
        evolver.clearSeed();
      });

      root.querySelector('#pt-ai-use-lb').addEventListener('change', (e) => {
        evolver.setUseLeaderboardSeed(e.target.checked);
      });

      root.querySelector('#pt-ai-seed-lb-btn').addEventListener('click', async (e) => {
        const btn = e.target;
        btn.disabled = true;
        btn.textContent = '⏳...';
        try {
          const res = await evolver.seedFromLeaderboard(5);
          if (!res?.ok) {
            alert(res?.error || 'Kon geen openbare leaderboard-runs laden.');
          }
        } finally {
          btn.disabled = false;
          btn.textContent = '🏆 Top 5';
        }
      });

      root.querySelector('#pt-ai-watch-wr-btn').addEventListener('click', async (e) => {
        const btn = e.target;
        btn.disabled = true;
        btn.textContent = '⏳';
        try {
          const ok = await evolver.playLeaderboardEntry(0);
          if (!ok) alert('Geen openbare #1 run gevonden voor deze track. Open eerst het track-menu in PolyTrack.');
        } finally {
          btn.disabled = false;
          btn.textContent = '▶ #1';
        }
      });

      root.querySelector('#pt-ai-hm-load-btn').addEventListener('click', async (e) => {
        const btn = e.target;
        btn.disabled = true;
        btn.textContent = '⏳ Analyseren...';
        try {
          const res = await evolver.loadHeatmapReference();
          if (!res?.ok) {
            alert(res?.error || 'Kon de heatmap referentie-ghost niet laden.');
          }
        } finally {
          btn.disabled = false;
          btn.textContent = '🔥 Heatmap vs Ghost';
        }
      });

      el.aiHmToggleBtn.addEventListener('click', () => {
        evolver.setHeatmapEnabled();
        el.aiHmToggleBtn.blur();
      });

      root.querySelector('#pt-ai-play-btn').addEventListener('click', async () => {
        const ok = await evolver.playBestLive();
        if (!ok) alert('Er is nog geen beste run gevonden.');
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
        if (activeTab === 'ai') {
          if (evolver.state.running && !evolver.config.ecoMode) {
            evolver.renderSwarmCanvas(el.aiSwarmCanvas);
          }
          const tel = clock.getTelemetry();
          if (tel?.simReady && !evolver.state.simReady) {
            evolver.state.simReady = true;
            renderAiUi();
          }
        }
      }, 200);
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

      if ((core.settings.showInputHud || core.settings.showHistoryHud) && (!ns.evolver?.config?.ecoMode || core.state.pressedKeys.size > 0)) {
        renderInputHud();
      }
    }, 33);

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
