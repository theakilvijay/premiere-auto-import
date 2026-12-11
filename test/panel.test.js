// Drives the real panel script with a stand-in page and Premiere.
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

test("an import result disappears when another bin is chosen", async (t) => {
  const elements = {};
  const el = () => ({
    textContent: "", className: "", disabled: false, selectedIndex: -1, kids: [], on: {},
    get firstChild() { return this.kids[0]; },
    removeChild() { this.kids.shift(); },
    appendChild(kid) { this.kids.push(kid); },
    addEventListener(name, handler) { this.on[name] = handler; },
  });
  let ready;
  global.document = {
    body: el(),
    getElementById: (id) => (elements[id] ||= el()),
    createElement: el,
    addEventListener: (_, handler) => { ready = handler; },
  };
  const store = {};
  global.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  const realInterval = global.setInterval;
  global.setInterval = () => 0;

  const makeItem = (id, type, name, path) => ({
    name, type, getId: () => id, items: [], path,
    async getItems() { return [...this.items]; },
    async getMediaFilePath() { return this.path; },
  });
  const root = makeItem("root", 3, "root");
  const sfx = makeItem("sfx", 2, "SFX");
  root.items.push(sfx, makeItem("vo", 2, "VO"));
  const project = {
    guid: "p", path: "/p.prproj", getRootItem: async () => root,
    importFiles: async (paths, ui, bin) => { paths.forEach((p) => bin.items.push(makeItem(p, 1, p, p))); return true; },
  };
  const ppro = {
    Project: { getActiveProject: async () => project },
    ProjectItem: { cast: (i) => i, TYPE_BIN: 2, TYPE_ROOT: 3 },
    FolderItem: { cast: (i) => i }, ClipProjectItem: { cast: (i) => i },
    ProjectUtils: { getProjectViewIds: async () => [], getSelection: async () => ({ getItems: async () => [] }) },
    EventManager: { addGlobalEventListener() {} }, Constants: { ProjectEvent: {} },
  };
  const media = {
    name: "a.wav", nativePath: "/SFX/a.wav", isFolder: false,
    getMetadata: async () => ({ size: 1, dateModified: new Date(0) }),
  };
  const folder = { nativePath: "/SFX", getEntries: async () => [media] };
  const uxp = { storage: { localFileSystem: {
    getFolder: async () => folder, createPersistentToken: async () => "t", getEntryForPersistentToken: async () => folder,
  } } };
  const load = Module._load;
  Module._load = (id, ...rest) => (id === "premierepro" ? ppro : id === "uxp" ? uxp : load(id, ...rest));
  t.after(() => { Module._load = load; global.setInterval = realInterval; });

  require("../plugin/index.js");
  ready();
  await tick();
  const choose = async (index) => {
    elements.bin.selectedIndex = index;
    elements.bin.on.change({ target: elements.bin });
    await tick();
  };
  await choose(1);
  elements.import.on.click();
  await tick();
  assert.equal(elements.status.textContent, "Imported 1 file into SFX.");
  assert.equal(elements.folder.textContent, "/SFX");

  await choose(2);
  assert.equal(elements.folder.textContent, "Not chosen yet");
  assert.equal(elements.status.textContent, "");
  assert.equal(elements.details.textContent, "");

  await choose(1);
  assert.equal(elements.folder.textContent, "/SFX");
});
