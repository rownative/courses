# OpenStreetMap water fixtures

Recorded Overpass replies (`out geom` shape) used by `test/route-geometry.test.js`, trimmed to
the tags the route builder reads (water areas, waterways, dams, weirs, locks, bridges,
restrictions).

| File | Place | What it exercises |
| ---- | ----- | ----------------- |
| `charles-river.json` | Charles River, Boston | River mapped as areas plus a centreline; land crossing to Auburn Lake |
| `heerenveen-canal.json` | Hearrenfeanster Kanaal, Friesland | Canals mapped as lines only; a weir on the Binnenkanaal |
| `lake-quinsigamond.json` | Lake Quinsigamond, Worcester MA | Lake (multipolygon relation); out-and-back |
| `forth-clyde-locks.json` | Forth and Clyde Canal, Clydebank | Lock chambers and lock gates |
| `brno-reservoir.json` | Brněnská přehrada, Brno | A winding reservoir: a 6 km out-and-back where the water runs out just past half the length |

Data © OpenStreetMap contributors, available under the
[Open Database License](https://opendatacommons.org/licenses/odbl/1-0/), the same licence as the
course library.
