// ================================================================
// 🔗 MÓDULO: FUSIONAR CUENTAS DE UN CLIENTE (CxC)
// Cuando a un cliente se le facturaron varias cosas por separado y
// quiere una sola cuenta: elige una cuenta PRINCIPAL y las demás se
// funden en ella con UN calendario de pagos nuevo.
//
// Qué hace (todo en UNA transacción atómica, lecturas frescas):
//  - Suma el saldo de pagarés (capital + interés) Pendiente/Parcial de
//    las cuentas elegidas (incluida la principal).
//  - Cancela esos pagarés (nota "Fusionado en ...") y genera en la
//    principal un calendario nuevo con el plazo/periodicidad elegidos.
//    NO recalcula intereses: solo reparte el saldo que ya se debía.
//  - Las cuentas absorbidas quedan con estado "Fusionada", saldo 0 y
//    la referencia a la principal. NO se borran: su venta, productos,
//    abonos, comisiones y garantías quedan intactos como historial.
//  - La principal guarda historialFusiones y articulosFusionados
//    (solo referencia; no duplica productos en reportes de ventas).
//  - La principal queda sin cupón / sin precio menor por pago anticipado
//    (condicionNegociada) porque esas políticas dependen de la venta
//    original y no aplican a una cuenta fusionada.
//
// Qué NO toca: movimientos de caja/bancos, cuenta.abonos, pagarés ya
// Pagados, moratorios (si una cuenta absorbida tiene moratorios
// pendientes se pide resolverlos primero).
//
// Solo Admin. Una sola escritura por registro afectado, sin listeners.
// ================================================================

function _fusionEsAdmin() {
    if (typeof esAdmin === 'function') return !!esAdmin();
    if (typeof _esAdmin === 'function') return !!_esAdmin();
    return false;
}

function _fusionEstadoNoActivo(c) {
    const e = String(c?.estado || '').toLowerCase();
    return e === 'saldado' || e === 'fusionada' || (typeof _cxcCuentaCancelada === 'function' && _cxcCuentaCancelada(c)) || c?.incobrable === true;
}

// Saldo de pagarés (sin moratorios) de un folio a partir de la copia local.
function _fusionSaldoPagares(folio) {
    const pend = StorageService.get('pagaresSistema', [])
        .filter(p => p.folio === folio && (p.estado === 'Pendiente' || p.estado === 'Parcial'));
    const saldo = pend.reduce((s, p) => s + Math.max(0, Number(p.monto || 0) - Number(p.montoAbonado || 0)), 0);
    return { pendientes: pend, saldo: Number(saldo.toFixed(2)) };
}

function _fusionClaveCliente(c) {
    if (c.clienteId !== undefined && c.clienteId !== null && c.clienteId !== '') return 'id:' + String(c.clienteId);
    return 'n:' + String(c.nombre || '').trim().toLowerCase();
}

// Cuentas activas con saldo, agrupadas por cliente.
function _fusionGruposClientes() {
    const grupos = {};
    StorageService.get('cuentasPorCobrar', [])
        .filter(c => c && !_fusionEstadoNoActivo(c))
        .forEach(c => {
            const { saldo } = _fusionSaldoPagares(c.folio);
            if (saldo <= 0.01) return;
            const k = _fusionClaveCliente(c);
            (grupos[k] = grupos[k] || { clave: k, nombre: _cxcNombreClienteVigente(c), cuentas: [] }).cuentas.push({ cuenta: c, saldo });
        });
    return Object.values(grupos);
}

