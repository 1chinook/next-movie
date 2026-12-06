"use client";

import { memo, useMemo, useState } from "react";
import { FEEDBACK_TAGS, type CoupleStrategy, type EngineVersion, type FeedbackEntry, type FeedbackTagId } from "@/lib/engine/index";
import { AUDIENCES, MOODS, audienceOf, moodsFor, type Audience, type Mood } from "@/lib/moviePreferences";
import { formatRatingSources } from "@/lib/ratings";
import { orderRecommendations, RECOMMENDATION_PAGE_SIZE, SORTS, type RecommendationSort } from "@/lib/recommendationOrder";
import type { Compatibility, FeatureKind, Profile, Recommendation } from "@/lib/analysis";
import { KIND_LABEL } from "@/lib/analysis";

const LANGUAGE_NAMES = new Intl.DisplayNames(["tr"], { type: "language", fallback: "code" });
const AUDIENCE_BY_ID = new Map(AUDIENCES.map((item) => [item.id, item]));
const MOOD_BY_ID = new Map(MOODS.map((item) => [item.id, item]));
const AUDIENCE_HINT = AUDIENCES.map((item) => ("max" in item
  ? `${item.label}: ${item.min.toLocaleString("tr-TR")}–${item.max.toLocaleString("tr-TR")} oy`
  : `${item.label}: ${item.min.toLocaleString("tr-TR")} ve üzeri oy`)).join(" · ");

function withSelected(base: string[], selected: string) {
  if (!selected || base.includes(selected)) return base;
  return [...base, selected].sort((x, y) => x.localeCompare(y, "tr"));
}

export interface AiResult {
  pick?: string;
  summary?: string;
  items?: { key: string; text: string }[];
}

const star = (r?: number) => (r === undefined ? "–" : `${r.toFixed(1)}★`);

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl bg-panel-2 p-3">
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className="text-2xl font-bold">{value}</div>
      {hint && <div className="text-xs text-muted">{hint}</div>}
    </div>
  );
}

function ScoreRing({ score }: { score: number }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const color = score >= 75 ? "#00e054" : score >= 55 ? "#40bcf4" : "#ff8000";
  return (
    <svg width="140" height="140" viewBox="0 0 140 140" className="shrink-0">
      <circle cx="70" cy="70" r={r} stroke="#2c3440" strokeWidth="12" fill="none" />
      <circle
        cx="70"
        cy="70"
        r={r}
        stroke={color}
        strokeWidth="12"
        fill="none"
        strokeLinecap="round"
        strokeDasharray={`${(c * score) / 100} ${c}`}
        transform="rotate(-90 70 70)"
      />
      <text x="70" y="78" textAnchor="middle" fontSize="32" fontWeight="700" fill="#fff">
        %{score}
      </text>
    </svg>
  );
}

function compatText(c: Compatibility) {
  if (c.score >= 80) return "Sinema ruh ikizleri. Seçim yapmak kolay olacak.";
  if (c.score >= 65) return "Zevkleriniz büyük ölçüde örtüşüyor, ufak sürtüşmeler var.";
  if (c.score >= 50) return "Ortak bir zemin var ama dikkatli seçmek lazım.";
  return "Zıt kutuplar! Orta yolu bulan filmler kritik.";
}

