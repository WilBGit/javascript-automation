#!/usr/bin/env node
'use strict';
// Node.js 18+. Usage: node scripts/compare-locale-keys.js en.json fr.json
// Nested string dictionaries only. Returns JSON Pointer paths, never translations.
const fs = require('node:fs');
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_KEYS = 20000;

function dictionary(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw Error('input');
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    let total = 0;
    while (total < bytes.length) {
      const n = fs.readSync(fd, bytes, total, bytes.length - total, null);
      if (!n) break;
      total += n;
    }
    if (total > MAX_BYTES) throw Error('size');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, total)));
  } finally {
    fs.closeSync(fd);
  }
}

function paths(root) {
  const found = new Set();
  let count = 0;
  function walk(node, prefix, depth) {
    if (depth > 64 || prefix.length > 1024) throw Error('depth or key length');
    if (typeof node === 'string' && depth > 0) {
      found.add(prefix);
      return;
    }
    if (!node || typeof node !== 'object' || Array.isArray(node)) throw Error('shape');
    for (const [key, child] of Object.entries(node)) {
      if (++count > MAX_KEYS) throw Error('key count');
      const escaped = key.replace(/~/g, '~0').replace(/\//g, '~1');
      walk(child, `${prefix}/${escaped}`, depth + 1);
    }
  }
  walk(root, '', 0);
  return found;
}

try {
  if (process.argv.length !== 4) throw Error('usage');
  const base = paths(dictionary(process.argv[2]));
  const target = paths(dictionary(process.argv[3]));
  const difference = (a, b) => [...a].filter(key => !b.has(key)).sort();
  const missing = difference(base, target);
  const extra = difference(target, base);
  console.log(JSON.stringify({ missing, extra }));
  process.exitCode = missing.length || extra.length ? 1 : 0;
} catch {
  console.error('Expected two UTF-8 JSON string dictionaries (2 MiB, 20,000 keys, 64 levels and 1,024 characters per path maximum).');
  process.exitCode = 2;
}
