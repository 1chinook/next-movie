import { audienceReach, resolveGenreIds } from "../moviePreferences";
import type { FilmMeta, VibeAxis, VibeVector } from "../types";
import { clamp, normalizeAscii } from "../utils";
import { VIBE_AXES } from "./config";

const clamp01 = (v: number) => clamp(v, 0, 1);

type VibeDelta = Partial<Record<VibeAxis, number>>;

/** Turlerin 8 boyutlu temel vibe katkilari */
const GENRE_DELTAS: Record<number, VibeDelta> = {
  35: { tone: 0.22, humor: 0.42, warmth: 0.14, intensity: -0.14, pace: 0.08, accessibility: 0.12 }, // Comedy
  10751: { tone: 0.28, humor: 0.18, warmth: 0.30, intensity: -0.28, accessibility: 0.20 }, // Family
  16: { tone: 0.14, humor: 0.12, warmth: 0.16, surrealism: 0.18, accessibility: 0.10 }, // Animation
  10749: { tone: 0.16, warmth: 0.30, intensity: -0.16, pace: -0.04 }, // Romance
  12: { tone: 0.14, pace: 0.18, warmth: 0.08, surrealism: 0.08, accessibility: 0.14 }, // Adventure
  14: { tone: 0.06, surrealism: 0.28, warmth: 0.06 }, // Fantasy
  878: { surrealism: 0.22, depth: 0.16, pace: 0.06 }, // Sci-Fi
  28: { pace: 0.24, intensity: 0.16, accessibility: 0.10 }, // Action
  18: { depth: 0.14, warmth: 0.04, pace: -0.08, humor: -0.08 }, // Drama
  9648: { depth: 0.18, tone: -0.06, pace: -0.04, intensity: 0.06 }, // Mystery
  53: { tone: -0.16, intensity: 0.20, pace: 0.10, humor: -0.14, warmth: -0.12 }, // Thriller
  80: { tone: -0.18, intensity: 0.22, humor: -0.10, warmth: -0.14 }, // Crime
  27: { tone: -0.34, intensity: 0.38, warmth: -0.24, humor: -0.16 }, // Horror
  10752: { tone: -0.32, intensity: 0.32, depth: 0.14, humor: -0.24, warmth: -0.12 }, // War
  36: { depth: 0.14, pace: -0.14, humor: -0.14, accessibility: -0.06 }, // History
  99: { depth: 0.24, surrealism: -0.22, pace: -0.10 }, // Documentary
  10402: { tone: 0.16, warmth: 0.18, humor: 0.06 }, // Music
  37: { tone: -0.10, intensity: 0.14, pace: -0.06, accessibility: -0.08 }, // Western
};

