// Offline tests: Spawtz responses come from test/fixtures (real snapshots
// taken 26 Nov 2026), and the clock is fixed per test.
// Run with: npm test
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { run, elements, parseTeams, parseSpawtzDate, relativeDay } = require("../src/transform.js");

const FIXTURES = path.join(__dirname, "fixtures");
const TZ = "Europe/Dublin";

// Maps a feed URL to test/fixtures/<Type>_<ids>.xml and records every call.
function fakeFetch(overrides = {}) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const q = new URL(url).searchParams;
    const type = q.get("Type");
    const name = type === "Leagues"
      ? `Leagues_${q.get("VenueId")}`
      : `${type}_${q.get("LeagueId")}_${q.get("SeasonId")}_${q.get("DivisionId")}`;
    if (overrides[name]) return overrides[name]();
    const file = path.join(FIXTURES, name + ".xml");
    const body = fs.existsSync(file)
      ? fs.readFileSync(file, "utf8")
      : '<Error message="Badly formed querystring item(s)">no fixture ' + name + "</Error>";
    return { ok: true, status: 200, text: async () => body };
  };
  fn.calls = calls;
  return fn;
}

const input = (teams) => ({ trmnl: { plugin_settings: { custom_fields_values: { teams } } } });
const at = (iso) => Date.parse(iso);

test("parses a single-fixture week (old transform skipped these)", () => {
  const xml = '<League Id="1"><Week Date="01/01/2026"><Fixture DateTime="01/01/2026 19:00" HomeTeam="A &amp; B" AwayTeam="Coup d&apos;&#201;Tag" /></Week></League>';
  const f = elements(xml, "Fixture");
  assert.equal(f.length, 1);
  assert.equal(f[0].HomeTeam, "A & B");
  assert.equal(f[0].AwayTeam, "Coup d'ÉTag");
});

test("parseTeams: one line per team, skipping blanks and comments", () => {
  assert.deepEqual(parseTeams("3, Distillers\n\n# comment\n 12 | Tag titans \n3: Chiefs"), [
    { venueId: "3", team: "Distillers" },
    { venueId: "12", team: "Tag titans" },
    { venueId: "3", team: "Chiefs" },
  ]);
});

test("parseTeams: a venue number applies to every team after it", () => {
  const expected = [
    { venueId: "5", team: "The Wookiees Strike Back" },
    { venueId: "3", team: "Distillers" },
    { venueId: "3", team: "Distillery Dynamite" },
  ];
  assert.deepEqual(parseTeams("5,The Wookiees Strike Back,3, Distillers, Distillery Dynamite"), expected);
  assert.deepEqual(parseTeams("Venue 5, The Wookiees Strike Back\nVenue: 3, Distillers\nDistillery Dynamite"), expected);
  assert.deepEqual(parseTeams("5\nThe Wookiees Strike Back\n3\nDistillers; Distillery Dynamite\n3, distillers"), expected);
});

test("parseTeams: reports teams with no venue and venues with no team", () => {
  assert.deepEqual(parseTeams("Distillers, 3, Chiefs, 7"), [
    { error: 'Team "Distillers" has no venue before it (e.g. "3, Distillers")' },
    { venueId: "3", team: "Chiefs" },
    { error: "Venue 7 has no team after it" },
  ]);
});

test("Spawtz local times are converted using Irish time, across DST", () => {
  assert.equal(new Date(parseSpawtzDate("30/09/2026 18:45", TZ)).toISOString(), "2026-09-30T17:45:00.000Z"); // IST
  assert.equal(new Date(parseSpawtzDate("02/12/2026 20:15", TZ)).toISOString(), "2026-12-02T20:15:00.000Z"); // GMT
  assert.equal(new Date(parseSpawtzDate("25/10/2026 12:00", TZ)).toISOString(), "2026-10-25T12:00:00.000Z"); // DST ends that morning
  assert.equal(parseSpawtzDate("garbage", TZ), null);
});

test("relativeDay uses calendar days, not 24h windows", () => {
  const now = at("2026-12-01T23:30:00Z");
  assert.equal(relativeDay(at("2026-12-02T00:30:00Z"), now, TZ), "Tomorrow");
  assert.equal(relativeDay(at("2026-12-01T08:00:00Z"), now, TZ), "Today");
  assert.equal(relativeDay(at("2026-12-04T20:00:00Z"), now, TZ), "In 3 days");
});

