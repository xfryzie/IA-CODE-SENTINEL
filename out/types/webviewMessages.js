"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.extensionSeverityToUi = extensionSeverityToUi;
/** Convierte la severidad del protocolo al `Severity` del UI. */
function extensionSeverityToUi(severity) {
    switch (severity) {
        case "error":
            return "critical";
        case "Advertencia":
            return "warning";
        case "Correcto":
            return "success";
        default:
            return "info";
    }
}
//# sourceMappingURL=webviewMessages.js.map