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
  .glass-input { width: 200px; padding: 0 14px; outline: none; }
  .glass-input::placeholder { color: var(--text-faint); }
  .glass-input:focus { border-color: var(--border-hi); width: 240px; }
  .glass-btn {
    padding: 0 13px; cursor: pointer; letter-spacing: 0.04em;
    color: var(--text-dim); display: inline-flex; align-items: center; gap: 6px;
  }
  .glass-btn:hover { border-color: var(--border-hi); color: var(--text); }
  .glass-btn.on {
    background: rgba(245, 223, 180, 0.14); border-color: rgba(245, 223, 180, 0.4);
    color: var(--gold);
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

  @media (max-width: 768px) {
    .tag-rail, .hint-line { display: none; }
    .glass-input { width: 130px; }
    .drawer { left: 16px; right: 16px; width: auto; top: 68px; bottom: 78px; }
  }
</style>
</head>
<body>
<canvas id="glSky"></canvas>
<canvas id="hudCanvas"></canvas>

<div class="hud-top-left">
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

<div class="hud-top-right">
  <input class="glass-input" id="searchInput" type="search" placeholder="搜索记忆或标签…" />
  <button class="glass-btn" id="btnSuperseded" title="显示已被取代的暗淡残影星">残影星</button>
  <button class="glass-btn" id="btnReset">归位</button>
</div>

<div class="tag-rail" id="tagRail"></div>

<div class="timeline-bar">
  <button class="play-btn" id="btnPlay" title="回放银河演化">▶</button>
  <input class="tl-slider" id="tlSlider" type="range" min="0" max="1000" value="1000" />
  <div class="tl-date" id="tlDate">全部时间</div>
</div>

<aside class="drawer" id="drawer">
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

  // 1) Volumetric Nebula Gas Cloud Shader (procedural FBM wisps + AdditiveBlending!)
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

  // 2) Optical Bloom Star Shader (for both 4,800 Milky Way star-dust AND interactive memory stars!)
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
      float tw = 0.84 + 0.16 * sin(uTime * 1.9 + aPhase);
      gl_PointSize = clamp(aSize * uScale / dist, 1.6, 130.0);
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
      // Exponential optical bloom + blazing pinpoint core
      float core = exp(-r * r * 38.0);
      float innerHalo = exp(-r * 5.2) * 0.72;
      float outerBloom = pow(max(0.0, 1.0 - r), 2.8) * 0.36;
      // Optional 4-point diffraction star spikes for core/bright/selected stars
      float spike = 0.0;
      if (vFlare > 0.01) {
        float sx = exp(-abs(uv.y) * 26.0) * exp(-abs(uv.x) * 3.4);
        float sy = exp(-abs(uv.x) * 26.0) * exp(-abs(uv.y) * 3.4);
        spike = (sx + sy) * 0.65 * vFlare;
      }
      float intensity = (core * 1.35 + innerHalo + outerBloom + spike) * vTwinkle;
      vec3 col = mix(vCol.rgb, vec3(1.0, 0.99, 0.96), clamp(core * 0.85, 0.0, 1.0));
      gl_FragColor = vec4(col * intensity, clamp(intensity * vCol.a, 0.0, 1.0));
    }
  \`);

  // 3) 3D Lines Shader (geodesic core wireframe, orbital rings, constellation silk threads)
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

  // ---- Static Galaxy Dust (4,800 stars) & Base Milky Way Nebula Clouds ----
  const DUST_COUNT = 4800;
  const ARMS = 3;
  const dustBuf = gl.createBuffer();
  const dustData = new Float32Array(DUST_COUNT * 10); // pos3 + col4 + size + flare + phase
  {
    const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 0.9;
    for (let i = 0; i < DUST_COUNT; i++) {
      const o = i * 10;
      const u = Math.random();
      let x, y, z, r, g, b, a, sz;
      if (u < 0.14) {
        // Deep outer cosmic background sphere
        const th = Math.random() * Math.PI * 2;
        const ph = Math.acos(2 * Math.random() - 1);
        const rad = 750 + Math.random() * 850;
        x = rad * Math.sin(ph) * Math.cos(th);
        y = rad * Math.cos(ph);
        z = rad * Math.sin(ph) * Math.sin(th);
        r = 0.76; g = 0.84; b = 1.0; a = 0.25 + Math.random() * 0.35; sz = 5 + Math.random() * 6;
      } else {
        // 3D Logarithmic Spiral Galaxy Arm + Galactic Bulge
        const arm = i % ARMS;
        const t = Math.pow(Math.random(), 0.72); // denser near galactic core
        const rad = 42 + t * 480;
        const spin = Math.log(rad / 38 + 1) * 2.15;
        const spread = (0.18 + t * 0.52) * gauss();
        const angle = (arm / ARMS) * Math.PI * 2 + spin + spread;
        const radialJitter = gauss() * (14 + t * 42);
        const rr = Math.max(24, rad + radialJitter);
        x = Math.cos(angle) * rr;
        z = Math.sin(angle) * rr;
        y = gauss() * (22 * Math.exp(-rr / 260) + 10);

        // Spectral Milky Way color: warm champagne-gold in bulge -> sapphire/lavender/white on arms
        const coreMix = Math.exp(-rr / 145);
        const tint = Math.random();
        if (coreMix > 0.45) {
          r = 1.0; g = 0.88 + tint * 0.1; b = 0.72 + tint * 0.16;
        } else if (tint < 0.55) {
          r = 0.72 + tint * 0.35; g = 0.84 + tint * 0.15; b = 1.0;
        } else if (tint < 0.82) {
          r = 0.82; g = 0.76; b = 1.0;
        } else {
          r = 0.98; g = 0.82; b = 0.88;
        }
        a = (0.28 + 0.52 * (1 - t * 0.6)) * (0.65 + Math.random() * 0.5);
        sz = (4.5 + Math.random() * 8.5) * (1.2 - t * 0.45);
      }
      dustData[o] = x; dustData[o+1] = y; dustData[o+2] = z;
      dustData[o+3] = r; dustData[o+4] = g; dustData[o+5] = b; dustData[o+6] = a;
      dustData[o+7] = sz; dustData[o+8] = Math.random() > 0.97 ? 0.55 : 0.0; dustData[o+9] = Math.random() * 6.28;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, dustBuf);
    gl.bufferData(gl.ARRAY_BUFFER, dustData, gl.STATIC_DRAW);
  }

  // Dynamic GPU buffers
  const nebulaBuf = gl.createBuffer();
  const memStarBuf = gl.createBuffer();
  const lineBuf = gl.createBuffer();
  let nebulaCount = 0;

  // ---- Application State ----
  let graph = null;
  let allNodes = [];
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

  // 3D Orbit Camera (default tilted 30° overhead spiral-galaxy view!)
  const cam = {
    yaw: 0.42, pitch: 0.52, dist: 560, target: [0, 0, 0],
    tYaw: 0.42, tPitch: 0.52, tDist: 560, tTarget: [0, 0, 0],
  };
  let lastInteractAt = 0;
  let currentMVP = null;

  function seededHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return (h >>> 0) / 4294967295;
  }

  function starRgb(node) {
    if (node.kind === 'core') return [1.0, 0.94, 0.80]; // blazing warm ivory-gold
    if (node.status === 'superseded') return [0.54, 0.60, 0.72]; // dim ghost slate
    if (node.subject === 'shared' || node.emotionIntensity >= 0.72) return [1.0, 0.80, 0.86]; // rose champagne
    if (node.emotionIntensity >= 0.48) return [0.98, 0.86, 0.64]; // warm amber gold
    if (node.subject === 'zhiyu') return [0.72, 0.86, 1.0]; // cool ice blue
    return [0.85, 0.84, 1.0]; // soft lavender starlight
  }

  function layoutGalaxy3D(data) {
    graph = data;
    allNodes = [];
    nodeById = new Map();
    adj = new Map();
    edges = data.edges || [];

    // 1. Core memories anchored on the central 3D geodesic sphere
    const step = Math.max(1, Math.floor(geo.verts.length / Math.max(1, data.coreNodes.length)));
    data.coreNodes.forEach((c, idx) => {
      const vIdx = (idx * step) % geo.verts.length;
      const v = geo.verts[vIdx];
      const node = {
        ...c, vIdx,
        x: v[0] * CORE_RADIUS, y: v[1] * CORE_RADIUS, z: v[2] * CORE_RADIUS,
        vx: 0, vy: 0, vz: 0,
        rgb: starRgb(c), phase: idx * 0.7,
      };
      allNodes.push(node); nodeById.set(node.id, node); adj.set(node.id, new Set());
    });

    // 2. Episodic memories placed along 3D spiral arms grouped by primary tag!
    const topTagList = data.topTags || [];
    const tagSeed = new Map();
    topTagList.forEach((t, i) => {
      const arm = i % ARMS;
      const r = 145 + (i / Math.max(1, topTagList.length)) * 225;
      const ang = (arm / ARMS) * Math.PI * 2 + Math.log(r / 38 + 1) * 2.15;
      tagSeed.set(t.tag, { x: Math.cos(ang) * r, y: (seededHash(t.tag) - 0.5) * 44, z: Math.sin(ang) * r, r, ang });
    });

    const epNodes = [];
    data.episodicNodes.forEach((e, idx) => {
      const h1 = seededHash(e.id + ':1'), h2 = seededHash(e.id + ':2'), h3 = seededHash(e.id + ':3');
      const primary = (e.tags || []).find(t => tagSeed.has(t));
      let x, y, z;
      if (primary) {
        const s = tagSeed.get(primary);
        const jitterR = 26 + h2 * 56;
        const a = h1 * Math.PI * 2;
        x = s.x + Math.cos(a) * jitterR;
        z = s.z + Math.sin(a) * jitterR;
        y = s.y + (h3 - 0.5) * 42;
      } else {
        const arm = idx % ARMS;
        const r = 135 + (1 - (e.freshness ?? 0.5)) * 120 + h2 * 185;
        const ang = (arm / ARMS) * Math.PI * 2 + Math.log(r / 38 + 1) * 2.15 + (h1 - 0.5) * 0.75;
        x = Math.cos(ang) * r;
        z = Math.sin(ang) * r;
        y = (h3 - 0.5) * 52;
      }
      const node = {
        ...e, x, y, z, vx: 0, vy: 0, vz: 0,
        rgb: starRgb(e), phase: h1 * 6.28,
      };
      allNodes.push(node); epNodes.push(node); nodeById.set(node.id, node); adj.set(node.id, new Set());
    });

    for (const edge of edges) {
      adj.get(edge.source)?.add(edge.target);
      adj.get(edge.target)?.add(edge.source);
    }

    // 3. 3D Spiral Force Relaxation (100 iterations)
    for (let iter = 0; iter < 100; iter++) {
      const alpha = 0.22 * (1 - iter / 115);
      for (let i = 0; i < epNodes.length; i++) {
        const a = epNodes[i];
        for (let j = i + 1; j < epNodes.length; j++) {
          const b = epNodes[j];
          const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
          const d2 = dx * dx + dy * dy + dz * dz + 36;
          if (d2 > 28000) continue;
          const f = (780 / d2) * alpha, inv = 1 / Math.sqrt(d2);
          a.vx -= dx * inv * f; a.vy -= dy * inv * f; a.vz -= dz * inv * f;
          b.vx += dx * inv * f; b.vy += dy * inv * f; b.vz += dz * inv * f;
        }
      }
      for (const edge of edges) {
        if (edge.type === 'core') continue;
        const a = nodeById.get(edge.source), b = nodeById.get(edge.target);
        if (!a || !b || a.kind === 'core' || b.kind === 'core') continue;
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const dist = Math.hypot(dx, dy, dz) || 1;
        const pull = (dist - 48) * 0.013 * Math.min(2, edge.weight) * alpha;
        a.vx += (dx / dist) * pull; a.vy += (dy / dist) * pull; a.vz += (dz / dist) * pull;
        b.vx -= (dx / dist) * pull; b.vy -= (dy / dist) * pull; b.vz -= (dz / dist) * pull;
      }
      for (const n of epNodes) {
        const r = Math.hypot(n.x, n.z) || 1;
        if (r < CORE_RADIUS + 58) {
          const push = (CORE_RADIUS + 58 - r) * 0.14;
          n.vx += (n.x / r) * push; n.vz += (n.z / r) * push;
        } else if (r > 430) {
          const pull = (r - 430) * 0.06;
          n.vx -= (n.x / r) * pull; n.vz -= (n.z / r) * pull;
        }
        // Keep gentle spiral disk thickness (y-axis flattening)
        n.vy -= n.y * 0.018;
        n.x += n.vx; n.y += n.vy; n.z += n.vz;
        n.vx *= 0.8; n.vy *= 0.8; n.vz *= 0.8;
      }
    }

    // 4. Build Volumetric Nebula Gas Billboards (galactic indigo-violet mist + warm cluster haze!)
    const clouds = [];
    const pushCloud = (x, y, z, r, g, b, a, size, seed) => clouds.push(x, y, z, r, g, b, a, size, seed);

    // Galactic core warm amber-ivory & rose nebula heart
    pushCloud(0, 0, 0, 0.86, 0.62, 0.36, 0.24, 340, 0.13);
    pushCloud(12, -8, -10, 0.56, 0.34, 0.72, 0.20, 420, 0.47);
    pushCloud(-18, 6, 14, 0.24, 0.42, 0.82, 0.18, 480, 0.81);

    // Spiral arm deep cosmic indigo / violet / cyan gas clouds
    for (let arm = 0; arm < ARMS; arm++) {
      for (let k = 0; k < 16; k++) {
        const t = k / 15;
        const rad = 85 + t * 365;
        const ang = (arm / ARMS) * Math.PI * 2 + Math.log(rad / 38 + 1) * 2.15 + (Math.random() - 0.5) * 0.32;
        const x = Math.cos(ang) * rad + (Math.random() - 0.5) * 35;
        const z = Math.sin(ang) * rad + (Math.random() - 0.5) * 35;
        const y = (Math.random() - 0.5) * 36;
        const palette = k % 3;
        if (palette === 0) pushCloud(x, y, z, 0.18, 0.32, 0.78, 0.16 * (1 - t * 0.35), 250 + t * 140, Math.random() * 10);
        else if (palette === 1) pushCloud(x, y, z, 0.44, 0.22, 0.68, 0.15 * (1 - t * 0.35), 260 + t * 130, Math.random() * 10);
        else pushCloud(x, y, z, 0.14, 0.48, 0.66, 0.13 * (1 - t * 0.35), 230 + t * 120, Math.random() * 10);
      }
    }

    // Warm champagne-gold & rose-pink nebula pockets wrapped around actual high-frequency tag clusters!
    (data.topTags || []).slice(0, 10).forEach((t, idx) => {
      const members = epNodes.filter(n => (n.tags || []).includes(t.tag));
      if (members.length < 2) return;
      const cx = members.reduce((s, n) => s + n.x, 0) / members.length;
      const cy = members.reduce((s, n) => s + n.y, 0) / members.length;
      const cz = members.reduce((s, n) => s + n.z, 0) / members.length;
      if (idx % 2 === 0) pushCloud(cx, cy, cz, 0.92, 0.64, 0.36, 0.17, 210, idx + 1.3);
      else pushCloud(cx, cy, cz, 0.84, 0.40, 0.62, 0.16, 200, idx + 4.7);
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
    rail.innerHTML = '<div class="rail-label">星团星云</div>' + tags.slice(0, 14).map(t =>
      \`<button class="tag-pill \${activeTag === t.tag ? 'active' : ''}" data-tag="\${esc(t.tag)}">
        <span>#\${esc(t.tag)}</span><span class="cnt">\${t.count}</span>
      </button>\`
    ).join('');
    rail.querySelectorAll('.tag-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.tag;
        activeTag = activeTag === tag ? null : tag;
        selectedId = null; closeDrawer(); renderTagRail();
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
    cam.tTarget = [cx, cy, cz];
    cam.tDist = 290;
    cam.tPitch = 0.44;
    lastInteractAt = performance.now();
  }

  function resetCamera() {
    cam.tYaw = 0.42; cam.tPitch = 0.52; cam.tDist = 560; cam.tTarget = [0, 0, 0];
  }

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
    cam.tTarget = [node.x, node.y, node.z];
    cam.tDist = Math.min(cam.tDist, 280);
    lastInteractAt = performance.now();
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
      el.addEventListener('click', () => { activeTag = el.dataset.tag; renderTagRail(); focusTag3D(activeTag); });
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
  function closeDrawer() { selectedId = null; document.getElementById('drawer').classList.remove('open'); }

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

  // ---- 60fps WebGL 3D Spiral Nebula Render Loop ----
  function render(now) {
    requestAnimationFrame(render);
    if (viewMode !== 'sky') return;
    const tSec = now * 0.001;

    // Gentle idle galactic orbit when user isn't dragging
    if (!dragMode && now - lastInteractAt > 3500 && !selectedId) {
      cam.tYaw += 0.00075;
    }
    cam.yaw += (cam.tYaw - cam.yaw) * 0.08;
    cam.pitch += (cam.tPitch - cam.pitch) * 0.08;
    cam.dist += (cam.tDist - cam.dist) * 0.09;
    cam.target[0] += (cam.tTarget[0] - cam.target[0]) * 0.09;
    cam.target[1] += (cam.tTarget[1] - cam.target[1]) * 0.09;
    cam.target[2] += (cam.tTarget[2] - cam.target[2]) * 0.09;

    // Slowly rotate the central 3D geodesic core sphere
    coreAngle += 0.0028;
    const ca = Math.cos(coreAngle), sa = Math.sin(coreAngle);
    for (const n of allNodes) {
      if (n.kind === 'core') {
        const v = geo.verts[n.vIdx];
        n.x = (v[0] * ca + v[2] * sa) * CORE_RADIUS;
        n.y = v[1] * CORE_RADIUS;
        n.z = (-v[0] * sa + v[2] * ca) * CORE_RADIUS;
      }
    }

    if (playing) {
      const slider = document.getElementById('tlSlider');
      let v = Number(slider.value) + 3.2;
      if (v >= 1000) { v = 1000; playing = false; document.getElementById('btnPlay').textContent = '▶'; }
      slider.value = String(v);
      updateTimelineFromSlider();
    }

    // Build View-Projection Matrix
    const eye = [
      cam.target[0] + cam.dist * Math.cos(cam.pitch) * Math.sin(cam.yaw),
      cam.target[1] + cam.dist * Math.sin(cam.pitch),
      cam.target[2] + cam.dist * Math.cos(cam.pitch) * Math.cos(cam.yaw),
    ];
    const proj = mat4Persp(Math.PI / 3.4, W / Math.max(1, H), 5, 4000);
    const view = mat4LookAt(eye, cam.target, [0, 1, 0]);
    const mvp = mat4Mul(proj, view);
    currentMVP = mvp;
    const scaleFactor = H * DPR * 0.92;

    // Clear to deep cosmic midnight void
    gl.clearColor(0.012, 0.016, 0.036, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE); // AdditiveBlending for volumetric nebula & optical bloom!

    // PASS 1: Volumetric Nebula Gas Clouds (indigo/violet/cyan spiral mist + warm core/cluster haze)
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

    // PASS 3: 3D Geodesic Core Wireframe + Tilted Orbital Rings + Constellation Silk Threads
    const filtering = hasActiveFilter();
    const lines = [];
    const pushLine = (x1, y1, z1, x2, y2, z2, r, g, b, a) => {
      lines.push(x1, y1, z1, r, g, b, a, x2, y2, z2, r, g, b, a);
    };
    // Geodesic wireframe
    for (const [u, v] of geo.edges) {
      const a = geo.verts[u], b = geo.verts[v];
      const ax = (a[0] * ca + a[2] * sa) * CORE_RADIUS, ay = a[1] * CORE_RADIUS, az = (-a[0] * sa + a[2] * ca) * CORE_RADIUS;
      const bx = (b[0] * ca + b[2] * sa) * CORE_RADIUS, by = b[1] * CORE_RADIUS, bz = (-b[0] * sa + b[2] * ca) * CORE_RADIUS;
      pushLine(ax, ay, az, bx, by, bz, 0.96, 0.92, 0.84, filtering ? 0.14 : 0.28);
    }
    // Two tilted orbital rings around galactic core
    for (const [rad, tiltX, tiltZ, al] of [[CORE_RADIUS * 1.48, 0.42, -0.32, 0.18], [CORE_RADIUS * 1.32, -0.55, 0.48, 0.12]]) {
      const segs = 64;
      for (let i = 0; i < segs; i++) {
        const a1 = (i / segs) * Math.PI * 2, a2 = ((i + 1) / segs) * Math.PI * 2;
        const p1 = [Math.cos(a1) * rad, Math.sin(a1) * rad * Math.sin(tiltX), Math.sin(a1) * rad * Math.cos(tiltX)];
        const p2 = [Math.cos(a2) * rad, Math.sin(a2) * rad * Math.sin(tiltX), Math.sin(a2) * rad * Math.cos(tiltX)];
        const c1 = Math.cos(tiltZ), s1 = Math.sin(tiltZ);
        pushLine(p1[0]*c1 - p1[1]*s1, p1[0]*s1 + p1[1]*c1, p1[2], p2[0]*c1 - p2[1]*s1, p2[0]*s1 + p2[1]*c1, p2[2], 0.84, 0.90, 1.0, al);
      }
    }
    // Constellation silk edges
    for (const e of edges) {
      const a = nodeById.get(e.source), b = nodeById.get(e.target);
      if (!a || !b || !isVisible(a) || !isVisible(b)) continue;
      const hi = filtering && isHighlighted(a) && isHighlighted(b);
      let al = e.type === 'core' ? 0.11 : 0.14;
      if (filtering) al = hi ? 0.62 : 0.02;
      const [r, g, bl] = hi ? [0.98, 0.88, 0.68] : [0.70, 0.82, 1.0];
      pushLine(a.x, a.y, a.z, b.x, b.y, b.z, r, g, bl, al);
    }
    if (lines.length) {
      gl.useProgram(lineProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, 'uMVP'), false, mvp);
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lines), gl.DYNAMIC_DRAW);
      bindStride(lineProg, lineBuf, [['aPos', 3], ['aCol', 4]]);
      gl.drawArrays(gl.LINES, 0, lines.length / 7);
    }

    // PASS 4: Interactive Memory Stars with Optical Bloom & 4-Point Diffraction Spikes
    const memVerts = [];
    for (const n of allNodes) {
      if (!isVisible(n)) continue;
      const hi = isHighlighted(n);
      const isSel = n.id === selectedId || n.id === hoveredId;
      let al = n.kind === 'core' ? 1.0 : (0.55 + (n.freshness ?? 0.5) * 0.45);
      if (n.status === 'superseded') al *= 0.45;
      if (filtering && !hi) al *= 0.16;
      const baseSize = n.kind === 'core' ? 28 : (14 + (n.freshness ?? 0.5) * 11 + (n.importance ?? 0.5) * 8);
      const sz = baseSize * (isSel ? 1.55 : 1.0);
      const flare = (n.kind === 'core' || isSel || (hi && filtering)) ? (isSel ? 1.3 : 0.85) : 0.18;
      memVerts.push(n.x, n.y, n.z, n.rgb[0], n.rgb[1], n.rgb[2], al, sz, flare, n.phase);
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

    // PASS 5: Crisp 2D Retina Overlay (whisper-quiet constellation labels + selection reticle)
    hctx.clearRect(0, 0, hudCanvas.width, hudCanvas.height);
    hctx.save();
    hctx.scale(DPR, DPR);
    if (graph && cam.dist < 820) {
      hctx.font = '11px -apple-system, "PingFang SC", sans-serif';
      hctx.textAlign = 'center';
      for (const t of (graph.topTags || []).slice(0, 8)) {
        const members = allNodes.filter(n => n.kind === 'episodic' && isVisible(n) && (n.tags || []).includes(t.tag));
        if (members.length < 2) continue;
        const cx = members.reduce((s, n) => s + n.x, 0) / members.length;
        const cy = members.reduce((s, n) => s + n.y, 0) / members.length;
        const cz = members.reduce((s, n) => s + n.z, 0) / members.length;
        const sc = projectPoint(mvp, cx, cy + 16, cz);
        if (!sc || sc.x < 40 || sc.x > W - 40 || sc.y < 40 || sc.y > H - 40) continue;
        const isAct = activeTag === t.tag;
        hctx.fillStyle = isAct ? 'rgba(248,228,186,0.92)' : filtering ? 'rgba(200,218,255,0.14)' : 'rgba(216,228,252,0.38)';
        hctx.fillText('#' + t.tag, sc.x, sc.y);
      }
    }
    const focusId = selectedId || hoveredId;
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
  glCanvas.addEventListener('pointerdown', e => {
    dragMode = (e.button === 2 || e.shiftKey) ? 'pan' : 'orbit';
    moved = false;
    dragStart = { x: e.clientX, y: e.clientY };
    camStart = { yaw: cam.tYaw, pitch: cam.tPitch, target: [...cam.tTarget] };
    lastInteractAt = performance.now();
    glCanvas.classList.add('dragging');
  });
  window.addEventListener('pointermove', e => {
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
    if (viewMode !== 'sky') return;
    const hit = hitTest3D(e.clientX, e.clientY);
    hoveredId = hit?.id ?? null;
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
    if (!moved && wasOrbit && e.target === glCanvas) {
      const hit = hitTest3D(e.clientX, e.clientY);
      if (hit) selectNode(hit);
      else closeDrawer();
    }
  });
  glCanvas.addEventListener('wheel', e => {
    e.preventDefault();
    lastInteractAt = performance.now();
    const factor = e.deltaY < 0 ? 0.88 : 1.14;
    cam.tDist = Math.max(120, Math.min(1350, cam.tDist * factor));
  }, { passive: false });

  // ---- HUD Controls ----
  document.getElementById('btnCloseDrawer').addEventListener('click', closeDrawer);
  document.getElementById('btnCloseDiary').addEventListener('click', () => document.getElementById('diaryModal').classList.remove('open'));
  document.getElementById('diaryModal').addEventListener('click', e => { if (e.target.id === 'diaryModal') e.target.classList.remove('open'); });
  document.getElementById('btnReset').addEventListener('click', () => {
    activeTag = null; searchTerm = ''; document.getElementById('searchInput').value = '';
    closeDrawer(); renderTagRail(); renderTable(); resetCamera();
  });
  document.getElementById('btnSuperseded').addEventListener('click', e => {
    showSuperseded = !showSuperseded;
    e.currentTarget.classList.toggle('on', showSuperseded);
    renderTable();
  });
  document.getElementById('searchInput').addEventListener('input', e => { searchTerm = e.target.value.trim(); renderTable(); });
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
