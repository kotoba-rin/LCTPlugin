const assert = require("node:assert/strict");
const { decorateFreudPreview } = require("../src/freud-reading");

const original = "texts/05_GW-V_1904-1905/original/03-Drei-Abhandlungen.md";
const translation = original.replace("/original/", "/translation/");
const first = "freud-05-03-0062";
const head = "freud-05-03-0309";
const continuation = "freud-05-03-0310";
const source = [
  "# 性学三论",
  "<!-- id: " + first + " -->",
  "",
  "<!-- gw-type: body -->",
  "正文。",
  "",
  "> [注] 译者注。",
  "",
  "<!-- id: " + head + " -->",
  "<!-- gw-type: note -->",
  "> [注12](#" + first + ") 原注开头。",
  ">",
  "> <!-- id: " + continuation + " -->",
  "> <!-- gw-note-head: " + head + " -->",
  "> <!-- gw-note-anchor: " + first + " -->",
  "> 对于把同性恋者划作禀性特殊的一群、同其余的人分开来的企图，精神分析研究坚决反对。",
].join("\r\n");

function setup(sourcePath = translation, text = source, start = 4, end = start) {
  const paragraphs = [];
  const results = [];
  const element = {
    dataset: {}, querySelectorAll: () => paragraphs,
    paragraph(textContent) {
      const p = { textContent, after(detail) { detail.placedAfter = p; } };
      paragraphs.push(p);
      return p;
    },
  };
  const plugin = {
    lacanBacklinks: new Map([first, head, continuation].map(id => [id, [{}]])),
    nextAnimationFrame: async () => {},
    renderLacanBacklinks(host, id) {
      assert.equal(host, element);
      const detail = { id };
      results.push(detail);
      return detail;
    },
  };
  const info = { text, lineStart: start, lineEnd: end };
  const context = { sourcePath, getSectionInfo: () => info };
  return { element, results, plugin, context, info, render: () => decorateFreudPreview(plugin, element, context) };
}

async function run() {
  for (const [path, language] of [[original, "original"], [translation, "translation"]]) {
    const section = setup(path);
    await section.render();
    assert.equal(section.element.dataset.lctFreudLanguage, language);
    assert.deepEqual(section.results, [{ id: first }]);
  }
  for (const [path, id] of [
    ["supplement/19_GW-Nachtragsband_1885-1938/translation/33-Entwurf.md", "freud-nb-33-0001"],
    ["appendices/GW-01-Vorwort.md", "gw-ed-01-0001"],
    ["appendices/bibliography/translation/GW-01-Bibliographische-Anmerkung.md", "gw-bib-01-0001"],
  ]) {
    const section = setup(path, "<!-- id: " + id + " -->\n\n## Heading", 2);
    section.plugin.lacanBacklinks.set(id, [{}]);
    await section.render();
    assert.deepEqual(section.results, [{ id }]);
  }
  for (const [start, end] of [[0, 3], [5, 7], [8, 9], [11, 14], [99, 99], [-1, 4], [4, 3]]) {
    const section = setup(translation, source, start, end);
    await section.render();
    assert.deepEqual(section.results, [], "comments, detached notes and invalid ranges must not get backlinks");
  }
  const second = setup(translation, source, 15);
  await second.render();
  assert.deepEqual(second.results, [{ id: continuation }]);
  const quote = setup(translation, source, 10, 15);
  const firstP = quote.element.paragraph("注12 原注开头。");
  const secondP = quote.element.paragraph(source.split("\n").at(-1).slice(2));
  await quote.render();
  assert.deepEqual(quote.results, [{ id: head, placedAfter: firstP }, { id: continuation, placedAfter: secondP }]);
  const ambiguous = setup(translation, source, 10, 15);
  ambiguous.element.paragraph("注12 原注开头。");
  ambiguous.element.paragraph("注12 原注开头。");
  await ambiguous.render();
  assert.deepEqual(ambiguous.results, []);
  const duplicate = setup(translation, source + "\n<!-- id: " + first + " -->\n重复");
  await duplicate.render();
  assert.deepEqual(duplicate.results, []);
  const initial = setup(translation, "");
  initial.plugin.nextAnimationFrame = async () => { initial.info.text = source; };
  await initial.render();
  assert.deepEqual(initial.results, [{ id: first }]);
  const recycled = setup(translation, "");
  recycled.plugin.nextAnimationFrame = async () => {
    recycled.context.getSectionInfo = () => ({ text: source, lineStart: 15, lineEnd: 15 });
  };
  await recycled.render();
  assert.deepEqual(recycled.results, []);
  console.log("Freud Markdown preview tests passed");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
