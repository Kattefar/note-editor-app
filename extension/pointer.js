// Content script on every page (except the app). It only remembers which
// element the mouse is over. Nothing is read or sent until you press the
// shortcut and background.js asks for it.
//
// While Ctrl is held (here, or in the editor), a blue frame shows which
// text would be sent. With Shift held too, it shows the row that would
// become a merge field, with the field's name and value.
// Ctrl+Space (handled by Chrome as the extension's shortcut) sends it.

// The finders made for common layouts. While this is false, the shortcut, the
// suggestions and the fill button only find what you have taught the extension
// yourself (layouts.js). Off for now, to try that out on its own.
const USE_STANDARD = false;

let hovered = null;
let ctrlDown = false;
let shiftDown = false;
let frame = null; // the preview box, created on first use

let announced = false;

// Where the mouse is: one paragraph can have several fields, a line each.
const mouse = { x: 0, y: 0 };
document.addEventListener("mousemove", (e) => {
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  if (ctrlDown && shiftDown) showPreview();
}, { passive: true, capture: true });

document.addEventListener("mouseover", (e) => {
  hovered = e.target;
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  if (sources.length) hidePreview(); // the mouse has left the app
  // First move into this page: tell the extension the mouse is here now.
  // This also works when this window doesn't have focus.
  if (!announced) {
    announced = true;
    chrome.runtime.sendMessage({ type: "pointer-here" }).catch(() => {});
  }
  if (ctrlDown) showPreview();
}, { passive: true, capture: true });

// The mouse left this page or frame: forget it, so another frame can answer.
document.addEventListener("mouseout", (e) => {
  if (!e.relatedTarget) { hovered = null; announced = false; hidePreview(); }
  // Into our own overlay panel (overlay.js): nothing on the page is pointed at.
  else if (e.relatedTarget.id === "note-editor-overlay-host") { hovered = null; hidePreview(); }
}, { passive: true, capture: true });

document.addEventListener("keydown", (e) => {
  if ((e.key === "Control" || e.key === "Shift") && !e.repeat) keysChanged(e.ctrlKey, e.shiftKey);
}, true);
document.addEventListener("keyup", (e) => {
  if (e.key === "Control" || e.key === "Shift") keysChanged(e.ctrlKey, e.shiftKey);
}, true);
function keysChanged(ctrl, shift) {
  const before = ctrlDown;
  ctrlDown = ctrl;
  shiftDown = shift;
  if (ctrlDown) showPreview();
  else if (before) hidePreview();
}
// Ctrl released while another window had focus: we never see the keyup.
// Frames that show where a value stands stay: the focus has gone to the app,
// which says itself when to hide them.
window.addEventListener("blur", () => {
  ctrlDown = shiftDown = false;
  frame?.remove();
});
window.addEventListener("scroll", () => { if (ctrlDown) showPreview(); else drawSources(); }, { passive: true, capture: true });

function hasSelection() {
  return (window.getSelection()?.toString() ?? "").trim() !== "";
}

// From e.g. a <span> or <b> up to the nearest block (paragraph, list item,
// table cell, ...), so you get the whole piece of text.
function blockUnderMouse() {
  let el = hovered;
  if (!el || !el.isConnected || el.tagName === "IFRAME" || el.tagName === "FRAME") return null;
  if (el.id === "note-editor-overlay-host") return null; // our own panel (overlay.js)
  while (el.parentElement && getComputedStyle(el).display.startsWith("inline")) {
    el = el.parentElement;
  }
  if (el === document.body || el === document.documentElement) return null;
  if (!(el.innerText ?? "").trim()) return null;
  return el;
}

// A row like <li><strong>Adresse: </strong>Vestre Maltvej 10</li>: a label
// element ending in ":" at the start, then the value. Returns the label's
// element and a Range over the value, or null for other blocks.
function valuePart(el) {
  const label = [...el.querySelectorAll("strong, b, label, span, th, dt")].find((e) => {
    const t = e.textContent ?? "";
    return /:\s*$/.test(t) && t.trim().length <= 61;
  });
  if (!label) return null;
  // The label must start the row.
  if (!(el.innerText ?? "").trim().startsWith((label.innerText ?? "").trim())) return null;
  let top = label; // the label's ancestor that is a direct child of el
  while (top.parentElement && top.parentElement !== el) top = top.parentElement;
  if (top.parentElement !== el) return null;
  const range = document.createRange();
  range.setStartAfter(top);
  range.setEnd(el, el.childNodes.length);
  const text = range.toString().trim();
  return text ? { label: top, range, text } : null;
}

// What Ctrl+Space sends: the block under the mouse; in a "Label: value"
// row only the part the mouse is over, the label or the value.
// (The whole row: select it, or use Ctrl+Shift+Space for a field.)
function pointerTarget() {
  const el = blockUnderMouse();
  if (!el) return null;
  const part = valuePart(el);
  if (part && part.label.contains(hovered)) {
    return { rect: part.label.getBoundingClientRect(), text: part.label.innerText.trim() };
  }
  if (part) {
    return { rect: part.range.getBoundingClientRect(), text: part.text };
  }
  return { rect: el.getBoundingClientRect(), text: el.innerText };
}

// The preview is a separate box laid over the page, so we never change the
// page's own elements or styles.
function showPreview(color = "#4a90e2", label = "Ctrl+Mellemrum: tekst · Ctrl+Shift+Mellemrum: felt") {
  if (ctrlDown && shiftDown) return showFieldPreview();
  const target = hasSelection() ? null : pointerTarget();
  if (!target) return hidePreview();
  drawFrame(target.rect, color, label);
}

