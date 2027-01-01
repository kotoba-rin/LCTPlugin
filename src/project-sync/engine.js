const { localFreudManifest, legacyFreudPath } = require("./freud");
const { isGlossaryCsv, projectGlossaryPath, DEFAULT_PROJECT_ENDPOINT, isProjectId, DEFAULT_FREUD_ENDPOINT, sha256, decodeText, encodeJson, parseJson, validateContentPath, validateUrl, validateLatest, validateManifest, isKnowledgePath } = require("./validation");
const { checkCancelled, fetchBytes, verifyFile, downloadArchive } = require("./downloads");
const { readBytes, digest, readHash, localChangesError, assertUnchanged, compareAndWrite, removeIfPresent, readState, rollbackTransaction, cleanupTransaction, recoverTransaction, prepareTransaction, writeProgress } = require("./transactions");
const { buildCatalog, catalogCache, readCatalogCache, lessonFromCatalog, createAssetIndex, referencedAssets } = require("./catalog");
const { getKnowledgeEntryStatuses } = require("./knowledge-status");
const { INDEX_PATH, readBacklinks } = require("../freud-reading");

const STATE_DIR = ".obsidian/plugins/lacan-translation-helper/project-sync";

const assertImmutableVersion = (state, latest) => {
  if (state.version === latest.version && state.manifest_sha256 && state.manifest_sha256 !== latest.manifest_sha256) {
    throw new Error("同一文库版本的内容发生变化，已停止同步。");
  }
};

// This index belongs to one verified release. Preserve manifest order even
// when selecting a small subset of files in a different order.
const indexRelease = (manifest) => ({
  positions: new Map(manifest.files.map((file, index) => [file.path, index])),
});

