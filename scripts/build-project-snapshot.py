#!/usr/bin/env python3
"""Build an immutable public-library snapshot from committed Git objects."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import zipfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlsplit, urlunsplit


CONTENT_DIRECTORIES = {"texts", "知识库", "术语表", "assets"}
ROOT_FILES = {"README.md", "LICENSE", "LICENSE.md", "NOTICE.md"}
CONTENT_EXTENSIONS = {
    ".md", ".jpeg", ".jpg", ".png", ".gif", ".svg", ".webp", ".avif", ".bmp",
    ".tif", ".tiff", ".emf", ".wmf", ".pdf", ".csv", ".txt",
}
VERSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
WINDOWS_RESERVED_RE = re.compile(r"^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\..*)?$", re.I)
MAX_FILE_BYTES = 64 * 1024 * 1024
MAX_TOTAL_BYTES = 512 * 1024 * 1024
MAX_ARCHIVE_BYTES = 256 * 1024 * 1024
MAX_FILES = 25000
# Bump this when generated protocol data changes independently of source files.
SNAPSHOT_GENERATOR = "lctp-public-library-snapshot/3"
BACKLINK_PATH = "references/lacan.json"
WORKS_PATH = "scripts/freud_works.json"

# The supplement's originals and facsimiles are private even if a future
# commit accidentally tracks them. Keep this list narrower than Lacan's.
FREUD_PATH = re.compile(
    r"texts/[0-9]{2}_GW-[^/]+/(?:glossary\.md|(?:original|translation)/[0-9]{2}-[^/]+\.md)"
    r"|supplement/19_GW-Nachtragsband_1885-1938/(?:glossary\.md|translation/[0-9]{2}-[^/]+\.md)"
    r"|appendices/(?:translation/)?GW-[0-9]{2}-Vorwort-der-Herausgeber\.md"
    r"|appendices/bibliography/(?:translation/)?GW-[0-9]{2}-Bibliographische-Anmerkung\.md"
    r"|(?:texts|supplement|appendices|appendices/bibliography)/README\.md"
    r"|assets/(?:gw|full)/[0-9]{2}-[0-9]{3}(?:-[a-z])?\.png"
    r"|assets/frontmatter/Freud-[0-9]{4}\.jpg|assets/freud-gesammelte-werke-16x9\.png"
    r"|references/lacan\.json|术语表/弗洛伊德全集术语表\.(?:md|csv)|知识库/(?!README\.md$)[^/]+\.md"
)
SUPPLEMENT_NAVIGATION = re.compile(
    r"^<!-- gw-navigation -->\r?\n"
    r"(?:\[↗\]\(\.\./\.\./\.\./sources/nb/[^/()\r\n]+\.pdf#page=[0-9]+\)[ \t]*)+"
    r"(?:\r?\n(?:\r?\n)?|\Z)", re.MULTILINE,
)


def git(source: Path, *args: str) -> bytes:
    return subprocess.check_output(["git", "--no-replace-objects", "-C", str(source), *args], stderr=subprocess.PIPE)


def json_bytes(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate_base_url(value: str) -> str:
    parsed = urlsplit(value)
    parsed.port  # Reject malformed port numbers before emitting any public URL.
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
            or parsed.query or parsed.fragment or "\\" in value):
        raise ValueError("--base-url must be an HTTPS URL without credentials, query or fragment")
    if any(part in {".", ".."} for part in parsed.path.split("/")):
        raise ValueError("--base-url must not contain path traversal")
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path.rstrip("/"), "", ""))


def is_public_namespace(path: str, collection: str = "lacan") -> bool:
    if collection == "freud":
        return path in ROOT_FILES or FREUD_PATH.fullmatch(path) is not None
    parts = path.split("/")
    return path in ROOT_FILES or (len(parts) > 1 and parts[0] in CONTENT_DIRECTORIES)


def validate_public_path(path: str) -> None:
    if unicodedata.normalize("NFC", path) != path:
        raise ValueError(f"Content path must use NFC Unicode: {path!r}")
    if not path or len(path.encode("utf-16-le")) // 2 > 700 or path.startswith("/") or "\\" in path:
        raise ValueError(f"Invalid content path: {path!r}")
    for part in path.split("/"):
        if not part or part.startswith(".") or part.endswith((" ", ".")):
            raise ValueError(f"Invalid Windows content path: {path!r}")
        if WINDOWS_RESERVED_RE.match(part) or any(ord(char) < 32 or ord(char) == 127 or char in '<>:"|?*' for char in part):
            raise ValueError(f"Invalid Windows content path: {path!r}")


def validate_freud_works(paths: set[str]) -> None:
    """Reject incomplete pairs and ambiguous volume/work numbers before publishing."""
    volumes = {}
    works = set()
    for path in sorted(paths):
        if path.startswith(("texts/", "supplement/")) and path.count("/") >= 2:
            slug = path.split("/")[1]
            if volumes.setdefault(slug[:2], slug) != slug:
                raise ValueError(f"Duplicate Freud volume: {slug!r}")
        if path.startswith("texts/") and "/original/" in path:
            peer = path.replace("/original/", "/translation/")
        elif path.startswith("appendices/") and Path(path).name.startswith("GW-"):
            peer = (path.replace("/translation/", "/") if "/translation/" in path
                    else path.replace("/GW-", "/translation/GW-"))
        elif path.startswith("texts/") and "/translation/" in path:
            peer = path.replace("/translation/", "/original/")
        else:
            continue
        if peer not in paths:
            raise ValueError(f"Missing Freud text counterpart: {peer!r}")
    for path in sorted(paths):
        if "/translation/" not in path:
            continue
        name = Path(path).name
        if path.startswith("appendices/"):
            volume = name[3:5]
            if volume not in volumes:
                raise ValueError(f"Missing Freud volume for appendix: {path!r}")
            continue
        key = (path.split("/")[1][:2], name[:2])
        if key in works:
            raise ValueError(f"Duplicate Freud work: {path!r}")
        works.add(key)
    if not works:
        raise ValueError("The selected revision contains no Freud works")


def committed_entries(source: Path, revision: str, collection: str = "lacan") -> tuple[str, list[tuple[str, str]]]:
    if collection not in {"lacan", "freud"}:
        raise ValueError("Unknown library collection")
    if not revision or revision.startswith("-"):
        raise ValueError("--revision must name a committed revision")
    top_level = Path(git(source, "rev-parse", "--show-toplevel").decode().strip()).resolve()
    if source != top_level:
        raise ValueError("--source-root must be the Git repository root")
    commit = git(source, "rev-parse", "--verify", f"{revision}^{{commit}}").decode().strip()
    entries = []
    seen = {}
    for raw_entry in git(source, "ls-tree", "-r", "-z", "--full-tree", commit).split(b"\0"):
        if not raw_entry:
            continue
        metadata, raw_path = raw_entry.split(b"\t", 1)
        path = raw_path.decode("utf-8")
        if not is_public_namespace(path, collection) or any(part.startswith(".") for part in path.split("/")):
            continue
        mode, object_type, object_id = metadata.decode("ascii").split(" ")
        if mode == "120000":
            raise ValueError(f"Public content cannot contain a symlink: {path!r}")
        if object_type != "blob" or mode not in {"100644", "100755"}:
            raise ValueError(f"Public content must be regular files: {path!r}")
        validate_public_path(path)
        if collection == "lacan" and path not in ROOT_FILES and Path(path).suffix.lower() not in CONTENT_EXTENSIONS:
            continue
        parts = path.split("/")
        for length in range(1, len(parts) + 1):
            prefix = "/".join(parts[:length])
            folded = prefix.casefold()
            if folded in seen and seen[folded] != prefix:
                raise ValueError(f"Windows path collision: {seen[folded]!r} and {prefix!r}")
            seen[folded] = prefix
        entries.append((path, object_id))
    if not entries:
        raise ValueError("The selected revision contains no public-library files")
    if len(entries) > MAX_FILES:
        raise ValueError("Public library exceeds the client file-count limit")
    if collection == "freud":
        validate_freud_works({path for path, _ in entries})
    return commit, sorted(entries)


class GitBlobReader:
    """Read one object at a time so large libraries do not occupy a second full copy in memory."""

    def __init__(self, source: Path):
        self.process = subprocess.Popen(
            ["git", "--no-replace-objects", "-C", str(source), "cat-file", "--batch"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )

    def read(self, object_id: str) -> bytes:
        self.process.stdin.write((object_id + "\n").encode("ascii"))
        self.process.stdin.flush()
        header = self.process.stdout.readline().decode("ascii").strip().split(" ")
        if len(header) != 3 or header[0] != object_id or header[1] != "blob":
            raise ValueError("Git returned an unexpected content object")
        size = int(header[2])
        if size > MAX_FILE_BYTES:
            raise ValueError(f"Public file exceeds the {MAX_FILE_BYTES} byte client limit")
        content = self.process.stdout.read(size)
        if len(content) != size or self.process.stdout.read(1) != b"\n":
            raise ValueError("Git returned an incomplete content object")
        return content

    def close(self, *, abort: bool = False):
        self.process.stdin.close()
        if abort and self.process.poll() is None:
            self.process.terminate()
        try:
            status = self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            status = self.process.wait()
        detail = self.process.stderr.read().decode("utf-8", errors="replace").strip()
        self.process.stdout.close()
        self.process.stderr.close()
        if status and not abort:
            raise ValueError(f"Git object reader failed: {detail}")


def extract_translations(source: Path, entries: list[tuple[str, str]], destination: Path, pattern: str):
    """Materialize regular translation blobs only, without checkout filters or repository code."""
    total = 0
    with closing(GitBlobReader(source)) as reader:
        for name, oid in entries:
            if not re.fullmatch(pattern, name):
                continue
            content = reader.read(oid)
            total += len(content)
            if total > MAX_TOTAL_BYTES:
                raise ValueError("Translation inputs exceed the snapshot size limit")
            path = destination / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)


def check_index_output(output: Path, *repositories: Path | None) -> None:
    destination = output.resolve()
    if output.is_symlink() or any(destination.is_relative_to(repo.resolve()) for repo in repositories if repo):
        raise ValueError("Index output must be outside both source trees and must not be a symlink")


def freud_indexes(source: Path, entries: list[tuple[str, str]], revision: str, lacan_root: Path,
                  lacan_revision: str, index_tools: Path) -> dict:
    """Generate both directions using only a separately installed, reviewed tool set."""
    if not (index_tools and lacan_root and lacan_revision):
        raise ValueError("Provide --lacan-root, --lacan-revision and --index-tools together")
    if not all(re.fullmatch(r"[a-f0-9]{40}(?:[a-f0-9]{24})?", rev) for rev in (revision, lacan_revision)):
        raise ValueError("Index generation requires two exact commit IDs")
    lacan_root = lacan_root.resolve()
    index_tools = index_tools.resolve()
    if any(index_tools == repo or repo in index_tools.parents for repo in (source, lacan_root)):
        raise ValueError("Trusted index tools must be installed outside the content repositories")
    lacan_commit, lessons = committed_entries(lacan_root, lacan_revision)
    if lacan_commit != lacan_revision:
        raise ValueError("Wrong Lacan revision")
    with tempfile.TemporaryDirectory(prefix="freud-links-") as temp:
        sandbox = Path(temp)
        scripts = sandbox / "lacan/scripts"
        scripts.mkdir(parents=True)
        for name in ("check_freud_links.py", "build_from_texts.py", "lacan.py"):
            tool = index_tools / name
            if tool.is_symlink() or not tool.is_file():
                raise ValueError(f"Missing or unsafe trusted index tool: {name}")
            shutil.copyfile(tool, scripts / name)
        extract_translations(source, entries, sandbox / "freud", r"(?:texts|supplement)/[^/]+/translation/[^/]+\.md")
        extract_translations(lacan_root, lessons, sandbox / "lacan", r"texts/s[0-9][^/]*/translation/[^/]+\.md")
        # check() derives its project root from the copied scripts. Its two
        # writes are confined to temporary trees. Validate the result using
        # the same parser as the GW mdBook before publishing either file.
        runner = """
