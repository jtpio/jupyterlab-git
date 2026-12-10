import {
  JupyterFrontEnd,
  JupyterFrontEndPlugin
} from '@jupyterlab/application';
import { IGitBackend } from '@jupyterlab/git';
import { ILiteTerminalAPIClient } from '@jupyterlite/terminal';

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
  requires: [ILiteTerminalAPIClient],
  provides: IGitBackend,
  autoStart: true,
  activate: async (
    app: JupyterFrontEnd,
    client: ILiteTerminalAPIClient
  ): Promise<IGitBackend> => {
    const { GitLiteBackend } = await import('./backend');
    return new GitLiteBackend(client, app.serviceManager.contents);
  }
};

export default backend;
