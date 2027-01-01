const assert = require("assert");
const {
  getMachineCliPath,
  setMachineCliPath,
  migrateMachineCliPaths,
  legacyCliPathCandidates,
  hasLocalCliStorage,
} = require("../segment-ai/machine-cli-settings");
const { switchProviderSettings } = require("../segment-ai/provider-settings");

const clone = (value) => JSON.parse(JSON.stringify(value));
const makeApp = (initial = null) => {
  const storage = new Map([["lacan-translation-helper:cli-paths", initial]]);
  return {
    loadLocalStorage: (key) => clone(storage.get(key) ?? null),
    saveLocalStorage: (key, value) => storage.set(key, clone(value)),
  };
};

const mac = { platform: "darwin", app: makeApp() };
const otherMac = { platform: "darwin", app: makeApp() };
const windows = { platform: "win32", app: makeApp() };
const settings = {
  segmentAiCodexPath: " /opt/homebrew/bin/codex ",
  segmentAiClaudePath: "\"/Users/example/.local/bin/claude\"",
  segmentAiDeepseekPath: "~/.local/bin/dsh",
  segmentAiCliPathsByMachine: {
    "darwin:studio": { codex: "/opt/homebrew/bin/codex", claude: "/opt/claude" },
    "darwin:laptop": { codex: "/bin/codex" },
    "win32:desktop": { codex: "C:\\Tools\\codex.cmd" },
  },
};
assert.strictEqual(getMachineCliPath(settings, "codex"), "", "raw synced settings cannot select an executable");
assert.strictEqual(migrateMachineCliPaths(settings, mac), settings);
assert.strictEqual(hasLocalCliStorage(settings), true);
assert.deepStrictEqual(settings, {
  segmentAiLegacyCliCandidates: {
    codex: ["/opt/homebrew/bin/codex", "/bin/codex", "C:\\Tools\\codex.cmd"],
    claude: ["\"/Users/example/.local/bin/claude\"", "/opt/claude"],
    deepseek: ["~/.local/bin/dsh"],
  },
});
const shared = clone(settings);
assert.deepStrictEqual(legacyCliPathCandidates(settings, "codex"), ["/opt/homebrew/bin/codex", "/bin/codex"]);
assert.deepStrictEqual(legacyCliPathCandidates(settings, "claude-code"), ["\"/Users/example/.local/bin/claude\"", "/opt/claude"]);
assert.deepStrictEqual(legacyCliPathCandidates(settings, "dsh"), ["~/.local/bin/dsh"]);
assert.strictEqual(getMachineCliPath(settings, "codex"), "");
assert.strictEqual(mac.app.loadLocalStorage("lacan-translation-helper:cli-paths"), null, "migration must never confirm a path");
assert.strictEqual(setMachineCliPath(settings, "codex", " /local/codex "), "/local/codex");
setMachineCliPath(settings, "claude-code", "/local/claude");
assert.strictEqual(getMachineCliPath(settings, "codex"), "/local/codex");
assert.deepStrictEqual(settings, shared, "new choices must never go back into data.json");
switchProviderSettings(settings, "claude");
assert.strictEqual(getMachineCliPath(settings, "claude"), "/local/claude");
assert.ok(!JSON.stringify(settings).includes("/local/"));
migrateMachineCliPaths(settings, mac);
assert.deepStrictEqual(settings.segmentAiLegacyCliCandidates, shared.segmentAiLegacyCliCandidates);

const reloaded = migrateMachineCliPaths(clone(settings), mac);
assert.strictEqual(getMachineCliPath(reloaded, "codex"), "/local/codex");
assert.strictEqual(getMachineCliPath(reloaded, "claude"), "/local/claude");
const synced = migrateMachineCliPaths(clone(settings), otherMac);
assert.strictEqual(getMachineCliPath(synced, "codex"), "", "the same OS and same synced vault must not share a path");
assert.deepStrictEqual(legacyCliPathCandidates(synced, "codex"), ["/opt/homebrew/bin/codex", "/bin/codex"]);
const pc = migrateMachineCliPaths(clone(settings), windows);
assert.deepStrictEqual(legacyCliPathCandidates(pc, "codex"), ["C:\\Tools\\codex.cmd"]);
assert.strictEqual(getMachineCliPath(pc, "codex"), "");
setMachineCliPath(pc, "codex", "C:\\Tools\\codex.cmd");
assert.strictEqual(getMachineCliPath(reloaded, "codex"), "/local/codex");
setMachineCliPath(reloaded, "codex", "");
const cleared = migrateMachineCliPaths(clone(settings), mac);
assert.strictEqual(getMachineCliPath(cleared, "codex"), "", "clearing must not fall back to synced paths");
assert.strictEqual(getMachineCliPath(cleared, "claude"), "/local/claude");
assert.strictEqual(getMachineCliPath(pc, "codex"), "C:\\Tools\\codex.cmd");

