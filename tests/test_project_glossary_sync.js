const assert = require("node:assert/strict");
const { ProjectSyncEngine, sha256, DEFAULT_PROJECT_ENDPOINT } = require("../src/project-sync/engine");
const { readCatalogCache } = require("../src/project-sync/catalog");
const { projectGlossaryPath } = require("../src/project-sync/validation");

const lacan = "术语表/研讨班与拉康选集完整术语表.csv";
const freud = "术语表/弗洛伊德全集术语表.csv";
const custom = "术语表/书信术语表.csv";
const backup = lacan.replace(".csv", "-备份.csv");
const volume = "texts/s8-le-transfert/glossary.md";
const original = "texts/01_GW-I_1892-1899/original/02-Charcot.md";
const translation = original.replace("/original/", "/translation/");
const csv = "原文,译文\r\ndésir,欲望\r\n";
const updated = csv + "amour,爱\r\n";
const json = value => Buffer.from(JSON.stringify(value));
const letters = { id: "letters", format: "paired", volumes: [], glossaryPath: custom };
const extras = { [volume]: "# 本卷", "知识库/术语表.csv": "知识卡", "术语表/旧版/词条.csv": "旧",
  [backup]: "备份", [freud]: "其他文库", "术语表/另一个项目.csv": "其他", "texts/s8-le-transfert/original/Leçon-01.md": "texte" };

function fixture(storage, data, version = "v1", project = { id: "lacan", volumes: [] }) {
  const collection = project.id;
  const endpointUrl = "https://library.example/" + collection;
  const resources = new Map();
  const files = Object.entries(data).map(([path, text]) => {
    const url = endpointUrl + "/file/" + encodeURIComponent(path);
    const bytes = Buffer.from(text);
    resources.set(url, bytes);
    return { path, size: bytes.length, sha256: sha256(bytes), url };
  });
  const manifest = json({ schema_version: 1, version, collection, files,
    ...(collection === "freud" ? { freud_titles: { [translation]: "夏尔科" } } : {}) });
  const manifest_url = endpointUrl + "/manifest.json";
  resources.set(manifest_url, manifest);
  resources.set(endpointUrl, json({ schema_version: 1, version, file_count: files.length, manifest_url,
    manifest_sha256: sha256(manifest), archive_url: endpointUrl + "/project.zip", archive_size: 1, archive_sha256: "0".repeat(64) }));
  const bodies = [], requests = [];
  const transport = async url => {
    requests.push(url);
    assert(resources.has(url), url);
    if (url.includes("/file/")) bodies.push(decodeURIComponent(url.split("/file/")[1]));
    return resources.get(url);
  };
  return { engine: new ProjectSyncEngine({ project, collection, endpointUrl, storage, transport }), bodies, resources, requests };
}