import sys
from pathlib import Path
sys.path.insert(0, str(Path('lacan/scripts').resolve()))
from check_freud_links import check
from lacan import read_lacan
root = Path('freud').resolve()
check(root, root / 'book', sources_only=True, write_backlinks=True)
if not read_lacan(root / 'references/lacan.json'):
    raise ValueError('No valid Lacan backlinks')
"""
        result = subprocess.run([sys.executable, "-I", "-B", "-c", runner], cwd=sandbox,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if result.returncode:
            raise ValueError(f"Cross-reference validation failed: {result.stderr.strip()}")
        generated = {}
        for name, path in ((BACKLINK_PATH, sandbox / "freud" / BACKLINK_PATH),
                           (WORKS_PATH, sandbox / "lacan" / WORKS_PATH)):
            if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= MAX_FILE_BYTES:
                raise ValueError(f"Invalid generated index: {name}")
            generated[name] = json.loads(path.read_bytes())
        index = generated[BACKLINK_PATH]
        if (not isinstance(index, dict) or index.get("version") != 1
                or not isinstance(index.get("backlinks"), dict) or not index["backlinks"]
                or not isinstance(generated[WORKS_PATH], dict) or not generated[WORKS_PATH]):
            raise ValueError("Invalid generated cross-reference indexes")
        return generated


def metadata_scalar(raw: str) -> str | None:
    """Read the card format's strings without resolving YAML tags, aliases or objects."""
    raw = raw.strip()
    if not raw:
        return None
    if raw.startswith('"'):
        try:
            value, end = json.JSONDecoder().raw_decode(raw)
        except ValueError:
            return None
        trailing = raw[end:].strip()
        return value if isinstance(value, str) and (not trailing or trailing.startswith("#")) else None
    if raw.startswith("'"):
        match = re.fullmatch(r"'((?:[^']|'')*)'\s*(?:#.*)?", raw)
        return match[1].replace("''", "'") if match else None
    if raw[0] in "[]{}&*!>|%@`":
        return None
    return re.split(r"\s+#", raw, maxsplit=1)[0].rstrip()


