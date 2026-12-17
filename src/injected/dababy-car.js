(function () {
  'use strict';

  const ns = window.__TASAntigravity;
  if (!ns || ns.dababyInitialized) return;

  const { orig, isTopFrame, cameraState, simCapture } = ns;

  // =========================================================================
  // TAS ANTIGRAVITY — ECHTE 3D WEBGL DABABY CONVERTIBLE MOD ("LESS GOOO!!")
  // - Echte 3D .OBJ mesh (assets/dababy-car.obj, 624 triangles) + echte
  //   DaBaby gezicht-texture (assets/dababy-tex.jpg) op hardware WebGL canvas!
  // - 4 echte 3D draaiende wielen met 24K gouden velgen!
  // - Echte "LESS GOOO!!" MP3 sound effect (assets/dababy-less-gooo.mp3)!
  // - 1:1 uitgelijnd op PolyTrack's eigen 3D camera (viewMatrix/projMatrix)
  //   en live auto-positie + quaternion (zit direct OP de PolyTrack auto)!
  // - 100% Cross-Iframe Sync (polytrack-game.com iframe <-> top-frame menu)
  // =========================================================================
  const STORAGE_KEY = 'ag_dababy_mod_v4';

  const STYLES = {
    classic: { name: 'Echte DaBaby Texture', tint: [1.0, 1.0, 1.0], rim: [0.98, 0.80, 0.12], trim: '#fbbf24', hypeCol: '#fde047' },
    gold:    { name: '24K Gold DaBaby',      tint: [1.18, 0.96, 0.42], rim: [1.0, 0.95, 0.65], trim: '#fef08a', hypeCol: '#fef08a' },
    cyber:   { name: 'Cyber Antigravity',    tint: [0.68, 0.95, 1.25], rim: [0.0, 0.94, 1.0],  trim: '#00f0ff', hypeCol: '#00f0ff' },
  };

  const state = {
    enabled: false,
    applyToAiBest: true,
    style: 'classic',
    scale: 1.15,
    yOffset: 0.35,       // Hoogte op de PolyTrack auto (0.35 = strak op het dak/chassis)
    flip180: false,      // Optioneel 180 graden draaien
    autoForwardSign: -1, // Automatisch gekalibreerd uit rijrichting (standaard -Z = voorkant in PolyTrack)
    sfxEnabled: true,
    wheelSpinRad: 0,
    lastHypeAt: 0,
    hypeCount: 0,
    meshReady: false,
    triangleCount: 0,
    texReady: false,
    audioReady: false,
    liveKeys: { up: false, down: false, left: false, right: false, space: false },
    playable: {
      active: false,
      x: 0,
      z: 0,
      vx: 0,
      vz: 0,
      yaw: 0.45,
      speed: 0,
      steerAngle: 0,
      drifting: false,
      boosting: false,
    },
  };

  const listeners = new Set();
  let lastCarPos = null;
  let lastLiveFinished = false;

  // =========================================================================
  // 1. ECHTE "LESS GOOO!!" MP3 AUDIO ENGINE (assets/dababy-less-gooo.mp3)
  // =========================================================================
  let audioCtx = null;
  let decodedMp3Buf = null;
  let audioDecoding = false;
  const htmlAudioPool = [];

  function initRealAudio() {
    const sfxUrl = ns.dababyAssets?.sfxDataUrl;
    if (!sfxUrl) return;
    if (htmlAudioPool.length === 0) {
      for (let i = 0; i < 3; i++) {
        try {
          const a = new Audio(sfxUrl);
          a.preload = 'auto';
          a.volume = 0.85;
          htmlAudioPool.push(a);
        } catch (_) {}
      }
      state.audioReady = htmlAudioPool.length > 0;
    }
    if (!decodedMp3Buf && !audioDecoding) {
      audioDecoding = true;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          if (!audioCtx) audioCtx = new AC();
          // Decodeer base64 MP3 rechtstreeks naar Web Audio buffer (0ms latency!)
          const b64 = sfxUrl.split(',')[1];
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          audioCtx.decodeAudioData(bytes.buffer.slice(0)).then((buf) => {
            decodedMp3Buf = buf;
            state.audioReady = true;
          }).catch(() => { audioDecoding = false; });
        }
      } catch (_) {
        audioDecoding = false;
      }
    }
  }

  function playRealLessGooo(volume = 0.88) {
    state.hypeCount++;
    if (!state.sfxEnabled) return false;
    initRealAudio();

    // 1. Voorkeur: Web Audio decoded buffer (instant, mag overlappen!)
    if (decodedMp3Buf && audioCtx) {
      try {
        if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
        const src = audioCtx.createBufferSource();
        const gain = audioCtx.createGain();
        src.buffer = decodedMp3Buf;
        gain.gain.value = volume;
        src.connect(gain);
        gain.connect(audioCtx.destination);
        src.start(0);
        return true;
      } catch (_) {}
    }

    // 2. Fallback: HTMLAudioElement pool
    for (const a of htmlAudioPool) {
      try {
        if (a.paused || a.ended) {
          a.currentTime = 0;
          a.volume = volume;
          a.play().catch(() => {});
          return true;
        }
      } catch (_) {}
    }
    if (htmlAudioPool[0]) {
      try {
        htmlAudioPool[0].currentTime = 0;
        htmlAudioPool[0].volume = volume;
        htmlAudioPool[0].play().catch(() => {});
        return true;
      } catch (_) {}
    }
    return false;
  }

  // =========================================================================
  // 2. OBJ 3D MODEL PARSER + PLANAR DABABY FACE UV MAPPING + 3D WIELEN MESH
  // =========================================================================
  function parseObjToInterleaved(objText, isDefaultDaBaby = true) {
    const verts = [];
    const norms = [];
    const uvs = [];
    const faces = [];

    const lines = String(objText || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line[0] === '#') continue;
      if (line.startsWith('v ')) {
        const p = line.split(/\s+/);
        if (p.length >= 4) verts.push([parseFloat(p[1]), parseFloat(p[2]), parseFloat(p[3])]);
      } else if (line.startsWith('vn ')) {
        const p = line.split(/\s+/);
        if (p.length >= 4) norms.push([parseFloat(p[1]), parseFloat(p[2]), parseFloat(p[3])]);
      } else if (line.startsWith('vt ')) {
        const p = line.split(/\s+/);
        if (p.length >= 3) uvs.push([parseFloat(p[1]), parseFloat(p[2])]);
      } else if (line.startsWith('f ')) {
        const parts = line.split(/\s+/).slice(1);
        if (parts.length < 3) continue;
        const parseIdx = (tok) => {
          const seg = tok.split('/');
          const vi = parseInt(seg[0], 10);
          const ti = seg[1] ? parseInt(seg[1], 10) : 0;
          const ni = seg[2] ? parseInt(seg[2], 10) : 0;
          return [
            vi < 0 ? verts.length + vi : vi - 1,
            ti < 0 ? uvs.length + ti : ti - 1,
            ni < 0 ? norms.length + ni : ni - 1,
          ];
        };
        const v0 = parseIdx(parts[0]);
        for (let k = 1; k + 1 < parts.length; k++) {
          faces.push([v0, parseIdx(parts[k]), parseIdx(parts[k + 1])]);
        }
      }
    }

    if (verts.length === 0 || faces.length === 0) return null;

    // Bereken bounding box van de ruwe OBJ
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, minZ = 1e9, maxZ = -1e9;
    for (const v of verts) {
      if (v[0] < minX) minX = v[0]; if (v[0] > maxX) maxX = v[0];
      if (v[1] < minY) minY = v[1]; if (v[1] > maxY) maxY = v[1];
      if (v[2] < minZ) minZ = v[2]; if (v[2] > maxZ) maxZ = v[2];
    }
    const spanX = Math.max(0.001, maxX - minX);
    const spanY = Math.max(0.001, maxY - minY);
    const spanZ = Math.max(0.001, maxZ - minZ);
    const midX = (minX + maxX) * 0.5;
    const midY = (minY + maxY) * 0.5;
    const midZ = (minZ + maxZ) * 0.5;

    // Remap vertex naar PolyTrack 3D auto-coördinaten:
    // Voor dababy-car.obj: X = lengte (achterkant->neus), Y = breedte (links->rechts), Z = hoogte (kin->kruin)
    // In PolyTrack auto-lokaal: X = breedte [-0.92..+0.92], Y = hoogte [0..1.95], Z = lengte [-2.1..+2.1] (neus = +Z of -Z via autoForwardSign)
    function mapPos(v) {
      if (isDefaultDaBaby) {
        const nx = (v[0] - midX) / spanX; // -0.5 (achterhoofd) .. +0.5 (neus)
        const ny = (v[1] - midY) / spanY; // -0.5 (links) .. +0.5 (rechts)
        const nz = (v[2] - minZ) / spanZ; // 0 (onderkant) .. 1 (bovenkant)
        return [
          ny * 1.92,           // Breedte over de PolyTrack auto
          nz * 1.88,           // Hoogte vanaf chassis naar boven
          nx * 4.25,           // Lengte van achterbumper naar voorbumper (+Z = neus)
        ];
      }
      // Generieke custom .OBJ: centreer en schaal op 4.2m lengte
      const maxSpan = Math.max(spanX, spanY, spanZ);
      const s = 4.2 / maxSpan;
      return [(v[0] - midX) * s, (v[1] - minY) * s, (v[2] - midZ) * s];
    }

    // Interleaved float buffer: [px, py, pz, nx, ny, nz, u, v] (8 floats per vertex)
    const out = new Float32Array(faces.length * 3 * 8);
    let ptr = 0;

    for (let f = 0; f < faces.length; f++) {
      const tri = faces[f];
      const p0 = mapPos(verts[tri[0][0]] || [0, 0, 0]);
      const p1 = mapPos(verts[tri[1][0]] || [0, 0, 0]);
      const p2 = mapPos(verts[tri[2][0]] || [0, 0, 0]);

      // Bereken geometrische vlak-normaal (altijd betrouwbaar na as-remap!)
      const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
      const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
      let fnx = e1y * e2z - e1z * e2y;
      let fny = e1z * e2x - e1x * e2z;
      let fnz = e1x * e2y - e1y * e2x;
      const fl = Math.hypot(fnx, fny, fnz) || 1;
      fnx /= fl; fny /= fl; fnz /= fl;

      const pts = [p0, p1, p2];
      for (let k = 0; k < 3; k++) {
        const rawV = verts[tri[k][0]] || [0, 0, 0];
        const mp = pts[k];
        let u = 0.5, v = 0.5;
        if (isDefaultDaBaby) {
          // Projecteer DaBaby's echte gezicht uit assets/dababy-tex.jpg exact op de 3D-kop!
          // In dababy-tex.jpg beslaat het hoofd x=[0.08..0.88] en y=[0.01..0.77] (van boven naar beneden)
          const tx = (rawV[0] - minX) / spanX; // 0=achterhoofd .. 1=neus
          const tz = (rawV[2] - minZ) / spanZ; // 0=kin .. 1=kruin
          u = 0.075 + tx * 0.805;
          v = 0.765 - tz * 0.755;
        } else if (tri[k][1] >= 0 && uvs[tri[k][1]]) {
          u = uvs[tri[k][1]][0];
          v = 1.0 - uvs[tri[k][1]][1];
        } else {
          u = (rawV[0] - minX) / spanX;
          v = 1.0 - (rawV[1] - minY) / spanY;
        }

        out[ptr++] = mp[0]; out[ptr++] = mp[1]; out[ptr++] = mp[2];
        out[ptr++] = fnx;   out[ptr++] = fny;   out[ptr++] = fnz;
        out[ptr++] = u;     out[ptr++] = v;
      }
    }

    return { data: out, vertexCount: faces.length * 3, triangleCount: faces.length };
  }

  // Bouw een echte 3D-cilinder wiel-mesh (zwarte band + 24K gouden velg aan beide kanten)
  function buildWheelCylinderMesh(radius = 0.44, width = 0.36, segs = 18) {
    const verts = [];
    const halfW = width * 0.5;
    const pushTri = (a, b, c, n, isRim) => {
      // Gebruik u = isRim ? 1 : 0 als materiaal-flag in onze shader!
      verts.push(
        a[0], a[1], a[2], n[0], n[1], n[2], isRim ? 1 : 0, 0,
        b[0], b[1], b[2], n[0], n[1], n[2], isRim ? 1 : 0, 0,
        c[0], c[1], c[2], n[0], n[1], n[2], isRim ? 1 : 0, 0
      );
    };
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const y0 = Math.sin(a0) * radius, z0 = Math.cos(a0) * radius;
      const y1 = Math.sin(a1) * radius, z1 = Math.cos(a1) * radius;
      const midA = (a0 + a1) * 0.5;
      const ny = Math.sin(midA), nz = Math.cos(midA);

      // Loopvlak band (rubber)
      pushTri([-halfW, y0, z0], [halfW, y0, z0], [halfW, y1, z1], [0, ny, nz], false);
      pushTri([-halfW, y0, z0], [halfW, y1, z1], [-halfW, y1, z1], [0, ny, nz], false);

      // Buitenkant & binnenkant rubber + binnenste 24K gouden velg
      const rIn = radius * 0.62;
      const yi0 = Math.sin(a0) * rIn, zi0 = Math.cos(a0) * rIn;
      const yi1 = Math.sin(a1) * rIn, zi1 = Math.cos(a1) * rIn;
      for (const side of [-1, 1]) {
        const sx = side * halfW;
        const n = [side, 0, 0];
        // Rubber zijwand
        pushTri([sx, y0, z0], [sx, y1, z1], [sx, yi1, zi1], n, false);
        pushTri([sx, y0, z0], [sx, yi1, zi1], [sx, yi0, zi0], n, false);
        // Gouden velg-spaken (elke 2e sector lichter voor draai-effect!)
        pushTri([sx + side * 0.01, 0, 0], [sx + side * 0.01, yi0, zi0], [sx + side * 0.01, yi1, zi1], n, (i % 3) !== 0);
      }
    }
    return { data: new Float32Array(verts), vertexCount: verts.length / 8 };
  }

  // =========================================================================
  // 3. HARDWARE WEBGL2 / WEBGL1 3D RENDERER (MET ECHTE Z-BUFFER & VERLICHTING)
  // =========================================================================
  let glCanvas = null;
  let gl = null;
  let prog = null;
  let bodyVbo = null;
  let bodyVertCount = 0;
  let wheelVbo = null;
  let wheelVertCount = 0;
  let faceTex = null;
  let glReady = false;
  let glWasCleared = true;

  const VS_SRC = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute vec2 aUv;
    uniform mat4 uProj;
    uniform mat4 uView;
    uniform mat4 uModel;
    varying vec3 vNorm;
    varying vec2 vUv;
    void main() {
      vec4 wp = uModel * vec4(aPos, 1.0);
      vNorm = normalize(mat3(uModel) * aNorm);
      vUv = aUv;
      gl_Position = uProj * uView * wp;
    }
  `;

  const FS_SRC = `
    precision mediump float;
    uniform sampler2D uTex;
    uniform int uMode;       // 0 = Textured DaBaby OBJ, 1 = 3D Wheels
    uniform vec3 uTint;
    uniform vec3 uRimCol;
    varying vec3 vNorm;
    varying vec2 vUv;
    void main() {
      vec3 n = normalize(vNorm);
      // Twee-zijdige belichting zodat elke zijde van de 3D-kop helder & ruimtelijk oogt
      vec3 lightDir1 = normalize(vec3(0.45, 0.85, 0.35));
      vec3 lightDir2 = normalize(vec3(-0.55, 0.35, -0.75));
      float d1 = abs(dot(n, lightDir1));
      float d2 = abs(dot(n, lightDir2));
      float hemi = 0.46 + 0.54 * d1 + 0.22 * d2;

      if (uMode == 0) {
        vec4 tex = texture2D(uTex, clamp(vUv, 0.005, 0.995));
        vec3 col = tex.rgb * uTint * hemi;
        // Lichte gouden/cyan rim-highlight op randen
        col += uRimCol * pow(1.0 - abs(n.y), 3.0) * 0.14;
        gl_FragColor = vec4(col, 1.0);
      } else {
        vec3 base = vUv.x > 0.5 ? uRimCol : vec3(0.08, 0.09, 0.12);
        vec3 col = base * (0.42 + 0.72 * d1 + 0.25 * d2);
        gl_FragColor = vec4(col, 1.0);
      }
    }
  `;

  function compileShader(g, type, src) {
    const s = g.createShader(type);
    g.shaderSource(s, src);
    g.compileShader(s);
    if (!g.getShaderParameter(s, g.COMPILE_STATUS)) {
      console.error('[DaBaby 3D] Shader error:', g.getShaderInfoLog(s));
      return null;
    }
    return s;
  }

  function ensureWebGL() {
    if (glReady && glCanvas && glCanvas.isConnected) return true;
    if (!document.body) return false;
    if (!glCanvas || !glCanvas.isConnected) {
      glCanvas = document.createElement('canvas');
      glCanvas.id = 'ag-dababy-webgl-canvas';
      glCanvas.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:999989;';
      document.body.appendChild(glCanvas);
    }

    gl = glCanvas.getContext('webgl2', { alpha: true, antialias: true, depth: true, premultipliedAlpha: true })
      || glCanvas.getContext('webgl', { alpha: true, antialias: true, depth: true, premultipliedAlpha: true });
    if (!gl) return false;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VS_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FS_SRC);
    if (!vs || !fs) return false;
    prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;

    // Upload standaard DaBaby OBJ mesh
    if (ns.dababyAssets?.objText) {
      uploadObjMesh(ns.dababyAssets.objText, true);
    }

    // Upload 3D wielen mesh
    const wm = buildWheelCylinderMesh(0.45, 0.36, 18);
    wheelVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, wheelVbo);
    gl.bufferData(gl.ARRAY_BUFFER, wm.data, gl.STATIC_DRAW);
    wheelVertCount = wm.vertexCount;

    // Upload echte DaBaby JPG texture
    faceTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, faceTex);
    // Tijdelijke bruine pixel tot image klaar is
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([155, 92, 50, 255]));
    if (ns.dababyAssets?.texDataUrl) {
      const img = new Image();
      img.onload = () => {
        if (!gl || !faceTex) return;
        gl.bindTexture(gl.TEXTURE_2D, faceTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        state.texReady = true;
      };
      img.src = ns.dababyAssets.texDataUrl;
    }

    glReady = true;
    return true;
  }

  function uploadObjMesh(objText, isDefaultDaBaby = false) {
    const parsed = parseObjToInterleaved(objText, isDefaultDaBaby);
    if (!parsed) return false;
    state.triangleCount = parsed.triangleCount;
    state.meshReady = true;
    if (gl) {
      if (!bodyVbo) bodyVbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, bodyVbo);
      gl.bufferData(gl.ARRAY_BUFFER, parsed.data, gl.STATIC_DRAW);
      bodyVertCount = parsed.vertexCount;
    }
    return true;
  }

  // =========================================================================
  // 4. 4x4 MATRIX WISKUNDE (COL-MAJOR VOOR WEBGL / THREE.JS)
  // =========================================================================
  function mat4Mul(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] =
          a[0 * 4 + r] * b[c * 4 + 0] +
          a[1 * 4 + r] * b[c * 4 + 1] +
          a[2 * 4 + r] * b[c * 4 + 2] +
          a[3 * 4 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }

  function mat4FromPosQuatScale(px, py, pz, qx, qy, qz, qw, sx, sy, sz) {
    const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
    const xx = qx * x2, xy = qx * y2, xz = qx * z2;
    const yy = qy * y2, yz = qy * z2, zz = qz * z2;
    const wx = qw * x2, wy = qw * y2, wz = qw * z2;
    const m = new Float32Array(16);
    m[0] = (1 - (yy + zz)) * sx; m[1] = (xy + wz) * sx;       m[2] = (xz - wy) * sx;       m[3] = 0;
    m[4] = (xy - wz) * sy;       m[5] = (1 - (xx + zz)) * sy; m[6] = (yz + wx) * sy;       m[7] = 0;
    m[8] = (xz + wy) * sz;       m[9] = (yz - wx) * sz;       m[10] = (1 - (xx + yy)) * sz; m[11] = 0;
    m[12] = px;                  m[13] = py;                  m[14] = pz;                  m[15] = 1;
    return m;
  }

  function mat4TranslateRotX(tx, ty, tz, rx, ry) {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    // R = Ry * Rx
    const m = new Float32Array(16);
    m[0] = cy;      m[1] = 0;   m[2] = -sy;     m[3] = 0;
    m[4] = sy * sx; m[5] = cx;  m[6] = cy * sx; m[7] = 0;
    m[8] = sy * cx; m[9] = -sx; m[10] = cy * cx; m[11] = 0;
    m[12] = tx;     m[13] = ty; m[14] = tz;     m[15] = 1;
    return m;
  }

  function mat4Perspective(fovRad, aspect, near, far) {
    const f = 1 / Math.tan(fovRad * 0.5);
    const nf = 1 / (near - far);
    const m = new Float32Array(16);
    m[0] = f / aspect; m[5] = f;
    m[10] = (far + near) * nf; m[11] = -1;
    m[14] = 2 * far * near * nf;
    return m;
  }

  function mat4LookAt(ex, ey, ez, tx, ty, tz) {
    let zx = ex - tx, zy = ey - ty, zz = ez - tz;
    let l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
    let xx = zz, xy = 0, xz = -zx; // cross(up(0,1,0), z)
    l = Math.hypot(xx, xy, xz) || 1; xx /= l; xy /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    const m = new Float32Array(16);
    m[0] = xx; m[1] = yx; m[2] = zx; m[3] = 0;
    m[4] = xy; m[5] = yy; m[6] = zy; m[7] = 0;
    m[8] = xz; m[9] = yz; m[10] = zz; m[11] = 0;
    m[12] = -(xx * ex + xy * ey + xz * ez);
    m[13] = -(yx * ex + yy * ey + yz * ez);
    m[14] = -(zx * ex + zy * ey + zz * ez);
    m[15] = 1;
    return m;
  }

  function drawMeshBuffer(vbo, count, proj, view, model, mode, pal) {
    if (!vbo || count <= 0) return;
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const stride = 8 * 4;
    const locPos = gl.getAttribLocation(prog, 'aPos');
    const locNorm = gl.getAttribLocation(prog, 'aNorm');
    const locUv = gl.getAttribLocation(prog, 'aUv');
    gl.enableVertexAttribArray(locPos);
    gl.vertexAttribPointer(locPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(locNorm);
    gl.vertexAttribPointer(locNorm, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(locUv);
    gl.vertexAttribPointer(locUv, 2, gl.FLOAT, false, stride, 24);

    gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uProj'), false, proj);
    gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uView'), false, view);
    gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uModel'), false, model);
    gl.uniform1i(gl.getUniformLocation(prog, 'uMode'), mode);
    gl.uniform3fv(gl.getUniformLocation(prog, 'uTint'), pal.tint);
    gl.uniform3fv(gl.getUniformLocation(prog, 'uRimCol'), pal.rim);

    if (mode === 0 && faceTex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, faceTex);
      gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
    }
    gl.drawArrays(gl.TRIANGLES, 0, count);
  }

  function renderOneDaBaby3D(proj, view, pose, opts = {}) {
    const pal = STYLES[state.style] || STYLES.classic;
    const sc = state.scale;
    const sign = (state.flip180 ? -1 : 1) * state.autoForwardSign;
    const bounce = Math.sin(orig.perfNow() * 0.016) * (opts.speedKmh > 120 ? 0.045 : 0.015);
    const qx = pose.qx || 0, qy = pose.qy || 0, qz = pose.qz || 0, qw = pose.qw ?? 1;

    // 1. Auto-basis matrix (precies OP de PolyTrack auto!)
    const carMat = mat4FromPosQuatScale(pose.x, pose.y + bounce, pose.z, qx, qy, qz, qw, sc, sc, sc);

    // 2. Echte 3D DaBaby Hoofd-Convertible OBJ mesh (met optionele yOffset & 180° draai)
    const bodyLocal = mat4TranslateRotX(0, state.yOffset, 0, 0, sign < 0 ? Math.PI : 0);
    const bodyModel = mat4Mul(carMat, bodyLocal);
    drawMeshBuffer(bodyVbo, bodyVertCount, proj, view, bodyModel, 0, pal);

    // 3. 4 Echte 3D Draaiende Wielen op de hoeken van de auto!
    const steerRad = (opts.steer || 0) * -0.42;
    const spin = state.wheelSpinRad * sign;
    const wheels = [
      { x: -1.04, y: 0.42, z:  1.32 * sign, front: true },
      { x:  1.04, y: 0.42, z:  1.32 * sign, front: true },
      { x: -1.08, y: 0.42, z: -1.32 * sign, front: false },
      { x:  1.08, y: 0.42, z: -1.32 * sign, front: false },
    ];
    for (const wh of wheels) {
      const wm = mat4Mul(carMat, mat4TranslateRotX(wh.x, wh.y, wh.z, spin, wh.front ? steerRad : 0));
      drawMeshBuffer(wheelVbo, wheelVertCount, proj, view, wm, 1, pal);
    }
  }

  // =========================================================================
  // 5. LIVE WEBGL 3D RENDER-LOOP (SYNCED 1:1 MET POLYTRACK'S EIGEN CAMERA!)
  // =========================================================================
  function findGameCanvas() {
    if (cameraState?.canvas && cameraState.canvas.isConnected) return cameraState.canvas;
    const byId = document.getElementById('screen');
    if (byId && byId.tagName === 'CANVAS') return byId;
    const all = document.querySelectorAll('canvas');
    for (const c of all) {
      if (c.id === 'ag-dababy-webgl-canvas' || c.id === 'ag-swarm-3d-canvas' || c.id === 'bg-stage' || c.closest('#ag-tas-root')) continue;
      const r = c.getBoundingClientRect();
      if (r.width >= 300 && r.height >= 200) return c;
    }
    return null;
  }

  function syncGlCanvasRect(targetEl) {
    const rect = targetEl
      ? targetEl.getBoundingClientRect()
      : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(1, Math.round(rect.width));
    const cssH = Math.max(1, Math.round(rect.height));
    glCanvas.style.left = `${rect.left}px`;
    glCanvas.style.top = `${rect.top}px`;
    glCanvas.style.width = `${cssW}px`;
    glCanvas.style.height = `${cssH}px`;
    const tw = Math.round(cssW * dpr), th = Math.round(cssH * dpr);
    if (glCanvas.width !== tw || glCanvas.height !== th) {
      glCanvas.width = tw; glCanvas.height = th;
    }
    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    return { width: cssW, height: cssH };
  }

  function calibrateForwardFromVelocity(live) {
    if (!live || !live.position || !live.quaternion) return;
    if (lastCarPos && live.speedKmh > 15) {
      const dx = live.position.x - lastCarPos.x;
      const dz = live.position.z - lastCarPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.35 && dist < 25) {
        const q = live.quaternion;
        const fx = 2 * (q.x * q.z + q.w * q.y);
        const fz = 1 - 2 * (q.x * q.x + q.y * q.y);
        const dot = dx * fx + dz * fz;
        if (Math.abs(dot) > 0.15) {
          state.autoForwardSign = dot >= 0 ? 1 : -1;
        }
        lastCarPos = { x: live.position.x, z: live.position.z };
      }
    } else {
      lastCarPos = { x: live.position.x, z: live.position.z };
    }
  }

  function renderWebGLFrame() {
    orig.rAF(renderWebGLFrame);

    if (!state.enabled) {
      if (!glWasCleared && gl) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        glWasCleared = true;
      }
      return;
    }

    const isPreviewPage = Boolean(document.getElementById('bg-stage'));
    const live = simCapture?.liveCarState;
    const hasFreshCam = Boolean(cameraState?.hasCamera && orig.perfNow() - cameraState.updatedAt <= 2500);
    const hasLivePose = Boolean(live && live.position);
    const gameCanvas = findGameCanvas();

    // In top-frame van polytrack-game.com (waar de game in een iframe draait): teken NIET in top-frame,
    // laat de game-iframe tekenen zodat de 3D-camera 1:1 klopt!
    if (isTopFrame && !isPreviewPage && !gameCanvas && document.querySelectorAll('iframe').length > 0) {
      return;
    }

    if (!ensureWebGL()) return;

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    glWasCleared = false;

    // PAD A: ECHTE POLYTRACK 3D WEBGL CAMERA + LIVE AUTO POSE (1:1 OP DE AUTO!)
    if (hasFreshCam && hasLivePose) {
      syncGlCanvasRect(gameCanvas);
      calibrateForwardFromVelocity(live);

      const speedKmh = live.speedKmh || 0;
      state.wheelSpinRad = (state.wheelSpinRad + (0.04 + speedKmh * 0.0045)) % (Math.PI * 2);

      // Speel automatisch echte "LESS GOOO!!" bij finish!
      const isFin = live.finishFrames !== null && live.finishFrames !== undefined;
      if (isFin && !lastLiveFinished) playRealLessGooo(0.95);
      lastLiveFinished = isFin;

      const ctrl = live.controls || {};
      const lk = state.liveKeys;
      const steerVal = (ctrl.right || lk.right ? 1 : 0) - (ctrl.left || lk.left ? 1 : 0);
      const q = live.quaternion || { x: 0, y: 0, z: 0, w: 1 };

      renderOneDaBaby3D(
        cameraState.proj,
        cameraState.view,
        { x: live.position.x, y: live.position.y, z: live.position.z, qx: q.x, qy: q.y, qz: q.z, qw: q.w },
        { speedKmh, steer: steerVal }
      );

      // Ook optioneel op de #1 AI Champion in de 3D Swarm!
      if (state.applyToAiBest && ns.swarm3d?.state?.bots?.length) {
        const bestBot = ns.swarm3d.state.bots.find((b) => b.isBest);
        if (bestBot && bestBot.trail && bestBot.pointCount > 0 && ns.swarm3d.sampleBestPose) {
          const bp = ns.swarm3d.sampleBestPose();
          if (bp && !bp.ended) {
            renderOneDaBaby3D(cameraState.proj, cameraState.view, bp, { speedKmh: bp.speedKmh || 100, steer: 0 });
          }
        }
      }
      return;
    }

    // PAD B: INTERACTIEVE 3D WEBGL CHASE-CAM (VOOR LIVE PREVIEW OF ALS CAMERA NOG LAADT)
    if (isPreviewPage || gameCanvas) {
      const { width, height } = syncGlCanvasRect(isPreviewPage ? null : gameCanvas);
      const aspect = Math.max(0.5, width / Math.max(1, height));
      const proj = mat4Perspective((52 * Math.PI) / 180, aspect, 0.2, 200);

      if (isPreviewPage) {
        stepPlayable3D(1 / 60);
        const p = state.playable;
        const speedKmh = Math.round(Math.abs(p.speed) * 14);
        state.wheelSpinRad = (state.wheelSpinRad + p.speed * 0.06) % (Math.PI * 2);

        // 3D Chase camera achter de bestuurbare 3D DaBaby Auto!
        const camDist = 7.8;
        const camX = p.x - Math.sin(p.yaw) * camDist;
        const camZ = p.z - Math.cos(p.yaw) * camDist;
        const view = mat4LookAt(camX, 3.3, camZ, p.x, 1.0, p.z);

        const halfY = p.yaw * 0.5;
        const prevSign = state.autoForwardSign;
        state.autoForwardSign = 1;
        renderOneDaBaby3D(
          proj, view,
          { x: p.x, y: 0, z: p.z, qx: 0, qy: Math.sin(halfY), qz: 0, qw: Math.cos(halfY) },
          { speedKmh, steer: p.steerAngle }
        );
        state.autoForwardSign = prevSign;
      } else {
        // PolyTrack game canvas zichtbaar maar liveCarState nog niet actief (bijv. startmenu)
        const lk = state.liveKeys;
        const steer = (lk.right ? 1 : 0) - (lk.left ? 1 : 0);
        state.wheelSpinRad = (state.wheelSpinRad + (lk.up ? 0.22 : 0.03)) % (Math.PI * 2);
        const view = mat4LookAt(0, 3.1, -8.2, 0, 1.35, 0);
        const yaw = steer * -0.22;
        const prevSign = state.autoForwardSign;
        state.autoForwardSign = 1;
        renderOneDaBaby3D(
          proj, view,
          { x: 0, y: 0, z: 0, qx: 0, qy: Math.sin(yaw * 0.5), qz: 0, qw: Math.cos(yaw * 0.5) },
          { speedKmh: lk.up ? 160 : 0, steer }
        );
        state.autoForwardSign = prevSign;
      }
    }
  }

  function stepPlayable3D(dt) {
    state.playable.active = true;
    const p = state.playable;
    const k = state.liveKeys;
    const steerIn = (k.right ? 1 : 0) - (k.left ? 1 : 0);
    p.steerAngle = p.steerAngle * 0.72 + steerIn * 0.28;
    const accel = k.space ? 26 : 15;
    if (k.up) p.speed = Math.min(k.space ? 24 : 16, p.speed + accel * dt);
    else if (k.down) p.speed = Math.max(-7, p.speed - 18 * dt);
    else p.speed *= Math.pow(0.96, dt * 60);

    p.yaw -= p.steerAngle * (2.2 * Math.min(1, Math.abs(p.speed) / 4 + 0.2)) * (p.speed >= -0.5 ? 1 : -1) * dt;
    p.x += Math.sin(p.yaw) * p.speed * dt;
    p.z += Math.cos(p.yaw) * p.speed * dt;
    if (Math.hypot(p.x, p.z) > 65) { p.x *= 0.92; p.z *= 0.92; }

    const speedKmh = Math.round(Math.abs(p.speed) * 14);
    p.drifting = Math.abs(p.steerAngle) > 0.5 && speedKmh > 80;
    p.boosting = Boolean(k.space && speedKmh > 20);
    if (ns.swarm3d?.state?.liveGForce) {
      ns.swarm3d.state.liveGForce.speedKmh = speedKmh;
      ns.swarm3d.state.liveGForce.latG = Math.max(-2.5, Math.min(2.5, p.steerAngle * (speedKmh / 95)));
      ns.swarm3d.state.liveGForce.lonG = k.up ? (k.space ? 2.1 : 1.1) : (k.down ? -1.4 : 0);
      ns.swarm3d.state.liveGForce.drift = p.drifting;
    }
  }

  // =========================================================================
  // 6. CROSS-IFRAME SYNC & KEYBOARD HOOKS
  // =========================================================================
  function getSerializableState() {
    return {
      enabled: state.enabled,
      applyToAiBest: state.applyToAiBest,
      style: state.style,
      scale: state.scale,
      yOffset: state.yOffset,
      flip180: state.flip180,
      sfxEnabled: state.sfxEnabled,
    };
  }

  function loadSaved() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (typeof d.enabled === 'boolean') state.enabled = d.enabled;
      if (typeof d.applyToAiBest === 'boolean') state.applyToAiBest = d.applyToAiBest;
      if (d.style && STYLES[d.style]) state.style = d.style;
      if (typeof d.scale === 'number' && d.scale >= 0.5 && d.scale <= 2.5) state.scale = d.scale;
      if (typeof d.yOffset === 'number' && d.yOffset >= -1.0 && d.yOffset <= 2.5) state.yOffset = d.yOffset;
      if (typeof d.flip180 === 'boolean') state.flip180 = d.flip180;
      if (typeof d.sfxEnabled === 'boolean') state.sfxEnabled = d.sfxEnabled;
    } catch (_) {}
  }

  function saveState() {
    if (!isTopFrame) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(getSerializableState())); } catch (_) {}
  }

  function emit() {
    for (const fn of listeners) { try { fn(state); } catch (_) {} }
  }

  function broadcastSyncToIframes(extraAction = null, customObj = null) {
    if (!isTopFrame) return;
    const payload = getSerializableState();
    const msg = { __agDaBabySync: true, payload, extraAction, customObj };
    try {
      const frames = document.querySelectorAll('iframe');
      for (const f of frames) { try { f.contentWindow?.postMessage(msg, '*'); } catch (_) {} }
      for (let i = 0; i < window.frames.length; i++) { try { window.frames[i]?.postMessage(msg, '*'); } catch (_) {} }
    } catch (_) {}
    try {
      ns.physicsPool?.sendSwarmCommand?.({ action: 'syncDaBaby', payload, extraAction, customObj });
    } catch (_) {}
  }

  function applyRemoteState(payload, extraAction = null, customObj = null) {
    if (payload && typeof payload === 'object') {
      if (typeof payload.enabled === 'boolean') state.enabled = payload.enabled;
      if (typeof payload.applyToAiBest === 'boolean') state.applyToAiBest = payload.applyToAiBest;
      if (payload.style && STYLES[payload.style]) state.style = payload.style;
      if (typeof payload.scale === 'number') state.scale = payload.scale;
      if (typeof payload.yOffset === 'number') state.yOffset = payload.yOffset;
      if (typeof payload.flip180 === 'boolean') state.flip180 = payload.flip180;
      if (typeof payload.sfxEnabled === 'boolean') state.sfxEnabled = payload.sfxEnabled;
    }
    if (customObj && typeof customObj === 'string') {
      uploadObjMesh(customObj, false);
    }
    if (extraAction === 'horn') {
      playRealLessGooo(0.9);
    }
    emit();
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.__agDaBabySync && !isTopFrame) {
      applyRemoteState(d.payload, d.extraAction, d.customObj);
    } else if (d.__agDaBabyRequestSync && isTopFrame) {
      try { e.source?.postMessage({ __agDaBabySync: true, payload: getSerializableState() }, '*'); } catch (_) {}
    } else if (d.__agDaBabyKeySync && !isTopFrame && d.keys) {
      Object.assign(state.liveKeys, d.keys);
    }
  });

  if (!isTopFrame) {
    try { window.top.postMessage({ __agDaBabyRequestSync: true }, '*'); } catch (_) {}
    orig.setTimeout(() => { try { window.top.postMessage({ __agDaBabyRequestSync: true }, '*'); } catch (_) {} }, 600);
  }

  function hookKeys() {
    const setKey = (code, down) => {
      const k = state.liveKeys;
      let changed = false;
      if (code === 'KeyW' || code === 'ArrowUp') { changed = k.up !== down; k.up = down; }
      else if (code === 'KeyS' || code === 'ArrowDown') { changed = k.down !== down; k.down = down; }
      else if (code === 'KeyA' || code === 'ArrowLeft') { changed = k.left !== down; k.left = down; }
      else if (code === 'KeyD' || code === 'ArrowRight') { changed = k.right !== down; k.right = down; }
      else if (code === 'Space') { changed = k.space !== down; k.space = down; }
      if (changed && isTopFrame && state.enabled) {
        try {
          for (let i = 0; i < window.frames.length; i++) {
            window.frames[i]?.postMessage({ __agDaBabyKeySync: true, keys: { ...k } }, '*');
          }
        } catch (_) {}
      }
    };
    window.addEventListener('keydown', (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.code === 'KeyH' && state.enabled) {
        triggerHorn();
      }
      if (state.playable.active && state.enabled) {
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
        if (e.code === 'Space' && !state.liveKeys.space) playRealLessGooo(0.92);
      }
      setKey(e.code, true);
    });
    window.addEventListener('keyup', (e) => setKey(e.code, false));
  }

  // =========================================================================
  // PUBLIEKE API
  // =========================================================================
  function setEnabled(val) {
    const next = typeof val === 'boolean' ? val : !state.enabled;
    state.enabled = next;
    saveState();
    broadcastSyncToIframes();
    if (next) {
      playRealLessGooo(0.9);
      ns.raceEngineer?.push?.('DABABY 3D', '🚗 Echte 3D DaBaby Convertible actief op de auto! LESS GOOO!! (H = Sound)', 'plasma');
    }
    emit();
    return state.enabled;
  }

  function setStyle(styleKey) {
    if (!STYLES[styleKey]) return false;
    state.style = styleKey;
    saveState();
    broadcastSyncToIframes();
    emit();
    return true;
  }

  function setScale(val) {
    const num = Number(val);
    if (!Number.isFinite(num)) return false;
    state.scale = Math.max(0.5, Math.min(2.5, Math.round(num * 100) / 100));
    saveState();
    broadcastSyncToIframes();
    emit();
    return true;
  }

  function setYOffset(val) {
    const num = Number(val);
    if (!Number.isFinite(num)) return false;
    state.yOffset = Math.max(-0.8, Math.min(2.0, Math.round(num * 100) / 100));
    saveState();
    broadcastSyncToIframes();
    emit();
    return true;
  }

  function setFlip180(val) {
    state.flip180 = typeof val === 'boolean' ? val : !state.flip180;
    saveState();
    broadcastSyncToIframes();
    emit();
    return state.flip180;
  }

  function setApplyToAiBest(val) {
    state.applyToAiBest = Boolean(val);
    saveState();
    broadcastSyncToIframes();
    emit();
  }

  function setSfxEnabled(val) {
    state.sfxEnabled = Boolean(val);
    saveState();
    broadcastSyncToIframes();
    emit();
  }

  function loadCustomObj(objText) {
    const ok = uploadObjMesh(objText, false);
    if (ok) broadcastSyncToIframes(null, objText);
    emit();
    return ok;
  }

  function triggerHorn() {
    playRealLessGooo(0.95);
    if (isTopFrame) broadcastSyncToIframes('horn');
    emit();
    return true;
  }

  loadSaved();
  hookKeys();
  if (ns.dababyAssets?.objText) {
    // Parse direct zodat triangleCount / meshReady ook in headless V8 meteen beschikbaar zijn
    const pre = parseObjToInterleaved(ns.dababyAssets.objText, true);
    if (pre) { state.triangleCount = pre.triangleCount; state.meshReady = true; }
  }
  initRealAudio();
  orig.rAF(renderWebGLFrame);

  ns.dababyInitialized = true;
  ns.dababyMod = {
    version: 3,
    styles: STYLES,
    state,
    setEnabled,
    setStyle,
    setScale,
    setYOffset,
    setFlip180,
    setApplyToAiBest,
    setSfxEnabled,
    loadCustomObj,
    triggerHorn,
    playRealLessGooo,
    applyRemoteState,
    broadcastSyncToIframes,
    parseObjToInterleaved,
    onChange: (fn) => listeners.add(fn),
  };
})();
