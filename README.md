<div align="center">
  <img src="apps/web/public/presspell-mark.png" width="88" align="middle" alt="Presspell logo" />
  <img src="docs/assets/presspell-wordmark.svg" width="225" align="middle" alt="presspell" />
  <h3>One story. Everywhere.</h3>
  <p>A simpler workflow for modern newsrooms.</p>
  <a href="README_TR.md"><img src="docs/assets/button-tr.svg" width="245" alt="Türkçe dokümantasyonu oku" /></a>
</div>

---

Presspell is a self-hosted newsroom application for collecting articles and preparing distribution across social platforms. Its Spell workflow combines source authorization, content preparation, channel policies and a durable publishing queue.

> **Status:** Local workflows have been tested with fixtures and isolated databases. Real account permissions, device acceptance, production security review and parts of the original specification remain incomplete. Connecting accounts does not enable automatic publishing on every platform.

## Features

- Ingest articles using RSS, manual links or a signed CMS webhook; the initial RSS baseline prevents publishing existing items.
- Extract and version articles, apply channel rules and prepare original images and captions. A workspace can grant standing rights for its own sources.
- Create a 1080 × 1920 PNG from a sanitized mobile article view using isolated, network-disabled Chromium. An unverified capture falls back to a card requiring review.
- Prepare Instagram and Facebook posts through Meta's official integration and send links through a configured Telegram bot.
- Assist with Instagram Stories, WhatsApp and X handoffs. Platform-specific user actions remain necessary.
- Optionally use Gemini's free tier or local Ollama for constrained caption selection. Local processing is available without either.
- Use the responsive Turkish web interface and Android companion. iOS and actual-device sharing need further validation.

## Requirements and quick start

Install Docker Engine with Compose and Node.js 22 or newer. Source development additionally requires pnpm 12.14.0. From the project root:

```sh
node scripts/bootstrap.mjs
docker compose up -d --build --wait
```

Bootstrap generates `.env` with unique secrets and a database password, and does not overwrite an existing file. Open [the setup page](http://127.0.0.1:3000/setup), use `BOOTSTRAP_TOKEN` from your local `.env`, and create the first administrator. Keep secrets private. Local HTTP is intended for localhost only.

For mobile page capture, set `PAGE_CAPTURE_ENABLED=true` in `.env` and start the isolated service:

```sh
docker compose -f docker-compose.yml -f infra/compose.capture.yml --profile capture-offline up -d --build --wait
```

Allow the site's image and stylesheet hosts in workspace settings. Unsupported layouts and inaccessible resources may require source configuration or manual review.

## Configuration and platform limits

Use Settings to configure sources, domains, Spell rights, channel modes and optional Meta/Gemini credentials. Connect Meta and Telegram accounts in the application. Credentials are encrypted; never commit `.env`, private keys, databases or backups. Live publishing is disabled by default.

Meta requires eligible accounts, permissions, an accessible HTTPS callback and, where applicable, public HTTPS media. Remote CMS webhooks also require a reachable HTTPS endpoint. Telegram requires a bot with permission to post to the channel. `scripts/publish_webhook.py` sends signed requests; it does not install a CMS integration.

X uses an assisted intent. WhatsApp Business messaging is not equivalent to WhatsApp Channel or Status publishing. Instagram link stickers and other handoffs require user interaction. Opening a share screen does not establish that a post was published. Platform policies, prices and quotas may change.

## Development and tests

```sh
pnpm install --frozen-lockfile
pnpm db:generate
pnpm typecheck
pnpm lint
pnpm test
```

`pnpm test:e2e` uses Playwright and requires a browser and a running or buildable web server. Some integration tests require isolated PostgreSQL; see [testing](docs/TESTING.md). Do not send test posts to real accounts without authorization.

## Android

Set `JAVA_HOME` to a complete JDK 17 and `ANDROID_HOME` and `ANDROID_SDK_ROOT` to the Android SDK, then run `pnpm mobile:apk`. The ARM64 release APK is signed with a debug key for testing only. Distribution requires a private release key and device validation. See [mobile setup](docs/MOBILE.md).

## Architecture

`apps/web` contains the Next.js UI and API; `apps/worker` handles ingestion and delivery; `apps/mobile` contains the Expo/React Native companion. Shared packages cover authentication, data access, sources, media, captions and publishing adapters. PostgreSQL stores durable jobs and an outbox; Docker Compose runs the stack.

More: [installation](docs/INSTALLATION.md), [Spell automation](docs/SPELL_AUTOMATION.md), [sources](docs/NEWS_SOURCES.md), [security](docs/SECURITY.md), [operations](docs/OPERATIONS.md).

## License

No license has been granted for the project code (`UNLICENSED`). Third-party components retain their respective licenses.
