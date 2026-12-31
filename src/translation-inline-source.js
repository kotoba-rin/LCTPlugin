const { SegmentParser } = require("../segment-ai/segment-parser");
const { freudParser } = require("./freud-parser");

const defaultParser = new SegmentParser();
const FOOTNOTE_RE = /^ {0,3}\[\^([^\]\n]+)\]:[^\n]*(?:\r?\n(?:[ \t]*\r?\n)*(?: {2,}|\t)[^\n]*)*/gm;
const NOTE_LINK_RE = /^[ \t]*(?:>[ \t]*\r?\n)?(?:>[ \t]*)?(?:\[\[\s*notes\/[^\]\n]+\]\]|\[阅读笔记\]\([^\n)]+\))[ \t]*$/im;
// Book chapters store anchors and page references on their own lines.
// Inline anchors in headings and comments inside notes remain part of the body.
const TEXT_METADATA_RE = /^[ \t]*(?:<a[ \t]+id[ \t]*=[ \t]*(["'])[^"'\r\n]+\1[ \t]*>[ \t]*<\/a>|<!--[ \t]*source-(?:pdf-)?pages?[ \t]*:[^>\r\n]*-->)[ \t]*$/gim;
const GW_METADATA_RE = /^[ \t]*(?:>[ \t]*)?<!--[ \t]*(?:gw-[\w-]+|source-language)\b[^\n]*?-->[ \t]*$/gim;
const GW_PREAMBLE_RE = new RegExp([TEXT_METADATA_RE.source, GW_METADATA_RE.source].join("|"), "gim");
const GW_NAVIGATION_RE = /^<!-- gw-navigation -->\r?\n\[↗\]\([^\n]*\)$/gm;
const GW_BLOCK_ID_RE = /\^(?:freud|gw-bib|gw-ed)-[\w-]+[ \t]*$/gim;
const GW_INLINE_ANCHOR_RE = /<!--\s*gw-alias:\s*[\w.-]+\s*-->|<a\s+id=["'][^"']+["']\s*><\/a>/gi;
const GW_NOTE_RE = /<a\b[^>]*\bhref=["']#(?:freud|gw|nb)-[^>]*>.*?<\/a>|\[[^\]\n]+\]\(#(?:freud|gw|nb)-[\w-]+\)/gi;
// Consume entire footnotes and navigation links before looking for placeholders inside them.
const PROTECTED_RE = new RegExp([FOOTNOTE_RE.source, NOTE_LINK_RE.source, /<!--\s*untranslated\s*-->/.source].join("|"), "gim");
const SEPARATOR_RE = /^(?:[ \t]*)(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;

function editError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function indexTranslationSource(text, parser = defaultParser) {
  const source = String(text || "");
  const comments = parser.parseComments(source);
  const markers = [];
  const byId = new Map();
  let cursor = 0;
  let line = 0;
  const lineAt = (offset) => {
    for (; cursor < offset; cursor += 1) {
      if (source.charCodeAt(cursor) === 10) line += 1;
    }
    return line;
  };
  for (let index = 0; index < comments.length; index += 1) {
    const comment = comments[index];
    const attached = comments[index + 1];
    const attachedGroup = comment.label === "id" && attached
      && /^\s*$/.test(source.slice(comment.end, attached.start))
      && (attached.label === "ids" || (attached.label === "id" && attached.ids.length > 1 && attached.ids[0] === comment.ids[0]));
    const end = attachedGroup ? attached.end : comment.end;
    const marker = {
      primaryId: comment.ids[0],
      ids: parser.mergeIds(comment.ids, attachedGroup ? attached.ids : []),
      start: comment.start,
      end,
      line: lineAt(comment.start),
      contentLine: lineAt(end),
      contentEnd: source.length,
    };
    if (markers.length) markers.at(-1).contentEnd = marker.start;
    markers.push(marker);
    // A duplicate alias invalidates every group containing it.
    for (const id of marker.ids) byId.set(id, byId.has(id) ? null : marker);
    if (attachedGroup) index += 1;
  }
  return {
    source, markers,
    readSegment(requestedId) {
      const id = parser.normalizeId(requestedId);
      const marker = byId.get(id);
      if (marker === undefined) throw editError("TranslationSegmentMissing", `找不到译文分段：${id}`);
      const conflict = marker ? marker.ids.find((alias) => byId.get(alias) !== marker) : id;
      if (conflict) throw editError("TranslationSegmentConflict", `分段 ID ${conflict} 对应多个段落，无法安全编辑。`);
      return segmentSnapshot(source, marker, id, parser);
    },
  };
}

function mergeRanges(ranges) {
  const merged = [];
  for (const range of ranges.sort((left, right) => left.start - right.start)) {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

function replacePlaceholders(markdown, replacement) {
  return markdown.replace(PROTECTED_RE, (match) => match.startsWith("<!--") ? replacement() : match);
}

function protectedRanges(markdown, parser) {
  const ranges = [];
  const patterns = [PROTECTED_RE];
  if (parser.allowTextIds) patterns.push(TEXT_METADATA_RE);
  if (parser === freudParser) {
    patterns.push(GW_METADATA_RE, GW_NAVIGATION_RE, GW_BLOCK_ID_RE);
    // A continuation marker shares a blockquote with its predecessor.
    const spacer = /\n[ \t]*>\s*$/.exec(markdown);
    if (spacer) ranges.push({ start: spacer.index, end: markdown.length });
  }
  for (const pattern of patterns) {
    for (const match of markdown.matchAll(pattern)) {
      ranges.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  let merged = mergeRanges(ranges);
  const withoutProtected = (start, end) => {
    let cursor = start;
    let visible = "";
    for (const range of merged) {
      if (range.end <= start || range.start >= end) continue;
      visible += markdown.slice(cursor, Math.max(cursor, range.start));
      cursor = Math.max(cursor, Math.min(end, range.end));
    }
    return visible + markdown.slice(cursor, end);
  };
  // Footnote sections belong to the lesson, including the final Notes heading
  // which some source files glue directly to the final sentence.
  for (const match of markdown.matchAll(/#{1,6}[ \t]+(?:Notes|注释|脚注)[ \t]*#*[ \t]*(?=\r?\n|$)/gi)) {
    if (FOOTNOTE_RE.test(markdown.slice(match.index)) && !withoutProtected(match.index + match[0].length, markdown.length).trim()) {
      ranges.push({ start: match.index, end: match.index + match[0].length });
    }
    FOOTNOTE_RE.lastIndex = 0;
  }
  merged = mergeRanges(ranges);
  const tail = withoutProtected(0, markdown.length).trimEnd();
  const lastLine = tail.slice(tail.lastIndexOf("\n") + 1);
  if (SEPARATOR_RE.test(lastLine)) {
    // Locate the last visible separator in the original string.
    const candidates = Array.from(markdown.matchAll(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*\r?$/gm));
    const separator = candidates.reverse().find((match) => !withoutProtected(match.index + match[0].length, markdown.length).trim());
    if (separator) ranges.push({ start: separator.index, end: separator.index + separator[0].length });
  }
  return mergeRanges(ranges);
}

function readTranslationSegment(text, requestedId, parser = defaultParser) {
  // Editors and atomic saves always read the latest file, independently of the preview cache.
  return indexTranslationSource(text, parser).readSegment(requestedId);
}

function segmentSnapshot(source, marker, normalizedId, parser) {
  const { contentEnd, contentLine } = marker;
  const content = source.slice(marker.end, contentEnd);
  const ranges = protectedRanges(content, parser);
  const bodyRanges = [];
  const addBody = (start, end) => {
    const raw = content.slice(start, end);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const offset = raw.indexOf(trimmed);
    const absoluteStart = marker.end + start + offset;
    const absoluteEnd = absoluteStart + trimmed.length;
    bodyRanges.push({
      start: absoluteStart,
      end: absoluteEnd,
      startLine: contentLine + parser.lineAtOffset(content, absoluteStart - marker.end),
      endLine: contentLine + parser.lineAtOffset(content, absoluteEnd - marker.end),
    });
  };
  let cursor = 0;
  for (const range of ranges) {
    addBody(cursor, range.start);
    cursor = range.end;
  }
  addBody(cursor, content.length);
  const raw = bodyRanges.map(({ start, end }) => source.slice(start, end).replace(/\r\n/g, "\n")).join("\n\n");
  const markdown = parser === freudParser ? raw.replace(GW_INLINE_ANCHOR_RE, "") : raw;
  return {
    requestedId: normalizedId,
    primaryId: marker.primaryId,
    ids: [...marker.ids],
    markerStart: marker.start,
    markerEnd: marker.end,
    markerText: source.slice(marker.start, marker.end),
    contentStart: marker.end,
    contentEnd,
    startLine: bodyRanges[0]?.startLine ?? contentLine,
    endLine: bodyRanges[bodyRanges.length - 1]?.endLine ?? contentLine,
    bodyRanges,
    markdown,
    ...(raw !== markdown ? { raw } : {}),
  };
}

// Historical segment aliases can sit between two sentences without any
// whitespace. Keep the marker next to an unchanged sentence; after a full
// rewrite it still belongs to the same paragraph, never inside a new link.
function restoreInlineAnchors(snapshot, replacement) {
  let result = "";
  let cursor = 0;
  let skipped = 0;
  for (const match of snapshot.raw.matchAll(GW_INLINE_ANCHOR_RE)) {
    const index = match.index - skipped;
    const left = snapshot.markdown.slice(0, index);
    const right = snapshot.markdown.slice(index);
    const offset = replacement.startsWith(left) ? left.length
      : replacement.endsWith(right) ? replacement.length - right.length : replacement.length;
    const next = Math.max(cursor, offset);
    result += replacement.slice(cursor, next) + match[0];
    cursor = next;
    skipped += match[0].length;
  }
  return result + replacement.slice(cursor);
}

function lineMatches(original, replacement) {
  const before = original.split("\n");
  const after = replacement.split("\n");
  // Typical segments have only a few lines. Bound the matrix for unusually
  // long source blocks; prefix/suffix lines still anchor their structural helpers.
  if (before.length * after.length > 250000) {
    const pairs = [];
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) pairs.push([start, start++]);
    let left = before.length - 1;
    let right = after.length - 1;
    while (left >= start && right >= start && before[left] === after[right]) pairs.push([left--, right--]);
    return pairs.sort((leftPair, rightPair) => leftPair[0] - rightPair[0]);
  }
  const rows = Array.from({ length: before.length + 1 }, () => new Uint32Array(after.length + 1));
  for (let left = before.length - 1; left >= 0; left -= 1) {
    for (let right = after.length - 1; right >= 0; right -= 1) {
      rows[left][right] = before[left] === after[right]
        ? rows[left + 1][right + 1] + 1
        : Math.max(rows[left + 1][right], rows[left][right + 1]);
    }
  }
  const pairs = [];
  let left = 0;
  let right = 0;
  while (left < before.length && right < after.length) {
    if (before[left] === after[right]) pairs.push([left++, right++]);
    else if (rows[left + 1][right] >= rows[left][right + 1]) left += 1;
    else right += 1;
  }
  return pairs;
}

function mappedGap(original, replacement, oldStart, pairs) {
  const beforeLines = original.split("\n");
  const afterLines = replacement.split("\n");
  const beforeLine = original.slice(0, oldStart).split("\n").length - 1;
  let nextLine = beforeLine + 1;
  while (nextLine < beforeLines.length && !beforeLines[nextLine].trim()) nextLine += 1;
  const nextPair = pairs.find(([line]) => line >= nextLine && beforeLines[line].trim());
  const priorPair = pairs.find(([line]) => line === beforeLine && beforeLines[line].trim());
  let offset = replacement.length;
  if (priorPair) offset = afterLines.slice(0, priorPair[1]).reduce((sum, line) => sum + line.length + 1, 0) + afterLines[priorPair[1]].length;
  else if (nextPair) offset = afterLines.slice(0, nextPair[1]).reduce((sum, line) => sum + line.length + 1, 0);
  let start = offset;
  let end = offset;
  while (start > 0 && /\s/.test(replacement[start - 1])) start -= 1;
  while (end < replacement.length && /\s/.test(replacement[end])) end += 1;
  return { start, end };
}

function replaceTranslationSegment(text, snapshot, replacementMarkdown, parser = defaultParser) {
  const source = String(text || "");
  if (!snapshot || !Array.isArray(snapshot.ids) || !snapshot.ids.length) {
    throw editError("InvalidTranslationSnapshot", "缺少译文编辑的原始段落。请重新打开编辑。");
  }
  const current = readTranslationSegment(source, snapshot.primaryId, parser);
  if (current.markdown !== snapshot.markdown || current.raw !== snapshot.raw || current.markerText !== snapshot.markerText
      || current.ids.join(" ") !== snapshot.ids.join(" ")) {
    throw editError("TranslationEditConflict", "译文、注释、笔记或分段 ID 已发生变化。请保留当前编辑内容，重新加载后再保存。");
  }
  let replacement = String(replacementMarkdown ?? "").replace(/\r\n/g, "\n").trim();
  if (replacement === current.markdown) return source;
  if (parser === freudParser) {
    const links = value => (value.match(GW_NOTE_RE) || []).join("\n");
    if (/<!--\s*(?:gw-|source-language\b)|\^(?:freud|gw-bib|gw-ed)-[\w-]+/i.test(replacement)
        || replacement.search(GW_INLINE_ANCHOR_RE) !== -1 || links(replacement) !== links(current.markdown)) {
      throw editError("InvalidTranslationEdit", "请保留原注链接，勿加入 GW 元数据、段落别名或定位锚点。");
    }
  }
  if (parser.allowTextIds && replacement.search(TEXT_METADATA_RE) !== -1) {
    throw editError("InvalidTranslationEdit", "请勿在段落内容中加入独立的定位锚点或来源页码标记。");
  }
  if (/<!--\s*(?:ids?\b|untranslated\b)/i.test(replacement)
      || /^ {0,3}\[\^[^\]\n]+\]:/m.test(replacement)
      || NOTE_LINK_RE.test(replacement)) {
    throw editError("InvalidTranslationEdit", "请勿在段落内容中加入分段 ID、未翻译标记、全章脚注定义或阅读笔记链接。");
  }
  if (current.raw !== undefined) {
    replacement = restoreInlineAnchors(current, replacement);
    current.markdown = current.raw;
  }
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const bodyRanges = current.bodyRanges;
  if (!bodyRanges.length) {
    const content = source.slice(current.contentStart, current.contentEnd);
    const insertion = replacement.replace(/\n/g, newline);
    let inserted = false;
    let updated = replacePlaceholders(content, () => {
      const value = inserted ? "" : insertion;
      inserted = true;
      return value;
    });
    if (!inserted) {
      // Refill an emptied segment after its anchor and source metadata.
      let offset = 0;
      if (parser.allowTextIds) {
        for (const match of content.matchAll(parser === freudParser ? GW_PREAMBLE_RE : TEXT_METADATA_RE)) {
          if (content.slice(offset, match.index).trim()) break;
          if (/<!--\s*gw-(?:navigation|figure|formula)\b/i.test(match[0])) break;
          offset = match.index + match[0].length;
        }
      }
      const leading = /^\s*/.exec(content.slice(offset))[0];
      updated = `${content.slice(0, offset)}${leading || newline + newline}${insertion}${newline}${newline}${content.slice(offset + leading.length)}`;
    }
    return source.slice(0, current.contentStart) + updated + source.slice(current.contentEnd);
  }
  const pairs = bodyRanges.length > 1 ? lineMatches(current.markdown, replacement) : [];
  const gaps = [];
  let oldOffset = 0;
  for (let index = 0; index < bodyRanges.length - 1; index += 1) {
    const range = bodyRanges[index];
    const next = bodyRanges[index + 1];
    oldOffset += source.slice(range.start, range.end).replace(/\r\n/g, "\n").length;
    const mapped = mappedGap(current.markdown, replacement, oldOffset, pairs);
    gaps.push({ ...mapped, text: source.slice(range.end, next.start).replace(/\r\n/g, "\n") });
    oldOffset += 2;
  }
  // Structural helper links may share an anchor after a wholesale rewrite.
  // Keep their original order without duplicating any edited paragraph content.
  let edited = "";
  let cursor = 0;
  for (const gap of gaps) {
    const start = Math.max(cursor, gap.start);
    edited += replacement.slice(cursor, start) + gap.text;
    cursor = Math.max(cursor, gap.end);
  }
  edited += replacement.slice(cursor);
  const content = source.slice(current.contentStart, bodyRanges[0].start)
    + edited.replace(/\n/g, newline) + source.slice(bodyRanges.at(-1).end, current.contentEnd);
  const updated = replacement ? replacePlaceholders(content, () => "") : content;
  return source.slice(0, current.contentStart) + updated + source.slice(current.contentEnd);
}

module.exports = { indexTranslationSource, readTranslationSegment, replaceTranslationSegment };
