const assert = require("assert");
const { SegmentParser } = require("../segment-ai/segment-parser");
const { freudParser } = require("../src/freud-parser");
const {
  indexTranslationSource,
  readTranslationSegment,
  replaceTranslationSegment,
} = require("../src/translation-inline-source");

const editableGroup = [
  "合并的**译文**，保留 $a+b$ 和 [^1]。", "", "第二自然段。", "",
  "> [注1] 注释内容。", "> 注释续行。", "",
  "> <!-- 笔记 -->", "> 独立的笔记。",
].join("\n");
const group = [
  "---", "translation_progress: 80", "---", "# 测试课", "",
  "<!-- id: s8-01-0001 -->", "", "前一段。", "",
  "<!-- id: s8-01-0002 -->", "<!-- ids: s8-01-0002 s8-01-0003 -->", "",
  editableGroup, "",
  "[[notes/Leçon-01#s8-01-0002|阅读笔记]]", "",
  "<!-- id: s8-01-0004 -->", "", "后一段。", "", "---", "", "## Notes", "",
  "[^1]: 文件脚注。", "    脚注续行。", "",
].join("\n");

const snapshot = readTranslationSegment(group, "s8-01-0003");
assert.deepStrictEqual(snapshot.ids, ["s8-01-0002", "s8-01-0003"]);
assert.strictEqual(snapshot.primaryId, "s8-01-0002");
assert.strictEqual(snapshot.markdown, editableGroup, "editing a grouped paragraph includes its complete annotations and commentary");
assert.strictEqual(group.slice(snapshot.bodyRanges[0].start, snapshot.bodyRanges[0].end), editableGroup);
assert.strictEqual(snapshot.startLine, 12);
assert.strictEqual(snapshot.endLine, 20);
assert.strictEqual(replaceTranslationSegment(group, snapshot, snapshot.markdown), group, "a no-op must preserve source byte for byte");

const revised = "整段已修改，仍是 $a+b$ [^1]。\n\n重新编辑的另一自然段。\n\n> [注1] 修改后的注释。\n\n> <!-- 笔记 -->\n> 修改后的笔记。\n\n> [注2] 新增注释。";
const updated = replaceTranslationSegment(group, snapshot, revised);
assert.strictEqual(updated, group.replace(editableGroup, revised), "main text, annotations and commentary are replaced together exactly once");
assert.strictEqual((updated.match(/新增注释。/g) || []).length, 1);
for (const unchanged of ["<!-- ids: s8-01-0002 s8-01-0003 -->", "[[notes/Leçon-01#s8-01-0002|阅读笔记]]", "[^1]: 文件脚注。\n    脚注续行。"]) {
  assert.ok(updated.includes(unchanged));
}
assert.ok(!updated.includes("独立的笔记。"));
assert.strictEqual(readTranslationSegment(updated, "s8-01-0002").markdown, revised);
assert.strictEqual(readTranslationSegment(group, "s8-01-0004").markdown, "后一段。");

const concurrentOtherParagraph = group.replace("前一段。", "其他人修改的前段。");
assert.strictEqual(replaceTranslationSegment(concurrentOtherParagraph, snapshot, revised), concurrentOtherParagraph.replace(editableGroup, revised), "other paragraphs' edits survive");
for (const changed of [
  group.replace("第二自然段。", "有人修改正文。"),
  group.replace("注释内容。", "有人修改注释。"),
  group.replace("独立的笔记。", "有人修改笔记。"),
  group.replace("s8-01-0003 -->", "s8-01-0005 -->"),
]) {
  assert.throws(() => replaceTranslationSegment(changed, snapshot, revised), (error) => error.code === "TranslationEditConflict");
}
assert.throws(() => readTranslationSegment(group + "\n<!-- id: s8-01-0003 -->\n重复。", "s8-01-0002"), /对应多个段落/);
assert.throws(() => readTranslationSegment(group, "s8-01-9999"), /找不到/);
for (const insertion of ["新文\n<!-- id: s8-01-0009 -->", "<!-- ids: s8-01-0010 s8-01-0011 -->", "<!-- untranslated -->", "[^n]: 加入脚注", "[[notes/other|阅读笔记]]"]) {
  assert.throws(() => replaceTranslationSegment(group, snapshot, insertion), (error) => error.code === "InvalidTranslationEdit");
}

