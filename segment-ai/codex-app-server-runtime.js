const { spawn } = require("child_process");
const path = require("path");
const { discoverCli, buildCliInvocation } = require("./cli-discovery");
const {
  AppServerProtocolError,
  JsonLineRpcClient,
} = require("./json-line-rpc");
const {
  buildDisabledMcpServerConfig,
  normalizeServerNames,
} = require("./mcp-capability-registry");

const READ_ONLY_SANDBOX_POLICY = Object.freeze({
  type: "readOnly",
  networkAccess: false,
});

const DISABLED_FEATURES = Object.freeze([
  "apps",
  "plugins",
  "multi_agent",
  "standalone_web_search",
  "browser_use",
  "in_app_browser",
  "computer_use",
]);

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_CATALOG_PAGES = 100;

class CodexRuntimeError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CodexRuntimeError";
    this.code = code;
    Object.assign(this, details);
  }
}

class CodexAppServerRuntime {
  constructor({
    vaultRoot,
    pluginVersion = "0.0.0",
    cliPath = "",
    defaultModel = "",
    defaultReasoningEffort = "",
    spawnProcess = spawn,
    requestTimeoutMs = 30000,
    turnTimeoutMs = 10 * 60 * 1000,
    maxMessageBytes = MAX_OUTPUT_BYTES,
    maxTurnOutputBytes = MAX_OUTPUT_BYTES,
    maxEarlyTurnEvents = 1000,
    maxEarlyTurnEventBytes = MAX_OUTPUT_BYTES,
    ephemeralThreads = false,
    environment = process.env,
    discoverCli: discoverCliProcess = discoverCli,
  } = {}) {
    if (!path.isAbsolute(String(vaultRoot || ""))) {
      throw new TypeError("CodexAppServerRuntime requires an absolute vaultRoot.");
    }
    this.vaultRoot = path.resolve(vaultRoot);
    this.pluginVersion = String(pluginVersion || "0.0.0");
    this.configuredCliPath = String(cliPath || "").trim();
    this.defaultModel = String(defaultModel || "").trim();
    this.defaultReasoningEffort = String(defaultReasoningEffort || "").trim();
    this.spawnProcess = spawnProcess;
    this.requestTimeoutMs = requestTimeoutMs;
    this.turnTimeoutMs = turnTimeoutMs;
    for (const [name, limit] of Object.entries({ maxMessageBytes, maxTurnOutputBytes, maxEarlyTurnEvents, maxEarlyTurnEventBytes })) {
      if (!Number.isSafeInteger(limit) || limit <= 0) throw new TypeError(`${name} must be a positive integer.`);
      this[name] = limit;
    }
    this.ephemeralThreads = ephemeralThreads === true;
    this.environment = environment;
    this.discoverCli = discoverCliProcess;
    this.childProcess = null;
    this.client = null;
    this.startupPromise = null;
    this.closed = false;
    this.activeTurns = new Map();
    this.earlyTurnEvents = new Map();
    this.pendingTurnStarts = new Map();
    this.earlyTurnEventCount = 0;
    this.earlyTurnEventBytes = 0;
    this.skillChangeListeners = new Set();
    this.threadPreparationQueue = Promise.resolve();
    this.globalMcpServerNames = [];
    this.externalCapabilityError = null;
    this.diagnostics = {
      cliPath: null,
      userAgent: null,
      platform: null,
      initialized: false,
      authenticated: false,
      disallowedCapabilitiesIsolated: false,
      webSearchMode: "live",
      lastErrorCode: null,
    };
  }

  async ensureServer() {
    if (this.closed) throw new CodexRuntimeError("RuntimeClosed", "本地 Agent 已关闭。");
    if (this.startupPromise) {
      return this.startupPromise;
    }
    if (
      this.client
      && !this.client.closed
      && this.diagnostics.initialized
      && this.diagnostics.authenticated
    ) {
      return;
    }
    this.startupPromise = this.startServer();
    try {
      await this.startupPromise;
    } finally {
      this.startupPromise = null;
    }
  }

