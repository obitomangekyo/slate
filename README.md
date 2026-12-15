# Slate

[![CI](https://github.com/obitomangekyo/slate/actions/workflows/ci.yml/badge.svg)](https://github.com/obitomangekyo/slate/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-d2d27a.svg)](LICENSE)

**An online sticky-note board for teams to map ideas and review their work together.**

Slate brings spatial thinking to retrospectives and story mapping. The workspace uses a calm, tactile paper-and-ink interface, while the board supports camera movement, pan, pinch, scroll, and zoom controls as it grows into a collaborative canvas.

> The project is under active development. Board notes persist to MongoDB, are cached in IndexedDB for offline recovery, and sync over Socket.IO. Simultaneous edits inside a note merge through Yjs.

## Built with

- **Web:** TanStack Start SPA, React 19, TanStack Router/Query, TypeScript, Vite, Tailwind CSS 4, Base UI
- **API:** Express 5, Mongoose/MongoDB, jose, Zod, Pino, Nodemailer
- **Workspace:** pnpm workspaces, shared contracts, Oxlint, Biome, Lefthook
- **Operations:** GitHub Actions CI, Fly.io deployment, Sentry/GlitchTip browser reporting
- **Collaborative stack:** Socket.IO board rooms with Redis Pub/Sub across API instances, Yjs shared note documents, HTTP-only sessions, IndexedDB recovery, and version-checked board changes

## Current capabilities

- **Account access:** password registration and login, email verification, Google OAuth, session refresh, logout, and current-user lookup
- **Spatial workspace:** a responsive slate library and an interactive dot-grid board
- **Persistent notes:** note creation, editing, moving, tone changes, and deletion save to MongoDB and recover from IndexedDB when offline
- **Shared note editing:** collaborators can edit the same rich-text note together; Yjs merges concurrent text changes while MongoDB stores the shared document state
- **Board activity:** collaborators see a shared recent-change feed and can undo or redo an entry when the affected note has no conflicting newer edit
- **Live board updates:** Socket.IO broadcasts saved note and line changes across API instances through Redis; other open boards refresh on events instead of polling
- **Natural board navigation:** drag/pan, trackpad scrolling, pinch gestures, wheel zoom, keyboard zoom, and camera reset
- **Sharp rendering:** canvas resolution tracking and redraw coordination across desktop and high-density displays
- **Shared data contracts:** Zod schemas for authentication, users, canvas nodes, edges, points, dimensions, and slate metadata
- **Protected routes:** browser auth checks use the API's HTTP-only session cookies; API authorization remains server-enforced
- **Production readiness:** health checks, structured request logging, centralized JSON errors, CI, and separate web/API deployment

## Monorepo

```text
slate/
├── apps/
│   ├── web/       # TanStack Start application
│   └── api/       # Express API and MongoDB persistence
├── packages/
│   └── shared/    # Shared Zod schemas, types, limits, and constants
├── .github/       # CI and Fly.io deployment workflows
├── pnpm-workspace.yaml
└── package.json
```

| Package         | Responsibility                                                                         |
| --------------- | -------------------------------------------------------------------------------------- |
| `@slate/web`    | SPA routes, authentication UI, board interactions, and prerendered static assets       |
| `@slate/api`    | Authentication, sessions, account verification, MongoDB models, middleware, and health |
| `@slate/shared` | Stable cross-app data contracts and canvas constants                                   |

On Fly.io, the web image uses Nginx on Debian Trixie to serve the SPA shell and static assets. Client routes fall back to `index.html`; `GET /health` is an unauthenticated Nginx check. Nginx proxies `/api/` and `/socket.io/` to the API origin configured by `VITE_API_URL`, keeping browser API calls, OAuth callbacks, and auth cookies on the web origin. Local Vite development proxies the same paths to that API origin.

## Requirements

- Node.js 26.15.0
- pnpm 12.29.0
- MongoDB replica set or sharded cluster, local or hosted (note edits and placement changes use transactions)
- Redis, local or hosted, required for API startup and cross-instance Socket.IO fanout
- Gmail (with an App Password) or an authenticated SMTP relay for email
- Google OAuth credentials for Google sign-in

The versions above are pinned in `package.json` and `.node-version`.

## Local setup

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Copy each app's environment template:

   ```bash
   cp apps/web/.env.example apps/web/.env
   cp apps/api/.env.example apps/api/.env
   ```

3. Start Redis, then set the web's `VITE_*` values in `apps/web/.env`, and set MongoDB, Redis, signing secrets, and other API settings in `apps/api/.env`.

   Use separate random secrets of at least 32 characters for access, refresh, and email-verification signing. Keep private credentials out of `VITE_*` variables.

4. Start MongoDB, then run both applications:

   ```bash
   pnpm dev
   ```

The web app is available at `http://localhost:3000` and the API at `http://localhost:3001`. The API health endpoint is `GET /health`.

Run one app independently when needed:

```bash
pnpm --filter @slate/web dev
pnpm --filter @slate/api dev
```

See the app-specific environment templates in [`apps/web/`](apps/web/.env.example) and [`apps/api/`](apps/api/.env.example) for local and deployment settings.

## Email delivery

The API sends verification codes and slate invitations through Nodemailer. Choose exactly one configuration with `MAIL_TRANSPORT` (it defaults to `gmail`):

- **Gmail:** Set `GMAIL_USER` and `GMAIL_APP_PASSWORD`. Create the App Password after enabling 2-Step Verification. No SMTP host, port, sender, or SMTP credentials are needed; messages come from the Gmail account.
- **SMTP:** Set `SMTP_HOST`, `SMTP_FROM`, `SMTP_USER`, and `SMTP_PASSWORD`. `SMTP_PORT` defaults to `587`, and `SMTP_SECURE` defaults to `false` (STARTTLS). SMTP authentication is required. Gmail settings are not needed.

For Fly deployments, configure API runtime settings as GitHub Environment secrets; `FLY_API_APP` remains a GitHub Environment variable. This includes `WEB_APP_URL` and `GOOGLE_REDIRECT_URI`, plus all mail settings. Omit `MAIL_TRANSPORT` to default to Gmail. For Gmail, configure `GMAIL_USER` and `GMAIL_APP_PASSWORD`. For SMTP, configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_FROM`, `SMTP_USER`, and `SMTP_PASSWORD`. Only the selected provider's settings are sent to Fly. Keep credentials out of source control and `VITE_*` variables.

Personal Gmail allows up to 500 messages per day, so this is a practical starting point for low-volume use, not a transactional-email service-level guarantee. A sender on `slate.fly.dev` cannot be authenticated because the project does not control that hostname's DNS. Do not send through another provider while using a personal `@gmail.com` From address.

When you control a custom domain, publish the email provider's SPF and DKIM records for a sender address on that domain (DMARC is also recommended), then select the SMTP settings above. The verification and invitation flows stay unchanged.

## Verification

There is currently no automated test runner or test script. Use the workspace checks:

```bash
pnpm lint
pnpm typecheck
pnpm build
```

CI-equivalent linting can be run with:

```bash
pnpm lint:ci
```

To fix lint and formatting issues:

```bash
pnpm lint:fix
```

Lefthook also runs commit-message checks, staged-file formatting/linting, and pre-push verification.

## Environment notes

- Browser variables begin with `VITE_*` and are intentionally public.
- API secrets belong in `.env` locally or GitHub Environment secrets during deployment.
- Manual API deploys must pass the selected tier with `flyctl deploy`; Fly does not infer a deployment tier from the app name or read the local `.env`.
- `VITE_API_URL` must be the API origin; Nginx uses it as the proxy upstream. Store `WEB_APP_URL` and `GOOGLE_REDIRECT_URI` as API secrets; both must use the web origin, with the OAuth callback at `/api/auth/google/callback`.
- GitHub Actions deploys tested revisions from `dev` and `staging` to separate Fly.io web and API apps.
- Production deployment is manually triggered from Actions and promotes the latest successful staging commit after CI passes and the commit is merged into `main`.
- Set `REDIS_URL` as a secret in each GitHub deployment Environment alongside the other API runtime secrets. The complete GitHub Variables and Secrets setup is documented in the app-specific environment templates: [`apps/web/.env.example`](apps/web/.env.example) and [`apps/api/.env.example`](apps/api/.env.example).

### Production deployment

The `Deploy production to Fly.io` workflow is manual-only. Run it from the `main` branch
in GitHub Actions. Before it can access the `production` Environment, it verifies that the
latest staging push and current `main` commit passed CI, both staging Fly deployment jobs
succeeded for that exact staging commit, and the staged commit is included in `main`. It
then imports the production API settings into Fly and deploys the API followed by the web
app from that same commit.

Configure the `production` GitHub Environment with its own `FLY_WEB_APP`, `FLY_API_APP`,
and `VITE_API_URL` variables, plus the Fly deploy tokens and API runtime secrets (including
`WEB_APP_URL` and `GOOGLE_REDIRECT_URI`) listed in [`apps/api/.env.example`](apps/api/.env.example).
Optional Sentry variables can be omitted. Add required reviewers to the GitHub Environment if production
deployments should require approval after the staging checks pass.

## Product direction

Slate is progressing toward:

- persistent slates, notes, edges, and board metadata
- live cursors and collaborative editing
- retrospectives with structured board templates
- story and flow mapping
- team workspaces and access controls
- share links and presence indicators
- search, history, export, and board templates

The board supports live note and activity updates, including simultaneous rich-text editing within a note. Live text cursors remain future work.

## Keeping the README current

Keep this document in step with the project:

- update it in the same commit as public features, scripts, environment variables, architecture, or deployment changes;
- use the README status section to distinguish implemented behavior from future work;
- prefer links to source files and configuration instead of duplicating values that may drift;
- review it in pull requests when `package.json`, app environment templates, CI, deployment, routes, or auth behavior changes.

The CI badge reflects the `main`, `dev`, and `staging` workflows. Avoid adding a bot that rewrites README content automatically: it would create commit loops and can conflict with signed or reviewed workflow policies.

## Contributing

1. Create a conventional commit branch.
2. Run `pnpm lint`, `pnpm typecheck`, and `pnpm build`.
3. Update the relevant app environment template, shared contracts, or the README when your change affects public setup or behavior.
4. Open a pull request targeting `main`, `dev`, or `staging`.

Commit messages are checked with Commitlint and should follow conventional-commit format, such as `feat(web): add board templates`.

## License

Slate is available under the [MIT License](LICENSE).
