// Build a TFolder tree from the current fixture files. Keep the original
// objects so instanceof checks and changes between lookups behave as in a vault.
function vaultFolders(files) {
  return {
    getFolderByPath(path) {
      const folders = new Map();
      for (const item of typeof files === "function" ? files() : files) {
        let child = typeof item === "string" ? { path: item } : item;
        while (child.path.includes("/")) {
          const parent = child.path.slice(0, child.path.lastIndexOf("/"));
          const folder = folders.get(parent);
          if (folder) {
            folder.children.push(child);
            break;
          }
          child = { path: parent, name: parent.split("/").at(-1), children: [child] };
          folders.set(parent, child);
        }
      }
      return folders.get(path) || null;
    },
  };
}

module.exports = { vaultFolders };
