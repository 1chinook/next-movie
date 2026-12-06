import type { FilmMeta } from "./types";
import { normalizeAscii } from "./utils";

export const AUDIENCES = [
  { id: "popular", label: "Popüler", min: 5000 },
  { id: "medium", label: "Bilinen", min: 1000, max: 4999 },
  { id: "niche", label: "Niş", min: 1, max: 999 },
] as const;

export type Audience = (typeof AUDIENCES)[number]["id"];

export function audienceOf(voteCount?: number): Audience | undefined {
  if (voteCount && voteCount >= AUDIENCES[0].min) return "popular";
  if (voteCount && voteCount >= AUDIENCES[1].min) return "medium";
  return voteCount && voteCount > 0 ? "niche" : undefined;
}

export const MOODS = [
  { id: "light", label: "Kafa dağıtmalık" },
  { id: "exciting", label: "Heyecanlı" },
  { id: "emotional", label: "Duygusal" },
  { id: "thoughtful", label: "Düşündüren" },
  { id: "dark", label: "Karanlık" },
  { id: "escapist", label: "Başka dünyalar" },
] as const;

export type Mood = (typeof MOODS)[number]["id"];

const genreByName: Record<string, number> = {
  action: 28, aksiyon: 28, adventure: 12, macera: 12, animation: 16, animasyon: 16,
  comedy: 35, komedi: 35, crime: 80, suc: 80, documentary: 99, belgesel: 99,
  drama: 18, dram: 18, family: 10751, aile: 10751, fantasy: 14, fantastik: 14,
  history: 36, tarih: 36, horror: 27, korku: 27, music: 10402, muzik: 10402,
  mystery: 9648, gizem: 9648, romance: 10749, romantik: 10749,
  "science fiction": 878, "bilim kurgu": 878, thriller: 53, gerilim: 53,
  war: 10752, savas: 10752, western: 37, "vahsi bati": 37,
};

export function resolveGenreIds(meta: Pick<FilmMeta, "genreIds" | "genres">): Set<number> {
  if (meta.genreIds?.length) return new Set(meta.genreIds);
  const ids = new Set<number>();
  for (const genre of meta.genres) {
    const id = genreByName[normalizeAscii(genre)];
    if (id !== undefined) ids.add(id);
  }
  return ids;
}

const THOUGHTFUL_KEYWORDS = new Set([
  "existentialism",
  "nihilism",
  "philosophy",
  "multiverse",
  "parallel universe",
  "alternate universe",
  "alternate reality",
  "time loop",
  "surrealism",
  "surreal",
  "mind bending",
  "memory",
  "memory loss",
  "meaning of life",
  "metafiction",
  "identity",
  "simulation",
  "absurdism",
]);

const EMOTIONAL_KEYWORDS = new Set([
  "mother daughter relationship",
  "father son relationship",
  "parent child relationship",
  "generational trauma",
  "grief",
  "healing",
  "loss of loved one",
  "empathy",
  "family relationships",
]);

const HIGH_CONCEPT_KEYWORDS = new Set([
  "multiverse",
  "parallel universe",
  "alternate universe",
  "alternate reality",
  "time loop",
  "time travel",
  "dream",
  "lucid dream",
  "mind bending",
  "memory",
  "memory loss",
  "simulation",
  "virtual reality",
  "artificial intelligence",
  "existentialism",
  "nihilism",
  "philosophy",
  "metafiction",
  "fourth wall",
  "portal",
  "teleportation",
  "reincarnation",
  "afterlife",
  "body swap",
  "cloned",
  "dystopia",
  "sci-fi comedy",
]);

const ABSURD_SURREAL_KEYWORDS = new Set([
  "surrealism",
  "surreal",
  "absurdism",
  "absurd",
  "dark comedy",
  "black comedy",
  "satire",
  "quirky",
  "whimsical",
  "magical realism",
  "fantasy world",
  "eccentric",
  "deadpan",
  "parody",
  "offbeat",
]);

const EMOTIONAL_CORE_KEYWORDS = new Set([
  "family relationships",
  "mother daughter relationship",
  "father son relationship",
  "parent child relationship",
  "husband wife relationship",
  "generational trauma",
  "identity",
  "self discovery",
  "meaning of life",
  "loneliness",
  "grief",
  "healing",
  "empathy",
  "immigrant",
  "coming of age",
  "love of one's life",
]);

const FRANCHISE_NOISE_KEYWORDS = new Set([
  "superhero",
  "based on comic",
  "sequel",
  "marvel cinematic universe",
  "dc extended universe",
  "monsterverse",
]);