class ProjectSyncEngine {
  constructor({ storage, transport, collection = "lacan", project, onProgress,
    endpointUrl = project?.url || (collection === "freud" ? DEFAULT_FREUD_ENDPOINT : DEFAULT_PROJECT_ENDPOINT),
    stateDir = collection === "freud" ? STATE_DIR + "/freud" : collection === "lacan" ? STATE_DIR : STATE_DIR + "/projects/" + collection } = {}) {
    if (!isProjectId(collection) || (project && project.id !== collection)
        || (!["lacan", "freud"].includes(collection) && project?.format !== "paired")) throw new Error("不支持的文库类型。");
    this.project = project;
    this.glossaryPath = projectGlossaryPath(collection, project?.glossaryPath);
    this.collection = collection;
    if (!storage?.read || !storage?.write || !storage?.remove || typeof transport !== "function") throw new Error("文库同步缺少存储或网络适配器。");
    if (typeof stateDir !== "string" || !stateDir || stateDir.startsWith("/") || stateDir.includes("\\") || stateDir.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("无效的同步状态目录。");
    this.endpointUrl = validateUrl(endpointUrl, endpointUrl);
    this.storage = storage;
    this.transport = transport;
    this.stateDir = stateDir;
    this.onProgress = onProgress;
    this.running = false;
  }

  async sync({ signal } = {}) {
    return this.withSyncLock(() => this.runSync(signal));
  }

  recover() {
    return recoverTransaction(this.storage, this.stateDir, (event) => this.onProgress?.(event), this.collection);
  }

  readSyncState() {
    return readState(this.storage, `${this.stateDir}/state.json`, this.collection);
  }

  async cleanupLegacyBaseCache() {
    return this.withSyncLock(async () => {
      await this.recover();
      return this.collection !== "lacan" ? 0 : (await this.storage.removeLegacyBaseCache?.()) ?? 0;
    });
  }

  // A catalog refresh can run without downloading any files. Apply the
  // same immutable-release check before replacing the last offline catalog.
  async storeCatalog({ manifest, latest }, signal, state) {
    checkCancelled(signal);
    assertImmutableVersion(state || await this.readSyncState(), latest);
    checkCancelled(signal);
    await this.storage.write(`${this.stateDir}/catalog.json`, encodeJson(catalogCache(manifest, latest, this.endpointUrl)));
  }

  async getCatalog({ signal } = {}) {
    return this.withSyncLock(async () => {
      const { latest, manifest } = await this.loadRelease(signal);
      const catalog = buildCatalog(manifest, latest, this.project);
      await this.storeCatalog({ manifest, latest }, signal);
      return catalog;
    });
  }

  async readCachedCatalog() {
    const bytes = await readBytes(this.storage, `${this.stateDir}/catalog.json`);
    return bytes === null ? null : readCatalogCache(parseJson(bytes, "本地文库目录"), this.endpointUrl, this.collection, this.project);
  }

  async syncFiles(paths, { signal } = {}) {
    const selected = this.validateScope(paths);
    return this.withSyncLock(() => this.runScopedSync(selected, signal));
  }

  async previewGlossary({ signal } = {}) {
    if (!this.glossaryPath) return null;
    const { manifest } = await this.loadRelease(signal);
    const file = manifest.files.find(item => item.path === this.glossaryPath);
    if (!file?.size) return null;
    return verifyFile(await fetchBytes(this.transport, file.url, { signal, maxBytes: file.size }), file);
  }

  async syncGlossary({ signal } = {}) {
    return this.withSyncLock(async () => {
      const release = await this.loadRelease(signal);
      const catalog = buildCatalog(release.manifest, release.latest, this.project);
      if (!catalog.glossaryPath) throw new Error("当前项目尚未发布术语表。");
      const result = await this.runScopedSync([catalog.glossaryPath], signal, { release, cacheCatalog: true });
      return { catalog, result };
    });
  }

  async getKnowledgeEntryStatuses(catalog, options = {}) {
    if ((catalog.collection ?? "lacan") !== this.collection) throw new Error("知识库目录属于其他文库。");
    return getKnowledgeEntryStatuses(this, catalog, options);
  }

  async syncKnowledgeEntry(path, { signal } = {}) {
    validateContentPath(path, this.collection);
    if (!isKnowledgePath(path)) throw new Error("请选择知识库中的知识卡。");
    return this.withSyncLock(async () => {
      const release = await this.loadRelease(signal);
      const catalog = buildCatalog(release.manifest, release.latest, this.project);
      const entry = catalog.knowledgeEntries.find((item) => item.path === path);
      if (!entry) {
        await this.storeCatalog(release, signal);
        return { version: release.latest.version, catalog, removed: true, path, added: 0, updated: 0, deleted: 0, merged: 0, unchanged: 0,
          conflicts: [], skippedFiles: [], downloadedFiles: 0, usedArchive: false, scopePaths: [] };
      }
      const result = await this.runScopedSync([path], signal, { release, assetSources: [path], strict: true, cacheCatalog: true });
      return { ...result, catalog };
    });
  }

  async syncAllKnowledgeEntries({ signal, getOrderedPaths, onEntry } = {}) {
    return this.withSyncLock(async () => {
      const release = await this.loadRelease(signal);
      const catalog = buildCatalog(release.manifest, release.latest, this.project);
      await this.storeCatalog(release, signal);
      const orderedPaths = await getOrderedPaths?.(catalog) || [];
      const order = new Map(orderedPaths.map((path, index) => [path, index]));
      const entries = [...catalog.knowledgeEntries].sort((a, b) =>
        (order.get(a.path) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.path) ?? Number.MAX_SAFE_INTEGER));
      const summary = { version: release.latest.version, catalog, entryCount: entries.length, completedEntries: 0, skippedEntries: 0,
        added: 0, updated: 0, deleted: 0, merged: 0, unchanged: 0, downloadedFiles: 0, usedArchive: false,
        conflicts: [], skippedFiles: [], scopePaths: [] };
      const releaseIndex = indexRelease(release.manifest);
      const skipped = new Map();
      const scope = new Set();
      // Keep one release and one lock for the whole batch. Each card and its
      // attachments must finish before the next card can start downloading.
      for (const [index, entry] of entries.entries()) {
        checkCancelled(signal);
        await onEntry?.({ entry, index, total: entries.length, catalog });
        checkCancelled(signal);
        const result = await this.runScopedSync([entry.path], signal, { release, releaseIndex, assetSources: [entry.path], strict: true });
        summary.completedEntries += 1;
        if (result.skippedFiles.length) summary.skippedEntries += 1;
        for (const key of ["added", "updated", "deleted", "merged", "unchanged", "downloadedFiles"]) summary[key] += result[key] || 0;
        for (const file of result.skippedFiles) skipped.set(file.path, file);
        if (result.skippedFiles.length) summary.skippedFiles = [...skipped.values()];
        for (const path of result.scopePaths) {
          if (scope.has(path)) continue;
          scope.add(path);
          summary.scopePaths.push(path);
        }
        Object.assign(summary, { conflicts: result.conflicts,
          statePath: result.statePath, conflictReportPath: result.conflictReportPath });
        await onEntry?.({ entry, index, total: entries.length, catalog, result, summary });
      }
      checkCancelled(signal);
      return summary;
    });
  }

