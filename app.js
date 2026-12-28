// Flashcards: screens, spaced review, sync and chat.
//
// The cards are not in this public repository. They live in the owner's private data repository, are
// downloaded with a token kept on the device, and are saved there for offline use. Plain browser
// JavaScript, no build step. Every tap is written to the device straight away, then synced.
(function () {
  "use strict";
  const { h, add, rich, plain, blocks, fig } = window.UI;
  const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname); // previewing on the owner's computer
  const BUILD = document.documentElement.dataset.build;

  // The chat relay's address. index.html's security policy must allow it too.
  const RELAY = LOCAL ? "/relay" : "https://cards-relay.cards-4k9t.workers.dev";
  const API = LOCAL ? "/gh" : "https://api.github.com";
  const MODELS = [["claude-sonnet-5-6", "Sonnet (faster, cheaper)"], ["claude-opus-5-6", "Opus (deeper)"]];

  // =====================================================================================================
  // 1. What is saved on this device. Other apps share this web address, so every name starts with "fc.".
  // =====================================================================================================
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem("fc." + k)); return v == null ? d : v; } catch (e) { return d; } };
  const store = (k, v) => { try { localStorage.setItem("fc." + k, JSON.stringify(v)); return true; } catch (e) { return false; } };

  // Progress, synced between devices. Each part keeps one record per card, and each record has `u`, the time
  // it last changed, so each part merges separately and the newer record of each card wins.
  //   r[id]     { r: "right" | "wrong", box, due, n, h: [[time, rating]], u }
  //   notes[id] { items: [{ t, text }], u }
  //   chat[id]  { msgs: [{ role, text, t }], cut, u }   "New chat" moves cut to the end; nothing is deleted
  //   mine[id]  { items: [{ t, text, r }], u }   my own answers; r is 1 or 0 once marked right or wrong
  //   set       { model, u }
  const PARTS = ["r", "notes", "chat", "mine"];
  const repair = (s) => {
    const o = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
    s = o(s);
    return { v: 1, r: o(s.r), notes: o(s.notes), chat: o(s.chat), mine: o(s.mine), set: o(s.set) };
  };
  const S = repair(load("state", null));
  let warned = false;
  function save() {
    if (!store("state", S) && !warned) { warned = true; toast("This device would not save progress (storage is full or blocked)."); }
    scheduleSync();
  }
  // Copy newer records from `other` into `mine`. True if anything changed.
  function merge(mine, other) {
    let changed = false;
    for (const p of PARTS) for (const id in other[p]) {
      const b = other[p][id];
      if (b && (!mine[p][id] || (b.u || 0) > (mine[p][id].u || 0))) { mine[p][id] = b; changed = true; }
    }
    if ((other.set.u || 0) > (mine.set.u || 0)) { mine.set = other.set; changed = true; }
    return changed;
  }

  function theme() {
    if (load("theme", "") === "light") document.documentElement.dataset.theme = "light";
    else delete document.documentElement.dataset.theme;
  }
  theme();

  // =====================================================================================================
  // 2. The cards, and when each one comes back.
  // =====================================================================================================
  let D = { meta: { title: "Flashcards", sections: [], labels: {}, glossary: {} }, cards: [] };
  let byId = {}, texts = {}; // texts: what a search looks through, made the first time it is needed
  function setCards(data) {
    D = data;
    byId = {}; texts = {};
    D.cards.forEach((c) => (byId[c.id] = c));
  }
  const inSection = (code) => D.cards.filter((c) => c.section === code);
  const sectionOf = (code) => D.meta.sections.find((s) => s.code === code) || { title: code };
  const label = (k, d) => (D.meta.labels || {})[k] || d;
  const rec = (id) => S.r[id] || null;

  // Days until a card returns after 1, 2, 3, 4+ right answers in a row. Wrong goes back to the start: ten minutes.
  const DAYS = [0, 1, 2, 4, 7];
  const SOON = 10 * 60e3;
  function nextDue(box, now) {
    if (!box) return now + SOON;
    const d = new Date(now);
    d.setHours(4, 0, 0, 0); // due from early morning, so an evening card is ready the next day at any hour
    if (now < d.getTime()) d.setDate(d.getDate() - 1); // before 4 a.m. still counts as the evening before
    d.setDate(d.getDate() + DAYS[box]);
    return d.getTime();
  }
  // My answers to a card, oldest first. Sending the same words again (after a failed send, say) is one answer.
  const tries = (id) => (S.mine[id] || { items: [] }).items;
  const setTries = (id, items) => { S.mine[id] = { items, u: Date.now() }; save(); };
  function addTry(id, text) {
    const last = tries(id).slice(-1)[0];
    if (!last || last.text !== text || last.r != null) setTries(id, tries(id).concat({ t: Date.now(), text }));
  }
  // The answer being talked about in this chat is not an earlier one, or Claude would compare it with itself.
  const inChat = (x, sent) => sent.some((m) => m.text === "My answer: " + x.text);
  const earlier = (id, sent) => tries(id).filter((x, i, all) => i < all.length - 1 || !inChat(x, sent));
  const SITTING = 2 * 3600e3; // an answer this recent belongs to the card being marked now
  function rate(id, right) {
    const last = tries(id).slice(-1)[0];
    if (last && last.r == null && Date.now() - last.t < SITTING) setTries(id, tries(id).slice(0, -1).concat(Object.assign({}, last, { r: right ? 1 : 0 })));
    const now = Date.now(), e = rec(id) || { box: 0, n: 0, h: [] };
    const box = right ? Math.min(e.box + 1, DAYS.length - 1) : 0;
    S.r[id] = { r: right ? "right" : "wrong", box, due: nextDue(box, now), n: e.n + 1, h: e.h.concat([[now, right ? 1 : 0]]).slice(-20), u: now };
    save();
  }

  // The order to study a set of cards in: wrong ones that are due, other due ones, then new cards (top
  // priority first), then wrong ones still inside their ten minutes. Cards not due yet are left out.
  function queue(cards, now) {
    const pick = (f) => cards.filter(f);
    const byDue = (a, b) => rec(a.id).due - rec(b.id).due;
    const due = (c) => rec(c.id) && rec(c.id).due <= now;
    const wrong = (c) => rec(c.id) && rec(c.id).r === "wrong";
    return [].concat(
      pick((c) => due(c) && wrong(c)).sort(byDue),
      pick((c) => due(c) && !wrong(c)).sort(byDue),
      pick((c) => !rec(c.id) && c.priority), pick((c) => !rec(c.id) && !c.priority),
      pick((c) => wrong(c) && !due(c)).sort(byDue));
  }
  // What a study link covers: a section, the top-priority cards, or everything due in sections already started.
  const SCOPES = {
    due: { name: "Due today", cards: () => D.cards.filter((c) => rec(c.id)) },
    priority: { name: "Top priority", cards: () => D.cards.filter((c) => c.priority) },
  };
  // Search. Small differences in writing don't matter: capitals, hyphens, apostrophes, "P / E" or "P/E".
  const norm = (s) => s.toLowerCase().replace(/['’‘\u2060]/g, "").replace(/[-‐-―]/g, " ").replace(/\s*\/\s*/g, "/").replace(/\s+/g, " ").trim();
  const textsOf = (c) => texts[c.id] || (texts[c.id] = [
    textOf([].concat(c.context || [], c.q)), textOf([].concat(c.correction || [], c.answer, c.added || [])),
    cardText(c).replace(/^## .*/gm, "") + "\n" + (c.terms || []).map((t) => (D.meta.glossary[t] || [""])[0]).join("\n"),
  ].map(norm));
  // Cards about `q` in three lists: it is in the question, in the answer, or elsewhere on the card.
  function find(q) {
    q = norm(q);
    if (!q) return [[], [], []];
    const re = (s, end) => new RegExp("(^|[^a-z0-9])" + s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + end);
    // The glossary writes a term as "Free cash flow (FCF)" or "Prospectus, or S-1": two names, and either finds both.
    // Its key counts as a name too when it is the term's initials, as in sbc: "Stock-based compensation".
    const ways = [q];
    Object.entries(D.meta.glossary || {}).filter(([, g]) => !/\)./.test(g[0])).forEach(([key, g]) => {
      const same = g[0].split(/ \(|\)|,? or /).filter(Boolean).map(norm);
      if (key.length > 1 && key === same[0].split(" ").map((w) => w[0]).join("") && !same.includes(key)) same.push(key);
      same.forEach((a) => { const at = re(a, "(?![a-z0-9])"); if (at.test(q)) same.forEach((b) => b !== a && ways.push(q.replace(at, "$1" + b))); });
    });
    const any = (list) => (t) => list.some((r) => r.test(t)), all = (list) => (t) => list.every((r) => r.test(t));
    // The exact words, or failing that words that begin this way (still typing), or failing that all of them in any order.
    for (const hit of [any(ways.map((w) => re(w, "s?(?![a-z0-9])"))), any(ways.map((w) => re(w, ""))), all(q.split(" ").map((w) => re(w, "")))]) {
      const out = [[], [], []];
      D.cards.forEach((c) => { const i = textsOf(c).findIndex(hit); if (i >= 0) out[i].push(c); });
      if (out.some((x) => x.length)) return out;
    }
    return [[], [], []];
  }
  const scopeOf = (k) => SCOPES[k] || { name: sectionOf(k).title, cards: () => inSection(k) };
  window.FC = { queue, nextDue, rate, merge, repair, tries, addTry, earlier, closed, nextStop, find, setCards, S }; // for the self-check (test.js)

  // =====================================================================================================
  // 3. Screens. The address after # says which one, so Back works.
  // =====================================================================================================
  const view = () => document.getElementById("view");
  const go = (hash) => { location.hash = hash; };
  const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
  function toast(text, button) {
    const t = document.getElementById("toast");
    t.textContent = "";
    add(t, [text, button]);
    t.hidden = false;
    clearTimeout(toast.timer);
    if (!button) toast.timer = setTimeout(() => (t.hidden = true), 3500);
  }
  function copy(text, done) {
    const bad = () => toast("Could not copy here. Select the text and copy it by hand.");
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => toast(done), bad);
    else bad();
  }
  const back = (href, text) => h("a.back", { href }, "‹ " + text);
  const when = (ms) => new Date(ms).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  // Cross-fade to whatever draw() puts on the page. A browser without this feature just swaps.
  function fade(draw) {
    if (!document.startViewTransition) return draw();
    document.startViewTransition(draw).ready.catch(() => {}); // a quick second tap cuts the first fade short
  }

  let shown = ""; // the screen being shown, as a hash
  const places = load("places", {}); // how far down each list was when it was left, so going back returns there
  function route(keep) {
    const [, name, arg] = /^#\/([a-z]+)(?:\/(.+))?$/.exec(location.hash) || [null, "home", ""];
    if (/^#\/(home|section)/.test(shown)) { places[shown] = window.scrollY; store("places", places); }
    const y = keep ? window.scrollY : (shown && places[location.hash]) || 0;
    const draw = { home, section, study, card: browse, settings }[name] || home;
    shown = location.hash || "#/home";
    store("route", shown);
    const tab = name === "settings" || (name === "study" && SCOPES[arg]) ? arg || name : "home";
    const paint = () => {
      const v = view();
      v.textContent = "";
      document.querySelector(".tabbar").hidden = !D.cards.length; // nothing to move between until the cards arrive
      document.querySelectorAll(".tab").forEach((t) => { if (t.dataset.tab === tab) t.setAttribute("aria-current", "page"); else t.removeAttribute("aria-current"); });
      v.className = "view s-" + name;
      draw(v, decodeURIComponent(arg || ""));
      window.scrollTo(0, y);
    };
    if (keep) paint(); else fade(paint);
  }

  function progress(cards) {
    const c = { right: 0, wrong: 0 };
    cards.forEach((x) => { const e = rec(x.id); if (e) c[e.r]++; });
    const left = cards.length - c.right - c.wrong;
    return h("div.pbar", { role: "img", "aria-label": `${c.right} right, ${c.wrong} wrong, ${left} not tried` },
      [["right", c.right], ["wrong", c.wrong], ["none", left]].map(([k, n]) => n > 0 && h("i." + k, { style: "flex:" + n })));
  }

  function home(v, q) {
    add(v, h("header.top", null, h("h1", null, D.meta.title)));
    if (!D.cards.length) {
      add(v, h("section.card", null, [
        h("h2", null, conn ? "Getting your cards" : "Connect this device"),
        h("p", null, conn ? sync.error || "This takes a few seconds the first time." : "Your cards are kept in your private repository. Connect once and they stay on this device, even with no signal."),
        h("a.btn.pri.wide", { href: "#/settings" }, conn ? "Open Settings" : "Connect"),
      ]));
      return;
    }
    const body = h("div");
    const box = h("input.field.find", {
      type: "search", value: q, placeholder: "Search all cards", "aria-label": "Search all cards", enterkeyhint: "search", autocomplete: "off", autocapitalize: "off", spellcheck: "false",
      onkeydown: (e) => { if (e.key === "Enter") box.blur(); }, // puts the phone's keyboard away
      oninput: () => {
        fill();
        places["#/home"] = 0; // Clear goes back to the top
        shown = "#/home" + (searching() ? "/" + encodeURIComponent(box.value.trim()) : "");
        store("route", shown);
        history.replaceState(null, "", shown); // no new screen, so the keyboard stays up
      },
    });
    const searching = () => box.value.trim().length > 1;
    const fill = () => { body.textContent = ""; add(body, searching() ? results(box.value.trim()) : sections()); };
    add(v, [box, body]);
    fill();
  }
  function results(q) {
    const found = find(q), n = found.flat().length, to = "/" + encodeURIComponent(q);
    return [
      h("div.bar", null, [h("p.sub", { role: "status" }, n ? plural(n, "card") : "No cards found"), h("a.link", { href: "#/home" }, "Clear")]),
      n ? h("a.btn.pri.wide", { href: "#/card/" + found.flat()[0].id + to }, n > 1 ? `Study all ${n} cards` : "Study this card")
        : h("p", null, "Try fewer words, or another name for it."),
      ["In the question", "In the answer", "Elsewhere on the card"].map((title, i) => found[i].length > 0 && [
        h("h2.list-title", null, title), h("ul.list", null, found[i].map((c) => cardRow(c, to, sectionOf(c.section).title + (c.n ? " " + c.n : "")))),
      ]),
    ];
  }
  const cardRow = (c, to, where) => h("li", null, h("a.item.q", { href: "#/card/" + c.id + to }, [
    h("span.dot." + (rec(c.id) ? rec(c.id).r : "none"), { role: "img", "aria-label": rec(c.id) ? rec(c.id).r : "not tried" }),
    h("span.item-t", null, plain(c.q[0])),
    h("span.item-s", null, [where ? where + " · " : "", c.kind, c.priority ? " · top priority" : ""]),
  ]));
  function sections() {
    const now = Date.now();
    const due = queue(SCOPES.due.cards(), now).length;
    const pr = SCOPES.priority.cards(), prLeft = queue(pr, now).length;
    return [
      due > 0 && h("a.continue", { href: "#/study/due" }, [h("b", null, "Review " + plural(due, "due card")), h("span", null, "From sections you have started")]),
      pr.length > 0 && h("a.card.link-card", { href: "#/study/priority" }, [h("p.over", null, "Top priority"), h("p.big-line", null, prLeft ? [h("b", null, prLeft), ` of ${pr.length} to do now`] : "All done for now")]),
      h("h2.list-title", null, "Sections"),
      h("ul.list", null, D.meta.sections.filter((s) => inSection(s.code).length).map((s) => {
        const cards = inSection(s.code), started = cards.filter((c) => rec(c.id));
        const d = queue(started, now).length;
        // Opening a section starts at its top. Only going back returns to the old place.
        return h("li", null, h("a.item", { href: "#/section/" + s.code, onclick: () => { delete places["#/section/" + s.code]; } }, [
          h("span.item-t", null, s.title),
          h("span.item-s", null, started.length ? `${started.length} of ${cards.length} tried` + (d ? ` · ${d} due` : "") : plural(cards.length, "card")),
          progress(cards),
        ]));
      })),
      h("p.foot", null, plural(D.cards.length, "card") + " · version " + BUILD),
    ];
  }

  function tags(c) {
    return h("div.tags", null, [
      h("span.tag", null, c.kind), c.page && h("span.tag", null, "Page " + c.page),
      c.priority && h("span.tag.pri", null, "Top priority"),
    ]);
  }

  function section(v, code) {
    const cards = inSection(code), left = queue(cards, Date.now()).length;
    add(v, [
      h("div.pin", null, back("#/home", "Sections")),
      h("h1", null, sectionOf(code).title),
      progress(cards),
      left ? h("a.btn.pri.wide", { href: "#/study/" + code }, "Study " + plural(left, "card"))
        : h("p.sub", null, "Nothing due here right now. Next one: " + when(Math.min(...cards.map((c) => rec(c.id).due)))),
      h("ul.list", null, cards.map((c) => cardRow(c, "", c.n))),
    ]);
  }

  // Study mode: the head of the queue, one card at a time. The open card is remembered, so closing the app
  // mid-card reopens the same one.
  function study(v, key) {
    const scope = scopeOf(key), q = queue(scope.cards(), Date.now());
    const up = ["#/section/" + key, scope.name], celebrate = justRated;
    justRated = false;
    let at = load("at", {});
    let c = at.key === key && at.id && q.some((x) => x.id === at.id) ? byId[at.id] : null;
    if (!c) {
      // Never repeat the card just rated while another one is waiting.
      c = q.find((x) => x.id !== at.last) || q[0];
      at = { key, id: c && c.id, last: at.last, flipped: false };
      store("at", at);
    }
    // Due today and Top priority are tabs, so they have a title instead of a way back.
    const left = h("span.sub", null, c ? plural(q.length, "card") + " to go" : "");
    add(v, SCOPES[key] ? h("header.top.bar", null, [h("h1", null, scope.name), left]) : h("div.bar", null, [back(...up), left]));
    if (!c) {
      const said = () => [h("h2", null, "Done for now"), h("p", null, "Wrong ones come back in ten minutes, right ones after a day, then two, four and seven.")];
      add(v, h("section.card", null, [said(), h("a.btn.pri.wide", { href: "#/home" }, "Back to sections")]));
      if (celebrate) add(v, burst(said()));
      return;
    }
    drawCard(v, c, at.flipped, () => { at.flipped = true; store("at", at); }, (right) => {
      rate(c.id, right);
      store("at", { key, last: c.id });
      justRated = true;
      route();
    });
  }
  // Shown over the "Done for now" card when the last card of a set has just been marked, not on later visits.
  let justRated = false;
  function burst([title, text]) {
    const dial = h("div.burst-dial", { "aria-hidden": "true" });
    dial.innerHTML = '<svg viewBox="0 0 200 200"><circle class="track" cx="100" cy="100" r="92"/><circle class="ring" pathLength="1" cx="100" cy="100" r="92"/><path class="tick" pathLength="1" d="M64 104l25 25 48-54"/></svg><i></i><i></i><i></i>';
    for (let i = 0; i < 18; i++) add(dial, h("b", { style: `--a:${i * 20}deg;--d:${110 + (i % 3) * 38}px;--w:${i % 2 ? 1 : 0.6}` }));
    return h("div.burst", { role: "status" }, [title, dial, text, h("a.btn", { href: "#/home" }, "Back to sections")]);
  }

  // One card, among the others in its section or, as card/<id>/<search>, among the cards that search found.
  function browse(v, arg) {
    const [, id, q] = /^([^/]*)\/?(.*)$/.exec(arg), c = byId[id], to = q && "/" + encodeURIComponent(q);
    if (!c) { add(v, [back("#/home", "Sections"), h("p", null, "That card is not on this device.")]); return; }
    const list = q ? find(q).flat() : inSection(c.section), i = list.indexOf(c), up = q ? "#/home" + to : "#/section/" + c.section;
    const link = (x, t) => (x ? h("a", { href: "#/card/" + x.id + to }, t) : h("span"));
    add(v, h("div.bar", null, [back(up, q ? "Search" : sectionOf(c.section).title), h("span.step", null, [link(list[i - 1], "‹ Previous"), link(list[i + 1], "Next ›")])]));
    drawCard(v, c, false, null, (right) => { rate(c.id, right); toast(right ? "Marked right." : "Marked wrong. It comes back soon."); go(list[i + 1] ? "#/card/" + list[i + 1].id + to : up); });
  }

  // =====================================================================================================
  // 4. A card. Front: the question and any facts carried over from an earlier one. Back: the answer first,
  //    its picture, then the added parts, which open on a tap.
  // =====================================================================================================
  function drawCard(v, c, flipped, onFlip, onRate) {
    const main = h("article.main"), side = h("aside.side");
    add(v, main);
    const rear = h("div.back-side", { hidden: !flipped });
    const showBtn = h("button.btn.pri", { type: "button", onclick: flip }, "Show answer");
    const rateRow = h("div.rate", null, [
      h("button.rbtn.wrong", { type: "button", onclick: () => onRate(false) }, "Wrong"),
      h("button.rbtn.right", { type: "button", onclick: () => onRate(true) }, "Right"),
    ]);
    const foot = h("div.actions", null, h("div.actions-in"));
    function flip() {
      chat.keepAnswer();
      flipped = true;
      rear.hidden = false;
      if (onFlip) onFlip();
      actions();
      chat.flipped(true);
      // The answer opens under the question. After a long answer of mine that can be off the screen.
      const top = rear.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight * 0.6) rear.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    function actions() {
      foot.firstChild.textContent = "";
      add(foot.firstChild, flipped ? rateRow : showBtn);
    }

    add(main, [
      h("section.card.flash", null, [
        h("p.over", null, [sectionOf(c.section).title, c.n ? " " + c.n : ""]),
        tags(c),
        c.context && h("section.context", null, [h("p.over", null, "From the earlier question"), blocks(c.context)]),
        h("div.question", null, c.q.map((x, i) => rich(i === c.q.length - 1 ? "h1" : "p", x))),
      ]),
      side,
      rear,
    ]);
    const fold = (title, body, open) => h("details.fold", { open }, [h("summary", null, title), h("div.fold-b", null, body)]);
    const deal = (d) => h("div.deal", { class: d.say ? "say" : "" }, [
      d.say && h("p.over", null, "Say this one"),
      rich("h3", d.name), blocks(d.b),
      h("p.src", null, d.src.map(([t, url]) => (/^https:\/\//.test(url || "") ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, t) : t)).flatMap((x, i) => (i ? [" · ", x] : [x]))),
    ]);
    const terms = (c.terms || []).filter((t) => (D.meta.glossary || {})[t]);
    add(rear, [
      h("section.card.answer", null, [
        h("h2", null, c.kind === "extra" ? "Answer" : label("answer", "Answer")),
        c.correction && h("div.fix", null, [h("b", null, "Corrected. "), blocks(c.correction)]),
        blocks(c.answer),
        c.added && h("div.fix", null, blocks(c.added)),
      ]),
      myAnswers(c),
      c.picture && h("section.card", null, [h("h2", null, "The picture"), c.picture.map(fig)]),
      terms.length > 0 && fold("Words on this card", h("dl", null, terms.map((t) => [rich("dt", D.meta.glossary[t][0]), rich("dd", D.meta.glossary[t][1])]))),
      fold("From first principles", (c.first || []).map((s, i) =>
        typeof s === "string" ? rich("p", s) : h("div.fstep", null, [s.t && h("h3", null, [h("span.n", null, i + 1), s.t]), blocks(s.b)]))),
      c.angle && fold(label("angle", "In practice"), blocks(c.angle)),
      (c.deals || c.dealsPending) && fold("Real deals", [
        (c.deals || []).filter((d) => !d.more).map(deal),
        (c.deals || []).some((d) => d.more) && h("details.inner", null, [h("summary", null, "More examples"), c.deals.filter((d) => d.more).map(deal)]),
        c.dealsPending && rich("p.pending", c.dealsPending),
      ]),
      c.push && fold("If they push", [rich("p.push-q", c.push.q), h("details.inner", null, [h("summary", null, "Show the answer"), blocks(c.push.a)])]),
      notes(c),
    ]);
    add(v, foot);
    const chat = chatPanel(c, side, () => flipped, () => rear.querySelector(".notes").replaceWith(notes(c)), () => rear.querySelector(".mine").replaceWith(myAnswers(c)));
    actions();
  }

  // My answers, newest first, next to the card's own. They are on the back so an old one never gives it away.
  const marking = (x) => (x.r == null ? "not marked" : x.r ? "marked right" : "marked wrong");
  function myAnswers(c) {
    const box = h("section.card.mine", { hidden: !tries(c.id).length });
    const one = (x) => h("div.try", null, [
      h("p.over", null, [h("span.dot." + (x.r == null ? "none" : x.r ? "right" : "wrong")), when(x.t) + " · " + marking(x)]),
      marked(x.text),
      h("button.link", { type: "button", onclick: () => { if (confirm("Delete this answer?")) { setTries(c.id, tries(c.id).filter((i) => i.t !== x.t)); box.replaceWith(myAnswers(c)); } } }, "Delete"),
    ]);
    const [latest, ...older] = tries(c.id).slice().reverse();
    return add(box, latest && [
      h("h2", null, "My answer"), one(latest),
      older.length > 0 && h("details.inner", null, [h("summary", null, "Earlier answers (" + older.length + ")"), older.map(one)]),
    ]);
  }

  // My notes on a card: typed here, or saved from the chat.
  function notes(c) {
    const items = (S.notes[c.id] || { items: [] }).items;
    const box = h("section.notes", null);
    const put = (list) => { S.notes[c.id] = { items: list, u: Date.now() }; save(); box.replaceWith(notes(c)); };
    const field = h("textarea.field", { rows: 2, placeholder: "Add a note", "aria-label": "Add a note" });
    return add(box, [
      h("h2", null, "My notes"),
      items.map((n) => h("div.note", null, [h("div", null, marked(n.text)), h("button.link", { type: "button", onclick: () => put(items.filter((x) => x !== n)) }, "Delete")])),
      field,
      h("button.btn", { type: "button", onclick: () => { if (field.value.trim()) put(items.concat({ t: Date.now(), text: field.value.trim() })); } }, "Save note"),
    ]);
  }

  // =====================================================================================================
  // 5. Chat about one card. The relay (a small script with the API key) passes it to Claude.
  // =====================================================================================================
  const textOf = (list) => (list || []).map((b) => (typeof b === "string" ? plain(b) : b.h ? plain(b.h) : b.ul ? b.ul.map((x) => "- " + plain(x)).join("\n") : b.eq ? plain(b.eq) : b.fig && b.fig.type === "ranges" ? b.fig.title + ": " + b.fig.items.map((x) => x[0] + " " + b.fig.pre + x[1] + " to " + b.fig.pre + x[2]).join("; ") : "")).filter(Boolean).join("\n");
  // The card as text, for the chat (`sent` is what the chat holds), for "Copy for Claude", and for search (no `sent`:
  // my own answers are left out).
  function cardText(c, sent) {
    const out = [], t = textOf;
    const part = (title, body) => body && out.push("## " + title + "\n" + body);
    part("Card", sectionOf(c.section).title + (c.n ? " " + c.n : "") + (c.page ? ", page " + c.page : ""));
    part("Facts from the earlier question", t(c.context));
    part("Question", t(c.q));
    part("Correction to the source", t(c.correction));
    part(c.kind === "extra" ? "Answer" : label("answer", "Answer"), t(c.answer));
    part("Added to the answer", t(c.added));
    part("From first principles", (c.first || []).map((s) => (typeof s === "string" ? plain(s) : (s.t || "") + "\n" + t(s.b))).join("\n"));
    part(label("angle", "In practice"), t(c.angle));
    part("Real deals", (c.deals || []).map((d) => plain(d.name) + ": " + t(d.b) + " Source: " + d.src.map((x) => x.filter(Boolean).join(" ")).join("; ")).join("\n"));
    part("Follow-up", c.push && plain(c.push.q) + "\n" + t(c.push.a));
    part("My answers so far, oldest first", sent && earlier(c.id, sent).slice(-6).map((x) => "[" + when(x.t) + ", " + marking(x) + "]\n" + x.text).join("\n\n"));
    return out.join("\n\n");
  }

  // Claude's replies use **bold**, "- " lists and blank lines; draw just those.
  // While a reply is being written, each word gets its own element, so it can fade in.
  function marked(text, writing) {
    const words = (s) => (writing ? (s.match(/\S+\s*|\s+/g) || []).map((x) => h("span.w", null, x)) : s);
    const inline = (s) => s.split(/\*\*(.+?)\*\*/).map((x, i) => (i % 2 ? h("b", null, words(x)) : words(x)));
    return String(text).split(/\n{2,}/).map((para) => {
      const lines = para.split("\n"), out = [];
      let list = null;
      lines.forEach((l) => {
        const m = /^\s*(?:[-*•]|\d+[.)])\s+(.*)/.exec(l);
        if (m) { if (!list) out.push((list = h(/^\s*\d/.test(l) ? "ol" : "ul"))); add(list, h("li", null, inline(m[1]))); }
        else if (l.trim()) { list = null; out.push(h("p", null, inline(l.replace(/^#+\s*/, "")))); }
      });
      return out;
    });
  }

  // Half a reply can end inside **bold**. Close it, so no stars show.
  function closed(text) {
    text = text.replace(/\*+$/, "");
    return text.split("**").length % 2 ? text : text + "**";
  }
  // Make `el` match `next` but keep what is already there, so only new words are added and only they fade in.
  function grow(el, next) {
    Array.from(next.childNodes).forEach((b, i) => {
      const a = el.childNodes[i];
      if (!a) el.appendChild(b);
      else if (a.nodeName !== b.nodeName) el.replaceChild(b, a);
      else if (b.nodeType === 3) a.data = b.data;
      else grow(a, b);
    });
  }
  // Where to write up to next: a few whole words on, more when far behind. Smooths out text that arrives in bursts.
  function nextStop(text, n, all) {
    const ready = all ? text.length : text.search(/\s\S*$/) + 1;
    if (ready <= n) return n;
    const step = n + Math.ceil((ready - n) / 12), gap = text.slice(step, ready).search(/\s/);
    return gap < 0 ? ready : step + gap + 1;
  }

  const SHORTCUTS = [
    ["Explain it more simply", "Explain this more simply, from a concrete example."],
    ["Same question, new numbers", "Ask me the same question with new numbers. Don't show the working or the answer until I've tried it."],
    ["Ask me why", "Ask me two follow-up \"why?\" questions about this card, one at a time. Wait for my answer to the first before asking the second."],
    ["Help me remember it", "Help me remember this card next time. If I've answered it before, focus on what I keep missing."],
  ];
  function chatPanel(c, side, isFlipped, onNote, onTry) {
    let held = false; // true once a finger or the wheel moves the chat, so it is never pulled away
    const hold = () => (held = true);
    const log = h("div.log", { "aria-live": "polite", onwheel: hold, onpointerdown: hold });
    const hint = h("p.sub");
    const err = h("p.no", { role: "alert" });
    // What is typed but not sent survives a trip to another app, such as a dictation keyboard.
    const draft = load("draft", null);
    const field = h("textarea.field.ask-field", { value: draft && draft.id === c.id ? draft.text : "", placeholder: "Type or dictate your answer, or ask a question", "aria-label": "Your answer or question", oninput: () => store("draft", { id: c.id, text: field.value }) });
    const empty = () => { field.value = ""; store("draft", null); };
    const checkBtn = h("button.btn.soft", { type: "button", onclick: check }, "Check my answer");
    const sendBtn = h("button.send", { type: "button", "aria-label": "Send", onclick: () => send(field.value, true) });
    sendBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
    let busy = false, pending = []; // pending: the question just sent and the reply being written
    const msgs = () => (S.chat[c.id] || { msgs: [] }).msgs;
    const cut = () => (S.chat[c.id] || {}).cut || 0;
    // An old chat can give the answer away, so it stays folded until the answer is showing.
    let from = isFlipped() ? cut() : msgs().length;
    const keep = (list, at) => { S.chat[c.id] = { msgs: list, cut: at, u: Date.now() }; save(); };
    const saveLink = (m) => h("button.link", { type: "button", onclick: () => {
      const old = (S.notes[c.id] || { items: [] }).items;
      S.notes[c.id] = { items: old.concat({ t: Date.now(), text: m.text }), u: Date.now() };
      save(); onNote(); toast("Saved to this card's notes.");
    } }, "Save to card");
    const bubble = (m) => h("div.msg." + m.role, null, [h("div", null, marked(m.text)), m.role === "assistant" && saveLink(m)]);
    // Scroll to the start of the last message, so a long reply is read from its top.
    const latest = () => { if (log.lastElementChild) log.scrollTop = log.lastElementChild.offsetTop - 14; };
    const glide = () => {
      const far = Math.min(log.lastElementChild.offsetTop - 14, log.scrollHeight - log.clientHeight) - log.scrollTop;
      if (far > 0 && !held) log.scrollTop += Math.ceil(far * 0.2);
    };
    const draw = () => {
      log.textContent = "";
      add(log, [from > 0 && h("button.link", { type: "button", onclick: () => { from = 0; draw(); } }, "Show earlier chat"), msgs().slice(from).map(bubble), pending]);
      latest();
    };

    // Saved first, so an answer is kept even with no signal.
    function keepAnswer() {
      const text = field.value.trim();
      if (text) { addTry(c.id, text); empty(); onTry(); }
    }
    function check() {
      const text = field.value.trim(), last = tries(c.id).slice(-1)[0];
      if (busy) return;
      if (text) { addTry(c.id, text); store("draft", null); onTry(); send("My answer: " + text, true); }
      else if (last && inChat(last, msgs().slice(cut()))) send("Check my latest answer.");
      else if (last && isFlipped()) send("My answer: " + last.text); // saved by Show answer, not sent yet
      else { toast("Type or dictate your answer first."); field.focus(); }
    }
    async function send(text, fromBox) {
      text = text.trim();
      if (!text || busy) return;
      busy = sendBtn.disabled = checkBtn.disabled = true;
      err.textContent = "";
      const ask = msgs().concat({ role: "user", text, t: Date.now() }), sent = ask.slice(cut()).slice(-21);
      // The box empties straight away. What was in it comes back if sending fails.
      const typed = fromBox ? field.value : "";
      if (typed) field.value = "";
      if (matchMedia("(pointer: coarse)").matches) field.blur(); // put the phone's keyboard away
      const live = h("div", null, h("p.sub.think", null, "Thinking…")), reply = h("div.msg.assistant", null, live), asked = bubble({ role: "user", text });
      add(log, (pending = [asked, reply]));
      held = false;
      // Make room now for a reply of full height, so its end never hides behind the buttons at the bottom.
      const hidden = log.getBoundingClientRect().top + Math.min(innerHeight * 0.42, 440) - document.querySelector(".actions").getBoundingClientRect().top;
      if (hidden > 0) window.scrollBy({ top: hidden, behavior: "smooth" });
      let answer = "", over = false;
      const written = (async () => {
        for (let n = 0; !over || n < answer.length; await new Promise((r) => setTimeout(r, 30))) {
          const to = document.hidden ? answer.length : nextStop(answer, n, over);
          if (to > n) {
            if (!n) live.textContent = "";
            grow(live, add(h("div"), marked(closed(answer.slice(0, (n = to))), true)));
          }
          glide();
        }
      })();
      try {
        if (!LOCAL && !(conn && conn.pass)) throw new Error("Add the app password in Settings to use the chat.");
        const res = await fetch(RELAY, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + ((conn && conn.pass) || "local") },
          body: JSON.stringify({ model: S.set.model || MODELS[0][0], flipped: isFlipped(), card: cardText(c, sent), messages: sent.map((m) => ({ role: m.role, content: m.text })) }),
        });
        if (!res.ok) throw new Error((await res.text()).slice(0, 200) || "The chat answered with an error (" + res.status + ").");
        // One small JSON object per line: { t: text } as it is written, then { end } or { error }.
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "", ended = false;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const lines = (buf + value).split("\n");
          buf = lines.pop();
          for (const l of lines) {
            const x = JSON.parse(l);
            if (x.error) throw new Error(x.error);
            if (x.t) answer += x.t;
            if (x.end) ended = true;
          }
        }
        if (!ended || !answer) throw new Error("The answer was cut off. Send it again.");
        const done = { role: "assistant", text: answer, t: Date.now() };
        keep(ask.concat(done), cut());
        pending = [];
        const d = load("draft", null);
        if (typed && d && d.id === c.id && d.text === typed) store("draft", null);
        over = true;
        await written;
        add(reply, saveLink(done));
        if (!held) log.scrollTo({ top: reply.offsetTop - 14, behavior: "smooth" });
      } catch (e) {
        // Nothing half-finished is saved. The question goes back in the box so it can be sent again.
        over = true; answer = ""; pending = [];
        asked.remove(); reply.remove();
        if (typed && !field.value) field.value = typed;
        err.textContent = (e instanceof TypeError ? "The chat can't connect right now." : e.message) + " The card and everything else still work. You can also use Copy for Claude.";
      }
      busy = sendBtn.disabled = checkBtn.disabled = false;
    }
    function flipped(f) {
      hint.textContent = f ? "Claude can read all your answers to this card." : "Claude gives hints only until you show the answer.";
      if (f) from = cut();
      draw();
    }

    add(side, [
      h("div.bar", null, [h("h2", null, "Answer or ask Claude"), h("button.link", { type: "button", onclick: () => log.animate({ opacity: 0 }, 180).finished.then(() => { if (msgs().length) keep(msgs(), msgs().length); from = msgs().length; draw(); }) }, "New chat")]),
      hint, log, err,
      // One box: what you type, with its two buttons along the bottom. A tap anywhere in it starts typing.
      h("div.ask-box", { onclick: (e) => { if (!e.target.closest("button")) field.focus(); } }, [field, h("div.ask-foot", null, [checkBtn, sendBtn])]),
      h("div.chips", null, [SHORTCUTS.map(([name, text]) => h("button.chip", { type: "button", onclick: () => send(text) }, name)), h("button.chip", { type: "button", onclick: () => copy(cardText(c, []) + "\n\n## My question\n" + (field.value.trim() || "Help me understand this card."), "Copied. Paste it into the Claude app.") }, "Copy for Claude")]),
    ]);
    flipped(isFlipped());
    return { flipped, keepAnswer };
  }

  // =====================================================================================================
  // 6. Sync with the private data repository.
  //    cards.json is read from the main branch. progress.json is read, merged and written on the "progress"
  //    branch, a few seconds after a change. Changes made offline wait on the device and go out later.
  // =====================================================================================================
  let conn = load("conn", null); // { repo, token, pass }: only on this device, never inside progress.json
  const sync = { busy: false, again: false, timer: null, error: "", at: load("syncedAt", 0) };
  // Commits carry the owner's GitHub no-reply address, so no personal email is stamped on them.
  const AUTHOR = { name: "Flashcards", email: "332296386+ndsayes@users.noreply.github.com" };
  const enc = (s) => new TextEncoder().encode(s);
  const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return btoa(s); };

  async function gh(path, opt, c) {
    c = c || conn;
    opt = opt || {};
    let r;
    try {
      r = await fetch(API + "/repos/" + c.repo + path, Object.assign({ cache: "no-store" }, opt, { headers: Object.assign({ Authorization: "Bearer " + c.token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, opt.headers) }));
    } catch (e) { throw new Error("No connection to GitHub. Changes wait on this device."); }
    if (r.status === 401) throw new Error("GitHub did not accept the token. It may have expired: make a new one and connect again.");
    return r;
  }
  // Raw form, because GitHub's normal form stops at 1 MB.
  const raw = (path, extra) => gh("/contents/" + path, { headers: Object.assign({ Accept: "application/vnd.github.raw+json" }, extra) });
  // The raw form leaves out the file's id, which a save must name. It is a SHA-1 of the content, so work it out.
  async function blobId(bytes) {
    const head = enc("blob " + bytes.length + "\0"), all = new Uint8Array(head.length + bytes.length);
    all.set(head); all.set(bytes, head.length);
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-1", all)), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function savedCards() {
    try { const r = await (await caches.open("fcdata")).match("cards.json"); return r ? await r.json() : null; } catch (e) { return null; }
  }
  // Download the cards if they changed. True if new ones arrived.
  async function pullCards() {
    const tag = D.cards.length ? load("cardsTag", "") : "";
    const r = await raw("cards.json", tag ? { "If-None-Match": tag } : null);
    if (r.status === 304) return false;
    if (!r.ok) throw new Error("Could not find the cards in " + conn.repo + " (" + r.status + ").");
    const text = await r.text();
    setCards(JSON.parse(text));
    await (await caches.open("fcdata")).put("cards.json", new Response(text));
    store("cardsTag", r.headers.get("ETag") || "");
    return true;
  }
  // Read the shared copy, merge, and write back if this device has something newer. False if another device
  // saved in between, in which case it must be done again.
  async function pushProgress() {
    const r = await raw("progress.json?ref=progress");
    if (!r.ok && r.status !== 404) throw new Error("GitHub answered with an error (" + r.status + ").");
    const bytes = r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
    let got = false;
    if (bytes) {
      let other;
      try { other = JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { throw new Error("progress.json in the repository is damaged. Nothing was overwritten."); }
      got = merge(S, repair(other));
      if (got) store("state", S);
      if (JSON.stringify(repair(other)) === S_text()) return { ok: true, got, sent: S_text() };
    }
    const text = S_text();
    const put = await gh("/contents/progress.json", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "Progress", branch: "progress", content: b64(enc(text)), sha: bytes ? await blobId(bytes) : undefined, author: AUTHOR, committer: AUTHOR }) });
    if (put.status === 409 || put.status === 422) return { ok: false, got, sent: text };
    if (!put.ok) throw new Error(put.status === 403 || put.status === 404 ? "This token can't write to " + conn.repo + ". It needs Contents: Read and write." : "GitHub answered with an error (" + put.status + ").");
    return { ok: true, got, sent: text };
  }
  // Records can arrive in any order, so sort them: two devices with the same progress then write the same text.
  function S_text() {
    const sorted = (o) => Object.keys(o).sort().reduce((a, k) => ((a[k] = o[k]), a), {});
    PARTS.forEach((p) => (S[p] = sorted(S[p])));
    return JSON.stringify(S);
  }

  function scheduleSync() {
    if (!conn) return;
    store("dirty", true);
    clearTimeout(sync.timer);
    sync.timer = setTimeout(syncNow, 4000);
  }
  async function syncNow() {
    if (!conn) return;
    if (sync.busy) { sync.again = true; return; }
    clearTimeout(sync.timer);
    sync.busy = true;
    sync.error = "";
    showStatus();
    let redraw = false;
    try {
      redraw = await pullCards();
      let res, tries = 0;
      do res = await pushProgress(); while (!res.ok && ++tries < 4);
      if (!res.ok) throw new Error("GitHub kept refusing the save. It will try again.");
      redraw = redraw || res.got;
      if (S_text() === res.sent) store("dirty", false); else sync.again = true; // changed while sending
      sync.at = Date.now();
      store("syncedAt", sync.at);
    } catch (e) { sync.error = e.message; }
    sync.busy = false;
    showStatus();
    // Refresh lists only. An open card or a half-typed setting is never pulled out from under a thumb.
    if ((redraw || !D.cards.length) && /^#\/(home|section)/.test(shown) && !document.querySelector(".find:focus")) route(true);
    if (sync.again) { sync.again = false; scheduleSync(); }
  }

  // =====================================================================================================
  // 7. Settings
  // =====================================================================================================
  const status = () => (!conn ? "" : sync.busy ? "Syncing…" : sync.error || (load("dirty", false) ? "Changes waiting to be sent." : sync.at ? "Synced " + when(sync.at) : "Not synced yet."));
  function showStatus() {
    const el = document.getElementById("status");
    if (el) { el.textContent = status(); el.classList.toggle("no", !!sync.error); }
  }
  // A setup code carries the repository, token and app password to another device in one paste.
  const setupCode = (c) => "fc1:" + b64(enc(JSON.stringify(c)));
  function readCode(s) {
    const m = /^fc1:([A-Za-z0-9+/=]+)$/.exec(s.trim());
    if (!m) return null;
    try { return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m[1]), (x) => x.charCodeAt(0)))); } catch (e) { return null; }
  }
  const input = (id, props) => h("input.field", Object.assign({ id, autocomplete: "off", autocapitalize: "off", spellcheck: "false" }, props));

  function settings(v) {
    add(v, h("header.top", null, [!D.cards.length && back("#/home", "Sections"), h("h1", null, "Settings")]));
    const msg = h("p.sub", { "aria-live": "polite" });
    if (conn) {
      add(v, h("section.card", null, [
        h("h2", null, "Sync"),
        h("p", { id: "status", "aria-live": "polite" }, status()),
        h("p.sub", null, "Cards and progress are kept in " + conn.repo + ", which is private."),
        h("div.btn-row", null, [
          h("button.btn", { type: "button", onclick: syncNow }, "Sync now"),
          h("button.btn", { type: "button", onclick: () => copy(setupCode(conn), "Setup code copied.") }, "Copy setup code"),
        ]),
        h("p.sub", null, "To add another device, open this page there and paste the setup code into the token box. It contains your token and app password, so send it only to yourself and delete it afterwards."),
        h("button.link", { type: "button", onclick: () => {
          if (!confirm("Disconnect this device? Its token, password, cards and progress are removed here. Everything already synced stays in your repository.")) return;
          Object.keys(localStorage).filter((k) => k.startsWith("fc.")).forEach((k) => localStorage.removeItem(k));
          caches.delete("fcdata").finally(() => { location.hash = "#/home"; location.reload(); });
        } }, "Disconnect this device"),
      ]));
      const pass = input("pass", { type: "password", placeholder: conn.pass ? "Saved. Type a new one to change it" : "Not added yet" });
      add(v, h("section.card", null, [
        h("h2", null, "Ask Claude"),
        h("label", { for: "pass" }, "App password"), pass,
        h("button.btn", { type: "button", onclick: () => {
          if (!pass.value.trim()) return;
          conn.pass = pass.value.trim();
          store("conn", conn);
          toast("App password saved on this device.");
          route(true);
        } }, "Save password"),
      ]));
    } else {
      const owner = location.hostname.split(".")[0];
      const repo = input("repo", { value: LOCAL ? "local/data" : owner + "/flashcards-data" });
      const token = input("token", { type: "password", placeholder: "github_pat_… or a setup code" });
      const pass = input("pass", { type: "password", placeholder: "Only needed for the chat" });
      const btn = h("button.btn.pri.wide", { type: "button", onclick: async () => {
        const c = readCode(token.value) || { repo: repo.value.trim(), token: token.value.trim(), pass: pass.value.trim() };
        if (!/^[\w.-]+\/[\w.-]+$/.test(c.repo || "") || !c.token) { msg.textContent = "Fill in the repository (owner/name) and the token."; return; }
        btn.disabled = true;
        msg.textContent = "Connecting…";
        try {
          const r = await gh("", null, c);
          if (!r.ok) throw new Error("Repository not found. Check the name, and that the token was given access to it.");
          if (!(await r.json()).private) throw new Error("That repository is public. Use a private one, because it holds your cards.");
          conn = c;
          store("conn", conn);
          store("dirty", true);
          await syncNow();
          if (sync.error) throw new Error(sync.error);
          go("#/home");
        } catch (e) { msg.textContent = e.message; btn.disabled = false; }
      } }, "Connect");
      add(v, h("section.card", null, [
        h("h2", null, "Connect this device"),
        h("label", { for: "token" }, "GitHub token, or a setup code from another device"), token,
        h("label", { for: "pass" }, "App password"), pass,
        h("label", { for: "repo" }, "Private data repository"), repo,
        btn, msg,
        h("p.sub", null, "The token should reach only that repository, with Contents set to Read and write. It stays on this device and is sent only to GitHub."),
      ]));
    }
    const choice = (title, sub, options, current, pick) => h("section.card", null, [h("h2", null, title), h("p.sub", null, sub),
      h("div.chips", null, options.map(([k, name]) => h("button.chip", { type: "button", "aria-pressed": String(k === current), onclick: () => { pick(k); route(true); } }, name)))]);
    add(v, [
      choice("Chat model", "Used by Ask Claude on all your devices.", MODELS, S.set.model || MODELS[0][0], (k) => { S.set = { model: k, u: Date.now() }; save(); }),
      choice("Appearance", "For this device only.", [["", "Follow system"], ["light", "Always light"]], load("theme", ""), (k) => { store("theme", k); theme(); }),
      h("p.foot", null, "Version " + BUILD),
    ]);
  }

  // =====================================================================================================
  // 8. Start-up
  // =====================================================================================================
  async function boot() {
    let data = await savedCards();
    if (!conn && LOCAL) data = await fetch("/dev/cards.json").then((r) => (r.ok ? r.json() : data), () => data);
    if (data) setCards(data);
    history.scrollRestoration = "manual"; // route() does it
    window.addEventListener("hashchange", () => route());
    if (!location.hash) history.replaceState(null, "", load("route", "#/home"));
    route();
    syncNow();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    document.addEventListener("visibilitychange", () => { if (conn && (document.visibilityState === "visible" || load("dirty", false))) syncNow(); });
    window.addEventListener("online", syncNow);
    if ("serviceWorker" in navigator) {
      const had = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register("sw.js").then((reg) => document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); }), () => {});
      navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) toast("A new version is ready. ", h("button.link", { type: "button", onclick: () => location.reload() }, "Reload")); });
    }
  }
  boot();
})();