def metadata_list(raw: str, continuation: list[str]) -> list[str] | None:
    lines = [line for line in continuation if line.strip() and not line.lstrip().startswith("#")]
    raw = raw.strip()
    if not raw or raw.startswith("#"):
        matches = [re.fullmatch(r"\s*-\s+(.+)", line) for line in lines]
        if not all(matches):
            return None
        values = [metadata_scalar(match[1]) for match in matches]
    else:
        # A small string-only flow-list reader also accepts Obsidian's [one, two]
        # form. Nested collections and every YAML construction are rejected.
        match = re.fullmatch(r"\[(.*)\]\s*(?:#.*)?", raw)
        if not match or lines:
            return None
        value = match[1]
        parts, start, index, quoted = [], 0, 0, None
        while index < len(value):
            char = value[index]
            if quoted:
                if char == "\\" and quoted == '"':
                    index += 1
                elif char == quoted:
                    if quoted == "'" and index + 1 < len(value) and value[index + 1] == "'":
                        index += 1
                    else:
                        quoted = None
            elif char in "\"'" and not value[start:index].strip():
                quoted = char
            elif char == ",":
                parts.append(value[start:index])
                start = index + 1
            index += 1
        if quoted:
            return None
        if value[start:].strip():
            parts.append(value[start:])
        values = [metadata_scalar(part) for part in parts]
    return values if all(isinstance(value, str) and value.strip() for value in values) else None


