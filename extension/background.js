// Service worker: the only place that sees *other* pages.
// It reads the selection, then hands it to the app tab via bridge.js.

// Where the web app runs. Must match host_permissions and
// content_scripts.matches in manifest.json.
importScripts("config.js"); // APP_URL

const MENU_ID = "save-selection";
const PICK_ID = "pick-fields"; // see picker.js
const LEARNED_ID = "show-learned"; // layouts.html

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: "Gem i noter",
    contexts: ["selection"],
  });
  chrome.contextMenus.create({
    id: PICK_ID,
    title: "Lær felterne på siden",
    contexts: ["page", "link", "editable"],
  });
  chrome.contextMenus.create({
    id: LEARNED_ID,
    title: "Vis det lærte",
    contexts: ["action"], // the extension's icon
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID) saveSelection(info, tab);
  if (info.menuItemId === LEARNED_ID) chrome.runtime.openOptionsPage();
  if (info.menuItemId === PICK_ID && tab) {
    chrome.tabs.sendMessage(tab.id, { type: "pick-fields" }, { frameId: info.frameId ?? 0 }).catch(() => {});
  }
});

// Read the selection with line breaks intact. info.selectionText collapses
// newlines, so we prefer window.getSelection() in the page. That needs the
// "scripting" permission, but "activeTab" limits it to the tab the user just
// right-clicked. Some pages (chrome://, the PDF viewer, the Web Store) block
// scripts, so we fall back to info.selectionText there.
async function readSelection(info, tab) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [info.frameId ?? 0] },
      func: () => window.getSelection()?.toString() ?? "",
    });
    if (typeof result?.result === "string" && result.result.trim()) {
      return result.result;
    }
  } catch {
    // fall through
  }
  return info.selectionText ?? "";
}

async function saveSelection(info, tab) {
  await saveCapture(
    await readSelection(info, tab),
    tab,
    info.frameUrl || info.pageUrl || tab?.url,
  );
}

// --- Keyboard shortcut -------------------------------------------------
// pointer.js runs on every page and knows what the mouse is over. We ask it
// for the selection, or else the text under the mouse.
//
// The mouse may be over a window that does NOT have focus (e.g. the editor
// is focused and the system you read from is beside it). Mouse events still
// reach that window, so pointer.js tells us whenever the mouse enters a
// page, and we remember that frame as "lastHover".
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "save-under-pointer") saveUnderPointer(tab);
  if (command === "toggle-overlay") toggleOverlay(tab);
  // Ctrl+Shift+Space: the "Label: value" row under the mouse, as a field.
  if (command === "save-field-under-pointer") saveFieldUnderPointer();
  // Alt+Shift+V: write the open page into the text field there.
  if (command === "insert-page") insertPage();
});

async function getLastHover() {
  const { lastHover = null } = await chrome.storage.session.get("lastHover");
  return lastHover;
}

async function askFrame(tabId, frameId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "pick-text" }, { frameId });
  } catch {
    return null; // tab closed, or pointer.js not there
  }
}

async function saveUnderPointer(tab) {
  let hit = null;
  let fromTab = tab;

  // 1. The mouse is over another window/tab than the focused one: use it.
  const last = await getLastHover();
  if (last && last.tabId !== tab?.id) {
    hit = await askFrame(last.tabId, last.frameId);
    if (hit) fromTab = { id: last.tabId };
  }

  // 2. Otherwise the focused tab (all frames; the one with something answers).
  if (!hit && tab && !tab.url?.startsWith(APP_URL)) {
    try {
      hit = await chrome.tabs.sendMessage(tab.id, { type: "pick-text" });
    } catch {
      // Tab opened before the extension was installed or reloaded, so
      // pointer.js isn't there. The shortcut grants activeTab: fall back to
      // reading the selection directly.
      try {
        const [r] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => ({ text: window.getSelection()?.toString() ?? "", url: location.href, title: document.title }),
        });
        hit = r?.result;
      } catch {
        return; // pages that don't allow scripts (chrome://, Web Store, ...)
      }
    }
  }
  if (hit?.text) await saveCapture(hit.text, { ...fromTab, title: hit.title ?? fromTab.title }, hit.url);
}

