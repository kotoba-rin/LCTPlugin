const assert = require("assert");
const Module = require("module");
const { PROJECT_BASE_PATH, PROJECT_BASE_CONTENT } = require("../src/project-library-base");
const { formatSkipNotice } = require("../src/project-sync-status");
const { buildCatalog, lessonFromCatalog } = require("../src/project-sync/catalog");

class TFile { constructor(path) { this.path = path; } }
class Element {
  constructor(tag = "div", options = {}) {
    this.tag = tag; this.className = options.cls || ""; this.textContent = options.text || "";
    this.children = []; this.attributes = { ...options.attr }; this.dataset = {}; this.events = new Map();
  }
  createEl(tag, options) { const child = new Element(tag, options); this.children.push(child); return child; }
  createDiv(cls) { return this.createEl("div", { cls }); }
  createSpan(options) { return this.createEl("span", options); }
  empty() { this.children = []; this.textContent = ""; }
  insertBefore(node, next) {
    this.children = this.children.filter(child => child !== node);
    this.children.splice(this.children.indexOf(next), 0, node);
  }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, callback) { this.events.set(name, callback); }
  click() {
    this.pendingClick = this.events.get("click")({ preventDefault() {}, stopPropagation() {} });
    return this.pendingClick;
  }
  addClass(name) { this.className += ` ${name}`; }
  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]); }
}
const notices = [];
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === "obsidian") return {
    Plugin: class {}, PluginSettingTab: class {}, BasesView: class {}, Component: class {},
    ItemView: class {}, FileView: class {}, MarkdownView: class {}, Setting: class {}, TFile,
    Notice: class { constructor(message) { notices.push(message); } setMessage() {} hide() {} }, normalizePath: (path) => path,
  };
  if (request === "@codemirror/view") return { WidgetType: class {} };
  return originalLoad(request, parent, isMain);
};
let Plugin;
try { Plugin = require("../main.js"); } finally { Module._load = originalLoad; }

const first = "texts/s99/original/Leçon-01.md";
const translated = first.replace("/original/", "/translation/");
const catalog = {
  version: "v1", lessonCount: 2,
  seminars: [{ slug: "s99", code: "s99", order: 99, title: "s99", glossaryPath: "texts/s99/glossary.md",
    lessons: [1, 2].map((number) => ({ title: `s99-${number} · Leçon 0${number}`, originalPath: `texts/s99/original/Leçon-0${number}.md`, translationPath: `texts/s99/translation/Leçon-0${number}.md` })) }],
};
const result = { version: "v1", added: 2, updated: 0, deleted: 0, merged: 0, unchanged: 0, conflicts: [], scopePaths: [first, translated] };

function setup() {
  const plugin = Object.create(Plugin.prototype);
  const files = new Map();
  const writes = [];
  const calls = [];
  plugin.settings = { projectLessonSync: {} };
  plugin.projectCatalogViews = new Set();
  plugin.app = { vault: {
    getAbstractFileByPath: (path) => files.get(path),
    create: async (path, contents) => { writes.push({ path, contents }); const file = new TFile(path); files.set(path, file); return file; },
  } };
  plugin.openFile = async (file) => calls.push(["open", file.path]);
  plugin.ensureFolder = async (path) => calls.push(["folder", path]);
  plugin.saveSettings = async () => calls.push(["save"]);
  plugin.refreshReadingAfterRepositorySync = () => calls.push(["refresh-reading"]);
  const engine = {
    cleanupLegacyBaseCache: async () => { calls.push(["cleanup-cache"]); return 0; },
    readCachedCatalog: async () => null,
    getCatalog: async () => { calls.push(["catalog"]); return catalog; },
    initializeSeminar: async (slug) => { calls.push(["glossary", slug]); return { ...result, added: 1 }; },
    syncLesson: async (path) => {
      calls.push(["pair", path]);
      for (const event of [{ phase: "downloading", completed: 1, total: 2 }, { phase: "applying", completed: 1, total: 2 }, { phase: "complete", completed: 2, total: 2 }]) engine.onProgress?.(event);
      return result;
    },
    sync: () => assert.fail("the plugin must never invoke whole-library sync"),
  };
  plugin.createProjectSyncEngine = (onProgress) => { engine.onProgress = onProgress; return engine; };
  return { plugin, engine, files, writes, calls };
}

