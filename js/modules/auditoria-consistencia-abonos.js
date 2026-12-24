// =====================================================================
// 🧮 CONSISTENCIA ABONO ↔ CAJA (chequeo automático)
// ---------------------------------------------------------------------
// Cada abono a crédito deja DOS huellas que deben coincidir:
//   (1) el abono dentro de cuentasPorCobrar.abonos  (cuenta, monto, idOperacion)
//   (2) UN movimiento de ingreso en movimientosCaja  (referencia ABONO-<folio>)
// Este módulo compara ambos y detecta, por folio:
//   • duplicado      → más de un movimiento para el mismo abono
//   • cuenta-distinta→ el movimiento quedó en otra cuenta que la del abono
//   • monto-distinto → el movimiento no tiene el mismo importe que el abono
//   • sin-abono      → movimiento de caja que ya no corresponde a ningún abono
//   • sin-movimiento → abono sin movimiento de caja
// Corre solo (admin): al abrir el sistema (ya sincronizado), y al abrir Corte de Caja.
// Solo LEE; el botón "Eliminar sobrantes" borra únicamente lo SEGURO: movimientos
// que tienen otro movimiento correcto del mismo abono, o cuyo abono no existe;
// nunca el único movimiento de un abono, ni lo de las últimas 48 h, y antes de
// borrar vuelve a consultar el servidor (con confirmación y bitácora con copia).
// Ignora movimientos ya reversados por cancelación (reversadoCancelacion).
// No revisa cuentas MIG- (sus movimientos históricos no llevan idOperacion).
// =====================================================================
(function () {
    'use strict';

    const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
    const leer = (t) => { try { const v = StorageService.get(t, []); return Array.isArray(v) ? v : []; } catch (e) { return []; } };
    const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const dinero = (v) => '$' + num(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const vigente = (a) => a && !a.cancelado && !a.canceladoPorVenta && !a.canceladoPorApartado && !a.eliminadoAuditoria;
    const esAdmin = () => (typeof window.esAdmin === 'function') ? !!window.esAdmin() : false;
    const claveMov = (id) => String(id).replace(/\//g, '-').slice(0, 400);

    const TXT = {
        'duplicado': 'Movimiento duplicado',
        'cuenta-distinta': 'Cuenta distinta a la del abono',
        'monto-distinto': 'Monto distinto',
        'sin-abono': 'Caja sin abono',
        'sin-movimiento': 'Abono sin movimiento de caja'
    };
    // Solo estos tipos PUEDEN borrarse, y aun así solo cuando el hallazgo es "seguro" (ver verificar()).
    const BORRABLES = new Set(['duplicado', 'cuenta-distinta', 'sin-abono']);

    // Lo muy reciente se da por "pendiente de sincronizar": un equipo puede tener ya el movimiento de caja
    // pero todavía no el abono (o al revés). Esos hallazgos no avisan, no se borran y se revisan solos después.
    const VENTANA_RECIENTE_MS = 48 * 60 * 60 * 1000;
    const msDe = (v) => { const n = Number(String(v == null ? '' : v).split('.')[0]); return n > 1e12 && n < 4e12 ? n : 0; };
    const esReciente = (...ids) => ids.some((v) => { const ms = msDe(v); return ms > 0 && (Date.now() - ms) < VENTANA_RECIENTE_MS; });
    const idDe = (a) => String(a.idOperacion || a.idCuarentena || a.id || '');

    function verificar() {
        const cuentas = leer('cuentasPorCobrar');
        const movs = leer('movimientosCaja');
        const porRef = new Map();
        movs.forEach((m) => {
            const r = String(m.referencia || '');
            if (!r.startsWith('ABONO-')) return;
            if (!porRef.has(r)) porRef.set(r, []);
            porRef.get(r).push(m);
        });
        const hallazgos = [];
        // flags.seguro = se puede borrar sin perder dinero registrado; flags.conservarId = movimiento correcto que se queda.
        const agrega = (tipo, folio, m, ab, extra, flags) => {
            const f = flags || {};
            const reciente = esReciente(m && m.id, m && m.idOperacion, ab && (ab.idOperacion || ab.idCuarentena));
            hallazgos.push({
                tipo, folio, movId: m ? m.id : null,
                idOp: ab ? idDe(ab) : (m ? String(m.idOperacion || '') : ''),
                cuentaMov: m ? (m.etiquetaCuenta || m.cuenta) : '', cuentaAbono: ab ? (ab.etiquetaCuenta || ab.cuentaId) : '',
                montoMov: m ? num(m.monto) : null, montoAbono: ab ? num(ab.monto) : null, detalle: extra || '',
                reciente, seguro: !!f.seguro && !reciente, conservarId: f.conservarId != null ? f.conservarId : null
            });
        };

        cuentas.forEach((c) => {
            const folio = String(c.folio || '');
            if (!folio || folio.toUpperCase().startsWith('MIG-')) return;
            const delFolio = (porRef.get(`ABONO-${folio}`) || []).filter((m) => String(m.tipo || '').toLowerCase() === 'ingreso' && m.idOperacion && !m.reversadoCancelacion);
            const todos = c.abonos || [];
            const usados = new Set();
            const conCorrecto = new Map(); // idOperacion -> id del movimiento que SÍ está bien
            todos.filter(vigente).forEach((ab) => {
                const idOp = idDe(ab);
                if (!idOp) return;
                const cuentaAb = String(ab.cuentaId || ab.medioPago || 'efectivo');
                const cand = delFolio.filter((m) => String(m.idOperacion) === idOp);
                if (!cand.length) { agrega('sin-movimiento', folio, null, ab); return; }
                const buenos = cand.filter((m) => String(m.cuenta) === cuentaAb && Math.abs(num(m.monto) - num(ab.monto)) < 0.01);
                const conservar = buenos.find((m) => m.folio) || buenos[0];
                if (conservar) {
                    usados.add(conservar.id);
                    conCorrecto.set(idOp, conservar.id);
                } else {
                    // Ninguno coincide del todo: se conserva el de misma cuenta (si hay) para señalar monto, y el resto cuenta como sobrante.
                    const mismaCuenta = cand.find((m) => String(m.cuenta) === cuentaAb);
                    if (mismaCuenta) { usados.add(mismaCuenta.id); agrega('monto-distinto', folio, mismaCuenta, ab); }
                }
            });
            delFolio.forEach((m) => {
                if (usados.has(m.id)) return;
                const idOp = String(m.idOperacion);
                const abVigente = todos.filter(vigente).find((a) => idDe(a) === idOp);
                const abCualquiera = abVigente || todos.find((a) => idDe(a) === idOp);
                if (!abCualquiera) {
                    agrega('sin-abono', folio, m, null, 'El abono ya no existe en la cuenta', { seguro: true });
                } else if (!abVigente) {
                    // El abono está cancelado/eliminado: este movimiento es dinero que sí entró; se revisa a mano.
                    agrega('sin-abono', folio, m, abCualquiera, 'El abono está cancelado o eliminado: este movimiento es dinero recibido, revísalo a mano');
                } else {
                    const correcto = conCorrecto.get(idOp);
                    const cuentaDistinta = String(m.cuenta) !== String(abVigente.cuentaId || abVigente.medioPago || 'efectivo') && Math.abs(num(m.monto) - num(abVigente.monto)) < 0.01;
                    const tipo = cuentaDistinta ? 'cuenta-distinta' : 'duplicado';
                    if (correcto === undefined) {
                        // Es el ÚNICO movimiento de ese abono: borrarlo dejaría el abono sin caja.
                        agrega(tipo, folio, m, abVigente, 'Es el único movimiento de este abono: NO se elimina. Revisa la cuenta o el monto a mano');
                    } else {
                        agrega(tipo, folio, m, abVigente, cuentaDistinta ? 'Mismo abono, registrado en otra cuenta' : 'Segundo movimiento para el mismo abono', { seguro: true, conservarId: correcto });
                    }
                }
            });
        });
        return hallazgos;
    }

    async function borrarMovimientos(ids) {
        const set = new Set(ids.map(String));
        const movs = leer('movimientosCaja');
        StorageService.set('movimientosCaja', movs.filter((m) => !set.has(String(m.id))));
        if (window._firebaseActivo && window._db) {
            const col = window._db.collection('posData').doc('movimientosCaja').collection('registros');
            await Promise.all(ids.map((id) => col.doc(claveMov(id)).delete().catch((e) => console.warn('No se pudo borrar en Firestore:', id, e))));
        }
    }

    function cerrar() { document.querySelector('[data-modal="auditoria-consistencia-abonos"]')?.remove(); }

    window.abrirAuditoriaConsistenciaAbonos = function () {
        const h = verificar();
        cerrar();
        const borrables = h.filter((x) => BORRABLES.has(x.tipo) && x.seguro);
        const filas = h.length ? h.map((x) => `
            <tr>
                <td style="padding:8px;font-weight:bold;">${esc(x.folio)}</td>
                <td style="padding:8px;">${esc(TXT[x.tipo])}</td>
                <td style="padding:8px;">${esc(x.cuentaMov || '—')}${x.cuentaAbono && x.cuentaAbono !== x.cuentaMov ? ` <span style="color:#64748b">(abono: ${esc(x.cuentaAbono)})</span>` : ''}</td>
                <td style="padding:8px;text-align:right;">${x.montoMov != null ? dinero(x.montoMov) : '—'}${x.montoAbono != null && x.montoAbono !== x.montoMov ? ` <span style="color:#64748b">(abono: ${dinero(x.montoAbono)})</span>` : ''}</td>
                <td style="padding:8px;color:#64748b;">${esc(x.detalle)}${x.reciente ? `<div style="color:#b45309;font-size:12px;margin-top:2px;">🕒 Reciente (menos de 48 h): puede ser sincronización pendiente. Se vuelve a revisar solo; no se borra.</div>` : ''}${x.tipo === 'sin-movimiento' && x.idOp ? `<button data-folio="${esc(x.folio)}" data-idop="${esc(x.idOp)}" onclick="_consistenciaAbonosRestaurar(this.dataset.folio, this.dataset.idop)" style="border:none;background:#0f766e;color:#fff;border-radius:8px;padding:6px 10px;cursor:pointer;font-weight:bold;white-space:nowrap;">↩️ Restaurar en caja</button>` : ''}</td>
            </tr>`).join('')
            : `<tr><td colspan="5" style="padding:24px;text-align:center;color:#166534;font-weight:bold;">✅ Todos los abonos cuadran con caja</td></tr>`;
        document.body.insertAdjacentHTML('beforeend', `
        <div data-modal="auditoria-consistencia-abonos" style="position:fixed;inset:0;background:rgba(15,23,42,0.75);z-index:9999;display:flex;justify-content:center;align-items:flex-start;overflow:auto;padding:20px;">
            <div style="background:#fff;border-radius:14px;max-width:1000px;width:100%;padding:20px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
                    <h2 style="margin:0;">🧮 Consistencia abono ↔ caja</h2>
                    <button onclick="document.querySelector('[data-modal=&quot;auditoria-consistencia-abonos&quot;]').remove()" style="border:none;background:#f1f5f9;border-radius:8px;padding:8px 14px;cursor:pointer;font-weight:bold;">✕ Cerrar</button>
                </div>
                <div style="overflow:auto;"><table style="width:100%;border-collapse:collapse;font-size:14px;">
                    <thead><tr style="background:#f1f5f9;text-align:left;"><th style="padding:8px;">Folio</th><th style="padding:8px;">Problema</th><th style="padding:8px;">Cuenta (caja)</th><th style="padding:8px;text-align:right;">Monto (caja)</th><th style="padding:8px;">Detalle</th></tr></thead>
                    <tbody>${filas}</tbody></table></div>
                ${borrables.length ? `<div style="margin-top:14px;text-align:right;"><button onclick="_consistenciaAbonosLimpiar()" style="border:none;background:#dc2626;color:#fff;border-radius:8px;padding:10px 16px;cursor:pointer;font-weight:bold;">🗑️ Eliminar ${borrables.length} movimiento(s) sobrante(s)</button></div>` : ''}
            </div>
        </div>`);
    };

    // Antes de borrar, se vuelve a leer del SERVIDOR (no de la copia local): si el abono sí existe allá,
    // o el movimiento correcto no está, no se borra nada. 1 lectura por cuenta y por movimiento a conservar.
    async function verificarEnServidor(items) {
        if (typeof StorageService.transaccionRegistros !== 'function') return { ok: false, motivo: 'No se pudo verificar contra el servidor.' };
        const folios = [...new Set(items.map((x) => x.folio))];
        const conservar = [...new Set(items.filter((x) => x.conservarId != null).map((x) => String(x.conservarId)))];
        const lecturas = [...folios.map((f) => ({ tabla: 'cuentasPorCobrar', clave: f })), ...conservar.map((i) => ({ tabla: 'movimientosCaja', clave: i }))];
        let frescos = null;
        try { await StorageService.transaccionRegistros(lecturas, (f) => { frescos = f; return null; }); }
        catch (e) { return { ok: false, motivo: 'No se pudo consultar el servidor (¿sin conexión?).' }; }
        if (!frescos) return { ok: false, motivo: 'No se pudo consultar el servidor.' };
        for (const x of items) {
            const c = frescos[`cuentasPorCobrar:${x.folio}`];
            if (!c) return { ok: false, motivo: `No se encontró la cuenta ${x.folio} en el servidor.` };
            const abonos = c.abonos || [];
            if (x.tipo === 'sin-abono') {
                if (abonos.some((a) => idDe(a) === x.idOp)) return { ok: false, motivo: `El abono de ${x.folio} SÍ existe en el servidor: tu equipo no lo tenía sincronizado. No se borró nada.` };
            } else {
                if (!abonos.filter(vigente).some((a) => idDe(a) === x.idOp)) return { ok: false, motivo: `El abono de ${x.folio} ya no está vigente en el servidor. No se borró nada.` };
                if (!frescos[`movimientosCaja:${x.conservarId}`]) return { ok: false, motivo: `El movimiento correcto del abono de ${x.folio} no está en el servidor. No se borró nada.` };
            }
        }
        return { ok: true };
    }

    window._consistenciaAbonosLimpiar = async function () {
        if (!esAdmin()) return alert('Solo administradores.');
        const borrables = verificar().filter((x) => BORRABLES.has(x.tipo) && x.seguro && x.movId != null);
        if (!borrables.length) return alert('No hay movimientos que se puedan eliminar con seguridad.');
        if (!confirm(`Se eliminarán ${borrables.length} movimiento(s) de caja sobrantes (duplicados, de cuenta equivocada o sin abono).\n\nSolo se borran los que tienen otro movimiento correcto del mismo abono, o cuyo abono no existe. Antes de borrar se consulta el servidor.\n\nEsta limpieza NO modifica los saldos de las cuentas: revísalos después en Mis Cuentas.\n\n¿Continuar?`)) return;
        const v = await verificarEnServidor(borrables);
        if (!v.ok) { alert(`⚠️ ${v.motivo}`); return; }
        const copias = borrables.map((x) => leer('movimientosCaja').find((m) => String(m.id) === String(x.movId))).filter(Boolean);
        await borrarMovimientos(borrables.map((x) => x.movId));
        if (window.AuditService?.log) {
            // Se guarda la copia completa de cada movimiento eliminado para poder recuperarlo si hiciera falta.
            window.AuditService.log({ accion: 'LIMPIEZA_CONSISTENCIA_ABONOS', modulo: 'Auditoría', entidad: 'MovimientoCaja', entidadId: 'varios', detalle: `Eliminados ${borrables.length} movimientos de abono sobrantes`, severidad: 'riesgo', datos: { borrables, movimientosEliminados: copias } });
        }
        alert('Listo. Esta limpieza no cambia los saldos: revísalos en Mis Cuentas.');
        window.abrirAuditoriaConsistenciaAbonos();
    };

    // ── Restaurar el ingreso de un abono que perdió su movimiento de caja ──
    // Usa la MISMA función que un abono normal (_ingresarCuenta): deja el movimiento
    // (referencia ABONO-<folio>, mismo idOperacion y fecha del abono) y suma el monto al saldo
    // de la cuenta. Revisa de nuevo que de verdad falte el movimiento antes de escribir.
    function saldoDe(cuentaId) {
        const id = String(cuentaId);
        const c = leer('cuentasEfectivo').find((x) => String(x.id) === id) || leer('cuentas-bancarias').find((x) => String(x.id) === id || String(x.banco) === id);
        return c ? num(c.saldo) : null;
    }
    let restaurando = false;
    window._consistenciaAbonosRestaurar = function (folio, idOp) {
        if (restaurando) return;
        if (!esAdmin()) return alert('Solo administradores.');
        if (typeof window._ingresarCuenta !== 'function') return alert('El módulo de caja no está disponible. No se registró nada.');
        const c = leer('cuentasPorCobrar').find((x) => String(x.folio) === String(folio));
        const ab = c && (c.abonos || []).filter(vigente).find((a) => String(a.idOperacion || a.idCuarentena || a.id || '') === String(idOp));
        if (!ab) return alert('Ese abono ya no existe o está cancelado en la cuenta. No se registró nada.');
        const yaTiene = leer('movimientosCaja').some((m) => String(m.referencia || '') === `ABONO-${folio}` && String(m.tipo || '').toLowerCase() === 'ingreso' && !m.reversadoCancelacion && String(m.idOperacion) === String(idOp));
        if (yaTiene) return alert('Ese abono ya tiene su movimiento en caja. No se registró nada.');
        const cuentaId = String(ab.cuentaId || ab.medioPago || 'efectivo');
        const monto = num(ab.monto);
        if (!(monto > 0)) return alert('El abono no tiene un monto válido. No se registró nada.');
        const cliente = c.nombre || c.clienteNombre || '';
        const etiqueta = ab.etiquetaCuenta || cuentaId;
        const fecha = ab.fechaAbonoIso || ab.fecha;
        const saldo = saldoDe(cuentaId);
        const lineaSaldo = saldo !== null ? `\nSaldo actual de la cuenta: ${dinero(saldo)} → quedará en ${dinero(saldo + monto)}` : '';
        if (!confirm(`Se registrará en caja el ingreso de este abono:\n\nFolio: ${folio}\nCliente: ${cliente}\nMonto: ${dinero(monto)}\nCuenta: ${etiqueta}\nFecha del abono: ${String(fecha).slice(0, 10)}${lineaSaldo}\n\nEsto SUMA ${dinero(monto)} al saldo de la cuenta y deja el movimiento en caja y corte. Hazlo solo si ese dinero sí se recibió y el saldo todavía no lo incluye.\n\n¿Continuar?`)) return;
        restaurando = true;
        try {
            const idOperacion = String(Number(idOp)) === String(idOp) ? Number(idOp) : idOp;
            const ok = window._ingresarCuenta({
                monto, cuentaId, etiqueta,
                concepto: `Abono a ${cliente} - ${folio}`,
                referencia: `ABONO-${folio}`,
                fecha, idOperacion,
                grupoConciliacion: ab.grupoConciliacion || '',
                referenciaBancaria: ab.referenciaBancaria || '',
                foliosGrupo: ab.grupoConciliacion ? [folio] : []
            });
            if (!ok) return alert('No se pudo registrar el ingreso en caja (revisa que la cuenta exista). No se guardó nada.');
            if (window.AuditService?.log) {
                window.AuditService.log({ accion: 'RESTAURAR_MOVIMIENTO_ABONO', modulo: 'Auditoría', entidad: 'MovimientoCaja', entidadId: folio, detalle: `Se restauró el ingreso de ${dinero(monto)} del abono ${idOp} (${etiqueta}).`, monto, severidad: 'riesgo', datos: { folio, idOperacion: String(idOp), cuentaId, saldoAntes: saldo, saldoDespues: saldo !== null ? saldo + monto : null } });
            }
            alert(`✅ Ingreso de ${dinero(monto)} restaurado en ${etiqueta}.`);
            window.abrirAuditoriaConsistenciaAbonos();
        } finally { restaurando = false; }
    };

    // ── Aviso automático (solo admin, sin bloquear nada) ─────────────
    let ultimoAviso = 0;
    function avisar(origen) {
        try {
            if (!esAdmin()) return;
            if (Date.now() - ultimoAviso < 10 * 60 * 1000) return;
            const h = verificar().filter((x) => !x.reciente); // lo reciente puede ser sincronización pendiente
            if (!h.length) return;
            ultimoAviso = Date.now();
            document.getElementById('aviso-consistencia-abonos')?.remove();
            const d = document.createElement('div');
            d.id = 'aviso-consistencia-abonos';
            d.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:9998;background:#fff7ed;border:2px solid #f97316;border-radius:12px;padding:12px 14px;max-width:320px;box-shadow:0 6px 20px rgba(0,0,0,.2);font-size:14px;';
            d.innerHTML = `<b>⚠️ ${h.length} abono(s) no cuadran con caja</b><div style="margin:6px 0;color:#475569;">${esc(origen)}: revisa antes de hacer el corte.</div>
                <button onclick="this.parentNode.remove();abrirAuditoriaConsistenciaAbonos()" style="border:none;background:#f97316;color:#fff;border-radius:8px;padding:6px 12px;cursor:pointer;font-weight:bold;">Revisar</button>
                <button onclick="this.parentNode.remove()" style="border:none;background:#f1f5f9;border-radius:8px;padding:6px 12px;cursor:pointer;margin-left:6px;">Luego</button>`;
            document.body.appendChild(d);
        } catch (e) { console.warn('Chequeo de consistencia falló:', e); }
    }

    // Solo avisa cuando la sincronización inicial ya terminó (window._syncInicialListo); si no, reintenta.
    function intentarAviso(origen, n) {
        if (window._syncInicialListo === false && (n || 0) < 8) return setTimeout(() => intentarAviso(origen, (n || 0) + 1), 15000);
        avisar(origen);
    }

    // Al abrir el sistema (damos tiempo a que termine la sincronización inicial).
    setTimeout(() => intentarAviso('Al iniciar', 0), 20000);
    // Al abrir Corte de Caja.
    const _t = setInterval(() => {
        if (typeof window.renderCorteCaja === 'function' && !window.renderCorteCaja._consistenciaWrap) {
            const orig = window.renderCorteCaja;
            window.renderCorteCaja = function () {
                const r = orig.apply(this, arguments);
                setTimeout(() => intentarAviso('Corte de caja', 0), 300);
                return r;
            };
            window.renderCorteCaja._consistenciaWrap = true;
            clearInterval(_t);
        }
    }, 1000);
    setTimeout(() => clearInterval(_t), 60000);

    window._verificarConsistenciaAbonos = verificar;
})();
