// Drawing: small helpers for building the page, and the pictures used on cards.
// A picture is plain data on the card ({ type: "bridge", ... }), drawn here with ordinary HTML so it
// resizes, follows dark mode and can be read by a screen reader. Nothing about any subject lives here.
(function (root) {
  "use strict";

  // h("div.card", { onclick }, [children]) builds an element. Strings become text, never HTML.
  function h(sel, props, kids) {
    const parts = sel.split(".");
    const el = document.createElement(parts[0] || "div");
    if (parts.length > 1) el.className = parts.slice(1).join(" ");
    for (const k in props || {}) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "class") el.className += " " + v;
      else if (k === "style") el.style.cssText = v;
      else if (k === "value" || k === "open" || k === "disabled" || k === "hidden") el[k] = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    return add(el, kids);
  }
  function add(el, kids) {
    if (kids == null || kids === false) return el;
    if (Array.isArray(kids)) kids.forEach((k) => add(el, k));
    else el.appendChild(typeof kids === "string" || typeof kids === "number" ? document.createTextNode(String(kids)) : kids);
    return el;
  }

  // Card text may use a few inline tags, plus <span class="cash"> and friends, which underline a word in the
  // colour its bar has in the picture. Anything else is turned into plain text.
  const TAGS = { B: 1, I: 1, EM: 1, STRONG: 1, BR: 1, SUP: 1, SUB: 1, U: 1, SPAN: 1 };
  const TONES = { cash: 1, ops: 1, own: 1, debt: 1 };
  function clean(node) {
    for (const c of Array.from(node.childNodes)) {
      if (c.nodeType === 1) {
        if (!TAGS[c.tagName]) { c.replaceWith(document.createTextNode(c.textContent)); continue; }
        const cls = c.getAttribute("class");
        for (const a of Array.from(c.attributes)) c.removeAttribute(a.name);
        if (TONES[cls]) c.className = "k " + cls;
        clean(c);
      } else if (c.nodeType !== 3) c.remove();
    }
    return node;
  }
  function rich(sel, html) {
    const t = document.createElement("template");
    t.innerHTML = String(html == null ? "" : html)
      .replace(/−(?=[$\dCU])/g, "−\u2060").replace(/\$ (?=millions)/g, "$\u00a0"); // never split these across lines
    return add(h(sel), clean(t.content));
  }
  const plain = (html) => rich("div", html).textContent;

  // The text of a card part: a list of blocks. A string is a paragraph; { h } a small heading; { ul } a list;
  // { eq } a calculation on its own line; { fig } a picture.
  function blocks(list) {
    return (list || []).map((b) =>
      typeof b === "string" ? rich("p", b)
        : b.h ? rich("h4", b.h)
          : b.ul ? h("ul", null, b.ul.map((x) => rich("li", x)))
            : b.eq ? rich("p.eq", b.eq)
              : b.fig ? fig(b.fig) : null);
  }

  // ---------------------------------------------------------------- pictures
  // Tones: cash (amber), ops = the business itself (blue), own = the owners' side (teal), debt (coral).
  // Everything else is grey. The same thing has the same colour on every card.
  const num = (v) => Math.abs(v).toLocaleString("en-CA", { maximumFractionDigits: 2 });
  const money = (v, u) => (v < 0 ? "−" : "") + (u.pre || "") + num(v) + (u.post || "");
  const signed = (v, u) => (v > 0 ? "+" : "") + money(v, u);
  const toneOf = (t) => (TONES[t] ? " t-" + t : "");

  function fig(f) {
    const u = { pre: f.pre == null ? "$" : f.pre, post: f.post || "" };
    const body = (DRAW[f.type] || (() => h("p", null, "This picture needs a newer version of the app.")))(f, u);
    return h("figure.fig.f-" + f.type, null, [f.title && rich("figcaption", f.title), body, f.note && rich("p.fig-note", f.note)]);
  }

  // A row of tabs that swaps what is drawn below them.
  function tabs(names, draw) {
    const out = h("div");
    const bar = h("div.seg", { role: "group" }, names.map((n, i) => h("button", { type: "button", onclick: () => pick(i) }, n)));
    function pick(i) {
      Array.from(bar.children).forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
      out.textContent = "";
      add(out, draw(i));
    }
    pick(0);
    return [names.length > 1 && bar, out];
  }

  // Horizontal bars on one shared scale. rows: { label, from, to, tone, text, strong }
  // start: where the scale begins, if not at zero. mark: a value to draw a line at, across every row.
  function rows(list, start, mark) {
    const lo = start != null ? start : Math.min(0, ...list.map((r) => Math.min(r.from, r.to)));
    const hi = Math.max(0, mark || 0, ...list.map((r) => Math.max(r.from, r.to)));
    const pc = (v) => ((v - lo) / (hi - lo || 1)) * 100;
    return h("div.rows", null, list.map((r) =>
      h("div.row", { class: r.strong ? "strong" : "" }, [
        rich("span.row-l", r.label),
        h("span.row-v", null, r.text),
        h("span.row-t", { "aria-hidden": "true" }, [
          start == null && h("i.zero", { style: `left:${pc(0)}%` }),
          r.from !== r.to && h("i.bar", { class: toneOf(r.tone).trim(), style: `left:${pc(Math.min(r.from, r.to))}%;width:${Math.max(0.6, pc(Math.max(r.from, r.to)) - pc(Math.min(r.from, r.to)))}%` }),
          mark != null && h("i.mark", { style: `left:${pc(mark)}%` }),
        ]),
      ])));
  }

  const DRAW = {
    // Start, steps up and down, end. items: [label, amount, tone]; the last item is the total of the others.
    bridge(f, u) {
      let at = 0;
      return rows(f.items.map(([label, v, tone], i) => {
        const end = i === f.items.length - 1, first = i === 0;
        const r = end || first ? { from: 0, to: v } : { from: at, to: at + v };
        if (!end) at = r.to;
        return { label, tone, from: r.from, to: r.to, text: end || first ? money(v, u) : signed(v, u), strong: end };
      }));
    },
    // Plain comparison. items: [label, amount, tone, text shown instead of the amount]
    bars: (f, u) => rows(f.items.map(([label, v, tone, text]) => ({ label, tone, from: 0, to: v, text: text || money(v, u) }))),

    // Low to high on one scale. items: [label, low, high, tone, text shown instead]; f.from starts the scale, f.mark draws a line.
    ranges: (f, u) => rows(f.items.map(([label, lo, hi, tone, text]) => ({ label, tone, from: lo, to: hi, text: text || money(lo, u) + " to " + money(hi, u) })), f.from, f.mark),

    // Piles side by side, all on one scale. cols: { label, sub, segs: [[label, amount, tone]] }, first at the bottom.
    stacks(f, u) {
      const sum = (c) => c.segs.reduce((a, s) => a + s[1], 0);
      const top = Math.max(...f.cols.map(sum));
      const H = 190;
      return h("div.stacks", null, f.cols.map((c) =>
        h("div.stack", null, [
          h("div.stack-top", null, c.top || money(sum(c), u)),
          h("div.pile", null, c.segs.slice().reverse().map(([label, v, tone]) =>
            h("div.block" + toneOf(tone).replace(" ", "."), { style: `height:${Math.max(22, (v / top) * H)}px` }, h("span", null, [label + " ", h("b", null, money(v, u))])))),
          rich("div.stack-l", c.label),
        ])));
    },

    // The three statements as changes. steps: { label, is, cfs, assets, le, note }; a line is
    // [label, amount, tone, 1 if it is a total]. build.js in the data repo checks that every step balances.
    statements(f, u) {
      const all = [].concat(...f.steps.map((s) => [].concat(s.is || [], s.cfs || [], s.assets || [], s.le || [])));
      const max = Math.max(...all.map((l) => Math.abs(l[1])));
      const line = ([label, v, tone, total]) =>
        h("div.line", { class: total ? "total" : "" }, [
          h("span", null, label),
          h("span.mini", { "aria-hidden": "true" }, h("i", { class: toneOf(tone).trim(), style: `width:${(Math.abs(v) / max) * 50}%;${v < 0 ? "right" : "left"}:50%` })),
          h("b", null, v === 0 ? "0" : signed(v, u)),
        ]);
      const part = (title, lines, none) => h("section", null, [h("h5", null, title), lines && lines.length ? lines.map(line) : h("p.none", null, none || "No change")]);
      const sum = (l) => (l || []).reduce((a, x) => a + x[1], 0);
      return tabs(f.steps.map((s) => s.label), (i) => {
        const s = f.steps[i], a = sum(s.assets), b = sum(s.le);
        return [
          h("div.st", null, [
            part("Income statement", s.is),
            part("Cash flow statement", s.cfs),
            h("section", null, [
              h("h5", null, "Balance sheet"),
              h("p.group", null, "Assets"), (s.assets || []).length ? s.assets.map(line) : h("p.none", null, "No change"),
              h("p.group", null, "Liabilities and equity"), (s.le || []).length ? s.le.map(line) : h("p.none", null, "No change"),
              h("p.balance", null, `Balances: ${a ? signed(a, u) : "0"} on both sides`),
            ]),
          ]),
          s.note && rich("p.fig-note", s.note),
          a !== b && h("p.no", null, "This does not balance."),
        ];
      });
    },

    // Multiply along a line. items: [label, text shown, amount]; the last is the result.
    chain: (f) => h("div.chain", null, f.items.map(([label, text], i) => [
      i > 0 && h("span.op", null, i === f.items.length - 1 ? "=" : "×"),
      h("div.factor", { class: i === f.items.length - 1 ? "res" : "" }, [h("b", null, text), rich("span", label)]),
    ])),

    // 100 dots with some filled in: a probability you can see.
    dots: (f) => h("div.dots", { role: "img", "aria-label": f.on + " in 100" }, Array.from({ length: 100 }, (_, i) => h("i" + (i < f.on ? ".on" : "")))),

    // Money by year, twice: the plain forecast (outline) and what counts after weighting (solid).
    // years: [label, forecast, weighted]
    years(f, u) {
      const vals = [].concat(...f.years.map((y) => [y[1], y[2]]));
      const hi = Math.max(0, ...vals), lo = Math.min(0, ...vals), span = hi - lo;
      const box = (v, cls) => h("i." + cls, { style: `top:${((hi - Math.max(v, 0)) / span) * 100}%;height:${(Math.abs(v) / span) * 100}%` });
      return [
        h("div.years", { "aria-hidden": "true" }, f.years.map((y) =>
          h("div.year", null, [
            h("div.plot", null, [h("i.base", { style: `top:${(hi / span) * 100}%` }), box(y[1], "raw"), box(y[2], "adj" + (y[2] < 0 ? ".neg" : ""))]),
            h("span", null, y[0]),
          ]))),
        h("p.key", null, [h("i.raw"), f.legend[0], h("i.adj"), f.legend[1], lo < 0 && [h("i.adj.neg"), "Money going out"]]),
        h("details.nums", null, [h("summary", null, "Show the numbers"),
          DRAW.table({ head: ["Year", f.legend[0], f.legend[1]], rows: f.years.map((y) => [y[3] || y[0], money(y[1], u), money(y[2], u)]) })]),
      ];
    },

    table: (f) => h("div.tbl", null, h("table", null, [
      h("thead", null, h("tr", null, f.head.map((x) => rich("th", x)))),
      h("tbody", null, f.rows.map((r) => h("tr", { class: r.strong ? "strong" : "" }, (r.cells || r).map((x, i) => rich(i ? "td" : "th", x))))),
    ])),
  };

  root.UI = { h, add, rich, plain, blocks, fig };
})(window);