export const CompatibilitySection = memo(function CompatibilitySection({ c, a, b }: { c: Compatibility; a: Profile; b: Profile }) {
  const maxShare = Math.max(1, ...c.genreCompare.flatMap((g) => [g.a, g.b]));
  return (
    <section className="card flex flex-col gap-6">
      <div className="flex flex-col items-center gap-6 sm:flex-row">
        {c.hasEvidence && <ScoreRing score={c.score} />}
        <div className="flex-1">
          <h2 className="text-2xl font-bold">
            <span className="text-lborange">{a.label}</span> & <span className="text-lbblue">{b.label}</span> uyumu
          </h2>
          <p className="mt-1 text-muted">{c.hasEvidence ? compatText(c) : "Uyum puanı için yeterli veri yok."}</p>
          <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3">
            <Stat label="Ortak izlenen" value={String(c.commonWatched)} hint={`Jaccard %${(c.jaccard * 100).toFixed(1)}`} />
            <Stat label="İkisi de puanlamış" value={String(c.bothRated)} />
            <Stat
              label="Puan korelasyonu"
              value={c.correlation === undefined ? "–" : c.correlation.toFixed(2)}
              hint={c.meanAbsDiff !== undefined ? `ort. fark ${c.meanAbsDiff.toFixed(2)}★` : "en az 3 ortak puan gerekir"}
            />
            <Stat label="Tür benzerliği" value={c.genreSimilarity === undefined ? "-" : `%${Math.round(((c.genreSimilarity + 1) / 2) * 100)}`} />
            <Stat label="Göreli puan uyumu" value={c.ratingAgreement === undefined ? "-" : `%${Math.round(c.ratingAgreement * 100)}`} hint="Kişisel puan ortalamalarına göre" />
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <h3 className="mb-3 font-semibold">Tür dağılımı</h3>
          <div className="flex flex-col gap-2">
            {c.genreCompare.map((g) => (
              <div key={g.genre} className="grid grid-cols-[110px_1fr] items-center gap-2 text-sm">
                <span className="truncate text-muted">{g.genre}</span>
                <div className="flex flex-col gap-0.5">
                  <div className="h-2 rounded-full bg-lborange" style={{ width: `${(g.a / maxShare) * 100}%` }} title={`${a.label}: %${g.a.toFixed(0)}`} />
                  <div className="h-2 rounded-full bg-lbblue" style={{ width: `${(g.b / maxShare) * 100}%` }} title={`${b.label}: %${g.b.toFixed(0)}`} />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <div>
            <h3 className="mb-2 font-semibold">💚 Ortak sevdikleriniz</h3>
            <div className="flex flex-wrap gap-2">
              {c.sharedLoves.length ? (
                c.sharedLoves.map((s) => (
                  <span key={s.kind + s.name} className="chip">
                    <span className="text-muted">{KIND_LABEL[s.kind]}:</span> {s.name}
                  </span>
                ))
              ) : (
                <span className="text-sm text-muted">Belirgin bir ortak favori bulunamadı.</span>
              )}
            </div>
          </div>
          {c.clashes.length > 0 && (
            <div>
              <h3 className="mb-2 font-semibold">⚔️ Çatışma noktaları</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {c.clashes.map((x) => (
                  <li key={x.kind + x.name + x.lover}>
                    <b>{x.name}</b> <span className="text-muted">({KIND_LABEL[x.kind].toLowerCase()})</span>: {x.lover} seviyor, {x.hater} sevmiyor
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <FilmPairs title="🤝 İkinizin de bayıldıkları" rows={c.agreements} a={a.label} b={b.label} />
            <FilmPairs title="💥 En çok ayrıştığınız" rows={c.disagreements} a={a.label} b={b.label} />
          </div>
        </div>
      </div>
    </section>
  );
});

function FilmPairs({ title, rows, a, b }: { title: string; rows: Compatibility["agreements"]; a: string; b: string }) {
  return (
    <div>
      <h3 className="mb-2 font-semibold">{title}</h3>
      {rows.length ? (
        <ul className="flex flex-col gap-1 text-sm">
          {rows.map((r) => (
            <li key={r.name + r.year} className="flex justify-between gap-2">
              <span className="truncate">
                {r.name} <span className="text-muted">{r.year}</span>
              </span>
              <span className="shrink-0 font-mono text-xs">
                <span className="text-lborange" title={a}>
                  {r.a}
                </span>{" "}
                /{" "}
                <span className="text-lbblue" title={b}>
                  {r.b}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">Yeterli ortak puan yok.</p>
      )}
    </div>
  );
}

const KINDS: FeatureKind[] = ["genre", "director", "actor", "decade", "country", "language", "runtime"];
const PLURAL: Record<FeatureKind, string> = {
  genre: "türler",
  director: "yönetmenler",
  actor: "oyuncular",
  decade: "dönemler",
  country: "ülkeler",
  language: "diller",
  runtime: "süreler",
};

export const ProfileCard = memo(function ProfileCard({ p, accent }: { p: Profile; accent: "orange" | "blue" }) {
  const text = accent === "orange" ? "text-lborange" : "text-lbblue";
  const bar = accent === "orange" ? "bg-lborange" : "bg-lbblue";
  const maxH = Math.max(1, ...p.ratingHist);
  return (
    <section className="card flex flex-col gap-4">
      <h2 className={`text-xl font-bold ${text}`}>{p.label}</h2>
      <div className="grid grid-cols-3 gap-2">
        <Stat label="İzlenen" value={String(p.watchedCount)} />
        <Stat label="Ort. puan" value={star(p.avgRating)} hint={`${p.ratedCount} puan`} />
        <Stat label="Watchlist" value={String(p.watchlistCount)} />
      </div>
      {p.ratedCount > 0 && (
        <div>
          <div className="flex h-16 items-end gap-1">
            {p.ratingHist.map((n, i) => (
              <div key={i} className={`flex-1 rounded-t ${bar} opacity-80`} style={{ height: `${(n / maxH) * 100}%` }} title={`${(i + 1) / 2}★: ${n}`} />
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[10px] text-muted">
            <span>½★</span>
            <span>5★</span>
          </div>
        </div>
      )}
      <div className="text-xs text-muted">
        {p.analyzedCount} film detaylı analiz edildi
        {p.avgRuntime ? ` · ort. süre ${Math.round(p.avgRuntime)} dk` : ""}
        {p.avgYear ? ` · ort. yıl ${Math.round(p.avgYear)}` : ""}
      </div>
      {KINDS.map((k) =>
        p.top[k].length ? (
          <div key={k}>
            <div className="mb-1 text-xs uppercase tracking-wide text-muted">Sevdiği {PLURAL[k]}</div>
            <div className="flex flex-wrap gap-1.5">
              {p.top[k].slice(0, k === "genre" || k === "director" ? 8 : 6).map((s) => (
                <span key={s.name} className="chip" title={`${s.count} film${s.avgRating ? `, ort. ${star(s.avgRating)}` : ""}`}>
                  {s.name}
                  {s.avgRating && <span className="text-muted">{s.avgRating.toFixed(1)}</span>}
                </span>
              ))}
            </div>
          </div>
        ) : null,
      )}
      {p.disliked.length > 0 && (
        <div>
          <div className="mb-1 text-xs uppercase tracking-wide text-muted">Pek sevmedikleri</div>
          <div className="flex flex-wrap gap-1.5">
            {p.disliked.map((s) => (
              <span key={s.name} className="chip opacity-70">
                {s.name}
              </span>
            ))}
          </div>
        </div>
      )}
      {p.favorites.length > 0 && (
        <div>
          <div className="mb-2 text-xs uppercase tracking-wide text-muted">Favorileri</div>
          <div className="grid grid-cols-6 gap-1.5">
            {p.favorites.slice(0, 6).map((f) => (
              <a key={f.meta.key} href={f.meta.url} target="_blank" rel="noreferrer" title={`${f.meta.name} ${star(f.rating)}`}>
                {f.meta.poster ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={f.meta.poster} alt={f.meta.name} loading="lazy" decoding="async" className="aspect-[2/3] w-full rounded object-cover" />
                ) : (
                  <div className="flex aspect-[2/3] items-center justify-center rounded bg-panel-2 p-1 text-center text-[10px]">{f.meta.name}</div>
                )}
              </a>
            ))}
          </div>
        </div>
      )}
    </section>
  );
});

export function Recommendations({
  recs,
  a,
  b,
  ai,
  aiState,
  aiEnabled,
  onAskAi,
  onWatched,
  onDismiss,
  dismissed = [],
  onUndoDismiss,
  onClearDismissed,
  engineVersion = "v2",
  onEngineVersionChange,
  strategy = "least_misery",
  onStrategyChange,
}: {
  recs: Recommendation[];
  a: string;
  b: string;
  ai: AiResult | null;
  aiState: "idle" | "loading" | "error";
  aiEnabled: boolean;
  onAskAi: (visible: Recommendation[]) => void;
  onWatched: (meta: Recommendation["meta"]) => void;
  onDismiss?: (meta: Recommendation["meta"], tags: FeedbackTagId[]) => void;
  dismissed?: FeedbackEntry[];
  onUndoDismiss?: (key: string) => void;
  onClearDismissed?: () => void;
  engineVersion?: EngineVersion;
  onEngineVersionChange?: (v: EngineVersion) => void;
  strategy?: CoupleStrategy;
  onStrategyChange?: (s: CoupleStrategy) => void;
}) {
  const [shown, setShown] = useState(RECOMMENDATION_PAGE_SIZE);
  const [dismissingKey, setDismissingKey] = useState<string | null>(null);
  const [draftTags, setDraftTags] = useState<FeedbackTagId[]>([]);
  const initialFields = { runtime: "", genre: "", year: "", language: "", country: "", rating: "" };
  const [fields, setFields] = useState(initialFields);
  const [mood, setMood] = useState<Mood | "">("");
  const [audience, setAudience] = useState<Audience | "">("");
  const [sort, setSort] = useState<RecommendationSort>("balanced");
  const [filter, setFilter] = useState<"all" | "both" | "watchlist" | "discover">("all");

  const recIndex = useMemo(() => {
    const genreSet = new Set<string>();
    const countrySet = new Set<string>();
    const languageSet = new Set<string>();
    const decadeSet = new Set<number>();
    const cardMeta = new Map<string, {
      reach: (typeof AUDIENCES)[number] | undefined;
      moods: Mood[];
      ratingSources: ReturnType<typeof formatRatingSources>;
    }>();

    for (const { meta } of recs) {
      for (const g of meta.genres) if (g) genreSet.add(g);
      for (const c of meta.countries) if (c) countrySet.add(c);
      if (meta.originalLanguage && /^[a-z]{2,3}$/i.test(meta.originalLanguage)) languageSet.add(meta.originalLanguage);
      if (meta.year) decadeSet.add(Math.floor(meta.year / 10) * 10);
      const aud = audienceOf(meta.voteCount);
      cardMeta.set(meta.key, {
        reach: aud ? AUDIENCE_BY_ID.get(aud) : undefined,
        moods: moodsFor(meta),
        ratingSources: formatRatingSources(meta.ratings),
      });
    }

    return {
      genres: [...genreSet].sort((x, y) => x.localeCompare(y, "tr")),
      countries: [...countrySet].sort((x, y) => x.localeCompare(y, "tr")),
      languages: [...languageSet].sort((x, y) => x.localeCompare(y, "tr")),
      decades: [...decadeSet].sort((x, y) => y - x),
      cardMeta,
    };
  }, [recs]);

  const genres = useMemo(() => withSelected(recIndex.genres, fields.genre), [recIndex.genres, fields.genre]);
  const countries = useMemo(() => withSelected(recIndex.countries, fields.country), [recIndex.countries, fields.country]);
  const languages = useMemo(() => withSelected(recIndex.languages, fields.language), [recIndex.languages, fields.language]);
  const decades = useMemo(() => {
    const selectedNum = /^\d{4}$/.test(fields.year) ? Number(fields.year) : NaN;
    if (!Number.isFinite(selectedNum) || recIndex.decades.includes(selectedNum)) return recIndex.decades;
    return [...recIndex.decades, selectedNum].sort((x, y) => y - x);
  }, [recIndex.decades, fields.year]);
  const aiText = useMemo(() => new Map((ai?.items ?? []).map((i) => [i.key, i.text])), [ai]);

  const metadataMatches = useMemo(() => recs.filter(({ meta }) => {
    const cached = recIndex.cardMeta.get(meta.key);
    if (mood && !(cached?.moods ?? []).includes(mood)) return false;
    if (audience && cached?.reach?.id !== audience) return false;
    if (fields.runtime && (!meta.runtime || meta.runtime > Number(fields.runtime))) return false;
    if (fields.genre && !meta.genres.includes(fields.genre)) return false;
    if (fields.year) {
      if (!meta.year) return false;
      if (fields.year === "before-2000") {
        if (meta.year >= 2000) return false;
      } else if (fields.year === "2000-plus") {
        if (meta.year < 2000) return false;
      } else if (fields.year === "2015-plus") {
        if (meta.year < 2015) return false;
      } else if (Math.floor(meta.year / 10) * 10 !== Number(fields.year)) return false;
    }
    if (fields.language && meta.originalLanguage !== fields.language) return false;
    if (fields.country && !meta.countries.includes(fields.country)) return false;
    if (fields.rating && (meta.avgRating ?? 0) < Number(fields.rating)) return false;
    return true;
  }), [recs, recIndex.cardMeta, mood, audience, fields]);

  const counts = useMemo(() => {
    let both = 0;
    let watchlist = 0;
    let discover = 0;
    for (const r of metadataMatches) {
      if (r.inA && r.inB) both++;
      if (r.source === "watchlist") watchlist++;
      else if (r.source === "discover") discover++;
    }
    return { all: metadataMatches.length, both, watchlist, discover };
  }, [metadataMatches]);

  const ordered = useMemo(() => {
    const filtered = filter === "all"
      ? metadataMatches
      : metadataMatches.filter((r) => {
        if (filter === "both") return r.inA && r.inB;
        if (filter === "watchlist") return r.source === "watchlist";
        return r.source === "discover";
      });
    return orderRecommendations(filtered, sort);
  }, [metadataMatches, filter, sort]);

  const yearChoices: [string, string][] = [
    ["before-2000", "2000 öncesi (Klasikler)"],
    ["2000-plus", "2000 ve sonrası"],
    ["2015-plus", "2015 ve sonrası"],
    ...decades.map((value): [string, string] => [String(value), value + "–" + (value + 9)]),
  ];
  const selects: { key: keyof typeof fields; label: string; choices: [string, string][] }[] = [
    { key: "genre", label: "Tür", choices: genres.map((value) => [value, value]) },
    { key: "year", label: "Çıkış dönemi", choices: yearChoices },
    { key: "language", label: "Orijinal dil", choices: languages.map((value) => [value, LANGUAGE_NAMES.of(value) ?? value]) },
    { key: "country", label: "Yapım ülkesi", choices: countries.map((value) => [value, value]) },
    { key: "rating", label: "En düşük ortalama puan", choices: [["3.5", "3,5+ / 5"], ["3.8", "3,8+ / 5"], ["4", "4,0+ / 5"]] },
  ];
  const changeFilter = (key: keyof typeof fields, value: string) => {
    setFields((previous) => ({ ...previous, [key]: value }));
    setShown(RECOMMENDATION_PAGE_SIZE);
  };
  const clearFilters = () => {
    setFields(initialFields);
    setMood("");
    setAudience("");
    setFilter("all");
    setSort("balanced");
    setShown(RECOMMENDATION_PAGE_SIZE);
  };
  const hasMetadataFilters = Boolean(fields.genre || fields.year || fields.language || fields.country || fields.rating);
  const hasAnyFilter = Boolean(mood || audience || fields.runtime || hasMetadataFilters || filter !== "all" || sort !== "balanced");
  const audienceHint = AUDIENCE_HINT;
  const inputClass = "min-w-0 w-full rounded-lg border border-line bg-panel-2 px-3 py-2 text-foreground";

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-3xl font-bold tracking-tight text-white">Sıradaki filminiz</h2>
          <p className="text-sm text-muted">
            İkinizin de izlemediği filmler: izleme listeleriniz ve zevklerinize özel yeni keşifler birlikte sıralandı.
          </p>
        </div>
        {aiEnabled && (
          <button
            onClick={() => onAskAi(ordered)}
            disabled={aiState === "loading" || !ordered.length}
            className="rounded-lg border border-lbgreen px-4 py-2 text-sm font-semibold text-lbgreen transition hover:bg-lbgreen hover:text-black disabled:opacity-50"
          >
            {aiState === "loading" ? "Gemini düşünüyor…" : ai ? "✨ Yeniden yorumlat" : "✨ Gemini ile yorumlat"}
          </button>
        )}
      </div>

      <div className="card grid gap-4">
        <fieldset className="min-w-0">
          <legend className="mb-2 text-sm font-semibold text-white">Bu akşam ne izlemek istersiniz?</legend>
          <div className="flex flex-wrap gap-2">
            {[{ id: "", label: "Her ruh hâli" } as const, ...MOODS].map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={mood === id}
                onClick={() => { setMood(id); setShown(RECOMMENDATION_PAGE_SIZE); }}
                className={`rounded-full border px-3 py-2 text-sm ${mood === id ? "border-lbgreen bg-lbgreen/15 text-lbgreen" : "border-line text-muted hover:text-white"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted">Ruh hâli etiketleri film türleri ve anahtar kelimelerden tahmin edilir.</p>
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1 text-sm text-muted">
            Popülerlik
            <select className={inputClass} value={audience} onChange={(event) => { setAudience(event.target.value as Audience | ""); setShown(RECOMMENDATION_PAGE_SIZE); }}>
              <option value="">Tüm filmler</option>
              {AUDIENCES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm text-muted">
            Zaman
            <select className={inputClass} value={fields.runtime}
              onChange={(event) => changeFilter("runtime", event.target.value)}>
              <option value="">Süre sınırı yok</option>
              <option value="90">En fazla 90 dk</option>
              <option value="100">En fazla 100 dk</option>
              <option value="120">En fazla 2 saat</option>
              <option value="150">En fazla 2,5 saat</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm text-muted">
            Sıralama
            <select className={inputClass} value={sort} onChange={(event) => { setSort(event.target.value as RecommendationSort); setShown(RECOMMENDATION_PAGE_SIZE); }}>
              {SORTS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
        </div>
        {(onStrategyChange || onEngineVersionChange) && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/60 pt-3 text-xs text-muted">
            {onStrategyChange && (
              <label className="flex items-center gap-2">
                <span>Seçim stratejisi</span>
                <select
                  className="rounded-lg border border-line bg-panel-2 px-2.5 py-1 text-xs text-foreground"
                  value={strategy}
                  disabled={engineVersion !== "v2"}
                  onChange={(event) => onStrategyChange(event.target.value as CoupleStrategy)}
                >
                  <option value="least_misery">İkimiz de memnun olalım</option>
                  <option value="balanced">Ortalama denge</option>
                  <option value="delight">Birinin favorisi öne çıksın</option>
                </select>
              </label>
            )}
            {onEngineVersionChange && (
              <div className="inline-flex items-center gap-1 rounded-lg border border-line bg-background p-0.5" role="group" aria-label="Öneri motoru sürümü">
                {([
                  ["v2", "Vibe Motoru (v2)"],
                  ["v1", "Klasik (v1)"],
                ] as const).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={engineVersion === v}
                    onClick={() => onEngineVersionChange(v)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${engineVersion === v ? "bg-panel-2 text-white" : "text-muted hover:text-foreground"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {audience && <p className="text-xs text-muted">{audienceHint}. Oy sayısı bilinmeyenler bu filtreye girmez.</p>}
        {hasAnyFilter && (
          <div className="flex justify-end">
            <button type="button" className="text-xs font-medium text-muted underline hover:text-foreground" onClick={clearFilters}>
              Filtreleri temizle
            </button>
          </div>
        )}
      </div>

      <details className="card py-3">
        <summary className="cursor-pointer text-sm font-semibold marker:text-lbgreen">Film filtreleri{hasMetadataFilters ? " · Etkin" : ""}</summary>
        <fieldset className="mt-3 grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Film filtreleri">
          {selects.map(({ key, label, choices }) => (
            <label key={key} className="grid gap-1 text-sm text-muted">
              {label}
              <select className={inputClass} value={fields[key]} onChange={(event) => changeFilter(key, event.target.value)}>
                <option value="">Tümü</option>
                {choices.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
              </select>
            </label>
          ))}
        </fieldset>
      </details>
      <div className="flex flex-wrap gap-2 text-xs">
        {(
          [
            ["all", `Tümü (${counts.all})`],
            ["both", `Ortak Watchlist (${counts.both})`],
            ["watchlist", `Watchlist'ten (${counts.watchlist})`],
            ["discover", `Yeni Keşifler (${counts.discover})`],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={filter === k}
            onClick={() => {
              setFilter(k);
              setShown(RECOMMENDATION_PAGE_SIZE);
            }}
            className={`rounded-full border px-3 py-1.5 ${
              filter === k ? "border-lbgreen bg-lbgreen/15 font-semibold text-lbgreen" : "border-line text-muted hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {dismissed.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel-2/60 px-3.5 py-2 text-xs text-muted">
          <div className="flex flex-wrap items-center gap-2">
            <span>İlgimizi çekmeyen {dismissed.length} film gizlendi ve zevk profiline işlendi:</span>
            {dismissed.slice(0, 3).map((d) => (
              <span key={d.key} className="inline-flex items-center gap-1 rounded-full border border-line bg-background px-2 py-0.5 text-foreground/90">
                {d.name}
                {onUndoDismiss && (
                  <button
                    type="button"
                    onClick={() => onUndoDismiss(d.key)}
                    aria-label={`${d.name} geri al`}
                    className="ml-0.5 text-muted hover:text-lbgreen"
                  >
                    ×
                  </button>
                )}
              </span>
            ))}
          </div>
          {onClearDismissed && (
            <button type="button" onClick={onClearDismissed} className="underline hover:text-foreground">
              Tümünü geri al
            </button>
          )}
        </div>
      )}

      {aiState === "error" && <p className="text-sm text-lborange">Gemini yorumu alınamadı, kural tabanlı gerekçeler gösteriliyor.</p>}
      {ai?.summary && ordered.some((film) => film.meta.key === ai.pick) && <div className="card border-lbgreen/40 text-sm">✨ {ai.summary}</div>}

      {ordered.length === 0 && (
        <div className="card text-muted">
          {recs.length ? "Bu filtrelere uyan film bulunamadı." : "Şu anda önerilecek film bulunamadı."}
          {recs.length > 0 && <button type="button" className="ml-3 font-medium text-lbgreen underline" onClick={clearFilters}>Filtreleri temizle</button>}
        </div>
      )}

      <div className="flex flex-col gap-3">
        {ordered.slice(0, shown).map((r, i) => {
          const isPick = ai?.pick === r.meta.key;
          const cachedCard = recIndex.cardMeta.get(r.meta.key);
          const reach = cachedCard?.reach;
          const moods = cachedCard?.moods ?? [];
          const ratingSources = cachedCard?.ratingSources ?? [];
          return (
            <article key={r.meta.key} className={`card movie-card flex gap-3 sm:gap-5 ${i === 0 ? "movie-card-featured" : ""}`}>
              <a href={r.meta.url} target="_blank" rel="noreferrer" className="movie-poster block w-20 shrink-0 self-start overflow-hidden rounded-lg border border-line bg-background sm:w-32">
                {r.meta.poster ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={r.meta.poster} alt={r.meta.name} loading={i === 0 ? "eager" : "lazy"} decoding="async" className="aspect-[2/3] w-full object-cover" />
                ) : (
                  <div className="flex aspect-[2/3] items-center justify-center rounded-lg bg-panel-2 p-2 text-center text-xs">{r.meta.name}</div>
                )}
              </a>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="mb-1 flex flex-wrap gap-1.5">
                      {isPick && <span className="text-xs font-bold uppercase tracking-wide text-lbgreen">Bu gecenin seçimi</span>}
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                          r.inA && r.inB
                            ? "bg-lbgreen/20 text-lbgreen"
                            : r.source === "watchlist"
                              ? "bg-lbblue/15 text-lbblue"
                              : "bg-lborange/15 text-lborange"
                        }`}
                      >
                        {r.inA && r.inB ? "Ortak Watchlist" : r.source === "watchlist" ? "Watchlist" : "Yeni Keşif"}
                      </span>
                      {r.bridge && (
                        <span className="rounded bg-lbgreen/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-lbgreen">
                          Köprü film
                        </span>
                      )}
                    </div>
                    <h3 className="text-lg font-bold tracking-tight text-white sm:text-xl">
                      <a href={r.meta.url} target="_blank" rel="noreferrer" className="hover:underline">
                        {r.meta.name}
                      </a>{" "}
                      <span className="font-normal text-muted">{r.meta.year}</span>
                    </h3>
                    <div className="text-sm text-muted">{[
                      r.meta.directors.join(", "),
                      r.meta.runtime && `${r.meta.runtime} dk`,
                      r.meta.avgRating && star(r.meta.avgRating),
                    ].filter(Boolean).join(" · ")}</div>
                    {(ratingSources.length >= 2 || ratingSources.some((s) => s.id !== "tmdb")) && (
                      <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-muted">
                        {ratingSources.map((src) => (
                          <span
                            key={src.id}
                            title={src.title}
                            className="rounded border border-line bg-panel-2/80 px-1.5 py-0.5 font-mono text-foreground/90"
                          >
                            <span className="text-muted">{src.label}</span> {src.value}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-right">
                    {!r.detailsUnavailable && <div aria-label="Öneri skoru" className="rounded-lg border border-lbgreen/30 bg-lbgreen/10 px-2.5 py-1 text-lg font-bold text-lbgreen">{r.score}</div>}
                    <button
                      type="button"
                      onClick={() => onWatched(r.meta)}
                      className="rounded-lg border border-line px-2.5 py-1.5 text-xs font-semibold text-foreground hover:border-lbgreen hover:text-lbgreen sm:px-3 sm:text-sm"
                    >
                      Birlikte izledik
                    </button>
                    {onDismiss && (
                      <button
                        type="button"
                        onClick={() => {
                          if (dismissingKey === r.meta.key) {
                            setDismissingKey(null);
                            setDraftTags([]);
                          } else {
                            setDismissingKey(r.meta.key);
                            setDraftTags([]);
                          }
                        }}
                        className="rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-muted hover:border-lborange hover:text-lborange"
                      >
                        İlgimizi çekmedi
                      </button>
                    )}
                  </div>
                </div>

                {onDismiss && dismissingKey === r.meta.key && (
                  <div className="flex flex-col gap-2 rounded-xl border border-lborange/40 bg-background/80 p-3 text-xs">
                    <div className="font-medium text-foreground">Neden? (isteğe bağlı — motor bunu öğrenir)</div>
                    <div className="flex flex-wrap gap-1.5">
                      {FEEDBACK_TAGS.map((tag) => {
                        const selected = draftTags.includes(tag.id);
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() =>
                              setDraftTags((prev) => (prev.includes(tag.id) ? prev.filter((x) => x !== tag.id) : [...prev, tag.id]))
                            }
                            className={`rounded-full border px-2.5 py-1 transition ${
                              selected
                                ? "border-lborange bg-lborange/20 text-lborange"
                                : "border-line text-muted hover:text-foreground"
                            }`}
                          >
                            {tag.label}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => { setDismissingKey(null); setDraftTags([]); }}
                        className="px-2 py-1 text-muted hover:text-foreground"
                      >
                        Vazgeç
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onDismiss(r.meta, draftTags);
                          setDismissingKey(null);
                          setDraftTags([]);
                        }}
                        className="rounded-lg bg-lborange px-3 py-1 font-semibold text-black hover:brightness-110"
                      >
                        Gizle ve öğren
                      </button>
                    </div>
                  </div>
                )}

                {r.detailsUnavailable ? <p className="text-xs text-muted">Film detayları alınamadı.</p> : <div className="grid grid-cols-2 gap-3 text-xs">
                  {[
                    [a, r.matchA, "bg-lborange"],
                    [b, r.matchB, "bg-lbblue"],
                  ].map(([name, v, color]) => (
                    <div key={String(name)}>
                      <div className="mb-0.5 flex justify-between">
                        <span className="truncate">{name}</span>
                        <span>%{v}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-panel-2">
                        <div className={`h-1.5 rounded-full ${color}`} style={{ width: `${v}%` }} />
                      </div>
                    </div>
                  ))}
                </div>}

                <div className="flex flex-wrap gap-1.5">
                  {reach && <span className="chip" title={r.meta.voteCount?.toLocaleString("tr-TR") + " oy"}>{reach.label}</span>}
                  {mood && <span className="chip">{MOOD_BY_ID.get(mood)?.label}</span>}
                  {!mood && moods.length > 0 && <span className="chip">{MOOD_BY_ID.get(moods[0])?.label}</span>}
                  {r.meta.genres.slice(0, 4).map((g) => (
                    <span key={g} className="chip">
                      {g}
                    </span>
                  ))}
                </div>

                {aiText.get(r.meta.key) ? (
                  <p className="text-sm leading-relaxed">✨ {aiText.get(r.meta.key)}</p>
                ) : (
                  <ul className="list-inside list-disc text-sm text-foreground/90">
                    {r.reasons.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                )}
                {r.warnings.map((w) => (
                  <p key={w} className="text-xs text-lborange">
                    ⚠ {w}
                  </p>
                ))}
              </div>
            </article>
          );
        })}
      </div>
      {shown < ordered.length && (
        <button onClick={() => setShown((s) => s + RECOMMENDATION_PAGE_SIZE)} className="self-center rounded-lg border border-line px-4 py-2 text-sm hover:bg-panel-2">
          Daha fazla göster ({ordered.length - shown})
        </button>
      )}
    </section>
  );
}
