// TRMNL Serverless transform (Node 20) for Spawtz tag rugby fixtures.
//
// Configure one team per line in the "Teams" custom field as:
//   <venueId>, <Team Name>
// The current league for each team is discovered automatically: we list the
// venue's leagues, fetch each league's fixtures and keep the leagues the team
// appears in, preferring the one with the soonest upcoming match.
//
// run(input, deps) — TRMNL calls run(input); tests pass deps to swap out
// fetch, the clock and the timezone.

var SPAWTZ_HOST = "https://tagrugby.spawtz.com";
var FEED_PATH = "/External/Fixtures/Feed.aspx";
var DEFAULT_TZ = "Europe/Dublin";
var REQUEST_TIMEOUT_MS = 3500;
var MAX_CONCURRENCY = 8;
// Spawtz only publishes fixtures a week or so ahead. A team that played
// within this window with nothing scheduled is "tbc", not "finished".
var TBC_WINDOW_MS = 14 * 86400000;

// ---------------------------------------------------------------------------
// XML (Spawtz feeds are flat attribute-only elements, so a regex parser is
// enough and keeps this file dependency-free for the Serverless runtime.)

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|quot|amp|apos|lt|gt);/gi, function (m, e) {
    var k = e.toLowerCase();
    if (k === "quot") return '"';
    if (k === "amp") return "&";
    if (k === "apos") return "'";
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k[1] === "x") return String.fromCodePoint(parseInt(k.slice(2), 16));
    return String.fromCodePoint(parseInt(k.slice(1), 10));
  });
}

function parseAttrs(str) {
  var attrs = {};
  var re = /([\w:-]+)\s*=\s*"([^"]*)"/g;
  var m;
  while ((m = re.exec(str))) attrs[m[1]] = decodeEntities(m[2]);
  return attrs;
}

// Attributes of every <tag ...> element (self-closing or not).
function elements(xml, tag) {
  var re = new RegExp("<" + tag + "(\\s[^>]*?)?\\s*/?>", "g");
  var out = [];
  var m;
  while ((m = re.exec(xml))) out.push(parseAttrs(m[1] || ""));
  return out;
}

function feedError(xml) {
  var m = /^\s*<Error\b[^>]*message="([^"]*)"/.exec(xml);
  return m ? decodeEntities(m[1]) : null;
}

// ---------------------------------------------------------------------------
// Time. Spawtz gives local wall-clock times ("dd/mm/yyyy HH:mm") with no
// offset; the Serverless runtime runs in UTC, so convert explicitly.

function tzOffsetMs(epoch, tz) {
  var parts = {};
  new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit"
  }).formatToParts(new Date(epoch)).forEach(function (p) { parts[p.type] = p.value; });
  var asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(epoch / 1000) * 1000;
}

function parseSpawtzDate(str, tz) {
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(str || "");
  if (!m) return null;
  var wall = Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0));
  var t = wall - tzOffsetMs(wall, tz);
  var off2 = tzOffsetMs(t, tz);
  return wall - off2; // second pass handles DST boundaries
}

function fmt(epoch, tz, opts) {
  return new Intl.DateTimeFormat("en-GB", Object.assign({ timeZone: tz }, opts)).format(new Date(epoch));
}

// Calendar day number in the given timezone.
function dayNumber(epoch, tz) {
  return Math.floor((epoch + tzOffsetMs(epoch, tz)) / 86400000);
}

function relativeDay(epoch, now, tz) {
  var diff = dayNumber(epoch, tz) - dayNumber(now, tz);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff > 1 && diff < 7) return "In " + diff + " days";
  if (diff === -1) return "Yesterday";
  if (diff < -1) return diff * -1 + " days ago";
  return "In " + diff + " days";
}

// ---------------------------------------------------------------------------
// Config

// Accepts any mix of commas, semicolons and newlines. A number (optionally
// written "Venue 3" / "Venue: 3") starts a venue; the names after it are
// teams at that venue until the next number:
//   "5, The Wookiees Strike Back, 3, Distillers, Distillery Dynamite"
//   "3: Distillers\n3: Distillery Dynamite"
function parseTeams(text) {
  if (Array.isArray(text)) text = text.join("\n");
  var out = [];
  var seen = {};
  var venueId = null;
  var venueHasTeam = true;

  function addTeam(name) {
    name = name.trim();
    if (!name) return;
    if (venueId === null) {
      out.push({ error: 'Team "' + name + '" has no venue before it (e.g. "3, ' + name + '")' });
      return;
    }
    venueHasTeam = true;
    var key = venueId + "|" + name.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    out.push({ venueId: venueId, team: name });
  }

  String(text || "")
    .split(/\r?\n/)
    .filter(function (line) { return line.trim()[0] !== "#"; })
    .join(",")
    .split(/[,;]/)
    .forEach(function (token) {
      var m = /^\s*(?:venue\s*:?\s*)?(\d+)\s*[:|]?\s*(.*)$/i.exec(token);
      if (m) {
        if (!venueHasTeam) out.push({ error: "Venue " + venueId + " has no team after it" });
        venueId = m[1];
        venueHasTeam = false;
        addTeam(m[2]);
      } else {
        addTeam(token);
      }
    });
  if (!venueHasTeam) out.push({ error: "Venue " + venueId + " has no team after it" });
  return out;
}

