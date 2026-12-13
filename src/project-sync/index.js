// Source compatibility for tools that inspect old three-way conflicts.
// Obsidian imports engine.js directly and only displays historical reports.
const engine = require("./engine");
const { readState, recoverTransaction } = require("./transactions");
const { readComparison } = require("./conflict-comparison");
const { resolveConflict } = require("./resolve-conflict");

class ProjectSyncEngine extends engine.ProjectSyncEngine {
  async getConflictComparison(path) {
    return this.withSyncLock(async () => {
      await recoverTransaction(this.storage, this.stateDir, (event) => this.onProgress?.(event));
      const state = await readState(this.storage, `${this.stateDir}/state.json`);
      return (await readComparison(this, state, path)).comparison;
    });
  }

  async resolveConflict(path, options) {
    return this.withSyncLock(() => resolveConflict(this, path, options));
  }
}

module.exports = { ...engine, ProjectSyncEngine };
