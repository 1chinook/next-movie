import assert from "node:assert/strict";
import { test } from "node:test";
import JSZip from "jszip";
import { importLetterboxdFiles } from "../.next/behavior-tests/exportImport.js";
import {
  buildDiscoveryPayload,
  buildProfile,
  compare,
} from "../.next/behavior-tests/analysis.js";
import { recommendV2 } from "../.next/behavior-tests/engine/index.js";
import { selectDiscoveryCandidates } from "../.next/behavior-tests/tmdb.js";
import { includeSharedHistory, isSharedLoveFilm } from "../.next/behavior-tests/history.js";
import { audienceOf, creativeHighConceptScore, moodsFor } from "../.next/behavior-tests/moviePreferences.js";
import {
  computeConsensusRating,
  formatRatingSources,
  normalizeImdbRating,
  normalizeLetterboxdRating,
  normalizeMetacriticRating,
  normalizeRottenTomatoesRating,
  normalizeTmdbRating,
  parseMdblistRatings,
  parseOmdbRatings,
} from "../.next/behavior-tests/ratings.js";
import { orderRecommendations } from "../.next/behavior-tests/recommendationOrder.js";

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

test("Empirical Bayes genre scoring favors genuinely loved genre over ubiquitous lukewarm Drama", () => {
  const metas = new Map();
  const watched = [];
  for (let i = 0; i < 8; i++) {
    const k = `drama-${i}`;
    metas.set(k, meta(k, `Drama ${i}`, { genres: ["Dram"], genreIds: [18] }));
    watched.push({ key: k, name: `Drama ${i}`, rating: i === 0 ? 4.0 : 3.0 });
  }
  for (let i = 0; i < 3; i++) {
    const k = `scifi-${i}`;
    metas.set(k, meta(k, `SciFi ${i}`, { genres: ["Bilim Kurgu"], genreIds: [878] }));
    watched.push({ key: k, name: `SciFi ${i}`, rating: 5.0 });
  }

  const profile = buildProfile({ label: "A", source: "export", watched, watchlist: [] }, metas);
  const scifi = profile.features.get("genre:Bilim Kurgu");
  const drama = profile.features.get("genre:Dram");
  assert.ok(scifi && drama);
  assert.ok(scifi.score > drama.score, `Expected Bilim Kurgu (${scifi.score}) > Dram (${drama.score})`);
  assert.equal(profile.top.genre[0].name, "Bilim Kurgu");
});

test("diary.csv imports rewatch and watchedDate signals and boosts rewatch profile weight", async () => {
  const zip = new JSZip();
  zip.file("watched.csv", "Name,Year\nFilm One,2018\nFilm Two,2019\n");
  zip.file("ratings.csv", "Name,Year,Rating\nFilm One,2018,4.0\nFilm Two,2019,4.0\n");
  zip.file(
    "diary.csv",
    [
      "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date",
      "2026-01-10,Film One,2018,https://boxd.it/1,4.0,Yes,,2026-01-09",
      "2024-02-01,Film Two,2019,https://boxd.it/2,4.0,No,,2024-02-01",
      "2026-02-01,Film Two,2019,https://boxd.it/2,4.0,No,,2026-02-01",
    ].join("\n"),
  );
  const file = new File([await zip.generateAsync({ type: "uint8array" })], "export.zip");
  const data = await importLetterboxdFiles([file], "A");

  const one = data.watched.find((f) => f.name === "Film One");
  const two = data.watched.find((f) => f.name === "Film Two");
  assert.equal(one?.rewatched, true);
  assert.equal(one?.watchedDate, "2026-01-09");
  assert.equal(two?.rewatched, true);
  assert.equal(two?.watchedDate, "2026-02-01");

  const metas = new Map([
    ["film one|2018", meta("film one|2018", "Film One", { directors: ["Dir Rewatch"], genres: ["Bilim Kurgu"] })],
    ["film two|2019", meta("film two|2019", "Film Two", { directors: ["Dir Plain"], genres: ["Dram"] })],
  ]);
  const p = buildProfile(
    {
      label: "A",
      source: "export",
      watchlist: [],
      watched: [
        { key: "film one|2018", name: "Film One", year: 2018, rating: 4.0, rewatched: true },
        { key: "film two|2019", name: "Film Two", year: 2019, rating: 4.0 },
      ],
    },
    metas,
  );
  assert.ok(
    p.features.get("director:Dir Rewatch").score > p.features.get("director:Dir Plain").score,
    "Rewatched film should boost its director score",
  );
  assert.equal(p.favorites[0].meta.name, "Film One");
});

