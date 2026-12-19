// Learning how a page is built from one example, and remembering it.
// picker.js gives the example (a label and its value that the user pointed
// out), and pointer.js uses what is remembered when it looks for fields.
// All three run on the same pages and share their functions.
//
// A rule says how a label and its value stand to each other in the HTML: the
// nearest element around both (the "row"), and the way down from it to each.
// It holds tags, classes and places, never text from the page.

const placeOf = (el) => [...el.parentElement.children].indexOf(el);
const stepOf = (el) => ({ tag: el.tagName, classes: [...el.classList], place: placeOf(el) });

// The elements from just inside `row` down to `el`.
function wayDown(row, el) {
  const way = [];
  for (let at = el; at !== row; at = at.parentElement) way.unshift(at);
  return way;
}

// Same tag, and at least half of the classes: "row odd" and "row even" are
// alike. When `loose`, the tag is enough.
function isAlike(step, el, loose) {
  if (step.tag !== el.tagName) return false;
  if (loose) return true;
  if (!step.classes.length) return el.classList.length === 0;
  return step.classes.filter((name) => el.classList.contains(name)).length * 2 >= step.classes.length;
}

// From a <b> or <span> up to the piece of text it is part of, but not so far
// that the other one is in it too.
function wholePiece(el, other) {
  if (el.matches(FORM_FIELDS)) return el;
  while (!isBlock(el) && el.parentElement && !el.parentElement.contains(other)) el = el.parentElement;
  return el;
}

// The rule for a label and a value that are each in an element, or null when
// one is inside the other.
function learnRule(labelEl, valueEl, loose) {
  if (labelEl.contains(valueEl) || valueEl.contains(labelEl)) return null;
  const label = wholePiece(labelEl, valueEl);
  const value = wholePiece(valueEl, labelEl);
  let row = label.parentElement;
  while (!row.contains(value)) row = row.parentElement;
  const down = wayDown(row, label);
  const across = wayDown(row, value);
  const rule = {
    kind: "pair",
    loose,
    row: stepOf(row),
    label: down.map(stepOf),
    value: across.map(stepOf),
    offset: placeOf(across[0]) - placeOf(down[0]),
    colon: /:\s*$/.test(labelText(label)),
    // Levels where the two stand at the same place in lists of the same
    // length: the labels in one column and the values in another. There,
    // every place counts, and not only the one that was shown.
    columns: down.map((el, i) => {
      if (i === 0 || down.length !== across.length) return false;
      const [a, b] = [el.parentElement.children, across[i].parentElement.children];
      return a.length > 1 && a.length === b.length && placeOf(el) === placeOf(across[i]) &&
        [...a].every((other) => other.tagName === el.tagName);
    }),
    turn: null,
  };
  // The value looks just like a label (<span>Ejer</span><span>Hans</span>...):
  // only the order tells them apart, so count: every second one is a label.
  if (rowOf(rule, value)) {
    const alike = [...row.children].filter((el) => isAlike(rule.label[0], el, loose));
    const [from, to] = [alike.indexOf(down[0]), alike.indexOf(across[0])];
    const every = Math.abs(to - from) + 1;
    rule.turn = { every, at: from % every };
  }
  return rule;
}

// The way to `el` from its row, when it looks like a label of this rule.
function rowOf(rule, el) {
  const way = [];
  for (let i = rule.label.length - 1; i >= 0; i--, el = el.parentElement) {
    const step = rule.label[i];
    if (!el?.parentElement || !isAlike(step, el, rule.loose)) return null;
    if (i > 0 && !rule.columns[i] && placeOf(el) !== step.place) return null;
    way.unshift(el);
  }
  return el && isAlike(rule.row, el, rule.loose) ? { row: el, way } : null;
}

