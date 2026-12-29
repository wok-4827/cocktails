"use strict";
// Cocktail-Finder: Startseite → Zutatenauswahl → Trefferliste → Cocktail. Die Cocktails kommen aus einer
// ausgewählten Datei (cocktails.json, gleiches Format wie die Xcode-App) und werden samt eigenen
// Bewertungen und Änderungen nur im Browser gespeichert (Cache Storage), die Seite selbst hält sw.js
// bereit. Nichts davon verlässt das Gerät, außer über "Daten sichern". Inhalte kommen nur über
// textContent in die Seite, nie als HTML.
// Alle Seiten unter derselben github.io-Adresse teilen sich den Speicher: Namen beginnen mit "cocktails-".

// ── Logik (ohne Seite, auch einzeln testbar) ────────────────────────────

const RATERS = ["Do", "Ju", "Ma", "Mo"];   // Reihenfolge wie in der Datei
const TOP_RATING = 4.5, TOP_COUNT = 5;     // "Wichtigste fehlende Zutaten"

const number = (v, digits) => v.toFixed(digits).replace(".", ",");
const byName = (a, b) => a.localeCompare(b, "de");

const isPicture = v => typeof v === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(v);

// Bilddatei: {"cocktailbilder": [{ name, bild, quelle }]}. null, wenn es keine ist.
function readPictures(text) {
  let file;
  try { file = JSON.parse(text); } catch { return null; }
  if (!file || !Array.isArray(file.cocktailbilder)) return null;
  return file.cocktailbilder.filter(p => p && typeof p.name === "string" && isPicture(p.bild));
}

// Ergänzt Bilder über den Namen (Akzente und Satzzeichen egal); eigene Fotos bleiben. Ergebnis: Anzahl
function addPictures(db, pictures) {
  const key = name => name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
  const found = new Map(pictures.map(p => [key(p.name), p]));
  let count = 0;
  for (const c of realCocktails(db)) {
    const picture = found.get(key(c.name));
    if (!picture || c.eigen || (c.bild && !c.bildquelle)) continue;
    c.bild = picture.bild;
    c.bildquelle = String(picture.quelle || "unbekannt");
    count++;
  }
  return count;
}

// Prüft die Datei und ergänzt Fehlendes (die Xcode-App lässt leere Angaben beim Export weg).
function readDatabase(text) {
  let file;
  try { file = JSON.parse(text); } catch { throw new Error("Das ist keine Cocktaildatei."); }
  const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
  const isNumber = v => typeof v === "number" && Number.isFinite(v);
  if (!isObject(file) || !Array.isArray(file.cocktails) || !Array.isArray(file.ingredients_meta)
      || !file.cocktails.every(c => isObject(c) && typeof c.name === "string")
      || !file.ingredients_meta.every(m => isObject(m) && typeof m.name === "string" && typeof m.group === "string"))
    throw new Error("Das ist keine Cocktaildatei.");
  const db = {
    cocktails: file.cocktails.map(c => ({
      name: c.name,
      alcohol_ml: isNumber(c.alcohol_ml) ? c.alcohol_ml : null,
      volume_ml: isNumber(c.volume_ml) ? c.volume_ml : null,
      ratings: RATERS.map((_, i) => Array.isArray(c.ratings) && isNumber(c.ratings[i]) ? c.ratings[i] : null),
      ingredients: Object.fromEntries(Object.entries(isObject(c.ingredients) ? c.ingredients : {})
        .map(([name, amount]) => [name, String(amount)])),
      ...(c.eigen === true ? { eigen: true } : {}),   // auf dem Gerät angelegt
      ...(isPicture(c.bild) ? { bild: c.bild } : {}),
      ...(isPicture(c.bild) && typeof c.bildquelle === "string" ? { bildquelle: c.bildquelle } : {}),   // fehlt bei eigenen Fotos
    })),
    ingredients_meta: file.ingredients_meta.map(m => ({
      name: m.name, group: m.group, alcohol_percent: isNumber(m.alcohol_percent) ? m.alcohol_percent : null })),
  };
  if (!realCocktails(db).length) throw new Error("Die Datei enthält keine Cocktails.");
  if (Array.isArray(file.zutatenlisten))
    db.zutatenlisten = file.zutatenlisten.filter(l => isObject(l) && typeof l.name === "string" && Array.isArray(l.zutaten))
      .map(l => ({ name: l.name, zutaten: l.zutaten.filter(z => typeof z === "string") }));
  return db;
}

// Einträge ohne Volumen und Zutaten sind nur Zwischenüberschriften
const realCocktails = db => db.cocktails.filter(c => c.volume_ml !== null && Object.keys(c.ingredients).length);

// Kennung → Cocktail. Manche Namen gibt es doppelt (mit und ohne Alkohol), dann "Flamingo (2)".
function indexCocktails(db) {
  const index = new Map();
  for (const c of realCocktails(db)) {
    let id = c.name;
    for (let n = 2; index.has(id); n++) id = `${c.name} (${n})`;
    index.set(id, c);
  }
  return index;
}