test("compare adjusts disagreements for strict vs generous raters, matches by tmdbId, and recommend excludes watched tmdbIds", () => {
  const metas = new Map([
    ["film 1|2020", meta("film 1|2020", "Film 1", { tmdbId: 101, genres: ["Dram"] })],
    ["film 2|2020", meta("film 2|2020", "Film 2", { tmdbId: 102, genres: ["Dram"] })],
    ["film 3|2020", meta("film 3|2020", "Film 3", { tmdbId: 103, genres: ["Dram"] })],
    ["film 4|2020", meta("film 4|2020", "Film 4", { tmdbId: 104, genres: ["Dram"] })],
    ["alias film|2020", meta("alias film|2020", "Alias Film", { tmdbId: 101, genres: ["Dram"] })],
  ]);

  const userA = {
    label: "Strict",
    source: "export",
    watchlist: [],
    watched: [
      { key: "film 1|2020", name: "Film 1", year: 2020, rating: 3.5 },
      { key: "film 2|2020", name: "Film 2", year: 2020, rating: 3.0 },
      { key: "film 3|2020", name: "Film 3", year: 2020, rating: 2.5 },
      { key: "film 4|2020", name: "Film 4", year: 2020, rating: 2.0 },
    ],
  };
  const userB = {
    label: "Generous",
    source: "export",
    watchlist: [],
    watched: [
      { key: "alias film|2020", name: "Alias Film", year: 2020, rating: 5.0 },
      { key: "film 2|2020", name: "Film 2", year: 2020, rating: 4.5 },
      { key: "film 3|2020", name: "Film 3", year: 2020, rating: 4.0 },
      { key: "film 4|2020", name: "Film 4", year: 2020, rating: 3.5 },
    ],
  };

  const pa = buildProfile(userA, metas);
  const pb = buildProfile(userB, metas);
  const compat = compare(userA, userB, pa, pb, metas);

  assert.equal(compat.commonWatched, 4);
  assert.ok((compat.correlation ?? 0) > 0.99);
  assert.equal(compat.disagreements.length, 0);

  const { recs } = recommendV2(
    userA,
    userB,
    [{ ref: { key: "alias film|2020", name: "Alias Film" }, inA: false, inB: true, source: "watchlist" }],
    metas,
    { excludeTmdbIds: new Set([101]) },
  );
  assert.equal(recs.length, 0);
});

