/**
 * The landing page (dist/<repo>/index.html), rendered by combine-dist.
 *
 * It is plain HTML with inline CSS and inline scripts, so it loads before any
 * app. The one script file is the sign-in bundle
 * (scripts/lib/landing-auth-bundle.mjs), present only when Supabase is
 * configured. Every script the page runs is a file of the site: nothing is
 * loaded from another origin (scripts/check-landing-scripts.mjs).
 * Its colours, type, spacing and radii come from the apps' own design tokens,
 * packages/ui/src/styles/tokens.css, inlined at build time, so the page tracks
 * the apps instead of keeping a copy of their values. The page pins the light
 * set (data-theme="light").
 *
 * Everything about an app comes from its `calab` block (discoverApps() in
 * scripts/lib/apps.mjs); nothing here names an app. Released apps (stable,
 * beta) get a card: screenshot, description, `input → output`, and a Details
 * disclosure with longDescription and features. Cards sit in one numbered
 * section per stage of analysis (`calab.pipeline.step`, headings in STAGES);
 * apps with no step, or a step STAGES does not name, share a last section.
 * Apps with `calab.aside` go in the Data sharing panel to the right of the
 * stages instead (below them on narrow screens).
 * Coming-soon apps get an unlinked row under "In development". Each section's
 * grid fills by width, so it takes more apps without layout changes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from './apps.mjs';

const REPO_URL = 'https://github.com/miniscope/CaLab';
const DOCS_URL = 'https://calab.readthedocs.io';
const PYPI_URL = 'https://pypi.org/project/calab/';
const CHANGELOG_URL = `${REPO_URL}/blob/main/docs/CHANGELOG.md`;
const CITATION_URL = `${REPO_URL}/blob/main/CITATION.cff`;
const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;
const MINISCOPE_URL = 'https://github.com/miniscope';

/** Files in `scripts/landing-assets/` that the page links to; combine-dist copies them beside it. */
export const LANDING_ASSETS = ['miniscope-logo.png'];

const STATUS_LABEL = { stable: 'Stable', beta: 'Beta', 'coming-soon': 'Coming soon' };

/** Section heading of each stage of analysis, by `calab.pipeline.step`. */
const STAGES = new Map([
  [1, 'Find cells in one-photon calcium imaging'],
  [2, 'Find the underlying neural activity in cells'],
  [3, 'Combine neural activity with behaviour'],
]);
/** Heading of the side panel for `calab.aside` apps. */
const ASIDE_TITLE = 'Data sharing';
/** Heading of the section for apps outside every stage. */
const OTHER_STAGE = 'More apps';

/** Escape a string for safe embedding in HTML content/attributes. */
export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** packages/ui tokens.css, minus comments, for inlining. */
function designTokens() {
  const css = readFileSync(join(repoRoot, 'packages/ui/src/styles/tokens.css'), 'utf-8');
  return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n\s*\n/g, '\n');
}

function badge(status) {
  const key = STATUS_LABEL[status] ? status : 'coming-soon';
  return `<span class="badge badge--${key}">${STATUS_LABEL[key]}</span>`;
}

