const { bilingualPaths, freudParser } = require("./bilingual-text");

const FREUD_ID = /^(?:freud-(?:\d{2}|nb)-\d{2}|gw-(?:ed|bib)-\d{2})-\d{4}$/;
const LACAN_ID = /^s\d+[a-z]?-\d{2}-\d{4}$/;
const LACAN_VAULT = "Lacan-Chinese-Translation-Project";
const FREUD_VAULT = "Freud-Chinese-Translation-Project";
const INDEX_PATH = "references/lacan.json";
const PROTOCOL = "lct-segment";

function segmentUri(id) {
  const vault = FREUD_ID.test(id) ? FREUD_VAULT : LACAN_ID.test(id) ? LACAN_VAULT : null;
  if (!vault) throw new Error("无法识别分段 ID");
  // Only dispatch an ID. Never open an arbitrary path supplied by a URI or a reference file.
  return "obsidian://" + PROTOCOL + "?vault=" + vault + "&id=" + id;
}

function readBacklinks(text) {
  const data = JSON.parse(text);
  if (data?.version !== 1 || !data.backlinks || Array.isArray(data.backlinks)
      || typeof data.backlinks !== "object") throw new Error("拉康引用索引格式有误");
  const links = new Map();
  for (const [id, rows] of Object.entries(data.backlinks)) {
    const seen = new Set();
    if (!FREUD_ID.test(id) || !Array.isArray(rows)) throw new Error("无效的弗洛伊德段号");
    for (const row of rows) {
      if (!LACAN_ID.test(row?.id) || typeof row.id !== "string" || seen.has(row.id)
          || typeof row.label !== "string" || typeof row.topic !== "string"
          || (row.preview !== undefined && typeof row.preview !== "string")) {
        throw new Error("拉康引用索引有误 " + id);
      }
      seen.add(row.id);
    }
    if (rows.length) links.set(id, rows);
  }
  return links;
}

function renderBacklinks(host, id, links) {
  const rows = links?.get(id);
  if (!rows?.length || host.querySelector?.(`[data-lct-backlinks="${id}"]`)) return;
  const details = host.createEl("details", { cls: "lct-backlinks" });
  details.dataset.lctBacklinks = id;
  details.open = rows.length <= 3;
  details.createEl("summary", { text: "拉康研讨班引用（" + rows.length + "）" });
  const list = details.createEl("ul");
  for (const ref of rows) {
    const item = list.createEl("li");
    const title = ref.preview ? ref.id + "\n" + ref.preview : ref.id;
    item.createEl("a", { text: ref.label, attr: { href: segmentUri(ref.id), title } });
    item.createSpan({ text: " · " + ref.topic });
  }
  return details;
}

// File names use volume and work numbers even when the translated title differs.
// Look up one work, then verify the exact ID in its source before changing views.
function findFreudPath(vault, id, language = "translation") {
  if (!FREUD_ID.test(id)) return null;
  const [kind, volume, work] = id.split("-");
  const prefix = kind === "gw"
    ? "appendices/" + (volume === "bib" ? "bibliography/" : "") + "translation/GW-" + work + "-"
    : (volume === "nb" ? "supplement/19" : "texts/" + volume) + "_GW-";
  const candidates = vault.getMarkdownFiles().filter(({ path }) =>
    path.startsWith(prefix) && (kind === "gw" || path.includes("/translation/" + work + "-"))
    && bilingualPaths(path)?.isFreud);
  if (candidates.length !== 1) return null;
  const paths = bilingualPaths(candidates[0].path);
  return language === "original" ? paths.originalPath : paths.translationPath;
}

