import type { FilmRef } from "./types";

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Turkce İ/ı harflerini de koruyarak metni kucuk harfli ASCII benzeri bicime indirger. */
export function normalizeAscii(value: string): string {
  return value
    .replace(/İ/g, "i")
    .replace(/ı/g, "i")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[-_]/g, " ")
    .trim();
}

export function meanSd(xs: number[]): { mean: number | undefined; sd: number } {
  if (!xs.length) return { mean: undefined, sd: 1 };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length) || 1;
  return { mean, sd };
}

export function recencyWeights(watched: FilmRef[]): Map<string, number> {
  const dated: { key: string; ts: number }[] = [];
  for (const f of watched) {
    if (!f.watchedDate || !/^\d{4}-\d{2}-\d{2}$/.test(f.watchedDate)) continue;
    const ts = Date.parse(`${f.watchedDate}T00:00:00Z`);
    if (Number.isFinite(ts)) dated.push({ key: f.key, ts });
  }
  if (dated.length < 2) return new Map();
  let minTs = dated[0].ts;
  let maxTs = dated[0].ts;
  for (const d of dated) {
    if (d.ts < minTs) minTs = d.ts;
    if (d.ts > maxTs) maxTs = d.ts;
  }
  if (maxTs - minTs < 90 * 86_400_000) return new Map();
  const weights = new Map<string, number>();
  for (const d of dated) {
    const ageYears = (maxTs - d.ts) / (365.25 * 86_400_000);
    weights.set(d.key, 0.85 + 0.30 * Math.exp(-ageYears / 3.0));
  }
  return weights;
}

export function latestIsoDate(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

export function formatStar(rating?: number): string {
  return rating ? `${rating.toFixed(1)}★` : "";
}

export function isValidHalfStar(value: unknown): value is number {
  return typeof value === "number" && value >= 0.5 && value <= 5 && Number.isInteger(value * 2);
}

export function compareRecommendationScore(
  a: { score: number; matchA: number; matchB: number },
  b: { score: number; matchA: number; matchB: number },
): number {
  return b.score - a.score || Math.min(b.matchA, b.matchB) - Math.min(a.matchA, a.matchB);
}
