// Passes database requests from background.js to the store copy of the
// app in the frame, and its answers and change news back.
const STORE_ORIGIN = new URL(APP_URL).origin; // config.js
const frame = document.getElementById("store");
frame.src = `${APP_URL}?store=1`;
const waiting = new Map(); // request id -> sendResponse
let ready = false;
const queue = []; // requests that came before the store was ready

function send(request) {
  frame.contentWindow.postMessage(request, STORE_ORIGIN);
}

window.addEventListener("message", (event) => {
  if (event.source !== frame.contentWindow || event.origin !== STORE_ORIGIN) return;
  const data = event.data;
  if (data?.type === "store-ready") {
    ready = true;
    queue.splice(0).forEach(send);
  } else if (data?.type === "store-result") {
    waiting.get(data.id)?.({ result: data.result, error: data.error });
    waiting.delete(data.id);
  } else if (data?.type === "store-changed") {
    chrome.runtime.sendMessage({ type: "store-changed" }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "offscreen" || msg.type !== "db") return;
  const request = { id: msg.id, op: msg.op, args: msg.args };
  waiting.set(msg.id, sendResponse);
  if (ready) send(request);
  else queue.push(request);
  return true; // answer later
});