// Ctrl+Shift held: which field the row under the mouse would become.
function showFieldPreview() {
  const field = fieldUnderMouse();
  if (field) return drawFrame(field.rect, "#4a90e2", `Felt: ${field.name} = ${shorten(field.value)}`);
  const el = blockUnderMouse();
  if (!el) return hidePreview();
  drawFrame(el.getBoundingClientRect(), "#8a8d96", "Intet felt fundet her");
}

function shorten(text) {
  return text.length > 60 ? text.slice(0, 59) + "…" : text;
}

function drawFrame(r, color, label) {
  frame ??= newBox();
  drawBox(frame, r, color, label);
}

function newBox() {
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  return box;
}

function drawBox(box, r, color, label) {
  box.style.cssText = `all: initial; position: fixed; z-index: 2147483647;
    pointer-events: none; box-sizing: border-box; border-radius: 3px;
    left: ${r.left - 3}px; top: ${r.top - 3}px;
    width: ${r.width + 6}px; height: ${r.height + 6}px;
    border: 2px solid ${color}; background: ${color}1a;`;
  box.textContent = "";
  const tag = document.createElement("span");
  tag.textContent = label;
  tag.style.cssText = `all: initial; pointer-events: none; position: absolute; left: -2px;
    ${r.top < 24 ? "top: 100%" : "top: -20px"}; /* below, at the top of the window */
    font: 11px/16px system-ui, sans-serif; color: #fff; background: ${color};
    padding: 1px 6px; border-radius: 3px; white-space: nowrap;`;
  if (label) box.append(tag);
  if (!box.isConnected) document.documentElement.append(box);
}

function hidePreview() {
  hideSources();
  frame?.remove();
}

function pick() {
  const selected = window.getSelection()?.toString() ?? "";
  if (selected.trim()) return { text: selected, url: location.href, title: document.title };

  const target = pointerTarget();
  if (!target) return null;

  // Short green flash so you can see it was sent.
  showPreview("#2e9e5b", "Sendt");
  // Only the flash: by then the app may be showing where a value stands.
  setTimeout(() => (ctrlDown ? showPreview() : frame?.remove()), 700);

  return { text: target.text, url: location.href, title: document.title };
}

// --- Merge fields: find "Label: value" on this page --------------------
// The app asks for the values of some merge fields by their names, e.g.
// "Vejkode". There are two ways to find one:
// - an element whose own text is that label (with or without a colon, any
//   case); the value is next to it (VALUE_FINDERS);
// - a line on the page that begins with the label and a colon, however it
//   is built: "<li>Vejkode: 0111</li>" has no element for the label alone
//   (plainFields).
// Only text is read and sent, never HTML.

const MAX_VALUE = 1000; // characters; a value is a short piece of text

// "Vejkode:", "vejkode" and "Vejkode *" are the same label.
function labelKey(text) {
  return oneLine(text).normalize("NFC").replace(/[\s:*]+$/, "").toLocaleLowerCase();
}

function isVisible(el) {
  return el.getClientRects().length > 0;
}

function isBlock(el) {
  return !getComputedStyle(el).display.startsWith("inline");
}

// Without the invisible marks that only say where a word may be divided.
function oneLine(text) {
  return (text ?? "").replace(/[\u00ad\u200b\ufeff]/g, "").replace(/\s+/g, " ").trim();
}

// Elements whose text is not part of what the page says: scripts, buttons,
// the choices in a list, and icons made of letters ("edit").
const NO_TEXT = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "SELECT", "BUTTON"]);
function hasNoText(el) {
  return NO_TEXT.has(el.tagName) || (el.getAttribute("aria-hidden") === "true" && /icon|\bfa-/i.test(el.getAttribute("class") ?? ""));
}

// The text of something that could be a label, without a "?" button beside it.
function labelText(el) {
  if (!el.firstElementChild) return el.textContent;
  let text = "";
  for (const child of el.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) text += child.data;
    else if (child.nodeType === Node.ELEMENT_NODE && !hasNoText(child)) text += labelText(child);
  }
  return text;
}

// The text of a value, as it is seen.
function valueText(el) {
  return linesIn(el).map((line) => line.text).join(" ");
}

// Ways to find the value that belongs to a label element. Each gets the
// label element and returns a list of { text, at }: the value, and the
// element or Range that shows it. An empty list lets the next one try; null
// says that this label has no value, so the rest must not guess either.
// Pages are built differently, so this is best effort for common layouts.
// Only for layouts many sites share: one particular system is taught on the
// page instead (layouts.js).

// A row of headings: all <th> (an empty corner is fine), or in a <thead>.
function isHeadingRow(row) {
  const cells = [...row.cells];
  if (cells.length < 2) return false;
  if (row.parentElement.tagName === "THEAD") return true;
  const headings = cells.filter((cell) => cell.tagName === "TH");
  return headings.length >= 2 && cells.every((cell) => cell.tagName === "TH" || !cell.textContent.trim());
}

// The cell of a row that stands in the same column as `cell`. Cells can span
// several columns, so they are counted by width; null if the rows don't match.
function cellInColumn(row, cell) {
  const columns = (cells) => cells.reduce((sum, c) => sum + c.colSpan, 0);
  const before = (c) => columns([...c.parentElement.cells].slice(0, c.cellIndex));
  if (columns([...row.cells]) !== columns([...cell.parentElement.cells])) return null;
  return [...row.cells].find((c) => c.colSpan === cell.colSpan && before(c) === before(cell)) ?? null;
}

