const { DEFAULT_PROJECT_ENDPOINT, DEFAULT_FREUD_ENDPOINT, OLD_ROUTE, validateUrl, validateContentPath, isProjectId, projectGlossaryPath } = require("./project-sync/validation");
const { FREUD_ID, LACAN_ID, INDEX_PATH } = require("./freud-reading");

const CATALOG_URL = "https://kotoba-rin.com/wp-json/lctp/v1/catalog";
const FALLBACK = {
  schema_version: 1,
  projects: [
    { id: "lacan", label: "拉康研讨班", format: "seminar", language: "fr", endpoint: DEFAULT_PROJECT_ENDPOINT, volumes: [] },
    { id: "freud", label: "弗洛伊德全集", format: "gw", language: "de", endpoint: DEFAULT_FREUD_ENDPOINT, volumes: [] },
  ],
  relations: [{ type: "index", project: "freud", path: INDEX_PATH }],
};

function field(value, limit = 200) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || /[\x00-\x1f<>]/.test(value)) {
    throw new Error("项目配置中的名称无效。");
  }
  return value.trim();
}

function parseLibraryConfig(config, source = CATALOG_URL) {
  if (config?.schema_version !== 1 || !Array.isArray(config.projects) || !config.projects.length || config.projects.length > 50
      || !Array.isArray(config.relations) || config.relations.length > 10000) throw new Error("不支持的项目配置。");
  const projects = Object.create(null);
  const owners = new Map();
  const glossaryPaths = new Set();
  for (const entry of config.projects) {
    const { id, format, language, volumes } = entry;
    const expected = id === "lacan" ? "seminar" : id === "freud" ? "gw" : "paired";
    if (!isProjectId(id) || projects[id] || expected !== format || !["fr", "de"].includes(language)
        || !Array.isArray(volumes) || volumes.length > 1000 || (format === "paired" && !volumes.length)) {
      throw new Error("项目编号、文库格式、语种或分卷列表无效。");
    }
    const url = validateUrl(entry.endpoint, source);
    if (OLD_ROUTE.test(url)) throw new Error("项目配置仍指向已停用的同步地址。");
    const prefix = id === "lacan" ? "project" : id === "freud" ? "freud" : "library_" + id;
    const glossaryPath = projectGlossaryPath(id, entry.glossaryPath);
    if (glossaryPath) {
      const key = glossaryPath.normalize("NFC").toLowerCase();
      if (glossaryPaths.has(key)) throw new Error("不同翻译项目不能共用同一个术语表文件。");
      glossaryPaths.add(key);
    }
    const project = projects[id] = { id, label: field(entry.label, 60), url, format, language, glossaryPath, volumes: [],
      endpoint: prefix + "EndpointUrl", filters: prefix + "KnowledgeFilters", report: prefix + "SyncLastResult" };
    for (const [n, volume] of volumes.entries()) {
      const slug = field(volume.slug);
      if (slug.includes("/") || owners.has(slug.toLowerCase()) || volume.children || volume.groups
          || (format === "paired" && /^(s\d+[a-z]?(?:-|$)|\d{2}_GW-)/i.test(slug))) {
        throw new Error("卷目录重名、层级超限或与已有文库冲突：" + slug);
      }
      validateContentPath("texts/" + slug + "/glossary.md", id);
      owners.set(slug.toLowerCase(), project);
      const texts = volume.texts ?? [];
      if (!Array.isArray(texts) || texts.length > 12500) throw new Error("分卷篇目配置无效。");
      const names = new Set();
      project.volumes.push({ slug, title: field(volume.title || slug), order: n + 1, texts: texts.map((text) => {
        const file = field(text.file, 250);
        if (file.includes("/") || !/\.md$/i.test(file) || /^README\.md$/i.test(file) || names.has(file.toLowerCase())
            || text.children || text.texts || text.groups || (text.group && (typeof text.group !== "string" || text.group.includes("/")))) {
          throw new Error("篇目重复或超过卷、分组、篇三级目录：" + file);
        }
        validateContentPath("texts/" + slug + "/translation/" + file, id);
        names.add(file.toLowerCase());
        return { file, title: field(text.title, 300), group: text.group == null ? "" : field(text.group, 80) };
      }) });
    }
  }
  if (!projects.lacan || !projects.freud) throw new Error("项目配置缺少基础文库。");
  const links = new Map();
  const segments = [];
  let index = false;
  const resolve = (path) => {
    const slug = typeof path === "string" && /^texts\/([^/]+)\/translation\/[^/]+\.md$/.exec(path)?.[1];
    const owner = slug && owners.get(slug.toLowerCase());
    if (!owner || !owner.volumes.some((volume) => volume.slug === slug)) throw new Error("关联的篇目没有对应卷。");
    return { path: validateContentPath(path, owner.id), project: owner.id };
  };
  for (const item of config.relations) {
    if (item?.type === "index" && item.project === "freud" && item.path === INDEX_PATH && !index) {
      index = true;
    } else if (item?.type === "segment" && typeof item.source === "string" && LACAN_ID.test(item.source)
        && typeof item.target === "string" && FREUD_ID.test(item.target)) {
      segments.push({ source: item.source, target: item.target, label: field(item.label), remove: item.remove === true });
    } else if (item?.type === "text" && item.source !== item.target) {
      const a = resolve(item.source), b = resolve(item.target);
      for (const [from, to] of [[a, b], [b, a]]) {
        if (!links.has(from.path)) links.set(from.path, []);
        const rows = links.get(from.path);
        if (rows.some((row) => row.path === to.path)) throw new Error("篇目关联重复。");
        rows.push({ ...to, label: field(item.label) });
      }
    } else throw new Error("无效的关联配置。");
  }
  return { projects, links, index, segments };
}

function applySegmentRelations(entries, config) {
  if (!config) return entries;
  const result = config.index ? new Map(entries) : new Map();
  for (const { source, target, label, remove } of config.segments) {
    const rows = result.get(target) || [];
    const old = rows.find((row) => row.id === source);
    const next = rows.filter((row) => row !== old);
    if (!remove) next.push({ id: source, label: source, ...old, topic: label });
    if (next.length) result.set(target, next);
    else result.delete(target);
  }
  return result;
}

function installLibraryConfig(plugin, config, source) {
  const parsed = parseLibraryConfig(config, source);
  const previous = plugin.projectCollections || COLLECTIONS;
  const settings = plugin.settings;
  for (const project of Object.values(parsed.projects)) {
    const old = previous[project.id];
    const saved = String(settings[project.endpoint] || "").trim();
    settings[project.endpoint] = !saved || saved === old?.url || (project.id === "lacan" && OLD_ROUTE.test(saved)) ? project.url : saved;
  }
  plugin.libraryConfig = parsed;
  plugin.projectCollections = parsed.projects;
  if (!Object.hasOwn(parsed.projects, settings.activeCollection)) {
    settings.activeCollection = plugin.freudVault ? "freud" : "lacan";
  }
}

const COLLECTIONS = parseLibraryConfig(FALLBACK).projects;
module.exports = { CATALOG_URL, COLLECTIONS, FALLBACK, OLD_ROUTE, parseLibraryConfig, installLibraryConfig, applySegmentRelations };