def knowledge_entry(path: str, content: bytes) -> dict | None:
    if not path.startswith("知识库/") or Path(path).suffix.lower() != ".md" or Path(path).name.lower() == "readme.md":
        return None
    try:
        lines = content.decode("utf-8-sig").splitlines()
    except UnicodeDecodeError:
        return None
    if not lines or lines[0] != "---":
        return None
    try:
        end = lines.index("---", 1)
    except ValueError:
        return None
    fields, duplicates, active = {}, set(), None
    wanted = {"type", "title", "tags", "aliases"}
    for line in lines[1:end]:
        match = re.fullmatch(r"([^\s:#][^:]*):(.*)", line)
        if match:
            active = match[1].rstrip()
            if active in wanted:
                if active in fields:
                    duplicates.add(active)
                fields[active] = (match[2], [])
        elif active in wanted:
            fields[active][1].append(line)
    if metadata_scalar(fields.get("type", ("", []))[0]) != "knowledge-card":
        return None
    title_raw, title_lines = fields.get("title", ("", []))
    title = metadata_scalar(title_raw)
    tags = metadata_list(*fields.get("tags", ("", [])))
    aliases = metadata_list(*fields["aliases"]) if "aliases" in fields else None
    scalar_lines = fields["type"][1] + title_lines
    if (duplicates or any(line.strip() and not line.lstrip().startswith("#") for line in scalar_lines)
            or not title or not title.strip() or len(title) > 300
            or tags is None or len(tags) > 64 or any(len(tag) > 160 for tag in tags)
            or ("aliases" in fields and (aliases is None or len(aliases) > 32 or any(len(alias) > 300 for alias in aliases)))):
        raise ValueError(f"Invalid knowledge-card metadata: {path!r}")
    body = "\n".join(lines[end + 1:]).strip()
    first_paragraph = re.split(r"\n\s*\n", body, maxsplit=1)[0]
    excerpt = re.sub(r"\s+", " ", first_paragraph).strip()[:120]
    entry = {"path": path, "title": title, "tags": tags, "excerpt": excerpt}
    if aliases:
        entry["aliases"] = aliases
    return entry


