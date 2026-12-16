#!/usr/bin/env node
"use strict";

/**
 * Find cycles among literal relative imports in local JavaScript and TypeScript.
 * Supports static import/export-from, literal require(), and literal import().
 * This read-only heuristic does not resolve package aliases or computed imports.
 * Usage: node scripts/detect-local-module-cycles.js ./src
 */
const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const EXTENSIONS = [".js", ".cjs", ".mjs", ".jsx", ".ts", ".cts", ".mts", ".tsx"];
const SKIP_DIRS = new Set([".git", "node_modules", "vendor", "dist", "build", "coverage"]);
const MAX_FILES = 5000;
const MAX_BYTES = 2_000_000;

function tokenize(source) {
  const tokens = [];
  let i = 0;
  let line = 1;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      if (ch === "\n") line += 1;
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") line += 1;
        i += 1;
      }
      i = Math.min(source.length, i + 2);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      const startLine = line;
      i += 1;
      let value = "";
      let closed = false;
      while (i < source.length) {
        const current = source[i];
        if (current === "\\") {
          if (i + 1 < source.length) value += source[i + 1];
          i += 2;
          continue;
        }
        if (current === quote) {
          i += 1;
          closed = true;
          break;
        }
        if (current === "\n") line += 1;
        value += current;
        i += 1;
      }
      tokens.push({ type: quote === "`" ? "template" : "string", value, line: startLine, closed });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) i += 1;
      tokens.push({ type: "identifier", value: source.slice(start, i), line });
      continue;
    }
    tokens.push({ type: "punct", value: ch, line });
    i += 1;
  }
  return tokens;
}

function literalImports(source) {
  const tokens = tokenize(source);
  const imports = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type !== "identifier") continue;
    if (token.value === "require" && tokens[i + 1]?.value === "(" && tokens[i + 2]?.type === "string") {
      imports.push(tokens[i + 2].value);
      continue;
    }
    if (token.value === "import" && tokens[i + 1]?.value === "(" && tokens[i + 2]?.type === "string") {
      imports.push(tokens[i + 2].value);
      continue;
    }
    if (token.value !== "import" && token.value !== "export") continue;
    if (tokens[i + 1]?.type === "string") {
      imports.push(tokens[i + 1].value);
      continue;
    }
    const limit = Math.min(tokens.length, i + 100);
    for (let j = i + 1; j < limit; j += 1) {
      if (tokens[j].value === ";") break;
      if (tokens[j].type === "identifier" && ["const", "let", "var", "function", "class"].includes(tokens[j].value) && tokens[j].line > token.line) break;
      if (tokens[j].type === "identifier" && tokens[j].value === "from" && tokens[j + 1]?.type === "string") {
        imports.push(tokens[j + 1].value);
        break;
      }
    }
  }
  return imports;
}

function discoverFiles(root, deadline) {
  const files = [];
  const errors = [];
  function walk(directory) {
    if (performance.now() > deadline) throw new Error("scan exceeded 30 seconds");
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"));
    } catch (error) {
      errors.push({ path: path.relative(root, directory) || ".", error: error.code || "read_failed" });
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
      } else if (entry.isFile() && EXTENSIONS.includes(path.extname(entry.name).toLowerCase())) {
        files.push(full);
        if (files.length > MAX_FILES) throw new Error(`file count exceeds ${MAX_FILES}`);
      }
    }
  }
  walk(root);
  return { files: files.sort(), errors };
}

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function resolveRelative(root, fromFile, specifier, knownFiles) {
  if (!specifier.startsWith(".")) return { external: true };
  const clean = specifier.split(/[?#]/, 1)[0];
  const base = path.resolve(path.dirname(fromFile), clean);
  if (!isWithin(root, base) && base !== root) return { external: true };
  const candidates = [base, ...EXTENSIONS.map((extension) => `${base}${extension}`), ...EXTENSIONS.map((extension) => path.join(base, `index${extension}`))];
  for (const candidate of candidates) {
    if (knownFiles.has(candidate)) return { target: candidate };
  }
  return { missing: true };
}

function stronglyConnectedComponents(graph) {
  let index = 0;
  const stack = [];
  const onStack = new Set();
  const indexes = new Map();
  const lowLinks = new Map();
  const components = [];
  function visit(node) {
    indexes.set(node, index);
    lowLinks.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) || []) {
      if (!indexes.has(next)) {
        visit(next);
        lowLinks.set(node, Math.min(lowLinks.get(node), lowLinks.get(next)));
      } else if (onStack.has(next)) {
        lowLinks.set(node, Math.min(lowLinks.get(node), indexes.get(next)));
      }
    }
    if (lowLinks.get(node) === indexes.get(node)) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      components.push(component.sort());
    }
  }
  for (const node of [...graph.keys()].sort()) if (!indexes.has(node)) visit(node);
  return components;
}

function analyze(root, timeoutMs = 30_000) {
  const deadline = performance.now() + timeoutMs;
  const { files, errors } = discoverFiles(root, deadline);
  const knownFiles = new Set(files);
  const graph = new Map(files.map((file) => [file, new Set()]));
  const unresolved = [];
  for (const file of files) {
    if (performance.now() > deadline) throw new Error("scan exceeded 30 seconds");
    const stat = fs.statSync(file);
    if (stat.size > MAX_BYTES) {
      errors.push({ path: path.relative(root, file), error: "file_exceeds_2_mb" });
      continue;
    }
    const source = fs.readFileSync(file, "utf8");
    for (const specifier of literalImports(source)) {
      const result = resolveRelative(root, file, specifier, knownFiles);
      if (result.target) graph.get(file).add(result.target);
      else if (result.missing) unresolved.push({ from: path.relative(root, file), specifier });
    }
  }
  const cycles = stronglyConnectedComponents(graph)
    .filter((component) => component.length > 1 || graph.get(component[0]).has(component[0]))
    .map((component) => component.map((file) => path.relative(root, file)));
  cycles.sort((a, b) => a[0].localeCompare(b[0], "en"));
  unresolved.sort((a, b) => a.from.localeCompare(b.from, "en") || a.specifier.localeCompare(b.specifier, "en"));
  return {
    root,
    module_count: files.length,
    edge_count: [...graph.values()].reduce((sum, edges) => sum + edges.size, 0),
    cycle_count: cycles.length,
    cycles,
    unresolved_import_count: unresolved.length,
    unresolved_imports: unresolved,
    errors,
    ok: cycles.length === 0 && unresolved.length === 0 && errors.length === 0,
    note: "Only literal relative imports are resolved; package aliases and computed imports are not analyzed."
  };
}

try {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0] === "--help" || args[0] === "-h") {
    console.log("Usage: node detect-local-module-cycles.js ROOT_DIRECTORY");
    process.exitCode = args.length === 1 ? 0 : 2;
  } else {
    const root = path.resolve(args[0]);
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("root must be a non-symlink directory");
    const report = analyze(root);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  }
} catch (error) {
  console.error(`input error: ${error.message}`);
  process.exitCode = 2;
}