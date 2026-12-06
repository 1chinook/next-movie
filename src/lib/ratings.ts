import type { FilmRatings, RatingSourceId, SourceRating } from "./types";
import { clamp } from "./utils";

const round1 = (value: number) => Math.round(value * 10) / 10;
const round2 = (value: number) => Math.round(value * 100) / 100;

function validVotes(votes?: number): number | undefined {
  return typeof votes === "number" && Number.isFinite(votes) && votes > 0 ? Math.round(votes) : undefined;
}

export function normalizeTmdbRating(voteAvg?: number, voteCount?: number): SourceRating | undefined {
  if (typeof voteAvg !== "number" || !Number.isFinite(voteAvg) || voteAvg <= 0 || voteAvg > 10) return undefined;
  const v = validVotes(voteCount) ?? 0;
  const r = voteAvg / 2;
  const m = 350;
  const prior = 3.45;
  return {
    raw: round1(voteAvg),
    normalized: round2((v * r + m * prior) / (v + m)),
    votes: validVotes(voteCount),
  };
}

export function normalizeImdbRating(rating?: number, votes?: number): SourceRating | undefined {
  if (typeof rating !== "number" || !Number.isFinite(rating) || rating <= 0 || rating > 10) return undefined;
  const v = validVotes(votes) ?? 0;
  const normalized = v > 0
    ? round2((v * (rating / 2) + 2500 * 3.4) / (v + 2500))
    : round2(rating / 2);
  return {
    raw: round1(rating),
    normalized,
    votes: validVotes(votes),
  };
}

export function normalizeLetterboxdRating(rating?: number, votes?: number): SourceRating | undefined {
  if (typeof rating !== "number" || !Number.isFinite(rating) || rating <= 0 || rating > 5) return undefined;
  const v = validVotes(votes) ?? 0;
  const normalized = v > 0
    ? round2((v * rating + 1000 * 3.45) / (v + 1000))
    : round2(rating);
  return {
    raw: round2(rating),
    normalized,
    votes: validVotes(votes),
  };
}

export function normalizeMetacriticRating(score?: number, votes?: number): SourceRating | undefined {
  if (typeof score !== "number" || !Number.isFinite(score) || score <= 0 || score > 100) return undefined;
  return {
    raw: Math.round(score),
    normalized: round2(clamp(0.5 + (score / 100) * 4.5, 0.5, 5.0)),
    votes: validVotes(votes),
  };
}

export function normalizeRottenTomatoesRating(percent?: number, votes?: number): SourceRating | undefined {
  if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) return undefined;
  return {
    raw: Math.round(percent),
    normalized: round2(clamp(1.2 + (percent / 100) * 3.2, 1.2, 4.4)),
    votes: validVotes(votes),
  };
}

function sourceWeight(id: RatingSourceId, entry: SourceRating): number {
  const v = entry.votes;
  switch (id) {
    case "letterboxd":
      return 2.0 * (v ? Math.max(0.35, v / (v + 1000)) : 0.85);
    case "imdb":
      return 1.8 * (v ? Math.max(0.25, v / (v + 2500)) : 0.75);
    case "metacritic":
      return 1.3;
    case "tmdb":
      return 1.0 * (v ? Math.max(0.2, v / (v + 500)) : 0.35);
    case "rottenTomatoes":
      return 0.8;
  }
}

export function computeConsensusRating(ratings?: FilmRatings): {
  avgRating?: number;
  sourceCount: number;
  spread?: number;
} {
  if (!ratings) return { sourceCount: 0 };
  let weightedSum = 0;
  let totalWeight = 0;
  let sourceCount = 0;
  let minNorm = Number.POSITIVE_INFINITY;
  let maxNorm = Number.NEGATIVE_INFINITY;

  for (const id of ["imdb", "letterboxd", "metacritic", "rottenTomatoes", "tmdb"] as const) {
    const entry = ratings[id];
    if (!entry || !Number.isFinite(entry.normalized)) continue;
    const weight = sourceWeight(id, entry);
    weightedSum += entry.normalized * weight;
    totalWeight += weight;
    sourceCount++;
    if (entry.normalized < minNorm) minNorm = entry.normalized;
    if (entry.normalized > maxNorm) maxNorm = entry.normalized;
  }

  if (!sourceCount || !totalWeight) return { sourceCount: 0 };
  return {
    avgRating: round2(weightedSum / totalWeight),
    sourceCount,
    spread: sourceCount >= 2 ? round2(maxNorm - minNorm) : undefined,
  };
}

function parseFiniteNumber(raw: unknown): number | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().replace(/,/g, "");
  if (!cleaned || /^n\/a$/i.test(cleaned)) return undefined;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : undefined;
}