function renderCard(app) {
  const href = `${escapeHtml(app.path)}/`;
  const name = escapeHtml(app.displayName);
  const thumb = app.screenshotFile
    ? `<img src="${escapeHtml(app.screenshotFile)}" alt="" decoding="async" />`
    : '';
  // The details toggle is rendered hidden and revealed by the page script, so
  // without JavaScript the card is just the link.
  const detailsId = `details-${escapeHtml(app.id)}`;
  const about = app.longDescription
    ? `\n            <p>${escapeHtml(app.longDescription)}</p>`
    : '';
  const approach = app.pipeline?.approach
    ? `\n                  <span class="chip">${escapeHtml(app.pipeline.approach)}</span>`
    : '';
  const io = app.pipeline
    ? `\n                <p class="card__io">${escapeHtml(app.pipeline.input)} <span aria-hidden="true">&rarr;</span><span class="sr-only">in,</span> ${escapeHtml(app.pipeline.output)}<span class="sr-only"> out</span></p>`
    : '';
  const features = app.features.length
    ? `\n            <ul>\n${app.features.map((f) => `              <li>${escapeHtml(f)}</li>`).join('\n')}\n            </ul>`
    : '';
  const details =
    about || features
      ? `
            <button type="button" class="card__toggle" aria-expanded="false" aria-controls="${detailsId}" hidden>
              Details<span class="sr-only"> about ${name}</span><span class="card__chevron" aria-hidden="true"></span>
            </button>
          </div>
          <div class="card__details" id="${detailsId}" hidden>${about}${features}
          </div>`
      : `
          </div>`;
  // The main link is the card for keyboard and screen-reader users. The
  // "Open" link in the footer repeats it for the pointer, so it is hidden
  // from assistive tech and the tab order.
  return `        <li>
          <article class="card">
            <a class="card__main" href="${href}">
              <div class="card__thumb">${thumb}</div>
              <div class="card__body">
                <div class="card__title">
                  <h3>${name}</h3>${approach}
                  ${badge(app.status)}
                </div>
                <p class="card__desc">${escapeHtml(app.description)}</p>${io}
              </div>
            </a>
            <div class="card__foot">
              <a class="card__cta" href="${href}" tabindex="-1" aria-hidden="true">Open ${name} &rarr;</a>${details}
          </article>
        </li>`;
}

function renderUpcoming(app) {
  return `        <li class="upcoming__item">
          <h3>${escapeHtml(app.displayName)}</h3>
          ${badge(app.status)}
          <span class="upcoming__desc">${escapeHtml(app.description)}</span>
        </li>`;
}

/**
 * Released apps in one section per stage: STAGES order, then a last section
 * for the rest. Within a section, landing order holds. Stage numbers count
 * the sections shown, so a stage with no released app leaves no gap.
 */
function renderStages(released) {
  const groups = new Map([...STAGES.keys()].map((step) => [step, []]));
  const other = [];
  for (const app of released) {
    const step = app.pipeline?.step;
    (groups.has(step) ? groups.get(step) : other).push(app);
  }
  const sections = [...groups.entries()]
    .filter(([, apps]) => apps.length > 0)
    .map(([step, apps]) => ({ title: STAGES.get(step), apps }));
  if (other.length > 0) sections.push({ title: OTHER_STAGE, apps: other });
  const numbered = sections.length > 1;
  return sections
    .map(
      ({ title, apps }, i) => `      <section class="stage" aria-labelledby="stage-${i + 1}">
        <h2 class="stage__title" id="stage-${i + 1}">${numbered && title !== OTHER_STAGE ? `<span class="stage__num" aria-hidden="true">${i + 1}</span>` : ''}${escapeHtml(title)}</h2>
        <ul class="cards">
${apps.map(renderCard).join('\n')}
        </ul>
      </section>`,
    )
    .join('\n');
}

/** One `calab.aside` app in the Data sharing panel: its longDescription and a link. */
function renderAsideApp(app) {
  const href = `${escapeHtml(app.path)}/`;
  return `        <div class="share__app">
          <p class="share__desc">${escapeHtml(app.longDescription || app.description)}</p>
          <a class="share__cta" href="${href}">Open ${escapeHtml(app.displayName)} <span aria-hidden="true">&rarr;</span></a>
        </div>`;
}

function renderAside(apps) {
  if (apps.length === 0) return '';
  // The first app's card picture, or an upload icon when it has none.
  const shot = apps[0].screenshotFile;
  const picture = shot
    ? `        <img class="share__picture" src="${escapeHtml(shot)}" alt="" decoding="async" />`
    : `        <svg class="share__icon" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
          <path d="M14 34h-1.5a8.5 8.5 0 0 1-1-16.94A12 12 0 0 1 34.6 14.5 9.5 9.5 0 0 1 36 34h-2" />
          <path d="M24 38V22m-6 6 6-6 6 6" />
        </svg>`;
  return `
    <aside class="share" aria-labelledby="share-heading">
      <div class="share__inner">
${picture}
        <p class="share__for">For every step</p>
        <h2 id="share-heading">${ASIDE_TITLE}</h2>
${apps.map(renderAsideApp).join('\n')}
      </div>
    </aside>`;
}

