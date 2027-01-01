const assert = require("node:assert/strict");
const { vaultFolders } = require("./vault-folders");
const { ProjectSyncEngine, DEFAULT_FREUD_ENDPOINT, DEFAULT_PROJECT_ENDPOINT, sha256, validateContentPath } = require("../src/project-sync");
const { backupPathFor } = require("../src/project-sync/transactions");
const { INDEX_PATH } = require("../src/freud-reading");

const slug = "01_GW-I_1892-1899";
const supplement = "19_GW-Nachtragsband_1885-1938";
const original = "texts/" + slug + "/original/01-Hypnose.md";
const translation = original.replace("/original/", "/translation/");
const preface = "appendices/GW-01-Vorwort-der-Herausgeber.md";
const bibliography = "appendices/bibliography/GW-01-Bibliographische-Anmerkung.md";
const supplementPath = "supplement/" + supplement + "/translation/01-Bericht-über-die-Studienreise.md";
const supplementOriginal = supplementPath.replace("/translation/", "/original/");
const glossary = "supplement/" + supplement + "/glossary.md";
const image = "assets/full/01-001.png";
const card = "知识库/催眠.md";
const lacan = "texts/s1-test/original/Leçon-01.md";
const titles = {
  [translation]: "催眠治愈一例",
  [preface.replace("/GW-", "/translation/GW-")]: "第 I 卷编者序",
  [bibliography.replace("/GW-", "/translation/GW-")]: "第 I 卷书目附记",
  [supplementPath]: "游学报告",
};
const content = {
  [supplementOriginal]: "# Bericht\n<!-- text-status: original-unverified -->\n<!-- id: freud-nb-01-0001 -->\nBericht",
  [supplementPath]: "# 游学报告",
  [original]: "Hypnose ![图](../../../assets/full/01-001.png)",
  [translation]: "# 催眠治愈一例",
  [glossary]: "# 补遗卷",
  ["texts/" + slug + "/glossary.md"]: "# 第一卷",
  [preface]: "Vorwort", [preface.replace("/GW-", "/translation/GW-")]: "# 第 I 卷编者序",
  [bibliography]: "Anmerkung", [bibliography.replace("/GW-", "/translation/GW-")]: "# 第 I 卷书目附记",
  [image]: "figure", [card]: "# 催眠",
  [INDEX_PATH]: JSON.stringify({ version: 1, backlinks: {} }),
};
const json = (value) => Buffer.from(JSON.stringify(value));

function release(contents = content, metadata = { collection: "freud", freud_titles: titles }, version = "v1") {
  const urls = new Map();
  const files = Object.entries(contents).map(([path, text]) => {
    const url = "https://kotoba-rin.com/files/" + path.split("/").map(encodeURIComponent).join("/");
    const bytes = Buffer.from(text);
    urls.set(url, bytes);
    return { path, url, size: bytes.length, sha256: sha256(bytes) };
  });
  const manifest = json({ schema_version: 1, version, files, ...metadata });
  const manifest_url = "https://kotoba-rin.com/manifest.json";
  urls.set(manifest_url, manifest);
  const latest = json({ schema_version: 1, version, manifest_url, manifest_sha256: sha256(manifest), file_count: files.length });
  urls.set(DEFAULT_FREUD_ENDPOINT, latest);
  urls.set(DEFAULT_PROJECT_ENDPOINT, latest);
  const requests = [];
  return { requests, transport: async (url) => {
    requests.push(url);
    assert(urls.has(url), url);
    return urls.get(url);
  } };
}

const vault = () => {
  const files = new Map();
  return { files,
    read: (path) => files.get(path),
    write: (path, bytes) => files.set(path, Buffer.from(bytes)),
    remove: (path) => files.delete(path),
    text: (path) => files.get(path)?.toString("utf8"),
  };
};
const create = (storage, remote, options = {}) => new ProjectSyncEngine({
  storage, transport: remote.transport, collection: "freud", ...options,
});

