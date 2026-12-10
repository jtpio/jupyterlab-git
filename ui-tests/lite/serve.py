"""
Serve the JupyterLite site of the integration tests with cross-origin isolation.

With these headers, the terminal shares the files through a SharedArrayBuffer
and not through the service worker, as the terminal documentation recommends.
"""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).parent
PORT = 8000


class IsolatedHandler(SimpleHTTPRequestHandler):
    """
    Static file handler that adds the cross-origin isolation headers.
    """

    def end_headers(self):
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        super().end_headers()


handler = partial(IsolatedHandler, directory=HERE / "dist")
ThreadingHTTPServer(("127.0.0.1", PORT), handler).serve_forever()