async function openBilingualSegment(plugin, path, segmentId, language) {
  const { workspace } = plugin.app;
  const type = "lacan-bilingual-reading";
  const editing = (leaf) => plugin.translationInlineEditor?.isActiveWithin(leaf.view?.contentEl);
  const matches = (leaf) => {
    const pair = leaf.view?.lessonPaths?.();
    return pair && [pair.translationPath, pair.originalPath].includes(path) && !editing(leaf);
  };
  const active = workspace.activeLeaf;
  let leaf = active && matches(active) ? active : workspace.getLeavesOfType(type).find(matches);
  if (leaf) {
    // A background tab has no measurable paragraphs until Obsidian reveals it.
    // Reuse its rendered text, especially for volumes with thousands of pairs.
    if (leaf !== active) {
      await workspace.revealLeaf(leaf);
      if (!matches(leaf) || (workspace.activeLeaf !== active && workspace.activeLeaf !== leaf
          && workspace.getMostRecentLeaf?.() !== leaf)) return;
      // revealLeaf alone can leave keyboard shortcuts bound to the previous tab.
      workspace.setActiveLeaf(leaf, { focus: true });
    }
    if (leaf.view.scrollToSegment?.(segmentId, language)) return;
  } else {
    leaf = workspace.getLeaf(false);
    if (editing(leaf)) leaf = workspace.getLeaf("tab");
  }
  await leaf.setViewState({ type, active: true, state: {
    sourcePath: path, readingPosition: { segmentId, language },
  } });
}

async function openFreudSegment(plugin, id, language = "translation") {
  const { vault, workspace } = plugin.app;
  const active = workspace.activeLeaf;
  const view = active?.view;
  if (view?.freudLanes && view.scrollToSegment?.(id, language)) return;
  const translationPath = findFreudPath(vault, id);
  const paths = bilingualPaths(translationPath);
  const original = paths && vault.getAbstractFileByPath(paths.originalPath);
  const file = language === "original" && original ? original
    : translationPath && vault.getAbstractFileByPath(translationPath);
  if (!file) throw new Error("未找到对应的弗洛伊德作品 " + id);
  const text = await vault.cachedRead(file);
  const blocks = freudParser.parse(text, file.path);
  const matches = blocks.filter((block) => block.ids.includes(id));
  if (matches.length !== 1) throw new Error("未找到分段或段号不唯一 " + id);
  if (workspace.activeLeaf !== active || active?.view !== view) return;
  // The published supplement includes translations but omits local originals.
  const [block] = matches;
  if (!original) return plugin.openFreudTranslation(file, block.bodyLine ?? block.startLine);
  return openBilingualSegment(plugin, file.path, block.primaryId, language);
}

function freudLinkTarget(element) {
  const href = element?.getAttribute?.("data-href") || element?.getAttribute?.("href") || "";
  if (typeof href !== "string" || /^(?:[a-z]+:|\/\/)/i.test(href)) return null;
  const hash = href.lastIndexOf("#");
  if (hash < 0) return null;
  const id = href.slice(hash + 1).replace(/^\^/, "").toLowerCase();
  if (!FREUD_ID.test(id)) return null;
  const path = href.slice(0, hash);
  const original = /\/original\//.test(path) || (/appendices\//.test(path) && !/\/translation\//.test(path))
    || (!path.includes("/") && element.closest?.("[data-lct-freud-language]")?.dataset.lctFreudLanguage === "original");
  return { id, language: original ? "original" : "translation" };
}

