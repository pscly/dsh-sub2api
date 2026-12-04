/**
 * Fail on an exported symbol nothing else in the repo mentions.
 *
 * The unused-import check next door is aimed at "a feature was wired up and never
 * called". The same fault leaves a different footprint on the other side: a constant or
 * helper that was exported for a feature that stopped halfway. That is how PASSWORD_REF
 * sat here for months describing an option nobody could use.
 *
 * Scope is deliberate: a name used anywhere else in lib/, test/ or scripts/ passes,
 * including uses inside its own file. Only a symbol with no reader at all is reported.
 * @module dsh-sub2api/scripts/check-dead-exports
 */
import { readFile, readdir } from "node:fs/promises";

const LIB_DIRS = ["lib", "lib/sub2api"];
const OTHER_DIRS = ["test", "scripts"];

const listDir = async (dir) =>
  (await readdir(dir)).filter((name) => name.endsWith(".js") || name.endsWith(".mjs"));

const sources = [];
for (const dir of LIB_DIRS) {
  for (const name of await listDir(dir)) {
    const file = `${dir}/${name}`;
    sources.push([file, await readFile(file, "utf8")]);
  }
}

let otherText = "";
for (const dir of OTHER_DIRS) {
  for (const name of await listDir(dir)) {
    otherText += await readFile(`${dir}/${name}`, "utf8");
  }
}

const dead = [];
for (const [file, text] of sources) {
  const names = [
    ...text.matchAll(/export (?:async )?function (\w+)|export (?:const|class) (\w+)/g),
  ].map((match) => match[1] ?? match[2]);

  for (const name of names) {
    const pattern = new RegExp(`\\b${name}\\b`, "g");
    const localUses = (text.match(pattern) ?? []).length;
    const otherUses = sources.some(([other, otherSource]) => other !== file && new RegExp(`\\b${name}\\b`).test(otherSource))
      || new RegExp(`\\b${name}\\b`).test(otherText);
    // One occurrence means the declaration is the only mention.
    if (localUses <= 1 && !otherUses) dead.push(`${file}: ${name}`);
  }
}

if (dead.length > 0) {
  console.error("发现没有任何使用者的导出：");
  for (const entry of dead) console.error(`  ${entry}`);
  process.exit(1);
}
console.log(`未使用导出检查通过（${sources.length} 个模块）`);
