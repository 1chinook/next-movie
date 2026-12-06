import { audienceReach } from "../moviePreferences";
import type { FilmMeta, VibeVector } from "../types";
import { clamp, normalizeAscii } from "../utils";
import { ENGINE_CONFIG } from "./config";
import { extractVibeVector, vibeArraySimilarity, vibeToArray } from "./vibe";

export interface CorpusStats {
  docCount: number;
  keywordDf: Map<string, number>;
  tokenDf: Map<string, number>;
  /** Cift tokenizasyonu onlemek icin buildCorpusStats sirasinda cikarilan tokenlar */
  tokensByKey: Map<string, string[]>;
}

export interface FilmRepresentation {
  key: string;
  meta: FilmMeta;
  vibe: VibeVector;
  /** Ridge regresyonu ve hizli vibe benzerligi icin [8 vibe + yearNorm, runtimeNorm, reachNorm] */
  denseFeatures: number[];
  /** TF-IDF agirlikli seyrek anlamsal vektor (L2-normalize) */
  tfidf: Map<string, number>;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "their", "they", "have",
  "been", "when", "where", "which", "while", "after", "before", "about", "through", "over",
  "bir", "ve", "ile", "icin", "olan", "olarak", "daha", "cok", "ama", "fakat", "gibi",
  "kadar", "sonra", "once", "kendi", "onun", "bunu", "bunun", "ancak", "tarafindan",
  "film", "story", "life", "world", "young", "years", "takes", "finds", "must",
  "based", "novel", "book", "movie",
]);

function normalizeToken(raw: string): string {
  return normalizeAscii(raw).replace(/[^a-z0-9\s]/g, " ").trim();
}

function extractSemanticTokens(meta: FilmMeta): string[] {
  const tokens: string[] = [];
  for (const g of meta.genres) {
    const t = normalizeToken(g);
    if (t) tokens.push(`g:${t}`);
  }
  for (const kw of meta.keywords ?? []) {
    const t = normalizeToken(kw);
    if (t) tokens.push(`kw:${t}`);
  }
  if (meta.description) {
    const words = normalizeToken(meta.description).split(/\s+/);
    const seen = new Set<string>();
    for (const w of words) {
      if (w.length < 4 || STOP_WORDS.has(w) || seen.has(w)) continue;
      seen.add(w);
      tokens.push(`tx:${w}`);
    }
  }
  if (meta.year) {
    tokens.push(`dec:${Math.floor(meta.year / 10) * 10}`);
  }
  return tokens;
}

export function buildCorpusStats(metas: Iterable<FilmMeta>): CorpusStats {
  const keywordDf = new Map<string, number>();
  const tokenDf = new Map<string, number>();
  const tokensByKey = new Map<string, string[]>();
  let docCount = 0;

  for (const m of metas) {
    docCount++;
    const seenKw = new Set<string>();
    for (const kw of m.keywords ?? []) {
      const k = kw.trim().toLowerCase();
      if (!k || seenKw.has(k)) continue;
      seenKw.add(k);
      keywordDf.set(k, (keywordDf.get(k) ?? 0) + 1);
    }
    const tokens = extractSemanticTokens(m);
    tokensByKey.set(m.key, tokens);
    const seenTok = new Set<string>();
    for (const tok of tokens) {
      if (seenTok.has(tok)) continue;
      seenTok.add(tok);
      tokenDf.set(tok, (tokenDf.get(tok) ?? 0) + 1);
    }
  }

  return { docCount: Math.max(1, docCount), keywordDf, tokenDf, tokensByKey };
}

export function idfWeight(df: number, docCount: number): number {
  return Math.log((docCount + 1) / (df + 1)) + 0.5;
}

export function buildFilmRepresentation(meta: FilmMeta, corpus: CorpusStats): FilmRepresentation {
  const vibe = extractVibeVector(meta);
  const yearNorm = meta.year ? clamp((meta.year - 1950) / 76, 0, 1) : 0.65;
  const runtimeNorm = meta.runtime ? clamp((meta.runtime - 75) / 110, 0, 1) : 0.4;
  const reachNorm = meta.voteCount ? audienceReach(meta.voteCount) : 0.55;

  const denseFeatures = [...vibeToArray(vibe), yearNorm, runtimeNorm, reachNorm];
  const tokens = corpus.tokensByKey.get(meta.key) ?? extractSemanticTokens(meta);

  const rawTfidf = new Map<string, number>();
  for (const tok of tokens) {
    const df = corpus.tokenDf.get(tok) ?? 1;
    const baseWeight = tok.startsWith("kw:") ? 1.5 : tok.startsWith("g:") ? 1.0 : tok.startsWith("dec:") ? 0.65 : 0.55;
    const idf = idfWeight(df, corpus.docCount);
    rawTfidf.set(tok, (rawTfidf.get(tok) ?? 0) + baseWeight * idf);
  }

  let normSq = 0;
  for (const val of rawTfidf.values()) normSq += val * val;
  const norm = Math.sqrt(normSq) || 1;
  const tfidf = new Map<string, number>();
  for (const [k, v] of rawTfidf) tfidf.set(k, v / norm);

  return {
    key: meta.key,
    meta,
    vibe,
    denseFeatures,
    tfidf,
  };
}

export function genrePairsOf(genres: string[]): string[] {
  const unique = [...new Set(genres.map((g) => g.trim()).filter(Boolean))].slice(0, 4);
  const pairs: string[] = [];
  for (let i = 0; i < unique.length; i++) {
    for (let j = i + 1; j < unique.length; j++) {
      pairs.push([unique[i], unique[j]].sort((a, b) => a.localeCompare(b, "tr")).join(" + "));
    }
  }
  return pairs;
}

function sparseCosine(a: Map<string, number>, b: Map<string, number>): number {
  if (!a.size || !b.size) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [k, v] of small) {
    const other = large.get(k);
    if (other !== undefined) dot += v * other;
  }
  return clamp(dot, 0, 1);
}

/**
 * Iki film arasindaki birlesik benzerlik [0, 1].
 * Vibe vektoru (duz dizi erisimi) + TF-IDF anlamsal vektor harmani.
 */
export function filmSimilarity(a: FilmRepresentation, b: FilmRepresentation): number {
  const vSim = vibeArraySimilarity(a.denseFeatures, b.denseFeatures);
  const sSim = sparseCosine(a.tfidf, b.tfidf);
  return ENGINE_CONFIG.knn.vibeWeight * vSim + ENGINE_CONFIG.knn.semanticWeight * sSim;
}
