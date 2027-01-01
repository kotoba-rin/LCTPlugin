const { COLLECTIONS } = require("./library-config");
const { FREUD_ID, findFreudLesson } = require("./freud-reading");

// Settings pages and both Bases views share selection, focus and keyboard rules.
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
  if (header && header.clientWidth >= 360 && tabs.length <= 2) header.prepend(view.collectionTabs);
  if (plugin.libraryConfigError) parent.createEl("p", { cls: "lacan-bases-catalog-status", text: plugin.libraryConfigError });
}

function findPublishedLesson(catalog, id) {
  if (FREUD_ID.test(id)) return findFreudLesson(catalog, id);
  const [code, lesson] = id.split("-");
  return catalog.seminars.find((group) => group.code === code)?.lessons.find((row) => row.lessonNumber === Number(lesson));
}

module.exports = { COLLECTIONS, renderTabs, renderCollectionTabs, findPublishedLesson };