async function run() {
  const storage = vault();
  const remote = release();
  const engine = create(storage, remote);
  const old = create(storage, release({ [lacan]: "Lacan", [lacan.replace("/original/", "/translation/")]: "拉康" }, {}), { collection: "lacan" });
  await old.getCatalog();
  await old.syncLesson(lacan);
  const oldState = storage.text(old.stateDir + "/state.json");
  const catalog = await engine.getCatalog();
  assert.equal(catalog.collection, "freud");
  assert.equal(catalog.lessonCount, 4);
  assert.equal(catalog.knowledgeEntries.length, 1);
  assert.equal(remote.requests.length, 2);
  assert(!storage.files.has(INDEX_PATH));
  assert.deepEqual(catalog.seminars.map(({ rootPath }) => rootPath), ["texts/" + slug, "supplement/" + supplement]);
  assert.deepEqual(catalog.seminars[0].lessons.map(({ key }) => key), [preface, original, bibliography]);
  assert.equal(catalog.seminars[0].lessons[1].title, "01 · 催眠治愈一例");
  const supplementEntry = catalog.seminars[1].lessons[0];
  assert.equal(supplementEntry.key, supplementOriginal);
  assert.equal(supplementEntry.originalPath, supplementOriginal);
  assert.equal(supplementEntry.translationPath, supplementPath);
  assert.deepEqual(await create(storage, remote).readCachedCatalog(), catalog);
  assert.equal((await old.readCachedCatalog()).lessonCount, 1);
  assert.equal((await engine.initializeSeminar(supplement)).downloadedFiles, 1);
  assert.equal(storage.text(glossary), content[glossary]);
  assert(!storage.files.has(supplementPath) && !storage.files.has(supplementOriginal));
  assert.deepEqual((await engine.syncLesson(supplementOriginal)).scopePaths, [supplementOriginal, supplementPath]);
  assert.equal(storage.text(supplementOriginal), content[supplementOriginal]);
  assert.equal((await engine.syncLesson(supplementPath)).downloadedFiles, 0);
  for (const key of [preface, bibliography]) {
    assert.deepEqual((await engine.syncLesson(key)).scopePaths, [key, key.replace("/GW-", "/translation/GW-")]);
  }
  assert.deepEqual((await engine.syncLesson(original)).scopePaths, [original, translation, image]);
  assert.equal(storage.text(image), "figure");
  assert.equal((await engine.syncKnowledgeEntry(card)).added, 1);
  assert.equal((await engine.getKnowledgeEntryStatuses(catalog))[card].status, "synced");
  assert.equal((await engine.syncFiles([INDEX_PATH])).added, 1);
  assert.equal(storage.text(old.stateDir + "/state.json"), oldState);
  assert.equal(storage.text(lacan), "Lacan");
  const statePath = engine.stateDir + "/state.json";
  const baseline = storage.text(statePath);
  const republished = create(storage, release({ ...content, [translation]: "同一版本的另一份译文" }));
  const withoutCard = { ...content };
  delete withoutCard[card];
  await assert.rejects(republished.getCatalog(), /同一文库版本/);
  await assert.rejects(republished.syncAllKnowledgeEntries(), /同一文库版本/);
  await assert.rejects(create(storage, release(withoutCard)).syncKnowledgeEntry(card), /同一文库版本/);
  assert.deepEqual(await engine.readCachedCatalog(), catalog);
  assert.equal(storage.text(statePath), baseline);
  const updated = create(storage, release({ ...content, [translation]: "新译文" }, undefined, "v2"));
  storage.write(image, "本地图版");
  assert.equal((await updated.syncLesson(original)).skippedFiles.length, 3);
  assert.equal(storage.text(translation), content[translation]);
  storage.write(supplementPath, "私人校订");
  const offline = create(storage, { transport: async () => assert.fail("a modified text should skip both the release check and backlinks") });
  const skippedSupplement = await offline.syncLesson(supplementPath, { currentCatalog: catalog, includeBacklinks: true });
  assert.deepEqual(skippedSupplement.skippedFiles, [
    { path: supplementOriginal, triggerPath: supplementPath, reason: "paired_file_modified" },
    { path: supplementPath, reason: "local_modified" },
  ]);
  assert.equal(skippedSupplement.backlinksResult, undefined);
  storage.write(original, "校订后的原文");
  const skippedPair = await offline.syncLesson(original, { currentCatalog: catalog, includeBacklinks: true });
  assert.deepEqual(skippedPair.skippedFiles, [
    { path: original, reason: "local_modified" },
    { path: translation, triggerPath: original, reason: "paired_file_modified" },
  ]);
  assert.equal(storage.text(translation), content[translation]);
  assert.equal(storage.text(original), "校订后的原文");
  assert.deepEqual((await updated.syncLesson(supplementPath)).skippedFiles, skippedSupplement.skippedFiles);
  assert.equal(storage.text(supplementPath), "私人校订");
  storage.write(INDEX_PATH, "本地另有索引");
  assert.equal((await updated.syncFiles([INDEX_PATH])).skippedFiles[0].reason, "local_modified");
  assert.equal(storage.text(statePath), baseline);
  const withLocalIndex = await updated.syncLesson(preface, { includeBacklinks: true });
  assert.equal(withLocalIndex.skippedFiles.length, 0);
  assert.equal(withLocalIndex.backlinksResult.skippedFiles[0].reason, "local_modified");
  assert.equal(withLocalIndex.catalog.version, "v2");
  assert.equal(storage.text(INDEX_PATH), "本地另有索引");

  for (const path of [lacan, "references/private.json", "references/../lacan.json", ".obsidian/config.json",
    supplementOriginal.replace("/original/", "/original/notes/"), supplementOriginal.replace(".md", ".pdf"),
    supplementOriginal.replace(supplement, supplement + "-other"), supplementOriginal.replace("/original/", "/notes/"),
    "sources/nb/01.pdf", "appendices/register/GW-01.md",
    "知识库/sub/card.md", "assets/gw/test.png", "assets/full/01-001.pdf"]) {
    assert.throws(() => validateContentPath(path, "freud"), /未授权|不安全/, path);
  }
  for (const path of [original, INDEX_PATH, supplementPath, supplementOriginal, preface, bibliography]) {
    assert.throws(() => validateContentPath(path), /未授权/);
  }
  await assert.rejects(create(storage, remote, { collection: "lacan" }).getCatalog(), /文库类型/);
  await assert.rejects(create(storage, release({ [lacan]: "Lacan" }, {})).getCatalog(), /文库类型/);
  await assert.rejects(create(storage, remote, { stateDir: old.stateDir }).syncLesson(original), /其他文库/);
  await assert.rejects(old.getKnowledgeEntryStatuses(catalog), /其他文库/);
  const incomplete = { ...content };
  delete incomplete[translation];
  await assert.rejects(create(storage, release(incomplete)).getCatalog(), /成对/);
  const orphan = { ...content };
  delete orphan[supplementPath];
  await assert.rejects(create(storage, release(orphan)).getCatalog(), /成对/);
  const partial = { ...content, [supplementPath.replace("01-", "03-")]: "无配对" };
  await assert.rejects(create(storage, release(partial)).getCatalog(), /成对/);
  for (const freud_titles of [[], {}, { ...titles, [translation]: "x".repeat(301) }, { ...titles, [lacan]: "Lacan" }]) {
    await assert.rejects(create(storage, release(content, { collection: "freud", freud_titles })).getCatalog(), /篇名/);
  }
  assert.deepEqual(await engine.readCachedCatalog(), withLocalIndex.catalog, "invalid refresh preserves the last usable catalog");
  assert.equal((await old.readCachedCatalog()).collection, "lacan");

  const withIndex = vault();
  const indexed = release();
  const fetched = await create(withIndex, indexed).syncLesson(supplementPath, { includeBacklinks: true });
  assert.equal(fetched.added, 2);
  assert.equal(fetched.backlinksResult.added, 1);
  assert.equal(indexed.requests.length, 5, "share one version and one manifest between both texts and index");
  const interrupted = vault();
  const stop = new AbortController();
  const cancelledIndex = await create(interrupted, release(), { onProgress: ({ phase }) => {
    if (phase === "complete") stop.abort();
  } }).syncLesson(preface, { includeBacklinks: true, signal: stop.signal });
  assert.equal(cancelledIndex.added, 2);
  assert(!cancelledIndex.backlinksError && !cancelledIndex.backlinksResult && !interrupted.files.has(INDEX_PATH));

  const clean = vault();
  const bad = create(clean, release({ ...content, [INDEX_PATH]: "{}" }));
  await assert.rejects(bad.syncFiles([INDEX_PATH]), /索引/);
  const indexError = await bad.syncLesson(preface, { includeBacklinks: true });
  assert.match(indexError.backlinksError, /索引/);
  assert.equal(clean.text(preface), content[preface]);
  assert(!clean.files.has(INDEX_PATH));
  assert(!clean.files.has(engine.stateDir + "/journal.json"));
  clean.files.clear();
  const controller = new AbortController();
  const cancel = create(clean, remote, { onProgress: ({ phase, completed }) => {
    if (phase === "applying" && completed === 1) controller.abort();
  } });
  await assert.rejects(cancel.syncLesson(original, { signal: controller.signal }), { name: "AbortError" });
  assert(!clean.files.has(original) && !clean.files.has(translation));
  const retry = create(clean, remote);
  assert.equal((await retry.syncLesson(original)).added, 3);
  const before = await retry.readSyncState();
  const id = "test-journal";
  const journalPath = retry.stateDir + "/journal.json";
  clean.write(supplementPath, "interrupted");
  clean.write(journalPath, json({ schema_version: 1, id, previous_state: before,
    entries: [{ path: supplementPath, beforeHash: null, afterHash: sha256(Buffer.from("interrupted")),
      backupPath: backupPathFor(retry.stateDir, id, supplementPath) }] }));
  await assert.rejects(create(clean, remote, { collection: "lacan", stateDir: retry.stateDir }).cleanupLegacyBaseCache(), /其他文库/);
  assert(clean.files.has(supplementPath));
  await retry.cleanupLegacyBaseCache();
  assert(!clean.files.has(supplementPath) && !clean.files.has(journalPath));
  assert.deepEqual(await retry.readSyncState(), before);
  console.log("Freud catalog, pair and supplement sync, attachments, index, collection isolation, cancellation and recovery passed");
}

