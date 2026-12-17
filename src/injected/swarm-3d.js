(function () {
  'use strict';

  const ns = window.__TASAntigravity;
  if (!ns) return;

  const { orig, cameraState, simCapture } = ns;

  // =========================================================================
  // TAS ANTIGRAVITY — 3D TELEMETRY OVERLAYS OVER ECHTE POLYTRACK 3D MAP (v3.0)
  // - 3D Glowing Antigravity Racing Line Ribbon (snelheid/gas/drift kleurcode)
  // - 3D Projected Brake-Point & Apex Chevrons (>>>) direct boven de bochten
  // - 3D Multi-Car Neon Swarm + Leader Plasma Crown + Crash Shockwave Rings
  // - 3D Time-Loss Heatmap + Live G-Force / Drift Vector telemetrie
  // =========================================================================
  const STRIDE = 10; // [tMs, x, y, z, qx, qy, qz, qw, speedKmh, cp]

  const CAR_VERTS = [
    [-0.92, 0.15, -2.05], [0.92, 0.15, -2.05], [0.98, 0.15, 2.0], [-0.98, 0.15, 2.0],
    [-0.78, 0.52, -1.95], [0.78, 0.52, -1.95], [0.88, 0.72, 1.85], [-0.88, 0.72, 1.85],
    [-0.52, 1.02, -0.35], [0.52, 1.02, -0.35], [0.56, 0.98, 0.95], [-0.56, 0.98, 0.95],
  ];
  const CAR_EDGES = [
    [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7], [8, 9], [9, 10], [10, 11], [11, 8],
    [4, 8], [5, 9], [6, 10], [7, 11],
  ];
  const CAR_FACES = [
    [4, 5, 6, 7], [8, 9, 10, 11], [0, 1, 5, 4], [2, 3, 7, 6], [0, 3, 7, 4], [1, 2, 6, 5],
  ];

  const state = {
    enabled: true,
    showTrails: true,
    showRibbon: true,
    showBrakePoints: true,
    showLabels: true,
    generation: 0,
    bots: [],
    heatmap: null,
    brakeMarkers: [], // [{ tMs, x, y, z, kind: 'brake'|'drift', speedKmh }]
    maxDurationMs: 6000,
    loopStartRealMs: orig.perfNow(),
    liveGForce: { latG: 0, lonG: 0, speedKmh: 0, drift: false },
  };

  let overlayCanvas = null;
  let overlayCtx = null;
  let wasCleared = true;
  let prevLiveVel = null;

  function ensureCanvas() {
    if (overlayCanvas && overlayCanvas.isConnected) return overlayCanvas;
    if (!document.body) return null;
    const c = document.createElement('canvas');
    c.id = 'ag-swarm-3d-canvas';
    c.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:999988;';
    document.body.appendChild(c);
    overlayCanvas = c;
    overlayCtx = c.getContext('2d');
    return c;
  }

  function findPolyTrackGameCanvas() {
    if (cameraState.canvas && cameraState.canvas.isConnected) return cameraState.canvas;
    const byId = document.getElementById('screen');
    if (byId && byId.tagName === 'CANVAS') return byId;
    const all = document.querySelectorAll('canvas');
    for (const c of all) {
      if (c.id === 'ag-swarm-3d-canvas' || c.id === 'bg-stage' || c.closest('#ag-tas-root')) continue;
      const r = c.getBoundingClientRect();
      if (r.width >= 300 && r.height >= 200) return c;
    }
    return null;
  }

  function syncCanvasSize() {
    const c = ensureCanvas();
    if (!c) return null;
    const gameCanvas = findPolyTrackGameCanvas();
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
    const tw = Math.round(cssW * dpr), th = Math.round(cssH * dpr);
    if (c.width !== tw || c.height !== th) { c.width = tw; c.height = th; }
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
    return { x: (cx * invW * 0.5 + 0.5) * width, y: (0.5 - cy * invW * 0.5) * height, depth: cw };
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
      return { x: trail[1], y: trail[2], z: trail[3], qx: trail[4], qy: trail[5], qz: trail[6], qw: trail[7], speedKmh: trail[8], cp: trail[9], ended: false };
    }
    const lastB = (pointCount - 1) * STRIDE;
    if (tMs >= trail[lastB]) {
      return {
        x: trail[lastB + 1], y: trail[lastB + 2], z: trail[lastB + 3],
        qx: trail[lastB + 4], qy: trail[lastB + 5], qz: trail[lastB + 6], qw: trail[lastB + 7],
        speedKmh: trail[lastB + 8], cp: trail[lastB + 9], ended: true, endedAgoMs: tMs - trail[lastB],
      };
    }
    let lo = 0, hi = pointCount - 1;
    while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (trail[mid * STRIDE] <= tMs) lo = mid; else hi = mid; }
    const b0 = lo * STRIDE, b1 = hi * STRIDE;
    const alpha = trail[b1] > trail[b0] ? Math.max(0, Math.min(1, (tMs - trail[b0]) / (trail[b1] - trail[b0]))) : 0;
    let qx1 = trail[b1 + 4], qy1 = trail[b1 + 5], qz1 = trail[b1 + 6], qw1 = trail[b1 + 7];
    const qx0 = trail[b0 + 4], qy0 = trail[b0 + 5], qz0 = trail[b0 + 6], qw0 = trail[b0 + 7];
    if (qx0 * qx1 + qy0 * qy1 + qz0 * qz1 + qw0 * qw1 < 0) { qx1 = -qx1; qy1 = -qy1; qz1 = -qz1; qw1 = -qw1; }
    let qx = qx0 + (qx1 - qx0) * alpha, qy = qy0 + (qy1 - qy0) * alpha, qz = qz0 + (qz1 - qz0) * alpha, qw = qw0 + (qw1 - qw0) * alpha;
    const ql = Math.hypot(qx, qy, qz, qw) || 1;
    return {
      x: trail[b0 + 1] + (trail[b1 + 1] - trail[b0 + 1]) * alpha,
      y: trail[b0 + 2] + (trail[b1 + 2] - trail[b0 + 2]) * alpha,
      z: trail[b0 + 3] + (trail[b1 + 3] - trail[b0 + 3]) * alpha,
      qx: qx / ql, qy: qy / ql, qz: qz / ql, qw: qw / ql,
      speedKmh: trail[b0 + 8] + (trail[b1 + 8] - trail[b0 + 8]) * alpha,
      cp: trail[b0 + 9], ended: false,
    };
  }

  function extractBrakeMarkersFromBestBot(bestBot) {
    const out = [];
    if (!bestBot || !bestBot.trail || bestBot.pointCount < 5) return out;
    const tr = bestBot.trail;
    let lastMarkerT = -9999;
    for (let i = 2; i < bestBot.pointCount - 1; i++) {
      const bPrev = (i - 2) * STRIDE;
      const bCur = i * STRIDE;
      const dt = Math.max(0.05, (tr[bCur] - tr[bPrev]) / 1000);
      const dv = tr[bCur + 8] - tr[bPrev + 8]; // km/h delta
      const decel = -dv / dt; // km/h per sec
      if (decel > 38 && tr[bCur + 8] > 60 && (tr[bCur] - lastMarkerT) > 1400) {
        out.push({
          tMs: tr[bCur],
          x: tr[bCur + 1], y: tr[bCur + 2], z: tr[bCur + 3],
          speedKmh: Math.round(tr[bCur + 8]),
          kind: decel > 75 ? 'brake' : 'drift',
        });
        lastMarkerT = tr[bCur];
      }
    }
    return out.slice(0, 8);
  }

  function updateLiveGForce() {
    const live = simCapture.liveCarState;
    if (!live || !live.position) return;
    const now = orig.perfNow();
    if (prevLiveVel && (now - prevLiveVel.t) > 12 && (now - prevLiveVel.t) < 400) {
      const dt = (now - prevLiveVel.t) / 1000;
      const vx = (live.position.x - prevLiveVel.x) / dt;
      const vz = (live.position.z - prevLiveVel.z) / dt;
      const ax = (vx - prevLiveVel.vx) / dt;
      const az = (vz - prevLiveVel.vz) / dt;
      const q = live.quaternion || { x: 0, y: 0, z: 0, w: 1 };
      const fx = 2 * (q.x * q.z + q.w * q.y);
      const fz = 1 - 2 * (q.x * q.x + q.y * q.y);
      const hLen = Math.hypot(fx, fz) || 1;
      const nfx = fx / hLen, nfz = fz / hLen;
      const nrx = -nfz, nrz = nfx;
      const lonG = Math.max(-3, Math.min(3, (ax * nfx + az * nfz) / 9.81));
      const latG = Math.max(-3, Math.min(3, (ax * nrx + az * nrz) / 9.81));
      state.liveGForce.lonG = state.liveGForce.lonG * 0.72 + lonG * 0.28;
      state.liveGForce.latG = state.liveGForce.latG * 0.72 + latG * 0.28;
      state.liveGForce.speedKmh = Math.round(live.speedKmh || 0);
      state.liveGForce.drift = Boolean(live.controls?.up && live.controls?.down);
      prevLiveVel = { t: now, x: live.position.x, z: live.position.z, vx, vz };
    } else {
      prevLiveVel = { t: now, x: live.position.x, z: live.position.z, vx: 0, vz: 0 };
    }
  }

  function speedRibbonColor(speedKmh, decel) {
    if (decel > 45) return 'rgba(244, 63, 94, 0.92)'; // Hard remmen (rood)
    if (decel > 18) return 'rgba(245, 158, 11, 0.90)'; // Brake-drift / vertragen (amber)
    if (speedKmh > 210) return 'rgba(0, 240, 255, 0.92)'; // Top speed (Antigravity Cyan!)
    if (speedKmh > 140) return 'rgba(52, 211, 153, 0.85)'; // Snel (Emerald)
    return 'rgba(168, 85, 247, 0.82)'; // Acceleratie (Plasma Violet)
  }

  function drawRacingLineRibbon(ctx, bestBot, view, proj, width, height) {
    if (!bestBot || !bestBot.trail || bestBot.pointCount < 3) return;
    const tr = bestBot.trail;
    const n = bestBot.pointCount;
    for (let i = 1; i < n; i++) {
      const b0 = (i - 1) * STRIDE, b1 = i * STRIDE;
      const p0 = projectPoint(tr[b0 + 1], tr[b0 + 2] + 0.22, tr[b0 + 3], view, proj, width, height);
      const p1 = projectPoint(tr[b1 + 1], tr[b1 + 2] + 0.22, tr[b1 + 3], view, proj, width, height);
      if (!p0 || !p1) continue;
      if ((p0.x < -150 || p0.x > width + 150) && (p1.x < -150 || p1.x > width + 150)) continue;
      const dt = Math.max(0.02, (tr[b1] - tr[b0]) / 1000);
      const decel = (tr[b0 + 8] - tr[b1 + 8]) / dt;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.strokeStyle = speedRibbonColor(tr[b1 + 8], decel);
      ctx.lineWidth = Math.max(2, Math.min(5.5, 45 / Math.max(8, p1.depth)));
      ctx.stroke();
    }
  }

  function drawBrakePointChevrons(ctx, markers, view, proj, width, height) {
    if (!markers || markers.length === 0) return;
    const pulse = 0.7 + 0.3 * Math.sin(orig.perfNow() * 0.006);
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      const p = projectPoint(m.x, m.y + 1.5, m.z, view, proj, width, height);
      if (!p || p.x < 12 || p.x > width - 12 || p.y < 18 || p.y > height - 12) continue;
      const col = m.kind === 'brake' ? `rgba(244,63,94,${pulse})` : `rgba(245,158,11,${pulse})`;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(p.x - 8, p.y - 6); ctx.lineTo(p.x, p.y + 2); ctx.lineTo(p.x + 8, p.y - 6);
      ctx.moveTo(p.x - 6, p.y - 12); ctx.lineTo(p.x, p.y - 5); ctx.lineTo(p.x + 6, p.y - 12);
      ctx.stroke();
      const tag = `${m.kind === 'brake' ? 'REM' : 'DRIFT'} ${(m.tMs / 1000).toFixed(1)}s`;
      ctx.font = 'bold 10px ui-monospace, monospace';
      ctx.fillStyle = 'rgba(7, 11, 20, 0.84)';
      const tw = ctx.measureText(tag).width;
      ctx.fillRect(p.x - tw / 2 - 4, p.y - 28, tw + 8, 13);
      ctx.fillStyle = m.kind === 'brake' ? '#fda4af' : '#fcd34d';
      ctx.textAlign = 'center';
      ctx.fillText(tag, p.x, p.y - 18);
    }
  }

  function drawCarMesh(ctx, pose, view, proj, width, height, fillStyle, strokeStyle, lineWidth) {
    const projected = new Array(CAR_VERTS.length);
    let vis = 0, sumDepth = 0;
    for (let i = 0; i < CAR_VERTS.length; i++) {
      const v = CAR_VERTS[i];
      const [wx, wy, wz] = rotateByQuat(v[0], v[1], v[2], pose.qx, pose.qy, pose.qz, pose.qw, pose.x, pose.y, pose.z);
      const p = projectPoint(wx, wy, wz, view, proj, width, height);
      projected[i] = p;
      if (p) { vis++; sumDepth += p.depth; }
    }
    if (vis < 4) return null;
    ctx.fillStyle = fillStyle;
    for (const face of CAR_FACES) {
      const p0 = projected[face[0]], p1 = projected[face[1]], p2 = projected[face[2]], p3 = projected[face[3]];
      if (!p0 || !p1 || !p2 || !p3) continue;
      ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.lineTo(p3.x, p3.y); ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    for (const e of CAR_EDGES) {
      const a = projected[e[0]], b = projected[e[1]];
      if (a && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    }
    ctx.stroke();
    return { center: projected[8] || projected[4] || projected[0], depth: sumDepth / vis };
  }

  function drawHeatmap3d(ctx, hm, view, proj, width, height) {
    if (!hm || !Array.isArray(hm.points) || hm.points.length < 2) return;
    const pts = hm.points;
    for (let i = 1; i < pts.length; i++) {
      const pa = projectPoint(pts[i - 1].x, pts[i - 1].y + 0.35, pts[i - 1].z, view, proj, width, height);
      const pb = projectPoint(pts[i].x, pts[i].y + 0.35, pts[i].z, view, proj, width, height);
      if (!pa || !pb) continue;
      const h = Math.max(0, Math.min(1, pts[i].heat || 0));
      ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y);
      ctx.strokeStyle = h > 0.5 ? `rgba(244,63,94,${0.4 + h * 0.5})` : `rgba(245,158,11,${0.3 + h * 0.5})`;
      ctx.lineWidth = 2.5 + h * 4;
      ctx.stroke();
    }
    for (let idx = 0; idx < (hm.hotspots || []).length; idx++) {
      const hs = hm.hotspots[idx];
      const p = projectPoint(hs.x, hs.y + 1.5, hs.z, view, proj, width, height);
      if (!p || p.x < 10 || p.x > width - 10 || p.y < 20 || p.y > height - 10) continue;
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.95)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, 7.5, 0, Math.PI * 2); ctx.stroke();
      const label = `🔥 #${idx + 1} @ ${(hs.tStart / 1000).toFixed(1)}s (+${(hs.lossMs / 1000).toFixed(2)}s)`;
      ctx.font = 'bold 10.5px ui-monospace, monospace';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(7, 11, 20, 0.86)'; ctx.fillRect(p.x - tw / 2 - 4, p.y - 23, tw + 8, 14);
      ctx.fillStyle = '#fda4af'; ctx.textAlign = 'center'; ctx.fillText(label, p.x, p.y - 12);
    }
  }

  function renderFrame() {
    orig.rAF(renderFrame);
    updateLiveGForce();

    const hasFreshCam = Boolean(cameraState.hasCamera && orig.perfNow() - cameraState.updatedAt <= 2500);
    const hasSwarmContent = Boolean(state.enabled && hasFreshCam && (state.bots.length > 0 || state.heatmap?.points?.length));

    if (!hasSwarmContent) {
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

    const view = cameraState.view, proj = cameraState.proj;
    const live = simCapture.liveCarState;
    const tMs = (live && live.hasStarted && live.frames > 15)
      ? live.frames
      : ((orig.perfNow() - state.loopStartRealMs) % Math.max(2500, state.maxDurationMs + 900));

    if (state.heatmap) drawHeatmap3d(ctx, state.heatmap, view, proj, width, height);
    const bestBot = state.bots.find((b) => b.isBest);
    if (state.showRibbon && bestBot) {
      drawRacingLineRibbon(ctx, bestBot, view, proj, width, height);
    }
    if (state.showBrakePoints && state.brakeMarkers.length > 0) {
      drawBrakePointChevrons(ctx, state.brakeMarkers, view, proj, width, height);
    }

    const drawList = [];
    for (let i = 0; i < state.bots.length; i++) {
      const b = state.bots[i];
      const pose = sampleTrailAt(b.trail, b.pointCount, tMs);
      if (!pose) continue;
      if (pose.ended) {
        const isCrash = b.summary?.reason === 'crashed' || b.summary?.reason === 'fell';
        if (isCrash && pose.endedAgoMs < 800) {
          const cp = projectPoint(pose.x, pose.y + 0.6, pose.z, view, proj, width, height);
          if (cp && cp.x > 0 && cp.x < width && cp.y > 0 && cp.y < height) {
            const fade = Math.max(0, 1 - pose.endedAgoMs / 800);
            ctx.strokeStyle = `rgba(244, 63, 94, ${fade * 0.9})`;
            ctx.lineWidth = 2.2;
            ctx.beginPath(); ctx.arc(cp.x, cp.y, 7 + (1 - fade) * 18, 0, Math.PI * 2); ctx.stroke();
          }
        }
        continue;
      }
      const center = projectPoint(pose.x, pose.y + 0.5, pose.z, view, proj, width, height);
      if (!center) continue;
      drawList.push({ b, pose, depth: center.depth });
    }
    drawList.sort((a, b) => b.depth - a.depth);

    for (const item of drawList) {
      const { b, pose } = item;
      const fill = b.isBest ? 'rgba(0, 240, 255, 0.34)' : (b.isElite ? 'rgba(168, 85, 247, 0.24)' : 'rgba(56, 189, 248, 0.12)');
      const stroke = b.isBest ? '#00f0ff' : (b.isElite ? '#c084fc' : 'rgba(148, 163, 184, 0.55)');
      const res = drawCarMesh(ctx, pose, view, proj, width, height, fill, stroke, b.isBest ? 2.1 : 1.1);
      if (res && res.center && state.showLabels && (b.isBest || b.rank <= 3)) {
        const lbl = b.isBest ? `⚡ BEST • ${Math.round(pose.speedKmh)} km/h` : `#${b.rank}`;
        ctx.font = 'bold 10px ui-monospace, monospace';
        const tw = ctx.measureText(lbl).width;
        ctx.fillStyle = 'rgba(7, 11, 20, 0.82)';
        ctx.fillRect(res.center.x - tw / 2 - 4, res.center.y - 22, tw + 8, 14);
        ctx.fillStyle = b.isBest ? '#00f0ff' : '#c084fc';
        ctx.textAlign = 'center';
        ctx.fillText(lbl, res.center.x, res.center.y - 12);
      }
    }
  }

  function handleCommand(cmd) {
    if (!cmd || !cmd.action) return;
    switch (cmd.action) {
      case 'setSwarm': {
        state.generation = cmd.generation || 0;
        state.maxDurationMs = Math.max(2500, cmd.maxDurationMs || 6000);
        state.bots = (cmd.bots || []).map((b) => ({
          ...b,
          trail: b.trail instanceof Float32Array ? b.trail : new Float32Array(b.trail || []),
          pointCount: b.pointCount || Math.floor((b.trail?.length || 0) / STRIDE),
        }));
        const best = state.bots.find((b) => b.isBest);
        state.brakeMarkers = extractBrakeMarkersFromBestBot(best);
        state.loopStartRealMs = orig.perfNow();
        break;
      }
      case 'setHeatmap': state.heatmap = cmd.value || null; break;
      case 'setEnabled': state.enabled = Boolean(cmd.value); break;
      case 'setShowRibbon': state.showRibbon = Boolean(cmd.value); break;
      case 'setShowBrakePoints': state.showBrakePoints = Boolean(cmd.value); break;
      case 'setShowTrails': state.showTrails = Boolean(cmd.value); break;
      case 'syncDaBaby':
        ns.dababyMod?.applyRemoteState?.(cmd.payload, cmd.extraAction, cmd.customObj);
        break;
      case 'clear':
        state.bots = [];
        state.brakeMarkers = [];
        state.heatmap = null;
        break;
    }
  }

  orig.rAF(renderFrame);

  function sampleBestPose() {
    const best = state.bots.find((b) => b.isBest);
    if (!best || !best.trail || best.pointCount === 0) return null;
    const live = simCapture.liveCarState;
    const tMs = (live && live.hasStarted && live.frames > 15)
      ? live.frames
      : ((orig.perfNow() - state.loopStartRealMs) % Math.max(2500, state.maxDurationMs + 900));
    return sampleTrailAt(best.trail, best.pointCount, tMs);
  }

  ns.swarm3dInitialized = true;
  ns.swarm3d = {
    version: 3,
    state,
    handleCommand,
    sampleBestPose,
    getLiveGForce: () => ({ ...state.liveGForce }),
  };
})();
