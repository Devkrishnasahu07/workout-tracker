/*
 * AI Workout Form & Rep Tracker — front-end logic
 * Vanilla JS only. Every network call below hits THIS APP'S OWN Flask
 * backend (relative paths like "/analyze") — never a third-party or
 * external API. That keeps the front-end compliant with the
 * "front-end cannot be API based" rule.
 */

const exerciseSelect = document.getElementById("exercise-select");
const startCameraBtn = document.getElementById("start-camera-btn");
const stopBtn = document.getElementById("stop-btn");
const videoUploadInput = document.getElementById("video-upload");

const liveVideo = document.getElementById("live-video");
const overlayCanvas = document.getElementById("overlay-canvas");
const livePlaceholder = document.getElementById("live-placeholder");

const repCountEl = document.getElementById("rep-count");
const stageValueEl = document.getElementById("stage-value");
const statusIndicator = document.getElementById("status-indicator");

const accuracyValueEl = document.getElementById("accuracy-value");
const issuesListEl = document.getElementById("issues-list");

const historyBody = document.getElementById("history-body");

let mediaStream = null;
let pollTimer = null;

/* ---------------------------------------------------------------- */
/* Camera controls                                                   */
/* ---------------------------------------------------------------- */

async function startCamera() {
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ video: true });
    liveVideo.srcObject = mediaStream;
    livePlaceholder.style.display = "none";

    startCameraBtn.disabled = true;
    stopBtn.disabled = false;

    // Let the backend know a live session has started for the chosen exercise.
    // Replace this with however your Flask app wants to receive frames
    // (e.g. periodic canvas snapshots posted to /analyze).
    beginAnalysisLoop();
  } catch (err) {
    console.error("Could not access camera:", err);
    livePlaceholder.textContent = "Camera access was denied or unavailable.";
  }
}

function stopSession() {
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
}

startCameraBtn.addEventListener("click", startCamera);
stopBtn.addEventListener("click", stopSession);

/* ---------------------------------------------------------------- */
/* Video upload                                                       */
/* ---------------------------------------------------------------- */

videoUploadInput.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;

  livePlaceholder.style.display = "none";
  liveVideo.src = URL.createObjectURL(file);
  liveVideo.srcObject = null;
  liveVideo.play();

  const formData = new FormData();
  formData.append("video", file);
  formData.append("exercise", exerciseSelect.value);

  try {
    // Backend route: POST /upload — accepts the video file.
    const uploadRes = await fetch("/upload", {
      method: "POST",
      body: formData,
    });
    const uploadData = await uploadRes.json();

    // Once uploaded, ask the backend to analyze it.
    await requestAnalysis(uploadData.file_id);
  } catch (err) {
    console.error("Upload failed:", err);
  }
});

/* ---------------------------------------------------------------- */
/* Talking to the backend (own routes only)                          */
/* ---------------------------------------------------------------- */

function beginAnalysisLoop() {
  // Polls the backend every second for the latest rep/stage/accuracy
  // reading while a live camera session is active.
  pollTimer = setInterval(async () => {
    await requestAnalysis(null, exerciseSelect.value);
  }, 1000);
}

async function requestAnalysis(fileId, exercise) {
  try {
    // Backend route: POST /analyze
    // Expected JSON response shape:
    // { rep_count: number, stage: "up"|"down", accuracy: number, issues: string[] }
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
  if (issues.length === 0) {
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
    // Backend route: GET /history
    // Expected JSON response: [{ date, exercise, reps, accuracy }, ...]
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