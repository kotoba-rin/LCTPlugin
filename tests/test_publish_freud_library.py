"""Exercise the Git-to-WordPress publisher without touching the live site."""

import hashlib
import importlib.util
import io
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
from urllib.parse import unquote


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "publish-freud-library.py"
SPEC = importlib.util.spec_from_file_location("publish_freud_library_test", SCRIPT)
PUBLISHER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PUBLISHER)
SITE = "https://library.example.invalid"
PUBLIC = SITE + "/fctp-library/"
API = SITE + "/wp-json/lctp/v1/freud"
ORIGINAL = "texts/01_GW-I_1892-1899/original/01-Über.md"
TRANSLATION = ORIGINAL.replace("/original/", "/translation/")
SUPPLEMENT = "supplement/19_GW-Nachtragsband_1885-1938/original/07-Hysterie.md"
LESSON = "texts/s1-test/translation/Leçon-01.md"

# Isolated equivalents of the two source projects' tool interfaces. The test
# deliberately does not import or execute any code from the fixture repositories.
CHECKER = """
import json
from build_from_texts import ROOT

def check(freud, book, sources_only, write_backlinks):
    assert sources_only and write_backlinks
    source = next((ROOT / 'texts').glob('s*/translation/*.md'))
    target = next((freud / 'texts').glob('*/translation/*.md'))
    paragraph, text = source.read_text().splitlines()
    if paragraph not in target.read_text():
        raise ValueError('Unknown Freud paragraph')
    row = {'id': 's1-01-0001', 'path': source.relative_to(ROOT).as_posix(), 'topic': text, 'label': '第1课'}
    index = {'version': 1, 'backlinks': {paragraph: [row]}}
    (freud / 'references').mkdir()
    (freud / 'references/lacan.json').write_text(json.dumps(index))
    works = {paragraph.rsplit('-', 1)[0]: target.relative_to(freud).as_posix()}
    (ROOT / 'scripts/freud_works.json').write_text(json.dumps(works))
"""
READER = """
import json
def read_lacan(path):
    data = json.loads(path.read_bytes())
    if 'invalid topic' in str(data):
        raise ValueError('Invalid Lacan reference')
    return data['backlinks']
"""


class FreudPublicationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        self.source = root / "source"
        self.output = root / "fctp-library"
        self.latest = self.output / "latest.json"
        self.source.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "Freud publication test")
        self.git("config", "user.email", "test@example.invalid")
        self.write(ORIGINAL, "# Über\n")
        self.write(TRANSLATION, "# 初版\n")
        self.write(SUPPLEMENT, "# Hysterie\n")
        self.write(SUPPLEMENT.replace("/original/", "/translation/"), "# 癔症\n")
        for path in ("appendices/GW-01-Vorwort-der-Herausgeber.md",
                     "appendices/bibliography/GW-01-Bibliographische-Anmerkung.md"):
            self.write(path, "# Anhang\n")
            self.write(path.replace("/GW-", "/translation/GW-"), "# 附录\n")
        self.write("assets/gw/01-532.png", "image fixture")
        self.write("知识库/梦.md", "---\ntype: knowledge-card\ntitle: 梦\ntags: [GW/I]\n---\n知识卡\n")
        self.write("references/lacan.json", '{"version":1,"backlinks":{}}')
        self.revision = self.commit()
        self.requests = []
        self.intercept = lambda url, data: data
        mock = patch.object(PUBLISHER, "urlopen", side_effect=self.serve)
        mock.start()
        self.addCleanup(mock.stop)

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.source), *args]).decode().strip()

    def write(self, path, contents):
        target = self.source / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(contents, encoding="utf-8")

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-qm", "Fixture")
        return self.git("rev-parse", "HEAD")

    def serve(self, request, timeout):
        # Simulate static assets and the live API by reading actual published
        # bytes at request time. Keep fetch() and its hash checks in the test.
        url = request.full_url
        self.requests.append(url)
        self.assertEqual(request.get_method(), "GET")
        if url == API:
            data = self.latest.read_bytes()
        else:
            self.assertTrue(url.startswith(PUBLIC + "releases/"), url)
            data = (self.output / unquote(url[len(PUBLIC):])).read_bytes()
        response = io.BytesIO(self.intercept(url, data))
        response.status = 200
        response.geturl = lambda: url
        return response

    def publish(self):
        return PUBLISHER.publish(self.source, self.output, self.revision, SITE)

    def prepare_index_inputs(self):
        lacan = self.source.parent / "lacan"
        tools = self.source.parent / "trusted"
        tools.mkdir()
        (tools / "build_from_texts.py").write_text("from pathlib import Path\nROOT = Path(__file__).resolve().parents[1]\n")
        (tools / "check_freud_links.py").write_text(CHECKER)
        (tools / "lacan.py").write_text(READER)
        # Commit a stale index and untrusted tools. A build must ignore both.
        self.write(TRANSLATION, "# 译文\n<!-- id: freud-01-01-0001 -->\n")
        self.write("references/lacan.json", "stale")
        self.write(".github/scripts/lacan.py", "raise RuntimeError('repository code executed')")
        self.write("scripts/check_freud_links.py", "raise RuntimeError('repository code executed')")
        self.write("scripts/build_from_texts.py", "raise RuntimeError('repository code executed')")
        self.revision = self.commit()
        subprocess.check_call(["git", "clone", "-q", str(self.source), str(lacan)])
        (lacan / LESSON).parent.mkdir(parents=True)
        (lacan / LESSON).write_text("freud-01-01-0001\n本课引文")
        self.write(TRANSLATION, "# 本地改写且删除段号")
        return dict(lacan_root=lacan, lacan_revision=self.commit_lesson(lacan), index_tools=tools)

    def commit_lesson(self, root):
        subprocess.check_call(["git", "-C", str(root), "add", LESSON])
        subprocess.check_call(["git", "-C", str(root), "-c", "user.email=test@example.invalid",
                               "-c", "user.name=Fixture", "commit", "-qm", "Update lesson"])
        return subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"]).decode().strip()

    def test_generated_indexes_use_only_pinned_blobs_and_match_the_standalone_cli(self):
        kwargs = self.prepare_index_inputs()
        lacan = kwargs["lacan_root"]
        (lacan / LESSON).write_text("freud-01-01-0001\n未提交的改动")
        first = PUBLISHER.publish(self.source, self.output, self.revision, SITE, **kwargs)
        self.assertEqual(PUBLISHER.publish(self.source, self.output, self.revision, SITE, **kwargs), first)
        released = self.output / "releases" / first["version"]
        manifest = json.loads((released / "manifest.json").read_bytes())
        self.assertEqual(first["lacan_revision"], manifest["lacan_revision"])
        entry = next(row for row in manifest["files"] if row["path"] == "references/lacan.json")
        index = (released / "files/references/lacan.json").read_bytes()
        self.assertEqual(entry["sha256"], hashlib.sha256(index).hexdigest())
        self.assertEqual(json.loads(index)["backlinks"]["freud-01-01-0001"][0]["topic"], "本课引文")
        with zipfile.ZipFile(released / "project.zip") as archive:
            self.assertEqual(archive.read(entry["path"]), index)
            self.assertNotIn("scripts/freud_works.json", archive.namelist())
        private = self.source.parent / "private"
        result = subprocess.check_output([
            sys.executable, "-I", "-B", str(SCRIPT.with_name("build-project-snapshot.py")), "--index-only",
            "--collection", "freud", "--output-dir", str(private), "--source-root", str(self.source),
            "--revision", self.revision, "--lacan-root", str(lacan), "--lacan-revision", kwargs["lacan_revision"],
            "--index-tools", str(kwargs["index_tools"]),
        ])
        self.assertEqual(json.loads(result)["backlinks_sha256"], entry["sha256"])
        self.assertEqual((private / entry["path"]).read_bytes(), index)
        self.assertEqual(json.loads((private / "scripts/freud_works.json").read_bytes()), {"freud-01-01": TRANSLATION})
        self.assertFalse((private / "latest.json").exists())
        self.assertEqual((self.source / entry["path"]).read_bytes(), b"stale")
        self.assertEqual((self.source / TRANSLATION).read_text(), "# 本地改写且删除段号")
        self.assertIn("未提交的改动", (lacan / LESSON).read_text())
        self.assertFalse((lacan / "scripts/freud_works.json").exists())
        # A Lacan-only change must produce a different immutable Freud release.
        kwargs["lacan_revision"] = self.commit_lesson(lacan)
        updated = PUBLISHER.publish(self.source, self.output, self.revision, SITE, **kwargs)
        self.assertNotEqual(first["version"], updated["version"])
        self.assertEqual(first["source_revision"], updated["source_revision"])
        self.assertEqual((released / "files/references/lacan.json").read_bytes(), index)
        self.assertNotEqual((self.output / "releases" / updated["version"] / "files/references/lacan.json").read_bytes(), index)

    def test_index_validation_failure_or_unsafe_sources_never_publish(self):
        kwargs = self.prepare_index_inputs()
        lacan = kwargs["lacan_root"]
        PUBLISHER.publish(self.source, self.output, self.revision, SITE, **kwargs)
        before = self.latest.read_bytes()
        self.requests.clear()
        for changes in ({"lacan_revision": "HEAD"}, {"lacan_root": None}, {"index_tools": lacan / "scripts"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                PUBLISHER.publish(self.source, self.output, self.revision, SITE, **{**kwargs, **changes})
        with self.assertRaisesRegex(ValueError, "outside both source trees"):
            PUBLISHER.publish(self.source, lacan / "out", self.revision, SITE, **kwargs)
        self.assertFalse((lacan / "out").exists())
        for data, failure in (("missing\n标题", "Unknown Freud paragraph"), ("freud-01-01-0001\ninvalid topic", "Invalid Lacan reference")):
            (lacan / LESSON).write_text(data)
            kwargs["lacan_revision"] = self.commit_lesson(lacan)
            with self.assertRaisesRegex(ValueError, failure):
                PUBLISHER.publish(self.source, self.output, self.revision, SITE, **kwargs)
        self.assertEqual(self.latest.read_bytes(), before)
        self.assertEqual(self.requests, [])

    def publish_then_edit(self):
        self.publish()
        before = self.latest.read_bytes()
        self.requests.clear()
        self.write(TRANSLATION, "# 新版\n")
        self.revision = self.commit()
        return before

    def test_pinned_revision_and_repeated_publication_reverify_the_same_release(self):
        self.write(TRANSLATION, "# 工作区私稿\n")
        first = self.publish()
        before = self.latest.read_bytes()
        released = self.output / "releases" / first["version"]
        self.assertEqual((released / "files" / TRANSLATION).read_text(), "# 初版\n")
        self.assertEqual(first["source_revision"], self.revision)
        self.assertTrue(first["verified"])
        self.assertEqual((first["works"], first["cards"]), (4, 1))
        self.assertEqual(len(first["checked"]), 9)
        self.assertIn(SUPPLEMENT, first["checked"])
        self.assertIn(SUPPLEMENT.replace("/original/", "/translation/"), first["checked"])
        self.assertIn("references/lacan.json", first["checked"])
        self.assertEqual(self.requests[0], first["manifest_url"])
        self.assertEqual(self.requests[-2:], [first["archive_url"], API])
        first_requests = self.requests.copy()
        self.requests.clear()
        self.assertEqual(self.publish(), first)
        self.assertEqual(self.requests, first_requests)
        self.assertEqual(self.latest.read_bytes(), before)
        self.assertEqual(list((self.output / "releases").iterdir()), [released])

    def test_corrupt_public_download_never_switches_latest(self):
        before = self.publish_then_edit()
        for suffix in ("/manifest.json", "/files/" + TRANSLATION, "/files/" + SUPPLEMENT, "/project.zip"):
            with self.subTest(suffix=suffix):
                self.intercept = lambda url, data: b"!" + data[1:] if unquote(url).endswith(suffix) else data
                with self.assertRaisesRegex(ValueError, "failed verification"):
                    self.publish()
                self.assertEqual(self.latest.read_bytes(), before)
                self.assertNotIn(API, self.requests)
        # A transient failure leaves a reusable, immutable release.
        self.intercept = lambda url, data: data
        self.assertEqual(self.publish()["source_revision"], self.revision)
        self.assertEqual(json.loads(self.latest.read_bytes())["source_revision"], self.revision)

    def test_wordpress_mismatch_rolls_back_to_old_release(self):
        before = self.publish_then_edit()

        def stale_api(url, data):
            if url == API:
                self.assertEqual(json.loads(data)["source_revision"], self.revision)
                return before
            self.assertEqual(self.latest.read_bytes(), before)
            return data

        self.intercept = stale_api
        with self.assertRaisesRegex(ValueError, "different version"):
            self.publish()
        self.assertEqual(self.latest.read_bytes(), before)

    def test_invalid_wordpress_response_on_first_publication_removes_latest(self):
        self.intercept = lambda url, data: b"not json" if url == API else data
        with self.assertRaises(json.JSONDecodeError):
            self.publish()
        self.assertFalse(self.latest.exists())

    def test_concurrent_publication_is_preserved_before_switch_and_during_rollback(self):
        before = self.publish_then_edit()
        winner = json.dumps({**json.loads(before), "version": "another-release"}).encode()
        for phase in ("/project.zip", "/wp-json/lctp/v1/freud"):
            with self.subTest(phase=phase):
                self.latest.write_bytes(before)

                def concurrent(url, data):
                    if url.endswith(phase):
                        self.latest.write_bytes(winner)
                    return winner if url == API else data

                self.intercept = concurrent
                with self.assertRaisesRegex(ValueError, "Another publisher|different version"):
                    self.publish()
                self.assertEqual(self.latest.read_bytes(), winner)

    def test_wrong_source_root_or_unpinned_revision_preserves_the_previous_catalog(self):
        before = self.publish_then_edit()
        with self.assertRaisesRegex(ValueError, "repository root"):
            PUBLISHER.publish(self.source / "texts", self.output, self.revision, SITE)
        with self.assertRaisesRegex(ValueError, "exact source commit"):
            PUBLISHER.publish(self.source, self.output, "HEAD", SITE)
        self.assertEqual(self.latest.read_bytes(), before)
        self.assertEqual(self.requests, [])

    def test_refuses_corrupted_existing_metadata(self):
        self.output.mkdir()
        for invalid in (b"{}", b"[]", b"null"):
            self.latest.write_bytes(invalid)
            with self.assertRaises(ValueError):
                self.publish()
            self.assertEqual(self.latest.read_bytes(), invalid)

    def test_refuses_another_librarys_publication_directory(self):
        self.output.mkdir()
        other = json.dumps({"manifest_url": SITE + "/lctp-library/releases/v1/manifest.json"}).encode()
        self.latest.write_bytes(other)
        with self.assertRaisesRegex(ValueError, "another library"):
            self.publish()
        self.assertEqual(self.latest.read_bytes(), other)
        self.assertEqual(self.requests, [])


if __name__ == "__main__":
    unittest.main()
