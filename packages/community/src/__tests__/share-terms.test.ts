import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SHARE_TERMS, SHARE_TERMS_TITLE, SHARE_TERMS_VERSION } from '../share-service.ts';

/** The migration that records the terms in force in `share_terms`. */
const MIGRATION = new URL(
  '../../../../supabase/migrations/024_share_terms_v2.sql',
  import.meta.url,
);

/** The title and points the migration inserts for `version`. */
function recorded(sql: string, version: string): { title: string; points: unknown } {
  const m = new RegExp(`'${version}',\\s*'([^']*)',\\s*'(\\[[^']*\\])'::jsonb`).exec(sql);
  if (!m) throw new Error(`no share_terms row for ${version}`);
  return { title: m[1], points: JSON.parse(m[2]) };
}

describe('sharing terms', () => {
  it('match the text recorded in share_terms, word for word', () => {
    const row = recorded(readFileSync(MIGRATION, 'utf8'), SHARE_TERMS_VERSION);
    expect(row.title).toBe(SHARE_TERMS_TITLE);
    expect(row.points).toEqual(SHARE_TERMS);
  });

  it('have a heading and text for every point', () => {
    for (const p of SHARE_TERMS) {
      expect(p.heading.trim()).not.toBe('');
      expect(p.text.trim()).not.toBe('');
    }
  });
});
