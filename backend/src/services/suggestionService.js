import { getVideoRecord, updateVideoRecord } from "./storageService.js";
import { callLLMSuggestions } from "./openaiService.js";

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function parseBias(bias) {
  // Expected:
  // { cutThresholdAdjust: number, highlightThresholdAdjust: number }
  const cutThresholdAdjust = Number(bias?.cutThresholdAdjust ?? 0);
  const highlightThresholdAdjust = Number(bias?.highlightThresholdAdjust ?? 0);
  return {
    cutThresholdAdjust: Number.isFinite(cutThresholdAdjust) ? cutThresholdAdjust : 0,
    highlightThresholdAdjust: Number.isFinite(highlightThresholdAdjust) ? highlightThresholdAdjust : 0,
  };
}

function baseThresholds() {
  return { cutThreshold: 0.35, highlightThreshold: 0.65 };
}

function computeThresholds(bias) {
  const { cutThreshold, highlightThreshold } = baseThresholds();
  const { cutThresholdAdjust, highlightThresholdAdjust } = parseBias(bias);
  return {
    cutThreshold: clamp01(cutThreshold + cutThresholdAdjust),
    highlightThreshold: clamp01(highlightThreshold + highlightThresholdAdjust),
  };
}

function buildHeuristicSuggestion({ segment }) {
  const { startSec, endSec, engagement, motionAvg, sceneVariationScore, heuristicType, heuristicConfidence } = segment;
  const timestamp_range = [startSec, endSec];

  const type = heuristicType;
  if (!type) return null;

  const reason =
    type === "CUT"
      ? `Low engagement: motion is relatively calm and scene changes are sparse (engagement=${engagement.toFixed(2)}).`
      : `High engagement moment: motion and scene variation suggest viewers will stay (engagement=${engagement.toFixed(2)}).`;

  const suggestion = type === "CUT"
    ? `Consider cutting or reducing this segment to tighten pacing.`
    : `Consider highlighting this segment with emphasis (e.g., overlay text, zoom, or stronger audio focus).`;

  return {
    timestamp_range,
    type,
    confidence: clamp01(heuristicConfidence ?? 0.55),
    reason,
    suggestion,
  };
}

function mergeWithBias({ segment, aiItem, bias }) {
  const thresholds = computeThresholds(bias);

  const engagement = segment.engagement;
  const heuristicType =
    engagement < thresholds.cutThreshold ? "CUT" : engagement > thresholds.highlightThreshold ? "HIGHLIGHT" : null;

  if (!aiItem) {
    const heuristic = buildHeuristicSuggestion({ segment });
    if (!heuristic) return null;
    return { ...heuristic, segmentIndex: segment.index };
  }

  // Nudge confidence towards the biased heuristic if the model's answer is near the boundary.
  const aiConf = clamp01(aiItem.confidence ?? 0.55);
  let confidence = aiConf;
  let type = aiItem.type;

  if (heuristicType && heuristicType === aiItem.type) {
    confidence = clamp01(aiConf + 0.08);
  } else if (heuristicType && heuristicType !== aiItem.type) {
    confidence = clamp01(aiConf - 0.12);

    // If personalization strongly disagrees, allow flipping for low-confidence AI picks.
    if (aiConf < 0.6) type = heuristicType;
  }

  return {
    ...aiItem,
    type,
    confidence,
    segmentIndex: segment.index,
  };
}

function normalizeSegmentForLLM(segment) {
  return {
    segmentIndex: segment.index,
    startSec: segment.startSec,
    endSec: segment.endSec,
    timestamp_range: [segment.startSec, segment.endSec],
    heuristicType: segment.heuristicType,
    heuristicConfidence: segment.heuristicConfidence,
    motionAvg: segment.motionAvg,
    sceneVariationScore: segment.sceneVariationScore,
    engagement: segment.engagement,
  };
}

