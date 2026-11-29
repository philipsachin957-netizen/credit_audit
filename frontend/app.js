/* ══════════════════════════════════════════════
   CreditAudit — Glass-Box Prism Terminal & Fast2SMS Client
   ══════════════════════════════════════════════ */

const API_BASE = window.location.origin;

// ── State ──────────────────────────────────────────────────────────────────
let currentDataset = "homecredit";
let auditCache = { homecredit: null, creditcard: null, creditrisk: null };
let shapCharts = { full: null, min: null };
let perfChart = null;
let latestPrediction = null;

// ── Base approval probs per dataset (for tug-of-war center axis) ───────────
const BASE_APPROVAL_PROBS = { homecredit: 91.9, creditcard: 88.2, creditrisk: 78.2 };

// ══════════════════════════════════════════════
// GLASS-BOX PRISM — THEME SYSTEM
// ══════════════════════════════════════════════
function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function initTheme() {
  const saved = localStorage.getItem("gbp-theme") || "dark";
  document.documentElement.dataset.theme = saved;
}

// ══════════════════════════════════════════════
// GLASS-BOX PRISM — 3.0s 3D CUBE INTRO SPLASH
// ══════════════════════════════════════════════
function initGlassBoxIntro() {
  const intro = document.getElementById("glassbox-intro");
  if (!intro) return;

  const statusEl = document.getElementById("intro-status-text");
  const timers = [];
  let dismissed = false;

  function onKeyDown(e) {
    if (e.key === "Escape") dismissNow();
  }

  function cleanup() {
    timers.forEach(t => clearTimeout(t));
    document.removeEventListener("keydown", onKeyDown);
  }

  function dismissNow() {
    if (dismissed) return;
    dismissed = true;
    cleanup();
    intro.style.display = "none";
    intro.remove();
  }

  intro.addEventListener("click", dismissNow);
  document.addEventListener("keydown", onKeyDown);

  if (prefersReducedMotion()) {
    intro.classList.add("is-verified");
    if (statusEl) statusEl.textContent = "GLASS-BOX VERIFIED";
    timers.push(setTimeout(dismissNow, 300));
    return;
  }

  // 1.8s: Lock & Verify
  timers.push(setTimeout(() => {
    if (dismissed) return;
    intro.classList.add("is-verified");
    if (statusEl) statusEl.textContent = "GLASS-BOX VERIFIED";
  }, 1800));

  // 2.5s: Crossfade & gentle scale reveal
  timers.push(setTimeout(() => {
    if (dismissed) return;
    intro.classList.add("is-exiting");
  }, 2500));

  // 3.0s: Remove overlay cleanly
  timers.push(setTimeout(dismissNow, 3000));
}

function applyThemeSwap(next) {
  document.documentElement.dataset.theme = next;
  localStorage.setItem("gbp-theme", next);
  if (auditCache[currentDataset]) {
    renderPerfChart(auditCache[currentDataset]);
  }
  const minTab = document.getElementById("tab-minimisation");
  if (minTab && minTab.classList.contains("active")) {
    playGdprMembrane();
  }
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  if (prefersReducedMotion()) {
    applyThemeSwap(next);
    return;
  }
  const overlay = document.getElementById("glitch-overlay");
  if (!overlay) {
    applyThemeSwap(next);
    return;
  }
  overlay.classList.remove("active");
  void overlay.offsetWidth;
  overlay.classList.add("active");
  setTimeout(() => applyThemeSwap(next), 180);
  setTimeout(() => overlay.classList.remove("active"), 400);
}

// ══════════════════════════════════════════════
// GLASS-BOX PRISM — SCROLL PROGRESS
// ══════════════════════════════════════════════
function updateScrollProgressNow() {
  const docEl = document.documentElement;
  const scrolled = docEl.scrollTop || document.body.scrollTop;
  const total = docEl.scrollHeight - docEl.clientHeight;
  const pct = total > 0 ? Math.max(0, Math.min(1, scrolled / total)) : 0;
  const bar = document.getElementById("scroll-progress");
  if (bar) bar.style.setProperty("--scroll-pct", pct.toFixed(4));
}

function initScrollProgress() {
  let ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      updateScrollProgressNow();
      ticking = false;
    });
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll, { passive: true });
  updateScrollProgressNow();
}

// ══════════════════════════════════════════════
// GLASS-BOX PRISM — SENTINEL EYES
// ══════════════════════════════════════════════
let _blinkTimer = null;
let _irisTarget = { x: 0, y: 0 };
let _irisPos    = { x: 0, y: 0 };

function lerp(a, b, t) { return a + (b - a) * t; }

function initSentinelEyes() {
  const eyes = document.getElementById("sentinel-eyes");
  if (!eyes) return;

  // Focus-tighten when hovering or focusing financial inputs or Run Prediction
  const formPanel = document.querySelector(".sim-form-panel");
  if (formPanel) {
    formPanel.addEventListener("focusin", (e) => {
      if (e.target.matches("input, select, .btn-predict")) eyes.classList.add("sentinel-focused");
    });
    formPanel.addEventListener("focusout", () => {
      eyes.classList.remove("sentinel-focused");
    });
    formPanel.addEventListener("mouseover", (e) => {
      if (e.target.matches("input, select, .btn-predict")) eyes.classList.add("sentinel-focused");
    });
    formPanel.addEventListener("mouseout", (e) => {
      if (e.target.matches("input, select, .btn-predict")) eyes.classList.remove("sentinel-focused");
    });
  }

  if (prefersReducedMotion()) return;

  window.addEventListener("mousemove", (e) => {
    const rect = eyes.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top  + rect.height / 2;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const maxRx = 5.5, maxRy = 3.5;
    _irisTarget.x = (dx / dist) * Math.min(dist * 0.08, maxRx);
    _irisTarget.y = (dy / dist) * Math.min(dist * 0.06, maxRy);
  }, { passive: true });

  function animateIris() {
    _irisPos.x = lerp(_irisPos.x, _irisTarget.x, 0.14);
    _irisPos.y = lerp(_irisPos.y, _irisTarget.y, 0.14);
    const tx = `translate(${_irisPos.x.toFixed(2)}px, ${_irisPos.y.toFixed(2)}px)`;
    const l = document.getElementById("iris-left");
    const r = document.getElementById("iris-right");
    if (l) l.style.transform = tx;
    if (r) r.style.transform = tx;
    requestAnimationFrame(animateIris);
  }
  requestAnimationFrame(animateIris);

  function scheduleBlink() {
    const delay = 4000 + Math.random() * 3000;
    _blinkTimer = setTimeout(() => {
      const l = document.getElementById("iris-left");
      const r = document.getElementById("iris-right");
      if (l) l.classList.add("blink");
      if (r) r.classList.add("blink");
      setTimeout(() => {
        if (l) l.classList.remove("blink");
        if (r) r.classList.remove("blink");
        scheduleBlink();
      }, 150);
    }, delay);
  }
  scheduleBlink();
}

function setSentinelVerdict(decision) {
  const eyes = document.getElementById("sentinel-eyes");
  if (!eyes) return;
  eyes.classList.remove("verdict-approved", "verdict-rejected", "verdict-review");
  if (decision === "Approved") eyes.classList.add("verdict-approved");
  else if (decision === "Manual Review") eyes.classList.add("verdict-review");
  else eyes.classList.add("verdict-rejected");
}

function resetSentinelVerdict() {
  const eyes = document.getElementById("sentinel-eyes");
  if (!eyes) return;
  eyes.classList.remove("verdict-approved", "verdict-rejected", "verdict-review");
}

// ══════════════════════════════════════════════
// GLASS-BOX PRISM — SEMICIRCULAR RADIAL GAUGE
// ══════════════════════════════════════════════
function renderRadialGauge(fillId, pct, decision) {
  const fill = document.getElementById(fillId);
  if (!fill) return;
  const circ = 226.2; // pi * 72 (180-deg semicircle)
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = circ * (1 - clamped / 100);
  fill.className.baseVal = "gauge-fill " +
    (decision === "Approved" ? "approved" : (decision === "Manual Review" ? "review" : "rejected"));

  if (prefersReducedMotion()) {
    fill.style.strokeDashoffset = offset.toFixed(2);
    return;
  }
  fill.style.strokeDashoffset = circ;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      fill.style.strokeDashoffset = offset.toFixed(2);
    });
  });
}