function valueFor(rule, label) {
  const found = rowOf(rule, label);
  if (!found) return null;
  const { row, way } = found;
  if (rule.turn) {
    const alike = [...row.children].filter((el) => isAlike(rule.label[0], el, rule.loose));
    if (alike.indexOf(way[0]) % rule.turn.every !== rule.turn.at) return null;
  }
  let at = row.children[placeOf(way[0]) + rule.offset];
  for (let i = 0; i < rule.value.length; i++) {
    if (i > 0) at = at.children[rule.columns[i] ? placeOf(way[i]) : rule.value[i].place];
    if (at?.tagName !== rule.value[i].tag) return null;
  }
  // The next label, where the value should have been.
  return !rule.turn && rowOf(rule, at) ? null : at;
}

// Two more kinds, for text where the value has no element of its own. Reading
// the line is left to pointer.js; the rule only says which lines.
// - "inline": "<p><b>Ejer:</b> Hans</p>", the label is marked;
// - "line": "<li>Ejer: Hans</li>", only the colon tells the two apart.
function learnInline(label) {
  const block = blockOf(label);
  if (block === label || !block.parentElement) return null;
  return {
    kind: "inline",
    loose: false,
    around: stepOf(block.parentElement),
    way: [block, ...wayDown(block, label)].map(stepOf),
    colon: hasColon(label),
  };
}

function learnLine(label) {
  const block = blockOf(label instanceof Range ? label.startContainer.parentElement : label);
  if (!block.parentElement || block === document.body) return null;
  return { kind: "line", loose: false, around: stepOf(block.parentElement), way: [stepOf(block)] };
}

// In the label, or right after it: "<b>Ejer</b>: Hans".
function hasColon(label) {
  if (/:\s*$/.test(labelText(label))) return true;
  const after = document.createRange();
  after.setStartAfter(label);
  after.setEndAfter(blockOf(label).lastChild);
  return /^\s*:/.test(after.toString());
}

// Does `el` end the same way down as in the rule?
function fitsWay(rule, el) {
  for (const step of rule.way.toReversed()) {
    if (!el || !isAlike(step, el, false)) return false;
    el = el.parentElement;
  }
  return el !== null && isAlike(rule.around, el, false);
}

function fieldsInLines(block) {
  const fields = [];
  const lines = linesIn(block);
  lines.forEach((line, i) => {
    if (blockOf(line.parts[0].node.parentElement) !== block) return; // a block inside this one
    for (let start = 0; start !== -1; start = nextLabel(line, start + 1)) {
      const field = fieldInLine(lines, i, start);
      if (field && looksLikeField(field)) fields.push({ name: field.name, value: oneLine(field.value), label: field.from, at: field.at });
    }
  });
  return fields;
}

// Every field on the page that fits the rule: { name, value, label, at }.
function fieldsBy(rule) {
  const last = rule.kind === "pair" ? rule.label.at(-1) : rule.way.at(-1);
  const fields = [];
  for (const el of document.body.getElementsByTagName(last.tag)) {
    if (fields.length >= MAX_FIELDS) break;
    if (rule.kind === "line") {
      if (fitsWay(rule, el) && isVisible(el) && !el.closest(MENUS)) fields.push(...fieldsInLines(el));
      continue;
    }
    if (el.textContent.length > 1000) continue; // a container, not a label
    let at = null;
    if (rule.kind === "pair") {
      at = valueFor(rule, el);
      if (at && !isVisible(at)) continue;
      if (rule.colon && !/:\s*$/.test(labelText(el))) continue;
    } else if (fitsWay(rule, el) && isVisible(el) && (!rule.colon || hasColon(el))) {
      at = fromSameBlock(el)[0]?.at;
    }
    if (!at || !isVisible(el) || el.closest(MENUS)) continue;
    const field = pairOf(el, at);
    if (field) fields.push(field);
  }
  if (rule.kind !== "pair") return fields;
  // Something with another field inside it is a wrapper, not a field.
  return fields.filter((f) => !fields.some((o) => o !== f && (f.label.contains(o.label) || f.at.contains(o.label))));
}

// The element that holds just this text, for a Range over the text in one.
function elementOf(at) {
  if (!(at instanceof Range)) return at;
  const text = (t) => oneLine(t).replace(/\s*:$/, "");
  const around = at.commonAncestorContainer;
  return [at.startContainer.parentElement, around.nodeType === Node.ELEMENT_NODE ? around : around.parentElement]
    .find((el) => el && text(el.textContent) === text(at.toString())) ?? null;
}

