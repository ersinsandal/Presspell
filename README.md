<div align="center">
  <img src="apps/web/public/presspell-mark.png" width="100" align="middle" alt="Presspell logo" />
  <img src="docs/assets/presspell-wordmark.svg" width="255" align="middle" alt="presspell" />

  <h1>The newsroom's next move, made simpler.</h1>

  <p><strong>One story. One workflow. A world of channels.</strong></p>
  <p>Presspell brings article discovery, visual preparation and social distribution together in a focused, self-hosted newsroom.</p>

  <a href="README_TR.md"><img src="docs/assets/button-tr.svg" width="245" alt="Türkçe dokümantasyonu oku" /></a>

  <br /><br />
  <img src="https://img.shields.io/badge/Newsroom-Self--hosted-5b3de4?style=for-the-badge" alt="Self-hosted newsroom" />
  <img src="https://img.shields.io/badge/Workflow-Spell-315cf2?style=for-the-badge" alt="Spell workflow" />
  <img src="https://img.shields.io/badge/Story-1080%20%C3%97%201920-7d32d9?style=for-the-badge" alt="1080 by 1920 Story" />
  <br />
  <img src="https://img.shields.io/badge/Next.js-Web%20%26%20API-20243d?style=flat-square&logo=nextdotjs" alt="Next.js" />
  <img src="https://img.shields.io/badge/PostgreSQL-Durable%20Jobs-4169e1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Docker-Compose-2496ed?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose" />
  <img src="https://img.shields.io/badge/Expo-Mobile%20Companion-1b1f35?style=flat-square&logo=expo" alt="Expo" />
</div>

---

## App preview

<table>
  <tr>
    <td align="center"><strong>Newsroom</strong><br /><img src="docs/assets/screenshots/newsroom-mobile.png" width="260" alt="Mobile newsroom and article list" /></td>
    <td align="center"><strong>Article sharing</strong><br /><img src="docs/assets/screenshots/sharing-mobile.png" width="260" alt="Article sharing and Spell entry" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Platform selection</strong><br /><img src="docs/assets/screenshots/platforms-mobile.png" width="260" alt="Platform selection and sharing controls" /></td>
    <td align="center"><strong>Spell mode</strong><br /><img src="docs/assets/screenshots/spell-mobile.png" width="260" alt="Spell mode and prepared channel actions" /></td>
  </tr>
</table>

---

## A newsroom deserves a better workflow

A story is written once, but the work around it rarely ends there. An editor collects the link, finds the right image, prepares a vertical visual, adapts the caption, switches between platforms and keeps track of what actually happened. Presspell brings those steps into one workspace so the journalist can focus on the story while the system handles the repeatable preparation.

**Presspell is designed around one simple idea:** take a published article from its source, turn it into channel-ready material and make the next action obvious. RSS, a manually pasted URL and a signed webhook feed the same workflow. Spell brings the resulting jobs together, while each destination retains its own real platform requirements.

> [!IMPORTANT]
> Presspell is an actively developed application. Local workflows have been tested with fixtures and isolated databases, but real account permissions, mobile-device acceptance, a production security review and parts of the original specification remain open. Automation depends on platform capabilities, credentials, settings and permissions; connecting accounts does not make every channel publish automatically.

## Contents