const candidatesFor = (candidate, platform) => {
  const legacy = migrateMachineCliPaths({ segmentAiCodexPath: candidate }, { platform });
  assert.strictEqual(getMachineCliPath(legacy, "codex"), "");
  return legacyCliPathCandidates(legacy, "codex");
};
for (const candidate of ["%APPDATA%\\npm\\codex.cmd", "\"C:\\Program Files\\Codex\\codex.exe\"", "'C:/Tools/codex.cmd'", "\\\\nas\\tools\\codex.cmd", "//nas/tools/codex.cmd", "~\\bin\\codex.cmd"]) {
  assert.deepStrictEqual(candidatesFor(candidate, "darwin"), []);
  assert.deepStrictEqual(candidatesFor(candidate, "linux"), []);
  assert.deepStrictEqual(candidatesFor(candidate, "win32"), [candidate]);
}
for (const candidate of ["/usr/local/bin/codex", "\"/opt/Codex App/codex\""]) {
  assert.deepStrictEqual(candidatesFor(candidate, "darwin"), [candidate]);
  assert.deepStrictEqual(candidatesFor(candidate, "linux"), [candidate]);
  assert.deepStrictEqual(candidatesFor(candidate, "win32"), []);
}
for (const platform of ["darwin", "linux", "win32"]) {
  assert.deepStrictEqual(candidatesFor("~/bin/codex", platform), ["~/bin/codex"]);
  for (const candidate of ["codex", "./codex", "C:codex.exe", "\\codex.exe", "\"/unclosed", "~/", "", "/bin/\0bad", "/bin/\nbad"]) {
    assert.deepStrictEqual(candidatesFor(candidate, platform), []);
  }
}
for (const malformed of [null, [], "bad", 7, {}, { host: { codex: {}, claude: 42 }, other: [] }]) {
  const legacy = { segmentAiCliPathsByMachine: malformed, segmentAiCodexPath: "/legacy/codex" };
  migrateMachineCliPaths(legacy, { platform: "linux" });
  assert.strictEqual(getMachineCliPath(legacy, "codex"), "");
  assert.deepStrictEqual(legacyCliPathCandidates(legacy, "codex"), ["/legacy/codex"]);
  assert.deepStrictEqual(legacyCliPathCandidates(legacy, "claude"), []);
}

for (const app of [undefined, {}, makeApp("bad"), {
  loadLocalStorage() { throw new Error("unreadable"); },
  saveLocalStorage() { assert.fail("do not overwrite unreadable storage"); },
}]) {
  const temp = migrateMachineCliPaths({}, { app });
  assert.strictEqual(hasLocalCliStorage(temp), false);
  setMachineCliPath(temp, "codex", "/temporary/codex");
  migrateMachineCliPaths(temp, { app });
  assert.strictEqual(getMachineCliPath(temp, "codex"), "/temporary/codex");
  assert.strictEqual(getMachineCliPath(clone(temp), "codex"), "", "temporary paths never leave this session");
  assert.deepStrictEqual(temp, {});
}
const broken = makeApp({ codex: "/confirmed/codex" });
broken.saveLocalStorage = () => { throw new Error("quota exceeded"); };
const valid = migrateMachineCliPaths({}, { app: broken });
assert.throws(() => setMachineCliPath(valid, "codex", "/bad/codex"), /无法在本机保存 CLI 路径/);
assert.strictEqual(getMachineCliPath(valid, "codex"), "/confirmed/codex");
assert.deepStrictEqual(valid, {});
