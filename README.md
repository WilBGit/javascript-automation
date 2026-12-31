# JavaScript Automation

Practical Node.js automation scripts with safe defaults, bounded input, and structured output.

## Repository rules

* Every script has a focused purpose, documentation, and a usage example.
* `catalog.json` is the duplicate guard. Do not add an idea, title, slug, purpose, file, or content hash already present in the catalog.
* Run `python3 tools/validate_catalog.py` before committing.
* Scripts are read-only by default and do not use the network unless explicitly documented.

## Scripts

`audit-npm-package-scripts.js` reads a bounded `package.json` and reports script names, lifecycle hooks, shell metacharacter findings, and missing package identity fields without printing command values or modifying the file.

```bash
node ./scripts/audit-npm-package-scripts.js --file ./package.json
```

`balance-test-shards.js` assigns test suites to parallel workers without running them. Give Node.js 18+ a worker count and a JSON array such as `[{"name":"unit","durationMs":120},{"name":"api","durationMs":85}]`.

```bash
node ./scripts/balance-test-shards.js 2 timings.json
```

`summarize-lcov-coverage.js` summarizes LCOV line coverage by source file and can fail when the combined coverage is below a supplied threshold. It reads a bounded local file and does not run tests.

```bash
node ./scripts/summarize-lcov-coverage.js --file=coverage/lcov.info --min-line-percent=80
```

`verify-local-html-sri.js` checks Subresource Integrity hashes for local scripts and stylesheets referenced by an HTML file. It skips external resources and makes no network requests.

```bash
node ./scripts/verify-local-html-sri.js --file=./public/index.html --root=./public
```

`detect-local-module-cycles.js` finds cycles and unresolved dependencies among literal relative JavaScript and TypeScript imports. It makes no network requests and does not resolve package aliases or computed imports.

```bash
node ./scripts/detect-local-module-cycles.js ./src
```

`audit-html-image-alt-text.js` reports local HTML `img` elements without an `alt` attribute and gives line numbers. Empty `alt` values are allowed for decorative images; the check does not assess text quality.

```bash
node ./scripts/audit-html-image-alt-text.js --file=./public/index.html
```

`audit-source-map-references.js` checks local JavaScript, TypeScript, and CSS `sourceMappingURL` comments and validates referenced maps as bounded JSON files with required metadata. External and inline maps are not fetched or decoded.

```bash
node ./scripts/audit-source-map-references.js --root=./public --max-files=1000
```

`audit-openapi-path-parameters.js` checks an OpenAPI JSON document for path placeholders that are missing, not required, or declared in the wrong parameter location. It makes no network requests.

```bash
node ./scripts/audit-openapi-path-parameters.js --file=./openapi.json
```

`compare-locale-keys.js`: Compare two nested JSON dictionaries and list missing or extra translation paths without exposing message text. Node.js 18 or later compares UTF-8 JSON objects with string leaves. Paths use JSON Pointer escaping. Duplicate object keys follow JSON.parse semantics. Exit codes: 0 for parity, 1 for missing or extra keys and 2 for invalid input. Limit each file to 2 MiB and 20,000 keys.

```bash
node ./scripts/compare-locale-keys.js en.json fr.json
```

## Catalog

See [`catalog.json`](./catalog.json) for the machine-readable history of scripts, topics, dates, and SHA-256 hashes.
