const { createHash } = require("crypto");
const { isDeepStrictEqual } = require("node:util");
const PROJECT_BASE_PATH = "Lacan-Chinese-Translation-Project.base";
// Replace only known factory templates. Keep user-edited filters and formulas.
const LEGACY_BASE_HASHES = new Set([
  "6e1aff1231e3e3b7cb8979cee1cf7bb90e44388ca27b0460fc3364ff8060a440",
  "80effd9b468cf691edcebf18977f58dbe8c62da651706a273928ed0045de5b8e",
  "3f4c7a2bb83e47ab02f82338e8d26193b013019f894f23426dca9cf137312320",
  "e2be3e004378594b7afb058b3f8913630df127bd825292fb455ec4af922a387a",
  "c98a0bc99247d797a9ee2eab333069745042aca77a99c4c66bba9e2179af5eab",
]);
const LIBRARY_VIEWS = [
  { type: "lacan-knowledge-list", name: "知识库" },
  { type: "lacan-glossary-list", name: "术语表" },
];

function formatLibraryViews(views, indent = "  ") {
  return views.flatMap(({ type, name }) => [`${indent}- type: ${type}`, `${indent}  name: ${name}`]);
}

const PROJECT_BASE_CONTENT = `filters:
  and:
    - file.ext == "md"
    - or:
        - file.inFolder("texts") && file.folder.endsWith("/original") && file.path.split("/").length == 4 && /^(Leçon|Lecon|lesson)-[0-9]+$/i.matches(file.basename)
        - (file.inFolder("texts") || file.inFolder("supplement")) && file.folder.endsWith("/translation") && file.path.split("/").length == 4 && /^[0-9]{2}_GW-/.matches(file.path.split("/")[1]) && /^[0-9]{2}-/.matches(file.basename)
        - file.inFolder("texts") && file.folder.endsWith("/translation") && file.path.split("/").length == 4 && /^[0-9]{2}_GW-/.matches(file.path.split("/")[1]) && /^GW-[0-9]{2}-(Vorwort-der-Herausgeber|Bibliographische-Anmerkung)$/.matches(file.basename) && file.path.split("/")[1].slice(0, 2) == file.basename.split("-")[1] && file.basename.split("-")[1] != "19"
        - file.folder == "appendices/translation" && /^GW-[0-9]{2}-Vorwort-der-Herausgeber$/.matches(file.basename)
        - file.folder == "appendices/bibliography/translation" && /^GW-[0-9]{2}-Bibliographische-Anmerkung$/.matches(file.basename)
formulas:
  isFreud: file.folder.endsWith("/translation")
  isLegacyAppendix: file.inFolder("appendices")
  isAppendix: formula.isFreud && file.basename.startsWith("GW-")
  isSupplement: file.inFolder("supplement") || /^19_GW-/.matches(file.path.split("/")[1])
  collection: if(formula.isFreud, "弗洛伊德全集", "拉康研讨班")
  volumeNo: if(formula.isAppendix, file.basename.split("-")[1], if(formula.isFreud, file.path.split("/")[1].slice(0, 2), ""))
  seminarSlug: if(formula.isLegacyAppendix, "GW-" + formula.volumeNo, file.path.split("/")[1])
  seminarCode: if(formula.isFreud, if(formula.isSupplement, "freud-nb", "freud-" + formula.volumeNo), formula.seminarSlug.split("-")[0].lower())
  seminarOrder: if(formula.isFreud, number(formula.volumeNo), number(formula.seminarCode.replace("s19b", "19.5").replace("s", "")))
  seminarGroup: if(formula.isFreud, "弗洛伊德全集 · " + if(formula.isSupplement, "补遗卷", "GW " + formula.volumeNo), if(formula.seminarOrder < 10, "0" + formula.seminarOrder, "" + formula.seminarOrder) + " · " + formula.seminarSlug)
  lessonPadded: if(formula.isAppendix, if(file.basename.endsWith("-Bibliographische-Anmerkung"), "附", "序"), if(formula.isFreud, file.basename.slice(0, 2), file.basename.split("-")[1]))
  lessonNumber: if(formula.isAppendix, if(formula.lessonPadded == "附", 100, -1), number(formula.lessonPadded))
  lessonId: if(formula.isAppendix, if(formula.lessonPadded == "附", "gw-bib-", "gw-ed-") + formula.volumeNo, formula.seminarCode + "-" + if(formula.isFreud, formula.lessonPadded, formula.lessonNumber))
  lessonTitle: if(formula.isFreud, file.basename, formula.lessonId + " · Leçon " + formula.lessonPadded)
  sourcePath: if(formula.isFreud, file.path.replace("/translation/", if(formula.isLegacyAppendix, "/", "/original/")), file.path)
  originalPath: if(formula.isSupplement && !link(formula.sourcePath).asFile(), "", formula.sourcePath)
  translationPath: if(formula.isFreud, file.path, file.path.replace("/original/", "/translation/"))
  notesIndexPath: if(formula.isFreud, file.folder.replace("/translation", "/notes/") + formula.lessonId + ".md", "texts/" + formula.seminarSlug + "/notes/README.md")
  translationFile: link(formula.translationPath).asFile()
  translationStatus: if(formula.translationFile, "已有译文", "译文不存在")
  translationProgress: if(formula.isFreud, "", if(formula.translationFile, formula.translationFile.properties.translation_progress, 0))
  translationProgressLabel: if(formula.isFreud, "", if(formula.translationFile, formula.translationFile.properties.translation_progress_label, "0.00%"))
  untranslatedCount: if(formula.translationFile && !formula.isFreud, formula.translationFile.properties.untranslated_count, "")
  maxSegmentId: if(formula.translationFile && !formula.isFreud, formula.translationFile.properties.max_segment_id, "")
  original: if(formula.originalPath, link(formula.originalPath, "打开原文"), "仅中译")
  translation: link(formula.translationPath, if(formula.translationFile, "打开译文", "新建翻译"))
  notes: link(formula.notesIndexPath, "阅读笔记")
properties:
  formula.collection:
    displayName: 文库
  formula.lessonTitle:
    displayName: 文本
  formula.lessonId:
    displayName: 编号
  formula.seminarSlug:
    displayName: 分卷目录
  formula.seminarGroup:
    displayName: 分卷
  formula.original:
    displayName: 原文
  formula.translation:
    displayName: 译文
  formula.notes:
    displayName: 笔记
  formula.originalPath:
    displayName: 原文路径
  formula.translationPath:
    displayName: 译文路径
  formula.notesIndexPath:
    displayName: 笔记路径
  formula.translationStatus:
    displayName: 译文状态
  formula.translationProgressLabel:
    displayName: 翻译进度
  formula.untranslatedCount:
    displayName: 未译段落
  formula.maxSegmentId:
    displayName: 最大分段
  file.mtime:
    displayName: 文本最近修改
views:
  - type: lacan-lesson-list
    name: 文本清单
    groupBy:
      property: formula.seminarGroup
      direction: ASC
    order: []
    sort:
      - property: formula.seminarOrder
        direction: ASC
      - property: formula.lessonNumber
        direction: ASC
${formatLibraryViews(LIBRARY_VIEWS).join("\n")}
`;