// All fields like the one that was chosen, which is always among them, also
// when no rule fits it; then `rule` is null, and it can't be remembered.
// The rules are tried from the most certain. One that finds more than the one
// field is the best sign that it is right. Last comes one without the
// classes, since they may be different for each field.
function fieldsLike(pair) {
  const [label, value] = [elementOf(pair.label), elementOf(pair.at)];
  const tries = [
    () => label && value && learnRule(label, value, false),
    () => label && learnInline(label),
    () => learnLine(pair.label),
    () => label && value && learnRule(label, value, true),
  ];
  let best = { fields: [pair], shown: pair, loose: false, rule: null };
  for (const learn of tries) {
    const rule = learn();
    if (!rule) continue;
    const fields = fieldsBy(rule);
    const i = fields.findIndex((f) => f.name === pair.name && f.value === pair.value);
    if (i === -1 || (best.rule && fields.length <= best.fields.length)) continue;
    best = { fields: fields.with(i, pair), shown: pair, loose: rule.loose, rule };
    if (fields.length > 1) break;
  }
  return best;
}

// --- Remembered for this site ---------------------------------------------
// In chrome.storage.local, a list for each address ("layout:bbr.dk"), as
// { id, name, learnedAt, rule }. `rule` is JSON text.
// layouts.html shows them all, and is where they are renamed and deleted.

const SITE_KEY = `layout:${siteName()}`;
let learned = []; // the rules for this site: { rule, name }

function siteName() {
  if (location.host) return location.host;
  try {
    return new URL(self.origin).host; // a frame written by the page around it
  } catch {
    return ""; // a file, or a frame without an address: nothing to remember it by
  }
}

// Only the kinds of rule this version makes. The list may hold others (the
// address rules from the learn-case-id experiment, kind "address"), and one
// of those would stop every lookup on the site, so they are skipped. They
// stay stored, and the options page can still delete them.
const KINDS = new Set(["pair", "inline", "line"]);

function useLearned(list) {
  learned = [];
  for (const { rule, name } of Array.isArray(list) ? list : []) {
    try {
      const how = JSON.parse(rule);
      if (KINDS.has(how?.kind)) learned.push({ rule: how, name });
    } catch {
      // not a rule we can read: skip it
    }
  }
}
chrome.storage.local.get(SITE_KEY).then((stored) => useLearned(stored[SITE_KEY]));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[SITE_KEY]) return;
  useLearned(changes[SITE_KEY].newValue);
});

// What is remembered that already finds all of these fields, if anything. It
// may look different from the rule they came from, so compare what they find.
function alreadyLearned(fields) {
  const key = ({ name, value }) => JSON.stringify([labelKey(name), value]);
  return learned.find(({ rule }) => {
    const known = new Set(fieldsBy(rule).map(key));
    return fields.every((field) => known.has(key(field)));
  });
}

// Gives false when it could not be stored: the extension was reloaded, and this
// page still has the old copy.
async function remember(rule, name) {
  const added = {
    // crypto.randomUUID is missing on plain http:// pages
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    name: `Felter som "${name}"`,
    learnedAt: new Date().toISOString(),
    rule: JSON.stringify(rule),
  };
  try {
    const { [SITE_KEY]: list = [] } = await chrome.storage.local.get(SITE_KEY);
    await chrome.storage.local.set({ [SITE_KEY]: [...list, added] });
    return true;
  } catch {
    return false;
  }
}

// The fields on the page that the remembered rules find. Used by pointer.js.
function learnedFields() {
  const fields = [];
  for (const { rule } of learned) {
    for (const field of fieldsBy(rule)) {
      const start = (at) => (at instanceof Range ? at.startContainer : at);
      if (!fields.some((f) => start(f.label) === start(field.label) && f.value === field.value)) fields.push(field);
    }
  }
  return fields;
}