async function upgradeSupplement() {
  const legacy = { ...content };
  delete legacy[supplementOriginal];
  for (const changed of [null, supplementPath, supplementOriginal]) {
    const storage = vault();
    const previous = create(storage, release(legacy, undefined, "legacy"));
    await previous.syncLesson(supplementPath);
    const upgrade = create(storage, release({ ...content, [supplementPath]: "新译稿" }));
    const currentCatalog = await upgrade.readCachedCatalog();
    const oldEntry = currentCatalog.seminars[1].lessons[0];
    assert.equal(oldEntry.originalPath, null);
    assert.equal(oldEntry.key, supplementPath);
    if (changed) storage.write(changed, "手校稿");
    const result = await upgrade.syncLesson(oldEntry.key, { currentCatalog });
    if (changed) {
      assert(result.skippedFiles.some(file => file.path === changed));
      assert.equal(storage.text(changed), "手校稿");
      if (changed === supplementPath) assert(!storage.files.has(supplementOriginal));
      else assert.equal(storage.text(supplementPath), content[supplementPath]);
    } else {
      assert.equal(result.added, 1);
      assert.equal(result.updated, 1);
      assert.equal(storage.text(supplementPath), "新译稿");
      assert.equal(storage.text(supplementOriginal), content[supplementOriginal]);
      assert.equal((await upgrade.readCachedCatalog()).seminars[1].lessons[0].key, supplementOriginal);
    }
  }
}