function decorateSeminarReferences(element) {
  // New seminar references are directly usable lct-segment URIs. Upgrade
  // older links in the rendered page only, keeping the book title clickable.
  for (const a of element.querySelectorAll?.('a[href^="obsidian://open?"]') || []) {
    const url = new URL(a.getAttribute("href"));
    if (url.searchParams.get("vault") !== FREUD_VAULT) continue;
    const source = url.searchParams.get("file") || "";
    const id = (url.hash || source.slice(source.lastIndexOf("#"))).replace(/^#\^?/, "");
    if (!FREUD_ID.test(id)) continue;
    a.setAttribute("href", segmentUri(id));
    if (a.hasAttribute?.("data-href")) a.setAttribute("data-href", segmentUri(id));
  }
}

const previewIndexes = new Map();

// Obsidian provides the whole document for each rendered section. Parse a
// given revision only once, and attach backlinks at the first visible line
// of a block, never at a metadata comment or a later translator's note.
function previewIndex(path, text) {
  const cached = previewIndexes.get(path);
  if (cached?.text === text) return cached;
  const lines = text.split(/\r?\n/);
  const blocks = freudParser.parse(text, path);
  const locations = new Map();
  const seen = new Set();
  const ambiguous = new Set();
  for (const { primaryId, bodyLine } of blocks) {
    if (seen.has(primaryId)) ambiguous.add(primaryId);
    seen.add(primaryId);
    if (!Number.isInteger(bodyLine)) continue;
    locations.set(bodyLine, { id: primaryId, source: lines[bodyLine] });
  }
  const index = { text, locations, ambiguous, length: lines.length };
  previewIndexes.delete(path);
  previewIndexes.set(path, index);
  if (previewIndexes.size > 4) previewIndexes.delete(previewIndexes.keys().next().value);
  return index;
}

function paragraphKey(text) {
  return text.replace(/<!--.*?-->|<[^>]*>/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\^(?:freud|gw-bib|gw-ed)-[\w-]+\s*$/, "")
    .normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").slice(0, 96);
}

async function decorateFreudPreview(plugin, element, context) {
  const path = context.sourcePath;
  if (element.dataset) {
    element.dataset.lctFreudLanguage = bilingualPaths(path)?.originalPath === path ? "original" : "translation";
  }
  if (!plugin.lacanBacklinks?.size) return;
  let info = context.getSectionInfo?.(element);
  // During the first preview frame Obsidian can report an empty document.
  // Stop if it recycles the section for another source range in the meantime.
  for (let frame = 0; info?.text === "" && frame < 3; frame++) {
    await plugin.nextAnimationFrame();
    const current = context.getSectionInfo(element);
    if (!current || path !== context.sourcePath || current.lineStart !== info.lineStart || current.lineEnd !== info.lineEnd) return;
    info = current;
  }
  if (!info?.text || !Number.isInteger(info.lineStart) || !Number.isInteger(info.lineEnd)
      || info.lineStart < 0 || info.lineEnd < info.lineStart) return;
  const index = previewIndex(path, info.text);
  if (info.lineEnd > index.length) return;
  const rows = [];
  for (let line = info.lineStart; line <= info.lineEnd; line++) {
    const row = index.locations.get(line);
    if (row) rows.push(row);
  }
  const linked = rows.filter(({ id }) => !index.ambiguous.has(id) && plugin.lacanBacklinks.has(id));
  if (!linked.length) return;
  if (rows.length === 1) {
    plugin.renderLacanBacklinks(element, linked[0].id);
    return;
  }
  // A single blockquote can contain the head and multiple continuation
  // paragraphs. Both the source and the DOM must identify a unique paragraph.
  const paragraphs = Array.from(element.querySelectorAll("p, h1, h2, h3, h4, h5, h6"));
  const keys = rows.map((row) => paragraphKey(row.source));
  for (const { id, source } of linked) {
    const key = paragraphKey(source);
    if (!key || keys.filter((value) => value === key).length !== 1) continue;
    const hits = paragraphs.filter((p) => paragraphKey(p.textContent) === key);
    if (hits.length !== 1) continue;
    const details = plugin.renderLacanBacklinks(element, id);
    if (details) hits[0].after(details);
  }
}

function showSegmentDialog(plugin, Obsidian) {
  const dialog = new Obsidian.Modal(plugin.app);
  dialog.titleEl.setText("定位到分段 ID");
  const input = dialog.contentEl.createEl("input", {
    cls: "lct-segment-input", attr: { type: "text", placeholder: plugin.freudVault ? "freud-02-01-0295" : "s1-01-0005" },
  });
  const go = () => {
    const value = input.value.trim().split("#").pop().replace(/^\^/, "").toLowerCase();
    if (!FREUD_ID.test(value) && !LACAN_ID.test(value)) {
      new Obsidian.Notice("请输入完整的分段 ID");
      return;
    }
    const vault = plugin.app.vault.getName();
    if ((vault === FREUD_VAULT && LACAN_ID.test(value)) || (vault === LACAN_VAULT && FREUD_ID.test(value))) {
      const link = input.ownerDocument.createElement("a");
      link.href = segmentUri(value);
      link.click();
    } else {
      void plugin.runWithNotice(() => plugin.openCrossReference(value), "定位分段失败");
    }
    dialog.close();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) go();
  });
  dialog.contentEl.createEl("button", { text: "定位", cls: "mod-cta" }).addEventListener("click", go);
  dialog.open();
  input.focus();
}

module.exports = {
  FREUD_ID, LACAN_ID, FREUD_VAULT, INDEX_PATH, PROTOCOL, segmentUri, readBacklinks,
  renderBacklinks, openBilingualSegment, openFreudSegment, findFreudPath, freudLinkTarget,
  decorateSeminarReferences, decorateFreudPreview, showSegmentDialog,
};
