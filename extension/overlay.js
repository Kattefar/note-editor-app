// Content script (top frame of every page except the app itself): the app
// as a floating panel over the page, so you can write notes without
// looking away from the system you read from.
//
// - Off by default. The extension icon or the shortcut (see manifest.json)
//   turns it on and off in the tab you are in. It stays on while you go
//   from page to page in that tab; background.js remembers it.
// - Drag it by its top bar and resize it from the bottom-right corner. How
//   see-through it is, is set on the app's settings page (bridge.js writes
//   it here, in "overlayBox"). All three are remembered.
// - It always stays inside the window: in a smaller one it is moved in, and
//   made smaller if needed (see place). The place and size you chose are
//   still remembered, so it goes back when there is room again.
// - The ◐ button, or Alt+Shift+D, dips the opacity by 25 percentage points,
//   to glance at the page behind; again puts it back. The dip itself is
//   not remembered: the stored opacity stays the one you set.
// - The window button next to × moves the app to a window of its own, with
//   the same note (background.js, panelToWindow).
//   The shortcut works with the focus on the page (caught here) and in the
//   app in the panel (the app passes it on with postMessage, see below).
// - The panel lives in a shadow root, so the page's CSS can't change it
//   and its CSS can't change the page. It only adds one element to the
//   page and removes it again when turned off.

const DEFAULTS = { left: null, top: 80, width: 420, height: 520, opacity: 0.9 };
const HOST_ID = "note-editor-overlay-host";

const DIP = 0.25; // how far the ◐ button lowers the opacity
const MIN_OPACITY = 0.3; // the lowest the settings page allows
const MIN_WIDTH = 260;
const MIN_HEIGHT = 200;

let open = false; // whether the panel is on in this tab
let host = null; // the element in the page, created when first shown
let state = { ...DEFAULTS };
// While dipped: the opacity to go back to. null when not dipped.
let dipFrom = null;
// The size it has now: smaller than the one in `state` when
// the window is too small for that.
let shown = { width: DEFAULTS.width, height: DEFAULTS.height };
// Wider than you made it, while the app has something open beside the note.
// Never stored: the size in `state` is the one without it.
let extra = 0;

function dipped(opacity) {
  return Math.max(MIN_OPACITY, Math.round((opacity - DIP) * 100) / 100);
}

// Saves the box. While dipped, the opacity from before the dip is stored,
// so a dip never sticks.
function save() {
  chrome.storage.local.set({ overlayBox: { ...state, opacity: dipFrom ?? state.opacity } });
}

