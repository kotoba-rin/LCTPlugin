const assert = require("node:assert/strict");
const { vaultFolders } = require("./vault-folders");
const {
  segmentUri, readBacklinks, findFreudPath, freudLinkTarget, openFreudSegment, openBilingualSegment, renderBacklinks,
  decorateSeminarReferences, protocolSegmentId, findFreudLesson,
} = require("../src/freud-reading");

const gw = "freud-02-01-0295";
const nb = "freud-nb-33-0145";
const seminar = "s19b-01-0005";
const row = { id: seminar, label: "第19b卷 · 第1课 · 0005", topic: "释梦与梦的意义", preview: "这一段讨论《释梦》。" };
const index = (id, rows) => JSON.stringify({ version: 1, backlinks: { [id]: rows } });
const links = readBacklinks(index(gw, [row]));
assert.deepEqual(links.get(gw), [row]);
assert.throws(() => readBacklinks(index(gw, [row, row])));
assert.throws(() => readBacklinks(index(gw, [{ ...row, id: "https://example.org" }])));
assert.throws(() => readBacklinks(index(gw, [{ ...row, preview: 1 }])));
assert.throws(() => readBacklinks(index("s1-01-0001", [row])));
assert.throws(() => readBacklinks('{"version":3}'));
assert.equal(segmentUri(gw), "obsidian://lct-segment?vault=Freud-Chinese-Translation-Project&id=" + gw);
assert.equal(segmentUri(seminar), "obsidian://lct-segment?vault=Lacan-Chinese-Translation-Project&id=" + seminar);
assert.throws(() => segmentUri(seminar + "&file=somewhere"));

function node() {
  return {
    dataset: {}, children: [],
    createSpan(opts) { return this.createEl("span", opts); },
    createEl(tag, opts = {}) { const child = { ...node(), tag, ...opts }; this.children.push(child); return child; },
  };
}
const host = node();
renderBacklinks(host, gw, links);
const details = host.children[0];
assert.equal(details.open, true);
const li = details.children[1].children[0];
assert.equal(li.children[0].attr.href, segmentUri(seminar));
assert.equal(li.children[0].attr.title, seminar + "\n" + row.preview);
assert.ok(li.children[1].text.includes(row.topic));
const crowded = node();
renderBacklinks(crowded, nb, new Map([[nb, Array(5).fill(row)]]));
assert.equal(crowded.children[0].open, false);

const paths = [
  "texts/02_GW-II-III_1900-1901/translation/01-Die-Traumdeutung-1900.md",
  "supplement/19_GW-Nachtragsband_1885-1938/translation/33-Entwurf.md",
  "appendices/bibliography/translation/GW-01-Bibliographische-Anmerkung.md",
  "appendices/translation/GW-01-Vorwort-der-Herausgeber.md",
];
const vault = {
  ...vaultFolders(paths),
  getAbstractFileByPath: path => ({ path }),
  cachedRead: async () => "<!-- id: " + gw + " -->\n\n译文",
};
const catalog = { seminars: [{ lessons: paths.map(translationPath => ({ translationPath })) }] };
for (const [i, id] of [gw, nb, "gw-bib-01-0005", "gw-ed-01-0005"].entries()) {
  assert.equal(findFreudLesson(catalog, id), catalog.seminars[0].lessons[i]);
  assert.equal(findFreudPath(vault, id), paths[i]);
  const original = paths[i].replace("/translation/", i < 2 ? "/original/" : "/");
  assert.equal(findFreudPath(vault, id, "original"), original);
  assert.deepEqual(freudLinkTarget({ getAttribute: () => original + "#" + id }), { id, language: "original" });
}
assert.equal(findFreudLesson(null, gw), null);
assert.equal(findFreudLesson(catalog, seminar), null);
assert.equal(findFreudLesson({ seminars: [...catalog.seminars, ...catalog.seminars] }, gw), null);
const lookups = [];
const scoped = vaultFolders([...paths,
  "texts/01_GW-I_1892-1899/translation/01-Hypnose.md",
  "texts/02_GW-II-III_1900-1901/notes/01-Privat.md",
  "texts/02_GW-II-III_1900-1901/translation/archived/01-Old.md",
  "private/translation/01-Private.md",
]);
const tracked = { getFolderByPath(path) { lookups.push(path); return scoped.getFolderByPath(path); } };
assert.equal(findFreudPath(tracked, seminar), null);
assert.equal(findFreudPath(tracked, "freud-../../private"), null);
assert.deepEqual(lookups, [], "invalid IDs do not read any folder");
assert.equal(findFreudPath(tracked, gw), paths[0]);
assert.deepEqual(lookups, ["texts", "texts/02_GW-II-III_1900-1901/translation"]);
const duplicate = vaultFolders([...paths, "texts/02_GW-another/translation/01-Another.md"]);
assert.equal(findFreudPath(duplicate, gw), null, "ambiguous volume/work numbers do not choose a file");
const mapped = paths[1].replace("supplement/", "texts/");
assert.equal(findFreudPath(vaultFolders([...paths, mapped]), nb), mapped, "prefer a current download over the legacy copy");
assert.equal(findFreudPath(vaultFolders([...paths, mapped, mapped.replace("Entwurf", "Entwurf-2")]), nb),
  null, "an ambiguous current work cannot fall back to an old copy");
