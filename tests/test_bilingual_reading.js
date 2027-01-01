const assert = require("assert");
const Module = require("module");
const { SegmentParser } = require("../segment-ai/segment-parser");

const originalLoad = Module._load;
const markdownRenders = [];
const components = [];
let renderGate = null;

class MockElement {
  constructor(tag = "div", options = {}) {
    this.tag = tag;
    this.className = options.cls || "";
    this.textContent = options.text || "";
    this.attributes = options.attr || {};
    this.children = [];
    this.dataset = {};
    this.listeners = {};
    this.scrollTop = 0;
    this.ownerDocument = { createElement: (name) => new MockElement(name) };
  }

  get childNodes() { return this.children; }
  empty() { this.children = []; this.scrollTop = 0; }
  replaceChildren(...children) { this.empty(); this.children = children; }
  addClass(value) { this.className += ` ${value}`; }
  appendChild(child) { this.children.push(child); return child; }
  insertBefore(child, before) {
    this.children = this.children.filter((element) => element !== child);
    this.children.splice(this.children.indexOf(before), 0, child);
    return child;
  }
  querySelector(selector) { return this.children.find((child) => child.className === selector.slice(1)) || null; }
  remove() { this.removed = true; }
  createEl(tag, options) { return this.appendChild(new MockElement(tag, options)); }
  createDiv(options) { return this.createEl("div", options); }
  createSpan(options) { return this.createEl("span", options); }
  addEventListener(name, listener) { this.listeners[name] = listener; }
}

Module._load = function load(request, parent, isMain) {
  if (request === "obsidian") {
    return {
      ItemView: class {
        constructor(leaf) { this.leaf = leaf; this.contentEl = leaf.contentEl; }
        async setState() {}
      },
      FileView: class {
        constructor(leaf) { this.leaf = leaf; this.contentEl = leaf.contentEl; this.file = null; this.navigation = true; this.actions = []; }
        getState() { return { file: this.file?.path || "" }; }
        addAction(icon, title, callback) { this.actions.push({ icon, title, callback }); }
        async setState(state) {
          const file = this.plugin.app.vault.getAbstractFileByPath(state.file) || null;
          if (file !== this.file) {
            if (this.file) { await this.onUnloadFile(this.file); }
            this.file = file;
            if (file) { await this.onLoadFile(file); }
          }
        }
        async onRename() { this.nativeRenameTitle = this.getDisplayText(); }
        async onClose() { if (this.file) { await this.onUnloadFile(this.file); } this.file = null; this.nativeClosed = true; }
      },
      Component: class {
        constructor() { components.push(this); this.unloads = 0; }
        load() { this.loaded = true; }
        unload() { this.unloads += 1; }
      },
      Scope: class {
        constructor(parent) { this.parent = parent; this.keys = []; }
        register(modifiers, key, callback) { this.keys.push({ modifiers, key, callback }); }
      },
      MarkdownRenderer: {
        async render(app, markdown, element, sourcePath, component) {
          markdownRenders.push({ markdown, sourcePath, component });
          if (renderGate) { await renderGate; }
          element.textContent = markdown;
        },
      },
      normalizePath: (value) => value.replace(/\\/g, "/"),
    };
  }
  return originalLoad(request, parent, isMain);
};

const {
  LACAN_BILINGUAL_VIEW_TYPE,
  LacanBilingualReadingView,
  pairBilingualBlocks,
  blockReadingMarkdown,
} = require("../src/bilingual-reading-view");
Module._load = originalLoad;

const originalPath = "texts/s7-ethique/original/Leçon-01.md";
const translationPath = originalPath.replace("/original/", "/translation/");
const originalText = [
  "# Leçon 01 | 18 Novembre 1959",
  "<!-- id: s7-01-0001 -->",
  "Bonjour [^1]. ![figure](assets/figure.png)",
  "<!-- id: s7-01-0002 -->",
  "Deuxième.",
  "<!-- id: s7-01-0003 -->",
  "Troisième.",
  "[^1]: Note française.",
  "    Suite de la note.",
].join("\n\n");
const translationText = [
  "# 第一课",
  "<!-- id: s7-01-0001 -->",
  "你好 [^1]。",
  "> 注释保留。\n> $$a+b$$",
  "<!-- id: s7-01-0002 -->",
  "<!-- ids: s7-01-0002 s7-01-0003 -->",
  "合并译文。",
  "[^1]: 中文注释。",
].join("\n\n");