  async startServer() {
    let installation;
    try {
      installation = await this.discoverCli("codex", {
        configuredPath: this.configuredCliPath,
        environment: this.environment,
        readVersion: false,
      });
    } catch (error) {
      throw this.rememberError(new CodexRuntimeError(
        "CodexNotFound", error.message, { cause: error }
      ));
    }
    if (this.closed) {
      throw new CodexRuntimeError("TurnInterrupted", "CLI 检测期间任务已取消。");
    }
    this.diagnostics.cliPath = installation.path;
    this.diagnostics.cliVersion = installation.version;
    this.diagnostics.cliSource = installation.source;
    const invocation = buildCliInvocation(installation, buildAppServerArgs());
    let childProcess;
    try {
      childProcess = this.spawnProcess(invocation.command, invocation.args, {
        cwd: this.vaultRoot,
        env: installation.environment,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: false,
      });
    } catch (error) {
      throw this.rememberError(new CodexRuntimeError(
        "CodexNotFound",
        "无法启动本地 Codex，请检查“AI 功能”设置中的 CLI 路径。",
        { cause: error }
      ));
    }
    this.childProcess = childProcess;
    this.client = new JsonLineRpcClient(childProcess, {
      requestTimeoutMs: this.requestTimeoutMs,
      maxMessageBytes: this.maxMessageBytes,
    });
    this.client.on("notification", (message) => this.handleNotification(message));
    this.client.on("serverRequest", (message) => this.handleServerRequest(message));
    this.client.on("protocolError", (error) => {
      this.diagnostics.lastErrorCode = error.code;
    });
    this.client.on("exit", (error) => this.handleRuntimeExit(error));

    try {
      const initialize = await this.client.request("initialize", {
        clientInfo: {
          name: "lacan-translation-helper",
          title: "Lacan AI",
          version: this.pluginVersion,
        },
        capabilities: {
          experimentalApi: true,
          mcpServerOpenaiFormElicitation: false,
          requestAttestation: false,
        },
      });
      validateInitializeResponse(initialize);
      this.diagnostics.userAgent = initialize.userAgent;
      this.diagnostics.platform = initialize.platformOs;
      this.diagnostics.initialized = true;
      this.client.notify("initialized", {});

      const account = await this.client.request("account/read", {
        refreshToken: false,
      });
      if (account?.requiresOpenaiAuth && !account.account) {
        throw new CodexRuntimeError(
          "CodexAuthRequired",
          "Codex 尚未登录，请先在终端完成 Codex 登录。"
        );
      }
      this.diagnostics.authenticated = Boolean(account?.account)
        || account?.requiresOpenaiAuth === false;

      await this.refreshMcpServerCatalog();
    } catch (error) {
      const mapped = this.mapProtocolError(error, "AppServerIncompatible");
      this.closeProcess();
      throw this.rememberError(mapped);
    }
  }

  // Reading names does not start servers; these names are used only to disable
  // inherited Codex configuration before creating or resuming a thread.
  async refreshMcpServerCatalog() {
    if (!this.client || this.client.closed) {
      throw new CodexRuntimeError(
        "AppServerIncompatible",
        "Codex App Server 尚未准备好读取 MCP 配置。"
      );
    }
    let response;
    try {
      response = await this.client.request("config/read", {
        cwd: this.vaultRoot,
        includeLayers: false,
      });
    } catch (error) {
      throw this.rememberError(this.mapProtocolError(error, "CapabilityIsolationFailed"));
    }
    const names = extractMcpServerNamesFromConfigRead(response);
    this.globalMcpServerNames = names;
    return [...names];
  }

  async runTurn({
    threadId,
    baseInstructions,
    prompt,
    researchEnabled = true,
    allowSkillRead = false,
    model,
    effort,
    onEvent = () => {},
  } = {}) {
    const normalizedPrompt = String(prompt || "").trim();
    const effectiveModel = String(model || this.defaultModel || "").trim();
    const effectiveReasoningEffort = String(
      effort || this.defaultReasoningEffort || ""
    ).trim();
    if (!normalizedPrompt) {
      throw new CodexRuntimeError("EmptyPrompt", "没有可发送的解读请求。");
    }
    await this.ensureServer();
    this.assertExternalCapabilitiesDisabled();

    const prepared = await this.prepareRestrictedThread({
      threadId: String(threadId || "").trim(),
      baseInstructions,
      model: effectiveModel,
      researchEnabled,
      allowSkillRead,
    });
    this.assertExternalCapabilitiesDisabled();
    const activeThreadId = prepared.thread.id;
    const client = this.client;
    if (this.closed || !client || client.closed) {
      throw this.rememberError(new CodexRuntimeError("AppServerExited", "本地 Agent 已关闭。"));
    }
    this.pendingTurnStarts.set(activeThreadId, (this.pendingTurnStarts.get(activeThreadId) || 0) + 1);
    let response;
    try {
      response = await client.request("turn/start", {
        threadId: activeThreadId,
        input: [{ type: "text", text: normalizedPrompt }],
        approvalPolicy: "never",
        cwd: this.vaultRoot,
        environments: [],
        runtimeWorkspaceRoots: [this.vaultRoot],
        sandboxPolicy: { ...READ_ONLY_SANDBOX_POLICY },
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(effectiveReasoningEffort ? { effort: effectiveReasoningEffort } : {}),
      });
      // Exit can arrive in the same stdout cycle as the start response.
      if (this.closed || client.closed || client !== this.client) {
        throw new CodexRuntimeError("AppServerExited", "本地 Agent 在启动解读时已关闭。");
      }
    } catch (error) {
      this.releasePendingTurnStart(activeThreadId);
      throw this.rememberError(this.mapProtocolError(error, "TurnFailed"));
    }
    const turnId = response?.turn?.id;
    if (typeof turnId !== "string" || !turnId.trim()) {
      this.releasePendingTurnStart(activeThreadId);
      throw this.rememberError(new CodexRuntimeError(
        "AppServerIncompatible",
        "App Server 未返回有效的 turn ID。"
      ));
    }

    const result = new Promise((resolve, reject) => {
      const key = turnEventKey(activeThreadId, turnId);
      const timeout = setTimeout(() => {
        this.handleTurnTimeout(key);
      }, this.turnTimeoutMs);
      const active = {
        key,
        threadId: activeThreadId,
        turnId,
        text: "",
        textBytes: 0,
        onEvent,
        resolve,
        reject,
        timeout,
      };
      this.activeTurns.set(key, active);
      if (this.externalCapabilityError) this.stopTurnWithError(key, this.externalCapabilityError);
      else this.emit(active, { type: "started" });
      this.replayEarlyTurnEvents(activeThreadId, turnId);
    });
    this.releasePendingTurnStart(activeThreadId);
    return result;
  }

