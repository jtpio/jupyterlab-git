import {
  JupyterFrontEnd,
  JupyterFrontEndPlugin
} from '@jupyterlab/application';
import { IGitBackend } from '@jupyterlab/git';
import { GitLiteBackend } from './backend';
import { TerminalShell } from './shell';

export { GitLiteBackend } from './backend';
export { TerminalShell } from './shell';
export type { IShell, IShellResult } from './shell';

/**
 * Provides the Git backend that runs git2cpp in the JupyterLite terminal.
 *
 * It replaces the `@jupyterlab/git:backend` plugin, which calls the Jupyter
 * server extension.
 */
const backend: JupyterFrontEndPlugin<IGitBackend> = {
  id: '@jupyterlab/git-lite:backend',
  description:
    'Provides the Git backend that runs git2cpp in the JupyterLite terminal.',
  provides: IGitBackend,
  autoStart: true,
  activate: (app: JupyterFrontEnd): IGitBackend => {
    return new GitLiteBackend({
      // Nobody can answer a prompt in the headless shell.
      shell: new TerminalShell(app.commands, { GIT_CREDENTIAL_CALLBACK: '0' }),
      contents: app.serviceManager.contents
    });
  }
};

export default backend;
