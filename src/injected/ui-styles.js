(function () {
  'use strict';

  const ns = window.__TASAntigravity;
  if (!ns || !ns.isTopFrame) return;

  const STYLE_ID = 'ag-tas-styles-v3';

  const CSS = `
  /* =======================================================================
     TAS ANTIGRAVITY — SCI-FI / F1 PIT-WALL COMMAND DECK (v3.0)
     3 Live Thema's: data-ag-theme="neon" | "f1" | "carbon"
     ======================================================================= */
  #ag-root {
    --ag-bg: rgba(7, 11, 20, 0.90);
    --ag-card: rgba(14, 21, 36, 0.84);
    --ag-card-2: rgba(19, 29, 49, 0.88);
    --ag-border: rgba(0, 240, 255, 0.24);
    --ag-border-soft: rgba(148, 163, 184, 0.16);
    --ag-accent: #00f0ff;
    --ag-accent-2: #a855f7;
    --ag-good: #10b981;
    --ag-warn: #f59e0b;
    --ag-bad: #f43f5e;
    --ag-text: #eef6ff;
    --ag-muted: #8ea2c2;
    --ag-glow: 0 0 28px rgba(0, 240, 255, 0.16), 0 18px 46px rgba(0, 0, 0, 0.65);
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    color: var(--ag-text);
    font-size: 12px;
    line-height: 1.35;
    user-select: none;
  }
  #ag-root[data-ag-theme="f1"] {
    --ag-bg: rgba(10, 10, 14, 0.93);
    --ag-card: rgba(20, 20, 27, 0.88);
    --ag-card-2: rgba(28, 28, 38, 0.92);
    --ag-border: rgba(239, 68, 68, 0.34);
    --ag-accent: #ef4444;
    --ag-accent-2: #c026d3;
    --ag-good: #22c55e;
    --ag-glow: 0 0 28px rgba(239, 68, 68, 0.18), 0 18px 46px rgba(0, 0, 0, 0.72);
  }
  #ag-root[data-ag-theme="carbon"] {
    --ag-bg: rgba(11, 15, 22, 0.91);
    --ag-card: rgba(18, 24, 35, 0.86);
    --ag-card-2: rgba(25, 33, 48, 0.90);
    --ag-border: rgba(56, 189, 248, 0.25);
    --ag-accent: #38bdf8;
    --ag-accent-2: #14b8a6;
    --ag-glow: 0 14px 36px rgba(0, 0, 0, 0.62);
  }
  #ag-root * { box-sizing: border-box; }

  /* Floating Re-Open Pill */
  #ag-open-btn {
    position: fixed; top: 12px; right: 14px; z-index: 2147483645;
    display: none; align-items: center; gap: 7px;
    padding: 7px 14px; border-radius: 999px;
    background: var(--ag-bg); backdrop-filter: blur(14px);
    border: 1px solid var(--ag-accent); color: var(--ag-accent);
    font-weight: 800; font-size: 11.5px; letter-spacing: 0.6px; cursor: pointer;
    box-shadow: var(--ag-glow);
  }

  /* Main 2-Column Sci-Fi Command Deck */
  #ag-panel {
    position: fixed; top: 14px; right: 14px; z-index: 2147483645;
    width: 716px; max-width: calc(100vw - 24px);
    background: var(--ag-bg);
    backdrop-filter: blur(18px) saturate(140%);
    -webkit-backdrop-filter: blur(18px) saturate(140%);
    border: 1px solid var(--ag-border);
    border-radius: 14px;
    box-shadow: var(--ag-glow);
    display: flex; flex-direction: column; overflow: hidden;
  }

  .ag-header {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 8px 12px;
    background: linear-gradient(90deg, rgba(0, 240, 255, 0.10), rgba(168, 85, 247, 0.12), rgba(7, 11, 20, 0.4));
    border-bottom: 1px solid var(--ag-border);
    cursor: grab;
  }
  .ag-header:active { cursor: grabbing; }
  .ag-brand { display: flex; align-items: center; gap: 9px; }
  .ag-emblem {
    width: 28px; height: 28px; border-radius: 8px;
    background: linear-gradient(135deg, var(--ag-accent), var(--ag-accent-2));
    color: #050811; font-weight: 900; font-size: 12px;
    display: grid; place-items: center;
    box-shadow: 0 0 14px rgba(0, 240, 255, 0.4);
  }
  .ag-title { font-weight: 900; font-size: 13px; letter-spacing: 0.9px; color: var(--ag-accent); }
  .ag-sub { font-size: 10px; color: var(--ag-muted); letter-spacing: 0.3px; }
  .ag-hdr-actions { display: flex; align-items: center; gap: 6px; }

  /* Fair-Play Shield Toggle Button (exact zelfde werking als vorig menu!) */
  .ag-fp-btn {
    padding: 4px 9px; border-radius: 999px; font-size: 10.5px; font-weight: 700; cursor: pointer;
    border: 1px solid rgba(16, 185, 129, 0.55); background: rgba(16, 185, 129, 0.14); color: #6ee7b7;
    transition: all 0.15s ease;
  }
  .ag-fp-btn.off {
    border-color: rgba(244, 63, 94, 0.65); background: rgba(244, 63, 94, 0.18); color: #fda4af;
  }

  .ag-dababy-btn {
    padding: 4px 9px; border-radius: 999px; font-size: 10.5px; font-weight: 800; cursor: pointer;
    border: 1px solid rgba(250, 204, 21, 0.40); background: rgba(250, 204, 21, 0.10); color: #fde047;
    transition: all 0.15s ease;
  }
  .ag-dababy-btn.on {
    border-color: #fde047;
    background: linear-gradient(135deg, rgba(250, 204, 21, 0.34), rgba(245, 158, 11, 0.32));
    color: #fffbeb;
    box-shadow: 0 0 14px rgba(250, 204, 21, 0.45);
  }

  .ag-icon-btn {
    padding: 4px 8px; border-radius: 7px; border: 1px solid var(--ag-border-soft);
    background: var(--ag-card); color: var(--ag-text); cursor: pointer; font-size: 11px; font-weight: 700;
  }
  .ag-icon-btn:hover { border-color: var(--ag-accent); color: var(--ag-accent); }

  /* Tabs (4 overzichtelijke hoofd-tabs) */
  .ag-tabs {
    display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px;
    padding: 6px 10px; background: rgba(6, 10, 18, 0.65); border-bottom: 1px solid var(--ag-border-soft);
  }
  .ag-tab {
    padding: 6px 4px; border-radius: 7px; border: 1px solid transparent;
    background: transparent; color: var(--ag-muted); font-size: 11px; font-weight: 700;
    cursor: pointer; text-align: center; transition: all 0.14s ease;
  }
  .ag-tab:hover { color: var(--ag-text); background: rgba(255, 255, 255, 0.04); }
  .ag-tab.active {
    background: linear-gradient(135deg, rgba(0, 240, 255, 0.16), rgba(168, 85, 247, 0.18));
    border-color: var(--ag-accent); color: #fff;
    box-shadow: inset 0 0 12px rgba(0, 240, 255, 0.14);
  }

  /* 2-Column Zero-Scroll Body */
  .ag-body { padding: 10px; height: 506px; overflow: hidden; }
  .ag-pane { display: none; height: 100%; }
  .ag-pane.active { display: grid; grid-template-columns: 1fr 1.06fr; gap: 10px; }
  .ag-col { display: flex; flex-direction: column; gap: 8px; min-width: 0; height: 100%; overflow: hidden; }

  .ag-card {
    background: var(--ag-card); border: 1px solid var(--ag-border-soft);
    border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px;
  }
  .ag-card.glow { border-color: var(--ag-border); }
  .ag-card.grow { flex: 1; min-height: 0; overflow: hidden; }
  .ag-card-title {
    display: flex; justify-content: space-between; align-items: center;
    font-size: 10.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.7px; color: var(--ag-accent);
  }

  .ag-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .ag-grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
  .ag-grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; }
  .ag-grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; }
  .ag-muted { color: var(--ag-muted); font-size: 11px; }
  .ag-mono { font-family: ui-monospace, Consolas, monospace; }

  /* Buttons & Inputs */
  .ag-btn {
    padding: 6px 8px; border-radius: 7px; border: 1px solid var(--ag-border-soft);
    background: var(--ag-card-2); color: var(--ag-text); font-size: 11px; font-weight: 700;
    cursor: pointer; transition: all 0.12s ease; text-align: center;
  }
  .ag-btn:hover { border-color: var(--ag-accent); filter: brightness(1.12); }
  .ag-btn-primary {
    background: linear-gradient(135deg, #0284c7, #7c3aed); border-color: var(--ag-accent); color: #fff;
  }
  .ag-btn-good { background: rgba(16, 185, 129, 0.22); border-color: rgba(16, 185, 129, 0.6); color: #6ee7b7; }
  .ag-btn-warn { background: rgba(245, 158, 11, 0.22); border-color: rgba(245, 158, 11, 0.6); color: #fcd34d; }
  .ag-btn-bad { background: rgba(244, 63, 94, 0.22); border-color: rgba(244, 63, 94, 0.6); color: #fda4af; }
  .ag-btn-plasma { background: rgba(168, 85, 247, 0.22); border-color: rgba(168, 85, 247, 0.65); color: #e9d5ff; }
  .ag-btn-sm { padding: 4px 6px; font-size: 10.5px; }

  .ag-input, .ag-select, .ag-textarea {
    background: rgba(6, 10, 18, 0.85); color: var(--ag-text);
    border: 1px solid var(--ag-border-soft); border-radius: 6px; padding: 4px 7px;
    font-size: 11px; font-family: inherit;
  }
  .ag-select { cursor: pointer; }
  .ag-textarea { width: 100%; resize: none; font-family: ui-monospace, Consolas, monospace; font-size: 10.5px; }
  input[type="range"].ag-range { width: 100%; accent-color: var(--ag-accent); cursor: pointer; }

  /* F1 Telemetry KPI Strip */
  .ag-f1-strip {
    display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px;
  }
  .ag-kpi {
    background: rgba(6, 10, 18, 0.72); border: 1px solid var(--ag-border-soft);
    border-radius: 7px; padding: 5px 6px; text-align: center;
  }
  .ag-kpi span { display: block; font-size: 9px; color: var(--ag-muted); text-transform: uppercase; letter-spacing: 0.4px; }
  .ag-kpi strong { font-family: ui-monospace, Consolas, monospace; font-size: 12px; color: var(--ag-text); }
  .ag-kpi.cyan strong { color: var(--ag-accent); }
  .ag-kpi.good strong { color: var(--ag-good); }
  .ag-kpi.plasma strong { color: #d8b4fe; }
  .ag-kpi.warn strong { color: var(--ag-warn); }

  /* Progress Bar */
  .ag-prog-wrap { height: 7px; border-radius: 999px; background: rgba(30, 41, 59, 0.9); overflow: hidden; }
  .ag-prog-bar {
    height: 100%; width: 0%;
    background: linear-gradient(90deg, var(--ag-accent-2), var(--ag-accent), var(--ag-good));
    transition: width 0.25s ease;
  }

  /* MAP-Elites 3x3 Niche Grid */
  .ag-map-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; }
  .ag-niche {
    padding: 5px 4px; border-radius: 6px; text-align: center; cursor: pointer;
    border: 1px solid rgba(148, 163, 184, 0.14); background: rgba(6, 10, 18, 0.65);
    font-size: 9.5px; transition: all 0.12s ease;
  }
  .ag-niche.filled { border-color: rgba(0, 240, 255, 0.42); background: rgba(0, 240, 255, 0.10); }
  .ag-niche.best { border-color: #10b981; background: rgba(16, 185, 129, 0.18); box-shadow: 0 0 10px rgba(16, 185, 129, 0.25); }
  .ag-niche .nl { display: block; color: var(--ag-muted); font-size: 8.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ag-niche .nt { font-family: ui-monospace, Consolas, monospace; font-weight: 800; color: #fff; font-size: 10.5px; }

  /* Live Pit-Wall Race-Engineer Radio Feed */
  .ag-radio-feed {
    display: flex; flex-direction: column; gap: 4px; overflow-y: auto; flex: 1; min-height: 0;
    padding-right: 2px;
  }
  .ag-radio-msg {
    padding: 4px 7px; border-radius: 6px; font-size: 10.5px;
    background: rgba(6, 10, 18, 0.78); border-left: 3px solid var(--ag-accent);
  }
  .ag-radio-msg.good { border-left-color: var(--ag-good); }
  .ag-radio-msg.warn { border-left-color: var(--ag-warn); }
  .ag-radio-msg.plasma { border-left-color: var(--ag-accent-2); background: rgba(168, 85, 247, 0.11); }
  .ag-radio-tag { font-weight: 800; font-family: ui-monospace, Consolas, monospace; margin-right: 5px; color: var(--ag-accent); }

  /* Canvases inside Command Deck */
  .ag-canvas {
    width: 100%; border-radius: 7px; background: rgba(5, 8, 16, 0.92);
    border: 1px solid var(--ag-border-soft); display: block;
  }

  .ag-scroll { overflow-y: auto; flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 4px; }
  .ag-event-row { display: grid; grid-template-columns: 62px 1fr 62px 24px; gap: 4px; align-items: center; }

  /* =======================================================================
     FLOATING F1 PIT-WALL TELEMETRY HUDS (pointer-events: none!)
     ======================================================================= */
  #ag-hud-wasd {
    position: fixed; left: 16px; bottom: 16px; z-index: 2147483640;
    pointer-events: none; display: flex; flex-direction: column; gap: 5px; align-items: center;
    padding: 9px 11px; border-radius: 12px;
    background: var(--ag-bg); backdrop-filter: blur(12px);
    border: 1px solid var(--ag-border); box-shadow: var(--ag-glow);
  }
  .ag-wasd-grid { display: grid; grid-template-columns: repeat(3, 30px); gap: 4px; }
  .ag-k {
    width: 30px; height: 30px; border-radius: 6px; display: grid; place-items: center;
    background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(148, 163, 184, 0.25);
    color: var(--ag-muted); font-weight: 800; font-size: 12px;
  }
  .ag-k.active {
    background: linear-gradient(135deg, var(--ag-accent), var(--ag-accent-2));
    color: #050811; border-color: #fff; box-shadow: 0 0 12px var(--ag-accent);
  }
  .ag-src-tag { font-size: 9.5px; font-weight: 800; letter-spacing: 0.6px; color: var(--ag-accent); font-family: ui-monospace, monospace; }

  #ag-hud-gforce {
    position: fixed; right: 16px; bottom: 16px; z-index: 2147483640;
    pointer-events: none; display: flex; align-items: center; gap: 10px;
    padding: 8px 12px; border-radius: 12px;
    background: var(--ag-bg); backdrop-filter: blur(12px);
    border: 1px solid var(--ag-border); box-shadow: var(--ag-glow);
  }
  #ag-hud-radio-toast {
    position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
    z-index: 2147483642; pointer-events: none; display: none;
    padding: 6px 14px; border-radius: 999px;
    background: var(--ag-bg); backdrop-filter: blur(14px);
    border: 1px solid var(--ag-accent); color: #fff;
    font-size: 11.5px; font-weight: 700; box-shadow: var(--ag-glow);
  }
  `;

  function inject() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  if (document.head || document.documentElement) inject();
  else document.addEventListener('DOMContentLoaded', inject);

  ns.uiStylesInitialized = true;
  ns.uiStyles = { version: 3, inject };
})();