export async function getSuggestions({ videoId, bias } = {}) {
  const record = await getVideoRecord(videoId);
  if (!record.analysis?.result) throw new Error(`Video ${videoId} has no analysis yet.`);
  const { segments } = record.analysis.result;

  const model = process.env.OPENAI_MODEL || "gpt-4.1-mini";

  // Choose candidates to keep tokens + time under control.
  const candidates = segments
    .filter((s) => s.heuristicType)
    .sort((a, b) => (b.heuristicConfidence ?? 0) - (a.heuristicConfidence ?? 0));

  // Limit to top N. Also include a small tail for context.
  const selected = candidates.slice(0, 42);

  if (!record.suggestions || record.suggestions.status !== "ai-ready") {
    const systemPrompt = [
      "You are an expert video editor and story producer.",
      "You will be given multiple video segments with computed engagement signals.",
      "Decide whether each segment should be CUT (reduce / remove / tighten) or HIGHLIGHT (emphasize / keep / spotlight).",
      "You must return strictly valid JSON matching the schema.",
      "Keep each reason short but specific, referencing pacing and viewer interest.",
    ].join(" ");

    const userPrompt = JSON.stringify(
      {
        durationSec: record.durationSec,
        selectedSegments: selected.map(normalizeSegmentForLLM),
        task: "Return JSON with an array named suggestions. Each element must include: segmentIndex, timestamp_range, type, confidence, reason, suggestion.",
      },
      null,
      2,
    );

    let aiByIndex = new Map();
    try {
      const llm = await callLLMSuggestions({
        model,
        systemPrompt,
        userPrompt,
      });

      const aiSuggestions = llm?.suggestions;
      if (!Array.isArray(aiSuggestions)) {
        throw new Error("OpenAI returned unexpected structure for suggestions.");
      }

      aiByIndex = new Map(aiSuggestions.map((s) => [s.segmentIndex, s]));
    } catch (err) {
      // If the OpenAI call fails, fall back to heuristic-only suggestions so the app remains usable.
      aiByIndex = new Map();
    }

    const mergedItems = segments
      .map((seg) => {
        const heuristicItem = buildHeuristicSuggestion({ segment: seg });
        const aiItem = aiByIndex.get(seg.index) || null;
        if (!heuristicItem && !aiItem) return null;

        if (!aiItem && heuristicItem) return { ...heuristicItem, segmentIndex: seg.index };

        if (aiItem && !heuristicItem) {
          const aiConf = clamp01(aiItem.confidence ?? 0.55);
          return {
            timestamp_range: aiItem.timestamp_range,
            type: aiItem.type,
            confidence: aiConf,
            reason: aiItem.reason,
            suggestion: aiItem.suggestion,
            segmentIndex: seg.index,
          };
        }

        // Both exist.
        const aiConf = clamp01(aiItem.confidence ?? 0.55);
        const heuristicConf = heuristicItem?.confidence ?? seg.heuristicConfidence ?? 0.5;
        const chosenType = aiConf >= heuristicConf + 0.08 ? aiItem.type : heuristicItem.type;
        const confidence = clamp01(Math.max(heuristicConf, aiConf));

        return {
          timestamp_range: aiItem.timestamp_range || heuristicItem.timestamp_range,
          type: chosenType,
          confidence,
          reason: aiItem.reason || heuristicItem.reason,
          suggestion: aiItem.suggestion || heuristicItem.suggestion,
          segmentIndex: seg.index,
        };
      })
      .filter(Boolean);

    await updateVideoRecord(videoId, (r) => ({
      ...r,
      suggestions: {
        status: "ai-ready",
        aiModel: model,
        updatedAt: Date.now(),
        items: mergedItems,
      },
    }));
  }

  const updated = await getVideoRecord(videoId);
  const items = updated.suggestions?.items || [];

  const biasAdjusted = items
    .map((item) => {
      const seg = segments[item.segmentIndex];
      if (!seg) return null;
      return mergeWithBias({ segment: seg, aiItem: item, bias });
    })
    .filter(Boolean);

  // Return only the items adjusted by bias; keep stable ordering by start time.
  biasAdjusted.sort((a, b) => a.timestamp_range[0] - b.timestamp_range[0]);
  return { videoId, status: "ready", suggestions: biasAdjusted };
}

export async function getLiveSuggestion({ videoId, positionSec, liveMotionIntensity, bias } = {}) {
  if (!Number.isFinite(Number(positionSec))) throw new Error("positionSec must be a number.");
  const pos = Number(positionSec);
  const record = await getVideoRecord(videoId);
  const { segments } = record.analysis?.result || {};
  if (!segments?.length) throw new Error(`Video ${videoId} has no analysis yet.`);

  const nearest = (() => {
    let best = segments[0];
    let bestDist = Infinity;
    for (const s of segments) {
      const center = (s.startSec + s.endSec) / 2;
      const d = Math.abs(center - pos);
      if (d < bestDist) {
        bestDist = d;
        best = s;
      }
    }
    return best;
  })();

  const liveMotion = clamp01(Number(liveMotionIntensity ?? nearest.motionAvg));
  // Estimate live engagement by mixing current motion with segment's scene variation.
  const liveEngagement = clamp01(liveMotion * 0.65 + nearest.sceneVariationScore * 0.35);

  const thresholds = computeThresholds(bias);
  const type = liveEngagement < thresholds.cutThreshold ? "CUT" : liveEngagement > thresholds.highlightThreshold ? "HIGHLIGHT" : null;

  // If live classification is neutral, fall back to stored AI/heuristic item for that segment.
  let base = null;
  const byIndex = (record.suggestions?.items || []).find((x) => x.segmentIndex === nearest.index) || null;
  if (byIndex) base = byIndex;

  if (!type && base) {
    const conf = clamp01((base.confidence ?? 0.55) + (liveMotion - nearest.motionAvg) * 0.1);
    return { ...base, confidence: conf, videoId, positionSec: pos };
  }

  if (!type) {
    // Neutral segments: return the closest meaningful action.
    const fallbackType = nearest.engagement < 0.5 ? "CUT" : "HIGHLIGHT";
    const confidence = 0.52;
    return {
      videoId,
      positionSec: pos,
      timestamp_range: [nearest.startSec, nearest.endSec],
      type: fallbackType,
      confidence,
      reason: "Live motion is inconclusive; using nearest segment pacing signals.",
      suggestion: fallbackType === "CUT" ? "Tighten or reduce this moment for pacing." : "Emphasize this moment to hold attention.",
      segmentIndex: nearest.index,
    };
  }

  const confidence = clamp01(type === "CUT"
    ? 0.5 + (thresholds.cutThreshold - liveEngagement) / Math.max(0.01, thresholds.cutThreshold) / 3
    : 0.5 + (liveEngagement - thresholds.highlightThreshold) / Math.max(0.01, 1 - thresholds.highlightThreshold) / 3);

  const reason = type === "CUT"
    ? `Live motion is low (motion=${liveMotion.toFixed(2)}) and this segment's engagement estimate is ${liveEngagement.toFixed(2)}.`
    : `Live motion is high (motion=${liveMotion.toFixed(2)}) and this segment's engagement estimate is ${liveEngagement.toFixed(2)}.`;

  const suggestion = type === "CUT"
    ? "Consider trimming or cutting to reduce dead time."
    : "Consider highlighting with emphasis (text/audio/zoom) to improve viewer retention.";

  return {
    videoId,
    positionSec: pos,
    timestamp_range: [nearest.startSec, nearest.endSec],
    type,
    confidence,
    reason,
    suggestion,
    segmentIndex: nearest.index,
  };
}

