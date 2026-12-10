import { PathExt, Time } from '@jupyterlab/coreutils';
import { Git, IGitBackend } from '@jupyterlab/git';
import { Contents } from '@jupyterlab/services';
import type { ILiteTerminalAPIClient } from '@jupyterlite/terminal';
import { ReadonlyJSONObject } from '@lumino/coreutils';
import {
  IStatusFile,
  parseConfig,
  parseLog,
  parseNumstat,
  parsePatch,
  parseRemotes,
  parseShowRef,
  parseStashList,
  parseStatus
} from './parsers';
import { IShellResult, TerminalShell, quote, stripAnsi } from './shell';

/**
 * Name of the Git command in the shell.
 */
const GIT = 'git2cpp';

/**
 * Directory of the contents in the shell file system.
 */
const ROOT = '/drive';

/**
 * The commit of the empty tree, to compare a commit without parent.
 */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * Number of context lines that gives a patch with all the lines of the files.
 */
const FULL_CONTEXT = '99999999';

/**
 * Line that separates the outputs of the commands of a batch.
 */
const SEPARATOR = '----jupyterlab-git----';

/**
 * Time to wait for the commands that write or use the network, in
 * milliseconds: a timeout stops a command at any point.
 */
const WRITE_TIMEOUT = 10 * 60 * 1000;

/**
 * Minimum time between two fetches, in milliseconds: the frontend polls the
 * remotes, and the other operations wait for each fetch.
 */
const FETCH_INTERVAL = 60 * 1000;

/**
 * File of the shell file system that keeps a working file during an unstage.
 */
const BACKUP_FILE = '/tmp/jupyterlab-git.backup';

/**
 * Configuration options that the extension can read and write.
 */
const CONFIG_OPTIONS = ['user.name', 'user.email'];

/**
 * Git commands that only read: they can run again in a new shell.
 */
const READ_COMMANDS = [
  'config list',
  'diff',
  'log',
  'remote -v',
  'rev-list',
  'rev-parse',
  'show-ref',
  'stash list',
  'stash show',
  'status'
];

/**
 * Files and directories of the `.git` directory that tell the repository state.
 */
const STATE_FILES: [string, Git.State][] = [
  ['.git/MERGE_HEAD', Git.State.MERGING],
  ['.git/rebase-merge', Git.State.REBASING],
  ['.git/rebase-apply', Git.State.REBASING],
  ['.git/CHERRY_PICK_HEAD', Git.State.CHERRY_PICKING]
];

/**
 * Endpoints that only read the repository with a POST request.
 */
const QUERIES = [
  'branch',
  'changed_files',
  'content',
  'detailed_log',
  'diff',
  'log',
  'show_prefix',
  'show_top_level',
  'status',
  'tags'
];

/**
 * Request received by an endpoint.
 */
interface IRequest {
  /**
   * Path of the request, relative to the root of the contents
   */
  path: string;
  /**
   * Directory of the request in the shell file system
   */
  cwd: string;
  /**
   * HTTP method
   */
  method: string;
  /**
   * Body of the request
   */
  body: any;
  /**
   * Query parameters
   */
  query: URLSearchParams;
}

type Handler = (request: IRequest) => Promise<any>;

/**
 * Git backend that runs git2cpp in a shell of the browser.
 */
export class GitLiteBackend implements IGitBackend {
  /**
   * Create the backend.
   */
  constructor(client: ILiteTerminalAPIClient, contents: Contents.IManager) {
    this._shell = new TerminalShell(client);
    this._contents = contents;

    this._handlers = {
      add: this._add,
      add_all_unstaged: this._addAllUnstaged,
      add_all_untracked: this._addAllUntracked,
      branch: this._branch,
      'branch/delete': this._branchDelete,
      changed_files: this._changedFiles,
      check_notebooks: async () => ({ notebooks_with_outputs: [] }),
      checkout: this._checkout,
      clone: this._clone,
      commit: this._commit,
      config: this._config,
      content: this._content,
      delete_commit: async () => {
        throw unsupported('revert a commit');
      },
      detailed_log: this._detailedLog,
      diff: this._diff,
      ignore: this._ignore,
      init: this._init,
      log: this._log,
      merge: this._merge,
      pull: this._pull,
      push: this._push,
      rebase: this._rebase,
      'remote/add': this._remoteAdd,
      'remote/fetch': this._fetch,
      'remote/show': this._remoteShow,
      reset: this._reset,
      reset_to_commit: this._resetToCommit,
      show_prefix: this._showPrefix,
      show_top_level: this._showTopLevel,
      stash: this._stash,
      stash_apply: this._stashApply,
      stash_pop: this._stashPop,
      status: this._status,
      strip_notebooks: async () => ({ code: 0 }),
      submodules: async () => ({ code: 0, submodules: [] }),
      tag: this._tag,
      tag_checkout: this._tagCheckout,
      tags: this._tags
    };
  }