window.abrirModalFusionarCuentas = function () {
    if (!_fusionEsAdmin()) {
        if (window.AuditService?.log) {
            window.AuditService.log({ accion: 'ACCESO_DENEGADO', modulo: 'Seguridad', entidad: 'Fusionar cuentas', detalle: 'Intento de abrir fusión de cuentas sin rol admin', severidad: 'alerta' });
        }
        return alert('⛔ ACCESO DENEGADO: Solo Administradores pueden fusionar cuentas.');
    }
    document.querySelector('[data-modal="fusionar-cuentas"]')?.remove();
    document.body.insertAdjacentHTML('beforeend', `
    <div data-modal="fusionar-cuentas" style="position:fixed; inset:0; background:rgba(15,23,42,0.9); z-index:99999; display:flex; justify-content:center; align-items:flex-start; overflow-y:auto; padding:20px; backdrop-filter: blur(5px);">
        <div style="background:white; padding:26px; border-radius:12px; width:100%; max-width:560px; margin-top:30px; box-shadow:0 25px 50px -12px rgba(0,0,0,0.25); max-height:92vh; overflow-y:auto;">
            <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:2px solid #0f766e; padding-bottom:14px; margin-bottom:18px;">
                <div>
                    <h2 style="margin:0; color:#0f766e; font-size:21px;">🔗 Fusionar cuentas</h2>
                    <p style="margin:0; color:#64748b; font-size:13px;">Junta varias cuentas a crédito de un cliente en una sola. Solo Admin.</p>
                </div>
                <button onclick="document.querySelector('[data-modal=&quot;fusionar-cuentas&quot;]')?.remove()" style="background:#f1f5f9; border:none; padding:8px 15px; border-radius:6px; cursor:pointer; font-weight:bold; color:#475569;">✕ Cerrar</button>
            </div>
            <div id="fusionCuerpo"></div>
        </div>
    </div>`);
    _fusionMostrarBusqueda();
};

function _fusionMostrarBusqueda() {
    const cuerpo = document.getElementById('fusionCuerpo');
    if (!cuerpo) return;
    cuerpo.innerHTML = `
        <div style="margin-bottom:12px;">
            <input type="text" id="fusionBuscador" placeholder="Buscar cliente..." onkeyup="_fusionActualizarLista()" style="width:100%; padding:10px; border:1px solid #ddd; border-radius:6px; box-sizing:border-box;">
            <small style="color:#64748b;">Solo aparecen clientes con 2 o más cuentas a crédito con saldo.</small>
        </div>
        <div id="fusionLista"></div>`;
    _fusionActualizarLista();
}

window._fusionActualizarLista = function () {
    const lista = document.getElementById('fusionLista');
    if (!lista) return;
    const filtro = (document.getElementById('fusionBuscador')?.value || '').trim().toLowerCase();
    const grupos = _fusionGruposClientes()
        .filter(g => g.cuentas.length >= 2)
        .filter(g => !filtro || g.nombre.toLowerCase().includes(filtro))
        .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
        .slice(0, 30);
    if (!grupos.length) {
        lista.innerHTML = `<div style="background:#f8fafc; border:1px solid #e2e8f0; padding:18px; border-radius:8px; text-align:center; color:#64748b; font-size:13px;">No hay clientes con 2 o más cuentas con saldo que coincidan.</div>`;
        return;
    }
    window._fusionGruposCache = grupos;
    lista.innerHTML = grupos.map((g, i) => {
        const total = g.cuentas.reduce((s, x) => s + x.saldo, 0);
        return `
        <div onclick="_fusionAbrirCliente(${i})" style="cursor:pointer; padding:12px; border:1px solid #e2e8f0; border-radius:8px; margin-bottom:8px; display:flex; justify-content:space-between; align-items:center;" onmouseover="this.style.background='#f0fdfa'" onmouseout="this.style.background='white'">
            <div><strong>${_cxcEscHTML(g.nombre)}</strong><br><span style="font-size:12px; color:#64748b;">${g.cuentas.length} cuentas</span></div>
            <strong style="color:#0f766e;">${_cxcDinero(total)}</strong>
        </div>`;
    }).join('');
};

