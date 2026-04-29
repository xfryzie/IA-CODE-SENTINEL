/**
 * Guion Sabina para alertas Amarillas (solo texto de explicación; nunca incluir `solucion` / código).
 */
export function sabinaWarningTtsScript(explicacion: string): string {
  const t = String(explicacion).replace(/\s+/g, " ").trim();
  return `Alerta detectada: ${t}. Sugerencia lista en el panel.`;
}
