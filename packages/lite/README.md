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

The Git panel does not need the terminal of the user interface. To also show this terminal, set `terminalsAvailable` in `jupyter-lite.json`:

```json
{
  "jupyter-lite-schema-version": 0,
  "jupyter-config-data": {
    "terminalsAvailable": true
  }
}
```

Then build the site:

```bash
jupyter lite build
```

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

- To unstage a file, the backend unstages all the files and stages the others again. A file with both staged and unstaged changes loses this separation.
- To discard the changes of a file, the backend restores the file from the last commit, not from the index.

## How it works

The backend implements the endpoints of the Git REST API with git2cpp commands. It runs the commands with the `@jupyterlite/terminal:execute-shell` command of the JupyterLite terminal, and parses their output. The repositories are in the contents of JupyterLite, which the shell mounts in `/drive`.

The extension disables the `@jupyterlab/git:backend` plugin to replace it.