test("buildDiscoveryPayload diversifies directors, avoids clashing seed genres, and emits excludeGenreIds and genrePairs", () => {
  const metas = new Map();
  const watchedA = [];
  const watchedB = [];

  for (let i = 0; i < 4; i++) {
    const ka = `a-dir1-${i}`;
    metas.set(ka, meta(ka, `Dir1 Movie ${i}`, {
      tmdbId: 200 + i,
      directors: ["Director One"],
      genres: ["Bilim Kurgu", "Gerilim"],
      genreIds: [878, 53],
    }));
    watchedA.push({ key: ka, name: `Dir1 Movie ${i}`, rating: 5.0 });
  }
  metas.set("a-horror-1", meta("a-horror-1", "Horror 1", {
    tmdbId: 301,
    directors: ["Horror Dir"],
    genres: ["Korku"],
    genreIds: [27],
  }));
  metas.set("a-horror-2", meta("a-horror-2", "Horror 2", {
    tmdbId: 302,
    directors: ["Horror Dir 2"],
    genres: ["Korku"],
    genreIds: [27],
  }));
  metas.set("a-safe", meta("a-safe", "Safe Alt", {
    tmdbId: 303,
    directors: ["Director Two"],
    genres: ["Bilim Kurgu", "Gerilim"],
    genreIds: [878, 53],
  }));
  watchedA.push(
    { key: "a-horror-1", name: "Horror 1", rating: 4.5 },
    { key: "a-horror-2", name: "Horror 2", rating: 4.5 },
    { key: "a-safe", name: "Safe Alt", rating: 4.5 },
  );

  for (let i = 0; i < 3; i++) {
    const kb = `b-safe-${i}`;
    metas.set(kb, meta(kb, `B Safe ${i}`, {
      tmdbId: 400 + i,
      directors: [`B Dir ${i}`],
      genres: ["Bilim Kurgu", "Gerilim"],
      genreIds: [878, 53],
    }));
    watchedB.push({ key: kb, name: `B Safe ${i}`, rating: 5.0 });
  }
  metas.set("b-hates-1", meta("b-hates-1", "Hated 1", { tmdbId: 410, genres: ["Korku"], genreIds: [27] }));
  metas.set("b-hates-2", meta("b-hates-2", "Hated 2", { tmdbId: 411, genres: ["Korku"], genreIds: [27] }));
  watchedB.push(
    { key: "b-hates-1", name: "Hated 1", rating: 1.0 },
    { key: "b-hates-2", name: "Hated 2", rating: 1.0 },
  );

  const userA = { label: "A", source: "export", watched: watchedA, watchlist: [] };
  const userB = { label: "B", source: "export", watched: watchedB, watchlist: [] };
  const pa = buildProfile(userA, metas);
  const pb = buildProfile(userB, metas);
  const compat = compare(userA, userB, pa, pb, metas);
  const payload = buildDiscoveryPayload(userA, userB, pa, pb, compat, metas);

  const dirOneSeedCount = payload.seeds.filter((s) => {
    const m = [...metas.values()].find((x) => x.tmdbId === s.tmdbId);
    return m?.directors.includes("Director One");
  }).length;
  assert.ok(dirOneSeedCount <= 2, `Expected Director One seeds <= 2, got ${dirOneSeedCount}`);
  assert.ok(payload.seeds.some((s) => s.tmdbId === 303), "Expected non-clashing Safe Alt to be selected before Korku seeds");
  assert.ok(payload.excludeGenreIds.includes(27), "Expected Korku (27) in excludeGenreIds");
  assert.ok(
    payload.genrePairs.some(([x, y]) => (x === 878 && y === 53) || (x === 53 && y === 878)),
    "Expected Sci-Fi + Thriller pair in genrePairs",
  );
});

