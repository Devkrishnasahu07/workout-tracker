/*
 * FitAI Local — full client-side application logic
 * Vanilla JS only. All fetch() calls hit this app's own Flask backend.
 * 100% offline — no external APIs, CDNs, or analytics.
 */

"use strict";

/* ================================================================
   CONSTANTS & GLOBAL STATE
   ================================================================ */

const CIRCUMFERENCE = 2 * Math.PI * 32; // SVG ring (r=32)

// MediaPipe Pose 33-point connections
const POSE_CONNECTIONS = [
  [0,1],[1,2],[2,3],[3,7],[0,4],[4,5],[5,6],[6,8],[9,10],
  [11,12],[11,23],[12,24],[23,24],
  [11,13],[13,15],[15,17],[15,19],[15,21],[17,19],
  [12,14],[14,16],[16,18],[16,20],[16,22],[18,20],
  [23,25],[25,27],[27,29],[27,31],[29,31],
  [24,26],[26,28],[28,30],[28,32],[30,32],
];

let currentUser     = null; // { id, name, email, fitness_goal, daily_rep_target, weight_kg, stats }
let activeTab       = "dashboard";
let allSessions     = [];   // cached history rows
let historyFilter   = "all";

// Live workout state
let mediaStream     = null;
let pollTimer       = null;
let isSendingFrame  = false;
let currentRepCount = 0;
let voiceCoachEnabled = true;
let lastSpokenWarning = "";
let lastSpokenWarningTime = 0;
let lastSpokenPlankTen = 0;
let countdownTimer  = null;

// Form guidance & camera setup tips per calisthenics exercise
const EXERCISE_TIPS = {
  squat: {
    angles: "Knee < 95° at depth, > 160° standing | Keep chest upright",
    camera: "Side-on view at hip height, full body visible from head to feet",
  },
  pushup: {
    angles: "Elbow < 90° at bottom, > 155° at lockout | Maintain plank line",
    camera: "Side view at chest level, head-to-heel in frame",
  },
  pullup: {
    angles: "Elbow < 70° chin over bar, > 155° dead-hang | Wrists above shoulders",
    camera: "Front or 45° angle showing bar, shoulders, and full upper body",
  },
  lunge: {
    angles: "Front knee < 95° at bottom, > 160° standing | Torso vertical",
    camera: "Side-on view at hip height, full stride visible",
  },
  plank: {
    angles: "Shoulder-hip-ankle line 165°–180° | Do not sag or pike hips",
    camera: "Side view at mat height, complete body line visible",
  },
  jumping_jacks: {
    angles: "Arms overhead > 145°, arms at sides < 40° | Coordinated bounce",
    camera: "Direct front view, 3–4 meters back to capture full arm span",
  },
};

function updateExerciseTips(exercise) {
  const exKey = (exercise || "squat").toLowerCase().replace(/-/g, "_").replace(/ /g, "_");
  const tip = EXERCISE_TIPS[exKey] || EXERCISE_TIPS.squat;
  const tipAngles = el("tip-angles");
  const tipCamera = el("tip-camera");
  if (tipAngles) tipAngles.textContent = tip.angles;
  if (tipCamera) tipCamera.textContent = tip.camera;
}

const captureCanvas = document.createElement("canvas");
const captureCtx    = captureCanvas.getContext("2d");

/* ================================================================
   ELEMENT REFS (DOM ready guaranteed by DOMContentLoaded)
   ================================================================ */

function el(id) { return document.getElementById(id); }

/* ================================================================
   ODOMETER ROLLING NUMBER COMPONENT
   ================================================================ */

function renderRollingNumber(containerEl, value, forceRoll = false) {
  if (!containerEl) return;
  const str = String(value == null ? "—" : value);
  let wrap = containerEl.querySelector(".odometer-wrap");
  const existingVal = wrap ? wrap.dataset.value : null;

  const currentDigits = wrap ? wrap.querySelectorAll(".odometer-digit").length : 0;
  const currentSymbols = wrap ? wrap.querySelectorAll(".odometer-symbol").length : 0;
  let targetDigits = 0;
  let targetSymbols = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch >= "0" && ch <= "9") targetDigits++;
    else targetSymbols++;
  }

  const needsRebuild = !wrap || existingVal == null ||
                       existingVal.length !== str.length ||
                       currentDigits !== targetDigits ||
                       currentSymbols !== targetSymbols;

  if (needsRebuild) {
    containerEl.innerHTML = "";
    wrap = document.createElement("span");
    wrap.className = "odometer-wrap";
    wrap.dataset.value = str;

    const chars = str.split("");
    chars.forEach(ch => {
      if (ch >= "0" && ch <= "9") {
        const col = document.createElement("span");
        col.className = "odometer-digit";
        const ribbon = document.createElement("span");
        ribbon.className = "odometer-ribbon";
        for (let i = 0; i <= 9; i++) {
          const s = document.createElement("span");
          s.textContent = String(i);
          ribbon.appendChild(s);
        }
        ribbon.style.transform = "translateY(0%)";
        col.appendChild(ribbon);
        wrap.appendChild(col);
      } else {
        const sym = document.createElement("span");
        sym.className = "odometer-symbol";
        sym.textContent = ch;
        wrap.appendChild(sym);
      }
    });

    containerEl.appendChild(wrap);
    void wrap.offsetHeight;
    requestAnimationFrame(() => updateRibbonTransforms(wrap, str));
  } else {
    wrap.dataset.value = str;
    if (forceRoll) {
      const digits = wrap.querySelectorAll(".odometer-digit");
      digits.forEach(col => {
        const ribbon = col.querySelector(".odometer-ribbon");
        if (ribbon) {
          ribbon.style.transition = "none";
          ribbon.style.transform = "translateY(0%)";
          void ribbon.offsetHeight;
          ribbon.style.transition = "";
        }
      });
      requestAnimationFrame(() => updateRibbonTransforms(wrap, str));
    } else {
      updateRibbonTransforms(wrap, str);
    }
  }
}

function updateRibbonTransforms(wrap, str) {
  if (!wrap) return;
  const chars = str.split("");
  let digitIndex = 0;
  let symIndex = 0;
  const digits = wrap.querySelectorAll(".odometer-digit");
  const symbols = wrap.querySelectorAll(".odometer-symbol");

  chars.forEach(ch => {
    if (ch >= "0" && ch <= "9") {
      const digit = parseInt(ch, 10);
      const col = digits[digitIndex++];
      if (col) {
        const ribbon = col.querySelector(".odometer-ribbon");
        if (ribbon) ribbon.style.transform = `translateY(-${digit * 10}%)`;
      }
    } else {
      const sym = symbols[symIndex++];
      if (sym) sym.textContent = ch;
    }
  });
}

/* ================================================================
   AMBIENT FORM AURA CONTROLLER
   ================================================================ */

function setAmbientAura(state) {
  const aura = el("ambient-aura");
  if (!aura) return;
  aura.classList.remove("aura-countdown", "aura-good", "aura-warn", "aura-error");
  if (state === "countdown") aura.classList.add("aura-countdown");
  else if (state === "good") aura.classList.add("aura-good");
  else if (state === "warn") aura.classList.add("aura-warn");
  else if (state === "error") aura.classList.add("aura-error");
}

/* ================================================================
   SIDEBAR SLIDING ACTIVE PILL
   ================================================================ */

function positionSidebarPill() {
  const pill = el("sidebar-nav-pill");
  if (!pill) return;
  const activeBtn = document.querySelector(".sidebar-nav .nav-item.active");
  if (!activeBtn) {
    pill.style.opacity = "0";
    return;
  }
  pill.style.transform = `translateY(${activeBtn.offsetTop}px)`;
  pill.style.height = `${activeBtn.offsetHeight}px`;
  pill.style.opacity = "1";
}
const updateSidebarNavPill = positionSidebarPill;

/* ================================================================
   MOUSE-TRACKING SPOTLIGHT & 3D TILT HOVER PHYSICS
   ================================================================ */

function initTiltPhysics() {
  const cards = document.querySelectorAll(".kpi-card, .exercise-card");
  if (!cards || !cards.length) return;
  cards.forEach(card => {
    if (!card || card.dataset.tiltAttached) return;
    card.dataset.tiltAttached = "true";

    card.addEventListener("mousemove", (e) => {
      const rect = card.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) return;
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      card.style.setProperty("--mouse-x", `${x.toFixed(1)}px`);
      card.style.setProperty("--mouse-y", `${y.toFixed(1)}px`);

      const centerX = rect.width / 2;
      const centerY = rect.height / 2;
      const rotateX = ((centerY - y) / centerY) * 6;
      const rotateY = ((x - centerX) / centerX) * 6;
      card.style.transform = `perspective(700px) rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg) translateY(-2px)`;
    });

    card.addEventListener("mouseleave", () => {
      card.style.transform = "perspective(700px) rotateX(0deg) rotateY(0deg) translateY(0)";
    });
  });
}
const initCardTiltPhysics = initTiltPhysics;

/* ================================================================
   LIVE RANGE-OF-MOTION (ROM) DEPTH GAUGE
   ================================================================ */

function updateRomDepthMeter(data) {
  const meter = el("rom-depth-meter");
  const fill = el("rom-meter-fill");
  const badge = el("rom-meter-badge");
  const feedback = el("rom-meter-feedback");
  const title = el("rom-meter-title");
  if (!meter || !fill || !badge || !feedback) return;

  if (!data || typeof data.angle !== "number") {
    fill.style.height = "0%";
    badge.textContent = "0%";
    feedback.textContent = "READY";
    meter.classList.remove("depth-hit");
    return;
  }

  const ex = (el("exercise-select") ? el("exercise-select").value : "squat").toLowerCase();
  let upT = 160, dnT = 95;
  let label = "DEPTH";
  let ratio = 0;

  if (ex.includes("pushup") || ex.includes("push_up")) {
    upT = 155; dnT = 90;
    label = "DEPTH";
    const range = Math.max(1, upT - dnT);
    ratio = (upT - data.angle) / range;
  } else if (ex.includes("pullup") || ex.includes("pull_up")) {
    upT = 155; dnT = 70;
    label = "CHIN";
    const range = Math.max(1, upT - dnT);
    ratio = (upT - data.angle) / range;
  } else if (ex.includes("lunge")) {
    upT = 160; dnT = 95;
    label = "DEPTH";
    const range = Math.max(1, upT - dnT);
    ratio = (upT - data.angle) / range;
  } else if (ex.includes("plank")) {
    label = "HOLD";
    ratio = data.angle >= 165 ? 1.0 : Math.max(0, (data.angle - 140) / 25);
  } else if (ex.includes("jack") || ex.includes("jumping")) {
    label = "EXT";
    ratio = (data.angle - 40) / (145 - 40);
  } else {
    upT = 160; dnT = 95;
    label = "DEPTH";
    const range = Math.max(1, upT - dnT);
    ratio = (upT - data.angle) / range;
  }

  if (title) title.textContent = label;
  const clamped = Math.max(0, Math.min(1.2, ratio));
  const pct = Math.round(clamped * 100);

  fill.style.height = `${Math.min(100, pct)}%`;
  badge.textContent = `${pct}%`;

  if (clamped >= 1.0) {
    meter.classList.add("depth-hit");
    feedback.textContent = "VALID DEPTH";
  } else if (clamped >= 0.75) {
    meter.classList.remove("depth-hit");
    feedback.textContent = "GOING DEEP";
  } else if (clamped >= 0.25) {
    meter.classList.remove("depth-hit");
    feedback.textContent = "IN MOTION";
  } else {
    meter.classList.remove("depth-hit");
    feedback.textContent = "READY";
  }
}

