// Secrets aren't in wrangler.jsonc, so `wrangler types` only sees them when .dev.vars exists.
// Declared here so type-checking works without local secrets.
declare namespace Cloudflare {
  interface Env {
    SPOTIFY_CLIENT_ID: string;
    SPOTIFY_CLIENT_SECRET: string;
    TOKEN_ENC_KEY: string;
  }
}
interface Env {
  SPOTIFY_CLIENT_ID: string;
  SPOTIFY_CLIENT_SECRET: string;
  TOKEN_ENC_KEY: string;
}