// Rolling odometer for prob display
function animateProbVal(elId, targetPct) {
  const el = document.getElementById(elId);
  if (!el) return;
  if (prefersReducedMotion()) {
    el.textContent = targetPct.toFixed(1) + "%";
    return;
  }
  const start = parseFloat(el.textContent) || 0;
  const end   = targetPct;
  const dur   = 480;
  const t0    = performance.now();
  function step(now) {
    const p = Math.min((now - t0) / dur, 1);
    const ease = 1 - Math.pow(1 - p, 3);
    const cur = start + (end - start) * ease;
    el.textContent = cur.toFixed(1) + "%";
    if (p < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

// ══════════════════════════════════════════════
// GLASS-BOX PRISM — SHAP FORCE-FIELD TUG-OF-WAR
// ══════════════════════════════════════════════
function localizeCurrencyText(text) {
  return String(text).replace(/\$([0-9,]+(\.[0-9]+)?)/g, (_, num) => {
    const n = parseFloat(num.replace(/,/g, ""));
    return "\u20b9" + new Intl.NumberFormat("en-IN").format(n);
  });
}

function escapeHtmlAttr(str) {
  return String(str || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderShapTugOfWar(containerId, drivers, baseApprovalPct, contributions) {
  const container = document.getElementById(containerId);
  if (!container) return;
  if (!drivers || !drivers.length) {
    container.innerHTML = "<p class='no-data'>No SHAP drivers available.</p>";
    return;
  }
  container.classList.remove("tug-animated");

  const contribMap = {};
  (contributions || []).forEach(c => { contribMap[c.feature] = c; });

  const top = drivers.slice(0, 5);
  const maxAbs = Math.max(...top.map(d => Math.abs(d.shap_value)), 0.001);

  let html = `<div class="tug-header">
    <div class="tug-header-left">&larr; Increases Risk</div>
    <div></div>
    <div class="tug-header-right">Supports Approval &rarr;</div>
  </div>`;

  top.forEach(d => {
    // Sign alignment (display only): negative default-risk SHAP = approval boost (+)
    const isApproval = d.direction === "decreases_default";
    const widthPct = Math.max(8, (Math.abs(d.shap_value) / maxAbs) * 100);
    const impactPct = (Math.abs(d.shap_value) * 100).toFixed(2);
    const sign = isApproval ? "+" : "-";
    const impactClass = isApproval ? "pos" : "neg";
    const barClass = isApproval ? "approval" : "risk";
    const shortName = truncate(d.feature, 18);
    const contrib = contribMap[d.feature];
    const valNote = contrib ? ` | Value: ${contrib.applicant_value}` : "";
    const tip = escapeHtmlAttr(`${d.feature}${valNote} | Approval impact: ${sign}${impactPct}%`);

    if (isApproval) {
      html += `<div class="tug-row" title="${tip}">
        <div class="tug-label tug-label-left"><span class="tug-impact ${impactClass}">${sign}${impactPct}%</span></div>
        <div class="tug-axis"></div>
        <div class="tug-side-right">
          <div class="tug-bar-track-right">
            <div class="tug-bar-right ${barClass}" style="width:${widthPct.toFixed(1)}%;"></div>
          </div>
          <span class="tug-label">${shortName}</span>
        </div>
      </div>`;
    } else {
      html += `<div class="tug-row" title="${tip}">
        <div class="tug-side-left">
          <span class="tug-label">${shortName}</span>
          <div class="tug-bar-track-left">
            <div class="tug-bar-left ${barClass}" style="width:${widthPct.toFixed(1)}%;"></div>
          </div>
        </div>
        <div class="tug-axis"></div>
        <div class="tug-label tug-label-right"><span class="tug-impact ${impactClass}">${sign}${impactPct}%</span></div>
      </div>`;
    }
  });

  if (baseApprovalPct !== undefined && !isNaN(baseApprovalPct)) {
    html += `<div class="tug-axis-label">Center Axis: ${baseApprovalPct.toFixed(1)}% base approval prior</div>`;
  }
  container.innerHTML = html;

  if (prefersReducedMotion()) {
    container.classList.add("tug-animated");
  } else {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => container.classList.add("tug-animated"));
    });
  }
}

// ══════════════════════════════════════════════
// GLASS-BOX PRISM — CREDENTIAL SCAN ANIMATION
// ══════════════════════════════════════════════
function animateCredentialScan(tableId) {
  const wrap = document.getElementById(tableId);
  if (!wrap) return;
  const rows = wrap.querySelectorAll("tbody tr");
  if (!rows.length) return;

  if (prefersReducedMotion()) {
    rows.forEach(r => r.classList.add("revealed"));
    return;
  }

  let laser = wrap.querySelector(".laser-bar");
  if (!laser) {
    laser = document.createElement("div");
    laser.className = "laser-bar";
    wrap.appendChild(laser);
  }

  rows.forEach(r => {
    r.classList.add("credential-scan-row");
    r.classList.remove("revealed");
  });

  const tableEl = wrap.querySelector("table");
  if (!tableEl) return;
  const tableH = Math.max(tableEl.offsetHeight, 120);
  const rowH = tableH / rows.length;

  laser.style.opacity = "1";
  laser.style.transform = "translateY(0px)";

  const dur = 600;
  const t0 = performance.now();

  function step(now) {
    const p = Math.min((now - t0) / dur, 1);
    const y = p * tableH;
    laser.style.transform = `translateY(${y.toFixed(1)}px)`;

    rows.forEach((row, i) => {
      if (y >= i * rowH + rowH * 0.35) {
        row.classList.add("revealed");
      }
    });

    if (p < 1) {
      requestAnimationFrame(step);
    } else {
      rows.forEach(r => r.classList.add("revealed"));
      laser.style.opacity = "0";
    }
  }
  requestAnimationFrame(step);
}

// ══════════════════════════════════════════════
// GLASS-BOX PRISM — GDPR REDACTION MEMBRANE
// ══════════════════════════════════════════════
let _membraneAnimId = null;
let _membraneDropped = [];
let _membraneRetained = [];

function initGdprMembrane(droppedAttrs, retainedAttrs) {
  _membraneDropped  = Object.keys(droppedAttrs || {});
  _membraneRetained = Object.keys(retainedAttrs || {}).slice(0, 4);
  const minTab = document.getElementById("tab-minimisation");
  if (minTab && minTab.classList.contains("active")) {
    playGdprMembrane();
  }
}

function replayGdprMembrane() {
  playGdprMembrane();
}

function playGdprMembrane() {
  const canvas = document.getElementById("gdpr-membrane-canvas");
  if (!canvas) return;
  if (_membraneAnimId) cancelAnimationFrame(_membraneAnimId);

  const cssW = canvas.offsetWidth || canvas.parentElement?.offsetWidth || 720;
  const cssH = canvas.clientHeight || 112;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width  = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const W = cssW, H = cssH;
  const membraneX = W * 0.50;
  const dur = 2900;
  const t0 = performance.now();

  const dropKeys = _membraneDropped.length ? _membraneDropped.slice(0, 4) : ["CODE_GENDER", "AGE_YEARS", "NAME_FAMILY_STATUS"];
  const keepKeys = _membraneRetained.length ? _membraneRetained.slice(0, 3) : ["AMT_INCOME_TOTAL", "NAME_INCOME_TYPE", "NAME_HOUSING_TYPE"];

  const chips = [
    ...dropKeys.map((k, i) => ({ label: k, type: "drop", lane: i, delay: i * 0.08 })),
    ...keepKeys.map((k, i) => ({ label: k, type: "retain", lane: i + 0.5, delay: i * 0.09 + 0.04 })),
  ];

  const isDark   = document.documentElement.dataset.theme !== "light";
  const accent   = isDark ? "#22d3ee" : "#0891b2";
  const success  = isDark ? "#10b981" : "#047857";
  const danger   = isDark ? "#f43f5e" : "#be123c";
  const neutral  = isDark ? "#94a3b8" : "#475569";
  const textCol  = isDark ? "rgba(241, 245, 249, 0.92)" : "rgba(15, 23, 42, 0.90)";
  const memCol   = isDark ? "rgba(6, 182, 212, 0.16)" : "rgba(8, 145, 178, 0.12)";

  function drawFrame(progress) {
    ctx.clearRect(0, 0, W, H);

    // Subtle left/right zone labels
    ctx.font = "600 9px 'JetBrains Mono', monospace";
    ctx.fillStyle = neutral;
    ctx.textAlign = "left";
    ctx.fillText("RAW APPLICANT FEATURES", 14, 14);
    ctx.textAlign = "right";
    ctx.fillText("MINIMISED MODEL INPUT", W - 14, 14);

    // Frosted vertical GDPR membrane
    ctx.save();
    ctx.fillStyle = memCol;
    ctx.fillRect(membraneX - 10, 0, 20, H);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(membraneX, 0);
    ctx.lineTo(membraneX, H - 16);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = "700 9px 'JetBrains Mono', monospace";
    ctx.fillStyle = accent;
    ctx.textAlign = "center";
    ctx.fillText("GDPR Art. 5(1)(c)", membraneX, H - 4);
    ctx.restore();

    chips.forEach((chip, idx) => {
      const localP = Math.max(0, Math.min(1, (progress - chip.delay) / (1 - chip.delay)));
      const laneCount = 4;
      const laneSpan = Math.max(13, (H - 40) / laneCount);
      const baseY = 25 + (idx % laneCount) * laneSpan;
      const startX = Math.max(54, W * 0.12);
      const endX = chip.type === "drop" ? membraneX - 12 : Math.max(membraneX + 36, Math.min(W - 58, W * 0.84 - (idx % 3) * Math.min(44, W * 0.08)));
      const travelX = startX + (endX - startX) * (1 - Math.pow(1 - localP, 2));

      let x = travelX;
      let y = baseY;
      let alpha = 1;
      let col = neutral;

      if (chip.type === "drop") {
        // Hits membrane around localP >= 0.72 -> fractures downward & fades
        if (localP < 0.72) {
          const pre = localP / 0.72;
          x = startX + (membraneX - 14 - startX) * pre;
          col = pre > 0.45 ? danger : neutral;
        } else {
          const post = (localP - 0.72) / 0.28;
          x = membraneX - 14 - post * 10;
          y = baseY + post * 26;
          alpha = Math.max(0, 1 - post);
          col = danger;
        }
      } else {
        // Retained proxy passes through membrane -> shifts to cyan/emerald
        const passed = x >= membraneX;
        col = passed ? success : accent;
      }

      if (alpha <= 0.02) return;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = "600 9.5px 'JetBrains Mono', monospace";
      const labelTxt = chip.label.slice(0, 18);
      const tw = ctx.measureText(labelTxt).width + 16;
      const th = 16;

      ctx.fillStyle = isDark ? "rgba(13, 20, 33, 0.88)" : "rgba(255, 255, 255, 0.94)";
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(x - tw / 2, y - th / 2, tw, th, 4);
      } else {
        ctx.rect(x - tw / 2, y - th / 2, tw, th);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = textCol;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(labelTxt, x, y + 0.5);
      ctx.restore();
    });
  }

  if (prefersReducedMotion()) {
    drawFrame(1);
    return;
  }

  function loop(now) {
    const p = Math.min((now - t0) / dur, 1);
    drawFrame(p);
    if (p < 1) {
      _membraneAnimId = requestAnimationFrame(loop);
    }
  }
  _membraneAnimId = requestAnimationFrame(loop);
}

// ══════════════════════════════════════════════
// GLASS-BOX PRISM — BALANCE BEAM (FAIRNESS)
// ══════════════════════════════════════════════
function renderBalanceBeam(eod, dpd, fairFull, groups) {
  const wrap = document.getElementById("fairness-beam-wrap");
  const svg  = document.getElementById("balance-beam-svg");
  if (!svg || !wrap) return;

  const arm   = document.getElementById("beam-arm");
  const lw    = document.getElementById("beam-left-weight");
  const rw    = document.getElementById("beam-right-weight");
  const ll    = document.getElementById("beam-left-label");
  const rl    = document.getElementById("beam-right-label");
  const stat  = document.getElementById("beam-status-text");
  if (!arm || !lw || !rw) return;

  const entries = Object.entries(groups || {});
  const g0 = entries[0];
  const g1 = entries[1];

  if (ll) ll.textContent = g0 ? `${g0[0]} (${((g0[1].tpr || 0) * 100).toFixed(1)}% TPR)` : "Group A";
  if (rl) rl.textContent = g1 ? `${g1[0]} (${((g1[1].tpr || 0) * 100).toFixed(1)}% TPR)` : "Group B";

  const hasMetrics = eod !== null && eod !== undefined && dpd !== null && dpd !== undefined;
  const isFair = hasMetrics && eod < 0.05 && dpd < 0.05;

  // Tilt toward disadvantaged (lower TPR) group when disparity exceeds threshold
  let targetAngle = 0;
  if (!isFair && hasMetrics) {
    const tprDiff = (g0 && g1) ? (g1[1].tpr - g0[1].tpr) : 0;
    const dir = tprDiff >= 0 ? -1 : 1; // negative angle drops left side down if g0 has lower TPR
    targetAngle = dir * Math.min(Math.max(eod * 130, 5), 14);
  }

  wrap.classList.remove("beam-balanced", "beam-tilted", "beam-severe");
  const col = isFair ? "var(--success)" : (Math.abs(targetAngle) > 9 ? "var(--danger)" : "var(--warning)");
  if (isFair) wrap.classList.add("beam-balanced");
  else if (Math.abs(targetAngle) > 9) wrap.classList.add("beam-severe");
  else wrap.classList.add("beam-tilted");

  lw.setAttribute("fill", col);
  rw.setAttribute("fill", col);
  if (stat) {
    stat.textContent = isFair
      ? `BALANCED · EOD ${eod.toFixed(4)} < 0.05 · DPD ${dpd.toFixed(4)} < 0.05`
      : (hasMetrics
          ? `DISPARITY DETECTED · EOD ${eod.toFixed(4)} · DPD ${dpd.toFixed(4)}`
          : "Equal Opportunity Balance Monitor");
  }

  if (prefersReducedMotion()) {
    arm.setAttribute("transform", `rotate(${targetAngle.toFixed(2)}, 160, 48)`);
    return;
  }

  let startTime = null;
  function animBeam(ts) {
    if (!startTime) startTime = ts;
    const elapsed = ts - startTime;
    const p = Math.min(elapsed / 850, 1);
    const ease = 1 - Math.pow(1 - p, 3);
    const osc = Math.sin(elapsed * 0.022) * (1 - p) * 10;
    const angle = targetAngle * ease + osc;
    arm.setAttribute("transform", `rotate(${angle.toFixed(2)}, 160, 48)`);
    if (p < 1) requestAnimationFrame(animBeam);
    else arm.setAttribute("transform", `rotate(${targetAngle.toFixed(2)}, 160, 48)`);
  }
  requestAnimationFrame(animBeam);
}

// ══════════════════════════════════════════════
// GLASS-BOX PRISM — CM HEAT-PULSE + HOVER SYNC
// ══════════════════════════════════════════════
function attachCmHeatHover() {
  const tooltip = document.getElementById("cm-tooltip");
  const allCells = document.querySelectorAll(".cm-table td[data-cm-role]");
  allCells.forEach(cell => {
    cell.classList.add("cm-cell-heat");
    cell.addEventListener("mouseenter", () => {
      const role = cell.dataset.cmRole;
      const model = cell.dataset.model;
      const group = cell.dataset.group;
      const rate = parseFloat(cell.dataset.rate || "0");

      const matching = document.querySelectorAll(`.cm-table td[data-cm-role="${role}"]`);
      matching.forEach(c => c.classList.add("cm-sync-highlight"));

      // Find counterpart cell in the other model for the same group & role
      const otherModel = model === "full" ? "min" : "full";
      const counterpart = Array.from(matching).find(
        c => c.dataset.model === otherModel && c.dataset.group === group
      );
      let deltaTxt = "";
      if (counterpart) {
        const otherRate = parseFloat(counterpart.dataset.rate || "0");
        const diff = model === "full" ? (otherRate - rate) : (rate - otherRate);
        const sign = diff >= 0 ? "+" : "";
        deltaTxt = ` | Min vs Full: ${sign}${diff.toFixed(1)}%`;
      }

      if (tooltip) {
        tooltip.textContent = `${cell.dataset.info || cell.textContent}${deltaTxt}`;
        tooltip.classList.add("visible");
      }
    });
    cell.addEventListener("mousemove", (e) => {
      if (tooltip) {
        tooltip.style.left = Math.min(window.innerWidth - 280, e.clientX + 12) + "px";
        tooltip.style.top  = Math.max(8, e.clientY - 32) + "px";
      }
    });
    cell.addEventListener("mouseleave", () => {
      if (tooltip) tooltip.classList.remove("visible");
      document.querySelectorAll(".cm-cell-heat.cm-sync-highlight").forEach(c => c.classList.remove("cm-sync-highlight"));
    });
  });
}

// ── Inline SVG Icon Helpers (1.5px stroke, zero emojis) ───────────────────
const ICONS = {
  pass: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><polyline points="20 6 9 17 4 12"/></svg>`,
  warn: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  fail: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`,
  search: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
};

// ── Form Field Definitions ─────────────────────────────────────────────────

const HC_FIELDS = [
  { section: "Credit Scores" },
  { key: "EXT_SOURCE_2", label: "External Credit Score 2", type: "range", min: 0, max: 1, step: 0.01, def: 0.51 },
  { key: "EXT_SOURCE_3", label: "External Credit Score 3", type: "range", min: 0, max: 1, step: 0.01, def: 0.51 },
  { key: "EXT_SOURCE_1", label: "External Credit Score 1", type: "range", min: 0, max: 1, step: 0.01, def: 0.50 },
  { divider: true },
  { section: "Financials" },
  { key: "AMT_INCOME_TOTAL", label: "Annual Income (\u20b9)", type: "number", min: 0, step: 1000, def: 148500 },
  { key: "AMT_CREDIT",       label: "Loan Amount (\u20b9)",   type: "number", min: 0, step: 1000, def: 513531 },
  { key: "AMT_ANNUITY",      label: "Annual Payment (\u20b9)", type: "number", min: 0, step: 100, def: 24903 },
  { divider: true },
  { section: "Employment & Age" },
  { key: "_years_employed", label: "Years Employed", type: "number", min: 0, max: 50, def: 5,
    transform: v => ({ DAYS_EMPLOYED: -(parseFloat(v) * 365) }),
    onchange: "syncEmploymentStatus" },
  { key: "_age", label: "Applicant Age", type: "number", min: 18, max: 80, def: 35,
    transform: v => ({ DAYS_BIRTH: -(parseFloat(v) * 365), AGE_YEARS: parseFloat(v) }) },
  { divider: true },
  { section: "Profile" },
  { key: "NAME_INCOME_TYPE", label: "Income Type", type: "select",
    opts: ["Working","Commercial associate","State servant","Pensioner","Unemployed","Student"], def: "Working",
    onchange: "syncIncomeType" },
  { key: "NAME_EDUCATION_TYPE", label: "Education", type: "select",
    opts: ["Secondary / secondary special","Higher education","Incomplete higher","Lower secondary","Academic degree"],
    def: "Secondary / secondary special" },
  { key: "NAME_HOUSING_TYPE", label: "Housing Type", type: "select",
    opts: ["House / apartment","Rented apartment","With parents","Municipal apartment","Office apartment","Co-op apartment"],
    def: "House / apartment" },
  { key: "ORGANIZATION_TYPE", label: "Organization", type: "select",
    opts: ["Business Entity Type 3","School","Government","Self-employed","Transport: type 3","Construction","Medicine","Trade: type 7","Industry: type 1","Security Professions"],
    def: "Business Entity Type 3" },
];

const CC_FIELDS = [
  { section: "Financials & Employment" },
  { key: "AMT_INCOME_TOTAL", label: "Annual Income (\u20b9)", type: "number", min: 0, step: 1000, def: 135000 },
  { key: "_years_employed", label: "Years Employed", type: "number", min: 0, max: 50, def: 5,
    transform: v => ({ DAYS_EMPLOYED: -(parseFloat(v) * 365), IS_EMPLOYED: 1 }),
    onchange: "syncEmploymentStatus" },
  { key: "_age", label: "Applicant Age", type: "number", min: 18, max: 80, def: 35,
    transform: v => ({ DAYS_BIRTH: -(parseFloat(v) * 365), AGE_YEARS: parseFloat(v) }) },
  { divider: true },
  { section: "Assets" },
  { key: "FLAG_OWN_CAR",    label: "Owns a Car",    type: "select", opts: ["N","Y"], def: "N" },
  { key: "FLAG_OWN_REALTY", label: "Owns Property", type: "select", opts: ["N","Y"], def: "N" },
  { divider: true },
  { section: "Profile" },
  { key: "NAME_INCOME_TYPE", label: "Income Type", type: "select",
    opts: ["Working","Commercial associate","Pensioner","State servant","Student"], def: "Working",
    onchange: "syncIncomeType" },
  { key: "NAME_EDUCATION_TYPE", label: "Education", type: "select",
    opts: ["Secondary / secondary special","Higher education","Incomplete higher","Lower secondary","Academic degree"],
    def: "Secondary / secondary special" },
  { key: "NAME_HOUSING_TYPE", label: "Housing Type", type: "select",
    opts: ["House / apartment","Rented apartment","With parents","Municipal apartment","Co-op apartment"],
    def: "House / apartment" },
  { key: "OCCUPATION_TYPE", label: "Occupation", type: "select",
    opts: ["Laborers","Core staff","Accountants","Managers","Drivers","Sales staff","Cleaning staff","Security staff","Secretaries","Unknown"],
    def: "Laborers" },
  { key: "FLAG_WORK_PHONE", label: "Has Work Phone", type: "select",
    opts: [{val:"0",label:"No"},{val:"1",label:"Yes"}], def: "0" },
];

const CR_FIELDS = [
  { section: "Loan Details" },
  { key: "loan_amnt",           label: "Loan Amount (\u20b9)",     type: "number", min: 500, step: 500, def: 10000 },
  { key: "loan_int_rate",       label: "Interest Rate (%)",   type: "range",  min: 5, max: 30, step: 0.1, def: 11.5 },
  { key: "loan_percent_income", label: "Loan % of Income",    type: "range",  min: 0, max: 1, step: 0.01, def: 0.17 },
  { key: "loan_grade",          label: "Loan Grade",          type: "select", opts: ["A","B","C","D","E","F","G"], def: "B" },
  { key: "loan_intent",         label: "Loan Purpose",        type: "select",
    opts: ["PERSONAL","EDUCATION","MEDICAL","VENTURE","HOMEIMPROVEMENT","DEBTCONSOLIDATION"], def: "PERSONAL" },
  { divider: true },
  { section: "Personal & Credit History" },
  { key: "person_age",          label: "Applicant Age",       type: "number", min: 18, max: 80, def: 30,
    onchange: "syncEmploymentStatus" },
  { key: "person_income",       label: "Annual Income (\u20b9)",   type: "number", min: 0, step: 1000, def: 60000 },
  { key: "person_emp_length",   label: "Years Employed",      type: "number", min: 0, max: 50, def: 5,
    onchange: "syncEmploymentStatus" },
  { key: "person_home_ownership", label: "Home Ownership",   type: "select",
    opts: ["RENT","OWN","MORTGAGE","OTHER"], def: "RENT" },
  { key: "cb_person_cred_hist_length", label: "Credit History (years)", type: "number", min: 0, max: 40, def: 4 },
  { key: "cb_person_default_on_file",  label: "Prior Default on File",  type: "select",
    opts: ["N","Y"], def: "N" },
];

// ── Presets ────────────────────────────────────────────────────────────────
const PRESETS = {
  homecredit: {
    strong: {
      EXT_SOURCE_1: 0.82, EXT_SOURCE_2: 0.85, EXT_SOURCE_3: 0.80,
      AMT_INCOME_TOTAL: 360000, AMT_CREDIT: 240000, AMT_ANNUITY: 14000,
      _years_employed: 12, _age: 46,
      NAME_INCOME_TYPE: "Commercial associate", NAME_EDUCATION_TYPE: "Higher education",
      NAME_HOUSING_TYPE: "House / apartment", ORGANIZATION_TYPE: "Business Entity Type 3"
    },
    borderline: {
      EXT_SOURCE_1: 0.45, EXT_SOURCE_2: 0.48, EXT_SOURCE_3: 0.46,
      AMT_INCOME_TOTAL: 135000, AMT_CREDIT: 450000, AMT_ANNUITY: 25000,
      _years_employed: 3, _age: 30,
      NAME_INCOME_TYPE: "Working", NAME_EDUCATION_TYPE: "Secondary / secondary special",
      NAME_HOUSING_TYPE: "House / apartment", ORGANIZATION_TYPE: "Self-employed"
    },
    risk: {
      EXT_SOURCE_1: 0.15, EXT_SOURCE_2: 0.12, EXT_SOURCE_3: 0.14,
      AMT_INCOME_TOTAL: 75000, AMT_CREDIT: 550000, AMT_ANNUITY: 35000,
      _years_employed: 0.5, _age: 22,
      NAME_INCOME_TYPE: "Working", NAME_EDUCATION_TYPE: "Secondary / secondary special",
      NAME_HOUSING_TYPE: "Rented apartment", ORGANIZATION_TYPE: "Construction"
    }
  },
  creditcard: {
    strong: {
      AMT_INCOME_TOTAL: 450000, _years_employed: 12, _age: 50,
      FLAG_OWN_CAR: "Y", FLAG_OWN_REALTY: "Y",
      NAME_INCOME_TYPE: "Commercial associate", NAME_EDUCATION_TYPE: "Higher education",
      NAME_HOUSING_TYPE: "House / apartment", OCCUPATION_TYPE: "Managers", FLAG_WORK_PHONE: "1"
    },
    borderline: {
      AMT_INCOME_TOTAL: 135000, _years_employed: 2.5, _age: 31,
      FLAG_OWN_CAR: "N", FLAG_OWN_REALTY: "Y",
      NAME_INCOME_TYPE: "Working", NAME_EDUCATION_TYPE: "Secondary / secondary special",
      NAME_HOUSING_TYPE: "House / apartment", OCCUPATION_TYPE: "Laborers", FLAG_WORK_PHONE: "0"
    },
    risk: {
      AMT_INCOME_TOTAL: 45000, _years_employed: 0.5, _age: 24,
      FLAG_OWN_CAR: "N", FLAG_OWN_REALTY: "N",
      NAME_INCOME_TYPE: "Working", NAME_EDUCATION_TYPE: "Secondary / secondary special",
      NAME_HOUSING_TYPE: "With parents", OCCUPATION_TYPE: "Laborers", FLAG_WORK_PHONE: "0"
    }
  },
  creditrisk: {
    strong: {
      loan_amnt: 5000, loan_int_rate: 7.5, loan_percent_income: 0.08, loan_grade: "A",
      loan_intent: "EDUCATION", person_age: 40, person_income: 90000,
      person_emp_length: 10, person_home_ownership: "OWN",
      cb_person_cred_hist_length: 12, cb_person_default_on_file: "N"
    },
    borderline: {
      loan_amnt: 10000, loan_int_rate: 12.5, loan_percent_income: 0.25, loan_grade: "C",
      loan_intent: "PERSONAL", person_age: 30, person_income: 50000,
      person_emp_length: 3, person_home_ownership: "RENT",
      cb_person_cred_hist_length: 4, cb_person_default_on_file: "N"
    },
    risk: {
      loan_amnt: 25000, loan_int_rate: 22.0, loan_percent_income: 0.60, loan_grade: "F",
      loan_intent: "VENTURE", person_age: 22, person_income: 30000,
      person_emp_length: 0.5, person_home_ownership: "RENT",
      cb_person_cred_hist_length: 1, cb_person_default_on_file: "Y"
    }
  }
};

// ── Slider Progress Fill Helper ────────────────────────────────────────────
function updateSliderFill(el) {
  if (!el || el.type !== "range") return;
  const min = parseFloat(el.min) || 0;
  const max = parseFloat(el.max) || 1;
  const val = parseFloat(el.value) || 0;
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  el.style.setProperty("--pct", `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`);
}

// ── Input Auto-Sync ────────────────────────────────────────────────────────
function syncIncomeType() {
  if (currentDataset !== "homecredit" && currentDataset !== "creditcard") return;
  const incomeEl = document.getElementById("field-NAME_INCOME_TYPE");
  if (!incomeEl) return;
  const val = incomeEl.value.toLowerCase();
  if (val === "unemployed" || val === "student") {
    const empEl = document.getElementById("field-_years_employed");
    if (empEl) { empEl.value = 0; }
  }
}

function syncEmploymentStatus() {
  const ageEl = document.getElementById("field-_age") || document.getElementById("field-person_age");
  const empEl = document.getElementById("field-_years_employed") || document.getElementById("field-person_emp_length");
  if (!ageEl || !empEl) return;
  const age = parseFloat(ageEl.value) || 18;
  const emp = parseFloat(empEl.value) || 0;
  const maxEmp = Math.max(0, age - 18);
  if (emp > maxEmp) {
    empEl.value = maxEmp;
    alert(`Employment years capped at ${maxEmp} (applicant age ${age} - 18).`);
  }
}

// ── DOMContentLoaded ───────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initGlassBoxIntro();
  initScrollProgress();
  initSentinelEyes();
  buildForm(currentDataset);
  loadAuditData(currentDataset);
  checkApiStatus();
});