// Messages from pointer.js (every page) and bridge.js (the app).
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "pointer-here" && sender.tab) {
    chrome.storage.session.set({
      lastHover: { tabId: sender.tab.id, frameId: sender.frameId ?? 0 },
    });
  }
  // Ctrl pressed/released in the app: show/hide the preview in the window
  // the mouse is over, since that window doesn't get the key events itself.
  if (msg?.type === "ctrl" && sender.url?.startsWith(APP_URL)) {
    getLastHover().then((last) => {
      if (!last) return;
      chrome.tabs
        .sendMessage(last.tabId, { type: "preview", on: !!msg.down, shift: !!msg.shift }, { frameId: last.frameId })
        .catch(() => {});
    });
  }
});

// Like saveUnderPointer, but asks pointer.js for a label and its value
// and sends them as a filled merge field. Only from the page the mouse
// was last over (that is where the row is).
async function saveFieldUnderPointer() {
  const last = await getLastHover();
  if (!last) return;
  let hit = null;
  try {
    hit = await chrome.tabs.sendMessage(last.tabId, { type: "pick-field" }, { frameId: last.frameId });
  } catch {
    return; // tab closed, or pointer.js not there
  }
  if (!hit?.name || !hit?.value) return;
  await saveCapture(`${hit.name}: ${hit.value}`, { id: last.tabId, title: hit.title }, hit.url, {
    name: String(hit.name).slice(0, 60),
    value: String(hit.value).slice(0, 1000),
  });
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "show-learned") chrome.runtime.openOptionsPage();
});

// field: { name, value } when the capture is a merge field (Ctrl+Shift+Space).
async function saveCapture(text, tab, url, field = null) {
  const capture = {
    id: crypto.randomUUID(),
    text: String(text ?? "").slice(0, 100_000),
    title: String(tab?.title ?? "").slice(0, 500),
    url: String(url || tab?.url || ""),
    capturedAt: new Date().toISOString(),
    ...(field ? { field } : {}),
  };
  if (!capture.text.trim()) return;

  // Put it in a queue first, so nothing is lost if the app is not open yet
  // or the service worker is stopped. bridge.js empties the queue.
  const { pending = [] } = await chrome.storage.session.get("pending");
  pending.push(capture);
  await chrome.storage.session.set({ pending });

  // The overlay panel is showing on the page the capture came from: the
  // app is right there, so hand it the queue without switching tabs.
  if (tab?.id >= 0 && (await overlayShowing(tab.id))) {
    chrome.tabs.sendMessage(tab.id, { type: "captures-waiting" }).catch(() => {});
    return;
  }

  const [appTab] = await chrome.tabs.query({ url: APP_URL + "*" });
  if (appTab) {
    await chrome.tabs.update(appTab.id, { active: true });
    await chrome.windows.update(appTab.windowId, { focused: true });
    // Nudge the bridge. If it is not listening (tab still loading), it will
    // pick the queue up itself when it starts.
    chrome.tabs.sendMessage(appTab.id, { type: "captures-waiting" }).catch(() => {});
    return;
  }
  // The app isn't open anywhere: open the panel on the page, so you stay
  // where you are. The app in it empties the queue when it starts.
  if (tab?.id >= 0 && (await setPanel(tab.id, { open: true }))) return;
  await chrome.tabs.create({ url: APP_URL });
}

// bridge.js asks for the queue and takes it in one step.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "take-captures") return;
  // Only the app's own bridge may empty the queue.
  if (!sender.url?.startsWith(APP_URL)) return;
  chrome.storage.session.get("pending").then(async ({ pending = [] }) => {
    await chrome.storage.session.set({ pending: [] });
    sendResponse(pending);
  });
  return true; // keep sendResponse alive for the async answer
});

// --- Merge fields: values from the page beside the editor -------------
// The app (via bridge.js) sends the names of the merge fields in the open
// note. We ask the page the mouse was last over (the same one Ctrl+Space
// reads from) to find "Name: value" pairs, and answer with what was found.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "find-values") return;
  if (!sender.url?.startsWith(APP_URL)) return; // only the app may ask
  findValues(msg.names, sender).then(sendResponse);
  return true; // keep sendResponse alive for the async answer
});