test("buildDiscoveryPayload emits loved directors/languages and selectDiscoveryCandidates preserves blind spots", () => {
  const metas = new Map();
  const watchedA = [];
  const watchedB = [];
  for (let i = 0; i < 4; i++) {
    const ka = `fa-${i}`;
    const kb = `fb-${i}`;
    metas.set(ka, meta(ka, `French A ${i}`, {
      tmdbId: 800 + i,
      directors: ["Celine Sciamma"],
      originalLanguage: "fr",
      genres: ["Dram"],
      genreIds: [18],
    }));
    metas.set(kb, meta(kb, `French B ${i}`, {
      tmdbId: 820 + i,
      directors: ["Celine Sciamma"],
      originalLanguage: "fr",
      genres: ["Dram"],
      genreIds: [18],
    }));
    watchedA.push({ key: ka, name: `French A ${i}`, rating: 5.0 });
    watchedB.push({ key: kb, name: `French B ${i}`, rating: 5.0 });
  }
  metas.set("en-1", meta("en-1", "En 1", { tmdbId: 840, originalLanguage: "en", genres: ["Dram"], genreIds: [18] }));
  metas.set("en-2", meta("en-2", "En 2", { tmdbId: 841, originalLanguage: "en", genres: ["Dram"], genreIds: [18] }));
  watchedA.push({ key: "en-1", name: "En 1", rating: 4.5 }, { key: "en-2", name: "En 2", rating: 4.5 });
  watchedB.push({ key: "en-1", name: "En 1", rating: 4.5 }, { key: "en-2", name: "En 2", rating: 4.5 });

  const userA = { label: "A", source: "export", watched: watchedA, watchlist: [] };
  const userB = { label: "B", source: "export", watched: watchedB, watchlist: [] };
  const pa = buildProfile(userA, metas);
  const pb = buildProfile(userB, metas);
  const compat = compare(userA, userB, pa, pb, metas);
  const payload = buildDiscoveryPayload(userA, userB, pa, pb, compat, metas);

  assert.equal(payload.directors[0].name, "Celine Sciamma");
  assert.equal(payload.directors[0].owner, "both");
  assert.ok(payload.languages.includes("fr"));
  assert.ok(!payload.languages.includes("en"));

  const pool = [
    ...Array.from({ length: 15 }, (_, i) => ({
      tmdbId: 1000 + i,
      info: { fromSeeds: [] },
      key: `pop-${i}`,
      name: `Pop ${i}`,
      rank: 20 - i * 0.1,
      voteCount: 5000,
    })),
    {
      tmdbId: 2001,
      info: { fromSeeds: [], fromDirector: { name: "Dir X", owner: "both" } },
      key: "dir-1",
      name: "Dir 1",
      rank: 15,
      voteCount: 800,
    },
    {
      tmdbId: 2002,
      info: { fromSeeds: [], fromDirector: { name: "Dir X", owner: "both" } },
      key: "dir-2",
      name: "Dir 2",
      rank: 14,
      voteCount: 800,
    },
    {
      tmdbId: 2003,
      info: { fromSeeds: [], fromDirector: { name: "Dir X", owner: "both" } },
      key: "dir-3",
      name: "Dir 3",
      rank: 13,
      voteCount: 800,
    },
    {
      tmdbId: 2004,
      info: { fromSeeds: [], cultCanon: true },
      key: "cult-1",
      name: "Cult 1",
      rank: 12,
      voteCount: 900,
    },
  ];
  const selected = selectDiscoveryCandidates(pool, 14);
  assert.equal(selected.length, 14);
  const dirXPicks = selected.filter((c) => c.info.fromDirector?.name === "Dir X");
  assert.equal(dirXPicks.length, 2, "Should cap blind-spot picks per director at 2");
  assert.ok(selected.some((c) => c.tmdbId === 2004), "Should reserve a slot for cultCanon candidate");
});

test("recalibrated audiences and moods classify real film combinations accurately", () => {
  assert.equal(audienceOf(999), "niche");
  assert.equal(audienceOf(1000), "medium");
  assert.equal(audienceOf(4999), "medium");
  assert.equal(audienceOf(5000), "popular");

  // Grave of the Fireflies: Animation + Drama + War -> emotional & dark, NOT light
  const fireflies = moodsFor({ genreIds: [16, 18, 10752], genres: ["Animasyon", "Dram", "Savaş"] });
  assert.ok(!fireflies.includes("light"));
  assert.ok(fireflies.includes("dark"));

  // Star Wars / Spider-Man: Action + Adventure + Sci-Fi -> exciting & escapist, NOT thoughtful
  const sciFiBlockbuster = moodsFor({ genreIds: [28, 12, 878], genres: ["Aksiyon", "Macera", "Bilim-Kurgu"] });
  assert.ok(sciFiBlockbuster.includes("exciting"));
  assert.ok(sciFiBlockbuster.includes("escapist"));
  assert.ok(!sciFiBlockbuster.includes("thoughtful"));

  // Fast & Furious 6: Action + Crime + Thriller -> exciting, NOT dark
  const fastFurious = moodsFor({ genreIds: [28, 80, 53], genres: ["Aksiyon", "Suç", "Gerilim"] });
  assert.ok(fastFurious.includes("exciting"));
  assert.ok(!fastFurious.includes("dark"));

  // 12 Angry Men: pure Drama -> NOT emotional
  assert.ok(!moodsFor({ genreIds: [18], genres: ["Dram"] }).includes("emotional"));

  // Arrival: Drama + Sci-Fi + Mystery -> thoughtful
  assert.ok(moodsFor({ genreIds: [18, 878, 9648], genres: ["Dram", "Bilim-Kurgu", "Gizem"] }).includes("thoughtful"));

  // Drive: Drama + Thriller + Crime -> dark
  assert.ok(moodsFor({ genreIds: [18, 53, 80], genres: ["Dram", "Gerilim", "Suç"] }).includes("dark"));

  // In the Mood for Love: Drama + Romance -> emotional
  assert.ok(moodsFor({ genreIds: [18, 10749], genres: ["Dram", "Romantik"] }).includes("emotional"));
});

