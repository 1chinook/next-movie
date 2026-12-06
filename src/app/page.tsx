"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PersonInput, emptyPerson, type PersonInputState } from "@/components/PersonInput";
import { CompatibilitySection, ProfileCard, Recommendations, type AiResult } from "@/components/Results";
import { SharedHistory } from "@/components/SharedHistory";
import {
  buildCandidates,
  buildDiscoveryPayload,
  buildProfile,
  compare,
  DEPTH_LIMITS,
  pickProfileFilms,
  profileSummary,
  recommend,
  type Candidate,
  type Compatibility,
  type Depth,
  type Profile,
  type Recommendation,
} from "@/lib/analysis";
import {
  recommendV2,
  type CoupleStrategy,
  type EngineVersion,
  type FeedbackEntry,
  type FeedbackTagId,
} from "@/lib/engine/index";
import { importLetterboxdFiles } from "@/lib/exportImport";
import {
  collectEngineFeedback,
  includeSharedHistory,
  isSharedLoveFilm,
  matchesWatchedFilm,
  withHistoryMetadata,
  type WatchedTogether,
} from "@/lib/history";
import type { SeedHitInfo } from "@/lib/tmdb";
import type { FilmLookup, FilmMeta, UserData } from "@/lib/types";

interface Result {
  profiles: [Profile, Profile];
  compat: Compatibility;
  recs: Recommendation[];
  warning?: string;
}

interface AnalysisData {
  users: [UserData, UserData];
  depth: Depth;
  metas: Map<string, FilmMeta>;
  discoveries: Candidate[];
  warning?: string;
  cached?: {
    history: WatchedTogether[];
    dismissed: FeedbackEntry[];
    engineVersion: EngineVersion;
    strategy: CoupleStrategy;
    result: Result;
  };
}

function analyzeProfiles(users: [UserData, UserData], metas: Map<string, FilmMeta>, history: WatchedTogether[]) {
  const metadata = withHistoryMetadata(metas, history);
  const [a, b] = users.map((user) => includeSharedHistory(user, history, metadata));
  const pa = buildProfile(a, metadata);
  const pb = buildProfile(b, metadata);
  return { a, b, pa, pb, compat: compare(a, b, pa, pb, metadata), metadata };
}

function evaluate(
  data: AnalysisData,
  history: WatchedTogether[],
  dismissed: FeedbackEntry[],
  engineVersion: EngineVersion,
  strategy: CoupleStrategy,
): Result {
  const { a, b, pa, pb, compat, metadata } = analyzeProfiles(data.users, data.metas, history);
  const watchedTmdbIds = new Set<number>();
  for (const f of a.watched) {
    const id = metadata.get(f.key)?.tmdbId;
    if (id !== undefined) watchedTmdbIds.add(id);
  }
  for (const f of b.watched) {
    const id = metadata.get(f.key)?.tmdbId;
    if (id !== undefined) watchedTmdbIds.add(id);
  }
  for (const h of history) {
    if (h.tmdbId !== undefined) watchedTmdbIds.add(h.tmdbId);
  }
  const dismissedKeys = new Set(dismissed.map((d) => d.key));
  const historyKeys = new Set(history.map((h) => h.key));
  const historyTmdbIds = new Set(history.map((h) => h.tmdbId).filter((x): x is number => x !== undefined));
  const candidates = [...buildCandidates(a, b, data.depth), ...data.discoveries].filter(({ ref }) => {
    if (dismissedKeys.has(ref.key) || historyKeys.has(ref.key)) return false;
    const tmdbId = metadata.get(ref.key)?.tmdbId;
    return tmdbId === undefined || !historyTmdbIds.has(tmdbId);
  });
  const recs = engineVersion === "v2"
    ? recommendV2(a, b, candidates, metadata, {
        excludeTmdbIds: watchedTmdbIds,
        strategy,
        feedback: collectEngineFeedback(history, dismissed),
      }).recs
    : recommend(candidates, metadata, pa, pb, watchedTmdbIds);
  return { profiles: [pa, pb], compat, recs, warning: data.warning };
}

