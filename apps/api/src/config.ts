import { existsSync } from 'node:fs';

// Single .env at the monorepo root; in production vars come from the environment.
const rootEnv = new URL('../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const config = {
  port: Number(process.env['API_PORT'] ?? 4000),
  databaseUrl: required('DATABASE_URL'),
  webUrl: process.env['WEB_URL'] ?? 'http://localhost:3000',
  /** Public URL of this API — OAuth redirect URIs are built from it. */
  apiUrl: process.env['API_URL'] ?? 'http://localhost:4000',
  /** Optional: connecting Pinterest is unavailable without it. */
  pinterest:
    process.env['PINTEREST_APP_ID'] && process.env['PINTEREST_APP_SECRET']
      ? { appId: process.env['PINTEREST_APP_ID'], appSecret: process.env['PINTEREST_APP_SECRET'] }
      : undefined,
  /** Optional: connecting Instagram (Meta Unified login, read-only configuration) needs all three. */
  instagram:
    process.env['META_APP_ID'] &&
    process.env['META_APP_SECRET'] &&
    process.env['INSTAGRAM_CONFIG_ID']
      ? {
          appId: process.env['META_APP_ID'],
          appSecret: process.env['META_APP_SECRET'],
          configId: process.env['INSTAGRAM_CONFIG_ID'],
        }
      : undefined,
  /** Optional: connecting Etsy shops needs the app's keystring and shared secret. */
  etsy:
    process.env['ETSY_KEYSTRING'] && process.env['ETSY_SHARED_SECRET']
      ? {
          keystring: process.env['ETSY_KEYSTRING'],
          sharedSecret: process.env['ETSY_SHARED_SECRET'],
        }
      : undefined,
  /** Optional: connecting TikTok (Login Kit, read-only scopes) needs the app's client key and secret. */
  tiktok:
    process.env['TIKTOK_CLIENT_KEY'] && process.env['TIKTOK_CLIENT_SECRET']
      ? {
          clientKey: process.env['TIKTOK_CLIENT_KEY'],
          clientSecret: process.env['TIKTOK_CLIENT_SECRET'],
        }
      : undefined,
  /**
   * Short links (ADR-0027): the Worker on `baseUrl` reads them from Workers KV, written here with
   * the Cloudflare API. Optional: without it links have only their full form. `clickSecret`: the
   * Worker reports clicks with it.
   */
  shortLinks:
    process.env['CF_ACCOUNT_ID'] && process.env['CF_API_TOKEN'] && process.env['GO_KV_NAMESPACE_ID']
      ? {
          accountId: process.env['CF_ACCOUNT_ID'],
          apiToken: process.env['CF_API_TOKEN'],
          namespaceId: process.env['GO_KV_NAMESPACE_ID'],
          baseUrl: process.env['GO_BASE_URL'] || 'https://go.adelie.space',
        }
      : undefined,
  goClickSecret: process.env['GO_CLICK_SECRET'] || undefined,
  /**
   * AI (ADR-0024, ADR-0029): OpenAI Responses API. Optional: without the key AI features are off.
   * Prices are USD per million tokens of the model in use; the limit is per project per month.
   */
  ai: process.env['OPENAI_API_KEY']
    ? {
        apiKey: process.env['OPENAI_API_KEY'],
        model: process.env['AI_MODEL'] || 'gpt-6.1-terra',
        price: {
          input: Number(process.env['AI_PRICE_INPUT'] ?? 1),
          cachedInput: Number(process.env['AI_PRICE_CACHED_INPUT'] ?? 0.05),
          output: Number(process.env['AI_PRICE_OUTPUT'] ?? 5),
        },
        monthlyLimitUsd: Number(process.env['AI_MONTHLY_LIMIT_USD'] ?? 5),
      }
    : undefined,
  /**
   * Images (ADR-0044): Nano Banana through the Gemini API, for "Place a product" in the cloud. Optional: without the
   * key the editor offers only the PC. Prices are USD per million tokens; the limit is per project per month.
   */
  image: process.env['GEMINI_API_KEY']
    ? {
        apiKey: process.env['GEMINI_API_KEY'],
        // Nano Banana Pro: of three models it kept the owner's outline best (2 of 2, test 2026-12-01)
        model: process.env['IMAGE_MODEL'] || 'gemini-3-pro-image',
        price: {
          // Pro's Gemini API prices: $2 / 1M input, $120 / 1M image output (≈ $0.134 a 2K frame)
          input: Number(process.env['IMAGE_PRICE_INPUT'] ?? 2),
          output: Number(process.env['IMAGE_PRICE_OUTPUT'] ?? 120),
        },
        monthlyLimitUsd: Number(process.env['IMAGE_MONTHLY_LIMIT_USD'] ?? 10),
        /** Allows "one more request when the rug left the zone" (asked per request in the editor); IMAGE_SIZE_RETRY=0 forbids it. */
        sizeRetry: process.env['IMAGE_SIZE_RETRY'] !== '0',
        /** A vision model reading a scene's floor lines (perspective grid in the editor), ~$0.002 a scene. */
        vision: {
          model: process.env['IMAGE_VISION_MODEL'] || 'gemini-3.8-flash',
          // estimates - check against the billing page
          price: {
            input: Number(process.env['IMAGE_VISION_PRICE_INPUT'] ?? 0.5),
            output: Number(process.env['IMAGE_VISION_PRICE_OUTPUT'] ?? 3),
          },
        },
      }
    : undefined,
  auth: {
    secret: required('BETTER_AUTH_SECRET'),
    url: process.env['BETTER_AUTH_URL'] ?? 'http://localhost:4000',
    /**
     * Deployed environments: the session cookie is set for the parent domain (e.g. `adelie.space`)
     * so the web app's server sees it; the prefix keeps environments apart (dev vs prod cookies).
     */
    cookieDomain: process.env['AUTH_COOKIE_DOMAIN'] || undefined,
    cookiePrefix: process.env['AUTH_COOKIE_PREFIX'] || 'better-auth',
    /** Comma-separated emails allowed to sign up; empty = open sign-up (local development). */
    signupAllowlist: (process.env['SIGNUP_ALLOWLIST'] ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  },
} as const;
