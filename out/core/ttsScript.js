"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sabinaWarningTtsScript = sabinaWarningTtsScript;
/**
 * Guion Sabina para alertas Amarillas (solo texto de explicación; nunca incluir `solucion` / código).
 */
function sabinaWarningTtsScript(explicacion) {
    const t = String(explicacion).replace(/\s+/g, " ").trim();
    return `Alerta detectada: ${t}. Sugerencia lista en el panel.`;
}
//# sourceMappingURL=ttsScript.js.map