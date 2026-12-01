import { CommandRegistry } from '@lumino/commands';
import { quote, stripAnsi, TerminalShell } from '../shell';

const START_SHELL = '@jupyterlite/terminal:start-shell';

/**
 * Register fake terminal commands.
 *
 * @param reply Output and exit code of a command line, without the marker
 * @returns The command registry and the executed command lines
 */
function fakeTerminal(
  reply: (code: string, shellName: string) => [string, number]
): { commands: CommandRegistry; lines: string[]; shells: string[] } {
  const commands = new CommandRegistry();
  const lines: string[] = [];
  const shells: string[] = [];
  commands.addCommand(START_SHELL, {
    execute: () => {
      shells.push(`headless-${shells.length + 1}`);
      return { shellName: shells[shells.length - 1] };
    }
  });
  commands.addCommand('@jupyterlite/terminal:shutdown-shell', {
    execute: () => ({ success: true })
  });
  commands.addCommand('@jupyterlite/terminal:execute-shell', {
    execute: args => {
      const code = args['code'] as string;
      const [, marker, line] = /^echo (\S+); ([^]*)$/.exec(code) ?? [];
      if (!marker) {
        return { status: 'ok', exitCode: 0, output: '' };
      }
      lines.push(line);
      const [output, exitCode] = reply(line, args['shellName'] as string);
      // The terminal echoes the command line before the output.
      return {
        status: 'ok',
        exitCode,
        output: `${code}\n${marker}\n${output}`
      };
    }
  });
  return { commands, lines, shells };
}

describe('shell', () => {
  it('should quote the arguments without escape character', () => {
    expect(quote('plain')).toBe("'plain'");
    expect(quote("it's $HOME")).toBe("'it'\"'\"'s $HOME'");
  });

  it('should remove the terminal colors', () => {
    expect(stripAnsi('\u001b[0;31merror: no\u001b[1;0m\u001b[?25h')).toBe(
      'error: no'
    );
  });

  it('should return the outputs and the exit code of a command', async () => {
    const { commands, lines } = fakeTerminal(line => {
      if (line.startsWith('cat ')) {
        return ['the output\n', 0];
      }
      return line.startsWith('cd ')
        ? ['', 0]
        : ['\u001b[31mwarning\u001b[0m\n', 3];
    });
    const shell = new TerminalShell(commands);

    const result = await shell.run("git2cpp 'status'", { cwd: '/drive/repo' });

    expect(result).toEqual({
      exitCode: 3,
      stdout: 'the output\n',
      stderr: 'warning\n'
    });
    expect(lines).toEqual([
      "cd '/drive/repo'",
      "git2cpp 'status' > /tmp/jupyterlab-git.out",
      'cat /tmp/jupyterlab-git.out'
    ]);
  });

  it('should change the directory only when it is different', async () => {
    const { commands, lines } = fakeTerminal(() => ['', 0]);
    const shell = new TerminalShell(commands);

    await shell.run('a', { cwd: '/drive/one' });
    await shell.run('b', { cwd: '/drive/one' });
    await shell.run('c', { cwd: '/drive/two' });

    expect(lines.filter(line => line.startsWith('cd '))).toEqual([
      "cd '/drive/one'",
      "cd '/drive/two'"
    ]);
  });

  it('should not run a command if the directory does not exist', async () => {
    const { commands, lines } = fakeTerminal(line =>
      line.startsWith('cd ') ? ['cd: no such directory\n', 1] : ['', 0]
    );
    const shell = new TerminalShell(commands);

    const result = await shell.run('git2cpp reset', { cwd: '/drive/none' });

    expect(result.exitCode).toBe(1);
    expect(lines).toEqual(["cd '/drive/none'"]);
  });

  it('should concatenate the outputs of many command lines', async () => {
    const { commands, lines } = fakeTerminal(() => ['', 0]);
    const shell = new TerminalShell(commands);

    await shell.run(['one', 'two', 'three']);

    expect(lines[0]).toBe(
      'one > /tmp/jupyterlab-git.out; two >> /tmp/jupyterlab-git.out; three >> /tmp/jupyterlab-git.out'
    );
  });

  it('should use a new shell when a file is deleted by another writer', async () => {
    const { commands, shells } = fakeTerminal((line, shellName) => {
      if (line.startsWith('cat ')) {
        return ['done\n', 0];
      }
      return shellName === 'headless-1'
        ? ['Error: Path repo/a.txt does not exist.\n', 0]
        : ['', 0];
    });
    const shell = new TerminalShell(commands);

    const result = await shell.run("git2cpp 'add' 'a.txt'");

    expect(shells).toEqual(['headless-1', 'headless-2']);
    expect(result).toEqual({ exitCode: 0, stdout: 'done\n', stderr: '' });
  });

  it('should report a failure when a command stops on an exception', async () => {
    const { commands } = fakeTerminal(line =>
      line.startsWith('cat ') ? ['', 0] : ['Error: something broke\n', 0]
    );
    const shell = new TerminalShell(commands);

    const result = await shell.run('git2cpp status');

    expect(result.exitCode).toBe(1);
  });

  it('should set the environment variables of the shell', async () => {
    const commands = new CommandRegistry();
    const exported: string[] = [];
    commands.addCommand(START_SHELL, {
      execute: () => ({ shellName: 'headless-1' })
    });
    commands.addCommand('@jupyterlite/terminal:execute-shell', {
      execute: args => {
        const code = args['code'] as string;
        if (code.startsWith('export ')) {
          exported.push(code);
        }
        return { status: 'ok', exitCode: 0, output: '' };
      }
    });
    const shell = new TerminalShell(commands, { NAME: 'a value' });

    await shell.run('true');

    expect(exported).toEqual(["export NAME='a value'"]);
  });
});