// ── API Status ─────────────────────────────────────────────────────────────
async function checkApiStatus() {
  const badge = document.getElementById("api-status");
  try {
    const r = await fetch(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      const data = await r.json();
      badge.textContent = `API Online · v${data.version || "2.0"}`;
      badge.className = "api-badge api-online";
    } else { throw new Error(); }
  } catch {
    badge.textContent = "API Offline";
    badge.className = "api-badge api-offline";
  }
}

// ── Dataset Switcher ───────────────────────────────────────────────────────
function switchDataset(ds) {
  currentDataset = ds;
  latestPrediction = null;
  resetSentinelVerdict();
  document.querySelectorAll(".btn-ds").forEach(b => b.classList.toggle("active", b.dataset.ds === ds));
  buildForm(ds);
  loadAuditData(ds);
  updateSmsPreview();
  document.getElementById("results-placeholder").classList.remove("hidden");
  document.getElementById("results-content").classList.add("hidden");
  if (shapCharts.full) { shapCharts.full.destroy(); shapCharts.full = null; }
  if (shapCharts.min)  { shapCharts.min.destroy();  shapCharts.min  = null; }
  requestAnimationFrame(updateScrollProgressNow);
}

// ── Tab Switcher ───────────────────────────────────────────────────────────
function switchTab(tab) {
  document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll(".tab-content").forEach(c => c.classList.toggle("active", c.id === `tab-${tab}`));
  if (tab === "minimisation") {
    setTimeout(() => playGdprMembrane(), 100);
  }
  if (tab === "fairness") {
    const data = auditCache[currentDataset];
    if (data) {
      const ff = (data.fairness || {}).full_model || {};
      renderBalanceBeam(ff.eod, ff.dpd, ff.fair, ff.groups || {});
    }
  }
  requestAnimationFrame(updateScrollProgressNow);
}

