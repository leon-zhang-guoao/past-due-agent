/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_OMA_RELEASE_TAG?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