  async startThread({ baseInstructions, model, researchEnabled = true, allowSkillRead = false } = {}) {
    try {
      const response = await this.client.request("thread/start", {
        approvalPolicy: "never",
        baseInstructions: String(baseInstructions || ""),
        config: this.restrictedThreadConfig({ researchEnabled, allowSkillRead }),
        cwd: this.vaultRoot,
        dynamicTools: [],
        environments: [],
        ...(this.ephemeralThreads ? { ephemeral: true } : {}),
        runtimeWorkspaceRoots: [this.vaultRoot],
        sandbox: "read-only",
        selectedCapabilityRoots: [],
        ...(model ? { model } : {}),
      });
      validateRestrictedThread(response, this.vaultRoot);
      return response;
    } catch (error) {
      throw this.rememberError(this.mapProtocolError(error, "AppServerIncompatible"));
    }
  }

  async resumeThread(threadId, { baseInstructions, model, researchEnabled = true, allowSkillRead = false } = {}) {
    let response;
    try {
      response = await this.client.request("thread/resume", {
        threadId,
        approvalPolicy: "never",
        baseInstructions: String(baseInstructions || ""),
        config: this.restrictedThreadConfig({ researchEnabled, allowSkillRead }),
        cwd: this.vaultRoot,
        runtimeWorkspaceRoots: [this.vaultRoot],
        sandbox: "read-only",
        ...(model ? { model } : {}),
      });
    } catch (error) {
      throw this.rememberError(new CodexRuntimeError(
        "ThreadUnavailable",
        "旧解读会话无法恢复，可以新建会话重新解读。",
        { cause: error }
      ));
    }
    validateRestrictedThread(response, this.vaultRoot);
    if (response.thread.id !== threadId) {
      throw this.rememberError(new CodexRuntimeError(
        "ThreadUnavailable", "Codex 恢复了不同的会话，已停止请求，请新建解读。"
      ));
    }
    return response;
  }

  async restoreThread({ threadId, baseInstructions, model, researchEnabled = true, allowSkillRead = false } = {}) {
    await this.ensureServer();
    const response = await this.prepareRestrictedThread({
      threadId,
      baseInstructions,
      model,
      researchEnabled,
      allowSkillRead,
    });
    return {
      threadId: response.thread.id,
      text: extractLatestAgentText(response.thread),
      status: extractLatestTurnStatus(response.thread),
      thread: response.thread,
    };
  }

  prepareRestrictedThread({ threadId, baseInstructions, model, researchEnabled = true, allowSkillRead = false } = {}) {
    const prepareThread = async () => {
      await this.refreshMcpServerCatalog();
      this.assertExternalCapabilitiesDisabled();
      const response = String(threadId || "").trim()
        ? await this.resumeThread(String(threadId).trim(), {
            baseInstructions,
            model,
            researchEnabled,
            allowSkillRead,
          })
        : await this.startThread({ baseInstructions, model, researchEnabled, allowSkillRead });
      this.assertExternalCapabilitiesDisabled();
      await this.assertAppsIsolated(response.thread.id);
      this.assertExternalCapabilitiesDisabled();
      this.diagnostics.disallowedCapabilitiesIsolated = true;
      return response;
    };
    const prepare = this.threadPreparationQueue.then(prepareThread, prepareThread);
    this.threadPreparationQueue = prepare.catch(() => {});
    return prepare;
  }

