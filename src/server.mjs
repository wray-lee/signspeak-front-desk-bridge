import { createServer as createHttpServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { loadConfig, publicConfigSummary } from "./config.mjs";
import { createSignSpeakClient, SignSpeakError } from "./signspeak-client.mjs";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(rootDir, "public");
const fixturesDir = join(rootDir, "fixtures");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const VIDEO_MIME = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const AUDIO_MIME = new Set([
  "audio/mpeg", "audio/mp3", "audio/wav", "audio/wave", "audio/x-wav",
  "audio/webm", "audio/ogg", "audio/mp4", "audio/m4a", "audio/x-m4a",
]);
const VOICES = new Set(["default-female", "default-male"]);
const MAX_AUDIO_CACHE = 32;
const AVATAR_CACHE_MS = 10 * 60 * 1000;

function baseMime(mime) {
  return String(mime || "").toLowerCase().split(";")[0].trim();
}

function applySecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; media-src 'self' https: blob:; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  );
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function errorBody(type, code, message) {
  return { error: { type, code, message, param: null }, request_id: "local" };
}

function sendError(res, status, body) {
  if (res.headersSent) return;
  sendJson(res, status, body);
}

export function createServer(config) {
  const cfg = { ...loadConfig(), ...(config || {}) };
  cfg.host = cfg.host || "127.0.0.1";
  cfg.port = cfg.port ?? 3847;
  cfg.rateLimitPerMin = cfg.rateLimitPerMin ?? 10;
  cfg.dailyRequestCap = cfg.dailyRequestCap ?? 200;
  cfg.maxMediaBytes = cfg.maxMediaBytes ?? 4 * 1024 * 1024;
  cfg.trustProxy = cfg.trustProxy === true;
  const client = createSignSpeakClient(cfg);
  const audioCache = new Map();

  let mockData = { signClips: [], audioClips: [] };
  try {
    mockData = JSON.parse(readFileSync(join(fixturesDir, "mock-data.json"), "utf8"));
  } catch { /* serve empty presets if fixture unreadable */ }

  // ---- rate limit + daily cap (in-memory, per instance) ----
  const rateMap = new Map(); // ip -> timestamps[]
  const daily = { date: "", count: 0 };

  function clientIp(req) {
    if (cfg.trustProxy) {
      const xff = req.headers["x-forwarded-for"];
      const first = Array.isArray(xff) ? xff[0] : xff;
      if (first) return String(first).split(",")[0].trim() || "unknown";
    }
    return req.socket?.remoteAddress || "unknown";
  }

  function pruneRate(now) {
    const cutoff = now - 60000;
    for (const [ip, arr] of rateMap) {
      const kept = arr.filter((t) => t > cutoff);
      if (kept.length) rateMap.set(ip, kept); else rateMap.delete(ip);
    }
  }

  // Returns true if allowed (and records), false if a 429 was already sent.
  function guardBridge(req, res) {
    const now = Date.now();
    pruneRate(now);
    const ip = clientIp(req);
    const arr = rateMap.get(ip) || [];
    const limit = cfg.rateLimitPerMin;
    if (limit > 0 && arr.length >= limit) {
      const retryAfter = Math.max(1, Math.ceil((arr[0] + 60000 - now) / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      sendError(res, 429, errorBody("rate_limit_error", "rate_limit_exceeded", "Too many requests, retry later"));
      return false;
    }
    const today = new Date(now).toISOString().slice(0, 10);
    if (daily.date !== today) { daily.date = today; daily.count = 0; }
    if (daily.count >= cfg.dailyRequestCap) {
      sendError(res, 429, errorBody("rate_limit_error", "daily_cap_exceeded", "Daily request cap exceeded"));
      return false;
    }
    arr.push(now);
    rateMap.set(ip, arr);
    daily.count += 1;
    return true;
  }

  function cacheAudio(buffer) {
    const audioId = `audio_${randomBytes(8).toString("hex")}`;
    audioCache.set(audioId, buffer);
    while (audioCache.size > MAX_AUDIO_CACHE) {
      audioCache.delete(audioCache.keys().next().value);
    }
    return audioId;
  }

  async function readJsonBody(req, maxBytes) {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > maxBytes) { tooLarge = true; continue; }
      chunks.push(chunk);
    }
    if (tooLarge) {
      throw new SignSpeakError(413, errorBody("invalid_request_error", "body_too_large", "Request body too large"));
    }
    if (!chunks.length) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new SignSpeakError(400, errorBody("invalid_request_error", "invalid_json", "Request body must be valid JSON"));
    }
  }

  function scrub(text) {
    let out = String(text ?? "");
    if (cfg.apiKey) out = out.split(cfg.apiKey).join("[redacted]");
    return out;
  }

  function invalidParam(res, message) {
    sendError(res, 400, errorBody("invalid_request_error", "invalid_parameter", message));
  }

  // Returns true if avatar is acceptable (absent is fine).
  function avatarOk(res, avatar) {
    if (avatar === undefined) return true;
    if (typeof avatar !== "string" || avatar.length > 64 || !/^[A-Za-z0-9_-]+$/.test(avatar)) {
      invalidParam(res, "avatar must be a string of at most 64 alphanumeric, dash or underscore characters");
      return false;
    }
    return true;
  }

  // Validate base64 media. Sends error and returns {buffer} or {response sent}.
  function decodeMedia(res, dataBase64, mimeType, allowlist) {
    const mime = baseMime(mimeType);
    if (!allowlist.has(mime)) {
      sendError(res, 415, errorBody("invalid_request_error", "unsupported_media_type", "Unsupported media type"));
      return null;
    }
    if (typeof dataBase64 !== "string" || !dataBase64.trim()) {
      invalidParam(res, "dataBase64 is required and must be non-empty");
      return null;
    }
    const compact = dataBase64.replace(/\s+/g, "");
    if (compact.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
      invalidParam(res, "dataBase64 is not valid base64");
      return null;
    }
    const buffer = Buffer.from(compact, "base64");
    if (buffer.length === 0) {
      invalidParam(res, "dataBase64 is required and must be non-empty");
      return null;
    }
    if (buffer.length > cfg.maxMediaBytes) {
      sendError(res, 413, errorBody("invalid_request_error", "media_too_large", "Media exceeds maximum size"));
      return null;
    }
    return { buffer, mime };
  }

  function resolveFixture(file) {
    if (typeof file !== "string" || !file) return null;
    const resolved = resolve(fixturesDir, file);
    if (!(resolved.startsWith(fixturesDir + sep))) return null;
    return resolved;
  }

  async function fixtureFile(clip) {
    const p = resolveFixture(clip?.file);
    if (!p) return null;
    try {
      const info = await stat(p);
      if (!info.isFile()) return null;
      return { path: p, data: await readFile(p) };
    } catch {
      return null;
    }
  }

  function serveBytesWithRange(req, res, data, contentType) {
    const range = req.headers.range;
    const m = typeof range === "string" && range.match(/^bytes=(\d*)-(\d*)$/);
    if (m && (m[1] || m[2]) && data.length > 0) {
      let start, end;
      if (!m[1]) {
        const suffix = Number.parseInt(m[2], 10);
        if (Number.isSafeInteger(suffix) && suffix > 0) {
          start = Math.max(0, data.length - suffix);
          end = data.length - 1;
        }
      } else {
        start = Number.parseInt(m[1], 10);
        end = m[2] ? Math.min(Number.parseInt(m[2], 10), data.length - 1) : data.length - 1;
      }
      if (start !== undefined && Number.isSafeInteger(start) && start < data.length && end >= start) {
        const slice = data.subarray(start, end + 1);
        res.writeHead(206, {
          "Content-Type": contentType,
          "Content-Length": slice.length,
          "Content-Range": `bytes ${start}-${end}/${data.length}`,
          "Accept-Ranges": "bytes",
        });
        res.end(slice);
        return;
      }
    }
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": data.length,
      "Accept-Ranges": "bytes",
    });
    res.end(data);
  }

  async function serveFixture(req, res, clips, id, contentType) {
    const clip = (clips || []).find((c) => c.id === id);
    const f = clip ? await fixtureFile(clip) : null;
    if (!f) {
      sendError(res, 404, errorBody("invalid_request_error", "clip_not_found", "Clip not found"));
      return;
    }
    serveBytesWithRange(req, res, f.data, contentType);
  }

  // ---- avatars cache (10 min) ----
  let avatarCacheVal = null;
  let avatarCacheAt = 0;
  async function getAvatars() {
    if (avatarCacheVal !== null && Date.now() - avatarCacheAt < AVATAR_CACHE_MS) return avatarCacheVal;
    const avatars = await client.listAvatars();
    avatarCacheVal = avatars;
    avatarCacheAt = Date.now();
    return avatars;
  }

  function withPreview(clips, kind) {
    return (clips || []).map((clip) => {
      const p = resolveFixture(clip.file);
      if (p && existsSync(p)) {
        return { ...clip, previewUrl: `/api/fixtures/${kind}/${encodeURIComponent(clip.id)}` };
      }
      return clip;
    });
  }

  async function handleApi(req, res, pathname) {
    if (pathname === "/api/health" && req.method === "GET") {
      sendJson(res, 200, {
        ok: true,
        ...publicConfigSummary(cfg),
        endpoints: [
          "/api/health",
          "/api/presets",
          "/api/bridge/sign-to-speech",
          "/api/bridge/english-to-sign",
          "/api/bridge/audio-to-sign",
          "/api/audio/:audioId",
        ],
      });
      return;
    }

    if (pathname === "/api/presets" && req.method === "GET") {
      const avatars = await getAvatars();
      sendJson(res, 200, {
        mode: cfg.mode,
        signClips: withPreview(mockData.signClips, "sign"),
        audioClips: withPreview(mockData.audioClips, "audio"),
        avatars,
      });
      return;
    }

    const signFixture = pathname.match(/^\/api\/fixtures\/sign\/([^/]+)$/);
    if (signFixture && req.method === "GET") {
      let id = "";
      try { id = decodeURIComponent(signFixture[1]); } catch { id = ""; }
      await serveFixture(req, res, mockData.signClips, id, "video/mp4");
      return;
    }
    const audioFixture = pathname.match(/^\/api\/fixtures\/audio\/([^/]+)$/);
    if (audioFixture && req.method === "GET") {
      let id = "";
      try { id = decodeURIComponent(audioFixture[1]); } catch { id = ""; }
      await serveFixture(req, res, mockData.audioClips, id, "audio/mpeg");
      return;
    }

    const audioMatch = pathname.match(/^\/api\/audio\/([^/]+)$/);
    if (audioMatch && req.method === "GET") {
      let audioId = "";
      try { audioId = decodeURIComponent(audioMatch[1]); } catch { audioId = ""; }
      const buffer = audioCache.get(audioId);
      if (!buffer) {
        sendError(res, 404, errorBody("invalid_request_error", "audio_not_found", "Audio not found"));
        return;
      }
      res.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": buffer.length });
      res.end(buffer);
      return;
    }

    if (pathname === "/api/bridge/sign-to-speech" && req.method === "POST") {
      if (!guardBridge(req, res)) return;
      const body = await readJsonBody(req, 6 * 1024 * 1024);
      const voice = body.voice ?? "default-female";
      if (!VOICES.has(voice)) {
        invalidParam(res, "voice must be default-female or default-male");
        return;
      }
      let translation;
      if (body.clipId) {
        const clip = (mockData.signClips || []).find((c) => c.id === body.clipId);
        if (!clip) {
          sendError(res, 404, errorBody("invalid_request_error", "clip_not_found", "Clip not found"));
          return;
        }
        if (cfg.mode === "real") {
          const f = await fixtureFile(clip);
          if (!f) {
            sendError(res, 404, errorBody("invalid_request_error", "clip_not_found", "Clip not found"));
            return;
          }
          translation = await client.translateSign({
            dataBase64: f.data.toString("base64"),
            mimeType: "video/mp4",
            hint: body.hint,
          });
        } else {
          translation = await client.translateSign({ clipId: body.clipId, hint: body.hint });
        }
      } else if (body.dataBase64 && body.mimeType) {
        const decoded = decodeMedia(res, body.dataBase64, body.mimeType, VIDEO_MIME);
        if (!decoded) return;
        translation = await client.translateSign({
          dataBase64: body.dataBase64,
          mimeType: decoded.mime,
          hint: body.hint,
        });
      } else {
        invalidParam(res, "clipId or dataBase64 with mimeType is required");
        return;
      }
      const text = typeof translation?.text === "string" ? translation.text.trim() : "";
      let speech = null;
      if (text) {
        const speechBuffer = await client.textToSpeech({ input: text, voice });
        const audioId = cacheAudio(speechBuffer);
        speech = {
          audioId,
          audioUrl: `/api/audio/${audioId}`,
          mimeType: "audio/mpeg",
          bytes: speechBuffer.length,
          voice,
          isMockPlaceholder: cfg.mode === "mock",
        };
      }
      sendJson(res, 200, { mode: cfg.mode, direction: "A", translation, speech });
      return;
    }

    if (pathname === "/api/bridge/english-to-sign" && req.method === "POST") {
      if (!guardBridge(req, res)) return;
      const body = await readJsonBody(req, 64 * 1024);
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) {
        invalidParam(res, "text is required and must be non-empty");
        return;
      }
      if (text.length > 10000) {
        sendError(res, 400, errorBody("invalid_request_error", "text_too_long", "text must be at most 10000 characters"));
        return;
      }
      if (!avatarOk(res, body.avatar)) return;
      const generation = await client.generateSign({
        text,
        avatar: body.avatar,
        background: body.background,
        backgroundColor: body.backgroundColor,
      });
      sendJson(res, 200, { mode: cfg.mode, direction: "B", generation });
      return;
    }

    if (pathname === "/api/bridge/audio-to-sign" && req.method === "POST") {
      if (!guardBridge(req, res)) return;
      const body = await readJsonBody(req, 6 * 1024 * 1024);
      if (!avatarOk(res, body.avatar)) return;
      let transcription;
      if (body.audioPresetId) {
        const clip = (mockData.audioClips || []).find((c) => c.id === body.audioPresetId);
        if (!clip) {
          sendError(res, 404, errorBody("invalid_request_error", "clip_not_found", "Clip not found"));
          return;
        }
        if (cfg.mode === "real") {
          const f = await fixtureFile(clip);
          if (!f) {
            sendError(res, 404, errorBody("invalid_request_error", "clip_not_found", "Clip not found"));
            return;
          }
          transcription = await client.transcribeAudio({
            dataBase64: f.data.toString("base64"),
            mimeType: "audio/mpeg",
          });
        } else {
          transcription = await client.transcribeAudio({ audioPresetId: body.audioPresetId });
        }
      } else if (body.dataBase64 && body.mimeType) {
        const decoded = decodeMedia(res, body.dataBase64, body.mimeType, AUDIO_MIME);
        if (!decoded) return;
        transcription = await client.transcribeAudio({
          dataBase64: body.dataBase64,
          mimeType: decoded.mime,
        });
      } else {
        invalidParam(res, "audioPresetId or dataBase64 with mimeType is required");
        return;
      }
      if (typeof transcription?.text !== "string" || !transcription.text.trim()) {
        sendError(res, 422, errorBody("invalid_request_error", "empty_transcription", "Transcription produced no text"));
        return;
      }
      const generation = await client.generateSign({ text: transcription.text, avatar: body.avatar });
      sendJson(res, 200, { mode: cfg.mode, direction: "B", transcription, generation });
      return;
    }

    sendError(res, 404, errorBody("invalid_request_error", "not_found", "Not found"));
  }

  async function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel === "/") rel = "/index.html";
    const filePath = resolve(publicDir, "." + normalize(rel));
    if (!(filePath === publicDir || filePath.startsWith(publicDir + sep))) {
      sendError(res, 403, errorBody("invalid_request_error", "forbidden", "Forbidden"));
      return;
    }
    try {
      const info = await stat(filePath);
      if (!info.isFile()) throw new Error("not a file");
      const data = await readFile(filePath);
      const type = MIME_TYPES[extname(filePath).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": type, "Content-Length": data.length });
      res.end(data);
    } catch {
      sendError(res, 404, errorBody("invalid_request_error", "not_found", "Not found"));
    }
  }

  const server = createHttpServer(async (req, res) => {
    applySecurityHeaders(res);
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = url.pathname;
      if (pathname.startsWith("/api/")) {
        await handleApi(req, res, pathname);
      } else {
        await serveStatic(req, res, pathname);
      }
    } catch (err) {
      if (err instanceof SignSpeakError) {
        const e = err.body?.error || {};
        const body = {
          error: {
            type: scrub(e.type || err.type || "api_error"),
            code: scrub(e.code || err.code || "error"),
            message: scrub(e.message || err.message || "Request failed"),
            param: e.param ?? null,
          },
          request_id: err.body?.request_id ?? "local",
        };
        sendError(res, err.status || 400, body);
      } else {
        console.error(scrub(err?.stack || err?.message || String(err)));
        sendError(res, 500, {
          error: { type: "api_error", code: "internal_error", message: "Internal server error", param: null },
          request_id: "local",
        });
      }
    }
  });

  server.client = client;
  server.config = cfg;
  server.audioCache = audioCache;
  return server;
}

const isEntry = (() => {
  try {
    return import.meta.url === pathToFileURL(resolve(process.argv[1] || "")).href;
  } catch {
    return false;
  }
})();

if (isEntry) {
  const cfg = loadConfig();
  const server = createServer(cfg);
  server.listen(cfg.port, cfg.host, () => {
    console.log(`Sign-Speak bridge listening on http://${cfg.host}:${cfg.port} mode=${cfg.mode}`);
  });
}
