"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FEEDBACK_TAGS, type FeedbackTagId } from "@/lib/engine/index";
import { isSharedDislikeFilm, ratingFor, type WatchedTogether } from "@/lib/history";
import { filmKey, splitNameYear } from "@/lib/keys";
import type { FilmSearchHit } from "@/lib/tmdb";
import type { FilmMeta } from "@/lib/types";

interface ExternalWatchedInput {
  key: string;
  tmdbId?: number;
  name: string;
  year?: number;
  meta?: FilmMeta;
}

const RATING_OPTIONS = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5] as const;

export function SharedHistory({
  history, people, error, onAdd, onRate, onToggleTag, onRemove,
}: {
  history: WatchedTogether[];
  people: { id?: string; label: string }[];
  error: boolean;
  onAdd?: (film: ExternalWatchedInput) => void;
  onRate: (key: string, profileId: string, rating?: number) => void;
  onToggleTag?: (key: string, tag: FeedbackTagId) => void;
  onRemove: (key: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<FilmSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const searchAbort = useRef<AbortController | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);

  const historyIndex = useMemo(() => {
    const keys = new Set<string>();
    const tmdbIds = new Set<number>();
    for (const film of history) {
      keys.add(film.key);
      if (film.tmdbId !== undefined) tmdbIds.add(film.tmdbId);
    }
    return { keys, tmdbIds };
  }, [history]);

  const isAlreadyAdded = (key: string, tmdbId?: number) =>
    historyIndex.keys.has(key) || (tmdbId !== undefined && historyIndex.tmdbIds.has(tmdbId));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!onAdd || trimmed.length < 2) {
      searchAbort.current?.abort();
      return;
    }

    const timer = setTimeout(async () => {
      searchAbort.current?.abort();
      const controller = new AbortController();
      searchAbort.current = controller;
      setSearching(true);
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal });
        const data = (await res.json()) as { items?: FilmSearchHit[] };
        if (!controller.signal.aborted) {
          setResults(res.ok && Array.isArray(data.items) ? data.items : []);
          setOpen(true);
        }
      } catch {
        if (!controller.signal.aborted) setResults([]);
      } finally {
        if (searchAbort.current === controller) setSearching(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [query, onAdd]);

  async function resolveAndAdd(target: { key: string; tmdbId?: number; name: string; year?: number }) {
    if (!onAdd || adding) return;
    if (isAlreadyAdded(target.key, target.tmdbId)) {
      setNotice(`"${target.name}" zaten listede.`);
      setOpen(false);
      return;
    }

    setAdding(true);
    setNotice(null);
    let meta: FilmMeta | undefined;
    try {
      const res = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tmdbId: target.tmdbId, name: target.name, year: target.year }),
      });
      const data = (await res.json().catch(() => ({}))) as { film?: FilmMeta | null };
      if (res.ok && data.film) meta = data.film;
    } catch {
      /* Ag hatasinda temel isim/yil ile ekle */
    } finally {
      setAdding(false);
    }

    if (meta && isAlreadyAdded(meta.key, meta.tmdbId)) {
      setNotice(`"${meta.name}" zaten listede.`);
      setOpen(false);
      return;
    }

    onAdd({
      key: meta?.key ?? target.key,
      tmdbId: meta?.tmdbId ?? target.tmdbId,
      name: meta?.name ?? target.name,
      year: meta?.year ?? target.year,
      meta,
    });
    setQuery("");
    setResults([]);
    setOpen(false);
  }

  async function addManual(event: React.FormEvent) {
    event.preventDefault();
    if (!onAdd || adding) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) return;

    if (results.length > 0 && open) {
      await resolveAndAdd(results[0]);
      return;
    }

    const parsed = splitNameYear(trimmed);
    const name = parsed.name.trim();
    if (!name) return;
    await resolveAndAdd({ key: filmKey(name, parsed.year), name, year: parsed.year });
  }

  return (
    <section className="card" aria-label="Ortak izleme geçmişi">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-bold">Birlikte izledikleriniz ({history.length})</h2>
        {adding && <span role="status" className="text-xs text-lbgreen">Film detayları ekleniyor…</span>}
      </div>

      {onAdd && (
        <div ref={searchBoxRef} className="relative mt-3">
          <form onSubmit={addManual} className="flex flex-wrap gap-2">
            <input
              type="search"
              value={query}
              disabled={adding}
              aria-label="Birlikte izlediğiniz filmi arayın veya ekleyin"
              placeholder="Dışarıdan film ekle… (örn. Lady Snowblood 1973)"
              onChange={(event) => {
                const next = event.target.value;
                setQuery(next);
                setNotice(null);
                if (next.trim().length < 2) {
                  setResults([]);
                  setOpen(false);
                }
              }}
              onFocus={() => {
                if (results.length > 0) setOpen(true);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setOpen(false);
              }}
              className="min-w-0 flex-1 rounded-lg border border-line bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-lbgreen focus:outline-none"
            />
            <button
              type="submit"
              disabled={adding || query.trim().length < 2}
              className="rounded-lg border border-line bg-panel-2 px-3.5 py-2 text-sm font-semibold text-foreground hover:border-lbgreen hover:text-lbgreen disabled:opacity-50"
            >
              {searching ? "Aranıyor…" : "Film ekle"}
            </button>
          </form>

          {open && results.length > 0 && (
            <ul
              role="listbox"
              aria-label="Film arama sonuçları"
              className="absolute right-0 left-0 z-20 mt-1.5 max-h-72 overflow-y-auto rounded-xl border border-line bg-panel-2 p-1 shadow-xl"
            >
              {results.map((hit) => {
                const alreadyAdded = isAlreadyAdded(hit.key, hit.tmdbId);
                return (
                  <li key={hit.tmdbId}>
                    <button
                      type="button"
                      disabled={adding || alreadyAdded}
                      onClick={() => resolveAndAdd(hit)}
                      className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition hover:bg-background disabled:opacity-50"
                    >
                      {hit.poster ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={hit.poster} alt="" className="h-10 w-7 shrink-0 rounded object-cover" />
                      ) : (
                        <div className="h-10 w-7 shrink-0 rounded bg-background" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-foreground">
                          {hit.name} {hit.year ? <span className="font-normal text-muted">({hit.year})</span> : null}
                        </div>
                        {hit.originalName && (
                          <div className="truncate text-xs text-muted">{hit.originalName}</div>
                        )}
                      </div>
                      <span className="shrink-0 text-xs font-medium text-lbgreen">
                        {alreadyAdded ? "Listede" : "+ Ekle"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {open && !searching && results.length === 0 && query.trim().length >= 2 && (
            <p className="mt-1.5 text-xs text-muted">
              Arama sonucu bulunamadı; &ldquo;Film ekle&rdquo; ile doğrudan isim ve yıl yazarak ekleyebilirsiniz.
            </p>
          )}

          {notice && <p role="status" className="mt-1.5 text-xs text-lborange">{notice}</p>}
        </div>
      )}

      {error && <p role="alert" className="mt-2 text-sm text-lborange">Geçmiş tarayıcıya kaydedilemedi.</p>}
      {history.length === 0 && <p className="mt-2 text-sm text-muted">Henüz birlikte izlenen film kaydı yok.</p>}
      <ul className="mt-2 divide-y divide-line">
        {history.map((film) => {
          const showWhy = isSharedDislikeFilm(film) || Boolean(film.feedbackTags?.length);
          const activeTags = new Set(film.feedbackTags ?? []);
          return (
            <li key={film.key} className="flex flex-col gap-2 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium">{film.name}{film.year ? " (" + film.year + ")" : ""}</p>
                  <p className="text-xs text-muted">{new Date(film.markedAt).toLocaleDateString("tr-TR")}</p>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  {people.map(({ id, label }, index) => id && (
                    <label key={index} className="grid gap-1 text-xs text-muted">
                      {label} · Puan
                      <select
                        aria-label={film.name + " — " + label + " puanı"}
                        className="rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-sm text-foreground"
                        value={ratingFor(film, id) ?? ""}
                        onChange={(event) => onRate(film.key, id, event.target.value ? Number(event.target.value) : undefined)}
                      >
                        <option value="">Puan yok</option>
                        {RATING_OPTIONS.map((value) => (
                          <option key={value} value={value}>{value.toLocaleString("tr-TR")} / 5</option>
                        ))}
                      </select>
                    </label>
                  ))}
                  <button type="button" className="py-1.5 text-sm text-muted underline hover:text-lborange" onClick={() => onRemove(film.key)}>
                    Kaydı kaldır
                  </button>
                </div>
              </div>
              {showWhy && onToggleTag && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs">
                  <span className="text-muted">Neden uymadı?</span>
                  {FEEDBACK_TAGS.map((tag) => {
                    const active = activeTags.has(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onToggleTag(film.key, tag.id)}
                        className={`rounded-full border px-2.5 py-0.5 transition ${
                          active
                            ? "border-lborange bg-lborange/15 text-lborange"
                            : "border-line text-muted hover:text-foreground"
                        }`}
                      >
                        {tag.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
