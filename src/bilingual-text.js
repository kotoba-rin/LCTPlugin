const { SegmentParser } = require("../segment-ai/segment-parser");
const { freudParser, freudLanguages } = require("./freud-parser");

const ORIGINAL_PATH_RE = /^texts\/([^/]+)\/original\/((?:Leçon|Lecon|lesson)-\d+\.md)$/i;
const TRANSLATION_PATH_RE = /^texts\/([^/]+)\/translation\/((?:Leçon|Lecon|lesson)-\d+\.md)$/i;
const lessonParser = new SegmentParser();
const textParser = new SegmentParser({ allowTextIds: true });

// Match the two parallel trees without consulting the published Base catalog.
function bilingualPaths(path) {
  const parts = String(path || "").replace(/\\/g, "/").split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  const filename = parts.at(-1);
  if (!/^.+\.md$/i.test(filename) || /^README\.md$/i.test(filename)) return null;
  const source = parts.join("/");
  // Editorial originals sit beside translation/, not under original/.
  const appendix = /^(appendices\/(?:bibliography\/)?)(?:translation\/)?GW-\d{2}-[^/]+\.md$/i.exec(source);
  if (appendix) {
    return {
      originalPath: appendix[1] + filename,
      translationPath: appendix[1] + "translation/" + filename,
      isLesson: false, isFreud: true,
    };
  }
  const isFreud = /^(?:texts|supplement)\/\d{2}_GW-[^/]+\/(?:original|translation)\/[^/]+\.md$/i.test(source);
  if (!isFreud && !/^texts?$/i.test(parts[0])) return null;
  const roles = parts.filter((folder) => /^(original|translation)$/i.test(folder));
  if (roles.length !== 1) return null;
  const isOriginal = roles[0].toLowerCase() === "original";
  parts[parts.indexOf(roles[0])] = isOriginal ? "translation" : "original";
  const originalPath = isOriginal ? source : parts.join("/");
  const translationPath = isOriginal ? parts.join("/") : source;
  const seminar = ORIGINAL_PATH_RE.exec(originalPath)?.[1];
  const isLesson = /^s\d+[a-z]?(?:-|$)/i.test(seminar || "");
  if (isFreud) return { originalPath, translationPath, isLesson, isFreud };
  return { originalPath, translationPath, isLesson };
}

// Bind the source language to the file's volume, never the active library tab.
function volumeLanguage(path, projects) {
  const slug = /^texts\/([^/]+)\//.exec(path)?.[1];
  if (!slug) return undefined;
  const project = Object.values(projects || {}).find(item => item.volumes?.some(volume => volume.slug === slug));
  return project?.language;
}

function hasCompatibleLanguages(text, sourceLanguage) {
  // The project uses both YAML and HTML comments. Older collections such as
  // Écrits have neither, so only explicit conflicting declarations exclude them.
  const start = text.search(/<!--\s*ids?(?=[:\s])/i);
  const header = start < 0 ? text : text.slice(0, start);
  const language = /^[ \t]*(?:<!--[ \t]*)?(source|target|translation)[-_]language\s*:\s*["']?([a-z]+)(?=[-_\s"']|$)/gim;
  for (const [, field, code] of header.matchAll(language)) {
    const expected = field.toLowerCase() === "source" ? sourceLanguage : "zh";
    if (code.toLowerCase() !== expected) return false;
  }
  return true;
}

function documentBody(text) {
  return text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
    .replace(/<!--[\s\S]*?-->/g, "").trim();
}

async function readBilingualText(vault, paths, projects) {
  if (!paths) return null;
  const files = [paths.originalPath, paths.translationPath].map((path) => vault.getAbstractFileByPath(path));
  const isMarkdown = (file) => file?.extension?.toLowerCase() === "md";
  // Seminar lessons can still show placeholders while one file is missing.
  if (!paths.isLesson && !files.every(isMarkdown)) return null;
  const [originalText, translationText] = await Promise.all(files.map((file) => (
    isMarkdown(file) ? vault.cachedRead(file) : ""
  )));
  const originalLanguage = volumeLanguage(paths.originalPath, projects) || "fr";
  const languages = paths.isFreud ? freudLanguages(originalText, translationText)
    : { originalLanguage, originalLabel: originalLanguage === "de" ? "德语原文" : "法语原文" };
  if (!languages) return null;
  if (!paths.isFreud && !paths.isLesson && ![originalText, translationText].every(text => hasCompatibleLanguages(text, originalLanguage))) return null;
  const parser = paths.isFreud ? freudParser : paths.isLesson ? lessonParser : textParser;
  const originals = parser.parse(originalText, paths.originalPath);
  const translations = parser.parse(translationText, paths.translationPath);
  if (!paths.isLesson) {
    // An unsegmented pair can be read as two complete documents. Never infer
    // paragraph alignment or provide an editable target without a stable ID.
    if (!paths.isFreud && !originals.length && !translations.length) {
      const original = documentBody(originalText);
      const chinese = documentBody(translationText);
      if (!/\p{Script=Latin}/u.test(original) || !/\p{Script=Han}/u.test(chinese)) return null;
      return { ...languages, originalText, translationText, originals: [{ markdown: original }],
        translations: [{ markdown: chinese }], wholeText: true };
    }
    const ids = new Set(originals.flatMap((block) => block.ids));
    if (!translations.some((block) => block.ids.some((id) => ids.has(id)))) return null;
  }
  return { ...languages, originalText, translationText, originals, translations, ...(paths.isFreud ? { isFreud: true } : {}) };
}

module.exports = { ORIGINAL_PATH_RE, TRANSLATION_PATH_RE, bilingualPaths, readBilingualText, volumeLanguage, lessonParser, textParser, freudParser };