async function testReadingReload(plugin) {
  let paragraphTop = 300;
  let styled = true;
  const open = async (state) => {
    const root = new MockElement();
    root.clientHeight = 600;
    root.getBoundingClientRect = () => ({ top: 12, bottom: 12 + root.clientHeight, height: root.clientHeight });
    root.querySelectorAll = () => {
      const lanes = root.querySelector(".lacan-bilingual-pairs")?.children.flatMap((pair) => pair.children) || [];
      lanes.forEach((lane, i) => {
        lane.getBoundingClientRect = () => {
          const top = 12 + paragraphTop - (lanes.length - 1 - i) * 60 - root.scrollTop;
          const height = root.clientHeight ? 60 : 0;
          return { top, bottom: top + height, height };
        };
      });
      return lanes;
    };
    const observers = new Map();
    root.ownerDocument.defaultView = {
      getComputedStyle: () => ({ getPropertyValue: (name) => styled && name === "--lct-reader-ready" ? "1" : "" }),
      ResizeObserver: class {
        constructor(callback) { this.callback = callback; }
        observe(target) { observers.set(target, this.callback); }
        disconnect() { observers.clear(); }
      },
    };
    const view = new LacanBilingualReadingView({ contentEl: root }, plugin);
    await view.onOpen();
    await view.setState(state);
    return { view, root, resizeBody: () => observers.get(root.querySelector(".lacan-bilingual-pairs"))?.() };
  };

  const first = await open({ sourcePath: translationPath });
  first.root.scrollTop = 337;
  first.root.listeners.scroll?.();
  const saved = JSON.parse(JSON.stringify(first.view.getState()));
  assert.strictEqual(saved.readingPosition.language, "translation");
  assert.strictEqual(saved.readingPosition.segmentId, "s7-01-0002");
  styled = false;
  first.root.scrollTop = 0;
  first.root.listeners.scroll?.();
  assert.strictEqual(first.view.getState().scrollTop, 337, "removing the plugin stylesheet must not erase progress");
  await first.view.onClose();

  paragraphTop += 80;
  const { root, view, resizeBody } = await open(saved);
  assert.strictEqual(root.scrollTop, 0, "defer the jump until the new stylesheet is ready");
  await view.render();
  assert.deepStrictEqual(view.getState(), saved, "a second startup render must preserve the pending position");
  styled = true;
  resizeBody();
  assert.strictEqual(root.scrollTop, 417, "reload must retain the 37px offset inside the merged translation");
  root.listeners.scroll();
  paragraphTop += 385;
  resizeBody();
  assert.strictEqual(root.scrollTop, 802, "a late image above the paragraph moves the body without resizing the viewport");
  root.scrollTop = 815;
  root.listeners.scroll();
  resizeBody();
  assert.strictEqual(root.scrollTop, 815, "the reader's scroll takes priority over the restored offset");

  root.clientHeight = 0;
  root.scrollTop = 0;
  root.listeners.scroll();
  view.onResize();
  assert.strictEqual(view.getState().readingPosition.segmentId, "s7-01-0002", "a hidden tab retains its last visible paragraph");
  root.clientHeight = 600;
  view.onResize();
  assert.strictEqual(root.scrollTop, 815, "revealing the tab retains the latest manual offset");
  root.scrollTop = 0;
  root.listeners.scroll();
  resizeBody();
  assert.strictEqual(view.getState().scrollTop, 0, "scrolling to the top while visible clears the old position");
  assert.ok(!view.getState().readingPosition);
  await view.setState({ ...saved, readingPosition: { segmentId: "missing", language: "translation" } });
  assert.strictEqual(root.scrollTop, saved.scrollTop, "a removed target falls back to the saved pixel position");
  assert.notStrictEqual(view.getState().readingPosition?.segmentId, "missing");
  await view.onClose();
}

