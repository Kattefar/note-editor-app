// "Lær felterne på siden" in the right-click menu: show the extension how the
// fields on a page are built. A frame follows the mouse, around the label and
// the value it would take; the arrow keys try other pairs near the mouse. One
// click is enough: the rule made from that field (layouts.js) covers all the
// others like it. The page shows which, and "Tilføj" makes the extension
// remember it for the site, unless one that is there already finds them.
//
// Runs after pointer.js on the same pages and shares its functions (oneLine,
// labelText, valueText, newBox, drawBox, ...).

let picking = null; // what is going on, see startPicking

// --- The pair at the mouse -----------------------------------------------
// The page is read as pieces of text, however it is built: a cell, a <span>,
// a line. The pair is two of them: in the same small box, side by side, or
// one above the other.

const FORM_FIELDS = "input, select, textarea";

// "" for a password, a checkbox and the like.
function textOfValue(el) {
  if (!el.matches(FORM_FIELDS)) return oneLine(valueText(el));
  return NOT_TEXT.has(el.type) ? "" : oneLine(valueOfInput(el)?.[0].text);
}

const textAt = (at) => (at instanceof Range ? oneLine(at.toString()) : textOfValue(at));

// The pieces of text in an element, each an element or a Range.
function piecesIn(box) {
  const pieces = [];
  const push = (at) => {
    if (/[\p{L}\p{N}]/u.test(textAt(at))) pieces.push(at); // not a ":" or "|" alone
  };
  const visit = (el) => {
    if (el.matches(FORM_FIELDS)) return push(el);
    const { display, visibility } = getComputedStyle(el);
    if (hasNoText(el) || display === "none" || visibility === "hidden") return;
    const runs = [[]]; // text and inline elements that stand together
    const parts = []; // the runs, and the blocks between them, in order
    const endRun = () => {
      if (runs.at(-1).length) {
        parts.push(runs.at(-1));
        runs.push([]);
      }
    };
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.data.trim()) runs.at(-1).push(child);
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.tagName === "BR") endRun();
        else if (child.matches(FORM_FIELDS) || isBlock(child) || child.querySelector(FORM_FIELDS)) {
          endRun();
          parts.push(child);
        } else if (!hasNoText(child) && child.textContent.trim()) runs.at(-1).push(child);
      }
    }
    endRun();
    for (const part of parts) {
      if (!Array.isArray(part)) visit(part);
      // "<b>Ejer</b> Hans": the first is marked out, so it is a label. But
      // "Hans <b>Jensen</b>" is one piece.
      else if (part.length > 1 && part[0].nodeType === Node.ELEMENT_NODE) part.forEach((node) => push(asPlace([node])));
      else push(parts.length === 1 ? el : asPlace(part));
    }
  };
  visit(box);
  return pieces;
}

function asPlace(nodes) {
  if (nodes.length === 1 && nodes[0].nodeType === Node.ELEMENT_NODE) return nodes[0];
  const range = document.createRange();
  range.setStartBefore(nodes[0]);
  range.setEndAfter(nodes.at(-1));
  return range;
}

function distanceTo(at) {
  const { left, right, top, bottom } = at.getBoundingClientRect();
  return Math.hypot(Math.max(left - mouse.x, mouse.x - right, 0), Math.max(top - mouse.y, mouse.y - bottom, 0));
}

// { name, value, label, at }, or null when the two can't be a field.
function pairOf(label, at) {
  const name = (label instanceof Range ? textAt(label) : oneLine(labelText(label))).replace(/\s*:$/, "");
  const value = textAt(at);
  if (!/\p{L}/u.test(name) || name.length > 60 || !value || value.length > MAX_VALUE) return null;
  return { name, value, label, at };
}

// In the order you read them, unless the colon says otherwise.
function inOrder(a, b) {
  return /:$/.test(textAt(b)) && !/:$/.test(textAt(a)) ? [b, a] : [a, b];
}

// Two lines in a column of labels (or of values) look the same; a label over
// its value usually doesn't.
function looksSame(a, b) {
  const look = (at) => {
    const el = at instanceof Range ? at.commonAncestorContainer : at;
    const style = getComputedStyle(el);
    return [el.tagName, el.className, style.fontSize, style.fontWeight, style.color].join();
  };
  return look(a) === look(b);
}

const MAX_PIECES = 400;
const MAX_PAIRS = 10;

