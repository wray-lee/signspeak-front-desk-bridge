import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const mockData = JSON.parse(
  await readFile(join(rootDir, "fixtures", "mock-data.json"), "utf8"),
);

export class SignSpeakError extends Error {
  constructor(status, body) {
    const apiErr = body?.error ?? {};
    super(apiErr.message || `Sign-Speak API error ${status}`);
    this.name = "SignSpeakError";
    this.status = status;
    this.body = body;
    this.code = apiErr.code ?? null;
    this.type = apiErr.type ?? null;
    this.param = apiErr.param ?? null;
    this.requestId = body?.request_id ?? null;
  }
}

function missingKeyBody() {
  return {
    error: {
      type: "authentication_error",
      code: "missing_api_key",
      message: "SIGNSPEAK_API_KEY is required when SIGNSPEAK_MODE=real",
      param: null,
    },
    request_id: "local_guard",
  };
}

function requireKey(config) {
  if (!config.apiKey) throw new SignSpeakError(401, missingKeyBody());
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function mockId(prefix) {
  return `${prefix}_mock_${randomBytes(6).toString("hex")}`;
}

function nowIso() {
  return new Date().toISOString();
}

function glossFor(text) {
  return String(text || "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function segmentsForText(text) {
  const helper = mockData.generationHelper || {};
  const wordsPerSegment = helper.wordsPerSegment || 4;
  const secondsPerWord = helper.secondsPerWord || 0.45;
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  const segments = [];
  let start = 0;
  for (let i = 0; i < words.length; i += wordsPerSegment) {
    const chunk = words.slice(i, i + wordsPerSegment).join(" ");
    const duration = Math.max(0.45, chunk.split(/\s+/).length * secondsPerWord);
    const end = start + duration;
    segments.push({ id: `seg_mock_${segments.length + 1}`, start, end, text: chunk });
    start = end;
  }
  if (!segments.length) {
    segments.push({ id: "seg_mock_1", start: 0, end: helper.minimumDurationSec || 1, text: "" });
  }
  return segments;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function parseError(res) {
  const text = await res.text().catch(() => "");
  try {
    return JSON.parse(text);
  } catch {
    return {
      error: {
        type: "api_error",
        code: `http_${res.status}`,
        message: text || res.statusText || "Sign-Speak API error",
        param: null,
      },
      request_id: res.headers.get("request-id") || null,
    };
  }
}

export function createSignSpeakClient(config) {
  const mode = config.mode === "real" ? "real" : "mock";
  const baseUrl = String(config.baseUrl || "https://api.sign-speak.com/v1").replace(/\/+$/, "");
  const pollIntervalMs = config.pollIntervalMs || 1500;
  const pollTimeoutMs = config.pollTimeoutMs || 120000;

  function authHeaders(extra = {}) {
    return {
      Authorization: `Bearer ${config.apiKey}`,
      ...extra,
    };
  }

  async function realFetch(path, init = {}) {
    const res = await fetch(`${baseUrl}${path}`, init);
    if (!res.ok) throw new SignSpeakError(res.status, await parseError(res));
    return res;
  }

  async function pollJob(createPath, body, getPathForId) {
    requireKey(config);
    const created = await realFetch(createPath, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    });
    let job = await created.json();
    const location = created.headers.get("location");
    const deadline = Date.now() + pollTimeoutMs;
    while (!["completed", "failed", "canceled"].includes(job.status)) {
      if (Date.now() > deadline) {
        throw new SignSpeakError(504, {
          error: {
            type: "api_error",
            code: "poll_timeout",
            message: `Timed out waiting for ${job.object || "job"} ${job.id || ""}`.trim(),
            param: null,
          },
          request_id: "local_guard",
        });
      }
      await sleep(pollIntervalMs);
      const pollPath = job.id ? getPathForId(job.id) : location;
      if (!pollPath) break;
      const res = await realFetch(pollPath.startsWith("http") ? pollPath.replace(baseUrl, "") : pollPath, {
        method: "GET",
        headers: authHeaders(),
      });
      job = await res.json();
    }
    if (job.status === "failed" || job.status === "canceled") {
      throw new SignSpeakError(422, {
        error: job.error || {
          type: "api_error",
          code: job.status,
          message: `Job ended with status ${job.status}`,
          param: null,
        },
        request_id: job.request_id || null,
      });
    }
    return job;
  }

  return {
    mode,

    async listAvatars() {
      if (mode === "mock") {
        const data = clone(mockData.avatars || []);
        return {
          object: "list",
          data,
          first_id: data[0]?.id || null,
          last_id: data[data.length - 1]?.id || null,
          has_more: false,
        };
      }
      requireKey(config);
      const res = await realFetch("/avatars", { method: "GET", headers: authHeaders() });
      return res.json();
    },

    async uploadFile({ buffer, fileName = "upload.bin", mimeType = "application/octet-stream", purpose = "input" } = {}) {
      if (mode === "mock") {
        const bytes = buffer ? Buffer.from(buffer).length : 0;
        return {
          id: mockId("file"),
          object: "file",
          bytes,
          status: "ready",
          mime_type: mimeType,
          duration_sec: bytes ? Math.max(1, bytes / 16000) : null,
          purpose,
          error: null,
          created_at: nowIso(),
          expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        };
      }
      requireKey(config);
      const form = new FormData();
      form.append("purpose", purpose);
      form.append("file", new Blob([buffer || new Uint8Array()], { type: mimeType }), fileName);
      const res = await realFetch("/files", {
        method: "POST",
        headers: authHeaders(),
        body: form,
      });
      return res.json();
    },

    async translateSign({ clipId, fileId, url, dataBase64, mimeType, hint } = {}) {
      if (mode === "mock") {
        const preset = (mockData.signClips || []).find((c) => c.id === clipId);
        if (preset) return clone(preset.translation);
        if (fileId) {
          const byFile = (mockData.signClips || []).find((c) => c.file_id === fileId);
          if (byFile) return clone(byFile.translation);
        }
        const text = "Hello. How can I help you at the front desk today?";
        return {
          id: mockId("slrtx"),
          object: "sign.translation",
          model: "iris.5.glance",
          status: "completed",
          created_at: nowIso(),
          started_at: nowIso(),
          completed_at: nowIso(),
          error: null,
          metadata: { mock: true, hint: hint || null },
          sign_language: "ase",
          language: "en",
          text,
          confidence: 0.9,
          segments: segmentsForText(text),
          caption_file: null,
          usage: { input_seconds: 3.0 },
        };
      }
      requireKey(config);
      const input = fileId ? { file_id: fileId } : url ? { url } : { data: dataBase64, mime_type: mimeType };
      return pollJob(
        "/sign/translations",
        { model: "iris.5.glance", input, ...(hint ? { hint } : {}) },
        (id) => `/sign/translations/${id}`,
      );
    },

    async generateSign({ text, segments, fileId, avatar = "default-female", size = "720p", background = "original", backgroundColor, metadata } = {}) {
      let inputText = text || "";
      if (!inputText && Array.isArray(segments)) {
        inputText = segments.map((s) => s.text || "").join(" ").trim();
      }
      if (mode === "mock") {
        const segs = Array.isArray(segments) && segments.length ? clone(segments) : segmentsForText(inputText);
        const duration = segs.length ? segs[segs.length - 1].end : 1;
        return {
          id: mockId("slggen"),
          object: "sign.generation",
          model: "slg.3.md",
          avatar,
          size,
          background,
          background_color: backgroundColor || null,
          status: "completed",
          created_at: nowIso(),
          started_at: nowIso(),
          completed_at: nowIso(),
          error: null,
          metadata: metadata || { mock: true },
          output: {
            file_id: mockId("file"),
            url: `https://placeholder.invalid/sign-generations/${mockId("mock")}.mp4`,
            expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
            mime_type: "video/mp4",
            duration_sec: duration,
          },
          segments: segs,
          gloss_hint: glossFor(inputText),
          usage: { input_seconds: duration },
        };
      }
      requireKey(config);
      const input = fileId ? { file_id: fileId } : Array.isArray(segments) && segments.length ? { segments } : { text: inputText };
      return pollJob(
        "/sign/generations",
        {
          model: "slg.3.md",
          input,
          avatar,
          size,
          ...(background ? { background } : {}),
          ...(backgroundColor ? { background_color: backgroundColor } : {}),
          ...(metadata ? { metadata } : {}),
        },
        (id) => `/sign/generations/${id}`,
      );
    },

    async textToSpeech({ input, voice = "default-female", language = "en" } = {}) {
      if (mode === "mock") {
        return readFile(join(rootDir, "fixtures", "mock-tts.mp3"));
      }
      requireKey(config);
      const res = await realFetch("/audio/speech", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ model: "tts.1", input, voice, language }),
      });
      return Buffer.from(await res.arrayBuffer());
    },

    async transcribeAudio({ audioPresetId, fileId, url, dataBase64, mimeType, language = "en" } = {}) {
      if (mode === "mock") {
        const preset = (mockData.audioClips || []).find((c) => c.id === audioPresetId);
        if (preset) return clone(preset.transcription);
        if (fileId) {
          const byFile = (mockData.audioClips || []).find((c) => c.file_id === fileId);
          if (byFile) return clone(byFile.transcription);
        }
        const text = "Hello and welcome. How may I help you today?";
        return {
          id: mockId("asrtx"),
          object: "audio.transcription",
          model: "asr.1",
          status: "completed",
          created_at: nowIso(),
          started_at: nowIso(),
          completed_at: nowIso(),
          error: null,
          metadata: { mock: true },
          language: "en",
          text,
          confidence: null,
          segments: segmentsForText(text),
          caption_file: null,
          usage: { input_seconds: 3.0 },
        };
      }
      requireKey(config);
      const input = fileId ? { file_id: fileId } : url ? { url } : { data: dataBase64, mime_type: mimeType };
      return pollJob(
        "/audio/transcriptions",
        { model: "asr.1", input, language, response_format: "json" },
        (id) => `/audio/transcriptions/${id}`,
      );
    },

    async createRealtimeClientSecret(body = {}) {
      if (mode === "mock") {
        return {
          value: `s8k_cs_mock_${randomBytes(12).toString("hex")}`,
          expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
          ice_servers: [],
        };
      }
      requireKey(config);
      const res = await realFetch("/realtime/client_secrets", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(body || {}),
      });
      return res.json();
    },
  };
}
