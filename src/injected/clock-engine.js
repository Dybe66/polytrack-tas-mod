(function () {
  'use strict';

  if (window.__TASAntigravity && window.__TASAntigravity.clockInitialized) return;

  const isTopFrame = window === window.top;
  const laneMatch = (window.location.hash || '').match(/pt-lane=(\d+)/);
  const myLaneId = !isTopFrame && laneMatch ? parseInt(laneMatch[1], 10) : null;

  const orig = {
    perfNow: performance.now.bind(performance),
    dateNow: Date.now.bind(Date),
    rAF: window.requestAnimationFrame.bind(window),
    cAF: window.cancelAnimationFrame.bind(window),
    setInterval: window.setInterval.bind(window),
    clearInterval: window.clearInterval.bind(window),
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    Worker: window.Worker,
  };

  const clockState = {
    timeScale: 1.0,
    paused: false,
    stepFramesRemaining: 0,
    fixedFps: 60,
    frameCount: 0,
    fps: 0,
    virtualElapsedMs: 0,
  };

  let lastRealPerf = orig.perfNow();
  let virtualPerf = lastRealPerf;
  const startVirtualPerf = virtualPerf;
  const dateOffset = orig.dateNow() - lastRealPerf;

  let nextRafId = 1;
  const pendingCallbacks = new Map();
  const frameListeners = new Set();
  const stateListeners = new Set();
  const telemetryListeners = new Set();
  const fpsTimestamps = [];
  const trackedWorkers = new Set();
  const trackedRealtimeWorkers = new Set();
  const laneWindows = new Map(); // laneId -> Window
  const laneTelemetries = new Map(); // laneId -> telemetry object
  const simCaptureListeners = new Set();
  const humanLapListeners = new Set();
  const leaderboardListeners = new Set();

  // Fair-Play Upload Blocker (standaard AAN: blokkeert alleen POST-uploads naar het online leaderboard)
  const fairPlayState = {
    blockUploads: true,
    blockedCount: 0,
  };

  // Captured PolyTrack simulation_worker metadata & live 3D carState
  const simCapture = {
    workerUrl: null,
    initPayload: null,
    trackPayload: null,
    trackHash: '',
    playerCarId: null,
    liveCarState: null,
    updatedAt: 0,
    humanLaps: {
      active: null,
      lastPartial: null,
      lastCompleted: null,
      bestCompleted: null,
    },
    leaderboard: {
      apiOrigin: '',
      apiBase: '/api/polytrack/v6/',
      version: '0.6.3',
      trackId: '',
      entries: [],      // [{ id, nickname, frames }] — publieke wereld-top
      recordings: [],   // [{ id, nickname, frames, recording, source }]
    },
  };

  // Captured WebGL/Three.js main perspective camera matrices (for 3D single-map swarm)
  const cameraState = {
    proj: new Float32Array(16),
    view: new Float32Array(16),
    hasCamera: false,
    canvas: null,
    updatedAt: 0,
  };

  function hashTrackString(str) {
    if (!str || typeof str !== 'string') return '';
    let h = 2166136261;
    const step = Math.max(1, Math.floor(str.length / 256));
    for (let i = 0; i < str.length; i += step) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16) + '_' + str.length;
  }

  function parseCarStateBuffer(buf) {
    if (!buf || buf.byteLength < 42) return null;
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf, u8.byteOffset, u8.byteLength);
    const carId = dv.getInt32(0, true);
    let i = 4;
    const frames = u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16);
    i += 3;
    const speedKmh = dv.getFloat32(i, true);
    i += 4;
    const flags = u8[i++];
    const hasStarted = !!(flags & 1);
    const hasFinished = !!(flags & 2);
    const hasCheckpointToRespawnAt = !!(flags & 4);
    const wheelContactCount =
      ((flags & 8) ? 1 : 0) +
      ((flags & 16) ? 1 : 0) +
      ((flags & 32) ? 1 : 0) +
      ((flags & 64) ? 1 : 0);

    let finishFrames = null;
    if (hasFinished) {
      if (u8.length < i + 3) return null;
      finishFrames = u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16);
      i += 3;
    }
    if (u8.length < i + 31) return null;
    const nextCheckpointIndex = dv.getUint16(i, true);
    i += 2;
    const px = dv.getFloat32(i, true);
    const py = dv.getFloat32(i + 4, true);
    const pz = dv.getFloat32(i + 8, true);
    i += 12;
    const qx = dv.getFloat32(i, true);
    const qy = dv.getFloat32(i + 4, true);
    const qz = dv.getFloat32(i + 8, true);
    const qw = dv.getFloat32(i + 12, true);
    i += 16;

    const impulseCount = u8[i++];
    let maxImpulse = 0;
    if (impulseCount > 0 && impulseCount <= 4 && u8.length >= i + impulseCount * 4) {
      for (let k = 0; k < impulseCount; k++) {
        const imp = dv.getFloat32(i + k * 4, true);
        if (imp > maxImpulse) maxImpulse = imp;
      }
      i += impulseCount * 4;
    }

    // Lees controls-byte op exacte offset na wheelContact (24B per wiel) + 64B wiel-arrays + 4B steering
    let controls = null;
    const controlsOffset = i + wheelContactCount * 24 + 68;
    if (controlsOffset < u8.length) {
      const cb = u8[controlsOffset];
      controls = {
        up: !!(cb & 1),
        right: !!(cb & 2),
        down: !!(cb & 4),
        left: !!(cb & 8),
        reset: !!(cb & 16),
        brakeLightEnabled: !!(cb & 32),
      };
    }

    // Local up vector Y component from quaternion (1 = upright, <= 0 = upside down)
    const upY = 1 - 2 * (qx * qx + qz * qz);

    return {
      carId,
      frames,
      speedKmh,
      hasStarted,
      finishFrames,
      hasCheckpointToRespawnAt,
      wheelContactCount,
      nextCheckpointIndex,
      position: { x: px, y: py, z: pz },
      quaternion: { x: qx, y: qy, z: qz, w: qw },
      maxImpulse,
      upY,
      controls,
    };
  }

  function cloneLapSnapshot(lap) {
    if (!lap) return null;
    return {
      trackHash: lap.trackHash,
      trackName: lap.trackName || '',
      finished: Boolean(lap.finished),
      finishMs: lap.finishMs ?? null,
      durationMs: lap.maxFrames,
      maxCp: lap.maxCp || 0,
      usedReset: Boolean(lap.usedReset),
      transitions: lap.transitions.slice(),
      recordedAt: lap.recordedAt || Date.now(),
    };
  }

  function emitHumanLapUpdate(reason) {
    const payload = {
      reason,
      trackHash: simCapture.trackHash,
      bestCompleted: cloneLapSnapshot(simCapture.humanLaps.bestCompleted),
      lastCompleted: cloneLapSnapshot(simCapture.humanLaps.lastCompleted),
      lastPartial: cloneLapSnapshot(simCapture.humanLaps.lastPartial),
    };
    for (const fn of humanLapListeners) {
      try {
        fn(payload);
      } catch (_) {}
    }
    if (!isTopFrame) {
      try {
        window.top.postMessage({ __agTasSync: true, action: 'humanLap', payload }, '*');
      } catch (_) {}
    }
  }

  function finalizeActiveHumanLap(emitIfPartial = false) {
    const lap = simCapture.humanLaps.active;
    if (!lap) return;
    if (!lap.finished && lap.maxFrames >= 1500 && lap.transitions.length > 0) {
      simCapture.humanLaps.lastPartial = cloneLapSnapshot(lap);
      if (emitIfPartial) emitHumanLapUpdate('partial');
    }
    simCapture.humanLaps.active = null;
  }

  function recordHumanPhysicsFrame(parsed) {
    if (!parsed || !parsed.controls) return;
    if (!parsed.hasStarted && parsed.frames === 0) return;

    const hl = simCapture.humanLaps;
    if (!hl.active || hl.active.trackHash !== simCapture.trackHash || parsed.frames < hl.active.maxFrames) {
      finalizeActiveHumanLap(true);
      hl.active = {
        trackHash: simCapture.trackHash,
        trackName: latestTelemetry.trackName || '',
        transitions: [],
        lastBits: -1,
        maxFrames: 0,
        maxCp: 0,
        finished: false,
        finishMs: null,
        usedReset: false,
        recordedAt: Date.now(),
      };
    }

    const lap = hl.active;
    if (lap.finished) return;

    const c = parsed.controls;
    if (c.reset) lap.usedReset = true;
    const bits = (c.up ? 1 : 0) | (c.right ? 2 : 0) | (c.down ? 4 : 0) | (c.left ? 8 : 0);
    if (bits !== lap.lastBits) {
      lap.transitions.push({ frame: parsed.frames, bits });
      lap.lastBits = bits;
    }
    lap.maxFrames = parsed.frames;
    if ((parsed.nextCheckpointIndex || 0) > lap.maxCp) {
      lap.maxCp = parsed.nextCheckpointIndex;
    }

    if (parsed.finishFrames !== null) {
      lap.finished = true;
      lap.finishMs = parsed.finishFrames;
      lap.maxFrames = parsed.finishFrames;
      lap.recordedAt = Date.now();
      const snap = cloneLapSnapshot(lap);
      hl.lastCompleted = snap;
      if (
        !hl.bestCompleted ||
        hl.bestCompleted.trackHash !== snap.trackHash ||
        (snap.finishMs && (!hl.bestCompleted.finishMs || snap.finishMs < hl.bestCompleted.finishMs))
      ) {
        hl.bestCompleted = snap;
      }
      emitHumanLapUpdate('finished');
    }
  }

  function notifySimCapture() {
    const meta = {
      ready: Boolean(simCapture.workerUrl && simCapture.initPayload && simCapture.trackPayload),
      hasInit: Boolean(simCapture.initPayload),
      hasTrack: Boolean(simCapture.trackPayload),
      trackHash: simCapture.trackHash,
      trackName: latestTelemetry.trackName || '',
      playerCarId: simCapture.playerCarId,
    };
    for (const fn of simCaptureListeners) {
      try {
        fn(meta, simCapture);
      } catch (_) {}
    }
    if (!isTopFrame) {
      try {
        window.top.postMessage({ __agTasSync: true, action: 'simMeta', payload: meta }, '*');
      } catch (_) {}
    }
  }

  // Passieve Leaderboard & Ghost Replay capture + Fair-Play POST Upload-Blocker via XMLHttpRequest
  function getLeaderboardSummary() {
    const lb = simCapture.leaderboard;
    return {
      apiOrigin: lb.apiOrigin,
      apiBase: lb.apiBase,
      version: lb.version,
      trackId: lb.trackId,
      entriesCount: lb.entries.length,
      recordingsCount: lb.recordings.length,
      topEntries: lb.entries.slice(0, 10).map((e) => ({ id: e.id, nickname: e.nickname, frames: e.frames })),
      recordings: lb.recordings.slice(0, 10).map((r) => ({
        id: r.id,
        nickname: r.nickname,
        frames: r.frames,
        recording: r.recording,
        source: r.source,
      })),
    };
  }

  function emitLeaderboardUpdate() {
    const summary = getLeaderboardSummary();
    for (const fn of leaderboardListeners) {
      try {
        fn(summary);
      } catch (_) {}
    }
    if (!isTopFrame) {
      try {
        window.top.postMessage({ __agTasSync: true, action: 'leaderboardMeta', payload: summary }, '*');
      } catch (_) {}
    }
  }

  function addCapturedRecording(item) {
    if (!item || typeof item.recording !== 'string' || item.recording.length < 10) return;
    const list = simCapture.leaderboard.recordings;
    const exists = list.find((x) => x.recording === item.recording);
    if (exists) {
      if (item.nickname && !exists.nickname) exists.nickname = item.nickname;
      if (item.frames && (!exists.frames || item.frames < exists.frames)) exists.frames = item.frames;
      return;
    }
    list.push({
      id: item.id ?? null,
      nickname: item.nickname || 'Ghost',
      frames: item.frames || 0,
      recording: item.recording,
      source: item.source || 'leaderboard',
    });
    list.sort((a, b) => (a.frames || 9999999) - (b.frames || 9999999));
    if (list.length > 20) list.length = 20;
  }

  function getLbBaseUrl() {
    const lb = simCapture.leaderboard;
    const origin = lb.apiOrigin || window.location.origin;
    return `${origin}${lb.apiBase}`;
  }

  async function refreshPublicLeaderboardEntriesLocal() {
    const lb = simCapture.leaderboard;
    if (!lb.trackId) return [];
    const base = getLbBaseUrl();
    // Haal expliciet de OPENBARE wereld-top op (skip=0, amount=10, ZONDER userTokenHash)
    for (const onlyVer of ['true', 'false']) {
      try {
        const url = `${base}leaderboard?version=${encodeURIComponent(lb.version)}&trackId=${encodeURIComponent(lb.trackId)}&skip=0&amount=10&onlyVerified=${onlyVer}`;
        const resp = await fetch(url);
        if (!resp.ok) continue;
        const json = await resp.json();
        if (Array.isArray(json?.entries) && json.entries.length > 0) {
          lb.entries = json.entries
            .filter((ent) => ent && typeof ent.id === 'number')
            .map((ent) => ({
              id: ent.id,
              nickname: ent.nickname || 'Player',
              frames: Number(ent.frames) || 0,
            }))
            .sort((a, b) => (a.frames || 9999999) - (b.frames || 9999999));
          emitLeaderboardUpdate();
          return lb.entries;
        }
      } catch (_) {}
    }
    return lb.entries;
  }

  (function installLeaderboardXhrObserver() {
    const Proto = window.XMLHttpRequest?.prototype;
    if (!Proto || Proto.__ptLbObserved) return;
    Proto.__ptLbObserved = true;

    const origOpen = Proto.open;
    const origSend = Proto.send;
    let lastAutoFetchedTid = '';

    Proto.open = function (method, url) {
      this.__ptXhrMethod = String(method || 'GET').toUpperCase();
      this.__ptXhrUrl = typeof url === 'string' ? url : String(url || '');
      return origOpen.apply(this, arguments);
    };

    Proto.send = function () {
      const method = this.__ptXhrMethod || 'GET';
      const url = this.__ptXhrUrl || '';

      // 1. FAIR-PLAY UPLOAD BLOCKER: blokkeer POST-uploads naar het online leaderboard!
      if (
        fairPlayState.blockUploads &&
        method === 'POST' &&
        /(\/api\/polytrack\/[^\/]+\/|\/v\d+\/)leaderboard\b/i.test(url)
      ) {
        fairPlayState.blockedCount++;
        console.info('[PolyTrack TAS Fair-Play] Leaderboard-upload geblokkeerd (lokale TAS/AI modus).');
        const selfXhr = this;
        orig.setTimeout(() => {
          try {
            Object.defineProperty(selfXhr, 'readyState', { configurable: true, value: 4 });
            Object.defineProperty(selfXhr, 'status', { configurable: true, value: 0 });
            Object.defineProperty(selfXhr, 'responseText', { configurable: true, value: '' });
          } catch (_) {}
          try { selfXhr.onreadystatechange?.(); } catch (_) {}
          try { selfXhr.onerror?.(new ProgressEvent('error')); } catch (_) {}
          try { selfXhr.onloadend?.(new ProgressEvent('loadend')); } catch (_) {}
        }, 5);
        return;
      }

      // 2. PASSIEVE CAPTURE van trackId, openbare leaderboard-entries en recordings (polytrack-game.com én kodub.com!)
      if (
        method === 'GET' &&
        /(\/api\/polytrack\/[^\/]+\/|\/v\d+\/)(leaderboard|leaderboardUserEntry|recordings)\b/i.test(url)
      ) {
        this.addEventListener('load', function () {
          if (this.status !== 200 || !this.responseText) return;
          try {
            const parsedUrl = new URL(url, window.location.href);
            const pathMatch = parsedUrl.pathname.match(/^(\/api\/polytrack\/[^\/]+\/|\/v\d+\/)(leaderboardUserEntry|leaderboard|recordings)\b/i);
            if (!pathMatch) return;
            const apiBase = pathMatch[1];
            const endpoint = pathMatch[2].toLowerCase();
            const ver = parsedUrl.searchParams.get('version') || simCapture.leaderboard.version;
            const tid = parsedUrl.searchParams.get('trackId') || '';

            simCapture.leaderboard.apiOrigin = parsedUrl.origin;
            simCapture.leaderboard.apiBase = apiBase;
            simCapture.leaderboard.version = ver;

            if (tid && tid !== simCapture.leaderboard.trackId) {
              simCapture.leaderboard.trackId = tid;
              simCapture.leaderboard.entries = [];
              simCapture.leaderboard.recordings = [];
            }

            if (endpoint === 'leaderboard') {
              const json = JSON.parse(this.responseText);
              const skip = parseInt(parsedUrl.searchParams.get('skip') || '0', 10);
              if (tid && Array.isArray(json?.entries) && skip === 0) {
                const existingIds = new Set(simCapture.leaderboard.entries.map((e) => e.id));
                for (const ent of json.entries) {
                  if (ent && typeof ent.id === 'number' && !existingIds.has(ent.id)) {
                    simCapture.leaderboard.entries.push({
                      id: ent.id,
                      nickname: ent.nickname || 'Player',
                      frames: Number(ent.frames) || 0,
                    });
                    existingIds.add(ent.id);
                  }
                }
                simCapture.leaderboard.entries.sort((a, b) => (a.frames || 9999999) - (b.frames || 9999999));
                emitLeaderboardUpdate();
              }
            } else if (endpoint === 'leaderboarduserentry' && tid) {
              // PolyTrack laadt leaderboardUserEntry zodra je een track opent -> haal direct openbare Top 10 op!
              if (simCapture.leaderboard.entries.length === 0 && lastAutoFetchedTid !== tid) {
                lastAutoFetchedTid = tid;
                refreshPublicLeaderboardEntriesLocal();
              } else {
                emitLeaderboardUpdate();
              }
            } else if (endpoint === 'recordings') {
              const arr = JSON.parse(this.responseText);
              const idsParam = (parsedUrl.searchParams.get('ids') || '').split(',').map((s) => parseInt(s, 10));
              if (Array.isArray(arr)) {
                arr.forEach((rec, idx) => {
                  if (!rec || typeof rec.recording !== 'string') return;
                  const rid = idsParam[idx];
                  const match = simCapture.leaderboard.entries.find((e) => e.id === rid);
                  addCapturedRecording({
                    id: rid || null,
                    nickname: match?.nickname || `LB #${idx + 1}`,
                    frames: Number(rec.frames) || match?.frames || 0,
                    recording: rec.recording,
                    source: 'leaderboard',
                  });
                });
                emitLeaderboardUpdate();
              }
            }
          } catch (_) {}
        });
      }
      return origSend.apply(this, arguments);
    };
  })();

  // Hook WebGL2 / WebGL camera uniform uploads so 3D Swarm Overlay aligns 1:1 with PolyTrack's camera
  (function installWebGLCameraHook() {
    const uniformRoles = new WeakMap();
    let realFrameSeq = 0;
    let lastRealTick = 0;

    function wrapProto(Proto) {
      if (!Proto || Proto.__ptCamHooked) return;
      Proto.__ptCamHooked = true;

      const origGetLoc = Proto.getUniformLocation;
      const origUniformMat4 = Proto.uniformMatrix4fv;
      const ctxState = new WeakMap();

      if (typeof origGetLoc === 'function') {
        Proto.getUniformLocation = function (program, name) {
          const loc = origGetLoc.call(this, program, name);
          if (loc) {
            if (name === 'projectionMatrix') uniformRoles.set(loc, 'proj');
            else if (name === 'viewMatrix') uniformRoles.set(loc, 'view');
          }
          return loc;
        };
      }

      if (typeof origUniformMat4 === 'function') {
        Proto.uniformMatrix4fv = function (loc, transpose, value) {
          if (loc && value && value.length >= 16) {
            const role = uniformRoles.get(loc);
            if (role === 'proj' || role === 'view') {
              const now = orig.perfNow();
              if (now - lastRealTick > 4) {
                realFrameSeq++;
                lastRealTick = now;
              }
              let st = ctxState.get(this);
              if (!st) {
                st = {
                  pendingView: new Float32Array(16),
                  pendingViewSeq: -1,
                  projSeq: -1,
                };
                ctxState.set(this, st);
              }
              if (role === 'proj') {
                // Perspective camera: m[11] === -1, m[15] === 0, positive focal lengths
                if (
                  Math.abs(value[11] + 1) < 0.02 &&
                  Math.abs(value[15]) < 0.02 &&
                  value[0] > 0.05 &&
                  value[5] > 0.05
                ) {
                  const c = this.canvas;
                  const aspect = c && c.height > 0 ? c.width / c.height : 1.77;
                  const projAspect = value[5] / value[0];
                  if (Math.abs(projAspect - aspect) < 0.25) {
                    cameraState.proj.set(value.subarray ? value.subarray(0, 16) : value.slice(0, 16));
                    cameraState.canvas = c || cameraState.canvas;
                    st.projSeq = realFrameSeq;
                    if (st.pendingViewSeq === realFrameSeq) {
                      cameraState.view.set(st.pendingView);
                      cameraState.hasCamera = true;
                      cameraState.updatedAt = now;
                    }
                  }
                }
              } else if (role === 'view') {
                st.pendingView.set(value.subarray ? value.subarray(0, 16) : value.slice(0, 16));
                st.pendingViewSeq = realFrameSeq;
                if (st.projSeq === realFrameSeq) {
                  cameraState.view.set(st.pendingView);
                  cameraState.hasCamera = true;
                  cameraState.updatedAt = now;
                }
              }
            }
          }
          return origUniformMat4.apply(this, arguments);
        };
      }
    }

    if (typeof window.WebGL2RenderingContext === 'function') {
      wrapProto(window.WebGL2RenderingContext.prototype);
    }
    if (typeof window.WebGLRenderingContext === 'function') {
      wrapProto(window.WebGLRenderingContext.prototype);
    }
  })();

  const latestTelemetry = {
    timerMs: 0,
    timerText: '00:00.000',
    speedKmh: 0,
    cpCurrent: 0,
    cpTotal: 0,
    finished: false,
    trackName: '',
    hasGameDom: false,
    updatedAt: 0,
    simReady: false,
    trackHash: '',
    carState: null,
  };

  function parseTimerText(text) {
    if (!text) return 0;
    const clean = text.trim();
    // Formaat: MM:SS.mmm of SS.mmm
    const parts = clean.split(':');
    if (parts.length === 2) {
      const mins = parseInt(parts[0], 10) || 0;
      const secs = parseFloat(parts[1]) || 0;
      return Math.round((mins * 60 + secs) * 1000);
    }
    return Math.round((parseFloat(clean) || 0) * 1000);
  }

  function readLocalGameTelemetry() {
    const timerEl = document.querySelector('.timer-ui .center .time p');
    const speedEl = document.querySelector('.speedometer-ui .container');
    const cpEl = document.querySelector('.checkpoint-ui span');
    const trackEl = document.querySelector('.game-toolbar-ui .track-name');

    if (!timerEl && !speedEl && !cpEl && !simCapture.liveCarState) return null;

    const timerText = timerEl ? timerEl.textContent.trim() : '00:00.000';
    const liveCs = simCapture.liveCarState;
    const timerMs = liveCs && liveCs.frames > 0 ? liveCs.frames : parseTimerText(timerText);
    const speedMatch = speedEl ? (speedEl.textContent || '').match(/(\d+)/) : null;
    const speedKmh = liveCs ? Math.round(liveCs.speedKmh) : (speedMatch ? parseInt(speedMatch[1], 10) : 0);

    let cpCurrent = liveCs ? (liveCs.nextCheckpointIndex || 0) : 0;
    let cpTotal = 0;
    if (cpEl) {
      const m = (cpEl.textContent || '').match(/(\d+)\s*\/\s*(\d+)/);
      if (m) {
        cpCurrent = Math.max(cpCurrent, parseInt(m[1], 10));
        cpTotal = parseInt(m[2], 10);
      }
    }

    // Finish detectie: finish overlay / eindscherm zichtbaar of replay-knop op eindscherm
    const finishOverlay = document.querySelector(
      '.finish-ui, .end-screen, .race-finished, .finish-screen, .leaderboard-finish'
    );
    const bodyText = document.querySelector('#ui')?.textContent || '';
    const hasFinishText =
      cpTotal > 0 &&
      cpCurrent >= cpTotal &&
      /next track|watch replay|new record|finished/i.test(bodyText);

    return {
      timerMs,
      timerText,
      speedKmh,
      cpCurrent,
      cpTotal,
      finished: Boolean(finishOverlay || hasFinishText),
      trackName: trackEl ? trackEl.textContent.trim() : '',
      hasGameDom: true,
      updatedAt: orig.perfNow(),
      simReady: Boolean(simCapture.workerUrl && simCapture.initPayload && simCapture.trackPayload),
      trackHash: simCapture.trackHash,
      carState: simCapture.liveCarState,
    };
  }

  function applyTelemetry(data) {
    Object.assign(latestTelemetry, data);
    for (const fn of telemetryListeners) {
      try {
        fn(latestTelemetry);
      } catch (_) {}
    }
  }

  // =========================================================================
  // 1. WEB WORKER TIMING SHIM (voor PolyTrack simulation_worker.bundle.js)
  // =========================================================================
  function buildWorkerShimCode(resolvedScriptUrl) {
    return `
      (function () {
        const __ptBaseUrl = ${JSON.stringify(resolvedScriptUrl)};
        const __origPerfNow = self.performance.now.bind(self.performance);
        const __origDateNow = Date.now.bind(Date);
        const __origRAF = typeof self.requestAnimationFrame === 'function'
          ? self.requestAnimationFrame.bind(self)
          : null;
        const __origCAF = typeof self.cancelAnimationFrame === 'function'
          ? self.cancelAnimationFrame.bind(self)
          : null;
        const __origFetch = typeof self.fetch === 'function' ? self.fetch.bind(self) : null;
        const __origImportScripts = self.importScripts.bind(self);

        function __resolveUrl(u) {
          if (typeof u !== 'string') return u;
          if (/^(https?:|blob:|data:)/i.test(u)) return u;
          try { return new URL(u, __ptBaseUrl).href; } catch (_) { return u; }
        }

        if (__origFetch) {
          self.fetch = function (input, init) {
            if (typeof input === 'string') {
              return __origFetch(__resolveUrl(input), init);
            }
            return __origFetch(input, init);
          };
        }

        self.importScripts = function (...urls) {
          return __origImportScripts(...urls.map(__resolveUrl));
        };

        const __wState = {
          timeScale: 1.0,
          paused: false,
          stepFramesRemaining: 0,
          fixedFps: 60,
        };

        let __lastReal = __origPerfNow();
        let __virtual = __lastReal;
        const __dateOff = __origDateNow() - __lastReal;

        function __updateClock() {
          const now = __origPerfNow();
          const delta = now - __lastReal;
          __lastReal = now;
          if (!__wState.paused) {
            __virtual += delta * __wState.timeScale;
          }
          return __virtual;
        }

        self.performance.now = function () {
          return __updateClock();
        };

        Date.now = function () {
          return Math.floor(__updateClock() + __dateOff);
        };

        let __nextRaf = 1;
        const __rafQueue = new Map();

        if (__origRAF) {
          self.requestAnimationFrame = function (cb) {
            const id = __nextRaf++;
            __rafQueue.set(id, cb);
            return id;
          };
          self.cancelAnimationFrame = function (id) {
            __rafQueue.delete(id);
          };

          function __workerLoop() {
            __origRAF(__workerLoop);
            let run = false;
            if (!__wState.paused) {
              __updateClock();
              run = true;
            } else if (__wState.stepFramesRemaining > 0) {
              __lastReal = __origPerfNow();
              __virtual += 1000 / __wState.fixedFps;
              __wState.stepFramesRemaining--;
              run = true;
            } else {
              __lastReal = __origPerfNow();
            }
            if (run) {
              const cbs = Array.from(__rafQueue.values());
              __rafQueue.clear();
              for (const cb of cbs) {
                try { cb(__virtual); } catch (err) { console.error(err); }
              }
            }
          }
          __origRAF(__workerLoop);
        }

        // Onderschep control-berichten voordat de game-worker ze ziet
        const __origAddEventListener = self.addEventListener.bind(self);
        const __origRemoveEventListener = self.removeEventListener.bind(self);
        const __wrappedListeners = new WeakMap();
        let __userOnMessage = null;
        let __armedRecording = null;
        let __exactPlaybackCarId = null;

        function __handleCtrl(data) {
          if (!data || !data.__agTasWorkerCtrl) return false;
          switch (data.action) {
            case 'setTimeScale':
              __updateClock();
              __wState.timeScale = Math.max(0.05, Math.min(3.0, Number(data.payload) || 1.0));
              break;
            case 'setPaused':
              __updateClock();
              __wState.paused = Boolean(data.payload);
              __lastReal = __origPerfNow();
              break;
            case 'stepFrames':
              __wState.paused = true;
              __wState.stepFramesRemaining += Math.max(1, Math.floor(Number(data.payload) || 1));
              if (!__origRAF) {
                __lastReal = __origPerfNow();
                __virtual += (1000 / __wState.fixedFps) * __wState.stepFramesRemaining;
                __wState.stepFramesRemaining = 0;
              }
              break;
            case 'setFixedFps':
              __wState.fixedFps = Math.max(15, Math.min(240, Number(data.payload) || 60));
              break;
            case 'fullSync':
              __updateClock();
              __wState.timeScale = Number(data.payload.timeScale) || 1.0;
              __wState.paused = Boolean(data.payload.paused);
              __wState.fixedFps = Number(data.payload.fixedFps) || 60;
              __lastReal = __origPerfNow();
              break;
            case 'armExactPlayback':
              __armedRecording = typeof data.payload === 'string' && data.payload.length > 0 ? data.payload : null;
              break;
            case 'cancelExactPlayback':
              __armedRecording = null;
              __exactPlaybackCarId = null;
              break;
          }
          return true;
        }

        function __filterAndPatchGameMsg(e) {
          const d = e && e.data;
          if (!d || typeof d.messageType !== 'number') return e;
          // Injecteer exacte 1000Hz recording bij nieuwe speler-auto als exact playback gearmed is
          if (d.messageType === 3 && d.carRecording == null && __armedRecording) {
            const patched = Object.assign({}, d, { carRecording: __armedRecording });
            __exactPlaybackCarId = d.carId;
            __armedRecording = null;
            return { data: patched };
          }
          // Negeer handmatige ControlCar tijdens exacte 1000Hz playback zodat PolyTrack niet crasht
          if (d.messageType === 6 && __exactPlaybackCarId !== null && d.carId === __exactPlaybackCarId) {
            return null;
          }
          if (d.messageType === 4 && __exactPlaybackCarId !== null && d.carId === __exactPlaybackCarId) {
            __exactPlaybackCarId = null;
          }
          return e;
        }

        __origAddEventListener('message', function (e) {
          if (__handleCtrl(e.data)) {
            e.stopImmediatePropagation();
          }
        });

        self.addEventListener = function (type, listener, options) {
          if (type === 'message' && typeof listener === 'function') {
            const wrapped = function (e) {
              if (e.data && e.data.__agTasWorkerCtrl) return;
              return listener.call(this, e);
            };
            __wrappedListeners.set(listener, wrapped);
            return __origAddEventListener(type, wrapped, options);
          }
          return __origAddEventListener(type, listener, options);
        };

        self.removeEventListener = function (type, listener, options) {
          if (type === 'message' && __wrappedListeners.has(listener)) {
            return __origRemoveEventListener(type, __wrappedListeners.get(listener), options);
          }
          return __origRemoveEventListener(type, listener, options);
        };

        const __onmessageDesc = Object.getOwnPropertyDescriptor(
          Object.getPrototypeOf(self), 'onmessage'
        ) || Object.getOwnPropertyDescriptor(self, 'onmessage');

        if (__onmessageDesc && __onmessageDesc.set) {
          Object.defineProperty(self, 'onmessage', {
            configurable: true,
            get() { return __userOnMessage; },
            set(fn) {
              __userOnMessage = fn;
              if (typeof fn === 'function') {
                __onmessageDesc.set.call(self, function (e) {
                  if (e.data && e.data.__agTasWorkerCtrl) return;
                  const ev = __filterAndPatchGameMsg(e);
                  if (!ev) return;
                  return fn.call(this, ev);
                });
              } else {
                __onmessageDesc.set.call(self, fn);
              }
            },
          });
        }

        __origImportScripts(__ptBaseUrl);
      })();
    `;
  }

  function postToTrackedWorkers(action, payload) {
    for (const worker of trackedWorkers) {
      try {
        worker.postMessage({ __agTasWorkerCtrl: true, action, payload });
      } catch (_) {
        trackedWorkers.delete(worker);
      }
    }
  }

  // Wrap window.Worker zodat physics/simulation workers onze timing-shim krijgen
  if (typeof orig.Worker === 'function') {
    const WrappedWorker = function (scriptURL, options) {
      const urlStr = typeof scriptURL === 'string' ? scriptURL : String(scriptURL);
      const isModule = options && options.type === 'module';
      const isBlobOrData = /^(blob:|data:)/i.test(urlStr);

      if (!isModule && !isBlobOrData) {
        try {
          const resolved = new URL(urlStr, window.location.href).href;
          const shimCode = buildWorkerShimCode(resolved);
          const blob = new Blob([shimCode], { type: 'application/javascript' });
          const blobUrl = URL.createObjectURL(blob);
          const worker = new orig.Worker(blobUrl, options);
          trackedWorkers.add(worker);

          // Onderschep PolyTrack simulation_worker Init / CreateCar / UpdateResult
          if (/simulation_worker/i.test(urlStr)) {
            simCapture.workerUrl = resolved;
            const origWorkerPost = worker.postMessage.bind(worker);
            let workerIsRealtime = false;

            worker.postMessage = function (msg, transfer) {
              try {
                if (msg && !msg.__agTasWorkerCtrl && typeof msg.messageType === 'number') {
                  if (msg.messageType === 0 && msg.trackParts && msg.carCollisionShapeVertices) {
                    // MessageType.Init
                    workerIsRealtime = Boolean(msg.isRealtime);
                    if (workerIsRealtime) trackedRealtimeWorkers.add(worker);
                    simCapture.initPayload = {
                      version: msg.version,
                      carMassOffset: msg.carMassOffset,
                      carCollisionShapeVertices: new Float32Array(msg.carCollisionShapeVertices),
                      trackParts: msg.trackParts.map((p) => ({
                        id: p.id,
                        vertices: new Float32Array(p.vertices),
                        detector: p.detector
                          ? {
                              type: p.detector.type,
                              center: Array.from(p.detector.center),
                              size: Array.from(p.detector.size),
                            }
                          : null,
                        startOffset: p.startOffset ? Array.from(p.startOffset) : null,
                      })),
                    };
                    simCapture.updatedAt = orig.perfNow();
                    notifySimCapture();
                  } else if (msg.messageType === 3 && msg.trackData && msg.mountainVertices) {
                    // MessageType.CreateCar
                    const newHash = hashTrackString(msg.trackData);
                    const trackChanged = newHash !== simCapture.trackHash;
                    simCapture.trackPayload = {
                      trackData: msg.trackData,
                      mountainVertices: new Float32Array(msg.mountainVertices),
                      mountainOffset: {
                        x: msg.mountainOffset.x,
                        y: msg.mountainOffset.y,
                        z: msg.mountainOffset.z,
                      },
                    };
                    simCapture.trackHash = newHash;
                    if (workerIsRealtime && msg.carRecording == null) {
                      finalizeActiveHumanLap(true);
                      if (trackChanged) {
                        simCapture.humanLaps.lastPartial = null;
                        simCapture.humanLaps.lastCompleted = null;
                        simCapture.humanLaps.bestCompleted = null;
                        emitHumanLapUpdate('trackChanged');
                      }
                      simCapture.playerCarId = msg.carId;
                      simCapture.liveCarState = null;
                    } else if (typeof msg.carRecording === 'string' && msg.carRecording.length > 10) {
                      // Ghost of bekeken replay -> passief opnemen als optionele leaderboard-basis
                      addCapturedRecording({
                        id: null,
                        nickname: `Ghost #${simCapture.leaderboard.recordings.length + 1}`,
                        frames: 0,
                        recording: msg.carRecording,
                        source: 'ghost',
                      });
                      emitLeaderboardUpdate();
                    }
                    simCapture.updatedAt = orig.perfNow();
                    if (trackChanged || (workerIsRealtime && msg.carRecording == null)) {
                      notifySimCapture();
                    }
                  }
                }
              } catch (capErr) {
                console.warn('[PolyTrack TAS] Worker capture error:', capErr);
              }
              return origWorkerPost(msg, transfer);
            };

            // Passieve listener op live player carState ALLEEN vanuit de realtime simulation_worker
            worker.addEventListener('message', (ev) => {
              if (!workerIsRealtime) return;
              const d = ev.data;
              if (!d || d.messageType !== 10 || !Array.isArray(d.carStateBuffers) || d.carStateBuffers.length === 0) {
                return;
              }
              // Verwerk alle speler-frames in volgorde voor exacte 1000Hz basisronde-opname
              let lastPlayerState = null;
              for (let idx = 0; idx < d.carStateBuffers.length; idx++) {
                const parsed = parseCarStateBuffer(d.carStateBuffers[idx]);
                if (!parsed) continue;
                if (simCapture.playerCarId === null || parsed.carId === simCapture.playerCarId) {
                  recordHumanPhysicsFrame(parsed);
                  lastPlayerState = parsed;
                }
              }
              if (lastPlayerState) {
                simCapture.liveCarState = lastPlayerState;
              }
            });
          }

          // Synchroniseer direct huidige klok-status
          worker.postMessage({
            __agTasWorkerCtrl: true,
            action: 'fullSync',
            payload: {
              timeScale: clockState.timeScale,
              paused: clockState.paused,
              fixedFps: clockState.fixedFps,
              blockUploads: fairPlayState.blockUploads,
            },
          });

          const origTerminate = worker.terminate.bind(worker);
          worker.terminate = function () {
            trackedWorkers.delete(worker);
            trackedRealtimeWorkers.delete(worker);
            URL.revokeObjectURL(blobUrl);
            return origTerminate();
          };

          return worker;
        } catch (err) {
          console.warn('[PolyTrack TAS] Worker wrap fallback:', err);
        }
      }

      return new orig.Worker(scriptURL, options);
    };

    WrappedWorker.prototype = orig.Worker.prototype;
    Object.setPrototypeOf(WrappedWorker, orig.Worker);
    window.Worker = WrappedWorker;
  }

  // =========================================================================
  // 2. MAIN THREAD VIRTUAL CLOCK & rAF
  // =========================================================================
  function updateVirtualClock() {
    const now = orig.perfNow();
    const realDelta = now - lastRealPerf;
    lastRealPerf = now;

    if (!clockState.paused) {
      virtualPerf += realDelta * clockState.timeScale;
      clockState.virtualElapsedMs = virtualPerf - startVirtualPerf;
    }
    return virtualPerf;
  }

  performance.now = function () {
    return updateVirtualClock();
  };

  Date.now = function () {
    return Math.floor(updateVirtualClock() + dateOffset);
  };

  window.requestAnimationFrame = function (cb) {
    const id = nextRafId++;
    pendingCallbacks.set(id, cb);
    return id;
  };

  window.cancelAnimationFrame = function (id) {
    pendingCallbacks.delete(id);
  };

  function notifyState() {
    for (const fn of stateListeners) {
      try {
        fn(clockState);
      } catch (e) {
        console.error('[PolyTrack TAS] State listener error:', e);
      }
    }
  }

  function broadcastToIframes(action, payload) {
    if (!isTopFrame) return;
    const frames = document.querySelectorAll('iframe');
    for (const iframe of frames) {
      try {
        iframe.contentWindow?.postMessage(
          { __agTasSync: true, action, payload },
          '*'
        );
      } catch (_) {}
    }
  }

  function sendToLane(laneId, action, payload) {
    if (!isTopFrame) return false;
    let win = laneWindows.get(laneId);
    if (!win) {
      const iframe = document.getElementById(`pt-lane-iframe-${laneId}`);
      if (iframe && iframe.contentWindow) {
        win = iframe.contentWindow;
        laneWindows.set(laneId, win);
      }
    }
    if (!win) return false;
    try {
      win.postMessage({ __agTasSync: true, laneId, action, payload }, '*');
      return true;
    } catch (_) {
      laneWindows.delete(laneId);
      return false;
    }
  }

  function clearLaneRegistry() {
    laneWindows.clear();
    laneTelemetries.clear();
  }

  function dispatchSyntheticKeyLocally(evData) {
    const target = document.querySelector('canvas') || document.activeElement || window;
    const init = {
      key: evData.key,
      code: evData.code,
      keyCode: evData.keyCode || 0,
      which: evData.keyCode || 0,
      bubbles: true,
      cancelable: true,
    };
    const event = new KeyboardEvent(evData.type, init);
    event._isTasSynthetic = true;
    window.dispatchEvent(event);
    document.dispatchEvent(event);
    if (target && target !== window && target !== document) {
      target.dispatchEvent(event);
    }
  }

  function setTimeScale(val, fromSync = false) {
    updateVirtualClock();
    const clamped = Math.max(0.05, Math.min(3.0, Number(val) || 1.0));
    clockState.timeScale = Math.round(clamped * 100) / 100;
    postToTrackedWorkers('setTimeScale', clockState.timeScale);
    if (!fromSync) {
      broadcastToIframes('setTimeScale', clockState.timeScale);
    }
    notifyState();
  }

  function setPaused(paused, fromSync = false) {
    updateVirtualClock();
    clockState.paused = Boolean(paused);
    lastRealPerf = orig.perfNow();
    postToTrackedWorkers('setPaused', clockState.paused);
    if (!fromSync) {
      broadcastToIframes('setPaused', clockState.paused);
    }
    notifyState();
  }

  function togglePause() {
    setPaused(!clockState.paused);
  }

  function stepFrames(count = 1, fromSync = false) {
    const steps = Math.max(1, Math.floor(count));
    if (!clockState.paused) {
      clockState.paused = true;
      postToTrackedWorkers('setPaused', true);
    }
    clockState.stepFramesRemaining += steps;
    postToTrackedWorkers('stepFrames', steps);
    if (!fromSync) {
      broadcastToIframes('stepFrames', steps);
    }
    notifyState();
  }

  function setFixedFps(fps, fromSync = false) {
    clockState.fixedFps = Math.max(15, Math.min(240, Number(fps) || 60));
    postToTrackedWorkers('setFixedFps', clockState.fixedFps);
    if (!fromSync) {
      broadcastToIframes('setFixedFps', clockState.fixedFps);
    }
    notifyState();
  }

  function dispatchSyntheticKey(evData, fromSync = false) {
    dispatchSyntheticKeyLocally(evData);
    if (!fromSync) {
      broadcastToIframes('syntheticKey', evData);
    }
  }

  // PolyTrack gebruikt KeyT / Backspace voor volledige Start-Reset (KeyR is alleen checkpoint!)
  function resetCarToStart(fromSync = false) {
    const evDown = { type: 'keydown', code: 'KeyT', key: 't', keyCode: 84 };
    const evUp = { type: 'keyup', code: 'KeyT', key: 't', keyCode: 84 };
    dispatchSyntheticKey(evDown, fromSync);
    orig.setTimeout(() => dispatchSyntheticKey(evUp, fromSync), 65);
  }

  function resetCarToCheckpoint(fromSync = false) {
    const evDown = { type: 'keydown', code: 'KeyR', key: 'r', keyCode: 82 };
    const evUp = { type: 'keyup', code: 'KeyR', key: 'r', keyCode: 82 };
    dispatchSyntheticKey(evDown, fromSync);
    orig.setTimeout(() => dispatchSyntheticKey(evUp, fromSync), 65);
  }

  // Exacte 1000Hz bit-voor-bit playback rechtstreeks in PolyTrack's realtime physics worker!
  function playExactRecording(carRecording, fromSync = false) {
    if (!carRecording || typeof carRecording !== 'string') return false;
    if (trackedRealtimeWorkers.size > 0) {
      for (const worker of trackedRealtimeWorkers) {
        try {
          worker.postMessage({
            __agTasWorkerCtrl: true,
            action: 'armExactPlayback',
            payload: carRecording,
          });
        } catch (_) {
          trackedRealtimeWorkers.delete(worker);
        }
      }
      resetCarToStart(true);
      orig.setTimeout(() => {
        dispatchSyntheticKeyLocally({ type: 'keydown', code: 'KeyW', key: 'w', keyCode: 87 });
        orig.setTimeout(() => {
          dispatchSyntheticKeyLocally({ type: 'keyup', code: 'KeyW', key: 'w', keyCode: 87 });
        }, 70);
      }, 160);
      return true;
    }
    if (!fromSync && isTopFrame) {
      broadcastToIframes('playExactRecording', carRecording);
      return true;
    }
    return false;
  }

  function stopExactPlayback(fromSync = false) {
    for (const worker of trackedRealtimeWorkers) {
      try {
        worker.postMessage({ __agTasWorkerCtrl: true, action: 'cancelExactPlayback' });
      } catch (_) {}
    }
    if (!fromSync && isTopFrame) {
      broadcastToIframes('stopExactPlayback', null);
    }
  }

  function setBlockLeaderboardUploads(enabled, fromSync = false) {
    fairPlayState.blockUploads = Boolean(enabled);
    if (!fromSync && isTopFrame) {
      broadcastToIframes('setBlockLeaderboardUploads', fairPlayState.blockUploads);
    }
    notifyState();
  }

  // Haal Top-N OPENBARE leaderboard recordings op (werkt op zowel polytrack-game.com als kodub.com!)
  const pendingLbFetches = new Map();
  let nextLbReqId = 1;

  async function fetchLeaderboardRecordingsLocal(count = 5) {
    const lb = simCapture.leaderboard;
    const limit = Math.max(1, Math.min(10, count || 5));

    // 1. Zorg altijd dat we de OPENBARE wereld-top (skip=0) hebben als trackId bekend is
    if (lb.trackId && lb.entries.length < limit) {
      await refreshPublicLeaderboardEntriesLocal();
    }

    // 2. Haal de exacte 1000Hz recordings van de Top-N openbare spelers op
    if (lb.entries.length > 0) {
      const topEntries = lb.entries.slice(0, limit);
      const ids = topEntries.map((e) => e.id).filter((id) => typeof id === 'number');
      if (ids.length > 0) {
        const base = getLbBaseUrl();
        const url = `${base}recordings?version=${encodeURIComponent(lb.version)}&ids=${ids.join(',')}`;
        const resp = await fetch(url);
        if (resp.ok) {
          const arr = await resp.json();
          if (Array.isArray(arr)) {
            arr.forEach((rec, idx) => {
              if (!rec || typeof rec.recording !== 'string') return;
              const entry = topEntries[idx];
              addCapturedRecording({
                id: entry?.id ?? null,
                nickname: entry?.nickname || `WR #${idx + 1}`,
                frames: Number(rec.frames) || entry?.frames || 0,
                recording: rec.recording,
                source: 'leaderboard',
              });
            });
            emitLeaderboardUpdate();
          }
        }
      }
    }

    return getLeaderboardSummary();
  }

  function fetchLeaderboardRecordings(count = 5) {
    // Draai ALTIJD in het frame dat de game / workers host (voorkomt verkeerde origin bij top-frame vs game-iframe!)
    const isGameHost = trackedRealtimeWorkers.size > 0 || !isTopFrame;
    if (isGameHost) {
      return fetchLeaderboardRecordingsLocal(count);
    }
    return new Promise((resolve, reject) => {
      const reqId = nextLbReqId++;
      const timer = orig.setTimeout(() => {
        if (pendingLbFetches.has(reqId)) {
          pendingLbFetches.delete(reqId);
          resolve(getLeaderboardSummary());
        }
      }, 7000);
      pendingLbFetches.set(reqId, (summary, err) => {
        orig.clearTimeout(timer);
        if (err) reject(new Error(err));
        else resolve(summary);
      });
      broadcastToIframes('fetchLeaderboardRecordings', { reqId, count });
    });
  }

  window.addEventListener('message', (e) => {
    const data = e.data;
    if (!data || !data.__agTasSync) return;

    if (!isTopFrame) {
      // Als het bericht voor een specifieke lane is bedoeld, negeer andere lanes
      if (data.laneId !== undefined && data.laneId !== null && data.laneId !== myLaneId) {
        return;
      }
      // Als dit een AI-arena lane is, negeer globale syntheticKey (alleen lane-specifieke keys)
      if (myLaneId !== null && data.action === 'syntheticKey' && data.laneId !== myLaneId) {
        return;
      }
      switch (data.action) {
        case 'setTimeScale':
          setTimeScale(data.payload, true);
          break;
        case 'setPaused':
          setPaused(data.payload, true);
          break;
        case 'stepFrames':
          stepFrames(data.payload, true);
          break;
        case 'setFixedFps':
          setFixedFps(data.payload, true);
          break;
        case 'syntheticKey':
          dispatchSyntheticKey(data.payload, true);
          break;
        case 'resetToStart':
          resetCarToStart(true);
          break;
        case 'resetToCheckpoint':
          resetCarToCheckpoint(true);
          break;
        case 'playExactRecording':
          playExactRecording(data.payload, true);
          break;
        case 'stopExactPlayback':
          stopExactPlayback(true);
          break;
        case 'setBlockLeaderboardUploads':
          setBlockLeaderboardUploads(data.payload, true);
          break;
        case 'fetchLeaderboardRecordings':
          fetchLeaderboardRecordingsLocal(data.payload?.count || 5).then(
            (summary) => {
              try {
                window.top.postMessage(
                  { __agTasSync: true, action: 'leaderboardFetchReply', reqId: data.payload?.reqId, payload: summary },
                  '*'
                );
              } catch (_) {}
            },
            (err) => {
              try {
                window.top.postMessage(
                  { __agTasSync: true, action: 'leaderboardFetchReply', reqId: data.payload?.reqId, error: String(err?.message || err) },
                  '*'
                );
              } catch (_) {}
            }
          );
          break;
        case 'fullSync':
          setTimeScale(data.payload.timeScale, true);
          setPaused(data.payload.paused, true);
          setFixedFps(data.payload.fixedFps, true);
          if (typeof data.payload.blockUploads === 'boolean') {
            setBlockLeaderboardUploads(data.payload.blockUploads, true);
          }
          break;
      }
    } else if (data.action === 'iframeReady') {
      if (data.laneId !== undefined && data.laneId !== null && e.source) {
        laneWindows.set(data.laneId, e.source);
      }
      try {
        e.source?.postMessage(
          {
            __agTasSync: true,
            laneId: data.laneId,
            action: 'fullSync',
            payload: {
              timeScale: clockState.timeScale,
              paused: clockState.paused,
              fixedFps: clockState.fixedFps,
              blockUploads: fairPlayState.blockUploads,
            },
          },
          '*'
        );
        window.__TASAntigravity?.dababyMod?.broadcastSyncToIframes?.();
      } catch (_) {}
    } else if (data.action === 'iframeKeyEvent') {
      window.dispatchEvent(
        new CustomEvent('ag-tas-iframe-key', { detail: data.payload })
      );
    } else if (data.action === 'telemetry') {
      if (data.laneId !== undefined && data.laneId !== null) {
        laneTelemetries.set(data.laneId, data.payload);
      } else {
        applyTelemetry(data.payload);
      }
    } else if (data.action === 'simMeta') {
      latestTelemetry.simReady = Boolean(data.payload?.ready);
      latestTelemetry.trackHash = data.payload?.trackHash || latestTelemetry.trackHash;
      for (const fn of simCaptureListeners) {
        try {
          fn(data.payload, simCapture);
        } catch (_) {}
      }
    } else if (data.action === 'humanLap' && data.payload) {
      simCapture.humanLaps.bestCompleted = data.payload.bestCompleted || null;
      simCapture.humanLaps.lastCompleted = data.payload.lastCompleted || null;
      simCapture.humanLaps.lastPartial = data.payload.lastPartial || null;
      for (const fn of humanLapListeners) {
        try {
          fn(data.payload);
        } catch (_) {}
      }
    } else if (data.action === 'leaderboardMeta' && data.payload) {
      simCapture.leaderboard.apiOrigin = data.payload.apiOrigin || simCapture.leaderboard.apiOrigin;
      simCapture.leaderboard.apiBase = data.payload.apiBase || simCapture.leaderboard.apiBase;
      simCapture.leaderboard.version = data.payload.version || simCapture.leaderboard.version;
      simCapture.leaderboard.trackId = data.payload.trackId || simCapture.leaderboard.trackId;
      simCapture.leaderboard.entries = data.payload.topEntries || [];
      simCapture.leaderboard.recordings = data.payload.recordings || [];
      for (const fn of leaderboardListeners) {
        try {
          fn(data.payload);
        } catch (_) {}
      }
    } else if (data.action === 'leaderboardFetchReply' && data.reqId) {
      const cb = pendingLbFetches.get(data.reqId);
      if (cb) {
        pendingLbFetches.delete(data.reqId);
        cb(data.payload, data.error);
      }
    }
  });

  // Periodieke DOM telemetrie uitlezen (in iframe -> doorsturen naar top, anders direct toepassen)
  orig.setInterval(() => {
    const t = readLocalGameTelemetry();
    if (!t) return;
    if (isTopFrame) {
      applyTelemetry(t);
    } else {
      try {
        window.top.postMessage(
          { __agTasSync: true, laneId: myLaneId, action: 'telemetry', payload: t },
          '*'
        );
      } catch (_) {}
    }
  }, 33);

  if (!isTopFrame) {
    try {
      window.top.postMessage({ __agTasSync: true, laneId: myLaneId, action: 'iframeReady' }, '*');
    } catch (_) {}

    // Arena-lanes moeten niet de hoofd-HUD of gebruiker-toetsen vervuilen
    if (myLaneId === null) {
      const forwardKey = (e) => {
        if (e._isTasSynthetic) return;
        try {
          window.top.postMessage(
            {
              __agTasSync: true,
              action: 'iframeKeyEvent',
              payload: {
                type: e.type,
                key: e.key,
                code: e.code,
                keyCode: e.keyCode,
                repeat: e.repeat,
              },
            },
            '*'
          );
        } catch (_) {}
      };
      window.addEventListener('keydown', forwardKey, true);
      window.addEventListener('keyup', forwardKey, true);
    }
  }

  function masterLoop(realTimestamp) {
    orig.rAF(masterLoop);

    fpsTimestamps.push(realTimestamp);
    while (fpsTimestamps.length > 0 && fpsTimestamps[0] <= realTimestamp - 1000) {
      fpsTimestamps.shift();
    }
    clockState.fps = fpsTimestamps.length;

    let shouldRunFrame = false;

    if (!clockState.paused) {
      updateVirtualClock();
      shouldRunFrame = true;
    } else if (clockState.stepFramesRemaining > 0) {
      lastRealPerf = orig.perfNow();
      const stepMs = 1000 / clockState.fixedFps;
      virtualPerf += stepMs;
      clockState.virtualElapsedMs = virtualPerf - startVirtualPerf;
      clockState.stepFramesRemaining--;
      shouldRunFrame = true;
    } else {
      lastRealPerf = orig.perfNow();
    }

    if (shouldRunFrame) {
      clockState.frameCount++;

      for (const fn of frameListeners) {
        try {
          fn(clockState.frameCount, virtualPerf);
        } catch (err) {
          console.error('[PolyTrack TAS] Frame listener error:', err);
        }
      }

      const callbacks = Array.from(pendingCallbacks.values());
      pendingCallbacks.clear();

      for (const cb of callbacks) {
        try {
          cb(virtualPerf);
        } catch (err) {
          console.error('[PolyTrack TAS] rAF callback error:', err);
        }
      }
    }
  }

  orig.rAF(masterLoop);

  window.__TASAntigravity = {
    clockInitialized: true,
    isTopFrame,
    orig,
    parseCarStateBuffer,
    simCapture,
    cameraState,
    clock: {
      state: clockState,
      getVirtualNow: () => virtualPerf,
      getTrackedWorkersCount: () => trackedWorkers.size,
      setTimeScale,
      setPaused,
      togglePause,
      stepFrames,
      setFixedFps,
      dispatchSyntheticKey,
      resetCarToStart,
      resetCarToCheckpoint,
      playExactRecording,
      stopExactPlayback,
      setBlockLeaderboardUploads,
      getFairPlayState: () => ({ ...fairPlayState }),
      onFrame: (fn) => frameListeners.add(fn),
      onStateChange: (fn) => stateListeners.add(fn),
      onTelemetry: (fn) => telemetryListeners.add(fn),
      onSimCapture: (fn) => simCaptureListeners.add(fn),
      onHumanLap: (fn) => humanLapListeners.add(fn),
      onLeaderboard: (fn) => leaderboardListeners.add(fn),
      getLeaderboardSummary,
      fetchLeaderboardRecordings,
      getHumanLaps: () => ({
        bestCompleted: cloneLapSnapshot(simCapture.humanLaps.bestCompleted),
        lastCompleted: cloneLapSnapshot(simCapture.humanLaps.lastCompleted),
        lastPartial: cloneLapSnapshot(simCapture.humanLaps.lastPartial),
        active: cloneLapSnapshot(simCapture.humanLaps.active),
      }),
      getTelemetry: () => latestTelemetry,
      sendToLane,
      getLaneTelemetry: (laneId) => laneTelemetries.get(laneId) || null,
      clearLaneRegistry,
    },
  };
})();
