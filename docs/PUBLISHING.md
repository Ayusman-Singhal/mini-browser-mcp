# Publishing a release

Nothing is published by building locally. A version tag (step 5) publishes to npm and GitHub
automatically from CI; the store listings (Chrome Web Store, Edge, Firefox Add-ons) still need
the maintainer's own accounts and hand submission.

## 1. Version and build

1. Bump the version: `npm version <x.y.z> --no-git-tag-version`, and the same version in
   `extension/manifest.json` (`build.py` refuses to build when they differ).
2. Move the CHANGELOG entry under the new version.
3. Run the checks: `npm test`, `npm run test:browser`, `NODEBUG=1 npm run test:browser`.
4. `python build.py` writes:
   - `dist/mini-browser-mcp-<version>-chrome.zip`: the Chrome Web Store upload (also Edge Add-ons).
   - `dist/mini-browser-mcp-<version>-firefox.xpi`: the Firefox Add-ons (AMO) upload.

## 2. npm (the server)

Automatic on a version tag (see step 5), via `.github/workflows/release.yml`, using
[trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC): **no npm token, no
GitHub secret, no 2FA bypass** — a long-lived publish token is a standing credential, so it is
not used here. The short-lived OIDC token the workflow mints is scoped to this one workflow
file in this one repository, and npm attaches provenance automatically.

One-time setup on npmjs.com: package `mini-browser-mcp` > Settings > Trusted Publisher >
GitHub Actions, with exactly:

- Organization or user: `Ayusman-Singhal`
- Repository: `mini-browser-mcp`
- Workflow filename: `release.yml` (filename only, full path's directory omitted)
- Environment name: leave blank
- Allowed actions: allow direct `npm publish` (unless you want every CI publish staged
  for manual approval on npmjs.com instead)

All fields are case-sensitive, and npm does not validate the config when saved. A new config
expires if the first successful publish does not happen within 2 days — configure it, then
push the tag promptly. After the first successful publish, harden the package: Settings >
Publishing access > "Require two-factor authentication and disallow tokens", and revoke any
automation tokens you no longer need.

Manual fallback:

```
npm publish
```

`package.json` `files` limits the package to the server, the extension source, `build.py`, README and LICENSE.
Users run it with `npx -y mini-browser-mcp`.

## 3. Chrome Web Store (one-time US$5 fee)

Free alternatives for Chromium browsers: Edge Add-ons (below), and the Chrome zip on the GitHub release,
which users unzip and load with "Load unpacked" (Chrome, Brave, Vivaldi, Opera).

1. Developer dashboard: https://chrome.google.com/webstore/devconsole (one-time US$5 registration fee).
2. New item > upload `dist/mini-browser-mcp-<version>-chrome.zip`.
3. Fill in the listing from [store/chrome-web-store.md](store/chrome-web-store.md): description, category,
   single purpose, the justification for every permission, and the data usage answers.
4. Privacy policy URL: `https://github.com/Ayusman-Singhal/mini-browser-mcp/blob/main/PRIVACY.md`.
5. Screenshots: 1280x800 or 640x400 PNG or JPEG. [store/README.md](store/README.md) lists the shots to take.
6. Expect a longer review: the extension asks for `debugger` and access to all sites.

After it is published, the extension id is fixed. The server pairs with the first `chrome-extension://`
origin it sees; users who switch from the unpacked extension to the store one delete
`~/.mini-browser-mcp/allowed-origins.json` once.

## 3b. Edge Add-ons (free)

Partner Center: https://partner.microsoft.com/dashboard/microsoftedge (free registration with a Microsoft
account). New extension > upload the same `dist/mini-browser-mcp-<version>-chrome.zip`, and use the same
listing text, privacy policy URL and screenshots as the Chrome Web Store.

## 4. Firefox Add-ons (AMO, free)

Two ways:

- **Listed** (on addons.mozilla.org, with automatic updates): https://addons.mozilla.org/developers/addon/submit/
  > upload `dist/mini-browser-mcp-<version>-firefox.xpi`. Listing text: [store/firefox-amo.md](store/firefox-amo.md).
  AMO asks for the source code when a package is minified or built; this one is neither, so the upload is the source.
- **Unlisted** (signed file you host yourself, for example on GitHub releases): create API credentials at
  https://addons.mozilla.org/developers/addon/api/key/, then either sign locally
  (`WEB_EXT_API_KEY=... WEB_EXT_API_SECRET=... python build.py --sign`; the signed `.xpi` lands in
  `dist/signed/`) or let the release workflow sign it. Release Firefox and Zen install the signed file
  without changing `xpinstall.signatures.required`; the unsigned `.xpi` from a plain `build.py` run
  installs only with that setting off (or as a temporary add-on).

  For the workflow: add the credentials as the `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` repository
  secrets (Settings > Secrets and variables > Actions). `release.yml` detects them, runs
  `build.py --sign` and attaches Mozilla's signed package instead of the unsigned one; without them
  it attaches the unsigned `.xpi` and says so in the log. A signing failure (for example wrong
  credential values) warns and attaches the unsigned package rather than blocking the npm and
  GitHub release — check the step log, fix the secrets, and sign locally to replace the asset. Unlike npm there is no OIDC trusted
  publishing for AMO, so these are long-lived account credentials: anyone holding them can sign and
  upload versions, so keep them only in repo secrets (never in code or chat) and rotate them if
  they leak.

The add-on id is `mini-browser-mcp@ayusman-singhal.github.io` (`browser_specific_settings.gecko.id` in the
manifest). AMO ties the listing to it: never change it after the first upload.

## 5. GitHub release

Automatic: pushing a `v<version>` tag runs `.github/workflows/release.yml`, which runs the tests,
builds both browser packages, signs the Firefox package when the step-4 secrets are configured,
publishes to npm (step 2) and creates the GitHub release with the Chrome zip and the Firefox
`.xpi` attached and the CHANGELOG entry as notes. The workflow refuses to run when the tag and
`package.json` disagree.

So a release is: bump both versions, move the CHANGELOG entry, commit, then
`git tag v<version> && git push origin v<version>`. Pushing `main` alone publishes nothing: CI
only tests and builds, and the build output in `dist/` never leaves the runner.
