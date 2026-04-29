"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractCursorChunkForAI = extractCursorChunkForAI;
exports.analyzeChunkWithAI = analyzeChunkWithAI;
exports.analyzeCode = analyzeCode;
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
const vscode = __importStar(require("vscode"));
const web_tree_sitter_1 = require("web-tree-sitter");
const ai_1 = require("./ai");
const db_1 = require("../lib/db");
const WASM_DIR = path.join(__dirname, "..", "..", "resources", "wasm");
let initPromise = null;
let jsLanguage = null;
let cachedParser = null;
function wasmPath(name) {
    return path.join(WASM_DIR, name);
}
function ensureWasmArtifacts() {
    const runtime = wasmPath("web-tree-sitter.wasm");
    const lang = wasmPath("tree-sitter-javascript.wasm");
    if (!fs.existsSync(runtime) || !fs.existsSync(lang)) {
        throw new Error("Faltan archivos .wasm en resources/wasm. Ejecuta: npm run fetch:wasm (o npm install para postinstall).");
    }
}
async function ensureJavaScriptLanguage() {
    ensureWasmArtifacts();
    if (!initPromise) {
        initPromise = web_tree_sitter_1.Parser.init({
            locateFile: (file) => wasmPath(file),
        });
    }
    await initPromise;
    if (!jsLanguage) {
        jsLanguage = await web_tree_sitter_1.Language.load(wasmPath("tree-sitter-javascript.wasm"));
    }
    return jsLanguage;
}
async function getParser() {
    const lang = await ensureJavaScriptLanguage();
    if (!cachedParser) {
        cachedParser = new web_tree_sitter_1.Parser();
        cachedParser.setLanguage(lang);
    }
    return cachedParser;
}
const OLLAMA_GENERATE_URL = "http://127.0.0.1:11434/api/generate";
const OLLAMA_MODEL = "qwen2.5-coder:1.5b";
const MAX_CHUNK_CHARS = 12000;
let isAiAnalyzing = false;
const AI_ALERT_TITLE = "Tutor Sentinel";
function formatDiagnosticLabel(d) {
    const parts = [];
    if (d.source?.trim()) {
        parts.push(`[${d.source.trim()}]`);
    }
    if (d.code !== undefined && d.code !== null) {
        const raw = typeof d.code === "object" && d.code !== null && "value" in d.code
            ? String(d.code.value)
            : String(d.code);
        if (raw) {
            parts.push(raw);
        }
    }
    return parts.length > 0 ? parts.join(" ") : "diagnóstico";
}
/**
 * Mensajes de error/advertencia del editor que intersectan el rango de líneas del bloque analizado.
 */
function collectNativeDiagnosticsContext(documentUri, chunkStartLine0, chunkEndLine0) {
    const diagnostics = vscode.languages.getDiagnostics(documentUri);
    const start = Math.min(chunkStartLine0, chunkEndLine0);
    const end = Math.max(chunkStartLine0, chunkEndLine0);
    const lines = [];
    for (const d of diagnostics) {
        if (d.severity !== vscode.DiagnosticSeverity.Error && d.severity !== vscode.DiagnosticSeverity.Warning) {
            continue;
        }
        const d0 = d.range.start.line;
        const d1 = d.range.end.line;
        if (d1 < start || d0 > end) {
            continue;
        }
        const sevLabel = d.severity === vscode.DiagnosticSeverity.Error ? "error" : "advertencia";
        const head = formatDiagnosticLabel(d);
        const msg = d.message.replace(/\s+/g, " ").trim();
        lines.push(`- (${sevLabel}) Línea ${d0 + 1}${d1 !== d0 ? `–${d1 + 1}` : ""}: ${head} ${msg}`);
    }
    return lines.join("\n");
}
function buildPromptWithNativeContext(codeChunk, nativeBlock) {
    const chunk = codeChunk.trim();
    if (!nativeBlock.trim()) {
        return chunk;
    }
    return ("Diagnósticos nativos del editor en el bloque analizado (líneas del fragmento):\n" +
        nativeBlock +
        "\n\n--- Código a revisar ---\n" +
        chunk);
}
const TRIVIAL_NODE_TYPES = new Set([
    "identifier",
    "property_identifier",
    "shorthand_property_identifier_pattern",
    "number",
    "string",
    "string_fragment",
    "regex",
    "true",
    "false",
    "null",
    "undefined",
    "this",
    "super",
]);
function climbToMeaningfulChunkNode(node) {
    let current = node;
    while (current.parent) {
        const small = current.text.length < 120;
        const trivial = TRIVIAL_NODE_TYPES.has(current.type);
        if (!small && !trivial) {
            break;
        }
        current = current.parent;
    }
    return current;
}
/**
 * Extrae el texto del nodo/bloque Tree-sitter que envuelve el cursor (gramática JS/TS vía tree-sitter-javascript).
 */
