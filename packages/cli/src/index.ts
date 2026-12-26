#!/usr/bin/env node
// arcanada-publisher — unified CLI entry (Phase 6).
//
//   arcanada-publisher publish  --platform <p> --text-file <f> [--image <p> ...] [--dry-run] [--policy-config <f>]
//                               [--subreddit <r> --title <t>]  (reddit)  [--owner-id <id>]  (vk)
//   arcanada-publisher comment  --platform <p> --text-file <f> --parent-url <url>
//   arcanada-publisher edit     --platform <p> --target-url <url> --text-file <f> [--image <p>]
//   arcanada-publisher delete   --platform <p> --target-url <url> --expected-content <text>
//                               [--kind post|comment]  (comment: target-url must carry the exact
//                               platform comment id/URN and --expected-author-profile-url is required;
//                               Facebook and LinkedIn)
//   arcanada-publisher login    --platform <p> [--profile <name>]
//   arcanada-publisher health   [--platform <p> ...] [--profile <name>] [--json]
//   arcanada-publisher server   [--bind <host>] [--port <n>]   (loopback API; 127.0.0.1:8787 default)

import { run } from "./run.js";

export { run } from "./run.js";
export { parseArgs, CliParseError } from "./parse-args.js";
export type { ParsedArgs, Command } from "./parse-args.js";
export { makeAdapter } from "./adapters.js";
export {
  DEFAULT_BROWSER_HEALTH_PLATFORMS,
  computeHealthExitCode,
  resolveHealthPlatforms,
  runHealth,
} from "./health.js";
export type { RunHealthOptions } from "./health.js";

async function main(): Promise<void> {
  const result = await run(process.argv.slice(2));
  if (result.code === 0) {
    // eslint-disable-next-line no-console
    console.log(result.message);
  } else {
    console.error(result.message);
  }
  process.exit(result.code);
}

// Only auto-run when executed as a binary, not when imported by tests.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  void main();
}
