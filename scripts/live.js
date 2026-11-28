#!/usr/bin/env node
// Run the transform against the live Spawtz API and print the merge variables
// TRMNL would receive. No TRMNL account needed.
//
//   node scripts/live.js "3, Distillers" "3, Tag titans"
//   node scripts/live.js --save test/fixtures "3, Distillers"   # also snapshot responses
//   TEAMS=$'3, Distillers\n3, Chiefs' node scripts/live.js
const fs = require("node:fs");
const path = require("node:path");
const { run } = require("../src/transform.js");

const args = process.argv.slice(2);
let saveDir = null;
const i = args.indexOf("--save");
if (i !== -1) { saveDir = args[i + 1]; args.splice(i, 2); }
const teams = args.length ? args.join("\n") : process.env.TEAMS || "";
if (!teams.trim()) {
  console.error('usage: node scripts/live.js [--save DIR] "venueId, Team Name" ...');
  process.exit(1);
}

async function recordingFetch(url, opts) {
  const res = await fetch(url, opts);
  const body = await res.text();
  if (saveDir) {
    const q = new URL(url).searchParams;
    const name = q.get("Type") === "Leagues"
      ? `Leagues_${q.get("VenueId")}`
      : `${q.get("Type")}_${q.get("LeagueId")}_${q.get("SeasonId")}_${q.get("DivisionId")}`;
    fs.mkdirSync(saveDir, { recursive: true });
    fs.writeFileSync(path.join(saveDir, name + ".xml"), body);
  }
  return { ok: res.ok, status: res.status, text: async () => body };
}

const started = Date.now();
run({ trmnl: { plugin_settings: { custom_fields_values: { teams } } } }, { fetch: recordingFetch })
  .then((out) => {
    console.log(JSON.stringify(out, null, 2));
    console.error(`(${Date.now() - started} ms — TRMNL Serverless allows 5000 ms)`);
  })
  .catch((e) => { console.error(e); process.exit(1); });
