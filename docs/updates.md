# Releasing in-app updates

Users of 1.1.0 and 1.2.0 must install the first updater-enabled release once. Keep the Windows Squirrel ID `ElectronStarter`, executable `trademanager.exe`, Mac bundle ID `co.bhorc.sda` and data folder `trademanager-open-source` unchanged.

## Signing key

The release workflow embeds the Ed25519 public key from `scripts/update-public-key.txt`. The private key stays on the maintainer’s machine, outside the checkout. Back it up securely. The manifest signature is independent of OS code signing. For the first install, users still need to trust the installer and its distribution channel.

Keep the same key across versions. A new key alone would strand previous installations. Plan a signed transition release before changing it. If the private key is compromised, stop releases and distribute a trusted replacement manually. For a separate test channel, `node scripts/signUpdate.js keygen /absolute/private/path/test.pem` creates a fresh key and prints its base64 SPKI public key.

## From draft to publication

1. Bump the application version and add its dated section to CHANGELOG.md. Run the release workflow on the reviewed commit with the corresponding stable tag. It builds both platforms and leaves a **draft**. Confirm that its target is the reviewed commit.
2. On the signing machine use a clean checkout of that exact commit. Download the draft into a new directory. Check all four packages against the successful build artifacts, including the version and public key inside the app. Verify that the binaries came from the expected build before signing.
3. Run the local signer with the directory and key file. It uses only Node built-ins, verifies the key pair, reads the release notes from the checkout and hashes the two Windows packages, RELEASES and the Mac ZIP. It writes `sda-update.json` with the signed channel, version, notes, file names, byte lengths and SHA-256 digests. The private key stays local.
4. Upload that manifest to the same draft. Verify its signature, checksums and target again before publishing the release as stable. A missing manifest prevents older clients from updating.

```sh
tag="v$(node -p "require('./package.json').version")"
dir="$(mktemp -d)"
gh release download "$tag" --dir "$dir"
# Verify the files and signing checkout before continuing.
node scripts/signUpdate.js "$dir" /absolute/private/path/sda-release.pem
gh release upload "$tag" "$dir/sda-update.json"
```

On a clean GitHub-hosted Windows runner the release workflow installs the pinned public 1.2.0 baseline, applies the new full package with the installed Squirrel updater, starts the new executable, and checks its window and synthetic settings. This exercises the installer and restart. Version 1.2.0 has no in-app update button, so test the full UI flow separately with two updater-enabled versions.

The app accepts only a newer stable tag from this repository and ignores download URLs in release metadata.

- **Windows x64** builds a [local Squirrel feed](https://github.com/Squirrel/Squirrel.Windows/blob/develop/src/Squirrel/UpdateManager.CheckForUpdates.cs) from the verified full package. The SHA-1 in that feed is for Squirrel compatibility. The updater runs the installed Update.exe against this directory and uses the existing executable name when restarting.
- **Apple Silicon** uses a signed ZIP because [Squirrel.Mac requires a code-signed app](https://www.electronjs.org/docs/latest/api/auto-updater#macos). SDA extracts the verified ZIP beside the current app, checks its bundle identifier, version, executable and helper, then swaps the bundles atomically with the installed helper. The parent directory must be writable and support the swap. Running from a translocated path is unsupported. The installer does not change quarantine settings or request elevation. A successful swap does not prove that the new build starts, so verify launch before shipping.

## Test before publishing

Use test keys, a disposable OS profile and synthetic accounts. Keep test releases out of the public stable feed. For a local build set `SDA_UPDATE_PUBLIC_KEY` to the test public key before `npm run make`. Run `npm test -- --runInBand` and `npm run verify:package`. For end-to-end testing, use a test-only checkout pointing the update source in `electron/components/Updates/github.ts` at a controlled test repository, or simulate GitHub responses in an isolated copy of the packaged app. Never add a runtime feed or key override to a release.

1. Install version N using Setup.exe on Windows or move the Mac app to a writable Applications directory. Verify no update traffic before consent and after disabling the switch, including a restart. Check once manually.
2. Offer a signed N+1, confirm the notes and click **Restart and update**. Check the version after relaunch and compare accounts, proxies, groups, links and settings. Check startup shortcuts on Windows.
3. Repeat with **Install on quit**. Closing to tray must keep the original version running. A real quit should install without reopening. Check N+1 on the next launch.
4. Try a foreign key, changed download, older tag and interrupted connection. Check that the old copy still works, that no invalid file is installed and that a retry succeeds.
