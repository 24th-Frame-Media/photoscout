# PhotoScout Mobile (Flutter for iOS & Android)

PhotoScout ships a shared native **Flutter** application in `mobile/` that talks directly to your self-hosted PhotoScout OpenAPI backend (no WebView wrapper).

---

## Features & Architecture

- **Server setup & validation**: Connects to any self-hosted PhotoScout URL and verifies compatibility via `GET /api/version` before persisting it.
- **Native mobile token auth**: Supports local username/password sign-in or registration (`POST /api/auth/mobile/login`, `POST /api/auth/mobile/register`), passwordless 6-digit email OTP (`POST /api/auth/email/start` + `POST /api/auth/mobile/email/verify`), or scoped API keys (`X-API-Key`).
- **Secure token storage & rotation**: Stores `access_token`, `refresh_token`, and API keys via `flutter_secure_storage`, automatically coalesces concurrent `401` refreshes through `POST /api/auth/mobile/refresh`, and revokes grants on logout.
- **Interactive Map**: OpenStreetMap tiles (`flutter_map`) with toggleable layers for **Spots**, **Places**, **OSM Candidates** (with inline **Enrich with AI** and **Promote** actions), **Events**, and **Fires** (`/api/fires`).
- **Spots, Places & AI Scouting**: Browse spots/places/candidates, view spot photos, inspect solar lighting windows (`/api/spots/:id/light`, `/api/spots/:id/shoot-plan`), and trigger AI enrichment (`/api/spots/:id/enrich`).
- **Events & Motorsport Calendar**: Browse scraped events with category, vehicle-type, and discipline badges (`Rally`, `Track Day`, `Drift`, `JDM & Imports`, etc.), star/hide actions, and RSVPs (`Going` / `Interested`).
- **Plan Shoot**: Sun position and camera-bearing alignment calculator backed directly by `/api/light` and `/api/light/bearing`.

---

## 1. Local Development & Testing

Run checks using either a local Flutter installation or Nix (`nix-shell -p flutter`):

```bash
# Static analysis & widget/API unit tests
node scripts/mobile.mjs analyze
node scripts/mobile.mjs test

# Or directly in mobile/
cd mobile
flutter pub get
flutter analyze
flutter test
```

### Android Builds & Install

```bash
# Build debug & release APKs (automatically uses nix-shell -p flutter if flutter is not on PATH)
npm run mobile:build

# Install debug APK onto a connected Android device/emulator via adb
npm run mobile:install

# Optional: bake a default server URL at build time
PHOTOSCOUT_SERVER_URL=https://photoscout.example.com npm run mobile:build
```

### iOS Builds (macOS + Xcode)

```bash
cd mobile
flutter build ios --release --no-codesign
# Optional default URL:
flutter build ios --release --no-codesign --dart-define=PHOTOSCOUT_SERVER_URL=https://photoscout.example.com
```

---

## 2. Installing on Devices Without App Store Fees

### Android
Download `PhotoScout-release.apk` (or `PhotoScout-debug.apk`) from [**GitHub Releases**](https://github.com/kapsikkum/photoscout/releases/latest) or build locally (`mobile/build/app/outputs/flutter-apk/`).

### iOS (Sideloading)
GitHub Actions builds an unsigned IPA (`PhotoScout-unsigned.ipa`) on `macos-14` and attaches it to releases. Install via:
- **AltStore / SideStore**: Open `PhotoScout-unsigned.ipa` in AltStore/SideStore to sign with your free Apple ID.
- **Sideloadly**: Drag `PhotoScout-unsigned.ipa` into Sideloadly over USB.
- **Xcode Personal Team**: Open `mobile/ios/Runner.xcworkspace`, pick your Personal Team under **Signing & Capabilities**, and click **Run**.

---

## 3. GitHub Actions CI/CD (`.github/workflows/mobile.yml`)

- Runs `flutter analyze` and `flutter test` on changes under `mobile/**` or `.github/workflows/mobile.yml`.
- Builds `PhotoScout-debug.apk`, `PhotoScout-release.apk`, and `PhotoScout-unsigned.ipa`.
- Publishes release artifacts when pushing to `master`, tagging `v*`, or triggering `workflow_dispatch`.

### Release Signing Notes (Manual Step)
- **Android Play Store / custom signing**: Add a `mobile/android/key.properties` signing config if publishing to Google Play.
- **iOS TestFlight / App Store**: Configure an Apple Developer certificate + provisioning profile in `mobile/ios/Runner.xcworkspace` (default CI builds `--no-codesign` for free sideloading).
