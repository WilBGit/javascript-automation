#!/usr/bin/env node
"use strict";

/**
 * Check Subresource Integrity for local script and stylesheet assets referenced
 * by an HTML file. External assets are skipped; no network requests or writes.
 * Usage: node scripts/verify-local-html-sri.js --file=./index.html [--root=./public]
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MAX_HTML_BYTES = 5_000_000;
const MAX_ASSET_BYTES = 50_000_000;
const ATTR_PATTERN = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function parseArgs(argv) {
  const options = { file: null, root: null };
  for (const argument of argv) {
    if (argument.startsWith("--file=") && options.file === null) options.file = argument.slice(7);
    else if (argument.startsWith("--root=") && options.root === null) options.root = argument.slice(7);
    else if (argument === "--help" || argument === "-h") return null;
    else throw new Error(`unknown or repeated argument: ${argument}`);
  }
  if (!options.file) throw new Error("supply --file=PATH");
  return options;
}

function attributes(tag) {
  const body = tag.replace(/^<\s*[a-z][a-z0-9:-]*/i, "").replace(/\/?\s*>$/, "");
  const result = Object.create(null);
  for (const match of body.matchAll(ATTR_PATTERN)) {
    const name = match[1].toLowerCase();
    if (!(name in result)) result[name] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return result;
}

function expectedHashes(integrity) {
  const supported = [];
  for (const token of integrity.trim().split(/\s+/)) {
    const match = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(token);
    if (match) supported.push({ algorithm: match[1], digest: match[2] });
  }
  return supported;
}

function inspectTag(tag, type) {
  const attrs = attributes(tag);
  if (type === "script") {
    if (!attrs.src) return null;
    return { type, url: attrs.src, integrity: attrs.integrity ?? "" };
  }
  if (!attrs.href || !String(attrs.rel || "").toLowerCase().split(/\s+/).includes("stylesheet")) return null;
  return { type, url: attrs.href, integrity: attrs.integrity ?? "" };
}

function localAssetPath(root, source) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(source) || source.startsWith("#")) return { skip: true };
  if (source.includes("\\")) return { error: "unsafe_local_path" };
  let decoded;
  try {
    decoded = decodeURIComponent(source.split(/[?#]/, 1)[0]);
  } catch {
    return { error: "invalid_url_encoding" };
  }
  if (!decoded || decoded.includes("\0")) return { error: "empty_or_invalid_path" };
  const relative = decoded.replace(/^\/+/, "");
  if (relative.split("/").includes("..")) return { error: "unsafe_local_path" };
  const absolute = path.resolve(root, relative);
  const fromRoot = path.relative(root, absolute);
  if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
    return { error: "unsafe_local_path" };
  }
  let current = root;
  for (const part of fromRoot.split(path.sep)) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return { error: "symlink_asset" };
    } catch (error) {
      if (error.code === "ENOENT") return { error: "missing_local_file" };
      return { error: "asset_stat_failed" };
    }
  }
  try {
    const stat = fs.statSync(absolute);
    if (!stat.isFile()) return { error: "not_a_regular_file" };
    if (stat.size > MAX_ASSET_BYTES) return { error: "asset_exceeds_50_mb" };
  } catch (error) {
    return { error: error.code === "ENOENT" ? "missing_local_file" : "asset_stat_failed" };
  }
  return { path: absolute };
}

function verifyAsset(assetPath, integrity) {
  const expected = expectedHashes(integrity);
  if (expected.length === 0) return { status: "invalid_integrity" };
  const contents = fs.readFileSync(assetPath);
  const algorithms = [...new Set(expected.map((item) => item.algorithm))];
  const actual = new Map(algorithms.map((algorithm) => [
    algorithm,
    crypto.createHash(algorithm).update(contents).digest("base64")
  ]));
  const rank = { sha256: 1, sha384: 2, sha512: 3 };
  const strongest = Math.max(...expected.map((item) => rank[item.algorithm]));
  const matches = expected.some((item) => rank[item.algorithm] === strongest && actual.get(item.algorithm) === item.digest);
  return { status: matches ? "match" : "integrity_mismatch" };
}

function run(options) {
  const htmlFile = path.resolve(options.file);
  const root = path.resolve(options.root || path.dirname(htmlFile));
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("asset root must be an existing non-symlink directory");
  }
  const htmlStat = fs.lstatSync(htmlFile);
  if (!htmlStat.isFile() || htmlStat.isSymbolicLink() || htmlStat.size > MAX_HTML_BYTES) {
    throw new Error("HTML input must be a regular non-symlink file no larger than 5 MB");
  }
  const html = fs.readFileSync(htmlFile, "utf8");
  const assets = [];
  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const asset = inspectTag(match[0], "script");
    if (asset) assets.push(asset);
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const asset = inspectTag(match[0], "stylesheet");
    if (asset) assets.push(asset);
  }

  const findings = [];
  let skippedExternalCount = 0;
  for (const asset of assets) {
    const target = localAssetPath(root, asset.url);
    if (target.skip) {
      skippedExternalCount += 1;
      continue;
    }
    if (target.error) {
      findings.push({ type: asset.type, url: asset.url, status: target.error });
      continue;
    }
    if (!asset.integrity.trim()) {
      findings.push({ type: asset.type, url: asset.url, status: "missing_integrity" });
      continue;
    }
    findings.push({ type: asset.type, url: asset.url, ...verifyAsset(target.path, asset.integrity) });
  }
  return {
    html_file: htmlFile,
    local_asset_count: findings.length,
    checked_count: findings.filter((item) => item.status === "match" || item.status === "integrity_mismatch" || item.status === "invalid_integrity").length,
    skipped_external_count: skippedExternalCount,
    issue_count: findings.filter((item) => item.status !== "match").length,
    ok: findings.every((item) => item.status === "match"),
    assets: findings,
    note: "Only local script and stylesheet references are checked; external assets are not fetched."
  };
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options === null) {
    console.log("Usage: node verify-local-html-sri.js --file=PATH [--root=DIR]");
  } else {
    const report = run(options);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  }
} catch (error) {
  console.error(`input error: ${error.message}`);
  process.exitCode = 2;
}
