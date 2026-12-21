"use strict";

// Sign-Speak Front-Desk Bridge client. All server data is rendered with
// textContent / createElement only; untrusted input never reaches innerHTML.

const $ = (id) => document.getElementById(id);
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const ALLOWED_VIDEO = ["video/mp4", "video/webm", "video/quicktime"];
const ALLOWED_AUDIO = ["audio/mpeg", "audio/wav", "audio/webm", "audio/ogg", "audio/mp4", "audio/x-wav", "audio/wave"];

const els = {
  healthBadge: $("healthBadge"),
  keyStatus: $("keyStatus"),
  healthLimits: $("healthLimits"),
  signClipSelect: $("signClipSelect"),
  clipPreview: $("clipPreview"),
  clipPlaceholderSvg: $("clipPlaceholderSvg"),
  clipLabel: $("clipLabel"),
  clipDuration: $("clipDuration"),
  clipGloss: $("clipGloss"),
  clipSource: $("clipSource"),
  signFile: $("signFile"),
  signFileName: $("signFileName"),
  btnClearSignFile: $("btnClearSignFile"),
  voiceSelect: $("voiceSelect"),
  formA: $("formA"),
  btnA: $("btnA"),
  aStatus: $("aStatus"),
  aText: $("aText"),
  aMeta: $("aMeta"),
  aSegments: $("aSegments"),
  aAudio: $("aAudio"),
  aMockNote: $("aMockNote"),
  btnSpeakPreview: $("btnSpeakPreview"),
  formB: $("formB"),
  btnB: $("btnB"),
  bModeTyped: $("bModeTyped"),
  bModeAudio: $("bModeAudio"),
  typedBlock: $("typedBlock"),
  englishText: $("englishText"),
  textCount: $("textCount"),
  audioBlock: $("audioBlock"),
  audioClipSelect: $("audioClipSelect"),
  audioPresetPreview: $("audioPresetPreview"),
  btnRecord: $("btnRecord"),
  btnClearRecording: $("btnClearRecording"),
  recordStatus: $("recordStatus"),
  recordedAudio: $("recordedAudio"),
  audioFile: $("audioFile"),
  audioFileName: $("audioFileName"),
  btnClearAudioFile: $("btnClearAudioFile"),
  avatarSelect: $("avatarSelect"),
  bStatus: $("bStatus"),
  transcriptionBox: $("transcriptionBox"),
  transcriptionText: $("transcriptionText"),
  stageMock: $("stageMock"),
  realVideo: $("realVideo"),
  realCaption: $("realCaption"),
  avatarBadge: $("avatarBadge"),
  stageTime: $("stageTime"),
  stageCaption: $("stageCaption"),
  stageProgress: $("stageProgress"),
  btnPlay: $("btnPlay"),
  btnPause: $("btnPause"),
  btnReplay: $("btnReplay"),
  captionList: $("captionList"),
  jobId: $("jobId"),
  jobModel: $("jobModel"),
  jobAvatar: $("jobAvatar"),
  jobDuration: $("jobDuration"),
  logList: $("logList"),
  logEmpty: $("logEmpty"),
  btnClearLog: $("btnClearLog"),
};

const stageSvg = document.querySelector(".stage-art");
const speechSupported = "speechSynthesis" in window;
const micSupported = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);

let currentMode = "mock";
let signClips = [];
let audioClips = [];
let lastAllegedTranslation = "";
let lastSubmittedText = "";
let lastGeneration = null;
let realSegments = [];
let signUpload = null;
let signUploadUrl = null;
let audioUpload = null;
let recorded = null;
let recordedUrl = null;
let mediaRecorder = null;
let mediaStream = null;
let recordChunks = [];
let recordStartedAt = 0;
let recordTimer = null;