assert.deepEqual(freudLinkTarget({ getAttribute: () => "app://obsidian.md/texts%2F02_GW%2Foriginal%2Fx.md#" + gw }),
  { id: gw, language: "original" });
assert.equal(freudLinkTarget({ getAttribute: () => "https://example.org/#" + gw }), null);
assert.equal(freudLinkTarget({ getAttribute: () => "obsidian://open?vault=other#^" + gw }), null);
for (const path of ["notes/freud-02-01", "texts/02_GW-II/notes/freud-02-01.md", "appendices%2Fnotes%2Ffreud-02-01"]) {
  assert.equal(freudLinkTarget({ getAttribute: () => path + "#" + gw }), null, "reading notes must open their own headings");
}
assert.equal(protocolSegmentId("obsidian://open?vault=Freud-Chinese-Translation-Project&file=notes%2Ffreud-02-01.md#" + gw), null);
assert.deepEqual(freudLinkTarget({
  getAttribute: () => "#" + gw, closest: () => ({ dataset: { lctFreudLanguage: "original" } }),
}), { id: gw, language: "original" });
const hrefs = [
  segmentUri(gw),
  "obsidian://open?vault=Freud-Chinese-Translation-Project&file=" + encodeURIComponent(paths[0] + "#^" + gw),
  "obsidian://open?vault=Other&file=" + encodeURIComponent(paths[0] + "#^" + gw),
  "obsidian://open?vault=Freud-Chinese-Translation-Project&file=" + encodeURIComponent(paths[0] + "#^oops"),
];
assert.deepEqual(hrefs.map(protocolSegmentId), [gw, gw, null, null]);
assert.equal(protocolSegmentId(segmentUri(seminar)), seminar);
assert.equal(protocolSegmentId(segmentUri(seminar).replace(seminar, gw)), null);
assert.equal(protocolSegmentId(segmentUri(gw).replace("obsidian:", "https:")), null);
assert.equal(protocolSegmentId(segmentUri(gw).replace(gw, "file.md")), null);
assert.equal(protocolSegmentId("obsidian://open?vault=Freud-Chinese-Translation-Project&file=x.md#^" + gw), gw);
const anchors = hrefs.map(href => ({
  href, textContent: "《释梦》· 释梦与梦的意义",
  getAttribute(key) { return this[key]; }, setAttribute(key, value) { this[key] = value; },
}));
decorateSeminarReferences({ querySelectorAll: () => anchors });
assert.deepEqual(anchors.map(a => a.href), [segmentUri(gw), segmentUri(gw), ...hrefs.slice(2)]);
assert.ok(anchors.every(a => a.textContent === "《释梦》· 释梦与梦的意义"));

