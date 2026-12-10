# jupyterlab-git-lite

A Git backend for the [jupyterlab-git](https://github.com/jupyterlab/jupyterlab-git) extension that runs Git in the browser, for [JupyterLite](https://jupyterlite.readthedocs.io).

The JupyterLab Git extension gets its Git backend from the `IGitBackend` token. By default, the backend calls the REST API of the Jupyter server extension. This package provides a backend that needs no server: it runs [git2cpp](https://github.com/QuantStack/git2cpp), a Git command-line client compiled to WebAssembly, in a headless shell of the [JupyterLite terminal](https://github.com/jupyterlite/terminal).

## Install

This package is not released yet. Install it from a clone of the repository, in the environment that builds the JupyterLite site:

```bash
pip install ./packages/core ./packages/lite
```

Do not install it in an environment that runs JupyterLab with a Jupyter server: it replaces the backend of the server extension.

`micromamba` must be available: the JupyterLite terminal uses it to get the WebAssembly commands.

Add git2cpp to the commands of the terminal, in a `cockle-config-in.json` file next to the JupyterLite configuration:

```json
{
  "packages": {
    "git2cpp": {}
  },
  "aliases": {
    "git": "git2cpp"
  }
}
```

The `git` alias is only for the terminal: the backend calls `git2cpp`. The Git panel does not need the terminal of the user interface. To also show this terminal, set `terminalsAvailable` to `true` in the `jupyter-config-data` of `jupyter-lite.json`.

Then build the site:

```bash
jupyter lite build
```

## Serve the site

Serve the site with the `Cross-Origin-Embedder-Policy: require-corp` and `Cross-Origin-Opener-Policy: same-origin` headers. The [JupyterLite terminal documentation](https://github.com/jupyterlite/terminal#readme) shows how to add them.

With these headers, the shells get the files through a `SharedArrayBuffer`. Without them, the shells use the service worker of JupyterLite. Then, if a command in the terminal and the Git panel use the same repository at the same time, one of the two commands can stop responding. The backend stops a Git command of the Git panel after 30 seconds, or after 10 minutes for a command that changes the repository or uses the network, and then starts a new shell. A command in the terminal has no time limit.

## Remote repositories

A browser can only talk to a Git host that sends CORS headers, and most Git hosts do not. To clone, fetch, pull and push, set a CORS proxy with the `GIT_CORS_PROXY` environment variable of git2cpp, in `cockle-config-in.json`:

```json
{
  "environment": {
    "GIT_CORS_PROXY": "https://my-cors-proxy.example.com/"
  }
}
```

See the [git2cpp documentation](https://git2cpp.readthedocs.io/en/latest/wasm_build.html) for details. The proxy can read the requests: use one that you trust.

## Limitations

git2cpp has a subset of the Git commands and options. These operations are not available:

- authentication to remote repositories
- conflict resolution: a merge or a rebase with conflicts is aborted
- amend a commit, commit as another author, revert a commit
- force push
- drop a stash, show a stash other than the latest
- history of a single file
- diff of notebooks with nbdime, diff of images
- submodules

Some operations differ from Git:

- The Git panel cannot discard the changes of a binary file that also has staged changes.
- The Git panel cannot unstage or discard a file whose name starts with `-`.
- The commands cannot use text with control or format characters, such as a tab or an emoji with a joiner in a commit message.
- In an untracked folder, the Git panel also shows the files that a `.gitignore` ignores.
- The Git panel fetches the remotes at most once a minute.
- A merge or a pull that makes a merge commit is refused when a tracked file has unstaged changes: commit or stash the changes first.

## How it works

The backend runs git2cpp in a headless shell, which it gets from the `ILiteTerminalAPIClient` token of the JupyterLite terminal. The repositories are in the contents of JupyterLite, which the shell mounts in `/drive`.

The extension disables the `@jupyterlab/git:backend` plugin to replace it. It also disables the `@jupyterlab/git:image-diff`, `@jupyterlab/git:notebook-diff` and `nbdime-jupyterlab:plugin` plugins, which do not work without the server.
