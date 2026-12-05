/** The Vite env the shared UI reads; every app adds its own keys in its vite-env.d.ts. */
interface ImportMetaEnv {
  readonly BASE_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