async function fetchDiscoveries(
  users: [UserData, UserData],
  metas: Map<string, FilmMeta>,
  depth: Depth,
  currentHistory: WatchedTogether[],
  signal?: AbortSignal,
): Promise<{ discoveries: Candidate[]; films: FilmMeta[]; enabled: boolean }> {
  const profiles = analyzeProfiles(users, metas, currentHistory);
  const candidates = buildCandidates(profiles.a, profiles.b, depth);
  const discPayload = buildDiscoveryPayload(
    profiles.a,
    profiles.b,
    profiles.pa,
    profiles.pb,
    profiles.compat,
    profiles.metadata,
  );
  for (const { ref } of candidates) {
    discPayload.excludeKeys.push(ref.key);
    const tmdbId = profiles.metadata.get(ref.key)?.tmdbId;
    if (tmdbId) discPayload.excludeTmdbIds.push(tmdbId);
  }
  const lovedKeys = [...new Set([
    ...profiles.pa.favorites.slice(0, 8).map((f) => f.meta.key),
    ...profiles.pb.favorites.slice(0, 8).map((f) => f.meta.key),
  ])];
  const dislikedKeys = [...new Set(
    [...profiles.a.watched, ...profiles.b.watched]
      .filter((f) => f.rating !== undefined && f.rating <= 2.5)
      .sort((x, y) => (x.rating ?? 2.5) - (y.rating ?? 2.5))
      .slice(0, 14)
      .map((f) => f.key),
  )];
  const dRes = await fetch("/api/discover", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...discPayload, lovedKeys, dislikedKeys }),
  });
  if (!dRes.ok) throw new Error("Keşif isteği başarısız.");
  const dData = (await dRes.json()) as { films?: FilmMeta[]; seedMap?: Record<string, SeedHitInfo>; enabled?: boolean };
  const films = dData.films ?? [];
  const discoveries: Candidate[] = films.map((m) => ({
    ref: { key: m.key, name: m.name, year: m.year, slug: m.slug },
    inA: false,
    inB: false,
    source: "discover",
    seedInfo: dData.seedMap?.[m.key],
  }));
  return { discoveries, films, enabled: dData.enabled !== false };
}

function createProfileId(): string {
  // getRandomValues is available even on a local-network HTTP address.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function profilePairKey(a?: UserData | null, b?: UserData | null) {
  return a?.profileId && b?.profileId
    ? "next-movie:watched-together:" + JSON.stringify([a.profileId, b.profileId].sort())
    : null;
}

function feedbackKeyFor(historyKey: string | null) {
  return historyKey ? historyKey.replace("next-movie:watched-together:", "next-movie:feedback:") : null;
}

function readFeedback(key: string): FeedbackEntry[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(value)) {
      return value.filter((item): item is FeedbackEntry =>
        Boolean(item && typeof item.key === "string" && typeof item.name === "string" && typeof item.kind === "string"),
      );
    }
  } catch {
    return [];
  }
  return [];
}

function restorePerson(person: PersonInputState, saved: UserData | null) {
  if (!saved || !Array.isArray(saved.watched) || !Array.isArray(saved.watchlist)) return person;
  const username = saved.profileId?.startsWith("letterboxd:") ? saved.profileId.slice("letterboxd:".length) : "";
  return { ...person, label: saved.label || person.label, mode: username ? "username" as const : "export" as const, username, savedData: saved };
}