const plain = "<!-- id: s8-01-0001 -->\n\n原有正文。\n\n<!-- id: s8-01-0002 -->\n\n后一段。";
const plainSnapshot = readTranslationSegment(plain, "s8-01-0001");
const addedAnnotations = "原有正文。\n\n> [注] 新增注释，含 $a+b$。\n\n> <!-- 笔记 -->\n> 新增笔记。";
const withAnnotations = replaceTranslationSegment(plain, plainSnapshot, addedAnnotations);
assert.strictEqual(withAnnotations, plain.replace("原有正文。", addedAnnotations), "notes and commentary can be added to a plain paragraph");
const annotatedSnapshot = readTranslationSegment(withAnnotations, "s8-01-0001");
assert.strictEqual(annotatedSnapshot.markdown, addedAnnotations);
const withoutAnnotations = replaceTranslationSegment(withAnnotations, annotatedSnapshot, "只保留正文。");
assert.strictEqual(withoutAnnotations, plain.replace("原有正文。", "只保留正文。"), "deleting annotations removes them from the source rather than restoring them");
assert.ok(!withoutAnnotations.includes("笔记"));

const notesOnlyContent = "> [注] 没有正文的注释。\n\n> <!-- 笔记 -->\n> 没有正文的笔记。";
const notesOnly = `<!-- id: s8-01-0001 -->\n\n${notesOnlyContent}\n\n<!-- id: s8-01-0002 -->\n\n后段。`;
const notesOnlySnapshot = readTranslationSegment(notesOnly, "s8-01-0001");
assert.strictEqual(notesOnlySnapshot.markdown, notesOnlyContent, "annotations-only segments remain editable");
const notesOnlyRevision = notesOnlyContent.replace("没有正文的注释。", "已修改注释。").replace("没有正文的笔记。", "已修改笔记。");
assert.strictEqual(replaceTranslationSegment(notesOnly, notesOnlySnapshot, notesOnlyRevision), notesOnly.replace(notesOnlyContent, notesOnlyRevision));
const deletedNotesOnly = replaceTranslationSegment(notesOnly, notesOnlySnapshot, "");
assert.strictEqual(deletedNotesOnly, notesOnly.replace(notesOnlyContent, ""));
assert.strictEqual(readTranslationSegment(deletedNotesOnly, "s8-01-0001").markdown, "", "deleting all notes leaves no hidden content to reinsert");
assert.strictEqual(replaceTranslationSegment(deletedNotesOnly, readTranslationSegment(deletedNotesOnly, "s8-01-0001"), ""), deletedNotesOnly);

const repeated = "<!-- id: s8-06-0058 -->\n<!-- id: s8-06-0058 s8-06-0059 -->\n\n重复主 ID 组成一段。\n\n<!-- id: s8-06-0060 -->\n\n后段。";
const repeatedSnapshot = readTranslationSegment(repeated, "s8-06-0059");
assert.deepStrictEqual(repeatedSnapshot.ids, ["s8-06-0058", "s8-06-0059"]);
const repeatedEdit = "新合并段。\n\n> [注] 整组合并的注释。";
assert.strictEqual(replaceTranslationSegment(repeated, repeatedSnapshot, repeatedEdit), repeated.replace("重复主 ID 组成一段。", repeatedEdit));

const standalone = "<!-- ids: s8-01-0002 s8-01-0003 -->\n\n只有多 ID 的段落。\n\n<!-- id: s8-01-0004 -->\n\n后段。";
const standaloneSnapshot = readTranslationSegment(standalone, "s8-01-0003");
assert.strictEqual(standaloneSnapshot.markdown, "只有多 ID 的段落。");
assert.strictEqual(replaceTranslationSegment(standalone, standaloneSnapshot, "新段。"), standalone.replace("只有多 ID 的段落。", "新段。"));

const windows = group.replace(/\n/g, "\r\n");
const windowsSnapshot = readTranslationSegment(windows, "s8-01-0003");
assert.strictEqual(windowsSnapshot.markdown, editableGroup);
assert.strictEqual(replaceTranslationSegment(windows, windowsSnapshot, revised), windows.replace(editableGroup.replace(/\n/g, "\r\n"), revised.replace(/\n/g, "\r\n")), "CRLF and structural boundaries remain unchanged");
assert.strictEqual(replaceTranslationSegment(windows, windowsSnapshot, windowsSnapshot.markdown), windows);

