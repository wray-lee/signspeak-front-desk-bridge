"use strict";

// Sign-Speak Front-Desk Bridge client. All server data is rendered with
// textContent / createElement only; untrusted input never reaches innerHTML.

const $ = (id) => document.getElementById(id);

const els = {
  healthBadge: $("healthBadge"),
  keyStatus: $("keyStatus"),
  signClipSelect: $("signClipSelect"),
  clipLabel: $("clipLabel"),
  clipDuration: $("clipDuration"),
  clipGloss: $("clipGloss"),
  clipSource: $("clipSource"),
  signFile: $("signFile"),
  signFileName: $("signFileName"),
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
  audioBlock: $("audioBlock"),
  englishText: $("englishText"),
  audioClipSelect: $("audioClipSelect"),
  audioFile: $("audioFile"),
  audioFileName: $("audioFileName"),
  avatarSelect: $("avatarSelect"),
  bStatus: $("bStatus"),
  stageMock: $("stageMock"),
  realVideo: $("realVideo"),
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

let currentMode = "mock";
let signClips = [];
let lastAllegedTranslation = "";
let lastGeneration = null;

// Mock signing stage player: walks timed segments on requestAnimationFrame.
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
    const message = data?.error?.message || `Request failed (${res.status})`;
    throw new Error(message);
  }
  return data;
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

function updateClipCard() {
  const clip = signClips.find((c) => c.id === els.signClipSelect.value);
  if (!clip) {
    els.clipLabel.textContent = "No clip selected";
    els.clipDuration.textContent = "";
    els.clipGloss.textContent = "";
    els.clipSource.textContent = "";
    return;
  }
  els.clipLabel.textContent = clip.label || clip.id;
  els.clipDuration.textContent =
    clip.duration_sec != null ? `Duration ${fmt(clip.duration_sec)} s` : "";
  els.clipGloss.textContent = clip.gloss_hint ? `Gloss hint: ${clip.gloss_hint}` : "";
  els.clipSource.textContent = clip.source || clip.kind || "";
}

async function loadHealth() {
  try {
    const health = await fetchJson("/api/health");
    currentMode = health.mode === "real" ? "real" : "mock";
    els.healthBadge.dataset.mode = currentMode;
    if (currentMode === "real") {
      els.healthBadge.textContent = "REAL API";
      els.keyStatus.textContent = health.keyConfigured
        ? "API key configured on server"
        : "Real mode without a configured key";
    } else {
      els.healthBadge.textContent = "MOCK MODE";
      els.keyStatus.textContent = health.keyConfigured
        ? "API key configured on server"
        : "No API key needed in mock mode";
    }
  } catch (err) {
    currentMode = "mock";
    els.healthBadge.dataset.mode = "unknown";
    els.healthBadge.textContent = "MODE UNKNOWN";
    els.keyStatus.textContent = `Health check failed: ${err.message}`;
  }
}

async function loadPresets() {
  const presets = await fetchJson("/api/presets");
  currentMode = presets.mode === "real" ? "real" : currentMode;
  signClips = Array.isArray(presets.signClips) ? presets.signClips : [];

  fillOptions(
    els.signClipSelect,
    signClips,
    (c) => c.id,
    (c) => c.label || c.id,
  );
  updateClipCard();

  const audioClips = Array.isArray(presets.audioClips) ? presets.audioClips : [];
  fillOptions(
    els.audioClipSelect,
    audioClips,
    (c) => c.id,
    (c) => c.label || c.id,
  );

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

  els.aText.textContent = lastAllegedTranslation;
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

  const isMock = data.mode === "mock" || speech.isMockPlaceholder === true;
  if (isMock) {
    els.aMockNote.hidden = false;
    els.aMockNote.textContent =
      "Mock mode: the MP3 above is a silent, valid MPEG placeholder (same silent file for every translation), not spoken audio. " +
      (speechSupported
        ? "Use Browser Speech Preview to hear the text via your browser voice."
        : "Your browser has no speechSynthesis support.");
  } else {
    els.aMockNote.hidden = false;
    els.aMockNote.textContent = "Real mode: the MP3 above is spoken audio returned by the Sign-Speak TTS endpoint.";
  }

  els.btnSpeakPreview.hidden = !speechSupported;

  setStatus(els.aStatus, "Translation and speech ready.", "");
  appendLog(
    "Direction A: Visitor signing to desk staff",
    lastAllegedTranslation,
    translation.model ? translation.model : "",
  );
}