async function run() {
  assert.equal(projectGlossaryPath("lacan"), lacan);
  assert.equal(projectGlossaryPath("freud"), freud);
  assert.equal(projectGlossaryPath("letters"), null);
  assert.equal(projectGlossaryPath("letters", custom), custom);
  for (const path of [freud, backup, "术语表/name.bak.csv", volume, "术语表/../test.csv", "知识库/术语表.csv",
    "术语表/历史/术语表.csv", "术语表/.hidden.csv", "术语表/术语表.md", "术语表/CON.csv", "术语表/a\\b.csv"]) {
    assert.throws(() => projectGlossaryPath("lacan", path), /术语表|路径/, path);
  }
  assert.throws(() => projectGlossaryPath("letters", lacan), /其他项目/);
  assert.equal(readCatalogCache({ schema_version: 1, version: "v1", source_revision: null,
    endpoint_url: DEFAULT_PROJECT_ENDPOINT.replace("/lacanseminar", "/project"), files: [{ path: lacan }] },
  DEFAULT_PROJECT_ENDPOINT).glossaryPath, lacan);

  const files = new Map();
  let dirty;
  const storage = {
    read: path => files.get(path),
    write: (path, bytes) => files.set(path, Buffer.from(bytes)),
    remove: path => files.delete(path),
    hasUnsavedChanges: path => path === dirty,
  };
  const first = fixture(storage, { ...extras, [lacan]: csv });
  const preview = fixture(storage, { ...extras, [lacan]: csv });
  assert.equal(Buffer.from(await preview.engine.previewGlossary()).toString(), csv);
  assert.deepEqual(preview.bodies, [lacan]);
  assert.equal(files.size, 0, "preview does not modify the vault or sync state");
  assert.equal(await fixture(storage, extras).engine.previewGlossary(), null);
  const catalog = await first.engine.getCatalog();
  assert.equal(catalog.glossaryPath, lacan);
  assert.equal(catalog.seminars[0].glossaryPath, volume);
  assert.equal((await first.engine.readCachedCatalog()).glossaryPath, lacan);
  assert.deepEqual(first.bodies, [], "catalog refresh is metadata-only");
  await assert.rejects(first.engine.syncFiles([freud]), /当前项目/);
  await assert.rejects(first.engine.syncFiles([backup]), /当前项目/);
  storage.write(lacan, "私人术语表");
  assert.equal((await first.engine.syncFiles([lacan])).skippedFiles[0].reason, "existing_local_file");
  assert.equal(files.get(lacan).toString(), "私人术语表");
  storage.remove(lacan);
  first.requests.length = 0;
  const { catalog: current, result } = await first.engine.syncGlossary();
  assert.equal(first.requests.length, 3, "load version, pinned manifest and only one CSV");
  assert.deepEqual(current, catalog);
  assert.deepEqual(await first.engine.readCachedCatalog(), current);
  assert.equal(result.added, 1);
  assert.deepEqual(result.scopePaths, [lacan]);
  assert.deepEqual(first.bodies, [lacan]);
  assert.deepEqual([...files.keys()].filter(path => !path.startsWith(".obsidian/")), [lacan]);
  assert.equal(files.get(lacan).toString(), csv);
  assert.equal((await first.engine.readSyncState()).files[lacan], sha256(Buffer.from(csv)));
  assert.equal((await first.engine.syncFiles([lacan])).unchanged, 1);
  assert.deepEqual(first.bodies, [lacan]);

  const second = fixture(storage, { ...extras, [lacan]: updated }, "v2");
  const baseline = files.get(result.statePath);
  dirty = lacan;
  assert.equal((await second.engine.syncFiles([lacan])).skippedFiles[0].reason, "unsaved_changes");
  dirty = null;
  storage.write(lacan, "个人增补");
  const skipped = await second.engine.syncGlossary();
  assert.deepEqual(skipped.result.skippedFiles, [{ path: lacan, reason: "local_modified" }]);
  assert.equal(skipped.catalog.version, "v2");
  assert.equal((await second.engine.readCachedCatalog()).version, "v2");
  assert.deepEqual(second.bodies, []);
  assert.equal(files.get(lacan).toString(), "个人增补");
  assert.deepEqual(files.get(result.statePath), baseline);
  storage.write(lacan, csv);
  assert.equal((await second.engine.syncFiles([lacan])).updated, 1);
  assert.equal(files.get(lacan).toString(), updated);
  assert.equal((await second.engine.readSyncState()).files[lacan], sha256(Buffer.from(updated)));

  for (const data of [extras, { ...extras, [lacan]: "" }]) {
    const withdrawn = fixture(storage, data, "v3");
    await assert.rejects(withdrawn.engine.syncGlossary(), /尚未发布术语表/);
    assert.equal(withdrawn.requests.length, 2);
    assert.equal((await withdrawn.engine.getCatalog()).glossaryPath, null);
    assert.equal((await withdrawn.engine.readCachedCatalog()).glossaryPath, null);
    await assert.rejects(withdrawn.engine.syncFiles([lacan]), /未发布/);
    assert.equal(files.get(lacan).toString(), updated, "a stale click cannot remove the local glossary");
    assert.equal((await withdrawn.engine.readSyncState()).version, "v2");
  }
  const gw = fixture(storage, { [original]: "Charcot", [translation]: "夏尔科", [freud]: csv },
    "v1", { id: "freud", format: "gw", volumes: [] });
  assert.equal((await gw.engine.getCatalog()).glossaryPath, freud);
  assert.equal((await gw.engine.readCachedCatalog()).glossaryPath, freud);
  const freudResult = await gw.engine.syncGlossary();
  assert.equal(freudResult.result.added, 1);
  assert.equal(freudResult.catalog.glossaryPath, freud);
  assert.deepEqual(gw.bodies, [freud]);
  assert.deepEqual(Object.keys((await gw.engine.readSyncState()).files), [freud]);
  assert.deepEqual(Object.keys((await first.engine.readSyncState()).files), [lacan]);

  const corrupt = fixture(storage, { [lacan]: csv }, "v4");
  const bodyUrl = [...corrupt.resources.keys()].find(url => url.includes("/file/"));
  corrupt.resources.set(bodyUrl, Buffer.alloc(Buffer.byteLength(csv)));
  await assert.rejects(corrupt.engine.syncGlossary(), /校验失败/);
  assert.equal(files.get(lacan).toString(), updated);
  assert.equal((await corrupt.engine.readSyncState()).version, "v2");

  const other = fixture(storage, { [custom]: csv }, "v1", letters);
  assert.equal((await other.engine.getCatalog()).glossaryPath, custom);
  assert.equal((await other.engine.readCachedCatalog()).glossaryPath, custom);
  await assert.rejects(other.engine.syncGlossary({ signal: AbortSignal.abort() }), { name: "AbortError" });
  const pending = other.engine.syncGlossary();
  await assert.rejects(other.engine.syncGlossary(), /正在进行/);
  assert.equal((await pending).result.added, 1);
  assert.equal((await other.engine.readSyncState()).files[custom], sha256(Buffer.from(csv)));
  const renamed = "术语表/书信词汇.csv";
  const newConfig = fixture(storage, { [renamed]: updated, [backup]: csv, [lacan]: csv }, "v2",
    { ...letters, glossaryPath: renamed });
  assert.equal((await newConfig.engine.readCachedCatalog()).glossaryPath, null, "old cache cannot substitute a previous filename");
  const full = await newConfig.engine.sync();
  assert.deepEqual(full.scopePaths, [renamed], "a complete sync cannot touch backups, withdrawn paths or other project tables");
  assert.deepEqual(newConfig.bodies, [renamed]);
  assert.equal(files.get(lacan).toString(), updated);
  assert.equal(files.get(renamed).toString(), updated);
  assert.equal(files.get(custom).toString(), csv);
  const unconfigured = fixture(storage, { [custom]: csv }, "v1", { ...letters, glossaryPath: undefined });
  assert.equal((await unconfigured.engine.readCachedCatalog()).glossaryPath, null);
  await assert.rejects(unconfigured.engine.syncFiles([custom]), /当前项目/);
  assert.equal(files.get(custom).toString(), csv);
  console.log("Project glossary discovery, isolated sync, cache, withdrawal and edit protection passed");
}

run().catch(error => { console.error(error); process.exitCode = 1; });
