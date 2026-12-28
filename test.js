// Self-check for the parts that decide what you see next and what is kept.  node test.js
// Runs app.js with a stand-in for the browser, then tests the queue, the due dates and the merge.
const fs = require("fs"), path = require("path"), assert = require("assert"), vm = require("vm");
const saved = {};
const el = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => "" : k === "dataset" || k === "style" ? {} : el), set: () => true, apply: () => el });
const win = { UI: { h: () => el, add: () => el }, addEventListener() {}, scrollTo() {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "app.js"), "utf8"), {
  window: win, document: el, navigator: {}, history: { replaceState() {} }, location: { hostname: "example.test", hash: "" }, console, setTimeout() {}, clearTimeout() {}, Date, Math, JSON, Object, Promise,
  localStorage: { getItem: (k) => (k in saved ? saved[k] : null), setItem: (k, v) => (saved[k] = v) }, caches: { open: () => Promise.reject(new Error("none")) },
});
const { queue, nextDue, rate, merge, repair, tries, addTry, earlier, closed, nextStop, S } = win.FC;
const at = (s) => new Date(s).getTime(), same = (a, b) => assert.strictEqual(new Date(a).toString(), new Date(b).toString());

// Due dates: wrong comes back in ten minutes, right after 1, 2, 4 and 7 days, from 4 a.m.
same(nextDue(0, at("2027-01-01T20:00")), at("2027-01-01T20:10"));
same(nextDue(1, at("2027-01-01T20:00")), at("2027-01-02T04:00"));
same(nextDue(1, at("2027-01-02T01:00")), at("2027-01-02T04:00")); // after midnight still counts as the evening before
same(nextDue(4, at("2027-01-01T20:00")), at("2027-01-08T04:00"));

// Rating: right climbs one step, wrong goes back to the start.
rate("a", true); assert.strictEqual(S.r.a.box, 1);
rate("a", true); assert.strictEqual(S.r.a.box, 2);
rate("a", false); assert.strictEqual(S.r.a.box, 0); assert.strictEqual(S.r.a.n, 3); assert.strictEqual(S.r.a.h.length, 3);
for (let i = 0; i < 9; i++) rate("a", true);
assert.strictEqual(S.r.a.box, 4);

// Order: due wrong, due right, new priority, new, wrong still waiting. Cards not due yet are left out.
const now = 1000, r = (x, due) => ({ r: x, due, box: 0, n: 1, h: [], u: 1 });
Object.assign(S.r, { dueRight: r("right", 500), dueWrong: r("wrong", 600), waiting: r("wrong", 2000), later: r("right", 9000) });
const cards = [{ id: "new" }, { id: "later" }, { id: "waiting" }, { id: "dueRight" }, { id: "newTop", priority: true }, { id: "dueWrong" }];
assert.deepStrictEqual(Array.from(queue(cards, now), (c) => c.id), ["dueWrong", "dueRight", "newTop", "new", "waiting"]);

// Merge: the newer record of each card wins, ratings, notes and chats separately, and nothing is dropped.
const mine = repair({ r: { x: { u: 5, k: "mine" }, y: { u: 1, k: "mine" } }, notes: { x: { u: 1, items: ["mine"] } } });
const other = repair({ r: { x: { u: 4, k: "theirs" }, y: { u: 2, k: "theirs" }, z: { u: 1, k: "theirs" } }, notes: { x: { u: 9, items: ["theirs"] } }, set: { model: "m", u: 3 } });
assert.strictEqual(merge(mine, other), true);
assert.deepStrictEqual([mine.r.x.k, mine.r.y.k, mine.r.z.k, mine.notes.x.items[0], mine.set.model], ["mine", "theirs", "theirs", "theirs", "m"]);
assert.strictEqual(merge(mine, other), false);
assert.deepStrictEqual(JSON.parse(JSON.stringify(repair({ r: [], notes: 4 }))), { v: 1, r: {}, notes: {}, chat: {}, mine: {}, set: {} });

// My answers: the same words sent again are one answer, marking a card marks the answer just given, and an old
// answer that was never marked is left alone.
addTry("m", "one"); addTry("m", "one"); rate("m", false); rate("m", true);
addTry("m", "one"); addTry("m", "two"); rate("m", true);
assert.strictEqual(tries("m").map((x) => x.text + ":" + x.r).join(), "one:0,one:undefined,two:1");
S.mine.p = { items: [{ t: Date.now() - 864e5, text: "yesterday" }], u: 1 }; rate("p", true);
assert.strictEqual(tries("p")[0].r, undefined);
assert.strictEqual(merge(repair({ mine: { x: { u: 1, items: [] } } }), repair({ mine: { x: { u: 2, items: [{ t: 1, text: "a" }] } } })), true);

// What Claude is told I answered before: never the answer being checked, always the ones before it.
const chat = (...a) => a.map((x) => ({ text: "My answer: " + x })), before = (id, sent) => earlier(id, sent).map((x) => x.text).join();
addTry("e", "one"); assert.strictEqual(before("e", chat("one")), "");
assert.strictEqual(before("e", []), "one"); // saved but not sent, or a new chat
addTry("e", "two"); assert.strictEqual(before("e", chat("one", "two")), "one");
rate("e", true); addTry("e", "two"); assert.strictEqual(before("e", chat("two")), "one,two"); // really the same words again

// A reply being written: only whole words are shown, all of it at the end, and half-open bold never shows stars.
assert.strictEqual(nextStop("one two thr", 0, false), 4);
assert.strictEqual(nextStop("one two thr", 8, false), 8);
assert.strictEqual(nextStop("one two thr", 8, true), 11);
assert.deepStrictEqual(["a **b", "a **b**", "a **b*", "a **", "a"].map(closed), ["a **b**", "a **b**", "a **b**", "a ", "a"]);
console.log("All checks passed.");
