// Content script that runs ONLY on the web app (see manifest.json).
// It is the bridge between the extension and the page:
//   extension  --chrome.runtime-->  bridge.js  --window.postMessage-->  app
// The page itself has no access to chrome.* APIs.

const SOURCE = "note-editor-extension";
let appReady = false;

async function deliver() {
  if (!appReady) return;
  const captures = await chrome.runtime.sendMessage({ type: "take-captures" });
  for (const capture of captures ?? []) {
    // Target our own origin, so the message never leaves this page.
    window.postMessage({ source: SOURCE, type: "capture", capture }, location.origin);
  }
}

// The app announces itself when its listener is set up. Until then
// we hold the captures back, so none arrive before anyone is listening.
window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  if (event.data?.source !== "note-editor-app" || event.data?.type !== "ready") return;
  appReady = true;
  deliver();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "captures-waiting") deliver();
  // Notes changed elsewhere (for the app in the overlay panel).
  if (msg?.type === "db-changed") {
    window.postMessage({ source: SOURCE, type: "db-changed" }, location.origin);
  }
  // A link to this page was clicked elsewhere: show the note it belongs to.
  if (msg?.type === "show-note") {
    window.postMessage({ source: SOURCE, type: "show-note", noteId: msg.noteId }, location.origin);
  }
  // The "window" button in the panel's bar (overlay.js, background.js).
  if (msg?.type === "to-window") {
    window.postMessage({ source: SOURCE, type: "to-window" }, location.origin);
  }
});

// How see-through the panel is, set on the app's settings page. The panel
// keeps it in chrome.storage with its place and size ("overlayBox"), and
// overlay.js follows changes there in every tab. A content script may use
// chrome.storage itself, so no round trip through background.js.
const OVERLAY_DEFAULT_OPACITY = 0.9; // as DEFAULTS in overlay.js
async function tellOpacity() {
  const { overlayBox } = await chrome.storage.local.get("overlayBox");
  const opacity = overlayBox?.opacity ?? OVERLAY_DEFAULT_OPACITY;
  window.postMessage({ source: SOURCE, type: "panel-opacity", opacity }, location.origin);
}
window.addEventListener("message", async (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.source !== "note-editor-app") return;
  if (data.type === "get-panel-opacity") tellOpacity();
  if (data.type === "set-panel-opacity") {
    // The same limits as the slider used to have.
    const opacity = Number(data.opacity);
    if (!Number.isFinite(opacity) || opacity < 0.3 || opacity > 1) return;
    const { overlayBox } = await chrome.storage.local.get("overlayBox");
    await chrome.storage.local.set({ overlayBox: { ...overlayBox, opacity } });
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "overlayBox" in changes) tellOpacity();
});

// The app in the overlay panel reads and writes notes through the
// extension (see app/src/remote.ts): pass requests on, answers back.
window.addEventListener("message", async (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.source !== "note-editor-app" || data?.type !== "db") return;
  let answer;
  try {
    answer = await chrome.runtime.sendMessage({ type: "db", id: data.id, op: data.op, args: data.args });
  } catch (error) {
    answer = { error: String(error) };
  }
  window.postMessage({ source: SOURCE, type: "db-result", id: data.id, ...answer }, location.origin);
});

// The app in the panel asks which note to start with, and tells which one
// it shows, so the next page in this tab can go on with it.
window.addEventListener("message", async (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.source !== "note-editor-app") return;
  if (data.type === "panel-note") {
    chrome.runtime.sendMessage({ type: "panel-note", noteId: data.noteId }).catch(() => {});
  }
  if (data.type === "panel-start") {
    const answer = await chrome.runtime.sendMessage({ type: "panel-start" }).catch(() => null);
    window.postMessage({ source: SOURCE, type: "start-note", noteId: answer?.noteId ?? null }, location.origin);
  }
});