window._fusionAbrirCliente = function (idx) {
    const g = (window._fusionGruposCache || [])[idx];
    const cuerpo = document.getElementById('fusionCuerpo');
    if (!g || !cuerpo) return;
    const cuentas = g.cuentas.slice().sort((a, b) => _cxcFechaVentaDate(a.cuenta) - _cxcFechaVentaDate(b.cuenta));
    window._fusionCtx = { clave: g.clave, nombre: g.nombre, folios: cuentas.map(x => x.cuenta.folio) };
    cuerpo.innerHTML = `
        <button onclick="_fusionMostrarBusqueda()" style="background:none; border:none; color:#2563eb; font-weight:bold; cursor:pointer; padding:0; margin-bottom:12px; font-size:13px;">← Buscar otro cliente</button>
        <div style="font-size:14px; margin-bottom:10px;">Cliente: <strong>${_cxcEscHTML(g.nombre)}</strong></div>
        <div style="font-size:12px; color:#64748b; margin-bottom:8px;">Marca las cuentas que se van a juntar y elige cuál será la principal (la que se queda activa).</div>
        ${cuentas.map((x, i) => `
            <label style="display:flex; gap:10px; align-items:center; padding:10px; border:1px solid #e2e8f0; border-radius:8px; margin-bottom:8px; cursor:pointer;">
                <input type="checkbox" class="fusionChk" value="${_cxcEscHTML(x.cuenta.folio)}" checked onchange="_fusionRecalcular()">
                <div style="flex:1; font-size:13px;">
                    <strong>${window.resumenProductosVenta ? window.resumenProductosVenta(x.cuenta.articulos) : ''}</strong><br>
                    <small style="color:#94a3b8;">${_cxcEscHTML(x.cuenta.folio)} · ${_cxcEscHTML(String(x.cuenta.fechaVenta || '').slice(0, 10))}</small>
                </div>
                <div style="text-align:right;">
                    <strong style="color:#dc2626;">${_cxcDinero(x.saldo)}</strong><br>
                    <small><input type="radio" name="fusionPrincipal" value="${_cxcEscHTML(x.cuenta.folio)}" ${i === 0 ? 'checked' : ''} onchange="_fusionRecalcular()"> Principal</small>
                </div>
            </label>`).join('')}
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:10px; margin:14px 0;">
            <div><label style="font-size:12px; font-weight:bold; color:#475569;">Periodicidad</label>
                <select id="fusionPeriodicidad" onchange="_fusionRecalcular(true)" style="width:100%; padding:9px; border:1px solid #ddd; border-radius:6px;">
                    <option value="semanal">Semanal</option><option value="quincenal">Quincenal</option><option value="mensual">Mensual</option>
                </select></div>
            <div><label style="font-size:12px; font-weight:bold; color:#475569;"># de pagos</label>
                <input type="number" id="fusionPagos" min="1" max="104" step="1" value="12" oninput="_fusionRecalcular()" style="width:100%; padding:9px; border:1px solid #ddd; border-radius:6px; box-sizing:border-box;"></div>
            <div><label style="font-size:12px; font-weight:bold; color:#475569;">1er pago</label>
                <input type="date" id="fusionPrimerPago" oninput="_fusionRecalcular()" style="width:100%; padding:9px; border:1px solid #ddd; border-radius:6px; box-sizing:border-box;"></div>
        </div>
        <div id="fusionResumen"></div>`;
    _fusionRecalcular(true);
};

function _fusionIsoLocal(d) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function _fusionDiasIntervalo(per) { return per === 'quincenal' ? 14 : per === 'mensual' ? 30 : 7; }

// Reparte el total en n pagos iguales; el último absorbe los centavos.
function _fusionMontos(total, n) {
    const base = Math.floor((total / n) * 100) / 100;
    const arr = Array(n).fill(base);
    arr[n - 1] = Number((total - base * (n - 1)).toFixed(2));
    return arr;
}

