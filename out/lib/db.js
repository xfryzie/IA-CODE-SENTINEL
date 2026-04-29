"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveAllAiAlertsForFile = exports.DEFAULT_SENTINEL_USER_ID = void 0;
exports.archivoAfectadoParaHistorial = archivoAfectadoParaHistorial;
exports.getResolvedSentinelDbPath = getResolvedSentinelDbPath;
exports.ensureSentinelUserAndConfig = ensureSentinelUserAndConfig;
exports.validarLogin = validarLogin;
exports.registrarUsuario = registrarUsuario;
exports.getUserProfile = getUserProfile;
exports.getVoiceToneSetting = getVoiceToneSetting;
exports.updateVoiceConfig = updateVoiceConfig;
exports.clearHistory = clearHistory;
exports.forgetHistoryInsertFingerprint = forgetHistoryInsertFingerprint;
exports.tutorJsonToHistorialFields = tutorJsonToHistorialFields;
exports.logAlertToHistory = logAlertToHistory;
exports.getHistory = getHistory;
exports.markHistoryAsResolvedById = markHistoryAsResolvedById;
exports.markHistoryResueltoForTutorSuggestion = markHistoryResueltoForTutorSuggestion;
exports.markAlertAsResolved = markAlertAsResolved;
const sqlite3_1 = __importDefault(require("sqlite3"));
const path_1 = __importDefault(require("path"));
/**
 * Clave de `archivo_afectado` en Historial_Sugerencias: misma lógica para INSERT, UPDATE y limpieza.
 * Documentos `file` → `fsPath` absoluto; otros esquemas (p. ej. `untitled:`) → `uri.toString()`.
 */
function archivoAfectadoParaHistorial(doc) {
    return doc.uri.scheme === "file" ? doc.uri.fsPath : doc.uri.toString();
}
// Activar el modo detallado (verbose) es excelente para ver los errores de SQL en la terminal
const sqlite = sqlite3_1.default.verbose();
// __dirname apunta a la carpeta del JS compilado (p. ej. out/lib)
// Subimos dos niveles para llegar a la raíz del proyecto donde está sentinel.db
const dbPath = path_1.default.join(__dirname, '..', '..', 'sentinel.db');
console.log('📂 [SENTINEL] Ruta absoluta de la base de datos (dbPath):', path_1.default.resolve(dbPath));
function getResolvedSentinelDbPath() {
    return path_1.default.resolve(dbPath);
}
// Inicializar la conexión
const db = new sqlite.Database(dbPath, (err) => {
    if (err) {
        console.error('Error fatal: No se pudo conectar a la base de datos AI-Code Sentinel.', err.message);
    }
    else {
        console.log('✅ Conexión exitosa a la base de datos Local-First.');
        // Opcional: Activar las llaves foráneas (Foreign Keys) en SQLite
        db.run('PRAGMA foreign_keys = ON;');
    }
});
function dbRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, (err) => {
            if (err) {
                reject(err);
            }
            else {
                resolve();
            }
        });
    });
}
function dbGet(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => {
            if (err) {
                reject(err);
            }
            else {
                resolve(row);
            }
        });
    });
}
let sentinelBootReady;
/**
 * Crea tablas `Usuario` y `Configuracion` si no existen e inserta usuario por defecto «Brandon» si la tabla está vacía.
 */
