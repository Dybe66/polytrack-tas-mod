(function () {
  'use strict';

  const ns = window.__PolyTrackTAS;
  if (!ns || !ns.isTopFrame || ns.coreInitialized) return;

  const { clock } = ns;

  const STORAGE_KEYS = {
    runs: 'pt_tas_runs_v2',
    pbs: 'pt_tas_pbs_v2',
    settings: 'pt_tas_settings_v2',
  };

  const TRACKED_KEYS = new Map([
    ['KeyW', { label: 'W', key: 'w', keyCode: 87 }],
    ['KeyA', { label: 'A', key: 'a', keyCode: 65 }],
    ['KeyS', { label: 'S', key: 's', keyCode: 83 }],
    ['KeyD', { label: 'D', key: 'd', keyCode: 68 }],
    ['ArrowUp', { label: '↑', key: 'ArrowUp', keyCode: 38 }],
    ['ArrowDown', { label: '↓', key: 'ArrowDown', keyCode: 40 }],
    ['ArrowLeft', { label: '←', key: 'ArrowLeft', keyCode: 37 }],
    ['ArrowRight', { label: '→', key: 'ArrowRight', keyCode: 39 }],
    ['Space', { label: 'SPACE', key: ' ', keyCode: 32 }],
    ['KeyR', { label: 'R', key: 'r', keyCode: 82 }],
  ]);

  let nextEventId = 1;
  const listeners = new Set();

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (_) {}
    // Synchroniseer ook naar chrome.storage.local via bridge.js
    window.postMessage(
      { __ptTasBridge: true, direction: 'to-ext', action: 'storageSet', key, value: val },
      '*'
    );
  }

  const settings = Object.assign(
    {
      hotkeysEnabled: true,
      showInputHud: true,
      showHistoryHud: true,
      showSplitHud: true,
      showTimeBadge: true,
      autoRestartOnPlayback: false,
      autoTimerOnR: true,
    },
    loadJson(STORAGE_KEYS.settings, {})
  );

  const coreState = {
    // TAS Recorder & Playback
    recording: false,
    playing: false,
    tasStartFrame: 0,
    tasEvents: [], // [{ id, frame, type, key, code, keyCode }]
    playbackIndex: 0,
    activePlaybackKeys: new Map(),
    currentRunId: null,
    currentTrack: 'Track 1',

    // Saved Runs & PBs
    runs: loadJson(STORAGE_KEYS.runs, []),
    pbs: loadJson(STORAGE_KEYS.pbs, {}), // trackName -> [splitMs1, splitMs2, ...]

    // Input Tracking & History
    pressedKeys: new Set(),
    keyDownFrames: new Map(),
    inputHistory: [], // [{ code, label, startFrame, durationFrames, active }]

    // Local Split Timer (gebaseerd op virtuele tijd)
    timer: {
      running: false,
      armed: false,
      startVirtualMs: 0,
      elapsedMs: 0,
      splits: [], // [{ index, timeMs, deltaMs }]
    },
  };

  function emit(topic = 'all') {
    for (const fn of listeners) {
      try {
        fn(topic, coreState, settings);
      } catch (e) {
        console.error('[PolyTrack TAS] Core listener error:', e);
      }
    }
  }

  function updateSettings(patch) {
    Object.assign(settings, patch);
    saveJson(STORAGE_KEYS.settings, settings);
    emit('settings');
  }

  function sortTasEvents() {
    coreState.tasEvents.sort((a, b) => a.frame - b.frame || a.id - b.id);
  }

  // =========================================================================
  // INPUT HISTORY & HUD STATE
  // =========================================================================
  function recordInputState(code, isDown) {
    if (!TRACKED_KEYS.has(code)) return;
    const info = TRACKED_KEYS.get(code);

    if (isDown) {
      if (!coreState.pressedKeys.has(code)) {
        coreState.pressedKeys.add(code);
        coreState.keyDownFrames.set(code, clock.state.frameCount);
        coreState.inputHistory.unshift({
          code,
          label: info.label,
          startFrame: clock.state.frameCount,
          durationFrames: 0,
          active: true,
        });
        if (coreState.inputHistory.length > 16) {
          coreState.inputHistory.pop();
        }
      }
    } else {
      coreState.pressedKeys.delete(code);
      const item = coreState.inputHistory.find((h) => h.code === code && h.active);
      if (item) {
        item.active = false;
        item.durationFrames = Math.max(1, clock.state.frameCount - item.startFrame);
      }
      coreState.keyDownFrames.delete(code);
    }

    emit('input');
  }

  // =========================================================================
  // TAS RECORDER, PLAYBACK & TIMELINE EDITOR
  // =========================================================================
  function releaseAllPlaybackKeys() {
    for (const [, evData] of coreState.activePlaybackKeys.entries()) {
      clock.dispatchSyntheticKey({ ...evData, type: 'keyup' });
      recordInputState(evData.code, false);
    }
    coreState.activePlaybackKeys.clear();
  }

  function startRecording() {
    stopPlayback();
    coreState.tasEvents = [];
    coreState.tasStartFrame = clock.state.frameCount;
    coreState.recording = true;
    emit('tas');
  }

  function stopRecording() {
    coreState.recording = false;
    emit('tas');
  }

  function startPlayback() {
    if (coreState.tasEvents.length === 0) return;
    stopRecording();
    releaseAllPlaybackKeys();
    sortTasEvents();

    if (settings.autoRestartOnPlayback) {
      clock.dispatchSyntheticKey({ type: 'keydown', key: 'r', code: 'KeyR', keyCode: 82 });
      ns.orig.setTimeout(() => {
        clock.dispatchSyntheticKey({ type: 'keyup', key: 'r', code: 'KeyR', keyCode: 82 });
      }, 40);
    }

    coreState.tasStartFrame = clock.state.frameCount;
    coreState.playbackIndex = 0;
    coreState.playing = true;
    emit('tas');
  }

  function stopPlayback() {
    coreState.playing = false;
    releaseAllPlaybackKeys();
    emit('tas');
  }

  function addEvent(ev) {
    const info = TRACKED_KEYS.get(ev.code) || { key: ev.key || 'w', keyCode: ev.keyCode || 87 };
    const newEv = {
      id: nextEventId++,
      frame: Math.max(0, Math.floor(Number(ev.frame) || 0)),
      type: ev.type === 'keyup' ? 'keyup' : 'keydown',
      code: ev.code || 'KeyW',
      key: ev.key || info.key,
      keyCode: ev.keyCode || info.keyCode,
    };
    coreState.tasEvents.push(newEv);
    sortTasEvents();
    emit('tas');
    return newEv;
  }

  function updateEvent(id, patch) {
    const ev = coreState.tasEvents.find((e) => e.id === id);
    if (!ev) return;
    if (patch.frame !== undefined) ev.frame = Math.max(0, Math.floor(Number(patch.frame) || 0));
    if (patch.type === 'keydown' || patch.type === 'keyup') ev.type = patch.type;
    if (patch.code && TRACKED_KEYS.has(patch.code)) {
      const info = TRACKED_KEYS.get(patch.code);
      ev.code = patch.code;
      ev.key = info.key;
      ev.keyCode = info.keyCode;
    }
    sortTasEvents();
    emit('tas');
  }

  function deleteEvent(id) {
    coreState.tasEvents = coreState.tasEvents.filter((e) => e.id !== id);
    emit('tas');
  }

  function shiftAllFrames(delta) {
    const d = Math.floor(Number(delta) || 0);
    if (!d) return;
    for (const ev of coreState.tasEvents) {
      ev.frame = Math.max(0, ev.frame + d);
    }
    sortTasEvents();
    emit('tas');
  }

  function clearEvents() {
    stopPlayback();
    stopRecording();
    coreState.tasEvents = [];
    emit('tas');
  }

  function importEvents(arr) {
    if (!Array.isArray(arr)) throw new Error('JSON moet een array zijn');
    stopPlayback();
    coreState.tasEvents = arr.map((e) => {
      const info = TRACKED_KEYS.get(e.code) || { key: e.key || 'w', keyCode: e.keyCode || 87 };
      return {
        id: nextEventId++,
        frame: Math.max(0, Math.floor(Number(e.frame) || 0)),
        type: e.type === 'keyup' ? 'keyup' : 'keydown',
        code: e.code || 'KeyW',
        key: e.key || info.key,
        keyCode: e.keyCode || info.keyCode,
      };
    });
    sortTasEvents();
    emit('tas');
  }

  function exportEvents() {
    return coreState.tasEvents.map(({ frame, type, key, code, keyCode }) => ({
      frame,
      type,
      key,
      code,
      keyCode,
    }));
  }

  // =========================================================================
  // RUN MANAGER (PROFIELEN PER TRACK)
  // =========================================================================
  function persistRuns() {
    saveJson(STORAGE_KEYS.runs, coreState.runs);
    emit('runs');
  }

  function saveRun(name, track) {
    const cleanName = (name || '').trim() || `TAS Run ${coreState.runs.length + 1}`;
    const cleanTrack = (track || '').trim() || coreState.currentTrack || 'Track 1';
    coreState.currentTrack = cleanTrack;

    const existing = coreState.runs.find(
      (r) => r.name.toLowerCase() === cleanName.toLowerCase() && r.track.toLowerCase() === cleanTrack.toLowerCase()
    );

    const payload = exportEvents();
    if (existing) {
      existing.events = payload;
      existing.updatedAt = Date.now();
      coreState.currentRunId = existing.id;
    } else {
      const newRun = {
        id: 'run_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name: cleanName,
        track: cleanTrack,
        updatedAt: Date.now(),
        events: payload,
      };
      coreState.runs.unshift(newRun);
      coreState.currentRunId = newRun.id;
    }
    persistRuns();
  }

  function loadRun(id) {
    const run = coreState.runs.find((r) => r.id === id);
    if (!run) return false;
    importEvents(run.events || []);
    coreState.currentRunId = run.id;
    coreState.currentTrack = run.track || 'Track 1';
    emit('runs');
    emit('splits');
    return true;
  }

  function duplicateRun(id) {
    const run = coreState.runs.find((r) => r.id === id);
    if (!run) return;
    coreState.runs.unshift({
      id: 'run_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: run.name + ' (kopie)',
      track: run.track,
      updatedAt: Date.now(),
      events: JSON.parse(JSON.stringify(run.events || [])),
    });
    persistRuns();
  }

  function deleteRun(id) {
    coreState.runs = coreState.runs.filter((r) => r.id !== id);
    if (coreState.currentRunId === id) coreState.currentRunId = null;
    persistRuns();
  }

  // =========================================================================
  // LOKALE SPLIT TIMER
  // =========================================================================
  function setCurrentTrack(trackName) {
    coreState.currentTrack = (trackName || '').trim() || 'Track 1';
    emit('splits');
  }

  function startTimer() {
    coreState.timer.running = true;
    coreState.timer.armed = false;
    coreState.timer.startVirtualMs = clock.getVirtualNow();
    coreState.timer.elapsedMs = 0;
    coreState.timer.splits = [];
    emit('splits');
  }

  function armTimer() {
    coreState.timer.running = false;
    coreState.timer.armed = true;
    coreState.timer.elapsedMs = 0;
    coreState.timer.splits = [];
    emit('splits');
  }

  function resetTimer() {
    coreState.timer.running = false;
    coreState.timer.armed = false;
    coreState.timer.elapsedMs = 0;
    coreState.timer.splits = [];
    emit('splits');
  }

  function recordSplit() {
    if (!coreState.timer.running) {
      startTimer();
      return;
    }
    const timeMs = Math.max(0, clock.getVirtualNow() - coreState.timer.startVirtualMs);
    const idx = coreState.timer.splits.length;
    const pbSplits = coreState.pbs[coreState.currentTrack] || [];
    const pbTime = pbSplits[idx];
    const deltaMs = typeof pbTime === 'number' ? timeMs - pbTime : null;

    coreState.timer.splits.push({
      index: idx + 1,
      timeMs,
      deltaMs,
    });
    emit('splits');
  }

  function saveCurrentSplitsAsPb() {
    if (coreState.timer.splits.length === 0) return false;
    coreState.pbs[coreState.currentTrack] = coreState.timer.splits.map((s) => s.timeMs);
    saveJson(STORAGE_KEYS.pbs, coreState.pbs);
    emit('splits');
    return true;
  }

  function clearTrackPb() {
    delete coreState.pbs[coreState.currentTrack];
    saveJson(STORAGE_KEYS.pbs, coreState.pbs);
    emit('splits');
  }

  // =========================================================================
  // FRAME TICK (PLAYBACK + TIMER + HISTORY DURATION)
  // =========================================================================
  clock.onFrame((frameCount, virtualNow) => {
    // Update actieve input-history duur
    for (const item of coreState.inputHistory) {
      if (item.active) {
        item.durationFrames = Math.max(1, frameCount - item.startFrame);
      }
    }

    // Update lokale Split Timer
    if (coreState.timer.running) {
      coreState.timer.elapsedMs = Math.max(0, virtualNow - coreState.timer.startVirtualMs);
    }

    // TAS Playback verwerken
    if (coreState.playing) {
      const relFrame = frameCount - coreState.tasStartFrame;
      while (
        coreState.playbackIndex < coreState.tasEvents.length &&
        coreState.tasEvents[coreState.playbackIndex].frame <= relFrame
      ) {
        const ev = coreState.tasEvents[coreState.playbackIndex];
        clock.dispatchSyntheticKey(ev);
        recordInputState(ev.code, ev.type === 'keydown');
        if (ev.type === 'keydown') {
          coreState.activePlaybackKeys.set(ev.code, ev);
        } else {
          coreState.activePlaybackKeys.delete(ev.code);
        }
        coreState.playbackIndex++;
      }

      if (coreState.playbackIndex >= coreState.tasEvents.length) {
        stopPlayback();
      }
    }
  });

  // =========================================================================
  // KEYBOARD HOOKS (INCL. IFRAME FORWARDED KEYS)
  // =========================================================================
  function processRealKey(e) {
    if (e._isTasSynthetic) return;

    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.type === 'keydown' && !e.repeat && settings.hotkeysEnabled && !isTyping) {
      if (e.code === 'F2') {
        e.preventDefault?.();
        window.dispatchEvent(new CustomEvent('pt-tas-toggle-menu'));
        return;
      }
      if (e.code === 'KeyP') {
        e.preventDefault?.();
        clock.togglePause();
        return;
      }
      if (e.code === 'Period') {
        e.preventDefault?.();
        clock.stepFrames(1);
        return;
      }
      if (e.code === 'Comma') {
        e.preventDefault?.();
        clock.stepFrames(5);
        return;
      }
      if (e.code === 'BracketLeft') {
        e.preventDefault?.();
        clock.setTimeScale(clock.state.timeScale - 0.1);
        return;
      }
      if (e.code === 'BracketRight') {
        e.preventDefault?.();
        clock.setTimeScale(clock.state.timeScale + 0.1);
        return;
      }
      if (e.code === 'KeyB') {
        e.preventDefault?.();
        recordSplit();
        return;
      }
    }

    if (TRACKED_KEYS.has(e.code)) {
      recordInputState(e.code, e.type === 'keydown');

      // Auto-timer op R (reset + arm) en op eerste gas-input (start)
      if (!isTyping && settings.autoTimerOnR && e.type === 'keydown' && !e.repeat) {
        if (e.code === 'KeyR') {
          armTimer();
        } else if (
          coreState.timer.armed &&
          (e.code === 'KeyW' || e.code === 'ArrowUp')
        ) {
          startTimer();
        }
      }

      // Opnemen tijdens TAS Recording
      if (coreState.recording && !e.repeat && !isTyping) {
        const info = TRACKED_KEYS.get(e.code);
        coreState.tasEvents.push({
          id: nextEventId++,
          frame: clock.state.frameCount - coreState.tasStartFrame,
          type: e.type,
          key: e.key || info.key,
          code: e.code,
          keyCode: e.keyCode || info.keyCode,
        });
        emit('tas');
      }
    }
  }

  window.addEventListener('keydown', processRealKey, true);
  window.addEventListener('keyup', processRealKey, true);
  window.addEventListener('pt-tas-iframe-key', (ev) => {
    if (ev.detail) processRealKey(ev.detail);
  });

  // Luister naar commando's van de extensie-popup via bridge.js
  window.addEventListener('message', (e) => {
    const data = e.data;
    if (!data || !data.__ptTasBridge || data.direction !== 'to-page') return;

    switch (data.action) {
      case 'toggleMenu':
        window.dispatchEvent(new CustomEvent('pt-tas-toggle-menu'));
        break;
      case 'setTimeScale':
        clock.setTimeScale(data.value);
        break;
      case 'togglePause':
        clock.togglePause();
        break;
      case 'getStatus':
        window.postMessage(
          {
            __ptTasBridge: true,
            direction: 'to-ext',
            action: 'statusReply',
            requestId: data.requestId,
            payload: {
              timeScale: clock.state.timeScale,
              paused: clock.state.paused,
              fps: clock.state.fps,
              frameCount: clock.state.frameCount,
              runsCount: coreState.runs.length,
              currentTrack: coreState.currentTrack,
            },
          },
          '*'
        );
        break;
    }
  });

  // Initiële sync naar chrome.storage zodat popup direct runs kan tonen
  saveJson(STORAGE_KEYS.runs, coreState.runs);

  ns.coreInitialized = true;
  ns.TRACKED_KEYS = TRACKED_KEYS;
  ns.core = {
    state: coreState,
    settings,
    onChange: (fn) => listeners.add(fn),
    updateSettings,
    startRecording,
    stopRecording,
    startPlayback,
    stopPlayback,
    addEvent,
    updateEvent,
    deleteEvent,
    shiftAllFrames,
    clearEvents,
    importEvents,
    exportEvents,
    saveRun,
    loadRun,
    duplicateRun,
    deleteRun,
    setCurrentTrack,
    startTimer,
    armTimer,
    resetTimer,
    recordSplit,
    saveCurrentSplitsAsPb,
    clearTrackPb,
  };
})();
