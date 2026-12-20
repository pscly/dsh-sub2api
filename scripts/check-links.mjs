/**
 * Check that the links this repository publishes still answer.
 *
 * A dead link is invisible to tests and to reading: the README renders, the suite passes,
 * and the visitor clicks into a connection error. Round 47 found one of those by hand — the
 * GitHub homepage pointed at a domain that had stopped answering — so the sweep is a script
 * now.
 *
 * Not part of `npm test`: this reaches the network, and a checker that fails because a
 * third party is briefly down teaches people to ignore it. Run it before a release, or when
 * a link is suspected.
 * @module dsh-sub2api/scripts/check-links
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, readdir } from "node:fs/promises";

/** Files whose links are published. */
const DOCS = ["README.md", "README.en.md", "package.json"];

/**
 * Hosts that answer this repo's egress with a bot challenge but are fine for a reader.
 * Listed rather than silently allowed, so the report says what was skipped and why.
 */
const CHALLENGED = new Set(["www.npmjs.com", "npmjs.com"]);

/** Placeholder hosts used in examples, never meant to resolve. */
const PLACEHOLDERS = [/^(?:[\w.-]+\.)?example\.(com|org|net)$/i, /^127\.0\.0\.1/, /^localhost/, /^\[::1\]/];

const collect = (text) => [...text.matchAll(/https?:\/\/[^\s)"'<>`\]]+/g)].map((m) => m[0].replace(/[.,;:)]+$/, ""));

const docsDir = new URL("../", import.meta.url);
const texts = [];
for (const name of DOCS) texts.push(await readFile(new URL(name, docsDir), "utf8").catch(() => ""));
for (const name of await readdir(new URL("docs", docsDir)).catch(() => [])) {
  if (name.endsWith(".md")) texts.push(await readFile(new URL(`docs/${name}`, docsDir), "utf8"));
}

const urls = [...new Set(texts.flatMap(collect))].sort();
const skipped = [];
const dead = [];
// Useful for isolated release verification. The separate pack check also
// verifies local README links against the actual contents of the archive.
const offline = process.env.DSH_CHECK_LINKS_OFFLINE === "1";

// Only a transport failure can trigger a second transport. HTTP errors remain failures.
const run = promisify(execFile);
const check = async (url) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    // GET, not HEAD: several hosts answer HEAD with 405 and the answer would be a lie.
    const response = await fetch(url, { method: "GET", redirect: "follow", signal: controller.signal });
    await response.body?.cancel().catch(() => {});
    return response.status;
  } catch {
    if (!url.startsWith("https://")) return 0;
    const result = await run("curl", [
      "-q", "--http1.1", "--proto", "=https", "--proto-redir", "=https",
      "--silent", "--location", "--max-redirs", "5", "--max-time", "12",
      "--output", process.platform === "win32" ? "NUL" : "/dev/null", "--write-out", "%{http_code}", "--", url,
    ], { timeout: 15000 }).catch(() => null);
    return Number(result?.stdout) || 0;
  } finally {
    clearTimeout(timer);
  }
};

for (const url of urls) {
  // `http://127.0.0.1:PORT/...` is not a parseable URL — the port is a placeholder — so the
  // raw string is tested as well as the parsed host.
  const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
  const bare = url.replace(/^https?:\/\//, "");
  if (PLACEHOLDERS.some((pattern) => pattern.test(host) || pattern.test(bare))) {
    skipped.push([url, "示例地址"]);
    continue;
  }
  if (!host) {
    dead.push([url, "地址格式错误"]);
    continue;
  }
  if (offline) {
    skipped.push([url, "离线模式仅核对格式"]);
    continue;
  }
  if (CHALLENGED.has(host)) {
    skipped.push([url, "对本机出口有反爬挑战"]);
    continue;
  }
  // One failure is not a verdict: raw.githubusercontent answered 000 once and 200 twice in
  // a row while I was checking. Retry before calling a link dead — the same lesson the
  // availability sweep learned in 0.16.21.
  let status = await check(url);
  if (status < 200 || status >= 400) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const retry = await check(url);
    if (retry >= 200 && retry < 400) {
      console.log(`  重试后可达  ${url}`);
      status = retry;
    } else {
      status = retry;
    }
  }
  if (status < 200 || status >= 400) dead.push([url, status]);
  console.log(`  ${String(status).padEnd(4)} ${url}`);
}

for (const [url, why] of skipped) console.log(`  跳过  ${url}  （${why}）`);
if (dead.length > 0) {
  console.error(`\n${dead.length} 个链接有问题：`);
  for (const [url, status] of dead) console.error(`  ${status}  ${url}`);
  process.exit(1);
}
if (offline) console.log("已离线检查外链格式，未测试公网可达性。");
else console.log("可达 " + (urls.length - skipped.length) + " 个，跳过 " + skipped.length + " 个。");
