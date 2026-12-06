import { VIBE_AXES } from "./engine/config";
import { requestGeminiJson } from "./gemini";
import type { FilmMeta, VibeVector } from "./types";

const MAX_BATCH_SIZE = 20;
let geminiRetryAfter = 0;

/** Gemini anahtari varsa yapilandirilmis vibe zenginlestirme kullanilabilir mi? */
export function hasVibeEnrichmentConfig(): boolean {
  return Boolean(process.env.GEMINI_API_KEY);
}

/** Harici/model ciktisindan gelen vibe nesnesini kati aralik [0, 1] kontroluyle dogrular. */
export function parseValidatedVibe(raw: unknown): Partial<VibeVector> | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const out: Partial<VibeVector> = {};
  let validCount = 0;
  for (const axis of VIBE_AXES) {
    const val = record[axis];
    if (typeof val === "number" && Number.isFinite(val) && val >= 0 && val <= 1) {
      out[axis] = Math.round(val * 100) / 100;
      validCount++;
    }
  }
  return validCount >= 4 ? out : null;
}

/** Toplu (batch) Gemini JSON yanitini film anahtarina gore dogrulayip haritaya cevirir. */
export function parseValidatedVibeBatch(raw: unknown): Map<string, Partial<VibeVector>> {
  const out = new Map<string, Partial<VibeVector>>();
  if (!raw || typeof raw !== "object") return out;
  const items = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : null;

  if (items) {
    for (const entry of items) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      if (typeof rec.key !== "string" || !rec.key) continue;
      const vibe = parseValidatedVibe(rec.vibe ?? rec);
      if (vibe) out.set(rec.key, vibe);
    }
    return out;
  }

  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const vibe = parseValidatedVibe(val);
    if (vibe) out.set(key, vibe);
  }
  return out;
}

function candidateModels(): string[] {
  const preferred = process.env.GEMINI_VIBE_MODEL || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  return [...new Set([preferred, "gemini-3.5-flash-lite", "gemini-flash-latest"])];
}

/**
 * 20'li toplu (batch) yapilandirilmis vibe cikarma.
 * Ortak talimat tek kez gonderildigi icin film basina ~100-130 token harcar;
 * sonuclar diske (.cache/films.json) yazildigi icin ayni film bir daha sorulmaz.
 */
export async function fetchGeminiVibeBatch(metas: FilmMeta[]): Promise<Map<string, Partial<VibeVector>>> {
  const todo = metas.filter((m) => !m.vibe && m.genres.length > 0).slice(0, MAX_BATCH_SIZE);
  if (!todo.length || !hasVibeEnrichmentConfig() || Date.now() < geminiRetryAfter) return new Map();

  const list = todo
    .map(
      (m, i) =>
        `${i + 1}. key="${m.key}" | ${m.name} (${m.year ?? "?"}) | genres:${m.genres.join(",")} | kw:${(m.keywords ?? []).slice(0, 8).join(",")}${m.description ? ` | ${m.description.slice(0, 140)}` : ""}`,
    )
    .join("\n");

  const prompt = `Rate each film on 8 continuous 0.0-1.0 axes:
tone (0=bleak/nihilistic, 1=hopeful/bright),
humor (0=serious/humorless, 1=heavy comedy/absurd),
pace (0=slow/meditative, 1=fast/kinetic),
warmth (0=cold/vengeful/detached, 1=warm/empathetic/heartfelt),
intensity (0=gentle/non-violent, 1=graphic violence/gore/brutality/disturbing trauma; do NOT score lighthearted action-comedy high),
surrealism (0=grounded/conventional, 1=surreal/high-concept/absurd),
depth (0=light entertainment, 1=philosophical/intellectually dense),
accessibility (0=difficult/old arthouse, 1=modern/accessible).

Films:
${list}

Return ONLY valid JSON: {"items":[{"key":"<exact key>","tone":0.0,"humor":0.0,"pace":0.0,"warmth":0.0,"intensity":0.0,"surrealism":0.0,"depth":0.0,"accessibility":0.0}]}`;

  const result = await requestGeminiJson({
    prompt,
    models: candidateModels(),
    temperature: 0.1,
    timeoutMs: 12_000,
  });
  if (!result.ok) {
    if (result.retryable) geminiRetryAfter = Date.now() + 60_000;
    return new Map();
  }
  return parseValidatedVibeBatch(result.data);
}
