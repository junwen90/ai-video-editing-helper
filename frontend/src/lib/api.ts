export type UploadResponse = {
  videoId: string;
  durationSec: number;
  videoUrl: string;
  analysisStatus: "uploaded" | string;
};

export type SuggestionType = "CUT" | "HIGHLIGHT";

export type SuggestionItem = {
  segmentIndex: number;
  timestamp_range: [number, number];
  type: SuggestionType;
  confidence: number;
  reason: string;
  suggestion: string;
};

export type SuggestionsListResponse = {
  videoId: string;
  status: "ready" | string;
  suggestions: SuggestionItem[];
};

export type LiveSuggestionResponse = SuggestionItem & {
  videoId: string;
  positionSec: number;
};

export type ChatResponse = {
  videoId: string;
  kind: "chat";
  answer: string;
};

async function postJson<T>(url: string, body: any): Promise<T> {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(text || `Request failed (${resp.status})`);
  }
  return (await resp.json()) as T;
}

export async function apiUploadVideo(file: File): Promise<UploadResponse> {
  const form = new FormData();
  form.append("video", file);
  const resp = await fetch("/api/upload", { method: "POST", body: form });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(text || `Upload failed (${resp.status})`);
  }
  return (await resp.json()) as UploadResponse;
}

export async function apiAnalyzeVideo(videoId: string): Promise<any> {
  return postJson("/api/analyze", { videoId });
}

export async function apiGetSuggestions(videoId: string, bias?: any): Promise<SuggestionsListResponse> {
  return postJson("/api/suggestions", { videoId, kind: "list", bias });
}

export async function apiGetLiveSuggestion(args: {
  videoId: string;
  positionSec: number;
  liveMotionIntensity: number;
  bias?: any;
}): Promise<LiveSuggestionResponse> {
  return postJson("/api/suggestions", {
    videoId: args.videoId,
    kind: "live",
    positionSec: args.positionSec,
    liveMotionIntensity: args.liveMotionIntensity,
    bias: args.bias,
  });
}

export async function apiChat(args: { videoId: string; question: string }): Promise<ChatResponse> {
  return postJson("/api/suggestions", { videoId: args.videoId, kind: "chat", question: args.question });
}

