# Route builder

`site/create.html` lets a signed-in rower make a course from the map
([courses #34](https://github.com/rownative/courses/issues/34)). It writes exactly the
[course schema](../courses/SCHEMA.md); nothing new is added to it.

## Files

| File | Role |
| ---- | ---- |
| `site/route-geometry.js` | All geometry, no DOM or network: OSM parsing, the water raster, tracing, gates, realism checks, a port of `scripts/validate_course.py`, KML and GPX. Runs in the browser and under `node --test`. |
| `site/route-builder.js` | The page: map, controls, Overpass fetch, save. `RouteGeometry.planCourse` does all the planning; the page only gathers the clicks and shows the result. |
| `site/route-builder-state.js` | The page's state rules, testable without a DOM: what Clear resets, the Save / Update label, the save request, when downloads are allowed. |
| `site/my-routes.html` / `my-routes.js` | The rower's built courses: share, download, CrewNerd on or off, time a row, submit, delete. |
| `site/built-courses.js` | The signed-in rower's own built courses on the map and in search (purple, with a **Built by me** filter). Nobody else's: a link course stays unlisted. |
| `site/course-timing.js` | Course ids from a pasted link, and labels for timing a built course. |
| `scripts/serve_dev.py` | Mocks the Worker's `/api/me/routes` and `/api/routes/{id}` for local work. |
| `test/route-geometry.test.js` | Synthetic water plus recorded OSM crops in `test/fixtures/osm/`. |

## How a line is traced

1. **Water.** One Overpass request fetches the water around the start (and finish, or the
   requested length) as `out geom`: water areas and multipolygons, `waterway` lines, dams,
   weirs, waterfalls, locks, bridges and restricted areas. The browser does the rest.
2. **Raster.** Water areas are filled onto a grid in Web Mercator (so the blue overlay sits
   exactly on the tiles; 3 m cells, coarser for very large areas). Waterways that are mapped
   only as a line become corridors as wide as their `width` tag or a typical width, except
   inside a mapped water area, where the area's banks decide. An exact distance transform
   gives every cell its distance to the nearest bank. Dams, weirs, waterfalls, culverts and
   tunnels (`tunnel=*`; a river under a wide bridge, `covered=yes`, stays rowable) are marked
   impassable. The water within 30 m of a lock is let through, because crews lock through.
3. **Route.** A* (start and finish) or Dijkstra (length) runs over cells at least 4 m from the
   bank (8 m of water), with a cost that rises within 25 m of a bank, so the line keeps to the
   middle of a river but cuts straight across a lake.
4. **Smoothing**, leg by leg (start, each via-point, finish). Each corner of the cell
   staircase is first moved towards the middle of the water (up to 150 m). Then the line is
   string-pulled greedily: a shortcut is taken only if it keeps 90% of the clearance the route
   had, capped at 50 m, so a lake gives long straights and a river keeps to its middle. The
   corners left are rounded over 25 m and the line is resampled every 15 m on the water.
5. **Via-points** work in every mode: the line goes start, via-points, then finish, or on
   for the rest of the length, or out to the turn.
6. **Length mode** grows a shortest-path tree from the start, picks the branch that leaves the
   start upstream or downstream (from the way direction of the nearest river or canal) or in a
   compass direction, and cuts it at exactly the requested length. If the water runs out first
   it says so and offers the longest length, or an out-and-back.
7. **Out and back** keeps to one side going out and the other coming back (the middle of each
   side's water, at most 50 m from the centre line and 5 m from the bank), rounds the turn
   point at 10–20 m, and finds the turn by bisection so the whole row is the requested length.
   **Out and back round a turn point** turns at a point the rower clicks instead (a real buoy,
   say): the line goes out through any via-points to it, rounds it, and comes back; its length
   is whatever that makes.
8. **Final check.** A long request traces on a coarse grid (9 m cells for 10 km), so the
   finished line is checked again on 3 m grids in 1.5 km pieces along it.

The name is filled in from the place, the length and the mode ("Brněnská přehrada 6k out and
back") until the rower types one.

## Gates

Start, `Gate n`, Finish are 4-point quadrilaterals across the water, perpendicular to the line,
as wide as the water (clamped to 20–300 m) and 15 m deep. A gate goes wherever the gate chord
would fall more than 0.2% short of the traced line, and at least every 500 m, so `distance_m`
(the centroid chain, computed like `polygon_chain_length_m`) lands within 1% of the traced
length and CrewNerd times through every bend. Where gates would overlap on a tight bend the
depth shrinks first; a gate that still doesn't fit moves to the nearest spot along the line
where it does, between its neighbours, and is never narrowed (no mini gates on a lake). On an out-and-back each lane has its own gates, from 1 m
off the centre line to twice the lane's offset (so up to 100 m wide on open water), a `Turn`
gate beyond the stake and two gates either side of it on the turn. A course has at most 300
gates: when a winding line needs more, the gates that cost least distance are dropped, and if
`distance_m` would then fall more than 0.8% short the course is refused.

## Refusals and warnings

| Check | Result |
| ----- | ------ |
| Line leaves the water | Refused, naming the gates either side |
| Water narrower than 8 m | Refused, naming the place |
| Dam, weir, waterfall, culvert or tunnel in the way | Refused, naming it |
| More than 300 gates needed | Refused |
| Start or finish more than 150 m from rowable water | Refused |
| Lock on the line | Warning ("you'll have to lock through"), one per lock |
| `boat=no`, `access=no`, nature reserve or military area | Warning with the tag |
| Bridge | Listed, and added to the notes |
| Under 100 m or over 25 km | Refused |
| Course file fails `validate_course.py` rules, or has any warning | Refused |
| Length mode more than ±1% / 10 m off | Refused |

Save and the downloads are off while the table has any refusal. The Worker re-checks every
saved course with the same rules before storing it.

## Local traffic rules

The builder draws its line from the shape of the water alone. It doesn't know local traffic
patterns: which side of the river to keep to, crossover points, circulation round an island,
or areas closed to rowing. Check a built course against your club's or the water authority's
rules before you row it. The Create page says so next to the review.

For a course that needs crossover points or another local pattern, draw the gates in Google
Earth and upload the KML on the **Submit** page instead (CONTRIBUTING.md, Option 1). That
opens a pull request to the library, like any KML upload.

## Making a course public

A built course has two sharing settings: **Only me**, and **Anyone with the link** (readable
by its unlisted link, for a crew or another app). Neither puts it on the public map. The
rower's own built courses show on the map and in search for them alone.

To make a course public the rower chooses **Submit to the library** on My courses. The
Worker opens a pull request on rownative/courses with the course JSON and KML, exactly like a
KML upload, and locks the built course while the pull request is open. A maintainer reviews
it; once merged it is an ordinary library course, on the map for everyone and usable for
challenges. If the pull request is closed unmerged, the built course goes back to Only me and
can be edited and submitted again. Challenges can't be set on a built course.

## Worker API

| Endpoint | Method | Auth | Description |
| -------- | ------ | ---- | ----------- |
| `/api/me/routes` | GET | Cookie / API key | `{ routes: [...] }` |
| `/api/me/routes` | POST | Cookie | Body `{ course, visibility: "private"\|"link", params }`. Validated; returns `{ route }` |
| `/api/me/routes/{id}` | GET / PUT / DELETE | Cookie | Read, update (`course`, `visibility`, `params`, `inCrewnerd`), delete. A submitted course keeps its course and visibility while its library PR is open or merged, and becomes private again if the PR is closed unmerged; it can always be deleted |
| `/api/me/routes/{id}/submit` | POST | Cookie | Opens a library PR with the course JSON; returns `{ prUrl }` |
| `/api/routes/{id}` | GET | — for `link`/`submitted`, owner for `private` | Course JSON, schema-identical to `courses/{id}.json`, `Access-Control-Allow-Origin: *` |
| `/api/routes/{id}.kml` / `.gpx` | GET | same | KML (generate_kml layout, gates plus `Path`) / GPX (path as a track) |
| `/api/courses/{id}/calculate-time`, `/api/courses/{id}/course-times` | POST | Cookie | Also accept a built course id (`r-…`): my own, or one shared by link or submitted |

Times on a built course stay under its `r-…` id whatever happens to it. Editing the gates
marks earlier times as measured on an earlier version (renaming doesn't). Deleting the course
keeps the times, marked as on a deleted course. Submitting keeps the `r-…` course, locked,
beside its library copy, so its times stay readable under its name; they are not moved to the
library id.

Built courses with **In CrewNerd** ticked go in the liked-courses KML, unless the same course
is already liked from the library.