test("shared history high ratings mark sharedLove, drive discovery seeds/directors, and boost matching recs", () => {
  const metas = new Map([
    ["eeaao|2022", meta("eeaao|2022", "Everything Everywhere All at Once", {
      tmdbId: 545611,
      year: 2022,
      directors: ["Daniel Kwan", "Daniel Scheinert"],
      genres: ["Aksiyon", "Macera", "Bilim-Kurgu"],
      genreIds: [28, 12, 878],
      keywords: ["multiverse", "absurdism", "mother daughter relationship"],
      voteCount: 8665,
    })],
    ["lopsided|2021", meta("lopsided|2021", "Divisive Watch", {
      tmdbId: 9901,
      year: 2021,
      directors: ["Split Dir"],
      genres: ["Dram"],
      genreIds: [18],
      voteCount: 3000,
    })],
    ["base-1|2020", meta("base-1|2020", "Base One", {
      tmdbId: 9902,
      directors: ["Base Dir"],
      genres: ["Dram"],
      genreIds: [18],
      voteCount: 3000,
    })],
    ["base-2|2020", meta("base-2|2020", "Base Two", {
      tmdbId: 9903,
      directors: ["Base Dir"],
      genres: ["Dram"],
      genreIds: [18],
      voteCount: 3000,
    })],
    ["cand-shared-seed|2023", meta("cand-shared-seed|2023", "Shared Seed Hit", {
      tmdbId: 9910,
      genres: ["Bilim-Kurgu", "Komedi"],
      genreIds: [878, 35],
      avgRating: 3.9,
      voteCount: 4000,
    })],
    ["cand-plain|2023", meta("cand-plain|2023", "Plain Same Rating", {
      tmdbId: 9911,
      genres: ["Bilim-Kurgu", "Komedi"],
      genreIds: [878, 35],
      avgRating: 3.9,
      voteCount: 4000,
    })],
  ]);

  const sharedLovedFilm = {
    key: "eeaao|2022",
    tmdbId: 545611,
    name: "Everything Everywhere All at Once",
    year: 2022,
    markedAt: "2026-12-05T12:00:00.000Z",
    ratings: { pA: 5.0, pB: 4.5 },
  };
  const lopsidedFilm = {
    key: "lopsided|2021",
    tmdbId: 9901,
    name: "Divisive Watch",
    year: 2021,
    markedAt: "2026-12-01T12:00:00.000Z",
    ratings: { pA: 5.0, pB: 2.0 },
  };

  assert.equal(isSharedLoveFilm(sharedLovedFilm), true);
  assert.equal(isSharedLoveFilm(lopsidedFilm), false);

  const rawA = {
    label: "Ada",
    source: "export",
    profileId: "pA",
    watched: [
      { key: "base-1|2020", name: "Base One", rating: 4.0 },
      { key: "base-2|2020", name: "Base Two", rating: 4.0 },
    ],
    watchlist: [],
  };
  const rawB = {
    label: "Can",
    source: "export",
    profileId: "pB",
    watched: [
      { key: "base-1|2020", name: "Base One", rating: 4.0 },
      { key: "base-2|2020", name: "Base Two", rating: 4.0 },
    ],
    watchlist: [],
  };

  const userA = includeSharedHistory(rawA, [sharedLovedFilm, lopsidedFilm], metas);
  const userB = includeSharedHistory(rawB, [sharedLovedFilm, lopsidedFilm], metas);
  const eeaaoRefA = userA.watched.find((f) => f.key === "eeaao|2022");
  const lopsidedRefA = userA.watched.find((f) => f.key === "lopsided|2021");

  assert.equal(eeaaoRefA?.shared, true);
  assert.equal(eeaaoRefA?.sharedLove, true);
  assert.equal(eeaaoRefA?.liked, true);
  assert.equal(eeaaoRefA?.watchedDate, "2026-12-05");
  assert.equal(lopsidedRefA?.sharedLove, undefined);

  const pa = buildProfile(userA, metas);
  const pb = buildProfile(userB, metas);
  assert.equal(pa.favorites[0].meta.key, "eeaao|2022");
  assert.equal(pa.favorites[0].sharedLove, true);

  const compat = compare(userA, userB, pa, pb, metas);
  const payload = buildDiscoveryPayload(userA, userB, pa, pb, compat, metas);
  const eeaaoSeed = payload.seeds.find((s) => s.tmdbId === 545611);
  assert.ok(eeaaoSeed, "Expected sharedLove film in discovery seeds");
  assert.equal(eeaaoSeed.priority, "shared_love");
  assert.equal(eeaaoSeed.owner, "both");
  assert.ok(payload.directors.some((d) => d.name === "Daniel Kwan" && d.owner === "both"));

  const { recs } = recommendV2(
    userA,
    userB,
    [
      { ref: { key: "cand-plain|2023", name: "Plain Same Rating" }, inA: false, inB: false, source: "discover" },
      {
        ref: { key: "cand-shared-seed|2023", name: "Shared Seed Hit" },
        inA: false,
        inB: false,
        source: "discover",
        seedInfo: { fromSeeds: [{ name: "Everything Everywhere All at Once", owner: "both", sharedLove: true }] },
      },
    ],
    metas,
    { useMmr: false },
  );
  assert.equal(recs[0].meta.name, "Shared Seed Hit");
  assert.ok(recs[0].score > recs[1].score);
  assert.ok(recs[0].reasons.some((r) => r.includes("Birlikte bayıldığınız Everything Everywhere All at Once")));
});

