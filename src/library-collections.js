const { PROJECT_BASE_PATH } = require("./project-library-base");
const { COLLECTIONS } = require("./library-config");
const { FREUD_ID, findFreudLesson } = require("./freud-reading");

// Settings pages and the Bases views share selection, focus and keyboard rules.
function renderTabs(parent, { label, tabs, active, select, disabled, settings = false }) {
  const list = parent.createDiv(settings ? "lacan-settings-tabs" : "lct-library-tabs");
  list.setAttribute("role", "tablist");
  list.setAttribute("aria-label", label);
  const buttons = [];
  for (const [index, tab] of tabs.entries()) {
    const selected = active === tab.id;
    const button = list.createEl("button", {
      text: tab.label,
      cls: settings ? "lacan-settings-tab" + (selected ? " is-active" : "") : "lct-library-tab",
    });
    button.type = "button";
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    button.disabled = !!disabled;
    button.addEventListener("click", () => {
      if (!selected && !button.disabled) return select(tab.id);
    });
    buttons.push(button);
    button.addEventListener("keydown", (event) => {
      const next = { Home: 0, End: tabs.length - 1, ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length }[event.key];
      if (!Number.isInteger(next)) return;
      event.preventDefault();
      buttons[next].click();
    });
  }
  return list;
}

function renderCollectionTabs(view) {
  const { containerEl: parent, plugin } = view;
  view.collectionTabs?.remove?.();
  const header = view.catalogContainer?.querySelector?.(":scope > .bases-header .bases-toolbar");
  const tabs = Object.values(plugin.projectCollections || COLLECTIONS);
  view.collectionTabs = renderTabs(parent, {
    label: "选择文库", tabs, active: plugin.projectCollection || "lacan", disabled: plugin.syncInProgress,
    select: async id => {
      if (plugin.syncInProgress) return;
      await plugin.runWithNotice(() => plugin.selectProjectCollection(id), "切换文库失败");
      view.collectionTabs?.querySelector?.('[aria-selected="true"]')?.focus({ preventScroll: true });
    },
  });
  // The native view-switcher menu is attached to the window body, outside
  // the leaf. Mark only the container belonging to the managed project file.
  const basePath = view.queryController?.currentFile?.path ?? plugin.app?.workspace?.getLeavesOfType?.("bases")
    ?.find(leaf => leaf.view.containerEl?.contains?.(view.catalogContainer))?.view.file?.path;
  view.catalogContainer?.classList?.toggle("lct-project-base", basePath === PROJECT_BASE_PATH);
  if (header && header.clientWidth >= 360 && tabs.length <= 2) header.prepend(view.collectionTabs);
  if (plugin.libraryConfigError) parent.createEl("p", { cls: "lacan-bases-catalog-status", text: plugin.libraryConfigError });
}

// The native window handler can still select the CSS-hidden action with
// arrow keys. Advance through it once, without changing any other menu.
const forwarded = new WeakSet();
function handleProjectViewKey(event) {
  if (event.isComposing || forwarded.has(event) || !["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
  const target = event.target;
  const page = target?.closest?.(".menu.bases-toolbar-views-menu .bases-views-page");
  if (!page || !target.ownerDocument.querySelector(".lct-project-base .bases-toolbar-views-menu .has-active-menu")) return;
  const hidden = () => page.querySelector('[data-group="actions"] .is-selected');
  if (event.key === "Enter") {
    if (hidden()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    return;
  }
  queueMicrotask(() => {
    if (!page.isConnected || !hidden() || !page.querySelector('[data-group="views"] .suggestion-item')) return;
    const next = new target.ownerDocument.defaultView.KeyboardEvent("keydown",
      { key: event.key, code: event.code, bubbles: true, cancelable: true });
    forwarded.add(next);
    target.dispatchEvent(next);
  });
}

function findPublishedLesson(catalog, id) {
  if (FREUD_ID.test(id)) return findFreudLesson(catalog, id);
  const [code, lesson] = id.split("-");
  return catalog.seminars.find((group) => group.code === code)?.lessons.find((row) => row.lessonNumber === Number(lesson));
}

module.exports = { COLLECTIONS, renderTabs, renderCollectionTabs, handleProjectViewKey, findPublishedLesson };