async function glossaryView() {
  const { plugin, engine } = setup();
  const descriptors = {};
  plugin.registerBasesView = (type, view) => { descriptors[type] = view; };
  plugin.registerProjectBasesView();
  assert.equal(descriptors["lacan-glossary-list"].name, "术语表");
  const root = new Element();
  const find = cls => root.descendants().filter(el => el.className === cls);
  const named = label => root.descendants().find(el => el.textContent === label);
  const { lacan, freud } = plugin.collections;
  const csv = rows => Buffer.from(["词目,项目译名,法语对照及原文异形,德语,英语,其他语言及符号,辞典译名,用法说明", ...rows].join("\n"));
  const local = csv(["désir,欲望,,Wunsch,desire,,,说明", ...Array.from({ length: 50 }, (_, n) => "mot" + n + ",词,,,,,,")]);
  const remote = csv(["Abfuhr,排出,décharge,,,,,仅在德文库"]);
  const store = new Map([[lacan.glossaryPath, local]]);
  plugin.getProjectSyncStorage = () => ({ read: async path => store.get(path) || null });
  plugin.projectCatalogs = { lacan: { ...catalog, glossaryPath: lacan.glossaryPath },
    freud: { ...catalog, glossaryPath: freud.glossaryPath } };
  let preview;
  engine.previewGlossary = async ({signal}) => new Promise(resolve => { preview = { resolve, signal }; });
  const view = descriptors["lacan-glossary-list"].factory({}, root);
  await view.ready;
  assert.equal(view.entries.length, 51);
  assert.equal(find("lct-glossary-item").length, 50);
  named("下一页").click();
  assert.equal(find("lct-glossary-item").length, 1);
  const input = root.descendants().find(node => node.tag === "input");
  input.value = "desir";
  input.events.get("input")();
  await new Promise(resolve => setTimeout(resolve, 130));
  assert.equal(find("lct-glossary-item").length, 1);
  assert.ok(named("désir") && named("欲望") && named("Wunsch"));
  view.onDataUpdated();
  assert.ok(root.descendants().includes(input), "unrelated metadata refresh must keep the input");
  plugin.settings.activeCollection = "freud";
  plugin.refreshProjectCatalogViews();
  await new Promise(resolve => setImmediate(resolve));
  const pending = view.ready;
  plugin.settings.activeCollection = "lacan";
  plugin.refreshProjectCatalogViews();
  assert.equal(preview.signal.aborted, true);
  preview.resolve(remote);
  await Promise.all([pending, view.ready]);
  assert.ok(named("désir") && !named("Abfuhr"), "late previews cannot replace another project");
  assert.equal(root.descendants().find(el => el.tag === "input").value, "desir");
  engine.previewGlossary = async () => remote;
  engine.syncGlossary = async () => {
    assert.ok(named("取消同步"));
    store.set(freud.glossaryPath, remote);
    return { catalog: plugin.projectCatalog, result: { ...result, added: 1, skippedFiles: [] } };
  };
  plugin.settings.activeCollection = "freud";
  plugin.refreshProjectCatalogViews();
  await view.ready;
  assert.ok(named("在线预览") && named("Abfuhr"));
  assert.equal(store.size, 1);
  await named("同步术语表").click();
  await view.ready;
  assert.ok(named("本地文件") && named("Abfuhr"));
  assert.equal(store.size, 2);
  assert.equal(store.get(lacan.glossaryPath), local);
  view.onunload();
  assert.equal(plugin.projectGlossaryViews.size, 0);
}

