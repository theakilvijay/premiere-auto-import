// Runs the import logic against a stand-in for Premiere: node --test
const test = require("node:test");
const assert = require("node:assert");
const { createImporter } = require("../plugin/src/importer");
const { createBinTracker } = require("../plugin/src/bins");

const file = (name, opts = {}) => ({ name, isFolder: false, ...opts });
const dir = (name, ...children) => ({ name, isFolder: true, children });

function mount(node, parent = "/Volumes") {
  node.nativePath = `${parent}/${node.name}`;
  if (node.isFolder) {
    node.children.forEach((c) => mount(c, node.nativePath));
    node.getEntries = async () => [...node.children];
  } else {
    let reads = 0;
    node.getMetadata = async () => ({
      size: node.growing ? ++reads * 100 : node.size ?? 100,
      dateCreated: node.created || new Date(),
      dateModified: node.modified || new Date(),
    });
  }
  return node;
}

let nextId = 0;
class Item {
  constructor(kind, name, parent, path) {
    Object.assign(this, { kind, name, parent, path, type: kind === "bin" ? 2 : 1, children: [], id: String(++nextId) });
  }
  getId() { return this.id; }
  getParentBin() { return this.parent; }
  async getItems() { return [...this.children]; }
  async getMediaFilePath() { if (!this.path) throw new Error("no media"); return this.path; }
  createBinAction(name) { return () => this.children.push(new Item("bin", name, this)); }
  tree() {
    return this.children.map((c) => (c.kind === "bin" ? { [c.name]: c.tree() } : c.name));
  }
}

function premiere({ corrupt = [], settleMs = 1 } = {}) {
  const root = new Item("bin", "root", null);
  const bin = new Item("bin", "Footage", root);
  root.children.push(bin);
  const state = { selection: [bin], tab: [] };
  const project = {
    guid: "p1",
    getRootItem: async () => root,
    lockedAccess: (cb) => cb(),
    executeTransaction: (cb) => { cb({ addAction: (a) => a() }); return true; },
    importFiles: async (paths, suppressUI, target) => {
      if (paths.some((p) => corrupt.some((c) => p.endsWith(c)))) return false;
      paths.forEach((p) => target.children.push(new Item("clip", p.split("/").pop(), target, p)));
      return true;
    },
  };
  const ppro = {
    ClipProjectItem: { cast: (i) => (i.kind === "bin" ? null : i) },
    FolderItem: { cast: (i) => { if (i.kind !== "bin") throw new Error("not a bin"); return i; } },
    ProjectItem: { cast: (i) => i, TYPE_BIN: 2, TYPE_ROOT: 3 },
    ProjectUtils: {
      getProjectViewIds: async () => ["main", "tab"],
      getProjectFromViewId: async () => project,
      getSelectionFromViewId: async (v) => ({ getItems: async () => (v === "main" ? state.selection : state.tab) }),
    },
  };
  return { ppro, root, bin, state, project, importer: createImporter(ppro, { settleMs }) };
}

test("imports supported media and mirrors subfolders as bins", async () => {
  const p = premiere();
  const card = mount(dir("Shoot", file("b.MOV"), file("a.mp4"), file("notes.txt"), file("a.wav 48000.pek"), file("._a.mp4"),
    dir("Day 1", file("c.wav"), dir("Cam B", file("d.mxf"))),
    dir("Empty"), dir("Docs", file("x.pdf")),
    dir("Adobe Premiere Pro Video Previews", file("render.mov"))));
  const r = await p.importer.importFolder(p.project, p.bin, card);
  assert.deepEqual(p.bin.tree(), ["a.mp4", "b.MOV", { "Day 1": ["c.wav", { "Cam B": ["d.mxf"] }] }]);
  assert.equal(r.imported, 4);
  assert.equal(r.unsupported, 2);
});

test("second click imports only what is new and reuses bins", async () => {
  const p = premiere();
  const card = mount(dir("Shoot", dir("Day 1", file("a.mp4"))));
  await p.importer.importFolder(p.project, p.bin, card);
  card.children[0].children.push(file("b.mp4"));
  mount(card);
  const r = await p.importer.importFolder(p.project, p.bin, card);
  assert.equal(r.imported, 1);
  assert.equal(r.alreadyInProject, 1);
  assert.deepEqual(p.bin.tree(), [{ "Day 1": ["a.mp4", "b.mp4"] }]);
});

test("skips media already used in another bin, and differing Unicode forms", async () => {
  const p = premiere();
  p.root.children.push(new Item("clip", "x", p.root, "/Volumes/Shoot/café.mp4"));
  const r = await p.importer.importFolder(p.project, p.bin, mount(dir("Shoot", file("café.mp4"))));
  assert.equal(r.imported, 0);
  assert.equal(r.alreadyInProject, 1);
});

