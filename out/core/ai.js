"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SENTINEL_TUTOR_SYSTEM_PROMPT = void 0;
exports.stripAccentsForTts = stripAccentsForTts;
exports.askOllama = askOllama;
const OLLAMA_GENERATE_URL = "http://127.0.0.1:11434/api/generate";
/** Nombre exacto del modelo en Ollama (campo `model` en minúsculas). */
const OLLAMA_MODEL = "qwen2.5-coder:1.5b";
/**
 * System prompt del análisis por fragmento (Ollama `system` en analyzer).
 * La respuesta debe ser un único JSON con exactamente las llaves `explicacion` y `solucion`.
 */
exports.SENTINEL_TUTOR_SYSTEM_PROMPT = "Eres un Tutor Técnico Senior. Tu alumno escribe código en el editor y puede recibir diagnósticos nativos (TypeScript, ESLint, etc.).\n" +
    "Te pasarán el fragmento bajo análisis y, si existen, mensajes de error o advertencia del editor en ese bloque.\n" +
    "Usa esos diagnósticos como contexto principal: explica y corrige en función de lo que realmente falla, sin inventar APIs o símbolos que no aparezcan en el código.\n" +
    "Si el fragmento no tiene problemas relevantes o los diagnósticos no aplican, indícalo en lenguaje natural y deja la solución vacía.\n" +
    "Si en el contexto aparece al menos un diagnóstico nativo marcado como (error), el campo explicacion es OBLIGATORIO y no puede ir vacío.\n" +
    "Cuando expliques símbolos, propiedades o tipos, rodea cada identificador relevante con comillas invertidas (backticks) asi: `nombreVariable` o `Tipo` para facilitar el resaltado en la UI.\n" +
    "\n" +
    "REGLA DE ORO: Tu respuesta debe ser UNICAMENTE un objeto JSON valido. NO uses Markdown, NO uses bloques de codigo (```json), NO incluyas saludos ni texto antes o despues de las llaves.\n" +
    "\n" +
    "FORMATO DE RESPUESTA (obligatorio, sin markdown, sin texto fuera del JSON):\n" +
    "Un único objeto JSON con exactamente dos llaves:\n" +
    '- "explicacion": texto breve en español sobre el porqué del error o la advertencia. NO incluyas código ni bloques entre comillas con sintaxis de programación; solo lenguaje natural.\n' +
    '- "solucion": únicamente el fragmento de código refactorizado y exacto necesario para corregir el problema. Si no hay corrección concreta, usa una cadena vacía "".\n' +
    "\n" +
    "Estructura exacta esperada (respeta estas llaves y tipos):\n" +
    '{"explicacion":"El error ocurre porque...","solucion":"let x = 1;"}\n' +
    "\n" +
    "Ejemplo:\n" +
    '{"explicacion":"La variable se usa antes de declararse en este bloque; el compilador no encuentra el identificador en el ámbito actual.","solucion":"const x = 1;\\nreturn x;"}';
const OLLAMA_FALLBACK_MESSAGE = "No se pudo conectar con Ollama en 127.0.0.1:11434. Enciende el servicio y comprueba que el modelo qwen2.5-coder:1.5b esté disponible.";
/** Quita tildes para TTS (PowerShell); preserva ñ/Ñ con marcadores temporales. */
function stripAccentsForTts(text) {
    const PL_N = "\uE000";
    const PL_N_UPPER = "\uE001";
    const withPlaceholders = text.replace(/ñ/g, PL_N).replace(/Ñ/g, PL_N_UPPER);
    return withPlaceholders
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replaceAll(PL_N, "ñ")
        .replaceAll(PL_N_UPPER, "Ñ");
}
/**
 * Pide una explicación breve en español a Ollama (no streaming).
 * Si falla la red o el servicio, devuelve un mensaje por defecto.
 */
async function askOllama(codeSnippet, issue) {
    const promptText = 'Código (línea exacta): "' +
        codeSnippet +
        '". Problema detectado: ' +
        issue +
        ". Da la solución directa en menos de 15 palabras empezando por la acción a tomar (Ej: Usa let o const en vez de var). No repitas el problema, solo dame la corrección exacta.";
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10_000);
    try {
        console.log("DEBUG SENTINEL - Prompt enviado:", promptText);
        const res = await fetch(OLLAMA_GENERATE_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
                model: OLLAMA_MODEL,
                prompt: promptText,
                stream: false,
            }),
        });
        if (!res.ok) {
            const errBody = await res.text();
            console.error("DEBUG SENTINEL - Error del servidor:", res.status, res.statusText);
            console.error("DEBUG SENTINEL - Cuerpo HTTP (error):", errBody);
            return stripAccentsForTts(OLLAMA_FALLBACK_MESSAGE);
        }
        const rawBody = await res.text();
        console.log("DEBUG SENTINEL - Respuesta cruda recibida");
        console.log(rawBody);
        let data;
        try {
            data = JSON.parse(rawBody);
        }
        catch (parseErr) {
            console.error("DEBUG SENTINEL - JSON inválido en respuesta:", parseErr);
            return stripAccentsForTts(OLLAMA_FALLBACK_MESSAGE);
        }
        const raw = typeof data.response === "string" ? data.response.trim() : "";
        let cleanResponse = raw
            .replace(/```[a-zA-Z]*\n?/g, "")
            .replace(/```/g, "")
            .replace(/`/g, "")
            .replace(/\*/g, "")
            .trim();
        const out = cleanResponse.length > 0 ? cleanResponse : OLLAMA_FALLBACK_MESSAGE;
        return stripAccentsForTts(out);
    }
    catch (error) {
        console.error("DEBUG SENTINEL - Error completo:", error);
        return stripAccentsForTts(OLLAMA_FALLBACK_MESSAGE);
    }
    finally {
        clearTimeout(timeoutId);
    }
}
//# sourceMappingURL=ai.js.map