// A heading over a column: the values are in the cells below it, not in the
// heading beside it.
function fromColumn(el) {
  const head = el.closest("th, td");
  const row = head?.parentElement;
  if (row?.tagName !== "TR" || !isHeadingRow(row)) return [];
  const rows = [...row.closest("table").rows];
  const values = [];
  for (const below of rows.slice(rows.indexOf(row) + 1)) {
    if (isHeadingRow(below)) {
      if (values.length) break; // new headings: another table in the same one
      continue;
    }
    if (below.parentElement.tagName === "TFOOT") continue; // sums
    const cell = cellInColumn(below, head);
    if (cell && isVisible(cell)) values.push({ text: valueText(cell), at: cell });
  }
  return values.length ? values : null;
}

const NOT_TEXT = new Set(["hidden", "password", "checkbox", "radio", "button", "submit", "reset", "image", "file"]);

// The first field to write in inside `row` after a place on the page, when
// there is no other text in between (but maybe a short one, such as "DK").
function inputAfter(row, node, offset) {
  const place = document.createRange();
  place.setStart(node, offset);
  return [...row.querySelectorAll("input, select, textarea")].find((field) => {
    if (NOT_TEXT.has(field.type) || place.comparePoint(field.parentNode, [...field.parentNode.childNodes].indexOf(field)) < 0) return false;
    const between = document.createRange();
    between.setStart(node, offset);
    between.setEndBefore(field);
    return /^\D{0,3}$/.test(between.toString().replace(/[\s:*]/g, ""));
  });
}

function valueOfInput(input) {
  const text = input.tagName === "SELECT" ? input.selectedOptions[0]?.text : input.value;
  return text?.trim() ? [{ text, at: input }] : null; // an empty field: no value
}

// A form field: the label's own, or the next one in the same row.
function fromFormField(el) {
  const own = el.tagName === "LABEL" ? el.control : null;
  if (own && NOT_TEXT.has(own.type)) return null; // a checkbox has no text
  const row = el.closest("tr, li, dl, div, p") ?? el.parentElement;
  const input = own ?? inputAfter(row, el.parentNode, [...el.parentNode.childNodes].indexOf(el) + 1);
  if (!input || !isVisible(input)) return [];
  // It belongs to another label.
  if (!own && el.tagName === "LABEL" && input.labels?.length) return [];
  return valueOfInput(input);
}

// --- The text as lines, the way you see it ---
// Two pages can look the same and be built of quite different tags, so here
// the tags only count for where a line ends: at a <br> or the edge of a block.

// Text for screen readers only: there, but not seen.
function isOnlyRead(el, style) {
  if (style.position !== "absolute") return false;
  const { width, height } = el.getBoundingClientRect();
  return width <= 1 && height <= 1 && style.overflow !== "visible";
}

// The lines in a block, as { text, parts, before }. `parts` says which text
// node each piece came from, and where in `text` it begins; `before` is what
// separates the line from the one above: "br", "blank" (an empty line) or
// "block".
function linesIn(block) {
  const lines = [];
  let line = null;
  let before = "block";
  const add = (node, start, end) => {
    const text = node.data.slice(start, end);
    if (!line && !text.trim()) return; // only the spaces between two tags
    if (!line) lines.push((line = { text: "", parts: [], before }));
    line.parts.push({ node, start, at: line.text.length });
    line.text += text;
  };
  const newLine = () => {
    before = line ? "br" : before === "br" ? "blank" : before;
    line = null;
  };
  const edge = () => {
    before = "block";
    line = null;
  };
  const walk = (el) => {
    const keepsBreaks = /^(pre|break)/.test(getComputedStyle(el).whiteSpace);
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        let start = 0;
        for (const piece of keepsBreaks ? child.data.split("\n") : [child.data]) {
          if (start) newLine();
          add(child, start, start + piece.length);
          start += piece.length + 1;
        }
      } else if (child.tagName === "BR") {
        newLine();
      } else if (child.nodeType === Node.ELEMENT_NODE && !hasNoText(child)) {
        const style = getComputedStyle(child);
        const { display } = style;
        if (display === "none" || style.visibility === "hidden" || isOnlyRead(child, style)) continue;
        const own = !display.startsWith("inline") && display !== "contents";
        if (own) edge();
        walk(child);
        if (own) edge();
      }
    }
  };
  walk(block);
  return lines;
}

// Where a place in a line's text is on the page, for a Range.
function placeIn(line, index) {
  const part = line.parts.findLast((p) => p.at <= index);
  return [part.node, part.start + index - part.at];
}

// Where in a line's text the next label begins, such as "<b>Type:</b>" or
// "<b>Type</b>:" in "By: Nakskov Type: Villa"; -1 if there is none. `like`
// is a label without a colon: then the next one looks the same.
function nextLabel(line, from, like) {
  for (const { node, at } of line.parts) {
    if (at < from) continue;
    if (like && line.text.slice(from, at).trim() && isLike(node, like)) return at;
    const el = node.parentElement.closest("strong, b, label, span");
    if (!el || !line.text.slice(at).trim()) continue;
    const inside = line.parts.filter((p) => el.contains(p.node));
    if (inside[0].node !== node) continue;
    const last = inside.at(-1);
    const end = last.at + last.node.data.length - last.start;
    const text = line.text.slice(at, end);
    if (/^[^:]{1,60}:\s*$/.test(text)) return at;
    if (el.tagName !== "SPAN" && /^[^:]{1,60}$/.test(text) && /^\s*:/.test(line.text.slice(end))) return at;
  }
  return -1;
}

