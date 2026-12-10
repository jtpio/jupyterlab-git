import type { ILiteTerminalAPIClient } from '@jupyterlite/terminal';
import { UUID } from '@lumino/coreutils';

/**
 * File of the shell file system that receives the standard output.
 */
const OUTPUT_FILE = '/tmp/jupyterlab-git.out';

/**
 * Default time to wait for a command, in milliseconds.
 */
const DEFAULT_TIMEOUT = 30000;

/**
 * Error of a command that opens a file that another writer deleted: the
 * shell keeps its own view of the files that it knows.
 */
const STALE_FILE = /^Error: Path .* does not exist\.$/m;

/**
 * Error of a command that stops on a JavaScript exception.
 */
const EXCEPTION = /^Error: /m;

/**
 * Characters that the line editor of the shell does not keep: it reads the
 * control characters as keys (a tab completes a path) and drops the format
 * characters (the joiner of an emoji).
 */
const KEY_CHARACTERS = /[^\P{Cc}\n]|\p{Cf}/u;

/**
 * Headless shell of the JupyterLite terminal.
 */
type HeadlessShell = Awaited<
  ReturnType<ILiteTerminalAPIClient['createHeadlessShell']>
>;

/**
 * Result of a shell command.
 */
export interface IShellResult {
  /**
   * Exit code of the command
   */
  exitCode: number;
  /**
   * Standard output
   */
  stdout: string;
  /**
   * Standard error
   */
  stderr: string;
}

/**
 * Quote an argument for the cockle shell.
 *
 * The shell has no escape character: a single quote is passed in double quotes.
 *
 * @throws {Error} If the argument has a character that the shell does not keep
 */
export function quote(arg: string): string {
  if (KEY_CHARACTERS.test(arg)) {
    throw new Error(
      'Git in the browser cannot use text with control or format characters, such as a tab or an emoji with a joiner.'
    );
  }
  return "'" + arg.replace(/'/g, "'\"'\"'") + "'";
}

/**
 * Remove the ANSI escape sequences of a terminal output.
 */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

/**
 * Shell that runs the commands in a headless shell of the JupyterLite terminal.
 */
export class TerminalShell {
  /**
   * Create the shell.
   *
   * @param client Terminal API client of JupyterLite
   */
  constructor(client: ILiteTerminalAPIClient) {
    this._client = client;
  }

  /**
   * Run command lines; the caller runs one call at a time.
   */
  async run(
    command: string | string[],
    options: TerminalShell.IRunOptions = {}
  ): Promise<IShellResult> {
    let result = await this._runOnce(command, options);
    if (STALE_FILE.test(result.stderr)) {
      // A new shell has a new view of the file system.
      this._stop();
      if (options.retry) {
        result = await this._runOnce(command, options);
      }
    }
    if (result.exitCode === 0 && EXCEPTION.test(result.stderr)) {
      // The shell gives the exit code of the command before the exception.
      result.exitCode = 1;
    }
    return result;
  }

  /**
   * Run command lines one time, and read their standard output from the
   * output file.
   */
  private async _runOnce(
    command: string | string[],
    options: TerminalShell.IRunOptions
  ): Promise<IShellResult> {
    const timeout = options.timeout ?? DEFAULT_TIMEOUT;
    const cwd = options.cwd;
    if (cwd !== undefined && cwd !== this._cwd) {
      // A failed `cd` must stop here: the command must not run elsewhere.
      const cd = await this._execute(`cd ${quote(cwd)}`, timeout);
      if (cd.exitCode !== 0) {
        return { exitCode: cd.exitCode, stdout: '', stderr: cd.output };
      }
      this._cwd = cwd;
    }

    // The terminal mixes the outputs and changes the line endings: a file
    // keeps the standard output apart, and base64 keeps its bytes.
    const script = (Array.isArray(command) ? command : [command])
      .map((line, index) => `${line} ${index ? '>>' : '>'} ${OUTPUT_FILE}`)
      .join('; ');
    const run = await this._execute(script, timeout);
    const read = await this._execute(`base64 ${OUTPUT_FILE}`, timeout);
    return {
      exitCode: run.exitCode,
      stdout: read.exitCode === 0 ? decodeBase64(read.output) : '',
      stderr: run.output
    };
  }

  /**
   * Execute a command line in the headless shell.
   *
   * @returns The exit code, and the output without the colors
   */
  private async _execute(
    code: string,
    timeout: number
  ): Promise<{ exitCode: number; output: string }> {
    const session = await this._start();
    // The shell echoes the command line: the output starts after the marker.
    const marker = `jupyterlab-git-${UUID.uuid4()}`;
    session.output = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let exitCode: number;
    try {
      const done = session.shell.input(`echo ${marker}; ${code}\r`);
      const expired = new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), timeout);
      });
      if ((await Promise.race([done, expired])) === 'timeout') {
        throw new Error(
          `The command did not end after ${timeout / 1000} seconds: ${code}`
        );
      }
      exitCode = await session.shell.exitCode();
    } catch (error) {
      // The shell cannot stop a command: the next command needs a new shell.
      this._stop();
      throw error;
    } finally {
      clearTimeout(timer);
    }

    const output = stripAnsi(session.output.replace(/\r\n/g, '\n'));
    const start = output.indexOf(`${marker}\n`);
    return {
      exitCode,
      output: start === -1 ? output : output.slice(start + marker.length + 1)
    };
  }

  /**
   * Dispose of the headless shell; the next command starts a new one.
   */
  private _stop(): void {
    const session = this._session;
    this._session = null;
    this._cwd = null;
    session?.then(
      ({ shell }) => shell.dispose(),
      () => undefined
    );
  }

  /**
   * Start the headless shell if needed.
   */
  private _start(): Promise<Private.ISession> {
    if (this._session === null) {
      const buffer = { output: '' };
      const session = this._client
        .createHeadlessShell({
          shellId: `jupyterlab-git-${UUID.uuid4()}`,
          // Nobody can answer a prompt in the headless shell.
          environment: { GIT_CREDENTIAL_CALLBACK: '0', PS1: '' },
          outputCallback: (text: string) => {
            buffer.output += text;
          }
        })
        .then(shell => Object.assign(buffer, { shell }));
      session.catch(() => {
        if (this._session === session) {
          this._session = null;
        }
      });
      this._session = session;
    }
    return this._session;
  }

  private _client: ILiteTerminalAPIClient;
  private _cwd: string | null = null;
  private _session: Promise<Private.ISession> | null = null;
}

export namespace TerminalShell {
  /**
   * Options to run a command.
   */
  export interface IRunOptions {
    /**
     * Working directory, as an absolute path of the shell file system
     */
    cwd?: string;
    /**
     * Time to wait for the command, in milliseconds
     */
    timeout?: number;
    /**
     * Whether the command can run again in a new shell, if the shell has an
     * old view of the files. Only for the commands that do not write.
     */
    retry?: boolean;
  }
}

/**
 * Decode the base64 text of the terminal output as UTF-8.
 */
function decodeBase64(text: string): string {
  const binary = atob(text.replace(/\s/g, ''));
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

namespace Private {
  /**
   * Headless shell, with the output of its current command.
   */
  export interface ISession {
    shell: HeadlessShell;
    output: string;
  }
}