/* ================================================================
   HTML5 CANVAS REP CELEBRATION & SHOCKWAVE PHYSICS
   ================================================================ */

let celebrationCanvas = null;
let celebrationCtx    = null;
let celebrationParticles = [];
let celebrationAnimId = null;

function initCelebrationCanvas() {
  celebrationCanvas = el("rep-celebration-canvas");
  if (!celebrationCanvas) return;
  celebrationCtx = celebrationCanvas.getContext("2d");
  resizeCelebrationCanvas();
}

function resizeCelebrationCanvas() {
  celebrationCanvas = el("rep-celebration-canvas");
  if (!celebrationCanvas) return;
  const rect = celebrationCanvas.getBoundingClientRect();
  celebrationCanvas.width  = (rect && rect.width) ? rect.width : 180;
  celebrationCanvas.height = (rect && rect.height) ? rect.height : 180;
}

function triggerCelebrationParticles(isGoal = false) {
  if (!celebrationCanvas) initCelebrationCanvas();
  if (!celebrationCanvas || !celebrationCtx) return;
  resizeCelebrationCanvas();

  const shockwave = el("rep-shockwave");
  if (shockwave) {
    shockwave.classList.remove("active", "goal-hit");
    void shockwave.offsetWidth;
    shockwave.classList.add("active");
    if (isGoal) shockwave.classList.add("goal-hit");
  }

  const count = isGoal ? 65 : 28;
  const cx = celebrationCanvas.width / 2;
  const cy = celebrationCanvas.height / 2;
  const palette = isGoal
    ? ["#fbbf24", "#f59e0b", "#10b981", "#38bdf8", "#ec4899", "#ffffff"]
    : ["#10b981", "#34d399", "#06b6d4", "#f59e0b", "#ffffff"];

  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = (isGoal ? 4.5 : 2.5) + Math.random() * (isGoal ? 5.5 : 3.5);
    celebrationParticles.push({
      x: cx,
      y: cy,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - (isGoal ? 2 : 1),
      color: palette[Math.floor(Math.random() * palette.length)],
      radius: (isGoal ? 2.5 : 2.0) + Math.random() * 2.5,
      alpha: 1.0,
      decay: 0.02 + Math.random() * 0.02,
      gravity: 0.18,
      rotation: Math.random() * Math.PI * 2,
      vRot: (Math.random() - 0.5) * 0.2,
      isStar: isGoal && Math.random() > 0.6,
    });
  }

  if (!celebrationAnimId) {
    celebrationAnimId = requestAnimationFrame(updateCelebrationParticles);
  }
}

function updateCelebrationParticles() {
  if (!celebrationCtx || !celebrationCanvas) return;
  celebrationCtx.clearRect(0, 0, celebrationCanvas.width, celebrationCanvas.height);

  for (let i = celebrationParticles.length - 1; i >= 0; i--) {
    const p = celebrationParticles[i];
    p.x += p.vx;
    p.y += p.vy;
    p.vy += p.gravity;
    p.vx *= 0.98;
    p.alpha -= p.decay;
    p.rotation += p.vRot;

    if (p.alpha <= 0) {
      celebrationParticles.splice(i, 1);
      continue;
    }

    celebrationCtx.save();
    celebrationCtx.globalAlpha = Math.max(0, p.alpha);
    celebrationCtx.translate(p.x, p.y);
    celebrationCtx.rotate(p.rotation);
    celebrationCtx.fillStyle = p.color;

    if (p.isStar) {
      celebrationCtx.beginPath();
      for (let s = 0; s < 5; s++) {
        celebrationCtx.lineTo(Math.cos((18 + s * 72) * Math.PI / 180) * p.radius * 1.5,
                             -Math.sin((18 + s * 72) * Math.PI / 180) * p.radius * 1.5);
        celebrationCtx.lineTo(Math.cos((54 + s * 72) * Math.PI / 180) * (p.radius * 0.6),
                             -Math.sin((54 + s * 72) * Math.PI / 180) * (p.radius * 0.6));
      }
      celebrationCtx.closePath();
      celebrationCtx.fill();
    } else {
      celebrationCtx.beginPath();
      celebrationCtx.arc(0, 0, p.radius, 0, Math.PI * 2);
      celebrationCtx.fill();
    }
    celebrationCtx.restore();
  }

  if (celebrationParticles.length > 0) {
    celebrationAnimId = requestAnimationFrame(updateCelebrationParticles);
  } else {
    celebrationAnimId = null;
    celebrationCtx.clearRect(0, 0, celebrationCanvas.width, celebrationCanvas.height);
  }
}

/* ================================================================
   28-DAY WORKOUT CONSISTENCY HEATMAP & MUSCLE FOCUS BREAKDOWN
   ================================================================ */

function renderHeatmap(sessions = []) {
  const grid = el("heatmap-grid");
  const summary = el("heatmap-summary");
  const caption = el("heatmap-tooltip-caption");
  if (!grid) return;

  grid.innerHTML = "";

  const dateMap = {};
  (sessions || []).forEach(s => {
    const dStr = (s.date || "").split(" ")[0];
    if (!dStr) return;
    if (!dateMap[dStr]) dateMap[dStr] = { reps: 0, count: 0, exercises: new Set() };
    dateMap[dStr].reps += (s.reps || 0);
    dateMap[dStr].count += 1;
    if (s.exercise) dateMap[dStr].exercises.add(formatExerciseName(s.exercise));
  });

  const today = new Date();
  let activeDays = 0;

  for (let i = 27; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const dateKey = `${yyyy}-${mm}-${dd}`;
    const dayLabel = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

    const info = dateMap[dateKey] || { reps: 0, count: 0, exercises: new Set() };
    const reps = info.reps;
    if (reps > 0) activeDays++;

    let lvl = "lvl-0";
    if (reps > 60) lvl = "lvl-4";
    else if (reps > 35) lvl = "lvl-3";
    else if (reps > 15) lvl = "lvl-2";
    else if (reps > 0)  lvl = "lvl-1";

    const exList = Array.from(info.exercises).slice(0, 2).join(", ");
    const exText = exList ? ` (${exList})` : "";
    const tooltip = `${dayLabel}: ${reps} reps${exText}`;

    const cell = document.createElement("div");
    cell.className = `heatmap-cell ${lvl}`;
    cell.setAttribute("title", tooltip);
    cell.setAttribute("aria-label", tooltip);

    cell.addEventListener("mouseenter", () => {
      if (caption) caption.textContent = `${dayLabel} — ${reps} reps${exText}`;
    });
    cell.addEventListener("mouseleave", () => {
      if (caption) caption.textContent = "Hover over any day to inspect reps";
    });

    grid.appendChild(cell);
  }

  if (summary) {
    summary.innerHTML = `Active days: <strong>${activeDays} / 28</strong>`;
  }
}

function renderMuscleFocus(sessions = []) {
  const container = el("muscle-bars-list");
  const badge = el("muscle-primary-badge");
  if (!container) return;

  const categories = {
    lower:  { name: "Lower Body", icon: "🦵", reps: 0, fillClass: "fill-lower", desc: "Squats, Lunges" },
    push:   { name: "Push Strength", icon: "💪", reps: 0, fillClass: "fill-push", desc: "Push-ups" },
    pull:   { name: "Pull Strength", icon: "🧗", reps: 0, fillClass: "fill-pull", desc: "Pull-ups" },
    core:   { name: "Core & Stability", icon: "⏱️", reps: 0, fillClass: "fill-core", desc: "Planks" },
    cardio: { name: "Cardio & Stamina", icon: "⭐", reps: 0, fillClass: "fill-cardio", desc: "Jumping Jacks" },
  };

  (sessions || []).forEach(s => {
    const ex = (s.exercise || "").toLowerCase();
    const reps = s.reps || 0;
    if (ex.includes("squat") || ex.includes("lunge")) {
      categories.lower.reps += reps;
    } else if (ex.includes("pushup") || ex.includes("push_up")) {
      categories.push.reps += reps;
    } else if (ex.includes("pullup") || ex.includes("pull_up")) {
      categories.pull.reps += reps;
    } else if (ex.includes("plank")) {
      categories.core.reps += reps;
    } else if (ex.includes("jack") || ex.includes("jumping")) {
      categories.cardio.reps += reps;
    }
  });

  const totalReps = Object.values(categories).reduce((sum, c) => sum + c.reps, 0);

  let primaryCat = "Full Body";
  let maxReps = 0;
  Object.values(categories).forEach(c => {
    if (c.reps > maxReps) {
      maxReps = c.reps;
      primaryCat = c.name;
    }
  });

  if (badge) {
    badge.textContent = totalReps > 0 ? primaryCat : "Full Body";
  }

  container.innerHTML = "";
  Object.values(categories).forEach(c => {
    const pct = totalReps > 0 ? Math.round((c.reps / totalReps) * 100) : 0;
    const row = document.createElement("div");
    row.className = "muscle-bar-row";
    row.innerHTML = `
      <div class="muscle-bar-header">
        <span class="muscle-bar-name"><span>${c.icon}</span> ${c.name}</span>
        <span class="muscle-bar-reps">${c.reps} reps (${pct}%)</span>
      </div>
      <div class="muscle-bar-track">
        <div class="muscle-bar-fill ${c.fillClass}" style="width: 0%"></div>
      </div>
    `;
    container.appendChild(row);

    requestAnimationFrame(() => {
      const fillEl = row.querySelector(".muscle-bar-fill");
      if (fillEl) fillEl.style.width = `${pct}%`;
    });
  });
}