exports.DEFAULT_SENTINEL_USER_ID = 1;
async function ensureSentinelUserAndConfig() {
    if (!sentinelBootReady) {
        sentinelBootReady = (async () => {
            await dbRun(`CREATE TABLE IF NOT EXISTS Usuario (
          id_usuario INTEGER PRIMARY KEY,
          nombre_perfil TEXT NOT NULL
        )`);
            await dbRun(`CREATE TABLE IF NOT EXISTS Configuracion (
          id_usuario INTEGER NOT NULL PRIMARY KEY,
          tono_voz TEXT NOT NULL DEFAULT 'neutral'
        )`);
            const u = await dbGet("SELECT COUNT(*) AS c FROM Usuario");
            if ((u?.c ?? 0) === 0) {
                await dbRun("INSERT INTO Usuario (id_usuario, nombre_perfil) VALUES (1, 'Brandon')");
            }
            const cfgForOne = await dbGet("SELECT COUNT(*) AS c FROM Configuracion WHERE id_usuario = 1");
            if ((cfgForOne?.c ?? 0) === 0) {
                await dbRun("INSERT INTO Configuracion (id_usuario, tono_voz) VALUES (1, 'neutral')");
            }
        })();
    }
    await sentinelBootReady;
}
async function validarLogin(nombre_perfil, pin) {
    await ensureSentinelUserAndConfig();
    const nombre = nombre_perfil.trim();
    const row = await dbGet("SELECT * FROM Usuario WHERE nombre_perfil = ? AND pin_seguridad = ?", [nombre, pin]);
    return row ?? null;
}
async function registrarUsuario(nombre_perfil, pin) {
    await ensureSentinelUserAndConfig();
    const nombre = nombre_perfil.trim();
    if (!nombre) {
        return { ok: false, error: "El nombre de perfil es obligatorio." };
    }
    const dup = await dbGet("SELECT id_usuario FROM Usuario WHERE nombre_perfil = ?", [nombre]);
    if (dup) {
        return { ok: false, error: "El nombre de perfil ya está en uso" };
    }
    try {
        await dbRun("BEGIN IMMEDIATE");
        try {
            const userId = await new Promise((resolve, reject) => {
                db.run("INSERT INTO Usuario (nombre_perfil, pin_seguridad) VALUES (?, ?)", [nombre, pin], function (err) {
                    if (err) {
                        reject(err);
                        return;
                    }
                    resolve(this.lastID);
                });
            });
            if (!Number.isFinite(userId) || userId < 1) {
                throw new Error("No se pudo obtener el identificador del nuevo usuario.");
            }
            await dbRun("INSERT INTO Configuracion (id_usuario, tono_voz) VALUES (?, 'neutral')", [userId]);
            await dbRun("COMMIT");
            return { ok: true, userId };
        }
        catch (inner) {
            await dbRun("ROLLBACK").catch(() => { });
            throw inner;
        }
    }
    catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { ok: false, error: msg };
    }
}
async function getUserProfile(id_usuario) {
    await ensureSentinelUserAndConfig();
    return dbGet("SELECT nombre_perfil FROM Usuario WHERE id_usuario = ?", [
        id_usuario,
    ]);
}
async function getVoiceToneSetting(id_usuario) {
    await ensureSentinelUserAndConfig();
    const row = await dbGet("SELECT * FROM Configuracion WHERE id_usuario = ?", [id_usuario]);
    return row?.tono_voz === "off" ? "off" : "neutral";
}
async function updateVoiceConfig(enabled, id_usuario) {
    await ensureSentinelUserAndConfig();
    const v = enabled ? "neutral" : "off";
    await new Promise((resolve, reject) => {
        db.run("UPDATE Configuracion SET tono_voz = ? WHERE id_usuario = ?", [v, id_usuario], function (err) {
            if (err) {
                reject(err);
                return;
            }
            if (this.changes === 0) {
                db.run("INSERT INTO Configuracion (id_usuario, tono_voz) VALUES (?, ?)", [id_usuario, v], (e2) => {
                    if (e2) {
                        reject(e2);
                    }
                    else {
                        resolve();
                    }
                });
            }
            else {
                resolve();
            }
        });
    });
}
/** Solo filas del usuario indicado; nunca borrar toda la tabla sin `WHERE`. */
const SQL_DELETE_HISTORIAL_BY_USER = "DELETE FROM Historial_Sugerencias WHERE id_usuario = ?";
/**
 * Elimina el historial de sugerencias de **un** usuario.
 * @param id_usuario Identificador numérico del usuario (debe ser finito y ≥ 1).
 */
function clearHistory(id_usuario) {
    if (typeof id_usuario !== "number" || !Number.isFinite(id_usuario) || id_usuario < 1) {
        return Promise.reject(new TypeError(`clearHistory(id_usuario): id inválido (${String(id_usuario)}); se requiere un entero ≥ 1`));
    }
    return new Promise((resolve, reject) => {
        void ensureHistorialSchemaFull()
            .then(() => {
            db.serialize(() => {
                db.run(SQL_DELETE_HISTORIAL_BY_USER, [id_usuario], function (err) {
                    if (err) {
                        console.error("[SENTINEL DB] Error al limpiar historial:", err);
                        reject(err);
                        return;
                    }
                    console.log("[SENTINEL DB] Historial borrado para id_usuario =", id_usuario, "| filas eliminadas:", this.changes);
                    resolve();
                });
            });
        })
            .catch((err) => {
            console.error("[SENTINEL DB] Error preparando clearHistory:", err);
            reject(err);
        });
    });
}
let historialSchemaReady;
/**
 * Asegura la columna `fecha_hora` (orden del historial). Idempotente.
 */
