// Render pitch/deck.html to pitch/pitch-deck.pdf with a headless Chromium
// (Chrome or Edge). Fills in the real test count and the preprod deployment.
//   node pitch/build.mjs            (from the repository root)
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

// Real numbers only: count the Aiken tests in the sources.
const validators = join(root, "on-chain", "validators");
const aikenTests = readdirSync(validators)
  .filter((f) => f.endsWith(".ak"))
  .map((f) => (readFileSync(join(validators, f), "utf8").match(/^test /gm) ?? []).length)
  .reduce((a, b) => a + b, 0);

const short = (s) => (s.length > 40 ? `${s.slice(0, 22)}…${s.slice(-12)}` : s);
const depPath = join(root, "deployments", "preprod.json");
let rows = "<tr><th>Deployment</th><td>Pending: run <code>just -f off-chain/Justfile cli deploy</code></td></tr>";
if (existsSync(depPath)) {
  const dep = JSON.parse(readFileSync(depPath, "utf8"));
  const s = dep.scripts ?? {};
  const tx = dep.transactions ?? {};
  const keys = Object.keys(tx);
  const first = (prefix) => keys.find((k) => k.startsWith(prefix));
  const last = (prefix) => [...keys].reverse().find((k) => k.startsWith(prefix));
  const story = [
    ["Tx: fee settings launched", first("launchSettings")],
    ["Tx: position script registered", first("registerPosition")],
    ["Tx: stream issued", first("mint:")],
    ["Tx: stream bought by a second wallet", first("buy:")],
    ["Tx: final claim, token pair burned", last("claim:")],
  ];
  const entries = [
    ["Vesting script (ContractsLibrary)", s.vestingAddress],
    ["Position policy id (new)", s.positionPolicy],
    ["Market script (new)", s.marketAddress],
    ["Fee settings (ContractsLibrary)", s.settingsAddress],
    ...story.map(([label, key]) => [label, key && tx[key]]),
  ].filter(([, v]) => v);
  rows = entries.map(([k, v]) => `<tr><th>${k}</th><td><code>${short(String(v))}</code></td></tr>`).join("\n    ");
}

const html = readFileSync(join(here, "deck.html"), "utf8")
  .replace("{{AIKEN_TESTS}}", String(aikenTests))
  .replace("{{PREPROD_ROWS}}", rows);
const filled = join(here, "deck.filled.html");
writeFileSync(filled, html);

const browsers = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);
const browser = browsers.find((b) => existsSync(b));
if (!browser) throw new Error("No Chrome/Edge found; set CHROME_PATH");

const out = join(here, "pitch-deck.pdf");
execFileSync(browser, [
  "--headless=new",
  "--disable-gpu",
  "--no-pdf-header-footer",
  `--print-to-pdf=${out}`,
  pathToFileURL(filled).href,
], { stdio: "inherit" });
console.log(`Wrote ${out} (${aikenTests} Aiken tests counted)`);