function migrateProjectBaseContent(contents, { parseYaml, stringifyYaml } = {}) {
  if (typeof contents !== "string") throw new Error("Base 内容必须是文本。");
  if (contents === PROJECT_BASE_CONTENT) return contents;
  const newline = contents.includes("\r\n") ? "\r\n" : "\n";
  const normalized = contents.split(newline).join("\n");
  if (LEGACY_BASE_HASHES.has(createHash("sha256").update(normalized).digest("hex"))) {
    return PROJECT_BASE_CONTENT.split("\n").join(newline);
  }
  const parsed = parseYaml?.(contents);
  if (parsed != null && (typeof parsed !== "object" || Array.isArray(parsed))) throw new Error("Base 配置格式无效，已保留原文件。");
  if (parsed?.views != null && !Array.isArray(parsed.views)) throw new Error("Base 的 views 必须是列表，已保留原文件。");
  const lines = contents.split(/\r?\n/);
  const start = lines.findIndex((line) => /^(?:views|"views"|'views')\s*:/.test(line));
  let end = start + 1;
  while (start >= 0 && end < lines.length && (!/^\S/.test(lines[end]) || /^(?:#|-(?:\s|$))/.test(lines[end]))) end += 1;
  const block = lines.slice(start + 1, end);
  const indent = block.find((line) => /^ *-(?:\s|$)/.test(line))?.match(/^ */)[0] ?? "  ";
  const existing = new Set(parsed?.views?.map((view) => view?.type));
  if (!parseYaml) {
    // Only inspect properties of each view, not nested options or sort entries.
    const first = block.find((line) => line.trim() && !line.trim().startsWith("#"));
    if (first && !/^\s*-(?:\s|$)/.test(first)) throw new Error("Base 的 views 必须是列表，已保留原文件。");
    for (const line of block) {
      if (!line.startsWith(indent)) continue;
      const property = line.slice(indent.length).match(/^(?:- +|  )(?:type|"type"|'type')\s*:\s*["']?([^\s"'#]+)["']?\s*(?:#.*)?$/);
      if (property) existing.add(property[1]);
    }
  }
  const missing = LIBRARY_VIEWS.filter(({ type }) => !existing.has(type));
  if (!missing.length) return contents;
  const expected = { ...parsed, views: [...(parsed?.views || []), ...missing] };
  const verified = (candidate) => {
    if (!parseYaml) return candidate;
    try {
      if (isDeepStrictEqual(parseYaml(candidate), expected)) return candidate;
    } catch {
      // Flow mappings and explicit document endings cannot accept a block appended at EOF.
    }
    if (stringifyYaml) {
      const serialized = stringifyYaml(expected).replace(/\r?\n/g, newline);
      if (isDeepStrictEqual(parseYaml(serialized), expected)) return serialized;
    }
    throw new Error("无法保留 Base 的原有配置，已取消迁移。");
  };
  const inserted = formatLibraryViews(missing, indent);
  if (start < 0) return verified(`${contents}${contents.endsWith("\n") || !contents ? "" : newline}views:${newline}${inserted.join(newline)}${newline}`);
  const tail = lines[start].replace(/^(?:views|"views"|'views')\s*:/, "").trim();
  if (tail && !tail.startsWith("#") && !/^\[\s*\]\s*(?:#.*)?$/.test(tail)) {
    if (!parsed || !stringifyYaml) throw new Error(`当前 Base 使用复杂 views 格式，请保留原文件并手动添加${missing.map((view) => view.name).join("、")}视图。`);
    const replacement = stringifyYaml({ views: expected.views }).trimEnd().split(/\r?\n/);
    lines.splice(start, end - start, ...replacement);
    return verified(lines.join(newline));
  }
  if (/^\[/.test(tail)) lines[start] = lines[start].replace(/:\s*\[\s*\]/, ":");
  // Append within views rather than at EOF, which may contain other root keys.
  while (end > start + 1 && !lines[end - 1].trim()) end -= 1;
  lines.splice(end, 0, ...inserted);
  return verified(lines.join(newline));
}

module.exports = { PROJECT_BASE_PATH, PROJECT_BASE_CONTENT, migrateProjectBaseContent };