// The tab the app belongs with: the page under the panel, or, from the
// app's own window, the one the mouse was last over.
async function tabBeside(sender) {
  if (sender.tab && !sender.tab.url?.startsWith(APP_URL)) return sender.tab.id;
  return (await getLastHover())?.tabId;
}

// All frames in the page get the question, and each that found something
// sends its values. We can't know how many frames there are, so we wait a
// moment for them to begin, and then until those that did are done.
const FRAMES_WAIT_MS = 300;
const FRAMES_MAX_MS = 2500; // the app gives up after 3 seconds
const searches = new Map(); // id -> { tabId, busy, fields: Map(name -> options) }

// names: null asks for all fields on the page.
async function findValues(names, sender) {
  if (names !== null && !Array.isArray(names)) return { error: "bad-request" };
  const tabId = await tabBeside(sender);
  if (tabId === undefined) return { error: "no-page" };
  const id = crypto.randomUUID();
  const search = { tabId, busy: 0, fields: new Map() };
  searches.set(id, search);
  chrome.tabs
    .sendMessage(tabId, {
      type: "find-values",
      id,
      names: names && names.filter((n) => typeof n === "string").slice(0, 200),
    })
    .catch(() => {}); // nobody answers this one, or the tab is gone
  const started = Date.now();
  do await new Promise((resolve) => setTimeout(resolve, FRAMES_WAIT_MS));
  while (search.busy > 0 && Date.now() - started < FRAMES_MAX_MS);
  searches.delete(id);
  return { fields: [...search.fields].map(([name, options]) => ({ name, options })) };
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== "values-found") return;
  const search = searches.get(msg.id);
  if (!search || search.tabId !== sender.tab?.id) return;
  if (msg.searching) search.busy++;
  if (!Array.isArray(msg.fields)) return;
  search.busy--;
  for (const { name, options } of msg.fields) {
    const all = search.fields.get(name) ?? [];
    search.fields.set(name, all);
    for (const option of options) {
      if (!all.some((o) => o.value === option.value)) all.push(option);
    }
  }
});

// The mouse is over a field in the app: show on the page where its value
// came from, or would come from. Without a name: stop showing it.
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== "show-source" || !sender.url?.startsWith(APP_URL)) return;
  tabBeside(sender).then((tabId) => {
    if (tabId === undefined) return;
    const message = { type: "show-source", name: msg.name, value: msg.value };
    chrome.tabs.sendMessage(tabId, message).catch(() => {});
  });
});

// --- Linking a note to a page -------------------------------------------
// The app's link button asks which page is beside it: the one under the
// panel, or (from the app's own tab) the one the mouse was last over.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "which-page") return;
  if (!sender.url?.startsWith(APP_URL)) return; // only the app may ask
  tabBeside(sender).then(whichPage).then(sendResponse);
  return true; // answer later
});

async function whichPage(tabId) {
  if (tabId === undefined) return { error: "no-page" };
  try {
    // Frame 0 is the page itself, not a frame inside it: its address is the
    // one that can be opened again. (We may not read tab.url ourselves.)
    return await chrome.tabs.sendMessage(tabId, { type: "page-info" }, { frameId: 0 });
  } catch {
    return { error: "no-page" }; // tab closed, or pointer.js not there
  }
}

// A click on a note's link: go to the tab that already shows the page, or
// else open it in a new one, and show the note there in the panel.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "open-page") return;
  if (!sender.url?.startsWith(APP_URL) || !sender.tab) return; // only the app may ask
  if (!/^https?:\/\//.test(msg.url)) return;
  openPage(msg.url, sender.tab, isNoteId(msg.noteId) ? msg.noteId : null).then(() => sendResponse({ ok: true }));
  return true; // answer later
});