  async syncLesson(key, { signal, includeBacklinks = false, currentCatalog } = {}) {
    validateContentPath(key, this.collection);
    return this.withSyncLock(async () => {
      await this.recover();
      // Check the files behind the clicked row before any network request.
      // Only a saved baseline or a live draft can establish an edit offline.
      // The fresh manifest below still controls all downloads and writes.
      const current = currentCatalog && lessonFromCatalog(currentCatalog, key);
      if (current) {
        const state = await this.readSyncState();
        const checks = [];
        for (const path of this.validateScope([current.originalPath, current.translationPath].filter(Boolean))) {
          checkCancelled(signal);
          const local = await this.inspectLocalFile(path, state.files[path]);
          checks.push(local);
          const previous = this.project?.format === "gw" && legacyFreudPath(path);
          if (previous && local.beforeHash === null) {
            const old = await this.inspectLocalFile(previous, state.files[previous]);
            if (old.kind) checks.push(old);
          }
        }
        checkCancelled(signal);
        const modified = checks.filter((file) => file.kind);
        if (modified.length) return this.skippedResult(checks, state, currentCatalog, undefined, modified);
      }
      const release = await this.loadRelease(signal);
      const catalog = buildCatalog(release.manifest, release.latest, this.project);
      const lesson = lessonFromCatalog(catalog, key);
      if (!lesson) throw new Error("这篇文本不在已发布的文库目录中，请先刷新目录。");
      const paths = [lesson.originalPath, lesson.translationPath].filter(Boolean);
      const releaseIndex = indexRelease(release.manifest);
      if (!releaseIndex.positions.has(lesson.translationPath)) throw new Error("原文和译文尚未成对发布，已停止同步。");
      const result = await this.runScopedSync(paths, signal, { release, releaseIndex, assetSources: paths, strict: true, cacheCatalog: true });
      // Keep the index pinned to this release but commit it separately. A
      // locally maintained or unavailable index must never block a text.
      if (includeBacklinks && this.collection === "freud" && !result.skippedFiles.length
          && !signal?.aborted && releaseIndex.positions.has(INDEX_PATH)) {
        try {
          result.backlinksResult = await this.runScopedSync([INDEX_PATH], signal, { release, releaseIndex, strict: true });
        } catch (error) {
          if (error.name !== "AbortError") result.backlinksError = error.message || "拉康引用索引更新失败。";
        }
      }
      return { ...result, catalog };
    });
  }

