// Only these fixed hosts receive dictionary queries or serve word images.
// The credential is used separately by the study-list API.
const LOOKUP_LANGUAGES = {
  fr: { label: "法语", origin: "https://www.frdic.com", books: "frenchLookupWordbooks", bookId: "frenchLookupWordbookId" },
  de: { label: "德语", origin: "https://www.godic.net", books: "germanLookupWordbooks", bookId: "germanLookupWordbookId" },
};

function lookupProfile(language = "fr") {
  if (!Object.hasOwn(LOOKUP_LANGUAGES, language)) throw new Error("取词只支持法语和德语。");
  return LOOKUP_LANGUAGES[language];
}

function dictionaryUrl(word, language = "fr") {
  return `${lookupProfile(language).origin}/dicts/${language}/${encodeURIComponent(word)}`;
}

function glyphUrl(src, language) {
  try {
    const { origin } = lookupProfile(language);
    const url = new URL(src, origin);
    if (url.origin === origin && !url.username && !url.password && !url.search && !url.hash
      && /^\/tmp\/wordimg\/[A-Za-z0-9@=_+\-]{1,128}\.png$/.test(url.pathname)) return url.href;
  } catch {
    // Malformed or off-site images are not loaded in Obsidian.
  }
  return null;
}

module.exports = { LOOKUP_LANGUAGES, lookupProfile, dictionaryUrl, glyphUrl };
