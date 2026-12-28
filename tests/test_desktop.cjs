const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");

async function desktop(platform = "darwin", lock = true, ready = true, argv = [], locale = "zh-CN") {
  const app = new EventEmitter();
  Object.assign(app, {
    setPath() {}, getPath: () => "/tmp", getLocale: () => locale, isPackaged: true,
    requestSingleInstanceLock: () => lock, whenReady: () => Promise.resolve(), isReady: () => true,
    setAsDefaultProtocolClient(scheme) { this.protocol = scheme; },
    quit() { this.quitCalled = true; this.emit("before-quit", { preventDefault() {} }); },
    relaunch() { this.relaunched = true; }, exit() { this.exited = true; },
  });
  const windows = [], launches = [], menus = [], stages = [], errors = [], timers = [], handlers = new Map();
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, fn) => handlers.set(name, fn);
  class Window extends EventEmitter {
    constructor() {
      super();
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.mainFrame = { url: "http://127.0.0.1:9876/" };
      this.webContents.isDestroyed = () => false;
      this.webContents.executeJavaScript = async (code) => {
        const match = String(code).match(/window\.location\.href = ("[^"]+")/);
        if (match) this.url = JSON.parse(match[1]);
      };
      this.webContents.send = channel => { queueMicrotask(() => ipcMain.emit("easyread:page-saved", { sender: this.webContents, senderFrame: this.webContents.mainFrame })); };
      windows.push(this);
    }
    static getAllWindows() { return windows.filter(w => !w.closed); }
    async loadURL(url) { this.url = url; }
    show() { this.shown = true; }
    focus() { this.focused = true; }
    isMinimized() { return false; }
    isDestroyed() { return Boolean(this.closed); }
    close() { this.closed = true; this.emit("closed"); }
  }
  const Menu = {
    buildFromTemplate(items) { return { items, popup() { menus.push(items); } }; },
    setApplicationMenu(menu) { app.menu = menu; },
  };
  const childProcess = {
    execFileSync: () => "__PATH__/usr/bin:/bin__PATH__",
    spawn(command, args, options) {
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.kill = () => { child.killed = true; child.emit("exit", 0, "SIGTERM"); };
      launches.push({ command, args, options, child });
      if (ready) queueMicrotask(() => child.stdout.emit("data", "PaperRead 已啟動：http://127.0.0.1:9876\n"));
      return child;
    },
  };
  const proc = new EventEmitter();
  Object.assign(proc, { platform, env: {}, resourcesPath: "/tmp/Resources", argv: ["EasyRead.exe", ...argv] });
  const fakeRequire = name => name === "electron" ? { app, BrowserWindow: Window, Menu, ipcMain, dialog: { showErrorBox(_title, message) { errors.push(message); }, showOpenDialog: async () => ({ canceled: false, filePaths: ["/tmp/chosen"] }) }, shell: {} }
    : name === "child_process" ? childProcess : name === "fs" ? { existsSync: () => true }
    : name === "http" ? { request(url, options, callback) {
      const req = new EventEmitter(); req.setTimeout = () => {}; req.end = () => queueMicrotask(() => {
        const res = new EventEmitter(); res.statusCode = 200; res.setEncoding = () => {}; callback(res);
        res.emit("data", JSON.stringify(url.pathname === "/api/library" ? { token: "test-token" } : { ok: true }));
        res.emit("end");
        if (url.pathname === "/api/shutdown") launches[launches.length - 1].child.kill();
      }); return req;
    } }
    : name === "./startup-feedback.cjs" ? { ...require("../electron/startup-feedback.cjs"), mark(_app, stage) { stages.push(stage); }, loginShellPath: async () => "/usr/bin:/bin", logTail: (folder) => "\n" + folder + " log" }
    : name === "./desktop-updates.cjs" ? { registerUpdates() {} }
    : name === "./desktop-tabs.cjs" ? require("../electron/desktop-tabs.cjs")
    : name === "./deep-link.cjs" ? require("../electron/deep-link.cjs")
    : name === "electron-updater" ? { autoUpdater: {} }
    : name === "./window-state.cjs" ? { options: () => ({ opts: { width: 1440, height: 960 }, maximized: false }), track() {} }
    : require(name);
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.cjs"), "utf8");
  vm.runInNewContext(source, { require: fakeRequire, process: proc, __dirname: "/tmp/electron", setTimeout: (fn, ms) => { timers.push({ fn, ms }); return setTimeout(fn, ms); }, clearTimeout, console });
  const settled = async () => {
    // createWindow awaits several microtask turns: loading screen, backend
    // readiness, and the final navigation.  Drain them so assertions observe
    // the same stable state on every runner.
    for (let i = 0; i < 4; i += 1) await new Promise(resolve => setImmediate(resolve));
  };
  await settled();
  return { app, windows, launches, menus, handlers, stages, errors, timers, settled };
}