- [The Presspell experience](#the-presspell-experience)
- [Spell mode](#spell-mode)
- [Channels and practical limits](#channels-and-practical-limits)
- [Architecture and data flow](#architecture-and-data-flow)
- [Technology stack](#technology-stack)
- [Getting started](#getting-started)
- [Connecting your newsroom](#connecting-your-newsroom)
- [Security and operational design](#security-and-operational-design)
- [Mobile companion](#mobile-companion)
- [Development and testing](#development-and-testing)
- [Repository structure](#repository-structure)
- [Project status and documentation](#project-status-and-documentation)

---

## The Presspell experience

### Bring the story in

- **RSS monitoring** discovers new items from configured, verified feeds. The initial baseline records existing items without sending the back catalogue out as new posts.
- **Manual link import** lets an editor paste a published URL, with source and host checks applied before processing.
- **Signed webhook intake** accepts a CMS event using an HMAC signature, timestamp checks and event deduplication. The CMS must actually be configured to send the event; RSS remains available when that is not possible.
- **Article extraction and versioning** preserve structured article content, source references and a current version so distribution jobs can be checked against the story they were prepared from.

### Prepare channel-ready material

- **Story visual:** the optional capture profile renders a sanitized mobile article view as a 1080 × 1920 PNG in a network-isolated Chromium container. The capture checks the article title and lead image; unsupported or unverifiable capture falls back to a reviewable card.
- **Original image and caption:** Instagram feed preparation uses the article image. Long text can be reduced to selected source sentences to fit the platform's caption limit. Optional Gemini free-tier or local Ollama assistance is configured by the operator; local processing is available without either.
- **Source-based permission:** a workspace can record standing rights for sources it is authorized to publish. This reduces repetitive rights prompts for eligible new work while retaining review and policy checks.
- **Visible outcomes:** preparation, review, scheduling, handoff, publication and uncertain outcomes are represented as distinct states. Opening an external share screen is not treated as proof of publication.

### Keep the controls close

Presspell combines a focused newsroom screen with settings for sources, social connections, channel preferences, Spell, accounts and diagnostics. Authorized users can inspect the underlying draft and adjust configuration when a story or channel needs attention.

## Spell mode

**Spell is the coordination layer behind “one story, everywhere.”** It gathers eligible jobs for an article, displays channel status and offers direct actions for the next available step.

1. **A story arrives** through RSS, a manual URL or an authenticated CMS event.
2. **The worker prepares** the content, media and channel-specific jobs according to configured sources and rules.
3. **Spell surfaces the action:** approve eligible automatic jobs, open a supported handoff, or show the configuration/review needed.
4. **The system tracks the result** without claiming success when a platform has not confirmed it.

Standing source rights can authorize eligible new jobs without repeating the same image-rights question. Removed or changed stories, invalid media, explicit review rules, scheduling restrictions and missing account permissions still need attention. Automatic live publishing is disabled by default.

## Channels and practical limits

| Destination | Presspell workflow | What still depends on the platform or operator |
| --- | --- | --- |
| **Instagram feed** | Prepare the original image and caption; use the official Meta publishing path for eligible connected accounts or an assisted handoff where configured. | Meta permissions, account type and public HTTPS media are required for API publishing; assisted sharing depends on the device. |
| **Instagram Story** | Prepare a vertical PNG and offer a device sharing flow. The Android companion includes a Story sharing bridge. | Availability depends on the device and Instagram setup; adding a clickable link sticker and final publication remain user actions. |
| **Facebook Page** | Prepare a Page photo or link job and use the official Meta integration. | An authorized Page, required permissions and live publishing configuration are needed. |
| **Telegram channel** | Queue the article link for a configured Telegram bot. | The bot needs permission to post to the channel; live publishing and the workspace's controls must permit delivery. |
| **WhatsApp Status** | Offer the Story image through a supported device's sharing mechanism and attempt to copy the article link. | The user chooses the destination and completes the Status; behavior varies by device and app. |
| **WhatsApp channel** | Open a configured channel URL and attempt to copy the article link. | The user pastes and sends it. Business messaging APIs are not a substitute for Channel or Status publishing. |
| **X** | Open an X intent containing the prepared content and link. | The user completes the post on X; opening the composer does not verify that it was posted. |

A native sharing menu may not be available in every browser, and the target application may not accept every payload. Platform APIs, quotas, approval processes and pricing can change. Presspell does not promise zero account risk or guaranteed free automated publishing for all channels.

## Architecture and data flow

```mermaid
flowchart LR
    RSS["RSS feeds"] --> INGEST["Source intake"]
    URL["Manual article URL"] --> INGEST
    CMS["Signed CMS webhook"] --> INGEST
    INGEST --> CONTENT["Extract and version"]
    CONTENT --> DB[("PostgreSQL\narticles · jobs · outbox")]
    DB --> WORKER["Preparation & publishing worker"]
    WORKER --> CAPTURE["Isolated Chromium\n9:16 PNG"]
    WORKER --> SPELL["Spell workspace"]
    SPELL --> API["Meta / Telegram\nconfigured API delivery"]
    SPELL --> HANDOFF["X / Story / WhatsApp\nassisted sharing"]
    MOBILE["Mobile companion"] --> HANDOFF
```

The worker and web application use shared domain packages rather than separate, duplicated business rules. PostgreSQL persists work and outbox events. The capture container has no network access; the application prepares and sanitizes permitted source content before handing it to the isolated renderer. Delivery safeguards distinguish retryable local work from external outcomes that may be unknown.

## Technology stack

| Layer | Technology | Purpose |
| --- | --- | --- |
| Web and API | Next.js, React, TypeScript | Newsroom, settings, API and operator workflows |
| Background processing | TypeScript worker | Ingestion, preparation, scheduling and delivery |
| Persistence | PostgreSQL, Prisma | Workspaces, articles, assets, jobs and outbox |
| Media | Chromium, FFmpeg | Isolated page capture and media processing |
| Mobile | Expo, React Native | Companion workflows and native Android sharing bridge |
| Deployment | Docker Compose | Local services, migration and optional capture profile |
| Validation | Vitest, Playwright | Unit, integration and browser checks |

## Getting started

### Prerequisites

- Docker Engine and Docker Compose.
- Node.js 22 or newer for the bootstrap script.
- pnpm 12.14.0 for source development and tests.
- A supported host with sufficient persistent storage and network access.

### 1. Initialize and start

```sh
node scripts/bootstrap.mjs
docker compose up -d --build --wait
```

The bootstrap script generates a local `.env` with independent secrets and a database password. It does **not** overwrite an existing file. Keep this file private; `.env.example` documents the configuration surface without containing your secrets.

### 2. Create the first administrator

Open [http://127.0.0.1:3000/setup](http://127.0.0.1:3000/setup), enter the `BOOTSTRAP_TOKEN` from the local `.env`, and create the administrator account. The default Compose binding is local to the machine. Local HTTP is a development convenience; other devices and external callbacks require a properly configured HTTPS deployment.

### 3. Enable mobile article capture

Set `PAGE_CAPTURE_ENABLED=true` in `.env`, then start the isolated capture profile:

```sh
docker compose -f docker-compose.yml -f infra/compose.capture.yml --profile capture-offline up -d --build --wait
```

Add the publication's permitted image and stylesheet hosts in Settings. Some site layouts, inaccessible resources or consent gates may prevent a reliable capture and require review or configuration.

## Connecting your newsroom

1. Configure the publication source, permitted domains and verified RSS feed in **Settings**.
2. If you hold the necessary rights, configure source-based standing authorization and enable the desired Spell behavior.
3. Connect Meta and/or Telegram and select the channel modes you intend to use.
4. For automatic delivery, complete the platform-specific permissions and explicitly configure live publishing.
5. Use a public HTTPS callback and publicly accessible media where Meta requires them. A remote CMS webhook also needs an externally reachable HTTPS endpoint.

Meta App ID/secret and optional Gemini settings can be supplied through the application. Telegram requires a bot token and channel destination. Free AI usage depends on the provider's eligibility, quotas and billing settings; Presspell cannot independently guarantee them. See [Spell automation](docs/SPELL_AUTOMATION.md), [Meta setup](docs/META_SETUP.md) and [free text processing](docs/AI_FREE_ONLY.md).

## Security and operational design

- **Workspace boundaries and roles:** authenticated operations are scoped to a workspace and its member permissions.
- **Protected credentials:** application-managed secrets are stored encrypted; authentication and state-changing operations apply their existing session and authorization checks.
- **Constrained source access:** source and media hosts are allowlisted; network retrieval validates addresses and redirects to reduce SSRF exposure.
- **Isolated capture:** the rendering container runs without network access and receives sanitized input.
- **Version-aware actions:** approvals are tied to a job snapshot; stale or changed content is not silently treated as the approved version.
- **Operational visibility:** health endpoints, logs, audit events, queues and backup tooling support inspection and recovery. An unknown external delivery result is not automatically assumed successful.

These controls are part of the implementation, not a substitute for an independent production security assessment. Never commit `.env`, private keys, media volumes or backups. Protect and back up encryption keys separately from the data they protect.

## Mobile companion

The companion under `apps/mobile` is built with Expo and React Native. It supports device pairing and prepared-content workflows; the Android native module provides sharing integrations. A reachable HTTPS server and device pairing are required.

```sh
pnpm install --frozen-lockfile
pnpm mobile:apk
```

The APK command requires a complete **JDK 17** and Android SDK; set `JAVA_HOME`, `ANDROID_HOME` and `ANDROID_SDK_ROOT` first. The generated ARM64 release build uses a local debug key for testing, not public distribution. A private release key and real-device acceptance are required. iOS requires macOS/Xcode and remains unvalidated. [Mobile guide](docs/MOBILE.md)

## Development and testing

```sh
pnpm install --frozen-lockfile
pnpm db:generate
pnpm typecheck
pnpm lint
pnpm test
pnpm test:e2e
```

Playwright requires a suitable browser and a running or buildable web server. Some integration suites are opt-in and require a separately configured **isolated test database**. Mocked provider responses and local test results do not establish real-platform approval or actual-device behavior. Do not run test posts against real accounts without explicit authorization. [Testing guide](docs/TESTING.md)

Useful local checks:

```sh
docker compose ps --all
docker compose logs --tail=100 web
docker compose logs --tail=100 worker
```

`/health/live` checks the web process and `/health/ready` checks web/database readiness; neither alone proves that social accounts or external delivery are healthy. Back up the database and media before updates. [Operations and recovery](docs/OPERATIONS.md)

## Repository structure

```text
apps/
  web/                 Next.js newsroom and API
  worker/              Ingestion, preparation and delivery worker
  mobile/              Expo companion and native sharing module
packages/
  auth/                Authentication and secret handling
  captions/            Caption preparation
  core/                Shared rules, policies and scheduling
  db/                  Prisma schema, migrations and data access
  media/               Media preparation and rendering
  publishing/          Platform publishing adapters
  sources/             RSS, article extraction and safe retrieval
infra/                 Container, HTTPS and capture configuration
scripts/               Bootstrap, backup and webhook helpers
docs/                  Setup, operations and platform guides
tests/                 Browser and mobile-related tests
```

## Project status and documentation

Presspell is a substantial foundation for a streamlined newsroom, with functioning local services and tested workflow components. The complete production acceptance of every original requirement remains in progress, including platform permissions, real-device sharing and wider operational/security validation.

| Guide | What it covers |
| --- | --- |
| [Installation](docs/INSTALLATION.md) | Compose, bootstrap, HTTPS and deployment prerequisites |
| [Spell automation](docs/SPELL_AUTOMATION.md) | Standing source rights, RSS, webhook and publishing boundaries |
| [News sources](docs/NEWS_SOURCES.md) | Source discovery and configuration |
| [Meta setup](docs/META_SETUP.md) | Account connection and Meta prerequisites |
| [Mobile companion](docs/MOBILE.md) | Pairing, build requirements and sharing limitations |
| [Security](docs/SECURITY.md) | Security model and reporting information |
| [Testing](docs/TESTING.md) | Test commands and isolation requirements |
| [Operations](docs/OPERATIONS.md) | Health, backups and recovery practices |

## License

The project code is currently **UNLICENSED**. Public access to this repository does not itself grant a license to use, modify or redistribute the code. Third-party components retain their respective licenses.

---

<div align="center"><strong>Presspell</strong><br />One story. One workflow. A world of channels.</div>