function ensureHistorialFechaHoraColumn() {
    if (!historialSchemaReady) {
        historialSchemaReady = new Promise((resolve, reject) => {
            db.all("PRAGMA table_info(Historial_Sugerencias)", [], (pragmaErr, rows) => {
                if (pragmaErr) {
                    reject(pragmaErr);
                    return;
                }
                if (rows.length === 0) {
                    db.run(`CREATE TABLE IF NOT EXISTS Historial_Sugerencias (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              id_usuario INTEGER NOT NULL,
              archivo_afectado TEXT NOT NULL,
              severidad TEXT NOT NULL,
              explicacion TEXT NOT NULL,
              solution TEXT,
              estado TEXT NOT NULL,
              fecha_hora TEXT,
              resuelto INTEGER NOT NULL DEFAULT 0
            )`, (createErr) => {
                        if (createErr) {
                            console.error("[SENTINEL DB] ensureHistorial: CREATE falló:", createErr.message);
                            reject(createErr);
                        }
                        else {
                            console.log("[SENTINEL DB] ensureHistorial: tabla Historial_Sugerencias creada");
                            resolve();
                        }
                    });
                    return;
                }
                const hasFecha = rows.some((r) => r.name === "fecha_hora");
                if (hasFecha) {
                    resolve();
                    return;
                }
                db.run("ALTER TABLE Historial_Sugerencias ADD COLUMN fecha_hora TEXT", (alterErr) => {
                    if (alterErr) {
                        reject(alterErr);
                        return;
                    }
                    db.run("UPDATE Historial_Sugerencias SET fecha_hora = datetime('now') WHERE fecha_hora IS NULL", (upErr) => {
                        if (upErr) {
                            reject(upErr);
                        }
                        else {
                            resolve();
                        }
                    });
                });
            });
        });
    }
    return historialSchemaReady;
}
let historialResueltoColumnReady;
/**
 * Migra `Historial_Sugerencias`: columna `resuelto` (0/1). Idempotente.
 */
function ensureHistorialResueltoColumn() {
    if (!historialResueltoColumnReady) {
        historialResueltoColumnReady = new Promise((resolve, reject) => {
            db.all("PRAGMA table_info(Historial_Sugerencias)", [], (pragmaErr, rows) => {
                if (pragmaErr) {
                    reject(pragmaErr);
                    return;
                }
                if (rows.length === 0) {
                    resolve();
                    return;
                }
                const hasResuelto = rows.some((r) => r.name === "resuelto");
                if (hasResuelto) {
                    resolve();
                    return;
                }
                db.run("ALTER TABLE Historial_Sugerencias ADD COLUMN resuelto INTEGER NOT NULL DEFAULT 0", (alterErr) => {
                    if (alterErr) {
                        reject(alterErr);
                        return;
                    }
                    console.log("[SENTINEL DB] ensureHistorial: columna resuelto añadida");
                    db.run("UPDATE Historial_Sugerencias SET resuelto = 1 WHERE estado = 'resuelto'", (upErr) => {
                        if (upErr) {
                            reject(upErr);
                        }
                        else {
                            resolve();
                        }
                    });
                });
            });
        });
    }
    return historialResueltoColumnReady;
}
/** Garantiza orden de migración: fecha_hora y luego resuelto. */
async function ensureHistorialSchemaFull() {
    await ensureHistorialFechaHoraColumn();
    await ensureHistorialResueltoColumn();
    await purgeHistorialRowsWithSeveridadCorrecto();
}
/** Elimina filas corruptas donde la celebración se guardó como severidad (no debía insertarse). Idempotente. */
async function purgeHistorialRowsWithSeveridadCorrecto() {
    await new Promise((resolve, reject) => {
        db.run("DELETE FROM Historial_Sugerencias WHERE severidad = 'Correcto'", (err) => {
            if (err) {
                reject(err);
                return;
            }
            resolve();
        });
    });
}
/**
 * Dedup en memoria (misma sesión del proceso): evita ráfagas de INSERT idénticos por eventos VS Code.
 * Clave: usuario + archivo + severidad + explicación.
 */
