#!/usr/bin/env node
"use strict";

/**
 * Audit OpenAPI JSON paths for declared, required path parameters.
 * This bounded static check makes no network requests and writes no files.
 * Usage: node scripts/audit-openapi-path-parameters.js --file=./openapi.json
 */
const fs = require("node:fs");
const path = require("node:path");

const MAX_SPEC_BYTES = 5_000_000;
const MAX_FINDINGS = 2_000;
const METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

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

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function addFinding(findings, issue, pathName, parameter = null) {
  if (findings.length < MAX_FINDINGS) findings.push({ issue, path: pathName, parameter });
}

function collectParameters(parameters, findings, pathName, scope) {
  const definitions = new Map();
  if (parameters === undefined) return definitions;
  if (!Array.isArray(parameters)) {
    addFinding(findings, `invalid_${scope}_parameters`, pathName);
    return definitions;
  }
  for (const parameter of parameters) {
    if (!isObject(parameter)) {
      addFinding(findings, "invalid_parameter_definition", pathName);
      continue;
    }
    if (typeof parameter.$ref === "string") {
      addFinding(findings, "unresolved_parameter_reference", pathName);
      continue;
    }
    const name = typeof parameter.name === "string" ? parameter.name : null;
    const location = typeof parameter.in === "string" ? parameter.in : null;
    if (!name || !location) {
      addFinding(findings, "invalid_parameter_definition", pathName);
      continue;
    }
    definitions.set(`${location}:${name}`, {
      name,
      location,
      required: parameter.required === true,
    });
  }
  return definitions;
}

function placeholders(pathName) {
  return new Set([...pathName.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]));
}

function auditOpenApi(spec) {
  const findings = [];
  if (!isObject(spec) || !isObject(spec.paths)) {
    addFinding(findings, "missing_paths_object", "");
    return { path_count: 0, operation_count: 0, finding_count: findings.length, findings, ok: false };
  }
  const pathNames = Object.keys(spec.paths).sort();
  let operationCount = 0;
  for (const pathName of pathNames) {
    const pathItem = spec.paths[pathName];
    if (!pathName.startsWith("/")) addFinding(findings, "invalid_path_key", pathName);
    if (!isObject(pathItem)) {
      addFinding(findings, "invalid_path_item", pathName);
      continue;
    }
    const pathDefinitions = collectParameters(pathItem.parameters, findings, pathName, "path");
    const pathPlaceholders = placeholders(pathName);
    const operationNames = Object.keys(pathItem).filter((name) => METHODS.has(name)).sort();
    for (const method of operationNames) {
      operationCount += 1;
      const operation = pathItem[method];
      if (!isObject(operation)) {
        addFinding(findings, "invalid_operation", pathName);
        continue;
      }
      const effective = new Map(pathDefinitions);
      const operationDefinitions = collectParameters(operation.parameters, findings, pathName, "operation");
      for (const [key, definition] of operationDefinitions) effective.set(key, definition);
      for (const parameterName of pathPlaceholders) {
        const pathDefinition = effective.get(`path:${parameterName}`);
        if (!pathDefinition) {
          const wrongLocation = [...effective.values()].find((definition) => definition.name === parameterName);
          addFinding(
            findings,
            wrongLocation ? "path_parameter_wrong_location" : "missing_path_parameter",
            pathName,
            parameterName,
          );
        } else if (!pathDefinition.required) {
          addFinding(findings, "path_parameter_not_required", pathName, parameterName);
        }
      }
      for (const definition of effective.values()) {
        if (definition.location === "path" && !pathPlaceholders.has(definition.name)) {
          addFinding(findings, "unused_path_parameter", pathName, definition.name);
        }
      }
    }
  }
  const truncated = findings.length >= MAX_FINDINGS;
  return {
    path_count: pathNames.length,
    operation_count: operationCount,
    finding_count: findings.length,
    findings,
    findings_truncated: truncated,
    ok: findings.length === 0,
    note: "Static JSON review only; external references, request routing, and runtime parameter behavior are not resolved.",
  };
}

function run(file) {
  const absolute = path.resolve(file);
  const metadata = fs.lstatSync(absolute);
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size > MAX_SPEC_BYTES) {
    throw new Error("input must be a regular non-symlink JSON file no larger than 5 MB");
  }
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(absolute, "utf8"));
  } catch (error) {
    throw new Error(`invalid JSON: ${error.message}`);
  }
  return { file: absolute, ...auditOpenApi(spec) };
}

function main(argv) {
  try {
    const options = parseArguments(argv);
    if (options === null) {
      console.log("Usage: node audit-openapi-path-parameters.js --file=PATH");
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
module.exports = { auditOpenApi, collectParameters, placeholders };