test("discovers the current league: mid-winter picks the Winter league", async () => {
  const out = await run(input("3, Distillers"), { fetch: fakeFetch(), now: at("2026-11-26T12:00:00Z"), timeZone: TZ });
  const [t] = out.teams;
  assert.equal(t.status, "upcoming");
  assert.match(t.league, /Winter Social \(7-a-side/);
  assert.deepEqual(
    { opponent: t.next.opponent, home: t.next.home, day: t.next.day, date: t.next.date, time: t.next.time, relative: t.next.relative },
    { opponent: "Coup d'ÉTag", home: false, day: "Wed", date: "2 Dec", time: "20:15", relative: "In 6 days" },
  );
  assert.deepEqual(
    { opponent: t.last.opponent, result: t.last.result, f: t.last.score_for, a: t.last.score_against },
    { opponent: "Tag titans", result: "L", f: 5, a: 21 },
  );
  assert.deepEqual({ pos: t.position, of: t.team_count, pts: t.points }, { pos: 9, of: 14, pts: 0 });
});

test("discovers the current league: in October picks the Autumn league", async () => {
  const out = await run(input("3, Distillers"), { fetch: fakeFetch(), now: at("2026-10-01T12:00:00Z"), timeZone: TZ });
  const [t] = out.teams;
  assert.match(t.league, /Autumn Social \(6-a-side/);
  assert.equal(t.next.opponent, "Don'tTryForMeArgentina");
  assert.equal(t.next.time, "19:30");
  assert.equal(t.last.result, "W");
  assert.equal(t.position, 2);
});

test("a match in progress is still shown as next, flagged live", async () => {
  const out = await run(input("3, Distillers"), { fetch: fakeFetch(), now: at("2026-12-02T20:30:00Z"), timeZone: TZ });
  assert.equal(out.teams[0].next.live, true);
  assert.equal(out.teams[0].next.relative, "Today");
});

test("just after the last published fixture the next one is TBC", async () => {
  // Chiefs played 25 Nov; their next fixture isn't published yet.
  const out = await run(input("3, Chiefs"), { fetch: fakeFetch(), now: at("2026-11-26T12:00:00Z"), timeZone: TZ });
  assert.equal(out.teams[0].status, "tbc");
  assert.equal(out.teams[0].last.result, "W");
});

test("weeks after the last published fixture the latest league is shown as finished", async () => {
  const out = await run(input("3, Distillers"), { fetch: fakeFetch(), now: at("2026-12-20T12:00:00Z"), timeZone: TZ });
  const [t] = out.teams;
  assert.equal(t.status, "finished");
  assert.equal(t.next, null);
  assert.match(t.league, /Winter Social/);
});

test("N teams: venue feeds are shared, results sorted soonest-first", async () => {
  const fetch = fakeFetch();
  const out = await run(input("3, Distillers\n3, Tag titans\n3, Chiefs"), { fetch, now: at("2026-11-26T12:00:00Z"), timeZone: TZ });
  assert.equal(out.teams.length, 3);
  assert.equal(fetch.calls.filter((u) => u.includes("Type=Leagues")).length, 1);
  assert.equal(new Set(fetch.calls).size, fetch.calls.length, "no URL fetched twice");
  const upcoming = out.teams.filter((t) => t.next).map((t) => t.next.timestamp);
  assert.deepEqual(upcoming, [...upcoming].sort((a, b) => a - b));
});

test("a team in two active leagues shows only the soonest match", async () => {
  // On 1 Nov, Tag titans have upcoming matches in Autumn 7-a-side Div 1
  // (4 Nov) and Winter 7-a-side (18 Nov).
  const out = await run(input("3, Tag titans"), { fetch: fakeFetch(), now: at("2026-11-01T12:00:00Z"), timeZone: TZ });
  assert.equal(out.teams.length, 1);
  const [t] = out.teams;
  assert.match(t.league, /Autumn Social \(7-a-side/);
  assert.equal(t.division, "Division 1");
  assert.equal(t.next.date, "4 Nov");
  assert.equal(t.next.opponent, "Wolfgang Peacocks");
});

test("team names match case-insensitively and ignore Spawtz's trailing spaces", async () => {
  const out = await run(input("3, wolfgang peacocks"), { fetch: fakeFetch(), now: at("2026-11-26T12:00:00Z"), timeZone: TZ });
  assert.notEqual(out.teams[0].status, "not_found");
});

test("problems are reported per team without breaking the others", async () => {
  const fetch = fakeFetch({ Fixtures_473_14_0: async () => { throw new Error("timeout"); } });
  const out = await run(input("Lonely FC\n3, Distillers\n3, Nobody FC\n99, Distillers"), { fetch, now: at("2026-11-26T12:00:00Z"), timeZone: TZ });
  const byStatus = Object.fromEntries(out.teams.map((t) => [t.status + ":" + t.team, t]));
  assert.ok(byStatus["upcoming:Distillers"]);
  assert.match(byStatus["not_found:Nobody FC"].message, /No current league found \(1 league feeds failed\)/);
  assert.match(byStatus["error:Distillers"].message, /Spawtz: Badly formed/);
  assert.ok(byStatus["error:?"]);
  assert.deepEqual(out.teams.map((t) => t.status), ["upcoming", "not_found", "error", "error"]);
});

test("no teams configured", async () => {
  const out = await run({}, { fetch: fakeFetch(), now: at("2026-11-26T12:00:00Z"), timeZone: TZ });
  assert.equal(out.configured, false);
  assert.deepEqual(out.teams, []);
});
