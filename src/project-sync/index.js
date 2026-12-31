// Source compatibility for tools that inspect old three-way conflicts.
// Obsidian imports engine.js directly and only displays historical reports.
const engine = require("./engine");
const { readComparison } = require("./conflict-comparison");
const { resolveConflict } = require("./resolve-conflict");

class ProjectSyncEngine extends engine.ProjectSyncEngine {
  async getConflictComparison(path) {
    return this.withSyncLock(async () => {
      await this.recover();
      const state = await this.readSyncState();
      return (await readComparison(this, state, path)).comparison;
    });
  }

  async resolveConflict(path, options) {
    return this.withSyncLock(() => resolveConflict(this, path, options));
  }
}

module.exports = { ...engine, ProjectSyncEngine };
