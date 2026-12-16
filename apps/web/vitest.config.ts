import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Setup tests require an empty user table. Other integration suites create users in their own workspaces.
    fileParallelism: process.env.PRESSPELL_INTEGRATION_DB !== '1',
  },
});