function sameTeam(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// Fetching

function feedUrl(params) {
  var q = Object.keys(params).map(function (k) { return k + "=" + encodeURIComponent(params[k]); }).join("&");
  return SPAWTZ_HOST + FEED_PATH + "?" + q;
}

function makeClient(fetchFn) {
  var cache = {};
  var active = 0;
  var queue = [];

  function limited(task) {
    return new Promise(function (resolve, reject) {
      queue.push(function () {
        active++;
        task().then(resolve, reject).finally(function () { active--; if (queue.length) queue.shift()(); });
      });
      if (active < MAX_CONCURRENCY) queue.shift()();
    });
  }

  function get(params) {
    var url = feedUrl(params);
    if (!cache[url]) {
      cache[url] = limited(function () {
        var opts = {};
        if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) opts.signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        return fetchFn(url, opts).then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status + " for " + params.Type);
          return res.text();
        }).then(function (xml) {
          var err = feedError(xml);
          if (err) throw new Error("Spawtz: " + err);
          return xml;
        });
      });
    }
    return cache[url];
  }

  return {
    leagues: function (venueId) {
      return get({ Type: "Leagues", VenueId: venueId }).then(function (xml) { return elements(xml, "Item"); });
    },
    fixtures: function (lg) {
      return get({ Type: "Fixtures", LeagueId: lg.LeagueId, SeasonId: lg.SeasonId, DivisionId: lg.DivisionId || 0 })
        .then(function (xml) { return elements(xml, "Fixture"); });
    },
    standings: function (lg) {
      return get({ Type: "Standings", LeagueId: lg.LeagueId, SeasonId: lg.SeasonId, DivisionId: lg.DivisionId || 0 })
        .then(function (xml) { return elements(xml, "Team"); });
    }
  };
}

// ---------------------------------------------------------------------------
// Match logic

// The team's fixtures in one league, with parsed times, sorted.
function teamFixtures(fixtures, team, tz) {
  return fixtures
    .filter(function (f) { return sameTeam(f.HomeTeam, team) || sameTeam(f.AwayTeam, team); })
    .map(function (f) {
      var start = parseSpawtzDate(f.DateTime, tz);
      var duration = (parseInt(f.Duration, 10) || 45) * 60000;
      return { f: f, start: start, end: start + duration };
    })
    .filter(function (x) { return x.start !== null && !isNaN(x.start); })
    .sort(function (a, b) { return a.start - b.start; });
}

function summarise(league, own, team, now) {
  var next = null, last = null, lastScored = null;
  for (var i = 0; i < own.length; i++) {
    if (own[i].end > now) { if (!next) next = own[i]; }
    else {
      last = own[i];
      if (own[i].f.HomeTeamScore !== "" && own[i].f.AwayTeamScore !== "") lastScored = own[i];
    }
  }
  return { league: league, own: own, next: next, last: last, lastScored: lastScored };
}

// Prefer the league with the soonest upcoming match; otherwise the one that
// played most recently.
function pickLeague(candidates) {
  var withNext = candidates.filter(function (c) { return c.next; });
  if (withNext.length) return withNext.sort(function (a, b) { return a.next.start - b.next.start; })[0];
  return candidates.slice().sort(function (a, b) {
    return b.own[b.own.length - 1].start - a.own[a.own.length - 1].start;
  })[0] || null;
}

