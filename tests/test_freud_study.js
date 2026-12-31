const assert = require("node:assert/strict");
const { test } = require("node:test");
const { notePath, insertNoteLink, snapshot } = require("../src/freud-study");
const { freudParser } = require("../src/bilingual-text");
const { readTranslationSegment, replaceTranslationSegment } = require("../src/translation-inline-source");
const root = "texts/01_GW-I_1892-1899";
const tr = root + "/translation/05-Test.md";
const id = "freud-01-05-0001", note = "freud-01-05-0002", next = "freud-01-05-0003";
const linked = key => "[[notes/freud-01-05#" + key + "|阅读笔记]]";
const comments = key => "<!-- id: " + key + " -->";
const orig = ["<!-- source-language: fr -->", "> **项目编者注 · 法文原作**", comments(id), "Une phrase."].join("\n\n");
const text = [
  "<!-- source-language: fr -->", comments(id), "<!-- gw-alias: freud-01-05-0999 -->", "<!-- gw-order: 1 -->",
  "译文。", "> [注] 段落译注。", "> <!-- 笔记 -->\n> [注] 我的理解。", comments(note),
  "<!-- gw-type: note -->", "<!-- gw-note-anchor: " + id + " -->",
  "> [注1](#" + id + ") 原注。\n>\n> " + comments(next) + "\n> <!-- gw-type: note -->\n> <!-- gw-note-head: " + note + " -->\n> 续段。",
  "> [注] 对原注的译注。", "> <!-- 笔记 -->\n> 续段私注。", "",
].join("\r\n").replace(/(?<!\r)\n/g, "\r\n");

test("GW chapter paths and supplement with no original", () => {
  assert.equal(notePath(tr, id), root + "/notes/freud-01-05.md");
  assert.equal(notePath(tr.replace("/translation/", "/original/"), id), "");
  assert.equal(notePath(tr, "freud-01-06-0001"), "");
  assert.equal(notePath("appendices/translation/GW-01-Vorwort-der-Herausgeber.md", "gw-ed-01-0001"), "appendices/notes/gw-ed-01.md");
  const path = "supplement/19_GW-Nachtragsband_1885-1938/translation/91-Test.md";
  const key = "freud-nb-91-0001";
  assert.equal(notePath(path, key), "supplement/19_GW-Nachtragsband_1885-1938/notes/freud-nb-91.md");
  const src = [comments(key), "<!-- gw-type: note -->", "> [注1] 主编按。", "<!-- gw-navigation -->\n[↗](../../../sources/nb/private.pdf#page=1)"].join("\n\n");
  const doc = snapshot(path, key, src, "");
  assert.match(doc.original, /补遗卷未提供原文/);
  assert.equal(doc.translation, "> [注1] 主编按。");
  const withLink = insertNoteLink(src, key, "[[notes/freud-nb-91#" + key + "|阅读笔记]]");
  assert(withLink.endsWith(src.slice(src.indexOf("<!-- gw-navigation"))));
  assert.throws(() => snapshot(tr, id, text, ""), /原文/);
});

test("chapter snapshots collect related notes and continuations without unrelated private commentary", () => {
  const doc = snapshot(tr, "freud-01-05-0999", text, orig);
  assert.deepEqual(doc.ids, [id, "freud-01-05-0999"]);
  const legacy = snapshot(tr, id, text.replace("<!-- 笔记 -->", "<!-- 建言 -->"), orig);
  assert.equal(legacy.commentary, doc.commentary.replace("<!-- 笔记 -->", "<!-- 建言 -->"));
  assert.equal(legacy.annotations, doc.annotations);
  assert.equal(doc.originalLabel, "法语原文");
  assert.equal(doc.original, "Une phrase.");
  assert.equal(doc.translation, "译文。");
  for (const s of ["项目编者注", "段落译注。", "原注。", "续段。", "对原注的译注。"]) assert(doc.annotations.includes(s), s);
  assert(!doc.annotations.includes("私注") && !doc.annotations.includes("我的理解"));
  assert(doc.commentary.includes("我的理解"));
  const direct = snapshot(tr, next, text, text);
  assert.equal(direct.translation, "> 续段。");
  assert(direct.annotations.includes("对原注的译注"));
  assert(direct.commentary.includes("续段私注"));
});

test("note links are idempotent, CRLF-safe and coexist with editing a continuation", () => {
  let changed = text;
  for (const key of [id, note, next]) {
    changed = insertNoteLink(changed, key, linked(key));
    assert.equal(insertNoteLink(changed, key, linked(key)), changed);
    assert(!/(?<!\r)\n/.test(changed));
    assert.equal(changed.split(linked(key)).length, 2);
  }
  const segment = readTranslationSegment(changed, next, freudParser);
  const edit = replaceTranslationSegment(changed, segment, segment.markdown.replace("续段。", "续段修订。"), freudParser);
  assert.equal(edit, changed.replace("续段。", "续段修订。"));
  const doc = snapshot(tr, id, changed, orig);
  assert(!doc.annotations.includes("阅读笔记") && !doc.annotations.endsWith(">"));
  assert.deepEqual(doc, snapshot(tr, id, text, orig));
});

test("bibliography editorial note anchors are not mistaken for additional segment IDs", () => {
  const path = "appendices/bibliography/translation/GW-01-Bibliographische-Anmerkung.md";
  const key = "gw-bib-01-0058", nk = "gw-bib-01-0068";
  const doc = [comments(key), '正文。<a id="gw-bib-01-ref-1" href="#gw-bib-01-note-1">[注1]</a>',
    comments(nk), "<!-- gw-type: note -->", '<a id="gw-bib-01-note-1"></a>', "> [注1](#gw-bib-01-ref-1) 书目说明。"].join("\n\n");
  assert.equal(notePath(path, key), "appendices/bibliography/notes/gw-bib-01.md");
  const result = snapshot(path, key, doc, doc);
  assert.deepEqual(result.ids, [key]);
  assert.match(result.annotations, /书目说明/);
  assert.match(snapshot(path, nk, doc, doc).translation, /书目说明/);
});