async function extractCursorChunkForAI(fullSource, languageId, line0, column0) {
    const lang = languageId.toLowerCase();
    if (lang !== "javascript" && lang !== "typescript" && lang !== "typescriptreact" && lang !== "javascriptreact") {
        return null;
    }
    if (!fullSource.trim()) {
        return null;
    }
    let parser;
    try {
        parser = await getParser();
    }
    catch {
        return null;
    }
    const tree = parser.parse(fullSource);
    try {
        const root = tree.rootNode;
        const point = { row: line0, column: column0 };
        let node = root.namedDescendantForPosition(point);
        if (!node || node.isError) {
            return null;
        }
        node = climbToMeaningfulChunkNode(node);
        const startLine0 = node.startPosition.row;
        const endLine0 = node.endPosition.row;
        let text = node.text;
        if (text.length > MAX_CHUNK_CHARS) {
            text = text.slice(0, MAX_CHUNK_CHARS);
        }
        const trimmed = text.trim();
        console.log("📦 [SENTINEL] CHUNK EXTRAÍDO PARA IA:\n", text);
        if (trimmed.length === 0) {
            return null;
        }
        return { text: trimmed, startLine0, endLine0 };
    }
    finally {
        tree.delete();
    }
}
/** Quita cercos ``` / ```json que a veces envuelve la respuesta del modelo. */
function stripMarkdownCodeFences(s) {
    let t = s.trim();
    if (!t.startsWith("```")) {
        return t;
    }
    const firstLineBreak = t.indexOf("\n");
    t = firstLineBreak >= 0 ? t.slice(firstLineBreak + 1) : t.replace(/^```[a-zA-Z0-9]*\s*/, "");
    t = t.replace(/\n?```\s*$/s, "").trim();
    return t;
}
/**
 * Elimina caracteres de control problemáticos y normaliza saltos de línea (sin tocar el contenido JSON válido entre comillas de forma perfecta).
 */
function sanitizeJsonCandidateText(s) {
    return s
        .replace(/^\uFEFF/, "")
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .replace(/\u0000/g, "")
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}
/** Extrae el primer bloque que parece un objeto JSON `{ ... }` (por si hay texto antes/después o markdown). */
function extractJsonObjectWithRegex(s) {
    const m = s.match(/\{[\s\S]*\}/);
    return m ? m[0] : undefined;
}
/** Extrae desde la primera "{" hasta la última "}" como red de seguridad adicional. */
function extractBetweenFirstAndLastBrace(s) {
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start < 0 || end <= start) {
        return undefined;
    }
    return s.slice(start, end + 1);
}
function parseJsonFromModelText(raw) {
    const trimmed = raw
        .replace(/```json/gi, "")
        .replace(/```/g, "")
        .replace(/\bjson\b/gi, "")
        .trim();
    if (!trimmed) {
        return undefined;
    }
    console.log("📝 [SENTINEL] TEXTO RAW ANTES DE PARSEAR:", trimmed);
    const tryParse = (candidate, label) => {
        const s = sanitizeJsonCandidateText(candidate).trim();
        if (!s) {
            return undefined;
        }
        try {
            return JSON.parse(s);
        }
        catch (error) {
            console.error(`❌ [SENTINEL] Parse JSON fallido (${label})`, error);
            return undefined;
        }
    };
    let parsed = tryParse(trimmed, "raw");
    if (parsed !== undefined) {
        return parsed;
    }
    const withoutFences = stripMarkdownCodeFences(trimmed);
    if (withoutFences !== trimmed) {
        parsed = tryParse(withoutFences, "sin-markdown");
        if (parsed !== undefined) {
            return parsed;
        }
    }
    const prepared = sanitizeJsonCandidateText(stripMarkdownCodeFences(trimmed)).trim();
    const extracted = extractJsonObjectWithRegex(prepared);
    if (extracted) {
        parsed = tryParse(extracted, "regex-{...}");
        if (parsed !== undefined) {
            return parsed;
        }
    }
    const betweenBraces = extractBetweenFirstAndLastBrace(prepared);
    if (betweenBraces) {
        parsed = tryParse(betweenBraces, "first-last-brace");
        if (parsed !== undefined) {
            return parsed;
        }
    }
    return undefined;
}
/**
 * Consulta Ollama (API local) con contexto de diagnósticos nativos del editor en el rango del fragmento.
 * @param documentVersionAtSend `TextDocument.version` justo antes del `await` de la petición; si cambia, no se persiste ni se devuelve sugerencia positiva.
 * @param idUsuarioSesion `readStoredActiveUserId(context)`; si es `null`, no se escribe historial.
 */
