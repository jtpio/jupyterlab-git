import { PathExt } from '@jupyterlab/coreutils';
import { Git, IGitBackend } from '@jupyterlab/git';
import { Contents } from '@jupyterlab/services';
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
  parseStatus,
  relativeDate
} from './parsers';
import { IShell, IShellResult, quote } from './shell';

/**
 * Name of the Git command in the shell.
 */
const GIT = 'git2cpp';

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
 * Time to wait for the commands that use the network, in milliseconds.
 */
const NETWORK_TIMEOUT = 10 * 60 * 1000;

/**
 * Configuration options that the extension can read and write.
 */
const CONFIG_OPTIONS = ['user.name', 'user.email'];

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
 * Endpoints that only read the repository.
 */
const QUERIES = [
  'branch',
  'changed_files',
  'check_notebooks',
  'content',
  'detailed_log',
  'diff',
  'log',
  'remote/show',
  'show_prefix',
  'show_top_level',
  'status',
  'submodules',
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
  constructor(options: GitLiteBackend.IOptions) {
    this._shell = options.shell;
    this._contents = options.contents;
    this._root = options.root ?? '/drive';
    this._version = options.version ?? '';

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
        throw unsupported('To revert a commit');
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

    if (parts.length === 1) {
      switch (parts[0]) {
        case 'settings':
          return (await this._settings()) as T;
        case 'known_hosts':
          // There is no SSH in the browser.
          return true as T;
        case 'diffnotebook':
          throw unsupported('The notebook diff');
      }
    }

    let name = parts.slice(-2).join('/');
    let handler = parts.length >= 2 ? this._handlers[name] : undefined;
    let pathParts = parts.slice(0, -2);
    if (
      !handler &&
      method === 'DELETE' &&
      parts[parts.length - 2] === 'remote'
    ) {
      const remote = parts[parts.length - 1];
      handler = request => this._remoteRemove(request, remote);
    }
    if (!handler) {
      name = parts[parts.length - 1] ?? '';
      handler = this._handlers[name];
      pathParts = parts.slice(0, -1);
    }
    if (!handler) {
      throw failure(`No Git operation for '${endPoint}'.`, 404);
    }

    const path = pathParts.map(part => decodeURIComponent(part)).join('/');
    const request: IRequest = {
      path,
      cwd: this._localPath(path),
      method,
      body: body ?? {},
      query
    };

    // The frontend refreshes on each file change, and a Git command changes
    // many files: a query that waits answers all the identical queries.
    const key = isQuery(name, request)
      ? JSON.stringify([endPoint, method, body])
      : null;
    const pending = key === null ? undefined : this._pending.get(key);
    if (pending) {
      return pending as Promise<T>;
    }
    // The operations run one at a time: most of them use many commands.
    const result = this._queue.then(() => {
      if (key !== null) {
        this._pending.delete(key);
      }
      return handler!(request);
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
    return path ? `${this._root}/${path}` : this._root;
  }

  /**
   * Run a Git command.
   */
  private _git(
    cwd: string,
    args: string[],
    options: IShell.IRunOptions = {}
  ): Promise<IShellResult> {
    return this._shell.run(gitCommand(args), { ...options, cwd });
  }

  /**
   * Run a Git command that must succeed.
   *
   * @throws {Git.GitResponseError} If the command fails
   */
  private async _gitOk(
    cwd: string,
    args: string[],
    options: IShell.IRunOptions = {}
  ): Promise<IShellResult> {
    const result = await this._git(cwd, args, options);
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
    const result = await this._shell.run(lines, { cwd });
    return result.stdout.split(`${SEPARATOR}\n`);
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
      `ls -d ${[...candidates.keys()].map(quote).join(' ')}`,
      { cwd: this._root }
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

  private _settings = async (): Promise<Git.IServerSettings> => {
    const result = await this._shell.run(`${GIT} -v`, { cwd: this._root });
    const gitVersion = /version (\S+)/.exec(result.stdout)?.[1];
    return {
      gitVersion,
      frontendVersion: this._version,
      serverVersion: this._version
    };
  };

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
   * Replace the untracked directories by their files.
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
      `ls -RAp1 ${directories.map(file => quote(file.to)).join(' ')}`,
      { cwd }
    );
    const expanded = files.filter(file => !directories.includes(file));
    let directory = directories[0].to;
    for (const line of listing.stdout.split('\n')) {
      if (line.endsWith(':')) {
        directory = line.slice(0, -1).replace(/\/$/, '') + '/';
      } else if (line && !line.endsWith('/')) {
        const to = directory + line;
        expanded.push({ x: '?', y: '?', to, from: to });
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

    const current = branches.find(branch => branch.is_current_branch) ?? {
      is_current_branch: true,
      is_remote_branch: false,
      // A detached HEAD has the commit as name.
      name: currentName ?? head,
      upstream: null,
      top_commit: currentName ? '' : head,
      tag: tags.get(head) ?? null
    };
    return { code: 0, branches, current_branch: current };
  };

  private _branchDelete: Handler = async ({ cwd, body }) => {
    await this._gitOk(cwd, ['branch', '-d', checkRef(body.branch)]);
    return null;
  };

  private _log: Handler = async ({ cwd, body }) => {
    if (body.follow_path) {
      throw unsupported('The history of a file');
    }
    const count = String(body.history_count ?? 25);
    const result = await this._gitOk(cwd, ['log', '-n', count]);
    const commits = parseLog(result.stdout);
    const parents = await this._parents(
      cwd,
      commits.map(commit => commit.commit)
    );
    const now = new Date();
    return {
      code: 0,
      commits: commits.map(commit => ({
        commit: commit.commit,
        author: commit.author,
        date: commit.date ? relativeDate(commit.date, now) : '',
        commit_msg: commit.message,
        pre_commits: parents.get(commit.commit) ?? []
      }))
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
    const commit = await this._resolve(cwd, checkRef(body.selected_hash));
    const range = await this._commitRange(cwd, commit);
    const result = await this._gitOk(cwd, ['diff', '--numstat', ...range]);
    const files = parseNumstat(result.stdout);
    const sum = (key: 'insertions' | 'deletions'): number =>
      files.reduce((total, file) => total + (Number(file[key]) || 0), 0);
    const insertions = sum('insertions');
    const deletions = sum('deletions');
    return {
      code: 0,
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
      .map(ref => checkRef(ref));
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
    const single: string | undefined = body.single_hash;
    if (single) {
      args = single.endsWith('^!')
        ? await this._commitRange(
            cwd,
            await this._resolve(cwd, checkRef(single.slice(0, -2)))
          )
        : [checkRef(single)];
    } else if (body.base === 'WORKING') {
      args = [checkRef(body.remote)];
    } else if (body.base === 'INDEX') {
      args = ['--cached', checkRef(body.remote)];
    } else {
      args = [checkRef(body.base), checkRef(body.remote)];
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
    await this._gitOk(cwd, body.add_all ? ['add', '-A'] : ['add', ...files]);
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
      await this._gitOk(cwd, ['add', ...files]);
    }
    return { code: 0 };
  }

  private _reset: Handler = async ({ cwd, body }) => {
    const filename: string | undefined = body.reset_all
      ? undefined
      : body.filename;
    // git2cpp cannot unstage one path: unstage all, then stage the others.
    const result = await this._gitOk(cwd, ['status', '--short']);
    const others = paths(
      parseStatus(result.stdout).files.filter(
        file =>
          filename !== undefined &&
          file.x !== ' ' &&
          file.x !== '?' &&
          file.to !== filename
      )
    );

    if (await this._hasHead(cwd)) {
      await this._gitOk(cwd, ['reset', '--mixed', 'HEAD']);
    } else {
      // Without commit, an absent index is an empty index.
      await this._shell.run('rm -f .git/index', { cwd });
    }
    if (others.length) {
      await this._gitOk(cwd, ['add', ...others]);
    }
    return { code: 0 };
  };

  private _resetToCommit: Handler = async ({ cwd, body }) => {
    const commit = body.commit_id ? checkRef(body.commit_id) : 'HEAD';
    await this._gitOk(cwd, ['reset', '--hard', commit]);
    return { code: 0 };
  };

  private _checkout: Handler = async ({ cwd, body }) => {
    if (body.checkout_branch) {
      return this._checkoutBranch(cwd, body);
    }
    if (body.checkout_all) {
      await this._gitOk(cwd, ['reset', '--hard', 'HEAD']);
    } else {
      // The revision is necessary to restore a deleted file.
      await this._gitOk(cwd, ['checkout', 'HEAD', body.filename]);
    }
    return { code: 0 };
  };

  /**
   * Switch to a branch, or create one.
   */
  private async _checkoutBranch(
    cwd: string,
    body: any
  ): Promise<Git.ICheckoutResult> {
    const branch = checkRef(body.branchname);
    const remotes = parseRemotes(
      (await this._gitOk(cwd, ['remote', '-v'])).stdout
    ).map(remote => remote.name);
    const remote = remotes.find(name => branch.startsWith(`${name}/`));

    let result: IShellResult;
    if (body.new_check) {
      // git2cpp creates a branch at HEAD only.
      const start: string | undefined = body.startpoint;
      if (start) {
        await this._gitOk(cwd, ['checkout', checkRef(start)]);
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
      throw unsupported('To amend a commit');
    }
    if (body.author) {
      throw unsupported('To commit as another author');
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
      content = await this._contentAt(cwd, filename, checkRef(reference.git));
    } else if (reference.special) {
      throw unsupported('The resolution of merge conflicts');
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
    const result = await this._shell.run(`cat ${quote(filename)}`, { cwd });
    return result.exitCode === 0 ? result.stdout : null;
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
    let patch: string;
    if (ref === null) {
      const [diffOutput, statusOutput] = await this._batch(cwd, [
        gitCommand(['diff', '-U', FULL_CONTEXT]),
        gitCommand(['status', '--short'])
      ]);
      const untracked = parseStatus(statusOutput ?? '').files.some(
        file =>
          file.x === '?' &&
          (file.to === filename ||
            (file.to.endsWith('/') && filename.startsWith(file.to)))
      );
      if (untracked) {
        return '';
      }
      patch = diffOutput;
    } else {
      const exists = await this._git(cwd, ['rev-parse', `${ref}:${filename}`]);
      if (exists.exitCode !== 0) {
        return '';
      }
      patch = (await this._gitOk(cwd, ['diff', '-U', FULL_CONTEXT, ref]))
        .stdout;
    }
    const file = parsePatch(patch).find(entry => entry.oldPath === filename);
    if (!file) {
      // The file has no change since that revision.
      return (await this._workingContent(cwd, filename)) ?? '';
    }
    if (file.isBinary) {
      throw unsupported('The diff of a binary file');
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
    const tag = checkRef(body.tag_id);
    await this._gitOk(cwd, ['tag', tag, checkRef(body.commit_id)]);
    return { code: 0, message: `Tag ${tag} created` };
  };

  private _tagCheckout: Handler = async ({ cwd, body }) => {
    const tag = checkRef(body.tag_id);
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
      throw unsupported('To drop a stash');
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
    const name = checkRef(body.name ?? 'origin');
    await this._gitOk(cwd, ['remote', 'add', name, body.url]);
    return { code: 0, command: gitCommand(['remote', 'add', name, body.url]) };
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
    await this._gitOk(cwd, ['remote', 'remove', checkRef(name)]);
    return null;
  }

  private _clone: Handler = async ({ cwd, body }) => {
    if (body.auth) {
      throw unsupported('The authentication');
    }
    const url: string = body.clone_url;
    const result = await this._gitOk(cwd, ['clone', url], {
      timeout: NETWORK_TIMEOUT
    });
    if (body.versioning === false) {
      const directory = url.replace(/\/+$/, '').split('/').pop() ?? '';
      await this._shell.run(
        `rm -rf ${quote(`${directory.replace(/\.git$/, '')}/.git`)}`,
        { cwd }
      );
    }
    return { code: 0, message: progress(result.stdout) };
  };

  private _fetch: Handler = async ({ cwd, body }) => {
    if (body.auth) {
      throw unsupported('The authentication');
    }
    const remotes = parseRemotes(
      (await this._gitOk(cwd, ['remote', '-v'])).stdout
    );
    for (const remote of remotes) {
      await this._gitOk(cwd, ['fetch', remote.name], {
        timeout: NETWORK_TIMEOUT
      });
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
      throw unsupported('The authentication');
    }
    // git2cpp has no `pull`: fetch, then merge the upstream branch.
    const { remote, upstream } = await this._tracking(cwd);
    if (!remote || !upstream) {
      throw failure('There is no tracking information for the current branch.');
    }
    await this._gitOk(cwd, ['fetch', remote], { timeout: NETWORK_TIMEOUT });
    return this._mergeRef(cwd, upstream);
  };

  private _push: Handler = async ({ cwd, body }) => {
    if (body.auth) {
      throw unsupported('The authentication');
    }
    if (body.force) {
      throw unsupported('To force a push');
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
    remote = checkRef(remote).split('/')[0];
    const result = await this._gitOk(cwd, ['push', remote, tracking.branch], {
      timeout: NETWORK_TIMEOUT
    });
    if (!tracking.upstream) {
      await this._setUpstream(cwd, tracking.branch, remote);
    }
    return { code: 0, message: progress(result.stdout) };
  };

  private _merge: Handler = async ({ cwd, body }) => {
    return this._mergeRef(cwd, checkRef(body.branch));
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
    const args = action ? [`--${action}`] : [checkRef(body.branch)];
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

  private _contents: Contents.IManager;
  private _handlers: Record<string, Handler>;
  private _parentCache = new Map<string, string[]>();
  private _pending = new Map<string, Promise<unknown>>();
  private _queue: Promise<unknown> = Promise.resolve();
  private _root: string;
  private _shell: IShell;
  private _version: string;
}

export namespace GitLiteBackend {
  /**
   * Options to create the backend.
   */
  export interface IOptions {
    /**
     * Shell that runs git2cpp
     */
    shell: IShell;
    /**
     * Contents manager of the application
     */
    contents: Contents.IManager;
    /**
     * Directory of the contents in the shell file system; default '/drive'
     */
    root?: string;
    /**
     * Version of the extension
     */
    version?: string;
  }
}

/**
 * Build the command line of a Git command.
 */
function gitCommand(args: string[]): string {
  return [GIT, ...args.map(quote)].join(' ');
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
 * Whether a request only reads the repository.
 */
function isQuery(name: string, request: IRequest): boolean {
  switch (name) {
    case 'config':
      return Object.keys(request.body.options ?? {}).length === 0;
    case 'ignore':
    case 'stash':
      return request.method === 'GET';
    default:
      return QUERIES.includes(name);
  }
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
 * Check that a reference cannot be read as an option.
 *
 * @throws {Git.GitResponseError} If the reference starts with a hyphen
 */
function checkRef(ref: unknown): string {
  if (typeof ref !== 'string' || ref.length === 0 || ref.startsWith('-')) {
    throw failure(`Invalid reference '${ref}'.`, 400);
  }
  return ref;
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
  return failure(`${operation} is not available with Git in the browser.`);
}
