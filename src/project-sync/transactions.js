const { randomBytes } = require("crypto");
const { asBytes, sha256, encodeJson, parseJson, validateContentPath, validateVersion, HASH_RE } = require("./validation");
const { checkCancelled } = require("./downloads");

const readBytes = async (storage, path) => {
  const value = await storage.read(path);
  return value == null ? null : asBytes(value);
};
const digest = (bytes) => bytes == null ? null : sha256(bytes);
const readHash = async (storage, path) => digest(await readBytes(storage, path));
const localChangesError = (path, reason = "changed_during_sync") => Object.assign(new Error("文件已发生变化，识别到用户修改，已跳过同步。"), {
  code: "LOCAL_CHANGES_DETECTED", path, reason,
});
const assertUnchanged = async (storage, path, expectedHash) => {
  if (await storage.hasUnsavedChanges?.(path, expectedHash)) throw localChangesError(path, "unsaved_changes");
  const bytes = await readBytes(storage, path);
  if (digest(bytes) !== expectedHash) throw localChangesError(path);
  return bytes;
};
const backupPathFor = (stateDir, id, path) => `${stateDir}/transactions/${id}/backup/${sha256(Buffer.from(path))}.bin`;
const progressPathFor = (stateDir, id) => `${stateDir}/progress-${id}.json`;
const writeProgress = async (storage, stateDir, journal, count) => {
  if (journal.tracksProgress) await storage.write(progressPathFor(stateDir, journal.id), encodeJson(count));
};
const compareAndWrite = async (storage, path, expectedHash, data) => {
  if (storage.compareAndWrite) return storage.compareAndWrite(path, expectedHash, data);
  if (await readHash(storage, path) !== expectedHash) return false;
  if (data == null) await storage.remove(path);
  else await storage.write(path, data);
  return true;
};
const removeIfPresent = async (storage, path) => {
  // The vault adapter checks existence. Avoid loading entire PDFs or backups
  // into memory again just to discard them.
  try { await storage.remove(path); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
};
const emptyState = (collection = "lacan") => ({ schema_version: 2, collection, version: null, manifest_sha256: null, files: {}, conflicts: [], local_deletions: {} });
const validateState = (state, collection = "lacan") => {
  if (!state || ![1, 2].includes(state.schema_version) || !state.files || Array.isArray(state.files)) throw new Error("同步基线损坏；为保护本地文件，已停止同步。");
  if ((state.collection ?? "lacan") !== collection) throw new Error("同步基线属于其他文库，已停止同步。");
  if (state.version != null) validateVersion(state.version);
  for (const [path, hash] of Object.entries(state.files)) {
    validateContentPath(path, collection);
    if (!HASH_RE.test(hash)) throw new Error("同步基线包含无效校验值，已停止同步。");
  }
  if (state.local_deletions && (typeof state.local_deletions !== "object" || Array.isArray(state.local_deletions))) throw new Error("本地删除记录损坏。");
  for (const [path, hash] of Object.entries(state.local_deletions || {})) {
    validateContentPath(path, collection);
    if (!HASH_RE.test(hash) || hash !== state.files[path]) throw new Error("本地删除基线记录损坏。");
  }
  if (state.conflicts !== undefined && !Array.isArray(state.conflicts)) throw new Error("冲突记录损坏。");
  return state;
};
const readState = async (storage, path, collection) => {
  const data = await readBytes(storage, path);
  return data == null ? emptyState(collection) : validateState(parseJson(data, "本地同步基线"), collection);
};
const validateJournal = (journal, stateDir, collection) => {
  if (journal?.schema_version !== 1 || !Array.isArray(journal.entries) || !/^[a-zA-Z0-9-]+$/.test(journal.id || "")) throw new Error("同步恢复记录损坏，已停止同步。");
  if (journal.phase !== undefined && journal.phase !== "cleanup") throw new Error("同步恢复记录阶段无效。");
  if (journal.tracksProgress !== undefined && typeof journal.tracksProgress !== "boolean") throw new Error("同步恢复进度标记无效。");
  validateState(journal.previous_state, collection);
  for (const entry of journal.entries) {
    validateContentPath(entry.path, collection);
    for (const value of [entry.beforeHash, entry.afterHash]) {
      if (value !== null && !HASH_RE.test(value || "")) throw new Error("同步恢复校验记录损坏。");
    }
    if (entry.backupPath !== backupPathFor(stateDir, journal.id, entry.path)) throw new Error("同步恢复备份路径无效。");
  }
  return journal;
};
const cleanupTransaction = async (storage, stateDir, journal) => {
  for (const entry of journal.entries) {
    if (entry.beforeHash !== null) await removeIfPresent(storage, entry.backupPath);
  }
  if (journal.tracksProgress) await removeIfPresent(storage, progressPathFor(stateDir, journal.id));
  await removeIfPresent(storage, `${stateDir}/journal.json`);
};
const restorePreviousState = async (storage, stateDir, state) => {
  await storage.write(`${stateDir}/state.json`, encodeJson(state));
  await storage.write(`${stateDir}/conflicts.json`, encodeJson({ version: state.version,
    generated_at: state.synced_at || null, conflicts: state.conflicts || [] }));
};
const rollbackTransaction = async (storage, stateDir, journal, attempted = journal.entries.length) => {
  const preserved = new Set();
  const backups = [];
  for (const entry of journal.entries.slice(0, attempted).reverse()) {
    if (entry.skipped) continue;
    const currentHash = await readHash(storage, entry.path);
    if (currentHash === entry.beforeHash) continue;
    const before = entry.beforeHash === null ? null : await readBytes(storage, entry.backupPath);
    const validBackup = digest(before) === entry.beforeHash;
    if (currentHash === entry.afterHash) {
      if (!validBackup) throw new Error(`同步恢复备份损坏：${entry.path}`);
      if (await compareAndWrite(storage, entry.path, entry.afterHash, before)) continue;
    }
    preserved.add(entry.path);
    if (before !== null && validBackup) backups.push(entry);
  }
  await restorePreviousState(storage, stateDir, journal.previous_state);
  if (preserved.size) {
    await storage.write(`${stateDir}/recovery-conflicts.json`, encodeJson({ paths: [...preserved], transaction_id: journal.id,
      backups, recovered_at: new Date().toISOString() }));
  }
  // Mark rollback complete before deleting backups, so a retry only cleans up.
  const cleanup = { ...journal, phase: "cleanup", entries: journal.entries.filter((entry) => !preserved.has(entry.path)) };
  await storage.write(`${stateDir}/journal.json`, encodeJson(cleanup));
  await cleanupTransaction(storage, stateDir, cleanup);
};
const recoverTransaction = async (storage, stateDir, onProgress, collection) => {
  const journalPath = `${stateDir}/journal.json`;
  const data = await readBytes(storage, journalPath);
  if (!data) return;
  const journal = validateJournal(parseJson(data, "同步恢复记录"), stateDir, collection);
  onProgress?.({ phase: "recovering", completed: 0, total: journal.entries.length });
  if (journal.phase === "cleanup") return cleanupTransaction(storage, stateDir, journal);
  let current = null;
  try { current = await readState(storage, `${stateDir}/state.json`, collection); } catch { /* The journal restores an interrupted state write. */ }
  if (current?.last_transaction !== journal.id) {
    let attempted = journal.entries.length;
    if (journal.tracksProgress) {
      const progress = await readBytes(storage, progressPathFor(stateDir, journal.id));
      attempted = progress && parseJson(progress, "同步恢复进度");
      if (!Number.isSafeInteger(attempted) || attempted < 0 || attempted > journal.entries.length) throw new Error("同步恢复进度无效，已停止同步。");
    }
    return rollbackTransaction(storage, stateDir, journal, attempted);
  }
  await cleanupTransaction(storage, stateDir, journal);
};

const prepareTransaction = async (storage, stateDir, plans, state, latest, signal) => {
  const id = `${Date.now()}-${randomBytes(6).toString("hex")}`;
  const entries = plans.filter((plan) => ["add", "update", "resolve", "delete"].includes(plan.action))
    .map((plan) => ({ path: plan.path, beforeHash: plan.beforeHash,
      afterHash: Object.hasOwn(plan, "afterHash") ? plan.afterHash : plan.file?.sha256 || null,
      backupPath: backupPathFor(stateDir, id, plan.path) }));
  const journal = { schema_version: 1, id, version: latest.version, previous_state: state, entries, tracksProgress: entries.length > 1 };
  const journalPath = `${stateDir}/journal.json`;
  const backups = entries.filter((entry) => entry.beforeHash !== null);
  checkCancelled(signal);
  // Until the journal is atomically replaced, a restart must only clean up
  // private backups. No project file has been touched yet.
  const needsCleanup = backups.length > 0 || journal.tracksProgress;
  if (needsCleanup) await storage.write(journalPath, encodeJson({ ...journal, phase: "cleanup", entries: backups }));
  try {
    for (const entry of entries) {
      checkCancelled(signal);
      const before = await assertUnchanged(storage, entry.path, entry.beforeHash);
      if (before !== null) await storage.write(entry.backupPath, before);
    }
    checkCancelled(signal);
    await writeProgress(storage, stateDir, journal, 0);
    await storage.write(journalPath, encodeJson(journal));
  } catch (error) {
    if (needsCleanup) await cleanupTransaction(storage, stateDir, journal);
    throw error;
  }
  return journal;
};

module.exports = { readBytes, digest, readHash, localChangesError, assertUnchanged, backupPathFor, compareAndWrite, removeIfPresent, emptyState, validateState, readState, rollbackTransaction, cleanupTransaction, recoverTransaction, prepareTransaction, writeProgress };