// ── Form Builder ───────────────────────────────────────────────────────────
function buildForm(ds) {
  const fields = ds === "homecredit" ? HC_FIELDS : (ds === "creditcard" ? CC_FIELDS : CR_FIELDS);
  const labels = { homecredit: "Home Credit Default Risk", creditcard: "Credit Card Approval", creditrisk: "Generic Credit Risk" };
  document.getElementById("form-dataset-label").textContent = labels[ds] || ds;

  const container = document.getElementById("form-fields");
  container.innerHTML = "";

  fields.forEach(f => {
    if (f.section) {
      const div = document.createElement("div");
      div.className = "field-section-label";
      div.textContent = f.section;
      container.appendChild(div);
      return;
    }
    if (f.divider) {
      const hr = document.createElement("div");
      hr.className = "field-divider";
      container.appendChild(hr);
      return;
    }

    const group = document.createElement("div");
    group.className = "field-group";

    const label = document.createElement("label");
    label.className = "field-label";
    label.htmlFor = `field-${f.key}`;
    label.textContent = f.label;

    let input;
    if (f.type === "select") {
      input = document.createElement("select");
      input.className = "field-input";
      input.id = `field-${f.key}`;
      (f.opts || []).forEach(opt => {
        const o = document.createElement("option");
        if (typeof opt === "object") { o.value = opt.val; o.textContent = opt.label; }
        else { o.value = opt; o.textContent = opt; }
        if ((typeof opt === "object" ? opt.val : opt) === String(f.def)) o.selected = true;
        input.appendChild(o);
      });
      if (f.onchange) {
        input.addEventListener("change", () => window[f.onchange] && window[f.onchange]());
      }
    } else if (f.type === "range") {
      const wrap = document.createElement("div");
      wrap.className = "range-wrap";
      input = document.createElement("input");
      input.type = "range";
      input.className = "field-range";
      input.id = `field-${f.key}`;
      input.min = f.min; input.max = f.max; input.step = f.step; input.value = f.def;
      updateSliderFill(input);
      const valSpan = document.createElement("span");
      valSpan.className = "range-val";
      valSpan.id = `val-${f.key}`;
      valSpan.textContent = parseFloat(f.def).toFixed(2);
      input.addEventListener("input", () => {
        valSpan.textContent = parseFloat(input.value).toFixed(2);
        updateSliderFill(input);
      });
      if (f.onchange) {
        input.addEventListener("change", () => window[f.onchange] && window[f.onchange]());
      }
      wrap.appendChild(input);
      wrap.appendChild(valSpan);
      group.appendChild(label);
      group.appendChild(wrap);
      container.appendChild(group);
      return;
    } else {
      input = document.createElement("input");
      input.type = "number";
      input.className = "field-input mono-input";
      input.id = `field-${f.key}`;
      if (f.min !== undefined) input.min = f.min;
      if (f.max !== undefined) input.max = f.max;
      if (f.step !== undefined) input.step = f.step;
      input.value = f.def;
      if (f.onchange) {
        input.addEventListener("change", () => window[f.onchange] && window[f.onchange]());
      }
    }

    group.appendChild(label);
    group.appendChild(input);
    container.appendChild(group);
  });
}

