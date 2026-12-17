# @calab/community

Supabase data access layer for community parameter sharing in CaLab.

This package is **optional** — the app works fully offline without it. When Supabase credentials are configured, users can submit and browse deconvolution parameters shared by others.

Depends on `@calab/core`. External dependency: `@supabase/supabase-js`.

```
@calab/core
  ↑
@calab/community
  ↑
apps/catune
```

## Boundary Rule

Only `supabase.ts` may import `@supabase/supabase-js` (~45 KB). The SDK is lazy-loaded on first use via dynamic import. The `supabaseEnabled` boolean is re-exported through the barrel so the app can conditionally render community UI. This boundary is enforced by ESLint `no-restricted-imports`.

`donation-auth.ts` (the sharing project's own client) and `landing-auth.ts` also load the SDK. `landing-auth.ts` is the landing page's sign-in menu: it is not in the barrel and imports only `signin-link.ts` and `turnstile.ts` from the package (a sign-in link asks there as it does in the apps), because `scripts/combine-dist.mjs` bundles it on its own for the landing page (`scripts/lib/landing-auth-bundle.mjs`).

## Exports

| Export                                                                                          | Source                 | Description                                           |
| ----------------------------------------------------------------------------------------------- | ---------------------- | ----------------------------------------------------- |
| `getSupabase`, `supabaseEnabled`                                                                | `supabase.ts`          | Lazy Supabase client singleton and availability flag  |
| `communityCaptchaSiteKey`                                                                       | `supabase.ts`          | Turnstile site key of the project's sign-ins, if any  |
| `showTurnstile`, `TURNSTILE_BLOCKED_MESSAGE`                                                    | `turnstile.ts`         | The Turnstile check of a sign-in form                 |
| `submitParameters`, `fetchSubmissions`, `fetchFieldOptions`, `deleteSubmission`                 | `community-service.ts` | CRUD operations for community submissions             |
| `INDICATOR_OPTIONS`                                                                             | `field-options.ts`     | Hardcoded option arrays for submission form dropdowns |
| `buildFieldOptionRequestUrl`, `buildFeedbackUrl`, `buildFeatureRequestUrl`, `buildBugReportUrl` | `github-issue-url.ts`  | GitHub issue URL builders for community feedback      |
| `validateSubmission`                                                                            | `quality-checks.ts`    | Submission quality validation                         |
| `submitToSupabase`                                                                              | `submit-action.ts`     | Form → payload → Supabase submission pipeline         |
| `DataSource`, `CommunitySubmission`, `SubmissionPayload`, `FilterState`, ...                    | `types.ts`             | Community data types                                  |
