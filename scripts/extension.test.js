const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { runInNewContext } = require("node:vm");
const { setImmediate } = require("node:timers/promises");
const path = require("node:path");
const os = require("node:os");

const root = path.resolve(__dirname, "..");
const pkg = require("../package.json");
const source = readFileSync(path.resolve(root, pkg.main), "utf8");

test("the distributed VSIX matches the manifest and executable source", () => {
  const vsix = path.join(root, "dist", pkg.name + "-" + pkg.version + ".vsix");
  const read = file => execFileSync("unzip", ["-p", vsix, "extension/" + file], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(read("package.json")), pkg);
  assert.equal(read("extension.js"), source);
});

// Drive activation without a real editor, timers, disk state or a child process.
async function open({ mode, scheme = "file", enabled = true, folders = [] }) {
  const commands = [];
  const timers = [];
  const listen = () => ({ dispose() {} });
  const file = fsPath => ({ scheme, fsPath });
  const api = {
    Uri: { file },
    window: {
      activeTextEditor: { document: { uri: file("/example/a folder/notes.txt") } },
      onDidChangeActiveTextEditor: listen,
      tabGroups: { onDidChangeTabs: listen }
    },
    workspace: {
      workspaceFolders: folders,
      onDidOpenTextDocument: listen,
      getConfiguration: () => ({ get: (k, fallback) => ({ enabled, rootMode: mode, closeAuxiliaryUi: false })[k] ?? fallback })
    },
    commands: { executeCommand: async (name, uri, options) => commands.push([name, uri.fsPath, options.forceNewWindow]) }
  };
  const missing = async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); };
  const modules = {
    vscode: api, path, os, fs: { existsSync: () => false },
    "fs/promises": { readFile: missing, unlink: missing, mkdir: async () => {}, appendFile: async () => {} },
    child_process: {}
  };
  const entry = { exports: {} };
  const errors = [];
  runInNewContext(source, {
    module: entry, require: name => modules[name], setTimeout: fn => timers.push(fn),
    console: { log: (msg, data) => { if (msg.endsWith(" failed")) errors.push(data); }, error: (...args) => errors.push(args) }
  });
  entry.exports.activate({
    subscriptions: [], globalStorageUri: file("/mock-storage"),
    globalState: { get: () => undefined, update: async () => {} }
  });
  assert.ok(timers.length);
  for (const callback of timers.splice(0)) {
    callback();
    await setImmediate();
  }
  assert.deepEqual(errors, []);
  return commands;
}

test("standalone files open one workspace in the current window", async () => {
  for (const [mode, folder] of [[undefined, "/example/a folder"], ["home", os.homedir()], ["filesystemRoot", "/"]]) {
    assert.deepEqual(await open({ mode }), [["vscode.openFolder", folder, false]]);
  }
});

test("existing workspaces, disabled settings and remote documents never launch a folder", async () => {
  for (const options of [{ folders: [{ uri: { fsPath: "/existing" } }] }, { enabled: false }, { scheme: "vscode-remote" }]) {
    assert.deepEqual(await open(options), []);
  }
});
