// The list in layouts.html. The rules are stored by layouts.js, a list for
// each site under "layout:<address>"; the pages follow changes by themselves.

const PREFIX = "layout:";
const main = document.querySelector("main");

// Read again before each change: a page may have added one in the meantime.
async function change(key, update) {
  const { [key]: list = [] } = await chrome.storage.local.get(key);
  const next = update(list);
  if (next.length) await chrome.storage.local.set({ [key]: next });
  else await chrome.storage.local.remove(key);
}

function element(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children); // text only, never HTML
  return el;
}

function row(key, { id, name, learnedAt, rule }) {
  const input = element("input", { value: name, maxLength: 80, ariaLabel: "Navn" });
  input.addEventListener("change", () => {
    const text = input.value.trim();
    if (!text) input.value = name;
    else change(key, (list) => list.map((one) => (one.id === id ? { ...one, name: text } : one)));
  });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); });
  const remove = element("button", { type: "button", ariaLabel: `Slet ${name}` }, "Slet");
  remove.addEventListener("click", () => change(key, (list) => list.filter((one) => one.id !== id)));
  const guess = JSON.parse(rule).loose
    ? [element("span", { className: "guess", title: "Felterne er ikke mærket ens på siden, så reglen kan tage for meget med" }, "Gæt")]
    : [];
  return element("li", {}, input, ...guess, element("time", { dateTime: learnedAt }, new Date(learnedAt).toLocaleDateString("da-DK")), remove);
}

async function show() {
  const sites = Object.entries(await chrome.storage.local.get())
    .filter(([key]) => key.startsWith(PREFIX))
    .sort(([a], [b]) => a.localeCompare(b));
  main.replaceChildren(
    ...sites.flatMap(([key, list]) => [
      element("h2", {}, key.slice(PREFIX.length)),
      element("ul", {}, ...list.map((one) => row(key, one))),
    ]),
  );
  if (!sites.length) main.append(element("p", {}, "Der er ikke lært noget endnu."));
}

chrome.storage.onChanged.addListener((_changes, area) => { if (area === "local") show(); });
show();
