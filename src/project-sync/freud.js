const { bilingualPaths } = require("../bilingual-text");
const { INDEX_PATH } = require("../freud-reading");

// Accept only the actual publication trees, never arbitrary JSON or PDFs.
const VOLUME = /^texts\/\d{2}_GW-[^/]+\/(?:(?:original|translation)\/\d{2}-[^/]+\.md|glossary\.md)$/;
const SUPPLEMENT = /^supplement\/19_GW-Nachtragsband_1885-1938\/(?:(?:original|translation)\/\d{2}-[^/]+\.md|glossary\.md)$/;
const PREFACE = /^appendices\/(?:translation\/)?GW-(\d{2})-Vorwort-der-Herausgeber\.md$/;
const BIBLIOGRAPHY = /^appendices\/bibliography\/(?:translation\/)?GW-(\d{2})-Bibliographische-Anmerkung\.md$/;
const isFreudPath = (path) => VOLUME.test(path) || SUPPLEMENT.test(path) || PREFACE.test(path) || BIBLIOGRAPHY.test(path)
  || path === INDEX_PATH || /^(?:texts|supplement|appendices(?:\/bibliography)?)\/README\.md$/.test(path)
  || /^知识库\/(?!README\.md$)[^/]+\.md$/.test(path) || /^术语表\/弗洛伊德全集术语表\.(?:md|csv)$/.test(path)
  || /^assets\/(?:gw|full)\/\d{2}-\d{3}(?:-[a-z])?\.png$/.test(path)
  || /^assets\/frontmatter\/Freud-\d{4}\.jpg$/.test(path) || path === "assets/freud-gesammelte-werke-16x9.png";

function buildFreudSeminars(paths, titles) {
  if (!titles || typeof titles !== "object" || Array.isArray(titles)) throw new Error("弗洛伊德篇名目录格式无效。");
  const volumes = new Map();
  // Older snapshots contain no supplement originals. Once any are present,
  // enforce exact pairs for the entire volume, just as for the main volumes.
  let legacySupplement = true;
  for (const path of paths) {
    if (!VOLUME.test(path) && !SUPPLEMENT.test(path)) continue;
    const [root, slug] = path.split("/");
    if (root === "supplement" && path.includes("/original/")) legacySupplement = false;
    const [number, volume, years] = slug.split("_");
    if (volumes.has(number)) {
      if (volumes.get(number).slug !== slug) throw new Error("弗洛伊德卷号重复：" + number);
      continue;
    }
    const rootPath = root + "/" + slug;
    const glossaryPath = rootPath + "/glossary.md";
    const code = root === "supplement" ? "GW 补遗卷" : volume.replace(/^GW-/, "GW ");
    volumes.set(number, { slug, code, rootPath, order: Number(number), title: [code, years].filter(Boolean).join(" · "),
      glossaryPath: paths.has(glossaryPath) ? glossaryPath : null, lessons: [] });
  }

  // Match the same pair as the bilingual reader. Both families of appendices
  // live outside texts/ and use the volume number in the file name.
  const works = new Set();
  for (const path of paths) {
    const pair = bilingualPaths(path);
    if (!pair?.isFreud) continue;
    const { translationPath } = pair;
    const originalPath = legacySupplement && path.startsWith("supplement/") ? null : pair.originalPath;
    if (!paths.has(translationPath) || (originalPath && !paths.has(originalPath))) {
      throw new Error("弗洛伊德原文和译文尚未成对发布：" + path);
    }
    if (path !== translationPath) continue;
    const title = titles[path];
    if (typeof title !== "string" || !title.trim() || [...title].length > 300 || /[\x00-\x1f<>]/.test(title)) {
      throw new Error("弗洛伊德篇名缺失或无效：" + path);
    }
    const preface = PREFACE.exec(path);
    const bibliography = BIBLIOGRAPHY.exec(path);
    const number = preface?.[1] || bibliography?.[1] || path.split("/")[1].slice(0, 2);
    const volume = volumes.get(number);
    if (!volume) throw new Error("弗洛伊德附录对应的卷次不存在：" + path);
    const lessonPadded = preface ? "序" : bibliography ? "附" : path.split("/").at(-1).slice(0, 2);
    const lessonNumber = preface ? -1 : bibliography ? 100 : Number(lessonPadded);
    const id = number + "-" + lessonPadded;
    if (works.has(id)) throw new Error("弗洛伊德篇号重复：" + id);
    works.add(id);
    volume.lessons.push({ key: originalPath || translationPath, seminarSlug: volume.slug, seminarCode: volume.code,
      lessonNumber, lessonPadded, title: lessonPadded + " · " + title, originalPath, translationPath });
  }
  if (!works.size || Object.keys(titles).length !== works.size) throw new Error("弗洛伊德篇名目录与译文不一致。");
  const seminars = [...volumes.values()].sort((a, b) => a.order - b.order);
  for (const volume of seminars) volume.lessons.sort((a, b) => a.lessonNumber - b.lessonNumber);
  return seminars;
}

module.exports = { buildFreudSeminars, isFreudPath };
