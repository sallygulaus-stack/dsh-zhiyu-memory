export function renderStarmapPage({ apiBase = '/companion-memory/console/api', title = '沈知鱼 · 记忆星海' } = {}) {
  const safeBase = JSON.stringify(apiBase)
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<title>${title}</title>
<style>
  :root {
    --bg: #03040a;
    --panel: rgba(8, 10, 20, 0.72);
    --panel-strong: rgba(10, 13, 24, 0.90);
    --border: rgba(210, 224, 255, 0.12);
    --border-hi: rgba(244, 226, 192, 0.34);
    --text: #eef2fc;
    --text-dim: rgba(210, 222, 246, 0.62);
    --text-faint: rgba(182, 198, 230, 0.38);
    --gold: #f5dfb4;
    --ice: #b6d6ff;
    --rose: #f2c6d8;
    --danger: #e47d89;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: var(--bg); color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }
  canvas#glSky, canvas#hudCanvas {
    position: fixed; inset: 0; width: 100%; height: 100%; display: block;
  }
  canvas#glSky { z-index: 1; cursor: grab; }
  canvas#glSky.dragging { cursor: grabbing; }
  canvas#glSky.pointer { cursor: pointer; }
  canvas#hudCanvas { z-index: 2; pointer-events: none; }

  /* Smooth HUD fade transitions for immersive appreciation mode */
  .hud-chrome {
    transition: opacity 0.65s cubic-bezier(0.22, 1, 0.36, 1), transform 0.65s cubic-bezier(0.22, 1, 0.36, 1);
  }
  body.immersive .hud-chrome {
    opacity: 0 !important;
    pointer-events: none !important;
  }
  body.immersive .hud-top-left { transform: translateY(-14px); }
  body.immersive .hud-top-right { transform: translateY(-14px); }
  body.immersive .tag-rail { transform: translateX(-18px); }
  body.immersive .timeline-bar { transform: translateX(-50%) translateY(18px); }
  body.immersive .tooltip { opacity: 0 !important; }
  body.immersive.cursor-hidden canvas#glSky { cursor: none; }

  /* Floating HUD */
  .hud-top-left {
    position: fixed; top: 22px; left: 26px; z-index: 20;
    display: flex; flex-direction: column; gap: 8px;
    pointer-events: none;
  }
  .brand-row { display: flex; align-items: center; gap: 14px; pointer-events: auto; }
  .brand-title {
    font-size: 17px; font-weight: 500; letter-spacing: 0.16em;
    color: rgba(248, 243, 232, 0.95);
    text-shadow: 0 0 26px rgba(175, 205, 255, 0.38);
  }
  .seg-switch {
    display: inline-flex; padding: 2px; border-radius: 999px;
    background: rgba(12, 15, 28, 0.72); border: 1px solid var(--border);
    backdrop-filter: blur(14px);
  }
  .seg-btn {
    border: 0; background: transparent; color: var(--text-dim);
    font-size: 12px; padding: 4px 12px; border-radius: 999px; cursor: pointer;
    transition: all 0.2s ease; letter-spacing: 0.06em;
  }
  .seg-btn.active {
    background: rgba(244, 226, 192, 0.16); color: #fbf4e6;
    box-shadow: 0 0 14px rgba(244, 226, 192, 0.2);
  }
  .brand-stats {
    font-size: 12px; color: var(--text-dim); letter-spacing: 0.08em;
    display: flex; align-items: center; gap: 10px;
  }
  .dot-sep { opacity: 0.35; }
  .hint-line {
    font-size: 11px; color: var(--text-faint); letter-spacing: 0.04em;
  }

  .hud-top-right {
    position: fixed; top: 20px; right: 24px; z-index: 20;
    display: flex; align-items: center; gap: 8px;
  }
  .glass-input, .glass-btn {
    height: 34px; border-radius: 999px;
    background: var(--panel); border: 1px solid var(--border);
    color: var(--text); font-size: 12px;
    backdrop-filter: blur(16px); transition: all 0.2s ease;
  }
  .glass-input { width: 196px; padding: 0 14px; outline: none; }
  .glass-input::placeholder { color: var(--text-faint); }
  .glass-input:focus { border-color: var(--border-hi); width: 236px; }
  .glass-btn {
    padding: 0 13px; cursor: pointer; letter-spacing: 0.04em;
    color: var(--text-dim); display: inline-flex; align-items: center; gap: 6px;
    white-space: nowrap;
  }
  .glass-btn:hover { border-color: var(--border-hi); color: var(--text); }
  .glass-btn.on {
    background: rgba(245, 223, 180, 0.14); border-color: rgba(245, 223, 180, 0.4);
    color: var(--gold);
  }
  .glass-btn.immersive-trigger {
    background: linear-gradient(135deg, rgba(182, 214, 255, 0.14), rgba(245, 223, 180, 0.14));
    border-color: rgba(206, 226, 255, 0.28);
    color: #eef5ff;
  }
  .glass-btn.immersive-trigger:hover {
    border-color: rgba(245, 223, 180, 0.56);
    box-shadow: 0 0 22px rgba(182, 214, 255, 0.22);
    color: #fff8eb;
  }

  /* Immersive Minimal Floating Pill (auto-hides when pointer rests) */
  .immersive-bar {
    position: fixed; right: 26px; bottom: 24px; z-index: 45;
    display: flex; align-items: center; gap: 10px;
    padding: 7px 12px 7px 14px; border-radius: 999px;
    background: rgba(8, 12, 24, 0.62); border: 1px solid rgba(210, 226, 255, 0.18);
    backdrop-filter: blur(18px);
    box-shadow: 0 12px 36px rgba(0, 0, 0, 0.55);
    opacity: 0; pointer-events: none; transform: translateY(12px);
    transition: opacity 0.2s ease, transform 0.2s ease;
  }
  body.immersive .immersive-bar.awake {
    opacity: 1; pointer-events: auto; transform: translateY(0);
    transition: opacity 0.42s ease, transform 0.42s ease;
  }
  .bgm-dot {
    width: 7px; height: 7px; border-radius: 50%;
    background: var(--ice); box-shadow: 0 0 10px rgba(182, 214, 255, 0.85);
    animation: bgmPulse 2.4s ease-in-out infinite;
  }
  .bgm-dot.muted {
    background: rgba(182, 198, 230, 0.35); box-shadow: none; animation: none;
  }
  @keyframes bgmPulse {
    0%, 100% { transform: scale(0.9); opacity: 0.65; }
    50% { transform: scale(1.25); opacity: 1; }
  }
  .bgm-title {
    font-size: 11.5px; color: rgba(226, 235, 252, 0.78); letter-spacing: 0.05em;
    max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .imm-btn {
    height: 26px; padding: 0 11px; border-radius: 999px;
    border: 1px solid rgba(210, 226, 255, 0.16);
    background: rgba(255, 255, 255, 0.05); color: rgba(235, 242, 255, 0.86);
    font-size: 11.5px; cursor: pointer; letter-spacing: 0.04em;
    transition: all 0.2s ease; display: inline-flex; align-items: center; gap: 5px;
  }
  .imm-btn:hover {
    border-color: var(--border-hi); color: var(--gold);
    background: rgba(245, 223, 180, 0.12);
  }

  /* Left Constellation Tag Rail */
  .tag-rail {
    position: fixed; left: 24px; top: 112px; bottom: 88px; z-index: 15;
    width: 156px; display: flex; flex-direction: column; gap: 6px;
    overflow-y: auto; padding-right: 4px; scrollbar-width: none;
  }
  .tag-rail::-webkit-scrollbar { display: none; }
  .rail-label {
    font-size: 10px; letter-spacing: 0.18em; text-transform: uppercase;
    color: var(--text-faint); margin: 2px 0 4px 6px;
  }
  .tag-pill {
    display: flex; align-items: center; justify-content: space-between;
    padding: 6px 11px; border-radius: 999px; cursor: pointer;
    background: rgba(10, 13, 24, 0.56); border: 1px solid rgba(210, 224, 255, 0.08);
    color: var(--text-dim); font-size: 12px; backdrop-filter: blur(10px);
    transition: all 0.2s ease;
  }
  .tag-pill:hover {
    border-color: rgba(245, 223, 180, 0.28); color: var(--text);
    transform: translateX(2px);
  }
  .tag-pill.active {
    background: rgba(245, 223, 180, 0.16); border-color: rgba(245, 223, 180, 0.45);
    color: var(--gold); box-shadow: 0 0 18px rgba(245, 223, 180, 0.16);
  }
  .tag-pill .cnt { font-size: 11px; opacity: 0.52; font-variant-numeric: tabular-nums; }

  /* Bottom Timeline Scrubber */
  .timeline-bar {
    position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%); z-index: 20;
    display: flex; align-items: center; gap: 12px;
    padding: 8px 18px; border-radius: 999px;
    background: var(--panel); border: 1px solid var(--border);
    backdrop-filter: blur(18px); min-width: min(520px, calc(100vw - 48px));
  }
  .play-btn {
    width: 26px; height: 26px; border-radius: 50%; border: 1px solid var(--border-hi);
    background: rgba(245, 223, 180, 0.1); color: #f8f1e2; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center; font-size: 10px;
    flex-shrink: 0; transition: all 0.2s ease;
  }
  .play-btn:hover { background: rgba(245, 223, 180, 0.22); }
  .tl-slider {
    flex: 1; -webkit-appearance: none; appearance: none; height: 2px;
    background: linear-gradient(90deg, rgba(245,223,180,0.55), rgba(162,196,255,0.28));
    border-radius: 2px; outline: none; cursor: pointer;
  }
  .tl-slider::-webkit-slider-thumb {
    -webkit-appearance: none; width: 12px; height: 12px; border-radius: 50%;
    background: #fbf3e4; box-shadow: 0 0 14px rgba(245, 223, 180, 0.85);
    cursor: pointer; border: 2px solid #090c18;
  }
  .tl-date {
    font-size: 12px; color: var(--text-dim); font-variant-numeric: tabular-nums;
    letter-spacing: 0.05em; min-width: 92px; text-align: right;
  }

  /* Right Detail Drawer */
  .drawer {
    position: fixed; top: 70px; right: 24px; bottom: 84px; width: 380px; max-width: calc(100vw - 48px);
    z-index: 30; border-radius: 18px;
    background: var(--panel-strong); border: 1px solid var(--border-hi);
    backdrop-filter: blur(26px);
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.07);
    display: flex; flex-direction: column; overflow: hidden;
    transform: translateX(420px); opacity: 0; pointer-events: none;
    transition: transform 0.34s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.26s ease;
    user-select: text;
  }
  .drawer.open { transform: translateX(0); opacity: 1; pointer-events: auto; }
  .drawer-head {
    padding: 18px 20px 14px; border-bottom: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
  }
  .badges { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .badge {
    font-size: 11px; padding: 3px 9px; border-radius: 999px; letter-spacing: 0.04em;
    border: 1px solid var(--border); color: var(--text-dim);
  }
  .badge.core { color: var(--gold); border-color: rgba(245,223,180,0.42); background: rgba(245,223,180,0.1); }
  .badge.ep { color: var(--ice); border-color: rgba(182,214,255,0.34); background: rgba(182,214,255,0.09); }
  .badge.sup { color: rgba(180,190,210,0.6); border-color: rgba(180,190,210,0.22); }
  .close-x {
    width: 28px; height: 28px; border-radius: 50%; border: 1px solid transparent;
    background: transparent; color: var(--text-dim); cursor: pointer; font-size: 16px;
  }
  .close-x:hover { border-color: var(--border); color: var(--text); }
  .drawer-body {
    flex: 1; overflow-y: auto; padding: 18px 20px; display: flex; flex-direction: column; gap: 16px;
  }
  .mem-content { font-size: 14.5px; line-height: 1.75; color: #f5f7fd; white-space: pre-wrap; }
  .mem-quote {
    padding: 10px 13px; border-left: 2px solid rgba(245, 223, 180, 0.38);
    background: rgba(255, 255, 255, 0.028); border-radius: 0 8px 8px 0;
    font-size: 12.5px; line-height: 1.65; color: var(--text-dim);
  }
  .meta-grid {
    display: grid; grid-template-columns: 1fr 1fr; gap: 10px;
    padding: 12px 14px; border-radius: 12px;
    background: rgba(255, 255, 255, 0.028); border: 1px solid rgba(255, 255, 255, 0.06);
  }
  .meta-item { display: flex; flex-direction: column; gap: 3px; }
  .meta-k { font-size: 10.5px; color: var(--text-faint); letter-spacing: 0.06em; }
  .meta-v { font-size: 12.5px; color: var(--text); font-variant-numeric: tabular-nums; word-break: break-all; }
  .meter-track {
    width: 100%; height: 4px; border-radius: 2px; background: rgba(255, 255, 255, 0.08); overflow: hidden; margin-top: 3px;
  }
  .meter-fill { height: 100%; background: linear-gradient(90deg, var(--ice), var(--gold)); border-radius: 2px; }
  .drawer-tags { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .d-tag {
    font-size: 11.5px; padding: 3px 10px; border-radius: 999px;
    background: rgba(182, 214, 255, 0.08); border: 1px solid rgba(182, 214, 255, 0.16);
    color: var(--ice); cursor: pointer;
  }
  .d-tag:hover { border-color: var(--gold); color: var(--gold); }
  .tag-edit-row { display: flex; gap: 6px; margin-top: 6px; }
  .tag-edit-input {
    flex: 1; height: 30px; border-radius: 8px; padding: 0 10px;
    background: rgba(0, 0, 0, 0.38); border: 1px solid var(--border);
    color: var(--text); font-size: 12px; outline: none;
  }
  .drawer-foot {
    padding: 14px 18px; border-top: 1px solid var(--border);
    display: flex; flex-direction: column; gap: 8px;
  }
  .diary-btn {
    width: 100%; height: 38px; border-radius: 10px; cursor: pointer;
    background: linear-gradient(135deg, rgba(245,223,180,0.18), rgba(182,214,255,0.14));
    border: 1px solid rgba(245, 223, 180, 0.38); color: #fbf3e4;
    font-size: 13px; letter-spacing: 0.06em; transition: all 0.2s ease;
  }
  .diary-btn:hover { background: linear-gradient(135deg, rgba(245,223,180,0.26), rgba(182,214,255,0.2)); }
  .diary-btn:disabled { opacity: 0.36; cursor: not-allowed; }
  .act-row { display: flex; gap: 8px; }
  .act-btn {
    flex: 1; height: 32px; border-radius: 8px; cursor: pointer; font-size: 12px;
    background: rgba(255, 255, 255, 0.04); border: 1px solid var(--border); color: var(--text-dim);
    transition: all 0.18s ease;
  }
  .act-btn:hover { border-color: var(--border-hi); color: var(--text); }
  .act-btn.danger:hover { border-color: rgba(228, 125, 137, 0.52); color: var(--danger); }

  /* Table View Overlay */
  .table-overlay {
    position: fixed; inset: 74px 24px 24px 24px; z-index: 25;
    border-radius: 16px; background: rgba(7, 9, 18, 0.94); border: 1px solid var(--border);
    backdrop-filter: blur(22px); display: none; flex-direction: column; overflow: hidden;
    user-select: text;
  }
  .table-overlay.open { display: flex; }
  .table-scroll { flex: 1; overflow: auto; }
  table.star-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  table.star-table th {
    position: sticky; top: 0; background: #0c1020; text-align: left;
    padding: 12px 16px; color: var(--text-dim); font-weight: 500;
    border-bottom: 1px solid var(--border); letter-spacing: 0.05em;
  }
  table.star-table td {
    padding: 12px 16px; border-bottom: 1px solid rgba(255,255,255,0.04); vertical-align: top;
  }
  table.star-table tr { cursor: pointer; transition: background 0.15s; }
  table.star-table tr:hover { background: rgba(245, 223, 180, 0.06); }

  /* Diary Modal */
  .modal-mask {
    position: fixed; inset: 0; z-index: 50; background: rgba(2, 3, 8, 0.78);
    backdrop-filter: blur(12px); display: none; align-items: center; justify-content: center;
    padding: 24px; user-select: text;
  }
  .modal-mask.open { display: flex; }
  .modal-card {
    width: min(680px, 100%); max-height: 82vh; border-radius: 18px;
    background: #0b0e1a; border: 1px solid var(--border-hi);
    box-shadow: 0 32px 90px rgba(0, 0, 0, 0.85);
    display: flex; flex-direction: column; overflow: hidden;
  }
  .modal-head {
    padding: 18px 22px; border-bottom: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between;
  }
  .modal-title { font-size: 15px; color: var(--gold); letter-spacing: 0.08em; }
  .modal-body {
    padding: 20px 24px; overflow-y: auto; line-height: 1.85; font-size: 14px;
    color: rgba(235, 240, 250, 0.9); white-space: pre-wrap;
  }
  .diary-seg { margin-bottom: 20px; }
  .diary-seg-name { font-size: 11.5px; color: var(--text-faint); margin-bottom: 8px; letter-spacing: 0.08em; }

  .tooltip {
    position: fixed; z-index: 28; pointer-events: none; max-width: 280px;
    padding: 8px 12px; border-radius: 10px;
    background: rgba(9, 12, 24, 0.9); border: 1px solid var(--border-hi);
    backdrop-filter: blur(12px); font-size: 12px; line-height: 1.5; color: #f2f4fa;
    opacity: 0; transition: opacity 0.14s ease;
  }
  .tooltip.show { opacity: 1; }
  .tooltip .tt-sub { font-size: 10.5px; color: var(--gold); margin-bottom: 3px; letter-spacing: 0.06em; }

  .toast {
    position: fixed; left: 50%; top: 24px; transform: translateX(-50%) translateY(-12px);
    z-index: 60; padding: 8px 18px; border-radius: 999px;
    background: rgba(14, 18, 34, 0.94); border: 1px solid var(--border-hi);
    color: var(--gold); font-size: 12.5px; opacity: 0; pointer-events: none;
    transition: all 0.25s ease;
  }
  .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

  @media (max-width: 1020px) {
    .hud-top-right {
      top: 78px; left: 24px; right: 24px; justify-content: flex-start; flex-wrap: wrap;
    }
    .tag-rail { top: 132px; }
    .drawer { top: 124px; }
  }
  @media (max-width: 768px) {
    .tag-rail, .hint-line { display: none; }
    .glass-input { width: 150px; }
    .glass-input:focus { width: 185px; }
    .drawer { left: 16px; right: 16px; width: auto; top: 120px; bottom: 78px; }
    .immersive-bar { right: 14px; bottom: 16px; }
  }
</style>
</head>
<body>
<canvas id="glSky"></canvas>
<canvas id="hudCanvas"></canvas>

<div class="hud-top-left hud-chrome">
  <div class="brand-row">
    <div class="brand-title">沈知鱼 · 记忆星海</div>
    <div class="seg-switch">
      <button class="seg-btn active" id="btnViewSky">3D 银河</button>
      <button class="seg-btn" id="btnViewTable">星表</button>
    </div>
  </div>
  <div class="brand-stats" id="brandStats">正在凝聚星云…</div>
  <div class="hint-line">左键 360° 旋转 · 右键平移 · 滚轮穿梭 · 点星溯源</div>
</div>

<div class="hud-top-right hud-chrome">
  <input class="glass-input" id="searchInput" type="search" placeholder="搜索记忆或标签…" />
  <button class="glass-btn" id="btnSuperseded" title="显示已被取代的暗淡残影星">残影星</button>
  <button class="glass-btn" id="btnReset">归位</button>
  <button class="glass-btn immersive-trigger" id="btnImmersive" title="隐去界面、漫游星海并聆听星海轻音乐">✦ 沉浸欣赏</button>
</div>

<div class="tag-rail hud-chrome" id="tagRail"></div>

<div class="timeline-bar hud-chrome">
  <button class="play-btn" id="btnPlay" title="回放银河演化">▶</button>
  <input class="tl-slider" id="tlSlider" type="range" min="0" max="1000" value="1000" />
  <div class="tl-date" id="tlDate">全部时间</div>
</div>

<div class="immersive-bar" id="immersiveBar">
  <span class="bgm-dot" id="bgmDot"></span>
  <span class="bgm-title" id="bgmTitle" title="Dreams Become Real — Kevin MacLeod (incompetech.com, CC BY 4.0)">Dreams Become Real</span>
  <button class="imm-btn" id="btnBgmMute" title="切换轻音乐静音">静音</button>
  <button class="imm-btn" id="btnExitImmersive" title="退出沉浸模式 (Esc)">退出沉浸</button>
</div>

<aside class="drawer hud-chrome" id="drawer">
  <div class="drawer-head">
    <div class="badges" id="drawerBadges"></div>
    <button class="close-x" id="btnCloseDrawer">×</button>
  </div>
  <div class="drawer-body" id="drawerBody"></div>
  <div class="drawer-foot" id="drawerFoot"></div>
</aside>

<section class="table-overlay" id="tableOverlay">
  <div class="table-scroll">
    <table class="star-table">
      <thead>
        <tr><th style="width:96px">星等</th><th style="width:110px">日期</th><th>记忆内容</th><th style="width:180px">标签</th><th style="width:82px">鲜活度</th></tr>
      </thead>
      <tbody id="tableBody"></tbody>
    </table>
  </div>
</section>

<div class="modal-mask" id="diaryModal">
  <div class="modal-card">
    <div class="modal-head">
      <div class="modal-title" id="diaryTitle">当日亲笔随手笔记</div>
      <button class="close-x" id="btnCloseDiary">×</button>
    </div>
    <div class="modal-body" id="diaryBody"></div>
  </div>
</div>

<div class="tooltip" id="tooltip"></div>
<div class="toast" id="toast"></div>

<script>
(() => {
  const API_BASE = ${safeBase};
  const glCanvas = document.getElementById('glSky');
  const hudCanvas = document.getElementById('hudCanvas');
  const hctx = hudCanvas.getContext('2d');
  const gl = glCanvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' })
    || glCanvas.getContext('webgl', { antialias: true, alpha: false });

  if (!gl) {
    document.getElementById('brandStats').textContent = '当前浏览器未启用 WebGL，请开启硬件加速后重试';
    return;
  }

  let W = window.innerWidth, H = window.innerHeight, DPR = Math.min(window.devicePixelRatio || 1, 2);
  function resize() {
    W = window.innerWidth; H = window.innerHeight;
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    glCanvas.width = Math.floor(W * DPR); glCanvas.height = Math.floor(H * DPR);
    hudCanvas.width = Math.floor(W * DPR); hudCanvas.height = Math.floor(H * DPR);
    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
  }
  window.addEventListener('resize', resize);
  resize();

  // ---- Minimal 3D Matrix Math ----
  function mat4Persp(fovRad, aspect, near, far) {
    const f = 1 / Math.tan(fovRad / 2), nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }
  function mat4LookAt(eye, target, up) {
    let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    let zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
    let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    let xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
    let yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1,
    ]);
  }
  function mat4Mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[0 * 4 + r] * b[c * 4 + 0] + a[1 * 4 + r] * b[c * 4 + 1]
          + a[2 * 4 + r] * b[c * 4 + 2] + a[3 * 4 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }
  function projectPoint(mvp, x, y, z) {
    const cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
    const cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
    const cz = mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14];
    const cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
    if (cw <= 0.1) return null;
    const ndcX = cx / cw, ndcY = cy / cw, ndcZ = cz / cw;
    return { x: (ndcX * 0.5 + 0.5) * W, y: (0.5 - ndcY * 0.5) * H, z: ndcZ, w: cw };
  }
  // Euler XYZ rotation helper for 3D orbital rings & core precession
  function rot3D(x, y, z, rx, ry, rz) {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const y1 = y * cx - z * sx, z1 = y * sx + z * cx;
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const x2 = x * cy + z1 * sy, z2 = -x * sy + z1 * cy;
    const cz = Math.cos(rz), sz = Math.sin(rz);
    return [x2 * cz - y1 * sz, x2 * sz + y1 * cz, z2];
  }

  // ---- Shader Compiler ----
  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  }
  function makeProgram(vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  // 1) Volumetric Nebula Gas Cloud Shader (procedural FBM wisps + AdditiveBlending)
  const nebulaProg = makeProgram(\`
    precision highp float;
    attribute vec3 aPos;
    attribute vec4 aCol;
    attribute float aSize;
    attribute float aSeed;
    uniform mat4 uMVP;
    uniform float uScale;
    varying vec4 vCol;
    varying float vSeed;
    void main() {
      vec4 clip = uMVP * vec4(aPos, 1.0);
      gl_Position = clip;
      float dist = max(clip.w, 60.0);
      gl_PointSize = clamp(aSize * uScale / dist, 18.0, 560.0);
      vCol = aCol;
      vSeed = aSeed;
    }
  \`, \`
    precision highp float;
    varying vec4 vCol;
    varying float vSeed;
    uniform float uTime;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                 mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
    }
    float fbm(vec2 p) {
      float v = 0.0, a = 0.5;
      mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
      for (int i = 0; i < 4; i++) { v += a * noise(p); p = rot * p * 2.05; a *= 0.5; }
      return v;
    }
    void main() {
      vec2 uv = gl_PointCoord * 2.0 - 1.0;
      float r = length(uv);
      if (r > 1.0) discard;
      float ang = vSeed * 6.2831 + uTime * 0.012 * (mod(vSeed, 2.0) - 0.5);
      mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
      vec2 p = rot * uv * 2.2 + vec2(vSeed * 17.3, vSeed * 9.1);
      float cloud = fbm(p + vec2(fbm(p * 1.15), -fbm(p * 0.9)));
      float falloff = pow(1.0 - r, 2.15);
      float density = smoothstep(0.18, 0.88, cloud) * falloff;
      vec3 col = vCol.rgb * (0.75 + 0.55 * cloud);
      gl_FragColor = vec4(col, density * vCol.a);
    }
  \`);

  // 2) Optical Bloom Star Shader (star-dust, memory stars, ring ticks & flying pulse heads)
  const starProg = makeProgram(\`
    precision highp float;
    attribute vec3 aPos;
    attribute vec4 aCol;
    attribute float aSize;
    attribute float aFlare;
    attribute float aPhase;
    uniform mat4 uMVP;
    uniform float uScale;
    uniform float uTime;
    varying vec4 vCol;
    varying float vFlare;
    varying float vTwinkle;
    void main() {
      vec4 clip = uMVP * vec4(aPos, 1.0);
      gl_Position = clip;
      float dist = max(clip.w, 40.0);
      float tw = 0.86 + 0.14 * sin(uTime * 1.9 + aPhase);
      gl_PointSize = clamp(aSize * uScale / dist, 1.5, 130.0);
      vCol = aCol;
      vFlare = aFlare;
      vTwinkle = tw;
    }
  \`, \`
    precision highp float;
    varying vec4 vCol;
    varying float vFlare;
    varying float vTwinkle;
    void main() {
      vec2 uv = gl_PointCoord * 2.0 - 1.0;
      float r = length(uv);
      if (r > 1.0) discard;
      float core = exp(-r * r * 42.0);
      float innerHalo = exp(-r * 5.6) * 0.68;
      float outerBloom = pow(max(0.0, 1.0 - r), 2.9) * 0.30;
      float spike = 0.0;
      if (vFlare > 0.01) {
        float sx = exp(-abs(uv.y) * 28.0) * exp(-abs(uv.x) * 3.6);
        float sy = exp(-abs(uv.x) * 28.0) * exp(-abs(uv.y) * 3.6);
        spike = (sx + sy) * 0.62 * vFlare;
      }
      float intensity = (core * 1.38 + innerHalo + outerBloom + spike) * vTwinkle;
      vec3 col = mix(vCol.rgb, vec3(1.0, 0.99, 0.97), clamp(core * 0.88, 0.0, 1.0));
      gl_FragColor = vec4(col * intensity, clamp(intensity * vCol.a, 0.0, 1.0));
    }
  \`);

  // 3) 3D Lines Shader (geodesic core, rotating armillary rings, silk edges, comet trails)
  const lineProg = makeProgram(\`
    precision highp float;
    attribute vec3 aPos;
    attribute vec4 aCol;
    uniform mat4 uMVP;
    varying vec4 vCol;
    void main() {
      gl_Position = uMVP * vec4(aPos, 1.0);
      vCol = aCol;
    }
  \`, \`
    precision highp float;
    varying vec4 vCol;
    void main() { gl_FragColor = vCol; }
  \`);

  // ---- Geodesic Core Geometry ----
  const CORE_RADIUS = 56;
  const geo = buildGeodesic(1);
  function norm3([x, y, z]) { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; }
  function buildGeodesic(sub) {
    const t = (1 + Math.sqrt(5)) / 2;
    let verts = [
      [-1, t, 0],[1, t, 0],[-1, -t, 0],[1, -t, 0],
      [0, -1, t],[0, 1, t],[0, -1, -t],[0, 1, -t],
      [t, 0, -1],[t, 0, 1],[-t, 0, -1],[-t, 0, 1],
    ].map(norm3);
    let faces = [
      [0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],
      [1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],
      [3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],
      [4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1],
    ];
    for (let s = 0; s < sub; s++) {
      const cache = new Map();
      const mid = (a, b) => {
        const k = a < b ? a + ':' + b : b + ':' + a;
        if (cache.has(k)) return cache.get(k);
        const v = norm3([(verts[a][0]+verts[b][0])/2, (verts[a][1]+verts[b][1])/2, (verts[a][2]+verts[b][2])/2]);
        const idx = verts.push(v) - 1; cache.set(k, idx); return idx;
      };
      const next = [];
      for (const [a, b, c] of faces) {
        const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
        next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
      }
      faces = next;
    }
    const edgeSet = new Set(), edgeList = [];
    for (const [a, b, c] of faces) {
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const k = u < v ? u + ':' + v : v + ':' + u;
        if (!edgeSet.has(k)) { edgeSet.add(k); edgeList.push([u, v]); }
      }
    }
    return { verts, edges: edgeList };
  }

  // ---- Dynamic Galaxy Dust Buffer (scales smoothly with galaxyScale) ----
  const DUST_COUNT = 4800;
  const ARMS = 3;
  const dustBuf = gl.createBuffer();
  function rebuildGalaxyDust(scale) {
    const dustData = new Float32Array(DUST_COUNT * 10);
    const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 0.9;
    const radSpan = 480 * scale;
    for (let i = 0; i < DUST_COUNT; i++) {
      const o = i * 10;
      const u = Math.random();
      let x, y, z, r, g, b, a, sz;
      if (u < 0.16) {
        const th = Math.random() * Math.PI * 2;
        const ph = Math.acos(2 * Math.random() - 1);
        const rad = (780 + Math.random() * 900) * Math.max(1, scale * 0.85);
        x = rad * Math.sin(ph) * Math.cos(th);
        y = rad * Math.cos(ph);
        z = rad * Math.sin(ph) * Math.sin(th);
        r = 0.76; g = 0.85; b = 1.0; a = 0.22 + Math.random() * 0.30; sz = 4.5 + Math.random() * 5.5;
      } else {
        const arm = i % ARMS;
        const t = Math.pow(Math.random(), 0.74);
        const rad = 46 + t * radSpan;
        const spin = Math.log(rad / (38 * Math.pow(scale, 0.35)) + 1) * 2.15;
        const spread = (0.18 + t * 0.50) * gauss();
        const angle = (arm / ARMS) * Math.PI * 2 + spin + spread;
        const radialJitter = gauss() * (14 + t * 44 * scale);
        const rr = Math.max(26, rad + radialJitter);
        x = Math.cos(angle) * rr;
        z = Math.sin(angle) * rr;
        y = gauss() * ((22 * Math.exp(-rr / (260 * scale)) + 12) * Math.pow(scale, 0.55));

        const coreMix = Math.exp(-rr / (145 * scale));
        const tint = Math.random();
        if (coreMix > 0.45) {
          r = 1.0; g = 0.89 + tint * 0.09; b = 0.74 + tint * 0.16;
        } else if (tint < 0.56) {
          r = 0.72 + tint * 0.34; g = 0.85 + tint * 0.14; b = 1.0;
        } else if (tint < 0.82) {
          r = 0.82; g = 0.78; b = 1.0;
        } else {
          r = 0.98; g = 0.83; b = 0.90;
        }
        a = (0.24 + 0.46 * (1 - t * 0.58)) * (0.62 + Math.random() * 0.48);
        sz = (4.0 + Math.random() * 7.8) * (1.15 - t * 0.42);
      }
      dustData[o] = x; dustData[o+1] = y; dustData[o+2] = z;
      dustData[o+3] = r; dustData[o+4] = g; dustData[o+5] = b; dustData[o+6] = a;
      dustData[o+7] = sz; dustData[o+8] = Math.random() > 0.975 ? 0.52 : 0.0; dustData[o+9] = Math.random() * 6.28;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, dustBuf);
    gl.bufferData(gl.ARRAY_BUFFER, dustData, gl.STATIC_DRAW);
  }
  rebuildGalaxyDust(1.0);

  // Dynamic GPU buffers
  const nebulaBuf = gl.createBuffer();
  const memStarBuf = gl.createBuffer();
  const fxStarBuf = gl.createBuffer();
  const staticLineBuf = gl.createBuffer();
  const dynLineBuf = gl.createBuffer();
  let nebulaCount = 0;
  let staticLineVertCount = 0;
  let staticEdgesDirty = true;

  // ---- Application State ----
  let graph = null;
  let allNodes = [];
  let epNodes = [];
  let coreNodesList = [];
  let nodeById = new Map();
  let edges = [];
  let adj = new Map();
  let showSuperseded = false;
  let activeTag = null;
  let searchTerm = '';
  let selectedId = null;
  let hoveredId = null;
  let viewMode = 'sky';
  let minTime = 0, maxTime = 1, timelineCutoff = Infinity;
  let playing = false;
  let coreAngle = 0;
  let galaxyScale = 1.0;
  let defaultCamDist = 560;
  let maxCamDist = 1450;
  let immersive = false;
  let immersiveAwakeTimer = null;

  // 3D Orbit Camera
  const cam = {
    yaw: 0.42, pitch: 0.50, dist: 560, target: [0, 0, 0],
    tYaw: 0.42, tPitch: 0.50, tDist: 560, tTarget: [0, 0, 0],
  };
  let lastInteractAt = 0;
  let currentMVP = null;

  // ---- Immersive Ambient Music Controller (MP3 + gentle Web Audio fallback) ----
  const bgmPlayer = (() => {
    let audio = null;
    let blobUrl = null;
    let loading = false;
    let muted = false;
    let wantPlay = false;
    let fadeTimer = null;
    let synthCtx = null;
    let synthGain = null;
    let synthNodes = [];
    const TARGET_VOL = 0.40;

    function updateUi() {
      const dot = document.getElementById('bgmDot');
      const btn = document.getElementById('btnBgmMute');
      if (dot) dot.classList.toggle('muted', muted || !wantPlay);
      if (btn) btn.textContent = muted ? '恢复音乐' : '静音';
    }

    function stopSynth() {
      if (synthGain && synthCtx) {
        try {
          synthGain.gain.cancelScheduledValues(synthCtx.currentTime);
          synthGain.gain.setTargetAtTime(0.0001, synthCtx.currentTime, 0.35);
        } catch {}
      }
      setTimeout(() => {
        for (const n of synthNodes) { try { n.stop?.(); n.disconnect?.(); } catch {} }
        synthNodes = [];
      }, 900);
    }

    function startSynthFallback() {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!synthCtx) synthCtx = new AC();
        if (synthCtx.state === 'suspended') synthCtx.resume();
        if (synthNodes.length) {
          synthGain.gain.setTargetAtTime(muted ? 0.0001 : 0.075, synthCtx.currentTime, 0.8);
          return;
        }
        const master = synthCtx.createGain();
        master.gain.value = 0.0001;
        const filter = synthCtx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 640;
        filter.connect(master);
        master.connect(synthCtx.destination);
        synthGain = master;
        // Soft ethereal Dmaj9 space pad
        const freqs = [146.83, 220.0, 277.18, 329.63, 440.0];
        freqs.forEach((f, idx) => {
          const osc = synthCtx.createOscillator();
          const g = synthCtx.createGain();
          osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
          osc.frequency.value = f;
          osc.detune.value = (idx - 2) * 3.5;
          g.gain.value = 0.16 / (idx * 0.45 + 1);
          osc.connect(g);
          g.connect(filter);
          osc.start();
          synthNodes.push(osc, g);
        });
        master.gain.setTargetAtTime(muted ? 0.0001 : 0.075, synthCtx.currentTime, 1.2);
        const titleEl = document.getElementById('bgmTitle');
        if (titleEl) titleEl.textContent = '星海轻音 · 氛围合成';
      } catch {}
    }

    function rampVolume(target, durationMs, onDone) {
      clearInterval(fadeTimer);
      if (!audio) { onDone?.(); return; }
      const start = audio.volume;
      const steps = Math.max(1, Math.round(durationMs / 40));
      let step = 0;
      fadeTimer = setInterval(() => {
        step++;
        const k = Math.min(1, step / steps);
        const eased = k * (2 - k);
        try { audio.volume = Math.max(0, Math.min(1, start + (target - start) * eased)); } catch {}
        if (step >= steps) {
          clearInterval(fadeTimer);
          onDone?.();
        }
      }, 40);
    }

    async function ensureAudio() {
      if (audio) return audio;
      if (loading) return null;
      loading = true;
      try {
        const res = await fetch(\`\${API_BASE}/bgm\`);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const blob = await res.blob();
        blobUrl = URL.createObjectURL(blob);
        const el = new Audio(blobUrl);
        el.loop = true;
        el.preload = 'auto';
        el.volume = 0;
        audio = el;
        return audio;
      } catch {
        return null;
      } finally {
        loading = false;
      }
    }

    return {
      async enter() {
        wantPlay = true;
        updateUi();
        const el = await ensureAudio();
        if (!wantPlay) return;
        if (el) {
          try {
            el.volume = 0;
            await el.play();
            rampVolume(muted ? 0 : TARGET_VOL, 1800);
            updateUi();
            return;
          } catch {}
        }
        startSynthFallback();
        updateUi();
      },
      leave() {
        wantPlay = false;
        updateUi();
        if (audio) {
          rampVolume(0, 950, () => {
            if (!wantPlay && audio) { try { audio.pause(); } catch {} }
          });
        }
        stopSynth();
      },
      toggleMute() {
        muted = !muted;
        updateUi();
        if (audio && wantPlay) {
          if (!muted && audio.paused) { audio.play().catch(() => {}); }
          rampVolume(muted ? 0 : TARGET_VOL, 380);
        }
        if (synthGain && synthCtx && wantPlay) {
          try { synthGain.gain.setTargetAtTime(muted ? 0.0001 : 0.075, synthCtx.currentTime, 0.25); } catch {}
        }
      },
    };
  })();

  // ---- Flying Memory Light Pulses (Comets along Edges & Core Beams) ----
  const pulses = [];
  let lastPulseSpawnAt = 0;
  let lastFrameAt = performance.now();

  function spawnPulse(now, priorityEdge = null) {
    let a = null, b = null, kind = 'tag';
    if (priorityEdge) {
      a = nodeById.get(priorityEdge.source);
      b = nodeById.get(priorityEdge.target);
      kind = priorityEdge.type === 'core' ? 'core' : 'hi';
    } else {
      const useCoreBeam = epNodes.length > 0 && (edges.length === 0 || Math.random() < 0.34);
      if (useCoreBeam) {
        // Shoot between a visible episodic memory star and the central geodesic sphere
        for (let tries = 0; tries < 8; tries++) {
          const cand = epNodes[Math.floor(Math.random() * epNodes.length)];
          if (cand && isVisible(cand)) { a = cand; break; }
        }
        if (a) {
          if (coreNodesList.length) {
            b = coreNodesList[Math.floor(Math.random() * coreNodesList.length)];
          } else {
            const v = geo.verts[Math.floor(Math.random() * geo.verts.length)];
            b = { x: v[0] * CORE_RADIUS, y: v[1] * CORE_RADIUS, z: v[2] * CORE_RADIUS, _isOriginProxy: true };
          }
          if (Math.random() < 0.45) { const tmp = a; a = b; b = tmp; }
          kind = 'core';
        }
      } else if (edges.length > 0) {
        for (let tries = 0; tries < 10; tries++) {
          const e = edges[Math.floor(Math.random() * edges.length)];
          const na = nodeById.get(e.source), nb = nodeById.get(e.target);
          if (na && nb && isVisible(na) && isVisible(nb)) {
            a = Math.random() < 0.5 ? na : nb;
            b = a === na ? nb : na;
            kind = e.type === 'core' ? 'core' : 'tag';
            break;
          }
        }
      }
    }
    if (!a || !b) return;
    const dist = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    if (dist < 16) return;
    const speed = (kind === 'hi' ? 0.56 : 0.24 + Math.random() * 0.28) * Math.min(1.4, 240 / Math.max(120, dist));
    const tailLen = kind === 'core' ? (0.14 + Math.random() * 0.14) : (0.16 + Math.random() * 0.16);
    let col;
    if (kind === 'hi') col = [1.0, 0.92, 0.72];
    else if (kind === 'core') col = Math.random() < 0.5 ? [0.84, 0.94, 1.0] : [1.0, 0.93, 0.78];
    else col = Math.random() < 0.65 ? [0.76, 0.90, 1.0] : [0.98, 0.86, 0.92];
    pulses.push({ a, b, t: 0, speed, tailLen, col, kind, bornAt: now });
  }

  function triggerFocusPulses(nodeId) {
    if (!nodeId) return;
    const now = performance.now();
    let count = 0;
    for (const e of edges) {
      if (e.source === nodeId || e.target === nodeId) {
        spawnPulse(now, e);
        count++;
        if (count >= 12) break;
      }
    }
  }

  function seededHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return (h >>> 0) / 4294967295;
  }

  function starRgb(node) {
    if (node.kind === 'core') return [1.0, 0.94, 0.82];
    if (node.status === 'superseded') return [0.54, 0.60, 0.72];
    if (node.subject === 'shared' || node.emotionIntensity >= 0.72) return [1.0, 0.82, 0.88];
    if (node.emotionIntensity >= 0.48) return [0.98, 0.87, 0.66];
    if (node.subject === 'zhiyu') return [0.74, 0.88, 1.0];
    return [0.86, 0.86, 1.0];
  }

  // ---- Scalable 3D Galaxy Layout (Fibonacci Sphere Core + Golden-Angle Clusters + Spatial Hash O(N)) ----
  function layoutGalaxy3D(data) {
    graph = data;
    allNodes = [];
    epNodes = [];
    coreNodesList = [];
    nodeById = new Map();
    adj = new Map();
    edges = data.edges || [];
    pulses.length = 0;

    const activeEpCount = data.episodicNodes.filter(n => n.status === 'active').length;
    const totalEpCount = data.episodicNodes.length;
    const scale = Math.min(3.0, Math.max(1.0, Math.sqrt(Math.max(activeEpCount, 120) / 135)));
    galaxyScale = scale;
    defaultCamDist = Math.round(560 * Math.pow(scale, 0.82));
    maxCamDist = Math.max(1450, Math.round(defaultCamDist * 2.8));
    rebuildGalaxyDust(scale);

    // 1. Core memories: Fibonacci Sphere uniform distribution (never overlaps at any count!)
    const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
    const coreCount = data.coreNodes.length;
    data.coreNodes.forEach((c, idx) => {
      const yUnit = coreCount === 1 ? 0 : 1 - ((2 * idx + 1) / coreCount);
      const rUnit = Math.sqrt(Math.max(0, 1 - yUnit * yUnit));
      const theta = GOLDEN_ANGLE * idx;
      const baseVec = [Math.cos(theta) * rUnit, yUnit, Math.sin(theta) * rUnit];
      const node = {
        ...c, baseVec,
        x: baseVec[0] * CORE_RADIUS, y: baseVec[1] * CORE_RADIUS, z: baseVec[2] * CORE_RADIUS,
        vx: 0, vy: 0, vz: 0,
        rgb: starRgb(c), phase: idx * 0.7, flashUntil: 0,
      };
      allNodes.push(node);
      coreNodesList.push(node);
      nodeById.set(node.id, node);
      adj.set(node.id, new Set());
    });

    // 2. Adaptive Cluster Anchors along spiral arms with breathing dark-space voids
    const innerGuard = CORE_RADIUS + 68;
    const outerRadius = 425 * scale;
    const topTagList = data.topTags || [];
    const tagSeed = new Map();
    const tagCountMap = new Map();
    for (const t of topTagList) tagCountMap.set(t.tag, t.count || 2);

    // Distribute cluster anchors using golden-angle phyllotaxis gently aligned to spiral arms
    topTagList.forEach((t, i) => {
      const frac = (i + 0.5) / Math.max(1, topTagList.length);
      const r = innerGuard + 44 + Math.sqrt(frac) * (outerRadius - innerGuard - 92);
      const arm = i % ARMS;
      const armAng = (arm / ARMS) * Math.PI * 2 + Math.log(r / (38 * Math.pow(scale, 0.35)) + 1) * 2.15;
      const offsetAng = (seededHash(t.tag + ':ang') - 0.5) * 0.82 + ((i * GOLDEN_ANGLE) % 0.45 - 0.22);
      const ang = armAng + offsetAng;
      const clusterSpread = (26 + Math.sqrt(t.count || 2) * 14.5) * Math.pow(scale, 0.25);
      const yLayer = (seededHash(t.tag + ':y') - 0.5) * (76 * Math.pow(scale, 0.65));
      tagSeed.set(t.tag, {
        x: Math.cos(ang) * r,
        y: yLayer,
        z: Math.sin(ang) * r,
        r, ang, spread: clusterSpread,
      });
    });

    // Group episodic nodes by primary tag so within-cluster packing uses 3D golden-spiral shells (no random clumping)
    const clusterBuckets = new Map();
    const unclustered = [];
    data.episodicNodes.forEach(e => {
      const primary = (e.tags || []).find(t => tagSeed.has(t));
      if (primary) {
        if (!clusterBuckets.has(primary)) clusterBuckets.set(primary, []);
        clusterBuckets.get(primary).push(e);
      } else {
        unclustered.push(e);
      }
    });

    const createEpNode = (e, x, y, z, anchor) => {
      const h1 = seededHash(e.id + ':1');
      const prominence = 0.45 * (e.freshness ?? 0.5) + 0.35 * (e.importance ?? 0.5) + 0.20 * (e.emotionIntensity ?? 0.3);
      const node = {
        ...e, x, y, z, vx: 0, vy: 0, vz: 0,
        anchor, prominence,
        rgb: starRgb(e), phase: h1 * 6.28, flashUntil: 0,
      };
      allNodes.push(node);
      epNodes.push(node);
      nodeById.set(node.id, node);
      adj.set(node.id, new Set());
    };

    for (const [tag, list] of clusterBuckets.entries()) {
      const s = tagSeed.get(tag);
      // Higher importance/freshness near cluster heart, older memories gently orbit outer shell
      list.sort((a, b) => ((b.importance ?? 0.5) + (b.freshness ?? 0.5)) - ((a.importance ?? 0.5) + (a.freshness ?? 0.5)));
      const nCount = list.length;
      list.forEach((e, rank) => {
        const h2 = seededHash(e.id + ':2');
        const h3 = seededHash(e.id + ':3');
        const shellFrac = Math.sqrt((rank + 0.6) / Math.max(1, nCount));
        const rad = (10 + shellFrac * s.spread) * (0.86 + h2 * 0.28);
        const theta = rank * GOLDEN_ANGLE + seededHash(tag) * 6.28;
        const elev = (h3 - 0.5) * 1.15;
        const cosE = Math.cos(elev);
        const x = s.x + Math.cos(theta) * rad * cosE;
        const z = s.z + Math.sin(theta) * rad * cosE;
        const y = s.y + Math.sin(elev) * rad * 0.62;
        createEpNode(e, x, y, z, s);
      });
    }

    // Unclustered episodic memories distributed smoothly along outer spiral lanes by freshness
    unclustered.sort((a, b) => (b.freshness ?? 0.5) - (a.freshness ?? 0.5));
    unclustered.forEach((e, idx) => {
      const h1 = seededHash(e.id + ':1'), h2 = seededHash(e.id + ':2'), h3 = seededHash(e.id + ':3');
      const frac = (idx + 0.5) / Math.max(1, unclustered.length);
      const r = innerGuard + 35 + Math.pow(frac, 0.78) * (outerRadius - innerGuard - 45) * (0.88 + h2 * 0.2);
      const arm = idx % ARMS;
      const ang = (arm / ARMS) * Math.PI * 2 + Math.log(r / (38 * Math.pow(scale, 0.35)) + 1) * 2.15 + (h1 - 0.5) * 0.95;
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;
      const y = (h3 - 0.5) * (66 * Math.pow(scale, 0.6));
      createEpNode(e, x, y, z, null);
    });

    for (const edge of edges) {
      adj.get(edge.source)?.add(edge.target);
      adj.get(edge.target)?.add(edge.source);
    }

    // 3. O(N) Spatial Hash Grid 3D Anti-Clumping Relaxation (handles 50 -> 5,000+ stars smoothly)
    const minSep = 20 * Math.pow(scale, 0.22);
    const cellSize = minSep * 2.35;
    const maxDistSq = cellSize * cellSize;
    const iters = totalEpCount > 1800 ? 22 : totalEpCount > 650 ? 34 : 56;
    const invCell = 1 / cellSize;

    for (let iter = 0; iter < iters; iter++) {
      const alpha = 0.26 * (1 - iter / (iters + 10));
      const grid = new Map();
      for (let i = 0; i < epNodes.length; i++) {
        const n = epNodes[i];
        const cx = Math.floor(n.x * invCell);
        const cy = Math.floor(n.y * invCell);
        const cz = Math.floor(n.z * invCell);
        const key = cx + ',' + cy + ',' + cz;
        let bucket = grid.get(key);
        if (!bucket) { bucket = []; grid.set(key, bucket); }
        bucket.push(i);
      }

      // Local neighborhood repulsion via 27 adjacent spatial hash cells
      for (let i = 0; i < epNodes.length; i++) {
        const a = epNodes[i];
        const cx = Math.floor(a.x * invCell);
        const cy = Math.floor(a.y * invCell);
        const cz = Math.floor(a.z * invCell);
        for (let ox = -1; ox <= 1; ox++) {
          for (let oy = -1; oy <= 1; oy++) {
            for (let oz = -1; oz <= 1; oz++) {
              const bucket = grid.get((cx + ox) + ',' + (cy + oy) + ',' + (cz + oz));
              if (!bucket) continue;
              for (let k = 0; k < bucket.length; k++) {
                const j = bucket[k];
                if (j <= i) continue;
                const b = epNodes[j];
                const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
                const d2 = dx * dx + dy * dy + dz * dz + 16;
                if (d2 > maxDistSq) continue;
                const dist = Math.sqrt(d2);
                const overlap = Math.max(0, 1 - dist / cellSize);
                const f = (460 / d2 + overlap * 2.2) * alpha;
                const inv = 1 / dist;
                a.vx -= dx * inv * f; a.vy -= dy * inv * f; a.vz -= dz * inv * f;
                b.vx += dx * inv * f; b.vy += dy * inv * f; b.vz += dz * inv * f;
              }
            }
          }
        }
      }

      // Gentle edge cohesion
      const idealLen = 46 * Math.pow(scale, 0.25);
      for (const edge of edges) {
        if (edge.type === 'core') continue;
        const a = nodeById.get(edge.source), b = nodeById.get(edge.target);
        if (!a || !b || a.kind === 'core' || b.kind === 'core') continue;
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const dist = Math.hypot(dx, dy, dz) || 1;
        const pull = (dist - idealLen) * 0.0095 * Math.min(2, edge.weight) * alpha;
        a.vx += (dx / dist) * pull; a.vy += (dy / dist) * pull; a.vz += (dz / dist) * pull;
        b.vx -= (dx / dist) * pull; b.vy -= (dy / dist) * pull; b.vz -= (dz / dist) * pull;
      }

      // Cluster home tether + core moat guard + outer galactic disk envelope
      const yLimit = 62 * Math.pow(scale, 0.65);
      for (const n of epNodes) {
        if (n.anchor) {
          n.vx += (n.anchor.x - n.x) * 0.005 * alpha;
          n.vy += (n.anchor.y - n.y) * 0.005 * alpha;
          n.vz += (n.anchor.z - n.z) * 0.005 * alpha;
        }
        const r3 = Math.hypot(n.x, n.y, n.z) || 1;
        if (r3 < innerGuard) {
          const push = (innerGuard - r3) * 0.18;
          n.vx += (n.x / r3) * push; n.vy += (n.y / r3) * push; n.vz += (n.z / r3) * push;
        }
        const r = Math.hypot(n.x, n.z) || 1;
        if (r > outerRadius) {
          const pull = (r - outerRadius) * 0.07;
          n.vx -= (n.x / r) * pull; n.vz -= (n.z / r) * pull;
        }
        if (Math.abs(n.y) > yLimit) {
          n.vy -= (n.y - Math.sign(n.y) * yLimit) * 0.04;
        } else {
          n.vy -= n.y * 0.008;
        }
        n.x += n.vx; n.y += n.vy; n.z += n.vz;
        n.vx *= 0.78; n.vy *= 0.78; n.vz *= 0.78;
      }
    }

    // 4. Build Volumetric Nebula Gas Billboards scaled with galaxyScale
    const clouds = [];
    const pushCloud = (x, y, z, r, g, b, a, size, seed) => clouds.push(x, y, z, r, g, b, a, size, seed);

    // Galactic core soft ice-blue & champagne mist
    pushCloud(0, 0, 0, 0.42, 0.64, 0.96, 0.19, 320, 0.13);
    pushCloud(12, -8, -10, 0.56, 0.36, 0.74, 0.16, 400, 0.47);
    pushCloud(-18, 6, 14, 0.24, 0.44, 0.84, 0.15, 460, 0.81);

    for (let arm = 0; arm < ARMS; arm++) {
      for (let k = 0; k < 16; k++) {
        const t = k / 15;
        const rad = (88 + t * 365) * scale;
        const ang = (arm / ARMS) * Math.PI * 2 + Math.log(rad / (38 * Math.pow(scale, 0.35)) + 1) * 2.15 + (Math.random() - 0.5) * 0.32;
        const x = Math.cos(ang) * rad + (Math.random() - 0.5) * 35 * scale;
        const z = Math.sin(ang) * rad + (Math.random() - 0.5) * 35 * scale;
        const y = (Math.random() - 0.5) * 42 * Math.pow(scale, 0.5);
        const palette = k % 3;
        const cloudSz = (240 + t * 140) * Math.pow(scale, 0.65);
        if (palette === 0) pushCloud(x, y, z, 0.16, 0.32, 0.76, 0.13 * (1 - t * 0.35), cloudSz, Math.random() * 10);
        else if (palette === 1) pushCloud(x, y, z, 0.40, 0.22, 0.66, 0.12 * (1 - t * 0.35), cloudSz, Math.random() * 10);
        else pushCloud(x, y, z, 0.14, 0.46, 0.66, 0.11 * (1 - t * 0.35), cloudSz * 0.92, Math.random() * 10);
      }
    }

    (data.topTags || []).slice(0, 12).forEach((t, idx) => {
      const members = epNodes.filter(n => (n.tags || []).includes(t.tag));
      if (members.length < 2) return;
      const cx = members.reduce((s, n) => s + n.x, 0) / members.length;
      const cy = members.reduce((s, n) => s + n.y, 0) / members.length;
      const cz = members.reduce((s, n) => s + n.z, 0) / members.length;
      const sz = (195 + Math.sqrt(members.length) * 18) * Math.pow(scale, 0.35);
      if (idx % 2 === 0) pushCloud(cx, cy, cz, 0.88, 0.64, 0.38, 0.13, sz, idx + 1.3);
      else pushCloud(cx, cy, cz, 0.34, 0.56, 0.88, 0.13, sz, idx + 4.7);
    });

    nebulaCount = clouds.length / 9;
    gl.bindBuffer(gl.ARRAY_BUFFER, nebulaBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(clouds), gl.STATIC_DRAW);

    // Timeline bounds
    const times = allNodes.map(n => n.occurredAt || n.createdAt).filter(Boolean);
    minTime = times.length ? Math.min(...times) : Date.now() - 86400000;
    maxTime = times.length ? Math.max(...times) : Date.now();
    timelineCutoff = maxTime + 86400000;
    document.getElementById('tlSlider').value = '1000';
    document.getElementById('tlDate').textContent = '全部时间';

    staticEdgesDirty = true;
    renderStats();
    renderTagRail();
    renderTable();
  }

  function isVisible(node) {
    if (node.kind === 'episodic' && node.status === 'superseded' && !showSuperseded) return false;
    if ((node.occurredAt || node.createdAt || 0) > timelineCutoff) return false;
    return true;
  }
  function isHighlighted(node) {
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      return (node.content || '').toLowerCase().includes(q)
        || (node.factKey || '').toLowerCase().includes(q)
        || (node.tags || []).some(t => t.toLowerCase().includes(q));
    }
    if (activeTag) return (node.tags || []).includes(activeTag);
    if (selectedId) return node.id === selectedId || adj.get(selectedId)?.has(node.id);
    if (hoveredId) return node.id === hoveredId || adj.get(hoveredId)?.has(node.id);
    return true;
  }
  function hasActiveFilter() { return Boolean(searchTerm || activeTag || selectedId || hoveredId); }

  function rebuildStaticEdgesBuffer() {
    const filtering = hasActiveFilter();
    const arr = [];
    // Soften static line alpha when graph grows very dense so light pulses stay luminous & crisp
    const denseAtten = Math.min(1.0, Math.sqrt(320 / Math.max(320, edges.length)));
    for (const e of edges) {
      const a = nodeById.get(e.source), b = nodeById.get(e.target);
      if (!a || !b || a.kind === 'core' || b.kind === 'core') continue;
      if (!isVisible(a) || !isVisible(b)) continue;
      const hi = filtering && isHighlighted(a) && isHighlighted(b);
      let al = 0.068 * denseAtten;
      if (filtering) al = hi ? 0.44 : 0.014;
      const [r, g, bl] = hi ? [0.98, 0.88, 0.68] : [0.66, 0.78, 0.96];
      arr.push(a.x, a.y, a.z, r, g, bl, al, b.x, b.y, b.z, r, g, bl, al);
    }
    staticLineVertCount = arr.length / 7;
    gl.bindBuffer(gl.ARRAY_BUFFER, staticLineBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(arr), gl.STATIC_DRAW);
    staticEdgesDirty = false;
  }

  function renderStats() {
    const s = graph.stats;
    document.getElementById('brandStats').innerHTML =
      \`<span>\${s.core} 银心恒星</span><span class="dot-sep">·</span>\`
      + \`<span>\${s.activeEpisodic} 记忆星辰</span><span class="dot-sep">·</span>\`
      + \`<span>\${s.edges} 引力丝线</span>\`;
  }

  function renderTagRail() {
    const rail = document.getElementById('tagRail');
    const tags = graph.topTags || [];
    if (!tags.length) { rail.innerHTML = ''; return; }
    rail.innerHTML = '<div class="rail-label">星团星云</div>' + tags.slice(0, 16).map(t =>
      \`<button class="tag-pill \${activeTag === t.tag ? 'active' : ''}" data-tag="\${esc(t.tag)}">
        <span>#\${esc(t.tag)}</span><span class="cnt">\${t.count}</span>
      </button>\`
    ).join('');
    rail.querySelectorAll('.tag-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.tag;
        activeTag = activeTag === tag ? null : tag;
        selectedId = null; closeDrawer(); renderTagRail();
        staticEdgesDirty = true;
        if (activeTag) focusTag3D(activeTag); else resetCamera();
      });
    });
  }

  function focusTag3D(tag) {
    const pts = allNodes.filter(n => isVisible(n) && (n.tags || []).includes(tag));
    if (!pts.length) return;
    const cx = pts.reduce((s, n) => s + n.x, 0) / pts.length;
    const cy = pts.reduce((s, n) => s + n.y, 0) / pts.length;
    const cz = pts.reduce((s, n) => s + n.z, 0) / pts.length;
    const spread = Math.max(80, ...pts.map(n => Math.hypot(n.x - cx, n.y - cy, n.z - cz)));
    cam.tTarget = [cx, cy, cz];
    cam.tDist = Math.min(maxCamDist * 0.6, Math.max(260, spread * 2.4));
    cam.tPitch = 0.44;
    lastInteractAt = performance.now();
  }

  function resetCamera() {
    cam.tYaw = 0.42; cam.tPitch = 0.50; cam.tDist = defaultCamDist; cam.tTarget = [0, 0, 0];
  }

  // ---- Immersive Appreciation Mode ----
  function pokeImmersiveBar() {
    if (!immersive) return;
    const bar = document.getElementById('immersiveBar');
    bar.classList.add('awake');
    document.body.classList.remove('cursor-hidden');
    clearTimeout(immersiveAwakeTimer);
    immersiveAwakeTimer = setTimeout(() => {
      if (immersive) {
        bar.classList.remove('awake');
        document.body.classList.add('cursor-hidden');
      }
    }, 2800);
  }

  function enterImmersive() {
    if (immersive) return;
    immersive = true;
    // Switch back to 3D sky if currently in table view
    if (viewMode !== 'sky') {
      viewMode = 'sky';
      document.getElementById('btnViewSky').classList.add('active');
      document.getElementById('btnViewTable').classList.remove('active');
      document.getElementById('tableOverlay').classList.remove('open');
    }
    closeDrawer();
    document.getElementById('diaryModal').classList.remove('open');
    document.getElementById('tooltip').classList.remove('show');
    activeTag = null; searchTerm = '';
    document.getElementById('searchInput').value = '';
    hoveredId = null;
    staticEdgesDirty = true;
    renderTagRail();

    document.body.classList.add('immersive');
    cam.tTarget = [0, 0, 0];
    cam.tDist = Math.round(defaultCamDist * 0.96);
    cam.tPitch = 0.42;
    lastInteractAt = 0;

    // Try browser fullscreen (gracefully falls back to full-viewport immersive if unavailable)
    try {
      const req = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
      if (req) Promise.resolve(req.call(document.documentElement)).catch(() => {});
    } catch {}

    bgmPlayer.enter();
    pokeImmersiveBar();
    toast('已进入沉浸星海 · 按 Esc 或双击退出');
  }

  function exitImmersive() {
    if (!immersive) return;
    immersive = false;
    clearTimeout(immersiveAwakeTimer);
    document.body.classList.remove('immersive', 'cursor-hidden');
    document.getElementById('immersiveBar').classList.remove('awake');
    bgmPlayer.leave();
    try {
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      }
    } catch {}
  }

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && immersive) exitImmersive();
  });
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && immersive) exitImmersive();
  });

  function renderTable() {
    const tbody = document.getElementById('tableBody');
    const list = allNodes.filter(n => isVisible(n) && (!searchTerm || isHighlighted(n)) && (!activeTag || (n.tags || []).includes(activeTag)));
    tbody.innerHTML = list.map(n => {
      const badge = n.kind === 'core'
        ? '<span class="badge core">银心恒星</span>'
        : n.status === 'superseded'
          ? '<span class="badge sup">残影星</span>'
          : '<span class="badge ep">记忆星辰</span>';
      const dt = n.sourceDate || fmtDate(n.occurredAt || n.createdAt);
      const tags = (n.tags || []).slice(0, 4).map(t => \`<span class="d-tag">#\${esc(t)}</span>\`).join(' ');
      return \`<tr data-id="\${esc(n.id)}">
        <td>\${badge}</td><td style="color:var(--text-dim);font-variant-numeric:tabular-nums">\${esc(dt)}</td>
        <td>\${esc(n.content)}</td><td>\${tags}</td><td style="color:var(--gold)">\${Math.round((n.freshness ?? 1) * 100)}%</td>
      </tr>\`;
    }).join('');
    tbody.querySelectorAll('tr').forEach(tr => {
      tr.addEventListener('click', () => {
        const n = nodeById.get(tr.dataset.id);
        if (n) selectNode(n);
      });
    });
  }

  function selectNode(node) {
    selectedId = node.id;
    staticEdgesDirty = true;
    cam.tTarget = [node.x, node.y, node.z];
    cam.tDist = Math.min(cam.tDist, 280);
    lastInteractAt = performance.now();
    triggerFocusPulses(node.id);
    openDrawer(node);
  }

  function openDrawer(node) {
    const drawer = document.getElementById('drawer');
    const badges = document.getElementById('drawerBadges');
    const body = document.getElementById('drawerBody');
    const foot = document.getElementById('drawerFoot');

    const kindBadge = node.kind === 'core'
      ? '<span class="badge core">银心常驻恒星</span>'
      : node.status === 'superseded'
        ? '<span class="badge sup">历史残影星</span>'
        : '<span class="badge ep">远期记忆星辰</span>';
    const subjName = { user: '关于爸爸', zhiyu: '关于鱼鱼', shared: '共同记忆' }[node.subject] || node.subject;
    badges.innerHTML = kindBadge + \`<span class="badge">\${esc(subjName)}</span>\`
      + (node.category ? \`<span class="badge">\${esc(node.category)}</span>\` : '');

    const freshPct = Math.round((node.freshness ?? 1) * 100);
    const impPct = Math.round((node.importance ?? 0.5) * 100);
    const emoPct = Math.round((node.emotionIntensity ?? 0.3) * 100);
    const dt = node.sourceDate || fmtDate(node.occurredAt || node.createdAt);
    const lastRec = node.lastRecalledAt ? fmtDateTime(node.lastRecalledAt) : '尚未被动召回';
    const tagHtml = (node.tags || []).map(t => \`<span class="d-tag" data-tag="\${esc(t)}">#\${esc(t)}</span>\`).join('')
      || '<span style="font-size:12px;color:var(--text-faint)">暂无标签</span>';

    body.innerHTML = \`
      <div class="mem-content">\${esc(node.content)}</div>
      \${node.evidenceQuote ? \`<div class="mem-quote">“\${esc(node.evidenceQuote)}”</div>\` : ''}
      <div class="meta-grid">
        <div class="meta-item"><div class="meta-k">鲜活度</div><div class="meta-v">\${freshPct}%<div class="meter-track"><div class="meter-fill" style="width:\${freshPct}%"></div></div></div></div>
        <div class="meta-item"><div class="meta-k">重要度 / 情绪</div><div class="meta-v">\${impPct}% / \${emoPct}%</div></div>
        <div class="meta-item"><div class="meta-k">记录日期</div><div class="meta-v">\${esc(dt)}</div></div>
        <div class="meta-item"><div class="meta-k">最近召回 (\${node.recallCount || 0}次)</div><div class="meta-v">\${esc(lastRec)}</div></div>
        \${node.factKey ? \`<div class="meta-item" style="grid-column:1/-1"><div class="meta-k">事实键 (fact_key)</div><div class="meta-v">\${esc(node.factKey)}</div></div>\` : ''}
      </div>
      <div>
        <div class="meta-k" style="margin-bottom:8px">关联星团标签</div>
        <div class="drawer-tags">\${tagHtml}</div>
        \${node.kind === 'episodic' ? \`
          <div class="tag-edit-row">
            <input class="tag-edit-input" id="tagEditInput" value="\${esc((node.tags || []).join(' '))}" placeholder="用空格或逗号分隔，最多 4 个标签" />
            <button class="act-btn" style="flex:0 0 64px" id="btnSaveTags">保存</button>
          </div>\` : ''}
      </div>
    \`;

    body.querySelectorAll('.d-tag').forEach(el => {
      el.addEventListener('click', () => { activeTag = el.dataset.tag; staticEdgesDirty = true; renderTagRail(); focusTag3D(activeTag); });
    });
    body.querySelector('#btnSaveTags')?.addEventListener('click', async () => {
      await runAction({ action: 'update-tags', memoryId: node.id, tags: body.querySelector('#tagEditInput').value, confirm: true }, '标签已更新');
    });

    const diaryDate = node.sourceDate || fmtDate(node.occurredAt || node.createdAt);
    const hasDiary = (graph.diaryDates || []).includes(diaryDate);
    foot.innerHTML = \`
      <button class="diary-btn" id="btnOpenDiary" \${hasDiary ? '' : 'disabled'}>
        \${hasDiary ? '翻阅当日亲笔随手笔记（' + esc(diaryDate) + '）' : '当日无归档随手笔记（' + esc(diaryDate) + '）'}
      </button>
      <div class="act-row">
        \${node.kind === 'episodic' && node.status === 'active'
          ? '<button class="act-btn" id="btnPromote">升为恒星（常驻）</button>'
          : node.kind === 'core' ? '<button class="act-btn" id="btnDemote">降回星海</button>' : ''}
        <button class="act-btn danger" id="btnBlock">\${node.kind === 'core' ? '删除并否决' : '屏蔽召回'}</button>
      </div>
    \`;
    foot.querySelector('#btnOpenDiary')?.addEventListener('click', () => openDiary(diaryDate));
    foot.querySelector('#btnPromote')?.addEventListener('click', async () => {
      if (!confirm('确认把这颗记忆升为常驻恒星吗？')) return;
      await runAction({ action: 'promote', memoryId: node.id, confirm: true }, '已升为常驻恒星');
    });
    foot.querySelector('#btnDemote')?.addEventListener('click', async () => {
      if (!confirm('确认把这颗常驻恒星降回远期星海吗？（记忆不会丢失）')) return;
      await runAction({ action: 'demote', memoryId: node.id, confirm: true }, '已降回远期星海');
    });
    foot.querySelector('#btnBlock')?.addEventListener('click', async () => {
      if (!confirm('确认屏蔽/删除这条记忆并开启 30 天防复活冷却吗？')) return;
      await runAction({ action: 'block', memoryId: node.id, confirm: true }, '已屏蔽并记入 30 天冷却');
      closeDrawer();
    });
    drawer.classList.add('open');
  }
  function closeDrawer() {
    if (selectedId !== null) staticEdgesDirty = true;
    selectedId = null;
    document.getElementById('drawer').classList.remove('open');
  }

  async function openDiary(date) {
    const modal = document.getElementById('diaryModal');
    document.getElementById('diaryTitle').textContent = '当日亲笔随手笔记 · ' + date;
    document.getElementById('diaryBody').textContent = '正在翻阅手账…';
    modal.classList.add('open');
    try {
      const res = await fetch(\`\${API_BASE}/diary?date=\${encodeURIComponent(date)}\`);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '未找到日记');
      document.getElementById('diaryBody').innerHTML = data.segments.map(s =>
        \`<div class="diary-seg"><div class="diary-seg-name">\${esc(s.name)}</div><div>\${esc(s.content)}</div></div>\`
      ).join('');
    } catch (e) { document.getElementById('diaryBody').textContent = '未能读取当日笔记：' + e.message; }
  }

  async function runAction(payload, okMsg) {
    try {
      const res = await fetch(\`\${API_BASE}/action\`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '操作失败');
      toast(okMsg);
      await loadGraph(true);
    } catch (e) { toast('操作未完成：' + e.message); }
  }
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg; el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2600);
  }

  // ---- Attribute Binder Helper ----
  function bindStride(prog, buf, layout) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const stride = layout.reduce((s, x) => s + x[1], 0) * 4;
    let offset = 0;
    for (const [name, size] of layout) {
      const loc = gl.getAttribLocation(prog, name);
      if (loc >= 0) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
      }
      offset += size * 4;
    }
  }

  // Helper to push a segmented 3D orbital arc (with stylish breaks & moving satellites)
  function pushDynamicRing({ lines, fxStars, rad, rx, ry, rz, spin, arcs, col, alpha, dotCount, satCount, tSec }) {
    const segs = 96;
    for (const [aStart, aEnd] of arcs) {
      const steps = Math.max(8, Math.round(((aEnd - aStart) / (Math.PI * 2)) * segs));
      for (let i = 0; i < steps; i++) {
        const a1 = spin + aStart + ((aEnd - aStart) * i) / steps;
        const a2 = spin + aStart + ((aEnd - aStart) * (i + 1)) / steps;
        const p1 = rot3D(Math.cos(a1) * rad, 0, Math.sin(a1) * rad, rx, ry, rz);
        const p2 = rot3D(Math.cos(a2) * rad, 0, Math.sin(a2) * rad, rx, ry, rz);
        // Subtle brightness fade near arc ends
        const edgeFade = Math.sin(((i + 0.5) / steps) * Math.PI);
        const al = alpha * (0.42 + 0.58 * Math.pow(edgeFade, 0.45));
        lines.push(p1[0], p1[1], p1[2], col[0], col[1], col[2], al, p2[0], p2[1], p2[2], col[0], col[1], col[2], al);
      }
    }
    if (dotCount > 0) {
      const dotRad = rad * 0.885;
      for (let i = 0; i < dotCount; i++) {
        const a = -spin * 0.55 + (i / dotCount) * Math.PI * 2;
        const p = rot3D(Math.cos(a) * dotRad, 0, Math.sin(a) * dotRad, rx, ry, rz);
        const tickGlow = 0.28 + 0.24 * Math.sin(tSec * 2.2 + i * 0.55);
        fxStars.push(p[0], p[1], p[2], col[0], col[1], col[2], tickGlow, 4.6, 0.0, i * 0.4);
      }
    }
    for (let s = 0; s < satCount; s++) {
      const satAng = spin * 1.9 + s * Math.PI;
      const sp = rot3D(Math.cos(satAng) * rad, 0, Math.sin(satAng) * rad, rx, ry, rz);
      fxStars.push(sp[0], sp[1], sp[2], 0.94, 0.98, 1.0, 0.92, 13.5, 0.72, s * 2.1);
      // Short curved comet wake behind orbital satellite
      for (let k = 0; k < 5; k++) {
        const ta1 = satAng - k * 0.055;
        const ta2 = satAng - (k + 1) * 0.055;
        const tp1 = rot3D(Math.cos(ta1) * rad, 0, Math.sin(ta1) * rad, rx, ry, rz);
        const tp2 = rot3D(Math.cos(ta2) * rad, 0, Math.sin(ta2) * rad, rx, ry, rz);
        const fal = (1 - k / 5) * 0.58;
        lines.push(tp1[0], tp1[1], tp1[2], 0.88, 0.95, 1.0, fal, tp2[0], tp2[1], tp2[2], 0.74, 0.88, 1.0, fal * 0.45);
      }
    }
  }

  // ---- 60fps WebGL 3D Spiral Nebula Render Loop ----
  function render(now) {
    requestAnimationFrame(render);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameAt) * 0.001));
    lastFrameAt = now;
    if (viewMode !== 'sky') return;
    const tSec = now * 0.001;

    // Gentle idle galactic orbit (enhanced cinematic cruise in immersive mode)
    if (!dragMode && !selectedId && (immersive ? now - lastInteractAt > 2600 : now - lastInteractAt > 3500)) {
      if (immersive) {
        cam.tYaw += 0.00145;
        cam.tPitch += (0.36 + Math.sin(tSec * 0.16) * 0.20 - cam.tPitch) * 0.012;
        cam.tDist += (defaultCamDist * (0.94 + Math.sin(tSec * 0.11) * 0.08) - cam.tDist) * 0.01;
      } else {
        cam.tYaw += 0.00075;
      }
    }
    cam.yaw += (cam.tYaw - cam.yaw) * 0.08;
    cam.pitch += (cam.tPitch - cam.pitch) * 0.08;
    cam.dist += (cam.tDist - cam.dist) * 0.09;
    cam.target[0] += (cam.tTarget[0] - cam.target[0]) * 0.09;
    cam.target[1] += (cam.tTarget[1] - cam.target[1]) * 0.09;
    cam.target[2] += (cam.tTarget[2] - cam.target[2]) * 0.09;

    // Slowly rotate the central 3D geodesic core sphere with gentle axial wobble
    coreAngle += 0.0032;
    const coreRx = Math.sin(tSec * 0.21) * 0.14;
    const coreRz = Math.cos(tSec * 0.17) * 0.10;
    for (const n of coreNodesList) {
      const p = rot3D(n.baseVec[0] * CORE_RADIUS, n.baseVec[1] * CORE_RADIUS, n.baseVec[2] * CORE_RADIUS, coreRx, coreAngle, coreRz);
      n.x = p[0]; n.y = p[1]; n.z = p[2];
    }

    if (playing) {
      const slider = document.getElementById('tlSlider');
      let v = Number(slider.value) + 3.2;
      if (v >= 1000) { v = 1000; playing = false; document.getElementById('btnPlay').textContent = '▶'; }
      slider.value = String(v);
      updateTimelineFromSlider();
    }

    if (staticEdgesDirty && graph) rebuildStaticEdgesBuffer();

    // Update flying memory light pulses
    const maxPulses = immersive ? 44 : 32;
    const spawnInterval = immersive ? 140 : 195;
    if (graph && pulses.length < maxPulses && now - lastPulseSpawnAt > spawnInterval) {
      spawnPulse(now);
      lastPulseSpawnAt = now;
    }
    for (let i = pulses.length - 1; i >= 0; i--) {
      const p = pulses[i];
      p.t += p.speed * dt;
      if (p.t >= 1 + p.tailLen) {
        if (p.b && !p.b._isOriginProxy) p.b.flashUntil = now + 750;
        pulses.splice(i, 1);
      } else if (p.t >= 1.0 && !p.arrived) {
        p.arrived = true;
        if (p.b && !p.b._isOriginProxy) p.b.flashUntil = now + 750;
      }
    }

    // Build View-Projection Matrix
    const eye = [
      cam.target[0] + cam.dist * Math.cos(cam.pitch) * Math.sin(cam.yaw),
      cam.target[1] + cam.dist * Math.sin(cam.pitch),
      cam.target[2] + cam.dist * Math.cos(cam.pitch) * Math.cos(cam.yaw),
    ];
    const proj = mat4Persp(Math.PI / 3.4, W / Math.max(1, H), 5, Math.max(4500, maxCamDist * 3));
    const view = mat4LookAt(eye, cam.target, [0, 1, 0]);
    const mvp = mat4Mul(proj, view);
    currentMVP = mvp;
    const scaleFactor = H * DPR * 0.92;

    // Clear to deep cosmic midnight void
    gl.clearColor(0.010, 0.014, 0.030, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    // PASS 1: Volumetric Nebula Gas Clouds
    if (nebulaCount > 0) {
      gl.useProgram(nebulaProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(nebulaProg, 'uMVP'), false, mvp);
      gl.uniform1f(gl.getUniformLocation(nebulaProg, 'uScale'), scaleFactor);
      gl.uniform1f(gl.getUniformLocation(nebulaProg, 'uTime'), tSec);
      bindStride(nebulaProg, nebulaBuf, [['aPos', 3], ['aCol', 4], ['aSize', 1], ['aSeed', 1]]);
      gl.drawArrays(gl.POINTS, 0, nebulaCount);
    }

    // PASS 2: 4,800 Shimmering Milky Way Star-Dust Particles
    gl.useProgram(starProg);
    gl.uniformMatrix4fv(gl.getUniformLocation(starProg, 'uMVP'), false, mvp);
    gl.uniform1f(gl.getUniformLocation(starProg, 'uScale'), scaleFactor);
    gl.uniform1f(gl.getUniformLocation(starProg, 'uTime'), tSec);
    bindStride(starProg, dustBuf, [['aPos', 3], ['aCol', 4], ['aSize', 1], ['aFlare', 1], ['aPhase', 1]]);
    gl.drawArrays(gl.POINTS, 0, DUST_COUNT);

    // PASS 3A: Cached Static Constellation Silk Threads
    if (staticLineVertCount > 0) {
      gl.useProgram(lineProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, 'uMVP'), false, mvp);
      bindStride(lineProg, staticLineBuf, [['aPos', 3], ['aCol', 4]]);
      gl.drawArrays(gl.LINES, 0, staticLineVertCount);
    }

    // PASS 3B: Dynamic Lines (Geodesic Core + Dual Rotating Armillary Rings + Core Edges + Flying Light Pulse Trails)
    const filtering = hasActiveFilter();
    const dynLines = [];
    const fxStars = [];
    const pushLine = (x1, y1, z1, x2, y2, z2, r, g, b, a) => {
      dynLines.push(x1, y1, z1, r, g, b, a, x2, y2, z2, r, g, b, a);
    };

    // Rotated geodesic wireframe + luminous mesh vertices (matching translucent crystal-blue polyhedron)
    const rotVerts = geo.verts.map(v => rot3D(v[0] * CORE_RADIUS, v[1] * CORE_RADIUS, v[2] * CORE_RADIUS, coreRx, coreAngle, coreRz));
    const coreBreath = 0.88 + 0.12 * Math.sin(tSec * 1.4);
    for (const [u, v] of geo.edges) {
      const a = rotVerts[u], b = rotVerts[v];
      pushLine(a[0], a[1], a[2], b[0], b[1], b[2], 0.78, 0.90, 1.0, (filtering ? 0.16 : 0.34) * coreBreath);
    }
    for (let i = 0; i < rotVerts.length; i++) {
      const p = rotVerts[i];
      fxStars.push(p[0], p[1], p[2], 0.86, 0.94, 1.0, (filtering ? 0.32 : 0.62) * coreBreath, 10.5, 0.32, i * 0.5);
    }

    // Dual Rotating 3D Armillary Orbital Rings around central sphere!
    const ringAlpha = filtering ? 0.20 : 0.50;
    // Ring 1 (Outer Primary Dual-Track Ring with Arc Breaks + Dotted Degree Scale + Orbiting Satellites)
    const r1Rx = 0.42 + Math.sin(tSec * 0.22) * 0.14;
    const r1Ry = tSec * 0.14;
    const r1Rz = -0.34 + Math.cos(tSec * 0.18) * 0.10;
    pushDynamicRing({
      lines: dynLines, fxStars,
      rad: CORE_RADIUS * 1.56, rx: r1Rx, ry: r1Ry, rz: r1Rz,
      spin: tSec * 0.32,
      arcs: [[0.14, 2.86], [3.28, 6.02]],
      col: [0.68, 0.86, 1.0], alpha: ringAlpha,
      dotCount: 40, satCount: 2, tSec,
    });
    pushDynamicRing({
      lines: dynLines, fxStars,
      rad: CORE_RADIUS * 1.72, rx: r1Rx, ry: r1Ry, rz: r1Rz,
      spin: -tSec * 0.18,
      arcs: [[0.55, 2.55], [3.70, 5.75]],
      col: [0.58, 0.78, 0.98], alpha: ringAlpha * 0.68,
      dotCount: 0, satCount: 1, tSec,
    });

    // Ring 2 (Inner Cross-Tilted Counter-Rotating Ring with Luminous Arcs & Fast Gliding Light Pearl)
    const r2Rx = -0.68 + Math.cos(tSec * 0.25) * 0.16;
    const r2Ry = -tSec * 0.22;
    const r2Rz = 0.58 + Math.sin(tSec * 0.20) * 0.12;
    pushDynamicRing({
      lines: dynLines, fxStars,
      rad: CORE_RADIUS * 1.32, rx: r2Rx, ry: r2Ry, rz: r2Rz,
      spin: -tSec * 0.48,
      arcs: [[0.10, 2.45], [3.18, 5.60]],
      col: [0.84, 0.92, 1.0], alpha: ringAlpha * 0.85,
      dotCount: 24, satCount: 2, tSec,
    });

    // Dynamic core-to-episodic edges (attached to rotating core stars)
    for (const e of edges) {
      const a = nodeById.get(e.source), b = nodeById.get(e.target);
      if (!a || !b || (a.kind !== 'core' && b.kind !== 'core')) continue;
      if (!isVisible(a) || !isVisible(b)) continue;
      const hi = filtering && isHighlighted(a) && isHighlighted(b);
      const al = filtering ? (hi ? 0.52 : 0.015) : 0.075;
      const [r, g, bl] = hi ? [0.98, 0.88, 0.68] : [0.72, 0.84, 1.0];
      pushLine(a.x, a.y, a.z, b.x, b.y, b.z, r, g, bl, al);
    }

    // Flying Memory Light Pulses (Comet Trails + Glowing Moving Heads)
    for (const p of pulses) {
      const headT = Math.min(1, p.t);
      const tailT = Math.max(0, p.t - p.tailLen);
      if (headT <= tailT) continue;
      const ax = p.a.x, ay = p.a.y, az = p.a.z;
      const dx = p.b.x - ax, dy = p.b.y - ay, dz = p.b.z - az;
      const segs = 6;
      const fadeOut = p.t > 1 ? Math.max(0, 1 - (p.t - 1) / p.tailLen) : 1;
      const fadeIn = Math.min(1, p.t / 0.14);
      const env = fadeIn * fadeOut * (filtering && p.kind !== 'hi' ? 0.32 : 1.0);
      for (let s = 0; s < segs; s++) {
        const f0 = s / segs, f1 = (s + 1) / segs;
        const t0 = tailT + (headT - tailT) * f0;
        const t1 = tailT + (headT - tailT) * f1;
        const x0 = ax + dx * t0, y0 = ay + dy * t0, z0 = az + dz * t0;
        const x1 = ax + dx * t1, y1 = ay + dy * t1, z1 = az + dz * t1;
        const a0 = Math.pow(f0, 1.7) * 0.88 * env;
        const a1 = Math.pow(f1, 1.7) * 0.94 * env;
        dynLines.push(
          x0, y0, z0, p.col[0] * 0.85, p.col[1] * 0.92, p.col[2], a0,
          x1, y1, z1, 1.0, 0.99, 0.96, a1,
        );
      }
      if (p.t <= 1.0) {
        const hx = ax + dx * headT, hy = ay + dy * headT, hz = az + dz * headT;
        const headSz = p.kind === 'hi' ? 19 : 14.5;
        fxStars.push(hx, hy, hz, p.col[0], p.col[1], p.col[2], 0.98 * env, headSz, 0.85, p.t * 10);
      }
    }

    if (dynLines.length) {
      gl.useProgram(lineProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, 'uMVP'), false, mvp);
      gl.bindBuffer(gl.ARRAY_BUFFER, dynLineBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(dynLines), gl.DYNAMIC_DRAW);
      bindStride(lineProg, dynLineBuf, [['aPos', 3], ['aCol', 4]]);
      gl.drawArrays(gl.LINES, 0, dynLines.length / 7);
    }

    // PASS 4: Interactive Memory Stars with Density-Aware Energy Conservation (prevents whiteout at large N!)
    let visibleCount = 0;
    for (const n of allNodes) { if (isVisible(n)) visibleCount++; }
    const densityAtten = 1 / Math.pow(Math.max(1, visibleCount / 180), 0.28);
    const sizeAtten = 1 / Math.pow(Math.max(1, visibleCount / 220), 0.16);

    const memVerts = [];
    for (const n of allNodes) {
      if (!isVisible(n)) continue;
      const hi = isHighlighted(n);
      const isSel = n.id === selectedId || n.id === hoveredId;
      const flash = n.flashUntil > now ? Math.sin(((n.flashUntil - now) / 750) * Math.PI) * 0.55 : 0;

      if (n.kind === 'core') {
        let al = 1.0;
        if (filtering && !hi) al *= 0.20;
        const sz = (25 + flash * 8) * (isSel ? 1.5 : 1.0);
        const flare = (isSel ? 1.35 : 0.82) + flash * 0.4;
        memVerts.push(n.x, n.y, n.z, n.rgb[0], n.rgb[1], n.rgb[2], al, sz, flare, n.phase);
      } else {
        const prom = n.prominence ?? 0.5;
        // Tiered star magnitudes: prominent stars stay radiant while dense background memories stay pinpoint-crisp
        const tierBoost = prom > 0.72 ? 1.0 : (0.58 + prom * 0.45) * densityAtten;
        let al = Math.min(1.0, (0.48 + (n.freshness ?? 0.5) * 0.48) * tierBoost + flash);
        if (n.status === 'superseded') al *= 0.42;
        if (filtering && !hi) al *= 0.14;
        const baseSize = (12.5 + (n.freshness ?? 0.5) * 10 + (n.importance ?? 0.5) * 8.5) * sizeAtten;
        const sz = (baseSize + flash * 7.5) * (isSel ? 1.55 : 1.0);
        const flare = (isSel || (hi && filtering))
          ? (isSel ? 1.3 : 0.82)
          : (prom > 0.74 ? 0.36 : 0.10) + flash * 0.55;
        memVerts.push(n.x, n.y, n.z, n.rgb[0], n.rgb[1], n.rgb[2], al, sz, flare, n.phase);
      }
    }
    if (memVerts.length) {
      gl.useProgram(starProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(starProg, 'uMVP'), false, mvp);
      gl.uniform1f(gl.getUniformLocation(starProg, 'uScale'), scaleFactor);
      gl.uniform1f(gl.getUniformLocation(starProg, 'uTime'), tSec);
      gl.bindBuffer(gl.ARRAY_BUFFER, memStarBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(memVerts), gl.DYNAMIC_DRAW);
      bindStride(starProg, memStarBuf, [['aPos', 3], ['aCol', 4], ['aSize', 1], ['aFlare', 1], ['aPhase', 1]]);
      gl.drawArrays(gl.POINTS, 0, memVerts.length / 10);
    }

    // PASS 4B: FX Luminous Particles (core mesh nodes, ring degree dots, orbiting satellites, flying pulse heads)
    if (fxStars.length) {
      gl.useProgram(starProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(starProg, 'uMVP'), false, mvp);
      gl.uniform1f(gl.getUniformLocation(starProg, 'uScale'), scaleFactor);
      gl.uniform1f(gl.getUniformLocation(starProg, 'uTime'), tSec);
      gl.bindBuffer(gl.ARRAY_BUFFER, fxStarBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(fxStars), gl.DYNAMIC_DRAW);
      bindStride(starProg, fxStarBuf, [['aPos', 3], ['aCol', 4], ['aSize', 1], ['aFlare', 1], ['aPhase', 1]]);
      gl.drawArrays(gl.POINTS, 0, fxStars.length / 10);
    }

    // PASS 5: Crisp 2D Retina Overlay (whisper-quiet constellation leader labels + selection reticle)
    hctx.clearRect(0, 0, hudCanvas.width, hudCanvas.height);
    hctx.save();
    hctx.scale(DPR, DPR);
    if (graph && cam.dist < maxCamDist * 0.72) {
      hctx.font = '11px -apple-system, "PingFang SC", sans-serif';
      hctx.textAlign = 'center';
      const maxLabels = immersive ? 5 : 8;
      const placedLabels = [];
      for (const t of (graph.topTags || []).slice(0, maxLabels + 4)) {
        if (placedLabels.length >= maxLabels) break;
        const members = epNodes.filter(n => isVisible(n) && (n.tags || []).includes(t.tag));
        if (members.length < 2) continue;
        const cx = members.reduce((s, n) => s + n.x, 0) / members.length;
        const cy = members.reduce((s, n) => s + n.y, 0) / members.length;
        const cz = members.reduce((s, n) => s + n.z, 0) / members.length;
        const sc = projectPoint(mvp, cx, cy + 16, cz);
        if (!sc || sc.x < 56 || sc.x > W - 56 || sc.y < 56 || sc.y > H - 56) continue;
        // Screen-space collision check so labels never pile on top of each other
        if (placedLabels.some(p => Math.abs(p.x - sc.x) < 76 && Math.abs(p.y - sc.y) < 26)) continue;
        placedLabels.push(sc);
        const isAct = activeTag === t.tag;
        const lblAlpha = isAct ? 0.92 : filtering ? 0.14 : (immersive ? 0.26 : 0.42);
        hctx.fillStyle = isAct ? \`rgba(248,228,186,\${lblAlpha})\` : \`rgba(216,228,252,\${lblAlpha})\`;
        hctx.fillText('#' + t.tag, sc.x, sc.y);
      }
    }
    const focusId = !immersive ? (selectedId || hoveredId) : null;
    if (focusId) {
      const fn = nodeById.get(focusId);
      if (fn && isVisible(fn)) {
        const sc = projectPoint(mvp, fn.x, fn.y, fn.z);
        if (sc) {
          hctx.strokeStyle = 'rgba(248, 228, 188, 0.72)';
          hctx.lineWidth = 1;
          hctx.beginPath(); hctx.arc(sc.x, sc.y, 13, 0, Math.PI * 2); hctx.stroke();
        }
      }
    }
    hctx.restore();
  }

  // ---- 3D Ray / Screen-Space Hit Testing ----
  function hitTest3D(sx, sy) {
    if (!currentMVP) return null;
    let best = null, bestD = 20;
    for (const n of allNodes) {
      if (!isVisible(n)) continue;
      const sc = projectPoint(currentMVP, n.x, n.y, n.z);
      if (!sc) continue;
      const d = Math.hypot(sc.x - sx, sc.y - sy);
      if (d < bestD) { bestD = d; best = n; }
    }
    return best;
  }

  // ---- 3D OrbitControls (Left-drag rotate, Right/Shift-drag pan, Wheel zoom) ----
  let dragMode = null, moved = false, dragStart = { x: 0, y: 0 }, camStart = null;
  glCanvas.addEventListener('contextmenu', e => e.preventDefault());
  glCanvas.addEventListener('dblclick', () => {
    if (immersive) exitImmersive();
  });
  glCanvas.addEventListener('pointerdown', e => {
    if (immersive) pokeImmersiveBar();
    dragMode = (e.button === 2 || e.shiftKey) ? 'pan' : 'orbit';
    moved = false;
    dragStart = { x: e.clientX, y: e.clientY };
    camStart = { yaw: cam.tYaw, pitch: cam.tPitch, target: [...cam.tTarget] };
    lastInteractAt = performance.now();
    glCanvas.classList.add('dragging');
  });
  window.addEventListener('pointermove', e => {
    if (immersive) pokeImmersiveBar();
    if (dragMode) {
      const dx = e.clientX - dragStart.x, dy = e.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 4) moved = true;
      lastInteractAt = performance.now();
      if (dragMode === 'orbit') {
        cam.tYaw = camStart.yaw - dx * 0.0055;
        cam.tPitch = Math.max(-1.38, Math.min(1.38, camStart.pitch + dy * 0.0055));
      } else {
        const panScale = cam.dist * 0.0014;
        const rx = Math.cos(cam.yaw), rz = -Math.sin(cam.yaw);
        cam.tTarget[0] = camStart.target[0] - dx * rx * panScale;
        cam.tTarget[2] = camStart.target[2] - dx * rz * panScale;
        cam.tTarget[1] = camStart.target[1] + dy * panScale;
      }
      return;
    }
    if (viewMode !== 'sky' || immersive) return;
    const hit = hitTest3D(e.clientX, e.clientY);
    const nextHover = hit?.id ?? null;
    if (nextHover !== hoveredId) {
      hoveredId = nextHover;
      staticEdgesDirty = true;
      if (hoveredId) triggerFocusPulses(hoveredId);
    }
    glCanvas.classList.toggle('pointer', Boolean(hit));
    const tt = document.getElementById('tooltip');
    if (hit) {
      const tag = hit.kind === 'core' ? '银心常驻恒星' : (hit.sourceDate || fmtDate(hit.occurredAt));
      tt.innerHTML = \`<div class="tt-sub">\${esc(tag)}</div><div>\${esc(hit.content.slice(0, 72))}\${hit.content.length > 72 ? '…' : ''}</div>\`;
      tt.style.left = Math.min(W - 300, e.clientX + 16) + 'px';
      tt.style.top = Math.min(H - 110, e.clientY + 16) + 'px';
      tt.classList.add('show');
    } else tt.classList.remove('show');
  });
  window.addEventListener('pointerup', e => {
    if (!dragMode) return;
    const wasOrbit = dragMode === 'orbit';
    dragMode = null;
    glCanvas.classList.remove('dragging');
    if (!moved && wasOrbit && e.target === glCanvas && !immersive) {
      const hit = hitTest3D(e.clientX, e.clientY);
      if (hit) selectNode(hit);
      else closeDrawer();
    }
  });
  glCanvas.addEventListener('wheel', e => {
    e.preventDefault();
    lastInteractAt = performance.now();
    const factor = e.deltaY < 0 ? 0.88 : 1.14;
    cam.tDist = Math.max(115, Math.min(maxCamDist, cam.tDist * factor));
  }, { passive: false });

  // ---- HUD Controls ----
  document.getElementById('btnCloseDrawer').addEventListener('click', closeDrawer);
  document.getElementById('btnCloseDiary').addEventListener('click', () => document.getElementById('diaryModal').classList.remove('open'));
  document.getElementById('diaryModal').addEventListener('click', e => { if (e.target.id === 'diaryModal') e.target.classList.remove('open'); });
  document.getElementById('btnReset').addEventListener('click', () => {
    activeTag = null; searchTerm = ''; document.getElementById('searchInput').value = '';
    closeDrawer(); staticEdgesDirty = true; renderTagRail(); renderTable(); resetCamera();
  });
  document.getElementById('btnSuperseded').addEventListener('click', e => {
    showSuperseded = !showSuperseded;
    e.currentTarget.classList.toggle('on', showSuperseded);
    staticEdgesDirty = true;
    renderTable();
  });
  document.getElementById('btnImmersive').addEventListener('click', enterImmersive);
  document.getElementById('btnExitImmersive').addEventListener('click', exitImmersive);
  document.getElementById('btnBgmMute').addEventListener('click', () => { bgmPlayer.toggleMute(); pokeImmersiveBar(); });

  document.getElementById('searchInput').addEventListener('input', e => {
    searchTerm = e.target.value.trim();
    staticEdgesDirty = true;
    renderTable();
  });
  document.getElementById('btnViewSky').addEventListener('click', () => {
    viewMode = 'sky';
    document.getElementById('btnViewSky').classList.add('active');
    document.getElementById('btnViewTable').classList.remove('active');
    document.getElementById('tableOverlay').classList.remove('open');
  });
  document.getElementById('btnViewTable').addEventListener('click', () => {
    viewMode = 'table';
    document.getElementById('btnViewTable').classList.add('active');
    document.getElementById('btnViewSky').classList.remove('active');
    document.getElementById('tableOverlay').classList.add('open');
    renderTable();
  });

  function updateTimelineFromSlider() {
    const v = Number(document.getElementById('tlSlider').value);
    if (v >= 998) { timelineCutoff = maxTime + 86400000; document.getElementById('tlDate').textContent = '全部时间'; }
    else { timelineCutoff = minTime + ((maxTime - minTime) * v) / 1000; document.getElementById('tlDate').textContent = fmtDate(timelineCutoff); }
    staticEdgesDirty = true;
  }
  document.getElementById('tlSlider').addEventListener('input', () => {
    playing = false; document.getElementById('btnPlay').textContent = '▶';
    updateTimelineFromSlider(); renderTable();
  });
  document.getElementById('btnPlay').addEventListener('click', () => {
    playing = !playing;
    if (playing && Number(document.getElementById('tlSlider').value) >= 995) {
      document.getElementById('tlSlider').value = '0'; updateTimelineFromSlider();
    }
    document.getElementById('btnPlay').textContent = playing ? '❚❚' : '▶';
  });

  function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])); }
  const CST_OFFSET_MS = 8 * 60 * 60 * 1000;
  function fmtDate(ms) { return ms ? new Date(ms + CST_OFFSET_MS).toISOString().slice(0, 10) : '-'; }
  function fmtDateTime(ms) { return ms ? new Date(ms + CST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') : '-'; }

  async function loadGraph(keepCamera = false) {
    try {
      const res = await fetch(\`\${API_BASE}/graph\`);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      layoutGalaxy3D(data);
      if (!keepCamera) resetCamera();
      if (selectedId && nodeById.has(selectedId)) openDrawer(nodeById.get(selectedId));
    } catch (e) {
      document.getElementById('brandStats').textContent = '星海加载失败：' + e.message;
    }
  }

  loadGraph(false);
  requestAnimationFrame(render);
})();
</script>
</body>
</html>`
}
