// Validate a candidate with the same parsers, path rules and release checks as Obsidian.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { CATALOG_URL, OLD_ROUTE, parseLibraryConfig } from "../src/library-config.js";
import { ProjectSyncEngine } from "../src/project-sync/engine.js";
import { parseGlossaryCsv } from "../src/project-glossary.js";
import { buildCatalog } from "../src/project-sync/catalog.js";
import { validateUrl } from "../src/project-sync/validation.js";
import { verifyFile } from "../src/project-sync/downloads.js";
import { findPublishedLesson } from "../src/library-collections.js";
import { INDEX_PATH, readBacklinks } from "../src/freud-reading.js";
import { lessonParser, freudParser } from "../src/bilingual-text.js";

const limit = 4 * 1024 * 1024;
const decode = bytes => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const usage = "node scripts/check-library-config.mjs [--online] [--published] [配置文件路径或 -]";

async function download(url, { maxBytes }) {
  const target = validateUrl(url, CATALOG_URL);
  if (OLD_ROUTE.test(target)) throw new Error("拒绝访问旧同步接口。");
  const response = await fetch(target, {
    headers: { "Cache-Control": "no-cache" }, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(45000),
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status} · ${new URL(target).pathname}`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error("服务器响应超出大小限制。");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function readPublishedFile(file) {
  if (!file?.size) throw new Error("文件缺失或为空。");
  return decode(verifyFile(await download(file.url, { maxBytes: file.size }), file));
}

async function inspectProject(project) {
  // loadRelease() validates metadata, manifest hash, URLs, paths and the local GW layout.
  // Never run sync or open a vault, even if a future engine version accesses storage here.
  const deny = () => { throw new Error("校验期间禁止访问本地文库。"); };
  const engine = new ProjectSyncEngine({
    project, collection: project.id, transport: download, storage: { read: deny, write: deny, remove: deny },
  });
  const { latest, manifest } = await engine.loadRelease();
  const catalog = buildCatalog(manifest, latest, project);
  const files = new Map(manifest.files.map(file => [file.path, file]));
  const volumes = new Set(catalog.seminars.map(volume => volume.slug));
  const lessons = new Map(catalog.seminars.flatMap(volume => volume.lessons.map(row => [row.translationPath, row])));
  function checkPair(path) {
    const lesson = lessons.get(path);
    if (!lesson || !files.has(path) || !files.has(lesson.originalPath)) {
      throw new Error(`目录缺少可同步的原文和译文配对 · ${path}`);
    }
  }
  for (const volume of project.volumes) {
    if (!volumes.has(volume.slug)) throw new Error(`未找到包含已发布篇目的分卷 · ${volume.slug}`);
    for (const { file } of volume.texts) checkPair(`texts/${volume.slug}/translation/${file}`);
  }
  console.log(`${project.label} · ${latest.version} · ${volumes.size} 卷 · ${lessons.size} 篇`);
  if (project.glossaryPath) {
    if (!catalog.glossaryPath) throw new Error("发布清单缺少项目术语表 · " + project.glossaryPath);
    const entries = parseGlossaryCsv(await readPublishedFile(files.get(catalog.glossaryPath)));
    console.log(`项目术语表 · ${catalog.glossaryPath} · ${entries.length} 个词目`);
  }
  return { catalog, files, checkPair };
}

async function inspectOnline(config) {
  const releases = new Map();
  for (const project of Object.values(config.projects)) {
    try { releases.set(project.id, await inspectProject(project)); }
    catch (error) { throw new Error(`${project.id} · ${error.message}`); }
  }
  // The plugin expands one text relation into two directed links.
  for (const [source, links] of config.links) {
    for (const { project, path } of links) {
      if (!config.links.get(path)?.some(reverse => reverse.path === source)) throw new Error(`缺少反向参读 · ${source}`);
      releases.get(project).checkPair(path);
    }
  }
  if (config.index) {
    const file = releases.get("freud").files.get(INDEX_PATH);
    if (!file) throw new Error(`发布清单中缺少互引索引 · ${INDEX_PATH}`);
    const backlinks = readBacklinks(await readPublishedFile(file));
    console.log(`互引索引 · ${backlinks.size} 个目标段`);
  }
  // Only explicit segment additions/overrides need a paragraph lookup. A
  // removal can legitimately refer to a paragraph that no longer exists.
  for (const [project, field, parser] of [["lacan", "source", lessonParser], ["freud", "target", freudParser]]) {
    const { catalog, files } = releases.get(project);
    const requested = new Map();
    for (const relation of config.segments) {
      if (relation.remove) continue;
      const id = relation[field];
      const path = findPublishedLesson(catalog, id)?.translationPath;
      if (!path || !files.has(path)) throw new Error(`找不到段号对应的译文 · ${id}`);
      if (!requested.has(path)) requested.set(path, new Set());
      requested.get(path).add(id);
    }
    for (const [path, ids] of requested) {
      const blocks = parser.parse(await readPublishedFile(files.get(path)), path);
      for (const id of ids) parser.findByRequestedId(blocks, id);
    }
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    online: { type: "boolean" }, published: { type: "boolean" }, help: { type: "boolean", short: "h" },
  } });
  if (values.help) return console.log(usage);
  if (positionals.length > 1) throw new Error(usage);
  const path = positionals[0] ?? new URL("../wordpress/lctp-catalog.json", import.meta.url);
  const bytes = readFileSync(path === "-" ? 0 : path);
  if (bytes.length > limit) throw new Error("配置文件超过 4 MiB。");
  const data = JSON.parse(decode(bytes));
  const config = parseLibraryConfig(data);
  for (const item of data.relations) {
    if (item.type === "segment" && Object.hasOwn(item, "remove") && typeof item.remove !== "boolean") {
      throw new Error("段落关联的 remove 只能使用布尔值。");
    }
  }
  console.log(`本地配置通过 · ${data.projects.length} 个项目 · ${data.relations.length} 条关联`);
  if (values.published) {
    const live = JSON.parse(decode(await download(CATALOG_URL, { maxBytes: limit })));
    if (!isDeepStrictEqual(live, data)) throw new Error("线上 /catalog 与本地配置不同。");
    console.log("线上配置与本地一致。");
  }
  if (values.online) {
    await inspectOnline(config);
    console.log("线上清单、指定篇目和关联检查通过。");
  }
}

main().catch(error => {
  console.error("校验失败 · " + error.message);
  process.exitCode = 1;
});
