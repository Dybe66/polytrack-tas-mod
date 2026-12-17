(function () {
  'use strict';

  const ns = window.__TASAntigravity;
  if (!ns || !ns.isTopFrame || ns.nnEngineInitialized) return;

  // =========================================================================
  // CLOSED-LOOP NEURAL NETWORK ENGINE (MLP 18 -> 24 -> 16 -> 3)
  // - 18 echte 3D physics + 5-straals weg-lidar + checkpoint sensoren
  // - Backpropagation Imitation Pre-Training (Adam + MSE op Ghost / Eigen Ronde)
  // - Antithetische OpenAI-ES + Rank-Shaping + Adam Reinforcement Learning
  // =========================================================================
  const ARCH = {
    inSize: 18,
    h1: 24,
    h2: 16,
    outSize: 3, // [throttle (-1..1), steer (-1..1), brakeDrift (-1..1)]
  };

  const W1_LEN = ARCH.inSize * ARCH.h1;
  const B1_LEN = ARCH.h1;
  const W2_LEN = ARCH.h1 * ARCH.h2;
  const B2_LEN = ARCH.h2;
  const W3_LEN = ARCH.h2 * ARCH.outSize;
  const B3_LEN = ARCH.outSize;

  const OFF_W1 = 0;
  const OFF_B1 = OFF_W1 + W1_LEN;
  const OFF_W2 = OFF_B1 + B1_LEN;
  const OFF_B2 = OFF_W2 + W2_LEN;
  const OFF_W3 = OFF_B2 + B2_LEN;
  const OFF_B3 = OFF_W3 + W3_LEN;
  const TOTAL_WEIGHTS = OFF_B3 + B3_LEN; // 907 weights

  ARCH.totalWeights = TOTAL_WEIGHTS;

  function randn() {
    let u = 0;
    let v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  function createInitialWeights() {
    const w = new Float32Array(TOTAL_WEIGHTS);
    const s1 = Math.sqrt(1.0 / ARCH.inSize);
    const s2 = Math.sqrt(1.0 / ARCH.h1);
    const s3 = Math.sqrt(1.0 / ARCH.h2);

    for (let i = 0; i < W1_LEN; i++) w[OFF_W1 + i] = randn() * s1 * 0.7;
    for (let i = 0; i < B1_LEN; i++) w[OFF_B1 + i] = 0;
    for (let i = 0; i < W2_LEN; i++) w[OFF_W2 + i] = randn() * s2 * 0.7;
    for (let i = 0; i < B2_LEN; i++) w[OFF_B2 + i] = 0;
    for (let i = 0; i < W3_LEN; i++) w[OFF_W3 + i] = randn() * s3 * 0.5;
    // Start met lichte gas-bias zodat Gen 1 direct wegrijdt en niet blijft stilstaan,
    // en negatieve brakeDrift-bias zodat rem/drift alleen gericht ingezet wordt.
    w[OFF_B3 + 0] = 0.65;  // throttle (W)
    w[OFF_B3 + 1] = 0.0;   // steer (A/D)
    w[OFF_B3 + 2] = -0.65; // brake-drift (W+S)
    return w;
  }

  function forwardWithCache(weights, inputs) {
    const h1 = new Float32Array(ARCH.h1);
    const h2 = new Float32Array(ARCH.h2);
    const out = new Float32Array(ARCH.outSize);

    for (let j = 0; j < ARCH.h1; j++) {
      let sum = weights[OFF_B1 + j];
      const row = OFF_W1 + j * ARCH.inSize;
      for (let i = 0; i < ARCH.inSize; i++) {
        sum += weights[row + i] * inputs[i];
      }
      h1[j] = Math.tanh(sum);
    }

    for (let j = 0; j < ARCH.h2; j++) {
      let sum = weights[OFF_B2 + j];
      const row = OFF_W2 + j * ARCH.h1;
      for (let i = 0; i < ARCH.h1; i++) {
        sum += weights[row + i] * h1[i];
      }
      h2[j] = Math.tanh(sum);
    }

    for (let j = 0; j < ARCH.outSize; j++) {
      let sum = weights[OFF_B3 + j];
      const row = OFF_W3 + j * ARCH.h2;
      for (let i = 0; i < ARCH.h2; i++) {
        sum += weights[row + i] * h2[i];
      }
      out[j] = Math.tanh(sum);
    }

    return { h1, h2, out };
  }

  // Echte Backpropagation (Mini-batch Adam + MSE) op (sensor -> controls) van Ghost / Eigen Ronde!
  function trainImitation(weights, samples, opts = {}) {
    if (!Array.isArray(samples) || samples.length < 5) {
      return { weights, loss: 1, accuracy: 0, sampleCount: 0 };
    }

    const w = new Float32Array(weights);
    const epochs = Math.max(10, Math.min(250, opts.epochs || 110));
    const batchSize = Math.min(samples.length, opts.batchSize || 64);
    const lr = opts.lr || 0.012;
    const weightDecay = opts.weightDecay || 0.0002;

    const m = new Float32Array(TOTAL_WEIGHTS);
    const v = new Float32Array(TOTAL_WEIGHTS);
    const grad = new Float32Array(TOTAL_WEIGHTS);
    const dOut = new Float32Array(ARCH.outSize);
    const dH2 = new Float32Array(ARCH.h2);
    const dH1 = new Float32Array(ARCH.h1);

    const beta1 = 0.9;
    const beta2 = 0.999;
    const eps = 1e-8;
    let step = 0;
    let lastLoss = 1;

    // Gebruik index-array voor schudden per epoch
    const indices = new Int32Array(samples.length);
    for (let i = 0; i < samples.length; i++) indices[i] = i;

    for (let ep = 0; ep < epochs; ep++) {
      // Fisher-Yates shuffle
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = indices[i];
        indices[i] = indices[j];
        indices[j] = tmp;
      }

      let epochLoss = 0;
      for (let start = 0; start < indices.length; start += batchSize) {
        const end = Math.min(indices.length, start + batchSize);
        const count = end - start;
        grad.fill(0);

        for (let bi = start; bi < end; bi++) {
          const sample = samples[indices[bi]];
          const x = sample.inputs;
          const y = sample.target;
          const { h1, h2, out } = forwardWithCache(w, x);

          // Output layer gradient (stuur krijgt 1.6x gewicht omdat stuurprecisie cruciaal is!)
          for (let j = 0; j < ARCH.outSize; j++) {
            const err = out[j] - y[j];
            const weightMult = j === 1 ? 1.6 : 1.0;
            epochLoss += 0.5 * err * err * weightMult;
            dOut[j] = err * weightMult * (1 - out[j] * out[j]);
            grad[OFF_B3 + j] += dOut[j];
            const row = OFF_W3 + j * ARCH.h2;
            for (let i = 0; i < ARCH.h2; i++) {
              grad[row + i] += dOut[j] * h2[i];
            }
          }

          // Hidden layer 2 gradient
          for (let i = 0; i < ARCH.h2; i++) {
            let sum = 0;
            for (let j = 0; j < ARCH.outSize; j++) {
              sum += dOut[j] * w[OFF_W3 + j * ARCH.h2 + i];
            }
            dH2[i] = sum * (1 - h2[i] * h2[i]);
            grad[OFF_B2 + i] += dH2[i];
            const row = OFF_W2 + i * ARCH.h1;
            for (let k = 0; k < ARCH.h1; k++) {
              grad[row + k] += dH2[i] * h1[k];
            }
          }

          // Hidden layer 1 gradient
          for (let i = 0; i < ARCH.h1; i++) {
            let sum = 0;
            for (let j = 0; j < ARCH.h2; j++) {
              sum += dH2[j] * w[OFF_W2 + j * ARCH.h1 + i];
            }
            dH1[i] = sum * (1 - h1[i] * h1[i]);
            grad[OFF_B1 + i] += dH1[i];
            const row = OFF_W1 + i * ARCH.inSize;
            for (let k = 0; k < ARCH.inSize; k++) {
              grad[row + k] += dH1[i] * x[k];
            }
          }
        }

        // Adam weight update
        step++;
        const invCount = 1 / count;
        const bc1 = 1 - Math.pow(beta1, step);
        const bc2 = 1 - Math.pow(beta2, step);
        const curLr = lr * (1 - 0.5 * (ep / epochs));
        for (let p = 0; p < TOTAL_WEIGHTS; p++) {
          const g = grad[p] * invCount + weightDecay * w[p];
          m[p] = beta1 * m[p] + (1 - beta1) * g;
          v[p] = beta2 * v[p] + (1 - beta2) * g * g;
          const mHat = m[p] / bc1;
          const vHat = v[p] / bc2;
          w[p] -= curLr * (mHat / (Math.sqrt(vHat) + eps));
        }
      }
      lastLoss = epochLoss / samples.length;
    }

    // Meet discrete W/A/S/D overeenkomst op de trainingsdata
    let exactHits = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const { out } = forwardWithCache(w, s.inputs);
      const predSteer = out[1] > 0.18 ? 1 : out[1] < -0.18 ? -1 : 0;
      const trueSteer = s.target[1] > 0.18 ? 1 : s.target[1] < -0.18 ? -1 : 0;
      const predGas = out[0] > -0.25 ? 1 : 0;
      const trueGas = s.target[0] > -0.25 ? 1 : 0;
      if (predSteer === trueSteer && predGas === trueGas) exactHits++;
    }

    return {
      weights: w,
      loss: Math.round(lastLoss * 10000) / 10000,
      accuracy: Math.round((exactHits / samples.length) * 100),
      sampleCount: samples.length,
    };
  }

  // =========================================================================
  // OPENAI-ES + ADAM + STRICT CHAMPION SESSION (PER TRACK)
  // =========================================================================
  function createSession(initialWeights = null) {
    const mean = initialWeights ? new Float32Array(initialWeights) : createInitialWeights();
    return {
      mean,
      bestWeights: new Float32Array(mean),
      bestFitness: -1,
      m: new Float32Array(TOTAL_WEIGHTS),
      v: new Float32Array(TOTAL_WEIGHTS),
      adamStep: 0,
      sigma: 0.14,
      lr: 0.032,
      stagnation: 0,
      pretrained: false,
      lastLoss: null,
      lastAccuracy: null,
      lastGradNorm: 0,
    };
  }

  function resetSession(session, initialWeights = null) {
    const fresh = createSession(initialWeights);
    Object.assign(session, fresh);
    return session;
  }

  function buildGeneration(session, popSize, hasPretrained = false, isFinished = false) {
    const candidates = [];
    const sig = session.sigma;

    // Bot #0: Exact huidige bestWeights (Strict Monotonic benchmark!)
    candidates.push({
      weights: new Float32Array(session.bestWeights),
      role: 'nn-champion',
      sign: 0,
      eps: null,
      sigmaUsed: 0,
    });

    // Bot #1: Huidige ES-mean (directe controle of de Adam-gradiëntstap zelf sneller werd)
    if (popSize >= 2) {
      candidates.push({
        weights: new Float32Array(session.mean),
        role: 'nn-mean',
        sign: 0,
        eps: null,
        sigmaUsed: 0,
      });
    }

    // Bots #2..#5: Gerichte lokale elite-verkenning direct rondom bestWeights (fijne & grove stap)
    const eliteSlots = Math.min(4, Math.max(0, Math.floor((popSize - 2) * 0.14)));
    for (let e = 0; e < eliteSlots && candidates.length < popSize; e++) {
      const eliteSig = e < 2 ? sig * 0.45 : sig * 0.85;
      const w = new Float32Array(TOTAL_WEIGHTS);
      for (let i = 0; i < TOTAL_WEIGHTS; i++) {
        w[i] = session.bestWeights[i] + randn() * eliteSig;
      }
      candidates.push({
        weights: w,
        role: 'nn-elite',
        sign: 0,
        eps: null,
        sigmaUsed: eliteSig,
      });
    }

    // Bij hardnekkige stagnatie (>= 6 gens): voeg extra Brake/Steer Escape Explorers toe!
    if (session.stagnation >= 6 && popSize >= 10) {
      const escapeCount = Math.min(4, Math.floor(popSize * 0.14));
      const bigSig = Math.min(0.42, sig * 2.15);
      for (let k = 0; k < escapeCount && candidates.length < popSize; k++) {
        const w = new Float32Array(TOTAL_WEIGHTS);
        for (let i = 0; i < TOTAL_WEIGHTS; i++) {
          w[i] = session.bestWeights[i] + randn() * bigSig;
        }
        // Duw rem/brake-drift bias (OFF_B3 + 2) en throttle bias (OFF_B3 + 0) gericht open voor scherpe bochten
        w[OFF_B3 + 0] -= 0.25 + Math.random() * 0.45;
        w[OFF_B3 + 2] += 0.35 + Math.random() * 0.55;
        candidates.push({
          weights: w,
          role: 'nn-escape',
          sign: 0,
          eps: null,
          sigmaUsed: bigSig,
        });
      }
    }

    // Overige bots: Gen 5 Dual-Scale Antithetische (+ε / -ε) OpenAI-ES paren!
    // Zodra de run finisht: 50% fijne apex-paren (0.52*σ rond bestWeights) + 50% macro-paren (1.0*σ rond anchor)
    const macroAnchor = session.stagnation >= 4 && !hasPretrained ? session.bestWeights : session.mean;
    let pairIdx = 0;
    while (candidates.length + 1 < popSize) {
      const eps = new Float32Array(TOTAL_WEIGHTS);
      const wPos = new Float32Array(TOTAL_WEIGHTS);
      const wNeg = new Float32Array(TOTAL_WEIGHTS);
      const isFinePair = isFinished && (pairIdx % 2 === 1);
      const anchor = isFinePair ? session.bestWeights : macroAnchor;
      const baseSig = isFinePair ? sig * 0.52 : sig;
      const localSig = !isFinePair && session.stagnation >= 6 && Math.random() < 0.3 ? baseSig * 1.65 : baseSig;
      for (let i = 0; i < TOTAL_WEIGHTS; i++) {
        const z = randn();
        eps[i] = z;
        wPos[i] = anchor[i] + localSig * z;
        wNeg[i] = anchor[i] - localSig * z;
      }
      candidates.push({
        weights: wPos,
        role: 'nn-es',
        sign: 1,
        eps,
        sigmaUsed: localSig,
        scaleBand: isFinePair ? 'fine' : 'macro',
      });
      candidates.push({
        weights: wNeg,
        role: 'nn-es',
        sign: -1,
        eps,
        sigmaUsed: localSig,
        scaleBand: isFinePair ? 'fine' : 'macro',
      });
      pairIdx++;
    }

    while (candidates.length < popSize) {
      const w = new Float32Array(TOTAL_WEIGHTS);
      for (let i = 0; i < TOTAL_WEIGHTS; i++) {
        w[i] = session.bestWeights[i] + randn() * sig * 0.6;
      }
      candidates.push({
        weights: w,
        role: 'nn-elite',
        sign: 0,
        eps: null,
        sigmaUsed: sig * 0.6,
      });
    }

    return candidates;
  }

  function learnFromGeneration(session, candidates, fitnesses) {
    const esIndices = [];
    let bestIdx = 0;
    let bestFit = fitnesses[0] ?? 0;

    for (let i = 0; i < candidates.length; i++) {
      const f = fitnesses[i] ?? 0;
      if (f > bestFit) {
        bestFit = f;
        bestIdx = i;
      }
      if (candidates[i].role === 'nn-es' && candidates[i].eps) {
        esIndices.push(i);
      }
    }

    // 1. Centered rank-shaping in [-0.5, +0.5] (OpenAI-ES standaard: immuun voor fitness-pieken!)
    const sorted = [...esIndices].sort((a, b) => (fitnesses[a] ?? 0) - (fitnesses[b] ?? 0));
    const rankAdv = new Float32Array(candidates.length);
    const mCount = Math.max(1, sorted.length);
    for (let r = 0; r < sorted.length; r++) {
      rankAdv[sorted[r]] = mCount > 1 ? (r / (mCount - 1)) - 0.5 : 0;
    }

    // 2. Schat natuurlijke gradiënt g = (1 / (M * sigma)) * Σ (adv_i * sign_i * eps_i)
    const grad = new Float32Array(TOTAL_WEIGHTS);
    const scale = 1 / Math.max(1, mCount * Math.max(0.02, session.sigma));
    for (let k = 0; k < esIndices.length; k++) {
      const idx = esIndices[k];
      const c = candidates[idx];
      const coeff = rankAdv[idx] * c.sign * scale;
      if (coeff === 0) continue;
      const eps = c.eps;
      for (let p = 0; p < TOTAL_WEIGHTS; p++) {
        grad[p] += coeff * eps[p];
      }
    }

    // 3. Adam ascent stap op session.mean (+ milde L2-regularisatie tegen weight explosion)
    session.adamStep++;
    const beta1 = 0.9;
    const beta2 = 0.999;
    const bc1 = 1 - Math.pow(beta1, session.adamStep);
    const bc2 = 1 - Math.pow(beta2, session.adamStep);
    const wd = 0.0004;
    let gradSq = 0;
    for (let p = 0; p < TOTAL_WEIGHTS; p++) {
      const g = grad[p] - wd * session.mean[p];
      gradSq += g * g;
      session.m[p] = beta1 * session.m[p] + (1 - beta1) * g;
      session.v[p] = beta2 * session.v[p] + (1 - beta2) * g * g;
      const mHat = session.m[p] / bc1;
      const vHat = session.v[p] / bc2;
      session.mean[p] += session.lr * (mHat / (Math.sqrt(vHat) + 1e-8));
      // Begrens gewichten veilig binnen [-8, +8]
      if (session.mean[p] > 8) session.mean[p] = 8;
      else if (session.mean[p] < -8) session.mean[p] = -8;
    }
    session.lastGradNorm = Math.round(Math.sqrt(gradSq) * 1000) / 1000;

    // 4. Strict Monotonic bestWeights update + adaptieve sigma
    let improved = false;
    if (bestFit > session.bestFitness) {
      session.bestFitness = bestFit;
      session.bestWeights = new Float32Array(candidates[bestIdx].weights);
      session.stagnation = 0;
      improved = true;

      // Trek mean voorzichtig 25% richting de winnende Champion voor snelle stabilisatie
      for (let p = 0; p < TOTAL_WEIGHTS; p++) {
        session.mean[p] = session.mean[p] * 0.75 + session.bestWeights[p] * 0.25;
      }
      // Verfijn sigma lichtjes na echte verbetering (richting fijnere bochten!)
      session.sigma = Math.max(0.035, session.sigma * 0.965);
    } else {
      session.stagnation++;
      if (session.stagnation % 5 === 0) {
        // Ontsnap uit plateau: verhoog exploratie-sigma sterker (tot 0.34) en anker rond bestWeights
        session.sigma = Math.min(0.34, session.sigma * 1.24);
        for (let p = 0; p < TOTAL_WEIGHTS; p++) {
          session.mean[p] = session.mean[p] * 0.5 + session.bestWeights[p] * 0.5;
        }
      }
    }

    return {
      improved,
      bestIdx,
      bestFit,
      sigma: session.sigma,
      gradNorm: session.lastGradNorm,
    };
  }

  // =========================================================================
  // PERSISTENTE REPLAY BUFFER / TRAININGS-DATASET (CONTINUAL LEARNING)
  // Bewaart alle verzamelde (18 sensoren -> W/A/S/D) runs zodat het netwerk
  // altijd alle eerdere én nieuwe trainingsdata meeneemt (geen catastrophic forgetting).
  // =========================================================================
  function createDataset() {
    return {
      runs: [], // [{ key, label, source, priority, finishMs, addedAt, samples }]
      totalSamples: 0,
    };
  }

  function addRunSamplesToDataset(dataset, runInfo, rawSamples, maxRuns = 10, maxTotalSamples = 2400) {
    if (!dataset || !Array.isArray(rawSamples) || rawSamples.length === 0) return 0;

    // Filter alleen geldige 18-input / 3-target samples
    const clean = [];
    for (let i = 0; i < rawSamples.length; i++) {
      const s = rawSamples[i];
      if (s && Array.isArray(s.inputs) && s.inputs.length === ARCH.inSize && Array.isArray(s.target) && s.target.length === ARCH.outSize) {
        clean.push({
          inputs: s.inputs.slice(),
          target: s.target.slice(),
        });
      }
    }
    if (clean.length === 0) return 0;

    const key = String(runInfo?.key || `${runInfo?.source || 'run'}_${Date.now()}`);
    const entry = {
      key,
      label: String(runInfo?.label || 'Run'),
      source: String(runInfo?.source || 'other'), // 'human' | 'leaderboard' | 'editor' | 'champion'
      priority: Number(runInfo?.priority) || 1,
      finishMs: runInfo?.finishMs ?? null,
      addedAt: Date.now(),
      samples: clean,
    };

    const existingIdx = dataset.runs.findIndex((r) => r.key === key);
    if (existingIdx >= 0) {
      dataset.runs[existingIdx] = entry;
    } else {
      dataset.runs.push(entry);
    }

    // Houd de beste/meest relevante runs (prioriteit + snelste finish + nieuwste)
    if (dataset.runs.length > maxRuns) {
      dataset.runs.sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        if (a.finishMs && b.finishMs) return a.finishMs - b.finishMs;
        if (a.finishMs && !b.finishMs) return -1;
        if (!a.finishMs && b.finishMs) return 1;
        return (b.addedAt || 0) - (a.addedAt || 0);
      });
      dataset.runs.length = maxRuns;
    }

    // Als totaal > maxTotalSamples: dun elke run evenredig uit zodat elke bron behouden blijft
    let total = dataset.runs.reduce((sum, r) => sum + r.samples.length, 0);
    if (total > maxTotalSamples) {
      const ratio = maxTotalSamples / total;
      for (const r of dataset.runs) {
        const keep = Math.max(40, Math.floor(r.samples.length * ratio));
        if (r.samples.length > keep) {
          const sampled = [];
          const step = r.samples.length / keep;
          for (let k = 0; k < keep; k++) {
            sampled.push(r.samples[Math.floor(k * step)]);
          }
          r.samples = sampled;
        }
      }
      total = dataset.runs.reduce((sum, r) => sum + r.samples.length, 0);
    }

    dataset.totalSamples = total;
    return clean.length;
  }

  function getFlatDatasetSamples(dataset) {
    if (!dataset || !Array.isArray(dataset.runs)) return [];
    const out = [];
    for (const r of dataset.runs) {
      // Geef nieuwste Champion / snelste runs optioneel extra gewicht in training door ze 1x of 2x mee te nemen
      const copies = r.priority >= 3 ? 2 : 1;
      for (let c = 0; c < copies; c++) {
        for (let i = 0; i < r.samples.length; i++) {
          out.push(r.samples[i]);
        }
      }
    }
    return out;
  }

  function serializeDataset(dataset, maxPersistSamples = 850) {
    if (!dataset || !Array.isArray(dataset.runs) || dataset.runs.length === 0) return null;
    const total = dataset.runs.reduce((sum, r) => sum + r.samples.length, 0);
    if (total === 0) return null;
    const ratio = total > maxPersistSamples ? maxPersistSamples / total : 1;

    return {
      runs: dataset.runs.map((r) => {
        const keep = Math.max(25, Math.floor(r.samples.length * ratio));
        const step = r.samples.length > keep ? r.samples.length / keep : 1;
        const packed = [];
        const count = Math.min(r.samples.length, keep);
        for (let k = 0; k < count; k++) {
          const s = r.samples[Math.floor(k * step)];
          const row = new Array(ARCH.inSize + ARCH.outSize);
          for (let i = 0; i < ARCH.inSize; i++) row[i] = Math.round((s.inputs[i] || 0) * 100) / 100;
          for (let j = 0; j < ARCH.outSize; j++) row[ARCH.inSize + j] = Math.round((s.target[j] || 0) * 100) / 100;
          packed.push(row);
        }
        return {
          key: r.key,
          label: r.label,
          source: r.source,
          priority: r.priority,
          finishMs: r.finishMs ?? null,
          addedAt: r.addedAt || Date.now(),
          packed,
        };
      }),
    };
  }

  function deserializeDataset(obj) {
    const ds = createDataset();
    if (!obj || !Array.isArray(obj.runs)) return ds;
    for (const r of obj.runs) {
      if (!Array.isArray(r.packed) || r.packed.length === 0) continue;
      const samples = [];
      for (let i = 0; i < r.packed.length; i++) {
        const row = r.packed[i];
        if (!Array.isArray(row) || row.length !== ARCH.inSize + ARCH.outSize) continue;
        samples.push({
          inputs: row.slice(0, ARCH.inSize),
          target: row.slice(ARCH.inSize),
        });
      }
      if (samples.length > 0) {
        ds.runs.push({
          key: String(r.key || 'saved'),
          label: String(r.label || 'Opgeslagen run'),
          source: String(r.source || 'saved'),
          priority: Number(r.priority) || 1,
          finishMs: r.finishMs ?? null,
          addedAt: r.addedAt || Date.now(),
          samples,
        });
      }
    }
    ds.totalSamples = ds.runs.reduce((sum, r) => sum + r.samples.length, 0);
    return ds;
  }

  function serializeWeights(w) {
    if (!w || w.length !== TOTAL_WEIGHTS) return null;
    const arr = new Array(TOTAL_WEIGHTS);
    for (let i = 0; i < TOTAL_WEIGHTS; i++) {
      arr[i] = Math.round(w[i] * 10000) / 10000;
    }
    return arr;
  }

  function deserializeWeights(arr) {
    if (!Array.isArray(arr) || arr.length !== TOTAL_WEIGHTS) return null;
    const w = new Float32Array(TOTAL_WEIGHTS);
    for (let i = 0; i < TOTAL_WEIGHTS; i++) {
      w[i] = Number(arr[i]) || 0;
    }
    return w;
  }

  ns.nnEngineInitialized = true;
  ns.nnEngine = {
    ARCH,
    createInitialWeights,
    forwardWithCache,
    trainImitation,
    createSession,
    resetSession,
    buildGeneration,
    learnFromGeneration,
    createDataset,
    addRunSamplesToDataset,
    getFlatDatasetSamples,
    serializeDataset,
    deserializeDataset,
    serializeWeights,
    deserializeWeights,
  };
})();