// ── Apply Preset ───────────────────────────────────────────────────────────
function applyPreset(type) {
  const dsPresets = PRESETS[currentDataset];
  if (!dsPresets || !dsPresets[type]) return;
  const vals = dsPresets[type];

  for (const [key, val] of Object.entries(vals)) {
    const el = document.getElementById(`field-${key}`);
    if (el) {
      el.value = val;
      if (el.type === "range") updateSliderFill(el);
      const valSpan = document.getElementById(`val-${key}`);
      if (valSpan) valSpan.textContent = parseFloat(val).toFixed(2);
    }
  }
  runPrediction();
}

// ── Collect Form Values ────────────────────────────────────────────────────
function collectFormValues() {
  const fields = currentDataset === "homecredit" ? HC_FIELDS : (currentDataset === "creditcard" ? CC_FIELDS : CR_FIELDS);
  const payload = {};

  fields.forEach(f => {
    if (f.section || f.divider) return;
    const el = document.getElementById(`field-${f.key}`);
    if (!el) return;

    const rawVal = el.value;
    if (f.transform) {
      Object.assign(payload, f.transform(rawVal));
    } else {
      const numVal = parseFloat(rawVal);
      payload[f.key] = isNaN(numVal) ? rawVal : numVal;
    }
  });

  return payload;
}

