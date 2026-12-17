# PolyTrack TAS & AI Utility Mod Menu (v2.2.0)

Een modulaire **Chrome / Edge Manifest V3** extensie voor **PolyTrack** waarmee je lokaal TAS-runs kunt maken, bewerken, opschonen, analyseren én automatisch laten trainen door een **1-Map Multi-Car WASM AI Engine** in een overzichtelijk **2-Koloms Command Center** (zero-scroll) — zonder build-stap en zonder Tampermonkey.

> **Fair-play melding:** Deze tool is uitsluitend bedoeld voor **lokale TAS-runs, AI-onderzoek en oefening**. De ingebouwde **Leaderboard Upload-Blocker** staat standaard aan om te voorkomen dat TAS- of AI-runs per ongeluk naar officiële online leaderboards worden geüpload.

---

## Wat doet deze tool? (Overzicht)

### 1. 2-Koloms Command Center (Zero-Scroll UI)
- Strakke **656px brede 2-koloms interface** op alle tabbladen zodat knoppen, instellingen, live 1-Map Swarm, Fitness-grafiek, Doel-voortgangsbalk en **AI Tijd vs. WR (#1)** tegelijk in beeld staan zonder te scrollen of verspringende knoppen.

### 2. Timing & Frame Control (TAS-basis)
- **Tijdschaal / Slow-Motion (`0.05x` – `2.0x`)**: werkt via een virtuele klok én een Web Worker timing-shim in PolyTrack's eigen `simulation_worker.bundle.js` (inclusief automatische iframe-synchronisatie).
- **Pauzeren & Frame Advance**: bevries de game op één frame (`P`) en stap exact `+1` (`.`) of `+5` (`,`) frames vooruit op `30 / 60 / 120 Hz`.

### 3. 1-Map Multi-Car WASM AI Engine (`AI`-tabblad)
- **Headless WASM CPU-Worker Pool (`1` – `16` workers)**: simuleert tientallen tot honderden bots per generatie parallel op PolyTrack's echte 1000Hz-fysica (tot **120s** horizon voor lange tracks zoals *Mount Eridanus*), zonder extra browsertabs of game-instanties.
- **Drie AI-modi**:
  - **Hybride (`Precisie → NN`)**: optimaliseert eerst de grote lijnen en schakelt daarna over op het Neurale Netwerk.
  - **Closed-Loop Neuraal Netwerk (`MLP 18→24→16→3`, 907 gewichten)**: stuurt live op 18 3D-fysica-, 5-straals weg-lidar- en checkpoint-sensoren met Imitation Pre-Training (Adam + persistente Replay Buffer), **Auto-leer** en OpenAI-ES Reinforcement Learning.
  - **1000Hz Precisie WR-Tuner**: fine-tunet directe input-transities op 1000Hz.
- **Crash-Escape & Progressieve Backtracking (`🔓 Escape`)**: voorkomt muur-loops door bij stagnatie steeds verder vóór een crash terug te stappen (`1.5s`–`7.5s`) met gerichte rem-, brake-drift (`W+S`), coast- en lijn-reset manoeuvres.
- **Live Doel-voortgang & WR-vergelijking**: instelbare streeftijd (standaard `21.999s` voor Summer 1) met live percentage + directe **AI Tijd / WR (#1) / vs WR** weergave in het fitness-overzicht.
- **Seeding, Heatmap & Eco-Modus**: start random of bouw verder op je eigen ronde, WR/Pastebin import of openbare Top 5 ghosts; analyseer tijdverlies-bochten met de **Heatmap vs Ghost**; gebruik **Nacht / Eco-Modus** (~0% GPU) om zuinig door te trainen.

### 4. Live 3D Swarm & Heatmap
- Projecteert alle AI-auto's van de huidige generatie inclusief 3D-rijlijnen, rank-labels en een **tijdverlies-/snelheids-heatmap** live over één enkele PolyTrack 3D-map heen.

### 5. TAS Timeline Editor, 1000Hz Input Smoother, Run Manager, Split Timer & HUD
- **1000Hz Physics-Geverifieerde Lossless Input Smoother**: vervangt 1-frame PWM-geflikker, micro-gaps en micro-taps door strakke inputs met impulsbehoud en verifieert elke stap in de 1000Hz WASM-engine met **0ms tijdverlies-garantie** (inclusief **↩ Undo**).
- **TAS Timeline Editor**: bewerk elk frame-event (`DOWN`/`UP`, toets, frame), verschuif alle frames (`-5f / -1f / +1f / +5f`), speel direct af op 1000Hz en importeer/exporteer (JSON, CSV, Pastebin, PolyTrack replay strings).
- **Run Manager, Lokale Split Timer & Uitgebreide HUD**: sla runs op per track, meet lokale splits met PB-delta's en bekijk live WASD/Space Input Display, Input History Feed en Bot HUD.

---

## Hoe werkt het Closed-Loop Neurale Netwerk?

```mermaid
flowchart TD
    subgraph Loop["1. Closed-Loop Rijden (1000Hz WASM)"]
        SIM["PolyTrack 1000Hz WASM Fysica"] --> SENS["18 Live Sensoren (3D-fysica + 5-straals Lidar + Checkpoints)"]
        SENS --> H1["Hidden Layer 1: 24 neuronen (tanh)"]
        H1 --> H2["Hidden Layer 2: 16 neuronen (tanh)"]
        H2 --> OUT["Output Layer: 3 waarden (Throttle, Steer, Brake/Drift)"]
        OUT --> KEYS["Discrete Controls (W / A / S / D)"]
        KEYS --> SIM
    end

    subgraph Pretrain["2. Imitation Pre-Training"]
        SRC["Voorbeeld-rondes (Eigen / Editor / Top 5 Ghosts)"] --> BUF["Persistente Replay Buffer (max 10 runs / 2400 samples)"]
        BUF --> BP["Mini-batch Adam + MSE Backprop (Steer 1.6x gewicht)"]
        BP --> MEAN
    end

    subgraph RL["3. OpenAI-ES Reinforcement Learning"]
        MEAN["Session Mean + Champion (907 gewichten)"] --> GEN["Generatie (Champion, Mean, Elites, Escape, +e/-e paren)"]
        GEN --> POOL["Headless WASM Worker Pool (1-16 CPU workers)"]
        POOL --> FIT["Fitness (Finish tijd / Checkpoints / Overlevingsbonus)"]
        FIT --> RANK["Centered Rank-Shaping (-0.5 tot +0.5)"]
        RANK --> ADAM["Adam Gradiënt-stap + Adaptieve Sigma"]
        ADAM --> MEAN
        FIT -->|"Nieuwe Champion"| BUF
        FIT -->|"Optioneel fijn-afstellen"| TUNER["1000Hz Precisie WR-Tuner"]
    end
```

---

## Update Log (Changelog)

### v2.2.0 (2026-12-17)
- **Menu Overhaul (Optie A — 2-Koloms Command Center):** alle 6 tabbladen opnieuw ingedeeld in een strakke `656px` brede 2-koloms layout zonder scrollen en met vaste hoogtes zodat knoppen tijdens het evolven nooit meer verschuiven.
- **1000Hz Physics-Geverifieerde Lossless Input Smoother:** nieuw in het **Editor**-tabblad — verwijdert 1-frame ruis, micro-gaps en PWM-geflikker met impuls- & zwaartepuntbehoud, buur-compensatie, volgende-bocht rescue pass, live WASM-verificatie met instelbaar `Max verlies` (standaard `0ms`) en 1-klik **↩ Undo**.
- **Anti-Crash-Loop & 120s Horizon (o.a. voor Mount Eridanus):**
  - Maximale horizon verhoogd van `45s` → **`120s`** in evolutie, UI, WASM reference/imitation pools en smoother.
  - Progressieve **Crash-Backtracking (`1.5s`–`7.5s` vóór de crash)** met expliciete rem (`S`), brake-drift (`W+S`), coast en lijn-reset manoeuvres, plus een nieuwe **🔓 Escape**-knop in het AI-tabblad.
  - Overlevingsbonus (`+3500`) + hogere crash-straf (`-4500`) zodat schone bochten winnen van vol-gas muur-slammers, plus NN Escape Explorers bij stagnatie.
- **AI Tijd vs. Wereldrecord & Doel-Voortgangsbalk:**
  - Live **🎯 Doel-voortgangsbalk** (standaard `21.999s`, vrij aanpasbaar) met percentage en resterende milliseconden.
  - Nieuwe **AI Tijd / WR (#1) / vs WR** balk direct boven de Swarm- & Fitness-grafiek.

### v2.1.0 (2026-12-16)
- **1-Map Multi-Car Headless WASM Pool (`physics-pool.js`):** tot 16 parallelle 1000Hz WASM CPU-workers zonder extra iframes/tabs.
- **Closed-Loop Neuraal Netwerk (`nn-engine.js`):** 18-sensor MLP (`18→24→16→3`), Imitation Pre-Training met persistente Replay Buffer, Auto-leer, OpenAI-ES en Hybride modus.
- **Live 3D Swarm & Tijdverlies-Heatmap (`swarm-3d.js`):** 3D-auto's, trails en rode tijdverlies-hotspots over één enkele map, plus **Nacht / Eco-Modus**, **Auto-Respawn** en **Leaderboard Upload-Blocker**.

### v2.0.0 (2026-12-15)
- Initiële Chrome / Edge Manifest V3 extensie met Web Worker timing-shim (`clock-engine.js`), TAS Timeline Editor, Run Manager, lokale Split Timer, uitgebreide HUD en basis Genetisch Algoritme.

---

## Projectstructuur

```text
polytrack-tas-mod/
├── manifest.json                 # Chrome / Edge Manifest V3 (v2.2.0)
├── icons/                        # Extensie-iconen (16, 48, 128px)
├── src/
│   ├── injected/
│   │   ├── clock-engine.js       # Virtuele klok, Worker-shim, telemetrie & iframe-sync
│   │   ├── swarm-3d.js           # Live 3D multi-car swarm & heatmap overlay
│   │   ├── physics-pool.js       # Headless 1000Hz WASM CPU-worker pool & replay encoder
│   │   ├── tas-core.js           # TAS-recorder/editor, 1000Hz Input Smoother, Runs & Splits
│   │   ├── nn-engine.js          # Closed-Loop MLP Neuraal Netwerk (Imitation + OpenAI-ES)
│   │   ├── ai-evolver.js         # Hybride / NN / 1000Hz evolutie, Crash-Escape & Eco-Modus
│   │   ├── ui-styles.js          # 2-Koloms Command Center CSS & HUD styling
│   │   └── ui-overlay.js         # Modulair 6-tab 2-koloms UI-paneel & HUD
│   ├── content/
│   │   └── bridge.js             # Bridge tussen pagina, popup en chrome.storage
│   └── popup/
│       ├── popup.html
│       ├── popup.css
│       └── popup.js
└── polytrack-tas-utility.user.js # Originele standalone userscript (optioneel)
```

---

## Installeren in Chrome of Edge

1. Open `chrome://extensions` (Chrome) of `edge://extensions` (Edge).
2. Zet **Ontwikkelaarsmodus** (*Developer mode*) rechtsboven **aan**.
3. Klik op **Uitgepakte extensie laden** (*Load unpacked*) en selecteer de projectmap `polytrack-tas-mod`.
4. Open `https://polytrack-game.com/` — het mod menu laadt automatisch.

---

## Sneltoetsen

| Toets | Actie |
| :--- | :--- |
| `F2` | Menu tonen / verbergen |
| `P` | Pauzeren / hervatten (TAS Freeze) |
| `.` | +1 frame vooruit |
| `,` | +5 frames vooruit |
| `[` / `]` | Tijdschaal `-0.1x` / `+0.1x` |
| `B` | Start timer / nieuwe Split vastleggen |
