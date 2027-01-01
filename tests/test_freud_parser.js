const assert = require("node:assert/strict");
const { bilingualPaths, readBilingualText, freudParser } = require("../src/bilingual-text");

async function run() {
  const files = new Map();
  const vault = {
    getAbstractFileByPath: (path) => files.get(path),
    cachedRead: async (file) => file.content,
  };
  for (const path of [
    "appendices/README.md", "appendices/original/GW-01-Vorwort.md",
    "appendices/bibliography/GW-01-book/translation/example.md",
    "supplement/notes/translation/Article.md", "supplement/19_GW-Nachtragsband/translation/../x.md",
  ]) assert.equal(bilingualPaths(path), null, path);

  for (const [folder, filename, id] of [
    ["texts/01_GW-I_1892-1899", "05-Studien-über-Hysterie-1895.md", "freud-01-05-0001"],
    ["supplement/19_GW-Nachtragsband_1885-1938", "98-Auszüge-aus-zwei-Briefen.md", "freud-nb-98-0001"],
    ["appendices", "GW-01-Vorwort-der-Herausgeber.md", "gw-ed-01-0001"],
    ["appendices/bibliography", "GW-01-Bibliographische-Anmerkung.md", "gw-bib-01-0001"],
  ]) {
    const originalPath = folder + (folder.startsWith("appendices") ? "/" : "/original/") + filename;
    const translationPath = folder + "/translation/" + filename;
    const paths = { originalPath, translationPath, isLesson: false, isFreud: true };
    assert.deepEqual(bilingualPaths(originalPath), paths);
    assert.deepEqual(bilingualPaths(translationPath.replaceAll("/", "\\")), paths);
    const marker = "<!-- id: " + id + " -->\n";
    const original = { extension: "md", content: marker + "Text" };
    const translation = { extension: "md", content: marker + "译文" };
    files.set(originalPath, original);
    assert.equal(await readBilingualText(vault, paths), null);
    files.set(translationPath, translation);
    for (const [code, label] of [
      ["de", "德语原文"], ["fr", "法语原文"], ["en", "英语原文"], ["es", "西班牙语原文"],
      ["it", "意大利语原文"], ["la", "拉丁语原文"], ["grc", "古希腊语原文"],
    ]) {
      original.content = "<!-- source-language: " + code + " -->\n" + marker + "Text";
      translation.content = "<!-- target-language: zh -->\n" + marker + "译文 ^" + id;
      const data = await readBilingualText(vault, paths);
      assert.equal(data.isFreud, true);
      assert.equal(data.originalLanguage, code);
      assert.equal(data.originalLabel, label);
      assert.equal(data.originals[0].primaryId, id);
      assert.equal(data.translations[0].markdown, "译文");
      assert.equal(data.translationText, translation.content);
    }
    for (const metadata of ["source-language: de", "target-language: fr", "source_language: unknown"]) {
      translation.content = "<!-- " + metadata + " -->\n" + marker + "译文";
      assert.equal(await readBilingualText(vault, paths), null);
    }
    original.content = "<!-- source-language: unknown -->\n" + marker + "Text";
    translation.content = marker + "译文";
    assert.equal(await readBilingualText(vault, paths), null);
    original.content = marker + "Text";
    translation.content = "<!-- id: freud-nb-02-0002 -->\n另一篇";
    assert.equal(await readBilingualText(vault, paths), null);
    original.content = "Text";
    translation.content = "译文";
    assert.equal(await readBilingualText(vault, paths), null);
  }

  const path = "texts/01_GW-I_1892-1899/translation/05-Studien-über-Hysterie-1895.md";
  const source = [
    "# 标题",
    '<a id="freud-01-05-title"></a>',
    "<!-- source-language: de -->",
    '> **项目编者注** <span id="freud-01-05-title-note">导读</span>',
    "<!-- id: freud-01-05-0217 -->",
    '<a id="freud-01-05-0217"></a>',
    "<!-- gw-pages: 121 -->",
    '正文<a id="freud-01-05-ref-1" href="#freud-01-05-0922">[注1]</a> ^freud-01-05-0217',
    "![插图](../files/figure.png)",
    "<!-- id: freud-01-05-0922 -->",
    "> 原注",
    "^freud-01-05-0922",
    ">",
    "> <!-- id: freud-01-05-0923 -->",
    "> <!-- gw-note-anchor: freud-01-05-0217 -->",
    "> <!-- gw-note-head: freud-01-05-0922 -->",
    "> <!-- gw-type: note -->",
    '> <a id="freud-01-05-0923"></a>续注^freud-01-05-0923',
    "<!-- id: freud-01-05-0218 -->",
    "<!-- source-language: en -->",
    "English",
  ].join("\r\n");
  const blocks = freudParser.parse(source, path);
  assert.deepEqual(blocks.map((block) => [block.startLine, block.endLine]), [[4, 8], [9, 12], [13, 17], [18, 20]]);
  for (const block of blocks) {
    assert.equal(block.sourcePath, path);
    assert.equal(block.markdown, block.visibleText);
    assert.doesNotMatch(block.markdown, /<!--|\^freud-|\bid=|<span>/);
    assert.equal(new Set(block.ids).size, block.ids.length);
  }
  for (const alias of ["freud-01-05-title", "freud-01-05-title-note", "freud-01-05-ref-1"]) {
    assert.equal(freudParser.findByRequestedId(blocks, alias), blocks[0]);
  }
  assert.match(blocks[0].markdown, /> \*\*项目编者注\*\* 导读/);
  assert.ok(blocks[0].markdown.includes('正文<a href="#freud-01-05-0922">[注1]</a>'));
  assert.ok(blocks[0].markdown.includes("![插图](../files/figure.png)"));
  assert.equal(blocks[1].markdown, "> 原注");
  assert.equal(blocks[2].markdown, "> 续注");
  assert.equal(blocks[2].noteAnchor, blocks[0].primaryId);
  assert.equal(blocks[2].noteHead, blocks[1].primaryId);
  assert.equal(blocks[3].originalLanguage, "en");
  assert.equal(blocks[3].originalLabel, "英语原文");
  assert.deepEqual(blocks.map((block) => block.bodyLine), [7, 10, 17, 20]);
  const modern = freudParser.parse([
    "<!-- id: freud-01-05-0409 -->",
    "<!-- gw-pages: 142 -->",
    "",
    "第一句。<!-- gw-alias: freud-01-05-0958 -->第二句。",
    "> <!-- id: freud-01-05-0960 -->",
    "> <!-- gw-note-head: freud-01-05-0959 -->",
    "> 续注",
  ].join("\n"), path);
  assert.deepEqual(modern[0].ids, ["freud-01-05-0409", "freud-01-05-0958"]);
  assert.equal(modern[0].markdown, "第一句。第二句。");
  assert.equal(modern[0].bodyLine, 3);
  assert.equal(modern[1].bodyLine, 6);
  const linked = freudParser.parse([
    "> <!-- id: freud-01-05-0960 -->",
    "> <!-- gw-note-head: freud-01-05-0959 -->",
    "> 续注", ">", "> [[notes/freud-01-05#freud-01-05-0960|阅读笔记]]",
  ].join("\r\n"), path);
  assert.match(linked[0].markdown, /阅读笔记/);
  assert.equal(linked[0].visibleText, "> 续注", "reading-note helpers are not source text for interpretation");
  console.log("Freud bilingual parsing tests passed");
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
