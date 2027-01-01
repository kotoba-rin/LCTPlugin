const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const vm = require("node:vm");
const { PROJECT_BASE_CONTENT, migrateProjectBaseContent } = require("../src/project-library-base");

// This is the previously shipped template (0.2.13). Change only the current
// template: this fixture identifies the exact files we can safely replace.
const old = `filters:
  and:
    - file.ext == "md"
    - file.inFolder("texts")
    - file.folder.contains("/original")
    - file.name.startsWith("Leçon-") || file.name.startsWith("Lecon-") || file.name.startsWith("lesson-")
formulas:
  seminarSlug: file.path.split("/")[1]
  seminarCode: formula.seminarSlug.split("-")[0].lower()
  seminarOrder: number(formula.seminarCode.replace("s19b", "19.5").replace("s", ""))
  seminarGroup: if(formula.seminarOrder < 10, "0" + formula.seminarOrder, "" + formula.seminarOrder) + " · " + formula.seminarSlug
  lessonPadded: file.basename.replace("Leçon-", "").replace("Lecon-", "").replace("lesson-", "")
  lessonNumber: number(formula.lessonPadded)
  lessonId: formula.seminarCode + "-" + formula.lessonNumber
  lessonTitle: formula.lessonId + " · Leçon " + formula.lessonPadded
  originalPath: file.path
  translationPath: file.path.replace("/original/", "/translation/")
  notesIndexPath: '"texts/" + formula.seminarSlug + "/notes/README.md"'
  translationFile: link(formula.translationPath).asFile()
  translationStatus: if(formula.translationFile, "已有译文", "译文不存在")
  translationProgress: if(formula.translationFile, formula.translationFile.properties.translation_progress, 0)
  translationProgressLabel: if(formula.translationFile, formula.translationFile.properties.translation_progress_label, "0.00%")
  untranslatedCount: if(formula.translationFile, formula.translationFile.properties.untranslated_count, "")
  maxSegmentId: if(formula.translationFile, formula.translationFile.properties.max_segment_id, "")
  original: link(formula.originalPath, "打开原文")
  translation: link(formula.translationPath, if(formula.translationFile, "打开译文", "新建翻译"))
  notes: link(formula.notesIndexPath, "阅读笔记")
properties:
  formula.lessonTitle:
    displayName: Leçon
  formula.lessonId:
    displayName: 编号
  formula.seminarSlug:
    displayName: 研讨班
  formula.seminarGroup:
    displayName: 研讨班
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
    displayName: 原文最近修改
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
  - type: lacan-knowledge-list
    name: 知识库
`;
// Shipped 0.2.15–0.2.17, with the supplement and editorial files in separate trees.
const dualLibrary = `filters:
  and:
    - file.ext == "md"
    - or:
        - file.inFolder("texts") && file.folder.endsWith("/original") && file.path.split("/").length == 4 && /^(Leçon|Lecon|lesson)-[0-9]+$/i.matches(file.basename)
        - (file.inFolder("texts") || file.inFolder("supplement")) && file.folder.endsWith("/translation") && file.path.split("/").length == 4 && /^[0-9]{2}_GW-/.matches(file.path.split("/")[1]) && /^[0-9]{2}-/.matches(file.basename)
        - file.folder == "appendices/translation" && /^GW-[0-9]{2}-Vorwort-der-Herausgeber$/.matches(file.basename)
        - file.folder == "appendices/bibliography/translation" && /^GW-[0-9]{2}-Bibliographische-Anmerkung$/.matches(file.basename)
formulas:
  isFreud: file.folder.endsWith("/translation")
  isAppendix: file.inFolder("appendices")
  isSupplement: file.inFolder("supplement")
  collection: if(formula.isFreud, "弗洛伊德全集", "拉康研讨班")
  volumeNo: if(formula.isAppendix, file.basename.split("-")[1], if(formula.isFreud, file.path.split("/")[1].slice(0, 2), ""))
  seminarSlug: if(formula.isAppendix, "GW-" + formula.volumeNo, file.path.split("/")[1])
  seminarCode: if(formula.isFreud, if(formula.isSupplement, "freud-nb", "freud-" + formula.volumeNo), formula.seminarSlug.split("-")[0].lower())
  seminarOrder: if(formula.isFreud, number(formula.volumeNo), number(formula.seminarCode.replace("s19b", "19.5").replace("s", "")))
  seminarGroup: if(formula.isFreud, "弗洛伊德全集 · " + if(formula.isSupplement, "补遗卷", "GW " + formula.volumeNo), if(formula.seminarOrder < 10, "0" + formula.seminarOrder, "" + formula.seminarOrder) + " · " + formula.seminarSlug)
  lessonPadded: if(formula.isAppendix, if(file.inFolder("appendices/bibliography"), "附", "序"), if(formula.isFreud, file.basename.slice(0, 2), file.basename.split("-")[1]))
  lessonNumber: if(formula.isAppendix, if(formula.lessonPadded == "附", 100, -1), number(formula.lessonPadded))
  lessonId: if(formula.isAppendix, if(formula.lessonPadded == "附", "gw-bib-", "gw-ed-") + formula.volumeNo, formula.seminarCode + "-" + if(formula.isFreud, formula.lessonPadded, formula.lessonNumber))
  lessonTitle: if(formula.isFreud, file.basename, formula.lessonId + " · Leçon " + formula.lessonPadded)
  sourcePath: if(formula.isFreud, file.path.replace("/translation/", if(formula.isAppendix, "/", "/original/")), file.path)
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
  - type: lacan-knowledge-list
    name: 知识库
`;
const glossary = "  - type: lacan-glossary-list\n    name: 术语表\n";
const v030 = PROJECT_BASE_CONTENT.replace(glossary, "");
assert.equal(createHash("sha256").update(v030).digest("hex"), "c98a0bc99247d797a9ee2eab333069745042aca77a99c4c66bba9e2179af5eab");
for (const input of [old, old.slice(0, old.indexOf("  - type: lacan-knowledge-list")), dualLibrary, v030]) {
  for (const newline of ["\n", "\r\n"]) {
    const next = migrateProjectBaseContent(input.replaceAll("\n", newline), {
      parseYaml: () => assert.fail("known factory templates should upgrade directly"),
    });
    assert.equal(next, PROJECT_BASE_CONTENT.replaceAll("\n", newline));
    assert.equal(migrateProjectBaseContent(next), next);
  }
}
for (const custom of [old.replace('file.ext == "md"', 'file.ext == "txt"'), old.replace("文本清单", "我的文本"),
  old.replace("  original: link", "  custom: link"), "# personal\n" + old, old + "\n",
  dualLibrary.replace('file.ext == "md"', 'file.ext == "txt"'),
  dualLibrary.replace('isSupplement: file.inFolder("supplement")', 'isSupplement: false'),
  "# personal\n" + dualLibrary, dualLibrary + "\n", v030.replace("知识库", "个人知识库")]) {
  const next = migrateProjectBaseContent(custom);
  assert.ok(next.includes(glossary));
  assert.equal(next.replace(glossary, ""), custom);
  assert.equal(migrateProjectBaseContent(next), next);
}

