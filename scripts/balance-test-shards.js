#!/usr/bin/env node
"use strict";

/**
 * Plan parallel CI runs from historical test durations (Node.js 18+).
 * Usage: node scripts/balance-test-shards.js 4 timings.json
 * Input: a local UTF-8 JSON array such as [{"name":"unit","durationMs":120}].
 * Names must be unique. Durations are nonnegative whole milliseconds.
 * This is a greedy estimate, not an optimal schedule. No tests are run and
 * no files are written. Invalid input exits 2 without printing file contents.
 */
const fs = require("node:fs");
const { TextDecoder } = require("node:util");

const MAX_BYTES = 2 * 1024 * 1024;
const USAGE = "Usage: node balance-test-shards.js WORKERS TIMINGS.json";

function readTimings(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) {
    throw new Error("Expected a regular file up to 2 MiB");
  }
  const fd = fs.openSync(file, "r");
  // Bound reads even if a producer is still appending to the file.
  const buffer = Buffer.alloc(MAX_BYTES + 1);
  let used = 0;
  try {
    while (used < buffer.length) {
      const count = fs.readSync(fd, buffer, used, buffer.length - used, null);
      if (count === 0) break;
      used += count;
    }
  } finally {
    fs.closeSync(fd);
  }
  if (used > MAX_BYTES) throw new Error("Input exceeds 2 MiB");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used));
  return JSON.parse(text);
}

function plan(suites, workers) {
  if (!Array.isArray(suites) || suites.length < 1 || suites.length > 10000) {
    throw new Error("Expected an array of 1 to 10000 suites");
  }
  const names = new Set();
  let totalMs = 0;
  for (const [i, suite] of suites.entries()) {
    if (!suite || typeof suite.name !== "string" || !suite.name.trim() ||
        names.has(suite.name) || !Number.isSafeInteger(suite.durationMs) || suite.durationMs < 0) {
      throw new Error(`Invalid name, duplicate name or invalid duration at index ${i}`);
    }
    names.add(suite.name);
    totalMs += suite.durationMs;
    if (!Number.isSafeInteger(totalMs)) throw new Error("Total duration exceeds safe integer range");
  }

  // Longest first; equal times use stable, locale-independent name order.
  suites.sort((a, b) => b.durationMs - a.durationMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const shards = Array.from({ length: workers }, (_, i) => ({
    worker: i + 1, estimatedMs: 0, suites: []
  }));
  for (const suite of suites) {
    let target = shards[0];
    for (const shard of shards) {
      if (shard.estimatedMs < target.estimatedMs ||
          (shard.estimatedMs === target.estimatedMs && shard.suites.length < target.suites.length)) {
        target = shard;
      }
    }
    target.suites.push(suite.name);
    target.estimatedMs += suite.durationMs;
  }
  return { totalMs, estimatedParallelMs: Math.max(...shards.map(s => s.estimatedMs)), shards };
}

function main(args) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log(USAGE);
    return;
  }
  if (args.length !== 2 || !/^[1-9][0-9]{0,2}$/.test(args[0]) || Number(args[0]) > 256) {
    throw new Error(`${USAGE} (1 to 256 workers)`);
  }
  let suites;
  try {
    suites = readTimings(args[1]);
  } catch {
    throw new Error("Cannot read timings: expected a local UTF-8 JSON file up to 2 MiB");
  }
  console.log(JSON.stringify(plan(suites, Number(args[0]))));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
