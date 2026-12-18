import test from "node:test";
import assert from "node:assert/strict";
import {
  BURGRS_TV_PROFILE_ID,
  assumesAllEpisodesWatched,
  createWatchedLookup,
  isEpisodeWatched,
  resolveLibraryWatchStatus,
} from "../src/lib/watchProgress.js";

const mavi = "ordinary-user";
const oldEpisode = { id: 1, seasonNumber: 1 };
const newEpisode = { id: 2, seasonNumber: 2 };
const ownRows = [{ user_id: mavi, episode_id: 1 }];

test("completed normal account does not automatically watch a new season", () => {
  const lookup = createWatchedLookup(ownRows, mavi, "completed");
  assert.equal(isEpisodeWatched(oldEpisode, lookup), true);
  assert.equal(isEpisodeWatched(newEpisode, lookup), false);
  assert.equal(resolveLibraryWatchStatus(mavi, "completed", 1, 2), "watching");
});

test("once manually watched the new episode counts normally", () => {
  const lookup = createWatchedLookup(
    [...ownRows, { user_id: mavi, episode_id: 2 }], mavi, "watching"
  );
  assert.equal(isEpisodeWatched(newEpisode, lookup), true);
  assert.equal(resolveLibraryWatchStatus(mavi, "watching", 2, 2), "completed");
});

test("only official system account can assume missing watch records", () => {
  assert.equal(assumesAllEpisodesWatched(mavi, "completed"), false);
  assert.equal(assumesAllEpisodesWatched("admin", "completed"), false);
  assert.equal(assumesAllEpisodesWatched(null, "completed"), false);
  assert.equal(assumesAllEpisodesWatched(BURGRS_TV_PROFILE_ID, "completed"), true);
  assert.equal(assumesAllEpisodesWatched(BURGRS_TV_PROFILE_ID, "watching"), false);
  const lookup = createWatchedLookup([], BURGRS_TV_PROFILE_ID, "completed");
  assert.equal(isEpisodeWatched(newEpisode, lookup), true);
  assert.equal(resolveLibraryWatchStatus(BURGRS_TV_PROFILE_ID, "completed", 1, 2), "completed");
});

test("watch rows from other accounts never count towards personal progress", () => {
  const rows = [...ownRows, { user_id: BURGRS_TV_PROFILE_ID, episode_id: 2 }];
  const lookup = createWatchedLookup(rows, mavi, "completed");
  assert.equal(isEpisodeWatched(oldEpisode, lookup), true);
  assert.equal(isEpisodeWatched(newEpisode, lookup), false);
});

test("empty histories, missing counts and archived entries are handled safely", () => {
  assert.equal(resolveLibraryWatchStatus(mavi, "completed", 0, 2), "watchlist");
  assert.equal(resolveLibraryWatchStatus(mavi, "completed", null, 2), "completed");
  assert.equal(resolveLibraryWatchStatus(mavi, "completed", 0, 0), "completed");
  assert.equal(resolveLibraryWatchStatus(mavi, "archived", 1, 2), "archived");
  assert.equal(resolveLibraryWatchStatus(mavi, "not_added", 1, 2), "not_added");
});
