const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_FREUD_INTERPRETATION_PROMPT,
  InterpretationPromptBuilder,
  InterpretationSessionStore,
  SegmentContextResolver,
  segmentKeyFor,
} = require("../segment-ai/domain");
const { InterpretationWorkspaceStore } = require("../segment-ai/workspace-store");
const { InterpretationWorkspaceController } = require("../segment-ai/workspace-controller");

const root = "texts/01_GW-I_1892-1899";
const translation = root + "/translation/02-Charcot-1893.md";
const original = root + "/original/02-Charcot-1893.md";
const segment = "freud-01-02-0002";
const alias = "freud-01-02-0003";
const supplementRoot = "supplement/19_GW-Nachtragsband_1885-1938";
const supplement = supplementRoot + "/translation/01-Bericht.md";
const supplementId = "freud-nb-01-0001";
const glossary = "| 外文 | 统一中文译名 | 备注 |\n| --- | --- | --- |\n| Wunsch | 愿望 | 本卷术语 |";
const seminar = "texts/s1-test/translation/Leçon-02.md";
const seminarId = "s1-02-0002";

const fixture = () => {
  const files = new Map([
    [translation, [
      "# 例篇", "<!-- source-language: de -->", "<!-- target-language: zh -->",
      "<!-- id: freud-01-02-0001 -->", "上文。",
      `<!-- id: ${segment} -->`, `<!-- gw-alias: ${alias} -->`, "<!-- gw-pages: 15 -->",
      '<a id="freud-01-02-title"></a>一个愿望。[^a]',
      "> [注] 译者附注。",
      `[[notes/freud-01-02#${segment}|阅读笔记]]`,
      "<!-- id: freud-01-02-0004 -->", "下文。",
      "<!-- id: freud-01-02-0005 -->", "其后。",
      "[^a]: 同篇注释。",
    ].join("\n")],
    [original, [
      "# Beispiel", "<!-- source-language: de -->",
      "<!-- id: freud-01-02-0001 -->", "Vorher.",
      `<!-- id: ${segment} -->`, "Ein Wunsch.",
      `<!-- id: ${alias} -->`, "Danach.",
      "<!-- id: freud-01-02-0004 -->", "Schluss.",
    ].join("\n")],
    [root + "/glossary.md", glossary],
    [root + "/notes/freud-01-02.md", [
      "---", "title: 章节笔记", "segments:", "  - freud-01-02-0001", `  - ${alias}`, "---",
      "# 章节笔记", "## freud-01-02-0001", "无关私人笔记".repeat(225),
      `<!-- reading-note-segment: ${segment} -->`, `## ${segment}`,
      `<!-- id: ${segment} -->`, `<!-- ids: ${segment} ${alias} -->`, "### 我的笔记", "这一段的笔记。",
      "## freud-01-02-0004", "后面的私人笔记",
    ].join("\n")],
    [root + "/notes/review.md", "---\nsegments:\n  - freud-01-02-0002～0005\n---\n跨段笔记"],
    [supplement, `# 补遗示例\n<!-- source-language: de -->\n<!-- id: ${supplementId} -->\n愿望。`],
    [supplementRoot + "/glossary.md", glossary],
    [supplementRoot + "/notes/freud-nb-01.md", `---\nsegments: [${supplementId}]\n---\n补遗笔记`],
    [seminar, `<!-- id: ${seminarId} -->\n拉康示例`],
    [seminar.replace("/translation/", "/original/"), `<!-- id: ${seminarId} -->\nExemple.`],
    ["texts/s1-test/notes/outside.md", `---\nsegments:\n  - ${segment}\n---\n其他文库`],
  ]);
  const reads = [];
  const resolver = new SegmentContextResolver({
    readText(path) {
      reads.push(path);
      return files.get(path) ?? null;
    },
    listMarkdownPaths: (prefix) => [...files.keys()].filter((path) => path.startsWith(prefix)),
  });
  return { files, reads, resolver };
};

