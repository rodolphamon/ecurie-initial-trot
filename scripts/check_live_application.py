"""Read-only production smoke checks. Never logs keys or personal information."""
import json
import urllib.request
from pathlib import Path

ORIGIN = "https://fiches.ecurie-initial.com"


def read(path, json_body=False):
    url = path if path.startswith("https://") else ORIGIN + path
    request = urllib.request.Request(url, headers={"Cache-Control": "no-cache", "User-Agent": "EcurieInitial-AvailabilityCheck/1.0"})
    with urllib.request.urlopen(request, timeout=15) as response:
        if response.status != 200:
            raise ValueError("HTTP check failed")
        raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError("Unexpected response size")
        return json.loads(raw) if json_body else raw.decode("utf-8")


def main():
    home = read("/application/")
    assert "Écurie Initial" in home and 'id="appContent"' in home
    version = read("/application/version.json", True)
    expected = json.loads((Path(__file__).resolve().parents[1] / "docs/application/version.json").read_text())
    assert version == expected, "The deployed release differs from the checked source"
    manifest = read("/application/manifest.webmanifest", True)
    assert manifest["display"] == "standalone" and len(manifest["icons"]) >= 2
    worker = read("/application/sw.js")
    assert expected["worker"] in worker, "The deployed worker version differs from the checked source"
    source_worker = (Path(__file__).resolve().parents[1] / "docs/application/sw.js").read_text()
    assert worker == source_worker, "The deployed worker content differs from the tested source"
    assert "notification-transparent-192.png" not in worker
    data = read("https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/public-race-results", True)
    assert isinstance(data.get("performances"), dict)
    assert not any(key in json.dumps(data) for key in ('"user_id"', '"email"', '"auth_secret"', '"token"'))
    for path in ("/chevaux/", "/engagements/", "/palmares/", "/application/bd/", "/application/contact/"):
        assert "<html" in read(path).lower(), path
    print("[OK] Live HTTPS pages, release, worker, logo, manifest and public results API; no production writes")


if __name__ == "__main__":
    main()
