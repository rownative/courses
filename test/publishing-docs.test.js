// Publishing a built course goes through the library PR process (courses#36); the docs say so.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("README: a maintainer merges course PRs, nothing merges automatically", () => {
  const readme = read("README.md");
  assert.doesNotMatch(readme, /merged automatically/i);
  assert.match(readme, /a maintainer (reviews and )?merges/i);
});

test("README and the route builder docs explain that a built course becomes public only through Submit and a merged PR", () => {
  for (const f of ["README.md", "docs/ROUTE_BUILDER.md"]) {
    const t = read(f);
    assert.match(t, /Submit to the library/, f);
    assert.match(t, /pull request/i, f);
    assert.match(t, /merged/i, f);
  }
  assert.match(read("docs/ROUTE_BUILDER.md"), /## Making a course public/);
});

test("My courses names the action Submit to the library and says it opens a pull request", () => {
  const html = read("site/my-routes.html");
  assert.match(html, /<strong>Submit to the library<\/strong>/);
  assert.match(html, /pull request/i);
  assert.match(read("site/my-routes.js"), /"Submit to the library"/);
});

test("no sharing setting makes a built course public", () => {
  for (const f of ["site/create.html", "site/my-routes.js", "site/privacy.html", "docs/ROUTE_BUILDER.md", "scripts/serve_dev.py"]) {
    assert.doesNotMatch(read(f), /listed on the map|value="public"|"public"/, f);
  }
});

test("the Create page and the route builder docs say a generated course doesn't know local traffic rules, and point to KML upload (#46)", () => {
  const html = read("site/create.html");
  assert.match(html, /id="traffic-rules"/, "a note on the Create page");
  assert.match(html, /local (traffic )?rules/i);
  assert.match(html, /href="submit\.html"[^>]*>[^<]*KML/i, "links to KML upload");
  const doc = read("docs/ROUTE_BUILDER.md");
  assert.match(doc, /## Local traffic rules/);
  assert.match(doc, /crossover/i);
  assert.match(doc, /KML/);
});
