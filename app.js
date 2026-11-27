/*
 * AI Workout Form & Rep Tracker — front-end logic
 * Vanilla JS only. Every network call hits THIS APP'S OWN Flask
 * backend (relative paths like "/analyze" and "/reset") — never a third-party or
 * external API. That keeps the front-end compliant with the
 * "front-end cannot be API based" rule.
 */

const exerciseSelect = document.getElementById("exercise-select");
const startCameraBtn = document.getElementById("start-camera-btn");
const stopBtn = document.getElementById("stop-btn");
const videoUploadInput = document.getElementById("video-upload");

const liveVideo = document.getElementById("live-video");
const overlayCanvas = document.getElementById("overlay-canvas");
const overlayCtx = overlayCanvas.getContext("2d");
const livePlaceholder = document.getElementById("live-placeholder");

const repCountEl = document.getElementById("rep-count");
const stageValueEl = document.getElementById("stage-value");
const statusIndicator = document.getElementById("status-indicator");

const accuracyValueEl = document.getElementById("accuracy-value");
const issuesListEl = document.getElementById("issues-list");

const historyBody = document.getElementById("history-body");

// Offscreen hidden canvas for taking webcam snapshots
const captureCanvas = document.createElement("canvas");
const captureCtx = captureCanvas.getContext("2d");

let mediaStream = null;
let pollTimer = null;
let isSendingFrame = false;

// MediaPipe Pose 33-point connections
const POSE_CONNECTIONS = [
  // Face / Head
  [0, 1], [1, 2], [2, 3], [3, 7],
  [0, 4], [4, 5], [5, 6], [6, 8],
  [9, 10],
  // Shoulders & Torso
  [11, 12],
  [11, 23],
  [12, 24],
  [23, 24],
  // Left arm
  [11, 13],
  [13, 15],
  [15, 17],
  [15, 19],
  [15, 21],
  [17, 19],
  // Right arm
  [12, 14],
  [14, 16],
  [16, 18],
  [16, 20],
  [16, 22],
  [18, 20],
  // Left leg
  [23, 25],
  [25, 27],
  [27, 29],
  [27, 31],
  [29, 31],
  // Right leg
  [24, 26],
  [26, 28],
  [28, 30],
  [28, 32],
  [30, 32],
];

/* ---------------------------------------------------------------- */
/* Skeleton drawing                                                 */
/* ---------------------------------------------------------------- */

function drawSkeleton(landmarks) {
  const w = liveVideo.videoWidth || overlayCanvas.clientWidth || 640;
  const h = liveVideo.videoHeight || overlayCanvas.clientHeight || 480;

  if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
    overlayCanvas.width = w;
    overlayCanvas.height = h;
  }

  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

  if (!landmarks || landmarks.length === 0) {
    return;
  }

  // Draw connecting bones
  overlayCtx.lineWidth = 4;
  overlayCtx.strokeStyle = "#00e599"; // accent color
  overlayCtx.lineCap = "round";

  // Only draw skeleton lines where both endpoints have visibility >= 0.6
  for (const [startIdx, endIdx] of POSE_CONNECTIONS) {
    const p1 = landmarks[startIdx];
    const p2 = landmarks[endIdx];
    if (
      p1 && p2 &&
      p1[0] !== undefined && p2[0] !== undefined &&
      (p1[2] === undefined || p1[2] >= 0.6) &&
      (p2[2] === undefined || p2[2] >= 0.6)
    ) {
      overlayCtx.beginPath();
      overlayCtx.moveTo(p1[0] * w, p1[1] * h);
      overlayCtx.lineTo(p2[0] * w, p2[1] * h);
      overlayCtx.stroke();
    }
  }

  // Draw joint landmarks where visibility >= 0.6 so off-screen joints aren't drawn
  overlayCtx.fillStyle = "#ffffff";
  overlayCtx.strokeStyle = "#00875a";
  overlayCtx.lineWidth = 2;

  for (let i = 0; i < landmarks.length; i++) {
    const pt = landmarks[i];
    if (pt && pt[0] !== undefined && (pt[2] === undefined || pt[2] >= 0.6)) {
      const x = pt[0] * w;
      const y = pt[1] * h;
      overlayCtx.beginPath();
      overlayCtx.arc(x, y, 4, 0, 2 * Math.PI);
      overlayCtx.fill();
      overlayCtx.stroke();
    }
  }
}

function clearOverlayCanvas() {
  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
}

/* ---------------------------------------------------------------- */
/* Camera controls                                                   */
/* ---------------------------------------------------------------- */

async function startCamera() {
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 } },
    });
    liveVideo.srcObject = mediaStream;
    livePlaceholder.style.display = "none";

    startCameraBtn.disabled = true;
    stopBtn.disabled = false;

    beginAnalysisLoop();
  } catch (err) {
    console.error("Could not access camera:", err);
    livePlaceholder.textContent = "Camera access was denied or unavailable.";
  }
}