/* ================================================================
   BOOTSTRAP
   ================================================================ */

document.addEventListener("DOMContentLoaded", async () => {
  try { initTheme(); } catch (err) { console.warn("Theme init error:", err); }
  try {
    attachAuthHandlers();
    attachNavHandlers();
    attachSidebarHandlers();
    attachStudioHandlers();
    attachHistoryHandlers();
    attachProfileHandlers();
  } catch (err) {
    console.warn("Handler attachment error:", err);
  }

  try {
    initTiltPhysics();
    initCelebrationCanvas();
    positionSidebarPill();
  } catch (err) {
    console.warn("Visual subsystem init error:", err);
  }

  window.addEventListener("resize", () => {
    try { positionSidebarPill(); } catch (e) {}
    try { resizeCelebrationCanvas(); } catch (e) {}
  });

  // Try restoring session from server with full fallback
  try {
    const res = await fetch("/api/me");
    if (res.ok) {
      const data = await res.json();
      if (data && data.id) {
        onLoginSuccess(data);
      } else {
        showAuthScreen();
      }
    } else {
      showAuthScreen();
    }
  } catch (err) {
    showAuthScreen();
  }
});

/* ================================================================
   DAY / NIGHT THEME
   ================================================================ */

function initTheme() {
  let theme = "dark";
  try {
    const saved = localStorage.getItem("fitai_theme");
    if (saved === "light" || saved === "dark") {
      theme = saved;
    }
  } catch {}

  applyTheme(theme, false);

  const toggleAuth = el("auth-theme-toggle");
  if (toggleAuth) {
    toggleAuth.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") || "dark";
      applyTheme(current === "light" ? "dark" : "light", true);
    });
  }

  const toggleApp = el("app-theme-toggle");
  if (toggleApp) {
    toggleApp.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") || "dark";
      applyTheme(current === "light" ? "dark" : "light", true);
    });
  }
}

function applyTheme(theme, save = true) {
  document.documentElement.setAttribute("data-theme", theme);
  if (save) {
    try {
      localStorage.setItem("fitai_theme", theme);
    } catch {}
  }

  const isLight = theme === "light";
  const icon = isLight ? "☀️" : "🌙";
  const text = isLight ? "Day Mode" : "Night Mode";
  const title = isLight ? "Switch to Night Mode" : "Switch to Day Mode";

  document.querySelectorAll(".theme-toggle-btn").forEach(btn => {
    btn.setAttribute("title", title);
    btn.setAttribute("aria-label", title);
    const iconEl = btn.querySelector(".theme-toggle-icon");
    const textEl = btn.querySelector(".theme-toggle-text");
    if (iconEl) iconEl.textContent = icon;
    if (textEl) textEl.textContent = text;
  });

  // Re-render SVG charts so colors, gridlines, and text adapt to Day / Night
  if (currentUser && currentUser.stats && currentUser.stats.seven_days) {
    renderDashChart(currentUser.stats.seven_days);
  }
  if (allSessions && allSessions.length) {
    renderFilteredHistory();
    renderHeatmap(allSessions);
    renderMuscleFocus(allSessions);
  }
  updateSidebarNavPill();
}

/* ================================================================
   BMI & HEALTH METRICS HELPER
   ================================================================ */

function getBmiInfo(weightKg, heightCm) {
  const w = parseFloat(weightKg);
  const h = parseFloat(heightCm);
  if (!w || !h || w <= 0 || h <= 0) {
    return { bmi: "—", category: "Unknown", cssClass: "bmi-normal", desc: "Enter height & weight" };
  }
  const hM = h / 100.0;
  const bmiVal = Math.round((w / (hM * hM)) * 10) / 10;
  let category = "Normal";
  let cssClass = "bmi-normal";
  let desc = "Healthy weight range";

  if (bmiVal < 18.5) {
    category = "Underweight";
    cssClass = "bmi-underweight";
    desc = "Below standard weight range";
  } else if (bmiVal < 25.0) {
    category = "Normal";
    cssClass = "bmi-normal";
    desc = "Healthy weight range";
  } else if (bmiVal < 30.0) {
    category = "Overweight";
    cssClass = "bmi-overweight";
    desc = "Above standard weight range";
  } else {
    category = "Obese";
    cssClass = "bmi-obese";
    desc = "Significantly above standard range";
  }

  return { bmi: bmiVal.toFixed(1), category, cssClass, desc };
}

/* ================================================================
   AUTH
   ================================================================ */

function showAuthScreen() {
  const auth = el("auth-view") || el("auth-screen");
  if (auth) auth.classList.remove("hidden");
  const shell = el("app-shell");
  if (shell) shell.classList.add("hidden");
}

function showAppShell() {
  const auth = el("auth-view") || el("auth-screen");
  if (auth) auth.classList.add("hidden");
  const shell = el("app-shell");
  if (shell) shell.classList.remove("hidden");
  positionSidebarPill();
}

function updateRegisterBmiPreview() {
  const wEl = el("reg-weight");
  const hEl = el("reg-height");
  if (!wEl || !hEl) return;
  const w = parseFloat(wEl.value) || 65;
  const h = parseFloat(hEl.value) || 175;
  const info = getBmiInfo(w, h);

  const valEl = el("reg-bmi-val");
  const badgeEl = el("reg-bmi-badge");
  const descEl = el("reg-bmi-desc");
  if (valEl) valEl.textContent = info.bmi;
  if (badgeEl) {
    badgeEl.textContent = info.category;
    badgeEl.className = `bmi-category-badge ${info.cssClass}`;
  }
  if (descEl) descEl.textContent = info.desc;
}

function attachAuthHandlers() {
  // Tab switching
  document.querySelectorAll(".auth-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".auth-tab").forEach(t => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      tab.classList.add("active");
      tab.setAttribute("aria-selected", "true");
      const target = tab.dataset.tab;
      el("login-form").classList.toggle("hidden",    target !== "login");
      el("register-form").classList.toggle("hidden", target !== "register");

      const authCard = document.querySelector(".auth-card");
      if (authCard) {
        authCard.classList.toggle("auth-register-active", target === "register");
      }
      if (target === "register") {
        updateRegisterBmiPreview();
      }
    });
  });

  // Live BMI preview updates in register form
  const regW = el("reg-weight");
  const regH = el("reg-height");
  if (regW) regW.addEventListener("input", updateRegisterBmiPreview);
  if (regH) regH.addEventListener("input", updateRegisterBmiPreview);

  // Login form
  const loginForm = el("login-form");
  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const emailInput = el("login-email");
      const passInput  = el("login-password");
      const email    = emailInput ? emailInput.value.trim() : "";
      const password = passInput ? passInput.value : "";
      await doLogin(email, password);
    });
  }

  // Demo login
  const demoBtn = el("demo-login-btn");
  if (demoBtn) {
    demoBtn.addEventListener("click", () => {
      doLogin("demo@fitai.local", "demo123");
    });
  }

  // Register form
  const regForm = el("register-form");
  if (regForm) {
    regForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const nameEl   = el("reg-name");
      const emailEl  = el("reg-email");
      const passEl   = el("reg-password");
      const goalEl   = el("reg-goal");
      const repsEl   = el("reg-reps");
      const weightEl = el("reg-weight");
      const heightEl = el("reg-height");

      const payload = {
        name:             nameEl ? nameEl.value.trim() : "",
        email:            emailEl ? emailEl.value.trim() : "",
        password:         passEl ? passEl.value : "",
        fitness_goal:     goalEl ? goalEl.value : "General Fitness",
        daily_rep_target: repsEl ? (parseInt(repsEl.value, 10) || 50) : 50,
        weight_kg:        weightEl ? (parseFloat(weightEl.value) || 65.0) : 65.0,
        height_cm:        heightEl ? (parseFloat(heightEl.value) || 175.0) : 175.0,
      };
      await doRegister(payload);
    });
  }
}

async function doLogin(email, password) {
  hideAuthError("login-error");
  try {
    const res  = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      showAuthError("login-error", data.error || "Login failed");
      return;
    }
    // Fetch full /api/me (includes stats)
    const meRes  = await fetch("/api/me");
    const meData = await meRes.json();
    onLoginSuccess(meData);
  } catch {
    showAuthError("login-error", "Could not connect to server");
  }
}

async function doRegister(payload) {
  hideAuthError("register-error");
  try {
    const res  = await fetch("/api/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      showAuthError("register-error", data.error || "Registration failed");
      return;
    }
    const meRes  = await fetch("/api/me");
    const meData = await meRes.json();
    onLoginSuccess(meData);
  } catch {
    showAuthError("register-error", "Could not connect to server");
  }
}

function showAuthError(elId, msg) {
  const e = el(elId);
  e.textContent = msg;
  e.classList.remove("hidden");
}

function hideAuthError(elId) {
  const e = el(elId);
  e.textContent = "";
  e.classList.add("hidden");
}

function onLoginSuccess(userData) {
  currentUser = userData;
  showAppShell();
  populateSidebar(userData);
  switchTab("dashboard");
  updateSidebarNavPill();
  initCardTiltPhysics();
  initCelebrationCanvas();
  refreshDashboard();
  loadHistory();
  populateProfileForm(userData);
}

/* ================================================================
   SIDEBAR
   ================================================================ */

function populateSidebar(user) {
  if (!user) return;
  const nameEl = el("sidebar-name");
  if (nameEl) nameEl.textContent = user.name || "—";
  const goalEl = el("sidebar-goal");
  if (goalEl) goalEl.textContent = user.fitness_goal || "—";
  const avatarEl = el("sidebar-avatar");
  if (avatarEl) avatarEl.textContent = (user.name || "?").charAt(0).toUpperCase();
  updateGoalBar(user.stats ? user.stats.today_reps : 0, user.daily_rep_target || 50);
}

function updateGoalBar(todayReps, target) {
  const pct = target > 0 ? Math.min(100, Math.round((todayReps / target) * 100)) : 0;
  const fill = el("goal-bar-fill");
  if (fill) fill.style.width = `${pct}%`;
  const pctEl = el("goal-bar-pct");
  if (pctEl) pctEl.textContent  = `${todayReps} / ${target} reps`;
}

function attachSidebarHandlers() {
  const logoutBtn = el("logout-btn");
  if (logoutBtn) {
    logoutBtn.addEventListener("click", async () => {
      try {
        await fetch("/api/logout", { method: "POST" });
      } catch {}
      currentUser = null;
      allSessions = [];
      if (mediaStream) stopSession();
      showAuthScreen();
    });
  }
}

