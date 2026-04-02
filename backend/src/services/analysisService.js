import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { extractFrames, detectScenes } from "./ffmpegService.js";
import { updateVideoRecord, getVideoRecord } from "./storageService.js";

const FRAME_INTERVAL_SEC = 2; // 1-2s requested; using 2s for speed.
const SCENE_THRESHOLD = 0.4;
const SEGMENT_LENGTH_SEC = 7; // 5-10s requested.

const MOTION_W = 160;
const MOTION_H = 90;

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function meanAbsDiff01(bufA, bufB) {
  // Both buffers are expected to be equal length.
  let sum = 0;
  const len = Math.min(bufA.length, bufB.length);
  for (let i = 0; i < len; i++) {
    sum += Math.abs(bufA[i] - bufB[i]);
  }
  // 0..255
  return (sum / len) / 255;
}

function listJpegFiles(dir) {
  const files = fs.readdirSync(dir);
  return files
    .filter((f) => f.toLowerCase().endsWith(".jpg") || f.toLowerCase().endsWith(".jpeg"))
    .sort();
}

export async function analyzeVideo({ videoId, filePath: explicitFilePath, durationSec: explicitDurationSec } = {}) {
  if (!videoId) throw new Error("Missing videoId.");

  const initial = explicitFilePath && explicitDurationSec
    ? {
        status: "uploaded",
        videoId,
        filePath: explicitFilePath,
        durationSec: explicitDurationSec,
      }
    : null;

  return updateVideoRecord(videoId, async (record) => {
    const filePath = explicitFilePath || record.filePath;
    const durationSec = explicitDurationSec || record.durationSec;
    if (!filePath) throw new Error(`No filePath for videoId=${videoId}`);
    if (!durationSec || !Number.isFinite(durationSec)) throw new Error(`No durationSec for videoId=${videoId}`);

    if (record.analysis && record.analysis.status === "ready") {
      return record;
    }

    record.status = "analyzing";
    record.error = null;
    record.analysis = null;

    const inputPath = filePath;
    const framesDir = path.resolve(process.cwd(), "uploads", `${videoId}_frames`);
    await fs.promises.rm(framesDir, { recursive: true, force: true });
    await fs.promises.mkdir(framesDir, { recursive: true });

    const sceneTimesPromise = detectScenes({
      inputPath,
      threshold: SCENE_THRESHOLD,
    });

    // Extract frames at fixed interval (approx) and small resolution for speed.
    const fpsRational = `1/${FRAME_INTERVAL_SEC}`;
    await extractFrames({
      inputPath,
      outputDir: framesDir,
      fps: fpsRational,
      width: MOTION_W,
      height: MOTION_H,
    });

    const sceneTimes = await sceneTimesPromise;

    // Decode frame sequence once, then compute frame-to-frame differences.
    const framePaths = listJpegFiles(framesDir);
    const frameBuffers = [];
    for (const p of framePaths) {
      const full = path.join(framesDir, p);
      const buf = await sharp(full).grayscale().raw().toBuffer();
      frameBuffers.push(buf);
    }

    // Compute motion intensity as mean absolute difference between consecutive frames.
    const motionSeries = [];
    for (let i = 1; i < frameBuffers.length; i++) {
      const motion = meanAbsDiff01(frameBuffers[i - 1], frameBuffers[i]);
      const timeSec = i * FRAME_INTERVAL_SEC;
      motionSeries.push({ timeSec, motionScore: motion });
    }

    // Segment and compute heuristic scores.
    const segments = [];
    const cutThreshold = 0.35;
    const highlightThreshold = 0.65;

    const motionScoreForRange = (startSec, endSec) => {
      const values = motionSeries
        .filter((m) => m.timeSec >= startSec && m.timeSec < endSec)
        .map((m) => m.motionScore);
      if (values.length === 0) return 0;
      return values.reduce((a, b) => a + b, 0) / values.length;
    };

    for (let i = 0, startSec = 0; startSec < durationSec; i++, startSec += SEGMENT_LENGTH_SEC) {
      const endSec = Math.min(durationSec, startSec + SEGMENT_LENGTH_SEC);
      const motionAvg = motionScoreForRange(startSec, endSec);
      const sceneCount = sceneTimes.filter((t) => t >= startSec && t < endSec).length;
      // Normalize by segment length so values remain stable across durations.
      const sceneVariationScore = clamp01(sceneCount / Math.max(1, SEGMENT_LENGTH_SEC / 2));

      // Heuristic engagement: high motion + frequent scenes tends to be engaging.
      const engagement = clamp01(motionAvg * 0.65 + sceneVariationScore * 0.35);

      let heuristicType = null;
      let heuristicConfidence = 0;
      if (engagement < cutThreshold) {
        heuristicType = "CUT";
        heuristicConfidence = clamp01(0.5 + (cutThreshold - engagement) / cutThreshold / 2);
      } else if (engagement > highlightThreshold) {
        heuristicType = "HIGHLIGHT";
        heuristicConfidence = clamp01(0.5 + (engagement - highlightThreshold) / (1 - highlightThreshold) / 2);
      }

      segments.push({
        index: i,
        startSec,
        endSec,
        motionAvg,
        sceneVariationScore,
        sceneChangeCount: sceneCount,
        engagement,
        heuristicType,
        heuristicConfidence,
      });
    }

    const result = {
      status: "ready",
      params: {
        frameIntervalSec: FRAME_INTERVAL_SEC,
        segmentLengthSec: SEGMENT_LENGTH_SEC,
        sceneThreshold: SCENE_THRESHOLD,
        motionResolution: { w: MOTION_W, h: MOTION_H },
      },
      durationSec,
      sceneChangeTimesSec: sceneTimes,
      motionSeriesCount: motionSeries.length,
      segments,
    };

    return {
      ...record,
      status: "analyzed",
      analysis: {
        status: "ready",
        result,
      },
    };
  });
}

