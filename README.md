# TAS Antigravity v3.0 — PolyTrack Command Deck (Manifest V3)

**TAS Antigravity** is een zelfstandige, volgende-generatie **Chrome / Edge Manifest V3 browser-extensie** voor PolyTrack, gebouwd met een **Antigravity Sci-Fi / F1 Pit-Wall Command Deck** interface, een **Gen 5 Dual-Scale 1000Hz WASM AI-engine**, live **3D WebGL-overlays**, **MAP-Elites 3×3 niche-archief**, **Ghost-Fusion sector-stitcher**, **Live AI Race-Engineer**, en de vertrouwde **Fair-Play Leaderboard Upload-Blocker** (standaard **AAN**).

> **100% Geïsoleerd Project:** Deze extensie gebruikt uitsluitend de eigen namespace `window.__TASAntigravity`, eigen opslagsleutels (`ag_tas_*`, `ag_ai_*`) en eigen berichtkanalen (`__agTasBridge`, `__agPopup`). De oude `polytrack-tas-mod` map is alleen-lezen gebruikt als referentie en volledig ongewijzigd gelaten.

---

## Kernfeatures

### 1. Next-Gen 1000Hz Multi-Brain AI (Gen 5 Dual-Scale Champion)
- **Dual-Scale Antithetic ES (`nn-engine.js` & `ag-ai-brains.js`)**: Zodra de AI de finish haalt, splitst de populatie automatisch in 50% fijne apex-paren (`0.52×σ` rond `bestWeights`) en 50% macro-exploratie (`1.0×σ` rond `mean`). In onze Chromium V8-benchmarks leverde dit **15/15 (100%) finishes**, **-803ms gemiddelde rondetijdwinst**, **-77% minder muur-hits** en **-27.6% minder stuurruis** op ten opzichte van de Gen 0 baseline!
- **Sep-CMA-ES**: Mean-normalized diagonale covariantie-adaptatie met evolution path voor gerichte per-weight aanpassing.
- **MAP-Elites 3×3 Niche-Archief**: Slaat gelijktijdig 9 verschillende rijstijlen op (`Grip-Lijn / Gebalanceerd / Drift-Lijn` × `Ultra-Strak / Actief / Agressief`) zodat de AI nooit vastloopt op één lokaal plateau.
- **Ghost-Fusion Sector-Stitcher**: Combineert automatisch de snelste individuele checkpoint-sectoren uit het MAP-Elites archief via time-warped splicing en berekent live de **Theoretical Optimal Lap**.
- **Corner-Block 1000Hz WR-Hunter + `<=0ms` Lossless Smoother v2**: Verschuift volledige bocht-blokken met ripple time-warp en vlakt micro-jitter (stuur/gas) af met strikte `<=0ms` physics-verificatie en volledige Brake-Drift (`W+S`) bescherming.
- **Live AI Race-Engineer (F1 Pit-Wall Radio)**: Geeft live coaching-callouts, F1-kwaliteitsscore (`S+`, `S`, `A`, `B`, `C`), gat tot WR en theoretische sectorwinst.

### 2. Antigravity Sci-Fi / F1 Pit-Wall Command Deck
- **Zero-Scroll 2-Koloms Glassmorphism Deck (`716px`)** met drag-handle, live 1000Hz Piano-Roll canvas, interactieve 3×3 MAP-Elites grid en 6 tabs: `AI Deck`, `Pit-Wall`, `Piano-Roll`, `Ghosts`, `Runs`, `HUD & Lab`.
- **3 Live Thema's**:
  1. `Antigravity Neon` (Obsidian + Cyan/Violet)
  2. `F1 Pit-Wall` (Telemetry Carbon + Papaya/Emerald)
  3. `Stealth Carbon` (Minimalistisch Donker + IJsblauw)
- **Zwevende HUD's & 3D WebGL Overlays**:
  - **3D Glowing Racing Line Ribbon** (snelheids- & drift-kleurgradiënt)
  - **3D Brake-Point & Apex Chevrons (`>>>`)**
  - **3D Multi-Car Neon Swarm + Crash Shockwaves + Time-Loss Heatmap**
  - **F1 G-Force Telemetry Radar**, **Speed HUD**, **Live WASD / Bot-Input HUD** en **Pit-Wall Radio Toast**