// The packaged template uses the JS-compatible subset of Bases expressions.
// Exercise those expressions on actual path shapes without requiring Obsidian.
const [filters, rest] = PROJECT_BASE_CONTENT.split("formulas:\n");
assert.match(filters, /and:\n    - file.ext == "md"\n    - or:\n/);
const expressions = [...filters.matchAll(/^        - (.*)$/gm)].map(([, expression]) => expression);
const formulas = [...rest.split("properties:\n")[0].matchAll(/^  (\w+): (.+)$/gm)];
function row(path, { hasOriginal = true } = {}) {
  const file = {
    path, folder: path.slice(0, path.lastIndexOf("/")), basename: path.split("/").at(-1).replace(/\.md$/, ""),
    inFolder: (folder) => path.startsWith(folder + "/"),
  };
  const formula = {};
  const context = vm.createContext({ file, formula, number: Number,
    choose: (condition, yes, no) => condition ? yes : no,
    link: (target, label) => ({ target, label, asFile: () => !hasOriginal && target.includes("/original/")
      ? null : { properties: { translation_progress: 17 } } }),
  });
  const evaluate = (expression) => vm.runInContext(expression.replaceAll(".matches(", ".test(")
    .replaceAll(".lower()", ".toLowerCase()").replaceAll("if(", "choose("), context);
  if (!path.endsWith(".md") || !expressions.some(evaluate)) return null;
  for (const [, name, expression] of formulas) formula[name] = evaluate(expression);
  return formula;
}