const player = {
  segments: [],
  total: 0,
  rafId: null,
  playing: false,
  startAt: 0,
  pausedElapsed: 0,
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function fmt(sec) {
  const n = Number(sec) || 0;
  return n.toFixed(1);
}

function fillOptions(select, items, valueOf, labelOf) {
  select.replaceChildren();
  for (const item of items) {
    const opt = document.createElement("option");
    opt.value = valueOf(item);
    opt.textContent = labelOf(item);
    select.appendChild(opt);
  }
  if (!items.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "None available";
    select.appendChild(opt);
  }
}

function setStatus(node, message, state) {
  node.textContent = message;
  if (state) node.dataset.state = state;
  else delete node.dataset.state;
}

function setBusy(button, busy, busyLabel) {
  button.disabled = busy;
  if (busyLabel) button.dataset.label = button.textContent;
  if (busy && busyLabel) button.textContent = busyLabel;
  else if (!busy && button.dataset.label) {
    button.textContent = button.dataset.label;
    delete button.dataset.label;
  }
}

function startElapsed(buttonLabel, statusNode, prefix, typical) {
  const started = Date.now();
  const tick = () => {
    const secs = Math.floor((Date.now() - started) / 1000);
    setStatus(statusNode, `[Working] ${prefix} ${secs} s (${typical})`, "working");
  };
  tick();
  const timer = window.setInterval(tick, 1000);
  return () => window.clearInterval(timer);
}

function renderSegments(list, segments, activeIndex) {
  list.replaceChildren();
  (segments || []).forEach((seg, i) => {
    const li = document.createElement("li");
    if (i === activeIndex) li.className = "active";
    const time = el("span", "seg-time", `${fmt(seg.start)}-${fmt(seg.end)} s`);
    li.appendChild(time);
    li.appendChild(document.createTextNode(seg.text || ""));
    list.appendChild(li);
  });
  list.hidden = !(segments && segments.length);
}

function appendLog(directionLabel, text, detail) {
  if (els.logEmpty) els.logEmpty.hidden = true;
  const li = document.createElement("li");
  const head = el("span", "log-dir", directionLabel);
  const time = el("span", "log-time", new Date().toLocaleTimeString());
  li.appendChild(head);
  li.appendChild(time);
  if (detail) li.appendChild(el("span", "log-time", detail));
  const body = el("span", "log-text", text);
  li.appendChild(body);
  els.logList.appendChild(li);
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const raw = data?.error?.message || `Request failed (${res.status})`;
    const code = data?.error?.code || "";
    let message = raw;
    if (res.status === 429 || /rate|limit|quota|cap/i.test(code + " " + raw)) {
      message = `${raw} The demo rate limit was reached. Wait a moment, then try again.`;
    }
    const err = new Error(message);
    err.status = res.status;
    err.code = code;
    throw err;
  }
  return data;
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

function humanSize(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function stopStage() {
  if (player.rafId != null) cancelAnimationFrame(player.rafId);
  player.rafId = null;
  player.playing = false;
  if (stageSvg) stageSvg.classList.remove("playing");
}

function activeSegmentIndex(segments, t) {
  for (let i = 0; i < segments.length; i++) {
    if (t >= segments[i].start && t < segments[i].end) return i;
  }
  return segments.length ? segments.length - 1 : -1;
}

function drawStage(t) {
  const total = player.total || 0;
  const clamped = Math.min(Math.max(t, 0), total || 0);
  els.stageProgress.max = total || 1;
  els.stageProgress.value = total ? clamped : 0;
  els.stageTime.textContent = `${fmt(clamped)} / ${fmt(total)} s`;
  const idx = activeSegmentIndex(player.segments, clamped);
  renderSegments(els.captionList, player.segments, idx);
  els.stageCaption.textContent =
    idx >= 0 ? player.segments[idx].text || "" : "Generated timed captions will appear here.";
}

function tickStage(now) {
  if (!player.playing) return;
  const elapsed = (now - player.startAt) / 1000;
  if (elapsed >= player.total) {
    drawStage(player.total);
    stopStage();
    player.pausedElapsed = player.total;
    return;
  }
  drawStage(elapsed);
  player.rafId = requestAnimationFrame(tickStage);
}

function playStage() {
  if (!player.segments.length) return;
  stopStage();
  if (player.pausedElapsed >= player.total) player.pausedElapsed = 0;
  player.playing = true;
  player.startAt = performance.now() - player.pausedElapsed * 1000;
  if (stageSvg) stageSvg.classList.add("playing");
  player.rafId = requestAnimationFrame(tickStage);
}

function pauseStage() {
  if (player.playing) player.pausedElapsed = (performance.now() - player.startAt) / 1000;
  stopStage();
}

function loadStage(segments) {
  stopStage();
  player.segments = Array.isArray(segments) ? segments : [];
  player.total = player.segments.length
    ? Number(player.segments[player.segments.length - 1].end) || 0
    : 0;
  player.pausedElapsed = 0;
  drawStage(0);
}

function syncRealCaption() {
  if (!realSegments.length) {
    els.realCaption.textContent = lastSubmittedText || "";
    return;
  }
  const t = els.realVideo.currentTime || 0;
  const idx = activeSegmentIndex(realSegments, t);
  const segs = realSegments;
  segs.forEach((seg, i) => {
    const li = els.captionList.children[i];
    if (li) li.className = i === idx ? "active" : "";
  });
  els.realCaption.textContent = idx >= 0 ? segs[idx].text || "" : lastSubmittedText || "";
}

function updateClipCard() {
  const clip = signClips.find((c) => c.id === els.signClipSelect.value);
  if (signUpload) {
    els.clipLabel.textContent = `Your file: ${signUpload.file.name}`;
    els.clipDuration.textContent = `Size ${humanSize(signUpload.file.size)}`;
    els.clipGloss.textContent = signUpload.file.type || "";
    els.clipSource.textContent = "Local file selected. Clear file to return to the preset clip.";
    return;
  }
  if (!clip) {
    els.clipLabel.textContent = "No clip selected";
    els.clipDuration.textContent = "";
    els.clipGloss.textContent = "";
    els.clipSource.textContent = "";
    els.clipPreview.hidden = true;
    els.clipPlaceholderSvg.hidden = false;
    return;
  }
  els.clipLabel.textContent = clip.label || clip.id;
  els.clipDuration.textContent =
    clip.duration_sec != null ? `Duration ${fmt(clip.duration_sec)} s` : "";
  els.clipGloss.textContent = clip.gloss_hint ? `Gloss hint: ${clip.gloss_hint}` : "";
  els.clipSource.textContent = clip.source || clip.kind || "";
  const previewUrl = clip.previewUrl || clip.preview_url || "";
  if (previewUrl && !previewUrl.includes("placeholder.invalid")) {
    els.clipPreview.src = previewUrl;
    els.clipPreview.hidden = false;
    els.clipPlaceholderSvg.hidden = true;
  } else {
    els.clipPreview.removeAttribute("src");
    els.clipPreview.hidden = true;
    els.clipPlaceholderSvg.hidden = false;
  }
}

function updateAudioPreview() {
  const clip = audioClips.find((c) => c.id === els.audioClipSelect.value);
  const url = clip ? clip.previewUrl || clip.preview_url || "" : "";
  if (url && !url.includes("placeholder.invalid")) {
    els.audioPresetPreview.src = url;
    els.audioPresetPreview.hidden = false;
  } else {
    els.audioPresetPreview.removeAttribute("src");
    els.audioPresetPreview.hidden = true;
  }
}

function updateTextCount() {
  const n = els.englishText.value.length;
  els.textCount.textContent = `${n} / 10000`;
}

async function loadHealth() {
  try {
    const health = await fetchJson("/api/health");
    currentMode = health.mode === "real" ? "real" : "mock";
    els.healthBadge.dataset.mode = currentMode;
    if (currentMode === "real") {
      els.healthBadge.textContent = health.keyConfigured ? "\u25CF REAL API" : "\u25CF REAL API (no key)";
      els.keyStatus.textContent = health.keyConfigured
        ? "Server key active"
        : "Real mode, no server key configured";
    } else {
      els.healthBadge.textContent = "\u25CB MOCK MODE";
      els.keyStatus.textContent = health.keyConfigured ? "Server key active" : "Mock mode active";
    }
    const limits = health.limits || {};
    const bits = [];
    if (limits.rateLimitPerMin != null) bits.push(`${limits.rateLimitPerMin} req/min`);
    bits.push("max 4 MB media");
    els.healthLimits.textContent = `Demo limits: ${bits.join(", ")}`;
    els.healthLimits.hidden = false;
  } catch (err) {
    currentMode = "mock";
    els.healthBadge.dataset.mode = "unknown";
    els.healthBadge.textContent = "\u2716 OFFLINE";
    els.keyStatus.textContent = `Offline. Health check failed: ${err.message}`;
  }
}

async function loadPresets() {
  const presets = await fetchJson("/api/presets");
  currentMode = presets.mode === "real" ? "real" : currentMode;
  signClips = Array.isArray(presets.signClips) ? presets.signClips : [];
  audioClips = Array.isArray(presets.audioClips) ? presets.audioClips : [];

  fillOptions(
    els.signClipSelect,
    signClips,
    (c) => c.id,
    (c) => c.label || c.id,
  );
  updateClipCard();

  fillOptions(
    els.audioClipSelect,
    audioClips,
    (c) => c.id,
    (c) => c.label || c.id,
  );
  updateAudioPreview();

  const avatarItems =
    presets.avatars && Array.isArray(presets.avatars.data)
      ? presets.avatars.data
      : [];
  fillOptions(
    els.avatarSelect,
    avatarItems,
    (a) => a.id,
    (a) => a.name || a.id,
  );
}

function renderDirectionA(data) {
  const translation = data.translation || {};
  const speech = data.speech || {};
  lastAllegedTranslation = translation.text || "";

  els.aText.textContent = lastAllegedTranslation || "No translation text returned.";
  const meta = document.createDocumentFragment();
  if (translation.confidence != null) {
    meta.appendChild(document.createTextNode(`Confidence ${Math.round(translation.confidence * 100)}%`));
  }
  if (translation.model) {
    const badge = el("span", "model-badge", translation.model);
    meta.appendChild(badge);
  }
  if (data.mode) {
    meta.appendChild(document.createTextNode(` Mode: ${data.mode}`));
  }
  els.aMeta.replaceChildren(meta);

  renderSegments(els.aSegments, translation.segments, -1);

  if (speech.audioUrl) {
    els.aAudio.src = speech.audioUrl;
    els.aAudio.hidden = false;
  } else {
    els.aAudio.removeAttribute("src");
    els.aAudio.hidden = true;
  }

  const isMock = data.mode === "mock" || currentMode === "mock" || speech.isMockPlaceholder === true;
  if (isMock && !speech.audioUrl) {
    els.aMockNote.hidden = false;
    els.aMockNote.textContent =
      "Mock mode: no spoken audio file was returned. " +
      (speechSupported
        ? "Use Preview with Browser Voice to hear the text via your browser voice."
        : "Your browser has no speechSynthesis support.");
  } else if (isMock) {
    els.aMockNote.hidden = false;
    els.aMockNote.textContent =
      "Mock mode: the MP3 above is a silent placeholder (same silent file for every translation), not spoken audio. " +
      (speechSupported
        ? "Use Preview with Browser Voice to hear the text via your browser voice."
        : "Your browser has no speechSynthesis support.");
  } else {
    els.aMockNote.hidden = false;
    els.aMockNote.textContent = "Real mode: the MP3 above is spoken audio returned by the Sign-Speak TTS endpoint.";
  }

  els.btnSpeakPreview.hidden = !(speechSupported && isMock);

  setStatus(els.aStatus, "[Ready] Translation and speech ready.", "");
  appendLog(
    "Direction A: Visitor signing to desk staff",
    lastAllegedTranslation,
    translation.model ? translation.model : "",
  );
}

async function handleSignFile() {
  const file = els.signFile.files[0] || null;
  if (signUploadUrl) {
    URL.revokeObjectURL(signUploadUrl);
    signUploadUrl = null;
  }
  signUpload = null;
  if (!file) {
    els.btnClearSignFile.hidden = true;
    els.signFileName.textContent = "No file chosen. The selected preset clip will be sent.";
    updateClipCard();
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    els.signFile.value = "";
    els.btnClearSignFile.hidden = true;
    els.signFileName.textContent = `[Error] File too large: ${file.name} is ${humanSize(file.size)}. Maximum is 4 MB.`;
    setStatus(els.aStatus, "[Error] Chosen video exceeds 4 MB. Pick a smaller file or clear it.", "error");
    updateClipCard();
    return;
  }
  const mime = file.type || "";
  if (!ALLOWED_VIDEO.includes(mime)) {
    els.signFile.value = "";
    els.btnClearSignFile.hidden = true;
    els.signFileName.textContent = `[Error] Unsupported video type for ${file.name}. Use MP4, WebM, or MOV.`;
    setStatus(els.aStatus, "[Error] Unsupported video type. Use MP4, WebM, or MOV (up to 4 MB).", "error");
    updateClipCard();
    return;
  }
  let dataBase64;
  try {
    dataBase64 = await fileToBase64(file);
  } catch {
    els.signFileName.textContent = "[Error] Could not read the selected file.";
    setStatus(els.aStatus, "[Error] Could not read the selected file.", "error");
    return;
  }
  signUpload = { file, dataBase64, mimeType: mime, fileName: file.name };
  signUploadUrl = URL.createObjectURL(file);
  els.clipPreview.src = signUploadUrl;
  els.clipPreview.hidden = false;
  els.clipPlaceholderSvg.hidden = true;
  els.btnClearSignFile.hidden = false;
  els.signFileName.textContent = `Selected file: ${file.name} (${humanSize(file.size)}). This file will be sent instead of the preset clip.`;
  updateClipCard();
}

function clearSignFile() {
  els.signFile.value = "";
  if (signUploadUrl) {
    URL.revokeObjectURL(signUploadUrl);
    signUploadUrl = null;
  }
  signUpload = null;
  els.btnClearSignFile.hidden = true;
  els.signFileName.textContent = "No file chosen. The selected preset clip will be sent.";
  els.clipPreview.removeAttribute("src");
  updateClipCard();
}

async function submitDirectionA(event) {
  event.preventDefault();
  const clipId = els.signClipSelect.value;
  if (!signUpload && !clipId) {
    setStatus(els.aStatus, "[Error] Select a preset clip first, or choose a local video file.", "error");
    return;
  }
  setBusy(els.btnA, true, "Translating");
  const stopTimer = startElapsed(els.btnA.dataset.label || "Translate Sign to Speech", els.aStatus, "Translating sign clip with IRIS 5...", "typically 10 to 15 s");
  try {
    let body;
    if (signUpload) {
      body = { dataBase64: signUpload.dataBase64, mimeType: signUpload.mimeType, fileName: signUpload.fileName, voice: els.voiceSelect.value };
    } else {
      body = { clipId, voice: els.voiceSelect.value };
    }
    const data = await fetchJson("/api/bridge/sign-to-speech", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    stopTimer();
    renderDirectionA(data);
  } catch (err) {
    stopTimer();
    setStatus(els.aStatus, `[Error] Translation failed: ${err.message}`, "error");
  } finally {
    setBusy(els.btnA, false);
  }
}

function renderDirectionB(data, submittedText) {
  const generation = data.generation || {};
  lastGeneration = generation;
  lastSubmittedText =
    submittedText ||
    (data.transcription && data.transcription.text) ||
    (Array.isArray(generation.segments) ? generation.segments.map((s) => s.text || "").join(" ") : "");
  const segments = Array.isArray(generation.segments) ? generation.segments : [];
  realSegments = segments;
  const mode = data.mode || currentMode;
  const outputUrl = generation.output && generation.output.url ? String(generation.output.url) : "";
  const isRealVideo =
    mode === "real" && outputUrl.startsWith("https://") && !outputUrl.includes("placeholder.invalid");

  if (data.transcription?.text) {
    els.transcriptionBox.hidden = false;
    els.transcriptionText.textContent = data.transcription.text;
  } else {
    els.transcriptionBox.hidden = true;
    els.transcriptionText.textContent = "";
  }

  stopStage();
  if (isRealVideo) {
    els.realVideo.src = outputUrl;
    els.realVideo.hidden = false;
    els.realCaption.hidden = false;
    els.stageMock.hidden = true;
    renderSegments(els.captionList, segments, -1);
    els.captionList.hidden = !segments.length;
    syncRealCaption();
  } else {
    els.realVideo.removeAttribute("src");
    els.realVideo.hidden = true;
    els.realCaption.hidden = true;
    els.stageMock.hidden = false;
    loadStage(generation.segments);
  }

  els.avatarBadge.textContent = generation.avatar
    ? `Avatar: ${generation.avatar}`
    : "Avatar placeholder";
  els.jobId.textContent = generation.id || "Not generated yet";
  els.jobModel.textContent = generation.model || "";
  els.jobAvatar.textContent = generation.avatar || "";
  const duration =
    generation.output && generation.output.duration_sec != null
      ? generation.output.duration_sec
      : segments.length
        ? segments[segments.length - 1].end
        : null;
  els.jobDuration.textContent = duration != null ? `${fmt(duration)} s` : "";

  if (data.transcription) {
    setStatus(els.bStatus, "[Ready] Audio transcribed and avatar signing generated.", "");
  } else if (isRealVideo) {
    setStatus(els.bStatus, "[Ready] Signing video generated. Press play on the video to watch.", "");
  } else {
    setStatus(els.bStatus, "[Ready] Avatar signing generated. Press Play to animate the placeholder.", "");
  }

  const logText =
    (data.transcription && data.transcription.text) ||
    segments.map((s) => s.text || "").join(" ").trim() ||
    lastSubmittedText ||
    generation.id ||
    "Generated avatar signing";
  appendLog("Direction B: Desk staff English to visitor", logText, generation.id || "");
}

function clearRecording() {
  if (recordTimer) {
    window.clearInterval(recordTimer);
    recordTimer = null;
  }
  if (recordedUrl) {
    URL.revokeObjectURL(recordedUrl);
    recordedUrl = null;
  }
  recorded = null;
  els.recordedAudio.removeAttribute("src");
  els.recordedAudio.hidden = true;
  els.btnClearRecording.hidden = true;
}

async function handleAudioFile() {
  const file = els.audioFile.files[0] || null;
  audioUpload = null;
  if (!file) {
    els.btnClearAudioFile.hidden = true;
    els.audioFileName.textContent = "No file chosen. The selected audio preset will be sent.";
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    els.audioFile.value = "";
    els.btnClearAudioFile.hidden = true;
    els.audioFileName.textContent = `[Error] File too large: ${file.name} is ${humanSize(file.size)}. Maximum is 4 MB.`;
    setStatus(els.bStatus, "[Error] Chosen audio exceeds 4 MB. Pick a smaller file or clear it.", "error");
    return;
  }
  const mime = file.type || "";
  if (!ALLOWED_AUDIO.includes(mime)) {
    els.audioFile.value = "";
    els.btnClearAudioFile.hidden = true;
    els.audioFileName.textContent = `[Error] Unsupported audio type for ${file.name}. Use MP3, WAV, WebM, OGG, or MP4.`;
    setStatus(els.bStatus, "[Error] Unsupported audio type. Use MP3, WAV, WebM, OGG, or MP4 (up to 4 MB).", "error");
    return;
  }
  let dataBase64;
  try {
    dataBase64 = await fileToBase64(file);
  } catch {
    els.audioFileName.textContent = "[Error] Could not read the selected file.";
    setStatus(els.bStatus, "[Error] Could not read the selected file.", "error");
    return;
  }
  audioUpload = { file, dataBase64, mimeType: mime, fileName: file.name };
  els.btnClearAudioFile.hidden = false;
  els.audioFileName.textContent = `Selected file: ${file.name} (${humanSize(file.size)}). This file will be sent instead of the preset audio.`;
}

function clearAudioFile() {
  els.audioFile.value = "";
  audioUpload = null;
  els.btnClearAudioFile.hidden = true;
  els.audioFileName.textContent = "No file chosen. The selected audio preset will be sent.";
}

function stopRecordingTracks() {
  if (mediaStream) {
    try {
      mediaStream.getTracks().forEach((t) => t.stop());
    } catch {}
    mediaStream = null;
  }
}

function setRecordIdle(message) {
  els.btnRecord.textContent = "Record Voice";
  els.btnRecord.disabled = false;
  if (recordTimer) {
    window.clearInterval(recordTimer);
    recordTimer = null;
  }
  if (message) els.recordStatus.textContent = message;
}

async function toggleRecord() {
  if (mediaRecorder && mediaRecorder.state === "recording") {
    try {
      mediaRecorder.stop();
    } catch {}
    return;
  }
  if (!micSupported) {
    setRecordIdle("Microphone recording is not supported in this browser. Preset audio and file upload remain available.");
    return;
  }
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    els.recordStatus.textContent = "Microphone access was denied or unavailable. Preset audio and file upload remain available.";
    return;
  }
  recordChunks = [];
  let mimeType = "";
  try {
    mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
  } catch {}
  mediaRecorder = mimeType ? new MediaRecorder(mediaStream, { mimeType }) : new MediaRecorder(mediaStream);
  mediaRecorder.ondataavailable = (event) => {
    if (event.data && event.data.size) recordChunks.push(event.data);
  };
  mediaRecorder.onstop = async () => {
    const actualMime = mediaRecorder.mimeType || mimeType || "audio/webm";
    stopRecordingTracks();
    setRecordIdle("");
    if (!recordChunks.length) {
      els.recordStatus.textContent = "No audio was captured. Try recording again, or use a preset or file.";
      return;
    }
    const blob = new Blob(recordChunks, { type: actualMime });
    if (blob.size > MAX_FILE_BYTES) {
      els.recordStatus.textContent = `[Error] Recording is ${humanSize(blob.size)}, over the 4 MB limit. Keep recordings shorter.`;
      return;
    }
    const file = new File([blob], "voice-recording.webm", { type: actualMime });
    let dataBase64;
    try {
      dataBase64 = await fileToBase64(file);
    } catch {
      els.recordStatus.textContent = "[Error] Could not read the recording.";
      return;
    }
    clearRecordingTracksOnly();
    recorded = { dataBase64, mimeType: actualMime, fileName: file.name, blob };
    recordedUrl = URL.createObjectURL(blob);
    els.recordedAudio.src = recordedUrl;
    els.recordedAudio.hidden = false;
    els.btnClearRecording.hidden = false;
    const secs = Math.max(1, Math.round((Date.now() - recordStartedAt) / 1000));
    els.recordStatus.textContent = `Recording ready (${secs} s, ${humanSize(blob.size)}). Press Generate Signing Video to send it.`;
  };
  mediaRecorder.onerror = () => {
    stopRecordingTracks();
    setRecordIdle("Recording failed. Preset audio and file upload remain available.");
  };
  mediaRecorder.start();
  recordStartedAt = Date.now();
  els.btnRecord.textContent = "Stop Recording";
  els.recordStatus.textContent = "Recording... 0 s";
  recordTimer = window.setInterval(() => {
    const secs = Math.floor((Date.now() - recordStartedAt) / 1000);
    els.recordStatus.textContent = `Recording... ${secs} s`;
  }, 500);
}

function clearRecordingTracksOnly() {
  if (recordedUrl) {
    URL.revokeObjectURL(recordedUrl);
    recordedUrl = null;
  }
  recorded = null;
  els.recordedAudio.removeAttribute("src");
  els.recordedAudio.hidden = true;
}

async function submitDirectionB(event) {
  event.preventDefault();
  const useAudio = els.bModeAudio.checked;
  const avatar = els.avatarSelect.value || undefined;

  if (useAudio) {
    let body = null;
    let submitted = "";
    if (recorded) {
      body = { dataBase64: recorded.dataBase64, mimeType: recorded.mimeType, fileName: recorded.fileName, avatar };
    } else if (audioUpload) {
      body = { dataBase64: audioUpload.dataBase64, mimeType: audioUpload.mimeType, fileName: audioUpload.fileName, avatar };
    } else if (els.audioClipSelect.value) {
      body = { audioPresetId: els.audioClipSelect.value, avatar };
    } else {
      setStatus(els.bStatus, "[Error] Choose a spoken audio preset, record your voice, or pick a local audio file first.", "error");
      return;
    }
    setBusy(els.btnB, true, "Generating");
    const stopTimer = startElapsed("Generate Signing Video", els.bStatus, "Transcribing spoken audio and generating the signing avatar...", "typically 5 to 12 s");
    try {
      const data = await fetchJson("/api/bridge/audio-to-sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      stopTimer();
      submitted = data.transcription?.text || submitted;
      renderDirectionB(data, submitted);
    } catch (err) {
      stopTimer();
      setStatus(els.bStatus, `[Error] Generation failed: ${err.message}`, "error");
    } finally {
      setBusy(els.btnB, false);
    }
    return;
  }

  const text = els.englishText.value.trim();
  if (!text) {
    setStatus(els.bStatus, "[Error] Type an English message first.", "error");
    els.englishText.focus();
    return;
  }
  setBusy(els.btnB, true, "Generating");
  const stopTimer = startElapsed("Generate Signing Video", els.bStatus, "Generating signing avatar...", "typically 5 to 12 s");
  try {
    const data = await fetchJson("/api/bridge/english-to-sign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, avatar }),
    });
    stopTimer();
    renderDirectionB(data, text);
  } catch (err) {
    stopTimer();
    setStatus(els.bStatus, `[Error] Generation failed: ${err.message}`, "error");
  } finally {
    setBusy(els.btnB, false);
  }
}

function syncBMode() {
  const useAudio = els.bModeAudio.checked;
  els.typedBlock.hidden = useAudio;
  els.audioBlock.hidden = !useAudio;
}

function wireEvents() {
  els.signClipSelect.addEventListener("change", updateClipCard);
  els.signFile.addEventListener("change", handleSignFile);
  els.btnClearSignFile.addEventListener("click", clearSignFile);
  els.audioClipSelect.addEventListener("change", updateAudioPreview);
  els.audioFile.addEventListener("change", handleAudioFile);
  els.btnClearAudioFile.addEventListener("click", clearAudioFile);
  els.btnRecord.addEventListener("click", () => {
    toggleRecord().catch(() => {
      els.recordStatus.textContent = "Microphone recording failed. Preset audio and file upload remain available.";
    });
  });
  els.btnClearRecording.addEventListener("click", () => {
    clearRecording();
    els.recordStatus.textContent = "Recording cleared. Preset audio and file upload remain available.";
  });
  els.englishText.addEventListener("input", updateTextCount);

  els.formA.addEventListener("submit", submitDirectionA);
  els.formB.addEventListener("submit", submitDirectionB);

  els.btnSpeakPreview.addEventListener("click", () => {
    if (!speechSupported || !lastAllegedTranslation) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(lastAllegedTranslation);
    window.speechSynthesis.speak(utterance);
  });

  for (const chip of document.querySelectorAll(".chip[data-phrase]")) {
    chip.addEventListener("click", () => {
      els.englishText.value = chip.dataset.phrase || "";
      updateTextCount();
      els.bModeTyped.checked = true;
      syncBMode();
      els.englishText.focus();
    });
  }

  els.bModeTyped.addEventListener("change", syncBMode);
  els.bModeAudio.addEventListener("change", syncBMode);

  els.btnPlay.addEventListener("click", playStage);
  els.btnPause.addEventListener("click", pauseStage);
  els.btnReplay.addEventListener("click", () => {
    player.pausedElapsed = 0;
    drawStage(0);
    playStage();
  });

  els.realVideo.addEventListener("timeupdate", syncRealCaption);
  els.realVideo.addEventListener("loadedmetadata", syncRealCaption);

  els.btnClearLog.addEventListener("click", () => {
    els.logList.replaceChildren();
    if (els.logEmpty) els.logEmpty.hidden = false;
  });
}

async function init() {
  wireEvents();
  syncBMode();
  updateTextCount();
  if (!speechSupported) els.btnSpeakPreview.hidden = true;
  if (!micSupported) {
    els.btnRecord.disabled = true;
    els.recordStatus.textContent = "Microphone recording is not supported in this browser. Preset audio and file upload remain available.";
  }
  await loadHealth();
  try {
    await loadPresets();
  } catch (err) {
    setStatus(els.aStatus, `[Error] Could not load presets: ${err.message}`, "error");
    setStatus(els.bStatus, `[Error] Could not load presets: ${err.message}`, "error");
  }
}

init();
