import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  apiChat,
  apiGetLiveSuggestion,
  apiGetSuggestions,
  apiAnalyzeVideo,
  apiUploadVideo,
} from "./lib/api";
import type { ChatResponse, LiveSuggestionResponse, SuggestionItem, SuggestionType } from "./lib/api";
import { computeBias, loadFeedback, recordFeedback } from "./lib/feedback";

type ChatMessage = { role: "user" | "assistant"; text: string };

function formatTime(sec: number) {
  if (!Number.isFinite(sec)) return "0:00";
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, "0")}`;
}

function suggestionColor(type: SuggestionType) {
  if (type === "CUT") return { marker: "bg-red-500", glow: "shadow-[0_0_14px_rgba(239,68,68,0.55)]" };
  return { marker: "bg-emerald-500", glow: "shadow-[0_0_14px_rgba(16,185,129,0.55)]" };
}

export default function App() {
  const [darkMode, setDarkMode] = useState(true);

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState<number | null>(null);

  const [analysisState, setAnalysisState] = useState<"idle" | "uploading" | "upload-ready" | "analyzing" | "ready">("idle");
  const [statusMessage, setStatusMessage] = useState<string>("");

  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [suggestions, setSuggestions] = useState<SuggestionItem[]>([]);
  const [activeSuggestion, setActiveSuggestion] = useState<SuggestionItem | null>(null);

  const [feedbackLoadedAt, setFeedbackLoadedAt] = useState<number>(0);

  const [bias, setBias] = useState<{ cutThresholdAdjust: number; highlightThresholdAdjust: number }>({
    cutThresholdAdjust: 0,
    highlightThresholdAdjust: 0,
  });

  const [liveEnabled, setLiveEnabled] = useState(false);
  const [liveMotionIntensity, setLiveMotionIntensity] = useState<number>(0);
  const [liveSuggestion, setLiveSuggestion] = useState<LiveSuggestionResponse | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevFrameRef = useRef<Uint8ClampedArray | null>(null);
  const liveTimerRef = useRef<number | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([
    { role: "assistant", text: "Upload a video and I’ll suggest where to cut or highlight. You can also ask questions here." },
  ]);
  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);

  useEffect(() => {
    const stored = localStorage.getItem("avc_darkMode");
    if (stored === "false") setDarkMode(false);
    if (stored === "true") setDarkMode(true);
  }, []);

  useEffect(() => {
    localStorage.setItem("avc_darkMode", String(darkMode));
    document.documentElement.classList.toggle("dark", darkMode);
  }, [darkMode]);

  useEffect(() => {
    if (!videoId) return;
    const fb = loadFeedback(videoId);
    setBias(computeBias(fb));
    setFeedbackLoadedAt(Date.now());
  }, [videoId]);

  async function refreshSuggestions(nextBias?: any) {
    if (!videoId) return;
    const b = nextBias ?? bias;
    setStatusMessage("Fetching suggestions...");
    const resp = await apiGetSuggestions(videoId, b);
    setSuggestions(resp.suggestions);
    setStatusMessage("");
  }

  async function startUploadAndAnalyze() {
    if (!videoFile) return;
    setAnalysisState("uploading");
    setStatusMessage("Uploading video...");

    try {
      const upload = await apiUploadVideo(videoFile);
      setVideoId(upload.videoId);
      setVideoUrl(upload.videoUrl);
      setDurationSec(upload.durationSec);
      setAnalysisState("upload-ready");
      setStatusMessage("Starting analysis (FFmpeg + scene detection)...");

      // Analyze
      setAnalysisState("analyzing");
      await apiAnalyzeVideo(upload.videoId);
      setAnalysisState("ready");
      setStatusMessage("");

      // Suggest
      await refreshSuggestions();
    } catch (err: any) {
      setAnalysisState("idle");
      setStatusMessage(err?.message || "Something went wrong.");
    }
  }

  // Update overlay label based on current playback time.
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = window.requestAnimationFrame(loop);
      const t = videoRef.current?.currentTime ?? 0;
      const list = suggestions;

      if (liveEnabled && liveSuggestion) {
        // Live overlay uses the most recently returned live suggestion.
        setActiveSuggestion(liveSuggestion);
        return;
      }

      if (!list.length || !Number.isFinite(t)) {
        setActiveSuggestion(null);
        return;
      }

      let best: SuggestionItem | null = null;
      for (const s of list) {
        if (t >= s.timestamp_range[0] && t < s.timestamp_range[1]) {
          if (!best || s.confidence > best.confidence) best = s;
        }
      }
      setActiveSuggestion(best);
    };
    raf = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(raf);
  }, [suggestions, liveEnabled, liveSuggestion]);

  async function onAcceptReject(segmentIndex: number, type: SuggestionType, action: "accepted" | "rejected") {
    if (!videoId) return;
    recordFeedback(videoId, { segmentIndex, type, action });
    const fb = loadFeedback(videoId);
    const nextBias = computeBias(fb);
    setBias(nextBias);
    // Re-fetch suggestions so threshold adjustments influence the confidence/type.
    await refreshSuggestions(nextBias);
    setFeedbackLoadedAt(Date.now());
  }

  function seekTo(sec: number) {
    if (!videoRef.current) return;
    videoRef.current.currentTime = sec;
    videoRef.current.play().catch(() => void 0);
  }

  const markers = useMemo(() => {
    if (!durationSec || durationSec <= 0) return [];
    return suggestions.map((s, idx) => ({
      key: `${s.segmentIndex}_${s.type}_${s.timestamp_range[0]}`,
      ...s,
      leftPct: (s.timestamp_range[0] / durationSec) * 100,
    }));
  }, [suggestions, durationSec]);

  async function submitChat(text: string) {
    if (!videoId) return;
    const question = text.trim();
    if (!question) return;
    setChatBusy(true);
    setMessages((m) => [...m, { role: "user", text: question }]);
    setChatInput("");
    try {
      const resp = (await apiChat({ videoId, question })) as ChatResponse;
      setMessages((m) => [...m, { role: "assistant", text: resp.answer }]);
    } catch (err: any) {
      setMessages((m) => [...m, { role: "assistant", text: err?.message || "Chat failed. Please try again." }]);
    } finally {
      setChatBusy(false);
    }
  }

  async function startLiveMode() {
    setLiveEnabled(true);
    setLiveMotionIntensity(0);
    setLiveSuggestion(null);

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 2, max: 2 } } as any,
        audio: false,
      });
      screenStreamRef.current = stream;

      const el = screenVideoRef.current;
      if (el) {
        el.srcObject = stream;
        await el.play();
      }

      // Motion estimation from consecutive captured frames.
      const interval = window.setInterval(async () => {
        const canvas = canvasRef.current;
        const vidEl = screenVideoRef.current;
        if (!canvas || !vidEl) return;

        const w = 96;
        const h = 54;
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(vidEl, 0, 0, w, h);
        const img = ctx.getImageData(0, 0, w, h);
        const data = img.data;

        // Convert RGBA -> luminance byte array (0..255). Use every pixel's luminance.
        const luminance = new Uint8ClampedArray(w * h);
        for (let i = 0; i < w * h; i++) {
          const r = data[i * 4];
          const g = data[i * 4 + 1];
          const b = data[i * 4 + 2];
          luminance[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) | 0;
        }

        const prev = prevFrameRef.current;
        let motion = 0;
        if (prev) {
          let sum = 0;
          for (let i = 0; i < luminance.length; i++) {
            sum += Math.abs(luminance[i] - prev[i]);
          }
          motion = (sum / luminance.length) / 255; // 0..1-ish
        }
        prevFrameRef.current = luminance;
        setLiveMotionIntensity(motion);

        const positionSec = videoRef.current?.currentTime ?? 0;
        if (!videoId) return;

        // Ask backend to return a type suggestion synced to playback time.
        const resp = await apiGetLiveSuggestion({
          videoId,
          positionSec,
          liveMotionIntensity: motion,
          bias,
        });
        setLiveSuggestion(resp);
      }, 2000);

      liveTimerRef.current = interval as unknown as number;
    } catch (err: any) {
      setLiveEnabled(false);
      setLiveSuggestion(null);
      setStatusMessage(err?.message || "Could not start screen capture.");
    }
  }

  function stopLiveMode() {
    setLiveEnabled(false);
    if (liveTimerRef.current) window.clearInterval(liveTimerRef.current);
    liveTimerRef.current = null;
    prevFrameRef.current = null;
    setLiveSuggestion(null);
    screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenStreamRef.current = null;
  }

  return (
    <div className="min-h-screen">
      <div className="mx-auto max-w-7xl p-4 sm:p-6">
        <header className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold">AI Video Editing Copilot</h1>
            <p className="text-sm text-neutral-600 dark:text-neutral-300">Suggestions only. No direct video editing.</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              className="rounded-lg border border-neutral-300 dark:border-neutral-700 px-3 py-2 text-sm"
              onClick={() => setDarkMode((d) => !d)}
            >
              {darkMode ? "Dark" : "Light"}
            </button>
          </div>
        </header>

        <main className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <section className="lg:col-span-7 space-y-4">
            <div className="rounded-xl border border-neutral-200 bg-white/70 p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900/40">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex-1">
                  <label className="block text-sm font-medium">Upload MP4 (&lt;= 20 minutes)</label>
                  <input
                    className="mt-2 w-full cursor-pointer text-sm file:mr-4 file:rounded-lg file:border-0 file:bg-neutral-200 file:px-4 file:py-2 dark:file:bg-neutral-800 dark:file:text-neutral-200"
                    type="file"
                    accept="video/mp4"
                    onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    disabled={!videoFile || analysisState === "uploading" || analysisState === "analyzing"}
                    className="rounded-lg bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-950"
                    onClick={startUploadAndAnalyze}
                  >
                    {analysisState === "uploading" || analysisState === "analyzing" ? "Working..." : "Upload + Analyze"}
                  </button>
                </div>
              </div>
              {statusMessage ? <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-300">{statusMessage}</p> : null}
            </div>

            <div className="rounded-xl border border-neutral-200 bg-white/70 p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900/40">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold">Video Player</h2>
                  <p className="text-xs text-neutral-600 dark:text-neutral-300">
                    {durationSec ? `Duration: ${formatTime(durationSec)}.` : "Upload a video to begin."}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-2">
                    <input
                      id="liveToggle"
                      type="checkbox"
                      checked={liveEnabled}
                      onChange={(e) => (e.target.checked ? startLiveMode() : stopLiveMode())}
                      disabled={!videoId}
                    />
                    <label htmlFor="liveToggle" className="text-sm select-none">
                      Real-time mode
                    </label>
                  </div>
                  <div className="text-xs text-neutral-600 dark:text-neutral-300">
                    {liveEnabled ? `Live motion: ${liveMotionIntensity.toFixed(2)}` : null}
                  </div>
                </div>
              </div>

              <div className="relative mt-4">
                <video
                  ref={videoRef}
                  className="w-full rounded-lg bg-black"
                  controls
                  src={videoUrl || undefined}
                />

                {/* Screenshot capture element (hidden) */}
                <video ref={screenVideoRef} className="hidden" playsInline muted />
                <canvas ref={canvasRef} className="hidden" />

                {activeSuggestion ? (
                  <div className="pointer-events-none absolute inset-x-0 top-4 flex justify-center">
                    <div
                      className={[
                        "rounded-full px-4 py-2 text-sm font-semibold",
                        activeSuggestion.type === "CUT" ? "bg-red-600/90" : "bg-emerald-600/90",
                        suggestionColor(activeSuggestion.type).glow,
                      ].join(" ")}
                    >
                      {activeSuggestion.type === "CUT" ? "Cut here" : "Highlight moment"}{" "}
                      <span className="opacity-90 font-normal ml-2">
                        ({formatTime(activeSuggestion.timestamp_range[0])} - {formatTime(activeSuggestion.timestamp_range[1])})
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Timeline */}
              <div className="mt-4">
                <div className="flex items-center justify-between gap-3 text-xs text-neutral-600 dark:text-neutral-300">
                  <span>Timeline</span>
                  <span>
                    {videoRef.current?.currentTime != null && durationSec ? (
                      <>
                        {formatTime(videoRef.current.currentTime)} / {formatTime(durationSec)}
                      </>
                    ) : (
                      "—"
                    )}
                  </span>
                </div>
                <div className="relative mt-2 h-12 rounded-lg border border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900">
                  <div className="absolute inset-0 flex items-center justify-start px-4">
                    <div className="h-1 w-full bg-neutral-200 dark:bg-neutral-800" />
                  </div>
                  {markers.map((m) => (
                    <button
                      key={m.key}
                      className="absolute top-2 -translate-x-1/2"
                      style={{ left: `${m.leftPct}%` }}
                      onClick={() => seekTo(m.timestamp_range[0])}
                      title={`${m.type} @ ${formatTime(m.timestamp_range[0])}`}
                    >
                      <div className={`h-3 w-2 rounded ${m.type === "CUT" ? "bg-red-500" : "bg-emerald-500"} shadow`} />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* Sidebar */}
          <aside className="lg:col-span-5 space-y-4">
            <div className="rounded-xl border border-neutral-200 bg-white/70 p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900/40">
              <h2 className="text-sm font-semibold">Suggestions</h2>
              <p className="text-xs text-neutral-600 dark:text-neutral-300">
                Red = cut, Green = highlight. Accept/reject to personalize.
              </p>

              <div className="mt-3 max-h-[420px] overflow-auto pr-2">
                {suggestions.length ? (
                  <div className="space-y-3">
                    {suggestions.map((s) => (
                      <div key={`${s.segmentIndex}_${s.timestamp_range[0]}_${s.type}`} className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-950/40">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-semibold">
                              {s.type === "CUT" ? "Cut" : "Highlight"}{" "}
                              <span className="text-xs font-normal opacity-70">
                                @ {formatTime(s.timestamp_range[0])}
                              </span>
                            </div>
                            <div className="mt-1 text-xs text-neutral-700 dark:text-neutral-200">{s.reason}</div>
                            <div className="mt-2 text-xs text-neutral-600 dark:text-neutral-300">
                              Confidence: {(s.confidence ?? 0).toFixed(2)}
                            </div>
                          </div>
                        </div>

                        <div className="mt-3 flex gap-2">
                          <button
                            className="flex-1 rounded-lg bg-neutral-900 px-2 py-2 text-xs text-white dark:bg-neutral-100 dark:text-neutral-950"
                            onClick={() => onAcceptReject(s.segmentIndex, s.type, "accepted")}
                            disabled={!videoId}
                          >
                            Accept
                          </button>
                          <button
                            className="flex-1 rounded-lg border border-neutral-300 px-2 py-2 text-xs text-neutral-900 dark:border-neutral-700 dark:text-neutral-100"
                            onClick={() => onAcceptReject(s.segmentIndex, s.type, "rejected")}
                            disabled={!videoId}
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-300">
                    No suggestions yet. Upload and analyze a video.
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-neutral-200 bg-white/70 p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900/40">
              <h2 className="text-sm font-semibold">Chat Assistant</h2>
              <p className="text-xs text-neutral-600 dark:text-neutral-300">Ask about boring parts, pacing, or an intro start.</p>

              <div className="mt-3 space-y-3">
                <div className="max-h-[220px] overflow-auto space-y-2 pr-2">
                  {messages.map((m, idx) => (
                    <div key={idx} className={m.role === "user" ? "text-right" : "text-left"}>
                      <div
                        className={[
                          "inline-block max-w-[92%] rounded-lg px-3 py-2 text-sm",
                          m.role === "user"
                            ? "bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-950"
                            : "bg-neutral-200 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100",
                        ].join(" ")}
                      >
                        {m.text}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex gap-2">
                  <input
                    className="flex-1 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                    value={chatInput}
                    placeholder={videoId ? "Ask: Which parts are boring?" : "Upload a video first..."}
                    onChange={(e) => setChatInput(e.target.value)}
                    disabled={!videoId || chatBusy}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") submitChat(chatInput);
                    }}
                  />
                  <button
                    className="rounded-lg bg-neutral-900 px-3 py-2 text-sm text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-950"
                    disabled={!videoId || chatBusy}
                    onClick={() => submitChat(chatInput)}
                  >
                    Send
                  </button>
                </div>

                <div className="flex gap-2 flex-wrap">
                  {[
                    "Which parts are boring?",
                    "Where should intro start?",
                    "Where should I add a highlight moment?",
                  ].map((q) => (
                    <button
                      key={q}
                      className="rounded-full border border-neutral-300 px-3 py-1 text-xs text-neutral-800 dark:border-neutral-700 dark:text-neutral-200"
                      disabled={!videoId || chatBusy}
                      onClick={() => submitChat(q)}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </aside>
        </main>
      </div>
    </div>
  );
}

