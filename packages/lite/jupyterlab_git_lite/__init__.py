"""Git backend for the JupyterLab Git extension that runs Git in the browser."""

try:
    from ._version import __version__
except ImportError:
    # Fallback when the package is used without an installation.
    __version__ = "dev"


def _jupyter_labextension_paths():
    return [{"src": "labextension", "dest": "@jupyterlab/git-lite"}]