  /**
   * Call an endpoint of the Git API.
   */
  async request<T>(
    endPoint: string,
    method = 'GET',
    body: Partial<ReadonlyJSONObject> | null = null
  ): Promise<T> {
    const [route, search] = endPoint.split('?');
    const query = new URLSearchParams(search ?? '');
    const parts = route.split('/').filter(part => part.length > 0);

    // The routes are tried in the order of the server extension.
    let name = parts.slice(-2).join('/');
    let handler = parts.length >= 2 ? this._handlers[name] : undefined;
    let pathParts = parts.slice(0, -2);
    if (!handler) {
      name = parts[parts.length - 1] ?? '';
      handler = this._handlers[name];
      pathParts = parts.slice(0, -1);
    }
    if (
      !handler &&
      method === 'DELETE' &&
      parts[parts.length - 2] === 'remote'
    ) {
      const remote = parts[parts.length - 1];
      handler = request => this._remoteRemove(request, remote);
      pathParts = parts.slice(0, -2);
    }
    if (!handler) {
      throw failure(`No Git operation for '${endPoint}'.`, 404);
    }

    const path = pathParts.join('/');
    const request: IRequest = {
      path,
      cwd: this._localPath(path),
      method,
      body: body ?? {},
      query
    };

    // The frontend refreshes on each file change, and a Git command changes
    // many files: a query that waits answers all the identical queries.
    const key =
      method === 'GET' || QUERIES.includes(name)
        ? JSON.stringify([endPoint, method, body])
        : null;
    const pending = key === null ? undefined : this._pending.get(key);
    if (pending) {
      return pending as Promise<T>;
    }
    if (key === null) {
      // A query that comes after a change must see it.
      this._pending.clear();
    }
    // The operations run one at a time: most of them use many commands.
    const result = this._queue.then(async () => {
      if (key !== null && this._pending.get(key) === result) {
        this._pending.delete(key);
      }
      try {
        return await handler!(request);
      } catch (error) {
        throw error instanceof Git.GitResponseError
          ? error
          : failure((error as Error).message ?? String(error));
      }
    });
    this._queue = result.catch(() => undefined);
    if (key !== null) {
      this._pending.set(key, result);
    }
    return result;
  }

  /**
   * Path in the shell file system of a path of the contents.
   */
  private _localPath(path: string): string {
    return path ? `${ROOT}/${path}` : ROOT;
  }

  /**
   * Run a Git command.
   *
   * @returns The result, with the standard output without colors
   */
  private async _git(cwd: string, args: string[]): Promise<IShellResult> {
    const result = await this._shell.run(gitCommand(args), {
      ...gitOptions(args),
      cwd
    });
    return { ...result, stdout: stripAnsi(result.stdout) };
  }

  /**
   * Run a Git command that must succeed.
   *
   * @throws {Git.GitResponseError} If the command fails
   */
  private async _gitOk(cwd: string, args: string[]): Promise<IShellResult> {
    const result = await this._git(cwd, args);
    if (result.exitCode !== 0) {
      throw commandFailure(result, args);
    }
    return result;
  }

  /**
   * Run commands in one call of the shell.
   *
   * @returns The output of each command
   */
  private async _batch(cwd: string, commands: string[]): Promise<string[]> {
    const lines: string[] = [];
    for (const command of commands) {
      if (lines.length) {
        lines.push(`echo ${SEPARATOR}`);
      }
      lines.push(command);
    }
    const result = await this._shell.run(lines, { cwd, retry: true });
    return stripAnsi(result.stdout).split(`${SEPARATOR}\n`);
  }

  /**
   * Whether the repository has a commit.
   */
  private async _hasHead(cwd: string): Promise<boolean> {
    const result = await this._git(cwd, ['rev-parse', 'HEAD']);
    return result.exitCode === 0;
  }

  /**
   * Find the repository that contains a path of the contents.
   *
   * git2cpp does not search the parent directories.
   *
   * @returns The path of the repository, or null
   */
  private async _findRepository(path: string): Promise<string | null> {
    const parts = path.split('/').filter(part => part.length > 0);
    const candidates = new Map<string, string>();
    for (let depth = parts.length; depth >= 0; depth--) {
      const candidate = parts.slice(0, depth).join('/');
      candidates.set(`${this._localPath(candidate)}/.git`, candidate);
    }
    const result = await this._shell.run(
      `ls -d -- ${[...candidates.keys()].map(quote).join(' ')}`,
      { cwd: ROOT, retry: true }
    );
    let found: string | null = null;
    for (const line of result.stdout.split('\n')) {
      const candidate = candidates.get(line.replace(/\/$/, ''));
      if (candidate !== undefined && candidate.length >= (found ?? '').length) {
        found = candidate;
      }
    }
    return found;
  }

