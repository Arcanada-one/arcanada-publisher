#!/usr/bin/env node
/**
 * check-error-codes-doc.mjs — CF-31 Slice 2.
 *
 * Verifies docs/reference/error-codes.md documents every canonical code in
 * packages/core/error-codes.json, covers all 7 adapters, and contains no TBD
 * placeholders.
 *
 * Usage:
 *   node scripts/check-error-codes-doc.mjs [--json <error-codes.json>] [--doc <error-codes.md>]
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const REQUIRED_ADAPTERS = [
  "@arcanada/publisher-facebook",
  "@arcanada/publisher-linkedin",
  "@arcanada/publisher-x",
  "@arcanada/publisher-vk",
  "@arcanada/publisher-reddit",
  "@arcanada/publisher-telegram",
  "@arcanada/publisher-youtube",
];

export function validateErrorCodesDoc(errorCodesObj, docMarkdown) {
  const errors = [];
  if (!errorCodesObj || !Array.isArray(errorCodesObj.codes) || errorCodesObj.codes.length === 0) {
    errors.push("error-codes.json missing non-empty codes[] array");
    return errors;
  }

  for (const entry of errorCodesObj.codes) {
    const rowRe = new RegExp(`^\\|\\s*${entry.code}\\s*\\|\\s*\`${entry.name}\`\\s*\\|`, "m");
    if (!rowRe.test(docMarkdown)) {
      errors.push(`Missing table row for ErrorCode ${entry.code} (${entry.name})`);
    }
  }

  for (const pkg of REQUIRED_ADAPTERS) {
    if (!docMarkdown.includes(pkg)) {
      errors.push(`Missing adapter trigger section for ${pkg}`);
    }
  }

  if (/\bTBD\b/.test(docMarkdown)) {
    errors.push("Found unfinished 'TBD' placeholder in docs/reference/error-codes.md");
  }

  return errors;
}

function main() {
  const args = process.argv.slice(2);
  let jsonPath = path.resolve(process.cwd(), "packages/core/error-codes.json");
  let docPath = path.resolve(process.cwd(), "docs/reference/error-codes.md");

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--json" && args[i + 1]) {
      jsonPath = path.resolve(args[i + 1]);
      i += 1;
    } else if (args[i] === "--doc" && args[i + 1]) {
      docPath = path.resolve(args[i + 1]);
      i += 1;
    } else {
      console.error(`Unknown argument: ${args[i]}`);
      process.exit(2);
    }
  }

  const errorCodesObj = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  const docMarkdown = fs.readFileSync(docPath, "utf8");
  const errors = validateErrorCodesDoc(errorCodesObj, docMarkdown);
  if (errors.length > 0) {
    for (const e of errors) console.error(`DRIFT: ${e}`);
    process.exit(1);
  }
  console.log(`OK: ${docPath} covers all ${errorCodesObj.codes.length} codes and ${REQUIRED_ADAPTERS.length} adapters (0 TBD)`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
