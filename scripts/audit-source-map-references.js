#!/usr/bin/env node
"use strict";

/**
 * Verify local sourceMappingURL references in JavaScript, TypeScript, and CSS
 * files. It never fetches URLs, writes files, or emits source-map contents.
 * Usage: node scripts/audit-source-map-references.js --root=./public
 */
const fs = require("node:fs");
const path = require("node:path");

const MAX_SOURCE_BYTES = 5_000_000;
const MAX_MAP_BYTES = 10_000_000;
const SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".css"]);
const SOURCE_MAP_PATTERN = /sourceMappingURL\s*=\s*([^\s*]+)/g;
const MAX_FINDINGS = 2_000;

function parseArguments(argv) {
  let root = null;
  let maxFiles = 1_000;
  for (const argument of argv) {
    if (argument.startsWith("--root=") && root === null) root = argument.slice(7);
    else if (argument.startsWith("--max-files=")) maxFiles = Number(argument.slice(12));
    else if (argument === "--help" || argument === "-h") return null;
    else throw new Error(`unknown or repeated argument: ${argument}`);
  }
  if (!root) throw new Error("supply --root=PATH");
  if (!Number.isInteger(maxFiles) || maxFiles < 1) throw new Error("--max-files must be a positive integer");
  return { root, maxFiles };
}

function relativeName(root, file) {
  return path.relative(root, file) || path.basename(file);
}

function walkSourceFiles(root, maxFiles) {
  const files = [];
  function visit(directory) {
    const entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        files.push(fullPath);
        if (files.length > maxFiles) throw new Error(`source file count exceeds ${maxFiles}`);
      }
    }
  }
  visit(root);
  return files;
}

function addFinding(findings, sourceFile, issue, mapFile = null, detail = null) {
  if (findings.length >= MAX_FINDINGS) return;
  const finding = { source_file: sourceFile, issue };
  if (mapFile !== null) finding.map_file = mapFile;
  if (detail !== null) finding.detail = detail;
  findings.push(finding);
}

function lineNumber(text, offset) {
  return (text.slice(0, offset).match(/\n/g) || []).length + 1;
}

function auditText(text, sourceFile, root, findings) {
  let referenceCount = 0;
  let validReferenceCount = 0;
  let inlineCount = 0;
  for (const match of text.matchAll(SOURCE_MAP_PATTERN)) {
    referenceCount += 1;
    const reference = match[1].replace(/^['"]|['"]$/g, "");
    const line = lineNumber(text, match.index);
    const sourceName = relativeName(root, sourceFile);
    if (reference.startsWith("data:")) {
      inlineCount += 1;
      validReferenceCount += 1;
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(reference) || reference.startsWith("//")) {
      addFinding(findings, sourceName, "external_source_map_reference_not_checked", null, `line=${line}`);
      continue;
    }
    const mapPath = path.resolve(path.dirname(sourceFile), reference.split(/[?#]/, 1)[0]);
    const mapName = relativeName(root, mapPath);
    const relativeToRoot = path.relative(root, mapPath);
    if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
      addFinding(findings, sourceName, "source_map_outside_root", mapName, `line=${line}`);
      continue;
    }
    let metadata;
    try {
      metadata = fs.lstatSync(mapPath);
    } catch {
      addFinding(findings, sourceName, "source_map_missing", mapName, `line=${line}`);
      continue;
    }
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      addFinding(findings, sourceName, "source_map_not_regular_file", mapName, `line=${line}`);
      continue;
    }
    if (metadata.size > MAX_MAP_BYTES) {
      addFinding(findings, sourceName, "source_map_exceeds_size_limit", mapName, `line=${line}`);
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(mapPath, "utf8"));
    } catch {
      addFinding(findings, sourceName, "source_map_invalid_json", mapName, `line=${line}`);
      continue;
    }
    if (!parsed || typeof parsed !== "object" || !Number.isInteger(parsed.version) || !Array.isArray(parsed.sources)) {
      addFinding(findings, sourceName, "source_map_missing_required_fields", mapName, `line=${line}`);
      continue;
    }
    validReferenceCount += 1;
  }
  return { referenceCount, validReferenceCount, inlineCount };
}

function auditRoot(rootInput, maxFiles) {
  const root = path.resolve(rootInput);
  const rootMetadata = fs.lstatSync(root);
  if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) {
    throw new Error("root must be a regular non-symlink directory");
  }
  const sourceFiles = walkSourceFiles(root, maxFiles);
  const findings = [];
  let referenceCount = 0;
  let validReferenceCount = 0;
  let inlineCount = 0;
  let sourceFilesScanned = 0;
  for (const sourceFile of sourceFiles) {
    const metadata = fs.lstatSync(sourceFile);
    if (metadata.size > MAX_SOURCE_BYTES) {
      addFinding(findings, relativeName(root, sourceFile), "source_file_exceeds_size_limit");
      continue;
    }
    let text;
    try {
      text = fs.readFileSync(sourceFile, "utf8");
    } catch {
      addFinding(findings, relativeName(root, sourceFile), "source_file_unreadable");
      continue;
    }
    sourceFilesScanned += 1;
    const result = auditText(text, sourceFile, root, findings);
    referenceCount += result.referenceCount;
    validReferenceCount += result.validReferenceCount;
    inlineCount += result.inlineCount;
  }
  return {
    root,
    source_files_scanned: sourceFilesScanned,
    reference_count: referenceCount,
    valid_reference_count: validReferenceCount,
    inline_reference_count: inlineCount,
    finding_count: findings.length,
    truncated: findings.length >= MAX_FINDINGS,
    findings,
    ok: findings.length === 0,
    note: "Local source-map metadata check only. External and inline maps are not fetched or decoded, and source-map contents are never emitted.",
  };
}

function main(argv) {
  try {
    const options = parseArguments(argv);
    if (options === null) {
      console.log("Usage: node audit-source-map-references.js --root=PATH [--max-files=N]");
      return 0;
    }
    const report = auditRoot(options.root, options.maxFiles);
    console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  } catch (error) {
    console.error(`input error: ${error.message}`);
    return 2;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { auditRoot, auditText, generatedSourceExtensions: SOURCE_EXTENSIONS };