/** Anahtar kelime ve ozet (EN + TR) ipuclari: tek bir filme degil evrensel sinema kavramlarina gore */
const CUE_RULES: { patterns: string[]; delta: VibeDelta }[] = [
  // Kasvet, intikam, vahset, travma
  {
    patterns: [
      "revenge", "rape and revenge", "intikam", "blood bath", "gore", "torture", "massacre",
      "brutality", "police brutality", "katled", "tecavuz", "rape", "sadism", "slasher",
      "serial killer", "hitman", "assassin", "suikast", "blood", "kanli",
    ],
    delta: { tone: -0.24, warmth: -0.22, intensity: 0.28, humor: -0.14 },
  },
  {
    patterns: [
      "tragedy", "trajedi", "drug addiction", "self-destruction", "suicide", "depression",
      "despair", "bleak", "hopeless", "nihilistic", "genocide", "holocaust", "world war",
      "post-traumatic", "ptsd", "insanity", "nightmare", "kabus", "yikici", "bunalim",
      "post-apocalyptic", "apocalypse", "kiyamet", "rage and hate", "hostility", "gangster",
    ],
    delta: { tone: -0.24, warmth: -0.16, intensity: 0.22, humor: -0.14, depth: 0.08 },
  },
  // Umut, sicaklik, aile, dostluk, empati
  {
    patterns: [
      "friendship", "dostluk", "arkadaslik", "family", "aile", "mother", "anne", "father",
      "parent child", "sibling", "coming of age", "empathy", "healing", "hope", "umut",
      "love", "ask", "romantik", "heartwarming", "feel good", "solidarity", "dayanisma",
      "rescue", "self discovery", "immigrant", "gocmen", "generations conflict",
    ],
    delta: { tone: 0.16, warmth: 0.24, intensity: -0.08 },
  },
  // Mizah, hiciv, parodi, absurt komedi
  {
    patterns: [
      "comedy", "komedi", "parody", "satire", "hiciv", "dark comedy", "black comedy",
      "quirky", "whimsical", "eccentric", "deadpan", "offbeat", "slapstick", "funny",
      "humor", "espri", "absurd", "absurt", "cilgin", "eglenceli", "whodunit", "based on toy",
    ],
    delta: { humor: 0.28, tone: 0.14, warmth: 0.08, intensity: -0.08 },
  },
  // Surrealizm, yuksek konsept, bilim-kurgu hayal gucu
  {
    patterns: [
      "surrealism", "surreal", "multiverse", "parallel universe", "alternate universe",
      "alternate reality", "alternatif hayat", "diger evren", "time loop", "time travel",
      "time warp", "deja vu", "dream", "lucid dream", "magic", "witch", "buyu",
      "fantasy world", "mind bending", "metafiction", "simulation", "portal",
      "body swap", "reincarnation", "afterlife", "magical realism", "subconsciousness",
    ],
    delta: { surrealism: 0.28, depth: 0.10, pace: 0.06 },
  },
  // Felsefi, dusunduren, psikolojik derinlik
  {
    patterns: [
      "philosophy", "felsef", "existential", "varolus", "nihilism", "meaning of life",
      "identity", "kimlik", "memory", "hafiza", "social commentary", "working class",
      "feminism", "patriarchy", "psychological", "loss of sense of reality", "alienation",
      "isolation", "loneliness", "yalnizlik", "conspiracy", "corruption",
    ],
    delta: { depth: 0.24 },
  },
  // Yuksek tempo / adrenalin / aksiyon enerjisi
  {
    patterns: [
      "martial arts", "kung fu", "dovus", "car race", "racing", "sports", "yaris",
      "fighter pilot", "race against time", "heist", "soygun", "chase", "kovalamaca",
      "showdown", "mission", "superhero", "adventure", "macera", "comeback",
    ],
    delta: { pace: 0.20, accessibility: 0.08 },
  },
  // Yavas, meditatif, sanatsal, donem
  {
    patterns: [
      "slow burn", "meditative", "contemplative", "quiet", "meiji period", "1970s",
      "1960s", "1950s", "samurai", "peasant", "wartime", "period drama", "monastery",
      "stalker", "guard", "extraterrestrial technology",
    ],
    delta: { pace: -0.16, accessibility: -0.10, depth: 0.08 },
  },
];

function applyDelta(acc: Record<VibeAxis, number>, delta: VibeDelta, scale = 1) {
  for (const axis of VIBE_AXES) {
    const d = delta[axis];
    if (d !== undefined) acc[axis] += d * scale;
  }
}

/**
 * FilmMeta'dan 8 boyutlu surekli VibeVector [0, 1] uretir.
 * Gemini API anahtari olmadan tam deterministik calisir; eger meta.vibe (ornegin
 * Gemini yapilandirilmis JSON onbelleginden) mevcutsa aralik dogrulamasiyla harmanlar.
 */
