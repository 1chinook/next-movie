import assert from "node:assert/strict";
import { test } from "node:test";
import JSZip from "jszip";
import { importLetterboxdFiles } from "../.next/behavior-tests/exportImport.js";
import {
  buildDiscoveryPayload,
  buildProfile,
  compare,
  recommend,
} from "../.next/behavior-tests/analysis.js";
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

test("recommend detects bridge films, rewards genre-pair synergy, and ranks bridge above single-owner seed", () => {
  const metas = new Map();
  const watchedA = [];
  const watchedB = [];
  for (let i = 0; i < 4; i++) {
    const ka = `a-${i}`;
    const kb = `b-${i}`;
    metas.set(ka, meta(ka, `A ${i}`, { genres: ["Bilim Kurgu", "Gizem"], genreIds: [878, 9648], voteCount: 1500 }));
    metas.set(kb, meta(kb, `B ${i}`, { genres: ["Bilim Kurgu", "Gizem"], genreIds: [878, 9648], voteCount: 1500 }));
    watchedA.push({ key: ka, name: `A ${i}`, rating: 5.0 });
    watchedB.push({ key: kb, name: `B ${i}`, rating: 5.0 });
  }
  metas.set("cand-bridge", meta("cand-bridge", "Bridge Film", {
    tmdbId: 501,
    genres: ["Bilim Kurgu", "Gizem"],
    genreIds: [878, 9648],
    avgRating: 3.9,
    voteCount: 2000,
  }));
  metas.set("cand-single", meta("cand-single", "Single Seed Film", {
    tmdbId: 502,
    genres: ["Bilim Kurgu", "Gizem"],
    genreIds: [878, 9648],
    avgRating: 3.9,
    voteCount: 2000,
  }));

  const pa = buildProfile({ label: "Ada", source: "export", watched: watchedA, watchlist: [] }, metas);
  const pb = buildProfile({ label: "Can", source: "export", watched: watchedB, watchlist: [] }, metas);
  const recs = recommend(
    [
      {
        ref: { key: "cand-single", name: "Single Seed Film" },
        inA: false,
        inB: false,
        source: "discover",
        seedInfo: { fromSeeds: [{ name: "A 0", owner: "A" }] },
      },
      {
        ref: { key: "cand-bridge", name: "Bridge Film" },
        inA: false,
        inB: false,
        source: "discover",
        seedInfo: { fromSeeds: [{ name: "A 0", owner: "A" }, { name: "B 0", owner: "B" }] },
      },
    ],
    metas,
    pa,
    pb,
  );

  assert.equal(recs[0].meta.name, "Bridge Film");
  assert.equal(recs[0].bridge, true);
  assert.equal(recs[1].bridge, undefined);
  assert.ok(recs[0].score > recs[1].score);
  assert.ok(recs[0].reasons.some((r) => r.startsWith("Köprü film:")));
  assert.ok(recs[0].reasons.some((r) => r.includes("bileşimi")));
});