test("keyword-aware moodsFor and creativeHighConceptScore distinguish EEAAO lane from generic superhero sequels", () => {
  const eeaaoNoKw = moodsFor({ genreIds: [28, 12, 878], genres: ["Aksiyon", "Macera", "Bilim-Kurgu"] });
  assert.ok(!eeaaoNoKw.includes("thoughtful"));

  const eeaaoWithKw = moodsFor({
    genreIds: [28, 12, 878],
    genres: ["Aksiyon", "Macera", "Bilim-Kurgu"],
    keywords: ["multiverse", "existentialism", "mother daughter relationship"],
  });
  assert.ok(eeaaoWithKw.includes("exciting"));
  assert.ok(eeaaoWithKw.includes("escapist"));
  assert.ok(eeaaoWithKw.includes("thoughtful"));
  assert.ok(eeaaoWithKw.includes("emotional"));

  const eeaaoScore = creativeHighConceptScore({
    genreIds: [28, 12, 878],
    genres: ["Aksiyon", "Macera", "Bilim-Kurgu"],
    keywords: ["multiverse", "absurdism", "mother daughter relationship"],
    avgRating: 3.85,
    voteCount: 8665,
  });
  const poorThingsScore = creativeHighConceptScore({
    genreIds: [878, 10749, 35],
    genres: ["Bilim-Kurgu", "Romantik", "Komedi"],
    keywords: ["surrealism", "self discovery"],
    avgRating: 3.9,
    voteCount: 4500,
  });
  const eternalSunshineScore = creativeHighConceptScore({
    genreIds: [878, 18, 10749],
    genres: ["Bilim-Kurgu", "Dram", "Romantik"],
    keywords: ["memory", "love of one's life"],
    avgRating: 4.05,
    voteCount: 15000,
  });
  const venomScore = creativeHighConceptScore({
    genreIds: [878, 28, 12],
    genres: ["Bilim-Kurgu", "Aksiyon", "Macera"],
    keywords: ["superhero", "based on comic", "sequel"],
    avgRating: 3.4,
    voteCount: 6000,
  });

  assert.ok(eeaaoScore >= 0.7, `Expected EEAAO score >= 0.7, got ${eeaaoScore}`);
  assert.ok(poorThingsScore >= 0.7, `Expected Poor Things score >= 0.7, got ${poorThingsScore}`);
  assert.ok(eternalSunshineScore >= 0.55, `Expected Eternal Sunshine score >= 0.55, got ${eternalSunshineScore}`);
  assert.ok(venomScore <= 0.15, `Expected generic superhero sequel score <= 0.15, got ${venomScore}`);
});