const isAlcoholFree = c => !c.alcohol_ml;
const relativeAlcohol = c => c.volume_ml > 0 && c.alcohol_ml !== null ? c.alcohol_ml / c.volume_ml * 100 : null;
const missingIn = (c, available) => Object.keys(c.ingredients).filter(name => !available.has(name)).sort(byName);

// raters: je Bewerter true/false, ob er in den Durchschnitt eingeht
function average(c, raters) {
  const values = c.ratings.filter((v, i) => v !== null && raters[i]);
  return values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
}

// Menge in cl oder null, z. B. bei "x" (nach Bedarf) und "50 g"
const centiliters = amount => /^\d+([.,]\d+)?$/.test(amount) ? parseFloat(amount.replace(",", ".")) : null;
const cleanAmount = text => text.trim().replace(/^([\d.,]+)\s*cl$/i, "$1");
const amountText = amount => amount.toLowerCase() === "x" ? "nach Bedarf"
  : centiliters(amount) === null ? amount : amount.replace(".", ",") + " cl";

// Volumen und Alkohol in ml aus den Mengen
function totals(ingredients, meta) {
  const percent = new Map(meta.map(m => [m.name, m.alcohol_percent || 0]));
  let volume = 0, alcohol = 0;
  for (const [name, amount] of Object.entries(ingredients)) {
    const strength = percent.get(name) || 0;
    // Alkohol ohne Mengenangabe zählt als Spritzer (0,1 cl), damit der Cocktail nicht als alkoholfrei gilt
    const ml = (centiliters(amount) ?? (strength ? 0.1 : 0)) * 10;
    volume += ml;
    alcohol += ml * strength / 100;
  }
  const round = v => Math.round(v * 100) / 100;
  return { volume_ml: round(volume), alcohol_ml: round(alcohol) };
}

// Prüft das Formular für eigene Cocktails. rows: [[Zutat, Menge]], leere Zeilen zählen nicht.
// Der Name muss eindeutig sein; id ist die Kennung des bearbeiteten Cocktails oder null.
function ownCocktail(index, meta, id, { name, rows, ratings }) {
  name = name.trim();
  if (!name) throw new Error("Bitte einen Namen eintragen.");
  const same = text => text.toLowerCase() === name.toLowerCase();
  if ([...index].some(([other, c]) => other !== id && (same(other) || same(c.name))))
    throw new Error(`Einen Cocktail „${name}“ gibt es schon. Bitte einen anderen Namen wählen.`);
  const ingredients = new Map();
  for (const [ingredient, text] of rows) {
    const amount = cleanAmount(text);
    if (!ingredient && !amount) continue;
    if (!ingredient) throw new Error(`Bitte zur Menge „${amount}“ eine Zutat wählen.`);
    if (!amount) throw new Error(`Bitte bei „${ingredient}“ eine Menge eintragen (oder x).`);
    if (ingredients.has(ingredient)) throw new Error(`„${ingredient}“ ist doppelt eingetragen.`);
    ingredients.set(ingredient, amount);
  }
  if (!ingredients.size) throw new Error("Bitte mindestens eine Zutat eintragen.");
  const amounts = Object.fromEntries(ingredients);
  return { name, ...totals(amounts, meta), ratings, ingredients: amounts, eigen: true };
}

// Zutatengruppen in der Reihenfolge der Datei: [{ name, alcohol, items }]
function ingredientGroups(meta) {
  const groups = new Map();
  for (const m of meta) {
    if (!groups.has(m.group)) groups.set(m.group, { name: m.group, alcohol: false, items: [] });
    const group = groups.get(m.group);
    group.items.push(m);
    if (m.alcohol_percent > 0) group.alcohol = true;
  }
  for (const group of groups.values()) group.items.sort((a, b) => byName(a.name, b.name));
  return [...groups.values()];
}

// Treffer: [{ id, cocktail, average, missing }]. mode "enthalten": Cocktails mit allen gewählten Zutaten
// (ohne Auswahl alle), "vorhanden": nur mit den gewählten Zutaten mixbar.
function findCocktails(index, mode, selected, { alcoholFree, raters }) {
  const hits = [];
  for (const [id, cocktail] of index) {
    if (alcoholFree && !isAlcoholFree(cocktail)) continue;
    const missing = mode === "enthalten" && !selected.size ? [] : missingIn(cocktail, selected);
    const fits = mode === "enthalten" ? [...selected].every(name => name in cocktail.ingredients) : !missing.length;
    if (fits) hits.push({ id, cocktail, average: average(cocktail, raters), missing });
  }
  return hits;
}

// Zutaten, die als einzige für gut bewertete Cocktails fehlen: [{ name, hits }], die häufigsten zuerst
function topMissing(index, selected, { alcoholFree, raters }) {
  const found = new Map();
  for (const [id, cocktail] of index) {
    const value = average(cocktail, raters);
    if (value === null || value < TOP_RATING || (alcoholFree && !isAlcoholFree(cocktail))) continue;
    const missing = missingIn(cocktail, selected);
    if (missing.length !== 1) continue;
    if (!found.has(missing[0])) found.set(missing[0], []);
    found.get(missing[0]).push({ id, cocktail, average: value, missing });
  }
  return [...found].map(([name, hits]) => ({ name, hits: sortHits(hits, { key: "bewertung", up: false }) }))
    .sort((a, b) => b.hits.length - a.hits.length || byName(a.name, b.name)).slice(0, TOP_COUNT);
}