// Is this text marked the same way as the label? A <span> must have the same
// class too, as values are often in one as well.
function isLike(node, label) {
  const el = node.parentElement.closest(label.tagName);
  if (!el || el.contains(label)) return false;
  return label.tagName === "SPAN" ? label.className !== "" && el.className === label.className : true;
}

const STARTS_WITH_LABEL = /^\s*[^:]{1,60}:(\s|$)/;

// The value after a label that ends at `from` in line `i`: the rest of the
// line, and the lines that belong to it (an address may take two), up to the
// next label. When the value stands on the label's own line, only lines after
// a <br> can belong to it; a new block is something else.
function valueAfter(lines, i, from, like) {
  const pieces = []; // { line, start, end }
  const take = (line, start) => {
    const label = nextLabel(line, start, like);
    const end = label === -1 ? line.text.length : label;
    const text = line.text.slice(start, end);
    if (text.trim()) {
      const lead = text.length - text.trimStart().length;
      pieces.push({ line, start: start + lead, end: start + text.trimEnd().length });
    }
    return label === -1; // false: stop here
  };
  const colon = /^\s*:?/.exec(lines[i].text.slice(from))[0].length;
  let more = take(lines[i], from + colon);
  const sameLine = pieces.length > 0;
  for (const line of lines.slice(i + 1)) {
    if (!more || STARTS_WITH_LABEL.test(line.text)) break;
    if (pieces.length && like && isLike(line.parts[0].node, like)) break;
    if (pieces.length && (line.before === "blank" || (sameLine && line.before === "block"))) break;
    more = take(line, 0);
  }
  if (!pieces.length) return [];
  const at = document.createRange();
  at.setStart(...placeIn(pieces[0].line, pieces[0].start));
  // The place of the last character, and then one on: the next character may
  // be in another text node.
  const [node, offset] = placeIn(pieces.at(-1).line, pieces.at(-1).end - 1);
  at.setEnd(node, offset + 1);
  return [{ text: pieces.map(({ line, start, end }) => line.text.slice(start, end)).join(" "), at }];
}

// The label is a part of a line: "<strong>Vejkode:</strong> 0111".
function fromSameBlock(el) {
  const block = blockOf(el);
  if (block === el) return [];
  const lines = linesIn(block);
  const i = lines.findLastIndex((line) => line.parts.some((p) => el.contains(p.node)));
  if (i === -1) return [];
  const { text, parts } = lines[i];
  const last = parts.findLast((p) => el.contains(p.node));
  const end = last.at + last.node.data.length - last.start;
  if (/:\s*$/.test(text.slice(0, end)) || /^\s*:/.test(text.slice(end))) return valueAfter(lines, i, end);
  // No colon: then it can just as well be a word in a sentence or a link in
  // a menu. It must begin the line, and what follows must be short.
  if (el.closest("a") || !el.contains(parts[0].node)) return [];
  return valueAfter(lines, i, end, el).filter((value) => value.text.length <= MAX_LOOSE);
}

// The field a line has from `start` on, up to the first colon: { name, value,
// at, from, el }, where `from` is a Range over the label and `el` the element
// it is in. null if there is none.
function fieldInLine(lines, i, start = 0) {
  const line = lines[i];
  const colon = line.text.indexOf(":", start);
  if (colon === -1) return null;
  const name = oneLine(line.text.slice(start, colon));
  if (!name || name.length > 60) return null;
  if (/^:\/\/|^:\d\d\b/.test(line.text.slice(colon)) && /[a-z\d]$/i.test(name)) return null; // "https://", "10:30"
  const [node, offset] = placeIn(line, colon);
  // "Vejkode: [0111]", where the value is in a field you can write in
  const el = line.parts.findLast((p) => p.at <= start).node.parentElement;
  const input = inputAfter(blockOf(node.parentElement), node, offset + 1);
  const [value] = (input && isVisible(input) ? valueOfInput(input) : valueAfter(lines, i, colon)) ?? [];
  if (!value) return null;
  const from = document.createRange();
  from.setStart(...placeIn(line, start + line.text.slice(start).search(/\S/)));
  from.setEnd(node, offset);
  return { name, value: value.text, at: value.at, from, el };
}

// The lines on the page that begin with a label and a colon.
function plainFields() {
  // Only blocks with a colon in their own text can have one.
  const blocks = new Set();
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const { data, parentElement } = texts.currentNode;
    if (data.includes(":") && !parentElement.closest([...NO_TEXT].join())) blocks.add(blockOf(parentElement));
  }
  const fields = [];
  for (const block of blocks) {
    if (!isVisible(block)) continue;
    const lines = linesIn(block);
    lines.forEach((line, i) => {
      // In a block inside this one: that has its own turn.
      if (blockOf(line.parts[0].node.parentElement) !== block) return;
      const field = fieldInLine(lines, i);
      if (field) fields.push(field);
    });
  }
  return fields;
}

const MAX_LOOSE = 300; // characters in a value that only its place points out
const HEADING = "h1, h2, h3, h4, h5, h6, legend, caption";

// What an element is a row of: "<li><div><b>Ejer</b><span></span></div></li>"
// has two parts, also when one is empty.
function partsOf(el) {
  while (el.children.length === 1) el = el.firstElementChild;
  return el.children.length;
}

