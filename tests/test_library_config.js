const assert = require("node:assert/strict");
const { parseLibraryConfig, installLibraryConfig, applySegmentRelations, CATALOG_URL, FALLBACK } = require("../src/library-config");
const { ProjectSyncEngine, DEFAULT_PROJECT_ENDPOINT, sha256 } = require("../src/project-sync/engine");
const { readCatalogCache } = require("../src/project-sync/catalog");
const { renderTabs } = require("../src/library-collections");
const current = require("../wordpress/lctp-catalog.json");

const oldEndpoint = "https://kotoba-rin.com/wp-json/lctp/v1/project";
const config = structuredClone(current);
const custom = {
  id: "letters", format: "paired", label: "书信", language: "de",
  endpoint: "https://kotoba-rin.com/wp-json/lctp/v1/letters",
  volumes: [{ slug: "letters-1895", title: "1895", texts: [
    { file: "Briefe.md", title: "书信一", group: "上篇" },
    { file: "Later.md", title: "未发布" },
  ] }],
};
config.projects.push(custom);
const original = "texts/letters-1895/original/Briefe.md";
const translation = "texts/letters-1895/translation/Briefe.md";
const other = "texts/s1-les-ecrits-techniques-de-freud/translation/Leçon-01.md";
const source = "s1-01-0001", target = "freud-01-01-0001";
config.relations.push(
  { type: "text", source: other, target: translation, label: "延伸阅读" },
  { type: "segment", source, target, label: "改订" },
);
const registry = parseLibraryConfig(config);
assert.equal(registry.projects.lacan.glossaryPath, "术语表/研讨班与拉康选集完整术语表.csv");
assert.equal(registry.projects.freud.glossaryPath, "术语表/弗洛伊德全集术语表.csv");
assert.equal(registry.projects.letters.glossaryPath, null);
const configured = structuredClone(config);
configured.projects[2].glossaryPath = "术语表/书信.csv";
assert.equal(parseLibraryConfig(configured).projects.letters.glossaryPath, "术语表/书信.csv");
assert.equal(DEFAULT_PROJECT_ENDPOINT, "https://kotoba-rin.com/wp-json/lctp/v1/lacanseminar");
const fake = { settings: { projectEndpointUrl: oldEndpoint + "/", activeCollection: "freud" } };
installLibraryConfig(fake, FALLBACK);
assert.equal(fake.settings.projectEndpointUrl, DEFAULT_PROJECT_ENDPOINT);
assert.equal(fake.settings.activeCollection, "freud");
fake.settings.freudEndpointUrl = "https://example.org/custom";
installLibraryConfig(fake, config);
assert.equal(fake.settings.freudEndpointUrl, "https://example.org/custom");
const next = structuredClone(config);
next.projects[2].endpoint += "-new";
installLibraryConfig(fake, next);
assert.equal(fake.settings.library_lettersEndpointUrl, custom.endpoint + "-new");
assert.equal(registry.links.get(translation).at(-1).project, "lacan");
assert.equal(registry.links.get(other).at(-1).project, "letters");
const entries = new Map([[target, [{ id: source, label: "第一课", topic: "旧注" }]]]);
const updated = applySegmentRelations(entries, registry);
assert.deepEqual(updated.get(target), [{ id: source, label: "第一课", topic: "改订" }]);
assert.equal(entries.get(target)[0].topic, "旧注");
next.relations.at(-1).remove = true;
assert(!applySegmentRelations(entries, parseLibraryConfig(next)).has(target));

