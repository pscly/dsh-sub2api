/**
 * Optional, standalone check for direct installs under DSH_HOME/profiles.
 * Run with Node 22+ on each DSH host. Default output omits profile names.
 * No npm, plugin import, network request, process lookup, credential or config file.
 * It cannot identify what is still loaded in a running DSH process.
 *
 * Exit 0 = found packages meet these release floors, 1 = update recommended,
 * 2 = incomplete, different package or nothing to check. Review all rows.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const floors = {
  "dsh-sub2api": { probesRemoved: "0.16.90", localTitles: "0.16.93", previous: "0.16.94", accountView: "0.16.95", timeoutFixed: "0.16.96", checkoutFixed: "0.16.98", groupFixed: "0.16.99", contextFixed: "0.16.100", viewBase: "0.16.101", baseline: "0.16.102" },
  "dsh-apis": { probesRemoved: "0.3.25", localTitles: "0.3.28", previous: "0.3.29", accountView: "0.3.30", timeoutFixed: "0.3.31", viewBase: "0.3.32", baseline: "0.3.33" },
};
const packages = [...Object.keys(floors), "dsh-api"];
const plainVersion = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;

function dshHome() {
  const v = process.env.DSH_HOME;
  if (!v?.trim()) return join(homedir(), ".dsh");
  if (v === "~") return homedir();
  if (v.startsWith("~/") || v.startsWith("~\\")) return join(homedir(), v.slice(2));
  return resolve(v);
}

// A pnpm package directory may itself be a symlink. Refuse a linked manifest,
// devices and oversized files. Never echo raw errors, requested specs or paths.
function manifest(dir) {
  try {
    const file = join(dir, "package.json");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return null;
    const data = JSON.parse(readFileSync(file, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch (error) {
    return error.code === "ENOENT" ? undefined : null;
  }
}

function earlier(version, floor) {
  const v = version.split(".").map(Number);
  const base = floor.split(".").map(Number);
  const i = v.findIndex((n, index) => n !== base[index]);
  return i >= 0 && v[i] < base[i];
}

function status(name, version) {
  if (version === null) return "unverified";
  if (name === "dsh-api") return "other";
  const rule = floors[name];
  if (earlier(version, rule.probesRemoved)) return "legacy";
  if (earlier(version, rule.localTitles)) return "titles";
  if (earlier(version, rule.previous)) return name === "dsh-apis" ? "picker" : "logout";
  if (earlier(version, rule.accountView)) return "account";
  if (earlier(version, rule.timeoutFixed)) return "timeout";
  if (rule.checkoutFixed && earlier(version, rule.checkoutFixed)) return "checkout";
  if (rule.groupFixed && earlier(version, rule.groupFixed)) return "group";
  if (rule.contextFixed && earlier(version, rule.contextFixed)) return "context";
  if (earlier(version, rule.viewBase)) return name === "dsh-apis" ? "pricing" : "reassigned";
  if (earlier(version, rule.baseline)) return "view";
  return "baseline";
}

function check(show) {
  const root = join(dshHome(), "profiles");
  const report = { scope: "disk-only", profiles: 0, packages: [], incomplete: [] };
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch {
    return { ...report, unavailable: true };
  }
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    report.profiles++;
    const profile = show ? entry.name : report.profiles;
    if (entry.isSymbolicLink()) {
      report.incomplete.push(profile);
      continue;
    }
    const dir = join(root, entry.name);
    const project = manifest(dir);
    if (!project) report.incomplete.push(profile);
    for (const name of packages) {
      const mod = join(dir, "node_modules", name);
      const found = manifest(mod);
      const bundles = project?.dsh?.profile?.bundles;
      const declared = Object.hasOwn(project?.dependencies ?? {}, name)
        || (Array.isArray(bundles) && bundles.includes(name));
      if (found === undefined && !declared) {
        // A dangling link, missing package.json or unreadable directory isn't a clean bill.
        try { lstatSync(mod); } catch (error) { if (error.code === "ENOENT") continue; }
      }
      const version = found?.name === name && typeof found.version === "string"
        && plainVersion.test(found.version) ? found.version : null;
      report.packages.push({ profile, name, version, status: status(name, version) });
    }
  }
  return report;
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--show-names")) {
  console.log(JSON.stringify({ usage: "node check-dsh-versions.mjs [--show-names]" }));
  process.exitCode = 2;
} else {
  const report = check(args.length === 1);
  console.log(JSON.stringify(report, null, 2));
  const statuses = report.packages.map(p => p.status);
  const uncertain = report.incomplete.length || !statuses.length || statuses.includes("other") || statuses.includes("unverified");
  process.exitCode = uncertain ? 2 : statuses.some(s => s !== "baseline") ? 1 : 0;
}