test("recommend enforces balance and penalizes clashing genres with warnings", () => {
  const metas = new Map();
  const watchedA = [];
  const watchedB = [];
  for (let i = 0; i < 4; i++) {
    const ka = `ha-${i}`;
    const kb = `hb-${i}`;
    metas.set(ka, meta(ka, `Horror A ${i}`, { genres: ["Korku"], genreIds: [27], voteCount: 1800 }));
    metas.set(kb, meta(kb, `Horror B ${i}`, { genres: ["Korku"], genreIds: [27], voteCount: 1800 }));
    watchedA.push({ key: ka, name: `Horror A ${i}`, rating: 5.0 });
    watchedB.push({ key: kb, name: `Horror B ${i}`, rating: 1.5 });

    const ca = `ca-${i}`;
    const cb = `cb-${i}`;
    metas.set(ca, meta(ca, `Shared ${i}`, { genres: ["Gerilim"], genreIds: [53], voteCount: 1800 }));
    metas.set(cb, meta(cb, `Shared B ${i}`, { genres: ["Gerilim"], genreIds: [53], voteCount: 1800 }));
    watchedA.push({ key: ca, name: `Shared ${i}`, rating: 4.5 });
    watchedB.push({ key: cb, name: `Shared B ${i}`, rating: 4.5 });
  }
  metas.set("balanced", meta("balanced", "Balanced Thriller", { genres: ["Gerilim"], genreIds: [53], avgRating: 3.7, voteCount: 2000 }));
  metas.set("lopsided", meta("lopsided", "Pure Horror", { genres: ["Korku"], genreIds: [27], avgRating: 3.7, voteCount: 2000 }));

  const pa = buildProfile({ label: "Ada", source: "export", watched: watchedA, watchlist: [] }, metas);
  const pb = buildProfile({ label: "Can", source: "export", watched: watchedB, watchlist: [] }, metas);
  const recs = recommend(
    [
      { ref: { key: "lopsided", name: "Pure Horror" }, inA: true, inB: false, source: "watchlist" },
      { ref: { key: "balanced", name: "Balanced Thriller" }, inA: true, inB: false, source: "watchlist" },
    ],
    metas,
    pa,
    pb,
  );

  assert.equal(recs[0].meta.name, "Balanced Thriller");
  const horrorRec = recs.find((r) => r.meta.name === "Pure Horror");
  assert.ok(horrorRec.warnings.some((w) => w.includes("Can") && w.includes("Korku")));
  assert.ok(recs[0].score > horrorRec.score);
});

