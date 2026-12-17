(function () {
  'use strict';

  const ns = window.__TASAntigravity;
  if (!ns || !ns.isTopFrame) return;

  const { clock, core, orig, evolver, agBrains, raceEngineer, swarm3d } = ns;

  // =========================================================================
  // TAS ANTIGRAVITY v3.1 — STRAIGHTFORWARD 4-TAB COMMAND DECK
  // Tabs: [🤖 AI] [🎮 TAS & Klok] [🏁 Runs & Ghosts] [🚗 Mods & HUD]
  // - Alle AI-functies overzichtelijk bij elkaar onder "AI"
  // - Geen Piano-Roll / Pit-Wall versnippering
  // - Cross-Iframe Live G-Force Radar & Speed HUD (werkt ook op polytrack-game.com!)
  // - Echte 3D DaBaby Car Mod (OBJ + Texture + Less Gooo MP3) + Fair-Play Shield
  // =========================================================================
  const THEMES = ['neon', 'f1', 'carbon'];
  const THEME_LABELS = { neon: '⚡ Neon', f1: '🏎 F1', carbon: '🕶 Carbon' };
  let themeIdx = 0;
  let menuVisible = true;
  let activeTab = 'ai';
  let activeBrain = 'auto-wr';
  let targetTimeSec = 21.999;

  const liveMapElites = agBrains?.createMapElites ? agBrains.createMapElites(3, 3) : null;
  const el = {};

  // Cross-iframe G-Force tracker (berekent G-krachten direct uit clock.getTelemetry().carState!)
  const gfState = {
    latG: 0,
    lonG: 0,
    speedKmh: 0,
    drift: false,
    prevPos: null,    // { t, x, z, vx, vz }
    prevSpeed: null,  // { t, kmh }
    trail: [],        // [{ dx, dy }] voor vloeiend radar-spoor
  };

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmtMs(ms) {
    if (ms === null || ms === undefined || ms < 0) return '--';
    return (ms / 1000).toFixed(3) + 's';
  }
  function fmtDelta(ms) {
    if (ms === null || ms === undefined) return '--';
    return (ms <= 0 ? '-' : '+') + (Math.abs(ms) / 1000).toFixed(3) + 's';
  }

  function setTheme(name) {
    const idx = THEMES.indexOf(name);
    themeIdx = idx >= 0 ? idx : 0;
    if (el.root) el.root.setAttribute('data-ag-theme', THEMES[themeIdx]);
    if (el.themeBtn) el.themeBtn.textContent = THEME_LABELS[THEMES[themeIdx]];
    try { localStorage.setItem('ag_tas_theme_v3', THEMES[themeIdx]); } catch (_) {}
  }

  function toggleMenu() {
    menuVisible = !menuVisible;
    if (el.panel) el.panel.style.display = menuVisible ? 'flex' : 'none';
    if (el.openBtn) el.openBtn.style.display = menuVisible ? 'none' : 'flex';
  }

  function switchTab(tab) {
    activeTab = tab;
    el.root?.querySelectorAll('.ag-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    el.root?.querySelectorAll('.ag-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === tab));
  }

  function updateFairPlayUi() {
    if (!el.fpBtn) return;
    const fp = clock.getFairPlayState();
    const on = Boolean(fp?.blockUploads);
    el.fpBtn.classList.toggle('off', !on);
    el.fpBtn.textContent = on ? `🛡 Fair-Play AAN${fp.blockedCount ? ` (${fp.blockedCount})` : ''}` : '⚠ Fair-Play UIT';
    el.fpBtn.title = on
      ? 'Leaderboard Upload-Blocker staat AAN (TAS/AI runs worden niet online ingestuurd). Klik om te wisselen.'
      : 'WAARSCHUWING: Leaderboard Upload-Blocker staat UIT. Klik om weer aan te zetten.';
  }

  function getCurrentTransitionsForExport() {
    if (Array.isArray(core.state.lastImportTransitionsMs) && core.state.lastImportTransitionsMs.length > 0) {
      return core.state.lastImportTransitionsMs;
    }
    if (evolver?.state?.bestEver?.rawTransitions?.length) {
      return evolver.state.bestEver.rawTransitions;
    }
    const fps = clock.state.fixedFps || 60;
    const mapBit = { KeyW: 1, ArrowUp: 1, KeyD: 2, ArrowRight: 2, KeyS: 4, ArrowDown: 4, KeyA: 8, ArrowLeft: 8 };
    const sorted = [...(core.state.tasEvents || [])].sort((a, b) => a.frame - b.frame);
    const out = [];
    let bits = 0;
    for (const ev of sorted) {
      const bit = mapBit[ev.code];
      if (!bit) continue;
      bits = ev.type === 'keyup' ? (bits & ~bit) : (bits | bit);
      out.push({ frame: Math.round((ev.frame * 1000) / fps), bits });
    }
    return out;
  }

  // =========================================================================
  // RENDER FUNCTIES VOOR AI, TAS & KLOK, RUNS & GHOSTS
  // =========================================================================
  function renderAiTab() {
    if (!el.aiStartBtn || !evolver) return;
    const st = evolver.state;
    const cfg = evolver.config;

    el.aiStartBtn.textContent = st.running ? '⏹ Stop AI' : '⚡ Start AI';
    el.aiStartBtn.className = st.running ? 'ag-btn ag-btn-bad' : 'ag-btn ag-btn-primary';

    if (liveMapElites && st.bestEver) {
      liveMapElites.insert(st.bestEver, null);
      for (const b of (st.population || []).slice(0, 12)) {
        if (b && b.fitness) liveMapElites.insert(b, null);
      }
    }

    const meStats = liveMapElites ? liveMapElites.getStats() : null;
    const bestMs = st.bestEver?.finished ? st.bestEver.finishMs : null;
    const wrEntry = st.leaderboard?.topEntries?.[0] || st.leaderboard?.recordings?.[0] || null;
    const wrMs = wrEntry?.frames || st.heatmap?.refFinishMs || null;
    const theoMs = meStats?.theoreticalBestMs || bestMs;

    const reSum = raceEngineer?.getSummary ? raceEngineer.getSummary() : { grade: '-' };
    if (st.generation > 0 && raceEngineer?.analyzeGeneration) {
      raceEngineer.analyzeGeneration({
        generation: st.generation,
        trackName: st.trackName,
        brainMode: activeBrain,
        bestEver: st.bestEver,
        wrMs,
        mapElitesStats: meStats,
        heatmapHotspots: st.heatmap?.hotspots || [],
        stagnation: st.stagnationGens || 0,
      });
    }

    el.kpiAiTime.textContent = bestMs ? fmtMs(bestMs) : (st.bestEver ? `CP ${st.bestEver.maxCp || 0}` : '--');
    el.kpiTheoTime.textContent = theoMs ? fmtMs(theoMs) : '--';
    el.kpiWrTime.textContent = wrMs ? fmtMs(wrMs) : '--';
    el.kpiGrade.textContent = reSum.grade || '-';

    const tgtMs = Math.max(1000, Math.round(targetTimeSec * 1000));
    let pct = 0;
    if (bestMs) pct = Math.max(5, Math.min(100, Math.round((tgtMs / bestMs) * 100)));
    else if (st.bestEver) pct = Math.min(75, (st.bestEver.maxCp || 0) * 14);
    el.goalBar.style.width = pct + '%';
    el.goalLabel.textContent = bestMs
      ? `Gen ${st.generation} • ${st.botsPerSec || 0} bots/s • Delta vs doel: ${fmtDelta(bestMs - tgtMs)}`
      : (st.learningNote || st.statusText || 'Open een track in PolyTrack');

    if (el.mapGrid && meStats) {
      el.mapGrid.innerHTML = meStats.cells.map((c) => {
        const isBest = !c.empty && c.finishMs && meStats.bestFinishMs && c.finishMs === meStats.bestFinishMs;
        return `<div class="ag-niche ${c.empty ? '' : 'filled'} ${isBest ? 'best' : ''}" data-niche="${c.idx}" title="${esc(c.nicheLabel)}">
          <span class="nl">${esc(c.nicheLabel)}</span>
          <span class="nt">${c.empty ? '—' : (c.finished ? fmtMs(c.finishMs) : `CP${c.maxCp}`)}</span>
        </div>`;
      }).join('');
    }

    if (el.swarmCanvas && typeof evolver.renderSwarmCanvas === 'function') {
      evolver.renderSwarmCanvas(el.swarmCanvas);
    }
    if (el.fitnessCanvas && typeof evolver.renderFitnessChart === 'function') {
      evolver.renderFitnessChart(el.fitnessCanvas);
    }

    if (el.workersVal) el.workersVal.textContent = String(cfg.workerCount);
    if (el.popVal) el.popVal.textContent = String(cfg.populationSize);
    if (el.horizonVal) el.horizonVal.textContent = `${Number(cfg.horizonSec).toFixed(0)}s`;

    renderRadioFeed();
    renderGhostsList();
  }

  function renderRadioFeed() {
    if (!el.radioFeed || !raceEngineer) return;
    const msgs = raceEngineer.getMessages().slice(0, 6);
    el.radioFeed.innerHTML = msgs.map((m) =>
      `<div class="ag-radio-msg ${esc(m.severity)}"><span class="ag-radio-tag">[${esc(m.tag)}]</span>${esc(m.text)}</div>`
    ).join('');
  }

  function renderGhostsList() {
    if (!el.ghostList || !evolver) return;
    const entries = evolver.state.leaderboard?.topEntries || [];
    if (entries.length === 0) {
      el.ghostList.innerHTML = '<div class="ag-muted">Open een track-leaderboard in PolyTrack om openbare Top-5 ghosts passief te laden.</div>';
      return;
    }
    el.ghostList.innerHTML = entries.slice(0, 5).map((ent, idx) =>
      `<div class="ag-row" style="padding:4px 6px;border-radius:6px;background:rgba(6,10,18,0.7);">
        <span><strong>#${idx + 1}</strong> ${esc(ent.nickname || 'Player')}</span>
        <span class="ag-mono" style="color:var(--ag-accent);">${fmtMs(ent.frames)}</span>
        <button class="ag-btn ag-btn-sm ag-play-lb" data-idx="${idx}">▶ Ghost</button>
      </div>`
    ).join('');
  }

  function renderControlTab() {
    if (!el.speedSlider) return;
    el.speedSlider.value = clock.state.timeScale;
    el.speedVal.textContent = `${clock.state.timeScale.toFixed(2)}x`;
    el.pauseBtn.textContent = clock.state.paused ? '▶ Hervatten (P)' : '⏸ Pauzeren (P)';
    el.recBtn.textContent = core.state.recording ? '⏹ Stop Opname' : '⏺ Opnemen';
    el.playBtn.textContent = core.state.playing ? '⏹ Stop Playback' : '▶ Speel 1000Hz TAS';
    el.hdrMeta.textContent = `${evolver?.state?.trackName || core.state.currentTrack} • ${clock.state.fps} FPS • ${clock.state.timeScale.toFixed(2)}x`;
    updateFairPlayUi();
  }

  function renderRunsAndSplits() {
    if (el.runsList) {
      const runs = core.state.runs || [];
      el.runsList.innerHTML = runs.length === 0
        ? '<div class="ag-muted">Nog geen runs opgeslagen.</div>'
        : runs.slice(0, 10).map((r) => `
          <div class="ag-row" style="padding:5px 7px;border-radius:6px;background:rgba(6,10,18,0.7);">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>${esc(r.name)}</strong> <span class="ag-muted">(${esc(r.track)})</span></span>
            <div style="display:flex;gap:4px;">
              <button class="ag-btn ag-btn-sm ag-btn-primary ag-run-load" data-id="${esc(r.id)}">Laad</button>
              <button class="ag-btn ag-btn-sm ag-btn-bad ag-run-del" data-id="${esc(r.id)}">×</button>
            </div>
          </div>`).join('');
    }
    if (el.splitsList) {
      const splits = core.state.timer?.splits || [];
      el.splitsList.innerHTML = splits.length === 0
        ? '<div class="ag-muted">Druk op <strong>B</strong> tijdens het rijden voor sector-splits.</div>'
        : splits.map((s) => {
            const col = s.deltaMs === null ? '#cbd5e1' : (s.deltaMs <= 0 ? '#10b981' : '#f43f5e');
            return `<div class="ag-row" style="padding:4px 7px;border-radius:6px;background:rgba(6,10,18,0.7);">
              <span>Sector #${s.index}</span>
              <span class="ag-mono">${fmtMs(s.timeMs)}</span>
              <span class="ag-mono" style="color:${col};font-weight:800;">${fmtDelta(s.deltaMs)}</span>
            </div>`;
          }).join('');
    }
  }

  // =========================================================================
  // CROSS-IFRAME LIVE G-FORCE RADAR & SPEED COMPUTATION (FIX!)
  // Leest direct uit clock.getTelemetry() (gesynct uit PolyTrack game-iframe!)
  // =========================================================================
  function computeLiveGForceTopFrame() {
    const now = orig.perfNow();
    const tel = clock.getTelemetry?.();
    const cs = tel?.carState;

    // 1. Primaire bron: echte 3D auto-positie + quaternion uit PolyTrack (werkt ook cross-iframe!)
    if (cs && cs.position && (now - (tel.updatedAt || 0)) < 1500) {
      const spKmh = Math.round(Math.max(0, Number(cs.speedKmh) || Number(tel.speedKmh) || 0));
      gfState.speedKmh = spKmh;

      if (gfState.prevPos) {
        const dt = (now - gfState.prevPos.t) / 1000;
        if (dt >= 0.02 && dt <= 0.45) {
          const dx = cs.position.x - gfState.prevPos.x;
          const dz = cs.position.z - gfState.prevPos.z;
          // Filter reset-teleports (> 25m in 1 stap) weg!
          if (Math.hypot(dx, dz) < 25) {
            const vx = dx / dt;
            const vz = dz / dt;
            const ax = (vx - gfState.prevPos.vx) / dt;
            const az = (vz - gfState.prevPos.vz) / dt;
            const q = cs.quaternion || { x: 0, y: 0, z: 0, w: 1 };
            let fx = 2 * (q.x * q.z + q.w * q.y);
            let fz = 1 - 2 * (q.x * q.x + q.y * q.y);
            const fl = Math.hypot(fx, fz) || 1;
            fx /= fl; fz /= fl;
            // Bepaal rijrichting-teken uit snelheid zodat +lonG altijd accelereren is
            if (Math.hypot(vx, vz) > 2 && (vx * fx + vz * fz) < 0) {
              fx = -fx; fz = -fz;
            }
            const rx = -fz, rz = fx;
            const rawLon = Math.max(-3.0, Math.min(3.0, (ax * fx + az * fz) / 11.5));
            const rawLat = Math.max(-3.0, Math.min(3.0, (ax * rx + az * rz) / 11.5));
            gfState.lonG = gfState.lonG * 0.62 + rawLon * 0.38;
            gfState.latG = gfState.latG * 0.62 + rawLat * 0.38;
            gfState.prevPos = { t: now, x: cs.position.x, z: cs.position.z, vx, vz };
          } else {
            gfState.lonG = 0; gfState.latG = 0;
            gfState.prevPos = { t: now, x: cs.position.x, z: cs.position.z, vx: 0, vz: 0 };
          }
        } else if (dt > 0.45) {
          gfState.prevPos = { t: now, x: cs.position.x, z: cs.position.z, vx: 0, vz: 0 };
        }
      } else {
        gfState.prevPos = { t: now, x: cs.position.x, z: cs.position.z, vx: 0, vz: 0 };
      }

      gfState.drift = Boolean((cs.controls?.up && cs.controls?.down) || Math.abs(gfState.latG) > 1.35);
      // Sync ook naar swarm3d zodat andere modules dezelfde waarde lezen
      if (swarm3d?.state?.liveGForce) {
        swarm3d.state.liveGForce.speedKmh = gfState.speedKmh;
        swarm3d.state.liveGForce.latG = gfState.latG;
        swarm3d.state.liveGForce.lonG = gfState.lonG;
        swarm3d.state.liveGForce.drift = gfState.drift;
      }
      return gfState;
    }

    // 2. Fallback: DOM-speedometer + live toetsen (als carState nog niet binnen is)
    if (tel && tel.hasGameDom && (now - (tel.updatedAt || 0)) < 1500) {
      const spKmh = Math.round(Math.max(0, Number(tel.speedKmh) || 0));
      let rawLon = 0;
      if (gfState.prevSpeed && (now - gfState.prevSpeed.t) >= 20 && (now - gfState.prevSpeed.t) <= 500) {
        const dt = (now - gfState.prevSpeed.t) / 1000;
        rawLon = Math.max(-2.5, Math.min(2.5, ((spKmh - gfState.prevSpeed.kmh) / 3.6) / (dt * 11)));
      }
      gfState.prevSpeed = { t: now, kmh: spKmh };
      const pressed = core.state.pressedKeys;
      const steer = (pressed.has('KeyD') || pressed.has('ArrowRight') ? 1 : 0) - (pressed.has('KeyA') || pressed.has('ArrowLeft') ? 1 : 0);
      const rawLat = steer * Math.min(2.2, spKmh / 85);
      gfState.speedKmh = spKmh;
      gfState.lonG = gfState.lonG * 0.65 + rawLon * 0.35;
      gfState.latG = gfState.latG * 0.65 + rawLat * 0.35;
      gfState.drift = Boolean((pressed.has('KeyW') && pressed.has('KeyS')) || Math.abs(gfState.latG) > 1.35);
      return gfState;
    }

    // 3. Preview-pagina fallback (daar schrijft preview / playable DaBaby direct naar swarm3d.state.liveGForce)
    if (swarm3d?.getLiveGForce) {
      const sgf = swarm3d.getLiveGForce();
      gfState.speedKmh = sgf.speedKmh || 0;
      gfState.latG = sgf.latG || 0;
      gfState.lonG = sgf.lonG || 0;
      gfState.drift = Boolean(sgf.drift);
    }
    return gfState;
  }

  // =========================================================================
  // FLOATING TELEMETRY HUDS (G-Force Radar + Speed + Live WASD/Bot)
  // =========================================================================
  function renderFloatingHuds() {
    if (!el.hudKeys) return;
    // 1. WASD + Live Bot Input
    const pressed = core.state.pressedKeys;
    const has = (arr) => arr.some((c) => pressed.has(c));
    let inp = { up: false, down: false, left: false, right: false, label: 'PILOT' };
    if (pressed.size > 0) {
      inp = { up: has(['KeyW', 'ArrowUp']), down: has(['KeyS', 'ArrowDown']), left: has(['KeyA', 'ArrowLeft']), right: has(['KeyD', 'ArrowRight']), label: 'PILOT' };
    } else {
      const cs = clock.getTelemetry()?.carState;
      if (cs?.hasStarted && cs.controls) {
        inp = { up: cs.controls.up, down: cs.controls.down, left: cs.controls.left, right: cs.controls.right, label: `LIVE ${(cs.frames / 1000).toFixed(1)}s` };
      } else {
        const bot = evolver?.getActiveBotInputState?.();
        if (bot) inp = { up: bot.up, down: bot.down, left: bot.left, right: bot.right, label: bot.label || 'AI BEST' };
      }
    }
    el.hudKeys.w.classList.toggle('active', Boolean(inp.up));
    el.hudKeys.a.classList.toggle('active', Boolean(inp.left));
    el.hudKeys.s.classList.toggle('active', Boolean(inp.down));
    el.hudKeys.d.classList.toggle('active', Boolean(inp.right));
    if (el.hudSrc) el.hudSrc.textContent = inp.label;

    // 2. Live G-Force Radar + Speed HUD (met gloeiend G-vector spoor!)
    if (el.gforceCanvas) {
      const gf = computeLiveGForceTopFrame();
      const ctx = el.gforceCanvas.getContext('2d');
      const cx = 34, cy = 34, rad = 28;
      ctx.clearRect(0, 0, 68, 68);

      // Radar ringen (1G & 2G) + kruisdraden
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, rad * 0.5, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - rad, cy); ctx.lineTo(cx + rad, cy); ctx.moveTo(cx, cy - rad); ctx.lineTo(cx, cy + rad); ctx.stroke();

      const dx = Math.max(-1, Math.min(1, gf.latG / 2.2)) * (rad - 4);
      const dy = Math.max(-1, Math.min(1, -gf.lonG / 2.2)) * (rad - 4);
      gfState.trail.push({ x: cx + dx, y: cy + dy });
      if (gfState.trail.length > 10) gfState.trail.shift();

      // Vloeiend spoor + vector-lijn vanuit centrum
      for (let i = 1; i < gfState.trail.length; i++) {
        const a = (i / gfState.trail.length) * 0.55;
        ctx.strokeStyle = gf.drift ? `rgba(245, 158, 11, ${a})` : `rgba(0, 240, 255, ${a})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(gfState.trail[i - 1].x, gfState.trail[i - 1].y);
        ctx.lineTo(gfState.trail[i].x, gfState.trail[i].y);
        ctx.stroke();
      }
      ctx.strokeStyle = gf.drift ? 'rgba(245, 158, 11, 0.7)' : 'rgba(0, 240, 255, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + dx, cy + dy); ctx.stroke();

      // Hoofd G-Force dot
      ctx.fillStyle = gf.drift ? '#f59e0b' : '#00f0ff';
      ctx.beginPath(); ctx.arc(cx + dx, cy + dy, 4.8, 0, Math.PI * 2); ctx.fill();

      const totalG = Math.hypot(gf.latG, gf.lonG);
      if (el.hudSpeedTxt) el.hudSpeedTxt.textContent = `${gf.speedKmh || 0}`;
      if (el.hudDriftTxt) {
        el.hudDriftTxt.textContent = `${gf.drift ? 'DRIFT' : 'GRIP'} • ${totalG.toFixed(1)}G`;
        el.hudDriftTxt.style.color = gf.drift ? '#f59e0b' : 'var(--ag-good)';
      }
    }
  }

  // =========================================================================
  // DOM BUILDER (4 OVERZICHTELIJKE, STRAIGHTFORWARD TABS!)
  // =========================================================================
  function injectUI() {
    if (document.getElementById('ag-root') || !document.body) return;
    ns.uiStyles?.inject?.();

    const root = document.createElement('div');
    root.id = 'ag-root';
    let savedTheme = 'neon';
    try { savedTheme = localStorage.getItem('ag_tas_theme_v3') || 'neon'; } catch (_) {}
    root.setAttribute('data-ag-theme', THEMES.includes(savedTheme) ? savedTheme : 'neon');
    themeIdx = Math.max(0, THEMES.indexOf(savedTheme));

    root.innerHTML = `
      <button id="ag-open-btn">⚡ TAS ANTIGRAVITY (F2)</button>
      <div id="ag-hud-radio-toast"></div>

      <div id="ag-hud-wasd">
        <div class="ag-hud-meta" id="ag-hud-src">PILOT</div>
        <div class="ag-wasd-grid">
          <div class="ag-k empty"></div>
          <div class="ag-k" id="ag-kw">W</div>
          <div class="ag-k empty"></div>
          <div class="ag-k" id="ag-ka">A</div>
          <div class="ag-k" id="ag-ks">S</div>
          <div class="ag-k" id="ag-kd">D</div>
        </div>
      </div>

      <div id="ag-hud-gforce">
        <canvas id="ag-gforce-canvas" width="68" height="68"></canvas>
        <div>
          <div style="font-size:9px;color:var(--ag-muted);letter-spacing:0.6px;">SPEED KM/H</div>
          <div id="ag-hud-speed" class="ag-mono" style="font-size:20px;font-weight:900;color:var(--ag-accent);">0</div>
          <div id="ag-hud-drift" class="ag-mono" style="font-size:10px;font-weight:800;color:var(--ag-good);">GRIP • 0.0G</div>
        </div>
      </div>

      <div id="ag-panel">
        <div class="ag-header" id="ag-drag-handle">
          <div class="ag-brand">
            <div class="ag-emblem">AG</div>
            <div>
              <div class="ag-title">TAS ANTIGRAVITY <span style="opacity:0.65;font-size:10px;">v2.3</span></div>
              <div class="ag-sub" id="ag-hdr-meta">Gen 5 1000Hz WASM AI &amp; 3D Mod Menu</div>
            </div>
          </div>
          <div class="ag-hdr-actions">
            <button id="ag-dababy-toggle" class="ag-dababy-btn" title="Echte 3D DaBaby Car Mod (LESS GOOO!!)">🚗 DaBaby</button>
            <button id="ag-fairplay-toggle" class="ag-fp-btn">🛡 Fair-Play AAN</button>
            <button id="ag-theme-btn" class="ag-icon-btn" title="Wissel thema">${THEME_LABELS[THEMES[themeIdx]]}</button>
            <button id="ag-hide-btn" class="ag-icon-btn" title="Verberg (F2)">—</button>
          </div>
        </div>

        <div class="ag-tabs">
          <button class="ag-tab active" data-tab="ai">🤖 AI</button>
          <button class="ag-tab" data-tab="tas">🎮 TAS &amp; Klok</button>
          <button class="ag-tab" data-tab="runs">🏁 Runs &amp; Ghosts</button>
          <button class="ag-tab" data-tab="mods">🚗 Mods &amp; HUD</button>
        </div>

        <div class="ag-body">
          <!-- TAB 1: ALLES VAN DE AI OP 1 DUIDELIJKE PLEK -->
          <div class="ag-pane active" data-pane="ai">
            <div class="ag-col">
              <div class="ag-card glow">
                <div class="ag-card-title"><span>AI Besturing (Gen 5 Dual-Scale)</span><span id="ag-brain-badge">AUTO-WR</span></div>
                <select id="ag-brain-select" class="ag-select">
                  <option value="auto-wr" selected>⚡ Auto-WR Jager (Gen 5 Dual-Scale + MAP-Elites + Fusion)</option>
                  <option value="sep-cma">🧬 Sep-CMA-ES (Adaptieve Covariantie NN)</option>
                  <option value="hyper-nn">🧠 Hyper-NN (18-Sensor OpenAI-ES + Imitation)</option>
                  <option value="ghost-fusion">👻 Ghost-Fusion + MAP-Elites Sector-Stitcher</option>
                  <option value="precision">🎯 1000Hz Precisie WR-Hunter</option>
                </select>
                <div class="ag-grid-3">
                  <button id="ag-ai-start" class="ag-btn ag-btn-primary">⚡ Start AI</button>
                  <button id="ag-ai-escape" class="ag-btn ag-btn-warn" title="Diepe Crash-Backtrack">🔓 Escape</button>
                  <button id="ag-ai-reset" class="ag-btn ag-btn-bad">↺ Reset</button>
                </div>
                <div class="ag-grid-3">
                  <button id="ag-ai-play" class="ag-btn ag-btn-good">▶ Rijd Beste</button>
                  <button id="ag-ai-fuse" class="ag-btn ag-btn-plasma">⚡ Fuse Sectors</button>
                  <button id="ag-ai-to-tas" class="ag-btn">📥 Naar TAS</button>
                </div>
              </div>

              <div class="ag-card">
                <div class="ag-card-title"><span>Training Seeding &amp; Referentie</span></div>
                <div class="ag-grid-2">
                  <button id="ag-seed-human" class="ag-btn ag-btn-sm">🏁 Seed Eigen Ronde</button>
                  <button id="ag-seed-lb" class="ag-btn ag-btn-sm ag-btn-plasma">🏆 Seed Top-5 Ghosts</button>
                  <button id="ag-pretrain-nn" class="ag-btn ag-btn-sm ag-btn-primary">🧠 Pre-Train NN</button>
                  <button id="ag-load-hm" class="ag-btn ag-btn-sm ag-btn-warn">🔥 Heatmap vs WR</button>
                </div>
                <div id="ag-hm-info" class="ag-muted" style="font-size:10px;">Gebruik eigen ronde of openbare Top-5 ghosts als leerbasis.</div>
              </div>

              <div class="ag-card">
                <div class="ag-card-title"><span>Workers, Horizon &amp; 3D Overlays</span><button id="ag-eco-btn" class="ag-btn ag-btn-sm">🌙 Eco: UIT</button></div>
                <div class="ag-grid-3">
                  <div><div class="ag-row"><span class="ag-muted">Workers</span><strong id="ag-workers-val">4</strong></div><input id="ag-workers" class="ag-range" type="range" min="1" max="16" value="4"></div>
                  <div><div class="ag-row"><span class="ag-muted">Bots</span><strong id="ag-pop-val">30</strong></div><input id="ag-pop" class="ag-range" type="range" min="10" max="80" step="2" value="30"></div>
                  <div><div class="ag-row"><span class="ag-muted">Horizon</span><strong id="ag-horizon-val">8s</strong></div><input id="ag-horizon" class="ag-range" type="range" min="4" max="120" step="2" value="8"></div>
                </div>
                <div class="ag-grid-2" style="margin-top:2px;">
                  <label class="ag-row"><span>🌈 3D Racelijn</span><input type="checkbox" id="ag-chk-ribbon" checked></label>
                  <label class="ag-row"><span>🎯 Rem-Pijlen</span><input type="checkbox" id="ag-chk-brakes" checked></label>
                  <label class="ag-row"><span>🛸 3D Swarm</span><input type="checkbox" id="ag-chk-swarm" checked></label>
                  <label class="ag-row"><span>🔥 Heatmap</span><input type="checkbox" id="ag-chk-heatmap" checked></label>
                </div>
              </div>
            </div>

            <div class="ag-col">
              <div class="ag-card glow">
                <div class="ag-f1-strip">
                  <div class="ag-kpi cyan"><span>AI Beste</span><strong id="ag-kpi-ai">--</strong></div>
                  <div class="ag-kpi plasma"><span>Theoretisch</span><strong id="ag-kpi-theo">--</strong></div>
                  <div class="ag-kpi"><span>WR (#1)</span><strong id="ag-kpi-wr">--</strong></div>
                  <div class="ag-kpi good"><span>Score</span><strong id="ag-kpi-grade">-</strong></div>
                </div>
                <div class="ag-row">
                  <span class="ag-muted" id="ag-goal-label">Klaar om te trainen op PolyTrack</span>
                  <input id="ag-target-sec" class="ag-input ag-mono" type="number" step="0.1" value="21.999" style="width:66px;" title="Streeftijd (s)">
                </div>
                <div class="ag-prog-wrap"><div class="ag-prog-bar" id="ag-goal-bar"></div></div>
              </div>

              <div class="ag-card">
                <div class="ag-card-title"><span>MAP-Elites 3×3 Rijstijlen</span><span class="ag-muted">Klik = laad lijn</span></div>
                <div class="ag-map-grid" id="ag-map-grid"></div>
              </div>

              <div class="ag-grid-2">
                <canvas id="ag-swarm-canvas" class="ag-canvas" width="168" height="94"></canvas>
                <canvas id="ag-fitness-canvas" class="ag-canvas" width="168" height="94"></canvas>
              </div>

              <div class="ag-card grow">
                <div class="ag-card-title"><span>🎙 Live AI Coach</span></div>
                <div class="ag-radio-feed" id="ag-radio-feed"></div>
              </div>
            </div>
          </div>

          <!-- TAB 2: TAS & KLOK (STRAIGHTFORWARD) -->
          <div class="ag-pane" data-pane="tas">
            <div class="ag-col">
              <div class="ag-card glow">
                <div class="ag-card-title"><span>Snelheid &amp; Frame-Step</span><strong id="ag-speed-val" class="ag-mono">1.00x</strong></div>
                <input id="ag-speed-slider" class="ag-range" type="range" min="0.05" max="2.0" step="0.05" value="1.0">
                <div class="ag-grid-4">
                  <button class="ag-btn ag-btn-sm ag-spd-preset" data-s="0.1">0.1x</button>
                  <button class="ag-btn ag-btn-sm ag-spd-preset" data-s="0.25">0.25x</button>
                  <button class="ag-btn ag-btn-sm ag-spd-preset" data-s="0.5">0.5x</button>
                  <button class="ag-btn ag-btn-sm ag-spd-preset" data-s="1.0">1.0x</button>
                </div>
                <div class="ag-grid-3">
                  <button id="ag-pause-btn" class="ag-btn ag-btn-warn">⏸ Pauzeren (P)</button>
                  <button id="ag-step1-btn" class="ag-btn">+1 Frame (.)</button>
                  <button id="ag-step5-btn" class="ag-btn">+5 Frames (,)</button>
                </div>
              </div>

              <div class="ag-card">
                <div class="ag-card-title"><span>1000Hz TAS Opnemen &amp; Afspelen</span></div>
                <div class="ag-grid-2">
                  <button id="ag-rec-btn" class="ag-btn ag-btn-bad">⏺ Opnemen</button>
                  <button id="ag-play-btn" class="ag-btn ag-btn-good">▶ Speel 1000Hz TAS</button>
                </div>
                <div class="ag-grid-2">
                  <button id="ag-reset-car-btn" class="ag-btn">↺ Reset Auto (R)</button>
                  <button id="ag-seed-editor" class="ag-btn">🤖 Gebruik als AI Seed</button>
                </div>
              </div>

              <div class="ag-card grow">
                <div class="ag-card-title"><span>1000Hz Lossless Smoother (0ms verlies)</span></div>
                <div class="ag-grid-3">
                  <label class="ag-muted">MinHold<input id="ag-sm-hold" class="ag-input" type="number" value="30" style="width:100%;"></label>
                  <label class="ag-muted">MinGap<input id="ag-sm-gap" class="ag-input" type="number" value="25" style="width:100%;"></label>
                  <label class="ag-muted">MaxVerlies<input id="ag-sm-loss" class="ag-input" type="number" value="0" style="width:100%;"></label>
                </div>
                <div class="ag-grid-2">
                  <button id="ag-smooth-v2-btn" class="ag-btn ag-btn-primary">✨ Smooth TAS</button>
                  <button id="ag-smooth-undo-btn" class="ag-btn">↩ Undo</button>
                </div>
                <div id="ag-smooth-status" class="ag-muted">Maakt stuur-ruis glad in 1000Hz WASM zonder tijdverlies.</div>
              </div>
            </div>

            <div class="ag-col">
              <div class="ag-card glow grow">
                <div class="ag-card-title"><span>Replay Import / Export (.ptrec, Pastebin, JSON, CSV)</span></div>
                <textarea id="ag-import-text" class="ag-textarea" rows="13" placeholder="Plak een PolyTrack replay string (eN...), Pastebin 1500,wa, JSON of CSV..."></textarea>
                <div class="ag-grid-4">
                  <button class="ag-btn ag-btn-sm ag-shift-btn" data-d="-5">-5f</button>
                  <button class="ag-btn ag-btn-sm ag-shift-btn" data-d="-1">-1f</button>
                  <button class="ag-btn ag-btn-sm ag-shift-btn" data-d="1">+1f</button>
                  <button class="ag-btn ag-btn-sm ag-shift-btn" data-d="5">+5f</button>
                </div>
                <div class="ag-grid-3">
                  <button id="ag-import-btn" class="ag-btn ag-btn-primary">📥 Importeer</button>
                  <button id="ag-export-ptrec-btn" class="ag-btn ag-btn-plasma">📋 Exporteer .ptrec</button>
                  <button id="ag-clear-tas-btn" class="ag-btn ag-btn-bad">🗑 Wis</button>
                </div>
                <div id="ag-import-status" class="ag-muted">Klaar voor import of export.</div>
              </div>
            </div>
          </div>

          <!-- TAB 3: RUNS, SPLITS & OPENBARE GHOSTS -->
          <div class="ag-pane" data-pane="runs">
            <div class="ag-col">
              <div class="ag-card glow grow">
                <div class="ag-card-title"><span>Opgeslagen Runs</span></div>
                <div class="ag-row">
                  <input id="ag-run-name" class="ag-input" placeholder="Naam van run..." style="flex:1;">
                  <button id="ag-run-save" class="ag-btn ag-btn-primary">💾 Opslaan</button>
                </div>
                <div class="ag-scroll" id="ag-runs-list"></div>
              </div>
              <div class="ag-card">
                <div class="ag-card-title"><span>Openbare Top-5 Ghosts (Alleen-lezen)</span></div>
                <div class="ag-scroll" id="ag-ghost-list" style="max-height:135px;"></div>
              </div>
            </div>

            <div class="ag-col">
              <div class="ag-card grow">
                <div class="ag-card-title"><span>Lokale Split Timer (Toets B)</span></div>
                <div class="ag-grid-3">
                  <button id="ag-split-go" class="ag-btn ag-btn-good">⏱ Split (B)</button>
                  <button id="ag-split-pb" class="ag-btn ag-btn-plasma">★ Sla PB op</button>
                  <button id="ag-split-rst" class="ag-btn">↺ Reset</button>
                </div>
                <div class="ag-scroll" id="ag-splits-list"></div>
              </div>
            </div>
          </div>

          <!-- TAB 4: MODS (ECHTE 3D DABABY) & HUD -->
          <div class="ag-pane" data-pane="mods">
            <div class="ag-col">
              <div class="ag-card glow">
                <div class="ag-card-title"><span>🚗 Echte 3D DaBaby Mod (OBJ + MP3)</span><button id="ag-dababy-horn" class="ag-btn ag-btn-sm ag-btn-warn">🔊 LESS GOOO! (H)</button></div>
                <label class="ag-row"><span>3D DaBaby Model op PolyTrack Auto</span><input type="checkbox" id="ag-dababy-chk"></label>
                <div class="ag-grid-2">
                  <select id="ag-dababy-style" class="ag-select">
                    <option value="classic">Echte DaBaby Texture</option>
                    <option value="gold">24K Gold DaBaby</option>
                    <option value="cyber">Cyber Antigravity</option>
                  </select>
                  <button id="ag-dababy-flip" class="ag-btn ag-btn-sm">🔄 Draai 180°</button>
                </div>
                <div class="ag-grid-2">
                  <div><div class="ag-row"><span class="ag-muted">Schaal</span><strong id="ag-dababy-scale-val">1.15×</strong></div><input id="ag-dababy-scale" class="ag-range" type="range" min="0.5" max="2.5" step="0.05" value="1.15"></div>
                  <div><div class="ag-row"><span class="ag-muted">Hoogte op auto</span><strong id="ag-dababy-y-val">0.35m</strong></div><input id="ag-dababy-y" class="ag-range" type="range" min="-0.6" max="1.6" step="0.05" value="0.35"></div>
                </div>
                <div class="ag-grid-3">
                  <label class="ag-row"><span>AI #1</span><input type="checkbox" id="ag-dababy-ai" checked></label>
                  <label class="ag-row"><span>MP3 SFX</span><input type="checkbox" id="ag-dababy-sfx" checked></label>
                  <label class="ag-btn ag-btn-sm" style="text-align:center;cursor:pointer;">📂 .OBJ<input type="file" id="ag-dababy-file" accept=".obj" style="display:none;"></label>
                </div>
              </div>

              <div class="ag-card grow">
                <div class="ag-card-title"><span>Zwevende HUD's &amp; Sneltoetsen</span></div>
                <label class="ag-row"><span>Live WASD / Bot Input Display</span><input type="checkbox" id="ag-hud-chk-wasd" checked></label>
                <label class="ag-row"><span>Live G-Force Radar &amp; Snelheid HUD</span><input type="checkbox" id="ag-hud-chk-gf" checked></label>
                <label class="ag-row"><span>Auto-Respawn Live tijdens AI-training</span><input type="checkbox" id="ag-chk-respawn"></label>
                <label class="ag-row"><span>Sneltoetsen actief (F2, P, ., ,, B, H)</span><input type="checkbox" id="ag-hud-chk-hk" checked></label>
                <div class="ag-muted ag-mono" style="margin-top:auto;">F2: Menu • P: Pauze • . / ,: +1/+5f • B: Split • H: LESS GOOO!</div>
              </div>
            </div>

            <div class="ag-col">
              <div class="ag-card glow grow">
                <div class="ag-card-title"><span>Live Self-Test Diagnostics</span><button id="ag-diag-btn" class="ag-btn ag-btn-sm ag-btn-primary">▶ Run Check</button></div>
                <pre id="ag-diag-out" class="ag-textarea" style="flex:1;overflow:auto;">Klik "Run Check" om alle modules (Fair-Play, AI Gen 5, G-Force, 3D DaBaby, WASM Pool) live te controleren.</pre>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(root);

    // Cache DOM refs
    el.root = root;
    el.panel = root.querySelector('#ag-panel');
    el.openBtn = root.querySelector('#ag-open-btn');
    el.hdrMeta = root.querySelector('#ag-hdr-meta');
    el.dababyBtn = root.querySelector('#ag-dababy-toggle');
    el.fpBtn = root.querySelector('#ag-fairplay-toggle');
    el.themeBtn = root.querySelector('#ag-theme-btn');
    el.radioToast = root.querySelector('#ag-hud-radio-toast');

    el.hudWasd = root.querySelector('#ag-hud-wasd');
    el.hudGf = root.querySelector('#ag-hud-gforce');
    el.hudSrc = root.querySelector('#ag-hud-src');
    el.hudKeys = { w: root.querySelector('#ag-kw'), a: root.querySelector('#ag-ka'), s: root.querySelector('#ag-ks'), d: root.querySelector('#ag-kd') };
    el.gforceCanvas = root.querySelector('#ag-gforce-canvas');
    el.hudSpeedTxt = root.querySelector('#ag-hud-speed');
    el.hudDriftTxt = root.querySelector('#ag-hud-drift');

    el.aiStartBtn = root.querySelector('#ag-ai-start');
    el.kpiAiTime = root.querySelector('#ag-kpi-ai');
    el.kpiTheoTime = root.querySelector('#ag-kpi-theo');
    el.kpiWrTime = root.querySelector('#ag-kpi-wr');
    el.kpiGrade = root.querySelector('#ag-kpi-grade');
    el.goalBar = root.querySelector('#ag-goal-bar');
    el.goalLabel = root.querySelector('#ag-goal-label');
    el.mapGrid = root.querySelector('#ag-map-grid');
    el.swarmCanvas = root.querySelector('#ag-swarm-canvas');
    el.fitnessCanvas = root.querySelector('#ag-fitness-canvas');
    el.radioFeed = root.querySelector('#ag-radio-feed');
    el.workersVal = root.querySelector('#ag-workers-val');
    el.popVal = root.querySelector('#ag-pop-val');
    el.horizonVal = root.querySelector('#ag-horizon-val');

    el.speedSlider = root.querySelector('#ag-speed-slider');
    el.speedVal = root.querySelector('#ag-speed-val');
    el.pauseBtn = root.querySelector('#ag-pause-btn');
    el.recBtn = root.querySelector('#ag-rec-btn');
    el.playBtn = root.querySelector('#ag-play-btn');
    el.ghostList = root.querySelector('#ag-ghost-list');
    el.runsList = root.querySelector('#ag-runs-list');
    el.splitsList = root.querySelector('#ag-splits-list');

    wireEvents();
    renderControlTab();
    renderAiTab();
    renderRunsAndSplits();
  }

  function wireEvents() {
    // Draggable header
    const handle = el.panel.querySelector('#ag-drag-handle');
    let drag = null;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      const r = el.panel.getBoundingClientRect();
      drag = { ox: e.clientX - r.left, oy: e.clientY - r.top };
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return;
      el.panel.style.right = 'auto';
      el.panel.style.left = Math.max(4, Math.min(window.innerWidth - 120, e.clientX - drag.ox)) + 'px';
      el.panel.style.top = Math.max(4, Math.min(window.innerHeight - 60, e.clientY - drag.oy)) + 'px';
    });
    window.addEventListener('mouseup', () => { drag = null; });

    el.openBtn.addEventListener('click', toggleMenu);
    el.panel.querySelector('#ag-hide-btn').addEventListener('click', toggleMenu);
    el.themeBtn.addEventListener('click', () => setTheme(THEMES[(themeIdx + 1) % THEMES.length]));

    // 3D DaBaby Car Mod controls
    function syncDaBabyUi() {
      const db = ns.dababyMod;
      if (!db) return;
      const on = Boolean(db.state.enabled);
      if (el.dababyBtn) {
        el.dababyBtn.classList.toggle('on', on);
        el.dababyBtn.textContent = on ? '🚗 DaBaby AAN' : '🚗 DaBaby';
      }
      const c1 = el.panel.querySelector('#ag-dababy-chk');
      const sel = el.panel.querySelector('#ag-dababy-style');
      const sc = el.panel.querySelector('#ag-dababy-scale');
      const scVal = el.panel.querySelector('#ag-dababy-scale-val');
      const ySl = el.panel.querySelector('#ag-dababy-y');
      const yVal = el.panel.querySelector('#ag-dababy-y-val');
      const aiC = el.panel.querySelector('#ag-dababy-ai');
      const sfxC = el.panel.querySelector('#ag-dababy-sfx');
      if (c1) c1.checked = on;
      if (sel) sel.value = db.state.style;
      if (sc) sc.value = String(db.state.scale);
      if (scVal) scVal.textContent = db.state.scale.toFixed(2) + '×';
      if (ySl) ySl.value = String(db.state.yOffset);
      if (yVal) yVal.textContent = db.state.yOffset.toFixed(2) + 'm';
      if (aiC) aiC.checked = Boolean(db.state.applyToAiBest);
      if (sfxC) sfxC.checked = Boolean(db.state.sfxEnabled);
    }
    el.dababyBtn?.addEventListener('click', () => { ns.dababyMod?.setEnabled(); syncDaBabyUi(); });
    el.panel.querySelector('#ag-dababy-chk')?.addEventListener('change', (e) => { ns.dababyMod?.setEnabled(e.target.checked); syncDaBabyUi(); });
    el.panel.querySelector('#ag-dababy-style')?.addEventListener('change', (e) => { ns.dababyMod?.setStyle(e.target.value); syncDaBabyUi(); });
    el.panel.querySelector('#ag-dababy-scale')?.addEventListener('input', (e) => { ns.dababyMod?.setScale(parseFloat(e.target.value)); syncDaBabyUi(); });
    el.panel.querySelector('#ag-dababy-y')?.addEventListener('input', (e) => { ns.dababyMod?.setYOffset(parseFloat(e.target.value)); syncDaBabyUi(); });
    el.panel.querySelector('#ag-dababy-flip')?.addEventListener('click', () => { ns.dababyMod?.setFlip180(); syncDaBabyUi(); });
    el.panel.querySelector('#ag-dababy-ai')?.addEventListener('change', (e) => { ns.dababyMod?.setApplyToAiBest(e.target.checked); syncDaBabyUi(); });
    el.panel.querySelector('#ag-dababy-sfx')?.addEventListener('change', (e) => { ns.dababyMod?.setSfxEnabled(e.target.checked); syncDaBabyUi(); });
    el.panel.querySelector('#ag-dababy-horn')?.addEventListener('click', () => ns.dababyMod?.triggerHorn());
    el.panel.querySelector('#ag-dababy-file')?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => { if (typeof reader.result === 'string') ns.dababyMod?.loadCustomObj(reader.result); };
      reader.readAsText(f);
    });
    ns.dababyMod?.onChange?.(syncDaBabyUi);
    syncDaBabyUi();

    // Fair-Play Upload-Blocker toggle
    el.fpBtn.addEventListener('click', () => {
      const cur = clock.getFairPlayState().blockUploads;
      clock.setBlockLeaderboardUploads(!cur);
      updateFairPlayUi();
      raceEngineer?.push?.('FAIR-PLAY', !cur ? 'Upload-Blocker AAN — online leaderboard-inzendingen geblokkeerd.' : 'Let op: Upload-Blocker staat UIT.', !cur ? 'good' : 'warn');
    });

    el.panel.querySelectorAll('.ag-tab').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));

    // AI Tab controls (alles van de AI op 1 plek!)
    el.panel.querySelector('#ag-brain-select').addEventListener('change', (e) => {
      activeBrain = e.target.value;
      el.panel.querySelector('#ag-brain-badge').textContent = activeBrain.toUpperCase();
      if (activeBrain === 'precision') evolver.setAiMode('precision');
      else if (activeBrain === 'hyper-nn' || activeBrain === 'sep-cma') evolver.setAiMode('nn');
      else evolver.setAiMode('hybrid');
      raceEngineer?.push?.('BREIN', `AI-modus gewisseld naar ${activeBrain.toUpperCase()}.`, 'info');
    });
    el.aiStartBtn.addEventListener('click', () => (evolver.state.running ? evolver.stopEvolution() : evolver.startEvolution()));
    el.panel.querySelector('#ag-ai-escape').addEventListener('click', () => evolver.triggerCrashEscape());
    el.panel.querySelector('#ag-ai-reset').addEventListener('click', () => { liveMapElites?.clear?.(); evolver.resetEvolution(); });
    el.panel.querySelector('#ag-ai-play').addEventListener('click', () => evolver.playBestLive());
    el.panel.querySelector('#ag-ai-to-tas').addEventListener('click', () => { evolver.loadBestIntoEditor(); switchTab('tas'); });
    el.panel.querySelector('#ag-ai-fuse').addEventListener('click', () => {
      if (!agBrains || !liveMapElites) return;
      const elites = liveMapElites.getAllElites();
      const fused = agBrains.fuseBestSectors(elites);
      if (fused.candidates.length > 0) {
        evolver.seedFromImportedTransitions?.(fused.candidates[0].transitions, 'Ghost-Fusion Sector Stitch');
        raceEngineer?.push?.('FUSION', `Sector-Stitcher gebouwd! Theoretische ronde: ${fmtMs(fused.theoreticalBestMs)}.`, 'plasma');
      } else {
        raceEngineer?.push?.('FUSION', 'Minimaal 2 verschillende gefinishte lijnen nodig in MAP-Elites voor sector-fusie.', 'warn');
      }
    });

    el.panel.querySelector('#ag-seed-human').addEventListener('click', () => evolver.seedFromHumanLap());
    el.panel.querySelector('#ag-seed-lb').addEventListener('click', () => evolver.seedFromLeaderboard());
    el.panel.querySelector('#ag-pretrain-nn').addEventListener('click', () => evolver.pretrainNnFromReference());
    el.panel.querySelector('#ag-load-hm').addEventListener('click', async () => {
      const r = await evolver.loadHeatmapReference();
      el.panel.querySelector('#ag-hm-info').textContent = r.ok ? `Heatmap actief: ${r.label}` : (r.error || 'Geen ghost gevonden');
    });

    el.panel.querySelector('#ag-eco-btn').addEventListener('click', (e) => {
      const next = !evolver.config.ecoMode;
      evolver.setEcoMode(next);
      e.target.textContent = next ? '🌙 Eco: AAN' : '🌙 Eco: UIT';
    });
    el.panel.querySelector('#ag-workers').addEventListener('input', (e) => evolver.updateConfigLive({ workerCount: parseInt(e.target.value, 10) }));
    el.panel.querySelector('#ag-pop').addEventListener('input', (e) => evolver.updateConfigLive({ populationSize: parseInt(e.target.value, 10) }));
    el.panel.querySelector('#ag-horizon').addEventListener('input', (e) => evolver.updateConfigLive({ horizonSec: parseFloat(e.target.value) }));
    el.panel.querySelector('#ag-target-sec').addEventListener('change', (e) => { targetTimeSec = Math.max(1, parseFloat(e.target.value) || 20); renderAiTab(); });

    el.panel.querySelector('#ag-chk-ribbon').addEventListener('change', (e) => ns.physicsPool.sendSwarmCommand({ action: 'setShowRibbon', value: e.target.checked }));
    el.panel.querySelector('#ag-chk-brakes').addEventListener('change', (e) => ns.physicsPool.sendSwarmCommand({ action: 'setShowBrakePoints', value: e.target.checked }));
    el.panel.querySelector('#ag-chk-swarm').addEventListener('change', (e) => evolver.setSwarm3dVisible(e.target.checked));
    el.panel.querySelector('#ag-chk-heatmap').addEventListener('change', (e) => evolver.setHeatmapEnabled(e.target.checked));

    el.mapGrid.addEventListener('click', (e) => {
      const cell = e.target.closest('.ag-niche');
      if (!cell || !liveMapElites) return;
      const idx = parseInt(cell.dataset.niche, 10);
      const item = liveMapElites.grid[idx];
      if (item && item.rawTransitions?.length) {
        evolver.seedFromImportedTransitions?.(item.rawTransitions, `MAP-Elites (${item.nicheLabel})`);
        raceEngineer?.push?.('ARCHIVE', `Niche geladen: ${item.nicheLabel} (${item.finished ? fmtMs(item.finishMs) : 'CP ' + item.maxCp}).`, 'good');
      }
    });

    // TAS & Klok tab
    el.speedSlider.addEventListener('input', (e) => clock.setTimeScale(parseFloat(e.target.value)));
    el.panel.querySelectorAll('.ag-spd-preset').forEach((b) => b.addEventListener('click', () => clock.setTimeScale(parseFloat(b.dataset.s))));
    el.pauseBtn.addEventListener('click', () => clock.togglePause());
    el.panel.querySelector('#ag-step1-btn').addEventListener('click', () => clock.stepFrames(1));
    el.panel.querySelector('#ag-step5-btn').addEventListener('click', () => clock.stepFrames(5));
    el.recBtn.addEventListener('click', () => core.state.recording ? core.stopRecording() : core.startRecording());
    el.playBtn.addEventListener('click', () => core.state.playing ? core.stopPlayback() : core.startPlayback());
    el.panel.querySelector('#ag-reset-car-btn').addEventListener('click', () => clock.resetCarToStart());
    el.panel.querySelector('#ag-seed-editor').addEventListener('click', () => evolver.seedFromEditor());

    el.panel.querySelectorAll('.ag-shift-btn').forEach((b) => b.addEventListener('click', () => core.shiftAllFrames(parseInt(b.dataset.d, 10))));
    el.panel.querySelector('#ag-smooth-v2-btn').addEventListener('click', async () => {
      const stEl = el.panel.querySelector('#ag-smooth-status');
      const minHoldMs = parseInt(el.panel.querySelector('#ag-sm-hold').value, 10) || 30;
      const minGapMs = parseInt(el.panel.querySelector('#ag-sm-gap').value, 10) || 25;
      const maxLossMs = parseInt(el.panel.querySelector('#ag-sm-loss').value, 10) || 0;
      stEl.textContent = '1000Hz Lossless Smoother actief...';
      const res = await core.smoothCurrentTasVerified({ minHoldMs, minGapMs, maxLossMs, onProgress: (p) => { stEl.textContent = p.text || 'Bezig...'; } });
      stEl.textContent = res.ok
        ? `Klaar! ${res.beforeTransitions} -> ${res.afterTransitions} transities (${res.afterFinishMs ? fmtMs(res.afterFinishMs) : 'ok'})`
        : `Fout: ${res.error || 'mislukt'}`;
    });
    el.panel.querySelector('#ag-smooth-undo-btn').addEventListener('click', () => core.undoLastSmooth());

    el.panel.querySelector('#ag-import-btn').addEventListener('click', async () => {
      const stEl = el.panel.querySelector('#ag-import-status');
      try {
        const res = await core.importUniversalTas(el.panel.querySelector('#ag-import-text').value);
        stEl.textContent = `Geimporteerd (${res.formatName}): ${res.transitionsMs.length} 1000Hz transities.`;
      } catch (err) {
        stEl.textContent = 'Import fout: ' + err.message;
      }
    });
    el.panel.querySelector('#ag-export-ptrec-btn').addEventListener('click', async () => {
      const tr = getCurrentTransitionsForExport();
      const rec = await ns.physicsPool.encodeTransitionsToRecording(tr);
      el.panel.querySelector('#ag-import-text').value = rec;
      el.panel.querySelector('#ag-import-status').textContent = `Geexporteerd als echte PolyTrack .ptrec (${rec.length} tekens).`;
    });
    el.panel.querySelector('#ag-clear-tas-btn').addEventListener('click', () => core.clearEvents());

    // Runs & Ghosts tab
    el.panel.querySelector('#ag-run-save').addEventListener('click', () => {
      core.saveRun(el.panel.querySelector('#ag-run-name').value, evolver?.state?.trackName || core.state.currentTrack);
      renderRunsAndSplits();
    });
    el.runsList.addEventListener('click', (e) => {
      const load = e.target.closest('.ag-run-load');
      const del = e.target.closest('.ag-run-del');
      if (load) { core.loadRun(load.dataset.id); switchTab('tas'); }
      if (del) { core.deleteRun(del.dataset.id); renderRunsAndSplits(); }
    });
    el.ghostList.addEventListener('click', (e) => {
      const btn = e.target.closest('.ag-play-lb');
      if (btn) evolver.playLeaderboardEntry(parseInt(btn.dataset.idx, 10));
    });
    el.panel.querySelector('#ag-split-go').addEventListener('click', () => { core.state.timer.running ? core.recordSplit() : core.startTimer(); renderRunsAndSplits(); });
    el.panel.querySelector('#ag-split-pb').addEventListener('click', () => { core.saveCurrentSplitsAsPb(); renderRunsAndSplits(); });
    el.panel.querySelector('#ag-split-rst').addEventListener('click', () => { core.resetTimer(); renderRunsAndSplits(); });

    // Mods & HUD tab
    el.panel.querySelector('#ag-hud-chk-wasd').addEventListener('change', (e) => { el.hudWasd.style.display = e.target.checked ? 'flex' : 'none'; });
    el.panel.querySelector('#ag-hud-chk-gf').addEventListener('change', (e) => { el.hudGf.style.display = e.target.checked ? 'flex' : 'none'; });
    el.panel.querySelector('#ag-chk-respawn').addEventListener('change', (e) => evolver.setAutoRespawnLive(e.target.checked));
    el.panel.querySelector('#ag-hud-chk-hk').addEventListener('change', (e) => core.updateSettings({ hotkeysEnabled: e.target.checked }));
    el.panel.querySelector('#ag-diag-btn').addEventListener('click', () => {
      const fp = clock.getFairPlayState();
      const me = liveMapElites ? liveMapElites.getStats() : null;
      const lines = [
        `[OK] TAS Antigravity v2.3 (4 overzichtelijke tabs)`,
        `[OK] Fair-Play Shield: ${fp.blockUploads ? 'AAN' : 'UIT'} (blocked=${fp.blockedCount})`,
        `[OK] AI Brains v${agBrains?.version}: Gen 5 Dual-Scale + MAP-Elites (${me ? `${me.filledCells}/${me.totalCells}` : '0/9'})`,
        `[OK] Live G-Force HUD: speed=${gfState.speedKmh} km/h latG=${gfState.latG.toFixed(2)} lonG=${gfState.lonG.toFixed(2)}`,
        `[OK] 3D DaBaby Mod v${ns.dababyMod?.version}: enabled=${Boolean(ns.dababyMod?.state?.enabled)} tris=${ns.dababyMod?.state?.triangleCount} mp3=${Boolean(ns.dababyMod?.state?.audioReady)}`,
        `[OK] PolyTrack WASM Pool klaar: ${Boolean(evolver?.state?.simReady)}`,
      ];
      el.panel.querySelector('#ag-diag-out').textContent = lines.join('\n');
    });

    // Global hotkeys
    window.addEventListener('keydown', (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.code === 'F2') { e.preventDefault(); toggleMenu(); return; }
      if (!core.settings.hotkeysEnabled) return;
      if (e.code === 'KeyP') { e.preventDefault(); clock.togglePause(); }
      else if (e.code === 'Period') { e.preventDefault(); clock.stepFrames(1); }
      else if (e.code === 'Comma') { e.preventDefault(); clock.stepFrames(5); }
      else if (e.code === 'BracketLeft') { clock.setTimeScale(Math.max(0.05, clock.state.timeScale - 0.1)); }
      else if (e.code === 'BracketRight') { clock.setTimeScale(Math.min(2.0, clock.state.timeScale + 0.1)); }
      else if (e.code === 'KeyB') { core.state.timer.running ? core.recordSplit() : core.startTimer(); renderRunsAndSplits(); }
    });
    window.addEventListener('ag-tas-toggle-menu', toggleMenu);

    clock.onStateChange(renderControlTab);
    core.onChange(() => { renderControlTab(); renderRunsAndSplits(); });
    evolver.onChange(renderAiTab);
    raceEngineer?.onChange?.((sum, msgs) => {
      renderRadioFeed();
      if (msgs[0] && (msgs[0].severity === 'plasma' || msgs[0].severity === 'good') && el.radioToast) {
        el.radioToast.textContent = `🎙 [${msgs[0].tag}] ${msgs[0].text}`;
        el.radioToast.style.display = 'block';
        clearTimeout(el.radioToast.__t);
        el.radioToast.__t = orig.setTimeout(() => { el.radioToast.style.display = 'none'; }, 3800);
      }
    });

    // 30Hz HUD refresh loop
    orig.setInterval(() => {
      renderFloatingHuds();
      renderControlTab();
    }, 33);
  }

  if (document.body) injectUI();
  else document.addEventListener('DOMContentLoaded', injectUI);

  ns.uiInitialized = true;
  ns.ui = {
    version: 4,
    toggleMenu,
    switchTab,
    setTheme,
    computeLiveGForceTopFrame,
    getLiveGForceState: () => ({ ...gfState }),
    getLiveMapElites: () => liveMapElites,
  };
})();
