/**
 * Run every suite in one process, reporting a single pass/fail.
 *
 * Each suite already prints its own results; this wrapper exists so `npm test` and CI agree
 * on what "the tests" means — and so the numbers DEVELOPMENT.md publishes are checked rather
 * than trusted. They had drifted (108 there, 75 in docs/host-constraints.md, 109 in reality)
 * because nothing compared them to an actual run.
 */
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const suites = ["smoke.mjs", "edges.mjs", "client-load.mjs"];

/** One suite's real total, parsed from its own last line (`N/N 通过`). */
const counts = new Map();
let failed = 0;

for (const suite of suites) {
  console.log(`\n=== ${suite} ===`);
  // Piped rather than inherited so the total can be read; every line is printed as it
  // arrives, so a hung suite still shows where it stopped.
  const result = spawnSync(process.execPath, [join(here, suite)], { encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  process.stdout.write(output);

  const total = [...output.matchAll(/^(\d+)\/\1 通过$/gm)].pop();
  if (total !== undefined) counts.set(suite, Number(total[1]));
  if (result.status !== 0) failed += 1;
}

if (failed > 0) {
  console.error(`\n${failed} 个测试套件失败`);
  process.exit(1);
}

/**
 * Compare the per-suite numbers DEVELOPMENT.md publishes with what just ran.
 *
 * Deliberately not a "must be 117" constant: the doc table is the claim, the run is the
 * evidence, and a mismatch on either side means one of them was forgotten.
 */
const documented = await readFile(join(root, "DEVELOPMENT.md"), "utf8").catch(() => "");
const drift = [];
for (const suite of suites) {
  const actual = counts.get(suite);
  const row = documented.match(new RegExp(`\\|\\s*\`test/${suite.replace(".", "\\.")}\`\\s*\\|\\s*(\\d+)\\s*\\|`));
  if (actual === undefined) {
    drift.push(`${suite}: 没有解析到本次通过数`);
    continue;
  }
  if (row === null) {
    drift.push(`${suite}: DEVELOPMENT.md 的测试表里没有这一行`);
    continue;
  }
  if (Number(row[1]) !== actual) {
    drift.push(`${suite}: 文档写 ${row[1]} 项，实际 ${actual} 项`);
  }
}

const sum = [...counts.values()].reduce((total, value) => total + value, 0);
if (drift.length > 0) {
  console.error("\nDEVELOPMENT.md 的测试项数与实际不符：");
  for (const line of drift) console.error(`  ${line}`);
  console.error("改完测试记得同步那张表。");
  process.exit(1);
}

console.log(`\n全部测试通过（${sum} 项，文档一致）`);
