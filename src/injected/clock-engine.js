(function () {
  'use strict';

  if (window.__PolyTrackTAS && window.__PolyTrackTAS.clockInitialized) return;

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
  const laneWindows = new Map(); // laneId -> Window
  const laneTelemetries = new Map(); // laneId -> telemetry object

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

    if (!timerEl && !speedEl && !cpEl) return null;

    const timerText = timerEl ? timerEl.textContent.trim() : '00:00.000';
    const timerMs = parseTimerText(timerText);
    const speedMatch = speedEl ? (speedEl.textContent || '').match(/(\d+)/) : null;
    const speedKmh = speedMatch ? parseInt(speedMatch[1], 10) : 0;

    let cpCurrent = 0;
    let cpTotal = 0;
    if (cpEl) {
      const m = (cpEl.textContent || '').match(/(\d+)\s*\/\s*(\d+)/);
      if (m) {
        cpCurrent = parseInt(m[1], 10);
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

        function __handleCtrl(data) {
          if (!data || !data.__ptTasWorkerCtrl) return false;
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
          }
          return true;
        }

        __origAddEventListener('message', function (e) {
          if (__handleCtrl(e.data)) {
            e.stopImmediatePropagation();
          }
        });

        self.addEventListener = function (type, listener, options) {
          if (type === 'message' && typeof listener === 'function') {
            const wrapped = function (e) {
              if (e.data && e.data.__ptTasWorkerCtrl) return;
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
                  if (e.data && e.data.__ptTasWorkerCtrl) return;
                  return fn.call(this, e);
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
        worker.postMessage({ __ptTasWorkerCtrl: true, action, payload });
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

          // Synchroniseer direct huidige klok-status
          worker.postMessage({
            __ptTasWorkerCtrl: true,
            action: 'fullSync',
            payload: {
              timeScale: clockState.timeScale,
              paused: clockState.paused,
              fixedFps: clockState.fixedFps,
            },
          });

          const origTerminate = worker.terminate.bind(worker);
          worker.terminate = function () {
            trackedWorkers.delete(worker);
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
          { __ptTasSync: true, action, payload },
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
      win.postMessage({ __ptTasSync: true, laneId, action, payload }, '*');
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

  window.addEventListener('message', (e) => {
    const data = e.data;
    if (!data || !data.__ptTasSync) return;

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
        case 'fullSync':
          setTimeScale(data.payload.timeScale, true);
          setPaused(data.payload.paused, true);
          setFixedFps(data.payload.fixedFps, true);
          break;
      }
    } else if (data.action === 'iframeReady') {
      if (data.laneId !== undefined && data.laneId !== null && e.source) {
        laneWindows.set(data.laneId, e.source);
      }
      try {
        e.source?.postMessage(
          {
            __ptTasSync: true,
            laneId: data.laneId,
            action: 'fullSync',
            payload: {
              timeScale: clockState.timeScale,
              paused: clockState.paused,
              fixedFps: clockState.fixedFps,
            },
          },
          '*'
        );
      } catch (_) {}
    } else if (data.action === 'iframeKeyEvent') {
      window.dispatchEvent(
        new CustomEvent('pt-tas-iframe-key', { detail: data.payload })
      );
    } else if (data.action === 'telemetry') {
      if (data.laneId !== undefined && data.laneId !== null) {
        laneTelemetries.set(data.laneId, data.payload);
      } else {
        applyTelemetry(data.payload);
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
          { __ptTasSync: true, laneId: myLaneId, action: 'telemetry', payload: t },
          '*'
        );
      } catch (_) {}
    }
  }, 50);

  if (!isTopFrame) {
    try {
      window.top.postMessage({ __ptTasSync: true, laneId: myLaneId, action: 'iframeReady' }, '*');
    } catch (_) {}

    // Arena-lanes moeten niet de hoofd-HUD of gebruiker-toetsen vervuilen
    if (myLaneId === null) {
      const forwardKey = (e) => {
        if (e._isTasSynthetic) return;
        try {
          window.top.postMessage(
            {
              __ptTasSync: true,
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

  window.__PolyTrackTAS = {
    clockInitialized: true,
    isTopFrame,
    orig,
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
      onFrame: (fn) => frameListeners.add(fn),
      onStateChange: (fn) => stateListeners.add(fn),
      onTelemetry: (fn) => telemetryListeners.add(fn),
      getTelemetry: () => latestTelemetry,
      sendToLane,
      getLaneTelemetry: (laneId) => laneTelemetries.get(laneId) || null,
      clearLaneRegistry,
    },
  };
})();
