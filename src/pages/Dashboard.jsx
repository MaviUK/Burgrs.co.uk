import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { formatDate } from "../lib/date";
import { addShowToUserList } from "../lib/userShows";
import { resolveLibraryWatchStatus } from "../lib/watchProgress";
import "./Dashboard.css";

const DASHBOARD_CACHE_PREFIX = "burgrs_dashboard_cache_v21_ACCOUNT_WATCH_PROGRESS";
const DASHBOARD_CACHE_DURATION = 1000 * 60 * 15;
const DASHBOARD_PUBLIC_CACHE_KEY = `${DASHBOARD_CACHE_PREFIX}:public`;

function getDashboardCacheKey(userId) {
  return userId ? `${DASHBOARD_CACHE_PREFIX}:${userId}` : DASHBOARD_PUBLIC_CACHE_KEY;
}

function readDashboardCache(userId) {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(getDashboardCacheKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.savedAt || !parsed?.data) return null;
    if (Date.now() - Number(parsed.savedAt) >= DASHBOARD_CACHE_DURATION) return null;
    return parsed.data;
  } catch (error) {
    console.warn("Failed reading dashboard cache:", error);
    return null;
  }
}

function writeDashboardCache(userId, data) {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.setItem(
      getDashboardCacheKey(userId),
      JSON.stringify({ savedAt: Date.now(), data })
    );
  } catch (error) {
    console.warn("Failed writing dashboard cache:", error);
  }
}

function makeEmptyDashboardView() {
  return {
    isSignedIn: false,
    savedShows: [],
    databaseShows: [],
    trendingShows: [],
    premieringSoonShows: [],
    newsStories: [],
    friendPicks: [],
    forYou: [],
    hiddenGems: [],
    stats: {
      totalShows: 0,
      inProgressCount: 0,
      completedCount: 0,
      watchedMinutes: 0,
      upNext: null,
      continueWatching: [],
      airingThisWeek: [],
      recentlyAdded: [],
    },
  };
}

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function normalizeStatus(value) {
  return String(value || "").trim().toLowerCase();
}

function isArchivedStatus(value) {
  const status = normalizeStatus(value);
  return status === "archived" || status === "archive";
}

function normalizeDateOnly(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function isDateWithinNextDays(dateValue, daysAhead = 7) {
  const normalized = normalizeDateOnly(dateValue);
  if (!normalized) return false;

  const today = startOfToday();
  const end = new Date(today);
  end.setDate(end.getDate() + daysAhead);
  const target = new Date(`${normalized}T00:00:00`);
  return target >= today && target <= end;
}

function hasAired(dateValue) {
  const normalized = normalizeDateOnly(dateValue);
  if (!normalized) return false;
  return new Date(`${normalized}T00:00:00`) <= startOfToday();
}

function formatMinutes(totalMinutes) {
  const minutes = Number(totalMinutes) || 0;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  return `${days}d ${hours}h ${mins}m`;
}

function getDayHeading(dateValue) {
  const normalized = normalizeDateOnly(dateValue);
  if (!normalized) return "Coming up";

  const target = new Date(`${normalized}T00:00:00`);
  const today = startOfToday();
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  if (target.getTime() === today.getTime()) return "Today";
  if (target.getTime() === tomorrow.getTime()) return "Tomorrow";

  return target.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "short",
  });
}

function getPremiereDate(show) {
  return (
    normalizeDateOnly(show?.first_air_date) ||
    normalizeDateOnly(show?.firstAired) ||
    normalizeDateOnly(show?.premiere_date) ||
    normalizeDateOnly(show?.aired_date)
  );
}

function formatPremiereBadge(show) {
  const value = getPremiereDate(show);
  if (!value) return "";
  const date = new Date(`${value}T00:00:00`);
  return date
    .toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
    .toUpperCase();
}

function groupUpcomingByDay(items) {
  const groups = [];
  const map = new Map();

  (items || []).forEach((item) => {
    const dateKey = normalizeDateOnly(item?.episode?.aired) || "unknown";
    if (!map.has(dateKey)) {
      const group = {
        key: dateKey,
        label: getDayHeading(dateKey),
        isToday: dateKey === normalizeDateOnly(new Date()),
        items: [],
      };
      map.set(dateKey, group);
      groups.push(group);
    }

    const group = map.get(dateKey);
    const showKey = String(item?.show?.show_id || item?.episode?.show_id || "");
    const existing = group.items.find(
      (release) => String(release?.show?.show_id || "") === showKey
    );

    if (existing) {
      existing.episodes.push(item.episode);
      return;
    }

    group.items.push({
      show: item.show,
      episode: item.episode,
      episodes: [item.episode],
    });
  });

  groups.forEach((group) => {
    group.items.forEach((release) => {
      release.episodes.sort((a, b) => {
        if (a.seasonNumber !== b.seasonNumber) return a.seasonNumber - b.seasonNumber;
        return a.episodeNumber - b.episodeNumber;
      });
    });
  });

  return groups;
}

function getDisplayEpisodeCode(ep) {
  return `S${String(ep.seasonNumber).padStart(2, "0")}E${String(
    ep.episodeNumber
  ).padStart(2, "0")}`;
}

function getEpisodeDisplayName(ep) {
  const name = String(ep?.name || "").trim();
  if (!name || /^tba$/i.test(name) || /^tbd$/i.test(name)) {
    return `Episode ${Number(ep?.episodeNumber || ep?.episode_number || 0) || ""}`.trim();
  }
  return name;
}

function getSavedShowLink(show) {
  if (!show) return "/my-shows";
  if (show.tvdb_id) return `/my-shows/${show.tvdb_id}`;
  if (show.tmdb_id) return `/my-shows/tmdb/${show.tmdb_id}`;
  return "/my-shows";
}

function getSavedEpisodeLink(show, episode) {
  const showLink = getSavedShowLink(show);
  const episodeId = episode?.id;

  if (!episodeId || showLink === "/my-shows") return showLink;
  return `${showLink}?episode=${encodeURIComponent(String(episodeId))}`;
}

const upcomingProviderCache = new Map();

function providerLogoUrl(provider) {
  if (provider?.logo_path) {
    return `https://image.tmdb.org/t/p/w92${provider.logo_path}`;
  }
  return provider?.absolute_logo_url || "";
}

async function fetchUpcomingProviders(tmdbId) {
  const key = String(tmdbId || "");
  if (!key) return [];
  if (upcomingProviderCache.has(key)) return upcomingProviderCache.get(key);

  const request = fetch(
    `/.netlify/functions/getTmdbWatchProviders?tmdbId=${encodeURIComponent(key)}&country=GB`
  )
    .then(async (response) => {
      if (!response.ok) return [];
      const payload = await response.json();
      const providers = Array.isArray(payload?.flatrate) ? payload.flatrate : [];
      const seen = new Set();
      return providers
        .filter((provider) => {
          const providerKey = String(provider?.provider_id || provider?.provider_name || "");
          if (!providerKey || seen.has(providerKey)) return false;
          seen.add(providerKey);
          return true;
        })
        .slice(0, 2);
    })
    .catch(() => []);

  upcomingProviderCache.set(key, request);
  const providers = await request;
  upcomingProviderCache.set(key, providers);
  return providers;
}

