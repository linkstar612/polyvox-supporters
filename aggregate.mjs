// The rebuild as GitHub Actions runs it (.github/workflows/aggregate.yml): on
// the files of this checkout, which the workflow commits. rebuild.mjs says what
// it does and which secrets it reads.

import { readFile, writeFile } from "node:fs/promises";

import { rebuild } from "./rebuild.mjs";

await rebuild({
  readText: (path) => readFile(path, "utf8"),
  writeText: (path, text) => writeFile(path, text),
  env: process.env,
});
