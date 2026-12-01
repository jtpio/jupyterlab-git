const jestJupyterLab = require('@jupyterlab/testutils/lib/jest-config');

const esModules = [
  '@codemirror',
  '@jupyter/ydoc',
  '@jupyterlab/',
  'lib0',
  'nanoid',
  'nbdime',
  'vscode-ws-jsonrpc',
  'y-protocols',
  'y-websocket',
  'yjs'
].join('|');

const baseConfig = jestJupyterLab(__dirname);

module.exports = {
  ...baseConfig,
  automock: false,
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    'packages/lite/src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/**/.ipynb_checkpoints/*'
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['lcov', 'text'],
  moduleNameMapper: {
    ...baseConfig.moduleNameMapper,
    '^@jupyterlab/git$': '<rootDir>/src/index.ts'
  },
  modulePathIgnorePatterns: [
    '<rootDir>/.venv',
    '<rootDir>/build',
    '<rootDir>/jupyterlab_git',
    '<rootDir>/packages/core',
    '<rootDir>/packages/jupyterlab',
    '<rootDir>/packages/lite/jupyterlab_git_lite',
    '<rootDir>/jupyter-config',
    '<rootDir>/ui-tests'
  ],
  reporters: ['default', 'github-actions'],
  setupFiles: ['<rootDir>/testutils/jest-setup-files.js'],
  testRegex: 'src/.*/.*.spec.ts[x]?$',
  transformIgnorePatterns: [`/node_modules/(?!${esModules}).+`]
};
