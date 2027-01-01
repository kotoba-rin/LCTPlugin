const { renderCollectionTabs } = require("./library-collections");
const { parseGlossaryCsv, filterGlossary } = require("./project-glossary");
const { decodeText, sha256 } = require("./project-sync/validation");

const PAGE_SIZE = 50;
const PARALLELS = [
  ["french", "法语对照及原文异形"], ["german", "德语"], ["english", "英语"],
  ["other", "其他语言及符号"], ["dictionary", "辞典译名"],
];

// The configured file is the only source. A preview never writes a vault file,
// claims a sync baseline or falls back to a volume's glossary.md.
async function loadGlossary(plugin, project, signal) {
  const path = project.glossaryPath;
  if (!path) return null;
  const catalog = plugin.projectCatalog;
  let bytes = await plugin.getProjectSyncStorage().read(path);
  if (signal.aborted) return null;
  let status;
  if (bytes !== null) {
    const published = catalog?.files?.find(file => file.path === path);
    status = !published?.sha256 ? "本地文件" : published.sha256 === sha256(bytes) ? "已下载" : "本地文件与目录版本不同";
  } else {
    if (catalog && !catalog.glossaryPath) return null;
    const engine = plugin.createProjectSyncEngine(undefined, project.id);
    bytes = await engine.previewGlossary({ signal });
    if (!bytes || signal.aborted) return null;
    status = "在线预览";
  }
  const text = decodeText(bytes);
  if (text == null) throw new Error("术语表需要使用 UTF-8 编码。");
  return { entries: parseGlossaryCsv(text), status };
}

function button(parent, text, action, disabled = false) {
  const el = parent.createEl("button", { text });
  el.type = "button";
  el.disabled = disabled;
  el.addEventListener("click", action);
  return el;
}

function renderEntry(parent, row) {
  const fields = PARALLELS.filter(([key]) => row[key]);
  const expandable = row.usage || fields.length;
  const item = parent.createEl(expandable ? "details" : "div", { cls: "lct-glossary-item" });
  const heading = item.createEl(expandable ? "summary" : "div", { cls: "lct-glossary-pair" });
  heading.createSpan({ text: row.term, cls: "lct-glossary-term" });
  heading.createSpan({ text: row.translation });
  if (!expandable) return;
  const body = item.createDiv("lct-glossary-explanation");
  if (fields.length) {
    const list = body.createEl("dl");
    for (const [key, label] of fields) {
      list.createEl("dt", { text: label });
      list.createEl("dd", { text: row[key] });
    }
  }
  if (row.usage) body.createEl("p", { text: row.usage });
}

