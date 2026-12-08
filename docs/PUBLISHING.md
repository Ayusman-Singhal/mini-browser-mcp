# Publishing a release

Everything here needs the maintainer's own accounts; nothing is published by the build.

## 1. Version and build

1. Bump the version: `npm version <x.y.z> --no-git-tag-version`, and the same version in
   `extension/manifest.json` (`build.py` refuses to build when they differ).
2. Move the CHANGELOG entry under the new version.
3. Run the checks: `npm test`, `npm run test:browser`, `NODEBUG=1 npm run test:browser`.
4. `python build.py` writes:
   - `dist/mini-browser-mcp-<version>-chrome.zip`: the Chrome Web Store upload (also Edge Add-ons).
   - `dist/mini-browser-mcp-<version>-firefox.xpi`: the Firefox Add-ons (AMO) upload.

## 2. npm (the server)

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
  https://addons.mozilla.org/developers/addon/api/key/, then
  ```
  WEB_EXT_API_KEY=... WEB_EXT_API_SECRET=... python build.py --sign
  ```
  The signed `.xpi` lands in `dist/signed/`. Release Firefox and Zen install it without changing
  `xpinstall.signatures.required`.

The add-on id is `mini-browser-mcp@ayusman-singhal.github.io` (`browser_specific_settings.gecko.id` in the
manifest). AMO ties the listing to it: never change it after the first upload.

## 5. GitHub release

Tag the commit (`git tag v<version> && git push origin v<version>`), then on GitHub: Releases > Draft a new
release > pick the tag, paste the CHANGELOG entry, and attach the Chrome zip and the signed Firefox `.xpi`.
