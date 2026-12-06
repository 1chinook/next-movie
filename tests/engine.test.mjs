import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCorpusStats,
  buildFilmRepresentation,
  extractVibeVector,
  filmSimilarity,
  findCatalogNeighbors,
  mmrRerank,
  recommendV2,
} from "../.next/behavior-tests/engine/index.js";
import {
  auditFilmMetas,
  ndcgAtK,
  pairwiseAccuracy,
  splitHoldoutByDate,
} from "../.next/behavior-tests/engine/eval.js";
import { collectEngineFeedback, includeSharedHistory, withHistoryMetadata } from "../.next/behavior-tests/history.js";
import { fetchTmdbMovieDetail, hasNonLatinCredit } from "../.next/behavior-tests/tmdb.js";
import { parseValidatedVibe, parseValidatedVibeBatch } from "../.next/behavior-tests/vibeEnrichment.js";

function meta(key, name, overrides = {}) {
  return {
    key,
    slug: key.replace(/[^a-z0-9]+/gi, "-").toLowerCase(),
    name,
    year: 2020,
    directors: [],
    actors: [],
    genres: [],
    countries: [],
    url: `https://letterboxd.com/film/${key}/`,
    ...overrides,
  };
}

const EEAAO = meta("eeaao|2022", "Everything Everywhere All at Once", {
  year: 2022,
  runtime: 140,
  originalLanguage: "en",
  genres: ["Aksiyon", "Macera", "Bilim-Kurgu"],
  genreIds: [28, 12, 878],
  keywords: ["mother", "martial arts", "kung fu", "nihilism", "philosophy", "generations conflict", "surrealism"],
  countries: ["Amerika Birleşik Devletleri"],
  avgRating: 4.05,
  voteCount: 8763,
  description: "Kocasıyla Çin'den Amerika'ya göçen Evelyn alternatif hayatlarla bağlantılı diğer evrenleri keşfederek çılgın bir maceraya sürüklenir.",
});

const SNOWBLOOD = meta("snowblood|1973", "Lady Snowblood", {
  year: 1973,
  runtime: 97,
  originalLanguage: "ja",
  genres: ["Aksiyon", "Suç", "Dram"],
  genreIds: [28, 80, 18],
  keywords: ["japan", "assassin", "revenge", "blood bath", "rape and revenge", "meiji period"],
  countries: ["Japonya"],
  avgRating: 4.01,
  voteCount: 457,
  description: "Babası katledilir, annesi tecavüze uğrar; intikam gözünü kör etmiştir ve salt intikam duygusuna dayanan kanlı bir hikaye.",
});

const SPIDER_VERSE = meta("spider-verse|2018", "Spider-Man: Into the Spider-Verse", {
  year: 2018,
  runtime: 117,
  originalLanguage: "en",
  genres: ["Animasyon", "Aksiyon", "Macera", "Bilim-Kurgu"],
  genreIds: [16, 28, 12, 878],
  keywords: ["superhero", "alternate universe", "coming of age", "family"],
  countries: ["Amerika Birleşik Devletleri"],
  avgRating: 4.31,
  voteCount: 18372,
});

const ARRIETTY = meta("arrietty|2010", "The Secret World of Arrietty", {
  year: 2010,
  runtime: 94,
  originalLanguage: "ja",
  genres: ["Fantastik", "Animasyon", "Aile"],
  genreIds: [14, 16, 10751],
  keywords: ["japan", "friendship", "family", "coming of age"],
  countries: ["Japonya"],
  avgRating: 3.94,
  voteCount: 3100,
});

const OLDBOY = meta("oldboy|2003", "Oldboy", {
  year: 2003,
  runtime: 120,
  originalLanguage: "ko",
  genres: ["Gerilim", "Gizem", "Dram"],
  genreIds: [53, 9648, 18],
  keywords: ["revenge", "martial arts", "rage and hate", "hostility", "brutality"],
  countries: ["Güney Kore"],
  avgRating: 4.15,
  voteCount: 10488,
});