const interleavedContent = "第一部分。\n\n> [注] 第一条。\n\n第二部分。\n\n> <!-- 笔记 -->\n> 第二条。\n\n第三部分。";
const interleaved = `<!-- id: s8-01-0001 -->\n\n${interleavedContent}\n\n<!-- id: s8-01-0002 -->\n\n下一段。`;
const interleavedSnapshot = readTranslationSegment(interleaved, "s8-01-0001");
assert.strictEqual(interleavedSnapshot.markdown, interleavedContent);
const interleavedRevision = interleavedContent.replace("第一条。", "第一条改写。").replace("第二部分。", "修改的第二部分。").replace("> <!-- 笔记 -->\n> 第二条。\n\n", "");
assert.strictEqual(replaceTranslationSegment(interleaved, interleavedSnapshot, interleavedRevision), interleaved.replace(interleavedContent, interleavedRevision));
const wholesale = replaceTranslationSegment(interleaved, interleavedSnapshot, "全部重写。");
assert.strictEqual(wholesale, interleaved.replace(interleavedContent, "全部重写。"), "old notes and commentary are not reinserted after replacing the full content");

const helperGap = "<!-- id: s8-01-0001 -->\n<!-- ids: s8-01-0001 s8-01-0002 -->\n\n第一部分。\n\n> [注] 首段注释。\n\n[[notes/Leçon-01|阅读笔记]]\n\n第二部分。\n\n> <!-- 笔记 -->\n> 尾段笔记。\n\n<!-- id: s8-01-0003 -->\n\n后段。";
const helperSnapshot = readTranslationSegment(helperGap, "s8-01-0002");
assert.strictEqual(helperSnapshot.bodyRanges.length, 2, "only a structural helper splits the editable source ranges");
assert.ok(helperSnapshot.markdown.includes("首段注释。"));
assert.ok(helperSnapshot.markdown.includes("尾段笔记。"));
assert.ok(!helperSnapshot.markdown.includes("阅读笔记"));
const helperRevised = helperSnapshot.markdown.replace("首段注释。", "改写首段注释。").replace("尾段笔记。", "改写尾段笔记。");
assert.strictEqual(replaceTranslationSegment(helperGap, helperSnapshot, helperRevised), helperGap.replace("首段注释。", "改写首段注释。").replace("尾段笔记。", "改写尾段笔记。"));
assert.strictEqual(replaceTranslationSegment(helperGap, helperSnapshot, helperSnapshot.markdown), helperGap);

const comments = "<!-- id: s8-01-0001 -->\n\n正文。\n\n<!-- 说明 -->\n\n> <!-- 笔记 -->\n> 可修改内容。";
const commentSnapshot = readTranslationSegment(comments, "s8-01-0001");
assert.ok(commentSnapshot.markdown.includes("<!-- 说明 -->"));
const commentRevision = commentSnapshot.markdown.replace("说明", "修改说明").replace("可修改内容", "已修改内容");
assert.strictEqual(replaceTranslationSegment(comments, commentSnapshot, commentRevision), comments.replace("说明", "修改说明").replace("可修改内容", "已修改内容"));

const untranslated = "<!-- id: s8-01-0001 -->\n\n<!-- untranslated -->\n\n<!-- id: s8-01-0002 -->\n\n后段。";
const emptySnapshot = readTranslationSegment(untranslated, "s8-01-0001");
assert.strictEqual(emptySnapshot.markdown, "");
const newTranslation = "新增译文。\n\n> [注] 翻译时添加的注释。\n\n> <!-- 笔记 -->\n> 翻译时添加的笔记。";
const filled = replaceTranslationSegment(untranslated, emptySnapshot, newTranslation);
assert.strictEqual(filled, untranslated.replace("<!-- untranslated -->", newTranslation));
assert.ok(!filled.includes("<!-- untranslated -->"));
assert.strictEqual(readTranslationSegment(filled, "s8-01-0001").markdown, newTranslation);
const protectedFootnote = "[^1]: 脚注。\n    示例 <!-- untranslated --> 不属于正文。";
const nextSegment = "<!-- id: s8-01-0002 -->\n\n<!-- untranslated -->";
for (const [body, expected] of [
  ["", "新译文。\n\n"],
  ["<!-- untranslated -->\n\n", "新译文。\n\n"],
  ["已有正文。\n\n<!-- untranslated -->\n\n", "新译文。\n\n\n\n"],
]) {
  const before = `<!-- id: s8-01-0001 -->\n\n${body}${protectedFootnote}\n\n${nextSegment}`;
  const after = replaceTranslationSegment(before, readTranslationSegment(before, "s8-01-0001"), "新译文。");
  assert.strictEqual(after, `<!-- id: s8-01-0001 -->\n\n${expected}${protectedFootnote}\n\n${nextSegment}`,
    "only placeholders in the edited body may be filled or removed");
  assert.strictEqual(readTranslationSegment(after, "s8-01-0001").markdown, "新译文。");
}
const gluedNotes = "<!-- id: s8-01-0001 -->\n\n末句。## Notes\n\n[^1]: 课后脚注。\n";
assert.strictEqual(readTranslationSegment(gluedNotes, "s8-01-0001").markdown, "末句。");

