(function () {
  'use strict';

  const ns = window.__TASAntigravity;
  if (!ns || ns.physicsPoolInitialized) return;

  const { orig, simCapture, isTopFrame } = ns;

  // =========================================================================
  // 1. POLYTRACK CAR RECORDING ENCODER (100% compatibel met Qa.deserialize)
  // =========================================================================
  function writeUint24LE(arr, offset, val) {
    arr[offset] = val & 255;
    arr[offset + 1] = (val >>> 8) & 255;
    arr[offset + 2] = (val >>> 16) & 255;
  }

  function encodeChannel(frames, out, offset) {
    writeUint24LE(out, offset, frames.length);
    offset += 3;
    let prev = 0;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const delta = i === 0 ? f : f - prev;
      prev = f;
      writeUint24LE(out, offset, Math.max(0, delta));
      offset += 3;
    }
    return offset;
  }

  async function deflateZlib(u8) {
    const cs = new CompressionStream('deflate');
    const writer = cs.writable.getWriter();
    writer.write(u8);
    writer.close();
    const reader = cs.readable.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    const merged = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) {
      merged.set(c, pos);
      pos += c.byteLength;
    }
    return merged;
  }

  function uint8ToBase64Url(u8) {
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < u8.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  }

  async function packChannelsToRecording(up, right, down, left, reset) {
    const totalLen =
      15 + (up.length + right.length + down.length + left.length + reset.length) * 3;
    const raw = new Uint8Array(totalLen);
    let off = 0;
    off = encodeChannel(up, raw, off);
    off = encodeChannel(right, raw, off);
    off = encodeChannel(down, raw, off);
    off = encodeChannel(left, raw, off);
    encodeChannel(reset, raw, off);

    const compressed = await deflateZlib(raw);
    return uint8ToBase64Url(compressed);
  }

  async function encodeTransitionsToRecording(transitionsMs) {
    const up = [];
    const right = [];
    const down = [];
    const left = [];
    const reset = [];

    let pUp = false, pRight = false, pDown = false, pLeft = false;
    const sorted = [...transitionsMs].sort((a, b) => a.frame - b.frame);

    for (let i = 0; i < sorted.length; i++) {
      const f = Math.max(0, Math.round(sorted[i].frame));
      const bits = sorted[i].bits | 0;
      const cUp = !!(bits & 1);
      const cRight = !!(bits & 2);
      const cDown = !!(bits & 4);
      const cLeft = !!(bits & 8);

      if (cUp !== pUp) { up.push(f); pUp = cUp; }
      if (cRight !== pRight) { right.push(f); pRight = cRight; }
      if (cDown !== pDown) { down.push(f); pDown = cDown; }
      if (cLeft !== pLeft) { left.push(f); pLeft = cLeft; }
    }

    return packChannelsToRecording(up, right, down, left, reset);
  }

  async function encodeGenomeToRecording(genes, stepMs) {
    const up = [];
    const right = [];
    const down = [];
    const left = [];
    const reset = [];

    let pUp = false;
    let pRight = false;
    let pDown = false;
    let pLeft = false;

    for (let i = 0; i < genes.length; i++) {
      const frame = Math.round(i * stepMs);
      const g = genes[i];
      // throttle === 2 betekent W + S tegelijk (brake-drift / neoslide zoals "wsd")
      const cUp = g.throttle === 1 || g.throttle === 2;
      const cDown = g.throttle === -1 || g.throttle === 2;
      const cLeft = g.steer === -1;
      const cRight = g.steer === 1;

      if (cUp !== pUp) {
        up.push(frame);
        pUp = cUp;
      }
      if (cRight !== pRight) {
        right.push(frame);
        pRight = cRight;
      }
      if (cDown !== pDown) {
        down.push(frame);
        pDown = cDown;
      }
      if (cLeft !== pLeft) {
        left.push(frame);
        pLeft = cLeft;
      }
    }

    const endFrame = Math.round(genes.length * stepMs);
    if (pUp) up.push(endFrame);
    if (pRight) right.push(endFrame);
    if (pDown) down.push(endFrame);
    if (pLeft) left.push(endFrame);

    return packChannelsToRecording(up, right, down, left, reset);
  }

  // =========================================================================
  // 2. GEDEELDE 3D BAAN-GEOMETRIE, OOB-DETECTIE & 18-SENSOR NEURAAL NETWERK CODE
  //    (Injecteert in zowel 1000Hz Replay-workers als Closed-Loop NN-workers!)
  // =========================================================================
  function buildTrackGeomHelperCode() {
    return `
        const trackGeom = {
          ready: false,
          sig: '',
          minY: 0,
          minX: -100,
          maxX: 100,
          minZ: -100,
          maxZ: 100,
          blockGrid: new Map(), // "gx,gz" -> [{ x, y, z, partId }]
          targets: [],          // [{ x, y, z, isFinish }] in exacte checkpoint-volgorde + finish
          startPos: { x: 0, y: 0, z: 0 },
          forwardSign: 1,       // Auto-gekalibreerd (+1 of -1) op lokale Z-as van auto-quaternion
          forwardCalibrated: false,
        };

        const CP_PART_IDS = new Set([52, 65, 75, 77]);
        const FINISH_PART_IDS = new Set([6, 74, 76, 78]);
        const SIGN_PART_IDS = new Set([58, 59, 61, 62, 63, 64]);

        function extractTrackGeometry(memBuffer, trackPtr, partCount, sx, sy, sz, qx, qy, qz, qw) {
          if (!memBuffer || !trackPtr || partCount <= 0) return;
          const sig = partCount + ':' + Math.round(sx * 10) + ':' + Math.round(sy * 10) + ':' + Math.round(sz * 10);
          if (trackGeom.ready && trackGeom.sig === sig) return;

          const dv = new DataView(memBuffer, trackPtr, partCount * 19);
          const grid = new Map();
          const cpBuckets = new Map();
          let finSumX = 0, finSumY = 0, finSumZ = 0, finCnt = 0;
          let minY = 99999;
          let minX = 99999, maxX = -99999, minZ = 99999, maxZ = -99999;

          for (let k = 0; k < partCount; k++) {
            const off = k * 19;
            const partId = dv.getUint8(off);
            const gx = dv.getInt32(off + 1, true);
            const gy = dv.getInt32(off + 5, true);
            const gz = dv.getInt32(off + 9, true);
            const cpOrder = dv.getInt32(off + 15, true);

            const wx = gx * 5;
            const wy = gy * 5;
            const wz = gz * 5;

            if (!SIGN_PART_IDS.has(partId)) {
              const key = gx + ',' + gz;
              let arr = grid.get(key);
              if (!arr) {
                arr = [];
                grid.set(key, arr);
              }
              arr.push({ x: wx, y: wy, z: wz, partId });
              if (wy < minY) minY = wy;
              if (wx < minX) minX = wx;
              if (wx > maxX) maxX = wx;
              if (wz < minZ) minZ = wz;
              if (wz > maxZ) maxZ = wz;
            }

            if (cpOrder >= 0 || CP_PART_IDS.has(partId)) {
              const ord = cpOrder >= 0 ? cpOrder : 9999;
              let b = cpBuckets.get(ord);
              if (!b) {
                b = { sx: 0, sy: 0, sz: 0, n: 0, ord };
                cpBuckets.set(ord, b);
              }
              b.sx += wx;
              b.sy += wy;
              b.sz += wz;
              b.n++;
            }

            if (FINISH_PART_IDS.has(partId)) {
              finSumX += wx;
              finSumY += wy;
              finSumZ += wz;
              finCnt++;
            }
          }

          const sortedCps = Array.from(cpBuckets.values())
            .sort((a, b) => a.ord - b.ord)
            .map((b) => ({ x: b.sx / b.n, y: b.sy / b.n, z: b.sz / b.n, isFinish: false }));
          if (finCnt > 0) {
            sortedCps.push({ x: finSumX / finCnt, y: finSumY / finCnt, z: finSumZ / finCnt, isFinish: true });
          }

          trackGeom.blockGrid = grid;
          trackGeom.targets = sortedCps;
          trackGeom.minY = minY < 90000 ? minY : 0;
          trackGeom.minX = minX < 90000 ? minX : sx - 100;
          trackGeom.maxX = maxX > -90000 ? maxX : sx + 100;
          trackGeom.minZ = minZ < 90000 ? minZ : sz - 100;
          trackGeom.maxZ = maxZ > -90000 ? maxZ : sz + 100;
          trackGeom.startPos = { x: sx, y: sy, z: sz };
          trackGeom.sig = sig;
          trackGeom.ready = grid.size > 0;
          trackGeom.forwardCalibrated = false;

          // Voorlopige kalibratie van lokale voorwaartse as via start-quaternion richting eerste wegblok/target
          if (qx !== undefined && sortedCps.length > 0) {
            const zfx = 2 * (qx * qz + qw * qy);
            const zfz = 1 - 2 * (qx * qx + qy * qy);
            const dx = sortedCps[0].x - sx;
            const dz = sortedCps[0].z - sz;
            const dot = dx * zfx + dz * zfz;
            if (Math.abs(dot) > 1) {
              trackGeom.forwardSign = dot >= 0 ? 1 : -1;
            }
          }
        }

        function hookPolyTrackPhysics() {
          if (typeof self.PolyTrackPhysics === 'function' && !self.PolyTrackPhysics.__ptWrapped) {
            const __origPTP = self.PolyTrackPhysics;
            self.PolyTrackPhysics = function () {
              const p = __origPTP.apply(this, arguments);
              return Promise.resolve(p).then((mod) => {
                if (mod && typeof mod.ccall === 'function' && !mod.__ptCcallWrapped) {
                  mod.__ptCcallWrapped = true;
                  const __origCcall = mod.ccall.bind(mod);
                  mod.ccall = function (ident, retType, argTypes, args) {
                    if (ident === 'createCarModel' && Array.isArray(args) && args.length >= 15 && mod.HEAPU8) {
                      try {
                        extractTrackGeometry(
                          mod.HEAPU8.buffer,
                          args[6], args[7],
                          args[8], args[9], args[10],
                          args[11], args[12], args[13], args[14]
                        );
                      } catch (_) {}
                    }
                    return __origCcall(ident, retType, argTypes, args);
                  };
                }
                return mod;
              });
            };
            self.PolyTrackPhysics.__ptWrapped = true;
          }
        }

        function isInsideTrackBounds(px, pz, margin) {
          if (!trackGeom.ready) return true;
          const m = margin || 45;
          return (
            px >= trackGeom.minX - m &&
            px <= trackGeom.maxX + m &&
            pz >= trackGeom.minZ - m &&
            pz <= trackGeom.maxZ + m
          );
        }

        // O(1) uitdijende ring-zoekopdracht voor ZUIVERE horizontale afstand tot dichtstbijzijnde wegblok
        // (voegt NOOIT spronghoogte toe aan horizDist, zodat hoge jumps/drops nooit vals OOB triggeren!)
        function nearestTrackDist(px, py, pz) {
          if (!trackGeom.ready) return { horizDist: 0, nearestY: py };
          const cgx = Math.round(px / 5);
          const cgz = Math.round(pz / 5);
          let bestScoreSq = 999999;
          let bestHSq = 999999;
          let bestY = py;
          for (let r = 0; r <= 5; r++) {
            for (let dx = -r; dx <= r; dx++) {
              for (let dz = -r; dz <= r; dz++) {
                if (r > 0 && Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
                const arr = trackGeom.blockGrid.get((cgx + dx) + ',' + (cgz + dz));
                if (!arr) continue;
                for (let i = 0; i < arr.length; i++) {
                  const b = arr[i];
                  const ddx = px - b.x;
                  const ddz = pz - b.z;
                  const ddy = py - b.y;
                  const hSq = ddx * ddx + ddz * ddz;
                  // Gebruik hoogte alleen als tie-breaker bij overpasses, nooit in de geretourneerde horizDist!
                  const scoreSq = hSq + Math.min(200, Math.abs(ddy) * 2);
                  if (scoreSq < bestScoreSq) {
                    bestScoreSq = scoreSq;
                    bestHSq = hSq;
                    bestY = b.y;
                  }
                }
              }
            }
            if (bestHSq <= 36) break; // Al op of vlak naast een wegblok (< 6m) -> direct klaar!
          }
          return { horizDist: bestHSq < 900000 ? Math.sqrt(bestHSq) : 32, nearestY: bestY };
        }

        function hasRoadAt(wx, wy, wz) {
          const gx = Math.round(wx / 5);
          const gz = Math.round(wz / 5);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dz = -1; dz <= 1; dz++) {
              const arr = trackGeom.blockGrid.get((gx + dx) + ',' + (gz + dz));
              if (!arr) continue;
              for (let i = 0; i < arr.length; i++) {
                const b = arr[i];
                const hSq = (wx - b.x) * (wx - b.x) + (wz - b.z) * (wz - b.z);
                if (hSq <= 49 && Math.abs(b.y - wy) <= 34) return true;
              }
            }
          }
          return false;
        }

        const LIDAR_ANGLES = [-1.0472, -0.4887, 0, 0.4887, 1.0472]; // -60°, -28°, 0°, +28°, +60°
        const LIDAR_COS = LIDAR_ANGLES.map((a) => Math.cos(a));
        const LIDAR_SIN = LIDAR_ANGLES.map((a) => Math.sin(a));
        const LIDAR_STEPS = [6, 12, 18, 24, 30, 38, 46, 54];

        function computeCarAxes(st) {
          const qx = st.qx, qy = st.qy, qz = st.qz, qw = st.qw;
          const sgn = trackGeom.forwardSign;
          const fx = (2 * (qx * qz + qw * qy)) * sgn;
          const fy = (2 * (qy * qz - qw * qx)) * sgn;
          const fz = (1 - 2 * (qx * qx + qy * qy)) * sgn;
          const ux = 2 * (qx * qy - qw * qz);
          const uy = 1 - 2 * (qx * qx + qz * qz);
          const uz = 2 * (qy * qz + qw * qx);
          // Rechtervector = fwd x up (rechts vanuit de bestuurder = D-toets richting!)
          let rx = fy * uz - fz * uy;
          let ry = fz * ux - fx * uz;
          let rz = fx * uy - fy * ux;
          const rLen = Math.hypot(rx, ry, rz) || 1;
          rx /= rLen; ry /= rLen; rz /= rLen;
          return { fx, fy, fz, rx, ry, rz, ux, uy, uz };
        }

        function getTargetForCp(cpIdx) {
          if (!trackGeom.targets || trackGeom.targets.length === 0) return null;
          const clamped = Math.max(0, Math.min(trackGeom.targets.length - 1, cpIdx));
          return trackGeom.targets[clamped];
        }

        function clampNum(v, lo, hi) {
          return v < lo ? lo : v > hi ? hi : v;
        }

        // 18-dimensionale sensorvector voor het Neurale Netwerk (MLP 18 -> 24 -> 16 -> 3)
        function computeNnSensors(job, st, horizDist) {
          const ax = computeCarAxes(st);
          const vx = job.velX || 0;
          const vy = job.velY || 0;
          const vz = job.velZ || 0;

          // Zelf-kalibratie van forwardSign zodra de auto echt vooruit rijdt
          if (!trackGeom.forwardCalibrated && st.speedKmh > 22 && st.frames > 120) {
            const zfx = 2 * (st.qx * st.qz + st.qw * st.qy);
            const zfz = 1 - 2 * (st.qx * st.qx + st.qy * st.qy);
            const dotV = vx * zfx + vz * zfz;
            if (Math.abs(dotV) > 4) {
              trackGeom.forwardSign = dotV >= 0 ? 1 : -1;
              trackGeom.forwardCalibrated = true;
            }
          }

          const vFwd = vx * ax.fx + vy * ax.fy + vz * ax.fz;
          const vRight = vx * ax.rx + vy * ax.ry + vz * ax.rz;
          const vUp = vy;

          // Horizontale voorwaartse en rechter eenheidsvector voor 5-straals weg-lidar
          const hLen = Math.hypot(ax.fx, ax.fz) || 1;
          const hfx = ax.fx / hLen;
          const hfz = ax.fz / hLen;
          // In XZ-vlak: right = (-hfz, +hfx) gecheckt tegen ax.rx/ax.rz
          const hrx = -hfz;
          const hrz = hfx;
          const rSign = (hrx * ax.rx + hrz * ax.rz) >= 0 ? 1 : -1;
          const rrx = hrx * rSign;
          const rrz = hrz * rSign;

          const lidar = [1, 1, 1, 1, 1];
          if (trackGeom.ready) {
            for (let r = 0; r < 5; r++) {
              const dirX = hfx * LIDAR_COS[r] + rrx * LIDAR_SIN[r];
              const dirZ = hfz * LIDAR_COS[r] + rrz * LIDAR_SIN[r];
              let reach = 0;
              let misses = 0;
              for (let s = 0; s < LIDAR_STEPS.length; s++) {
                const d = LIDAR_STEPS[s];
                if (hasRoadAt(st.px + dirX * d, st.py, st.pz + dirZ * d)) {
                  reach = d;
                  misses = 0;
                } else {
                  misses++;
                  if (misses >= 2) break; // 1 kleine jump-gap toegestaan, 2 missers = bocht/rand
                }
              }
              lidar[r] = reach / 54;
            }
          }

          // Richting & afstand naar volgende checkpoint (CP1) + checkpoint erna (CP2) in auto-ruimte
          let cp1Lx = 0, cp1Lz = 1, cp1DistN = 0.5, cp2Lx = 0;
          const t1 = getTargetForCp(st.nextCheckpointIndex);
          if (t1) {
            const dx = t1.x - st.px;
            const dy = t1.y - st.py;
            const dz = t1.z - st.pz;
            const dist = Math.hypot(dx, dy, dz) || 1;
            cp1Lx = (dx * ax.rx + dy * ax.ry + dz * ax.rz) / dist;
            cp1Lz = (dx * ax.fx + dy * ax.fy + dz * ax.fz) / dist;
            cp1DistN = Math.min(1, dist / 120);
          }
          const t2 = getTargetForCp(st.nextCheckpointIndex + 1);
          if (t2) {
            const dx = t2.x - st.px;
            const dy = t2.y - st.py;
            const dz = t2.z - st.pz;
            const dist = Math.hypot(dx, dy, dz) || 1;
            cp2Lx = (dx * ax.rx + dy * ax.ry + dz * ax.rz) / dist;
          }

          return [
            clampNum(vFwd / 95, -1, 1.5),
            clampNum(vRight / 35, -1.5, 1.5),
            clampNum(vUp / 25, -1.5, 1.5),
            clampNum((job.yawRate || 0) / 3.0, -1.5, 1.5),
            clampNum(ax.fy, -1, 1),
            clampNum(ax.ry, -1, 1),
            clampNum(st.upY, -1, 1),
            st.wheelContactCount / 4,
            lidar[0],
            lidar[1],
            lidar[2],
            lidar[3],
            lidar[4],
            clampNum(cp1Lx, -1, 1),
            clampNum(cp1Lz, -1, 1),
            cp1DistN,
            clampNum(cp2Lx, -1, 1),
            Math.min(1.5, horizDist / 15),
          ];
        }

        // Razendsnelle MLP forward pass (18 -> 24 tanh -> 16 tanh -> 3 tanh) in pure Float32 math
        const __nnH1 = new Float32Array(24);
        const __nnH2 = new Float32Array(16);
        const __nnOut = new Float32Array(3);
        function runNnForward(weights, inputs) {
          // OFF_W1=0 (432), OFF_B1=432 (24), OFF_W2=456 (384), OFF_B2=840 (16), OFF_W3=856 (48), OFF_B3=904 (3)
          for (let j = 0; j < 24; j++) {
            let sum = weights[432 + j];
            const row = j * 18;
            for (let i = 0; i < 18; i++) sum += weights[row + i] * inputs[i];
            __nnH1[j] = Math.tanh(sum);
          }
          for (let j = 0; j < 16; j++) {
            let sum = weights[840 + j];
            const row = 456 + j * 24;
            for (let i = 0; i < 24; i++) sum += weights[row + i] * __nnH1[i];
            __nnH2[j] = Math.tanh(sum);
          }
          for (let j = 0; j < 3; j++) {
            let sum = weights[904 + j];
            const row = 856 + j * 16;
            for (let i = 0; i < 16; i++) sum += weights[row + i] * __nnH2[i];
            __nnOut[j] = Math.tanh(sum);
          }
          return __nnOut;
        }
    `;
  }

  // =========================================================================
  // 2A. HEADLESS WASM REPLAY WORKER SHIM (1000Hz PRECISION + IMITATION SAMPLER)
  // =========================================================================
  function buildHeadlessWorkerShim(resolvedScriptUrl) {
    const sharedGeomCode = buildTrackGeomHelperCode();
    return `
      (function () {
        const __ptBaseUrl = ${JSON.stringify(resolvedScriptUrl)};
        const __origFetch = typeof self.fetch === 'function' ? self.fetch.bind(self) : null;
        const __origImportScripts = self.importScripts.bind(self);
        const __origPostMessage = self.postMessage.bind(self);
        const __origSetInterval = self.setInterval.bind(self);
        const __origSetTimeout = self.setTimeout.bind(self);

        ${sharedGeomCode}

        function __resolveUrl(u) {
          if (typeof u !== 'string') return u;
          if (/^(https?:|blob:|data:)/i.test(u)) return u;
          try { return new URL(u, __ptBaseUrl).href; } catch (_) { return u; }
        }

        if (__origFetch) {
          self.fetch = function (input, init) {
            if (typeof input === 'string') return __origFetch(__resolveUrl(input), init);
            return __origFetch(input, init);
          };
        }
        self.importScripts = function (...urls) {
          const res = __origImportScripts(...urls.map(__resolveUrl));
          hookPolyTrackPhysics();
          return res;
        };

        let __realOnMessage = null;
        const __origOnMessageDesc =
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(self), 'onmessage') ||
          Object.getOwnPropertyDescriptor(self, 'onmessage');

        const activeJobs = new Map(); // carId -> jobState
        let currentBatchId = 0;
        let currentTrackPayload = null;

        // Zero-delay MessageChannel scheduler voor simulation_worker's non-realtime setInterval(h):
        // Elimineert Chrome's 4ms setInterval-clamp (~30-40% snellere CPU-simulatie!) en slaapt met 0% CPU bij idle.
        let __pumpFn = null;
        let __pumpScheduled = false;
        const __mc = typeof MessageChannel === 'function' ? new MessageChannel() : null;
        if (__mc) {
          __mc.port1.onmessage = function () {
            __pumpScheduled = false;
            if (!__pumpFn) return;
            if (activeJobs.size > 0) {
              try { __pumpFn(); } catch (err) { console.error(err); }
              if (activeJobs.size > 0 && !__pumpScheduled) {
                __pumpScheduled = true;
                __mc.port2.postMessage(null);
              }
            }
          };
        }
        function __kickPump() {
          if (!__pumpFn) return;
          if (__mc) {
            if (!__pumpScheduled) {
              __pumpScheduled = true;
              __mc.port2.postMessage(null);
            }
          }
        }
        self.setInterval = function (fn, delay) {
          if ((!delay || delay <= 4) && typeof fn === 'function' && __mc) {
            __pumpFn = fn;
            __kickPump();
            return 999991;
          }
          return __origSetInterval(fn, delay);
        };

        function parseBuffer(buf) {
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
          const hasFinished = !!(flags & 2);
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
          let controls = null;
          const controlsOffset = i + wheelContactCount * 24 + 68;
          if (controlsOffset < u8.length) {
            const cb = u8[controlsOffset];
            controls = {
              up: !!(cb & 1),
              right: !!(cb & 2),
              down: !!(cb & 4),
              left: !!(cb & 8),
              bits: cb & 15,
            };
          }
          const upY = 1 - 2 * (qx * qx + qz * qz);
          return {
            carId, frames, speedKmh, finishFrames, wheelContactCount,
            nextCheckpointIndex, px, py, pz, qx, qy, qz, qw, maxImpulse, upY, controls
          };
        }

        function pushTrailPoint(job, st) {
          // 10 floats per sample: [tMs, x, y, z, qx, qy, qz, qw, speedKmh, cp]
          job.trail.push(
            st.frames, st.px, st.py, st.pz,
            st.qx, st.qy, st.qz, st.qw,
            st.speedKmh, st.nextCheckpointIndex
          );
          job.lastTrailFrame = st.frames;
        }

        function finishJob(job, reason, lastSt) {
          activeJobs.delete(job.carId);
          if (lastSt && lastSt.frames !== job.lastTrailFrame) {
            pushTrailPoint(job, lastSt);
          }
          try {
            if (typeof __realOnMessage === 'function') {
              __realOnMessage({ data: { messageType: 4, carId: job.carId } });
            }
          } catch (_) {}

          const trailArr = new Float32Array(job.trail);
          const avgSpeed = job.speedSamples > 0 ? job.speedSum / job.speedSamples : 0;
          const avgOnTrackSpeed = job.onTrackSpeedSamples > 0 ? job.onTrackSpeedSum / job.onTrackSpeedSamples : 0;
          const netDistFromStart = Math.hypot(
            job.lastX - job.startX,
            job.lastZ - job.startZ
          );

          // Compacte 2D top-down (x, z) preview voor de mini-kaart in het AI-paneel
          const pointCount = Math.floor(job.trail.length / 10);
          const stride = Math.max(1, Math.ceil(pointCount / 55));
          const path2d = [];
          for (let p = 0; p < pointCount; p += stride) {
            const base = p * 10;
            path2d.push({
              x: Math.round((job.trail[base + 1] - job.startX) * 10) / 10,
              y: Math.round((job.trail[base + 3] - job.startZ) * 10) / 10,
              t: job.trail[base],
            });
          }

          // Compacte 3D traject-punten voor de Time-Loss Heatmap (voor Champion / Reference Ghost / finished bots)
          let path3d = null;
          if (job.includePath3d || reason === 'finished' || job.botIndex === 0) {
            const stride3d = Math.max(1, Math.ceil(pointCount / 180));
            path3d = [];
            for (let p = 0; p < pointCount; p += stride3d) {
              const base = p * 10;
              path3d.push({
                t: Math.round(job.trail[base]),
                x: Math.round(job.trail[base + 1] * 100) / 100,
                y: Math.round(job.trail[base + 2] * 100) / 100,
                z: Math.round(job.trail[base + 3] * 100) / 100,
                v: Math.round(job.trail[base + 8] * 10) / 10,
                cp: job.trail[base + 9],
              });
            }
          }

          __origPostMessage(
            {
              __ptHeadlessBotDone: true,
              batchId: job.batchId,
              botIndex: job.botIndex,
              summary: {
                reason,
                finished: reason === 'finished',
                finishMs: job.finishMs,
                maxCp: job.maxCp,
                cpTimes: job.cpTimes,
                cpSpeeds: job.cpSpeeds,
                totalDist3d: Math.round(job.totalDist3d * 10) / 10,
                onTrackDist: Math.round(job.onTrackDist * 10) / 10,
                cpProgress: Math.round(job.cpProgress * 10) / 10,
                offTrackMs: Math.round(job.offTrackMs),
                hasTrackGeom: trackGeom.ready,
                netDistFromStart: Math.round(netDistFromStart * 10) / 10,
                avgSpeedKmh: Math.round(avgSpeed * 10) / 10,
                avgOnTrackSpeedKmh: Math.round(avgOnTrackSpeed * 10) / 10,
                maxSpeedKmh: Math.round(job.maxSpeedKmh * 10) / 10,
                survivedMs: job.lastFrame,
                crashTimeMs: reason === 'crashed' || reason === 'fell' || reason === 'flipped' || reason === 'oob' ? job.lastFrame : null,
                crashPos: reason === 'crashed' || reason === 'fell' || reason === 'flipped' || reason === 'oob'
                  ? { x: job.lastX, y: job.lastY, z: job.lastZ }
                  : null,
                heavyHits: job.heavyHits,
                startPos: { x: job.startX, y: job.startY, z: job.startZ },
                path2d,
                path3d,
                imitationSamples: job.collectImitation ? job.imitationSamples : null,
              },
              trail: trailArr,
            },
            [trailArr.buffer]
          );
        }

        function handleUpdateBuffers(buffers) {
          for (let b = 0; b < buffers.length; b++) {
            const st = parseBuffer(buffers[b]);
            if (!st) continue;
            const job = activeJobs.get(st.carId);
            if (!job) continue;

            if (!job.hasStart) {
              job.hasStart = true;
              job.startX = st.px;
              job.startY = st.py;
              job.startZ = st.pz;
              job.prevX = st.px;
              job.prevY = st.py;
              job.prevZ = st.pz;
              job.anchorX = st.px;
              job.anchorY = st.py;
              job.anchorZ = st.pz;
              job.anchorFrame = st.frames;
              job.lastWheelFrame = st.frames;
              const initT = getTargetForCp(st.nextCheckpointIndex);
              if (initT) {
                const d0 = Math.hypot(initT.x - st.px, initT.z - st.pz);
                job.cpStartDist = d0;
                job.cpMinDist = d0;
              }
              pushTrailPoint(job, st);
            }

            const dtSec = Math.max(0.001, (st.frames - job.lastFrame) / 1000);
            if (st.frames > job.lastFrame) {
              const vx = (st.px - job.prevX) / dtSec;
              const vy = (st.py - job.prevY) / dtSec;
              const vz = (st.pz - job.prevZ) / dtSec;
              if (Math.hypot(vx, vy, vz) < 250) {
                job.velX = job.velX * 0.5 + vx * 0.5;
                job.velY = job.velY * 0.5 + vy * 0.5;
                job.velZ = job.velZ * 0.5 + vz * 0.5;
              }
              const yaw = Math.atan2(2 * (st.qw * st.qy + st.qx * st.qz), 1 - 2 * (st.qy * st.qy + st.qz * st.qz));
              if (job.hasPrevYaw) {
                let dyaw = yaw - job.prevYaw;
                if (dyaw > Math.PI) dyaw -= 2 * Math.PI;
                else if (dyaw < -Math.PI) dyaw += 2 * Math.PI;
                job.yawRate = job.yawRate * 0.6 + (dyaw / dtSec) * 0.4;
              }
              job.prevYaw = yaw;
              job.hasPrevYaw = true;
            }

            const stepDist = Math.hypot(st.px - job.prevX, st.py - job.prevY, st.pz - job.prevZ);
            if (stepDist < 5) {
              job.totalDist3d += stepDist;
            }
            const frameDt = Math.max(1, st.frames - job.lastFrame);
            job.prevX = st.px;
            job.prevY = st.py;
            job.prevZ = st.pz;
            job.lastX = st.px;
            job.lastY = st.py;
            job.lastZ = st.pz;
            job.lastFrame = st.frames;

            // Echte 3D track-afstand check (elke 15ms voor maximale snelheid, of bij imitation sampling)
            if (trackGeom.ready && (st.frames - job.lastTrackCheckFrame >= 15 || job.collectImitation)) {
              const td = nearestTrackDist(st.px, st.py, st.pz);
              job.lastHorizDist = td.horizDist;
              job.lastNearestY = td.nearestY;
              job.lastTrackCheckFrame = st.frames;
            }
            // Sprong-veilig: in de lucht boven de track-bounding-box telt ALTIJD als geldige sprong (nooit off-track!)
            const inTrackBounds = isInsideTrackBounds(st.px, st.pz, 45);
            const inAirJump = st.wheelContactCount === 0 && inTrackBounds && st.py > trackGeom.minY - 10;
            const onTrack = !trackGeom.ready || job.lastHorizDist <= 16 || inAirJump;
            if (onTrack) {
              if (stepDist < 5) job.onTrackDist += stepDist;
              if (st.speedKmh >= 15) {
                job.onTrackSpeedSum += st.speedKmh;
                job.onTrackSpeedSamples++;
              }
              job.offTrackStreakMs = 0;
              // Echte voortgang richting de volgende checkpoint / finish (ook tijdens geldige sprongen!)
              const curT = getTargetForCp(st.nextCheckpointIndex);
              if (curT) {
                const distToT = Math.hypot(curT.x - st.px, curT.z - st.pz);
                if (distToT < job.cpMinDist) {
                  job.cpMinDist = distToT;
                  job.cpProgress = Math.max(0, job.cpStartDist - job.cpMinDist);
                }
              }
            } else {
              job.offTrackStreakMs += frameDt;
              job.offTrackMs += frameDt;
            }

            // Verzamel (18 sensoren -> W/A/S/D) voor Backpropagation Imitation Pre-Training
            if (job.collectImitation && st.controls && st.frames > 0 && st.frames - job.lastImitFrame >= 30) {
              job.lastImitFrame = st.frames;
              const sensors = computeNnSensors(job, st, job.lastHorizDist);
              const c = st.controls;
              const thr = c.up && c.down ? 0.85 : c.up ? 1.0 : c.down ? -1.0 : -0.35;
              const str = c.right && !c.left ? 1.0 : c.left && !c.right ? -1.0 : 0.0;
              const drf = c.up && c.down ? 1.0 : -1.0;
              job.imitationSamples.push({ inputs: sensors, target: [thr, str, drf] });
            }

            if (st.nextCheckpointIndex > job.maxCp) {
              while (job.cpTimes.length < st.nextCheckpointIndex) {
                job.cpTimes.push(st.frames);
                job.cpSpeeds.push(Math.round(st.speedKmh * 10) / 10);
              }
              job.maxCp = st.nextCheckpointIndex;
              job.lastCpFrame = st.frames;
              const nextT = getTargetForCp(st.nextCheckpointIndex);
              if (nextT) {
                const dNext = Math.hypot(nextT.x - st.px, nextT.z - st.pz);
                job.cpStartDist = dNext;
                job.cpMinDist = dNext;
                job.cpProgress = 0;
              }

              // Slimme Pace-Pruning: als een niet-Champion bot bij een checkpoint veel te traag is (> 1.1s achter),
              // kap hem direct af zodat je CPU direct doorrekent voor de volgende bot!
              if (job.botIndex > 0 && Array.isArray(job.paceCpLimits)) {
                const limitMs = job.paceCpLimits[st.nextCheckpointIndex - 1];
                if (typeof limitMs === 'number' && st.frames > limitMs) {
                  finishJob(job, 'slow', st);
                  continue;
                }
              }
            }
            if (st.speedKmh > job.maxSpeedKmh) job.maxSpeedKmh = st.speedKmh;
            if (st.speedKmh >= 15) {
              job.speedSum += st.speedKmh;
              job.speedSamples++;
            }
            if (st.wheelContactCount > 0) {
              job.lastWheelFrame = st.frames;
            }
            if (st.maxImpulse > 18) {
              job.lastHeavyHitFrame = st.frames;
              job.heavyHits++;
            }

            if (st.frames - job.lastTrailFrame >= job.trailStepMs) {
              pushTrailPoint(job, st);
            }

            // 1. Finish bereikt!
            if (st.finishFrames !== null) {
              job.finishMs = st.finishFrames;
              finishJob(job, 'finished', st);
              continue;
            }

            // 2. Out-of-Bounds / van de baan gevallen (100% SPRONG-VEILIG: verplichte grote sprongen worden NOOIT geblokkeerd!)
            const floorY = trackGeom.ready ? Math.min(-12, trackGeom.minY - 12) : -12;
            if (st.py < floorY) {
              finishJob(job, 'fell', st);
              continue;
            }
            if (!job.ignoreOob && trackGeom.ready && st.frames > 450) {
              const drivingOffTrackGround = st.wheelContactCount > 0 && job.lastHorizDist > 16 && job.offTrackStreakMs >= 650;
              const flewWayOutsideMap = !inTrackBounds;
              const endlessAirOffTrack = st.wheelContactCount === 0 && (st.frames - job.lastWheelFrame >= 4500) && job.lastHorizDist > 20;
              if (drivingOffTrackGround || flewWayOutsideMap || endlessAirOffTrack) {
                finishJob(job, 'oob', st);
                continue;
              }
            }

            // 3. Op de kop / geflipt (alleen als traag en niet in een loop of sprong)
            if (st.upY < -0.25 && st.wheelContactCount === 0 && st.speedKmh < 50) {
              if (job.flippedSince < 0) job.flippedSince = st.frames;
              else if (st.frames - job.flippedSince >= 1100) {
                finishJob(job, 'flipped', st);
                continue;
              }
            } else {
              job.flippedSince = -1;
            }

            // 4. Crash / vastgelopen tegen muur (na launch grace; nooit tijdens een snelle sprong)
            const movedFromAnchor = Math.hypot(
              st.px - job.anchorX,
              st.py - job.anchorY,
              st.pz - job.anchorZ
            );
            if (movedFromAnchor >= 1.8) {
              job.anchorX = st.px;
              job.anchorY = st.py;
              job.anchorZ = st.pz;
              job.anchorFrame = st.frames;
            }

            if (st.frames > job.launchGraceMs) {
              if (st.frames - job.anchorFrame >= job.stuckTimeoutMs && st.speedKmh < 18) {
                finishJob(job, 'crashed', st);
                continue;
              }
              if (st.speedKmh < job.stuckSpeedThreshold && (st.wheelContactCount > 0 || st.speedKmh < 4)) {
                if (job.lowSpeedSince < 0) job.lowSpeedSince = st.frames;
                const recentHit = job.lastHeavyHitFrame >= 0 && (st.frames - job.lastHeavyHitFrame < 700);
                const limit = recentHit ? Math.min(550, job.stuckTimeoutMs) : job.stuckTimeoutMs;
                if (st.frames - job.lowSpeedSince >= limit) {
                  finishJob(job, 'crashed', st);
                  continue;
                }
              } else {
                job.lowSpeedSince = -1;
              }
            }

            // 5. Horizon bereikt
            if (st.frames >= job.targetFrames) {
              finishJob(job, 'horizon', st);
            }
          }
        }

        // Onderschep uitgaande postMessage van simulation_worker zodat UpdateResult binnen de worker blijft
        self.postMessage = function (data, transfer) {
          if (data && data.messageType === 10 && Array.isArray(data.carStateBuffers)) {
            handleUpdateBuffers(data.carStateBuffers);
            return;
          }
          return __origPostMessage(data, transfer);
        };

        function handleHostCommand(e) {
          const d = e.data;
          if (!d) return;

          if (d.__ptHeadlessInit) {
            if (typeof __realOnMessage === 'function') {
              __realOnMessage({
                data: {
                  messageType: 0,
                  version: d.initPayload.version,
                  isRealtime: false,
                  trackParts: d.initPayload.trackParts,
                  carCollisionShapeVertices: d.initPayload.carCollisionShapeVertices,
                  carMassOffset: d.initPayload.carMassOffset,
                },
              });
              __origPostMessage({ __ptHeadlessReady: true });
            }
            return;
          }

          if (d.__ptHeadlessCancel) {
            for (const carId of activeJobs.keys()) {
              try {
                if (typeof __realOnMessage === 'function') {
                  __realOnMessage({ data: { messageType: 4, carId } });
                }
              } catch (_) {}
            }
            activeJobs.clear();
            return;
          }

          if (d.__ptHeadlessRunBatch) {
            currentBatchId = d.batchId;
            if (d.trackPayload) {
              currentTrackPayload = d.trackPayload;
            }
            const tp = currentTrackPayload;
            if (!tp || typeof __realOnMessage !== 'function') {
              __origPostMessage({ __ptHeadlessError: 'Geen trackPayload of worker-handler beschikbaar' });
              return;
            }
            const cfg = d.crashConfig || {};
            const targetFrames = Math.max(1000, Math.floor(d.targetFrames || 6000));
            const trailStepMs = Math.max(20, Math.floor(cfg.trailStepMs || 33));

            for (const j of d.jobs) {
              activeJobs.set(j.carId, {
                batchId: d.batchId,
                botIndex: j.botIndex,
                carId: j.carId,
                targetFrames,
                trailStepMs,
                launchGraceMs: cfg.launchGraceMs ?? 900,
                stuckTimeoutMs: cfg.stuckTimeoutMs ?? 750,
                stuckSpeedThreshold: cfg.stuckSpeedThreshold ?? 14,
                paceCpLimits: Array.isArray(cfg.paceCpLimits) ? cfg.paceCpLimits : null,
                includePath3d: Boolean(cfg.includePath3d),
                ignoreOob: Boolean(cfg.ignoreOob),
                collectImitation: Boolean(cfg.collectImitation),
                imitationSamples: [],
                lastImitFrame: -999,
                hasStart: false,
                startX: 0, startY: 0, startZ: 0,
                prevX: 0, prevY: 0, prevZ: 0,
                lastX: 0, lastY: 0, lastZ: 0,
                velX: 0, velY: 0, velZ: 0,
                prevYaw: 0, hasPrevYaw: false, yawRate: 0,
                lastHorizDist: 0, lastNearestY: 0, lastTrackCheckFrame: -999,
                offTrackStreakMs: 0, offTrackMs: 0,
                onTrackDist: 0, onTrackSpeedSum: 0, onTrackSpeedSamples: 0,
                cpStartDist: 0, cpMinDist: 99999, cpProgress: 0,
                anchorX: 0, anchorY: 0, anchorZ: 0,
                anchorFrame: 0,
                lastWheelFrame: 0,
                lastHeavyHitFrame: -1,
                flippedSince: -1,
                lowSpeedSince: -1,
                heavyHits: 0,
                totalDist3d: 0,
                maxCp: 0,
                cpTimes: [],
                cpSpeeds: [],
                lastCpFrame: 0,
                maxSpeedKmh: 0,
                speedSum: 0,
                speedSamples: 0,
                finishMs: null,
                lastFrame: 0,
                lastTrailFrame: -999,
                trail: [],
              });

              __realOnMessage({
                data: {
                  messageType: 3,
                  carId: j.carId,
                  trackData: tp.trackData,
                  mountainVertices: tp.mountainVertices,
                  mountainOffset: tp.mountainOffset,
                  carRecording: j.carRecording,
                },
              });
              __realOnMessage({
                data: {
                  messageType: 5,
                  carId: j.carId,
                  targetSimulationTimeFrames: targetFrames + 5,
                },
              });
            }
            __kickPump();
            return;
          }

          if (typeof __realOnMessage === 'function') {
            __realOnMessage(e);
          }
        }

        if (__origOnMessageDesc && __origOnMessageDesc.set) {
          __origOnMessageDesc.set.call(self, handleHostCommand);
          Object.defineProperty(self, 'onmessage', {
            configurable: true,
            get() { return __realOnMessage; },
            set(fn) {
              __realOnMessage = fn;
            },
          });
        } else {
          self.addEventListener('message', handleHostCommand);
        }

        __origImportScripts(__ptBaseUrl);
      })();
    `;
  }

  // =========================================================================
  // 2B. CLOSED-LOOP NEURAL NETWORK WASM WORKER SHIM (18-SENSOR MLP @ 33.3Hz)
  //     Draait PolyTrack WASM met virtuele 0ms-klok (isRealtime: true + ControlCar)
  // =========================================================================
  function buildNnWorkerShim(resolvedScriptUrl) {
    const sharedGeomCode = buildTrackGeomHelperCode();
    return `
      (function () {
        const __ptBaseUrl = ${JSON.stringify(resolvedScriptUrl)};
        const __origFetch = typeof self.fetch === 'function' ? self.fetch.bind(self) : null;
        const __origImportScripts = self.importScripts.bind(self);
        const __origPostMessage = self.postMessage.bind(self);
        const __origSetInterval = self.setInterval.bind(self);
        const __origSetTimeout = self.setTimeout.bind(self);

        // Schakel requestAnimationFrame in deze headless NN-worker uit zodat simulation_worker
        // direct setInterval(l, 1000/60) gebruikt i.p.v. een rAF-lus met real-time d-timer!
        try {
          Object.defineProperty(self, 'requestAnimationFrame', {
            value: undefined,
            configurable: true,
            writable: true,
          });
        } catch (_) {
          try { self.requestAnimationFrame = undefined; } catch (_2) {}
        }

        // Deterministische virtuele klok: 0ms echte wachttijd, exacte 1000Hz physics-stappen via ControlCar!
        let __virtualMs = 1000;
        self.performance.now = function () { return __virtualMs; };

        ${sharedGeomCode}

        function __resolveUrl(u) {
          if (typeof u !== 'string') return u;
          if (/^(https?:|blob:|data:)/i.test(u)) return u;
          try { return new URL(u, __ptBaseUrl).href; } catch (_) { return u; }
        }

        if (__origFetch) {
          self.fetch = function (input, init) {
            if (typeof input === 'string') return __origFetch(__resolveUrl(input), init);
            return __origFetch(input, init);
          };
        }
        self.importScripts = function (...urls) {
          const res = __origImportScripts(...urls.map(__resolveUrl));
          hookPolyTrackPhysics();
          return res;
        };

        let __realOnMessage = null;
        let __onMsgSetCount = 0;
        let __simFullyReady = false;
        let __pendingInit = null;
        const __pendingBatches = [];
        const __origOnMessageDesc =
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(self), 'onmessage') ||
          Object.getOwnPropertyDescriptor(self, 'onmessage');

        const activeJobs = new Map(); // carId -> nnJobState
        let currentTrackPayload = null;
        let __simStepFn = null;
        let __pumpScheduled = false;
        const DECISION_MS = 30; // 33.3 Hz closed-loop Neuraal Netwerk beslissingen!

        const __mc = typeof MessageChannel === 'function' ? new MessageChannel() : null;

        function stepNnDecisions() {
          if (!__simStepFn || activeJobs.size === 0) return;
          for (let step = 0; step < 4 && activeJobs.size > 0; step++) {
            for (const job of activeJobs.values()) {
              if (job.latestSt) {
                const sensors = computeNnSensors(job, job.latestSt, job.lastHorizDist);
                const out = runNnForward(job.weights, sensors);
                const up = out[0] > -0.25;
                const down = out[0] < -0.5 || out[2] > 0.45;
                const right = out[1] > 0.18;
                const left = out[1] < -0.18;
                const bits = (up ? 1 : 0) | (right ? 2 : 0) | (down ? 4 : 0) | (left ? 8 : 0);
                if (bits !== job.sentBits) {
                  job.sentBits = bits;
                  try {
                    __realOnMessage({
                      data: {
                        messageType: 6,
                        carId: job.carId,
                        up,
                        right,
                        down,
                        left,
                        reset: false,
                      },
                    });
                  } catch (_) {}
                }
              }
            }
            __virtualMs += DECISION_MS;
            try {
              __simStepFn();
            } catch (err) {
              console.error('[PolyTrack NN Worker] step error:', err);
              break;
            }
          }
        }

        if (__mc) {
          __mc.port1.onmessage = function () {
            __pumpScheduled = false;
            if (activeJobs.size > 0 && __simStepFn) {
              stepNnDecisions();
              if (activeJobs.size > 0 && !__pumpScheduled) {
                __pumpScheduled = true;
                __mc.port2.postMessage(null);
              }
            }
          };
        }

        function __kickPump() {
          if (!__simStepFn || activeJobs.size === 0) return;
          if (__mc) {
            if (!__pumpScheduled) {
              __pumpScheduled = true;
              __mc.port2.postMessage(null);
            }
          }
        }

        self.setInterval = function (fn, delay) {
          if (typeof fn === 'function' && __mc) {
            __simStepFn = fn;
            __kickPump();
            return 999992;
          }
          return __origSetInterval(fn, delay);
        };

        function parseBuffer(buf) {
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
          const hasFinished = !!(flags & 2);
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
          let controls = null;
          const controlsOffset = i + wheelContactCount * 24 + 68;
          if (controlsOffset < u8.length) {
            const cb = u8[controlsOffset];
            controls = {
              up: !!(cb & 1),
              right: !!(cb & 2),
              down: !!(cb & 4),
              left: !!(cb & 8),
              bits: cb & 15,
            };
          }
          const upY = 1 - 2 * (qx * qx + qz * qz);
          return {
            carId, frames, speedKmh, finishFrames, wheelContactCount,
            nextCheckpointIndex, px, py, pz, qx, qy, qz, qw, maxImpulse, upY, controls
          };
        }

        function pushTrailPoint(job, st) {
          job.trail.push(
            st.frames, st.px, st.py, st.pz,
            st.qx, st.qy, st.qz, st.qw,
            st.speedKmh, st.nextCheckpointIndex
          );
          job.lastTrailFrame = st.frames;
        }

        function finishJob(job, reason, lastSt) {
          activeJobs.delete(job.carId);
          if (lastSt && lastSt.frames !== job.lastTrailFrame) {
            pushTrailPoint(job, lastSt);
          }
          try {
            if (typeof __realOnMessage === 'function') {
              __realOnMessage({ data: { messageType: 4, carId: job.carId } });
            }
          } catch (_) {}

          const trailArr = new Float32Array(job.trail);
          const avgSpeed = job.speedSamples > 0 ? job.speedSum / job.speedSamples : 0;
          const avgOnTrackSpeed = job.onTrackSpeedSamples > 0 ? job.onTrackSpeedSum / job.onTrackSpeedSamples : 0;
          const netDistFromStart = Math.hypot(job.lastX - job.startX, job.lastZ - job.startZ);

          const pointCount = Math.floor(job.trail.length / 10);
          const stride = Math.max(1, Math.ceil(pointCount / 55));
          const path2d = [];
          for (let p = 0; p < pointCount; p += stride) {
            const base = p * 10;
            path2d.push({
              x: Math.round((job.trail[base + 1] - job.startX) * 10) / 10,
              y: Math.round((job.trail[base + 3] - job.startZ) * 10) / 10,
              t: job.trail[base],
            });
          }

          let path3d = null;
          if (reason === 'finished' || job.botIndex === 0) {
            const stride3d = Math.max(1, Math.ceil(pointCount / 180));
            path3d = [];
            for (let p = 0; p < pointCount; p += stride3d) {
              const base = p * 10;
              path3d.push({
                t: Math.round(job.trail[base]),
                x: Math.round(job.trail[base + 1] * 100) / 100,
                y: Math.round(job.trail[base + 2] * 100) / 100,
                z: Math.round(job.trail[base + 3] * 100) / 100,
                v: Math.round(job.trail[base + 8] * 10) / 10,
                cp: job.trail[base + 9],
              });
            }
          }

          __origPostMessage(
            {
              __ptNnBotDone: true,
              batchId: job.batchId,
              botIndex: job.botIndex,
              summary: {
                reason,
                finished: reason === 'finished',
                finishMs: job.finishMs,
                maxCp: job.maxCp,
                cpTimes: job.cpTimes,
                cpSpeeds: job.cpSpeeds,
                totalDist3d: Math.round(job.totalDist3d * 10) / 10,
                onTrackDist: Math.round(job.onTrackDist * 10) / 10,
                cpProgress: Math.round(job.cpProgress * 10) / 10,
                offTrackMs: Math.round(job.offTrackMs),
                hasTrackGeom: trackGeom.ready,
                netDistFromStart: Math.round(netDistFromStart * 10) / 10,
                avgSpeedKmh: Math.round(avgSpeed * 10) / 10,
                avgOnTrackSpeedKmh: Math.round(avgOnTrackSpeed * 10) / 10,
                maxSpeedKmh: Math.round(job.maxSpeedKmh * 10) / 10,
                survivedMs: job.lastFrame,
                crashTimeMs: reason === 'crashed' || reason === 'fell' || reason === 'flipped' || reason === 'oob' ? job.lastFrame : null,
                crashPos: reason === 'crashed' || reason === 'fell' || reason === 'flipped' || reason === 'oob'
                  ? { x: job.lastX, y: job.lastY, z: job.lastZ }
                  : null,
                heavyHits: job.heavyHits,
                startPos: { x: job.startX, y: job.startY, z: job.startZ },
                rawTransitions: job.recordedTransitions,
                path2d,
                path3d,
              },
              trail: trailArr,
            },
            [trailArr.buffer]
          );
        }

        function handleUpdateBuffers(buffers) {
          for (let b = 0; b < buffers.length; b++) {
            const st = parseBuffer(buffers[b]);
            if (!st) continue;
            const job = activeJobs.get(st.carId);
            if (!job) continue;

            // Registreer 1000Hz exacte controls direct uit de WASM-output (1:1 replaybaar met ▶ Rijd Beste!)
            if (st.controls) {
              const cBits = st.controls.bits;
              if (job.lastRecBits === -1 || cBits !== job.lastRecBits) {
                job.recordedTransitions.push({ frame: st.frames, bits: cBits });
                job.lastRecBits = cBits;
              }
            }

            if (!job.hasStart) {
              job.hasStart = true;
              job.startX = st.px;
              job.startY = st.py;
              job.startZ = st.pz;
              job.prevX = st.px;
              job.prevY = st.py;
              job.prevZ = st.pz;
              job.velPrevX = st.px;
              job.velPrevY = st.py;
              job.velPrevZ = st.pz;
              job.velPrevFrame = st.frames;
              job.anchorX = st.px;
              job.anchorY = st.py;
              job.anchorZ = st.pz;
              job.anchorFrame = st.frames;
              job.lastWheelFrame = st.frames;
              const initT = getTargetForCp(st.nextCheckpointIndex);
              if (initT) {
                const d0 = Math.hypot(initT.x - st.px, initT.z - st.pz);
                job.cpStartDist = d0;
                job.cpMinDist = d0;
              }
              pushTrailPoint(job, st);
            }

            // Bereken vloeiende snelheidsvector + giersnelheid over 10ms+ vensters (ruisvrij voor NN!)
            if (st.frames - job.velPrevFrame >= 10) {
              const dtSec = (st.frames - job.velPrevFrame) / 1000;
              const vx = (st.px - job.velPrevX) / dtSec;
              const vy = (st.py - job.velPrevY) / dtSec;
              const vz = (st.pz - job.velPrevZ) / dtSec;
              if (Math.hypot(vx, vy, vz) < 250) {
                job.velX = job.velX * 0.4 + vx * 0.6;
                job.velY = job.velY * 0.4 + vy * 0.6;
                job.velZ = job.velZ * 0.4 + vz * 0.6;
              }
              const yaw = Math.atan2(2 * (st.qw * st.qy + st.qx * st.qz), 1 - 2 * (st.qy * st.qy + st.qz * st.qz));
              if (job.hasPrevYaw) {
                let dyaw = yaw - job.prevYaw;
                if (dyaw > Math.PI) dyaw -= 2 * Math.PI;
                else if (dyaw < -Math.PI) dyaw += 2 * Math.PI;
                job.yawRate = job.yawRate * 0.5 + (dyaw / dtSec) * 0.5;
              }
              job.prevYaw = yaw;
              job.hasPrevYaw = true;
              job.velPrevX = st.px;
              job.velPrevY = st.py;
              job.velPrevZ = st.pz;
              job.velPrevFrame = st.frames;
            }

            const stepDist = Math.hypot(st.px - job.prevX, st.py - job.prevY, st.pz - job.prevZ);
            if (stepDist < 5) job.totalDist3d += stepDist;
            const frameDt = Math.max(1, st.frames - job.lastFrame);
            job.prevX = st.px;
            job.prevY = st.py;
            job.prevZ = st.pz;
            job.lastX = st.px;
            job.lastY = st.py;
            job.lastZ = st.pz;
            job.lastFrame = st.frames;
            job.latestSt = st;

            if (trackGeom.ready && st.frames - job.lastTrackCheckFrame >= 15) {
              const td = nearestTrackDist(st.px, st.py, st.pz);
              job.lastHorizDist = td.horizDist;
              job.lastNearestY = td.nearestY;
              job.lastTrackCheckFrame = st.frames;
            }
            const inTrackBounds = isInsideTrackBounds(st.px, st.pz, 45);
            const inAirJump = st.wheelContactCount === 0 && inTrackBounds && st.py > trackGeom.minY - 10;
            const onTrack = !trackGeom.ready || job.lastHorizDist <= 16 || inAirJump;
            if (onTrack) {
              if (stepDist < 5) job.onTrackDist += stepDist;
              if (st.speedKmh >= 15) {
                job.onTrackSpeedSum += st.speedKmh;
                job.onTrackSpeedSamples++;
              }
              job.offTrackStreakMs = 0;
              const curT = getTargetForCp(st.nextCheckpointIndex);
              if (curT) {
                const distToT = Math.hypot(curT.x - st.px, curT.z - st.pz);
                if (distToT < job.cpMinDist) {
                  job.cpMinDist = distToT;
                  job.cpProgress = Math.max(0, job.cpStartDist - job.cpMinDist);
                }
              }
            } else {
              job.offTrackStreakMs += frameDt;
              job.offTrackMs += frameDt;
            }

            if (st.nextCheckpointIndex > job.maxCp) {
              while (job.cpTimes.length < st.nextCheckpointIndex) {
                job.cpTimes.push(st.frames);
                job.cpSpeeds.push(Math.round(st.speedKmh * 10) / 10);
              }
              job.maxCp = st.nextCheckpointIndex;
              job.lastCpFrame = st.frames;
              const nextT = getTargetForCp(st.nextCheckpointIndex);
              if (nextT) {
                const dNext = Math.hypot(nextT.x - st.px, nextT.z - st.pz);
                job.cpStartDist = dNext;
                job.cpMinDist = dNext;
                job.cpProgress = 0;
              }
              if (job.botIndex > 0 && Array.isArray(job.paceCpLimits)) {
                const limitMs = job.paceCpLimits[st.nextCheckpointIndex - 1];
                if (typeof limitMs === 'number' && st.frames > limitMs) {
                  finishJob(job, 'slow', st);
                  continue;
                }
              }
            }
            if (st.speedKmh > job.maxSpeedKmh) job.maxSpeedKmh = st.speedKmh;
            if (st.speedKmh >= 15) {
              job.speedSum += st.speedKmh;
              job.speedSamples++;
            }
            if (st.wheelContactCount > 0) job.lastWheelFrame = st.frames;
            if (st.maxImpulse > 18) {
              job.lastHeavyHitFrame = st.frames;
              job.heavyHits++;
            }
            if (st.frames - job.lastTrailFrame >= job.trailStepMs) {
              pushTrailPoint(job, st);
            }

            if (st.finishFrames !== null) {
              job.finishMs = st.finishFrames;
              finishJob(job, 'finished', st);
              continue;
            }

            const floorY = trackGeom.ready ? Math.min(-12, trackGeom.minY - 12) : -12;
            if (st.py < floorY) {
              finishJob(job, 'fell', st);
              continue;
            }
            if (trackGeom.ready && st.frames > 450) {
              const drivingOffTrackGround = st.wheelContactCount > 0 && job.lastHorizDist > 16 && job.offTrackStreakMs >= 650;
              const flewWayOutsideMap = !inTrackBounds;
              const endlessAirOffTrack = st.wheelContactCount === 0 && (st.frames - job.lastWheelFrame >= 4500) && job.lastHorizDist > 20;
              if (drivingOffTrackGround || flewWayOutsideMap || endlessAirOffTrack) {
                finishJob(job, 'oob', st);
                continue;
              }
            }

            if (st.upY < -0.25 && st.wheelContactCount === 0 && st.speedKmh < 50) {
              if (job.flippedSince < 0) job.flippedSince = st.frames;
              else if (st.frames - job.flippedSince >= 1100) {
                finishJob(job, 'flipped', st);
                continue;
              }
            } else {
              job.flippedSince = -1;
            }

            const movedFromAnchor = Math.hypot(st.px - job.anchorX, st.py - job.anchorY, st.pz - job.anchorZ);
            if (movedFromAnchor >= 1.8) {
              job.anchorX = st.px;
              job.anchorY = st.py;
              job.anchorZ = st.pz;
              job.anchorFrame = st.frames;
            }

            if (st.frames > job.launchGraceMs) {
              if (st.frames - job.anchorFrame >= job.stuckTimeoutMs && st.speedKmh < 18) {
                finishJob(job, 'crashed', st);
                continue;
              }
              if (st.speedKmh < job.stuckSpeedThreshold && (st.wheelContactCount > 0 || st.speedKmh < 4)) {
                if (job.lowSpeedSince < 0) job.lowSpeedSince = st.frames;
                const recentHit = job.lastHeavyHitFrame >= 0 && (st.frames - job.lastHeavyHitFrame < 700);
                const limit = recentHit ? Math.min(550, job.stuckTimeoutMs) : job.stuckTimeoutMs;
                if (st.frames - job.lowSpeedSince >= limit) {
                  finishJob(job, 'crashed', st);
                  continue;
                }
              } else {
                job.lowSpeedSince = -1;
              }
            }

            if (st.frames >= job.targetFrames) {
              finishJob(job, 'horizon', st);
            }
          }
        }

        self.postMessage = function (data, transfer) {
          if (data && data.messageType === 10 && Array.isArray(data.carStateBuffers)) {
            handleUpdateBuffers(data.carStateBuffers);
            return;
          }
          return __origPostMessage(data, transfer);
        };

        function applyNnInit(initPayload) {
          if (!initPayload || typeof __realOnMessage !== 'function') return;
          __realOnMessage({
            data: {
              messageType: 0,
              version: initPayload.version,
              isRealtime: true,
              trackParts: initPayload.trackParts,
              carCollisionShapeVertices: initPayload.carCollisionShapeVertices,
              carMassOffset: initPayload.carMassOffset,
            },
          });
          __origPostMessage({ __ptNnReady: true });
        }

        function startNnBatch(d) {
          if (d.trackPayload) currentTrackPayload = d.trackPayload;
          const tp = currentTrackPayload;
          if (!tp || typeof __realOnMessage !== 'function') {
            __origPostMessage({ __ptNnError: 'Geen trackPayload of NN worker-handler beschikbaar' });
            return;
          }
          const cfg = d.crashConfig || {};
          const targetFrames = Math.max(1000, Math.floor(d.targetFrames || 8000));
          const trailStepMs = Math.max(20, Math.floor(cfg.trailStepMs || 33));

          for (const j of d.jobs) {
            const wArr = j.weights instanceof Float32Array ? j.weights : new Float32Array(j.weights);
            activeJobs.set(j.carId, {
              batchId: d.batchId,
              botIndex: j.botIndex,
              carId: j.carId,
              weights: wArr,
              targetFrames,
              trailStepMs,
              launchGraceMs: cfg.launchGraceMs ?? 1500,
              stuckTimeoutMs: cfg.stuckTimeoutMs ?? 1100,
              stuckSpeedThreshold: cfg.stuckSpeedThreshold ?? 10,
              paceCpLimits: Array.isArray(cfg.paceCpLimits) ? cfg.paceCpLimits : null,
              hasStart: false,
              startX: 0, startY: 0, startZ: 0,
              prevX: 0, prevY: 0, prevZ: 0,
              velPrevX: 0, velPrevY: 0, velPrevZ: 0, velPrevFrame: 0,
              lastX: 0, lastY: 0, lastZ: 0,
              velX: 0, velY: 0, velZ: 0,
              prevYaw: 0, hasPrevYaw: false, yawRate: 0,
              lastHorizDist: 0, lastNearestY: 0, lastTrackCheckFrame: -999,
              offTrackStreakMs: 0, offTrackMs: 0,
              onTrackDist: 0, onTrackSpeedSum: 0, onTrackSpeedSamples: 0,
              cpStartDist: 0, cpMinDist: 99999, cpProgress: 0,
              anchorX: 0, anchorY: 0, anchorZ: 0,
              anchorFrame: 0,
              lastWheelFrame: 0,
              lastHeavyHitFrame: -1,
              flippedSince: -1,
              lowSpeedSince: -1,
              heavyHits: 0,
              totalDist3d: 0,
              maxCp: 0,
              cpTimes: [],
              cpSpeeds: [],
              lastCpFrame: 0,
              maxSpeedKmh: 0,
              speedSum: 0,
              speedSamples: 0,
              finishMs: null,
              lastFrame: 0,
              lastTrailFrame: -999,
              latestSt: null,
              sentBits: 1,
              lastRecBits: -1,
              recordedTransitions: [],
              trail: [],
            });

            __realOnMessage({
              data: {
                messageType: 3,
                carId: j.carId,
                trackData: tp.trackData,
                mountainVertices: tp.mountainVertices,
                mountainOffset: tp.mountainOffset,
                carRecording: null,
              },
            });
            // Begin op t=0 met gas (wordt na 30ms direct overgenomen door het Neurale Netwerk)
            __realOnMessage({
              data: {
                messageType: 6,
                carId: j.carId,
                up: true,
                right: false,
                down: false,
                left: false,
                reset: false,
              },
            });
            __realOnMessage({
              data: {
                messageType: 5,
                carId: j.carId,
                targetSimulationTimeFrames: null,
              },
            });
          }
          __kickPump();
        }

        function onSimFullyReady() {
          if (__simFullyReady) return;
          __simFullyReady = true;
          if (__pendingInit) {
            const initData = __pendingInit;
            __pendingInit = null;
            applyNnInit(initData);
          }
          while (__pendingBatches.length > 0) {
            const batch = __pendingBatches.shift();
            startNnBatch(batch);
          }
        }

        function handleHostCommand(e) {
          const d = e.data;
          if (!d) return;

          if (d.__ptNnInit) {
            if (__simFullyReady) {
              applyNnInit(d.initPayload);
            } else {
              __pendingInit = d.initPayload;
            }
            return;
          }

          if (d.__ptNnCancel) {
            __pendingBatches.length = 0;
            for (const carId of activeJobs.keys()) {
              try {
                if (__simFullyReady && typeof __realOnMessage === 'function') {
                  __realOnMessage({ data: { messageType: 4, carId } });
                }
              } catch (_) {}
            }
            activeJobs.clear();
            return;
          }

          if (d.__ptNnRunBatch) {
            if (d.trackPayload) currentTrackPayload = d.trackPayload;
            if (__simFullyReady && __simStepFn) {
              startNnBatch(d);
            } else {
              __pendingBatches.push(d);
            }
            return;
          }

          if (__simFullyReady && typeof __realOnMessage === 'function') {
            __realOnMessage(e);
          }
        }

        if (__origOnMessageDesc && __origOnMessageDesc.set) {
          __origOnMessageDesc.set.call(self, handleHostCommand);
          Object.defineProperty(self, 'onmessage', {
            configurable: true,
            get() { return __realOnMessage; },
            set(fn) {
              __realOnMessage = fn;
              __onMsgSetCount++;
              // 1e keer = $o-wachtrij, 2e keer = echte r-handler vlak voor 'let a = performance.now(), o = 0'
              if (__onMsgSetCount >= 2 && !__simFullyReady) {
                __origSetTimeout(onSimFullyReady, 0);
              }
            },
          });
        } else {
          self.addEventListener('message', handleHostCommand);
        }

        self.addEventListener('error', function (ev) {
          try { __origPostMessage({ __ptNnError: 'Worker error: ' + (ev.message || ev.error || 'onbekend') }); } catch (_) {}
        });
        self.addEventListener('unhandledrejection', function (ev) {
          try { __origPostMessage({ __ptNnError: 'Worker rejection: ' + String(ev.reason || 'onbekend') }); } catch (_) {}
        });

        __origImportScripts(__ptBaseUrl);
      })();
    `;
  }

  // =========================================================================
  // 3. LOCAL HEADLESS WORKER POOL (DRAAIT IN HET GAME-FRAME)
  // =========================================================================
  const workers = []; // [{ worker, blobUrl, ready, trackHashSent }] (1000Hz replay pool)
  const nnWorkers = []; // [{ worker, blobUrl, ready, trackHashSent }] (Closed-loop NN pool)
  let activeBatch = null;
  let nextBatchId = 1;
  let nextCarId = 10000;

  function destroyPool() {
    if (activeBatch) {
      activeBatch.cancelled = true;
      activeBatch.reject?.(new Error('Pool gestopt'));
      activeBatch = null;
    }
    for (const entry of workers) {
      try { entry.worker.terminate(); } catch (_) {}
      try { URL.revokeObjectURL(entry.blobUrl); } catch (_) {}
    }
    workers.length = 0;
    for (const entry of nnWorkers) {
      try { entry.worker.terminate(); } catch (_) {}
      try { URL.revokeObjectURL(entry.blobUrl); } catch (_) {}
    }
    nnWorkers.length = 0;
  }

  function cancelCurrentBatch() {
    if (activeBatch) {
      activeBatch.cancelled = true;
      const rej = activeBatch.reject;
      activeBatch = null;
      if (rej) rej(new Error('Batch geannuleerd'));
    }
    for (const entry of workers) {
      try { entry.worker.postMessage({ __ptHeadlessCancel: true }); } catch (_) {}
    }
    for (const entry of nnWorkers) {
      try { entry.worker.postMessage({ __ptNnCancel: true }); } catch (_) {}
    }
  }

  function ensureWorkers(desiredCount) {
    const maxHw = Math.max(4, Math.min(24, navigator.hardwareConcurrency || 8));
    const count = Math.max(1, Math.min(maxHw, desiredCount || 4));
    if (!simCapture.workerUrl || !simCapture.initPayload) {
      throw new Error('PolyTrack physics-engine is nog niet geladen. Start eerst een track.');
    }

    while (workers.length > count) {
      const removed = workers.pop();
      try { removed.worker.terminate(); } catch (_) {}
      try { URL.revokeObjectURL(removed.blobUrl); } catch (_) {}
    }

    const shimCode = buildHeadlessWorkerShim(simCapture.workerUrl);

    while (workers.length < count) {
      const blob = new Blob([shimCode], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      const worker = new orig.Worker(blobUrl);
      const entry = { worker, blobUrl, ready: false, trackHashSent: '' };

      worker.addEventListener('message', (e) => {
        const d = e.data;
        if (!d) return;
        if (d.__ptHeadlessReady) {
          entry.ready = true;
          return;
        }
        if (d.__ptHeadlessBotDone && activeBatch && d.batchId === activeBatch.batchId) {
          handleLocalBotResult(d.botIndex, d.summary, d.trail);
        } else if (d.__ptHeadlessError) {
          console.error('[PolyTrack AI Pool] Worker error:', d.__ptHeadlessError);
        }
      });

      worker.addEventListener('error', (err) => {
        console.error('[PolyTrack AI Pool] Worker runtime error:', err);
      });

      worker.postMessage({
        __ptHeadlessInit: true,
        initPayload: simCapture.initPayload,
      });
      workers.push(entry);
    }

    return workers;
  }

  function handleLocalBotResult(botIndex, summary, trail) {
    if (!activeBatch || activeBatch.cancelled) return;
    const b = activeBatch;
    b.results[botIndex] = summary;
    b.trails[botIndex] = trail;
    b.doneCount++;

    if (typeof b.onProgress === 'function') {
      try {
        b.onProgress(botIndex, summary, b.doneCount, b.totalCount);
      } catch (_) {}
    }

    if (b.doneCount >= b.totalCount) {
      const resolve = b.resolve;
      const results = b.results;
      const trails = b.trails;
      activeBatch = null;

      // Geef de 3D-trails direct door aan de lokale 3D Swarm Renderer op dit enkele 3D-canvas (behalve bij losse reference-eval)
      if (!b.skipSwarmUpdate && ns.swarm3d && typeof ns.swarm3d.setGenerationTrails === 'function') {
        ns.swarm3d.setGenerationTrails({
          generation: b.generation,
          results,
          trails,
        });
      }

      resolve({ results, trackHash: simCapture.trackHash });
    }
  }

  async function evaluateLocally(opts) {
    if (!simCapture.workerUrl || !simCapture.initPayload || !simCapture.trackPayload) {
      throw new Error('Start eerst een track in PolyTrack zodat de baan-fysica is geladen.');
    }

    cancelCurrentBatch();

    const maxHw = Math.max(4, Math.min(24, navigator.hardwareConcurrency || 8));
    const workerCount = Math.max(1, Math.min(maxHw, opts.workerCount || 4));
    const pool = ensureWorkers(workerCount);
    const recordings = opts.recordings; // string[]
    const targetFrames = Math.max(1000, Math.floor(opts.targetFrames || 6000));
    const crashConfig = opts.crashConfig || {};
    const batchId = nextBatchId++;

    return new Promise((resolve, reject) => {
      activeBatch = {
        batchId,
        generation: opts.generation || 1,
        skipSwarmUpdate: Boolean(opts.skipSwarmUpdate),
        totalCount: recordings.length,
        doneCount: 0,
        results: new Array(recordings.length),
        trails: new Array(recordings.length),
        cancelled: false,
        onProgress: opts.onProgress || null,
        resolve,
        reject,
      };

      // Verdeel de bots evenredig over alle headless WASM workers
      const buckets = Array.from({ length: pool.length }, () => []);
      for (let i = 0; i < recordings.length; i++) {
        buckets[i % pool.length].push({
          botIndex: i,
          carId: nextCarId++,
          carRecording: recordings[i],
        });
      }

      for (let wIdx = 0; wIdx < pool.length; wIdx++) {
        const jobs = buckets[wIdx];
        if (jobs.length === 0) continue;
        const entry = pool[wIdx];
        const needTrack = entry.trackHashSent !== simCapture.trackHash;
        entry.worker.postMessage({
          __ptHeadlessRunBatch: true,
          batchId,
          trackPayload: needTrack ? simCapture.trackPayload : null,
          targetFrames,
          crashConfig,
          jobs,
        });
        entry.trackHashSent = simCapture.trackHash;
      }
    });
  }

  function ensureNnWorkers(desiredCount) {
    const maxHw = Math.max(4, Math.min(24, navigator.hardwareConcurrency || 8));
    const count = Math.max(1, Math.min(maxHw, desiredCount || 4));
    if (!simCapture.workerUrl || !simCapture.initPayload) {
      throw new Error('PolyTrack physics-engine is nog niet geladen. Start eerst een track.');
    }

    while (nnWorkers.length > count) {
      const removed = nnWorkers.pop();
      try { removed.worker.terminate(); } catch (_) {}
      try { URL.revokeObjectURL(removed.blobUrl); } catch (_) {}
    }

    const shimCode = buildNnWorkerShim(simCapture.workerUrl);

    while (nnWorkers.length < count) {
      const blob = new Blob([shimCode], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      const worker = new orig.Worker(blobUrl);
      const entry = { worker, blobUrl, ready: false, trackHashSent: '' };

      worker.addEventListener('message', (e) => {
        const d = e.data;
        if (!d) return;
        if (d.__ptNnReady) {
          entry.ready = true;
          return;
        }
        if (d.__ptNnBotDone && activeBatch && d.batchId === activeBatch.batchId) {
          handleLocalBotResult(d.botIndex, d.summary, d.trail);
        } else if (d.__ptNnError) {
          console.error('[PolyTrack NN Pool] Worker error:', d.__ptNnError);
          if (activeBatch && !activeBatch.cancelled) {
            const rej = activeBatch.reject;
            activeBatch.cancelled = true;
            activeBatch = null;
            if (rej) rej(new Error(String(d.__ptNnError)));
          }
        }
      });

      worker.addEventListener('error', (err) => {
        console.error('[PolyTrack NN Pool] Worker runtime error:', err);
        if (activeBatch && !activeBatch.cancelled) {
          const rej = activeBatch.reject;
          activeBatch.cancelled = true;
          activeBatch = null;
          if (rej) rej(new Error('NN worker fout: ' + (err?.message || 'onbekend')));
        }
      });

      worker.postMessage({
        __ptNnInit: true,
        initPayload: simCapture.initPayload,
      });
      nnWorkers.push(entry);
    }

    return nnWorkers;
  }

  async function evaluateNnLocally(opts) {
    if (!simCapture.workerUrl || !simCapture.initPayload || !simCapture.trackPayload) {
      throw new Error('Start eerst een track in PolyTrack zodat de baan-fysica is geladen.');
    }

    cancelCurrentBatch();

    const maxHw = Math.max(4, Math.min(24, navigator.hardwareConcurrency || 8));
    const workerCount = Math.max(1, Math.min(maxHw, opts.workerCount || 4));
    const pool = ensureNnWorkers(workerCount);
    const weightVectors = opts.weightVectors; // Float32Array[] | number[][]
    const targetFrames = Math.max(1000, Math.floor(opts.targetFrames || 8000));
    const crashConfig = opts.crashConfig || {};
    const batchId = nextBatchId++;

    return new Promise((resolve, reject) => {
      activeBatch = {
        batchId,
        generation: opts.generation || 1,
        skipSwarmUpdate: Boolean(opts.skipSwarmUpdate),
        totalCount: weightVectors.length,
        doneCount: 0,
        results: new Array(weightVectors.length),
        trails: new Array(weightVectors.length),
        cancelled: false,
        onProgress: opts.onProgress || null,
        resolve,
        reject,
      };

      const buckets = Array.from({ length: pool.length }, () => []);
      for (let i = 0; i < weightVectors.length; i++) {
        buckets[i % pool.length].push({
          botIndex: i,
          carId: nextCarId++,
          weights: weightVectors[i] instanceof Float32Array ? weightVectors[i] : new Float32Array(weightVectors[i]),
        });
      }

      for (let wIdx = 0; wIdx < pool.length; wIdx++) {
        const jobs = buckets[wIdx];
        if (jobs.length === 0) continue;
        const entry = pool[wIdx];
        const needTrack = entry.trackHashSent !== simCapture.trackHash;
        entry.worker.postMessage({
          __ptNnRunBatch: true,
          batchId,
          trackPayload: needTrack ? simCapture.trackPayload : null,
          targetFrames,
          crashConfig,
          jobs,
        });
        entry.trackHashSent = simCapture.trackHash;
      }
    });
  }

  // Volledig geïsoleerde 1-shot referentie-worker voor de Heatmap Ghost & NN Imitation Sampling (onderbreekt NOOIT de lopende AI-training!)
  function evaluateReferenceLocally(carRecording, targetFrames = 120000, extraOpts = {}) {
    if (!simCapture.workerUrl || !simCapture.initPayload || !simCapture.trackPayload) {
      return Promise.reject(new Error('Start eerst een track in PolyTrack zodat de baan-fysica is geladen.'));
    }

    return new Promise((resolve, reject) => {
      const shimCode = buildHeadlessWorkerShim(simCapture.workerUrl);
      const blob = new Blob([shimCode], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      const refWorker = new orig.Worker(blobUrl);
      const refBatchId = 900000 + nextBatchId++;
      let settled = false;

      const cleanup = () => {
        try { refWorker.terminate(); } catch (_) {}
        try { URL.revokeObjectURL(blobUrl); } catch (_) {}
      };

      const timeout = orig.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Referentie-ghost simulatie time-out'));
      }, 20000);

      refWorker.addEventListener('message', (e) => {
        const d = e.data;
        if (!d || settled) return;
        if (d.__ptHeadlessBotDone && d.batchId === refBatchId) {
          settled = true;
          orig.clearTimeout(timeout);
          cleanup();
          resolve(d.summary || null);
        } else if (d.__ptHeadlessError) {
          settled = true;
          orig.clearTimeout(timeout);
          cleanup();
          reject(new Error(d.__ptHeadlessError));
        }
      });

      refWorker.addEventListener('error', (err) => {
        if (settled) return;
        settled = true;
        orig.clearTimeout(timeout);
        cleanup();
        reject(new Error(err?.message || 'Referentie-worker fout'));
      });

      refWorker.postMessage({
        __ptHeadlessInit: true,
        initPayload: simCapture.initPayload,
      });

      refWorker.postMessage({
        __ptHeadlessRunBatch: true,
        batchId: refBatchId,
        trackPayload: simCapture.trackPayload,
        targetFrames: Math.max(2000, Math.floor(targetFrames || 120000)),
        crashConfig: {
          launchGraceMs: 2500,
          stuckTimeoutMs: 2500,
          stuckSpeedThreshold: 4,
          trailStepMs: 33,
          includePath3d: true,
          ignoreOob: true,
          collectImitation: Boolean(extraOpts.collectImitation),
        },
        jobs: [{ botIndex: 0, carId: nextCarId++, carRecording }],
      });
    });
  }

  // =========================================================================
  // 4. CROSS-IFRAME RPC BRIDGE (ALS TOP FRAME != GAME IFRAME)
  // =========================================================================
  let remotePending = null; // { rpcId, onProgress, resolve, reject }
  const pendingRefRpcs = new Map(); // rpcId -> { resolve, reject } (volledig los van training-batch!)
  let nextRpcId = 1;
  let knownGameWindow = null;

  // Onthoud de exacte iframe die PolyTrack simMeta stuurt (voorkomt verkeerde ad-iframes)
  if (isTopFrame) {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.__agTasSync && (d.action === 'simMeta' || d.action === 'telemetry') && e.source && e.source !== window) {
        knownGameWindow = e.source;
      }
    });
  }

  function findGameIframeWindow() {
    if (knownGameWindow) {
      try {
        if (!knownGameWindow.closed) return knownGameWindow;
      } catch (_) {}
      knownGameWindow = null;
    }
    const frames = document.querySelectorAll('iframe');
    for (const iframe of frames) {
      try {
        const src = iframe.src || '';
        if (/polytrack|kodub/i.test(src) && iframe.contentWindow) {
          return iframe.contentWindow;
        }
      } catch (_) {}
    }
    for (const iframe of frames) {
      try {
        if (iframe.contentWindow) return iframe.contentWindow;
      } catch (_) {}
    }
    return null;
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || !d.__agPoolRpc) return;

    // Game iframe ontvangt opdrachten van top frame
    if (!isTopFrame) {
      if (d.action === 'evaluateBatch') {
        const rpcId = d.rpcId;
        evaluateLocally({
          ...d.payload,
          onProgress: (botIndex, summary, doneCount, totalCount) => {
            try {
              window.top.postMessage(
                {
                  __agPoolRpc: true,
                  action: 'botProgress',
                  rpcId,
                  botIndex,
                  summary,
                  doneCount,
                  totalCount,
                },
                '*'
              );
            } catch (_) {}
          },
        }).then(
          (res) => {
            try {
              window.top.postMessage(
                { __agPoolRpc: true, action: 'batchDone', rpcId, result: res },
                '*'
              );
            } catch (_) {}
          },
          (err) => {
            try {
              window.top.postMessage(
                { __agPoolRpc: true, action: 'batchError', rpcId, error: String(err?.message || err) },
                '*'
              );
            } catch (_) {}
          }
        );
      } else if (d.action === 'evaluateNnBatch') {
        const rpcId = d.rpcId;
        evaluateNnLocally({
          ...d.payload,
          onProgress: (botIndex, summary, doneCount, totalCount) => {
            try {
              window.top.postMessage(
                {
                  __agPoolRpc: true,
                  action: 'botProgress',
                  rpcId,
                  botIndex,
                  summary,
                  doneCount,
                  totalCount,
                },
                '*'
              );
            } catch (_) {}
          },
        }).then(
          (res) => {
            try {
              window.top.postMessage(
                { __agPoolRpc: true, action: 'batchDone', rpcId, result: res },
                '*'
              );
            } catch (_) {}
          },
          (err) => {
            try {
              window.top.postMessage(
                { __agPoolRpc: true, action: 'batchError', rpcId, error: String(err?.message || err) },
                '*'
              );
            } catch (_) {}
          }
        );
      } else if (d.action === 'evaluateReference') {
        const rpcId = d.rpcId;
        evaluateReferenceLocally(d.payload?.carRecording, d.payload?.targetFrames, d.payload?.extraOpts || {}).then(
          (summary) => {
            try {
              window.top.postMessage(
                { __agPoolRpc: true, action: 'refDone', rpcId, summary },
                '*'
              );
            } catch (_) {}
          },
          (err) => {
            try {
              window.top.postMessage(
                { __agPoolRpc: true, action: 'refError', rpcId, error: String(err?.message || err) },
                '*'
              );
            } catch (_) {}
          }
        );
      } else if (d.action === 'cancelBatch') {
        cancelCurrentBatch();
      } else if (d.action === 'destroyPool') {
        destroyPool();
      } else if (d.action === 'swarmCmd' && ns.swarm3d) {
        ns.swarm3d.handleCommand(d.payload);
      }
      return;
    }

    // Top frame ontvangt antwoorden van game iframe
    if (isTopFrame) {
      if (pendingRefRpcs.has(d.rpcId)) {
        const entry = pendingRefRpcs.get(d.rpcId);
        pendingRefRpcs.delete(d.rpcId);
        if (d.action === 'refDone') entry.resolve(d.summary);
        else entry.reject(new Error(d.error || 'Referentie evaluatie fout'));
        return;
      }
      if (remotePending && d.rpcId === remotePending.rpcId) {
        if (d.action === 'botProgress') {
          if (typeof remotePending.onProgress === 'function') {
            try {
              remotePending.onProgress(d.botIndex, d.summary, d.doneCount, d.totalCount);
            } catch (_) {}
          }
        } else if (d.action === 'batchDone') {
          const res = remotePending.resolve;
          remotePending = null;
          res(d.result);
        } else if (d.action === 'batchError') {
          const rej = remotePending.reject;
          remotePending = null;
          rej(new Error(d.error || 'Remote evaluation error'));
        }
      }
    }
  });

  function hasLocalSim() {
    return Boolean(simCapture.workerUrl && simCapture.initPayload && simCapture.trackPayload);
  }

  async function evaluateGeneration(opts) {
    // Encodeer alle genoom-recordings in top/huidige frame (snel & async via CompressionStream)
    const recordings = await Promise.all(
      opts.genomes.map((g) =>
        g.rawTransitions && g.rawTransitions.length > 0
          ? encodeTransitionsToRecording(g.rawTransitions)
          : encodeGenomeToRecording(g.genes, opts.stepMs)
      )
    );

    if (hasLocalSim()) {
      return evaluateLocally({
        generation: opts.generation,
        workerCount: opts.workerCount,
        targetFrames: opts.targetFrames,
        crashConfig: opts.crashConfig,
        recordings,
        onProgress: opts.onProgress,
      });
    }

    // Anders: game draait in een iframe (bijv. polytrack-game.com) -> stuur via RPC
    const targetWin = findGameIframeWindow();
    if (!targetWin) {
      throw new Error('Start eerst een track in PolyTrack zodat de game geladen is.');
    }

    if (remotePending) {
      remotePending.reject(new Error('Vorige batch vervangen'));
      remotePending = null;
    }

    const rpcId = nextRpcId++;
    return new Promise((resolve, reject) => {
      remotePending = { rpcId, onProgress: opts.onProgress, resolve, reject };
      targetWin.postMessage(
        {
          __agPoolRpc: true,
          action: 'evaluateBatch',
          rpcId,
          payload: {
            generation: opts.generation,
            workerCount: opts.workerCount,
            targetFrames: opts.targetFrames,
            crashConfig: opts.crashConfig,
            recordings,
          },
        },
        '*'
      );
    });
  }

  async function evaluateNnGeneration(opts) {
    const weightVectors = opts.weightVectors;
    if (hasLocalSim()) {
      return evaluateNnLocally({
        generation: opts.generation,
        workerCount: opts.workerCount,
        targetFrames: opts.targetFrames,
        crashConfig: opts.crashConfig,
        weightVectors,
        onProgress: opts.onProgress,
      });
    }

    const targetWin = findGameIframeWindow();
    if (!targetWin) {
      throw new Error('Start eerst een track in PolyTrack zodat de game geladen is.');
    }

    if (remotePending) {
      remotePending.reject(new Error('Vorige batch vervangen'));
      remotePending = null;
    }

    const rpcId = nextRpcId++;
    return new Promise((resolve, reject) => {
      remotePending = { rpcId, onProgress: opts.onProgress, resolve, reject };
      targetWin.postMessage(
        {
          __agPoolRpc: true,
          action: 'evaluateNnBatch',
          rpcId,
          payload: {
            generation: opts.generation,
            workerCount: opts.workerCount,
            targetFrames: opts.targetFrames,
            crashConfig: opts.crashConfig,
            weightVectors,
          },
        },
        '*'
      );
    });
  }

  async function evaluateReferenceRecording(carRecording, targetFrames = 120000, extraOpts = {}) {
    if (!carRecording || typeof carRecording !== 'string') {
      throw new Error('Ongeldige recording voor referentie-ghost.');
    }

    if (hasLocalSim()) {
      return evaluateReferenceLocally(carRecording, targetFrames, extraOpts);
    }

    const targetWin = findGameIframeWindow();
    if (!targetWin) {
      throw new Error('Start eerst een track in PolyTrack zodat de game geladen is.');
    }

    const rpcId = nextRpcId++;
    return new Promise((resolve, reject) => {
      pendingRefRpcs.set(rpcId, { resolve, reject });
      targetWin.postMessage(
        { __agPoolRpc: true, action: 'evaluateReference', rpcId, payload: { carRecording, targetFrames, extraOpts } },
        '*'
      );
    });
  }

  async function collectImitationSamples(carRecording, targetFrames = 120000) {
    const summary = await evaluateReferenceRecording(carRecording, targetFrames, { collectImitation: true });
    return {
      summary,
      samples: Array.isArray(summary?.imitationSamples) ? summary.imitationSamples : [],
    };
  }

  function cancelAll() {
    if (hasLocalSim()) {
      cancelCurrentBatch();
    } else {
      if (remotePending) {
        remotePending.reject(new Error('Geannuleerd'));
        remotePending = null;
      }
      const targetWin = findGameIframeWindow();
      try {
        targetWin?.postMessage({ __agPoolRpc: true, action: 'cancelBatch' }, '*');
      } catch (_) {}
    }
  }

  function sendSwarmCommand(payload) {
    if (ns.swarm3d && (hasLocalSim() || !findGameIframeWindow())) {
      ns.swarm3d.handleCommand(payload);
    } else {
      const targetWin = findGameIframeWindow();
      try {
        targetWin?.postMessage({ __agPoolRpc: true, action: 'swarmCmd', payload }, '*');
      } catch (_) {}
    }
  }

  ns.physicsPoolInitialized = true;
  ns.physicsPool = {
    encodeGenomeToRecording,
    encodeTransitionsToRecording,
    hasLocalSim,
    evaluateGeneration,
    evaluateNnGeneration,
    evaluateReferenceRecording,
    collectImitationSamples,
    cancelAll,
    destroyPool,
    sendSwarmCommand,
  };
})();
