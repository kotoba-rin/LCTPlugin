const { bilingualPaths, lessonParser, freudParser } = require("./bilingual-text");
const { FREUD_ID } = require("./freud-parser");

const LACAN_ID = /^s\d+[a-z]?-\d{2}-\d{4}$/;
const LACAN_VAULT = "Lacan-Chinese-Translation-Project";
const FREUD_VAULT = "Freud-Chinese-Translation-Project";
const INDEX_PATH = "references/lacan.json";
const PROTOCOL = "lct-segment";

function projectVault(id) {
  if (typeof id !== "string") return null;
  return FREUD_ID.test(id) ? FREUD_VAULT : LACAN_ID.test(id) ? LACAN_VAULT : null;
}

function segmentUri(id) {
  const vault = projectVault(id);
  if (!vault) throw new Error("无法识别分段 ID");
  // Only dispatch an ID. Never open an arbitrary path supplied by a URI or a reference file.
  return "obsidian://" + PROTOCOL + "?vault=" + vault + "&id=" + id;
}

// Recognize only links between the two projects. Resolve a validated ID
// against the current vault, never the arbitrary file path in an old URI.
function protocolSegmentId(href) {
  if (typeof href !== "string" || !/^obsidian:\/\/(?:lct-segment|open)\?/.test(href)) return null;
  let url;
  try { url = new URL(href); } catch { return null; }
  const vault = url.searchParams.get("vault");
  if (url.hostname === PROTOCOL) {
    const id = url.searchParams.get("id");
    return vault && vault === projectVault(id) ? id : null;
  }
  if (vault !== FREUD_VAULT) return null;
  const path = url.searchParams.get("file") || "";
  if (/(?:^|[\\/])notes[\\/]/i.test(path)) return null;
  const hash = url.hash || (path.includes("#") ? path.slice(path.lastIndexOf("#")) : "");
  const id = hash.replace(/^#\^?/, "");
  return FREUD_ID.test(id) ? id : null;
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

// Published reading editions can omit the seminar's "参读弗洛伊德" quotes
// along with the author's notes. Restore these links in the view only.
function indexSeminarReferences(backlinks) {
  const links = new Map();
  for (const [id, rows] of backlinks) {
    for (const row of rows) {
      if (!links.has(row.id)) links.set(row.id, []);
      links.get(row.id).push({ id, topic: row.topic });
    }
  }
  return links;
}

function renderSeminarReferences(host, block, links, catalog) {
  if (!links?.size || !block.ids?.some(id => links.has(id))) return;
  if (host.querySelector?.('[data-lct-freud-ref="' + block.primaryId + '"]')) return;
  const targets = new Map();
  for (const id of block.ids) {
    for (const ref of links.get(id) || []) targets.set(ref.id, ref.topic);
  }
  // A native quote can render in a separate Markdown section. Compare its
  // target against this entire logical block, not the surrounding DOM.
  const native = /(?:\]\(\s*<?|<|href\s*=\s*["'])(obsidian:\/\/(?:lct-segment|open)\?[^\s"'<>)]+)/g;
  for (const [, href] of block.markdown.matchAll(native)) {
    targets.delete(protocolSegmentId(href.replace(/&amp;/g, "&")));
  }
  if (!targets.size) return;
  const group = host.createEl("div", { cls: "lct-backlinks" });
  group.dataset.lctFreudRef = block.primaryId;
  for (const [id, topic] of targets) {
    const row = group.createEl("div");
    const title = findFreudLesson(catalog, id)?.title?.replace(/^.+? · /, "");
    row.createSpan({ text: "参读弗洛伊德　" });
    row.createEl("a", { text: (title ? "《" + title + "》· " : "") + (topic || id), attr: { href: segmentUri(id), title: id } });
  }
  return group;
}

// File names use volume and work numbers even when the translated title differs.
// Look up one work, then verify the exact ID in its source before changing views.
function findFreudWork(items, id, getPath) {
  if (projectVault(id) !== FREUD_VAULT) return null;
  const [kind, volume, work] = id.split("-");
  const slug = (volume === "nb" ? "19" : kind === "gw" ? work : volume) + "_GW-";
  const file = kind === "gw"
    ? "GW-" + work + (volume === "bib" ? "-Bibliographische-Anmerkung.md" : "-Vorwort-der-Herausgeber.md")
    : work + "-";
  const candidates = items.filter(item => {
    const path = getPath(item);
    if (!path?.includes("/translation/" + file) || !bilingualPaths(path)?.isFreud) return false;
    if (path.startsWith("texts/")) return path.startsWith("texts/" + slug);
    if (kind === "gw") return path.startsWith(volume === "bib" ? "appendices/bibliography/" : "appendices/translation/");
    return volume === "nb" && path.startsWith("supplement/" + slug);
  });
  const local = candidates.filter(item => getPath(item).startsWith("texts/"));
  const matches = local.length ? local : candidates;
  return matches.length === 1 ? matches[0] : null;
}

function findFreudLesson(catalog, id) {
  return findFreudWork(catalog?.seminars?.flatMap((volume) => volume.lessons) || [], id, (lesson) => lesson.translationPath);
}

function findFreudPath(vault, id, language = "translation") {
  const file = findFreudWork(vault.getMarkdownFiles(), id, (candidate) => candidate.path);
  if (!file) return null;
  const paths = bilingualPaths(file.path);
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

async function openFreudSegment(plugin, id, language = "translation", options) {
  if (!FREUD_ID.test(id)) throw new Error("无效的弗洛伊德段号");
  const { vault, workspace } = plugin.app;
  const active = workspace.activeLeaf;
  const view = active?.view;
  if (view?.freudLanes && view.scrollToSegment?.(id, language)) return;
  const translationPath = findFreudPath(vault, id);
  const paths = bilingualPaths(translationPath);
  const original = paths && vault.getAbstractFileByPath(paths.originalPath);
  const file = language === "original" && original ? original
    : translationPath && vault.getAbstractFileByPath(translationPath);
  if (!file) return plugin.missingCrossReference(id, language, options);
  const text = await vault.cachedRead(file);
  const blocks = freudParser.parse(text, file.path);
  const matches = blocks.filter((block) => block.ids.includes(id));
  if (matches.length !== 1) throw new Error("未找到分段或段号不唯一 " + id);
  if (workspace.activeLeaf !== active || active?.view !== view) return;
  // Keep older translation-only downloads readable until the next pair sync.
  const [block] = matches;
  if (!original) return plugin.openFreudTranslation(file, block.bodyLine ?? block.startLine);
  return openBilingualSegment(plugin, file.path, block.primaryId, language);
}

function freudLinkTarget(element) {
  let href = element?.getAttribute?.("data-href") || element?.getAttribute?.("href") || "";
  if (typeof href === "string") href = href.replace(/^app:\/\/obsidian\.md\/+/, "");
  if (typeof href !== "string" || /^(?:[a-z]+:|\/\/)/i.test(href)) return null;
  const hash = href.lastIndexOf("#");
  if (hash < 0) return null;
  const id = href.slice(hash + 1).replace(/^\^/, "").toLowerCase();
  if (!FREUD_ID.test(id)) return null;
  let path;
  try { path = decodeURIComponent(href.slice(0, hash)); } catch { return null; }
  if (/(?:^|[\\/])notes[\\/]/i.test(path)) return null;
  const original = /(?:^|\/)original\//.test(path) || (/appendices\//.test(path) && !/\/translation\//.test(path))
    || (!path.includes("/") && element.closest?.("[data-lct-freud-language]")?.dataset.lctFreudLanguage === "original");
  return { id, language: original ? "original" : "translation" };
}

function decorateSeminarReferences(element) {
  // New seminar references are directly usable lct-segment URIs. Upgrade
  // older links in the rendered page only, keeping the book title clickable.
  for (const a of element.querySelectorAll?.('a[href^="obsidian://open?"]') || []) {
    const id = protocolSegmentId(a.getAttribute("href"));
    if (!id) continue;
    a.setAttribute("href", segmentUri(id));
    if (a.hasAttribute?.("data-href")) a.setAttribute("data-href", segmentUri(id));
  }
}

const previewIndexes = new Map();

// Obsidian provides the whole document for each rendered section. Parse a
// given revision only once, and attach backlinks at the first visible line
// of a block, never at a metadata comment or a later translator's note.
function previewIndex(path, text, seminar) {
  const cached = previewIndexes.get(path);
  if (cached?.text === text) return cached;
  const lines = text.split(/\r?\n/);
  const blocks = (seminar ? lessonParser : freudParser).parse(text, path);
  const locations = new Map();
  const seen = new Set();
  const ambiguous = new Set();
  for (const block of blocks) {
    const { primaryId } = block;
    let { bodyLine } = block;
    if (seminar) {
      for (let n = block.startLine; n <= block.endLine; n++) {
        if (lines[n]?.replace(/<!--.*?-->/g, "").trim()) {
          bodyLine = n;
          break;
        }
      }
    }
    if (seen.has(primaryId)) ambiguous.add(primaryId);
    seen.add(primaryId);
    if (!Number.isInteger(bodyLine)) continue;
    locations.set(bodyLine, { id: primaryId, source: lines[bodyLine], block: seminar ? block : null });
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
  const pair = bilingualPaths(path);
  const seminar = pair?.isLesson;
  if (seminar && path !== pair.translationPath) return;
  if (!seminar && element.dataset) {
    element.dataset.lctFreudLanguage = pair?.originalPath === path ? "original" : "translation";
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
  const index = previewIndex(path, info.text, seminar);
  if (info.lineEnd > index.length) return;
  const rows = [];
  for (let line = info.lineStart; line <= info.lineEnd; line++) {
    const row = index.locations.get(line);
    if (row) rows.push(row);
  }
  const linked = rows.filter(({ id, block }) => !index.ambiguous.has(id) && (seminar
    ? block.ids.some(key => plugin.freudReferences?.has(key)) : plugin.lacanBacklinks.has(id)));
  if (!linked.length) return;
  const render = row => seminar ? plugin.renderFreudReferences(element, row.block) : plugin.renderLacanBacklinks(element, row.id);
  if (rows.length === 1) {
    render(linked[0]);
    return;
  }
  // A single blockquote can contain the head and multiple continuation
  // paragraphs. Both the source and the DOM must identify a unique paragraph.
  const paragraphs = Array.from(element.querySelectorAll("p, h1, h2, h3, h4, h5, h6"));
  const keys = rows.map((row) => paragraphKey(row.source));
  for (const row of linked) {
    const key = paragraphKey(row.source);
    if (!key || keys.filter((value) => value === key).length !== 1) continue;
    const hits = paragraphs.filter((p) => paragraphKey(p.textContent) === key);
    if (hits.length !== 1) continue;
    const details = render(row);
    if (details) hits[0].after(details);
  }
}

function showSegmentDialog(plugin, Obsidian) {
  const dialog = new Obsidian.Modal(plugin.app);
  dialog.titleEl.setText("定位到分段 ID");
  const { workspace } = plugin.app;
  const active = workspace.activeLeaf?.view?.lessonPaths?.() || bilingualPaths(workspace.getActiveFile?.()?.path);
  const freudExample = active ? active.isFreud : plugin.freudVault;
  const input = dialog.contentEl.createEl("input", {
    cls: "lct-segment-input", attr: { type: "text", placeholder: freudExample ? "freud-02-01-0295" : "s1-01-0005" },
  });
  const go = () => {
    const value = input.value.trim().split("#").pop().replace(/^\^/, "").toLowerCase();
    if (!FREUD_ID.test(value) && !LACAN_ID.test(value)) {
      new Obsidian.Notice("请输入完整的分段 ID");
      return;
    }
    void plugin.runWithNotice(() => plugin.openCrossReference(value), "定位分段失败");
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
  FREUD_ID, LACAN_ID, FREUD_VAULT, LACAN_VAULT, INDEX_PATH, PROTOCOL, projectVault, segmentUri, protocolSegmentId, readBacklinks,
  renderBacklinks, openBilingualSegment, openFreudSegment, findFreudPath, findFreudLesson, freudLinkTarget,
  decorateSeminarReferences, indexSeminarReferences, renderSeminarReferences, decorateFreudPreview, showSegmentDialog,
  previewIndex, paragraphKey,
};