const bookParser = new SegmentParser({ allowTextIds: true });
const bookId = "allouch-amour-fr-backcover-0001";
const anchor = `<a id="${bookId}"></a>`;
const pages = "<!-- source-pdf-pages: 7-8 -->";
const chapterBody = '## <a id="toc_marker-4-3"></a>小标题\n\n正文。\n\n> [注1] 注释。\n\n> <!-- 笔记 -->\n> 笔记。';
const chapter = [
  "<!-- id: " + bookId + " -->", anchor, pages, chapterBody,
  "<!-- id: allouch-amour-fr-backcover-0002 -->", "<!-- source-pages: 9 -->", "后段。",
].join("\n\n");
assert.strictEqual(indexTranslationSource(chapter).markers.length, 0, "book IDs require an explicit parser");
assert.strictEqual(indexTranslationSource(chapter, bookParser).markers.length, 2);
for (const newline of ["\n", "\r\n"]) {
  const source = chapter.replace(/\n/g, newline);
  const before = readTranslationSegment(source, bookId, bookParser);
  assert.strictEqual(before.markdown, chapterBody, "only standalone anchors and page metadata are hidden");
  assert.strictEqual(before.startLine, 6);
  const body = chapterBody.replace(/\n/g, newline);
  const latest = source.replace(pages, "<!-- source-pdf-pages: 7-9 -->");
  assert.strictEqual(replaceTranslationSegment(latest, before, "重写。", bookParser), latest.replace(body, "重写。"));
  const cleared = replaceTranslationSegment(source, before, "", bookParser);
  assert.strictEqual(cleared, source.replace(body, ""));
  const empty = readTranslationSegment(cleared, bookId, bookParser);
  assert.strictEqual(empty.markdown, "");
  const refilled = replaceTranslationSegment(cleared, empty, "补译。", bookParser);
  assert.ok(refilled.indexOf("补译。") > refilled.indexOf(pages), "the anchor and page reference still precede the text");
  assert.strictEqual(readTranslationSegment(refilled, bookId, bookParser).markdown, "补译。");
}
for (const metadata of [anchor, pages, "<!-- source-pages: 7 -->"]) {
  const before = readTranslationSegment(chapter, bookId, bookParser);
  assert.throws(() => replaceTranslationSegment(chapter, before, "正文。\n" + metadata, bookParser),
    (error) => error.code === "InvalidTranslationEdit");
}
const oldStyle = `<!-- id: s8-01-0001 -->\n${anchor}\n${pages}\n正文。`;
assert.strictEqual(readTranslationSegment(oldStyle, "s8-01-0001").markdown, `${anchor}\n${pages}\n正文。`,
  "the seminar editor keeps its existing rules");