/* ================================================================
   NAVIGATION / TAB SWITCHING
   ================================================================ */

function attachNavHandlers() {
  document.querySelectorAll(".nav-item").forEach(btn => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  const quickBtn = el("quick-workout-btn");
  if (quickBtn) {
    quickBtn.addEventListener("click", () => switchTab("studio"));
  }
}

function switchTab(tabId) {
  activeTab = tabId;

  document.querySelectorAll(".nav-item").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === tabId);
  });

  document.querySelectorAll(".tab-content").forEach(section => {
    section.classList.toggle("active", section.id === `tab-${tabId}`);
  });

  updateSidebarNavPill();
  initCardTiltPhysics();

  if (tabId === "dashboard") {
    if (currentUser) populateDashboard(currentUser, true);
    refreshDashboard();
  }
  if (tabId === "history")   renderFilteredHistory();
}

/* ================================================================
   DASHBOARD
   ================================================================ */

async function refreshDashboard() {
  try {
    const res  = await fetch("/api/me");
    if (!res.ok) return;
    const data = await res.json();
    currentUser = data;
    populateDashboard(data);
    updateGoalBar(data.stats.today_reps, data.daily_rep_target);
  } catch {/* offline resilience */}
}

function populateDashboard(user, forceRoll = false) {
  const stats = user.stats || {};

  // Welcome greeting
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const welcomeEl = el("dash-welcome");
  if (welcomeEl) {
    welcomeEl.textContent = `${greeting}, ${(user.name || "").split(" ")[0]}! 👋`;
  }

  // Health metric: BMI badge in header
  const userW = user.weight_kg || 65;
  const userH = user.height_cm || 175;
  const bmiInfo = getBmiInfo(userW, userH);
  const bmiValEl = el("dash-bmi-val");
  const bmiCatEl = el("dash-bmi-cat");
  if (bmiValEl) bmiValEl.textContent = bmiInfo.bmi;
  if (bmiCatEl) {
    bmiCatEl.textContent = bmiInfo.category;
    bmiCatEl.className   = `bmi-category-badge ${bmiInfo.cssClass}`;
  }

  // KPI: Today's reps ring
  const todayReps = stats.today_reps || 0;
  const target    = user.daily_rep_target || 50;
  const ringPct   = Math.min(1, todayReps / target);
  const filled    = ringPct * CIRCUMFERENCE;
  renderRollingNumber(el("kpi-today-reps"), todayReps, forceRoll);
  const targetLabel = el("kpi-target-label");
  if (targetLabel) targetLabel.textContent = `/ ${target}`;
  const repsSub = el("kpi-reps-sub");
  if (repsSub) repsSub.textContent = `${Math.round(ringPct * 100)}% of daily goal`;
  const ringFill = el("ring-fill");
  if (ringFill) ringFill.setAttribute("stroke-dasharray", `${filled.toFixed(1)} ${CIRCUMFERENCE.toFixed(1)}`);

  // KPI cards
  renderRollingNumber(el("kpi-streak"), stats.streak || 0, forceRoll);
  renderRollingNumber(el("kpi-accuracy"), stats.avg_accuracy != null ? stats.avg_accuracy : "—", forceRoll);
  renderRollingNumber(el("kpi-calories"), stats.est_calories || 0, forceRoll);

  // 7-day chart
  if (stats.seven_days) {
    renderDashChart(stats.seven_days);
  }

  // 28-day consistency heatmap & muscle focus
  renderHeatmap(allSessions);
  renderMuscleFocus(allSessions);

  // Personal records
  const pb = stats.personal_bests || {};
  if (el("pr-squat"))  el("pr-squat").textContent  = pb.squat ? `${pb.squat} reps` : "— reps";
  if (el("pr-pushup")) el("pr-pushup").textContent = (pb.pushup || pb.push_up) ? `${pb.pushup || pb.push_up} reps` : "— reps";
  if (el("pr-pullup")) el("pr-pullup").textContent = (pb.pullup || pb.pull_up) ? `${pb.pullup || pb.pull_up} reps` : "— reps";
  if (el("pr-lunge"))  el("pr-lunge").textContent  = pb.lunge ? `${pb.lunge} reps` : "— reps";
  if (el("pr-plank"))  el("pr-plank").textContent  = (pb.plank || pb.plank_hold) ? `${pb.plank || pb.plank_hold} s` : "— s";
  if (el("pr-jacks"))  el("pr-jacks").textContent  = (pb.jumping_jacks || pb.jumping_jack || pb.jacks) ? `${pb.jumping_jacks || pb.jumping_jack || pb.jacks} reps` : "— reps";
}