  restrictedThreadConfig({ researchEnabled = true, allowSkillRead = false } = {}) {
    // Workspace conversations may read discovered skill instructions even when
    // research is off. This does not grant writes or enable network/MCP tools.
    return {
      apps: {
        _default: {
          enabled: false,
          destructive_enabled: false,
          open_world_enabled: false,
        },
      },
      features: DISABLED_FEATURES.reduce((result, feature) => {
        result[feature] = false;
        return result;
      }, researchEnabled || allowSkillRead ? {} : { shell_tool: false }),
      mcp_servers: buildDisabledMcpServerConfig(this.globalMcpServerNames),
      web_search: researchEnabled ? "live" : "disabled",
    };
  }

  async *catalogPages(method, params) {
    const seenCursors = new Set();
    let cursor = null;
    do {
      const response = await this.client.request(method, {
        ...params, ...(cursor ? { cursor } : {}), limit: 100,
      });
      if (!Array.isArray(response?.data) || (response.nextCursor != null && typeof response.nextCursor !== "string")) {
        throw new CodexRuntimeError("AppServerIncompatible", `Codex App Server 返回了无效的 ${method} 列表。`);
      }
      yield response.data;
      cursor = response.nextCursor?.trim();
      if (cursor && (seenCursors.has(cursor) || seenCursors.size + 1 >= MAX_CATALOG_PAGES)) {
        throw new CodexRuntimeError("AppServerIncompatible", `Codex App Server 的 ${method} 分页游标重复或页数超限。`);
      }
      if (cursor) seenCursors.add(cursor);
    } while (cursor);
  }

  async listModels() {
    await this.ensureServer();
    const rawModels = [];
    try {
      for await (const models of this.catalogPages("model/list", { includeHidden: false })) {
        rawModels.push(...models);
      }
      return normalizeCodexModelCatalog(rawModels);
    } catch (error) {
      throw this.rememberError(this.mapProtocolError(error, "ModelDiscoveryFailed"));
    }
  }

  async listSkills({ forceReload = false } = {}) {
    await this.ensureServer();
    try {
      const response = await this.client.request("skills/list", {
        cwds: [this.vaultRoot],
        ...(forceReload ? { forceReload: true } : {}),
      });
      const groups = Array.isArray(response?.data)
        ? response.data
        : Array.isArray(response?.skills)
          ? [{ cwd: this.vaultRoot, skills: response.skills }]
          : [];
      if (groups.length === 0 && !Array.isArray(response?.data)) {
        throw new CodexRuntimeError(
          "AppServerIncompatible",
          "Codex App Server 没有返回有效的 Skill 清单。"
        );
      }
      const projectGroups = groups.filter((group) => (
        typeof group?.cwd === "string"
        && path.resolve(group.cwd) === this.vaultRoot
      ));
      if (groups.length > 0 && projectGroups.length === 0) {
        throw new CodexRuntimeError(
          "AppServerIncompatible",
          "Codex App Server 没有返回当前项目目录的 Skill 清单。"
        );
      }
      return projectGroups.flatMap((group) => (
        Array.isArray(group?.skills) ? group.skills : []
      )).map((skill) => ({
        ...skill,
        name: String(skill?.name || "").trim(),
        description: String(skill?.description || "").trim(),
        path: String(skill?.path || "").trim(),
        scope: String(skill?.scope || "").trim(),
        enabled: skill?.enabled !== false,
      })).filter((skill) => skill.name && skill.path && skill.scope);
    } catch (error) {
      throw this.rememberError(this.mapProtocolError(error, "SkillDiscoveryFailed"));
    }
  }

  onSkillsChanged(listener) {
    if (typeof listener !== "function") {
      return () => {};
    }
    this.skillChangeListeners.add(listener);
    return () => this.skillChangeListeners.delete(listener);
  }

  assertExternalCapabilitiesDisabled() {
    if (this.externalCapabilityError) throw this.externalCapabilityError;
  }

  async assertAppsIsolated(threadId) {
    let hasPage = false;
    try {
      for await (const apps of this.catalogPages("app/list", { threadId, forceRefetch: false })) {
        hasPage = true;
        const exposedApps = apps.filter((app) => app?.isEnabled !== false && app?.isAccessible !== false);
        if (exposedApps.length > 0) {
          throw new CodexRuntimeError(
            "ExternalToolsAvailable",
            "无法确认本次解读已隔离 Apps，因此没有启动 Agent 回合。",
            { exposedAppIds: exposedApps.map((app) => app?.id).filter(Boolean) }
          );
        }
      }
    } catch (error) {
      // Preserve legacy method-not-found handling, but never ignore a partial catalog.
      if (!hasPage && error instanceof AppServerProtocolError && error.rpcCode === -32601) return;
      throw this.rememberError(this.mapProtocolError(error, "AppServerIncompatible"));
    }
  }