window._fusionRecalcular = function (reiniciarFecha) {
    const ctx = window._fusionCtx;
    const caja = document.getElementById('fusionResumen');
    if (!ctx || !caja) return;
    const per = document.getElementById('fusionPeriodicidad')?.value || 'semanal';
    const inputFecha = document.getElementById('fusionPrimerPago');
    if (inputFecha && (reiniciarFecha || !inputFecha.value)) {
        const d = new Date(); d.setDate(d.getDate() + _fusionDiasIntervalo(per));
        inputFecha.value = _fusionIsoLocal(d);
    }
    const marcados = [...document.querySelectorAll('.fusionChk:checked')].map(e => e.value);
    const principal = document.querySelector('input[name="fusionPrincipal"]:checked')?.value;
    const n = Math.floor(Number(document.getElementById('fusionPagos')?.value || 0));
    const total = marcados.reduce((s, f) => s + _fusionSaldoPagares(f).saldo, 0);
    const problemas = [];
    if (marcados.length < 2) problemas.push('Marca al menos 2 cuentas.');
    if (!principal || !marcados.includes(principal)) problemas.push('La cuenta principal debe estar marcada.');
    if (!(n >= 1 && n <= 104)) problemas.push('El número de pagos debe estar entre 1 y 104.');
    if (!inputFecha?.value) problemas.push('Elige la fecha del primer pago.');
    const ok = !problemas.length;
    const monto = ok ? _fusionMontos(Number(total.toFixed(2)), n) : [];
    caja.innerHTML = `
        <div style="background:#f0fdfa; border:1px solid #99f6e4; padding:12px; border-radius:8px; font-size:13px; margin-bottom:12px;">
            <div style="display:flex; justify-content:space-between;"><span>Saldo a juntar (capital + interés):</span><strong>${_cxcDinero(total)}</strong></div>
            ${ok ? `<div style="display:flex; justify-content:space-between; margin-top:4px;"><span>${n} pago(s) ${per}es de:</span><strong>${_cxcDinero(monto[0])}</strong></div>` : ''}
            <div style="color:#64748b; font-size:11px; margin-top:6px;">No se recalculan intereses: solo se reparte lo que ya se debía. La cuenta principal queda sin cupón ni precio menor por pago anticipado. Las demás cuentas quedan como “Fusionada” (historial intacto).</div>
        </div>
        ${problemas.length ? `<div style="color:#b91c1c; font-size:12px; margin-bottom:10px;">${problemas.map(_cxcEscHTML).join('<br>')}</div>` : ''}
        <button id="btnFusionConfirmar" ${ok ? '' : 'disabled'} onclick="confirmarFusionCuentas()" style="width:100%; padding:13px; background:${ok ? '#0f766e' : '#94a3b8'}; color:white; border:none; border-radius:8px; font-weight:bold; font-size:15px; cursor:${ok ? 'pointer' : 'not-allowed'};">🔗 Fusionar cuentas</button>`;
};

window.confirmarFusionCuentas = async function () {
    if (!_fusionEsAdmin()) return alert('⛔ Solo Administradores pueden fusionar cuentas.');
    const marcados = [...document.querySelectorAll('.fusionChk:checked')].map(e => e.value);
    const principal = document.querySelector('input[name="fusionPrincipal"]:checked')?.value;
    const per = document.getElementById('fusionPeriodicidad')?.value || 'semanal';
    const n = Math.floor(Number(document.getElementById('fusionPagos')?.value || 0));
    const primer = document.getElementById('fusionPrimerPago')?.value;
    if (marcados.length < 2 || !principal || !marcados.includes(principal) || !(n >= 1 && n <= 104) || !primer) {
        return alert('Revisa los datos: al menos 2 cuentas, una principal, # de pagos y fecha del primer pago.');
    }

    // Abonos esperando autorización en la bóveda: aplicarlos después caería en una cuenta ya fusionada.
    const enBoveda = StorageService.get('abonosPendientes', [])
        .filter(a => marcados.includes(a.folioCXC || a.folioApartado) && (window._cxcAbonoBovedaPendiente ? window._cxcAbonoBovedaPendiente(a) : true));
    if (enBoveda.length) {
        return alert(`⚠️ Hay ${enBoveda.length} abono(s) esperando autorización en la Bóveda para estas cuentas.\nAutorízalos o recházalos primero y vuelve a fusionar.`);
    }
    if (!confirm(`¿Fusionar ${marcados.length} cuentas en la principal?\n\nSe cancelan los pagarés pendientes de todas y se crea un calendario nuevo de ${n} pago(s) ${per}. Las otras cuentas quedan como "Fusionada".`)) return;

    const btn = document.getElementById('btnFusionConfirmar');
    if (btn) { btn.disabled = true; btn.textContent = 'Fusionando...'; }

    const res = await _fusionEjecutar(marcados, principal, per, n, primer);
    if (!res || !res.ok) {
        if (btn) { btn.disabled = false; btn.textContent = '🔗 Fusionar cuentas'; }
        const msg = {
            error: 'No se pudo guardar (error de conexión o de datos). No se modificó nada; intenta de nuevo.',
            cambio: 'Los datos cambiaron mientras tanto (un abono, cancelación u otra edición). No se modificó nada; revisa y vuelve a intentar.',
            moratorios: 'Una cuenta que se va a absorber tiene moratorios pendientes. Cóbralos o exéntalos primero y vuelve a fusionar.',
            cliente: 'Las cuentas elegidas no son del mismo cliente.'
        }[res?.motivo] || 'No se pudo fusionar.';
        return alert('⚠️ ' + msg);
    }
    document.querySelector('[data-modal="fusionar-cuentas"]')?.remove();
    alert(`✅ Cuentas fusionadas.\nSaldo: ${_cxcDinero(res.total)} en ${res.pagos} pago(s) de ${_cxcDinero(res.primerMonto)}.`);
    if (typeof renderCuentasXCobrar === 'function' && document.getElementById('tablaCuentasXCobrar')) renderCuentasXCobrar();
};