function renderDashChart(sevenDays) {
  const container = el("dash-chart-container");
  if (!container) return;

  const totalWeekReps = (sevenDays || []).reduce((sum, d) => sum + (d.reps || 0), 0);
  if (!sevenDays || !sevenDays.length || totalWeekReps === 0) {
    container.innerHTML = `
      <div class="dash-chart-empty">
        <span class="dash-chart-empty-icon">📊</span>
        <span class="dash-chart-empty-msg">No activity logged this week — click <a href="#" id="dash-quick-start" class="dash-chart-empty-link">Start Quick Workout</a> to begin</span>
      </div>
    `;
    const quickStart = el("dash-quick-start");
    if (quickStart) {
      quickStart.addEventListener("click", (e) => {
        e.preventDefault();
        switchTab("studio");
      });
    }
    return;
  }

  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  const gridLineCol = isLight ? "rgba(15, 23, 42, 0.1)" : "rgba(255,255,255,0.07)";
  const gridLineMid = isLight ? "rgba(15, 23, 42, 0.06)" : "rgba(255,255,255,0.05)";
  const gridBaseCol = isLight ? "rgba(15, 23, 42, 0.2)" : "rgba(255,255,255,0.15)";
  const axisTextCol = isLight ? "#475569" : "#8993a4";
  const dayTextCol  = isLight ? "#1e293b" : "#8993a4";
  const repTextCol  = isLight ? "#1d4ed8" : "#93c5fd";

  const W = 600, H = 160;
  const padL = 44, padR = 16, padT = 24, padB = 36;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxReps = Math.max(1, ...sevenDays.map(d => d.reps));
  const colW    = plotW / sevenDays.length;
  const barW    = Math.max(16, Math.min(32, colW * 0.5));

  const y0   = padT + plotH;
  const y100 = padT;
  const y50  = padT + plotH * 0.5;

  const grid = `
    <line x1="${padL}" y1="${y100}" x2="${W-padR}" y2="${y100}" stroke="${gridLineCol}" stroke-dasharray="3,3"/>
    <text x="${padL-6}" y="${y100+4}" fill="${axisTextCol}" font-size="10" text-anchor="end">100%</text>
    <line x1="${padL}" y1="${y50}"  x2="${W-padR}" y2="${y50}"  stroke="${gridLineMid}" stroke-dasharray="3,3"/>
    <text x="${padL-6}" y="${y50+4}"  fill="${axisTextCol}" font-size="10" text-anchor="end">50%</text>
    <line x1="${padL}" y1="${y0}"   x2="${W-padR}" y2="${y0}"   stroke="${gridBaseCol}"/>
  `;

  let bars = "";
  sevenDays.forEach((d, i) => {
    const cx   = padL + i * colW + colW / 2;
    const repH = plotH * Math.min(1, d.reps / maxReps);
    const accH = plotH * Math.min(1, d.accuracy / 100);
    const accColor = d.accuracy >= 80 ? (isLight ? "#059669" : "#10b981") : d.accuracy >= 60 ? (isLight ? "#d97706" : "#f59e0b") : (isLight ? "#dc2626" : "#ef4444");

    // Reps bar (blue)
    if (d.reps > 0) {
      bars += `
        <rect x="${cx - barW/2 - 2}" y="${y0 - repH}" width="${barW/2}" height="${repH}" rx="3" fill="#3b82f6" opacity="${isLight ? "0.85" : "0.75"}"/>
        <text x="${cx - barW/4 - 2}" y="${y0 - repH - 4}" fill="${repTextCol}" font-size="9" font-weight="600" text-anchor="middle">${d.reps}</text>
      `;
    }
    // Accuracy bar (green/amber/red)
    if (d.accuracy > 0) {
      bars += `
        <rect x="${cx + 2}" y="${y0 - accH}" width="${barW/2}" height="${accH}" rx="3" fill="${accColor}" opacity="0.85"/>
        <text x="${cx + barW/4 + 2}" y="${y0 - accH - 4}" fill="${accColor}" font-size="9" font-weight="600" text-anchor="middle">${d.accuracy}%</text>
      `;
    }
    // Day label
    bars += `<text x="${cx}" y="${y0 + 14}" fill="${dayTextCol}" font-size="10" font-weight="600" text-anchor="middle">${d.label}</text>`;
  });

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="history-chart-svg" preserveAspectRatio="xMidYMid meet">
      ${grid}${bars}
    </svg>
  `;
}

/* ================================================================
   VOICE COACH & LIVE CAPTION SUBTITLE PIPELINE
   ================================================================ */

let speakingFallbackTimer = null;

function showVoiceCaption(text, type = "info") {
  const box = el("voice-caption-box");
  const txt = el("voice-caption-text");
  if (!box || !txt || !text) return;

  // Determine normalized cue type
  let cueType = "info";
  if (type === "rep" || type === "good") {
    cueType = "rep";
  } else if (type === "warn" || type === "error") {
    cueType = "warn";
  } else {
    const lc = text.toLowerCase();
    if (lc.includes("shallow") || lc.includes("sag") || lc.includes("lean") ||
        lc.includes("position full body") || lc.includes("straight") ||
        lc.includes("lower") || lc.includes("pike") || lc.includes("overhead") ||
        lc.includes("alert")) {
      cueType = "warn";
    } else if (/^\d+$/.test(text.trim()) || lc.includes("seconds") || lc.includes("rep")) {
      cueType = "rep";
    } else {
      cueType = "info";
    }
  }

  // Format visual caption nicely
  let displayText = text;
  const trimmed = text.trim();
  if (/^\d+$/.test(trimmed)) {
    displayText = `Rep ${trimmed} — Good form!`;
  } else if (trimmed.toLowerCase() === "go!") {
    displayText = "Go! Begin your exercise";
  } else if (trimmed.toLowerCase().includes("seconds") && !trimmed.toLowerCase().includes("plank")) {
    displayText = `Plank hold: ${trimmed} — Keep back straight!`;
  }

  // Update dynamic styling classes
  box.classList.remove("caption-info", "caption-rep", "caption-good", "caption-warn", "caption-error");
  box.classList.add(`caption-${cueType}`);

  // Activate speaking equalizer pulse
  box.classList.add("is-speaking");

  if (speakingFallbackTimer) clearTimeout(speakingFallbackTimer);
  speakingFallbackTimer = setTimeout(() => {
    box.classList.remove("is-speaking");
  }, 3500);

  // Rolling Subtitle Ticker Viewport
  const viewport = el("caption-viewport");
  if (viewport) {
    // Immediately remove any previously exiting or incoming caption spans before appending a new one
    // so multiple spans never stack on top of each other when clicking exercises quickly
    const exitingSpans = viewport.querySelectorAll(".caption-text.roll-out, .caption-text.incoming");
    exitingSpans.forEach(s => s.remove());

    const activeSpans = viewport.querySelectorAll(".caption-text.current");
    if (activeSpans.length > 1) {
      for (let i = 0; i < activeSpans.length - 1; i++) {
        activeSpans[i].remove();
      }
    }

    const currentSpan = viewport.querySelector(".caption-text.current");
    if (currentSpan && currentSpan.textContent === displayText) {
      return;
    }

    if (currentSpan) {
      currentSpan.id = "";
      currentSpan.classList.remove("current");
      currentSpan.classList.add("roll-out");
      setTimeout(() => {
        if (currentSpan && currentSpan.parentNode === viewport) {
          currentSpan.remove();
        }
      }, 380);
    }

    const newSpan = document.createElement("span");
    newSpan.className = "caption-text incoming";
    newSpan.id = "voice-caption-text";
    newSpan.textContent = displayText;
    viewport.appendChild(newSpan);

    void newSpan.offsetHeight;
    requestAnimationFrame(() => {
      newSpan.classList.remove("incoming");
      newSpan.classList.add("current");
    });
  } else if (txt) {
    txt.textContent = displayText;
  }
}

function speak(text, type = "info") {
  if (!text) return;

  // Visual live caption is ALWAYS displayed (even when Voice Coach audio is muted)
  showVoiceCaption(text, type);

  // If Voice Coach audio is turned off or browser lacks speech synthesis, skip audio
  if (!voiceCoachEnabled || !("speechSynthesis" in window)) return;

  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    u.pitch = 1.0;
    u.volume = 0.95;

    const box = el("voice-caption-box");

    u.onstart = () => {
      if (box) box.classList.add("is-speaking");
    };

    u.onend = () => {
      if (box) box.classList.remove("is-speaking");
      if (speakingFallbackTimer) clearTimeout(speakingFallbackTimer);
    };

    u.onerror = () => {
      if (box) box.classList.remove("is-speaking");
      if (speakingFallbackTimer) clearTimeout(speakingFallbackTimer);
    };

    window.speechSynthesis.speak(u);
  } catch (err) {
    console.warn("Speech synthesis error:", err);
  }
}

/* ================================================================
   AI WORKOUT STUDIO
   ================================================================ */

function attachStudioHandlers() {
  updateExerciseTips("squat");

  const voiceBtn = el("voice-coach-btn");
  if (voiceBtn) {
    voiceBtn.addEventListener("click", () => {
      voiceCoachEnabled = !voiceCoachEnabled;
      const icon = voiceBtn.querySelector(".voice-icon");
      const txt  = voiceBtn.querySelector(".voice-text");
      if (voiceCoachEnabled) {
        voiceBtn.className = "btn btn-secondary voice-btn active";
        if (icon) icon.textContent = "🔊";
        if (txt)  txt.textContent  = "Voice Coach: On";
        speak("Voice Coach active", "info");
      } else {
        voiceBtn.className = "btn btn-secondary voice-btn muted";
        if (icon) icon.textContent = "🔇";
        if (txt)  txt.textContent  = "Voice Coach: Off";
        if ("speechSynthesis" in window) window.speechSynthesis.cancel();
        showVoiceCaption("Voice Coach: Muted (Live Captions Active)", "info");
      }
    });
  }

  // Exercise card selection
  const cueSummaries = {
    squat: "Hip & knee under 95° at bottom",
    push_up: "Elbow under 90° at bottom",
    pushup: "Elbow under 90° at bottom",
    pull_up: "Chin above bar, arms fully extend",
    pullup: "Chin above bar, arms fully extend",
    lunge: "Front knee under 95°",
    plank: "Shoulder-hip-ankle line straight",
    plank_hold: "Shoulder-hip-ankle line straight",
    jumping_jacks: "Arms overhead > 145°, feet wide",
  };

  document.querySelectorAll(".exercise-card").forEach(card => {
    card.addEventListener("click", async () => {
      document.querySelectorAll(".exercise-card").forEach(c => {
        c.classList.remove("active");
        c.setAttribute("aria-checked", "false");
      });
      card.classList.add("active");
      card.setAttribute("aria-checked", "true");
      const exercise = card.dataset.exercise;
      const select = el("exercise-select");
      if (select) select.value = exercise;

      updateExerciseTips(exercise);
      const cueTip = cueSummaries[exercise] || "ready to start";
      showVoiceCaption(`Selected ${formatExerciseName(exercise)} — ${cueTip}`, "info");

      // Dynamically update Reps vs Hold label
      const repLabel = el("rep-label");
      if (repLabel) {
        repLabel.textContent = (exercise === "plank" || exercise === "plank_hold") ? "HOLD (SEC)" : "Reps";
      }
      lastSpokenPlankTen = 0;

      try { await fetch("/reset", { method: "POST" }); } catch {}

      currentRepCount = 0;
      clearOverlayCanvas();
      setAmbientAura("idle");
      updateRomDepthMeter({ angle: null });
      updateLiveStats({ rep_count: 0, stage: "—", accuracy: 100, issues: [], angle: null, active_joint: null });
    });
  });

  const exSelect = el("exercise-select");
  if (exSelect) {
    exSelect.addEventListener("change", async (e) => {
      const exercise = e.target.value;
      document.querySelectorAll(".exercise-card").forEach(c => {
        const isMatch = c.dataset.exercise === exercise;
        c.classList.toggle("active", isMatch);
        c.setAttribute("aria-checked", isMatch ? "true" : "false");
      });
      updateExerciseTips(exercise);
      const cueTip = cueSummaries[exercise] || "ready to start";
      showVoiceCaption(`Selected ${formatExerciseName(exercise)} — ${cueTip}`, "info");

      const repLabel = el("rep-label");
      if (repLabel) {
        repLabel.textContent = (exercise === "plank" || exercise === "plank_hold") ? "HOLD (SEC)" : "Reps";
      }
      lastSpokenPlankTen = 0;

      try { await fetch("/reset", { method: "POST" }); } catch {}

      currentRepCount = 0;
      clearOverlayCanvas();
      setAmbientAura("idle");
      updateRomDepthMeter({ angle: null });
      updateLiveStats({ rep_count: 0, stage: "—", accuracy: 100, issues: [], angle: null, active_joint: null });
    });
  }

  const startBtn = el("start-camera-btn");
  if (startBtn) startBtn.addEventListener("click", startCamera);

  const stopBtn = el("stop-btn");
  if (stopBtn) stopBtn.addEventListener("click", stopSession);

  const uploadInput = el("video-upload");
  if (uploadInput) uploadInput.addEventListener("change", handleVideoUpload);
}

// --- Canvas & Skeleton -------------------------------------------------------

const liveVideo       = el("live-video");
const overlayCanvas   = el("overlay-canvas");
const overlayCtx      = overlayCanvas ? overlayCanvas.getContext("2d") : null;
const liveViewContainer = el("live-view-container");

function getSkeletonColor(data) {
  if (!data || !data.issues) return "#10b981";
  const hasError = data.issues.some(m => {
    const lc = m.toLowerCase();
    return lc.includes("shallow") || lc.includes("lean") || lc.includes("sagging") ||
           lc.includes("sag") || lc.includes("piking") || lc.includes("incomplete") ||
           lc.includes("overhead");
  });
  if (hasError) return "#ef4444";
  if (data.issues.some(m => m.toLowerCase().includes("position full body")) ||
      data.angle == null) return "#f59e0b";
  return "#10b981";
}

function drawSkeleton(landmarks, data) {
  if (!overlayCtx) return;
  const w = liveVideo.videoWidth  || overlayCanvas.clientWidth  || 640;
  const h = liveVideo.videoHeight || overlayCanvas.clientHeight || 480;
  if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
    overlayCanvas.width = w; overlayCanvas.height = h;
  }
  overlayCtx.clearRect(0, 0, w, h);
  if (!landmarks || !landmarks.length) return;

  const color = getSkeletonColor(data);

  // Bones
  overlayCtx.lineWidth   = 4;
  overlayCtx.strokeStyle = color;
  overlayCtx.lineCap     = "round";
  for (const [a, b] of POSE_CONNECTIONS) {
    const p1 = landmarks[a], p2 = landmarks[b];
    if (p1 && p2 && (p1[2] == null || p1[2] >= 0.6) && (p2[2] == null || p2[2] >= 0.6)) {
      overlayCtx.beginPath();
      overlayCtx.moveTo(p1[0]*w, p1[1]*h);
      overlayCtx.lineTo(p2[0]*w, p2[1]*h);
      overlayCtx.stroke();
    }
  }

  // Joints
  overlayCtx.fillStyle   = "#ffffff";
  overlayCtx.strokeStyle = color;
  overlayCtx.lineWidth   = 2;
  for (const pt of landmarks) {
    if (pt && (pt[2] == null || pt[2] >= 0.6)) {
      overlayCtx.beginPath();
      overlayCtx.arc(pt[0]*w, pt[1]*h, 4, 0, 2*Math.PI);
      overlayCtx.fill(); overlayCtx.stroke();
    }
  }

  // Angle arc + badge
  if (data && data.active_joint && typeof data.angle === "number") {
    const aj = data.active_joint;
    const aX = aj.a[0]*w, aY = aj.a[1]*h;
    const bX = aj.b[0]*w, bY = aj.b[1]*h;
    const cX = aj.c[0]*w, cY = aj.c[1]*h;
    const angA = Math.atan2(aY-bY, aX-bX);
    const angC = Math.atan2(cY-bY, cX-bX);
    let diff = angC - angA;
    while (diff < -Math.PI) diff += 2*Math.PI;
    while (diff >  Math.PI) diff -= 2*Math.PI;

    overlayCtx.save();
    overlayCtx.beginPath();
    overlayCtx.arc(bX, bY, 32, angA, angA+diff, diff < 0);
    overlayCtx.strokeStyle = color;
    overlayCtx.lineWidth   = 3;
    overlayCtx.setLineDash([4, 3]);
    overlayCtx.stroke();
    overlayCtx.restore();

    const badge = `${data.angle}°`;
    overlayCtx.save();
    overlayCtx.font = "bold 13px system-ui, sans-serif";
    const tw = overlayCtx.measureText(badge).width;
    const bw = tw+16, bh = 24, bx = bX-bw/2, by = bY-44;
    overlayCtx.fillStyle   = "rgba(10,15,22,0.88)";
    overlayCtx.strokeStyle = color;
    overlayCtx.lineWidth   = 2;
    overlayCtx.beginPath();
    overlayCtx.roundRect(bx, by, bw, bh, 6);
    overlayCtx.fill(); overlayCtx.stroke();
    overlayCtx.fillStyle    = "#ffffff";
    overlayCtx.textAlign    = "center";
    overlayCtx.textBaseline = "middle";
    overlayCtx.fillText(badge, bX, by+bh/2);
    overlayCtx.restore();
  }

  // Depth / Hold bar
  if (data && typeof data.angle === "number") {
    const ex = (el("exercise-select") ? el("exercise-select").value : "squat").toLowerCase();
    let upT = 160, dnT = 95;
    let label = "DEPTH";
    let ratio = 0;

    if (ex.includes("pushup") || ex.includes("push_up")) {
      upT = 155; dnT = 90;
      const range = Math.max(1, upT - dnT);
      ratio = Math.max(0, Math.min(1, (upT - data.angle) / range));
    } else if (ex.includes("pullup") || ex.includes("pull_up")) {
      upT = 155; dnT = 70;
      const range = Math.max(1, upT - dnT);
      ratio = Math.max(0, Math.min(1, (upT - data.angle) / range));
    } else if (ex.includes("lunge")) {
      upT = 160; dnT = 95;
      const range = Math.max(1, upT - dnT);
      ratio = Math.max(0, Math.min(1, (upT - data.angle) / range));
    } else if (ex.includes("plank")) {
      label = "HOLD";
      ratio = data.angle >= 160 ? Math.min(1, (data.angle - 150) / 30) : Math.max(0, data.angle / 160);
    } else if (ex.includes("jack") || ex.includes("jumping")) {
      label = "EXTENSION";
      const range = 145 - 40;
      ratio = Math.max(0, Math.min(1, (data.angle - 40) / range));
    } else {
      upT = 160; dnT = 95;
      const range = Math.max(1, upT - dnT);
      ratio = Math.max(0, Math.min(1, (upT - data.angle) / range));
    }

    const pct   = Math.round(ratio * 100);
    const bW=16, bH=180, bX=w-bW-14, bY=Math.max(20, (h-bH)/2);

    overlayCtx.save();
    overlayCtx.fillStyle   = "rgba(10,15,22,0.75)";
    overlayCtx.strokeStyle = "rgba(255,255,255,0.15)";
    overlayCtx.lineWidth   = 1.5;
    overlayCtx.beginPath();
    overlayCtx.roundRect(bX, bY, bW, bH, 8);
    overlayCtx.fill(); overlayCtx.stroke();

    const fillH = Math.min(bH, Math.max(4, Math.round(bH*ratio)));
    overlayCtx.fillStyle = color;
    overlayCtx.beginPath();
    overlayCtx.roundRect(bX, bY+bH-fillH, bW, fillH, 8);
    overlayCtx.fill();

    overlayCtx.strokeStyle = "#ffffff";
    overlayCtx.lineWidth   = 2;
    overlayCtx.setLineDash([2, 2]);
    overlayCtx.beginPath();
    overlayCtx.moveTo(bX-4, bY); overlayCtx.lineTo(bX+bW+4, bY);
    overlayCtx.stroke(); overlayCtx.setLineDash([]);

    overlayCtx.font = "bold 11px system-ui, sans-serif";
    overlayCtx.fillStyle    = "#ffffff";
    overlayCtx.textAlign    = "center";
    overlayCtx.fillText(`${pct}%`, bX+bW/2, bY+bH+16);
    overlayCtx.font = "bold 10px system-ui, sans-serif";
    overlayCtx.fillStyle = "rgba(255,255,255,0.7)";
    overlayCtx.fillText(label, bX+bW/2, bY-8);
    overlayCtx.restore();
  }
}

function clearOverlayCanvas() {
  if (overlayCtx) overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
}

// --- Camera ------------------------------------------------------------------

function runPreWorkoutCountdown(onComplete) {
  const overlay = el("countdown-overlay");
  const numEl   = el("countdown-number");
  const lblEl   = el("countdown-label");

  if (!overlay || !numEl || !lblEl) {
    onComplete();
    return;
  }

  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }

  overlay.classList.remove("hidden");
  setAmbientAura("countdown");
  let count = 3;
  numEl.textContent = "3";
  lblEl.textContent = "Get in position!";
  speak("3", "info");

  countdownTimer = setInterval(() => {
    count--;
    if (count === 2) {
      numEl.textContent = "2";
      lblEl.textContent = "Set your stance...";
      speak("2", "info");
    } else if (count === 1) {
      numEl.textContent = "1";
      lblEl.textContent = "Ready...";
      speak("1", "info");
    } else if (count === 0) {
      numEl.textContent = "GO!";
      lblEl.textContent = "Work it!";
      speak("Go!", "info");
    } else {
      clearInterval(countdownTimer);
      countdownTimer = null;
      overlay.classList.add("hidden");
      onComplete();
    }
  }, 1000);
}

async function startCamera() {
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 } },
    });
    liveVideo.srcObject = mediaStream;
    el("live-placeholder").style.display = "none";
    el("start-camera-btn").disabled = true;
    el("stop-btn").disabled = false;
    showVoiceCaption("Camera active — 3-second countdown starting...", "info");
    runPreWorkoutCountdown(() => {
      beginAnalysisLoop();
    });
  } catch (err) {
    console.error("Camera error:", err);
    el("live-placeholder").textContent = "Camera access was denied or unavailable.";
    showVoiceCaption("Camera access was denied or unavailable", "warn");
  }
}

async function stopSession() {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  const countdownOverlay = el("countdown-overlay");
  if (countdownOverlay) countdownOverlay.classList.add("hidden");

  const livePill = el("live-indicator-pill");
  if (livePill) livePill.classList.add("hidden");

  setAmbientAura("idle");
  updateRomDepthMeter({ angle: null });

  if (mediaStream) {
    mediaStream.getTracks().forEach(t => t.stop());
    mediaStream = null;
  }
  liveVideo.srcObject = null;
  el("live-placeholder").style.display = "block";
  el("live-placeholder").textContent = "Camera feed / uploaded video will appear here";
  el("start-camera-btn").disabled = false;
  el("stop-btn").disabled = true;

  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  clearOverlayCanvas();
  showVoiceCaption("Session stopped — great workout!", "info");

  try {
    await fetch("/reset", { method: "POST" });
    await loadHistory();
    refreshDashboard();
  } catch {}
}

// --- Video upload ------------------------------------------------------------

async function handleVideoUpload(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (mediaStream) stopSession();
  clearOverlayCanvas();
  el("live-placeholder").style.display = "none";
  liveVideo.srcObject = null;
  liveVideo.src = URL.createObjectURL(file);
  liveVideo.play();

  const livePill = el("live-indicator-pill");
  if (livePill) livePill.classList.remove("hidden");

  const formData = new FormData();
  formData.append("video", file);

  try {
    const upRes  = await fetch("/upload", { method: "POST", body: formData });
    const upData = await upRes.json();
    if (upData.error) { console.error(upData.error); return; }
    const res   = await fetch("/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        file_id:  upData.file_id,
        exercise: el("exercise-select") ? el("exercise-select").value : "squat",
      }),
    });
    const data = await res.json();
    updateLiveStats(data);
    showVoiceCaption("Video analyzed successfully!", "good");
    await loadHistory();
    refreshDashboard();
  } catch (err) {
    console.error("Upload/analyze failed:", err);
    showVoiceCaption("Video upload failed", "warn");
  }
}

// --- Live analysis loop ------------------------------------------------------

function beginAnalysisLoop() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  currentRepCount = 0;
  fetch("/reset", { method: "POST" }).catch(() => {});

  const livePill = el("live-indicator-pill");
  if (livePill) livePill.classList.remove("hidden");
  setAmbientAura("good");

  pollTimer = setInterval(async () => {
    if (isSendingFrame) return;
    if (!mediaStream || liveVideo.readyState < 2) return;

    const vw = liveVideo.videoWidth  || 640;
    const vh = liveVideo.videoHeight || 480;
    const scale = Math.min(1.0, 480 / vw);
    captureCanvas.width  = Math.round(vw * scale);
    captureCanvas.height = Math.round(vh * scale);
    captureCtx.drawImage(liveVideo, 0, 0, captureCanvas.width, captureCanvas.height);
    const frameData = captureCanvas.toDataURL("image/jpeg", 0.7);

    isSendingFrame = true;
    try {
      const res  = await fetch("/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          exercise: el("exercise-select") ? el("exercise-select").value : "squat",
          frame:    frameData,
        }),
      });
      const data = await res.json();
      updateLiveStats(data);
      if (data.landmarks) drawSkeleton(data.landmarks, data);
    } catch (err) {
      console.error("Live analysis error:", err);
    } finally {
      isSendingFrame = false;
    }
  }, 200);
}

// --- Stats update ------------------------------------------------------------

function updateLiveStats(data) {
  if (!data) return;

  const currentEx = (el("exercise-select") ? el("exercise-select").value : "squat").toLowerCase();
  const isPlank = currentEx === "plank" || currentEx === "plank_hold";

  // Reps / Hold timer
  if (typeof data.rep_count === "number") {
    if (isPlank) {
      currentRepCount = data.rep_count;
      if (currentRepCount > 0 && currentRepCount % 10 === 0 && currentRepCount !== lastSpokenPlankTen) {
        lastSpokenPlankTen = currentRepCount;
        speak(`${currentRepCount} seconds`, "rep");
        triggerRepAnimation();
      }
    } else {
      if (data.rep_count > currentRepCount) {
        currentRepCount = data.rep_count;
        speak(`${currentRepCount}`, "rep");
        triggerRepAnimation();
      } else {
        currentRepCount = data.rep_count;
      }
    }
    const rc = el("rep-count");
    if (rc) renderRollingNumber(rc, data.rep_count);
  }

  // Stage
  const sv = el("stage-value");
  if (sv && data.stage) sv.textContent = data.stage;

  // Angle
  const av = el("angle-value");
  if (av) {
    const angleDisplay = typeof data.angle === "number" ? `${data.angle}°` : "—°";
    renderRollingNumber(av, angleDisplay);
  }

  // Accuracy + status dot
  if (typeof data.accuracy === "number") {
    const acc = el("accuracy-value");
    if (acc) renderRollingNumber(acc, `${data.accuracy}%`);
    const dot = el("status-indicator");
    if (dot) dot.className = "status-dot " + (data.accuracy >= 80 ? "status-good" : "status-bad");
  }

  // Live Range-of-Motion Depth Meter
  updateRomDepthMeter(data);

  // Dynamic Ambient Aura based on form posture
  if (data.issues && data.issues.length > 0) {
    const hasError = data.issues.some(m => {
      const lc = m.toLowerCase();
      return lc.includes("shallow") || lc.includes("lean") || lc.includes("sagging") ||
             lc.includes("sag") || lc.includes("piking") || lc.includes("incomplete") ||
             lc.includes("straight");
    });
    if (hasError) {
      setAmbientAura("error");
    } else if (data.issues.some(m => m.toLowerCase().includes("position full body"))) {
      setAmbientAura("warn");
    } else {
      setAmbientAura("good");
    }
  } else if (typeof data.angle === "number") {
    setAmbientAura("good");
  }

  // Issues
  if (Array.isArray(data.issues)) {
    renderIssues(data.issues);
    const warn = data.issues.filter(i =>
      !i.toLowerCase().includes("no form issues") &&
      !i.toLowerCase().includes("no session"));
    if (warn.length > 0) {
      const top = warn[0];
      const now = Date.now();
      if (top !== lastSpokenWarning || now - lastSpokenWarningTime > 4000) {
        lastSpokenWarning     = top;
        lastSpokenWarningTime = now;
        const msg = top.includes(":") ? top.split(":")[1].trim() : top;
        speak(msg, "warn");
      }
    }
  }
}

function renderIssues(issues) {
  const list = el("issues-list");
  if (!list) return;
  list.innerHTML = "";
  if (!issues || issues.length === 0) {
    list.innerHTML = '<li class="issue-placeholder">No form issues detected.</li>';
    return;
  }
  issues.forEach(issue => {
    const li = document.createElement("li");
    li.textContent = issue;
    if (issue.toLowerCase().includes("shallow") || issue.toLowerCase().includes("lean") ||
        issue.toLowerCase().includes("straight")) {
      li.className = "issue-error";
    }
    list.appendChild(li);
  });
}

function triggerRepAnimation() {
  const repCard = el("rep-card");
  if (repCard) {
    repCard.classList.remove("stat-rep-pulse");
    void repCard.offsetWidth;
    repCard.classList.add("stat-rep-pulse");
    setTimeout(() => repCard.classList.remove("stat-rep-pulse"), 800);
  }
  if (liveViewContainer) {
    liveViewContainer.classList.remove("video-rep-glow");
    void liveViewContainer.offsetWidth;
    liveViewContainer.classList.add("video-rep-glow");
    setTimeout(() => liveViewContainer.classList.remove("video-rep-glow"), 800);
  }

  // Check if user hit 100% of Daily Rep Target
  const target = (currentUser && currentUser.daily_rep_target) || 50;
  const todayReps = (currentUser && currentUser.stats && currentUser.stats.today_reps) || 0;
  const totalRepsWithSession = todayReps + currentRepCount;
  const isDailyGoal = totalRepsWithSession >= target;

  triggerCelebrationParticles(isDailyGoal);

  if (isDailyGoal && repCard && !repCard.dataset.goalCelebrated) {
    repCard.dataset.goalCelebrated = "true";
    speak("Daily Rep Target Reached! Outstanding performance!", "rep");
  }
}

/* ================================================================
   HISTORY TAB
   ================================================================ */

function attachHistoryHandlers() {
  document.querySelectorAll(".pill").forEach(pill => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".pill").forEach(p => p.classList.remove("active"));
      pill.classList.add("active");
      historyFilter = pill.dataset.filter;
      renderFilteredHistory();
    });
  });

  const csvBtn = el("download-csv-btn");
  if (csvBtn) csvBtn.addEventListener("click", downloadCSV);

  const clearBtn = el("clear-history-btn");
  if (clearBtn) {
    clearBtn.addEventListener("click", async () => {
      if (!allSessions || allSessions.length === 0) {
        alert("No workout history to clear.");
        return;
      }
      if (!confirm("Are you sure you want to delete ALL your workout history? This cannot be undone.")) {
        return;
      }
      try {
        const res = await fetch("/api/history/clear", { method: "POST" });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          alert(err.error || "Failed to clear history");
          return;
        }
        await loadHistory();
        refreshDashboard();
      } catch (err) {
        console.error("Clear history error:", err);
      }
    });
  }
}

async function loadHistory() {
  try {
    const res = await fetch("/history");
    if (!res.ok) return;
    allSessions = await res.json();
    renderFilteredHistory();
    renderHeatmap(allSessions);
    renderMuscleFocus(allSessions);
  } catch {}
}

function renderFilteredHistory() {
  const filtered = historyFilter === "all"
    ? allSessions
    : allSessions.filter(s => {
        const ex = (s.exercise || "").toLowerCase().replace(/-/g, "_").replace(/ /g, "_");
        const f  = historyFilter.toLowerCase().replace(/-/g, "_").replace(/ /g, "_");
        if (f === "pushup") return ex === "pushup" || ex === "push_up";
        if (f === "pullup") return ex === "pullup" || ex === "pull_up";
        if (f === "plank") return ex === "plank" || ex === "plank_hold";
        if (f === "jumping_jacks") return ex === "jumping_jacks" || ex === "jumping_jack" || ex === "jacks";
        return ex === f || ex.startsWith(f);
      });
  renderHistory(filtered);
}

function renderHistory(sessions) {
  const body = el("history-body");
  if (!sessions || sessions.length === 0) {
    if (body) {
      body.innerHTML = `
        <tr>
          <td colspan="6" class="history-empty">
            <p>No workout sessions logged yet.</p>
            <button type="button" class="btn btn-secondary btn-seed-data" style="margin-top:12px;">⚡ Load Sample Data</button>
          </td>
        </tr>
      `;
    }
    const hcc = el("history-chart-container");
    if (hcc) {
      hcc.innerHTML = `
        <div class="history-empty" style="padding:28px">
          <p>Complete a workout or load sample data to see your progress chart!</p>
          <button type="button" class="btn btn-secondary btn-seed-data" style="margin-top:12px;">⚡ Load Sample Data</button>
        </div>
      `;
    }
    return;
  }

  if (body) {
    body.innerHTML = "";
    sessions.forEach(s => {
      const isPlk = s.exercise && s.exercise.toLowerCase().includes("plank");
      const repDisplay = isPlk ? `${s.reps}s` : s.reps;
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${s.date}</td>
        <td>${formatExerciseName(s.exercise)}</td>
        <td>${repDisplay}</td>
        <td>${s.accuracy}%</td>
        <td style="color:var(--text-muted);font-size:0.8rem">${s.notes || ""}</td>
        <td class="td-action">
          <button type="button" class="btn-delete-row" data-id="${s.id}" title="Delete session" aria-label="Delete session">🗑️</button>
        </td>
      `;
      body.appendChild(tr);
    });

    body.querySelectorAll(".btn-delete-row").forEach(btn => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.dataset.id;
        if (id) deleteSessionRow(id);
      });
    });
  }

  const hcc = el("history-chart-container");
  if (hcc) renderHistoryChart(sessions, hcc);
}

