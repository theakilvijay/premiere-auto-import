const { isSupported, isSidecar } = require("./formats");
const { createItems } = require("./items");

// Finder stamps files with this creation date while it is still copying them.
const FINDER_BUSY_DATE = Date.UTC(1984, 0, 24, 8);
// Only files changed this recently can still be mid-copy; the rest need no wait.
const RECENT_MS = 10000;
const SETTLE_MS = 1000;

// macOS can report the same name in two Unicode forms; compare in one.
const pathKey = (path) => path.normalize("NFC");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Folders that hold generated files or are app packages, never source media. */
function skipFolder(name) {
  return (
    name.startsWith(".") ||
    name.startsWith("Adobe Premiere Pro ") ||
    /\.(app|fcpbundle|photoslibrary|prlocks|prv)$/i.test(name)
  );
}

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });

/** Returns [{ binPath: ["Day 1"], files: [entry] }], plus a count of other files. */
async function scanFolder(root) {
  let unsupported = 0;

  async function visit(folder, binPath) {
    const entries = await folder.getEntries();
    const files = [];
    const folders = [];
    for (const entry of entries) {
      if (entry.isFolder) {
        if (!skipFolder(entry.name)) folders.push(entry);
      } else if (!entry.name.startsWith(".")) {
        if (isSupported(entry.name)) files.push(entry);
        else if (!isSidecar(entry.name)) unsupported += 1;
      }
    }
    files.sort(byName);
    folders.sort(byName);
    // Read sibling folders at the same time; the results keep their order.
    const nested = await Promise.all(folders.map((f) => visit(f, [...binPath, f.name])));
    return (files.length ? [{ binPath, files }] : []).concat(...nested);
  }

  const groups = await visit(root, []);
  return { groups, unsupported };
}

/** Splits files into those ready to import and those still being written. */
async function splitBySettled(files, settleMs = SETTLE_MS) {
  const read = async (file) => {
    try {
      const meta = await file.getMetadata();
      const created = meta.dateCreated ? new Date(meta.dateCreated).getTime() : NaN;
      const modified = meta.dateModified ? new Date(meta.dateModified).getTime() : NaN;
      return {
        size: Number(meta.size),
        usable: Number(meta.size) > 0 && created !== FINDER_BUSY_DATE,
        old: Date.now() - modified > RECENT_MS, // false when the date is unknown
      };
    } catch (error) {
      return { size: 0, usable: false, old: false };
    }
  };

  const ready = new Set();
  const recent = [];
  const first = await Promise.all(files.map(read));
  files.forEach((file, i) => {
    if (first[i].usable && first[i].old) ready.add(file);
    else recent.push({ file, size: first[i].size });
  });

  const copying = [];
  if (recent.length) {
    await wait(settleMs);
    const second = await Promise.all(recent.map(({ file }) => read(file)));
    recent.forEach(({ file, size }, i) => {
      if (second[i].usable && second[i].size === size) ready.add(file);
      else copying.push(file);
    });
  }
  return { ready, copying };
}

function createImporter(ppro, options = {}) {
  const { asClip, asFolder } = createItems(ppro);

  async function mediaPaths(items) {
    const paths = await Promise.all(
      items.map(async (item) => {
        const clip = asClip(item);
        if (!clip) return null;
        try {
          return await clip.getMediaFilePath();
        } catch (error) {
          return null; // sequences, titles and colour mattes have no file
        }
      })
    );
    return paths.filter(Boolean).map(pathKey);
  }

  async function projectMediaPaths(project) {
    const found = new Set();
    async function visit(folder) {
      const items = await folder.getItems();
      const folders = [];
      const clips = [];
      for (const item of items) {
        const child = asFolder(item);
        if (child) folders.push(child);
        else clips.push(item);
      }
      const [paths] = await Promise.all([mediaPaths(clips), ...folders.map(visit)]);
      for (const path of paths) found.add(path);
    }
    await visit(await project.getRootItem());
    return found;
  }

  async function findOrCreateBin(project, parent, name) {
    const find = async () =>
      (await asFolder(parent).getItems()).find(
        (item) => pathKey(item.name) === pathKey(name) && asFolder(item)
      );
    const existing = await find();
    if (existing) return existing;

    let created = false;
    project.lockedAccess(() => {
      created = project.executeTransaction((compound) => {
        compound.addAction(asFolder(parent).createBinAction(name, false));
      }, `Create bin ${name}`);
    });
    const bin = created ? await find() : null;
    if (!bin) throw new Error(`Premiere could not create the bin "${name}".`);
    return bin;
  }

  /** Imports files into one bin and returns the files that did not arrive. */
  async function importInto(project, bin, files) {
    const items = () => asFolder(bin).getItems();
    const attempt = async (batch) => {
      try {
        return await project.importFiles(batch.map((f) => f.nativePath), true, bin, false);
      } catch (error) {
        return false;
      }
    };

    const countBefore = (await items()).length;
    const ok = await attempt(files);
    // One bad file can sink a whole batch. Retry singly, but only if nothing at
    // all arrived, so that a retry can never import a clip twice.
    if (!ok && files.length > 1 && (await items()).length === countBefore) {
      const failed = [];
      for (const file of files) if (!(await attempt([file]))) failed.push(file);
      return failed;
    }
    if (ok) return [];
    const present = new Set(await mediaPaths(await items()));
    return files.filter((file) => !present.has(pathKey(file.nativePath)));
  }

  async function importFolder(project, bin, folder, onProgress = () => {}) {
    onProgress("Looking for media…");
    const [{ groups, unsupported }, existing] = await Promise.all([
      scanFolder(folder),
      projectMediaPaths(project),
    ]);

    let alreadyInProject = 0;
    for (const group of groups) {
      const fresh = group.files.filter((f) => !existing.has(pathKey(f.nativePath)));
      alreadyInProject += group.files.length - fresh.length;
      group.files = fresh;
    }

    const candidates = groups.reduce((all, group) => all.concat(group.files), []);
    const { ready, copying } = await splitBySettled(candidates, options.settleMs);

    // Look each sub-bin up once, however many folders sit inside it.
    const targets = new Map([["[]", bin]]);
    const targetFor = async (binPath) => {
      const key = JSON.stringify(binPath);
      if (!targets.has(key)) {
        const parent = await targetFor(binPath.slice(0, -1));
        targets.set(key, await findOrCreateBin(project, parent, binPath[binPath.length - 1]));
      }
      return targets.get(key);
    };

    let imported = 0;
    const failed = [];
    for (const group of groups) {
      const files = group.files.filter((file) => ready.has(file));
      if (!files.length) continue;
      onProgress(`Importing ${imported + failed.length + files.length} of ${ready.size}…`);
      let missing;
      try {
        missing = await importInto(project, await targetFor(group.binPath), files);
      } catch (error) {
        missing = files;
      }
      imported += files.length - missing.length;
      failed.push(...missing);
    }

    return {
      imported,
      alreadyInProject,
      unsupported,
      copying: copying.map((f) => f.name),
      failed: failed.map((f) => f.name),
    };
  }

  return { importFolder };
}

module.exports = { createImporter, scanFolder, splitBySettled };
