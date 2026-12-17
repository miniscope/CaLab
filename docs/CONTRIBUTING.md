# Contributing to CaLab

## Prerequisites

- **Node.js 22** (LTS): use `.nvmrc` (`nvm use`)
- **Rust stable** with the `wasm32-unknown-unknown` target, plus **wasm-pack**. These are
  required for any JS work, not just solver changes. `crates/solver/pkg/` is gitignored, so
  `npm run dev`/`test`/`typecheck`/`build:apps` build it first (`scripts/ensure-wasm.mjs`).
  Install with [rustup](https://rustup.rs), then `cargo install wasm-pack` (or
  `brew install wasm-pack`). `rust-toolchain.toml` pins the channel and the wasm target.
- **Python >= 3.11** + **maturin**: only needed for the Python package (`python/`)
- **Playwright Chromium**: only needed for the browser smoke tests
  (`npx playwright install chromium`, once per Playwright version)
- **Docker**: only needed to run the Supabase RLS tests locally (`scripts/test-rls.sh`)

## Setup

```bash
git clone https://github.com/miniscope/CaLab.git
cd CaLab
nvm use              # Node 22
npm install          # JS dependencies (all workspaces)
npm run dev          # Start CaTune; builds crates/solver/pkg/ first if missing or stale
npm run dev cadecon  # Any other app: directory name, calab.id or display name
```

## Workspace Structure

CaLab is an npm workspaces monorepo:

| Workspace             | Path                     | Description                                                                    |
| --------------------- | ------------------------ | ------------------------------------------------------------------------------ |
| `catune`              | `apps/catune/`           | SolidJS app — deconvolution parameter tuning                                   |
| `cabana`              | `apps/cabana/`           | SolidJS app — place cells, auROC and PETH from activity and behaviour (beta)   |
| `cadecon`             | `apps/cadecon/`          | SolidJS app — automated InDeCa deconvolution                                   |
| `admin`               | `apps/admin/`            | SolidJS app — community-submission admin                                       |
| `@calab/core`         | `packages/core/`         | Shared types, pure math, WASM adapter                                          |
| `@calab/compute`      | `packages/compute/`      | Generic worker pool, warm-start cache                                          |
| `@calab/io`           | `packages/io/`           | File parsers (.npy/.npz), validation, export                                   |
| `@calab/community`    | `packages/community/`    | Supabase DAL, submission logic, field options                                  |
| `@calab/community-ui` | `packages/community-ui/` | SolidJS widgets coupled to the community backend (auth, browser, submit)       |
| `@calab/tutorials`    | `packages/tutorials/`    | Tutorial type definitions, progress persistence                                |
| `@calab/ui`           | `packages/ui/`           | Shared layout (Shell, Panel, VizLayout) + chart primitives (`@calab/ui/chart`) |
| `@calab/vite-config`  | `packages/vite-config/`  | `defineCalabApp()`: the shared Vite/Vitest config for every app                |

All packages are consumed as TypeScript source: each package's `package.json` points
`main`/`exports` at `src/`, so Vite and `tsc` resolve the workspace symlinks directly (no
path aliases, no separate build step for development).

## npm Scripts

Run from the repo root:

