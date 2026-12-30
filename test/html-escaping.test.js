/**
 * Course, gate and challenge names come from files and users: they must never be read as HTML.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "site", f), "utf8");

/** The page scripts are not modules, so pull the helper out of the source. */
function escapeHtmlFrom(file) {
  const m = read(file).match(/function escapeHtml\(s\) \{[\s\S]*?\n {2}\}/);
  assert.ok(m, `${file}: escapeHtml not found`);
  return new Function(`${m[0]}; return escapeHtml;`)();
}

for (const file of ["app.js", "organiser.js", "route-builder.js"]) {
  test(`${file}: escapeHtml is safe in text and in quoted attributes`, () => {
    const escapeHtml = escapeHtmlFrom(file);
    assert.strictEqual(escapeHtml(`<img a="1" b='2'>&`), "&lt;img a=&quot;1&quot; b=&#39;2&#39;&gt;&amp;");
  });
}

for (const file of ["app.js", "challenge.js", "route-builder.js"]) {
  test(`${file}: tooltips built from data are escaped`, () => {
    const calls = read(file).match(/bindTooltip\(.*/g) || [];
    assert.ok(calls.length > 0);
    for (const call of calls) assert.match(call, /^bindTooltip\((escapeHtml\(|"[^"]*"[,)])/);
  });
}
