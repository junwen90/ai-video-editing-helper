import type { SuggestionType } from "./api";

export type FeedbackAction = "accepted" | "rejected";
export type SegmentFeedback = {
  segmentIndex: number;
  type: SuggestionType;
  action: FeedbackAction;
};

function keyForVideo(videoId: string) {
  return `avc_feedback_v1_${videoId}`;
}

export function loadFeedback(videoId: string): SegmentFeedback[] {
  try {
    const raw = localStorage.getItem(keyForVideo(videoId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as SegmentFeedback[];
  } catch {
    return [];
  }
}

export function recordFeedback(videoId: string, item: SegmentFeedback) {
  const existing = loadFeedback(videoId);
  existing.push(item);
  localStorage.setItem(keyForVideo(videoId), JSON.stringify(existing));
}

export function computeBias(feedback: SegmentFeedback[]) {
  // Bias values are applied as threshold adjustments on the backend.
  // CUT threshold moves up when cuts are accepted; moves down when rejected.
  // HIGHLIGHT threshold moves down when highlights are accepted; moves up when rejected.
  const acceptedCuts = feedback.filter((f) => f.type === "CUT" && f.action === "accepted").length;
  const rejectedCuts = feedback.filter((f) => f.type === "CUT" && f.action === "rejected").length;
  const acceptedHighlights = feedback.filter((f) => f.type === "HIGHLIGHT" && f.action === "accepted").length;
  const rejectedHighlights = feedback.filter((f) => f.type === "HIGHLIGHT" && f.action === "rejected").length;

  const totalCut = Math.max(1, acceptedCuts + rejectedCuts);
  const totalHl = Math.max(1, acceptedHighlights + rejectedHighlights);

  const cutDelta = (acceptedCuts - rejectedCuts) / totalCut; // -1..1
  const hlDelta = (acceptedHighlights - rejectedHighlights) / totalHl; // -1..1

  // Clamp to reasonable ranges so it doesn't dominate.
  const cutThresholdAdjust = Math.max(-0.08, Math.min(0.08, cutDelta * 0.05));
  const highlightThresholdAdjust = Math.max(-0.08, Math.min(0.08, -hlDelta * 0.05));

  return { cutThresholdAdjust, highlightThresholdAdjust };
}

