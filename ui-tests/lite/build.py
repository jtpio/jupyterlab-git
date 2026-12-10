"""
Build the JupyterLite site of the integration tests, with the Galata extension.
"""

from pathlib import Path
from subprocess import run

import jupyterlab

HERE = Path(__file__).parent
GALATA = Path(jupyterlab.__file__).parent / "galata"

run(
    [
        "jupyter",
        "lite",
        "build",
        "--output-dir",
        "dist",
        f"--FederatedExtensionAddon.extra_labextensions_path={GALATA}",
    ],
    check=True,
    cwd=HERE,
)
