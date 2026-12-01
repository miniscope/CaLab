/**
 * The cohort (`calab-cohort.json`): the level above the animal. A cohort file lists animal
 * project folders, each labelled with a level of every grouping factor, for statistics across
 * animals. Listing a project never changes it, so a project stays movable and can be in several
 * cohorts. Paths are relative to the cohort file's folder and below it (a browser reaches only
 * what is under a picked folder). A cohort's own runs go in `runs/` beside the file, with their
 * links to project runs carrying the project's id (`RunLink.project`).
 */
import type { CohortFile } from './generated/files';
import { FORMATS, VERSIONS } from './formats.ts';

/** A new cohort id: `c-` and 8 hex digits. */
export function newCohortId(random: () => number = Math.random): string {
  let hex = '';
  for (let i = 0; i < 8; i++) hex += Math.floor(random() * 16).toString(16);
  return `c-${hex}`;
}

/** A cohort file with no factors or projects. */
export function emptyCohort(name: string, now: Date, id: string = newCohortId()): CohortFile {
  const t = now.toISOString();
  return {
    format: FORMATS.cohort,
    version: VERSIONS.cohort,
    cohort: { id, name, notes: '', created: t, updated: t },
    factors: [],
    projects: [],
  };
}

/**
 * What in a cohort file does not hold together, one message per problem: a project path that
 * is absolute or leaves the cohort's folder, a path listed twice, a group naming an unknown
 * factor or level, a project missing a level of some factor.
 */
export function cohortIssues(c: CohortFile): string[] {
  const out: string[] = [];
  const levels = new Map(c.factors.map((f) => [f.id, new Set(f.levels)]));
  const seen = new Set<string>();
  for (const p of c.projects) {
    const parts = p.path.split('/');
    if (p.path.startsWith('/') || parts.includes('..') || p.path === '')
      out.push(`${p.path || '(empty)'}: a project path must be below the cohort's folder.`);
    if (seen.has(p.path)) out.push(`${p.path} is listed twice.`);
    seen.add(p.path);
    for (const [factor, level] of Object.entries(p.groups)) {
      const known = levels.get(factor);
      if (!known) out.push(`${p.path}: no factor "${factor}".`);
      else if (!known.has(level)) out.push(`${p.path}: "${level}" is not a level of ${factor}.`);
    }
    for (const f of c.factors) if (!(f.id in p.groups)) out.push(`${p.path}: no level of ${f.id}.`);
  }
  return out;
}