| Script                          | Description                                                         |
| ------------------------------- | ------------------------------------------------------------------- |
| `npm run dev [app]`             | Start an app's dev server (default: CaTune)                         |
| `npm run build`                 | Build WASM + every app in `apps/`                                   |
| `npm run build:pages`           | Build + combine dist for GitHub Pages                               |
| `npm run build:site`            | The same with relative asset paths, for calab.miniscope.org         |
| `npm run build:wasm`            | Compile the Rust solver and cala crates to WASM                     |
| `npm run test`                  | Run Vitest tests across all workspaces                              |
| `npm run test:watch`            | Run tests in watch mode (`apps/catune`)                             |
| `npm run test:coverage`         | Run all tests once under V8 coverage (floors in `vitest.config.ts`) |
| `npm run test:hosting`          | Test the dev site's server-side cleanup script (`scripts/hosting/`) |
| `npm run build:e2e`             | Build the combined site for the smoke tests                         |
| `npm run test:e2e`              | Playwright smoke tests against that build                           |
| `npm run test:e2e:ui`           | The smoke tests in Playwright UI mode                               |
| `npm run check:app-tests`       | Fail if an app has no `test` script                                 |
| `npm run check:apps-manifest`   | Check `dist/CaLab/apps.json` lists every non-hidden app             |
| `npm run check:landing-scripts` | Fail if the landing page loads code from another origin             |
| `npm run lint`                  | Run ESLint on `apps/`, `packages/`, `scripts/`, `e2e/`              |
| `npm run lint:fix`              | Auto-fix ESLint issues                                              |
| `npm run typecheck`             | `tsc -b` every `apps/*` and `packages/*` project                    |
| `npm run typecheck:e2e`         | Type-check the Playwright suite                                     |
| `npm run format`                | Format all files with Prettier                                      |
| `npm run format:check`          | Check formatting (CI gate)                                          |

Apps are discovered from `apps/*/package.json` by the build, dev, typecheck and deploy
scripts, so adding one needs no edit to the root `package.json` or `scripts/`.

You can also run scripts in a specific workspace. These skip the root `pre*` hooks, so run
`npm run ensure-wasm` (or any root `dev`/`test`/`build` script) once first on a fresh clone:

```bash
npm run dev -w apps/cabana      # CaBaNA dev server, without the WASM check
npm run test -w apps/catune     # Run app tests only
npm run test -w packages/io     # Run io package tests only
```

### Browser smoke tests and coverage

`npm run build:e2e && npm run test:e2e` builds the combined site with the production base
path and loads every app in headless Chromium (see [`e2e/README.md`](../e2e/README.md)).
`npm run test:coverage` reruns the unit tests under V8 coverage and fails if a
`packages/*` floor in `vitest.config.ts` regresses; the report lands in `coverage/`.

## Creating a New Package

1. Create `packages/<name>/` with `package.json` (`main`/`types`/`exports` pointing at
   `src/`), `tsconfig.json`, and `src/index.ts`
2. Add `@calab/<name>` as `"*"` to the `dependencies` of each app that uses it
3. Run `npm install` to link the workspace

`npm run typecheck` discovers every `apps/*` and `packages/*` directory that has a
`tsconfig.json` (`scripts/typecheck.mjs`), so there is no list to update.

## Code Style

Code style is enforced automatically:

- **Prettier** — single quotes, trailing commas, 100 char width
- **ESLint** — TypeScript recommended + SolidJS plugin + boundary rules
- **TypeScript** — strict mode, project build mode for type checking

Run `npm run lint && npm run format:check && npm run typecheck` before pushing.

## Module Boundaries

ESLint enforces these import boundaries:

- **WASM**: Only `packages/core/src/wasm-adapter.ts` may import from `crates/solver/pkg/`,
  only `apps/cala/src/lib/cala-wasm.ts` from `crates/cala/pkg/`, and only
  `apps/cabana/src/lib/cabana-wasm.ts` from `crates/cabana/pkg/`
- **Supabase**: Only `packages/community/src/supabase.ts` may import `@supabase/supabase-js`
- **Package barrels**: App files import from `@calab/<pkg>`, never from `@calab/<pkg>/src/*`

## CI

The CI pipeline runs on every PR and on pushes to `main`:

1. Format check (`prettier --check`)
2. Lint (`eslint`)
3. Type check (`tsc -b`)
4. Every app has a `test` script (`check:app-tests`)
5. Tests (`vitest run` across all workspaces)
6. Hosting scripts (`test:hosting`)
7. Coverage (`test:coverage`, per-package floors; the lcov report is uploaded)
8. Build (`build:apps`)
9. Apps manifest (`combine-dist.mjs` + `check:apps-manifest`)
10. Landing page scripts (`check:landing-scripts`: no code from another origin)

