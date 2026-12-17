import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { zstdCompressSync } from "node:zlib";

const checker = fileURLToPath(new URL("../scripts/check-dsh-turn.mjs", import.meta.url));
const start = Date.parse("2025-12-01T04:00:00Z");
const privateText = "LOCAL_ONLY_SENTINEL";

function records(turn = 1, context = "sub2api") {
  const id = { turn, step: 1 };
  return [
    ["turn/start", { turn }],
    ["step/start", id],
    ["request/context", { provider: context, model: privateText }],
    ["session/title-llm-request", { messages: [privateText] }],
    ["assistant/message", { ...id, message: privateText, usage: { inputTokens: 123, outputTokens: 12 } }],
    ["tool/call", { ...id, name: privateText }],
    ["tool/result", { ...id, message: privateText }],
    ["step/end", id],
    ["step/start", { turn, step: 2 }],
    ["assistant/message", { turn, step: 2, usage: { inputTokens: 321, outputTokens: 7, cacheReadTokens: 20 } }],
    ["turn/end", { turn }]
  ];
}

function lab(t, events = records()) {
  const home = mkdtempSync(join(tmpdir(), "dsh-private-turn-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lines = [
    { type: "session", version: 4, id: privateText, cwd: home },
    ...events.map(([type, data], seq) => ({ type, data, seq, time: start + seq * 60000 }))
  ].map(o => JSON.stringify(o) + "\n");
  const file = join(home, privateText + ".jsonl");
  const compressed = file + ".zstd";
  const frames = lines.map(line => zstdCompressSync(line));
  writeFileSync(file, lines.join(""));
  writeFileSync(compressed, Buffer.concat(frames));
  function run(expected, ...args) {
    const r = spawnSync(process.execPath, [checker, ...args], { encoding: "utf8", cwd: home });
    assert.equal(r.status, expected);
    for (const output of [r.stdout, r.stderr]) {
      assert.equal(output.includes(privateText), false);
      assert.equal(output.includes(home), false);
    }
    if (expected === 2) {
      assert.equal(r.stdout, "");
      return JSON.parse(r.stderr);
    }
    assert.equal(r.stderr, "");
    return JSON.parse(r.stdout);
  }
  return { file, compressed, frames, lines, run };
}

test("single file, multi-frame Zstd and plain JSONL give the same two steps", t => {
  const { run, file, compressed } = lab(t);
  const report = run(0, "--latest", compressed);
  assert.deepEqual(report, run(0, "--latest", file));
  assert.equal(report.scope, "local-events-only");
  const [turn] = report.turns;
  assert.equal(turn.gateway, "sub2api");
  assert.equal(turn.titleEvents, 1);
  assert.deepEqual(turn.steps.map(s => [s.toolsCalled, s.toolResults, s.replies.length]), [[1,1,1],[0,0,1]]);
  assert.deepEqual(turn.steps[1].replies[0], {time:"2025-12-01T04:09:00.000Z", input:321, output:7, cacheRead:20});
});

test("explicit offsets select whole turns or report no nearby replies", t => {
  const { run, file } = lab(t, [...records(), ...records(2, "newapi")]);
  assert.deepEqual(run(0, "--at", "2025-12-01T12:04+08:00", file).turns.map(t=>t.turn), [1]);
  assert.equal(run(0, "--latest", file).turns[0].gateway, "newapi");
  assert.deepEqual(run(1, "--at", "2025-12-01T18:00Z", file).turns, []);
});

test("unknown providers and missing or nonnumeric usage are redacted, never filled with zero", t => {
  const rows = records(1, privateText);
  delete rows[4][1].usage;
  rows[9][1].usage.inputTokens = privateText;
  const { run, file } = lab(t, rows);
  const [turn] = run(0, "--latest", file).turns;
  assert.equal(turn.gateway, "other");
  assert.equal(turn.steps[0].replies[0].output, null);
  assert.equal(turn.steps[1].replies[0].input, null);
});

test("arguments and file selection are explicit", t => {
  const { run, file } = lab(t);
  run(2);
  run(2,"--latest",file,file);
  run(2,"--latest",file+".bak");
  run(2,"--at","2025-12-01T12:00",file);
  run(2,"--at","2025-02-30T12:00Z",file);
  run(2,"--at",privateText,file);
});

test("incomplete frames and broken JSON cannot produce a convincing summary", t => {
  const { run, file, compressed, frames, lines } = lab(t);
  const all = Buffer.concat(frames);
  for (const end of [all.length-1, all.length-frames.at(-1).length+1]) {
    writeFileSync(compressed, all.subarray(0, end));
    run(2, "--latest", compressed);
  }
  writeFileSync(file, lines.join("") + privateText + "\n");
  run(2, "--latest", file);
  writeFileSync(file, lines.join("").trim());
  run(2, "--latest", file);
});

test("reject links, oversized files and unrelated JSONL", t => {
  const { run, file, compressed } = lab(t);
  const link = file + ".link.jsonl";
  symlinkSync(file, link);
  run(2, "--latest", link);
  truncateSync(compressed, 32 * 1024 ** 2 + 1);
  run(2, "--latest", compressed);
  writeFileSync(file, JSON.stringify({ type: "note", title: privateText }) + "\n");
  run(2, "--latest", file);
});

test("gaps are marked, missing replies and event order violations fail closed", t => {
  const { run, file, lines } = lab(t);
  writeFileSync(file, lines.filter((_, i) => i !== 4).join(""));
  assert.equal(run(1, "--latest", file).sequenceGaps, true);
  writeFileSync(file, lines.slice(0,3).join(""));
  assert.equal(run(1, "--latest", file).turns[0].ended, null);
  writeFileSync(file, [...lines,lines.at(-1)].join(""));
  run(2, "--latest", file);
});

test("invalid step identity cannot label an unrelated tool or session", t => {
  const events = records();
  events[6][1].step = privateText;
  const { run, compressed } = lab(t, events);
  run(2, "--latest", compressed);
});

test("a partial turn with valid usage remains visibly incomplete", t => {
  const { run, compressed } = lab(t, records().slice(0,-1));
  const [turn] = run(1, "--latest", compressed).turns;
  assert.equal(turn.ended, null);
  assert.equal(turn.steps.length, 2);
});

test("mixed gateways and sequence gaps keep their uncertainty", t => {
  const events = records();
  events.splice(9,0,["request/context", { provider: "newapi" }]);
  const { run, file, lines } = lab(t, events);
  writeFileSync(file, lines.filter((_,i)=>i !== 4).join(""));
  const report = run(1, "--latest", file);
  assert.equal(report.turns[0].gateway, "mixed");
  assert.equal(report.sequenceGaps, true);
});
