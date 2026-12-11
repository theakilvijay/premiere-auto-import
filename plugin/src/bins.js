const { createItems } = require("./items");

// Premiere's change events refresh the list; this only covers any it misses.
const REBUILD_MS = 30000;
const CHANGED_REBUILD_MS = 5000; // at most this often while the user is editing

/**
 * Keeps the project's bin list and the current target bin. The target follows
 * the bin being worked in (a selected bin, or the bin holding the selected
 * clips, in any Project panel or bin tab), and a manual pick stands until that
 * selection changes.
 */
function createBinTracker(ppro, now = Date.now) {
  const { asFolder } = createItems(ppro);
  let projectKey = null;
  let bins = []; // [{ id, names, item }], the project root first
  let binOf = new Map(); // item id -> index in bins (a bin maps to itself)
  let currentId = null;
  let signals = new Map(); // selection source -> last seen signature
  let builtAt = 0;
  let stale = false;

  async function rebuild(project) {
    const nextBins = [];
    const nextBinOf = new Map();
    async function visit(item, folder, names) {
      const id = String(item.getId());
      const index = nextBins.push({ id, names, item }) - 1;
      nextBinOf.set(id, index);
      for (const child of await folder.getItems()) {
        const childFolder = asFolder(child);
        if (childFolder) await visit(child, childFolder, [...names, child.name]);
        else nextBinOf.set(String(child.getId()), index);
      }
    }
    const root = await project.getRootItem();
    await visit(ppro.ProjectItem.cast(root), root, []);
    bins = nextBins;
    binOf = nextBinOf;
    builtAt = now();
    stale = false;
  }

  /** Reads every selection in this project as [source, item ids]. */
  async function readSelections(project) {
    const found = [];
    const add = async (source, selection) => {
      const items = selection ? await selection.getItems() : [];
      found.push([source, (items || []).map((item) => String(item.getId()))]);
    };
    try {
      for (const view of await ppro.ProjectUtils.getProjectViewIds()) {
        const owner = await ppro.ProjectUtils.getProjectFromViewId(view);
        if (!owner || String(owner.guid) !== String(project.guid)) continue;
        await add(String(view), await ppro.ProjectUtils.getSelectionFromViewId(view));
      }
    } catch (error) {
      found.length = 0;
    }
    if (!found.length) {
      try {
        await add("main", await ppro.ProjectUtils.getSelection(project));
      } catch (error) {
        // Nothing selected, or no Project panel open.
      }
    }
    return found;
  }

  /** The one bin these items point to, or undefined when they disagree. */
  function resolve(ids) {
    const targets = new Set(ids.map((id) => binOf.get(id)));
    return targets.size === 1 ? bins[[...targets][0]] : undefined;
  }

  async function update(project) {
    const key = String(project.guid);
    if (key !== projectKey) {
      await rebuild(project);
      projectKey = key;
      currentId = null;
      signals = new Map();
    } else if (now() - builtAt > (stale ? CHANGED_REBUILD_MS : REBUILD_MS)) {
      await rebuild(project);
    }

    const selections = await readSelections(project);
    const changed = selections.filter(([source, ids]) => signals.get(source) !== ids.join());
    signals = new Map(selections.map(([source, ids]) => [source, ids.join()]));
    if (changed.some(([, ids]) => ids.some((id) => !binOf.has(id)))) await rebuild(project);
    for (const [, ids] of changed) {
      const bin = resolve(ids);
      if (bin) currentId = bin.id;
    }
    return { bins, current: current() };
  }

  const current = () => bins.find((bin) => bin.id === currentId) || null;

  return {
    update,
    invalidate: () => {
      stale = true;
    },
    rebuild,
    current,
    pick: (id) => {
      currentId = id;
    },
    isFor: (project) => String(project.guid) === projectKey,
  };
}

module.exports = { createBinTracker };