test("extractVibeVector and filmSimilarity cleanly separate EEAAO from Lady Snowblood", () => {
  const vEeaao = extractVibeVector(EEAAO);
  const vSnow = extractVibeVector(SNOWBLOOD);

  assert.ok(vEeaao.tone > vSnow.tone + 0.45, `Expected EEAAO tone (${vEeaao.tone}) >> Snowblood (${vSnow.tone})`);
  assert.ok(vEeaao.warmth > vSnow.warmth + 0.45, `Expected EEAAO warmth (${vEeaao.warmth}) >> Snowblood (${vSnow.warmth})`);
  assert.ok(vSnow.intensity > vEeaao.intensity + 0.45, `Expected Snowblood intensity (${vSnow.intensity}) >> EEAAO (${vEeaao.intensity})`);
  assert.ok(vEeaao.surrealism > vSnow.surrealism + 0.45);
  assert.ok(vEeaao.accessibility > vSnow.accessibility + 0.45);

  const corpus = buildCorpusStats([EEAAO, SNOWBLOOD, SPIDER_VERSE, ARRIETTY, OLDBOY]);
  const rEeaao = buildFilmRepresentation(EEAAO, corpus);
  const rSnow = buildFilmRepresentation(SNOWBLOOD, corpus);
  const rSpider = buildFilmRepresentation(SPIDER_VERSE, corpus);
  const rOldboy = buildFilmRepresentation(OLDBOY, corpus);

  const simEeaaoSpider = filmSimilarity(rEeaao, rSpider);
  const simEeaaoSnow = filmSimilarity(rEeaao, rSnow);
  const simSnowOldboy = filmSimilarity(rSnow, rOldboy);

  assert.ok(simEeaaoSpider > simEeaaoSnow + 0.25, `sim(EEAAO,Spider)=${simEeaaoSpider} should >> sim(EEAAO,Snowblood)=${simEeaaoSnow}`);
  assert.ok(simSnowOldboy > simEeaaoSnow + 0.15, `sim(Snowblood,Oldboy)=${simSnowOldboy} should > sim(EEAAO,Snowblood)=${simEeaaoSnow}`);
});

test("v2 separates EEAAO from Lady Snowblood even in surface-tag trap (Action+Crime+Drama+Japan all positive)", () => {
  const metas = new Map([
    ["hot-fuzz|2007", meta("hot-fuzz|2007", "Hot Fuzz", { year: 2007, genres: ["Aksiyon", "Suç", "Komedi"], genreIds: [28, 80, 35], keywords: ["parody", "police", "comedy"], avgRating: 4.0, voteCount: 8800 })],
    ["knives-out|2019", meta("knives-out|2019", "Knives Out", { year: 2019, genres: ["Komedi", "Suç", "Gizem"], genreIds: [35, 80, 9648], keywords: ["detective", "whodunit", "family"], avgRating: 4.05, voteCount: 14900 })],
    ["spirited|2001", meta("spirited|2001", "Spirited Away", { year: 2001, originalLanguage: "ja", countries: ["Japonya"], genres: ["Animasyon", "Aile", "Fantastik"], genreIds: [16, 10751, 14], keywords: ["japan", "magic", "coming of age", "friendship"], avgRating: 4.4, voteCount: 19000 })],
    ["intouchables|2011", meta("intouchables|2011", "The Intouchables", { year: 2011, genres: ["Dram", "Komedi"], genreIds: [18, 35], keywords: ["friendship", "empathy", "feel good"], avgRating: 4.15, voteCount: 17000 })],
    ["requiem|2000", meta("requiem|2000", "Requiem for a Dream", { year: 2000, genres: ["Dram"], genreIds: [18], keywords: ["drug addiction", "tragedy", "despair", "bleak"], avgRating: 4.0, voteCount: 11500 })],
    [OLDBOY.key, OLDBOY],
    [EEAAO.key, EEAAO],
    [SNOWBLOOD.key, SNOWBLOOD],
    [ARRIETTY.key, ARRIETTY],
  ]);

  const watched = [
    { key: "hot-fuzz|2007", name: "Hot Fuzz", rating: 5.0, liked: true },
    { key: "knives-out|2019", name: "Knives Out", rating: 5.0, liked: true },
    { key: "spirited|2001", name: "Spirited Away", rating: 5.0, liked: true },
    { key: "intouchables|2011", name: "The Intouchables", rating: 4.5 },
    { key: "requiem|2000", name: "Requiem for a Dream", rating: 1.5 },
    { key: OLDBOY.key, name: OLDBOY.name, rating: 1.5 },
  ];
  const userA = { label: "A", source: "export", watched, watchlist: [] };
  const userB = { label: "B", source: "export", watched, watchlist: [] };
  const candidates = [EEAAO, ARRIETTY, SNOWBLOOD].map((m) => ({
    ref: { key: m.key, name: m.name, year: m.year, slug: m.slug },
    inA: false,
    inB: false,
    source: "discover",
  }));

  const { recs } = recommendV2(userA, userB, candidates, metas, { useMmr: false });
  const eeaaoRec = recs.find((r) => r.meta.key === EEAAO.key);
  const arriettyRec = recs.find((r) => r.meta.key === ARRIETTY.key);
  const snowRec = recs.find((r) => r.meta.key === SNOWBLOOD.key);

  assert.ok(eeaaoRec && arriettyRec && snowRec);
  assert.ok(eeaaoRec.score >= snowRec.score + 30, `EEAAO (${eeaaoRec.score}) should beat Snowblood (${snowRec.score}) by >=30`);
  assert.ok(arriettyRec.score >= snowRec.score + 30, `Warm Japanese film Arrietty (${arriettyRec.score}) should not be punished by Snowblood/Japan confusion`);
  assert.ok(snowRec.warnings.length > 0, "Snowblood should emit a tone/similarity warning");
});

