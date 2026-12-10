/**
 * Configuration for Playwright to test the JupyterLite backend
 */
const baseConfig = require('@jupyterlab/galata/lib/playwright-config');

module.exports = {
  ...baseConfig,
  testDir: './lite/tests',
  // Git runs in WebAssembly: the first command loads it.
  timeout: 120 * 1000,
  expect: { timeout: 30 * 1000 },
  use: {
    ...baseConfig.use,
    baseURL: 'http://127.0.0.1:8000'
  },
  webServer: {
    command: 'python lite/serve.py',
    url: 'http://127.0.0.1:8000/lab/index.html',
    timeout: 120 * 1000,
    reuseExistingServer: !process.env.CI
  }
};