async function collectionTabs() {
  const { plugin, engine, calls, files } = setup();
  const volume = "texts/01_GW-I_1892-1899";
  const supplement = "supplement/19_GW-Nachtragsband_1885-1938";
  const hysteria = volume + "/translation/05-Studien-über-Hysterie-1895.md";
  const supplementZh = supplement + "/translation/07-Hysterie-1888.md";
  const preface = "appendices/translation/GW-01-Vorwort-der-Herausgeber.md";
  const bibliography = "appendices/bibliography/translation/GW-01-Bibliographische-Anmerkung.md";
  const titles = { [hysteria]: "癔症研究", [preface]: "编者序", [bibliography]: "书目说明", [supplementZh]: "癔症" };
  const original = path => path.replace("/translation/", path.startsWith("appendices/") ? "/" : "/original/");
  const supplementDe = original(supplementZh);
  const card = { path: "知识库/释梦.md", title: "释梦", tags: ["GW/II", "作品/释梦"], excerpt: "梦的工作" };
  const paths = [...Object.keys(titles), ...Object.keys(titles).map(original),
    volume + "/glossary.md", supplement + "/glossary.md", card.path];
  const gw = buildCatalog({ collection: "freud", freud_titles: titles, knowledge_entries: [card],
    files: paths.map(path => ({ path, size: 10, sha256: "1".repeat(64) })) }, { version: "gw-1" });
  plugin.settings.activeCollection = "lacan";
  plugin.settings.projectSyncLastResult = { version: "old-lacan" };
  plugin.projectCatalog = { ...catalog, knowledgeEntries: [
    { path: "知识库/能指.md", title: "能指", tags: ["研讨班I"] },
  ] };
  const descriptors = {};
  plugin.registerBasesView = (id, options) => { descriptors[id] = options; };
  plugin.registerProjectBasesView();
  const text = new Element(), knowledge = new Element();
  const view = descriptors["lacan-lesson-list"].factory({}, text);
  const cards = descriptors["lacan-knowledge-list"].factory({}, knowledge);
  const tabs = parent => parent.descendants().filter(node => node.attributes.role === "tab");
  const labels = (parent, cls) => parent.descendants().filter(node => node.className === cls).map(node => node.textContent);
  const link = label => text.descendants().find(node => node.tag === "a" && node.textContent === label);
  const searchBox = () => text.descendants().find(node => node.tag === "input");
  const search = query => {
    const input = searchBox();
    input.value = query;
    input.events.get("input")();
    return labels(text, "lacan-bases-entry-title");
  };
  const assertTabs = collection => {
    assert.strictEqual(plugin.projectCollection, collection);
    for (const parent of [text, knowledge]) {
      const buttons = tabs(parent);
      assert.deepStrictEqual(buttons.map(node => node.textContent), ["拉康研讨班", "弗洛伊德全集"]);
      assert.deepStrictEqual(buttons.map(node => node.attributes["aria-selected"]),
        collection === "freud" ? ["false", "true"] : ["true", "false"]);
      assert.deepStrictEqual(buttons.map(node => node.tabIndex), collection === "freud" ? [-1, 0] : [0, -1]);
      assert.ok(buttons.every(node => !node.disabled));
    }
  };

  const unavailable = new Error("分卷目录暂时不可用");
  let offline = true, downloads = 0, skip = false;
  plugin.runWithNotice = async action => {
    try { return await action(); }
    catch (error) { if (error !== unavailable) throw error; }
  };
  const gwEngine = {
    ...engine,
    getCatalog: async () => { if (offline) throw unavailable; return gw; },
    syncLesson: async (key, options) => {
      downloads++;
      assert.ok(options.includeBacklinks);
      assert.strictEqual(options.currentCatalog, plugin.projectCatalog);
      assert.ok(tabs(text).every(node => node.disabled) && tabs(knowledge).every(node => node.disabled));
      assert.strictEqual(link("同步中…").attributes["aria-disabled"], "true");
      gwEngine.onProgress({ phase: "downloading", completed: 1, total: 2 });
      assert.strictEqual(view.progressElements.get(key).attributes["aria-valuenow"], "35");
      const row = lessonFromCatalog(gw, key);
      const scopePaths = [row.originalPath, row.translationPath].filter(Boolean);
      if (!skip) for (const path of scopePaths) files.set(path, new TFile(path));
      return { ...result, catalog: gw, version: gw.version, scopePaths,
        skippedFiles: skip ? [{ path: key, reason: "local_modified" }] : [] };
    },
  };
  plugin.createProjectSyncEngine = (progress, collection = plugin.projectCollection) => {
    const selected = collection === "freud" ? gwEngine : engine;
    selected.onProgress = progress;
    return selected;
  };
  assertTabs("lacan");
  assert.deepStrictEqual(search("Leçon 02"), ["s99-2 · Leçon 02"]);
  await tabs(text)[1].click();
  assertTabs("freud");
  assert.ok(text.descendants().some(node => node.textContent === unavailable.message));
  assert.ok(link("更新文本清单"));
  assert.ok(!searchBox(), "a failed request must not show the other collection's catalog");
  await tabs(knowledge)[0].click();
  assertTabs("lacan");
  assert.strictEqual(searchBox().value, "Leçon 02");
  assert.deepStrictEqual(labels(knowledge, "lacan-knowledge-title"), ["能指"]);

  offline = false;
  const [lacanTab, freudTab] = tabs(text);
  lacanTab.events.get("keydown")({ key: "ArrowRight", preventDefault() {} });
  await freudTab.pendingClick;
  assertTabs("freud");
  assert.strictEqual(searchBox().value, "");
  assert.ok(text.descendants().some(node => node.textContent.includes("4 篇文本 · 2 卷")));
  assert.deepStrictEqual(labels(knowledge, "lacan-knowledge-title"), ["释梦"]);
  assert.ok(knowledge.descendants().some(node => node.attributes["aria-label"] === "关联卷次"));
  cards.changeFilter("seminar", "GW/II");
  assert.deepStrictEqual(search("GW I"), ["序 · 编者序", "05 · 癔症研究", "附 · 书目说明"]);
  assert.deepStrictEqual(search("癔症研究"), ["05 · 癔症研究"]);
  assert.deepStrictEqual(search("freud-01-05-0001"), ["05 · 癔症研究"]);
  await link("初始化本卷").click();
  assert.deepStrictEqual(calls.filter(([action]) => action === "folder").map(([, path]) => path),
    [volume + "/original", volume + "/translation", volume + "/notes"]);
  assert.deepStrictEqual(search("#^freud-nb-07-0001"), ["07 · 癔症"]);
  await link("初始化本卷").click();
  assert.strictEqual(downloads, 0, "initialization must not download articles");
  assert.deepStrictEqual(calls.filter(([action]) => action === "folder").slice(3),
    ["original", "translation", "notes"].map(folder => ["folder", supplement + "/" + folder]));
  assert.ok(link("原文") && link("译文"));
  assert.ok(!text.descendants().some(node => node.textContent.includes("仅中译")));
  plugin.settings.projectLessonSync[supplementZh] = { version: "legacy", files: { [supplementZh]: "1".repeat(64) } };
  files.set(supplementZh, new TFile(supplementZh));
  view.onDataUpdated();
  assert.strictEqual(view.progressElements.get(supplementDe).textContent, "0%");
  assert.ok(text.descendants().some(node => node.textContent === "待补齐"));
  // A user can still click the cached translation row before refreshing.
  plugin.projectCatalog = buildCatalog({ collection: "freud", freud_titles: titles, knowledge_entries: [card],
    files: gw.files.filter(file => file.path !== supplementDe) }, { version: "legacy" });
  view.onDataUpdated();
  assert.ok(!link("原文") && link("译文"));
  files.set(supplementDe, new TFile(supplementDe));
  view.onDataUpdated();
  await link("原文").click();
  assert.deepStrictEqual(calls.at(-1), ["open", supplementDe], "show a local original even with a legacy catalog");
  files.delete(supplementDe);
  view.onDataUpdated();
  plugin.projectCatalogError = "上次目录更新失败";
  await link("同步").click();
  assert.strictEqual(plugin.projectCatalogError, null);
  assert.strictEqual(view.progressElements.get(supplementDe).textContent, "100%");
  assert.deepStrictEqual(Object.keys(plugin.settings.projectLessonSync[supplementDe].files), [supplementZh, supplementDe]);
  assert.ok(!plugin.settings.projectLessonSync[supplementZh]);
  await link("原文").click();
  await link("译文").click();
  assert.deepStrictEqual(calls.slice(-2), [["open", supplementDe], ["open", supplementZh]]);
  assert.strictEqual(plugin.settings.freudSyncLastResult.version, "gw-1");
  assert.strictEqual(plugin.settings.projectSyncLastResult.version, "old-lacan");
  for (const [id, path] of [["gw-ed-01-0001", preface], ["gw-bib-01-0001", bibliography]]) {
    assert.strictEqual(search(id).length, 1);
    await link("同步").click();
    assert.strictEqual(view.progressElements.get(original(path)).textContent, "100%");
    await link("原文").click();
    await link("译文").click();
    assert.deepStrictEqual(calls.slice(-2), [["open", original(path)], ["open", path]]);
  }
  search("补遗");
  files.delete(supplementZh);
  view.onDataUpdated();
  assert.strictEqual(view.progressElements.get(supplementDe).textContent, "0%");
  assert.ok(text.descendants().some(node => node.textContent === "待补齐"));
  await link("同步").click();
  plugin.projectCatalog = { ...gw, files: gw.files.map(file =>
    file.path === supplementZh ? { ...file, sha256: "2".repeat(64) } : file) };
  view.onDataUpdated();
  assert.ok(text.descendants().some(node => node.textContent === "有更新"));
  skip = true;
  notices.length = 0;
  await link("同步").click();
  assert.match(notices.at(-1), /当前文本已被修改，已跳过同步/);
  assert.ok(notices.at(-1).includes(supplementDe));
  assert.ok(!notices.some(message => message.includes("已同步")));
  assert.ok(text.descendants().some(node => node.textContent === "已跳过"));
  assert.strictEqual(view.progressElements.get(supplementDe).textContent, "0%");
  await tabs(text)[0].click();
  assertTabs("lacan");
  assert.strictEqual(searchBox().value, "Leçon 02");
  assert.strictEqual(cards.filters.seminar, "");
  assert.deepStrictEqual(labels(knowledge, "lacan-knowledge-title"), ["能指"]);
  assert.ok(!text.descendants().some(node => node.textContent === "已跳过"));
  await tabs(knowledge)[1].click();
  assertTabs("freud");
  assert.strictEqual(searchBox().value, "补遗");
  assert.strictEqual(cards.filters.seminar, "GW/II");
  assert.ok(text.descendants().some(node => node.textContent === "已跳过"));
  cards.onunload();
  view.onunload();
  plugin.knowledgeLibrary.dispose();
}