test("macOS keeps native editing roles and offers input context actions", async () => {
  const d = await desktop();
  assert.deepEqual(Array.from(d.app.menu.items, x => x.role), ["appMenu", "editMenu", "windowMenu"]);
  d.windows[0].webContents.emit("context-menu", {}, { isEditable: true, selectionText: "", editFlags: { canPaste: true } });
  assert.ok(d.menus[0].some(x => x.role === "paste" && x.enabled));
  d.app.quit();
});

test("reopening a macOS window reuses one backend, even during repeated activation", async () => {
  const d = await desktop();
  assert.equal(d.launches[0].command, path.join("/tmp/Resources", "backend", "easyread-backend", "easyread-backend"));
  d.windows[0].close();
  d.app.emit("activate"); d.app.emit("activate");
  await d.settled();
  assert.equal(d.launches.length, 1);
  assert.equal(d.windows.length, 2);
  d.app.emit("second-instance");
  assert.equal(d.windows[1].focused, true);
  d.app.quit();
  await d.settled();
  assert.equal(d.launches[0].child.killed, true);
});

test("a second app instance exits before starting a backend", async () => {
  const d = await desktop("darwin", false);
  assert.equal(d.app.quitCalled, true);
  assert.equal(d.launches.length, 0);
});

test("Windows retains its existing menu behavior", async () => {
  const d = await desktop("win32");
  assert.equal(d.app.menu, null);
  d.app.quit();
});

test("the startup window is visible while the backend is still starting", async () => {
  const d = await desktop("darwin", true, false);
  assert.equal(d.windows.length, 1);
  assert.equal(d.windows[0].shown, true);
  assert.match(d.windows[0].url, /^data:text\/html/);
  assert.ok(d.stages.indexOf("startup-window-visible") < d.stages.indexOf("backend-spawn"));
  d.launches[0].child.stdout.emit("data", "PaperRead 已啟動：http://127.0.0.1:9876\n");
  await d.settled();
  assert.equal(d.windows[0].url, "http://127.0.0.1:9876/web/tabs.html");
  assert.ok(d.stages.includes("library-loaded"));
  d.app.quit(); await d.settled();
});

test("login shell discovery yields without blocking and tolerates shell errors", async () => {
  const { loginShellPath } = require("../electron/startup-feedback.cjs");
  let callback;
  const pending = loginShellPath("darwin", "/bin/zsh", (_shell, _args, options, done) => {
    assert.equal(options.timeout, 5000); callback = done;
  });
  assert.ok(pending instanceof Promise);
  callback(null, "noise\n__PATH__/usr/local/bin:/usr/bin__PATH__\n");
  assert.equal(await pending, "/usr/local/bin:/usr/bin");
  assert.equal(await loginShellPath("darwin", "/bin/zsh", (_s, _a, _o, done) => done(new Error("timeout"))), "");
  assert.equal(await loginShellPath("win32", "", () => { throw new Error("unexpected shell"); }), "");
});


test("cloud library IPC restricts folder picking and relaunch to the local main frame", async () => {
  const d = await desktop();
  const sender = d.windows[0].webContents;
  const event = { sender, senderFrame: sender.mainFrame };
  assert.equal(await d.handlers.get("easyread:pick-folder")(event), "/tmp/chosen");
  await assert.rejects(d.handlers.get("easyread:pick-folder")({ sender: {}, senderFrame: sender.mainFrame }), /Untrusted/);
  await assert.rejects(d.handlers.get("easyread:pick-folder")({ sender, senderFrame: { url: "https://example.com" } }), /Untrusted/);
  await d.handlers.get("easyread:relaunch")(event);
  assert.equal(d.launches[0].child.killed, true);
  assert.equal(d.app.relaunched, true);
  assert.equal(d.app.exited, true);
});

const SHA = "a".repeat(64);

test("a slow backend gets two minutes, and a failed start shows the end of its log", async () => {
  const slow = await desktop("win32", true, false);
  const limit = slow.timers.find(t => t.ms >= 30000);
  assert.equal(limit.ms, 120000);
  limit.fn();
  await slow.settled();
  assert.match(slow.errors[0], /啟動逾時/);
  assert.match(slow.errors[0], /PaperRead log$/);
  slow.app.quit(); await slow.settled();

  const crashed = await desktop("win32", true, false);
  crashed.launches[0].child.stderr.emit("data", "ImportError: numpy");
  crashed.launches[0].child.emit("exit", 1, null);
  await crashed.settled();
  assert.match(crashed.errors[0], /code=1[^]*ImportError: numpy[^]*PaperRead log$/);
  crashed.app.quit(); await crashed.settled();
});

test("the log tail skips lines from an earlier run", () => {
  const { logTail } = require("../electron/startup-feedback.cjs");
  const folder = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "paperread-log-"));
  try {
    const file = path.join(folder, "easyread.log");
    assert.equal(logTail(folder, 0, true), "");
    fs.writeFileSync(file, Array.from({ length: 20 }, (_, i) => "line " + i).join("\r\n") + "\r\n");
    const tail = logTail(folder, 0, true);
    assert.ok(tail.includes(file) && tail.includes("line 12\n") && tail.endsWith("line 19") && !tail.includes("line 11"));
    assert.equal(logTail(folder, fs.statSync(file).mtimeMs + 1000, true), "");
  } finally { fs.rmSync(folder, { recursive: true }); }
});

