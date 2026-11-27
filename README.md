# spawtz-trmnl-plugin
Tag Rugby Spawtz Plugin for trmnl.com

<img width="844" height="501" alt="image" src="https://github.com/user-attachments/assets/6f922282-85f9-4ca0-bda7-e1300b0b478c" />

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
