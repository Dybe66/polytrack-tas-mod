(function () {
  'use strict';

  const ns = window.__PolyTrackTAS;
  if (!ns || ns.swarm3dInitialized) return;

  const { orig, cameraState, simCapture } = ns;

  // 10 floats per sample in Float32Array trail:
  // [0:tMs, 1:x, 2:y, 3:z, 4:qx, 5:qy, 6:qz, 7:qw, 8:speedKmh, 9:cp]
  const STRIDE = 10;

  // Low-poly TrackMania-style racecar mesh in local car space (meters)
  // PolyTrack car forward = -Z or +Z; symmetric chassis looks great either way,
  // with nose taper on -Z and rear wing on +Z.
  const CAR_VERTS = [
    // Onderkant chassis (0..3)
    [-0.92, 0.15, -2.05], // 0: FL bottom
    [0.92, 0.15, -2.05],  // 1: FR bottom
    [0.98, 0.15, 2.0],    // 2: RR bottom
    [-0.98, 0.15, 2.0],   // 3: RL bottom
    // Bovenkant neus/body (4..7)
    [-0.78, 0.52, -1.95], // 4: FL hood
    [0.78, 0.52, -1.95],  // 5: FR hood
    [0.88, 0.72, 1.85],   // 6: RR deck
    [-0.88, 0.72, 1.85],  // 7: RL deck
    // Cockpit dak (8..11)
    [-0.52, 1.02, -0.35], // 8: FL roof
    [0.52, 1.02, -0.35],  // 9: FR roof
    [0.56, 0.98, 0.95],   // 10: RR roof
    [-0.56, 0.98, 0.95],  // 11: RL roof
  ];

  const CAR_EDGES = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
    [8, 9], [9, 10], [10, 11], [11, 8],
    [4, 8], [5, 9], [6, 10], [7, 11],
  ];

  const CAR_FACES = [
    [4, 5, 6, 7],   // body top
    [8, 9, 10, 11], // roof
    [0, 1, 5, 4],   // front nose
    [2, 3, 7, 6],   // rear
    [0, 3, 7, 4],   // left side
    [1, 2, 6, 5],   // right side
  ];

  const state = {
    enabled: true,
    showTrails: true,
    showLabels: true,
    generation: 0,
    bots: [], // [{ botIndex, rank, isBest, isElite, summary, trail: Float32Array, pointCount }]
    heatmap: null, // { refLabel, points: [{x,y,z,heat}], hotspots: [{tStart,lossMs,speedDiff,x,y,z}] }
    maxDurationMs: 6000,
    loopStartRealMs: orig.perfNow(),
  };

  let overlayCanvas = null;
  let overlayCtx = null;
  let wasCleared = true;

  function ensureCanvas() {
    if (overlayCanvas && overlayCanvas.isConnected) return overlayCanvas;
    if (!document.body) return null;

    const c = document.createElement('canvas');
    c.id = 'pt-swarm-3d-canvas';
    c.style.cssText = [
      'position: fixed',
      'left: 0',
      'top: 0',
      'width: 100vw',
      'height: 100vh',
      'pointer-events: none',
      'z-index: 999990',
    ].join(';');
    document.body.appendChild(c);
    overlayCanvas = c;
    overlayCtx = c.getContext('2d');
    return c;
  }

  function syncCanvasSize() {
    const c = ensureCanvas();
    if (!c) return null;

    const gameCanvas = cameraState.canvas || document.getElementById('screen');
    const rect = gameCanvas
      ? gameCanvas.getBoundingClientRect()
      : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(1, Math.round(rect.width));
    const cssH = Math.max(1, Math.round(rect.height));

    c.style.left = `${rect.left}px`;
    c.style.top = `${rect.top}px`;
    c.style.width = `${cssW}px`;
    c.style.height = `${cssH}px`;

    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (c.width !== targetW || c.height !== targetH) {
      c.width = targetW;
      c.height = targetH;
    }

    overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: overlayCtx, width: cssW, height: cssH };
  }

  function projectPoint(wx, wy, wz, view, proj, width, height) {
    const vx = view[0] * wx + view[4] * wy + view[8] * wz + view[12];
    const vy = view[1] * wx + view[5] * wy + view[9] * wz + view[13];
    const vz = view[2] * wx + view[6] * wy + view[10] * wz + view[14];
    const vw = view[3] * wx + view[7] * wy + view[11] * wz + view[15];

    const cx = proj[0] * vx + proj[4] * vy + proj[8] * vz + proj[12] * vw;
    const cy = proj[1] * vx + proj[5] * vy + proj[9] * vz + proj[13] * vw;
    const cw = proj[3] * vx + proj[7] * vy + proj[11] * vz + proj[15] * vw;

    if (cw <= 0.15) return null;
    const invW = 1 / cw;
    return {
      x: (cx * invW * 0.5 + 0.5) * width,
      y: (0.5 - cy * invW * 0.5) * height,
      depth: cw,
    };
  }

  function rotateByQuat(lx, ly, lz, qx, qy, qz, qw, px, py, pz) {
    const tx = 2 * (qy * lz - qz * ly);
    const ty = 2 * (qz * lx - qx * lz);
    const tz = 2 * (qx * ly - qy * lx);
    return [
      px + lx + qw * tx + (qy * tz - qz * ty),
      py + ly + qw * ty + (qz * tx - qx * tz),
      pz + lz + qw * tz + (qx * ty - qy * tx),
    ];
  }

  function sampleTrailAt(trail, pointCount, tMs) {
    if (!trail || pointCount === 0) return null;
    if (pointCount === 1 || tMs <= trail[0]) {
      return {
        x: trail[1], y: trail[2], z: trail[3],
        qx: trail[4], qy: trail[5], qz: trail[6], qw: trail[7],
        speedKmh: trail[8], cp: trail[9], ended: false,
      };
    }

    const lastBase = (pointCount - 1) * STRIDE;
    const lastT = trail[lastBase];
    if (tMs >= lastT) {
      return {
        x: trail[lastBase + 1], y: trail[lastBase + 2], z: trail[lastBase + 3],
        qx: trail[lastBase + 4], qy: trail[lastBase + 5], qz: trail[lastBase + 6], qw: trail[lastBase + 7],
        speedKmh: trail[lastBase + 8], cp: trail[lastBase + 9],
        ended: true,
        endedAgoMs: tMs - lastT,
      };
    }

    // Binary search op timestamp
    let lo = 0;
    let hi = pointCount - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (trail[mid * STRIDE] <= tMs) lo = mid;
      else hi = mid;
    }

    const b0 = lo * STRIDE;
    const b1 = hi * STRIDE;
    const t0 = trail[b0];
    const t1 = trail[b1];
    const alpha = t1 > t0 ? Math.max(0, Math.min(1, (tMs - t0) / (t1 - t0))) : 0;

    // Linear interpolation voor positie en genormaliseerde nlerp voor quaternion
    let qx1 = trail[b1 + 4], qy1 = trail[b1 + 5], qz1 = trail[b1 + 6], qw1 = trail[b1 + 7];
    const qx0 = trail[b0 + 4], qy0 = trail[b0 + 5], qz0 = trail[b0 + 6], qw0 = trail[b0 + 7];
    const dot = qx0 * qx1 + qy0 * qy1 + qz0 * qz1 + qw0 * qw1;
    if (dot < 0) {
      qx1 = -qx1; qy1 = -qy1; qz1 = -qz1; qw1 = -qw1;
    }
    let qx = qx0 + (qx1 - qx0) * alpha;
    let qy = qy0 + (qy1 - qy0) * alpha;
    let qz = qz0 + (qz1 - qz0) * alpha;
    let qw = qw0 + (qw1 - qw0) * alpha;
    const qLen = Math.hypot(qx, qy, qz, qw) || 1;
    qx /= qLen; qy /= qLen; qz /= qLen; qw /= qLen;

    return {
      x: trail[b0 + 1] + (trail[b1 + 1] - trail[b0 + 1]) * alpha,
      y: trail[b0 + 2] + (trail[b1 + 2] - trail[b0 + 2]) * alpha,
      z: trail[b0 + 3] + (trail[b1 + 3] - trail[b0 + 3]) * alpha,
      qx, qy, qz, qw,
      speedKmh: trail[b0 + 8] + (trail[b1 + 8] - trail[b0 + 8]) * alpha,
      cp: trail[b0 + 9],
      ended: false,
    };
  }

  function computePlaybackTimeMs() {
    // Als de echte auto op de baan rijdt, sync de hele 25-auto zwerm 1:1 op de echte racetijd!
    const live = simCapture.liveCarState;
    if (live && live.hasStarted && live.frames > 15 && (orig.perfNow() - simCapture.updatedAt < 30000 || live.frames > 0)) {
      return live.frames;
    }
    // Anders: vloeiende automatische loop zodat je alle auto's vanaf de startlijn ziet wegscheuren
    const span = Math.max(2500, state.maxDurationMs + 900);
    return (orig.perfNow() - state.loopStartRealMs) % span;
  }

  function drawCarMesh(ctx, pose, view, proj, width, height, fillStyle, strokeStyle, lineWidth) {
    const projected = new Array(CAR_VERTS.length);
    let visibleCount = 0;
    let sumDepth = 0;

    for (let i = 0; i < CAR_VERTS.length; i++) {
      const v = CAR_VERTS[i];
      const [wx, wy, wz] = rotateByQuat(
        v[0], v[1], v[2],
        pose.qx, pose.qy, pose.qz, pose.qw,
        pose.x, pose.y, pose.z
      );
      const p = projectPoint(wx, wy, wz, view, proj, width, height);
      projected[i] = p;
      if (p) {
        visibleCount++;
        sumDepth += p.depth;
      }
    }

    if (visibleCount < 4) return null;

    // Gevulde semi-transparante vlakken
    ctx.fillStyle = fillStyle;
    for (let f = 0; f < CAR_FACES.length; f++) {
      const face = CAR_FACES[f];
      const p0 = projected[face[0]];
      const p1 = projected[face[1]];
      const p2 = projected[face[2]];
      const p3 = projected[face[3]];
      if (!p0 || !p1 || !p2 || !p3) continue;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.fill();
    }

    // Strakke neon-randen
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    for (let e = 0; e < CAR_EDGES.length; e++) {
      const a = projected[CAR_EDGES[e][0]];
      const b = projected[CAR_EDGES[e][1]];
      if (!a || !b) continue;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    return {
      center: projected[8] || projected[4] || projected[0],
      depth: sumDepth / visibleCount,
    };
  }

  function drawTrailLine(ctx, trail, pointCount, tMs, view, proj, width, height, strokeStyle, lineWidth) {
    if (!trail || pointCount < 2) return;
    ctx.beginPath();
    let started = false;
    const step = pointCount > 120 ? 2 : 1;
    for (let i = 0; i < pointCount; i += step) {
      const base = i * STRIDE;
      if (trail[base] > tMs) break;
      const p = projectPoint(
        trail[base + 1], trail[base + 2] + 0.25, trail[base + 3],
        view, proj, width, height
      );
      if (!p || p.x < -200 || p.x > width + 200 || p.y < -200 || p.y > height + 200) {
        started = false;
        continue;
      }
      if (!started) {
        ctx.moveTo(p.x, p.y);
        started = true;
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }

  function heatColor(heat, alpha = 0.85) {
    const h = Math.max(0, Math.min(1, heat));
    let r, g, b;
    if (h < 0.5) {
      const k = h * 2;
      r = Math.round(34 + (250 - 34) * k);
      g = Math.round(197 + (204 - 197) * k);
      b = Math.round(94 + (21 - 94) * k);
    } else {
      const k = (h - 0.5) * 2;
      r = Math.round(250 + (239 - 250) * k);
      g = Math.round(204 + (68 - 204) * k);
      b = Math.round(21 + (68 - 21) * k);
    }
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function drawHeatmap3d(ctx, hm, view, proj, width, height) {
    if (!hm || !Array.isArray(hm.points) || hm.points.length < 2) return;
    const pts = hm.points;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const pa = projectPoint(a.x, a.y + 0.3, a.z, view, proj, width, height);
      const pb = projectPoint(b.x, b.y + 0.3, b.z, view, proj, width, height);
      if (!pa || !pb) continue;
      if (
        (pa.x < -200 || pa.x > width + 200 || pa.y < -200 || pa.y > height + 200) &&
        (pb.x < -200 || pb.x > width + 200 || pb.y < -200 || pb.y > height + 200)
      ) {
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.strokeStyle = heatColor(b.heat, 0.82);
      ctx.lineWidth = 2.5 + b.heat * 3.5;
      ctx.stroke();
    }

    // Teken 3D hotspot-markers op de grootste tijdverlies-bochten
    for (let idx = 0; idx < (hm.hotspots || []).length; idx++) {
      const hs = hm.hotspots[idx];
      const p = projectPoint(hs.x, hs.y + 1.3, hs.z, view, proj, width, height);
      if (!p || p.x < 10 || p.x > width - 10 || p.y < 20 || p.y > height - 10) continue;
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.92)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
      ctx.stroke();

      const label = `🔥 #${idx + 1} @ ${(hs.tStart / 1000).toFixed(1)}s (+${(hs.lossMs / 1000).toFixed(2)}s)`;
      ctx.font = 'bold 10.5px ui-monospace, monospace';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
      ctx.fillRect(p.x - tw / 2 - 4, p.y - 22, tw + 8, 14);
      ctx.fillStyle = '#fca5a5';
      ctx.textAlign = 'center';
      ctx.fillText(label, p.x, p.y - 11);
    }
  }

  function renderFrame() {
    orig.rAF(renderFrame);

    const hasContent = state.bots.length > 0 || Boolean(state.heatmap?.points?.length);
    if (!state.enabled || !hasContent || !cameraState.hasCamera) {
      if (!wasCleared && overlayCtx && overlayCanvas) {
        overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
        wasCleared = true;
      }
      return;
    }

    // Stop met tekenen als camera al > 2s niet meer geüpdatet is (bijv. in hoofdmenu)
    if (orig.perfNow() - cameraState.updatedAt > 2000) {
      if (!wasCleared && overlayCtx && overlayCanvas) {
        overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
        wasCleared = true;
      }
      return;
    }

    const synced = syncCanvasSize();
    if (!synced) return;
    const { ctx, width, height } = synced;
    ctx.clearRect(0, 0, width, height);
    wasCleared = false;

    const view = cameraState.view;
    const proj = cameraState.proj;
    const tMs = computePlaybackTimeMs();

    // 0. 3D Time-Loss Heatmap op de baan (Groen = snel, Geel/Rood = tijdverlies vs Leaderboard Ghost!)
    if (state.heatmap) {
      drawHeatmap3d(ctx, state.heatmap, view, proj, width, height);
    }

    // 1. Eerst rijlijnen (trails) voor de beste bots
    if (state.showTrails) {
      for (let i = state.bots.length - 1; i >= 0; i--) {
        const b = state.bots[i];
        if (!b.isBest && !b.isElite) continue;
        drawTrailLine(
          ctx,
          b.trail,
          b.pointCount,
          b.isBest ? state.maxDurationMs : tMs,
          view,
          proj,
          width,
          height,
          b.isBest ? 'rgba(74, 222, 128, 0.55)' : 'rgba(56, 189, 248, 0.25)',
          b.isBest ? 2.4 : 1.2
        );
      }
    }

    // 2. Verzamel en sorteer alle 3D-auto's van ver naar dichtbij (painter's algorithm)
    const drawList = [];
    let aliveCount = 0;
    for (let i = 0; i < state.bots.length; i++) {
      const b = state.bots[i];
      const pose = sampleTrailAt(b.trail, b.pointCount, tMs);
      if (!pose) continue;

      const isCrashed = b.summary.reason === 'crashed' || b.summary.reason === 'fell' || b.summary.reason === 'flipped';
      if (pose.ended) {
        if (isCrashed && pose.endedAgoMs < 750) {
          // Korte rode crash-flits op de plek van de crash voordat hij verdwijnt/respawnt
          const cp = projectPoint(pose.x, pose.y + 0.6, pose.z, view, proj, width, height);
          if (cp && cp.x > 0 && cp.x < width && cp.y > 0 && cp.y < height) {
            const fade = Math.max(0, 1 - pose.endedAgoMs / 750);
            ctx.strokeStyle = `rgba(239, 68, 68, ${fade * 0.9})`;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(cp.x, cp.y, 6 + (1 - fade) * 14, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        continue;
      }

      aliveCount++;
      const center = projectPoint(pose.x, pose.y + 0.5, pose.z, view, proj, width, height);
      if (!center) continue;
      if (center.x < -120 || center.x > width + 120 || center.y < -120 || center.y > height + 120) continue;

      drawList.push({ bot: b, pose, depth: center.depth });
    }

    drawList.sort((a, b) => b.depth - a.depth);

    for (let i = 0; i < drawList.length; i++) {
      const { bot, pose } = drawList[i];
      let fill, stroke, lw;
      if (bot.isBest) {
        fill = 'rgba(34, 197, 94, 0.36)';
        stroke = '#4ade80';
        lw = 2.0;
      } else if (bot.isElite) {
        fill = 'rgba(56, 189, 248, 0.24)';
        stroke = 'rgba(56, 189, 248, 0.85)';
        lw = 1.4;
      } else {
        fill = 'rgba(129, 140, 248, 0.14)';
        stroke = 'rgba(165, 180, 252, 0.55)';
        lw = 1.0;
      }

      const drawn = drawCarMesh(ctx, pose, view, proj, width, height, fill, stroke, lw);
      if (drawn && state.showLabels && (bot.isBest || (bot.isElite && drawn.depth < 75))) {
        const label = bot.isBest
          ? `★ BEST ${Math.round(pose.speedKmh)} km/h`
          : `#${bot.rank + 1} ${Math.round(pose.speedKmh)}`;
        const lx = drawn.center.x;
        const ly = drawn.center.y - 12;
        ctx.font = bot.isBest ? 'bold 11px ui-monospace, monospace' : '10px ui-monospace, monospace';
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        ctx.fillRect(lx - tw / 2 - 4, ly - 10, tw + 8, 14);
        ctx.fillStyle = bot.isBest ? '#4ade80' : '#38bdf8';
        ctx.textAlign = 'center';
        ctx.fillText(label, lx, ly + 1);
      }
    }

    // 3. Subtiele status-pill bovenin de 3D-view
    const pill = `⚡ 1-Map Swarm • Gen ${state.generation} • ${aliveCount}/${state.bots.length} auto's actief • ${(tMs / 1000).toFixed(2)}s`;
    ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
    const pw = ctx.measureText(pill).width + 20;
    const px = (width - pw) / 2;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.76)';
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(px, 12, pw, 24, 12);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#e2e8f0';
    ctx.textAlign = 'center';
    ctx.fillText(pill, width / 2, 28);
  }

  function setGenerationTrails({ generation, results, trails }) {
    const scored = [];
    let maxDur = 2500;
    for (let i = 0; i < results.length; i++) {
      const summary = results[i];
      const trail = trails[i];
      if (!summary || !trail || trail.length < STRIDE) continue;
      const fit = summary.finished && summary.finishMs
        ? 10000000 + Math.max(0, 120000 - summary.finishMs) * 100
        : (summary.maxCp || 0) * 50000 +
          (summary.netDistFromStart || 0) * 40 +
          (summary.totalDist3d || 0) * 10 +
          (summary.avgSpeedKmh || 0) * 15;
      if (summary.survivedMs > maxDur) maxDur = summary.survivedMs;
      scored.push({
        botIndex: i,
        fit,
        summary,
        trail,
        pointCount: Math.floor(trail.length / STRIDE),
      });
    }

    scored.sort((a, b) => b.fit - a.fit);
    scored.forEach((item, rank) => {
      item.rank = rank;
      item.isBest = rank === 0;
      item.isElite = rank > 0 && rank <= 3;
    });

    state.generation = generation || state.generation + 1;
    state.bots = scored;
    state.maxDurationMs = maxDur;
    state.loopStartRealMs = orig.perfNow();
  }

  function clear() {
    state.bots = [];
    state.generation = 0;
  }

  function handleCommand(cmd) {
    if (!cmd) return;
    if (cmd.action === 'setEnabled') state.enabled = Boolean(cmd.value);
    else if (cmd.action === 'setShowTrails') state.showTrails = Boolean(cmd.value);
    else if (cmd.action === 'setShowLabels') state.showLabels = Boolean(cmd.value);
    else if (cmd.action === 'setHeatmap') state.heatmap = cmd.value || null;
    else if (cmd.action === 'restartLoop') state.loopStartRealMs = orig.perfNow();
    else if (cmd.action === 'clear') clear();
  }

  orig.rAF(renderFrame);

  ns.swarm3dInitialized = true;
  ns.swarm3d = {
    state,
    getPlaybackTimeMs: computePlaybackTimeMs,
    setGenerationTrails,
    clear,
    handleCommand,
  };
})();