function describeFixture(x, team, now, tz) {
  var f = x.f;
  var home = sameTeam(f.HomeTeam, team);
  return {
    opponent: home ? f.AwayTeam : f.HomeTeam,
    home: home,
    venue: f.VenueName || "",
    pitch: f.PlayingAreaName || "",
    day: fmt(x.start, tz, { weekday: "short" }),
    date: fmt(x.start, tz, { day: "numeric", month: "short" }),
    time: fmt(x.start, tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    relative: relativeDay(x.start, now, tz),
    live: x.start <= now && now < x.end,
    timestamp: Math.floor(x.start / 1000)
  };
}

function describeResult(x, team, tz) {
  var f = x.f;
  var home = sameTeam(f.HomeTeam, team);
  var us = parseInt(home ? f.HomeTeamScore : f.AwayTeamScore, 10);
  var them = parseInt(home ? f.AwayTeamScore : f.HomeTeamScore, 10);
  return {
    opponent: home ? f.AwayTeam : f.HomeTeam,
    home: home,
    score_for: us,
    score_against: them,
    result: us > them ? "W" : us < them ? "L" : "D",
    date: fmt(x.start, tz, { day: "numeric", month: "short" })
  };
}

async function resolveTeam(client, entry, now, tz) {
  var base = { team: entry.team, venue_id: entry.venueId };
  var leagues = await client.leagues(entry.venueId);

  var settled = await Promise.allSettled(leagues.map(function (lg) {
    return client.fixtures(lg).then(function (fx) { return { league: lg, fixtures: fx }; });
  }));

  var candidates = [];
  settled.forEach(function (s) {
    if (s.status !== "fulfilled") return;
    var own = teamFixtures(s.value.fixtures, entry.team, tz);
    if (own.length) candidates.push(summarise(s.value.league, own, entry.team, now));
  });

  var chosen = pickLeague(candidates);
  if (!chosen) {
    var failed = settled.filter(function (s) { return s.status === "rejected"; }).length;
    return Object.assign(base, {
      status: "not_found",
      message: "No current league found" + (failed ? " (" + failed + " league feeds failed)" : "")
    });
  }

  var lg = chosen.league;
  var f0 = chosen.own[0].f;
  var out = Object.assign(base, {
    status: chosen.next ? "upcoming"
      : now - chosen.own[chosen.own.length - 1].start < TBC_WINDOW_MS ? "tbc" : "finished",
    team: sameTeam(f0.HomeTeam, entry.team) ? f0.HomeTeam : f0.AwayTeam, // name as Spawtz spells it
    league: String(lg.LeagueName || "").trim(),
    division: String(lg.DivisionName || "").trim(),
    season: String(lg.SeasonName || "").trim(),
    venue: f0.VenueName || "",
    next: chosen.next ? describeFixture(chosen.next, entry.team, now, tz) : null,
    last: chosen.lastScored ? describeResult(chosen.lastScored, entry.team, tz) : null,
    position: null,
    played: null,
    points: null,
    team_count: null
  });

  try {
    var table = await client.standings(lg);
    var row = table.filter(function (t) { return sameTeam(t.Name, entry.team); })[0];
    if (row) {
      out.position = parseInt(row.Position, 10) || null;
      out.played = parseInt(row.Played, 10) || 0;
      out.points = parseFloat(row.Points) || 0;
      out.team_count = table.length;
    }
  } catch (e) { /* standings are optional */ }

  return out;
}

function customFields(input) {
  var t = input && input.trmnl;
  return (t && t.plugin_settings && t.plugin_settings.custom_fields_values) || {};
}

async function run(input, deps) {
  deps = deps || {};
  var fetchFn = deps.fetch || fetch;
  var now = deps.now != null ? deps.now : Date.now();
  var cf = customFields(input);
  var tz = deps.timeZone ||
    (input && input.trmnl && input.trmnl.user && input.trmnl.user.time_zone_iana) ||
    DEFAULT_TZ;

  var entries = parseTeams(cf.teams != null ? cf.teams : (input && input.teams));
  var client = makeClient(fetchFn);

  var teams = await Promise.all(entries.map(function (entry) {
    if (entry.error) return { team: "?", status: "error", message: entry.error };
    return resolveTeam(client, entry, now, tz).catch(function (e) {
      return { team: entry.team, venue_id: entry.venueId, status: "error", message: String(e && e.message || e) };
    });
  }));

  // Soonest match first; then awaiting fixtures; finished leagues; problems.
  var rank = { upcoming: 0, tbc: 1, finished: 2, not_found: 3, error: 4 };
  teams.sort(function (a, b) {
    if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
    if (a.next && b.next) return a.next.timestamp - b.next.timestamp;
    return 0;
  });

  return {
    teams: teams,
    team_count: teams.length,
    updated_at: fmt(now, tz, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    configured: entries.length > 0
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    run: run,
    elements: elements,
    parseTeams: parseTeams,
    parseSpawtzDate: parseSpawtzDate,
    relativeDay: relativeDay,
    feedUrl: feedUrl
  };
}