/**
 * The page has a sign-in menu when `supabaseUrl` and `supabaseAnonKey` are
 * both set; `authScript` is then required.
 *
 * @param {object} opts
 * @param {Array} opts.apps discoverApps() entries plus `screenshotFile` ('' if none)
 * @param {string} opts.version release name (e.g. v2.13.0), or ''
 * @param {string} opts.supabaseUrl community project URL, or ''
 * @param {string} opts.supabaseAnonKey community project anon key, or ''
 * @param {string} [opts.captchaSiteKey] Turnstile site key of that project's
 *   sign-in, or '' (no CAPTCHA)
 * @param {string} [opts.authScript] file name of the sign-in bundle's entry
 *   module, in the page's folder (`entry` of buildLandingAuth())
 */
export function renderLandingPage({
  apps,
  version,
  supabaseUrl,
  supabaseAnonKey,
  captchaSiteKey,
  authScript,
}) {
  const listed = apps.filter((a) => !a.hidden);
  const released = listed.filter((a) => a.status !== 'coming-soon' && !a.aside);
  const aside = listed.filter((a) => a.status !== 'coming-soon' && a.aside);
  const upcoming = listed.filter((a) => a.status === 'coming-soon');
  const authEnabled = !!(supabaseUrl && supabaseAnonKey);
  if (authEnabled && !authScript) {
    throw new Error('renderLandingPage: Supabase is configured but authScript is missing');
  }

  const versionText = escapeHtml(version);
  const versionLink = /^v\d/.test(version)
    ? `<a class="version" href="${REPO_URL}/releases/tag/${encodeURIComponent(version)}">${versionText}</a>`
    : version
      ? `<span class="version">${versionText}</span>`
      : '';

  const upcomingHtml = upcoming.length
    ? `
      <section class="upcoming" aria-labelledby="upcoming-heading">
        <h2 id="upcoming-heading">In development</h2>
        <ul>
${upcoming.map(renderUpcoming).join('\n')}
        </ul>
      </section>`
    : '';

  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light" />
  <meta name="description" content="CaLab: browser-based calcium imaging analysis, from raw Miniscope video to cell traces and spikes." />
  <title>CaLab</title>
  <style>
${designTokens()}
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: var(--font-body);
      color: var(--text-primary);
      background: var(--bg-secondary);
      line-height: 1.5;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      -webkit-font-smoothing: antialiased;
    }
    a { color: var(--accent); }
    a:hover { color: var(--accent-hover); }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--radius-sm); }
    code { font-family: var(--font-mono); font-size: 0.85em; }

    .sr-only {
      position: absolute; width: 1px; height: 1px; overflow: hidden;
      clip: rect(0 0 0 0); white-space: nowrap;
    }
    .skip-link {
      position: absolute; left: var(--space-md); top: -48px; z-index: 200;
      background: var(--bg-primary); padding: var(--space-sm) var(--space-md);
      border-radius: var(--radius-md); box-shadow: var(--shadow-elevated);
    }
    .skip-link:focus { top: var(--space-sm); }

    .page {
      max-width: 1120px;
      margin: 0 auto;
      padding: 0 var(--space-lg);
      width: 100%;
    }
    main.page { flex: 1; }

    /* Masthead: a light bar like the apps' compact header */
    .bar { background: var(--bg-primary); border-bottom: 1px solid var(--border-subtle); }
    .bar .page {
      display: flex; align-items: center; gap: var(--space-md);
      min-height: 56px; flex-wrap: wrap;
    }
    .bar h1 {
      font-size: 1.35rem; font-weight: var(--font-weight-semibold);
      letter-spacing: -0.02em; line-height: 1;
    }
    .bar h1 .version-tag {
      font-family: var(--font-mono); font-size: 0.65rem; font-weight: var(--font-weight-normal);
      color: var(--text-secondary); margin-left: 6px; letter-spacing: 0;
    }
    .bar nav { margin-left: auto; }
    .bar nav ul { list-style: none; display: flex; flex-wrap: wrap; gap: var(--space-xs) var(--space-md); }
    .bar nav a {
      color: var(--text-secondary); text-decoration: none; font-size: 0.9rem;
      transition: color var(--transition-fast);
    }
    .bar nav a:hover { color: var(--accent); }

    /* Intro: what CaLab is */
    .intro { padding: var(--space-xl) 0 var(--space-lg); }
    .lede {
      font-size: 1.5rem; line-height: 1.3; letter-spacing: -0.015em;
      font-weight: var(--font-weight-semibold); max-width: 40ch;
    }
    .intro__sub { margin-top: var(--space-sm); color: var(--text-secondary); max-width: 72ch; }
    .intro__sub code { white-space: nowrap; }
    /* The intro text, and the Miniscope logo centred over the Data sharing column */
    .intro { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: var(--space-xl); align-items: center; }
    .intro__logo { justify-self: center; display: block; }
    .intro__logo img { display: block; width: 240px; height: auto; }

    /* Stages on the left, the Data sharing panel beside them */
    .layout {
      display: grid; grid-template-columns: minmax(0, 1fr) 340px;
      gap: var(--space-xl); align-items: start;
    }
    .layout > :only-child { grid-column: 1 / -1; }
    /* An earthy green, set apart from the blue of the analysis apps */
    .share {
      --share-bg: #eef2e6; --share-border: #c3cfae; --share-ink: #3d5229;
      background: var(--share-bg); border: 1px solid var(--share-border);
      border-radius: var(--radius-lg); padding: var(--space-md) var(--space-lg);
      font-size: 0.95rem; color: var(--text-secondary);
    }
    /*
     * Its top lines up with the first stage's cards (below the stage title), and it is as
     * tall as a collapsed app card. While the page scrolls it stays in view, centred in the
     * window, but never lower than where it starts, so a tall window does not push it down
     * out of line with the cards. --card-h and --card-start (the first card's top, from the
     * top of the page) are set by the script at the end of the page.
     */
    .share {
      display: flex; flex-direction: column; justify-content: center;
      margin-top: calc(1.75rem + var(--space-md)); min-height: var(--card-h, auto);
      position: sticky;
      top: max(var(--space-lg), min(calc(50vh - var(--card-h, 0px) / 2), var(--card-start, 100vh)));
    }
    .share__inner {
      display: flex; flex-direction: column; align-items: center; text-align: center;
      gap: var(--space-sm);
    }
    .share__picture { width: 100%; max-width: 180px; height: auto; margin-bottom: var(--space-xs); }
    .share__icon {
      width: 56px; height: 56px; margin-bottom: var(--space-xs);
      fill: none; stroke: var(--share-ink); stroke-width: 2.2;
      stroke-linecap: round; stroke-linejoin: round; opacity: 0.85;
    }
    .share__for {
      font-size: 0.72rem; font-weight: var(--font-weight-semibold);
      text-transform: uppercase; letter-spacing: 0.06em; color: var(--share-ink); opacity: 0.75;
    }
    .share h2 { font-size: 1.35rem; font-weight: var(--font-weight-semibold); color: var(--share-ink); letter-spacing: -0.01em; }
    .share__app { display: flex; flex-direction: column; gap: var(--space-sm); }
    .share__cta {
      align-self: center; margin-top: var(--space-sm);
      background: var(--share-ink); color: #fff; text-decoration: none;
      font-weight: var(--font-weight-medium); padding: 6px 14px; border-radius: var(--radius-md);
    }
    .share__cta:hover { color: #fff; background: color-mix(in srgb, var(--share-ink) 85%, #000); }

    /* One section per stage of analysis, numbered in reading order */
    .stages { display: flex; flex-direction: column; gap: var(--space-xl); }
    .stage__title {
      display: flex; align-items: center; gap: var(--space-sm);
      font-size: 1.1rem; font-weight: var(--font-weight-semibold); letter-spacing: -0.01em;
      margin-bottom: var(--space-md);
    }
    .stage__num {
      flex: none; width: 1.75rem; height: 1.75rem; border-radius: 50%;
      display: inline-flex; align-items: center; justify-content: center;
      background: var(--accent); color: #fff; font-size: 0.9rem; line-height: 1;
    }

    /* App cards: the grid fills by width, so 3 to 8 apps need no changes */
    .cards {
      list-style: none; display: grid; gap: var(--space-md);
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
      /* An expanded card grows alone instead of stretching its row */
      align-items: start;
    }
    .card {
      display: flex; flex-direction: column;
      background: var(--bg-primary); border: 1px solid var(--border-subtle);
      border-radius: var(--radius-lg); overflow: hidden;
      transition: border-color var(--transition-normal), box-shadow var(--transition-normal);
    }
    .card:hover, .card:focus-within { border-color: var(--accent); box-shadow: var(--shadow-elevated); }
    .card__main { display: block; color: inherit; text-decoration: none; }
    .card__main:hover { color: inherit; }
    .card__main:focus-visible { outline-offset: -3px; border-radius: var(--radius-lg) var(--radius-lg) 0 0; }
    .card__thumb {
      aspect-ratio: 16 / 9; background: var(--bg-inset);
      border-bottom: 1px solid var(--border-subtle); overflow: hidden;
    }
    .card__thumb img {
      display: block; width: 100%; height: 100%;
      object-fit: cover; object-position: left top;
    }
    .card__body {
      display: flex; flex-direction: column; gap: var(--space-xs);
      padding: var(--space-md) var(--space-md) 0;
    }
    .card__title { display: flex; align-items: center; justify-content: space-between; gap: var(--space-sm); }
    .card__title h3 { font-size: 1.15rem; font-weight: var(--font-weight-semibold); letter-spacing: -0.01em; margin-right: auto; }
    .chip {
      font-size: 0.72rem; font-weight: var(--font-weight-medium); white-space: nowrap;
      padding: 0 7px; border: 1px solid var(--border-default); border-radius: var(--radius-sm);
      color: var(--text-secondary);
    }
    /* Three lines reserved for each, so every collapsed card on the page is the same height */
    .card__desc { color: var(--text-secondary); font-size: 0.95rem; min-height: 4.5em; }
    .card__io { font-size: 0.85rem; color: var(--text-secondary); min-height: 4.5em; }
    .card__io [aria-hidden] { color: var(--text-tertiary); }
    .card__foot {
      display: flex; align-items: center; justify-content: space-between; gap: var(--space-sm);
      padding: var(--space-sm) var(--space-md) var(--space-md);
    }
    .card__cta {
      color: var(--accent); font-weight: var(--font-weight-medium); font-size: 0.9rem; text-decoration: none;
    }
    .card:hover .card__cta { color: var(--accent-hover); text-decoration: underline; }
    .card__toggle {
      display: inline-flex; align-items: center; gap: 6px;
      font: inherit; font-size: 0.85rem; color: var(--text-secondary);
      background: none; border: 1px solid transparent; border-radius: var(--radius-sm);
      padding: 2px 6px; margin-right: -6px; cursor: pointer;
      transition: color var(--transition-fast), border-color var(--transition-fast);
    }
    .card__toggle[hidden] { display: none; }
    .card__toggle:hover { color: var(--accent); border-color: var(--border-default); }
    .card__chevron {
      width: 7px; height: 7px; margin-top: -3px;
      border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor;
      transform: rotate(45deg); transition: transform var(--transition-normal);
    }
    .card__toggle[aria-expanded='true'] .card__chevron { transform: rotate(225deg); margin-top: 3px; }
    .card__details {
      margin: 0 var(--space-md) var(--space-md); padding-top: var(--space-sm);
      border-top: 1px solid var(--border-subtle);
      font-size: 0.85rem; color: var(--text-secondary);
      display: flex; flex-direction: column; gap: var(--space-sm);
    }
    .card__details ul { padding-left: 1.1em; display: flex; flex-direction: column; gap: var(--space-xs); }
    .card__details[hidden] { display: none; }

    .badge {
      font-size: 0.72rem; font-weight: var(--font-weight-medium);
      padding: 1px 8px; border-radius: var(--radius-sm); white-space: nowrap;
    }
    .badge--stable { color: var(--success); background: color-mix(in srgb, var(--success) 8%, transparent); }
    /* --warning itself is too light for text on white; darken it for contrast */
    .badge--beta { color: color-mix(in srgb, var(--warning) 62%, #000); background: var(--warning-bg); }
    .badge--coming-soon { color: var(--text-secondary); background: color-mix(in srgb, var(--text-secondary) 8%, transparent); }

    /* Apps not released yet: a quiet list, not empty cards */
    .upcoming { margin-top: var(--space-xl); }
    .upcoming h2 { font-size: 0.95rem; font-weight: var(--font-weight-semibold); margin-bottom: var(--space-sm); }
    .upcoming ul { list-style: none; display: flex; flex-direction: column; gap: var(--space-sm); }
    .upcoming__item {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-xs) var(--space-sm);
      padding: var(--space-sm) var(--space-md);
      background: var(--bg-inset); border: 1px solid var(--border-subtle); border-radius: var(--radius-md);
    }
    .upcoming__item h3 { font-size: 1rem; font-weight: var(--font-weight-semibold); }
    .upcoming__desc { color: var(--text-secondary); font-size: 0.9rem; }

    footer {
      margin-top: var(--space-xl); padding: var(--space-lg) 0;
      border-top: 1px solid var(--border-subtle);
      font-size: 0.8rem; color: var(--text-secondary);
    }
    footer .page { display: flex; flex-direction: column; gap: var(--space-sm); }
    footer ul { list-style: none; display: flex; flex-wrap: wrap; gap: var(--space-xs) var(--space-md); }
    footer a { color: var(--text-secondary); }
    footer a:hover { color: var(--accent); }
    .analytics-toggle { background: none; border: 0; padding: 0; font: inherit; color: var(--text-secondary); text-decoration: underline; cursor: pointer; }
    .analytics-toggle:hover { color: var(--accent); }
    .version { font-family: var(--font-mono); }

    @media (max-width: 820px) {
      .intro { padding-top: var(--space-lg); }
      .layout { grid-template-columns: minmax(0, 1fr); }
      .intro { grid-template-columns: minmax(0, 1fr); }
      .intro__logo { display: none; }
      .share { position: static; margin-top: 0; min-height: 0; }
      .lede { font-size: 1.3rem; }
    }
    @media (max-width: 560px) {
      .page { padding: 0 var(--space-md); }
      .bar .page { padding-top: var(--space-sm); padding-bottom: var(--space-sm); }
      .bar nav { order: 3; margin-left: 0; width: 100%; }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition: none !important; }
    }

    /* Auth menu */
    .auth-landing { position: relative; }
    .auth-landing__avatar {
      width: 28px; height: 28px; border-radius: 50%; background: var(--accent);
      color: #fff; font-size: 0.8rem; font-weight: 600; display: flex;
      align-items: center; justify-content: center; border: none;
      cursor: pointer; padding: 0; line-height: 1;
    }
    .auth-landing__avatar:hover { background: var(--accent-hover); }
    .auth-landing__trigger {
      padding: 4px 12px; border: 1px solid var(--border-default); border-radius: var(--radius-md);
      background: var(--bg-primary); font: inherit; font-size: 0.8rem; cursor: pointer; color: var(--text-primary);
    }
    .auth-landing__trigger:hover { border-color: var(--accent); }
    .auth-landing__dropdown {
      position: absolute; top: calc(100% + 4px); right: 0; min-width: 240px;
      background: var(--bg-primary); border: 1px solid var(--border-default); border-radius: var(--radius-md);
      box-shadow: var(--shadow-elevated); padding: 8px; z-index: 100;
    }
    .auth-landing__email {
      font-size: 0.8rem; font-family: var(--font-mono);
      color: var(--text-secondary); padding: 4px; margin-bottom: 4px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .auth-landing__signout {
      display: block; width: 100%; padding: 4px; background: none;
      border: 1px solid var(--border-default); border-radius: var(--radius-sm); color: var(--text-primary);
      font-size: 0.8rem; cursor: pointer; text-align: center;
    }
    .auth-landing__signout:hover { background: var(--accent-muted); }
    .auth-landing__form input {
      width: 100%; padding: 6px 8px; border: 1px solid var(--border-default);
      border-radius: var(--radius-sm); font-size: 0.8rem; box-sizing: border-box;
    }
    .auth-landing__form button {
      width: 100%; margin-top: 8px; padding: 4px 12px; border: 1px solid var(--border-default);
      border-radius: var(--radius-md); background: var(--bg-primary); font-size: 0.8rem; cursor: pointer; color: var(--text-primary);
    }
    .auth-landing__form button:hover { border-color: var(--accent); }
    /* Size of the Turnstile widget: the dropdown grows to hold it and does not jump when it loads. */
    .auth-landing__captcha { min-width: 300px; min-height: 65px; margin-top: 8px; }
    .auth-landing__sent { font-size: 0.8rem; color: var(--text-secondary); margin: 0; }
    .auth-landing__error { font-size: 0.75rem; color: var(--error); margin: 8px 0 0; }

    /* Auth callback page */
    .auth-cb { display: flex; align-items: center; justify-content: center; min-height: 60vh; padding: 24px; }
    .auth-cb__card {
      background: var(--bg-primary); border: 1px solid var(--border-default); border-radius: var(--radius-md);
      padding: 24px 48px; max-width: 420px; width: 100%; text-align: center;
      box-shadow: var(--shadow-elevated);
    }
    .auth-cb__icon { font-size: 2.5rem; color: var(--success); line-height: 1; margin-bottom: 8px; }
    .auth-cb__heading { font-size: 1.25rem; color: var(--text-primary); margin: 0 0 8px; font-weight: 600; }
    .auth-cb__text { color: var(--text-secondary); font-size: 0.9rem; line-height: 1.5; margin: 0; }
    .auth-cb__text + .auth-cb__text { margin-top: 8px; }
    /* --warning itself is too light for text on white; darken it for contrast */
    .auth-cb__text--warning { color: color-mix(in srgb, var(--warning) 62%, #000); }
    .auth-cb__heading--error { color: var(--error); }
    .auth-cb__email {
      color: var(--accent); font-family: var(--font-mono); font-size: 0.9rem;
      margin: 0 0 16px; word-break: break-all;
    }
    .auth-cb__actions { display: flex; justify-content: center; gap: 8px; margin-top: 16px; }
    .auth-cb__button {
      padding: 6px 16px; border: 1px solid var(--border-default); border-radius: var(--radius-md);
      background: var(--bg-primary); font: inherit; font-size: 0.85rem; cursor: pointer; color: var(--text-primary);
    }
    .auth-cb__button:hover { border-color: var(--accent); }
    .auth-cb__button--primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    .auth-cb__button--primary:hover { background: var(--accent-hover); }
    .auth-cb__button:disabled { opacity: 0.6; cursor: default; }
  </style>
</head>
<body>
  <a class="skip-link" href="#apps">Skip to apps</a>
  <header class="bar">
    <div class="page">
      <h1>CaLab${version ? `<span class="version-tag">${versionText}</span>` : ''}</h1>
      <nav aria-label="Project links">
        <ul>
          <li><a href="${DOCS_URL}">Docs</a></li>
          <li><a href="${PYPI_URL}">Python package</a></li>
          <li><a href="${CHANGELOG_URL}">Changelog</a></li>
          <li><a href="${REPO_URL}">GitHub</a></li>
        </ul>
      </nav>
      ${authEnabled ? '<div id="auth-menu" class="auth-landing"></div>' : ''}
    </div>
  </header>
  <main class="page">
    <div class="intro">
      <div class="intro__text">
      <p class="lede">Calcium imaging analysis in the browser, from raw Miniscope video to cell traces and spikes.</p>
      <p class="intro__sub">Nothing to install, and your recordings never leave your computer: every app runs locally on a Rust solver compiled to WebAssembly. In scripts, the <a href="${DOCS_URL}">Python package</a> runs the same solver: <code>pip install calab</code>. Built by the Aharoni Lab at UCLA as part of the <a href="${MINISCOPE_URL}">Miniscope project</a>.</p>
      </div>
      <a class="intro__logo" href="${MINISCOPE_URL}"><img src="miniscope-logo.png" alt="Miniscope" width="480" height="245" /></a>
    </div>
    <div class="layout">
      <div id="apps" class="stages">
${renderStages(released)}
      </div>${renderAside(aside)}
    </div>${upcomingHtml}
  </main>
  <footer>
    <div class="page">
      <p>CaLab collects anonymous usage statistics (features used, run size and speed, errors, basic hardware) with a random ID stored in your browser. Recordings and file names never leave it. Your IP address is sent once to a geolocation service to find your country and region; CaLab does not store it. <button type="button" id="analytics-toggle" class="analytics-toggle" title="Usage statistics are also off when your browser sends Do Not Track"></button></p>
      <ul>
        ${versionLink ? `<li>${versionLink}</li>` : ''}
        <li><a href="${CHANGELOG_URL}">Changelog</a></li>
        <li><a href="${CITATION_URL}">Cite CaLab</a></li>
        <li><a href="${LICENSE_URL}">MIT License</a></li>
        <li><a href="${REPO_URL}">GitHub</a></li>
      </ul>
    </div>
  </footer>
  <script>
    // Usage statistics switch; the key is shared with every app (same origin).
    (() => {
      const btn = document.getElementById('analytics-toggle');
      if (!btn) return;
      const KEY = 'calab_analytics_off';
      const read = () => {
        try { return localStorage.getItem(KEY); } catch { return null; }
      };
      const enabled = () => {
        const v = read();
        if (v === '1') return false;
        if (v === '0') return true;
        return navigator.doNotTrack !== '1';
      };
      const paint = () => { btn.textContent = enabled() ? 'Turn off usage statistics' : 'Turn on usage statistics'; };
      btn.addEventListener('click', () => {
        try { localStorage.setItem(KEY, enabled() ? '1' : '0'); } catch {}
        paint();
      });
      paint();
    })();
    // Card "Details" disclosures: shown only when this script runs.
    for (const btn of document.querySelectorAll('.card__toggle')) {
      const panel = document.getElementById(btn.getAttribute('aria-controls'));
      if (!panel) continue;
      btn.hidden = false;
      btn.addEventListener('click', () => {
        const open = btn.getAttribute('aria-expanded') !== 'true';
        btn.setAttribute('aria-expanded', String(open));
        panel.hidden = !open;
      });
    }
    // --card-h and --card-start on the page: the height of the first app card without its
    // open details, and its top from the top of the page, which the Data sharing panel takes
    // as its height and its highest sticky offset. Runs after the Details buttons show.
    (() => {
      const card = document.querySelector('.card');
      const layout = document.querySelector('.layout');
      if (!card || !layout || !document.querySelector('.share')) return;
      const main = card.querySelector('.card__main');
      const foot = card.querySelector('.card__foot');
      const border = card.offsetHeight - card.clientHeight;
      const h = (el) => el.getBoundingClientRect().height;
      const set = () => {
        layout.style.setProperty('--card-h', \`\${h(main) + h(foot) + border}px\`);
        layout.style.setProperty('--card-start', \`\${card.getBoundingClientRect().top + window.scrollY}px\`);
      };
      const watch = new ResizeObserver(set);
      watch.observe(main);
      watch.observe(foot);
      watch.observe(document.querySelector('.intro') ?? main);
      window.addEventListener('resize', set);
      set();
    })();
  </script>
  ${authEnabled ? authLoader(authScript, { supabaseUrl, supabaseAnonKey, ...(captchaSiteKey ? { captchaSiteKey } : {}) }) : ''}
</body>
</html>
`;
}

/** `value` as a JavaScript literal for an inline script: no `<`, so it cannot end the script element. */
function inlineJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * Starts the sign-in menu (packages/community/src/landing-auth.ts): the
 * magic-link menu in #auth-menu, and the card a sign-in link lands on.
 * `authScript` is imported relative to the page, so it loads under any path
 * the site is served at.
 */
function authLoader(authScript, config) {
  return `<script type="module">
    import { mountLandingAuth } from ${inlineJson(`./${authScript}`)};
    mountLandingAuth(document.getElementById('auth-menu'), ${inlineJson(config)});
  </script>`;
}
