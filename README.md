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

## Catalog

See [`catalog.json`](./catalog.json) for the machine-readable history of scripts, topics, dates, and SHA-256 hashes.