const loggedHistoryFingerprints = new Set();
function historyFingerprint(id_usuario, archivoAfectado, severidad, explicacion) {
    return `${id_usuario}\0${archivoAfectado}\0${severidad}\0${explicacion}`;
}
/** Llamar cuando una fila pasa a resuelta para permitir un nuevo INSERT si el error reaparece. */
function forgetHistoryInsertFingerprint(id_usuario, archivoAfectado, explicacion, severidad) {
    loggedHistoryFingerprints.delete(historyFingerprint(id_usuario, archivoAfectado, severidad, explicacion.trim()));
}
/** Tras resolver todas las Amarillas de un archivo, limpia huellas en memoria para ese prefijo. */
function forgetAmarillaFingerprintsForArchivo(id_usuario, archivoAfectado) {
    const prefix = `${id_usuario}\0${archivoAfectado}\0Amarilla\0`;
    for (const k of [...loggedHistoryFingerprints]) {
        if (k.startsWith(prefix)) {
            loggedHistoryFingerprints.delete(k);
        }
    }
}
/**
 * Mapea el objeto JSON devuelto por el tutor (`explicacion` + `solucion`) a los campos persistidos en SQLite.
 * La columna `solution` guarda el fragmento de código (`solucion` del JSON).
 */
function tutorJsonToHistorialFields(parsed) {
    if (!parsed || typeof parsed !== "object" || parsed === null) {
        return null;
    }
    const o = parsed;
    const explicacion = o.explicacion;
    const solucion = o.solucion;
    if (typeof explicacion !== "string" || typeof solucion !== "string") {
        return null;
    }
    return { explicacion: explicacion.trim(), solucion: solucion.trim() };
}
/**
 * Inserta una alerta en el historial del usuario indicado (mismo `id_usuario` que en `globalState`).
 * @param id_usuario Primer parámetro: identificador de sesión / usuario.
 * @param explicacion Texto natural (columna `explicacion`); para IA suele venir de la llave JSON homónima.
 * @param solution Fragmento de código o cadena vacía (columna `solution`); para IA, la llave JSON `solucion`.
 */
async function logAlertToHistory(id_usuario, archivoAfectado, severidad, explicacion, solution) {
    if (typeof id_usuario !== "number" || !Number.isFinite(id_usuario) || id_usuario < 1) {
        throw new TypeError(`logAlertToHistory: id_usuario inválido (${String(id_usuario)})`);
    }
    const sevTrim = String(severidad ?? "").trim();
    if (sevTrim.toLowerCase() === "correcto") {
        return;
    }
    await ensureSentinelUserAndConfig();
    await ensureHistorialSchemaFull();
    const fp = historyFingerprint(id_usuario, archivoAfectado, sevTrim, explicacion.trim());
    if (loggedHistoryFingerprints.has(fp)) {
        return;
    }
    const dup = await dbGet(`SELECT COUNT(*) AS c FROM Historial_Sugerencias
     WHERE id_usuario = ? AND archivo_afectado = ? AND explicacion = ? AND estado = 'activo'`, [id_usuario, archivoAfectado, explicacion]);
    if ((dup?.c ?? 0) > 0) {
        loggedHistoryFingerprints.add(fp);
        return;
    }
    loggedHistoryFingerprints.add(fp);
    const sql = "INSERT INTO Historial_Sugerencias (id_usuario, archivo_afectado, severidad, explicacion, solution, estado, fecha_hora) VALUES (?, ?, ?, ?, ?, 'activo', datetime('now'))";
    try {
        await new Promise((resolve, reject) => {
            db.run(sql, [id_usuario, archivoAfectado, sevTrim, explicacion, solution || ""], (err) => {
                if (err) {
                    reject(err);
                }
                else {
                    resolve();
                }
            });
        });
    }
    catch (e) {
        loggedHistoryFingerprints.delete(fp);
        throw e;
    }
}
/**
 * Últimos 50 registros de historial del usuario, más recientes primero.
 */
async function getHistory(id_usuario) {
    await ensureHistorialSchemaFull();
    const sql = `
    SELECT rowid AS id, id_usuario, archivo_afectado, severidad, explicacion, solution, estado, fecha_hora, resuelto
    FROM Historial_Sugerencias
    WHERE id_usuario = ?
    ORDER BY
      (CASE WHEN fecha_hora IS NULL OR trim(fecha_hora) = '' THEN 1 ELSE 0 END) ASC,
      fecha_hora DESC,
      rowid DESC
    LIMIT 50
  `;
    return new Promise((resolve, reject) => {
        db.all(sql, [id_usuario], (err, rows) => {
            if (err) {
                reject(err);
                return;
            }
            resolve(rows ?? []);
        });
    });
}
/**
 * Marca una fila del historial por `id` (PK) como resuelta (`resuelto = 1`).
 */
