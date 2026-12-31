const { freudParser } = require("./bilingual-text");
const { freudLanguages } = require("./freud-parser");
const { FREUD_ID, previewIndex, paragraphKey } = require("./freud-reading");
const { freudDocument, freudNoteIndex } = require("../segment-ai/freud-context");
const { indexTranslationSource } = require("./translation-inline-source");

function notePath(path, id) {
  try {
    const work = freudDocument(path, id);
    return work?.translationPath === path ? work.rootPath + "/notes/" + work.chapterId + ".md" : "";
  } catch { return ""; }
}

// Splice only the link lines. Never reformat GW metadata, inline anchors,
// quoted continuation markers, or the local supplement facsimile navigation.
function insertNoteLink(text, id, link) {
  const block = freudParser.findByRequestedId(freudParser.parse(text), id);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  let end = Math.min(lines.length - 1, block.endLine);
  const target = link.slice(2).split("|")[0];
  for (let n = block.startLine; n <= end; n++) {
    const existing = /^\s*>?\s*\[\[\s*([^|\]]+)/.exec(lines[n])?.[1];
    if (existing?.trim().replace(/\.md#/, "#") === target) return text;
    if (/^<!-- gw-navigation -->/.test(lines[n])) { end = n - 1; break; }
  }
  while (end > block.startLine && /^\s*>?\s*$/.test(lines[end])) end--;
  const quoted = block.noteAnchor || /^\s*>/.test(lines[block.startLine]) || /^\s*>\s*<!--\s*id\b/.test(lines[block.endLine + 1] || "");
  lines.splice(end + 1, 0, quoted ? ">" : "", (quoted ? "> " : "") + link);
  return lines.join(eol);
}

// A numbered GW note is itself a readable passage. Its own translator's
// annotations and marked personal commentary are separate from that passage.
function sections(markdown, isNote) {
  const parts = { translation: [], annotations: [], commentary: [] };
  let category = "";
  for (const line of markdown.split("\n")) {
    if (/^\s*>\s*<!--\s*(?:笔记|建言)\s*-->/.test(line)) category = "commentary";
    else if (!/^\s*>/.test(line)) category = "translation";
    else if (!category || (category !== "commentary" && /^\s*>\s*(?:\[|【|（|\()\s*(?:译者|译|编者)?注/.test(line))) {
      category = isNote && !parts.translation.some(s => s.trim()) ? "translation" : "annotations";
    }
    parts[category || "translation"].push(line);
  }
  return Object.fromEntries(Object.entries(parts).map(([key, lines]) => [
    key, lines.join("\n").trim().replace(/(?:\n[ \t]*>[ \t]*)+$/, ""),
  ]));
}

function snapshot(sourcePath, id, translationText, originalText) {
  const work = freudDocument(sourcePath, id);
  const translations = freudParser.parse(translationText, sourcePath);
  const block = freudParser.findByRequestedId(translations, id);
  const ids = block.ids.filter(key => FREUD_ID.test(key));
  const info = freudLanguages(originalText, translationText);
  if (!info) throw new Error("原文和译文的语种声明不一致。");
  const originals = freudParser.parse(originalText, work.originalPath);
  const original = originalText ? freudParser.findByRequestedId(originals, block.primaryId) : null;
  if (!original && !work.supplement) throw new Error("未找到对应原文，请先同步本篇。");

  const index = indexTranslationSource(translationText, freudParser);
  const lines = translationText.split(/\r?\n/);
  const split = row => {
    const raw = index.readSegment(row.primaryId).markdown;
    const isNote = row.noteAnchor || lines.slice(row.startLine, row.endLine + 1).some(
      line => /<!--\s*gw-type:\s*note\s*-->/.test(line));
    return sections(raw, isNote);
  };
  const selected = split(block);
  const annotations = [];
  if (original && original === originals[0]) {
    const lead = originalText.split(/\r?\n/).slice(0, original.startLine).filter(line => /^\s*>/.test(line)).join("\n");
    if (lead && !annotations.includes(lead)) annotations.push(lead);
  }
  if (block === translations[0]) {
    const lead = lines.slice(0, block.startLine).filter(line => /^\s*>/.test(line)).join("\n");
    if (lead && !annotations.includes(lead)) annotations.push(lead);
  }
  if (selected.annotations) annotations.push(selected.annotations);
  // Include continuations, nested notes and bibliography anchors, once each.
  // Keep personal commentary local to the selected paragraph.
  const associated = freudNoteIndex(translations);
  const included = new Set([block]);
  const addNotes = parent => {
    for (const row of associated.get(parent) || []) {
      if (included.has(row)) continue;
      included.add(row);
      const child = split(row);
      annotations.push(child.translation, child.annotations);
      addNotes(row);
    }
  };
  addNotes(block);
  return {
    ids,
    originalLabel: original?.originalLabel || block.originalLabel || info.originalLabel,
    original: original ? indexTranslationSource(originalText, freudParser).readSegment(original.primaryId).markdown : "（本地尚无原文，请同步本篇）",
    ...selected, annotations: annotations.filter(Boolean).join("\n\n"),
  };
}

function decorateSection(plugin, element, path, info, editable) {
  if (!info?.text || !Number.isInteger(info.lineStart) || !Number.isInteger(info.lineEnd)
      || info.lineStart < 0 || info.lineEnd < info.lineStart) return;
  const index = previewIndex(path, info.text, false);
  if (info.lineEnd > index.length) return;
  const rows = [];
  for (let n = info.lineStart; n <= info.lineEnd; n++) {
    const row = index.locations.get(n);
    if (row && FREUD_ID.test(row.id) && !index.ambiguous.has(row.id)) rows.push(row);
  }
  if (!rows.length) return;
  const paragraphs = rows.length < 2 ? [] : Array.from(element.querySelectorAll("p, h1, h2, h3, h4, h5, h6"));
  const keys = rows.map(row => paragraphKey(row.source));
  for (const [n, { id }] of rows.entries()) {
    if (element.querySelector?.('[data-lct-study="' + id + '"]')) continue;
    let anchor;
    if (rows.length > 1) {
      const key = keys[n];
      if (!key || keys.filter(k => k === key).length !== 1) continue;
      const matches = paragraphs.filter(p => paragraphKey(p.textContent) === key);
      if (matches.length !== 1) continue;
      anchor = matches[0];
    }
    const group = element.ownerDocument.createElement("div");
    group.className = "lacan-segment-note-actions";
    group.dataset.lctStudy = id;
    if (plugin.settings.segmentAiEnabled) group.appendChild(plugin.createSegmentAiPreviewControl(path, id));
    if (editable) group.appendChild(plugin.createReadingNotePreviewControl(path, id));
    if (anchor) anchor.before(group);
    else element.prepend(group);
  }
}

module.exports = { notePath, insertNoteLink, snapshot, decorateSection };