async function automaticStudyIndex() {
  const { INDEX_PATH } = require("../src/freud-reading");
  const { DEFAULT_PROJECT_ENDPOINT, DEFAULT_FREUD_ENDPOINT } = require("../src/project-sync");
  const { plugin, files, engine, calls } = setup();
  engine.endpointUrl = DEFAULT_PROJECT_ENDPOINT;
  plugin.settings.freudEndpointUrl = DEFAULT_FREUD_ENDPOINT;
  let syncs = 0, reloads = 0;
  const gw = {
    ...engine, endpointUrl: DEFAULT_FREUD_ENDPOINT,
    getCatalog: async () => ({ ...catalog, files: [{ path: INDEX_PATH, sha256: "current" }] }),
    readSyncState: async () => ({ files: { [INDEX_PATH]: "current" } }),
    syncFiles: async (paths, { signal }) => {
      assert.deepStrictEqual(paths, [INDEX_PATH]);
      assert.equal(signal.aborted, false);
      syncs++;
      files.set(INDEX_PATH, new TFile(INDEX_PATH));
      return { added: 1 };
    },
  };
  plugin.createProjectSyncEngine = (_, collection) => collection === "freud" ? gw : engine;
  plugin.reloadLacanBacklinks = async ({ refresh }) => { assert.ok(refresh); reloads++; };
  await plugin.refreshProjectCatalog();
  assert.equal(syncs, 0, "no automatic file downloads into an empty library on catalog refresh");
  await plugin.syncProjectLesson(first);
  await plugin.syncProjectLesson(first);
  assert.deepStrictEqual([syncs, reloads], [1, 1], "bootstrap the shared GW index on first official seminar sync");
  await plugin.refreshProjectCatalog();
  assert.deepStrictEqual([syncs, reloads], [2, 2], "an explicit seminar refresh also checks the existing index");
  plugin.settings.activeCollection = "freud";
  await plugin.refreshProjectCatalog();
  assert.equal(syncs, 2, "a matching catalog hash needs no extra HTTP request");
  gw.readSyncState = async () => ({ files: { [INDEX_PATH]: "older" } });
  await plugin.refreshProjectCatalog();
  assert.deepStrictEqual([syncs, reloads], [3, 3]);
  gw.syncFiles = async () => ({ skippedFiles: [{ path: INDEX_PATH, reason: "local_modified" }] });
  await plugin.refreshProjectCatalog();
  assert.equal(reloads, 3);
  assert.ok(notices.at(-1).includes("已保留原文件"));
  plugin.settings.activeCollection = "lacan";
  files.delete(INDEX_PATH);
  let failedAttempts = 0;
  gw.syncFiles = async () => { failedAttempts++; throw new Error("offline"); };
  await plugin.syncProjectLesson(first);
  assert.equal(failedAttempts, 1);
  assert.ok(notices.some(message => message.includes("互引索引暂时无法更新")));
  assert.equal(plugin.settings.projectLessonSync[first].status, "synced");
  assert.deepStrictEqual(calls.at(-1), ["refresh-reading"]);
  engine.endpointUrl = "https://example.org/lacan";
  await plugin.syncProjectLesson(first);
  engine.endpointUrl = DEFAULT_PROJECT_ENDPOINT;
  engine.syncLesson = async () => ({ ...result, skippedFiles: [{ path: first, reason: "local_modified" }] });
  await plugin.syncProjectLesson(first);
  assert.equal(failedAttempts, 1, "a private endpoint or skipped lesson must not trigger the second service");
}

