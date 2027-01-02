// Reads deploy/.env with the shared contract (scripts/lib/env-file.mjs). Used by scripts/deploy.sh.
//   node scripts/lib/env-get.mjs <file> NAME      prints the value (nothing if the name is not set); exit 0
//   node scripts/lib/env-get.mjs <file> --check   exit 0 if the whole file fits the contract; otherwise lists the problems (line numbers and rules only) and exits 1
// A malformed file never prints a value. Usage errors exit 2.
import { readFileSync } from "node:fs";
import { parseEnvText } from "./env-file.mjs";

const [file, what] = process.argv.slice(2);
if (!file || !what) { console.error("usage: node scripts/lib/env-get.mjs <env file> <NAME | --check>"); process.exit(2); }
let text;
try { text = readFileSync(file, "utf8"); } catch { console.error("env file cannot be read"); process.exit(2); }
const { values, problems } = parseEnvText(text);
if (what === "--check") {
  if (problems.length) { console.error(`ENV FILE NOT ACCEPTED (${problems.length}):\n${problems.map((p) => " - " + p).join("\n")}`); process.exit(1); }
  process.exit(0);
}
if (problems.length) process.exit(1);
if (Object.hasOwn(values, what)) process.stdout.write(values[what]);
