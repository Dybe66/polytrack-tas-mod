# CHANGELOG — PolyTrack Antigravity TAS

Alle wijzigingen worden uitsluitend bijgehouden binnen `C:\Users\Dybev\Documents\PolyTrack Antigravity TAS`. Alleen meetbare verbeteringen uit de reproduceerbare Chromium V8-benchmarks (5 banen × 3 vaste seeds `[42, 1337, 2026]`, budget `480`) worden als standaard behouden; regressies worden gedocumenteerd en verworpen of herontworpen.

---

## [3.0.0 — Gen 5 Champion] — 2026-12-17
### Toegevoegd & Behouden (Meetbare Doorbraak)
- **Gen 5 Dual-Scale Hyper-Champion (`src/injected/ag-ai-brains.js`, `src/injected/nn-engine.js`, `src/injected/ai-evolver.js`)**:
  - Zodra een run de finish bereikt, schakelt antithetische ES over naar **Dual-Scale sampling**: 50% fijne apex-paren (`0.52×σ` rond `bestWeights`) + 50% macro-exploratie (`1.0×σ` rond `mean`), met 95% ES-budget en 5% eindpolijst-reserve (Ghost-Fusion + Corner-Block 1000Hz WR-Hunter + 6-Chunk `<=0ms` Lossless Smoother v2).
  - **Resultaat vs Gen 0 Baseline**: Finish `15/15 (100%)`, Composite Score `1464.9 → 1505.1 (+40.2)`, Mean Finish `14.301s → 13.498s (-803ms)`, Mean Wall Hits `129.2 → 29.8 (-76.9%)`, Input Noise `141.5 → 102.5 (-27.6%)`. Winst op **5/5 banen**.
- **Live MAP-Elites 3×3 & Ghost-Fusion koppeling in `ai-evolver.js`**: Elke geëvalueerde WASM-bot voedt direct het 3×3 niche-archief; betere sector-combinaties worden automatisch ingespeeld als time-warped sector-splice.
- **Self-Test #14 & #15**: Live `nnEngine` Dual-Scale ES + DaBaby Convertible Car Mod verificatie in Chromium V8 (`15/15 PASS`).
- **DaBaby Convertible Car Mod (`src/injected/dababy-car.js`)**:
  - 3D-geprojecteerde DaBaby Convertible over de speler-auto in PolyTrack (en optioneel #1 AI Champion) met 3 stijlen (`Classic Convertible`, `24K Gold Drip`, `Cyber Antigravity`), instelbare schaal (`0.8×–2.0×`), draaiende velgen, uitlaatvlammen en `"LESS GOOO!!"` hype-particles.
  - Pure Web Audio 808 sub-bass + trap-horn synthesizer (`H` / `🔊 LESS GOOO!`, 100% offline).
  - Volledig bestuurbare WASD/Pijltjes + Space Turbo arcade-auto in de live preview (`tests/preview.html`), plus snelle **`🚗 DaBaby`** toggle-knop in de Command Deck header.

### Antigravity Sci-Fi / F1 Pit-Wall Command Deck & 3D Overlays
- Volledig herontworpen MV3-extensie (`manifest.json`, `src/content/bridge.js`, `src/popup/*`, `icons/*`) geïsoleerd onder `window.__TASAntigravity` en `ag_tas_*` / `ag_ai_*`.
- **Command Deck (`src/injected/ui-styles.js`, `src/injected/ui-overlay.js`)**: 716px zero-scroll 2-koloms glassmorphism deck met 6 tabs (`AI Deck`, `Pit-Wall`, `Piano-Roll`, `Ghosts`, `Runs`, `HUD & Lab`), 3 live thema's (`Antigravity Neon`, `F1 Pit-Wall`, `Stealth Carbon`), interactief 3×3 MAP-Elites grid, live 1000Hz Piano-Roll canvas, F1 G-Force radar, Live WASD/Bot HUD en **Fair-Play Leaderboard Upload-Blocker** (standaard AAN).
- **3D WebGL Overlays (`src/injected/swarm-3d.js`)**: 3D Glowing Speed/Drift Racing Line Ribbon, 3D Brake-Point & Apex Chevrons (`>>>`), 3D Neon Swarm met crash-shockwaves en Time-Loss Heatmap.
- **Live AI Race-Engineer (`src/injected/ag-race-engineer.js`)**: Real-time F1 Pit-Wall coaching, WR-gap analyse en `S+..C` grading.
- **Lokale Preview & Test-Harness**: `preview-menu.ps1` + `tests/preview.html` en autonome Chromium V8 test/benchmark runner `run-selftest.ps1` + `tests/selftest.html` + `tests/sim-bench.js`.

---

## [Experimentele Generaties Gen 1 t/m Gen 4 — Geëvalueerd & Aangepast]
- **Gen 4 (Normalized ES + Corner-Block 1000Hz WR-Hunter + 6-Chunk Smoother)** — Score `1447.4`, Finish `15/15 (100%)`:
  - *Behouden inzichten*: Geen ES-slots afsnoepen vóór finish herstelde 100% finish-rate; Corner-Block verschuivingen met ripple + 6-chunk smoother presteerden duidelijk beter dan losse transities (`skyline_ramp 10.068s`, `summer_sprint 11.224s`).
  - *Verworpen onderdeel*: 48-eval reserve (10%) + `diagStd`-drift veroorzaakten regressie op `mount_endurance` (`20.153s → 22.924s`), wat direct opgelost werd in Gen 5.
- **Gen 3 (Gen 2 + globale Lossless Smoother v2)** — Score `1386.9`, Finish `14/15` — *Verworpen*: globale smoothing over een volledige 20ms NN-stroom werd vaak afgekeurd op `<=0ms` garantie; vervangen door 6-chunk smoothing in Gen 4/5.
- **Gen 2 (Auto-WR Jager met losse transitie-shifts)** — Score `1391.1`, Finish `14/15` — *Verworpen*: te vroege overgang naar 1000Hz + enkele losse transitie verschuiven had te weinig effect op hele bochten; vervangen door Corner-Block WR-Hunter.
- **Gen 1 (Sep-CMA-ES + MAP-Elites + Ghost-Fusion)** — Score `1408.8`, Finish `14/15` — *Herontworpen*: versloeg Gen 0 op 4/5 beste rondetijden (`apex_chicanes -568ms`, `mount_endurance -524ms`), maar 1 seed DNF op `skyline_ramp` door 2 weggenomen ES-slots; MAP-Elites en Ghost-Fusion behouden als parallelle modules zonder ES-slots weg te nemen.
- **Gen 0 (Baseline OpenAI-ES)** — Score `1464.9`, Finish `15/15 (100%)`, Mean `14.301s` — Referentie-checkpoint `checkpoints/gen0.json`.