### 3. 🚗 DaBaby Convertible Car Mod ("LESS GOOO!!" Edition)
- **Live 3D-geprojecteerde DaBaby Convertible in PolyTrack (`src/injected/dababy-car.js`)**: projecteert realtime over jouw auto (en optioneel over de #1 AI Champion) met draaiende 24K gouden velgen, zonnebril-voorruit, diamond-teeth grille, dubbele uitlaatvlammen en zwevende `"LESS GOOO!!"` hype-bursts.
- **Direct bestuurbaar in de Preview (`preview-menu.ps1`)**: stuur en drift zelf met `WASD` / pijltjes, `Space` voor Turbo Boost en `H` voor de ingebouwde offline **Web Audio 808 Bass + Trap Horn**.
- **3 Stijlen & Schaal**: `Classic Convertible`, `24K Gold Drip`, `Cyber Antigravity`, schaal `0.8×–2.0×`, direct schakelbaar via de **`🚗 DaBaby`** knop in de Command Deck header of onder `HUD & Lab`.

### 4. Fair-Play & Veiligheid
- **Fair-Play Leaderboard Upload-Blocker** (dezelfde zichtbare schildknop als in het vorige menu, standaard **AAN**): blokkeert automatisch score-uploads via de XHR-shim zodat lokale oefening en TAS-experimenten nooit op online leaderboards belanden.
- Openbare leaderboard-ghosts worden alleen-lezen gebruikt als oefen- en trainingsreferentie.

---

## Snel Starten

### Optie A — Direct Live Menu Previewen (zonder extensie te installeren)
Open het volledige **TAS Antigravity Command Deck** direct in Chrome/Edge op een interactieve sci-fi testbaan met voorgevulde telemetrie, 3×3 MAP-Elites en Piano-Roll:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\Dybev\Documents\PolyTrack Antigravity TAS\preview-menu.ps1"
```

### Optie B — Laden als Chrome / Edge Extensie voor PolyTrack
1. Open `chrome://extensions` (Google Chrome) of `edge://extensions` (Microsoft Edge).
2. Zet rechtsboven **Ontwikkelaarsmodus / Developer mode** aan.
3. Klik op **Uitgepakte extensie laden / Load unpacked**.
4. Selecteer de map:
   `C:\Users\Dybev\Documents\PolyTrack Antigravity TAS`
5. Open PolyTrack (`polytrack-game.com` of `kodub.com`) — het **TAS Antigravity Command Deck** verschijnt direct in beeld.

### Optie C — Autonome Chromium V8 Self-Test & Benchmarks Draaien
Alle extensie-modules worden direct in echte headless Chromium V8 gedraaid en geverifieerd:
```powershell
# Alleen de 14 functionele self-tests (duurt ~3 seconden)
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\Dybev\Documents\PolyTrack Antigravity TAS\run-selftest.ps1" -Mode test

# Volledige self-tests + Gen 5 benchmark op 5 tracks x 3 vaste seeds (42, 1337, 2026)
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\Dybev\Documents\PolyTrack Antigravity TAS\run-selftest.ps1" -Mode all -Gen 5 -Budget 480
```

---

## Sneltoetsen in PolyTrack

| Toets | Functie |
|---|---|
| `F9` / `Alt+T` | Toon / verberg TAS Antigravity Command Deck |
| `Space` | Pauzeer / hervat virtuele klok (Frame-Step modus) |
| `.` (punt) | 1 frame vooruit stappen |
| `Alt+1` / `Alt+2` / `Alt+3` | Schakel live thema (Neon / Pit-Wall / Stealth) |
| `Alt+R` | Start / stop TAS-opname |
| `Alt+P` | Start / stop exacte 1000Hz playback |

---

## Projectstructuur

```text
PolyTrack Antigravity TAS/
├── manifest.json                  # Chrome/Edge MV3 manifest (v3.0.0)
├── README.md                      # Deze handleiding
├── STATUS.md                      # Benchmarktabel Gen 0..Gen 5, testresultaten & status
├── CHANGELOG.md                   # Generatie-voor-generatie changelog (wins & verworpen regressies)
├── preview-menu.ps1               # Lokale startmethode voor live UI-preview in de browser
├── run-selftest.ps1               # Autonome Chromium V8 self-test & benchmark runner
├── icons/                         # Custom Antigravity cyan/violet chevron iconen (16/48/128px)
├── checkpoints/                   # Reproduceerbare JSON-checkpoints (gen0.json .. gen5.json + comparison.json)
├── tests/
│   ├── sim-bench.js               # Deterministische 1000Hz 5-track benchmark testbench
│   ├── selftest.html              # Headless Chromium V8 test & benchmark harness
│   └── preview.html               # Interactieve browser-preview van het volledige Command Deck
└── src/
    ├── content/bridge.js          # Geïsoleerde MV3 bridge (__agTasBridge / __agPopup)
    ├── popup/                     # Extensie-popup (popup.html / popup.css / popup.js)
    └── injected/
        ├── clock-engine.js        # Virtuele klok, worker-shim, Fair-Play upload-blocker (default ON)
        ├── physics-pool.js        # Headless 1000Hz WASM worker-pool & .ptrec encoder
        ├── tas-core.js            # TAS recorder, universal importer & lossless smoother
        ├── nn-engine.js           # MLP 18->24->16->3 + Backprop + Gen 5 Dual-Scale Antithetic ES
        ├── ag-ai-brains.js        # Sep-CMA-ES, MAP-Elites 3x3, Ghost-Fusion, Corner-Block WR-Hunter
        ├── ag-race-engineer.js    # Live F1 Pit-Wall AI Race-Engineer & grading
        ├── ai-evolver.js          # 1-map WASM evolutie-orchestrator + MAP-Elites & Ghost-Fusion
        ├── swarm-3d.js            # 3D Racing Line Ribbon, Brake Chevrons, Neon Swarm & Heatmap
        ├── ui-styles.js           # 3-thema Sci-Fi / F1 Pit-Wall glassmorphism CSS
        └── ui-overlay.js          # Antigravity Command Deck, Piano-Roll, MAP-Elites UI & HUD's
```