test("paper links open the paper once the backend is ready", async () => {
  const d = await desktop("win32", true, true, [`easyread://open?sha256=${SHA}&block=p3-2`]);
  await d.settled();
  assert.equal(d.app.protocol, "paperread");
  assert.equal(d.windows[0].url, `http://127.0.0.1:9876/web/tabs.html?open=%2Fopen%3Fsha256%3D${SHA}%26block%3Dp3-2`);
  d.app.quit();
});

test("a link from a second instance reuses the open window", async () => {
  const d = await desktop("win32");
  await d.settled();
  d.app.emit("second-instance", {}, ["EasyRead.exe", "easyread://open?id=abc123def456"]);
  await d.settled();
  assert.equal(d.windows.length, 1);
  assert.equal(d.windows[0].url, "http://127.0.0.1:9876/web/tabs.html?open=%2Fopen%3Fid%3Dabc123def456");
  assert.equal(d.windows[0].focused, true);
  d.app.quit();
});

test("macOS open-url links are handled and unknown links ignored", async () => {
  const d = await desktop();
  await d.settled();
  d.app.emit("open-url", { preventDefault() {} }, "easyread://other?id=abc123def456");
  assert.equal(d.windows[0].url, "http://127.0.0.1:9876/web/tabs.html");
  d.app.emit("open-url", { preventDefault() {} }, `easyread://open?sha256=${SHA}&block=<x>`);
  await d.settled();
  assert.equal(d.windows[0].url, `http://127.0.0.1:9876/web/tabs.html?open=%2Fopen%3Fsha256%3D${SHA}`);
  d.app.quit();
});

const { shellUrl } = require("../electron/desktop-tabs.cjs");

test("desktop startup preserves the paper target inside the tab shell", () => {
  const url = new URL(shellUrl("http://127.0.0.1:8765", "/open?id=abc&block=p1"));
  assert.equal(url.pathname, "/web/tabs.html");
  assert.equal(url.searchParams.get("open"), "/open?id=abc&block=p1");
});

test("only same-origin shell children inherit desktop calls, without quit listeners", () => {
  const source = fs.readFileSync(path.join(__dirname, "../easyread/web/js/common/desktop-bridge.js"), "utf8");
  const pickFolder = () => "folder";
  for (const origin of ["http://127.0.0.1:8765", "https://example.com"]) {
    const parent = { location: { origin }, easyreadTabs: {}, easyreadDesktop: { pickFolder, onBeforeQuit() {} } };
    const window = { parent };
    vm.runInNewContext(source, { window, location: { origin: "http://127.0.0.1:8765" } });
    if (origin.startsWith("https:")) assert.equal(window.easyreadDesktop, undefined);
    else {
      assert.equal(window.easyreadDesktop.pickFolder(), "folder");
      assert.equal(window.easyreadDesktop.onBeforeQuit, undefined);
    }
  }
});

test("preload reports a failed or rejected tab save to the main process", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/preload.cjs"), "utf8");
  let bridge, listener;
  const sent = [];
  const electron = {
    contextBridge: { exposeInMainWorld(_name, value) { bridge = value; } },
    ipcRenderer: { on(_name, callback) { listener = callback; }, send(...args) { sent.push(args); }, removeListener() {} },
  };
  vm.runInNewContext(source, { require: () => electron, process: { platform: "win32" } });
  bridge.onBeforeQuit(async () => [true, false]);
  await listener();
  assert.equal(sent.at(-1)[1].ok, false);
  bridge.onBeforeQuit(async () => { throw new Error("offline"); });
  await listener();
  assert.equal(sent.at(-1)[1].error, "offline");
  bridge.onBeforeQuit(async () => [true, true]);
  await listener();
  assert.equal(sent.at(-1)[1].ok, true);
});

test("startup loading screen supports pt-BR and preserves boolean backward compatibility", async () => {
  const { loadingUrl } = require("../electron/startup-feedback.cjs");
  const decode = (u) => decodeURIComponent(u.replace(/^data:text\/html;charset=utf-8,/, ""));
  assert.match(decode(loadingUrl("pt-BR")), /<html lang="pt-BR">.*Abrindo o PaperRead.*Preparando sua biblioteca/s);
  assert.match(decode(loadingUrl(true)), /<html lang="zh-TW">.*正在開啟 PaperRead/s);
  assert.match(decode(loadingUrl(false)), /<html lang="en">.*Opening PaperRead/s);

  const d = await desktop("win32", true, false, [], "pt-BR");
  assert.match(decode(d.windows[0].url), /<html lang="pt-BR">.*Abrindo o PaperRead/s);
  assert.equal(d.launches[0].options.env.EASYREAD_SYSTEM_LANG, "pt-BR");
  d.launches[0].child.stdout.emit("data", "PaperRead 已啟動：http://127.0.0.1:9876\n");
  await d.settled();
  d.app.quit();
});