test("GW translation resolves real passage IDs, glossary and only the selected chapter note", async () => {
  const { resolver, reads, files } = fixture();
  const context = await resolver.resolve(translation, alias);
  assert.equal(context.reference.collection, "freud");
  assert.equal(context.reference.chapterId, "freud-01-02");
  assert.equal(context.reference.originalLabel, "德语原文");
  assert.equal(context.reference.originalPath, original);
  assert.deepEqual(context.reference.coveredIds, [segment, alias]);
  assert.deepEqual(context.alignedOriginals.map((block) => block.primaryId), [segment, alias]);
  assert.equal(context.previousTranslation.visibleText, "上文。");
  assert.equal(context.nextTranslation.visibleText, "下文。");
  assert.doesNotMatch(context.targetTranslation.markdown, /gw-pages|gw-alias|<a id/);
  assert.match(context.targetTranslation.markdown, /同篇注释/);
  assert.equal(context.glossaryEntries[0].sourceTerm, "Wunsch");
  assert.equal(context.linkedNotes.length, 2);
  assert.match(context.linkedNotes[0].excerpt, /这一段的笔记/);
  assert.doesNotMatch(context.linkedNotes[0].excerpt, /私人笔记/);
  assert.match(context.linkedNotes[1].excerpt, /跨段笔记/);
  assert.ok(reads.every((path) => path.startsWith(root + "/")));
  assert.equal(context.contextHash, (await resolver.resolve(translation, segment)).contextHash);
  files.set(original, files.get(original).replace("Ein Wunsch.", "Ein anderer Wunsch."));
  assert.notEqual(context.contextHash, (await resolver.resolve(translation, segment)).contextHash);
  files.delete(original);
  await assert.rejects(resolver.resolve(translation, segment), { code: "OriginalMissing" });
});

test("GW original analysis preserves project annotations without scanning unrelated resources", async () => {
  const { resolver, reads, files } = fixture();
  const builder = new InterpretationPromptBuilder();
  for (const [code, label] of [
    ["de", "德语"], ["fr", "法语"], ["en", "英语"], ["es", "西班牙语"],
    ["it", "意大利语"], ["la", "拉丁语"], ["grc", "古希腊语"],
  ]) {
    for (const path of [translation, original]) {
      files.set(path, files.get(path).replace(/source-language: \w+/, "source-language: " + code));
    }
    reads.length = 0;
    const context = await resolver.resolve(original, alias);
    assert.deepEqual(reads, [original, translation]);
    assert.equal(context.analysisMode, "original");
    assert.equal(context.reference.originalLabel, label + "原文");
    assert.equal(context.previousOriginal.visibleText, "Ein Wunsch.");
    assert.equal(context.nextOriginal.visibleText, "Schluss.");
    assert.deepEqual(context.alignedTranslations[0].ids, [segment, alias]);
    assert.match(context.alignedTranslations[0].markdown, /译者附注/);
    assert.match(context.alignedTranslations[0].markdown, /同篇注释/);
    const built = builder.buildInitial(context);
    assert.match(built.promptVersion, /^original:/);
    assert.ok(built.userPrompt.includes(label + "原文"));
    assert.match(built.userPrompt, /只输出本段中文翻译/);
    assert.doesNotMatch(built.baseInstructions, /Web Search|拉康|Lacan/);
    assert.equal((await resolver.resolve(translation, segment)).reference.originalLanguage, code);
  }
  files.set(original, files.get(original).replace("Danach.", "<!-- source-language: en -->\nAfter."));
  assert.equal((await resolver.resolve(original, alias)).reference.originalLabel, "英语原文");
  files.set(translation, files.get(translation).replace(/source-language: \w+/, "source-language: de"));
  await assert.rejects(resolver.resolve(original, alias), { code: "LanguageMismatch" });
  files.delete(translation);
  const isolated = await resolver.resolve(original, alias);
  assert.equal(isolated.availability.translationAvailable, false);
  assert.deepEqual(isolated.alignedTranslations, []);
});

