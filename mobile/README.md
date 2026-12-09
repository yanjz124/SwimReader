# SwimReader for Android (and later iOS)

A Capacitor shell: a native window around the SwimReader server. It holds no data and no
FAA credentials. The SWIM queues can have only one consumer (see `SWIM_FEED_HOST` in the
root CLAUDE.md), so the server stays the only thing that talks to SWIM and the app is a
client of it, like a browser.

**Private installs only.** No store listing: the site is login-gated for personal use (FAA
LADD and terms of service), and a public listing would be redistribution.

## Getting the APK

The **Android APK** workflow builds one on every push to `master` that touches `mobile/`,
and on demand (Actions -> Android APK -> Run workflow). Download `SwimReader-apk` from the
run's Artifacts, copy it to the phone, and open it (Android asks once to allow installs from
that app).

Without signing secrets the workflow makes a **debug** APK signed with that runner's
throwaway key: it installs, but the next build will not install over it (uninstall first).
For updates in place, create a keystore once and add four repository secrets:

```bash
keytool -genkeypair -v -keystore swim.keystore -alias swim -keyalg RSA -keysize 2048 -validity 10000
```

```bash
base64 -w0 swim.keystore
```

| secret | value |
|---|---|
| `SWIM_KEYSTORE_B64` | the base64 output above |
| `SWIM_KEYSTORE_PASSWORD` | the store password |
| `SWIM_KEY_ALIAS` | `swim` |
| `SWIM_KEY_PASSWORD` | the key password |

Keep `swim.keystore` somewhere safe outside the repo: losing it means every phone has to
uninstall and reinstall once.

## Signing in

The site's gate is HTTP Basic Auth, and an Android WebView never shows a Basic Auth prompt.
The shell appends `SwimReaderApp` to its user agent, and the server sends that user agent to
`/gate/login` instead of a 401. After one sign-in a session cookie (a year, bound to the
password) carries it. Changing `SWIM_GATE_PASS` signs every device out.

## Building locally

Node 22, Java 21 and the Android SDK (platform 36). From `mobile/`:

```bash
npm ci
```

```bash
npm run apk
```

The APK lands in `android/app/build/outputs/apk/debug/`. To point a build at another
server, change `server.url` and `server.allowNavigation` in `capacitor.config.json`.

## Versions

Capacitor **8.3.x**. Capacitor 9 came out on 2026-11-30 and needs Node 24; move to it once
it has settled.

## Icons

`scripts/make_icons.py` draws the icon and writes both the web icons
(`tools/SwimServer/wwwroot/icons/`) and the Android launcher and splash images. Re-run it
after changing the design, or after `npx cap add android` regenerates the defaults.

## iOS

Room is left for it: `capacitor.config.json` already carries an `ios` block with the same
user agent marker. Adding it needs a Mac with Xcode (`npx cap add ios`), and anything lasting
needs an Apple Developer account ($99/year); a free account's installs expire after 7 days.
Until then the PWA works on iOS for free: open the site in Safari, Share, Add to Home Screen.
