# spawtz-trmnl-plugin
Tag Rugby Spawtz Plugin for trmnl.com

<img width="844" height="501" alt="image" src="https://private-user-images.githubusercontent.com/1859598/722394579-3f4328f5-cb34-47f8-ae28-7ecd29204515.png?jwt=eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJnaXRodWIuY29tIiwiYXVkIjoicmF3LmdpdGh1YnVzZXJjb250ZW50LmNvbSIsImtleSI6ImtleTUiLCJleHAiOjE3OTU5MDc1NDEsIm5iZiI6MTc5NTkwNzI0MSwicGF0aCI6Ii8xODU5NTk4LzcyMjM5NDU3OS0zZjQzMjhmNS1jYjM0LTQ3ZjgtYWUyOC03ZWNkMjkyMDQ1MTUucG5nP1gtQW16LUFsZ29yaXRobT1BV1M0LUhNQUMtU0hBMjU2JlgtQW16LUNyZWRlbnRpYWw9QUtJQVZDT0RZTFNBNTNQUUs0WkElMkYyMDI2MTEyOCUyRnVzLWVhc3QtMSUyRnMzJTJGYXdzNF9yZXF1ZXN0JlgtQW16LURhdGU9MjAyNjExMjhUMjMwNzIxWiZYLUFtei1FeHBpcmVzPTMwMCZYLUFtei1TaWduYXR1cmU9NzJjNzczMzNhM2RlZjBiZjY3NDFmNmUxNzY1YTA4Y2UwOWJiNmQ2Yzk1MmE5ZTVmOWQ2NTlkNDg1NjUzMjllYyZYLUFtei1TaWduZWRIZWFkZXJzPWhvc3QmcmVzcG9uc2UtY29udGVudC10eXBlPWltYWdlJTJGcG5nIn0.6oIKAcUX3Eshz3osrFVSuRH7szNrBVhmbARVRZur-dc" />

Shows the next match, last result and league position for any number of teams
on [tagrugby.spawtz.com](https://tagrugby.spawtz.com). You give a venue and a
team name, and the plugin finds the team's current league. You don't need to
update anything when a new league starts.

## Configure

In the plugin settings, the **Teams** field takes a venue ID followed by the
teams at that venue. Commas and new lines both work:

```
5, The Wookiees Strike Back
3, Distillers, Distillery Dynamite
```

`5, The Wookiees Strike Back, 3, Distillers, Distillery Dynamite` on one line
means the same thing.

The venue ID is the `VenueId=` number in a Spawtz fixtures link. Drumcondra is
`3`. If a team plays in more than one active league at that venue, only the
league with the soonest match is shown.

## How it works

The code in `src/transform.js` runs as the TRMNL **Serverless** function (Node 20).
On each refresh it:

1. lists the venue's leagues (`Feed.aspx?Type=Leagues&VenueId=…`)
2. fetches every league's fixtures in parallel and keeps the leagues the team plays in
3. chooses the league with the soonest upcoming match, or the one that played most recently
4. fetches that league's standings

A venue's feeds are fetched once per refresh, even if several teams play there.
The whole run takes well under a second, and TRMNL's limit is 5 s.

## Develop

Requires Node 20+.

```sh
npm test                                  # offline tests against recorded feeds in test/fixtures
npm run live -- "3, Distillers"           # run against the live API and print the merge variables
npm run live -- --save test/fixtures "3, Distillers"   # refresh the recorded feeds
```

To preview the layouts, use [trmnlp](https://github.com/usetrmnl/trmnlp)
(`gem install trmnl_preview`, or the `trmnl/trmnlp` Docker image):

```sh
trmnlp serve      # http://localhost:4567, sample teams come from .trmnlp.yml
trmnlp push       # upload src/ to your TRMNL private plugin
```