test("supplement supports Chinese alone and explicitly forbids fabricating the source", async () => {
  const { resolver, files } = fixture();
  const context = await resolver.resolve(supplement, supplementId);
  assert.equal(context.reference.originalPath, null);
  assert.equal(context.availability.originalAvailable, false);
  assert.deepEqual(context.alignedOriginals, []);
  assert.match(context.availability.warnings[0], /仅有中文译文/);
  assert.equal(context.linkedNotes[0].excerpt, "补遗笔记");
  assert.equal(context.glossaryEntries[0].chineseTerm, "愿望");
  const builder = new InterpretationPromptBuilder();
  const built = builder.buildInitial(context);
  assert.match(built.baseInstructions, /反推原词/);
  assert.match(built.userPrompt, /本次补遗仅有中文译文/);
  assert.doesNotMatch(built.userPrompt, /拉康|研讨班|undefined/);
  const path = supplement.replace("/translation/", "/original/");
  await assert.rejects(resolver.resolve(path, supplementId), { code: "OriginalMissing" });
  files.set(path, `<!-- id: ${supplementId} -->\nWunsch.`);
  const paired = await resolver.resolve(supplement, supplementId);
  assert.equal(paired.availability.originalAvailable, true);
  assert.notEqual(paired.contextHash, context.contextHash);
});

test("numbered GW notes and continuations are contextual material, not extra source IDs", async () => {
  const { resolver, files } = fixture();
  for (const path of [original, translation]) {
    files.set(path, [
      `<!-- id: ${segment} -->`,
      path === original ? "Haupttext." : "段落正文。",
      "<!-- id: freud-01-02-0090 -->",
      `<!-- gw-note-anchor: ${segment} -->`,
      "> [注1] 原注。",
      "> <!-- id: freud-01-02-0091 -->",
      `> <!-- gw-note-anchor: ${segment} -->`,
      "> <!-- gw-note-head: freud-01-02-0090 -->",
      "> 续注。",
      "<!-- id: freud-01-02-0092 -->",
      "<!-- gw-note-anchor: freud-01-02-0091 -->",
      "> 嵌套注释。",
      "<!-- id: freud-01-02-0093 -->",
      "<!-- gw-note-anchor: freud-01-02-0093 -->",
      "> 不相关的自指。",
    ].join("\n"));
  }
  const context = await resolver.resolve(translation, segment);
  assert.deepEqual(context.reference.coveredIds, [segment]);
  assert.equal(context.targetTranslation.relatedNotes.length, 3);
  assert.equal(context.alignedOriginals[0].relatedNotes.length, 3);
  const analysis = await resolver.resolve(original, segment);
  const conversation = new InterpretationWorkspaceStore().createConversation({ context: analysis });
  assert.match(conversation.projectTranslations[0].markdown, /原注。[\s\S]*续注。[\s\S]*嵌套注释。/);
  assert.doesNotMatch(conversation.projectTranslations[0].markdown, /不相关的自指/);
  const note = await resolver.resolve(original, "freud-01-02-0090");
  assert.deepEqual(note.targetOriginal.relatedNotes.map((block) => block.primaryId), ["freud-01-02-0091", "freud-01-02-0092"]);
});

