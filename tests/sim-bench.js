(function () {
  'use strict';

  // =========================================================================
  // DETERMINISTIC 1000Hz JS POLYTRACK TESTBENCH (5 banen x 3 vaste seeds)
  // Wordt gebruikt door het autonome zelf-test & generatie-benchmark harnas
  // om elke AI-generatie (Gen 0..Gen 4) eerlijk en reproduceerbaar te meten!
  // =========================================================================
  function createRng(seed) {
    let a = (seed >>> 0) || 1;
    let hasSpare = false;
    let spare = 0;
    function next() {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    function gaussian() {
      if (hasSpare) { hasSpare = false; return spare; }
      let u = next(); while (u <= 1e-12) u = next();
      const v = next();
      const m = Math.sqrt(-2 * Math.log(u));
      const ang = 2 * Math.PI * v;
      spare = m * Math.sin(ang);
      hasSpare = true;
      return m * Math.cos(ang);
    }
    return { next, gaussian };
  }

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function catmullRom(p0, p1, p2, p3, t) {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  }

  function buildTrack(def) {
    const pts = def.points;
    const samples = [];
    const cps = [];
    let arcS = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const segLen = Math.hypot(p2.x - p1.x, (p2.y || 0) - (p1.y || 0), p2.z - p1.z);
      const steps = Math.max(5, Math.ceil(segLen / 2.0));
      const kEnd = i === pts.length - 2 ? steps : steps - 1;
      for (let k = 0; k <= kEnd; k++) {
        const t = k / steps;
        const x = (p1.gap || p1.ramp) ? p1.x + (p2.x - p1.x) * t : catmullRom(p0.x, p1.x, p2.x, p3.x, t);
        const y = (p1.gap || p1.ramp) ? (p1.y || 0) + ((p2.y || 0) - (p1.y || 0)) * t : catmullRom(p0.y || 0, p1.y || 0, p2.y || 0, p3.y || 0, t);
        const z = (p1.gap || p1.ramp) ? p1.z + (p2.z - p1.z) * t : catmullRom(p0.z, p1.z, p2.z, p3.z, t);
        if (samples.length > 0) {
          const prev = samples[samples.length - 1];
          arcS += Math.hypot(x - prev.x, y - prev.y, z - prev.z);
        }
        samples.push({
          x, y, z, arcS,
          hw: (p1.hw || 8.0) + ((p2.hw || 8.0) - (p1.hw || 8.0)) * t,
          wl: p1.wl !== false,
          wr: p1.wr !== false,
          grip: p1.grip || 1.0,
          ramp: !!p1.ramp,
          gap: !!p1.gap && t > 0.1 && t < 0.9,
          tx: 0, ty: 0, tz: 1, rx: 1, rz: 0, curv: 0,
        });
        if (k === 0 && p1.cp) cps.push({ sampleIdx: samples.length - 1, isFinish: false });
      }
    }
    for (let i = 0; i < samples.length; i++) {
      const a = samples[Math.max(0, i - 1)];
      const b = samples[Math.min(samples.length - 1, i + 1)];
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      const hLen = Math.hypot(dx, dz) || 1;
      samples[i].tx = dx / len; samples[i].ty = dy / len; samples[i].tz = dz / len;
      samples[i].rx = dz / hLen; samples[i].rz = -dx / hLen;
    }
    for (let i = 0; i < samples.length; i++) {
      const a = samples[Math.max(0, i - 3)];
      const b = samples[Math.min(samples.length - 1, i + 3)];
      const dYaw = wrapAngle(Math.atan2(b.tx, b.tz) - Math.atan2(a.tx, a.tz));
      samples[i].curv = dYaw / Math.max(0.5, b.arcS - a.arcS);
    }
    const gates = cps.map((c, idx) => ({ ...samples[c.sampleIdx], index: idx, isFinish: false }));
    const fin = { ...samples[samples.length - 1], index: gates.length, isFinish: true };
    const grid = new Map();
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].gap) continue;
      const key = `${Math.floor(samples[i].x / 10)},${Math.floor(samples[i].z / 10)}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(i);
    }
    return {
      id: def.id,
      name: def.name,
      maxHorizonMs: def.maxHorizonMs || 22000,
      samples,
      checkpoints: gates,
      finishGate: fin,
      totalLength: samples[samples.length - 1].arcS,
      startYaw: Math.atan2(samples[0].tx, samples[0].tz),
      grid,
    };
  }

  const BENCH_TRACKS = [
    buildTrack({
      id: 'summer_sprint', name: 'Summer Sprint', maxHorizonMs: 18000,
      points: [
        { x: 0, z: 0, hw: 8.5 }, { x: 0, z: 65, hw: 8.5 }, { x: 24, z: 125, hw: 8.5 },
        { x: 76, z: 162, hw: 8.5, cp: true }, { x: 135, z: 180, hw: 8.0 },
        { x: 185, z: 222, hw: 8.0 }, { x: 196, z: 286, hw: 8.0, cp: true },
        { x: 164, z: 345, hw: 7.8 }, { x: 145, z: 410, hw: 8.0 }, { x: 160, z: 485, hw: 8.5 },
      ],
    }),
    buildTrack({
      id: 'apex_chicanes', name: 'Apex Chicanes', maxHorizonMs: 22000,
      points: [
        { x: 0, z: 0, hw: 7.5 }, { x: 0, z: 58, hw: 7.2 }, { x: -30, z: 108, hw: 6.8 },
        { x: -6, z: 162, hw: 6.8, cp: true }, { x: 40, z: 204, hw: 6.8 },
        { x: 16, z: 258, hw: 6.8 }, { x: -30, z: 298, hw: 6.8, cp: true },
        { x: -46, z: 356, hw: 7.0 }, { x: 0, z: 406, hw: 7.2 }, { x: 26, z: 470, hw: 7.5 },
      ],
    }),
    buildTrack({
      id: 'hairpin_drift', name: 'Hairpin Drift', maxHorizonMs: 24000,
      points: [
        { x: 0, z: 0, hw: 8.5 }, { x: 0, z: 85, hw: 8.5 }, { x: 0, z: 150, hw: 8.8 },
        { x: 22, z: 188, hw: 9.2 }, { x: 54, z: 180, hw: 9.2, grip: 0.92, cp: true },
        { x: 64, z: 120, hw: 8.4 }, { x: 66, z: 55, hw: 8.5 },
        { x: 92, z: 22, hw: 9.2 }, { x: 126, z: 32, hw: 9.2, grip: 0.92, cp: true },
        { x: 138, z: 105, hw: 8.5 }, { x: 155, z: 195, hw: 8.5 },
      ],
    }),
    buildTrack({
      id: 'skyline_ramp', name: 'Skyline Ramp', maxHorizonMs: 22000,
      points: [
        { x: 0, z: 0, y: 0, hw: 8.5 }, { x: 0, z: 75, y: 0, hw: 8.5 },
        { x: 18, z: 135, y: 0, hw: 8.2, cp: true },
        { x: 30, z: 182, y: 0, hw: 8.2, ramp: true },
        { x: 40, z: 218, y: 7.0, hw: 8.2, wl: false, wr: false, gap: true },
        { x: 48, z: 256, y: 4.8, hw: 8.8, wl: false, wr: false, cp: true },
        { x: 68, z: 322, y: 4.8, hw: 8.0, wl: false, wr: false },
        { x: 118, z: 368, y: 4.8, hw: 8.0, wl: false, wr: false },
        { x: 174, z: 392, y: 2.0, hw: 8.4, cp: true },
        { x: 224, z: 458, y: 0, hw: 8.5 },
      ],
    }),
    buildTrack({
      id: 'mount_endurance', name: 'Mount Endurance', maxHorizonMs: 32000,
      points: [
        { x: 0, z: 0, y: 0, hw: 8.5 }, { x: 0, z: 75, y: 0, hw: 8.5 },
        { x: 32, z: 140, y: 1.5, hw: 8.2 }, { x: 92, z: 182, y: 3.5, hw: 8.0, cp: true },
        { x: 150, z: 170, y: 5.0, hw: 7.6 }, { x: 196, z: 218, y: 6.5, hw: 7.6 },
        { x: 214, z: 280, y: 8.0, hw: 8.0, cp: true },
        { x: 214, z: 340, y: 8.0, hw: 8.2, wl: false, wr: false },
        { x: 178, z: 402, y: 7.0, hw: 8.2, wl: false, wr: false },
        { x: 116, z: 422, y: 5.5, hw: 8.2, cp: true },
        { x: 60, z: 432, y: 4.0, hw: 8.8 }, { x: 32, z: 468, y: 2.5, hw: 9.2 },
        { x: 66, z: 504, y: 1.5, hw: 9.0, grip: 0.92, cp: true },
        { x: 138, z: 520, y: 0.5, hw: 8.2 }, { x: 196, z: 585, y: 0, hw: 8.5 },
      ],
    }),
  ];

  function project(track, px, py, pz, hint) {
    let bestIdx = -1, bestScore = 1e12;
    const samples = track.samples;
    if (hint >= 0 && hint < samples.length) {
      const lo = Math.max(0, hint - 12), hi = Math.min(samples.length - 1, hint + 22);
      for (let i = lo; i <= hi; i++) {
        const dx = px - samples[i].x, dz = pz - samples[i].z, dy = py - samples[i].y;
        const sc = dx * dx + dz * dz + Math.min(120, Math.abs(dy) * 2.5);
        if (sc < bestScore) { bestScore = sc; bestIdx = i; }
      }
    }
    if (bestIdx < 0 || bestScore > 225) {
      const cgx = Math.floor(px / 10), cgz = Math.floor(pz / 10);
      for (let r = 0; r <= 3; r++) {
        for (let gx = cgx - r; gx <= cgx + r; gx++) {
          for (let gz = cgz - r; gz <= cgz + r; gz++) {
            const arr = track.grid.get(`${gx},${gz}`);
            if (!arr) continue;
            for (let k = 0; k < arr.length; k++) {
              const i = arr[k];
              const dx = px - samples[i].x, dz = pz - samples[i].z, dy = py - samples[i].y;
              const sc = dx * dx + dz * dz + Math.min(120, Math.abs(dy) * 2.5);
              if (sc < bestScore) { bestScore = sc; bestIdx = i; }
            }
          }
        }
        if (bestIdx >= 0 && bestScore < 100) break;
      }
    }
    if (bestIdx < 0) return { valid: false, horizDist: 99, hw: 8 };
    const s = samples[bestIdx];
    const rx = px - s.x, rz = pz - s.z;
    const lat = rx * s.rx + rz * s.rz;
    const along = rx * s.tx + rz * s.tz;
    return {
      valid: true, sampleIdx: bestIdx, arcS: Math.max(0, Math.min(track.totalLength, s.arcS + along)),
      lat, horizDist: Math.hypot(rx, rz), roadY: s.y + s.ty * along,
      tx: s.tx, ty: s.ty, tz: s.tz, rx: s.rx, rz: s.rz,
      hw: s.hw, wl: s.wl, wr: s.wr, grip: s.grip, ramp: s.ramp, gap: s.gap, curv: s.curv,
    };
  }

  function hasRoadAt(track, wx, wy, wz) {
    const cgx = Math.floor(wx / 10), cgz = Math.floor(wz / 10);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const arr = track.grid.get(`${cgx + dx},${cgz + dz}`);
        if (!arr) continue;
        for (let k = 0; k < arr.length; k++) {
          const s = track.samples[arr[k]];
          const rx = wx - s.x, rz = wz - s.z;
          if (Math.abs(rx * s.rx + rz * s.rz) <= s.hw && Math.abs(rx * s.tx + rz * s.tz) <= 4.0 && Math.abs(s.y - wy) <= 22) {
            return true;
          }
        }
      }
    }
    return false;
  }

  const LIDAR_A = [-1.0472, -0.4887, 0, 0.4887, 1.0472];
  const LIDAR_S = [6, 12, 18, 26, 36, 48, 60];
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function computeSensors18(track, st, pr) {
    const fx = Math.sin(st.yaw), fz = Math.cos(st.yaw);
    const rx = Math.cos(st.yaw), rz = -Math.sin(st.yaw);
    const vFwd = st.vx * fx + st.vz * fz;
    const vLat = st.vx * rx + st.vz * rz;
    const hErr = pr.valid ? wrapAngle(st.yaw - Math.atan2(pr.tx, pr.tz)) : 0;

    const lidar = [0, 0, 0, 0, 0];
    for (let r = 0; r < 5; r++) {
      const ca = Math.cos(LIDAR_A[r]), sa = Math.sin(LIDAR_A[r]);
      const dx = fx * ca + rx * sa, dz = fz * ca + rz * sa;
      let reach = 0, miss = 0;
      for (let s = 0; s < LIDAR_S.length; s++) {
        const d = LIDAR_S[s];
        if (hasRoadAt(track, st.x + dx * d, st.y, st.z + dz * d)) { reach = d; miss = 0; }
        else { miss++; if (miss >= 2) break; }
      }
      lidar[r] = reach / 60;
    }

    const g1 = st.nextCp < track.checkpoints.length ? track.checkpoints[st.nextCp] : track.finishGate;
    const g2 = st.nextCp + 1 < track.checkpoints.length ? track.checkpoints[st.nextCp + 1] : track.finishGate;
    const dx1 = g1.x - st.x, dz1 = g1.z - st.z, d1 = Math.hypot(dx1, dz1) || 1;
    const dx2 = g2.x - st.x, dz2 = g2.z - st.z, d2 = Math.hypot(dx2, dz2) || 1;

    return [
      clamp(vFwd / 75, -1, 1.2),
      clamp(vLat / 28, -1.5, 1.5),
      clamp(st.vy / 20, -1.5, 1.5),
      clamp(st.yawRate / 3, -1.5, 1.5),
      clamp(hErr / Math.PI, -1, 1),
      clamp(st.steerAngle, -1, 1),
      st.drifting ? 1 : 0,
      st.airborne ? 0 : 1,
      lidar[0], lidar[1], lidar[2], lidar[3], lidar[4],
      clamp((dx1 * rx + dz1 * rz) / d1, -1, 1),
      clamp((dx1 * fx + dz1 * fz) / d1, -1, 1),
      Math.min(1, d1 / 120),
      clamp((dx2 * rx + dz2 * rz) / d2, -1, 1),
      pr.valid ? clamp(pr.lat / pr.hw, -1.5, 1.5) : 0,
    ];
  }

  function forwardNn18(weights, inputs) {
    const h1 = new Float64Array(24);
    const h2 = new Float64Array(16);
    const out = new Float64Array(3);
    for (let j = 0; j < 24; j++) {
      let s = weights[432 + j];
      const row = j * 18;
      for (let i = 0; i < 18; i++) s += weights[row + i] * inputs[i];
      h1[j] = Math.tanh(s);
    }
    for (let j = 0; j < 16; j++) {
      let s = weights[840 + j];
      const row = 456 + j * 24;
      for (let i = 0; i < 24; i++) s += weights[row + i] * h1[i];
      h2[j] = Math.tanh(s);
    }
    for (let j = 0; j < 3; j++) {
      let s = weights[904 + j];
      const row = 856 + j * 16;
      for (let i = 0; i < 16; i++) s += weights[row + i] * h2[i];
      out[j] = Math.tanh(s);
    }
    return out;
  }

  function nnOutToBits(out) {
    let b = 0;
    if (out[2] > 0.25) b |= 5;
    else if (out[0] > -0.15) b |= 1;
    else if (out[0] < -0.35) b |= 4;
    if (out[1] > 0.18) b |= 2;
    else if (out[1] < -0.18) b |= 8;
    return b;
  }

  function simulateTrack(track, mode, payload) {
    // mode: 'nn' (payload = Float32Array/Array weights) | 'transitions' (payload = [{frame,bits}])
    // Gebruik dt=0.004s (250Hz) of dt=0.002s (500Hz) voor razendsnelle V8-benchmarks met identieke 1000Hz timestamps!
    const stepMs = 4;
    const dt = stepMs / 1000;
    const maxMs = track.maxHorizonMs;
    const st = {
      x: track.samples[0].x, y: track.samples[0].y, z: track.samples[0].z,
      vx: 0, vy: 0, vz: 0, yaw: track.startYaw, yawRate: 0, steerAngle: 0,
      airborne: false, drifting: false, hint: 0, nextCp: 0, maxArcS: 0,
      wallHits: 0, hardWalls: 0, driftMs: 0, steerSwitchCount: 0, prevSteerDir: 0,
      lowSpdMs: 0, finished: false, finishMs: null, oob: false, crashed: false,
      firstCrashMs: null, cpTimes: new Array(track.checkpoints.length).fill(null),
      spdSum: 0, spdN: 0,
    };
    const transitions = [];
    let trIdx = 0, activeBits = 0, prevBits = -1;
    let pr = project(track, st.x, st.y, st.z, 0);

    for (let f = 0; f < maxMs; f += stepMs) {
      if (mode === 'nn') {
        if (f % 20 === 0) {
          const sens = computeSensors18(track, st, pr);
          activeBits = nnOutToBits(forwardNn18(payload, sens));
          if (activeBits !== prevBits) { transitions.push({ frame: f, bits: activeBits }); prevBits = activeBits; }
        }
      } else {
        while (trIdx < payload.length && payload[trIdx].frame <= f) { activeBits = payload[trIdx].bits; trIdx++; }
      }

      const gas = !!(activeBits & 1), right = !!(activeBits & 2), brake = !!(activeBits & 4), left = !!(activeBits & 8);
      const steerTarget = (right && !left) ? 1 : (left && !right ? -1 : 0);
      if (steerTarget !== 0 && steerTarget !== st.prevSteerDir) { st.steerSwitchCount++; st.prevSteerDir = steerTarget; }
      const rate = steerTarget === 0 ? 14 : 11.5;
      const dSteer = clamp(steerTarget - st.steerAngle, -rate * dt, rate * dt);
      st.steerAngle += dSteer;

      pr = project(track, st.x, st.y, st.z, st.hint);
      if (pr.valid) st.hint = pr.sampleIdx;

      const over = pr.valid && !pr.gap && Math.abs(pr.lat) <= pr.hw + 0.65;
      if (!st.airborne) {
        if (!over || (st.y > pr.roadY + 0.45 && st.vy > 0.5)) st.airborne = true;
        else {
          st.y = pr.roadY;
          st.vy = (st.vx * pr.tx + st.vz * pr.tz) * pr.ty;
          if (pr.ramp && pr.ty > 0.02) st.vy = Math.max(st.vy, Math.hypot(st.vx, st.vz) * pr.ty * 1.15);
        }
      } else {
        st.vy -= 18 * dt;
        st.y += st.vy * dt;
        if (over && st.y <= pr.roadY && st.vy <= 0) { st.y = pr.roadY; st.vy = 0; st.airborne = false; }
      }

      const fx = Math.sin(st.yaw), fz = Math.cos(st.yaw), rx = Math.cos(st.yaw), rz = -Math.sin(st.yaw);
      let vFwd = st.vx * fx + st.vz * fz;
      const vLat = st.vx * rx + st.vz * rz;
      const spd = Math.hypot(st.vx, st.vz);

      if (!st.airborne) {
        const grip = pr.valid ? pr.grip : 1;
        const bd = gas && brake && Math.abs(st.steerAngle) > 0.12 && vFwd > 18;
        st.drifting = bd || (Math.abs(vLat) > 6.5 && spd > 22);
        if (st.drifting) st.driftMs += stepMs;

        let aFwd = 0;
        if (bd) aFwd = -5.5;
        else if (gas && !brake) aFwd = 26 * (1 - 0.72 * clamp(vFwd / 74, 0, 1)) * (0.9 + 0.1 * grip);
        else if (brake && !gas) aFwd = vFwd > 1 ? -34 * grip : -11;
        else aFwd = -2.2 * Math.sign(vFwd);

        aFwd -= 0.00145 * vFwd * Math.abs(vFwd);
        const sa = Math.abs(st.steerAngle), hsf = Math.max(0, (spd - 24) / 50);
        if (vFwd > 2) aFwd -= bd ? (2.4 * sa * hsf) : (5.2 * sa * sa * hsf);
        vFwd = clamp(vFwd + aFwd * dt, -16, 74);

        const turnRate = 2.65 * (1 / (1 + 0.0115 * Math.abs(vFwd))) * Math.min(1, Math.abs(vFwd) / 16) * (vFwd >= -0.2 ? 1 : -1) * (bd ? 1.62 : 1);
        st.yawRate += (st.steerAngle * turnRate - st.yawRate) * Math.min(1, (bd ? 12 : 18) * dt);
        st.yaw = wrapAngle(st.yaw + st.yawRate * dt);

        const nfx = Math.sin(st.yaw), nfz = Math.cos(st.yaw), nrx = Math.cos(st.yaw), nrz = -Math.sin(st.yaw);
        const nVF = vFwd * (fx * nfx + fz * nfz) + vLat * (rx * nfx + rz * nfz);
        const nVL = (vFwd * (fx * nrx + fz * nrz) + vLat * (rx * nrx + rz * nrz)) * Math.exp(-(bd ? 4.4 : 11.2) * grip * dt);
        st.vx = nVF * nfx + nVL * nrx;
        st.vz = nVF * nfz + nVL * nrz;
      } else {
        st.drifting = false;
        st.vx *= (1 - 0.08 * dt); st.vz *= (1 - 0.08 * dt);
        st.yawRate *= (1 - 2 * dt); st.yaw = wrapAngle(st.yaw + st.yawRate * dt);
      }

      st.x += st.vx * dt; st.z += st.vz * dt;
      pr = project(track, st.x, st.y, st.z, st.hint);
      if (pr.valid) st.hint = pr.sampleIdx;

      if (pr.valid && !pr.gap && Math.abs(st.y - pr.roadY) <= 3.0) {
        const lim = pr.hw - 1.05;
        if (pr.lat > lim && pr.wr) {
          const pen = pr.lat - lim; st.x -= pr.rx * pen; st.z -= pr.rz * pen;
          const vOut = st.vx * pr.rx + st.vz * pr.rz;
          if (vOut > 0) {
            st.wallHits++;
            const vTan = (st.vx * pr.tx + st.vz * pr.tz) * Math.max(0.45, 1 - 0.022 * vOut);
            st.vx = vTan * pr.tx - 0.22 * vOut * pr.rx; st.vz = vTan * pr.tz - 0.22 * vOut * pr.rz;
            if (vOut > 9.5) { st.hardWalls++; if (!st.firstCrashMs) st.firstCrashMs = f; st.vx *= 0.65; st.vz *= 0.65; }
          }
        } else if (pr.lat < -lim && pr.wl) {
          const pen = -lim - pr.lat; st.x += pr.rx * pen; st.z += pr.rz * pen;
          const vOut = -(st.vx * pr.rx + st.vz * pr.rz);
          if (vOut > 0) {
            st.wallHits++;
            const vTan = (st.vx * pr.tx + st.vz * pr.tz) * Math.max(0.45, 1 - 0.022 * vOut);
            st.vx = vTan * pr.tx + 0.22 * vOut * pr.rx; st.vz = vTan * pr.tz + 0.22 * vOut * pr.rz;
            if (vOut > 9.5) { st.hardWalls++; if (!st.firstCrashMs) st.firstCrashMs = f; st.vx *= 0.65; st.vz *= 0.65; }
          }
        }
      }

      if (st.y < -6.5 || !pr.valid || pr.horizDist > pr.hw + 16) {
        st.oob = true; if (!st.firstCrashMs) st.firstCrashMs = f; break;
      }

      const cpBound = st.nextCp < track.checkpoints.length ? track.checkpoints[st.nextCp].arcS + 8 : track.totalLength + 5;
      if (Math.min(pr.arcS, cpBound) > st.maxArcS) st.maxArcS = Math.min(pr.arcS, cpBound);

      const gate = st.nextCp < track.checkpoints.length ? track.checkpoints[st.nextCp] : track.finishGate;
      const gdx = st.x - gate.x, gdz = st.z - gate.z;
      const gLat = Math.abs(gdx * gate.rx + gdz * gate.rz), gLon = gdx * gate.tx + gdz * gate.tz;
      if (Math.abs(st.y - gate.y) <= 12 && gLat <= gate.hw + 2.5 && gLon >= -3 && gLon <= 15) {
        if (st.nextCp < track.checkpoints.length) {
          st.cpTimes[st.nextCp] = f;
          st.nextCp++;
        } else {
          st.finished = true; st.finishMs = f; st.maxArcS = track.totalLength; break;
        }
      }

      const kmh = Math.hypot(st.vx, st.vz) * 3.6;
      st.spdSum += kmh; st.spdN++;
      if (kmh < 12) st.lowSpdMs += stepMs; else st.lowSpdMs = 0;
      if (f > 2000 && st.lowSpdMs > 1800) { st.crashed = true; if (!st.firstCrashMs) st.firstCrashMs = Math.max(0, f - 1400); break; }
    }

    const avgSpeed = st.spdN > 0 ? st.spdSum / st.spdN : 0;
    const progress = st.maxArcS / Math.max(1, track.totalLength);
    let fitness;
    if (st.finished) {
      fitness = 1000000 + Math.max(0, 120000 - st.finishMs) * 100;
    } else {
      fitness = st.nextCp * 18000 + progress * 55000 + avgSpeed * 18
        - (st.oob ? 5500 : 0) - Math.min(6000, st.hardWalls * 900)
        + (!st.oob && !st.crashed ? 2500 : 0);
      fitness = Math.max(1, fitness);
    }

    const durMs = st.finished ? st.finishMs : maxMs;
    return {
      finished: st.finished,
      finishMs: st.finishMs,
      survivedMs: durMs,
      maxCp: st.nextCp,
      totalCps: track.checkpoints.length,
      progressPct: Math.round(progress * 1000) / 10,
      fitness,
      wallHits: st.wallHits,
      hardWalls: st.hardWalls,
      oob: st.oob,
      crashed: st.crashed || st.hardWalls > 0,
      firstCrashMs: st.firstCrashMs,
      avgSpeedKmh: Math.round(avgSpeed * 10) / 10,
      driftRatio: Math.min(1, st.driftMs / Math.max(1, durMs)),
      steerDensity: Math.min(1, st.steerSwitchCount / Math.max(1, (durMs / 1000) * 6)),
      cpTimes: st.cpTimes,
      rawTransitions: mode === 'nn' ? transitions : payload,
    };
  }

  window.__AGBench = {
    BENCH_TRACKS,
    SEEDS: [42, 1337, 2026],
    createRng,
    simulateTrack,
    forwardNn18,
  };
})();
