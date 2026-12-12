// Run only after both builds have finished. No npm dependencies or network access.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { pipeline } = require("stream/promises");

function publicKey(key) {
  return crypto.createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");
}

async function signUpdate(dir, version, notes, key, expectedPublicKey) {
  if (key.asymmetricKeyType !== "ed25519" || publicKey(key) !== expectedPublicKey) {
    throw new Error("The release signing key does not match the public key in the app");
  }
  if (!/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(version) || !notes.trim() || notes.length > 32768) {
    throw new Error("Expected a stable version and up to 32768 characters of release notes");
  }
  const files = {};
  for (const name of [
    `ElectronStarter-${version}-full.nupkg`, `BHORC-SDA-v${version}-macos-arm64.zip`,
    `BHORC-SDA-v${version}-windows-x64-Setup.exe`, "RELEASES",
  ]) {
    const file = path.join(dir, name);
    const size = fs.statSync(file).size;
    if (size === 0 || size > 1024 ** 3) throw new Error("Invalid update size");
    const hash = crypto.createHash("sha256");
    await pipeline(fs.createReadStream(file), hash);
    files[name] = { size, sha256: hash.digest("hex") };
  }
  const payload = JSON.stringify({ channel: "bhorc-sda/stable/1", version, notes, files });
  const signature = crypto.sign(null, Buffer.from(payload), key).toString("base64");
  fs.writeFileSync(path.join(dir, "sda-update.json"), JSON.stringify({ payload, signature }), { flag: "wx" });
}

function verificationKey() {
  const value = fs.readFileSync(path.join(__dirname, "update-public-key.txt"), "utf8").trim();
  const key = crypto.createPublicKey({ type: "spki", format: "der", key: Buffer.from(value, "base64") });
  if (key.asymmetricKeyType !== "ed25519" || key.export({ type: "spki", format: "der" }).toString("base64") !== value) {
    throw new Error("Invalid release verification key");
  }
  return value;
}

async function main() {
  const [, , command, file] = process.argv;
  if (command === "public-key") return console.log(verificationKey());
  if (command === "keygen" && file) {
    const { privateKey } = crypto.generateKeyPairSync("ed25519");
    fs.writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { flag: "wx", mode: 0o600 });
    return console.log(publicKey(privateKey));
  }
  if (!command || !file) throw new Error("Usage: node scripts/signUpdate.js <verified-release-directory> <private-key-file>");
  const version = require("../package.json").version;
  const changelog = fs.readFileSync(path.join(__dirname, "../CHANGELOG.md"), "utf8");
  const section = changelog.split(/^## /m).find(part => part.startsWith(version + " "));
  if (!section) throw new Error("Missing release notes");
  const notes = section.slice(section.indexOf("\n") + 1).trim();
  const key = crypto.createPrivateKey(fs.readFileSync(file));
  await signUpdate(command, version, notes, key, verificationKey());
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { signUpdate, publicKey, verificationKey };