function build() {
  host = document.createElement("div");
  host.id = HOST_ID;
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      .panel {
        position: fixed; z-index: 2147483646;
        display: flex; flex-direction: column;
        box-sizing: border-box; /* the border is part of the size */
        overflow: hidden;
        border: 1px solid #3a3d45; border-radius: 8px;
        background: #1b1c20; box-shadow: 0 8px 30px rgb(0 0 0 / 0.45);
        font: 12px system-ui, sans-serif; color: #c9ccd4;
      }
      .bar {
        display: flex; align-items: center; gap: 8px;
        padding: 4px 6px 4px 10px; cursor: move; user-select: none;
        background: #24262c; border-bottom: 1px solid #3a3d45;
      }
      .title { flex: 1; }
      /* The corner to resize by, with the usual two slanted lines */
      .grip {
        position: absolute; right: 0; bottom: 0; width: 16px; height: 16px;
        cursor: nwse-resize; touch-action: none;
        background: linear-gradient(135deg, transparent 60%, #777 60% 66%,
          transparent 66% 78%, #777 78% 84%, transparent 84%);
      }
      button {
        all: unset; cursor: pointer; padding: 0 6px; border-radius: 4px;
        font-size: 16px; line-height: 20px; color: #9a9ca5;
      }
      button svg { display: block; width: 14px; height: 20px; }
      button:hover { background: #34363c; color: #fff; }
      button[aria-pressed=true] { background: #2d4a7a; color: #fff; }
      iframe { flex: 1; width: 100%; border: 0; background: #1b1c20; }
      /* While dragging or resizing, the frame must not swallow the mouse. */
      .busy iframe { pointer-events: none; }
    </style>
    <div class="panel">
      <div class="bar">
        <span class="title">Noter</span>
        <button class="dip-btn" aria-pressed="false" title="Mere gennemsigtig et øjeblik (Alt+Shift+D, igen for at skrue tilbage)">◐</button>
        <button class="window-btn" title="Skift til vindue" aria-label="Skift til vindue">
          <!-- "square-arrow-out-up-right" from Lucide, the app's icon set -->
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6"/><path d="m21 3-9 9"/><path d="M15 3h6v6"/>
          </svg>
        </button>
        <button class="close-btn" title="Skjul (samme genvej viser igen)">×</button>
      </div>
      <iframe src="${chrome.runtime.getURL("overlay.html")}" title="Note Editor" allow="clipboard-write"></iframe>
      <div class="grip"></div>
    </div>`;
  const panel = root.querySelector(".panel");
  const bar = root.querySelector(".bar");
  const dip = root.querySelector(".dip-btn");
  const toWindow = root.querySelector(".window-btn");
  const close = root.querySelector(".close-btn");
  const frame = root.querySelector("iframe");
  const grip = root.querySelector(".grip");

  // Dragging by the bar.
  bar.addEventListener("pointerdown", (e) => {
    if (e.target !== bar && !e.target.classList.contains("title")) return;
    const startX = e.clientX - panel.offsetLeft;
    const startY = e.clientY - panel.offsetTop;
    panel.classList.add("busy");
    bar.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const view = viewSize();
      state.left = within(ev.clientX - startX, view.width - panel.offsetWidth);
      state.top = within(ev.clientY - startY, view.height - panel.offsetHeight);
      place(panel);
    };
    const up = () => {
      panel.classList.remove("busy");
      bar.removeEventListener("pointermove", move);
      bar.removeEventListener("pointerup", up);
      save();
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up);
  });

  // Resizing by the corner. Our own grip, not CSS "resize": Chrome's loses
  // the mouse over the frame, and later puts its old width back when the
  // panel changes size for the checklist.
  grip.addEventListener("pointerdown", (e) => {
    const { height } = shown;
    const width = shown.width - extra;
    panel.classList.add("busy");
    grip.setPointerCapture(e.pointerId);
    const move = (ev) => {
      state.width = Math.max(MIN_WIDTH, Math.round(width + ev.clientX - e.clientX));
      state.height = Math.max(MIN_HEIGHT, Math.round(height + ev.clientY - e.clientY));
      // Only the size: place() could move the panel away from the mouse.
      panel.style.width = `${state.width + extra}px`;
      panel.style.height = `${state.height}px`;
    };
    const up = () => {
      panel.classList.remove("busy");
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("lostpointercapture", up);
      place(panel);
      save();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("lostpointercapture", up); // released, or cancelled
  });

  dip.addEventListener("click", toggleDip);
  toWindow.addEventListener("click", () => chrome.runtime.sendMessage({ type: "panel-to-window" }));

  close.addEventListener("click", () => chrome.runtime.sendMessage({ type: "panel-close" }));

  host.panel = panel;
  host.dip = dip;
  host.frame = frame;
}

// ◐: lower the opacity by DIP, or back to where it was.
function toggleDip() {
  if (!host?.isConnected) return;
  if (dipFrom === null) {
    dipFrom = state.opacity;
    state.opacity = dipped(state.opacity);
  } else {
    state.opacity = dipFrom;
    dipFrom = null;
  }
  place(host.panel);
}

function isDipKey(event) {
  // event.code: the key's place on the keyboard, so Alt can't change it.
  return event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === "KeyD";
}

// Alt+Shift+D with the focus on the page.
window.addEventListener(
  "keydown",
  (event) => {
    if (!isDipKey(event) || !open) return;
    event.preventDefault();
    toggleDip();
  },
  true, // before the page's own handlers
);

// Alt+Shift+D with the focus in the app in the panel: keys typed there
// never reach this page, so the app sends a message to the top window
// (app/src/remote.ts, sendDipKey). Only accepted from that very frame:
// the app sits inside overlay.html, so it is overlay.html's first frame.
window.addEventListener("message", (event) => {
  if (event.data?.source !== "note-editor-app" || event.data.type !== "overlay-dip") return;
  const app = host?.frame.contentWindow?.[0];
  if (!app || event.source !== app) return;
  toggleDip();
});

// The app has opened (or closed) something beside the note, and asks for room
// for it, so the note keeps its width (app/src/remote.ts, widen).
window.addEventListener("message", (event) => {
  if (event.data?.source !== "note-editor-app" || event.data.type !== "overlay-wider") return;
  const app = host?.frame.contentWindow?.[0];
  if (!app || event.source !== app) return;
  const { by } = event.data;
  if (!Number.isFinite(by) || by < 0 || by > 1000) return;
  extra = Math.round(by);
  place(host.panel);
});

// The size of the window's view of the page, without scrollbars. The
// scrolling element is <html>, or <body> on old pages without a doctype.
function viewSize() {
  const { clientWidth, clientHeight } = document.scrollingElement ?? document.documentElement;
  return { width: clientWidth, height: clientHeight };
}

// `value`, but between 0 and `max` (and 0 when there is no room at all, so
// the top bar can always be reached).
function within(value, max) {
  return Math.max(0, Math.min(value, max));
}

// Puts the panel where `state` says, but never outside the window. `state`
// itself is not changed here: it is what you chose, and is shared with the
// other tabs, whose windows may be larger.
function place(panel) {
  const view = viewSize();
  shown = {
    width: Math.max(MIN_WIDTH, Math.min(state.width + extra, view.width)),
    height: Math.max(MIN_HEIGHT, Math.min(state.height, view.height)),
  };
  const left = state.left ?? view.width - state.width - 24;
  panel.style.left = `${within(left, view.width - shown.width)}px`;
  panel.style.top = `${within(state.top, view.height - shown.height)}px`;
  panel.style.width = `${shown.width}px`;
  panel.style.height = `${shown.height}px`;
  panel.style.opacity = String(state.opacity);
  host.dip.setAttribute("aria-pressed", String(dipFrom !== null));
}

// The window got another size (or the page was zoomed).
window.addEventListener("resize", () => {
  if (host?.isConnected) place(host.panel);
});

function show() {
  clearTimeout(removing);
  if (!host) build();
  host.panel.style.visibility = "visible";
  place(host.panel);
  if (!host.isConnected) document.documentElement.append(host);
}

// Out of sight at once, but gone only after a moment: the app in the panel
// saves half a second after you stop typing, and needs to finish that.
let removing = null;
function hide() {
  dipFrom = null; // shown again later, the panel has its normal opacity
  if (!host?.isConnected) return;
  host.panel.style.visibility = "hidden"; // also lets clicks through
  host.frame.blur(); // the app saves when it loses the focus
  clearTimeout(removing);
  removing = setTimeout(() => {
    host.remove();
    extra = 0; // the app starts over next time, with nothing beside the note
  }, 1500);
}

async function sync() {
  const { overlayBox } = await chrome.storage.local.get("overlayBox");
  state = { ...DEFAULTS, ...overlayBox };
  // Storage has the opacity from before a dip (see save). If this tab is
  // dipped, e.g. the panel was just moved, keep the dip from that value.
  if (dipFrom !== null) {
    dipFrom = state.opacity;
    state.opacity = dipped(state.opacity);
  }
  if (open) show();
  else hide();
}

// Moved, resized or made more see-through, here or in another tab.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "overlayBox" in changes) sync();
});

// background.js asks before delivering a capture: if the panel is showing
// here, the capture goes to the app in the panel instead of the app's tab.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "overlay-showing") sendResponse(open && !!host?.isConnected);
  // Turned on or off in this tab.
  if (msg?.type === "overlay-set") {
    open = msg.open === true;
    sync().then(() => sendResponse(true));
    return true; // answer later
  }
});

async function start() {
  open = (await chrome.runtime.sendMessage({ type: "panel-open" })) === true;
  await sync();
}
start();
// "Back" can bring this page out of Chrome's memory as it was when you left
// it, without running this file again. The panel may have changed since.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) start();
});
