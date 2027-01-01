// Only called from an explicit copy action in the originating Obsidian window.
async function writeClipboardText(text, win = globalThis) {
  try {
    await win.navigator.clipboard.writeText(text);
  } catch {
    throw new Error("无法写入剪贴板，请检查当前窗口的剪贴板权限。");
  }
}

module.exports = { writeClipboardText };