for (const invalid of [
  c => c.projects.push(c.projects[0]),
  c => { c.projects[0].glossaryPath = "texts/s1-test/glossary.md"; },
  c => { c.projects[2].glossaryPath = "术语表/弗洛伊德全集术语表.csv"; },
  c => { c.projects[0].glossaryPath = "术语表/Shared.csv"; c.projects[2].glossaryPath = "术语表/shared.csv"; },
  c => { c.projects[2].id = "../unsafe"; },
  c => { c.projects[2].endpoint = oldEndpoint; },
  c => { c.projects[0].endpoint = "https://example.org/x"; },
  c => { c.projects[2].volumes[0].slug = "a/b"; },
  c => { c.projects[2].volumes[0].slug = ".obsidian"; },
  c => { c.projects[2].volumes[0].slug = c.projects[0].volumes[0].slug; },
  c => { c.projects[2].volumes[0].texts[0].group = "上篇/第一章"; },
  c => { c.projects[2].volumes[0].texts[0].children = []; },
  c => { c.projects[2].volumes[0].texts[0].file = "../目录.md"; },
  c => { c.relations.at(-1).target = "https://example.org/"; },
  c => c.relations.push({ type: "text", source: other, target: "texts/not-ours/translation/a.md", label: "x" }),
]) {
  const copy = structuredClone(config);
  invalid(copy);
  assert.throws(() => parseLibraryConfig(copy));
}
const migrated = { schema_version: 1, endpoint_url: oldEndpoint, source_revision: null,
  version: "v1", files: [{ path: other }, { path: other.replace("/translation/", "/original/") }] };
assert.equal(readCatalogCache(migrated, DEFAULT_PROJECT_ENDPOINT).lessonCount, 1);
assert.equal(readCatalogCache(migrated, "https://example.org/custom"), null);

const buttons = [];
let selected;
const el = { createDiv() { return this; }, setAttribute() {}, createEl() {
  const button = { setAttribute() {}, addEventListener(type, fn) { this[type] = fn; } };
  buttons.push(button);
  return button;
} };
renderTabs(el, { tabs: Object.values(registry.projects), active: "freud", select: id => { selected = id; } });
buttons[1].keydown({ key: "ArrowRight", preventDefault() {} });
assert.equal(selected, "letters");
buttons[0].keydown({ key: "ArrowLeft", preventDefault() {} });
assert.equal(selected, "letters");

async function run() {
  const files = new Map();
  const storage = { read: path => files.get(path), write: (path, bytes) => files.set(path, bytes), remove: path => files.delete(path) };
  const responses = new Map();
  function prepare(paths) {
    const rows = paths.map((path, index) => {
      const bytes = Buffer.from("正文 " + index);
      const url = new URL("/files/" + index, CATALOG_URL).href;
      responses.set(url, bytes);
      return { path, url, size: bytes.length, sha256: sha256(bytes) };
    });
    const version = "letters-01";
    const manifest = Buffer.from(JSON.stringify({ schema_version: 1, version, collection: "letters", files: rows }));
    const manifest_url = new URL("/manifest.json", CATALOG_URL).href;
    responses.set(manifest_url, manifest);
    responses.set(custom.endpoint, Buffer.from(JSON.stringify({ schema_version: 1, version, manifest_url,
      manifest_sha256: sha256(manifest), file_count: rows.length })));
  }
  const create = cfg => new ProjectSyncEngine({ collection: "letters", storage, project: cfg.projects.letters,
    transport: async url => responses.get(url) });
  prepare([original, translation]);
  const engine = create(registry);
  const catalog = await engine.getCatalog();
  assert.equal(catalog.lessonCount, 1);
  assert.equal(catalog.seminars[0].lessons[0].group, "上篇");
  assert.equal((await engine.syncLesson(original)).added, 2);
  assert(files.has(original) && files.has(translation));
  assert(files.has(engine.stateDir + "/state.json") && engine.stateDir.endsWith("/projects/letters"));
  const changed = structuredClone(config);
  changed.projects[2].volumes[0].texts[0].title = "新篇名";
  const reloaded = await create(parseLibraryConfig(changed)).readCachedCatalog();
  assert.equal(reloaded.seminars[0].lessons[0].title, "新篇名");
  files.set(translation, Buffer.from("本地笔记"));
  responses.clear();
  const skipped = await engine.syncLesson(original, { currentCatalog: reloaded });
  assert.equal(skipped.skippedFiles.length, 2);
  assert.equal(files.get(translation).toString(), "本地笔记");
  prepare(["texts/elsewhere/original/sample.md"]);
  await assert.rejects(engine.getCatalog(), /不属于本项目/);
  console.log("Configuration migration, tab navigation, new projects, metadata, links and scoped storage passed");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