  private _showPrefix: Handler = async ({ path }) => {
    const repository = await this._findRepository(path);
    if (repository === null) {
      return { code: 0, path: null };
    }
    const prefix = path.slice(repository.length).replace(/^\//, '');
    return { code: 0, path: prefix ? `${prefix}/` : '' };
  };

  private _showTopLevel: Handler = async ({ path }) => {
    const repository = await this._findRepository(path);
    return {
      code: 0,
      path: repository === null ? null : this._localPath(repository)
    };
  };

  private _init: Handler = async ({ cwd }) => {
    await this._gitOk(cwd, ['init']);
    return { code: 0 };
  };

  private _status: Handler = async ({ cwd }) => {
    const [statusOutput, headOutput, stateOutput] = await this._batch(cwd, [
      gitCommand(['status', '--short', '--branch']),
      'cat .git/HEAD',
      `ls -d ${STATE_FILES.map(([file]) => file).join(' ')}`
    ]);
    const status = parseStatus(statusOutput);
    if (status.branch === null) {
      // The error is in the standard error: run the command alone to get it.
      await this._gitOk(cwd, ['status', '--short', '--branch']);
    }
    // git2cpp prints only the last part of a branch name with a slash.
    status.branch = headBranch(headOutput ?? '') ?? status.branch;

    let state = Git.State.DEFAULT;
    for (const [file, fileState] of STATE_FILES) {
      if (stateOutput?.split('\n').includes(file)) {
        state = fileState;
      }
    }
    if (state === Git.State.DEFAULT && status.branch === '(detached)') {
      state = Git.State.DETACHED;
    }

    const files = await this._expandUntracked(cwd, status.files);
    const binaries = await this._binaryFiles(cwd, files);
    return {
      code: 0,
      branch: status.branch,
      remote: status.remote,
      ahead: status.ahead,
      behind: status.behind,
      state,
      files: files.map(file => ({
        ...file,
        is_binary: binaries.get(file.to) ?? null
      }))
    };
  };

  /**
   * Replace the untracked directories by their files, as `status -u`.
   *
   * A nested repository stays a directory. The files that a `.gitignore`
   * of the untracked directory ignores are listed too.
   */
  private async _expandUntracked(
    cwd: string,
    files: IStatusFile[]
  ): Promise<IStatusFile[]> {
    const directories = files.filter(
      file => file.x === '?' && file.to.endsWith('/')
    );
    if (directories.length === 0) {
      return files;
    }
    const listing = await this._shell.run(
      `ls -RAp1 -- ${directories.map(file => quote(file.to)).join(' ')}`,
      { cwd, retry: true }
    );
    const entries = new Map<string, string[]>();
    let directory = directories[0].to;
    for (const line of listing.stdout.split('\n')) {
      if (line.endsWith(':')) {
        directory = line.slice(0, -1).replace(/\/$/, '') + '/';
      } else if (line) {
        entries.set(directory, [...(entries.get(directory) ?? []), line]);
      }
    }
    const repositories = [...entries]
      .filter(([, names]) => names.includes('.git/') || names.includes('.git'))
      .map(([name]) => name);

    const expanded = files.filter(file => !directories.includes(file));
    const untracked = (to: string): IStatusFile => ({
      x: '?',
      y: '?',
      to,
      from: to
    });
    for (const [name, names] of entries) {
      const repository = repositories.find(path => name.startsWith(path));
      if (repository !== undefined) {
        if (repository === name) {
          expanded.push(untracked(name));
        }
        continue;
      }
      for (const entry of names) {
        if (!entry.endsWith('/')) {
          expanded.push(untracked(name + entry));
        }
      }
    }
    return expanded;
  }

  /**
   * Find which of the changed files are binary.
   */
  private async _binaryFiles(
    cwd: string,
    files: IStatusFile[]
  ): Promise<Map<string, boolean>> {
    const commands: string[] = [];
    if (files.some(file => file.y !== ' ' && file.y !== '?')) {
      commands.push(gitCommand(['diff', '--numstat']));
    }
    if (files.some(file => file.x !== ' ' && file.x !== '?')) {
      commands.push(gitCommand(['diff', '--numstat', '--cached']));
    }
    const binaries = new Map<string, boolean>();
    if (commands.length) {
      const outputs = await this._batch(cwd, commands);
      for (const entry of parseNumstat(outputs.join(''))) {
        binaries.set(entry.filename, entry.isBinary);
      }
    }
    return binaries;
  }

  private _branch: Handler = async ({ cwd }) => {
    const [refsOutput, headOutput, configOutput] = await this._batch(cwd, [
      gitCommand(['show-ref']),
      'cat .git/HEAD',
      gitCommand(['config', 'list'])
    ]);
    const refs = parseShowRef(refsOutput ?? '');
    const config = parseConfig(configOutput ?? '');
    const head = (headOutput ?? '').trim();
    const currentName = headBranch(head);

    const tags = new Map<string, string>();
    const branches: Git.IBranch[] = [];
    for (const [ref, commit] of refs) {
      if (ref.startsWith('refs/tags/')) {
        tags.set(commit, ref.slice('refs/tags/'.length));
      }
    }
    for (const [ref, commit] of refs) {
      const isRemote = ref.startsWith('refs/remotes/');
      if (!isRemote && !ref.startsWith('refs/heads/')) {
        continue;
      }
      const name = ref.slice(
        (isRemote ? 'refs/remotes/' : 'refs/heads/').length
      );
      if (isRemote && name.endsWith('/HEAD')) {
        continue;
      }
      const remote = config[`branch.${name}.remote`];
      const merge = config[`branch.${name}.merge`];
      branches.push({
        is_current_branch: !isRemote && name === currentName,
        is_remote_branch: isRemote,
        name,
        upstream:
          !isRemote && remote && merge
            ? `${remote}/${merge.replace(/^refs\/heads\//, '')}`
            : null,
        top_commit: commit,
        tag: tags.get(commit) ?? null
      });
    }

    let current = branches.find(branch => branch.is_current_branch);
    if (!current) {
      // The HEAD is detached, or on a branch without commit.
      current = {
        is_current_branch: true,
        is_remote_branch: false,
        // A detached HEAD has the commit as name.
        name: currentName ?? head,
        upstream: null,
        top_commit: currentName ? '' : head,
        tag: tags.get(head) ?? null
      };
      branches.push(current);
    }
    return { code: 0, branches, current_branch: current };
  };

  private _branchDelete: Handler = async ({ cwd, body }) => {
    await this._gitOk(cwd, ['branch', '-d', checkArgument(body.branch)]);
    return null;
  };

  private _log: Handler = async ({ cwd, body }) => {
    if (body.follow_path) {
      throw unsupported('show the history of a file');
    }
    const count = String(body.history_count ?? 25);
    const result = await this._gitOk(cwd, ['log', '-n', count]);
    const commits = parseLog(result.stdout);
    const parents = await this._parents(
      cwd,
      commits.map(commit => commit.commit)
    );
    return {
      code: 0,
      commits: commits.map(commit => {
        // The first paragraph is the subject; the body is shown in the details.
        const [subject, ...body] = commit.message.split(/\n\n+/);
        this._bodies.set(commit.commit, body.join('\n\n').trim());
        return {
          commit: commit.commit,
          author: commit.author,
          date: commit.date ? Time.formatHuman(commit.date) : '',
          commit_msg: subject.replace(/\n/g, ' '),
          pre_commits: parents.get(commit.commit) ?? []
        };
      })
    };
  };

  /**
   * Get the parents of commits; the log of git2cpp does not print them.
   */
  private async _parents(
    cwd: string,
    commits: string[]
  ): Promise<Map<string, string[]>> {
    const missing = commits.filter(commit => !this._parentCache.has(commit));
    if (missing.length) {
      // `rev-parse` prints the parents that exist, then fails.
      const outputs = await this._batch(
        cwd,
        missing.map(commit =>
          gitCommand(['rev-parse', `${commit}^1`, `${commit}^2`])
        )
      );
      missing.forEach((commit, index) => {
        this._parentCache.set(
          commit,
          (outputs[index] ?? '').split('\n').filter(line => line.length === 40)
        );
      });
    }
    return new Map(
      commits.map(commit => [commit, this._parentCache.get(commit) ?? []])
    );
  }

  /**
   * Arguments to compare a commit with its first parent.
   */
  private async _commitRange(cwd: string, commit: string): Promise<string[]> {
    const parents = (await this._parents(cwd, [commit])).get(commit) ?? [];
    return [parents[0] ?? EMPTY_TREE, commit];
  }

  private _detailedLog: Handler = async ({ cwd, body }) => {
    const commit = await this._resolve(cwd, checkArgument(body.selected_hash));
    const range = await this._commitRange(cwd, commit);
    const result = await this._gitOk(cwd, ['diff', '--numstat', ...range]);
    const files = parseNumstat(result.stdout);
    const sum = (key: 'insertions' | 'deletions'): number =>
      files.reduce((total, file) => total + (Number(file[key]) || 0), 0);
    const insertions = sum('insertions');
    const deletions = sum('deletions');
    return {
      code: 0,
      commit_body: this._bodies.get(commit) ?? '',
      modified_file_note: `${files.length} files changed, ${insertions} insertions(+), ${deletions} deletions(-)`,
      modified_files_count: String(files.length),
      number_of_insertions: String(insertions),
      number_of_deletions: String(deletions),
      modified_files: files.map(file => ({
        modified_file_path: file.filename,
        modified_file_name: PathExt.basename(file.filename),
        insertion: file.insertions,
        deletion: file.deletions,
        is_binary: file.isBinary
      }))
    };
  };

  private _diff: Handler = async ({ cwd, body }) => {
    const refs = [body.previous, body.current]
      .filter(ref => !!ref)
      .map(ref => checkArgument(ref));
    const result = await this._gitOk(cwd, ['diff', '--numstat', ...refs]);
    return {
      code: 0,
      result: parseNumstat(result.stdout).map(file => ({
        insertions: file.insertions,
        deletions: file.deletions,
        filename: file.filename
      }))
    };
  };

  private _changedFiles: Handler = async ({ cwd, body }) => {
    let args: string[];
    const single: string | undefined = body.single_commit;
    if (single) {
      args = single.endsWith('^!')
        ? await this._commitRange(
            cwd,
            await this._resolve(cwd, checkArgument(single.slice(0, -2)))
          )
        : [checkArgument(single)];
    } else if (body.base === 'WORKING') {
      args = [checkArgument(body.remote)];
    } else if (body.base === 'INDEX') {
      args = ['--cached', checkArgument(body.remote)];
    } else {
      args = [checkArgument(body.base), checkArgument(body.remote)];
    }
    const result = await this._gitOk(cwd, ['diff', '--name-only', ...args]);
    return {
      code: 0,
      files: result.stdout.split('\n').filter(line => line.length > 0)
    };
  };

  /**
   * Resolve a reference to a commit.
   */
  private async _resolve(cwd: string, ref: string): Promise<string> {
    const result = await this._gitOk(cwd, ['rev-parse', ref]);
    return result.stdout.trim();
  }

  private _add: Handler = async ({ cwd, body }) => {
    const files: string[] = Array.isArray(body.filename)
      ? body.filename
      : [body.filename];
    await this._gitOk(
      cwd,
      body.add_all ? ['add', '-A'] : ['add', '--', ...files]
    );
    return { code: 0 };
  };

  private _addAllUnstaged: Handler = async request => {
    return this._addMatching(request, file => file.y !== ' ' && file.y !== '?');
  };

  private _addAllUntracked: Handler = async request => {
    return this._addMatching(request, file => file.x === '?');
  };

  /**
   * Stage the files of the status that match a filter.
   */
  private async _addMatching(
    { cwd }: IRequest,
    filter: (file: IStatusFile) => boolean
  ): Promise<{ code: number }> {
    const result = await this._gitOk(cwd, ['status', '--short']);
    const files = paths(parseStatus(result.stdout).files.filter(filter));
    if (files.length) {
      await this._gitOk(cwd, ['add', '--', ...files]);
    }
    return { code: 0 };
  }

  private _reset: Handler = async ({ cwd, body }) => {
    if (!body.reset_all) {
      const result = await this._gitOk(cwd, ['status', '--short']);
      const file = parseStatus(result.stdout).files.find(
        entry =>
          entry.to === body.filename && entry.x !== ' ' && entry.x !== '?'
      );
      if (file) {
        await this._unstage(cwd, file);
      }
    } else if (await this._hasHead(cwd)) {
      await this._gitOk(cwd, ['reset', '--mixed', 'HEAD']);
    } else {
      // Without commit, an absent index is an empty index.
      await this._shell.run('rm -f .git/index', { cwd });
    }
    return { code: 0 };
  };

  /**
   * Unstage the changes of a file and keep its working file.
   *
   * git2cpp cannot reset one path: `checkout HEAD` resets the index entry of
   * a file of HEAD, and `rm` removes a new file; both change the working file,
   * so a copy of it is restored.
   */
  private async _unstage(cwd: string, file: IStatusFile): Promise<void> {
    const hasHead = await this._hasHead(cwd);
    for (const path of paths([file])) {
      checkPath(path);
      const inHead =
        hasHead &&
        (await this._git(cwd, ['rev-parse', `HEAD:${path}`])).exitCode === 0;
      const backup = await this._shell.run(
        `cp -- ${quote(path)} ${BACKUP_FILE}`,
        { cwd }
      );
      try {
        await this._gitOk(
          cwd,
          inHead ? ['checkout', 'HEAD', path] : ['rm', path]
        );
      } finally {
        await this._shell.run(
          backup.exitCode === 0
            ? `cp -- ${BACKUP_FILE} ${quote(path)}`
            : `rm -f -- ${quote(path)}`,
          { cwd }
        );
      }
    }
  }

  private _resetToCommit: Handler = async ({ cwd, body }) => {
    const commit = body.commit_id ? checkArgument(body.commit_id) : 'HEAD';
    await this._gitOk(cwd, ['reset', '--hard', commit]);
    return { code: 0 };
  };

  private _checkout: Handler = async ({ cwd, body }) => {
    if (body.checkout_branch) {
      return this._checkoutBranch(cwd, body);
    }
    const result = await this._gitOk(cwd, ['status', '--short']);
    const files = parseStatus(result.stdout).files.filter(
      file => body.checkout_all || file.to === body.filename
    );
    await this._discard(cwd, files);
    return { code: 0 };
  };

  /**
   * Discard the unstaged changes of files, as `git checkout -- <files>`.
   *
   * git2cpp restores a file from HEAD only: a file with staged changes gets
   * the content of the index from a patch.
   */
  private async _discard(cwd: string, files: IStatusFile[]): Promise<void> {
    const changed = files.filter(file => file.y === 'M' || file.y === 'D');
    const clean = changed.filter(file => file.x === ' ').map(file => file.to);
    const staged = changed.filter(file => file.x !== ' ');

    const contents = new Map<string, string>();
    if (staged.length) {
      const patch = parsePatch(await this._patch(cwd, []));
      for (const file of staged) {
        const entry = patch.find(item => item.oldPath === file.to);
        if (!entry || entry.isBinary || entry.oldContent === null) {
          throw unsupported(
            'discard the changes of a binary file with staged changes'
          );
        }
        contents.set(file.to, entry.oldContent);
      }
    }
    if (clean.length) {
      // The revision is necessary to restore a deleted file.
      await this._gitOk(cwd, ['checkout', 'HEAD', ...clean.map(checkPath)]);
    }
    for (const [path, content] of contents) {
      await this._write(cwd, path, content);
    }
  }

  /**
   * Write a working file in the shell, which has the same view as Git.
   */
  private async _write(
    cwd: string,
    path: string,
    content: string
  ): Promise<void> {
    let binary = '';
    for (const byte of new TextEncoder().encode(content)) {
      binary += String.fromCharCode(byte);
    }
    const data = btoa(binary);
    const result = await this._shell.run(
      `echo ${data} | base64 -d | tee -- ${quote(path)}`,
      { cwd }
    );
    if (result.exitCode !== 0) {
      throw failure(result.stderr.trim() || `Cannot write '${path}'.`);
    }
  }

  /**
   * Switch to a branch, or create one.
   */
  private async _checkoutBranch(
    cwd: string,
    body: any
  ): Promise<Git.ICheckoutResult> {
    const branch = checkArgument(body.branchname);
    const refs = parseShowRef((await this._gitOk(cwd, ['show-ref'])).stdout);
    const remotes = parseRemotes(
      (await this._gitOk(cwd, ['remote', '-v'])).stdout
    ).map(remote => remote.name);
    const remote =
      refs.has(`refs/remotes/${branch}`) && !refs.has(`refs/heads/${branch}`)
        ? remotes.find(name => branch.startsWith(`${name}/`))
        : undefined;

    let result: IShellResult;
    if (body.new_check) {
      // git2cpp creates a branch at HEAD only.
      const start: string | undefined = body.startpoint;
      if (start) {
        await this._gitOk(cwd, ['checkout', checkArgument(start)]);
      }
      result = await this._gitOk(cwd, ['checkout', '-b', branch]);
    } else if (remote) {
      // A remote branch gets a local branch that tracks it.
      const local = branch.slice(remote.length + 1);
      await this._gitOk(cwd, ['checkout', branch]);
      result = await this._gitOk(cwd, ['checkout', '-B', local]);
      await this._setUpstream(cwd, local, remote);
    } else {
      result = await this._gitOk(cwd, ['checkout', branch]);
    }
    return { code: 0, message: result.stdout };
  }

  /**
   * Make a local branch track the branch of a remote with the same name.
   */
  private async _setUpstream(
    cwd: string,
    branch: string,
    remote: string
  ): Promise<void> {
    await this._gitOk(cwd, [
      'config',
      'set',
      `branch.${branch}.remote`,
      remote
    ]);
    await this._gitOk(cwd, [
      'config',
      'set',
      `branch.${branch}.merge`,
      `refs/heads/${branch}`
    ]);
  }

  private _commit: Handler = async ({ cwd, body }) => {
    if (body.amend) {
      throw unsupported('amend a commit');
    }
    if (body.author) {
      throw unsupported('commit as another author');
    }
    await this._gitOk(cwd, ['commit', '-m', body.commit_msg]);
    return { code: 0 };
  };

  private _config: Handler = async ({ cwd, body }) => {
    const options: Record<string, string> = body.options ?? {};
    const names = Object.keys(options).filter(name =>
      CONFIG_OPTIONS.includes(name)
    );
    for (const name of names) {
      await this._gitOk(cwd, ['config', 'set', name, options[name]]);
    }
    if (names.length) {
      return { code: 0, message: '' };
    }
    const result = await this._gitOk(cwd, ['config', 'list']);
    const config = parseConfig(result.stdout);
    const values: Record<string, string> = {};
    for (const name of CONFIG_OPTIONS) {
      if (name in config) {
        values[name] = config[name];
      }
    }
    return { code: 0, options: values };
  };

  private _content: Handler = async ({ cwd, body }) => {
    const filename: string = body.filename;
    const reference = body.reference ?? {};
    let content: string;
    if (reference.special === 'WORKING') {
      content = (await this._workingContent(cwd, filename)) ?? '';
    } else if (reference.special === 'INDEX') {
      content = await this._contentAt(cwd, filename, null);
    } else if (reference.git) {
      content = await this._contentAt(
        cwd,
        filename,
        checkArgument(reference.git)
      );
    } else if (reference.special) {
      throw unsupported('resolve merge conflicts');
    } else {
      content = '';
    }
    return { code: 0, content };
  };

  /**
   * Read a file of the working directory as Git sees it.
   *
   * @returns The content, or null if there is no such file
   */
  private async _workingContent(
    cwd: string,
    filename: string
  ): Promise<string | null> {
    const result = await this._shell.run(`cat -- ${quote(filename)}`, {
      cwd,
      retry: true
    });
    return result.exitCode === 0 ? result.stdout : null;
  }

  /**
   * Get a patch with all the lines of the files as context.
   */
  private async _patch(cwd: string, refs: string[]): Promise<string> {
    const args = ['diff', '-U', FULL_CONTEXT, ...refs];
    // The patch has the content of the files: it keeps its colors.
    const result = await this._shell.run(gitCommand(args), {
      cwd,
      retry: true
    });
    if (result.exitCode !== 0) {
      throw commandFailure(result, args);
    }
    return result.stdout;
  }

  /**
   * Get the content of a file at a revision, or in the index if `ref` is null.
   *
   * git2cpp cannot print a blob: the content comes from a patch with all the
   * lines of the files as context.
   */
  private async _contentAt(
    cwd: string,
    filename: string,
    ref: string | null
  ): Promise<string> {
    if (ref === null) {
      const status = await this._gitOk(cwd, ['status', '--short']);
      const untracked = parseStatus(status.stdout).files.some(
        file =>
          file.x === '?' &&
          (file.to === filename ||
            (file.to.endsWith('/') && filename.startsWith(file.to)))
      );
      if (untracked) {
        return '';
      }
    } else {
      const exists = await this._git(cwd, ['rev-parse', `${ref}:${filename}`]);
      if (exists.exitCode !== 0) {
        return '';
      }
    }
    const patch = await this._patch(cwd, ref === null ? [] : [ref]);
    const file = parsePatch(patch).find(entry => entry.oldPath === filename);
    if (!file) {
      // The file has no change since that revision.
      return (await this._workingContent(cwd, filename)) ?? '';
    }
    if (file.isBinary) {
      throw unsupported('show the diff of a binary file');
    }
    return file.oldContent ?? '';
  }

  private _ignore: Handler = async ({ path, method, body }) => {
    const file = PathExt.join(path, '.gitignore');
    let content = '';
    try {
      const model = await this._contents.get(file, { content: true });
      content = String(model.content ?? '');
    } catch {
      // There is no file yet.
    }
    if (method === 'GET') {
      return { code: 0, content };
    }

    let next = content;
    if (typeof body.content === 'string') {
      next = body.content;
    } else if (body.file_path) {
      const entry = body.use_extension
        ? `**/*${PathExt.extname(body.file_path)}`
        : body.file_path;
      next = content && !content.endsWith('\n') ? `${content}\n` : content;
      next += `${entry}\n`;
    }
    if (next !== content || !content) {
      await this._contents.save(file, {
        type: 'file',
        format: 'text',
        content: next
      });
    }
    return { code: 0 };
  };

  private _tags: Handler = async ({ cwd }) => {
    const result = await this._gitOk(cwd, ['show-ref']);
    const tags: Git.ITag[] = [];
    for (const [ref, commit] of parseShowRef(result.stdout)) {
      if (ref.startsWith('refs/tags/')) {
        tags.push({
          name: ref.slice('refs/tags/'.length),
          baseCommitId: commit
        });
      }
    }
    return { code: 0, tags };
  };

  private _tag: Handler = async ({ cwd, body }) => {
    const tag = checkArgument(body.tag_id);
    await this._gitOk(cwd, ['tag', tag, checkArgument(body.commit_id)]);
    return { code: 0, message: `Tag ${tag} created` };
  };

  private _tagCheckout: Handler = async ({ cwd, body }) => {
    const tag = checkArgument(body.tag_id);
    await this._gitOk(cwd, ['checkout', tag]);
    return { code: 0, message: `Tag ${tag} checked out` };
  };

  private _stash: Handler = async ({ cwd, method, body, query }) => {
    if (method === 'POST') {
      const message: string = body.stashMsg ?? '';
      await this._gitOk(cwd, [
        'stash',
        'push',
        ...(message ? ['-m', message] : [])
      ]);
      return null;
    }
    if (method === 'DELETE') {
      throw unsupported('drop a stash');
    }
    const index = query.get('index');
    if (index === null) {
      const result = await this._gitOk(cwd, ['stash', 'list']);
      return { code: 0, stashes: parseStashList(result.stdout) };
    }
    // git2cpp shows the latest stash only.
    const result =
      index === '0'
        ? await this._gitOk(cwd, ['stash', 'show', '--numstat'])
        : null;
    return {
      code: 0,
      files: result
        ? parseNumstat(result.stdout).map(file => file.filename)
        : []
    };
  };

  private _stashApply: Handler = async ({ cwd, body }) => {
    await this._gitOk(cwd, ['stash', 'apply', ...stashIndex(body.index)]);
    return null;
  };

  private _stashPop: Handler = async ({ cwd, body }) => {
    await this._gitOk(cwd, ['stash', 'pop', ...stashIndex(body.index)]);
    return null;
  };

  private _remoteAdd: Handler = async ({ cwd, body }) => {
    const name = checkArgument(body.name ?? 'origin');
    const args = ['remote', 'add', name, checkArgument(body.url)];
    await this._gitOk(cwd, args);
    return { code: 0, command: gitCommand(args) };
  };

  private _remoteShow: Handler = async ({ cwd }) => {
    const args = ['remote', '-v'];
    const result = await this._gitOk(cwd, args);
    return {
      code: 0,
      command: gitCommand(args),
      remotes: parseRemotes(result.stdout)
    };
  };

  private async _remoteRemove({ cwd }: IRequest, name: string): Promise<null> {
    await this._gitOk(cwd, ['remote', 'remove', checkArgument(name)]);
    return null;
  }

  private _clone: Handler = async ({ cwd, body }) => {
    if (body.auth) {
      throw unsupported('use credentials');
    }
    // The clone dialog encodes the URL, and the server decodes it.
    const url = checkArgument(decodeURIComponent(body.clone_url ?? ''));
    // The directory is explicit: git2cpp does not ignore a trailing slash.
    const directory = checkArgument(
      url
        .replace(/[/\\]+$/, '')
        .split(/[/\\:]/)
        .pop()
        ?.replace(/\.git$/, '') ?? ''
    );
    const result = await this._gitOk(cwd, ['clone', url, directory]);
    if (body.versioning === false) {
      await this._shell.run(`rm -rf -- ${quote(`${directory}/.git`)}`, {
        cwd
      });
    }
    return { code: 0, message: progress(result.stdout) };
  };

  private _fetch: Handler = async ({ cwd, body }) => {
    if (body.auth) {
      throw unsupported('use credentials');
    }
    const last = this._fetches.get(cwd);
    if (last !== undefined && Date.now() - last < FETCH_INTERVAL) {
      return { code: 0 };
    }
    const remotes = parseRemotes(
      (await this._gitOk(cwd, ['remote', '-v'])).stdout
    );
    try {
      for (const remote of remotes) {
        await this._gitOk(cwd, ['fetch', remote.name]);
      }
    } finally {
      this._fetches.set(cwd, Date.now());
    }
    return { code: 0 };
  };

  /**
   * Get the current branch, and the remote and the branch that it tracks.
   */
  private async _tracking(
    cwd: string
  ): Promise<{ branch: string; remote?: string; upstream?: string }> {
    const [headOutput, configOutput] = await this._batch(cwd, [
      'cat .git/HEAD',
      gitCommand(['config', 'list'])
    ]);
    const branch = headBranch(headOutput ?? '');
    if (branch === null) {
      throw failure('The HEAD is not on a branch.');
    }
    const config = parseConfig(configOutput ?? '');
    const remote = config[`branch.${branch}.remote`];
    const merge = config[`branch.${branch}.merge`];
    return {
      branch,
      remote,
      upstream:
        remote && merge
          ? `${remote}/${merge.replace(/^refs\/heads\//, '')}`
          : undefined
    };
  }

  private _pull: Handler = async ({ cwd, body }) => {
    if (body.auth) {
      throw unsupported('use credentials');
    }
    // git2cpp has no `pull`: fetch, then merge the upstream branch.
    const { remote, upstream } = await this._tracking(cwd);
    if (!remote || !upstream) {
      throw failure('There is no tracking information for the current branch.');
    }
    await this._gitOk(cwd, ['fetch', remote]);
    return this._mergeRef(cwd, upstream);
  };

  private _push: Handler = async ({ cwd, body }) => {
    if (body.auth) {
      throw unsupported('use credentials');
    }
    if (body.force) {
      throw unsupported('force a push');
    }
    const tracking = await this._tracking(cwd);
    let remote: string | undefined = body.remote ?? tracking.remote;
    if (!remote) {
      const remotes = parseRemotes(
        (await this._gitOk(cwd, ['remote', '-v'])).stdout
      );
      remote = remotes.length === 1 ? remotes[0].name : undefined;
    }
    if (!remote) {
      throw failure('There is no remote to push to.');
    }
    // The frontend can give the remote as `<remote>/<branch>`.
    const [name, ...rest] = checkArgument(remote).split('/');
    const upstream = tracking.upstream?.startsWith(`${name}/`)
      ? tracking.upstream.slice(name.length + 1)
      : undefined;
    const target = rest.join('/') || upstream || tracking.branch;
    const result = await this._gitOk(cwd, [
      'push',
      name,
      target === tracking.branch
        ? tracking.branch
        : `refs/heads/${tracking.branch}:refs/heads/${target}`
    ]);
    if (!tracking.upstream) {
      await this._setUpstream(cwd, tracking.branch, name);
    }
    return { code: 0, message: progress(result.stdout) };
  };

  private _merge: Handler = async ({ cwd, body }) => {
    return this._mergeRef(cwd, checkArgument(body.branch));
  };

  /**
   * Merge a reference in the current branch.
   */
  private async _mergeRef(
    cwd: string,
    ref: string
  ): Promise<Git.IResultWithMessage> {
    // git2cpp adds a merge commit to a fast-forward, unless `--no-commit`.
    const [head, target] = (
      await this._gitOk(cwd, ['rev-parse', 'HEAD', ref])
    ).stdout.split('\n');
    const ancestors = await this._gitOk(cwd, ['rev-list', target]);
    const fastForward = ancestors.stdout.split('\n').includes(head);
    const result = await this._gitOk(cwd, [
      'merge',
      ...(fastForward ? ['--no-commit'] : []),
      ref
    ]);
    // git2cpp reports the conflicts and the refusals with a success code.
    if (/^conflict:/m.test(result.stdout)) {
      await this._gitOk(cwd, ['reset', '--hard', 'HEAD']);
      throw failure(
        `The merge has conflicts. Git in the browser cannot resolve conflicts: the merge is aborted.\n${result.stdout}`,
        500,
        { code: 1 }
      );
    }
    if (/^(error|fatal):/m.test(result.stdout)) {
      throw failure(result.stdout, 500, { code: 1 });
    }
    return { code: 0, message: result.stdout };
  }

  private _rebase: Handler = async ({ cwd, body }) => {
    const action: string | undefined = body.action;
    if (action && !['continue', 'skip', 'abort'].includes(action)) {
      throw failure(`Unknown rebase action '${action}'.`);
    }
    const args = action ? [`--${action}`] : [checkArgument(body.branch)];
    const result = await this._gitOk(cwd, ['rebase', ...args]);
    if (result.stdout.includes('Conflicts detected')) {
      await this._gitOk(cwd, ['rebase', '--abort']);
      throw failure(
        'The rebase has conflicts. Git in the browser cannot resolve conflicts: the rebase is aborted.',
        500,
        { code: 1 }
      );
    }
    return { code: 0, message: result.stdout };
  };

  private _bodies = new Map<string, string>();
  private _contents: Contents.IManager;
  private _fetches = new Map<string, number>();
  private _handlers: Record<string, Handler>;
  private _parentCache = new Map<string, string[]>();
  private _pending = new Map<string, Promise<unknown>>();
  private _queue: Promise<unknown> = Promise.resolve();
  private _shell: TerminalShell;
}

/**
 * Build the command line of a Git command.
 */
function gitCommand(args: string[]): string {
  return [GIT, ...args.map(quote)].join(' ');
}

/**
 * Options to run a Git command: a command that writes must not run twice,
 * and a timeout stops it at any point.
 */
function gitOptions(args: string[]): TerminalShell.IRunOptions {
  const readOnly =
    READ_COMMANDS.includes(args[0]) ||
    READ_COMMANDS.includes(`${args[0]} ${args[1]}`);
  return readOnly ? { retry: true } : { timeout: WRITE_TIMEOUT };
}

/**
 * Get the paths to stage for files of the status; a rename has two paths.
 */
function paths(files: IStatusFile[]): string[] {
  const result: string[] = [];
  for (const file of files) {
    if (file.from !== file.to) {
      result.push(file.from);
    }
    result.push(file.to);
  }
  return result;
}

/**
 * Keep the last state of the progress lines of an output.
 */
function progress(output: string): string {
  return output.replace(/^.*\r(?!$)/gm, '');
}

/**
 * Get the branch name of the content of the `HEAD` file.
 *
 * @returns The name, or null if the HEAD is detached
 */
function headBranch(head: string): string | null {
  const prefix = 'ref: refs/heads/';
  const text = head.trim();
  return text.startsWith(prefix) ? text.slice(prefix.length) : null;
}

/**
 * Check that an argument cannot be read as an option.
 *
 * @throws {Git.GitResponseError} If the argument starts with a hyphen
 */
function checkArgument(arg: unknown): string {
  if (typeof arg !== 'string' || arg.length === 0 || arg.startsWith('-')) {
    throw failure(`Invalid argument '${arg}'.`, 400);
  }
  return arg;
}

/**
 * Check that a path can be given to the git2cpp commands that do not accept
 * `--` before the paths.
 *
 * @throws {Git.GitResponseError} If the path starts with a hyphen
 */
function checkPath(path: string): string {
  if (path.startsWith('-')) {
    throw failure(
      `Git in the browser cannot change the file '${path}': its name starts with '-'.`,
      400
    );
  }
  return path;
}

/**
 * Arguments to select a stash.
 */
function stashIndex(index: unknown): string[] {
  return index === undefined || index === null
    ? []
    : ['--index', String(Number(index))];
}

/**
 * Create the error of a failed operation, as the server extension reports it.
 */
function failure(
  message: string,
  status = 500,
  json: ReadonlyJSONObject = {}
): Git.GitResponseError {
  const response = new Response(JSON.stringify({ message, ...json }), {
    status
  });
  return new Git.GitResponseError(response, message, '', json);
}

/**
 * Create the error of a failed Git command.
 */
function commandFailure(
  result: IShellResult,
  args: string[]
): Git.GitResponseError {
  const message = (result.stderr || result.stdout).trim();
  return failure(message || `git ${args[0]} failed.`, 500, {
    code: result.exitCode,
    command: ['git', ...args].join(' ')
  });
}

/**
 * Create the error of an operation that git2cpp cannot do.
 */
function unsupported(operation: string): Git.GitResponseError {
  return failure(`Git in the browser cannot ${operation}.`);
}