  async initializeSeminar(slug, { signal } = {}) {
    if (typeof slug !== "string" || !slug || slug.includes("/")) throw new Error("无效的分卷目录。");
    return this.withSyncLock(async () => {
      await this.recover();
      const release = await this.loadRelease(signal);
      const seminar = buildCatalog(release.manifest, release.latest, this.project).seminars.find((entry) => entry.slug === slug);
      if (!seminar?.glossaryPath) throw new Error("本卷尚未发布术语表，已停止初始化。");
      return this.runScopedSync([seminar.glossaryPath], signal, { release });
    });
  }

  validateScope(paths) {
    if (!Array.isArray(paths) || !paths.length || paths.length > 25000) throw new Error("请指定需要同步的文件。");
    return [...new Set(paths.map((path) => {
      if (isGlossaryCsv(path) && path !== this.glossaryPath) throw new Error("请选择当前项目发布的术语表。");
      return validateContentPath(path, this.collection);
    }))];
  }

  async withSyncLock(action) {
    if (this.running) throw new Error("文库同步正在进行，请等待完成。");
    this.running = true;
    try { return await action(); }
    finally { this.running = false; }
  }

  progress(phase, completed = 0, total = 0, path) {
    this.onProgress?.({ phase, completed, total, ...(path ? { path } : {}) });
  }

  async loadRelease(signal) {
    this.progress("checking");
    const latestBytes = await fetchBytes(this.transport, this.endpointUrl, { signal, maxBytes: 256 * 1024 });
    const latest = validateLatest(parseJson(latestBytes, "文库版本接口"), this.endpointUrl);
    const manifestBytes = await fetchBytes(this.transport, latest.manifest_url, { signal, maxBytes: 16 * 1024 * 1024 });
    if (sha256(manifestBytes) !== latest.manifest_sha256) throw new Error("文库文件清单校验失败。");
    const manifest = validateManifest(parseJson(manifestBytes, "文库文件清单"), latest, this.endpointUrl, this.collection);
    if (this.project?.format === "paired") {
      const volumes = new Set(this.project.volumes.map(volume => volume.slug));
      if (manifest.files.some(file => file.path.startsWith("texts/") && !volumes.has(file.path.split("/")[1]))) {
        throw new Error("发布清单含有不属于本项目的分卷。");
      }
    }
    return { latest, manifest: this.project?.format === "gw" ? localFreudManifest(manifest) : manifest };
  }

  async inspectLocalFile(path, baseline) {
    const beforeHash = await readHash(this.storage, path);
    let kind = null;
    if (await this.storage.hasUnsavedChanges?.(path, beforeHash)) kind = "unsaved_changes";
    else if (baseline && beforeHash !== null && beforeHash !== baseline) kind = "local_modified";
    return { path, beforeHash, baseline, kind };
  }

  async planFiles(manifest, state, signal) {
    const plans = [];
    const remotePaths = new Set();
    for (const file of manifest.files) {
      checkCancelled(signal);
      if (isGlossaryCsv(file.path) && (file.path !== this.glossaryPath || !file.size)) continue;
      remotePaths.add(file.path);
      const local = await this.inspectLocalFile(file.path, state.files[file.path]);
      if (!local.kind && !local.baseline && local.beforeHash !== null && local.beforeHash !== file.sha256) {
        local.kind = "existing_local_file";
      }
      const action = local.kind ? "skip" : local.beforeHash === null ? "add"
        : local.beforeHash === file.sha256 ? "adopt" : "update";
      plans.push({ ...local, file, action });
    }
    for (const [path, baseline] of Object.entries(state.files)) {
      // A renamed, withdrawn or temporarily empty table must not erase a local copy.
      if (remotePaths.has(path) || isGlossaryCsv(path)) continue;
      checkCancelled(signal);
      const localHash = await readHash(this.storage, path);
      const dirty = await this.storage.hasUnsavedChanges?.(path, localHash);
      const action = dirty || (localHash !== null && localHash !== baseline) ? "skip" : localHash === null ? "forget" : "delete";
      plans.push({ path, action, kind: dirty ? "unsaved_changes" : "upstream_deleted", beforeHash: localHash, baseline });
    }
    return plans;
  }

