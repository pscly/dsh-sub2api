/**
 * Pack the package and check that what ships is complete.
 *
 * `files` in package.json decides what a user installs, and a module it leaves out fails at
 * runtime with MODULE_NOT_FOUND — not in the repo, where the file is present, and not in
 * the test suite, which reads the working tree. So this packs a real tarball, unpacks it in
 * a temporary directory, and checks that every relative import inside it resolves and that
 * the files the host needs are present.
 *
 * Run before a release: `npm run check:pack`.
 * @module dsh-sub2api/scripts/check-pack
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readdir, readFile, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const run = promisify(execFile);

/** Files the host or the documentation promises. */
const REQUIRED = [
  "lib/openai-transport.js",
  "docs/TRANSPORT.md",
  "cordis.patch.yml",
  "lib/index.js",
  "lib/client.js",
  "lib/config.js",
  "lib/routes.js",
  "lib/sub2api/api.js",
  "lib/model-registry.js",
  "README.md",
  "README.en.md",
  "CHANGELOG.md",
];

const work = await mkdtemp(join(tmpdir(), "pack-check-"));
try {
  await run("npm", ["pack", "--pack-destination", work, "--ignore-scripts"], { cwd: new URL("../", import.meta.url) });
  const [tarball] = (await readdir(work)).filter((name) => name.endsWith(".tgz"));
  if (tarball === undefined) throw new Error("没有生成 tarball");

  await run("tar", ["xzf", join(work, tarball), "-C", work]);
  const root = join(work, "package");

  const missing = [];
  for (const file of REQUIRED) {
    try { await access(join(root, file)); } catch { missing.push(file); }
  }

  // The source checkout can contain files omitted by the package allowlist.
  // Resolve the Markdown links in both shipped READMEs against the actual tarball.
  for (const file of ["README.md", "README.en.md"]) {
    if (missing.includes(file)) continue;
    const text = await readFile(join(root, file), "utf8");
    for (const match of text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
      const href = match[1].split(/[?#]/, 1)[0];
      if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) continue;
      const abs = resolve(root, decodeURIComponent(href));
      const rel = relative(root, abs);
      if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) {
        missing.push(file + " → " + href);
        continue;
      }
      try { await access(abs); } catch { missing.push(file + " → " + href); }
    }
  }

  const modules = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith(".js")) modules.push(path);
    }
  };
  // A missing directory is one of the things this is meant to report, so it must not throw
  // before the report is printed. Confirmed by packing with `lib` removed from `files`.
  try {
    await walk(join(root, "lib"));
  } catch {
    // The REQUIRED check above already names the files that went missing with it.
  }

  const unresolved = [];
  for (const file of modules) {
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(/from\s+"(\.[^"]+)"/g)) {
      const target = join(dirname(file), match[1]);
      try { await access(target); } catch { unresolved.push(`${file.replace(root + "/", "")} → ${match[1]}`); }
    }
  }

  if (missing.length > 0) {
    console.error("包里缺少这些文件：");
    for (const file of missing) console.error(`  ${file}`);
  }
  if (unresolved.length > 0) {
    console.error("包内相对导入无法解析（files 字段可能漏了模块）：");
    for (const entry of unresolved) console.error(`  ${entry}`);
  }
  if (missing.length > 0 || unresolved.length > 0) throw new Error("请修复打包清单或引用后重试");

  console.log(`打包检查通过：${REQUIRED.length} 个必要文件齐全，${modules.length} 个模块的导入全部可解析`);
} finally {
  await rm(work, { recursive: true, force: true });
}
