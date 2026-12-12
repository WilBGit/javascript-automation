#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

function usage() {
  console.error("Usage: node audit-npm-package-scripts.js --file PATH [--max-scripts N]");
}

function parseArgs(argv) {
  const args = { file: "package.json", maxScripts: 200 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--file") args.file = argv[++i];
    else if (argv[i] === "--max-scripts") args.maxScripts = Number(argv[++i]);
    else if (argv[i] === "--help" || argv[i] === "-h") return null;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!Number.isInteger(args.maxScripts) || args.maxScripts < 1) {
    throw new Error("--max-scripts must be a positive integer");
  }
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    usage();
    process.exitCode = 2;
    return;
  }
  if (args === null) {
    usage();
    return;
  }

  const file = path.resolve(args.file);
  let packageData;
  try {
    const raw = fs.readFileSync(file, "utf8");
    if (Buffer.byteLength(raw, "utf8") > 2_000_000) {
      throw new Error("file exceeds the 2 MB safety limit");
    }
    packageData = JSON.parse(raw);
  } catch (error) {
    console.error(`read or parse failed: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  const scripts = packageData && typeof packageData.scripts === "object" && packageData.scripts !== null
    ? packageData.scripts
    : {};
  const names = Object.keys(scripts);
  if (names.length > args.maxScripts) {
    console.error(`script count exceeds --max-scripts (${args.maxScripts})`);
    process.exitCode = 1;
    return;
  }

  const lifecycleNames = new Set(["preinstall", "install", "postinstall", "prepare", "prepublish", "prepublishOnly"]);
  const lifecycleScripts = names.filter((name) => lifecycleNames.has(name));
  const shellMetaNames = names.filter((name) => /[;&|`$<>]/.test(String(scripts[name])));
  const missingIdentity = [];
  if (typeof packageData.name !== "string" || packageData.name.trim() === "") missingIdentity.push("name");
  if (typeof packageData.version !== "string" || packageData.version.trim() === "") missingIdentity.push("version");

  console.log(JSON.stringify({
    file,
    package_name: packageData.name || null,
    package_version: packageData.version || null,
    script_count: names.length,
    script_names: names,
    lifecycle_scripts: lifecycleScripts,
    shell_metacharacter_scripts: shellMetaNames,
    missing_identity_fields: missingIdentity
  }));
}

main();
