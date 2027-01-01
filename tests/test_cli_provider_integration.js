const assert = require("assert");
const Module = require("module");
const { normalizeProviderSettings } = require("../segment-ai/provider-settings");
const { migrateMachineCliPaths, legacyCliPathCandidates } = require("../segment-ai/machine-cli-settings");

const originalLoad = Module._load;
const originalDocument = global.document;
const clone = (value) => JSON.parse(JSON.stringify(value));
const lifecycle = [];
const makeCliStorage = (initial = {}) => {
  const storage = new Map([["lacan-translation-helper:cli-paths", initial]]);
  return {
    loadLocalStorage: (key) => clone(storage.get(key) ?? null),
    saveLocalStorage: (key, paths) => storage.set(key, clone(paths)),
  };
};

class MockRuntime {
  constructor(options) {
    this.options = options;
    this.shutdownCalls = 0;
  }
  async shutdown() {
    lifecycle.push(`shutdown:${this.options.provider}`);
    this.shutdownCalls += 1;
    await this.onShutdown?.();
  }
  getDiagnostics() { return { provider: this.options.provider }; }
}
class MockCodexRuntime extends MockRuntime {}
class MockCliRuntime extends MockRuntime {}
class MockWorkspaceStore {
  constructor({ conversations, workspace }) {
    this.data = clone({ conversations, workspace });
  }
  serialize() {
    lifecycle.push("snapshot");
    return clone(this.data);
  }
  snapshot() { return clone(this.data); }
}
class MockWorkspaceController {
  constructor(options) { Object.assign(this, options); }
}
class MockFrenchTranslator {
  constructor(options) { Object.assign(this, options); this.destroyCalls = 0; }
  async translate() { return this.createRuntime().options; }
  destroy() { this.destroyCalls += 1; }
}
class MockFrenchLookupPopup {
  constructor(_plugin, options) { Object.assign(this, options); this.invalidations = 0; }
  start() {}
  destroy() {}
  invalidateTranslation() { this.invalidations += 1; }
}

Module._load = function load(request, parent, isMain) {
  if (request === "obsidian") {
    return {
      Plugin: class {},
      PluginSettingTab: class {},
      ItemView: class {},
      FileView: class {},
      BasesView: class {},
      Component: class {},
      Modal: class {},
      Notice: class {},
      Setting: class {},
      TFile: class {},
      Menu: class {},
      MarkdownRenderer: { async render() {} },
      normalizePath: (value) => String(value || "").replace(/\\/g, "/"),
    };
  }
  if (request === "@codemirror/view") return { WidgetType: class {} };
  if (request === "../segment-ai/codex-app-server-runtime") {
    return {
      ...originalLoad(request, parent, isMain),
      CodexAppServerRuntime: MockCodexRuntime,
    };
  }
  if (request === "../segment-ai/cli-agent-runtime") return { CliAgentRuntime: MockCliRuntime };
  if (request === "../segment-ai/workspace-store") {
    return {
      ...originalLoad(request, parent, isMain),
      InterpretationWorkspaceStore: MockWorkspaceStore,
    };
  }
  if (request === "../segment-ai/workspace-controller") {
    return { InterpretationWorkspaceController: MockWorkspaceController };
  }
  if (request === "./french-selection-translator") return { FrenchSelectionTranslator: MockFrenchTranslator };
  if (request === "./french-lookup-popup") return { FrenchLookupPopup: MockFrenchLookupPopup };
  if (request === "./pdf-reading") return { registerPdfReading() {}, addPdfFileMenuItems() {} };
  return originalLoad(request, parent, isMain);
};