// The button that switches between the panel and a window of its own.
window.addEventListener("message", async (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.source !== "note-editor-app" || data?.type !== "switch-mode") return;
  const request = { type: "switch-mode", to: data.to, noteId: data.noteId };
  const switched = await chrome.runtime.sendMessage(request).catch(() => false);
  window.postMessage({ source: SOURCE, type: "mode-switched", id: data.id, switched: switched === true }, location.origin);
});

// The app opened or closed something beside the note, and wants its window
// that much wider (the panel hears it directly, see overlay.js).
window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.source !== "note-editor-app" || data?.type !== "window-wider") return;
  chrome.runtime.sendMessage({ type: "window-wider", by: data.by, screen: data.screen }).catch(() => {});
});

// The app asks for merge field values: pass the question on to the
// extension and the answer back, with the app's request id.
window.addEventListener("message", async (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.source !== "note-editor-app" || data?.type !== "find-values") return;
  let answer;
  try {
    answer = await chrome.runtime.sendMessage({ type: "find-values", names: data.names ?? null });
  } catch {
    answer = { error: "no-extension" };
  }
  window.postMessage({ source: SOURCE, type: "values", id: data.id, ...answer }, location.origin);
});

// The mouse is over a merge field: show its value on the page.
window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.source !== "note-editor-app" || data?.type !== "show-source") return;
  chrome.runtime.sendMessage({ type: "show-source", name: data.name, value: data.value }).catch(() => {});
});

// The app asks which page is beside it, to link a note to it.
window.addEventListener("message", async (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.source !== "note-editor-app" || data?.type !== "which-page") return;
  let answer;
  try {
    answer = await chrome.runtime.sendMessage({ type: "which-page" });
  } catch {
    return; // no answer: the app reports that the extension is missing
  }
  window.postMessage({ source: SOURCE, type: "page", id: data.id, ...answer }, location.origin);
});

// A click on a note's link: the extension finds the tab or opens one.
window.addEventListener("message", async (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.source !== "note-editor-app" || data?.type !== "open-page") return;
  try {
    const answer = await chrome.runtime.sendMessage({ type: "open-page", url: data.url, noteId: data.noteId });
    if (answer?.ok) window.postMessage({ source: SOURCE, type: "page-opened", id: data.id }, location.origin);
  } catch {
    // no answer: the app opens the page itself
  }
});

// Writing the open page into another system's text field (see
// app/src/capture.ts): "current-page" keeps the extension's copy of the
// text up to date for the shortcut; "insert-page" is the app's button.
window.addEventListener("message", async (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.source !== "note-editor-app") return;
  if (typeof data.text !== "string" || typeof data.html !== "string") return;
  if (data.type === "current-page") {
    chrome.runtime.sendMessage({ type: "current-page", text: data.text, html: data.html }).catch(() => {});
  }
  if (data.type === "insert-page") {
    let answer;
    try {
      answer = await chrome.runtime.sendMessage({ type: "insert-page", text: data.text, html: data.html });
    } catch {
      return; // no answer: the app reports that the extension is missing
    }
    window.postMessage({ source: SOURCE, type: "insert-result", id: data.id, ...answer }, location.origin);
  }
});

// Tell the app the extension is installed (it may already be listening).
window.postMessage({ source: SOURCE, type: "hello" }, location.origin);

// Ctrl held in the editor: let the extension show the preview in the window
// the mouse is over. Only the key state is sent, nothing the user types.
document.addEventListener("keydown", (e) => {
  if (!e.repeat) tellCtrl(e);
}, true);
document.addEventListener("keyup", (e) => {
  tellCtrl(e);
}, true);
// Shift only matters together with Ctrl (the frame then shows a field).
function tellCtrl(e) {
  if (e.key !== "Control" && !(e.key === "Shift" && e.ctrlKey)) return;
  chrome.runtime.sendMessage({ type: "ctrl", down: e.ctrlKey, shift: e.shiftKey }).catch(() => {});
}
window.addEventListener("blur", () => chrome.runtime.sendMessage({ type: "ctrl", down: false }).catch(() => {}));
