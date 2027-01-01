const { Component, FileView, MarkdownRenderer, Scope, normalizePath } = require("obsidian");
const { bilingualPaths, readBilingualText } = require("./bilingual-text");
const { BilingualReadingSearch } = require("./bilingual-reading-search");
const { BILINGUAL_LANES, captureBilingualReadingPosition, restoreBilingualReadingPosition } = require("./reading-position");

const LACAN_BILINGUAL_VIEW_TYPE = "lacan-bilingual-reading";
const FOOTNOTE_DEFINITION_RE = /^ {0,3}\[\^([^\]\n]+)\]:[^\n]*(?:\n(?:[ \t]*\n)*(?: {2,}|\t)[^\n]*)*/gm;

// Connected ID groups keep merged translations together without repeating them.
function pairBilingualBlocks(originalBlocks, translationBlocks, preserveOrder = false, originalLabel = "法语原文") {
  const nodes = [
    ...originalBlocks.map((block) => ({ block, language: "original" })),
    ...translationBlocks.map((block) => ({ block, language: "translation" })),
  ];
  const parents = nodes.map((_, index) => index);
  const find = (index) => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  };
  const byId = new Map();
  const seenPerLanguage = { original: new Set(), translation: new Set() };
  nodes.forEach(({ block, language }, index) => {
    for (const id of block.ids) {
      if (seenPerLanguage[language].has(id)) {
        throw new Error(`分段 ID ${id} 在${language === "original" ? originalLabel : "中文译文"}中出现多次。`);
      }
      seenPerLanguage[language].add(id);
      if (byId.has(id)) {
        parents[find(index)] = find(byId.get(id));
      } else {
        byId.set(id, index);
      }
    }
  });

  const groups = new Map();
  nodes.forEach(({ block, language }, index) => {
    const key = find(index);
    if (!groups.has(key)) {
      groups.set(key, { ids: [], originals: [], translations: [] });
    }
    const group = groups.get(key);
    group[language === "original" ? "originals" : "translations"].push(block);
    group.ids.push(...block.ids.filter((id) => !group.ids.includes(id)));
  });
  // Chapter IDs can be words like "preface" and "appendix", not an ordering key.
  if (preserveOrder && [...groups.values()].every((group) => group.originals.length)) {
    return [...groups.values()];
  }
  const compareId = (left, right) => left.localeCompare(right, "en", { numeric: true });
  return [...groups.values()].map((group) => ({
    ...group,
    ids: group.ids.sort(compareId),
  })).sort((left, right) => compareId(left.ids[0], right.ids[0]));
}

function collectFootnoteDefinitions(fileText) {
  return new Map(Array.from(
    String(fileText || "").matchAll(FOOTNOTE_DEFINITION_RE),
    (match) => [match[1], match[0].trimEnd()]
  ));
}

function blockReadingMarkdown(block, fileText, namespace, definitions = collectFootnoteDefinitions(fileText)) {
  const sourceMarkdown = String(block.markdown || "");
  const hasLocalFootnoteDefinitions = Array.from(sourceMarkdown.matchAll(FOOTNOTE_DEFINITION_RE)).length > 0;
  let markdown = sourceMarkdown
    .replace(FOOTNOTE_DEFINITION_RE, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (hasLocalFootnoteDefinitions) {
    // Some source lessons glue the notes heading directly to the final sentence.
    markdown = markdown.replace(/(?:\n[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*\n)?(?:\n[ \t]*)?#{1,6}[ \t]+Notes[ \t]*#*[ \t]*$/i, "").trimEnd();
  }
  const references = Array.from(markdown.matchAll(/\[\^([^\]\n]+)\](?!:)/g), (match) => match[1]);
  const appended = [];
  const included = new Set();
  for (const id of references) {
    if (included.has(id) || !definitions.has(id)) {
      continue;
    }
    included.add(id);
    const definition = definitions.get(id);
    appended.push(definition);
    references.push(...Array.from(definition.matchAll(/\[\^([^\]\n]+)\](?!:)/g), (match) => match[1]));
  }
  if (appended.length) {
    markdown += `\n\n${appended.join("\n\n")}`;
  }
  return markdown.replace(/\[\^([^\]\n]+)\]/g, (_, id) => `[^${namespace}-${id}]`);
}