  handleNotification(message) {
    const method = message?.method;
    const params = message?.params || {};
    if (method === "skills/changed") {
      for (const listener of this.skillChangeListeners) {
        try {
          listener(params);
        } catch (_error) {
          // Catalog invalidation must not interrupt App Server event routing.
        }
      }
      return;
    }
    if (method === "mcpServer/startupStatus/updated") {
      // No server is permitted, including names unknown at config/read time.
      // A startup notification is an isolation violation, never a readiness check.
      const threadId = String(params.threadId || "").trim();
      const error = new CodexRuntimeError(
        "ExternalToolsAvailable",
        "本地 Agent 尝试启动已禁用的外部工具，本次解读已停止。"
      );
      this.externalCapabilityError = this.rememberError(error);
      this.diagnostics.disallowedCapabilitiesIsolated = false;
      for (const [key, active] of this.activeTurns.entries()) {
        if (!threadId || active.threadId === threadId) {
          this.stopTurnWithError(key, error);
        }
      }
      return;
    }
    if (
      method !== "item/agentMessage/delta"
      && method !== "item/completed"
      && method !== "turn/completed"
      && method !== "error"
    ) {
      return;
    }
    const threadId = params.threadId;
    const turnId = params.turnId || params.turn?.id;
    const key = threadId && turnId ? turnEventKey(threadId, turnId) : "";
    const active = key ? this.activeTurns.get(key) : null;
    if (active) {
      this.applyTurnEvent(message, active);
      return;
    }
    if (threadId && turnId && this.pendingTurnStarts.has(threadId)) {
      const key = turnEventKey(threadId, turnId);
      const bytes = Buffer.byteLength(JSON.stringify(message), "utf8");
      if (this.earlyTurnEventCount >= this.maxEarlyTurnEvents
        || this.earlyTurnEventBytes + bytes > this.maxEarlyTurnEventBytes) {
        const error = new CodexRuntimeError("EarlyTurnEventLimit", "本地 Agent 在启动回合前返回了过多事件，已停止连接。");
        this.closeProcess(error);
        this.handleRuntimeExit(error);
        return;
      }
      const buffered = this.earlyTurnEvents.get(key) || { threadId, messages: [], bytes: 0 };
      buffered.messages.push(message);
      buffered.bytes += bytes;
      this.earlyTurnEventCount += 1;
      this.earlyTurnEventBytes += bytes;
      this.earlyTurnEvents.set(key, buffered);
    }
  }

  replayEarlyTurnEvents(threadId, turnId) {
    const key = turnEventKey(threadId, turnId);
    const buffered = this.takeEarlyTurnEvents(key);
    for (const message of buffered) {
      const active = this.activeTurns.get(key);
      if (!active) {
        break;
      }
      this.applyTurnEvent(message, active);
    }
  }

  takeEarlyTurnEvents(key) {
    const buffered = this.earlyTurnEvents.get(key);
    if (!buffered) return [];
    this.earlyTurnEvents.delete(key);
    this.earlyTurnEventCount -= buffered.messages.length;
    this.earlyTurnEventBytes -= buffered.bytes;
    return buffered.messages;
  }

  releasePendingTurnStart(threadId) {
    const remaining = (this.pendingTurnStarts.get(threadId) || 0) - 1;
    if (remaining > 0) {
      this.pendingTurnStarts.set(threadId, remaining);
      return;
    }
    this.pendingTurnStarts.delete(threadId);
    for (const [key, buffered] of this.earlyTurnEvents) {
      if (buffered.threadId === threadId) this.takeEarlyTurnEvents(key);
    }
  }

  clearEarlyTurnEvents() {
    this.earlyTurnEvents.clear();
    this.pendingTurnStarts.clear();
    this.earlyTurnEventCount = 0;
    this.earlyTurnEventBytes = 0;
  }

  emit(active, event) {
    // Closing a view must not prevent settlement or disrupt other conversations.
    try { active.onEvent({ threadId: active.threadId, turnId: active.turnId, ...event }); }
    catch { this.diagnostics.eventCallbackFailed = true; }
  }

