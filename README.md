# BHORC SDA

An open-source desktop app for running many Steam accounts from one window: Steam Guard codes, confirmations, a proxy for every account and a separate browser for every account.

![Accounts table](docs/screenshots/accounts.png)

## What it does

- **Steam Guard for many accounts.** Codes, trade and market confirmations, maFile import and export, account groups.
- **Confirmations:** trades, market listings, market purchases and API keys. Purchases, API keys and account security changes are confirmed one at a time; an API key only after a warning.
- **A proxy for every account.** An account with a proxy sends all its Steam traffic through it. If that proxy is gone, the account stays offline instead of quietly using your own address. An account you set to "No proxy" connects directly.
- **A browser for every account.** Each account gets its own Chromium profile, on the account's proxy when it has one. With automatic sign-in turned on for the account, the app puts the account's Steam session into the browser when one is available. The proxy's location gives the browser its time zone and language when it can be determined. Start pages and extensions (an unpacked folder or a Chrome Web Store link) are set once for all of them; a start opens the start pages, or the tabs of the previous session if you prefer.
- **Status at a glance:** level, wallet balance, red flag, market and trade restrictions. A status that has never been checked, or whose check has failed, shows "unknown" instead of "OK".
- **Runs in the background:** optional tray icon and launch at system startup.
- English, Ukrainian and Russian interface.

| Confirmations | Proxies | Browser settings |
| --- | --- | --- |
| ![Confirmations window](docs/screenshots/confirmations.png) | ![Proxies](docs/screenshots/proxies.png) | ![Browser page](docs/screenshots/browser.png) |

## Why this one

