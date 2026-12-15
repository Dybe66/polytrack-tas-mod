// ==UserScript==
// @name         PolyTrack TAS & Utility Mod Menu
// @namespace    http://tampermonkey.net/
// @version      1.0.0
// @description  Client-side utility & TAS mod menu voor PolyTrack (Time Scale, Frame Advance, Input Display, Input Recorder/Playback). Alleen bedoeld voor lokale TAS & oefening.
// @author       Antigravity
// @match        https://polytrack-game.com/*
// @match        https://www.polytrack-game.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // =========================================================================
  // 1. VIRTUAL CLOCK & FRAME-STEPPING ENGINE (moet laden bij document-start)
  // =========================================================================
  const origPerfNow = performance.now.bind(performance);
  const origDateNow = Date.now.bind(Date);
  const origRAF = window.requestAnimationFrame.bind(window);
  const origCAF = window.cancelAnimationFrame.bind(window);

  const state = {
    timeScale: 1.0,
    paused: false,
    stepFramesRemaining: 0,
    fixedFrameMs: 1000 / 60, // 16.6667ms per frame bij frame-advance
    frameCount: 0,
    menuVisible: true,
    showInputHud: true,
    hotkeysEnabled: true,

    // TAS Recorder / Playback
    recording: false,
    playing: false,
    tasStartFrame: 0,
    tasEvents: [], // [{ frame: number, type: 'keydown'|'keyup', key, code, keyCode }]
    playbackIndex: 0,
    activePlaybackKeys: new Map(), // code -> event info
  };

  let lastRealPerf = origPerfNow();
  let virtualPerf = lastRealPerf;
  const dateOffset = origDateNow() - lastRealPerf;

  function updateVirtualClock() {
    const now = origPerfNow();
    const realDelta = now - lastRealPerf;
    lastRealPerf = now;

    if (!state.paused) {
      virtualPerf += realDelta * state.timeScale;
    }
    return virtualPerf;
  }

  // Override performance.now & Date.now
  performance.now = function () {
    return updateVirtualClock();
  };

  Date.now = function () {
    return Math.floor(updateVirtualClock() + dateOffset);
  };

  // Frame queue voor requestAnimationFrame
  let nextRafId = 1;
  const pendingCallbacks = new Map();
  let fpsFrameTimes = [];
  let currentFps = 0;

  window.requestAnimationFrame = function (cb) {
    const id = nextRafId++;
    pendingCallbacks.set(id, cb);
    return id;
  };

  window.cancelAnimationFrame = function (id) {
    pendingCallbacks.delete(id);
  };

  function dispatchSyntheticKey(evData) {
    const target = document.querySelector('canvas') || document.activeElement || window;
    const init = {
      key: evData.key,
      code: evData.code,
      keyCode: evData.keyCode,
      which: evData.keyCode,
      bubbles: true,
      cancelable: true,
    };
    const event = new KeyboardEvent(evData.type, init);
    // Markeer als TAS-event zodat we het niet opnieuw opnemen
    event._isTasSynthetic = true;
    window.dispatchEvent(event);
    document.dispatchEvent(event);
    if (target && target !== window && target !== document) {
      target.dispatchEvent(event);
    }
    updateHudKeyState(evData.code, evData.type === 'keydown');
  }

  function releaseAllPlaybackKeys() {
    for (const [code, evData] of state.activePlaybackKeys.entries()) {
      dispatchSyntheticKey({ ...evData, type: 'keyup' });
    }
    state.activePlaybackKeys.clear();
  }

  function processTasPlaybackForFrame(relFrame) {
    if (!state.playing) return;
    while (
      state.playbackIndex < state.tasEvents.length &&
      state.tasEvents[state.playbackIndex].frame <= relFrame
    ) {
      const ev = state.tasEvents[state.playbackIndex];
      dispatchSyntheticKey(ev);
      if (ev.type === 'keydown') {
        state.activePlaybackKeys.set(ev.code, ev);
      } else {
        state.activePlaybackKeys.delete(ev.code);
      }
      state.playbackIndex++;
    }

    if (state.playbackIndex >= state.tasEvents.length) {
      stopPlayback();
    }
  }

  function masterLoop(realTimestamp) {
    origRAF(masterLoop);

    // FPS berekenen op basis van echte tijd
    fpsFrameTimes.push(realTimestamp);
    while (fpsFrameTimes.length > 0 && fpsFrameTimes[0] <= realTimestamp - 1000) {
      fpsFrameTimes.shift();
    }
    currentFps = fpsFrameTimes.length;

    let shouldRunFrame = false;

    if (!state.paused) {
      updateVirtualClock();
      shouldRunFrame = true;
    } else if (state.stepFramesRemaining > 0) {
      // Handmatige frame advance: schuif de virtuele klok 1 vaste frame op
      lastRealPerf = origPerfNow();
      virtualPerf += state.fixedFrameMs * Math.max(0.05, state.timeScale);
      state.stepFramesRemaining--;
      shouldRunFrame = true;
    } else {
      // Gepauzeerd: houd lastRealPerf bij zodat bij hervatten geen tijdsprong ontstaat
      lastRealPerf = origPerfNow();
    }

    if (shouldRunFrame) {
      state.frameCount++;

      if (state.playing) {
        processTasPlaybackForFrame(state.frameCount - state.tasStartFrame);
      }

      // Kopieer en leeg de huidige queue voordat callbacks draaien
      const callbacks = Array.from(pendingCallbacks.values());
      pendingCallbacks.clear();

      for (const cb of callbacks) {
        try {
          cb(virtualPerf);
        } catch (err) {
          console.error('[PolyTrack TAS] Callback error:', err);
        }
      }
    }
  }

  origRAF(masterLoop);

  // =========================================================================
  // 2. INPUT TRACKING & TAS RECORDING
  // =========================================================================
  const trackedKeys = new Set([
    'KeyW', 'KeyA', 'KeyS', 'KeyD',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'Space', 'KeyR',
  ]);
  const pressedKeys = new Set();

  function handleKeyEvent(e) {
    // Voorkom opnemen van onze eigen synthetic events
    if (e._isTasSynthetic) return;

    // Negeer hotkeys als gebruiker in een input/textarea typt
    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA';

    if (e.type === 'keydown' && !e.repeat && state.hotkeysEnabled && !isTyping) {
      if (e.code === 'F2') {
        e.preventDefault();
        toggleMenu();
        return;
      }
      if (e.code === 'KeyP') {
        e.preventDefault();
        togglePause();
        return;
      }
      if (e.code === 'Period') {
        e.preventDefault();
        stepOneFrame();
        return;
      }
      if (e.code === 'BracketLeft') {
        e.preventDefault();
        setTimeScale(Math.max(0.05, +(state.timeScale - 0.1).toFixed(2)));
        return;
      }
      if (e.code === 'BracketRight') {
        e.preventDefault();
        setTimeScale(Math.min(3.0, +(state.timeScale + 0.1).toFixed(2)));
        return;
      }
    }

    // Update Input HUD
    if (trackedKeys.has(e.code)) {
      updateHudKeyState(e.code, e.type === 'keydown');
    }

    // Opnemen tijdens TAS Recording
    if (state.recording && !e.repeat && !isTyping) {
      if (trackedKeys.has(e.code)) {
        state.tasEvents.push({
          frame: state.frameCount - state.tasStartFrame,
          type: e.type,
          key: e.key,
          code: e.code,
          keyCode: e.keyCode,
        });
        updateUiStatus();
      }
    }
  }

  window.addEventListener('keydown', handleKeyEvent, true);
  window.addEventListener('keyup', handleKeyEvent, true);

  // =========================================================================
  // 3. ACTIES & CONTROLS
  // =========================================================================
  function setTimeScale(val) {
    state.timeScale = Math.max(0.05, Math.min(3.0, val));
    updateUiStatus();
  }

  function togglePause() {
    state.paused = !state.paused;
    updateUiStatus();
  }

  function stepOneFrame() {
    if (!state.paused) {
      state.paused = true;
    }
    state.stepFramesRemaining += 1;
    updateUiStatus();
  }

  function startRecording() {
    stopPlayback();
    state.tasEvents = [];
    state.tasStartFrame = state.frameCount;
    state.recording = true;
    updateUiStatus();
  }

  function stopRecording() {
    state.recording = false;
    updateUiStatus();
  }

  function startPlayback() {
    if (state.tasEvents.length === 0) return;
    stopRecording();
    releaseAllPlaybackKeys();
    state.tasStartFrame = state.frameCount;
    state.playbackIndex = 0;
    state.playing = true;
    updateUiStatus();
  }

  function stopPlayback() {
    state.playing = false;
    releaseAllPlaybackKeys();
    updateUiStatus();
  }

  function toggleMenu() {
    state.menuVisible = !state.menuVisible;
    if (ui.panel) {
      ui.panel.style.display = state.menuVisible ? 'flex' : 'none';
    }
    if (ui.openBtn) {
      ui.openBtn.style.display = state.menuVisible ? 'none' : 'block';
    }
  }

  // =========================================================================
  // 4. UI & INPUT DISPLAY HUD
  // =========================================================================
  const ui = {};

  function updateHudKeyState(code, isDown) {
    if (isDown) {
      pressedKeys.add(code);
    } else {
      pressedKeys.delete(code);
    }
    if (!ui.hudKeys) return;

    const mapGroup = (codes) => codes.some((c) => pressedKeys.has(c));
    ui.hudKeys.up.classList.toggle('active', mapGroup(['KeyW', 'ArrowUp']));
    ui.hudKeys.down.classList.toggle('active', mapGroup(['KeyS', 'ArrowDown']));
    ui.hudKeys.left.classList.toggle('active', mapGroup(['KeyA', 'ArrowLeft']));
    ui.hudKeys.right.classList.toggle('active', mapGroup(['KeyD', 'ArrowRight']));
    ui.hudKeys.brake.classList.toggle('active', mapGroup(['Space']));
  }

  function updateUiStatus() {
    if (!ui.speedSlider) return;
    ui.speedSlider.value = state.timeScale;
    ui.speedLabel.textContent = `${state.timeScale.toFixed(2)}x`;
    ui.pauseBtn.textContent = state.paused ? '▶ Hervatten (P)' : '⏸ Pauzeren (P)';
    ui.pauseBtn.classList.toggle('pt-btn-warn', state.paused);

    ui.recBtn.textContent = state.recording ? '⏹ Stop Opname' : '⏺ Opnemen';
    ui.recBtn.classList.toggle('pt-btn-danger', state.recording);

    ui.playBtn.textContent = state.playing ? '⏹ Stop Playback' : '▶ Speel TAS af';
    ui.playBtn.classList.toggle('pt-btn-success', state.playing);

    ui.tasCount.textContent = `Inputs: ${state.tasEvents.length}`;
    if (ui.hud) {
      ui.hud.style.display = state.showInputHud ? 'flex' : 'none';
    }
  }

  function injectUI() {
    if (document.getElementById('pt-tas-root')) return;

    const style = document.createElement('style');
    style.textContent = `
      #pt-tas-root {
        font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
        color: #f1f5f9;
        z-index: 999999;
        position: fixed;
        top: 0;
        left: 0;
        pointer-events: none;
        width: 100vw;
        height: 100vh;
      }
      #pt-tas-panel {
        pointer-events: auto;
        position: fixed;
        top: 16px;
        right: 16px;
        width: 280px;
        background: rgba(15, 23, 42, 0.88);
        backdrop-filter: blur(10px);
        border: 1px solid rgba(148, 163, 184, 0.25);
        border-radius: 12px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        user-select: none;
      }
      .pt-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 10px 14px;
        background: rgba(30, 41, 59, 0.9);
        border-bottom: 1px solid rgba(148, 163, 184, 0.2);
        cursor: move;
        font-weight: 600;
        font-size: 13px;
        letter-spacing: 0.3px;
      }
      .pt-badge {
        font-size: 10px;
        background: #3b82f6;
        color: white;
        padding: 2px 6px;
        border-radius: 999px;
        margin-left: 6px;
      }
      .pt-close {
        background: none;
        border: none;
        color: #94a3b8;
        cursor: pointer;
        font-size: 16px;
        line-height: 1;
      }
      .pt-close:hover { color: #fff; }
      .pt-body {
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        font-size: 12px;
      }
      .pt-section {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .pt-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 6px;
      }
      .pt-label {
        color: #cbd5e1;
        font-weight: 500;
      }
      .pt-stats {
        display: flex;
        justify-content: space-between;
        background: rgba(30, 41, 59, 0.65);
        padding: 6px 10px;
        border-radius: 6px;
        font-family: monospace;
        font-size: 11px;
        color: #93c5fd;
      }
      .pt-btn {
        flex: 1;
        background: rgba(51, 65, 85, 0.85);
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.2);
        border-radius: 6px;
        padding: 6px 8px;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.15s;
      }
      .pt-btn:hover { background: rgba(71, 85, 105, 0.95); }
      .pt-btn-warn { background: #d97706 !important; border-color: #f59e0b; }
      .pt-btn-danger { background: #dc2626 !important; border-color: #ef4444; }
      .pt-btn-success { background: #16a34a !important; border-color: #22c55e; }
      .pt-slider {
        width: 100%;
        accent-color: #3b82f6;
        cursor: pointer;
      }
      .pt-presets {
        display: flex;
        gap: 4px;
      }
      .pt-preset {
        flex: 1;
        padding: 3px 0;
        font-size: 10.5px;
        background: rgba(30, 41, 59, 0.9);
        border: 1px solid rgba(148, 163, 184, 0.2);
        border-radius: 4px;
        color: #cbd5e1;
        cursor: pointer;
      }
      .pt-preset:hover { background: #3b82f6; color: #fff; }
      .pt-footer {
        font-size: 10px;
        color: #94a3b8;
        text-align: center;
        border-top: 1px solid rgba(148, 163, 184, 0.15);
        padding-top: 8px;
        line-height: 1.4;
      }
      #pt-open-btn {
        pointer-events: auto;
        display: none;
        position: fixed;
        top: 16px;
        right: 16px;
        background: rgba(15, 23, 42, 0.88);
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 8px;
        padding: 6px 12px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
      }
      #pt-input-hud {
        pointer-events: none;
        position: fixed;
        bottom: 20px;
        left: 20px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        background: rgba(15, 23, 42, 0.65);
        padding: 8px;
        border-radius: 10px;
        border: 1px solid rgba(148, 163, 184, 0.2);
      }
      .pt-hud-row {
        display: flex;
        gap: 4px;
      }
      .pt-key {
        width: 34px;
        height: 30px;
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(30, 41, 59, 0.85);
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 6px;
        font-size: 12px;
        font-weight: 700;
        color: #94a3b8;
        transition: all 0.05s;
      }
      .pt-key.wide { width: 110px; height: 22px; font-size: 10px; }
      .pt-key.active {
        background: #3b82f6;
        color: #ffffff;
        border-color: #93c5fd;
        transform: scale(0.95);
      }
    `;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'pt-tas-root';
    root.innerHTML = `
      <button id="pt-open-btn">TAS Menu (F2)</button>

      <div id="pt-tas-panel">
        <div class="pt-header" id="pt-drag-handle">
          <span>PolyTrack Utility <span class="pt-badge">TAS</span></span>
          <button class="pt-close" id="pt-close-btn" title="Verbergen (F2)">×</button>
        </div>

        <div class="pt-body">
          <div class="pt-stats">
            <span id="pt-fps">FPS: --</span>
            <span id="pt-frame">Frame: 0</span>
          </div>

          <div class="pt-section">
            <div class="pt-row">
              <span class="pt-label">Tijdschaal (Slow-Mo)</span>
              <span id="pt-speed-val" style="font-family:monospace;color:#60a5fa;">1.00x</span>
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
            <span class="pt-label">Frame Control</span>
            <div class="pt-row">
              <button class="pt-btn" id="pt-pause-btn">⏸ Pauzeren (P)</button>
              <button class="pt-btn" id="pt-step-btn">⏭ +1 Frame (.)</button>
            </div>
          </div>

          <div class="pt-section">
            <div class="pt-row">
              <span class="pt-label">TAS Input Recorder</span>
              <span id="pt-tas-count" style="font-size:11px;color:#94a3b8;">Inputs: 0</span>
            </div>
            <div class="pt-row">
              <button class="pt-btn" id="pt-rec-btn">⏺ Opnemen</button>
              <button class="pt-btn" id="pt-play-btn">▶ Speel TAS af</button>
            </div>
            <div class="pt-row">
              <button class="pt-btn" id="pt-export-btn">Export JSON</button>
              <button class="pt-btn" id="pt-import-btn">Import JSON</button>
            </div>
          </div>

          <div class="pt-section">
            <label class="pt-row" style="cursor:pointer;">
              <span class="pt-label">Input Display HUD</span>
              <input type="checkbox" id="pt-hud-toggle" checked>
            </label>
            <label class="pt-row" style="cursor:pointer;">
              <span class="pt-label">Sneltoetsen (F2, P, ., [, ])</span>
              <input type="checkbox" id="pt-hotkeys-toggle" checked>
            </label>
          </div>

          <div class="pt-footer">
            Alleen voor lokale TAS & oefening.<br>
            Gebruik geen TAS op online leaderboards.
          </div>
        </div>
      </div>

      <div id="pt-input-hud">
        <div class="pt-hud-row">
          <div class="pt-key" id="pt-k-up">W</div>
        </div>
        <div class="pt-hud-row">
          <div class="pt-key" id="pt-k-left">A</div>
          <div class="pt-key" id="pt-k-down">S</div>
          <div class="pt-key" id="pt-k-right">D</div>
        </div>
        <div class="pt-hud-row">
          <div class="pt-key wide" id="pt-k-brake">SPACE</div>
        </div>
      </div>
    `;
    document.body.appendChild(root);

    // Referenties opslaan
    ui.panel = document.getElementById('pt-tas-panel');
    ui.openBtn = document.getElementById('pt-open-btn');
    ui.fps = document.getElementById('pt-fps');
    ui.frame = document.getElementById('pt-frame');
    ui.speedSlider = document.getElementById('pt-speed-slider');
    ui.speedLabel = document.getElementById('pt-speed-val');
    ui.pauseBtn = document.getElementById('pt-pause-btn');
    ui.stepBtn = document.getElementById('pt-step-btn');
    ui.recBtn = document.getElementById('pt-rec-btn');
    ui.playBtn = document.getElementById('pt-play-btn');
    ui.tasCount = document.getElementById('pt-tas-count');
    ui.hud = document.getElementById('pt-input-hud');
    ui.hudKeys = {
      up: document.getElementById('pt-k-up'),
      down: document.getElementById('pt-k-down'),
      left: document.getElementById('pt-k-left'),
      right: document.getElementById('pt-k-right'),
      brake: document.getElementById('pt-k-brake'),
    };

    // Event listeners voor UI
    document.getElementById('pt-close-btn').addEventListener('click', toggleMenu);
    ui.openBtn.addEventListener('click', toggleMenu);

    ui.speedSlider.addEventListener('input', (e) => {
      setTimeScale(parseFloat(e.target.value));
    });

    root.querySelectorAll('.pt-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        setTimeScale(parseFloat(btn.dataset.speed));
      });
    });

    ui.pauseBtn.addEventListener('click', () => {
      togglePause();
      ui.pauseBtn.blur();
    });

    ui.stepBtn.addEventListener('click', () => {
      stepOneFrame();
      ui.stepBtn.blur();
    });

    ui.recBtn.addEventListener('click', () => {
      if (state.recording) stopRecording();
      else startRecording();
      ui.recBtn.blur();
    });

    ui.playBtn.addEventListener('click', () => {
      if (state.playing) stopPlayback();
      else startPlayback();
      ui.playBtn.blur();
    });

    document.getElementById('pt-export-btn').addEventListener('click', () => {
      const json = JSON.stringify(state.tasEvents, null, 2);
      navigator.clipboard?.writeText(json).then(
        () => alert(`TAS JSON gekopieerd naar klembord (${state.tasEvents.length} events).`),
        () => prompt('Kopieer je TAS JSON:', json)
      );
    });

    document.getElementById('pt-import-btn').addEventListener('click', () => {
      const input = prompt('Plak hier je TAS JSON array:');
      if (!input) return;
      try {
        const parsed = JSON.parse(input);
        if (!Array.isArray(parsed)) throw new Error('Moet een array zijn');
        state.tasEvents = parsed;
        updateUiStatus();
        alert(`Succesvol ${parsed.length} TAS events geladen!`);
      } catch (err) {
        alert('Ongeldige JSON: ' + err.message);
      }
    });

    document.getElementById('pt-hud-toggle').addEventListener('change', (e) => {
      state.showInputHud = e.target.checked;
      updateUiStatus();
    });

    document.getElementById('pt-hotkeys-toggle').addEventListener('change', (e) => {
      state.hotkeysEnabled = e.target.checked;
    });

    // Versleepbaar menu
    const dragHandle = document.getElementById('pt-drag-handle');
    let isDragging = false;
    let dragOffsetX = 0;
    let dragOffsetY = 0;

    dragHandle.addEventListener('mousedown', (e) => {
      if (e.target.id === 'pt-close-btn') return;
      isDragging = true;
      const rect = ui.panel.getBoundingClientRect();
      dragOffsetX = e.clientX - rect.left;
      dragOffsetY = e.clientY - rect.top;
      ui.panel.style.right = 'auto';
      ui.panel.style.left = rect.left + 'px';
      ui.panel.style.top = rect.top + 'px';
    });

    window.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      ui.panel.style.left = Math.max(0, e.clientX - dragOffsetX) + 'px';
      ui.panel.style.top = Math.max(0, e.clientY - dragOffsetY) + 'px';
    });

    window.addEventListener('mouseup', () => {
      isDragging = false;
    });

    // Periodieke stats-update (onafhankelijk van game pause)
    window.setInterval(() => {
      if (ui.fps) ui.fps.textContent = `FPS: ${currentFps}`;
      if (ui.frame) ui.frame.textContent = `Frame: ${state.frameCount}`;
    }, 100);

    updateUiStatus();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectUI);
  } else {
    injectUI();
  }
})();
