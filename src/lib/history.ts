import type { FeedbackEntry, FeedbackTagId } from "./engine/index";
import type { FilmMeta, FilmRef, UserData } from "./types";
import { isValidHalfStar, latestIsoDate } from "./utils";

export interface WatchedTogether {
  key: string;
  tmdbId?: number;
  name: string;
  year?: number;
  markedAt: string;
  meta?: FilmMeta;
  ratings?: Record<string, number>;
  /** Dusuk puanli veya ortak izlenen filmler icin "Neden?" geri bildirim etiketleri */
  feedbackTags?: FeedbackTagId[];
}

export function isSharedDislikeFilm(film: WatchedTogether): boolean {
  const vals = Object.values(film.ratings ?? {}).filter(isValidHalfStar);
  return vals.length > 0 && Math.min(...vals) <= 2.5;
}

/** Ortak izleme gecmisindeki dusuk puanli etiketler + "ilgimizi cekmedi" kayitlarini tek FeedbackEntry listesinde birlestirir. */
export function collectEngineFeedback(
  history: WatchedTogether[],
  dismissed: FeedbackEntry[],
): FeedbackEntry[] {
  const out: FeedbackEntry[] = [...dismissed];
  for (const film of history) {
    if (!film.feedbackTags?.length) continue;
    out.push({
      key: film.key,
      tmdbId: film.tmdbId,
      name: film.name,
      year: film.year,
      kind: isSharedDislikeFilm(film) ? "disliked" : "liked",
      tags: film.feedbackTags,
      createdAt: film.markedAt,
    });
  }
  return out;
}

export function ratingFor(film: WatchedTogether, profileId?: string) {
  const value = profileId ? film.ratings?.[profileId] : undefined;
  return isValidHalfStar(value) ? value : undefined;
}

export function isSharedLoveFilm(film: WatchedTogether): boolean {
  const vals = Object.values(film.ratings ?? {}).filter(isValidHalfStar);
  return vals.length >= 2 && Math.min(...vals) >= 4 && vals.reduce((s, v) => s + v, 0) / vals.length >= 4.25;
}

export function matchesWatchedFilm(film: WatchedTogether, meta: Pick<FilmMeta, "key" | "tmdbId">) {
  return film.key === meta.key || (film.tmdbId !== undefined && film.tmdbId === meta.tmdbId);
}

export function includeSharedHistory(user: UserData, history: WatchedTogether[], metas: Map<string, FilmMeta>): UserData {
  const sharedKeys = new Set(history.map((film) => film.key));
  const sharedIds = new Map(history.flatMap((film) => film.tmdbId === undefined ? [] : [[film.tmdbId, film.key] as const]));
  function sharedKey(ref: FilmRef) {
    const id = metas.get(ref.key)?.tmdbId;
    return sharedKeys.has(ref.key) ? ref.key : id === undefined ? undefined : sharedIds.get(id);
  }

  const watched = new Map<string, FilmRef>();
  for (const ref of user.watched) {
    const key = sharedKey(ref) ?? ref.key;
    const previous = watched.get(key);
    watched.set(key, previous ? { ...previous, rating: previous.rating ?? ref.rating, liked: previous.liked || ref.liked } : { ...ref, key });
  }
  for (const film of history) {
    const previous = watched.get(film.key);
    const markedDate = /^\d{4}-\d{2}-\d{2}/.test(film.markedAt) ? film.markedAt.slice(0, 10) : undefined;
    const userRating = ratingFor(film, user.profileId);
    const sharedLove = isSharedLoveFilm(film);
    const watchedDate = latestIsoDate(previous?.watchedDate, markedDate);
    watched.set(film.key, {
      key: film.key,
      name: film.name,
      year: film.year,
      slug: film.meta?.slug || undefined,
      ...previous,
      rating: userRating ?? previous?.rating,
      liked: previous?.liked || (userRating !== undefined && userRating >= 4.5) || undefined,
      watchedDate,
      shared: true,
      sharedLove: sharedLove || previous?.sharedLove || undefined,
    });
  }
  return { ...user, watched: [...watched.values()], watchlist: user.watchlist.filter((ref) => !sharedKey(ref)) };
}

export function withHistoryMetadata(metas: Map<string, FilmMeta>, history: WatchedTogether[]) {
  const merged = new Map(metas);
  const byId = new Map([...metas.values()].flatMap((meta) => meta.tmdbId === undefined ? [] : [[meta.tmdbId, meta] as const]));
  for (const film of history) {
    if (merged.has(film.key)) continue;
    const known = film.tmdbId === undefined ? undefined : byId.get(film.tmdbId);
    const meta = known ?? film.meta;
    if (meta) merged.set(film.key, { ...meta, key: film.key });
  }
  return merged;
}