  incomingPath(version, file) {
    const versionKey = sha256(Buffer.from(version)).slice(0, 16);
    const pathKey = sha256(Buffer.from(file.path));
    const extension = file.path.match(/\.[a-z0-9]+$/i)?.[0] || ".bin";
    return `${this.stateDir}/incoming/${versionKey}/${pathKey}${extension}`;
  }

  async downloadFiles(plans, latest, manifest, state, signal, { allowArchive = true } = {}) {
    const needed = plans.filter((plan) => plan.file && ["add", "update"].includes(plan.action));
    const missing = [];
    for (const plan of needed) {
      checkCancelled(signal);
      plan.incomingPath = this.incomingPath(latest.version, plan.file);
      if (await readHash(this.storage, plan.incomingPath) === plan.file.sha256) continue;
      const previousConflict = state.conflicts?.find((entry) => entry.path === plan.path && entry.upstreamHash === plan.file.sha256);
      if (state.version && previousConflict) {
        const previousPath = this.incomingPath(previousConflict.upstreamVersion || state.version, plan.file);
        const previousData = previousConflict.incomingPath === previousPath ? await readBytes(this.storage, previousPath) : null;
        if (digest(previousData) === plan.file.sha256) {
          checkCancelled(signal);
          await this.storage.write(plan.incomingPath, previousData);
          continue;
        }
      }
      missing.push(plan);
    }
    const archiveEligible = allowArchive && !manifest.files.some(file => file.publishedPath) && !state.version && latest.archive_url && needed.length === manifest.files.length
      && needed.every((plan) => plan.action === "add") && missing.length === needed.length;
    let contents = null;
    if (archiveEligible) {
      this.progress("downloading", 0, needed.length);
      contents = await downloadArchive(this.transport, latest, manifest.files, signal, this.collection);
    }
    // Verified incoming files survive interrupted or conflicting updates.
    let completed = needed.length - missing.length;
    if (!archiveEligible) this.progress("downloading", completed, needed.length);
    for (const plan of missing) {
      checkCancelled(signal);
      const data = contents ? contents[plan.path]
        : verifyFile(await fetchBytes(this.transport, plan.file.url, { signal, maxBytes: plan.file.size }), plan.file);
      checkCancelled(signal);
      await this.storage.write(plan.incomingPath, data);
      if (contents) delete contents[plan.path];
      completed += 1;
      this.progress("downloading", completed, needed.length, plan.path);
    }
    return { downloadedFiles: archiveEligible ? manifest.files.length : missing.length, usedArchive: Boolean(archiveEligible) };
  }

  skippedFiles(plans, triggers = plans.filter((plan) => plan.action === "skip")) {
    const reasons = new Map(triggers.map((plan) => [plan.path, plan.kind || plan.reason || "changed_during_sync"]));
    const triggerPath = triggers[0]?.path;
    return plans.map((plan) => ({ path: plan.path, reason: reasons.get(plan.path) || "paired_file_modified",
      ...(!reasons.has(plan.path) && triggerPath ? { triggerPath } : {}) }));
  }

  skippedResult(plans, state, latest, downloads = { downloadedFiles: 0, usedArchive: false }, triggers) {
    this.progress("skipped", plans.length, plans.length);
    return { version: latest.version, added: 0, updated: 0, merged: 0, deleted: 0, unchanged: 0,
      localModified: plans.length, conflicts: [...(state.conflicts || [])], skippedFiles: this.skippedFiles(plans, triggers),
      statePath: `${this.stateDir}/state.json`, conflictReportPath: `${this.stateDir}/conflicts.json`,
      ...downloads, scopePaths: plans.map((plan) => plan.path) };
  }