test("editorial prefaces and bibliographies restore both sides and their own notes", async () => {
  const { resolver, files } = fixture();
  const store = new InterpretationWorkspaceStore({ maxOpenSessions: 5 });
  for (const [dir, title, prefix] of [
    ["appendices", "Vorwort-der-Herausgeber", "gw-ed-01"],
    ["appendices/bibliography", "Bibliographische-Anmerkung", "gw-bib-01"],
  ]) {
    const id = prefix + "-0001";
    const filename = `GW-01-${title}.md`;
    const originalPath = dir + "/" + filename;
    const translationPath = dir + "/translation/" + filename;
    const notePath = dir + "/notes/" + prefix + ".md";
    files.set(originalPath, `<!-- id: ${id} -->\nWunsch.`);
    const citation = prefix === "gw-bib-01"
      ? '\n<a id="gw-bib-01-ref-1" href="#gw-bib-01-note-1">[注1]</a>\n<!-- id: gw-bib-01-0022 -->\n> [注1](#gw-bib-01-ref-1) 书目注释。'
      : "";
    files.set(translationPath, `<!-- id: ${id} -->\n愿望。\n[[notes/${prefix}#${id}|阅读笔记]]${citation}`);
    files.set(notePath, `## ${id}\n附录笔记。`);
    const context = await resolver.resolve(translationPath, id);
    assert.equal(context.reference.originalPath, originalPath);
    assert.equal(context.reference.glossaryPath, root + "/glossary.md");
    assert.equal(context.linkedNotes[0].path, notePath);
    if (citation) assert.match(context.targetTranslation.relatedNotes[0].markdown, /书目注释/);
    assert.equal(context.glossaryEntries[0].sourceTerm, "Wunsch");
    const source = await resolver.resolve(originalPath, id);
    assert.equal(source.reference.translationPath, translationPath);
    const a = store.createConversation({ context: source });
    const b = store.createConversation({ context });
    const restarted = new InterpretationWorkspaceStore(store.serialize());
    assert.equal(restarted.get(a.id).analysisMode, "original");
    assert.equal(restarted.get(a.id).projectTranslations[0].sourcePath, translationPath);
    assert.equal(restarted.get(a.id).originalLabel, "德语原文");
    assert.equal(restarted.get(b.id).analysisMode, "interpretation");
    assert.notEqual(a.segmentKey, b.segmentKey);
  }
});

