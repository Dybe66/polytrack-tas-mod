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
    ['KeyT', { label: 'T', key: 't', keyCode: 84 }],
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
    coreState.lastImportTransitionsMs = null;
    coreState.lastImportDurationMs = 0;
    coreState.tasStartFrame = clock.state.frameCount;
    coreState.recording = true;
    emit('tas');
  }

  function stopRecording() {
    coreState.recording = false;
    emit('tas');
  }

  async function playExactCurrentTas() {
    const hasExact = Array.isArray(coreState.lastImportTransitionsMs) && coreState.lastImportTransitionsMs.length > 0;
    const hasEvents = coreState.tasEvents.length > 0;
    if (!hasExact && !hasEvents) return false;

    stopRecording();
    releaseAllPlaybackKeys();
    clock.setPaused(false);

    const transitions = hasExact
      ? coreState.lastImportTransitionsMs
      : eventsToTransitionsMs(coreState.tasEvents, clock.state.fixedFps || 60).transitions;

    if (ns.physicsPool && typeof ns.physicsPool.encodeTransitionsToRecording === 'function' && transitions.length > 0) {
      try {
        const rec = await ns.physicsPool.encodeTransitionsToRecording(transitions);
        const ok = clock.playExactRecording(rec);
        if (ok) return true;
      } catch (err) {
        console.warn('[PolyTrack TAS] 1000Hz exact playback fallback:', err);
      }
    }

    // Fallback als physics-worker nog niet actief is
    if (hasEvents) {
      sortTasEvents();
      if (settings.autoRestartOnPlayback) clock.resetCarToStart();
      coreState.tasStartFrame = clock.state.frameCount;
      coreState.playbackIndex = 0;
      coreState.playing = true;
      emit('tas');
      return true;
    }
    return false;
  }

  function startPlayback() {
    const hasExact = Array.isArray(coreState.lastImportTransitionsMs) && coreState.lastImportTransitionsMs.length > 0;
    if (!hasExact && coreState.tasEvents.length === 0) return;

    const tel = clock.getTelemetry();
    if ((tel?.simReady || ns.physicsPool?.hasLocalSim?.()) && ns.physicsPool?.encodeTransitionsToRecording) {
      playExactCurrentTas();
      return;
    }

    stopRecording();
    releaseAllPlaybackKeys();
    sortTasEvents();

    if (settings.autoRestartOnPlayback) {
      clock.resetCarToStart();
    }

    coreState.tasStartFrame = clock.state.frameCount;
    coreState.playbackIndex = 0;
    coreState.playing = true;
    emit('tas');
  }

  function stopPlayback() {
    coreState.playing = false;
    clock.stopExactPlayback?.();
    releaseAllPlaybackKeys();
    emit('tas');
  }

  function addEvent(ev) {
    coreState.lastImportTransitionsMs = null;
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
    coreState.lastImportTransitionsMs = null;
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
    coreState.lastImportTransitionsMs = null;
    coreState.tasEvents = coreState.tasEvents.filter((e) => e.id !== id);
    emit('tas');
  }

  function shiftAllFrames(delta) {
    const d = Math.floor(Number(delta) || 0);
    if (!d) return;
    coreState.lastImportTransitionsMs = null;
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
    coreState.lastImportTransitionsMs = null;
    coreState.lastImportDurationMs = 0;
    emit('tas');
  }

  // =========================================================================
  // UNIVERSELE TAS / PASTEBIN / WR IMPORTER
  // =========================================================================
  const KEY_BIT = {
    KeyW: 1, ArrowUp: 1,
    KeyD: 2, ArrowRight: 2,
    KeyS: 4, ArrowDown: 4,
    KeyA: 8, ArrowLeft: 8,
  };

  function normalizeKeyCodesFromToken(token) {
    if (token === null || token === undefined) return [];
    const raw = String(token).trim();
    if (!raw || raw === '-' || raw === '_' || /^(none|null|idle|empty|0)$/i.test(raw)) return [];
    const low = raw.toLowerCase();

    const singleMap = {
      keyw: 'KeyW', w: 'KeyW', up: 'KeyW', arrowup: 'KeyW', forward: 'KeyW', gas: 'KeyW', accel: 'KeyW', accelerate: 'KeyW', throttle: 'KeyW',
      keys: 'KeyS', s: 'KeyS', down: 'KeyS', arrowdown: 'KeyS', back: 'KeyS', backward: 'KeyS', brake: 'KeyS', reverse: 'KeyS',
      keya: 'KeyA', a: 'KeyA', left: 'KeyA', arrowleft: 'KeyA',
      keyd: 'KeyD', d: 'KeyD', right: 'KeyD', arrowright: 'KeyD',
      space: 'Space', ' ': 'Space', drift: 'Space', handbrake: 'Space',
      keyr: 'KeyR', r: 'KeyR', reset: 'KeyR',
      keyt: 'KeyT', t: 'KeyT', restart: 'KeyT',
    };
    if (singleMap[low]) return [singleMap[low]];

    // Combo shorthand zoals "wa", "wd", "sa", "sd", "w+a", "W, D", "up+left"
    if (/^[wasdrt]+$/i.test(low)) {
      const out = [];
      for (const ch of low) {
        if (singleMap[ch] && !out.includes(singleMap[ch])) out.push(singleMap[ch]);
      }
      return out;
    }

    const parts = low.split(/[\s,+\/|&]+/).filter(Boolean);
    if (parts.length > 1) {
      const out = [];
      for (const p of parts) {
        for (const c of normalizeKeyCodesFromToken(p)) {
          if (!out.includes(c)) out.push(c);
        }
      }
      return out;
    }
    return [];
  }

  function extractBitsFromStateObject(obj) {
    if (!obj || typeof obj !== 'object') return null;

    // 1. Sub-veld met key string of array (bijv. { keys: ["w","a"] } of { input: "wd" })
    const keyField = obj.keys ?? obj.inputs ?? obj.input ?? obj.buttons ?? obj.held;
    if (typeof keyField === 'string') {
      return codesToBits(normalizeKeyCodesFromToken(keyField));
    }
    if (Array.isArray(keyField)) {
      const codes = [];
      for (const item of keyField) {
        for (const c of normalizeKeyCodesFromToken(item)) {
          if (!codes.includes(c)) codes.push(c);
        }
      }
      return codesToBits(codes);
    }

    // 2. Expliciete booleans / nummers: up/w/accelerate, right/d, down/s/brake, left/a, throttle/steer
    const hasDirKeys =
      'up' in obj || 'down' in obj || 'left' in obj || 'right' in obj ||
      'w' in obj || 's' in obj || 'a' in obj || 'd' in obj ||
      'W' in obj || 'S' in obj || 'A' in obj || 'D' in obj ||
      'accelerate' in obj || 'gas' in obj || 'forward' in obj || 'brake' in obj || 'reverse' in obj ||
      'throttle' in obj || 'steer' in obj || 'KeyW' in obj || 'KeyA' in obj || 'KeyS' in obj || 'KeyD' in obj;

    if (!hasDirKeys) return null;

    let up = Boolean(obj.up ?? obj.w ?? obj.W ?? obj.KeyW ?? obj.accelerate ?? obj.gas ?? obj.forward ?? false);
    let down = Boolean(obj.down ?? obj.s ?? obj.S ?? obj.KeyS ?? obj.brake ?? obj.reverse ?? false);
    let left = Boolean(obj.left ?? obj.a ?? obj.A ?? obj.KeyA ?? false);
    let right = Boolean(obj.right ?? obj.d ?? obj.D ?? obj.KeyD ?? false);

    if (typeof obj.throttle === 'number') {
      if (obj.throttle > 0.2) up = true;
      else if (obj.throttle < -0.2) down = true;
    }
    if (typeof obj.steer === 'number') {
      if (obj.steer < -0.2) left = true;
      else if (obj.steer > 0.2) right = true;
    }

    return (up ? 1 : 0) | (right ? 2 : 0) | (down ? 4 : 0) | (left ? 8 : 0);
  }

  function codesToBits(codes) {
    let bits = 0;
    for (const c of codes) {
      if (KEY_BIT[c]) bits |= KEY_BIT[c];
    }
    return bits;
  }

  function bitsToCodes(bits) {
    const out = [];
    if (bits & 1) out.push('KeyW');
    if (bits & 2) out.push('KeyD');
    if (bits & 4) out.push('KeyS');
    if (bits & 8) out.push('KeyA');
    return out;
  }

  function stateTimelineToEvents(stateTimeline) {
    // stateTimeline: [{ frame, bits }] gesorteerd op frame
    const sorted = [...stateTimeline].sort((a, b) => a.frame - b.frame);
    const events = [];
    let prevBits = 0;
    const chanDefs = [
      { bit: 1, code: 'KeyW', key: 'w', keyCode: 87 },
      { bit: 2, code: 'KeyD', key: 'd', keyCode: 68 },
      { bit: 4, code: 'KeyS', key: 's', keyCode: 83 },
      { bit: 8, code: 'KeyA', key: 'a', keyCode: 65 },
    ];
    for (const item of sorted) {
      const f = Math.max(0, Math.round(item.frame));
      const b = item.bits;
      if (b === prevBits) continue;
      for (const ch of chanDefs) {
        const wasOn = !!(prevBits & ch.bit);
        const nowOn = !!(b & ch.bit);
        if (wasOn !== nowOn) {
          events.push({
            frame: f,
            type: nowOn ? 'keydown' : 'keyup',
            code: ch.code,
            key: ch.key,
            keyCode: ch.keyCode,
          });
        }
      }
      prevBits = b;
    }
    return events;
  }

  function eventsToTransitionsMs(rawEvents, sourceFps) {
    const sorted = [...rawEvents].sort((a, b) => a.frame - b.frame);
    const scaleMs = 1000 / Math.max(1, sourceFps);
    const transitions = [];
    let bits = 0;
    let maxMs = 0;
    for (const ev of sorted) {
      const bit = KEY_BIT[ev.code];
      const ms = Math.max(0, Math.round(ev.frame * scaleMs));
      if (ms > maxMs) maxMs = ms;
      if (!bit) continue;
      const nextBits = ev.type === 'keyup' ? (bits & ~bit) : (bits | bit);
      if (nextBits !== bits) {
        if (transitions.length > 0 && transitions[transitions.length - 1].frame === ms) {
          transitions[transitions.length - 1].bits = nextBits;
        } else {
          transitions.push({ frame: ms, bits: nextBits });
        }
        bits = nextBits;
      }
    }
    return { transitions, durationMs: Math.max(maxMs, 1500) };
  }

  async function tryDecodePolyTrackReplayString(str) {
    const clean = str.trim();
    if (clean.length < 12 || clean.length > 500000 || /\s/.test(clean)) return null;
    if (!/^[A-Za-z0-9\-_=]+$/.test(clean)) return null;

    try {
      const b64 = clean.replace(/-/g, '+').replace(/_/g, '/');
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (bytes.length < 6 || bytes[0] !== 0x78) return null; // RFC 1950 zlib header

      const ds = new DecompressionStream('deflate');
      const writer = ds.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const reader = ds.readable.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
      const u8 = new Uint8Array(total);
      let pos = 0;
      for (const c of chunks) {
        u8.set(c, pos);
        pos += c.byteLength;
      }

      const readChannel = (off) => {
        if (off + 3 > u8.length) return null;
        const count = u8[off] | (u8[off + 1] << 8) | (u8[off + 2] << 16);
        off += 3;
        if (off + count * 3 > u8.length) return null;
        const frames = [];
        let acc = 0;
        for (let k = 0; k < count; k++) {
          const delta = u8[off] | (u8[off + 1] << 8) | (u8[off + 2] << 16);
          off += 3;
          acc = k === 0 ? delta : acc + delta;
          frames.push(acc);
        }
        return { frames, nextOff: off };
      };

      const chUp = readChannel(0);
      if (!chUp) return null;
      const chRight = readChannel(chUp.nextOff);
      if (!chRight) return null;
      const chDown = readChannel(chRight.nextOff);
      if (!chDown) return null;
      const chLeft = readChannel(chDown.nextOff);
      if (!chLeft) return null;
      const chReset = readChannel(chLeft.nextOff);
      if (!chReset) return null;

      return {
        up: chUp.frames,
        right: chRight.frames,
        down: chDown.frames,
        left: chLeft.frames,
        reset: chReset.frames,
      };
    } catch (_) {
      return null;
    }
  }

  function channelTogglesToRawEvents(chObj) {
    const map = [
      { arr: chObj.up ?? chObj.w ?? chObj.W, code: 'KeyW', key: 'w', keyCode: 87 },
      { arr: chObj.right ?? chObj.d ?? chObj.D, code: 'KeyD', key: 'd', keyCode: 68 },
      { arr: chObj.down ?? chObj.s ?? chObj.S, code: 'KeyS', key: 's', keyCode: 83 },
      { arr: chObj.left ?? chObj.a ?? chObj.A, code: 'KeyA', key: 'a', keyCode: 65 },
    ];
    const events = [];
    for (const m of map) {
      if (!Array.isArray(m.arr)) continue;
      let isDown = false;
      for (let i = 0; i < m.arr.length; i++) {
        const f = Number(m.arr[i]);
        if (!Number.isFinite(f)) continue;
        isDown = !isDown;
        events.push({
          frame: Math.max(0, Math.round(f)),
          type: isDown ? 'keydown' : 'keyup',
          code: m.code,
          key: m.key,
          keyCode: m.keyCode,
        });
      }
    }
    return events;
  }

  function tryLooseJsonParse(rawText) {
    let cleaned = rawText.trim();
    // Strip markdown code fences (```json ... ```)
    cleaned = cleaned.replace(/^```[a-zA-Z]*\s*/m, '').replace(/\s*```\s*$/m, '').trim();
    // Strip JS variable wrappers (const inputs = [...]; / export default ...)
    cleaned = cleaned.replace(/^(?:export\s+default|(?:const|let|var)\s+[A-Za-z0-9_$]+\s*=)\s*/, '');
    cleaned = cleaned.replace(/;\s*$/, '').trim();
    // Verwijder trailing commas voor ] of }
    const noTrailing = cleaned.replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(noTrailing);
    } catch (_) {
      return null;
    }
  }

  function parsePlainTextTas(rawText) {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.replace(/\/\/.*$/, '').replace(/#.*$/, '').trim())
      .filter(Boolean);
    if (lines.length === 0) return null;

    // 1. Check CSV header (bijv. "frame,up,down,left,right" of "frame,w,a,s,d")
    const firstCols = lines[0].toLowerCase().split(/[\t,;]+/).map((s) => s.trim());
    const hasHeader =
      firstCols.length >= 3 &&
      firstCols.some((c) => /^(frame|f|t|time|ms)$/.test(c)) &&
      firstCols.some((c) => /^(up|down|left|right|w|a|s|d|key|input|keys)$/.test(c));

    if (hasHeader) {
      const idxFrame = firstCols.findIndex((c) => /^(frame|f|t|time|ms)$/.test(c));
      const idxUp = firstCols.findIndex((c) => /^(up|w|gas|accel|accelerate|forward)$/.test(c));
      const idxDown = firstCols.findIndex((c) => /^(down|s|brake|reverse)$/.test(c));
      const idxLeft = firstCols.findIndex((c) => /^(left|a)$/.test(c));
      const idxRight = firstCols.findIndex((c) => /^(right|d)$/.test(c));
      const idxKey = firstCols.findIndex((c) => /^(key|code|keys|input)$/.test(c));
      const idxPressed = firstCols.findIndex((c) => /^(pressed|down|state|type|action|value)$/.test(c));

      if (idxKey >= 0 && idxPressed >= 0) {
        const events = [];
        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split(/[\t,;]+/).map((s) => s.trim());
          const f = Number(cols[idxFrame]);
          if (!Number.isFinite(f)) continue;
          const codes = normalizeKeyCodesFromToken(cols[idxKey]);
          const pStr = (cols[idxPressed] || '').toLowerCase();
          const isDown = pStr === '1' || pStr === 'true' || pStr === 'down' || pStr === 'keydown' || pStr === 'press';
          for (const code of codes) {
            const info = TRACKED_KEYS.get(code) || { key: 'w', keyCode: 87 };
            events.push({ frame: f, type: isDown ? 'keydown' : 'keyup', code, key: info.key, keyCode: info.keyCode });
          }
        }
        if (events.length > 0) return { rawEvents: events, formatName: 'CSV (frame, key, state)' };
      }

      if (idxUp >= 0 || idxLeft >= 0 || idxRight >= 0 || idxDown >= 0) {
        const timeline = [];
        const truthy = (v) => v === '1' || v === 'true' || v === 'yes' || v === 'on';
        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split(/[\t,;]+/).map((s) => s.trim().toLowerCase());
          const f = idxFrame >= 0 ? Number(cols[idxFrame]) : i - 1;
          if (!Number.isFinite(f)) continue;
          let bits = 0;
          if (idxUp >= 0 && truthy(cols[idxUp])) bits |= 1;
          if (idxRight >= 0 && truthy(cols[idxRight])) bits |= 2;
          if (idxDown >= 0 && truthy(cols[idxDown])) bits |= 4;
          if (idxLeft >= 0 && truthy(cols[idxLeft])) bits |= 8;
          timeline.push({ frame: f, bits });
        }
        if (timeline.length > 0) {
          return { rawEvents: stateTimelineToEvents(timeline), formatName: 'CSV (frame kolommen)' };
        }
      }
    }

    // 2. Range-regels: "0-500 W" of "W 0-500" of "100..300 A"
    const rangeEvents = [];
    let rangeMatches = 0;
    for (const line of lines) {
      const m1 = line.match(/^(\d+)\s*(?:-|\.\.|to)\s*(\d+)\s*[:=]?\s*(.+)$/i);
      const m2 = line.match(/^([A-Za-z0-9_+,\s]+?)\s*[:=]?\s*(\d+)\s*(?:-|\.\.|to)\s*(\d+)$/i);
      if (m1) {
        const f1 = Number(m1[1]), f2 = Number(m1[2]);
        const codes = normalizeKeyCodesFromToken(m1[3]);
        if (codes.length > 0) {
          rangeMatches++;
          for (const code of codes) {
            const info = TRACKED_KEYS.get(code) || { key: 'w', keyCode: 87 };
            rangeEvents.push({ frame: f1, type: 'keydown', code, key: info.key, keyCode: info.keyCode });
            rangeEvents.push({ frame: f2, type: 'keyup', code, key: info.key, keyCode: info.keyCode });
          }
        }
      } else if (m2) {
        const codes = normalizeKeyCodesFromToken(m2[1]);
        const f1 = Number(m2[2]), f2 = Number(m2[3]);
        if (codes.length > 0) {
          rangeMatches++;
          for (const code of codes) {
            const info = TRACKED_KEYS.get(code) || { key: 'w', keyCode: 87 };
            rangeEvents.push({ frame: f1, type: 'keydown', code, key: info.key, keyCode: info.keyCode });
            rangeEvents.push({ frame: f2, type: 'keyup', code, key: info.key, keyCode: info.keyCode });
          }
        }
      }
    }
    if (rangeMatches > 0 && rangeMatches >= lines.length * 0.5) {
      return { rawEvents: rangeEvents, formatName: 'Tekst (frame-bereiken)' };
    }

    // 3. Expliciete event-regels: "150 KeyA true" / "150 A down" / "150: KeyW keydown"
    const lineEvents = [];
    let evMatches = 0;
    for (const line of lines) {
      const m = line.match(/^(\d+(?:\.\d+)?)\s*[:=,\s]+\s*([A-Za-z0-9_+]+)\s*[:=,\s]+\s*(true|false|1|0|down|up|keydown|keyup|press|release)$/i);
      if (m) {
        const f = Number(m[1]);
        const codes = normalizeKeyCodesFromToken(m[2]);
        const st = m[3].toLowerCase();
        const isDown = st === 'true' || st === '1' || st === 'down' || st === 'keydown' || st === 'press';
        if (codes.length > 0) {
          evMatches++;
          for (const code of codes) {
            const info = TRACKED_KEYS.get(code) || { key: 'w', keyCode: 87 };
            lineEvents.push({ frame: f, type: isDown ? 'keydown' : 'keyup', code, key: info.key, keyCode: info.keyCode });
          }
        }
      }
    }
    if (evMatches > 0 && evMatches >= lines.length * 0.5) {
      return { rawEvents: lineEvents, formatName: 'Tekst (frame key state)' };
    }

    // 4. Frame -> state regels: "0: W", "120: WD", "250 -> W, A", "0 1 0 0 0"
    const timeline = [];
    let stateMatches = 0;
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      // "frame, up, right, down, left" of "frame up down left right" (5 getallen)
      const numMatch = line.match(/^(\d+)\s*[,;\s]+\s*([01])\s*[,;\s]+\s*([01])\s*[,;\s]+\s*([01])\s*[,;\s]+\s*([01])$/);
      if (numMatch) {
        const f = Number(numMatch[1]);
        const bits =
          (numMatch[2] === '1' ? 1 : 0) |
          (numMatch[3] === '1' ? 2 : 0) |
          (numMatch[4] === '1' ? 4 : 0) |
          (numMatch[5] === '1' ? 8 : 0);
        timeline.push({ frame: f, bits });
        stateMatches++;
        continue;
      }

      const kvMatch = line.match(/^(\d+)\s*(?:[:=,;]|->|\s)\s*(.*)$/);
      if (kvMatch) {
        const f = Number(kvMatch[1]);
        const rest = kvMatch[2].trim();
        if (/^(?:[wasdrt]+|none|null|idle|-|_|[a-z\s,+\/|&]+)$/i.test(rest) || rest === '') {
          const codes = normalizeKeyCodesFromToken(rest);
          timeline.push({ frame: f, bits: codesToBits(codes) });
          stateMatches++;
          continue;
        }
      }

      // Eén regel per frame zonder framenummer: "W", "WA", "WD", "-"
      if (/^(?:[wasdrt]+|none|idle|-|_)$/i.test(line)) {
        const codes = normalizeKeyCodesFromToken(line);
        timeline.push({ frame: idx, bits: codesToBits(codes) });
        stateMatches++;
      }
    }

    if (stateMatches > 0 && timeline.length > 0) {
      // Detecteer of er 1-3ms micro-taps (zoals 1500,wa / 1502,w) inzitten -> vrijwel zeker 1000Hz PolyTrack ms
      let tinySteps = 0;
      for (let k = 1; k < timeline.length; k++) {
        const diff = timeline[k].frame - timeline[k - 1].frame;
        if (diff > 0 && diff <= 3) tinySteps++;
      }
      const maxF = timeline[timeline.length - 1].frame;
      const hintFps = tinySteps >= 3 || maxF > 2000 ? 1000 : null;
      return {
        rawEvents: stateTimelineToEvents(timeline),
        hintFps,
        formatName: 'Pastebin frame,combo (bijv. 1500,wa)',
      };
    }

    return null;
  }

  function parseJsonStructure(parsed) {
    let hintFps = null;
    let data = parsed;

    // Unwrap wrapper object zoals { fps: 1000, inputs: [...] } of { frames: [...] }
    if (data && !Array.isArray(data) && typeof data === 'object') {
      const fpsCand = data.fps ?? data.hz ?? data.tickRate ?? data.ticksPerSecond ?? data.frameRate;
      if (typeof fpsCand === 'number' && fpsCand > 0) hintFps = fpsCand;

      // Check channel-toggle formaat: { up: [...], right: [...], down: [...], left: [...] }
      const chObj = data.channels || (data.recording && typeof data.recording === 'object' ? data.recording : data);
      if (
        (Array.isArray(chObj.up) || Array.isArray(chObj.w)) &&
        (Array.isArray(chObj.left) || Array.isArray(chObj.a) || Array.isArray(chObj.right) || Array.isArray(chObj.d))
      ) {
        const rawEvents = channelTogglesToRawEvents(chObj);
        return { rawEvents, hintFps: hintFps || 1000, formatName: 'PolyTrack Channel Toggles JSON' };
      }

      const inner = data.events ?? data.inputs ?? data.frames ?? data.data ?? data.actions ?? data.tas ?? data.timeline ?? data.replay;
      if (inner !== undefined) {
        data = inner;
      }
    }

    // Frame-keyed map object: { "0": { up: true }, "120": "wd", ... }
    if (data && !Array.isArray(data) && typeof data === 'object') {
      const keys = Object.keys(data);
      const numericKeys = keys.filter((k) => /^\d+$/.test(k));
      if (numericKeys.length > 0 && numericKeys.length >= keys.length * 0.6) {
        const timeline = [];
        for (const k of numericKeys) {
          const val = data[k];
          let bits = null;
          if (typeof val === 'string') bits = codesToBits(normalizeKeyCodesFromToken(val));
          else if (Array.isArray(val)) {
            if (val.every((x) => typeof x === 'number' || typeof x === 'boolean')) {
              bits = (val[0] ? 1 : 0) | (val[1] ? 2 : 0) | (val[2] ? 4 : 0) | (val[3] ? 8 : 0);
            } else {
              const codes = [];
              for (const item of val) {
                for (const c of normalizeKeyCodesFromToken(item)) codes.push(c);
              }
              bits = codesToBits(codes);
            }
          } else if (val && typeof val === 'object') {
            bits = extractBitsFromStateObject(val);
          }
          if (bits !== null) timeline.push({ frame: Number(k), bits });
        }
        if (timeline.length > 0) {
          return { rawEvents: stateTimelineToEvents(timeline), hintFps, formatName: 'JSON Frame-Map' };
        }
      }
    }

    if (!Array.isArray(data) || data.length === 0) return null;

    // Array van strings per frame: ["w", "w", "wa", "wa", ...]
    if (data.every((x) => typeof x === 'string')) {
      const timeline = data.map((s, idx) => ({
        frame: idx,
        bits: codesToBits(normalizeKeyCodesFromToken(s)),
      }));
      return { rawEvents: stateTimelineToEvents(timeline), hintFps, formatName: 'JSON Frame-Strings' };
    }

    // Array van tuples: [[0, "KeyW", true], ...] of [[0, "wd"], ...] of [[0, 1, 0, 0, 0], ...]
    if (Array.isArray(data[0])) {
      const sample = data[0];
      // Tuple [frame, keyOrCombo, pressedBool]
      if (sample.length >= 3 && typeof sample[0] === 'number' && typeof sample[1] === 'string') {
        const rawEvents = [];
        for (const row of data) {
          if (!Array.isArray(row) || row.length < 3) continue;
          const f = Number(row[0]);
          const codes = normalizeKeyCodesFromToken(row[1]);
          const v = row[2];
          const isDown =
            typeof v === 'boolean'
              ? v
              : typeof v === 'number'
                ? v !== 0
                : /^(true|1|down|keydown|press)$/i.test(String(v));
          for (const code of codes) {
            const info = TRACKED_KEYS.get(code) || { key: 'w', keyCode: 87 };
            rawEvents.push({ frame: f, type: isDown ? 'keydown' : 'keyup', code, key: info.key, keyCode: info.keyCode });
          }
        }
        return { rawEvents, hintFps, formatName: 'PolyTrack Tuple [frame, key, pressed]' };
      }

      // Tuple [frame, comboString]
      if (sample.length === 2 && typeof sample[0] === 'number' && typeof sample[1] === 'string') {
        const timeline = data
          .filter((r) => Array.isArray(r) && r.length >= 2)
          .map((r) => ({ frame: Number(r[0]), bits: codesToBits(normalizeKeyCodesFromToken(r[1])) }));
        return { rawEvents: stateTimelineToEvents(timeline), hintFps, formatName: 'PolyTrack Tuple [frame, combo]' };
      }

      // Tuple [frame, up, right, down, left] (5 getallen/booleans)
      if (sample.length >= 5 && typeof sample[0] === 'number') {
        const timeline = data
          .filter((r) => Array.isArray(r) && r.length >= 5)
          .map((r) => ({
            frame: Number(r[0]),
            bits: (r[1] ? 1 : 0) | (r[2] ? 2 : 0) | (r[3] ? 4 : 0) | (r[4] ? 8 : 0),
          }));
        return { rawEvents: stateTimelineToEvents(timeline), hintFps, formatName: 'Tuple [frame, up, right, down, left]' };
      }

      // Tuple per frame [up, right, down, left] (4 booleans/getallen)
      if (sample.length === 4) {
        const timeline = data.map((r, idx) => ({
          frame: idx,
          bits: (r[0] ? 1 : 0) | (r[1] ? 2 : 0) | (r[2] ? 4 : 0) | (r[3] ? 8 : 0),
        }));
        return { rawEvents: stateTimelineToEvents(timeline), hintFps, formatName: 'Frame-Array [up, right, down, left]' };
      }
    }

    // Array van objecten
    if (typeof data[0] === 'object' && data[0] !== null) {
      const first = data[0];
      // A. Event-objecten: { frame, type/pressed/action, code/key }
      const isEventObj =
        ('type' in first || 'pressed' in first || 'action' in first || 'state' in first) &&
        ('code' in first || 'key' in first || 'button' in first);

      if (isEventObj) {
        const rawEvents = [];
        for (const e of data) {
          if (!e || typeof e !== 'object') continue;
          const f = Number(e.frame ?? e.f ?? e.t ?? e.time ?? e.ms ?? 0);
          const codes = normalizeKeyCodesFromToken(e.code ?? e.key ?? e.button);
          let isDown = true;
          if (typeof e.type === 'string') isDown = !/up|release/i.test(e.type);
          else if (typeof e.action === 'string') isDown = !/up|release/i.test(e.action);
          else if (typeof e.pressed === 'boolean') isDown = e.pressed;
          else if (typeof e.state === 'boolean') isDown = e.state;
          else if (typeof e.state === 'string') isDown = !/up|false|0|release/i.test(e.state);
          else if (typeof e.pressed === 'number') isDown = e.pressed !== 0;

          for (const code of codes) {
            const info = TRACKED_KEYS.get(code) || { key: 'w', keyCode: 87 };
            rawEvents.push({ frame: f, type: isDown ? 'keydown' : 'keyup', code, key: info.key, keyCode: info.keyCode });
          }
        }
        return { rawEvents, hintFps, formatName: 'TAS Event JSON' };
      }

      // B. Per-frame state objecten: { frame?, up/w, left/a, right/d, down/s, throttle, steer, keys }
      const timeline = [];
      for (let idx = 0; idx < data.length; idx++) {
        const obj = data[idx];
        const bits = extractBitsFromStateObject(obj);
        if (bits === null) continue;
        const f = Number(obj.frame ?? obj.f ?? obj.t ?? obj.time ?? obj.ms ?? idx);
        if (Number.isFinite(f)) timeline.push({ frame: f, bits });
      }
      if (timeline.length > 0) {
        return { rawEvents: stateTimelineToEvents(timeline), hintFps, formatName: 'Per-Frame State JSON' };
      }
    }

    return null;
  }

  async function parseUniversalTasInput(rawText, options = {}) {
    const text = String(rawText || '').trim();
    if (!text) throw new Error('Plak eerst TAS-inputs of kies een bestand.');

    const targetFps = clock.state.fixedFps || 60;
    const requestedFps = options.sourceFps; // 'auto' | number

    let parsedResult = null;

    // 1. Probeer native PolyTrack compressed replay string (eJx...)
    const replayChannels = await tryDecodePolyTrackReplayString(text);
    if (replayChannels) {
      parsedResult = {
        rawEvents: channelTogglesToRawEvents(replayChannels),
        hintFps: 1000,
        formatName: 'PolyTrack Native Replay String',
      };
    }

    // 2. Probeer JSON (ook met trailing commas / code fences / JS const wrapper)
    if (!parsedResult) {
      const jsonObj = tryLooseJsonParse(text);
      if (jsonObj !== null) {
        if (typeof jsonObj === 'string') {
          const innerReplay = await tryDecodePolyTrackReplayString(jsonObj);
          if (innerReplay) {
            parsedResult = {
              rawEvents: channelTogglesToRawEvents(innerReplay),
              hintFps: 1000,
              formatName: 'PolyTrack Replay (JSON string)',
            };
          }
        } else if (jsonObj && typeof jsonObj === 'object' && typeof jsonObj.recording === 'string') {
          const innerReplay = await tryDecodePolyTrackReplayString(jsonObj.recording);
          if (innerReplay) {
            parsedResult = {
              rawEvents: channelTogglesToRawEvents(innerReplay),
              hintFps: 1000,
              formatName: 'PolyTrack Replay (recording object)',
            };
          }
        }
        if (!parsedResult) {
          parsedResult = parseJsonStructure(jsonObj);
        }
      }
    }

    // 3. Probeer Pastebin plain text / CSV / frame-per-regel formaat
    if (!parsedResult) {
      parsedResult = parsePlainTextTas(text);
    }

    if (!parsedResult || !parsedResult.rawEvents || parsedResult.rawEvents.length === 0) {
      throw new Error(
        'Kon het formaat niet herkennen. Ondersteund: PolyTrack JSON tuples ([frame, "KeyW", true]), per-frame objecten ({frame, up, left, right}), channel toggles, Pastebin tekst/CSV en PolyTrack replay strings.'
      );
    }

    // Bepaal bron-FPS (1000 Hz ms vs 60 Hz frames)
    const maxRawFrame = parsedResult.rawEvents.reduce((m, e) => Math.max(m, e.frame || 0), 0);
    let sourceFps;
    if (typeof requestedFps === 'number' && requestedFps > 0) {
      sourceFps = requestedFps;
    } else if (parsedResult.hintFps) {
      sourceFps = parsedResult.hintFps;
    } else {
      sourceFps = maxRawFrame > 2000 ? 1000 : targetFps;
    }

    // Converteer naar exacte 1000Hz transitions voor de AI WASM engine
    const { transitions: transitionsMs, durationMs } = eventsToTransitionsMs(
      parsedResult.rawEvents,
      sourceFps
    );

    // Converteer naar Editor-events op targetFps (clock.state.fixedFps)
    const ratio = targetFps / sourceFps;
    const editorEvents = parsedResult.rawEvents
      .map((e) => {
        const info = TRACKED_KEYS.get(e.code) || { key: e.key || 'w', keyCode: e.keyCode || 87 };
        return {
          frame: Math.max(0, Math.round((Number(e.frame) || 0) * ratio)),
          type: e.type === 'keyup' ? 'keyup' : 'keydown',
          code: e.code || 'KeyW',
          key: e.key || info.key,
          keyCode: e.keyCode || info.keyCode,
        };
      })
      .sort((a, b) => a.frame - b.frame);

    return {
      formatName: parsedResult.formatName,
      sourceFps,
      targetFps,
      events: editorEvents,
      transitionsMs,
      durationMs,
    };
  }

  async function importUniversalTas(rawText, options = {}) {
    const res = await parseUniversalTasInput(rawText, options);
    coreState.lastImportTransitionsMs = res.transitionsMs;
    coreState.lastImportDurationMs = res.durationMs;
    importEvents(res.events);
    return res;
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
    const exactCopy = Array.isArray(coreState.lastImportTransitionsMs)
      ? coreState.lastImportTransitionsMs.map((t) => ({ frame: t.frame, bits: t.bits }))
      : null;
    if (existing) {
      existing.events = payload;
      existing.transitionsMs = exactCopy;
      existing.durationMs = coreState.lastImportDurationMs || 0;
      existing.updatedAt = Date.now();
      coreState.currentRunId = existing.id;
    } else {
      const newRun = {
        id: 'run_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name: cleanName,
        track: cleanTrack,
        updatedAt: Date.now(),
        events: payload,
        transitionsMs: exactCopy,
        durationMs: coreState.lastImportDurationMs || 0,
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
    coreState.lastImportTransitionsMs = Array.isArray(run.transitionsMs) ? run.transitionsMs : null;
    coreState.lastImportDurationMs = run.durationMs || 0;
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
    playExactCurrentTas,
    stopPlayback,
    addEvent,
    updateEvent,
    deleteEvent,
    shiftAllFrames,
    clearEvents,
    importEvents,
    parseUniversalTasInput,
    importUniversalTas,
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
