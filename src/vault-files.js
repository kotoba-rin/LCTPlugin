// Obsidian keeps the direct children of each TFolder in memory. Start at the
// requested directory and never treat a missing or empty path as the vault root.
function folderChildren(vault, folderPath) {
  const path = typeof folderPath === "string" ? folderPath.replace(/\/+$/, "") : "";
  if (!path || path.includes("\\") || path.split("/").some(part => !part || part === "." || part === "..")) return [];
  const folder = vault.getFolderByPath ? vault.getFolderByPath(path) : vault.getAbstractFileByPath?.(path);
  return Array.isArray(folder?.children) ? folder.children : [];
}

function childFolders(vault, folderPath) {
  return folderChildren(vault, folderPath).filter(child => Array.isArray(child.children));
}

function collectMarkdown(children, recursive) {
  const files = [];
  function visit(entries) {
    for (const child of entries) {
      if (Array.isArray(child.children)) {
        if (recursive) visit(child.children);
      } else if (/\.md$/i.test(child.path)) {
        files.push(child);
      }
    }
  }
  visit(children);
  return files;
}

function markdownFilesIn(vault, folderPath, { recursive = true } = {}) {
  return collectMarkdown(folderChildren(vault, folderPath), recursive);
}

// A trailing slash denotes a directory. Partial volume names such as
// "texts/01_GW-" must narrow the children before descending into any volume.
function markdownFilesWithPrefix(vault, prefix, { directChild } = {}) {
  if (typeof prefix !== "string" || prefix.lastIndexOf("/") <= 0) return [];
  const parent = prefix.slice(0, prefix.lastIndexOf("/"));
  const matching = folderChildren(vault, parent).filter(child => child.path.startsWith(prefix));
  if (directChild) {
    // A legacy appendix needs only its volume's glossary, never its text or notes.
    if (!/^[^/\\]+\.md$/i.test(directChild)) return [];
    return matching.flatMap(folder => {
      const path = folder.path + "/" + directChild;
      return folder.children?.filter(file => file.path === path && !file.children) || [];
    });
  }
  return collectMarkdown(matching, true);
}

module.exports = { childFolders, markdownFilesIn, markdownFilesWithPrefix };
