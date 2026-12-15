# PolyTrack TAS & Utility Mod Menu (Chrome / Edge Extensie)

Een modulaire **Manifest V3** browser-extensie voor **PolyTrack** met een compleet client-side TAS- en oefenpakket — zonder build-stap en zonder Tampermonkey.

> **Fair-play melding:** Deze extensie is uitsluitend bedoeld voor **lokale TAS-runs, experimenteren en oefenen**. Dien geen TAS- of vertraagde runs in op officiële online leaderboards.

## Functies

1. **Control & Verbeterde Timing-Engine (incl. Iframe-sync)**
   - Tijdschaal / Slow-Motion (`0.05x` – `2.0x`) met snelle presets.
   - Pauzeren & Frame Advance (`+1` en `+5` frames, instelbaar op `30Hz` / `60Hz` / `120Hz`).
   - Synchroniseert automatisch met ingesloten game-iframes (`all_frames: true`).
2. **TAS Timeline Editor**
   - Neem inputs op per frame en bewerk elk event direct in de UI (frame-nummer, toets, `DOWN`/`UP`, verwijderen).
   - Verschuif alle frames met `-5f`, `-1f`, `+1f` of `+5f`, plus Export/Import JSON.
3. **Run Manager (Profielen per Track)**
   - Sla meerdere TAS-runs lokaal op per tracknaam, laad ze met één klik, dupliceer of verwijder ze.
4. **Lokale Split Timer**
   - Virtuele-tijd timer (blijft accuraat bij slow-motion en pauzeren).
   - Auto-arm bij `R` (restart) en auto-start op `W` / `↑`, plus PB-opslag en live delta (`-0.142s` / `+0.085s`).
5. **Uitgebreide HUD**
   - Live WASD/Space Input Display, Input Geschiedenis Feed (met frame-duur), Mini Split Timer HUD en status-badge (`PAUSED`, `0.25x`, `REC`, `TAS`).
6. **AI Evolve & Parallelle Multi-Bot Arena (Genetisch Algoritme)**
   - Traint automatisch TAS-scripts generatie op generatie (standaard **25 bots/generatie**) met selectie, crossover en gerichte mutaties.
   - **Parallelle Arena (`4x / 6x / 9x / 12x` bots tegelijk)**: laat meerdere bots gelijktijdig rijden in eigen geïsoleerde lanes met live 25-bot swarm canvas en fitness-grafiek.

## Projectstructuur

```text
polytrack-tas-mod/
├── manifest.json                 # Chrome / Edge Manifest V3
├── icons/                        # Extensie-iconen (16, 48, 128px)
├── src/
│   ├── injected/
│   │   ├── clock-engine.js       # Virtuele klok, Worker-shim, telemetrie & iframe-sync
│   │   ├── tas-core.js           # TAS-recorder/editor, Run Manager & Split Timer
│   │   ├── ai-evolver.js         # Genetisch algoritme & Parallelle Multi-Bot Arena
│   │   ├── ui-styles.js          # CSS voor het menu & de HUD
│   │   └── ui-overlay.js         # Modulair 6-tab UI-paneel & HUD
│   ├── content/
│   │   └── bridge.js             # Bridge tussen pagina, popup en chrome.storage
│   └── popup/
│       ├── popup.html
│       ├── popup.css
│       └── popup.js
└── polytrack-tas-utility.user.js # Originele standalone userscript (optioneel)
```

## Installeren in Chrome of Edge

1. Open `chrome://extensions` (in Chrome) of `edge://extensions` (in Edge).
2. Zet **Ontwikkelaarsmodus** (*Developer mode*) rechtsboven **aan**.
3. Klik op **Uitgepakte extensie laden** (*Load unpacked*).
4. Selecteer deze map: `C:\Users\Dybev\.gemini\antigravity\scratch\polytrack-tas-mod`.
5. Open `https://polytrack-game.com/` — het menu laadt automatisch!

## Sneltoetsen

| Toets | Actie |
| :--- | :--- |
| `F2` | Menu tonen / verbergen |
| `P` | Pauzeren / hervatten (TAS Freeze) |
| `.` | +1 frame vooruit |
| `,` | +5 frames vooruit |
| `[` / `]` | Tijdschaal `-0.1x` / `+0.1x` |
| `B` | Start timer / nieuwe Split vastleggen |
