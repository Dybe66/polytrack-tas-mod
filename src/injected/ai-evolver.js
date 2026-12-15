(function () {
  'use strict';

  const ns = window.__PolyTrackTAS;
  if (!ns || !ns.isTopFrame || ns.evolverInitialized) return;

  const { clock, core, orig } = ns;

  const STEP_MS = 120; // 120ms per stuur/gas-gen (~8.3 beslissingen/sec)

  const config = {
    populationSize: 25,
    parallelLanes: 6, // Aantal bots dat écht tegelijkertijd rijdt (1, 4, 6, 9, 12)
    eliteCount: 4,
    mutationRate: 0.12,
    evalTimeScale: 2.0,
    horizonSec: 6.0,
    maxHorizonSec: 28.0,
    autoExtendHorizon: true,
    stuckSpeedThreshold: 12,
    stuckTimeoutMs: 900,
    launchGraceMs: 850,
  };

  const state = {
    running: false,
    generation: 0,
    completedBots: 0,
    activeLaneCount: 0,
    arenaVisible: true,
    population: [],
    bestEver: null,
    history: [],
    statusText: 'Klaar om te starten (25 bots/gen, 6 tegelijk)',
  };

  const listeners = new Set();
  let evalLoopTimer = null;
  let pendingBotIndices = [];
  const laneRuns = new Map(); // laneId (number | 'main') -> activeRun object
  let arenaEl = null;
  let builtLaneCount = 0;

  function emit(topic = 'all') {
    for (const fn of listeners) {
      try {
        fn(topic, state, config);
      } catch (e) {
        console.error('[PolyTrack AI Evolver] Listener error:', e);
      }
    }
  }

  function resolveGameBaseUrl() {
    const mainIframe = document.querySelector('#iframe-container, iframe[src*="polytrack"]');
    if (mainIframe && mainIframe.src) {
      return mainIframe.src.split('#')[0];
    }
    if (/polytrack-\d+/i.test(window.location.pathname)) {
      return window.location.origin + window.location.pathname;
    }
    return 'https://polytrack-game.com/polytrack-063/';
  }

  // =========================================================================
  // 1. PARALLEL ARENA OVERLAY (MEERDERE AUTO'S TEGELIJK OP EIGEN IFRAME-LANES)
  // =========================================================================
  function ensureArena(laneCount) {
    if (laneCount <= 1) {
      destroyArena();
      return;
    }
    if (arenaEl && builtLaneCount === laneCount) {
      arenaEl.style.display = state.arenaVisible ? 'flex' : 'none';
      return;
    }

    destroyArena();
    clock.clearLaneRegistry();

    const baseUrl = resolveGameBaseUrl();
    const cols = laneCount <= 4 ? 2 : laneCount <= 9 ? 3 : 4;

    const overlay = document.createElement('div');
    overlay.id = 'pt-arena-overlay';
    overlay.style.cssText = `
      position: fixed;
      inset: 12px 368px 12px 12px;
      background: rgba(10, 15, 28, 0.94);
      border: 1px solid rgba(59, 130, 246, 0.45);
      border-radius: 12px;
      z-index: 2147483640;
      display: ${state.arenaVisible ? 'flex' : 'none'};
      flex-direction: column;
      overflow: hidden;
      pointer-events: auto;
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
      font-family: 'Segoe UI', system-ui, sans-serif;
      color: #f1f5f9;
    `;

    const header = document.createElement('div');
    header.style.cssText = `
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 12px;
      background: rgba(30, 41, 59, 0.95);
      border-bottom: 1px solid rgba(148, 163, 184, 0.2);
      font-size: 12px;
      font-weight: 600;
    `;
    header.innerHTML = `
      <span>⚡ Parallelle AI Arena — <span style="color:#60a5fa;">${laneCount} bots tegelijk</span></span>
      <div style="display:flex;gap:6px;">
        <button id="pt-arena-min-btn" style="background:#334155;color:#fff;border:1px solid rgba(148,163,184,0.3);border-radius:5px;padding:3px 8px;font-size:11px;cursor:pointer;">Minimaliseren</button>
      </div>
    `;
    overlay.appendChild(header);

    const grid = document.createElement('div');
    grid.id = 'pt-arena-grid';
    grid.style.cssText = `
      flex: 1;
      display: grid;
      grid-template-columns: repeat(${cols}, 1fr);
      gap: 6px;
      padding: 6px;
      min-height: 0;
    `;

    for (let i = 0; i < laneCount; i++) {
      const cell = document.createElement('div');
      cell.style.cssText = `
        position: relative;
        background: #020617;
        border: 1px solid rgba(148, 163, 184, 0.22);
        border-radius: 8px;
        overflow: hidden;
        min-height: 0;
      `;

      const iframe = document.createElement('iframe');
      iframe.id = `pt-lane-iframe-${i}`;
      iframe.src = `${baseUrl}#pt-lane=${i}`;
      iframe.style.cssText = 'width:100%;height:100%;border:none;display:block;';
      iframe.allow = 'autoplay';
      cell.appendChild(iframe);

      const badge = document.createElement('div');
      badge.id = `pt-lane-badge-${i}`;
      badge.style.cssText = `
        position: absolute;
        top: 6px;
        left: 6px;
        background: rgba(15, 23, 42, 0.84);
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 6px;
        padding: 3px 7px;
        font-family: ui-monospace, monospace;
        font-size: 10.5px;
        color: #e2e8f0;
        pointer-events: none;
      `;
      badge.textContent = `Lane ${i + 1} • Laden...`;
      cell.appendChild(badge);

      grid.appendChild(cell);
    }

    overlay.appendChild(grid);
    document.body.appendChild(overlay);

    header.querySelector('#pt-arena-min-btn').addEventListener('click', () => {
      toggleArenaVisibility(false);
    });

    arenaEl = overlay;
    builtLaneCount = laneCount;
  }

  function destroyArena() {
    if (arenaEl) {
      arenaEl.remove();
      arenaEl = null;
    }
    builtLaneCount = 0;
    clock.clearLaneRegistry();
  }

  function toggleArenaVisibility(forceVal) {
    state.arenaVisible = typeof forceVal === 'boolean' ? forceVal : !state.arenaVisible;
    if (arenaEl) {
      arenaEl.style.display = state.arenaVisible ? 'flex' : 'none';
    }
    emit('arena');
  }

  function updateLaneBadge(laneId, text, highlight = false) {
    if (laneId === 'main') return;
    const badge = document.getElementById(`pt-lane-badge-${laneId}`);
    if (!badge) return;
    badge.textContent = text;
    badge.style.borderColor = highlight ? '#4ade80' : 'rgba(148, 163, 184, 0.3)';
    badge.style.color = highlight ? '#4ade80' : '#e2e8f0';
  }

  // =========================================================================
  // 2. GENOME & EVOLUTIE OPERATOREN
  // =========================================================================
  function randomGene() {
    const rT = Math.random();
    const throttle = rT < 0.88 ? 1 : rT < 0.96 ? 0 : -1;
    const rS = Math.random();
    const steer = rS < 0.28 ? -1 : rS < 0.72 ? 0 : 1;
    return { steer, throttle };
  }

  function createRandomGenome(geneCount) {
    const genes = [];
    for (let i = 0; i < geneCount; i++) {
      if (i < 5) {
        genes.push({ steer: 0, throttle: 1 });
      } else if (i > 5 && Math.random() < 0.55) {
        genes.push({ ...genes[i - 1] });
      } else {
        genes.push(randomGene());
      }
    }
    return {
      id: 'g_' + Math.random().toString(36).slice(2, 8),
      genes,
      fitness: 0,
      usefulDist: 0,
      maxCp: 0,
      finished: false,
      finishMs: null,
      survivedMs: 0,
      path: [],
    };
  }

  function cloneGenome(g, targetLength) {
    const genes = g.genes.map((x) => ({ steer: x.steer, throttle: x.throttle }));
    while (genes.length < targetLength) {
      genes.push(randomGene());
    }
    return {
      id: 'g_' + Math.random().toString(36).slice(2, 8),
      genes: genes.slice(0, targetLength),
      fitness: 0,
      usefulDist: 0,
      maxCp: 0,
      finished: false,
      finishMs: null,
      survivedMs: 0,
      path: [],
    };
  }

  function tournamentSelect(pop, k = 3) {
    let best = pop[Math.floor(Math.random() * pop.length)];
    for (let i = 1; i < k; i++) {
      const cand = pop[Math.floor(Math.random() * pop.length)];
      if (cand.fitness > best.fitness) best = cand;
    }
    return best;
  }

  function crossover(p1, p2, targetLength) {
    const cut = Math.floor(Math.random() * targetLength);
    const genes = [];
    for (let i = 0; i < targetLength; i++) {
      const src = i < cut ? p1.genes[i] : p2.genes[i];
      genes.push(src ? { steer: src.steer, throttle: src.throttle } : randomGene());
    }
    return {
      id: 'g_' + Math.random().toString(36).slice(2, 8),
      genes,
      fitness: 0,
      usefulDist: 0,
      maxCp: 0,
      finished: false,
      finishMs: null,
      survivedMs: 0,
      path: [],
    };
  }

  function mutate(genome, focusGeneIndex) {
    const genes = genome.genes;
    const baseRate = config.mutationRate;

    if (Math.random() < 0.25 && genes.length > 10) {
      const start = 4 + Math.floor(Math.random() * (genes.length - 8));
      const dir = Math.random() < 0.5 ? -1 : 1;
      if (dir === 1) {
        for (let i = genes.length - 1; i > start; i--) {
          genes[i] = { ...genes[i - 1] };
        }
      } else {
        for (let i = start; i < genes.length - 1; i++) {
          genes[i] = { ...genes[i + 1] };
        }
      }
    }

    for (let i = 3; i < genes.length; i++) {
      const distToFocus = Math.abs(i - focusGeneIndex);
      const localRate = distToFocus <= 10 ? Math.min(0.45, baseRate * 2.2) : baseRate * 0.65;
      if (Math.random() < localRate) {
        if (Math.random() < 0.8) {
          const opts = [-1, 0, 1];
          genes[i].steer = opts[Math.floor(Math.random() * 3)];
        } else {
          const rT = Math.random();
          genes[i].throttle = rT < 0.85 ? 1 : rT < 0.95 ? 0 : -1;
        }
      }
    }
  }

  function genomeToTasEvents(genome) {
    const events = [];
    const fps = clock.state.fixedFps || 60;
    let prevSteer = 0;
    let prevThrottle = 0;

    const pushKey = (frame, type, code, key, keyCode) => {
      events.push({ frame, type, code, key, keyCode });
    };

    for (let i = 0; i < genome.genes.length; i++) {
      const frame = Math.round(((i * STEP_MS) / 1000) * fps);
      const { steer, throttle } = genome.genes[i];

      if (throttle !== prevThrottle) {
        if (prevThrottle === 1) pushKey(frame, 'keyup', 'KeyW', 'w', 87);
        if (prevThrottle === -1) pushKey(frame, 'keyup', 'KeyS', 's', 83);
        if (throttle === 1) pushKey(frame, 'keydown', 'KeyW', 'w', 87);
        if (throttle === -1) pushKey(frame, 'keydown', 'KeyS', 's', 83);
        prevThrottle = throttle;
      }

      if (steer !== prevSteer) {
        if (prevSteer === -1) pushKey(frame, 'keyup', 'KeyA', 'a', 65);
        if (prevSteer === 1) pushKey(frame, 'keyup', 'KeyD', 'd', 68);
        if (steer === -1) pushKey(frame, 'keydown', 'KeyA', 'a', 65);
        if (steer === 1) pushKey(frame, 'keydown', 'KeyD', 'd', 68);
        prevSteer = steer;
      }
    }

    const endFrame = Math.round(((genome.genes.length * STEP_MS) / 1000) * fps);
    if (prevThrottle === 1) pushKey(endFrame, 'keyup', 'KeyW', 'w', 87);
    if (prevThrottle === -1) pushKey(endFrame, 'keyup', 'KeyS', 's', 83);
    if (prevSteer === -1) pushKey(endFrame, 'keyup', 'KeyA', 'a', 65);
    if (prevSteer === 1) pushKey(endFrame, 'keyup', 'KeyD', 'd', 68);

    return events;
  }

  // =========================================================================
  // 3. PARALLEL LANE DISPATCHER & WORKER POOL
  // =========================================================================
  function sendKeyToLane(laneId, evData) {
    if (laneId === 'main') {
      clock.dispatchSyntheticKey(evData);
    } else {
      clock.sendToLane(laneId, 'syntheticKey', evData);
    }
  }

  function getTelemetryForLane(laneId) {
    return laneId === 'main' ? clock.getTelemetry() : clock.getLaneTelemetry(laneId);
  }

  function releaseLaneKeys(laneId) {
    const keys = [
      { code: 'KeyW', key: 'w', keyCode: 87 },
      { code: 'KeyS', key: 's', keyCode: 83 },
      { code: 'KeyA', key: 'a', keyCode: 65 },
      { code: 'KeyD', key: 'd', keyCode: 68 },
    ];
    for (const k of keys) {
      sendKeyToLane(laneId, { type: 'keyup', ...k });
    }
  }

  function applyGeneKeysToLane(laneId, gene, prev) {
    if (gene.throttle !== prev.throttle) {
      if (prev.throttle === 1) sendKeyToLane(laneId, { type: 'keyup', code: 'KeyW', key: 'w', keyCode: 87 });
      if (prev.throttle === -1) sendKeyToLane(laneId, { type: 'keyup', code: 'KeyS', key: 's', keyCode: 83 });
      if (gene.throttle === 1) sendKeyToLane(laneId, { type: 'keydown', code: 'KeyW', key: 'w', keyCode: 87 });
      if (gene.throttle === -1) sendKeyToLane(laneId, { type: 'keydown', code: 'KeyS', key: 's', keyCode: 83 });
    }
    if (gene.steer !== prev.steer) {
      if (prev.steer === -1) sendKeyToLane(laneId, { type: 'keyup', code: 'KeyA', key: 'a', keyCode: 65 });
      if (prev.steer === 1) sendKeyToLane(laneId, { type: 'keyup', code: 'KeyD', key: 'd', keyCode: 68 });
      if (gene.steer === -1) sendKeyToLane(laneId, { type: 'keydown', code: 'KeyA', key: 'a', keyCode: 65 });
      if (gene.steer === 1) sendKeyToLane(laneId, { type: 'keydown', code: 'KeyD', key: 'd', keyCode: 68 });
    }
    return { steer: gene.steer, throttle: gene.throttle };
  }

  function assignNextBotToLane(laneId) {
    if (!state.running) return;
    if (pendingBotIndices.length === 0) {
      updateLaneBadge(laneId, `Lane ${Number(laneId) + 1} • Klaar (wacht op Gen ${state.generation + 1})`);
      return;
    }

    const botIndex = pendingBotIndices.shift();
    const bot = state.population[botIndex];
    releaseLaneKeys(laneId);

    // Restart track met R op deze specifieke lane
    sendKeyToLane(laneId, { type: 'keydown', code: 'KeyR', key: 'r', keyCode: 82 });
    orig.setTimeout(() => {
      sendKeyToLane(laneId, { type: 'keyup', code: 'KeyR', key: 'r', keyCode: 82 });
    }, 35);

    const startVirtualMs = clock.getVirtualNow() + 200;
    bot.path = [{ x: 0, y: 0, t: 0 }];

    laneRuns.set(laneId, {
      laneId,
      botIndex,
      bot,
      startVirtualMs,
      lastTickVirtualMs: startVirtualMs,
      prevApplied: { steer: 0, throttle: 0 },
      usefulDist: 0,
      speedSum: 0,
      speedSamples: 0,
      maxCp: 0,
      stuckSinceMs: null,
      simX: 0,
      simY: 0,
      simHeading: -Math.PI / 2,
    });

    state.activeLaneCount = laneRuns.size;
    state.statusText = `Gen ${state.generation} — ${state.completedBots}/${state.population.length} klaar (${laneRuns.size} actief)`;
    emit('progress');
  }

  function finishLaneBot(laneId, reason, finishTimeMs = null) {
    const run = laneRuns.get(laneId);
    if (!run) return;
    laneRuns.delete(laneId);

    const { bot, usefulDist, speedSum, speedSamples, maxCp, startVirtualMs } = run;
    const elapsedMs = Math.max(0, clock.getVirtualNow() - startVirtualMs);

    releaseLaneKeys(laneId);

    const avgSpeed = speedSamples > 0 ? speedSum / speedSamples : 0;
    bot.usefulDist = Math.round(usefulDist);
    bot.maxCp = maxCp;
    bot.survivedMs = Math.round(elapsedMs);

    if (reason === 'finished' && finishTimeMs && finishTimeMs > 1000) {
      bot.finished = true;
      bot.finishMs = finishTimeMs;
      bot.fitness = Math.round(1000000 + Math.max(0, 60000 - finishTimeMs) * 25);
    } else {
      bot.finished = false;
      bot.finishMs = null;
      const wallPenalty = reason === 'stuck' ? 400 : 0;
      bot.fitness = Math.max(
        0,
        Math.round(maxCp * 15000 + usefulDist * 8 + avgSpeed * 12 - wallPenalty)
      );
    }

    if (!state.bestEver || bot.fitness > state.bestEver.fitness) {
      state.bestEver = {
        ...cloneGenome(bot, bot.genes.length),
        fitness: bot.fitness,
        usefulDist: bot.usefulDist,
        maxCp: bot.maxCp,
        finished: bot.finished,
        finishMs: bot.finishMs,
        survivedMs: bot.survivedMs,
        generation: state.generation,
      };
    }

    state.completedBots++;
    state.activeLaneCount = laneRuns.size;
    state.statusText = `Gen ${state.generation} — ${state.completedBots}/${state.population.length} klaar (${laneRuns.size} actief)`;
    emit('botDone');

    if (state.completedBots >= state.population.length && laneRuns.size === 0) {
      finishGeneration();
    } else if (pendingBotIndices.length > 0) {
      orig.setTimeout(() => assignNextBotToLane(laneId), 100);
    } else {
      updateLaneBadge(laneId, `Lane ${Number(laneId) + 1} • Wacht op volgende gen...`);
    }
  }

  function launchGenerationWave() {
    pendingBotIndices = state.population.map((_, idx) => idx);
    state.completedBots = 0;
    laneRuns.clear();

    if (config.parallelLanes <= 1) {
      assignNextBotToLane('main');
      return;
    }

    // Start op elke lane zodra die klaar is (tickEvaluation pakt laat-ladende lanes automatisch op)
    for (let i = 0; i < config.parallelLanes; i++) {
      const tel = getTelemetryForLane(i);
      if (tel && tel.hasGameDom) {
        assignNextBotToLane(i);
      } else {
        updateLaneBadge(i, `Lane ${i + 1} • Wachten op game...`);
      }
    }
  }

  function finishGeneration() {
    const sorted = [...state.population].sort((a, b) => b.fitness - a.fitness);
    const best = sorted[0];
    const avgFitness = Math.round(
      sorted.reduce((sum, b) => sum + b.fitness, 0) / Math.max(1, sorted.length)
    );

    state.history.push({
      gen: state.generation,
      bestFitness: best.fitness,
      avgFitness,
      bestCp: best.maxCp,
      bestFinishMs: best.finishMs,
    });
    if (state.history.length > 40) state.history.shift();

    const horizonMs = config.horizonSec * 1000;
    if (
      config.autoExtendHorizon &&
      !best.finished &&
      best.survivedMs >= horizonMs - 250 &&
      config.horizonSec < config.maxHorizonSec
    ) {
      config.horizonSec = Math.min(config.maxHorizonSec, +(config.horizonSec + 2.5).toFixed(1));
    }

    const nextGeneCount = Math.ceil((config.horizonSec * 1000) / STEP_MS);
    const focusGene = Math.max(
      5,
      Math.min(nextGeneCount - 1, Math.floor(best.survivedMs / STEP_MS) - 3)
    );

    const nextPop = [];
    const elites = Math.min(config.eliteCount, sorted.length);
    for (let i = 0; i < elites; i++) {
      nextPop.push(cloneGenome(sorted[i], nextGeneCount));
    }

    while (nextPop.length < config.populationSize) {
      const p1 = tournamentSelect(sorted, 3);
      const p2 = tournamentSelect(sorted, 3);
      const child = crossover(p1, p2, nextGeneCount);
      mutate(child, focusGene);
      nextPop.push(child);
    }

    state.generation++;
    state.population = nextPop;
    emit('generationDone');

    orig.setTimeout(() => launchGenerationWave(), 180);
  }

  function tickEvaluation() {
    if (!state.running) return;

    // 1. Check of er parallelle lanes klaar zijn met laden maar nog geen bot hebben
    if (config.parallelLanes > 1 && pendingBotIndices.length > 0) {
      for (let i = 0; i < config.parallelLanes; i++) {
        if (!laneRuns.has(i)) {
          const tel = getTelemetryForLane(i);
          if (tel && tel.hasGameDom) {
            assignNextBotToLane(i);
          }
        }
      }
    }

    const now = clock.getVirtualNow();

    // 2. Tick alle actieve lanes tegelijkertijd
    for (const [laneId, run] of Array.from(laneRuns.entries())) {
      if (now < run.startVirtualMs) continue;

      const elapsedMs = now - run.startVirtualMs;
      const dtSec = Math.max(0, Math.min(0.25, (now - run.lastTickVirtualMs) / 1000));
      run.lastTickVirtualMs = now;

      const tel = getTelemetryForLane(laneId) || {};
      const speedKmh = tel.speedKmh || 0;

      if (speedKmh >= 20) {
        run.usefulDist += (speedKmh / 3.6) * dtSec;
        run.speedSum += speedKmh;
        run.speedSamples++;
      }

      if ((tel.cpCurrent || 0) > run.maxCp) {
        run.maxCp = tel.cpCurrent;
      }

      const geneIdx = Math.floor(elapsedMs / STEP_MS);
      const gene = run.bot.genes[geneIdx];
      if (gene) {
        run.prevApplied = applyGeneKeysToLane(laneId, gene, run.prevApplied);
        const turnRate = 1.85;
        run.simHeading += gene.steer * turnRate * dtSec * (speedKmh > 10 ? 1 : 0.2);
        const distStep = (speedKmh / 3.6) * dtSec;
        run.simX += Math.cos(run.simHeading) * distStep;
        run.simY += Math.sin(run.simHeading) * distStep;
        if (run.bot.path.length < 180) {
          run.bot.path.push({ x: run.simX, y: run.simY, t: elapsedMs });
        }
      }

      updateLaneBadge(
        laneId,
        `L${Number(laneId) + 1} • Bot #${run.botIndex + 1} | ${speedKmh} km/h | CP ${run.maxCp}/${tel.cpTotal || 3} | ${Math.round(run.usefulDist)}m`,
        run.maxCp > 0
      );

      if (tel.finished && elapsedMs > 1500) {
        finishLaneBot(laneId, 'finished', tel.timerMs || elapsedMs);
        continue;
      }

      if (elapsedMs > config.launchGraceMs) {
        if (speedKmh < config.stuckSpeedThreshold) {
          if (run.stuckSinceMs === null) {
            run.stuckSinceMs = elapsedMs;
          } else if (elapsedMs - run.stuckSinceMs >= config.stuckTimeoutMs) {
            finishLaneBot(laneId, 'stuck');
            continue;
          }
        } else {
          run.stuckSinceMs = null;
        }
      }

      if (elapsedMs >= config.horizonSec * 1000 || geneIdx >= run.bot.genes.length) {
        finishLaneBot(laneId, 'horizon');
      }
    }
  }

  // =========================================================================
  // 4. PUBLIEKE API
  // =========================================================================
  function startEvolution(customConfig = {}) {
    Object.assign(config, customConfig);
    if (state.running) return;

    core.stopPlayback();
    core.stopRecording();
    clock.setPaused(false);
    clock.setTimeScale(config.evalTimeScale);

    if (config.parallelLanes > 1) {
      state.arenaVisible = true;
      ensureArena(config.parallelLanes);
    } else {
      destroyArena();
    }

    const geneCount = Math.ceil((config.horizonSec * 1000) / STEP_MS);
    if (state.population.length !== config.populationSize || state.generation === 0) {
      state.generation = 1;
      state.population = [];
      for (let i = 0; i < config.populationSize; i++) {
        state.population.push(createRandomGenome(geneCount));
      }
    }

    state.running = true;
    state.statusText = `Gestart: Gen ${state.generation} (${config.parallelLanes}x parallel)`;
    emit('start');

    if (evalLoopTimer) orig.clearInterval(evalLoopTimer);
    evalLoopTimer = orig.setInterval(tickEvaluation, 30);
    launchGenerationWave();
  }

  function stopEvolution() {
    state.running = false;
    if (evalLoopTimer) {
      orig.clearInterval(evalLoopTimer);
      evalLoopTimer = null;
    }
    for (const laneId of laneRuns.keys()) {
      releaseLaneKeys(laneId);
    }
    laneRuns.clear();
    pendingBotIndices = [];
    state.activeLaneCount = 0;
    clock.setTimeScale(1.0);
    state.statusText = `Gestopt bij Gen ${state.generation}`;
    emit('stop');
  }

  function resetEvolution() {
    stopEvolution();
    destroyArena();
    state.generation = 0;
    state.completedBots = 0;
    state.population = [];
    state.bestEver = null;
    state.history = [];
    config.horizonSec = 6.0;
    state.statusText = `Gereset (${config.populationSize} bots/gen, ${config.parallelLanes}x parallel)`;
    emit('reset');
  }

  function loadBestIntoEditor() {
    if (!state.bestEver) return false;
    const events = genomeToTasEvents(state.bestEver);
    core.importEvents(events);
    return true;
  }

  function saveBestToRuns() {
    if (!state.bestEver) return false;
    const events = genomeToTasEvents(state.bestEver);
    core.importEvents(events);
    const label = state.bestEver.finished
      ? `AI Gen${state.bestEver.generation} (${(state.bestEver.finishMs / 1000).toFixed(2)}s)`
      : `AI Gen${state.bestEver.generation} (CP${state.bestEver.maxCp} / ${state.bestEver.usefulDist}m)`;
    const tel = clock.getTelemetry();
    core.saveRun(label, tel.trackName || core.state.currentTrack || 'Summer 1');
    return true;
  }

  function renderSwarmCanvas(canvas) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;

    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, w, h);

    const pop = state.population;
    if (!pop.length) {
      ctx.fillStyle = '#64748b';
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Start evolutie om alle bots live te zien', w / 2, h / 2);
      return;
    }

    const activeIndices = new Set();
    for (const run of laneRuns.values()) activeIndices.add(run.botIndex);

    let minX = -15, maxX = 15, minY = -20, maxY = 10;
    for (const bot of pop) {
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

    let bestIdx = -1;
    let bestFit = -1;
    for (let i = 0; i < pop.length; i++) {
      if (pop[i].fitness > bestFit) {
        bestFit = pop[i].fitness;
        bestIdx = i;
      }
    }

    for (let i = 0; i < pop.length; i++) {
      const bot = pop[i];
      if (bot.path.length < 2) continue;

      const isActive = activeIndices.has(i) && state.running;
      const isBest = i === bestIdx && bestFit > 0;

      ctx.beginPath();
      const [sx, sy] = toPx(bot.path[0].x, bot.path[0].y);
      ctx.moveTo(sx, sy);
      for (let j = 1; j < bot.path.length; j++) {
        const [px, py] = toPx(bot.path[j].x, bot.path[j].y);
        ctx.lineTo(px, py);
      }

      ctx.strokeStyle = isActive
        ? '#38bdf8'
        : isBest
          ? '#4ade80'
          : bot.finished
            ? '#facc15'
            : 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = isActive || isBest ? 2.2 : 1;
      ctx.stroke();

      const last = bot.path[bot.path.length - 1];
      const [lx, ly] = toPx(last.x, last.y);
      ctx.fillStyle = isActive ? '#38bdf8' : isBest ? '#4ade80' : '#94a3b8';
      ctx.beginPath();
      ctx.arc(lx, ly, isActive || isBest ? 3.5 : 2, 0, Math.PI * 2);
      ctx.fill();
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
      ctx.fillText('Fitness per generatie verschijnt na Gen 1', w / 2, h / 2 + 3);
      return;
    }

    const maxF = Math.max(100, ...hist.map((d) => d.bestFitness));
    const pad = 8;

    const plotLine = (getter, color) => {
      ctx.beginPath();
      hist.forEach((d, idx) => {
        const x = pad + (hist.length === 1 ? (w - 2 * pad) / 2 : (idx / (hist.length - 1)) * (w - 2 * pad));
        const y = h - pad - (getter(d) / maxF) * (h - 2 * pad);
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

  ns.evolverInitialized = true;
  ns.evolver = {
    config,
    state,
    onChange: (fn) => listeners.add(fn),
    startEvolution,
    stopEvolution,
    resetEvolution,
    toggleArenaVisibility,
    destroyArena,
    loadBestIntoEditor,
    saveBestToRuns,
    renderSwarmCanvas,
    renderFitnessChart,
  };
})();
