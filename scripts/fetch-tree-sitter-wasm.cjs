/**
 * Coloca los .wasm necesarios en resources/wasm/ para web-tree-sitter + JavaScript.
 *
 * - web-tree-sitter.wasm: copiado desde node_modules (misma versión que el paquete npm).
 * - tree-sitter-javascript.wasm: descarga desde el release oficial de GitHub (sin npm con node-gyp).
 *
 * URL de referencia (v0.25.0, alinear con web-tree-sitter 0.26.x / ABI compatible):
 * https://github.com/tree-sitter/tree-sitter-javascript/releases/download/v0.25.0/tree-sitter-javascript.wasm
 */
const fs = require("fs");
const https = require("https");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const OUT_DIR = path.join(ROOT, "resources", "wasm");
const JS_WASM_URL =
  "https://github.com/tree-sitter/tree-sitter-javascript/releases/download/v0.25.0/tree-sitter-javascript.wasm";
const RUNTIME_WASM_SRC = path.join(ROOT, "node_modules", "web-tree-sitter", "web-tree-sitter.wasm");
const RUNTIME_WASM_DST = path.join(OUT_DIR, "web-tree-sitter.wasm");
const LANG_WASM_DST = path.join(OUT_DIR, "tree-sitter-javascript.wasm");

function copyFile(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const file = fs.createWriteStream(dest);
    https
      .get(url, (res) => {
        if (res.statusCode === 302 || res.statusCode === 301) {
          const loc = res.headers.location;
          file.close();
          fs.unlink(dest, () => {});
          if (!loc) {
            reject(new Error("Redirección sin Location"));
            return;
          }
          download(loc, dest).then(resolve).catch(reject);
          return;
        }
        if (res.statusCode !== 200) {
          file.close();
          fs.unlink(dest, () => {});
          reject(new Error(`HTTP ${res.statusCode} al descargar ${url}`));
          return;
        }
        res.pipe(file);
        file.on("finish", () => {
          file.close((err) => (err ? reject(err) : resolve()));
        });
      })
      .on("error", (err) => {
        file.close();
        fs.unlink(dest, () => {});
        reject(err);
      });
  });
}

async function main() {
  if (!fs.existsSync(RUNTIME_WASM_SRC)) {
    console.warn(
      "[fetch-tree-sitter-wasm] No se encontró web-tree-sitter.wasm en node_modules. Ejecuta npm install."
    );
    process.exit(1);
  }
  copyFile(RUNTIME_WASM_SRC, RUNTIME_WASM_DST);
  console.log("[fetch-tree-sitter-wasm] Copiado:", path.relative(ROOT, RUNTIME_WASM_DST));

  if (fs.existsSync(LANG_WASM_DST)) {
    const st = fs.statSync(LANG_WASM_DST);
    if (st.size > 10000) {
      console.log("[fetch-tree-sitter-wasm] Ya existe:", path.relative(ROOT, LANG_WASM_DST));
      return;
    }
  }

  console.log("[fetch-tree-sitter-wasm] Descargando tree-sitter-javascript.wasm …");
  await download(JS_WASM_URL, LANG_WASM_DST);
  console.log("[fetch-tree-sitter-wasm] Guardado:", path.relative(ROOT, LANG_WASM_DST));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
