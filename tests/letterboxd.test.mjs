import assert from "node:assert/strict";
import { test } from "node:test";
import JSZip from "jszip";
import { importLetterboxdFiles, parseCsv } from "../.next/behavior-tests/exportImport.js";
import {
  BlockedError,
  NotFoundError,
  lastPage,
  parseFilmPage,
  parseGrid,
  scrapeUser,
} from "../.next/behavior-tests/letterboxd.js";
import { orderRecommendations } from "../.next/behavior-tests/recommendationOrder.js";

test("CSV preserves escaped quotes, BOM and multiline fields", () => {
  assert.deepEqual(parseCsv('\uFEFFName,Note\r\n"A, B","line 1\r\n""line 2"""\r\n'), [
    { Name: "A, B", Note: 'line 1\r\n"line 2"' },
  ]);
  assert.throws(() => parseCsv('Name\n"unfinished'), /tırnak/u);
});

test("ZIP combines ratings and likes, drops watched titles from watchlist", async () => {
  const zip = new JSZip();
  zip.file("watched.csv", "Name,Year\nExample,2000\n");
  zip.file("ratings.csv", "Name,Year,Rating\nExample,2000,4.5\n");
  zip.file("likes/films.csv", "Name,Year\nExample,2000\n");
  zip.file("watchlist.csv", "Name,Year\nExample,2000\nExample,2001\n");
  zip.file("deleted/watched.csv", "Name,Year\nDeleted,1999\n");
  const file = new File([await zip.generateAsync({ type: "uint8array" })], "export.zip");
  const data = await importLetterboxdFiles([file], "A");
  assert.deepEqual(data.watched.map(({ name, rating, liked }) => ({ name, rating, liked })), [
    { name: "Example", rating: 4.5, liked: true },
  ]);
  assert.deepEqual(data.watchlist.map(({ year }) => year), [2001]);
  await assert.rejects(importLetterboxdFiles([new File(["Name\nOther"], "other.csv")], "B"), /bulunamadı/u);
});

test("ordering keeps match order, caps niche on page 1, sorts by rating, and does not mutate input", () => {
  const film = (id, score, voteCount, runtime, avgRating) => ({
    id, score, meta: { voteCount, runtime, avgRating, directors: [], genres: [] },
  });
  const input = [
    ...Array.from({ length: 6 }, (_, i) => film(String(i), 100 - i, 500, 100 + i, 3.5)),
    film("unreliable", 65, 50, 110, 4.9),
    film("popular", 70, 5500, undefined, 4.4),
  ];
  assert.deepEqual(orderRecommendations(input, "match"), input);
  assert.equal(orderRecommendations(input, "votes")[0].id, "popular");
  assert.equal(orderRecommendations(input, "rating")[0].id, "popular");
  assert.equal(orderRecommendations(input, "rating").at(-1).id, "unreliable");
  assert.equal(orderRecommendations(input, "runtime").at(-1).id, "popular");
  assert.equal(orderRecommendations(input, "balanced")[2].id, "popular");
  assert.equal(input.at(-1).id, "popular");
});

test("parseGrid supports both Letterboxd griditem and poster-container HTML layouts and pagination", () => {
  const layoutGriditem = `
    <ul>
      <li class="griditem">
        <div data-item-slug="everything-everywhere-all-at-once" data-item-name="Everything Everywhere All at Once (2022)"></div>
        <span class="rating rated-10"></span>
        <span class="like liked-micro"></span>
      </li>
      <li class="griditem">
        <div data-item-slug="pride-and-prejudice" data-item-name="Pride &amp; Prejudice (2005)"></div>
        <span class="rating rated-0"></span>
      </li>
    </ul>
    <div class="pagination"><a href="/alice/films/page/2/">2</a><a href="/alice/films/page/3/">3</a></div>
  `;
  const parsed1 = parseGrid(layoutGriditem);
  assert.equal(parsed1.length, 2);
  assert.deepEqual(parsed1[0], {
    key: "everything everywhere all at once|2022",
    name: "Everything Everywhere All at Once",
    year: 2022,
    slug: "everything-everywhere-all-at-once",
    rating: 5,
    liked: true,
  });
  assert.equal(parsed1[1].name, "Pride & Prejudice");
  assert.equal(parsed1[1].rating, undefined, "Out-of-range rated-0 should be ignored");
  assert.equal(lastPage(layoutGriditem, "films"), 3);

  const layoutPosterContainer = `
    <ul>
      <li data-owner="alice" class="poster-container">
        <div data-target-link="/film/spirited-away/" data-film-release-year="2001">
          <img alt="Spirited Away" />
        </div>
        <span class="rating rated-9"></span>
        <span class="icon-liked"></span>
      </li>
      <li class="poster-container">
        <div class="broken-item-without-slug"></div>
      </li>
    </ul>
  `;
  const parsed2 = parseGrid(layoutPosterContainer);
  assert.equal(parsed2.length, 1);
  assert.deepEqual(parsed2[0], {
    key: "spirited away|2001",
    name: "Spirited Away",
    year: 2001,
    slug: "spirited-away",
    rating: 4.5,
    liked: true,
  });
});

