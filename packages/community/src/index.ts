// Supabase client
export { communityCaptchaSiteKey, getSupabase, supabaseEnabled } from './supabase.ts';

// CAPTCHA of the sign-ins
export { TURNSTILE_BLOCKED_MESSAGE, showTurnstile } from './turnstile.ts';
export type { TurnstileApi, TurnstileCheck, TurnstileOptions } from './turnstile.ts';

// Auth
export { subscribeAuth, signInWithEmail, signOut } from './auth.ts';
export type { User, AuthState } from './auth.ts';

// Sign-in links (signin-link.ts): the page a link opens, and its prompt
export { communitySignInLink } from './supabase.ts';
export { isAuthCallback, linkError, tokensFromHash } from './signin-link.ts';
export type { PendingSignIn, SignInLink } from './signin-link.ts';

// CRUD factory
export { createSubmissionService } from './submission-service.ts';
export type { SubmissionService } from './submission-service.ts';

// Field options
export {
  BEHAVIOR_OPTIONS,
  EXPRESSION_OPTIONS,
  GENOTYPE_OPTIONS,
  INDICATOR_OPTIONS,
  PREPARATION_OPTIONS,
  SCOPE_MODEL_OPTIONS,
} from './field-options.ts';

// Analytics
export { initSession, trackEvent, updateTesterTag } from './analytics.ts';
export type { AnalyticsEventName } from './analytics.ts';
export { analyticsEnabled, setAnalyticsEnabled, ANALYTICS_OFF_KEY } from './analytics-consent.ts';

// Utilities
export { computeDatasetHash } from './dataset-hash.ts';
export { demoPresetMetadata, readDemoPreset } from './demo-preset.ts';

// GitHub URLs
export {
  buildFieldOptionRequestUrl,
  buildFeedbackUrl,
  buildFeatureRequestUrl,
  buildBugReportUrl,
} from './github-issue-url.ts';
export type { AppLabel } from './github-issue-url.ts';

// Reactive community store (SolidJS signals — requires solid-js peer dep)
// Importing is side-effect free; the auth subscription starts on
// initCommunityStore() or the first user()/authLoading() read.
export {
  initCommunityStore,
  user,
  authLoading,
  fieldOptions,
  fieldOptionsLoading,
  loadFieldOptions,
} from './community-store.ts';

// Types
export type {
  BaseSubmission,
  BaseFilterState,
  DataSource,
  SubmissionValidationResult,
  FieldOption,
  FieldOptions,
} from './types.ts';

export {
  getTesterTag,
  setTesterTag,
  sanitizeTesterTag,
  TESTER_TAG_KEY,
  TESTER_TAG_MAX,
} from './tester-tag.ts';

// Donated recordings: sign-in to their project and review
export {
  donationAuthLoading,
  donationEnabled,
  donationSignInLink,
  donationUser,
  getDonationSupabase,
  initDonationAuth,
  isDonationAuthReturn,
  separateDonationProject,
  donationCaptchaSiteKey,
  signInForDonation,
  signOutDonation,
} from './donation-auth.ts';
export {
  DONATION_MAX_CHUNK_BYTES,
  DonationApiError,
  donationPreviewUrl,
  listDonations,
  reviewDonation,
  setDonationBenchmark,
} from './donation-service.ts';
export type {
  DonationFile,
  DonationLicense,
  DonationMeta,
  DonationRow,
  DonationStatus,
  PresignedRequest,
} from './donation-service.ts';

// Data sharing (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md)
export {
  SHARE_APPS,
  SHARE_FILE_NAME_MAX,
  SHARE_KINDS,
  SHARE_KIND_EXTENSIONS,
  SHARE_KIND_NAMES,
  SHARE_CREDIT_LAB_MAX,
  SHARE_CREDIT_NAME_MAX,
  SHARE_MAX_FILES,
  SHARE_MAX_FILE_BYTES,
  SHARE_MAX_PARTS_PER_CALL,
  SHARE_META_MAX_BYTES,
  SHARE_NOTES_MAX,
  SHARE_PART_SIZE,
  SHARE_PROTOCOL_TEXT,
  SHARE_RIGHTS_TEXT,
  SHARE_STATUSES,
  SHARE_TERMS,
  SHARE_TERMS_AGREE_TEXT,
  SHARE_TERMS_TITLE,
  SHARE_TERMS_VERSION,
  SHARE_TITLE_MAX,
  SHARE_USE_TEXT,
  ShareApiError,
  createShare,
  deleteShare,
  finishShare,
  getShareLimits,
  guessKind,
  kindAccepts,
  kindsFor,
  listShares,
  newAccountNote,
  newPoolError,
  reviewShare,
  shareDownloadUrl,
  shareFileNameError,
  shareFilesError,
  shareUploadComplete,
  shareUploadParts,
  shareUploadStart,
} from './share-service.ts';
export type {
  NewShare,
  PartRequest,
  Share,
  ShareApp,
  ShareFile,
  ShareKind,
  ShareLimits,
  SharePresignedRequest,
  ShareStatus,
  ShareTermsPoint,
  UploadStart,
  UploadedPart,
  UsageLimit,
} from './share-service.ts';
export { uploadShareFile } from './share-upload.ts';
export type { FetchFn, UploadShareFileOptions } from './share-upload.ts';
export { SHA256_SLICE_BYTES, sha256File } from './share-hash.ts';
export {
  PROGRESS_THROTTLE_MS,
  RATE_MIN_SPAN_MS,
  RATE_WINDOW_MS,
  createRateTracker,
  formatEta,
  formatRate,
  throttle,
  transferStatsText,
} from './transfer-stats.ts';
export type { RateTracker, Throttled } from './transfer-stats.ts';
export type { Sha256FileOptions } from './share-hash.ts';
