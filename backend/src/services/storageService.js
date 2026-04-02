import fs from "node:fs";
import path from "node:path";

const dataDir = path.resolve(process.cwd(), "data");

function ensureDataDir() {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
}

function recordPath(videoId) {
  return path.join(dataDir, `${videoId}.json`);
}

export async function initVideoRecord({ videoId, filePath, durationSec }) {
  ensureDataDir();
  const p = recordPath(videoId);
  const existing = safeReadJson(p);
  if (existing && existing.status && existing.status !== "error") return existing;

  const record = {
    videoId,
    filePath,
    durationSec,
    status: "uploaded",
    createdAt: Date.now(),
    analysis: null,
    suggestions: null,
    error: null,
  };

  await fs.promises.writeFile(p, JSON.stringify(record, null, 2), "utf-8");
  return record;
}

export async function getVideoRecord(videoId) {
  ensureDataDir();
  const rec = safeReadJson(recordPath(videoId));
  if (!rec) throw new Error(`Unknown videoId: ${videoId}`);
  return rec;
}

export async function updateVideoRecord(videoId, updater) {
  const current = await getVideoRecord(videoId);
  const next = await updater(current);
  ensureDataDir();
  await fs.promises.writeFile(recordPath(videoId), JSON.stringify(next, null, 2), "utf-8");
  return next;
}

function safeReadJson(p) {
  try {
    if (!fs.existsSync(p)) return null;
    const text = fs.readFileSync(p, "utf-8");
    return JSON.parse(text);
  } catch {
    return null;
  }
}