function UpcomingProviderBadge({ show }) {
  const [providers, setProviders] = useState([]);

  useEffect(() => {
    let active = true;
    if (!show?.tmdb_id) {
      setProviders([]);
      return () => {
        active = false;
      };
    }

    fetchUpcomingProviders(show.tmdb_id).then((items) => {
      if (active) setProviders(items || []);
    });

    return () => {
      active = false;
    };
  }, [show?.tmdb_id]);

  if (!providers.length) return null;

  return (
    <span className="upcoming-provider-row" aria-label="Where to watch">
      <span className="upcoming-provider-prefix">Watch</span>
      {providers.map((provider) => {
        const name = provider?.provider_name || "Streaming service";
        const logo = providerLogoUrl(provider);
        return (
          <span
            className="upcoming-provider"
            key={provider?.provider_id || name}
            title={name}
          >
            {logo ? <img src={logo} alt="" loading="lazy" /> : null}
            <span>{name}</span>
          </span>
        );
      })}
    </span>
  );
}

function chunkArray(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

function normalizeEpisode(ep) {
  const seasonNumber = Number(ep.season_number ?? ep.seasonNumber ?? 0);
  const episodeNumber = Number(ep.episode_number ?? ep.episodeNumber ?? 0);

  return {
    id: ep.id,
    show_id: ep.show_id,
    seasonNumber,
    episodeNumber,
    name: ep.name || `Episode ${episodeNumber || ""}`.trim(),
    aired: normalizeDateOnly(ep.aired_date || ep.aired || ep.air_date),
    runtime_minutes: Number(ep.runtime_minutes || 0),
  };
}

async function fetchSavedShowLibrary(userId) {
  const allRows = [];
  const pageSize = 1000;
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from("my_show_library_flat")
      .select(`
        id,
        user_id,
        show_id,
        watch_status,
        archived_at,
        added_at,
        created_at,
        tvdb_id,
        tmdb_id,
        name,
        overview,
        status,
        poster_url,
        backdrop_url,
        first_aired,
        next_aired,
        watched_main_count,
        total_main_episodes,
        watched_minutes
      `)
      .eq("user_id", userId)
      .range(from, from + pageSize - 1);

    if (error) throw error;

    const rows = data || [];
    allRows.push(...rows);

    if (rows.length < pageSize) break;
    from += pageSize;
  }

  return allRows;
}

async function fetchEpisodesForShowIds(showIds) {
  if (!showIds.length) return [];

  const allEpisodes = [];
  const pageSize = 1000;

  for (const batch of chunkArray(showIds, 40)) {
    let from = 0;
    let done = false;

    while (!done) {
      const { data, error } = await supabase
        .from("episodes")
        .select("id, show_id, season_number, episode_number, name, aired_date, runtime_minutes")
        .in("show_id", batch)
        .gt("season_number", 0)
        .gt("episode_number", 0)
        .order("show_id", { ascending: true })
        .order("season_number", { ascending: true })
        .order("episode_number", { ascending: true })
        .range(from, from + pageSize - 1);

      if (error) throw error;
      const rows = data || [];
      allEpisodes.push(...rows);
      done = rows.length < pageSize;
      from += pageSize;
    }
  }

  return allEpisodes;
}

async function fetchWatchedEpisodeRowsForShowIds(userId, showIds) {
  if (!userId || !showIds.length) return [];

  const allRows = [];
  const pageSize = 1000;

  for (const batch of chunkArray(showIds, 40)) {
    let from = 0;
    let done = false;

    while (!done) {
      const { data, error } = await supabase
        .rpc("get_watched_episode_rows_for_shows", {
          p_show_ids: batch,
        })
        .range(from, from + pageSize - 1);

      if (error) throw error;
      const rows = data || [];
      allRows.push(
        ...rows.map((row) => ({
          episode_id: row.episode_id,
          watched_at: row.watched_at,
        }))
      );
      done = rows.length < pageSize;
      from += pageSize;
    }
  }

  return allRows;
}

async function fetchUpcomingEpisodesForUser(userId) {
  if (!userId) return [];

  const today = normalizeDateOnly(new Date());
  const through = new Date();
  through.setDate(through.getDate() + 8);
  const toDate = normalizeDateOnly(through);

  const { data, error } = await supabase.rpc("get_my_eligible_upcoming_episodes", {
    p_from_date: today,
    p_to_date: toDate,
  });

  if (error) throw error;
  return data || [];
}

async function fetchWatchedEpisodeRowsForEpisodeIds(userId, episodeIds) {
  if (!userId || !episodeIds.length) return [];

  const rows = [];

  for (const batch of chunkArray(episodeIds, 200)) {
    const { data, error } = await supabase
      .from("watched_episodes")
      .select("episode_id, watched_at")
      .eq("user_id", userId)
      .in("episode_id", batch);

    if (error) throw error;
    rows.push(...(data || []));
  }

  return rows;
}

async function fetchTrendingShows() {
  const response = await fetch("/.netlify/functions/getTrendingShows");
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.message || "Failed to load trending shows");
  return (payload?.shows || []).filter((show) => show?.tmdb_id || show?.tvdb_id);
}

async function fetchPremieringSoonShows() {
  const response = await fetch("/.netlify/functions/getPremieringSoon");
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.message || "Failed to load premiering soon shows");

  return (payload?.shows || payload?.items || []).filter((show) => {
    const date =
      normalizeDateOnly(show?.first_air_date) ||
      normalizeDateOnly(show?.firstAired) ||
      normalizeDateOnly(show?.premiere_date) ||
      normalizeDateOnly(show?.aired_date);
    return date && isDateWithinNextDays(date, 10);
  });
}

async function fetchLatestNews() {
  try {
    const { data, error } = await supabase
      .from("creator_posts")
      .select("id, title, image_url, source_name, source_url, related_show_id, created_at")
      .eq("is_auto_news", true)
      .eq("visibility", "public")
      .order("created_at", { ascending: false })
      .limit(3);

    if (error) throw error;
    return data || [];
  } catch (error) {
    console.warn("Dashboard news fetch failed:", error);
    return [];
  }
}

async function fetchForYouRecommendations() {
  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;

    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) return [];

    const response = await fetch("/.netlify/functions/for-you-recommendations", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload?.error || "Could not load recommendations.");
    }

    return Array.isArray(payload?.recommendations)
      ? payload.recommendations
      : [];
  } catch (error) {
    console.warn("Dashboard For You fetch failed:", error);
    return [];
  }
}