// Label and value in neighbouring blocks: <th>/<td>, <dt>/<dd>, or two
// divs side by side. What stands next is often something else (the next row,
// the next link in a menu, a whole section), and then there is no value.
function fromNextBlock(el) {
  const block = blockOf(el);
  if (labelKey(labelText(block)) !== labelKey(labelText(el))) return []; // a word in a longer text
  let next = block.nextElementSibling;
  if (block.tagName === "DT") {
    // One term can have several descriptions: you choose.
    const values = [];
    for (; next?.tagName === "DD"; next = next.nextElementSibling) {
      if (isVisible(next)) values.push({ text: valueText(next), at: next });
    }
    return values;
  }
  if (next && /^\s*:\s*$/.test(next.textContent)) next = next.nextElementSibling; // a cell with just ":"
  if (!next || !isVisible(next) || next.tagName === "TH" || next.tagName === "DT") return [];
  const text = valueText(next).replace(/^\s*:/, "");
  if (next.tagName !== "TD" && next.tagName !== "DD") {
    const isList = next.tagName === "LI" && !/:\s*$/.test(labelText(block));
    const areRows = next.tagName === block.tagName && partsOf(block) > 1 && partsOf(next) > 1;
    const isSection = next.matches(HEADING) || next.querySelector(`table, dl, form, ${HEADING}`) !== null;
    if (isList || areRows || isSection || text.length > MAX_LOOSE) return [];
    if (linesIn(next).some((line) => STARTS_WITH_LABEL.test(line.text))) return [];
  }
  return [{ text, at: next }];
}

const VALUE_FINDERS = [fromColumn, fromFormField, fromSameBlock, fromNextBlock];

function blockOf(el) {
  let block = el;
  while (block.parentElement && !isBlock(block)) block = block.parentElement;
  return block;
}

function valuesNextTo(el) {
  for (const find of VALUE_FINDERS) {
    const values = find(el);
    if (values === null) return [];
    const filled = values.filter((value) => oneLine(value.text));
    if (filled.length) return filled;
  }
  return [];
}

// The heading an element stands under, such as "Ejer", to tell two values
// with the same label apart. "" when there is none.
function headingOver(el) {
  for (let up = el; up && up !== document.documentElement; up = up.parentElement) {
    for (let before = up.previousElementSibling; before; before = before.previousElementSibling) {
      const heading = before.matches(HEADING) ? before : [...before.querySelectorAll(HEADING)].pop();
      const text = heading && isVisible(heading) ? oneLine(heading.innerText) : "";
      if (text) return text.slice(0, 80);
    }
  }
  return "";
}

const MAX_OPTIONS = 30; // different values for one label
const MAX_FIELDS = 500; // sent when the app asks for all of them

// When listing all fields we have no name to go by, so only clear cases
// count, or the list would fill up with menus and headings: a text ending
// in ":", or an element made for labels. (Asked for by name, other labels
// are found too.)
function looksLikeLabel(el, text) {
  const name = oneLine(text).replace(/\s*:$/, "");
  if (name.length < 2 || name.length > 60 || /[[\]{}]/.test(name)) return false;
  if (/:\s*$/.test(text)) return true;
  if (name.includes(": ")) return false; // a whole field in one cell
  if (["TH", "DT", "LABEL"].includes(el.tagName)) return true;
  if (el.tagName !== "TD") return false;
  return isHeadingRow(el.parentElement) || (el.cellIndex === 0 && el.parentElement.cells.length === 2);
}

// The same for a line of plain text. Ordinary sentences can have a colon too,
// so the name must be short and the value not a whole paragraph.
function looksLikeField({ name, value }) {
  return /^\p{L}[^[\]{}.!?]{1,39}$/u.test(name) && name.split(" ").length <= 5 && value.length <= 200;
}

// Never a label: what holds several rows (with the rest empty, its text can be
// just the one label), and what you click to get around.
const NOT_LABELS = "table, thead, tbody, tfoot, tr, ul, ol, dl";
const MENUS = "nav, button, select, [role=navigation], [role=tablist], [role=menu], [role=menubar]";

// For each name: all the different values it has on this page, as
// { value, where, at, from }; `from` is the label's element (or a Range over
// it). Which one is right is not for us to guess: with more than one, the app
// lets you choose. Without names: every field there is.
function findValues(names) {
  // label key -> the names as the app wrote them ("Adresse" and
  // "Adresse:" are the same label, so both get the value)
  const wanted = new Map();
  for (const name of names ?? []) {
    if (typeof name !== "string" || !labelKey(name)) continue;
    wanted.set(labelKey(name), [...(wanted.get(labelKey(name)) ?? []), name]);
  }
  const found = new Map(); // name -> options
  if ((names && wanted.size === 0) || !document.body) return found;

  const add = (names, raw, at, from, el) => {
    const value = oneLine(raw).slice(0, MAX_VALUE);
    for (const name of names) {
      const options = found.get(name) ?? [];
      found.set(name, options);
      // The same value twice is no choice to make.
      if (options.length >= MAX_OPTIONS || options.some((o) => o.value === value)) continue;
      options.push({ value, where: headingOver(el), at, from });
    }
  };
  const labels = new Map(); // label key -> the elements that are that label

  // What you have taught it about this site comes first, and the rest must
  // not have another opinion about the same label.
  const taught = new Map(); // label key -> the elements the labels are in
  for (const field of learnedFields()) {
    const key = labelKey(field.name);
    if (!wanted.has(key)) {
      if (names || wanted.size >= MAX_FIELDS) continue;
      wanted.set(key, [field.name]);
    }
    const el = field.label instanceof Range ? field.label.startContainer.parentElement : field.label;
    taught.set(key, [...(taught.get(key) ?? []), el]);
    add(wanted.get(key), field.value, field.at, field.label, el);
  }
  if (!USE_STANDARD) return found;
  const isTaught = (key, el) => taught.get(key)?.some((label) => label.contains(el) || el.contains(label));

  // Every element whose own text could be a label: short, and not just a
  // wrapper around a bigger block.
  for (const el of document.body.querySelectorAll("*")) {
    if (el.children.length > 2) continue; // a container, not a label
    if (el.textContent.length > 1000) continue; // a list of choices may be in there
    const text = labelText(el);
    if (text.length > 100) continue;
    const key = labelKey(text);
    if (!key || el.matches(NOT_LABELS) || isTaught(key, el)) continue;
    if (!wanted.has(key) && (names || wanted.size >= MAX_FIELDS || !looksLikeLabel(el, text))) continue;
    if (el.closest(MENUS)) continue;
    if (!wanted.has(key)) wanted.set(key, [oneLine(text).replace(/\s*:$/, "")]);
    const sameLabel = wanted.get(key);
    if (!isVisible(el)) continue;
    // A row with the label and a field to write in, not the label itself.
    if (el.tagName !== "LABEL" && el.querySelector("input, select, textarea")) continue;
    labels.set(key, [...(labels.get(key) ?? []), el]);
    for (const { text: raw, at } of valuesNextTo(el)) add(sameLabel, raw, at, el, el);
  }

  // Then the lines that have no element for the label.
  for (const field of plainFields()) {
    const key = labelKey(field.name);
    if (labels.get(key)?.some((label) => label.contains(field.el))) continue; // done above
    if (field.el.closest(MENUS) || isTaught(key, field.el)) continue;
    if (!names && !wanted.has(key) && wanted.size < MAX_FIELDS && looksLikeField(field)) wanted.set(key, [field.name]);
    if (wanted.has(key)) add(wanted.get(key), field.value, field.at, field.from, field.el);
  }
  return found;
}

