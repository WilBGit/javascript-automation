#!/usr/bin/env node
"use strict";

/**
 * Summarize LCOV line coverage by source file and optionally enforce a minimum.
 * Reads one bounded local LCOV file, emits counts and percentages only, and
 * never modifies input or runs tests.
 *
 * Usage: node scripts/summarize-lcov-coverage.js --file=coverage/lcov.info --min-line-percent=80
 */
const fs = require("node:fs");
const path = require("node:path");
const { TextDecoder } = require("node:util");

const DEFAULT_MAX_BYTES = 10_000_000;

function positiveInteger(value, name, maximum) {
  if (!/^[1-9][0-9]*$/.test(value) || Number(value) > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}`);
  }
  return Number(value);
}

function readBoundedFile(file, maxBytes) {
  const absolute = path.resolve(file);
  const fd = fs.openSync(absolute, "r");
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error(`input must be a regular file no larger than ${maxBytes} bytes`);
    const buffer = Buffer.alloc(maxBytes + 1);
    let used = 0;
    while (used < buffer.length) {
      const count = fs.readSync(fd, buffer, used, buffer.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used > maxBytes) throw new Error(`input exceeds --max-bytes (${maxBytes})`);
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used));
  } finally {
    fs.closeSync(fd);
  }
}

function parseLcov(text) {
  const records = [];
  const errors = [];
  let current = null;
  function finish(lineNumber) {
    if (current === null) return;
    if (!current.source) {
      errors.push({ line: lineNumber, error: "record is missing SF source path" });
    } else {
      const lineCount = current.lines.size;
      const hitCount = [...current.lines.values()].filter((hits) => hits > 0).length;
      if (lineCount === 0 && (current.lf === null || current.lh === null)) {
        errors.push({ line: lineNumber, error: "record has no DA data or LF/LH totals" });
      } else {
        const totalLines = lineCount > 0 ? lineCount : current.lf;
        const coveredLines = lineCount > 0 ? hitCount : current.lh;
        if (current.lf !== null && current.lf !== totalLines) {
          errors.push({ line: lineNumber, error: `LF total does not match DA records for ${current.source}` });
        } else if (current.lh !== null && current.lh !== coveredLines) {
          errors.push({ line: lineNumber, error: `LH total does not match DA records for ${current.source}` });
        } else {
          records.push({ source: current.source, totalLines, coveredLines });
        }
      }
    }
    current = null;
  }

  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const lineNumber = index + 1;
    if (raw.startsWith("SF:")) {
      finish(lineNumber);
      current = { source: raw.slice(3).trim(), lines: new Map(), lf: null, lh: null };
      continue;
    }
    if (raw === "end_of_record") {
      finish(lineNumber);
      continue;
    }
    if (current === null) continue;
    if (raw.startsWith("DA:")) {
      const fields = raw.slice(3).split(",");
      if (fields.length < 2 || !/^[1-9][0-9]*$/.test(fields[0]) || !/^(0|[1-9][0-9]*)$/.test(fields[1])) {
        errors.push({ line: lineNumber, error: "invalid DA line record" });
        continue;
      }
      const sourceLine = Number(fields[0]);
      const hits = Number(fields[1]);
      if (!Number.isSafeInteger(sourceLine) || !Number.isSafeInteger(hits) || current.lines.has(sourceLine)) {
        errors.push({ line: lineNumber, error: "unsafe or duplicate DA line number" });
        continue;
      }
      current.lines.set(sourceLine, hits);
    } else if (raw.startsWith("LF:") || raw.startsWith("LH:")) {
      const key = raw.startsWith("LF:") ? "lf" : "lh";
      const value = raw.slice(3);
      if (!/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
        errors.push({ line: lineNumber, error: `invalid ${key.toUpperCase()} total` });
      } else {
        current[key] = Number(value);
      }
    }
  }
  finish(lines.length);
  return { records, errors };
}

function parseArgs(argv) {
  const options = { file: null, minLinePercent: null, maxBytes: DEFAULT_MAX_BYTES, timeout: 30 };
  for (const argument of argv) {
    if (argument.startsWith("--file=") && options.file === null) options.file = argument.slice(7);
    else if (argument.startsWith("--min-line-percent=")) {
      const value = argument.slice(19);
      if (!/^(?:100(?:\.0+)?|[0-9]{1,2}(?:\.[0-9]{1,2})?)$/.test(value)) {
        throw new Error("--min-line-percent must be from 0 to 100");
      }
      options.minLinePercent = Number(value);
    } else if (argument.startsWith("--max-bytes=")) {
      options.maxBytes = positiveInteger(argument.slice(12), "--max-bytes", 100_000_000);
    } else if (argument.startsWith("--timeout=")) {
      options.timeout = positiveInteger(argument.slice(10), "--timeout", 300);
    } else if (argument === "--help" || argument === "-h") {
      return null;
    } else {
      throw new Error(`unknown or repeated argument: ${argument}`);
    }
  }
  if (!options.file) throw new Error("supply --file=PATH");
  return options;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  if (options === null) {
    console.log("Usage: node summarize-lcov-coverage.js --file=PATH [--min-line-percent=0..100] [--timeout=N]");
    return;
  }

  const started = Date.now();
  let parsed;
  try {
    parsed = parseLcov(readBoundedFile(options.file, options.maxBytes));
  } catch (error) {
    console.error(`input error: ${error.message}`);
    process.exitCode = 2;
    return;
  }
  const totalLines = parsed.records.reduce((sum, record) => sum + record.totalLines, 0);
  const coveredLines = parsed.records.reduce((sum, record) => sum + record.coveredLines, 0);
  const percent = totalLines === 0 ? null : Math.round((coveredLines / totalLines) * 10000) / 100;
  const timedOut = Date.now() - started > options.timeout * 1000;
  const thresholdMet = options.minLinePercent === null || (percent !== null && percent >= options.minLinePercent);
  const payload = {
    source_file_count: parsed.records.length,
    total_lines: totalLines,
    covered_lines: coveredLines,
    uncovered_lines: totalLines - coveredLines,
    line_coverage_percent: percent,
    minimum_line_percent: options.minLinePercent,
    threshold_met: thresholdMet,
    timed_out: timedOut,
    ok: parsed.errors.length === 0 && !timedOut && thresholdMet,
    errors: parsed.errors,
    files: parsed.records.map((record) => ({
      source: record.source,
      total_lines: record.totalLines,
      covered_lines: record.coveredLines,
      line_coverage_percent: record.totalLines === 0 ? null : Math.round((record.coveredLines / record.totalLines) * 10000) / 100,
    })),
  };
  console.log(JSON.stringify(payload, null, 2));
  process.exitCode = payload.ok ? 0 : 1;
}

main();
