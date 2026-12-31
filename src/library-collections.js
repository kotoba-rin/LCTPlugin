const { DEFAULT_PROJECT_ENDPOINT, DEFAULT_FREUD_ENDPOINT } = require("./project-sync/validation");
const { FREUD_ID, findFreudLesson } = require("./freud-reading");

const COLLECTIONS = {
  lacan: { label: "拉康研讨班", endpoint: "projectEndpointUrl", url: DEFAULT_PROJECT_ENDPOINT,
    filters: "projectKnowledgeFilters", report: "projectSyncLastResult" },
  freud: { label: "弗洛伊德全集", endpoint: "freudEndpointUrl", url: DEFAULT_FREUD_ENDPOINT,
    filters: "freudKnowledgeFilters", report: "freudSyncLastResult" },
};

// Keep Obsidian's own view selector available for switching to 知识库.
// Embedded Bases and older versions without a toolbar use an inline tab row.
function renderCollectionTabs(view) {
  const { containerEl: parent, plugin } = view;
  view.collectionTabs?.remove?.();
  const header = view.catalogContainer?.querySelector?.(":scope > .bases-header .bases-toolbar");
  const list = parent.createDiv("lct-library-tabs");
  view.collectionTabs = list;
  if (header && header.clientWidth >= 360) header.prepend(list);
  list.setAttribute("role", "tablist");
  list.setAttribute("aria-label", "选择文库");
  const tabs = [];
  for (const [id, { label }] of Object.entries(COLLECTIONS)) {
    const selected = (plugin.projectCollection || "lacan") === id;
    const button = list.createEl("button", { text: label, cls: "lct-library-tab" });
    button.type = "button";
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    button.disabled = !!plugin.syncInProgress;
    button.addEventListener("click", async () => {
      if (plugin.syncInProgress || selected) return;
      await plugin.runWithNotice(() => plugin.selectProjectCollection(id), "切换文库失败");
      view.collectionTabs?.querySelector?.('[aria-selected="true"]')?.focus({ preventScroll: true });
    });
    tabs.push(button);
    button.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : tabs.find((tab) => tab !== button);
      next.click();
    });
  }
}

function findPublishedLesson(catalog, id) {
  if (FREUD_ID.test(id)) return findFreudLesson(catalog, id);
  const [code, lesson] = id.split("-");
  return catalog.seminars.find((group) => group.code === code)?.lessons.find((row) => row.lessonNumber === Number(lesson));
}

module.exports = { COLLECTIONS, renderCollectionTabs, findPublishedLesson };
