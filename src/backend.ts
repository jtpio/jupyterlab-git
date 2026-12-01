import { ServerConnection } from '@jupyterlab/services';
import { ReadonlyJSONObject } from '@lumino/coreutils';
import { requestAPI } from './git';
import { IGitBackend } from './tokens';

/**
 * Git backend that calls the REST API of the Jupyter server extension.
 */
export class GitServerBackend implements IGitBackend {
  /**
   * Create the backend.
   *
   * @param serverSettings Server connection settings; default `ServerConnection.makeSettings()`
   */
  constructor(serverSettings?: ServerConnection.ISettings) {
    this._serverSettings = serverSettings;
  }

  /**
   * Call an endpoint of the Git API.
   */
  request<T>(
    endPoint: string,
    method = 'GET',
    body: Partial<ReadonlyJSONObject> | null = null
  ): Promise<T> {
    return requestAPI<T>(endPoint, method, body, 'git', this._serverSettings);
  }

  private _serverSettings: ServerConnection.ISettings | undefined;
}
