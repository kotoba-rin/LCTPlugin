const assert = require("node:assert/strict");
const Module = require("node:module");

// A deterministic vertical layout for testing both languages of the same ID.
let root;
let markdownRenders = 0;
let styleReads = 0;
let rectReads = 0;
const doc = {
  createElement: (tag) => new Element(tag),
  createRange: () => ({
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
    setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; },
  }),
  defaultView: {
    getComputedStyle() { styleReads++; return {}; },
    MutationObserver: class {
      constructor(onChange) { this.onChange = onChange; }
      observe() {}
      disconnect() {}
    },
  },
};

class Element {
  constructor(tag = "div", { cls, text, attr } = {}) {
    this.ownerDocument = doc;
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.className = cls || "";
    this.attributes = attr || {};
    this.dataset = {};
    this.listeners = {};
    this.scrollTop = 0;
    this.value = "";
    this.textContent = text;
  }
  set textContent(text) {
    this.childNodes = text ? [{ parentElement: this, nodeType: 3, nodeValue: text, textContent: text }] : [];
  }
  get textContent() { return this.childNodes.map((child) => child.textContent).join(""); }
  addClass(cls) { this.className += " " + cls; }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key]; }
  appendChild(child) { this.childNodes.push(child); child.parentElement = this; return child; }
  insertBefore(child) { this.childNodes.unshift(child); }
  remove() {}
  focus() {}
  select() {}
  replaceChildren(...children) {
    this.childNodes = [];
    for (const child of children) this.appendChild(child);
    this.querySelectorAll(".lacan-bilingual-language").forEach((lane, i) => { lane.offset = (i + 1) * root.laneHeight; });
  }
  createEl(tag, options) { return this.appendChild(new Element(tag, options)); }
  createSpan(options) { return this.createEl("span", options); }
  createDiv(options) { return this.createEl("div", options); }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  matches(selector) {
    if (selector === ".lacan-bilingual-language[data-segment-id]") {
      return this.matches(".lacan-bilingual-language") && !!this.dataset.segmentId;
    }
    return selector === this.tagName.toLowerCase()
      || (selector.startsWith(".") && this.className.split(" ").includes(selector.slice(1)));
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector); }
  querySelectorAll(selector) {
    const hits = [];
    for (const child of this.childNodes) {
      if (child.nodeType !== 1) continue;
      if (child.matches(selector)) hits.push(child);
      hits.push(...child.querySelectorAll(selector));
    }
    return hits;
  }
  getBoundingClientRect() {
    rectReads++;
    const top = 10 + (this === root ? 0 : this.offset - root.scrollTop);
    const height = root.hidden ? 0 : root.laneHeight;
    return { top, bottom: top + height, height };
  }
}

