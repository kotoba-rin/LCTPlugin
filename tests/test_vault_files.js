const assert = require("node:assert/strict");
const { childFolders, markdownFilesIn, markdownFilesWithPrefix } = require("../src/vault-files");
const { vaultFolders } = require("./vault-folders");

const volume = "texts/01_GW-I_1892-1899";
const note = { path: volume + "/notes/记录.md" };
const detail = { path: volume + "/notes/专题/详情.MD" };
const glossary = { path: volume + "/glossary.md" };
const others = [
  { path: volume + "/notes/说明.pdf" },
  { path: volume + "/notes-copy/草稿.md" },
  { path: "texts/02_GW-II-III_1900-1901/notes/记录.md" },
  { path: "private/无关.md" },
];
const vault = vaultFolders([note, detail, glossary, ...others]);
assert.deepEqual(childFolders(vault, "texts/").map(folder => folder.path), [volume, "texts/02_GW-II-III_1900-1901"]);
assert.deepEqual(markdownFilesIn(vault, volume + "/notes"), [note, detail]);
assert.equal(markdownFilesIn(vault, volume + "/notes/", { recursive: false })[0], note);
assert.deepEqual(markdownFilesIn(vault, volume, { recursive: false }), [glossary]);
assert.deepEqual(markdownFilesWithPrefix(vault, volume + "/notes/"), [note, detail]);
assert.deepEqual(markdownFilesWithPrefix(vault, volume + "/gloss"), [glossary]);
assert.deepEqual(markdownFilesIn(vault, "does-not-exist"), []);
assert.deepEqual(markdownFilesIn({ getAbstractFileByPath: vault.getFolderByPath }, volume + "/notes"), [note, detail]);

const visits = [];
const limited = {
  getFolderByPath(path) {
    visits.push(path);
    const folder = vault.getFolderByPath(path);
    if (path === "texts") folder.children.push({
      path: "texts/s1-private",
      get children() { assert.fail("unrelated volumes must not be traversed"); },
    });
    return folder;
  },
};
for (const invalid of ["", "/", "/texts", ".", "texts/..", "../private", "texts/../private", "texts\\..", null]) {
  assert.deepEqual(markdownFilesIn(limited, invalid), []);
  assert.deepEqual(childFolders(limited, invalid), []);
}
for (const prefix of ["", "/", "texts", "/private/", "../private/", "texts/../private/"]) {
  assert.deepEqual(markdownFilesWithPrefix(limited, prefix), []);
}
assert.deepEqual(visits, []);
assert.deepEqual(markdownFilesWithPrefix(limited, "texts/01_GW-"), [note, detail, glossary, others[1]]);
assert.deepEqual(visits, ["texts"]);
assert.deepEqual(markdownFilesWithPrefix(limited, "texts/01_GW-", { directChild: "glossary.md" }), [glossary]);
console.log("Directory-scoped Markdown and partial volume lookups passed");
