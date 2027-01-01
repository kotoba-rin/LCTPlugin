const { PROVIDER_DEFINITIONS, normalizeProvider } = require("./provider-settings");

const STORAGE_KEY = "lacan-translation-helper:cli-paths";
const isRecord = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
const pathText = (value) => typeof value === "string" ? value.trim() : "";

// Keep the app and confirmed paths out of data.json, even during provider changes.
// Obsidian scopes its local storage to this device and vault. Older versions
// retain changes only for the lifetime of the current plugin settings.
const sessions = new WeakMap();
const sessionFor = (settings) => {
  if (!isRecord(settings)) throw new TypeError("Machine CLI settings must be an object.");
  if (!sessions.has(settings)) sessions.set(settings, { paths: {}, platform: process.platform });
  return sessions.get(settings);
};

const bindLocalStorage = (session, app) => {
  session.app = app;
  session.persistent = false;
  session.paths = {};
  if (typeof app?.loadLocalStorage !== "function" || typeof app?.saveLocalStorage !== "function") return;
  try {
    const stored = app.loadLocalStorage(STORAGE_KEY);
    if (stored != null && !isRecord(stored)) return;
    for (const { id } of PROVIDER_DEFINITIONS) {
      if (stored && Object.hasOwn(stored, id)) session.paths[id] = pathText(stored[id]);
    }
    session.persistent = true;
  } catch {
    // A failed read must never lead to overwriting unknown saved paths.
    session.paths = {};
  }
};

// Old synced paths cannot be attributed to this device without reading system
// identity. Preserve them for explicit selection on each device, never execution.
const migrateMachineCliPaths = (settings, { app, platform } = {}) => {
  const session = sessionFor(settings);
  if (platform) session.platform = platform;
  if (app !== undefined && session.app !== app) bindLocalStorage(session, app);

  const oldMap = settings.segmentAiCliPathsByMachine;
  const machines = isRecord(oldMap) ? Object.values(oldMap).filter(isRecord) : [];
  const previous = settings.segmentAiLegacyCliCandidates;
  const candidates = {};
  for (const { id, pathSetting } of PROVIDER_DEFINITIONS) {
    const paths = [
      ...(Array.isArray(previous?.[id]) ? previous[id] : []),
      settings[pathSetting],
      ...machines.map((paths) => paths[id]),
    ].map(pathText).filter(Boolean);
    if (paths.length) candidates[id] = [...new Set(paths)];
    delete settings[pathSetting];
  }
  delete settings.segmentAiCliPathsByMachine;
  if (Object.keys(candidates).length) settings.segmentAiLegacyCliCandidates = candidates;
  else delete settings.segmentAiLegacyCliCandidates;
  return settings;
};

const isCompatiblePath = (value, platform) => {
  if (!value || /[\0\r\n]/.test(value)) return false;
  let path = value;
  if (/^["']/.test(path)) {
    if (path.length < 2 || path.at(-1) !== path[0]) return false;
    path = path.slice(1, -1);
  }
  const windowsAbsolute = /^[a-z]:[\\/]/i.test(path) || /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(path);
  return platform === "win32"
    ? windowsAbsolute || /^(?:~|%[^%\\/]+%)[\\/].+/.test(path)
    : !windowsAbsolute && (path.startsWith("/") || /^~\/.+/.test(path));
};

const legacyCliPathCandidates = (settings, provider) => {
  const { platform } = sessionFor(settings);
  const paths = settings.segmentAiLegacyCliCandidates?.[normalizeProvider(provider)];
  return Array.isArray(paths) ? paths.filter((path) => isCompatiblePath(pathText(path), platform)) : [];
};

const hasLocalCliStorage = (settings) => Boolean(sessionFor(settings).persistent);

const getMachineCliPath = (settings, provider) => sessionFor(settings).paths[normalizeProvider(provider)] || "";

const setMachineCliPath = (settings, provider, value) => {
  const session = sessionFor(settings);
  const configuredPath = pathText(value);
  const paths = { ...session.paths, [normalizeProvider(provider)]: configuredPath };
  try {
    if (session.persistent) session.app.saveLocalStorage(STORAGE_KEY, paths);
  } catch (error) {
    throw new Error(`无法在本机保存 CLI 路径。请检查 Obsidian 的本地存储。${error?.message || ""}`);
  }
  session.paths = paths;
  return configuredPath;
};

module.exports = {
  getMachineCliPath, setMachineCliPath, migrateMachineCliPaths, legacyCliPathCandidates, hasLocalCliStorage,
};