async function fetchHiddenGems() {
  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;

    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) return [];

    const response = await fetch("/.netlify/functions/hidden-gems", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload?.error || "Could not load Hidden Gems.");
    }

    return Array.isArray(payload?.recommendations)
      ? payload.recommendations
      : [];
  } catch (error) {
    console.warn("Dashboard Hidden Gems fetch failed:", error);
    return [];
  }
}

async function fetchFriendPicks(userId) {
  if (!userId) return [];

  try {
    const { data: followRows, error: followsError } = await supabase
      .from("user_follows")
      .select("following_id")
      .eq("follower_id", userId);

    if (followsError) throw followsError;

    const followingIds = (followRows || [])
      .map((row) => row.following_id)
      .filter(Boolean);

    if (!followingIds.length) return [];

    const { data: ratingRows, error: ratingsError } = await supabase
      .from("burgr_ratings")
      .select("user_id, show_id, rating, updated_at")
      .in("user_id", followingIds)
      .gte("rating", 70)
      .order("updated_at", { ascending: false })
      .limit(100);

    if (ratingsError) throw ratingsError;

    const grouped = new Map();
    (ratingRows || []).forEach((row) => {
      const key = String(row.show_id || "");
      if (!key) return;
      const current = grouped.get(key) || {
        show_id: row.show_id,
        total: 0,
        count: 0,
        latest: 0,
      };
      current.total += Number(row.rating || 0);
      current.count += 1;
      current.latest = Math.max(
        current.latest,
        new Date(row.updated_at || 0).getTime() || 0
      );
      grouped.set(key, current);
    });

    const candidates = Array.from(grouped.values())
      .map((item) => ({
        ...item,
        average: Math.round(item.total / Math.max(1, item.count)),
      }))
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        if (b.average !== a.average) return b.average - a.average;
        return b.latest - a.latest;
      })
      .slice(0, 12);

    if (!candidates.length) return [];

    const { data: shows, error: showsError } = await supabase
      .from("shows")
      .select("id, tvdb_id, tmdb_id, name, poster_url, first_aired")
      .in("id", candidates.map((item) => item.show_id));

    if (showsError) throw showsError;

    const showMap = new Map((shows || []).map((show) => [String(show.id), show]));

    return candidates
      .map((item) => {
        const show = showMap.get(String(item.show_id));
        if (!show) return null;
        return {
          ...show,
          friend_rating: item.average,
          friend_rating_count: item.count,
        };
      })
      .filter(Boolean);
  } catch (error) {
    console.warn("Dashboard friend picks fetch failed:", error);
    return [];
  }
}

async function fetchDatabaseShowMatches(externalShows) {
  const tmdbIds = Array.from(
    new Set(
      (externalShows || [])
        .map((show) => show?.tmdb_id || show?.id)
        .filter(Boolean)
        .map(String)
    )
  );
  const tvdbIds = Array.from(
    new Set((externalShows || []).map((show) => show?.tvdb_id).filter(Boolean).map(String))
  );

  const queries = [];

  if (tmdbIds.length) {
    queries.push(
      supabase
        .from("shows")
        .select("id, tvdb_id, tmdb_id, name, poster_url")
        .in("tmdb_id", tmdbIds)
    );
  }

  if (tvdbIds.length) {
    queries.push(
      supabase
        .from("shows")
        .select("id, tvdb_id, tmdb_id, name, poster_url")
        .in("tvdb_id", tvdbIds)
    );
  }

  if (!queries.length) return [];

  const results = await Promise.all(queries);
  const rows = [];

  results.forEach(({ data, error }) => {
    if (error) throw error;
    rows.push(...(data || []));
  });

  return Array.from(
    new Map(rows.filter((show) => show?.id).map((show) => [String(show.id), show])).values()
  );
}

function getExternalShowLink(show, savedShows, databaseShows) {
  if (!show) return null;

  const source = String(show.source || "").trim().toLowerCase();
  const tmdbId =
    show.tmdb_id || (source === "tmdb" ? show.id || null : null);
  const tvdbId =
    show.tvdb_id || (source === "tvdb" ? show.id || null : null);

  if (tmdbId) {
    const savedByTmdb = (savedShows || []).find(
      (item) => item.tmdb_id && String(item.tmdb_id) === String(tmdbId)
    );
    if (savedByTmdb) return `/my-shows/tmdb/${tmdbId}`;
  }

  if (tvdbId) {
    const savedByTvdb = (savedShows || []).find(
      (item) => item.tvdb_id && String(item.tvdb_id) === String(tvdbId)
    );
    if (savedByTvdb) return `/my-shows/${tvdbId}`;
  }

  if (tmdbId) {
    const dbByTmdb = (databaseShows || []).find(
      (item) => item.tmdb_id && String(item.tmdb_id) === String(tmdbId)
    );
    if (dbByTmdb) return `/show/tmdb/${tmdbId}`;
  }

  if (tvdbId) {
    const dbByTvdb = (databaseShows || []).find(
      (item) => item.tvdb_id && String(item.tvdb_id) === String(tvdbId)
    );
    if (dbByTvdb) return `/show/${tvdbId}`;
  }

  if (tmdbId) return `/show/tmdb/${tmdbId}`;
  if (tvdbId) return `/show/${tvdbId}`;
  return null;
}