async function run() {
  await automaticStudyIndex();
  await glossaryView();
  await collectionTabs();
  const { plugin, engine, files, writes, calls } = setup();
  await plugin.initializeProjectLibrary();
  assert.strictEqual(calls.filter(([name]) => name === "cleanup-cache").length, 1, "startup migrates legacy text caches before reading the library");
  assert.strictEqual(plugin.projectCatalog.lessonCount, 2, "an empty vault must have the entire remote catalog");
  assert.deepStrictEqual(writes.map((entry) => entry.path), [PROJECT_BASE_PATH], "installation writes only the Base, never lesson stubs");
  assert.strictEqual(writes[0].contents, PROJECT_BASE_CONTENT);
  assert.ok(!/name: (reader|editer)|mode:/.test(PROJECT_BASE_CONTENT));
  await plugin.ensureProjectBase();
  assert.strictEqual(writes.length, 1, "existing Bases must not be overwritten");
  await plugin.syncProjectContent();
  assert.strictEqual(calls.filter(([name]) => name === "catalog").length, 2, "legacy Sync command refreshes only metadata");
  assert.ok(!calls.some(([name]) => name === "pair"));

  await plugin.initializeProjectSeminar("s99");
  assert.deepStrictEqual(calls.filter(([name]) => name === "folder").map(([, path]) => path), ["original", "translation", "notes", "assets"].map((folder) => `texts/s99/${folder}`));
  assert.ok(calls.some(([name, slug]) => name === "glossary" && slug === "s99"));
  assert.ok(!calls.some(([name]) => name === "pair"), "seminar initialization must not download lessons");

  let descriptor;
  plugin.registerBasesView = (_type, options) => { descriptor = options; };
  plugin.registerProjectBasesView();
  const parent = new Element();
  const view = descriptor.factory({}, parent);
  let nodes = parent.descendants();
  assert.ok(nodes.some((node) => node.textContent.includes("2 个课次")), "remote catalog is visible even with zero local MD files");
  assert.ok(nodes.some((node) => node.tag === "a" && node.textContent === "初始化研讨班"));
  assert.ok(!nodes.some((node) => node.textContent === "批量新建译文"));
  const details = nodes.find((node) => node.tag === "details");
  details.open = true; details.events.get("toggle")();
  nodes = parent.descendants();
  assert.strictEqual(nodes.filter((node) => node.tag === "a" && node.textContent === "同步").length, 2);
  assert.ok(!nodes.some((node) => node.tag === "a" && ["笔记", "新建翻译"].includes(node.textContent)));
  assert.deepStrictEqual(nodes.filter((node) => node.className === "lacan-bases-progress").map((node) => node.textContent), ["0%", "0%"]);
  const search = nodes.find((node) => node.tag === "input");
  search.value = "Leçon 02";
  search.events.get("input")();
  assert.deepStrictEqual(parent.descendants().filter((node) => node.className === "lacan-bases-entry-title").map((node) => node.textContent), ["s99-2 · Leçon 02"]);
  search.value = ""; search.events.get("input")();

  const percentages = [];
  const setProgress = plugin.setLessonSyncPercent.bind(plugin);
  plugin.setLessonSyncPercent = (path, percent) => { percentages.push(percent); setProgress(path, percent); };
  await plugin.syncProjectLesson(first);
  assert.ok(calls.some(([name, path]) => name === "pair" && path === first));
  assert.deepStrictEqual(percentages, [0, 35, 82, 99, 100]);
  assert.strictEqual(plugin.getLessonSyncPercent(first), 100);
  assert.strictEqual(plugin.getLessonSyncPercent(catalog.seminars[0].lessons[1].originalPath), 0);
  assert.strictEqual(plugin.settings.projectLessonSync[first].version, "v1");
  assert.strictEqual(plugin.syncInProgress, false);

  percentages.length = 0;
  engine.syncLesson = async () => {
    for (const event of [
      { phase: "downloading", completed: 2, total: 2 },
      { phase: "downloading", completed: 0, total: 13 },
      { phase: "downloading", completed: 1, total: 13 },
      { phase: "applying", completed: 15, total: 15 },
    ]) engine.onProgress(event);
    return result;
  };
  await plugin.syncProjectLesson(first);
  assert.deepStrictEqual(percentages, [0, 65, 65, 65, 99, 100], "discovering referenced assets must not move progress backwards");

  const oldConflict = { path: translated, kind: "local_modified" };
  const skippedFiles = [
    { path: translated, reason: "local_modified" },
    { path: first, reason: "paired_file_modified", triggerPath: translated },
  ];
  engine.syncLesson = async (key, options) => {
    assert.strictEqual(key, first);
    assert.strictEqual(options.currentCatalog, plugin.projectCatalog);
    return { ...result, added: 0, skippedFiles, conflicts: [oldConflict] };
  };
  const readingRefreshes = () => calls.filter(([action]) => action === "refresh-reading").length;
  const beforeSkip = readingRefreshes();
  notices.length = 0;
  await parent.descendants().find(node => node.tag === "a" && node.textContent === "同步").click();
  assert.strictEqual(readingRefreshes(), beforeSkip, "skipping must not rerender the reader during editing");
  assert.strictEqual(plugin.getLessonSyncPercent(first), 0, "skipped must not be reported as successfully synced");
  assert.strictEqual(plugin.settings.projectLessonSync[first].status, "skipped");
  assert.strictEqual(plugin.settings.projectLessonSync[first].version, undefined, "a previous successful version cannot survive on a skipped row");
  assert.strictEqual(plugin.settings.projectSyncLastResult.skippedCount, 2);
  assert.strictEqual(plugin.settings.projectSyncLastResult.conflictCount, 1, "old records remain distinguishable from new skips");
  assert.ok(parent.descendants().some((node) => node.textContent === "已跳过"));
  plugin.projectLessonSyncProgress.delete(first);
  assert.strictEqual(plugin.getLessonSyncPercent(first), 0, "reloading must not restore the old 100% after a skip");
  const message = formatSkipNotice(skippedFiles);
  assert.strictEqual(notices.at(-1), message);
  assert.match(message, /当前文本已被修改，已跳过同步/);
  assert.match(message, /备份.*删除.*再.*「同步」/);
  assert.strictEqual(parent.descendants().find(node => node.textContent === "已跳过").attributes.title, message);
  assert.ok(message.includes(translated));
  assert.ok(!message.includes(first), "the notice must identify the edited translation, not tell the user to delete its unchanged partner");
  assert.ok(!message.includes("冲突"));
  assert.ok(formatSkipNotice([{ path: translated, reason: "unsaved_changes" }]).includes("保存或关闭未保存的编辑"));

  await assert.rejects(() => view.openDownloadedFile(first), /请先点击同步/);
  files.set(first, new TFile(first));
  await view.openDownloadedFile(first);
  engine.syncLesson = async () => { throw new Error("second file network failure"); };
  await assert.rejects(() => plugin.syncProjectLesson(first), /second file/);
  assert.strictEqual(plugin.getLessonSyncPercent(first), 0);
  assert.strictEqual(plugin.syncInProgress, false);
  view.onunload();
  assert.strictEqual(plugin.projectCatalogViews.size, 0);

  const cached = setup();
  cached.files.set(PROJECT_BASE_PATH, new TFile(PROJECT_BASE_PATH));
  cached.engine.readCachedCatalog = async () => catalog;
  await cached.plugin.initializeProjectLibrary();
  assert.ok(!cached.calls.some(([name]) => name === "catalog"), "offline cached catalog opens without an automatic content request");
  const reload = setup();
  const savedState = { type: "bases", state: { file: PROJECT_BASE_PATH, viewName: "custom" } };
  const states = [];
  reload.plugin.app.workspace = { getLeavesOfType: () => [
    { view: { file: { path: PROJECT_BASE_PATH } }, getViewState: () => savedState, setViewState: async (state) => states.push(state) },
    { view: { file: { path: "my-other.base" } }, setViewState: () => assert.fail("unrelated Base must not be reopened") },
  ] };
  await reload.plugin.reloadProjectBaseViews();
  await reload.plugin.reloadProjectBaseViews();
  assert.deepStrictEqual(states, [{ type: "empty" }, savedState], "hot reload replaces a stale custom view once, preserving the leaf's saved state");
  console.log("Project Base initialization, collection tabs, knowledge filters and download state tests passed");
}
async function refreshDefinitions() {
  const { plugin, engine, calls } = setup();
  const { installLibraryConfig, FALLBACK, CATALOG_URL } = require("../src/library-config");
  installLibraryConfig(plugin, FALLBACK);
  const next = structuredClone(require("../wordpress/lctp-catalog.json"));
  const third = { id: "letters", label: "书信", format: "paired", language: "fr", endpoint: "/library/letters",
    volumes: [{ slug: "letters-1900", texts: [{ file: "Letter.md", title: "书信一", group: "春季" }] }] };
  next.projects.push(third);
  const requests = [];
  let answer = next;
  const request = async ({ url }) => {
    requests.push(url);
    const payload = Buffer.from(JSON.stringify(answer));
    return { status: 200, arrayBuffer: payload };
  };
  plugin.getPluginRequest = () => request;
  plugin.runWithNotice = action => action();
  plugin.reloadLacanBacklinks = async () => {};
  await plugin.initializeProjectLibrary();
  assert.deepEqual(requests, [CATALOG_URL]);
  assert.equal(plugin.collections.letters.label, "书信");
  assert.equal(plugin.settings.library_lettersEndpointUrl, "https://kotoba-rin.com/library/letters");
  const descriptors = {};
  plugin.registerBasesView = (id, options) => { descriptors[id] = options; };
  plugin.registerProjectBasesView();
  const parent = new Element();
  const view = descriptors["lacan-lesson-list"].factory({}, parent);
  const tabs = () => parent.descendants().filter(node => node.attributes.role === "tab");
  assert.deepEqual(tabs().map(button => button.textContent), ["拉康研讨班", "弗洛伊德全集", "书信"]);
  const paths = ["original", "translation"].map(dir => "texts/letters-1900/" + dir + "/Letter.md");
  const extra = buildCatalog({ collection: "letters", files: paths.map(path => ({ path, sha256: "a".repeat(64) })) },
    { version: "v1" }, plugin.collections.letters);
  engine.getCatalog = async () => extra;
  await tabs()[2].click();
  assert.equal(plugin.projectCollection, "letters");
  const details = () => parent.descendants().filter(node => node.tag === "details");
  const expand = node => { node.open = true; node.events.get("toggle")(); };
  expand(details()[0]);
  expand(details()[1]);
  view.onDataUpdated();
  assert(details()[1].open);
  assert(parent.descendants().some(node => node.textContent === "书信一"));
  await plugin.syncProjectLesson(paths[0]);
  assert(details()[1].open);
  assert.equal(plugin.settings.library_lettersSyncLastResult.version, "v1");
  assert(calls.some(([name, path]) => name === "pair" && path === paths[0]));
  answer = { schema_version: 999 };
  await plugin.refreshProjectCatalog();
  assert.match(plugin.libraryConfigError, /沿用/);
  assert.equal(plugin.projectCollection, "letters");
  assert.equal(plugin.collections.letters.label, "书信");
  answer = structuredClone(next);
  answer.projects[2].label = "书信集";
  await plugin.refreshProjectCatalog();
  assert.equal(tabs()[2].textContent, "书信集");
  assert.equal(plugin.libraryConfigError, null);
  assert.deepEqual(requests, [CATALOG_URL, CATALOG_URL, CATALOG_URL]);
  assert.equal(plugin.settings.libraryDefinition.projects[2].label, "书信集");
  view.onunload();
}

refreshDefinitions().then(run).catch((error) => { console.error(error); process.exitCode = 1; });
