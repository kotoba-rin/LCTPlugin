const { indexTranslationSource } = require("./translation-inline-source");
const { bilingualPaths, freudParser } = require("./bilingual-text");
const { paragraphKey } = require("./freud-reading");

const bindings = new WeakMap();
const sourceIndexes = new Map();
const EXCLUDED_TARGETS = [
  "a", "button", "input", "textarea", "select", ".lct-backlinks",
  "[contenteditable='true']", ".cm-editor", ".markdown-source-view",
  ".internal-embed", ".markdown-embed", ".footnotes", ".footnote-ref", ".footnote-backref",
  ".lacan-bilingual-view", ".lacan-bilingual-content", ".lacan-translation-inline-editor",
  ".lacan-segment-ai-control", ".lacan-segment-note-actions",
  ".lacan-segment-preview-popover", ".lacan-french-lookup",
].join(", ");

function asElement(node) {
  return node?.nodeType === 3 ? node.parentElement : node;
}

function sectionInfo(context, element) {
  try {
    const info = context?.getSectionInfo?.(element);
    if (typeof info?.text !== "string" || !Number.isInteger(info.lineStart) || !Number.isInteger(info.lineEnd)) return null;
    if (info.lineStart < 0 || info.lineEnd < info.lineStart) return null;
    return info;
  } catch (_) {
    return null;
  }
}

function sourceIndex(source, sourcePath) {
  const cached = sourceIndexes.get(sourcePath);
  if (cached?.source === source) return cached;
  const index = indexTranslationSource(source, bilingualPaths(sourcePath)?.isFreud ? freudParser : undefined);
  sourceIndexes.delete(sourcePath);
  sourceIndexes.set(sourcePath, index);
  if (sourceIndexes.size > 4) sourceIndexes.delete(sourceIndexes.keys().next().value);
  return index;
}

function intersectsBody(info, snapshot) {
  return snapshot.bodyRanges.some((range) => range.startLine <= info.lineEnd && range.endLine >= info.lineStart);
}

function resolveSnapshot(info, sourcePath, readSegment, target) {
  const { markers, readSegment: readIndexed } = sourceIndex(info.text, sourcePath);
  // Include the preceding segment when a section begins on another marker's line.
  let low = 0;
  let high = markers.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (markers[mid].line < info.lineStart) low = mid + 1;
    else high = mid;
  }
  const found = [];
  for (let index = Math.max(0, low - 1); index < markers.length; index += 1) {
    const { line, primaryId } = markers[index];
    if (line > info.lineEnd) break;
    let snapshot;
    try {
      snapshot = readSegment ? readSegment(info.text, primaryId) : readIndexed(primaryId);
    } catch (_) {
      // A duplicate ID in this section must not redirect edits to its neighbor.
      if (!markers[index + 1] || markers[index + 1].line > info.lineStart) return null;
      continue;
    }
    if (!snapshot?.bodyRanges?.length || !intersectsBody(info, snapshot)) continue;
    found.push(snapshot);
  }
  if (found.length < 2) return found[0] || null;
  // A GW note and its continuations share one Markdown section. Edit only
  // the clicked paragraph if it uniquely matches one of the source blocks.
  if (!target || !bilingualPaths(sourcePath)?.isFreud) return null;
  const paragraph = target.closest?.("p, h1, h2, h3, h4, h5, h6");
  const key = paragraph && paragraphKey(paragraph.textContent);
  if (!key) return null;
  const matches = found.filter(item => paragraphKey(item.markdown.split("\n", 1)[0]) === key);
  if (matches.length !== 1) return null;
  return { ...matches[0], paragraph };
}

function renderedBlock(element) {
  return element?.closest?.(".markdown-preview-section > div") || element;
}

function collectRenderedElements(element, context, snapshot, sourceText) {
  const root = renderedBlock(element);
  const siblings = Array.from(root?.parentElement?.children || [root]);
  const included = siblings.filter((candidate) => {
    if (!candidate || candidate.matches?.(EXCLUDED_TARGETS) || candidate.closest?.(".lacan-bilingual-view, .markdown-source-view")) return false;
    const info = sectionInfo(context, candidate);
    return info?.text === sourceText && intersectsBody(info, snapshot);
  });
  return included.length ? included : [element];
}

function locateTranslationPreviewTarget(event, element, context, { sourcePath, readSegment } = {}) {
  const paths = bilingualPaths(sourcePath);
  if (!paths || paths.translationPath !== sourcePath) return null;
  if (event.button !== undefined && event.button !== 0) return null;
  const target = asElement(event.target);
  if (!target || !element?.contains?.(target) || target.closest?.(EXCLUDED_TARGETS)) return null;
  if (!paths.isFreud && target.closest?.("h1, h2, h3, h4, h5, h6")) return null;
  const info = sectionInfo(context, target) || sectionInfo(context, element);
  if (!info) return null;
  const snapshot = resolveSnapshot(info, sourcePath, readSegment, target);
  if (!snapshot) return null;
  return {
    sourcePath,
    segmentId: snapshot.primaryId,
    snapshot,
    element,
    renderedElements: snapshot.paragraph ? [snapshot.paragraph] : collectRenderedElements(element, context, snapshot, info.text),
    event,
  };
}

function bindTranslationPreview(element, context, options = {}) {
  if (!element?.addEventListener) return () => {};
  const binding = bindings.get(element) || { originalTitle: element.getAttribute?.("title") };
  binding.context = context;
  binding.options = options;
  const reset = () => {
    element.classList?.remove("lacan-translation-editable");
    element.removeAttribute?.("data-lacan-inline-segment-id");
    if (binding.originalTitle == null) element.removeAttribute?.("title");
    else element.setAttribute?.("title", binding.originalTitle);
  };
  const info = sectionInfo(context, element);
  const snapshot = info && resolveSnapshot(info, options.sourcePath, options.readSegment);
  if (snapshot && !element.closest?.(EXCLUDED_TARGETS)) {
    element.classList?.add("lacan-translation-editable");
    element.setAttribute?.("data-lacan-inline-segment-id", snapshot.primaryId);
    element.setAttribute?.("title", "双击编辑这一整段译文、注释和笔记");
  } else if (binding.cleanup) {
    reset();
  }
  if (binding.cleanup) return binding.cleanup;
  const listener = (event) => {
    const resolved = locateTranslationPreviewTarget(event, element, binding.context, binding.options);
    if (!resolved) return;
    event.preventDefault();
    event.stopImmediatePropagation?.();
    event.stopPropagation();
    void binding.options.openEditor?.(resolved);
  };
  const cleanup = () => {
    if (bindings.get(element) !== binding) return;
    element.removeEventListener("dblclick", listener, true);
    reset();
    bindings.delete(element);
  };
  binding.cleanup = cleanup;
  bindings.set(element, binding);
  element.addEventListener("dblclick", listener, true);
  return cleanup;
}

module.exports = { bindTranslationPreview, locateTranslationPreviewTarget };