function createGlossaryBasesViewClass(BasesView) {
  return class GlossaryBasesView extends BasesView {
    constructor(controller, parentEl, plugin) {
      super(controller);
      this.plugin = plugin;
      this.containerEl = parentEl.createDiv("lacan-bases-list lct-glossary");
      this.catalogContainer = parentEl.closest?.(".view-content");
      this.catalogContainer?.addClass("lacan-catalog-base");
      plugin.projectGlossaryViews ||= new Set();
      plugin.projectGlossaryViews.add(this);
      plugin.glossaryFilters ||= new Map();
      // The Base query itself only matches Markdown, so listen for CSV changes too.
      const vault = plugin.app.vault;
      if (this.registerEvent && vault.on) {
        for (const event of ["create", "modify", "delete", "rename"]) {
          this.registerEvent(vault.on(event, (file, oldPath) => {
            const path = plugin.collections[plugin.projectCollection]?.glossaryPath;
            if (path && (file?.path === path || oldPath === path)) this.onDataUpdated();
          }));
        }
      }
      this.onDataUpdated();
    }

    onunload() {
      this.closed = true;
      this.request?.abort();
      clearTimeout(this.searchTimer);
      this.plugin.projectGlossaryViews.delete(this);
      this.collectionTabs?.remove?.();
      this.catalogContainer?.removeClass("lacan-catalog-base", "lct-project-base");
    }

    onDataUpdated() {
      if (this.closed) return;
      const { plugin } = this;
      const id = plugin.projectCollection;
      const project = plugin.collections[id];
      const file = project.glossaryPath && plugin.app.vault.getAbstractFileByPath(project.glossaryPath);
      const key = JSON.stringify([id, project.glossaryPath, plugin.projectCatalog?.version,
        plugin.libraryConfigError, plugin.syncInProgress, file?.stat?.mtime, file?.stat?.size]);
      // Bases also emits updates when unrelated notes change. Keep focus,
      // expanded terms and in-flight requests intact for those events.
      if (this.key === key && this.projects === plugin.collections) return;
      this.key = key;
      this.projects = plugin.collections;
      this.request?.abort();
      clearTimeout(this.searchTimer);
      this.containerEl.empty();
      renderCollectionTabs(this);
      if (!plugin.glossaryFilters.has(id)) plugin.glossaryFilters.set(id, { query: "", page: 0 });
      this.filters = plugin.glossaryFilters.get(id);
      const status = this.containerEl.createDiv("lct-glossary-status");
      status.setAttribute("role", "status");
      if (plugin.syncInProgress) {
        status.createSpan({ text: "正在同步文库…" });
        button(status, "取消同步", () => plugin.cancelProjectSync());
        return;
      }
      status.textContent = "正在读取术语表…";
      const request = this.request = new AbortController();
      this.ready = loadGlossary(plugin, project, request.signal).then(data => {
        if (request.signal.aborted) return;
        status.empty();
        if (!data) {
          status.createSpan({ text: "当前项目尚未发布术语表。" });
          button(status, "更新目录", () => plugin.runWithNotice(() => plugin.refreshProjectCatalog({ notify: true }), "更新目录失败"));
          return;
        }
        this.entries = data.entries;
        this.renderControls(status, data.status, project.glossaryPath);
      }).catch(error => {
        if (request.signal.aborted) return;
        status.empty();
        status.createSpan({ text: "无法读取术语表。" + error.message });
        button(status, "重试", () => { this.key = null; this.onDataUpdated(); });
      });
    }

    renderControls(status, source, path) {
      const toolbar = this.containerEl.createDiv("lct-glossary-tools");
      const input = toolbar.createEl("input", {
        attr: { type: "search", placeholder: "搜索词目、译名、外语对照或用法", "aria-label": "搜索术语表" },
      });
      input.value = this.filters.query;
      input.addEventListener("input", () => {
        this.filters.query = input.value;
        this.filters.page = 0;
        clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => this.renderPage(), 100);
      });
      const sync = button(toolbar, "同步术语表", () =>
        this.plugin.runWithNotice(() => this.plugin.syncProjectGlossary(), "术语表同步失败"));
      sync.setAttribute("title", "仅同步当前项目的总表，保存到 " + path);
      this.containerEl.insertBefore(toolbar, status);
      this.count = status.createSpan();
      const label = status.createSpan({ text: source, cls: "lct-glossary-source" });
      label.setAttribute("title", path);
      this.pages = status.createDiv("lct-glossary-pages");
      this.results = this.containerEl.createDiv("lct-glossary-results");
      this.renderPage();
    }

    renderPage() {
      const { query } = this.filters;
      const matches = filterGlossary(this.entries, query);
      const last = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1);
      const page = this.filters.page = Math.min(last, this.filters.page);
      this.count.textContent = (query.trim() ? matches.length + " / " : "") + this.entries.length + " 个词目";
      this.pages.empty();
      this.results.empty();
      if (!matches.length) {
        this.results.createEl("p", { cls: "lacan-bases-catalog-status", text: "没有匹配的词目。" });
        return;
      }
      if (last) {
        const move = to => {
          this.filters.page = to;
          this.renderPage();
          this.containerEl.scrollIntoView?.({ block: "start" });
        };
        button(this.pages, "上一页", () => move(page - 1), !page);
        this.pages.createSpan({ text: (page + 1) + " / " + (last + 1) });
        button(this.pages, "下一页", () => move(page + 1), page === last);
      }
      const header = this.results.createDiv("lct-glossary-pair lct-glossary-header");
      header.createSpan({ text: "词目" });
      header.createSpan({ text: "项目译名" });
      for (const entry of matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) renderEntry(this.results, entry);
    }
  };
}

module.exports = { createGlossaryBasesViewClass, loadGlossary };