  applyTurnEvent(message, active) {
    if (!active) {
      return;
    }
    if (active.stopError) {
      if (message.method === "turn/completed"
        || (message.method === "error" && message.params?.willRetry === false)) {
        this.finishTurnWithError(active.key, active.stopError);
      }
      return;
    }
    if (message.method === "item/agentMessage/delta") {
      const delta = String(message.params?.delta || "");
      const bytes = Buffer.byteLength(delta, "utf8");
      if (active.textBytes + bytes > this.maxTurnOutputBytes) {
        this.stopTurnWithError(active.key, new CodexRuntimeError("CliOutputLimit", "CLI 回答过大，已停止本次解读。"));
        return;
      }
      active.textBytes += bytes;
      active.text += delta;
      this.emit(active, {
        type: "delta",
        delta,
        text: active.text,
      });
      return;
    }
    if (
      message.method === "item/completed"
      && message.params?.item?.type === "agentMessage"
    ) {
      const completedText = String(message.params.item.text || "");
      const bytes = Buffer.byteLength(completedText, "utf8");
      if (bytes > this.maxTurnOutputBytes) {
        this.stopTurnWithError(active.key, new CodexRuntimeError("CliOutputLimit", "CLI 回答过大，已停止本次解读。"));
        return;
      }
      if (completedText && completedText !== active.text) {
        const delta = completedText.startsWith(active.text)
          ? completedText.slice(active.text.length)
          : completedText;
        active.text = completedText;
        active.textBytes = bytes;
        this.emit(active, {
          type: "delta",
          delta,
          text: active.text,
        });
      }
      return;
    }
    if (message.method === "error" && message.params?.willRetry === false) {
      this.finishTurnWithError(active.key, new CodexRuntimeError(
        mapCodexErrorCode(message.params),
        safeTurnErrorMessage(message.params)
      ));
      return;
    }
    if (message.method === "turn/completed") {
      const status = String(message.params?.turn?.status || "failed");
      if (status === "failed") {
        this.finishTurnWithError(active.key, new CodexRuntimeError(
          mapCodexErrorCode(message.params?.turn?.error),
          safeTurnErrorMessage(message.params?.turn?.error)
        ));
        return;
      }
      if (status === "completed" && !active.text.trim()) {
        this.finishTurnWithError(active.key, new CodexRuntimeError(
          "EmptyAgentResponse",
          "本地 Agent 已结束，但没有返回可显示的解读，请重新解读。"
        ));
        return;
      }
      clearTimeout(active.timeout);
      this.activeTurns.delete(active.key);
      this.emit(active, {
        type: "completed",
        status,
        text: active.text,
      });
      active.resolve({
        threadId: active.threadId,
        turnId: active.turnId,
        text: active.text,
        status,
      });
    }
  }

  handleServerRequest(message) {
    if (this.activeTurns.size === 0) {
      return;
    }
    const params = message?.params || {};
    const threadId = params.threadId;
    const turnId = params.turnId || params.turn?.id;
    const key = threadId && turnId ? turnEventKey(threadId, turnId) : "";
    const error = new CodexRuntimeError(
      "ApprovalRequested",
      "本地 Agent 请求了未授权操作，本次解读已停止。",
      { method: message?.method }
    );
    if (key && this.activeTurns.has(key)) {
      this.finishTurnWithError(key, error);
      return;
    }
    for (const activeKey of [...this.activeTurns.keys()]) {
      this.finishTurnWithError(activeKey, error);
    }
  }

  handleRuntimeExit(error) {
    this.clearEarlyTurnEvents();
    const exitError = this.mapProtocolError(error, "AppServerExited");
    for (const key of [...this.activeTurns.keys()]) {
      this.finishTurnWithError(key, this.activeTurns.get(key)?.stopError || exitError);
    }
    this.client = null;
    this.childProcess = null;
    this.diagnostics.initialized = false;
    this.diagnostics.authenticated = false;
    this.diagnostics.disallowedCapabilitiesIsolated = false;
  }

  handleTurnTimeout(key) {
    this.stopTurnWithError(key, new CodexRuntimeError(
      "TurnTimeout",
      "本地 Agent 生成超时，已停止本次解读，可重试该分段。"
    ));
  }

  stopTurnWithError(key, error) {
    const active = this.activeTurns.get(key);
    if (!active || active.stopError) {
      return;
    }
    active.stopError = error;
    clearTimeout(active.timeout);
    // An interrupt ACK only accepts the request. Keep tracking the turn until
    // its terminal event, and close the runtime if stopping cannot be confirmed.
    active.timeout = setTimeout(() => this.closeAfterTurnStop(key), this.requestTimeoutMs);
    if (!this.client || this.client.closed) {
      this.closeAfterTurnStop(key);
      return;
    }
    void this.client.request("turn/interrupt", {
      threadId: active.threadId,
      turnId: active.turnId,
    }).catch(() => this.closeAfterTurnStop(key));
  }

  closeAfterTurnStop(key) {
    const active = this.activeTurns.get(key);
    if (!active?.stopError) {
      return;
    }
    this.finishTurnWithError(key, active.stopError);
    this.closeProcess();
    this.handleRuntimeExit(new CodexRuntimeError(
      "AppServerExited",
      "无法确认任务已停止，本地 Agent 已关闭，请重试。"
    ));
  }

  finishTurnWithError(key, error) {
    const active = this.activeTurns.get(key);
    if (!active) {
      return;
    }
    clearTimeout(active.timeout);
    this.activeTurns.delete(key);
    this.rememberError(error);
    this.emit(active, {
      type: "failed",
      code: error.code,
      message: error.message,
      text: active.text,
    });
    active.reject(error);
  }