  async guardPlans(plans) {
    for (const plan of plans) {
      if (plan.action === "skip") continue;
      try { await assertUnchanged(this.storage, plan.path, plan.beforeHash); }
      catch (error) {
        if (error.code !== "LOCAL_CHANGES_DETECTED") throw error;
        plan.action = "skip"; plan.kind = error.reason;
      }
    }
  }

  async applySyncPlans(plans, state, latest, signal, downloads, { paired = false } = {}) {
    await this.guardPlans(plans);
    if ((paired && plans.some((plan) => plan.action === "skip")) || plans.every((plan) => plan.action === "skip")) return this.skippedResult(plans, state, latest, downloads);
    const changedPaths = new Set(plans.filter((plan) => plan.action !== "skip").map((plan) => plan.path));
    const preservedConflicts = (state.conflicts || []).filter((entry) => !changedPaths.has(entry.path));
    try {
      const result = await this.applyPlans(plans, state, latest, signal, { preservedConflicts });
      this.progress("complete", plans.length, plans.length);
      return { ...result, ...downloads, scopePaths: plans.map((plan) => plan.path) };
    } catch (error) {
      if (error.code !== "LOCAL_CHANGES_DETECTED") throw error;
      const trigger = { path: error.path, kind: error.reason };
      return this.skippedResult(plans, state, latest, downloads, [trigger]);
    }
  }

  async removeAppliedDownloads(plans, version) {
    for (const plan of plans) {
      if (plan.file && plan.action !== "skip") await removeIfPresent(this.storage, this.incomingPath(version, plan.file));
    }
  }