function buildPersonalDashboard(
  savedShows,
  episodes,
  watchedEpisodeRows,
  watchedMinutesTotal = null
) {
  const watchedIds = new Set(
    (watchedEpisodeRows || []).map((row) => String(row.episode_id)).filter(Boolean)
  );
  const visibleShows = (savedShows || []).filter((show) => !isArchivedStatus(show.watch_status));
  const showsById = new Map(visibleShows.map((show) => [String(show.show_id), show]));

  // Specials (season 0) are excluded at query time and kept out here as a safety guard.
  const regularEpisodes = (episodes || [])
    .map(normalizeEpisode)
    .filter((episode) => episode.seasonNumber > 0 && episode.episodeNumber > 0)
    .sort((a, b) => {
      if (String(a.show_id) !== String(b.show_id)) {
        return String(a.show_id).localeCompare(String(b.show_id));
      }
      if (a.seasonNumber !== b.seasonNumber) return a.seasonNumber - b.seasonNumber;
      return a.episodeNumber - b.episodeNumber;
    });

  const episodesByShow = new Map();
  const regularEpisodeById = new Map();
  regularEpisodes.forEach((episode) => {
    const key = String(episode.show_id);
    if (!episodesByShow.has(key)) episodesByShow.set(key, []);
    episodesByShow.get(key).push(episode);
    regularEpisodeById.set(String(episode.id), episode);
  });

  const latestWatchedAtByShow = new Map();
  (watchedEpisodeRows || []).forEach((row) => {
    const episode = regularEpisodeById.get(String(row?.episode_id || ""));
    if (!episode) return;

    const timestamp = new Date(row?.watched_at || 0).getTime() || 0;
    const showKey = String(episode.show_id);
    if (timestamp > (latestWatchedAtByShow.get(showKey) || 0)) {
      latestWatchedAtByShow.set(showKey, timestamp);
    }
  });

  const todayKey = [
    new Date().getFullYear(),
    String(new Date().getMonth() + 1).padStart(2, "0"),
    String(new Date().getDate()).padStart(2, "0"),
  ].join("-");

  const progressByShow = new Map(
    visibleShows.map((show) => {
      const showKey = String(show.show_id);
      const showEpisodes = episodesByShow.get(showKey) || [];
      const airedEpisodes = showEpisodes.filter(
        (episode) => episode.aired && hasAired(episode.aired)
      );
      const watchedCount = airedEpisodes.filter((episode) =>
        watchedIds.has(String(episode.id))
      ).length;

      let lastWatchedIndex = -1;
      airedEpisodes.forEach((episode, index) => {
        if (watchedIds.has(String(episode.id))) {
          lastWatchedIndex = index;
        }
      });

      // Only count unwatched episodes from the user's current position onward.
      // This preserves the existing behaviour for users who intentionally
      // started a show at a later season.
      const relevantAiredEpisodes =
        lastWatchedIndex < 0 ? airedEpisodes : airedEpisodes.slice(lastWatchedIndex + 1);
      const unwatchedFromCurrentPosition = relevantAiredEpisodes.filter(
        (episode) => !watchedIds.has(String(episode.id))
      );
      const olderUnwatched = unwatchedFromCurrentPosition.filter(
        (episode) => normalizeDateOnly(episode.aired) < todayKey
      );
      const releasedToday = unwatchedFromCurrentPosition.filter(
        (episode) => normalizeDateOnly(episode.aired) === todayKey
      );
      const isNewToday = releasedToday.length > 0 && olderUnwatched.length === 0;
      const nextEpisode = isNewToday
        ? releasedToday[0]
        : unwatchedFromCurrentPosition[0] || null;

      return [
        showKey,
        {
          show,
          episode: nextEpisode,
          episodesBehind: unwatchedFromCurrentPosition.length,
          olderEpisodesBehind: olderUnwatched.length,
          releasedTodayCount: releasedToday.length,
          isNewToday,
          watchedCount,
          totalAired: airedEpisodes.length,
          lastWatchedAt: latestWatchedAtByShow.get(showKey) || 0,
          progress: airedEpisodes.length
            ? Math.round((watchedCount / airedEpisodes.length) * 100)
            : 0,
        },
      ];
    })
  );

  const catchUpCandidates = visibleShows
    .filter((show) => normalizeStatus(show.watch_status) === "watching")
    .map((show) => progressByShow.get(String(show.show_id)))
    .filter((item) => item?.episode && item.episodesBehind > 0)
    .sort((a, b) => {
      if (b.lastWatchedAt !== a.lastWatchedAt) return b.lastWatchedAt - a.lastWatchedAt;
      if (a.episodesBehind !== b.episodesBehind) return a.episodesBehind - b.episodesBehind;
      return b.progress - a.progress;
    });

  const newTodayCandidates = catchUpCandidates
    .filter((item) => item.isNewToday)
    .sort((a, b) => {
      if (b.lastWatchedAt !== a.lastWatchedAt) return b.lastWatchedAt - a.lastWatchedAt;
      if (a.episodesBehind !== b.episodesBehind) return a.episodesBehind - b.episodesBehind;
      return String(a.show?.show_name || "").localeCompare(String(b.show?.show_name || ""));
    });

  // A new episode released today from a show that was caught up yesterday wins.
  // Otherwise continue the show the user watched most recently.
  const upNext = newTodayCandidates[0] || catchUpCandidates[0] || null;
  const continueWatching = catchUpCandidates
    .filter(
      (item) =>
        !upNext || String(item.show?.show_id || "") !== String(upNext.show?.show_id || "")
    )
    .slice(0, 6);

  const airingThisWeek = regularEpisodes
    .filter((episode) => {
      const showKey = String(episode.show_id);
      if (!showsById.has(showKey)) return false;
      if (!episode.aired || !isDateWithinNextDays(episode.aired, 7)) return false;
      if (watchedIds.has(String(episode.id))) return false;

      const progress = progressByShow.get(showKey);
      if (!progress) return false;

      const episodeDate = normalizeDateOnly(episode.aired);

      // A release today is shown when the user was fully caught up before today.
      if (episodeDate === todayKey) {
        return progress.olderEpisodesBehind === 0;
      }

      // Future releases only show while the user is completely current.
      return episodeDate > todayKey && progress.episodesBehind === 0;
    })
    .sort((a, b) => {
      if (a.aired !== b.aired) return a.aired.localeCompare(b.aired);
      if (a.seasonNumber !== b.seasonNumber) return a.seasonNumber - b.seasonNumber;
      return a.episodeNumber - b.episodeNumber;
    })
    .map((episode) => ({ show: showsById.get(String(episode.show_id)), episode }));

  const recentlyAdded = [...visibleShows]
    .sort((a, b) => {
      const aTime = new Date(a.added_at || a.created_at || 0).getTime() || 0;
      const bTime = new Date(b.added_at || b.created_at || 0).getTime() || 0;
      return bTime - aTime;
    })
    .slice(0, 8);

  const watchedMinutes =
    watchedMinutesTotal == null
      ? regularEpisodes.reduce((total, episode) => {
          if (!watchedIds.has(String(episode.id))) return total;
          return total + Number(episode.runtime_minutes || 0);
        }, 0)
      : Number(watchedMinutesTotal || 0);

  return {
    totalShows: visibleShows.length,
    inProgressCount: visibleShows.filter(
      (show) => normalizeStatus(show.watch_status) === "watching"
    ).length,
    completedCount: visibleShows.filter(
      (show) => normalizeStatus(show.watch_status) === "completed"
    ).length,
    watchedMinutes,
    upNext,
    continueWatching,
    airingThisWeek,
    recentlyAdded,
  };
}

function SectionHeader({ title, to, linkLabel = "View all" }) {
  return (
    <div className="card-header dashboard-section-header">
      <h2>{title}</h2>
      {to ? (
        <Link to={to} className="dashboard-section-link">
          {linkLabel}
        </Link>
      ) : null}
    </div>
  );
}

function Poster({ src, alt, className }) {
  if (!src) return <div className={`${className} dashboard-poster-placeholder`}>?</div>;
  return <img src={src} alt={alt || ""} className={className} loading="lazy" decoding="async" />;
}

