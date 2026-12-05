// ================================================================
// 📊 MÓDULO: ESTADO DE CUENTA CONSOLIDADO POR CLIENTE
// Consolida TODAS las ventas de un cliente en UN reporte
// Muestra: Saldos, frecuencia, antigüedad, estatus, historial de abonos
// ================================================================

function _escCuenta(s) {
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function _dinéroCuenta(v) {
    return _dineroCuenta(v);
}

function _dineroCuenta(v) {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(v) || 0);
}

function _normalizarCuentaTexto(valor) {
    return String(valor || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

function _clienteIdCuenta(cuenta = {}) {
    return cuenta.clienteId ?? cuenta.cliente?.id ?? cuenta.idCliente ?? cuenta.cliente?.clienteId ?? '';
}

function _clienteNombreCuenta(cuenta = {}) {
    return cuenta.clienteNombre || cuenta.nombre || cuenta.cliente?.nombre || cuenta.datosVenta?.cliente?.nombre || '';
}

function _clienteTelefonoCuenta(cuenta = {}) {
    return cuenta.clienteTelefono || cuenta.telefono || cuenta.cliente?.telefono || cuenta.datosVenta?.cliente?.telefono || '-';
}

function _clienteDireccionCuenta(cuenta = {}) {
    return cuenta.clienteDireccion || cuenta.direccion || cuenta.cliente?.direccion || cuenta.datosVenta?.cliente?.direccion || '-';
}

function _montoAbonoCuenta(abono = {}) {
    return Number(abono.monto ?? abono.montoAbono ?? abono.montoAbonado ?? abono.importe ?? 0) || 0;
}

function _fechaAbonoCuenta(abono = {}) {
    return abono.fechaAbonoIso || abono.fechaIso || abono.fechaAbonoRaw || abono.fechaAbono || abono.fecha || abono.fechaCapturaIso || abono.fechaCaptura || null;
}

function _abonosCuenta(cuenta = {}) {
    return Array.isArray(cuenta.abonos) ? cuenta.abonos : [];
}

// Plazo pactado en texto, con la misma jerarquia de campos que usa el
// estado de cuenta por folio en cxc.js (_cxcEstadoCuentaModelo): pagos,
// luego plazo, luego semanas.
function _eccPlazoCuenta(cuenta = {}) {
    const plan = cuenta.plan || cuenta.planCredito || {};
    const periodicidad = cuenta.periodicidad || plan.periodicidad || 'semanal';
    const pagos = Number(plan.pagos || plan.plazo || plan.semanas || 0);
    if (!pagos) return 'Sin plazo registrado';
    return `${pagos} pago(s) ${periodicidad}${plan.meses ? ` (${plan.meses} mes(es))` : ''}`;
}

// Historial de abonos con saldo corrido, para dejar impreso TODO el
// historial de la venta (no solo el conteo) en los documentos que se
// entregan/exportan al cliente.
function _eccAbonosDetalleCuenta(cuenta = {}, totalCredito = 0) {
    const abonos = _abonosCuenta(cuenta)
        .filter(a => !a.cancelado && !a.canceladoPorVenta && !a.canceladoPorApartado)
        .slice()
        .sort((a, b) => {
            // 🛡️ CORREGIDO: usaba new Date() crudo -- si la fecha del abono
            // viene en formato "DD-MM-YYYY" (formato mexicano), new Date()
            // la lee al revés (mes/día invertidos), desordenando el
            // historial de abonos y corrompiendo el saldo corrido que se
            // imprime en el estado de cuenta.
            const fa = (window.parseFechaMXOrNull ? window.parseFechaMXOrNull(_fechaAbonoCuenta(a)) : new Date(_fechaAbonoCuenta(a) || 0))?.getTime() || 0;
            const fb = (window.parseFechaMXOrNull ? window.parseFechaMXOrNull(_fechaAbonoCuenta(b)) : new Date(_fechaAbonoCuenta(b) || 0))?.getTime() || 0;
            return fa - fb;
        });
    let saldo = Number(totalCredito || 0);
    return abonos.map((a, idx) => {
        const monto = _montoAbonoCuenta(a);
        saldo = Math.max(0, saldo - monto);
        const fechaRaw = _fechaAbonoCuenta(a);
        const fechaDate = window.parseFechaMXOrNull ? window.parseFechaMXOrNull(fechaRaw) : new Date(fechaRaw || 0);
        return {
            numero: idx + 1,
            fecha: _fechaCortaCuenta(fechaRaw),
            // 🕒 Timestamp real (no solo el texto "dd-mm-yyyy") para poder
            // ordenar cronológicamente abonos que vienen de folios distintos.
            fechaTs: (fechaDate && !isNaN(fechaDate.getTime())) ? fechaDate.getTime() : 0,
            medio: a.etiquetaCuenta || a.medioPago || a.cuentaId || 'Efectivo',
            monto,
            saldoDespues: saldo
        };
    });
}

function _eccArticulosDetalleCuenta(cuenta = {}) {
    return (Array.isArray(cuenta.articulos) ? cuenta.articulos : []).map(a => ({
        nombre: a.nombre || a.productoNombre || 'Producto',
        cantidad: Number(a.cantidad || 1),
        precio: Number(a.precioContado || a.precio || 0)
    }));
}

function _saldoCuenta(cuenta = {}) {
    const tieneSaldoDirecto = cuenta.saldoActual !== undefined || cuenta.saldoPendiente !== undefined || cuenta.saldo !== undefined;
    const directo = Number(cuenta.saldoActual ?? cuenta.saldoPendiente ?? cuenta.saldo ?? 0);
    if (tieneSaldoDirecto && Number.isFinite(directo)) return Math.max(0, directo);

    const total = _totalCuenta(cuenta);
    const enganche = Number(cuenta.engancheRecibido ?? cuenta.enganche ?? 0) || 0;
    const abonado = _abonosCuenta(cuenta).reduce((s, a) => s + _montoAbonoCuenta(a), 0);
    return Math.max(0, total - enganche - abonado);
}

function _totalCuenta(cuenta = {}) {
    const candidatos = [
        cuenta.plan?.total,
        cuenta.totalCredito,
        cuenta.montoTotal,
        cuenta.saldoOriginal,
        cuenta.totalContadoOriginal,
        cuenta.totalMercancia,
        cuenta.totalVenta,
        cuenta.total,
        cuenta.importeApartado
    ];
    const mayorCandidato = candidatos
        .map(Number)
        .filter(v => Number.isFinite(v) && v > 0)
        .reduce((max, v) => Math.max(max, v), 0);

    const saldo = Number(cuenta.saldoActual ?? cuenta.saldoPendiente ?? cuenta.saldo ?? 0) || 0;
    const enganche = Number(cuenta.engancheRecibido ?? cuenta.enganche ?? 0) || 0;
    const abonado = _abonosCuenta(cuenta).reduce((s, a) => s + _montoAbonoCuenta(a), 0);
    return Math.max(mayorCandidato, saldo + enganche + abonado);
}

function _fechaCortaCuenta(fecha) {
    if (!fecha) return '-';
    const d = window.parseFechaMX ? window.parseFechaMX(fecha) : new Date(fecha);
    if (!d || isNaN(d.getTime())) return String(fecha);
    const dia = String(d.getDate()).padStart(2, '0');
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const anio = d.getFullYear();
    return `${dia}-${mes}-${anio}`;
}

function _diasTranscurridos(fechaBase) {
    if (!fechaBase) return 0;
    const d = window.parseFechaMX ? window.parseFechaMX(fechaBase) : new Date(fechaBase);
    if (!d || isNaN(d.getTime())) return 0;
    const hoy = new Date();
    const diffTiempo = hoy - d;
    const diffDias = Math.floor(diffTiempo / (1000 * 60 * 60 * 24));
    return Math.max(0, diffDias);
}

function _calcularEstadoCliente(saldo, diasAntiguo) {
    if (saldo <= 0.01) return { estado: 'Saldado', color: '#10b981' };
    if (diasAntiguo > 60) return { estado: 'Vencido', color: '#dc2626' };
    if (diasAntiguo > 30) return { estado: 'Próx. Vencer', color: '#f59e0b' };
    return { estado: 'Al Corriente', color: '#0ea5e9' };
}

function _analizarFrecuencia(abonos) {
    if (!abonos || abonos.length < 2) return 'Variable';
    
    const fechas = abonos
        .map(a => {
            const fecha = _fechaAbonoCuenta(a);
            const d = window.parseFechaMX ? window.parseFechaMX(fecha) : new Date(fecha);
            return d instanceof Date && !isNaN(d.getTime()) ? d : null;
        })
        .filter(Boolean)
        .sort((a, b) => a - b);
    
    if (fechas.length < 2) return 'Variable';
    
    const diferencias = [];
    for (let i = 1; i < fechas.length; i++) {
        const diff = Math.floor((fechas[i] - fechas[i-1]) / (1000 * 60 * 60 * 24));
        diferencias.push(diff);
    }
    
    const promedio = diferencias.reduce((a, b) => a + b, 0) / diferencias.length;
    
    if (promedio <= 7) return 'Semanal';
    if (promedio <= 15) return 'Quincenal';
    if (promedio <= 35) return 'Mensual';
    return 'Variable';
}

// 🎯 FUNCIÓN PRINCIPAL: Obtener estado consolidado de cliente
// Colores de badge por estado
function _eccBadgeColores(estadoTexto) {
    const mapa = {
        'Saldado': { bg: '#d1fae5', color: '#065f46' },
        'Vencido': { bg: '#fee2e2', color: '#7f1d1d' },
        'Próx. Vencer': { bg: '#fef3c7', color: '#92400e' },
        'Al Corriente': { bg: '#e0f2fe', color: '#0c4a6e' }
    };
    return mapa[estadoTexto] || { bg: '#e0f2fe', color: '#0c4a6e' };
}

window.obtenerEstadoClienteConsolidado = function(clienteId, clienteNombre = '') {
    const cuentasCxC = StorageService.get('cuentasPorCobrar', []);
    const idBuscado = String(clienteId || '').trim();
    const nombreBuscado = _normalizarCuentaTexto(clienteNombre);
    
    // Filtrar cuentas del cliente (SOLO cuentas por cobrar / crédito — Operación)
    const cuentasCliente = cuentasCxC.filter(c => {
        const idCuenta = String(_clienteIdCuenta(c) || '').trim();
        const nombreCuenta = _normalizarCuentaTexto(_clienteNombreCuenta(c));
        return (idBuscado && idCuenta && idCuenta === idBuscado) ||
               (nombreBuscado && nombreCuenta && nombreCuenta === nombreBuscado);
    });
    
    if (cuentasCliente.length === 0) {
        return {
            clienteId,
            clienteNombre,
            existe: false,
            totalSaldo: 0,
            cuentas: []
        };
    }
    
    let totalSaldoConsolidado = 0;
    let totalAbonado = 0;
    let totalVendido = 0;
    const abonosConsolidados = [];
    let fechaMasAntigua = null;
    
    const detallesCuentas = cuentasCliente.map(cuenta => {
        const folio = cuenta.folio;
        const saldo = _saldoCuenta(cuenta);
        const totalCredito = _totalCuenta(cuenta);
        const abonos = _abonosCuenta(cuenta);
        const enganche = Number(cuenta.engancheRecibido ?? cuenta.enganche ?? 0) || 0;
        
        totalSaldoConsolidado += saldo;
        totalVendido += totalCredito;
        totalAbonado += enganche;
        
        // Acumular abonos para análisis consolidado
        abonos.forEach(a => {
            abonosConsolidados.push({
                ...a,
                folioReferencia: folio
            });
            totalAbonado += _montoAbonoCuenta(a);
        });
        
        // Encontrar fecha más antigua
        const fechaVenta = cuenta.fechaVenta || cuenta.fecha;
        if (fechaVenta) {
            const d = window.parseFechaMX ? window.parseFechaMX(fechaVenta) : new Date(fechaVenta);
            if (d && !isNaN(d.getTime())) {
                if (!fechaMasAntigua || d < fechaMasAntigua) {
                    fechaMasAntigua = d;
                }
            }
        }
        
        const diasAntiguo = _diasTranscurridos(fechaVenta);
        const estadoEstatus = _calcularEstadoCliente(saldo, diasAntiguo);
        
        return {
            folio,
            tipo: 'Crédito',
            fechaVenta,
            fechaVentaCorta: _fechaCortaCuenta(fechaVenta),
            totalVenta: totalCredito,
            saldo,
            diasAntiguo,
            abonos: abonos.length,
            ultimoAbono: abonos.length > 0 ? _fechaCortaCuenta(_fechaAbonoCuenta(abonos[abonos.length - 1])) : '-',
            estado: estadoEstatus.estado,
            incluidoEnTotales: true,
            // Detalle completo -- para que el estado de cuenta impreso/
            // exportado traiga TODO el historial de la venta, no solo el
            // resumen por folio.
            plazoTexto: _eccPlazoCuenta(cuenta),
            enganche,
            articulosDetalle: _eccArticulosDetalleCuenta(cuenta),
            abonosDetalle: _eccAbonosDetalleCuenta(cuenta, totalCredito)
        };
    });
    
    const diasAntiguoConsolidado = _diasTranscurridos(fechaMasAntigua);
    const estadoConsolidado = _calcularEstadoCliente(totalSaldoConsolidado, diasAntiguoConsolidado);
    const frecuenciaPago = _analizarFrecuencia(abonosConsolidados);
    
    // 🔐 Los datos a MOSTRAR siempre vienen de la tabla "clientes" vigente,
    // nunca de la copia congelada que quedó guardada en la cuenta al
    // momento de la venta. Esto evita que ediciones de nombre/teléfono
    // queden "atrapadas" en reportes antiguos.
    const snapshot = cuentasCliente[0];
    const canonico = (typeof window.obtenerClienteCanonico === 'function')
        ? window.obtenerClienteCanonico(clienteId, clienteNombre, _clienteTelefonoCuenta(snapshot))
        : null;

    return {
        existe: true,
        clienteId: canonico?.id ?? clienteId,
        clienteNombre: canonico?.nombre || _clienteNombreCuenta(snapshot) || clienteNombre,
        clienteTelefono: canonico?.telefono || _clienteTelefonoCuenta(snapshot),
        clienteDireccion: canonico?.direccion || _clienteDireccionCuenta(snapshot),
        
        // CONSOLIDADOS
        totalVendido,
        totalAbonado,
        totalSaldo: totalSaldoConsolidado,
        porcentajePago: totalVendido > 0 ? Math.round((totalAbonado / totalVendido) * 100) : 0,
        
        // ANÁLISIS
        diasAntiguo: diasAntiguoConsolidado,
        estadoEstatus: estadoConsolidado.estado,
        colorEstatus: estadoConsolidado.color,
        frecuenciaPago,
        
        // DETALLE
        cuentas: detallesCuentas,
        abonosTotal: abonosConsolidados.length,
        
        // PRÓXIMA FECHA (estimada)
        proximaFecha: _estimarProximaCobro(abonosConsolidados)
    };
};

function _estimarProximaCobro(abonos) {
    if (abonos.length < 2) return '-';
    
    const fechas = abonos
        .map(a => {
            const fecha = _fechaAbonoCuenta(a);
            const d = window.parseFechaMX ? window.parseFechaMX(fecha) : new Date(fecha);
            return d instanceof Date && !isNaN(d.getTime()) ? d : null;
        })
        .filter(Boolean)
        .sort((a, b) => b - a);
    
    if (fechas.length === 0) return '-';
    
    const ultimoAbono = fechas[0];
    const diferencias = [];
    
    for (let i = 1; i < Math.min(5, fechas.length); i++) {
        const diff = Math.floor((fechas[i-1] - fechas[i]) / (1000 * 60 * 60 * 24));
        if (diff > 0) diferencias.push(diff);
    }
    
    if (diferencias.length === 0) return '-';
    
    const promedio = Math.round(diferencias.reduce((a, b) => a + b, 0) / diferencias.length);
    const proxima = new Date(ultimoAbono);
    proxima.setDate(proxima.getDate() + promedio);
    
    return _fechaCortaCuenta(proxima);
}

// 🎯 RENDERIZAR SELECTOR DE CLIENTE (picker universal, basado en tabla "clientes")
window.renderEstadoCuentaClienteSelector = function() {
    const contenedor = document.getElementById('contenidoEstadoCuentaCliente');
    if (!contenedor) return;

    window._eccClienteSeleccionado = null;

    const html = `
    <div style="display:flex; gap:20px; margin-bottom:20px; flex-wrap:wrap; align-items:flex-end;">
        <div style="flex:1; min-width:250px;">
            <label style="display:block; font-weight:bold; margin-bottom:8px; color:#1e293b;">👤 Cliente:</label>
            <input type="hidden" id="eccClienteId" value="">
            <input type="hidden" id="eccClienteNombre" value="">
            <div style="display:flex; align-items:center; gap:8px;">
                <span id="eccClienteDisplay"
                      style="flex:1; padding:12px; border:2px solid #cbd5e1; border-radius:8px; font-size:14px; background:#f8fafc; color:#6b7280; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                    Sin seleccionar
                </span>
                <button type="button" onclick="window._eccAbrirSelectorCliente()"
                        style="padding:12px 16px; background:#1e40af; color:white; border:none; border-radius:8px; font-weight:bold; cursor:pointer; font-size:14px; white-space:nowrap;">
                    🔍 Buscar
                </button>
            </div>
        </div>
        <div style="min-width:200px;">
            <label style="display:block; font-weight:bold; margin-bottom:8px; color:#1e293b;">🔎 Filtrar Folios:</label>
            <select id="eccFiltroSaldo" onchange="window._eccAplicarFiltroSaldo()"
                    style="width:100%; padding:12px; border:2px solid #cbd5e1; border-radius:8px; font-size:14px; background:white; font-weight:bold; color:#1e293b;">
                <option value="todas">Todas las cuentas</option>
                <option value="pendiente">Solo con saldo pendiente</option>
                <option value="saldada">Solo saldadas</option>
            </select>
        </div>
        <div style="display:flex; align-items:flex-end; gap:10px; flex-wrap:wrap;">
            <button onclick="generarEstadoCuentaClienteConsolidado()" 
                    style="padding:12px 24px; background:#1e40af; color:white; border:none; border-radius:8px; font-weight:bold; cursor:pointer; font-size:14px;">
                📄 Generar Reporte
            </button>
            <div id="btnGroupImpresionECC" style="display:none; gap:10px; flex-wrap:wrap;">
                <button onclick="imprimirTicketEstadoCuentaCliente()" style="padding:12px 18px; background:#3b82f6; color:white; border:none; border-radius:8px; font-weight:bold; cursor:pointer; font-size:14px;">🖨️ Ticket Térmico</button>
                <button onclick="imprimirPdfEstadoCuentaCliente()" style="padding:12px 18px; background:#059669; color:white; border:none; border-radius:8px; font-weight:bold; cursor:pointer; font-size:14px;">📄 PDF / A4</button>
                <button onclick="EstadoCuentaPublico.abrirPanel(document.getElementById('eccClienteId').value, document.getElementById('eccClienteNombre').value)" style="padding:12px 18px; background:#7c3aed; color:white; border:none; border-radius:8px; font-weight:bold; cursor:pointer; font-size:14px;">🔗 Enlace al cliente</button>
                <button id="btnImgECC" onclick="descargarImagenEstadoCuentaCliente()" style="padding:12px 18px; background:#d97706; color:white; border:none; border-radius:8px; font-weight:bold; cursor:pointer; font-size:14px;">📱 Imagen (WhatsApp)</button>
            </div>
        </div>
    </div>
    
    <div id="contenidoReporteECC" style="margin-top:20px;"></div>
    `;
    
    contenedor.innerHTML = html;
};

// 🔍 Abre el selector universal de clientes (basado estrictamente en la tabla "clientes")
window._eccAbrirSelectorCliente = function() {
    if (typeof window.abrirSelectorCliente !== 'function') {
        alert('El selector de clientes aún no está disponible.');
        return;
    }
    window.abrirSelectorCliente({
        titulo: '👤 Seleccionar Cliente',
        onSeleccion: function(c) {
            window._eccClienteSeleccionado = c;
            document.getElementById('eccClienteId').value = c.id ?? '';
            document.getElementById('eccClienteNombre').value = c.nombre || '';
            const disp = document.getElementById('eccClienteDisplay');
            if (disp) {
                disp.textContent = c.nombre || 'Cliente sin nombre';
                disp.style.color = '#111827';
            }
            // Generar el reporte automáticamente al seleccionar
            window.generarEstadoCuentaClienteConsolidado();
        }
    });
};

// 🔎 Helpers de filtrado por estado de saldo (todas / con saldo pendiente / saldadas)
// IMPORTANTE: el filtro solo decide qué folios se listan en la tabla; nunca oculta
// ni recorta la información de un folio saldado, solo cambia si aparece o no.
function _eccObtenerFiltroSaldo() {
    return document.getElementById('eccFiltroSaldo')?.value || 'todas';
}

function _eccFiltrarCuentasPorSaldo(cuentas, filtro) {
    if (filtro === 'pendiente') return cuentas.filter(c => c.saldo > 0.01);
    if (filtro === 'saldada') return cuentas.filter(c => c.saldo <= 0.01);
    return cuentas;
}

function _eccFilaFolio(c, clienteNombre = '') {
    const badge = _eccBadgeColores(c.estado);
    const observacion = window.CxcNotas ? window.CxcNotas.obtenerObservacion(c.folio) : '';
    const nombreClienteFila = String(clienteNombre || '').replace(/'/g, "\\'");
    return `
        <tr style="border-bottom:1px solid #e2e8f0; background:${c.saldo <= 0.01 ? '#f0fdf4' : 'white'};">
            <td style="padding:12px; border:1px solid #cbd5e1; font-weight:bold; color:#0c4a6e;"><a href="#" onclick="abrirDetalleVentaECC('${c.folio}'); return false;" style="color:#0c4a6e; text-decoration:underline; cursor:pointer; font-size:12px;">${_escCuenta(c.folio)}</a></td>
            <td style="padding:12px; border:1px solid #cbd5e1; max-width:200px;">${window.resumenProductosVenta(c.articulosDetalle)}</td>
            <td style="padding:12px; text-align:center; border:1px solid #cbd5e1;">${c.fechaVentaCorta}</td>
            <td style="padding:12px; text-align:right; border:1px solid #cbd5e1; font-weight:bold; color:#065f46;">${_dinéroCuenta(c.totalVenta)}</td>
            <td style="padding:12px; text-align:right; border:1px solid #cbd5e1; font-weight:bold; color:${c.saldo > 0 ? '#7f1d1d' : '#065f46'};"><span style="background:${c.saldo <= 0.01 ? '#d1fae5' : '#fee2e2'}; padding:4px 8px; border-radius:4px; display:inline-block;">${_dinéroCuenta(c.saldo)}</span></td>
            <td style="padding:12px; text-align:center; border:1px solid #cbd5e1; font-size:12px;">${_escCuenta(c.plazoTexto)}</td>
            <td style="padding:12px; text-align:center; border:1px solid #cbd5e1;">${c.diasAntiguo}</td>
            <td style="padding:12px; text-align:center; border:1px solid #cbd5e1;"><strong>${c.abonos}</strong></td>
            <td style="padding:12px; text-align:center; border:1px solid #cbd5e1; font-size:12px;">${c.ultimoAbono}</td>
            <td style="padding:12px; text-align:center; border:1px solid #cbd5e1;"><span style="background:${badge.bg}; color:${badge.color}; padding:6px 12px; border-radius:6px; display:inline-block; font-weight:bold; font-size:11px;">${c.estado}</span></td>
            <td style="padding:12px; text-align:center; border:1px solid #cbd5e1;">
                <button onclick="CxcNotas.abrirModal('${c.folio}', '${nombreClienteFila}')" title="${observacion ? window.CxcNotas.escapar(observacion) : 'Agregar observación / ver historial de cobranza'}" style="padding:6px 10px; background:${observacion ? '#fef3c7' : '#e2e8f0'}; color:${observacion ? '#92400e' : '#475569'}; border:0; border-radius:6px; cursor:pointer; font-size:12px; font-weight:bold; white-space:nowrap;">🗒️${observacion ? ' Nota' : ''}</button>
            </td>
        </tr>
    `;
}

// 🧾 NUEVA SUBOPCIÓN "Detalle de Abonos": junta TODOS los abonos/enganches
// de TODAS las cuentas del cliente en una sola lista cronológica, sin
// separarlos por cuenta/lugar de recepción de pago (eso es lo que hace
// el Reporte de Abonos y Enganches, que tiene otro propósito y no se toca).
function _eccMovimientosClienteCombinados(estado) {
    const movimientos = [];
    (estado.cuentas || []).forEach(c => {
        const productoTexto = window.resumenProductosVenta ? window.resumenProductosVenta(c.articulosDetalle, 3) : _escCuenta(c.folio);

        // El enganche inicial también es un "pago" del cliente -- se incluye
        // como primer movimiento de la venta, fechado el día de la venta.
        if (Number(c.enganche || 0) > 0.01) {
            const fVenta = window.parseFechaMXOrNull ? window.parseFechaMXOrNull(c.fechaVenta) : new Date(c.fechaVenta || 0);
            movimientos.push({
                folio: c.folio,
                producto: productoTexto,
                fecha: c.fechaVentaCorta,
                fechaTs: (fVenta && !isNaN(fVenta.getTime())) ? fVenta.getTime() : 0,
                medio: 'Enganche inicial',
                monto: c.enganche,
                tipo: 'Enganche'
            });
        }

        (c.abonosDetalle || []).forEach(a => {
            movimientos.push({
                folio: c.folio,
                producto: productoTexto,
                fecha: a.fecha,
                fechaTs: a.fechaTs || 0,
                medio: a.medio,
                monto: a.monto,
                tipo: 'Abono'
            });
        });
    });

    // Más reciente primero (igual que el resto de los reportes de cobranza)
    movimientos.sort((a, b) => b.fechaTs - a.fechaTs);
    return movimientos;
}

// Construye el bloque de la vista "Detalle de Abonos": un resumen arriba
// (qué compró el cliente + su saldo) y abajo la lista combinada de pagos.
// Ya NO repite "Fecha Venta" en cada fila -- esa fecha es la misma para
// todos los abonos de un mismo folio y solo aporta ruido en una lista
// pensada para verse cronológicamente por fecha de PAGO.
function _eccConstruirVistaDetalleAbonos(estado) {
    const movimientos = _eccMovimientosClienteCombinados(estado);

    const todosLosArticulos = (estado.cuentas || []).flatMap(c => c.articulosDetalle || []);
    const productosResumen = window.resumenProductosVenta ? window.resumenProductosVenta(todosLosArticulos, 8) : '-';

    const filas = movimientos.length
        ? movimientos.map(m => {
            const tipoColor = m.tipo === 'Enganche' ? { bg: '#fce7f3', fg: '#831843' } : { bg: '#dbeafe', fg: '#1e40af' };
            return `
                <tr style="border-bottom:1px solid #e2e8f0;">
                    <td style="padding:10px; border:1px solid #cbd5e1; font-size:12px; white-space:nowrap;">${m.fecha}</td>
                    <td style="padding:10px; border:1px solid #cbd5e1; max-width:220px;">
                        ${m.producto}
                        <br><small style="color:#94a3b8; cursor:pointer;" onclick="abrirDetalleVentaECC('${_escCuenta(m.folio)}')">Ver folio →</small>
                    </td>
                    <td style="padding:10px; text-align:center; border:1px solid #cbd5e1;"><span style="background:${tipoColor.bg}; color:${tipoColor.fg}; padding:3px 9px; border-radius:5px; font-size:11px; font-weight:bold;">${m.tipo}</span></td>
                    <td style="padding:10px; text-align:right; border:1px solid #cbd5e1; font-weight:bold; color:#065f46;">${_dinéroCuenta(m.monto)}</td>
                    <td style="padding:10px; text-align:center; border:1px solid #cbd5e1; font-size:12px; color:#64748b;">${_escCuenta(m.medio)}</td>
                </tr>`;
        }).join('')
        : `<tr><td colspan="5" style="padding:20px; text-align:center; color:#64748b; border:1px solid #cbd5e1;">Este cliente no tiene abonos registrados.</td></tr>`;

    return `
        <div style="background:#eff6ff; border:2px solid #0ea5e9; border-radius:10px; padding:16px; margin-bottom:18px;">
            <p style="margin:0 0 6px 0; font-size:11px; color:#0284c7; font-weight:bold; text-transform:uppercase;">🛋️ Lo que compró</p>
            <p style="margin:0 0 14px 0; font-size:15px; color:#0c4a6e;">${productosResumen}</p>
            <div style="display:flex; gap:28px; flex-wrap:wrap;">
                <div>
                    <span style="font-size:11px; color:#64748b; font-weight:bold; text-transform:uppercase;">Saldo del cliente</span><br>
                    <span style="font-size:22px; font-weight:900; color:${estado.totalSaldo > 0.01 ? '#b91c1c' : '#059669'};">${_dinéroCuenta(estado.totalSaldo)}</span>
                </div>
                <div>
                    <span style="font-size:11px; color:#64748b; font-weight:bold; text-transform:uppercase;">Pagos registrados</span><br>
                    <span style="font-size:22px; font-weight:900; color:#1e293b;">${movimientos.length}</span>
                </div>
            </div>
        </div>

        <h3 style="margin:0 0 12px 0; color:#1e293b; font-size:16px; font-weight:bold;">🧾 Todos los Abonos (combinados)</h3>
        <p style="margin:0 0 12px 0; color:#64748b; font-size:12px;">Todos los pagos del cliente juntos en una sola lista, sin separar por lugar de recepción.</p>
        <div style="overflow-x:auto;">
            <table style="width:100%; border-collapse:collapse; font-size:13px;">
                <thead>
                    <tr style="background:#1e40af; color:white; font-weight:bold;">
                        <th style="padding:10px; text-align:left; border:1px solid #cbd5e1;">Fecha</th>
                        <th style="padding:10px; text-align:left; border:1px solid #cbd5e1;">Producto</th>
                        <th style="padding:10px; text-align:center; border:1px solid #cbd5e1;">Tipo</th>
                        <th style="padding:10px; text-align:right; border:1px solid #cbd5e1;">Monto</th>
                        <th style="padding:10px; text-align:center; border:1px solid #cbd5e1;">Recibido en</th>
                    </tr>
                </thead>
                <tbody>${filas}</tbody>
            </table>
        </div>
    `;
}

// Dispatcher: decide cuál de las dos subopciones dibujar dentro de
// #eccTablaFoliosWrap según lo que haya elegido el usuario.
function _eccConstruirVistaActual(estado) {
    const vista = window._eccVistaActiva || 'resumen';
    return vista === 'detalleAbonos'
        ? _eccConstruirVistaDetalleAbonos(estado)
        : _eccConstruirBloqueTabla(estado, _eccObtenerFiltroSaldo());
}

// Refleja visualmente cuál de los dos botones de vista está activo.
function _eccActualizarBotonesVista(vista) {
    const btnResumen = document.getElementById('eccVistaBtnResumen');
    const btnDetalle = document.getElementById('eccVistaBtnDetalle');
    if (!btnResumen || !btnDetalle) return;
    const activo = { bg: '#1e40af', fg: 'white' };
    const inactivo = { bg: 'white', fg: '#1e40af' };
    const rResumen = vista === 'detalleAbonos' ? inactivo : activo;
    const rDetalle = vista === 'detalleAbonos' ? activo : inactivo;
    btnResumen.style.background = rResumen.bg;
    btnResumen.style.color = rResumen.fg;
    btnDetalle.style.background = rDetalle.bg;
    btnDetalle.style.color = rDetalle.fg;
}

// Cambia entre "Resumen por Folio" y "Detalle de Abonos" sin volver a
// pedir los datos -- ya están en window._estadoClienteActual.
window._eccCambiarVista = function(vista) {
    const estado = window._estadoClienteActual;
    const wrap = document.getElementById('eccTablaFoliosWrap');
    if (!estado || !wrap) return;
    window._eccVistaActiva = vista;
    _eccActualizarBotonesVista(vista);
    wrap.innerHTML = _eccConstruirVistaActual(estado);
};

function _eccConstruirBloqueTabla(estado, filtro) {
    const cuentasFiltradas = _eccFiltrarCuentasPorSaldo(estado.cuentas, filtro);
    const etiquetaFiltro = filtro === 'pendiente' ? 'con saldo pendiente' : filtro === 'saldada' ? 'saldadas' : 'totales';
    const filasHtml = cuentasFiltradas.length > 0
        ? cuentasFiltradas.map(c => _eccFilaFolio(c, estado.clienteNombre)).join('')
        : `<tr><td colspan="11" style="padding:20px; text-align:center; color:#64748b; border:1px solid #cbd5e1;">No hay folios ${etiquetaFiltro} para este cliente.</td></tr>`;

    return `
        <h3 style="margin:0 0 15px 0; color:#1e293b; font-size:16px; font-weight:bold;">📋 Detalle por Folio de Venta</h3>
        <p style="margin:0 0 12px 0; color:#64748b; font-size:12px;">Mostrando ${cuentasFiltradas.length} de ${estado.cuentas.length} folios (${etiquetaFiltro}). Da clic en un folio para ver su historial completo de abonos.</p>
        <div style="overflow-x:auto;">
            <table style="width:100%; border-collapse:collapse; font-size:13px;">
                <thead>
                    <tr style="background:#1e40af; color:white; font-weight:bold;">
                        <th style="padding:12px; text-align:left; border:1px solid #cbd5e1;">Folio</th>
                        <th style="padding:12px; text-align:left; border:1px solid #cbd5e1;">Producto(s)</th>
                        <th style="padding:12px; text-align:center; border:1px solid #cbd5e1;">Fecha Venta</th>
                        <th style="padding:12px; text-align:right; border:1px solid #cbd5e1;">Total Venta</th>
                        <th style="padding:12px; text-align:right; border:1px solid #cbd5e1;">Saldo</th>
                        <th style="padding:12px; text-align:center; border:1px solid #cbd5e1;">Plazo</th>
                        <th style="padding:12px; text-align:center; border:1px solid #cbd5e1;">Días</th>
                        <th style="padding:12px; text-align:center; border:1px solid #cbd5e1;">Abonos</th>
                        <th style="padding:12px; text-align:center; border:1px solid #cbd5e1;">Último Abono</th>
                        <th style="padding:12px; text-align:center; border:1px solid #cbd5e1;">Estatus</th>
                        <th style="padding:12px; text-align:center; border:1px solid #cbd5e1;">Cobranza</th>
                    </tr>
                </thead>
                <tbody>
                    ${filasHtml}
                </tbody>
            </table>
        </div>
    `;
}

// Re-renderiza SOLO la tabla de folios cuando cambia el filtro, sin perder el resto del reporte
window._eccAplicarFiltroSaldo = function() {
    const estado = window._estadoClienteActual;
    const wrap = document.getElementById('eccTablaFoliosWrap');
    if (!estado || !wrap) return;
    // Este filtro es por folio -- si el usuario estaba viendo el detalle
    // de abonos combinados, lo regresamos a "Resumen por Folio" para que
    // el filtro tenga efecto visible.
    window._eccVistaActiva = 'resumen';
    _eccActualizarBotonesVista('resumen');
    wrap.innerHTML = _eccConstruirBloqueTabla(estado, _eccObtenerFiltroSaldo());
};

window.generarEstadoCuentaClienteConsolidado = function() {
    try {
        let clienteId = document.getElementById('eccClienteId')?.value || '';
        let clienteNombre = document.getElementById('eccClienteNombre')?.value || '';

        // 🛟 Respaldo: si por alguna razón los campos ocultos no se llenaron
        // pero sí hay un cliente elegido en el buscador, lo usamos igual en
        // vez de mostrar "Selecciona un cliente" con uno ya seleccionado.
        if (!clienteId && !clienteNombre && window._eccClienteSeleccionado) {
            clienteId = window._eccClienteSeleccionado.id ?? '';
            clienteNombre = window._eccClienteSeleccionado.nombre || '';
        }

        if (!clienteId && !clienteNombre) {
            alert('⚠️ Selecciona un cliente primero.');
            return;
        }

        const estado = window.obtenerEstadoClienteConsolidado(clienteId, clienteNombre);

        if (!estado.existe) {
            alert('❌ No se encontraron cuentas para este cliente.');
            return;
        }

        const contenidoReporte = document.getElementById('contenidoReporteECC');
        if (!contenidoReporte) return;
    
    // Guardar estado global para impresión
    window._estadoClienteActual = estado;
    // Cada vez que se genera el reporte de un cliente, arrancamos en
    // "Resumen por Folio" (vista de siempre); el usuario elige si quiere
    // cambiar a "Detalle de Abonos".
    window._eccVistaActiva = 'resumen';
    
    // Mostrar botones de impresión
    const btnGroup = document.getElementById('btnGroupImpresionECC');
    if (btnGroup) btnGroup.style.display = 'flex';
    
    const colorEstado = estado.colorEstatus;
    
    const abonosPorFolio = {};
    estado.cuentas.forEach(c => {
        abonosPorFolio[c.folio] = c;
    });

    // Observaciones generales de cartera (una por cuenta/folio) — siempre
    // visibles arriba del estado de cuenta, sin necesidad de abrir nada.
    const observacionesCliente = window.CxcNotas
        ? window.CxcNotas.observacionesDe(estado.cuentas.map(c => c.folio))
        : [];
    const bloqueObservaciones = observacionesCliente.length ? `
        <div style="margin-bottom:20px; padding:16px; background:#fef3c7; border:2px solid #f59e0b; border-radius:8px;">
            <p style="margin:0 0 8px 0; font-size:12px; color:#92400e; font-weight:bold; text-transform:uppercase;">📝 Observaciones de Cartera</p>
            ${observacionesCliente.map(o => `<p style="margin:4px 0; font-size:14px; color:#78350f;"><strong>${_escCuenta(o.folio)}:</strong> ${_escCuenta(o.texto)}</p>`).join('')}
        </div>` : '';

    const html = `
    <div style="background:white; border-radius:12px; padding:30px; box-shadow:0 4px 6px rgba(0,0,0,0.1);">
        
        <!-- ENCABEZADO -->
        <div style="display:flex; justify-content:space-between; align-items:start; margin-bottom:30px; border-bottom:3px solid #1e40af; padding-bottom:20px;">
            <div style="display:flex; align-items:center; gap:14px;">
                <img src="img/Logo.svg" alt="Mi Pueblito" style="width:62px; height:62px; object-fit:contain;" onerror="this.style.display='none'">
                <div>
                    <h2 style="margin:0 0 5px 0; color:#1e293b; font-size:24px;">📊 ESTADO DE CUENTA CONSOLIDADO</h2>
                    <p style="margin:5px 0 0 0; color:#64748b; font-size:13px;">Fecha de Generación: ${_fechaCortaCuenta(new Date())}</p>
                </div>
            </div>
            <div style="text-align:right;">
                <div style="background:${colorEstado}; color:white; padding:12px 20px; border-radius:8px; font-weight:bold; font-size:16px; margin-bottom:10px;">
                    ${estado.estadoEstatus}
                </div>
            </div>
        </div>
        
        <!-- DATOS DEL CLIENTE -->
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:20px; margin-bottom:30px; padding:20px; background:#f1f5f9; border-radius:8px;">
            <div>
                <p style="margin:0 0 8px 0; font-size:12px; color:#64748b; font-weight:bold; text-transform:uppercase;">Cliente</p>
                <p style="margin:0; font-size:16px; color:#1e293b; font-weight:bold;">${_escCuenta(estado.clienteNombre)}</p>
            </div>
            <div>
                <p style="margin:0 0 8px 0; font-size:12px; color:#64748b; font-weight:bold; text-transform:uppercase;">Teléfono</p>
                <p style="margin:0; font-size:16px; color:#1e293b;">${_escCuenta(estado.clienteTelefono)}</p>
            </div>
            <div style="grid-column:1/-1;">
                <p style="margin:0 0 8px 0; font-size:12px; color:#64748b; font-weight:bold; text-transform:uppercase;">Dirección</p>
                <p style="margin:0; font-size:14px; color:#1e293b;">${_escCuenta(estado.clienteDireccion)}</p>
            </div>
        </div>

        ${bloqueObservaciones}

        <!-- MÉTRICAS CONSOLIDADAS -->
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:15px; margin-bottom:30px;">
            <div style="background:#eff6ff; border:2px solid #0ea5e9; border-radius:8px; padding:15px;">
                <p style="margin:0 0 5px 0; font-size:11px; color:#0284c7; font-weight:bold; text-transform:uppercase;">Total Vendido</p>
                <p style="margin:0; font-size:22px; color:#0c4a6e; font-weight:bold;">${_dinéroCuenta(estado.totalVendido)}</p>
            </div>
            
            <div style="background:#f0fdf4; border:2px solid #10b981; border-radius:8px; padding:15px;">
                <p style="margin:0 0 5px 0; font-size:11px; color:#059669; font-weight:bold; text-transform:uppercase;">Total Abonado</p>
                <p style="margin:0; font-size:22px; color:#065f46; font-weight:bold;">${_dinéroCuenta(estado.totalAbonado)}</p>
            </div>
            
            <div style="background:#fef2f2; border:2px solid #dc2626; border-radius:8px; padding:15px;">
                <p style="margin:0 0 5px 0; font-size:11px; color:#dc2626; font-weight:bold; text-transform:uppercase;">Saldo Pendiente</p>
                <p style="margin:0; font-size:22px; color:#7f1d1d; font-weight:bold;">${_dinéroCuenta(estado.totalSaldo)}</p>
            </div>
            
            <div style="background:#fef3c7; border:2px solid #f59e0b; border-radius:8px; padding:15px;">
                <p style="margin:0 0 5px 0; font-size:11px; color:#b45309; font-weight:bold; text-transform:uppercase;">% Pagado</p>
                <p style="margin:0; font-size:22px; color:#78350f; font-weight:bold;">${estado.porcentajePago}%</p>
            </div>
        </div>
        
        <!-- ANÁLISIS DE PAGO -->
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:15px; margin-bottom:30px; padding:20px; background:#f8fafc; border-radius:8px; border:1px solid #cbd5e1;">
            <div>
                <p style="margin:0 0 8px 0; font-size:12px; color:#475569; font-weight:bold; text-transform:uppercase;">Antigüedad de Deuda</p>
                <p style="margin:0; font-size:18px; color:#1e293b; font-weight:bold;">${estado.diasAntiguo} días</p>
            </div>
            <div>
                <p style="margin:0 0 8px 0; font-size:12px; color:#475569; font-weight:bold; text-transform:uppercase;">Frecuencia de Pago</p>
                <p style="margin:0; font-size:18px; color:#1e293b; font-weight:bold;">${estado.frecuenciaPago}</p>
            </div>
            <div>
                <p style="margin:0 0 8px 0; font-size:12px; color:#475569; font-weight:bold; text-transform:uppercase;">Próximo Cobro (Estimado)</p>
                <p style="margin:0; font-size:18px; color:#1e293b; font-weight:bold;">${estado.proximaFecha}</p>
            </div>
            <div>
                <p style="margin:0 0 8px 0; font-size:12px; color:#475569; font-weight:bold; text-transform:uppercase;">Total de Operaciones</p>
                <p style="margin:0; font-size:18px; color:#1e293b; font-weight:bold;">${estado.cuentas.length} folios</p>
            </div>
        </div>
        
        <!-- SUBOPCIÓN: Resumen por Folio (de siempre) vs Detalle de Abonos combinados (nuevo) -->
        <div style="display:flex; gap:10px; margin-bottom:16px; flex-wrap:wrap; align-items:center;">
            <span style="font-size:12px; font-weight:bold; color:#475569; text-transform:uppercase;">Ver:</span>
            <button id="eccVistaBtnResumen" onclick="window._eccCambiarVista('resumen')"
                    style="padding:9px 16px; border-radius:8px; border:2px solid #1e40af; background:#1e40af; color:white; font-weight:bold; cursor:pointer; font-size:12px;">
                📋 Resumen por Folio
            </button>
            <button id="eccVistaBtnDetalle" onclick="window._eccCambiarVista('detalleAbonos')"
                    style="padding:9px 16px; border-radius:8px; border:2px solid #1e40af; background:white; color:#1e40af; font-weight:bold; cursor:pointer; font-size:12px;">
                🧾 Detalle de Abonos
            </button>
        </div>

        <!-- CONTENIDO DE LA SUBOPCIÓN SELECCIONADA -->
        <div id="eccTablaFoliosWrap" style="margin-bottom:30px;">
            ${_eccConstruirVistaActual(estado)}
        </div>
        
        <div style="text-align:center; padding:20px; border-top:2px solid #e2e8f0; margin-top:30px; color:#64748b; font-size:12px;">
            Reporte generado automáticamente por el sistema | Mueblaría Mi Pueblito
        </div>
    </div>
    `;
    
        contenidoReporte.innerHTML = html;
    } catch (err) {
        // Antes esto fallaba en silencio y el botón parecía "no hacer nada".
        // Ahora, si algo truena, se ve el error en consola y una alerta.
        console.error('Error al generar Estado de Cuenta Consolidado:', err);
        alert('⚠️ Ocurrió un error al generar el reporte: ' + (err?.message || err));
    }
};

window.abrirDetalleVentaECC = function(folio) {
    if (typeof window.abrirEstadoCuentaFolio === 'function') {
        return window.abrirEstadoCuentaFolio(folio);
    }
    alert(`📄 Detalle de folio: ${folio}\n\nEl modulo de estado por folio no esta disponible.`);
};

window.imprimirPdfEstadoCuentaCliente = function() {
    if (!window._estadoClienteActual) return alert('⚠️ Genera un reporte primero.');
    const estado = window._estadoClienteActual;
    const contenido = document.getElementById('contenidoReporteECC');
    if (!contenido) return;
    const cuentasImprimir = _eccFiltrarCuentasPorSaldo(estado.cuentas, _eccObtenerFiltroSaldo());
    
    const htmlDoc = `
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="UTF-8">
        <title>Estado de Cuenta - ${estado.clienteNombre}</title>
        <style>
            * { margin:0; padding:0; box-sizing:border-box; }
            body { font-family:Arial, sans-serif; color:#1e293b; background:white; padding:20px; }
            .contenedor { max-width:800px; margin:0 auto; }
            h1 { font-size:20px; text-align:center; margin-bottom:5px; border-bottom:3px solid #1e40af; padding-bottom:15px; }
            .fecha { text-align:center; color:#64748b; font-size:12px; margin-bottom:20px; }
            .cliente-info { background:#f1f5f9; padding:15px; border-radius:8px; margin-bottom:20px; }
            .cliente-info p { margin:5px 0; }
            .metricas { display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:20px; }
            .metrica { border:2px solid #cbd5e1; padding:10px; border-radius:6px; }
            .metrica-label { font-size:10px; color:#64748b; font-weight:bold; text-transform:uppercase; }
            .metrica-valor { font-size:16px; font-weight:bold; color:#1e293b; margin-top:5px; }
            table { width:100%; border-collapse:collapse; margin:20px 0; font-size:12px; }
            th { background:#1e40af; color:white; padding:8px; text-align:left; font-weight:bold; border:1px solid #cbd5e1; }
            td { padding:8px; border-bottom:1px solid #e2e8f0; border-left:1px solid #cbd5e1; border-right:1px solid #cbd5e1; }
            tr:nth-child(even) { background:#f8fafc; }
            @media print {
                body { margin:0; padding:0; }
                .contenedor { margin:0; padding:0; }
                * { box-shadow:none !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            }
        </style>
    </head>
    <body>
        <div class="contenedor">
            <div style="text-align:center; margin-bottom:10px;">
                <img src="img/Logo.svg" alt="Mi Pueblito" style="width:62px; height:62px; object-fit:contain;" onerror="this.style.display='none'">
            </div>
            <h1>📊 ESTADO DE CUENTA CONSOLIDADO</h1>
            <div class="fecha">Fecha de Emisión: ${_fechaCortaCuenta(new Date())}</div>
            
            <div class="cliente-info">
                <p><strong>Cliente:</strong> ${_escCuenta(estado.clienteNombre)}</p>
                <p><strong>Teléfono:</strong> ${_escCuenta(estado.clienteTelefono)}</p>
                <p><strong>Dirección:</strong> ${_escCuenta(estado.clienteDireccion)}</p>
            </div>
            
            <div class="metricas">
                <div class="metrica"><div class="metrica-label">Total Vendido</div><div class="metrica-valor">${_dinéroCuenta(estado.totalVendido)}</div></div>
                <div class="metrica"><div class="metrica-label">Total Abonado</div><div class="metrica-valor" style="color:#059669;">${_dinéroCuenta(estado.totalAbonado)}</div></div>
                <div class="metrica"><div class="metrica-label">Saldo Pendiente</div><div class="metrica-valor" style="color:#dc2626;">${_dinéroCuenta(estado.totalSaldo)}</div></div>
                <div class="metrica"><div class="metrica-label">Estatus Global</div><div class="metrica-valor">${estado.estadoEstatus}</div></div>
            </div>
            
            ${window._eccVistaActiva === 'detalleAbonos' ? _eccBloquePdfDetalleAbonos(estado) : `
            <table>
                <thead>
                    <tr>
                        <th>Folio</th>
                        <th style="text-align:center;">Fecha</th>
                        <th style="text-align:right;">Total</th>
                        <th style="text-align:right;">Saldo</th>
                        <th style="text-align:center;">Plazo</th>
                        <th style="text-align:center;">Días</th>
                        <th style="text-align:center;">Estatus</th>
                    </tr>
                </thead>
                <tbody>
                    ${cuentasImprimir.map(c => `
                        <tr>
                            <td><strong>${_escCuenta(c.folio)}</strong></td>
                            <td style="text-align:center;">${c.fechaVentaCorta}</td>
                            <td style="text-align:right;">${_dinéroCuenta(c.totalVenta)}</td>
                            <td style="text-align:right; font-weight:bold; color:${c.saldo > 0 ? '#dc2626' : '#059669'};">${_dinéroCuenta(c.saldo)}</td>
                            <td style="text-align:center; font-size:11px;">${_escCuenta(c.plazoTexto)}</td>
                            <td style="text-align:center;">${c.diasAntiguo}</td>
                            <td style="text-align:center;">${c.estado}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>

            <h1 style="margin-top:40px; border-top:3px solid #1e40af; padding-top:20px;">📜 Historial Completo por Folio</h1>
            ${cuentasImprimir.map(c => `
                <div style="margin-top:22px; border:1px solid #cbd5e1; border-radius:8px; padding:16px; page-break-inside:avoid;">
                    <p style="margin:0 0 6px 0; font-size:14px;"><strong>Folio ${_escCuenta(c.folio)}</strong> &nbsp;|&nbsp; Venta: ${c.fechaVentaCorta} &nbsp;|&nbsp; Plazo: ${_escCuenta(c.plazoTexto)} &nbsp;|&nbsp; Estatus: ${_escCuenta(c.estado)}</p>
                    <p style="margin:0 0 10px 0; font-size:12px; color:#475569;">Total venta: <strong>${_dinéroCuenta(c.totalVenta)}</strong> &nbsp;|&nbsp; Enganche: ${_dinéroCuenta(c.enganche)} &nbsp;|&nbsp; Saldo actual: <strong style="color:${c.saldo > 0 ? '#dc2626' : '#059669'};">${_dinéroCuenta(c.saldo)}</strong></p>

                    ${c.articulosDetalle.length ? `
                    <p style="margin:10px 0 4px 0; font-size:12px; font-weight:bold; color:#1e293b;">Productos</p>
                    <table style="margin:0 0 10px 0;">
                        <thead><tr><th>Producto</th><th style="text-align:center;">Cant.</th><th style="text-align:right;">Precio contado</th></tr></thead>
                        <tbody>
                            ${c.articulosDetalle.map(a => `<tr><td>${_escCuenta(a.nombre)}</td><td style="text-align:center;">${a.cantidad}</td><td style="text-align:right;">${_dinéroCuenta(a.precio)}</td></tr>`).join('')}
                        </tbody>
                    </table>` : ''}

                    <p style="margin:10px 0 4px 0; font-size:12px; font-weight:bold; color:#1e293b;">Historial de abonos</p>
                    <table style="margin:0;">
                        <thead><tr><th>#</th><th style="text-align:center;">Fecha</th><th>Medio</th><th style="text-align:right;">Importe</th><th style="text-align:right;">Saldo después</th></tr></thead>
                        <tbody>
                            ${c.abonosDetalle.length ? c.abonosDetalle.map(a => `<tr><td>${a.numero}</td><td style="text-align:center;">${a.fecha}</td><td>${_escCuenta(a.medio)}</td><td style="text-align:right;">${_dinéroCuenta(a.monto)}</td><td style="text-align:right;">${_dinéroCuenta(a.saldoDespues)}</td></tr>`).join('') : `<tr><td colspan="5" style="text-align:center; color:#64748b;">Sin abonos registrados.</td></tr>`}
                        </tbody>
                    </table>
                </div>
            `).join('')}
            `}
            
            <p style="text-align:center; margin-top:40px; font-size:11px; color:#64748b;">
                Mueblería Mi Pueblito | Documento Informativo de Saldo
            </p>
        </div>
    </body>
    </html>`;

    if (window.TicketService?.openDocument) {
        window.TicketService.openDocument(htmlDoc, { title: `Estado Cuenta ${estado.clienteNombre}`, filename: `estado_cuenta_consolidado_${estado.clienteNombre}`, pageSize: 'letter', autoPrint: true });
    } else {
        const win = window.open('', '_blank');
        win.document.write(htmlDoc);
        win.document.close();
        win.focus();
        setTimeout(() => win.print(), 500);
    }
};

window.imprimirTicketEstadoCuentaCliente = function() {
    if (!window._estadoClienteActual) return alert('⚠️ Genera un reporte primero.');
    const estado = window._estadoClienteActual;
    const cuentasImprimir = _eccFiltrarCuentasPorSaldo(estado.cuentas, _eccObtenerFiltroSaldo());
    
    const lineasCuentas = cuentasImprimir.map(c => `
        <div><b>FOLIO: ${c.folio}</b></div>
        <div style="display:flex; justify-content:space-between;"><span>Fecha venta:</span><span>${c.fechaVentaCorta}</span></div>
        <div style="display:flex; justify-content:space-between;"><span>Plazo:</span><span>${_escCuenta(c.plazoTexto)}</span></div>
        <div style="display:flex; justify-content:space-between;"><span>Total:</span><span>${_dinéroCuenta(c.totalVenta)}</span></div>
        <div style="display:flex; justify-content:space-between;"><span>Enganche:</span><span>${_dinéroCuenta(c.enganche)}</span></div>
        <div style="display:flex; justify-content:space-between;"><span>Saldo:</span><span style="font-weight:bold;">${_dinéroCuenta(c.saldo)}</span></div>
        <div style="display:flex; justify-content:space-between;"><span>Estatus:</span><span>${c.estado}</span></div>
        ${c.articulosDetalle.length ? `<div style="margin-top:3px;"><u>Productos:</u></div>${c.articulosDetalle.map(a => `<div style="display:flex; justify-content:space-between;"><span>${_escCuenta(a.nombre)} x${a.cantidad}</span><span>${_dinéroCuenta(a.precio)}</span></div>`).join('')}` : ''}
        <div style="margin-top:3px;"><u>Historial de abonos:</u></div>
        ${c.abonosDetalle.length ? c.abonosDetalle.map(a => `<div style="display:flex; justify-content:space-between;"><span>${a.numero}. ${a.fecha} (${_escCuenta(a.medio)})</span><span>${_dinéroCuenta(a.monto)}</span></div>`).join('') : `<div>Sin abonos registrados.</div>`}
        <hr style="border-top:1px dashed #ccc; margin:4px 0;">
    `).join('');

    const ticketHTML = `<!DOCTYPE html>
    <html lang="es">
    <head>
        <meta charset="UTF-8">
        <style>
            @page { size: 80mm auto; margin: 0; }
            body { font-family: 'Courier New', monospace; font-size: 11px; width: 72mm; margin: 4mm auto; color: #000; background: #fff; line-height:1.2; }
            .centro { text-align: center; }
            .negrita { font-weight: bold; }
            hr { border: none; border-top: 1px dashed #000; margin: 6px 0; }
            .no-print { background: #eee; padding: 10px; text-align: center; margin-bottom: 10px; }
            @media print { .no-print { display: none !important; } }
        </style>
    </head>
    <body>
    <div id="ticket-contenido">
        <div class="no-print"><button onclick="window.print()" style="padding:10px; font-weight:bold;">IMPRIMIR TICKET</button></div>
        <div class="centro">
            <img src="img/Logo.svg" alt="Mi Pueblito" style="width:50px; height:50px; object-fit:contain;" onerror="this.style.display='none'">
            <div class="negrita" style="font-size:14px;">MUEBLERÍA MI PUEBLITO</div>
            <div class="negrita" style="font-size:12px; margin-top:4px;">ESTADO DE CUENTA<br>CONSOLIDADO</div>
            <div style="font-size:10px; margin-top:3px;">Emisión: ${_fechaCortaCuenta(new Date())}</div>
        </div>
        <hr>
        <div><b>CLIENTE:</b> ${_escCuenta(estado.clienteNombre)}</div>
        ${estado.clienteTelefono !== '-' ? `<div><b>TEL:</b> ${_escCuenta(estado.clienteTelefono)}</div>` : ''}
        <hr>
        <div class="centro negrita" style="margin-bottom:4px;">RESUMEN GLOBAL</div>
        <div style="display:flex; justify-content:space-between;"><span>Total Vendido:</span><span>${_dinéroCuenta(estado.totalVendido)}</span></div>
        <div style="display:flex; justify-content:space-between;"><span>Total Abonado:</span><span>${_dinéroCuenta(estado.totalAbonado)}</span></div>
        <div style="display:flex; justify-content:space-between;" class="negrita"><span>SALDO ACTUAL:</span><span>${_dinéroCuenta(estado.totalSaldo)}</span></div>
        <div style="display:flex; justify-content:space-between; margin-top:4px;"><span>Estatus:</span><span>${estado.estadoEstatus}</span></div>
        <hr>
        <div class="centro negrita" style="margin-bottom:6px;">DETALLE POR FOLIO</div>
        ${window._eccVistaActiva === 'detalleAbonos' ? _eccBloqueTicketDetalleAbonos(estado) : lineasCuentas}
        <div class="centro" style="margin-top:12px; font-size:9px;">Documento informativo de saldos.</div>
    </div>
    </body>
    </html>`;

    if (window.TicketService?.openHtml) {
        window.TicketService.openHtml(ticketHTML, { title: `Estado Cuenta ${estado.clienteNombre}`, filename: `ticket_ecc_${estado.clienteNombre}` });
    } else {
        const win = window.open('', '_blank');
        win.document.write(ticketHTML);
        win.document.close();
        win.focus();
    }
};

// 📱 Tarjeta de folio para la imagen de tablet: en vez de una tabla de 10
// columnas (ilegible en una pantalla angosta), cada folio se muestra como
// una tarjeta apilada con pares etiqueta:valor y tipografía grande.
function _eccTarjetaFolioImagen(c) {
    const badge = _eccBadgeColores(c.estado);
    const filaDato = (label, valor, colorValor = '#1e293b', negrita = true) => `
        <div style="display:flex; justify-content:space-between; align-items:baseline; padding:7px 0; border-bottom:1px solid #f1f5f9;">
            <span style="font-size:15px; color:#64748b;">${label}</span>
            <span style="font-size:17px; color:${colorValor}; ${negrita ? 'font-weight:bold;' : ''} text-align:right;">${valor}</span>
        </div>`;

    // 🛋️ Encabezado por PRODUCTO vendido (no por folio) -- es lo que
    // realmente identifica la venta para quien lee el reporte.
    const nombreProductos = c.articulosDetalle.length
        ? c.articulosDetalle.map(a => a.cantidad > 1 ? `${a.nombre} x${a.cantidad}` : a.nombre).join(' + ')
        : 'Producto no especificado';

    // Solo lo esencial por tarjeta: producto, fecha de venta, saldo y
    // último pago -- sin desglose de plazo/enganche/productos/abonos.
    return `
    <div style="background:white; border:2px solid #e2e8f0; border-radius:14px; padding:20px; margin-bottom:16px;">
        <div style="display:flex; justify-content:space-between; align-items:start; margin-bottom:6px; flex-wrap:wrap; gap:8px;">
            <span style="font-size:19px; font-weight:bold; color:#1e40af;">🛋️ ${_escCuenta(nombreProductos)}</span>
            <span style="background:${badge.bg}; color:${badge.color}; padding:6px 14px; border-radius:20px; font-weight:bold; font-size:13px; white-space:nowrap;">${c.estado}</span>
        </div>
        ${filaDato('Fecha de venta', c.fechaVentaCorta, '#1e293b', false)}
        ${filaDato('Saldo actual', _dinéroCuenta(c.saldo), c.saldo > 0.01 ? '#b91c1c' : '#059669')}
        ${filaDato('Último pago', c.ultimoAbono, '#1e293b', false)}
    </div>`;
}

// Fecha corta ("dd-mm-yyyy", ver _fechaCortaCuenta) -> Date, para poder
// comparar cuál es el pago más reciente entre varias cuentas.
function _eccParseFechaCorta(fechaCorta) {
    if (!fechaCorta || fechaCorta === '-') return null;
    const partes = String(fechaCorta).split('-');
    if (partes.length !== 3) return null;
    const [d, m, y] = partes.map(Number);
    if (!d || !m || !y) return null;
    const fecha = new Date(y, m - 1, d);
    return isNaN(fecha.getTime()) ? null : fecha;
}

// 🔎 Último pago registrado, buscando SOLO entre las cuentas activas
// (con saldo pendiente) del cliente -- sin importar el filtro de
// pantalla, para que el resumen siempre refleje el estado real.
function _eccUltimoPagoActivo(cuentas) {
    let mejor = null;
    (cuentas || []).forEach(c => {
        if (c.saldo <= 0.01) return; // solo cuentas activas
        const detalle = c.abonosDetalle || [];
        if (!detalle.length) return;
        const ultimo = detalle[detalle.length - 1];
        const fecha = _eccParseFechaCorta(ultimo.fecha);
        if (!fecha) return;
        if (!mejor || fecha > mejor.fecha) {
            mejor = { fecha, fechaTexto: ultimo.fecha, monto: ultimo.monto };
        }
    });
    return mejor;
}

// 📱 Construye el documento completo pensado para leerse cómodo en tablet:
// una sola columna, ancho angosto tipo pantalla vertical, tipografía grande
// y folios como tarjetas en vez de tabla comprimida (nada de "hoja carta").
// 🧾 Bloque PDF/A4 para la vista "Detalle de Abonos": mismo resumen de
// productos + saldo, luego la lista combinada de pagos (sin segmentar
// por ubicación de recepción, sin repetir Fecha Venta por fila).
function _eccBloquePdfDetalleAbonos(estado) {
    const movimientos = _eccMovimientosClienteCombinados(estado);
    const todosLosArticulos = (estado.cuentas || []).flatMap(c => c.articulosDetalle || []);
    const productosResumenTexto = window.resumenProductosVenta ? window.resumenProductosVenta(todosLosArticulos, 10) : '-';
    return `
        <div class="cliente-info" style="margin-top:10px;">
            <p style="font-size:12px; color:#0284c7; font-weight:bold; text-transform:uppercase; margin-bottom:6px;">🛋️ Lo que compró</p>
            <p style="margin:0;">${productosResumenTexto}</p>
        </div>

        <h1 style="margin-top:30px; border-top:3px solid #1e40af; padding-top:20px;">🧾 Todos los Abonos (combinados)</h1>
        <table>
            <thead>
                <tr>
                    <th>Fecha</th>
                    <th>Producto</th>
                    <th style="text-align:center;">Tipo</th>
                    <th style="text-align:right;">Monto</th>
                    <th style="text-align:center;">Recibido en</th>
                </tr>
            </thead>
            <tbody>
                ${movimientos.length ? movimientos.map(m => `
                    <tr>
                        <td style="text-align:center; white-space:nowrap;">${m.fecha}</td>
                        <td>${m.producto} <span style="color:#94a3b8; font-size:10px;">(Folio ${_escCuenta(m.folio)})</span></td>
                        <td style="text-align:center;">${_escCuenta(m.tipo)}</td>
                        <td style="text-align:right; font-weight:bold; color:#059669;">${_dinéroCuenta(m.monto)}</td>
                        <td style="text-align:center; font-size:11px;">${_escCuenta(m.medio)}</td>
                    </tr>
                `).join('') : `<tr><td colspan="5" style="text-align:center; color:#64748b;">Sin abonos registrados.</td></tr>`}
            </tbody>
        </table>
    `;
}

// 🧾 Bloque para el ticket térmico de la vista "Detalle de Abonos".
function _eccBloqueTicketDetalleAbonos(estado) {
    const movimientos = _eccMovimientosClienteCombinados(estado);
    const todosLosArticulos = (estado.cuentas || []).flatMap(c => c.articulosDetalle || []);
    const productosResumenTexto = window.resumenProductosVenta ? window.resumenProductosVenta(todosLosArticulos, 10) : '-';
    return `
        <div class="centro negrita" style="margin-bottom:4px;">LO QUE COMPRÓ</div>
        <div style="margin-bottom:6px;">${productosResumenTexto}</div>
        <hr>
        <div class="centro negrita" style="margin-bottom:6px;">TODOS LOS ABONOS</div>
        ${movimientos.length ? movimientos.map(m => `
            <div style="display:flex; justify-content:space-between;"><span>${m.fecha} (${_escCuenta(m.tipo)})</span><span>${_dinéroCuenta(m.monto)}</span></div>
            <div style="font-size:9px; color:#555; margin-bottom:3px;">${m.producto} · Folio ${_escCuenta(m.folio)} · ${_escCuenta(m.medio)}</div>
        `).join('') : `<div>Sin abonos registrados.</div>`}
    `;
}

// 📱 Versión tablet/PNG de la vista "Detalle de Abonos": tarjetas, sin
// tabla ancha de 10 columnas y sin segmentar por lugar de recepción.
function _eccConstruirHtmlImagenTabletDetalleAbonos(estado) {
    const movimientos = _eccMovimientosClienteCombinados(estado);
    const todosLosArticulos = (estado.cuentas || []).flatMap(c => c.articulosDetalle || []);
    const productosResumenTexto = window.resumenProductosVenta ? window.resumenProductosVenta(todosLosArticulos, 10) : '-';
    return `
    <div style="width:720px; background:#f8fafc; padding:26px; font-family:Arial, sans-serif;">
        <div style="background:white; border-radius:16px; padding:26px;">
            <div style="text-align:center; margin-bottom:20px;">
                <img src="img/Logo.svg" alt="Mi Pueblito" style="width:60px; height:60px; object-fit:contain;" onerror="this.style.display='none'">
                <h1 style="margin:10px 0 4px 0; font-size:24px; color:#1e293b;">📊 Estado de Cuenta</h1>
                <p style="margin:0; font-size:14px; color:#64748b;">Emitido: ${_fechaCortaCuenta(new Date())}</p>
                <div style="display:inline-block; margin-top:12px; background:${estado.colorEstatus}; color:white; padding:8px 22px; border-radius:20px; font-weight:bold; font-size:16px;">${estado.estadoEstatus}</div>
            </div>

            <div style="background:#eff6ff; border-radius:12px; padding:18px; margin-bottom:20px;">
                <p style="margin:0 0 4px 0; font-size:13px; color:#0284c7; font-weight:bold; text-transform:uppercase;">Cliente</p>
                <p style="margin:0 0 10px 0; font-size:22px; color:#0c4a6e; font-weight:bold;">${_escCuenta(estado.clienteNombre)}</p>
                ${estado.clienteTelefono !== '-' ? `<p style="margin:0 0 4px 0; font-size:16px; color:#1e293b;">📞 ${_escCuenta(estado.clienteTelefono)}</p>` : ''}
                ${estado.clienteDireccion !== '-' ? `<p style="margin:0; font-size:15px; color:#475569;">📍 ${_escCuenta(estado.clienteDireccion)}</p>` : ''}
            </div>

            <div style="background:#f0fdf4; border:2px solid #10b981; border-radius:12px; padding:18px; margin-bottom:20px;">
                <p style="margin:0 0 6px 0; font-size:13px; color:#059669; font-weight:bold; text-transform:uppercase;">🛋️ Lo que compró</p>
                <p style="margin:0; font-size:16px; color:#065f46;">${productosResumenTexto}</p>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:14px; margin-bottom:26px;">
                <div style="background:#fef2f2; border:2px solid #dc2626; border-radius:12px; padding:16px;">
                    <p style="margin:0 0 6px 0; font-size:13px; color:#dc2626; font-weight:bold; text-transform:uppercase;">Saldo Pendiente</p>
                    <p style="margin:0; font-size:24px; color:#7f1d1d; font-weight:bold;">${_dinéroCuenta(estado.totalSaldo)}</p>
                </div>
                <div style="background:#eff6ff; border:2px solid #0ea5e9; border-radius:12px; padding:16px;">
                    <p style="margin:0 0 6px 0; font-size:13px; color:#0284c7; font-weight:bold; text-transform:uppercase;">Pagos Registrados</p>
                    <p style="margin:0; font-size:24px; color:#0c4a6e; font-weight:bold;">${movimientos.length}</p>
                </div>
            </div>

            <h2 style="font-size:19px; color:#1e293b; margin:0 0 14px 0;">🧾 Todos los Abonos (combinados)</h2>
            ${movimientos.length ? movimientos.map(m => `
                <div style="border:1px solid #e2e8f0; border-radius:12px; padding:14px 16px; margin-bottom:10px;">
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
                        <div style="flex:1;">
                            <div style="font-size:15px; font-weight:bold; color:#0f172a;">${m.producto}</div>
                            <span style="display:inline-block; margin-top:5px; background:${m.tipo === 'Enganche' ? '#fce7f3' : '#dbeafe'}; color:${m.tipo === 'Enganche' ? '#831843' : '#1e40af'}; padding:3px 10px; border-radius:6px; font-size:12px; font-weight:bold;">${m.tipo}</span>
                        </div>
                        <div style="text-align:right;">
                            <div style="font-size:13px; color:#64748b;">${m.fecha}</div>
                            <div style="font-size:18px; font-weight:900; color:#059669; margin-top:2px;">${_dinéroCuenta(m.monto)}</div>
                        </div>
                    </div>
                    <div style="margin-top:8px; padding-top:8px; border-top:1px dashed #e2e8f0; font-size:13px; color:#475569;">Folio ${_escCuenta(m.folio)} · Recibido en: ${_escCuenta(m.medio)}</div>
                </div>
            `).join('') : `<p style="color:#94a3b8; font-size:15px;">Este cliente no tiene abonos registrados.</p>`}

            <p style="text-align:center; margin-top:14px; font-size:12px; color:#94a3b8;">Mueblería Mi Pueblito · Documento informativo de saldo</p>
        </div>
    </div>`;
}

function _eccConstruirHtmlImagenTablet(estado, cuentasImprimir) {
    const ultimoPago = _eccUltimoPagoActivo(estado.cuentas);
    return `
    <div style="width:720px; background:#f8fafc; padding:26px; font-family:Arial, sans-serif;">
        <div style="background:white; border-radius:16px; padding:26px;">
            <div style="text-align:center; margin-bottom:20px;">
                <img src="img/Logo.svg" alt="Mi Pueblito" style="width:60px; height:60px; object-fit:contain;" onerror="this.style.display='none'">
                <h1 style="margin:10px 0 4px 0; font-size:24px; color:#1e293b;">📊 Estado de Cuenta</h1>
                <p style="margin:0; font-size:14px; color:#64748b;">Emitido: ${_fechaCortaCuenta(new Date())}</p>
                <div style="display:inline-block; margin-top:12px; background:${estado.colorEstatus}; color:white; padding:8px 22px; border-radius:20px; font-weight:bold; font-size:16px;">${estado.estadoEstatus}</div>
            </div>

            <div style="background:#eff6ff; border-radius:12px; padding:18px; margin-bottom:20px;">
                <p style="margin:0 0 4px 0; font-size:13px; color:#0284c7; font-weight:bold; text-transform:uppercase;">Cliente</p>
                <p style="margin:0 0 10px 0; font-size:22px; color:#0c4a6e; font-weight:bold;">${_escCuenta(estado.clienteNombre)}</p>
                ${estado.clienteTelefono !== '-' ? `<p style="margin:0 0 4px 0; font-size:16px; color:#1e293b;">📞 ${_escCuenta(estado.clienteTelefono)}</p>` : ''}
                ${estado.clienteDireccion !== '-' ? `<p style="margin:0; font-size:15px; color:#475569;">📍 ${_escCuenta(estado.clienteDireccion)}</p>` : ''}
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:14px; margin-bottom:20px;">
                <div style="background:#eff6ff; border:2px solid #0ea5e9; border-radius:12px; padding:16px;">
                    <p style="margin:0 0 6px 0; font-size:13px; color:#0284c7; font-weight:bold; text-transform:uppercase;">Total Vendido</p>
                    <p style="margin:0; font-size:24px; color:#0c4a6e; font-weight:bold;">${_dinéroCuenta(estado.totalVendido)}</p>
                </div>
                <div style="background:#f0fdf4; border:2px solid #10b981; border-radius:12px; padding:16px;">
                    <p style="margin:0 0 6px 0; font-size:13px; color:#059669; font-weight:bold; text-transform:uppercase;">Total Abonado</p>
                    <p style="margin:0; font-size:24px; color:#065f46; font-weight:bold;">${_dinéroCuenta(estado.totalAbonado)}</p>
                </div>
                <div style="background:#fef2f2; border:2px solid #dc2626; border-radius:12px; padding:16px;">
                    <p style="margin:0 0 6px 0; font-size:13px; color:#dc2626; font-weight:bold; text-transform:uppercase;">Saldo Pendiente</p>
                    <p style="margin:0; font-size:24px; color:#7f1d1d; font-weight:bold;">${_dinéroCuenta(estado.totalSaldo)}</p>
                </div>
                <div style="background:#fef3c7; border:2px solid #f59e0b; border-radius:12px; padding:16px;">
                    <p style="margin:0 0 6px 0; font-size:13px; color:#b45309; font-weight:bold; text-transform:uppercase;">% Pagado</p>
                    <p style="margin:0; font-size:24px; color:#78350f; font-weight:bold;">${estado.porcentajePago}%</p>
                </div>
            </div>

            <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:12px; padding:16px; margin-bottom:26px;">
                <div style="display:flex; justify-content:space-between; padding:6px 0;"><span style="font-size:15px; color:#475569;">Antigüedad de deuda</span><span style="font-size:16px; font-weight:bold; color:#1e293b;">${estado.diasAntiguo} días</span></div>
                <div style="display:flex; justify-content:space-between; padding:6px 0;"><span style="font-size:15px; color:#475569;">Último pago</span><span style="font-size:16px; font-weight:bold; color:#1e293b;">${ultimoPago ? ultimoPago.fechaTexto : '-'}</span></div>
                <div style="display:flex; justify-content:space-between; padding:6px 0;"><span style="font-size:15px; color:#475569;">Importe pagado</span><span style="font-size:16px; font-weight:bold; color:#059669;">${ultimoPago ? _dinéroCuenta(ultimoPago.monto) : '-'}</span></div>
                <div style="display:flex; justify-content:space-between; padding:6px 0;"><span style="font-size:15px; color:#475569;">Total de operaciones</span><span style="font-size:16px; font-weight:bold; color:#1e293b;">${estado.cuentas.length} folio(s)</span></div>
            </div>

            <h2 style="font-size:19px; color:#1e293b; margin:0 0 14px 0;">📋 Detalle por Folio</h2>
            ${cuentasImprimir.length ? cuentasImprimir.map(_eccTarjetaFolioImagen).join('') : `<p style="color:#94a3b8; font-size:15px;">No hay folios para este filtro.</p>`}

            <p style="text-align:center; margin-top:14px; font-size:12px; color:#94a3b8;">Mueblería Mi Pueblito · Documento informativo de saldo</p>
        </div>
    </div>`;
}

// 🛡️ Versión tablet (720px) anterior: ya no se usa; "Guardar Imagen" genera la
// tarjeta de celular (390px) y la comparte. Se conserva por si se necesita revertir.
window._eccImagenTabletAnterior = function() {
    if (!window._estadoClienteActual) return alert('⚠️ Genera un reporte primero.');
    const estado = window._estadoClienteActual;
    const cuentasImprimir = _eccFiltrarCuentasPorSaldo(estado.cuentas, _eccObtenerFiltroSaldo());

    const btn = document.getElementById('btnImgECC');
    const txtOriginal = btn.innerHTML;
    btn.innerHTML = '⏳ Generando...';
    btn.disabled = true;

    // Cargar html2canvas dinámicamente si no existe
    const loadScript = (cb) => {
        if (typeof html2canvas !== 'undefined') return cb();
        const s = document.createElement('script');
        s.src = new URL('js/vendor/html2canvas.min.js', document.baseURI).href;
        s.onload = cb;
        s.onerror = () => { alert("Error al cargar motor de imágenes."); btn.innerHTML = txtOriginal; btn.disabled = false; };
        document.head.appendChild(s);
    };

    loadScript(() => {
        // 📱 Contenedor propio (angosto, una sola columna, tipografía grande)
        // pensado para leerse en tablet/celular -- ya no es un clon de la
        // vista de escritorio con tabla ancha tipo hoja carta.
        const wrap = document.createElement('div');
        wrap.style.position = 'absolute';
        wrap.style.left = '-9999px';
        wrap.style.top = '0';
        wrap.innerHTML = window._eccVistaActiva === 'detalleAbonos'
            ? _eccConstruirHtmlImagenTabletDetalleAbonos(estado)
            : _eccConstruirHtmlImagenTablet(estado, cuentasImprimir);
        document.body.appendChild(wrap);

        html2canvas(wrap, { scale: 2, backgroundColor: '#f8fafc', useCORS: true }).then(canvas => {
            const link = document.createElement('a');
            link.download = `Estado_Cuenta_${window._estadoClienteActual.clienteNombre.replace(/\s+/g, '_')}.png`;
            link.href = canvas.toDataURL('image/png');
            link.click();
        }).catch(e => {
            console.error("Error html2canvas:", e);
            alert('Hubo un error al generar la imagen.');
        }).finally(() => {
            wrap.remove();
            btn.innerHTML = txtOriginal;
            btn.disabled = false;
        });
    });
};

// ============================================================================
// 📱 IMAGEN PARA CELULAR / WHATSAPP
// ----------------------------------------------------------------------------
// Una sola columna de 390 px (el ancho de una pantalla de celular), sin tablas,
// letra de 14 a 36 px y cada folio como tarjeta con sus abonos apilados. Se
// renderiza a doble resolución (scale 3) para que se vea nítida al abrirla en
// WhatsApp. NO reemplaza la imagen tablet, el PDF carta ni el ticket.
// ============================================================================
function _eccCelAbonosHtml(c) {
    const filas = [];
    if (Number(c.enganche || 0) > 0.01) {
        filas.push({ fecha: c.fechaVentaCorta, medio: 'Enganche inicial', monto: Number(c.enganche), saldo: null });
    }
    (c.abonosDetalle || []).forEach(a => filas.push({ fecha: a.fecha, medio: a.medio, monto: a.monto, saldo: a.saldoDespues }));
    if (!filas.length) {
        return '<div style="font-size:15px; color:#94a3b8; padding:6px 0;">Sin abonos registrados</div>';
    }
    return filas.map(f => `
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; padding:9px 0; border-top:1px solid #f1f5f9;">
            <div style="min-width:0;">
                <div style="font-size:15px; font-weight:bold; color:#0f172a;">${_escCuenta(f.fecha)}</div>
                <div style="font-size:14px; color:#64748b; word-break:break-word;">${_escCuenta(f.medio)}</div>
            </div>
            <div style="text-align:right; white-space:nowrap;">
                <div style="font-size:18px; font-weight:900; color:#059669;">${_dinéroCuenta(f.monto)}</div>
                ${f.saldo !== null ? `<div style="font-size:14px; color:#64748b;">Saldo ${_dinéroCuenta(f.saldo)}</div>` : ''}
            </div>
        </div>`).join('');
}

function _eccCelTarjetaFolio(c) {
    const badge = _eccBadgeColores(c.estado);
    const producto = (c.articulosDetalle || []).length
        ? c.articulosDetalle.map(a => a.cantidad > 1 ? `${a.nombre} x${a.cantidad}` : a.nombre).join(' + ')
        : 'Producto no especificado';
    const dato = (label, valor, color = '#1e293b') => `
        <div style="display:flex; justify-content:space-between; align-items:baseline; padding:6px 0;">
            <span style="font-size:15px; color:#64748b;">${label}</span>
            <span style="font-size:17px; font-weight:bold; color:${color}; text-align:right;">${valor}</span>
        </div>`;
    return `
    <div style="background:white; border:1px solid #e2e8f0; border-radius:16px; padding:16px; margin-bottom:14px;">
        <div style="font-size:18px; font-weight:bold; color:#1e40af; line-height:1.25; word-break:break-word;">🛋️ ${_escCuenta(producto)}</div>
        <div style="margin:8px 0 6px 0;"><span style="background:${badge.bg}; color:${badge.color}; padding:5px 12px; border-radius:20px; font-weight:bold; font-size:14px;">${c.estado}</span></div>
        ${dato('Fecha de venta', _escCuenta(c.fechaVentaCorta))}
        ${dato('Total de la venta', _dinéroCuenta(c.totalVenta))}
        ${dato('Saldo actual', _dinéroCuenta(c.saldo), c.saldo > 0.01 ? '#b91c1c' : '#059669')}
        <div style="margin-top:8px; font-size:14px; font-weight:bold; color:#475569; text-transform:uppercase; letter-spacing:.03em;">Pagos</div>
        ${_eccCelAbonosHtml(c)}
    </div>`;
}

function _eccConstruirHtmlImagenCelular(estado, cuentasImprimir) {
    const pct = Math.max(0, Math.min(100, Number(estado.porcentajePago) || 0));
    const detalleAbonos = window._eccVistaActiva === 'detalleAbonos';

    let cuerpo;
    if (detalleAbonos) {
        const movs = _eccMovimientosClienteCombinados(estado);
        cuerpo = `
        <div style="font-size:18px; font-weight:bold; color:#1e293b; margin:0 0 10px 2px;">🧾 Todos los pagos</div>
        ${movs.length ? movs.map(m => `
            <div style="background:white; border:1px solid #e2e8f0; border-radius:14px; padding:13px 14px; margin-bottom:10px;">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
                    <div style="min-width:0;">
                        <div style="font-size:15px; font-weight:bold; color:#0f172a;">${_escCuenta(m.fecha)}</div>
                        <div style="font-size:14px; color:#64748b; word-break:break-word;">${_escCuenta(m.medio)}</div>
                    </div>
                    <div style="font-size:18px; font-weight:900; color:#059669; white-space:nowrap;">${_dinéroCuenta(m.monto)}</div>
                </div>
                <div style="margin-top:6px; font-size:14px; color:#475569; word-break:break-word;">${m.producto}</div>
            </div>`).join('') : '<p style="font-size:15px; color:#94a3b8;">Este cliente no tiene abonos registrados.</p>'}`;
    } else {
        cuerpo = `
        <div style="font-size:18px; font-weight:bold; color:#1e293b; margin:0 0 10px 2px;">📋 Detalle por compra</div>
        ${cuentasImprimir.length ? cuentasImprimir.map(_eccCelTarjetaFolio).join('') : '<p style="font-size:15px; color:#94a3b8;">No hay folios para este filtro.</p>'}`;
    }

    return `
    <div style="width:390px; background:#f1f5f9; padding:14px; font-family:Arial, Helvetica, sans-serif; box-sizing:border-box;">
        <div style="text-align:center; padding:6px 0 14px 0;">
            <img src="img/Logo.svg" alt="Mi Pueblito" style="width:46px; height:46px; object-fit:contain;" onerror="this.style.display='none'">
            <div style="font-size:15px; font-weight:bold; color:#475569; margin-top:4px;">Mueblería Mi Pueblito</div>
            <div style="font-size:22px; font-weight:900; color:#0f172a; margin-top:2px;">Estado de cuenta</div>
            <div style="font-size:14px; color:#64748b; margin-top:2px;">Emitido: ${_fechaCortaCuenta(new Date())}</div>
        </div>

        <div style="background:white; border-radius:16px; padding:16px; margin-bottom:14px;">
            <div style="font-size:14px; font-weight:bold; color:#0284c7; text-transform:uppercase;">Cliente</div>
            <div style="font-size:22px; font-weight:900; color:#0c4a6e; line-height:1.2; margin-top:2px; word-break:break-word;">${_escCuenta(estado.clienteNombre)}</div>
            <div style="margin-top:8px;"><span style="display:inline-block; background:${estado.colorEstatus}; color:white; padding:5px 14px; border-radius:20px; font-weight:bold; font-size:14px;">${estado.estadoEstatus}</span></div>
        </div>

        <div style="background:#fef2f2; border:2px solid #dc2626; border-radius:16px; padding:16px; margin-bottom:14px; text-align:center;">
            <div style="font-size:14px; font-weight:bold; color:#dc2626; text-transform:uppercase;">Saldo pendiente</div>
            <div style="font-size:36px; font-weight:900; color:#7f1d1d; margin-top:2px;">${_dinéroCuenta(estado.totalSaldo)}</div>
            <div style="height:12px; background:#fecaca; border-radius:8px; overflow:hidden; margin:12px 0 6px 0;"><div style="height:12px; width:${pct}%; background:#16a34a;"></div></div>
            <div style="font-size:15px; color:#475569;">Pagado ${pct}% · ${_dinéroCuenta(estado.totalAbonado)} de ${_dinéroCuenta(estado.totalVendido)}</div>
        </div>

        ${cuerpo}

        <div style="text-align:center; margin-top:10px; font-size:13px; color:#94a3b8;">Documento informativo de saldo</div>
    </div>`;
}

window.descargarImagenEstadoCuentaCliente = function() {
    return window.descargarImagenCelularEstadoCuentaCliente();
};

window.descargarImagenCelularEstadoCuentaCliente = function() {
    if (!window._estadoClienteActual) return alert('⚠️ Genera un reporte primero.');
    const estado = window._estadoClienteActual;
    const cuentasImprimir = _eccFiltrarCuentasPorSaldo(estado.cuentas, _eccObtenerFiltroSaldo());

    const btn = document.getElementById('btnImgECC') || document.getElementById('btnImgCelECC');
    const txtOriginal = btn ? btn.innerHTML : '';
    const restaurar = () => { if (btn) { btn.innerHTML = txtOriginal; btn.disabled = false; } };
    if (btn) { btn.innerHTML = '⏳ Generando...'; btn.disabled = true; }

    // 📱 Motor único (ImagenService): render 390px + compartir / carpeta / descarga.
    if (window.ImagenService) {
        const nombreBase = `Estado_Cuenta_${String(estado.clienteNombre || 'cliente').replace(/\s+/g, '_')}`;
        window.ImagenService.renderDocumento(_eccConstruirHtmlImagenCelular(estado, cuentasImprimir), {
            raizPropia: true, pulir: false, titulo: 'Estado de cuenta'
        }).then(lienzo => window.ImagenService.entregar(lienzo, nombreBase, {
            titulo: 'Estado de cuenta',
            texto: `Estado de cuenta - ${estado.clienteNombre}`,
            categoria: 'Estado de cuenta'
        })).catch(e => {
            console.error('Error imagen estado de cuenta (celular):', e);
            alert('Hubo un error al generar la imagen.');
        }).finally(restaurar);
        return;
    }

    const loadScript = (cb) => {
        if (typeof html2canvas !== 'undefined') return cb();
        const sc = document.createElement('script');
        sc.src = new URL('js/vendor/html2canvas.min.js', document.baseURI).href;
        sc.onload = cb;
        sc.onerror = () => { alert('Error al cargar motor de imágenes.'); restaurar(); };
        document.head.appendChild(sc);
    };

    loadScript(() => {
        const wrap = document.createElement('div');
        wrap.style.position = 'absolute';
        wrap.style.left = '-9999px';
        wrap.style.top = '0';
        wrap.innerHTML = _eccConstruirHtmlImagenCelular(estado, cuentasImprimir);
        document.body.appendChild(wrap);

        const nombreArchivo = `Estado_Cuenta_${String(estado.clienteNombre || 'cliente').replace(/\s+/g, '_')}.png`;
        const descargar = (canvas) => {
            const link = document.createElement('a');
            link.download = nombreArchivo;
            link.href = canvas.toDataURL('image/png');
            link.click();
        };

        html2canvas(wrap.firstElementChild, { scale: 3, backgroundColor: '#f1f5f9', useCORS: true }).then(canvas => {
            // En celular se abre directo el menú de compartir (WhatsApp). Si el navegador no
            // soporta compartir archivos, o el usuario lo cancela/bloquea, se descarga la imagen.
            canvas.toBlob(async (blob) => {
                try {
                    const archivo = blob ? new File([blob], nombreArchivo, { type: 'image/png' }) : null;
                    if (archivo && navigator.canShare && navigator.canShare({ files: [archivo] })) {
                        await navigator.share({ files: [archivo], title: 'Estado de cuenta', text: `Estado de cuenta - ${estado.clienteNombre}` });
                    } else {
                        descargar(canvas);
                    }
                } catch (e) {
                    if (e && e.name !== 'AbortError') descargar(canvas); // cancelar el menú no descarga
                } finally {
                    wrap.remove();
                    restaurar();
                }
            }, 'image/png');
        }).catch(e => {
            console.error('Error html2canvas (celular):', e);
            alert('Hubo un error al generar la imagen.');
            wrap.remove();
            restaurar();
        });
    });
};

// 🎯 FUNCIÓN DE INICIALIZACIÓN PARA VISTA
window.renderEstadoCuentaClienteConsolidado = function() {
    const cont = document.getElementById('contenidoEstadoCuentaCliente');
    if (!cont) return;
    
    window.renderEstadoCuentaClienteSelector();
};

console.log('✅ Módulo Estado de Cuenta Consolidado cargado.');