export async function getChatAnswer({ videoId, question } = {}) {
  if (!question || typeof question !== "string") throw new Error("question is required.");
  const record = await getVideoRecord(videoId);
  const segments = record.analysis?.result?.segments || [];
  if (!segments.length) throw new Error(`Video ${videoId} has no analysis yet.`);

  // Use top candidates by engagement extremes.
  const sorted = [...segments].sort((a, b) => a.engagement - b.engagement);
  const cuts = sorted.filter((s) => s.heuristicType === "CUT").slice(0, 12);
  const highlights = [...sorted].reverse().filter((s) => s.heuristicType === "HIGHLIGHT").slice(0, 12);
  const candidates = [...cuts, ...highlights].slice(0, 20);

  const model = process.env.OPENAI_MODEL || "gpt-4.1-mini";

  const systemPrompt = [
    "You are a helpful editor copilot.",
    "Answer the user's question based on the provided segment metrics and timestamps.",
    "Be concise and practical. When referencing a time range, include it as `[startSec, endSec]`.",
  ].join(" ");

  const userPrompt = JSON.stringify(
    {
      durationSec: record.durationSec,
      question,
      candidates: candidates.map((s) => ({
        segmentIndex: s.index,
        timestamp_range: [s.startSec, s.endSec],
        type: s.heuristicType,
        engagement: s.engagement,
        motionAvg: s.motionAvg,
        sceneVariationScore: s.sceneVariationScore,
        heuristicConfidence: s.heuristicConfidence,
      })),
    },
    null,
    2,
  );

  let answer = "";
  try {
    const resp = await callLLMSuggestions({
      model,
      systemPrompt,
      userPrompt,
    });

    // We don't force strict schema here; accept either {answer} or a raw string-like field.
    answer = resp?.answer || resp?.message || resp?.text || "";
  } catch {
    answer = "";
  }

  if (!answer) {
    // Heuristic fallback: mention top 2 cuts and top 2 highlights by engagement.
    const bestCut = segments.filter((s) => s.heuristicType === "CUT").sort((a, b) => a.engagement - b.engagement)[0];
    const bestHighlight = segments
      .filter((s) => s.heuristicType === "HIGHLIGHT")
      .sort((a, b) => b.engagement - a.engagement)[0];

    const cutText = bestCut
      ? `CUT: start at ${bestCut.startSec.toFixed(1)}s (${formatRange(bestCut.startSec, bestCut.endSec)}).`
      : "CUT: none detected confidently.";
    const highlightText = bestHighlight
      ? `HIGHLIGHT: start at ${bestHighlight.startSec.toFixed(1)}s (${formatRange(
          bestHighlight.startSec,
          bestHighlight.endSec,
        )}).`
      : "HIGHLIGHT: none detected confidently.";

    return {
      videoId,
      kind: "chat",
      answer:
        `OpenAI is not available/configured; here are heuristic picks instead.\n` +
        `${cutText} ${highlightText}\n` +
        `Ask again once you set an ` +
        `OPENAI_API_KEY for richer pacing/storytelling advice.`,
    };
  }

  if (!answer) {
    return {
      videoId,
      kind: "chat",
      answer: "I couldn't generate an answer from the model response. Please try again.",
    };
  }

  return {
    videoId,
    kind: "chat",
    answer,
  };
}

function formatRange(startSec, endSec) {
  const pad = (n) => String(Math.floor(n));
  return `[${pad(startSec)}, ${pad(endSec)}]`;
}

