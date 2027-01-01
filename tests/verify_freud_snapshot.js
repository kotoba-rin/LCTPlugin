// Offline acceptance check against a complete output from build-project-snapshot.py.
// Usage: node tests/verify_freud_snapshot.js /path/to/snapshot-output
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { ProjectSyncEngine, validateContentPath } = require("../src/project-sync");
const { validateVersion } = require("../src/project-sync/validation");
const { readBilingualText, bilingualPaths } = require("../src/bilingual-text");
const { FREUD_ID, INDEX_PATH, readBacklinks, findFreudLesson } = require("../src/freud-reading");

async function verify(folder) {
  const latestBytes = fs.readFileSync(path.join(folder, "latest.json"));
  const latest = JSON.parse(latestBytes);
  const version = validateVersion(latest.version);
  const prefix = new URL(".", latest.manifest_url).href;
  const endpointUrl = new URL("/wp-json/lctp/v1/freud", prefix).href;
  const files = new Map();
  const storage = {
    read: (name) => files.get(name),
    write: (name, bytes) => files.set(name, bytes),
    remove: (name) => files.delete(name),
  };
  const transport = async (url) => {
    if (url === endpointUrl) return latestBytes;
    assert(url.startsWith(prefix), url);
    const name = decodeURIComponent(url.slice(prefix.length));
    if (!["manifest.json", "project.zip"].includes(name)) {
      assert(name.startsWith("files/"));
      validateContentPath(name.slice(6), "freud");
    }
    return fs.readFileSync(path.join(folder, "releases", version, name));
  };
  const engine = new ProjectSyncEngine({ storage, transport, collection: "freud", endpointUrl });
  const vault = {
    getAbstractFileByPath: (name) => files.has(name) ? { path: name, extension: "md" } : null,
    cachedRead: ({ path }) => Buffer.from(files.get(path)).toString("utf8"),
  };
  const catalog = await engine.getCatalog();
  assert.deepEqual(await engine.readCachedCatalog(), catalog);
  const languages = {}, paragraphLanguages = {};
  const ids = new Set();
  let supplementPairs = 0, supplementSegments = 0;
  for (const volume of catalog.seminars) {
    assert.equal((await engine.initializeSeminar(volume.slug)).added, 1);
    for (const lesson of volume.lessons) {
      const result = await engine.syncLesson(lesson.key, { includeBacklinks: true });
      assert.deepEqual(result.skippedFiles, []);
      assert.deepEqual(result.backlinksResult?.skippedFiles, [], result.backlinksError);
      assert(files.has(lesson.translationPath));
      assert(lesson.originalPath && files.has(lesson.originalPath), lesson.key);
      assert.equal(lesson.key, lesson.originalPath);
      const text = await readBilingualText(vault, bilingualPaths(lesson.key));
      assert(text?.isFreud, lesson.key);
      languages[text.originalLanguage] = (languages[text.originalLanguage] || 0) + 1;
      const { originals, translations } = text;
      // Check explicit declarations independently so an unknown language
      // cannot silently fall back to the chapter label in a future release.
      const lines = text.originalText.split(/\r?\n/);
      for (const block of originals) {
        const raw = lines.slice(block.startLine, block.endLine + 1).join("\n");
        const declared = /<!--\s*source-language:\s*([a-z]+)\s*-->/i.exec(raw)?.[1].toLowerCase();
        assert.equal(block.originalLanguage, declared, block.primaryId);
        if (declared) assert.ok(block.originalLabel, block.primaryId);
        const code = declared || text.originalLanguage;
        paragraphLanguages[code] = (paragraphLanguages[code] || 0) + 1;
      }
      if (lesson.key.startsWith("supplement/")) {
        supplementPairs++;
        supplementSegments += translations.length;
        assert.deepEqual(originals.map(block => block.primaryId), translations.map(block => block.primaryId), lesson.key);
        assert.match(text.originalText, /<!-- text-status: original-unverified -->/);
        assert.match(originals[0].witnessNote, /https?:\/\//);
        assert.equal(originals[0].witnessNote, translations[0].witnessNote, lesson.key);
      }
      for (const [from, to] of [[originals, translations], [translations, originals]]) {
        const targets = new Set(to.flatMap((block) => block.ids));
        for (const block of from) assert(block.ids.some((id) => targets.has(id)), lesson.key + "#" + block.primaryId);
      }
      assert(translations.length, lesson.key);
      for (const { ids: targets } of translations) {
        for (const id of targets) {
          if (!FREUD_ID.test(id)) continue; // Local HTML anchors also live on a block.
          assert(!ids.has(id), "Duplicate segment " + id);
          assert.equal(findFreudLesson(catalog, id)?.key, lesson.key, id);
          ids.add(id);
        }
      }
    }
  }
  assert(supplementPairs >= 64, "Incomplete Freud supplement");
  const backlinks = readBacklinks(vault.cachedRead({ path: INDEX_PATH }));
  for (const id of backlinks.keys()) assert(ids.has(id), "Unknown backlink target " + id);
  const knowledge = await engine.syncAllKnowledgeEntries();
  assert.equal(knowledge.completedEntries, catalog.knowledgeEntries.length);
  assert.equal(knowledge.skippedEntries, 0);
  const figures = catalog.files.filter((file) => /^assets\/(full|gw)\//.test(file.path));
  for (const file of figures) assert(files.has(file.path), "Unreferenced illustration " + file.path);
  files.clear();
  const full = await engine.sync();
  assert(full.usedArchive);
  assert.equal(full.added, catalog.files.length);
  console.log(JSON.stringify({ version, volumes: catalog.seminars.length, works: catalog.lessonCount, languages, paragraphLanguages,
    supplementPairs, supplementSegments, segments: ids.size, backlinks: backlinks.size, cards: knowledge.completedEntries, figures: figures.length, files: full.added }));
}

verify(process.argv[2]).catch((error) => { console.error(error); process.exitCode = 1; });