async function loadUser(p: PersonInputState): Promise<UserData> {
  const label = p.label.trim() || "?";
  if (p.mode === "export") {
    if (p.files.length) {
      const data = await importLetterboxdFiles(p.files, label);
      const saved = p.savedData;
      const sameFilms = (left: UserData["watched"], right: UserData["watched"]) => {
        const keys = new Set(left.map((f) => f.key));
        return keys.size === right.length && right.every((f) => keys.has(f.key));
      };
      const sameExport = saved?.source === "export" && sameFilms(saved.watched, data.watched)
        && sameFilms(saved.watchlist, data.watchlist);
      return { ...data, profileId: (sameExport ? saved.profileId : undefined) ?? createProfileId() };
    }
    if (p.savedData) return { ...p.savedData, label };
    throw new Error(`${label}: export dosyası seçilmedi.`);
  }
  if (!p.username.trim()) throw new Error(`${label}: kullanıcı adı girilmedi.`);
  const res = await fetch(`/api/user?username=${encodeURIComponent(p.username)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(`${label}: ${data.error}`);
  return { label, source: "username", profileId: "letterboxd:" + data.username, watched: data.watched, watchlist: data.watchlist };
}

const BATCH = 20;
const STORAGE_KEY = "next-movie:saved-people-v1";

function readHistory(key: string): WatchedTogether[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(value)) return value.filter((film) => film && typeof film.key === "string"
      && typeof film.name === "string" && typeof film.markedAt === "string");
  } catch {
    return [];
  }
  return [];
}

export default function Home() {
  const [people, setPeople] = useState<[PersonInputState, PersonInputState]>([emptyPerson("Ben"), emptyPerson("Sen")]);
  const [depth, setDepth] = useState<Depth>("normal");
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState("");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [analysisData, setAnalysisData] = useState<AnalysisData | null>(null);
  const [historyKey, setHistoryKey] = useState<string | null>(null);
  const [history, setHistory] = useState<WatchedTogether[]>([]);
  const [dismissed, setDismissed] = useState<FeedbackEntry[]>([]);
  const [engineVersion, setEngineVersion] = useState<EngineVersion>("v2");
  const [strategy, setStrategy] = useState<CoupleStrategy>("least_misery");
  const [historyError, setHistoryError] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [ai, setAi] = useState<AiResult | null>(null);
  const [aiState, setAiState] = useState<"idle" | "loading" | "error">("idle");
  const [discoverRefreshing, setDiscoverRefreshing] = useState(false);
  const aiRequest = useRef<AbortController | null>(null);
  const discoverRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    fetch("/api/explain")
      .then((r) => r.json())
      .then((d) => setAiEnabled(Boolean(d.enabled)))
      .catch(() => {});

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const saved = raw ? JSON.parse(raw) as [UserData | null, UserData | null] : null;
      if (Array.isArray(saved)) {
        queueMicrotask(() => {
          setPeople((prev) => [restorePerson(prev[0], saved[0]), restorePerson(prev[1], saved[1])]);
          const key = profilePairKey(saved[0], saved[1]);
          setHistoryKey(key);
          setHistory(key ? readHistory(key) : []);
          const fbKey = feedbackKeyFor(key);
          setDismissed(fbKey ? readFeedback(fbKey) : []);
        });
      }
    } catch {
      /* bozuk localStorage verisini yoksay */
    }
    return () => {
      aiRequest.current?.abort();
      discoverRequest.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!historyKey) return;
    const fbKey = feedbackKeyFor(historyKey);
    const sync = (event: StorageEvent) => {
      if (event.key !== null && event.key !== historyKey && event.key !== fbKey) return;
      setHistory(readHistory(historyKey));
      if (fbKey) setDismissed(readFeedback(fbKey));
      aiRequest.current?.abort();
      setAi(null);
      setAiState("idle");
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [historyKey]);

  function resetAi() {
    aiRequest.current?.abort();
    setAi(null);
    setAiState("idle");
  }

  function updateHistory(
    key: string,
    change: (existing: WatchedTogether[]) => WatchedTogether[],
  ): { previous: WatchedTogether[]; next: WatchedTogether[] } | null {
    try {
      const previous = readHistory(key);
      const next = change(previous);
      localStorage.setItem(key, JSON.stringify(next));
      setHistory(next);
      setHistoryError(false);
      resetAi();
      return { previous, next };
    } catch {
      setHistoryError(true);
      return null;
    }
  }

  function updateDismissed(
    hKey: string,
    change: (existing: FeedbackEntry[]) => FeedbackEntry[],
  ) {
    const fbKey = feedbackKeyFor(hKey);
    if (!fbKey) return;
    try {
      const next = change(readFeedback(fbKey));
      localStorage.setItem(fbKey, JSON.stringify(next));
      setDismissed(next);
      resetAi();
    } catch {
      /* localStorage hatasinda sessizce gec */
    }
  }

  async function refreshDiscoveries(currentData: AnalysisData, nextHistory: WatchedTogether[]) {
    discoverRequest.current?.abort();
    const controller = new AbortController();
    discoverRequest.current = controller;
    setDiscoverRefreshing(true);
    try {
      const { discoveries, films, enabled } = await fetchDiscoveries(
        currentData.users,
        currentData.metas,
        currentData.depth,
        nextHistory,
        controller.signal,
      );
      if (controller.signal.aborted || !enabled) return;
      setAnalysisData((prev) => {
        if (!prev) return prev;
        const nextMetas = new Map(prev.metas);
        for (const m of films) {
          if (!nextMetas.has(m.key)) nextMetas.set(m.key, m);
        }
        return { ...prev, metas: nextMetas, discoveries, cached: undefined };
      });
    } catch {
      /* Arka plan keşif yenileme iptali veya ağ hatasını sessizce geç */
    } finally {
      if (discoverRequest.current === controller) setDiscoverRefreshing(false);
    }
  }

  async function askAi(r: Result) {
    aiRequest.current?.abort();
    const request = new AbortController();
    aiRequest.current = request;
    setAiState("loading");
    try {
      const top = r.recs.slice(0, 6);
      const res = await fetch("/api/explain", {
        method: "POST",
        signal: request.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          names: [r.profiles[0].label, r.profiles[1].label],
          profiles: [profileSummary(r.profiles[0]), profileSummary(r.profiles[1])],
          compatibility: `Uyum skoru ${r.compat.hasEvidence ? "%" + r.compat.score : "hesaplanamadı"}, ortak izlenen ${r.compat.commonWatched} film, puan korelasyonu ${r.compat.correlation?.toFixed(2) ?? "bilinmiyor"}. Ortak sevilenler: ${r.compat.sharedLoves
            .slice(0, 6)
            .map((s) => s.name)
            .join(", ")}.`,
          films: top.map((x) => ({
            key: x.meta.key,
            name: x.meta.name,
            year: x.meta.year,
            directors: x.meta.directors,
            genres: x.meta.genres,
            reasons: x.reasons,
            warnings: x.warnings,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      if (request.signal.aborted) return;
      setAi(data);
      setAiState("idle");
    } catch (e) {
      if (request.signal.aborted) return;
      console.error(e);
      setAiState("error");
    }
  }

  async function run() {
    discoverRequest.current?.abort();
    setDiscoverRefreshing(false);
    setBusy(true);
    setError(null);
    setAnalysisData(null);
    resetAi();
    setProgress(0);
    try {
      setStep("Letterboxd verileri okunuyor…");
      const [a, b] = await Promise.all(people.map(loadUser));
      setProgress(0.12);
      a.profileId ??= createProfileId();
      b.profileId ??= createProfileId();
      if (a.profileId === b.profileId) throw new Error("Karşılaştırma için iki farklı profil seç.");
      const key = profilePairKey(a, b)!;
      setHistoryKey(key);
      const currentHistory = readHistory(key);
      setHistory(currentHistory);
      const fbKey = feedbackKeyFor(key);
      const currentDismissed = fbKey ? readFeedback(fbKey) : [];
      setDismissed(currentDismissed);
      setHistoryError(false);
      if (a.label === b.label) b.label = `${b.label} (2)`;

      // Bir sonraki açılışta tekrar ZIP seçmemek için tarayıcıda sakla
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify([a, b]));
      } catch {
        /* localStorage kotası dolduysa sessizce geç */
      }
      setPeople((prev) => [
        { ...prev[0], files: [], savedData: a },
        { ...prev[1], files: [], savedData: b },
      ]);

      // Detayı çekilecek filmler
      const [analyzedA, analyzedB] = [a, b].map((user) => includeSharedHistory(user, currentHistory, new Map()));
      const candidates = buildCandidates(analyzedA, analyzedB, depth);
      const lookups = new Map<string, FilmLookup>();
      for (const f of [...pickProfileFilms(a, depth), ...pickProfileFilms(b, depth), ...candidates.map((c) => c.ref)]) {
        if (!lookups.has(f.key) && f.name) lookups.set(f.key, { key: f.key, name: f.name, year: f.year, slug: f.slug, uri: f.uri });
      }
      for (const film of currentHistory) {
        if (!lookups.has(film.key)) lookups.set(film.key, { key: film.key, name: film.name, year: film.year });
      }
      const metas = withHistoryMetadata(new Map(), currentHistory);
      const todo = [...lookups.values()].filter((lookup) => !metas.has(lookup.key));
      let warning: string | undefined;
      for (let i = 0; i < todo.length; i += BATCH) {
        setStep(`Film detayları çekiliyor… (${Math.min(i + BATCH, todo.length)}/${todo.length})`);
        try {
          const res = await fetch("/api/films", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ films: todo.slice(i, i + BATCH) }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error);
          for (const m of data.films as FilmMeta[]) metas.set(m.key, m);
        } catch {
          warning = "Film detaylarının bir kısmı alınamadı. İzleme listelerinizdeki filmler yine de önerilerde gösteriliyor.";
          break;
        }
        setProgress(0.12 + 0.68 * Math.min(i + BATCH, todo.length) / todo.length);
      }
      if (!warning && metas.size < lookups.size) {
        warning = "Bazı film detayları eksik. Filtreler mevcut film bilgilerine göre çalışır.";
      }

      setStep("Zevk profilleri çıkarılıyor…");
      setProgress(0.82);
      const discoveries: Candidate[] = [];
      setStep("Yeni filmler keşfediliyor…");
      setProgress(0.9);
      try {
        const dRes = await fetchDiscoveries([a, b], metas, depth, readHistory(key));
        if (!dRes.enabled) {
          warning = [warning, "Yeni film keşfi için TMDB bağlantısı gerekli. İzleme listelerinizden öneriler gösteriliyor."].filter(Boolean).join(" ");
        }
        for (const m of dRes.films) {
          if (!metas.has(m.key)) metas.set(m.key, m);
        }
        discoveries.push(...dRes.discoveries);
      } catch {
        warning = [warning, "Yeni keşifler alınamadı. İzleme listelerinizle analiz tamamlandı."].filter(Boolean).join(" ");
      }

      const latestHistory = readHistory(key);
      const data: AnalysisData = { users: [a, b], depth, metas, discoveries, warning };
      if (aiEnabled) {
        const initialResult = evaluate(data, latestHistory, currentDismissed, engineVersion, strategy);
        data.cached = { history: latestHistory, dismissed: currentDismissed, engineVersion, strategy, result: initialResult };
        if (initialResult.recs.length) askAi(initialResult);
      }
      setHistory(latestHistory);
      setAnalysisData(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setStep("");
    }
  }

  const result = useMemo(() => {
    if (!analysisData) return null;
    const c = analysisData.cached;
    if (c && c.history === history && c.dismissed === dismissed && c.engineVersion === engineVersion && c.strategy === strategy) {
      return c.result;
    }
    return evaluate(analysisData, history, dismissed, engineVersion, strategy);
  }, [analysisData, history, dismissed, engineVersion, strategy]);

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-5 sm:gap-7 sm:px-6 sm:py-9">
      <header className="movie-hero">
        <div className="relative z-10">
          <div aria-hidden="true" className="mb-5 flex gap-1.5">
            <span className="size-2.5 rounded-full bg-lborange" />
            <span className="size-2.5 rounded-full bg-lbgreen" />
            <span className="size-2.5 rounded-full bg-lbblue" />
          </div>
          <h1 className="text-5xl leading-[0.95] font-black tracking-tight text-white sm:text-7xl">Next Movie</h1>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-slate-200 sm:text-base">
            İki Letterboxd profilini karşılaştır ve birlikte izleyeceğiniz filmi bul.
          </p>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="hero-film" />
        </div>
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        {([0, 1] as const).map((idx) => (
          <PersonInput
            key={idx}
            value={people[idx]}
            onChange={(v) => {
              const next: [PersonInputState, PersonInputState] = idx === 0 ? [v, people[1]] : [people[0], v];
              setPeople(next);
              const previous = people[idx];
              if (v.mode !== previous.mode || v.username !== previous.username || v.files !== previous.files || v.savedData !== previous.savedData) {
                discoverRequest.current?.abort();
                setDiscoverRefreshing(false);
                setAnalysisData(null);
                setHistoryKey(null);
                setHistory([]);
                setDismissed([]);
                setHistoryError(false);
                resetAi();
              }
              if (!v.savedData) {
                try {
                  localStorage.setItem(STORAGE_KEY, JSON.stringify([next[0].savedData ?? null, next[1].savedData ?? null]));
                } catch {}
              }
            }}
            accent={idx === 0 ? "orange" : "blue"}
            disabled={busy}
          />
        ))}
      </div>

      <section className="card flex flex-col gap-4" aria-label="Film analizi">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p id="analysis-depth" className="mb-2 text-sm font-medium text-muted">Analiz derinliği</p>
            <div role="group" aria-labelledby="analysis-depth" className="inline-flex gap-1 rounded-xl border border-line bg-background p-1">
              {([
                ["fast", "Hızlı"],
                ["normal", "Normal"],
                ["deep", "Derin"],
              ] as const).map(([d, label]) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={depth === d}
                  disabled={busy}
                  title={`${DEPTH_LIMITS[d].profile} profil filmi · ${DEPTH_LIMITS[d].candidates} izleme listesi adayı`}
                  onClick={() => setDepth(d)}
                  className={`rounded-lg px-3 py-2 text-sm font-medium ${depth === d ? "bg-panel-2 text-white shadow-sm" : "text-muted hover:text-white"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-muted">
              {DEPTH_LIMITS[depth].profile} izlenen film + en fazla {DEPTH_LIMITS[depth].candidates} watchlist adayı incelenir
            </p>
          </div>
          <button
            type="button"
            onClick={run}
            disabled={busy}
            className="rounded-xl bg-lbgreen px-6 py-3.5 text-base font-bold text-black shadow-lg shadow-lbgreen/15 hover:brightness-110 disabled:opacity-60"
          >
            {busy ? "Analiz ediliyor…" : "Analiz et ve film öner"}
          </button>
        </div>
        {busy && (
          <div className="grid gap-2 rounded-xl border border-line bg-background p-3">
            <div className="analysis-film" aria-hidden="true" />
            <div role="progressbar" aria-label="Analiz ilerlemesi" aria-valuenow={Math.round(progress * 100)} className="h-1.5 overflow-hidden rounded-full bg-panel-2">
              <div className="analysis-fill h-1.5 rounded-full bg-lbgreen" style={{ width: `${progress * 100}%` }} />
            </div>
            <p role="status" className="text-sm text-muted">{step}</p>
          </div>
        )}
        {error && <p role="alert" className="rounded-lg border border-lborange/50 bg-lborange/10 px-4 py-2 text-sm text-lborange">{error}</p>}
      </section>

      {historyKey && (
        <SharedHistory
          history={history}
          people={people.map((p) => ({ id: p.savedData?.profileId, label: p.label }))}
          error={historyError}
          onAdd={(film) => {
            updateHistory(historyKey, (existing) =>
              existing.some((item) => matchesWatchedFilm(item, { key: film.key, tmdbId: film.tmdbId }))
                ? existing
                : [
                    {
                      key: film.key,
                      tmdbId: film.tmdbId,
                      name: film.name,
                      year: film.year,
                      markedAt: new Date().toISOString(),
                      meta: film.meta,
                    },
                    ...existing,
                  ],
            );
            if (film.meta) {
              const meta = film.meta;
              setAnalysisData((prev) => {
                if (!prev) return prev;
                const nextMetas = new Map(prev.metas);
                nextMetas.set(meta.key, meta);
                return { ...prev, metas: nextMetas, cached: undefined };
              });
            }
          }}
          onRate={(key, profileId, rating) => {
            const res = updateHistory(historyKey, (existing) => existing.map((film) => {
              if (film.key !== key) return film;
              const ratings = { ...film.ratings };
              if (rating === undefined) delete ratings[profileId];
              else ratings[profileId] = rating;
              return { ...film, ratings };
            }));
            if (analysisData && res) {
              const prevFilm = res.previous.find((f) => f.key === key);
              const nextFilm = res.next.find((f) => f.key === key);
              if ((prevFilm && isSharedLoveFilm(prevFilm)) || (nextFilm && isSharedLoveFilm(nextFilm))) {
                void refreshDiscoveries(analysisData, res.next);
              }
            }
          }}
          onToggleTag={(key, tag: FeedbackTagId) => {
            updateHistory(historyKey, (existing) => existing.map((film) => {
              if (film.key !== key) return film;
              const prev = film.feedbackTags ?? [];
              const nextTags = prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag];
              return { ...film, feedbackTags: nextTags.length ? nextTags : undefined };
            }));
          }}
          onRemove={(key) => {
            const res = updateHistory(historyKey, (existing) => existing.filter((film) => film.key !== key));
            if (analysisData && res) {
              const removed = res.previous.find((f) => f.key === key);
              if (removed && isSharedLoveFilm(removed)) {
                void refreshDiscoveries(analysisData, res.next);
              }
            }
          }}
        />
      )}

      {result && historyKey && (
        <div className="movie-results flex flex-col gap-5 sm:gap-7">
          {result.warning && <p className="rounded-lg border border-lborange/50 bg-lborange/10 px-4 py-2 text-sm text-lborange">{result.warning}</p>}
          {discoverRefreshing && (
            <p role="status" className="rounded-lg border border-lbgreen/40 bg-lbgreen/10 px-4 py-2 text-sm text-lbgreen">
              Ortak puanlarınıza göre yeni keşifler güncelleniyor…
            </p>
          )}
          <Recommendations
            recs={result.recs}
            onWatched={(meta) => updateHistory(historyKey, (existing) => existing.some((film) => matchesWatchedFilm(film, meta)) ? existing : [{
              key: meta.key, tmdbId: meta.tmdbId, name: meta.name, year: meta.year, markedAt: new Date().toISOString(), meta: analysisData?.metas.get(meta.key),
            }, ...existing])}
            onDismiss={(meta, tags) => updateDismissed(historyKey, (existing) => [
              {
                key: meta.key,
                tmdbId: meta.tmdbId,
                name: meta.name,
                year: meta.year,
                kind: "dismissed",
                tags: tags.length ? tags : undefined,
                createdAt: new Date().toISOString(),
              },
              ...existing.filter((item) => item.key !== meta.key),
            ])}
            dismissed={dismissed}
            onUndoDismiss={(key) => updateDismissed(historyKey, (existing) => existing.filter((item) => item.key !== key))}
            onClearDismissed={() => updateDismissed(historyKey, () => [])}
            engineVersion={engineVersion}
            onEngineVersionChange={(v) => { setEngineVersion(v); resetAi(); }}
            strategy={strategy}
            onStrategyChange={(s) => { setStrategy(s); resetAi(); }}
            a={result.profiles[0].label}
            b={result.profiles[1].label}
            ai={ai}
            aiState={aiState}
            aiEnabled={aiEnabled && result.recs.length > 0}
            onAskAi={(recs) => askAi({ ...result, recs })}
          />
          <CompatibilitySection c={result.compat} a={result.profiles[0]} b={result.profiles[1]} />
          <div className="grid gap-4 md:grid-cols-2">
            <ProfileCard p={result.profiles[0]} accent="orange" />
            <ProfileCard p={result.profiles[1]} accent="blue" />
          </div>
        </div>
      )}

      <footer className="mt-auto pt-8 text-center text-xs text-muted">
        Veriler Letterboxd&apos;dan gelir; bu uygulama Letterboxd ile bağlantılı değildir.
      </footer>
    </main>
  );
}