def freud_translation(path: str, content: bytes, titles: dict[str, str]) -> bytes:
    text = content.decode("utf-8")
    heading = re.match(r"^\ufeff?#[ \t]+([^\r\n]+)", text)
    # Title notes are live links in the document, not part of its plain-text label.
    title = re.sub(r'<a href="#[\w.-]+">\[注\d*\]</a>', "", heading[1]).strip() if heading else ""
    if not title or len(title) > 300 or re.search(r"[\x00-\x1f<>]", title):
        raise ValueError(f"Invalid Freud title: {path!r}")
    titles[path] = title
    if path.startswith("supplement/"):
        # Remove only the project's generated local-PDF navigation blocks.
        # Keep the IDs, footnotes, body, and published external links intact.
        text = SUPPLEMENT_NAVIGATION.sub("", text)
        if "../sources/" in text:
            raise ValueError(f"Unrecognized private facsimile link: {path!r}")
        return text.encode("utf-8")
    return content


def freud_links(path: str, content: bytes, commit: str) -> bytes:
    if path.startswith("知识库/"):
        # The public supplement has the same paragraph IDs as its private
        # originals. Preserve the cited source, label and paragraph anchor.
        return re.sub(
            rb"(\[\[supplement/19_GW-Nachtragsband_1885-1938/)original/(?=[^/\n|#]+\.md#freud-nb-)",
            rb"\1translation/", content,
        )
    if path == "supplement/README.md":
        return content.replace("译稿内的 ↗ 指向本地影印件，在 GitHub 上无法打开。".encode(), b"")
    if path not in {"README.md", "术语表/弗洛伊德全集术语表.md"}:
        return content
    # These companion documents are outside the sync allowlist. Link to the
    # committed public copy rather than a potentially unrelated local file.
    text = content.decode("utf-8")
    glossary = "术语表/弗洛伊德全集术语表.html"
    targets = ("CONTRIBUTING.md", "知识库/README.md", glossary) if path == "README.md" else (glossary,)
    for target in targets:
        relative = target if path == "README.md" else Path(target).name
        url = f"https://github.com/kotoba-rin/Freud-Chinese-Translation-Project/blob/{commit}/{quote(target)}"
        text = re.sub(r"\]\(" + re.escape(relative) + r"(?=[#)])", f"]({url}", text)
    return text.encode("utf-8")