function ContinueWatchingCard({ item }) {
  const { show, episode, watchedCount, totalAired, progress, episodesBehind } = item;
  const behindLabel = episodesBehind
    ? `${episodesBehind} episode${episodesBehind === 1 ? "" : "s"} behind`
    : `${watchedCount} of ${totalAired} aired episodes watched`;

  return (
    <Link to={getSavedShowLink(show)} className="continue-card">
      <Poster src={show.poster_url} alt={show.show_name} className="continue-card-poster" />
      <div className="continue-card-copy">
        <div className="continue-card-heading">
          <strong>{show.show_name || "Unknown show"}</strong>
          {episodesBehind ? <span className="catch-up-count">{behindLabel}</span> : null}
        </div>
        <span className="catch-up-next-label">Next · {getDisplayEpisodeCode(episode)}</span>
        <span className="catch-up-episode-title">{getEpisodeDisplayName(episode)}</span>
        <div className="continue-progress" aria-label={`${progress}% watched`}>
          <span style={{ width: `${Math.max(3, progress)}%` }} />
        </div>
        {!episodesBehind ? <small>{behindLabel}</small> : null}
      </div>
    </Link>
  );
}

function DashboardEpisodeItem({ show, episode, episodes = [] }) {
  if (!show || !episode) return null;

  const releaseEpisodes = episodes.length ? episodes : [episode];
  const firstEpisode = releaseEpisodes[0];
  const lastEpisode = releaseEpisodes[releaseEpisodes.length - 1];
  const isBatchRelease = releaseEpisodes.length > 1;

  let releaseLabel = `${getDisplayEpisodeCode(firstEpisode)} · ${getEpisodeDisplayName(firstEpisode)}`;

  if (isBatchRelease) {
    const sameSeason = releaseEpisodes.every(
      (item) => item.seasonNumber === firstEpisode.seasonNumber
    );
    const rangeLabel = sameSeason
      ? `S${String(firstEpisode.seasonNumber).padStart(2, "0")}E${String(firstEpisode.episodeNumber).padStart(2, "0")}–E${String(lastEpisode.episodeNumber).padStart(2, "0")}`
      : `${getDisplayEpisodeCode(firstEpisode)}–${getDisplayEpisodeCode(lastEpisode)}`;

    releaseLabel = `${rangeLabel} · ${releaseEpisodes.length} episodes`;
  }

  return (
    <Link to={getSavedShowLink(show)} className="dashboard-list-item dashboard-episode-item">
      <Poster src={show.poster_url} alt="" className="dashboard-list-poster" />
      <div className="dashboard-list-copy">
        <strong>{show.show_name || "Unknown show"}</strong>
        <span>{releaseLabel}</span>
        <small>
          {isBatchRelease ? "Releases" : "Airs"} {formatDate(firstEpisode.aired)}
        </small>
        <UpcomingProviderBadge show={show} />
      </div>
      <span className="dashboard-list-chevron" aria-hidden="true">›</span>
    </Link>
  );
}

function RecentShowCard({ show }) {
  return (
    <Link to={getSavedShowLink(show)} className="recent-show-card">
      <Poster src={show.poster_url} alt={show.show_name} className="recent-show-poster" />
      <strong>{show.show_name || "Unknown show"}</strong>
    </Link>
  );
}

function ExternalShowCard({ show, savedShows, databaseShows, showPremiereDate = false }) {
  const linkTarget = getExternalShowLink(show, savedShows, databaseShows);
  const showName = show?.name || show?.title || "Unknown show";
  const imageSrc =
    show?.image ||
    show?.poster_url ||
    show?.posterUrl ||
    show?.image_url ||
    (show?.poster_path ? `https://image.tmdb.org/t/p/w500${show.poster_path}` : "");
  const premiereBadge = showPremiereDate ? formatPremiereBadge(show) : "";

  const content = (
    <>
      <div className="trending-card-poster-wrap">
        <Poster src={imageSrc} alt={showName} className="trending-card-image" />
        {premiereBadge ? <span className="premiere-date-badge">{premiereBadge}</span> : null}
      </div>
      {showPremiereDate ? <strong className="trending-card-title">{showName}</strong> : null}
    </>
  );

  if (!linkTarget) return <div className="trending-card">{content}</div>;
  return <Link to={linkTarget} className="trending-card">{content}</Link>;
}

function UpNextHero({ item }) {
  if (!item) return null;

  const { show, episode, watchedCount, totalAired, progress, isNewToday } = item;
  const backgroundImage = show.backdrop_url || show.poster_url || "";

  return (
    <Link
      to={getSavedEpisodeLink(show, episode)}
      className="up-next-hero"
      style={backgroundImage ? { backgroundImage: `url("${backgroundImage}")` } : undefined}
    >
      <div className="up-next-shade" />
      <div className="up-next-content">
        <span className="up-next-kicker">
          Up Next{isNewToday ? " · New today" : ""}
        </span>
        <h1>{show.show_name || "Unknown show"}</h1>
        <p>
          <strong>{getDisplayEpisodeCode(episode)}</strong>
          <span> · {getEpisodeDisplayName(episode)}</span>
        </p>
        <div className="up-next-progress" aria-label={`${progress}% watched`}>
          <span style={{ width: `${Math.max(3, progress)}%` }} />
        </div>
        <small>{watchedCount} of {totalAired} aired episodes watched</small>
        <span className="up-next-action">View episode <b aria-hidden="true">›</b></span>
      </div>
    </Link>
  );
}

