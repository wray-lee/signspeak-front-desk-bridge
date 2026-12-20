import { createServer as createHttpServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { loadConfig, publicConfigSummary } from "./config.mjs";
import { createSignSpeakClient, SignSpeakError } from "./signspeak-client.mjs";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(rootDir, "public");
const mockData = JSON.parse(await readFile(join(rootDir, "fixtures", "mock-data.json"), "utf8"));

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

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_AUDIO_CACHE = 32;

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res, status, body) {
  sendJson(res, status, body);
}

function errorBody(status, type, code, message) {
  return { error: { type, code, message, param: null }, request_id: "local" };
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      const err = new SignSpeakError(413, errorBody(413, "invalid_request_error", "body_too_large", "Request body exceeds 4 MB limit"));
      throw err;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new SignSpeakError(400, errorBody(400, "invalid_request_error", "invalid_json", "Request body must be valid JSON"));
  }
}

export function createServer(config) {
  const cfg = config || loadConfig();
  const client = createSignSpeakClient(cfg);
  const audioCache = new Map();

  function cacheAudio(buffer) {
    const audioId = `audio_${randomBytes(8).toString("hex")}`;
    audioCache.set(audioId, buffer);
    while (audioCache.size > MAX_AUDIO_CACHE) {
      const oldest = audioCache.keys().next().value;
      audioCache.delete(oldest);
    }
    return audioId;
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
          "/api/realtime/session",
          "/api/audio/:audioId",
        ],
      });
      return;
    }

    if (pathname === "/api/presets" && req.method === "GET") {
      const avatars = await client.listAvatars().catch((e) => {
        if (e instanceof SignSpeakError) throw e;
        throw e;
      });
      sendJson(res, 200, {
        mode: cfg.mode,
        signClips: mockData.signClips || [],
        audioClips: mockData.audioClips || [],
        avatars,
      });
      return;
    }

    const audioMatch = pathname.match(/^\/api\/audio\/([^/]+)$/);
    if (audioMatch && req.method === "GET") {
      const audioId = decodeURIComponent(audioMatch[1]);
      const buffer = audioCache.get(audioId);
      if (!buffer) {
        sendError(res, 404, errorBody(404, "invalid_request_error", "audio_not_found", "Audio not found"));
        return;
      }
      res.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": buffer.length });
      res.end(buffer);
      return;
    }

    if (pathname === "/api/bridge/sign-to-speech" && req.method === "POST") {
      const body = await readJsonBody(req);
      const voice = body.voice || "default-female";
      const translation = await client.translateSign({
        clipId: body.clipId,
        fileId: body.fileId,
        url: body.url,
        dataBase64: body.dataBase64,
        mimeType: body.mimeType,
        hint: body.hint,
      });
      const speechBuffer = await client.textToSpeech({ input: translation.text, voice });
      const audioId = cacheAudio(speechBuffer);
      sendJson(res, 200, {
        mode: cfg.mode,
        direction: "A",
        translation,
        speech: {
          audioId,
          audioUrl: `/api/audio/${audioId}`,
          mimeType: "audio/mpeg",
          bytes: speechBuffer.length,
          voice,
          isMockPlaceholder: cfg.mode === "mock",
        },
      });
      return;
    }

    if (pathname === "/api/bridge/english-to-sign" && req.method === "POST") {
      const body = await readJsonBody(req);
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) {
        sendError(res, 400, errorBody(400, "invalid_request_error", "invalid_parameter", "text is required and must be non-empty"));
        return;
      }
      if (text.length > 10000) {
        sendError(res, 400, errorBody(400, "invalid_request_error", "text_too_long", "text must be at most 10000 characters"));
        return;
      }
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
      const body = await readJsonBody(req);
      const transcription = await client.transcribeAudio({
        audioPresetId: body.audioPresetId,
        fileId: body.fileId,
        url: body.url,
        dataBase64: body.dataBase64,
        mimeType: body.mimeType,
      });
      const generation = await client.generateSign({
        input: { text: transcription.text },
        text: transcription.text,
        avatar: body.avatar,
      });
      sendJson(res, 200, { mode: cfg.mode, direction: "B", transcription, generation });
      return;
    }

    if (pathname === "/api/realtime/session" && req.method === "POST") {
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch {
        body = {};
      }
      const secret = await client.createRealtimeClientSecret(body);
      sendJson(res, 200, { mode: cfg.mode, ...secret });
      return;
    }

    sendError(res, 404, errorBody(404, "invalid_request_error", "not_found", "Not found"));
  }

  async function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel === "/") rel = "/index.html";
    const filePath = resolve(publicDir, "." + normalize(rel));
    if (!(filePath === publicDir || filePath.startsWith(publicDir + sep))) {
      sendError(res, 403, errorBody(403, "invalid_request_error", "forbidden", "Forbidden"));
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
      sendError(res, 404, errorBody(404, "invalid_request_error", "not_found", "Not found"));
    }
  }

  const server = createHttpServer(async (req, res) => {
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
        sendError(res, err.status || 400, err.body || errorBody(err.status || 400, err.type || "api_error", err.code || "error", err.message));
      } else {
        sendError(res, 500, errorBody(500, "api_error", "internal_error", err?.message || "Internal server error"));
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
  server.listen(cfg.port, () => {
    console.log(`Sign-Speak bridge listening on http://127.0.0.1:${cfg.port} mode=${cfg.mode}`);
  });
}
