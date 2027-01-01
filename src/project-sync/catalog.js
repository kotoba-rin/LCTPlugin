const nodePath = require("path");
const { projectGlossaryPath, OLD_ROUTE, DEFAULT_PROJECT_ENDPOINT, validateContentPath, validateVersion, HASH_RE, isKnowledgePath, validateKnowledgeEntries } = require("./validation");

const { buildFreudSeminars, localFreudManifest, isSupplement } = require("./freud");

const LESSON_PATH = /^texts\/([^/]+)\/(original|translation)\/((?:Leçon|Lecon|lesson)-(\d+)\.md)$/i;
const ASSET_EXTENSION = /\.(?:jpe?g|png|gif|svg|webp|avif|bmp|tiff?|emf|wmf|pdf)$/i;
const isAssetPath = (path) => typeof path === "string" && ASSET_EXTENSION.test(path);

const seminarIdentity = (slug) => {
  const code = slug.match(/^(s\d+[a-z]?)(?:-|$)/i)?.[1]?.toLowerCase() || slug;
  const number = Number(code.match(/^s(\d+)/)?.[1]);
  return { code, order: Number.isFinite(number) ? number + (code === "s19b" ? 0.5 : 0) : Number.MAX_SAFE_INTEGER };
};

const buildLacanSeminars = (paths) => {
  const translations = new Map();
  for (const path of paths) {
    const match = path.match(LESSON_PATH);
    if (match?.[2].toLowerCase() === "translation") translations.set(`${match[1]}/${Number(match[4])}`, path);
  }
  const seminars = new Map();
  for (const path of paths) {
    const match = path.match(LESSON_PATH);
    if (!match || match[2].toLowerCase() !== "original") continue;
    const [, slug, , fileName, lessonPadded] = match;
    const lessonNumber = Number(lessonPadded);
    if (!Number.isSafeInteger(lessonNumber)) throw new Error("文库课次编号无效。");
    const { code, order } = seminarIdentity(slug);
    if (!seminars.has(slug)) {
      const glossaryPath = `texts/${slug}/glossary.md`;
      seminars.set(slug, { slug, code, order, title: slug, glossaryPath: paths.has(glossaryPath) ? glossaryPath : null, lessons: [] });
    }
    const expectedTranslation = `texts/${slug}/translation/${fileName}`;
    const translationPath = paths.has(expectedTranslation) ? expectedTranslation : translations.get(`${slug}/${lessonNumber}`) || expectedTranslation;
    seminars.get(slug).lessons.push({ key: path, seminarSlug: slug, seminarCode: code, lessonNumber, lessonPadded,
      title: `${code}-${lessonNumber} · Leçon ${lessonPadded}`, originalPath: path, translationPath });
  }
  const values = [...seminars.values()].sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
  for (const seminar of values) seminar.lessons.sort((a, b) => a.lessonNumber - b.lessonNumber || a.originalPath.localeCompare(b.originalPath));
  return values;
};

// Published hashes and paths remain authoritative. Configuration can name,
// group and link a pair, but cannot select a file outside the release.
function configureVolumes(values, paths, project) {
  if (!project?.volumes) return values;
  const bySlug = new Map(values.map(volume => [volume.slug, volume]));
  for (const metadata of project.volumes) {
    const { slug, title, order, texts } = metadata;
    let volume = bySlug.get(slug);
    if (!volume) {
      const glossary = 'texts/' + slug + '/glossary.md';
      volume = { slug, title, order, code: slug, glossaryPath: paths.has(glossary) ? glossary : null, lessons: [] };
      bySlug.set(slug, volume);
    }
    volume.title = title;
    const rows = new Map(volume.lessons.map(row => [row.translationPath, row]));
    for (const [n, text] of texts.entries()) {
      const originalPath = 'texts/' + slug + '/original/' + text.file;
      const translationPath = 'texts/' + slug + '/translation/' + text.file;
      let lesson = rows.get(translationPath);
      if (!lesson) {
        if (!paths.has(originalPath) || !paths.has(translationPath)) continue;
        lesson = { key: originalPath, originalPath, translationPath, seminarSlug: slug, seminarCode: volume.code,
          lessonNumber: n + 1, lessonPadded: String(n + 1).padStart(2, "0") };
        volume.lessons.push(lesson);
      }
      lesson.title = text.title;
      lesson.group = text.group;
    }
  }
  return [...bySlug.values()].filter(v => v.lessons.length);
}