const load = Module._load;
Module._load = function (name, ...args) {
  if (name !== "obsidian") return load.call(this, name, ...args);
  return {
    FileView: class {
      constructor() { this.containerEl = new Element(); this.contentEl = this.containerEl.appendChild(root); }
      getState() { return {}; }
      async setState() {}
      async onClose() {}
      addAction() {}
    },
    Scope: class { register() {} },
    Component: class { load() {} unload() {} },
    MarkdownRenderer: {
      async render(app, markdown, body) {
        markdownRenders++;
        body.textContent = markdown;
        const href = markdown.match(/href="(#[^"]+)"/)?.[1];
        const dataHref = markdown.match(/\]\((#[^)]+)\)/)?.[1];
        if (href || dataHref) body.createEl("a", { attr: href ? { href } : { "data-href": dataHref } });
      },
    },
    normalizePath: (path) => path,
  };
};
const { LacanBilingualReadingView } = require("../src/bilingual-reading-view");
Module._load = load;

const original = "texts/02_GW-II-III_1900-1901/original/01-Die-Traumdeutung-1900.md";
const translation = original.replace("/original/", "/translation/");
const bodyId = "freud-02-01-0119";
const noteId = "freud-02-01-1557";
const continuation = "freud-02-01-1558";
const last = "freud-02-01-1559";

function fixture(chinese, extra) {
  return [
    chinese ? '# 释梦<a href="#' + noteId + '">[注1]</a>' : "# Die Traumdeutung[¹](#" + noteId + ")",
    "<!-- source-language: de -->",
    "<!-- id: " + bodyId + " -->",
    '<a id="freud-02-01-title"></a>',
    chinese ? '正文<a href="#' + noteId + '">[注1]</a>' : "Text[¹](#" + noteId + ")",
    "<!-- id: " + noteId + " -->",
    "<!-- gw-note-anchor: " + bodyId + " -->",
    "> [1](#" + bodyId + ") " + (chinese ? "原注" : "Anmerkung"),
    "> <!-- id: " + continuation + " -->",
    "> <!-- gw-note-anchor: " + bodyId + " -->",
    "> <!-- gw-note-head: " + noteId + " -->",
    "> " + (chinese ? "续注中可查找格列佛" : "Gullivers Reisen"),
    "<!-- id: " + last + " -->",
    "<!-- source-language: en -->",
    chinese ? "英文段" : "English passage.",
    ...Array.from({ length: extra }, (_, i) => "<!-- id: freud-02-01-" + (3000 + i) + " -->\n"
      + (chinese ? "后文" : "Absatz ") + i),
  ].join("\n\n");
}

function setup(extra = 0) {
  root = new Element();
  root.laneHeight = 80;
  markdownRenders = 0;
  const backlinks = [];
  const actions = { edit: [], ai: [], notes: [] };
  const texts = new Map([[original, fixture(false, extra)], [translation, fixture(true, extra)]]);
  const view = new LacanBilingualReadingView({}, {
    app: {
      vault: {
        getAbstractFileByPath: (path) => texts.has(path) && { path, extension: "md" },
        cachedRead: ({ path }) => texts.get(path),
      },
    },
    settings: { segmentAiEnabled: true },
    bindTranslationBlockEditing(host, path, id) {
      assert.ok(host.matches(".lacan-bilingual-content"));
      actions.edit.push([path, id]);
    },
    createSegmentAiPreviewControl(path, id) {
      actions.ai.push([path, id]);
      return new Element("button", { text: id });
    },
    createReadingNotePreviewControl(path, id) {
      actions.notes.push([path, id]);
      return new Element("button", { text: "笔记" });
    },
    renderReadingToolbar() {},
    renderLacanBacklinks(host, id) {
      assert.equal(host.dataset.language, "translation");
      assert.ok(host.childNodes.at(-1).matches(".lacan-bilingual-content"));
      backlinks.push(id);
      host.createDiv({ text: "相关研讨班" });
    },
  });
  return { view, backlinks, actions, texts };
}

async function testSupplement() {
  const { view, actions, texts } = setup();
  const de = "supplement/19_GW-Nachtragsband_1885-1938/original/01-Bericht.md";
  const zh = de.replace("/original/", "/translation/");
  const id = "freud-nb-01-0001";
  const source = "> **底本与校订**　[手稿](https://www.freudedition.net/) · 待校订";
  const meta = "\n\n" + source + "\n\n<!-- id: " + id + " -->\n\n";
  texts.set(de, "# Bericht\n<!-- text-status: original-unverified -->" + meta + "Berlin");
  texts.set(zh, "# 报告" + meta + "柏林");
  await view.setState({ sourcePath: zh, readingPosition: { segmentId: id, language: "original" } });
  assert.equal(view.freudLanes.original.get(id).getAttribute("lang"), "de");
  assert(view.freudLanes.original.get(id).textContent.includes("Berlin"));
  assert(view.freudLanes.translation.get(id).textContent.includes("柏林"));
  assert.equal(root.querySelectorAll(".lct-freud-witness")[0].textContent, source);
  assert.equal(root.textContent.split("底本与校订").length, 2, "the two source citations render once");
  assert.deepEqual(actions.edit, [[zh, id]]);
  assert(view.scrollToSegment(id, "translation"));
  assert.equal(view.getReadingPosition().language, "translation");
  texts.set(zh, texts.get(zh).replace("手稿", "另一来源"));
  await view.setState({ sourcePath: de });
  assert.equal(root.querySelectorAll(".lct-freud-witness").length, 2, "keep distinct editorial notes");
  await view.onClose();
}

async function testParagraphLanguages() {
  for (const sourcePath of [original, translation]) {
    const { view, texts } = setup(1);
    const source = texts.get(original)
      .replace("Text[¹]", "<!-- source-language: it -->\nTesto[¹]")
      .replace("> [1]", "<!-- source-language: la -->\n> [1]")
      .replace("> Gullivers Reisen", "> <!-- source-language: grc -->\n> λόγος");
    texts.set(original, source);
    await view.setState({ sourcePath });
    for (const [id, code, label] of [
      [bodyId, "it", "意大利语原文"], [noteId, "la", "拉丁语原文"],
      [continuation, "grc", "古希腊语原文"], [last, "en", "英语原文"],
      ["freud-02-01-3000", "de", "德语原文"],
    ]) {
      const lane = view.freudLanes.original.get(id);
      assert.equal(lane.getAttribute("lang"), code, id);
      assert.ok(lane.textContent.startsWith(label), id);
      const zh = view.freudLanes.translation.get(id);
      assert.equal(zh.getAttribute("lang"), "zh");
      assert.ok(zh.textContent.startsWith("中文译文"));
    }
    await view.onClose();
  }
}

async function testNavigation() {
  const { view, backlinks, actions } = setup();
  root.hidden = true;
  await view.setState({ sourcePath: translation, segmentId: continuation });
  assert.equal(root.dataset.lctFreud, "true", root.textContent);
  assert.equal(root.scrollTop, 0);
  assert.equal(view.getState().readingPosition.segmentId, continuation);
  root.hidden = false;
  view.onResize();
  assert.equal(root.scrollTop, 480);
  assert.equal(view.getState().readingPosition.segmentId, continuation);
  assert.equal(view.getState().readingPosition.language, "translation");
  assert.deepEqual(backlinks, [bodyId, noteId, continuation, last]);
  assert.deepEqual(actions.ai, backlinks.flatMap(id => [[original, id], [translation, id]]));
  assert.deepEqual(actions.edit, backlinks.map(id => [translation, id]));
  assert.deepEqual(actions.notes, actions.edit);
  assert.equal(view.originalLabel, "德语原文");
  const { original: de, translation: zh } = view.freudLanes;
  assert.equal(de.get(bodyId).getAttribute("lang"), "de");
  assert.equal(de.get(last).getAttribute("lang"), "en");
  assert.ok(de.get(last).textContent.startsWith("英语原文"));
  assert.equal(zh.get(last).getAttribute("lang"), "zh");
  const pairs = root.querySelectorAll(".lacan-bilingual-pairs")[0];
  const click = (target) => {
    const event = { target, preventDefault() { this.handled = true; }, stopPropagation() {} };
    pairs.listeners.click(event);
    return Boolean(event.handled);
  };
  for (const [lanes, start] of [[de, 80], [zh, 160]]) {
    assert.ok(click(lanes.get(bodyId).querySelectorAll("a")[0]));
    assert.equal(root.scrollTop, start + 160);
    assert.ok(click(lanes.get(noteId).querySelectorAll("a")[0]));
    assert.equal(root.scrollTop, start);
    assert.ok(click(lanes.get(continuation).querySelectorAll("a")[0]));
    assert.equal(root.scrollTop, start);
  }
  const otherFile = zh.get(bodyId).createEl("a", { attr: { href: "other.md#" + noteId } });
  assert.equal(click(otherFile), false);
  assert.equal(view.scrollToSegment("#^" + last), true);
  assert.equal(root.scrollTop, 640);
  assert.equal(view.scrollToSegment("missing"), false);
  const title = root.querySelectorAll("h1")[0];
  assert.doesNotMatch(title.textContent, /#freud-/);
  assert.equal(title.querySelectorAll(".lct-freud-title-zh")[0].textContent, "释梦[注1]");
  title.querySelectorAll("a")[0].listeners.click({ preventDefault() {} });
  assert.equal(root.scrollTop, 240);
  title.querySelectorAll("a")[1].listeners.click({ preventDefault() {} });
  assert.equal(root.scrollTop, 320);
  assert.equal(view.getReadingPosition().language, "translation");
  assert.equal(view.scrollToSegment("freud-02-01-title"), true);
  assert.equal(root.scrollTop, 0);
  view.plugin.settings.segmentAiEnabled = false;
  await view.setState({ sourcePath: original, readingPosition: { segmentId: noteId, language: "original" } });
  assert.equal(actions.ai.length, 8);
  assert.equal(actions.notes.length, 8);
  assert.equal(root.querySelectorAll(".lct-freud-id").length, 8, "keep selectable IDs when AI is off");
  assert.equal(root.scrollTop, 240);
  await view.onClose();
  assert.equal(view.scrollToSegment(bodyId), false);
}

async function testLongVolume() {
  const { view, backlinks } = setup(2100);
  await view.onOpen();
  await view.setState({ sourcePath: original, segmentId: "freud-02-01-5099" });
  assert.equal(backlinks.length, 2104);
  assert.equal(new Set(backlinks).size, 2104);
  assert.equal(root.scrollTop, 4207 * 80);
  assert.equal(view.getReadingPosition().language, "original");
  assert.equal(markdownRenders, 6, "only the two note links and four blockquotes need Markdown rendering");
  assert.ok(view.scrollToSegment(continuation));
  assert.equal(root.scrollTop, 480);
  view.showSearch();
  const search = view.readingSearch;
  const find = (query) => {
    search.input.value = query;
    search.input.listeners.input();
    return search.matches.length;
  };
  assert.doesNotMatch(search.input.placeholder, /中法/);
  assert.equal(find("gullivers"), 1);
  const reads = styleReads;
  assert.equal(find("格列佛"), 1);
  assert.equal(find("后文2099"), 1);
  assert.equal(find("相关研讨班"), 0);
  assert.equal(styleReads, reads, "typing should reuse the read-only text index");
  view.freudLanes.translation.get(continuation).querySelectorAll(".lacan-bilingual-content")[0].textContent = "更新";
  search.observer.onChange();
  assert.equal(find("更新"), 1);
  assert.equal(find("格列佛"), 0);
  search.close();

  const id = "freud-02-01-4900";
  root.scrollTop = view.freudLanes.translation.get(id).offset + 27.5;
  rectReads = 0;
  root.listeners.scroll();
  const state = view.getState();
  assert.equal(state.readingPosition.segmentId, id);
  assert.equal(state.readingPosition.language, "translation");
  assert.ok(rectReads < 40, `capturing a long volume measured ${rectReads} rectangles`);
  await view.onClose();

  const { view: reopened } = setup(2100);
  root.laneHeight = 110;
  await reopened.onOpen();
  await reopened.setState(state);
  const lane = reopened.freudLanes.translation.get(id);
  assert.equal(lane.getBoundingClientRect().top - root.getBoundingClientRect().top, -27.5);
  await reopened.onClose();
}

testNavigation().then(testSupplement).then(testParagraphLanguages).then(testLongVolume).then(() => console.log("Freud bilingual view tests passed"))
  .catch((error) => { console.error(error); process.exitCode = 1; });
