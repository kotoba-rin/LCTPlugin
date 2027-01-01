const assert = require("node:assert/strict");
const Module = require("node:module");
const { INDEX_PATH, FREUD_VAULT, LACAN_VAULT, segmentUri } = require("../src/freud-reading");

class TFile {
  constructor(path, id) {
    this.path = path;
    this.extension = "md";
    this.text = "<!-- id: " + id + " -->\n\n正文";
  }
}
const load = Module._load;
Module._load = function (request, ...args) {
  if (request === "obsidian") return {
    Plugin: class {}, FileView: class {}, ItemView: class {}, Component: class {},
    PluginSettingTab: class {}, Setting: class {}, Notice: class {}, TFile,
    BasesView: class {}, normalizePath: (value) => value,
  };
  if (request === "@codemirror/view") return {};
  return load.call(this, request, ...args);
};
const Plugin = require("../src/main");
Module._load = load;

const gw = "freud-02-01-0295";
const seminar = "s19b-01-0005";
const volume = "texts/02_GW-II-III_1900-1901";
const chinese = volume + "/translation/01-Die-Traumdeutung-1900.md";
const original = chinese.replace("/translation/", "/original/");
const lesson = "texts/s19b-exemple/translation/Leçon-01.md";
const index = JSON.stringify({ version: 1, backlinks: { [gw]: [{ id: seminar, label: "第1课", topic: "释梦" }] } });

async function setup(name) {
  let pending;
  const plugin = Object.create(Plugin.prototype);
  const actions = [], events = {}, links = {};
  const files = new Map([new TFile(chinese, gw), new TFile(original, gw), new TFile(lesson, seminar)]
    .map((file) => [file.path, file]));
  const leaf = { view: {}, setViewState: async (state) => actions.push(state.state) };
  const doc = {
    defaultView: { AbortController },
    addEventListener(type, listener) { links[type] = listener; },
    createElement: () => ({ click() { actions.push(this.href); } }),
  };
  const vault = {
    getName: () => name,
    getAllLoadedFiles: () => [...files.values()],
    getMarkdownFiles: () => [...files.values()],
    getAbstractFileByPath: path => path === volume ? { path } : files.get(path),
    cachedRead: async file => file.text,
    adapter: { exists: async path => path === INDEX_PATH, read: async () => index },
    on(type, handler) { events[type] = handler; },
  };
  const workspace = {
    activeLeaf: leaf, getLeaf: () => leaf, on() {}, containerEl: { ownerDocument: doc },
    onLayoutReady(handler) { handler(); },
    getLeavesOfType: () => [],
  };
  plugin.app = { workspace, vault };
  plugin.registerEvent = () => {};
  plugin.addCommand = ({ id }) => assert.notEqual(id, "go-to-segment-id",
    "cross-reference navigation does not need a manual segment ID command");
  plugin.registerMarkdownPostProcessor = handler => { events.preview = handler; };
  plugin.runWithNotice = action => pending = action();
  plugin.offerSegmentDownload = (id, language) => actions.push({ id, language });
  plugin.handleKnowledgeInternalLinkClick = () => false;
  plugin.registerObsidianProtocolHandler = (_, handler) => { events.protocol = handler; };
  await plugin.registerFreudReading();
  plugin.registerReadingLinkEvents();
  const click = async href => {
    let prevented = false;
    const anchor = { getAttribute: () => href };
    links.click({ target: { closest: selector => selector === "a" ? anchor : null },
      preventDefault() { prevented = true; }, stopPropagation() {} });
    await pending;
    return prevented;
  };
  return { plugin, vault, workspace, events, files, actions, click, ready: () => pending };
}

function node() {
  return {
    dataset: {}, children: [],
    querySelector(selector) {
      return this.children.find(child => selector === '[data-lct-freud-ref="' + child.dataset.lctFreudRef + '"]');
    },
    createEl(tag, opts = {}) {
      const child = { ...node(), tag, ...opts };
      this.children.push(child);
      return child;
    },
    createSpan(opts) { return this.createEl("span", opts); },
  };
}

