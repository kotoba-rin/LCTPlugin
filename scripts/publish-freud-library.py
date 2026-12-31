#!/usr/bin/env python3
"""Publish a pinned GW revision and verify the public WordPress download path."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

snapshot = runpy.run_path(str(Path(__file__).with_name("build-project-snapshot.py")))


def fetch(url, limit, digest=None):
    request = Request(url, headers={"Cache-Control": "no-cache", "User-Agent": "Freud-library-publication/1"})
    for attempt in range(3):
        try:
            with urlopen(request, timeout=40) as response:
                if response.status != 200 or response.geturl() != url:
                    raise ValueError("Unexpected response for " + url)
                data = response.read(limit + 1)
            if len(data) > limit or (digest and hashlib.sha256(data).hexdigest() != digest):
                raise ValueError("Public download failed verification: " + url)
            return data
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def verify_files(release, lacan_revision=None):
    manifest = json.loads(fetch(release["manifest_url"], 16 << 20, release["manifest_sha256"]))
    if (manifest.get("collection") != "freud" or manifest["version"] != release["version"]
            or manifest.get("lacan_revision") != lacan_revision
            or len(manifest["files"]) != release["file_count"]):
        raise ValueError("Unexpected public catalog")
    files = manifest["files"]
    checked = []
    for prefix, part in (("texts/", "/original/"), ("texts/", "/translation/"),
                         ("supplement/", "/original/"), ("supplement/", "/translation/"),
                         ("appendices/translation/", ""), ("appendices/bibliography/translation/", ""),
                         ("assets/", ""), ("知识库/", ""), ("references/lacan.json", "")):
        matches = [entry for entry in files if entry["path"].startswith(prefix)
                   and part in entry["path"]]
        if not matches:
            raise ValueError("Missing content group " + prefix)
        entry = min(matches, key=lambda item: item["size"])
        fetch(entry["url"], entry["size"], entry["sha256"])
        checked.append(entry["path"])
    fetch(release["archive_url"], release["archive_size"], release["archive_sha256"])
    checks = {"works": len(manifest["freud_titles"]), "cards": len(manifest["knowledge_entries"]), "checked": checked}
    if lacan_revision:
        checks["lacan_revision"] = lacan_revision
    return checks


def publish(source, output, revision, site, *, lacan_root=None, lacan_revision=None, index_tools=None):
    if not re.fullmatch("[0-9a-f]{40}(?:[0-9a-f]{24})?", revision):
        raise ValueError("Provide the exact source commit")
    parsed = urlsplit(site)
    if parsed.scheme != "https" or parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment:
        raise ValueError("Provide the public HTTPS origin")
    snapshot["check_index_output"](output, source, lacan_root)
    releases = output / "releases"
    latest = output / "latest.json"
    if output.is_symlink() or releases.is_symlink() or latest.is_symlink():
        raise ValueError("Unexpected symlink in publication directory")
    releases.mkdir(exist_ok=True, parents=True)
    previous = json.loads(latest.read_bytes()) if latest.exists() else None
    if latest.exists() and (not isinstance(previous, dict) or not isinstance(previous.get("manifest_url"), str)
                            or not previous["manifest_url"].startswith(site + "/fctp-library/releases/")):
        raise ValueError("Refusing to replace another library")
    with tempfile.TemporaryDirectory(dir=output) as staging:
        release = snapshot["build_snapshot"](source, Path(staging), site + "/fctp-library/releases",
                                             revision, collection="freud", lacan_root=lacan_root,
                                             lacan_revision=lacan_revision, index_tools=index_tools)
        if release["source_revision"] != revision:
            raise ValueError("Wrong source revision")
        version = release["version"]
        staged = Path(staging) / "releases" / version
        destination = releases / version
        if destination.exists() or destination.is_symlink():
            (staged / "release.json").unlink()
            release = snapshot["validate_existing_release"](destination, staged, release)
        else:
            os.rename(staged, destination)
    checks = verify_files(release, lacan_revision)
    # A failed verification must not displace the previous public catalog.
    if (json.loads(latest.read_bytes()) if latest.exists() else None) != previous:
        raise ValueError("Another publisher changed the current release")
    snapshot["atomic_json"](latest, release)
    try:
        metadata = json.loads(fetch(site + "/wp-json/lctp/v1/freud", 256 << 10))
        if metadata != release:
            raise ValueError("WordPress returned a different version")
    except BaseException:
        if json.loads(latest.read_bytes()) == release:
            if previous is not None:
                snapshot["atomic_json"](latest, previous)
            else:
                latest.unlink()
        raise
    return {**release, **checks, "verified": True}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--site", required=True)
    snapshot["add_index_arguments"](parser)
    args = parser.parse_args()
    print(json.dumps(publish(args.source_root, args.output_dir, args.revision, args.site.rstrip("/"),
                             lacan_root=args.lacan_root, lacan_revision=args.lacan_revision, index_tools=args.index_tools),
                     ensure_ascii=False, indent=2))