// The pairs the mouse may be pointing at, the most likely first.
function pairsAt(target) {
  const pairs = [];
  const unlikely = [];
  const add = (pair, list = pairs) => {
    if (pair && ![...pairs, ...unlikely].some((p) => p.name === pair.name && p.value === pair.value)) list.push(pair);
  };
  // What pointer.js is sure of: tables, lists, and "Label: value".
  const block = blockOf(target);
  if (block !== document.body && block.textContent.length < 2000) {
    const cell = block.closest("td, th");
    add((cell && fieldInTable(cell)) ?? fieldInList(block) ?? lineUnderMouse(block, 0));
  }

  for (let box = target; box && box !== document.documentElement; box = box.parentElement) {
    if (box.textContent.length > 50_000 || pairs.length >= MAX_PAIRS) break;
    if (!picking.pieces.has(box)) picking.pieces.set(box, piecesIn(box));
    const pieces = picking.pieces.get(box);
    if (pieces.length > MAX_PIECES) break;
    if (pieces.length < 2) continue;
    const here = pieces.reduce((best, at) => (distanceTo(at) < distanceTo(best) ? at : best));
    // An empty part of the page. (To the right of a short line is fine.)
    const inside = target !== document.body && target.contains(here.startContainer ?? here);
    if (distanceTo(here) > 60 && !inside) break;

    const rectOf = new Map(pieces.map((at) => [at, at.getBoundingClientRect()]));
    const rect = rectOf.get(here);
    const beside = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) / 2;
    if (pieces.length === 2) {
      const [a, b] = pieces;
      const column = !beside(rectOf.get(a), rectOf.get(b)) && looksSame(a, b);
      add(pairOf(...inOrder(a, b)), column ? unlikely : pairs);
      continue;
    }

    // A label and a value in several pieces, such as an address.
    const parts = [...box.children].filter((child) => pieces.some((at) => child.contains(at.startContainer ?? at)));
    if (parts.length === 2 && pieces.filter((at) => parts[0].contains(at.startContainer ?? at)).length === 1) {
      add(pairOf(parts[0], parts[1]));
    }
    // The pieces on the same line: two and two, else the ones beside it.
    const line = pieces.filter((at) => beside(rectOf.get(at), rect)).sort((a, b) => rectOf.get(a).left - rectOf.get(b).left);
    const i = line.indexOf(here);
    const mates = [i - 1, i + 1].filter((n) => line[n]);
    if (line.length % 2 === 0) mates.sort((a) => (a === (i ^ 1) ? -1 : 1));
    for (const n of mates) add(pairOf(...inOrder(line[Math.min(i, n)], line[Math.max(i, n)])));
    // Then the nearest above and below.
    const column = pieces.filter((at) => {
      const r = rectOf.get(at);
      return !line.includes(at) && r.left < rect.right && r.right > rect.left;
    });
    const above = column.filter((at) => rectOf.get(at).top < rect.top).sort((a, b) => rectOf.get(b).bottom - rectOf.get(a).bottom)[0];
    const below = column.filter((at) => rectOf.get(at).top > rect.top).sort((a, b) => rectOf.get(a).top - rectOf.get(b).top)[0];
    if (above) add(pairOf(...inOrder(above, here)), looksSame(above, here) ? unlikely : pairs);
    if (below) add(pairOf(...inOrder(here, below)), looksSame(here, below) ? unlikely : pairs);
  }
  const all = [...pairs, ...unlikely].slice(0, MAX_PAIRS);
  // Last (so one press on arrow up): the value stands before its label.
  const turned = all[0] && pairOf(all[0].at, all[0].label);
  return turned ? [...all, turned] : all;
}

// --- Choosing on the page ------------------------------------------------

function startPicking() {
  stopPicking();
  const panel = document.createElement("div");
  panel.id = "note-editor-picker";
  picking = {
    panel,
    boxes: [],
    pieces: new Map(), // element -> its pieces of text, read once
    pairs: [], // at the mouse
    index: 0, // the one in the frame
    // Once one is clicked:
    found: null, // the answer from fieldsLike
    known: null, // what is remembered already and finds the same fields
    saved: null, // once "Tilføj" is pressed: did it work?
  };
  if (hovered?.isConnected) lookAt(hovered);
  drawPicking();
}

function stopPicking() {
  for (const box of picking?.boxes ?? []) box.remove();
  picking?.panel.remove();
  picking = null;
}

function lookAt(target) {
  const pairs = pairsAt(target);
  const same = (a, b) => a?.name === b?.name && a?.value === b?.value;
  // The same pairs: keep the one the arrow keys have gone to.
  if (pairs.length !== picking.pairs.length || !pairs.every((p, i) => same(p, picking.pairs[i]))) picking.index = 0;
  picking.pairs = pairs;
}

function choose(pair) {
  picking.found = fieldsLike(pair);
  picking.known = alreadyLearned(picking.found.fields) ?? null;
  drawPicking();
}

const canAdd = () => Boolean(picking.found?.rule && !picking.known && picking.saved === null && siteName());

async function addRule() {
  if (!canAdd()) return;
  const now = picking;
  const { rule, shown } = now.found;
  now.saved = "saving"; // not twice
  const saved = await remember(rule, shown.name);
  if (picking !== now) return; // closed in the meantime
  now.saved = saved;
  drawPicking();
  if (saved) setTimeout(() => { if (picking === now) stopPicking(); }, 1500);
}

function drawPicking() {
  drawFrames();
  drawPanel();
}