- **Your address stays yours.** An account with a proxy never falls back to a direct connection, the windows of the built app cannot reach the network at all, and DNS-over-HTTPS is turned off because it would bypass a proxy. See [Privacy](#privacy).
- **You choose when SDA checks for updates.** Automatic checks require your consent. There is no telemetry, analytics, crash reporting or licence check.
- **Open code under MIT.** The rules on this page are in the source, with tests next to those a test can prove.
- **Built for a farm, not for one account:** groups, bulk proxy import, one click to refresh sessions, a table you can sort and trim to the columns you need.

## Download

Installers are on [GitHub Releases](https://github.com/BHORC-Trading-CO/bhorc-sda/releases), with a changelog and SHA-256 sums.

| System | File | Status |
| --- | --- | --- |
| Windows 10 and 11, x64 | `BHORC-SDA-…-windows-x64-Setup.exe` | Supported |
| macOS on Apple Silicon | `BHORC-SDA-…-macos-arm64.zip` | Supported |
| macOS on Intel | build from source | Not tested |
| Linux | — | Not yet: the app builds and passes its tests, but account browsers do not start on Ubuntu 23.10 and later (sandbox restriction) and no installers are built. Planned. |

The builds are not code-signed, so the system may warn on first start:

- **Windows:** if SmartScreen shows "Windows protected your PC", choose "More info", then "Run anyway".
- **macOS:** unpack the archive, move `BHORC SDA.app` to Applications and remove the download flag once:

  ```sh
  xattr -dr com.apple.quarantine "/Applications/BHORC SDA.app"
  ```

Compare the SHA-256 sum of the file with the one published next to it before you run it.

## Updating SDA

**Using 1.1.0 or 1.2.0?** Install a release that includes the updater manually once. Install over the existing Windows copy or replace the Mac app in Applications. Keep your data folder in place.

On first launch choose **Enable** for automatic checks and downloads, or **No thanks**. You can change this later in **Settings → SDA updates**. **Check now** performs a single check and downloads any newer stable release, even if the automatic switch is off.

When the download is verified, read **What’s new** and select **Restart and update**. SDA reopens with your existing accounts and settings. Finish any pending confirmations first. **Install on quit** waits until you actually exit and leaves SDA closed. Hiding the window in the tray keeps SDA running. You can cancel a scheduled install in Settings.

The updater checks a signed release manifest and verifies the downloaded file again before installation. If verification fails, the current version stays in place. The update signature is separate from Windows and Apple code signing. [Release setup and checks](docs/updates.md) are for maintainers.

## Privacy

BHORC SDA does not collect telemetry, analytics or crash reports and does not contact a BHORC server for updates.

What the app does send, and where:

- With automatic updates enabled, the main process contacts GitHub at startup and every six hours, including in the tray. With the switch off, only **Check now** starts an update request. These direct HTTPS requests go to `api.github.com`, `github.com` and GitHub release storage. GitHub sees your IP address, the SDA user agent and the requested release files, including the target platform. SDA sends no Steam data, account cookies, proxy credentials or device identifier. Turn the switch off to cancel an automatic download and discard any pending update.
- Requests to Steam for an account with a proxy go through that proxy. An account whose linked proxy is missing stays offline. An account you set to "No proxy" connects from your own address.
- To give an account's browser the time zone and language of its proxy, the app asks [ipwho.is](https://ipwho.is/) where the proxy is. The app makes the request itself before the browser starts, through that proxy, and it carries nothing about your accounts. The answer is saved, so normally it is asked once per proxy; a failed lookup is repeated on the next browser start, and changing the proxy's address clears the saved answer.
- Account browsers load the start pages listed on the Browser page and whatever you open in them, through the account's proxy when it has one.
- The windows of the built app have no network access. Avatars and item icons are fetched by the main process, through the account's proxy when it has one.
- Chromium for account browsers is downloaded from Google's public snapshot storage, from your own address, when the build does not already contain it. The request carries nothing about your accounts.
- When the Browser page lists extensions added from a Chrome Web Store link and automatic extension updates are on, SDA asks Google's extension update server for new versions about a minute after it starts and every 4 hours, and whenever you press **Check for updates** there, from your own address. Google sees your IP address, the extension IDs and their versions, and nothing about your accounts.
- A new installation comes with the QuickTrade site as a start page and the [QuickTrade.skin](https://chromewebstore.google.com/detail/quicktradeskin/clfbmigopfeojlpeejifcielhngijbpg) extension, downloaded from Google on the first start from your own address. The extension runs in every account's browser and has access to cookies and to steamcommunity.com, cs.money, csfloat.com and app.quicktrade.skin. Remove either one on the Browser page if you do not want it.
- DNS-over-HTTPS is off, in the app and in every account browser.

How this was checked: the code went through a security audit before it was opened; outgoing connections were reviewed with Claude Code, an AI coding assistant, and measured on running builds by listing the connections of the app's processes. What was found was fixed. Proxy routing, the windows' request filter, the DNS settings, the handling of imported data and the check of who sends internal messages are covered by automated tests next to the code.

What this does not cover:

- Steam sees the requests the app makes for your accounts, and your proxy provider carries that traffic.
- Extensions you add to account browsers can read the sessions in those browsers. Add only ones you trust.
- Data on disk is not encrypted, see [Where data lives](#where-data-lives).
- Developer Tools can be opened in the app's windows, and those windows hold account data, secrets included. Do not paste into that console anything you do not understand.

The code is open so that you do not have to take our word for any of this.

## Community and support

- News and discussion: [t.me/BHORC_Trade](https://t.me/BHORC_Trade)
- Bugs and ideas: [GitHub Issues](https://github.com/BHORC-Trading-CO/bhorc-sda/issues). Never attach maFiles, passwords, `config.json` or anything from the data folder.

## Status

Beta. See [CHANGELOG.md](CHANGELOG.md) for what changed and for the known limits of the current version.

## Build from source

Use Node.js 20 or 22 (CI builds with 20). On macOS, install the Xcode Command Line Tools for the app swap helper, install Python 3.11 and set `PYTHON=python3.11` for node-gyp before installing dependencies or building:

```sh
export PYTHON=python3.11
```

Clone this repository and run these commands from its root:

```sh
npm ci
npm start
```

`npm start` runs the development app. To build installers and verify the packaged dependencies:

```sh
npm run make
npm run verify:package
```

Packaged app is under `out/BHORC SDA-<platform>-<arch>/`, installers and archives from `npm run make` under `out/make/`. On macOS the bundle is `BHORC SDA.app`. Forge copies external modules into the packaged app through the `packageAfterPrune` hook; the module list is in `webpack/externals.js`.

Local builds without a verification key show updates as disabled. See [the update guide](docs/updates.md) for signing and testing.

On arm64 macOS, the first account-browser start downloads native Chromium. Later starts reuse the cached download.

## Where data lives

The application keeps the folder name `trademanager-open-source` for compatibility with existing installations. Rebranding does not move or rename it.

| OS | Data directory |
| --- | --- |
| Windows | `%APPDATA%\trademanager-open-source` |
| macOS | `~/Library/Application Support/trademanager-open-source` |
| Linux | `$XDG_CONFIG_HOME/trademanager-open-source`, or `~/.config/trademanager-open-source` when unset |

This directory contains the `electron-store` configuration (`config.json`), account data, maFiles, proxies, groups, browser profiles, pending authenticators, and Chromium cache.

Data, including maFiles and passwords, is currently stored **unencrypted on disk**. Keep the machine secure and protect access to this directory and its backups.

## Credits

Fork of [rawr111/trademanager-open-source](https://github.com/rawr111/trademanager-open-source), originally created by Mikhail Gladkikh (rawr111). The upstream project declared the MIT license in `package.json` from its first code commit (`a438367`; the repository root commit is `519740f`), but did not include a LICENSE file.

## License

[MIT](LICENSE). Copyright (c) 2023 Mikhail Gladkikh (rawr111) and Copyright (c) 2026 BHORC.