async function deleteSessionRow(sessionId) {
  if (!confirm("Are you sure you want to delete this workout entry?")) return;
  try {
    const res = await fetch(`/api/history/${sessionId}`, { method: "DELETE" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error || "Failed to delete session");
      return;
    }
    await loadHistory();
    refreshDashboard();
  } catch (err) {
    console.error("Delete session error:", err);
  }
}

function renderHistoryChart(sessions, container) {
  const recent = sessions.slice(0, 8).reverse();
  if (!recent.length) return;

  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  const gridLineCol = isLight ? "rgba(15, 23, 42, 0.1)" : "rgba(255,255,255,0.08)";
  const gridLineMid = isLight ? "rgba(15, 23, 42, 0.06)" : "rgba(255,255,255,0.06)";
  const gridBaseCol = isLight ? "rgba(15, 23, 42, 0.2)" : "rgba(255,255,255,0.18)";
  const axisTextCol = isLight ? "#475569" : "#8993a4";
  const exTextCol   = isLight ? "#1e293b" : "#8993a4";
  const accTextCol  = isLight ? "#0f172a" : "#e8ebf0";
  const repTextCol  = isLight ? "#059669" : "#4fd1a5";

  const W=600, H=150, padL=40, padR=20, padT=22, padB=32;
  const plotW = W-padL-padR, plotH = H-padT-padB;
  const colW  = plotW / recent.length;
  const barW  = Math.max(16, Math.min(36, colW * 0.65));
  const y0=padT+plotH, y100=padT, y50=padT+plotH*0.5;

  const grid = `
    <line x1="${padL}" y1="${y100}" x2="${W-padR}" y2="${y100}" stroke="${gridLineCol}" stroke-dasharray="3,3"/>
    <text x="${padL-8}" y="${y100+4}" fill="${axisTextCol}" font-size="10" text-anchor="end">100%</text>
    <line x1="${padL}" y1="${y50}"  x2="${W-padR}" y2="${y50}"  stroke="${gridLineMid}" stroke-dasharray="3,3"/>
    <text x="${padL-8}" y="${y50+4}"  fill="${axisTextCol}" font-size="10" text-anchor="end">50%</text>
    <line x1="${padL}" y1="${y0}"   x2="${W-padR}" y2="${y0}"   stroke="${gridBaseCol}"/>
  `;

  let bars = "";
  recent.forEach((s, idx) => {
    const acc  = Math.max(0, Math.min(100, Math.round(s.accuracy || 0)));
    const bH   = (acc/100)*plotH;
    const x    = padL + idx*colW + (colW-barW)/2;
    const y    = y0 - bH;
    const col  = acc >= 80 ? (isLight ? "#059669" : "#10b981") : acc >= 60 ? (isLight ? "#d97706" : "#f59e0b") : (isLight ? "#dc2626" : "#ef4444");
    const ex   = formatExerciseName(s.exercise).split(" ")[0];

    const isPlk = s.exercise && s.exercise.toLowerCase().includes("plank");
    const repUnit = isPlk ? "s" : "r";

    bars += `
      <g>
        <title>${formatExerciseName(s.exercise)}: ${acc}% (${s.reps}${repUnit}, ${s.date})</title>
        <rect x="${x}" y="${y}" width="${barW}" height="${bH}" rx="4" fill="${col}" opacity="0.9">
          <animate attributeName="height" from="0" to="${bH}" dur="0.4s" fill="freeze"/>
          <animate attributeName="y"      from="${y0}" to="${y}" dur="0.4s" fill="freeze"/>
        </rect>
        <text x="${x+barW/2}" y="${Math.max(14, y-5)}" fill="${accTextCol}" font-size="10" font-weight="bold" text-anchor="middle">${acc}%</text>
        <text x="${x+barW/2}" y="${y0+15}" fill="${exTextCol}" font-size="10" font-weight="600" text-anchor="middle">${ex}</text>
        <text x="${x+barW/2}" y="${y0+26}" fill="${repTextCol}" font-size="9" font-weight="600" text-anchor="middle">${s.reps}${repUnit}</text>
      </g>
    `;
  });

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="history-chart-svg" preserveAspectRatio="xMidYMid meet">
      ${grid}${bars}
    </svg>
  `;
}

function downloadCSV() {
  if (!allSessions.length) return;
  const header = "Date,Exercise,Reps,Accuracy,Notes\n";
  const rows   = allSessions.map(s =>
    `"${s.date}","${s.exercise}",${s.reps},${s.accuracy},"${(s.notes || "").replace(/"/g, '""')}"`
  ).join("\n");
  const blob   = new Blob([header + rows], { type: "text/csv" });
  const url    = URL.createObjectURL(blob);
  const a      = document.createElement("a");
  a.href       = url;
  a.download   = "fitai_workout_history.csv";
  a.click();
  URL.revokeObjectURL(url);
}

