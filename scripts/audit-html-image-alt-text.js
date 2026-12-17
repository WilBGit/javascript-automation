#!/usr/bin/env node
"use strict";

/**
 * Find img elements without an alt attribute in one local HTML file.
 * Empty alt text is accepted for decorative images. This bounded lexical check
 * makes no network requests, writes no files, and does not emit attribute data.
 * Usage: node scripts/audit-html-image-alt-text.js --file=./public/index.html
 */
const fs = require("node:fs");
const path = require("node:path");

const MAX_HTML_BYTES = 5_000_000;
const ATTRIBUTE_PATTERN = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function parseArguments(argv) {
  let file = null;
  for (const argument of argv) {
    if (argument.startsWith("--file=") && file === null) file = argument.slice(7);
    else if (argument === "--help" || argument === "-h") return null;
    else throw new Error(`unknown or repeated argument: ${argument}`);
  }
  if (!file) throw new Error("supply --file=PATH");
  return { file };
}

function hasAltAttribute(tag) {
  const body = tag.replace(/^<\s*img\b/i, "").replace(/\/?>$/, "");
  for (const match of body.matchAll(ATTRIBUTE_PATTERN)) {
    if (match[1].toLowerCase() === "alt") return true;
  }
  return false;
}

function auditHtml(html) {
  const searchable = html.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "));
  const findings = [];
  let imageCount = 0;
  for (const match of searchable.matchAll(/<img\b[^>]*>/gi)) {
    imageCount += 1;
    if (!hasAltAttribute(match[0])) {
      const before = searchable.slice(0, match.index);
      findings.push({ line: (before.match(/\n/g) || []).length + 1, issue: "missing_alt_attribute" });
    }
  }
  return {
    image_count: imageCount,
    missing_alt_count: findings.length,
    ok: findings.length === 0,
    findings,
    note: "Lexical check only; it does not evaluate alt-text quality or fully parse HTML. Empty alt attributes are allowed for decorative images.",
  };
}

function run(file) {
  const absolute = path.resolve(file);
  const metadata = fs.lstatSync(absolute);
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size > MAX_HTML_BYTES) {
    throw new Error("input must be a regular non-symlink HTML file no larger than 5 MB");
  }
  const html = fs.readFileSync(absolute, "utf8");
  return { file: absolute, ...auditHtml(html) };
}

function main(argv) {
  try {
    const options = parseArguments(argv);
    if (options === null) {
      console.log("Usage: node audit-html-image-alt-text.js --file=PATH");
      return 0;
    }
    const report = run(options.file);
    console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  } catch (error) {
    console.error(`input error: ${error.message}`);
    return 2;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { auditHtml, hasAltAttribute };
