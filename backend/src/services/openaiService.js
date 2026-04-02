import OpenAI from "openai";

function safeParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    // Try to extract the first {...} block.
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const slice = text.slice(start, end + 1);
      return JSON.parse(slice);
    }
    throw new Error("Failed to parse JSON from model output.");
  }
}

export async function callLLMSuggestions({
  model,
  systemPrompt,
  userPrompt,
}) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured.");

  const client = new OpenAI({ apiKey });

  // OpenAI npm versions differ; keep this on the more widely-supported chat-completions surface.
  const resp = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: 0.4,
  });

  const content = resp?.choices?.[0]?.message?.content || "";
  return safeParseJson(content);
}