async function openPage(url, fromTab, noteId) {
  // We may not read the tabs' addresses (that takes another permission),
  // so we ask the pages themselves. A tab that doesn't answer, e.g. because
  // Chrome has put it to sleep, counts as not having the page.
  const showsPage = async (tab) => {
    const info = await Promise.race([
      chrome.tabs.sendMessage(tab.id, { type: "page-info" }, { frameId: 0 }).catch(() => null),
      new Promise((resolve) => setTimeout(resolve, 500)),
    ]);
    return info?.url === url;
  };
  const tabs = await chrome.tabs.query({});
  const shows = await Promise.all(tabs.map(showsPage));
  const matches = tabs.filter((_, i) => shows[i]);
  // Open more than once: the tab you are in, else one in the same window.
  const found =
    matches.find((tab) => tab.id === fromTab.id) ??
    matches.find((tab) => tab.windowId === fromTab.windowId) ??
    matches[0];
  if (found) {
    await chrome.tabs.update(found.id, { active: true });
    await chrome.windows.update(found.windowId, { focused: true });
    // From the app's own tab to a page in another window: the app is still
    // there beside it, so a panel would only be in the way.
    const appBeside = fromTab.url?.startsWith(APP_URL) && found.windowId !== fromTab.windowId;
    if (!noteId || appBeside) return;
    await setPanel(found.id, { open: true, noteId });
    // Was the panel open already? Then the app in it must change note.
    chrome.tabs.sendMessage(found.id, { type: "show-note", noteId }).catch(() => {});
  } else {
    const tab = await chrome.tabs.create({ url, windowId: fromTab.windowId, index: fromTab.index + 1 });
    if (noteId) await setPanel(tab.id, { open: true, noteId });
  }
}

// --- The overlay panel (overlay.js) -------------------------------------
// Each tab has its own panel: open or not, and which note it shows. The app
// in a panel starts over on every page, so this is what lets the panel stay
// open with the same note while you move around in a tab. Kept until the
// tab or the browser is closed.
const panelKey = (tabId) => `panel:${tabId}`;

async function getPanel(tabId) {
  const key = panelKey(tabId);
  return { open: false, noteId: null, ...(await chrome.storage.session.get(key))[key] };
}

// Changes one tab's panel and tells the page. False when no page answered:
// it is still loading (then it asks by itself when it is ready), or the
// extension can't run there.
let panelWrites = Promise.resolve(); // one at a time, so none is lost
async function setPanel(tabId, change) {
  panelWrites = panelWrites
    .then(async () => {
      const panel = { ...(await getPanel(tabId)), ...change };
      await chrome.storage.session.set({ [panelKey(tabId)]: panel });
    })
    .catch(() => {});
  await panelWrites;
  if (!("open" in change)) return true;
  try {
    const message = { type: "overlay-set", open: change.open };
    return (await chrome.tabs.sendMessage(tabId, message, { frameId: 0 })) === true;
  } catch {
    return false;
  }
}

// The icon or the shortcut: shows or hides the panel in the tab you are in.
async function toggleOverlay(clickedTab) {
  const tab = clickedTab ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab || tab.url?.startsWith(APP_URL)) return; // the app itself needs no panel
  const open = !(await getPanel(tab.id)).open;
  // Nothing to see there: don't let it count as open.
  if (!(await setPanel(tab.id, { open })) && open) await setPanel(tab.id, { open: false });
}
chrome.action.onClicked.addListener(toggleOverlay);

// The panel's "window" button (overlay.js) is outside the app, in the page.
// The app in the panel gets the request through bridge.js and then does
// what its own button used to: saves, and sends "switch-mode" (below).
// Also for tests, which can't click inside the panel's bar.
async function panelToWindow(onTab) {
  const tab = onTab ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (tab) chrome.tabs.sendMessage(tab.id, { type: "to-window" }).catch(() => {});
}

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(panelKey(tabId)));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!sender.tab) return;
  // From overlay.js: is the panel open in this tab? And its x button.
  if (msg?.type === "panel-open") {
    getPanel(sender.tab.id).then((panel) => sendResponse(panel.open));
    return true; // answer later
  }
  if (msg?.type === "panel-close") setPanel(sender.tab.id, { open: false });
  // Its "window" button: asks the app in the panel to switch, as the app
  // has to save first and knows which note is open (panelToWindow).
  if (msg?.type === "panel-to-window") panelToWindow(sender.tab);
  // From the app in the panel: which note to start with, and which one it
  // shows now.
  if (!sender.url?.startsWith(APP_URL)) return;
  if (msg?.type === "panel-start") {
    getPanel(sender.tab.id).then((panel) => sendResponse({ noteId: panel.noteId }));
    return true;
  }
  if (msg?.type === "panel-note" && isNoteId(msg.noteId)) setPanel(sender.tab.id, { noteId: msg.noteId });
});

