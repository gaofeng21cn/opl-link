import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: './wrangler.toml' },
    miniflare: {
      bindings: {
        OPL_LINK_TOKEN_HASH_KEY: 'test-token-hash-key-012345678901234567890123456789',
        OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY: 'test-idempotency-encryption-key-012345678901234567890123456789',
        OPL_LINK_OPERATOR_TOKEN: 'test-operator-token',
        ABLY_API_KEY: 'test-key:test-secret',
      },
    },
  })],
  test: { setupFiles: [] },
});
