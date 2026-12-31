const assert = require("node:assert/strict");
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
for (const input of [old, old.slice(0, old.indexOf("  - type: lacan-knowledge-list"))]) {
  for (const newline of ["\n", "\r\n"]) {
    const next = migrateProjectBaseContent(input.replaceAll("\n", newline));
    assert.equal(next, PROJECT_BASE_CONTENT.replaceAll("\n", newline));
    assert.equal(migrateProjectBaseContent(next), next);
  }
}
for (const custom of [old.replace('file.ext == "md"', 'file.ext == "txt"'), old.replace("文本清单", "我的文本"),
  old.replace("  original: link", "  custom: link"), "# personal\n" + old, old + "\n"]) {
  assert.equal(migrateProjectBaseContent(custom), custom);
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
for (const [translation, id, order] of [[primary, "freud-01-02", 2], [supplement, "freud-nb-01", 1],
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
  if (translation !== supplement) assert.equal(result.seminarGroup, row(primary).seminarGroup);
}
const single = row(supplement, { hasOriginal: false });
assert.equal(single.originalPath, "");
assert.equal(single.original, "仅中译");
assert.equal(single.translation.target, supplement);
for (const other of ["appendices/README.md", "texts/01_GW-I_1892-1899/glossary.md",
  "texts/misc/translation/01-Charcot.md", "supplement/19_GW-Nachtragsband_1885-1938/translation/README.md",
  "appendices/register/GW-01-Vorwort-der-Herausgeber.md", "知识库/Charcot.md"]) assert.equal(row(other), null);

console.log("Factory-only Base migration, mixed collection rows, translated supplement and appendix paths passed");