// --- Where a value comes from -------------------------------------------
// While the mouse is over a field in the app, frames show here where its
// value stands: for a filled field the place with that same value, for an
// empty one every place it could be taken from. Over the fill button, the same for
// all the empty fields at once (a list of names). It is looked up again each
// time, so what you see is what the page says now; if it is not here,
// nothing shows.
let sources = []; // { at (element or Range), from (the label), box, nameBox, label }

function showSources(name, value) {
  hidePreview();
  const all = Array.isArray(name);
  const plain = (name) => name.replace(/\s*:\s*$/, "");
  for (const [found, options] of findValues(all ? name : [name])) {
    const shown = value === null ? options : options.filter((o) => o.value === value).slice(0, 1);
    const label = plain(found) + (all ? "" : value === null ? ": hentes herfra" : ": værdien kom herfra");
    sources.push(...shown.map(({ at, from }) => ({ at, from, box: newBox(), nameBox: newBox(), label })));
  }
  if (!sources.length) return;
  const inView = ({ at }) => {
    const { top, bottom } = at.getBoundingClientRect();
    return top >= 0 && bottom <= window.innerHeight;
  };
  if (!sources.some(inView)) {
    const { at } = sources[0];
    const el = at instanceof Range ? at.startContainer : at;
    (el.nodeType === Node.ELEMENT_NODE ? el : el.parentElement)?.scrollIntoView({ block: "center" });
  }
  drawSources();
}

function drawSources() {
  for (const { at, from, box, nameBox, label } of sources) {
    const value = at.getBoundingClientRect();
    const name = from.getBoundingClientRect();
    // One frame around both. But a column's heading can be many rows above
    // the value: then each gets its own, so the rows between stay outside.
    const apart = Math.max(value.top - name.bottom, name.top - value.bottom) > 30;
    drawBox(box, apart ? value : around(name, value), "#2e9e5b", label);
    if (apart) drawBox(nameBox, name, "#2e9e5b", "");
    else nameBox.remove();
  }
}

function hideSources() {
  for (const { box, nameBox } of sources) {
    box.remove();
    nameBox.remove();
  }
  sources = [];
}

// --- Ctrl+Shift+Space: the row under the mouse as a merge field ---------
// Finds the label and the value the mouse is over, as { name, value, rect }:
// - in a table: the pair of cells, or the cell and the heading over it;
// - <dt>/<dd>: the term is the label, the description the value;
// - the line with "Label: value";
// - else two pieces of text side by side.
function fieldUnderMouse() {
  const taught = learnedUnderMouse();
  if (taught || !USE_STANDARD) return taught;
  const start = blockUnderMouse();
  if (!start) return null;
  const cell = start.closest("td, th");
  const inTable = cell && fieldInTable(cell);
  if (inTable) return inTable;
  // The mouse may be over just the value (in a flex row, "0111" is a block
  // of its own), so try the element and then a few levels up, as long as
  // the text stays short enough to be one row.
  let el = start;
  for (let i = 0; i < 4 && el && el !== document.body; i++, el = el.parentElement) {
    if (cell && !cell.contains(el)) break;
    if (i > 0 && (el.innerText ?? "").length > 300) break;
    const field = fieldInList(el) ?? lineUnderMouse(el, i === 0 ? 30 : 0) ?? twoParts(el);
    if (field) return field;
  }
  return null;
}