/* ================================================================
   PROFILE TAB
   ================================================================ */

function attachProfileHandlers() {
  const editBtn   = el("edit-profile-btn");
  const cancelBtn = el("cancel-profile-btn");
  const sumView   = el("profile-summary-view");
  const editForm  = el("profile-form");
  const titleEl   = el("profile-panel-title");

  // Toggle between Read-Only Summary and Edit Mode
  if (editBtn) {
    editBtn.addEventListener("click", () => {
      const isEditing = editForm && !editForm.classList.contains("hidden");
      if (isEditing) {
        // Revert to read-only summary
        if (editForm) editForm.classList.add("hidden");
        if (sumView) sumView.classList.remove("hidden");
        editBtn.textContent = "✏️ Edit Profile";
        if (titleEl) titleEl.textContent = "My Profile";
      } else {
        // Switch to edit form
        if (sumView) sumView.classList.add("hidden");
        if (editForm) editForm.classList.remove("hidden");
        editBtn.textContent = "👁️ View Summary";
        if (titleEl) titleEl.textContent = "Edit Profile";
        updateProfileEditBmiPreview();
        const pfName = el("pf-name");
        if (pfName) pfName.focus();
      }
    });
  }

  // Cancel edit button
  if (cancelBtn) {
    cancelBtn.addEventListener("click", () => {
      if (currentUser) populateProfileForm(currentUser);
      if (editForm) editForm.classList.add("hidden");
      if (sumView) sumView.classList.remove("hidden");
      if (editBtn) editBtn.textContent = "✏️ Edit Profile";
      if (titleEl) titleEl.textContent = "My Profile";
    });
  }

  // Live BMI preview updates in edit form
  const pfWeight = el("pf-weight");
  const pfHeight = el("pf-height");
  if (pfWeight) pfWeight.addEventListener("input", updateProfileEditBmiPreview);
  if (pfHeight) pfHeight.addEventListener("input", updateProfileEditBmiPreview);

  if (editForm) {
    editForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msgEl = el("profile-msg");
      msgEl.classList.add("hidden");
      msgEl.classList.remove("success");

      const payload = {
        name:             el("pf-name").value.trim(),
        fitness_goal:     el("pf-goal").value,
        daily_rep_target: parseInt(el("pf-reps").value, 10) || 50,
        weight_kg:        parseFloat(el("pf-weight").value) || 65.0,
        height_cm:        parseFloat(el("pf-height").value) || 175.0,
      };

      try {
        const res  = await fetch("/api/profile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          msgEl.textContent = data.error || "Failed to save";
          msgEl.classList.remove("hidden");
          return;
        }

        // Update sidebar, dashboard, and profile summary view
        currentUser = { ...currentUser, ...data };
        populateSidebar(currentUser);
        populateDashboard(currentUser);
        populateProfileForm(currentUser);

        msgEl.textContent = "✓ Profile saved!";
        msgEl.classList.add("success");
        msgEl.classList.remove("hidden");
        setTimeout(() => msgEl.classList.add("hidden"), 3000);
      } catch {
        msgEl.textContent = "Network error";
        msgEl.classList.remove("hidden");
      }
    });
  }

  const profileSeedBtn = el("profile-seed-btn");
  if (profileSeedBtn) {
    profileSeedBtn.addEventListener("click", loadSampleData);
  }

  // Delegated handler for all ".btn-seed-data" buttons (including empty history views)
  document.addEventListener("click", (e) => {
    const target = e.target.closest(".btn-seed-data");
    if (target && target.id !== "profile-seed-btn") {
      e.preventDefault();
      loadSampleData();
    }
  });
}