  async interrupt(target) {
    let active;
    const threadId = String(target?.threadId || "").trim();
    const turnId = String(target?.turnId || "").trim();
    if (threadId && turnId) {
      active = this.activeTurns.get(turnEventKey(threadId, turnId));
    } else if (target === undefined && this.activeTurns.size === 1) {
      active = this.activeTurns.values().next().value;
    }
    if (!active || !this.client) {
      return false;
    }
    await this.client.request("turn/interrupt", {
      threadId: active.threadId,
      turnId: active.turnId,
    });
    return true;
  }

  async shutdown() {
    this.closed = true;
    if (this.activeTurns.size > 0 && this.client && !this.client.closed) {
      await Promise.allSettled(
        [...this.activeTurns.values()].map((active) => this.interrupt({
          threadId: active.threadId,
          turnId: active.turnId,
        }))
      );
    }
    for (const key of [...this.activeTurns.keys()]) {
      this.finishTurnWithError(key, new CodexRuntimeError(
        "TurnInterrupted",
        "本地 Agent 已随插件关闭而停止。"
      ));
    }
    this.closeProcess();
  }

  closeProcess(error) {
    this.clearEarlyTurnEvents();
    if (this.client) {
      this.client.close(error);
    } else if (this.childProcess && typeof this.childProcess.kill === "function") {
      this.childProcess.kill();
    }
    this.client = null;
    this.childProcess = null;
    this.diagnostics.initialized = false;
    this.diagnostics.disallowedCapabilitiesIsolated = false;
  }

  getDiagnostics() {
    return {
      ...this.diagnostics,
      activeTurnCount: this.activeTurns.size,
    };
  }

  rememberError(error) {
    this.diagnostics.lastErrorCode = error?.code || "Unknown";
    return error;
  }

  mapProtocolError(error, fallbackCode) {
    if (error instanceof CodexRuntimeError) {
      return error;
    }
    if (error instanceof AppServerProtocolError) {
      if (error.code === "AppServerOutputLimit" || error.code === "AppServerInputFailed") {
        return new CodexRuntimeError(error.code, error.message, { cause: error });
      }
      if (error.rpcCode === -32601 || error.rpcCode === -32602) {
        return new CodexRuntimeError(
          "AppServerIncompatible",
          "当前 Codex App Server 与插件所需协议不兼容。",
          { cause: error }
        );
      }
      if (/unauthori[sz]ed|not logged in|login/i.test(error.message)) {
        return new CodexRuntimeError(
          "CodexAuthRequired",
          "Codex 尚未登录，请先在终端完成 Codex 登录。",
          { cause: error }
        );
      }
    }
    const fallbackMessages = {
      AppServerExited: "本地 Agent 意外退出，可手动重试。",
      AppServerIncompatible: "本地 Agent 初始化失败，请查看脱敏诊断后重试。",
      CapabilityIsolationFailed: "无法确认本地 Agent 已禁用外部工具。",
      ModelDiscoveryFailed: "无法从本机 Codex 获取模型列表，请检查 CLI 路径和登录状态。",
      SkillDiscoveryFailed: "无法从本机 Codex 获取 Skill 清单，请检查 CLI 路径和登录状态。",
      TurnFailed: "本地 Agent 未能启动本次解读，可重试或复制脱敏诊断。",
    };
    return new CodexRuntimeError(
      fallbackCode,
      fallbackMessages[fallbackCode] || "本地 Agent 操作失败，请查看脱敏诊断后重试。",
      { cause: error }
    );
  }
}

const buildAppServerArgs = () => {
  const args = ["app-server", "--stdio"];
  for (const feature of DISABLED_FEATURES) {
    args.push("--disable", feature);
  }
  args.push(
    "-c",
    'web_search="live"',
    "-c",
    "mcp_servers={}",
    "-c",
    'shell_environment_policy.inherit="none"'
  );
  return args;
};

const validateInitializeResponse = (response) => {
  if (
    !response
    || typeof response.userAgent !== "string"
    || typeof response.platformOs !== "string"
  ) {
    throw new CodexRuntimeError(
      "AppServerIncompatible",
      "当前 Codex App Server 没有返回必要的协议能力。"
    );
  }
};

const validateRestrictedThread = (response, vaultRoot) => {
  const sandbox = response?.sandbox;
  const readOnly = sandbox === "read-only"
    || (sandbox?.type === "readOnly" && (sandbox.networkAccess === undefined || sandbox.networkAccess === false));
  const isVault = (directory) => typeof directory === "string"
    && path.isAbsolute(directory) && path.resolve(directory) === vaultRoot;
  const roots = response?.runtimeWorkspaceRoots ?? [];
  const rootsAreRestricted = Array.isArray(roots)
    && (roots.length === 0 || (roots.length === 1 && isVault(roots[0])));
  if (
    typeof response?.thread?.id !== "string" || !response.thread.id.trim()
    || response.approvalPolicy !== "never"
    || !readOnly
    || !isVault(response.cwd)
    || !rootsAreRestricted
  ) {
    throw new CodexRuntimeError(
      "ReadOnlyBoundaryRejected",
      "App Server 未确认只读 Vault 边界，因此没有启动解读。"
    );
  }
};

