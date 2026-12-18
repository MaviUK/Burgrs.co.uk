// Use the same immutable system-account ID as the admin health endpoint.
// A user's display name, username or completed library flag is not an admin check.
export const BURGRS_TV_PROFILE_ID = "add17d5c-c8fd-4430-904f-271342100bf9";

export function assumesAllEpisodesWatched(userId, watchStatus) {
  return userId === BURGRS_TV_PROFILE_ID && watchStatus === "completed";
}

export function createWatchedLookup(rows, userId, watchStatus) {
  return {
    assumeAllWatched: assumesAllEpisodesWatched(userId, watchStatus),
    byEpisodeId: new Set(
      (rows || [])
        .filter((row) => row?.episode_id && row.user_id === userId)
        .map((row) => String(row.episode_id))
    ),
  };
}

export function isEpisodeWatched(episode, watchedLookup) {
  if (!episode?.id) return false;
  return watchedLookup.assumeAllWatched ||
    watchedLookup.byEpisodeId.has(String(episode.id));
}

// Normal accounts are caught up only while actual episode-level records cover
// the current episode catalogue. Metadata additions must not imply new watches.
export function resolveLibraryWatchStatus(userId, watchStatus, watchedCount, totalCount) {
  const status = String(watchStatus || "watchlist").trim().toLowerCase();
  if (status === "archived" || status === "not_added") return status;
  if (assumesAllEpisodesWatched(userId, status)) return "completed";

  // A missing/empty catalogue or count is not evidence that a show was unwatched.
  if (watchedCount == null || totalCount == null ||
      !Number.isFinite(Number(watchedCount)) ||
      !Number.isFinite(Number(totalCount)) || Number(totalCount) <= 0) {
    return status;
  }
  if (Number(watchedCount) >= Number(totalCount)) return "completed";
  if (Number(watchedCount) > 0) return "watching";
  return "watchlist";
}
