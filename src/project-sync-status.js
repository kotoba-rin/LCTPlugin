const resyncHelp = "如需重新同步，请先备份修改，移走或删除有改动的本地文件，再点击「同步」。";

const skipReasonText = ({ reason, path } = {}) => {
  if (reason === "existing_local_file") return "本地文件与发布版不同，且没有可核对的同步记录，已跳过同步。";
  if (reason === "unsaved_changes") return "当前文本有未保存的修改，已跳过同步。";
  if (reason === "changed_during_sync") return "文件在同步过程中发生变化，已跳过同步。";
  if (reason === "paired_file_modified") return "同组文件有本地修改，此文件也已跳过。";
  if (path && !/\.md$/i.test(path)) return "本地文件已被修改，已跳过同步。";
  return "当前文本已被修改，已跳过同步。";
};

const formatSkipNotice = (skippedFiles = []) => {
  const triggers = skippedFiles.filter((entry) => entry.reason !== "paired_file_modified");
  const paths = [...new Set((triggers.length ? triggers : skippedFiles).map((entry) => entry.triggerPath || entry.path))];
  const draft = triggers.find((entry) => entry.reason === "unsaved_changes");
  const message = skipReasonText(draft || triggers[0]);
  const next = draft ? "请先保存或关闭未保存的编辑。" + resyncHelp : resyncHelp;
  return [message, ...paths, next].join("\n");
};

module.exports = { skipReasonText, formatSkipNotice, resyncHelp };