test("feedback tags ('too_dark', 'too_violent') exclude dismissed film and penalize similar bleak/violent films", () => {
  const metas = new Map([
    [EEAAO.key, EEAAO],
    [SPIDER_VERSE.key, SPIDER_VERSE],
    [SNOWBLOOD.key, SNOWBLOOD],
    [OLDBOY.key, OLDBOY],
  ]);
  const watched = [
    { key: SPIDER_VERSE.key, name: SPIDER_VERSE.name, rating: 4.5 },
  ];
  const userA = { label: "A", source: "export", watched, watchlist: [] };
  const userB = { label: "B", source: "export", watched, watchlist: [] };
  const candidates = [EEAAO, SNOWBLOOD, OLDBOY].map((m) => ({
    ref: { key: m.key, name: m.name, year: m.year, slug: m.slug },
    inA: false,
    inB: false,
    source: "discover",
  }));

  const before = recommendV2(userA, userB, candidates, metas, { useMmr: false });
  const oldboyBefore = before.recs.find((r) => r.meta.key === OLDBOY.key);

  const feedback = collectEngineFeedback([], [
    {
      key: SNOWBLOOD.key,
      name: SNOWBLOOD.name,
      kind: "dismissed",
      tags: ["too_dark", "too_violent", "humorless"],
      createdAt: "2026-12-06T00:00:00Z",
    },
  ]);
  const after = recommendV2(userA, userB, candidates, metas, { useMmr: false, feedback });
  const oldboyAfter = after.recs.find((r) => r.meta.key === OLDBOY.key);

  assert.equal(after.recs.some((r) => r.meta.key === SNOWBLOOD.key), false, "Dismissed film must be hidden");
  assert.ok(oldboyBefore && oldboyAfter && oldboyAfter.score < oldboyBefore.score - 10, `Expected Oldboy score to drop after bleak/violent dismissal (${oldboyBefore?.score} -> ${oldboyAfter?.score})`);
});

test("MMR reranking preserves top pick while diversifying repeated directors in top slots", () => {
  const f1 = meta("d1|2020", "DirA One", { directors: ["Director A"], genres: ["Komedi"], avgRating: 4.2, voteCount: 5000 });
  const f2 = meta("d2|2021", "DirA Two", { directors: ["Director A"], genres: ["Komedi"], avgRating: 4.1, voteCount: 4800 });
  const f3 = meta("d3|2022", "DirB Alt", { directors: ["Director B"], genres: ["Bilim-Kurgu", "Macera"], keywords: ["multiverse"], avgRating: 4.0, voteCount: 5000 });

  const corpus = buildCorpusStats([f1, f2, f3]);
  const reps = new Map([f1, f2, f3].map((m) => [m.key, buildFilmRepresentation(m, corpus)]));
  const recs = [
    { meta: f1, detailsUnavailable: false, source: "discover", inA: false, inB: false, matchA: 86, matchB: 86, score: 86, reasons: [], warnings: [] },
    { meta: f2, detailsUnavailable: false, source: "discover", inA: false, inB: false, matchA: 85, matchB: 85, score: 85, reasons: [], warnings: [] },
    { meta: f3, detailsUnavailable: false, source: "discover", inA: false, inB: false, matchA: 83, matchB: 83, score: 83, reasons: [], warnings: [] },
  ];

  const reranked = mmrRerank(recs, reps);
  assert.equal(reranked[0].meta.key, "d1|2020", "Top pick must remain #1");
  assert.equal(reranked[1].meta.key, "d3|2022", "MMR should promote diverse director/vibe over duplicate director");
});