export function extractVibeVector(meta: FilmMeta): VibeVector {
  const acc: Record<VibeAxis, number> = {
    tone: 0.50,
    humor: 0.22,
    pace: 0.50,
    warmth: 0.48,
    intensity: 0.30,
    surrealism: 0.20,
    depth: 0.42,
    accessibility: 0.52,
  };

  const genreIds = resolveGenreIds(meta);
  const genreCount = Math.max(1, genreIds.size);
  const genreScale = 1 / Math.sqrt(genreCount);
  for (const gid of genreIds) {
    const delta = GENRE_DELTAS[gid];
    if (delta) applyDelta(acc, delta, genreScale);
  }

  // Komedi ile birlikte gelen Suc/Gerilim/Aksiyon filmlerinde (Hot Fuzz, Knives Out, Parasite)
  // karanlik/siddet etkisini yumusat, mizah ve erisilebilirligi koru.
  if (genreIds.has(35) && (genreIds.has(80) || genreIds.has(53) || genreIds.has(28))) {
    acc.tone += 0.16;
    acc.humor += 0.14;
    acc.intensity -= 0.12;
    acc.warmth += 0.08;
  }

  // Anahtar kelimeler + ozet metni uzerinden evrensel kavram sinyalleri
  const kwText = meta.keywords?.length ? meta.keywords.map(normalizeAscii).join(" | ") : "";
  const descText = meta.description ? normalizeAscii(meta.description) : "";

  if (kwText || descText) {
    for (const rule of CUE_RULES) {
      let kwHits = 0;
      let descHits = 0;
      for (const pattern of rule.patterns) {
        if (kwText && kwText.includes(pattern)) kwHits++;
        if (descText && descText.includes(pattern)) descHits++;
      }
      if (kwHits > 0) {
        // Azalan getiri: 1 eslesme = 0.75x, 2 = 1.15x, 3+ = 1.4x
        const scale = Math.min(1.45, 0.75 + (kwHits - 1) * 0.35);
        applyDelta(acc, rule.delta, scale);
      }
      if (descHits > 0) {
        const scale = Math.min(0.85, 0.42 + (descHits - 1) * 0.22);
        applyDelta(acc, rule.delta, scale);
      }
    }
  }

  // Donem / yil etkisi (tempo ve erisilebilirlik)
  if (meta.year) {
    if (meta.year >= 2010) {
      acc.accessibility += 0.16;
      acc.pace += 0.08;
    } else if (meta.year >= 1995) {
      acc.accessibility += 0.08;
      acc.pace += 0.03;
    } else if (meta.year <= 1979) {
      acc.accessibility -= 0.22;
      acc.pace -= 0.14;
    } else if (meta.year <= 1989) {
      acc.accessibility -= 0.10;
      acc.pace -= 0.05;
    }
  }

  // Sure etkisi (cok uzun filmler daha agir tempo ve daha dusuk anlik erisilebilirlik)
  if (meta.runtime && meta.runtime > 0) {
    if (meta.runtime >= 165) {
      acc.pace -= 0.16;
      acc.depth += 0.08;
      acc.accessibility -= 0.08;
    } else if (meta.runtime >= 140) {
      acc.pace -= 0.06;
    } else if (meta.runtime <= 95) {
      acc.pace += 0.06;
      acc.accessibility += 0.05;
    }
  }

  // Populerlik / oy sayisi -> erisilebilirlik
  if (meta.voteCount && meta.voteCount > 0) {
    const reach = audienceReach(meta.voteCount);
    acc.accessibility += (reach - 0.55) * 0.28;
  }

  // Dil etkisi: Ingilizce disi + eski filmler biraz daha yuksek kulturel esik
  if (meta.originalLanguage && meta.originalLanguage !== "en") {
    acc.accessibility -= meta.year && meta.year < 1990 ? 0.10 : 0.03;
  }

  const out: VibeVector = {
    tone: clamp01(acc.tone),
    humor: clamp01(acc.humor),
    pace: clamp01(acc.pace),
    warmth: clamp01(acc.warmth),
    intensity: clamp01(acc.intensity),
    surrealism: clamp01(acc.surrealism),
    depth: clamp01(acc.depth),
    accessibility: clamp01(acc.accessibility),
  };

  // Opsiyonel onbelleklenmis vibe (orn. Gemini yapilandirilmis JSON) varsa guvenli sekilde birlestir
  if (meta.vibe) {
    for (const axis of VIBE_AXES) {
      const val = meta.vibe[axis];
      if (typeof val === "number" && Number.isFinite(val) && val >= 0 && val <= 1) {
        out[axis] = clamp01(0.75 * val + 0.25 * out[axis]);
      }
    }
  }

  return out;
}

export function vibeToArray(v: VibeVector): number[] {
  return VIBE_AXES.map((axis) => v[axis]);
}

/** Iki vibe dizisi ([0..7]) arasinda [0, 1] benzerlik (sicak dongu icin duz dizi erisimi). */
export function vibeArraySimilarity(a: readonly number[], b: readonly number[]): number {
  let sq = 0;
  const n = VIBE_AXES.length;
  for (let i = 0; i < n; i++) {
    const diff = a[i] - b[i];
    sq += diff * diff;
  }
  return clamp01(1 - Math.sqrt(sq / n) * 1.45);
}