async function localVolumes() {
  const { COLLECTIONS } = require("../src/library-config");
  const { findFreudLesson, findFreudPath } = require("../src/freud-reading");
  const localSupplement = supplementOriginal.replace(/^supplement/, "texts");
  const localPreface = "texts/" + slug + "/original/" + preface.split("/").at(-1);
  const localBibliography = "texts/" + slug + "/original/" + bibliography.split("/").at(-1);
  const storage = vault();
  const previous = create(storage, release());
  await previous.syncLesson(supplementOriginal);
  await previous.syncLesson(preface);
  const engine = create(storage, release(), { project: COLLECTIONS.freud });
  const catalog = await engine.readCachedCatalog();
  assert.equal(catalog.lessonCount, 4);
  assert(catalog.seminars.every(volume => volume.rootPath === "texts/" + volume.slug));
  assert.equal(findFreudLesson(catalog, "freud-nb-01-0001").key, localSupplement);
  assert.equal(findFreudLesson(catalog, "gw-ed-01-0001").key, localPreface);
  assert.equal(findFreudLesson(catalog, "gw-bib-01-0001").key, localBibliography);
  const before = await engine.readSyncState();
  storage.write(supplementPath, "保留在旧目录的笔记");
  const offline = create(storage, { transport: async () => assert.fail("no request before checking old files") },
    { project: COLLECTIONS.freud });
  const skip = await offline.syncLesson(localSupplement, { currentCatalog: catalog });
  assert(skip.skippedFiles.some(file => file.path === supplementPath && file.reason === "local_modified"));
  assert.deepEqual(await engine.readSyncState(), before);
  assert(!storage.files.has(localSupplement));
  storage.write(supplementPath, content[supplementPath]);
  for (const path of [localSupplement, localPreface, localBibliography]) {
    const result = await engine.syncLesson(path, { currentCatalog: catalog });
    assert.equal(result.added, 2);
    assert(result.scopePaths.every(file => file.startsWith("texts/")));
  }
  assert.equal(storage.text(localSupplement), content[supplementOriginal]);
  assert.equal(storage.text(localPreface), content[preface]);
  assert.equal(storage.text(localBibliography), content[bibliography]);
  assert.equal(storage.text(preface), content[preface], "old downloads are never deleted");
  assert.equal(storage.text(supplementPath), content[supplementPath]);
  assert.deepEqual(await engine.readCachedCatalog(), catalog);
  const reader = vaultFolders(() => storage.files.keys());
  assert.equal(findFreudPath(reader, "gw-ed-01-0001", "original"), localPreface);
  assert.equal(findFreudPath(reader, "gw-bib-01-0001", "original"), localBibliography);
  assert.equal(findFreudPath(reader, "freud-nb-01-0001", "original"), localSupplement);
  assert.equal((await engine.initializeSeminar(supplement)).added, 1);
  assert.equal(storage.text(glossary.replace(/^supplement/, "texts")), content[glossary]);
  const corrupt = create(vault(), release({ ...content, [localPreface]: "collision" }), { project: COLLECTIONS.freud });
  await assert.rejects(corrupt.getCatalog(), /冲突/);
}

localVolumes().then(upgradeSupplement).then(run).catch((error) => { console.error(error); process.exitCode = 1; });