test("selectDiscoveryCandidates prioritizes sharedLove seeds and reserves inventiveVibe slots alongside blind spots", () => {
  const pool = [
    ...Array.from({ length: 16 }, (_, i) => ({
      tmdbId: 3000 + i,
      info: { fromSeeds: [] },
      key: `pop-${i}`,
      name: `Pop ${i}`,
      rank: 25 - i * 0.1,
      voteCount: 8000,
    })),
    {
      tmdbId: 3101,
      info: { fromSeeds: [{ name: "EEAAO", owner: "both", sharedLove: true }] },
      key: "sl-1",
      name: "Shared Love Hit 1",
      rank: 15,
      voteCount: 2500,
    },
    {
      tmdbId: 3102,
      info: { fromSeeds: [{ name: "EEAAO", owner: "both", sharedLove: true }] },
      key: "sl-2",
      name: "Shared Love Hit 2",
      rank: 14,
      voteCount: 2500,
    },
    {
      tmdbId: 3201,
      info: { fromSeeds: [], fromDirector: { name: "Dir Y", owner: "both" } },
      key: "dir-y1",
      name: "Dir Y 1",
      rank: 13,
      voteCount: 1500,
    },
    {
      tmdbId: 3202,
      info: { fromSeeds: [], cultCanon: true },
      key: "canon-1",
      name: "Canon 1",
      rank: 12,
      voteCount: 1500,
    },
    {
      tmdbId: 3301,
      info: { fromSeeds: [], inventiveVibe: true },
      key: "vibe-1",
      name: "Vibe 1",
      rank: 11,
      voteCount: 2000,
    },
  ];

  const selected = selectDiscoveryCandidates(pool, 15);
  assert.equal(selected.length, 15);
  assert.ok(selected.some((c) => c.tmdbId === 3101));
  assert.ok(selected.some((c) => c.tmdbId === 3102));
  assert.ok(selected.some((c) => c.tmdbId === 3201));
  assert.ok(selected.some((c) => c.tmdbId === 3202));
  assert.ok(selected.some((c) => c.tmdbId === 3301));
});

test("multi-source consensus balances inflated TMDB ratings and formats per-source badges", () => {
  const inflatedTmdbOnly = {
    tmdb: normalizeTmdbRating(8.4, 900),
    imdb: normalizeImdbRating(6.3, 180000),
    metacritic: normalizeMetacriticRating(52),
    rottenTomatoes: normalizeRottenTomatoesRating(56),
  };
  const inflatedConsensus = computeConsensusRating(inflatedTmdbOnly);
  assert.equal(inflatedConsensus.sourceCount, 4);
  assert.ok(inflatedConsensus.avgRating < inflatedTmdbOnly.tmdb.normalized);
  assert.ok(inflatedConsensus.avgRating < 3.4, `Expected consensus < 3.4, got ${inflatedConsensus.avgRating}`);
  assert.ok((inflatedConsensus.spread ?? 0) > 0.7);

  const eeaaoRatings = {
    tmdb: normalizeTmdbRating(7.7, 8665),
    imdb: normalizeImdbRating(7.8, 550000),
    letterboxd: normalizeLetterboxdRating(4.3, 3200000),
    metacritic: normalizeMetacriticRating(81),
    rottenTomatoes: normalizeRottenTomatoesRating(94),
  };
  const eeaaoConsensus = computeConsensusRating(eeaaoRatings);
  assert.equal(eeaaoConsensus.sourceCount, 5);
  assert.ok(
    eeaaoConsensus.avgRating >= 4.0 && eeaaoConsensus.avgRating <= 4.2,
    `Expected EEAAO consensus in 4.0..4.2, got ${eeaaoConsensus.avgRating}`,
  );

  const pills = formatRatingSources(eeaaoRatings);
  assert.deepEqual(
    pills.map((p) => `${p.label} ${p.value}`),
    ["IMDb 7.8", "LB 4.3★", "MC 81", "RT %94", "TMDB 7.7"],
  );
});

