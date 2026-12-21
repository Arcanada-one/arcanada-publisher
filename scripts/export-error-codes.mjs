#!/usr/bin/env node
/**
 * export-error-codes.mjs — CF-31 Slice 1 (H-Content-Brain-20261217-1).
 *
 * Exports the canonical machine-readable ErrorCode table from
 * packages/core/src/errors.ts to packages/core/error-codes.json and verifies
 * zero drift in CI (--check). Eliminates cross-repo numeric ErrorCode
 * collisions (e.g., CF-35 / CF-36 vs @arcanada/publisher-core).
 *
 * Usage:
 *   node scripts/export-error-codes.mjs [--root <repo-dir>] [--check]
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

export function parseErrorCodeEnum(tsSource) {
  const enumMatch = tsSource.match(/export\s+enum\s+ErrorCode\s*\{([\s\S]*?)\}/);
  if (!enumMatch) {
    throw new Error("Could not locate `export enum ErrorCode { ... }` in errors.ts");
  }
  const body = enumMatch[1];
  const entries = [];
  const seenNames = new Set();
  const seenCodes = new Map();

  // Strip block comments and line comments line-by-line while preserving declarations
  const cleaned = body.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    const m = line.match(/^([A-Z][A-Z0-9_]*)\s*=\s*(\d+)\s*,?$/);
    if (!m) {
      throw new Error(`Unsupported ErrorCode enum entry (must have explicit integer value): ${line}`);
    }
    const name = m[1];
    const code = Number.parseInt(m[2], 10);
    if (seenNames.has(name)) {
      throw new Error(`Duplicate ErrorCode name: ${name}`);
    }
    if (seenCodes.has(code)) {
      throw new Error(`Duplicate ErrorCode value ${code}: ${seenCodes.get(code)} and ${name}`);
    }
    seenNames.add(name);
    seenCodes.set(code, name);
    entries.push({ code, name });
  }

  if (entries.length === 0) {
    throw new Error("ErrorCode enum parsed 0 entries");
  }

  entries.sort((a, b) => a.code - b.code);
  const byName = {};
  const byCode = {};
  for (const e of entries) {
    byName[e.name] = e.code;
    byCode[String(e.code)] = e.name;
  }

  return {
    schema: "arcanada-publisher/error-codes/v1",
    source: "packages/core/src/errors.ts",
    count: entries.length,
    codes: entries,
    by_name: byName,
    by_code: byCode,
  };
}

export function renderErrorCodesJson(tsSource) {
  const obj = parseErrorCodeEnum(tsSource);
  return JSON.stringify(obj, null, 2) + "\n";
}

function main() {
  const args = process.argv.slice(2);
  let root = process.cwd();
  let checkOnly = false;

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--check") {
      checkOnly = true;
    } else if (args[i] === "--root" && args[i + 1]) {
      root = path.resolve(args[i + 1]);
      i += 1;
    } else {
      console.error(`Unknown argument: ${args[i]}`);
      process.exit(2);
    }
  }

  const srcPath = path.join(root, "packages/core/src/errors.ts");
  const outPath = path.join(root, "packages/core/error-codes.json");
  const tsSource = fs.readFileSync(srcPath, "utf8");
  const expected = renderErrorCodesJson(tsSource);

  if (checkOnly) {
    if (!fs.existsSync(outPath)) {
      console.error(`DRIFT: ${outPath} does not exist. Run: node scripts/export-error-codes.mjs`);
      process.exit(1);
    }
    const actual = fs.readFileSync(outPath, "utf8");
    if (actual !== expected) {
      console.error(`DRIFT: ${outPath} does not match ${srcPath}. Run: node scripts/export-error-codes.mjs`);
      process.exit(1);
    }
    console.log(`OK: ${outPath} matches ${srcPath} (${JSON.parse(expected).count} codes)`);
    return;
  }

  fs.writeFileSync(outPath, expected, "utf8");
  console.log(`WROTE: ${outPath} (${JSON.parse(expected).count} codes)`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
