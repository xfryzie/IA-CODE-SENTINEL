const fs = require("fs");
const path = require("path");
const outDir = path.join(__dirname, "..", "out");
const from = path.join(outDir, "extension.js");
const to = path.join(outDir, "extension.cjs");
if (fs.existsSync(from)) {
  fs.renameSync(from, to);
}
// El package.json raíz usa "type": "module"; sin esto, Node trataría los .js bajo out/ como ESM.
fs.writeFileSync(path.join(outDir, "package.json"), JSON.stringify({ type: "commonjs" }, null, 2), "utf8");