async function markHistoryAsResolvedById(idHistorial, id_usuario) {
    if (typeof idHistorial !== "number" || !Number.isFinite(idHistorial) || idHistorial < 1) {
        return Promise.reject(new TypeError("markHistoryAsResolvedById: id inválido"));
    }
    await ensureHistorialSchemaFull();
    const row = await dbGet("SELECT archivo_afectado, explicacion, severidad FROM Historial_Sugerencias WHERE id = ? AND id_usuario = ? LIMIT 1", [idHistorial, id_usuario]);
    if (!row) {
        return false;
    }
    const changed = await new Promise((resolve, reject) => {
        db.run("UPDATE Historial_Sugerencias SET resuelto = 1, estado = 'resuelto' WHERE id = ? AND id_usuario = ?", [idHistorial, id_usuario], function (err) {
            if (err) {
                reject(err);
            }
            else {
                resolve(this.changes);
            }
        });
    });
    if (changed > 0) {
        forgetHistoryInsertFingerprint(id_usuario, row.archivo_afectado, row.explicacion, row.severidad);
    }
    return changed > 0;
}
/**
 * Marca como resuelta la sugerencia del tutor que coincide con archivo + explicación (severidad Amarilla).
 */
async function markHistoryResueltoForTutorSuggestion(id_usuario, archivoAfectado, explicacion) {
    if (typeof id_usuario !== "number" || !Number.isFinite(id_usuario) || id_usuario < 1) {
        throw new TypeError("markHistoryResueltoForTutorSuggestion: id_usuario inválido");
    }
    await ensureHistorialSchemaFull();
    const sql = "UPDATE Historial_Sugerencias SET resuelto = 1, estado = 'resuelto' WHERE id_usuario = ? AND archivo_afectado = ? AND explicacion = ? AND severidad = 'Amarilla'";
    return new Promise((resolve, reject) => {
        db.run(sql, [id_usuario, archivoAfectado, explicacion.trim()], function (err) {
            if (err) {
                reject(err);
                return;
            }
            const ok = this.changes > 0;
            if (ok) {
                forgetHistoryInsertFingerprint(id_usuario, archivoAfectado, explicacion.trim(), "Amarilla");
            }
            resolve(ok);
        });
    });
}
async function markAlertAsResolved(archivoAfectado, explicacion, id_usuario) {
    await ensureHistorialSchemaFull();
    const row = await dbGet("SELECT severidad FROM Historial_Sugerencias WHERE id_usuario = ? AND archivo_afectado = ? AND explicacion = ? AND estado = 'activo' LIMIT 1", [id_usuario, archivoAfectado, explicacion]);
    if (!row) {
        return false;
    }
    await new Promise((resolve, reject) => {
        db.run("UPDATE Historial_Sugerencias SET estado = 'resuelto', resuelto = 1 WHERE id_usuario = ? AND archivo_afectado = ? AND explicacion = ? AND estado = 'activo'", [id_usuario, archivoAfectado, explicacion], (err) => {
            if (err) {
                reject(err);
            }
            else {
                resolve();
            }
        });
    });
    forgetHistoryInsertFingerprint(id_usuario, archivoAfectado, explicacion, row.severidad);
    return true;
}
const resolveAllAiAlertsForFile = (archivoAfectado, id_usuario) => {
    return new Promise((resolve, reject) => {
        void ensureHistorialSchemaFull()
            .then(() => {
            const sql = "UPDATE Historial_Sugerencias SET estado = 'resuelto', resuelto = 1 WHERE id_usuario = ? AND archivo_afectado = ? AND severidad = 'Amarilla' AND estado = 'activo'";
            db.run(sql, [id_usuario, archivoAfectado], function (err) {
                if (err) {
                    reject(err);
                    return;
                }
                if (this.changes > 0) {
                    forgetAmarillaFingerprintsForArchivo(id_usuario, archivoAfectado);
                }
                resolve(this.changes > 0);
            });
        })
            .catch(reject);
    });
};
exports.resolveAllAiAlertsForFile = resolveAllAiAlertsForFile;
exports.default = db;
//# sourceMappingURL=db.js.map