test("findCatalogNeighbors surfaces vibe-close unseen films while avoiding disliked cluster", () => {
  const metas = new Map([
    [EEAAO.key, EEAAO],
    [SPIDER_VERSE.key, SPIDER_VERSE],
    [SNOWBLOOD.key, SNOWBLOOD],
    [OLDBOY.key, OLDBOY],
  ]);
  const userA = { label: "A", source: "export", watched: [{ key: EEAAO.key, name: EEAAO.name, rating: 5.0 }, { key: SNOWBLOOD.key, name: SNOWBLOOD.name, rating: 1.5 }], watchlist: [] };
  const userB = { label: "B", source: "export", watched: [{ key: EEAAO.key, name: EEAAO.name, rating: 5.0 }, { key: SNOWBLOOD.key, name: SNOWBLOOD.name, rating: 1.5 }], watchlist: [] };

  const res = recommendV2(userA, userB, [], metas);
  const neighbors = findCatalogNeighbors(
    res.modelA,
    res.modelB,
    res.representations.values(),
    new Set([EEAAO.key, SNOWBLOOD.key]),
    new Set(),
    5,
  );
  assert.equal(neighbors[0]?.ref.key, SPIDER_VERSE.key);
  assert.equal(neighbors.some((n) => n.ref.key === OLDBOY.key), false);
});

test("parseValidatedVibe enforces [0,1] bounds and eval utilities compute holdout/NDCG/audit accurately", () => {
  assert.equal(parseValidatedVibe({ tone: 1.5, humor: -0.2 }), null);
  const valid = parseValidatedVibe({ tone: 0.82, humor: 0.75, pace: 0.9, warmth: 0.85, intensity: 0.25, surrealism: 0.92, depth: 0.88, accessibility: 0.95 });
  assert.equal(valid?.tone, 0.82);

  const batch = parseValidatedVibeBatch({
    items: [
      { key: "eeaao|2022", tone: 0.85, humor: 0.8, pace: 0.95, warmth: 0.9, intensity: 0.35, surrealism: 0.95, depth: 0.85, accessibility: 0.88 },
      { key: "bad|2000", tone: 5.0, humor: -1 },
    ],
  });
  assert.equal(batch.size, 1);
  assert.equal(batch.get("eeaao|2022")?.humor, 0.8);

  const split = splitHoldoutByDate({
    label: "A",
    source: "export",
    watchlist: [],
    watched: [
      { key: "a", name: "A", rating: 4.5, watchedDate: "2024-01-01" },
      { key: "b", name: "B", rating: 2.0, watchedDate: "2024-02-01" },
      { key: "c", name: "C", rating: 5.0, watchedDate: "2024-03-01" },
      { key: "d", name: "D", rating: 1.5, watchedDate: "2024-04-01" },
      { key: "e", name: "E", rating: 4.0, watchedDate: "2024-05-01" },
      { key: "f", name: "F", rating: 2.5, watchedDate: "2024-06-01" },
    ],
  }, 0.33);
  assert.deepEqual(split.holdout.map((f) => f.key), ["e", "f"]);
  assert.equal(ndcgAtK([3, 2, 1, 0], 4), 1);
  assert.equal(pairwiseAccuracy([{ key: "a", rating: 4.5, predicted: 80 }, { key: "b", rating: 2.0, predicted: 30 }]).accuracy, 1);

  const report = auditFilmMetas([EEAAO, SNOWBLOOD]);
  assert.equal(report.total, 2);
  assert.equal(report.withKeywords, 2);
});

