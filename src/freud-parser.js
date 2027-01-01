const { SegmentParser } = require("../segment-ai/segment-parser");

const FREUD_ID = /^(?:freud-(?:\d{2}|nb)-\d{2}|gw-(?:ed|bib)-\d{2})-\d{4}$/;

const LABELS = new Map([
  ["de", "德语原文"], ["fr", "法语原文"], ["en", "英语原文"], ["es", "西班牙语原文"],
  ["it", "意大利语原文"], ["la", "拉丁语原文"], ["grc", "古希腊语原文"],
]);

function header(source) {
  const marker = source.search(/<!--\s*ids?(?=[:\s])/i);
  return marker < 0 ? source : source.slice(0, marker);
}

function languageInfo(code) {
  return { originalLanguage: code, originalLabel: LABELS.get(code) };
}

function freudLanguages(...texts) {
  const declaration = /^[ \t]*(?:<!--[ \t]*)?(source|target|translation)[-_]language\s*:\s*["']?([a-z]+)(?=[-_\s"']|$)/gim;
  let original;
  for (const text of texts) {
    for (const [, field, value] of header(text).matchAll(declaration)) {
      const code = value.toLowerCase();
      if (field.toLowerCase() === "source") {
        if (!LABELS.has(code) || (original && original !== code)) return null;
        original = code;
      } else if (code !== "zh") return null;
    }
  }
  return languageInfo(original || "de");
}

// Both languages carry identical HTML targets. Keep their aliases on the
// logical block, never as duplicate DOM IDs in the side-by-side reader.
function removeTargets(markdown, ids) {
  return markdown
    .replace(/<(a|span)\b([^>]*)\s+id\s*=\s*["']([^"']+)["']([^>]*)>/gi, (_, tag, before, id, after) => {
      ids.add(id.toLowerCase());
      return "<" + tag + before + after + ">";
    })
    .replace(/<a>\s*<\/a>/gi, "")
    .replace(/<span>([^<]*)<\/span>/gi, "$1");
}

// Preserve the original line offsets used by MarkdownPreviewView, including
// comments inside blockquotes and documents that still have block anchors.
function bodyLines(source) {
  return source.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ""))
    .replace(/<a\s+id=["'][^"']+["']\s*>[ \t]*<\/a>/gi, "")
    .replace(/[ \t]*\^(?:freud|gw-bib|gw-ed)-[\w-]+[ \t]*$/gim, "")
    .split("\n");
}

class FreudParser extends SegmentParser {
  constructor() {
    super({ allowTextIds: true });
  }

  // Use the same marker boundaries and historical IDs for the reader and
  // the editor. Never normalize the editor's offsets, including CRLF files.
  parseComments(source) {
    const comments = super.parseComments(source);
    for (const [index, comment] of comments.entries()) {
      const lineStart = source.lastIndexOf("\n", comment.start - 1) + 1;
      if (/^[ \t]*>[ \t]*$/.test(source.slice(lineStart, comment.start))) comment.start = lineStart;
      const body = source.slice(comment.end, comments[index + 1]?.start);
      for (const [, alias] of body.matchAll(/<!--\s*gw-alias:\s*([\w.-]+)\s*-->/gi)) {
        comment.ids = this.mergeIds(comment.ids, [alias.toLowerCase()]);
      }
      for (const [, id] of body.matchAll(/<(?:a|span)\s+id=["']([\w-]+)["']/gi)) {
        if (FREUD_ID.test(id.toLowerCase())) comment.ids = this.mergeIds(comment.ids, [id.toLowerCase()]);
      }
    }
    return comments;
  }

  parse(text, sourcePath = "") {
    // Continuation notes put both ID and metadata comments inside a quote.
    // Strip only the quote prefixes on those lines, keeping source line numbers.
    const source = String(text || "").replace(/\r\n/g, "\n").replace(/^[ \t]*>[ \t]*(?=<!--)/gm, "");
    const blocks = super.parse(source, sourcePath);
    if (!blocks.length) return blocks;
    const lines = bodyLines(source);
    // Some introductions include a project editor's note before the first ID.
    const intro = header(source);
    const quotes = intro.split("\n").filter((line) => /^\s*>/.test(line));
    // Keep the supplement's source citation outside the first editable paragraph.
    if (blocks[0].primaryId?.startsWith("freud-nb-")) {
      const note = quotes.findIndex(line => /^>\s*\*\*底本与校订\*\*/.test(line));
      if (note >= 0) blocks[0].witnessNote = quotes.splice(note, 1)[0];
    }
    const lead = quotes.join("\n");
    for (const block of blocks) {
      const ids = new Set(block.ids);
      let body = block.markdown;
      for (let n = block.startLine; n <= block.endLine; n++) {
        if (lines[n]?.replace(/^[\s>]+/, "")) {
          block.bodyLine = n;
          break;
        }
      }
      const anchor = /<!--\s*gw-note-anchor:\s*([\w.-]+)/i.exec(body);
      const head = /<!--\s*gw-note-head:\s*([\w.-]+)/i.exec(body);
      if (anchor) block.noteAnchor = anchor[1];
      if (head) block.noteHead = head[1];
      // A quotation or note continuation can differ from the language of the work.
      const language = /<!--\s*source-language:\s*([a-z]+)/i.exec(body)?.[1].toLowerCase();
      if (LABELS.has(language)) Object.assign(block, languageInfo(language));
      if (block === blocks[0]) {
        removeTargets(intro, ids);
        if (lead) body = lead + "\n\n" + body;
      }
      body = removeTargets(body, ids)
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/[ \t]*\^(?:freud|gw-bib|gw-ed)-[\w-]+[ \t]*$/gim, "")
        .replace(/(?:\n[ \t]*>[ \t]*)+\s*$/, "")
        .trim()
        .replace(/\n{3,}/g, "\n\n");
      block.ids = [...ids];
      block.markdown = body;
      block.visibleText = this.visibleText(body.replace(/^[ \t]*>[ \t]*\[\[\s*notes\/[^\]\n]+\]\][ \t]*$/gm, "")
        .replace(/(?:\n[ \t]*>[ \t]*)+\s*$/, ""));
    }
    return blocks;
  }
}

module.exports = { freudParser: new FreudParser(), freudLanguages, FREUD_ID };