const aliasedBody = '第一句。<!-- gw-alias: freud-01-05-0958 -->第二句。<a href="#freud-01-05-0959">[注8]</a>';
const head = "> [注8](#freud-01-05-0409) 这是原注。";
const continuation = "> 原注接下来的内容。";
for (const newline of ["\n", "\r\n"]) {
  const source = [
    "<!-- id: freud-01-05-0409 -->", "<!-- gw-pages: 142 -->", "<!-- gw-order: 23 -->", "<!-- gw-type: body -->",
    aliasedBody, "[[notes/freud-01-05#freud-01-05-0409|阅读笔记]]", "",
    "<!-- id: freud-01-05-0959 -->", "<!-- gw-note-anchor: freud-01-05-0409 -->", "<!-- gw-type: note -->",
    head, ">", "> [[notes/freud-01-05#freud-01-05-0959|阅读笔记]]", ">",
    "> <!-- id: freud-01-05-0960 -->", "> <!-- gw-note-head: freud-01-05-0959 -->",
    "> <!-- gw-note-anchor: freud-01-05-0409 -->", "> <!-- gw-type: note -->",
    continuation, ">", "> [[notes/freud-01-05#freud-01-05-0960|阅读笔记]]", "",
    "<!-- id: freud-01-05-0410 -->", "后段。 ^freud-01-05-0410",
  ].join(newline);
  const index = indexTranslationSource(source, freudParser);
  assert.strictEqual(index.markers.length, 4);
  const alias = index.readSegment("freud-01-05-0958");
  assert.strictEqual(alias.primaryId, "freud-01-05-0409");
  assert.strictEqual(alias.markdown, aliasedBody.replace(/<!--.*?-->/, ""));
  assert.strictEqual(alias.startLine, 4);
  for (const [id, before, after] of [
    ["freud-01-05-0958", "第一句", "改过的第一句"], ["freud-01-05-0409", "第二句", "再改第二句"],
    ["freud-01-05-0959", head, head.replace("原注", "修改后的原注")],
    ["freud-01-05-0960", continuation, "> 修改后的续注。"], ["freud-01-05-0410", "后段。", "修改后的后段。"],
  ]) {
    const snapshot = index.readSegment(id);
    assert.doesNotMatch(snapshot.markdown, /<!--|阅读笔记|\^freud-|\n>$/);
    assert.ok(snapshot.markdown.includes(before));
    assert.strictEqual(replaceTranslationSegment(source, snapshot, snapshot.markdown, freudParser), source);
    const updated = replaceTranslationSegment(source, snapshot, snapshot.markdown.replace(before, after), freudParser);
    assert.strictEqual(updated, source.replace(before, after), id);
    assert.strictEqual(readTranslationSegment(updated, id, freudParser).markdown, snapshot.markdown.replace(before, after));
  }
  for (const value of ["删除原注链接。", alias.markdown + "\n<!-- gw-note-head: x -->",
    alias.markdown + "\n> [[notes/freud-01-05#freud-01-05-0409|阅读笔记]]"]) {
    assert.throws(() => replaceTranslationSegment(source, alias, value, freudParser), { code: "InvalidTranslationEdit" });
  }
  assert.throws(() => replaceTranslationSegment(source.replace("0958", "0957"), alias, alias.markdown, freudParser),
    { code: "TranslationEditConflict" });
  assert.throws(() => readTranslationSegment(source + newline + "<!-- id: freud-01-05-0958 -->", alias.primaryId, freudParser),
    { code: "TranslationSegmentConflict" });
}
const nb = "<!-- id: freud-nb-01-0001 -->\n<!-- gw-pages: pending -->\n## 报告\n\n<!-- gw-navigation -->\n[↗](../../../sources/nb/01.pdf#page=1)";
const nbSnapshot = readTranslationSegment(nb, "freud-nb-01-0001", freudParser);
assert.strictEqual(nbSnapshot.markdown, "## 报告");
assert.strictEqual(replaceTranslationSegment(nb, nbSnapshot, "## 新标题", freudParser), nb.replace("报告", "新标题"));
const emptied = replaceTranslationSegment(nb, nbSnapshot, "", freudParser);
const emptyNb = readTranslationSegment(emptied, nbSnapshot.primaryId, freudParser);
const restored = replaceTranslationSegment(emptied, emptyNb, "补回标题", freudParser);
assert.match(restored, /gw-pages: pending -->\s+补回标题\s+<!-- gw-navigation -->\n\[↗\]/);
const historical = '<!-- id: gw-bib-01-0058 -->\n<a id="gw-bib-01-0999"></a>\n书目。';
const oldAnchor = readTranslationSegment(historical, "gw-bib-01-0999", freudParser);
assert.strictEqual(oldAnchor.primaryId, "gw-bib-01-0058");
assert.strictEqual(replaceTranslationSegment(historical, oldAnchor, "书目修订。", freudParser), historical.replace("书目。", "书目修订。"));
console.log("translation inline source tests passed");