function normalizedKeywords(keywords?: string[]): Set<string> {
  return new Set((keywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean));
}

function countKeywordHits(kws: Set<string>, dict: Set<string>): number {
  let count = 0;
  for (const kw of kws) {
    if (dict.has(kw)) count++;
  }
  return count;
}

export function moodsFor(meta: Pick<FilmMeta, "genreIds" | "genres" | "keywords">): Mood[] {
  const ids = resolveGenreIds(meta);
  const has = (...xs: number[]) => xs.some((id) => ids.has(id));
  const out: Mood[] = [];

  if (has(35, 10751, 16) && !has(27, 53, 80, 10752) && (!ids.has(18) || (ids.has(35) && ids.has(10749)))) {
    out.push("light");
  }
  if (has(28, 12, 53) && !ids.has(99)) {
    out.push("exciting");
  }
  if ((ids.has(10749) && !has(27, 28, 53)) || (ids.has(18) && has(10751, 10402, 16) && !has(27, 28, 53, 80))) {
    out.push("emotional");
  }
  if (has(99, 9648, 36) || (ids.has(878) && (!has(28, 10751) || has(18, 9648)))) {
    out.push("thoughtful");
  }
  if (has(27, 10752) || (has(80, 53) && !has(35, 10751, 12) && (!ids.has(28) || has(18, 9648, 27)))) {
    out.push("dark");
  }
  if (ids.has(14) || (ids.has(878) && has(12, 16, 14) && !has(99, 36, 10752))) {
    out.push("escapist");
  }

  const kws = normalizedKeywords(meta.keywords);
  if (kws.size) {
    if (!out.includes("thoughtful") && countKeywordHits(kws, THOUGHTFUL_KEYWORDS) > 0) {
      out.push("thoughtful");
    }
    if (!out.includes("emotional") && !ids.has(27) && countKeywordHits(kws, EMOTIONAL_KEYWORDS) > 0) {
      out.push("emotional");
    }
  }

  return out;
}

export function creativeHighConceptScore(
  meta: Pick<FilmMeta, "genreIds" | "genres" | "keywords" | "avgRating" | "voteCount">,
): number {
  const ids = resolveGenreIds(meta);
  const has = (...xs: number[]) => xs.some((id) => ids.has(id));
  const kws = normalizedKeywords(meta.keywords);

  const highHits = countKeywordHits(kws, HIGH_CONCEPT_KEYWORDS);
  const absurdHits = countKeywordHits(kws, ABSURD_SURREAL_KEYWORDS);
  const emoHits = countKeywordHits(kws, EMOTIONAL_CORE_KEYWORDS);
  const noiseHits = countKeywordHits(kws, FRANCHISE_NOISE_KEYWORDS);

  const speculative = has(878, 14);
  const comedy = ids.has(35);
  const dramaOrRomance = has(18, 10749);
  const animation = ids.has(16);

  let genreBlend = 0;
  if (speculative && comedy && dramaOrRomance) genreBlend = 0.6;
  else if (speculative && comedy) genreBlend = 0.48;
  else if (animation && speculative && (comedy || dramaOrRomance || has(28, 12))) genreBlend = 0.44;
  else if (speculative && dramaOrRomance && has(10749, 9648, 12)) genreBlend = 0.36;
  else if (speculative && ids.has(28) && ids.has(12)) {
    genreBlend = highHits + absurdHits + emoHits > 0 || (meta.avgRating ?? 0) >= 3.8 ? 0.3 : 0;
  } else if (comedy && ids.has(18) && (absurdHits > 0 || highHits > 0)) genreBlend = 0.35;

  let kwScore =
    Math.min(0.32, highHits * 0.16)
    + Math.min(0.28, absurdHits * 0.14)
    + Math.min(0.2, emoHits * 0.1);
  if ((highHits > 0 || absurdHits > 0) && emoHits > 0) kwScore += 0.16;
  if (highHits > 0 && absurdHits > 0) kwScore += 0.12;

  let raw = genreBlend + kwScore;
  if (noiseHits > 0 && !animation && absurdHits === 0 && emoHits === 0) raw *= 0.25;
  if (has(27, 10752) && !comedy && absurdHits === 0) raw *= 0.5;

  return Math.min(1, Math.max(0, Math.round(raw * 100) / 100));
}

export function audienceReach(voteCount?: number) {
  return voteCount && voteCount > 0 ? Math.min(1, Math.log10(1 + voteCount) / 4.4) : 0;
}