async function readingEdition() {
  const { plugin, click, actions, events } = await setup("My Reader");
  const first = "s19b-01-0004";
  let text = "<!-- id: " + first + " -->\n<!-- ids: " + first + " " + seminar + " -->\n\n合并译文。";
  const context = { sourcePath: lesson, getSectionInfo: () => ({ text, lineStart: 3, lineEnd: 3 }) };
  plugin.projectCatalogs = { freud: { seminars: [{ lessons: [{ translationPath: chinese, title: "01 · 释梦" }] }] } };
  const host = node();
  await events.preview(host, context);
  await events.preview(host, context);
  assert.equal(host.children.length, 1, "render a single forward link group for merged IDs");
  const a = host.children[0].children[0].children[1];
  assert.equal(a.text, "《释梦》· 释梦");
  assert.ok(await click(a.attr.href));
  assert.equal(actions.pop().readingPosition.segmentId, gw);
  const native = node();
  text += "\n\n> 参读弗洛伊德　[《释梦》](" + segmentUri(gw) + ")";
  await events.preview(native, context);
  assert.equal(native.children.length, 0, "a native reference takes precedence");
  const extra = "freud-01-02-0002";
  plugin.libraryConfig = { index: true, segments: [
    { source: seminar, target: extra, label: "夏尔科" },
    { source: first, target: extra, label: "夏尔科" },
  ] };
  await plugin.reloadLacanBacklinks();
  await events.preview(native, context);
  await events.preview(native, context);
  assert.equal(native.children.length, 1);
  assert.equal(native.children[0].children.length, 1, "merged IDs sharing a target add just one link beside the native quote");
  assert.equal(native.children[0].children[0].children[1].attr.href, segmentUri(extra));
  text += "\n> [夏尔科](obsidian://open?vault=" + FREUD_VAULT + "&file=old.md%23%5E" + extra + ")";
  const both = node();
  await events.preview(both, context);
  assert.equal(both.children.length, 0, "legacy and current native links suppress their own targets only");
  const fr = node();
  await events.preview(fr, { ...context, sourcePath: lesson.replace("/translation/", "/original/") });
  assert.equal(fr.children.length, 0);
}

async function run() {
  await readingEdition();
  for (const name of ["My Reader", LACAN_VAULT, FREUD_VAULT]) {
    const { plugin, events, files, actions, click, ready } = await setup(name);
    assert.equal(plugin.freudVault, name === FREUD_VAULT, "mixed libraries remain usable after restart");
    assert.equal(plugin.lacanBacklinks.get(gw)[0].id, seminar);
    for (const [href, id, path, language] of [
      [segmentUri(gw), gw, chinese, "translation"],
      [segmentUri(seminar), seminar, lesson, "translation"],
      ["obsidian://open?vault=" + FREUD_VAULT + "&file=x.md#^" + gw, gw, chinese, "translation"],
      [original + "#" + gw, gw, original, "original"],
    ]) {
      assert.ok(await click(href));
      assert.deepEqual(actions.pop(), { sourcePath: path, readingPosition: { segmentId: id, language } });
    }
    assert.equal(await click("obsidian://lct-segment?vault=Other&id=" + gw), false);
    events.protocol({ vault: "Other", id: gw });
    assert.equal(actions.length, 0);
    events.protocol({ vault: name, id: gw });
    await ready();
    assert.equal(actions.pop().sourcePath, chinese);

    files.clear();
    if (name === "My Reader") {
      await click(original + "#" + gw);
      assert.deepEqual(actions.pop(), { id: gw, language: "original" });
      await click(segmentUri(seminar));
      assert.deepEqual(actions.pop(), { id: seminar, language: "translation" });
      for (const language of ["original", "translation"]) {
        await plugin.openSegmentId(seminar, lesson.replace("/translation/", "/" + language + "/"));
        assert.deepEqual(actions.pop(), { id: seminar, language }, "unresolved knowledge-card link");
      }
      await assert.rejects(plugin.openCrossReference(gw, "original", { offerDownload: false }), /请先/);
      assert.equal(actions.length, 0);
    } else {
      const id = name === FREUD_VAULT ? seminar : gw;
      await click(segmentUri(id));
      assert.equal(actions.pop(), segmentUri(id), "named vault may use its sibling when the work is missing");
    }
  }

  const { plugin, vault, workspace, events, ready } = await setup("My Reader");
  const updates = [];
  const editor = {};
  plugin.translationInlineEditor = { isActiveWithin: host => host === editor };
  workspace.getLeavesOfType = type => type === "markdown"
    ? [{ view: { file: { path: chinese }, previewMode: { rerender: () => updates.push("preview") } } },
      { view: { file: { path: lesson }, contentEl: editor, previewMode: { rerender: () => assert.fail("active editor") } } }]
    : [{ view: { lessonPaths: () => ({ isFreud: true }), render: () => updates.push("bilingual") } },
      { view: { lessonPaths: () => ({ isLesson: true }), render: () => updates.push("seminar") } }];
  vault.adapter.exists = async () => false;
  events.rename({ path: "other.json" }, INDEX_PATH);
  await ready();
  assert.equal(plugin.lacanBacklinks.size, 0);
  assert.deepEqual(updates, ["bilingual", "seminar", "preview"]);
  vault.adapter.exists = async () => true;
  events.create({ path: INDEX_PATH });
  await ready();
  assert.equal(plugin.lacanBacklinks.size, 1);

  let resume;
  const started = new Promise(resolve => {
    vault.adapter.read = () => new Promise(done => { resume = done; resolve(); });
  });
  events.modify({ path: INDEX_PATH });
  const old = ready();
  await started;
  vault.adapter.exists = async () => false;
  events.delete({ path: INDEX_PATH });
  await ready();
  resume(index);
  await old;
  assert.equal(plugin.lacanBacklinks.size, 0, "a late file read cannot resurrect a removed index");
  console.log("Mixed-vault Freud navigation and backlink refresh tests passed");
}

run().catch(error => { console.error(error); process.exitCode = 1; });