test("parseFilmPage parses CDATA JSON-LD and falls back cleanly on malformed JSON-LD", () => {
  const validHtml = `
    <script type="application/ld+json">/* <![CDATA[ */
      {"name":"Hot Fuzz","dateCreated":"2007-02-14","director":[{"name":"Edgar Wright"}],"actor":[{"name":"Simon Pegg"}],"genre":["Action","Comedy"],"countryOfOrigin":[{"name":"UK"}],"aggregateRating":{"ratingValue":4.1,"ratingCount":500000},"image":"https://img/hotfuzz.jpg"}
    /* ]]> */</script>
    <p>121&nbsp;mins</p>
  `;
  const m1 = parseFilmPage(validHtml, "https://letterboxd.com/film/hot-fuzz/", {
    key: "hot fuzz|2007",
    name: "Hot Fuzz",
    year: 2007,
  });
  assert.equal(m1.slug, "hot-fuzz");
  assert.deepEqual(m1.directors, ["Edgar Wright"]);
  assert.deepEqual(m1.genres, ["Action", "Comedy"]);
  assert.equal(m1.runtime, 121);
  assert.equal(m1.ratings?.letterboxd?.raw, 4.1);

  const brokenHtml = `
    <meta property="og:title" content="Lady Snowblood (1973)" />
    <meta property="og:description" content="A &amp; B revenge tale." />
    <script type="application/ld+json">{ invalid json !!!</script>
    <a href="/films/genre/action/">Action</a><a href="/films/genre/crime/">Crime</a>
    <p>97&nbsp;mins</p>
  `;
  const m2 = parseFilmPage(brokenHtml, "https://letterboxd.com/film/lady-snowblood/", {
    key: "lady snowblood|1973",
    name: "Lady Snowblood",
  });
  assert.equal(m2.year, 1973);
  assert.deepEqual(m2.genres, ["action", "crime"]);
  assert.equal(m2.runtime, 97);
  assert.equal(m2.description, "A & B revenge tale.");
});

test("scrapeUser handles multi-page profiles, private watchlists, Cloudflare blocks, 404, malformed bodies, and invalid usernames", async () => {
  const originalFetch = globalThis.fetch;
  try {
    await assert.rejects(() => scrapeUser("bad user!!"), /Geçersiz Letterboxd kullanıcı adı/u);

    // 1. Multi-page films + watchlist deduplication + URL/at-sign normalization
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.endsWith("/alice/films/")) {
        return new Response(
          `<li class="griditem"><div data-item-slug="film-a" data-item-name="Film A (2020)"></div><span class="rated-8"></span></li><a href="/alice/films/page/2/">2</a>`,
          { status: 200 },
        );
      }
      if (s.endsWith("/alice/films/page/2/")) {
        return new Response(
          `<li class="poster-container"><div data-film-slug="film-b" data-film-name="Film B (2021)"></div></li>`,
          { status: 200 },
        );
      }
      if (s.endsWith("/alice/watchlist/")) {
        return new Response(
          `<li class="griditem"><div data-item-slug="film-a" data-item-name="Film A (2020)"></div></li>`
          + `<li class="griditem"><div data-item-slug="film-c" data-item-name="Film C (2023)"></div></li>`,
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    };
    const res1 = await scrapeUser("https://letterboxd.com/Alice/films/");
    assert.equal(res1.username, "alice");
    assert.equal(res1.watched.length, 2);
    assert.deepEqual(res1.watchlist.map((f) => f.slug), ["film-c"]);

    // 2. Private watchlist (404) degrades gracefully
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/bob/films/")) {
        return new Response(`<li class="griditem"><div data-item-slug="film-x" data-item-name="Film X (2022)"></div></li>`, { status: 200 });
      }
      return new Response("Private", { status: 404 });
    };
    const res2 = await scrapeUser("@Bob");
    assert.equal(res2.watched.length, 1);
    assert.deepEqual(res2.watchlist, []);

    // 3. Cloudflare challenge (200 with _cf_chl_opt or 403/429) throws BlockedError
    globalThis.fetch = async () => new Response("<html><title>Just a moment...</title><script>_cf_chl_opt={}</script></html>", { status: 200 });
    await assert.rejects(() => scrapeUser("charlie"), BlockedError);

    globalThis.fetch = async () => new Response("Too Many Requests", { status: 429 });
    await assert.rejects(() => scrapeUser("charlie"), BlockedError);

    // 4. Unknown user (404) throws NotFoundError
    globalThis.fetch = async () => new Response("Not Found", { status: 404 });
    await assert.rejects(() => scrapeUser("nobody"), NotFoundError);

    // 5. Malformed non-HTML / 500 error
    globalThis.fetch = async () => new Response("Internal Server Error", { status: 500 });
    await assert.rejects(() => scrapeUser("erruser"), /Letterboxd 500/u);

    globalThis.fetch = async () => new Response("not-html-garbage-response", { status: 200 });
    const resMalformed = await scrapeUser("garbagedata");
    assert.deepEqual(resMalformed.watched, []);
    assert.deepEqual(resMalformed.watchlist, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
