(function () {
  'use strict';

  const ns = window.__TASAntigravity;
  if (!ns || !ns.isTopFrame || ns.evolverInitialized) return;

  const { clock, core, orig, physicsPool, nnEngine } = ns;

  const STEP_MS = 50; // 50ms per policy-stap voor frontier-leren vanaf 0 (20 Hz)

  const config = {
    aiMode: 'hybrid', // 'nn' | 'precision' | 'hybrid'
    populationSize: 30,
    workerCount: Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 4) - 1)),
    eliteCount: 4, // Behouden als config-compat; learner gebruikt Strict Champion + NES
    mutationRate: 0.14,
    horizonSec: 8.0,
    maxHorizonSec: 120.0,
    autoExtendHorizon: true,
    stuckSpeedThreshold: 10,
    stuckTimeoutMs: 1100,
    launchGraceMs: 1500,
    autoRespawnLive: false,
    showSwarm3d: true,
    useLeaderboardSeed: false, // Optioneel: train op bestaande leaderboard-runs (niet verplicht)
    pacePruning: true,         // Slimme vroege afkap van trage bots voor hogere bots/sec
    ecoMode: false,            // Nacht/Eco-modus: GPU 3D pauzeren + zuinige CPU-workers + koelpauze
    ecoDelayMs: 260,
    autoLearnNewData: true,    // Continual Learning: neem altijd nieuwe Champions & eigen rondes op in NN-dataset
  };

  const state = {
    running: false,
    simReady: false,
    trackHash: '',
    trackName: '',
    generation: 0,
    completedBots: 0,
    crashedCount: 0,
    oobCount: 0,
    botsPerSec: 0,
    population: [],
    bestEver: null,      // Strict Monotonic Champion (wordt NOOIT slechter!)
    baselineMs: null,    // Finishtijd van Gen 1 basisronde (om exacte tijdwinst te meten)
    baselineFitness: 0,
    improvementMs: 0,    // Hoeveel ms sneller dan de basisronde
    learningMode: 'nn-closed-loop', // 'nn-closed-loop' | 'precision-1000hz' | 'frontier-nes'
    learningNote: 'Klaar om te leren (18-Sensor Neuraal Netwerk + 1000Hz WR-tuner)',
    nnStats: {
      arch: '18→24→16→3 (907w)',
      sigma: 0.14,
      gradNorm: 0,
      pretrained: false,
      imitationInfo: '',
      hasTrackGeom: false,
      datasetSamples: 0,
      datasetRuns: 0,
    },
    stagnationGens: 0,
    winCountLastGen: 0,
    history: [],
    seedLap: null, // { source, label, finished, finishMs, durationMs, maxCp, genes, rawTransitions, archiveRuns }
    humanLaps: { bestCompleted: null, lastCompleted: null, lastPartial: null },
    leaderboard: { entriesCount: 0, recordingsCount: 0, topEntries: [], recordings: [] },
    heatmap: {
      enabled: true,
      refLabel: '',
      refFinishMs: null,
      refPath3d: null, // [{ t, x, y, z, v, cp }]
      refStartPos: null,
      points: [],      // [{ t, x, y, z, rx, rz, deltaMs, lossRateMs, speedDiff, heat }]
      hotspots: [],    // Top 3 tijdverlies-zones: [{ tStart, tEnd, lossMs, speedDiff, x, y, z, rx, rz }]
      totalDeltaMs: 0,
    },
    statusText: 'Open een track in PolyTrack om op 1 map te trainen',
  };

  // Interne zelf-lerende state (wordt bijgewerkt op basis van echte WASM-feedback)
  const learner = {
    // Voor 1000Hz Precision Corner/Segment Learner:
    // corners: [{ id, startIdx, endIdx, tStart, tEnd, sigma, momentum, attempts, wins, gainScore, lastWinGen }]
    corners: [],
    archive: [], // Top 4 structureel verschillende snelle lijnen (voorkomt lokaal plateau!)
    pendingCombinedTransitions: null,
    pendingSectorSpliceTransitions: null,
    pendingSectorSpliceWarped: null,
    bestCpSplits: [], // bestCpSplits[cpIdx] = { timeMs, transitions }

    // Voor Frontier Continuous NES Policy Learner (vanaf 0 zonder basisronde):
    // continuous policy: steerMean[], throttleMean[], steerVel[], throttleVel[], stepSigma[]
    steerMean: [],
    throttleMean: [],
    steerVel: [],
    throttleVel: [],
    stepSigma: [],
    pendingNesPolicyCandidate: null,
  };

  const listeners = new Set();
  let runToken = 0;
  let nnSession = nnEngine ? nnEngine.createSession() : null;
  let nnDataset = nnEngine ? nnEngine.createDataset() : null;
  let agMapElites = ns.agBrains ? ns.agBrains.createMapElites(3, 3) : null;
  let nnFinishedStagnation = 0;
  let hybridHandedOffToNn = false;
  let preEcoBackup = null;
  let lastAutoIngestAt = 0;
  let autoIngestBusy = false;
  const swarmLoopState = {
    startRealMs: orig.perfNow(),
    maxDurationMs: 6000,
  };

  function emit(topic = 'all') {
    for (const fn of listeners) {
      try {
        fn(topic, state, config);
      } catch (e) {
        console.error('[PolyTrack AI Evolver] Listener error:', e);
      }
    }
  }

  const CHAMP_STORAGE_KEY = 'ag_ai_champions_v3';

  function loadSavedChampionsMap() {
    try {
      const raw = localStorage.getItem(CHAMP_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  function persistChampionForTrack(trackHash, champ, trackName) {
    if (!trackHash || !champ || !champ.rawTransitions || champ.rawTransitions.length === 0) return;
    try {
      const all = loadSavedChampionsMap();
      all[trackHash] = {
        trackName: trackName || '',
        finished: Boolean(champ.finished),
        finishMs: champ.finishMs ?? null,
        maxCp: champ.maxCp || 0,
        usefulDist: champ.usefulDist || 0,
        durationMs: champ.finishMs || champ.survivedMs || 8000,
        rawTransitions: champ.rawTransitions,
        nnWeights: nnEngine && nnSession && nnSession.bestFitness > 0
          ? nnEngine.serializeWeights(nnSession.bestWeights)
          : all[trackHash]?.nnWeights || null,
        savedAt: Date.now(),
      };
      // Bewaar max 15 tracks zodat localStorage licht blijft
      const keys = Object.keys(all);
      if (keys.length > 15) {
        keys.sort((a, b) => (all[b].savedAt || 0) - (all[a].savedAt || 0));
        for (const k of keys.slice(15)) delete all[k];
      }
      localStorage.setItem(CHAMP_STORAGE_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  const NN_DATASET_STORAGE_KEY = 'ag_ai_nn_dataset_v3';

  function loadSavedDatasetsMap() {
    try {
      const raw = localStorage.getItem(NN_DATASET_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function syncDatasetStats() {
    if (!nnDataset) return;
    state.nnStats.datasetSamples = nnDataset.totalSamples || 0;
    state.nnStats.datasetRuns = Array.isArray(nnDataset.runs) ? nnDataset.runs.length : 0;
  }

  function persistDatasetForTrack(trackHash) {
    if (!trackHash || !nnEngine || !nnDataset) return;
    const packed = nnEngine.serializeDataset(nnDataset, 850);
    if (!packed) return;
    const all = loadSavedDatasetsMap();
    all[trackHash] = {
      savedAt: Date.now(),
      dataset: packed,
    };
    const keys = Object.keys(all);
    if (keys.length > 8) {
      keys.sort((a, b) => (all[b].savedAt || 0) - (all[a].savedAt || 0));
      for (const k of keys.slice(8)) delete all[k];
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        localStorage.setItem(NN_DATASET_STORAGE_KEY, JSON.stringify(all));
        return;
      } catch (_) {
        // QuotaExceeded -> verwijder oudste andere track uit dataset-opslag en probeer opnieuw
        const rem = Object.keys(all).filter((k) => k !== trackHash);
        if (rem.length === 0) return;
        rem.sort((a, b) => (all[a].savedAt || 0) - (all[b].savedAt || 0));
        delete all[rem[0]];
      }
    }
  }

  function persistNnWeightsForTrack(trackHash) {
    if (!trackHash || !nnEngine || !nnSession) return;
    try {
      const all = loadSavedChampionsMap();
      const prev = all[trackHash] || {};
      all[trackHash] = {
        ...prev,
        trackName: state.trackName || prev.trackName || '',
        nnWeights: nnEngine.serializeWeights(nnSession.bestWeights),
        savedAt: Date.now(),
      };
      localStorage.setItem(CHAMP_STORAGE_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  // Niet-blokkerende achtergrond-opname van nieuwe trainingsdata (Champion of eigen ronde) in de Replay Buffer
  async function ingestRecordingIntoDataset(carRecording, runInfo, opts = {}) {
    if (!nnEngine || !nnSession || !nnDataset || !carRecording) return 0;
    if (opts.background && (autoIngestBusy || orig.perfNow() - lastAutoIngestAt < 4500)) return 0;
    if (opts.background) {
      autoIngestBusy = true;
      lastAutoIngestAt = orig.perfNow();
    }
    try {
      const { summary, samples } = await physicsPool.collectImitationSamples(carRecording, 45000);
      if (!samples || samples.length < 15) return 0;
      const added = nnEngine.addRunSamplesToDataset(
        nnDataset,
        {
          ...runInfo,
          finishMs: runInfo?.finishMs ?? (summary?.finished ? summary.finishMs : null),
        },
        samples
      );
      syncDatasetStats();
      if (state.trackHash) persistDatasetForTrack(state.trackHash);

      // Continual Backpropagation consolidatie over de HELE Replay Buffer (oude + nieuwe data samen!)
      if (added > 0 && opts.consolidate) {
        const flat = nnEngine.getFlatDatasetSamples(nnDataset);
        if (flat.length >= 20) {
          const baseW = nnSession.bestWeights || nnSession.mean;
          const res = nnEngine.trainImitation(baseW, flat, {
            epochs: opts.epochs || (state.running ? 36 : 95),
            lr: opts.lr || (state.running ? 0.005 : 0.009),
          });
          nnSession.mean = new Float32Array(res.weights);
          if (!state.running || !opts.meanOnlyWhileRunning) {
            nnSession.bestWeights = new Float32Array(res.weights);
            nnSession.bestFitness = -1;
          }
          nnSession.pretrained = true;
          nnSession.lastLoss = res.loss;
          nnSession.lastAccuracy = res.accuracy;
          state.nnStats.pretrained = true;
          state.nnStats.imitationInfo = `📚 ${nnDataset.totalSamples} frames (${nnDataset.runs.length} runs) • ${res.accuracy}% match (loss ${res.loss})`;
          if (state.trackHash) persistNnWeightsForTrack(state.trackHash);
          emit('seed');
        }
      }
      return added;
    } catch (_) {
      return 0;
    } finally {
      if (opts.background) autoIngestBusy = false;
    }
  }

  function handleTrackSwitched(prevHash, newHash, newName) {
    // 1. Sla huidige Champion + NN-dataset op voor de oude map en stop lopende evolutie
    if (prevHash && state.bestEver) {
      persistChampionForTrack(prevHash, state.bestEver, state.trackName);
    }
    if (prevHash && nnDataset && nnDataset.totalSamples > 0) {
      persistDatasetForTrack(prevHash);
    }
    if (state.running) {
      stopEvolution();
    } else {
      physicsPool?.cancelAll();
    }

    // 2. Wis oude 3D swarm, heatmap en learner-geheugen zodat nieuwe map 100% schoon start!
    physicsPool?.sendSwarmCommand({ action: 'clear' });
    physicsPool?.sendSwarmCommand({ action: 'setHeatmap', value: null });
    resetLearnerMemory();
    state.seedLap = null;
    state.heatmap.refLabel = '';
    state.heatmap.refFinishMs = null;
    state.heatmap.refPath3d = null;
    state.heatmap.refStartPos = null;
    state.heatmap.points = [];
    state.heatmap.hotspots = [];
    state.heatmap.totalDeltaMs = 0;
    config.horizonSec = 8.0;

    // 3. Check of we op deze nieuwe map eerder al een AI-Champion of Neuraal Netwerk hadden opgeslagen!
    const saved = newHash ? loadSavedChampionsMap()[newHash] : null;
    if (nnEngine) {
      const restoredW = saved?.nnWeights ? nnEngine.deserializeWeights(saved.nnWeights) : null;
      nnSession = nnEngine.createSession(restoredW);
      const savedDsEntry = newHash ? loadSavedDatasetsMap()[newHash] : null;
      nnDataset = savedDsEntry?.dataset
        ? nnEngine.deserializeDataset(savedDsEntry.dataset)
        : nnEngine.createDataset();
      syncDatasetStats();

      if (restoredW) {
        nnSession.sigma = 0.08;
        state.nnStats.imitationInfo = nnDataset.totalSamples > 0
          ? `📚 Hersteld: ${nnDataset.totalSamples} frames (${nnDataset.runs.length} runs)`
          : 'Opgeslagen NN-gewichten hersteld';
      } else if (nnDataset.totalSamples > 0) {
        state.nnStats.imitationInfo = `📚 Dataset hersteld: ${nnDataset.totalSamples} frames (${nnDataset.runs.length} runs)`;
      } else {
        state.nnStats.imitationInfo = '';
      }
      state.nnStats.sigma = nnSession.sigma;
      state.nnStats.pretrained = Boolean(restoredW);
    }
    nnFinishedStagnation = 0;
    hybridHandedOffToNn = false;

    if (saved && Array.isArray(saved.rawTransitions) && saved.rawTransitions.length > 0) {
      const dur = Math.max(1500, saved.durationMs || 8000);
      const timeTxt = saved.finished && saved.finishMs
        ? `${(saved.finishMs / 1000).toFixed(3)}s`
        : `CP ${saved.maxCp || 0} / ${saved.usefulDist || 0}m`;
      state.seedLap = {
        source: 'saved',
        label: `Opgeslagen AI (${timeTxt})`,
        finished: Boolean(saved.finished),
        finishMs: saved.finishMs ?? null,
        durationMs: dur,
        maxCp: saved.maxCp || 0,
        usedReset: false,
        genes: transitionsToGenes(saved.rawTransitions, dur),
        rawTransitions: sanitizeTransitions(saved.rawTransitions),
      };
      config.horizonSec = Math.min(config.maxHorizonSec, Math.max(4.0, Math.ceil((dur + 1800) / 500) * 0.5));
      state.learningNote = `Vorige AI-voortgang op ${newName || 'deze map'} hersteld (${timeTxt})!`;
    } else {
      state.learningNote = `Nieuwe map gedetecteerd (${newName || 'track'}) — klaar om te leren!`;
    }
  }

  // Luister naar track/physics-capture updates vanuit het game-frame (Multi-Map ondersteuning!)
  clock.onSimCapture((meta) => {
    const wasReady = state.simReady;
    const prevHash = state.trackHash;
    state.simReady = Boolean(meta?.ready);
    if (meta?.trackName) {
      state.trackName = meta.trackName;
    }
    const newHash = meta?.trackHash || state.trackHash;
    const switched = Boolean(newHash && prevHash && newHash !== prevHash);

    if (switched) {
      handleTrackSwitched(prevHash, newHash, meta?.trackName || '');
    } else if (newHash && !prevHash) {
      // Eerste keer map geladen in deze sessie: laad eventuele eerder opgeslagen AI-Champion
      handleTrackSwitched('', newHash, meta?.trackName || '');
    }
    state.trackHash = newHash;

    if (state.simReady && (!wasReady || switched)) {
      const nameTag = state.trackName ? `${state.trackName}` : 'Track klaar';
      state.statusText = `${nameTag} (${config.populationSize} bots, ${config.workerCount} workers)`;
      emit('simReady');
    }
  });

  // Luister naar zelf gereden rondes vanuit clock-engine (automatische opname)
  clock.onHumanLap((payload) => {
    if (!payload) return;
    state.humanLaps = {
      bestCompleted: payload.bestCompleted || null,
      lastCompleted: payload.lastCompleted || null,
      lastPartial: payload.lastPartial || null,
    };

    if (payload.reason === 'trackChanged') {
      state.seedLap = null;
      emit('humanLap');
      return;
    }

    if (payload.reason === 'finished' && payload.lastCompleted) {
      const bestHuman = payload.bestCompleted || payload.lastCompleted;
      if (!state.running && state.generation === 0) {
        applyHumanLapAsSeed(bestHuman);
      } else {
        emit('humanLap');
      }
      // Continual Learning: neem elke nieuw gereden ronde automatisch op in de NN-dataset!
      if (config.autoLearnNewData && bestHuman && Array.isArray(bestHuman.transitions) && bestHuman.transitions.length > 0) {
        physicsPool.encodeTransitionsToRecording(bestHuman.transitions).then((rec) => {
          ingestRecordingIntoDataset(
            rec,
            {
              key: `human_${bestHuman.finishMs || Date.now()}`,
              label: `Jouw ronde (${((bestHuman.finishMs || bestHuman.durationMs) / 1000).toFixed(2)}s)`,
              source: 'human',
              priority: 3,
              finishMs: bestHuman.finishMs ?? null,
            },
            { background: true, consolidate: true, meanOnlyWhileRunning: true }
          );
        }).catch(() => {});
      }
    } else {
      emit('humanLap');
    }
  });

  // Passieve leaderboard / ghost updates ontvangen vanuit clock-engine
  if (typeof clock.onLeaderboard === 'function') {
    clock.onLeaderboard((summary) => {
      if (!summary) return;
      state.leaderboard = summary;
      emit('leaderboard');
    });
    const initLb = clock.getLeaderboardSummary?.();
    if (initLb) state.leaderboard = initLb;
  }

  if (physicsPool && physicsPool.hasLocalSim()) {
    state.simReady = true;
    state.trackHash = ns.simCapture?.trackHash || '';
    state.statusText = `Track klaar (${config.populationSize} bots op 1 map, ${config.workerCount} WASM workers)`;
  }

  // =========================================================================
  // 1. LIVE AUTO-RESPAWN BIJ CRASH (OPTIONEEL, STANDAARD UIT)
  // =========================================================================
  const liveCrashTracker = {
    anchorPos: null,
    anchorFrame: 0,
    lastWheelFrame: 0,
    flippedSince: -1,
    lastRespawnRealMs: 0,
    lastCarFrame: -1,
  };

  function resetLiveCrashTracker() {
    liveCrashTracker.anchorPos = null;
    liveCrashTracker.anchorFrame = 0;
    liveCrashTracker.lastWheelFrame = 0;
    liveCrashTracker.flippedSince = -1;
    liveCrashTracker.lastCarFrame = -1;
  }

  orig.setInterval(() => {
    if (!config.autoRespawnLive) return;
    if (clock.state.paused || core.state.recording) return;

    const tel = clock.getTelemetry();
    const cs = tel?.carState;
    if (!cs || !cs.hasStarted || cs.finishFrames !== null) {
      resetLiveCrashTracker();
      return;
    }

    if (cs.frames < liveCrashTracker.lastCarFrame || cs.frames < 100) {
      resetLiveCrashTracker();
      liveCrashTracker.anchorPos = { ...cs.position };
      liveCrashTracker.anchorFrame = cs.frames;
      liveCrashTracker.lastWheelFrame = cs.frames;
      liveCrashTracker.lastCarFrame = cs.frames;
      return;
    }
    liveCrashTracker.lastCarFrame = cs.frames;

    if (!liveCrashTracker.anchorPos) {
      liveCrashTracker.anchorPos = { ...cs.position };
      liveCrashTracker.anchorFrame = cs.frames;
      liveCrashTracker.lastWheelFrame = cs.frames;
    }

    if (cs.wheelContactCount > 0) {
      liveCrashTracker.lastWheelFrame = cs.frames;
    }

    const nowReal = orig.perfNow();
    if (nowReal - liveCrashTracker.lastRespawnRealMs < 1500) return;

    let shouldRespawn = false;

    if (
      cs.position.y < -12 ||
      (cs.position.y < 0.5 && cs.wheelContactCount === 0 && cs.frames - liveCrashTracker.lastWheelFrame >= 2400)
    ) {
      shouldRespawn = true;
    }

    if (!shouldRespawn && cs.upY < -0.25 && cs.wheelContactCount === 0 && cs.speedKmh < 35) {
      if (liveCrashTracker.flippedSince < 0) liveCrashTracker.flippedSince = cs.frames;
      else if (cs.frames - liveCrashTracker.flippedSince >= 1400) shouldRespawn = true;
    } else {
      liveCrashTracker.flippedSince = -1;
    }

    if (!shouldRespawn && cs.frames > 2200) {
      const moved = Math.hypot(
        cs.position.x - liveCrashTracker.anchorPos.x,
        cs.position.y - liveCrashTracker.anchorPos.y,
        cs.position.z - liveCrashTracker.anchorPos.z
      );
      if (moved >= 1.5) {
        liveCrashTracker.anchorPos = { ...cs.position };
        liveCrashTracker.anchorFrame = cs.frames;
      } else if (cs.frames - liveCrashTracker.anchorFrame >= 1600 && cs.speedKmh < 6) {
        shouldRespawn = true;
      }
    }

    if (shouldRespawn) {
      liveCrashTracker.lastRespawnRealMs = nowReal;
      resetLiveCrashTracker();
      if (core.state.playing) core.stopPlayback();
      clock.resetCarToStart();
    }
  }, 80);

  // =========================================================================
  // 2. DATA-CONVERSIE TUSSEN GENES, 1000Hz TRANSITIONS EN TAS EVENTS
  // =========================================================================
  function sanitizeTransitions(transitions) {
    if (!Array.isArray(transitions) || transitions.length === 0) return [];
    const sorted = transitions
      .map((t) => ({ frame: Math.max(0, Math.round(Number(t.frame) || 0)), bits: (t.bits | 0) & 15 }))
      .sort((a, b) => a.frame - b.frame);

    const out = [];
    for (const item of sorted) {
      if (out.length > 0 && out[out.length - 1].frame === item.frame) {
        out[out.length - 1].bits = item.bits;
      } else if (out.length === 0 || out[out.length - 1].bits !== item.bits) {
        out.push(item);
      }
    }
    return out;
  }

  function genesToTransitions(genes, stepMs = STEP_MS) {
    const out = [];
    let prevBits = -1;
    for (let i = 0; i < genes.length; i++) {
      const g = genes[i];
      const up = g.throttle === 1 || g.throttle === 2;
      const down = g.throttle === -1 || g.throttle === 2;
      const right = g.steer === 1;
      const left = g.steer === -1;
      const bits = (up ? 1 : 0) | (right ? 2 : 0) | (down ? 4 : 0) | (left ? 8 : 0);
      if (bits !== prevBits) {
        out.push({ frame: Math.round(i * stepMs), bits });
        prevBits = bits;
      }
    }
    return sanitizeTransitions(out);
  }

  function transitionsToGenes(transitions, durationMs) {
    const safeDur = Math.max(1500, Math.min(config.maxHorizonSec * 1000, durationMs || 6000));
    const geneCount = Math.max(10, Math.ceil(safeDur / STEP_MS));
    const genes = new Array(geneCount);

    let ptr = 0;
    let curBits = 0;
    for (let i = 0; i < geneCount; i++) {
      const sampleT = i * STEP_MS + STEP_MS * 0.5;
      while (ptr < transitions.length && transitions[ptr].frame <= sampleT) {
        curBits = transitions[ptr].bits;
        ptr++;
      }
      const up = !!(curBits & 1);
      const right = !!(curBits & 2);
      const down = !!(curBits & 4);
      const left = !!(curBits & 8);
      const throttle = up && down ? 2 : up ? 1 : down ? -1 : 0;
      const steer = left && !right ? -1 : right && !left ? 1 : 0;
      genes[i] = { steer, throttle };
    }
    return genes;
  }

  function tasEventsToTransitions(events) {
    if (!Array.isArray(events) || events.length === 0) return null;
    const fps = clock.state.fixedFps || 60;
    const sorted = [...events].sort((a, b) => a.frame - b.frame);
    const pressed = new Set();
    const out = [];
    let maxMs = 0;
    for (const ev of sorted) {
      const ms = Math.max(0, Math.round((ev.frame / fps) * 1000));
      if (ms > maxMs) maxMs = ms;
      if (ev.type === 'keydown') pressed.add(ev.code);
      else pressed.delete(ev.code);
      const up = pressed.has('KeyW') || pressed.has('ArrowUp');
      const down = pressed.has('KeyS') || pressed.has('ArrowDown');
      const left = pressed.has('KeyA') || pressed.has('ArrowLeft');
      const right = pressed.has('KeyD') || pressed.has('ArrowRight');
      const bits = (up ? 1 : 0) | (right ? 2 : 0) | (down ? 4 : 0) | (left ? 8 : 0);
      out.push({ frame: ms, bits });
    }
    return {
      transitions: sanitizeTransitions(out),
      durationMs: Math.max(2000, maxMs + 500),
    };
  }

  function makeCandidate({ genes, rawTransitions, meta = null }) {
    return {
      id: 'b_' + Math.random().toString(36).slice(2, 8),
      genes: genes || [],
      rawTransitions: rawTransitions ? sanitizeTransitions(rawTransitions) : null,
      meta, // Beschrijft exact welke leermutatie dit is (voor NES gradient + momentum!)
      fitness: 0,
      usefulDist: 0,
      netDist: 0,
      avgSpeedKmh: 0,
      maxSpeedKmh: 0,
      maxCp: 0,
      cpTimes: [],
      cpSpeeds: [],
      finished: false,
      finishMs: null,
      survivedMs: 0,
      crashTimeMs: null,
      reason: '',
      path: [],
    };
  }

  function cloneCandidate(c) {
    return makeCandidate({
      genes: c.genes ? c.genes.map((x) => ({ steer: x.steer, throttle: x.throttle })) : [],
      rawTransitions: c.rawTransitions ? c.rawTransitions.map((t) => ({ frame: t.frame, bits: t.bits })) : null,
      meta: null,
    });
  }

  function genomeToTasEvents(genome) {
    const events = [];
    const fps = clock.state.fixedFps || 60;
    const transitions =
      genome.rawTransitions && genome.rawTransitions.length > 0
        ? genome.rawTransitions
        : genesToTransitions(genome.genes || [], STEP_MS);

    let prevBits = 0;
    const chans = [
      { bit: 1, code: 'KeyW', key: 'w', keyCode: 87 },
      { bit: 2, code: 'KeyD', key: 'd', keyCode: 68 },
      { bit: 4, code: 'KeyS', key: 's', keyCode: 83 },
      { bit: 8, code: 'KeyA', key: 'a', keyCode: 65 },
    ];
    for (const tr of transitions) {
      const frame = Math.max(0, Math.round((tr.frame / 1000) * fps));
      const b = tr.bits | 0;
      for (const ch of chans) {
        const wasOn = !!(prevBits & ch.bit);
        const nowOn = !!(b & ch.bit);
        if (wasOn !== nowOn) {
          events.push({ frame, type: nowOn ? 'keydown' : 'keyup', code: ch.code, key: ch.key, keyCode: ch.keyCode });
        }
      }
      prevBits = b;
    }
    return events;
  }

  // =========================================================================
  // 3. FITNESS & COMPARE (STRICT MONOTONIC + 3D OOB-BEVEILIGD!)
  // =========================================================================
  function computeFitness(summary) {
    if (!summary) return 0;
    if (summary.finished && summary.finishMs && summary.finishMs > 500) {
      // Snelste finishtijd wint ALTIJD (1ms sneller = +100 fitness)
      return Math.round(10000000 + Math.max(0, 120000 - summary.finishMs) * 100);
    }

    const isOob = summary.reason === 'oob';
    const isCrashReason =
      summary.reason === 'crashed' ||
      summary.reason === 'fell' ||
      summary.reason === 'flipped' ||
      isOob;
    const penalty =
      (isOob ? 14000 : 0) +
      (summary.reason === 'fell' ? 5500 : 0) +
      (summary.reason === 'flipped' ? 4500 : 0) +
      (summary.reason === 'crashed' ? 4500 : 0) +
      (summary.heavyHits || 0) * 320 +
      Math.min(10000, (summary.offTrackMs || 0) * 4);

    // Overlevingsbonus: een bot die afremt en netjes heel blijft wint van een vol-gas muur-slammer!
    const survivalBonus = !isCrashReason && summary.reason === 'horizon' ? 3500 : 0;

    // Beloon snellere tussentijden bij checkpoints ook als de run nog niet gefinisht is!
    let cpSpeedBonus = 0;
    if (Array.isArray(summary.cpTimes) && summary.cpTimes.length > 0) {
      const lastCpTime = summary.cpTimes[summary.cpTimes.length - 1];
      cpSpeedBonus = Math.max(0, 60000 - lastCpTime) * 0.45;
    }

    // Echte 3D track-geometrie actief: beloon ALLEEN voortgang richting volgende checkpoint + op de baan blijven!
    // Out-of-bounds bots kunnen NOOIT meer meters of snelheid farmen!
    if (summary.hasTrackGeom) {
      const cpProgScore = Math.min(75000, Math.max(0, summary.cpProgress || 0) * 320);
      const onTrackBonus = isOob ? 0 : Math.min(12000, (summary.onTrackDist || 0) * 8);
      const speedBonus = isOob ? 0 : (summary.avgOnTrackSpeedKmh || 0) * 14;
      return Math.max(
        0,
        Math.round(
          (summary.maxCp || 0) * 100000 +
          cpProgScore +
          cpSpeedBonus +
          onTrackBonus +
          speedBonus +
          survivalBonus -
          penalty
        )
      );
    }

    return Math.max(
      0,
      Math.round(
        (summary.maxCp || 0) * 100000 +
        cpSpeedBonus +
        survivalBonus +
        (isOob ? 0 : (summary.netDistFromStart || 0) * 35 + (summary.avgSpeedKmh || 0) * 16) -
        penalty
      )
    );
  }

  // =========================================================================
  // 4. SELF-LEARNING ENGINE A: 1000Hz PRECISION CORNER / GRADIENT LEARNER
  //    (Gebruikt bij eigen basisronde, WR Pastebin, of na 1e finish!)
  // =========================================================================
  function buildCornerGroups(transitions, prevCorners = []) {
    // Groepeer 1000Hz transities in logische stuur-/rem-actieblokken (bochten & micro-tap clusters)
    if (!transitions || transitions.length === 0) return [];
    const groups = [];
    let i = 1; // index 0 is meestal start t=0 (gas aan)
    while (i < transitions.length) {
      let endIdx = i;
      // Micro-tap PWM clusters (zoals 1500,wa / 1502,w / 1503,wa) horen samen in één bocht-blok
      while (
        endIdx + 1 < transitions.length &&
        transitions[endIdx + 1].frame - transitions[endIdx].frame <= 18
      ) {
        endIdx++;
      }
      // Als dit een stuur- of rem-start is gevolgd door de release binnen 1600ms, koppel ze als bocht-segment
      const tStart = transitions[i].frame;
      const tEnd = transitions[endIdx].frame;
      const bitsStart = transitions[i].bits;
      const isBrakeOrCoast = (bitsStart & 4) !== 0 || (bitsStart & 1) === 0;

      // Behoud geleerde sigma & momentum van dichtstbijzijnde vorige bocht binnen 250ms
      let inherited = null;
      let bestDt = 250;
      for (const pc of prevCorners) {
        const dt = Math.abs(pc.tStart - tStart);
        if (dt < bestDt) {
          bestDt = dt;
          inherited = pc;
        }
      }

      groups.push({
        id: groups.length,
        startIdx: i,
        endIdx,
        tStart,
        tEnd,
        isBrakeOrCoast,
        sigma: inherited ? inherited.sigma : 32, // adaptieve stapgrootte in ms
        momentum: inherited ? inherited.momentum : 0, // geleerde richting (+ of - ms)
        durSigma: inherited ? inherited.durSigma : 28,
        durMomentum: inherited ? inherited.durMomentum : 0,
        attempts: inherited ? inherited.attempts : 0,
        wins: inherited ? inherited.wins : 0,
        gainScore: inherited ? inherited.gainScore : (isBrakeOrCoast ? 1.4 : 1.0),
        lastWinGen: inherited ? inherited.lastWinGen : 0,
      });

      i = endIdx + 1;
    }
    return groups;
  }

  // =========================================================================
  // 4A. TIME-LOSS HEATMAP ENGINE (CHAMPION VS. LEADERBOARD GHOST)
  // =========================================================================
  function heatToRgb(heat) {
    const h = Math.max(0, Math.min(1, heat));
    if (h < 0.5) {
      const k = h * 2;
      const r = Math.round(34 + (250 - 34) * k);
      const g = Math.round(197 + (204 - 197) * k);
      const b = Math.round(94 + (21 - 94) * k);
      return `rgb(${r},${g},${b})`;
    }
    const k = (h - 0.5) * 2;
    const r = Math.round(250 + (239 - 250) * k);
    const g = Math.round(204 + (68 - 204) * k);
    const b = Math.round(21 + (68 - 21) * k);
    return `rgb(${r},${g},${b})`;
  }

  function recomputeTimeLossHeatmap() {
    const hm = state.heatmap;
    const ref = hm.refPath3d;
    const champ = state.bestEver;
    const champPath = champ?.path3d;
    if (!ref || ref.length < 4 || !champPath || champPath.length < 4) {
      hm.points = [];
      hm.hotspots = [];
      hm.totalDeltaMs = 0;
      physicsPool?.sendSwarmCommand({ action: 'setHeatmap', value: null });
      return;
    }

    const startX = champ.startPos?.x ?? champPath[0].x;
    const startZ = champ.startPos?.z ?? champPath[0].z;

    // 1. Monotone 3D ruimtelijke matching langs de baan (voorkomt verwarring bij kruisingen/loops)
    let refCursor = 0;
    const rawMatched = [];
    for (let i = 0; i < champPath.length; i++) {
      const cp = champPath[i];
      const lo = Math.max(0, refCursor - 4);
      const hi = Math.min(ref.length - 1, refCursor + 32);
      let bestJ = refCursor;
      let bestDistSq = Infinity;
      for (let j = lo; j <= hi; j++) {
        const rp = ref[j];
        const dx = cp.x - rp.x;
        const dy = cp.y - rp.y;
        const dz = cp.z - rp.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestJ = j;
        }
      }
      refCursor = bestJ;
      const rq = ref[bestJ];
      rawMatched.push({
        t: cp.t,
        x: cp.x,
        y: cp.y,
        z: cp.z,
        rx: cp.x - startX,
        rz: cp.z - startZ,
        deltaMs: cp.t - rq.t,
        speedDiff: rq.v - cp.v,
        champV: cp.v,
        refV: rq.v,
      });
    }

    // 2. Smooth deltaMs (3-punts moving average) en bereken lokaal tijdverlies per segment
    const smoothDelta = rawMatched.map((_, idx) => {
      const a = rawMatched[Math.max(0, idx - 1)].deltaMs;
      const b = rawMatched[idx].deltaMs;
      const c = rawMatched[Math.min(rawMatched.length - 1, idx + 1)].deltaMs;
      return (a + b + c) / 3;
    });

    const points = [];
    let maxLossScore = 25;
    for (let i = 0; i < rawMatched.length; i++) {
      const m = rawMatched[i];
      const prevD = i > 0 ? smoothDelta[i - 1] : 0;
      const lossRateMs = Math.max(0, smoothDelta[i] - prevD);
      const speedPenalty = Math.max(0, m.speedDiff) * 0.65;
      const rawScore = lossRateMs + speedPenalty;
      if (rawScore > maxLossScore) maxLossScore = rawScore;
      points.push({
        ...m,
        deltaMs: Math.round(smoothDelta[i]),
        lossRateMs: Math.round(lossRateMs),
        rawScore,
        heat: 0,
      });
    }

    for (const p of points) {
      p.heat = Math.max(0, Math.min(1, p.rawScore / Math.max(30, maxLossScore)));
    }

    // 3. Groepeer aaneengesloten rode tijdverlies-zones tot Top 3 Hotspots
    const hotspots = [];
    let cur = null;
    for (let i = 1; i < points.length; i++) {
      const p = points[i];
      if (p.heat >= 0.42 && p.t >= 350) {
        if (!cur) {
          cur = {
            tStart: p.t,
            tEnd: p.t,
            lossMs: p.lossRateMs,
            maxSpeedDiff: p.speedDiff,
            peakHeat: p.heat,
            x: p.x, y: p.y, z: p.z,
            rx: p.rx, rz: p.rz,
          };
        } else {
          cur.tEnd = p.t;
          cur.lossMs += p.lossRateMs;
          if (p.speedDiff > cur.maxSpeedDiff) cur.maxSpeedDiff = p.speedDiff;
          if (p.heat > cur.peakHeat) {
            cur.peakHeat = p.heat;
            cur.x = p.x; cur.y = p.y; cur.z = p.z;
            cur.rx = p.rx; cur.rz = p.rz;
          }
        }
      } else if (cur) {
        hotspots.push(cur);
        cur = null;
      }
    }
    if (cur) hotspots.push(cur);

    hotspots.sort((a, b) => (b.lossMs + b.maxSpeedDiff * 2) - (a.lossMs + a.maxSpeedDiff * 2));
    hm.points = points;
    hm.hotspots = hotspots.slice(0, 3);
    hm.totalDeltaMs = points.length ? points[points.length - 1].deltaMs : 0;

    if (hm.enabled) {
      physicsPool?.sendSwarmCommand({
        action: 'setHeatmap',
        value: {
          refLabel: hm.refLabel,
          points: points.map((p) => ({ x: p.x, y: p.y, z: p.z, heat: p.heat })),
          hotspots: hm.hotspots.map((h) => ({
            tStart: h.tStart,
            lossMs: h.lossMs,
            speedDiff: Math.round(h.maxSpeedDiff),
            x: h.x, y: h.y, z: h.z,
          })),
        },
      });
    }
  }

  function getHeatmapPriorityAt(tMs) {
    const hotspots = state.heatmap?.hotspots;
    if (!hotspots || hotspots.length === 0) return 0;
    let boost = 0;
    for (let idx = 0; idx < hotspots.length; idx++) {
      const h = hotspots[idx];
      // Richt op de hotspot zelf én de 500ms ervóór (de bocht-ingang die het tijdverlies veroorzaakt!)
      if (tMs >= h.tStart - 550 && tMs <= h.tEnd + 150) {
        const rankWeight = idx === 0 ? 4.2 : idx === 1 ? 2.8 : 1.8;
        if (rankWeight > boost) boost = rankWeight;
      }
    }
    return boost;
  }

  function pickHeatmapOrRandomCorner(corners) {
    if (!corners || corners.length === 0) return null;
    const hotspots = state.heatmap?.hotspots;
    if (hotspots && hotspots.length > 0 && Math.random() < 0.72) {
      const h = hotspots[Math.random() < 0.65 ? 0 : Math.floor(Math.random() * hotspots.length)];
      const matching = corners.filter((c) => c.tStart >= h.tStart - 600 && c.tStart <= h.tEnd + 200);
      if (matching.length > 0) {
        return matching[Math.floor(Math.random() * matching.length)];
      }
    }
    return corners[Math.floor(Math.random() * corners.length)];
  }

  async function loadHeatmapReference() {
    state.statusText = 'Leaderboard Ghost ophalen voor Time-Loss Heatmap...';
    emit('heatmap');

    let summary;
    try {
      summary = await clock.fetchLeaderboardRecordings(3);
      if (summary) state.leaderboard = summary;
    } catch (err) {
      return { ok: false, error: 'Kon leaderboard ghost niet ophalen: ' + (err?.message || err) };
    }

    const recs = summary?.recordings || [];
    if (recs.length === 0) {
      return {
        ok: false,
        error: 'Nog geen leaderboard-ghost gevonden voor deze track. Open eerst het track-leaderboard of bekijk een ghost in PolyTrack!',
      };
    }

    const bestRec = recs[0];
    const targetFrames = Math.max(25000, (bestRec.frames || 25000) + 1500);
    const refSummary = await physicsPool.evaluateReferenceRecording(bestRec.recording, targetFrames);
    if (!refSummary || !refSummary.path3d || refSummary.path3d.length < 4) {
      return { ok: false, error: 'Kon de 3D-lijn van de Leaderboard Ghost niet simuleren (staat de track open?).' };
    }

    const timeMs = refSummary.finishMs || bestRec.frames || refSummary.survivedMs;
    state.heatmap.refLabel = `🏆 ${bestRec.nickname || 'WR #1'} (${(timeMs / 1000).toFixed(3)}s)`;
    state.heatmap.refFinishMs = timeMs;
    state.heatmap.refPath3d = refSummary.path3d;
    state.heatmap.refStartPos = refSummary.startPos || null;
    state.heatmap.enabled = true;

    recomputeTimeLossHeatmap();
    state.statusText = `Heatmap gekoppeld aan ${state.heatmap.refLabel}`;
    state.learningNote = `🔥 Heatmap actief vs ${state.heatmap.refLabel} — AI focust direct op rode tijdverlies-bochten!`;
    emit('heatmap');
    return { ok: true, label: state.heatmap.refLabel };
  }

  function setHeatmapEnabled(val) {
    state.heatmap.enabled = typeof val === 'boolean' ? val : !state.heatmap.enabled;
    if (!state.heatmap.enabled) {
      physicsPool?.sendSwarmCommand({ action: 'setHeatmap', value: null });
    } else {
      recomputeTimeLossHeatmap();
    }
    emit('heatmap');
  }

  function selectFocusCornersUCB(corners, count, currentGen) {
    if (!corners.length) return [];
    const totalAttempts = Math.max(1, corners.reduce((s, c) => s + c.attempts, 0));
    const scored = corners.map((c) => {
      const exploit = c.wins > 0 ? (c.gainScore / Math.max(1, c.attempts)) + 0.8 : c.gainScore * 0.2;
      const explore = Math.sqrt((1.6 * Math.log(totalAttempts + 2)) / (c.attempts + 1));
      const recency = c.lastWinGen >= currentGen - 2 && c.lastWinGen > 0 ? 1.2 : 0;
      const brakeBonus = c.isBrakeOrCoast ? 0.35 : 0;
      const heatmapBoost = getHeatmapPriorityAt(c.tStart);
      return { corner: c, score: exploit + explore + recency + brakeBonus + heatmapBoost + Math.random() * 0.15 };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.min(count, scored.length)).map((x) => x.corner);
  }

  function applyRippleAfter(arr, afterFrame, rippleMs) {
    if (!rippleMs) return arr;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i].frame > afterFrame) {
        arr[i].frame = Math.max(afterFrame + 1, Math.round(arr[i].frame + rippleMs));
      }
    }
    return arr;
  }

  function generatePwmTransitions(tStart, tEnd, throttleBits, steerBit, duty) {
    // Genereer echte 1000Hz PWM-stuurpulsen (zoals PolyTrack WR's: 1500,wa / 1502,w / 1503,wa)
    // Hiermee rijdt de auto vloeiende hoge-snelheidsbochten zonder gripverlies!
    const out = [];
    const span = tEnd - tStart;
    if (span < 12 || !steerBit) return out;
    const period = duty <= 0.4 || duty >= 0.65 ? 3 : 4;
    const onMs = Math.max(1, Math.min(period - 1, Math.round(period * duty)));
    const steeredBits = throttleBits | steerBit;

    for (let t = tStart; t < tEnd; t += period) {
      out.push({ frame: t, bits: steeredBits });
      const offT = t + onMs;
      if (offT < tEnd) {
        out.push({ frame: offT, bits: throttleBits });
      }
    }
    return out;
  }

  function applyCornerEdit(baseTransitions, edit) {
    const out = baseTransitions.map((t) => ({ frame: t.frame, bits: t.bits }));
    if (edit.kind === 'shift') {
      const endTimeBefore = out[Math.min(edit.endIdx, out.length - 1)]?.frame ?? 0;
      for (let idx = edit.startIdx; idx <= edit.endIdx && idx < out.length; idx++) {
        out[idx].frame = Math.max(1, Math.round(out[idx].frame + edit.deltaMs));
      }
      if (edit.shiftWithNext && edit.endIdx + 1 < out.length) {
        out[edit.endIdx + 1].frame = Math.max(1, Math.round(out[edit.endIdx + 1].frame + edit.deltaMs));
      }
      if (edit.rippleMs) {
        applyRippleAfter(out, Math.max(endTimeBefore, out[Math.min(edit.endIdx + 1, out.length - 1)]?.frame || endTimeBefore), edit.rippleMs);
      }
    } else if (edit.kind === 'duration') {
      const targetIdx = edit.endIdx + 1 < out.length ? edit.endIdx + 1 : edit.endIdx;
      if (targetIdx < out.length) {
        const minF = edit.startIdx < out.length ? out[edit.startIdx].frame + 5 : 5;
        const oldF = out[targetIdx].frame;
        out[targetIdx].frame = Math.max(minF, Math.round(oldF + edit.deltaMs));
        if (edit.rippleMs) {
          applyRippleAfter(out, oldF, edit.rippleMs);
        }
      }
    } else if (edit.kind === 'pwmConvert') {
      // Converteer een volledige 100%-stuuruitslag (of bestaand PWM-blok) naar vloeiende PWM-bocht!
      const sIdx = Math.min(edit.startIdx, out.length - 1);
      const eIdx = Math.min(edit.endIdx, out.length - 1);
      const nextIdx = eIdx + 1 < out.length ? eIdx + 1 : eIdx;
      const tStart = out[sIdx].frame;
      const tEnd = nextIdx > eIdx ? out[nextIdx].frame : tStart + 180;
      // Bepaal stuurrichting binnen dit blok
      let steerBit = 0;
      for (let k = sIdx; k <= eIdx; k++) {
        if (out[k].bits & 8) { steerBit = 8; break; }
        if (out[k].bits & 2) { steerBit = 2; break; }
      }
      if (steerBit && tEnd - tStart >= 24 && tEnd - tStart <= 2600) {
        const baseThrottleBits = (out[sIdx].bits & ~10) || 1; // behoud gas/rem (meestal W=1)
        const pwm = generatePwmTransitions(tStart, tEnd, baseThrottleBits, steerBit, edit.duty);
        const before = out.slice(0, sIdx);
        const after = out.slice(nextIdx);
        if (edit.rippleMs) {
          for (const a of after) a.frame = Math.max(tEnd + 1, Math.round(a.frame + edit.rippleMs));
        }
        return sanitizeTransitions([...before, ...pwm, ...after]);
      }
    } else if (edit.kind === 'pruneWobble') {
      // Verwijder korte stuurcorrectie/wobble of vervang door strak rechtdoor vol gas (W)!
      const sIdx = Math.min(edit.startIdx, out.length - 1);
      const eIdx = Math.min(edit.endIdx, out.length - 1);
      const endF = out[eIdx]?.frame ?? 0;
      if (edit.flattenToGas) {
        for (let k = sIdx; k <= eIdx; k++) {
          out[k].bits = 1; // puur vol gas W
        }
      } else {
        out.splice(sIdx, Math.max(1, eIdx - sIdx + 1));
      }
      if (edit.rippleMs) {
        applyRippleAfter(out, endF, edit.rippleMs);
      }
    } else if (edit.kind === 'brakeDrift') {
      // Injecteer korte brake-drift (W+S+stuur zoals "wsd") aan het begin van een scherpe bocht
      const sIdx = Math.min(edit.startIdx, out.length - 1);
      const t0 = out[sIdx].frame + (edit.offsetMs || 0);
      const dur = Math.max(35, Math.round(edit.durMs || 110));
      const baseBits = out[sIdx].bits;
      const steerBits = baseBits & 10;
      if (steerBits) {
        const driftBits = 1 | 4 | steerBits; // W + S + stuur
        out.push({ frame: Math.max(10, t0), bits: driftBits });
        out.push({ frame: Math.max(15, t0 + dur), bits: (baseBits | 1) & ~4 });
      }
    } else if (edit.kind === 'throttleCut') {
      const endF = out[Math.min(edit.endIdx, out.length - 1)]?.frame ?? 0;
      for (let idx = edit.startIdx; idx <= edit.endIdx && idx < out.length; idx++) {
        if (edit.mode === 'fullGas') {
          out[idx].bits = (out[idx].bits | 1) & ~4; // W aan, S uit
        } else {
          out[idx].bits = out[idx].bits | 1; // W erbij aan (brake-drift wsd)
        }
      }
      if (edit.rippleMs) applyRippleAfter(out, endF, edit.rippleMs);
    } else if (edit.kind === 'insertMicroSteer') {
      const t0 = Math.max(10, Math.round(edit.tMs));
      const t1 = t0 + Math.max(20, Math.round(edit.durMs));
      let baseBits = 1;
      for (let i = 0; i < out.length; i++) {
        if (out[i].frame <= t0) baseBits = out[i].bits;
        else break;
      }
      const steerBit = edit.steerDir < 0 ? 8 : 2;
      if (edit.duty && edit.duty < 0.95) {
        const pwm = generatePwmTransitions(t0, t1, (baseBits & ~10) || 1, steerBit, edit.duty);
        out.push(...pwm, { frame: t1, bits: baseBits });
      } else {
        const steeredBits = edit.steerDir < 0 ? (baseBits & ~2) | 8 : (baseBits & ~8) | 2;
        out.push({ frame: t0, bits: steeredBits });
        out.push({ frame: t1, bits: baseBits });
      }
    }
    return sanitizeTransitions(out);
  }

  function applyMultipleCornerEdits(baseTransitions, edits) {
    let cur = baseTransitions.map((t) => ({ frame: t.frame, bits: t.bits }));
    // Pas edits van laat naar vroeg toe zodat indices stabiel blijven bij splice/pwm
    const ordered = [...edits].sort((a, b) => (b.startIdx || 0) - (a.startIdx || 0));
    for (const edit of ordered) {
      cur = applyCornerEdit(cur, edit);
    }
    return sanitizeTransitions(cur);
  }

  function spliceSectorIntoChampion(champTrans, fasterSectorTrans, splitTimeMs, warpDeltaMs = 0) {
    // Neem alles vóór splitTimeMs van de snellere sector-bot,
    // en verschuif de rest van de Champion met -warpDeltaMs zodat hij exact op tijd instuurt voor de volgende bocht!
    const before = fasterSectorTrans.filter((t) => t.frame < splitTimeMs);
    const after = champTrans
      .filter((t) => t.frame >= splitTimeMs + Math.max(0, warpDeltaMs))
      .map((t) => ({ frame: Math.max(splitTimeMs, Math.round(t.frame - warpDeltaMs)), bits: t.bits }));
    return sanitizeTransitions([...before, ...after]);
  }

  function updateDiversityArchive(bot) {
    if (!bot || !bot.rawTransitions || !bot.finished || !bot.finishMs) return;
    if (state.bestEver?.finishMs && bot.finishMs > state.bestEver.finishMs * 1.045) return;

    // Bereken eenvoudige structuur-vingerafdruk om echt verschillende lijnen te bewaren
    const sig = bot.rawTransitions.length + '_' + Math.round((bot.cpTimes?.[0] || 0) / 80);
    const existingIdx = learner.archive.findIndex((a) => a.sig === sig);
    if (existingIdx >= 0) {
      if (bot.finishMs < learner.archive[existingIdx].finishMs) {
        learner.archive[existingIdx] = {
          sig,
          finishMs: bot.finishMs,
          rawTransitions: bot.rawTransitions.map((t) => ({ frame: t.frame, bits: t.bits })),
        };
      }
      return;
    }

    learner.archive.push({
      sig,
      finishMs: bot.finishMs,
      rawTransitions: bot.rawTransitions.map((t) => ({ frame: t.frame, bits: t.bits })),
    });
    learner.archive.sort((a, b) => a.finishMs - b.finishMs);
    if (learner.archive.length > 4) learner.archive.length = 4;
  }

  function buildPrecisionGeneration(champion, popSize) {
    const baseTrans = champion.rawTransitions;
    learner.corners = buildCornerGroups(baseTrans, learner.corners);
    const corners = learner.corners;
    const escapingPlateau = state.stagnationGens >= 3;

    const pop = [];

    // Bot #0: ALTIJD exact de huidige Champion (Strict Monotonic benchmark + 3D ★ BEST)
    pop.push(makeCandidate({
      genes: champion.genes,
      rawTransitions: baseTrans,
      meta: { role: 'champion' },
    }));

    // Bot #1: Gecombineerde Gradient + Momentum stap uit vorige generatie
    if (learner.pendingCombinedTransitions && pop.length < popSize) {
      pop.push(makeCandidate({
        genes: champion.genes,
        rawTransitions: learner.pendingCombinedTransitions,
        meta: { role: 'gradient-fusion' },
      }));
      learner.pendingCombinedTransitions = null;
    }

    // Bot #2 & #3: Snellere Checkpoint-Sector splice (met én zonder Time-Warp compensatie!)
    if (learner.pendingSectorSpliceWarped && pop.length < popSize) {
      pop.push(makeCandidate({
        genes: champion.genes,
        rawTransitions: learner.pendingSectorSpliceWarped,
        meta: { role: 'sector-splice-warp' },
      }));
      learner.pendingSectorSpliceWarped = null;
    }
    if (learner.pendingSectorSpliceTransitions && pop.length < popSize) {
      pop.push(makeCandidate({
        genes: champion.genes,
        rawTransitions: learner.pendingSectorSpliceTransitions,
        meta: { role: 'sector-splice' },
      }));
      learner.pendingSectorSpliceTransitions = null;
    }

    // Reserveer plekken voor WR-plateau-brekers (PWM sturen, ripple-shifts, wobble-pruning, brake-drift, archive)
    const macroSlots = escapingPlateau ? Math.min(12, Math.floor(popSize * 0.42)) : Math.min(7, Math.floor(popSize * 0.25));
    const pairBudget = Math.max(2, Math.floor((popSize - pop.length - macroSlots) / 2));
    const focusCorners = selectFocusCornersUCB(corners, Math.max(5, Math.ceil(pairBudget * 0.85)), state.generation);

    // A. ANTITHETISCHE (+δ / -δ) GRADIËNT-PAREN (met optionele ripple time-warp!)
    let pairId = 1;
    for (let p = 0; p < pairBudget && pop.length + 1 < popSize - macroSlots; p++) {
      if (focusCorners.length === 0) break;
      const corner = focusCorners[p % focusCorners.length];
      const probeType = p % 4;
      const mutScale = Math.max(0.25, Math.min(3.0, (config.mutationRate || 0.14) / 0.14));
      const scaleMult = (escapingPlateau ? 1.8 : 1.0) * mutScale;

      if (probeType === 0) {
        const mag = Math.max(2, Math.round(corner.sigma * scaleMult * (0.45 + Math.random() * 0.9)));
        const bias = Math.round(corner.momentum * 0.7);
        const shiftWithNext = corner.startIdx === corner.endIdx && Math.random() < 0.55;
        const useRipple = Math.random() < 0.45;
        const editPos = { kind: 'shift', cornerId: corner.id, startIdx: corner.startIdx, endIdx: corner.endIdx, deltaMs: bias + mag, shiftWithNext, rippleMs: useRipple ? Math.round((bias + mag) * 0.5) : 0 };
        const editNeg = { kind: 'shift', cornerId: corner.id, startIdx: corner.startIdx, endIdx: corner.endIdx, deltaMs: bias - mag, shiftWithNext, rippleMs: useRipple ? Math.round((bias - mag) * 0.5) : 0 };

        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, editPos),
          meta: { role: 'pair', pairId, sign: 1, edit: editPos, cornerId: corner.id },
        }));
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, editNeg),
          meta: { role: 'pair', pairId, sign: -1, edit: editNeg, cornerId: corner.id },
        }));
        pairId++;
      } else if (probeType === 1) {
        const mag = Math.max(2, Math.round(corner.durSigma * scaleMult * (0.45 + Math.random() * 0.9)));
        const bias = Math.round(corner.durMomentum * 0.7);
        const useRipple = Math.random() < 0.5;
        const editPos = { kind: 'duration', cornerId: corner.id, startIdx: corner.startIdx, endIdx: corner.endIdx, deltaMs: bias + mag, rippleMs: useRipple ? Math.round((bias + mag) * 0.45) : 0 };
        const editNeg = { kind: 'duration', cornerId: corner.id, startIdx: corner.startIdx, endIdx: corner.endIdx, deltaMs: bias - mag, rippleMs: useRipple ? Math.round((bias - mag) * 0.45) : 0 };

        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, editPos),
          meta: { role: 'pair', pairId, sign: 1, edit: editPos, cornerId: corner.id },
        }));
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, editNeg),
          meta: { role: 'pair', pairId, sign: -1, edit: editNeg, cornerId: corner.id },
        }));
        pairId++;
      } else if (probeType === 2) {
        // WR-techniek: PWM Partial Steering duty-cycle paar (bijv. 50% vs 75% stuuruitslag!)
        const dutyA = [0.33, 0.5, 0.67][Math.floor(Math.random() * 3)];
        const dutyB = Math.min(0.85, dutyA + 0.18);
        const rip = Math.random() < 0.5 ? -Math.round(10 + Math.random() * 30) : 0;
        const eA = { kind: 'pwmConvert', cornerId: corner.id, startIdx: corner.startIdx, endIdx: corner.endIdx, duty: dutyA, rippleMs: rip };
        const eB = { kind: 'pwmConvert', cornerId: corner.id, startIdx: corner.startIdx, endIdx: corner.endIdx, duty: dutyB, rippleMs: rip };
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, eA),
          meta: { role: 'pwm-probe', edit: eA, cornerId: corner.id },
        }));
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, eB),
          meta: { role: 'pwm-probe', edit: eB, cornerId: corner.id },
        }));
      } else if (corner.isBrakeOrCoast) {
        const rip = -Math.round(15 + Math.random() * 45);
        const e1 = { kind: 'throttleCut', cornerId: corner.id, startIdx: corner.startIdx, endIdx: corner.endIdx, mode: 'fullGas', rippleMs: rip };
        const e2 = { kind: 'throttleCut', cornerId: corner.id, startIdx: corner.startIdx, endIdx: corner.endIdx, mode: 'brakeDrift', rippleMs: 0 };
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, e1),
          meta: { role: 'throttle-probe', edit: e1, cornerId: corner.id },
        }));
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, e2),
          meta: { role: 'throttle-probe', edit: e2, cornerId: corner.id },
        }));
      } else {
        // Gekoppelde 2-bocht aanpassing (bocht k + bocht k+1 samen voor compleet andere bochtlijn!)
        const c2 = corners[(corner.id + 1) % corners.length] || corner;
        const d1 = Math.round((Math.random() < 0.5 ? -1 : 1) * Math.max(6, corner.sigma * scaleMult * 0.9));
        const d2 = Math.round((Math.random() < 0.5 ? -1 : 1) * Math.max(6, c2.sigma * scaleMult * 0.9));
        const e1 = { kind: 'shift', cornerId: corner.id, startIdx: corner.startIdx, endIdx: corner.endIdx, deltaMs: d1, shiftWithNext: true };
        const e2 = { kind: 'shift', cornerId: c2.id, startIdx: c2.startIdx, endIdx: c2.endIdx, deltaMs: d2, shiftWithNext: true };
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyMultipleCornerEdits(baseTrans, [e1, e2]),
          meta: { role: 'coupled-pair', edits: [e1, e2] },
        }));
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyMultipleCornerEdits(baseTrans, [{ ...e1, deltaMs: -d1 }, { ...e2, deltaMs: -d2 }]),
          meta: { role: 'coupled-pair', edits: [{ ...e1, deltaMs: -d1 }, { ...e2, deltaMs: -d2 }] },
        }));
      }
    }

    // B. ANTI-PLATEAU WR MACRO-OPERATOREN (Heatmap-gestuurd: richt zich 72% op rode tijdverlies-zones!)
    const maxDur = champion.finishMs || champion.survivedMs || (config.horizonSec * 1000);
    let macroIdx = 0;
    while (pop.length < popSize) {
      const pick = macroIdx++ % 5;
      const randCorner = pickHeatmapOrRandomCorner(corners);

      if (pick === 0 && randCorner) {
        // 1. Wobble Pruning: verwijder onnodige stuurcorrectie of druk plat naar vol gas + ripple!
        const edit = {
          kind: 'pruneWobble',
          cornerId: randCorner.id,
          startIdx: randCorner.startIdx,
          endIdx: randCorner.endIdx,
          flattenToGas: Math.random() < 0.5,
          rippleMs: -Math.round(10 + Math.random() * 40),
        };
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, edit),
          meta: { role: 'prune-wobble', edit, cornerId: randCorner.id },
        }));
      } else if (pick === 1 && randCorner) {
        // 2. Brake-Drift (wsd) injectie bij bocht-ingang
        const edit = {
          kind: 'brakeDrift',
          cornerId: randCorner.id,
          startIdx: randCorner.startIdx,
          offsetMs: Math.round((Math.random() - 0.3) * 120),
          durMs: Math.round(50 + Math.random() * 170),
        };
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, edit),
          meta: { role: 'brake-drift', edit, cornerId: randCorner.id },
        }));
      } else if (pick === 2 && learner.archive.length > 1) {
        // 3. Alternatieve snelle lijn uit de Diversity Archive muteren (ontsnapt uit lokaal plateau!)
        const alt = learner.archive[1 + Math.floor(Math.random() * (learner.archive.length - 1))];
        const altCorners = buildCornerGroups(alt.rawTransitions, []);
        const ac = altCorners.length ? altCorners[Math.floor(Math.random() * altCorners.length)] : null;
        const trans = ac
          ? applyCornerEdit(alt.rawTransitions, {
              kind: Math.random() < 0.5 ? 'shift' : 'pwmConvert',
              startIdx: ac.startIdx,
              endIdx: ac.endIdx,
              deltaMs: Math.round((Math.random() * 2 - 1) * 70),
              duty: 0.4 + Math.random() * 0.4,
              rippleMs: -Math.round(Math.random() * 30),
            })
          : alt.rawTransitions;
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: trans,
          meta: { role: 'archive-branch' },
        }));
      } else if (pick === 3 && randCorner) {
        // 4. Grote Ripple-Shift (vervroeg een hele bocht + alles erna met -30..-130ms!)
        const bigShift = -Math.round(25 + Math.random() * (escapingPlateau ? 120 : 60));
        const edit = {
          kind: 'shift',
          cornerId: randCorner.id,
          startIdx: randCorner.startIdx,
          endIdx: randCorner.endIdx,
          deltaMs: bigShift,
          shiftWithNext: true,
          rippleMs: Math.round(bigShift * 0.55),
        };
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, edit),
          meta: { role: 'big-ripple', edit, cornerId: randCorner.id },
        }));
      } else {
        // 5. Subtiele PWM-bochtlijn invoegen op een willekeurig punt in de baan
        const tMs = 250 + Math.random() * Math.max(500, maxDur - 550);
        const durMs = 60 + Math.random() * 240;
        const steerDir = Math.random() < 0.5 ? -1 : 1;
        const duty = [0.33, 0.5, 0.67, 1.0][Math.floor(Math.random() * 4)];
        const edit = { kind: 'insertMicroSteer', tMs, durMs, steerDir, duty };
        pop.push(makeCandidate({
          genes: champion.genes,
          rawTransitions: applyCornerEdit(baseTrans, edit),
          meta: { role: 'pwm-insert', edit },
        }));
      }
    }

    return pop;
  }

  function learnFromPrecisionGeneration(pop, champion) {
    const champFitness = champion.fitness;
    const champFinishMs = champion.finishMs;
    const corners = learner.corners;
    const byCornerId = new Map(corners.map((c) => [c.id, c]));

    // 1. Groepeer antithetische paren en bereken per bocht de echte gradiënt!
    const pairs = new Map();
    const winningEditsByCorner = new Map(); // cornerId -> best { edit, gainFit, gainMs }
    let bestCandidate = null;
    let wins = 0;

    for (let i = 1; i < pop.length; i++) {
      const b = pop[i];
      if (!bestCandidate || b.fitness > bestCandidate.fitness) {
        bestCandidate = b;
      }

      // Check of deze bot beter is dan de Champion!
      const isWin = b.fitness > champFitness;
      if (isWin) {
        wins++;
        if (b.meta?.edit && b.meta.cornerId !== undefined) {
          const prev = winningEditsByCorner.get(b.meta.cornerId);
          const gainFit = b.fitness - champFitness;
          if (!prev || gainFit > prev.gainFit) {
            winningEditsByCorner.set(b.meta.cornerId, {
              edit: b.meta.edit,
              gainFit,
              gainMs: champFinishMs && b.finishMs ? champFinishMs - b.finishMs : 0,
            });
          }
        }
      }

      // Update Diversity Archive met sterke alternatieve lijnen
      if (b.finished && b.finishMs) {
        updateDiversityArchive(b);
      }

      // Check of deze bot een snellere checkpoint-split had (zelfs als hij later fout ging!)
      if (Array.isArray(b.cpTimes) && b.cpTimes.length > 0 && b.rawTransitions) {
        for (let cpIdx = 0; cpIdx < b.cpTimes.length; cpIdx++) {
          const t = b.cpTimes[cpIdx];
          const champCpT = champion.cpTimes?.[cpIdx];
          const prevBest = learner.bestCpSplits[cpIdx];
          if (
            champCpT &&
            t < champCpT - 15 &&
            (!prevBest || t < prevBest.timeMs)
          ) {
            const savedMs = champCpT - t;
            learner.bestCpSplits[cpIdx] = { timeMs: t, transitions: b.rawTransitions };
            // 1. Time-Warped splice: verschuif alles NA de checkpoint met -savedMs zodat bocht k+1 niet crasht!
            learner.pendingSectorSpliceWarped = spliceSectorIntoChampion(
              champion.rawTransitions,
              b.rawTransitions,
              t + 30,
              savedMs
            );
            // 2. Zachte splice (70% time-warp)
            learner.pendingSectorSpliceTransitions = spliceSectorIntoChampion(
              champion.rawTransitions,
              b.rawTransitions,
              t + 30,
              Math.round(savedMs * 0.65)
            );
          }
        }
      }

      if (b.meta?.role === 'pair') {
        if (!pairs.has(b.meta.pairId)) pairs.set(b.meta.pairId, {});
        const entry = pairs.get(b.meta.pairId);
        if (b.meta.sign > 0) entry.pos = b;
        else entry.neg = b;
      }
    }

    // 2. Update per-bocht momentum, sigma (1/5e succesregel!) en gainScore uit gespiegelde paren
    let strongestNote = '';
    for (const pair of pairs.values()) {
      const pBot = pair.pos;
      const nBot = pair.neg;
      if (!pBot || !nBot) continue;
      const corner = byCornerId.get(pBot.meta.cornerId);
      if (!corner) continue;

      corner.attempts++;
      const pGain = pBot.fitness - champFitness;
      const nGain = nBot.fitness - champFitness;
      const isDur = pBot.meta.edit.kind === 'duration';

      if (pGain > 0 || nGain > 0) {
        corner.wins++;
        corner.lastWinGen = state.generation;
        const winner = pGain >= nGain ? pBot : nBot;
        const winDelta = winner.meta.edit.deltaMs;

        // Leer de richting (momentum) én vergroot focus op deze winstgevende bocht!
        if (isDur) {
          corner.durMomentum = corner.durMomentum * 0.5 + winDelta * 0.5;
          corner.durSigma = Math.min(90, Math.max(3, corner.durSigma * 1.15));
        } else {
          corner.momentum = corner.momentum * 0.5 + winDelta * 0.5;
          corner.sigma = Math.min(90, Math.max(3, corner.sigma * 1.15));
        }
        corner.gainScore = Math.min(12, corner.gainScore + 1.5);

        const msDiff = champFinishMs && winner.finishMs ? champFinishMs - winner.finishMs : 0;
        if (!strongestNote && msDiff > 0) {
          strongestNote = `Bocht @ ${(corner.tStart / 1000).toFixed(1)}s: ${winDelta > 0 ? '+' : ''}${winDelta}ms → -${(msDiff / 1000).toFixed(3)}s sneller`;
        }
      } else {
        // Beide kanten waren slechter of crashten -> verklein stapgrootte (1/5e regel!) en demp momentum
        if (isDur) {
          corner.durSigma = Math.max(2, corner.durSigma * 0.72);
          corner.durMomentum *= 0.35;
        } else {
          corner.sigma = Math.max(2, corner.sigma * 0.72);
          corner.momentum *= 0.35;
        }
        corner.gainScore = Math.max(0.15, corner.gainScore * 0.85);
      }
    }

    // 3. Multi-Corner Gradient Fusion: als meerdere bochten los van elkaar wonnen, voeg ze samen!
    if (winningEditsByCorner.size >= 2) {
      const editsToFuse = Array.from(winningEditsByCorner.values()).map((x) => x.edit);
      learner.pendingCombinedTransitions = applyMultipleCornerEdits(champion.rawTransitions, editsToFuse);
    } else if (winningEditsByCorner.size === 1) {
      // Extrapoleer langs de geleerde momentum-richting van de winnende bocht!
      const only = Array.from(winningEditsByCorner.values())[0];
      if (only.edit.kind === 'shift' || only.edit.kind === 'duration') {
        const extraEdit = { ...only.edit, deltaMs: Math.round(only.edit.deltaMs * 1.5) };
        learner.pendingCombinedTransitions = applyCornerEdit(champion.rawTransitions, extraEdit);
      }
    }

    state.winCountLastGen = wins;

    // 4. STRICT MONOTONIC CHAMPION UPDATE (NOOIT SLECHTER WORDEN!)
    if (bestCandidate && bestCandidate.fitness > champFitness) {
      const oldFinish = champFinishMs;
      promoteChampion(bestCandidate);
      state.stagnationGens = 0;

      if (oldFinish && bestCandidate.finishMs && bestCandidate.finishMs < oldFinish) {
        const shaved = oldFinish - bestCandidate.finishMs;
        state.learningNote = strongestNote || `Nieuwe Champion: -${(shaved / 1000).toFixed(3)}s (${wins} bots verbeterden)`;
      } else if (bestCandidate.finished && !oldFinish) {
        state.learningNote = `FINISH BEREIKT in ${(bestCandidate.finishMs / 1000).toFixed(3)}s! Schakel over op ms-tuning.`;
      } else {
        state.learningNote = `Vooruitgang: CP ${bestCandidate.maxCp}, ${bestCandidate.usefulDist}m (${wins} verbeteringen)`;
      }
    } else {
      state.stagnationGens++;
      // Reset sigma af en toe een beetje omhoog op stagnerende bochten zodat hij niet vastzit op 2ms
      if (state.stagnationGens % 5 === 0) {
        for (const c of corners) {
          if (c.sigma < 10) c.sigma = 24;
          if (c.durSigma < 10) c.durSigma = 22;
        }
        state.learningNote = `Geen winst (Champion behouden!) → hercalibreer stapgrootte voor nieuwe lijnen`;
      } else {
        const avgSig = corners.length
          ? Math.round(corners.reduce((s, c) => s + c.sigma, 0) / corners.length)
          : 15;
        state.learningNote = `Champion behouden (0 achteruitgang) • stapgrootte verfijnd naar ±${avgSig}ms`;
      }
    }
  }

  // =========================================================================
  // 5. SELF-LEARNING ENGINE B: FRONTIER CONTINUOUS NES POLICY LEARNER
  //    (Als je vanaf 0 start zonder eigen ronde of WR!)
  // =========================================================================
  function ensureFrontierPolicyLength(geneCount) {
    while (learner.steerMean.length < geneCount) {
      learner.steerMean.push(0);
      learner.throttleMean.push(0.95); // Standaard vol gas!
      learner.steerVel.push(0);
      learner.throttleVel.push(0);
      learner.stepSigma.push(0.75);
    }
  }

  function policyToGenes(steerArr, throttleArr, geneCount) {
    const genes = new Array(geneCount);
    for (let i = 0; i < geneCount; i++) {
      const sv = steerArr[i] || 0;
      const tv = throttleArr[i] ?? 0.95;
      const steer = sv < -0.32 ? -1 : sv > 0.32 ? 1 : 0;
      // Ondersteun vol gas (1), coast (0), remmen (-1) én brake-drift W+S (2)
      let throttle = 1;
      if (tv < -0.45) throttle = -1;
      else if (tv < -0.1) throttle = 2;
      else if (tv < 0.25) throttle = 0;
      genes[i] = { steer, throttle };
    }
    return genes;
  }

  function buildSmoothNoiseVector(geneCount, focusIdx, windowBefore, windowAfter, sigmas, brakeBoost = 1.0) {
    const dSteer = new Float32Array(geneCount);
    const dThrottle = new Float32Array(geneCount);
    const lo = Math.max(4, focusIdx - windowBefore);
    const hi = Math.min(geneCount - 1, focusIdx + windowAfter);

    // Genereer vloeiende (tijds-gecorreleerde) stuur- en gas/rem-perturbaties in de focus-zone
    let curS = 0;
    let curT = 0;
    for (let i = lo; i <= hi; i++) {
      const sig = sigmas[i] || 0.7;
      curS = curS * 0.65 + (Math.random() * 2 - 1) * sig;
      const tChance = Math.min(0.65, 0.28 * brakeBoost);
      const tAmp = Math.min(1.45, 0.65 * brakeBoost);
      curT = curT * 0.68 + (Math.random() < tChance ? (Math.random() * 2 - 1) * tAmp : 0);
      dSteer[i] = curS;
      dThrottle[i] = curT;
    }
    return { dSteer, dThrottle, lo, hi };
  }

  // Expliciete Crash-Backtrack & Rem/Drift-Ontsnapping voor lastige bochten (zoals Mount Eridanus!)
  function buildCrashEscapeCandidate(champGenes, geneCount, crashIdx, stag) {
    const g = new Array(geneCount);
    for (let i = 0; i < geneCount; i++) {
      const src = champGenes[i];
      g[i] = src ? { steer: src.steer, throttle: src.throttle } : { steer: 0, throttle: 1 };
    }

    // Hoe langer de stagnatie, hoe verder we terugstappen vóór de muur (tot 7.5s terug!)
    const maxBackGenes = stag >= 14 ? 150 : stag >= 8 ? 105 : stag >= 4 ? 70 : 42;
    const minBackGenes = stag >= 10 ? 28 : 14;
    const backGenes = minBackGenes + Math.floor(Math.random() * Math.max(10, maxBackGenes - minBackGenes));
    const startIdx = Math.max(4, crashIdx - backGenes);

    const maneuverType = Math.floor(Math.random() * 4);
    const turnDir = Math.random() < 0.5 ? -1 : 1;
    const brakeLen = 6 + Math.floor(Math.random() * (stag >= 8 ? 22 : 14)); // 300ms .. 1400ms
    const turnLen = 12 + Math.floor(Math.random() * 34); // 600ms .. 2300ms

    if (maneuverType === 0) {
      // 1. Vroeg vol remmen (S) + insturen -> daarna weer vol gas de bocht uit
      for (let i = startIdx; i < Math.min(geneCount, startIdx + brakeLen); i++) {
        g[i].throttle = -1;
        if (i >= startIdx + Math.floor(brakeLen * 0.25)) g[i].steer = turnDir;
      }
      for (let i = startIdx + brakeLen; i < Math.min(geneCount, startIdx + brakeLen + turnLen); i++) {
        g[i].throttle = 1;
        g[i].steer = turnDir;
      }
    } else if (maneuverType === 1) {
      // 2. Brake-Drift (W+S = 2) + hard insturen (TrackMania/PolyTrack drift!)
      for (let i = startIdx; i < Math.min(geneCount, startIdx + brakeLen); i++) {
        g[i].throttle = 2;
        g[i].steer = turnDir;
      }
      for (let i = startIdx + brakeLen; i < Math.min(geneCount, startIdx + brakeLen + turnLen); i++) {
        g[i].throttle = 1;
        g[i].steer = i < startIdx + brakeLen + Math.floor(turnLen * 0.6) ? turnDir : 0;
      }
    } else if (maneuverType === 2) {
      // 3. Vroeg gas loslaten (coast) + vloeiende wijde bocht
      for (let i = startIdx; i < Math.min(geneCount, startIdx + brakeLen + 4); i++) {
        g[i].throttle = 0;
        g[i].steer = turnDir;
      }
      for (let i = startIdx + brakeLen + 4; i < Math.min(geneCount, startIdx + brakeLen + turnLen + 6); i++) {
        g[i].throttle = 1;
        g[i].steer = turnDir;
      }
    } else {
      // 4. Diepe lijn-reset vanaf startIdx: compleet nieuwe aanrijdlijn voor de voorafgaande bocht!
      let curDir = turnDir;
      let segRem = 6 + Math.floor(Math.random() * 16);
      const resetEnd = Math.min(geneCount, crashIdx + 45);
      for (let i = startIdx; i < resetEnd; i++) {
        if (--segRem <= 0) {
          curDir = [-1, 0, 1][Math.floor(Math.random() * 3)];
          segRem = 6 + Math.floor(Math.random() * 18);
        }
        const rT = Math.random();
        const thr = i < startIdx + 14 && rT < 0.45 ? (rT < 0.22 ? -1 : 0) : (rT < 0.8 ? 1 : rT < 0.92 ? 0 : 2);
        g[i].steer = curDir;
        g[i].throttle = thr;
      }
    }

    return makeCandidate({
      genes: g,
      rawTransitions: genesToTransitions(g, STEP_MS),
      meta: { role: 'crash-escape', startIdx, maneuverType },
    });
  }

  function buildFrontierNesGeneration(popSize, geneCount) {
    ensureFrontierPolicyLength(geneCount);
    const champ = state.bestEver;
    const stag = state.stagnationGens || 0;

    // Progressieve backtracking: hoe langer we vastzitten, hoe verder vóór de crash we zoeken!
    const rawCrashMs = champ
      ? (champ.crashTimeMs != null ? champ.crashTimeMs : champ.survivedMs)
      : 1200;
    const backtrackOffsetMs = stag >= 12 ? 2200 : stag >= 6 ? 1300 : stag >= 3 ? 800 : 400;
    const frontierMs = Math.max(400, rawCrashMs - backtrackOffsetMs);
    const crashIdx = Math.max(4, Math.min(geneCount - 1, Math.floor(rawCrashMs / STEP_MS)));
    const focusIdx = Math.max(4, Math.min(geneCount - 1, Math.floor(frontierMs / STEP_MS)));

    const pop = [];

    // Bot #0: Exact huidige Champion (of huidige gemiddelde policy bij Gen 1)
    if (champ) {
      pop.push(makeCandidate({
        genes: champ.genes.slice(0, geneCount),
        rawTransitions: champ.rawTransitions,
        meta: { role: 'champion' },
      }));
    } else {
      const initGenes = policyToGenes(learner.steerMean, learner.throttleMean, geneCount);
      pop.push(makeCandidate({
        genes: initGenes,
        rawTransitions: genesToTransitions(initGenes, STEP_MS),
        meta: { role: 'policy-mean' },
      }));
    }

    // Bot #1: De nieuwe NES Gradient-geüpdatete policy zelf!
    if (pop.length < popSize) {
      const meanGenes = policyToGenes(learner.steerMean, learner.throttleMean, geneCount);
      pop.push(makeCandidate({
        genes: meanGenes,
        rawTransitions: genesToTransitions(meanGenes, STEP_MS),
        meta: { role: 'nes-mean' },
      }));
    }

    // Expliciete Crash-Escape / Rem- & Drift-Ontsnappingsbots zodra er stagnatie is (of crash op moeilijke bocht)
    if (champ && !champ.finished && stag >= 2) {
      const escapeRatio = stag >= 10 ? 0.45 : stag >= 5 ? 0.35 : 0.25;
      const escapeSlots = Math.min(popSize - pop.length - 4, Math.max(3, Math.floor(popSize * escapeRatio)));
      for (let e = 0; e < escapeSlots && pop.length < popSize; e++) {
        pop.push(buildCrashEscapeCandidate(champ.genes, geneCount, crashIdx, stag));
      }
    }

    // Antithetische NES (+ε en -ε) paren rondom het progressief teruggeschoven crash-frontier
    const brakeBoost = stag >= 8 ? 2.2 : stag >= 3 ? 1.5 : 1.0;
    const extraBack = stag >= 10 ? 75 : stag >= 5 ? 45 : stag >= 2 ? 20 : 0;
    const pairsNeeded = Math.floor((popSize - pop.length) / 2);
    for (let p = 0; p < pairsNeeded; p++) {
      const wide = p >= Math.floor(pairsNeeded * 0.55);
      const winBefore = (wide ? 42 : 22) + extraBack;
      const winAfter = wide ? 34 : 18;
      const { dSteer, dThrottle, lo, hi } = buildSmoothNoiseVector(
        geneCount,
        focusIdx,
        winBefore,
        winAfter,
        learner.stepSigma,
        brakeBoost
      );

      const sPos = new Float32Array(geneCount);
      const tPos = new Float32Array(geneCount);
      const sNeg = new Float32Array(geneCount);
      const tNeg = new Float32Array(geneCount);
      for (let i = 0; i < geneCount; i++) {
        sPos[i] = Math.max(-1.2, Math.min(1.2, learner.steerMean[i] + dSteer[i]));
        tPos[i] = Math.max(-1.2, Math.min(1.2, learner.throttleMean[i] + dThrottle[i]));
        sNeg[i] = Math.max(-1.2, Math.min(1.2, learner.steerMean[i] - dSteer[i]));
        tNeg[i] = Math.max(-1.2, Math.min(1.2, learner.throttleMean[i] - dThrottle[i]));
      }

      const gPos = policyToGenes(sPos, tPos, geneCount);
      const gNeg = policyToGenes(sNeg, tNeg, geneCount);

      pop.push(makeCandidate({
        genes: gPos,
        rawTransitions: genesToTransitions(gPos, STEP_MS),
        meta: { role: 'nes-probe', sign: 1, dSteer, dThrottle, lo, hi },
      }));
      pop.push(makeCandidate({
        genes: gNeg,
        rawTransitions: genesToTransitions(gNeg, STEP_MS),
        meta: { role: 'nes-probe', sign: -1, dSteer, dThrottle, lo, hi },
      }));
    }

    while (pop.length < popSize) {
      const { dSteer, dThrottle, lo, hi } = buildSmoothNoiseVector(geneCount, focusIdx, 24, 20, learner.stepSigma);
      const sArr = new Float32Array(geneCount);
      const tArr = new Float32Array(geneCount);
      for (let i = 0; i < geneCount; i++) {
        sArr[i] = learner.steerMean[i] + dSteer[i];
        tArr[i] = learner.throttleMean[i] + dThrottle[i];
      }
      const g = policyToGenes(sArr, tArr, geneCount);
      pop.push(makeCandidate({
        genes: g,
        rawTransitions: genesToTransitions(g, STEP_MS),
        meta: { role: 'nes-probe', sign: 1, dSteer, dThrottle, lo, hi },
      }));
    }

    return pop;
  }

  function learnFromFrontierNesGeneration(pop, geneCount) {
    ensureFrontierPolicyLength(geneCount);

    // 1. Rank-normalized centered advantages (NES standaard: robuust tegen extreme fitness-sprongen!)
    const probes = pop.filter((b) => b.meta && b.meta.role === 'nes-probe');
    const sortedProbes = [...probes].sort((a, b) => a.fitness - b.fitness);
    const rankMap = new Map();
    const m = Math.max(1, sortedProbes.length);
    for (let r = 0; r < sortedProbes.length; r++) {
      // Centered rank in [-0.5, +0.5]
      rankMap.set(sortedProbes[r], (r / Math.max(1, m - 1)) - 0.5);
    }

    // 2. Schat natuurlijke gradiënt ∇policy over alle bots
    const gradS = new Float32Array(geneCount);
    const gradT = new Float32Array(geneCount);
    for (const b of probes) {
      const adv = rankMap.get(b) || 0;
      const sign = b.meta.sign;
      const { dSteer, dThrottle, lo, hi } = b.meta;
      for (let i = lo; i <= hi; i++) {
        gradS[i] += adv * sign * dSteer[i];
        gradT[i] += adv * sign * dThrottle[i];
      }
    }

    const lr = 0.55 / Math.max(1, Math.sqrt(m));
    for (let i = 0; i < geneCount; i++) {
      learner.steerVel[i] = learner.steerVel[i] * 0.65 + gradS[i] * lr;
      learner.throttleVel[i] = learner.throttleVel[i] * 0.65 + gradT[i] * lr;
      learner.steerMean[i] = Math.max(-1.0, Math.min(1.0, learner.steerMean[i] + learner.steerVel[i]));
      learner.throttleMean[i] = Math.max(-1.0, Math.min(1.0, learner.throttleMean[i] + learner.throttleVel[i]));
    }

    // 3. Zoek de beste kandidaat en update de Strict Monotonic Champion!
    const prevFit = state.bestEver ? state.bestEver.fitness : -1;
    let bestBot = pop[0];
    let wins = 0;
    for (const b of pop) {
      if (b.fitness > bestBot.fitness) bestBot = b;
      if (b.fitness > prevFit) wins++;
    }
    state.winCountLastGen = wins;

    if (!state.bestEver || bestBot.fitness > state.bestEver.fitness) {
      promoteChampion(bestBot);
      state.stagnationGens = 0;

      // Trek de policy mean deels richting de nieuwe Champion (anchor-stabilisatie!)
      for (let i = 0; i < Math.min(geneCount, bestBot.genes.length); i++) {
        learner.steerMean[i] = learner.steerMean[i] * 0.35 + bestBot.genes[i].steer * 0.65;
        learner.throttleMean[i] = learner.throttleMean[i] * 0.35 + (bestBot.genes[i].throttle === 2 ? 0.5 : bestBot.genes[i].throttle) * 0.65;
      }

      if (bestBot.finished) {
        // Zodra we de finish halen -> schakel automatisch over naar 1000Hz Precision Speed Learner!
        state.learningMode = 'precision-1000hz';
        learner.corners = [];
        state.learningNote = `FINISH in ${(bestBot.finishMs / 1000).toFixed(3)}s! Schakel over naar 1000Hz Bocht-Optimalisatie.`;
      } else {
        const frontierS = ((bestBot.crashTimeMs || bestBot.survivedMs) / 1000).toFixed(1);
        state.learningNote = `NES Gradient geleerd bij ${frontierS}s → CP ${bestBot.maxCp} (${bestBot.usefulDist}m)`;
      }
    } else {
      state.stagnationGens++;
      const crashMs = state.bestEver?.crashTimeMs || state.bestEver?.survivedMs || 1500;
      const backSec = Math.min(6.5, 0.8 + state.stagnationGens * 0.35);
      const backLo = Math.max(4, Math.floor((crashMs - backSec * 1000) / STEP_MS));
      const fIdx = Math.min(geneCount - 1, Math.floor(crashMs / STEP_MS));
      // Verhoog verkenning progressief steeds verder vóór het crash-punt bij stagnatie!
      for (let i = backLo; i <= Math.min(geneCount - 1, fIdx + 12); i++) {
        learner.stepSigma[i] = Math.min(1.45, (learner.stepSigma[i] || 0.75) * 1.12);
      }
      // Bij zware stagnatie: ontspan throttleMean in de remzone vóór de muur zodat bots écht durven remmen!
      if (state.stagnationGens >= 4 && state.stagnationGens % 3 === 0) {
        const brakeStart = Math.max(4, fIdx - Math.min(80, 16 + state.stagnationGens * 3));
        for (let i = brakeStart; i <= fIdx; i++) {
          learner.throttleMean[i] = Math.max(-0.2, (learner.throttleMean[i] ?? 0.95) - 0.18);
        }
      }
      state.learningNote = `🔓 Crash-Escape (stag ${state.stagnationGens}) • Rem/Backtrack -${backSec.toFixed(1)}s vóór ${(crashMs / 1000).toFixed(1)}s`;
    }
  }

  function promoteChampion(bot) {
    const cloned = cloneCandidate(bot);
    cloned.fitness = bot.fitness;
    cloned.usefulDist = bot.usefulDist;
    cloned.netDist = bot.netDist;
    cloned.avgSpeedKmh = bot.avgSpeedKmh;
    cloned.maxSpeedKmh = bot.maxSpeedKmh;
    cloned.maxCp = bot.maxCp;
    cloned.cpTimes = Array.isArray(bot.cpTimes) ? bot.cpTimes.slice() : [];
    cloned.cpSpeeds = Array.isArray(bot.cpSpeeds) ? bot.cpSpeeds.slice() : [];
    cloned.finished = bot.finished;
    cloned.finishMs = bot.finishMs;
    cloned.survivedMs = bot.survivedMs;
    cloned.crashTimeMs = bot.crashTimeMs;
    cloned.reason = bot.reason;
    cloned.path = bot.path;
    cloned.path3d = bot.path3d || null;
    cloned.startPos = bot.startPos || null;
    cloned.generation = state.generation;
    state.bestEver = cloned;

    if (state.baselineMs && cloned.finished && cloned.finishMs) {
      state.improvementMs = Math.max(0, state.baselineMs - cloned.finishMs);
    }
    if (state.trackHash) {
      persistChampionForTrack(state.trackHash, cloned, state.trackName);
    }
    if (state.heatmap.refPath3d && cloned.path3d) {
      recomputeTimeLossHeatmap();
    }
    // Continual Learning: elke betere Champion (zowel NN als 1000Hz!) wordt automatisch
    // toegevoegd aan de NN Replay Buffer zodat het netwerk op alle nieuwe vooruitgang doorleert!
    if (
      config.autoLearnNewData &&
      nnEngine &&
      cloned.rawTransitions &&
      cloned.rawTransitions.length > 1 &&
      (cloned.finished || cloned.maxCp > 0 || cloned.usefulDist > 35)
    ) {
      physicsPool.encodeTransitionsToRecording(cloned.rawTransitions).then((rec) => {
        ingestRecordingIntoDataset(
          rec,
          {
            key: cloned.finished ? 'champion_best_finish' : 'champion_best_progress',
            label: cloned.finished && cloned.finishMs
              ? `AI Champion (${(cloned.finishMs / 1000).toFixed(3)}s)`
              : `AI Champion (CP ${cloned.maxCp})`,
            source: 'champion',
            priority: cloned.finished ? 4 : 2,
            finishMs: cloned.finishMs ?? null,
          },
          {
            background: true,
            consolidate: Boolean(cloned.finished || state.learningMode === 'precision-1000hz'),
            meanOnlyWhileRunning: true,
            epochs: 32,
            lr: 0.0045,
          }
        );
      }).catch(() => {});
    }
  }

  // =========================================================================
  // 6. BASISRONDE / WR SEEDING
  // =========================================================================
  function applyHumanLapAsSeed(lap) {
    if (!lap || !Array.isArray(lap.transitions) || lap.transitions.length === 0) return false;
    const dur = lap.finished && lap.finishMs ? lap.finishMs : lap.durationMs;
    const rawTransitions = sanitizeTransitions(lap.transitions);
    const genes = transitionsToGenes(rawTransitions, dur);
    const secStr = lap.finished && lap.finishMs
      ? `${(lap.finishMs / 1000).toFixed(3)}s`
      : `${(dur / 1000).toFixed(1)}s (CP ${lap.maxCp || 0})`;

    state.seedLap = {
      source: 'human',
      label: lap.finished ? `Jouw ronde (${secStr})` : `Deelronde (${secStr})`,
      finished: Boolean(lap.finished),
      finishMs: lap.finishMs ?? null,
      durationMs: dur,
      maxCp: lap.maxCp || 0,
      usedReset: Boolean(lap.usedReset),
      genes,
      rawTransitions,
    };

    const marginMs = lap.finished ? 1500 : 3500;
    config.horizonSec = Math.min(
      config.maxHorizonSec,
      Math.max(4.0, Math.ceil((dur + marginMs) / 500) * 0.5)
    );

    if (!state.running) {
      resetLearnerMemory();
      state.statusText = `Basis ingesteld: ${state.seedLap.label} — klik Start Evolutie!`;
    }
    emit('seed');
    return true;
  }

  function seedFromHumanLap() {
    const fresh = clock.getHumanLaps?.() || state.humanLaps;
    const lap =
      fresh.bestCompleted ||
      fresh.lastCompleted ||
      fresh.lastPartial ||
      fresh.active ||
      state.humanLaps.bestCompleted ||
      state.humanLaps.lastCompleted ||
      state.humanLaps.lastPartial;
    if (!lap || !lap.transitions || lap.transitions.length === 0) return false;
    return applyHumanLapAsSeed(lap);
  }

  function seedFromEditor() {
    if (core.state.lastImportTransitionsMs && core.state.lastImportTransitionsMs.length > 0) {
      return seedFromImportedTransitions(
        core.state.lastImportTransitionsMs,
        core.state.lastImportDurationMs,
        `Editor (${(core.state.lastImportDurationMs / 1000).toFixed(2)}s)`
      );
    }
    const conv = tasEventsToTransitions(core.state.tasEvents);
    if (!conv || conv.transitions.length === 0) return false;
    return seedFromImportedTransitions(
      conv.transitions,
      conv.durationMs,
      `TAS Editor (${(conv.durationMs / 1000).toFixed(1)}s)`
    );
  }

  function seedFromImportedTransitions(transitionsMs, durationMs, label) {
    if (!Array.isArray(transitionsMs) || transitionsMs.length === 0) return false;
    const rawTransitions = sanitizeTransitions(transitionsMs);
    const dur = Math.max(1500, durationMs || 6000);
    const genes = transitionsToGenes(rawTransitions, dur);

    state.seedLap = {
      source: 'import',
      label: label || `Import (${(dur / 1000).toFixed(2)}s)`,
      finished: false,
      finishMs: null,
      durationMs: dur,
      maxCp: 0,
      usedReset: false,
      genes,
      rawTransitions,
    };
    config.horizonSec = Math.min(
      config.maxHorizonSec,
      Math.max(4.0, Math.ceil((dur + 2000) / 500) * 0.5)
    );
    if (!state.running) {
      resetLearnerMemory();
      state.statusText = `Basis geïmporteerd: ${state.seedLap.label}`;
    }
    emit('seed');
    return true;
  }

  async function seedFromLeaderboard(count = 5) {
    state.statusText = 'Leaderboard-runs ophalen...';
    emit('leaderboard');

    let summary;
    try {
      summary = await clock.fetchLeaderboardRecordings(count);
      if (summary) state.leaderboard = summary;
    } catch (err) {
      state.statusText = `Leaderboard fout: ${err?.message || err}`;
      emit('leaderboard');
      return { ok: false, error: 'Kon leaderboard niet ophalen: ' + (err?.message || err) };
    }

    const recs = summary?.recordings || [];
    if (recs.length === 0) {
      state.statusText = 'Geen leaderboard-runs gevonden (open eerst het Leaderboard of een Ghost in PolyTrack)';
      emit('leaderboard');
      return {
        ok: false,
        error: 'Nog geen leaderboard-runs of ghosts geladen voor deze track. Open in PolyTrack eerst even het track-menu (waar het leaderboard staat) of bekijk een ghost, en klik daarna opnieuw!',
      };
    }

    const decoded = [];
    for (const item of recs.slice(0, Math.max(1, count))) {
      try {
        const parsed = await core.parseUniversalTasInput(item.recording, { sourceFps: 1000 });
        if (parsed && parsed.transitionsMs && parsed.transitionsMs.length > 0) {
          decoded.push({
            nickname: item.nickname || 'LB',
            frames: item.frames || parsed.durationMs,
            durationMs: item.frames || parsed.durationMs,
            transitionsMs: sanitizeTransitions(parsed.transitionsMs),
          });
        }
      } catch (_) {}
    }

    if (decoded.length === 0) {
      return { ok: false, error: 'Kon de leaderboard recordings niet decoderen.' };
    }

    decoded.sort((a, b) => (a.frames || 9999999) - (b.frames || 9999999));
    const best = decoded[0];
    const dur = Math.max(1500, best.durationMs);
    const genes = transitionsToGenes(best.transitionsMs, dur);
    const timeStr = best.frames ? `${(best.frames / 1000).toFixed(3)}s` : `${(dur / 1000).toFixed(2)}s`;
    const extraTxt = decoded.length > 1 ? ` +${decoded.length - 1} top` : '';

    state.seedLap = {
      source: 'leaderboard',
      label: `🏆 ${best.nickname} (${timeStr}${extraTxt})`,
      finished: Boolean(best.frames),
      finishMs: best.frames || null,
      durationMs: dur,
      maxCp: 0,
      usedReset: false,
      genes,
      rawTransitions: best.transitionsMs,
      archiveRuns: decoded.slice(0, 4).map((d, idx) => ({
        sig: `lb_${idx}_${d.transitionsMs.length}`,
        finishMs: d.frames || d.durationMs,
        rawTransitions: d.transitionsMs,
      })),
    };

    config.horizonSec = Math.min(
      config.maxHorizonSec,
      Math.max(4.0, Math.ceil((dur + 1800) / 500) * 0.5)
    );

    if (!state.running) {
      resetLearnerMemory();
      state.statusText = `Openbaar Leaderboard geladen: ${state.seedLap.label}`;
      state.learningNote = `${decoded.length} openbare top-runs geladen als leerbasis (bochten + PWM + archive)`;
    }
    emit('seed');
    return { ok: true, count: decoded.length, bestLabel: state.seedLap.label };
  }

  async function playLeaderboardEntry(rankIdx = 0) {
    let summary = state.leaderboard;
    let recs = summary?.recordings || [];
    if (!recs[rankIdx]) {
      try {
        summary = await clock.fetchLeaderboardRecordings(Math.max(5, rankIdx + 1));
        if (summary) state.leaderboard = summary;
        recs = summary?.recordings || [];
      } catch (_) {}
    }
    const item = recs[rankIdx];
    if (!item || !item.recording) return false;
    core.stopPlayback();
    core.stopRecording();
    clock.setPaused(false);
    clock.setTimeScale(1.0);
    return clock.playExactRecording(item.recording);
  }

  function setUseLeaderboardSeed(val) {
    config.useLeaderboardSeed = Boolean(val);
    emit('settings');
  }

  function clearSeed() {
    state.seedLap = null;
    if (!state.running && state.generation === 0) {
      state.statusText = state.simReady
        ? `Geen basis (NES Frontier-leren vanaf 0)`
        : 'Open een track in PolyTrack om op 1 map te trainen';
    }
    emit('seed');
  }

  function resetLearnerMemory() {
    state.generation = 0;
    state.completedBots = 0;
    state.crashedCount = 0;
    state.botsPerSec = 0;
    state.population = [];
    state.bestEver = null;
    state.baselineMs = null;
    state.baselineFitness = 0;
    state.improvementMs = 0;
    state.stagnationGens = 0;
    state.winCountLastGen = 0;
    state.history = [];
    learner.corners = [];
    learner.archive = [];
    learner.pendingCombinedTransitions = null;
    learner.pendingSectorSpliceTransitions = null;
    learner.pendingSectorSpliceWarped = null;
    learner.bestCpSplits = [];
    learner.steerMean = [];
    learner.throttleMean = [];
    learner.steerVel = [];
    learner.throttleVel = [];
    learner.stepSigma = [];
    if (agMapElites) agMapElites.clear();
    state.mapElitesStats = agMapElites ? agMapElites.getStats() : null;
  }

  // =========================================================================
  // 7. HOOFD LEER-LOOP (1-MAP HEADLESS WASM EVALUATIE)
  // =========================================================================
  function applyBotSummary(bot, summary) {
    bot.finished = Boolean(summary.finished);
    bot.finishMs = summary.finishMs ?? null;
    bot.maxCp = summary.maxCp || 0;
    bot.cpTimes = Array.isArray(summary.cpTimes) ? summary.cpTimes : [];
    bot.cpSpeeds = Array.isArray(summary.cpSpeeds) ? summary.cpSpeeds : [];
    // Toon echte op-de-baan afstand i.p.v. OOB-void meters!
    bot.usefulDist = Math.round(summary.hasTrackGeom ? (summary.onTrackDist || 0) : (summary.totalDist3d || 0));
    bot.cpProgress = Math.round(summary.cpProgress || 0);
    bot.offTrackMs = Math.round(summary.offTrackMs || 0);
    bot.netDist = Math.round(summary.netDistFromStart || 0);
    bot.avgSpeedKmh = Math.round(summary.hasTrackGeom ? (summary.avgOnTrackSpeedKmh || 0) : (summary.avgSpeedKmh || 0));
    bot.maxSpeedKmh = Math.round(summary.maxSpeedKmh || 0);
    bot.survivedMs = Math.round(summary.survivedMs || 0);
    bot.crashTimeMs = summary.crashTimeMs ?? null;
    bot.reason = summary.reason || '';
    bot.path = Array.isArray(summary.path2d) ? summary.path2d : [];
    bot.path3d = Array.isArray(summary.path3d) ? summary.path3d : null;
    bot.startPos = summary.startPos || null;
    if (Array.isArray(summary.rawTransitions) && summary.rawTransitions.length > 0) {
      bot.rawTransitions = sanitizeTransitions(summary.rawTransitions);
    }
    if (summary.hasTrackGeom) {
      state.nnStats.hasTrackGeom = true;
    }
    bot.fitness = computeFitness(summary);
  }

  async function runEvolutionLoop(token) {
    while (state.running && token === runToken) {
      const genStartReal = orig.perfNow();
      state.completedBots = 0;
      state.crashedCount = 0;
      state.oobCount = 0;

      const geneCount = Math.ceil((config.horizonSec * 1000) / STEP_MS);
      const isNnMode = state.learningMode === 'nn-closed-loop' && Boolean(nnEngine && nnSession);
      let nnCandidates = null;

      // Bouw de populatie voor deze generatie (Gen 5 Dual-Scale ES actief zodra run finisht!)
      if (isNnMode) {
        nnCandidates = nnEngine.buildGeneration(
          nnSession,
          config.populationSize,
          nnSession.pretrained,
          Boolean(state.bestEver?.finished)
        );
        state.population = nnCandidates.map((c) =>
          makeCandidate({
            genes: [],
            rawTransitions: null,
            meta: { role: c.role, scaleBand: c.scaleBand || 'macro' },
          })
        );
      } else if (state.learningMode === 'precision-1000hz' && state.bestEver && state.bestEver.rawTransitions) {
        state.population = buildPrecisionGeneration(state.bestEver, config.populationSize);
      } else {
        state.population = buildFrontierNesGeneration(config.populationSize, geneCount);
      }

      const modeTag = isNnMode
        ? '🧠 Neuraal Netwerk'
        : state.learningMode === 'precision-1000hz'
          ? '⚡ 1000Hz WR-Tuner'
          : 'NES Frontier';
      state.statusText = `Gen ${state.generation} (${modeTag}) — Simuleert ${state.population.length} bots...`;
      emit('progress');

      const targetFrames = Math.ceil(config.horizonSec * 1000);
      const paceCpLimits =
        config.pacePruning && state.bestEver?.finished && Array.isArray(state.bestEver.cpTimes) && state.bestEver.cpTimes.length > 0
          ? state.bestEver.cpTimes.map((t) => t + 1100)
          : null;
      const trailStepMs = config.ecoMode
        ? 95
        : config.populationSize > 90
          ? 60
          : config.populationSize > 50
            ? 45
            : 33;

      const onProgressCb = (botIndex, summary, doneCount, totalCount) => {
        if (!state.running || token !== runToken) return;
        const bot = state.population[botIndex];
        if (bot && summary) {
          applyBotSummary(bot, summary);
          if (summary.reason === 'oob') {
            state.oobCount++;
          } else if (summary.reason === 'crashed' || summary.reason === 'fell' || summary.reason === 'flipped') {
            state.crashedCount++;
          }
        }
        state.completedBots = doneCount;
        const oobTxt = state.oobCount > 0 ? `, ${state.oobCount} OOB` : '';
        state.statusText = `Gen ${state.generation} (${modeTag}) — ${doneCount}/${totalCount} klaar (${state.crashedCount} crash${oobTxt})`;
        emit('botDone');
      };

      let evalRes;
      try {
        if (isNnMode) {
          evalRes = await physicsPool.evaluateNnGeneration({
            generation: state.generation,
            weightVectors: nnCandidates.map((c) => c.weights),
            workerCount: config.workerCount,
            targetFrames,
            crashConfig: {
              launchGraceMs: config.launchGraceMs,
              stuckTimeoutMs: config.stuckTimeoutMs,
              stuckSpeedThreshold: config.stuckSpeedThreshold,
              paceCpLimits,
              trailStepMs,
            },
            onProgress: onProgressCb,
          });
        } else {
          evalRes = await physicsPool.evaluateGeneration({
            generation: state.generation,
            genomes: state.population,
            stepMs: STEP_MS,
            workerCount: config.workerCount,
            targetFrames,
            crashConfig: {
              launchGraceMs: config.launchGraceMs,
              stuckTimeoutMs: config.stuckTimeoutMs,
              stuckSpeedThreshold: config.stuckSpeedThreshold,
              paceCpLimits,
              trailStepMs,
            },
            onProgress: onProgressCb,
          });
        }
      } catch (err) {
        if (!state.running || token !== runToken) return;
        state.running = false;
        state.statusText = `Fout: ${err?.message || err}`;
        emit('stop');
        return;
      }

      if (!state.running || token !== runToken) return;

      const genElapsedSec = Math.max(0.05, (orig.perfNow() - genStartReal) / 1000);
      state.botsPerSec = Math.round((state.population.length / genElapsedSec) * 10) / 10;

      const results = evalRes?.results || [];
      for (let i = 0; i < state.population.length; i++) {
        if (results[i]) {
          applyBotSummary(state.population[i], results[i]);
          if (agMapElites) {
            agMapElites.insert(state.population[i], isNnMode && nnCandidates?.[i] ? nnCandidates[i].weights : null);
          }
        }
      }
      if (agMapElites && ns.agBrains) {
        state.mapElitesStats = agMapElites.getStats();
        const fused = ns.agBrains.fuseBestSectors(agMapElites.getAllElites());
        if (fused?.candidates?.length > 0 && !learner.pendingSectorSpliceWarped) {
          learner.pendingSectorSpliceWarped = fused.candidates[0].transitions;
        }
      }

      // Registreer exacte WASM-baseline van Bot #0 op Gen 1 (voor exacte tijdwinst-meting!)
      if (state.generation === 1 && state.population[0]) {
        const b0 = state.population[0];
        if (!state.bestEver || b0.fitness >= state.bestEver.fitness) {
          promoteChampion(b0);
        }
        state.baselineFitness = b0.fitness;
        if (b0.finished && b0.finishMs) {
          state.baselineMs = b0.finishMs;
        }
      }

      // Voer de echte leer-update uit
      if (isNnMode) {
        const fitnesses = state.population.map((b) => b.fitness);
        const prevChampFit = state.bestEver ? state.bestEver.fitness : -1;
        const prevFinish = state.bestEver?.finishMs || null;
        const nnUpdate = nnEngine.learnFromGeneration(nnSession, nnCandidates, fitnesses);
        state.nnStats.sigma = Math.round(nnUpdate.sigma * 1000) / 1000;
        state.nnStats.gradNorm = nnUpdate.gradNorm;

        let wins = 0;
        for (const f of fitnesses) if (f > prevChampFit) wins++;
        state.winCountLastGen = wins;

        const bestBot = state.population[nnUpdate.bestIdx];
        if (bestBot && (!state.bestEver || bestBot.fitness > prevChampFit)) {
          promoteChampion(bestBot);
          state.stagnationGens = 0;
          nnFinishedStagnation = 0;
          if (bestBot.finished && bestBot.finishMs) {
            if (prevFinish && bestBot.finishMs < prevFinish) {
              state.learningNote = `🧠 NN sneller: -${((prevFinish - bestBot.finishMs) / 1000).toFixed(3)}s → ${(bestBot.finishMs / 1000).toFixed(3)}s (σ=${state.nnStats.sigma})`;
            } else {
              state.learningNote = `🧠 NN FINISH in ${(bestBot.finishMs / 1000).toFixed(3)}s! (${wins} betere netwerken)`;
            }
          } else {
            state.learningNote = `🧠 NN vooruitgang: CP ${bestBot.maxCp} (+${bestBot.cpProgress || 0}m richting CP) • σ=${state.nnStats.sigma}`;
          }
        } else {
          state.stagnationGens++;
          if (state.bestEver?.finished) nnFinishedStagnation++;
          state.learningNote = `🧠 NN Champion behouden • ES Adam-update (|∇|=${nnUpdate.gradNorm}, σ=${state.nnStats.sigma}, OOB=${state.oobCount})`;
        }

      } else if (state.learningMode === 'precision-1000hz' && state.bestEver) {
        learnFromPrecisionGeneration(state.population, state.bestEver);
      } else {
        learnFromFrontierNesGeneration(state.population, geneCount);
      }

      // Hybride (Precisie -> NN): nadat Precisie eerst de grote lijnen van de baan heeft gelegd
      // (finish bereikt + 8 gens verfijnd, of flinke afstand + 12 gens stagnatie), draag automatisch over aan NN!
      if (
        config.aiMode === 'hybrid' &&
        !isNnMode &&
        !hybridHandedOffToNn &&
        nnEngine &&
        state.bestEver &&
        state.bestEver.rawTransitions &&
        state.bestEver.rawTransitions.length > 1
      ) {
        const finishedReady = state.bestEver.finished && state.stagnationGens >= 8;
        const progressReady =
          !state.bestEver.finished &&
          (state.bestEver.maxCp >= 1 || state.bestEver.usefulDist >= 60) &&
          state.stagnationGens >= 24;
        if (finishedReady || progressReady) {
          hybridHandedOffToNn = true;
          await handoffPrecisionToNn(true);
        }
      }

      // Update grafiek-historie met Strict Champion fitness + gemiddelde
      const avgFitness = Math.round(
        state.population.reduce((sum, b) => sum + b.fitness, 0) / Math.max(1, state.population.length)
      );
      const champ = state.bestEver;
      state.history.push({
        gen: state.generation,
        bestFitness: champ ? champ.fitness : 0,
        avgFitness,
        bestCp: champ ? champ.maxCp : 0,
        bestFinishMs: champ ? champ.finishMs : null,
      });
      if (state.history.length > 60) state.history.shift();

      // Auto-horizon management
      const horizonMs = config.horizonSec * 1000;
      if (
        config.autoExtendHorizon &&
        champ &&
        !champ.finished &&
        champ.survivedMs >= horizonMs - 250 &&
        config.horizonSec < config.maxHorizonSec
      ) {
        config.horizonSec = Math.min(config.maxHorizonSec, +(config.horizonSec + 3.0).toFixed(1));
      }
      if (champ?.finished && champ.finishMs) {
        const tightHorizon = Math.max(3.5, Math.ceil((champ.finishMs + 900) / 500) * 0.5);
        if (tightHorizon < config.horizonSec) {
          config.horizonSec = tightHorizon;
        }
      }

      // Houd lokale swarm-looptijd synchroon met swarm-3d.js voor live bot WASD HUD
      let maxDur = 2500;
      for (let i = 0; i < results.length; i++) {
        if (results[i]?.survivedMs > maxDur) maxDur = results[i].survivedMs;
      }
      swarmLoopState.maxDurationMs = maxDur;
      swarmLoopState.startRealMs = orig.perfNow();

      state.generation++;
      emit('generationDone');

      const pauseMs = config.ecoMode ? Math.max(120, config.ecoDelayMs || 260) : 30;
      await new Promise((r) => orig.setTimeout(r, pauseMs));
    }
  }

  // =========================================================================
  // 8. PUBLIEKE API
  // =========================================================================
  async function startEvolution(customConfig = {}) {
    Object.assign(config, customConfig);
    if (state.running) return;

    const tel = clock.getTelemetry();
    const ready = state.simReady || Boolean(tel?.simReady) || Boolean(physicsPool?.hasLocalSim());
    if (!ready) {
      state.statusText = 'Start eerst een track in PolyTrack (klik op een baan)!';
      emit('stop');
      return;
    }

    // Optioneel: als gebruiker 'Train op Leaderboard' heeft aangevinkt en nog geen basis heeft, laad Top 5 automatisch!
    if (config.useLeaderboardSeed && !state.seedLap && state.generation === 0) {
      await seedFromLeaderboard(5);
    }

    core.stopPlayback();
    core.stopRecording();
    physicsPool.sendSwarmCommand({ action: 'setEnabled', value: config.showSwarm3d });

    if (state.generation === 0) {
      state.generation = 1;
      hybridHandedOffToNn = false;
      const hasSeed = Boolean(state.seedLap && state.seedLap.rawTransitions && state.seedLap.rawTransitions.length > 0);
      if (config.aiMode === 'nn' && nnEngine) {
        state.learningMode = 'nn-closed-loop';
        state.learningNote = nnSession?.pretrained
          ? '🧠 Neuraal Netwerk (Pre-trained) gestart — verbetert rijgedrag met OpenAI-ES + Adam!'
          : '🧠 Neuraal Netwerk gestart — leert op 18 live 3D-sensoren & weg-lidar!';
      } else if (hasSeed) {
        // Zowel Precisie als Hybride (Fase 1) starten met Precisie op de basisronde!
        state.learningMode = 'precision-1000hz';
        state.bestEver = makeCandidate({
          genes: state.seedLap.genes,
          rawTransitions: state.seedLap.rawTransitions,
        });
        if (Array.isArray(state.seedLap.archiveRuns) && state.seedLap.archiveRuns.length > 0) {
          learner.archive = state.seedLap.archiveRuns.map((a) => ({
            sig: a.sig,
            finishMs: a.finishMs,
            rawTransitions: a.rawTransitions.map((t) => ({ frame: t.frame, bits: t.bits })),
          }));
        }
        state.learningNote = config.aiMode === 'hybrid'
          ? `🔀 Hybride Fase 1 (⚡ Precisie op ${state.seedLap.label}) — draagt daarna over aan 🧠 NN!`
          : `Basis geladen (${state.seedLap.label}) — leert bocht voor bocht op 1000Hz!`;
      } else {
        state.learningMode = 'frontier-nes';
        state.learningNote = config.aiMode === 'hybrid'
          ? '🔀 Hybride Fase 1 (⚡ Precisie/NES): legt eerst de grote lijnen af → daarna 🧠 NN!'
          : 'NES Frontier-leren gestart — leert stuurbeleid vanuit 0 (met 3D OOB-beveiliging)';
      }
    }

    state.running = true;
    runToken++;
    emit('start');

    runEvolutionLoop(runToken);
  }

  function stopEvolution() {
    state.running = false;
    runToken++;
    physicsPool?.cancelAll();
    state.statusText = `Gestopt bij Gen ${state.generation}`;
    emit('stop');
  }

  function resetEvolution() {
    stopEvolution();
    physicsPool?.sendSwarmCommand({ action: 'clear' });
    resetLearnerMemory();
    if (nnEngine && nnSession) {
      nnEngine.resetSession(nnSession);
      state.nnStats.sigma = nnSession.sigma;
      state.nnStats.gradNorm = 0;
      state.nnStats.pretrained = false;
      state.nnStats.imitationInfo = '';
    }
    nnFinishedStagnation = 0;
    hybridHandedOffToNn = false;
    if (!state.seedLap) {
      config.horizonSec = 8.0;
    }
    state.learningNote = 'Gereset — klaar om te leren';
    state.statusText = state.simReady
      ? `Gereset (${config.populationSize} bots op 1 map, ${config.workerCount} WASM workers)`
      : 'Open een track in PolyTrack om op 1 map te trainen';
    emit('reset');
  }

  function setAiMode(mode) {
    if (mode !== 'nn' && mode !== 'precision' && mode !== 'hybrid') return;
    config.aiMode = mode;
    if (mode === 'nn' && nnEngine) {
      state.learningMode = 'nn-closed-loop';
      state.learningNote = 'Modus: 🧠 Neuraal Netwerk (18 live 3D-sensoren + weg-lidar)';
    } else if (mode === 'precision') {
      if (state.bestEver && state.bestEver.rawTransitions && state.bestEver.rawTransitions.length > 0) {
        state.learningMode = 'precision-1000hz';
        learner.corners = [];
        state.learningNote = 'Modus: ⚡ 1000Hz WR-tuner (verbeterd met 3D OOB-filter)';
      } else if (state.seedLap && state.seedLap.rawTransitions && state.seedLap.rawTransitions.length > 0) {
        state.learningMode = 'precision-1000hz';
        state.bestEver = makeCandidate({ genes: state.seedLap.genes, rawTransitions: state.seedLap.rawTransitions });
        learner.corners = [];
        state.learningNote = 'Modus: ⚡ 1000Hz WR-tuner geladen vanaf basisronde';
      } else {
        state.learningMode = 'frontier-nes';
        state.learningNote = 'Modus: ⚡ 1000Hz / NES Frontier (met 3D OOB-filter)';
      }
    } else {
      // Hybride: start ALTIJD eerst met Precisie (tenzij handmatig al overgedragen aan NN)
      hybridHandedOffToNn = false;
      if (state.bestEver && state.bestEver.rawTransitions && state.bestEver.rawTransitions.length > 0) {
        state.learningMode = 'precision-1000hz';
        learner.corners = [];
      } else if (state.seedLap && state.seedLap.rawTransitions && state.seedLap.rawTransitions.length > 0) {
        state.learningMode = 'precision-1000hz';
        state.bestEver = makeCandidate({ genes: state.seedLap.genes, rawTransitions: state.seedLap.rawTransitions });
        learner.corners = [];
      } else {
        state.learningMode = 'frontier-nes';
      }
      state.learningNote = 'Modus: 🔀 Hybride (Fase 1: ⚡ Precisie legt grote lijnen → Fase 2: 🧠 Neuraal Netwerk)';
    }
    emit('settings');
  }

  // Multi-Source Continual Pre-Training: verzamelt (18 sensoren -> W/A/S/D) uit gekozen bron(nen),
  // voegt ze toe aan de persistente Replay Buffer (nnDataset) en traint de BESTAANDE gewichten door!
  async function pretrainNnFromReference(sourceMode = 'all') {
    if (!nnEngine || !nnSession || !nnDataset) return false;
    state.statusText = `🎓 Verzamelt trainingsdata (${sourceMode})...`;
    emit('progress');

    const jobsToCollect = []; // [{ key, label, source, priority, finishMs, carRecording }]

    const wantAll = sourceMode === 'all';
    const wantHuman = wantAll || sourceMode === 'human';
    const wantEditor = wantAll || sourceMode === 'editor';
    const wantLb = wantAll || sourceMode === 'leaderboard';
    const wantDatasetOnly = sourceMode === 'dataset';

    try {
      if (wantHuman) {
        const laps = clock.getHumanLaps ? clock.getHumanLaps() : state.humanLaps;
        const humanCandidates = [];
        if (laps?.bestCompleted?.transitions?.length) humanCandidates.push({ lap: laps.bestCompleted, tag: 'best' });
        if (laps?.lastCompleted?.transitions?.length && laps.lastCompleted !== laps.bestCompleted) {
          humanCandidates.push({ lap: laps.lastCompleted, tag: 'last' });
        }
        if (humanCandidates.length === 0 && laps?.lastPartial?.transitions?.length) {
          humanCandidates.push({ lap: laps.lastPartial, tag: 'partial' });
        }
        for (const item of humanCandidates) {
          const rec = await physicsPool.encodeTransitionsToRecording(item.lap.transitions);
          const dur = item.lap.finishMs || item.lap.durationMs || 8000;
          jobsToCollect.push({
            key: `human_${item.tag}_${Math.round(dur)}`,
            label: `Jouw ronde (${(dur / 1000).toFixed(2)}s)`,
            source: 'human',
            priority: 3,
            finishMs: item.lap.finishMs ?? null,
            carRecording: rec,
          });
        }
      }

      if (wantEditor) {
        let trans = null;
        let lbl = 'Editor / WR';
        if (core.state.tasEvents && core.state.tasEvents.length > 0) {
          const parsed = tasEventsToTransitions(core.state.tasEvents);
          if (parsed?.transitions?.length) trans = parsed.transitions;
        }
        if (!trans && state.seedLap?.rawTransitions?.length) {
          trans = state.seedLap.rawTransitions;
          lbl = state.seedLap.label || 'Basisronde';
        }
        if (trans && trans.length > 0) {
          const rec = await physicsPool.encodeTransitionsToRecording(trans);
          jobsToCollect.push({
            key: `editor_${trans.length}_${trans[trans.length - 1]?.frame || 0}`,
            label: lbl,
            source: 'editor',
            priority: 3,
            finishMs: state.seedLap?.finishMs ?? null,
            carRecording: rec,
          });
        }
      }

      if (wantLb) {
        let lb = clock.getLeaderboardSummary?.() || state.leaderboard;
        let recs = lb?.recordings || [];
        if (recs.length === 0 && typeof clock.fetchLeaderboardRecordings === 'function') {
          try {
            const fetched = await clock.fetchLeaderboardRecordings(5);
            recs = fetched?.recordings || [];
          } catch (_) {}
        }
        const validLb = recs.filter((r) => typeof r.recording === 'string' && r.recording.length > 10).slice(0, 5);
        for (let i = 0; i < validLb.length; i++) {
          const r = validLb[i];
          jobsToCollect.push({
            key: `lb_${i}_${r.frames || 0}`,
            label: `#${i + 1} ${r.nickname || 'Ghost'} (${r.frames ? (r.frames / 1000).toFixed(3) + 's' : 'WR'})`,
            source: 'leaderboard',
            priority: i === 0 ? 4 : 2,
            finishMs: r.frames ?? null,
            carRecording: r.recording,
          });
        }
      }

      if (wantAll && state.bestEver?.rawTransitions?.length > 1) {
        const rec = await physicsPool.encodeTransitionsToRecording(state.bestEver.rawTransitions);
        jobsToCollect.push({
          key: state.bestEver.finished ? 'champion_best_finish' : 'champion_best_progress',
          label: state.bestEver.finished && state.bestEver.finishMs
            ? `Champion (${(state.bestEver.finishMs / 1000).toFixed(3)}s)`
            : `Champion (CP ${state.bestEver.maxCp})`,
          source: 'champion',
          priority: state.bestEver.finished ? 4 : 2,
          finishMs: state.bestEver.finishMs ?? null,
          carRecording: rec,
        });
      }

      let newlyAdded = 0;
      let maxDur = 0;
      for (let i = 0; i < jobsToCollect.length; i++) {
        const j = jobsToCollect[i];
        state.statusText = `🎓 Samples ophalen (${i + 1}/${jobsToCollect.length}): ${j.label}...`;
        emit('progress');
        try {
          const { summary, samples } = await physicsPool.collectImitationSamples(j.carRecording, 45000);
          if (samples && samples.length >= 15) {
            const dur = summary?.finishMs || summary?.survivedMs || 0;
            if (dur > maxDur) maxDur = dur;
            newlyAdded += nnEngine.addRunSamplesToDataset(
              nnDataset,
              {
                key: j.key,
                label: j.label,
                source: j.source,
                priority: j.priority,
                finishMs: j.finishMs ?? (summary?.finished ? summary.finishMs : null),
              },
              samples
            );
          }
        } catch (_) {}
      }

      syncDatasetStats();
      const allFlat = nnEngine.getFlatDatasetSamples(nnDataset);
      if (allFlat.length < 15) {
        state.statusText = wantDatasetOnly
          ? 'Nog geen opgeslagen trainingsdata op deze map! Kies eerst Alle bronnen / Leaderboard / Mijn ronde.'
          : 'Geen bruikbare trainingsdata gevonden! Rijd 1 ronde of open een track met een openbaar leaderboard.';
        emit('progress');
        return false;
      }

      if (maxDur > 0) {
        const neededHorizon = Math.min(config.maxHorizonSec, Math.max(config.horizonSec, Math.ceil((maxDur + 1800) / 500) * 0.5));
        config.horizonSec = neededHorizon;
      }

      // Continual Backpropagation: bouw VERDER op de bestaande NN-gewichten met ALLE oude + nieuwe data!
      const epochs = nnSession.pretrained ? 95 : 130;
      const lr = nnSession.pretrained ? 0.008 : 0.012;
      state.statusText = `🎓 Backpropagation (${epochs} epochs) op ${nnDataset.totalSamples} frames (${nnDataset.runs.length} runs)...`;
      emit('progress');
      await new Promise((r) => orig.setTimeout(r, 15));

      const startWeights = nnSession.bestWeights || nnSession.mean;
      const res = nnEngine.trainImitation(startWeights, allFlat, { epochs, lr });
      nnSession.mean = new Float32Array(res.weights);
      nnSession.bestWeights = new Float32Array(res.weights);
      nnSession.bestFitness = -1; // Meet exacte nieuwe WASM-fitness op de eerstvolgende generatie
      nnSession.sigma = Math.min(nnSession.sigma || 0.08, 0.075);
      nnSession.pretrained = true;
      nnSession.lastLoss = res.loss;
      nnSession.lastAccuracy = res.accuracy;

      state.nnStats.sigma = nnSession.sigma;
      state.nnStats.pretrained = true;
      state.nnStats.imitationInfo = `📚 ${nnDataset.totalSamples} frames (${nnDataset.runs.length} runs) • ${res.accuracy}% match (loss ${res.loss})`;
      if (state.trackHash) {
        persistDatasetForTrack(state.trackHash);
        persistNnWeightsForTrack(state.trackHash);
      }

      if (config.aiMode === 'precision') config.aiMode = 'hybrid';
      state.learningMode = 'nn-closed-loop';
      const newTxt = newlyAdded > 0 ? `+${newlyAdded} nieuw → ` : '';
      state.learningNote = `🎓 NN doorgetraind (${newTxt}${nnDataset.totalSamples} frames uit ${nnDataset.runs.length} runs, ${res.accuracy}% match)!`;
      state.statusText = state.nnStats.imitationInfo;
      emit('seed');
      return true;
    } catch (err) {
      state.statusText = `Pre-train fout: ${err?.message || err}`;
      emit('progress');
      return false;
    }
  }

  function clearNnDataset() {
    if (!nnEngine) return;
    nnDataset = nnEngine.createDataset();
    syncDatasetStats();
    state.nnStats.imitationInfo = 'Dataset gewist (NN-gewichten behouden tot Reset)';
    if (state.trackHash) {
      try {
        const all = loadSavedDatasetsMap();
        delete all[state.trackHash];
        localStorage.setItem(NN_DATASET_STORAGE_KEY, JSON.stringify(all));
      } catch (_) {}
    }
    emit('settings');
  }

  function setAutoLearnNewData(val) {
    config.autoLearnNewData = Boolean(val);
    emit('settings');
  }

  async function handoffPrecisionToNn(fromAuto = false) {
    if (!nnEngine || !nnSession || !state.bestEver?.rawTransitions?.length) return false;
    state.statusText = '🔀 Draagt Precisie-lijn over aan 🧠 Neuraal Netwerk (Backprop pre-train)...';
    emit('progress');
    try {
      const rec = await physicsPool.encodeTransitionsToRecording(state.bestEver.rawTransitions);
      await ingestRecordingIntoDataset(
        rec,
        {
          key: state.bestEver.finished ? 'champion_best_finish' : 'champion_best_progress',
          label: state.bestEver.finished && state.bestEver.finishMs
            ? `Precisie Champion (${(state.bestEver.finishMs / 1000).toFixed(3)}s)`
            : `Precisie Champion (CP ${state.bestEver.maxCp})`,
          source: 'champion',
          priority: 4,
          finishMs: state.bestEver.finishMs ?? null,
        },
        {
          background: false,
          consolidate: true,
          meanOnlyWhileRunning: false,
          epochs: 100,
          lr: 0.009,
        }
      );
      nnSession.sigma = 0.075;
      state.nnStats.sigma = nnSession.sigma;
      state.learningMode = 'nn-closed-loop';
      state.stagnationGens = 0;
      hybridHandedOffToNn = true;
      const tStr = state.bestEver.finished && state.bestEver.finishMs
        ? `${(state.bestEver.finishMs / 1000).toFixed(3)}s`
        : `CP ${state.bestEver.maxCp} (${state.bestEver.usefulDist}m)`;
      state.learningNote = fromAuto
        ? `🔀 Hybride Fase 2: Precisie-lijn (${tStr}) overgedragen aan 🧠 Neuraal Netwerk!`
        : `🧠 Precisie-lijn (${tStr}) in NN getraind — Neuraal Netwerk neemt het over!`;
      state.statusText = state.learningNote;
      emit('settings');
      return true;
    } catch (_) {
      state.learningMode = 'nn-closed-loop';
      emit('settings');
      return true;
    }
  }

  function polishNnOn1000Hz() {
    if (!state.bestEver || !state.bestEver.rawTransitions || state.bestEver.rawTransitions.length === 0) {
      return false;
    }
    config.aiMode = 'precision';
    state.learningMode = 'precision-1000hz';
    learner.corners = [];
    state.stagnationGens = 0;
    const tStr = state.bestEver.finished && state.bestEver.finishMs
      ? `${(state.bestEver.finishMs / 1000).toFixed(3)}s`
      : `CP ${state.bestEver.maxCp} (${state.bestEver.usefulDist}m)`;
    state.learningNote = `⚡ Beste NN-run (${tStr}) overgezet naar 1000Hz WR-tuner!`;
    state.statusText = state.learningNote;
    emit('settings');
    return true;
  }

  function setSwarm3dVisible(val) {
    config.showSwarm3d = typeof val === 'boolean' ? val : !config.showSwarm3d;
    physicsPool?.sendSwarmCommand({ action: 'setEnabled', value: config.showSwarm3d });
    emit('swarm3d');
  }

  function setAutoRespawnLive(val) {
    config.autoRespawnLive = Boolean(val);
    emit('settings');
  }

  // Live instellingen aanpassen TIJDENS evolutie (zonder te hoeven stoppen!)
  function updateConfigLive(partial = {}) {
    const maxCpu = Math.max(4, Math.min(24, navigator.hardwareConcurrency || 8));
    const prevMut = config.mutationRate || 0.14;
    const changed = [];

    if (partial.populationSize !== undefined) {
      const v = Math.max(10, Math.min(200, Math.round(Number(partial.populationSize) || 30)));
      if (v !== config.populationSize) {
        config.populationSize = v;
        changed.push(`${v} bots`);
      }
    }
    if (partial.workerCount !== undefined) {
      const v = Math.max(1, Math.min(maxCpu, Math.round(Number(partial.workerCount) || 4)));
      if (v !== config.workerCount) {
        config.workerCount = v;
        changed.push(`${v} workers`);
      }
    }
    if (partial.eliteCount !== undefined) {
      const v = Math.max(1, Math.min(15, Math.round(Number(partial.eliteCount) || 4)));
      if (v !== config.eliteCount) {
        config.eliteCount = v;
        changed.push(`${v} elites`);
      }
    }
    if (partial.mutationRate !== undefined) {
      const v = Math.max(0.01, Math.min(0.5, Number(partial.mutationRate) || 0.14));
      if (Math.abs(v - config.mutationRate) > 0.0001) {
        config.mutationRate = v;
        const ratio = Math.max(0.25, Math.min(4.0, v / Math.max(0.01, prevMut)));
        // Pas live NN sigma én 1000Hz/NES stapgrootte direct aan!
        if (nnSession) {
          nnSession.sigma = Math.max(0.02, Math.min(0.35, v));
          state.nnStats.sigma = Math.round(nnSession.sigma * 1000) / 1000;
        }
        for (const c of learner.corners) {
          c.sigma = Math.max(2, Math.min(95, Math.round(c.sigma * ratio)));
          c.durSigma = Math.max(2, Math.min(95, Math.round(c.durSigma * ratio)));
        }
        for (let i = 0; i < learner.stepSigma.length; i++) {
          learner.stepSigma[i] = Math.max(0.15, Math.min(1.35, learner.stepSigma[i] * ratio));
        }
        changed.push(`Mut ${Math.round(v * 100)}%`);
      }
    }
    if (partial.horizonSec !== undefined) {
      const v = Math.max(3, Math.min(config.maxHorizonSec, Number(partial.horizonSec) || 8));
      if (Math.abs(v - config.horizonSec) > 0.01) {
        config.horizonSec = v;
        changed.push(`${v}s`);
      }
    }
    if (partial.autoExtendHorizon !== undefined) {
      const v = Boolean(partial.autoExtendHorizon);
      if (v !== config.autoExtendHorizon) {
        config.autoExtendHorizon = v;
        changed.push(v ? 'Auto+ aan' : 'Auto+ uit');
      }
    }

    if (changed.length > 0 && state.running) {
      state.learningNote = `⚙️ Live aangepast (${changed.join(', ')}) — actief vanaf volgende gen!`;
    }
    emit('settings');
  }

  // Nacht / Eco-Modus: pauzeert 3D WebGL-rendering (GPU ~0%) + halveert CPU-piek + koelpauze
  function setEcoMode(enabled) {
    const next = typeof enabled === 'boolean' ? enabled : !config.ecoMode;
    if (next === config.ecoMode) return;
    config.ecoMode = next;
    const maxCpu = Math.max(4, Math.min(24, navigator.hardwareConcurrency || 8));

    if (next) {
      preEcoBackup = {
        showSwarm3d: config.showSwarm3d,
        workerCount: config.workerCount,
      };
      // 1. Pauzeer PolyTrack's 3D WebGL-renderer (headless WASM workers blijven gewoon doorlopen!)
      clock.setPaused(true);
      // 2. Schakel 3D Swarm overlay uit
      config.showSwarm3d = false;
      physicsPool?.sendSwarmCommand({ action: 'setEnabled', value: false });
      // 3. Zet CPU-workers op zuinige sweet-spot (~50% threads -> veel lagere spanning/wattage!)
      const ecoWorkers = Math.max(2, Math.floor(maxCpu / 2));
      if (config.workerCount > ecoWorkers) {
        config.workerCount = ecoWorkers;
      }
      state.learningNote = `🌙 Nacht/Eco-modus AAN: 3D GPU gepauzeerd, ${config.workerCount} zuinige workers + auto-save actief`;
    } else {
      clock.setPaused(false);
      if (preEcoBackup) {
        config.showSwarm3d = preEcoBackup.showSwarm3d;
        config.workerCount = preEcoBackup.workerCount;
        physicsPool?.sendSwarmCommand({ action: 'setEnabled', value: config.showSwarm3d });
        preEcoBackup = null;
      }
      state.learningNote = `☀️ Eco-modus UIT: 3D view hervat (${config.workerCount} workers)`;
    }
    emit('settings');
  }

  // Exacte 1000Hz bit-voor-bit playback van de ECHTE bestEver Champion op jouw eigen auto!
  async function playBestLive() {
    if (!state.bestEver) return false;
    if (config.ecoMode) setEcoMode(false);
    core.stopPlayback();
    core.stopRecording();
    clock.setPaused(false);
    clock.setTimeScale(1.0);

    try {
      const champ = state.bestEver;
      const carRecording =
        champ.rawTransitions && champ.rawTransitions.length > 0
          ? await physicsPool.encodeTransitionsToRecording(champ.rawTransitions)
          : await physicsPool.encodeGenomeToRecording(champ.genes, STEP_MS);

      physicsPool?.sendSwarmCommand({ action: 'restartLoop' });
      swarmLoopState.startRealMs = orig.perfNow();
      const ok = clock.playExactRecording(carRecording);
      if (ok) {
        const label = champ.finished && champ.finishMs
          ? `${(champ.finishMs / 1000).toFixed(3)}s`
          : `CP ${champ.maxCp} (${champ.usefulDist}m)`;
        state.statusText = `▶ Exacte 1000Hz playback van Champion (${label})`;
        emit('progress');
        return true;
      }
    } catch (err) {
      console.error('[PolyTrack AI] Exact playback error:', err);
    }

    // Nood-fallback naar TAS editor playback
    const events = genomeToTasEvents(state.bestEver);
    core.importEvents(events);
    clock.resetCarToStart();
    orig.setTimeout(() => core.startPlayback(), 150);
    return true;
  }

  function loadBestIntoEditor() {
    if (!state.bestEver) return false;
    const events = genomeToTasEvents(state.bestEver);
    if (Array.isArray(state.bestEver.rawTransitions) && state.bestEver.rawTransitions.length > 0) {
      core.state.lastImportTransitionsMs = state.bestEver.rawTransitions.map((t) => ({ ...t }));
      core.state.lastImportDurationMs = state.bestEver.finishMs || state.bestEver.survivedMs || 0;
      core.importEvents(events, true);
    } else {
      core.importEvents(events);
    }
    return true;
  }

  function saveBestToRuns() {
    if (!state.bestEver) return false;
    const events = genomeToTasEvents(state.bestEver);
    core.importEvents(events);
    const label = state.bestEver.finished
      ? `AI Gen${state.bestEver.generation} (${(state.bestEver.finishMs / 1000).toFixed(3)}s)`
      : `AI Gen${state.bestEver.generation} (CP${state.bestEver.maxCp} / ${state.bestEver.usefulDist}m)`;
    const tel = clock.getTelemetry();
    core.saveRun(label, tel.trackName || core.state.currentTrack || 'Summer 1');
    return true;
  }

  // =========================================================================
  // 9. 2D TOP-DOWN SWARM MINI-KAART & FITNESS-GRAFIEK
  // =========================================================================
  function renderSwarmCanvas(canvas) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;

    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, w, h);

    const pop = state.population;
    const drawList = pop.filter((b) => b.path && b.path.length >= 2);
    if (state.bestEver && state.bestEver.path && state.bestEver.path.length >= 2) {
      drawList.push(state.bestEver);
    }

    if (!drawList.length) {
      ctx.fillStyle = '#64748b';
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Start evolutie om alle auto-lijnen op 1 map te zien', w / 2, h / 2);
      return;
    }

    let minX = -10, maxX = 10, minY = -10, maxY = 10;
    for (const bot of drawList) {
      for (const p of bot.path) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }

    const spanX = Math.max(10, maxX - minX);
    const spanY = Math.max(10, maxY - minY);
    const scale = Math.min((w - 24) / spanX, (h - 24) / spanY);
    const offX = (w - spanX * scale) / 2 - minX * scale;
    const offY = (h - spanY * scale) / 2 - minY * scale;
    const toPx = (x, y) => [x * scale + offX, y * scale + offY];

    for (let i = 0; i < drawList.length; i++) {
      const bot = drawList[i];
      const isBest = bot === state.bestEver || bot.meta?.role === 'champion';
      const isCrashed = bot.reason === 'crashed' || bot.reason === 'fell' || bot.reason === 'flipped';

      ctx.beginPath();
      const [sx, sy] = toPx(bot.path[0].x, bot.path[0].y);
      ctx.moveTo(sx, sy);
      for (let j = 1; j < bot.path.length; j++) {
        const [px, py] = toPx(bot.path[j].x, bot.path[j].y);
        ctx.lineTo(px, py);
      }

      ctx.strokeStyle = isBest
        ? '#4ade80'
        : bot.finished
          ? '#facc15'
          : isCrashed
            ? 'rgba(248, 113, 113, 0.35)'
            : 'rgba(96, 165, 250, 0.35)';
      ctx.lineWidth = isBest ? 2.4 : 1.0;
      ctx.stroke();

      const last = bot.path[bot.path.length - 1];
      const [lx, ly] = toPx(last.x, last.y);
      ctx.fillStyle = isBest ? '#4ade80' : isCrashed ? '#ef4444' : '#38bdf8';
      ctx.beginPath();
      ctx.arc(lx, ly, isBest ? 3.5 : 2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Time-Loss Heatmap overlay op de 2D mini-kaart (Groen = snel, Geel/Rood = tijdverlies vs Leaderboard Ghost!)
    const hmPts = state.heatmap?.enabled ? state.heatmap.points : null;
    if (hmPts && hmPts.length >= 2) {
      for (let j = 1; j < hmPts.length; j++) {
        const [x0, y0] = toPx(hmPts[j - 1].rx, hmPts[j - 1].rz);
        const [x1, y1] = toPx(hmPts[j].rx, hmPts[j].rz);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.strokeStyle = heatToRgb(hmPts[j].heat);
        ctx.lineWidth = 3.0;
        ctx.stroke();
      }
      for (const hs of state.heatmap.hotspots || []) {
        const [hx, hy] = toPx(hs.rx, hs.rz);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(hx, hy, 5.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    const [ox, oy] = toPx(0, 0);
    ctx.fillStyle = '#f97316';
    ctx.beginPath();
    ctx.arc(ox, oy, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  function renderFitnessChart(canvas) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;

    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, w, h);

    const hist = state.history;
    if (hist.length === 0) {
      ctx.fillStyle = '#64748b';
      ctx.font = '10px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Champion & Gemiddelde verschijnen na Gen 1', w / 2, h / 2 + 3);
      return;
    }

    const minF = Math.min(...hist.map((d) => Math.min(d.avgFitness, d.bestFitness)));
    const maxF = Math.max(minF + 100, ...hist.map((d) => d.bestFitness));
    const pad = 8;

    const plotLine = (getter, color) => {
      ctx.beginPath();
      hist.forEach((d, idx) => {
        const x = pad + (hist.length === 1 ? (w - 2 * pad) / 2 : (idx / (hist.length - 1)) * (w - 2 * pad));
        const y = h - pad - ((getter(d) - minF) / (maxF - minF)) * (h - 2 * pad);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
    };

    plotLine((d) => d.avgFitness, 'rgba(96, 165, 250, 0.55)');
    plotLine((d) => d.bestFitness, '#4ade80');
  }

  function sampleCandidateBitsAt(cand, tMs) {
    if (!cand) return 0;
    const frame = Math.max(0, Math.floor(tMs));
    const tr = cand.rawTransitions;
    if (Array.isArray(tr) && tr.length > 0) {
      if (frame < tr[0].frame) return 0;
      let lo = 0;
      let hi = tr.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (tr[mid].frame <= frame) lo = mid;
        else hi = mid - 1;
      }
      return tr[lo].bits || 0;
    }
    const genes = cand.genes;
    if (Array.isArray(genes) && genes.length > 0) {
      const idx = Math.min(genes.length - 1, Math.floor(frame / STEP_MS));
      const g = genes[idx];
      if (!g) return 0;
      let bits = 0;
      if (g.throttle === 1) bits |= 1;
      else if (g.throttle === -1) bits |= 4;
      else if (g.throttle === 2) bits |= 5;
      if (g.steer === 1) bits |= 2;
      else if (g.steer === -1) bits |= 8;
      return bits;
    }
    return 0;
  }

  function getActiveBotInputState() {
    const cand = state.bestEver || state.population[0];
    if (!cand) return null;
    if (!state.running && state.generation === 0 && !(ns.swarm3d?.state?.bots?.length > 0)) {
      return null;
    }

    let tMs;
    if (ns.swarm3d && typeof ns.swarm3d.getPlaybackTimeMs === 'function' && ns.swarm3d.state?.bots?.length > 0) {
      tMs = ns.swarm3d.getPlaybackTimeMs();
    } else {
      const tel = clock.getTelemetry();
      const live = tel?.carState;
      if (live && live.hasStarted && live.frames > 15) {
        tMs = live.frames;
      } else {
        const span = Math.max(2500, swarmLoopState.maxDurationMs + 900);
        tMs = (orig.perfNow() - swarmLoopState.startRealMs) % span;
      }
    }

    const maxActiveMs = cand.finishMs || cand.survivedMs || swarmLoopState.maxDurationMs;
    if (tMs > maxActiveMs + 80) {
      return {
        up: false,
        right: false,
        down: false,
        left: false,
        brake: false,
        bits: 0,
        tMs,
        source: 'ai-best',
        label: `AI BEST • ${(maxActiveMs / 1000).toFixed(1)}s`,
      };
    }

    const bits = sampleCandidateBitsAt(cand, tMs);
    return {
      up: !!(bits & 1),
      right: !!(bits & 2),
      down: !!(bits & 4),
      left: !!(bits & 8),
      brake: false,
      bits,
      tMs,
      source: 'ai-best',
      label: `AI BEST • ${(tMs / 1000).toFixed(1)}s`,
    };
  }

  function triggerCrashEscape() {
    const champ = state.bestEver;
    if (!champ) return false;

    const crashMs = champ.crashTimeMs || champ.survivedMs || (config.horizonSec * 1000);
    // Zorg voor genoeg horizon ná de muur zodat bots die overleven echt door kunnen rijden!
    const neededSec = Math.min(config.maxHorizonSec, Math.max(config.horizonSec, Math.ceil((crashMs + 8000) / 1000)));
    config.horizonSec = neededSec;
    const geneCount = Math.ceil((config.horizonSec * 1000) / STEP_MS);

    if (state.learningMode === 'nn-closed-loop' && nnSession) {
      // Als we vastzitten in NN op een muur: converteer de Champion naar Frontier Crash-Escape
      // (tenzij de gebruiker puur NN wil forceren; bij hybrid of crash schakelen we slim naar backtrack!)
      if (!champ.finished && champ.rawTransitions && champ.rawTransitions.length > 1) {
        const genes = transitionsToGenes(champ.rawTransitions, Math.max(crashMs + 6000, config.horizonSec * 1000));
        champ.genes = genes;
        ensureFrontierPolicyLength(geneCount);
        for (let i = 0; i < Math.min(geneCount, genes.length); i++) {
          learner.steerMean[i] = genes[i].steer;
          learner.throttleMean[i] = genes[i].throttle === 2 ? -0.25 : genes[i].throttle;
          learner.steerVel[i] = 0;
          learner.throttleVel[i] = 0;
        }
        state.learningMode = 'frontier-nes';
        hybridHandedOffToNn = false;
      } else {
        // Pure NN escape burst: verhoog sigma en schud rem-/stuur-bias wakker
        nnSession.sigma = 0.26;
        nnSession.stagnation = Math.max(nnSession.stagnation, 8);
      }
    }

    // Activeer diepe Crash-Backtrack (remmen, brake-drift, coast & andere aanrijdlijn 1.5s-6.5s vóór de muur!)
    state.stagnationGens = Math.max(state.stagnationGens + 5, 9);
    const fIdx = Math.min(geneCount - 1, Math.floor(crashMs / STEP_MS));
    ensureFrontierPolicyLength(geneCount);
    for (let i = Math.max(4, fIdx - 110); i <= Math.min(geneCount - 1, fIdx + 20); i++) {
      learner.stepSigma[i] = 1.35;
      if (i >= fIdx - 60 && i <= fIdx) {
        learner.throttleMean[i] = Math.min(learner.throttleMean[i] ?? 0.95, 0.2);
      }
    }

    state.learningNote = `🔓 Crash-Escape actief! Horizon=${config.horizonSec}s • Diepe rem/drift backtrack vóór ${(crashMs / 1000).toFixed(1)}s`;
    emit('mode');
    return true;
  }

  ns.evolverInitialized = true;
  ns.evolver = {
    config,
    state,
    onChange: (fn) => listeners.add(fn),
    startEvolution,
    stopEvolution,
    resetEvolution,
    triggerCrashEscape,
    seedFromHumanLap,
    seedFromEditor,
    seedFromImportedTransitions,
    seedFromLeaderboard,
    playLeaderboardEntry,
    setUseLeaderboardSeed,
    loadHeatmapReference,
    setHeatmapEnabled,
    clearSeed,
    setSwarm3dVisible,
    setAutoRespawnLive,
    updateConfigLive,
    setEcoMode,
    setAiMode,
    pretrainNnFromReference,
    clearNnDataset,
    setAutoLearnNewData,
    handoffPrecisionToNn,
    polishNnOn1000Hz,
    playBestLive,
    loadBestIntoEditor,
    saveBestToRuns,
    getActiveBotInputState,
    renderSwarmCanvas,
    renderFitnessChart,
  };
})();