test("holds back files that are still copying", async () => {
  const p = premiere();
  const card = mount(dir("Shoot", file("ok.mp4"), file("growing.mp4", { growing: true }),
    file("finder.mp4", { created: new Date("1984-01-24T08:00:00Z") }), file("empty.mp4", { size: 0 })));
  const r = await p.importer.importFolder(p.project, p.bin, card);
  assert.deepEqual(p.bin.tree(), ["ok.mp4"]);
  assert.deepEqual(r.copying.sort(), ["empty.mp4", "finder.mp4", "growing.mp4"]);
});

test("a corrupt file does not block the others", async () => {
  const p = premiere({ corrupt: ["bad.mp4"] });
  const card = mount(dir("Shoot", file("a.mp4"), file("bad.mp4"), file("c.mp4")));
  const r = await p.importer.importFolder(p.project, p.bin, card);
  assert.deepEqual(p.bin.tree(), ["a.mp4", "c.mp4"]);
  assert.deepEqual(r.failed, ["bad.mp4"]);
  assert.equal(r.imported, 2);
});

test("target bin follows selection in the project panel and in bin tabs", async () => {
  const p = premiere();
  const sfx = new Item("bin", "SFX", p.root);
  const click = new Item("clip", "click.wav", sfx, "/click.wav");
  const whoosh = new Item("clip", "whoosh.wav", sfx, "/whoosh.wav");
  sfx.children.push(click, whoosh);
  p.root.children.push(sfx);
  const tracker = createBinTracker(p.ppro);
  const target = async () => (await tracker.update(p.project)).current?.names.join("/");

  assert.equal(await target(), "Footage");
  p.state.tab = [click, whoosh]; // clips selected inside the "Bin: SFX" tab
  assert.equal(await target(), "SFX");
  p.state.tab = []; // deselecting keeps the target
  assert.equal(await target(), "SFX");
  p.state.tab = [click, p.bin]; // an ambiguous selection changes nothing
  assert.equal(await target(), "SFX");
});

test("a manual pick stands until the selection changes, and works with no selection", async () => {
  const p = premiere();
  p.state.selection = [];
  const tracker = createBinTracker(p.ppro);
  const { bins, current } = await tracker.update(p.project);
  assert.equal(current, null);
  assert.deepEqual(bins.map((b) => b.names.join("/")), ["", "Footage"]);
  tracker.pick(bins[0].id);
  assert.deepEqual((await tracker.update(p.project)).current.names, []);
  p.state.selection = [p.bin];
  assert.deepEqual((await tracker.update(p.project)).current.names, ["Footage"]);
});

test("finds bins created after the list was built, and drops deleted ones", async () => {
  const p = premiere();
  const tracker = createBinTracker(p.ppro);
  await tracker.update(p.project);
  const fresh = new Item("bin", "New", p.root);
  p.root.children.push(fresh);
  p.state.selection = [fresh];
  assert.deepEqual((await tracker.update(p.project)).current.names, ["New"]);
  p.root.children.pop();
  await tracker.rebuild(p.project);
  assert.equal(tracker.current(), null);
});

test("finished files import without the still-copying wait", async () => {
  const p = premiere({ settleMs: 60000 }); // would time out if the wait applied
  const card = mount(dir("Shoot", file("a.mp4", { modified: new Date(Date.now() - 60000) })));
  const r = await p.importer.importFolder(p.project, p.bin, card);
  assert.equal(r.imported, 1);
});

test("reads sibling folders at the same time and keeps their order", async () => {
  const p = premiere();
  const names = Array.from({ length: 20 }, (_, i) => `Day ${i + 1}`);
  const card = mount(dir("Shoot", ...[...names].reverse().map((n) => dir(n, file("a.mp4")))));
  let active = 0;
  let peak = 0;
  for (const child of card.children) {
    child.getEntries = async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 10));
      active -= 1;
      return child.children;
    };
  }
  await p.importer.importFolder(p.project, p.bin, card);
  assert.deepEqual(p.bin.tree().map((b) => Object.keys(b)[0]), names);
  assert.ok(peak > 1);
});

test("re-reads the bin list after a change, but not on every check", async () => {
  const p = premiere();
  let clock = 0;
  const tracker = createBinTracker(p.ppro, () => clock);
  await tracker.update(p.project);
  p.root.children.push(new Item("bin", "New", p.root));
  const count = async () => (await tracker.update(p.project)).bins.length;
  tracker.invalidate();
  clock = 1000;
  assert.equal(await count(), 2);
  clock = 6000;
  assert.equal(await count(), 3);
});
