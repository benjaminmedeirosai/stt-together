"""Run before publishing docs/ so changed modules invalidate their importers."""
import hashlib
import re
from pathlib import Path

site = Path(__file__).resolve().parents[1] / "docs"
# Dependencies first, HTML last. The URLs also work with the local server.
assets = ["gate.js", "capture.js", "peerjs.min.js", "qrcode.js", "room.js",
          "speech.js", "history.js", "app.js", "style.css", "index.html"]
versions = {}
for name in assets:
    path = site / name
    if name in ("speech.js", "history.js", "app.js", "index.html"):
        source = path.read_text()
        for dep, version in versions.items():
            pattern = r"""(['"](?:\./)?""" + re.escape(dep) + r""")(?:\?v=[0-9a-f]+)?(['"])"""
            source = re.sub(pattern, rf"\g<1>?v={version}\g<2>", source)
        if source != path.read_text():
            path.write_text(source)
    versions[name] = hashlib.sha256(path.read_bytes()).hexdigest()[:12]