async function navigation() {
  const states = [];
  const leaf = { view: {}, setViewState: async state => states.push(state) };
  const workspace = { activeLeaf: leaf, getLeavesOfType: () => [], getLeaf: () => leaf };
  const plugin = { app: { workspace, vault } };
  await openFreudSegment(plugin, gw);
  assert.equal(states[0].state.sourcePath, paths[0]);
  assert.equal(states[0].state.readingPosition.segmentId, gw);
  await assert.rejects(openFreudSegment(plugin, "freud-02-01-9999"), /未找到分段/);
  const alias = "freud-02-01-0999";
  vault.cachedRead = async () => "<!-- id: " + gw + " -->\n\n文中<!-- gw-alias: " + alias + " -->别名";
  await openFreudSegment(plugin, alias);
  assert.equal(states[1].state.readingPosition.segmentId, gw);
  const originalPath = findFreudPath(vault, nb, "original");
  vault.getAbstractFileByPath = path => path === originalPath ? null : { path };
  vault.cachedRead = async () => "<!-- id: " + nb + " -->\n<!-- gw-type: body -->\n\n补遗译文";
  const previews = [];
  plugin.openFreudTranslation = (file, line) => previews.push([file.path, line]);
  await openFreudSegment(plugin, nb);
  await openFreudSegment(plugin, nb, "original");
  assert.deepEqual(previews, [[paths[1], 3], [paths[1], 3]]);
  await assert.rejects(openFreudSegment(plugin, "freud-nb-33-0999"), /未找到分段/);
  assert.equal(previews.length, 2);
  assert.equal(states.length, 2, "do not replace a missing original with an empty bilingual view");
  vault.getAbstractFileByPath = path => ({ path });
  for (const [language, sourcePath] of [["original", originalPath], ["translation", paths[1]]]) {
    await openFreudSegment(plugin, nb, language);
    assert.deepEqual(states.pop().state, { sourcePath, readingPosition: { segmentId: nb, language } });
  }
  assert.equal(previews.length, 2, "paired supplement links open the requested bilingual lane");
  vault.cachedRead = async () => "<!-- id: " + gw + " -->\n正文\n<!-- id: " + gw + " -->\n重复";
  await assert.rejects(openFreudSegment(plugin, gw), /不唯一/);
  vault.cachedRead = async () => { workspace.activeLeaf = {}; return "<!-- id: " + gw + " -->\n\n译文"; };
  await openFreudSegment(plugin, gw);
  assert.equal(states.length, 2);
}

async function reusedTab() {
  const editor = {};
  const activeLeaf = { view: { contentEl: editor } };
  const path = "texts/s19b-exemple/translation/Leçon-01.md";
  const events = [];
  const background = {
    view: {
      lessonPaths: () => ({ translationPath: path }),
      scrollToSegment: (id, language) => { events.push([id, language]); return true; },
    },
    setViewState: () => assert.fail("no re-render needed"),
  };
  const workspace = {
    activeLeaf, getLeavesOfType: () => [background],
    async revealLeaf(leaf) { assert.equal(leaf, background); events.push("reveal"); },
    setActiveLeaf(leaf, options) {
      assert.equal(leaf, background);
      assert.equal(options.focus, true);
      this.activeLeaf = leaf;
      events.push("focus");
    },
    getLeaf: (mode) => mode === "tab" ? { setViewState: (s) => events.push(s.state.sourcePath) } : activeLeaf,
  };
  const plugin = { app: { workspace }, translationInlineEditor: { isActiveWithin: el => el === editor } };
  await openBilingualSegment(plugin, path, seminar, "translation");
  assert.deepEqual(events, ["reveal", "focus", [seminar, "translation"]]);
  workspace.activeLeaf = activeLeaf;
  const next = path.replace("01.md", "02.md");
  await openBilingualSegment(plugin, next, "s19b-02-0001", "translation");
  assert.equal(events.at(-1), next, "use a new tab instead of replacing an inline editor");
}

navigation().then(reusedTab).then(() => console.log("Freud reference tests passed")).catch(e => { console.error(e); process.exitCode = 1; });
