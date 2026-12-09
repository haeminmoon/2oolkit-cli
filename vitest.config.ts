import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Every test file starts with an empty TOOLKIT_HOME and no exchange credentials from the developer's shell.
    setupFiles: ['src/__tests__/setup-env.ts'],
    testTimeout: 30_000,
    // a setup step may build the stand-in bot program first (a C# compile on Windows, once per file): slow runners
    // take longer than the default 10 s for it
    hookTimeout: 30_000,
  },
});
