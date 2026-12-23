// The Polyvox world's founders wall reads manifest.json from GitHub Pages, the
// one host of ours VRChat loads text from. Nothing else in this repo goes there.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p) => fs.readFileSync(new URL(`../.github/workflows/${p}`, import.meta.url), "utf8");

test("only manifest.json goes to GitHub Pages", () => {
  const yml = read("pages.yml");
  assert.deepEqual(yml.match(/^\s*cp .+$/gm)?.map((l) => l.trim()), ["cp manifest.json site/"]);
  assert.match(yml, /uses: actions\/upload-pages-artifact@v\d+\n\s+with:\n\s+path: site\n/);
});

test("it stays quiet while the repo has no Pages site", () => {
  assert.match(read("pages.yml"), /^    if: github\.event\.repository\.has_pages$/m);
});

test("it follows the rebuild and never holds a donation up", () => {
  const [name] = read("aggregate.yml").match(/(?<=^name: ).+$/m);
  assert.ok(read("pages.yml").includes(`workflows: [${name}]`), name);
  assert.ok(!read("aggregate.yml").includes("deploy-pages"));
});
