const { bilingualPaths } = require("../src/bilingual-text");
const { freudParser, freudLanguages, FREUD_ID } = require("../src/freud-parser");
const { SegmentContextError } = require("./segment-parser");

// Resolve both sides from the vault path, never from editable source-original
// comments. The two editorial series store the original beside translation/.
function freudDocument(sourcePath, requestedId) {
  const paths = bilingualPaths(sourcePath);
  if (!paths?.isFreud) return null;
  const work = /^(texts|supplement)\/(\d{2})_GW-[^/]+\/translation\/(\d{2})-[^/]+\.md$/.exec(paths.translationPath);
  const appendix = /^appendices\/(bibliography\/)?translation\/GW-(\d{2})-(Vorwort-der-Herausgeber|Bibliographische-Anmerkung)\.md$/.exec(paths.translationPath);
  if ((!work && !appendix) || (appendix && Boolean(appendix[1]) !== (appendix[3] === "Bibliographische-Anmerkung"))) {
    throw new SegmentContextError("InvalidTranslationPath", `无法识别《弗洛伊德全集》篇目：${sourcePath}`);
  }
  const volume = (work || appendix)[2];
  const supplement = work?.[1] === "supplement";
  const chapterId = work
    ? `freud-${supplement ? "nb" : volume}-${work[3]}`
    : `gw-${appendix[1] ? "bib" : "ed"}-${volume}`;
  const id = freudParser.normalizeId(requestedId);
  if (!FREUD_ID.test(id) || !id.startsWith(chapterId + "-")) {
    throw new SegmentContextError("SegmentLessonMismatch", `分段 ID ${id} 与篇目 ${chapterId} 不一致。`);
  }
  const rootPath = paths.translationPath.split("/translation/")[0];
  return {
    ...paths, rootPath, volume, chapterId, supplement, appendix: Boolean(appendix),
    glossaryPath: work ? rootPath + "/glossary.md" : null,
  };
}

async function findVolumeGlossary(document, listMarkdownPaths) {
  if (!document.appendix) return document.glossaryPath;
  const prefix = `texts/${document.volume}_GW-`;
  const candidates = (await listMarkdownPaths(prefix)).filter((path) => (
    path.startsWith(prefix) && /^texts\/\d{2}_GW-[^/]+\/glossary\.md$/.test(path)
  ));
  return candidates.length === 1 ? candidates[0] : null;
}

function freudNoteIndex(blocks) {
  // Resolve title and bibliography anchors before filtering HTML aliases.
  const byId = new Map(blocks.flatMap((block) => block.ids.map((id) => [id, block])));
  const children = new Map();
  for (const row of blocks) {
    const anchor = row.noteAnchor || /\]\(#(gw-bib-\d+-ref-\d+)\)/.exec(row.markdown)?.[1];
    const parent = byId.get(row.noteHead) || byId.get(anchor);
    if (!parent || parent === row) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(row);
  }
  return children;
}

function freudBlocks(text, path, document, targetIds) {
  const blocks = freudParser.parse(text, path);
  const children = freudNoteIndex(blocks);
  for (const block of blocks) {
    // HTML anchors for titles and footnotes are reader navigation targets,
    // not additional source passages. Keep the numbered GW aliases.
    block.ids = block.ids.filter((id) => FREUD_ID.test(id));
    if (!block.ids.includes(block.primaryId) || block.ids.some((id) => !id.startsWith(document.chapterId + "-"))) {
      throw new SegmentContextError("SegmentLessonMismatch", `篇目与分段 ID 不符：${path} · ${block.primaryId}`);
    }
    if (!children.has(block) || !block.ids.some((id) => targetIds.includes(id))) continue;
    const included = new Set([block]);
    block.relatedNotes = [];
    const collect = (parent) => {
      for (const row of children.get(parent) || []) {
        if (included.has(row)) continue;
        included.add(row);
        block.relatedNotes.push({ primaryId: row.primaryId, markdown: row.markdown });
        collect(row);
      }
    };
    collect(block);
  }
  return blocks;
}

function freudReference(document, originalText, translationText, blocks) {
  const languages = freudLanguages(originalText || "", translationText || "");
  const overrides = blocks.filter((block) => block.originalLanguage);
  const source = overrides[0] || languages;
  if (!languages || overrides.some((block) => block.originalLanguage !== source.originalLanguage)) {
    throw new SegmentContextError("LanguageMismatch", "原文与译文语种声明不一致或不受支持，请检查文件。");
  }
  return {
    collection: "freud",
    rootPath: document.rootPath,
    chapterId: document.chapterId,
    glossaryPath: document.glossaryPath,
    originalLanguage: source.originalLanguage,
    originalLabel: source.originalLabel,
  };
}

module.exports = { freudDocument, findVolumeGlossary, freudBlocks, freudReference, freudNoteIndex };