`crates/solver/pkg/` is not committed: CI installs Rust + wasm-pack and builds it before
these steps. Separate jobs run the Playwright smoke tests (`e2e`), `cargo fmt`/`clippy`/`test`
for the solver, the Python package's ruff/mypy/pytest, and the Supabase RLS policy tests.
A `v*` tag deploys to GitHub Pages only after `deploy.yml` reruns the check, e2e, Rust,
Python and Supabase jobs.

## Releases and hosting

A `v*` tag (e.g. `v2.23.1`; the Python package's `py/v*` tags don't trigger it) runs
`deploy.yml`, which publishes the release to two hosts once the gating jobs pass:

- **GitHub Pages**, <https://miniscope.github.io/CaLab/> (jobs `build-pages` and `deploy`):
  `npm run build:pages`, absolute base `/CaLab/<App>/`. Pages only ever has the newest
  release.
- **The lab's server**, <https://calab.miniscope.org> (jobs `build-vps` and `deploy-vps`):
  `npm run build:site`, the same combined site built with Vite base `./`, so every asset,
  worker and `.wasm` URL is relative to the page and one build works at any path.

Each host has a build job and a deploy job, here and in `deploy-dev.yml`. The build job
installs the dependencies and builds the site with no deploy credential, and hands the site
to the deploy job as an artifact. The deploy job checks out nothing, runs no code from the
repository or its dependencies, and is the only one that holds the SSH key (or the Pages
grants). Keep it that way: a deploy secret named in any step of a build job is within reach
of everything that job runs.

URL layout on calab.miniscope.org (Caddy, static files from `/srv/calab/releases/`):

| URL                                       | Served from                                 |
| ----------------------------------------- | ------------------------------------------- |
| `/`, `/apps.json`                         | `latest/` (landing page, manifest)          |
| `/<App>/` (e.g. `/CaTune/`)               | `latest/<App>/`, the newest release         |
| `/<App>/v<version>/` (`/CaTune/v2.23.1/`) | `v<version>/<App>/`, that release, for good |

The app segment is case-insensitive on both sites: `/cabana/` or `/CABANA/v2.25.0/` (and an
upper-case `V`) answer with a 308 redirect to the canonical `/CaBaNA/...` URL. The rules live in
the server's Caddyfile; `scripts/hosting/setup-case-redirects.sh` (run as root on the server)
generates them from the app folders in `latest/` and `dev/`, so run it again after a release
adds an app. GitHub Pages stays case-sensitive.

`deploy-vps` rsyncs the site to `v<version>/` first and then to `latest/` (all files but
the HTML, then the HTML, so a new `index.html` never points at missing assets). Nothing is
ever deleted: the deploy key is restricted on the server to write-only, no-delete rsync
into the releases folder, so each `v<version>/` folder, and the URLs into it, stay
reachable after later releases. Old hashed assets pile up harmlessly in `latest/`. To
withdraw a version, remove its folder on the server by hand.

Both deploy keys are restricted in `/home/calab-deploy/.ssh/authorized_keys` by a forced
command, `rrsync -wo -no-del -munge <folder>` (`/srv/calab/releases` for the release key,
`/srv/calab/releases/dev` for the dev key). `-munge` stores every uploaded symlink with a
target that points nowhere: Caddy's file server follows symlinks and has no option to refuse
them, so without it a key could publish any file Caddy can read. An entry without `-munge`
gets it with (the command changes every rrsync entry and is safe to run again):

```bash
sudo sed -i.bak-munge -E 's#(rrsync -wo -no-del) (/)#\1 -munge \2#' /home/calab-deploy/.ssh/authorized_keys
sudo find -P /srv/calab/releases -type l -ls   # symlinks uploaded before: remove any you did not put there
```