async function stopSession() {
  if (mediaStream) {
    mediaStream.getTracks().forEach((track) => track.stop());
    mediaStream = null;
  }
  liveVideo.srcObject = null;
  livePlaceholder.style.display = "block";
  livePlaceholder.textContent = "Camera feed / uploaded video will appear here";

  startCameraBtn.disabled = false;
  stopBtn.disabled = true;

  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  clearOverlayCanvas();

  // Reset live counter on backend and reload history
  try {
    await fetch("/reset", { method: "POST" });
    await loadHistory();
  } catch (err) {
    console.error("Reset failed:", err);
  }
}

startCameraBtn.addEventListener("click", startCamera);
stopBtn.addEventListener("click", stopSession);

// Reset when user changes exercise
exerciseSelect.addEventListener("change", async () => {
  try {
    await fetch("/reset", { method: "POST" });
  } catch (err) {
    console.error("Reset on exercise change failed:", err);
  }
  clearOverlayCanvas();
  updateLiveStats({ rep_count: 0, stage: "—", accuracy: 100, issues: [] });
});

/* ---------------------------------------------------------------- */
/* Video upload                                                       */
/* ---------------------------------------------------------------- */

videoUploadInput.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;

  // Stop live camera if active
  if (mediaStream) {
    stopSession();
  }

  clearOverlayCanvas();
  livePlaceholder.style.display = "none";
  liveVideo.src = URL.createObjectURL(file);
  liveVideo.srcObject = null;
  liveVideo.play();

  const formData = new FormData();
  formData.append("video", file);
  formData.append("exercise", exerciseSelect.value);

  try {
    const uploadRes = await fetch("/upload", {
      method: "POST",
      body: formData,
    });
    const uploadData = await uploadRes.json();
    await requestAnalysis(uploadData.file_id);
    await loadHistory();
  } catch (err) {
    console.error("Upload failed:", err);
  }
});

/* ---------------------------------------------------------------- */
/* Live frame capture & Backend communication                        */
/* ---------------------------------------------------------------- */

function beginAnalysisLoop() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  // Reset live state on backend for clean start
  fetch("/reset", { method: "POST" }).catch(console.error);

  // Capture frame every ~200ms
  pollTimer = setInterval(async () => {
    if (isSendingFrame) return;
    if (!mediaStream || liveVideo.readyState < 2) return; // HAVE_CURRENT_DATA

    const vw = liveVideo.videoWidth || 640;
    const vh = liveVideo.videoHeight || 480;

    // Scale down to max 480 width for fast encoding and low latency
    const scale = Math.min(1.0, 480 / vw);
    captureCanvas.width = Math.round(vw * scale);
    captureCanvas.height = Math.round(vh * scale);

    captureCtx.drawImage(liveVideo, 0, 0, captureCanvas.width, captureCanvas.height);
    const frameData = captureCanvas.toDataURL("image/jpeg", 0.7);

    isSendingFrame = true;
    try {
      const res = await fetch("/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          exercise: exerciseSelect.value,
          frame: frameData,
        }),
      });
      const data = await res.json();
      updateLiveStats(data);
      if (data.landmarks) {
        drawSkeleton(data.landmarks);
      }
    } catch (err) {
      console.error("Live analysis error:", err);
    } finally {
      isSendingFrame = false;
    }
  }, 200);
}

async function requestAnalysis(fileId, exercise) {
  try {
    const res = await fetch("/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        file_id: fileId || null,
        exercise: exercise || exerciseSelect.value,
      }),
    });
    const data = await res.json();
    updateLiveStats(data);
  } catch (err) {
    console.error("Analysis request failed:", err);
  }
}

function updateLiveStats(data) {
  if (typeof data.rep_count === "number") {
    repCountEl.textContent = data.rep_count;
  }
  if (data.stage) {
    stageValueEl.textContent = data.stage;
  }
  if (typeof data.accuracy === "number") {
    accuracyValueEl.textContent = `${data.accuracy}%`;
    statusIndicator.className =
      "status-dot " + (data.accuracy >= 80 ? "status-good" : "status-bad");
  }
  if (Array.isArray(data.issues)) {
    renderIssues(data.issues);
  }
}

function renderIssues(issues) {
  issuesListEl.innerHTML = "";
  if (!issues || issues.length === 0) {
    const li = document.createElement("li");
    li.className = "issue-placeholder";
    li.textContent = "No form issues detected.";
    issuesListEl.appendChild(li);
    return;
  }
  issues.forEach((issue) => {
    const li = document.createElement("li");
    li.textContent = issue;
    issuesListEl.appendChild(li);
  });
}

/* ---------------------------------------------------------------- */
/* History table                                                     */
/* ---------------------------------------------------------------- */

async function loadHistory() {
  try {
    const res = await fetch("/history");
    const sessions = await res.json();
    renderHistory(sessions);
  } catch (err) {
    console.error("Could not load history:", err);
  }
}

function renderHistory(sessions) {
  if (!sessions || sessions.length === 0) {
    historyBody.innerHTML =
      '<tr><td colspan="4" class="history-empty">No sessions logged yet.</td></tr>';
    return;
  }

  historyBody.innerHTML = "";
  sessions.forEach((s) => {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${s.date}</td>
      <td>${s.exercise}</td>
      <td>${s.reps}</td>
      <td>${s.accuracy}%</td>
    `;
    historyBody.appendChild(row);
  });
}

/* Load history once on page load */
window.addEventListener("DOMContentLoaded", loadHistory);