// --- Between the panel and a window of its own ---------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "switch-mode") return;
  if (!sender.url?.startsWith(APP_URL) || !sender.tab || !isNoteId(msg.noteId)) return;
  const switchMode = msg.to === "window" ? toWindow : toPanel;
  switchMode(sender.tab, msg.noteId).then(sendResponse, () => sendResponse(false));
  return true; // answer later
});

// From the panel: shows the app, with the same note, in a window without tabs, and closes the
// panel. Is the app open already, that copy is used, so there is never more
// than one for captures to land in; sharing a window with other tabs, it is
// taken out of it.
async function toWindow(pageTab, noteId) {
  const around = await chrome.windows.get(pageTab.windowId);
  const openWindow = (content) => {
    const options = { type: "popup", width: 460, height: 640, ...content };
    // Over the right side of the page. Chrome refuses a place that is
    // mostly off the screen; then it picks one itself.
    const left = around.left + around.width - options.width - 40;
    return chrome.windows
      .create({ ...options, left, top: around.top + 80 })
      .catch(() => chrome.windows.create(options));
  };
  const [appTab] = await chrome.tabs.query({ url: APP_URL + "*" });
  if (appTab) {
    const beside = await chrome.tabs.query({ windowId: appTab.windowId });
    if (beside.length > 1) await openWindow({ tabId: appTab.id });
    else await chrome.windows.update(appTab.windowId, { focused: true });
    chrome.tabs.sendMessage(appTab.id, { type: "show-note", noteId }).catch(() => {});
  } else {
    await openWindow({ url: `${APP_URL}?note=${encodeURIComponent(noteId)}` });
  }
  await setPanel(pageTab.id, { open: false });
  return true;
}

// From the app's own window or tab: shows it as the panel on the page the
// mouse was last over. The window is closed; a tab among others stays.
async function toPanel(appTab, noteId) {
  const last = await getLastHover();
  if (!last) return false;
  if (!(await setPanel(last.tabId, { open: true, noteId }))) {
    await setPanel(last.tabId, { open: false });
    return false; // closed since, or a page the panel can't be on
  }
  chrome.tabs.sendMessage(last.tabId, { type: "show-note", noteId }).catch(() => {});
  const page = await chrome.tabs.update(last.tabId, { active: true });
  await chrome.windows.update(page.windowId, { focused: true });
  const { type } = await chrome.windows.get(appTab.windowId);
  if (type === "popup") await chrome.tabs.remove(appTab.id);
  return true;
}

// The app's own window gets wider while something is open beside the note, and
// goes back after. Only a window without tabs: an ordinary one is not ours to
// change. What was added is remembered, so your own resizing in between stays.
let widening = Promise.resolve(); // one at a time, in the order they came
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== "window-wider") return;
  if (!sender.url?.startsWith(APP_URL) || !sender.tab || sender.frameId !== 0) return;
  const { by, screen } = msg;
  if (![by, screen?.left, screen?.width].every(Number.isFinite) || by < 0 || by > 1000) return;
  widening = widening.then(() => widenWindow(sender.tab.windowId, by, screen)).catch(() => {});
});

async function widenWindow(windowId, by, screen) {
  const key = `wider:${windowId}`;
  const { [key]: added = { by: 0, moved: 0 } } = await chrome.storage.session.get(key);
  const now = await chrome.windows.get(windowId);
  if (now.type !== "popup" || now.state !== "normal") return;
  // As it was before, and from there: no wider than the screen, and moved to
  // the left when there isn't room to the right.
  const width = now.width - added.by;
  const left = now.left + added.moved;
  const wider = by && Math.max(0, Math.min(by, screen.width - width));
  const moved = wider && Math.max(0, left + width + wider - (screen.left + screen.width));
  if (wider === added.by && moved === added.moved) return;
  await chrome.windows.update(windowId, { width: width + wider, left: left - moved });
  if (wider) await chrome.storage.session.set({ [key]: { by: wider, moved } });
  else await chrome.storage.session.remove(key);
}

chrome.windows.onRemoved.addListener((windowId) => chrome.storage.session.remove(`wider:${windowId}`));