test("externally added WatchedTogether film with metadata, ratings, and feedbackTags immediately steers v2", () => {
  const baseMetas = new Map([
    [EEAAO.key, EEAAO],
    [SPIDER_VERSE.key, SPIDER_VERSE],
    [OLDBOY.key, OLDBOY],
  ]);
  const externalHistory = [
    {
      key: SNOWBLOOD.key,
      tmdbId: 2487,
      name: SNOWBLOOD.name,
      year: SNOWBLOOD.year,
      markedAt: "2026-12-06T20:00:00.000Z",
      meta: { ...SNOWBLOOD, tmdbId: 2487 },
      ratings: { a: 1.5, b: 1.5 },
      feedbackTags: ["too_dark", "too_violent", "humorless"],
    },
  ];

  const mergedMetas = withHistoryMetadata(baseMetas, externalHistory);
  assert.ok(mergedMetas.has(SNOWBLOOD.key), "External film metadata should merge into analysis metas");

  const userA = includeSharedHistory(
    { label: "A", profileId: "a", source: "export", watched: [{ key: SPIDER_VERSE.key, name: SPIDER_VERSE.name, rating: 5.0 }], watchlist: [] },
    externalHistory,
    mergedMetas,
  );
  const userB = includeSharedHistory(
    { label: "B", profileId: "b", source: "export", watched: [{ key: SPIDER_VERSE.key, name: SPIDER_VERSE.name, rating: 5.0 }], watchlist: [] },
    externalHistory,
    mergedMetas,
  );

  const candidates = [EEAAO, OLDBOY].map((m) => ({
    ref: { key: m.key, name: m.name, year: m.year, slug: m.slug },
    inA: false,
    inB: false,
    source: "discover",
  }));

  const { recs } = recommendV2(userA, userB, candidates, mergedMetas, {
    useMmr: false,
    feedback: collectEngineFeedback(externalHistory, []),
  });
  const eeaaoRec = recs.find((r) => r.meta.key === EEAAO.key);
  const oldboyRec = recs.find((r) => r.meta.key === OLDBOY.key);
  assert.ok(eeaaoRec && oldboyRec);
  assert.ok(eeaaoRec.score > oldboyRec.score + 25, `EEAAO (${eeaaoRec.score}) should strongly outscore Oldboy (${oldboyRec.score})`);
});

test("fetchTmdbMovieDetail falls back to en-US credits when tr-TR returns non-Latin director/actor names", async () => {
  assert.equal(hasNonLatinCredit(["藤田敏八"]), true);
  assert.equal(hasNonLatinCredit(["Nuri Bilge Ceylan", "Alfonso Cuarón"]), false);

  const origFetch = globalThis.fetch;
  const origToken = process.env.TMDB_READ_TOKEN;
  process.env.TMDB_READ_TOKEN = "test-token";
  let creditsFallbackCalled = false;

  try {
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes("/movie/2487/credits")) {
        creditsFallbackCalled = true;
        return new Response(JSON.stringify({
          crew: [{ job: "Director", name: "Toshiya Fujita" }, { job: "Writer", name: "Norio Osada" }],
          cast: [{ name: "Meiko Kaji", order: 0 }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        id: 2487,
        imdb_id: "tt0158714",
        title: "Lady Snowblood",
        original_title: "修羅雪姫",
        original_language: "ja",
        release_date: "1973-12-01",
        runtime: 97,
        vote_average: 7.5,
        vote_count: 457,
        genres: [{ id: 28, name: "Aksiyon" }],
        production_countries: [{ iso_3166_1: "JP", name: "Japan" }],
        keywords: { keywords: [{ id: 1, name: "revenge" }] },
        credits: {
          crew: [{ job: "Director", name: "藤田敏八" }],
          cast: [{ name: "梶芽衣子", order: 0 }],
        },
      }), { status: 200 });
    };

    const meta = await fetchTmdbMovieDetail(2487);
    assert.equal(creditsFallbackCalled, true);
    assert.deepEqual(meta.directors, ["Toshiya Fujita"]);
    assert.deepEqual(meta.writers, ["Norio Osada"]);
    assert.deepEqual(meta.actors, ["Meiko Kaji"]);
  } finally {
    globalThis.fetch = origFetch;
    if (origToken === undefined) delete process.env.TMDB_READ_TOKEN;
    else process.env.TMDB_READ_TOKEN = origToken;
  }
});
