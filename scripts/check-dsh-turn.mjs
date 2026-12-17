#!/usr/bin/env node
// Inspect one DSH JSONL session chosen by its owner. This script never opens
// another session, starts DSH, makes a request, or prints untrusted strings.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { constants as zlib, zstdCompressSync, zstdDecompressSync } from "node:zlib";

const MB = 1024 * 1024;

function requireValid(value) {
  if (!value) throw new Error("invalid");
}

function readOne(file) {
  requireValid(typeof file === "string" && /\.jsonl(?:\.zstd)?$/.test(file));
  const compressed = file.endsWith(".zstd");
  const stat = lstatSync(file);
  requireValid(stat.isFile() && stat.size > 0 && stat.size <= (compressed ? 32 : 64) * MB);
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let bytes;
  try {
    const verify = () => {
      const item = fstatSync(fd);
      requireValid(item.isFile() && item.dev === stat.dev && item.ino === stat.ino &&
        item.size === stat.size && item.mtimeMs === stat.mtimeMs);
    };
    verify();
    bytes = Buffer.alloc(stat.size);
    let n = 0;
    while (n < bytes.length) {
      const got = readSync(fd, bytes, n, bytes.length - n, n);
      requireValid(got > 0);
      n += got;
    }
    verify();
  } finally {
    closeSync(fd);
  }
  let plain = bytes;
  if (compressed) {
    // A partial final frame header can be silently ignored by the one-shot
    // decoder. Require it to also reach a complete non-JSON terminal frame.
    const end = Buffer.from("\0DSH frame boundary\0");
    const frames = Buffer.concat([bytes, zstdCompressSync(end)]);
    // Some Node versions stop at the first complete frame. Continue at
    // bytesWritten, never assume the first result covers the entire file.
    const chunks = [];
    let size = 0;
    for (let pos = 0; pos < frames.length;) {
      const { engine, buffer } = zstdDecompressSync(frames.subarray(pos), {
        info: true,
        maxOutputLength: 64 * MB + end.length - size,
        params: { [zlib.ZSTD_d_windowLogMax]: 26 }
      });
      requireValid(engine.bytesWritten > 0 && engine.bytesWritten <= frames.length - pos);
      pos += engine.bytesWritten;
      size += buffer.length;
      requireValid(chunks.length <= 100000 && size <= 64 * MB + end.length);
      chunks.push(Buffer.from(buffer));
    }
    const decoded = Buffer.concat(chunks, size);
    requireValid(decoded.subarray(-end.length).equals(end));
    plain = decoded.subarray(0, -end.length);
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(plain);
  requireValid(text.endsWith("\n"));
  return text;
}

const number = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const iso = time => new Date(time).toISOString();
const site = p => p === "sub2api" || p === "newapi" ? p : "other";

function parseTime(value) {
  // Require a timezone and reject dates which Date.parse would roll forward.
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(value);
  requireValid(match && iso(Date.parse(match[1])).slice(0, 10) === match[1]);
  const instant = Date.parse(value);
  requireValid(Number.isSafeInteger(instant));
  return instant;
}

function summarize(text, at) {
  const turns = [];
  let current = null, last = -1, header = false, gaps = false;
  let lines = 0;
  for (let offset = 0; offset < text.length;) {
    const newline = text.indexOf("\n", offset);
    requireValid(newline > offset && ++lines <= 100000);
    const line = text.slice(offset, newline);
    offset = newline + 1;
    const event = JSON.parse(line);
    if (!header) {
      requireValid(event.type === "session" && number(event.version) !== null);
      header = true;
      continue;
    }
    const { type, time, seq, data } = event;
    requireValid(typeof type === "string" && number(seq) !== null && seq > last &&
      number(time) !== null && time <= 8640000000000000);
    if (seq !== last + 1) gaps = true;
    last = seq;
    if (type === "turn/start") {
      requireValid(number(data.turn) !== null);
      if (current) gaps = true;
      current = { turn: data.turn, started: iso(time), ended: null, gateway: "unknown",
        titleEvents: 0, steps: [] };
      turns.push(current);
    }
    if (!current) continue;
    if (type === "turn/end") {
      requireValid(data.turn === current.turn);
      current.ended = iso(time);
      current = null;
      continue;
    }
    if (type === "session/title-llm-request") current.titleEvents++;
    if (type === "request/context") {
      const provider = site(data.provider);
      current.gateway = current.gateway === "unknown" || current.gateway === provider ? provider : "mixed";
    }
    if (type === "step/start") {
      requireValid(data.turn === current.turn && number(data.step) !== null);
      current.steps.push({ step: data.step, toolsCalled: 0, toolResults: 0, replies: [] });
    }
    if (!["assistant/message", "tool/call", "tool/result"].includes(type)) continue;
    const step = current.steps.at(-1);
    requireValid(step && data.turn === current.turn && data.step === step.step);
    if (type === "tool/call") step.toolsCalled++;
    if (type === "tool/result") step.toolResults++;
    if (type === "assistant/message") {
      const usage = data.usage;
      step.replies.push({
        time: iso(time), input: number(usage?.inputTokens),
        output: number(usage?.outputTokens), cacheRead: number(usage?.cacheReadTokens)
      });
    }
  }
  requireValid(header);
  const selected = at === null ? turns.slice(-1) : turns.filter(t => t.steps.some(s =>
    s.replies.some(r => Math.abs(Date.parse(r.time) - at) <= 300000)));
  return { scope: "local-events-only", sequenceGaps: gaps, turns: selected };
}

const args = process.argv.slice(2);
let reason = "usage";
try {
  const latest = args[0] === "--latest" && args.length === 2;
  requireValid(latest || (args[0] === "--at" && args.length === 3));
  const at = latest ? null : parseTime(args[1]);
  reason = "file-unavailable-or-unsupported";
  const text = readOne(args.at(-1));
  reason = "incomplete-or-unsupported-events";
  const report = summarize(text, at);
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (report.sequenceGaps || !report.turns.length ||
      report.turns.some(t => !t.ended || !t.steps.some(s => s.replies.length))) process.exitCode = 1;
} catch {
  // Neither the original path nor raw file content belongs in an error.
  process.stderr.write(JSON.stringify({ error: reason }) + "\n");
  process.exitCode = 2;
}