test("learned audience reach rewards niche films for niche lovers more than for mainstream lovers", () => {
  const metas = new Map();
  const nicheWatched = [];
  const mainWatched = [];
  for (let i = 0; i < 4; i++) {
    const nk = `niche-${i}`;
    const mk = `main-${i}`;
    metas.set(nk, meta(nk, `Niche ${i}`, { genres: ["Dram"], voteCount: 120 }));
    metas.set(mk, meta(mk, `Main ${i}`, { genres: ["Dram"], voteCount: 9000 }));
    nicheWatched.push({ key: nk, name: `Niche ${i}`, rating: 4.5 });
    mainWatched.push({ key: mk, name: `Main ${i}`, rating: 4.5 });
  }
  metas.set("cand-niche", meta("cand-niche", "Indie Gem", { genres: ["Dram"], avgRating: 3.8, voteCount: 140 }));
  metas.set("cand-main", meta("cand-main", "Blockbuster", { genres: ["Dram"], avgRating: 3.8, voteCount: 9500 }));

  const pNicheA = buildProfile({ label: "N1", source: "export", watched: nicheWatched, watchlist: [] }, metas);
  const pNicheB = buildProfile({ label: "N2", source: "export", watched: nicheWatched, watchlist: [] }, metas);
  const pMainA = buildProfile({ label: "M1", source: "export", watched: mainWatched, watchlist: [] }, metas);
  const pMainB = buildProfile({ label: "M2", source: "export", watched: mainWatched, watchlist: [] }, metas);

  assert.ok(pNicheA.reachPref.mean < 0.58);
  assert.ok(pMainA.reachPref.mean > 0.85);

  const cands = [
    { ref: { key: "cand-niche", name: "Indie Gem" }, inA: false, inB: false, source: "discover" },
    { ref: { key: "cand-main", name: "Blockbuster" }, inA: false, inB: false, source: "discover" },
  ];
  const nicheRecs = recommend(cands, metas, pNicheA, pNicheB);
  const mainRecs = recommend(cands, metas, pMainA, pMainB);

  assert.equal(nicheRecs[0].meta.name, "Indie Gem");
  assert.equal(mainRecs[0].meta.name, "Blockbuster");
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

  const recs = recommend(
    [{ ref: { key: "alias film|2020", name: "Alias Film" }, inA: false, inB: true, source: "watchlist" }],
    metas,
    pa,
    pb,
    new Set([101]),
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

test("recommend boosts director blind spots and taste-aligned cult classics with natural reasons", () => {
  const metas = new Map();
  const watchedA = [];
  const watchedB = [];
  for (let i = 0; i < 4; i++) {
    const ka = `da-${i}`;
    const kb = `db-${i}`;
    metas.set(ka, meta(ka, `Dir A ${i}`, {
      directors: ["Denis Villeneuve"],
      genres: ["Bilim Kurgu", "Gerilim"],
      genreIds: [878, 53],
      voteCount: 2500,
    }));
    metas.set(kb, meta(kb, `Dir B ${i}`, {
      directors: ["Denis Villeneuve"],
      genres: ["Bilim Kurgu", "Gerilim"],
      genreIds: [878, 53],
      voteCount: 2500,
    }));
    watchedA.push({ key: ka, name: `Dir A ${i}`, rating: 5.0 });
    watchedB.push({ key: kb, name: `Dir B ${i}`, rating: 5.0 });
  }

  metas.set("cand-cult-dir", meta("cand-cult-dir", "Blind Spot Masterpiece", {
    tmdbId: 601,
    year: 1995,
    directors: ["Denis Villeneuve"],
    genres: ["Bilim Kurgu", "Gerilim"],
    genreIds: [878, 53],
    avgRating: 4.1,
    voteCount: 4000,
  }));
  metas.set("cand-ordinary", meta("cand-ordinary", "Ordinary Genre Film", {
    tmdbId: 602,
    year: 2021,
    directors: ["Other Director"],
    genres: ["Bilim Kurgu", "Gerilim"],
    genreIds: [878, 53],
    avgRating: 3.6,
    voteCount: 4000,
  }));

  const pa = buildProfile({ label: "Ada", source: "export", watched: watchedA, watchlist: [] }, metas);
  const pb = buildProfile({ label: "Can", source: "export", watched: watchedB, watchlist: [] }, metas);
  const recs = recommend(
    [
      { ref: { key: "cand-ordinary", name: "Ordinary Genre Film" }, inA: false, inB: false, source: "discover" },
      {
        ref: { key: "cand-cult-dir", name: "Blind Spot Masterpiece" },
        inA: false,
        inB: false,
        source: "discover",
        seedInfo: { fromSeeds: [], fromDirector: { name: "Denis Villeneuve", owner: "both" }, cultCanon: true },
      },
    ],
    metas,
    pa,
    pb,
  );

  assert.equal(recs[0].meta.name, "Blind Spot Masterpiece");
  assert.ok(recs[0].score > recs[1].score);
  assert.ok(recs[0].reasons.some((r) => r.includes("kaçırılmaması gereken eksiklerinden")));
  assert.ok(recs[0].reasons.some((r) => r.includes("kült klasik")));
});

test("cult classic guard blocks boost and cult reason when a user dislikes the genre", () => {
  const metas = new Map();
  const watchedA = [];
  const watchedB = [];
  for (let i = 0; i < 4; i++) {
    const ka = `ga-${i}`;
    const kb = `gb-${i}`;
    metas.set(ka, meta(ka, `Shared ${i}`, { genres: ["Dram"], genreIds: [18], voteCount: 2000 }));
    metas.set(kb, meta(kb, `Shared B ${i}`, { genres: ["Dram"], genreIds: [18], voteCount: 2000 }));
    watchedA.push({ key: ka, name: `Shared ${i}`, rating: 4.5 });
    watchedB.push({ key: kb, name: `Shared B ${i}`, rating: 4.5 });
  }
  for (let i = 0; i < 3; i++) {
    const ha = `ha-${i}`;
    const hb = `hb-${i}`;
    metas.set(ha, meta(ha, `Horror A ${i}`, { genres: ["Korku"], genreIds: [27], voteCount: 2000 }));
    metas.set(hb, meta(hb, `Horror B ${i}`, { genres: ["Korku"], genreIds: [27], voteCount: 2000 }));
    watchedA.push({ key: ha, name: `Horror A ${i}`, rating: 4.5 });
    watchedB.push({ key: hb, name: `Horror B ${i}`, rating: 1.0 });
  }

  metas.set("horror-cult", meta("horror-cult", "Classic Horror Cult", {
    tmdbId: 701,
    year: 1980,
    genres: ["Korku", "Dram"],
    genreIds: [27, 18],
    avgRating: 4.2,
    voteCount: 15000,
  }));
  metas.set("safe-drama", meta("safe-drama", "Aligned Drama", {
    tmdbId: 702,
    year: 2010,
    genres: ["Dram"],
    genreIds: [18],
    avgRating: 3.9,
    voteCount: 3000,
  }));

  const pa = buildProfile({ label: "Ada", source: "export", watched: watchedA, watchlist: [] }, metas);
  const pb = buildProfile({ label: "Can", source: "export", watched: watchedB, watchlist: [] }, metas);
  const recs = recommend(
    [
      {
        ref: { key: "horror-cult", name: "Classic Horror Cult" },
        inA: false,
        inB: false,
        source: "discover",
        seedInfo: { fromSeeds: [], cultCanon: true },
      },
      { ref: { key: "safe-drama", name: "Aligned Drama" }, inA: false, inB: false, source: "discover" },
    ],
    metas,
    pa,
    pb,
  );

  assert.equal(recs[0].meta.name, "Aligned Drama");
  const horror = recs.find((r) => r.meta.name === "Classic Horror Cult");
  assert.ok(horror.warnings.some((w) => w.includes("Korku")));
  assert.ok(!horror.reasons.some((r) => r.includes("kült klasik") || r.includes("modern klasik")));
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

test("typical couple favors well-known films over overly niche titles and gates cult status by vote count", () => {
  const metas = new Map();
  const watchedA = [];
  const watchedB = [];
  for (let i = 0; i < 4; i++) {
    const ka = `ta-${i}`;
    const kb = `tb-${i}`;
    metas.set(ka, meta(ka, `Typ A ${i}`, { genres: ["Dram"], genreIds: [18], voteCount: 1800 }));
    metas.set(kb, meta(kb, `Typ B ${i}`, { genres: ["Dram"], genreIds: [18], voteCount: 1800 }));
    watchedA.push({ key: ka, name: `Typ A ${i}`, rating: 4.5 });
    watchedB.push({ key: kb, name: `Typ B ${i}`, rating: 4.5 });
  }

  metas.set("well-known", meta("well-known", "Well Known Classic", {
    tmdbId: 901,
    year: 1999,
    genres: ["Dram"],
    genreIds: [18],
    avgRating: 4.0,
    voteCount: 8000,
  }));
  metas.set("obscure-cut", meta("obscure-cut", "Obscure Deep Cut", {
    tmdbId: 902,
    year: 1999,
    genres: ["Dram"],
    genreIds: [18],
    avgRating: 4.0,
    voteCount: 550,
  }));
  metas.set("tiny-niche", meta("tiny-niche", "Tiny Niche Film", {
    tmdbId: 903,
    year: 2018,
    genres: ["Dram"],
    genreIds: [18],
    avgRating: 4.0,
    voteCount: 150,
  }));

  const pa = buildProfile({ label: "Ada", source: "export", watched: watchedA, watchlist: [] }, metas);
  const pb = buildProfile({ label: "Can", source: "export", watched: watchedB, watchlist: [] }, metas);
  const recs = recommend(
    [
      { ref: { key: "tiny-niche", name: "Tiny Niche Film" }, inA: false, inB: false, source: "discover" },
      { ref: { key: "obscure-cut", name: "Obscure Deep Cut" }, inA: false, inB: false, source: "discover" },
      { ref: { key: "well-known", name: "Well Known Classic" }, inA: false, inB: false, source: "discover" },
    ],
    metas,
    pa,
    pb,
  );

  assert.equal(recs[0].meta.name, "Well Known Classic");
  assert.ok(recs[0].reasons.some((r) => r.includes("kült klasik")));
  const obscure = recs.find((r) => r.meta.name === "Obscure Deep Cut");
  const tiny = recs.find((r) => r.meta.name === "Tiny Niche Film");
  assert.ok(!obscure.reasons.some((r) => r.includes("kült klasik")));
  assert.ok(recs[0].score > tiny.score);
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

test("recommend prevents ceiling saturation at 99 and keeps top picks separated", () => {
  const metas = new Map();
  const watchedA = [];
  const watchedB = [];
  for (let i = 0; i < 6; i++) {
    const ka = `sa-${i}`;
    const kb = `sb-${i}`;
    metas.set(ka, meta(ka, `Sat A ${i}`, {
      directors: ["Director Peak"],
      actors: ["Lead Star"],
      genres: ["Bilim Kurgu", "Gizem"],
      genreIds: [878, 9648],
      voteCount: 8000,
    }));
    metas.set(kb, meta(kb, `Sat B ${i}`, {
      directors: ["Director Peak"],
      actors: ["Lead Star"],
      genres: ["Bilim Kurgu", "Gizem"],
      genreIds: [878, 9648],
      voteCount: 8000,
    }));
    watchedA.push({ key: ka, name: `Sat A ${i}`, rating: 5.0, liked: true, rewatched: true });
    watchedB.push({ key: kb, name: `Sat B ${i}`, rating: 5.0, liked: true, rewatched: true });
  }

  metas.set("peak-1", meta("peak-1", "Peak One", {
    tmdbId: 951,
    year: 1998,
    directors: ["Director Peak"],
    actors: ["Lead Star"],
    genres: ["Bilim Kurgu", "Gizem"],
    genreIds: [878, 9648],
    avgRating: 4.3,
    voteCount: 18000,
  }));
  metas.set("peak-2", meta("peak-2", "Peak Two", {
    tmdbId: 952,
    year: 2019,
    directors: ["Director Peak"],
    genres: ["Bilim Kurgu"],
    genreIds: [878],
    avgRating: 3.7,
    voteCount: 2500,
  }));

  const pa = buildProfile({ label: "Ada", source: "export", watched: watchedA, watchlist: [] }, metas);
  const pb = buildProfile({ label: "Can", source: "export", watched: watchedB, watchlist: [] }, metas);
  const recs = recommend(
    [
      {
        ref: { key: "peak-1", name: "Peak One" },
        inA: true,
        inB: true,
        source: "watchlist",
        seedInfo: { fromSeeds: [{ name: "Sat A 0", owner: "both" }], cultCanon: true },
      },
      {
        ref: { key: "peak-2", name: "Peak Two" },
        inA: false,
        inB: true,
        source: "watchlist",
      },
    ],
    metas,
    pa,
    pb,
  );

  assert.ok(recs[0].score <= 98, `Expected max score <= 98, got ${recs[0].score}`);
  assert.ok(recs[0].score > recs[1].score, `Expected Peak One (${recs[0].score}) > Peak Two (${recs[1].score})`);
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

  const recs = recommend(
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
    pa,
    pb,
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

test("recommend lifts taste-aligned creative high-concept films and blocks boost when a user dislikes the genre", () => {
  const metas = new Map();
  const watchedA = [];
  const watchedB = [];
  for (let i = 0; i < 4; i++) {
    const ka = `na-${i}`;
    const kb = `nb-${i}`;
    metas.set(ka, meta(ka, `Neutral A ${i}`, { genres: ["Bilim-Kurgu", "Dram"], genreIds: [878, 18], voteCount: 3000 }));
    metas.set(kb, meta(kb, `Neutral B ${i}`, { genres: ["Bilim-Kurgu", "Dram"], genreIds: [878, 18], voteCount: 3000 }));
    watchedA.push({ key: ka, name: `Neutral A ${i}`, rating: 4.5 });
    watchedB.push({ key: kb, name: `Neutral B ${i}`, rating: 4.5 });
  }
  for (let i = 0; i < 3; i++) {
    const ca = `ca-${i}`;
    const cb = `cb-${i}`;
    metas.set(ca, meta(ca, `Com A ${i}`, { genres: ["Komedi"], genreIds: [35], voteCount: 3000 }));
    metas.set(cb, meta(cb, `Com B ${i}`, { genres: ["Komedi"], genreIds: [35], voteCount: 3000 }));
    watchedA.push({ key: ca, name: `Com A ${i}`, rating: 4.5 });
    watchedB.push({ key: cb, name: `Com B ${i}`, rating: 1.0 });
  }

  metas.set("cand-creative", meta("cand-creative", "Creative Mind Bender", {
    tmdbId: 9920,
    genres: ["Bilim-Kurgu", "Dram", "Romantik"],
    genreIds: [878, 18, 10749],
    keywords: ["memory", "surrealism", "identity"],
    avgRating: 3.85,
    voteCount: 5000,
  }));
  metas.set("cand-plain", meta("cand-plain", "Plain Sci-Fi Drama", {
    tmdbId: 9921,
    genres: ["Bilim-Kurgu", "Dram"],
    genreIds: [878, 18],
    avgRating: 3.85,
    voteCount: 5000,
  }));
  metas.set("cand-clashing-creative", meta("cand-clashing-creative", "Clashing Absurd Sci-Fi", {
    tmdbId: 9922,
    genres: ["Bilim-Kurgu", "Komedi", "Dram"],
    genreIds: [878, 35, 18],
    keywords: ["multiverse", "absurdism", "grief"],
    avgRating: 4.0,
    voteCount: 5000,
  }));

  const pa = buildProfile({ label: "Ada", source: "export", watched: watchedA, watchlist: [] }, metas);
  const pb = buildProfile({ label: "Can", source: "export", watched: watchedB, watchlist: [] }, metas);
  const recs = recommend(
    [
      { ref: { key: "cand-plain", name: "Plain Sci-Fi Drama" }, inA: false, inB: false, source: "discover" },
      { ref: { key: "cand-creative", name: "Creative Mind Bender" }, inA: false, inB: false, source: "discover" },
      { ref: { key: "cand-clashing-creative", name: "Clashing Absurd Sci-Fi" }, inA: false, inB: false, source: "discover" },
    ],
    metas,
    pa,
    pb,
  );

  assert.equal(recs[0].meta.name, "Creative Mind Bender");
  const plain = recs.find((r) => r.meta.name === "Plain Sci-Fi Drama");
  const clashing = recs.find((r) => r.meta.name === "Clashing Absurd Sci-Fi");
  assert.ok(recs[0].score > plain.score);
  assert.ok(recs[0].reasons.some((r) => r.includes("yaratıcı yüksek konsept")));
  assert.ok(clashing.warnings.some((w) => w.includes("Komedi")));
  assert.ok(!clashing.reasons.some((r) => r.includes("yaratıcı yüksek konsept")));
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

  const pa = buildProfile({ label: "Ada", source: "export", watched: watchedA, watchlist: [] }, metas);
  const pb = buildProfile({ label: "Can", source: "export", watched: watchedB, watchlist: [] }, metas);
  const recs = recommend(
    [
      { ref: { key: "cand-single-low", name: "Single Low Votes" }, inA: false, inB: false, source: "discover" },
      { ref: { key: "cand-multi", name: "Multi-Source Gem" }, inA: false, inB: false, source: "discover" },
    ],
    metas,
    pa,
    pb,
  );

  const sortedByRating = orderRecommendations(recs, "rating");
  assert.equal(sortedByRating[0].meta.name, "Multi-Source Gem");

  const multiRec = recs.find((r) => r.meta.name === "Multi-Source Gem");
  assert.ok(multiRec.reasons.some((r) => r.includes("Çoklu kaynak puanı yüksek") && r.includes("3 kaynak")));
});