  async applyPlans(plans, state, latest, signal, { preservedConflicts = [] } = {}) {
    const result = { version: latest.version, added: 0, updated: 0, merged: 0, deleted: 0, unchanged: 0, localModified: 0, conflicts: [...preservedConflicts], skippedFiles: [],
      statePath: `${this.stateDir}/state.json`, conflictReportPath: `${this.stateDir}/conflicts.json` };
    if (state.schema_version === 2 && state.version === latest.version && state.manifest_sha256 === latest.manifest_sha256
      && (state.source_revision ?? null) === (latest.source_revision ?? null) && preservedConflicts.length === (state.conflicts || []).length
      && plans.every((plan) => plan.action === "adopt" && plan.baseline === plan.file.sha256 && !state.local_deletions?.[plan.path])) {
      checkCancelled(signal);
      result.unchanged = plans.length;
      try { await this.removeAppliedDownloads(plans, latest.version); }
      catch { result.cleanupPending = true; }
      return result;
    }
    const journal = await prepareTransaction(this.storage, this.stateDir, plans, state, latest, signal);
    const nextState = { schema_version: 2, collection: this.collection, version: latest.version, source_revision: latest.source_revision || null,
      manifest_sha256: latest.manifest_sha256, files: { ...state.files }, local_deletions: { ...(state.local_deletions || {}) },
      conflicts: [], last_transaction: journal.id, synced_at: new Date().toISOString() };
    const entries = new Map(journal.entries.map((entry) => [entry.path, entry]));
    let attempted = 0;
    try {
      let completed = 0;
      for (const plan of plans) {
        checkCancelled(signal);
        if (entries.has(plan.path)) {
          const entry = entries.get(plan.path);
          const data = Object.hasOwn(plan, "afterBytes") ? plan.afterBytes : plan.file ? await readBytes(this.storage, plan.incomingPath) : null;
          if (digest(data) !== entry.afterHash) throw new Error(`暂存文件校验失败：${plan.path}`);
          if (plan.path === INDEX_PATH && data !== null) readBacklinks(decodeText(data));
          checkCancelled(signal);
          // Persist only the attempted prefix length, not the entire journal.
          await writeProgress(this.storage, this.stateDir, journal, attempted + 1);
          checkCancelled(signal);
          attempted += 1;
          if (!await compareAndWrite(this.storage, plan.path, entry.beforeHash, data)) {
            attempted -= 1;
            throw localChangesError(plan.path,
              await this.storage.hasUnsavedChanges?.(plan.path, entry.beforeHash) ? "unsaved_changes" : "changed_during_sync");
          }
        }
        if (plan.action === "skip") {
          result.skippedFiles.push({ path: plan.path, reason: plan.kind });
          result.localModified += 1;
          completed += 1;
          this.progress("applying", completed, plans.length, plan.path);
          continue;
        }
        delete nextState.local_deletions[plan.path];
        if (plan.action === "resolve") {
          if (plan.file) {
            nextState.files[plan.path] = plan.file.sha256;
            if (plan.afterBytes === null) nextState.local_deletions[plan.path] = plan.file.sha256;
          } else delete nextState.files[plan.path];
          if (plan.afterBytes === null) result.deleted += 1;
          else result.updated += 1;
        } else if (plan.action === "delete" || plan.action === "forget") {
          delete nextState.files[plan.path];
          if (plan.action === "delete") result.deleted += 1;
        } else {
          nextState.files[plan.path] = plan.file.sha256;
          if (plan.action === "add") result.added += 1;
          else if (plan.action === "update") result.updated += 1;
          else result.unchanged += 1;
        }
        completed += 1;
        this.progress("applying", completed, plans.length, plan.path);
      }
      for (const plan of plans) {
        if (plan.action === "skip") continue;
        checkCancelled(signal);
        const entry = entries.get(plan.path);
        await assertUnchanged(this.storage, plan.path, entry ? entry.afterHash : plan.beforeHash);
      }
      nextState.conflicts = result.conflicts;
      checkCancelled(signal);
      await this.storage.write(result.conflictReportPath, encodeJson({ version: latest.version, generated_at: nextState.synced_at, conflicts: result.conflicts }));
      checkCancelled(signal);
      await this.storage.write(result.statePath, encodeJson(nextState));
    } catch (error) {
      // Only the attempted prefix can have modified vault files. A matching
      // file at a later path may have been created independently by the user.
      try {
        if (attempted < journal.entries.length) {
          if (journal.tracksProgress) await writeProgress(this.storage, this.stateDir, journal, attempted);
          else {
            journal.entries[0].skipped = true;
            await this.storage.write(`${this.stateDir}/journal.json`, encodeJson(journal));
          }
        }
      } finally {
        await rollbackTransaction(this.storage, this.stateDir, journal, attempted);
      }
      throw error;
    }
    // The baseline is committed. Cleanup can be retried after a restart and
    // must never roll back successfully committed project changes.
    try {
      await cleanupTransaction(this.storage, this.stateDir, journal);
      await this.removeAppliedDownloads(plans, latest.version);
      if (state.version && state.version !== latest.version) {
        for (const conflict of state.conflicts || []) {
          const plan = plans.find((entry) => entry.path === conflict.path);
          if (plan?.file && plan.action !== "skip" && conflict.upstreamHash === plan.file.sha256) {
            const oldPath = this.incomingPath(state.version, plan.file);
            if (await readHash(this.storage, oldPath) === conflict.upstreamHash) await removeIfPresent(this.storage, oldPath);
          }
        }
      }
    } catch { result.cleanupPending = true; }
    return result;
  }

  async runSync(signal) {
    checkCancelled(signal);
    await this.recover();
    if (this.collection === "lacan") await this.storage.removeLegacyBaseCache?.();
    checkCancelled(signal);
    const state = await this.readSyncState();
    const { latest, manifest } = await this.loadRelease(signal);
    assertImmutableVersion(state, latest);
    const plans = await this.planFiles(manifest, state, signal);
    const downloads = await this.downloadFiles(plans, latest, manifest, state, signal);
    return this.applySyncPlans(plans, state, latest, signal, downloads);
  }

