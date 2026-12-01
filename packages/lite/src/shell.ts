import { CommandRegistry } from '@lumino/commands';
import { PromiseDelegate, UUID } from '@lumino/coreutils';

/**
 * Commands of the JupyterLite terminal that run a headless shell.
 */
const START_SHELL = '@jupyterlite/terminal:start-shell';
const EXECUTE_SHELL = '@jupyterlite/terminal:execute-shell';
const SHUTDOWN_SHELL = '@jupyterlite/terminal:shutdown-shell';

/**
 * File of the shell file system that receives the standard output.
 */
const OUTPUT_FILE = '/tmp/jupyterlab-git.out';

/**
 * Default time to wait for a command, in milliseconds.
 */
const DEFAULT_TIMEOUT = 30000;

/**
 * Time to wait for the terminal extension, in milliseconds.
 */
const TERMINAL_TIMEOUT = 20000;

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
 * Shell that runs the Git commands.
 */
export interface IShell {
  /**
   * Run a command line, or command lines whose outputs are concatenated.
   *
   * @param command Command lines; quote the arguments with `quote`
   * @param options Run options
   * @returns The outputs, and the exit code of the last command
   */
  run(
    command: string | string[],
    options?: IShell.IRunOptions
  ): Promise<IShellResult>;
}

export namespace IShell {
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
  }
}

/**
 * Quote an argument for the cockle shell.
 *
 * The shell has no escape character: a single quote is passed in double quotes.
 */
export function quote(arg: string): string {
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
export class TerminalShell implements IShell {
  /**
   * Create the shell.
   *
   * @param commands Application command registry
   * @param environment Environment variables to set in the shell
   */
  constructor(
    commands: CommandRegistry,
    environment: Record<string, string> = {}
  ) {
    this._commands = commands;
    this._environment = environment;
  }

  /**
   * Run command lines. The calls run one at a time.
   */
  run(
    command: string | string[],
    options: IShell.IRunOptions = {}
  ): Promise<IShellResult> {
    const result = this._queue.then(() => this._run(command, options));
    this._queue = result.catch(() => undefined);
    return result;
  }

  private async _run(
    command: string | string[],
    options: IShell.IRunOptions
  ): Promise<IShellResult> {
    let result = await this._runOnce(command, options);
    if (STALE_FILE.test(result.stderr)) {
      // A new shell has a new view of the file system.
      await this._stop();
      result = await this._runOnce(command, options);
    }
    if (result.exitCode === 0 && EXCEPTION.test(result.stderr)) {
      // The shell gives the exit code of the command before the exception.
      result.exitCode = 1;
    }
    return result;
  }

  private async _runOnce(
    command: string | string[],
    options: IShell.IRunOptions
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

    // The terminal mixes the outputs and adds colors: a file keeps the
    // standard output apart and plain.
    const script = (Array.isArray(command) ? command : [command])
      .map((line, index) => `${line} ${index ? '>>' : '>'} ${OUTPUT_FILE}`)
      .join('; ');
    const run = await this._execute(script, timeout);
    const read = await this._execute(`cat ${OUTPUT_FILE}`, timeout);
    return { exitCode: run.exitCode, stdout: read.output, stderr: run.output };
  }

  /**
   * Execute a command line in the headless shell.
   */
  private async _execute(
    code: string,
    timeout: number
  ): Promise<{ exitCode: number; output: string }> {
    const shellName = await this._start();
    // The terminal echoes the command line: the output starts after the marker.
    const marker = `jupyterlab-git-${UUID.uuid4()}`;
    const result = (await this._commands.execute(EXECUTE_SHELL, {
      code: `echo ${marker}; ${code}`,
      shellName,
      timeout
    })) as any;

    if (result.status === 'timeout' || typeof result.exitCode !== 'number') {
      // The terminal refuses to reuse a shell after a timeout.
      await this._stop();
      throw new Error(result.message ?? 'The shell command failed.');
    }

    const output = String(result.output ?? '');
    const start = output.indexOf(`${marker}\n`);
    return {
      exitCode: result.exitCode,
      output: stripAnsi(
        start === -1 ? output : output.slice(start + marker.length + 1)
      )
    };
  }

  /**
   * Shut down the headless shell; the next command starts a new one.
   */
  private async _stop(): Promise<void> {
    const starting = this._shellName;
    this._shellName = null;
    this._cwd = null;
    try {
      await this._commands.execute(SHUTDOWN_SHELL, {
        shellName: await starting
      });
    } catch {
      // The shell is not usable anyway.
    }
  }

  /**
   * Start the headless shell if needed.
   *
   * @returns The name of the shell
   */
  private async _start(): Promise<string> {
    if (this._shellName === null) {
      this._shellName = this._create();
      this._shellName.catch(() => {
        this._shellName = null;
      });
    }
    return this._shellName;
  }

  private async _create(): Promise<string> {
    await this._terminalReady();
    const { shellName } = (await this._commands.execute(
      START_SHELL,
      {}
    )) as any;
    for (const [name, value] of Object.entries(this._environment)) {
      await this._commands.execute(EXECUTE_SHELL, {
        code: `export ${name}=${quote(value)}`,
        shellName
      });
    }
    return shellName;
  }

  /**
   * Wait for the commands of the terminal extension.
   */
  private async _terminalReady(): Promise<void> {
    const commands = this._commands;
    if (commands.hasCommand(START_SHELL)) {
      return;
    }
    const ready = new PromiseDelegate<void>();
    const onChanged = (): void => {
      if (commands.hasCommand(START_SHELL)) {
        ready.resolve();
      }
    };
    commands.commandChanged.connect(onChanged);
    const timer = setTimeout(() => {
      ready.reject(
        new Error(
          'The JupyterLite terminal is not available. Install jupyterlite-terminal to use Git in the browser.'
        )
      );
    }, TERMINAL_TIMEOUT);
    try {
      await ready.promise;
    } finally {
      clearTimeout(timer);
      commands.commandChanged.disconnect(onChanged);
    }
  }

  private _commands: CommandRegistry;
  private _cwd: string | null = null;
  private _environment: Record<string, string>;
  private _queue: Promise<unknown> = Promise.resolve();
  private _shellName: Promise<string> | null = null;
}
