const assert = require("assert");
const fs = require("fs");
const path = require("path");

const pluginDir = path.join(__dirname, "..");
const mainPath = path.join(pluginDir, "main.js");
const sourcePath = path.join(pluginDir, "src", "main.js");
const stylesPath = path.join(pluginDir, "styles.css");

assert.ok(fs.existsSync(sourcePath), "plugin source entry should be kept under src/");

const main = fs.readFileSync(mainPath, "utf8");
assert.doesNotMatch(main, /node-diff3|diff3Merge|semanticBlocks|getConflictComparison\(|resolveConflict\(/,
  "read-only historical reports must not ship the retired merge engine");
assert.doesNotMatch(main, /\.(?:hostname|userInfo|networkInterfaces)\s*\(/, "do not use the device identity for CLI path storage");
assert.doesNotMatch(main, /\.(?:getMarkdownFiles|getAllLoadedFiles)\b/, "look up notes and lessons within their folders");
assert.strictEqual((main.match(/\.vault\.getFiles\(\)/g) || []).length, 1, "only the PDF picker lists the entire vault");
assert.doesNotMatch(main, /clipboard\??\.read(?:Text)?\b/, "never read the system clipboard");
const source = fs.readFileSync(sourcePath, "utf8");
const styles = fs.readFileSync(stylesPath, "utf8");
const onloadStart = source.indexOf("async onload()");
const onunloadStart = source.indexOf("onunload()", onloadStart);
const onloadSource = source.slice(onloadStart, onunloadStart);
const onunloadEnd = source.indexOf("registerProjectBasesView()", onunloadStart);
const onunloadSource = source.slice(onunloadStart, onunloadEnd);

assert.match(
  onloadSource,
  /await this\.registerFreudReading\(\);\s*this\.registerView\?\.\(\s*LACAN_BILINGUAL_VIEW_TYPE/,
  "restored bilingual tabs must start rendering after the Freud backlink index is ready"
);
assert.ok(
  !/require\(\s*["']\.{1,2}\/segment-ai\//.test(main),
  "released main.js must bundle segment-ai modules for Obsidian's plugin loader"
);
assert.ok(
  onloadSource.includes("this.refreshSegmentAiEntrances();"),
  "plugin startup should clear stale AI controls and rerender open previews"
);
assert.ok(
  onunloadSource.includes("this.removeSegmentAiPreviewControls();"),
  "plugin shutdown should remove reading-mode AI controls from open previews"
);
assert.ok(
  source.includes('require("../segment-ai/domain")'),
  "source entry should keep the segment-ai module boundary"
);
assert.ok(
  main.includes("lacan-segment-interpretation"),
  "released bundle should contain the integrated AI interpretation view"
);
assert.match(
  source,
  /setName\("Agent 模型"\)[\s\S]{0,800}\.addDropdown\(/,
  "Agent model setting should use a model/list-backed dropdown"
);
assert.ok(
  main.includes('"model/list"'),
  "released bundle should discover models through Codex App Server"
);
assert.ok(
  main.includes('web_search: researchEnabled ? "live" : "disabled"')
    && main.includes("'web_search=\"live\"'"),
  "released runtime should retain live Web Search for interpretation and disable it for direct translation"
);
assert.ok(
  source.includes("内置 Web Search")
    && source.includes("法语、德语或英语"),
  "AI settings should disclose the required web search and source-language boundary"
);
assert.ok(
  !source.includes('setName("启用 MCP 服务")')
    && !source.includes('text: "MCP 服务（默认关闭）"')
    && !source.includes("segmentAiMcpEnabled")
    && !source.includes("segmentAiMcpEnabledServers"),
  "AI settings must not expose or persist MCP configuration"
);
assert.ok(
  !source.includes("scheduleSegmentAiMcpBackgroundCheck")
    && !source.includes("runSegmentAiMcpBackgroundCheck")
    && !source.includes("refreshSegmentAiMcpServers"),
  "plugin startup and settings must not run MCP discovery or preflight"
);
assert.match(
  source,
  /segmentAiReasoningEffort:\s*""/,
  "plugin settings should persist a reasoning effort override"
);
assert.match(
  source,
  /setName\("推理强度"\)[\s\S]{0,1200}\.addDropdown\(/,
  "settings should expose a model-aware reasoning effort dropdown"
);
assert.ok(
  main.includes("effectiveReasoningEffort") && main.includes("effort: effectiveReasoningEffort"),
  "released runtime should send the selected effort through turn/start"
);
assert.match(
  source,
  /segmentAiMaxOpenSessions:\s*3/,
  "plugin settings should persist the configurable multi-session limit"
);
assert.ok(
  main.includes('"skills/list"'),
  "released bundle should discover Skills from the configured Codex Agent"
);
assert.ok(
  /activeTurns\s*=\s*(?:\/\*[^*]*\*\/\s*)?new Map\(\)/.test(main),
  "released runtime should route multiple simultaneous turns"
);
assert.match(
  source,
  /setName\("会话上限"\)[\s\S]{0,900}\.addDropdown\(/,
  "settings should expose the 1-5 open-session limit"
);
assert.ok(
  !source.includes('setName("自动发现 Skills")')
    && !source.includes('setName("Skills 来源")')
    && !source.includes('setButtonText("刷新 Skills")')
    && !source.includes("lacan-ai-skill-list")
    && !source.includes('setName("默认 Skill 方案")')
    && !source.includes('setName("主要 Skill")')
    && !source.includes('setName("辅助 Skill")')
    && !source.includes('text: "新建 Skill 方案"'),
  "AI settings should omit read-only Skills discovery details and fixed profiles"
);
const settingsStart = source.indexOf("  renderSegmentAiSettings(parentEl)");
const settingsEnd = source.indexOf("class LacanLessonListBasesView", settingsStart);
assert.ok(settingsStart >= 0 && settingsEnd > settingsStart);
assert.doesNotMatch(
  source.slice(settingsStart, settingsEnd),
  /skills?/i,
  "AI settings should keep automatic Skills handling out of the user interface"
);
for (const label of ["Skills 来源", "自动发现 Skills", "刷新 Skills", "解读提示词与 Skills"]) {
  assert.ok(!main.includes(label), `released bundle should omit the removed UI label: ${label}`);
}
assert.match(
  source,
  /button\.textContent\s*=\s*includeSegmentId[\s\S]{0,100}`【\$\{segmentId\}】 Ф`[\s\S]{0,50}"Ф"/,
  "reading mode should add the segment ID while editor mode keeps the compact Phi symbol"
);
assert.match(
  source,
  /id: "ai", label: "AI 功能", render: this\.renderSegmentAiSettings[\s\S]{0,800}renderTabs\(containerEl,[\s\S]{0,120}current\.render\.call\(this, containerEl\);/,
  "plugin settings should isolate AI functions in their own tab"
);
assert.match(
  styles,
  /\.lacan-settings-tabs\s*\{[\s\S]{0,500}\}/,
  "settings tabs should have an integrated Obsidian-native layout"
);
assert.match(
  styles,
  /\.lacan-ai-global-prompt\s*\{[^}]*min-height:\s*220px;[^}]*width:\s*100%;/s,
  "the single global prompt should be comfortable to edit"
);
assert.match(
  styles,
  /\.lacan-ai-answer-content\s*\{[^}]*-webkit-user-select:\s*text;[^}]*user-select:\s*text;[^}]*cursor:\s*text;/s,
  "generated answers should override Obsidian UI selection blocking and remain copyable"
);
assert.match(
  styles,
  /\.lacan-bilingual-content\s*\{[^}]*-webkit-user-select:\s*text;[^}]*user-select:\s*text;[^}]*cursor:\s*text;/s,
  "bilingual reading must override Obsidian's body selection block for dragging and native double-click word lookup"
);
assert.ok(
  !styles.includes("var(--color-red"),
  "interactive plugin highlights must not force Obsidian's red palette"
);
for (const selector of [
  ".lacan-segment-ai-button",
  ".lacan-ai-view",
]) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(
    styles,
    new RegExp(
      `${escapedSelector}\\s*\\{[^}]*--lacan-ai-ink:\\s*var\\(--interactive-accent\\);`,
      "s"
    ),
    `${selector} should inherit the active Obsidian theme accent`
  );
}
assert.match(
  source,
  /segmentAiPrompt:\s*DEFAULT_INTERPRETATION_PROMPT/,
  "plugin settings should persist one global interpretation prompt"
);
assert.match(
  source,
  /new InterpretationPromptBuilder\(\{\s*interpretationPrompt:\s*this\.settings\.segmentAiPrompt,\s*freudInterpretationPrompt:\s*this\.settings\.segmentAiFreudPrompt[\s\S]{0,100}\}\)/,
  "the runtime should use the two separately configured collection prompts"
);
assert.match(
  source,
  /setName\("拉康研讨班解读提示词"\)[\s\S]{0,1200}\.addTextArea\([\s\S]{0,600}\.setValue\(\s*this\.plugin\.settings\.segmentAiPrompt/,
  "AI settings should expose the complete global prompt in one editable field"
);
assert.ok(
  source.includes(
    "默认先解释选中段落，再结合原句、术语和前后文说明依据。术语表只读，译法由你判断。"
  ),
  "AI settings should state the feature's translation-analysis position and read-only glossary boundary"
);
assert.ok(
  !source.includes('setName("补充提示词")'),
  "Skill profiles must not expose a second prompt field"
);
assert.ok(
  !source.includes("additionalInstruction: profileDraft.instruction"),
  "new Skill profiles must not persist per-profile prompts"
);
assert.ok(
  source.includes("delete this.settings.segmentAiSkillProfiles;")
    && source.includes("delete this.settings.segmentAiDefaultSkillProfileId;")
    && !source.includes("createSegmentAiProfileMenuButton("),
  "legacy fixed Skill settings should be retired and segment controls should have one AI action"
);
assert.ok(
  main.includes("shouldSubmitFollowUpOnKeydown"),
  "released bundle should use the shared Enter/IME submission guard"
);
assert.match(
  styles,
  /\.lacan-ai-view\s*\{[^}]*overflow:\s*hidden;/s,
  "AI view should prevent the Obsidian content root from scrolling behind the composer"
);
assert.match(
  styles,
  /\.lacan-ai-view-scroll\s*\{[^}]*flex:\s*1 1 auto;[^}]*overflow-y:\s*auto;/s,
  "AI answer should own the remaining height above the follow-up composer"
);
assert.match(
  styles,
  /\.workspace-leaf-content\[data-type="lacan-segment-interpretation"\]\s+\.view-content\.lacan-ai-view\s*\{[^}]*overflow:\s*hidden;/s,
  "AI view should override Obsidian's higher-specificity view-content scrolling"
);
assert.match(
  styles,
  /\.lacan-ai-follow-up\s*\{[^}]*padding-bottom:\s*calc\(14px \+ var\(--lacan-ai-status-bar-clearance,\s*0px\)\);/s,
  "follow-up composer should remain above Obsidian's fixed status bar"
);
assert.match(
  styles,
  /\.lacan-ai-tabs\s*\{[^}]*overflow-x:\s*auto;/s,
  "conversation tabs should remain usable when several sessions are open"
);
assert.match(
  styles,
  /\.lacan-ai-history\s*\{[^}]*display:\s*flex;[^}]*overflow:\s*hidden;/s,
  "history should be a bounded drawer instead of competing with the answer scroller"
);
assert.match(
  styles,
  /\.lacan-ai-history-list\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/s,
  "history rows should use their own scroll container"
);
assert.match(
  styles,
  /\.lacan-ai-workspace-actions \.lacan-ai-quiet-button\s*\{[^}]*appearance:\s*none;[^}]*height:\s*auto;/s,
  "the history toggle should not inherit Obsidian's oversized default button chrome"
);
assert.match(
  styles,
  /\.lacan-ai-navigator\s*\{[^}]*position:\s*sticky;/s,
  "the five conversation jump controls should stay reachable while reading"
);

console.log("lacan translation helper bundle tests passed");