function learnedUnderMouse() {
  if (!hovered?.isConnected || hovered.id === "note-editor-overlay-host") return null;
  const node = (at) => (at instanceof Range ? at.commonAncestorContainer : at);
  let best = null;
  let shortest = Infinity;
  for (const field of learnedFields()) {
    const [label, at] = [field.label.getBoundingClientRect(), field.at.getBoundingClientRect()];
    // Far apart, the box around both has other fields in it.
    const apart = Math.max(at.top - label.bottom, label.top - at.bottom) > 30;
    const rect = apart ? at : around(label, at);
    if (mouse.y < rect.top || mouse.y > rect.bottom) continue;
    // Beside it on the same line is fine, but only in the element they are in.
    const both = document.createRange();
    both.setStartBefore(node(field.label));
    both.setEndAfter(node(field.at));
    if (both.collapsed) both.setStartBefore(node(field.at)); // the value stands first
    if (!apart && both.commonAncestorContainer !== document.body && !both.commonAncestorContainer.contains(hovered)) continue;
    const away = Math.max(rect.left - mouse.x, mouse.x - rect.right, 0);
    if ((apart && away) || away >= shortest) continue;
    shortest = away;
    best = asField(field.name, field.value, field.label, field.at, rect);
  }
  return best;
}

// `label` and `at`: the elements or Ranges that show the two.
function asField(name, value, label, at, rect = around(label.getBoundingClientRect(), at.getBoundingClientRect())) {
  name = oneLine(name).replace(/\s*:$/, "");
  value = oneLine(value);
  return name && value && name.length <= 60 ? { name, value, label, at, rect } : null;
}

function fieldInTable(cell) {
  const row = cell.parentElement;
  if (row.tagName !== "TR" || isHeadingRow(row)) return null;
  const cells = [...row.cells].filter((c) => !/^\s*:\s*$/.test(c.textContent));
  if (cells.length < 2) return null;
  // Three columns or more with headings: the value is this cell.
  if (cells.length > 2) {
    const rows = [...row.closest("table").rows];
    const heading = rows.slice(0, rows.indexOf(row)).findLast(isHeadingRow);
    const head = heading && cellInColumn(heading, cell);
    if (head) return asField(labelText(head), valueText(cell), head, cell, cell.getBoundingClientRect());
  }
  // "Areal | 120 | Ejer | Hans" is two pairs.
  const at = Math.max(0, cells.indexOf(cell));
  const first = cells.length % 2 === 0 ? at - (at % 2) : 0;
  const [label, value] = [cells[first], cells[first + 1]];
  if (/:\s*\S/.test(oneLine(labelText(label)))) return null; // "Ejer: Hans" in one cell
  return asField(labelText(label), valueText(value), label, value);
}

function fieldInList(el) {
  if (el.tagName !== "DT" && el.tagName !== "DD") return null;
  let term = el;
  while (term?.tagName === "DD") term = term.previousElementSibling;
  const value = el.tagName === "DD" ? el : el.nextElementSibling;
  if (term?.tagName !== "DT" || value?.tagName !== "DD") return null;
  return asField(labelText(term), valueText(value), term, value);
}

// The "Label: value" the mouse is over in a block with one or more of them,
// or at most `reach` pixels above or below.
function lineUnderMouse(el, reach) {
  const lines = linesIn(el);
  let best = null;
  let shortest = Infinity;
  lines.forEach((line, i) => {
    for (let start = 0; start !== -1; start = nextLabel(line, start + 1)) {
      const field = fieldInLine(lines, i, start);
      if (!field) continue;
      const rect = around(field.from.getBoundingClientRect(), field.at.getBoundingClientRect());
      const away = (at, low, high) => Math.max(low - at, at - high, 0);
      const down = away(mouse.y, rect.top, rect.bottom);
      const distance = down * 1000 + away(mouse.x, rect.left, rect.right);
      if (down > reach || distance >= shortest) continue;
      shortest = distance;
      best = asField(field.name, field.value, field.from, field.at, rect);
    }
  });
  return best;
}

function twoParts(el) {
  const parts = [...el.children].filter((child) => isVisible(child) && !hasNoText(child) && valueText(child).trim());
  if (parts.length < 2 || parts.length > 3) return null;
  const rest = document.createRange();
  rest.setStartBefore(parts[1]);
  rest.setEndAfter(parts.at(-1));
  return asField(valueText(parts[0]), parts.slice(1).map(valueText).join(" "), parts[0], rest, el.getBoundingClientRect());
}

// The smallest box with both in it.
function around(a, b) {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  return new DOMRect(left, top, Math.max(a.right, b.right) - left, Math.max(a.bottom, b.bottom) - top);
}

function pickField() {
  const field = fieldUnderMouse();
  if (!field) return null;
  drawFrame(field.rect, "#2e9e5b", `Sendt som felt: ${field.name}`);
  // Only the flash: by then the app may be showing where a value stands.
  setTimeout(() => (ctrlDown ? showPreview() : frame?.remove()), 700);
  return { name: field.name, value: field.value, url: location.href, title: document.title };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "pick-field") {
    const result = pickField();
    if (result) sendResponse(result);
    return;
  }
  // The app wants merge field values. Every frame that found something
  // sends it on its own: a normal answer could only come from one of them,
  // and the others may have another value for the same name.
  // Without names it wants all fields, to suggest from.
  if (msg?.type === "find-values") {
    const answer = (more) =>
      chrome.runtime.sendMessage({ type: "values-found", id: msg.id, ...more }).catch(() => {});
    answer({ searching: true }); // so a slow frame is waited for
    const fields = [...findValues(msg.names)].slice(0, MAX_FIELDS).map(([name, options]) => ({
      name,
      options: options.map(({ value, where }) => ({ value, where })),
    }));
    answer({ fields });
    return;
  }
  if (msg?.type === "show-source") {
    if (typeof msg.name !== "string" && !Array.isArray(msg.name)) hideSources();
    else showSources(msg.name, typeof msg.value === "string" ? msg.value : null);
    return;
  }
  // The app wants to link a note to this page.
  if (msg?.type === "page-info") {
    sendResponse({ url: location.href, title: document.title });
    return;
  }
  // Ctrl held in the editor window while the mouse is over this one.
  if (msg?.type === "preview") {
    keysChanged(msg.on, msg.shift === true);
    return;
  }
  if (msg?.type !== "pick-text") return;
  const result = pick();
  // Only the frame that has something answers; the others stay quiet.
  if (result) sendResponse(result);
});