function drawFrames() {
  const { found, boxes, pairs, index } = picking;
  for (const box of boxes) box.remove();
  const fields = found ? found.fields : pairs.slice(index, index + 1);
  picking.boxes = fields.flatMap((field) => {
    const [name, value] = [field.label.getBoundingClientRect(), field.at.getBoundingClientRect()];
    // Far apart, one frame around both would cover other fields.
    const apart = Math.max(value.top - name.bottom, name.top - value.bottom) > 30;
    return (apart ? [name, value] : [around(name, value)]).map((rect, i) => {
      const box = newBox();
      drawBox(box, rect, found ? "#2e9e5b" : "#4a90e2", found || i > 0 ? "" : `${field.name} = ${shorten(field.value)}`);
      return box;
    });
  });
}

function drawPanel() {
  const { panel, found, known, saved, pairs, index } = picking;
  // Out of the mouse's way while you point; then it stays, to be clicked on.
  if (!found) picking.side = mouse.x > window.innerWidth / 2 ? "left" : "right";
  panel.textContent = "";
  panel.style.cssText = `all: initial; position: fixed; z-index: 2147483647; ${picking.side}: 12px; bottom: 12px;
    width: 320px; max-width: 45vw; box-sizing: border-box; padding: 10px 12px; border-radius: 6px;
    background: #1e2026; color: #fff; font: 13px/19px system-ui, sans-serif; cursor: default;
    pointer-events: ${found ? "auto" : "none"};`;
  const part = (tag, css, content = "") => {
    const el = document.createElement(tag);
    el.style.cssText = `all: unset; display: block; box-sizing: border-box; ${css}`;
    el.textContent = content; // page text, so never as HTML
    return el;
  };
  const HINT = "color: #b6b9c2;";
  if (!panel.isConnected) document.documentElement.append(panel);

  if (!found) {
    const more = pairs.length > 1 ? `Passer den ikke? Prøv en anden med ↑ og ↓ (${index + 1} af ${pairs.length})` : "";
    panel.append(part("div", "font-weight: 600;", pairs.length ? "Klik, når rammen er om etiket og værdi" : "Peg på et felt på siden"));
    if (more) panel.append(part("div", HINT, more));
    panel.append(part("div", HINT, "Esc stopper"));
    return;
  }

  const { fields, loose, rule } = found;
  const count = fields.length === 1 ? "1 felt" : `${fields.length} felter`;
  const GOOD = "#98c379";
  const CARE = "#e5c07b";
  const say = (title, text, color = "#fff") => {
    panel.append(part("div", `font-weight: 600; color: ${color};`, title), part("div", HINT, text));
  };
  if (saved === true) return say("Tilføjet", `${count} kan nu findes på siden.`, GOOD);
  if (saved === false) say("Kunne ikke gemmes", "Opdater siden, og prøv igen.", CARE);
  else if (known) say("Allerede lært", `${known.name} finder ${fields.length === 1 ? "det" : `alle ${count}`}.`, GOOD);
  else if (!canAdd()) say("Kan ikke læres", "Klik på siden for at pege igen.", CARE);
  else if (loose) say(`Usikkert: ${count} ligner`, "Se, om de grønne rammer passer. Klik på siden for at pege igen.", CARE);
  else say(`${count} fundet`, "Klik på siden for at pege igen.");

  const buttons = part("div", "display: flex; gap: 6px; margin-top: 8px;");
  const button = (label, action, main) => {
    const el = part("button", `padding: 3px 10px; border-radius: 4px; cursor: pointer; background: ${main ? "#2e9e5b" : "#3a3d46"};`, label);
    el.type = "button";
    actions.set(el, action);
    buttons.append(el);
  };
  if (canAdd()) button("Tilføj", addRule, true);
  button("Vis det lærte", () => {
    stopPicking();
    chrome.runtime.sendMessage({ type: "show-learned" }).catch(() => {});
  });
  panel.append(buttons);
}

const actions = new WeakMap(); // a button in the panel -> what it does

document.addEventListener("mousemove", (e) => {
  if (!picking || picking.found) return;
  lookAt(e.target);
  drawPicking();
}, { passive: true, capture: true });

window.addEventListener("scroll", () => {
  if (picking) drawFrames();
}, { passive: true, capture: true });
window.addEventListener("resize", () => { if (picking) drawFrames(); });

// Our own keys and clicks: they must not also do something on the page (the
// label may be a link). Only real ones count, so that the page can't teach
// the extension something itself.
window.addEventListener("keydown", (e) => {
  if (!picking || !e.isTrusted) return;
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (e.key !== "Escape" && e.key !== "Enter" && (!step || picking.found)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const { pairs, index, found } = picking;
  if (e.key === "Escape") stopPicking();
  else if (found) addRule();
  else if (!pairs.length) return;
  else if (step) {
    picking.index = (index + step + pairs.length) % pairs.length;
    drawPicking();
  } else choose(pairs[index]);
}, true);

for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
  window.addEventListener(type, (e) => {
    if (!picking || e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (type === "click" && e.isTrusted) clicked(e.target);
  }, true);
}

function clicked(el) {
  if (picking.panel.contains(el)) return actions.get(el)?.();
  if (picking.found) return startPicking(); // point again
  if (picking.pairs.length) choose(picking.pairs[picking.index]);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "pick-fields") startPicking();
});