// Cocktails ohne Bewertung stehen beim Sortieren danach immer am Ende
function sortHits(hits, { key, up }) {
  const rating = (a, b, up) => (a.average === null) - (b.average === null)
    || (a.average === null ? 0 : up ? a.average - b.average : b.average - a.average);
  const name = (a, b) => byName(a.cocktail.name, b.cocktail.name);
  const sign = up ? 1 : -1;
  return [...hits].sort((a, b) => key === "name" ? sign * name(a, b)
    : key === "bewertung" ? rating(a, b, up) || name(a, b)
    : sign * (a.missing.length - b.missing.length) || rating(a, b, false) || name(a, b));
}

// ── Seite ───────────────────────────────────────────────────────────────

function startApp() {
  const $ = id => document.getElementById(id);
  const main = $("main");
  let data = null, index = new Map(), groups = [];
  let pageStored = false;   // sw.js ist aktiv
  let view = null, search = "", option = "keine";
  const open = new Set();   // aufgeklappte Zutatengruppen
  const scroll = {};
  const trail = [];         // besuchte Ansichten, um "eine zurück" von "neu geöffnet" zu unterscheiden

  let settings = {
    alcoholFree: false, raters: RATERS.map(() => true),
    selected: { enthalten: [], vorhanden: [] },
    sorting: { enthalten: { key: "fehlt", up: true }, vorhanden: { key: "bewertung", up: false } },
  };
  try { settings = { ...settings, ...JSON.parse(localStorage.getItem("cocktails-einstellungen")) }; } catch { /* Standard */ }
  const saveSettings = () => {
    try { localStorage.setItem("cocktails-einstellungen", JSON.stringify(settings)); } catch { /* gilt nur bis zum Schließen */ }
  };

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(c => c !== null && c !== undefined && c !== ""));
    return node;
  }
  function button(className, text, action) {
    const b = el("button", { type: "button", className, textContent: text });
    b.onclick = action;
    return b;
  }
  function toggle(className, content, isOn, action) {
    const b = el("button", { type: "button", className }, ...content);
    const update = () => b.setAttribute("aria-pressed", isOn());
    b.onclick = () => { action(); update(); };
    update();
    return b;
  }
  function textField(value, label, placeholder, action) {
    const field = el("input", { type: "text", value, placeholder, autocomplete: "off", spellcheck: false });
    field.setAttribute("aria-label", label);
    field.setAttribute("autocorrect", "off");
    if (action) field.oninput = () => action(field.value);
    return field;
  }
  const note = text => el("p", { className: "note", textContent: text });
  const go = (...path) => { location.hash = path.map(encodeURIComponent).join("/"); };

  // ── Daten ──

  function use(db) {
    data = db;
    index = indexCocktails(db);
    groups = ingredientGroups(db.ingredients_meta);
    const known = new Set(db.ingredients_meta.map(m => m.name));
    for (const mode of ["enthalten", "vorhanden"])
      settings.selected[mode] = settings.selected[mode].filter(name => known.has(name));
  }

  const store = async db => (await caches.open("cocktails-daten")).put("data.json", new Response(JSON.stringify(db)));

  // Ändert eine Kopie und übernimmt sie erst, wenn sie gespeichert ist
  async function change(action) {
    const copy = structuredClone(data);
    action(copy, indexCocktails(copy));
    copy.geaendert = true;
    try { await store(copy); } catch (e) {
      alert("Speichern nicht möglich: " + (e.name === "QuotaExceededError" ? "Der Speicher reicht nicht aus." : e.message));
      return false;
    }
    use(copy);
    return true;
  }

  async function importFile(file) {
    try {
      const text = await file.text(), pictures = readPictures(text);
      if (pictures) {
        if (!data) throw new Error("Das ist die Bilddatei. Bitte zuerst die Cocktails laden.");
        let count = 0;
        if (await change(db => { count = addPictures(db, pictures); })) {
          render();
          alert(`${count} Bilder wurden ergänzt.`);
        }
        return;
      }
      const fresh = readDatabase(text);
      if (data && data.geaendert && !confirm("Auf diesem Gerät gibt es Änderungen, die noch nicht gesichert sind. "
          + "Die neue Datei ersetzt alle Bewertungen, Mengen, Fotos und eigenen Cocktails. Trotzdem laden?")) return;
      if (!fresh.zutatenlisten) {   // Datei der Xcode-App: eigene Zutatenlisten behalten
        fresh.zutatenlisten = data ? data.zutatenlisten : [];
        if (data && data.geaendert && data.zutatenlisten.length) fresh.geaendert = true;
      }
      await store(fresh);
      use(fresh);
      if (location.hash) location.hash = ""; else render();
    } catch (e) {
      const text = "Laden nicht möglich: " + (e.name === "QuotaExceededError"
        ? "Der Speicher auf diesem Gerät reicht nicht aus." : e.message);
      if (data) alert(text + "\nDie bisherigen Cocktails sind noch da."); else startView(text);
    }
  }

  // Teilen-Menü des iPhones ("In Dateien sichern"), sonst als Download
  async function exportFile() {
    const { geaendert, ...content } = data;
    const file = new File([JSON.stringify(content, null, 2)], "cocktails.json", { type: "application/json" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); } catch (e) {
        if (e.name !== "AbortError") alert("Sichern nicht möglich: " + e.message);
        return;
      }
    } else {
      const url = URL.createObjectURL(file);
      el("a", { href: url, download: file.name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    if (!geaendert) return;
    delete data.geaendert;
    await store(data).catch(() => {});   // schlimmstenfalls bleibt der Hinweis stehen
    showStatus();
  }

  function fileButton(text, className) {
    const input = el("input", { type: "file", hidden: true });
    input.onchange = () => { if (input.files[0]) importFile(input.files[0]); input.value = ""; };
    return el("div", {}, button(className, text, () => input.click()), input);
  }

  // ── Ansichten ──

  function startView(message) {
    $("back").hidden = true;
    main.replaceChildren(note(message || "Noch keine Cocktails auf diesem Gerät.\n"
      + "Wähle die Datei cocktails.json aus. Sie wird nur hier gespeichert und nicht hochgeladen."),
      fileButton("Cocktails laden", "primary"));
  }

  function statusText() {
    return [`${index.size} Cocktails`,
      data.geaendert ? "Es gibt Änderungen, die noch nicht gesichert sind." : "",
      pageStored ? "✓ Offline bereit" : "Bereite Offline-Betrieb vor …"].filter(Boolean).join("\n");
  }
  function showStatus() { if ($("status")) $("status").textContent = statusText(); }

  function homeView() {
    const more = button("more", "Datenbank bearbeiten", () => { search = ""; go("datenbank"); });
    more.append(el("span", { textContent: "›" }));
    const create = button("more", "Eigenen Cocktail anlegen", () => go("neu"));
    create.append(el("span", { textContent: "›" }));
    return [
      button("primary", "Cocktails, die alle gewählten Zutaten enthalten", () => go("enthalten")),
      button("primary", "Cocktails mit vorhandenen Zutaten", () => go("vorhanden")),
      el("h2", { textContent: "Einschränkung" }),
      el("div", { className: "card" }, toggle("check", [el("span", { textContent: "Nur alkoholfrei" })],
        () => settings.alcoholFree, () => { settings.alcoholFree = !settings.alcoholFree; saveSettings(); })),
      el("h2", { textContent: "Durchschnitt berechnen für" }),
      el("div", { className: "card two" }, ...RATERS.map((name, i) => toggle("check", [el("span", { textContent: name })],
        () => settings.raters[i], () => { settings.raters[i] = !settings.raters[i]; saveSettings(); }))),
      create, more,
      el("p", { id: "status", className: "note", textContent: statusText() }),
      button("reset plain", "Daten sichern", exportFile),
      fileButton("Cocktail- oder Bilddatei laden", "reset plain"),
    ];
  }

  // Bei "Nur alkoholfrei" zählen gewählte Zutaten aus gesperrten Gruppen nicht mit
  const isLocked = group => settings.alcoholFree && group.alcohol;
  function selection(mode) {
    const locked = new Set(groups.filter(isLocked).flatMap(g => g.items.map(m => m.name)));
    return new Set(settings.selected[mode].filter(name => !locked.has(name)));
  }

  function ingredientView(mode) {
    const show = button("primary", "", () => { search = ""; go(mode, "liste"); });
    const reset = button("reset", "Auswahl löschen", () => { settings.selected[mode] = []; saveSettings(); render(); });
    const updates = [];
    const update = () => {
      const selected = selection(mode);
      show.textContent = `Cocktails anzeigen (${findCocktails(index, mode, selected, settings).length})`;
      reset.hidden = !selected.size;
      updates.forEach(u => u(selected));
    };
    const section = group => {
      if (isLocked(group)) return el("div", { className: "card locked" }, group.name,
        el("small", { textContent: "alkoholhaltig" }));
      const badge = el("span");
      updates.push(selected => {
        const count = group.items.filter(m => selected.has(m.name)).length;
        badge.textContent = `${count}/${group.items.length}`;
        badge.className = count ? "badge some" : "badge";
      });
      const node = el("details", { className: "card", open: open.has(group.name) },
        el("summary", {}, el("span", { textContent: group.name }), badge),
        ...group.items.map(({ name, alcohol_percent: percent }) => toggle("check",
          [el("span", { textContent: name }), percent ? el("small", { textContent: String(percent).replace(".", ",") + " %" }) : null],
          () => settings.selected[mode].includes(name), () => {
            const chosen = settings.selected[mode];
            settings.selected[mode] = chosen.includes(name) ? chosen.filter(n => n !== name) : [...chosen, name];
            saveSettings();
            update();
          })));
      node.ontoggle = () => { if (node.open) open.add(group.name); else open.delete(group.name); };
      return node;
    };
    const part = (title, alcohol) => {
      const list = groups.filter(g => g.alcohol === alcohol);
      return list.length ? [el("h2", { textContent: title }), ...list.map(section)] : [];
    };
    const nodes = [...part("Mit Alkohol", true), ...part("Ohne Alkohol", false)];
    if (mode === "vorhanden") {
      const count = data.zutatenlisten.length;
      const lists = button("more", "Zutatenlisten", () => go(mode, "listen"));
      lists.append(el("span", { textContent: (count ? `${count} gespeichert` : "speichern und laden") + "  ›" }));
      nodes.unshift(lists);
    }
    update();
    return [...nodes, el("div", { className: "actions" }, show, reset)];
  }

  function savedView() {
    const selected = [...selection("vorhanden")].sort(byName);
    const field = textField("", "Name der Zutatenliste", "Name, z. B. Hausbar", () => { save.disabled = !field.value.trim(); });
    const save = button("primary", "Speichern", async () => {
      const name = field.value.trim();
      if (data.zutatenlisten.some(l => l.name === name) && !confirm(`„${name}“ gibt es schon. Ersetzen?`)) return;
      if (await change(db => {
        db.zutatenlisten = [...db.zutatenlisten.filter(l => l.name !== name), { name, zutaten: selected }];
      })) render();
    });
    save.disabled = true;
    const lists = [...data.zutatenlisten].sort((a, b) => byName(a.name, b.name));
    return [
      el("h2", { textContent: "Aktuelle Auswahl speichern" }),
      ...(selected.length ? [el("div", { className: "save" }, field, save),
        el("p", { className: "small", textContent: `${selected.length} Zutaten werden gespeichert.` })]
        : [el("p", { className: "small", textContent: "Es sind keine Zutaten ausgewählt." })]),
      el("h2", { textContent: "Gespeicherte Listen laden" }),
      lists.length ? el("div", { className: "card" }, ...lists.map(({ name, zutaten }) => {
        const load = button("", name, () => {
          const known = new Set(data.ingredients_meta.map(m => m.name));
          settings.selected.vorhanden = zutaten.filter(z => known.has(z));
          saveSettings();
          back();
        });
        load.append(el("small", { textContent: `${zutaten.length} Zutaten` }));
        const remove = button("delete", "Löschen", async () => {
          if (confirm(`Liste „${name}“ löschen?`) && await change(db => {
            db.zutatenlisten = db.zutatenlisten.filter(l => l.name !== name);
          })) render();
        });
        remove.setAttribute("aria-label", `Liste ${name} löschen`);
        return el("div", { className: "saved" }, load, remove);
      })) : el("p", { className: "small", textContent: "Noch keine Listen gespeichert." }),
    ];
  }

  function hitRow({ id, cocktail, average, missing }, path, showMissing) {
    const ratings = RATERS.map((name, i) => cocktail.ratings[i] === null ? "" : `${name} ${number(cocktail.ratings[i], 1)}`);
    return el("a", { className: "row", href: "#" + [...path, id].map(encodeURIComponent).join("/") },
      cocktail.bild ? picture(cocktail, "thumb") : null,
      el("strong", { textContent: cocktail.name }),
      el("div", { className: "facts" },
        average !== null ? el("span", { className: "own", textContent: "★ " + number(average, 1) }) : null,
        showMissing ? el("span", { className: missing.length ? "orange" : "green", textContent: `${missing.length} fehlt` }) : null,
        isAlcoholFree(cocktail) ? el("span", { className: "green", textContent: "alkoholfrei" }) : null,
        cocktail.eigen ? el("span", { textContent: "eigener" }) : null),
      el("div", { className: "tags", textContent: ratings.filter(Boolean).join(" · ") }));
  }

  const count = n => n === 1 ? "1 Cocktail" : `${n} Cocktails`;

  // Suchfeld mit Liste; fill bekommt den Suchtext in Kleinbuchstaben
  function searchField(fill) {
    return textField(search, "Cocktail suchen", "Cocktail suchen", value => { search = value; fill(); });
  }
  const matches = c => c.name.toLowerCase().includes(search.trim().toLowerCase());

  function resultView(mode) {
    const selected = selection(mode);
    const card = el("div");
    const sorting = settings.sorting[mode];
    const hits = findCocktails(index, mode, selected, settings);
    const fill = () => {
      const shown = sortHits(hits.filter(h => matches(h.cocktail)), sorting);
      $("heading").textContent = count(shown.length);
      card.replaceChildren(shown.length ? el("div", { className: "card" },
        ...shown.map(h => hitRow(h, [mode, "liste"], mode === "enthalten" && selected.size > 0)))
        : note("Keine Cocktails gefunden."));
    };
    const changed = () => { saveSettings(); fill(); };
    const select = el("select", {}, ...[["fehlt", "Fehlende Zutaten"], ["bewertung", "Bewertung"], ["name", "Name"]]
      .filter(([key]) => mode === "enthalten" || key !== "fehlt")
      .map(([key, textContent]) => el("option", { value: key, textContent, selected: key === sorting.key })));
    select.onchange = () => { sorting.key = select.value; changed(); };
    const direction = (text, up) => {
      const box = el("input", { type: "radio", name: "richtung", checked: sorting.up === up });
      box.onchange = () => { sorting.up = up; changed(); };
      return el("label", {}, box, text);
    };
    const list = [searchField(fill), el("div", { className: "sort" }, el("label", {}, "Sortieren:", select),
      direction("aufsteigend", true), direction("absteigend", false)), card];
    if (mode === "enthalten") { fill(); return list; }

    const choice = (key, text) => toggle("chip", [text], () => option === key, () => { option = key; render(); });
    const picker = el("div", { className: "chips" }, choice("keine", "0 fehlende Zutaten"), choice("wichtigste", "Wichtigste fehlende"));
    if (option === "keine") { fill(); return [picker, ...list]; }
    $("heading").textContent = "Fehlende Zutaten";
    const top = topMissing(index, selected, settings);
    if (!top.length) return [picker, note("Keine Zutaten gefunden.\n"
      + "Es gibt keinen Cocktail mit Ø ab 4,5, dem genau eine Zutat fehlt.")];
    return [picker, el("p", { className: "small", textContent: "Mit nur einer dieser Zutaten zusätzlich "
      + "sind weitere Cocktails mit Ø ab 4,5 möglich." }),
      ...top.flatMap(({ name, hits }) => [
        el("div", { className: "heading" }, el("h2", { textContent: name }), el("small", { textContent: count(hits.length) })),
        el("div", { className: "card" }, ...hits.map(h => hitRow(h, [mode, "liste"], false)))])];
  }

  const picture = (c, className) => el("img", { className, alt: "", decoding: "async", src: c.bild });

  // Verkleinert ein Foto auf höchstens 720 Pixel, damit Speicher und Datei klein bleiben
  async function shrink(file) {
    let bitmap;
    try { bitmap = await createImageBitmap(file); } catch { throw new Error("Dieses Bild kann nicht gelesen werden."); }
    const scale = Math.min(1, 720 / Math.max(bitmap.width, bitmap.height));
    const canvas = el("canvas", { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";   // durchsichtige Stellen
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const result = canvas.toDataURL("image/jpeg", 0.75);
    if (!isPicture(result)) throw new Error("Dieses Bild kann nicht verarbeitet werden.");
    return result;
  }

  function photoButtons(id, c) {
    const input = el("input", { type: "file", accept: "image/*", hidden: true });
    input.onchange = async () => {
      const file = input.files[0];
      input.value = "";
      if (!file) return;
      try {
        const bild = await shrink(file);
        if (await change((_, copy) => { const x = copy.get(id); x.bild = bild; delete x.bildquelle; })) render();
      } catch (e) { alert(e.message); }
    };
    return el("div", {}, button("reset plain", c.bild ? "Foto ersetzen" : "Foto hinzufügen", () => input.click()), input,
      c.bild ? button("reset", "Foto entfernen", async () => {
        if (confirm(`Foto von „${c.name}“ entfernen?`) && await change((_, copy) => {
          const x = copy.get(id);
          delete x.bild;
          delete x.bildquelle;
        })) render();
      }) : null);
  }

  function stars(value) {
    const on = el("span", { textContent: "★★★★★" });
    on.style.width = Math.min(100, value * 20) + "%";
    return el("div", { className: "stars" }, "★★★★★", on);
  }

  function cocktailView(mode, id, c) {
    const selected = selection(mode);
    const missing = mode === "enthalten" && !selected.size ? [] : missingIn(c, selected);
    const own = average(c, settings.raters), relative = relativeAlcohol(c);
    const facts = [
      ["Volumen", number(c.volume_ml, 0) + " ml"],
      ["Alkohol", isAlcoholFree(c) ? "alkoholfrei" : `${number(c.alcohol_ml, 1)} ml`
        + (relative === null ? "" : ` (${number(relative, 1)} %)`)],
    ];
    return [
      c.bild ? picture(c, "photo") : null,
      c.bild && c.bildquelle ? el("p", { className: "small", textContent: "Bild: " + c.bildquelle }) : null,
      el("h2", { className: "title", textContent: c.name }),
      el("div", { className: "card meta" }, ...facts.map(([label, value]) =>
        el("div", {}, el("small", { textContent: label }), value))),
      el("h2", { textContent: "Zutaten" }),
      el("div", { className: "card" }, ...Object.keys(c.ingredients).sort(byName).map(name =>
        el("div", { className: "ingredient" },
          el("div", {}, name, missing.includes(name) ? el("small", { className: "orange", textContent: "fehlt" }) : null),
          el("div", { className: "qty", textContent: amountText(c.ingredients[name]) })))),
      el("h2", { textContent: "Bewertungen" }),
      el("div", { className: "card raters" }, ...RATERS.map((name, i) => el("div", {}, el("small", { textContent: name }),
        c.ratings[i] === null ? "–" : stars(c.ratings[i]),
        c.ratings[i] === null ? null : el("small", { textContent: number(c.ratings[i], 1) })))),
      own === null ? null : el("p", { className: "small", textContent: `Ø ${number(own, 2)} (`
        + RATERS.filter((_, i) => settings.raters[i] && c.ratings[i] !== null).join(", ") + ")" }),
      button("reset plain", "Bewertungen bearbeiten", () => go(mode, "liste", id, "bewerten")),
      photoButtons(id, c),
    ];
  }

  // Auswahlfelder je Bewerter; Änderungen landen in ratings
  function ratingCard(ratings) {
    const before = [...ratings];
    return el("div", { className: "card" }, ...RATERS.map((name, i) => {
      // Vorhandene Zwischenwerte wie 3,7 bleiben wählbar
      const values = [...new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => n / 2).concat(before[i] ?? []))].sort((a, b) => b - a);
      const select = el("select", {}, el("option", { value: "", textContent: "nicht bewertet" }),
        ...values.map(v => el("option", { value: v, textContent: "★ " + number(v, 1), selected: v === before[i] })));
      select.setAttribute("aria-label", "Bewertung von " + name);
      select.onchange = () => { ratings[i] = select.value === "" ? null : Number(select.value); };
      return el("div", { className: "ingredient" }, el("div", { textContent: name }), select);
    }));
  }

  function ratingView(id, c) {
    const ratings = [...c.ratings];
    return [
      el("h2", { className: "title", textContent: c.name }), ratingCard(ratings),
      button("primary", "Speichern", async () => {
        if (await change((_, copy) => { copy.get(id).ratings = ratings; })) back();
      }),
      button("reset plain", "Abbrechen", () => back()),
    ];
  }

  function databaseView() {
    const all = [...index].sort(([, a], [, b]) => byName(a.name, b.name));
    const card = el("div");
    const fill = () => {
      const shown = all.filter(([, c]) => matches(c));
      card.replaceChildren(shown.length ? el("div", { className: "card" }, ...shown.map(([id, c]) =>
        el("a", { className: "row", href: "#datenbank/" + encodeURIComponent(id) }, el("strong", { textContent: c.name }),
          el("div", { className: "facts" },
            isAlcoholFree(c) ? el("span", { className: "green", textContent: "alkoholfrei" }) : null,
            c.eigen ? el("span", { textContent: "eigener" }) : null))))
        : note("Keine Cocktails gefunden."));
    };
    fill();
    return [searchField(fill), el("p", { className: "small hint", textContent: "Cocktail antippen, um die Mengen zu ändern. "
      + "Eigene Cocktails lassen sich ganz bearbeiten und löschen." }), card];
  }

  function amountView(id, c) {
    const fields = Object.keys(c.ingredients).sort(byName).map(name =>
      [name, textField(c.ingredients[name], "Menge " + name, "Menge")]);
    return [
      el("h2", { className: "title", textContent: c.name }),
      el("div", { className: "card" }, ...fields.map(([name, field]) =>
        el("div", { className: "ingredient" }, el("div", { textContent: name }), field))),
      el("p", { className: "small", textContent: "Zahlen gelten in cl, x bedeutet „nach Bedarf“. "
        + "Volumen und Alkohol werden beim Speichern neu berechnet." }),
      button("primary", "Speichern", async () => {
        const amounts = new Map(fields.map(([name, field]) => [name, cleanAmount(field.value)]));
        if ([...amounts.values()].includes("")) { alert("Bitte bei jeder Zutat eine Menge eintragen (oder x)."); return; }
        if (![...amounts].some(([name, amount]) => amount !== c.ingredients[name])) { back(); return; }
        if (await change((db, copy) => {
          const cocktail = copy.get(id);
          cocktail.ingredients = Object.fromEntries(Object.keys(cocktail.ingredients).map(name => [name, amounts.get(name)]));
          Object.assign(cocktail, totals(cocktail.ingredients, db.ingredients_meta));
        })) back();
      }),
      button("reset plain", "Abbrechen", () => back()),
    ];
  }

  // Eigenen Cocktail anlegen (ohne id) oder bearbeiten
  function ownView(id, c) {
    const name = textField(c ? c.name : "", "Name des Cocktails", "Name");
    const ratings = c ? [...c.ratings] : RATERS.map(() => null);
    const card = el("div", { className: "card" });
    const rows = [];
    const addRow = (ingredient, amount) => {
      const known = !ingredient || data.ingredients_meta.some(m => m.name === ingredient);
      const option = value => el("option", { value, textContent: value });
      const select = el("select", {}, el("option", { value: "", textContent: "Zutat wählen" }),
        known ? null : option(ingredient),
        ...groups.map(g => el("optgroup", { label: g.name }, ...g.items.map(m => option(m.name)))));
      select.value = ingredient;
      select.setAttribute("aria-label", "Zutat");
      const field = textField(amount, "Menge", "cl");
      const row = { select, field };
      const remove = button("remove", "✕", () => { rows.splice(rows.indexOf(row), 1); node.remove(); });
      remove.setAttribute("aria-label", "Zutat entfernen");
      const node = el("div", { className: "ingredient edit" }, select, field, remove);
      rows.push(row);
      card.append(node);
    };
    if (c) Object.keys(c.ingredients).sort(byName).forEach(key => addRow(key, c.ingredients[key]));
    else for (let i = 0; i < 3; i++) addRow("", "");

    const save = button("primary", "Speichern", async () => {
      let entry;
      try {
        entry = ownCocktail(index, data.ingredients_meta, c ? id : null,
          { name: name.value, rows: rows.map(r => [r.select.value, r.field.value]), ratings });
      } catch (e) { alert(e.message); return; }
      save.disabled = true;   // zweimal tippen legt nicht zwei Cocktails an
      const done = await change((db, copy) => { if (c) Object.assign(copy.get(id), entry); else db.cocktails.push(entry); });
      save.disabled = false;
      if (!done) return;
      if (c) { back(); return; }
      trail.pop();
      location.replace("#enthalten/liste/" + encodeURIComponent(entry.name));   // den neuen Cocktail zeigen
    });
    return [
      el("h2", { textContent: "Name" }), name,
      el("h2", { textContent: "Zutaten" }), card,
      button("reset plain", "+ Zutat hinzufügen", () => addRow("", "")),
      el("p", { className: "small", textContent: "Zahlen gelten in cl, x bedeutet „nach Bedarf“. "
        + "Volumen und Alkohol werden berechnet." }),
      el("h2", { textContent: "Bewertungen" }), ratingCard(ratings),
      save,
      button("reset plain", "Abbrechen", () => back()),
      c ? button("reset", "Cocktail löschen", async () => {
        if (confirm(`„${c.name}“ löschen?`) && await change((db, copy) => {
          const gone = copy.get(id);
          db.cocktails = db.cocktails.filter(x => x !== gone);
        })) back();
      }) : null,
    ];
  }

  // ── Navigation: #enthalten/liste/<Cocktail>/bewerten, "Zurück" geht einen Teil nach oben ──

  function content([first, second, id, last]) {
    if (first === "neu") return ["Neuer Cocktail", () => ownView(null, null)];
    if (first === "datenbank") {
      if (!second) return ["Datenbank", databaseView];
      if (index.has(second) && index.get(second).eigen) return ["Bearbeiten", () => ownView(second, index.get(second))];
      if (index.has(second)) return ["Mengen", () => amountView(second, index.get(second))];
    }
    if (first === "enthalten" || first === "vorhanden") {
      if (!second) return [first === "enthalten" ? "Zutaten im Cocktail" : "Vorhandene Zutaten", () => ingredientView(first)];
      if (first === "vorhanden" && second === "listen") return ["Zutatenlisten", savedView];
      if (second === "liste" && !id) return ["", () => resultView(first)];   // Überschrift setzt resultView
      if (second === "liste" && index.has(id))
        return last === "bewerten" ? ["Bewertungen", () => ratingView(id, index.get(id))]
          : ["", () => cocktailView(first, id, index.get(id))];
    }
    return null;
  }

  const depth = target => target ? target.split("/").length : 0;

  function render() {
    if (!data) return;
    if (view !== null) scroll[view] = window.scrollY;
    let target = location.hash.slice(1), path = [];
    try { path = target.split("/").map(decodeURIComponent); } catch { /* beschädigte Adresse: Startseite */ }
    const found = content(path);
    if (!found) target = "";
    const [heading, build] = found || [document.title, homeView];
    $("heading").textContent = heading;
    $("back").hidden = !target;
    main.replaceChildren(...build().filter(Boolean));
    if (trail.length > 1 && trail[trail.length - 2] === target) trail.pop();
    else if (trail[trail.length - 1] !== target) trail.push(target);
    window.scrollTo(0, view !== target && depth(target) > depth(view || "") ? 0 : scroll[target] || 0);
    view = target;
  }

  // Eine Ebene höher, auch wenn die Seite direkt beim Cocktail geöffnet wurde
  function back() {
    const parent = view.split("/").slice(0, -1).join("/");
    if (trail[trail.length - 2] === parent) history.back();
    else { trail.pop(); location.replace("#" + parent); }
  }

  $("back").onclick = back;
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  window.addEventListener("hashchange", render);

  if (!(window.isSecureContext && "caches" in window && "serviceWorker" in navigator)) {
    main.replaceChildren(note("Dieser Browser kann die Cocktails nicht speichern. Bitte die Seite in Safari öffnen."));
    return;
  }
  navigator.serviceWorker.register("sw.js").catch(() => {});
  navigator.serviceWorker.ready.then(() => { pageStored = true; if (data) showStatus(); });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  (async () => {
    try {
      const stored = await (await caches.open("cocktails-daten")).match("data.json");
      if (stored) use(await stored.json());
    } catch { /* wie ohne gespeicherte Cocktails */ }
    if (data) render(); else startView();
  })();
}

if (typeof document !== "undefined") startApp();
