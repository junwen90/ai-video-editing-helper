import express from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { v4 as uuidv4 } from "uuid";
import { analyzeVideo } from "./services/analysisService.js";
import { getSuggestions, getLiveSuggestion, getChatAnswer } from "./services/suggestionService.js";
import { getDurationSec } from "./utils/ffprobe.js";
import { initVideoRecord } from "./services/storageService.js";

const router = express.Router();

const uploadsDir = path.resolve(process.cwd(), "uploads");
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || "") || ".mp4";
    const videoId = req._videoId || uuidv4();
    req._videoId = videoId;
    cb(null, `${videoId}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 1024 * 1024 * 1024 * 2 }, // ~2GB cap
});

router.post("/upload", upload.single("video"), async (req, res) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: "Missing file (field name: video)." });
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (ext !== ".mp4") {
      fs.rmSync(file.path, { force: true });
      return res.status(400).json({ error: "Only MP4 uploads are supported." });
    }

    const videoId = (req._videoId || path.parse(file.filename).name).toString();
    const filePath = path.join(uploadsDir, file.filename);

    const durationSec = await getDurationSec(filePath);
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      fs.rmSync(filePath, { force: true });
      return res.status(400).json({ error: "Could not read video duration." });
    }
    if (durationSec > 20 * 60) {
      fs.rmSync(filePath, { force: true });
      return res.status(400).json({ error: "Video must be <= 20 minutes." });
    }

    await initVideoRecord({ videoId, filePath, durationSec });
    return res.json({
      videoId,
      durationSec,
      videoUrl: `/uploads/${file.filename}`,
      analysisStatus: "uploaded",
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Upload failed." });
  }
});

router.post("/analyze", async (req, res) => {
  try {
    const { videoId } = req.body || {};
    if (!videoId) return res.status(400).json({ error: "Missing videoId." });

    const result = await analyzeVideo({ videoId });
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Analyze failed." });
  }
});

router.post("/suggestions", async (req, res) => {
  try {
    const { videoId, kind } = req.body || {};
    if (!videoId) return res.status(400).json({ error: "Missing videoId." });

    const job = await (async () => {
      if (kind === "live") {
        const { positionSec, liveMotionIntensity, bias } = req.body || {};
        return getLiveSuggestion({
          videoId,
          positionSec,
          liveMotionIntensity,
          bias,
        });
      }

      if (kind === "chat") {
        const { question } = req.body || {};
        return getChatAnswer({ videoId, question });
      }

      return getSuggestions({ videoId, bias: req.body?.bias });
    })();

    return res.json(job);
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Suggestions failed." });
  }
});

export const apiRouter = router;