const normalizeCodexModelCatalog = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }
  const models = [];
  const seen = new Set();
  for (const item of value) {
    if (!item || typeof item !== "object" || item.hidden === true) {
      continue;
    }
    const model = String(item.model || item.id || "").trim();
    if (!model || seen.has(model)) {
      continue;
    }
    seen.add(model);
    const supportedReasoningEfforts = Array.isArray(item.supportedReasoningEfforts)
      ? item.supportedReasoningEfforts
          .map((effort) => ({
            value: String(
              effort?.reasoningEffort || effort?.value || ""
            ).trim(),
            description: String(effort?.description || "").trim(),
          }))
          .filter((effort) => effort.value)
      : [];
    models.push({
      model,
      displayName: String(item.displayName || model).trim() || model,
      description: String(item.description || "").trim(),
      isDefault: item.isDefault === true,
      supportedReasoningEfforts,
      defaultReasoningEffort: String(item.defaultReasoningEffort || "").trim(),
    });
  }
  return models;
};

const resolveCodexReasoningProfile = (catalog, selectedModel = "") => {
  const models = normalizeCodexModelCatalog(catalog);
  const modelId = String(selectedModel || "").trim();
  const model = modelId
    ? models.find((entry) => entry.model === modelId)
    : models.find((entry) => entry.isDefault);
  if (!model) {
    return null;
  }
  return {
    model: model.model,
    defaultReasoningEffort: model.defaultReasoningEffort,
    supportedReasoningEfforts: model.supportedReasoningEfforts.map(
      (effort) => ({ ...effort })
    ),
  };
};

const coerceCodexReasoningEffort = (
  catalog,
  selectedModel,
  reasoningEffort
) => {
  const value = String(reasoningEffort || "").trim();
  if (!value) {
    return "";
  }
  const profile = resolveCodexReasoningProfile(catalog, selectedModel);
  if (!profile) {
    return value;
  }
  return profile.supportedReasoningEfforts.some(
    (effort) => effort.value === value
  )
    ? value
    : "";
};

const extractLatestAgentText = (thread) => {
  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex -= 1) {
    const items = Array.isArray(turns[turnIndex]?.items) ? turns[turnIndex].items : [];
    for (let itemIndex = items.length - 1; itemIndex >= 0; itemIndex -= 1) {
      const item = items[itemIndex];
      if (item?.type === "agentMessage" && typeof item.text === "string") {
        return item.text;
      }
    }
  }
  return "";
};

const extractLatestTurnStatus = (thread) => {
  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  return String(turns.at(-1)?.status || "");
};

const turnEventKey = (threadId, turnId) => `${threadId}::${turnId}`;

const mapCodexErrorCode = (value) => {
  const serialized = JSON.stringify(value || "");
  if (/unauthorized/i.test(serialized)) {
    return "CodexAuthRequired";
  }
  if (/sandbox/i.test(serialized)) {
    return "ReadOnlyBoundaryRejected";
  }
  return "TurnFailed";
};

const safeTurnErrorMessage = (value) => {
  const code = mapCodexErrorCode(value);
  if (code === "CodexAuthRequired") {
    return "Codex 登录已失效，请重新登录后重试。";
  }
  if (code === "ReadOnlyBoundaryRejected") {
    return "只读沙箱拒绝了本次操作；插件不会申请权限提升。";
  }
  return "本地 Agent 未能完成解读，可重试或复制脱敏诊断。";
};

const extractMcpServerNamesFromConfigRead = (response) => {
  if (!response?.config || typeof response.config !== "object") {
    throw new CodexRuntimeError(
      "AppServerIncompatible",
      "Codex App Server 没有返回有效的配置清单。"
    );
  }
  const mcpServers = response.config.mcp_servers;
  if (mcpServers == null) {
    return [];
  }
  if (
    typeof mcpServers !== "object"
    || Array.isArray(mcpServers)
  ) {
    throw new CodexRuntimeError(
      "AppServerIncompatible",
      "Codex App Server 返回的 MCP 配置格式无效。"
    );
  }
  return normalizeServerNames(Object.keys(mcpServers));
};

module.exports = {
  CodexAppServerRuntime,
  CodexRuntimeError,
  DISABLED_FEATURES,
  READ_ONLY_SANDBOX_POLICY,
  buildAppServerArgs,
  coerceCodexReasoningEffort,
  extractMcpServerNamesFromConfigRead,
  extractLatestAgentText,
  normalizeCodexModelCatalog,
  resolveCodexReasoningProfile,
  validateRestrictedThread,
};