function isNoteId(value) {
  return typeof value === "string" && value.length <= 100;
}

// --- The panel's notes database --------------------------------------
// The app in the panel can't open the notes database itself (Chrome gives
// a frame inside another site its own storage). It sends its requests
// here; we pass them to a hidden offscreen page, where a copy of the app
// in "store mode" uses the real database (see app/src/remote.ts).
let creatingOffscreen = null;
async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  // While it is being created it is in the list already, but doesn't listen
  // yet: a request sent then would be lost. So wait for that to finish.
  if (existing.length && !creatingOffscreen) return;
  creatingOffscreen ??= chrome.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: ["IFRAME_SCRIPTING"],
      justification: "Gives the notes panel access to the app's notes database.",
    })
    .finally(() => (creatingOffscreen = null));
  await creatingOffscreen;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "db" && !msg.target) {
    if (!sender.url?.startsWith(APP_URL)) return; // only the app may ask
    ensureOffscreen()
      .then(() => chrome.runtime.sendMessage({ ...msg, target: "offscreen" }))
      .then((answer) => {
        // A panel saved something: the panels in other tabs must hear it
        // too. (The app's own tab hears it from the store copy.)
        if (!msg.op.startsWith("get") && !answer?.error) tellPanels(sender.tab?.id);
        return answer;
      })
      .then(sendResponse, (error) => sendResponse({ error: String(error) }));
    return true; // answer later
  }
  // The app's tab changed a note: tell every tab, so the panels reload.
  // (Only the bridge in an app frame listens for this.)
  if (msg?.type === "store-changed") tellPanels();
});

// exceptTab: the tab whose panel made the change; it knows already.
async function tellPanels(exceptTab) {
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id !== exceptTab) chrome.tabs.sendMessage(tab.id, { type: "db-changed" }).catch(() => {});
  }
}

// Whether a tab's page shows the panel right now (pages where the
// extension can't run, like chrome://, never do).
async function overlayShowing(tabId) {
  try {
    return (await chrome.tabs.sendMessage(tabId, { type: "overlay-showing" }, { frameId: 0 })) === true;
  } catch {
    return false;
  }
}

// --- Writing the open page into another system ----------------------
// The app keeps us up to date with the open page's finished text (merge
// fields filled in). The shortcut, or the app's button, sends it to the
// page the mouse was last over, where pointer.js puts it into the text
// field under the mouse, or else the one last clicked in.
const MAX_TEXT = 100_000;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "current-page" && msg?.type !== "insert-page") return;
  if (!sender.url?.startsWith(APP_URL)) return; // only the app may send
  const page = { text: String(msg.text).slice(0, MAX_TEXT), html: String(msg.html).slice(0, MAX_TEXT * 2) };
  if (msg.type === "current-page") {
    chrome.storage.session.set({ currentPage: page });
    return;
  }
  // The button in the floating panel: write into the page under the panel.
  const panelTab = sender.tab && !sender.tab.url?.startsWith(APP_URL) ? sender.tab.id : null;
  insertIntoPage(page, panelTab).then(sendResponse);
  return true; // answer later
});

async function insertPage() {
  const { currentPage = null } = await chrome.storage.session.get("currentPage");
  if (currentPage) await insertIntoPage(currentPage);
}

// tabId: the tab to write into (the panel's); else where the mouse was.
async function insertIntoPage(page, tabId = null) {
  let last = await getLastHover();
  if (tabId !== null && last?.tabId !== tabId) last = { tabId, frameId: 0 };
  if (!last) return { error: "no-page" };
  try {
    const answer = await chrome.tabs.sendMessage(
      last.tabId,
      { type: "insert-text", text: page.text, html: page.html },
      { frameId: last.frameId },
    );
    return answer ?? { error: "no-field" };
  } catch {
    return { error: "no-page" }; // tab closed, or pointer.js not there
  }
}

// Exposed for automated tests, which cannot click a context menu.
self.saveSelection = saveSelection;
self.saveUnderPointer = saveUnderPointer;
self.saveFieldUnderPointer = saveFieldUnderPointer;
self.toggleOverlay = toggleOverlay;
self.insertPage = insertPage;
self.panelToWindow = panelToWindow;