test("volume folders resolve both editorial series and the supplement under texts", async () => {
  const { resolver, files, reads } = fixture();
  const builder = new InterpretationPromptBuilder();
  for (const [title, chapter] of [
    ["Vorwort-der-Herausgeber", "gw-ed-01"],
    ["Bibliographische-Anmerkung", "gw-bib-01"],
  ]) {
    const id = chapter + "-0001";
    const file = "GW-01-" + title + ".md";
    const source = root + "/original/" + file;
    const target = root + "/translation/" + file;
    const note = root + "/notes/" + chapter + ".md";
    files.set(source, `<!-- id: ${id} -->\nEin Wunsch.`);
    files.set(target, `<!-- id: ${id} -->\n愿望。\n[[notes/${chapter}#${id}|阅读笔记]]`);
    files.set(note, `## ${id}\n附录笔记。`);
    const context = await resolver.resolve(target, id);
    assert.equal(context.reference.originalPath, source);
    assert.equal(context.reference.glossaryPath, root + "/glossary.md");
    assert.equal(context.linkedNotes[0].path, note);
    assert.equal((await resolver.resolve(source, id)).reference.translationPath, target);
    await assert.rejects(resolver.resolve(target.replace("GW-01-", "GW-02-"), id), { code: "InvalidTranslationPath" });
  }
  assert.ok(reads.every(path => path.startsWith(root + "/")));

  const target = supplement.replace(/^supplement\//, "texts/");
  const source = target.replace("/translation/", "/original/");
  files.set(target, files.get(supplement));
  const unpaired = await resolver.resolve(target, supplementId);
  assert.equal(unpaired.availability.originalAvailable, false);
  assert.match(builder.buildInitial(unpaired).userPrompt, /仅有中文译文/);
  files.set(source, `<!-- id: ${supplementId} -->\nWunsch.`);
  const paired = await resolver.resolve(target, supplementId);
  assert.equal(paired.reference.chapterId, "freud-nb-01");
  assert.equal(paired.reference.originalPath, source);
  assert.equal((await resolver.resolve(source, supplementId)).reference.translationPath, target);
  assert.match(builder.buildInitial(paired).userPrompt, /请据德语原文核对中译/);
  const store = new InterpretationWorkspaceStore();
  const history = store.createConversation({ context: unpaired });
  const saved = store.serialize();
  delete saved.conversations[0].originalAvailable;
  assert.equal(new InterpretationWorkspaceStore(saved).get(history.id).originalAvailable, false);
});

test("AI rejects mixed libraries, mismatched chapters, duplicate IDs and path traversal", async () => {
  const { resolver, reads, files } = fixture();
  for (const [path, id] of [[translation, seminarId], [translation, "freud-11-02-0002"], [original, "freud-01-03-0002"],
    [translation, "gw-ed-01-0002"], [supplement, segment], [seminar, segment], ["../" + translation, segment]]) {
    await assert.rejects(resolver.resolve(path, id));
  }
  assert.equal(reads.length, 0);
  files.set(translation, files.get(translation) + `\n<!-- id: ${alias} -->\n重复。`);
  await assert.rejects(resolver.resolve(translation, segment), { code: "SegmentConflict" });
});

test("isolated translation prompts, histories and follow-ups use a local stub only", async () => {
  const { resolver, files } = fixture();
  const store = new InterpretationWorkspaceStore({ maxOpenSessions: 5 });
  const calls = [];
  const builder = new InterpretationPromptBuilder({
    interpretationPrompt: "SEMINAR_ONLY", freudInterpretationPrompt: "GW_ONLY",
  });
  const controller = new InterpretationWorkspaceController({
    resolver, promptBuilder: builder, store,
    skillCatalog: { async resolveAvailable() { return { availableSkills: [] }; } },
    runtime: {
      async runTurn(request) {
        calls.push(request);
        return { status: "completed", threadId: request.threadId || `stub-${calls.length}`, text: "测试回答。" };
      },
    },
  });
  const lacan = await controller.interpret(seminar, seminarId);
  const work = await controller.interpret(translation, segment);
  const source = await controller.interpret(original, segment);
  const extra = await controller.interpret(supplement, supplementId);
  assert.equal(new Set([lacan, work, source, extra].map((item) => item.conversationId)).size, 4);
  assert.deepEqual(calls.map((request) => request.researchEnabled), [true, true, false, true]);
  assert.match(calls[0].prompt, /SEMINAR_ONLY/);
  assert.match(calls[1].prompt, /GW_ONLY/);
  assert.doesNotMatch(calls[1].prompt, /SEMINAR_ONLY/);
  assert.doesNotMatch(calls[2].prompt, /GW_ONLY|SEMINAR_ONLY/);
  assert.match(calls[3].prompt, /仅有中文译文/);
  assert.equal((await controller.interpret(translation, alias)).conversationId, work.conversationId);
  assert.equal(calls.length, 4);
  builder.setInterpretationPrompt("NEW_SEMINAR_ONLY");
  assert.equal((await controller.followUp(work.conversationId, "继续")).state, "completed");
  assert.equal(calls.at(-1).threadId, work.threadId);
  builder.setFreudInterpretationPrompt("NEW_GW_ONLY");
  assert.equal((await controller.followUp(work.conversationId, "继续")).error.code, "PromptChanged");
  assert.equal((await controller.followUp(source.conversationId, "继续")).state, "completed");
  assert.equal(calls.at(-1).threadId, source.threadId);
  files.set(original, files.get(original).replace("Ein Wunsch.", "Ein anderer Wunsch."));
  assert.equal((await controller.followUp(source.conversationId, "继续")).error.code, "ContextChanged");
  assert.equal(calls.length, 6);
  builder.setFreudInterpretationPrompt(" ");
  const context = await resolver.resolve(translation, segment);
  const built = builder.buildInitial(context);
  assert.ok(built.userPrompt.includes(DEFAULT_FREUD_INTERPRETATION_PROMPT));
  const session = new InterpretationSessionStore([{
    segmentKey: segmentKeyFor(context), threadId: "local", contextHash: context.contextHash,
    promptVersion: built.promptVersion,
  }]);
  assert.equal(session.evaluate(context).state, "current");
});