def write_content(source: Path, entries: list[tuple[str, str | bytes]], stage: Path,
                  freud_revision: str | None = None) -> tuple[list[dict], list[dict], dict]:
    records = []
    knowledge_entries = []
    freud_titles = {}
    total = 0
    reader = GitBlobReader(source)
    try:
        with zipfile.ZipFile(stage / "project.zip", "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for path, object_id in entries:
                content = object_id if isinstance(object_id, bytes) else reader.read(object_id)
                if freud_revision:
                    content = freud_links(path, content, freud_revision)
                    if "/translation/" in path:
                        content = freud_translation(path, content, freud_titles)
                if path == BACKLINK_PATH:
                    index = json.loads(content)
                    if not isinstance(index, dict) or index.get("version") != 1 or not isinstance(index.get("backlinks"), dict):
                        raise ValueError("Invalid Freud backlink index")
                entry = knowledge_entry(path, content)
                if freud_revision and path.startswith("知识库/") and entry is None:
                    continue
                total += len(content)
                if total > MAX_TOTAL_BYTES:
                    raise ValueError("Public library exceeds the client unpacked-size limit")
                target = stage / "files" / path
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(content)
                info = zipfile.ZipInfo(path, date_time=(1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                info.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(info, content, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
                records.append({"path": path, "size": len(content), "sha256": sha256(content)})
                if entry is not None:
                    knowledge_entries.append(entry)
    except BaseException:
        reader.close(abort=True)
        raise
    else:
        reader.close()
    if (stage / "project.zip").stat().st_size > MAX_ARCHIVE_BYTES:
        raise ValueError("Public ZIP exceeds the client compressed-size limit")
    return records, knowledge_entries, freud_titles


def validate_existing_release(existing: Path, stage: Path, expected: dict) -> dict:
    if existing.is_symlink() or not existing.is_dir():
        raise ValueError("Existing immutable release is not a regular directory")
    metadata_path = existing / "release.json"
    if metadata_path.is_symlink():
        raise ValueError("Existing immutable release metadata cannot be a symlink")
    try:
        previous = json.loads(metadata_path.read_bytes())
    except (OSError, ValueError) as error:
        raise ValueError("Existing immutable release metadata is missing or invalid") from error
    comparable = {key: value for key, value in previous.items() if key != "published_at"}
    if comparable != {key: value for key, value in expected.items() if key != "published_at"}:
        raise ValueError("Refusing to change an immutable release; choose a new version")
    wanted = {str(path.relative_to(stage)) for path in stage.rglob("*") if path.is_file()}
    actual = set()
    for path in existing.rglob("*"):
        if path.is_symlink():
            raise ValueError("Existing immutable release contains a symlink")
        if path.is_file() and path != metadata_path:
            actual.add(str(path.relative_to(existing)))
    if actual != wanted:
        raise ValueError("Existing immutable release has a different file set")
    for relative in wanted:
        if file_hash(existing / relative) != file_hash(stage / relative):
            raise ValueError(f"Existing immutable release content differs: {relative}")
    return previous


def atomic_json(path: Path, value: dict):
    descriptor, temporary = tempfile.mkstemp(prefix=".latest-", suffix=".json", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as file:
            os.fchmod(file.fileno(), 0o644)
            file.write(json_bytes(value))
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def make_public_readable(directory: Path):
    directory.chmod(0o755)
    for path in directory.rglob("*"):
        path.chmod(0o755 if path.is_dir() else 0o644)


def build_snapshot(source: Path, output: Path, base_url: str | None, revision: str = "HEAD", version: str | None = None,
                   collection: str = "lacan", *, lacan_root: Path | None = None, lacan_revision: str | None = None,
                   index_tools: Path | None = None, index_only: bool = False) -> dict:
    source = source.resolve()
    if not index_only:
        base_url = validate_base_url(base_url or "")
    if version is not None and not VERSION_RE.fullmatch(version):
        raise ValueError("--version must be a portable single path component")
    commit, entries = committed_entries(source, revision, collection)
    with_indexes = index_only or any(arg is not None for arg in (lacan_root, lacan_revision, index_tools))
    if with_indexes:
        if collection != "freud" or revision != commit:
            raise ValueError("Index generation requires --collection freud and the exact Freud commit")
        check_index_output(output, source, lacan_root)
        indexes = freud_indexes(source, entries, revision, lacan_root, lacan_revision, index_tools)
        if index_only:
            if any((output / name).parent.is_symlink() or (output / name).is_symlink() for name in indexes):
                raise ValueError("Index output must not use symlinks")
            output.mkdir(mode=0o700, parents=True, exist_ok=True)
            for name, data in indexes.items():
                target = output / name
                target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                atomic_json(target, data)
            backlinks = indexes[BACKLINK_PATH]["backlinks"]
            return {"source_revision": commit, "lacan_revision": lacan_revision, "works": len(indexes[WORKS_PATH]),
                    "targets": len(backlinks), "links": sum(map(len, backlinks.values())),
                    "backlinks_sha256": sha256(json_bytes(indexes[BACKLINK_PATH]))}
        # Replace an obsolete committed index, or add it if no copy exists.
        entries = sorted({**dict(entries), BACKLINK_PATH: json_bytes(indexes[BACKLINK_PATH])}.items())
        if len(entries) > MAX_FILES:
            raise ValueError("Public library exceeds the client file-count limit")
    output.mkdir(parents=True, exist_ok=True)
    releases = output / "releases"
    if releases.is_symlink():
        raise ValueError("The releases directory cannot be a symlink")
    releases.mkdir(exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=".snapshot-", dir=output))
    try:
        records, knowledge_entries, freud_titles = write_content(source, entries, stage, commit if collection == "freud" else None)
        extras = {"collection": "freud", "freud_titles": freud_titles} if collection == "freud" else {}
        if with_indexes:
            extras["lacan_revision"] = lacan_revision
        content_digest = sha256(json_bytes({
            "generator": SNAPSHOT_GENERATOR, "files": records, "knowledge_entries": knowledge_entries, **extras,
        }))
        version = version or f"r-{commit[:12]}-{content_digest[:12]}"
        release_url = f"{base_url}/{version}"
        files = [{**record, "url": f"{release_url}/files/{quote(record['path'], safe='/')}"} for record in records]
        manifest = {"schema_version": 1, "version": version, "snapshot_generator": SNAPSHOT_GENERATOR,
                    "files": files, "knowledge_entries": knowledge_entries, **extras}
        manifest_bytes = json_bytes(manifest)
        (stage / "manifest.json").write_bytes(manifest_bytes)
        archive = stage / "project.zip"
        latest = {
            "schema_version": 1, "version": version, "source_revision": commit,
            "published_at": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
            "manifest_url": f"{release_url}/manifest.json", "manifest_sha256": sha256(manifest_bytes),
            "archive_url": f"{release_url}/project.zip", "archive_sha256": file_hash(archive),
            "archive_size": archive.stat().st_size, "file_count": len(files),
        }
        destination = releases / version
        if destination.exists() or destination.is_symlink():
            latest = validate_existing_release(destination, stage, latest)
            make_public_readable(destination)
        else:
            (stage / "release.json").write_bytes(json_bytes(latest))
            make_public_readable(stage)
            try:
                os.rename(stage, destination)
            except FileExistsError:
                (stage / "release.json").unlink()
                latest = validate_existing_release(destination, stage, latest)
                make_public_readable(destination)
        atomic_json(output / "latest.json", latest)
        return latest
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def add_index_arguments(parser):
    parser.add_argument("--lacan-root", type=Path, help="Lacan source repository for regenerating the backlink index")
    parser.add_argument("--lacan-revision", help="Full Lacan source commit, before reading-edition stripping")
    parser.add_argument("--index-tools", type=Path, help="Trusted check_freud_links.py, build_from_texts.py and lacan.py directory")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--base-url", help="HTTPS URL of the public releases directory (except --index-only)")
    parser.add_argument("--revision", default="HEAD")
    parser.add_argument("--collection", choices=("lacan", "freud"), default="lacan")
    parser.add_argument("--version", help="Optional immutable version override")
    add_index_arguments(parser)
    parser.add_argument("--index-only", action="store_true", help="Write both indexes only, for isolated mdBook builds")
    args = parser.parse_args()
    try:
        result = build_snapshot(args.source_root, args.output_dir, args.base_url, args.revision, args.version, args.collection,
                                lacan_root=args.lacan_root, lacan_revision=args.lacan_revision, index_tools=args.index_tools,
                                index_only=args.index_only)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Snapshot build failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
