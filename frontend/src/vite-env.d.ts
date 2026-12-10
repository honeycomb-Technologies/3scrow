/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CARDANO_PROVIDER?: string;
  readonly VITE_DEMETER_API_KEY?: string;
  readonly VITE_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_KOIOS_API_KEY?: string;
  readonly VITE_MIDNIGHT_MODE?: string;
  readonly VITE_MIDNIGHT_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_MIDNIGHT_PROOF_SERVER_URL?: string;
  readonly VITE_MIDNIGHT_ATTESTOR_SEED?: string;
  readonly VITE_DEPLOYMENT_JSON_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