// Large GW volumes contain thousands of pairs. Keep plain paragraphs as real
// searchable DOM, reserving MarkdownRenderer for anything with possible markup.
function plainParagraph(markdown) {
  return !/[\r\n\x60*_#<>$~|^\\&=\[\]@%]|:\/\/|\bwww\.|^(?:[-+]|\d+[.)]\s)/i.test(markdown);
}

function segmentKey(value) {
  return String(value || "").trim().replace(/^#?\^?/, "").toLowerCase();
}

class LacanBilingualReadingView extends FileView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.allowNoFile = true;
    this.sourcePath = "";
    this.lastReading = { scrollTop: 0 };
    this.pendingReadingPosition = null;
    this.originalLanguage = "fr";
    this.originalLabel = "法语原文";
    this.freudLanes = null;
    this.onReadingScroll = () => {
      this.readingSnapshot();
      if (!this.pendingReadingPosition) this.plugin.app.workspace?.requestSaveLayout?.();
    };
    this.renderToken = 0;
    this.markdownComponents = new Set();
    this.refreshTimer = null;
    this.modifyEvent = null;
    this.closed = false;
    this.readingSearch = null;
    this.scope = new Scope(plugin.app.scope);
    for (const [modifiers, key, action] of [
      [["Mod"], "g", () => this.readingSearch.move(1)],
      [["Mod", "Shift"], "g", () => this.readingSearch.move(-1)],
      [[], "Escape", () => this.readingSearch.close()],
    ]) {
      this.scope.register(modifiers, key, (event) => {
        if (!this.readingSearch?.isOpen || event.isComposing
          || event.target?.closest?.(".lacan-translation-inline-editor")) return;
        action();
        return false;
      });
    }
    this.addAction("book-open", "打开当前文本的单语阅读视图", () => (
      this.openMonolingual(this.sourcePath, { state: { mode: "preview" } })
    ));
  }

  getViewType() {
    return LACAN_BILINGUAL_VIEW_TYPE;
  }

  getDisplayText() {
    const filename = this.sourcePath.split("/").pop()?.replace(/\.md$/i, "");
    return filename ? `${filename} · 双语阅读` : "双语阅读";
  }

  getIcon() {
    return "languages";
  }

  // Obsidian's Find command dispatches to the active view's showSearch method.
  showSearch() {
    if (this.closed) return;
    if (!this.readingSearch) this.readingSearch = new BilingualReadingSearch(this);
    this.readingSearch.open();
  }

  contentRoot() {
    return this.contentEl
      || this.containerEl?.querySelector?.(".view-content")
      || this.containerEl?.children?.[1];
  }

  getState() {
    const { scrollTop, position, offset } = this.readingSnapshot();
    return {
      ...super.getState(),
      sourcePath: this.sourcePath,
      scrollTop,
      ...(position ? { readingPosition: position, readingOffset: offset } : {}),
    };
  }

  getReadingPosition() {
    return this.readingSnapshot().position || null;
  }

  canMeasure(root) {
    if (!root || root.hidden || root.clientHeight === 0) return false;
    // Obsidian removes the stylesheet before asking for the outgoing state
    // and can create the next view before the stylesheet is attached again.
    const style = root.ownerDocument?.defaultView?.getComputedStyle?.(root);
    return style?.getPropertyValue?.("--lct-reader-ready") !== "";
  }

  readingSnapshot() {
    if (this.pendingReadingPosition) return this.pendingReadingPosition;
    const root = this.contentRoot();
    if (this.lastReading.scrollTop === root?.scrollTop || !this.canMeasure(root)) return this.lastReading;
    const snapshot = { scrollTop: root.scrollTop };
    snapshot.position = captureBilingualReadingPosition(root, (lane, offset) => {
      snapshot.lane = lane;
      snapshot.offset = offset;
    }, this.freudLanes?.ordered);
    this.lastReading = snapshot;
    return snapshot;
  }

  rememberJump(root, position, lane, offset) {
    this.pendingReadingPosition = null;
    // Keep the requested target even if the page end clamps the scroll.
    this.lastReading = { scrollTop: root.scrollTop, position, lane, offset };
  }

  scrollToSegment(segmentId, language = "translation", segmentIds = [], offset = 0) {
    const root = this.contentRoot();
    const id = segmentKey(segmentId);
    if (!root || !id || this.closed) return false;
    if (!this.freudLanes) {
      return restoreBilingualReadingPosition(root, { segmentId: id, segmentIds, language },
        (position, lane) => this.rememberJump(root, position, lane, offset), offset);
    }
    const { original, translation } = this.freudLanes;
    const preferred = language === "original" ? original : translation;
    const other = preferred === translation ? original : translation;
    const ids = [id, ...(Array.isArray(segmentIds) ? segmentIds.map(segmentKey) : [])];
    const lane = ids.map((key) => preferred.get(key)).find(Boolean)
      || ids.map((key) => other.get(key)).find(Boolean);
    const rect = lane?.getBoundingClientRect?.();
    if (!rect?.height) return false;
    if (id.endsWith("-title")) {
      root.scrollTop = 0;
      this.rememberJump(root, null);
      return true;
    }
    root.scrollTop += rect.top - root.getBoundingClientRect().top - offset;
    this.rememberJump(root, {
      segmentId: lane.dataset.segmentId,
      segmentIds: lane.dataset.segmentIds.split(" "),
      language: lane.dataset.language,
    }, lane, offset);
    return true;
  }

  followFreudNote(event) {
    const link = event.target?.closest?.("a");
    const lane = link?.closest?.(".lacan-bilingual-language");
    if (!lane) return;
    const ref = [link.getAttribute("data-href"), link.getAttribute("href")].find((value) => value?.startsWith("#"));
    // Both languages use the same fragment names. Resolve within this view
    // before Obsidian's link handler can open a different Markdown leaf.
    if (!ref || !this.scrollToSegment(ref, lane.dataset.language)) return;
    event.preventDefault();
    event.stopPropagation();
  }

  restorePendingPosition() {
    if (this.closed || this.committedToken !== this.renderToken) return;
    const root = this.contentRoot();
    if (!this.canMeasure(root)) {
      this.pendingReadingPosition ||= this.lastReading;
      return;
    }
    if (this.pendingReadingPosition) {
      const { scrollTop, position, offset } = this.pendingReadingPosition;
      if (position && this.scrollToSegment(position.segmentId, position.language, position.segmentIds, offset)) return;
      // Distinguish a hidden body from a paragraph removed by a file edit.
      const firstLane = position && root.querySelectorAll?.(BILINGUAL_LANES)[0];
      if (firstLane?.getBoundingClientRect().height === 0) return;
      root.scrollTop = scrollTop;
      this.pendingReadingPosition = null;
      this.lastReading = { scrollTop: 0 };
      this.readingSnapshot();
      return;
    }
    // Images and backlinks can move a paragraph without resizing the pane.
    // A scroll since the last measurement always takes precedence.
    const saved = this.lastReading;
    if (!saved.lane || root.scrollTop !== saved.scrollTop) return;
    const rect = saved.lane.getBoundingClientRect();
    if (!rect.height) return;
    const shift = rect.top - root.getBoundingClientRect().top - saved.offset;
    if (Math.abs(shift) >= 0.5) {
      root.scrollTop += shift;
      saved.scrollTop = root.scrollTop;
    }
  }

  onResize() {
    super.onResize?.();
    this.restorePendingPosition();
  }

  async setState(state = {}, result) {
    const candidate = String(state.sourcePath || state.file || "").replace(/\\/g, "/");
    const paths = bilingualPaths(candidate);
    this.sourcePath = paths ? normalizePath(candidate) : "";
    this.committedToken = null;
    const position = state.readingPosition || (state.segmentId ? {
      segmentId: state.segmentId,
      language: this.sourcePath === paths?.originalPath ? "original" : "translation",
    } : null);
    this.pendingReadingPosition = {
      scrollTop: Math.max(0, Number(state.scrollTop) || 0),
      position,
      offset: Number.isFinite(state.readingOffset) ? state.readingOffset : 0,
    };
    const previousFile = this.file;
    await super.setState({ ...state, file: this.sourcePath }, result || {});
    // FileView only calls onLoadFile when the file changes.
    if (this.file === previousFile || !this.file) {
      await this.render();
    }
    this.plugin.renderReadingToolbar();
  }

  async onLoadFile(file) {
    this.sourcePath = bilingualPaths(file.path) ? file.path : "";
    await this.render();
  }

  async onUnloadFile() {
    this.renderToken += 1;
    this.unloadMarkdown();
  }

  async onRename(file) {
    if (file === this.file) {
      this.sourcePath = bilingualPaths(file.path) ? file.path : "";
    }
    await super.onRename(file);
    if (file === this.file) {
      await this.render();
      this.plugin.renderReadingToolbar();
    }
  }

  async openMonolingual(path, options) {
    return this.plugin.openMonolingualReading(this, path, options);
  }

  renderTitle(host, title, language) {
    const note = language && title.match(/\[([^\]]+)\]\((#freud-[\w-]+)\)|<a href="(#freud-[\w-]+)">([^<]+)<\/a>/);
    host.textContent = note ? title.slice(0, note.index) : title;
    if (!note) return;
    const href = note[2] || note[3];
    const link = host.createEl("a", { text: note[1] || note[4], attr: { href } });
    link.addEventListener("click", (event) => {
      if (this.scrollToSegment(href, language)) event.preventDefault();
    });
    const suffix = title.slice(note.index + note[0].length);
    if (suffix) host.createSpan({ text: suffix });
  }

  async onOpen() {
    this.closed = false;
    this.contentRoot()?.addEventListener("scroll", this.onReadingScroll, { passive: true });
    if (!this.modifyEvent && this.plugin.app.vault.on) {
      this.modifyEvent = this.plugin.app.vault.on("modify", (file) => {
        const paths = this.lessonPaths();
        if (file?.path !== paths?.originalPath && file?.path !== paths?.translationPath) {
          return;
        }
        clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => {
          this.refreshTimer = null;
          void this.render();
        }, 180);
      });
    }
    await this.render();
  }

  async onClose() {
    this.closed = true;
    this.contentRoot()?.removeEventListener?.("scroll", this.onReadingScroll);
    this.renderToken += 1;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.readingSearch?.destroy();
    this.readingSearch = null;
    if (this.modifyEvent) {
      this.plugin.app.vault.offref?.(this.modifyEvent);
      this.modifyEvent = null;
    }
    this.unloadMarkdown();
    await super.onClose();
  }

  lessonPaths() {
    return bilingualPaths(this.sourcePath);
  }

  unloadMarkdown() {
    this.readingObserver?.disconnect();
    this.readingObserver = null;
    this.freudLanes = null;
    this.lastReading = { scrollTop: 0 };
    for (const component of this.markdownComponents) {
      component.unload();
    }
    this.markdownComponents.clear();
  }

  async render() {
    const rootEl = this.contentRoot();
    if (this.closed || !rootEl) {
      return;
    }
    if (this.plugin.translationInlineEditor?.isActiveWithin(rootEl)) {
      this.pendingInlineRefresh = true;
      return;
    }
    const token = ++this.renderToken;
    const paths = this.lessonPaths();
    // Keep the current lesson mounted until the asynchronous Markdown work ends.
    // A second refresh must never capture a position clamped by a partial page.
    const stagingEl = rootEl.ownerDocument.createElement("div");
    const rendered = {
      markdownComponents: new Set(),
      isLesson: paths?.isLesson,
      originalLabel: "法语原文",
      originalLanguage: "fr",
    };
    let committed = false;
    try {
      const data = await readBilingualText(this.plugin.app.vault, paths, this.plugin.projectCollections);
      if (this.closed || token !== this.renderToken) {
        return;
      }
      if (this.plugin.translationInlineEditor?.isActiveWithin(rootEl)) {
        this.pendingInlineRefresh = true;
        return;
      }
      if (!data) {
        stagingEl.createDiv({ cls: "lacan-bilingual-empty", text: "请从成对的原文或中文译文打开双语阅读。" });
      } else {
        const { originalText, translationText, originals, translations, wholeText } = data;
        rendered.originalLanguage = data.originalLanguage;
        rendered.originalLabel = data.originalLabel;
        if (data.isFreud) {
          rendered.freudLanes = { original: new Map(), translation: new Map(), ordered: [] };
        }
        if (!wholeText) {
          const headerEl = stagingEl.createDiv({ cls: "lacan-bilingual-header" });
          const [original, translation] = [originalText, translationText].map((text) => text.match(/^#\s+(.+)$/m)?.[1]);
          const title = original || translation || this.sourcePath.split("/").pop().replace(/\.md$/i, "");
          const heading = headerEl.createEl("h1");
          this.renderTitle(heading, title, data.isFreud && (original ? "original" : "translation"));
          if (data.isFreud && translation && translation !== title) {
            const chinese = heading.createSpan({ cls: "lct-freud-title-zh", attr: { lang: "zh" } });
            this.renderTitle(chinese, translation, "translation");
          }
          const sources = new Map();
          for (const [block, path] of [[originals[0], paths.originalPath], [translations[0], paths.translationPath]]) {
            if (block?.witnessNote && !sources.has(block.witnessNote)) sources.set(block.witnessNote, path);
          }
          for (const [note, path] of sources) {
            const host = headerEl.createDiv({ cls: "lct-freud-witness markdown-rendered" });
            await this.renderMarkdown(note, host, path, rendered);
            if (this.closed || token !== this.renderToken) return;
          }
        }
        const pairs = wholeText ? [{ originals, translations }]
          : pairBilingualBlocks(originals, translations, !paths.isLesson, rendered.originalLabel);
        const originalDefinitions = collectFootnoteDefinitions(originalText);
        const translationDefinitions = collectFootnoteDefinitions(translationText);
        if (!pairs.length) {
          stagingEl.createDiv({ cls: "lacan-bilingual-empty", text: "没有找到可供双语阅读的分段。" });
        }
        const pairsEl = stagingEl.createDiv({ cls: "lacan-bilingual-pairs" });
        if (rendered.freudLanes) {
          pairsEl.dataset.lctFreud = "true";
          pairsEl.addEventListener("click", (event) => this.followFreudNote(event), true);
        }
        rendered.largeVolume = data.isFreud && pairs.length >= 250;
        let lastYield = Date.now();
        for (const pair of pairs) {
          if (rendered.largeVolume && Date.now() - lastYield >= 16) {
            // Yield to the app between batches, including when all renderers
            // resolve immediately and would otherwise starve navigation.
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (this.closed || token !== this.renderToken) return;
            lastYield = Date.now();
          }
          const pairEl = pairsEl.createEl("section", { cls: "lacan-bilingual-pair" });
          if (pair.ids) pairEl.dataset.segmentId = pair.ids[0];
          for (const [language, blocks, text, sourcePath, definitions] of [
            ["original", pair.originals, originalText, paths.originalPath, originalDefinitions],
            ["translation", pair.translations, translationText, paths.translationPath, translationDefinitions],
          ]) {
            if (!blocks.length) {
              const laneEl = pairEl.createDiv({ cls: `lacan-bilingual-language is-${language}`, attr: { lang: language === "original" ? rendered.originalLanguage : "zh" } });
              laneEl.createDiv({ cls: "lacan-bilingual-empty", text: language === "original" ? `[没有对应${rendered.originalLabel}]` : "[没有对应中文译文]" });
            }
            for (const block of blocks) {
              await this.renderBlock(pairEl, language, block, text, sourcePath, rendered, definitions);
              if (this.closed || token !== this.renderToken) {
                return;
              }
            }
          }
        }
      }
      // The old page stays interactive while rendering. Do not replace an editor
      // opened in that time, or restore a scroll position the reader has left.
      if (this.plugin.translationInlineEditor?.isActiveWithin(rootEl)) {
        this.pendingInlineRefresh = true;
        return;
      }
      const { scrollTop, position, offset } = this.readingSnapshot();
      this.pendingReadingPosition = { scrollTop, position, offset };
      this.pendingInlineRefresh = false;
      this.readingSearch?.clearMatches();
      this.unloadMarkdown();
      rootEl.addClass("lacan-bilingual-view");
      if (rendered.freudLanes) rootEl.dataset.lctFreud = "true";
      else delete rootEl.dataset.lctFreud;
      rootEl.replaceChildren(...stagingEl.childNodes);
      this.originalLabel = rendered.originalLabel;
      this.originalLanguage = rendered.originalLanguage;
      this.freudLanes = rendered.freudLanes || null;
      this.markdownComponents = rendered.markdownComponents;
      this.committedToken = token;
      committed = true;
      const Observer = rootEl.ownerDocument.defaultView?.ResizeObserver;
      if (Observer) {
        this.readingObserver = new Observer(() => this.restorePendingPosition());
        this.readingObserver.observe(rootEl);
        for (const child of rootEl.children) this.readingObserver.observe(child);
      }
      this.restorePendingPosition();
      this.readingSearch?.refresh();
    } catch (error) {
      if (!this.closed && token === this.renderToken) {
        rootEl.createDiv({ cls: "lacan-bilingual-error", text: `双语阅读加载失败：${error.message || error}` });
      }
    } finally {
      if (!committed) {
        for (const component of rendered.markdownComponents) component.unload();
      }
    }
  }

  async renderMarkdown(markdown, host, sourcePath, rendered) {
    const component = new Component();
    component.load();
    rendered.markdownComponents.add(component);
    await MarkdownRenderer.render(this.plugin.app, markdown, host, sourcePath, component);
  }

  async renderBlock(pairEl, language, block, fileText, sourcePath, rendered, definitions) {
    const isOriginal = language === "original";
    const code = isOriginal ? block.originalLanguage || rendered.originalLanguage : "zh";
    const label = isOriginal ? block.originalLabel || rendered.originalLabel : "中文译文";
    const laneEl = pairEl.createDiv({ cls: `lacan-bilingual-language is-${language}`, attr: { lang: code } });
    if (block.primaryId) {
      laneEl.dataset.segmentId = block.primaryId;
      laneEl.dataset.segmentIds = block.ids.join(" ");
      if (rendered.freudLanes) {
        rendered.freudLanes.ordered.push(laneEl);
        for (const id of block.ids) rendered.freudLanes[language].set(segmentKey(id), laneEl);
      }
    }
    laneEl.dataset.language = language;
    const headerEl = laneEl.createDiv({ cls: "lacan-bilingual-language-header" });
    headerEl.createSpan({ cls: "lacan-bilingual-language-label", text: label });
    const canAnnotate = block.primaryId && (rendered.isLesson || rendered.freudLanes);
    if (rendered.freudLanes && block.primaryId && !this.plugin.settings.segmentAiEnabled) {
      headerEl.createSpan({ cls: "lct-freud-id", text: block.primaryId });
    }
    if (rendered.freudLanes && block.noteHead && block.noteAnchor) {
      headerEl.createEl("a", { text: "返回正文", attr: { href: `#${block.noteAnchor}` } });
    }
    if (canAnnotate && this.plugin.settings.segmentAiEnabled) {
      headerEl.appendChild(this.plugin.createSegmentAiPreviewControl(sourcePath, block.primaryId));
    }
    if (canAnnotate && !isOriginal && this.plugin.createReadingNotePreviewControl) {
      headerEl.appendChild(this.plugin.createReadingNotePreviewControl(sourcePath, block.primaryId));
    }
    const bodyEl = laneEl.createDiv({ cls: "lacan-bilingual-content markdown-rendered" });
    if (!isOriginal && block.primaryId) this.plugin.bindTranslationBlockEditing?.(bodyEl, sourcePath, block.primaryId);
    const markdown = blockReadingMarkdown(block, fileText, `${code}-${block.primaryId || "document"}`, definitions);
    if (!markdown) {
      bodyEl.createDiv({ cls: "lacan-bilingual-empty", text: !isOriginal && /<!--\s*untranslated\s*-->/i.test(block.markdown) ? "[该段尚未翻译]" : "[该段暂无正文]" });
    } else if (rendered.largeVolume && plainParagraph(markdown)) {
      bodyEl.createEl("p", { text: markdown });
    } else {
      await this.renderMarkdown(markdown, bodyEl, sourcePath, rendered);
    }
    if (rendered.freudLanes && !isOriginal && block.primaryId) {
      this.plugin.renderLacanBacklinks?.(laneEl, block.primaryId);
    } else if (rendered.isLesson && !isOriginal && block.primaryId) {
      this.plugin.renderFreudReferences?.(laneEl, block);
    }
    // Both files can repeat the same empty HTML anchors. Keep one target per pair.
    if (!isOriginal && !rendered.isLesson) {
      for (const anchor of bodyEl.querySelectorAll?.("a[id]:empty") || []) {
        if (block.ids?.includes(anchor.id)) anchor.removeAttribute("id");
      }
    }
  }
}

module.exports = {
  LACAN_BILINGUAL_VIEW_TYPE,
  LacanBilingualReadingView,
  pairBilingualBlocks,
  blockReadingMarkdown,
};