async function submitDirectionA(event) {
  event.preventDefault();
  const clipId = els.signClipSelect.value;
  if (!clipId && !els.signFile.files.length) {
    setStatus(els.aStatus, "Select a preset clip first.", "error");
    return;
  }
  setBusy(els.btnA, true, "Translating");
  setStatus(els.aStatus, "Translating signing clip to English and speech.", "working");
  try {
    const body = { voice: els.voiceSelect.value };
    if (clipId) body.clipId = clipId;
    const data = await fetchJson("/api/bridge/sign-to-speech", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    renderDirectionA(data);
  } catch (err) {
    setStatus(els.aStatus, `Translation failed: ${err.message}`, "error");
  } finally {
    setBusy(els.btnA, false);
  }
}

function renderDirectionB(data) {
  const generation = data.generation || {};
  lastGeneration = generation;
  const segments = Array.isArray(generation.segments) ? generation.segments : [];
  const mode = data.mode || currentMode;
  const outputUrl = generation.output && generation.output.url ? String(generation.output.url) : "";
  const isRealVideo =
    mode === "real" && outputUrl.startsWith("https://") && !outputUrl.includes("placeholder.invalid");

  stopStage();
  if (isRealVideo) {
    els.realVideo.src = outputUrl;
    els.realVideo.hidden = false;
    els.stageMock.hidden = true;
    renderSegments(els.captionList, segments, -1);
    els.stageCaption.textContent = segments.map((s) => s.text || "").join(" ");
  } else {
    els.realVideo.removeAttribute("src");
    els.realVideo.hidden = true;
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
    setStatus(els.bStatus, "Audio transcribed and avatar signing generated.", "");
  } else {
    setStatus(els.bStatus, "Avatar signing generated. Press Play to animate the placeholder.", "");
  }

  const logText =
    (data.transcription && data.transcription.text) ||
    segments.map((s) => s.text || "").join(" ").trim() ||
    generation.gloss_hint ||
    generation.id ||
    "Generated avatar signing";
  appendLog("Direction B: Desk staff English to visitor", logText, generation.id || "");
}

async function submitDirectionB(event) {
  event.preventDefault();
  const useAudio = els.bModeAudio.checked;
  const avatar = els.avatarSelect.value || undefined;

  if (useAudio) {
    const audioPresetId = els.audioClipSelect.value;
    if (!audioPresetId && !els.audioFile.files.length) {
      setStatus(els.bStatus, "Select a spoken audio preset first.", "error");
      return;
    }
    setBusy(els.btnB, true, "Generating");
    setStatus(els.bStatus, "Transcribing spoken audio and generating the signing avatar.", "working");
    try {
      const body = { avatar };
      if (audioPresetId) body.audioPresetId = audioPresetId;
      const data = await fetchJson("/api/bridge/audio-to-sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      renderDirectionB(data);
    } catch (err) {
      setStatus(els.bStatus, `Generation failed: ${err.message}`, "error");
    } finally {
      setBusy(els.btnB, false);
    }
    return;
  }

  const text = els.englishText.value.trim();
  if (!text) {
    setStatus(els.bStatus, "Type an English message first.", "error");
    els.englishText.focus();
    return;
  }
  setBusy(els.btnB, true, "Generating");
  setStatus(els.bStatus, "Generating the signing avatar and timed captions.", "working");
  try {
    const data = await fetchJson("/api/bridge/english-to-sign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, avatar }),
    });
    renderDirectionB(data);
  } catch (err) {
    setStatus(els.bStatus, `Generation failed: ${err.message}`, "error");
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
  els.signFile.addEventListener("change", () => {
    const file = els.signFile.files[0];
    els.signFileName.textContent = file
      ? `Selected file (placeholder only, not uploaded): ${file.name}`
      : "No file chosen. This demo sends the selected preset clip; it never opens the camera.";
  });
  els.audioFile.addEventListener("change", () => {
    const file = els.audioFile.files[0];
    els.audioFileName.textContent = file
      ? `Selected file (placeholder only, preset still sent): ${file.name}`
      : "No file chosen. This demo sends the selected audio preset.";
  });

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

  els.btnClearLog.addEventListener("click", () => {
    els.logList.replaceChildren();
    if (els.logEmpty) els.logEmpty.hidden = false;
  });
}

async function init() {
  wireEvents();
  syncBMode();
  if (!speechSupported) els.btnSpeakPreview.hidden = true;
  await loadHealth();
  try {
    await loadPresets();
  } catch (err) {
    setStatus(els.aStatus, `Could not load presets: ${err.message}`, "error");
    setStatus(els.bStatus, `Could not load presets: ${err.message}`, "error");
  }
}

init();
