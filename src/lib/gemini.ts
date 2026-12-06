interface GeminiJsonOptions {
  prompt: string;
  models: string[];
  temperature?: number;
  timeoutMs?: number;
}

type GeminiJsonResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string; retryable: boolean };

/**
 * Gemini REST generateContent cagrisini ortaklastirir:
 * model yedek zinciri, AbortSignal zaman asimi, ```json temizleme ve JSON.parse.
 */
export async function requestGeminiJson({
  prompt,
  models,
  temperature = 0.1,
  timeoutMs = 15_000,
}: GeminiJsonOptions): Promise<GeminiJsonResult> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return { ok: false, error: "GEMINI_API_KEY tanımlı değil (.env.local).", retryable: false };
  }

  let lastError = "Gemini yanıtı alınamadı.";
  let retryable = false;

  for (const model of models) {
    let res: Response;
    try {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json", temperature },
          }),
        },
      );
    } catch (e) {
      lastError = e instanceof Error ? e.message : "Gemini bağlantı zaman aşımı.";
      retryable = true;
      continue;
    }

    if (!res.ok) {
      const detail = await res.text();
      lastError = `Gemini hatası (${res.status}): ${detail.slice(0, 300)}`;
      if (res.status === 404) continue;
      if (res.status === 429 || res.status >= 500) {
        retryable = true;
        continue;
      }
      return { ok: false, error: lastError, retryable: res.status === 401 || res.status === 403 };
    }

    const data = await res.json();
    const text: string =
      data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "";
    try {
      return { ok: true, data: JSON.parse(text.replace(/^```json\s*|```$/g, "").trim()) };
    } catch {
      lastError = "Gemini yanıtı çözümlenemedi.";
    }
  }

  return { ok: false, error: lastError, retryable };
}
