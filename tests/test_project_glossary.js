const assert = require("node:assert/strict");
const { parseGlossaryCsv, filterGlossary } = require("../src/project-glossary");

const header = "词目,项目译名,法语对照及原文异形,德语,英语,其他语言及符号,辞典译名,用法说明";
const quote = '"Wo Es war, soll Ich werden",它我曾在之处，我应当到来,,,,,,"第一行, 引用 ""Es""\r\n第二行"';
const german = "Abfuhr,排出,décharge,Abfuhr；Abfuhren,discharge,符号 · ψ,释放,兴奋量的排出〔freud-01-04-0049〕";
const entries = parseGlossaryCsv(["\uFEFF" + header, "", quote, german, german, "désir,欲望,,,,,,", ""].join("\r\n"));
assert.equal(entries.length, 3);
assert.deepEqual(entries[0], {
  term: "Wo Es war, soll Ich werden", translation: "它我曾在之处，我应当到来",
  french: "", german: "", english: "", other: "", dictionary: "",
  usage: '第一行, 引用 "Es"\n第二行',
});
assert.deepEqual(entries[1], {
  term: "Abfuhr", translation: "排出", french: "décharge", german: "Abfuhr；Abfuhren",
  english: "discharge", other: "符号 · ψ", dictionary: "释放", usage: "兴奋量的排出〔freud-01-04-0049〕",
});
assert.ok(entries.every(entry => Object.values(entry).every(cell => typeof cell === "string")));
assert.equal(entries[2].usage, "", "an empty final cell survives");
assert.deepEqual(parseGlossaryCsv(header), []);
const reordered = parseGlossaryCsv('项目译名,词目,用法说明,法语对照及原文异形,德语,英语,其他语言及符号,辞典译名\r"欲望","désir","第一义",,,,,');
assert.equal(reordered[0].term, "désir");
assert.equal(reordered[0].translation, "欲望");
assert.equal(reordered[0].usage, "第一义");

for (const query of ["", null, " \n\t "]) assert.deepEqual(filterGlossary(entries, query), entries);
for (const query of [
  "排出", "decharge", "DÉCHARGE", "Abfuhren", "discharge", "ψ", "释放", "兴奋量", "freud-01-04-0049",
  "  decharge  释放  ", "排出\tABFUHREN ψ", "兴奋量　DISCHARGE\n释放",
]) assert.deepEqual(filterGlossary(entries, query), [entries[1]], query);
assert.deepEqual(filterGlossary(entries, "desir 排出"), [], "all tokens must occur in the same entry");
assert.deepEqual(filterGlossary(entries, '第一行 "Es" 第二行'), [entries[0]]);

const variants = parseGlossaryCsv([
  header,
  "Autre,大他者,,,,,,第一课",
  "autre,他者,,,,,,",
  "Autre,他者,,,,,,第一课",
  "Autre,大他者,,,,,,第二课",
  "Autre,大他者,l’Autre,,,,,第一课",
  "Autre,大他者,,,,,,第一课",
  "S1,S₁,,,,,,",
  "S₁,S₁,,,,,,",
  "S(A̅),大他者之缺,,,,,,",
  "S(A̸),大他者之缺,,,,,,",
  "a′,小他者,,,,,,",
  "a,小客体,,,,,,",
  "◊,◇,,,,,,",
].join("\n"));
assert.equal(variants.length, 12, "only identical records collapse");
const terms = (rows, query) => filterGlossary(rows, query).map(row => row.term);
assert.equal(filterGlossary(variants, "Autre").length, 5);
assert.equal(terms(variants, "autre")[0], "autre");
assert.equal(terms(variants, "Autre")[0], "Autre");
assert.deepEqual(terms(variants, "l'Autre"), ["Autre"]);
assert.deepEqual(terms(variants, "S1"), ["S1"]);
assert.deepEqual(terms(variants, "S₁"), ["S₁", "S1"]);
for (const term of ["S(A̅)", "S(A̸)", "a′", "◊"]) assert.deepEqual(terms(variants, term), [term]);
assert.equal(terms(variants, "a")[0], "a");

const ranked = parseGlossaryCsv([
  header,
  "notes,注释,,,,,,désir",
  "désir du sujet,主体欲望,,,,,,",
  "Wunsch,愿望；欲求,désir,,,,,",
  "désir,欲望,,,,,,",
  "œuvre,作品,,,,,,",
  "Über‑Ich,超我,,,,,,",
  "unbewußt,无意识的,,,,,,",
].join("\n"));
assert.deepEqual(terms(ranked, "DESIR"), ["désir", "Wunsch", "désir du sujet", "notes"]);
assert.deepEqual(terms(ranked, "de\u0301sir sujet"), ["désir du sujet"]);
assert.deepEqual(terms(ranked, "欲求"), ["Wunsch"]);
assert.deepEqual(terms(ranked, "oeuvre"), ["œuvre"]);
assert.deepEqual(terms(ranked, "uber-ich"), ["Über‑Ich"]);
assert.deepEqual(terms(ranked, "UNBEWUSST"), ["unbewußt"]);
assert.equal(ranked[0].term, "notes", "search does not reorder the input array");

assert.throws(() => parseGlossaryCsv(""), /表头/);
assert.throws(() => parseGlossaryCsv(header.replace("其他语言及符号", "德语")), /其他语言及符号/);
assert.throws(() => parseGlossaryCsv(header + "\n词,译名"), /第 2 条记录.*列/);
assert.throws(() => parseGlossaryCsv(header + "\n" + quote + "\n" + german + ","), /第 3 条记录.*列/);
assert.throws(() => parseGlossaryCsv(header + "\n,译名,,,,,,"), /缺少词目/);
assert.throws(() => parseGlossaryCsv(header + '\n"未结束'), /未闭合/);
assert.throws(() => parseGlossaryCsv(header + '\n"词"X,译名,,,,,,'), /多余文字/);
assert.throws(() => parseGlossaryCsv(header + '\n词"目,译名,,,,,,'), /未转义/);

console.log("Project glossary CSV and search tests passed");