// ── Run Prediction ─────────────────────────────────────────────────────────
async function runPrediction() {
  const btn = document.querySelector(".btn-predict");
  const btnText = document.getElementById("predict-btn-text");
  btn.classList.add("loading");
  btnText.textContent = "Computing…";

  try {
    const payload = collectFormValues();
    const res = await fetch(`${API_BASE}/${currentDataset}/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }

    const data = await res.json();
    latestPrediction = data;
    document.getElementById("results-placeholder").classList.add("hidden");
    document.getElementById("results-content").classList.remove("hidden");
    renderPredictionResults(data);
    updateSmsPreview();
    requestAnimationFrame(updateScrollProgressNow);

  } catch (e) {
    alert(`Failed to reach API at ${API_BASE}.\n\n${e.message}`);
  } finally {
    btn.classList.remove("loading");
    btnText.textContent = "Run Prediction";
  }
}

// ── SMS Pure-ASCII Composer & Preview ──────────────────────────────────────
function sanitizeAscii(text) {
  if (!text) return "";
  return String(text)
    .replace(/[\u2014\u2013\u2212]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u20b9/g, "Rs.")
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateClean(text, maxLen) {
  const t = String(text || "").trim();
  if (t.length <= maxLen) return t;
  if (maxLen <= 0) return "";
  let cut = t.slice(0, maxLen);
  if (maxLen < t.length && !/\s/.test(t[maxLen])) {
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > Math.max(10, Math.floor(maxLen * 0.55))) {
      cut = cut.slice(0, lastSpace);
    }
  }
  return cut.replace(/[ .,;:-]+$/, "");
}

function sanitizeSmsTriggers(text) {
  let t = sanitizeAscii(text);
  if (!t) return "";
  const rules = [
    [/\bCreditAudit\b/g, "RiskAudit"],
    [/\bloans\b/g, "applications"],
    [/\bLoans\b/g, "Applications"],
    [/\bloan\b/g, "application"],
    [/\bLoan\b/g, "Application"],
    [/\bcreditworthiness\b/g, "reliability"],
    [/\bcredit\b/g, "score"],
    [/\bCredit\b/g, "Score"],
    [/\brepayments\b/g, "installments"],
    [/\brepayment\b/g, "installment"],
    [/\bpayments\b/g, "installments"],
    [/\bpayment\b/g, "installment"],
    [/\bpaying\b/g, "settling"],
    [/\bpay\b/g, "settle"],
    [/\bbanking\b/g, "policy"],
    [/\bbank\b/g, "policy"],
    [/\bBank\b/g, "Policy"],
    [/\bREJECTED\b/g, "DECLINED"],
    [/\brejected\b/g, "declined"],
    [/\bRejected\b/g, "Declined"],
  ];
  for (const [re, repl] of rules) t = t.replace(re, repl);
  return t.replace(/\s+/g, " ").trim();
}

function buildSmsPreviewString(data) {
  const min = data.minimised_model || {};
  const prob = ((min.approval_probability || 0) * 100).toFixed(1);
  const rawReason = localizeCurrencyText((min.decision_reasons && min.decision_reasons[0]) || "Underwriting score");
  const reasonClean = sanitizeSmsTriggers(rawReason).replace(/\.+$/, "") || "Underwriting score";
  const tipRaw = localizeCurrencyText((data.counterfactual_advice && data.counterfactual_advice[0]) || "");
  const tipClean = sanitizeSmsTriggers(tipRaw).replace(/\.+$/, "");
  const dec = (min.decision || "").toLowerCase();

  let msg = "";
  if (dec.includes("approved")) {
    const prefix = `RiskAudit: Application APPROVED (${prob}%). Key factor: `;
    const suffix = ". Verified via GDPR-minimised review.";
    const budget = Math.max(12, 160 - prefix.length - suffix.length);
    msg = `${prefix}${truncateClean(reasonClean, budget)}${suffix}`;
  } else if (dec.includes("review")) {
    const prefix = `RiskAudit: Application UNDER REVIEW (${prob}%). Note: `;
    const suffix = ". Manual check scheduled.";
    const budget = Math.max(12, 160 - prefix.length - suffix.length);
    msg = `${prefix}${truncateClean(reasonClean, budget)}${suffix}`;
  } else {
    const prefix = `RiskAudit: Application DECLINED (${prob}%). Reason: `;
    if (tipClean) {
      const sep = ". Next step: ";
      const rem = 160 - prefix.length - sep.length;
      const rBudget = Math.max(20, Math.min(reasonClean.length, Math.floor(rem * 0.52)));
      const shortR = truncateClean(reasonClean, rBudget);
      const tBudget = Math.max(15, 160 - prefix.length - shortR.length - sep.length);
      const shortT = truncateClean(tipClean, tBudget);
      msg = `${prefix}${shortR}${sep}${shortT}`;
    } else {
      msg = `${prefix}${truncateClean(reasonClean, Math.max(20, 160 - prefix.length))}`;
    }
  }
  return truncateClean(sanitizeSmsTriggers(msg), 160);
}

function updateSmsPreview() {
  const previewEl = document.getElementById("sms-preview");
  const countEl   = document.getElementById("sms-char-count");
  const sendBtn   = document.getElementById("btn-send-sms");
  const statusEl  = document.getElementById("sms-status");
  if (!previewEl || !countEl || !sendBtn) return;

  if (!latestPrediction) {
    previewEl.textContent = "Run a simulation to preview the 1-part ASCII SMS alert.";
    countEl.textContent = "0 / 160 chars (1 SMS)";
    countEl.classList.remove("ready");
    sendBtn.disabled = true;
    if (statusEl) statusEl.classList.add("hidden");
    return;
  }

  const msg = buildSmsPreviewString(latestPrediction);
  previewEl.textContent = msg;
  countEl.textContent = `${msg.length} / 160 chars (1 SMS)`;
  countEl.classList.add("ready");
  sendBtn.disabled = false;
}

async function sendDecisionSms() {
  if (!latestPrediction) return;
  const phoneEl  = document.getElementById("sms-phone");
  const sendBtn  = document.getElementById("btn-send-sms");
  const statusEl = document.getElementById("sms-status");

  const phone = (phoneEl ? phoneEl.value : "").trim();
  if (!phone) {
    statusEl.className = "sms-status sms-err";
    statusEl.textContent = "Enter a 10-digit Indian mobile number first.";
    statusEl.classList.remove("hidden");
    return;
  }

  const min = latestPrediction.minimised_model || {};
  const primaryReason = localizeCurrencyText((min.decision_reasons && min.decision_reasons[0]) || "Underwriting score");
  const tipRaw = (latestPrediction.counterfactual_advice && latestPrediction.counterfactual_advice[0]) || null;
  const tip = tipRaw ? localizeCurrencyText(tipRaw) : null;

  sendBtn.disabled = true;
  sendBtn.textContent = "Sending…";
  statusEl.classList.add("hidden");

  try {
    const res = await fetch(`${API_BASE}/api/notify/sms`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone_number: phone,
        dataset: currentDataset,
        decision: min.decision || "Rejected",
        approval_prob: min.approval_probability || 0,
        primary_reason: primaryReason,
        counterfactual_tip: tip,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      statusEl.className = "sms-status sms-err";
      statusEl.textContent = body.detail || `Error HTTP ${res.status}`;
    } else if (body.return) {
      const msgLower = String(body.status_message || "").toLowerCase();
      if (msgLower.includes("after approval")) {
        statusEl.className = "sms-status sms-warn";
        statusEl.textContent = `Pending Review: ${body.status_message} (ID: ${body.request_id || "N/A"})`;
      } else {
        statusEl.className = "sms-status sms-ok";
        statusEl.textContent = `Queued / Sent (${body.char_count} chars): ${body.status_message} (ID: ${body.request_id || "N/A"})`;
      }
    } else {
      statusEl.className = "sms-status sms-err";
      statusEl.textContent = `Fast2SMS (${body.status_code || "ERR"}): ${body.status_message}`;
    }
    statusEl.classList.remove("hidden");
  } catch (e) {
    statusEl.className = "sms-status sms-err";
    statusEl.textContent = `Network error: ${e.message}`;
    statusEl.classList.remove("hidden");
  } finally {
    sendBtn.disabled = false;
    sendBtn.textContent = "Send Decision SMS";
  }
}

// ── Render All Results ─────────────────────────────────────────────────────
function renderPredictionResults(data) {
  const full = data.full_model;
  const min  = data.minimised_model;

  renderCredentialAudit(data.credential_audit || []);
  renderModelCard("full", full, data.counterfactual_advice || []);
  renderModelCard("min",  min,  []);

  const delta = (full.approval_probability - min.approval_probability) * 100;
  const sign = delta >= 0 ? "+" : "";
  const pill = document.getElementById("delta-pill");
  const bridge = document.getElementById("delta-bridge");
  const decFlipped = full.decision !== min.decision;
  const tensionCls = decFlipped ? "tension-flip" : (Math.abs(delta) > 10 ? "tension-high" : "tension-low");

  if (pill) {
    pill.textContent = `\u0394 ${sign}${delta.toFixed(1)}%`;
    pill.classList.remove("tension-low", "tension-high", "tension-flip");
    pill.classList.add(tensionCls);
  }
  if (bridge) {
    bridge.classList.remove("tension-low", "tension-high", "tension-flip");
    bridge.classList.add(tensionCls);
    bridge.title = decFlipped
      ? `Verdict flipped across GDPR minimisation (\u0394 ${sign}${delta.toFixed(1)}%)`
      : `Full vs Minimised probability delta: ${sign}${delta.toFixed(1)}%`;
  }

  // Sentinel eyes follow full model verdict
  setSentinelVerdict(full.decision);

  // Model card verdict glows
  const cardFull = document.getElementById("card-full");
  const cardMin  = document.getElementById("card-minimised");
  [cardFull, cardMin].forEach(c => c && c.classList.remove("glow-approved", "glow-rejected", "glow-review"));
  function applyGlow(card, dec) {
    if (!card) return;
    if (dec === "Approved") card.classList.add("glow-approved");
    else if (dec === "Manual Review") card.classList.add("glow-review");
    else card.classList.add("glow-rejected");
  }
  applyGlow(cardFull, full.decision);
  applyGlow(cardMin, min.decision);

  const aaBox = document.getElementById("adverse-action-banner");
  const aaList = document.getElementById("adverse-action-list");
  if (full.decision !== "Approved" && full.adverse_action_reasons && full.adverse_action_reasons.length) {
    aaBox.classList.remove("hidden");
    aaList.innerHTML = full.adverse_action_reasons.map(r => `<li>${localizeCurrencyText(r)}</li>`).join("");
  } else {
    aaBox.classList.add("hidden");
  }
}

// ── Credential Audit Table ─────────────────────────────────────────────────
function renderCredentialAudit(checks) {
  const wrap = document.getElementById("credential-audit-table");
  const badge = document.getElementById("audit-summary-badge");

  const passCount    = checks.filter(c => c.status === "PASS").length;
  const warnCount    = checks.filter(c => c.status === "WARNING").length;
  const actFailCount = checks.filter(c => c.status === "FAIL").length;

  badge.innerHTML = `
    <span class="audit-badge badge-pass">${passCount} PASS</span>
    <span class="audit-badge badge-warn">${warnCount} WARNING</span>
    <span class="audit-badge badge-fail">${actFailCount} FAIL</span>
  `;

  if (!checks.length) {
    wrap.innerHTML = "<p class='no-data'>No credential checks available.</p>";
    return;
  }

  let html = `<table class="audit-table">
    <thead>
      <tr>
        <th>Code</th><th>Credential</th><th>Your Value</th><th>Threshold</th><th>Status</th><th>Reason</th>
      </tr>
    </thead><tbody>`;

  checks.forEach(c => {
    const cls = c.status === "PASS" ? "audit-pass" : (c.status === "WARNING" ? "audit-warn" : "audit-fail");
    const statusCls = c.status === "PASS" ? "status-pass" : (c.status === "WARNING" ? "status-warn" : "status-fail");
    const icon = c.status === "PASS" ? ICONS.pass : (c.status === "WARNING" ? ICONS.warn : ICONS.fail);
    html += `<tr class="${cls} credential-scan-row">
      <td class="audit-code">${c.code}</td>
      <td class="audit-cred">${c.credential}</td>
      <td class="audit-val">${localizeCurrencyText(c.applicant_value)}</td>
      <td class="audit-thresh">${localizeCurrencyText(c.threshold)}</td>
      <td class="audit-status ${statusCls}">${icon} ${c.status}</td>
      <td class="audit-reason">${localizeCurrencyText(c.reason)}</td>
    </tr>`;
  });

  html += "</tbody></table>";
  wrap.innerHTML = html;
  // Trigger credential laser scan immediately on next frame
  requestAnimationFrame(() => animateCredentialScan("credential-audit-table"));
}

// ── Model Card Renderer ────────────────────────────────────────────────────
function renderModelCard(id, m, counterfactualAdvice) {
  const badge = document.getElementById(`${id}-decision`);
  badge.textContent = m.decision;
  if (m.decision === "Approved") badge.className = "decision-badge badge-approved";
  else if (m.decision === "Manual Review") badge.className = "decision-badge badge-manual";
  else badge.className = "decision-badge badge-rejected";

  const pct = m.approval_probability * 100;
  // Radial gauge
  renderRadialGauge(`gauge-fill-${id}`, pct, m.decision);
  animateProbVal(`${id}-prob-val`, pct);
  // Legacy bar (hidden, keeps any external refs valid)
  const barEl = document.getElementById(`${id}-prob-bar`);
  if (barEl) {
    barEl.style.width = pct.toFixed(1) + "%";
    barEl.style.background = m.decision === "Approved" ? "var(--success)"
      : (m.decision === "Manual Review" ? "var(--warning)" : "var(--danger)");
  }

  document.getElementById(`${id}-conf`).textContent = (m.confidence_score * 100).toFixed(1) + "%";

  if (m.policy_override) {
    badge.title = `Failed policy rules: ${(m.policy_failed_rules || []).join(", ")}`;
  }

  // Explanation Box
  const expBox   = document.getElementById(`${id}-explanation-box`);
  const expIcon  = document.getElementById(`${id}-explanation-icon`);
  const expTitle = document.getElementById(`${id}-explanation-title`);
  const expList  = document.getElementById(`${id}-explanation-list`);

  if (expBox && expList) {
    if (m.decision.startsWith("Rejected")) {
      expBox.className = "explanation-box box-rejected";
      if (expIcon) { expIcon.innerHTML = ICONS.warn; expIcon.style.color = "var(--danger)"; }
      if (expTitle) expTitle.textContent = "Why This Application Was Declined (GDPR Art. 22 Adverse Action)";
    } else if (m.decision === "Manual Review") {
      expBox.className = "explanation-box box-manual";
      if (expIcon) { expIcon.innerHTML = ICONS.search; expIcon.style.color = "var(--warning)"; }
      if (expTitle) expTitle.textContent = "Referred for Manual Review — Key Risk Factors";
    } else {
      expBox.className = "explanation-box box-approved";
      if (expIcon) { expIcon.innerHTML = ICONS.pass; expIcon.style.color = "var(--success)"; }
      if (expTitle) expTitle.textContent = "Key Approval Drivers (Plain English)";
    }
    const reasons = (m.decision_reasons && m.decision_reasons.length)
      ? m.decision_reasons
      : (m.top_shap_drivers || []).slice(0, 3).map(d =>
          `${d.feature}: ${d.shap_value > 0 ? "Elevated credit risk" : "Supported approval"}`);
    expList.innerHTML = reasons.map(r => `<li>${localizeCurrencyText(r)}</li>`).join("");
  }

  // Score Breakdown (Glass-Box Ledger) with sign-aligned impacts
  const sb = m.score_breakdown;
  const sbWrap = document.getElementById(`${id}-breakdown-table`);
  if (sb && sbWrap) {
    const baseApprPct = (sb.base_approval_prob * 100).toFixed(1);
    const finalPct    = (sb.final_calibrated_probability * 100).toFixed(1);

    let html = `<div class="sb-row sb-base">
      <span class="sb-label">Base Approval Probability</span>
      <span class="sb-val">${baseApprPct}%</span>
      <span class="sb-note">${sb.base_rate_description || ""}</span>
    </div>`;

    if (sb.contributions && sb.contributions.length) {
      html += `<div class="sb-row sb-header">
        <span>Feature Adjustments (Top 5)</span>
        <span>SHAP Impact</span>
      </div>`;
      sb.contributions.slice(0, 5).forEach(c => {
        // Sign-align: decreases_default = approval-boosting = positive display (emerald)
        const isApproval = c.direction === "decreases_default";
        const cls = isApproval ? "sb-positive" : "sb-negative";
        const prefix = isApproval ? "+" : "-";
        const dispImpact = isApproval
          ? "+" + Math.abs(c.impact_pct).toFixed(2) + "%"
          : "-" + Math.abs(c.impact_pct).toFixed(2) + "%";
        html += `<div class="sb-row ${cls}">
          <span class="sb-feat">[${prefix}] ${c.feature} = ${c.applicant_value}</span>
          <span class="sb-impact">${dispImpact}</span>
        </div>`;
      });
    }

    html += `<div class="sb-row sb-final">
      <span class="sb-label">Final Calibrated Approval Probability</span>
      <span class="sb-val">${finalPct}%</span>
    </div>`;

    sbWrap.innerHTML = html;
  }

  // SHAP Tug-of-War (replaces Chart.js SHAP bars)
  const drivers = (m.top_shap_drivers || []).slice(0, 5);
  const baseApprPct = sb ? sb.base_approval_prob * 100 : BASE_APPROVAL_PROBS[currentDataset];
  const tugId = id === "full" ? "shap-tug-full" : "shap-tug-min";
  renderShapTugOfWar(tugId, drivers, baseApprPct, sb ? sb.contributions : []);

  // Destroy legacy chart if it exists
  if (shapCharts[id]) { shapCharts[id].destroy(); shapCharts[id] = null; }

  // Counterfactual Advice
  const cfBox  = document.getElementById(`${id}-counterfactual`);
  const cfList = document.getElementById(`${id}-cf-list`);
  if (cfBox && cfList) {
    if (m.decision !== "Approved" && counterfactualAdvice && counterfactualAdvice.length && id === "full") {
      cfBox.classList.remove("hidden");
      cfList.innerHTML = counterfactualAdvice.map(step => `<li>${localizeCurrencyText(step)}</li>`).join("");
    } else {
      cfBox.classList.add("hidden");
    }
  }
}

// ── Load Audit Data (Tab 2 & 3) ────────────────────────────────────────────
async function loadAuditData(ds) {
  if (auditCache[ds]) {
    renderAuditTabs(auditCache[ds], ds);
    return;
  }
  try {
    const r = await fetch(`${API_BASE}/${ds}/audit`);
    if (!r.ok) return;
    const data = await r.json();
    auditCache[ds] = data;
    renderAuditTabs(data, ds);
  } catch (e) {
    console.warn("Could not load audit data:", e);
  }
}

function renderAuditTabs(data, ds) {
  renderMinimisationTab(data);
  renderFairnessTab(data, ds);
}

// ── Tab 2: GDPR Minimisation ───────────────────────────────────────────────
function renderMinimisationTab(data) {
  const dm = data.data_minimisation || {};
  const dropped = dm.dropped_base_attributes || {};
  const retained = dm.retained_socioeconomic_proxies || {};

  // Init GDPR membrane with live attribute keys
  initGdprMembrane(dropped, retained);

  const droppedWrap = document.getElementById("dropped-table");
  if (Object.keys(dropped).length) {
    let html = `<table class="audit-table"><thead><tr><th>Base Attribute</th><th>Columns Dropped</th></tr></thead><tbody>`;
    Object.entries(dropped).forEach(([base, cols]) => {
      html += `<tr><td><code>${base}</code></td><td><small>${cols.join(", ")}</small></td></tr>`;
    });
    html += `</tbody></table>`;
    droppedWrap.innerHTML = html;
  } else {
    droppedWrap.innerHTML = "<p class='no-data'>No attributes dropped for this dataset.</p>";
  }

  const retainedWrap = document.getElementById("retained-table");
  if (Object.keys(retained).length) {
    let html = `<table class="audit-table"><thead><tr><th>Feature</th><th>Justification</th></tr></thead><tbody>`;
    Object.entries(retained).forEach(([col, reason]) => {
      html += `<tr><td><code>${col}</code></td><td>${reason}</td></tr>`;
    });
    html += `</tbody></table>`;
    retainedWrap.innerHTML = html;
  } else {
    retainedWrap.innerHTML = "<p class='no-data'>No socioeconomic proxies documented.</p>";
  }

  const cvFull = data.cv_full || {};
  const cvMin  = data.cv_minimised || {};
  const perfSummary = document.getElementById("perf-summary");

  const deltaRoc = data.delta_roc_auc || 0;
  perfSummary.innerHTML = `
    <div class="metric-box"><div class="metric-label">Full Model — ROC-AUC</div>
      <div class="metric-val">${(cvFull.roc_auc_mean||0).toFixed(4)}</div>
      <div class="metric-sub">± ${(cvFull.roc_auc_std||0).toFixed(4)}</div></div>
    <div class="metric-box"><div class="metric-label">Minimised — ROC-AUC</div>
      <div class="metric-val">${(cvMin.roc_auc_mean||0).toFixed(4)}</div>
      <div class="metric-sub">± ${(cvMin.roc_auc_std||0).toFixed(4)}</div></div>
    <div class="metric-box"><div class="metric-label">Delta ROC-AUC</div>
      <div class="metric-val ${deltaRoc >= 0 ? 'pos' : 'neg'}">${deltaRoc >= 0 ? "+" : ""}${deltaRoc.toFixed(4)}</div>
      <div class="metric-sub">Minimised vs Full</div></div>
    <div class="metric-box"><div class="metric-label">Model Type</div>
      <div class="metric-val" style="font-size:0.82rem">${data.model_type || "HistGBM"}</div>
      <div class="metric-sub">Monotonic Constraints</div></div>
  `;

  renderPerfChart(data);
}

function renderPerfChart(data) {
  if (!data) return;
  const cvFull = data.cv_full || {};
  const cvMin  = data.cv_minimised || {};
  if (perfChart) { perfChart.destroy(); perfChart = null; }
  const labels = ["ROC-AUC", "F1 (macro)", "Balanced Accuracy"];
  const fullVals = [cvFull.roc_auc_mean||0, cvFull.f1_macro_mean||0, cvFull.balanced_accuracy_mean||0];
  const minVals  = [cvMin.roc_auc_mean||0,  cvMin.f1_macro_mean||0,  cvMin.balanced_accuracy_mean||0];
  const ctx = document.getElementById("chart-perf");
  if (!ctx) return;

  const isDark = document.documentElement.dataset.theme !== "light";
  const legendColor = isDark ? "#cbd5e1" : "#334155";
  const tickXColor  = isDark ? "#94a3b8" : "#475569";
  const tickYColor  = isDark ? "#64748b" : "#526071";
  const gridColor   = isDark ? "rgba(148, 163, 184, 0.10)" : "rgba(15, 23, 42, 0.08)";
  const borderColor = isDark ? "rgba(148, 163, 184, 0.14)" : "rgba(15, 23, 42, 0.14)";
  const tipBg       = isDark ? "#0d1421" : "#ffffff";
  const tipTitle    = isDark ? "#f1f5f9" : "#0f172a";
  const tipBody     = isDark ? "#cbd5e1" : "#334155";

  perfChart = new Chart(ctx.getContext("2d"), {
    type: "bar",
    data: {
      labels,
      datasets: [
        { label: "Full Model",     data: fullVals, backgroundColor: isDark ? "rgba(34, 211, 238, 0.80)" : "rgba(8, 145, 178, 0.82)", borderColor: isDark ? "#22d3ee" : "#0e7490", borderWidth: 1, borderRadius: 4 },
        { label: "GDPR Minimised", data: minVals,  backgroundColor: isDark ? "rgba(16, 185, 129, 0.80)" : "rgba(4, 120, 87, 0.82)",  borderColor: isDark ? "#10b981" : "#047857", borderWidth: 1, borderRadius: 4 },
      ]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { labels: { color: legendColor, font: { family: "'Plus Jakarta Sans', sans-serif", size: 11 } } },
        tooltip: {
          mode: "index",
          backgroundColor: tipBg,
          titleColor: tipTitle,
          bodyColor: tipBody,
          borderColor: borderColor,
          borderWidth: 1,
          titleFont: { family: "'JetBrains Mono', monospace", size: 11 },
          bodyFont: { family: "'JetBrains Mono', monospace", size: 11 },
        }
      },
      scales: {
        x: {
          ticks: { color: tickXColor, font: { family: "'JetBrains Mono', monospace", size: 11 } },
          grid: { color: gridColor },
          border: { color: borderColor }
        },
        y: {
          min: 0.45, max: 1.0,
          ticks: { color: tickYColor, font: { family: "'JetBrains Mono', monospace", size: 10.5 } },
          grid: { color: gridColor },
          border: { color: borderColor }
        }
      }
    }
  });
}

// ── Tab 3: Fairness ────────────────────────────────────────────────────────
function renderFairnessTab(data, ds) {
  const fairness = data.fairness || {};
  const full_fair = fairness.full_model || {};
  const min_fair  = fairness.minimised_model || {};

  const headline = document.getElementById("fairness-headline");
  const eod = full_fair.eod;
  const dpd = full_fair.dpd;
  const auditAttr = full_fair.group_attribute ? `Attribute: ${full_fair.group_attribute}` : "Gender audit";
  headline.innerHTML = `
    <div class="fairness-badge ${eod !== null && eod !== undefined && eod < 0.05 ? 'fair-pass' : 'fair-fail'}">
      EOD ${eod !== null && eod !== undefined ? eod.toFixed(4) : 'N/A'} ${eod !== null && eod !== undefined && eod < 0.05 ? `${ICONS.pass} PASS` : `${ICONS.fail} FAIL`}
    </div>
    <div class="fairness-badge ${dpd !== null && dpd !== undefined && dpd < 0.05 ? 'fair-pass' : 'fair-fail'}">
      DPD ${dpd !== null && dpd !== undefined ? dpd.toFixed(4) : 'N/A'} ${dpd !== null && dpd !== undefined && dpd < 0.05 ? `${ICONS.pass} PASS` : `${ICONS.fail} FAIL`}
    </div>
    <div class="fairness-badge fair-info">
      Positive class = 0 (Approved) · ${auditAttr} · 95% Wilson CI
    </div>
  `;

  renderFairnessTable("fairness-full-table", "cm-full", full_fair, "full");
  renderFairnessTable("fairness-min-table",  "cm-min",  min_fair,  "min");

  // Balance beam
  renderBalanceBeam(full_fair.eod, full_fair.dpd, full_fair.fair, full_fair.groups || {});

  // CM heat-pulse hover
  requestAnimationFrame(() => attachCmHeatHover());

  const stability = data.stability || {};
  const stab_results = stability.results || [];
  const stabWrap = document.getElementById("stability-table");
  if (stab_results.length) {
    let html = `<table class="audit-table"><thead><tr>
      <th>Applicant</th><th>True Label</th><th>Mean P(Default)</th><th>Std Dev</th>
      <th>Min</th><th>Max</th><th>Stability</th><th>Decision Flipped?</th>
    </tr></thead><tbody>`;
    stab_results.forEach(r => {
      const unstableClass = r.unstable ? "audit-fail" : (r.decision_flipped ? "audit-warn" : "");
      html += `<tr class="${unstableClass}">
        <td class="audit-code">${r.applicant_index}</td>
        <td>${r.true_label === 0 ? `<span class="status-pass">${ICONS.pass} No Default</span>` : `<span class="status-fail">${ICONS.fail} Default</span>`}</td>
        <td>${(r.mean_prob_default * 100).toFixed(1)}%</td>
        <td>${(r.std_prob * 100).toFixed(2)}%</td>
        <td>${(r.min_prob * 100).toFixed(1)}%</td>
        <td>${(r.max_prob * 100).toFixed(1)}%</td>
        <td>${r.unstable ? `<span class="status-warn">${ICONS.warn} Unstable</span>` : `<span class="status-pass">${ICONS.pass} Stable</span>`}</td>
        <td>${r.decision_flipped ? `<span class="status-warn">${ICONS.warn} YES</span>` : `<span class="status-pass">${ICONS.pass} No</span>`}</td>
      </tr>`;
    });
    html += `</tbody></table>`;
    stabWrap.innerHTML = html;
  } else {
    stabWrap.innerHTML = "<p class='no-data'>No stability data available.</p>";
  }

  const img = document.getElementById("shap-img");
  img.src = `${API_BASE}/static/${ds}/shap_summary.png`;
  img.onerror = () => { img.alt = "SHAP plot not available — run ML pipeline first."; };
}

function renderFairnessTable(tableId, cmId, fairData, modelKey) {
  const wrap = document.getElementById(tableId);
  const cmWrap = document.getElementById(cmId);
  const groups = fairData.groups || {};

  if (!Object.keys(groups).length) {
    wrap.innerHTML = "<p class='no-data'>No fairness data available. Run the ML pipeline first.</p>";
    cmWrap.innerHTML = "";
    return;
  }

  let html = `<table class="audit-table"><thead><tr>
    <th>Group</th><th>N</th><th>Approval Rate</th><th>TPR</th><th>TPR 95%CI</th><th>FPR</th>
  </tr></thead><tbody>`;
  Object.entries(groups).forEach(([grp, g]) => {
    html += `<tr>
      <td class="audit-cred">${grp}</td><td>${g.n}</td>
      <td>${(g.approval_rate * 100).toFixed(1)}%</td>
      <td>${(g.tpr * 100).toFixed(1)}%</td>
      <td>[${(g.tpr_ci_95[0]*100).toFixed(1)}%, ${(g.tpr_ci_95[1]*100).toFixed(1)}%]</td>
      <td>${(g.fpr * 100).toFixed(1)}%</td>
    </tr>`;
  });
  html += `</tbody></table>`;

  if (fairData.eod !== null && fairData.eod !== undefined) {
    html += `<div class="fairness-metric">
      Equal Opportunity Diff: <strong>${fairData.eod}</strong> |
      Dem. Parity Diff: <strong>${fairData.dpd}</strong> |
      Verdict: <strong>${fairData.fair ? `<span class="status-pass">${ICONS.pass} FAIR</span>` : `<span class="status-fail">${ICONS.fail} UNFAIR</span>`}</strong>
    </div>`;
  }
  wrap.innerHTML = html;

  let cmHtml = "";
  Object.entries(groups).forEach(([grp, g]) => {
    const cm = g.confusion_matrix || {};
    const tp = cm.true_good_predicted_approved || 0;
    const fn = cm.true_good_predicted_rejected || 0;
    const fp = cm.true_bad_predicted_approved  || 0;
    const tn = cm.true_bad_predicted_rejected  || 0;
    const goodTot = Math.max(1, tp + fn);
    const badTot  = Math.max(1, fp + tn);

    const tpRate = (tp / goodTot) * 100;
    const fnRate = (fn / goodTot) * 100;
    const fpRate = (fp / badTot)  * 100;
    const tnRate = (tn / badTot)  * 100;

    const heatAlpha = r => (0.06 + (r / 100) * 0.24).toFixed(3);
    const modelLabel = modelKey === "full" ? "Full" : "Minimised";

    cmHtml += `<div class="cm-block">
      <div class="cm-title">Confusion Matrix — ${grp}</div>
      <table class="cm-table"><thead><tr><th></th><th>Pred: Approved</th><th>Pred: Rejected</th></tr></thead>
      <tbody>
        <tr>
          <td>True Good</td>
          <td class="cm-tp" style="background:rgba(16,185,129,${heatAlpha(tpRate)})" data-cm-role="tp" data-model="${modelKey}" data-group="${escapeHtmlAttr(grp)}" data-rate="${tpRate.toFixed(1)}" data-info="${escapeHtmlAttr(`${modelLabel} · ${grp} · TP: ${tp.toLocaleString()} (${tpRate.toFixed(1)}% of True Good)`)}">${tp.toLocaleString()}</td>
          <td class="cm-fn" style="background:rgba(244,63,94,${heatAlpha(fnRate)})" data-cm-role="fn" data-model="${modelKey}" data-group="${escapeHtmlAttr(grp)}" data-rate="${fnRate.toFixed(1)}" data-info="${escapeHtmlAttr(`${modelLabel} · ${grp} · FN: ${fn.toLocaleString()} (${fnRate.toFixed(1)}% of True Good)`)}">${fn.toLocaleString()}</td>
        </tr>
        <tr>
          <td>True Bad</td>
          <td class="cm-fp" style="background:rgba(244,63,94,${heatAlpha(fpRate)})" data-cm-role="fp" data-model="${modelKey}" data-group="${escapeHtmlAttr(grp)}" data-rate="${fpRate.toFixed(1)}" data-info="${escapeHtmlAttr(`${modelLabel} · ${grp} · FP: ${fp.toLocaleString()} (${fpRate.toFixed(1)}% of True Bad)`)}">${fp.toLocaleString()}</td>
          <td class="cm-tn" style="background:rgba(16,185,129,${heatAlpha(tnRate)})" data-cm-role="tn" data-model="${modelKey}" data-group="${escapeHtmlAttr(grp)}" data-rate="${tnRate.toFixed(1)}" data-info="${escapeHtmlAttr(`${modelLabel} · ${grp} · TN: ${tn.toLocaleString()} (${tnRate.toFixed(1)}% of True Bad)`)}">${tn.toLocaleString()}</td>
        </tr>
      </tbody></table>
    </div>`;
  });
  cmWrap.innerHTML = cmHtml;
}

// ── Utilities ──────────────────────────────────────────────────────────────
function truncate(str, len) {
  return str.length > len ? str.slice(0, len - 1) + "..." : str;
}