const run = async () => {
  const parser = new SegmentParser();
  const originals = parser.parse(originalText, originalPath);
  const translations = parser.parse(translationText, translationPath);
  const pairs = pairBilingualBlocks(originals, translations);
  assert.strictEqual(pairs.length, 2, "merged Chinese must appear once for both French segments");
  assert.deepStrictEqual(pairs[1].originals.map((block) => block.primaryId), ["s7-01-0002", "s7-01-0003"]);
  assert.deepStrictEqual(pairs[1].translations.map((block) => block.primaryId), ["s7-01-0002"]);
  assert.deepStrictEqual(pairs[1].ids, ["s7-01-0002", "s7-01-0003"]);
  assert.strictEqual(pairBilingualBlocks(originals, []).length, 3);
  assert.strictEqual(pairBilingualBlocks([], translations).length, 2);
  assert.throws(() => pairBilingualBlocks([originals[0], originals[0]], translations), /出现多次/);
  const prepared = blockReadingMarkdown(originals[0], originalText, "fr-s7-01-0001");
  assert.ok(prepared.includes("[^fr-s7-01-0001-1]: Note française."));
  assert.ok(prepared.includes("    Suite de la note."));
  assert.ok(!blockReadingMarkdown(originals[2], originalText, "fr-last").includes("Note française"));
  for (const wrapper of ["\n\n## Notes", "## Notes", "\n\n---\n\n## Notes"]) {
    assert.strictEqual(blockReadingMarkdown({ markdown: `Dernière phrase.${wrapper}\n\n[^1]: Note.` }, "[^1]: Note.", "last"), "Dernière phrase.");
  }
  assert.strictEqual(blockReadingMarkdown({ markdown: "Une section.\n\n## Notes\n\nAnnotation conservée." }, "", "body"), "Une section.\n\n## Notes\n\nAnnotation conservée.");
  const nestedFootnotes = "[^shared]: Note principale.[^nested]\n[^nested]: Suite.[^shared]\n[^unused]: Hors contexte.";
  const nestedReading = blockReadingMarkdown({ markdown: "Texte.[^shared]" }, nestedFootnotes, "fr-nested");
  assert.strictEqual(nestedReading, "Texte.[^fr-nested-shared]\n\n[^fr-nested-shared]: Note principale.[^fr-nested-nested]\n\n[^fr-nested-nested]: Suite.[^fr-nested-shared]");

  const files = new Map([
    [originalPath, { path: originalPath, extension: "md", content: originalText }],
    [translationPath, { path: translationPath, extension: "md", content: translationText }],
  ]);
  let modifyListener;
  let removedEvent = null;
  const aiCalls = [];
  const plugin = {
    settings: { segmentAiEnabled: true },
    app: { vault: {
      getAbstractFileByPath: (pathname) => files.get(pathname),
      cachedRead: async (file) => file.content,
      on: (name, listener) => { modifyListener = listener; return "modify-listener"; },
      offref: (ref) => { removedEvent = ref; },
    } },
    renderReadingToolbar() {},
    openMonolingualReading: (sourceView, path, options) => (
      sourceView.leaf.openFile(files.get(path), options)
    ),
    createSegmentAiPreviewControl: (pathname, id) => {
      const element = new MockElement("button", { text: "Ф" });
      element.listeners.click = () => aiCalls.push({ pathname, id });
      return element;
    },
  };
  const openedFiles = [];
  const restoredRoot = new MockElement();
  let restoredScrollTop = 0;
  Object.defineProperty(restoredRoot, "scrollTop", {
    get: () => restoredScrollTop,
    set: (value) => {
      restoredScrollTop = restoredRoot.children.some((element) => element.className === "lacan-bilingual-pairs") ? value : 0;
    },
  });
  const restoredView = new LacanBilingualReadingView({ contentEl: restoredRoot }, plugin);
  const referenceTargets = [];
  plugin.renderFreudReferences = (lane, block) => referenceTargets.push([lane.dataset.language, block.ids]);
  await restoredView.setState({ sourcePath: originalPath, scrollTop: 144 });
  delete plugin.renderFreudReferences;
  assert.deepStrictEqual(referenceTargets, [
    ["translation", ["s7-01-0001"]],
    ["translation", ["s7-01-0002", "s7-01-0003"]],
  ], "attach Freud references to the Chinese lane only and include merged IDs");
  assert.strictEqual(restoredRoot.scrollTop, 144, "restoration must wait until the scrollable lesson body exists");
  await restoredView.onClose();
  const { renderSeminarReferences, segmentUri } = require("../src/freud-reading");
  const native = "freud-02-01-0295", extra = "freud-01-02-0002";
  const links = new Map([
    ["s7-01-0002", [{ id: native }, { id: extra }]],
    ["s7-01-0003", [{ id: extra }]],
  ]);
  files.get(translationPath).content = translationText.replace("合并译文。",
    '合并译文。\n\n> [释梦](' + segmentUri(native) + ')');
  plugin.renderFreudReferences = (lane, block) => renderSeminarReferences(lane, block, links);
  const withReferences = new LacanBilingualReadingView({ contentEl: new MockElement() }, plugin);
  await withReferences.setState({ sourcePath: translationPath });
  const lanes = withReferences.contentEl.querySelector(".lacan-bilingual-pairs").children[1].children;
  const renderedLinks = lanes.flatMap(lane => lane.querySelector(".lct-backlinks")?.children || []);
  assert.deepStrictEqual(renderedLinks.map(row => row.children[1].attributes.href), [segmentUri(extra)],
    "a native reference must not hide a different configured target in bilingual reading");
  await withReferences.onClose();
  files.get(translationPath).content = translationText;
  delete plugin.renderFreudReferences;
  const hiddenRoot = new MockElement();
  const backgroundView = new LacanBilingualReadingView({ contentEl: hiddenRoot }, plugin);
  let visible = false;
  hiddenRoot.getBoundingClientRect = () => ({ top: 12, bottom: 612 });
  hiddenRoot.querySelectorAll = () => [{
    dataset: { segmentId: "s7-01-0002", segmentIds: "s7-01-0002 s7-01-0003", language: "translation" },
    getBoundingClientRect: () => ({ top: 312, bottom: 392, height: visible ? 80 : 0 }),
  }];
  const backlink = { segmentId: "s7-01-0003", language: "translation" };
  await backgroundView.setState({ sourcePath: translationPath, readingPosition: backlink });
  assert.deepStrictEqual(backgroundView.getState().readingPosition, backlink, "save the pending target while hidden");
  assert.strictEqual(hiddenRoot.scrollTop, 0);
  visible = true;
  backgroundView.onResize();
  assert.strictEqual(hiddenRoot.scrollTop, 300, "a backlink must locate a newly revealed seminar tab");
  assert.strictEqual(backgroundView.pendingReadingPosition, null);
  hiddenRoot.scrollTop = 364;
  backgroundView.onResize();
  assert.strictEqual(hiddenRoot.scrollTop, 364, "later resizes must not repeat the jump");
  const lastLane = hiddenRoot.querySelectorAll()[0];
  hiddenRoot.querySelectorAll = () => [{
    dataset: { segmentId: "s7-01-0001", segmentIds: "s7-01-0001", language: "original" },
    getBoundingClientRect: () => ({ top: -10, bottom: 190, height: 200 }),
  }, lastLane];
  let clamped = 364;
  Object.defineProperty(hiddenRoot, "scrollTop", {
    get: () => clamped, set: (value) => { clamped = Math.min(value, 400); },
  });
  assert.strictEqual(backgroundView.scrollToSegment("s7-01-0003"), true);
  assert.strictEqual(hiddenRoot.scrollTop, 400);
  assert.deepStrictEqual(backgroundView.getReadingPosition(), {
    segmentId: "s7-01-0002", segmentIds: ["s7-01-0002", "s7-01-0003"], language: "translation",
  }, "the selected paragraph at the end of a lesson takes priority over the first visible one");
  hiddenRoot.scrollTop = 350;
  assert.strictEqual(backgroundView.getReadingPosition().segmentId, "s7-01-0001", "scrolling releases the jump target");
  await backgroundView.onClose();
  await testReadingReload(plugin);
  markdownRenders.length = 0;
  components.length = 0;
  const leaf = { contentEl: new MockElement(), openFile: async (file, options) => openedFiles.push({ path: file.path, options }) };
  const view = new LacanBilingualReadingView(leaf, plugin);
  assert.strictEqual(view.navigation, true, "bilingual reading must retain file navigation");
  assert.strictEqual(view.getViewType(), LACAN_BILINGUAL_VIEW_TYPE);
  assert.strictEqual(typeof view.showSearch, "function", "Obsidian's Find command must be able to open search in the bilingual view");
  await view.onOpen();
  await view.setState({ sourcePath: translationPath, scrollTop: 81 });
  const searchActions = [];
  view.readingSearch = {
    isOpen: true,
    open: () => searchActions.push("open"),
    move: (direction) => searchActions.push(direction),
    close: () => searchActions.push("close"),
  };
  view.showSearch();
  const searchKey = (key, shift = false) => view.scope.keys.find((binding) => (
    binding.key === key && binding.modifiers.includes("Shift") === shift
  ));
  assert.strictEqual(searchKey("g").callback({}), false);
  assert.strictEqual(searchKey("g", true).callback({}), false);
  assert.strictEqual(searchKey("Escape").callback({ target: { closest: () => ({}) } }), undefined,
    "Escape inside an inline editor must remain available to cancel editing");
  assert.strictEqual(searchKey("Escape").callback({}), false);
  assert.deepStrictEqual(searchActions, ["open", 1, -1, "close"]);
  view.readingSearch.isOpen = false;
  assert.strictEqual(searchKey("g").callback({}), undefined, "closed find must not consume navigation keys");
  view.readingSearch = null;
  assert.strictEqual(view.file, files.get(translationPath), "native breadcrumbs must remain attached to the source markdown");
  assert.deepStrictEqual(view.getState(), { file: translationPath, sourcePath: translationPath, scrollTop: 81 });
  const pairsEl = leaf.contentEl.children.find((element) => element.className === "lacan-bilingual-pairs");
  assert.strictEqual(pairsEl.children.length, 2);
  assert.deepStrictEqual(pairsEl.children[1].children.map((element) => element.attributes.lang), ["fr", "fr", "zh"]);
  const firstPair = pairsEl.children[0];
  firstPair.children[0].children[0].children[1].listeners.click();
  firstPair.children[1].children[0].children[1].listeners.click();
  assert.deepStrictEqual(aiCalls, [
    { pathname: originalPath, id: "s7-01-0001" },
    { pathname: translationPath, id: "s7-01-0001" },
  ], "each language must pass its own source file to the Φ action");
  assert.strictEqual(markdownRenders.length, 5);
  assert.ok(markdownRenders.every((render) => !render.markdown.includes("<!--")));
  assert.ok(markdownRenders[0].markdown.includes("![figure](assets/figure.png)"));
  assert.strictEqual(markdownRenders[0].sourcePath, originalPath);
  assert.ok(markdownRenders[1].markdown.includes("> 注释保留。\n> $$a+b$$"));
  assert.ok(markdownRenders[1].markdown.includes("[^zh-s7-01-0001-1]: 中文注释。"));
  assert.strictEqual(leaf.contentEl.children[0].children[0].tag, "h1",
    "language options belong in the toolbar popup, leaving only the title in the reading header");
  assert.strictEqual(pairsEl.children[1].children[1].dataset.segmentId, "s7-01-0003",
    "each French lane must keep its exact ID within a merged pair");
  assert.strictEqual(pairsEl.children[1].children[2].dataset.segmentIds, "s7-01-0002 s7-01-0003");
  await view.openMonolingual(translationPath);
  await view.openMonolingual(originalPath);
  assert.deepStrictEqual(openedFiles.map((file) => file.path), [translationPath, originalPath], "language buttons must open their corresponding markdown in the same leaf");
  assert.strictEqual(view.actions.length, 1, "native header must retain a reading action");
  await view.actions[0].callback();
  assert.deepStrictEqual(openedFiles[2], { path: translationPath, options: { state: { mode: "preview" } } });

  leaf.contentEl.scrollTop = 0;
  assert.strictEqual(view.getState().scrollTop, 0, "scrolling to the top must override an older saved position");
  plugin.settings.segmentAiEnabled = false;
  await view.render();
  const noAiPairs = leaf.contentEl.children.find((element) => element.className === "lacan-bilingual-pairs");
  assert.strictEqual(noAiPairs.children[0].children[0].children[0].children.length, 1);
  assert.ok(components.slice(0, 5).every((component) => component.unloads === 1));
  assert.strictEqual(view.getState().scrollTop, 0);

  files.delete(translationPath);
  await view.render();
  const missingPairs = leaf.contentEl.children.find((element) => element.className === "lacan-bilingual-pairs");
  assert.strictEqual(missingPairs.children[0].children[1].children[0].textContent, "[没有对应中文译文]");
  files.set(translationPath, { path: translationPath, extension: "md", content: "<!-- id: s7-01-0001 -->\n\n<!-- untranslated -->" });
  await view.render();
  const untranslatedPairs = leaf.contentEl.children.find((element) => element.className === "lacan-bilingual-pairs");
  assert.strictEqual(untranslatedPairs.children[0].children[1].children[1].children[0].textContent, "[该段尚未翻译]");

  const childrenBeforeInlineEdit = [...leaf.contentEl.children];
  plugin.translationInlineEditor = { isActiveWithin: () => true };
  await view.render();
  assert.deepStrictEqual(leaf.contentEl.children, childrenBeforeInlineEdit, "file changes must not replace an active inline editor");
  assert.strictEqual(view.pendingInlineRefresh, true);
  plugin.translationInlineEditor.isActiveWithin = () => false;
  await view.render();
  assert.strictEqual(view.pendingInlineRefresh, false, "closing the editor lets deferred changes render");
  delete plugin.translationInlineEditor;

  // Like Chromium, clearing a scroll container clamps its position to zero.
  // Saving and the delayed vault modify event can refresh the same view together.
  leaf.contentEl.scrollTop = 640;
  let releaseOverlappingRender;
  renderGate = new Promise((resolve) => { releaseOverlappingRender = resolve; });
  const visibleLesson = [...leaf.contentEl.children];
  const firstRefresh = view.render();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(leaf.contentEl.children, visibleLesson, "a pending refresh must keep the mounted lesson visible");
  assert.strictEqual(leaf.contentEl.scrollTop, 640, "a pending refresh must keep the mounted lesson scrollable");
  const secondRefresh = view.render();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(leaf.contentEl.children, visibleLesson, "a newer refresh must leave the visible lesson intact until ready");
  releaseOverlappingRender();
  await Promise.all([firstRefresh, secondRefresh]);
  renderGate = null;
  assert.strictEqual(leaf.contentEl.scrollTop, 640, "overlapping save and file-change refreshes must retain the reading position");

  let finishScrolledRender;
  renderGate = new Promise((resolve) => { finishScrolledRender = resolve; });
  const scrolledRefresh = view.render();
  await new Promise((resolve) => setImmediate(resolve));
  leaf.contentEl.scrollTop = 420;
  finishScrolledRender();
  await scrolledRefresh;
  renderGate = null;
  assert.strictEqual(leaf.contentEl.scrollTop, 420, "scrolling during a refresh must retain the reader's latest position");

  let finishEditedRender;
  renderGate = new Promise((resolve) => { finishEditedRender = resolve; });
  const editedRefresh = view.render();
  await new Promise((resolve) => setImmediate(resolve));
  const lessonBeforeEditor = [...leaf.contentEl.children];
  const mountedComponents = [...view.markdownComponents];
  plugin.translationInlineEditor = { isActiveWithin: () => true };
  finishEditedRender();
  await editedRefresh;
  renderGate = null;
  assert.deepStrictEqual(leaf.contentEl.children, lessonBeforeEditor, "opening an editor during rendering must prevent replacement");
  assert.ok(mountedComponents.every((component) => component.unloads === 0), "discarding a staged render must keep mounted Markdown resources alive");
  assert.strictEqual(view.pendingInlineRefresh, true);
  delete plugin.translationInlineEditor;
  await view.render();

  let failRender;
  renderGate = new Promise((resolve, reject) => { failRender = reject; });
  const lessonBeforeFailure = [...leaf.contentEl.children];
  const componentsBeforeFailure = [...view.markdownComponents];
  const failedRefresh = view.render();
  await new Promise((resolve) => setImmediate(resolve));
  failRender(new Error("Markdown rendering failed"));
  await failedRefresh;
  renderGate = null;
  assert.deepStrictEqual(leaf.contentEl.children.slice(0, lessonBeforeFailure.length), lessonBeforeFailure, "failed rendering must retain the last readable lesson");
  assert.strictEqual(leaf.contentEl.scrollTop, 420);
  assert.ok(componentsBeforeFailure.every((component) => component.unloads === 0), "a failed staged render must not unload the visible lesson");

  let releaseRender;
  renderGate = new Promise((resolve) => { releaseRender = resolve; });
  const pending = view.render();
  await new Promise((resolve) => setImmediate(resolve));
  await view.onClose();
  releaseRender();
  await pending;
  renderGate = null;
  assert.strictEqual(removedEvent, "modify-listener");
  assert.ok(components.every((component) => component.unloads === 1), "closing during rendering must unload every Markdown component exactly once");
  assert.strictEqual(view.markdownComponents.size, 0);
  assert.strictEqual(view.nativeClosed, true, "closing must release native FileView resources");

  const nativeStateView = new LacanBilingualReadingView({ contentEl: new MockElement() }, plugin);
  await nativeStateView.setState({ file: originalPath, scrollTop: 30 });
  assert.strictEqual(nativeStateView.getState().sourcePath, originalPath, "native file-only history states must restore bilingual reading");
  await nativeStateView.setState({ file: originalPath, scrollTop: 46 });
  assert.strictEqual(nativeStateView.getState().scrollTop, 46, "same-file navigation must restore the requested position");
  nativeStateView.file.path = originalPath.replace("Leçon-01.md", "Leçon-02.md");
  await nativeStateView.onRename(nativeStateView.file);
  assert.strictEqual(nativeStateView.nativeRenameTitle, "Leçon-02 · 双语阅读", "native rename must update the tab title from the current source path");
  nativeStateView.file.path = originalPath;
  await nativeStateView.onClose();

  const navigationRoot = new MockElement();
  navigationRoot.getBoundingClientRect = () => ({ top: 100, bottom: 600 });
  navigationRoot.querySelectorAll = () => {
    const lanes = [];
    const visit = (element) => {
      if (element.dataset?.language) {
        const top = Number(element.dataset.segmentId.slice(-4)) * 200
          + (element.dataset.language === "translation" ? 60 : 0) - navigationRoot.scrollTop;
        element.getBoundingClientRect = () => ({ top: 100 + top, bottom: 160 + top, height: 60 });
        lanes.push(element);
      }
      element.children.forEach(visit);
    };
    navigationRoot.children.forEach(visit);
    return lanes;
  };
  const navigationView = new LacanBilingualReadingView({ contentEl: navigationRoot }, plugin);
  const readingPosition = { segmentId: "s7-01-0003", segmentIds: ["s7-01-0003"], language: "original" };
  await navigationView.onOpen();
  await navigationView.setState({ sourcePath: originalPath, readingPosition });
  assert.strictEqual(navigationRoot.scrollTop, 600, "opening bilingual reading must restore the requested segment after rendering");
  assert.deepStrictEqual(navigationView.getState().readingPosition, readingPosition,
    "history states retain the reading segment ID and language");
  await navigationView.onClose();

  const articlePath = "texts/Écricts/translation/Article-30.md";
  const frenchPath = articlePath.replace("/translation/", "/original/");
  for (const [path, content] of [
    [frenchPath, "<!-- id-prefix: ecrits-30 -->\n<!-- id: ecrits-30-0001 -->\nUn.\n<!-- id: ecrits-30-0002 -->\nDeux."],
    [articlePath, "<!-- id: ecrits-30-0001 -->\n<!-- ids: ecrits-30-0001 ecrits-30-0002 -->\n一、二。"],
  ]) files.set(path, { path, extension: "md", content });
  plugin.settings.segmentAiEnabled = true;
  const edits = [];
  plugin.bindTranslationBlockEditing = (_body, path, id) => edits.push({ path, id });
  const articleView = new LacanBilingualReadingView({ contentEl: new MockElement() }, plugin);
  await articleView.setState({ file: articlePath });
  assert.strictEqual(articleView.getState().sourcePath, articlePath);
  assert.strictEqual(articleView.lessonPaths().originalPath, frenchPath);
  const articlePairs = articleView.contentEl.querySelector(".lacan-bilingual-pairs").children;
  assert.strictEqual(articlePairs.length, 1);
  assert.deepStrictEqual(articlePairs[0].children.map((lane) => lane.children[1].textContent), ["Un.", "Deux.", "一、二。"]);
  assert.ok(articlePairs[0].children.every((lane) => lane.children[0].children.length === 1),
    "the lesson-only AI action must not appear on books");
  assert.deepStrictEqual(edits, [{ path: articlePath, id: "ecrits-30-0001" }]);
  await articleView.setState({ sourcePath: frenchPath });
  assert.strictEqual(articleView.lessonPaths().translationPath, articlePath);
  assert.strictEqual(articleView.getDisplayText(), "Article-30 · 双语阅读");
  files.get(frenchPath).content = "<!-- id: preface -->\nPréface.\n<!-- id: appendice -->\nAppendice.";
  files.get(articlePath).content = "<!-- id: preface -->\n前言。\n<!-- id: appendice -->\n附录。";
  await articleView.render();
  assert.deepStrictEqual(articleView.contentEl.querySelector(".lacan-bilingual-pairs").children.map((pair) => (
    pair.dataset.segmentId
  )), ["preface", "appendice"], "the chapter's source order wins over alphabetical IDs");
  files.get(frenchPath).content = "# Lettre\n\nCher ami.";
  files.get(articlePath).content = "---\nsource_language: fr\n---\n# 信\n\n亲爱的朋友。";
  edits.length = 0;
  await articleView.render();
  const whole = articleView.contentEl.querySelector(".lacan-bilingual-pairs").children;
  assert.equal(whole.length, 1);
  assert.deepStrictEqual(whole[0].children.map((lane) => lane.children[1].textContent),
    ["# Lettre\n\nCher ami.", "# 信\n\n亲爱的朋友。"]);
  assert.equal(whole[0].dataset.segmentId, undefined);
  assert.deepStrictEqual(edits, [], "do not invent editable segment IDs for whole documents");
  const chapterPath = "texts/german-book/original/Erster-Teil.md";
  const chinesePath = chapterPath.replace("/original/", "/translation/");
  files.set(chapterPath, { path: chapterPath, extension: "md", content: "<!-- source-language: de -->\nDer Traum." });
  files.set(chinesePath, { path: chinesePath, extension: "md", content: "梦。" });
  plugin.projectCollections = { example: { language: "de", volumes: [{ slug: "german-book" }] } };
  await articleView.setState({ sourcePath: chinesePath });
  assert.strictEqual(articleView.originalLabel, "德语原文");
  const germanPair = articleView.contentEl.querySelector(".lacan-bilingual-pairs").children[0];
  assert.deepStrictEqual(germanPair.children.map(lane => lane.attributes.lang), ["de", "zh"]);
  delete plugin.projectCollections;
  await articleView.onClose();
  delete plugin.bindTranslationBlockEditing;
  plugin.settings.segmentAiEnabled = false;

  const invalid = new LacanBilingualReadingView({ contentEl: new MockElement() }, plugin);
  await invalid.setState({ sourcePath: "../texts/s7/original/Leçon-01.md" });
  assert.strictEqual(invalid.getState().sourcePath, "");
  assert.ok(invalid.contentEl.children[0].textContent.includes("双语阅读"));
  await invalid.onClose();

  const footnoteSource = (language) => Array.from({ length: 160 }, (_, index) => (
    `<!-- id: s7-01-${String(index + 1).padStart(4, "0")} -->\n${language} ${index}.[^shared]`
  )).join("\n\n") + `\n\n${nestedFootnotes}`;
  const largeOriginal = footnoteSource("Français");
  const largeTranslation = footnoteSource("中文");
  files.get(originalPath).content = largeOriginal;
  files.get(translationPath).content = largeTranslation;
  const scans = new Map([[largeOriginal, 0], [largeTranslation, 0]]);
  const matchAll = String.prototype.matchAll;
  const largeView = new LacanBilingualReadingView({ contentEl: new MockElement() }, plugin);
  const renderStart = markdownRenders.length;
  try {
    String.prototype.matchAll = function (...args) {
      const value = String(this);
      if (scans.has(value)) scans.set(value, scans.get(value) + 1);
      return matchAll.apply(this, args);
    };
    await largeView.setState({ sourcePath: originalPath });
  } finally {
    String.prototype.matchAll = matchAll;
    await largeView.onClose();
  }
  assert.deepStrictEqual([...scans.values()], [1, 1], "a render scans each complete file for footnotes once");
  const largeRenders = markdownRenders.slice(renderStart);
  assert.strictEqual(largeRenders.length, 320);
  assert.ok(largeRenders[0].markdown.includes("[^fr-s7-01-0001-shared]: Note principale."));
  assert.ok(largeRenders[1].markdown.includes("[^zh-s7-01-0001-nested]: Suite."));
  assert.ok(largeRenders.every(({ markdown }) => !markdown.includes("Hors contexte")), "cached definitions remain scoped to references in each block");
  console.log("bilingual reading tests passed");
};

run().catch((error) => { console.error(error); process.exitCode = 1; });
