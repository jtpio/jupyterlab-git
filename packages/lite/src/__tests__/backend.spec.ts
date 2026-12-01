import { Git } from '@jupyterlab/git';
import { GitLiteBackend } from '../backend';
import { IShell, IShellResult } from '../shell';

const SEPARATOR = '----jupyterlab-git----\n';

/**
 * Create a shell that answers with the first reply whose key is in the command.
 */
function fakeShell(replies: [string, Partial<IShellResult>][]): {
  shell: IShell;
  calls: { command: string; cwd?: string }[];
} {
  const calls: { command: string; cwd?: string }[] = [];
  const shell: IShell = {
    run: async (command, options) => {
      const line = Array.isArray(command) ? command.join('; ') : command;
      calls.push({ command: line, cwd: options?.cwd });
      const reply = replies.find(([key]) => line.includes(key))?.[1] ?? {};
      return { exitCode: 0, stdout: '', stderr: '', ...reply };
    }
  };
  return { shell, calls };
}

function createBackend(shell: IShell): GitLiteBackend {
  return new GitLiteBackend({ shell, contents: {} as any });
}

describe('GitLiteBackend', () => {
  it('should reject an unknown endpoint', async () => {
    const backend = createBackend(fakeShell([]).shell);

    const request = backend.request('repo/unknown', 'POST');

    await expect(request).rejects.toBeInstanceOf(Git.GitResponseError);
    await expect(request).rejects.toMatchObject({ response: { status: 404 } });
  });

  it('should find the repository in the parent directories', async () => {
    const { shell, calls } = fakeShell([
      ['ls -d', { exitCode: 2, stdout: '/drive/work/repo/.git\n' }]
    ]);
    const backend = createBackend(shell);

    const prefix = await backend.request(
      'work/repo/src/lib/show_prefix',
      'POST'
    );
    const outside = await backend.request('other/show_prefix', 'POST');

    expect(prefix).toEqual({ code: 0, path: 'src/lib/' });
    expect(outside).toEqual({ code: 0, path: null });
    expect(calls[0].command).toBe(
      "ls -d '/drive/work/repo/src/lib/.git' '/drive/work/repo/src/.git' '/drive/work/repo/.git' '/drive/work/.git' '/drive/.git'"
    );
  });

  it('should return the status of the repository', async () => {
    const { shell, calls } = fakeShell([
      [
        "'status' '--short' '--branch'",
        {
          stdout: [
            '## x...origin/feature/x [ahead 2]\n M a.txt\nA  b.png\n?? new/\n',
            'ref: refs/heads/feature/x\n',
            '.git/MERGE_HEAD\n'
          ].join(SEPARATOR)
        }
      ],
      ['ls -RAp1', { stdout: 'new/:\nc.txt\nsub/\n\nnew/sub:\nd e.txt\n' }],
      [
        "'diff' '--numstat'",
        {
          stdout: ['1       0       a.txt\n', '-       -       b.png\n'].join(
            SEPARATOR
          )
        }
      ]
    ]);
    const backend = createBackend(shell);

    const status = await backend.request<Git.IStatusResult>(
      'repo/status',
      'POST'
    );

    expect(status).toEqual({
      code: 0,
      branch: 'feature/x',
      remote: 'origin/feature/x',
      ahead: 2,
      behind: 0,
      state: Git.State.MERGING,
      files: [
        { x: ' ', y: 'M', to: 'a.txt', from: 'a.txt', is_binary: false },
        { x: 'A', y: ' ', to: 'b.png', from: 'b.png', is_binary: true },
        { x: '?', y: '?', to: 'new/c.txt', from: 'new/c.txt', is_binary: null },
        {
          x: '?',
          y: '?',
          to: 'new/sub/d e.txt',
          from: 'new/sub/d e.txt',
          is_binary: null
        }
      ]
    });
    expect(calls.every(call => call.cwd === '/drive/repo')).toBe(true);
  });

  it('should answer the identical queries that wait with one command', async () => {
    const { shell, calls } = fakeShell([["'status'", { stdout: '## main\n' }]]);
    const backend = createBackend(shell);
    const statusCalls = (): number =>
      calls.filter(call => call.command.includes("'status'")).length;

    await Promise.all(
      [1, 2, 3, 4, 5].map(() => backend.request('repo/status', 'POST'))
    );
    expect(statusCalls()).toBe(1);

    // A query that comes after the answer runs again.
    await backend.request('repo/status', 'POST');
    expect(statusCalls()).toBe(2);
  });

  it('should report a failed command as the server does', async () => {
    const { shell } = fakeShell([
      ["'commit'", { exitCode: 1, stderr: 'nothing to commit\n' }]
    ]);
    const backend = createBackend(shell);

    const request = backend.request('repo/commit', 'POST', {
      commit_msg: 'message'
    });

    await expect(request).rejects.toMatchObject({
      message: 'nothing to commit',
      response: { status: 500 },
      json: { code: 1, command: 'git commit -m message' }
    });
  });

  it('should quote the arguments of the commands', async () => {
    const { shell, calls } = fakeShell([]);
    const backend = createBackend(shell);

    await backend.request('repo/commit', 'POST', {
      commit_msg: "it's a message\nwith $two lines"
    });

    expect(calls[0].command).toBe(
      "git2cpp 'commit' '-m' 'it'\"'\"'s a message\nwith $two lines'"
    );
  });

  it('should refuse the operations that git2cpp cannot do', async () => {
    const { shell, calls } = fakeShell([]);
    const backend = createBackend(shell);

    await expect(
      backend.request('repo/commit', 'POST', { commit_msg: 'm', amend: true })
    ).rejects.toThrow('not available');
    await expect(
      backend.request('repo/stash?stash_index=0', 'DELETE')
    ).rejects.toThrow('not available');
    await expect(
      backend.request('repo/branch/delete', 'POST', { branch: '--force' })
    ).rejects.toMatchObject({ response: { status: 400 } });
    expect(calls).toHaveLength(0);
  });

  it('should unstage a file by staging the other files again', async () => {
    const { shell, calls } = fakeShell([
      ["'status' '--short'", { stdout: 'A  a.txt\nM  b.txt\n M c.txt\n' }]
    ]);
    const backend = createBackend(shell);

    await backend.request('repo/reset', 'POST', {
      reset_all: false,
      filename: 'a.txt'
    });

    expect(calls.map(call => call.command).slice(-2)).toEqual([
      "git2cpp 'reset' '--mixed' 'HEAD'",
      "git2cpp 'add' 'b.txt'"
    ]);
  });

  it('should get the content of a file from a patch', async () => {
    const { shell } = fakeShell([
      [
        "'diff' '-U'",
        {
          stdout:
            'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n'
        }
      ],
      ['cat', { stdout: 'working content\n' }]
    ]);
    const backend = createBackend(shell);
    const content = (filename: string): Promise<Git.IDiffContent> =>
      backend.request('repo/content', 'POST', {
        filename,
        reference: { git: 'HEAD' }
      });

    expect((await content('a.txt')).content).toBe('one\ntwo\n');
    // A file without change is the same in the working directory.
    expect((await content('same.txt')).content).toBe('working content\n');
  });

  it('should abort a merge that has conflicts', async () => {
    const head = 'a'.repeat(40);
    const target = 'b'.repeat(40);
    const { shell, calls } = fakeShell([
      ["'rev-parse'", { stdout: `${head}\n${target}\n` }],
      ["'rev-list'", { stdout: `${target}\n` }],
      ["'merge'", { stdout: 'conflict: a.txt a.txt a.txt\n' }]
    ]);
    const backend = createBackend(shell);

    await expect(
      backend.request('repo/merge', 'POST', { branch: 'feature' })
    ).rejects.toThrow('the merge is aborted');

    expect(calls.map(call => call.command).slice(-2)).toEqual([
      "git2cpp 'merge' 'feature'",
      "git2cpp 'reset' '--hard' 'HEAD'"
    ]);
  });
});