async function analyzeChunkWithAI(codeChunk, document, chunkStartLine0, chunkEndLine0, documentVersionAtSend, idUsuarioSesion) {
    if (isAiAnalyzing) {
        console.log("[SENTINEL] IA ocupada: se omite análisis concurrente.");
        return undefined;
    }
    const chunk = codeChunk.trim();
    if (!chunk) {
        return { hasSuggestions: false };
    }
    isAiAnalyzing = true;
    try {
        const nativeBlock = collectNativeDiagnosticsContext(document.uri, chunkStartLine0, chunkEndLine0);
        const prompt = buildPromptWithNativeContext(chunk, nativeBlock);
        let res;
        try {
            res = await fetch(OLLAMA_GENERATE_URL, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    model: OLLAMA_MODEL,
                    system: ai_1.SENTINEL_TUTOR_SYSTEM_PROMPT,
                    prompt,
                    stream: false,
                }),
            });
        }
        catch (error) {
            console.error("❌ [SENTINEL] ERROR EN IA:", error);
            return undefined;
        }
        if (!res.ok) {
            console.error("❌ [SENTINEL] ERROR EN IA:", new Error(`Ollama respondió HTTP ${res.status} ${res.statusText}`));
            return undefined;
        }
        let body;
        try {
            body = await res.json();
        }
        catch (error) {
            console.error("❌ [SENTINEL] ERROR EN IA:", error);
            return undefined;
        }
        const responseText = typeof body === "object" &&
            body !== null &&
            "response" in body &&
            typeof body.response === "string"
            ? body.response
            : undefined;
        if (responseText === undefined) {
            console.error("❌ [SENTINEL] ERROR EN IA:", new Error("La respuesta de Ollama no incluye el campo 'response' como texto"));
            return undefined;
        }
        const parsed = parseJsonFromModelText(responseText);
        if (!parsed || typeof parsed !== "object" || parsed === null) {
            console.error("❌ [SENTINEL] ERROR EN IA:", new Error("No se pudo parsear el JSON del modelo (responseText)"));
            return { hasSuggestions: false };
        }
        console.log("🧠 [SENTINEL] RESPUESTA RAW DE QWEN:", parsed);
        const tutorFields = (0, db_1.tutorJsonToHistorialFields)(parsed);
        if (!tutorFields) {
            console.error("❌ [SENTINEL] ERROR EN IA:", new Error("JSON del tutor inválido: se requieren cadenas explicacion y solucion"));
            return { hasSuggestions: false };
        }
        const explicacionTrim = tutorFields.explicacion;
        const solucionTrim = tutorFields.solucion;
        if (!solucionTrim) {
            return { hasSuggestions: false };
        }
        if (!explicacionTrim) {
            return { hasSuggestions: false };
        }
        /** Normaliza espacios/saltos para comparar fragmento analizado vs solución del tutor. */
        const norm = (s) => s.replace(/\s+/g, " ").trim();
        if (norm(solucionTrim) === norm(chunk)) {
            console.log("[SENTINEL] IA: solución idéntica al código actual — falso positivo descartado.");
            return { hasSuggestions: false };
        }
        const securityRiskInChunk = /\beval\s*\(|innerHTML|document\.write\s*\(/i.test(chunk);
        if (!securityRiskInChunk) {
            const loopNarrative = /\b(bucle|bucles|loops?|loop\b|anidad|anidados|complejidad\s*cuadr|infinito)\b|o\s*\(\s*n\s*²|o\(n2\)/i.test(`${explicacionTrim} ${solucionTrim}`);
            const chunkHasLoopConstruct = /\bfor\s*\(|\bwhile\s*\(|\.map\s*\(|\.forEach\s*\(/i.test(chunk);
            if (loopNarrative && !chunkHasLoopConstruct) {
                console.log("[SENTINEL] IA: sugerencia descartada (menciona bucles pero el fragmento no contiene for/while/.map/.forEach).");
                return { hasSuggestions: false };
            }
        }
        const aiBlob = `${explicacionTrim} ${solucionTrim}`.toLowerCase();
        const chunkLower = chunk.toLowerCase();
        const hallucinationKeywords = ["math.pow"];
        for (const kw of hallucinationKeywords) {
            if (aiBlob.includes(kw) && !chunkLower.includes(kw)) {
                return { hasSuggestions: false };
            }
        }
        const edGuard = vscode.window.activeTextEditor;
        if (!edGuard || edGuard.document.uri.toString() !== document.uri.toString() || edGuard.document.version !== documentVersionAtSend) {
            return undefined;
        }
        const archivoHistorial = (0, db_1.archivoAfectadoParaHistorial)(document);
        if (typeof idUsuarioSesion === "number" && Number.isFinite(idUsuarioSesion) && idUsuarioSesion >= 1) {
            void (0, db_1.logAlertToHistory)(idUsuarioSesion, archivoHistorial, "Amarilla", explicacionTrim, solucionTrim).catch((err) => console.error("❌ [SENTINEL] Error al guardar historial:", err));
        }
        return {
            hasSuggestions: true,
            title: AI_ALERT_TITLE,
            description: explicacionTrim,
            solution: solucionTrim,
        };
    }
    finally {
        isAiAnalyzing = false;
    }
}
/**
 * Inicializa Tree-sitter y parsea el código (sin reglas manuales por ahora).
 * Devuelve [] — las alertas de error nativo vienen de `vscode.languages.getDiagnostics`.
 */
async function analyzeCode(code, language) {
    if (language.toLowerCase() !== "javascript") {
        return [];
    }
    if (!code.trim()) {
        return [];
    }
    let parser;
    try {
        parser = await getParser();
    }
    catch {
        return [];
    }
    const tree = parser.parse(code);
    tree.delete();
    return [];
}
//# sourceMappingURL=analyzer.js.map