export function parseOmdbRatings(payload: unknown): FilmRatings {
  if (!payload || typeof payload !== "object") return {};
  const obj = payload as Record<string, unknown>;
  if (obj.Response === "False") return {};

  const out: FilmRatings = {};
  const imdbRating = parseFiniteNumber(obj.imdbRating);
  const imdbVotes = parseFiniteNumber(obj.imdbVotes);
  const imdb = normalizeImdbRating(imdbRating, imdbVotes);
  if (imdb) out.imdb = imdb;

  const metascore = parseFiniteNumber(obj.Metascore);
  const mcFromField = normalizeMetacriticRating(metascore);
  if (mcFromField) out.metacritic = mcFromField;

  if (Array.isArray(obj.Ratings)) {
    for (const item of obj.Ratings) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const source = typeof entry.Source === "string" ? entry.Source.trim() : "";
      const value = typeof entry.Value === "string" ? entry.Value.trim() : "";
      if (!source || !value || /^n\/a$/i.test(value)) continue;

      if (source === "Rotten Tomatoes") {
        const match = value.match(/^(\d+(?:\.\d+)?)%$/);
        const rt = match ? normalizeRottenTomatoesRating(Number(match[1])) : undefined;
        if (rt) out.rottenTomatoes = rt;
      } else if (source === "Metacritic" && !out.metacritic) {
        const match = value.match(/^(\d+(?:\.\d+)?)\s*\/\s*100$/);
        const mc = match ? normalizeMetacriticRating(Number(match[1])) : undefined;
        if (mc) out.metacritic = mc;
      } else if (source === "Internet Movie Database" && !out.imdb) {
        const match = value.match(/^(\d+(?:\.\d+)?)\s*\/\s*10$/);
        const im = match ? normalizeImdbRating(Number(match[1]), imdbVotes) : undefined;
        if (im) out.imdb = im;
      }
    }
  }

  return out;
}

export function parseMdblistRatings(payload: unknown): FilmRatings {
  if (!payload || typeof payload !== "object") return {};
  const obj = payload as Record<string, unknown>;
  if (!Array.isArray(obj.ratings)) return {};

  const out: FilmRatings = {};
  for (const item of obj.ratings) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const source = typeof entry.source === "string" ? entry.source.trim().toLowerCase() : "";
    const value = parseFiniteNumber(entry.value);
    const votes = parseFiniteNumber(entry.votes);
    if (value === undefined) continue;

    if (source === "imdb") {
      const parsed = normalizeImdbRating(value, votes);
      if (parsed) out.imdb = parsed;
    } else if (source === "letterboxd") {
      const parsed = normalizeLetterboxdRating(value, votes);
      if (parsed) out.letterboxd = parsed;
    } else if (source === "metacritic") {
      const parsed = normalizeMetacriticRating(value, votes);
      if (parsed) out.metacritic = parsed;
    } else if (source === "tomatoes") {
      const parsed = normalizeRottenTomatoesRating(value, votes);
      if (parsed) out.rottenTomatoes = parsed;
    } else if (source === "tmdb") {
      const parsed = normalizeTmdbRating(value > 10 ? value / 10 : value, votes);
      if (parsed) out.tmdb = parsed;
    }
  }
  return out;
}

export function formatRatingSources(
  ratings?: FilmRatings,
): { id: RatingSourceId; label: string; value: string; title: string }[] {
  if (!ratings) return [];
  const items: { id: RatingSourceId; label: string; value: string; title: string }[] = [];

  for (const id of ["imdb", "letterboxd", "metacritic", "rottenTomatoes", "tmdb"] as const) {
    const entry = ratings[id];
    if (!entry) continue;
    const votesHint = entry.votes ? ` (${entry.votes.toLocaleString("tr-TR")} oy)` : "";

    if (id === "imdb") {
      items.push({
        id,
        label: "IMDb",
        value: entry.raw.toFixed(1),
        title: `IMDb: ${entry.raw.toFixed(1)}/10${votesHint}`,
      });
    } else if (id === "letterboxd") {
      items.push({
        id,
        label: "LB",
        value: `${entry.raw.toFixed(1)}★`,
        title: `Letterboxd: ${entry.raw.toFixed(1)}/5${votesHint}`,
      });
    } else if (id === "metacritic") {
      const score = Math.round(entry.raw);
      items.push({
        id,
        label: "MC",
        value: String(score),
        title: `Metacritic: ${score}/100${votesHint}`,
      });
    } else if (id === "rottenTomatoes") {
      const pct = Math.round(entry.raw);
      items.push({
        id,
        label: "RT",
        value: `%${pct}`,
        title: `Rotten Tomatoes: %${pct}${votesHint}`,
      });
    } else {
      items.push({
        id,
        label: "TMDB",
        value: entry.raw.toFixed(1),
        title: `TMDB: ${entry.raw.toFixed(1)}/10${votesHint}`,
      });
    }
  }

  return items;
}
