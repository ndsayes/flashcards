#!/usr/bin/env node
// Run before every push:  node tools/stamp.js
// Writes a new version into index.html and sw.js. The new version is what makes an installed phone fetch
// the new files the next time it opens.
const fs = require("fs"), path = require("path");
const at = (f) => path.join(__dirname, "..", f);
const v = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
const edit = (f, pairs) => fs.writeFileSync(at(f), pairs.reduce((s, [a, b]) => s.replace(a, b), fs.readFileSync(at(f), "utf8")));
edit("index.html", [[/data-build="[^"]*"/, `data-build="${v}"`], [/\?v=[^"]*"/g, `?v=${v}"`]]);
edit("sw.js", [[/const VERSION = '[^']*'/, `const VERSION = '${v}'`]]);
console.log("version " + v);
