import RNConfig from 'react-native-config';
import release from './release.json';

/**
 * Typed, validated access to environment variables (loaded by
 * react-native-config from the `.env` file at build time).
 *
 * Keep ALL environment access in this module so the rest of the app depends on
 * a stable, typed surface rather than raw `Config.*` strings.
 */
const Config = RNConfig as Record<string, string | undefined>;

const MOBILE_SECRET_KEYS = new Set([
  'STARTMESSAGING_API_KEY', 'MESSAGECENTRAL_KEY', 'FCM_SERVICE_ACCOUNT',
  'APP_ENCRYPTION_KEY', 'META_MODEL_API_KEY', 'WHATSAPP_APP_SECRET',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'JWT_SECRET',
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'GOOGLE_CLIENT_SECRET',
  'APPLE_AUTH_KEY',
]);

function assertNoBundledSecrets(): void {
  const leaked = Object.keys(Config).filter((key) => MOBILE_SECRET_KEYS.has(key));
  if (leaked.length > 0) {
    throw new Error(
      'Service secrets must never be bundled into the React Native app. Remove these keys from the mobile build env: ' +
        leaked.join(', ') +
        '. Keep privileged credentials on the authenticated backend instead.',
    );
  }
}

assertNoBundledSecrets();

function apiOrigin(): string {
  const url = Config.API_BASE_URL;
  if (__DEV__) {return url ?? release.origins.staging;}
  const target = Config.APP_ENV;
  if ((target !== 'production' && target !== 'staging') || url !== release.origins[target] ||
      (Config.API_VERSION !== undefined && !/^v\d+$/.test(Config.API_VERSION))) {
    throw new Error('Invalid release API configuration');
  }
  return url;
}

function required(key: string, fallback?: string): string {
  const value = Config[key] ?? fallback;
  if (value === undefined || value === '') {
    // Fail loud in dev; in release the fallback should always be provided.
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(`[env] Missing required env var: ${key}`);
    }
    return '';
  }
  return value;
}

export const ENV = {
  /**
   * FastAPI base URL. Set per environment in `.env` (CI/Codemagic always do).
   * Only development builds may fall back to staging.
   * For a local backend: Android emulator http://10.0.2.2:8000, iOS
   * simulator http://localhost:8000.
   */
  apiBaseUrl: apiOrigin(),
  apiVersion: required('API_VERSION', 'v1'),
  apiTimeoutMs: Number(Config.API_TIMEOUT_MS ?? 15000),
  /** Page size for paginated lists (e.g. transaction history). */
  transactionsPageSize: Number(Config.TRANSACTIONS_PAGE_SIZE ?? 20),
  /**
   * Timeout for the AI receipt scan request (ms). OCR + AI extraction is slower
   * than a normal API call, so it gets its own, longer budget.
   */
  receiptScanTimeoutMs: Number(Config.RECEIPT_SCAN_TIMEOUT_MS ?? 120000), // a 60-line bill is ~45 s on the AI alone
  /**
   * Below this confidence the categorization UI flags the result for review.
   */
  categorizationConfidenceThreshold: Number(
    Config.CATEGORIZATION_CONFIDENCE_THRESHOLD ?? 0.6,
  ),
  /** Default hour (0–23, local) for the daily summary notification. */
  dailySummaryDefaultHour: Number(Config.DAILY_SUMMARY_DEFAULT_HOUR ?? 20),
  /**
   * Whether the WhatsApp delivery channel is enabled. Off by default — the
   * channel is wired and ready but only activates once the backend is in place.
   */
  whatsappEnabled:
    (Config.WHATSAPP_ENABLED ?? 'false').toLowerCase() === 'true',
} as const;

/** Fully-qualified API root, e.g. https://smart-cashbook-api.onrender.com/api/v1 */
export const API_ROOT = `${ENV.apiBaseUrl}/api/${ENV.apiVersion}`;
