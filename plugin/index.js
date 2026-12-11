const ppro = require("premierepro");
const { localFileSystem } = require("uxp").storage;
const { createImporter } = require("./src/importer");
const { createBinTracker } = require("./src/bins");

const importer = createImporter(ppro);
const tracker = createBinTracker(ppro);
const $ = (id) => document.getElementById(id);
let busy = false;
let refreshing = false;
let refreshAgain = false;
let shownIndex = null;
let lastError = null;
let shownTarget = null; // storage key of the bin the panel is showing
let keepStatus = false; // set after a run, so its own message is not cleared
let shownBins = null; // signature of the bin list currently in the dropdown
let shownIds = [];

// Each bin remembers its own folder, so "Music" and "Footage" can differ.
const folderKey = (project, bin) => `folder:${JSON.stringify([project.path, ...bin.names])}`;
const binName = (bin) => bin.names[bin.names.length - 1] || "the project's top level";

/** The bin's remembered folder, or null if none is set or it is unreachable. */
async function getFolder(key) {
  const saved = JSON.parse(localStorage.getItem(key) || "null");
  if (!saved) return { folder: null, path: null };
  try {
    return { folder: await localFileSystem.getEntryForPersistentToken(saved.token), path: saved.path };
  } catch (error) {
    return { folder: null, path: saved.path };
  }
}

async function chooseFolder(key) {
  const folder = await localFileSystem.getFolder();
  if (!folder) return null;
  const token = await localFileSystem.createPersistentToken(folder);
  localStorage.setItem(key, JSON.stringify({ token, path: folder.nativePath }));
  return folder;
}

// Touch the page only when something differs, so the panel never flickers.
function setText(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text;
}

function setButtons(enabled) {
  for (const id of ["import", "choose"]) {
    if ($(id).disabled === enabled) $(id).disabled = !enabled;
  }
}

function setStatus(text, details = "") {
  setText("status", text);
  setText("details", details);
  // Only long lists scroll; otherwise Premiere draws an empty scrollbar box.
  $("details").className = details.split("\n").length > 12 ? "long" : "";
}

function showBins(bins, current) {
  const signature = JSON.stringify(bins.map((bin) => [bin.id, bin.names]));
  if (signature !== shownBins) {
    const menu = $("bin-menu");
    while (menu.firstChild) menu.removeChild(menu.firstChild);
    for (const bin of bins) {
      const option = document.createElement("sp-menu-item");
      option.textContent = bin.names.join(" / ") || "Project (top level)";
      menu.appendChild(option);
    }
    shownBins = signature;
    shownIds = bins.map((bin) => bin.id);
    shownIndex = null; // a refilled list needs its choice set again
  }
  const index = current ? shownIds.indexOf(current.id) : -1;
  if (index !== shownIndex) {
    shownIndex = index;
    $("bin").selectedIndex = index;
  }
}

function showTarget(project, bin) {
  const key = bin ? folderKey(project, bin) : null;
  const saved = key ? JSON.parse(localStorage.getItem(key) || "null") : null;
  // A result describes the bin it was for, so it goes when the bin changes.
  if (key !== shownTarget && !keepStatus) setStatus("");
  shownTarget = key;
  keepStatus = false;
  setText("folder", saved ? saved.path : "Not chosen yet");
  setButtons(Boolean(bin));
}

async function refresh() {
  if (busy) return;
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  try {
    const project = await ppro.Project.getActiveProject();
    const { bins, current } = project ? await tracker.update(project) : { bins: [], current: null };
    if (busy) return;
    showBins(bins, current);
    showTarget(project, current);
    lastError = null;
  } catch (error) {
    // Show a lasting problem once instead of leaving dead buttons unexplained.
    const message = String((error && error.message) || error);
    if (message !== lastError) setStatus("Can't read the project's bins.", message);
    lastError = message;
  } finally {
    refreshing = false;
    if (refreshAgain) {
      refreshAgain = false;
      refresh();
    }
  }
}

async function run(task) {
  if (busy) return;
  busy = true;
  setButtons(false);
  try {
    const project = await ppro.Project.getActiveProject();
    if (!project || !tracker.isFor(project)) {
      setStatus("The active project changed. Check the bin, then try again.");
      return;
    }
    // Act on the bin shown in the panel, with a fresh reference to it.
    await tracker.rebuild(project);
    const bin = tracker.current();
    if (!bin) setStatus("Choose a bin first.");
    else await task({ project, bin, key: folderKey(project, bin) });
  } catch (error) {
    console.error(error);
    setStatus("Something went wrong.", String((error && error.message) || error));
  } finally {
    busy = false;
    keepStatus = true;
    refresh();
  }
}

function report(result, name) {
  const { imported, alreadyInProject, unsupported, copying, failed } = result;
  const files = (n) => `${n} file${n === 1 ? "" : "s"}`;
  const lines = [];
  if (alreadyInProject) lines.push(`${files(alreadyInProject)} already in the project`);
  if (unsupported) lines.push(`${files(unsupported)} skipped: not a supported format`);
  if (copying.length) lines.push(`Still copying, click Import again later:\n  ${copying.join("\n  ")}`);
  if (failed.length) lines.push(`Premiere could not import:\n  ${failed.join("\n  ")}`);
  setStatus(
    imported ? `Imported ${files(imported)} into ${name}.` : "No new files imported.",
    lines.join("\n")
  );
}

/** Reacts to Premiere's own events instead of constantly re-reading the project. */
function watchProject() {
  let timer = null;
  const soon = () => {
    if (timer === null) {
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, 100);
    }
  };
  const listen = (event, handler) => {
    try {
      ppro.EventManager.addGlobalEventListener(event, handler, true);
    } catch (error) {
      console.warn("Auto Import: event unavailable", event);
    }
  };
  const events = ppro.Constants.ProjectEvent;
  listen(events.PROJECT_ITEM_SELECTION_CHANGED, soon);
  listen(events.ACTIVATED, soon);
  listen(events.DIRTY, () => tracker.invalidate());
}

document.addEventListener("DOMContentLoaded", () => {
  $("import").addEventListener("click", () =>
    run(async ({ project, bin, key }) => {
      const saved = await getFolder(key);
      if (saved.path && !saved.folder) {
        setStatus("Can't open this bin's folder.", `${saved.path}\nReconnect the drive, or click Change folder.`);
        return;
      }
      const folder = saved.folder || (await chooseFolder(key));
      if (!folder) return;
      setText("folder", folder.nativePath);
      report(await importer.importFolder(project, bin.item, folder, setStatus), binName(bin));
    })
  );
  $("choose").addEventListener("click", () =>
    run(async ({ key }) => {
      if (await chooseFolder(key)) setStatus("Folder set. Click Import to bring in its media.");
    })
  );
  $("bin").addEventListener("change", (event) => {
    const index = event.target.selectedIndex;
    // Setting the choice from code fires this event too; only act on real picks.
    if (index === shownIndex || shownIds[index] === undefined) return;
    if (busy) {
      shownIndex = null; // put the shown bin back once the import finishes
      return;
    }
    shownIndex = index;
    tracker.pick(shownIds[index]);
    refresh();
  });
  watchProject();
  refresh();
  // Premiere does not always announce selections made in bin tabs, so look often
  // (each check takes a few ms) and right as the mouse arrives to click.
  setInterval(refresh, 500);
  document.body.addEventListener("mouseenter", refresh);
});