async function _fusionEjecutar(folios, folioPrincipal, per, n, primerPagoISO) {
    const todosPagares = StorageService.get('pagaresSistema', []);
    const idsPagares = todosPagares.filter(p => folios.includes(p.folio)).map(p => p.id);
    const fechaObj = new Date();
    const fechaIso = window.localISO ? window.localISO(fechaObj) : fechaObj.toISOString();
    const fechaStr = window.formatearFechaCortaMX ? window.formatearFechaCortaMX(fechaObj) : fechaObj.toLocaleDateString('es-MX');
    const usuario = window.usuarioActivo?.nombre || window._usuarioActual?.nombre || 'Admin';
    const dias = _fusionDiasIntervalo(per);

    const lecturas = [
        ...folios.map(f => ({ tabla: 'cuentasPorCobrar', clave: f })),
        ...idsPagares.map(id => ({ tabla: 'pagaresSistema', clave: id }))
    ];

    let motivoFallo = 'cambio';
    let resultado;
    try {
        resultado = await StorageService.transaccionRegistros(lecturas, (frescos) => {
            const cuentas = folios.map(f => frescos[`cuentasPorCobrar:${f}`]);
            if (cuentas.some(c => !c || _fusionEstadoNoActivo(c))) return null;
            const claveCli = _fusionClaveCliente(cuentas[0]);
            if (cuentas.some(c => _fusionClaveCliente(c) !== claveCli)) { motivoFallo = 'cliente'; return null; }
            const principal = cuentas.find(c => c.folio === folioPrincipal);
            if (!principal) return null;

            const pagaresFrescos = idsPagares.map(id => frescos[`pagaresSistema:${id}`]).filter(p => p && folios.includes(p.folio));
            const pendientes = pagaresFrescos.filter(p => p.estado === 'Pendiente' || p.estado === 'Parcial');

            // Moratorios pendientes en cuentas que se absorben: se resuelven antes (no se mueven aquí).
            const absorbidas = cuentas.filter(c => c.folio !== folioPrincipal);
            if (absorbidas.some(c => (typeof _cxcTotalMoratoriosPendientes === 'function' ? _cxcTotalMoratoriosPendientes(c) : 0) > 0.01)) {
                motivoFallo = 'moratorios'; return null;
            }

            const saldoDe = (folio) => pendientes.filter(p => p.folio === folio)
                .reduce((s, p) => s + Math.max(0, Number(p.monto || 0) - Number(p.montoAbonado || 0)), 0);
            const saldoPorCuenta = {};
            cuentas.forEach(c => { saldoPorCuenta[c.folio] = Number(saldoDe(c.folio).toFixed(2)); });
            const total = Number(Object.values(saldoPorCuenta).reduce((s, v) => s + v, 0).toFixed(2));
            if (total <= 0.01) return null;

            const escrituras = [];
            pendientes.forEach(p => escrituras.push({
                tabla: 'pagaresSistema', clave: p.id,
                data: { ...p, estado: 'Cancelado', nota: `Fusionado en ${folioPrincipal} (${fechaStr})` }
            }));

            // IDs de pagaré únicos (mismo criterio que reestructura-plazo.js)
            const idsUsados = new Set(todosPagares.map(p => String(p.id)));
            let cursor = Date.now();
            const siguienteId = () => { cursor += 1 + Math.floor(Math.random() * 50); while (idsUsados.has(String(cursor))) cursor++; idsUsados.add(String(cursor)); return cursor; };

            const montos = _fusionMontos(total, n);
            const fecha = new Date(primerPagoISO + 'T12:00:00');
            const nombreCliente = typeof _cxcNombreClienteVigente === 'function' ? _cxcNombreClienteVigente(principal) : principal.nombre;
            const nuevos = montos.map((monto, i) => {
                if (i > 0) fecha.setDate(fecha.getDate() + dias);
                return {
                    id: siguienteId(), folio: folioPrincipal,
                    numeroPagere: `${folioPrincipal}-F${i + 1}/${n}`,
                    clienteNombre: nombreCliente, clienteId: principal.clienteId,
                    fechaEmision: fechaIso, fechaVencimiento: fecha.getTime(),
                    monto, estado: 'Pendiente', montoAbonado: 0, diasAtrasoActual: 0
                };
            });
            nuevos.forEach(p => escrituras.push({ tabla: 'pagaresSistema', clave: p.id, data: p }));

            const meses = Math.max(1, Math.ceil((n * dias) / 30));
            const moratoriosPrincipal = typeof _cxcTotalMoratoriosPendientes === 'function' ? _cxcTotalMoratoriosPendientes(principal) : 0;

            const principalAct = { ...principal };
            principalAct.plan = { ...(principal.plan || {}), meses, total, pagos: n, fusion: true };
            principalAct.periodicidad = per;
            principalAct.saldoActual = Number((total + moratoriosPrincipal).toFixed(2));
            principalAct.condicionNegociada = { sinCupon: true, precioFijo: true, meses: 0, motivo: 'Cuenta fusionada' };
            principalAct.cuentasFusionadas = [...(principal.cuentasFusionadas || []), ...absorbidas.map(c => c.folio)];
            principalAct.articulosFusionados = [
                ...(principal.articulosFusionados || []),
                ...absorbidas.flatMap(c => (c.articulos || []).map(a => ({ ...a, origenFolio: c.folio })))
            ];
            principalAct.historialFusiones = [...(principal.historialFusiones || []), {
                fecha: fechaIso, usuario,
                saldoPrincipalAntes: saldoPorCuenta[folioPrincipal],
                absorbidas: absorbidas.map(c => ({ folio: c.folio, saldoTransferido: saldoPorCuenta[c.folio] })),
                planAnterior: principal.plan || null, periodicidadAnterior: principal.periodicidad || null,
                planNuevo: { pagos: n, periodicidad: per, meses, primerPago: primerPagoISO },
                saldoResultante: total
            }];
            escrituras.push({ tabla: 'cuentasPorCobrar', clave: folioPrincipal, data: principalAct });

            absorbidas.forEach(c => escrituras.push({
                tabla: 'cuentasPorCobrar', clave: c.folio,
                data: { ...c, estado: 'Fusionada', saldoActual: 0, fusionadaEn: folioPrincipal, fechaFusion: fechaIso, saldoTransferido: saldoPorCuenta[c.folio] }
            }));

            return { escrituras, resultado: { ok: true, total, pagos: n, primerMonto: montos[0], saldoPorCuenta } };
        });
    } catch (e) {
        console.error('[fusionar-cuentas] transacción falló:', e);
        return { ok: false, motivo: 'error' };
    }
    if (!resultado || !resultado.ok) return { ok: false, motivo: motivoFallo };

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'FUSION_CUENTAS_CXC', modulo: 'CxC', entidad: 'cuentaPorCobrar', entidadId: folioPrincipal,
            detalle: `Fusión de ${folios.length} cuentas en ${folioPrincipal}: ${n} pago(s) ${per}`,
            monto: resultado.total, severidad: 'riesgo',
            datos: { usuario, folios, principal: folioPrincipal, saldoPorCuenta: resultado.saldoPorCuenta, pagos: n, periodicidad: per, primerPago: primerPagoISO }
        });
    }
    return resultado;
}
