import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("../scripts/check-dsh-versions.mjs", import.meta.url));

function lab(t) {
  const home = mkdtempSync(join(tmpdir(), "dsh-offline-version-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profiles = join(home, "profiles");
  function manifest(folder, value) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "package.json"), typeof value === "string" ? value : JSON.stringify(value));
  }
  const profile = (name, data = {}) => manifest(join(profiles, name), data);
  const plugin = (name, pkg, version) => manifest(join(profiles, name, "node_modules", pkg), { name: pkg, version });
  function run(...args) {
    const r = spawnSync(process.execPath, [checker, ...args], {
      env: { ...process.env, DSH_HOME: home }, encoding: "utf8", timeout: 8000,
    });
    assert.equal(r.stderr, "");
    assert.doesNotMatch(r.stdout, /secret|token|password/i);
    assert(!r.stdout.includes(home));
    return { code: r.status, ...JSON.parse(r.stdout) };
  }
  return { run, home, profiles, manifest, profile, plugin };
}

test("the check finds both legacy packages in different profiles without disclosing names", t => {
  const { profile, plugin, run, home } = lab(t);
  profile("private-person", { scripts: { postinstall: "secret" } });
  plugin("private-person", "dsh-sub2api", "0.16.87");
  profile("web");
  plugin("web", "dsh-apis", "0.3.24");
  writeFileSync(join(home, ".credentials.yaml"), "secret");
  const result = run();
  assert.equal(result.code, 1);
  assert.equal(result.profiles, 2);
  assert.deepEqual(result.packages.map(p => [p.profile, p.status]), [[1, "legacy"], [2, "legacy"]]);
  assert(!JSON.stringify(result).includes("private-person"));
  assert.deepEqual(run("--show-names").packages.map(p => p.profile), ["private-person", "web"]);
});

test("the upgrade cutoffs are compared numerically, including versions with a three-digit patch", t => {
  const { run, profile, plugin } = lab(t);
  for (const [name, sub, api] of [["a", "0.16.90", "0.3.25"], ["b", "0.16.93", "0.3.27"],
    ["c", "0.16.94", "0.3.28"], ["d", "0.16.95", "0.3.29"], ["e", "0.16.100", "0.3.30"], ["f", "0.17.0", "0.4.0"],
    ["g", "0.16.96", "0.3.31"], ["h", "0.16.97", "0.3.31"], ["i", "0.16.98", "0.3.31"], ["j", "0.16.99", "0.3.32"], ["k", "0.16.101", "0.3.32"],
    ["l", "0.16.102", "0.3.33"]]) {
    profile(name);
    plugin(name, "dsh-sub2api", sub);
    plugin(name, "dsh-apis", api);
  }
  const r = run();
  assert.equal(r.code, 1);
  assert.deepEqual(r.packages.filter(p => p.name === "dsh-sub2api").map(p => p.status),
    ["titles", "logout", "account", "timeout", "reassigned", "baseline", "checkout", "checkout", "group", "context", "view", "baseline"]);
  assert.deepEqual(r.packages.filter(p => p.name === "dsh-apis").map(p => p.status),
    ["titles", "titles", "picker", "account", "timeout", "baseline", "pricing", "pricing", "pricing", "view", "view", "baseline"]);
});

test("an empty home stays empty and yields no assertion about running processes", t => {
  const { home, run, profile } = lab(t);
  assert.equal(run().code, 2);
  assert.deepEqual(readdirSync(home), []);
  profile("web", { dependencies: { unrelated: "secret" } });
  assert.equal(run().code, 2);
  assert.deepEqual(run().packages, []);
});

test("only direct manifests count, including pnpm links, without loading plugin code", t => {
  const { run, home, profile, profiles, manifest } = lab(t);
  const store = join(home, "store");
  manifest(store, { name: "dsh-apis", version: "0.3.33", main: "index.cjs" });
  writeFileSync(join(store, "index.cjs"), "throw Error('secret')");
  profile("web", { dependencies: { "dsh-apis": "^0.3.27" } });
  const modules = join(profiles, "web", "node_modules");
  mkdirSync(modules);
  symlinkSync(store, join(modules, "dsh-apis"), "junction");
  const r = run();
  assert.equal(r.code, 0);
  assert.deepEqual(r.packages, [{ profile: 1, name: "dsh-apis", version: "0.3.33", status: "baseline" }]);
});

test("missing installs, bad manifests, prereleases and the singular package need manual review", t => {
  const { run, profile, plugin, manifest, profiles } = lab(t);
  profile("a", { dependencies: { "dsh-apis": "secret" } });
  plugin("a", "dsh-sub2api", "0.16.94-rc.1");
  profile("b");
  plugin("b", "dsh-api", "0.3.28");
  plugin("b", "dsh-apis", "secret");
  manifest(join(profiles, "b", "node_modules", "dsh-sub2api"), { name: "secret", version: "0.16.96" });
  profile("c", "{secret");
  const r = run();
  assert.equal(r.code, 2);
  assert.deepEqual(r.incomplete, [3]);
  assert.equal(r.packages.filter(p => p.status === "unverified" && p.version === null).length, 4);
  assert.equal(r.packages.find(p => p.name === "dsh-api").status, "other");
});

test("linked profiles, broken installs and a linked manifest are reported without opening their targets", t => {
  const { run, home, profiles, profile, plugin } = lab(t);
  profile("a");
  const modules = join(profiles, "a", "node_modules");
  mkdirSync(modules);
  symlinkSync(join(home, "missing"), join(modules, "dsh-apis"), "junction");
  const sub = join(modules, "dsh-sub2api");
  mkdirSync(sub);
  const target = join(home, "other.json");
  writeFileSync(target, JSON.stringify({ name: "dsh-sub2api", version: "0.16.94" }));
  try { symlinkSync(target, join(sub, "package.json"), "file"); }
  catch (error) {
    if (error.code !== "EPERM" || process.platform !== "win32") throw error;
    // Windows may require an elevated shell to create a file symlink.
    mkdirSync(join(sub, "package.json"));
  }
  symlinkSync(join(profiles, "a"), join(profiles, "b"), "junction");
  profile("c");
  plugin("c", "dsh-apis", "0.3.20");
  const result = run();
  assert.equal(result.code, 2);
  assert.deepEqual(result.incomplete, [2]);
  assert.deepEqual(result.packages.map(p => p.status), ["unverified", "unverified", "legacy"]);
  assert.equal(run("--secret").code, 2);
});

test("the default DSH home, literal tilde and custom path all select the intended directory", t => {
  const { home, manifest } = lab(t);
  const base = join(home, ".dsh", "profiles", "a");
  manifest(base, {});
  manifest(join(base, "node_modules", "dsh-apis"), { name: "dsh-apis", version: "0.3.33" });
  for (const root of ["", "  ", "~/.dsh", join(home, ".dsh")]) {
    const result = spawnSync(process.execPath, [checker], {
      env: { ...process.env, HOME: home, USERPROFILE: home, DSH_HOME: root }, encoding: "utf8", timeout: 8000,
    });
    assert.equal(result.status, 0);
    assert.equal(JSON.parse(result.stdout).packages[0].version, "0.3.33");
  }
});