const seminar = "texts/s19b-le-savoir-du-psychanalyste/original/Leçon-03.md";
const lacan = row(seminar);
assert.equal(lacan.seminarOrder, 19.5);
assert.equal(lacan.lessonId, "s19b-3");
assert.equal(lacan.lessonTitle, "s19b-3 · Leçon 03");
assert.equal(lacan.original.target, seminar);
assert.equal(lacan.translation.target, seminar.replace("/original/", "/translation/"));
assert.equal(lacan.translationProgress, 17);
assert.equal(lacan.notes.target, "texts/s19b-le-savoir-du-psychanalyste/notes/README.md");
assert.equal(row(lacan.translation.target), null);
const primary = "texts/01_GW-I_1892-1899/translation/02-Charcot-1893.md";
const supplement = "supplement/19_GW-Nachtragsband_1885-1938/translation/01-Bericht-über-die-Studienreise.md";
const preface = "appendices/translation/GW-01-Vorwort-der-Herausgeber.md";
const bibliography = "appendices/bibliography/translation/GW-01-Bibliographische-Anmerkung.md";
const volume = primary.split("/translation/")[0];
const localPreface = volume + "/translation/" + preface.split("/").at(-1);
const localBibliography = volume + "/translation/" + bibliography.split("/").at(-1);
const localSupplement = supplement.replace("supplement/", "texts/");
for (const [translation, id, order] of [[primary, "freud-01-02", 2], [supplement, "freud-nb-01", 1],
  [localSupplement, "freud-nb-01", 1], [localPreface, "gw-ed-01", -1], [localBibliography, "gw-bib-01", 100],
  [preface, "gw-ed-01", -1], [bibliography, "gw-bib-01", 100]]) {
  const result = row(translation);
  const original = translation.replace("/translation/", translation.startsWith("appendices/") ? "/" : "/original/");
  assert.equal(result.collection, "弗洛伊德全集");
  assert.equal(result.lessonId, id);
  assert.equal(result.lessonNumber, order);
  assert.equal(result.translation.target, translation);
  assert.equal(result.original.target, original);
  assert.equal(row(original), null);
  assert.equal(result.translationProgress, "");
  assert.equal(result.notes.target, translation.split("/translation/")[0] + "/notes/" + id + ".md");
  const isSupplement = id.startsWith("freud-nb-");
  assert.equal(result.isSupplement, isSupplement);
  assert.equal(result.isAppendix, id.startsWith("gw-"));
  assert.equal(result.seminarOrder, isSupplement ? 19 : 1);
  assert.equal(result.seminarSlug, translation.startsWith("appendices/") ? "GW-01" : translation.split("/")[1]);
  assert.equal(result.seminarGroup, isSupplement ? "弗洛伊德全集 · 补遗卷" : row(primary).seminarGroup);
}
for (const path of [supplement, localSupplement]) {
  const single = row(path, { hasOriginal: false });
  assert.equal(single.originalPath, "");
  assert.equal(single.original, "仅中译");
  assert.equal(single.translation.target, path);
}
for (const other of ["appendices/README.md", "texts/01_GW-I_1892-1899/glossary.md",
  localPreface.replace("GW-01-", "GW-02-"), localBibliography.replace("GW-01-", "GW-02-"),
  localPreface.replace("GW-01-", "GW-19-").replace("01_GW-", "19_GW-"),
  localPreface.replace("Vorwort-der-Herausgeber", "README"),
  localBibliography.replace("translation/", "archive/translation/"),
  "texts/misc/translation/01-Charcot.md", "supplement/19_GW-Nachtragsband_1885-1938/translation/README.md",
  "appendices/register/GW-01-Vorwort-der-Herausgeber.md", "知识库/Charcot.md"]) assert.equal(row(other), null);

console.log("Factory-only Base migration, mixed collection rows, translated supplement and appendix paths passed");
