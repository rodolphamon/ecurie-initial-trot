"""Build a local copy of the web application against the isolated review database."""
import argparse
import re
import shutil
from pathlib import Path

PRODUCTION_REF = "yeecwaaizmvrhwobukfa"
REVIEW_REF = "qbccfthueeueisvlmjpr"
PRODUCTION_KEY = re.compile(rb"sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3")
ROOT = Path(__file__).resolve().parents[1]
TEXT_EXTENSIONS = {".html", ".js", ".json", ".webmanifest", ".xml", ".css", ".txt", ".md", ".sql"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--publishable-key", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]+", args.publishable_key):
        parser.error("Use the review project's publishable key.")
    key = args.publishable_key.encode()
    if PRODUCTION_KEY.fullmatch(key):
        parser.error("The production key cannot be used for a review build.")
    destination = args.destination.resolve()
    if destination.exists() or destination.is_relative_to(ROOT):
        parser.error("Choose a new destination outside the repository.")

    shutil.copytree(ROOT / "docs", destination)
    for path in destination.rglob("*"):
        if path.is_file() and path.suffix in TEXT_EXTENSIONS:
            original = path.read_bytes()
            updated = PRODUCTION_KEY.sub(key, original).replace(
                PRODUCTION_REF.encode(), REVIEW_REF.encode()
            )
            if updated != original:
                path.write_bytes(updated)

    for path in destination.rglob("*"):
        if path.is_file() and path.suffix in TEXT_EXTENSIONS:
            content = path.read_bytes()
            if PRODUCTION_REF.encode() in content or PRODUCTION_KEY.search(content):
                raise SystemExit(f"Production credentials found in {path}")


if __name__ == "__main__":
    main()