  async runScopedSync(paths, signal, { release, releaseIndex, assetSources = [], strict = false, cacheCatalog = false } = {}) {
    checkCancelled(signal);
    await this.recover();
    if (this.collection === "lacan") await this.storage.removeLegacyBaseCache?.();
    checkCancelled(signal);
    const state = await this.readSyncState();
    const { latest, manifest } = release || await this.loadRelease(signal);
    if (cacheCatalog) await this.storeCatalog({ manifest, latest }, signal, state);
    else assertImmutableVersion(state, latest);
    const selected = new Set(this.validateScope(paths));
    releaseIndex ||= indexRelease(manifest);
    const planScope = (paths) => {
      const positions = [];
      const baselines = {};
      for (const path of paths) {
        const position = releaseIndex.positions.get(path);
        if (isGlossaryCsv(path) && !manifest.files[position]?.size) throw new Error("当前版本未发布此术语表，已保留本地文件。");
        if (position !== undefined) positions.push(position);
        else if (this.collection === "freud" || !state.files[path]) throw new Error(`这个文件不在已发布的文库中：${path}`);
        if (state.files[path]) baselines[path] = state.files[path];
      }
      const files = positions.sort((a, b) => a - b).map((position) => manifest.files[position]);
      return this.planFiles({ files }, { files: baselines }, signal);
    };
    const plans = await planScope(selected);
    if (this.project?.format === "gw") {
      for (const plan of plans) {
        const previous = legacyFreudPath(plan.path);
        if (!previous || plan.beforeHash !== null) continue;
        const old = await this.inspectLocalFile(previous, state.files[previous]);
        if (!old.kind && old.beforeHash && !old.baseline && old.beforeHash !== plan.file?.sha256) old.kind = "existing_local_file";
        if (old.kind) return this.skippedResult([...plans, old], state, latest, undefined, [old]);
      }
    }
    if (strict && plans.some((plan) => plan.action === "skip")) return this.skippedResult(plans, state, latest);
    const downloads = await this.downloadFiles(plans, latest, manifest, state, signal, { allowArchive: false });
    const assets = new Set();
    for (const path of assetSources) {
      checkCancelled(signal);
      const plan = plans.find((entry) => entry.path === path);
      if (!plan?.file || plan.action === "skip") continue;
      const upstream = await readBytes(this.storage, plan.incomingPath || path);
      const upstreamHash = digest(upstream);
      if (plan.incomingPath) {
        if (upstreamHash !== plan.file.sha256) throw new Error(`暂存文件校验失败：${path}`);
      } else {
        const dirty = await this.storage.hasUnsavedChanges?.(path, plan.beforeHash);
        if (dirty || upstreamHash !== plan.beforeHash || upstreamHash !== plan.file.sha256) {
          plan.action = "skip";
          plan.kind = dirty ? "unsaved_changes" : "changed_during_sync";
          continue;
        }
      }
      const text = decodeText(upstream);
      releaseIndex.assets ||= createAssetIndex(manifest.files);
      for (const asset of referencedAssets(text, path, manifest.files, releaseIndex.assets)) if (!selected.has(asset)) assets.add(asset);
    }
    if (strict && plans.some((plan) => plan.action === "skip")) return this.skippedResult(plans, state, latest, downloads);
    if (assets.size) {
      const assetPlans = await planScope(assets);
      if (strict && assetPlans.some((plan) => plan.action === "skip")) return this.skippedResult([...plans, ...assetPlans], state, latest, downloads);
      const assetDownloads = await this.downloadFiles(assetPlans, latest, manifest, state, signal, { allowArchive: false });
      downloads.downloadedFiles += assetDownloads.downloadedFiles;
      plans.push(...assetPlans);
    }
    return this.applySyncPlans(plans, state, latest, signal, downloads, { paired: strict });
  }
}

module.exports = { ProjectSyncEngine, DEFAULT_PROJECT_ENDPOINT, DEFAULT_FREUD_ENDPOINT, sha256, validateContentPath };
