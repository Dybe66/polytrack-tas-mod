(function () {
  'use strict';

  const ns = window.__PolyTrackTAS;
  if (!ns || !ns.isTopFrame) return;

  ns.UI_CSS = `
    #pt-tas-root {
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      color: #f1f5f9;
      z-index: 2147483647;
      position: fixed;
      inset: 0;
      pointer-events: none;
    }
    #pt-tas-root * {
      box-sizing: border-box;
    }

    /* Main Panel — Optie A: 2-Koloms Command Center */
    #pt-tas-panel {
      pointer-events: auto;
      position: fixed;
      top: 14px;
      right: 14px;
      width: min(656px, calc(100vw - 24px));
      max-height: calc(100vh - 28px);
      background: rgba(15, 23, 42, 0.93);
      backdrop-filter: blur(14px);
      border: 1px solid rgba(148, 163, 184, 0.28);
      border-radius: 12px;
      box-shadow: 0 18px 46px rgba(0, 0, 0, 0.6);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      user-select: none;
    }
    .pt-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 12px;
      background: rgba(30, 41, 59, 0.96);
      border-bottom: 1px solid rgba(148, 163, 184, 0.2);
      cursor: move;
      font-weight: 600;
      font-size: 12.5px;
    }
    .pt-badge {
      font-size: 10px;
      background: #3b82f6;
      color: #fff;
      padding: 2px 6px;
      border-radius: 999px;
      margin-left: 6px;
      font-weight: 700;
    }
    .pt-close {
      background: none;
      border: none;
      color: #94a3b8;
      cursor: pointer;
      font-size: 18px;
      line-height: 1;
      padding: 0 4px;
    }
    .pt-close:hover { color: #fff; }

    /* Tabs */
    .pt-tabs {
      display: flex;
      background: rgba(15, 23, 42, 0.9);
      border-bottom: 1px solid rgba(148, 163, 184, 0.2);
    }
    .pt-tab {
      flex: 1;
      background: none;
      border: none;
      border-bottom: 2px solid transparent;
      color: #94a3b8;
      padding: 8px 4px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.15s;
    }
    .pt-tab:hover { color: #e2e8f0; }
    .pt-tab.active {
      color: #60a5fa;
      border-bottom-color: #3b82f6;
      background: rgba(59, 130, 246, 0.08);
    }

    /* Body & Sections */
    .pt-body {
      padding: 10px 12px;
      overflow-y: auto;
      scrollbar-gutter: stable;
      display: flex;
      flex-direction: column;
      gap: 8px;
      font-size: 11.5px;
    }
    .pt-tab-pane {
      display: none;
      flex-direction: column;
      gap: 8px;
    }
    .pt-tab-pane.active { display: flex; }

    /* 2-Koloms Command Center Grid */
    .pt-grid-2 {
      display: grid;
      grid-template-columns: minmax(0, 1.04fr) minmax(0, 0.96fr);
      gap: 9px;
      align-items: stretch;
    }
    .pt-col {
      display: flex;
      flex-direction: column;
      gap: 7px;
      min-width: 0;
    }
    .pt-toggle-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4px 8px;
    }
    .pt-toggle-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 4px;
      background: rgba(15, 23, 42, 0.55);
      border: 1px solid rgba(148, 163, 184, 0.14);
      border-radius: 6px;
      padding: 4px 6px;
      cursor: pointer;
      font-size: 10px;
      white-space: nowrap;
      overflow: hidden;
    }
    .pt-toggle-item span {
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .pt-param-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 5px;
    }
    .pt-param-cell {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4px;
      background: rgba(15, 23, 42, 0.55);
      border: 1px solid rgba(148, 163, 184, 0.14);
      border-radius: 6px;
      padding: 3px 5px;
      font-size: 10px;
      color: #94a3b8;
    }
    .pt-param-cell .pt-input,
    .pt-param-cell .pt-select {
      padding: 2px 4px;
      font-size: 10.5px;
      width: 46px;
      text-align: right;
    }

    .pt-section {
      display: flex;
      flex-direction: column;
      gap: 5px;
      background: rgba(30, 41, 59, 0.48);
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 8px;
      padding: 7px 9px;
    }
    .pt-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
    }
    .pt-label {
      color: #cbd5e1;
      font-weight: 500;
      font-size: 11.5px;
    }
    .pt-muted {
      color: #94a3b8;
      font-size: 10.5px;
    }
    .pt-stats {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
      background: rgba(30, 41, 59, 0.75);
      padding: 7px 8px;
      border-radius: 8px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      text-align: center;
      color: #93c5fd;
    }
    .pt-stats > div {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      height: 16px;
      line-height: 16px;
    }
    .pt-line-fixed {
      height: 16px;
      line-height: 16px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }
    .pt-line-fixed-2 {
      height: 28px;
      line-height: 14px;
      overflow: hidden;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
    }
    .pt-fit-times {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4px;
      background: rgba(2, 6, 23, 0.65);
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 6px;
      padding: 4px 6px;
      height: 36px;
      align-items: center;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      text-align: center;
    }
    .pt-fit-times > div {
      min-width: 0;
      overflow: hidden;
    }
    .pt-fit-times span {
      display: block;
      font-size: 9px;
      line-height: 11px;
      color: #94a3b8;
      white-space: nowrap;
    }
    .pt-fit-times strong {
      display: block;
      font-size: 11px;
      line-height: 15px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Inputs & Buttons */
    .pt-input, .pt-select {
      background: rgba(15, 23, 42, 0.9);
      border: 1px solid rgba(148, 163, 184, 0.28);
      border-radius: 6px;
      color: #f8fafc;
      padding: 5px 7px;
      font-size: 11.5px;
      outline: none;
      min-width: 0;
    }
    .pt-input:focus, .pt-select:focus {
      border-color: #3b82f6;
    }
    .pt-btn {
      flex: 1;
      background: rgba(51, 65, 85, 0.9);
      color: #f8fafc;
      border: 1px solid rgba(148, 163, 184, 0.22);
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.12s;
      white-space: nowrap;
    }
    .pt-btn:hover { background: rgba(71, 85, 105, 0.95); }
    .pt-btn-sm { padding: 3px 6px; font-size: 10.5px; flex: 0 0 auto; }
    .pt-btn-primary { background: #2563eb !important; border-color: #3b82f6; }
    .pt-btn-warn { background: #d97706 !important; border-color: #f59e0b; }
    .pt-btn-danger { background: #dc2626 !important; border-color: #ef4444; }
    .pt-btn-success { background: #16a34a !important; border-color: #22c55e; }

    .pt-slider {
      width: 100%;
      accent-color: #3b82f6;
      cursor: pointer;
    }
    .pt-presets {
      display: flex;
      gap: 4px;
    }
    .pt-preset {
      flex: 1;
      padding: 3px 0;
      font-size: 10.5px;
      background: rgba(15, 23, 42, 0.85);
      border: 1px solid rgba(148, 163, 184, 0.22);
      border-radius: 5px;
      color: #cbd5e1;
      cursor: pointer;
    }
    .pt-preset:hover { background: #3b82f6; color: #fff; }

    /* Editor & Lists */
    .pt-scroll-list {
      max-height: 210px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding-right: 2px;
    }
    .pt-event-row {
      display: grid;
      grid-template-columns: 62px 1fr 62px 24px;
      gap: 4px;
      align-items: center;
      background: rgba(15, 23, 42, 0.75);
      padding: 4px;
      border-radius: 6px;
      border: 1px solid rgba(148, 163, 184, 0.14);
    }
    .pt-run-card {
      background: rgba(15, 23, 42, 0.8);
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 7px;
      padding: 7px 8px;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .pt-run-card.active {
      border-color: #3b82f6;
      background: rgba(37, 99, 235, 0.14);
    }

    /* Splits */
    .pt-timer-big {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 24px;
      font-weight: 700;
      text-align: center;
      color: #f8fafc;
      padding: 4px 0;
    }
    .pt-split-row {
      display: flex;
      justify-content: space-between;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
      padding: 4px 7px;
      background: rgba(15, 23, 42, 0.7);
      border-radius: 5px;
    }
    .pt-delta-ahead { color: #4ade80; }
    .pt-delta-behind { color: #f87171; }

    .pt-footer {
      font-size: 10px;
      color: #94a3b8;
      text-align: center;
      border-top: 1px solid rgba(148, 163, 184, 0.15);
      padding: 5px 10px;
      background: rgba(15, 23, 42, 0.88);
    }

    /* Floating Open Button */
    #pt-open-btn {
      pointer-events: auto;
      display: none;
      position: fixed;
      top: 16px;
      right: 16px;
      background: rgba(15, 23, 42, 0.9);
      color: #f8fafc;
      border: 1px solid rgba(148, 163, 184, 0.3);
      border-radius: 8px;
      padding: 7px 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
    }

    /* Extended HUD Elements */
    #pt-status-badge {
      position: fixed;
      top: 14px;
      left: 50%;
      transform: translateX(-50%);
      display: flex;
      gap: 6px;
      align-items: center;
      background: rgba(15, 23, 42, 0.82);
      border: 1px solid rgba(148, 163, 184, 0.25);
      border-radius: 999px;
      padding: 4px 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
      font-weight: 700;
    }
    .pt-pill {
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10.5px;
    }
    .pt-pill-blue { background: #2563eb; color: #fff; }
    .pt-pill-amber { background: #d97706; color: #fff; }
    .pt-pill-red { background: #dc2626; color: #fff; }
    .pt-pill-green { background: #16a34a; color: #fff; }

    #pt-hud-left {
      position: fixed;
      bottom: 18px;
      left: 18px;
      display: flex;
      align-items: flex-end;
      gap: 10px;
    }
    #pt-input-hud {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      background: rgba(15, 23, 42, 0.78);
      padding: 7px 8px 8px;
      border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.24);
      transition: border-color 0.12s;
    }
    #pt-input-hud.bot-active {
      border-color: rgba(74, 222, 128, 0.55);
    }
    .pt-hud-src {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.4px;
      color: #94a3b8;
      margin-bottom: 1px;
      text-transform: uppercase;
    }
    #pt-input-hud.bot-active .pt-hud-src {
      color: #4ade80;
    }
    .pt-hud-row { display: flex; gap: 4px; }
    .pt-key {
      width: 34px;
      height: 30px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(30, 41, 59, 0.85);
      border: 1px solid rgba(148, 163, 184, 0.3);
      border-radius: 6px;
      font-size: 12px;
      font-weight: 700;
      color: #94a3b8;
      transition: all 0.04s;
    }
    .pt-key.wide { width: 110px; height: 22px; font-size: 10px; }
    .pt-key.active {
      background: #3b82f6;
      color: #fff;
      border-color: #93c5fd;
      transform: scale(0.95);
    }
    #pt-input-hud.bot-active .pt-key.active {
      background: #16a34a;
      color: #fff;
      border-color: #86efac;
      box-shadow: 0 0 8px rgba(34, 197, 94, 0.45);
      transform: scale(0.95);
    }

    #pt-history-hud {
      width: 132px;
      background: rgba(15, 23, 42, 0.72);
      border: 1px solid rgba(148, 163, 184, 0.22);
      border-radius: 10px;
      padding: 7px 8px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .pt-hist-item {
      display: flex;
      justify-content: space-between;
      color: #cbd5e1;
    }
    .pt-hist-item.active { color: #60a5fa; font-weight: 700; }
    .pt-hist-item.bot-active { color: #4ade80; font-weight: 700; }

    #pt-split-hud {
      position: fixed;
      bottom: 18px;
      right: 18px;
      min-width: 150px;
      background: rgba(15, 23, 42, 0.78);
      border: 1px solid rgba(148, 163, 184, 0.22);
      border-radius: 10px;
      padding: 8px 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      text-align: right;
    }
  `;
})();