`deploy-vps` needs the repository secrets `CALAB_DEPLOY_KEY` (the deploy key's private key)
and `CALAB_DEPLOY_KNOWN_HOSTS` (the server's `ssh-keyscan` line) and fails if either is
missing. Pages deploys independently of it. Only per-app URLs are versioned: an old
release's landing page and `apps.json` are not reachable; `/` is always the newest landing
page. Sign-in links return to the page they were requested from,
versioned or not, with a nonce in the query (`?signin=…`, or `?donation_auth=…` for the
sharing project), so Supabase's redirect allowlist must include
`https://calab.miniscope.org/**` (a glob, which also accepts the query).

### Dev site

<https://dev.calab.miniscope.org> serves the newest commit on `main`, to try changes before a
release. `deploy-dev.yml` runs after each CI run that passes on a push to `main` (or by hand on
`main`). It skips a commit that is no longer the tip of `main`, builds the site like a release
with app version `dev`, and uploads it to `/srv/calab/releases/dev/` with its own deploy key
(secret `CALAB_DEV_DEPLOY_KEY`), which the server forces to write-only, no-delete rsync into
that folder; the release key is never exposed to runs of `main`.

- **Analytics**: dev sessions are recorded with version `dev`; Admin hides them unless "Include
  dev builds" is on. Community submissions from the dev site carry version `dev` too.
- **Storage**: the subdomain is its own origin, so projects and settings saved in the browser on
  the dev site are separate from the releases'.
- **Search engines**: Caddy sends `X-Robots-Tag: noindex, nofollow` for the whole subdomain.
- **Cleanup**: the deploy key cannot delete, so each deploy also uploads `.files`, the list of
  that build's files. On the server, `calab-dev-cleanup` (weekly systemd timer, as
  `calab-deploy`) removes files that are not on the list and are older than 7 days. The dev
  folder and `.files` are written with the deploy key, so the script trusts neither: it removes
  only regular files that physically lie in the dev folder, never follows or removes a symlink,
  and ignores `.files` lines that are absolute or have a `..` segment
  (`npm run test:hosting`; needs GNU `sort` and `comm`).
- **Server setup**: `scripts/hosting/setup-dev-site.sh <public key>` (run as root on the
  server, next to `scripts/hosting/calab-dev-cleanup.sh`) creates the folder, authorises the dev
  key, adds the Caddy site and installs the cleanup script and its timer. It is safe to run
  again, which is how a changed `calab-dev-cleanup.sh` gets installed; it does not rewrite a
  key that is already authorised (see the `-munge` command above). The DNS record for
  `dev.calab.miniscope.org` must exist first. Sign-in on the dev site needs
  `https://dev.calab.miniscope.org/**` in Supabase's redirect allowlist.

### Sign-in links

A sign-in link opens `<page>?signin=<nonce>#access_token=…` (`packages/community/src/signin-link.ts`).
The nonce is stored in the browser that asks for the link. A link that returns the stored nonce
signs in at once. Any other link (opened in another browser, an older link, or one sent by someone
else) signs in only after the page has shown the account's email and the user chose **Continue**;
the Supabase SDK never takes a session from the URL (`detectSessionInUrl: false`). The tokens leave
the address bar as the page loads. The landing page handles its links the same way
(`packages/community/src/landing-auth.ts`), with the nonce of the apps. Where the allowlist drops
the return address, the link lands on the Site URL without its nonce and asks before signing in.

## Commit Conventions

- Use descriptive commit messages: `feat:`, `fix:`, `refactor:`, `docs:`, `chore:`
- Keep commits focused — one logical change per commit
- The formatting commit (Prettier) should be separate from logic changes

## Architecture

See [ARCHITECTURE.md](./ARCHITECTURE.md) for module layout, dependency DAG, state management patterns, and boundary rules.

## License

CaLab is licensed under the [MIT License](../LICENSE).
