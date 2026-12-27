// Steady Odds Harvest sandbox entrypoint.
// The live bot trades on our own infrastructure; this entrypoint only
// hands the signed PREDICTED.json bind receipt to the grader output.
// No network and no secrets are needed in the sandbox.

import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const botDir = process.env.MAKEFUN_BOT_DIR?.trim() || "/bot";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR?.trim() || "/output";
const source = join(botDir, "PREDICTED.json");
const destination = join(outputDir, "PREDICTED.json");

try {
  mkdirSync(outputDir, { recursive: true });
  copyFileSync(source, destination);
  console.log(`bind receipt copied: ${source} -> ${destination}`);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`could not copy bind receipt from ${source}: ${message}`);
  process.exit(1);
}