const run = async () => {
  const PluginClass = require("../src/main");
  const makePlugin = () => {
    const plugin = Object.create(PluginClass.prototype);
    plugin.settings = {
      segmentAiProvider: "codex",
      segmentAiEnabled: false,
      segmentAiModel: "codex-model",
      segmentAiReasoningEffort: "high",
      segmentAiMcpEnabled: true,
      segmentAiMcpEnabledServers: ["allowed"],
      segmentAiMaxOpenSessions: 3,
      segmentAiConversations: [{ id: "codex-chat", threadId: "codex-thread", draft: "旧草稿" }],
      segmentAiWorkspace: { openConversationIds: ["codex-chat"], activeConversationId: "codex-chat" },
    };
    normalizeProviderSettings(plugin.settings);
    plugin.getVaultBasePath = () => "/vault";
    plugin.manifest = { version: "test" };
    plugin.app = {
      ...makeCliStorage({ codex: "/custom/codex", claude: "/custom/claude", deepseek: "/custom/dsh" }),
      vault: {}, workspace: { getLeavesOfType: () => [] },
    };
    migrateMachineCliPaths(plugin.settings, { app: plugin.app });
    plugin.saveCalls = 0;
    plugin.saveSettings = async () => { plugin.saveCalls += 1; };
    plugin.refreshSegmentAiEntrances = () => {};
    return plugin;
  };

  const factory = makePlugin();
  assert.strictEqual(Object.hasOwn(factory.settings, "segmentAiMcpEnabled"), false);
  // A stale external settings mutation must not enable native MCP services.
  factory.settings.segmentAiMcpEnabled = true;
  factory.settings.segmentAiMcpEnabledServers = ["stale-service"];
  const codex = factory.createSegmentAiRuntime();
  assert.ok(codex instanceof MockCodexRuntime);
  assert.strictEqual(codex.options.provider, "codex");
  assert.strictEqual(codex.options.cliPath, "/custom/codex");
  assert.strictEqual(codex.options.defaultModel, "codex-model");
  assert.notStrictEqual(codex.options.mcpEnabled, true);
  assert.ok(!codex.options.enabledMcpServerNames?.length);
  for (const provider of ["claude", "deepseek"]) {
    factory.settings.segmentAiProvider = provider;
    const runtime = factory.createSegmentAiRuntime();
    assert.ok(runtime instanceof MockCliRuntime);
    assert.strictEqual(runtime.options.provider, provider);
    assert.strictEqual(runtime.options.cliPath, provider === "claude" ? "/custom/claude" : "/custom/dsh");
    assert.notStrictEqual(runtime.options.mcpEnabled, true);
    assert.ok(!runtime.options.enabledMcpServerNames?.length);
  }
  const deepseek = factory.createSegmentAiRuntime({ defaultModel: "unsupported", defaultReasoningEffort: "low" });
  assert.strictEqual(deepseek.options.defaultModel, "");
  assert.strictEqual(deepseek.options.defaultReasoningEffort, "");

  factory.initializeFrenchLookup();
  assert.strictEqual(factory.frenchLookupTranslator.getReasoningEffort(), "");
  const frenchDeepseek = factory.frenchLookupTranslator.createRuntime();
  assert.strictEqual(frenchDeepseek.options.provider, "deepseek");
  assert.strictEqual(frenchDeepseek.options.defaultReasoningEffort, "");
  assert.strictEqual(frenchDeepseek.options.ephemeralThreads, true);
  assert.notStrictEqual(frenchDeepseek.options.mcpEnabled, true);
  assert.strictEqual(frenchDeepseek.options.turnTimeoutMs, 60000);
  factory.settings.segmentAiProvider = "claude";
  assert.strictEqual(factory.frenchLookupTranslator.getReasoningEffort(), "low");
  assert.strictEqual(factory.frenchLookupTranslator.createRuntime().options.provider, "claude");

  const lookupPlugin = makePlugin();
  lookupPlugin.initializeSegmentAi();
  lookupPlugin.initializeFrenchLookup();
  const popup = lookupPlugin.frenchLookupPopup;
  const lookup = { selection: "charcutier" };
  for (const [provider, path, label] of [
    ["deepseek", "/custom/dsh", "DeepSeek Harness"],
    ["claude", "/custom/claude", "Claude Code"],
    ["codex", "/custom/codex", "Codex CLI"],
  ]) {
    const switchInProgress = lookupPlugin.setSegmentAiProvider(provider);
    const options = await popup.translate(lookup);
    await switchInProgress;
    assert.strictEqual(options.provider, provider, "lookups during a CLI switch must wait for the selection");
    assert.strictEqual(options.cliPath, path);
    assert.strictEqual(popup.getTranslationProviderLabel(), label);
  }
  assert.strictEqual(popup.invalidations, 3);
  await lookupPlugin.setSegmentAiCliPath("deepseek", "/other/dsh");
  assert.strictEqual(popup.invalidations, 3, "editing an inactive CLI path must keep the current translation");
  await lookupPlugin.setSegmentAiCliPath("codex", "/other/codex");
  assert.strictEqual(popup.invalidations, 4);
  assert.strictEqual((await popup.translate(lookup)).cliPath, "/other/codex");

  const saveSettings = lookupPlugin.saveSettings;
  lookupPlugin.saveSettings = async () => {
    if (lookupPlugin.settings.segmentAiProvider === "deepseek") throw new Error("save failed");
    await saveSettings();
  };
  await assert.rejects(lookupPlugin.setSegmentAiProvider("deepseek"), /save failed/);
  assert.strictEqual(lookupPlugin.settings.segmentAiProvider, "codex");
  assert.strictEqual(lookupPlugin.segmentAiRuntime.options.provider, "codex");
  lookupPlugin.saveSettings = saveSettings;
  await lookupPlugin.setSegmentAiProvider("deepseek");
  assert.strictEqual((await popup.translate(lookup)).provider, "deepseek", "a failed settings write must allow retrying the same switch");

  const switching = makePlugin();
  const cleared = makePlugin();
  cleared.initializeSegmentAi();
  await cleared.segmentAiController.persistWorkspace({
    conversations: [], workspace: { openConversationIds: [], activeConversationId: null },
  });
  assert.ok(!JSON.stringify(cleared.settings).includes("旧草稿"));
  switching.initializeSegmentAi();
  assert.strictEqual((await switching.retrySegmentInterpretation("codex-chat")).state, "disabled");
  assert.strictEqual((await switching.followUpSegmentInterpretation("codex-chat", "追问")).state, "disabled");
  assert.strictEqual(switching.segmentAiState.segmentAiEnabled, false);
  const oldRuntime = switching.segmentAiRuntime;
  const oldController = switching.segmentAiController;
  const oldTranslator = new MockFrenchTranslator({});
  switching.frenchLookupTranslator = oldTranslator;
  oldRuntime.onShutdown = async () => {
    switching.segmentAiWorkspaceStore.data.conversations[0].draft = "停止时最后保存的草稿";
  };
  lifecycle.length = 0;
  await switching.setSegmentAiProvider("claude");
  assert.strictEqual(oldRuntime.shutdownCalls, 1);
  assert.deepStrictEqual(lifecycle.slice(0, 2), ["shutdown:codex", "snapshot"]);
  assert.strictEqual(oldTranslator.destroyCalls, 1);
  assert.strictEqual(switching.settings.segmentAiProvider, "claude");
  assert.ok(switching.segmentAiRuntime instanceof MockCliRuntime);
  assert.deepStrictEqual(switching.settings.segmentAiConversations, []);
  const currentState = switching.segmentAiState;
  const currentSaves = switching.saveCalls;
  await oldController.persistWorkspace({
    conversations: [{ id: "late-codex", threadId: "late-native-id" }],
    workspace: { openConversationIds: ["late-codex"], activeConversationId: "late-codex" },
  });
  oldController.onState({ conversations: [{ id: "late-codex" }] });
  assert.deepStrictEqual(switching.settings.segmentAiConversations, []);
  assert.strictEqual(switching.segmentAiState, currentState, "old events must not replace the selected provider's view state");
  assert.strictEqual(switching.saveCalls, currentSaves, "old persistence must not save over a new provider");
  await switching.setSegmentAiProvider("codex");
  assert.strictEqual(switching.settings.segmentAiConversations[0].threadId, "codex-thread");
  assert.strictEqual(switching.settings.segmentAiConversations[0].draft, "停止时最后保存的草稿");

  const lateDraft = makePlugin();
  lateDraft.initializeSegmentAi();
  lateDraft.segmentAiRuntime.onShutdown = async () => {
    lateDraft.segmentAiWorkspaceStore.data.conversations[0].draft = "切换期间输入";
    lateDraft.scheduleSegmentAiWorkspacePersist();
  };
  await lateDraft.setSegmentAiProvider("claude");
  assert.deepStrictEqual(lateDraft.settings.segmentAiConversations, [], "a queued Codex draft cannot enter Claude history");
  await lateDraft.setSegmentAiProvider("codex");
  assert.strictEqual(lateDraft.settings.segmentAiConversations[0].draft, "切换期间输入");

  const rapidSwitch = makePlugin();
  rapidSwitch.initializeSegmentAi();
  const rapidOldRuntime = rapidSwitch.segmentAiRuntime;
  let markShutdownStarted;
  const shutdownStarted = new Promise((resolve) => { markShutdownStarted = resolve; });
  const shutdownReleases = [];
  rapidOldRuntime.onShutdown = () => new Promise((resolve) => {
    shutdownReleases.push(resolve);
    markShutdownStarted();
  });
  const firstSwitch = rapidSwitch.setSegmentAiProvider("claude");
  await shutdownStarted;
  const secondSwitch = rapidSwitch.setSegmentAiProvider("deepseek");
  await Promise.resolve();
  await Promise.resolve();
  const shutdownsWhileFirstPending = rapidOldRuntime.shutdownCalls;
  for (const release of shutdownReleases) release();
  await Promise.all([firstSwitch, secondSwitch]);
  assert.strictEqual(shutdownsWhileFirstPending, 1, "rapid provider changes must serialize before stopping or snapshotting the same runtime");
  assert.strictEqual(rapidSwitch.settings.segmentAiProvider, "deepseek");
  assert.deepStrictEqual(rapidSwitch.settings.segmentAiProviderProfiles.claude.segmentAiConversations, []);

  const pathPlugin = makePlugin();
  pathPlugin.resetCalls = 0;
  pathPlugin.resetSegmentAiRuntime = async () => { pathPlugin.resetCalls += 1; };
  pathPlugin.settings.segmentAiModelCatalog = [{ model: "cached-model" }];
  pathPlugin.settings.segmentAiSkillCatalog = [{ name: "cached-skill" }];
  pathPlugin.settings.segmentAiProviderProfiles.claude.segmentAiModelCatalog = [{ model: "old-cli-model" }];
  pathPlugin.settings.segmentAiProviderProfiles.claude.segmentAiSkillCatalog = [{ name: "old-cli-skill" }];
  await pathPlugin.setSegmentAiCliPath("claude", "/other/claude");
  assert.deepStrictEqual(pathPlugin.settings.segmentAiProviderProfiles.claude.segmentAiModelCatalog, []);
  assert.deepStrictEqual(pathPlugin.settings.segmentAiProviderProfiles.claude.segmentAiSkillCatalog, []);
  assert.strictEqual(pathPlugin.getSegmentAiCliPath("claude"), "/other/claude");
  assert.strictEqual(pathPlugin.resetCalls, 0);
  assert.strictEqual(pathPlugin.settings.segmentAiModelCatalog.length, 1);
  assert.strictEqual(pathPlugin.settings.segmentAiSkillCatalog.length, 1);
  await pathPlugin.setSegmentAiCliPath("codex", "/other/codex");
  assert.strictEqual(pathPlugin.resetCalls, 1);
  assert.deepStrictEqual(pathPlugin.settings.segmentAiModelCatalog, []);
  assert.deepStrictEqual(pathPlugin.settings.segmentAiSkillCatalog, []);
  const savedAfterPathChange = pathPlugin.saveCalls;
  await pathPlugin.setSegmentAiCliPath("codex", " /other/codex ");
  assert.strictEqual(pathPlugin.resetCalls, 1);
  assert.strictEqual(pathPlugin.saveCalls, savedAfterPathChange);

  const changingPath = makePlugin();
  changingPath.initializeSegmentAi();
  const beforeChange = changingPath.segmentAiRuntime;
  changingPath.settings.segmentAiModelCatalog = [{ model: "known" }];
  changingPath.saveSettings = async () => { throw new Error("write failed"); };
  await assert.rejects(changingPath.setSegmentAiCliPath("codex", "/new/codex"), /write failed/);
  assert.strictEqual(changingPath.getSegmentAiCliPath(), "/custom/codex", "a failed save must leave the active CLI unchanged");
  assert.deepStrictEqual(changingPath.settings.segmentAiModelCatalog, [{ model: "known" }]);
  assert.strictEqual(changingPath.segmentAiRuntime, beforeChange);
  changingPath.saveSettings = async () => {};
  changingPath.segmentAiWorkspaceStore.data.conversations[0].draft = "未落盘草稿";
  changingPath.scheduleSegmentAiWorkspacePersist();
  await changingPath.setSegmentAiCliPath("codex", "/new/codex");
  assert.strictEqual(changingPath.segmentAiRuntime.options.cliPath, "/new/codex");
  assert.strictEqual(changingPath.segmentAiWorkspaceStore.data.conversations[0].draft, "未落盘草稿");
  assert.strictEqual(changingPath.segmentAiEphemeralPersistTimer, null);

  const writing = makePlugin();
  delete writing.saveSettings;
  const writes = [];
  let finishFirst;
  writing.saveData = async (settings) => {
    writes.push(settings.segmentAiModel);
    if (writes.length === 1) await new Promise((resolve) => { finishFirst = resolve; });
  };
  const slowSave = writing.saveSettings();
  await new Promise((resolve) => setImmediate(resolve));
  writing.settings.segmentAiModel = "newer";
  const newSave = writing.saveSettings();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(writes, ["codex-model"], "settings writes must never overlap");
  finishFirst();
  await Promise.all([slowSave, newSave]);
  assert.deepStrictEqual(writes, ["codex-model", "newer"]);
  writing.saveData = async () => { throw new Error("disk full"); };
  await assert.rejects(writing.saveSettings(), /disk full/);
  writing.saveData = async () => writes.push("recovered");
  await writing.saveSettings();
  assert.strictEqual(writes.at(-1), "recovered");

  // Exercise startup migration through the plugin, with UI registration stubbed.
  const startup = Object.create(PluginClass.prototype);
  startup.loadData = async () => ({
    segmentAiCodexPath: "/legacy/codex",
    segmentAiMcpEnabled: true,
    segmentAiMcpEnabledServers: ["legacy-service"],
    segmentAiProviderProfiles: { claude: { segmentAiMcpEnabled: true }, retired: { segmentAiMcpEnabled: true } },
  });
  let savedStartupSettings;
  startup.saveData = async (settings) => { savedStartupSettings = clone(settings); };
  startup.app = {
    ...makeCliStorage(),
    vault: { on: () => ({}) },
    workspace: { on: () => ({}), onLayoutReady() {} },
  };
  for (const name of [
    "initializeSegmentAi", "initializeFrenchLookup",
    "initializeTranslationInlineEditing", "addSettingTab", "addCommand", "registerEvent",
    "registerDomEvent", "registerReadingNoteEditorExtension", "registerMarkdownPostProcessor",
    "registerProjectBasesView", "scheduleReadingToolbarRender", "refreshSegmentAiEntrances",
  ]) startup[name] = () => {};
  startup.scheduleSegmentAiMcpBackgroundCheck = () => assert.fail("startup must not run MCP preflight");
  global.document = {};
  await startup.onload();
  assert.strictEqual(startup.settings.segmentAiProvider, "codex");
  for (const settings of [startup.settings, savedStartupSettings,
    ...Object.values(startup.settings.segmentAiProviderProfiles)]) {
    assert.ok(!Object.keys(settings).some((key) => key.startsWith("segmentAiMcp")));
  }
  for (const method of ["getSegmentAiMcpServerCatalog", "scheduleSegmentAiMcpBackgroundCheck",
    "runSegmentAiMcpBackgroundCheck", "refreshSegmentAiMcpServers"]) {
    assert.strictEqual(typeof PluginClass.prototype[method], "undefined", `${method} should be retired`);
  }
  assert.strictEqual(startup.getSegmentAiCliPath("codex"), "", "unconfirmed legacy paths must never run");
  assert.ok(!savedStartupSettings.segmentAiCodexPath);
  assert.deepStrictEqual(savedStartupSettings.segmentAiLegacyCliCandidates.codex, ["/legacy/codex"]);
  if (process.platform !== "win32") {
    assert.deepStrictEqual(legacyCliPathCandidates(startup.settings, "codex"), ["/legacy/codex"]);
  }
  startup.loadData = async () => ({
    segmentAiCodexPath: "/other-machine/codex",
    segmentAiCliPathsByMachine: { "darwin:other-machine": { codex: "/other-machine/codex" } },
  });
  await startup.onload();
  assert.strictEqual(startup.getSegmentAiCliPath("codex"), "", "startup must not import another host's synced legacy path");
  assert.strictEqual(Object.hasOwn(savedStartupSettings, "segmentAiCliPathsByMachine"), false);
  assert.deepStrictEqual(savedStartupSettings.segmentAiLegacyCliCandidates.codex, ["/other-machine/codex"]);
  assert.ok(!JSON.stringify(savedStartupSettings).includes("darwin:other-machine"));
};

const testTimeout = setTimeout(() => {
  console.error("CLI provider integration did not finish within 10 seconds.");
  process.exitCode = 1;
}, 10000);
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  clearTimeout(testTimeout);
  Module._load = originalLoad;
  if (originalDocument === undefined) delete global.document;
  else global.document = originalDocument;
});
