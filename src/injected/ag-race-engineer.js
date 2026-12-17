(function () {
  'use strict';

  const ns = window.__TASAntigravity;
  if (!ns || !ns.isTopFrame) return;

  // =========================================================================
  // LIVE AI RACE-ENGINEER (F1 PIT-WALL RADIO) — v3.0
  // Analyseert live telemetrie, MAP-Elites niches, Ghost-Fusion sectoren,
  // Heatmap hotspots en WR-delta, en stuurt concrete pit-wall adviezen.
  // =========================================================================
  const listeners = new Set();
  const messages = [];
  const summary = {
    grade: 'B',
    wrGapMs: null,
    theoreticalBestMs: null,
    theoreticalGainMs: 0,
    activeStrategy: 'Standby',
    lastCallout: 'Pit-Wall Radio online — open een track om telemetrie te streamen.',
  };

  let lastBestMs = null;
  let lastFilledNiches = 0;
  let lastHotspotSig = '';

  function emit() {
    for (const fn of listeners) {
      try { fn(summary, messages); } catch (_) {}
    }
  }

  function push(tag, text, severity = 'info') {
    const entry = {
      id: Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      ts: Date.now(),
      timeStr: new Date().toLocaleTimeString('nl-NL', { hour12: false }),
      tag,
      text,
      severity, // 'info' | 'good' | 'warn' | 'plasma' | 'alert'
    };
    messages.unshift(entry);
    if (messages.length > 30) messages.length = 30;
    summary.lastCallout = `[${tag}] ${text}`;
    emit();
    return entry;
  }

  function computeGrade(bestEver, wrMs) {
    if (!bestEver || !bestEver.finished || !bestEver.finishMs) return 'C';
    if (!wrMs || wrMs <= 0) {
      return (bestEver.wallHits || 0) <= 2 ? 'A' : 'B';
    }
    const delta = bestEver.finishMs - wrMs;
    if (delta <= 0) return 'S+';
    if (delta <= 250) return 'S';
    if (delta <= 800) return 'A';
    if (delta <= 2000) return 'B';
    return 'C';
  }

  function analyzeGeneration(ctx) {
    if (!ctx) return null;
    const {
      generation = 0,
      trackName = '',
      brainMode = 'auto-wr',
      bestEver = null,
      wrMs = null,
      mapElitesStats = null,
      heatmapHotspots = [],
      fusionWin = false,
      stagnation = 0,
    } = ctx;

    summary.grade = computeGrade(bestEver, wrMs);
    summary.activeStrategy = brainMode;
    summary.wrGapMs = (bestEver?.finished && bestEver?.finishMs && wrMs)
      ? Math.round(bestEver.finishMs - wrMs)
      : null;

    if (mapElitesStats && mapElitesStats.theoreticalBestMs) {
      summary.theoreticalBestMs = mapElitesStats.theoreticalBestMs;
      summary.theoreticalGainMs = (bestEver?.finished && bestEver.finishMs > mapElitesStats.theoreticalBestMs)
        ? Math.round(bestEver.finishMs - mapElitesStats.theoreticalBestMs)
        : 0;
    }

    let emitted = null;

    // 1. Nieuw persoonlijk AI-record of WR verbroken!
    if (bestEver?.finished && bestEver.finishMs && (lastBestMs === null || bestEver.finishMs < lastBestMs - 5)) {
      const gain = lastBestMs ? Math.round(lastBestMs - bestEver.finishMs) : 0;
      const tSec = (bestEver.finishMs / 1000).toFixed(3);
      if (wrMs && bestEver.finishMs <= wrMs) {
        emitted = push('WR!', `🔥 NIEUW WERELDRECORD NIVEAU op ${trackName || 'track'}: ${tSec}s (-${Math.abs(bestEver.finishMs - wrMs)}ms vs #1)!`, 'plasma');
      } else if (fusionWin) {
        emitted = push('FUSION', `Ghost-Fusion sector-splice levert ${tSec}s (-${gain}ms winst)!`, 'good');
      } else {
        emitted = push('RECORD', `Gen ${generation}: Nieuwe snelste lijn ${tSec}s${gain > 0 ? ` (-${gain}ms)` : ''} | Grade ${summary.grade}`, 'good');
      }
      lastBestMs = bestEver.finishMs;
    }

    // 2. MAP-Elites nieuwe niche ontdekt
    if (!emitted && mapElitesStats && mapElitesStats.filledCells > lastFilledNiches) {
      lastFilledNiches = mapElitesStats.filledCells;
      const theoTxt = summary.theoreticalGainMs > 20
        ? ` • Theoretische optimale ronde: ${(summary.theoreticalBestMs / 1000).toFixed(3)}s (-${summary.theoreticalGainMs}ms mogelijk!)`
        : '';
      emitted = push('ARCHIVE', `MAP-Elites vulde ${mapElitesStats.filledCells}/${mapElitesStats.totalCells} rijstijl-niches${theoTxt}`, 'plasma');
    }

    // 3. Heatmap hotspot analyse (concrete bocht-feedback!)
    if (!emitted && Array.isArray(heatmapHotspots) && heatmapHotspots.length > 0) {
      const top = heatmapHotspots[0];
      const sig = `${Math.round(top.tStart / 200)}_${Math.round(top.lossMs / 30)}`;
      if (sig !== lastHotspotSig && top.lossMs >= 45) {
        lastHotspotSig = sig;
        const tS = (top.tStart / 1000).toFixed(1);
        const advice = top.speedDiff > 15
          ? 'vroeger insturen of korte W+S brake-drift voor hogere exit-snelheid'
          : 'strakkere lijn / PWM-stuurpuls voor minder bandenslip';
        emitted = push('SECTOR', `Hotspot @ ${tS}s (+${Math.round(top.lossMs)}ms verlies, -${Math.round(top.speedDiff || 0)} km/h) — advies: ${advice}.`, 'warn');
      }
    }

    // 4. Stagnatie / Crash-Escape advies
    if (!emitted && stagnation >= 6 && generation % 3 === 0) {
      emitted = push('STRATEGY', `Plateau (${stagnation} gens) — Sep-CMA-ES verhoogt covariantie-exploratie & MAP-Elites crossover.`, 'info');
    }

    emit();
    return emitted || messages[0] || { tag: 'STATUS', text: summary.lastCallout, severity: 'info' };
  }

  function reset() {
    lastBestMs = null;
    lastFilledNiches = 0;
    lastHotspotSig = '';
    summary.grade = '-';
    summary.wrGapMs = null;
    summary.theoreticalBestMs = null;
    summary.theoreticalGainMs = 0;
    emit();
  }

  push('SYSTEM', 'TAS Antigravity Pit-Wall Race-Engineer actief. Fair-Play Upload-Blocker beveiligt alle lokale runs.', 'plasma');

  ns.raceEngineerInitialized = true;
  ns.raceEngineer = {
    version: 3,
    onChange: (fn) => listeners.add(fn),
    getMessages: () => messages.slice(),
    getSummary: () => ({ ...summary, messages: messages.slice(0, 8) }),
    push,
    analyzeGeneration,
    reset,
  };
})();