test("parseOmdbRatings and parseMdblistRatings handle real payloads, commas, N/A, and TMDB 0-100 scale", () => {
  const omdb = parseOmdbRatings({
    Response: "True",
    imdbRating: "7.8",
    imdbVotes: "550,412",
    Metascore: "N/A",
    Ratings: [
      { Source: "Internet Movie Database", Value: "7.8/10" },
      { Source: "Rotten Tomatoes", Value: "94%" },
      { Source: "Metacritic", Value: "81/100" },
    ],
  });
  assert.equal(omdb.imdb?.raw, 7.8);
  assert.equal(omdb.imdb?.votes, 550412);
  assert.equal(omdb.rottenTomatoes?.raw, 94);
  assert.equal(omdb.metacritic?.raw, 81);

  const invalidOmdb = parseOmdbRatings({ Response: "False", imdbRating: "N/A", imdbVotes: "N/A" });
  assert.deepEqual(invalidOmdb, {});

  const mdblist = parseMdblistRatings({
    ratings: [
      { source: "imdb", value: 8.0, votes: 536427 },
      { source: "letterboxd", value: 4.1, votes: 206831 },
      { source: "metacritic", value: 87, votes: 21 },
      { source: "tomatoes", value: 97 },
      { source: "tmdb", value: 76, votes: 6689 },
    ],
  });
  assert.equal(mdblist.imdb?.raw, 8.0);
  assert.equal(mdblist.letterboxd?.raw, 4.1);
  assert.equal(mdblist.metacritic?.raw, 87);
  assert.equal(mdblist.rottenTomatoes?.raw, 97);
  assert.equal(mdblist.tmdb?.raw, 7.6);
  assert.equal(mdblist.tmdb?.votes, 6689);
});

test("multi-source and high-IMDb-vote films stay reliable in rating sort and emit multi-source reason in recommend", () => {
  const metas = new Map();
  const watchedA = [];
  const watchedB = [];
  for (let i = 0; i < 4; i++) {
    const ka = `ra-${i}`;
    const kb = `rb-${i}`;
    metas.set(ka, meta(ka, `Ref A ${i}`, { genres: ["Dram"], genreIds: [18], voteCount: 2500 }));
    metas.set(kb, meta(kb, `Ref B ${i}`, { genres: ["Dram"], genreIds: [18], voteCount: 2500 }));
    watchedA.push({ key: ka, name: `Ref A ${i}`, rating: 4.5 });
    watchedB.push({ key: kb, name: `Ref B ${i}`, rating: 4.5 });
  }

  metas.set("cand-multi", meta("cand-multi", "Multi-Source Gem", {
    tmdbId: 9951,
    year: 2019,
    genres: ["Dram"],
    genreIds: [18],
    voteCount: 120,
    avgRating: 4.05,
    ratings: {
      tmdb: normalizeTmdbRating(7.8, 120),
      imdb: normalizeImdbRating(8.2, 45000),
      metacritic: normalizeMetacriticRating(85),
    },
  }));
  metas.set("cand-single-low", meta("cand-single-low", "Single Low Votes", {
    tmdbId: 9952,
    year: 2021,
    genres: ["Dram"],
    genreIds: [18],
    voteCount: 90,
    avgRating: 4.2,
    ratings: {
      tmdb: normalizeTmdbRating(9.0, 90),
    },
  }));

  const userA = { label: "Ada", source: "export", watched: watchedA, watchlist: [] };
  const userB = { label: "Can", source: "export", watched: watchedB, watchlist: [] };
  const { recs } = recommendV2(
    userA,
    userB,
    [
      { ref: { key: "cand-single-low", name: "Single Low Votes" }, inA: false, inB: false, source: "discover" },
      { ref: { key: "cand-multi", name: "Multi-Source Gem" }, inA: false, inB: false, source: "discover" },
    ],
    metas,
    { useMmr: false },
  );

  const sortedByRating = orderRecommendations(recs, "rating");
  assert.equal(sortedByRating[0].meta.name, "Multi-Source Gem");

  const multiRec = recs.find((r) => r.meta.name === "Multi-Source Gem");
  assert.ok(multiRec.reasons.some((r) => r.includes("Çoklu kaynak puanı yüksek") && r.includes("3 kaynak")));
});