function NewsCard({ story, featured = false, compact = false }) {
  const className = [
    "dashboard-news-card",
    featured ? "is-featured" : "",
    compact ? "is-compact" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const card = (
    <>
      {story.image_url ? (
        <img src={story.image_url} alt="" className="dashboard-news-image" loading="lazy" />
      ) : (
        <div className="dashboard-news-image dashboard-news-image-placeholder">TV</div>
      )}
      <div className="dashboard-news-copy">
        <span>{story.source_name || "TV News"}</span>
        <strong>{story.title || "Latest TV news"}</strong>
        {featured ? <em>Read story <b aria-hidden="true">›</b></em> : null}
      </div>
    </>
  );

  if (story.source_url) {
    return (
      <a
        href={story.source_url}
        target="_blank"
        rel="noreferrer"
        className={className}
      >
        {card}
      </a>
    );
  }

  if (story.related_show_id) {
    return (
      <Link to={`/show/${story.related_show_id}`} className={className}>
        {card}
      </Link>
    );
  }

  return <div className={className}>{card}</div>;
}

function ForYouCard({ show, onFeedback, onAdd, isAdding, savingFeedback }) {
  const href = show.tmdb_id
    ? `/show/tmdb/${show.tmdb_id}`
    : show.tvdb_id
      ? `/show/${show.tvdb_id}`
      : `/show/${show.show_id || show.id}`;

  return (
    <div className="for-you-card">
      <Link to={href} className="for-you-card-link">
        <div className="for-you-poster-wrap">
          <Poster src={show.poster_url} alt={show.name} className="for-you-poster" />
          <span className="for-you-score">{show.recommendation_score}%</span>
        </div>
        <strong>{show.name || "Unknown show"}</strong>
        <span className="for-you-reason">{show.reason || "Picked for your taste"}</span>
      </Link>
      <div className="for-you-actions">
        <button
          type="button"
          className="for-you-add"
          onClick={() => onAdd?.(show)}
          disabled={isAdding || savingFeedback}
        >
          {isAdding ? "Adding..." : "Add to My Shows"}
        </button>
        <div className="for-you-feedback-row">
          <button
            type="button"
            className="for-you-feedback"
            onClick={() => onFeedback?.(show, "more_like")}
            disabled={isAdding || savingFeedback}
            aria-label={`Recommend more shows like ${show.name || "this show"}`}
            title="More like this"
          >
            <svg className="for-you-feedback-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M7 10v12" />
              <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 3a3.13 3.13 0 0 1 3 2.88Z" />
            </svg>
          </button>
          <button
            type="button"
            className="for-you-feedback"
            onClick={() => onFeedback?.(show, "less_like")}
            disabled={isAdding || savingFeedback}
            aria-label={`Recommend fewer shows like ${show.name || "this show"}`}
            title="Less like this"
          >
            <svg className="for-you-feedback-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M17 14V2" />
              <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 21a3.13 3.13 0 0 1-3-2.88Z" />
            </svg>
          </button>
          <button
            type="button"
            className="for-you-feedback"
            onClick={() => onFeedback?.(show, "not_interested")}
            disabled={isAdding || savingFeedback}
            aria-label={`Not for me: don't recommend ${show.name || "this show"} again`}
            title="Not for me"
          >
            <svg className="for-you-feedback-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}

function FriendPickCard({ show }) {
  const href = show.tmdb_id
    ? `/show/tmdb/${show.tmdb_id}`
    : show.tvdb_id
      ? `/show/${show.tvdb_id}`
      : `/show/${show.id}`;

  return (
    <Link to={href} className="friend-pick-card">
      <Poster src={show.poster_url} alt={show.name} className="friend-pick-poster" />
      <strong>{show.name || "Unknown show"}</strong>
      <span>
        {show.friend_rating}% · {show.friend_rating_count} rating
        {show.friend_rating_count === 1 ? "" : "s"}
      </span>
    </Link>
  );
}

function StatCard({ label, value, to = null }) {
  const content = (
    <>
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
    </>
  );

  return to ? (
    <Link to={to} className="stat-card stat-card-link">{content}</Link>
  ) : (
    <div className="stat-card">{content}</div>
  );
}

export default function Dashboard() {
  const [dashboardView, setDashboardView] = useState(() => makeEmptyDashboardView());
  const [loading, setLoading] = useState(true);
  const [addingForYouId, setAddingForYouId] = useState("");
  const [savingFeedbackId, setSavingFeedbackId] = useState("");

  async function addRecommendationToMyShows(show) {
    const showId = String(show?.show_id || show?.id || "");
    if (!showId || addingForYouId) return;

    setAddingForYouId(showId);

    try {
      const savedShow = await addShowToUserList({
        ...show,
        id: show.show_id || show.id,
        first_air_date: show.first_aired || show.first_air_date || null,
      });

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user?.id && savedShow?.id) {
        const { error: feedbackError } = await supabase
          .from("recommendation_feedback")
          .upsert(
            {
              user_id: user.id,
              show_id: savedShow.id,
              feedback_type: "added",
              updated_at: new Date().toISOString(),
            },
            { onConflict: "user_id,show_id" }
          );
        if (feedbackError) {
          console.warn("Could not record For You add feedback:", feedbackError);
        }
      }

      setDashboardView((current) => {
        const next = {
          ...current,
          forYou: (current.forYou || []).filter(
            (item) => String(item.show_id || item.id) !== showId
          ),
          hiddenGems: (current.hiddenGems || []).filter(
            (item) => String(item.show_id || item.id) !== showId
          ),
          savedShows: savedShow
            ? [
                ...(current.savedShows || []),
                {
                  id: savedShow.id,
                  show_id: savedShow.id,
                  show_name: savedShow.name || show.name,
                  poster_url: savedShow.poster_url || show.poster_url,
                  backdrop_url: savedShow.backdrop_url || show.backdrop_url,
                  first_aired: savedShow.first_aired || show.first_aired,
                  status: savedShow.status || show.status,
                  tvdb_id: savedShow.tvdb_id || show.tvdb_id,
                  tmdb_id: savedShow.tmdb_id || show.tmdb_id,
                  watch_status: "watchlist",
                },
              ]
            : current.savedShows,
          stats: {
            ...current.stats,
            totalShows: Number(current.stats?.totalShows || 0) + 1,
          },
        };

        if (user?.id) {
          writeDashboardCache(user.id, next);
        }

        return next;
      });
    } catch (error) {
      console.warn("Failed adding For You recommendation:", error);
    } finally {
      setAddingForYouId("");
    }
  }

  async function saveRecommendationFeedback(show, feedbackType) {
    const showId = String(show?.show_id || show?.id || "");
    if (!showId || savingFeedbackId) return;

    setSavingFeedbackId(showId);
    const previousForYou = dashboardView.forYou || [];
    const previousHiddenGems = dashboardView.hiddenGems || [];
    const removeNow =
      feedbackType === "not_interested" || feedbackType === "less_like";

    if (removeNow) {
      setDashboardView((current) => ({
        ...current,
        forYou: (current.forYou || []).filter(
          (item) => String(item.show_id || item.id) !== showId
        ),
        hiddenGems: (current.hiddenGems || []).filter(
          (item) => String(item.show_id || item.id) !== showId
        ),
      }));
    }

    try {
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError) throw userError;
      if (!user?.id) throw new Error("You must be logged in.");

      const { error } = await supabase
        .from("recommendation_feedback")
        .upsert(
          {
            user_id: user.id,
            show_id: showId,
            feedback_type: feedbackType,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id,show_id" }
        );

      if (error) throw error;

      const [refreshedForYou, refreshedHiddenGems] = await Promise.all([
        fetchForYouRecommendations(),
        fetchHiddenGems(),
      ]);
      setDashboardView((current) => {
        const next = {
          ...current,
          forYou: refreshedForYou,
          hiddenGems: refreshedHiddenGems,
        };
        writeDashboardCache(user.id, next);
        return next;
      });
    } catch (error) {
      console.warn("Failed saving recommendation feedback:", error);
      if (removeNow) {
        setDashboardView((current) => ({
          ...current,
          forYou: previousForYou,
          hiddenGems: previousHiddenGems,
        }));
      }
    } finally {
      setSavingFeedbackId("");
    }
  }

  useEffect(() => {
    let cancelled = false;

    async function loadDashboard() {
      let hadCache = false;

      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        const user = session?.user || null;
        const cached = readDashboardCache(user?.id || null);

        if (cached) {
          hadCache = true;
          if (!cancelled) {
            setDashboardView(cached);
            setLoading(false);
          }
        } else if (!cancelled) {
          setDashboardView(makeEmptyDashboardView());
          setLoading(true);
        }

        if (!user) {
          const [trending, premieringSoon, newsStories] = await Promise.all([
            fetchTrendingShows().catch(() => []),
            fetchPremieringSoonShows().catch(() => []),
            fetchLatestNews(),
          ]);
          const databaseShows = await fetchDatabaseShowMatches([
            ...trending,
            ...premieringSoon,
          ]).catch(() => []);

          const publicView = {
            ...makeEmptyDashboardView(),
            databaseShows,
            trendingShows: trending,
            premieringSoonShows: premieringSoon,
            newsStories,
          };

          writeDashboardCache(null, publicView);
          if (!cancelled) setDashboardView(publicView);
          return;
        }

        const showRows = await fetchSavedShowLibrary(user.id);

        const normalizedShows = (showRows || []).map((row) => ({
          id: row.id,
          user_id: row.user_id,
          show_id: row.show_id,
          watch_status: resolveLibraryWatchStatus(
            user.id, row.watch_status || "watching",
            row.watched_main_count, row.total_main_episodes
          ),
          archived_at: row.archived_at || null,
          added_at: row.added_at || null,
          created_at: row.created_at || null,
          tvdb_id: row.tvdb_id || null,
          tmdb_id: row.tmdb_id || null,
          show_name: row.name || "Unknown title",
          status: row.status || null,
          poster_url: row.poster_url || null,
          backdrop_url: row.backdrop_url || null,
          first_aired: row.first_aired || null,
          next_aired: row.next_aired || null,
          watched_minutes: Number(row.watched_minutes || 0),
        }));

        const showIds = normalizedShows
          .filter((show) => !isArchivedStatus(show.watch_status))
          .map((show) => show.show_id)
          .filter(Boolean);

        const watchingShowIds = normalizedShows
          .filter(
            (show) =>
              !isArchivedStatus(show.watch_status) &&
              normalizeStatus(show.watch_status) === "watching"
          )
          .map((show) => show.show_id)
          .filter(Boolean);

        const [
          watchingWatchedRows,
          watchingEpisodes,
          upcomingEpisodes,
          trending,
          premieringSoon,
          newsStories,
          friendPicks,
          forYou,
          hiddenGems,
        ] = await Promise.all([
          watchingShowIds.length
            ? fetchWatchedEpisodeRowsForShowIds(user.id, watchingShowIds)
            : Promise.resolve([]),
          watchingShowIds.length
            ? fetchEpisodesForShowIds(watchingShowIds)
            : Promise.resolve([]),
          fetchUpcomingEpisodesForUser(user.id),
          fetchTrendingShows().catch(() => []),
          fetchPremieringSoonShows().catch(() => []),
          fetchLatestNews(),
          fetchFriendPicks(user.id),
          fetchForYouRecommendations(),
          fetchHiddenGems(),
        ]);

        const upcomingWatchedRows = upcomingEpisodes.length
          ? await fetchWatchedEpisodeRowsForEpisodeIds(
              user.id,
              upcomingEpisodes.map((episode) => episode.id).filter(Boolean)
            )
          : [];

        const episodeMap = new Map();
        [...watchingEpisodes, ...upcomingEpisodes].forEach((episode) => {
          if (episode?.id) episodeMap.set(String(episode.id), episode);
        });
        const allEpisodes = Array.from(episodeMap.values());

        const watchedMap = new Map();
        [...watchingWatchedRows, ...upcomingWatchedRows].forEach((row) => {
          if (row?.episode_id) watchedMap.set(String(row.episode_id), row);
        });
        const watchedRows = Array.from(watchedMap.values());

        const watchedMinutesTotal = normalizedShows.reduce(
          (total, show) => total + Number(show.watched_minutes || 0),
          0
        );

        const databaseShows = await fetchDatabaseShowMatches([
          ...trending,
          ...premieringSoon,
        ]).catch(() => []);

        const freshView = {
          isSignedIn: true,
          savedShows: normalizedShows.map((show) => ({
            show_id: show.show_id,
            tvdb_id: show.tvdb_id,
            tmdb_id: show.tmdb_id,
            show_name: show.show_name,
            poster_url: show.poster_url,
            backdrop_url: show.backdrop_url,
            watch_status: show.watch_status,
          })),
          databaseShows,
          trendingShows: trending,
          premieringSoonShows: premieringSoon,
          newsStories,
          forYou,
          hiddenGems,
          friendPicks: friendPicks.filter(
            (pick) => !showIds.some((showId) => String(showId) === String(pick.id))
          ),
          stats: buildPersonalDashboard(
            normalizedShows,
            allEpisodes,
            watchedRows,
            watchedMinutesTotal
          ),
        };

        writeDashboardCache(user.id, freshView);
        if (!cancelled) setDashboardView(freshView);
      } catch (error) {
        console.error("Error loading dashboard:", error);
        if (!cancelled && !hadCache) setDashboardView(makeEmptyDashboardView());
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadDashboard();
    return () => {
      cancelled = true;
    };
  }, []);

  const savedShows = dashboardView.savedShows || [];
  const databaseShows = dashboardView.databaseShows || [];
  const trendingShows = dashboardView.trendingShows || [];
  const premieringSoonShows = dashboardView.premieringSoonShows || [];
  const newsStories = dashboardView.newsStories || [];
  const friendPicks = dashboardView.friendPicks || [];
  const forYou = dashboardView.forYou || [];
  const hiddenGems = dashboardView.hiddenGems || [];
  // Hide anything already suggested above or in My Shows, including cached
  // duplicates. Keep filling the carousel from the larger discovery pool.
  const excludedRecommendationIds = new Set(
    [...forYou, ...savedShows]
      .map((show) => String(show?.show_id || show?.id || ""))
      .filter(Boolean)
  );
  const visibleHiddenGems = hiddenGems.filter((show) => {
    const id = String(show?.show_id || show?.id || "");
    if (!id || excludedRecommendationIds.has(id)) return false;
    excludedRecommendationIds.add(id);
    return true;
  }).slice(0, 12);
  const data = dashboardView.stats || makeEmptyDashboardView().stats;
  const upNext = data.upNext || data.continueWatching?.[0] || null;
  const continueWatching = data.upNext
    ? data.continueWatching || []
    : (data.continueWatching || []).slice(1);
  const upcomingGroups = groupUpcomingByDay(data.airingThisWeek || []);

  if (loading) {
    return (
      <div className="page dashboard-page">
        <p className="dashboard-loading-copy">Loading your BURGRS home...</p>
      </div>
    );
  }

  return (
    <div className="page dashboard-page">
      <form action="/search" method="get" className="dashboard-home-search">
        <span aria-hidden="true">⌕</span>
        <input
          type="search"
          name="q"
          placeholder="Search shows, actors, creators..."
          aria-label="Search BURGRS"
        />
        <button type="submit">Search</button>
      </form>

      {dashboardView.isSignedIn && upNext ? (
        <section className="dashboard-personal-section dashboard-up-next-section">
          <UpNextHero item={upNext} />
        </section>
      ) : null}

      {dashboardView.isSignedIn && continueWatching.length > 0 ? (
        <section className="dashboard-personal-section dashboard-continue-section">
          <SectionHeader title="Catch Up" to="/my-shows" />
          <div className="continue-row">
            {continueWatching.map((item) => (
              <ContinueWatchingCard key={`continue-${item.show.show_id}`} item={item} />
            ))}
          </div>
        </section>
      ) : dashboardView.isSignedIn && !upNext ? (
        <section className="dashboard-personal-section dashboard-continue-section">
          <SectionHeader title="Catch Up" to="/my-shows" />
          <div className="dashboard-empty-card is-positive">
            <span className="dashboard-empty-icon" aria-hidden="true">✓</span>
            <div>
              <strong>You’re all caught up</strong>
              <p>No aired episodes are waiting for you.</p>
            </div>
          </div>
        </section>
      ) : null}

      {dashboardView.isSignedIn ? (
        <section className="dashboard-personal-section dashboard-this-week-section">
          <SectionHeader title="Upcoming This Week" to="/calendar" linkLabel="Calendar" />
          {upcomingGroups.length > 0 ? (
            <div className="dashboard-week-groups">
              {upcomingGroups.map((group) => (
                <div
                  key={group.key}
                  className={`dashboard-day-group${group.isToday ? " is-today" : ""}`}
                >
                  <h3>{group.isToday ? "NEW TODAY" : group.label}</h3>
                  <div className="dashboard-list dashboard-upcoming-list">
                    {group.items.map(({ show, episode, episodes }) => (
                      <DashboardEpisodeItem
                        key={`${show.show_id}-${group.key}-week`}
                        show={show}
                        episode={episode}
                        episodes={episodes}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="dashboard-empty-card">
              <span className="dashboard-empty-icon" aria-hidden="true">◷</span>
              <div>
                <strong>Nothing coming up this week</strong>
                <p>No new episodes from shows you’re caught up on are scheduled this week.</p>
              </div>
            </div>
          )}
        </section>
      ) : null}

      {newsStories.length > 0 ? (
        <section className="dashboard-personal-section dashboard-news-section">
          <SectionHeader title="TV News" to="/following" linkLabel="View feed" />
          <div className="dashboard-news-layout">
            <NewsCard story={newsStories[0]} featured />
            {newsStories.length > 1 ? (
              <div className="dashboard-news-side">
                {newsStories.slice(1, 3).map((story) => (
                  <NewsCard key={story.id} story={story} compact />
                ))}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {dashboardView.isSignedIn && forYou.length > 0 ? (
        <section className="dashboard-personal-section dashboard-for-you-section">
          <SectionHeader title="For You" />
          <p className="dashboard-for-you-subtitle">
            Personalised from your ratings, Rank'd list and people with similar taste.
          </p>
          <div className="for-you-row">
            {forYou.map((show) => (
              <ForYouCard
                key={`for-you-${show.show_id}`}
                show={show}
                onFeedback={saveRecommendationFeedback}
                onAdd={addRecommendationToMyShows}
                isAdding={addingForYouId === String(show.show_id || show.id || "")}
                savingFeedback={savingFeedbackId === String(show.show_id || show.id || "")}
              />
            ))}
          </div>
        </section>
      ) : null}

      {dashboardView.isSignedIn && visibleHiddenGems.length > 0 ? (
        <section className="dashboard-personal-section dashboard-hidden-gems-section">
          <SectionHeader title="Hidden Gems" />
          <p className="dashboard-for-you-subtitle">
            Highly rated, less obvious picks tuned to your taste.
          </p>
          <div className="for-you-row">
            {visibleHiddenGems.map((show) => (
              <ForYouCard
                key={`hidden-gem-${show.show_id}`}
                show={show}
                onFeedback={saveRecommendationFeedback}
                onAdd={addRecommendationToMyShows}
                isAdding={addingForYouId === String(show.show_id || show.id || "")}
                savingFeedback={savingFeedbackId === String(show.show_id || show.id || "")}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section className="trending-section dashboard-discovery-section">
        <SectionHeader title="Trending Shows" />
        {trendingShows.length === 0 ? (
          <p className="empty-state">No trending shows available right now.</p>
        ) : (
          <div className="trending-row">
            {trendingShows.map((show) => (
              <ExternalShowCard
                key={`trending-${show.tmdb_id || show.tvdb_id || show.id}`}
                show={show}
                savedShows={savedShows}
                databaseShows={databaseShows}
              />
            ))}
          </div>
        )}
      </section>

      <section className="trending-section dashboard-discovery-section">
        <SectionHeader title="Premiering This Week" />
        {premieringSoonShows.length === 0 ? (
          <p className="empty-state">No new shows premiering soon.</p>
        ) : (
          <div className="trending-row">
            {premieringSoonShows.map((show) => (
              <ExternalShowCard
                key={`premiering-${show.tmdb_id || show.tvdb_id || show.id}`}
                show={show}
                savedShows={savedShows}
                databaseShows={databaseShows}
                showPremiereDate
              />
            ))}
          </div>
        )}
      </section>

      {dashboardView.isSignedIn && friendPicks.length > 0 ? (
        <section className="dashboard-personal-section dashboard-friend-picks-section">
          <SectionHeader title="Popular With People You Follow" to="/following" />
          <div className="friend-picks-row">
            {friendPicks.map((show) => (
              <FriendPickCard key={`friend-pick-${show.id}`} show={show} />
            ))}
          </div>
        </section>
      ) : null}

      {dashboardView.isSignedIn ? (
        <section className="dashboard-personal-section dashboard-stats-section dashboard-stats-bottom">
          <SectionHeader title="Your Stats" />
          <div className="stats-scroll-row">
            <div className="stats-grid">
              <StatCard label="Total Shows" value={data.totalShows} to="/my-shows" />
              <StatCard label="In Progress" value={data.inProgressCount} />
              <StatCard label="Completed" value={data.completedCount} />
              <StatCard label="Time Watched" value={formatMinutes(data.watchedMinutes)} />
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}