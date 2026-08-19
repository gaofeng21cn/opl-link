declare module '*.sql?raw' {
  const value: string;
  export default value;
}

declare namespace Cloudflare {
  interface Env {
    OPL_LINK_DB: D1Database;
    OPL_LINK_TOKEN_HASH_KEY: string;
    OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY: string;
    OPL_LINK_OPERATOR_TOKEN: string;
    ABLY_API_KEY: string;
    OPL_LINK_ENVIRONMENT?: string;
    OPL_LINK_COHORT_ID?: string;
    OPL_LINK_SERVICE_ORIGIN?: string;
    OPL_LINK_ACTIVE_PAIR_LIMIT?: string;
    OPL_LINK_WARNING_THRESHOLD?: string;
    OPL_LINK_CLOCK_SKEW_SECONDS?: string;
  }
}