const buildCatalog = (manifest, latest, project) => {
  const sourceRevision = latest.source_revision ?? null;
  if (sourceRevision !== null && (typeof sourceRevision !== "string" || sourceRevision.length > 128)) throw new Error("文库来源版本记录无效。");
  const paths = new Set(manifest.files.map((file) => validateContentPath(file.path, manifest.collection)));
  const inferred = manifest.collection === "freud" ? buildFreudSeminars(paths, manifest.freud_titles)
    : project?.format === "paired" ? [] : buildLacanSeminars(paths);
  const values = configureVolumes(inferred, paths, project);
  const files = manifest.files.map(({ path, size, sha256 }) => ({ path,
    ...(size === undefined ? {} : { size }), ...(sha256 === undefined ? {} : { sha256 }) }));
  const metadata = validateKnowledgeEntries(manifest.knowledge_entries, files);
  const byPath = new Map(files.map((file) => [file.path, file]));
  const knowledgeEntries = (metadata || files.filter((file) => isKnowledgePath(file.path) && file.size !== 0)
    .map((file) => ({ path: file.path, title: nodePath.posix.basename(file.path).replace(/\.md$/i, ""), tags: [], excerpt: "" })))
    .map((entry) => ({ ...entry, key: entry.path, aliases: entry.aliases || [], ...byPath.get(entry.path) }))
    .sort((a, b) => a.title.localeCompare(b.title, "zh-CN") || a.path.localeCompare(b.path));
  const collection = manifest.collection ?? "lacan";
  const glossary = byPath.get(projectGlossaryPath(collection, project?.glossaryPath));
  return { collection, glossaryPath: glossary && glossary.size !== 0 ? glossary.path : null, version: validateVersion(latest.version), sourceRevision, files, knowledgeEntries, knowledgeMetadataAvailable: metadata !== undefined,
    lessonCount: values.reduce((count, seminar) => count + seminar.lessons.length, 0), seminars: values };
};

const catalogCache = (manifest, latest, endpointUrl) => ({ schema_version: 2, endpoint_url: endpointUrl,
  ...(manifest.collection ? { collection: manifest.collection } : {}),
  ...(manifest.collection === "freud" ? { freud_titles: manifest.freud_titles } : {}),
  version: latest.version, source_revision: latest.source_revision || null,
  files: manifest.files.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
  ...(manifest.knowledge_entries === undefined ? {} : { knowledge_entries: manifest.knowledge_entries }) });

const readCatalogCache = (value, endpointUrl, collection = "lacan", project) => {
  const migrated = collection === "lacan" && endpointUrl === DEFAULT_PROJECT_ENDPOINT && OLD_ROUTE.test(value?.endpoint_url);
  if (![1, 2].includes(value?.schema_version) || (!migrated && value.endpoint_url !== endpointUrl)
      || (value.collection ?? "lacan") !== collection) return null;
  if (!Array.isArray(value.files) || value.files.length < 1 || value.files.length > 25000
    || (value.source_revision !== null && (typeof value.source_revision !== "string" || value.source_revision.length > 128))) {
    throw new Error("本地文库目录缓存损坏，请刷新文库目录。");
  }
  if (value.schema_version === 2 && value.files.some((file) => !Number.isSafeInteger(file.size) || file.size < 0 || file.size > 64 * 1024 * 1024 || !HASH_RE.test(file.sha256 || ""))) {
    throw new Error("本地文库目录校验信息损坏，请刷新文库目录。");
  }
  return buildCatalog(project?.format === "gw" ? localFreudManifest(value) : value, value, project);
};

const lessonFromCatalog = (catalog, key) => {
  validateContentPath(key, catalog.collection);
  // A click from an older, translation-only cache may fetch a paired release.
  const legacyKey = catalog.collection === "freud" && isSupplement(key);
  return catalog.seminars.flatMap((seminar) => seminar.lessons)
    .find((lesson) => lesson.key === key || (legacyKey && lesson.translationPath === key)) || null;
};

const createAssetIndex = (files) => {
  const assetPaths = new Set(files.filter((file) => isAssetPath(file.path)).map((file) => file.path));
  const byName = new Map();
  for (const path of assetPaths) {
    const name = nodePath.posix.basename(path);
    byName.set(name, byName.has(name) ? null : path);
  }
  return { assetPaths, byName };
};

const referencedAssets = (text, sourcePath, files, index) => {
  if (typeof text !== "string") return [];
  const assets = new Set();
  const { assetPaths, byName } = index || createAssetIndex(files);
  const add = (raw) => {
    let reference = raw.trim().replace(/^<|>$/g, "");
    if (!reference || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(reference)) return;
    reference = reference.split(/[|#?]/, 1)[0];
    try { reference = decodeURIComponent(reference); } catch { return; }
    if (!ASSET_EXTENSION.test(reference) || reference.includes("\\")) return;
    const relative = nodePath.posix.normalize(nodePath.posix.join(nodePath.posix.dirname(sourcePath), reference));
    const candidates = reference.startsWith("/") ? [reference.slice(1)] : [relative, reference];
    if (!reference.includes("/")) candidates.push(byName.get(reference));
    for (const candidate of candidates) {
      if (candidate && assetPaths.has(candidate)) { assets.add(candidate); break; }
    }
  };
  for (const match of text.matchAll(/!?\[\[([^\]\n]+)\]\]/g)) add(match[1]);
  for (const match of text.matchAll(/!?\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^\s)]+)(?:\s+["'][^\n]*?["'])?\s*\)/g)) add(match[1]);
  for (const match of text.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) add(match[1]);
  return [...assets];
};

module.exports = { buildCatalog, catalogCache, readCatalogCache, lessonFromCatalog, referencedAssets, createAssetIndex, isAssetPath };
