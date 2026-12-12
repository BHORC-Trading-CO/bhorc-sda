// Exercise the same local Squirrel feed used by the updater on a fresh,
// disposable Windows release runner. Never install over an existing user copy.
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");
const { verificationKey } = require("./signUpdate");
const { version } = require("../package.json");

const baseline = "https://github.com/BHORC-Trading-CO/bhorc-sda/releases/download/v1.2.0/BHORC-SDA-v1.2.0-windows-x64-Setup.exe";
const baselineSHA256 = "10dc1eae5280038aae6db2361991de6221008b2e44b6de830fd90fab27b67848";

async function digest(file, algorithm) {
  const hash = crypto.createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function main() {
  assert.equal(process.platform, "win32");
  assert.equal(process.env.SDA_RUNNER_ENVIRONMENT, "github-hosted");
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  const home = path.join(process.env.LOCALAPPDATA, "ElectronStarter");
  const data = path.join(process.env.APPDATA, "trademanager-open-source");
  assert(!fs.existsSync(home) && !fs.existsSync(data), "requires a clean CI profile");
  const temp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, "sda update "));
  const setup = path.join(temp, "Setup.exe");
  const updater = path.join(home, "Update.exe");
  const options = { timeout: 300000, windowsHide: true, stdio: "inherit" };
  execFileSync("curl.exe", ["--fail", "--location", "--silent", "--show-error", "--retry", "3", baseline, "-o", setup], options);
  assert.equal(await digest(setup, "sha256"), baselineSHA256);
  execFileSync(setup, ["-s"], options);
  assert(fs.existsSync(path.join(home, "app-1.2.0", "trademanager.exe")), "missing baseline executable");
  console.log("Installed the public 1.2.0 package");

  fs.mkdirSync(data, { recursive: true });
  const config = path.join(data, "config.json");
  const seed = { language: "uk", automaticUpdateChecks: false, groups: {
    sample: { id: "sample", name: "Update QA", number: 1, deleted: false },
  } };
  fs.writeFileSync(config, JSON.stringify(seed));
  const feed = path.join(temp, "local feed");
  fs.mkdirSync(feed);
  const name = `ElectronStarter-${version}-full.nupkg`;
  const file = path.join(feed, name);
  fs.copyFileSync(path.resolve("out/make/squirrel.windows/x64", name), file);
  const checksum = (await digest(file, "sha1")).toUpperCase();
  fs.writeFileSync(path.join(feed, "RELEASES"), `${checksum} ${name} ${fs.statSync(file).size}\n`);
  execFileSync(updater, ["--update", feed], options);

  const installed = path.join(home, "app-" + version);
  const app = path.join(installed, "resources/app");
  assert.equal(JSON.parse(fs.readFileSync(path.join(app, "package.json"))).version, version);
  assert(fs.readFileSync(path.join(app, ".webpack/main/index.js"), "utf8").includes(verificationKey()));
  // Squirrel waits for the caller to exit, so launch it from a short-lived parent.
  execFileSync(process.execPath, ["-e", `
    const child = require("node:child_process").spawn(process.argv[1],
      ["--processStartAndWait", "trademanager.exe"], { detached: true, stdio: "ignore" });
    child.unref();
  `, updater], options);
  const check = () => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Get-Process -Name trademanager -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -ExpandProperty Path; exit 0"],
    { encoding: "utf8", timeout: 15000 }).toLowerCase().includes(path.join(installed, "trademanager.exe").toLowerCase());
  let opened = false;
  for (let i = 0; i < 30 && !opened; i++) {
    await sleep(1500);
    opened = check();
  }
  assert(opened, "updated executable did not open a window");
  await sleep(2500);
  assert(check(), "updated window closed unexpectedly");
  const current = JSON.parse(fs.readFileSync(config, "utf8"));
  for (const [k, value] of Object.entries(seed)) assert.deepEqual(current[k], value);
  console.log(`Squirrel 1.2.0 -> ${version} opened the updated window, preserved the test group, language and update preference`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