// --- Writing a note into a text field on this page ------------------------
// background.js sends the open note page as finished text (plain and simple
// HTML). It goes into the text field under the mouse, or else the one last
// clicked in here, at the cursor.

// Kinds of <input> that hold free text.
const TEXT_INPUTS = new Set(["text", "search", "email", "url", "tel", ""]);

// The text field that node is part of: a <textarea>, a text <input>, or the
// outermost element of a contenteditable editor. null for anything else.
function editableOf(node) {
  let el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  if (!el) return null;
  const field = el.closest("textarea, input");
  if (field) {
    if (field.disabled || field.readOnly) return null;
    if (field.tagName === "TEXTAREA" || TEXT_INPUTS.has(field.getAttribute("type") ?? "")) return field;
    return null;
  }
  if (!el.isContentEditable) return null;
  while (el.parentElement?.isContentEditable) el = el.parentElement;
  return el;
}

// The field last clicked or typed in, and (for a contenteditable editor)
// where its cursor was, since that can be lost when you click elsewhere.
let lastField = null;
let lastRange = null;
document.addEventListener("focusin", (e) => {
  const field = editableOf(e.target);
  if (field) lastField = field;
}, true);
document.addEventListener("selectionchange", () => {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return;
  const field = editableOf(sel.anchorNode);
  if (field && !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) {
    lastField = field;
    lastRange = sel.getRangeAt(0).cloneRange();
  }
});

// Only simple formatting is let through, without any attributes (except a
// highlight colour). The HTML comes from our own app, but this is the last
// step before someone else's page, so it is checked here as well.
const SAFE_TAGS = new Set(["P", "BR", "STRONG", "B", "EM", "I", "U", "S", "H1", "H2", "H3", "UL", "OL", "LI", "BLOCKQUOTE", "MARK"]);
function safeHtml(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const clean = (parent) => {
    for (const child of [...parent.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) continue;
      if (child.nodeType !== Node.ELEMENT_NODE) { child.remove(); continue; }
      clean(child);
      if (!SAFE_TAGS.has(child.tagName)) {
        // Unknown tags go, but their text stays (except scripts and styles).
        if (["SCRIPT", "STYLE", "TEMPLATE"].includes(child.tagName)) child.remove();
        else child.replaceWith(...child.childNodes);
        continue;
      }
      const color = child.tagName === "MARK" ? child.style.backgroundColor : "";
      for (const attr of [...child.attributes]) child.removeAttribute(attr.name);
      if (color) child.style.backgroundColor = color;
    }
  };
  clean(doc.body);
  return doc.body.innerHTML;
}

function insertIntoTextField(field, text) {
  // A one-line field gets one line.
  if (field instanceof HTMLInputElement) text = text.replace(/\s*\n\s*/g, " ");
  // A field we didn't click in first: add at the end.
  if (field !== lastField) field.setSelectionRange(field.value.length, field.value.length);
  field.focus();
  // Like typing it: the page sees normal input events, and Ctrl+Z undoes it.
  if (document.execCommand("insertText", false, text)) return;
  // execCommand refused (e.g. this window has no focus): set the value and
  // tell the page, so frameworks like React and Angular notice.
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  field.setRangeText(text, start, end, "end");
  field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
}

function insertIntoEditor(editor, text, html) {
  editor.focus();
  // Put the cursor back where it was, or else at the end.
  const sel = window.getSelection();
  let range = lastRange && editor.contains(lastRange.startContainer) ? lastRange : null;
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);

  // Most editors (CKEditor, TinyMCE, Quill, ProseMirror, ...) handle a paste
  // themselves and keep their own data in step, so hand it over as a paste.
  const data = new DataTransfer();
  data.setData("text/plain", text);
  data.setData("text/html", html);
  const paste = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
  // Sent from where the cursor is, so the editor's own listeners hear it.
  const at = range.startContainer;
  const from = at.nodeType === Node.ELEMENT_NODE ? at : at.parentElement;
  (from && editor.contains(from) ? from : editor).dispatchEvent(paste);
  if (paste.defaultPrevented) return; // the editor took it

  // A plain contenteditable: insert the HTML like the browser would.
  if (document.execCommand("insertHTML", false, html)) return;
  // Last resort: put the HTML in by hand at the cursor.
  const fragment = range.createContextualFragment(html);
  range.deleteContents();
  range.insertNode(fragment);
  editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
}

// A short green frame around the field that got the text.
function flash(field) {
  const old = field.style.outline;
  field.style.outline = "2px solid #3fb950";
  setTimeout(() => { field.style.outline = old; }, 700);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== "insert-text" || typeof msg.text !== "string" || typeof msg.html !== "string") return;
  const field = editableOf(hovered) ?? (lastField?.isConnected ? lastField : null) ?? editableOf(document.activeElement);
  if (!field) return sendResponse({ error: "no-field" });
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    insertIntoTextField(field, msg.text);
  } else {
    insertIntoEditor(field, msg.text, safeHtml(msg.html));
  }
  lastField = field;
  flash(field);
  sendResponse({ ok: true });
});
