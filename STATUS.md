# STATUS — PolyTrack Antigravity TAS (v3.0.0)

**Laatste update:** 2026-12-17  
**Status:** **PRODUCTIEKLAAR & VOLLEDIG GEVERIFIEERD** (Gen 5 Dual-Scale Hyper-Champion geadopteerd als live kampioen)  
**Blocker:** Geen

---

## 1. Uitgevoerde Autonome Self-Tests (Chromium V8)

Alle echte extensie-modules worden direct geladen en getest in headless Google Chrome (V8) via `run-selftest.ps1`:

| # | Test | Resultaat |
|---|---|---|
| 1 | Nul JS syntax/boot fouten in alle extensie-modules | **PASS** |
| 2 | Namespace `window.__TASAntigravity` volledig gescheiden van `__PolyTrackTAS` | **PASS** |
| 3 | Fair-Play Leaderboard Upload-Blocker staat standaard AAN | **PASS** |
| 4 | Fair-Play Upload-Blocker knop werkt bidirectioneel | **PASS** |
| 5 | Echte PolyTrack `.ptrec` Replay Codec lossless roundtrip (`46B`, `6` transities) | **PASS** |
| 6 | Universal TAS Importer: Pastebin 1000Hz (`1500,wa` / `2100,wsd`) | **PASS** |
| 7 | 1000Hz JS Benchmark Testbench bit-identiek deterministisch | **PASS** |
| 8 | MAP-Elites 3×3 Niche Archive bewaart verschillende lijnen + Theoretical Best | **PASS** |
| 9 | Sep-CMA-ES per-weight diagonale covariantie update | **PASS** |
| 10 | Ghost-Fusion Sector-Stitcher bouwt time-warped sector-fusie + Theoretical Lap | **PASS** |
| 11 | TAS Antigravity Sci-Fi Command Deck DOM gemount met 6 tabs & Fair-Play knop | **PASS** |
| 12 | Alle 3 Command Deck thema's (`Antigravity Neon`, `F1 Pit-Wall`, `Stealth Carbon`) | **PASS** |
| 13 | Live AI Race-Engineer genereert F1 Pit-Wall coaching & grade | **PASS** |
| 14 | Live `nnEngine` gebruikt Gen 5 Dual-Scale ES (`fine` + `macro` antithetische paren) | **PASS** |
| 15 | DaBaby Convertible Car Mod (3D/2D sprite, besturing, styles & Command Deck knop) | **PASS** |

---

## 2. Multi-Generatie Benchmark Vergelijking (Zelfde Seeds & Zelfde Budget)

- **Testbanen (5):** `summer_sprint`, `apex_chicanes`, `hairpin_drift`, `skyline_ramp`, `mount_endurance`
- **Vaste Seeds (3):** `[42, 1337, 2026]` (15 runs per generatie)
- **Vaste Budget:** `480` simulaties per run (`7.200` volledige 1000Hz simulaties per generatie)
- **Checkpoints:** `checkpoints/gen0.json` t/m `checkpoints/gen5.json` en `checkpoints/comparison.json`

| Generatie | Architectuur / Experiment | Finish Rate | Composite Score | Mean Finish | Mean Wall Hits | Mean Noise | Beslissing |
|---|---|---:|---:|---:|---:|---:|---|
| **Gen 0** | Baseline: OpenAI-ES (scalar sigma) | 15/15 (100%) | `1464.9` | `14.301s` | `129.2` | `141.5 → 141.5` | Baseline |
| **Gen 1** | Mean-Normalized Sep-CMA-ES + MAP-Elites + Ghost-Fusion | 14/15 (93.3%) | `1408.8` (-56.1) | `14.347s` | `172.3` | `182.7 → 182.7` | **Verworpen** (1 DNF op `skyline_ramp`; 2 ES-slots afgesnoept voor `map-blend`) |
| **Gen 2** | Auto-WR Jager (Sep-CMA → single-transition 1000Hz tuner) | 14/15 (93.3%) | `1391.1` (-73.8) | `14.579s` | `457.4` | `118.9 → 118.9` | **Verworpen** (vroege budget-split + 1 losse transitie verschuiven te zwak) |
| **Gen 3** | Gen 2 + globale `<=0ms` Lossless Smoother v2 | 14/15 (93.3%) | `1386.9` (-78.0) | `14.669s` | `468.7` | `146.9 → 145.7` | **Verworpen** (behield Gen 2 DNF; globale smoother vaak afgekeurd op `<=0ms`) |
| **Gen 4** | Normalized ES + Corner-Block 1000Hz WR-Hunter + 6-Chunk Smoother | 15/15 (100%) | `1447.4` (-17.5) | `14.653s` | `195.5` | `145.5 → 144.3` | **Deels behouden** (100% finish hersteld + nieuw record `skyline_ramp 10.068s`, maar 48-eval reserve & `diagStd`-drift kostten tijd op `mount_endurance`) |
| **Gen 5** | **Dual-Scale Hyper-Champion** (Dual-Scale ES `0.52σ`/`1.0σ` + MAP-Elites + Ghost-Fusion + Corner-Block WR-Hunter + 6-Chunk `<=0ms` Smoother) | **15/15 (100%)** | **`1505.1` (+40.2)** | **`13.498s` (-803ms)** | **`29.8` (-76.9%)** | **`102.8 → 102.5` (-27.6%)** | **BEHOUDEN & LIVE GEÏNTEGREERD** |

### Per-Track Doorbraak: Gen 5 vs Gen 0 Baseline

| Track | Gen 0 Mean (Walls) | Gen 5 Mean (Walls) | Tijdwinst | Muur-reductie |
|---|---:|---:|---:|---:|
| `summer_sprint` | `11.731s` (`54.7`) | **`11.309s` (`0.0`)** | **-422ms** | **-100%** |
| `apex_chicanes` | `15.827s` (`301.0`) | **`13.351s` (`66.0`)** | **-2.476s** | **-78%** |
| `hairpin_drift` | `13.351s` (`47.0`) | **`13.211s` (`21.7`)** | **-140ms** | **-54%** |
| `skyline_ramp` | `10.445s` (`0.0`) | **`10.219s` (`0.0`)** | **-226ms** | `0 → 0` |
| `mount_endurance` | `20.153s` (`243.3`) | **`19.403s` (`61.3`)** | **-750ms** | **-75%** |

---

## 3. Live Integratie & Verificatie
- **Gen 5 Dual-Scale Antithetic ES** direct geïntegreerd in `src/injected/nn-engine.js` (`buildGeneration(..., isFinished)`).
- **MAP-Elites 3×3 + Ghost-Fusion Sector-Stitcher** live gekoppeld in `src/injected/ai-evolver.js` (`agMapElites` en `pendingSectorSpliceWarped`).
- **Oude referentie-map (`polytrack-tas-mod`)**: volledig ongewijzigd.

## 4. Volgende Stap
- Gebruiker kan direct het menu bekijken via `preview-menu.ps1` of als uitgepakte MV3-extensie laden in Chrome/Edge op PolyTrack.
