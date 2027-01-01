const assert = require("node:assert/strict");
const { bilingualPaths, readBilingualText } = require("../src/bilingual-text");

async function run() {
  const files = new Map();
  const vault = {
    getAbstractFileByPath: (path) => files.get(path),
    cachedRead: async (file) => file.content,
  };
  for (const path of [
    "texts/Écricts/translation/README.md", "texts/Écricts/notes/Article-30.md",
    "texts/Écricts/original/../translation/Article-30.md", "texts/../original/foo.md",
    "other/texts/book/translation/Foo.md", "texts/book/translation/image.jpg",
    "texts/book/glossary.md", "知识库/欲望.md",
  ]) assert.equal(bilingualPaths(path), null, path);

  for (const [originalPath, id] of [
    ["texts/Écricts/original/Article-30.md", "ecrits-30-0001"],
    ["texts/Écricts/original/Index-01.md", "ecrits-36-0001"],
    ["texts/j-l-en-gel-jean-allouch/original/J-L-en-gel.md", "allouch-jlgel-0001"],
    ["texts/le-neveu-de-lacan-jacques-alain-miller/original/Journal-01.md", "miller-neveu-08-0001"],
    ["texts/l-amour-lacan-jean-allouch-extraits/original/Prologue.md", "allouch-amour-fr-prologue-0001"],
    ["texts/lettres-a-sade/original/Part-01.md", "lettres-sade-01-0001"],
    ["text/书库/另一本文集/original/第一卷/前言.md", "livre-preface-01"],
    ["texts/another-author/original/Leçon-01.md", "livre-01-0001"],
  ]) {
    const translationPath = originalPath.replace("/original/", "/translation/");
    const paths = bilingualPaths(originalPath);
    assert.deepEqual(paths, { originalPath, translationPath, isLesson: false });
    assert.deepEqual(bilingualPaths(translationPath.replaceAll("/", "\\")), paths);
    const marker = "<!-- id: " + id + " -->\n";
    const original = { extension: "md", content: marker + "Bonjour." };
    const translation = { extension: "md", content: marker + "你好。" };
    files.set(originalPath, original);
    assert.equal(await readBilingualText(vault, paths), null, "a book needs both files");
    files.set(translationPath, translation);
    const data = await readBilingualText(vault, paths);
    assert.equal(data.originals[0].primaryId, id);
    assert.equal(data.translations[0].markdown, "你好。");
    translation.content = '---\nsource_language: "fr"\ntranslation_language: zh-CN\n---\n' + marker + "![封面](cover.png)";
    assert.ok(await readBilingualText(vault, paths), "image-only text can have a valid bilingual pair");
    for (const metadata of ["<!-- source-language: es -->", '---\nsource-language: "de"\n---', "source_language: en", "translation_language: ja"]) {
      original.content = metadata + "\n" + marker + "Texte.";
      assert.equal(await readBilingualText(vault, paths), null);
    }
    original.content = marker + "Bonjour.";
    translation.content = "source_language: es\n" + marker + "你好。";
    assert.equal(await readBilingualText(vault, paths), null);
    translation.content = "<!-- id: unrelated-01 -->\n你好。";
    assert.equal(await readBilingualText(vault, paths), null, "unrelated IDs do not form a pair");
    original.content = "Texte.";
    translation.content = "---\nsource_language: fr\n---\n<!-- 译文 -->";
    assert.equal(await readBilingualText(vault, paths), null, "metadata alone is not a Chinese text");
  }
  const germanPath = bilingualPaths("texts/another-author/original/Leçon-01.md");
  const projects = { example: { language: "de", volumes: [{ slug: "another-author" }] } };
  files.get(germanPath.originalPath).content = "<!-- source-language: de -->\n<!-- id: sample-01 -->\nGuten Tag.";
  files.get(germanPath.translationPath).content = "source_language: de-DE\n<!-- id: sample-01 -->\n你好。";
  const pair = await readBilingualText(vault, germanPath, projects);
  assert.equal(pair.originalLanguage, "de");
  assert.equal(pair.originalLabel, "德语原文");
  assert.equal(pair.originals[0].primaryId, "sample-01");
  assert.equal(await readBilingualText(vault, germanPath), null, "an unconfigured generic pair keeps the French default");
  files.get(germanPath.translationPath).content = "source_language: fr\n<!-- id: sample-01 -->\n你好。";
  assert.equal(await readBilingualText(vault, germanPath, projects), null, "a mismatched language must not be presented as German");
  console.log("bilingual text discovery tests passed");
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