function updateProfileEditBmiPreview() {
  const wEl = el("pf-weight");
  const hEl = el("pf-height");
  if (!wEl || !hEl) return;
  const w = parseFloat(wEl.value) || 65;
  const h = parseFloat(hEl.value) || 175;
  const info = getBmiInfo(w, h);

  const valEl = el("pf-bmi-val");
  const badgeEl = el("pf-bmi-badge");
  if (valEl) valEl.textContent = info.bmi;
  if (badgeEl) {
    badgeEl.textContent = info.category;
    badgeEl.className   = `bmi-category-badge ${info.cssClass}`;
  }
}

async function loadSampleData() {
  try {
    const res = await fetch("/api/seed-demo", { method: "POST" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error || "Failed to load sample data");
      return;
    }
    const data = await res.json();

    // Reload user profile + dashboard stats + personal records
    const meRes = await fetch("/api/me");
    if (meRes.ok) {
      const meData = await meRes.json();
      currentUser = meData;
      populateSidebar(meData);
      populateDashboard(meData);
      populateProfileForm(meData);
      updateGoalBar(meData.stats ? meData.stats.today_reps : 0, meData.daily_rep_target || 50);
    }

    // Reload history list, chart, heatmap, and muscle focus
    await loadHistory();
    renderHeatmap(allSessions);
    renderMuscleFocus(allSessions);

    const banner = el("profile-msg");
    if (banner) {
      banner.textContent = `✓ ${data.message || "Sample workout data loaded!"}`;
      banner.classList.add("success");
      banner.classList.remove("hidden");
      setTimeout(() => banner.classList.add("hidden"), 3500);
    }
  } catch (err) {
    console.error("Seed data error:", err);
  }
}

function populateProfileForm(user) {
  const w = user.weight_kg || 65;
  const h = user.height_cm || 175;
  const bmiInfo = getBmiInfo(w, h);

  // Read-only summary view
  if (el("pv-name"))   el("pv-name").textContent   = user.name || "—";
  if (el("pv-email"))  el("pv-email").textContent  = user.email || "—";
  if (el("pv-goal"))   el("pv-goal").textContent   = user.fitness_goal || "General Fitness";
  if (el("pv-reps"))   el("pv-reps").textContent   = `${user.daily_rep_target || 50} reps / day`;
  if (el("pv-weight")) el("pv-weight").textContent = `${w} kg`;
  if (el("pv-height")) el("pv-height").textContent = `${h} cm`;
  if (el("pv-bmi"))    el("pv-bmi").textContent    = bmiInfo.bmi;
  if (el("pv-bmi-badge")) {
    el("pv-bmi-badge").textContent = bmiInfo.category;
    el("pv-bmi-badge").className   = `bmi-category-badge ${bmiInfo.cssClass}`;
  }
  if (el("pv-bmi-desc")) el("pv-bmi-desc").textContent = `${bmiInfo.desc} based on your height & weight.`;

  // Editable form inputs
  if (el("pf-name"))   el("pf-name").value   = user.name || "";
  if (el("pf-email"))  el("pf-email").value  = user.email || "";
  if (el("pf-goal"))   el("pf-goal").value   = user.fitness_goal || "General Fitness";
  if (el("pf-reps"))   el("pf-reps").value   = user.daily_rep_target || 50;
  if (el("pf-weight")) el("pf-weight").value = w;
  if (el("pf-height")) el("pf-height").value = h;

  updateProfileEditBmiPreview();

  // Reset to read-only summary view by default
  const sumView   = el("profile-summary-view");
  const editForm  = el("profile-form");
  const editBtn   = el("edit-profile-btn");
  const titleEl   = el("profile-panel-title");
  if (sumView)  sumView.classList.remove("hidden");
  if (editForm) editForm.classList.add("hidden");
  if (editBtn)  editBtn.textContent = "✏️ Edit Profile";
  if (titleEl)  titleEl.textContent = "My Profile";

  // Account stats (right column)
  const stats = user.stats || {};
  if (el("ps-sessions"))   el("ps-sessions").textContent   = stats.total_sessions || "0";
  if (el("ps-total-reps")) el("ps-total-reps").textContent = stats.total_reps || "0";
  if (el("ps-avg-acc"))    el("ps-avg-acc").textContent    = stats.avg_accuracy != null ? `${stats.avg_accuracy}%` : "—";
  if (el("ps-calories"))   el("ps-calories").textContent   = stats.est_calories != null ? `${stats.est_calories} kcal` : "—";
  if (el("ps-since"))      el("ps-since").textContent      = user.created_at ? user.created_at.split(" ")[0] : "—";
}

/* ================================================================
   UTILITY
   ================================================================ */

function formatExerciseName(name) {
  if (!name) return "Squat";
  const map = {
    squat: "Squat",
    pushup: "Push-up",
    push_up: "Push-up",
    pullup: "Pull-up",
    pull_up: "Pull-up",
    lunge: "Lunge",
    plank: "Plank",
    plank_hold: "Plank",
    jumping_jacks: "Jumping Jacks",
    jumping_jack: "Jumping Jacks",
    jacks: "Jumping Jacks",
  };
  return map[name.toLowerCase()] || name.charAt(0).toUpperCase() + name.slice(1);
}
