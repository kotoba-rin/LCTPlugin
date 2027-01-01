const COLUMNS = {
  term: "词目", translation: "项目译名", french: "法语对照及原文异形",
  german: "德语", english: "英语", other: "其他语言及符号",
  dictionary: "辞典译名", usage: "用法说明",
};
const KEYS = Object.keys(COLUMNS);

// A usage note can span many physical lines. Count logical CSV records for
// diagnostics, and only treat commas and line breaks outside quotes as delimiters.
function parseGlossaryCsv(text) {
  if (typeof text !== "string") throw new Error("术语表 CSV 必须是文本。");
  const csv = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const entries = [];
  const seen = new Set();
  let order;
  let record = 0;
  let i = 0;
  const invalid = message => new Error(`术语表 CSV 第 ${record} 条记录${message}。`);
  while (i < csv.length) {
    record++;
    const cells = [];
    while (true) {
      let value = "";
      if (csv[i] === '"') {
        i++;
        while (true) {
          const end = csv.indexOf('"', i);
          if (end < 0) throw invalid("的双引号未闭合");
          value += csv.slice(i, end);
          i = end + 1;
          if (csv[i] !== '"') break;
          value += '"';
          i++;
        }
        if (i < csv.length && csv[i] !== "," && csv[i] !== "\n") throw invalid("的引号后有多余文字");
      } else {
        const start = i;
        while (i < csv.length && csv[i] !== "," && csv[i] !== "\n") {
          if (csv[i] === '"') throw invalid("包含未转义的双引号");
          i++;
        }
        value = csv.slice(start, i);
      }
      cells.push(value);
      if (cells.length > KEYS.length) throw invalid("的列数过多");
      if (csv[i] !== ",") break;
      i++;
    }
    if (csv[i] === "\n") i++;
    if (cells.every(value => !value.trim())) continue;
    if (cells.length !== KEYS.length) throw invalid(`应有 ${KEYS.length} 列，实际有 ${cells.length} 列`);
    if (!order) {
      const header = cells.map(value => value.trim());
      order = KEYS.map(key => header.indexOf(COLUMNS[key]));
      const missing = order.indexOf(-1);
      if (missing >= 0) throw invalid(`缺少“${COLUMNS[KEYS[missing]]}”列`);
      continue;
    }
    if (!cells[order[0]].trim()) throw invalid("缺少词目");
    // Search equivalents (e.g. Je/je) and identical headwords with distinct
    // translations, forms or usage notes are independent entries.
    const identity = JSON.stringify(cells);
    if (seen.has(identity)) continue;
    seen.add(identity);
    entries.push(Object.fromEntries(KEYS.map((key, index) => [key, cells[order[index]]])));
  }
  if (!order) throw new Error("术语表 CSV 缺少表头。");
  return entries;
}

// Strip phonetic accents without flattening S₁ into S1 or erasing an overbar
// or a slash in the notation. Only the search index uses these spellings.
function fold(value) {
  return value.normalize("NFD").toLowerCase()
    .replace(/[\u0300-\u0304\u0306-\u030c\u0313\u0314\u0327\u0328\u0342\u0345]/g, "")
    .replace(/[’‘ʼ]/g, "'").replace(/[‐‑−–—]/g, "-")
    .replace(/œ/g, "oe").replace(/æ/g, "ae").replace(/ß/g, "ss")
    .replace(/\s+/g, " ").trim();
}

const indexes = new WeakMap();
function indexEntry(entry) {
  const cached = indexes.get(entry);
  if (cached) return cached;
  const [term, translation, ...rest] = KEYS.map(key => fold(entry[key] || ""));
  const usage = rest.pop();
  const headings = term + "\n" + translation;
  const parallels = rest.join("\n");
  const index = { term, translation, headings, parallels, all: headings + "\n" + parallels + "\n" + usage };
  indexes.set(entry, index);
  return index;
}

function filterGlossary(entries, query) {
  const raw = String(query ?? "").trim();
  const phrase = fold(raw);
  if (!phrase) return entries.slice();
  const words = phrase.split(" ");
  const buckets = Array.from({ length: 9 }, () => []);
  for (const entry of entries) {
    const { term, translation, headings, parallels, all } = indexEntry(entry);
    if (!words.every(word => all.includes(word))) continue;
    let rank;
    if (entry.term === raw) rank = 0;
    else if (term === phrase || translation === phrase || translation.split(/[；、／/]/).some(x => x.trim() === phrase)) rank = 1;
    else if (parallels.split(/[；\n]/).some(x => x.trim() === phrase)) rank = 2;
    else if (term.startsWith(phrase) || translation.startsWith(phrase)) rank = 3;
    else if (headings.includes(phrase)) rank = 4;
    else if (words.every(word => headings.includes(word))) rank = 5;
    else if (parallels.includes(phrase)) rank = 6;
    else if (words.every(word => headings.includes(word) || parallels.includes(word))) rank = 7;
    else rank = 8;
    buckets[rank].push(entry);
  }
  return buckets.flat();
}

module.exports = { parseGlossaryCsv, filterGlossary };
