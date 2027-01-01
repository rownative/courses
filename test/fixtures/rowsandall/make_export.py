"""Rebuild export.zip, a small Rowsandall "Download my courses" ZIP for the e2e Import spec.

Its shape is what the Worker's handleImportZip reads: manifest.json lists owned and liked
course ids, and an owned course's KML is <id>.kml (or *_<id>.kml). Here:
- owned 142 is already in the library;
- owned 90001 is not, and its KML is included, so the import opens one pull request;
- liked 1 and 142 are restored.

Run from the repository root: python test/fixtures/rowsandall/make_export.py
"""
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OUT = Path(__file__).with_name("export.zip")

manifest = {
    "version": 1,
    "exported_at": "2026-12-31T00:00:00Z",
    "owned": [{"id": "142", "name": "Charles River - DeWolfe to Soldiers Field Rev F"}, {"id": "90001", "name": "Export test course"}],
    "liked": [{"id": "1"}, {"id": "142"}],
}
kml_142 = (ROOT / "kml" / "142.kml").read_bytes()
# 90001 reuses course 1's gates under a new id: the import only needs a KML for it.
kml_90001 = (ROOT / "kml" / "1.kml").read_bytes()

# Fixed timestamps, so the bytes are the same on every run.
with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
    for name, data in (("manifest.json", json.dumps(manifest, indent=2).encode()), ("142.kml", kml_142), ("90001.kml", kml_90001)):
        info = zipfile.ZipInfo(name, date_time=(2026, 12, 31, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, data)
print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size} bytes)")
