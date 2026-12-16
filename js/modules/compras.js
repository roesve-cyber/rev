function _comprasAsegurarArray(valor) {
    if (Array.isArray(valor)) return valor;
    if (valor && Array.isArray(valor.data)) return valor.data;
    if (valor && typeof valor === 'object') {
        return Object.values(valor).filter(x => x && typeof x === 'object' && !Array.isArray(x));
    }
    return [];
}

function _comprasRequireAdmin(accion) {
    if (typeof window.esAdmin === 'function' && window.esAdmin()) return true;
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'ACCESO_DENEGADO',
            modulo: 'Compras',
            entidad: accion,
            detalle: `Intento sin permisos: ${accion}`,
            severidad: 'alerta'
        });
    }
    alert('Operacion restringida. Solo administrador puede continuar.');
    return false;
}

function _getOrdenesCompra() {
    return _comprasAsegurarArray(StorageService.get('ordenesCompra', []));
}

function _getConsignacionesActivas() {
    return _comprasAsegurarArray(StorageService.get('consignacionesActivas', []));
}

function _consigAbonos(c) {
    return _comprasAsegurarArray(c?.abonos || []);
}

function _consigImporte(c) {
    return Number(c?.total || 0) || (Number(c?.cantidadTotal || 0) * Number(c?.costoUnitario || 0));
}

function _comprasEscHTML(valor) {
    return String(valor ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[ch]));
}

function _comprasEscAttr(valor) {
    return _comprasEscHTML(valor).replace(/`/g, '&#96;');
}

function _comprasHoyInput() {
    return window.obtenerHoyInputMX
        ? window.obtenerHoyInputMX()
        : (window.getFechaLocalMX ? window.getFechaLocalMX(new Date()) : new Date().toISOString().split('T')[0]);
}

function _comprasFechaVista(fecha, fallback = '-') {
    if (window.formatearFechaVistaMX) return window.formatearFechaVistaMX(fecha, { fallback });
    if (window.formatearFechaCortaMX) return window.formatearFechaCortaMX(fecha);
    const d = fecha instanceof Date ? fecha : new Date(fecha);
    return isNaN(d.getTime()) ? fallback : d.toLocaleDateString('es-MX');
}

function _consigProveedorKey(c) {
    const proveedorId = c?.proveedorId;
    if (proveedorId !== undefined && proveedorId !== null && String(proveedorId).trim()) {
        return `id:${encodeURIComponent(String(proveedorId).trim())}`;
    }
    const nombre = String(c?.proveedor || 'SIN PROVEEDOR').trim().toUpperCase();
    return `nom:${encodeURIComponent(nombre || 'SIN PROVEEDOR')}`;
}

function _consigFolioLabel(c) {
    return String(c?.folioOrigen || c?.folio || c?.ordenCompraFolio || c?.compraFolio || c?.compraId || c?.consignacionId || c?.id || 'SIN FOLIO').trim() || 'SIN FOLIO';
}

function _consigFolioKeyFromParts(proveedorKey, folio) {
    return `${proveedorKey}|folio:${encodeURIComponent(String(folio || 'SIN FOLIO').trim() || 'SIN FOLIO')}`;
}

function _consigFolioKey(c) {
    return _consigFolioKeyFromParts(_consigProveedorKey(c), _consigFolioLabel(c));
}

function _getAnticiposConsignacion() {
    return _comprasAsegurarArray(StorageService.get('anticiposConsignacion', []));
}

function _registrarAnticipoConsignacionGlobal({ monto, cuentaId = null, cuenta = '', proveedor = '', proveedorId = null, fecha = '', nota = '', referencia = '', origen = 'ordenCompra', folioKey = null, folioOrigen = null, consignacionId = null }) {
    const valor = Number(monto || 0);
    if (valor <= 0.01) return false;
    const ref = String(referencia || '').trim();
    const anticipos = _getAnticiposConsignacion();
    if (ref && anticipos.some(a => String(a.referencia || a.idOperacion || '') === ref)) return false;
    const fechaFinal = fecha || (window.localISO ? window.localISO(new Date()) : new Date().toISOString());
    anticipos.push({
        id: Date.now() + Math.random(),
        fecha: fechaFinal,
        fechaStr: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date(fechaFinal)) : String(fechaFinal).slice(0, 10),
        monto: valor,
        cuentaId,
        cuenta,
        nota,
        proveedor,
        proveedorId,
        proveedorKey: _consigProveedorKey({ proveedor, proveedorId }),
        folioKey,
        folioOrigen,
        consignacionId,
        aplicado: 0,
        referencia: ref,
        origen
    });
    StorageService.set('anticiposConsignacion', anticipos);
    return true;
}

function _consigAnticiposDesdePagosOC(consignaciones, anticiposBase = []) {
    const folios = new Map();
    consignaciones.forEach(c => {
        const folio = _consigFolioLabel(c);
        if (!folio || folio === 'SIN FOLIO') return;
        if (!folios.has(folio)) folios.set(folio, c);
    });
    if (!folios.size) return [];

    const firma = (folio, fecha, monto, cuenta) => `${folio}|${String(fecha || '').slice(0, 19)}|${Number(monto || 0).toFixed(2)}|${String(cuenta || '').trim().toUpperCase()}`;
    const yaRegistrados = new Set(anticiposBase.map(a => firma(a.folioOrigen || a.folio, a.fecha, a.monto, a.cuenta || a.etiquetaCuenta || a.cuentaId)));
    const firmasOC = new Set();
    const resultado = [];

    _getOrdenesCompra().forEach(oc => {
        const folio = String(oc.folio || '').trim();
        if (!folios.has(folio)) return;
        const pagos = _comprasAsegurarArray(oc.pagos || []);
        const base = folios.get(folio);
        pagos.forEach((p, index) => {
            const monto = Number(p.monto || 0);
            if (monto <= 0.01) return;
            const cuenta = p.cuenta || p.etiquetaCuenta || p.cuentaId || 'Pago OC';
            const sig = firma(folio, p.fecha, monto, cuenta);
            firmasOC.add(sig);
            if (yaRegistrados.has(sig)) return;
            resultado.push({
                id: `OC-PAGO-${oc.id || folio}-${index}`,
                fecha: p.fecha || oc.fechaEmision || '',
                fechaStr: p.fechaStr || (p.fecha && window.formatearFechaCortaMX ? window.formatearFechaCortaMX(p.fecha) : ''),
                monto,
                cuenta,
                proveedor: oc.proveedorNombre || base.proveedor,
                proveedorId: oc.proveedorId || base.proveedorId || null,
                proveedorKey: _consigProveedorKey({ proveedor: oc.proveedorNombre || base.proveedor, proveedorId: oc.proveedorId || base.proveedorId || null }),
                folioOrigen: folio,
                folioKey: _consigFolioKey(base),
                consignacionId: base.consignacionId || base.id,
                referencia: `OC-PAGO-${oc.id || folio}-${index}`,
                origen: 'ordenCompraPago',
                legadoOC: true
            });
        });
    });

    _comprasAsegurarArray(StorageService.get('movimientosCaja', [])).forEach((m, index) => {
        const monto = Number(m.monto || 0);
        if (monto <= 0.01 || String(m.tipo || '').toLowerCase() !== 'egreso') return;
        const texto = `${m.concepto || ''} ${m.referencia || ''} ${m.idOperacion || ''}`;
        const folio = Array.from(folios.keys()).find(f => texto.includes(f));
        if (!folio) return;
        const cuenta = m.etiquetaCuenta || m.cuenta || m.medioPago || 'Movimiento caja';
        const sig = firma(folio, m.fecha, monto, cuenta);
        if (firmasOC.has(sig) || yaRegistrados.has(sig)) return;
        const base = folios.get(folio);
        resultado.push({
            id: `MOV-OC-${m.id || index}`,
            fecha: m.fecha || '',
            fechaStr: m.fecha && window.formatearFechaCortaMX ? window.formatearFechaCortaMX(m.fecha) : '',
            monto,
            cuenta,
            proveedor: base.proveedor,
            proveedorId: base.proveedorId || null,
            proveedorKey: _consigProveedorKey(base),
            folioOrigen: folio,
            folioKey: _consigFolioKey(base),
            consignacionId: base.consignacionId || base.id,
            referencia: m.referencia || `MOV-OC-${index}`,
            origen: 'movimientoCajaOC',
            legadoMovimiento: true
        });
    });

    return resultado;
}

function _consigAnticiposLegado(c) {
    return _consigAbonos(c).map(a => ({
        ...a,
        proveedor: c?.proveedor || '',
        proveedorId: c?.proveedorId || null,
        proveedorKey: _consigProveedorKey(c),
        folioOrigen: _consigFolioLabel(c),
        folioKey: _consigFolioKey(c),
        consignacionId: c?.consignacionId || c?.id,
        producto: c?.producto || '',
        legado: true
    }));
}

function _consigEsAnticipoAplicado(abono) {
    const txt = `${abono?.cuenta || ''} ${abono?.nota || ''} ${abono?.concepto || ''}`.toUpperCase();
    // Atrapa cualquier variación para evitar descuadres entre Anticipos y Pagos Reales
    return txt.includes('ANTICIPO') || txt.includes('SALDO A FAVOR');
}

function _consigCuentasRelacionadas(consignaciones) {
    const ids = new Set(consignaciones.map(c => String(c.consignacionId || c.id)));
    const proveedores = new Set(consignaciones.map(_consigProveedorKey));
    return _comprasAsegurarArray(StorageService.get('cuentasPorPagar', []))
        .filter(cxp => {
            if (cxp?.origenConsignacion) return true;
            if (cxp?.consignacionId && ids.has(String(cxp.consignacionId))) return true;
            return proveedores.has(_consigProveedorKey(cxp));
        });
}

function _consigResumenGlobal() {
    const consignaciones = _getConsignacionesActivas();
    const anticiposNuevos = _getAnticiposConsignacion();
    const anticiposLegado = consignaciones.flatMap(_consigAnticiposLegado);
    const anticiposDesdeOC = _consigAnticiposDesdePagosOC(consignaciones, [...anticiposLegado, ...anticiposNuevos]);
    const anticipos = [...anticiposLegado, ...anticiposNuevos, ...anticiposDesdeOC];
    const cuentasCxp = _consigCuentasRelacionadas(consignaciones);
    const grupos = new Map();
    const folios = new Map();

    const ensure = (key, base = {}) => {
        if (!grupos.has(key)) {
            grupos.set(key, {
                key,
                proveedor: base.proveedor || 'Proveedor',
                proveedorId: base.proveedorId || null,
                consignaciones: [],
                anticipos: [],
                cuentasCxp: [],
                compraOriginal: 0,
                montoDevuelto: 0,
                inventarioPendiente: 0,
                vendidoReportado: 0,
                transferidoCxp: 0,
                saldoCxp: 0,
                pagadoPorVentas: 0,
                anticiposAplicados: 0,
                anticiposAplicadosCxp: 0,
                liquidadoPropio: 0,
                liquidadoPropioConAnticipo: 0,
                anticiposTotal: 0,
                saldoNeto: 0,
                folios: []
            });
        }
        return grupos.get(key);
    };

    const ensureFolio = (base = {}) => {
        const proveedorKey = base.proveedorKey || _consigProveedorKey(base);
        const folioOrigen = base.folioOrigen || base.folio || _consigFolioLabel(base);
        const key = base.folioKey || _consigFolioKeyFromParts(proveedorKey, folioOrigen);
        if (!folios.has(key)) {
            folios.set(key, {
                key,
                proveedorKey,
                proveedor: base.proveedor || 'Proveedor',
                proveedorId: base.proveedorId || null,
                folioOrigen,
                consignaciones: [],
                anticipos: [],
                cuentasCxp: [],
                compraOriginal: 0,
                montoDevuelto: 0,
                inventarioPendiente: 0,
                vendidoReportado: 0,
                pagadoPorVentas: 0,
                anticiposTotal: 0,
                anticiposAplicados: 0,
                anticiposAplicadosCxp: 0,
                liquidadoPropio: 0,
                liquidadoPropioConAnticipo: 0,
                saldoNeto: 0
            });
        }
        return folios.get(key);
    };

    const consignacionPorId = new Map();

    consignaciones.forEach(c => {
        const key = _consigProveedorKey(c);
        const g = ensure(key, c);
        const f = ensureFolio(c);
        consignacionPorId.set(String(c.consignacionId || c.id), c);
        g.consignaciones.push(c);
        g.compraOriginal += _consigImporte(c);
        const valorDevuelto = Number(c.cantidadDevuelta || 0) * Number(c.costoUnitario || 0);
        g.montoDevuelto = (g.montoDevuelto || 0) + valorDevuelto;
        f.montoDevuelto = (f.montoDevuelto || 0) + valorDevuelto;
        g.inventarioPendiente += Number(c.cantidadPendiente || 0) * Number(c.costoUnitario || 0);
        g.vendidoReportado += Number(c.montoVendidoReportado || 0);
        g.transferidoCxp += Number(c.montoTransferido || 0);
        g.anticiposAplicados += Number(c.montoAbonosAplicados || 0);
        // Piezas ya liquidadas al proveedor y que se quedaron como inventario propio.
        const valorPropio = Number(c.cantidadLiquidadaPropia || 0) * Number(c.costoUnitario || 0);
        g.liquidadoPropio += valorPropio;
        f.liquidadoPropio += valorPropio;

        f.consignaciones.push(c);
        f.compraOriginal += _consigImporte(c);
        f.inventarioPendiente += Number(c.cantidadPendiente || 0) * Number(c.costoUnitario || 0);
        f.vendidoReportado += Number(c.montoVendidoReportado || 0);
        f.anticiposAplicados += Number(c.montoAbonosAplicados || 0);
    });

    anticipos.forEach(a => {
        const key = a.proveedorKey || _consigProveedorKey(a);
        const g = ensure(key, a);
        const monto = Number(a.monto || 0);
        g.anticipos.push(a);
        g.anticiposTotal += monto;

        let folioKey = a.folioKey || '';
        if (!folioKey && a.consignacionId && consignacionPorId.has(String(a.consignacionId))) {
            folioKey = _consigFolioKey(consignacionPorId.get(String(a.consignacionId)));
        }
        if (!folioKey && (a.folioOrigen || a.folio)) {
            folioKey = _consigFolioKeyFromParts(key, a.folioOrigen || a.folio);
        }
        if (folioKey) {
            const f = ensureFolio({ ...a, proveedorKey: key, folioKey, folioOrigen: a.folioOrigen || a.folio || 'SIN FOLIO' });
            f.anticipos.push(a);
            f.anticiposTotal += monto;
        }
    });

    cuentasCxp.forEach(cxp => {
        const key = _consigProveedorKey(cxp);
        const g = ensure(key, cxp);
        const abonos = _comprasAsegurarArray(cxp.abonos || []);
        g.cuentasCxp.push(cxp);
        g.saldoCxp += Number(cxp.saldoPendiente || 0);
        abonos.forEach(a => {
            const monto = Number(a.monto || 0);
            if (_consigEsAnticipoAplicado(a)) g.anticiposAplicadosCxp += monto;
            else g.pagadoPorVentas += monto;
        });

        let folioKey = cxp.folioConsignacionKey || cxp.folioKey || '';
        if (!folioKey && cxp.consignacionId && consignacionPorId.has(String(cxp.consignacionId))) {
            folioKey = _consigFolioKey(consignacionPorId.get(String(cxp.consignacionId)));
        }

        // 👇 INICIO DE LÓGICA DE RESCATE PARA DATOS VIEJOS 👇
        if (!folioKey && cxp.compraId) {
            const ordenOrigen = _getOrdenesCompra().find(o => String(o.id) === String(cxp.compraId));
            if (ordenOrigen) {
                folioKey = _consigFolioKeyFromParts(key, ordenOrigen.folio);
                // Forzamos a que el folioOrigen visual sea el de la OC y no el RCON
                cxp.folioOrigen = ordenOrigen.folio; 
            }
        }
        // 👆 FIN DE LÓGICA DE RESCATE 👆

        if (!folioKey && (cxp.folioOrigen || cxp.folioReporteConsignacion)) {
            folioKey = _consigFolioKeyFromParts(key, cxp.folioOrigen || cxp.folioReporteConsignacion);
        }
        if (folioKey) {
            const f = ensureFolio({ ...cxp, proveedorKey: key, folioKey, folioOrigen: cxp.folioOrigen || cxp.folioReporteConsignacion || 'SIN FOLIO' });
            f.cuentasCxp.push(cxp);
            abonos.forEach(a => {
                const monto = Number(a.monto || 0);
                if (_consigEsAnticipoAplicado(a)) f.anticiposAplicadosCxp += monto;
                else f.pagadoPorVentas += monto;
            });
        }
    });

    // 🧾 Una pieza "liquidada como propia" ya se pagó al proveedor. Esa liquidación se cubre con los
    // anticipos entregados, así que consume anticipo disponible igual que una venta reportada. Sin
    // esto el anticipo seguía apareciendo "a favor disponible" aunque ya se había usado para pagar
    // esas piezas (y se podía volver a aplicar contra ventas futuras). Se limita a lo que realmente
    // queda libre; el saldo neto no cambia (ya descontaba el anticipo total).
    const _consigConsumirPorPropias = (x) => {
        const base = Math.max(Number(x.anticiposAplicados || 0), Number(x.anticiposAplicadosCxp || 0));
        const libre = Math.max(0, Number(x.anticiposTotal || 0) - base);
        x.liquidadoPropioConAnticipo = Math.min(Number(x.liquidadoPropio || 0), libre);
        x.anticiposAplicados = base + x.liquidadoPropioConAnticipo;
    };

    folios.forEach(f => {
        _consigConsumirPorPropias(f);
        f.anticiposDisponibles = Math.max(0, Number(f.anticiposTotal || 0) - Number(f.anticiposAplicados || 0));
        f.creditoAnticipos = Math.max(Number(f.anticiposTotal || 0), Number(f.anticiposAplicados || 0));
        f.saldoNeto = Math.max(0, f.compraOriginal - (f.montoDevuelto || 0) - f.pagadoPorVentas - f.creditoAnticipos);
    });

    grupos.forEach(g => {
        _consigConsumirPorPropias(g);
        g.anticiposDisponibles = Math.max(0, Number(g.anticiposTotal || 0) - Number(g.anticiposAplicados || 0));
        g.creditoAnticipos = Math.max(Number(g.anticiposTotal || 0), Number(g.anticiposAplicados || 0));
        g.saldoNeto = Math.max(0, g.compraOriginal - (g.montoDevuelto || 0) - g.pagadoPorVentas - g.creditoAnticipos);
        g.folios = Array.from(folios.values())
            .filter(f => f.proveedorKey === g.key)
            .sort((a, b) => String(a.folioOrigen).localeCompare(String(b.folioOrigen)));
    });

    return {
        consignaciones,
        anticipos,
        cuentasCxp,
        folios: Array.from(folios.values()).sort((a, b) => String(a.proveedor).localeCompare(String(b.proveedor)) || String(a.folioOrigen).localeCompare(String(b.folioOrigen))),
        grupos: Array.from(grupos.values()).sort((a, b) => String(a.proveedor).localeCompare(String(b.proveedor)))
    };
}

// === AUDITORÍA: VISUALIZAR HISTORIAL DE COSTOS ===
function renderHistorialCostosAuditoria() {
    // Obtener productos
    let productos = [];
    try {
        productos = StorageService.get('productos', []);
    } catch (e) { productos = []; }
    const cont = document.getElementById('contenedorHistorialCostosAuditoria');
    if (!cont) return;
    // Selector de producto (picker dinámico)
    let html = `<div style="margin-bottom:18px;display:flex;align-items:center;gap:10px;">
        <label style='font-weight:bold;white-space:nowrap;'>Producto:</label>
        <input type="hidden" id="selectProductoHistorialCostos" value="">
        <span id="selectProductoHistorialCostos-display"
              style="flex:1;padding:7px 12px;font-size:15px;border:1px solid #d1d5db;border-radius:6px;background:#f9fafb;color:#6b7280;">Sin seleccionar</span>
        <button type="button"
                onclick="abrirSelectorProducto({titulo:'🔍 Seleccionar Producto',incluirInactivos:true,campoPrecio:'costo',onSeleccion:function(p){
                    document.getElementById('selectProductoHistorialCostos').value=p.id;
                    var d=document.getElementById('selectProductoHistorialCostos-display');
                    d.textContent=p.nombre; d.style.color='#111827';
                    mostrarTablaHistorialCostos(p.id);
                }})"
                style="padding:7px 14px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;white-space:nowrap;font-size:14px;">
            🔍 Buscar
        </button>
    </div>
    <div id='tablaHistorialCostos'></div>`;
    cont.innerHTML = html;
    // El picker llama directamente a mostrarTablaHistorialCostos al seleccionar
}

function mostrarTablaHistorialCostos(productoId) {
    const tablaDiv = document.getElementById('tablaHistorialCostos');
    if (!productoId) { tablaDiv.innerHTML = ''; return; }
    const historial = obtenerHistorialCostosPorProducto(productoId);
    if (!historial.length) {
        tablaDiv.innerHTML = `<div style='color:#64748b;padding:12px;'>No hay historial de costos para este producto.</div>`;
        return;
    }
    let html = `<table style='width:100%;border-collapse:collapse;margin-top:10px;'>
        <thead><tr style='background:#f3f4f6;'>
            <th style='padding:8px;text-align:left;'>Fecha</th>
            <th style='padding:8px;text-align:right;'>Precio</th>
            <th style='padding:8px;text-align:right;'>Cantidad</th>
            <th style='padding:8px;text-align:left;'>Proveedor</th>
            <th style='padding:8px;text-align:left;'>Origen</th>
        </tr></thead><tbody>`;
    historial.slice().reverse().forEach(item => {
        html += `<tr>
            <td style='padding:7px 8px;border-bottom:1px solid #e5e7eb;'>${item.fecha}</td>
            <td style='padding:7px 8px;border-bottom:1px solid #e5e7eb;text-align:right;'>$${item.precioCompra}</td>
            <td style='padding:7px 8px;border-bottom:1px solid #e5e7eb;text-align:right;'>${item.cantidad}</td>
            <td style='padding:7px 8px;border-bottom:1px solid #e5e7eb;'>${item.proveedorNombre}</td>
            <td style='padding:7px 8px;border-bottom:1px solid #e5e7eb;'>${item.origen}</td>
        </tr>`;
    });
    html += '</tbody></table>';
    tablaDiv.innerHTML = html;
}
/**
 * Obtiene el historial de costos de un producto por su ID.
 * @param {number|string} productoId
 * @returns {Array} Historial de costos del producto
 */
function obtenerHistorialCostosPorProducto(productoId) {
    const historial = _comprasAsegurarArray(StorageService.get('historialCostos', []));
    return historial.filter(item => String(item.productoId) === String(productoId));
}

// Ejemplo de uso: mostrar historial en consola
// Llama a esta función pasando el ID del producto que deseas consultar
function mostrarHistorialCostosEnConsola(productoId) {
    const historial = obtenerHistorialCostosPorProducto(productoId);
    if (historial.length === 0) {
        console.log('No hay historial de costos para este producto.');
        return;
    }
    console.log('Historial de costos para producto', productoId);
    historial.forEach(item => {
        console.log(`Fecha: ${item.fecha} | Precio: $${item.precioCompra} | Cantidad: ${item.cantidad} | Proveedor: ${item.proveedorNombre} | Origen: ${item.origen}`);
    });
}
// ===== CONTROL DE COSTOS =====
/** Guarda el historial de costos de productos en localStorage y Firebase. */
function guardarHistorialCosto({ productoId, precioCompra, fecha, cantidad, proveedorId, proveedorNombre, origen }) {
    let historial = _comprasAsegurarArray(StorageService.get('historialCostos', []));
    historial.push({
        productoId,
        precioCompra,
        fecha,
        cantidad,
        proveedorId,
        proveedorNombre,
        origen
    });
    StorageService.set('historialCostos', historial);
}
// ===== PROVEEDORES =====

function guardarProveedor() {
    if (!_comprasRequireAdmin('Guardar proveedor')) return;
    const nombreInput   = document.getElementById("provNombre");
    const contactoInput = document.getElementById("provContacto");
    const nombre   = nombreInput.value.trim();
    const contacto = contactoInput.value.trim();

    if (!nombre) return alert("⚠️ El nombre del proveedor es obligatorio.");

    proveedores.push({ id: Date.now(), nombre, contacto, saldoDeuda: 0 });
    if (!StorageService.set("proveedores", proveedores)) {
        alert("❌ Error guardando proveedor");
        return;
    }

    nombreInput.value   = "";
    contactoInput.value = "";
    renderProveedores();
}

function renderProveedores() {
    const cont = document.getElementById("tablaProveedores");
    if (!cont) return;

    if (proveedores.length === 0) {
        cont.innerHTML = "<p style='color:gray; padding:20px;'>No hay proveedores registrados.</p>";
        return;
    }

    let html = `
        <table class="tabla-admin">
            <thead><tr>
                <th>Proveedor</th>
                <th>Contacto</th>
                <th style="text-align:center;">Acciones</th>
            </tr></thead>
            <tbody>`;

    proveedores.forEach(p => {
        html += `
            <tr>
                <td><b>${p.nombre}</b></td>
                <td>${p.contacto || '-'}</td>
                <td style="text-align:center;">
                    <button onclick="eliminarProveedor(${p.id})" style="background:none; border:none; cursor:pointer; font-size:18px;">🗑️</button>
                </td>
            </tr>`;
    });
    cont.innerHTML = html + "</tbody></table>";
}

function eliminarProveedor(id) {
    if (!_comprasRequireAdmin('Eliminar proveedor')) return;
    if (confirm("¿Estás seguro de eliminar este proveedor?")) {
        proveedores = proveedores.filter(p => p.id !== id);
        if (!StorageService.set("proveedores", proveedores)) {
            console.error("❌ Error eliminando proveedor");
            return;
        }
        renderProveedores();
    }
}

// ===== HELPERS FINANCIEROS (ENCHUFE UNIVERSAL) =====

// Valor con el que se identifica una cuenta en selectores y movimientos: idCuenta permanente
// para débito, id para cajas de efectivo. Nunca el id posicional `debito_N_BANCO`.
window._valorCuentaSelector = function(c) {
    if (!c) return '';
    // Banco: su idCuenta PERMANENTE (no cambia al renombrar/borrar/reordenar bancos).
    // Caja de efectivo: su id.
    if (c.banco) return String((window.idPermanenteBanco && window.idPermanenteBanco(c)) || c.banco);
    return String(c.id || '');
};

// Etiqueta limpia de la <option> elegida: usa data-etiqueta; si no existe, le quita
// el " — $saldo" que algunos selectores agregan al texto (el saldo no va en el movimiento).
window._etiquetaCuentaDeOption = function(sel) {
    const opt = sel && sel.options ? sel.options[sel.selectedIndex] : null;
    if (!opt) return '';
    if (opt.dataset && opt.dataset.etiqueta) return opt.dataset.etiqueta;
    return String(opt.text || '').replace(/\s+—\s+[-−$\d,.\s]*\d[-−$\d,.\s]*$/, '').trim();
};

// 🚛 MANIOBRAS DE RECEPCIÓN: bloque opcional que comparten los dos flujos de recepción (orden de compra y
// compra directa). `p` es un prefijo para que los ids no choquen ('rec' = OC, 'rf' = recepción física).
// Se registra como gasto estándar (registrarGastoManiobras, gastos.js); no cambia el costo del producto.
window._buildBloqueManiobras = function(p) {
    const lbl = 'font-size:11px;font-weight:bold;color:#0369a1;display:block;margin:8px 0 3px;';
    const inp = 'width:100%;padding:8px;border:1px solid #bae6fd;border-radius:6px;font-size:13px;box-sizing:border-box;';
    return `
    <div style="margin-bottom:16px;border:1px solid #bae6fd;background:#f0f9ff;border-radius:8px;padding:12px;">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;font-weight:bold;color:#0369a1;">
        <input type="checkbox" id="${p}ManAplica" style="width:18px;height:18px;"
               onchange="document.getElementById('${p}ManCampos').style.display = this.checked ? 'block' : 'none'">
        🚛 Registrar gasto de maniobras (si aplica)
      </label>
      <div id="${p}ManCampos" style="display:none;margin-top:6px;">
        <label style="${lbl}">MONTO ($)</label>
        <input type="number" id="${p}ManMonto" min="0" step="0.01" placeholder="0.00" style="${inp}">
        <label style="${lbl}">¿DE QUÉ CUENTA SALE EL DINERO?</label>
        ${window._buildSelectorCuentas(p + 'ManCuenta', false)}
        <label style="${lbl}">PAGADO A (opcional)</label>
        <input type="text" id="${p}ManPersona" placeholder="Ej: cargadores, nombre del maniobrista" style="${inp}">
        <label style="${lbl}">NOTA (opcional)</label>
        <input type="text" id="${p}ManNota" placeholder="Detalle de la maniobra" style="${inp}">
        <p style="margin:8px 0 0;font-size:11px;color:#64748b;">Se registra como gasto (categoría Maniobras). No cambia el costo del producto.</p>
      </div>
    </div>`;
};

// Lee y valida el bloque. { aplica:false } si no se marcó; { aplica:true, error } si falta algo.
window._leerBloqueManiobras = function(p) {
    if (document.getElementById(`${p}ManAplica`)?.checked !== true) return { aplica: false };
    const monto = parseFloat(document.getElementById(`${p}ManMonto`)?.value) || 0;
    const sel = document.getElementById(`${p}ManCuenta`);
    if (monto <= 0) return { aplica: true, error: '⚠️ Maniobras: ingresa un monto mayor a $0 (o desmarca la casilla).' };
    if (!sel || !sel.value) return { aplica: true, error: '⚠️ Maniobras: selecciona la cuenta de donde sale el pago.' };
    return {
        aplica: true, monto, cuentaId: sel.value,
        etiqueta: window._etiquetaCuentaDeOption(sel) || 'Efectivo',
        persona: document.getElementById(`${p}ManPersona`)?.value.trim() || '',
        nota: document.getElementById(`${p}ManNota`)?.value.trim() || ''
    };
};

window._buildSelectorCuentas = function(idSelect, soloDebito = false) {
    const cajas = soloDebito ? [] : StorageService.get('cuentasEfectivo', [{ id: 'efectivo', nombre: '💵 Efectivo Principal', saldo: 0 }]);
    
    // 1. LEER FUENTE MAESTRA (Esta nunca se borra ni se desfasa con los respaldos)
    if (typeof window.asegurarIdsBancos === 'function') window.asegurarIdsBancos();
    const tarjetas = StorageService.get('tarjetasConfig', []);
    const debito = tarjetas.filter(t => t.tipo === "debito");

    // 2. AUTO-REPARACIÓN DE CACHÉ
    // Si al restaurar el respaldo se perdió la memoria de "cuentas-bancarias",
    // la reconstruimos silenciosamente para que no te vuelva a lanzar el error "no existe".
    let bancarias = StorageService.get("cuentas-bancarias", []);
    if (bancarias.length < debito.length) {
        const reconstruccion = debito.map((t, idx) => ({
            id: t.idCuenta || `debito_${idx}_${t.banco}`,
            idCuenta: t.idCuenta,
            nombre: `🏦 ${t.banco}${t.ultimos4 ? ' ••••' + t.ultimos4 : ''}`,
            tipo: t.tipo,
            banco: t.banco,
            ultimos4: t.ultimos4,
            saldoInicial: t.saldoInicial || 0,
            saldo: 0
        }));
        
        // Rescatamos los saldos (y el id del registro) de las que sí hayan sobrevivido
        bancarias.forEach(cb => {
            const match = reconstruccion.find(r => (r.idCuenta && cb.idCuenta === r.idCuenta) || r.banco === cb.banco);
            if (match) { match.saldo = cb.saldo || 0; if (cb.id) match.id = cb.id; }
        });
        
        StorageService.set("cuentas-bancarias", reconstruccion);
        bancarias = reconstruccion; // Usamos la lista ya reparada
    }

    // 3. ARMAR EL SELECTOR
    const todas = [...cajas, ...bancarias];
    
    // value = identidad permanente de la cuenta (idCuenta del banco / id de la caja); el
    // texto visible es el nombre actual, así que renombrar un banco no rompe nada.
    const opts = todas.map(c => `<option value="${window._valorCuentaSelector(c)}">${c.nombre}</option>`).join('');
    
    return `<select id="${idSelect}" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;font-size:14px;box-sizing:border-box;">${opts}</select>`;
};

function _normalizarFechaMovimientoCuenta(fecha) {
    if (!fecha) return window.localISO ? window.localISO(new Date()) : new Date().toISOString();
    if (window.localISO) return window.localISO(fecha);
    const d = new Date(fecha);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function _resolverCuentaMovimiento(cuentaId) {
    let cuentaRealId = (cuentaId === 'caja') ? 'efectivo' : (cuentaId || 'efectivo');
    let isCaja = String(cuentaRealId).startsWith('caja_') || cuentaRealId === 'efectivo';

    if (isCaja) {
        const cuentas = StorageService.get('cuentasEfectivo', []);
        if (cuentas.length === 0 && cuentaRealId === 'efectivo') cuentas.push({ id: 'efectivo', nombre: 'Efectivo Principal', saldo: 0 });
        let idx = cuentas.findIndex(x => String(x.id) === String(cuentaRealId));
        if (idx === -1 && cuentaRealId === 'efectivo' && cuentas.length > 0) {
            idx = 0;
            cuentaRealId = cuentas[0].id;
        }
        return { ok: idx !== -1, tipo: 'efectivo', cuentaRealId, cuentas, idx, medioPago: 'efectivo',
                 idRegistro: idx !== -1 ? cuentas[idx].id : null, cuentaMovimiento: cuentaRealId };
    }

    if (typeof window.asegurarIdsBancos === 'function') window.asegurarIdsBancos();
    const cuentas = StorageService.get('cuentas-bancarias', []);
    // Acepta CUALQUIER forma con la que alguien conozca la cuenta: id del registro, idCuenta
    // permanente, nombre del banco o un nombre que tuvo antes.
    let idx = cuentas.findIndex(x => String(x.id) === String(cuentaRealId)
        || (x.idCuenta && String(x.idCuenta) === String(cuentaRealId))
        || String(x.banco) === String(cuentaRealId));
    if (idx === -1 && typeof window.buscarBancoPorValor === 'function') {
        const e = window.buscarBancoPorValor(cuentaRealId, 'debito');
        if (e) idx = cuentas.findIndex(x => (e.idCuenta && String(x.idCuenta || '') === String(e.idCuenta)) || String(x.banco) === String(e.banco));
    }
    const reg = idx !== -1 ? cuentas[idx] : null;
    const idPerm = reg && window.idPermanenteBanco ? window.idPermanenteBanco(reg) : null;
    // idRegistro = id real del registro (para persistir el saldo con actualizarAtomo, que busca por id).
    // cuentaMovimiento = lo que se guarda en movimiento.cuenta: el idCuenta PERMANENTE del banco,
    // aunque quien llame haya pasado el nombre, un nombre anterior o el id interno.
    return { ok: idx !== -1, tipo: 'banco', cuentaRealId, cuentas, idx, medioPago: 'transferencia',
             idRegistro: reg ? reg.id : null,
             cuentaMovimiento: reg ? String(idPerm || reg.banco || reg.id) : cuentaRealId };
}

function _validarMontoMovimientoCuenta(monto, concepto) {
    const montoNum = Number(monto);
    if (!Number.isFinite(montoNum) || montoNum <= 0) {
        console.warn("Movimiento de cuenta rechazado por monto invalido:", { monto, concepto });
        alert("No se registro el movimiento de cuenta porque el importe no es valido.");
        return null;
    }
    return montoNum;
}

function _normalizarMovimientosEfectivoLegacy() {
    const cajas = StorageService.get('cuentasEfectivo', []);
    if (!Array.isArray(cajas) || cajas.length === 0) return;
    if (cajas.some(c => String(c.id) === 'efectivo')) return;

    const cuentaDefault = cajas[0];
    let movs = StorageService.get('movimientosCaja', []);
    if (!Array.isArray(movs) || movs.length === 0) return;

    let cambios = 0;
    movs = movs.map(m => {
        const cuenta = String(m.cuenta || m.cuentaId || '').trim().toLowerCase();
        const etiqueta = String(m.etiquetaCuenta || '').trim().toLowerCase();
        if (cuenta !== 'efectivo' && etiqueta !== 'efectivo') return m;
        cambios++;
        return {
            ...m,
            cuenta: cuentaDefault.id,
            etiquetaCuenta: cuentaDefault.nombre || cuentaDefault.id,
            normalizadoCuentaLegacy: true,
            fechaNormalizacionCuenta: window.localISO ? window.localISO(new Date()) : new Date().toISOString()
        };
    });

    if (cambios > 0) StorageService.set('movimientosCaja', movs);
}

setTimeout(_normalizarMovimientosEfectivoLegacy, 0);

window._egresarCuenta = function({ monto, cuentaId, etiqueta, concepto, referencia, fecha, idOperacion }) {
    const montoNum = _validarMontoMovimientoCuenta(monto, concepto);
    if (montoNum === null) return false;

    const cuenta = _resolverCuentaMovimiento(cuentaId);
    if (!cuenta.ok) {
        console.warn("Egreso rechazado por cuenta inexistente:", { cuentaId, concepto, referencia });
        alert(`No se registro el egreso porque la cuenta "${cuentaId || 'efectivo'}" no existe.`);
        return false;
    }

    // UI local instantánea: se ajusta el saldo en memoria; el guardado
    // real (local + Firestore) va por la escritura atómica de abajo.
    cuenta.cuentas[cuenta.idx].saldo = (Number(cuenta.cuentas[cuenta.idx].saldo) || 0) - montoNum;

    // 🛡️ Escritura atómica por registro (transacción Firestore) en vez de
    // subir el arreglo COMPLETO de cuentas -- así no se pisa el saldo de
    // OTRA cuenta si dos dispositivos ajustan cuentas distintas casi al
    // mismo tiempo.
    const tablaCuentaEgreso = cuenta.tipo === 'efectivo' ? 'cuentasEfectivo' : 'cuentas-bancarias';
    if (typeof StorageService.actualizarAtomo === 'function') {
        StorageService.actualizarAtomo(tablaCuentaEgreso, cuenta.idRegistro || cuenta.cuentaRealId, { saldo: cuenta.cuentas[cuenta.idx].saldo });
    } else {
        StorageService.set(tablaCuentaEgreso, cuenta.cuentas);
    }

    const movimientoEgreso = {
        id: Date.now() + Math.random(),
        tipo: 'egreso',
        concepto,
        monto: montoNum,
        fecha: _normalizarFechaMovimientoCuenta(fecha),
        cuenta: cuenta.cuentaMovimiento || cuenta.cuentaRealId,
        etiquetaCuenta: etiqueta || cuenta.cuentaMovimiento || cuenta.cuentaRealId,
        medioPago: cuenta.medioPago,
        referencia,
        idOperacion: idOperacion || null
    };
    // 🩹 CORRECCIÓN: movimientosCaja está configurada como tabla de
    // "registro individual" (posData/movimientosCaja/registros/{id} --
    // ver _tablasRegistroIndividual en storage2.js), NO como documento
    // único. pushAtomo/actualizarAtomo/removeAtomo escriben siempre en
    // posData/{key} como documento único -- para esta tabla en particular
    // apuntan al lugar equivocado y el registro nunca llega a donde el
    // resto del sistema lo busca. set() sí revisa _tablasRegistroIndividual
    // y lo enruta bien (_sincronizarTablaPorRegistro), así que aquí se usa
    // set() a propósito, NO pushAtomo.
    const movs = StorageService.get('movimientosCaja', []);
    movs.push(movimientoEgreso);
    // 🛡️ setInmediato (sin esperar aquí -- _egresarCuenta sigue siendo
    // síncrona para no romper a sus llamadores) en vez de set(): dispara la
    // subida a Firestore de inmediato en lugar de esperar 1.5s de debounce,
    // reduciendo la ventana en la que este movimiento de caja solo existe
    // en este dispositivo (ver auditoría de Firebase).
    StorageService.setInmediato('movimientosCaja', movs);
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'EGRESO_CUENTA',
            modulo: 'Finanzas',
            entidad: cuenta.tipo,
            entidadId: cuenta.idRegistro || cuenta.cuentaRealId,
            detalle: concepto,
            monto: montoNum,
            severidad: 'riesgo',
            datos: { cuentaId, etiqueta: etiqueta || cuenta.cuentaRealId, referencia, idOperacion: idOperacion || null, medioPago: cuenta.medioPago }
        });
    }
    return true;
};
window._ingresarCuenta = function({ monto, cuentaId, etiqueta, concepto, referencia, fecha, idOperacion, grupoConciliacion, referenciaBancaria, foliosGrupo }) {
    const montoNum = _validarMontoMovimientoCuenta(monto, concepto);
    if (montoNum === null) return false;

    const cuenta = _resolverCuentaMovimiento(cuentaId);
    if (!cuenta.ok) {
        console.warn("Ingreso rechazado por cuenta inexistente:", { cuentaId, concepto, referencia });
        alert(`No se registro el ingreso porque la cuenta "${cuentaId || 'efectivo'}" no existe.`);
        return false;
    }

    // UI local instantánea: se ajusta el saldo en memoria; el guardado
    // real (local + Firestore) va por la escritura atómica de abajo.
    cuenta.cuentas[cuenta.idx].saldo = (Number(cuenta.cuentas[cuenta.idx].saldo) || 0) + montoNum;

    // 🛡️ Escritura atómica por registro (transacción Firestore) en vez de
    // subir el arreglo COMPLETO de cuentas -- así no se pisa el saldo de
    // OTRA cuenta si dos dispositivos ajustan cuentas distintas casi al
    // mismo tiempo.
    const tablaCuentaIngreso = cuenta.tipo === 'efectivo' ? 'cuentasEfectivo' : 'cuentas-bancarias';
    if (typeof StorageService.actualizarAtomo === 'function') {
        StorageService.actualizarAtomo(tablaCuentaIngreso, cuenta.idRegistro || cuenta.cuentaRealId, { saldo: cuenta.cuentas[cuenta.idx].saldo });
    } else {
        StorageService.set(tablaCuentaIngreso, cuenta.cuentas);
    }

    const movimientoIngreso = {
        id: Date.now() + Math.random(),
        tipo: 'ingreso',
        concepto,
        monto: montoNum,
        fecha: _normalizarFechaMovimientoCuenta(fecha),
        cuenta: cuenta.cuentaMovimiento || cuenta.cuentaRealId,
        etiquetaCuenta: etiqueta || cuenta.cuentaMovimiento || cuenta.cuentaRealId,
        medioPago: cuenta.medioPago,
        referencia,
        idOperacion: idOperacion || null,
        grupoConciliacion: grupoConciliacion || '',
        referenciaBancaria: referenciaBancaria || '',
        foliosGrupo: Array.isArray(foliosGrupo) ? foliosGrupo : []
    };
    // 🩹 CORRECCIÓN: mismo motivo que en el egreso -- movimientosCaja es
    // tabla de "registro individual", set() la enruta bien y pushAtomo no.
    const movs = StorageService.get('movimientosCaja', []);
    movs.push(movimientoIngreso);
    // 🛡️ setInmediato (sin esperar aquí -- _ingresarCuenta sigue siendo
    // síncrona para no romper a sus 14 llamadores) en vez de set(): dispara
    // la subida a Firestore de inmediato en lugar de esperar 1.5s de
    // debounce, reduciendo la ventana en la que este ingreso (venta o
    // abono cobrado) solo existe en este dispositivo (ver auditoría de
    // Firebase).
    StorageService.setInmediato('movimientosCaja', movs);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'INGRESO_CUENTA',
            modulo: 'Finanzas',
            entidad: cuenta.tipo,
            entidadId: cuenta.idRegistro || cuenta.cuentaRealId,
            detalle: concepto,
            monto: montoNum,
            severidad: 'info',
            datos: { cuentaId, etiqueta: etiqueta || cuenta.cuentaRealId, referencia, idOperacion: idOperacion || null, medioPago: cuenta.medioPago }
        });
    }
    return true;
};

function _getCuentaSeleccionada(sufijo) {
    let sel = document.getElementById(`cuentaOrigen_${sufijo}`) || document.getElementById('compraCuentaOrigen');
    if (!sel) return { medioPago: 'efectivo', cuentaId: 'efectivo', etiqueta: '💵 Efectivo Principal' };
    
    const cuentaId = sel.value;
    const etiqueta = sel.options[sel.selectedIndex]?.text || cuentaId;
    const isCaja = String(cuentaId).startsWith('caja_') || cuentaId === 'efectivo';
    
    return { medioPago: isCaja ? 'efectivo' : 'debito', cuentaId, etiqueta };
}

// ===== COMPRAS =====
function prepararVistaCompras() {
    // compraProducto es ahora un hidden input + picker dinámico (ver index.html)
    const hidProd     = document.getElementById("compraProducto");
    const displayProd = document.getElementById("compraProducto-display");
    if (hidProd && displayProd && !hidProd.value) {
        displayProd.textContent = 'Sin seleccionar';
        displayProd.style.color = '#6b7280';
    }

    const selProv = document.getElementById("compraProveedor");
    if (selProv) {
        selProv.innerHTML = proveedores.length === 0
            ? '<option value="">-- NO HAY PROVEEDORES --</option>'
            : '<option value="">-- Selecciona Proveedor --</option>' +
              proveedores.map(p => `<option value="${p.id}">${p.nombre}</option>`).join('');
    }
    actualizarSelectBancos();
    _poblarCuentasOrigen();
    gestionarCamposPago();
}

function _poblarCuentasOrigen(targetId = "compraCuentaOrigen") {
    const sel = document.getElementById(targetId);
    if (!sel) return;
    
    // 1. Obtenemos el efectivo
    const efectivo = StorageService.get("cuentasEfectivo", [{ id: "efectivo", nombre: "💵 Efectivo", saldo: 0 }]);
    
    // 2. Obtenemos las tarjetas bancarias
    const bancarias = StorageService.get("cuentas-bancarias", []);
    
    // 3. Filtramos para que solo aparezcan las de "debito"
    const debito = bancarias.filter(c => 
        c.tipo && c.tipo.toLowerCase().includes("debito")
    );
    
    // 4. Unimos ambos y llenamos el selector
    const todas = [...efectivo, ...debito];
    // 🛡️ value = el que reconocen las pantallas (banco para débito, id para cajas), no el
    // id interno `debito_N_BANCO`. El texto visible sigue siendo el nombre de la cuenta.
    sel.innerHTML = todas.map(c => `<option value="${window._esc(window._valorCuentaSelector(c))}" data-etiqueta="${window._esc(c.nombre || '')}">${c.nombre}</option>`).join('');
}

function actualizarSelectBancos() {
    const select = document.getElementById("compraBancoSeleccionado");
    if (!select) return;
    const bancosMSI = tarjetasConfig.filter(t => !t.tipo || t.tipo === "credito");
    select.innerHTML = bancosMSI.map(t => `<option value="${t.banco}">${t.banco}</option>`).join('');
}

function gestionarCamposPago() {
    const metodo   = document.getElementById("compraMetodoPago")?.value;
    const divBanco  = document.getElementById("divSeleccionBanco");
    const divMeses  = document.getElementById("divMeses");
    const divCuenta = document.getElementById("divCuentaOrigen");
    if (!metodo) return;

    // Cuenta origen solo aplica para pago de contado (sale dinero inmediatamente)
    if (divCuenta) divCuenta.style.display = (metodo === 'contado') ? 'block' : 'none';
    if (divBanco)  divBanco.style.display  = (metodo === 'tarjeta_msi') ? 'block' : 'none';
    if (divMeses)  divMeses.style.display  = (metodo === 'tarjeta_msi') ? 'block' : 'none';

    actualizarSelectBancos();
}

// ===== RECEPCIONES =====
function renderRecepciones() {
    const contenedor = document.getElementById("listaRecepcionesPendientes");
    if (!contenedor) return;

    let recs = StorageService.get("recepciones", []);
    let pendientes = recs.filter(r => r.estatus === "Pendiente");

    if (pendientes.length === 0) {
        contenedor.innerHTML = "<p style='text-align:center; padding:20px;'>✅ No hay mercancía pendiente de recibir.</p>" + _recepcionesRecibidasHTML(recs);
        return;
    }

    let html = `
        <table class="tabla-admin">
            <thead><tr>
                <th>Fecha / Proveedor</th>
                <th>Producto</th>
                <th>Pedido</th>
                <th>Pendiente</th>
                <th>Acción</th>
            </tr></thead>
            <tbody>`;

    pendientes.forEach(r => {
        // Compras directas a MSI: si el proveedor canceló el pedido, desde aquí se revisa
        // el detalle de la compra y se cancela el plan MSI (ya no se sigue cobrando).
        const deudaMSI = (typeof window._msiDeudaDeRecepcion === 'function') ? window._msiDeudaDeRecepcion(r) : null;
        const lineaMSI = deudaMSI ? `<br><small style="color:#1e40af;">💳 ${deudaMSI.banco} · ${deudaMSI.meses} meses${deudaMSI.cancelacionProveedor?.activo ? ' · <b style="color:#b91c1c;">cancelada</b>' : ''}</small>` : '';
        const btnMSI = (deudaMSI && !deudaMSI.cancelacionProveedor?.activo) ? `
                    <button onclick="abrirModalCancelacionCompraMSI(${r.id})" style="background:#fff7ed; color:#9a3412; border:1px solid #fdba74; padding:8px; border-radius:5px; cursor:pointer;" title="El proveedor canceló esta compra a MSI: ver detalle y cancelar el plan">
                        🧾 Cancelada por proveedor
                    </button>` : '';
        html += `
            <tr>
                <td>${r.fechaPedido}<br><strong>${r.proveedor}</strong></td>
                <td>${r.productoNombre}<br><small>Pago: ${r.metodoPago}</small>${lineaMSI}</td>
                <td>${r.cantidadTotal}</td>
                <td style="color:red; font-weight:bold;">${r.cantidadPendiente}</td>
                <td style="white-space:nowrap;">
                    <button onclick="procesarRecepcionFisica(${r.id})" style="background:#27ae60; color:white; border:none; padding:8px; border-radius:5px; cursor:pointer;">
                        📥 Recibir
                    </button>
                    <button onclick="cancelarRecepcionPendiente(${r.id})" style="background:none; color:#dc2626; border:1px solid #fecaca; padding:8px; border-radius:5px; cursor:pointer;" title="Cancelar — el producto no va a llegar">
                        ✕ Cancelar
                    </button>${btnMSI}
                </td>
            </tr>`;
    });

    contenedor.innerHTML = html + "</tbody></table>" + _recepcionesRecibidasHTML(recs);
}

// ── Recibidas recientemente: permite regresar a pendiente algo que se marcó como recibido por error ──
function _recepcionesRecibidasHTML(recs) {
    const recibidas = (recs || [])
        .filter(r => r.estatus === "Completado" && Number(r.cantidadRecibida || 0) > 0 && !r.esConsignacion && r.productoId)
        .sort((a, b) => Number(b.id) - Number(a.id))
        .slice(0, 15);
    if (recibidas.length === 0) return '';
    const filas = recibidas.map(r => `
        <tr>
            <td>${r.fechaPedido || ''}<br><strong>${r.proveedor || ''}</strong></td>
            <td>${r.productoNombre}<br><small>${r.color && r.color !== 'General' ? r.color + ' · ' : ''}${r.ubicacion && r.ubicacion !== 'General' ? '📍 ' + r.ubicacion : ''}</small></td>
            <td style="text-align:center;">${r.cantidadRecibida}</td>
            <td style="white-space:nowrap;">
                <button onclick="regresarRecepcionAPendiente(${r.id})" style="background:#fff7ed; color:#9a3412; border:1px solid #fdba74; padding:7px 10px; border-radius:5px; cursor:pointer;" title="Se marcó como recibido por error: sacar del inventario y regresar a pendientes">
                    ↩ Regresar a pendiente
                </button>
            </td>
        </tr>`).join('');
    return `
        <details style="margin-top:22px;">
            <summary style="cursor:pointer; font-weight:bold; color:#475569;">📦 Recibidas recientemente (${recibidas.length}) — ¿se marcó una como recibida por error?</summary>
            <table class="tabla-admin" style="margin-top:10px;">
                <thead><tr><th>Fecha / Proveedor</th><th>Producto</th><th>Recibidas</th><th>Acción</th></tr></thead>
                <tbody>${filas}</tbody>
            </table>
        </details>`;
}

// ── Regresar una recepción a "pendiente" (se marcó como recibida por error) ──
// Caso típico: compra directa registrada con "ingreso inmediato" cuando la mercancía
// aún no llega. Saca esas unidades del inventario (stock general + variante), deja una
// SALIDA de corrección en el kardex (queda rastro, no se borra nada) y la recepción
// vuelve a Pendientes con todo lo recibido por llegar.
window.regresarRecepcionAPendiente = function(idRecepcion) {
    if (!_comprasRequireAdmin('Regresar recepción a pendiente')) return;
    const recs = StorageService.get("recepciones", []);
    const rec = recs.find(r => r.id == idRecepcion);
    if (!rec) return alert("❌ Esa recepción ya no existe.");
    const recibida = Number(rec.cantidadRecibida || 0);
    if (recibida <= 0) return alert("Esa recepción no tiene unidades recibidas.");
    if (rec.esConsignacion) return alert("Las recepciones de consignación no se pueden regresar desde aquí (generan registros de consignación). Contacta a soporte.");
    if (!rec.productoId) return alert("Esta recepción no está ligada a un producto del catálogo.");

    const entrada = prompt(`¿Cuántas unidades regresar a pendiente?\n\n${rec.productoNombre}\nRecibidas: ${recibida}`, String(recibida));
    if (entrada === null) return;
    const cant = parseInt(entrada, 10);
    if (isNaN(cant) || cant <= 0 || cant > recibida) return alert(`⚠️ Captura una cantidad entre 1 y ${recibida}.`);

    const productos = StorageService.get("productos", []);
    const prod = productos.find(p => String(p.id) === String(rec.productoId));
    if (!prod) return alert("❌ El producto ya no existe en el catálogo.");

    // Validar que las unidades SIGAN en inventario (si ya se vendieron o movieron no se puede sacar)
    const color = String(rec.color || 'General'), ubi = String(rec.ubicacion || 'General');
    const variante = (prod.variantes || []).find(v =>
        String(v.color || 'General').toUpperCase() === color.toUpperCase() &&
        String(v.ubicacion || 'General').toUpperCase() === ubi.toUpperCase());
    const stockVar = Number(variante?.stock) || 0;
    const stockGen = Number(prod.stock) || 0;
    if (!variante || stockVar < cant || stockGen < cant) {
        return alert(`❌ No se puede sacar del inventario.\n\nSe necesitan ${cant} pieza(s) de "${prod.nombre}" en ${color} / ${ubi}, pero hay ${stockVar} en esa ubicación (stock general: ${stockGen}).\n\nSi ya se vendieron o se movieron de ubicación, no se pueden regresar a pendiente.`);
    }

    const costoNota = (Number(prod.costo) === Number(rec.costoUnitario) && Number(rec.costoUnitario) > 0)
        ? `\n\n⚠️ El costo actual del producto (${dinero(prod.costo)}) coincide con esta compra. Si al registrarla subió el costo y se recalculó el precio, eso NO se revierte automáticamente: revísalo en el producto.` : '';
    if (!confirm(`¿Regresar a Recepciones Pendientes?\n\n${prod.nombre}\nUnidades: ${cant}\nProveedor: ${rec.proveedor}\n\nSe descuentan del inventario (${color} / ${ubi}) y quedan por recibir. En el kardex queda una salida de corrección.${costoNota}`)) return;

    const resultado = ajustarStockVariante(productos, rec.productoId, cant, {
        color, ubicacion: ubi, modo: 'salida',
        concepto: `Corrección: recepción marcada como recibida por error — ${rec.proveedor}`
    });
    if (!resultado.ok) return alert(`❌ No se pudo descontar el inventario (${resultado.motivo || 'error'}). Nada se guardó.`);

    const movs = StorageService.get("movimientosInventario", []);
    const costoU = Number(rec.costoUnitario || rec.costo || 0);
    movs.push({
        id: Date.now() + Math.random(),
        productoId: String(rec.productoId),
        productoNombre: rec.productoNombre || prod.nombre,
        tipo: 'salida',
        cantidad: cant,
        costoUnitario: costoU, costo: costoU, precioCompra: costoU,
        valor: cant * costoU,
        proveedor: rec.proveedor || '',
        referencia: rec.folio || rec.compraId || `REC-${rec.id}`,
        compraId: rec.compraId || null,
        ubicacion: ubi, color,
        esCorreccion: true,
        concepto: `Corrección: recepción marcada como recibida por error — regresa a Recepciones Pendientes (${rec.proveedor})`,
        fecha: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : new Date().toLocaleDateString(),
        fechaISO: window.localISO ? window.localISO(new Date()) : new Date().toISOString()
    });

    rec.cantidadRecibida = recibida - cant;
    rec.cantidadPendiente = Number(rec.cantidadPendiente || 0) + cant;
    rec.estatus = "Pendiente";
    rec.correcciones = [...(rec.correcciones || []), {
        tipo: 'regreso_a_pendiente', cantidad: cant,
        fecha: window.obtenerHoyInputMX ? window.obtenerHoyInputMX() : new Date().toISOString().split('T')[0]
    }];

    StorageService.set("productos", productos);
    StorageService.set("movimientosInventario", movs);
    StorageService.set("recepciones", recs);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'RECEPCION_REGRESADA_A_PENDIENTE', modulo: 'Compras', entidad: 'recepcion', entidadId: String(idRecepcion),
            detalle: `Recepción regresada a pendiente: ${rec.productoNombre} (${rec.proveedor}), ${cant} unidad(es) sacadas de ${color} / ${ubi}. Salida de corrección en kardex.`,
            severidad: 'alerta', datos: { recepcion: rec, cantidad: cant }
        });
    }
    // 🚛 Aviso: si esta recepción tuvo maniobras, el gasto NO se elimina solo (queda como gasto independiente).
    const _gastosVivos = StorageService.get('gastosOperativos', []);
    const _manVigentes = (Array.isArray(rec.maniobras) ? rec.maniobras : []).filter(m => _gastosVivos.some(g => g.id === m.gastoId));
    const _avisoManiobras = _manVigentes.length
        ? `\n\n⚠️ AVISO: esta recepción tenía gasto de maniobras registrado por ${dinero(_manVigentes.reduce((t, m) => t + Number(m.monto || 0), 0))}. NO se eliminó. Si ya no aplica, bórralo desde Gastos (categoría Maniobras).`
        : '';
    alert(`✅ Listo. ${cant} unidad(es) salieron del inventario y la recepción volvió a Pendientes.` + _avisoManiobras);
    renderRecepciones();
    if (typeof window.renderInventario === 'function') window.renderInventario();
};

// ── Cancelar una recepción pendiente que ya no va a llegar ──────────────────
// Independiente de cualquier flujo de MSI/reembolso — esto es directo: el
// producto pedido nunca llegará (proveedor no cumplió, se canceló el pedido,
// etc.), así que se saca de la lista de pendientes sin agregar stock. No
// toca dinero (eso se maneja aparte, en la deuda MSI o con el proveedor).
function cancelarRecepcionPendiente(idRecepcion) {
    if (!_comprasRequireAdmin('Cancelar recepción pendiente')) return;

    let recs = StorageService.get("recepciones", []);
    const idx = recs.findIndex(r => r.id == idRecepcion);
    if (idx === -1) return alert("❌ Esa recepción ya no existe.");
    const rec = recs[idx];
    if (rec.estatus !== "Pendiente") return alert("Esa recepción ya no está pendiente.");

    if (!confirm(`¿Cancelar esta recepción pendiente?\n\n${rec.productoNombre}\nProveedor: ${rec.proveedor}\nCantidad pendiente: ${rec.cantidadPendiente}\n\nEsto NO agrega stock ni mueve dinero — solo la saca de "Recepciones Pendientes" porque el producto no va a llegar.`)) return;

    const cantidadPendienteOriginal = rec.cantidadPendiente;
    rec.estatus = "Cancelada";
    rec.cantidadPendienteOriginal = cantidadPendienteOriginal;
    rec.cantidadPendiente = 0;
    rec.motivoCancelacion = "Cancelada manualmente — el producto no va a llegar";
    rec.fechaCancelacion = window.obtenerHoyInputMX ? window.obtenerHoyInputMX() : new Date().toISOString().split('T')[0];
    StorageService.set("recepciones", recs);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'RECEPCION_PENDIENTE_CANCELADA',
            modulo: 'Compras',
            entidad: 'recepcion',
            entidadId: String(idRecepcion),
            detalle: `Recepción pendiente cancelada: ${rec.productoNombre} (${rec.proveedor}), ${cantidadPendienteOriginal} unidad(es) que no llegarán.`,
            severidad: 'alerta',
            datos: { recepcionCancelada: rec }
        });
    }

    alert("✅ Recepción cancelada. Ya no aparece como pendiente.");
    renderRecepciones();
}

// --- MOTOR DE RECEPCIÓN FÍSICA MULTI-BODEGA ---
function procesarRecepcionFisica(idRecepcion) {
    let recs = StorageService.get("recepciones", []);
    const index = recs.findIndex(r => r.id == idRecepcion);
    if (index === -1) return alert("❌ Error: Recepción no encontrada.");
    const rec = recs[index];

    // Extraer catálogo real de ubicaciones
    const ubicacionesConfig = StorageService.get("ubicacionesConfig", [{nombre: "Piso de Ventas"}, {nombre: "Bodega Principal"}]);
    let opcionesUbi = '<option value="General">-- Elige la Bodega / Ubicación --</option>';
    ubicacionesConfig.forEach(u => {
        const isSelected = (rec.ubicacion === u.nombre) ? 'selected' : '';
        opcionesUbi += `<option value="${u.nombre}" ${isSelected}>${u.nombre}</option>`;
    });

    // Remover modal previo si existe
    document.querySelector('[data-modal="recepcion-fisica"]')?.remove();

    const html = `
    <div data-modal="recepcion-fisica" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.65);z-index:9999;display:flex;align-items:center;justify-content:center;">
        <div style="background:white;border-radius:12px;width:380px;max-width:94vw;max-height:92vh;overflow-y:auto;padding:24px;box-shadow:0 20px 40px rgba(0,0,0,0.3);">
            <h3 style="margin-top:0;color:#1e40af;margin-bottom:15px;">📥 Ingreso al Inventario</h3>
            
            <div style="background:#f8fafc;padding:12px;border-radius:8px;margin-bottom:15px;border:1px solid #e2e8f0;">
                <p style="margin:0;font-size:13px;color:#475569;">Producto: <b>${rec.productoNombre}</b></p>
                <p style="margin:5px 0 0;font-size:13px;color:#dc2626;font-weight:bold;">Pendiente por recibir: ${rec.cantidadPendiente}</p>
            </div>
            
            <div style="margin-bottom:12px;">
                <label style="display:block;font-size:12px;font-weight:bold;margin-bottom:4px;color:#374151;">Cantidad a ingresar:</label>
                <input type="number" id="rfCantidad" value="${rec.cantidadPendiente}" min="1" max="${rec.cantidadPendiente}" style="width:100%;padding:10px;border:2px solid #3b82f6;border-radius:6px;font-size:16px;font-weight:bold;text-align:center;">
            </div>

            <div style="margin-bottom:12px;">
                <label style="display:block;font-size:12px;font-weight:bold;margin-bottom:4px;color:#374151;">Color / Variante:</label>
                <input type="text" id="rfColor" value="${rec.color || 'General'}" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:6px;font-size:14px;">
            </div>

            <div style="margin-bottom:20px;">
                <label style="display:block;font-size:12px;font-weight:bold;margin-bottom:4px;color:#374151;">Bodega / Ubicación de destino:</label>
                <select id="rfUbicacion" style="width:100%;padding:10px;border:2px solid #10b981;border-radius:6px;font-size:14px;background:#f0fdf4;">
                    ${opcionesUbi}
                </select>
            </div>

            ${window._buildBloqueManiobras('rf')}

            <div style="display:flex;gap:10px;">
                <button onclick="ejecutarRecepcionFisica(${idRecepcion})" style="flex:1;padding:12px;background:#16a34a;color:white;border:none;border-radius:6px;font-weight:bold;cursor:pointer;">✅ Recibir Mercancía</button>
                <button onclick="document.querySelector('[data-modal=\\'recepcion-fisica\\']').remove()" style="padding:12px 16px;background:#94a3b8;color:white;border:none;border-radius:6px;cursor:pointer;">Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

// Lógica de ejecución atada al botón del modal
window.ejecutarRecepcionFisica = function(idRecepcion) {
    // ── CAPA 0: Lista local de recepciones ya procesadas ──────────────────
    // 🩹 AUTO-SANACIÓN (mismo criterio que en cxc.js): esta lista es local al
    // dispositivo y no se revierte con un restore de backup. Si la marca dice
    // "ya procesada" pero la recepción real sigue con cantidadPendiente > 0
    // (no completada), la marca quedó obsoleta: se depura y se deja continuar.
    const _recAprobadas = StorageService.get('_idsAprobadosLocal', []);
    const _claveRec = `recepcion-${idRecepcion}`;
    if (_recAprobadas.includes(_claveRec)) {
        const _recsCheck = StorageService.get("recepciones", []);
        const _recCheck = _recsCheck.find(r => r.id == idRecepcion);
        const _yaCompletadaReal = !_recCheck || _recCheck.estatus === "Completado" || Number(_recCheck.cantidadPendiente || 0) <= 0;
        if (_yaCompletadaReal) {
            alert(`⚠️ Esta recepción ya fue procesada en este dispositivo.\n\nNo se duplicará el inventario.`);
            return;
        }
        console.warn(`[Compras] _idsAprobadosLocal tenía "${_claveRec}" marcada como procesada, pero la recepción real sigue con ${_recCheck.cantidadPendiente} pendientes. Se depura la marca local y se permite continuar.`);
        StorageService.set('_idsAprobadosLocal', _recAprobadas.filter(id => id !== _claveRec));
    }
    // ──────────────────────────────────────────────────────────────────────

    const cantidad = parseInt(document.getElementById('rfCantidad').value);
    const colorRecepcion = document.getElementById('rfColor').value.trim() || 'General';
    const ubicacionRecepcion = document.getElementById('rfUbicacion').value;

    if (!ubicacionRecepcion || ubicacionRecepcion === "General") {
        alert("❌ BLOQUEO DE AUDITORÍA: Está estrictamente prohibido ingresar mercancía sin declarar la bodega física de destino. Selecciona una ubicación válida.");
        return; // El return aquí "mata" la función, no guarda nada y no deja avanzar.
    }

    let recs = StorageService.get("recepciones", []);
    const index = recs.findIndex(r => r.id == idRecepcion);
    if (index === -1) return;
    const rec = recs[index];

    if (isNaN(cantidad) || cantidad <= 0 || cantidad > rec.cantidadPendiente) {
        return alert("⚠️ Cantidad no válida o mayor a lo pendiente.");
    }

    let productos = StorageService.get("productos", []);
    let movimientosInventario = StorageService.get("movimientosInventario", []);
    const prod = productos.find(p => String(p.id) === String(rec.productoId));

    // 🚛 Maniobras (opcional): se registran ANTES de tocar inventario. Si algo falla, se aborta sin dejar nada a medias.
    let gastoManiobras = null;
    if (prod) {
        const maniobras = window._leerBloqueManiobras('rf');
        if (maniobras.error) return alert(maniobras.error);
        if (maniobras.aplica) {
            const rMan = window.registrarGastoManiobras({
                monto: maniobras.monto, cuentaId: maniobras.cuentaId, etiqueta: maniobras.etiqueta,
                descripcion: `Maniobras recepción — ${rec.productoNombre} (${rec.proveedor || 'proveedor'})` + (maniobras.persona ? ` · ${maniobras.persona}` : ''),
                origen: 'recepcion_directa', ordenCompraId: null, folioOC: rec.folio || null, recepcionId: rec.id,
                proveedor: rec.proveedor || '', persona: maniobras.persona, notas: maniobras.nota
            });
            if (!rMan.ok) return alert(`No se pudo registrar el gasto de maniobras: ${rMan.error}\n\nLa recepción NO se procesó. Nada se guardó.`);
            gastoManiobras = rMan.gasto;
        }
    }

    if (prod) {
        // 1. Afectar Stock General
        prod.stock = (parseInt(prod.stock) || 0) + cantidad;

        // 2. Afectar Variantes (Color/Ubicación)
        if (!prod.variantes) prod.variantes = [];
        
        const varExistente = prod.variantes.find(v => 
            (v.color || "General").toUpperCase() === colorRecepcion.toUpperCase() && 
            (v.ubicacion || "General").toUpperCase() === ubicacionRecepcion.toUpperCase()
        );

        if (varExistente) {
            varExistente.stock = (Number(varExistente.stock) || 0) + cantidad;
        } else {
            prod.variantes.push({ color: colorRecepcion, ubicacion: ubicacionRecepcion, stock: cantidad });
        }
        
        // 3. Afectar KARDEX detallado
        movimientosInventario.push({
            id: Date.now() + Math.random(),
            productoId: String(prod.id),
            productoNombre: prod.nombre,
            tipo: 'entrada',
            cantidad,
            costoUnitario: Number(rec.costoUnitario || rec.costo || prod.costo || 0),
            costo: Number(rec.costoUnitario || rec.costo || prod.costo || 0),
            precioCompra: Number(rec.costoUnitario || rec.costo || prod.costo || 0),
            valor: cantidad * Number(rec.costoUnitario || rec.costo || prod.costo || 0),
            proveedor: rec.proveedor || '',
            referencia: rec.folio || rec.compraId || `REC-${rec.id}`,
            compraId: rec.compraId || null,
            ubicacion: ubicacionRecepcion,
            color: colorRecepcion,
            concepto: `Recepción Pendiente - Prov: ${rec.proveedor} (${colorRecepcion}) -> Ingresado a [${ubicacionRecepcion}]`,
            fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString()
        });
    } else {
        return alert("❌ Error: El producto ya no existe en la base de datos.");
    }

    // 4. Actualizar la tarjeta de Recepción
    rec.cantidadRecibida += cantidad;
    rec.cantidadPendiente -= cantidad;
    if (rec.cantidadPendiente === 0) rec.estatus = "Completado";
    rec.ubicacion = ubicacionRecepcion;
    rec.color = colorRecepcion;
    if (gastoManiobras) {
        rec.maniobras = [...(Array.isArray(rec.maniobras) ? rec.maniobras : []), { gastoId: gastoManiobras.id, monto: gastoManiobras.monto, fecha: gastoManiobras.fecha, cuenta: gastoManiobras.etiquetaCuenta, persona: gastoManiobras.persona || '', cantidad }];
    }

    if (rec.esConsignacion) {
        _agregarConsignacionesActivasDesdeArticulos({
            compraId: rec.compraId,
            proveedor: rec.proveedor,
            proveedorId: rec.proveedorId || null,
            folioOrigen: rec.folio || `REC-${rec.id}`,
            fecha: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : new Date().toLocaleDateString(),
            articulos: [{
                productoId: rec.productoId,
                nombre: rec.productoNombre,
                costo: Number(rec.costoUnitario || rec.costo || 0),
                cantidad,
                color: colorRecepcion,
                ubicacion: ubicacionRecepcion
            }],
            cantidadCampo: 'cantidad',
            factorCosto: 1,
            origen: 'recepcionPendiente'
        });
    }

    recs[index] = rec;
    
    StorageService.set("recepciones", recs);
    StorageService.set("productos", productos);
    StorageService.set("movimientosInventario", movimientosInventario);

    // ── Marcar recepción como procesada en lista local persistente ────────
    const listaRec = StorageService.get('_idsAprobadosLocal', []);
    if (!listaRec.includes(_claveRec)) {
        listaRec.push(_claveRec);
        StorageService.set('_idsAprobadosLocal', listaRec.slice(-2000));
    }
    // ──────────────────────────────────────────────────────────────────────

    document.querySelector('[data-modal="recepcion-fisica"]').remove();
    alert(`✅ Recepción procesada exitosamente.\nInventario sumado a la bodega: [${ubicacionRecepcion}].` + (gastoManiobras ? `\n🚛 Gasto de maniobras registrado: ${dinero(gastoManiobras.monto)} (sale de ${gastoManiobras.etiquetaCuenta}).` : ''));
    renderRecepciones();
};

window.verDetalleCompra = function(idCuenta) {
    const cuentas = StorageService.get("cuentasPorPagar", []);
    const c = cuentas.find(x => String(x.id) === String(idCuenta));
    if (!c) return;

    // 1. Buscar el origen del pedido
    const compras = StorageService.get("compras", []);
    const ordenes = _getOrdenesCompra();
    let compraOriginal = compras.find(comp => String(comp.id) === String(c.id) || String(comp.id) === String(c.compraId)) ||
                         ordenes.find(oc => String(oc.id) === String(c.id) || String(oc.id) === String(c.compraId));

    // 2. Extraer artículos
    let listaArticulos = [];
    if (Array.isArray(c.articulos) && c.articulos.length > 0) {
        listaArticulos = c.articulos;
    } else if (compraOriginal && compraOriginal.articulos && Array.isArray(compraOriginal.articulos)) {
        listaArticulos = compraOriginal.articulos;
    } else {
        const kardex = StorageService.get("movimientosInventario", []);
        const movs = kardex.filter(m => String(m.compraId) === String(c.compraId) || String(m.compraId) === String(c.id));
        if (movs.length > 0) {
            listaArticulos = movs.map(m => ({ producto: m.productoNombre, cantidad: parseFloat(m.cantidad) || 1, costo: parseFloat(m.costoUnitario) || 0 }));
        } else {
            const cant = parseFloat(c.cantidad || 1);
            const totalC = parseFloat(c.total || 0);
            listaArticulos.push({ producto: c.producto || 'Mercancía General', cantidad: cant, costo: cant > 0 ? (totalC / cant) : totalC });
        }
    }

    // 3. Tabla de artículos
    let filasHTML = '';
    let subtotalReal = 0;
    listaArticulos.forEach(art => {
        const cant = parseFloat(art.cantidadRec ?? art.cantidad ?? art.cant ?? 1) || 1;
        const costoNeto = parseFloat(art.costo ?? art.costoUnitario ?? art.precioOriginal ?? 0) || 0;
        const importe = cant * costoNeto;
        subtotalReal += importe;
        filasHTML += `
            <tr style="border-bottom:1px solid #e2e8f0;">
                <td style="padding:10px;">${art.nombre || art.producto || art.productoNombre || 'Artículo'}
                    ${art.caracteristicas ? `<br><small style="color:#64748b;">${art.caracteristicas}</small>` : ''}</td>
                <td style="padding:10px;text-align:center;">${cant}</td>
                <td style="padding:10px;text-align:right;">${dinero(costoNeto)}</td>
                <td style="padding:10px;text-align:right;font-weight:bold;">${dinero(importe)}</td>
            </tr>`;
    });
    if (subtotalReal < (parseFloat(c.total) || 0)) subtotalReal = parseFloat(c.total);

    // 4. MOTOR DE FUSIÓN Y AUDITORÍA (Cura la Billetera Rota)
    let abonos = Array.isArray(c.abonos) ? [...c.abonos] : [];
    
    // Rescatar abonos perdidos que se hicieron desde la pantalla de Órdenes de Compra
    if (compraOriginal && Array.isArray(compraOriginal.pagos) && !c.noRescatarPagosOC) {
        compraOriginal.pagos.forEach(pagoOC => {
            const yaExiste = abonos.find(a => a.fecha === pagoOC.fecha && a.monto === pagoOC.monto);
            if (!yaExiste) abonos.push(pagoOC);
        });
    }

    const totalAbonado = abonos.reduce((s, a) => s + (parseFloat(a.monto) || 0), 0);

    // Determinar si hay un anticipo REAL que NO esté ya representado en c.abonos.
    // Cuando los pagos de la Orden de Compra se fusionan en abonos (líneas ~781-786),
    // el campo anticipo_pagado queda igual a la suma de esos abonos → si se mostrara
    // la fila de anticipo Y los abonos individuales se estaría duplicando el monto.
    let anticipoInicial = 0;
    let mostrarFilaAnticipo = false;

    if (compraOriginal && parseFloat(compraOriginal.anticipo_pagado) > 0.01 && !c.noRescatarPagosOC) {
        const ap = parseFloat(compraOriginal.anticipo_pagado);
        // Verificar si los pagos de la OC ya fueron absorbidos por c.abonos
        const pagosOC = Array.isArray(compraOriginal.pagos) ? compraOriginal.pagos : [];
        const pagosYaEnAbonos = pagosOC.length > 0 && pagosOC.every(p =>
            abonos.some(a =>
                a.fecha === p.fecha &&
                Math.abs((parseFloat(a.monto) || 0) - (parseFloat(p.monto) || 0)) < 0.01
            )
        );
        if (!pagosYaEnAbonos) {
            // Anticipo genuino que no está en los abonos individuales → mostrarlo
            anticipoInicial = ap;
            mostrarFilaAnticipo = true;
        }
        // Si pagosYaEnAbonos === true: los abonos individuales YA muestran esos pagos,
        // no agregar fila de anticipo ni sumarlo al total.
    }

    // Saldo verdadero: siempre recalcular desde cero para corregir cualquier
    // valor mal guardado por el bug del doble conteo anterior.
    // Solo se suma anticipoInicial si es un pago genuino no representado en abonos.
    const saldoPendienteVerdadero = Math.max(
        0,
        subtotalReal - totalAbonado - (mostrarFilaAnticipo ? anticipoInicial : 0)
    );

    // Auto-Reparación silenciosa en la base de datos (Si estaban desincronizados, los arregla)
    if (Math.abs((parseFloat(c.saldoPendiente) || 0) - saldoPendienteVerdadero) > 0.01 || c.abonos?.length !== abonos.length) {
        c.saldoPendiente = saldoPendienteVerdadero;
        c.abonos = abonos;
        StorageService.set("cuentasPorPagar", cuentas);
    }

    const saldoPendiente = saldoPendienteVerdadero;
    const cfgEmpresa = StorageService.get('configEmpresa', {}) || {};
    const empresaNombre = cfgEmpresa.nombre || 'Muebleria Mi Pueblito';
    const empresaTel = cfgEmpresa.telefono || cfgEmpresa.celular || '';
    const empresaDir = cfgEmpresa.direccion || '';
    const detalleDomId = `estado-cuenta-proveedor-${String(c.id).replace(/[^a-zA-Z0-9_-]/g, '-')}`;

    let movimientosHTML = '';
    const filasOrdenadas = [];

    // Fila de compra inicial
    filasOrdenadas.push(`
        <tr style="border-bottom:1px solid #e2e8f0; background:#fefce8;">
            <td style="padding:10px;">${c.fecha || '-'}</td>
            <td style="padding:10px;">Compra registrada</td>
            <td style="padding:10px;text-align:right;color:#dc2626;font-weight:bold;">${dinero(subtotalReal)}</td>
            <td style="padding:10px;text-align:right;">—</td>
            <td style="padding:10px;text-align:right;font-weight:bold;color:#dc2626;">${dinero(subtotalReal)}</td>
        </tr>`);

    // Anticipo al registrar (solo si es un pago genuino no representado en los abonos)
    let saldoCorriente = subtotalReal;
    if (mostrarFilaAnticipo) {
        saldoCorriente -= anticipoInicial;
        filasOrdenadas.push(`
            <tr style="border-bottom:1px solid #e2e8f0; background:#f0fdf4;">
                <td style="padding:10px;">${c.fecha || '-'}</td>
                <td style="padding:10px;">Anticipo al registrar compra</td>
                <td style="padding:10px;text-align:right;">—</td>
                <td style="padding:10px;text-align:right;color:#16a34a;font-weight:bold;">${dinero(anticipoInicial)}</td>
                <td style="padding:10px;text-align:right;font-weight:bold;color:#dc2626;">${dinero(saldoCorriente)}</td>
            </tr>`);
    }

    // 🛡️ Abonos ordenados cronológicamente (no venían ordenados) para que
    // el saldo corrido se calcule correctamente antes de invertir el
    // orden de presentación.
    const abonosOrdenados = abonos.slice().sort((a, b) => {
        const fa = (window.parseFechaMX ? window.parseFechaMX(a.fecha) : new Date(a.fecha || 0))?.getTime() || 0;
        const fb = (window.parseFechaMX ? window.parseFechaMX(b.fecha) : new Date(b.fecha || 0))?.getTime() || 0;
        return fa - fb;
    });
    abonosOrdenados.forEach(ab => {
        saldoCorriente -= (parseFloat(ab.monto) || 0);
        const fechaAb = ab.fecha ? window.formatearFechaMX(ab.fecha) : '-';
        filasOrdenadas.push(`
            <tr style="border-bottom:1px solid #e2e8f0; background:#f0fdf4;">
                <td style="padding:10px;">${fechaAb}</td>
                <td style="padding:10px;">Abono — ${ab.cuenta || 'No especificado'}
                    <button onclick="anularPagoProveedor('${c.id}','${ab.fecha}',${parseFloat(ab.monto) || 0})" title="Anular este pago" style="margin-left:8px;padding:2px 8px;background:#fff;color:#dc2626;border:1px solid #fca5a5;border-radius:5px;font-size:11px;font-weight:bold;cursor:pointer;">Anular</button></td>
                <td style="padding:10px;text-align:right;">—</td>
                <td style="padding:10px;text-align:right;color:#16a34a;font-weight:bold;">${dinero(ab.monto)}</td>
                <td style="padding:10px;text-align:right;font-weight:bold;color:${saldoCorriente > 0.01 ? '#dc2626' : '#16a34a'};">${dinero(Math.max(0, saldoCorriente))}</td>
            </tr>`);
    });

    // 📅 Más reciente primero: el saldo corrido ya se calculó arriba en
    // orden cronológico real; aquí solo se invierte para mostrarlo.
    movimientosHTML = filasOrdenadas.slice().reverse().join('');

    // 5. Modal HTML
    const modalHTML = `
        <div data-modal="detalle-compra" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);backdrop-filter:blur(3px);z-index:6000;display:flex;justify-content:center;align-items:flex-start;overflow-y:auto;padding:20px;">
            <div style="background:white;padding:0;border-radius:10px;width:95%;max-width:900px;box-shadow:0 20px 25px -5px rgba(0,0,0,0.1);margin:auto;overflow:hidden;">

                <div id="${detalleDomId}" style="background:white;padding:32px;color:#0f172a;">
                <div style="border-bottom:3px solid #1e3a8a;padding-bottom:12px;margin-bottom:20px;display:flex;justify-content:space-between;align-items:flex-start;gap:18px;">
                    <div>
                        <div style="display:flex;align-items:center;gap:12px;margin-bottom:10px;">
                            <img src="img/Logo.svg" style="height:46px;max-width:130px;object-fit:contain;" onerror="this.style.display='none'">
                            <div>
                                <div style="font-size:17px;font-weight:900;color:#1e3a8a;">${empresaNombre}</div>
                                ${empresaDir ? `<div style="font-size:11px;color:#64748b;">${empresaDir}</div>` : ''}
                                ${empresaTel ? `<div style="font-size:11px;color:#64748b;">Tel. ${empresaTel}</div>` : ''}
                            </div>
                        </div>
                        <h2 style="margin:0;color:#1e3a8a;font-size:22px;font-weight:800;">ESTADO DE CUENTA — PROVEEDOR</h2>
                        <p style="margin:4px 0 0;color:#64748b;font-size:13px;">Folio interno: <strong>#${c.compraId || c.id}</strong></p>
                    </div>
                    <div style="text-align:right;">
                        <button onclick="document.querySelector('[data-modal=&quot;detalle-compra&quot;]')?.remove();" style="background:none;border:none;font-size:24px;cursor:pointer;color:#94a3b8;">✕</button>
                        <p style="margin:8px 0 0;color:#64748b;font-size:13px;">Fecha: <strong>${c.fecha || '-'}</strong></p>
                        <p style="margin:4px 0 0;color:#64748b;font-size:12px;">Emitido: <strong>${window.formatearFechaMX ? window.formatearFechaMX(new Date()) : new Date().toLocaleString('es-MX')}</strong></p>
                    </div>
                </div>

                <div style="background:#f8fafc;padding:12px 16px;border-radius:8px;border:1px solid #e2e8f0;margin-bottom:20px;">
                    <p style="margin:0;font-size:11px;color:#64748b;text-transform:uppercase;font-weight:bold;">Proveedor / Acreedor</p>
                    <p style="margin:4px 0 0;font-weight:bold;font-size:18px;color:#0f172a;">${c.proveedor || 'No especificado'}</p>
                    <p style="margin:4px 0 0;color:#64748b;font-size:13px;">Método: ${c.formaPagoTexto || c.metodo || '-'}</p>
                </div>

                <h3 style="color:#374151;font-size:14px;font-weight:700;text-transform:uppercase;margin:0 0 8px;">Detalle de lo comprado</h3>
                <div style="overflow-x:auto;margin-bottom:24px;">
                    <table style="width:100%;border-collapse:collapse;font-size:13px;">
                        <thead style="background:#f1f5f9;color:#475569;">
                            <tr>
                                <th style="padding:10px;text-align:left;">Producto</th>
                                <th style="padding:10px;text-align:center;">Cant.</th>
                                <th style="padding:10px;text-align:right;">Costo</th>
                                <th style="padding:10px;text-align:right;">Importe</th>
                            </tr>
                        </thead>
                        <tbody>${filasHTML}</tbody>
                        <tfoot>
                            <tr style="background:#f8fafc;font-weight:bold;">
                                <td colspan="3" style="padding:10px;text-align:right;color:#374151;">Total de compra:</td>
                                <td style="padding:10px;text-align:right;color:#1e3a8a;font-size:15px;">${dinero(subtotalReal)}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>

                <h3 style="color:#374151;font-size:14px;font-weight:700;text-transform:uppercase;margin:0 0 8px;">Historial de movimientos</h3>
                <div style="overflow-x:auto;margin-bottom:24px;">
                    <table style="width:100%;border-collapse:collapse;font-size:13px;">
                        <thead style="background:#f1f5f9;color:#475569;">
                            <tr>
                                <th style="padding:10px;text-align:left;">Fecha</th>
                                <th style="padding:10px;text-align:left;">Concepto</th>
                                <th style="padding:10px;text-align:right;">Cargo (+)</th>
                                <th style="padding:10px;text-align:right;">Abono (−)</th>
                                <th style="padding:10px;text-align:right;">Saldo</th>
                            </tr>
                        </thead>
                        <tbody>${movimientosHTML}</tbody>
                    </table>
                </div>

                <div style="display:flex;justify-content:flex-end;">
                    <div style="width:300px;background:#f8fafc;padding:18px;border-radius:8px;border:1px solid #e2e8f0;">
                        <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                            <span style="color:#64748b;font-size:13px;">Total compra:</span>
                            <strong style="color:#0f172a;">${dinero(subtotalReal)}</strong>
                        </div>
                        <div style="display:flex;justify-content:space-between;margin-bottom:8px;color:#16a34a;">
                            <span style="font-size:13px;">Total abonado:</span>
                            <strong>− ${dinero(totalAbonado + (mostrarFilaAnticipo ? anticipoInicial : 0))}</strong>
                        </div>
                        <div style="display:flex;justify-content:space-between;border-top:2px solid #cbd5e1;padding-top:10px;font-size:16px;color:#dc2626;">
                            <strong>SALDO A PAGAR:</strong>
                            <strong>${dinero(saldoPendiente)}</strong>
                        </div>
                    </div>
                </div>

                <div style="display:grid;grid-template-columns:1fr 1fr;gap:42px;margin-top:42px;color:#334155;font-size:12px;">
                    <div style="border-top:1px solid #94a3b8;padding-top:8px;text-align:center;">Elaboro / Administracion</div>
                    <div style="border-top:1px solid #94a3b8;padding-top:8px;text-align:center;">Recibio / Proveedor</div>
                </div>
                <p style="margin:22px 0 0;color:#64748b;font-size:11px;line-height:1.4;">Documento informativo generado con base en compras, recepciones y abonos registrados en el sistema. Cualquier aclaracion debe realizarse contra comprobantes de pago y documentos de recepcion.</p>
                </div>

                <div style="padding:16px 32px;background:#f8fafc;text-align:right;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;">
                    <button onclick="document.querySelector('[data-modal=&quot;detalle-compra&quot;]')?.remove();" style="padding:10px 22px;background:#64748b;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">Cerrar</button>
                    <button onclick="imprimirEstadoCuentaProveedor('${c.id}')" style="padding:10px 22px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">PDF / Ticket / Imagen</button>
                    ${saldoPendiente > 0 ? (
                        c.origenConsignacion || String(c.folioOrigen).startsWith('RCON-')
                        ? `<button onclick="document.querySelector('[data-modal=&quot;detalle-compra&quot;]')?.remove(); abrirModalPagoConsignacion('${c.id}');" style="padding:10px 22px;background:#be123c;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">💸 Pagar Venta Consignación</button>`
                        : `<button onclick="document.querySelector('[data-modal=&quot;detalle-compra&quot;]')?.remove(); registrarAbonoProveedor('${c.id}');" style="padding:10px 22px;background:#1e3a8a;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">💵 Registrar Abono</button>`
                    ) : ''}
                </div>
            </div>
        </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
};

function _estadoCuentaProveedorDomId(idCuenta) {
    return `estado-cuenta-proveedor-${String(idCuenta).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

function _clonarEstadoCuentaProveedor(idCuenta) {
    const original = document.getElementById(_estadoCuentaProveedorDomId(idCuenta));
    if (!original) return null;
    const clone = original.cloneNode(true);
    clone.querySelectorAll('button').forEach(btn => btn.remove());
    // 📱 720px (formato tablet), igual que Estado de Cuenta Cliente. Las
    // tablas de este documento ya viven dentro de contenedores
    // overflow-x:auto, así que se ajustan sin recortarse.
    clone.style.width = '720px';
    clone.style.maxWidth = '720px';
    clone.style.margin = '0 auto';
    clone.style.boxSizing = 'border-box';
    return clone;
}

window.imprimirEstadoCuentaProveedor = function(idCuenta) {
    const clone = _clonarEstadoCuentaProveedor(idCuenta);
    if (!clone) return alert('Abre primero el estado de cuenta para imprimirlo.');
    if (window.TicketService?.elegirFormato) {
        window.TicketService.elegirFormato({
            html: clone.outerHTML,
            title: 'Estado de cuenta proveedor',
            filename: `estado_proveedor_${idCuenta}`,
            pageSize: 'letter'
        });
        return;
    }
    if (window.TicketService?.openDocument) {
        window.TicketService.openDocument(clone.outerHTML, { title: 'Estado de cuenta proveedor', filename: `estado_proveedor_${idCuenta}`, pageSize: 'letter', autoPrint: true });
        return;
    }
    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w) return alert('Habilita las ventanas emergentes para imprimir el estado de cuenta.');
    w.document.write(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
        <title>Estado de cuenta proveedor</title>
        <style>
            *{box-sizing:border-box}
            body{font-family:Arial,sans-serif;background:#f1f5f9;margin:0;padding:22px;color:#0f172a}
            .toolbar{display:flex;justify-content:center;gap:10px;margin-bottom:16px}
            .toolbar button{padding:10px 18px;border:0;border-radius:7px;background:#1e40af;color:white;font-weight:bold;cursor:pointer}
            @media print{body{background:white;padding:0}.toolbar{display:none!important}@page{margin:12mm}}
        </style></head><body>
        <div class="toolbar"><button onclick="window.print()">Imprimir / Guardar PDF</button></div>
        ${clone.outerHTML}
        <script>setTimeout(function(){ window.focus(); }, 200);<\/script>
    </body></html>`);
    w.document.close();
};

function _cargarHtml2CanvasEstadoProveedor(cb) {
    if (typeof html2canvas !== 'undefined') return cb();
    document.getElementById('html2canvas-estado-proveedor')?.remove();
    const script = document.createElement('script');
    script.id = 'html2canvas-estado-proveedor';
    script.src = new URL('js/vendor/html2canvas.min.js', document.baseURI).href;
    script.onload = cb;
    script.onerror = () => { script.remove(); alert('No se pudo cargar el motor de imagen. Usa Imprimir / PDF o revisa tu conexion.'); };
    document.head.appendChild(script);
}

window.registrarAbonoProveedor = function(idCuenta) {
    const cuentas = StorageService.get("cuentasPorPagar", []);
    const index = cuentas.findIndex(c => String(c.id) === String(idCuenta));
    if (index === -1) { console.error("No se encontró la cuenta para abonar"); return; }
    const cuenta = cuentas[index];
    document.querySelector('[data-modal="abono-proveedor"]')?.remove();
    
    // Generar fecha hoy
    const fechaHoy = _comprasHoyInput();

    const modalHTML = `
    <div data-modal="abono-proveedor" style="position:fixed;inset:0;background:rgba(0,0,0,0.8);z-index:6000;display:flex;justify-content:center;align-items:center;">
        <div style="background:white;padding:30px;border-radius:15px;width:90%;max-width:550px;max-height:90vh;overflow-y:auto;">
            <h2 style="margin-top:0;">💵 Pagar a ${cuenta.proveedor}</h2>
            <div style="background:#f8f9fa;padding:15px;border-radius:8px;margin-bottom:20px;">
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                    <div><small style="color:#718096;">Producto</small><br><strong>${cuenta.producto || '-'}</strong></div>
                    <div><small style="color:#718096;">Saldo Pendiente</small><br><strong style="color:#e74c3c;font-size:20px;">${dinero(cuenta.saldoPendiente)}</strong></div>
                </div>
            </div>
            
            <div style="margin-bottom:20px;">
                <label style="font-weight:bold;display:block;margin-bottom:8px;">Fecha del Pago:</label>
                <input type="date" id="fechaAbonoProv" value="${fechaHoy}" style="width:100%;padding:12px;border:1px solid #cbd5e1;border-radius:6px;">
            </div>

            <div style="margin-bottom:20px;">
                <label style="font-weight:bold;display:block;margin-bottom:8px;">Monto del pago ($):</label>
                <input type="number" id="montoAbonoProveedor" placeholder="0.00" min="0" max="${cuenta.saldoPendiente}"
                       style="width:100%;padding:12px;font-size:16px;border:2px solid #3498db;border-radius:6px;">
            </div>
            <div style="margin-bottom:20px;">
                <label style="font-weight:bold;display:block;margin-bottom:8px;">💳 ¿De dónde sale el dinero?</label>
                ${_buildSelectorCuentas('cuentaOrigen_proveedor', false)}
            </div>
            <div style="display:flex;gap:10px;">
                <button onclick="confirmarAbonoProveedor('${idCuenta}')"
                        style="flex:1;padding:12px;background:#27ae60;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">
                    ✅ Registrar Pago
                </button>
                <button onclick="document.querySelector('[data-modal=&quot;abono-proveedor&quot;]')?.remove();"
                        style="flex:1;padding:12px;background:#e74c3c;color:white;border:none;border-radius:6px;cursor:pointer;">
                    ✕ Cancelar
                </button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
};

window.confirmarAbonoProveedor = function(idCuenta) {
    if (!_comprasRequireAdmin('Registrar pago a proveedor')) return;
    const fechaInput = document.getElementById("fechaAbonoProv").value;
    if (!fechaInput) return alert("❌ Error: Debes especificar la fecha del pago.");
    const fechaPagoFinal = `${fechaInput}T12:00:00.000`;
    
    const montoAbono = parseFloat(document.getElementById("montoAbonoProveedor")?.value);
    let cuentas = StorageService.get("cuentasPorPagar", []);
    const index = cuentas.findIndex(c => String(c.id) === String(idCuenta));
    if (index === -1) return;
    const cuenta = cuentas[index];

    // Sustituimos ValidatorService por una validación nativa a prueba de balas
    if (isNaN(montoAbono) || montoAbono <= 0) return alert("⚠️ Ingresa un monto válido mayor a $0.");
    if (montoAbono > cuenta.saldoPendiente + 0.01) return alert(`⚠️ El monto excede el saldo pendiente (${dinero(cuenta.saldoPendiente)}).`);

    const { medioPago, cuentaId, etiqueta } = _getCuentaSeleccionada('proveedor');
    
    const msjConf = `¿CONFIRMAR PAGO A PROVEEDOR?\n\nProveedor: ${cuenta.proveedor}\nMonto a abonar: ${dinero(montoAbono)}\nOrigen del dinero: ${etiqueta}\n\n¿Deseas continuar?`;
    if (!confirm(msjConf)) return;

    // 1. Descontar el dinero del banco o caja — SOLO si tiene éxito seguimos.
    const _egresoOkPagoProv = window._egresarCuenta({
        monto: montoAbono,
        cuentaId,
        etiqueta,
        concepto: `Pago a proveedor ${cuenta.proveedor}${cuenta.producto ? ' - ' + cuenta.producto : ''}`,
        referencia: `ABONO-PROV-${idCuenta}`,
        fecha: fechaPagoFinal 
    });
    if (!_egresoOkPagoProv) {
        alert(`No se pudo registrar el egreso de caja para "${etiqueta || cuentaId}".\n\nEl pago NO se aplicó a la cuenta del proveedor. Verifica que esa cuenta exista.`);
        return;
    }

    // 2. Registrar abono en Cuenta Por Pagar
    cuenta.saldoPendiente -= montoAbono;
    if (!Array.isArray(cuenta.abonos)) cuenta.abonos = [];
    cuenta.abonos.push({
        fecha: fechaPagoFinal,
        monto: montoAbono,
        cuenta: etiqueta || 'No especificada'
    });
    StorageService.set("cuentasPorPagar", cuentas);
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'PAGO_PROVEEDOR',
            modulo: 'Compras',
            entidad: 'cuentasPorPagar',
            entidadId: idCuenta,
            detalle: `Pago a proveedor ${cuenta.proveedor || ''}`.trim(),
            monto: montoAbono,
            severidad: 'riesgo',
            datos: { proveedor: cuenta.proveedor, producto: cuenta.producto, cuentaId, etiqueta, saldoRestante: cuenta.saldoPendiente }
        });
    }

    // 3. SINCRONIZACIÓN BARRERA: Si esta deuda viene de una Orden de Compra, actualizar la OC también
    if (cuenta.compraId) {
        let ordenes = _getOrdenesCompra();
        let idxOC = ordenes.findIndex(o => String(o.id) === String(cuenta.compraId));
        if (idxOC !== -1) {
            ordenes[idxOC].saldoPendiente = Math.max(0, (ordenes[idxOC].saldoPendiente || 0) - montoAbono);
            if (!Array.isArray(ordenes[idxOC].pagos)) ordenes[idxOC].pagos = [];
            ordenes[idxOC].pagos.push({ fecha: fechaPagoFinal, monto: montoAbono, cuenta: etiqueta });
            StorageService.set("ordenesCompra", ordenes);
        }
    }

    alert("✅ Pago registrado y sincronizado correctamente en todos los módulos.");
    document.querySelector('[data-modal="abono-proveedor"]')?.remove();
    if (typeof renderCuentasPorPagar === 'function') renderCuentasPorPagar();
};
window.confirmarAbonoProveedor = confirmarAbonoProveedor;

// ── Anular un pago a proveedor (deja todo como si nunca se hubiera hecho) ──
// Revierte: 1) saldo de la cuenta de banco/caja y borra el movimiento,
// 2) el abono en Cuentas por Pagar, 3) el pago en la Orden de Compra.
function _borrarMovimientosCajaFirestoreProv(ids) {
    try {
        if (!ids || !ids.length) return Promise.resolve();
        if (!window._firebaseActivo || !window._db) return Promise.resolve();
        const col = window._db.collection('posData').doc('movimientosCaja').collection('registros');
        return Promise.all(ids.map(id => {
            const clave = String(id).replace(/\//g, '-').slice(0, 400);
            return col.doc(clave).delete().catch(e => console.warn('No se pudo borrar movimientoCaja en Firestore:', clave, e));
        }));
    } catch (e) { return Promise.resolve(); }
}

window.anularPagoProveedor = function(idCuenta, fechaAbono, montoAbono) {
    if (!_comprasRequireAdmin('Anular pago a proveedor')) return;
    const monto = Number(montoAbono);
    if (!(monto > 0)) return alert('Monto inválido.');

    const cuentas = StorageService.get('cuentasPorPagar', []);
    const cuenta = cuentas.find(c => String(c.id) === String(idCuenta));
    if (!cuenta) return alert('No encontré la cuenta por pagar.');

    const ordenes = _getOrdenesCompra();
    const idxOC = ordenes.findIndex(o => String(o.id) === String(cuenta.id) || String(o.id) === String(cuenta.compraId));
    const oc = idxOC !== -1 ? ordenes[idxOC] : null;

    const mismoPago = p => p && String(p.fecha) === String(fechaAbono) && Math.abs((parseFloat(p.monto) || 0) - monto) < 0.01;
    const iAb = Array.isArray(cuenta.abonos) ? cuenta.abonos.findIndex(mismoPago) : -1;
    const iPagoOC = oc && Array.isArray(oc.pagos) ? oc.pagos.findIndex(mismoPago) : -1;
    if (iAb === -1 && iPagoOC === -1) return alert('No encontré ese pago para anularlo. Cierra y vuelve a abrir el estado de cuenta.');
    const pago = iAb !== -1 ? cuenta.abonos[iAb] : oc.pagos[iPagoOC];
    const pagoOC = iPagoOC !== -1 ? oc.pagos[iPagoOC] : null;

    // Localizar el egreso en banco/caja
    const movs = StorageService.get('movimientosCaja', []);
    const refProv = `ABONO-PROV-${idCuenta}`;
    const idOp = (pagoOC && (pagoOC.idOperacion || pagoOC.referencia)) || pago.idOperacion || null;
    const dia = String(fechaAbono).slice(0, 10);
    const esEgreso = m => m.tipo === 'egreso' && Math.abs(Number(m.monto) - monto) < 0.01;
    let mov = null;
    if (idOp) mov = movs.find(m => esEgreso(m) && (m.idOperacion === idOp || m.referencia === idOp));
    if (!mov) mov = movs.find(m => esEgreso(m) && m.referencia === refProv && String(m.fecha).slice(0, 10) === dia);
    if (!mov) mov = movs.find(m => esEgreso(m) && m.referencia === refProv);

    let msj = `¿ANULAR ESTE PAGO A PROVEEDOR?\n\nProveedor: ${cuenta.proveedor || ''}\nMonto: ${dinero(monto)}\nFecha: ${dia}\nCuenta: ${pago.cuenta || '-'}\n\n` +
        `Se hará como si nunca se hubiera registrado:\n• Se regresa el dinero a la cuenta de banco/caja y se borra su movimiento\n• Se quita el abono de Cuentas por Pagar\n• Se quita el pago de la Orden de Compra (el saldo vuelve a subir)`;
    if (!mov) msj += `\n\n⚠️ NO encontré el movimiento de banco/caja de este pago. Si continúas, solo se anula en CxP/OC y NO se toca ninguna cuenta bancaria.`;
    else if (mov.conciliado || mov.grupoConciliacion || mov.referenciaBancaria) msj += `\n\n⚠️ Ese movimiento aparece como conciliado con el banco. Revisa la conciliación después.`;
    if (!confirm(msj)) return;

    // 1) Banco / caja
    if (mov) {
        const r = _resolverCuentaMovimiento(mov.cuenta);
        if (!r.ok) return alert(`No encontré la cuenta "${mov.etiquetaCuenta || mov.cuenta}". No se anuló nada.`);
        r.cuentas[r.idx].saldo = (Number(r.cuentas[r.idx].saldo) || 0) + monto;
        const tabla = r.tipo === 'efectivo' ? 'cuentasEfectivo' : 'cuentas-bancarias';
        if (typeof StorageService.actualizarAtomo === 'function') {
            StorageService.actualizarAtomo(tabla, r.idRegistro || r.cuentaRealId, { saldo: r.cuentas[r.idx].saldo });
        } else {
            StorageService.set(tabla, r.cuentas);
        }
        StorageService.setInmediato('movimientosCaja', movs.filter(m => m.id !== mov.id));
        _borrarMovimientosCajaFirestoreProv([mov.id]);
    }

    // 2) Cuenta por pagar
    if (iAb !== -1) {
        cuenta.abonos.splice(iAb, 1);
        cuenta.saldoPendiente = Math.round(((parseFloat(cuenta.saldoPendiente) || 0) + monto) * 100) / 100;
        StorageService.set('cuentasPorPagar', cuentas);
    }

    // 3) Orden de compra
    if (oc && iPagoOC !== -1) {
        oc.pagos.splice(iPagoOC, 1);
        oc.saldoPendiente = Math.round(((parseFloat(oc.saldoPendiente) || 0) + monto) * 100) / 100;
        // Los abonos hechos desde la pantalla de OC también suben "anticipo_pagado"
        if (pagoOC.idOperacion) oc.anticipo_pagado = Math.max(0, (parseFloat(oc.anticipo_pagado) || 0) - monto);
        StorageService.set('ordenesCompra', ordenes);
    }

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'PAGO_PROVEEDOR_ANULADO', modulo: 'Compras', entidad: 'cuentasPorPagar', entidadId: idCuenta,
            detalle: `Anulación de pago a proveedor ${cuenta.proveedor || ''}`.trim(), monto, severidad: 'riesgo',
            datos: { fecha: fechaAbono, cuenta: pago.cuenta, movimientoBorrado: mov ? mov.id : null }
        });
    }

    alert('✅ Pago anulado. El saldo de la cuenta de banco/caja y de la deuda quedó como antes del pago.');
    document.querySelector('[data-modal="detalle-compra"]')?.remove();
    if (typeof verDetalleCompra === 'function') verDetalleCompra(idCuenta);
    if (typeof renderCuentasPorPagar === 'function') renderCuentasPorPagar();
    if (typeof window.renderListaOrdenesCompra === 'function') window.renderListaOrdenesCompra();
    if (typeof renderCuentasBancarias === 'function') renderCuentasBancarias();
};

function _agregarConsignacionesActivasDesdeArticulos({ compraId, proveedor, proveedorId = null, folioOrigen = '', fecha, articulos = [], cantidadCampo = 'cantidad', factorCosto = 1, origen = 'compra' }) {
    const factor = Number.isFinite(Number(factorCosto)) ? Math.max(0, Number(factorCosto)) : 1;
    if (factor <= 0) return 0;

    const actuales = StorageService.get("consignacionesActivas", []);
    let creadas = 0;
    // 🛡️ Ledger de consignación vs. stock: este ledger (consignacionesActivas)
    // se alimenta en un paso separado del que realmente suma producto.stock /
    // variantes (ver los 4 puntos de suma de stock). No hay ningún campo en
    // producto/variante que marque "esto es consignación", así que no se
    // puede validar 1-a-1 en tiempo real. Lo que SÍ podemos detectar aquí es
    // la mitad barata del problema: por cada artículo, cuántas piezas se
    // están registrando como pendientes de consignación. Esto se usa después
    // de la llamada (ver _verificarInvarianteConsignacion) para cotejarlo
    // contra el stock actual del producto y detectar ledgers huérfanos.
    const cantidadRegistradaPorProducto = {};

    articulos.forEach((art, index) => {
        const cantidad = Number(art[cantidadCampo] ?? art.cantidad ?? art.cantidadRec ?? 0);
        const costoBase = Number(art.costo || art.costoUnitario || 0);
        if (cantidad <= 0 || costoBase < 0) return;

        const costoUnitario = costoBase * factor;
        const total = cantidad * costoUnitario;
        if (total <= 0.01) return;

        const id = Date.now() + Math.random() + index;
        actuales.push({
            id,
            consignacionId: id,
            compraId,
            proveedor,
            proveedorId: proveedorId || null,
            producto: art.nombre || art.productoNombre || 'Producto',
            productoId: art.productoId || null,
            total,
            cantidadTotal: cantidad,
            cantidadPendiente: cantidad,
            costoUnitario,
            fecha,
            folioOrigen: folioOrigen || '',
            origen,
            color: art.colorRec || art.color || 'General',
            ubicacion: art.ubicacionRec || art.ubicacion || 'General',
            montoTransferido: 0,
            cantidadVendida: 0
        });
        creadas++;

        if (art.productoId) {
            const key = String(art.productoId);
            cantidadRegistradaPorProducto[key] = (cantidadRegistradaPorProducto[key] || 0) + cantidad;
        }
    });

    if (creadas > 0) {
        StorageService.set("consignacionesActivas", actuales);
        try {
            _verificarInvarianteConsignacion({ compraId, proveedor, folioOrigen, origen, cantidadRegistradaPorProducto });
        } catch (e) {
            // La verificación es solo diagnóstica: nunca debe tumbar el registro
            // de la consignación en curso.
            console.error('No se pudo verificar el invariante de consignación', e);
        }
    }
    return creadas;
}

// 🛡️ Verificación de integridad: el ledger de consignación (cantidadPendiente
// por producto en consignacionesActivas) NUNCA debería superar el stock
// actual de ese producto, porque las piezas en consignación son un
// subconjunto del stock físico. Si un día alguno de los 4 puntos de suma de
// stock (ver auditoría) falla o se salta al mismo tiempo que este ledger sí
// se alimenta, esta función lo detecta en el momento en vez de dejarlo como
// un huérfano invisible.
function _verificarInvarianteConsignacion({ compraId, proveedor, folioOrigen, origen, cantidadRegistradaPorProducto = {} }) {
    const productoIds = Object.keys(cantidadRegistradaPorProducto);
    if (!productoIds.length) return { ok: true, incidencias: [] };

    const productos = StorageService.get('productos', []);
    const consignaciones = StorageService.get('consignacionesActivas', []);
    const incidencias = [];

    productoIds.forEach(pid => {
        const prod = productos.find(p => String(p.id) === pid);
        const stockActual = Number(prod?.stock || 0);
        const pendienteTotalConsignacion = consignaciones
            .filter(c => String(c.productoId) === pid && !c.canceladoPorAjuste)
            .reduce((sum, c) => sum + Number(c.cantidadPendiente || 0), 0);

        if (pendienteTotalConsignacion > stockActual + 0.01) {
            const incidencia = {
                productoId: pid,
                productoNombre: prod?.nombre || pid,
                stockActual,
                pendienteTotalConsignacion,
                diferencia: Number((pendienteTotalConsignacion - stockActual).toFixed(2)),
                compraId,
                proveedor,
                folioOrigen,
                origen,
                fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString()
            };
            incidencias.push(incidencia);

            const msg = `⚠️ Invariante de consignación roto: "${incidencia.productoNombre}" tiene ${pendienteTotalConsignacion} piezas pendientes de consignación pero solo ${stockActual} en stock (faltan ${incidencia.diferencia}). Origen: ${origen} / ${folioOrigen || compraId}.`;
            console.error(msg);

            if (window.AuditService?.log) {
                window.AuditService.log({
                    accion: 'Invariante de consignación roto',
                    modulo: 'Compras/Consignaciones',
                    entidad: incidencia.productoNombre,
                    entidadId: pid,
                    detalle: msg,
                    severidad: 'critica',
                    datos: incidencia
                });
            }

            // Además del audit log (que puede pasar desapercibido), se guarda
            // en su propia colección para poder listar/alertar incidencias
            // de consignación desde el gestor sin tener que bucear el log
            // general de auditoría.
            const alertas = StorageService.get('alertasIntegridadConsignacion', []);
            alertas.push(incidencia);
            StorageService.set('alertasIntegridadConsignacion', alertas);
        }
    });

    return { ok: incidencias.length === 0, incidencias };
}
window._verificarInvarianteConsignacion = _verificarInvarianteConsignacion;

// Auditoría manual/global: recorre TODO el ledger de consignaciones activas
// (no solo lo tocado por la última operación) y lo coteja contra el stock
// actual, producto por producto. Útil para correr desde consola o desde un
// botón en el gestor de consignaciones cuando se sospecha de un descuadre
// histórico, no solo el de la última compra/recepción.
function verificarIntegridadConsignaciones() {
    const consignaciones = StorageService.get('consignacionesActivas', []).filter(c => Number(c.cantidadPendiente || 0) > 0 && c.productoId);
    const porProducto = {};
    consignaciones.forEach(c => {
        const key = String(c.productoId);
        porProducto[key] = (porProducto[key] || 0) + Number(c.cantidadPendiente || 0);
    });

    const productoIds = Object.keys(porProducto);
    if (!productoIds.length) return { ok: true, incidencias: [] };

    const resultado = _verificarInvarianteConsignacion({
        compraId: null,
        proveedor: null,
        folioOrigen: 'auditoria-manual',
        origen: 'auditoriaManual',
        cantidadRegistradaPorProducto: porProducto
    });

    if (resultado.ok) {
        console.log('✅ Auditoría de consignaciones: sin incidencias. El pendiente de consignación por producto no excede el stock actual en ningún caso.');
    }
    return resultado;
}
window.verificarIntegridadConsignaciones = verificarIntegridadConsignaciones;

// Botón "🔍 Auditar" del gestor de consignaciones: corre la auditoría global
// y muestra un resumen legible. No modifica nada, solo diagnostica.
window._uiAuditarConsignaciones = function() {
    const resultado = verificarIntegridadConsignaciones();
    if (resultado.ok) {
        alert('✅ Auditoría de consignaciones: sin incidencias.\n\nEl total pendiente de consignación por producto no excede el stock actual en ningún caso.');
        return;
    }
    const detalle = resultado.incidencias.map(i =>
        `• ${i.productoNombre}: ${i.pendienteTotalConsignacion} pendientes de consignación vs ${i.stockActual} en stock (faltan ${i.diferencia})`
    ).join('\n');
    alert(`⚠️ Se encontraron ${resultado.incidencias.length} incidencia(s) de integridad en consignaciones:\n\n${detalle}\n\nQuedaron guardadas en el log de auditoría y en "alertasIntegridadConsignacion" para revisión.`);
};

// ===== ÓRDENES DE COMPRA =====
function _foliosOC() {
    const hoyIso = window.obtenerHoyInputMX();
    const ymd = hoyIso.replace(/-/g, '');
    const lista = _getOrdenesCompra();
    const seq = String(lista.length + 1).padStart(4, '0');
    return 'OC-' + ymd + '-' + seq;
}

function _comprasProductoActivo(p) {
    if (typeof window.productoEstaActivo === 'function') return window.productoEstaActivo(p);
    return !!p && p.activo !== false && p.Activo !== 0 && p.Activo !== false;
}

// Arma las <option> de "Entregar en (Bodega)" a partir de las ubicaciones de
// inventario ya existentes (Inventario > Ubicaciones), marcando cuáles tienen
// dirección capturada (esas son las que generan el QR al imprimir la OC).
function _comprasOpcionesUbicacionesOC(selectedId) {
    const ubicaciones = StorageService.get('ubicacionesConfig', []) || [];
    const opts = ubicaciones.map(u => {
        const sel = selectedId != null && String(u.id) === String(selectedId) ? 'selected' : '';
        const etiqueta = u.direccion ? `📍 ${u.nombre}` : `${u.nombre} (sin dirección)`;
        return `<option value="${u.id}" ${sel}>${etiqueta}</option>`;
    }).join('');
    return `<option value="">-- Sin especificar --</option>${opts}`;
}

function abrirNuevaOrdenCompra() {
    const provs = StorageService.get('proveedores', []);
    const prods = StorageService.get('productos', []);
    const selProvs = provs.map(p => `<option value="${p.id}">${p.nombre}</option>`).join('');
    const selProds = prods.map(p => `<option value="${p.id}" data-costo="${p.costo || 0}">${p.nombre} (Costo: ${dinero(p.costo || 0)})</option>`).join('');
    const html = `
    <div data-modal="nueva-oc" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:20px;">
      <div style="background:white;border-radius:12px;width:100%;max-width:950px;padding:30px;margin:auto;">
        <h2 style="margin:0 0 20px;color:#1e40af;">📋 Nueva Orden de Compra</h2>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px;">
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">PROVEEDOR</label>
            <select id="ocProveedor" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
    <option value="">-- Selecciona proveedor --</option>
    ${selProvs}
</select>

<div style="margin-top:15px; display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
    <div>
        <label style="font-size:13px; font-weight:bold;">Método de Pago:</label>
        <select id="ocMetodoPago" onchange="document.getElementById('divMsiOC').style.display=(this.value==='msi'?'block':'none'); document.getElementById('divCuentaOC').style.display=(this.value==='contado'?'block':'none'); document.getElementById('alertaConsignacionOC').style.display=(this.value==='consignacion'?'block':'none');" 
                style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
            <option value="contado">Contado</option>
            <option value="credito">Crédito Proveedor</option>
            <option value="msi">Meses sin Intereses (MSI)</option>
            <option value="consignacion" style="color:#10b981; font-weight:bold;">A Consignación</option>
        </select>
        <div id="alertaConsignacionOC" style="display:none; background:#ecfdf5; border:1px solid #10b981; padding:8px; border-radius:6px; margin-top:8px; font-size:11px; color:#065f46;">
            ✅ <b>Modo Consignación:</b> Esta OC no generará una deuda inmediata exigible en el flujo. Solo se pagará lo que se vaya vendiendo.
        </div>
    </div>

    <div id="divCuentaOC">
        <label style="font-size:13px; font-weight:bold;">Cuenta para anticipo:</label>
        <select id="ocCuentaOrigen" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;"></select>
        <div style="margin-top:10px;">
            <label style="font-size:13px; font-weight:bold;">Monto de anticipo:</label>
            <input type="number" id="ocAnticipo" min="0" value="0" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
        </div>
    </div>
</div>

<div id="divMsiOC" style="display:none; margin-top:10px;">
    <label style="font-size:13px; font-weight:bold;">Número de meses:</label>
    <input type="number" id="ocMeses" value="12" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
</div>
          </div>
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">FECHA ENTREGA ESTIMADA</label>
            <input type="date" id="ocFechaEntrega" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
            <label style="font-size:12px;font-weight:bold;color:#374151;margin-top:12px;display:block;">ENTREGAR EN (BODEGA)</label>
            <select id="ocUbicacionEntrega" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">${_comprasOpcionesUbicacionesOC()}</select>
          </div>
        </div>
                <div style="display:grid;grid-template-columns:1fr 1fr auto auto;gap:10px;align-items:end;margin-bottom:12px;">
                    <div>
                        <input type="hidden" id="ocProductoSel" value="">
                        <div style="display:flex;align-items:center;gap:6px;">
                            <span id="ocProductoSel-display"
                                  style="flex:1;padding:9px;border:1px solid #d1d5db;border-radius:6px;background:#f9fafb;color:#6b7280;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                                Sin seleccionar
                            </span>
                            <button type="button"
        onclick="abrirSelectorProducto({titulo:'🔍 Seleccionar Producto',campoPrecio:'costo',onSeleccion:function(p){document.getElementById('ocProductoSel').value=p.id;var d=document.getElementById('ocProductoSel-display');d.textContent=p.nombre+'  (Costo: '+dinero(p.costo||0)+')';d.style.color='#111827';alert('💡 Referencia de costo:\\nEl último costo registrado para este producto es de: $' + (p.costo || 0));}})"
        style="padding:9px 12px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;white-space:nowrap;font-size:13px;">
    🔍 Buscar
</button>
                        </div>
                    </div>
                    <input type="text" id="ocCaracteristicas" placeholder="Características (tela, color, etc)" style="padding:9px;border:1px solid #d1d5db;border-radius:6px;">
                    <input type="number" id="ocCantidad" value="1" min="1" style="width:70px;padding:9px;border:1px solid #d1d5db;border-radius:6px;">
                    <button onclick="agregarArticuloOC()" style="padding:9px 16px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;white-space:nowrap;">➕ Agregar</button>
                </div>
                <div id="ocLibreWrap" style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:10px 12px;margin-bottom:12px;">
                    <div style="font-size:11.5px;color:#92400e;font-weight:700;margin-bottom:6px;">✏️ ¿Aún no decides si lo vas a comprar? Escribe el nombre sin ligarlo al catálogo (solo disponible en Borrador; al formalizar la OC deberás vincularlo a un producto del catálogo)</div>
                    <div style="display:grid;grid-template-columns:1fr 1fr auto auto;gap:10px;align-items:end;">
                        <input type="text" id="ocLibreNombre" placeholder="Nombre del producto (a decidir)" style="padding:9px;border:1px solid #d1d5db;border-radius:6px;">
                        <input type="text" id="ocLibreCaracteristicas" placeholder="Características (tela, color, etc)" style="padding:9px;border:1px solid #d1d5db;border-radius:6px;">
                        <input type="number" id="ocLibreCosto" placeholder="Costo estimado" min="0" step="0.01" value="0" style="width:120px;padding:9px;border:1px solid #d1d5db;border-radius:6px;">
                        <input type="number" id="ocLibreCantidad" value="1" min="1" style="width:70px;padding:9px;border:1px solid #d1d5db;border-radius:6px;">
                    </div>
                    <button onclick="agregarArticuloLibreOC()" style="margin-top:8px;padding:9px 16px;background:#b45309;color:white;border:none;border-radius:6px;cursor:pointer;">➕ Agregar sin catálogo</button>
                </div>
        <div id="tablaArticulosOC" style="margin-bottom:16px;"></div>
        <div style="margin-bottom:12px;">
          <label style="font-size:12px;font-weight:bold;color:#374151;">NOTAS</label>
          <textarea id="ocNotas" rows="2" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;"></textarea>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
          <strong>Total: <span id="ocTotal" style="color:#1e40af;font-size:18px;">$0.00</span></strong>
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:14px;">
            <input type="checkbox" id="ocBorrador" checked onchange="const w=document.getElementById('ocLibreWrap'); if(w) w.style.display=this.checked?'block':'none';" style="width:16px;height:16px;"> Guardar como Borrador
          </label>
        </div>
        <div style="display:flex;gap:10px;">
          <button onclick="guardarOrdenCompra()" style="flex:1;padding:12px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">💾 Guardar OC</button>
          <button onclick="document.querySelector('[data-modal=nueva-oc]')?.remove()" style="padding:12px 20px;background:#6b7280;color:white;border:none;border-radius:6px;cursor:pointer;">✕ Cancelar</button>
        </div>
      </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
    // Fecha entrega: default hoy + 15 días
    const fechaEnt = new Date(); fechaEnt.setDate(fechaEnt.getDate() + 15);
    const ocFechaEl = document.getElementById('ocFechaEntrega');
    if (ocFechaEl) ocFechaEl.value = window.fechaParaInput(fechaEnt).substring(0, 10);
    window._articulosOC = [];
    _renderTablaArticulosOC();
    // Llenar combo de cuenta para anticipo
    _poblarCuentasOrigen('ocCuentaOrigen');
    // Mostrar/ocultar combo según método de pago
    const metodoPagoSel = document.getElementById('ocMetodoPago');
    const divCuentaOC = document.getElementById('divCuentaOC');
    if (metodoPagoSel && divCuentaOC) {
        const actualizarMetodoOC = function() {
            const divMsiOC = document.getElementById('divMsiOC');
            const alertaConsignacionOC = document.getElementById('alertaConsignacionOC');
            divCuentaOC.style.display = (this.value === 'contado') ? 'block' : 'none';
            if (divMsiOC) divMsiOC.style.display = (this.value === 'msi') ? 'block' : 'none';
            if (alertaConsignacionOC) alertaConsignacionOC.style.display = (this.value === 'consignacion') ? 'block' : 'none';
        };
        metodoPagoSel.onchange = actualizarMetodoOC;
        actualizarMetodoOC.call(metodoPagoSel);
    }
}

function agregarArticuloOC() {
    const sel = document.getElementById('ocProductoSel');
    const cantInput = document.getElementById('ocCantidad');
    const caracInput = document.getElementById('ocCaracteristicas');
    if (!sel.value) return;
    const prods = StorageService.get('productos', []);
    const prod = prods.find(p => String(p.id) === String(sel.value) && _comprasProductoActivo(p));
    if (!prod) return alert('Este producto esta inactivo y no se puede agregar a la orden.');
    const cant = parseInt(cantInput.value) || 1;
    const costo = parseFloat(prod.costo) || 0;
    const caracteristicas = caracInput ? caracInput.value.trim() : '';
    if (!window._articulosOC) window._articulosOC = [];
    const idx = window._articulosOC.findIndex(a => String(a.productoId) === String(prod.id) && a.caracteristicas === caracteristicas);
    if (idx !== -1) {
        window._articulosOC[idx].cantidad += cant;
        window._articulosOC[idx].subtotal = window._articulosOC[idx].cantidad * costo;
    } else {
        window._articulosOC.push({ productoId: prod.id, nombre: prod.nombre, costo, cantidad: cant, subtotal: cant * costo, caracteristicas });
    }
    cantInput.value = 1;
    // Resetear picker de producto OC
    sel.value = '';
    const displayOC = document.getElementById('ocProductoSel-display');
    if (displayOC) { displayOC.textContent = 'Sin seleccionar'; displayOC.style.color = '#6b7280'; }
    if (caracInput) caracInput.value = '';
    _renderTablaArticulosOC();
}

// Agrega un artículo "aún sin decidir": sin productoId, no ligado al catálogo.
// Solo tiene sentido mientras la OC se guarde como Borrador -- al formalizarla
// (ver formalizarOrdenCompra) se exige vincular cada uno a un producto real.
function agregarArticuloLibreOC() {
    const nombreInput = document.getElementById('ocLibreNombre');
    const costoInput = document.getElementById('ocLibreCosto');
    const cantInput = document.getElementById('ocLibreCantidad');
    const caracInput = document.getElementById('ocLibreCaracteristicas');
    const nombre = (nombreInput?.value || '').trim();
    if (!nombre) return alert('Escribe el nombre del producto.');
    const costo = parseFloat(costoInput?.value) || 0;
    const cant = parseInt(cantInput?.value) || 1;
    const caracteristicas = caracInput ? caracInput.value.trim() : '';
    if (!window._articulosOC) window._articulosOC = [];
    window._articulosOC.push({ productoId: null, nombre, costo, cantidad: cant, subtotal: cant * costo, caracteristicas });
    if (nombreInput) nombreInput.value = '';
    if (costoInput) costoInput.value = 0;
    if (cantInput) cantInput.value = 1;
    if (caracInput) caracInput.value = '';
    _renderTablaArticulosOC();
}

function _renderTablaArticulosOC() {
    const cont = document.getElementById('tablaArticulosOC');
    if (!cont) return;
    const arts = window._articulosOC || [];
    if (arts.length === 0) {
        cont.innerHTML = '<p style="color:#9ca3af;text-align:center;padding:12px;">Sin artículos</p>';
        const totEl = document.getElementById('ocTotal');
        if (totEl) totEl.textContent = dinero(0);
        return;
    }
    let total = 0;
    const esAdmin = (typeof window.esAdmin === 'function') ? window.esAdmin() : (typeof esAdmin === 'function' ? esAdmin() : false);
        const rows = arts.map((a, i) => {
                total += a.subtotal;
                // Iniciamos la bandera para evitar undefineds
                if (typeof a.yaEnInventario === 'undefined') a.yaEnInventario = false;
                
                return `<tr>
                        <td style="padding:8px;">${!a.productoId
                            ? `<input type="text" value="${String(a.nombre || '').replace(/"/g, '&quot;')}" placeholder="Nombre del producto"
                                   style="width:100%;padding:6px;border:1px solid #d1d5db;border-radius:6px;font-size:13px;font-weight:600;"
                                   onchange="window._articulosOC[${i}].nombre = event.target.value.trim() || window._articulosOC[${i}].nombre; _renderTablaArticulosOC();">
                               <span style="display:inline-block;margin-top:4px;padding:1px 7px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:10px;font-weight:800;">⏳ SIN CATÁLOGO</span>`
                            : a.nombre}</td>
                        <td style="padding:8px;">${a.caracteristicas ? `<span style='color:#64748b;font-size:12px;'>${a.caracteristicas}</span>` : ''}</td>
                        <td style="padding:8px;text-align:center;">
                                <input type="number" min="0" step="0.01" value="${a.costo}" style="width:80px;text-align:right;" ${esAdmin ? '' : 'readonly disabled'} onchange="if(${esAdmin}){window._articulosOC[${i}].costo = parseFloat(event.target.value)||0; window._articulosOC[${i}].subtotal = window._articulosOC[${i}].cantidad * window._articulosOC[${i}].costo; _renderTablaArticulosOC();}" />
                        </td>
                        <td style="padding:8px;text-align:center;">${a.cantidad}</td>
                        <td style="padding:8px;text-align:center;">
                            <input type="checkbox" ${a.yaEnInventario ? 'checked' : ''} onchange="window._articulosOC[${i}].yaEnInventario = this.checked;">
                        </td>
                        <td style="padding:8px;text-align:right;">${dinero(a.subtotal)}</td>
                        <td style="padding:8px;text-align:center;"><button onclick="window._articulosOC.splice(${i},1);_renderTablaArticulosOC();" style="background:none;border:none;cursor:pointer;font-size:16px;">🗑️</button></td>
                </tr>`;
        }).join('');
        cont.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:14px;">
            <thead><tr style="background:#f3f4f6;">
                <th style="padding:8px;text-align:left;">Artículo</th>
                <th style="padding:8px;">Características</th>
                <th style="padding:8px;text-align:center;">Costo Unit.</th>
                <th style="padding:8px;text-align:center;">Cant.</th>
                <th style="padding:8px;text-align:center;" title="Marcar si ya tienes este producto de esta requisición">Ya en Inventario</th>
                <th style="padding:8px;text-align:right;">Subtotal</th>
                <th></th>
            </tr></thead>
            <tbody>${rows}</tbody>
        </table>`;
    const totEl = document.getElementById('ocTotal');
    if (totEl) totEl.textContent = dinero(total);
}

function guardarOrdenCompra() {
    if (!_comprasRequireAdmin('Guardar orden de compra')) return;
    const arts = window._articulosOC || [];
    if (arts.length === 0) return alert('⚠️ Agrega al menos un artículo.');
    const borradorChk = document.getElementById('ocBorrador')?.checked ?? true;
    if (!borradorChk) {
        const sinCatalogo = arts.filter(a => !a.productoId);
        if (sinCatalogo.length > 0) {
            return alert(`⚠️ Hay ${sinCatalogo.length} artículo(s) sin ligar al catálogo (${sinCatalogo.map(a => a.nombre).join(', ')}).\n\nMarca "Guardar como Borrador" o vincúlalos a un producto del catálogo antes de guardar como Enviada.`);
        }
    }
    
    // --- CORRECCIÓN: Mover estas 3 líneas HACIA ARRIBA ---
    const provId = document.getElementById('ocProveedor')?.value;
    const provs = StorageService.get('proveedores', []);
    const prov = provs.find(p => String(p.id) === String(provId));
    const provNombre = prov ? prov.nombre : 'Sin proveedor';
    // -------------------------------------------------------

    const fechaEntrega = document.getElementById('ocFechaEntrega')?.value;
    const ubicEntregaId = document.getElementById('ocUbicacionEntrega')?.value || '';
    const ubicEntregaNombre = ubicEntregaId ? (document.getElementById('ocUbicacionEntrega')?.selectedOptions[0]?.textContent.replace('📍 ', '').replace(' (sin dirección)', '') || '') : '';
    const notas = document.getElementById('ocNotas')?.value.trim() || '';
    const borrador = document.getElementById('ocBorrador')?.checked ?? true;
    const metodoPago = document.getElementById('ocMetodoPago')?.value || '';
    const cuentaOrigen = document.getElementById('ocCuentaOrigen')?.value || '';
    
    // Ahora el anticipo ya sabe quién es provNombre
    const anticipo = parseFloat(document.getElementById('ocAnticipo')?.value || '0');
    // 🛡️ Un anticipo SOLO cuenta si salió de una caja/banco: sin cuenta no hay egreso y la OC quedaría
    // con un pago que nunca aparece en movimientos de caja.
    if (anticipo > 0 && !cuentaOrigen) {
        return alert('⚠️ Capturaste un anticipo pero no hay cuenta de origen. Elige de qué caja o banco sale el dinero (o deja el anticipo en 0).');
    }
    const ocId = Date.now();
    const fechaAnticipo = window.localISO ? window.localISO(new Date()) : new Date().toISOString();
    const anticipoRef = `ANTICIPO-OC-${ocId}`;
    let _anticipoOkOC = true;
    if (anticipo > 0 && cuentaOrigen) {
        const etiqueta = document.getElementById('ocCuentaOrigen')?.options[document.getElementById('ocCuentaOrigen')?.selectedIndex]?.text || cuentaOrigen;
        _anticipoOkOC = _egresarCuenta({
            monto: anticipo,
            cuentaId: cuentaOrigen,
            etiqueta,
            concepto: `Anticipo OC a ${provNombre}`, 
            referencia: anticipoRef,
            idOperacion: anticipoRef
        });
        if (!_anticipoOkOC) {
            alert(`No se pudo registrar el egreso del anticipo para "${etiqueta || cuentaOrigen}".\n\nLa orden de compra se guardará SIN anticipo. Verifica que esa cuenta exista y registra el anticipo por separado si aplica.`);
        }
    }
    if (metodoPago === 'consignacion' && anticipo > 0 && _anticipoOkOC) {
        const etiqueta = document.getElementById('ocCuentaOrigen')?.options[document.getElementById('ocCuentaOrigen')?.selectedIndex]?.text || cuentaOrigen || 'Sin cuenta';
        _registrarAnticipoConsignacionGlobal({
            monto: anticipo,
            cuentaId: cuentaOrigen || null,
            cuenta: etiqueta,
            proveedor: provNombre,
            proveedorId: provId || null,
            fecha: fechaAnticipo,
            nota: 'Anticipo registrado desde orden de compra a consignacion',
            referencia: anticipoRef,
            origen: 'ordenCompra'
        });
    }
    // Anticipo realmente aplicado: si el egreso de caja falló, la OC NO debe quedar con ese pago.
    const anticipoAplicado = (anticipo > 0 && cuentaOrigen && _anticipoOkOC) ? anticipo : 0;
    const meses = document.getElementById('ocMeses')?.value || '';
    const total = arts.reduce((s, a) => s + a.subtotal, 0);
    
    // --- SANITIZACIÓN PARA FIREBASE ---
    // Obligamos a que todos los artículos tengan datos limpios y sin undefined
    const articulosLimpios = arts.map(a => ({
        productoId: a.productoId || null,
        nombre: a.nombre || "Sin nombre",
        costo: parseFloat(a.costo) || 0,
        cantidad: parseInt(a.cantidad) || 0,
        subtotal: parseFloat(a.subtotal) || 0,
        caracteristicas: a.caracteristicas || "",
        yaEnInventario: Boolean(a.yaEnInventario)
    }));

    const oc = {
        id: ocId,
        folio: _foliosOC(),
        proveedorId: provId || null,
        proveedorNombre: provNombre || "General",
        articulos: articulosLimpios,
        total: parseFloat(total) || 0,
        fechaEmision: Date.now(),
        fechaEntregaEstimada: fechaEntrega || null,
        entregaUbicacionId: ubicEntregaId || null,
        entregaUbicacionNombre: ubicEntregaNombre || null,
        estado: borrador ? 'Borrador' : 'Enviada',
        notas: notas || "",
        condicionesComerciales: {
            metodoPago: metodoPago || "contado",
            cuentaOrigen: cuentaOrigen || null,
            meses: meses || 0
        },
        anticipo_pagado: anticipoAplicado,
        saldoPendiente: Math.max(0, parseFloat(total) - anticipoAplicado),
        pagos: (anticipoAplicado > 0) ? [{ fecha: fechaAnticipo, monto: anticipoAplicado, cuenta: cuentaOrigen, referencia: anticipoRef, idOperacion: anticipoRef }] : [],
        esConsignacion: metodoPago === 'consignacion'
    };
    
    // Eliminamos cualquier campo nulo que pueda molestar a Firestore
    Object.keys(oc).forEach(k => (oc[k] == null || oc[k] === undefined) && delete oc[k]);

    const lista = _getOrdenesCompra();
    lista.push(oc);
    // --- MARCAR REQUISICIONES COMO EN ORDEN ---
    if (window._requisicionesVinculadasA_OC && window._requisicionesVinculadasA_OC.length > 0) {
        let reqsTotales = StorageService.get("requisicionesCompra", []);
        window._requisicionesVinculadasA_OC.forEach(idReq => {
            let r = reqsTotales.find(x => String(x.id) === String(idReq));
            if (r) r.estatus = `En OC (${oc.folio})`;
        });
        StorageService.set("requisicionesCompra", reqsTotales);
        window._requisicionesVinculadasA_OC = null;
    }
    // ------------------------------------------
    StorageService.set('ordenesCompra', lista);
    document.querySelector('[data-modal="nueva-oc"]')?.remove();
    alert(`✅ Orden de compra ${oc.folio} guardada.`);
    if (document.getElementById('contenidoOrdenesCompra')) renderListaOrdenesCompra();
    imprimirOrdenCompra(oc.id);
}

// Carga bajo demanda la librería vendorizada de generación de QR
// (kazuhikoarase/qrcode-generator, MIT) para el QR de ubicación de bodega.
function _cargarQRCodeLibOC(cb) {
    if (typeof window.qrcode !== 'undefined') return cb();
    document.getElementById('qrcode-lib-compras')?.remove();
    const script = document.createElement('script');
    script.id = 'qrcode-lib-compras';
    script.src = new URL('js/vendor/qrcode.min.js', document.baseURI).href;
    script.onload = cb;
    script.onerror = () => { script.remove(); cb(); }; // Falla silenciosa: se imprime sin el bloque de QR
    document.head.appendChild(script);
}

// Genera (de forma asíncrona) el bloque HTML de "Entregar en (Bodega)" con
// el QR que abre la ubicación en Google Maps. Usa la dirección capturada en
// Inventario > Ubicaciones para la ubicación elegida como destino de entrega
// de la OC (oc.entregaUbicacionId). Si no hay ubicación elegida, o esa
// ubicación no tiene dirección capturada, entrega cadena vacía (no rompe la
// impresión).
function _generarBloqueBodegaQR(oc, cb) {
    if (!oc.entregaUbicacionId) return cb('');
    const ubicaciones = StorageService.get('ubicacionesConfig', []) || [];
    const ubic = ubicaciones.find(u => String(u.id) === String(oc.entregaUbicacionId));
    // 🛡️ Modelo de dos campos: "direccion" es SIEMPRE texto legible para
    // mostrar en el documento (nunca una URL); "mapsUrl" es el link de
    // Google Maps opcional que arma el QR. Antes había un solo campo que
    // aceptaba cualquiera de los dos y el documento mostraba lo que fuera
    // que se hubiera guardado ahí -- si alguien pegaba un link de Maps,
    // ese link se imprimía tal cual en vez de una dirección.
    const direccion = (ubic?.direccion || '').trim();
    const mapsUrlGuardado = (ubic?.mapsUrl || '').trim();
    if (!direccion && !mapsUrlGuardado) return cb('');
    const nombreUbic = ubic.nombre || oc.entregaUbicacionNombre || 'Bodega';
    _cargarQRCodeLibOC(() => {
        try {
            if (typeof window.qrcode === 'undefined') return cb('');
            window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs['UTF-8'];
            const mapsUrl = mapsUrlGuardado || ('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(direccion));
            const qr = window.qrcode(0, 'M');
            qr.addData(mapsUrl);
            qr.make();
            let svgTag = qr.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
            svgTag = svgTag.replace('<svg ', '<svg style="width:100%;height:100%;display:block;" ');
            // Si aún no hay dirección legible capturada (solo el link), no imprimimos
            // la URL como si fuera la dirección -- mostramos un texto neutral en su lugar.
            const textoDireccion = direccion || 'Ver ubicación escaneando el código';
            const dirEsc = _comprasEscHTML ? _comprasEscHTML(textoDireccion) : textoDireccion;
            const nombreEsc = _comprasEscHTML ? _comprasEscHTML(nombreUbic) : nombreUbic;
            cb(`
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;margin-bottom:20px;display:flex;align-items:center;gap:16px;justify-content:space-between;flex-wrap:wrap;">
            <div style="flex:1;min-width:200px;">
                <div style="font-size:11px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px;">📍 Entregar en (${nombreEsc})</div>
                <div style="font-size:13.5px;color:#0f172a;font-weight:600;">${dirEsc}</div>
                <div style="color:#94a3b8;font-size:11px;margin-top:4px;">Escanea el código para abrir la ubicación en Google Maps</div>
            </div>
            <div style="flex-shrink:0;width:96px;height:96px;">${svgTag}</div>
        </div>`);
        } catch (e) {
            console.error('No se pudo generar el QR de la bodega:', e);
            cb('');
        }
    });
}

function imprimirOrdenCompra(id) {
    const lista = _getOrdenesCompra();
    const oc = lista.find(x => x.id === id);
    if (!oc) return;
    _generarBloqueBodegaQR(oc, (bloqueBodegaHtml) => _imprimirOrdenCompraConBodega(oc, bloqueBodegaHtml));
}

// 📱 Tarjeta de la Orden de Compra para enviar por WhatsApp (solo presentación;
// los datos son los mismos de la OC). Devuelve '' si ImagenService no cargó,
// y TicketService usa entonces el reacomodo automático del documento.
function _ocTarjetaImagen(oc, { empresa, esConsignacionOC, bloqueBodegaHtml, estadoColor }) {
    const U = window.ImagenService && window.ImagenService.ui;
    if (!U) return '';
    const fecha = f => (window.formatearFechaCortaMX ? window.formatearFechaCortaMX(f) : String(f || ''));
    const articulos = oc.articulos || [];
    const totalPiezas = articulos.reduce((t, a) => t + (Number(a.cantidad) || 0), 0);
    const cc = oc.condicionesComerciales || {};
    const formaPago = cc.metodoPago === 'contado' ? 'Contado'
        : cc.metodoPago === 'credito' ? 'Crédito proveedor'
        : cc.metodoPago === 'msi' ? `${cc.meses || ''} meses sin intereses`
        : (cc.metodoPago || '');

    const items = articulos.map(a => U.item({
        titulo: a.nombre,
        detalle: a.caracteristicas || '',
        marca: a.productoId ? '' : '⏳ Pendiente de catálogo',
        izquierda: `${a.cantidad} × ${U.dinero(a.costo)}`,
        derecha: U.dinero(a.subtotal)
    })).join('');

    const cuerpo = [
        U.cabecera({
            empresa,
            tipo: 'Orden de compra',
            folio: oc.folio,
            badge: { texto: oc.estado, bg: estadoColor.bg, fg: estadoColor.fg }
        }),
        oc.estado === 'Borrador'
            ? U.nota({ titulo: 'BORRADOR', texto: 'Documento de trabajo: aún no está autorizada ni es un compromiso con el proveedor.', tono: 'ambar' })
            : '',
        esConsignacionOC
            ? U.nota({ titulo: 'A CONSIGNACIÓN', texto: 'La mercancía queda en resguardo; el proveedor solo cobra lo que se venda.', tono: 'violeta' })
            : '',
        U.hero({
            etiqueta: 'Total de la orden',
            valor: U.dinero(oc.total),
            nota: `${articulos.length} artículo${articulos.length === 1 ? '' : 's'} · ${totalPiezas} pieza${totalPiezas === 1 ? '' : 's'}`
        }),
        U.filas([
            ['Proveedor', { texto: oc.proveedorNombre, fuerte: true }],
            ['Emisión', fecha(oc.fechaEmision)],
            ['Entrega estimada', oc.fechaEntregaEstimada ? fecha(oc.fechaEntregaEstimada) : ''],
            esConsignacionOC ? null : ['Forma de pago', formaPago],
            esConsignacionOC ? null : ['Cuenta origen', cc.cuentaOrigen || '']
        ]),
        bloqueBodegaHtml ? `<div style="margin-top:14px;">${U.bloque(bloqueBodegaHtml)}</div>` : '',
        U.seccion('Artículos'),
        items,
        oc.notas ? U.nota({ titulo: 'NOTAS', texto: oc.notas, tono: 'ambar' }) : '',
        U.pie(`${empresa} · ${fecha(new Date())}`)
    ].join('');
    return U.envolver(cuerpo, `OC ${oc.folio}`);
}

function _imprimirOrdenCompraConBodega(oc, bloqueBodegaHtml) {
    const cfg = StorageService.get('configEmpresa', {});
    const empresa = cfg.nombre || 'Mueblería Mi Pueblito';
    const esConsignacionOC = oc.condicionesComerciales?.metodoPago === 'consignacion' || oc.esConsignacion === true;

    const rows = (oc.articulos || []).map((a, i) => {
        const pendienteCatalogo = !a.productoId;
        return `<tr style="background:${i % 2 === 0 ? '#ffffff' : '#f8fafc'};">
            <td style="padding:11px 12px;border-bottom:1px solid #e2e8f0;">
                <div style="font-weight:700;color:#0f172a;">${a.nombre}${pendienteCatalogo ? ' <span style="display:inline-block;margin-left:6px;padding:1px 8px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:10px;font-weight:800;vertical-align:middle;">⏳ PENDIENTE DE CATÁLOGO</span>' : ''}</div>
                ${a.caracteristicas ? `<div style="color:#64748b;font-size:12px;margin-top:2px;">${a.caracteristicas}</div>` : ''}
            </td>
            <td style="padding:11px 12px;border-bottom:1px solid #e2e8f0;text-align:center;color:#334155;">${a.cantidad}</td>
            <td style="padding:11px 12px;border-bottom:1px solid #e2e8f0;text-align:right;color:#334155;">${dinero(a.costo)}</td>
            <td style="padding:11px 12px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;color:#0f172a;">${dinero(a.subtotal)}</td>
        </tr>`;
    }).join('');

    const estadoColor = oc.estado === 'Enviada' ? { bg: '#dcfce7', fg: '#166534' } : { bg: '#fef3c7', fg: '#92400e' };

    const bannerBorrador = oc.estado === 'Borrador' ? `
    <div style="display:flex;align-items:center;gap:10px;background:#fffbeb;border:1px solid #fde68a;border-left:5px solid #f59e0b;border-radius:8px;padding:12px 16px;margin-bottom:20px;">
        <span style="font-size:22px;">📝</span>
        <div>
            <div style="font-weight:900;color:#92400e;font-size:13px;letter-spacing:.03em;">BORRADOR — DOCUMENTO DE TRABAJO</div>
            <div style="color:#92400e;font-size:12.5px;">Esta orden aún no está autorizada. No constituye una solicitud de compra formal ni un compromiso con el proveedor.</div>
        </div>
    </div>` : '';

    const bannerConsignacion = esConsignacionOC ? `
    <div style="display:flex;align-items:center;gap:10px;background:#f5f3ff;border:1px solid #c4b5fd;border-left:5px solid #7c3aed;border-radius:8px;padding:12px 16px;margin-bottom:20px;">
        <span style="font-size:22px;">📦</span>
        <div>
            <div style="font-weight:900;color:#5b21b6;font-size:13px;letter-spacing:.03em;">ORDEN DE COMPRA A CONSIGNACIÓN</div>
            <div style="color:#6d28d9;font-size:12.5px;">La mercancía se recibe en resguardo — el proveedor solo cobra lo que efectivamente se venda.</div>
        </div>
    </div>` : '';

    const condicionesComercialesHtml = esConsignacionOC ? '' : `
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;margin-bottom:20px;">
            <div style="font-size:11px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px;">Condiciones comerciales</div>
            <div style="color:#0f172a;font-size:13.5px;line-height:1.7;">
                Forma de pago: <strong>${oc.condicionesComerciales?.metodoPago === 'contado' ? 'Contado' : oc.condicionesComerciales?.metodoPago === 'credito' ? 'Crédito Proveedor' : oc.condicionesComerciales?.metodoPago === 'msi' ? 'Meses sin Intereses' : '—'}</strong><br>
                ${oc.condicionesComerciales?.metodoPago === 'msi' ? `Meses: <strong>${oc.condicionesComerciales?.meses}</strong><br>` : ''}
                ${oc.condicionesComerciales?.cuentaOrigen ? `Cuenta origen: <strong>${oc.condicionesComerciales?.cuentaOrigen}</strong>` : ''}
            </div>
        </div>`;

    const ocHTML = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>OC ${oc.folio}</title>
    <style>
        body{font-family:'Segoe UI',Arial,sans-serif;color:#0f172a;}
        table{width:100%;border-collapse:collapse;}
        @media print{button{display:none!important;}}
    </style>
    </head><body>
    <div style="border-top:6px solid #1e40af;border-radius:4px 4px 0 0;padding-top:22px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-bottom:22px;">
            <div style="display:flex;align-items:center;gap:14px;">
                <img src="img/Logo.svg" style="height:56px;" onerror="this.style.display='none'">
                <div>
                    <div style="font-weight:900;font-size:19px;color:#0f172a;">${empresa}</div>
                    <div style="color:#64748b;font-size:12px;">Orden de compra a proveedor</div>
                </div>
            </div>
            <div style="text-align:right;">
                <div style="font-size:11px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Orden de Compra</div>
                <div style="font-size:24px;font-weight:900;color:#1e40af;line-height:1.2;">${oc.folio}</div>
                <span style="display:inline-block;margin-top:4px;padding:3px 12px;border-radius:999px;background:${estadoColor.bg};color:${estadoColor.fg};font-size:11.5px;font-weight:800;">${oc.estado}</span>
            </div>
        </div>

        ${bannerBorrador}
        ${bannerConsignacion}

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:20px;">
            <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;">
                <div style="font-size:11px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px;">Proveedor</div>
                <div style="font-size:14.5px;font-weight:700;color:#0f172a;">${oc.proveedorNombre}</div>
            </div>
            <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;">
                <div style="font-size:11px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px;">Fechas</div>
                <div style="font-size:13px;color:#0f172a;line-height:1.6;">
                    Emisión: <strong>${window.formatearFechaCortaMX(oc.fechaEmision)}</strong><br>
                    ${oc.fechaEntregaEstimada ? `Entrega est.: <strong>${window.formatearFechaCortaMX(oc.fechaEntregaEstimada)}</strong>` : '<span style="color:#94a3b8;">Sin fecha de entrega estimada</span>'}
                </div>
            </div>
        </div>

        ${bloqueBodegaHtml}

        ${condicionesComercialesHtml}

        <div style="border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;margin-bottom:6px;">
            <table>
                <thead>
                    <tr style="background:#1e293b;">
                        <th style="padding:11px 12px;text-align:left;color:#f1f5f9;font-size:12px;text-transform:uppercase;letter-spacing:.04em;">Artículo</th>
                        <th style="padding:11px 12px;text-align:center;color:#f1f5f9;font-size:12px;text-transform:uppercase;letter-spacing:.04em;">Cant.</th>
                        <th style="padding:11px 12px;text-align:right;color:#f1f5f9;font-size:12px;text-transform:uppercase;letter-spacing:.04em;">Costo Unit.</th>
                        <th style="padding:11px 12px;text-align:right;color:#f1f5f9;font-size:12px;text-transform:uppercase;letter-spacing:.04em;">Subtotal</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>

        <div style="display:flex;justify-content:flex-end;margin-bottom:20px;">
            <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:12px 22px;text-align:right;min-width:220px;">
                <div style="font-size:11px;font-weight:800;color:#1e40af;text-transform:uppercase;letter-spacing:.05em;">Total</div>
                <div style="font-size:24px;font-weight:900;color:#1e3a8a;">${dinero(oc.total)}</div>
            </div>
        </div>

        ${oc.notas ? `<div style="background:#fffbeb;border:1px solid #fcd34d;border-left:4px solid #f59e0b;border-radius:8px;padding:12px 16px;margin-bottom:20px;">
            <div style="font-size:11px;font-weight:800;color:#92400e;text-transform:uppercase;letter-spacing:.05em;margin-bottom:4px;">Notas</div>
            <div style="color:#78350f;font-size:13px;">${oc.notas}</div>
        </div>` : ''}

        <div style="margin-top:36px;display:grid;grid-template-columns:1fr 1fr;gap:50px;text-align:center;">
            <div><div style="border-top:1.5px solid #94a3b8;padding-top:8px;margin-top:44px;color:#475569;font-size:12.5px;font-weight:600;">Firma del Proveedor</div></div>
            <div><div style="border-top:1.5px solid #94a3b8;padding-top:8px;margin-top:44px;color:#475569;font-size:12.5px;font-weight:600;">Autorizado por</div></div>
        </div>

        <div style="margin-top:26px;padding-top:12px;border-top:1px solid #e2e8f0;text-align:center;color:#94a3b8;font-size:10.5px;">
            ${empresa} · Documento generado el ${window.formatearFechaCortaMX(new Date())}
        </div>
    </div>
    <div style="text-align:center;margin-top:16px;">
      <button onclick="window.print()" style="padding:10px 24px;background:#1e40af;color:white;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:700;">🖨️ Imprimir</button>
    </div>
    </body></html>`;
    // 📱 Versión IMAGEN (WhatsApp): tarjeta vertical de 390px, total grande,
    // artículos como tarjetas. El PDF y el ticket siguen usando ocHTML.
    const imageHtml = _ocTarjetaImagen(oc, { empresa, esConsignacionOC, bloqueBodegaHtml, estadoColor });
    if (window.TicketService?.elegirFormato) {
        const pageSize = (oc.articulos || []).length <= 3 && !oc.notas && !esConsignacionOC && !bloqueBodegaHtml && oc.estado !== 'Borrador' ? 'half-letter' : 'letter';
        window.TicketService.elegirFormato({
            html: ocHTML,
            imageHtml,
            title: `Orden de Compra ${oc.folio}`,
            filename: `oc_${oc.folio}`,
            pageSize
        });
        return;
    }
    if (window.TicketService?.openDocument) {
        const pageSize = (oc.articulos || []).length <= 3 && !oc.notas && !esConsignacionOC && !bloqueBodegaHtml && oc.estado !== 'Borrador' ? 'half-letter' : 'letter';
        window.TicketService.openDocument(ocHTML, { title: `Orden de Compra ${oc.folio}`, filename: `oc_${oc.folio}`, pageSize, imageHtml });
        return;
    }
    const w = window.open('', '_blank', 'width=750,height=900');
    w.document.write(ocHTML);
    w.document.close();
}

function recibirOrdenCompra(id) {
    const lista = _getOrdenesCompra();
    const idx   = lista.findIndex(x => x.id === id);
    if (idx === -1) return;
    const oc = lista[idx];
    if (oc.estado === 'Recibida' || oc.estado === 'Recibida Parcial')  return alert('Esta orden ya fue recibida completamente o está en back order. Solo puedes recibir en el back order.');
    if (oc.estado === 'Cancelada') return alert('Esta orden está cancelada.');

    // Saldo pendiente según condición de pago de la OC
    const condPago   = oc.condicionesComerciales?.metodoPago || 'credito';
    const esConsignacionOC = condPago === 'consignacion' || oc.esConsignacion === true;
    const totalOC    = oc.total || 0;
    const anticipo   = oc.anticipo_pagado || 0;
    const saldoOC    = totalOC - anticipo;
    const yaHayPago  = condPago === 'contado'; // si era contado ya estaba acordado pagarlo

    // Obtener ubicaciones para forzar su selección
    const ubicacionesConfig = StorageService.get("ubicacionesConfig", []);
    let opcionesUbi = '<option value="">-- Elige --</option><option value="General">General</option>';
    ubicacionesConfig.forEach(u => {
        if(u.nombre !== 'General') opcionesUbi += `<option value="${u.nombre}">${u.nombre}</option>`;
    });

    // Filas de artículos con input de cantidad
    const esAdmin = (typeof window.esAdmin === 'function') ? window.esAdmin() : (typeof esAdmin === 'function' ? esAdmin() : false);
    const filasArts = oc.articulos.map((a, i) => `
        <tr style="border-bottom:1px solid #e5e7eb;">
            <td style="padding:10px;">${a.nombre}</td>
            <td style="padding:10px;text-align:center;color:#6b7280;">${a.cantidad}</td>
            <td style="padding:10px;text-align:center;">
                <input type="number" id="recQ_${i}" value="${a.cantidad}"
                       min="0"
                       oninput="window._ocActualizarPendiente(${i},${a.cantidad})"
                       style="width:70px;padding:6px;border:2px solid #3b82f6;border-radius:6px;text-align:center;font-size:14px;font-weight:bold;">
            </td>
            <td id="recP_${i}" style="padding:10px;text-align:center;color:#d97706;font-weight:bold;">0</td>
            <td style="padding:10px;text-align:center;">
                <input type="text" id="recColor_${i}" value="${a.color || ''}"
                       placeholder="Ej: Chocolate"
                       style="width:90px;padding:5px;border:1px solid #cbd5e1;border-radius:6px;font-size:13px;">
            </td>
            <td style="padding:10px;text-align:center;">
                <select id="recUbicacion_${i}" style="width:110px;padding:6px;border:2px solid #ef4444;border-radius:6px;font-size:13px;background:#fff5f5;" required>
                    ${opcionesUbi}
                </select>
            </td>
            <td style="padding:10px;text-align:right;color:#374151;">
                <input type="number" id="recCosto_${i}" value="${a.costo}" min="0" step="0.01" style="width:80px;text-align:right;" ${esAdmin ? '' : 'readonly disabled'} onchange="if(${esAdmin}){window._actualizarCostoOCArticulo(${i}, this.value, ${id});}" />
            </td>
            <td id="recSub_${i}" style="padding:10px;text-align:right;font-weight:bold;">${dinero(a.cantidad * a.costo)}</td>
        </tr>`).join('');

    // Función global para actualizar el costo en recepción OC
    window._actualizarCostoOCArticulo = function(idx, nuevoCosto, ocId) {
        const lista = _getOrdenesCompra();
        const oc = lista.find(x => x.id === ocId);
        if (!oc) return;
        
        const art = oc.articulos[idx];
        art.costo = parseFloat(nuevoCosto) || 0;
        art.subtotal = art.cantidad * art.costo;
        StorageService.set('ordenesCompra', lista);
        
        // --- CORRECCIÓN: Actualizar solo el subtotal en la vista, NO redibujar todo ---
        const inputCant = parseInt(document.getElementById(`recQ_${idx}`)?.value) || 0;
        const subtotalVisual = document.getElementById(`recSub_${idx}`);
        if (subtotalVisual) {
            subtotalVisual.textContent = dinero(inputCant * art.costo);
        }
        // Llamamos a la función que recalcula el total inferior sin borrar los inputs
        window._ocActualizarPendiente(idx, art.cantidad); 
    };

    const selectorCuentas = _buildSelectorCuentas('recCuentaPago', false);

    // Saldo a favor del proveedor (de devoluciones de compra u otro origen)
    // aplicable en ESTA recepción — a propósito no se ofrece al crear/
    // autorizar la OC, solo hasta que la mercancía ya se recibió.
    const saldosFavorProvModal = StorageService.get('saldosFavorProveedores', []);
    const saldoFavorDisponibleModal = !esConsignacionOC ? saldosFavorProvModal.reduce((s, x) => {
        const disponible = Number(x.montoDisponible || 0);
        if (disponible <= 0) return s;
        const match = (oc.proveedorId && String(x.proveedorId) === String(oc.proveedorId)) ||
            (String(x.proveedorNombre || '').trim().toLowerCase() === String(oc.proveedorNombre || '').trim().toLowerCase());
        return match ? s + disponible : s;
    }, 0) : 0;

    document.querySelector('[data-modal="recepcion-oc"]')?.remove();
    const html = `
    <div data-modal="recepcion-oc" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.65);z-index:9999;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:16px;">
      <div style="background:white;border-radius:14px;width:100%;max-width:760px;padding:28px;margin:auto;box-shadow:0 20px 60px rgba(0,0,0,0.3);">

        <!-- Encabezado -->
        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px;">
          <div>
            <h2 style="margin:0 0 4px;color:#1e40af;">📦 Recepción de Mercancía</h2>
            <p style="margin:0;color:#6b7280;font-size:14px;">OC: <strong>${oc.folio}</strong> &nbsp;•&nbsp; Proveedor: <strong>${oc.proveedorNombre}</strong></p>
          </div>
          <button onclick="document.querySelector('[data-modal=recepcion-oc]').remove()"
                  style="background:none;border:none;font-size:22px;cursor:pointer;color:#9ca3af;">✕</button>
        </div>

        <!-- Info OC -->
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:18px;">
          <div style="background:#eff6ff;border-radius:8px;padding:10px;text-align:center;">
            <div style="font-size:11px;color:#3b82f6;font-weight:bold;">TOTAL OC</div>
            <div style="font-size:18px;font-weight:bold;color:#1e40af;">${dinero(totalOC)}</div>
          </div>
          <div style="background:#fef3c7;border-radius:8px;padding:10px;text-align:center;">
            <div style="font-size:11px;color:#d97706;font-weight:bold;">ANTICIPO</div>
            <div style="font-size:18px;font-weight:bold;color:#b45309;">${dinero(anticipo)}</div>
          </div>
          <div style="background:${saldoOC > 0 ? '#fef2f2' : '#f0fdf4'};border-radius:8px;padding:10px;text-align:center;">
            <div style="font-size:11px;color:${saldoOC > 0 ? '#dc2626' : '#16a34a'};font-weight:bold;">SALDO PENDIENTE</div>
            <div style="font-size:18px;font-weight:bold;color:${saldoOC > 0 ? '#dc2626' : '#16a34a'};">${dinero(saldoOC)}</div>
          </div>
        </div>

        <!-- Tabla de artículos -->
        <div style="overflow-x:auto;margin-bottom:6px;">
          <table style="width:100%;border-collapse:collapse;font-size:14px;">
            <thead>
              <tr style="background:#f3f4f6;">
                <th style="padding:10px;text-align:left;">Artículo</th>
                <th style="padding:10px;text-align:center;">Pedido</th>
                <th style="padding:10px;text-align:center;">Recibido ✏️</th>
                <th style="padding:10px;text-align:center;">Back Order</th>
                <th style="padding:10px;text-align:center;">Color 🎨</th>
                <th style="padding:10px;text-align:center;">Ubicación 📍</th>
                <th style="padding:10px;text-align:right;">Costo U.</th>
                <th style="padding:10px;text-align:right;">Subtotal</th>
              </tr>
            </thead>
            <tbody>${filasArts}</tbody>
            <tfoot>
              <tr style="background:#f9fafb;font-weight:bold;">
                <td colspan="6" style="padding:10px;text-align:right;">Total recibido:</td>
                <td id="recTotalMonto" style="padding:10px;text-align:right;color:#1e40af;font-size:16px;">${dinero(totalOC)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p style="font-size:12px;color:#9ca3af;margin-bottom:18px;">
          Ajusta las cantidades recibidas. Lo que falte quedará como <strong>Back Order</strong> automáticamente.
        </p>

        <!-- Saldo a favor del proveedor, aplicable ahora que se recibe -->
        ${saldoFavorDisponibleModal > 0 ? `
        <div style="background:#ecfdf5;border:1px solid #10b981;border-radius:10px;padding:14px;margin-bottom:18px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <div>
              <div style="font-size:13px;font-weight:bold;color:#065f46;">💰 Saldo a favor con ${oc.proveedorNombre}</div>
              <div style="font-size:12px;color:#047857;">Disponible: ${dinero(saldoFavorDisponibleModal)} — se aplica hasta ahora que confirmas que la mercancía llegó.</div>
            </div>
            <div>
              <label style="font-size:11px;font-weight:bold;color:#065f46;display:block;margin-bottom:4px;">APLICAR AHORA</label>
              <input type="number" id="recSaldoFavorAplicar" min="0" max="${saldoFavorDisponibleModal}" value="${Math.min(saldoFavorDisponibleModal, Math.max(0, totalOC - anticipo)).toFixed(2)}" oninput="window._ocRecalcularPago()" style="width:130px;padding:8px;border:1px solid #10b981;border-radius:6px;text-align:right;">
            </div>
          </div>
        </div>` : ''}

        <!-- Sección pago (solo si hay saldo) -->
        <div id="seccionPagoRecepcion" style="${saldoOC > 0 ? '' : 'display:none;'}">
          <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:16px;margin-bottom:18px;">
            <div style="font-size:14px;font-weight:bold;color:#374151;margin-bottom:12px;">${esConsignacionOC ? 'Recepcion a consignacion' : '💳 ¿Realizar pago ahora?'}</div>
            <div style="display:flex;gap:8px;margin-bottom:12px;" id="botonesMetodoPago">
              <button id="btnPagoNo" onclick="window._ocSelPago('no')"
                      style="flex:1;padding:9px;border:2px solid #1e40af;background:#1e40af;color:white;border-radius:8px;cursor:pointer;font-weight:bold;">
                ${esConsignacionOC ? 'Recibir a consignacion (sin CxP)' : '❌ No, registrar como C×P'}
              </button>
              <button id="btnPagoContado" onclick="window._ocSelPago('contado')"
                      style="flex:1;padding:9px;border:2px solid #d1d5db;background:white;color:#374151;border-radius:8px;cursor:pointer;font-weight:bold;${esConsignacionOC ? 'display:none;' : ''}">
                💵 Sí, Efectivo
              </button>
              <button id="btnPagoDebito" onclick="window._ocSelPago('debito')"
                      style="flex:1;padding:9px;border:2px solid #d1d5db;background:white;color:#374151;border-radius:8px;cursor:pointer;font-weight:bold;${esConsignacionOC ? 'display:none;' : ''}">
                💳 Sí, Débito
              </button>
            </div>
            ${esConsignacionOC ? `
                <div style="background:#ecfdf5;color:#047857;border:1px solid #bbf7d0;padding:10px 12px;border-radius:8px;font-size:12px;font-weight:700;margin-bottom:12px;">
                    Esta OC esta marcada como consignacion: la recepcion no genera CxP ni salida de efectivo. La obligacion nace cuando reportes mercancia vendida.
                </div>` : ''}
            <div id="divCuentaPago" style="display:none;">
              <label style="font-size:13px;font-weight:bold;color:#374151;display:block;margin-bottom:6px;">Cuenta de pago:</label>
              ${selectorCuentas}
            </div>
            <div id="divMontoManual" style="display:none;margin-top:10px;">
              <label style="font-size:13px;font-weight:bold;color:#374151;display:block;margin-bottom:6px;">Monto a pagar ahora (máx <span id="lblSaldoMax">${dinero(saldoOC)}</span>):</label>
              <input type="number" id="recMontoPago" placeholder="${saldoOC.toFixed(2)}" min="0" max="${saldoOC}"
                     style="width:100%;padding:9px;border:2px solid #3b82f6;border-radius:6px;font-size:15px;">
            </div>
          </div>
        </div>

        ${window._buildBloqueManiobras('rec')}

        <!-- Notas recepción -->
        <div style="margin-bottom:18px;">
          <label style="font-size:13px;font-weight:bold;color:#374151;display:block;margin-bottom:6px;">📝 Observaciones de la recepción:</label>
          <textarea id="recNotas" rows="2" placeholder="Condición de la mercancía, faltantes, daños..."
                    style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;font-size:13px;"></textarea>
        </div>

        <!-- Botones -->
        <div style="display:flex;gap:10px;">
          <button onclick="confirmarRecepcionOC(${id})"
                  style="flex:1;padding:13px;background:#16a34a;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:bold;font-size:15px;">
            ✅ Confirmar Recepción e Imprimir
          </button>
          <button onclick="document.querySelector('[data-modal=recepcion-oc]').remove()"
                  style="padding:13px 20px;background:#6b7280;color:white;border:none;border-radius:8px;cursor:pointer;">
            ✕ Cancelar
          </button>
        </div>

      </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', html);

    // Guardar estado de pago seleccionado
    window._ocMetodoPago = 'no';

    // Función para seleccionar método de pago
    window._ocSelPago = function(metodo) {
        window._ocMetodoPago = metodo;
        ['no','contado','debito'].forEach(m => {
            const btn = document.getElementById(`btnPago${m.charAt(0).toUpperCase()+m.slice(1)}`);
            if (btn) {
                btn.style.background = m === metodo ? '#1e40af' : 'white';
                btn.style.color      = m === metodo ? 'white' : '#374151';
                btn.style.borderColor= m === metodo ? '#1e40af' : '#d1d5db';
            }
        });
        const divC = document.getElementById('divCuentaPago');
        const divM = document.getElementById('divMontoManual');
        if (divC) divC.style.display = (metodo !== 'no') ? 'block' : 'none';
        if (divM) divM.style.display = (metodo !== 'no') ? 'block' : 'none';
        // filtrar cuentas según tipo
        // 🛡️ El value es el que reconocen las pantallas (banco / id de caja), la etiqueta
        // guardada va LIMPIA (data-etiqueta, sin el saldo) y se arranca sin cuenta elegida
        // para no pagar de la primera de la lista sin darse cuenta.
        const _optRec = (c) => {
            const valor = window._valorCuentaSelector(c);
            const nombre = c.nombre || valor;
            return `<option value="${window._esc(valor)}" data-etiqueta="${window._esc(nombre)}">${window._esc(nombre)}${c.saldo !== undefined ? ' — ' + dinero(c.saldo) : ''}</option>`;
        };
        const _phRec = '<option value="">— Selecciona la cuenta —</option>';
        if (metodo === 'debito') {
            const sel = document.getElementById('recCuentaPago');
            if (sel) {
                const cban = StorageService.get('cuentas-bancarias', []).filter(c => c.tipo && c.tipo.toLowerCase().includes('debito'));
                sel.innerHTML = _phRec + cban.map(_optRec).join('');
            }
        } else if (metodo === 'contado') {
            const sel = document.getElementById('recCuentaPago');
            if (sel) {
                const cef = StorageService.get('cuentasEfectivo', [{ id: 'efectivo', nombre: '💵 Efectivo', saldo: 0 }]);
                sel.innerHTML = _phRec + cef.map(_optRec).join('');
            }
        }
    };

    // Función para recalcular totales en tiempo real
    window._ocActualizarPendiente = function(i, total) {
        const inp  = document.getElementById(`recQ_${i}`);
        const pEl  = document.getElementById(`recP_${i}`);
        const sEl  = document.getElementById(`recSub_${i}`);
        const costo = oc.articulos[i]?.costo || 0;
        if (!inp) return;
        const val = Math.max(0, parseInt(inp.value) || 0);
        inp.value = val;
        if (pEl)  pEl.textContent  = total - val;
        if (sEl)  sEl.textContent  = dinero(val * costo);
        window._ocRecalcularPago();
    };

    // Recalcula el total recibido y la sección de pago (considerando
    // anticipo y saldo a favor aplicado) sin tocar las celdas por artículo.
    // Se llama tanto al editar cantidades como al editar el saldo a favor.
    window._ocRecalcularPago = function() {
        let totalRec = 0;
        oc.articulos.forEach((a, j) => {
            const q = parseInt(document.getElementById(`recQ_${j}`)?.value) || 0;
            totalRec += q * (a.costo || 0);
        });
        const totEl = document.getElementById('recTotalMonto');
        if (totEl) totEl.textContent = dinero(totalRec);

        const anticipoAplicable = Math.min(anticipo, totalRec);
        const saldoTrasAnticipo = Math.max(0, totalRec - anticipoAplicable);

        const inputFavor = document.getElementById('recSaldoFavorAplicar');
        let saldoFavorAplicar = 0;
        if (inputFavor) {
            saldoFavorAplicar = Math.min(Math.max(0, parseFloat(inputFavor.value) || 0), saldoFavorDisponibleModal, saldoTrasAnticipo);
            if (Math.abs((parseFloat(inputFavor.value) || 0) - saldoFavorAplicar) > 0.01) inputFavor.value = saldoFavorAplicar.toFixed(2);
        }

        const montoInp = document.getElementById('recMontoPago');
        const saldoDisp = Math.max(0, saldoTrasAnticipo - saldoFavorAplicar);
        if (montoInp) {
            montoInp.max = saldoDisp;
            if (!montoInp.dataset.editado) montoInp.value = saldoDisp > 0 ? saldoDisp.toFixed(2) : '0.00';
        }
        const lblSaldo = document.getElementById('lblSaldoMax');
        if (lblSaldo) lblSaldo.textContent = dinero(saldoDisp);
    };

    // Marcar monto como editado manualmente
    const montoInputEl = document.getElementById('recMontoPago');
    if (montoInputEl) montoInputEl.addEventListener('input', () => { montoInputEl.dataset.editado = '1'; });

    // Sincronizar la sección de pago con el saldo a favor prellenado
    window._ocRecalcularPago();
}

function confirmarRecepcionOC(ocId) {
    if (!_comprasRequireAdmin('Confirmar recepcion de orden de compra')) return;
    const lista = _getOrdenesCompra();
    const idx   = lista.findIndex(x => x.id === ocId);
    if (idx === -1) return;
    const oc = lista[idx];
    if (oc.estado === 'Recibida' || oc.estado === 'Recibida Parcial') return alert('Esta orden ya fue procesada. Actualiza la vista antes de intentar otra recepcion.');
    if (oc.estado === 'Cancelada') return alert('Esta orden esta cancelada.');

    const fechaRec   = new Date();
    const fechaStr   = window.formatearFechaCortaMX(fechaRec);
    let notas      = document.getElementById('recNotas')?.value.trim() || '';
    const esConsignacionOC = oc.condicionesComerciales?.metodoPago === 'consignacion' || oc.esConsignacion === true;
    const metodoPago = esConsignacionOC ? 'no' : (window._ocMetodoPago || 'no');

    // Recoger cantidades recibidas (permitir más de lo pedido)
    const itemsRecibidos = [];
    const itemsBackOrder  = [];
    let obsExtra = [];
    let faltanUbicaciones = false;

    oc.articulos.forEach((a, i) => {
        const inputVal = parseInt(document.getElementById(`recQ_${i}`)?.value) || 0;
        const cantRec = Math.max(0, inputVal);
        const backOrd = a.cantidad - Math.min(inputVal, a.cantidad);
        const colorRec = document.getElementById(`recColor_${i}`)?.value.trim() || '';
        const ubicacionRec = document.getElementById(`recUbicacion_${i}`)?.value;
        
        if (cantRec > 0 && !ubicacionRec) faltanUbicaciones = true;

        if (cantRec > 0) {
            itemsRecibidos.push({ ...a, cantidadRec: cantRec, subtotal: cantRec * a.costo, colorRec, ubicacionRec });
        }
        if (backOrd > 0) itemsBackOrder.push({ ...a, cantidad: backOrd, subtotal: backOrd * a.costo });
        if (inputVal > a.cantidad) {
            obsExtra.push(`Se reciben ${inputVal - a.cantidad} piezas de más de ${a.nombre}`);
        }
    });

    if (obsExtra.length > 0) {
        notas += (notas ? '\n' : '') + obsExtra.join('\n');
    }

    if (itemsRecibidos.length === 0) return alert('⚠️ Debes recibir al menos 1 unidad.');
    if (faltanUbicaciones) return alert('⚠️ REQUERIDO: Debes seleccionar la Ubicación (Bodega/Tienda) para todos los artículos que vas a recibir.');

    const totalRecibido = itemsRecibidos.reduce((s, a) => s + a.subtotal, 0);
    const totalOC       = oc.total || 0;
    const anticipo      = oc.anticipo_pagado || 0;
    const anticipoAplicadoRecepcion = Math.min(anticipo, totalRecibido);
    const anticipoDisponibleBackOrder = Math.max(0, anticipo - anticipoAplicadoRecepcion);
    const saldoDispTrasAnticipo = Math.max(0, totalRecibido - anticipoAplicadoRecepcion);

    // Saldo a favor del proveedor (de devoluciones de compra u otro origen):
    // se aplica aquí, hasta que la mercancía ya se recibió — no en la
    // creación/autorización de la OC — para no comprometerlo antes de
    // confirmar que el proveedor sí entregó.
    const saldosFavorProvRec = StorageService.get('saldosFavorProveedores', []);
    const _matchSaldoFavorOC = (x) => Number(x.montoDisponible || 0) > 0 && (
        (oc.proveedorId && String(x.proveedorId) === String(oc.proveedorId)) ||
        (String(x.proveedorNombre || '').trim().toLowerCase() === String(oc.proveedorNombre || '').trim().toLowerCase())
    );
    const saldoFavorDisponibleOC = !esConsignacionOC
        ? saldosFavorProvRec.filter(_matchSaldoFavorOC).reduce((s, x) => s + Number(x.montoDisponible || 0), 0)
        : 0;
    let saldoFavorAplicado = 0;
    if (!esConsignacionOC && saldoFavorDisponibleOC > 0) {
        const inputFavor = document.getElementById('recSaldoFavorAplicar');
        saldoFavorAplicado = Math.min(Math.max(0, parseFloat(inputFavor?.value) || 0), saldoFavorDisponibleOC, saldoDispTrasAnticipo);
    }
    const saldoDisp = Math.max(0, saldoDispTrasAnticipo - saldoFavorAplicado);

    // Validar pago si eligió pagar
    let montoPagado = 0;
    let cuentaPagoId = '';
    let cuentaPagoEtiqueta = '';
    if (metodoPago !== 'no' && saldoDisp > 0) {
        const montoEl = document.getElementById('recMontoPago');
        const cuentaEl = document.getElementById('recCuentaPago');
        montoPagado = parseFloat(montoEl?.value) || 0;
        // Validación: evitar pagos de $0
        if (montoPagado <= 0) return alert('⚠️ Ingresa un monto mayor a $0 para el pago.');
        // Validación: evitar pagos mayores al saldo pendiente
        if (montoPagado > saldoDisp + 0.01) return alert(`⚠️ El monto excede el saldo pendiente (${dinero(saldoDisp)}).`);
        // Validación: obligar cuenta seleccionada
        if (!cuentaEl || !cuentaEl.value) return alert('⚠️ Selecciona la cuenta de pago.');
        cuentaPagoId = cuentaEl.value;
        cuentaPagoEtiqueta = window._etiquetaCuentaDeOption(cuentaEl) || 'Efectivo';
        // Validación: advertir si pago + anticipo supera el total
        if ((montoPagado + anticipoAplicadoRecepcion) > totalRecibido + 0.01) {
            if (!confirm(`⚠️ El pago (${dinero(montoPagado)}) más el anticipo aplicado a esta recepcion (${dinero(anticipoAplicadoRecepcion)}) supera el total recibido (${dinero(totalRecibido)}). ¿Deseas continuar?`)) return;
        }
    }

    // 🚛 Maniobras (opcional): se valida ANTES de confirmar y se registra justo después, antes de tocar
    // inventario, costos o pagos, para que cualquier falla aborte la recepción sin dejar nada a medias.
    const maniobras = window._leerBloqueManiobras('rec');
    if (maniobras.error) return alert(maniobras.error);
    if (maniobras.aplica) {
        const ctaMan = (typeof _resolverCuentaMovimiento === 'function') ? _resolverCuentaMovimiento(maniobras.cuentaId) : null;
        if (!ctaMan || !ctaMan.ok) return alert(`⚠️ Maniobras: la cuenta "${maniobras.etiqueta}" no existe. Nada se guardó.`);
    }

    // --- NUEVO: RESUMEN Y CONFIRMACIÓN DE RECEPCIÓN DE ORDEN DE COMPRA ---
    const formatoDinero = (val) => '$' + Number(val).toLocaleString('en-US', {minimumFractionDigits: 2});
    const msjConfRec = `⚠️ RESUMEN DE OPERACIÓN - ¿CONFIRMAR RECEPCIÓN?\n\nOrden de Compra: ${oc.folio}\nProveedor: ${oc.proveedorNombre}\nTotal de unidades a ingresar: ${itemsRecibidos.reduce((s, a) => s + a.cantidadRec, 0)}\n${saldoFavorAplicado > 0.01 ? `Saldo a favor aplicado: ${formatoDinero(saldoFavorAplicado)}\n` : ''}Pago a registrar hoy: ${formatoDinero(montoPagado)}\n${maniobras.aplica ? `Maniobras (gasto): ${formatoDinero(maniobras.monto)} desde ${maniobras.etiqueta}\n` : ''}\n¿Deseas procesar la entrada al inventario y actualizar la OC?`;
    if (!confirm(msjConfRec)) return;
    // --- FIN DE CONFIRMACIÓN ---

    let gastoManiobras = null;
    if (maniobras.aplica) {
        const rMan = window.registrarGastoManiobras({
            monto: maniobras.monto, cuentaId: maniobras.cuentaId, etiqueta: maniobras.etiqueta,
            descripcion: `Maniobras recepción OC ${oc.folio} — ${oc.proveedorNombre}` + (maniobras.persona ? ` (${maniobras.persona})` : ''),
            origen: 'recepcion_oc', ordenCompraId: oc.id, folioOC: oc.folio, proveedor: oc.proveedorNombre,
            persona: maniobras.persona, notas: maniobras.nota
        });
        if (!rMan.ok) return alert(`No se pudo registrar el gasto de maniobras: ${rMan.error}\n\nLa recepción NO se procesó. Nada se guardó.`);
        gastoManiobras = rMan.gasto;
    }

    // Historial de costos y ajuste de precios: solo despues de confirmar la recepcion.
    let productosCostos = StorageService.get('productos', []);
    let preciosActualizados = false;
    const avisosPrecio = [];

    itemsRecibidos.forEach(art => {
        guardarHistorialCosto({
            productoId: art.productoId,
            precioCompra: art.costo,
            fecha: fechaStr,
            cantidad: art.cantidadRec,
            proveedorId: oc.proveedorId,
            proveedorNombre: oc.proveedorNombre,
            origen: 'orden de compra'
        });

        const idxProd = productosCostos.findIndex(p => String(p.id) === String(art.productoId));
        if (idxProd === -1) return;

        const producto = productosCostos[idxProd];
        const costoAnteriorNum = Number(producto.costo || 0);
        const costoNuevo = Number(art.costo || 0);
        if (costoNuevo <= costoAnteriorNum) return;

        const costoAnterior = producto.costo;
        const precioAnterior = producto.precio;
        let margenAplicar = 30;
        if (typeof categoriasData !== 'undefined' && Array.isArray(categoriasData)) {
            categoriasData.forEach(cat => {
                const sub = (cat.subcategorias || []).find(s => s.nombre === producto.subcategoria);
                if (sub) margenAplicar = sub.margen;
            });
        }

        const nuevoPrecio = CalculatorService.calcularPrecioDesdeMargen(costoNuevo, margenAplicar);
        producto.costo = costoNuevo;
        producto.precio = nuevoPrecio;
        preciosActualizados = true;
        avisosPrecio.push(`${producto.nombre}\nCosto: ${dinero(costoAnterior)} -> ${dinero(costoNuevo)}\nPrecio: ${dinero(precioAnterior)} -> ${dinero(nuevoPrecio)}\nMargen aplicado: ${margenAplicar}%`);
    });

    if (preciosActualizados) {
        StorageService.set('productos', productosCostos);
        productos = productosCostos;
        window.productos = productosCostos;
        alert(`ACTUALIZACION DE PRECIOS\n\n${avisosPrecio.join('\n\n')}`);
    }

    // ── 1. Actualizar inventario ───────────────────────────────
const prods = StorageService.get('productos', []);
itemsRecibidos.forEach(art => {
    // Si fue marcado como que ya estaba en inventario en la OC, saltamos la suma
    if (art.yaEnInventario === true) {
        console.log(`El artículo ${art.nombre} fue marcado como 'Ya en inventario' en la Requisición. No se sumará al stock general.`);
        return; 
    }

    // Fuente única: suma stock general + variante (color/ubicación).
    ajustarStockVariante(prods, art.productoId, art.cantidadRec, {
        color: art.colorRec || 'General',
        ubicacion: art.ubicacionRec || 'General',
        modo: 'entrada',
        concepto: `Recepción OC ${oc.folio} — ${oc.proveedorNombre}`
    });
});
StorageService.set('productos', prods);
productos = prods;          // ← ESTA línea sincroniza el global
window.productos = prods;   // ← por si se referencia con window. en otro lado

    // Movimientos de inventario
    const kardex = StorageService.get('movimientosInventario', []);  // ← leer fresco
itemsRecibidos.forEach(art => {
    const concepto = art.colorRec
        ? `Recepción OC ${oc.folio} — ${oc.proveedorNombre} (${art.colorRec})`
        : `Recepción OC ${oc.folio} — ${oc.proveedorNombre}`;
    kardex.push({
        id: Date.now() + Math.random(),
        productoId: art.productoId,
        productoNombre: art.nombre,
        tipo: 'entrada',
        cantidad: art.cantidadRec,
        costoUnitario: Number(art.costo || art.costoUnitario || 0),
        costo: Number(art.costo || art.costoUnitario || 0),
        precioCompra: Number(art.costo || art.costoUnitario || 0),
        valor: Number(art.cantidadRec || 0) * Number(art.costo || art.costoUnitario || 0),
        proveedor: oc.proveedorNombre || '',
        referencia: oc.folio || oc.id || '',
        compraId: oc.id || null,
        ubicacion: art.ubicacionRec || 'General',
        color: art.colorRec || 'General',
        concepto,
        fecha: window.formatearFechaMX(fechaRec)
    });
});
StorageService.set('movimientosInventario', kardex);
movimientosInventario = kardex;   // ✅ sincronizar global

    // ── 2. Afectar flujo si hay pago ───────────────────────────
    let _egresoOkRecepcionOC = true;
    if (metodoPago !== 'no' && montoPagado > 0) {
        _egresoOkRecepcionOC = _egresarCuenta({
            monto: montoPagado,
            cuentaId: cuentaPagoId,
            etiqueta: cuentaPagoEtiqueta,
            concepto: `Pago recepción OC ${oc.folio} — ${oc.proveedorNombre}`,
            referencia: `OC-REC-${oc.id}`,
            idOperacion: `OC-REC-${oc.id}`
        });
        if (!_egresoOkRecepcionOC) {
            alert(`No se pudo registrar el egreso de caja para "${cuentaPagoEtiqueta || cuentaPagoId}".\n\nLa mercancía SÍ se recibió, pero el pago NO se descontó de caja — se registrará como saldo pendiente en Cuentas por Pagar. Verifica esa cuenta y registra el pago por separado.`);
            montoPagado = 0;
        }
    }

    // ── 3. Si queda saldo sin pagar → Cuenta por Pagar o Consignación ─────────
    const saldoRestante = Math.max(0, totalRecibido - montoPagado - anticipoAplicadoRecepcion - saldoFavorAplicado);

    // Consumir el saldo a favor usado (si se aplicó) — no mueve caja, es
    // compensación interna, igual que en aplicarSaldoFavorACxp.
    if (saldoFavorAplicado > 0.01) {
        let restanteFavor = saldoFavorAplicado;
        const saldosFavorActualizar = StorageService.get('saldosFavorProveedores', []);
        saldosFavorActualizar
            .map((s, i) => ({ s, i }))
            .filter(({ s }) => _matchSaldoFavorOC(s))
            .sort((a, b) => new Date(a.s.fecha || 0) - new Date(b.s.fecha || 0))
            .forEach(({ s, i }) => {
                if (restanteFavor <= 0.005) return;
                const usar = Math.min(restanteFavor, Number(s.montoDisponible || 0));
                saldosFavorActualizar[i] = { ...s, montoDisponible: Number(s.montoDisponible || 0) - usar };
                restanteFavor -= usar;
            });
        StorageService.set('saldosFavorProveedores', saldosFavorActualizar);
        if (window.AuditService?.log) {
            window.AuditService.log({
                accion: 'SALDO_FAVOR_APLICADO_RECEPCION_OC',
                modulo: 'Compras',
                entidad: 'ordenCompra',
                entidadId: oc.id,
                detalle: `Saldo a favor aplicado en recepción de OC ${oc.folio} — ${oc.proveedorNombre}`,
                monto: saldoFavorAplicado,
                severidad: 'riesgo',
                datos: { proveedor: oc.proveedorNombre, proveedorId: oc.proveedorId, folio: oc.folio }
            });
        }
    }

    if (esConsignacionOC) {
            if (anticipo > 0.01) {
                const refBase = oc.anticipoTransferidoDeOC || oc.id;
                _registrarAnticipoConsignacionGlobal({
                    monto: anticipo,
                    cuentaId: oc.condicionesComerciales?.cuentaOrigen || null,
                    cuenta: 'Anticipo OC',
                    proveedor: oc.proveedorNombre,
                    proveedorId: oc.proveedorId || null,
                    fecha: window.localISO ? window.localISO(fechaRec) : fechaRec.toISOString(),
                    nota: 'Anticipo global recuperado desde recepcion de OC a consignacion',
                    referencia: `ANTICIPO-OC-${refBase}`,
                    origen: 'ordenCompra'
                });
            }
            if (montoPagado > 0.01) {
                _registrarAnticipoConsignacionGlobal({
                    monto: montoPagado,
                    cuentaId: cuentaPagoId || null,
                    cuenta: cuentaPagoEtiqueta || 'Pago recepcion OC',
                    proveedor: oc.proveedorNombre,
                    proveedorId: oc.proveedorId || null,
                    fecha: window.localISO ? window.localISO(fechaRec) : fechaRec.toISOString(),
                    nota: `Pago de recepcion registrado como anticipo global de consignacion (${oc.folio})`,
                    referencia: `OC-REC-${oc.id}`,
                    origen: 'recepcionOC'
                });
            }
            _agregarConsignacionesActivasDesdeArticulos({
                compraId: oc.id,
                proveedor: oc.proveedorNombre,
                proveedorId: oc.proveedorId || null,
                folioOrigen: oc.folio,
                fecha: window.formatearFechaCortaMX(fechaRec),
                articulos: itemsRecibidos,
                cantidadCampo: 'cantidadRec',
                factorCosto: 1,
                origen: 'ordenCompra'
            });
    } else if (saldoRestante > 0.01) {
            const fechaVenc = new Date();
            fechaVenc.setDate(fechaVenc.getDate() + 30);
            const abonosAplicadosCxp = [];
            if (anticipoAplicadoRecepcion > 0.01) {
                abonosAplicadosCxp.push({
                    fecha: window.localISO ? window.localISO(fechaRec) : fechaRec.toISOString(),
                    monto: anticipoAplicadoRecepcion,
                    cuenta: 'Anticipo OC',
                    nota: `Anticipo aplicado desde ${oc.folio}`
                });
            }
            if (saldoFavorAplicado > 0.01) {
                abonosAplicadosCxp.push({
                    fecha: window.localISO ? window.localISO(fechaRec) : fechaRec.toISOString(),
                    monto: saldoFavorAplicado,
                    cuenta: 'Saldo a favor de proveedor',
                    nota: `Saldo a favor aplicado al recibir ${oc.folio}`
                });
            }
            if (montoPagado > 0.01) {
                abonosAplicadosCxp.push({
                    fecha: window.localISO ? window.localISO(fechaRec) : fechaRec.toISOString(),
                    monto: montoPagado,
                    cuenta: cuentaPagoEtiqueta,
                    cuentaId: cuentaPagoId,
                    nota: `Pago registrado al recibir ${oc.folio}`
                });
            }
            let cxp = StorageService.get('cuentasPorPagar', []);
            cxp.push({
                id: Date.now() + 7,
                compraId: oc.id,
                proveedor: oc.proveedorNombre,
                producto: itemsRecibidos.map(a => a.nombre).join(', '),
                articulos: itemsRecibidos,
                total: totalRecibido, 
                saldoPendiente: saldoRestante, 
                abonos: abonosAplicadosCxp,
                noRescatarPagosOC: true,
                metodo: 'credito_proveedor',
                formaPagoTexto: `Saldo OC ${oc.folio}`,
                plazo: 30,
                fecha: fechaStr,
                vencimiento: window.formatearFechaCortaMX(fechaVenc),
                vencimientoIso: window.localISO(fechaVenc)
            });
            StorageService.set('cuentasPorPagar', cxp);
    }

    // ── 4. Back order: nueva OC en Borrador con referencia a OC padre ──
    let boId = null;
    if (itemsBackOrder.length > 0) {
        const totalBackOrder = itemsBackOrder.reduce((s, a) => s + a.subtotal, 0);
        const anticipoBackOrder = Math.min(anticipoDisponibleBackOrder, totalBackOrder);
        const ocBO = {
            id: Date.now() + 1,
            folio: oc.folio + '-BO',
            proveedorId: oc.proveedorId,
            proveedorNombre: oc.proveedorNombre,
            articulos: itemsBackOrder,
            total: totalBackOrder,
            fechaEmision: Date.now(),
            fechaEntregaEstimada: null,
            estado: 'Borrador',
            notas: `Back Order de ${oc.folio}`,
            condicionesComerciales: { ...oc.condicionesComerciales },
            anticipo_pagado: anticipoBackOrder,
            anticipoTransferidoDeOC: oc.id,
            anticipoEsTransferido: anticipoBackOrder > 0,
            saldoPendiente: Math.max(0, totalBackOrder - anticipoBackOrder),
            ocPadre: oc.id
        };
        boId = ocBO.id;
        lista.push(ocBO);
    }

    // ── 5. Actualizar estado OC ────────────────────────────────
    lista[idx].estado          = itemsBackOrder.length > 0 ? 'Recibida Parcial' : 'Recibida';
    lista[idx].anticipo_pagado = anticipoAplicadoRecepcion + montoPagado;
    // El pago hecho al recibir también va al detalle de pagos[] (igual que los abonos); si no,
    // el estado de pagos de la OC lo muestra como "Pagado sin detalle". Solo si el egreso de caja
    // sí se registró (montoPagado queda en 0 cuando la caja lo rechazó).
    if (montoPagado > 0.01) {
        const _refPagoRec = `OC-REC-${oc.id}`;
        lista[idx].pagos = Array.isArray(lista[idx].pagos) ? lista[idx].pagos : [];
        if (!lista[idx].pagos.some(p => p && (p.idOperacion === _refPagoRec || p.referencia === _refPagoRec))) {
            lista[idx].pagos.push({
                fecha: window.localISO ? window.localISO(fechaRec) : fechaRec.toISOString(),
                monto: montoPagado,
                cuenta: cuentaPagoEtiqueta || 'Pago recepcion OC',
                cuentaId: cuentaPagoId || null,
                referencia: _refPagoRec,
                idOperacion: _refPagoRec,
                origen: 'recepcionOC'
            });
        }
    }
    lista[idx].anticipoTransferidoBackOrder = anticipoDisponibleBackOrder;
    lista[idx].fechaRecepcion  = window.localISO(fechaRec);
    if (boId) lista[idx].backOrderId = boId;
    const _regManiobras = gastoManiobras ? [{ gastoId: gastoManiobras.id, monto: gastoManiobras.monto, fecha: gastoManiobras.fecha, cuenta: gastoManiobras.etiquetaCuenta, persona: gastoManiobras.persona || '' }] : [];
    if (_regManiobras.length) {
        // Cada recepción (incluidas las parciales de back order) puede traer sus propias maniobras
        lista[idx].maniobras = [...(Array.isArray(lista[idx].maniobras) ? lista[idx].maniobras : []), ..._regManiobras];
    }
    StorageService.set('ordenesCompra', lista);

    // ── 6. Guardar compra para historial ───────────────────────
    const compraReg = {
        id: Date.now() + 2,
        folio: oc.folio + '-REC',
        proveedor: oc.proveedorNombre,
        proveedorId: oc.proveedorId,
        articulos: itemsRecibidos.map(a => ({ ...a, cantidad: a.cantidadRec })),
        total: totalRecibido,
        fecha: window.localISO(fechaRec),
        metodo: esConsignacionOC ? 'consignacion' : (metodoPago !== 'no' && montoPagado >= totalRecibido ? metodoPago : 'credito'),
        saldoPendiente: Math.max(0, saldoRestante),
        pagado: montoPagado,
        totalPagado: montoPagado + anticipoAplicadoRecepcion,
        montoPagado,
        anticipo_pagado: anticipoAplicadoRecepcion,
        anticipoAplicado: anticipoAplicadoRecepcion,
        saldoFavorAplicado,
        anticipoTransferidoBackOrder: anticipoDisponibleBackOrder,
        ordenCompraId: oc.id,
        esConsignacion: esConsignacionOC,
        pago: metodoPago !== 'no' ? { monto: montoPagado, metodo: metodoPago, cuenta: cuentaPagoId, etiqueta: cuentaPagoEtiqueta } : null,
        maniobras: _regManiobras
    };
    const comprasList = StorageService.get('compras', []);
    comprasList.push(compraReg);
    StorageService.set('compras', comprasList);

    document.querySelector('[data-modal="recepcion-oc"]')?.remove();
    renderListaOrdenesCompra();

    // Imprimir documento de recepción
    imprimirRecepcionCompra(oc, compraReg, itemsBackOrder, {
        montoPagado, metodoPago, cuentaPagoEtiqueta, saldoRestante, notas, fechaStr, anticipoAplicado: anticipoAplicadoRecepcion
    });
}

// 📱 Tarjeta de la Recepción de compra para WhatsApp (solo presentación; los
// montos vienen ya calculados por imprimirRecepcionCompra).
function _recepcionTarjetaImagen(oc, compra, backorder, d) {
    const U = window.ImagenService && window.ImagenService.ui;
    if (!U) return '';
    const saldo = d.saldoRestante;
    const articulosRec = compra.articulos || [];
    const piezasRec = articulosRec.reduce((t, a) => t + (Number(a.cantidadRec ?? a.cantidad) || 0), 0);
    const ocPadreFolio = oc.ocPadre ? ((_getOrdenesCompra().find(x => x.id === oc.ocPadre) || {}).folio || '') : '';
    const sinPago = d.metodoPago === 'no';
    const etiquetaMetodo = (d.metodosLabel[d.metodoPago] || '').replace(/^[^\wÁÉÍÓÚáéíóúñÑ]+/, '').trim();

    const recibidos = articulosRec.map(a => {
        const cant = a.cantidadRec ?? a.cantidad;
        return U.item({
            titulo: a.nombre,
            izquierda: `${cant} × ${U.dinero(a.costo)}`,
            derecha: U.dinero(cant * a.costo)
        });
    }).join('');

    const pendientes = (backorder || []).map(a => U.item({
        titulo: a.nombre,
        marca: 'Pendiente de recibir',
        izquierda: `${a.cantidad} × ${U.dinero(a.costo)}`,
        derecha: U.dinero(a.subtotal)
    })).join('');

    const cuerpo = [
        U.cabecera({
            empresa: d.empresa,
            tipo: 'Recepción de mercancía',
            folio: compra.folio,
            badge: oc.estado === 'Recibida'
                ? { texto: 'OC ' + oc.estado, bg: '#dcfce7', fg: '#166534' }
                : { texto: 'OC ' + oc.estado, bg: '#fef3c7', fg: '#92400e' }
        }),
        U.hero({
            etiqueta: 'Total recibido',
            valor: U.dinero(d.totalRecibido),
            nota: `${articulosRec.length} artículo${articulosRec.length === 1 ? '' : 's'} · ${piezasRec} pieza${piezasRec === 1 ? '' : 's'}`
        }),
        U.filas([
            ['Proveedor', { texto: oc.proveedorNombre, fuerte: true }],
            ['Fecha', d.fechaStr],
            ['Orden de compra', oc.folio],
            ocPadreFolio ? ['Back order de', ocPadreFolio] : null,
            oc.backOrderId ? ['Back order', `${oc.folio}-BO`] : null
        ]),
        U.seccion('Estado del pago'),
        U.filas([
            d.anticipoAplicado > 0 ? ['Anticipo aplicado', { texto: U.dinero(d.anticipoAplicado), color: '#2563eb' }] : null,
            [sinPago ? 'Pagado hoy' : `Pagado hoy (${etiquetaMetodo})`, { texto: U.dinero(d.montoPagado), color: d.montoPagado > 0 ? '#16a34a' : '#64748b' }],
            ['Saldo pendiente', { texto: U.dinero(saldo), fuerte: true, color: saldo > 0 ? '#dc2626' : '#16a34a' }]
        ]),
        U.seccion('Artículos recibidos'),
        recibidos,
        pendientes ? U.seccion('Back order · pendiente de recibir') + pendientes : '',
        d.notas ? U.nota({ titulo: 'OBSERVACIONES', texto: d.notas, tono: 'gris' }) : '',
        U.pie(`${d.empresa} · Recepción ${compra.folio}`)
    ].join('');
    return U.envolver(cuerpo, `Recepción ${compra.folio}`);
}

function imprimirRecepcionCompra(oc, compra, backorder, pagoDatos) {
    const cfg     = StorageService.get('configEmpresa', {});
    const empresa = cfg.nombre || 'Mueblería Mi Pueblito';
    const { montoPagado, metodoPago, cuentaPagoEtiqueta, saldoRestante, notas, fechaStr, anticipoAplicado = 0 } = pagoDatos;
    const rowsRecibidos = (compra.articulos || []).map(a => `
        <tr>
            <td style="padding:9px 12px;border-bottom:1px solid #e5e7eb;">${a.nombre || a.nombre}</td>
            <td style="padding:9px 12px;border-bottom:1px solid #e5e7eb;text-align:center;">${a.cantidadRec ?? a.cantidad}</td>
            <td style="padding:9px 12px;border-bottom:1px solid #e5e7eb;text-align:right;">${dinero(a.costo)}</td>
            <td style="padding:9px 12px;border-bottom:1px solid #e5e7eb;text-align:right;font-weight:bold;">${dinero((a.cantidadRec ?? a.cantidad) * a.costo)}</td>
        </tr>`).join('');
    const rowsBO = (backorder || []).map(a => `
        <tr>
            <td style="padding:7px 12px;border-bottom:1px solid #fde68a;">${a.nombre}</td>
            <td style="padding:7px 12px;border-bottom:1px solid #fde68a;text-align:center;color:#d97706;font-weight:bold;">${a.cantidad}</td>
            <td style="padding:7px 12px;border-bottom:1px solid #fde68a;text-align:right;">${dinero(a.costo)}</td>
            <td style="padding:7px 12px;border-bottom:1px solid #fde68a;text-align:right;">${dinero(a.subtotal)}</td>
        </tr>`).join('');
    const metodosLabel = { contado: '💵 Efectivo', debito: '💳 Tarjeta Débito', no: '— Sin pago —' };
    // Calcular totales de la recepción (no de la OC)
    const totalRecibido = compra.total;
    // El saldo pendiente es lo recibido menos lo pagado en esta recepción
    const saldoPendienteRecepcion = Math.max(0, totalRecibido - montoPagado - anticipoAplicado);
    const recepcionHTML = `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
    <title>Recepción ${compra.folio}</title>
    <style>
        *{box-sizing:border-box;margin:0;padding:0;}
        body{font-family:Arial,sans-serif;padding:32px;color:#111;font-size:13px;}
        h1{font-size:22px;color:#1e40af;margin-bottom:4px;}
        table{width:100%;border-collapse:collapse;}
        th{background:#f3f4f6;padding:9px 12px;text-align:left;font-size:12px;color:#6b7280;text-transform:uppercase;}
        .badge{display:inline-block;padding:3px 10px;border-radius:20px;font-size:11px;font-weight:bold;}
        .firma{border-top:1.5px solid #374151;padding-top:8px;margin-top:52px;text-align:center;font-weight:bold;font-size:13px;}
        @media print{button{display:none!important;}@page{margin:14mm;}}
    </style>
    </head><body>
    <!-- ENCABEZADO -->
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;padding-bottom:16px;border-bottom:2px solid #1e40af;">
        <div>
            <img src="img/Logo.svg" style="height:56px;" onerror="this.outerHTML='<span style=\\'font-size:28px;\\'>🏛️</span>'">
            <div style="font-size:18px;font-weight:bold;color:#1e40af;margin-top:4px;">${empresa}</div>
        </div>
        <div style="text-align:right;">
            <div style="font-size:11px;color:#9ca3af;text-transform:uppercase;font-weight:bold;">Documento de Recepción</div>
            <div style="font-size:22px;font-weight:bold;color:#1e40af;">${compra.folio}</div>
            <div style="margin-top:4px;font-size:13px;">Fecha: <strong>${fechaStr}</strong></div>
        </div>
    </div>

    <!-- DATOS -->
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px;">
        <div style="background:#f8fafc;border-radius:8px;padding:14px;">
            <div style="font-size:11px;color:#6b7280;font-weight:bold;text-transform:uppercase;margin-bottom:8px;">Proveedor</div>
            <div style="font-size:16px;font-weight:bold;">${oc.proveedorNombre}</div>
        </div>
        <div style="background:#f8fafc;border-radius:8px;padding:14px;">
            <div style="font-size:11px;color:#6b7280;font-weight:bold;text-transform:uppercase;margin-bottom:8px;">Orden de Compra Origen</div>
            <div style="font-size:16px;font-weight:bold;">${oc.folio}</div>
            <div style="margin-top:4px;">
                <span class="badge" style="background:${oc.estado === 'Recibida' ? '#dcfce7' : '#fef3c7'};color:${oc.estado === 'Recibida' ? '#16a34a' : '#92400e'};">
                    ${oc.estado}
                </span>
            </div>
            ${(oc.backOrderId ? `<div style='font-size:11px;color:#d97706;margin-top:4px;'>→ Back Order: <b>${oc.folio}-BO</b></div>` : '')}
            ${(oc.ocPadre ? `<div style='font-size:11px;color:#d97706;margin-top:4px;'>Back Order de: <b>${(_getOrdenesCompra().find(x=>x.id===oc.ocPadre)?.folio)||''}</b></div>` : '')}
        </div>
    </div>

    <!-- ARTÍCULOS RECIBIDOS -->
    <div style="font-size:13px;font-weight:bold;color:#1e40af;margin-bottom:8px;text-transform:uppercase;">✅ Artículos Recibidos</div>
    <table style="margin-bottom:20px;">
        <thead><tr>
            <th>Artículo</th>
            <th style="text-align:center;">Cant. Recibida</th>
            <th style="text-align:right;">Costo Unit.</th>
            <th style="text-align:right;">Subtotal</th>
        </tr></thead>
        <tbody>${rowsRecibidos}</tbody>
        <tfoot>
            <tr style="background:#eff6ff;">
                <td colspan="3" style="padding:10px 12px;font-weight:bold;text-align:right;">TOTAL RECIBIDO:</td>
                <td style="padding:10px 12px;font-weight:bold;font-size:16px;text-align:right;color:#1e40af;">${dinero(totalRecibido)}</td>
            </tr>
        </tfoot>
    </table>

    <!-- BACK ORDER -->
    ${backorder && backorder.length > 0 ? `
    <div style="font-size:13px;font-weight:bold;color:#d97706;margin-bottom:8px;text-transform:uppercase;">⏳ Back Order — Pendiente de Recibir</div>
    <table style="margin-bottom:20px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;">
        <thead><tr style="background:#fef3c7;">
            <th>Artículo</th>
            <th style="text-align:center;">Cant. Pendiente</th>
            <th style="text-align:right;">Costo Unit.</th>
            <th style="text-align:right;">Subtotal Est.</th>
        </tr></thead>
        <tbody>${rowsBO}</tbody>
    </table>
    <p style="font-size:11px;color:#92400e;margin-bottom:20px;">Se generó automáticamente una nueva OC (${oc.folio}-BO) para el back order.</p>` : ''}

    <!-- PAGO -->
    <div style="background:${metodoPago !== 'no' ? '#f0fdf4' : '#f8fafc'};border:1px solid ${metodoPago !== 'no' ? '#86efac' : '#e2e8f0'};border-radius:8px;padding:16px;margin-bottom:24px;">
        <div style="font-size:13px;font-weight:bold;margin-bottom:10px;color:${metodoPago !== 'no' ? '#15803d' : '#374151'};">
            💳 Estado del Pago
        </div>
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;text-align:center;">
            <div>
                <div style="font-size:11px;color:#6b7280;">Total Recibido</div>
                <div style="font-size:16px;font-weight:bold;">${dinero(totalRecibido)}</div>
            </div>
            <div>
                <div style="font-size:11px;color:#6b7280;">Anticipo aplicado</div>
                <div style="font-size:16px;font-weight:bold;color:${anticipoAplicado > 0 ? '#2563eb' : '#9ca3af'};">${dinero(anticipoAplicado)}</div>
            </div>
            <div>
                <div style="font-size:11px;color:#6b7280;">Pagado Hoy (${metodosLabel[metodoPago] || '-'})</div>
                <div style="font-size:16px;font-weight:bold;color:${montoPagado > 0 ? '#16a34a' : '#9ca3af'};">
                    ${dinero(montoPagado)}
                </div>
            </div>
            <div>
                <div style="font-size:11px;color:#6b7280;">Saldo Pendiente de esta recepción</div>
                <div style="font-size:16px;font-weight:bold;color:${saldoPendienteRecepcion > 0 ? '#dc2626' : '#16a34a'};">${dinero(saldoPendienteRecepcion)}</div>
            </div>
        </div>
    </div>

    ${notas ? `
    <div style="background:#f8fafc;border-radius:8px;padding:14px;margin-bottom:24px;">
        <strong>Observaciones:</strong><br><span style="color:#374151;">${notas}</span>
    </div>` : ''}

    <!-- FIRMAS -->
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:40px;margin-top:20px;">
        <div><div class="firma">Entregado por<br><span style="font-weight:normal;color:#6b7280;">(Proveedor)</span></div></div>
        <div><div class="firma">Recibido por<br><span style="font-weight:normal;color:#6b7280;">(Almacén)</span></div></div>
        <div><div class="firma">Autorizado por<br><span style="font-weight:normal;color:#6b7280;">(Gerencia)</span></div></div>
    </div>

    <!-- BOTÓN IMPRIMIR -->
    <div style="text-align:center;margin-top:28px;">
        <button onclick="window.print()" style="padding:11px 28px;background:#1e40af;color:white;border:none;border-radius:8px;cursor:pointer;font-size:15px;font-weight:bold;">🖨️ Imprimir</button>
    </div>
    </body></html>`;
    // 📱 Versión IMAGEN (WhatsApp): tarjeta vertical; PDF y ticket siguen con recepcionHTML.
    const imageHtml = _recepcionTarjetaImagen(oc, compra, backorder, {
        empresa, fechaStr, montoPagado, metodoPago, saldoRestante: saldoPendienteRecepcion,
        totalRecibido, anticipoAplicado, notas, metodosLabel
    });
    if (window.TicketService?.elegirFormato) {
        const pageSize = ((compra.articulos || []).length + (backorder || []).length) <= 4 && !notas ? 'half-letter' : 'letter';
        window.TicketService.elegirFormato({
            html: recepcionHTML,
            imageHtml,
            title: `Recepcion ${compra.folio}`,
            filename: `recepcion_${compra.folio}`,
            pageSize
        });
        return;
    }
    if (window.TicketService?.openDocument) {
        const pageSize = ((compra.articulos || []).length + (backorder || []).length) <= 4 && !notas ? 'half-letter' : 'letter';
        window.TicketService.openDocument(recepcionHTML, { title: `Recepcion ${compra.folio}`, filename: `recepcion_${compra.folio}`, pageSize, imageHtml });
        return;
    }
    const w = window.open('', '_blank', 'width=780,height=960');
    w.document.write(recepcionHTML);
    w.document.close();
}

function renderListaOrdenesCompra() {
    const cont = document.getElementById('contenidoOrdenesCompra');
    if (!cont) return;
        const lista = _getOrdenesCompra();
        const estadoColors = {
            Borrador:  '#9ca3af',
            Enviada:   '#2563eb',
            'Recibida Parcial': '#d97706',
            Parcial:   '#d97706',
            Recibida:  '#16a34a',
            Cancelada: '#dc2626'
        };
        // Filtrar: solo mostrar OCs abiertas y back orders pendientes
        const activos = lista.filter(oc =>
            (oc.estado === 'Borrador' || oc.estado === 'Enviada') ||
            (oc.folio.endsWith('-BO') && oc.estado !== 'Recibida')
        );
        const rows = activos.slice().reverse().map(oc => {
                const color    = estadoColors[oc.estado] || '#374151';
                const esActiva = oc.estado !== 'Recibida' && oc.estado !== 'Cancelada' && oc.estado !== 'Recibida Parcial';
                // Mostrar vínculo a OC padre si es back order
                const boVinculo = oc.ocPadre ? `<br><span style="font-size:11px;color:#d97706;">BO de <b>${(lista.find(x=>x.id===oc.ocPadre)?.folio)||''}</b></span>` : '';
                // Mostrar vínculo a back order si existe
                const boHijo = oc.backOrderId ? `<br><span style="font-size:11px;color:#d97706;">→ BO: <b>${(lista.find(x=>x.id===oc.backOrderId)?.folio)||''}</b></span>` : '';
                
                // Calcular saldo pendiente (compatible con OCs viejas y nuevas)
                const anticipoPrevio = oc.anticipo_pagado || 0;
                let saldoPendiente = oc.saldoPendiente !== undefined ? oc.saldoPendiente : Math.max(0, oc.total - anticipoPrevio);

                return `<tr style="border-bottom:1px solid #f3f4f6;">
                    <td style="padding:10px;font-weight:bold;">${oc.folio}${boVinculo}${boHijo}</td>
                    <td style="padding:10px;">${oc.proveedorNombre}</td>
                    <td style="padding:10px;">${window.formatearFechaCortaMX(oc.fechaEmision)}</td>
                    <td style="padding:10px;">${oc.fechaEntregaEstimada ? window.formatearFechaCortaMX(oc.fechaEntregaEstimada) : '—'}</td>
                    <td style="padding:10px;text-align:right;">
                        <strong style="color:#1e40af;">${dinero(oc.total)}</strong><br>
                        <span style="font-size:11px;color:#dc2626;">Saldo: ${dinero(saldoPendiente)}</span>
                        <br><span style="font-size:11px;color:#16a34a;">Pagado ${oc.total > 0 ? Math.max(0, Math.min(100, Math.round(((oc.total - saldoPendiente) / oc.total) * 100))) : 0}%</span>
                    </td>
                    <td style="padding:10px;text-align:center;">
                        <span style="background:${color}20;color:${color};padding:3px 10px;border-radius:20px;font-size:12px;font-weight:bold;">${oc.estado}</span>
                    </td>
                    <td style="padding:10px;text-align:center;">
                        <div style="display:flex;gap:4px;justify-content:center;flex-wrap:wrap;">
                            <button onclick="imprimirOrdenCompra(${oc.id})" title="Imprimir OC" style="background:none;border:none;cursor:pointer;font-size:17px;">🖨️</button>
                            <button onclick="verPagosOC(${oc.id})" title="Pagos y avance (compartir con proveedor)" style="background:none;border:none;cursor:pointer;font-size:17px;">💳</button>
                            <button onclick="abrirModalAbonoOC(${oc.id})" title="Abonar a OC" style="background:none;border:none;cursor:pointer;font-size:17px; opacity:${saldoPendiente <= 0 ? '0.3' : '1'};" ${saldoPendiente <= 0 ? 'disabled' : ''}>💰</button>
                            ${esActiva ? `<button onclick="recibirOrdenCompra(${oc.id})" title="Recibir mercancía" style="background:none;border:none;cursor:pointer;font-size:17px;">📦</button>` : ''}
                            ${oc.estado === 'Borrador' ? `<button onclick="formalizarOrdenCompra(${oc.id})" title="Formalizar (pasar a Enviada)" style="background:none;border:none;cursor:pointer;font-size:17px;">✅</button>` : ''}
                            ${(oc.estado === 'Borrador' || oc.estado === 'Enviada') ? `<button onclick="editarOrdenCompra(${oc.id})" title="Editar" style="background:none;border:none;cursor:pointer;font-size:17px;">✏️</button>` : ''}
                            ${(oc.estado === 'Borrador' || oc.estado === 'Enviada') ? `<button onclick="confirmarEliminarOC(${oc.id})" title="Cancelar y Revertir Orden" style="background:none;border:none;cursor:pointer;font-size:17px;">🗑️</button>` : ''}
                    </td>
                </tr>`;
        }).join('');

        cont.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
                <h3 style="margin:0;color:#1e40af;">📋 Órdenes de Compra</h3>
                <button onclick="abrirNuevaOrdenCompra()" style="padding:10px 18px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">➕ Nueva OC</button>
        </div>
        <div style="background:white;padding:20px;border-radius:10px;box-shadow:0 2px 8px rgba(0,0,0,0.06);">
                ${activos.length === 0 ? '<p style="color:#9ca3af;text-align:center;padding:30px;">Sin órdenes de compra.</p>' : `
                <div style="overflow-x:auto;">
                    <table style="width:100%;border-collapse:collapse;font-size:14px;">
                        <thead><tr style="background:#f3f4f6;">
                            <th style="padding:10px;text-align:left;">Folio</th>
                            <th style="padding:10px;text-align:left;">Proveedor</th>
                            <th style="padding:10px;text-align:left;">Emisión</th>
                            <th style="padding:10px;text-align:left;">Entrega Est.</th>
                            <th style="padding:10px;text-align:right;">Total</th>
                            <th style="padding:10px;text-align:center;">Estado</th>
                            <th style="padding:10px;text-align:center;">Acciones</th>
                        </tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>`}
        </div>`;
}

function editarOrdenCompra(id) {
    const lista = _getOrdenesCompra();
    const oc    = lista.find(x => x.id === id);
    if (!oc) return alert('OC no encontrada.');
    if (oc.estado === 'Recibida')  return alert('No se puede editar una OC ya recibida.');
    if (oc.estado === 'Cancelada') return alert('No se puede editar una OC cancelada.');

    const provs    = StorageService.get('proveedores', []);
    const prods    = StorageService.get('productos',   []);
    const selProvs = provs.map(p =>
        `<option value="${p.id}" ${String(oc.proveedorId) === String(p.id) ? 'selected' : ''}>${p.nombre}</option>`
    ).join('');
    const selProds = prods.map(p =>
        `<option value="${p.id}" data-costo="${p.costo || 0}">${p.nombre} (${dinero(p.costo || 0)})</option>`
    ).join('');

    const html = `
    <div data-modal="editar-oc" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.55);z-index:9999;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:20px;">
      <div style="background:white;border-radius:12px;width:100%;max-width:950px;padding:30px;margin:auto;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;">
            <h2 style="margin:0;color:#1e40af;">✏️ Editar OC — ${oc.folio}</h2>
            <button onclick="document.querySelector('[data-modal=editar-oc]')?.remove()" style="background:none;border:none;font-size:22px;cursor:pointer;color:#9ca3af;">✕</button>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px;">
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">PROVEEDOR</label>
            <select id="editOcProveedor" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
              <option value="">-- Selecciona proveedor --</option>${selProvs}
            </select>
          </div>
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">FECHA ENTREGA ESTIMADA</label>
            <input type="date" id="editOcFechaEntrega" value="${oc.fechaEntregaEstimada?.substring(0,10) || ''}"
                   style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
            <label style="font-size:12px;font-weight:bold;color:#374151;margin-top:12px;display:block;">ENTREGAR EN (BODEGA)</label>
            <select id="editOcUbicacionEntrega" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">${_comprasOpcionesUbicacionesOC(oc.entregaUbicacionId)}</select>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px;">
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">FORMA DE PAGO</label>
            <select id="editOcMetodoPago" onchange="document.getElementById('divEditOcMsi').style.display=(this.value==='msi'?'block':'none');"
                    style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
                <option value="contado" ${(oc.condicionesComerciales?.metodoPago || 'contado') === 'contado' ? 'selected' : ''}>Contado</option>
                <option value="credito" ${oc.condicionesComerciales?.metodoPago === 'credito' ? 'selected' : ''}>Crédito Proveedor</option>
                <option value="msi" ${oc.condicionesComerciales?.metodoPago === 'msi' ? 'selected' : ''}>Meses sin Intereses (MSI)</option>
                <option value="consignacion" style="color:#10b981;font-weight:bold;" ${oc.condicionesComerciales?.metodoPago === 'consignacion' ? 'selected' : ''}>A Consignación</option>
            </select>
          </div>
          <div id="divEditOcMsi" style="display:${oc.condicionesComerciales?.metodoPago === 'msi' ? 'block' : 'none'};">
            <label style="font-size:12px;font-weight:bold;color:#374151;">NÚMERO DE MESES</label>
            <input type="number" id="editOcMeses" min="1" value="${oc.condicionesComerciales?.meses || 12}"
                   style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr auto auto;gap:10px;align-items:end;margin-bottom:12px;">
          <div>
            <input type="hidden" id="editOcProductoSel" value="">
            <div style="display:flex;align-items:center;gap:6px;">
                <span id="editOcProductoSel-display"
                      style="flex:1;padding:9px;border:1px solid #d1d5db;border-radius:6px;background:#f9fafb;color:#6b7280;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                    Sin seleccionar
                </span>
                <button type="button"
        onclick="abrirSelectorProducto({titulo:'🔍 Seleccionar Producto',campoPrecio:'costo',onSeleccion:function(p){document.getElementById('editOcProductoSel').value=p.id;var d=document.getElementById('editOcProductoSel-display');d.textContent=p.nombre+' ('+dinero(p.costo||0)+')';d.style.color='#111827';alert('💡 Referencia de costo:\\nEl último costo registrado para este producto es de: $' + (p.costo || 0));}})"
        style="padding:9px 12px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;white-space:nowrap;font-size:13px;">
    🔍 Buscar
</button>
            </div>
          </div>
          <input type="text" id="editOcCaracteristicas" placeholder="Características (tela, color, etc)" style="padding:9px;border:1px solid #d1d5db;border-radius:6px;">
          <input type="number" id="editOcCantidad" value="1" min="1" style="width:70px;padding:9px;border:1px solid #d1d5db;border-radius:6px;">
          <button onclick="agregarArticuloEditOC()" style="padding:9px 14px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;">➕</button>
        </div>
        ${oc.estado === 'Borrador' ? `
        <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:10px 12px;margin-bottom:12px;">
            <div style="font-size:11.5px;color:#92400e;font-weight:700;margin-bottom:6px;">✏️ ¿Aún no decides si lo vas a comprar? Escribe el nombre sin ligarlo al catálogo (al formalizar la OC deberás vincularlo a un producto del catálogo)</div>
            <div style="display:grid;grid-template-columns:1fr 1fr auto auto;gap:10px;align-items:end;">
                <input type="text" id="editOcLibreNombre" placeholder="Nombre del producto (a decidir)" style="padding:9px;border:1px solid #d1d5db;border-radius:6px;">
                <input type="text" id="editOcLibreCaracteristicas" placeholder="Características (tela, color, etc)" style="padding:9px;border:1px solid #d1d5db;border-radius:6px;">
                <input type="number" id="editOcLibreCosto" placeholder="Costo estimado" min="0" step="0.01" value="0" style="width:120px;padding:9px;border:1px solid #d1d5db;border-radius:6px;">
                <input type="number" id="editOcLibreCantidad" value="1" min="1" style="width:70px;padding:9px;border:1px solid #d1d5db;border-radius:6px;">
            </div>
            <button onclick="agregarArticuloLibreEditOC()" style="margin-top:8px;padding:9px 16px;background:#b45309;color:white;border:none;border-radius:6px;cursor:pointer;">➕ Agregar sin catálogo</button>
        </div>` : ''}
        <div id="editTablaArticulosOC" style="margin-bottom:14px;"></div>
        <div style="margin-bottom:12px;">
          <label style="font-size:12px;font-weight:bold;color:#374151;">NOTAS</label>
          <textarea id="editOcNotas" rows="2" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">${oc.notas || ''}</textarea>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
          <strong>Total: <span id="editOcTotal" style="color:#1e40af;font-size:18px;">$0.00</span></strong>
        </div>
        <div style="display:flex;gap:10px;">
          <button onclick="guardarEdicionOC(${id})" style="flex:1;padding:12px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">💾 Guardar Cambios</button>
          <button onclick="document.querySelector('[data-modal=editar-oc]')?.remove()" style="padding:12px 20px;background:#6b7280;color:white;border:none;border-radius:6px;cursor:pointer;">✕</button>
        </div>
      </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', html);
    window._editArticulosOC = JSON.parse(JSON.stringify(oc.articulos));
    _renderEditTablaOC();
}

function agregarArticuloEditOC() {
    const sel  = document.getElementById('editOcProductoSel');
    const cant = parseInt(document.getElementById('editOcCantidad').value) || 1;
    const caracInput = document.getElementById('editOcCaracteristicas');
    const caracteristicas = caracInput ? caracInput.value.trim() : '';
    if (!sel.value) return;
    const prods = StorageService.get('productos', []);
    const prod  = prods.find(p => String(p.id) === String(sel.value) && _comprasProductoActivo(p));
    if (!prod) return alert('Este producto esta inactivo y no se puede agregar a la orden.');
    if (!window._editArticulosOC) window._editArticulosOC = [];
    const idx = window._editArticulosOC.findIndex(a => String(a.productoId) === String(prod.id) && (a.caracteristicas || '') === caracteristicas);
    if (idx !== -1) {
        window._editArticulosOC[idx].cantidad += cant;
        window._editArticulosOC[idx].subtotal  = window._editArticulosOC[idx].cantidad * window._editArticulosOC[idx].costo;
    } else {
        window._editArticulosOC.push({ productoId: prod.id, nombre: prod.nombre, costo: prod.costo || 0, cantidad: cant, subtotal: cant * (prod.costo || 0), caracteristicas });
    }
    // Resetear picker de producto en editar OC
    sel.value = '';
    const displayEditOC = document.getElementById('editOcProductoSel-display');
    if (displayEditOC) { displayEditOC.textContent = 'Sin seleccionar'; displayEditOC.style.color = '#6b7280'; }
    document.getElementById('editOcCantidad').value = 1;
    if (caracInput) caracInput.value = '';
    _renderEditTablaOC();
}

// Igual que agregarArticuloLibreOC pero para el modal de Editar OC (Borrador).
function agregarArticuloLibreEditOC() {
    const nombreInput = document.getElementById('editOcLibreNombre');
    const costoInput = document.getElementById('editOcLibreCosto');
    const cantInput = document.getElementById('editOcLibreCantidad');
    const caracInput = document.getElementById('editOcLibreCaracteristicas');
    const nombre = (nombreInput?.value || '').trim();
    if (!nombre) return alert('Escribe el nombre del producto.');
    const costo = parseFloat(costoInput?.value) || 0;
    const cant = parseInt(cantInput?.value) || 1;
    const caracteristicas = caracInput ? caracInput.value.trim() : '';
    if (!window._editArticulosOC) window._editArticulosOC = [];
    window._editArticulosOC.push({ productoId: null, nombre, costo, cantidad: cant, subtotal: cant * costo, caracteristicas });
    if (nombreInput) nombreInput.value = '';
    if (costoInput) costoInput.value = 0;
    if (cantInput) cantInput.value = 1;
    if (caracInput) caracInput.value = '';
    _renderEditTablaOC();
}

function _renderEditTablaOC() {
    const cont = document.getElementById('editTablaArticulosOC');
    if (!cont) return;
    const arts = window._editArticulosOC || [];
    if (arts.length === 0) { cont.innerHTML = '<p style="color:#9ca3af;text-align:center;padding:10px;">Sin artículos</p>'; document.getElementById('editOcTotal').textContent = dinero(0); return; }
    const esAdmin = (typeof window.esAdmin === 'function') ? window.esAdmin() : (typeof esAdmin === 'function' ? esAdmin() : false);
    let total = 0;
    const rows = arts.map((a, i) => { total += a.subtotal; return `<tr>
        <td style="padding:8px;">${!a.productoId
            ? `<input type="text" value="${String(a.nombre || '').replace(/"/g, '&quot;')}" placeholder="Nombre del producto"
                   style="width:100%;padding:6px;border:1px solid #d1d5db;border-radius:6px;font-size:13px;font-weight:600;"
                   onchange="window._editArticulosOC[${i}].nombre = event.target.value.trim() || window._editArticulosOC[${i}].nombre; _renderEditTablaOC();">
               <span style="display:inline-block;margin-top:4px;padding:1px 7px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:10px;font-weight:800;">⏳ SIN CATÁLOGO</span>`
            : a.nombre}</td>
        <td style="padding:8px;">
            <input type="text" value="${(a.caracteristicas || '').replace(/"/g, '&quot;')}" placeholder="Características"
                   style="width:100%;padding:6px;border:1px solid #d1d5db;border-radius:6px;font-size:13px;"
                   onchange="window._editArticulosOC[${i}].caracteristicas = event.target.value.trim();">
        </td>
        <td style="padding:8px;text-align:center;">
            <input type="number" min="0" step="0.01" value="${a.costo}" style="width:80px;text-align:right;" ${esAdmin ? '' : 'readonly disabled'}
                   onchange="if(${esAdmin}){window._editArticulosOC[${i}].costo = parseFloat(event.target.value)||0; window._editArticulosOC[${i}].subtotal = window._editArticulosOC[${i}].cantidad * window._editArticulosOC[${i}].costo; _renderEditTablaOC();}">
        </td>
        <td style="padding:8px;text-align:center;">
            <input type="number" min="1" value="${a.cantidad}" style="width:65px;text-align:center;"
                   onchange="window._editArticulosOC[${i}].cantidad = parseInt(event.target.value)||1; window._editArticulosOC[${i}].subtotal = window._editArticulosOC[${i}].cantidad * window._editArticulosOC[${i}].costo; _renderEditTablaOC();">
        </td>
        <td style="padding:8px;text-align:right;">${dinero(a.subtotal)}</td>
        <td style="padding:8px;text-align:center;"><button onclick="window._editArticulosOC.splice(${i},1);_renderEditTablaOC();" style="background:none;border:none;cursor:pointer;font-size:16px;">🗑️</button></td>
    </tr>`; }).join('');
    cont.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:14px;"><thead><tr style="background:#f3f4f6;"><th style="padding:8px;">Artículo</th><th style="padding:8px;">Características</th><th style="padding:8px;text-align:center;">Costo</th><th style="padding:8px;text-align:center;">Cant.</th><th style="padding:8px;text-align:right;">Subtotal</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
    document.getElementById('editOcTotal').textContent = dinero(total);
}

function guardarEdicionOC(id) {
    const arts = window._editArticulosOC || [];
    if (arts.length === 0) return alert('⚠️ Agrega al menos un artículo.');
    
    const provId       = document.getElementById('editOcProveedor')?.value;
    const fechaEntrega = document.getElementById('editOcFechaEntrega')?.value;
    const ubicEntregaId = document.getElementById('editOcUbicacionEntrega')?.value || '';
    const ubicEntregaNombre = ubicEntregaId ? (document.getElementById('editOcUbicacionEntrega')?.selectedOptions[0]?.textContent.replace('📍 ', '').replace(' (sin dirección)', '') || '') : '';
    const notas        = document.getElementById('editOcNotas')?.value.trim() || '';
    const metodoPago   = document.getElementById('editOcMetodoPago')?.value || 'contado';
    const meses        = document.getElementById('editOcMeses')?.value || '';
    
    const provs = StorageService.get('proveedores', []);
    const prov  = provs.find(p => String(p.id) === String(provId));
    
    const lista = _getOrdenesCompra();
    const idx   = lista.findIndex(x => x.id === id);
    if (idx === -1) return;

    // 1. SANITIZACIÓN DE ARTÍCULOS (Filtro anti-undefined para Firebase)
    const articulosLimpios = arts.map(a => ({
        productoId: a.productoId || null,
        nombre: a.nombre || "Sin nombre",
        costo: parseFloat(a.costo) || 0,
        cantidad: parseInt(a.cantidad) || 0,
        subtotal: parseFloat(a.subtotal) || 0,
        caracteristicas: a.caracteristicas || "",
        yaEnInventario: Boolean(a.yaEnInventario)
    }));

    // 2. MATEMÁTICAS ESTRICTAS (La cura al Saldo Fantasma)
    const totalVerdadero = articulosLimpios.reduce((s, a) => s + a.subtotal, 0);
    const anticipoPrevio = parseFloat(lista[idx].anticipo_pagado) || 0;
    const saldoVerdadero = Math.max(0, totalVerdadero - anticipoPrevio);

    // 3. ACTUALIZACIÓN DEL OBJETO
    lista[idx] = {
        ...lista[idx],
        proveedorId:           provId || lista[idx].proveedorId || null,
        proveedorNombre:       prov ? prov.nombre : (lista[idx].proveedorNombre || "General"),
        articulos:             articulosLimpios,
        total:                 totalVerdadero,
        saldoPendiente:        saldoVerdadero, // <- Ahora el saldo camina de la mano del total
        fechaEntregaEstimada:  fechaEntrega || null,
        entregaUbicacionId:    ubicEntregaId || null,
        entregaUbicacionNombre: ubicEntregaNombre || null,
        notas:                 notas || "",
        condicionesComerciales: {
            ...(lista[idx].condicionesComerciales || {}),
            metodoPago: metodoPago || "contado",
            meses: metodoPago === 'msi' ? (meses || 0) : (lista[idx].condicionesComerciales?.meses || 0)
        },
        esConsignacion:        metodoPago === 'consignacion',
        fechaModificacion:     typeof window.localISO === 'function' ? window.localISO(new Date()) : new Date().toISOString()
    };

    // 4. DESTRUCTOR DE UNDEFINED (Última línea de defensa)
    Object.keys(lista[idx]).forEach(k => (lista[idx][k] === undefined) && delete lista[idx][k]);

    StorageService.set('ordenesCompra', lista);
    document.querySelector('[data-modal="editar-oc"]')?.remove();
    alert('✅ Orden de compra actualizada y balanceada matemáticamente.');
    
    if (typeof renderListaOrdenesCompra === 'function') renderListaOrdenesCompra();
}

// ============================================================
// FORMALIZAR OC (Borrador -> Enviada)
// Exige que todo artículo esté ligado a un producto real del catálogo
// antes de permitir la transición: si hay artículos "sin catálogo"
// (agregados vía agregarArticuloLibreOC/agregarArticuloLibreEditOC),
// se bloquea la formalización hasta que se vinculen.
// ============================================================
function formalizarOrdenCompra(id) {
    if (!_comprasRequireAdmin('Formalizar orden de compra')) return;
    const lista = _getOrdenesCompra();
    const oc = lista.find(x => x.id === id);
    if (!oc) return alert('OC no encontrada.');
    if (oc.estado !== 'Borrador') return alert('Esta orden ya no es un borrador.');

    const pendientes = (oc.articulos || []).filter(a => !a.productoId);
    if (pendientes.length > 0) {
        _renderModalResolverPendientesOC(oc);
        return;
    }
    if (!confirm(`¿Formalizar la Orden de Compra ${oc.folio}?\n\nDejará de ser un borrador y se convertirá en una solicitud de compra formal al proveedor.`)) return;
    _confirmarFormalizacionOC(id);
}

function _confirmarFormalizacionOC(id) {
    const lista = _getOrdenesCompra();
    const idx = lista.findIndex(x => x.id === id);
    if (idx === -1) return;
    lista[idx].estado = 'Enviada';
    lista[idx].fechaFormalizacion = typeof window.localISO === 'function' ? window.localISO(new Date()) : new Date().toISOString();
    StorageService.set('ordenesCompra', lista);
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'OC_FORMALIZADA',
            modulo: 'Compras',
            entidad: lista[idx].folio,
            detalle: `OC ${lista[idx].folio} formalizada (Borrador -> Enviada)`,
            severidad: 'info'
        });
    }
    document.querySelector('[data-modal="resolver-oc"]')?.remove();
    alert(`✅ Orden de compra ${lista[idx].folio} formalizada. Ya es una solicitud de compra formal.`);
    if (typeof renderListaOrdenesCompra === 'function') renderListaOrdenesCompra();
}

function _renderModalResolverPendientesOC(oc) {
    document.querySelector('[data-modal="resolver-oc"]')?.remove();
    const pendientes = (oc.articulos || [])
        .map((a, i) => ({ ...a, _idx: i }))
        .filter(a => !a.productoId);

    const filas = pendientes.map(a => `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border:1px solid #fde68a;background:#fffbeb;border-radius:8px;margin-bottom:8px;">
            <div>
                <div style="font-weight:700;color:#92400e;">${_comprasEscHTML(a.nombre)}</div>
                <div style="font-size:12px;color:#92400e;">Cant: ${a.cantidad} · Costo est.: ${dinero(a.costo)}</div>
            </div>
            <button onclick="abrirSelectorProducto({titulo:'🔍 Vincular producto del catálogo',campoPrecio:'costo',onSeleccion:function(p){ _ocVincularPendiente(${oc.id}, ${a._idx}, p); }})" style="padding:8px 14px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;white-space:nowrap;font-size:13px;">🔗 Vincular</button>
        </div>`).join('');

    const html = `
    <div data-modal="resolver-oc" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.55);z-index:10000;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:20px;">
      <div style="background:white;border-radius:12px;width:100%;max-width:600px;padding:28px;margin:auto;">
        <h3 style="margin:0 0 10px;color:#92400e;">⏳ Vincula estos productos al catálogo</h3>
        <p style="margin:0 0 16px;color:#6b7280;font-size:13.5px;">
            Antes de formalizar la Orden de Compra <strong>${oc.folio}</strong>, cada artículo debe estar ligado a un producto real del catálogo.
            Si el producto aún no existe, créalo primero en Inventario y regresa aquí para vincularlo.
        </p>
        <div id="ocPendientesLista">${filas}</div>
        <div style="display:flex;gap:10px;margin-top:16px;">
            <button onclick="document.querySelector('[data-modal=resolver-oc]')?.remove()" style="flex:1;padding:11px;background:#6b7280;color:white;border:none;border-radius:6px;cursor:pointer;">Cerrar</button>
        </div>
      </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

function _ocVincularPendiente(ocId, idxArticulo, producto) {
    const lista = _getOrdenesCompra();
    const idx = lista.findIndex(x => x.id === ocId);
    if (idx === -1) return;
    const art = lista[idx].articulos[idxArticulo];
    if (!art) return;
    art.productoId = producto.id;
    art.nombre = producto.nombre; // Alineamos el nombre con el del catálogo
    StorageService.set('ordenesCompra', lista);

    const oc = lista[idx];
    const quedanPendientes = (oc.articulos || []).some(a => !a.productoId);
    if (quedanPendientes) {
        _renderModalResolverPendientesOC(oc);
    } else {
        document.querySelector('[data-modal="resolver-oc"]')?.remove();
        if (confirm(`✅ Todos los artículos ya están ligados al catálogo.\n\n¿Formalizar ahora la Orden de Compra ${oc.folio}?`)) {
            _confirmarFormalizacionOC(ocId);
        } else if (typeof renderListaOrdenesCompra === 'function') {
            renderListaOrdenesCompra();
        }
    }
}

// ============================================================
// MÓDULO DE REQUISICIONES Y COMPRAS MULTI-ARTÍCULO
// ============================================================

function renderRequisiciones() {
    const contenedor = document.getElementById("contenidoRequisiciones");
    if (!contenedor) return;

    const reqs = StorageService.get("requisicionesCompra", []).filter(r => r.estatus === "Pendiente");

    if (reqs.length === 0) {
        contenedor.innerHTML = `
            <div style="background:white; padding:40px; border-radius:10px; text-align:center; box-shadow:0 2px 8px rgba(0,0,0,0.05);">
                <h2 style="color:#16a34a;">✅ Todo al día</h2>
                <p style="color:#6b7280;">No hay requisiciones pendientes. Todo lo vendido tenía stock.</p>
            </div>`;
        return;
    }

    let filas = reqs.map(r => `
        <tr style="border-bottom: 1px solid #eee;">
            <td style="padding:10px; text-align:center;">
                <input type="checkbox" class="chk-req" value="${r.id}" style="width:18px; height:18px; cursor:pointer;">
            </td>
            <td style="padding:10px;">${r.fecha}</td>
            <td style="padding:10px; font-weight:bold; color:#1e40af;">${r.folioVenta}</td>
            <td style="padding:10px;">${r.producto}</td>
            <td style="padding:10px; text-align:center; font-weight:bold;">${r.cantidad}</td>
            <td style="padding:10px;"><span style="background:#fef3c7; color:#d97706; padding:4px 8px; border-radius:4px; font-size:12px;">${r.estatus}</span></td>
        </tr>
    `).join('');

    contenedor.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:20px; flex-wrap:wrap; gap:10px;">
            <h2 style="margin:0; color:#1e40af;">📋 Requisiciones Pendientes</h2>
            <div style="display:flex; gap:10px; flex-wrap:wrap;">
                <button onclick="iniciarOrdenDesdeRequisiciones()" 
                        style="padding:10px 15px; background:#1e40af; color:white; border:none; border-radius:6px; font-weight:bold; font-size:13px; cursor:pointer; box-shadow:0 2px 4px rgba(0,0,0,0.1);">
                    🛒 Nueva OC
                </button>
                <button onclick="abrirModalAgregarA_OC_Existente()" 
                        style="padding:10px 15px; background:#d97706; color:white; border:none; border-radius:6px; font-weight:bold; font-size:13px; cursor:pointer; box-shadow:0 2px 4px rgba(0,0,0,0.1);">
                    📥 Añadir a OC Existente
                </button>
                <button onclick="iniciarCompraDirectaDesdeRequisiciones()" 
                        style="padding:10px 15px; background:#059669; color:white; border:none; border-radius:6px; font-weight:bold; font-size:13px; cursor:pointer; box-shadow:0 2px 4px rgba(0,0,0,0.1);">
                    🚀 Compra directa
                </button>
                <button onclick="window.marcarRequisicionesResueltasMasivo()" 
        style="padding:10px 15px; background:#10b981; color:white; border:none; border-radius:6px; font-weight:bold; font-size:13px; cursor:pointer; box-shadow:0 2px 4px rgba(0,0,0,0.1);" title="Quita de la lista los artículos seleccionados">
    ✔️ Ya lo tengo
</button>
            </div>
        </div>

        <div style="background:white; border-radius:10px; padding:20px; box-shadow:0 2px 8px rgba(0,0,0,0.05);">
            <table style="width:100%; border-collapse:collapse; font-size:14px;">
                <thead>
                    <tr style="background:#f8fafc; border-bottom:2px solid #e2e8f0; color:#475569;">
                        <th style="padding:12px; text-align:center;"><input type="checkbox" onchange="document.querySelectorAll('.chk-req').forEach(c => c.checked = this.checked)" style="width:18px; height:18px;"></th>
                        <th style="padding:12px; text-align:left;">Fecha</th>
                        <th style="padding:12px; text-align:left;">Folio Venta</th>
                        <th style="padding:12px; text-align:left;">Producto / Variante</th>
                        <th style="padding:12px; text-align:center;">Cantidad</th>
                        <th style="padding:12px; text-align:left;">Estatus</th>
                    </tr>
                </thead>
                <tbody>${filas}</tbody>
            </table>
        </div>
    `;
}

function iniciarOrdenDesdeRequisiciones() {
    const seleccionados = Array.from(document.querySelectorAll('.chk-req:checked')).map(cb => cb.value);
    if (seleccionados.length === 0) return alert("⚠️ Selecciona al menos una requisición.");

    // 1. Abrimos tu modal oficial de Orden de Compra
    abrirNuevaOrdenCompra();

    // 2. Le inyectamos los productos seleccionados directamente
    const reqsTotales = StorageService.get("requisicionesCompra", []);
    const prods = StorageService.get("productos", []);
    
    window._articulosOC = [];
    window._requisicionesVinculadasA_OC = seleccionados;

    seleccionados.forEach(idReq => {
        const req = reqsTotales.find(r => String(r.id) === String(idReq));
        if (req) {
            const prod = prods.find(p => String(p.id) === String(req.productoId) && _comprasProductoActivo(p));
            if (!prod) return;
            window._articulosOC.push({
                productoId: req.productoId,
                nombre: req.producto,
                cantidad: parseInt(req.cantidad) || 1,
                costo: prod ? parseFloat(prod.costo) : 0,
                subtotal: (parseInt(req.cantidad) || 1) * (prod ? parseFloat(prod.costo) : 0),
                caracteristicas: `Req. Venta: ${req.folioVenta}`
            });
        }
    });

    _renderTablaArticulosOC();
}

function iniciarCompraDirectaDesdeRequisiciones() {
    const seleccionados = Array.from(document.querySelectorAll('.chk-req:checked')).map(cb => cb.value);
    if (seleccionados.length === 0) return alert("⚠️ Selecciona al menos una requisición.");

    // 1. Abrimos el nuevo modal de Compra Directa Multi-Artículo
    abrirModalCompraDirectaMulti();

    // 2. Le inyectamos los productos seleccionados
    const reqsTotales = StorageService.get("requisicionesCompra", []);
    const prods = StorageService.get("productos", []);
    
    window._articulosCompraDirecta = [];
    window._requisicionesVinculadasA_CD = seleccionados;

    seleccionados.forEach(idReq => {
        const req = reqsTotales.find(r => String(r.id) === String(idReq));
        if (req) {
            const prod = prods.find(p => String(p.id) === String(req.productoId) && _comprasProductoActivo(p));
            if (!prod) return;
            window._articulosCompraDirecta.push({
                productoId: req.productoId,
                nombre: req.producto,
                cantidad: parseInt(req.cantidad) || 1,
                costo: prod ? parseFloat(prod.costo) : 0,
                subtotal: (parseInt(req.cantidad) || 1) * (prod ? parseFloat(prod.costo) : 0),
                color: 'General',
                ubicacion: 'General'
            });
        }
    });

    _renderTablaArticulosCompraDirecta();
}

// -----------------------------------------------------------
// NUEVO MOTOR: COMPRA DIRECTA MULTI-ARTÍCULO
// -----------------------------------------------------------
function abrirModalCompraDirectaMulti() {
    const provs = StorageService.get('proveedores', []);
    const selProvs = provs.map(p => `<option value="${p.id}">${p.nombre}</option>`).join('');
    
    const ubicaciones = StorageService.get("ubicacionesConfig", []);
    // Al dejar el value="" vacío, el sistema sabe que no hay respuesta aún
    let selUbi = '<option value="">-- 🛑 OBLIGATORIO: Elige Bodega --</option>';
    ubicaciones.forEach(u => {
        if(u.nombre !== 'General') selUbi += `<option value="${u.nombre}">${u.nombre}</option>`;
    });

    const html = `
    <div data-modal="nueva-compra-directa" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.65);z-index:9999;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:20px;">
      <div style="background:white;border-radius:12px;width:100%;max-width:1000px;padding:30px;margin:auto;box-shadow:0 20px 40px rgba(0,0,0,0.4);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;">
            <h2 style="margin:0;color:#059669;">🚀 Registro de Compra Directa Múltiple</h2>
            <button onclick="document.querySelector('[data-modal=nueva-compra-directa]')?.remove()" style="background:none;border:none;font-size:22px;cursor:pointer;color:#9ca3af;">✕</button>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:15px;margin-bottom:20px; background:#f8fafc; padding:15px; border-radius:8px; border:1px solid #e2e8f0;">
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">🏢 PROVEEDOR</label>
            <select id="cdProveedor" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
                <option value="">-- Selecciona proveedor --</option>${selProvs}
            </select>
          </div>
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">📅 FECHA</label>
            <input type="date" id="cdFecha" value="${_comprasHoyInput()}" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
          </div>
          
          <div>
            <label style="font-size:12px; font-weight:bold; color:#374151;">💳 MÉTODO DE PAGO</label>
            <select id="cdMetodoPago" onchange="document.getElementById('divMsiCD').style.display=(this.value==='tarjeta_msi'?'block':'none'); document.getElementById('divCuentaCD').style.display=(this.value==='contado'?'block':'none'); document.getElementById('alertaConsigCD').style.display=(this.value==='consignacion'?'block':'none');" 
                    style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
                <option value="contado">Contado</option>
                <option value="credito_proveedor">Crédito Proveedor</option>
                <option value="tarjeta_msi">Meses sin Intereses (MSI)</option>
                <option value="consignacion" style="color:#10b981; font-weight:bold;">A Consignación</option>
            </select>
            <div id="alertaConsigCD" style="display:none; background:#ecfdf5; border:1px solid #10b981; padding:8px; border-radius:6px; margin-top:8px; font-size:11px; color:#065f46;">
                ✅ <b>Modo Consignación:</b> Esta compra entrará al inventario pero NO generará una deuda inmediata exigible.
            </div>
          </div>

          <div>
              <div id="divCuentaCD">
                  <label style="font-size:12px; font-weight:bold; color:#374151;">🏦 CUENTA DE ORIGEN</label>
                  <select id="cdCuentaOrigen" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;"></select>
              </div>
              <div id="divMsiCD" style="display:none;">
                  <div style="display:flex; gap:10px;">
                      <div style="flex:1;">
                          <label style="font-size:12px; font-weight:bold; color:#374151;">BANCO MSI</label>
                          <select id="cdBancoMSI" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;"></select>
                      </div>
                      <div style="width:80px;">
                          <label style="font-size:12px; font-weight:bold; color:#374151;">MESES</label>
                          <input type="number" id="cdMesesMSI" value="12" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
                      </div>
                  </div>
              </div>
          </div>
        </div>

        <div style="margin-bottom:12px; padding:12px; background:#f0f9ff; border:1px solid #bae6fd; border-radius:8px;">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;font-weight:bold;color:#075985;">
                <input type="checkbox" id="cdDividirPago" onchange="_cdToggleDividirPago()" style="width:18px;height:18px;accent-color:#0284c7;">
                💳💵 Dividir el pago en 2 formas de pago (contado y/o tarjeta a MSI, en cualquier combinación)
            </label>
            <div id="cdPanelPagoDividido" style="display:none;margin-top:10px;">
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div style="background:white;border:1px solid #cbd5e1;border-radius:8px;padding:10px;">
                <div style="font-size:12px;font-weight:bold;color:#1e40af;margin-bottom:6px;">FORMA DE PAGO 1</div>
                <select id="cdPago1Tipo" onchange="_cdActualizarPagoDividido()" style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:6px;">
                    <option value="contado">Contado (efectivo o débito)</option>
                    <option value="tarjeta_msi">Tarjeta a MSI</option>
                </select>
                <div id="cdPago1Contado" style="margin-top:8px;">
                    <label style="font-size:11px;font-weight:bold;color:#374151;">🏦 CUENTA DE ORIGEN</label>
                    <select id="cdPago1Cuenta" style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:3px;"></select>
                </div>
                <div id="cdPago1Msi" style="display:none;margin-top:8px;">
                    <div style="display:flex;gap:8px;">
                        <div style="flex:1;"><label style="font-size:11px;font-weight:bold;color:#374151;">BANCO MSI</label>
                            <select id="cdPago1Banco" style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:3px;"></select></div>
                        <div style="width:80px;"><label style="font-size:11px;font-weight:bold;color:#374151;">MESES</label>
                            <input type="number" id="cdPago1Meses" value="12" min="1" style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:3px;box-sizing:border-box;"></div>
                    </div>
                </div>
                <div style="margin-top:8px;">
                    <label style="font-size:11px;font-weight:bold;color:#374151;">MONTO</label>
                    <input type="number" id="cdPago1Monto" min="0" step="0.01" placeholder="0.00" oninput="_cdActualizarPagoDividido()" style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:3px;box-sizing:border-box;">
                </div>
            </div>
            <div style="background:white;border:1px solid #cbd5e1;border-radius:8px;padding:10px;">
                <div style="font-size:12px;font-weight:bold;color:#1e40af;margin-bottom:6px;">FORMA DE PAGO 2</div>
                <select id="cdPago2Tipo" onchange="_cdActualizarPagoDividido()" style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:6px;">
                    <option value="contado">Contado (efectivo o débito)</option>
                    <option value="tarjeta_msi">Tarjeta a MSI</option>
                </select>
                <div id="cdPago2Contado" style="margin-top:8px;">
                    <label style="font-size:11px;font-weight:bold;color:#374151;">🏦 CUENTA DE ORIGEN</label>
                    <select id="cdPago2Cuenta" style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:3px;"></select>
                </div>
                <div id="cdPago2Msi" style="display:none;margin-top:8px;">
                    <div style="display:flex;gap:8px;">
                        <div style="flex:1;"><label style="font-size:11px;font-weight:bold;color:#374151;">BANCO MSI</label>
                            <select id="cdPago2Banco" style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:3px;"></select></div>
                        <div style="width:80px;"><label style="font-size:11px;font-weight:bold;color:#374151;">MESES</label>
                            <input type="number" id="cdPago2Meses" value="12" min="1" style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:3px;box-sizing:border-box;"></div>
                    </div>
                </div>
                <div style="margin-top:8px;">
                    <label style="font-size:11px;font-weight:bold;color:#374151;">MONTO</label>
                    <input type="number" id="cdPago2Monto" readonly style="width:100%;padding:8px;border:1px solid #e5e7eb;border-radius:6px;margin-top:3px;box-sizing:border-box;background:#f3f4f6;font-weight:bold;">
                </div>
            </div>
                </div>
                <div id="cdResumenPagoDividido" style="margin-top:8px;font-size:12px;color:#075985;"></div>
            </div>
        </div>

        <div style="margin-bottom:10px;">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px;font-weight:bold;color:#92400e;background:#fffbeb;border:1px solid #fde68a;padding:8px 10px;border-radius:6px;">
                <input type="checkbox" id="cdEsGasto" onchange="_cdToggleModoGasto()" style="width:16px;height:16px;accent-color:#d97706;">
                🧾 Este artículo NO es para vender — es un gasto de operación (ej. cinta, gasolina, papelería)
            </label>
        </div>

        <div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:end;margin-bottom:12px;">
          <div id="cdBloqueProducto">
            <input type="hidden" id="cdProductoSel" value="">
            <div style="display:flex;align-items:center;gap:6px;">
                <span id="cdProductoSel-display" style="flex:1;padding:9px;border:1px solid #d1d5db;border-radius:6px;background:#f9fafb;color:#6b7280;font-size:14px;">Sin seleccionar</span>
                <button type="button" onclick="abrirSelectorProducto({titulo:'🔍 Seleccionar Producto',campoPrecio:'costo',onSeleccion:function(p){document.getElementById('cdProductoSel').value=p.id;var d=document.getElementById('cdProductoSel-display');d.textContent=p.nombre+' ('+dinero(p.costo||0)+')';d.style.color='#111827';}})" style="padding:9px 12px;background:#059669;color:white;border:none;border-radius:6px;cursor:pointer;">🔍 Buscar</button>
            </div>
          </div>
          <div id="cdBloqueGasto" style="display:none;">
            <div style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:8px;">
                <div>
                    <label style="font-size:11px;font-weight:bold;color:#374151;">DESCRIPCIÓN DEL GASTO</label>
                    <input type="text" id="cdGastoDescripcion" placeholder="Ej. Cinta canela, gasolina..." style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;box-sizing:border-box;">
                </div>
                <div>
                    <label style="font-size:11px;font-weight:bold;color:#374151;">CATEGORÍA</label>
                    <select id="cdGastoCategoria" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">${(typeof getCategoriasGasto === 'function' ? getCategoriasGasto() : []).map(c => `<option value="${c.nombre}">${c.icono || ''} ${c.nombre}</option>`).join('')}</select>
                </div>
                <div>
                    <label style="font-size:11px;font-weight:bold;color:#374151;">COSTO</label>
                    <input type="number" id="cdGastoCosto" min="0" step="0.01" placeholder="0.00" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;box-sizing:border-box;">
                </div>
            </div>
          </div>
          <button onclick="agregarArticuloCompraDirecta()" style="padding:9px 16px;background:#059669;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">➕ Añadir Artículo</button>
        </div>

        <div id="tablaArticulosCompraDirecta" style="margin-bottom:16px;"></div>
        <div id="cdNotaGastos" style="font-size:11px;color:#92400e;margin:-10px 0 14px;"></div>
        
        <div style="margin-bottom:15px; padding:12px; background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px;">
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-weight:bold; color:#1e40af; font-size:13px;">
                <input type="checkbox" id="cdIngresoInmediato" checked style="width:18px; height:18px; accent-color:#059669;">
                📦 Ingresar mercancía al inventario de inmediato
            </label>
            <p style="margin:5px 0 0 26px; font-size:11px; color:#475569; line-height:1.3;">
                Si desmarcas esta opción, se generará la cuenta por pagar/pago, pero la mercancía se irá a <b>Recepciones Pendientes</b> para darle entrada después.
            </p>
        </div>
        
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px; border-top:2px solid #e2e8f0; padding-top:15px;">
          <strong>Total a Pagar: <span id="cdTotal" style="color:#059669;font-size:22px;">$0.00</span></strong>
        </div>

        <div style="display:flex;gap:10px;">
          <button onclick="guardarCompraDirectaFinal()" style="flex:2;padding:14px;background:#059669;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;font-size:16px;">✅ Guardar Compra</button>
          <button onclick="document.querySelector('[data-modal=nueva-compra-directa]')?.remove()" style="flex:1;padding:14px;background:#6b7280;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✕ Cancelar</button>
        </div>
      </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', html);
    window._articulosCompraDirecta = window._articulosCompraDirecta || [];
    window._opcionesUbiCD = selUbi;
    
    _poblarCuentasOrigen('cdCuentaOrigen');
    _poblarCuentasOrigen('cdPago1Cuenta');
    _poblarCuentasOrigen('cdPago2Cuenta');
    
    const selectBanco = document.getElementById("cdBancoMSI");
    if (selectBanco) {
        const tarjetasConfig = StorageService.get("tarjetasConfig", []);
        const bancosMSI = tarjetasConfig.filter(t => !t.tipo || t.tipo === "credito");
        selectBanco.innerHTML = bancosMSI.map(t => `<option value="${t.banco}">${t.banco}</option>`).join('');
        ['cdPago1Banco', 'cdPago2Banco'].forEach(id => {
            const sb = document.getElementById(id);
            if (sb) sb.innerHTML = selectBanco.innerHTML;
        });
    }

    _renderTablaArticulosCompraDirecta();
}

// ===== PAGO DIVIDIDO EN COMPRA DIRECTA =====
// Algunos proveedores permiten pagar una compra con 2 formas de pago, sin límite de combinación:
// contado (efectivo o débito) + tarjeta a MSI, MSI + MSI, contado + contado, etc.
function _cdToggleDividirPago() {
    const on = !!document.getElementById('cdDividirPago')?.checked;
    const panel = document.getElementById('cdPanelPagoDividido');
    if (panel) panel.style.display = on ? 'block' : 'none';
    // Mientras el pago está dividido se ocultan los campos de la forma de pago única
    const celdaMetodo = document.getElementById('cdMetodoPago')?.parentElement;
    const celdaDestino = document.getElementById('divCuentaCD')?.parentElement;
    if (celdaMetodo) celdaMetodo.style.display = on ? 'none' : '';
    if (celdaDestino) celdaDestino.style.display = on ? 'none' : '';
    _cdActualizarPagoDividido();
}

function _cdActualizarPagoDividido() {
    [1, 2].forEach(k => {
        const tipo = document.getElementById(`cdPago${k}Tipo`)?.value;
        const c = document.getElementById(`cdPago${k}Contado`), m = document.getElementById(`cdPago${k}Msi`);
        if (c) c.style.display = tipo === 'contado' ? 'block' : 'none';
        if (m) m.style.display = tipo === 'tarjeta_msi' ? 'block' : 'none';
    });
    const total = (window._articulosCompraDirecta || []).reduce((s, a) => s + (Number(a.subtotal) || 0), 0);
    const m1 = parseFloat(document.getElementById('cdPago1Monto')?.value) || 0;
    const resto = Math.round((total - m1) * 100) / 100;
    const i2 = document.getElementById('cdPago2Monto');
    if (i2) i2.value = resto > 0 ? resto.toFixed(2) : '0.00';
    const r = document.getElementById('cdResumenPagoDividido');
    if (r) r.textContent = (m1 > 0 && resto <= 0)
        ? '⚠️ El monto de la forma de pago 1 no puede cubrir todo el total: debe quedar un resto para la forma de pago 2.'
        : 'La forma de pago 2 cubre el resto. Si aplicas saldo a favor del proveedor, se descuenta primero y el resto se calcula sobre lo que falte por pagar.';
}

// Lee y valida las 2 formas de pago. totalAPagar = total de la compra menos saldo a favor aplicado.
function _cdLeerPagosDivididos(totalAPagar) {
    const r2 = n => Math.round(n * 100) / 100;
    if (!(totalAPagar > 0)) return { ok: false, error: '⚠️ El saldo a favor ya cubre toda la compra: no hay nada que dividir. Desmarca "Dividir el pago".' };
    const m1 = r2(parseFloat(document.getElementById('cdPago1Monto')?.value) || 0);
    if (!(m1 > 0) || m1 >= totalAPagar - 0.005) return { ok: false, error: `⚠️ El monto de la forma de pago 1 debe ser mayor a $0 y menor al total a pagar (${dinero(totalAPagar)}).` };
    const montos = [m1, r2(totalAPagar - m1)];
    const pagos = [];
    for (let k = 1; k <= 2; k++) {
        const tipo = document.getElementById(`cdPago${k}Tipo`)?.value;
        if (tipo === 'contado') {
            const sel = document.getElementById(`cdPago${k}Cuenta`);
            const cuentaId = sel?.value || '';
            if (!cuentaId) return { ok: false, error: `⚠️ Elige la cuenta de origen de la forma de pago ${k}.` };
            pagos.push({ tipo: 'contado', monto: montos[k - 1], cuenta: cuentaId, etiqueta: sel.options[sel.selectedIndex]?.text || cuentaId });
        } else if (tipo === 'tarjeta_msi') {
            const banco = document.getElementById(`cdPago${k}Banco`)?.value || '';
            const meses = parseInt(document.getElementById(`cdPago${k}Meses`)?.value) || 0;
            if (!banco) return { ok: false, error: `⚠️ Elige el banco de la forma de pago ${k}.` };
            if (meses < 1) return { ok: false, error: `⚠️ Indica los meses de la forma de pago ${k}.` };
            pagos.push({ tipo: 'tarjeta_msi', monto: montos[k - 1], banco, meses });
        } else {
            return { ok: false, error: `⚠️ Elige el tipo de la forma de pago ${k}.` };
        }
    }
    return { ok: true, pagos };
}

function _cdSumaPagos(pagos, tipo) {
    return Math.round(pagos.filter(p => p.tipo === tipo).reduce((t, p) => t + p.monto, 0) * 100) / 100;
}

function _cdTextoPagosDivididos(pagos) {
    return pagos.map((p, i) => p.tipo === 'contado'
        ? `${i + 1}) Contado ${dinero(p.monto)} desde ${p.etiqueta}`
        : `${i + 1}) MSI ${dinero(p.monto)} · ${p.banco} a ${p.meses} meses`).join('\n');
}

// Registra cada forma de pago: contado -> _egresarCuenta; tarjeta MSI -> cuenta en cuentasMSI (mismo calendario que la compra a MSI normal).
function _cdAplicarPagosDivididos({ pagos, idCompraUnico, fechaStr, fechaFormatMX, conceptoCombinado, nombresProductos }) {
    const fallos = [];
    let cuentasBancos = StorageService.get('cuentasMSI', []);
    const tarjetasConfig = StorageService.get('tarjetasConfig', []);
    let huboMSI = false;
    pagos.forEach((p, i) => {
        const etiquetaParte = `pago ${i + 1} de ${pagos.length}`;
        if (p.tipo === 'contado') {
            const ok = window._egresarCuenta({
                monto: p.monto, cuentaId: p.cuenta, etiqueta: p.etiqueta,
                concepto: `${conceptoCombinado} (${etiquetaParte})`, referencia: `COMPRA-${idCompraUnico}-P${i + 1}`
            });
            if (!ok) fallos.push(`${dinero(p.monto)} de "${p.etiqueta || p.cuenta}"`);
            return;
        }
        const infoTarjeta = (window.buscarTarjetaCreditoPorBanco ? window.buscarTarjetaCreditoPorBanco(p.banco) : tarjetasConfig.find(t => t.banco === p.banco)) || {};
        const diaCorte = parseInt(infoTarjeta.diaCorte) || 15;
        const diaPago = parseInt(infoTarjeta.diaLimite || infoTarjeta.diaPago || 5);
        const cuotaMensual = parseFloat((p.monto / p.meses).toFixed(2));
        const partes = fechaStr.split('-');
        const anioCompra = parseInt(partes[0]), mesCompra = parseInt(partes[1]) - 1, diaCompra = parseInt(partes[2]);
        const mesPrimerPago = mesCompra + (diaCompra > diaCorte ? 1 : 0) + (diaCorte > diaPago ? 1 : 0);
        const calendario = [];
        for (let n = 1; n <= p.meses; n++) {
            const f = new Date(anioCompra, mesPrimerPago + (n - 1), diaPago, 12, 0, 0);
            calendario.push({
                n, fecha: `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`,
                monto: cuotaMensual, estado: 'Pendiente', montoAbonado: 0, conciliado: false
            });
        }
        cuentasBancos.push({
            id: idCompraUnico + 3 + i, compraId: idCompraUnico, banco: p.banco,
            concepto: `${conceptoCombinado} (${etiquetaParte})`, producto: nombresProductos,
            total: p.monto, meses: p.meses, cuotaMensual, fecha: fechaFormatMX, fechaCompra: fechaStr,
            calendario, pagosRealizados: 0
        });
        huboMSI = true;
    });
    if (huboMSI) StorageService.set('cuentasMSI', cuentasBancos);
    return fallos;
}

// Alterna entre "buscar producto de catálogo" y "capturar un gasto suelto"
// en la misma compra directa. El gasto NO toca inventario ni historial de
// costos — solo entra al total a pagar y, al guardar, se registra en
// gastosOperativos (ver guardarCompraDirectaFinal).
function _cdToggleModoGasto() {
    const esGasto = document.getElementById('cdEsGasto')?.checked;
    const bp = document.getElementById('cdBloqueProducto');
    const bg = document.getElementById('cdBloqueGasto');
    if (bp) bp.style.display = esGasto ? 'none' : 'block';
    if (bg) bg.style.display = esGasto ? 'block' : 'none';
}

function agregarArticuloCompraDirecta() {
    const esGasto = document.getElementById('cdEsGasto')?.checked;

    if (esGasto) {
        const desc = document.getElementById('cdGastoDescripcion')?.value.trim();
        const categoria = document.getElementById('cdGastoCategoria')?.value || 'Otros';
        const costo = parseFloat(document.getElementById('cdGastoCosto')?.value) || 0;
        if (!desc) return alert('⚠️ Escribe una descripción para el gasto.');
        if (costo <= 0) return alert('⚠️ El costo del gasto debe ser mayor a 0.');

        window._articulosCompraDirecta.push({
            esGasto: true, productoId: null, nombre: desc, categoriaGasto: categoria,
            costo, cantidad: 1, subtotal: costo, color: '—', ubicacion: '—'
        });

        document.getElementById('cdGastoDescripcion').value = '';
        document.getElementById('cdGastoCosto').value = '';
        _renderTablaArticulosCompraDirecta();
        return;
    }

    const sel = document.getElementById('cdProductoSel');
    if (!sel.value) return;
    const prods = StorageService.get('productos', []);
    const prod = prods.find(p => String(p.id) === String(sel.value) && _comprasProductoActivo(p));
    if (!prod) return alert('Este producto esta inactivo y no se puede agregar a la compra.');
    
    window._articulosCompraDirecta.push({ 
        productoId: prod.id, nombre: prod.nombre, costo: prod.costo || 0, cantidad: 1, 
        subtotal: prod.costo || 0, color: 'General', ubicacion: 'General'
    });
    
    sel.value = '';
    const display = document.getElementById('cdProductoSel-display');
    if (display) { display.textContent = 'Sin seleccionar'; display.style.color = '#6b7280'; }
    _renderTablaArticulosCompraDirecta();
}

function _renderTablaArticulosCompraDirecta() {
    const cont = document.getElementById('tablaArticulosCompraDirecta');
    if (!cont) return;
    const arts = window._articulosCompraDirecta || [];
    if (arts.length === 0) {
        cont.innerHTML = '<p style="color:#9ca3af;text-align:center;padding:12px; border:1px dashed #cbd5e1; border-radius:8px;">No hay productos en esta compra.</p>';
        document.getElementById('cdTotal').textContent = dinero(0);
        const nota0 = document.getElementById('cdNotaGastos'); if (nota0) nota0.textContent = '';
        return;
    }
    
    let total = 0;
    let totalGastos = 0;
    const esAdmin = (typeof window.esAdmin === 'function') ? window.esAdmin() : (typeof esAdmin === 'function' ? esAdmin() : false);
    
    const rows = arts.map((a, i) => {
        total += a.subtotal;
        if (a.esGasto) {
            totalGastos += a.subtotal;
            return `<tr style="background:#fffbeb;">
                <td style="padding:8px;">🧾 ${a.nombre}<div style="font-size:10px;color:#92400e;font-weight:bold;">GASTO · ${a.categoriaGasto || 'Otros'}</div></td>
                <td style="padding:8px;text-align:center;color:#9ca3af;">—</td>
                <td style="padding:8px;text-align:center;color:#9ca3af;">No aplica</td>
                <td style="padding:8px;text-align:center;">
                    <input type="number" min="0" step="0.01" value="${a.costo}" style="width:80px;text-align:right;" ${esAdmin ? '' : 'readonly disabled'}
                           onchange="if(${esAdmin}){window._articulosCompraDirecta[${i}].costo = parseFloat(event.target.value)||0; window._articulosCompraDirecta[${i}].subtotal = window._articulosCompraDirecta[${i}].cantidad * window._articulosCompraDirecta[${i}].costo; _renderTablaArticulosCompraDirecta();}" />
                </td>
                <td style="padding:8px;text-align:center;">
                    <input type="number" min="1" value="${a.cantidad}" style="width:60px;text-align:center;"
                           onchange="window._articulosCompraDirecta[${i}].cantidad = parseInt(event.target.value)||1; window._articulosCompraDirecta[${i}].subtotal = window._articulosCompraDirecta[${i}].cantidad * window._articulosCompraDirecta[${i}].costo; _renderTablaArticulosCompraDirecta();" />
                </td>
                <td style="padding:8px;text-align:right; font-weight:bold;">${dinero(a.subtotal)}</td>
                <td style="padding:8px;text-align:center;"><button onclick="window._articulosCompraDirecta.splice(${i},1);_renderTablaArticulosCompraDirecta();" style="background:none;border:none;cursor:pointer;font-size:16px;">🗑️</button></td>
            </tr>`;
        }
        return `<tr>
            <td style="padding:8px;">${a.nombre}</td>
            <td style="padding:8px;text-align:center;"><input type="text" value="${a.color}" placeholder="Color" onchange="window._articulosCompraDirecta[${i}].color = this.value;" style="width:80px;padding:5px;border:1px solid #cbd5e1;border-radius:4px;"></td>
            <td style="padding:8px;text-align:center;">
                <select onchange="window._articulosCompraDirecta[${i}].ubicacion = this.value;" style="width:100px;padding:5px;border:1px solid #cbd5e1;border-radius:4px;">
                    ${window._opcionesUbiCD.replace(`value="${a.ubicacion}"`, `value="${a.ubicacion}" selected`)}
                </select>
            </td>
            <td style="padding:8px;text-align:center;">
                <input type="number" min="0" step="0.01" value="${a.costo}" style="width:80px;text-align:right;" ${esAdmin ? '' : 'readonly disabled'} 
                       onchange="if(${esAdmin}){window._articulosCompraDirecta[${i}].costo = parseFloat(event.target.value)||0; window._articulosCompraDirecta[${i}].subtotal = window._articulosCompraDirecta[${i}].cantidad * window._articulosCompraDirecta[${i}].costo; _renderTablaArticulosCompraDirecta();}" />
            </td>
            <td style="padding:8px;text-align:center;">
                <input type="number" min="1" value="${a.cantidad}" style="width:60px;text-align:center;" 
                       onchange="window._articulosCompraDirecta[${i}].cantidad = parseInt(event.target.value)||1; window._articulosCompraDirecta[${i}].subtotal = window._articulosCompraDirecta[${i}].cantidad * window._articulosCompraDirecta[${i}].costo; _renderTablaArticulosCompraDirecta();" />
            </td>
            <td style="padding:8px;text-align:right; font-weight:bold;">${dinero(a.subtotal)}</td>
            <td style="padding:8px;text-align:center;"><button onclick="window._articulosCompraDirecta.splice(${i},1);_renderTablaArticulosCompraDirecta();" style="background:none;border:none;cursor:pointer;font-size:16px;">🗑️</button></td>
        </tr>`;
    }).join('');
    
    cont.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead><tr style="background:#f3f4f6;"><th style="padding:8px;text-align:left;">Producto</th><th style="padding:8px;text-align:center;">Color</th><th style="padding:8px;text-align:center;">Bodega</th><th style="padding:8px;text-align:center;">Costo Unit.</th><th style="padding:8px;text-align:center;">Cant.</th><th style="padding:8px;text-align:right;">Subtotal</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
    </table>`;
    document.getElementById('cdTotal').textContent = dinero(total);
    if (typeof _cdActualizarPagoDividido === 'function') _cdActualizarPagoDividido();
    const nota = document.getElementById('cdNotaGastos');
    if (nota) nota.textContent = totalGastos > 0 ? `🧾 De este total, ${dinero(totalGastos)} son gastos de operación (no entran a inventario).` : '';
}

function guardarCompraDirectaFinal() {
    if (!_comprasRequireAdmin('Guardar compra directa')) return;
    const provId = document.getElementById('cdProveedor')?.value;
    if (!provId) return alert("⚠️ Selecciona el proveedor.");
    
    const arts = window._articulosCompraDirecta || [];
    if (arts.length === 0) return alert("⚠️ La compra está vacía.");

    const provs = StorageService.get('proveedores', []);
    const prov = provs.find(p => String(p.id) === String(provId));
    if(!prov) return alert("Proveedor no encontrado.");

    const fechaStr = document.getElementById('cdFecha').value;
    const fechaFormatMX = fechaStr.split('-').reverse().join('/');

    let selectsBodega = document.querySelectorAll("select[id^='cdUbicacion_']");
    for (let i = 0; i < selectsBodega.length; i++) {
        let valorBodega = selectsBodega[i].value;
        if (!valorBodega || valorBodega === "" || valorBodega === "General") {
            alert(`❌ BLOQUEO DE AUDITORÍA: No has seleccionado la bodega de destino para el artículo en la fila ${i + 1}.\n\nRevisa la tabla y asigna una ubicación antes de guardar.`);
            return; // Aborta todo el proceso de guardado inmediatamente
        }
    }
    
    const dividirPago = !!document.getElementById('cdDividirPago')?.checked;
    const metodoPago = dividirPago ? 'mixto' : document.getElementById('cdMetodoPago').value;
    const comboPago = document.getElementById("cdMetodoPago");
    const formaPagoTexto = dividirPago ? 'Pago dividido' : comboPago.options[comboPago.selectedIndex].text;

    const cuentaOrigenId = document.getElementById('cdCuentaOrigen')?.value || "efectivo";
    const cuentaOrigenNombre = document.getElementById('cdCuentaOrigen')?.options[document.getElementById('cdCuentaOrigen').selectedIndex]?.text || "Efectivo";
    
    // 👇 Leemos tus campos nativos de MSI 👇
    const bancoSel = document.getElementById('cdBancoMSI')?.value || "";
    const msiMeses = parseInt(document.getElementById('cdMesesMSI')?.value) || 12;
    
    const ingresoInmediato = document.getElementById('cdIngresoInmediato')?.checked ?? true;
    const totalCompra = arts.reduce((s, a) => s + a.subtotal, 0);

    // 🚀 AUDITORÍA: INTERCEPTOR DE SALDO A FAVOR 🚀
    let saldosFavor = StorageService.get("saldosFavorProveedores", []);
    let saldoProv = saldosFavor.find(s => String(s.proveedorId) === String(provId) && s.montoDisponible > 0);
    
    let montoUsadoDelSaldo = 0;
    let totalAPagarReal = totalCompra;

    if (saldoProv) {
        if (confirm(`💰 ¡ATENCIÓN!\nTienes un saldo a favor de ${dinero(saldoProv.montoDisponible)} con ${prov.nombre}.\n\n¿Deseas utilizar este saldo para pagar total o parcialmente esta nueva compra?`)) {
            if (saldoProv.montoDisponible >= totalCompra) {
                montoUsadoDelSaldo = totalCompra;
                totalAPagarReal = 0;
            } else {
                montoUsadoDelSaldo = saldoProv.montoDisponible;
                totalAPagarReal = totalCompra - montoUsadoDelSaldo;
            }
        }
    }

    // Pago dividido: se valida ANTES de confirmar y de tocar cualquier dato.
    let pagosDivididos = null;
    if (dividirPago) {
        const lectura = _cdLeerPagosDivididos(totalAPagarReal);
        if (!lectura.ok) return alert(lectura.error);
        pagosDivididos = lectura.pagos;
    }

    const msjConfirmar = `¿Deseas registrar esta compra?\n\nProveedor: ${prov.nombre}\nCosto Total: ${dinero(totalCompra)}\n${montoUsadoDelSaldo > 0 ? 'Saldo a favor aplicado: -' + dinero(montoUsadoDelSaldo) + '\n' : ''}Total a pagar: ${dinero(totalAPagarReal)}\nMétodo: ${formaPagoTexto}\nInventario: ${ingresoInmediato ? 'ENTRA AHORA ✅' : 'A RECEPCIONES ⏳'}`;
    if (!confirm(msjConfirmar + (pagosDivididos ? '\n\nPago dividido:\n' + _cdTextoPagosDivididos(pagosDivididos) : ''))) return;

    // Si usó el saldo, lo descontamos de la base de datos
    if (montoUsadoDelSaldo > 0) {
        saldoProv.montoDisponible -= montoUsadoDelSaldo;
        StorageService.set("saldosFavorProveedores", saldosFavor);
    }

    let comprasList = StorageService.get("compras", []);
    let recepciones = StorageService.get("recepciones", []);
    let productos = StorageService.get("productos", []);
    let movimientosInventario = StorageService.get("movimientosInventario", []);

    const idCompraUnico = Date.now();
    const folioCompraDirecta = window.generarFolioSistema ? window.generarFolioSistema("COM") : `COM-TMP-${idCompraUnico}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    let avisoActualizacion = "";

    arts.forEach((art, index) => {
        // Los renglones marcados como gasto (papelería, gasolina, etc.) no son
        // inventario: no tocan historial de costos, stock ni recepciones. Se
        // registran aparte como gastosOperativos más abajo, pero SÍ siguen
        // sumando al total de la compra (ya están en `arts`/`totalCompra`),
        // así que el importe a pagar al proveedor/banco sigue siendo correcto.
        if (art.esGasto) return;

        // 1. Historial de Costos
        guardarHistorialCosto({
            productoId: art.productoId, precioCompra: art.costo, fecha: fechaFormatMX,
            cantidad: art.cantidad, proveedorId: prov.id, proveedorNombre: prov.nombre, origen: 'compra directa multi'
        });

        // 2. Inventario inmediato
        if (ingresoInmediato) {
            const pidx = productos.findIndex(p => String(p.id) === String(art.productoId));
            if (pidx !== -1) {
                let p = productos[pidx];
                if (art.costo > p.costo) {
                    let margenAplicar = 30;
                    if (typeof categoriasData !== 'undefined' && Array.isArray(categoriasData)) {
                        categoriasData.forEach(cat => {
                            const sub = (cat.subcategorias || []).find(s => s.nombre === p.subcategoria);
                            if (sub) margenAplicar = sub.margen;
                        });
                    }
                    const nuevoPrecio = CalculatorService.calcularPrecioDesdeMargen(art.costo, margenAplicar);
                    avisoActualizacion += `\n- ${p.nombre}: Costo subió a ${dinero(art.costo)}.`;
                    p.costo = art.costo;
                    p.precio = nuevoPrecio;
                }

                // Fuente única: suma stock general + variante (color/ubicación).
                const colFinal = art.color || 'General';
                const ubiFinal = art.ubicacion || 'General';
                ajustarStockVariante(productos, art.productoId, art.cantidad, {
                    color: colFinal,
                    ubicacion: ubiFinal,
                    modo: 'entrada',
                    concepto: `Compra Directa Múltiple a ${prov.nombre}`
                });

                movimientosInventario.push({
                    id: Date.now() + Math.random(),
                    productoId: art.productoId,
                    productoNombre: art.nombre || p.nombre,
                    tipo: 'entrada',
                    cantidad: art.cantidad,
                    costoUnitario: Number(art.costo || 0),
                    costo: Number(art.costo || 0),
                    precioCompra: Number(art.costo || 0),
                    valor: Number(art.cantidad || 0) * Number(art.costo || 0),
                    proveedor: prov.nombre || '',
                    referencia: folioCompraDirecta,
                    compraId: idCompraUnico,
                    ubicacion: ubiFinal,
                    color: colFinal,
                    concepto: `Compra Directa Múltiple a ${prov.nombre} (${colFinal})`,
                    fecha: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : new Date().toLocaleDateString(),
                    fechaISO: fechaStr
                });
            }
        }

        // 3. Recepciones (Tarjeta individual)
        recepciones.push({
            id: idCompraUnico + 1 + index,
            compraId: idCompraUnico,
            productoId: art.productoId,
            productoNombre: art.nombre,
            cantidadTotal: art.cantidad,
            cantidadRecibida: ingresoInmediato ? art.cantidad : 0,
            cantidadPendiente: ingresoInmediato ? 0 : art.cantidad,
            proveedor: prov.nombre,
            fechaPedido: fechaFormatMX,
            metodoPago: formaPagoTexto,
            metodoPagoCodigo: metodoPago,
            estatus: ingresoInmediato ? "Completado" : "Pendiente",
            color: art.color,
            ubicacion: art.ubicacion,
            costoUnitario: Number(art.costo || 0), // FIJADO: El costo original jamás se altera
            esConsignacion: metodoPago === "consignacion"
        });
    });

    // 3.5 Gastos de operación capturados dentro de esta compra (no van a
    //     inventario — se registran directo en gastosOperativos). No se llama
    //     a _egresarCuenta aquí: el dinero de estos renglones ya sale de caja
    //     como parte del pago/AP de la compra completa (bloque de más abajo),
    //     así que descontarlo otra vez duplicaría el egreso.
    const articulosGasto = arts.filter(a => a.esGasto);
    if (articulosGasto.length > 0) {
        const gastosOp = StorageService.get('gastosOperativos', []);
        articulosGasto.forEach((a, gi) => {
            gastosOp.push({
                id: idCompraUnico + 1000 + gi,
                categoria: a.categoriaGasto || 'Otros',
                descripcion: `${a.nombre} (Compra Directa a ${prov.nombre})`,
                monto: a.subtotal,
                fecha: fechaStr,
                cuentaDebito: metodoPago === 'contado' ? cuentaOrigenId : null,
                etiquetaCuenta: metodoPago === 'contado' ? cuentaOrigenNombre : `Compra Directa · ${formaPagoTexto}`,
                recurrente: false,
                periodicidad: null,
                ultimaVez: null,
                origenCompraDirecta: true,
                origenCompraFolio: folioCompraDirecta,
                origenCompraId: idCompraUnico
            });
        });
        StorageService.set('gastosOperativos', gastosOp);
    }

    // 4. Guardar Compra Maestro
    const nuevaCompra = {
        id: idCompraUnico,
        folio: folioCompraDirecta,
        proveedor: prov.nombre,
        proveedorId: prov.id,
        total: totalCompra,
        fecha: fechaFormatMX,
        fechaISO: fechaStr,
        articulos: arts,
        metodo: metodoPago,
        saldoPendiente: pagosDivididos ? _cdSumaPagos(pagosDivididos, 'tarjeta_msi') : (metodoPago !== 'contado' ? totalAPagarReal : 0),
        pagado: pagosDivididos ? _cdSumaPagos(pagosDivididos, 'contado') : (metodoPago === 'contado' ? totalAPagarReal : 0),
        totalPagado: pagosDivididos ? _cdSumaPagos(pagosDivididos, 'contado') : (metodoPago === 'contado' ? totalAPagarReal : 0),
        pago: metodoPago === 'contado' ? { monto: totalAPagarReal, metodo: metodoPago, cuenta: cuentaOrigenId, etiqueta: cuentaOrigenNombre } : null,
        saldoFavorAplicado: montoUsadoDelSaldo || 0,
        ...(pagosDivididos ? { pagos: pagosDivididos, formaPagoTexto: 'Pago dividido: ' + pagosDivididos.map(p => p.tipo === 'contado' ? `Contado ${dinero(p.monto)}` : `MSI ${p.banco} ${dinero(p.monto)}`).join(' + ') } : {})
    };
    comprasList.push(nuevaCompra);

    // 👇 5. LÓGICA DE DISTRIBUCIÓN DE DEUDA/PAGO NATIVA 👇
    
    // Extraemos todos los nombres de los productos separados por comas
    const nombresProductos = arts.map(a => a.nombre).join(', ');
    // Creamos la etiqueta perfecta para tu conciliación
    const conceptoCombinado = `Compra: ${nombresProductos} (Prov: ${prov.nombre})`;

    if (metodoPago === 'mixto') {
        const fallosDivididos = _cdAplicarPagosDivididos({ pagos: pagosDivididos, idCompraUnico, fechaStr, fechaFormatMX, conceptoCombinado, nombresProductos });
        if (fallosDivididos.length) {
            alert(`⚠️ La mercancía SÍ se registró en inventario, pero NO se pudo descontar: ${fallosDivididos.join(', ')} porque la cuenta no existe.\n\nRegistra ese egreso manualmente en Bancos.`);
        }
    } else if (metodoPago === "contado") {
        if (totalAPagarReal > 0) {
            const _egresoOkContadoMulti = window._egresarCuenta({
                monto: totalAPagarReal, cuentaId: cuentaOrigenId, etiqueta: cuentaOrigenNombre,
                concepto: conceptoCombinado, referencia: `COMPRA-${idCompraUnico}`
            });
            if (!_egresoOkContadoMulti) {
                alert(`⚠️ La mercancía SÍ se registró en inventario, pero NO se pudo descontar ${dinero(totalAPagarReal)} de "${cuentaOrigenNombre || cuentaOrigenId}" porque esa cuenta no existe.\n\nRegistra el egreso manualmente en Finanzas para que caja cuadre.`);
            }
        }
    } 
    else if (metodoPago === "credito_proveedor" || metodoPago === "consignacion") {
        if (metodoPago === "consignacion") {
            if (ingresoInmediato) { // Se remueve la restricción de totalAPagarReal para que siempre guarde la mercancía
                
                // AUDITORÍA: Si se usó un saldo a favor, lo mandamos al gestor de anticipos 
                // en lugar de abaratar el costo del producto.
                if (montoUsadoDelSaldo > 0) {
                    _registrarAnticipoConsignacionGlobal({
                        monto: montoUsadoDelSaldo,
                        cuenta: 'Saldo a Favor',
                        proveedor: prov.nombre,
                        proveedorId: prov.id,
                        fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
                        nota: `Saldo a favor aplicado como anticipo inicial en ${folioCompraDirecta}`,
                        referencia: `CONSIG-SALDO-${idCompraUnico}`,
                        origen: 'compraDirecta'
                    });
                }

                _agregarConsignacionesActivasDesdeArticulos({
                    compraId: idCompraUnico,
                    proveedor: prov.nombre,
                    proveedorId: prov.id,
                    folioOrigen: folioCompraDirecta,
                    fecha: fechaFormatMX,
                    articulos: arts,
                    cantidadCampo: 'cantidad',
                    factorCosto: 1, // FIJADO: La base de datos mantendrá siempre el 100% del costo original
                    origen: 'compraDirecta'
                });
            }
        } else {
            let cuentasProv = StorageService.get("cuentasPorPagar", []);
            cuentasProv.push({
                id: idCompraUnico + 2,
                compraId: idCompraUnico,
                proveedor: prov.nombre,
                producto: nombresProductos,
                articulos: arts,
                total: totalCompra,
                saldoPendiente: totalAPagarReal,
                metodo: metodoPago,
                formaPagoTexto: formaPagoTexto,
                fecha: fechaFormatMX,
                vencimiento: "Revisar CXP",
                esConsignacion: false,
                abonos: montoUsadoDelSaldo > 0 ? [{fecha: fechaStr+"T12:00:00.000", monto: montoUsadoDelSaldo, cuenta: "Saldo a Favor"}] : [] 
            });
            StorageService.set("cuentasPorPagar", cuentasProv);
        }
    }
    else if (metodoPago === "tarjeta_msi") {
        let cuentasBancos = StorageService.get("cuentasMSI", []);
        let tarjetasConfig = StorageService.get("tarjetasConfig", []);
        
        let infoTarjeta = (window.buscarTarjetaCreditoPorBanco ? window.buscarTarjetaCreditoPorBanco(bancoSel) : tarjetasConfig.find(t => t.banco === bancoSel)) || {};
        let diaCorte = parseInt(infoTarjeta.diaCorte) || 15;
        let diaPago = parseInt(infoTarjeta.diaLimite || infoTarjeta.diaPago || 5);

        let calendario = [];
        // Se calculan las mensualidades con el total real descontado
        let cuotaMensual = totalAPagarReal > 0 ? parseFloat((totalAPagarReal / msiMeses).toFixed(2)) : 0;
        
        let fechaPartes = fechaStr.split('-'); 
        let anioCompra = parseInt(fechaPartes[0]);
        let mesCompra = parseInt(fechaPartes[1]) - 1; 
        let diaCompra = parseInt(fechaPartes[2]);

        let brincoCorte = (diaCompra > diaCorte) ? 1 : 0;
        let brincoPago = (diaCorte > diaPago) ? 1 : 0;
        let mesPrimerPago = mesCompra + brincoCorte + brincoPago;

        for (let i = 1; i <= msiMeses; i++) {
            let fCalculada = new Date(anioCompra, mesPrimerPago + (i - 1), diaPago, 12, 0, 0);
            let yyyy = fCalculada.getFullYear();
            let mm = String(fCalculada.getMonth() + 1).padStart(2, '0');
            let dd = String(fCalculada.getDate()).padStart(2, '0');
            
            calendario.push({
                n: i,
                fecha: `${yyyy}-${mm}-${dd}`,
                monto: cuotaMensual,
                estado: "Pendiente",
                montoAbonado: 0,
                conciliado: false
            });
        }

        cuentasBancos.push({
            id: idCompraUnico + 3,
            compraId: idCompraUnico,
            banco: bancoSel,
            concepto: conceptoCombinado, // 🔥 Etiqueta combinada en lugar de "Compra Directa"
            producto: nombresProductos,
            total: totalCompra,
            meses: msiMeses,
            cuotaMensual: cuotaMensual,
            fecha: fechaFormatMX,
            fechaCompra: fechaStr,
            calendario: calendario,
            pagosRealizados: 0
        });
        StorageService.set("cuentasMSI", cuentasBancos);
    }

    if (window._requisicionesVinculadasA_CD && window._requisicionesVinculadasA_CD.length > 0) {
        let reqsTotales = StorageService.get("requisicionesCompra", []);
        window._requisicionesVinculadasA_CD.forEach(idReq => {
            let r = reqsTotales.find(x => String(x.id) === String(idReq));
            if (r) r.estatus = `Comprado`;
        });
        StorageService.set("requisicionesCompra", reqsTotales);
        window._requisicionesVinculadasA_CD = null;
    }

    StorageService.set("productos", productos);
    StorageService.set("compras", comprasList);
    StorageService.set("recepciones", recepciones);
    StorageService.set("movimientosInventario", movimientosInventario);

    document.querySelector('[data-modal="nueva-compra-directa"]')?.remove();
    const avisoGastos = articulosGasto.length > 0
        ? `\n🧾 ${articulosGasto.length} renglón(es) por ${dinero(articulosGasto.reduce((s, a) => s + a.subtotal, 0))} se registraron como Gastos de Operación (no entraron a inventario).`
        : '';
    alert(`✅ Compra Directa Registrada Exitosamente.${ingresoInmediato ? '' : '\\n⏳ La mercancía fue enviada a Recepciones Pendientes.'}${avisoGastos}${avisoActualizacion}`);

    if (typeof renderRequisiciones === 'function') renderRequisiciones();
}

// 🚀 MOTOR DE REEMBOLSO DE SALDOS A FAVOR 🚀
window.reembolsarSaldoFavor = function(idSaldo) {
    let saldos = StorageService.get("saldosFavorProveedores", []);
    const saldo = saldos.find(s => s.id === idSaldo);
    if (!saldo) return;
    const html = `
    <div data-modal="reembolso-favor" style="position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:9999;display:flex;align-items:center;justify-content:center;">
        <div style="background:white;padding:25px;border-radius:10px;width:350px;">
            <h3 style="margin-top:0;color:#065f46;">💸 Reembolso de Proveedor</h3>
            <p style="font-size:13px;color:#475569;">Proveedor: <b>${saldo.proveedorNombre}</b></p>
            <p style="font-size:13px;color:#475569;">Monto a devolver: <b style="color:#059669;font-size:16px;">${dinero(saldo.montoDisponible)}</b></p>
            <label style="display:block;margin-top:15px;margin-bottom:5px;font-size:12px;font-weight:bold;">¿A qué cuenta ingresará el dinero?</label>
            ${_buildSelectorCuentas('cuentaReembolso', false)}
            <div style="display:flex;gap:10px;margin-top:20px;">
                <button onclick="ejecutarReembolsoFavor(${saldo.id})" style="flex:1;background:#059669;color:white;border:none;padding:10px;border-radius:5px;cursor:pointer;font-weight:bold;">✅ Confirmar</button>
                <button onclick="document.querySelector('[data-modal=reembolso-favor]').remove()" style="flex:1;background:#64748b;color:white;border:none;padding:10px;border-radius:5px;cursor:pointer;">✕ Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
};

window.ejecutarReembolsoFavor = function(idSaldo) {
    let saldos = StorageService.get("saldosFavorProveedores", []);
    const idx = saldos.findIndex(s => s.id === idSaldo);
    if (idx === -1) return;
    const saldo = saldos[idx];
    const select = document.getElementById('cuentaReembolso');
    
    // El dinero entra a tu caja o banco — confirmamos ANTES de agotar el saldo.
    const _ingresoOkReembolso = window._ingresarCuenta({
        monto: saldo.montoDisponible,
        cuentaId: select.value,
        etiqueta: select.options[select.selectedIndex].text,
        concepto: `Reembolso de saldo a favor - ${saldo.proveedorNombre}`,
        referencia: `REEMBOLSO-${saldo.id}`,
        fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString()
    });
    if (!_ingresoOkReembolso) {
        alert(`No se pudo registrar el ingreso a caja para "${select.options[select.selectedIndex]?.text || select.value}".\n\nEl saldo a favor del proveedor NO se modificó. Verifica que esa cuenta exista.`);
        return;
    }

    const montoRegresado = saldo.montoDisponible;
    saldo.montoDisponible = 0; // Se agota el saldo
    StorageService.set("saldosFavorProveedores", saldos);
    document.querySelector('[data-modal=reembolso-favor]').remove();
    alert(`✅ Reembolso completado. Se ingresaron ${dinero(montoRegresado)} a ${select.options[select.selectedIndex].text}.`);
    if (typeof renderCuentasPorPagar === 'function') renderCuentasPorPagar();
};

function renderCuentasPorPagar() {
    const contenedor = document.getElementById("listaCuentasPorPagar");
    if (!contenedor) return;

    // Bloque para mostrar Saldos a Favor al inicio de CXP
    const saldosFavor = StorageService.get("saldosFavorProveedores", []).filter(s => s.montoDisponible > 0);
    let htmlSaldos = "";
    if (saldosFavor.length > 0) {
        htmlSaldos = `<div style="background:#ecfdf5; border:1px solid #10b981; padding:15px; border-radius:10px; margin-bottom:20px;">
            <h4 style="margin:0 0 10px; color:#065f46;">💰 SALDOS A FAVOR DISPONIBLES</h4>
            <table style="width:100%; font-size:13px;">
                ${saldosFavor.map(s => `<tr>
                    <td style="padding:5px 0;"><b>${s.proveedorNombre}</b></td>
                    <td style="padding:5px 0;">Ref: ${s.referencia}</td>
                    <td style="text-align:right; color:#059669; font-weight:bold; padding:5px 10px;">${dinero(s.montoDisponible)}</td>
                    <td style="text-align:right; width:110px; padding:5px 0;">
                        <button onclick="reembolsarSaldoFavor(${s.id})" style="background:#059669; color:white; border:none; padding:6px 12px; border-radius:6px; cursor:pointer; font-weight:bold; font-size:11px; box-shadow:0 2px 4px rgba(0,0,0,0.1);">💸 Reembolsar</button>
                    </td>
                </tr>`).join('')}
            </table>
        </div>`;
    }

    let cuentas = StorageService.get("cuentasPorPagar", []) || [];
    // Mapa de saldo a favor disponible por proveedor (por id o por nombre),
    // para decidir si mostramos el botón "Aplicar saldo a favor" en cada CxP.
    const saldosFavorPorProveedor = new Map();
    StorageService.get("saldosFavorProveedores", []).forEach(s => {
        const disponible = Number(s.montoDisponible || 0);
        if (disponible <= 0) return;
        const claves = [String(s.proveedorId || ''), String(s.proveedorNombre || '').trim().toLowerCase()].filter(Boolean);
        claves.forEach(k => saldosFavorPorProveedor.set(k, (saldosFavorPorProveedor.get(k) || 0) + disponible));
    });
    const _saldoFavorDisponibleProveedor = (c) => {
        const porId = c.proveedorId ? saldosFavorPorProveedor.get(String(c.proveedorId)) : 0;
        const porNombre = saldosFavorPorProveedor.get(String(c.proveedor || '').trim().toLowerCase());
        return Math.max(porId || 0, porNombre || 0);
    };
    const comprasList = StorageService.get("compras", []);
    const ordenesList = StorageService.get("ordenesCompra", []);
    let huboCambios = false;
    cuentas.forEach(c => {
        const compraOriginal = comprasList.find(x => String(x.id) === String(c.compraId || c.id)) || 
                               ordenesList.find(o => String(o.id) === String(c.compraId || c.id));
        const subtotalReal = parseFloat(c.total) || 0;
        let abonos = Array.isArray(c.abonos) ? [...c.abonos] : [];
        if (compraOriginal && Array.isArray(compraOriginal.pagos) && !c.noRescatarPagosOC) {
            compraOriginal.pagos.forEach(p => {
                if (!abonos.some(a => a.fecha === p.fecha && Math.abs((parseFloat(a.monto)||0)-(parseFloat(p.monto)||0)) < 0.01))
                    abonos.push(p);
            });
        }
        const totalAbonado = abonos.reduce((s, a) => s + (parseFloat(a.monto) || 0), 0);
        let anticipoExtra = 0;
        if (compraOriginal && parseFloat(compraOriginal.anticipo_pagado) > 0.01 && !c.noRescatarPagosOC) {
            const ap = parseFloat(compraOriginal.anticipo_pagado);
            const pagosOC = Array.isArray(compraOriginal.pagos) ? compraOriginal.pagos : [];
            const pagosYaEnAbonos = pagosOC.length > 0 && pagosOC.every(p =>
                abonos.some(a => a.fecha === p.fecha && Math.abs((parseFloat(a.monto)||0)-(parseFloat(p.monto)||0)) < 0.01)
            );
            if (!pagosYaEnAbonos) anticipoExtra = ap;
        }
        const saldoCorrecto = Math.max(0, subtotalReal - totalAbonado - anticipoExtra);
        if (Math.abs((parseFloat(c.saldoPendiente) || 0) - saldoCorrecto) > 0.01) {
            c.saldoPendiente = saldoCorrecto;
            c.saldo = saldoCorrecto;
            c.abonos = abonos;
            huboCambios = true;
        }
        if (saldoCorrecto <= 0.01 && !_consigCxpLiquidada(c)) {
            c.saldoPendiente = 0;
            c.saldo = 0;
            c.estatus = "Liquidado";
            c.estado = "Liquidado";
            c.liquidado = true;
            c.pagado = true;
            huboCambios = true;
        }
    });
    if (huboCambios) StorageService.set("cuentasPorPagar", cuentas);
    // ────────────────────────────────────────────────────────────────

    // Filtro blindado contra valores vacíos
    let deudas = cuentas.filter(c => parseFloat(c.saldoPendiente || 0) > 0);

    if (deudas.length === 0) {
        contenedor.innerHTML = htmlSaldos + "<p style='text-align:center; padding:20px; color:#10b981; font-weight:bold;'>✅ ¡No tienes deudas pendientes con proveedores!</p>";
        return;
    }

    let html = `
        <table class="tabla-admin">
            <thead>
                <tr>
                    <th>Fecha / Proveedor</th>
                    <th>Método</th>
                    <th>Total</th>
                    <th>Saldo Pendiente</th>
                    <th>Acción</th>
                </tr>
            </thead>
            <tbody>`;

    deudas.forEach(c => {
        // Formateo de fecha por si viene cruda
        const fechaVenta = c.fecha ? window.formatearFechaCortaMX(c.fecha) : '-';

        html += `
            <tr>
                <td>
                    ${fechaVenta}<br>
                    <strong style="cursor:pointer; color:#2980b9; text-decoration:underline;" onclick="verDetalleCompra('${c.id}')">${c.proveedor || 'General'}</strong>
                </td>
                <td><small>${c.metodo === 'mixto' ? (c.formaPagoTexto || 'Pago dividido') : (c.metodo || c.formaPagoTexto || '-')}</small></td>
                <td>${dinero(c.total)}</td>
                <td style="color:red; font-weight:bold;">${dinero(c.saldoPendiente)}</td>
                <td>
                    ${c.origenConsignacion || String(c.folioOrigen).startsWith('RCON-')
                        ? `<button onclick="abrirModalPagoConsignacion('${c.id}')" style="background:#be123c; color:white; border:none; padding:8px 12px; border-radius:5px; cursor:pointer; font-weight:bold;">💸 Pagar Venta</button>`
                        : `<button onclick="registrarAbonoProveedor('${c.id}')" style="background:#2c3e50; color:white; border:none; padding:8px 12px; border-radius:5px; cursor:pointer; font-weight:bold;">💵 Abonar</button>`
                    }
                    ${_saldoFavorDisponibleProveedor(c) > 0 ? `<button onclick="aplicarSaldoFavorACxp('${c.id}')" style="background:#059669; color:white; border:none; padding:8px 12px; border-radius:5px; cursor:pointer; font-weight:bold; margin-top:6px; display:block;" title="Saldo a favor disponible: ${dinero(_saldoFavorDisponibleProveedor(c))}">🔁 Aplicar saldo a favor</button>` : ''}
                </td>
            </tr>`;
    });

    contenedor.innerHTML = htmlSaldos + html + "</tbody></table>";
}

window.abrirModalAbonoOC = function(idOC) {
    const ordenes = StorageService.get("ordenesCompra", []);
    const fechaHoy = _comprasHoyInput();
    const oc = ordenes.find(o => o.id === idOC);
    if (!oc) return;

    const anticipoPrevio = oc.anticipo_pagado || 0;
    const saldoPendiente = oc.saldoPendiente !== undefined ? oc.saldoPendiente : Math.max(0, oc.total - anticipoPrevio);

    const html = `
    <div data-modal="abono-oc" style="position:fixed; inset:0; background:rgba(0,0,0,0.7); z-index:10000; display:flex; align-items:center; justify-content:center;">
        <div style="background:white; padding:25px; border-radius:12px; width:400px; box-shadow:0 10px 25px rgba(0,0,0,0.2);">
            <h3 style="margin-top:0; color:#1e40af;">💰 Abonar a OC: ${oc.folio}</h3>
            <p style="color:#6b7280; font-size:14px; margin-bottom: 15px;">Saldo pendiente: <b style="color:#dc2626;">${dinero(saldoPendiente)}</b></p>
            
            <div style="margin-bottom:15px;">
                <label style="display:block;font-size:12px;font-weight:bold;margin-bottom:5px;color:#334155;">Fecha del Pago:</label>
                <input type="date" id="fechaAbonoOC" value="${fechaHoy}" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;font-family:sans-serif;">
             </div>

            <div style="margin-bottom:15px;">
                <label style="display:block; font-size:12px; font-weight:bold; margin-bottom:4px;">MONTO DEL ABONO</label>
                <input type="number" id="montoAbonoOC" max="${saldoPendiente}" placeholder="Ej: 500" style="width:100%; padding:10px; border:1px solid #d1d5db; border-radius:6px; font-size:16px;">
            </div>
            
            <div style="margin-bottom:20px;">
                <label style="display:block; font-size:12px; font-weight:bold; margin-bottom:4px;">PAGAR DESDE (DÉBITO O EFECTIVO)</label>
                ${_buildSelectorCuentas('cuentaAbonoOC', false)}
            </div>

            <div style="display:flex; gap:10px;">
                <button onclick="confirmarAbonoOC(${oc.id})" style="flex:2; padding:12px; background:#059669; color:white; border:none; border-radius:6px; font-weight:bold; cursor:pointer;">Registrar Pago</button>
                <button onclick="document.querySelector('[data-modal=abono-oc]').remove()" style="flex:1; padding:12px; background:#6b7280; color:white; border:none; border-radius:6px; cursor:pointer;">Cancelar</button>
            </div>
        </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', html);
};

window.confirmarAbonoOC = function(idOC) {
    const ordenes = StorageService.get("ordenesCompra", []);
    const idx = ordenes.findIndex(o => o.id === idOC);
    if (idx === -1) return;

    // 👇 LEEMOS EL CALENDARIO 👇
    const fechaInput = document.getElementById("fechaAbonoOC").value;
    if (!fechaInput) return alert("❌ Error de Auditoría: Debes especificar la fecha del pago.");
    const fechaPagoFinal = `${fechaInput}T12:00:00.000`;

    const monto = parseFloat(document.getElementById('montoAbonoOC').value) || 0;
    const selectCuenta = document.getElementById('cuentaAbonoOC');
    const cuentaId = selectCuenta.value;
    const cuentaNombre = selectCuenta.options[selectCuenta.selectedIndex].text;

    const anticipoPrevio = ordenes[idx].anticipo_pagado || 0;
    const saldoPendiente = ordenes[idx].saldoPendiente !== undefined ? ordenes[idx].saldoPendiente : Math.max(0, ordenes[idx].total - anticipoPrevio);

    if (monto <= 0 || monto > saldoPendiente) return alert("⚠️ Monto inválido. Verifica el saldo pendiente.");

    // 1. Registrar el egreso en el flujo de caja — confirmamos éxito primero.
    const _opIdAbonoOC = `ABONO-OC-${ordenes[idx].id}-${Date.now()}`;
    const _egresoOkAbonoOC = window._egresarCuenta({
        monto: monto,
        cuentaId: cuentaId,
        etiqueta: cuentaNombre,
        concepto: `Abono a Orden de Compra ${ordenes[idx].folio}`,
        referencia: ordenes[idx].folio,
        idOperacion: _opIdAbonoOC,
        fecha: fechaPagoFinal // <-- SE INYECTA AQUÍ
    });
    if (!_egresoOkAbonoOC) {
        alert(`No se pudo registrar el egreso de caja para "${cuentaNombre || cuentaId}".\n\nEl abono NO se aplicó a la orden de compra. Verifica que esa cuenta exista.`);
        return;
    }

    if (ordenes[idx].esConsignacion || ordenes[idx].condicionesComerciales?.metodoPago === 'consignacion') {
        const folioOrigen = ordenes[idx].folio;
        const folioKey = _consigFolioKeyFromParts(_consigProveedorKey({
            proveedor: ordenes[idx].proveedorNombre,
            proveedorId: ordenes[idx].proveedorId || null
        }), folioOrigen);
        _registrarAnticipoConsignacionGlobal({
            monto,
            cuentaId,
            cuenta: cuentaNombre,
            proveedor: ordenes[idx].proveedorNombre,
            proveedorId: ordenes[idx].proveedorId || null,
            fecha: fechaPagoFinal,
            nota: `Abono registrado desde orden de compra ${folioOrigen}`,
            referencia: `ABONO-OC-${ordenes[idx].id}-${fechaPagoFinal}-${monto}`,
            origen: 'abonoOC',
            folioKey,
            folioOrigen
        });
    }

    // 2. Actualizar la OC
    ordenes[idx].pagos = ordenes[idx].pagos || [];
    ordenes[idx].pagos.push({ fecha: fechaPagoFinal, monto: monto, cuenta: cuentaNombre, referencia: _opIdAbonoOC, idOperacion: _opIdAbonoOC });
    ordenes[idx].saldoPendiente = saldoPendiente - monto;
    ordenes[idx].anticipo_pagado = anticipoPrevio + monto; 

    StorageService.set("ordenesCompra", ordenes);
    document.querySelector('[data-modal=abono-oc]').remove();
    alert("✅ Abono registrado exitosamente y retirado de la cuenta " + cuentaNombre);
    if(window.renderListaOrdenesCompra) renderListaOrdenesCompra();
};
window.abrirNuevaCompraDirectaBlanco = function() {
    // 1. Limpiamos la memoria para que sea una compra completamente nueva y vacía
    window._articulosCompraDirecta = [];
    window._requisicionesVinculadasA_CD = [];
    
    // 2. Llamamos al súper modal multi-artículo
    if (typeof abrirModalCompraDirectaMulti === 'function') {
        abrirModalCompraDirectaMulti();
    } else {
        alert("⚠️ El módulo de compra múltiple no está cargado.");
    }
};

window.confirmarEliminarOC = function(id) {
    const lista = _getOrdenesCompra();
    const oc = lista.find(x => x.id === id);
    if (!oc) return;

    // Calculamos cuánto se ha pagado ya
    const pagado = (oc.pagos || []).reduce((s, p) => s + (p.monto || 0), 0);
    
    let mensaje = `¿Estás seguro de eliminar la Orden de Compra ${oc.folio}?\n\n`;
    
    if (pagado > 0) {
        mensaje += `⚠️ AVISO: Esta orden tiene abonos por ${dinero(pagado)}. Al eliminarla, el dinero se guardará como 'SALDO A FAVOR' para el proveedor ${oc.proveedorNombre} y podrás usarlo en futuras compras.\n\n`;
    }
    
    mensaje += "Las requisiciones vinculadas volverán a estar 'Pendientes'.\n\n¿Deseas continuar?";

    if (confirm(mensaje)) {
        ejecutarEliminacionOC(id, pagado);
    }
};

function ejecutarEliminacionOC(id, montoAFavor) {
    let lista = _getOrdenesCompra();
    const idx = lista.findIndex(x => x.id === id);
    if (idx === -1) return;

    const oc = lista[idx];

    // 1. Si hubo pagos, generamos el Saldo a Favor
    if (montoAFavor > 0) {
        let saldos = StorageService.get("saldosFavorProveedores", []);
        saldos.push({
            id: Date.now(),
            proveedorId: oc.proveedorId,
            proveedorNombre: oc.proveedorNombre,
            montoOriginal: montoAFavor,
            montoDisponible: montoAFavor,
            fecha: window.obtenerHoyInputMX(),
            referencia: `Cancelación ${oc.folio}`
        });
        StorageService.set("saldosFavorProveedores", saldos);
    }

    // 2. "Revivir" Requisiciones (Buscamos las que digan "En OC (FOLIO)")
    let reqsTotales = StorageService.get("requisicionesCompra", []);
    reqsTotales.forEach(r => {
        if (r.estatus === `En OC (${oc.folio})`) {
            r.estatus = "Pendiente";
        }
    });
    StorageService.set("requisicionesCompra", reqsTotales);

    // 3. Cambiamos el estado de la OC a "Eliminada" para que desaparezca de la lista activa
    lista[idx].estado = 'Eliminada';
    StorageService.set('ordenesCompra', lista);

    alert(`✅ OC ${oc.folio} eliminada. Las requisiciones han sido reactivadas.`);
    if (typeof renderListaOrdenesCompra === 'function') renderListaOrdenesCompra();
    if (typeof renderRequisiciones === 'function') renderRequisiciones();
}

// ============================================================
// AÑADIR REQUISICIONES A UNA OC EXISTENTE
// ============================================================
window.abrirModalAgregarA_OC_Existente = function() {
    const seleccionados = Array.from(document.querySelectorAll('.chk-req:checked')).map(cb => cb.value);
    if (seleccionados.length === 0) return alert("⚠️ Selecciona al menos una requisición de la lista.");

    // Buscar OC's que aún se puedan editar
    const ocs = _getOrdenesCompra().filter(oc => oc.estado === 'Borrador' || oc.estado === 'Enviada');
    if (ocs.length === 0) return alert("⚠️ No tienes Órdenes de Compra abiertas (Borrador o Enviadas). Crea una nueva primero.");

    let opciones = ocs.slice().reverse().map(oc => 
        `<option value="${oc.id}">${oc.folio} — ${oc.proveedorNombre} (Total actual: ${dinero(oc.total)})</option>`
    ).join('');

    const modalHTML = `
    <div data-modal="agregar-req-oc" style="position:fixed; inset:0; background:rgba(15,23,42,0.7); z-index:10000; display:flex; justify-content:center; align-items:center; backdrop-filter:blur(3px);">
        <div style="background:white; padding:30px; border-radius:12px; width:90%; max-width:450px; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.2);">
            <h3 style="margin-top:0; color:#b45309; display:flex; align-items:center; gap:8px;">📥 Añadir a OC Existente</h3>
            <p style="font-size:13px; color:#64748b; margin-bottom:20px;">Se insertarán los ${seleccionados.length} artículos seleccionados dentro de la Orden de Compra que elijas, recalculando su total automáticamente.</p>
            
            <label style="font-weight:bold; font-size:12px; color:#374151; display:block; margin-bottom:6px;">SELECCIONA LA ORDEN DE DESTINO</label>
            <select id="selectReqOcDestino" style="width:100%; padding:12px; border:2px solid #fcd34d; border-radius:8px; margin-bottom:25px; font-size:14px; font-weight:bold; color:#92400e; background:#fffbeb;">
                ${opciones}
            </select>

            <div style="display:flex; gap:10px;">
                <button onclick="confirmarAgregarA_OC_Existente()" style="flex:2; padding:14px; background:#d97706; color:white; border:none; border-radius:8px; font-weight:bold; cursor:pointer; font-size:15px; box-shadow:0 4px 6px rgba(217, 119, 6, 0.3);">✅ Añadir Artículos</button>
                <button onclick="document.querySelector('[data-modal=\\'agregar-req-oc\\']').remove()" style="flex:1; padding:14px; background:#e2e8f0; color:#475569; border:none; border-radius:8px; font-weight:bold; cursor:pointer;">✕ Cancelar</button>
            </div>
        </div>
    </div>`;
    
    document.body.insertAdjacentHTML('beforeend', modalHTML);
    window._reqsTempParaOC = seleccionados; // Memoria temporal
};

window.confirmarAgregarA_OC_Existente = function() {
    const ocId = parseInt(document.getElementById('selectReqOcDestino').value);
    const reqIds = window._reqsTempParaOC || [];
    if (!ocId || reqIds.length === 0) return;

    let ocs = _getOrdenesCompra();
    let idxOC = ocs.findIndex(o => o.id === ocId);
    if (idxOC === -1) return alert("❌ Error: OC no encontrada.");
    let oc = ocs[idxOC];

    let reqsTotales = StorageService.get("requisicionesCompra", []);
    let prods = StorageService.get("productos", []);
    let agregados = 0;

    reqIds.forEach(idReq => {
        let req = reqsTotales.find(r => String(r.id) === String(idReq));
        if (req && req.estatus === "Pendiente") {
            const prod = prods.find(p => String(p.id) === String(req.productoId) && _comprasProductoActivo(p));
            if (!prod) return;
            const costoUnitario = prod ? parseFloat(prod.costo) : 0;
            const cant = parseInt(req.cantidad) || 1;
            const caracteristicas = req.folioVenta ? `Req. Venta: ${req.folioVenta}` : "Req. Venta: S/F";

            // 1. Buscamos si ya existe el producto con esas características en la OC para sumar cantidad
            let idxArt = oc.articulos.findIndex(a => String(a.productoId) === String(req.productoId) && a.caracteristicas === caracteristicas);
            
            if (idxArt !== -1) {
                oc.articulos[idxArt].cantidad = (parseInt(oc.articulos[idxArt].cantidad) || 0) + cant;
                oc.articulos[idxArt].costo = parseFloat(oc.articulos[idxArt].costo) || 0;
                oc.articulos[idxArt].subtotal = oc.articulos[idxArt].cantidad * oc.articulos[idxArt].costo;
            } else {
                // Si no, lo agregamos como fila nueva (100% SANITIZADA)
                oc.articulos.push({
                    productoId: req.productoId || null,
                    nombre: req.producto || "Mercancía sin nombre",
                    costo: costoUnitario || 0,
                    cantidad: cant || 1,
                    subtotal: (cant * costoUnitario) || 0,
                    caracteristicas: caracteristicas,
                    yaEnInventario: false // 🔥 Evita el undefined que reventaba Firebase
                });
            }

            // 2. Marcamos la requisición como amarrada a esta OC
            req.estatus = `En OC (${oc.folio})`;
            agregados++;
        }
    });

    // 3. Recalcular la matemática de la Orden de Compra
    oc.total = oc.articulos.reduce((s, a) => s + (parseFloat(a.subtotal) || 0), 0) || 0;
    const anticipoPrevio = parseFloat(oc.anticipo_pagado) || 0;
    oc.saldoPendiente = Math.max(0, oc.total - anticipoPrevio) || 0;

    // 🧹 4. LIMPIEZA EXTREMA PARA FIREBASE: Destruir cualquier undefined residual
    Object.keys(oc).forEach(k => (oc[k] === undefined) && delete oc[k]);
    oc.articulos.forEach(art => {
        Object.keys(art).forEach(k => (art[k] === undefined) && delete art[k]);
    });

    // 5. Guardar cambios en las bases de datos
    StorageService.set('ordenesCompra', ocs);
    StorageService.set('requisicionesCompra', reqsTotales);
    
    document.querySelector('[data-modal="agregar-req-oc"]').remove();
    window._reqsTempParaOC = null;
    
    alert(`✅ ¡Éxito! Se añadieron ${agregados} producto(s) a la OC ${oc.folio}.\nEl nuevo total de la orden es ${dinero(oc.total)}`);
    
    // Refrescar vistas
    renderRequisiciones();
    if(typeof renderListaOrdenesCompra === 'function') renderListaOrdenesCompra();
};
// --- MARCAR REQUISICIONES SELECCIONADAS COMO YA EN INVENTARIO ---
window.marcarRequisicionesResueltasMasivo = function() {
    const seleccionados = Array.from(document.querySelectorAll('.chk-req:checked')).map(cb => cb.value);
    if (seleccionados.length === 0) return alert("⚠️ Selecciona al menos una requisición de la lista.");

    if (!confirm(`¿Confirmas que ya tienes en físico los ${seleccionados.length} producto(s) seleccionado(s)?\n\nEsto los quitará permanentemente de la lista de pendientes por comprar.`)) return;

    let reqs = StorageService.get("requisicionesCompra", []);
    let actualizados = 0;

    seleccionados.forEach(idReq => {
        const idx = reqs.findIndex(r => String(r.id) === String(idReq));
        if (idx !== -1) {
            reqs[idx].estatus = "Ya en Inventario";
            actualizados++;
        }
    });

    if (actualizados > 0) {
        StorageService.set("requisicionesCompra", reqs);
        if (typeof renderRequisiciones === 'function') renderRequisiciones();
        // Opcional: mostrar un mini aviso de éxito
        console.log(`✅ Se limpiaron ${actualizados} requisiciones.`);
    }
};

// ============================================================
// MÓDULO DE CONSIGNACIONES (CÓDIGO LIMPIO Y UNIFICADO)
// ============================================================

function _consigUiState() {
    window._consigUiState = window._consigUiState || { proveedorKey: '', folioKey: '', vistaHistorial: false };
    return window._consigUiState;
}

// ===== Archivado manual de folios concluidos (Historial) =====
function _consigConcluidasMap() {
    return StorageService.get('consignacionesConcluidas', {}) || {};
}

window.marcarConsignacionConcluida = function(folioKey) {
    if (!_comprasRequireAdmin('Marcar consignación como concluida')) return;
    if (!folioKey) return;
    if (!confirm('¿Marcar este folio como concluido?\n\nSe moverá al Historial y dejará de aparecer en el control principal. Podrás reabrirlo desde el Historial cuando quieras.')) return;
    const mapa = _consigConcluidasMap();
    mapa[folioKey] = { fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString() };
    StorageService.set('consignacionesConcluidas', mapa);
    window.AuditService?.log?.({
        accion: 'CONSIGNACION_CONCLUIDA',
        modulo: 'Consignaciones',
        entidad: 'folio',
        entidadId: folioKey,
        detalle: 'Folio de consignación marcado como concluido manualmente y movido a Historial.'
    });
    const s = _consigUiState();
    s.folioKey = '';
    abrirGestorConsignaciones();
};

window.reabrirConsignacion = function(folioKey) {
    if (!_comprasRequireAdmin('Reabrir consignación')) return;
    if (!folioKey) return;
    const mapa = _consigConcluidasMap();
    delete mapa[folioKey];
    StorageService.set('consignacionesConcluidas', mapa);
    window.AuditService?.log?.({
        accion: 'CONSIGNACION_REABIERTA',
        modulo: 'Consignaciones',
        entidad: 'folio',
        entidadId: folioKey,
        detalle: 'Folio de consignación reabierto desde el Historial.'
    });
    const s = _consigUiState();
    s.vistaHistorial = false;
    s.folioKey = folioKey;
    abrirGestorConsignaciones();
};

window.toggleHistorialConsignaciones = function() {
    const s = _consigUiState();
    s.vistaHistorial = !s.vistaHistorial;
    s.proveedorKey = '';
    s.folioKey = '';
    abrirGestorConsignaciones();
};

function _consigAnticipoLectura(alcance = {}) {
    const entregado = Number(alcance.anticiposTotal || 0);
    const aplicado = Number(alcance.anticiposAplicados || 0);
    const aplicadoDesdeGlobal = Math.max(0, aplicado - entregado);
    const disponibleDirecto = Math.max(0, entregado - aplicado);
    const propio = Number(alcance.liquidadoPropioConAnticipo || 0);
    const lineaGlobal = (aplicadoDesdeGlobal > 0.01
        ? `<br><small style="color:#7c3aed;">Desde anticipo global: ${dinero(aplicadoDesdeGlobal)}</small>`
        : '') + (propio > 0.01
        ? `<br><small style="color:#0f766e;">Incluye ${dinero(propio)} de piezas liquidadas como propias</small>`
        : '');
    return { entregado, aplicado, aplicadoDesdeGlobal, disponibleDirecto, lineaGlobal };
}

function _consigResumenKPIs({ compraOriginal = 0, montoDevuelto = 0, pagadoPorVentas = 0, anticiposTotal = 0, anticiposAplicados = 0, saldoNeto = 0, liquidadoPropioConAnticipo = 0 }) {
    const anticipo = _consigAnticipoLectura({ anticiposTotal, anticiposAplicados, liquidadoPropioConAnticipo });
    
    // Cálculos reales para los indicadores
    const valorMercanciaActual = Math.max(0, compraOriginal - montoDevuelto - pagadoPorVentas);
    const saldoAFavorReal = Math.max(0, anticiposTotal - valorMercanciaActual);

    // Etiqueta dinámica de Saldo a Favor si aplica
    let htmlSaldoAFavor = '';
    if (saldoAFavorReal > 0.01) {
        htmlSaldoAFavor = `<div style="margin-top:6px; background:#dcfce7; color:#166534; padding:4px 8px; border-radius:4px; font-size:11px; font-weight:bold; border: 1px solid #22c55e;">A favor: ${dinero(saldoAFavorReal)}</div>`;
    }

    return `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:14px;">
            <div style="background:#eff6ff;border:1px solid #bfdbfe;padding:14px;border-radius:8px;">
                <small style="color:#64748b;font-weight:bold;">Compra original (Histórico)</small><br>
                <strong style="font-size:18px;color:#1d4ed8;">${dinero(compraOriginal)}</strong>
            </div>
            
            ${montoDevuelto > 0 ? `
            <div style="background:#fff7ed;border:1px solid #fed7aa;padding:14px;border-radius:8px;">
                <small style="color:#9a3412;font-weight:bold;">Devoluciones</small><br>
                <strong style="font-size:18px;color:#ea580c;">-${dinero(montoDevuelto)}</strong><br>
                <small style="color:#64748b; font-weight:bold;">Valor actual: ${dinero(Math.max(0, compraOriginal - montoDevuelto))}</small>
            </div>` : ''}
            
            <div style="background:#f0fdf4;border:1px solid #bbf7d0;padding:14px;border-radius:8px;">
                <small style="color:#64748b;font-weight:bold;">Pagado por ventas</small><br>
                <strong style="font-size:18px;color:#15803d;">${dinero(pagadoPorVentas)}</strong>
            </div>
            
            <div style="background:#eef2ff;border:1px solid #c7d2fe;padding:14px;border-radius:8px;">
                <small style="color:#64748b;font-weight:bold;">Anticipo entregado</small><br>
                <strong style="font-size:18px;color:#4338ca;">${dinero(anticipo.entregado)}</strong>
                ${htmlSaldoAFavor}
            </div>
            
            <div style="background:#ecfeff;border:1px solid #a5f3fc;padding:14px;border-radius:8px;">
                <small style="color:#64748b;font-weight:bold;">Anticipo aplicado</small><br>
                <strong style="font-size:18px;color:#0e7490;">${dinero(anticipo.aplicado)}</strong><br>
                <small style="color:#64748b;">Disp. directo ${dinero(anticipo.disponibleDirecto)}</small>${anticipo.lineaGlobal}
            </div>
            
            <div style="background:#fff1f2;border:1px solid #fecdd3;padding:14px;border-radius:8px;">
                <small style="color:#64748b;font-weight:bold;">Saldo neto deudor</small><br>
                <strong style="font-size:18px;color:#be123c;">${dinero(saldoNeto)}</strong>
            </div>
        </div>`;
}

function _consigNormTexto(valor) {
    return String(valor || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function _consigFechaOrdenDoc(valor) {
    const raw = String(valor || '').trim();
    if (!raw) return 0;
    // 🛡️ CORREGIDO: antes probaba `new Date(raw)` primero, y para fechas
    // como "05/03/2025" JS la interpreta en formato US (mes/día) sin
    // lanzar error -- así que una fecha MX válida se leía invertida en
    // silencio (5 de marzo se volvía 3 de mayo) y nunca llegaba a caer en
    // el parseo correcto de abajo. window.parseFechaMX es el parser MX
    // real que usa el resto del sistema; se prueba primero.
    if (window.parseFechaMX) {
        const p = window.parseFechaMX(raw);
        if (p instanceof Date && !isNaN(p.getTime())) return p.getTime();
    }
    const directo = new Date(raw).getTime();
    if (!Number.isNaN(directo)) return directo;
    const limpio = _consigNormTexto(raw).replace(/\b(lun|mar|mie|jue|vie|sab|dom)\b/g, '').trim();
    const meses = { ene:0, enero:0, feb:1, febrero:1, mar:2, marzo:2, abr:3, abril:3, may:4, mayo:4, jun:5, junio:5, jul:6, julio:6, ago:7, agosto:7, sep:8, sept:8, septiembre:8, oct:9, octubre:9, nov:10, noviembre:10, dic:11, diciembre:11 };
    const m = limpio.match(/(\d{1,2})\s+de\s+([a-z]+)\s+(\d{4})/);
    if (m && meses[m[2]] !== undefined) return new Date(Number(m[3]), meses[m[2]], Number(m[1])).getTime();
    const normal = _comprasFechaVista(raw, raw);
    const vist = new Date(normal).getTime();
    return Number.isNaN(vist) ? 0 : vist;
}

function _consigValorPublico(valor) {
    const txt = String(valor || '').trim();
    return (!txt || _consigNormTexto(txt) === 'general') ? '' : txt;
}

function _consigVentaFolio(v = {}) {
    return String(v.folio || v.folioVenta || v.datosVenta?.folio || v.ticket || '').trim();
}

function _consigVentaFecha(v = {}) {
    return v.fechaVenta || v.fechaIso || v.fecha || v.datosVenta?.fechaVenta || v.datosVenta?.fecha || '';
}

function _consigVentaItems(v = {}) {
    const items = v.articulos || v.items || v.productos || v.datosVenta?.articulos || [];
    return _comprasAsegurarArray(items);
}

function _consigItemProductoId(item = {}) {
    return String(item.productoId || item.idProducto || item.product_id || item.id || '').trim();
}

function _consigItemNombre(item = {}) {
    return String(item.nombre || item.productoNombre || item.producto || item.descripcion || '').trim();
}

function _consigItemColor(item = {}) {
    return String(item.colorElegido || item.color || item.variante || '').trim();
}

function _consigItemCantidad(item = {}) {
    return Number(item.cantidad || item.qty || item.piezas || 1) || 1;
}

function _consigVentaCancelada(v = {}) {
    const estado = _consigNormTexto(`${v.estado || ''} ${v.estatus || ''} ${v.status || ''}`);
    return estado.includes('cancelad') || estado.includes('anulad');
}

function _consigFoliosYaReportados(consignaciones = []) {
    const set = new Set();
    const agregar = folio => {
        const limpio = String(folio || '').trim().toUpperCase();
        if (limpio) set.add(limpio);
    };
    consignaciones.forEach(c => {
        _comprasAsegurarArray(c.ventasReportadas).forEach(vr => {
            agregar(vr.folioVentaPOS); agregar(vr.folioVentaOrigen); agregar(vr.folioVentaAsociada); agregar(vr.folioVenta); agregar(vr.folio);
        });
    });
    _comprasAsegurarArray(StorageService.get("cuentasPorPagar", [])).forEach(cxp => {
        if (!cxp?.origenConsignacion) return;
        agregar(cxp.folioVentaAsociada); agregar(cxp.folioVentaOrigen); agregar(cxp.folioVenta); agregar(cxp.folio);
    });
    return set;
}

function _consigCxpLiquidada(cxp = {}) {
    const saldo = Number(cxp.saldoPendiente ?? cxp.saldo ?? 0) || 0;
    const estado = _consigNormTexto(`${cxp.estado || ''} ${cxp.estatus || ''}`);
    return saldo <= 0.01 || cxp.pagado === true || cxp.liquidado === true || estado.includes('liquidad') || estado.includes('pagad');
}

function _consigCxpsPendientesPorConsignacion(consignacionId) {
    const consId = String(consignacionId || '').trim();
    if (!consId) return [];
    return _comprasAsegurarArray(StorageService.get("cuentasPorPagar", []))
        .filter(cx => cx?.origenConsignacion && String(cx.consignacionId || '') === consId && !_consigCxpLiquidada(cx));
}

function _consigSaldoCxps(cxps = []) {
    return _comprasAsegurarArray(cxps).reduce((s, cxp) => s + (Number(cxp.saldoPendiente ?? cxp.saldo ?? 0) || 0), 0);
}

function _consigPiezasCxp(cxp = {}) {
    const articulos = _comprasAsegurarArray(cxp.articulos || []);
    const piezas = articulos.reduce((s, a) => s + (Number(a.cantidad || a.piezas || a.qty || 0) || 0), 0);
    return piezas || 1;
}

function _consigPiezasCxps(cxps = []) {
    return _comprasAsegurarArray(cxps).reduce((s, cxp) => s + _consigPiezasCxp(cxp), 0);
}

function _consigPagosRealesCxp(cxp = {}) {
    return _comprasAsegurarArray(cxp.abonos || []).filter(a => !_consigEsAnticipoAplicado(a));
}

function _consigTotalPagosRealesCxp(cxp = {}) {
    return _consigPagosRealesCxp(cxp).reduce((s, a) => s + (Number(a.monto || 0) || 0), 0);
}

function _consigProductoCxp(cxp = {}) {
    const articulo = _comprasAsegurarArray(cxp.articulos || [])[0] || {};
    return String(articulo.nombre || cxp.producto || '-').replace(/^\s*\[Vendido de Consignacion\]\s*-\s*/i, '').replace(/\s*\(\s*\d+(?:\.\d+)?\s*pzas?\s*\)\s*$/i, '').trim() || '-';
}

function _consigReporteVentaExiste({ consignacionId, folioVenta } = {}) {
    const folioNorm = String(folioVenta || '').trim().toUpperCase();
    const consId = String(consignacionId || '').trim();
    if (!folioNorm && !consId) return false;

    const cxpExiste = _comprasAsegurarArray(StorageService.get("cuentasPorPagar", [])).some(cxp => {
        if (!cxp?.origenConsignacion) return false;
        const mismaConsig = consId && String(cxp.consignacionId || '') === consId;
        const mismoFolio = folioNorm && [cxp.folioVentaAsociada, cxp.folioVentaOrigen, cxp.folioVenta, cxp.folio].some(v => String(v || '').trim().toUpperCase() === folioNorm);
        return mismoFolio && (!consId || mismaConsig);
    });
    if (cxpExiste) return true;

    return _getConsignacionesActivas().some(c => {
        if (consId && String(c.id || c.consignacionId || '') !== consId) return false;
        return _comprasAsegurarArray(c.ventasReportadas).some(vr =>
            [vr.folioVentaPOS, vr.folioVentaOrigen, vr.folioVentaAsociada, vr.folioVenta, vr.folio].some(v => String(v || '').trim().toUpperCase() === folioNorm)
        );
    });
}

function _consigScoreCoincidencia(consignacion = {}, item = {}) {
    const consId = String(consignacion.productoId || consignacion.idProducto || '').trim();
    const itemId = _consigItemProductoId(item);
    const consNombre = _consigNormTexto(consignacion.producto || consignacion.nombre);
    const itemNombre = _consigNormTexto(_consigItemNombre(item));
    const consColor = _consigNormTexto(consignacion.color || '');
    const itemColor = _consigNormTexto(_consigItemColor(item));
    const itemCantidad = _consigItemCantidad(item);
    const pendiente = Number(consignacion.cantidadPendiente || 0);
    let score = 0;
    const motivos = [];

    if (consId && itemId && consId === itemId) { score += 90; motivos.push('ID de producto'); }
    if (consNombre && itemNombre && consNombre === itemNombre) { score += 55; motivos.push('nombre exacto'); }
    else if (consNombre && itemNombre && consNombre.length >= 6 && itemNombre.length >= 6 && (consNombre.includes(itemNombre) || itemNombre.includes(consNombre))) { score += 28; motivos.push('nombre parecido'); }
    if (consColor && itemColor && consColor === itemColor) { score += 10; motivos.push('color'); }
    if (pendiente > 0 && itemCantidad <= pendiente) { score += 5; motivos.push('cantidad posible'); }
    return { score, motivos };
}

function _consigVentasProbablesFolio(folio) {
    const consignaciones = _comprasAsegurarArray(folio?.consignaciones).filter(c => Number(c.cantidadPendiente || 0) > 0);
    if (!consignaciones.length) return [];
    const foliosReportados = _consigFoliosYaReportados(consignaciones);
    const ventas = _comprasAsegurarArray(StorageService.get("ventasRegistradas", []));
    const resultados = [];
    const vistos = new Set();

    ventas.forEach(venta => {
        if (_consigVentaCancelada(venta)) return;
        const folioVenta = _consigVentaFolio(venta);
        if (folioVenta && foliosReportados.has(folioVenta.toUpperCase())) return;
        _consigVentaItems(venta).forEach((item, itemIndex) => {
            consignaciones.forEach(c => {
                const evalua = _consigScoreCoincidencia(c, item);
                if (evalua.score < 55) return;
                const key = `${folioVenta || 'SIN-FOLIO'}|${c.id}|${itemIndex}`;
                if (vistos.has(key)) return;
                vistos.add(key);
                resultados.push({
                    consignacionId: c.id, productoConsignado: c.producto || '', pendiente: Number(c.cantidadPendiente || 0),
                    folioVenta, fechaVenta: _consigVentaFecha(venta), cliente: venta.clienteNombre || venta.cliente?.nombre || venta.nombre || '',
                    productoVendido: _consigItemNombre(item), colorVendido: _consigItemColor(item), cantidad: _consigItemCantidad(item),
                    score: evalua.score, motivos: evalua.motivos.join(', ')
                });
            });
        });
    });

    return resultados.sort((a, b) => (b.score - a.score) || String(b.fechaVenta || '').localeCompare(String(a.fechaVenta || ''))).slice(0, 25);
}

function _consigVentasProbablesPanel(folio) {
    const probables = _consigVentasProbablesFolio(folio);
    const rows = probables.map(p => {
        const payload = encodeURIComponent(JSON.stringify({ consignacionId: p.consignacionId, folioVenta: p.folioVenta, cantidad: p.cantidad }));
        const confianza = p.score >= 90 ? 'Alta' : 'Media';
        const fecha = p.fechaVenta ? _comprasFechaVista(p.fechaVenta, '-') : '-';
        return `
            <tr style="border-bottom:1px solid #fde68a;">
                <td style="padding:9px;"><strong>${_comprasEscHTML(p.folioVenta || 'Sin folio')}</strong><br><small style="color:#64748b;">${_comprasEscHTML(fecha)}</small></td>
                <td style="padding:9px;">${_comprasEscHTML(p.cliente || '-')}</td>
                <td style="padding:9px;"><strong>${_comprasEscHTML(p.productoVendido || '-')}</strong>${p.colorVendido ? `<br><small style="color:#64748b;">Color: ${_comprasEscHTML(p.colorVendido)}</small>` : ''}<br><small style="color:#64748b;">Cantidad vendida: ${Number(p.cantidad || 0)}</small></td>
                <td style="padding:9px;">${_comprasEscHTML(p.productoConsignado || '-')}<br><small style="color:#64748b;">Pendiente: ${Number(p.pendiente || 0)} | ${_comprasEscHTML(p.motivos || '-')}</small></td>
                <td style="padding:9px;text-align:center;"><span style="display:inline-block;padding:4px 8px;border-radius:999px;background:${p.score >= 90 ? '#dcfce7' : '#fef9c3'};color:${p.score >= 90 ? '#166534' : '#854d0e'};font-weight:bold;font-size:12px;">${confianza}</span></td>
                <td style="padding:9px;text-align:center;"><button onclick="aplicarSugerenciaVentaConsignacion('${payload}')" style="padding:7px 10px;background:#059669;color:white;border:none;border-radius:7px;font-weight:bold;cursor:pointer;">Reportar esta venta</button></td>
            </tr>`;
    }).join('');

    return `
        <div style="border-top:1px solid #fed7aa;background:#fff7ed;padding:14px;">
            <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap;margin-bottom:10px;">
                <div>
                    <div style="font-size:12px;font-weight:900;color:#9a3412;text-transform:uppercase;">Ventas posiblemente de consignacion</div>
                    <div style="font-size:12px;color:#64748b;margin-top:2px;">Sugerencias de lectura solamente. Para afectar consignacion y CxP se usa el mismo flujo de Reportar venta.</div>
                </div>
                <span style="background:white;border:1px solid #fed7aa;color:#9a3412;border-radius:999px;padding:5px 10px;font-size:12px;font-weight:bold;">${probables.length} coincidencia(s)</span>
            </div>
            ${probables.length ? `
                <div style="overflow:auto;">
                    <table style="width:100%;border-collapse:collapse;font-size:12px;min-width:840px;background:white;border:1px solid #fde68a;">
                        <thead style="background:#fffbeb;color:#92400e;"><tr><th style="padding:9px;text-align:left;">Venta</th><th style="padding:9px;text-align:left;">Cliente</th><th style="padding:9px;text-align:left;">Producto vendido</th><th style="padding:9px;text-align:left;">Coincide con</th><th style="padding:9px;text-align:center;">Confianza</th><th style="padding:9px;text-align:center;">Accion</th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>` : '<div style="background:white;border:1px dashed #fed7aa;border-radius:8px;padding:12px;color:#64748b;font-size:13px;">No encontre ventas POS pendientes que coincidan con los productos de este folio.</div>'}
        </div>`;
}

window.aplicarSugerenciaVentaConsignacion = function(payload) {
    let data = {};
    try { data = JSON.parse(decodeURIComponent(payload || '')); } catch (e) { data = {}; }
    if (!data.consignacionId) return alert("No se pudo identificar la consignacion sugerida.");
    window._consigVentaSugerida = data;
    window.marcarConsignacionVendida(data.consignacionId);
};

function _consigProductoRows(folio) {
    const borrador = _consigBorradorDevolucion(folio?.key);
    return folio.consignaciones.map(c => {
        const cxpsPendientes = _consigCxpsPendientesPorConsignacion(c.id);
        const saldoPendienteVentas = _consigSaldoCxps(cxpsPendientes);
        const piezasPendientesPago = _consigPiezasCxps(cxpsPendientes);
        const piezasVendidas = Number(c.cantidadVendida || 0) || _comprasAsegurarArray(c.ventasReportadas).reduce((s, v) => s + (Number(v.cantidad || 0) || 0), 0);

        const btnPago = cxpsPendientes.length
            ? `<button onclick="abrirModalPagoConsignacionGrupo('${String(c.id).replace(/'/g, "\\'")}')" style="margin-top:6px; width:100%; padding:8px 12px;background:#be123c;color:white;border:none;border-radius:7px;font-weight:bold;cursor:pointer;box-shadow:0 2px 4px rgba(0,0,0,0.1);">Pagar ${dinero(saldoPendienteVentas)}</button>`
            : '';

        const pendiente = Number(c.cantidadPendiente || 0);
        const borradorItem = borrador?.items?.find(it => String(it.consignacionId) === String(c.id));
        const marcado = borradorItem ? 'checked' : '';
        const cantidadValor = borradorItem ? Math.min(Number(borradorItem.cantidad) || pendiente, pendiente) : pendiente;
        const chkDevolucion = pendiente > 0
            ? `<input type="checkbox" class="chkDevolucionConsig" value="${_comprasEscAttr(String(c.id))}" ${marcado} style="width:16px;height:16px;cursor:pointer;">
               <br>
               <input type="number" class="inputCantidadDevolucion" data-consig="${_comprasEscAttr(String(c.id))}" value="${cantidadValor}" min="1" max="${pendiente}" style="width:56px;margin-top:4px;padding:4px;border:1px solid #cbd5e1;border-radius:5px;text-align:center;font-size:12px;">`
            : '<span style="color:#94a3b8;font-size:11px;">—</span>';

        return `
        <tr style="border-bottom:1px solid #e2e8f0;">
            <td style="padding:10px;text-align:center;">${chkDevolucion}</td>
            <td style="padding:10px;">${_comprasEscHTML(c.fecha || '-')}</td>
            <td style="padding:10px;"><strong>${_comprasEscHTML(c.producto || '-')}</strong><br><small style="color:#64748b;">${_comprasEscHTML(c.color || 'General')} | ${_comprasEscHTML(c.ubicacion || 'General')}</small></td>
            <td style="padding:10px;text-align:center;">${Number(c.cantidadPendiente || 0)} / ${Number(c.cantidadTotal || 0)}<br><small style="color:#64748b;">Vendidas: ${piezasVendidas}</small>${piezasPendientesPago ? `<br><small style="color:#be123c;font-weight:bold;">Pend. pago: ${piezasPendientesPago}</small>` : ''}</td>
            <td style="padding:10px;text-align:right;">${dinero(c.costoUnitario)}</td>
            <td style="padding:10px;text-align:right;"><strong>${dinero(_consigImporte(c))}</strong><br><small style="color:#64748b;">Pendiente inventario: ${dinero(Number(c.cantidadPendiente || 0) * Number(c.costoUnitario || 0))}</small>${saldoPendienteVentas ? `<br><small style="color:#be123c;font-weight:bold;">Por pagar ventas: ${dinero(saldoPendienteVentas)}</small>` : ''}</td>
            <td style="padding:10px;text-align:center;vertical-align:middle;">
                ${Number(c.cantidadPendiente) > 0 ? `<button onclick="marcarConsignacionVendida('${String(c.id).replace(/'/g, "\\'")}')" style="width:100%; padding:8px 12px;background:#059669;color:white;border:none;border-radius:7px;font-weight:bold;cursor:pointer;box-shadow:0 2px 4px rgba(0,0,0,0.1);">Reportar venta</button>` : ''}
                ${Number(c.cantidadPendiente) > 0 ? `<button onclick="liquidarConsignacionComoPropia('${String(c.id).replace(/'/g, "\\'")}')" style="width:100%; margin-top:6px; padding:8px 12px;background:#0f172a;color:white;border:none;border-radius:7px;font-weight:bold;cursor:pointer;box-shadow:0 2px 4px rgba(0,0,0,0.1);">🏠 Ya es mía</button>` : ''}
                ${btnPago}
                ${(typeof window.esAdmin === 'function' && window.esAdmin()) ? `<button onclick="corregirCostoConsignacion('${String(c.id).replace(/'/g, "\\'")}')" title="Corregir el costo por pieza de este producto" style="width:100%; margin-top:6px; padding:7px 12px;background:#fff;color:#334155;border:1px solid #cbd5e1;border-radius:7px;font-weight:bold;cursor:pointer;">✏️ Corregir costo</button>` : ''}
            </td>
        </tr>`;
    }).join('');
}

// ===== CORREGIR COSTO POR PIEZA DE UNA CONSIGNACION YA REGISTRADA =====
// Para cuando se capturó mal el costo de un producto de la consignacion. Corrige, en un solo paso
// y de forma consistente:
//   1) la linea de consignacion (costoUnitario y total) -- de ahi salen el saldo con el proveedor,
//      las devoluciones y el inventario pendiente;
//   2) cada venta ya reportada de esa linea: su cuenta por pagar (total, articulo, saldo) y el
//      registro de la venta reportada;
//   3) el anticipo aplicado a esas ventas: si el nuevo total es menor, la parte de anticipo que
//      sobraba se libera (vuelve a quedar disponible); si es mayor, la diferencia queda por pagar.
// NO toca: pagos reales ya hechos desde caja/banco (si el nuevo total quedara por debajo de lo ya
// pagado en efectivo, se detiene y avisa), stock, ni el costo/precio del producto en el catalogo.
window.corregirCostoConsignacion = function(idConsig) {
    if (!_comprasRequireAdmin('Corregir costo de consignacion')) return;
    const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
    const consigArr = StorageService.get("consignacionesActivas", []) || [];
    const idx = consigArr.findIndex(c => String(c.id) === String(idConsig));
    if (idx === -1) return alert("❌ No encontré esa consignación.");
    const c = consigArr[idx];
    const costoViejo = r2(c.costoUnitario);
    const cantTotal = Number(c.cantidadTotal || 0);

    const entrada = prompt(
        `✏️ Corregir costo de "${c.producto}"\n\n` +
        `Costo actual por pieza: ${dinero(costoViejo)}\nPiezas en la consignación: ${cantTotal}\n\n` +
        `Escribe el costo CORRECTO por pieza:`, String(costoViejo));
    if (entrada === null) return;
    const costoNuevo = r2(parseFloat(String(entrada).replace(/[$,\s]/g, '')));
    if (!Number.isFinite(costoNuevo) || costoNuevo < 0) return alert("❌ Costo inválido.");
    if (Math.abs(costoNuevo - costoViejo) < 0.005) return alert("El costo es el mismo que ya tiene; no hay nada que corregir.");

    const cxps = StorageService.get("cuentasPorPagar", []) || [];
    const ventas = _comprasAsegurarArray(c.ventasReportadas);
    const cambios = [];
    for (const v of ventas) {
        const cxp = cxps.find(x => x?.origenConsignacion && String(x.consignacionId || '') === String(c.id) && String(x.folioOrigen || '') === String(v.folioReporte || ''));
        if (!cxp) return alert(`❌ No encontré la cuenta por pagar de la venta reportada ${v.folioReporte || ''}. No se cambió nada.`);
        const cant = Number(v.cantidad || 0);
        const totalViejo = r2(cxp.total ?? cxp.monto ?? cant * costoViejo);
        const totalNuevo = r2(cant * costoNuevo);
        const abonos = _comprasAsegurarArray(cxp.abonos);
        const antMonto = r2(abonos.filter(_consigEsAnticipoAplicado).reduce((a, x) => a + Number(x.monto || 0), 0));
        const real = r2(abonos.filter(a => !_consigEsAnticipoAplicado(a)).reduce((a, x) => a + Number(x.monto || 0), 0));
        if (real > totalNuevo + 0.01) {
            return alert(`❌ No se puede aplicar: la venta ${v.folioReporte || ''} ya tiene ${dinero(real)} pagados desde caja/banco y con el costo nuevo valdría ${dinero(totalNuevo)}.\n\nCorrige primero ese pago y vuelve a intentar. No se cambió nada.`);
        }
        const antNuevo = Math.min(antMonto, Math.max(0, totalNuevo - real));
        cambios.push({ v, cxp, cant, totalViejo, totalNuevo, liberado: r2(antMonto - antNuevo), antNuevo: r2(antNuevo), real, saldoNuevo: r2(Math.max(0, totalNuevo - real - antNuevo)), saldoViejo: r2(cxp.saldoPendiente ?? cxp.saldo ?? 0) });
    }

    const totalLineaNuevo = r2(cantTotal * costoNuevo);
    const diffLinea = r2(totalLineaNuevo - _consigImporte(c));
    const lineas = [
        `Producto: ${c.producto}`,
        `Costo por pieza: ${dinero(costoViejo)} → ${dinero(costoNuevo)}`,
        `Importe de la línea: ${dinero(_consigImporte(c))} → ${dinero(totalLineaNuevo)} (${diffLinea >= 0 ? '+' : ''}${dinero(diffLinea)})`
    ];
    cambios.forEach(x => {
        lineas.push(`\nVenta ${x.v.folioReporte || ''} (${x.cant} pza): ${dinero(x.totalViejo)} → ${dinero(x.totalNuevo)}`);
        if (x.liberado > 0.01) lineas.push(`  • Se libera ${dinero(x.liberado)} del anticipo aplicado (vuelve a quedar disponible)`);
        lineas.push(`  • Saldo por pagar de esa venta: ${dinero(x.saldoViejo)} → ${dinero(x.saldoNuevo)}`);
    });
    if (Number(c.cantidadDevuelta || 0) > 0) lineas.push(`\n⚠️ Esta línea ya tiene ${c.cantidadDevuelta} pza devueltas; esas se recalculan al costo nuevo en los reportes.`);
    lineas.push('\nNo cambia el stock ni el costo/precio del producto en el catálogo.');
    if (!confirm(lineas.join('\n') + '\n\n¿Aplicar la corrección?')) return;

    // --- aplicar ---
    const fechaIso = window.localISO ? window.localISO(new Date()) : new Date().toISOString();
    let deltaVendido = 0, deltaTransferido = 0, totalLiberado = 0;
    cambios.forEach(x => {
        const { v, cxp } = x;
        let porQuitar = x.liberado;
        const abonosNuevos = [..._comprasAsegurarArray(cxp.abonos)];
        for (let i = abonosNuevos.length - 1; i >= 0 && porQuitar > 0.005; i--) {
            const a = abonosNuevos[i];
            if (!_consigEsAnticipoAplicado(a)) continue;
            const m = Number(a.monto || 0);
            const quita = Math.min(m, porQuitar);
            porQuitar = r2(porQuitar - quita);
            const resto = r2(m - quita);
            if (resto <= 0.005) abonosNuevos.splice(i, 1);
            else abonosNuevos[i] = { ...a, monto: resto, nota: `${a.nota || ''} (ajustado por corrección de costo)`.trim() };
        }
        const estabaLiquidada = _consigCxpLiquidada(cxp);
        cxp.abonos = abonosNuevos;
        cxp.total = x.totalNuevo; cxp.monto = x.totalNuevo; cxp.subtotal = x.totalNuevo;
        if (Array.isArray(cxp.articulos) && cxp.articulos[0]) { cxp.articulos[0].costo = costoNuevo; cxp.articulos[0].subtotal = x.totalNuevo; }
        cxp.saldoPendiente = x.saldoNuevo; cxp.saldo = x.saldoNuevo;
        if (x.saldoNuevo <= 0.01) { cxp.estatus = "Liquidado"; cxp.estado = "Liquidado"; cxp.liquidado = true; cxp.pagado = true; }
        else if (estabaLiquidada) { cxp.estatus = "Pendiente"; cxp.estado = "Pendiente"; cxp.liquidado = false; cxp.pagado = false; }

        const dTotal = r2(x.totalNuevo - x.totalViejo);
        v.montoTotal = x.totalNuevo;
        v.anticipoUsado = Math.max(0, r2(Number(v.anticipoUsado || 0) - x.liberado));
        v.montoEnviadoCxP = Math.max(0, r2(Number(v.montoEnviadoCxP || 0) + dTotal + x.liberado));
        deltaVendido += dTotal;
        deltaTransferido += r2(dTotal + x.liberado);
        totalLiberado += x.liberado;
    });

    c.costoUnitario = costoNuevo;
    c.total = totalLineaNuevo;
    c.montoVendidoReportado = Math.max(0, r2(Number(c.montoVendidoReportado || 0) + deltaVendido));
    c.montoAbonosAplicados = Math.max(0, r2(Number(c.montoAbonosAplicados || 0) - totalLiberado));
    c.montoTransferido = Math.max(0, r2(Number(c.montoTransferido || 0) + deltaTransferido));
    c.correccionesCosto = _comprasAsegurarArray(c.correccionesCosto);
    c.correccionesCosto.push({ fecha: fechaIso, costoAnterior: costoViejo, costoNuevo, anticipoLiberado: r2(totalLiberado) });

    StorageService.set("cuentasPorPagar", cxps);
    StorageService.set("consignacionesActivas", consigArr);
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'CORRECCION_COSTO_CONSIGNACION', modulo: 'Consignaciones', entidad: 'consignacion', entidadId: c.id,
            detalle: `${c.producto || 'producto'}: costo por pieza ${dinero(costoViejo)} -> ${dinero(costoNuevo)}`,
            monto: Math.abs(diffLinea), severidad: 'riesgo',
            datos: { proveedor: c.proveedor, folioOrigen: c.folioOrigen || '', costoAnterior: costoViejo, costoNuevo, diferenciaLinea: diffLinea, anticipoLiberado: r2(totalLiberado), ventasAjustadas: cambios.map(x => x.v.folioReporte || '') }
        });
    }
    alert(`✅ Costo corregido: ${dinero(costoViejo)} → ${dinero(costoNuevo)} por pieza.` + (totalLiberado > 0.01 ? `\n\nSe liberaron ${dinero(totalLiberado)} de anticipo.` : ''));
    if (typeof renderCuentasPorPagar === 'function') { try { renderCuentasPorPagar(); } catch (e) {} }
    if (typeof abrirGestorConsignaciones === 'function') abrirGestorConsignaciones();
};

// ===== LIQUIDAR PIEZA DE CONSIGNACION COMO INVENTARIO PROPIO =====
// Para cuando ya se le pagó/liquidó al proveedor (fuera del flujo de "Reportar venta")
// y la pieza se queda físicamente en la tienda como propiedad del negocio.
// A diferencia de la Devolución (que saca la pieza y descuenta stock) esta accion
// NO toca el stock del producto: solo deja de contarse como "en consignacion".
window.liquidarConsignacionComoPropia = function(idConsig) {
    if (!_comprasRequireAdmin('Liquidar consignación como inventario propio')) return;
    let consigArr = StorageService.get("consignacionesActivas", []);
    const idx = consigArr.findIndex(c => String(c.id) === String(idConsig));
    if (idx === -1) return alert('No se encontró el registro de consignación.');
    const c = consigArr[idx];
    const pendiente = Number(c.cantidadPendiente || 0);
    if (pendiente <= 0) return alert('Esta pieza ya no tiene cantidad pendiente en consignación.');

    const resumenGlobal = typeof _consigResumenGlobal === 'function' ? _consigResumenGlobal() : { folios: [] };
    const folioKeyDeC = typeof _consigFolioKey === 'function' ? _consigFolioKey(c) : null;
    const folioDeC = resumenGlobal.folios?.find(f => f.key === folioKeyDeC);
    const saldoFolio = Number(folioDeC?.saldoNeto || 0);

    let avisoSaldo = '';
    if (saldoFolio > 0.01) {
        avisoSaldo = `\n\n⚠️ Ojo: este folio todavía muestra un saldo pendiente de ${dinero(saldoFolio)}. Si ya lo liquidaste por otro medio, continúa. Si no, cancela y abona primero.`;
    }

    const cantidadInput = prompt(`¿Cuántas piezas de "${c.producto}" ya son tuyas (pagadas/liquidadas, se quedan en tu inventario)?\n\nPendiente en consignación: ${pendiente}${avisoSaldo}`, String(pendiente));
    if (cantidadInput === null) return;
    const cantidad = parseInt(cantidadInput);
    if (isNaN(cantidad) || cantidad <= 0 || cantidad > pendiente) return alert('❌ Cantidad inválida.');

    if (!confirm(`Vas a marcar ${cantidad} pieza(s) de "${c.producto}" como inventario propio.\n\nEsto NO mueve el stock (la pieza sigue físicamente donde está), solo deja de contarse como consignación pendiente. Úsalo solo si ya liquidaste/pagaste esa mercancía al proveedor.\n\n¿Continuar?`)) return;

    c.cantidadPendiente = pendiente - cantidad;
    c.cantidadLiquidadaPropia = (Number(c.cantidadLiquidadaPropia) || 0) + cantidad;
    consigArr[idx] = c;
    StorageService.set('consignacionesActivas', consigArr);

    window.AuditService?.log?.({
        accion: 'CONSIGNACION_LIQUIDADA_PROPIA',
        modulo: 'Consignaciones',
        entidad: c.producto || 'producto',
        entidadId: c.id,
        detalle: `${cantidad} pieza(s) de "${c.producto}" marcadas como inventario propio (ya liquidadas al proveedor). El stock físico no se modificó.`,
        datos: { productoId: c.productoId || null, cantidad, consignacionId: c.id, saldoFolioAlMomento: saldoFolio }
    });

    alert('Listo. Esa mercancía ya no se contará como pendiente en consignación.');
    if (typeof abrirGestorConsignaciones === 'function') abrirGestorConsignaciones();
};

// ===== BORRADOR DE DEVOLUCIÓN DE CONSIGNACIÓN =====
function _consigBorradoresDevolucion() {
    return StorageService.get('consignacionDevolucionBorradores', {}) || {};
}

function _consigGuardarBorradorDevolucion(folioKey, items) {
    if (!folioKey || !Array.isArray(items) || !items.length) return;
    const borradores = _consigBorradoresDevolucion();
    borradores[folioKey] = {
        guardadoEn: new Date().toISOString(),
        items: items.map(it => ({ consignacionId: it.consignacionId, cantidad: it.cantidad }))
    };
    StorageService.set('consignacionDevolucionBorradores', borradores);
}

function _consigBorradorDevolucion(folioKey) {
    if (!folioKey) return null;
    return _consigBorradoresDevolucion()[folioKey] || null;
}

function _consigLimpiarBorradorDevolucion(folioKey) {
    if (!folioKey) return;
    const borradores = _consigBorradoresDevolucion();
    if (borradores[folioKey]) {
        delete borradores[folioKey];
        StorageService.set('consignacionDevolucionBorradores', borradores);
    }
}

window.descartarBorradorDevolucionConsignacion = function(folioKey) {
    _consigLimpiarBorradorDevolucion(folioKey);
    if (typeof window.seleccionarFolioConsignacion === 'function' && folioKey) {
        window.seleccionarFolioConsignacion(folioKey);
    }
};

// Devuelve { ok, varianteEncontrada } en vez de fallar en silencio: ok=false
// significa que el productoId no corresponde a NINGÚN producto del catálogo
// (registro corrupto/huérfano) y el inventario NO se tocó en absoluto.
// varianteEncontrada=false significa que sí se descontó el stock general del
// producto, pero no existía la variante exacta (color/ubicación) para descontar
// el desglose por bodega.
function _consigDescontarInventario(productoId, cantidad, color, ubicacion) {
    if (!productoId || !(cantidad > 0)) return { ok: false, motivo: 'sin_producto_o_cantidad' };
    const productos = StorageService.get('productos', []);
    // Fuente única: resta stock general + variante (color/ubicación); si el
    // resultado quedaría negativo, ya no se oculta — se registra el
    // descuadre en la bitácora de auditoría (ver ajustarStockVariante).
    const resultado = ajustarStockVariante(productos, productoId, cantidad, {
        color, ubicacion, modo: 'salida', concepto: 'Descuento por consignación'
    });
    if (!resultado.ok) return resultado;

    StorageService.set('productos', productos);
    return { ok: true, varianteEncontrada: resultado.varianteEncontrada };
}

window.abrirPreviaDevolucionConsignacion = function(folioKey) {
    const checks = Array.from(document.querySelectorAll('.chkDevolucionConsig:checked'));
    if (!checks.length) return alert('Selecciona al menos un producto para devolver.');

    const consigArr = StorageService.get('consignacionesActivas', []);
    const items = [];
    let totalCantidad = 0, totalImporte = 0, error = null;

    checks.forEach(chk => {
        if (error) return;
        const id = chk.value;
        const inputCant = document.querySelector(`.inputCantidadDevolucion[data-consig="${CSS.escape(id)}"]`);
        const cantidad = parseInt(inputCant?.value, 10) || 0;
        const c = consigArr.find(x => String(x.id) === String(id));
        if (!c) return;
        const pendiente = Number(c.cantidadPendiente || 0);
        if (cantidad <= 0 || cantidad > pendiente) {
            error = `Cantidad inválida para "${c.producto}" (pendiente: ${pendiente}).`;
            return;
        }
        const importe = cantidad * Number(c.costoUnitario || 0);
        items.push({ consignacionId: c.id, producto: c.producto, color: c.color, ubicacion: c.ubicacion, productoId: c.productoId, proveedor: c.proveedor, cantidad, costoUnitario: c.costoUnitario, importe });
        totalCantidad += cantidad;
        totalImporte += importe;
    });

    if (error) return alert('❌ ' + error);
    if (!items.length) return alert('No hay productos válidos para devolver.');

    _consigGuardarBorradorDevolucion(folioKey, items);

    const folioResumen = _consigResumenGlobal().folios.find(f => f.key === folioKey) || null;
    const importeOriginalFolio = folioResumen ? Number(folioResumen.compraOriginal || 0) : 0;
    const importeAbonado = folioResumen ? Math.max(0, Number(folioResumen.compraOriginal || 0) - Number(folioResumen.saldoNeto || 0)) : 0;
    const inventarioTotalFolio = folioResumen ? Number(folioResumen.inventarioPendiente || 0) : 0;
    const valorQueSeMantiene = Math.max(0, inventarioTotalFolio - totalImporte);
    const diferenciaTrasDevolucion = importeOriginalFolio - totalImporte;
    const saldoNetoResultante = diferenciaTrasDevolucion - importeAbonado;

    const cfgEmpresa = StorageService.get('configEmpresa', {}) || {};
    const nombreEmpresa = cfgEmpresa.nombre || 'Mueblería Mi Pueblito';
    const proveedorNombre = items[0]?.proveedor || folioResumen?.proveedor || 'Proveedor';
    const folioOrigenTexto = folioResumen?.folioOrigen || '-';
    const ahoraActa = new Date();
    const fechaHoyTexto = window.formatearFechaCortaMX ? window.formatearFechaCortaMX(ahoraActa) : ahoraActa.toLocaleDateString('es-MX');
    const actaFolio = `ACTA-DEV-CONS-${ahoraActa.getFullYear()}${String(ahoraActa.getMonth() + 1).padStart(2, '0')}${String(ahoraActa.getDate()).padStart(2, '0')}-${String(ahoraActa.getHours()).padStart(2, '0')}${String(ahoraActa.getMinutes()).padStart(2, '0')}${String(ahoraActa.getSeconds()).padStart(2, '0')}`;

    const filas = items.map(it => `
        <tr style="border-bottom:1px solid #e2e8f0;">
            <td style="padding:4px 8px;">${_comprasEscHTML(it.producto || '-')}<br><small style="color:#64748b;">${_comprasEscHTML(it.color || 'General')}</small></td>
            <td style="padding:4px 8px;text-align:center;">${it.cantidad}</td>
            <td style="padding:4px 8px;text-align:right;">${dinero(it.costoUnitario)}</td>
            <td style="padding:4px 8px;text-align:right;font-weight:bold;">${dinero(it.importe)}</td>
        </tr>`).join('');

    const payload = encodeURIComponent(JSON.stringify({ folioKey, items, actaFolio }));

    document.querySelector('[data-modal="previa-devolucion-consignacion"]')?.remove();
    const html = `
        <div data-modal="previa-devolucion-consignacion" style="position:fixed;inset:0;background:rgba(15,23,42,0.75);z-index:10000;display:flex;align-items:center;justify-content:center;padding:18px;">
            <div style="background:white;border-radius:12px;max-width:640px;width:100%;padding:22px;max-height:90vh;overflow:auto;">
                <div id="doc-devolucion-consignacion">
                    <div data-pdf-header>
                        <div style="text-align:center;margin-bottom:14px;">
                            <img src="img/Logo.svg" style="height:56px;" onerror="this.outerHTML='<span style=\\'font-size:28px;\\'>🏛️</span>'">
                            <h2 style="margin:6px 0 0;font-size:17px;color:#0f172a;">${_comprasEscHTML(nombreEmpresa)}</h2>
                        </div>
                        <hr style="border:none;border-top:1px solid #e2e8f0;margin:0 0 10px;">
                        <div style="text-align:center;margin-bottom:12px;">
                            <div style="font-weight:900;font-size:15px;color:#0f172a;letter-spacing:0.3px;">ACTA DE DEVOLUCIÓN DE MERCANCÍA EN CONSIGNACIÓN</div>
                            <div style="font-size:11px;color:#64748b;margin-top:2px;">Folio de acta: <strong>${_comprasEscHTML(actaFolio)}</strong></div>
                        </div>
                    </div>
                    <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
                        <div>
                            <div style="font-size:12px;color:#64748b;margin-top:2px;">Proveedor: <strong>${_comprasEscHTML(proveedorNombre)}</strong></div>
                            <div style="font-size:12px;color:#64748b;">Folio de compra en consignación: <strong>${_comprasEscHTML(folioOrigenTexto)}</strong></div>
                        </div>
                        <div style="text-align:right;font-size:12px;color:#64748b;">Fecha: <strong>${_comprasEscHTML(fechaHoyTexto)}</strong></div>
                    </div>
                    <div style="font-size:12px;color:#334155;text-align:justify;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;margin-bottom:12px;line-height:1.5;">
                        Por medio del presente documento, <strong>${_comprasEscHTML(nombreEmpresa)}</strong> hace constar la devolución al proveedor <strong>${_comprasEscHTML(proveedorNombre)}</strong> de la mercancía recibida originalmente en consignación bajo el folio <strong>${_comprasEscHTML(folioOrigenTexto)}</strong>, misma que se detalla a continuación. Ambas partes reconocen y hacen constar que, al momento de la presente entrega, la mercancía se encontró <strong>completa, en perfecto estado físico y de funcionamiento, sin daños, golpes, manchas, faltantes ni desperfectos visibles</strong>, salvo que se indique expresamente lo contrario en el apartado de observaciones de este documento. Este documento sirve como constancia formal de la devolución para efectos de aplicación de la misma ante el proveedor.
                    </div>
                    <div style="overflow:visible;">
                        <table style="width:100%;border-collapse:collapse;font-size:12px;">
                            <thead style="background:#f8fafc;color:#475569;"><tr><th style="padding:8px;text-align:left;">Producto</th><th style="padding:8px;text-align:center;">Cantidad</th><th style="padding:8px;text-align:right;">Costo unit.</th><th style="padding:8px;text-align:right;">Importe</th></tr></thead>
                            <tbody>${filas}</tbody>
                        </table>
                    </div>
                    <div style="display:flex;justify-content:space-between;margin-top:14px;padding-top:12px;border-top:2px solid #e2e8f0;font-weight:900;font-size:15px;">
                        <span>Total a devolver: ${totalCantidad} pieza(s)</span>
                        <span style="color:#b45309;">${dinero(totalImporte)}</span>
                    </div>
                    <div style="margin-top:14px;padding-top:12px;border-top:1px dashed #cbd5e1;font-size:13px;color:#334155;">
                        <div style="display:flex;justify-content:space-between;padding:4px 0;">
                            <span>Importe original de la compra (folio):</span>
                            <strong>${dinero(importeOriginalFolio)}</strong>
                        </div>
                        <div style="display:flex;justify-content:space-between;padding:4px 0;">
                            <span>(−) Importe de esta devolución:</span>
                            <strong>${dinero(totalImporte)}</strong>
                        </div>
                        <div style="display:flex;justify-content:space-between;padding:4px 0;border-top:1px solid #e2e8f0;margin-top:4px;">
                            <span>= Diferencia tras devolución:</span>
                            <strong>${dinero(diferenciaTrasDevolucion)}</strong>
                        </div>
                        <div style="display:flex;justify-content:space-between;padding:4px 0;">
                            <span>Abonado total a la fecha (anticipos):</span>
                            <strong>${dinero(importeAbonado)}</strong>
                        </div>
                        <div style="display:flex;justify-content:space-between;padding:6px 0;border-top:1px solid #e2e8f0;margin-top:4px;font-weight:900;font-size:14px;">
                            <span>= Saldo neto resultante:</span>
                            <strong style="color:#b45309;">${dinero(saldoNetoResultante)}</strong>
                        </div>
                        <div style="display:flex;justify-content:space-between;padding:4px 0;margin-top:8px;color:#64748b;">
                            <span>Valor de producto que se mantiene en consignación:</span>
                            <strong>${dinero(valorQueSeMantiene)}</strong>
                        </div>
                    </div>
                    <div id="docObservacionesSlot" style="font-size:12px;color:#334155;margin-top:10px;"></div>
                    <div style="display:flex;justify-content:space-between;gap:24px;margin-top:38px;">
                        <div style="flex:1;text-align:center;">
                            <div style="border-top:1px solid #334155;margin:0 10px 6px;"></div>
                            <div style="font-size:12px;font-weight:bold;color:#0f172a;">Entrega — ${_comprasEscHTML(nombreEmpresa)}</div>
                            <div style="font-size:11px;color:#64748b;">Nombre y firma</div>
                        </div>
                        <div style="flex:1;text-align:center;">
                            <div style="border-top:1px solid #334155;margin:0 10px 6px;"></div>
                            <div style="font-size:12px;font-weight:bold;color:#0f172a;">Recibe — ${_comprasEscHTML(proveedorNombre)}</div>
                            <div style="font-size:11px;color:#64748b;">Nombre y firma</div>
                        </div>
                    </div>
                </div>
                <div style="margin-top:14px;">
                    <label style="display:block;font-size:11px;font-weight:bold;color:#475569;margin-bottom:4px;">Observaciones (opcional — ej. detalles de empaque, faltantes, etc.):</label>
                    <input id="inputObservacionesDevolucion" type="text" placeholder="Dejar en blanco si la mercancía se entregó sin ninguna observación." style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;box-sizing:border-box;font-size:13px;">
                </div>
                <div style="display:flex;gap:10px;margin-top:18px;flex-wrap:wrap;">
                    <button onclick="imprimirPreviaDevolucionConsignacion()" style="flex:1;min-width:140px;padding:11px;background:#1e40af;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">🖨️ Emitir documento (PDF / Imagen / Ticket)</button>
                </div>
                <div style="display:flex;gap:10px;margin-top:10px;">
                    <button onclick="document.querySelector('[data-modal=&quot;previa-devolucion-consignacion&quot;]')?.remove();" style="flex:1;padding:11px;background:#e2e8f0;color:#334155;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Cancelar</button>
                    <button onclick="ejecutarDevolucionConsignacion('${payload}')" style="flex:1;padding:11px;background:#b45309;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Ejecutar devolución</button>
                </div>
            </div>
        </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
};

function _clonarPreviaDevolucionConsignacion() {
    const original = document.getElementById('doc-devolucion-consignacion');
    if (!original) return null;
    const clone = original.cloneNode(true);
    clone.querySelectorAll('button').forEach(btn => btn.remove());
    
    clone.style.width = '700px';
    clone.style.maxWidth = '700px';
    clone.style.margin = '0 auto';
    clone.style.boxSizing = 'border-box';
    clone.style.padding = '40px 40px 50px 40px'; 
    clone.style.backgroundColor = '#ffffff';

    const divs = clone.querySelectorAll('div');
    divs.forEach(div => {
        if (div.style.maxHeight || div.style.overflow === 'auto') {
            div.style.maxHeight = 'none';
            div.style.overflow = 'visible';
        }
    });

    return clone;
}

window.imprimirPreviaDevolucionConsignacion = function() {
    const obsVal = String(document.getElementById('inputObservacionesDevolucion')?.value || '').trim();
    const slot = document.getElementById('docObservacionesSlot');
    if (slot) {
        slot.innerHTML = obsVal
            ? `<strong>Observaciones:</strong> ${_comprasEscHTML(obsVal)}`
            : `<strong>Observaciones:</strong> Ninguna. La mercancía se entregó sin observaciones.`;
    }
    const clone = _clonarPreviaDevolucionConsignacion();
    if (!clone) return alert('Abre primero la vista previa de la devolución para imprimirla.');
    if (window.TicketService?.elegirFormato) {
        window.TicketService.elegirFormato({
            html: clone.outerHTML,
            title: 'Acta de devolución de consignación',
            filename: `acta_devolucion_consignacion_${Date.now()}`,
            pageSize: 'letter'
        });
        return;
    }
    if (window.TicketService?.openDocument) {
        window.TicketService.openDocument(clone.outerHTML, { title: 'Acta de devolución de consignación', filename: `acta_devolucion_consignacion_${Date.now()}`, pageSize: 'letter', autoPrint: true });
        return;
    }
    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w) return alert('Habilita las ventanas emergentes para imprimir la devolución.');
    w.document.write(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
        <title>Acta de devolución de consignación</title>
        <style>
            *{box-sizing:border-box}
            body{font-family:Arial,sans-serif;background:#f1f5f9;margin:0;padding:22px;color:#0f172a}
            .toolbar{display:flex;justify-content:center;gap:10px;margin-bottom:16px}
            .toolbar button{padding:10px 18px;border:0;border-radius:7px;background:#1e40af;color:white;font-weight:bold;cursor:pointer}
            @media print{body{background:white;padding:0}.toolbar{display:none!important}@page{margin:12mm}}
        </style></head><body>
        <div class="toolbar"><button onclick="window.print()">Imprimir / Guardar PDF</button></div>
        ${clone.outerHTML}
        <script>setTimeout(function(){ window.focus(); }, 200);<\/script>
    </body></html>`);
    w.document.close();
};

window.ejecutarDevolucionConsignacion = function(payload) {
    if (!_comprasRequireAdmin('Ejecutar devolución de consignación')) return;
    let data = {};
    try { data = JSON.parse(decodeURIComponent(payload || '')); } catch (e) { data = {}; }
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) return alert('No hay productos para devolver.');

    let consigArr = StorageService.get('consignacionesActivas', []);
    let totalCantidad = 0, totalImporte = 0;
    const fallosInventario = [];   // productoId huérfano: el stock NO se tocó
    const avisosVariante = [];     // se descontó el stock general pero no la variante exacta

    items.forEach(it => {
        const idx = consigArr.findIndex(c => String(c.id) === String(it.consignacionId));
        if (idx === -1) return;
        const c = consigArr[idx];
        const cantidad = Math.min(Number(it.cantidad || 0), Number(c.cantidadPendiente || 0));
        if (cantidad <= 0) return;

        const resultado = _consigDescontarInventario(c.productoId, cantidad, c.color, c.ubicacion);
        if (!resultado.ok) {
            fallosInventario.push(`${c.producto} (productoId: ${c.productoId || 'vacío'})`);
        } else if (!resultado.varianteEncontrada) {
            avisosVariante.push(`${c.producto} (${c.color || 'General'} / ${c.ubicacion || 'General'})`);
        }

        c.cantidadPendiente = Math.max(0, Number(c.cantidadPendiente || 0) - cantidad);
        c.cantidadDevuelta = Number(c.cantidadDevuelta || 0) + cantidad;
        if (!Array.isArray(c.devoluciones)) c.devoluciones = [];
        c.devoluciones.push({ fecha: new Date().toISOString(), cantidad, importe: cantidad * Number(c.costoUnitario || 0), actaFolio: data.actaFolio || null });

        totalCantidad += cantidad;
        totalImporte += cantidad * Number(c.costoUnitario || 0);
    });

    // Mantenemos el registro histórico aunque la cantidad pendiente llegue a cero
    StorageService.set('consignacionesActivas', consigArr);
    _consigLimpiarBorradorDevolucion(data.folioKey);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'DEVOLUCION_CONSIGNACION',
            modulo: 'Consignaciones',
            entidad: 'folio',
            entidadId: data.folioKey || null,
            detalle: `Devolución de ${totalCantidad} pieza(s) a proveedor (Acta: ${data.actaFolio || 'N/A'})${fallosInventario.length ? ` — ⚠️ ${fallosInventario.length} SIN DESCUENTO DE INVENTARIO (producto no encontrado)` : ''}`,
            monto: totalImporte,
            severidad: fallosInventario.length ? 'critico' : 'riesgo',
            datos: { items, actaFolio: data.actaFolio || null, fallosInventario, avisosVariante }
        });
    }

    document.querySelector('[data-modal="previa-devolucion-consignacion"]')?.remove();
    if (typeof abrirGestorConsignaciones === 'function') abrirGestorConsignaciones();

    let mensaje = `✅ Devolución ejecutada: ${totalCantidad} pieza(s) por ${dinero(totalImporte)}.`;
    if (fallosInventario.length > 0) {
        mensaje += `\n\n🚨 ATENCIÓN — el inventario NO se descontó para:\n- ${fallosInventario.join('\n- ')}\n\nEl productoId guardado en esta consignación ya no corresponde a ningún producto de tu catálogo (registro huérfano). La consignación quedó marcada como devuelta, pero debes corregir el stock de ese/esos producto(s) manualmente en Inventario.`;
    }
    if (avisosVariante.length > 0) {
        mensaje += `\n\n⚠️ Se descontó del stock general pero NO se encontró la ubicación/color exacto para:\n- ${avisosVariante.join('\n- ')}\n\nRevisa el desglose por bodega en Inventario, puede quedar descuadrado ahí.`;
    }
    alert(mensaje);
};

window.seleccionarProveedorConsignacion = function(proveedorKey) {
    const s = _consigUiState();
    s.proveedorKey = proveedorKey || '';
    s.folioKey = '';
    abrirGestorConsignaciones();
};

window.seleccionarFolioConsignacion = function(folioKey) {
    const s = _consigUiState();
    s.folioKey = folioKey || '';
    abrirGestorConsignaciones();
};

window.abrirGestorConsignaciones = function() {
    const vistaGestor = document.getElementById('consignaciones');
    const contGestor = document.getElementById('contenidoGestorConsignaciones');
    if (contGestor && vistaGestor && (vistaGestor.classList.contains('oculto') || vistaGestor.style.display === 'none') && typeof window.navA === 'function') {
        window.navA('consignaciones');
        return;
    }

    const resumen = _consigResumenGlobal();
    const state = _consigUiState();
    const concluidasMap = _consigConcluidasMap();
    resumen.grupos.forEach(g => {
        g.folios.forEach(f => { f.concluida = !!concluidasMap[f.key]; });
    });
    const vistaHistorial = !!state.vistaHistorial;
    // En vista principal solo entran proveedores con al menos un folio activo.
    // En vista historial solo entran proveedores con al menos un folio concluido.
    const gruposVista = resumen.grupos
        .map(g => ({ ...g, folios: g.folios.filter(f => vistaHistorial ? f.concluida : !f.concluida) }))
        .filter(g => g.folios.length > 0);

    let proveedor = gruposVista.find(g => g.key === state.proveedorKey) || null;
    if (!proveedor) {
        state.proveedorKey = '';
        state.folioKey = '';
    }
    let folio = proveedor ? proveedor.folios.find(f => f.key === state.folioKey) : null;
    if (!folio) state.folioKey = '';

    const totalImporte = resumen.grupos.reduce((s, g) => s + g.compraOriginal, 0);
    const totalDevuelto = resumen.grupos.reduce((s, g) => s + (g.montoDevuelto || 0), 0);
    const totalPagadoVentas = resumen.grupos.reduce((s, g) => s + g.pagadoPorVentas, 0);
    const totalAnticipos = resumen.grupos.reduce((s, g) => s + g.anticiposTotal, 0);
    const totalAnticiposAplicados = resumen.grupos.reduce((s, g) => s + g.anticiposAplicados, 0);
    const totalLiquidadoPropio = resumen.grupos.reduce((s, g) => s + (g.liquidadoPropioConAnticipo || 0), 0);
    const totalSaldo = resumen.grupos.reduce((s, g) => s + g.saldoNeto, 0);
    const totalFoliosConcluidos = resumen.grupos.reduce((s, g) => s + g.folios.filter(f => f.concluida).length, 0);

    const proveedoresHtml = gruposVista.map(g => {
        const activo = g.key === state.proveedorKey;
        const anticiposDisponibles = Math.max(0, Number(g.anticiposTotal || 0) - Number(g.anticiposAplicados || 0));
        const badgeAnticipo = anticiposDisponibles > 0.01 
            ? `<div style="margin-top:8px; display:inline-block; background:#dcfce7; color:#166534; border:1px solid #22c55e; padding:4px 8px; border-radius:6px; font-size:11px; font-weight:bold;">💰 A favor disponible: ${dinero(anticiposDisponibles)}</div>` 
            : '';

        return `
        <div style="border:1px solid ${activo ? '#2563eb' : '#dbeafe'};background:${activo ? '#eff6ff' : '#ffffff'};border-radius:8px;padding:12px;">
            <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;">
                <div>
                    <strong style="color:#0f172a;">${_comprasEscHTML(g.proveedor || 'Proveedor')}</strong><br>
                    <small style="color:#64748b;">${g.folios.length} folio(s) | ${g.anticipos.length} anticipo(s)</small>
                    <br>${badgeAnticipo}
                </div>
                <button onclick="seleccionarProveedorConsignacion('${_comprasEscAttr(g.key)}')" style="padding:7px 10px;background:${activo ? '#1d4ed8' : '#475569'};color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">${activo ? 'Activo' : 'Ver'}</button>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:10px;font-size:12px;">
                <div><span style="color:#64748b;">Original</span><br><b>${dinero(g.compraOriginal)}</b></div>
                <div><span style="color:#64748b;">Saldo neto</span><br><b style="color:#dc2626;">${dinero(g.saldoNeto)}</b></div>
            </div>
        </div>`;
    }).join('');

    const foliosHtml = proveedor ? proveedor.folios.map(f => {
        const activo = f.key === state.folioKey;
        const productosPendientes = f.consignaciones.reduce((s, c) => s + Number(c.cantidadPendiente || 0), 0);
        const anticipo = _consigAnticipoLectura(f);
        return `
        <tr style="border-bottom:1px solid #e2e8f0;background:${activo ? '#eff6ff' : 'white'};">
            <td style="padding:10px;"><strong>${_comprasEscHTML(f.folioOrigen)}</strong><br><small style="color:#64748b;">${f.consignaciones.length} producto(s)</small></td>
            <td style="padding:10px;text-align:center;">${productosPendientes}</td>
            <td style="padding:10px;text-align:right;">${dinero(f.compraOriginal)}</td>
            <td style="padding:10px;text-align:right;color:#2563eb;font-weight:bold;">${dinero(anticipo.entregado)}<br><small style="color:#0e7490;">Aplicado: ${dinero(anticipo.aplicado)}</small><br><small style="color:#64748b;">Disp. directo: ${dinero(anticipo.disponibleDirecto)}</small>${anticipo.lineaGlobal}</td>
            <td style="padding:10px;text-align:right;color:#dc2626;font-weight:bold;">${dinero(f.saldoNeto)}</td>
            <td style="padding:10px;text-align:center;white-space:nowrap;">
                <button onclick="seleccionarFolioConsignacion('${_comprasEscAttr(f.key)}')" style="padding:7px 10px;background:#1e40af;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Detalle</button>
                ${vistaHistorial ? `
                <button onclick="reabrirConsignacion('${_comprasEscAttr(f.key)}')" style="padding:7px 10px;background:#15803d;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">↺ Reabrir</button>
                ` : `
                <button onclick="abrirModalAbonoConsignacion('folio:${_comprasEscAttr(f.key)}')" style="padding:7px 10px;background:#4338ca;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Abonar</button>
                `}
                <button onclick="abrirEstadoCuentaConsignaciones('folio','${_comprasEscAttr(f.key)}')" style="padding:7px 10px;background:#0f766e;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Estado</button>
            </td>
        </tr>`;
    }).join('') : '';

    let panelDerecho = `
        <div style="padding:34px;text-align:center;color:#64748b;">
            <strong style="display:block;color:#334155;margin-bottom:6px;">Selecciona un proveedor</strong>
            La mercancia en consignacion se mostrara solo despues de elegir proveedor y folio.
        </div>`;

    if (proveedor && !folio) {
        panelDerecho = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px;border-bottom:1px solid #e2e8f0;">
                <div>
                    <div style="font-size:12px;font-weight:900;color:#64748b;text-transform:uppercase;">Folios de ${_comprasEscHTML(proveedor.proveedor)}</div>
                    <div style="font-size:12px;color:#94a3b8;margin-top:2px;">Selecciona un folio para ver sus productos.</div>
                </div>
                <button onclick="abrirEstadoCuentaConsignaciones('proveedor','${_comprasEscAttr(proveedor.key)}')" style="padding:9px 12px;background:#0f766e;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Estado proveedor</button>
            </div>
            <div style="overflow:auto;">
                <table style="width:100%;border-collapse:collapse;font-size:13px;min-width:760px;">
                    <thead style="background:#f8fafc;color:#475569;"><tr><th style="padding:10px;text-align:left;">Folio</th><th style="padding:10px;text-align:center;">Pzas pend.</th><th style="padding:10px;text-align:right;">Original</th><th style="padding:10px;text-align:right;">Anticipos</th><th style="padding:10px;text-align:right;">Saldo</th><th style="padding:10px;text-align:center;">Accion</th></tr></thead>
                    <tbody>${foliosHtml || '<tr><td colspan="6" style="padding:24px;text-align:center;color:#64748b;">Este proveedor no tiene folios de consignacion.</td></tr>'}</tbody>
                </table>
            </div>`;
    }

    if (proveedor && folio) {
        panelDerecho = `
            <div style="padding:14px;border-bottom:1px solid #e2e8f0;">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
                    <div>
                        <div style="font-size:12px;font-weight:900;color:#64748b;text-transform:uppercase;">Folio ${_comprasEscHTML(folio.folioOrigen)}</div>
                        <div style="font-size:13px;color:#334155;margin-top:3px;">${_comprasEscHTML(proveedor.proveedor)}</div>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button onclick="seleccionarFolioConsignacion('')" style="padding:9px 12px;background:#e2e8f0;color:#475569;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Cambiar folio</button>
                        ${vistaHistorial ? `
                        <button onclick="reabrirConsignacion('${_comprasEscAttr(folio.key)}')" style="padding:9px 12px;background:#15803d;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">↺ Reabrir</button>
                        ` : `
                        <button onclick="abrirModalAbonoConsignacion('folio:${_comprasEscAttr(folio.key)}')" style="padding:9px 12px;background:#4338ca;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Abonar folio</button>
                        <button onclick="abrirPreviaDevolucionConsignacion('${_comprasEscAttr(folio.key)}')" style="padding:9px 12px;background:#b45309;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">↩️ Devolución</button>
                        <button onclick="marcarConsignacionConcluida('${_comprasEscAttr(folio.key)}')" style="padding:9px 12px;background:#334155;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">✅ Marcar concluida</button>
                        `}
                        <button onclick="abrirEstadoCuentaConsignaciones('folio','${_comprasEscAttr(folio.key)}')" style="padding:9px 12px;background:#0f766e;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Estado folio</button>
                    </div>
                </div>
                <div style="margin-top:12px;">${_consigResumenKPIs({ ...folio, montoDevuelto: folio.montoDevuelto })}</div>
                ${(() => {
                    const b = _consigBorradorDevolucion(folio.key);
                    if (!b) return '';
                    const cuando = window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date(b.guardadoEn)) : new Date(b.guardadoEn).toLocaleString('es-MX');
                    return `<div data-aviso="borrador-devolucion" style="margin-top:10px;padding:9px 12px;background:#fef3c7;border:1px solid #fcd34d;border-radius:8px;font-size:12px;color:#92400e;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span>📝 Tienes un borrador de devolución guardado (${_comprasEscHTML(cuando)}). Ya está precargado abajo.</span>
                        <button onclick="window.descartarBorradorDevolucionConsignacion('${_comprasEscAttr(folio.key)}')" style="padding:4px 10px;background:#92400e;color:white;border:none;border-radius:6px;font-weight:bold;cursor:pointer;font-size:11px;">Descartar</button>
                    </div>`;
                })()}
            </div>
            <div style="overflow:auto;">
                <table style="width:100%;border-collapse:collapse;font-size:13px;min-width:760px;">
                    <thead style="background:#f8fafc;color:#475569;"><tr><th style="padding:10px;text-align:center;">Devolver</th><th style="padding:10px;text-align:left;">Ingreso</th><th style="padding:10px;text-align:left;">Producto</th><th style="padding:10px;text-align:center;">Pend./Total</th><th style="padding:10px;text-align:right;">Costo</th><th style="padding:10px;text-align:right;">Importe</th><th style="padding:10px;text-align:center;">Accion</th></tr></thead>
                    <tbody>${_consigProductoRows(folio) || '<tr><td colspan="7" style="padding:24px;text-align:center;color:#64748b;">Sin productos en este folio.</td></tr>'}</tbody>
                </table>
            </div>
            ${_consigVentasProbablesPanel(folio)}`;
    }

    const html = `
        <div class="vista-header" style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-bottom:18px;">
            <div>
                <h2 style="margin:0;color:#0f172a;">Gestor de Consignaciones ${vistaHistorial ? '— Historial' : ''}</h2>
                <p style="margin:4px 0 0;color:#64748b;">${vistaHistorial ? 'Folios marcados como concluidos. No cuentan para el control principal.' : 'Flujo por proveedor, folio y producto. Los anticipos a folio se reflejan en su propio estado de cuenta.'}</p>
            </div>
            <div style="display:flex;gap:8px;">
                <button onclick="toggleHistorialConsignaciones()" style="padding:10px 14px;background:${vistaHistorial ? '#1e40af' : '#334155'};color:white;border:none;border-radius:8px;cursor:pointer;font-weight:bold;">${vistaHistorial ? '← Volver a activas' : `📜 Historial${totalFoliosConcluidos ? ' (' + totalFoliosConcluidos + ')' : ''}`}</button>
                <button onclick="_uiAuditarConsignaciones()" style="padding:10px 14px;background:#7c2d12;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:bold;" title="Coteja el pendiente de consignación por producto contra el stock actual, para detectar ledgers huérfanos.">🔍 Auditar</button>
                <button onclick="abrirGestorConsignaciones()" style="padding:10px 14px;background:#475569;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:bold;">Actualizar</button>
            </div>
        </div>
        ${_consigResumenKPIs({ compraOriginal: totalImporte, montoDevuelto: totalDevuelto, pagadoPorVentas: totalPagadoVentas, anticiposTotal: totalAnticipos, anticiposAplicados: totalAnticiposAplicados, saldoNeto: totalSaldo, liquidadoPropioConAnticipo: totalLiquidadoPropio })}
        <div style="display:grid;grid-template-columns:minmax(260px,360px) minmax(0,1fr);gap:14px;align-items:start;">
            <section style="background:white;border:1px solid #e2e8f0;border-radius:8px;padding:14px;">
                <div style="font-size:12px;font-weight:900;color:#64748b;text-transform:uppercase;margin-bottom:10px;">Proveedores</div>
                <div style="display:grid;gap:10px;">${proveedoresHtml || '<div style="padding:14px;color:#64748b;background:#f8fafc;border-radius:8px;">Sin proveedores con consignaciones.</div>'}</div>
            </section>
            <section style="background:white;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">${panelDerecho}</section>
        </div>
        <div id="panelEstadoConsignaciones" style="margin-top:14px;"></div>`;

    if (contGestor) contGestor.innerHTML = html;
    else document.body.insertAdjacentHTML('beforeend', `<div data-modal="gestor-consignaciones" style="position:fixed;inset:0;background:rgba(15,23,42,0.75);z-index:9999;overflow:auto;padding:18px;"><div style="background:#f8fafc;border-radius:12px;max-width:1180px;margin:auto;padding:20px;">${html}</div></div>`);
};

window.marcarConsignacionVendida = function(idConsig) {
    if (!_comprasRequireAdmin('Reportar venta de consignacion')) return;
    let consigArr = StorageService.get("consignacionesActivas", []);
    const idx = consigArr.findIndex(c => String(c.id) === String(idConsig));
    if (idx === -1) return;
    const c = consigArr[idx];
    const sugerida = window._consigVentaSugerida && String(window._consigVentaSugerida.consignacionId) === String(idConsig) ? window._consigVentaSugerida : null;
    window._consigVentaSugerida = null;
    const cantidadSugerida = sugerida ? String(Math.min(Number(sugerida.cantidad || 0) || 0, Number(c.cantidadPendiente || 0) || 0) || '') : "";

    const cantidadAVender = parseInt(prompt(`Cuantas piezas de "${c.producto}" vendiste?\n\nStock disponible: ${c.cantidadPendiente}`, cantidadSugerida));
    if (isNaN(cantidadAVender) || cantidadAVender <= 0 || cantidadAVender > c.cantidadPendiente) return alert("❌ Cantidad inválida.");

    const fechaPagoInput = prompt("📅 ¿En qué fecha tienes que liquidarle esto al proveedor? (Formato: YYYY-MM-DD)", window.obtenerHoyInputMX ? window.obtenerHoyInputMX() : new Date().toISOString().split('T')[0]);
    if (!fechaPagoInput) return alert("❌ Operación cancelada. Debes fijar una fecha de pago.");

    const montoDeuda = cantidadAVender * Number(c.costoUnitario || 0);
    const resumenGlobal = typeof _consigResumenGlobal === 'function' ? _consigResumenGlobal() : { grupos: [] };
    const provKey = typeof _consigProveedorKey === 'function' ? _consigProveedorKey(c) : (c.proveedorKey || c.proveedor);
    const resumenProveedor = resumenGlobal.grupos.find(g => g.key === provKey) || { anticiposTotal: 0, anticiposAplicados: 0 };
    const anticiposDisponibles = Math.max(0, Number(resumenProveedor.anticiposTotal || 0) - Number(resumenProveedor.anticiposAplicados || 0));

    let montoCubiertoConAnticipos = 0;

    if (anticiposDisponibles > 0.01) {
        const respuestaAbono = prompt(
            `💰 TIENES UN ANTICIPO GLOBAL DISPONIBLE DE: ${dinero(anticiposDisponibles)}\n\n` +
            `💸 Deuda que generará esta venta: ${dinero(montoDeuda)}\n\n` +
            `¿Cuánto de tu anticipo deseas aplicar para cubrir esta venta?\n` +
            `(Deja en 0 si prefieres guardar el anticipo para después)`, "0"
        );
        if (respuestaAbono === null) return; 
        montoCubiertoConAnticipos = parseFloat(respuestaAbono) || 0;
        if (montoCubiertoConAnticipos < 0) montoCubiertoConAnticipos = 0;
        const maximoPermitido = Math.min(montoDeuda, anticiposDisponibles);
        if (montoCubiertoConAnticipos > maximoPermitido) montoCubiertoConAnticipos = maximoPermitido;
    }

    const montoCxp = Math.max(0, montoDeuda - montoCubiertoConAnticipos);
    const folioVentaOrigen = (prompt("Si corresponde a una venta del POS, captura el folio (opcional):", sugerida?.folioVenta || "") || "").trim();
    if (folioVentaOrigen && _consigReporteVentaExiste({ consignacionId: c.id, folioVenta: folioVentaOrigen })) {
        return alert("Esta venta de consignacion ya fue reportada. No se generara otra cuenta por pagar.");
    }
    const folioReporteConsignacion = window.generarFolioSistema ? window.generarFolioSistema("CON") : `CON-TMP-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const fechaVencimientoConsignacion = new Date(fechaPagoInput + "T12:00:00");
    const fechaActual = new Date();

    const listaProveedores = StorageService.get("proveedores", []) || [];
    const provEncontrado = listaProveedores.find(p => String(p.nombre).toLowerCase().trim() === String(c.proveedor).toLowerCase().trim());
    const realProveedorId = provEncontrado ? provEncontrado.id : (c.proveedorId || c.proveedor);

    let cxp = StorageService.get("cuentasPorPagar", []) || [];
    
    const nuevaCxp = {
        id: Date.now(),
        compraId: c.compraId || Date.now(),
        consignacionId: c.id,
        folioOrigen: folioReporteConsignacion,
        folioVentaAsociada: folioVentaOrigen,
        origenConsignacion: true,
        proveedor: c.proveedor,
        proveedorId: realProveedorId,
        producto: c.producto,
        articulos: [{ productoId: c.productoId || null, nombre: c.producto, cantidad: cantidadAVender, costo: Number(c.costoUnitario || 0), subtotal: montoDeuda, color: c.color || 'General', ubicacion: c.ubicacion || 'General' }],
        total: montoDeuda, monto: montoDeuda, subtotal: montoDeuda, saldo: montoCxp, saldoPendiente: montoCxp,
        tipo: "credito", origen: "compras", estatus: "Pendiente", estado: "Pendiente", liquidado: false, pagado: false,
        abonos: montoCubiertoConAnticipos > 0.01 ? [{ id: Date.now(), fecha: fechaActual.toISOString(), monto: montoCubiertoConAnticipos, cuenta: 'Anticipo consignacion', nota: `Aplicado de saldo a favor global (Folio: ${folioReporteConsignacion})` }] : [],
        fecha: typeof window.formatearFechaCortaMX === 'function' ? window.formatearFechaCortaMX(fechaActual) : fechaActual.toISOString().split('T')[0],
        fechaIso: fechaActual.toISOString(),
        vencimiento: typeof window.formatearFechaCortaMX === 'function' ? window.formatearFechaCortaMX(fechaVencimientoConsignacion) : fechaPagoInput,
        vencimientoIso: fechaVencimientoConsignacion.toISOString(), esConsignacion: false 
    };

    cxp.push(nuevaCxp);
    StorageService.set("cuentasPorPagar", cxp);

    consigArr[idx].cantidadPendiente -= cantidadAVender;
    consigArr[idx].cantidadVendida = Number(consigArr[idx].cantidadVendida || 0) + cantidadAVender;
    consigArr[idx].montoTransferido = Number(consigArr[idx].montoTransferido || 0) + montoCxp;
    consigArr[idx].montoVendidoReportado = Number(consigArr[idx].montoVendidoReportado || 0) + montoDeuda;
    consigArr[idx].montoAbonosAplicados = Number(consigArr[idx].montoAbonosAplicados || 0) + montoCubiertoConAnticipos;
    
    if (!consigArr[idx].ventasReportadas) consigArr[idx].ventasReportadas = [];
    consigArr[idx].ventasReportadas.push({
        fecha: fechaActual.toISOString(), cantidad: cantidadAVender, folioReporte: folioReporteConsignacion, folioVentaPOS: folioVentaOrigen,
        montoTotal: montoDeuda, anticipoUsado: montoCubiertoConAnticipos, montoEnviadoCxP: montoCxp, fechaPagoPrometida: fechaPagoInput
    });

    StorageService.set("consignacionesActivas", consigArr);
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'REPORTE_VENTA_CONSIGNACION', modulo: 'Consignaciones', entidad: 'consignacion', entidadId: c.id,
            detalle: `${cantidadAVender} pza(s) vendidas de ${c.producto || 'producto'}`, monto: montoDeuda,
            severidad: montoCubiertoConAnticipos > 0.01 ? 'riesgo' : 'info',
            datos: { proveedor: c.proveedor, producto: c.producto, cantidad: cantidadAVender, folioReporte: folioReporteConsignacion, folioVentaPOS: folioVentaOrigen, anticipoUsado: montoCubiertoConAnticipos, montoEnviadoCxP: montoCxp, fechaPagoPrometida: fechaPagoInput }
        });
    }
    const modal = document.querySelector('[data-modal="gestor-consignaciones"]');
    if(modal) modal.remove();
    
    alert(`✅ Operación Exitosa.\n\nDeuda registrada por ${dinero(montoCxp)} con vencimiento el ${fechaPagoInput}.`);
    if(typeof abrirGestorConsignaciones === 'function') abrirGestorConsignaciones();
};

window.abrirModalAbonoConsignacion = function(scopeKeyParam) {
    const resumen = _consigResumenGlobal();
    const scopeKey = scopeKeyParam || document.getElementById('abonoConsigScope')?.value || '';
    const esFolio = String(scopeKey).startsWith('folio:');
    const cleanKey = esFolio ? String(scopeKey).slice(6) : String(scopeKey);
    const folio = esFolio ? resumen.folios.find(f => f.key === cleanKey) : null;
    const grupo = folio ? resumen.grupos.find(g => g.key === folio.proveedorKey) : resumen.grupos.find(g => g.key === cleanKey);
    if (!grupo) return alert("Proveedor de consignacion no encontrado.");

    const saldo = folio ? folio.saldoNeto : grupo.saldoNeto;
    if (saldo <= 0.01) return alert("No hay saldo neto pendiente para este alcance.");
    const fechaHoy = _comprasHoyInput();
    const selector = typeof _buildSelectorCuentas === 'function' ? _buildSelectorCuentas('abonoConsigCuenta', false) : '<select id="abonoConsigCuenta" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:6px;"><option value="efectivo">Efectivo</option></select>';

    const titulo = folio ? `Anticipo a folio ${_comprasEscHTML(folio.folioOrigen)}` : 'Anticipo global a proveedor';
    const lecturaAnticipo = _consigAnticipoLectura(folio || grupo);
    const resumenTexto = folio
        ? `<span style="color:#475569;">${_comprasEscHTML(grupo.proveedor)}<br>Folio: <b>${_comprasEscHTML(folio.folioOrigen)}</b></span><br><small>Compra original: ${dinero(folio.compraOriginal)} | Entregado directo: ${dinero(lecturaAnticipo.entregado)} | Aplicado: ${dinero(lecturaAnticipo.aplicado)} | Disponible directo: ${dinero(lecturaAnticipo.disponibleDirecto)}${lecturaAnticipo.aplicadoDesdeGlobal > 0.01 ? ` | Desde global: ${dinero(lecturaAnticipo.aplicadoDesdeGlobal)}` : ''}</small>`
        : `<span style="color:#475569;">${grupo.folios.length} folio(s) en consignacion</span><br><small>Compra original: ${dinero(grupo.compraOriginal)} | Entregado: ${dinero(lecturaAnticipo.entregado)} | Aplicado: ${dinero(lecturaAnticipo.aplicado)} | Disponible: ${dinero(lecturaAnticipo.disponibleDirecto)}</small>`;

    const html = `
    <div data-modal="abono-consignacion" style="position:fixed;inset:0;background:rgba(15,23,42,0.75);z-index:10000;display:flex;justify-content:center;align-items:center;padding:18px;">
        <div style="background:white;border-radius:12px;width:100%;max-width:450px;padding:24px;box-shadow:0 20px 40px rgba(0,0,0,0.25);">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
                <h3 style="margin:0;color:#1e40af;">${titulo}</h3>
                <button onclick="document.querySelector('[data-modal=abono-consignacion]')?.remove()" style="background:none;border:none;font-size:22px;cursor:pointer;">x</button>
            </div>
            <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;margin-bottom:14px;">
                <strong>${_comprasEscHTML(grupo.proveedor || 'Proveedor')}</strong><br>
                ${resumenTexto}<br>
                <strong style="color:#dc2626;">Saldo neto: ${dinero(saldo)}</strong>
            </div>
            <input id="abonoConsigScope" type="hidden" value="${_comprasEscAttr(scopeKey)}">
            <label style="display:block;font-size:12px;font-weight:bold;color:#475569;margin-bottom:5px;">Fecha</label>
            <input id="abonoConsigFecha" type="date" value="${fechaHoy}" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:6px;box-sizing:border-box;margin-bottom:12px;">
            <label style="display:block;font-size:12px;font-weight:bold;color:#475569;margin-bottom:5px;">Monto</label>
            <input id="abonoConsigMonto" type="number" min="0.01" max="${saldo}" step="0.01" placeholder="${saldo.toFixed(2)}" style="width:100%;padding:12px;border:2px solid #1e40af;border-radius:6px;box-sizing:border-box;font-size:17px;font-weight:bold;margin-bottom:12px;">
            <label style="display:block;font-size:12px;font-weight:bold;color:#475569;margin-bottom:5px;">Pagar desde</label>
            ${selector}
            <label style="display:block;font-size:12px;font-weight:bold;color:#475569;margin:12px 0 5px;">Nota</label>
            <input id="abonoConsigNota" type="text" placeholder="Opcional" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:6px;box-sizing:border-box;">
            <div style="display:flex;gap:10px;margin-top:18px;">
                <button onclick="confirmarAbonoConsignacion()" style="flex:2;padding:12px;background:#1e40af;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Registrar anticipo</button>
                <button onclick="document.querySelector('[data-modal=abono-consignacion]')?.remove()" style="flex:1;padding:12px;background:#e2e8f0;color:#475569;border:none;border-radius:8px;cursor:pointer;">Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
};

window.confirmarAbonoConsignacion = function() {
    if (!_comprasRequireAdmin('Registrar anticipo de consignacion')) return;
    const resumen = _consigResumenGlobal();
    const scopeKey = document.getElementById('abonoConsigScope')?.value || '';
    const esFolio = String(scopeKey).startsWith('folio:');
    const cleanKey = esFolio ? String(scopeKey).slice(6) : String(scopeKey);
    const folio = esFolio ? resumen.folios.find(f => f.key === cleanKey) : null;
    const grupo = folio ? resumen.grupos.find(g => g.key === folio.proveedorKey) : resumen.grupos.find(g => g.key === cleanKey);
    if (!grupo) return alert("Proveedor de consignacion no encontrado.");

    const saldo = folio ? folio.saldoNeto : grupo.saldoNeto;
    const monto = parseFloat(document.getElementById('abonoConsigMonto')?.value) || 0;
    const fechaInput = document.getElementById('abonoConsigFecha')?.value;
    const sel = document.getElementById('abonoConsigCuenta');
    const nota = document.getElementById('abonoConsigNota')?.value.trim() || '';

    if (!fechaInput) return alert("Selecciona la fecha del anticipo.");
    if (monto <= 0 || monto > saldo + 0.01) return alert(`Monto invalido. Saldo disponible: ${dinero(saldo)}.`);
    if (!sel || !sel.value) return alert("Selecciona la cuenta de pago.");

    const cuentaId = sel.value;
    const etiqueta = sel.options[sel.selectedIndex]?.text || cuentaId;
    const fecha = `${fechaInput}T12:00:00.000`;
    const ref = `${folio ? 'CONSIG-FOLIO-ANT' : 'CONSIG-ANT'}-${Date.now()}`;
    if (!confirm(`Confirmas registrar un anticipo de ${dinero(monto)} a ${grupo.proveedor || 'proveedor'}${folio ? `, folio ${folio.folioOrigen}` : ''}?`)) return;

    if (typeof _egresarCuenta === 'function') {
        const egresoOk = _egresarCuenta({ monto, cuentaId, etiqueta, concepto: `${folio ? 'Anticipo folio consignacion' : 'Anticipo consignacion'} ${grupo.proveedor || ''}`.trim(), referencia: ref, idOperacion: ref, fecha });
        if (egresoOk === false) return;
    }

    const anticipos = _getAnticiposConsignacion();
    anticipos.push({
        id: Date.now() + Math.random(),
        fecha,
        fechaStr: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date(fecha)) : fechaInput,
        monto,
        cuentaId,
        cuenta: etiqueta,
        nota,
        proveedor: grupo.proveedor,
        proveedorId: grupo.proveedorId || null,
        proveedorKey: grupo.key,
        folioKey: folio ? folio.key : null,
        folioOrigen: folio ? folio.folioOrigen : null,
        aplicado: 0,
        referencia: ref
    });
    StorageService.set("anticiposConsignacion", anticipos);

    document.querySelector('[data-modal="abono-consignacion"]')?.remove();
    document.querySelector('[data-modal="gestor-consignaciones"]')?.remove();
    abrirGestorConsignaciones();
    alert("Anticipo de consignacion registrado correctamente.");
};

window.abrirEstadoCuentaConsignaciones = function(scope = 'actual', key = '') {
    const resumen = _consigResumenGlobal();
    const state = _consigUiState();
    if (scope === 'actual') {
        if (state.folioKey) { scope = 'folio'; key = state.folioKey; }
        else if (state.proveedorKey) { scope = 'proveedor'; key = state.proveedorKey; }
        else { scope = 'global'; }
    }
    const folio = scope === 'folio' ? resumen.folios.find(f => f.key === key) : null;
    const grupo = scope === 'proveedor' ? resumen.grupos.find(g => g.key === key) : (folio ? resumen.grupos.find(g => g.key === folio.proveedorKey) : null);

    const base = folio || grupo || {
        compraOriginal: resumen.grupos.reduce((s, g) => s + g.compraOriginal, 0),
        vendidoReportado: resumen.grupos.reduce((s, g) => s + g.vendidoReportado, 0),
        pagadoPorVentas: resumen.grupos.reduce((s, g) => s + g.pagadoPorVentas, 0),
        anticiposTotal: resumen.grupos.reduce((s, g) => s + g.anticiposTotal, 0),
        anticiposAplicados: 0,
        creditoAnticipos: resumen.grupos.reduce((s, g) => s + Number(g.creditoAnticipos ?? Math.max(Number(g.anticiposTotal || 0), Number(g.anticiposAplicados || 0))), 0),
        saldoNeto: resumen.grupos.reduce((s, g) => s + g.saldoNeto, 0),
        folios: resumen.folios,
        proveedor: 'Todos los Proveedores',
        folioOrigen: 'Global'
    };

    const titulo = folio ? `ESTADO DE CUENTA — CONSIGNACIÓN FOLIO: ${String(folio.folioOrigen).toUpperCase()}` : grupo ? `ESTADO DE CUENTA — PROVEEDOR: ${String(grupo.proveedor).toUpperCase()}` : 'ESTADO DE CUENTA GLOBAL DE CONSIGNACIONES';

    const cfgEmpresa = StorageService.get('configEmpresa', {}) || {};
    const empresaNombre = cfgEmpresa.nombre || 'Mueblería Mi Pueblito';
    const empresaTel = cfgEmpresa.telefono || cfgEmpresa.celular || '';
    const empresaDir = cfgEmpresa.direccion || '';

    const foliosEstado = folio ? [folio] : (grupo ? grupo.folios : resumen.folios);
    
    const kpiOriginal = base.compraOriginal || 0;
    const kpiVendido = base.vendidoReportado || 0;
    const kpiPagadoVentas = base.pagadoPorVentas || 0;
    const kpiAnticiposEntregados = Number(base.anticiposTotal || 0);
    const kpiAnticiposAplicados = Number(base.anticiposAplicados || 0);
    const kpiAnticiposDisponibles = Math.max(0, kpiAnticiposEntregados - kpiAnticiposAplicados);
    const kpiAnticiposResumen = Number(base.creditoAnticipos ?? Math.max(kpiAnticiposEntregados, kpiAnticiposAplicados));
    const kpiSaldoActualResumen = Math.max(0, kpiOriginal - kpiAnticiposResumen - kpiPagadoVentas);
    const kpiSaldoNeto = base.saldoNeto || 0;

    const filas = foliosEstado.map(f => {
        const itemsHtml = f.consignaciones.map(c => `
            <tr style="border-bottom:1px dashed #e2e8f0;font-size:11px;background:#ffffff;line-height:1.2;">
                <td style="padding:4px 8px 4px 18px; color:#475569; max-width:280px; word-wrap:break-word;">
                    <span style="color:#0f766e; font-weight:bold;">📦</span> ${_comprasEscHTML(c.producto)}
                    <br><small style="color:#94a3b8; font-weight:500;">🎨 Variedad: ${_comprasEscHTML(c.color || 'General')} | 📍 Bodega: ${_comprasEscHTML(c.ubicacion || 'General')}</small>
                </td>
                <td style="padding:4px 8px; text-align:right; color:#475569; font-weight:500;">${dinero(c.costoUnitario)}</td>
                <td style="padding:4px 8px; text-align:center; color:#334155; font-weight:600;">${Number(c.cantidadPendiente || 0)} / ${Number(c.cantidadTotal || 0)} u</td>
                <td style="padding:4px 8px; text-align:right; color:#0f172a; font-weight:600;">${dinero(_consigImporte(c))}</td>
                <td colspan="2" style="background:#f8fafc; border-bottom: 1px dashed #e2e8f0;"></td>
            </tr>`).join('');

        const anticiposHtml = f.anticipos.map(a => `
            <tr style="background:#f0fdf4;border-bottom:1px solid #e2e8f0;font-size:11px;line-height:1.2;">
                <td style="padding:4px 8px 4px 18px; color:#15803d; font-weight:600;">
                    <span style="color:#16a34a;">💰</span> Anticipo registrado (${_comprasEscHTML(_comprasFechaVista(a.fecha || a.fechaStr, '-'))})
                </td>
                <td colspan="3" style="padding:4px 8px; color:#64748b; font-style:italic; max-width:250px; word-wrap:break-word;">
                    Resguardo en Bolsa General
                </td>
                <td style="padding:4px 8px; text-align:right; color:#15803d; font-weight:bold;">${dinero(a.monto || 0)}</td>
                <td style="background:#f0fdf4; border-bottom:1px solid #e2e8f0;"></td>
            </tr>`).join('');

        const cxpHtml = f.cuentasCxp.map(cxp => {
            const pagosRealesVenta = _consigPagosRealesCxp(cxp);
            const productoLimpio = _consigProductoCxp(cxp);
            const piezasCxp = _consigPiezasCxp(cxp);
            return pagosRealesVenta.map(p => `
            <tr style="background:#f0fdf4;border-bottom:1px solid #dcfce7;font-size:11px;line-height:1.2;">
                <td style="padding:4px 8px 4px 34px; color:#15803d; font-weight:600;">
                    ${_comprasEscHTML(productoLimpio)}
                </td>
                <td style="padding:4px 8px;text-align:center;color:#334155;">${piezasCxp} pza(s)</td>
                <td colspan="2" style="padding:4px 8px;text-align:right;color:#15803d;font-weight:bold;">${dinero(p.monto || 0)}</td>
                <td colspan="2" style="padding:4px 8px;text-align:right;color:#334155;">${_comprasEscHTML(_comprasFechaVista(p.fecha || p.fechaIso || p.fechaAbonoIso, '-'))}</td>
            </tr>`).join('');
        }).join('');

        const anticipo = _consigAnticipoLectura(f);
        return `
            <tr style="background:#f1f5f9;font-weight:bold;border-top:2px solid #cbd5e1;border-bottom:1px solid #cbd5e1;font-size:11px;line-height:1.2;">
                <td style="padding:6px 8px; color:#1e293b;">
                    <span style="color:#475569;">📄</span> Folio: ${_comprasEscHTML(f.folioOrigen)}
                    <br><small style="color:#64748b; font-weight:normal;">Proveedor: ${_comprasEscHTML(f.proveedor)}</small>
                </td>
                <td style="padding:6px 8px; text-align:right; color:#0f172a;">${dinero(f.compraOriginal)}</td>
                <td style="padding:6px 8px; text-align:right; color:#d97706;">${dinero(f.vendidoReportado)}</td>
                <td style="padding:6px 8px; text-align:right; color:#16a34a;">${dinero(f.pagadoPorVentas)}</td>
                <td style="padding:6px 8px; text-align:right; color:#2563eb;">${dinero(anticipo.entregado)}<br><small style="color:#0e7490;font-size:10px;">Aplicado: ${dinero(anticipo.aplicado)}</small><br><small style="color:#64748b;font-size:10px;">Disp: ${dinero(anticipo.disponibleDirecto)}</small>${anticipo.lineaGlobal}</td>
                <td style="padding:6px 8px; text-align:right; color:#be123c;">${dinero(f.saldoNeto)}</td>
            </tr>
            ${itemsHtml}
            ${anticiposHtml}
            ${cxpHtml}
        `;
    }).join('');

    const bloquesConsignacion = foliosEstado.map(f => {
        const productos = _comprasAsegurarArray(f.consignaciones).map(c => {
            const cantTotal = Number(c.cantidadTotal || 0);
            const cantPendiente = Number(c.cantidadPendiente || 0);
            const cantVendida = Math.max(0, cantTotal - cantPendiente);
            const variante = _consigValorPublico(c.color);
            return `
                <div style="border:1px solid #dbeafe;border-radius:9px;padding:9px;background:#eff6ff;break-inside:avoid;box-shadow:0 1px 2px rgba(15,23,42,.04);">
                    <div style="font-size:13px;font-weight:900;color:#1d4ed8;line-height:1.2;overflow-wrap:anywhere;">${_comprasEscHTML(c.producto || 'Producto')}</div>
                    <div style="display:grid;grid-template-columns:minmax(0,1fr) auto auto auto auto;gap:10px;align-items:center;margin-top:6px;font-size:12px;">
                    <span style="color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${_comprasEscHTML(variante)}</span>
                    <span style="color:#475569;">Costo <b style="color:#0f172a;">${dinero(c.costoUnitario)}</b></span>
                    <span style="color:#475569;">Stock <b style="color:#0f172a;">${cantPendiente}/${cantTotal} u</b></span>
                    <span style="color:#475569;">Vend. <b style="color:#b45309;">${cantVendida} u</b></span>
                    <strong style="text-align:right;color:#1d4ed8;font-size:13px;white-space:nowrap;">${dinero(_consigImporte(c))}</strong>
                    </div>
                </div>`;
        }).join('');

        // 📅 Más reciente primero, igual que el resto de los documentos.
        const anticiposBloque = _comprasAsegurarArray(f.anticipos).slice().sort((a, b) => _consigFechaOrdenDoc(b.fecha || b.fechaStr) - _consigFechaOrdenDoc(a.fecha || a.fechaStr)).map(a => `<div style="display:grid;grid-template-columns:1fr auto;gap:10px;font-size:12px;border-top:1px solid #ddd6fe;padding:6px 0;color:#6d28d9;"><span>${_comprasEscHTML(_comprasFechaVista(a.fecha || a.fechaStr, '-'))}</span><strong>${dinero(a.monto || 0)}</strong></div>`).join('');
        const ventasBloque = _comprasAsegurarArray(f.cuentasCxp).slice().sort((a, b) => _consigFechaOrdenDoc(b.fecha || b.fechaISO || b.fechaIso) - _consigFechaOrdenDoc(a.fecha || a.fechaISO || a.fechaIso)).map(cxp => {
                const pagos = _consigPagosRealesCxp(cxp).slice().sort((a, b) => _consigFechaOrdenDoc(b.fecha || b.fechaIso || b.fechaAbonoIso) - _consigFechaOrdenDoc(a.fecha || a.fechaIso || a.fechaAbonoIso));
                const productoLimpio = _consigProductoCxp(cxp);
                const piezasCxp = _consigPiezasCxp(cxp);
                return pagos.map(p => `<div style="display:grid;grid-template-columns:minmax(0,1fr) 56px auto 92px;gap:10px;font-size:12px;border-top:1px dashed #bbf7d0;padding:5px 0;color:#15803d;align-items:center;"><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${_comprasEscHTML(productoLimpio)}</span><span style="text-align:center;color:#334155;">${piezasCxp}</span><strong>${dinero(p.monto || 0)}</strong><span style="text-align:right;color:#334155;">${_comprasEscHTML(_comprasFechaVista(p.fecha || p.fechaIso || p.fechaAbonoIso, '-'))}</span></div>`).join('');
            }).join('');
        const subtotalProductos = _comprasAsegurarArray(f.consignaciones).reduce((s, c) => s + Number(_consigImporte(c) || 0), 0);
        const subtotalAnticipos = _comprasAsegurarArray(f.anticipos).reduce((s, a) => s + Number(a.monto || 0), 0);
        const subtotalVentas = _comprasAsegurarArray(f.cuentasCxp).reduce((s, cxp) => s + _consigTotalPagosRealesCxp(cxp), 0);
        const tituloBloque = scope === 'folio' ? '' : `<div style="background:#f8fafc;border-bottom:1px solid #dbe4ee;padding:8px 10px;"><strong style="font-size:14px;color:#0f172a;">Folio ${_comprasEscHTML(f.folioOrigen || '-')}</strong><span style="font-size:12px;color:#64748b;margin-left:8px;">${_comprasEscHTML(f.proveedor || '')}</span></div>`;

        return `
            <section style="border:1px solid #dbe4ee;border-radius:9px;margin:10px 0;overflow:hidden;background:#fff;">
                ${tituloBloque}
                <div style="display:grid;grid-template-columns:1fr;gap:9px;padding:10px;">${productos || '<div style="color:#94a3b8;">Sin productos.</div>'}</div>
                <div style="margin:0 10px 10px;padding:8px 10px;border-top:2px solid #1d4ed8;background:#eff6ff;border-radius:7px;text-align:right;font-size:13px;color:#1d4ed8;font-weight:900;">Subtotal productos: ${dinero(subtotalProductos)}</div>
                ${(anticiposBloque || ventasBloque) ? `<div style="display:grid;grid-template-columns:1fr;gap:12px;padding:0 10px 10px;">
                    <div style="border:1px solid #ddd6fe;border-radius:9px;padding:9px;background:#f5f3ff;"><div style="font-size:14px;font-weight:900;color:#6d28d9;margin-bottom:4px;">Anticipos</div>${anticiposBloque || '<div style="font-size:12px;color:#94a3b8;">Sin anticipos.</div>'}<div style="border-top:2px solid #c4b5fd;margin-top:6px;padding-top:6px;text-align:right;font-weight:900;color:#6d28d9;">Subtotal anticipos: ${dinero(subtotalAnticipos)}</div></div>
                    <div style="border:1px solid #bbf7d0;border-radius:9px;padding:9px;background:#f0fdf4;"><div style="font-size:14px;font-weight:900;color:#15803d;margin-bottom:4px;">Pagado por ventas</div>${ventasBloque || '<div style="font-size:12px;color:#94a3b8;">Sin ventas.</div>'}<div style="border-top:2px solid #86efac;margin-top:6px;padding-top:6px;text-align:right;font-weight:900;color:#15803d;">Subtotal pagado: ${dinero(subtotalVentas)}</div></div>
                </div>` : ''}
            </section>`;
    }).join('');

    const safeDomId = `panel-consignacion-print-${scope}-${String(key).replace(/[^a-zA-Z0-9_-]/g, '-')}`;

    const html = `
        <div id="${safeDomId}" style="background:#ffffff; padding:16px; color:#0f172a; font-family:Arial, sans-serif; box-sizing:border-box;">
            <div style="border-bottom:2px solid #0f766e; padding-bottom:9px; margin-bottom:12px; display:flex; justify-content:space-between; align-items:flex-start; gap:12px;">
                <div style="flex:1;">
                    <div style="display:flex; align-items:center; gap:10px; margin-bottom:4px;">
                        <img src="img/Logo.svg" alt="Logo" style="width:44px;height:44px;object-fit:contain;flex:0 0 44px;" onerror="this.style.display='none'">
                        <div style="display:flex;flex-direction:column;justify-content:center;min-height:44px;">
                            <div style="font-size:15px; font-weight:900; color:#0f766e; letter-spacing:-0.5px;">${empresaNombre.toUpperCase()}</div>
                            ${empresaDir ? `<div style="font-size:11px; color:#64748b; margin-top:1px;">${empresaDir}</div>` : ''}
                            ${empresaTel ? `<div style="font-size:11px; color:#64748b;">Tel/Cel: ${empresaTel}</div>` : ''}
                        </div>
                    </div>
                    <h2 style="margin:2px 0 0; color:#0f766e; font-size:16px; font-weight:800; letter-spacing:-0.5px;">${titulo}</h2>
                    <p style="margin:2px 0 0; color:#64748b; font-size:12px;">Filtro de Alcance: <strong style="color:#334155;">${scope.toUpperCase()}</strong></p>
                </div>
                <div style="text-align:right; min-width:180px;">
                    <button onclick="window.emitirEstadoCuentaProveedor('${scope}', '${key}', 'pdf')" style="background:#1e40af; border:none; color:white; padding:6px 12px; border-radius:6px; cursor:pointer; font-weight:bold; font-size:12px; margin-bottom:8px; margin-right:6px; box-shadow: 0 1px 2px rgba(0,0,0,0.1);">PDF</button>
                    <button id="btn-img-consig-${safeDomId}" onclick="window.descargarImagenEstadoCuentaConsignacion('${scope}', '${key}')" style="background:#047857; border:none; color:white; padding:6px 12px; border-radius:6px; cursor:pointer; font-weight:bold; font-size:12px; margin-bottom:8px; margin-right:6px; box-shadow: 0 1px 2px rgba(0,0,0,0.1);">Imagen</button>
                    <button onclick="window.emitirEstadoCuentaProveedor('${scope}', '${key}', 'ticket')" style="background:#7c3aed; border:none; color:white; padding:6px 12px; border-radius:6px; cursor:pointer; font-weight:bold; font-size:12px; margin-bottom:8px; margin-right:8px; box-shadow: 0 1px 2px rgba(0,0,0,0.1);">Ticket termico</button>
                    <button onclick="if(document.getElementById('panelEstadoConsignaciones')){document.getElementById('panelEstadoConsignaciones').innerHTML=''}else{document.querySelector('[data-modal=estado-consignaciones]')?.remove()}" style="background:#f1f5f9; border:1px solid #cbd5e1; color:#475569; padding:6px 12px; border-radius:6px; cursor:pointer; font-weight:bold; font-size:12px; margin-bottom:8px;">✕ Cerrar</button>
                    <p style="margin:0; color:#64748b; font-size:12px;">Fecha Emisión: <strong style="color:#334155;">${_comprasFechaVista(new Date())}</strong></p>
                </div>
            </div>
            ${bloquesConsignacion || '<div style="padding:16px;text-align:center;color:#94a3b8;">No hay registros.</div>'}
        </div>`;

    const panel = document.getElementById('panelEstadoConsignaciones');
    if (panel) { panel.innerHTML = html; panel.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    else { document.body.insertAdjacentHTML('beforeend', `<div data-modal="estado-consignaciones" style="position:fixed; inset:0; background:rgba(15,23,42,0.6); backdrop-filter:blur(4px); z-index:10001; display:flex; justify-content:center; align-items:flex-start; padding:20px; overflow-y:auto;"><div style="max-width:1120px; width:100%; background:#ffffff; border-radius:12px; overflow:hidden;">${html}</div></div>`); }
};

window.descargarImagenEstadoCuentaConsignacion = function(scope = 'actual', key = '') {
    const state = _consigUiState();
    if (scope === 'actual') {
        if (state.folioKey) { scope = 'folio'; key = state.folioKey; }
        else if (state.proveedorKey) { scope = 'proveedor'; key = state.proveedorKey; }
        else { scope = 'global'; key = ''; }
    }

    const safeDomId = `panel-consignacion-print-${scope}-${String(key).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const origen = document.getElementById(safeDomId);
    if (!origen) return alert('Abre primero el estado de cuenta de consignacion.');

    const btn = document.getElementById(`btn-img-consig-${safeDomId}`);
    const textoOriginal = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Generando...'; }

    // 📱 Motor único (ImagenService): una columna de 390px + compartir / carpeta / descarga.
    if (window.ImagenService) {
        const copia = origen.cloneNode(true);
        copia.querySelectorAll('button, script, .no-print').forEach(el => el.remove());
        copia.removeAttribute('id');
        const nombreImg = `estado_consignacion_${scope}_${String(key || 'general').replace(/[^\w-]+/g, '_')}`;
        window.ImagenService.renderDocumento(copia.outerHTML, { titulo: 'Estado de consignación' })
            .then(lienzo => window.ImagenService.entregar(lienzo, nombreImg, {
                titulo: 'Estado de consignación',
                categoria: 'Estado de cuenta consignación'
            }))
            .catch(err => {
                console.error('Error imagen consignación:', err);
                alert('No se pudo generar la imagen. Intenta con PDF / ticket.');
            })
            .finally(() => { if (btn) { btn.disabled = false; btn.textContent = textoOriginal || 'Guardar imagen'; } });
        return;
    }

    _cargarHtml2CanvasEstadoProveedor(() => {
        const clone = origen.cloneNode(true);
        clone.querySelectorAll('button, script, .no-print').forEach(el => el.remove());
        // 📱 720px (formato tablet), igual que Estado de Cuenta Cliente.
        // Antes se forzaba un mínimo de 960px (hoja ancha); con las
        // rejillas de este documento ya en una sola columna, 720px es
        // legible sin saturar la vista.
        clone.style.width = '720px';
        clone.style.background = '#ffffff';

        const wrap = document.createElement('div');
        wrap.style.position = 'fixed'; wrap.style.left = '-12000px'; wrap.style.top = '0'; wrap.style.background = '#ffffff'; wrap.style.padding = '0';
        wrap.appendChild(clone);
        document.body.appendChild(wrap);

        html2canvas(clone, { scale: 2, backgroundColor: '#ffffff', useCORS: true, allowTaint: false, logging: false }).then(canvas => {
            const link = document.createElement('a');
            const nombre = `estado_consignacion_${scope}_${String(key || 'general').replace(/[^\w-]+/g, '_')}.png`;
            link.download = nombre;
            link.href = canvas.toDataURL('image/png');
            link.click();
        }).catch(err => {
            console.error('Error generando imagen de consignacion:', err);
            alert('No se pudo generar la imagen. Intenta con PDF.');
        }).finally(() => {
            wrap.remove();
            if (btn) { btn.disabled = false; btn.textContent = textoOriginal || 'Imagen'; }
        });
    });
};

window.emitirEstadoCuentaProveedor = function(scope = 'actual', key = '', modo = 'documento') {
    const resumen = _consigResumenGlobal();
    const state = _consigUiState();
    
    if (scope === 'actual') {
        if (state.folioKey) { scope = 'folio'; key = state.folioKey; }
        else if (state.proveedorKey) { scope = 'proveedor'; key = state.proveedorKey; }
        else { scope = 'global'; }
    }
    
    const folio = scope === 'folio' ? resumen.folios.find(f => f.key === key) : null;
    const grupo = scope === 'proveedor' ? resumen.grupos.find(g => g.key === key) : (folio ? resumen.grupos.find(g => g.key === folio.proveedorKey) : null);

    const base = folio || grupo || {
        compraOriginal: resumen.grupos.reduce((s, g) => s + g.compraOriginal, 0),
        vendidoReportado: resumen.grupos.reduce((s, g) => s + g.vendidoReportado, 0),
        pagadoPorVentas: resumen.grupos.reduce((s, g) => s + g.pagadoPorVentas, 0),
        anticiposTotal: resumen.grupos.reduce((s, g) => s + g.anticiposTotal, 0),
        anticiposAplicados: 0,
        creditoAnticipos: resumen.grupos.reduce((s, g) => s + Number(g.creditoAnticipos ?? Math.max(Number(g.anticiposTotal || 0), Number(g.anticiposAplicados || 0))), 0),
        saldoNeto: resumen.grupos.reduce((s, g) => s + g.saldoNeto, 0),
        folios: resumen.folios,
        proveedor: 'Todos los Proveedores'
    };

    const proveedorNombre = folio ? folio.proveedor : (grupo ? grupo.proveedor : 'Estado General');
    const foliosEstado = folio ? [folio] : (grupo ? grupo.folios : resumen.folios);
    const tituloDocumento = folio ? `Folio ${folio.folioOrigen || folio.folio || key}` : (grupo ? `Proveedor ${proveedorNombre}` : 'Estado general');
    const nombreArchivo = `estado_consignacion_${String(tituloDocumento).replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'general'}`;
    const cfgEmpresa = StorageService.get('configEmpresa', {}) || {};
    const empresaNombre = cfgEmpresa.nombre || 'Mueblería Mi Pueblito';

    const productosConsignacionHtml = foliosEstado.map(f => {
        const productoCards = _comprasAsegurarArray(f.consignaciones).map(c => {
            const cantTotal = Number(c.cantidadTotal || 0);
            const cantPendiente = Number(c.cantidadPendiente || 0);
            const cantVendida = Math.max(0, cantTotal - cantPendiente);
            return `
                <div class="prod-card">
                    <div class="prod-title">${_comprasEscHTML(c.producto || 'Producto')}</div>
                    <div class="prod-meta">${_comprasEscHTML(_consigValorPublico(c.color))}</div>
                    <div class="prod-data">Costo <b>${dinero(c.costoUnitario)}</b></div>
                    <div class="prod-data">Stock <b>${cantPendiente}/${cantTotal} u</b></div>
                    <div class="prod-data">Vend. <b>${cantVendida} u</b></div>
                    <div class="prod-total">${dinero(_consigImporte(c))}</div>
                </div>`;
        }).join('');
        const subtotalProductos = _comprasAsegurarArray(f.consignaciones).reduce((s, c) => s + Number(_consigImporte(c) || 0), 0);
        return `<section class="folio-card">${scope === 'folio' ? '' : `<div class="folio-head"><div><strong>Folio ${_comprasEscHTML(f.folioOrigen || '-')}</strong><span>${_comprasEscHTML(f.proveedor || proveedorNombre)}</span></div></div>`}<div class="prod-grid">${productoCards || '<div class="empty-block">Sin productos.</div>'}</div><div class="block-subtotal product-subtotal">Subtotal: ${dinero(subtotalProductos)}</div></section>`;
    }).join('');

    const htmlDocumento = `
    <!DOCTYPE html>
    <html lang="es">
    <head>
        <meta charset="UTF-8">
        <title>Estado de Cuenta Comercial</title>
        <style>
            @page { size: letter portrait; margin: 8mm; }
            body { font-family: Arial, sans-serif; color: #0f172a; margin: 0; padding: 0; font-size: 12px; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            .tabla-estructura { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
            .folio-card { border: 1px solid #dbe4ee; border-radius: 6px; margin: 7px 0; page-break-inside: avoid; overflow: hidden; }
            .folio-head { display: grid; grid-template-columns: 1.2fr 2fr; gap: 6px; background: #f8fafc; padding: 6px 8px; border-bottom: 1px solid #dbe4ee; }
            .prod-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 7px; }
            .prod-card { border: 1px solid #dbeafe; border-radius: 7px; padding: 8px; background: #eff6ff; display:grid; grid-template-columns:minmax(0,1.6fr) minmax(48px,.45fr) minmax(86px,.7fr) minmax(78px,.65fr) minmax(68px,.55fr) minmax(88px,.75fr); gap:7px; align-items:center; }
            .prod-title { font-weight: 900; color: #1d4ed8; font-size: 12.5px; overflow-wrap:anywhere; }
            .prod-data { color: #475569; font-size: 11px; white-space: nowrap; }
            .prod-total { text-align: right; color: #1d4ed8; font-weight: 900; }
            .block-subtotal { margin: 0 7px 7px; padding: 7px 8px; background: #eff6ff; color: #1d4ed8; border-radius: 5px; text-align: right; font-weight: 900; font-size: 12px; }
            .linea-firma { border-top: 1px solid #94a3b8; margin-top: 22px; padding-top: 4px; font-weight: bold; color: #334155; font-size: 10.5px; }
        </style>
    </head>
    <body>
        <table class="tabla-estructura">
            <tr>
                <td style="width: 55%;"><div style="font-size: 15px; font-weight: bold; color: #0f766e;">${empresaNombre.toUpperCase()}</div></td>
                <td style="text-align: right; width: 45%;">
                    <div style="font-size: 12px; font-weight: bold; text-transform: uppercase;">Estado de Cuenta Comercial</div>
                    <div style="font-size: 9.5px; color: #475569; margin-top: 2px;"><b>Proveedor:</b> ${_comprasEscHTML(proveedorNombre)}<br><b>Fecha:</b> ${_comprasFechaVista(new Date())}</div>
                </td>
            </tr>
        </table>
        <div style="font-size: 12.5px; font-weight: 900; color: #334155; margin-bottom: 5px;">Productos en consignacion</div>
        ${productosConsignacionHtml || '<div style="color: #94a3b8; text-align: center; padding: 8px;">Sin productos en consignacion.</div>'}
        <table class="tabla-estructura" style="margin-top: 20px;">
            <tr>
                <td style="width: 45%; text-align: center;"><div class="linea-firma">${empresaNombre}</div><div style="font-size: 9.5px; color: #64748b;">Representante Comercial</div></td>
                <td style="width: 10%;"></td>
                <td style="width: 45%; text-align: center;"><div class="linea-firma">Firma de Conformidad</div><div style="font-size: 9.5px; color: #64748b;">Acreedor / Proveedor</div></td>
            </tr>
        </table>
    </body>
    </html>`;

    if (modo === 'ticket' && window.TicketService?.openThermal) {
        const bodyMatch = htmlDocumento.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
        window.TicketService.openThermal({ title: `Estado consignacion ${tituloDocumento}`, filename: nombreArchivo, body: bodyMatch ? bodyMatch[1] : htmlDocumento });
        return;
    }

    if (window.TicketService?.openDocument) {
        window.TicketService.openDocument(htmlDocumento, { title: `Estado consignacion ${tituloDocumento}`, filename: nombreArchivo, pageSize: 'letter', autoPrint: modo === 'pdf', autoImage: modo === 'imagen' });
        return;
    }
    const ventanaNueva = window.open('', '_blank');
    ventanaNueva.document.open();
    ventanaNueva.document.write(htmlDocumento);
    ventanaNueva.document.close();
};

window.abrirModalPagoConsignacionGrupo = function(consignacionId) {
    const consignacion = _getConsignacionesActivas().find(c => String(c.id || c.consignacionId || '') === String(consignacionId));
    const cxpsPendientes = _consigCxpsPendientesPorConsignacion(consignacionId);
    const saldo = _consigSaldoCxps(cxpsPendientes);
    if (!cxpsPendientes.length || saldo <= 0.01) return alert("No hay ventas pendientes de pago para este producto.");

    const piezas = _consigPiezasCxps(cxpsPendientes);
    const selectorCuentasHtml = window._buildSelectorCuentas('cuentaPagoConsig', false);
    const proveedorGrupo = consignacion?.proveedor || cxpsPendientes[0]?.proveedor || '';
    const proveedorIdGrupo = consignacion?.proveedorId ?? cxpsPendientes[0]?.proveedorId ?? null;
    const anticipoDisponible = _consigAnticipoDisponibleProveedor(proveedorGrupo, proveedorIdGrupo);
    const anticipoDefault = Math.min(anticipoDisponible, saldo);
    const filasCxP = cxpsPendientes.map(cxp => `
        <tr style="border-bottom:1px solid #e2e8f0;">
            <td style="padding:8px;">${_comprasEscHTML(cxp.folioVentaAsociada || cxp.folioOrigen || cxp.id || '-')}</td>
            <td style="padding:8px;text-align:center;">${_consigPiezasCxp(cxp)}</td>
            <td style="padding:8px;text-align:right;font-weight:bold;">${dinero(Number(cxp.saldoPendiente ?? cxp.saldo ?? 0) || 0)}</td>
        </tr>`).join('');

    const modalHtml = `
    <div id="modalPagoConsig" style="position:fixed; inset:0; background:rgba(15,23,42,0.8); backdrop-filter:blur(3px); display:flex; justify-content:center; align-items:center; z-index:100000;">
        <div style="background:white; padding:30px; border-radius:15px; width:90%; max-width:620px; max-height:90vh; overflow-y:auto; box-shadow:0 25px 50px -12px rgba(0,0,0,0.25);">
            <h2 style="margin-top:0; color:#0f766e;">Pagar ventas de consignacion</h2>
            <div style="background:#f8f9fa; padding:15px; border-radius:8px; margin-bottom:16px;">
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                    <div><small style="color:#718096;">Producto</small><br><strong>${_comprasEscHTML(consignacion?.producto || _consigProductoCxp(cxpsPendientes[0]) || '-')}</strong><br><small style="color:#64748b;">${cxpsPendientes.length} venta(s), ${piezas} pieza(s)</small></div>
                    <div><small style="color:#718096;">Total a pagar</small><br><strong style="color:#e74c3c; font-size:20px;">${dinero(saldo)}</strong></div>
                </div>
            </div>
            <div style="overflow:auto; margin-bottom:16px; border:1px solid #e2e8f0; border-radius:8px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                    <thead style="background:#f8fafc;color:#475569;"><tr><th style="padding:8px;text-align:left;">Venta / reporte</th><th style="padding:8px;text-align:center;">Pzas</th><th style="padding:8px;text-align:right;">Saldo</th></tr></thead>
                    <tbody>${filasCxP}</tbody>
                </table>
            </div>
            ${anticipoDisponible > 0.01 ? `
            <div style="background:#ecfdf5; border:1px solid #10b981; border-radius:10px; padding:14px; margin-bottom:18px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                    <div>
                        <div style="font-size:13px; font-weight:bold; color:#065f46;">💰 Anticipo con ${_comprasEscHTML(proveedorGrupo || 'este proveedor')}</div>
                        <div style="font-size:12px; color:#047857;">Disponible: ${dinero(anticipoDisponible)} — se descuenta del pago, sin mover dinero de caja.</div>
                    </div>
                    <div>
                        <label style="font-size:11px; font-weight:bold; color:#065f46; display:block; margin-bottom:4px;">APLICAR AHORA</label>
                        <input type="number" id="montoAnticipoConsig" min="0" max="${anticipoDefault}" value="${anticipoDefault.toFixed(2)}" step="0.01" oninput="window._consigRecalcularPagoAnticipo(${saldo})" style="width:130px; padding:8px; border:1px solid #10b981; border-radius:6px; text-align:right;">
                    </div>
                </div>
            </div>` : ''}
            <div style="margin-bottom:20px;">
                <label style="font-weight:bold; display:block; margin-bottom:8px;">Monto del pago en efectivo/banco ($):</label>
                <input type="number" id="montoPagoConsig" value="${(saldo - anticipoDefault).toFixed(2)}" max="${saldo}" step="0.01" style="width:100%; padding:12px; font-size:16px; border:2px solid #3498db; border-radius:6px; box-sizing:border-box;">
            </div>
            <div style="margin-bottom:24px;">
                <label style="font-weight:bold; display:block; margin-bottom:8px;">De donde sale el dinero</label>
                ${selectorCuentasHtml}
            </div>
            <div style="display:flex; gap:10px;">
                <button onclick="this.disabled=true; this.textContent='Registrando...'; window.ejecutarPagoConsigGrupo('${String(consignacionId).replace(/'/g, "\\'")}', this)" style="flex:1; padding:12px; background:#27ae60; color:white; border:none; border-radius:6px; cursor:pointer; font-weight:bold; font-size:14px;">Registrar pago total</button>
                <button onclick="document.getElementById('modalPagoConsig').remove()" style="flex:1; padding:12px; background:#e74c3c; color:white; border:none; border-radius:6px; cursor:pointer; font-weight:bold; font-size:14px;">Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHtml);
};

window.ejecutarPagoConsigGrupo = function(consignacionId, btn = null) {
    const reactivarBoton = () => { if (!btn) return; btn.disabled = false; btn.textContent = 'Registrar pago total'; };
    const monto = parseFloat(document.getElementById('montoPagoConsig')?.value) || 0;
    const inputAnticipo = document.getElementById('montoAnticipoConsig');
    const montoAnticipoPedido = inputAnticipo ? Math.max(0, parseFloat(inputAnticipo.value) || 0) : 0;
    const selector = document.getElementById('cuentaPagoConsig');
    const requiereCuenta = monto > 0.01;
    if (requiereCuenta && (!selector || !selector.value)) { reactivarBoton(); return alert("Selecciona la cuenta de pago."); }

    let cxps = StorageService.get("cuentasPorPagar", []) || [];
    const pendientes = cxps.filter(cx => cx?.origenConsignacion && String(cx.consignacionId || '') === String(consignacionId) && !_consigCxpLiquidada(cx)).sort((a, b) => String(a.fechaIso || a.fecha || '').localeCompare(String(b.fechaIso || b.fecha || '')));
    const saldoTotal = _consigSaldoCxps(pendientes);
    
    if (!pendientes.length || saldoTotal <= 0.01) {
        document.getElementById('modalPagoConsig')?.remove();
        if (typeof abrirGestorConsignaciones === 'function') abrirGestorConsignaciones();
        return alert("Estas ventas ya fueron pagadas. No se duplico el egreso.");
    }

    const proveedorGrupo = pendientes[0]?.proveedor || '';
    const proveedorIdGrupo = pendientes[0]?.proveedorId ?? null;
    const anticipoDisponible = _consigAnticipoDisponibleProveedor(proveedorGrupo, proveedorIdGrupo);
    const montoAnticipoAplicar = Math.min(montoAnticipoPedido, anticipoDisponible, saldoTotal);
    const totalCubierto = monto + montoAnticipoAplicar;

    if (totalCubierto <= 0.01 || totalCubierto > saldoTotal + 0.01) { reactivarBoton(); return alert("Monto invalido o excede el total pendiente."); }

    const cuentaId = selector ? selector.value : null;
    const cuentaNombreCompleto = selector ? (selector.options[selector.selectedIndex]?.text || cuentaId) : '';
    const cuentaNombreLimpio = cuentaNombreCompleto.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]\s?/g, '').trim();
    const fechaIso = window.localISO ? window.localISO(new Date()) : new Date().toISOString();
    const referenciaPago = `PCON-GRUPO-${consignacionId}`;
    const idOperacionPago = `PAGO-CONSIG-GRUPO-${consignacionId}-${Date.now()}`;
    const productoNombre = _consigProductoCxp(pendientes[0]) || 'Consignacion';

    if (monto > 0.01) {
        const egresoOk = window._egresarCuenta({ monto, cuentaId, etiqueta: cuentaNombreLimpio, concepto: `[Pago Consig] - ${productoNombre} (${pendientes.length} venta(s))`, referencia: referenciaPago, idOperacion: idOperacionPago, fecha: fechaIso });
        if (egresoOk === false) { reactivarBoton(); return; }
    }

    let restanteEfectivo = monto;
    let restanteAnticipo = montoAnticipoAplicar;
    let aplicadoTotal = 0;
    cxps = cxps.map(cxp => {
        if ((restanteEfectivo <= 0.01 && restanteAnticipo <= 0.01) || !cxp?.origenConsignacion || String(cxp.consignacionId || '') !== String(consignacionId) || _consigCxpLiquidada(cxp)) return cxp;
        const saldoCxp = Number(cxp.saldoPendiente ?? cxp.saldo ?? 0) || 0;
        if (saldoCxp <= 0.01) return cxp;
        cxp.abonos = _comprasAsegurarArray(cxp.abonos || []);
        let saldoRestanteCxp = saldoCxp;

        const aplicadoAnticipo = Math.min(restanteAnticipo, saldoRestanteCxp);
        if (aplicadoAnticipo > 0.01) {
            restanteAnticipo -= aplicadoAnticipo; saldoRestanteCxp -= aplicadoAnticipo; aplicadoTotal += aplicadoAnticipo;
            cxp.abonos.push({ id: Date.now() + Math.random(), idOperacion: `${idOperacionPago}-ANT`, referencia: referenciaPago, fecha: fechaIso, monto: aplicadoAnticipo, cuenta: 'Anticipo consignacion', nota: `Anticipo aplicado a liquidacion agrupada (${consignacionId})` });
        }

        const aplicadoEfectivo = Math.min(restanteEfectivo, saldoRestanteCxp);
        if (aplicadoEfectivo > 0.01) {
            restanteEfectivo -= aplicadoEfectivo; saldoRestanteCxp -= aplicadoEfectivo; aplicadoTotal += aplicadoEfectivo;
            cxp.abonos.push({ id: Date.now() + Math.random(), idOperacion: idOperacionPago, referencia: referenciaPago, fecha: fechaIso, monto: aplicadoEfectivo, cuenta: cuentaNombreLimpio, cuentaId, nota: "Liquidacion agrupada de consignacion" });
        }

        cxp.saldoPendiente = Math.max(0, saldoRestanteCxp);
        cxp.saldo = cxp.saldoPendiente;
        if (cxp.saldoPendiente <= 0.01) { cxp.estatus = "Liquidado"; cxp.estado = "Liquidado"; cxp.liquidado = true; cxp.pagado = true; }
        return cxp;
    });
    StorageService.set("cuentasPorPagar", cxps);

    let consigArr = StorageService.get("consignacionesActivas", []) || [];
    const cIdx = consigArr.findIndex(x => String(x.id || x.consignacionId || '') === String(consignacionId));
    if (cIdx !== -1) {
        consigArr[cIdx].montoTransferido = Math.max(0, Number(consigArr[cIdx].montoTransferido || 0) - aplicadoTotal);
        StorageService.set("consignacionesActivas", consigArr);
    }
    if (montoAnticipoAplicar > 0.01) _consigRegistrarAnticipoAplicado(consignacionId, montoAnticipoAplicar);

    document.getElementById('modalPagoConsig')?.remove();
    const mensajePartes = [];
    if (monto > 0.01) mensajePartes.push(`${dinero(monto)} desde ${cuentaNombreLimpio}`);
    if (montoAnticipoAplicar > 0.01) mensajePartes.push(`${dinero(montoAnticipoAplicar)} de anticipo`);
    alert(`Pago aplicado por ${mensajePartes.join(' + ')}.`);
    if (typeof renderCuentasPorPagar === 'function') renderCuentasPorPagar();
    if (typeof abrirGestorConsignaciones === 'function') abrirGestorConsignaciones();
};

window.abrirModalPagoConsignacion = function(cxpId) {
    let cxps = StorageService.get("cuentasPorPagar", []) || [];
    const cxpItem = cxps.find(c => String(c.id) === String(cxpId));
    if (!cxpItem) return alert("No se localizó la liquidación.");

    const saldo = Number(cxpItem.saldoPendiente ?? cxpItem.saldo ?? 0);
    if (_consigCxpLiquidada(cxpItem)) return alert("Esta liquidación ya fue completada.");

    const selectorCuentasHtml = window._buildSelectorCuentas('cuentaPagoConsig', false);
    const anticipoDisponible = _consigAnticipoDisponibleProveedor(cxpItem.proveedor, cxpItem.proveedorId);
    const anticipoDefault = Math.min(anticipoDisponible, saldo);

    const modalHtml = `
    <div id="modalPagoConsig" style="position:fixed; inset:0; background:rgba(15,23,42,0.8); backdrop-filter:blur(3px); display:flex; justify-content:center; align-items:center; z-index:100000;">
        <div style="background:white; padding:30px; border-radius:15px; width:90%; max-width:550px; max-height:90vh; overflow-y:auto; box-shadow:0 25px 50px -12px rgba(0,0,0,0.25);">
            <h2 style="margin-top:0; color:#0f766e;">💵 Pagar Venta de Consignación</h2>
            <div style="background:#f8f9fa; padding:15px; border-radius:8px; margin-bottom:20px;">
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                    <div><small style="color:#718096;">Producto / Referencia</small><br><strong>${_comprasEscHTML(_consigProductoCxp(cxpItem))}</strong></div>
                    <div><small style="color:#718096;">Saldo Exigible</small><br><strong style="color:#e74c3c; font-size:20px;">${dinero(saldo)}</strong></div>
                </div>
            </div>
            ${anticipoDisponible > 0.01 ? `
            <div style="background:#ecfdf5; border:1px solid #10b981; border-radius:10px; padding:14px; margin-bottom:18px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                    <div>
                        <div style="font-size:13px; font-weight:bold; color:#065f46;">💰 Anticipo con ${_comprasEscHTML(cxpItem.proveedor || 'este proveedor')}</div>
                        <div style="font-size:12px; color:#047857;">Disponible: ${dinero(anticipoDisponible)} — se descuenta del pago, sin mover dinero de caja.</div>
                    </div>
                    <div>
                        <label style="font-size:11px; font-weight:bold; color:#065f46; display:block; margin-bottom:4px;">APLICAR AHORA</label>
                        <input type="number" id="montoAnticipoConsig" min="0" max="${anticipoDefault}" value="${anticipoDefault.toFixed(2)}" step="0.01" oninput="window._consigRecalcularPagoAnticipo(${saldo})" style="width:130px; padding:8px; border:1px solid #10b981; border-radius:6px; text-align:right;">
                    </div>
                </div>
            </div>` : ''}
            <div style="margin-bottom:20px;">
                <label style="font-weight:bold; display:block; margin-bottom:8px;">Monto del pago en efectivo/banco ($):</label>
                <input type="number" id="montoPagoConsig" value="${(saldo - anticipoDefault).toFixed(2)}" max="${saldo}" step="0.01" style="width:100%; padding:12px; font-size:16px; border:2px solid #3498db; border-radius:6px; box-sizing:border-box;">
            </div>
            <div style="margin-bottom:24px;">
                <label style="font-weight:bold; display:block; margin-bottom:8px;">💳 ¿De dónde sale el dinero?</label>
                ${selectorCuentasHtml}
            </div>
            <div style="display:flex; gap:10px;">
                <button onclick="this.disabled=true; this.textContent='Registrando...'; window.ejecutarPagoConsig('${cxpId}', this)" style="flex:1; padding:12px; background:#27ae60; color:white; border:none; border-radius:6px; cursor:pointer; font-weight:bold; font-size:14px;">✅ Registrar Pago</button>
                <button onclick="document.getElementById('modalPagoConsig').remove()" style="flex:1; padding:12px; background:#e74c3c; color:white; border:none; border-radius:6px; cursor:pointer; font-weight:bold; font-size:14px;">✕ Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHtml);
};

// Recalcula el "Monto del pago en efectivo/banco" cuando cambia cuanto
// anticipo se quiere aplicar, para que anticipo + efectivo nunca superen el saldo.
window._consigRecalcularPagoAnticipo = function(saldo) {
    const inputAnticipo = document.getElementById('montoAnticipoConsig');
    const inputPago = document.getElementById('montoPagoConsig');
    if (!inputAnticipo || !inputPago) return;
    const maxAnticipo = parseFloat(inputAnticipo.max) || 0;
    let anticipo = Math.min(Math.max(0, parseFloat(inputAnticipo.value) || 0), maxAnticipo, saldo);
    if (Math.abs((parseFloat(inputAnticipo.value) || 0) - anticipo) > 0.01) inputAnticipo.value = anticipo.toFixed(2);
    inputPago.value = Math.max(0, saldo - anticipo).toFixed(2);
    inputPago.max = Math.max(0, saldo - anticipo).toFixed(2);
};

window.ejecutarPagoConsig = function(cxpId, btn = null) {
    const reactivarBoton = () => { if (!btn) return; btn.disabled = false; btn.textContent = 'Registrar Pago'; };
    const monto = parseFloat(document.getElementById('montoPagoConsig')?.value) || 0;
    const inputAnticipo = document.getElementById('montoAnticipoConsig');
    const montoAnticipo = inputAnticipo ? Math.max(0, parseFloat(inputAnticipo.value) || 0) : 0;
    const requiereCuenta = monto > 0.01;
    const selector = document.getElementById('cuentaPagoConsig');
    if (requiereCuenta && (!selector || !selector.value)) { reactivarBoton(); return alert("Selecciona la cuenta de pago."); }
    const cuentaId = selector ? selector.value : null;
    const cuentaNombreCompleto = selector ? (selector.options[selector.selectedIndex]?.text || cuentaId) : '';
    const cuentaNombreLimpio = cuentaNombreCompleto.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]\s?/g, '').trim();

    let cxps = StorageService.get("cuentasPorPagar", []) || [];
    const idx = cxps.findIndex(c => String(c.id) === String(cxpId));
    if (idx === -1) { document.getElementById('modalPagoConsig')?.remove(); return alert("Esta liquidacion ya no existe."); }
    
    const cxpItem = cxps[idx];
    const saldoPendiente = Number(cxpItem.saldoPendiente ?? cxpItem.saldo ?? 0);

    if (_consigCxpLiquidada(cxpItem)) {
        document.getElementById('modalPagoConsig')?.remove();
        if (typeof renderCuentasPorPagar === 'function') renderCuentasPorPagar();
        if (typeof abrirGestorConsignaciones === 'function') abrirGestorConsignaciones();
        return alert("Esta liquidacion ya fue pagada. No se duplico el egreso.");
    }

    const anticipoDisponible = _consigAnticipoDisponibleProveedor(cxpItem.proveedor, cxpItem.proveedorId);
    const montoAnticipoAplicar = Math.min(montoAnticipo, anticipoDisponible, saldoPendiente);
    const totalCubierto = monto + montoAnticipoAplicar;

    if (totalCubierto <= 0.01 || totalCubierto > saldoPendiente + 0.01) { reactivarBoton(); return alert("❌ Monto inválido o excede la deuda."); }

    const fechaIso = window.localISO ? window.localISO(new Date()) : new Date().toISOString();
    const referenciaPago = cxpItem.folioOrigen || `PCON-${cxpId}`;
    const idOperacionPago = `PAGO-CONSIG-${cxpId}-${Date.now()}`;

    if (monto > 0.01) {
        const egresoOk = window._egresarCuenta({ monto: monto, cuentaId: cuentaId, etiqueta: cuentaNombreLimpio, concepto: `[Pago Consig] - ${_consigProductoCxp(cxpItem)}`, referencia: referenciaPago, idOperacion: idOperacionPago, fecha: fechaIso });
        if (egresoOk === false) { reactivarBoton(); return; }
    }

    if (!cxpItem.abonos) cxpItem.abonos = [];
    if (monto > 0.01) {
        cxpItem.abonos.push({ id: Date.now(), idOperacion: idOperacionPago, referencia: referenciaPago, fecha: fechaIso, monto: monto, cuenta: cuentaNombreLimpio, cuentaId: cuentaId, nota: "Liquidación ejecutada desde CxP" });
    }
    if (montoAnticipoAplicar > 0.01) {
        cxpItem.abonos.push({ id: Date.now() + Math.random(), idOperacion: `${idOperacionPago}-ANT`, referencia: referenciaPago, fecha: fechaIso, monto: montoAnticipoAplicar, cuenta: 'Anticipo consignacion', nota: `Anticipo aplicado a liquidacion existente (${cxpItem.folioOrigen || cxpId})` });
    }

    cxpItem.saldoPendiente = Math.max(0, saldoPendiente - totalCubierto);
    cxpItem.saldo = cxpItem.saldoPendiente;

    if (cxpItem.saldoPendiente <= 0.01) {
        cxpItem.estatus = "Liquidado"; cxpItem.estado = "Liquidado"; cxpItem.liquidado = true; cxpItem.pagado = true;
    }
    StorageService.set("cuentasPorPagar", cxps);

    let consigArr = StorageService.get("consignacionesActivas", []) || [];
    const cIdx = consigArr.findIndex(x => String(x.id) === String(cxpItem.consignacionId));
    if (cIdx !== -1) {
        consigArr[cIdx].montoTransferido = Math.max(0, Number(consigArr[cIdx].montoTransferido || 0) - totalCubierto);
        StorageService.set("consignacionesActivas", consigArr);
    }
    if (montoAnticipoAplicar > 0.01) _consigRegistrarAnticipoAplicado(cxpItem.consignacionId, montoAnticipoAplicar);

    document.getElementById('modalPagoConsig').remove();
    const mensajePartes = [];
    if (monto > 0.01) mensajePartes.push(`${dinero(monto)} desde ${cuentaNombreLimpio}`);
    if (montoAnticipoAplicar > 0.01) mensajePartes.push(`${dinero(montoAnticipoAplicar)} de anticipo`);
    alert(`✅ Pago aplicado exitosamente: ${mensajePartes.join(' + ')}.`);

    if (typeof renderCuentasPorPagar === 'function') renderCuentasPorPagar();
    if (typeof abrirGestorConsignaciones === 'function') {
        const modalConsig = document.querySelector('[data-modal="gestor-consignaciones"]');
        if(modalConsig) abrirGestorConsignaciones();
    }
};
// ============================================================
// FIN DEL MÓDULO DE CONSIGNACIONES
// ============================================================
// 🔁 DEVOLUCIÓN DE COMPRAS NORMALES (no consignación)
// ------------------------------------------------------------
// A diferencia de la consignación (donde la mercancía nunca fue
// "tuya" hasta venderse), aquí la compra ya se recibió y ya se
// pagó o se debe. Devolver mercancía aquí implica:
//   1) Descontar el stock (misma función que consignación).
//   2) Si la compra tiene una CxP abierta con ese proveedor,
//      el importe devuelto abona esa deuda primero.
//   3) Lo que sobre (o el 100% si ya estaba pagada/liquidada)
//      se guarda como "saldo a favor" del proveedor — reutiliza
//      la tabla saldosFavorProveedores que YA existe y que ya se
//      puede aplicar automáticamente al registrar una Compra
//      Directa nueva. Aquí además se puede aplicar manualmente a
//      cualquier CxP abierta de ese proveedor (ver
//      aplicarSaldoFavorACxp), no solo a compras nuevas.
// ============================================================

function _devolucionCompraKey(art) {
    return String(art.idx);
}

// Extrae los artículos devolvibles de una compra normal, restando
// lo que ya se haya devuelto antes (compra.devolucionesCompra).
function _devolucionCompraArticulos(compra) {
    let lista = [];
    if (Array.isArray(compra.articulos) && compra.articulos.length > 0) {
        lista = compra.articulos;
    } else {
        const cant = parseFloat(compra.cantidad || 1);
        const totalC = parseFloat(compra.total || 0);
        lista = [{ producto: compra.producto || 'Mercancía General', cantidad: cant, costo: cant > 0 ? (totalC / cant) : totalC, productoId: compra.productoId || null }];
    }

    const yaDevuelto = new Map();
    (Array.isArray(compra.devolucionesCompra) ? compra.devolucionesCompra : []).forEach(d => {
        (d.items || []).forEach(it => {
            const k = String(it.idxOrigen ?? it.productoId ?? it.nombre ?? '');
            yaDevuelto.set(k, (yaDevuelto.get(k) || 0) + (Number(it.cantidad) || 0));
        });
    });

    return lista.map((art, idx) => {
        const cantidadOriginal = Number(art.cantidadRec ?? art.cantidad ?? art.cant ?? 1) || 1;
        const costoUnitario = Number(art.costo ?? art.costoUnitario ?? art.precioOriginal ?? 0) || 0;
        const nombre = art.nombre || art.producto || art.productoNombre || 'Artículo';
        const productoId = art.productoId || art.idProducto || null;
        const claveDevuelto = String(productoId || nombre);
        const devuelto = yaDevuelto.get(String(idx)) ?? yaDevuelto.get(claveDevuelto) ?? 0;
        const disponible = Math.max(0, cantidadOriginal - devuelto);
        return {
            idx, idxOrigen: idx, nombre, productoId,
            color: art.color || '', ubicacion: art.ubicacion || '',
            costoUnitario, cantidadOriginal, devuelto, disponible
        };
    }).filter(a => a.disponible > 0);
}

// Devuelve las compras (no consignación) que aún tienen algún artículo
// disponible para devolver, más recientes primero.
function _devolucionCompraElegibles() {
    const compras = StorageService.get('compras', []);
    return compras
        .filter(c => !c.esConsignacion)
        .map(compra => ({ compra, articulos: _devolucionCompraArticulos(compra) }))
        .filter(x => x.articulos.length > 0)
        .sort((a, b) => {
            const fa = Date.parse(a.compra.fechaISO || '') || Number(a.compra.id) || 0;
            const fb = Date.parse(b.compra.fechaISO || '') || Number(b.compra.id) || 0;
            return fb - fa;
        });
}

function abrirModalDevolucionCompra() {
    document.querySelector('[data-modal="buscar-devolucion-compra"]')?.remove();
    const elegibles = _devolucionCompraElegibles();

    const filas = elegibles.map(({ compra, articulos }) => {
        const totalPiezas = articulos.reduce((s, a) => s + a.disponible, 0);
        const resumenArt = articulos.slice(0, 3).map(a => a.nombre).join(', ') + (articulos.length > 3 ? '…' : '');
        const folioTxt = compra.folio || 'Sin folio';
        const provTxt = compra.proveedor || '-';
        const productosTxt = articulos.map(a => a.nombre).join(' | ');
        return `<div class="filaCompraDevolucion" data-folio="${_comprasEscHTML(folioTxt).toLowerCase()}" data-prov="${_comprasEscHTML(provTxt).toLowerCase()}" data-prod="${_comprasEscHTML(productosTxt).toLowerCase()}"
             onclick="buscarCompraDevolucion('${String(compra.id)}')"
             style="padding:12px;border:1px solid #e5e7eb;border-radius:8px;margin-bottom:8px;cursor:pointer;transition:background .15s;"
             onmouseover="this.style.background='#f8fafc'" onmouseout="this.style.background='white'">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
                <div>
                    <strong style="color:#0f172a;">${_comprasEscHTML(folioTxt)}</strong>
                    <span style="color:#64748b;font-size:12px;"> · ${_comprasEscHTML(provTxt)}</span><br>
                    <small style="color:#94a3b8;">${_comprasEscHTML(compra.fecha || '-')}</small>
                </div>
                <span style="background:#fee2e2;color:#b91c1c;padding:3px 9px;border-radius:9999px;font-size:12px;font-weight:bold;white-space:nowrap;">${totalPiezas} pza(s) disp.</span>
            </div>
            <div style="color:#64748b;font-size:12px;margin-top:6px;">${_comprasEscHTML(resumenArt)}</div>
        </div>`;
    }).join('');

    const html = `
    <div data-modal="buscar-devolucion-compra" style="position:fixed;inset:0;background:rgba(15,23,42,0.75);z-index:9500;display:flex;align-items:center;justify-content:center;padding:18px;">
        <div style="background:white;padding:24px;border-radius:12px;width:100%;max-width:560px;max-height:88vh;display:flex;flex-direction:column;box-shadow:0 10px 25px rgba(0,0,0,0.15);">
            <h2 style="margin-top:0;color:#b91c1c;">↩️ Devolución de Compra</h2>
            <p style="color:#64748b;font-size:13px;margin-bottom:12px;">Elige la compra a la que quieres devolver mercancía. Solo se muestran compras con artículos aún disponibles (no incluye consignación — esa se devuelve desde el Gestor de Consignaciones).</p>
            <input type="text" id="filtroDevolucionCompra" placeholder="🔎 Filtrar por folio, proveedor o producto..." style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;margin-bottom:12px;" oninput="_filtrarListaDevolucionCompra(this.value)">
            <div id="listaDevolucionCompra" style="overflow-y:auto;flex:1;">
                ${filas || '<div style="text-align:center;color:#94a3b8;padding:30px 0;">No hay compras con inventario disponible para devolver.</div>'}
            </div>
            <div style="text-align:center;margin-top:12px;">
                <span onclick="document.querySelector('[data-modal=&quot;buscar-devolucion-compra&quot;]').remove(); abrirDevolucionSinCompra();" style="color:#1e40af;font-size:12px;cursor:pointer;text-decoration:underline;">¿La compra es de antes de tener el sistema? Regístrala aquí →</span>
            </div>
            <button onclick="document.querySelector('[data-modal=&quot;buscar-devolucion-compra&quot;]').remove()" style="margin-top:10px;padding:11px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;">✕ Cerrar</button>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
    setTimeout(() => document.getElementById('filtroDevolucionCompra')?.focus(), 50);
}

function _filtrarListaDevolucionCompra(texto) {
    // Acepta múltiples palabras separadas por espacio; cada una debe matchear
    // en folio, proveedor o producto (no necesariamente en el mismo campo).
    const palabras = (texto || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    document.querySelectorAll('.filaCompraDevolucion').forEach(fila => {
        const folio = fila.getAttribute('data-folio') || '';
        const prov = fila.getAttribute('data-prov') || '';
        const prod = fila.getAttribute('data-prod') || '';
        const combinado = `${folio} ${prov} ${prod}`;
        const coincide = palabras.length === 0 || palabras.every(p => combinado.includes(p));
        fila.style.display = coincide ? '' : 'none';
    });
}

function buscarCompraDevolucion(compraId) {
    const compras = StorageService.get('compras', []);
    const compra = compras.find(c => String(c.id) === String(compraId));
    if (!compra) return alert('No se encontró la compra.');
    if (compra.esConsignacion) return alert('Esta compra fue recibida a consignación. Para devolver esa mercancía usa el "Gestor de Consignaciones", no esta herramienta.');

    const articulos = _devolucionCompraArticulos(compra);
    if (!articulos.length) return alert('Esta compra ya no tiene artículos disponibles para devolver (o ya se devolvió todo).');

    document.querySelector('[data-modal="buscar-devolucion-compra"]')?.remove();

    const filas = articulos.map(a => `<tr data-item="${_devolucionCompraKey(a)}">
        <td style="padding:8px;"><input type="checkbox" class="chkDevolucionCompra" value="${_devolucionCompraKey(a)}"></td>
        <td style="padding:8px;">${_comprasEscHTML(a.nombre)}${a.devuelto > 0 ? `<br><small style="color:#9ca3af;">Ya devuelto: ${a.devuelto}</small>` : ''}</td>
        <td style="padding:8px;text-align:center;">${a.disponible}</td>
        <td style="padding:8px;text-align:right;">${dinero(a.costoUnitario)}</td>
        <td style="padding:8px;text-align:center;"><input type="number" class="inputCantidadDevolucionCompra" data-item="${_devolucionCompraKey(a)}" min="0" max="${a.disponible}" value="0" style="width:70px;padding:5px;border:1px solid #d1d5db;border-radius:4px;text-align:center;"></td>
    </tr>`).join('');

    const html = `
    <div data-modal="devolucion-compra-items" style="position:fixed;inset:0;background:rgba(15,23,42,0.75);z-index:9500;display:flex;align-items:center;justify-content:center;padding:18px;">
        <div style="background:white;padding:24px;border-radius:12px;width:100%;max-width:680px;max-height:88vh;overflow-y:auto;box-shadow:0 10px 25px rgba(0,0,0,0.15);">
            <h2 style="margin-top:0;color:#b91c1c;">↩️ Devolver mercancía — ${_comprasEscHTML(compra.folio)}</h2>
            <p style="color:#64748b;font-size:13px;margin-bottom:14px;">Proveedor: <strong>${_comprasEscHTML(compra.proveedor || '-')}</strong></p>
            <div style="overflow-x:auto;">
                <table style="width:100%;border-collapse:collapse;font-size:13px;">
                    <thead><tr style="background:#f3f4f6;">
                        <th style="padding:8px;"></th>
                        <th style="padding:8px;text-align:left;">Producto</th>
                        <th style="padding:8px;text-align:center;">Disponible</th>
                        <th style="padding:8px;text-align:right;">Costo</th>
                        <th style="padding:8px;text-align:center;">Cantidad a devolver</th>
                    </tr></thead>
                    <tbody>${filas}</tbody>
                </table>
            </div>
            <div style="margin:16px 0;">
                <label style="font-weight:bold;font-size:12px;color:#374151;display:block;margin-bottom:5px;">MOTIVO / NOTA (opcional)</label>
                <input type="text" id="devolucionCompraNota" placeholder="Ej. piezas dañadas, no correspondía al pedido..." style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
            </div>
            <div style="display:flex;gap:10px;">
                <button onclick="ejecutarDevolucionCompra('${String(compra.id)}')" style="flex:1;padding:12px;background:#b91c1c;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✅ Ejecutar Devolución</button>
                <button onclick="document.querySelector('[data-modal=&quot;devolucion-compra-items&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;">✕ Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

function ejecutarDevolucionCompra(compraId) {
    if (!_comprasRequireAdmin('Ejecutar devolución de compra')) return;
    const compras = StorageService.get('compras', []);
    const idx = compras.findIndex(c => String(c.id) === String(compraId));
    if (idx === -1) return alert('No se encontró la compra.');
    const compra = compras[idx];

    const disponibles = _devolucionCompraArticulos(compra);
    const checks = Array.from(document.querySelectorAll('.chkDevolucionCompra:checked'));
    if (!checks.length) return alert('Selecciona al menos un producto para devolver.');

    const items = [];
    let totalImporte = 0;
    let error = null;
    checks.forEach(chk => {
        if (error) return;
        const key = chk.value;
        const art = disponibles.find(a => _devolucionCompraKey(a) === key);
        if (!art) return;
        const inputCant = document.querySelector(`.inputCantidadDevolucionCompra[data-item="${CSS.escape(key)}"]`);
        const cantidad = parseInt(inputCant?.value, 10) || 0;
        if (cantidad <= 0 || cantidad > art.disponible) {
            error = `Cantidad inválida para "${art.nombre}" (disponible: ${art.disponible}).`;
            return;
        }
        const importe = cantidad * art.costoUnitario;
        items.push({ ...art, cantidad, importe });
        totalImporte += importe;
    });
    if (error) return alert(error);
    if (!items.length) return alert('No hay productos válidos para devolver.');

    const nota = document.getElementById('devolucionCompraNota')?.value.trim() || '';

    let resumen = `¿CONFIRMAR DEVOLUCIÓN A ${compra.proveedor || 'proveedor'}?\n\n`;
    items.forEach(it => { resumen += `• ${it.nombre} x${it.cantidad} = ${dinero(it.importe)}\n`; });
    resumen += `\nTotal a devolver: ${dinero(totalImporte)}\n\nEsto descuenta el stock y ajusta lo que le debes (o el saldo a favor que te queda) con ${compra.proveedor || 'el proveedor'}.`;
    if (!confirm(resumen)) return;

    // 1. Descontar stock (misma función que usa la devolución de consignación)
    const productos = StorageService.get('productos', []);
    const fallosInventario = [];
    const avisosVariante = [];
    items.forEach(it => {
        if (!it.productoId) { fallosInventario.push(`${it.nombre} (sin productoId)`); return; }
        const resultado = ajustarStockVariante(productos, it.productoId, it.cantidad, {
            color: it.color, ubicacion: it.ubicacion, modo: 'salida', concepto: 'Devolución de compra a proveedor'
        });
        if (!resultado.ok) fallosInventario.push(`${it.nombre} (${resultado.motivo || 'error'})`);
        else if (!resultado.varianteEncontrada) avisosVariante.push(it.nombre);
    });
    StorageService.set('productos', productos);

    // 2. Aplicar primero a cualquier CxP abierta que venga de ESTA compra
    let restante = totalImporte;
    let aplicadoCxp = 0;
    const cxpArr = StorageService.get('cuentasPorPagar', []);
    cxpArr.forEach(c => {
        if (restante <= 0.005) return;
        if (String(c.compraId) !== String(compra.id)) return;
        if (Number(c.saldoPendiente || 0) <= 0) return;
        const aplicar = Math.min(restante, Number(c.saldoPendiente));
        c.saldoPendiente = Math.max(0, Number(c.saldoPendiente) - aplicar);
        if (!Array.isArray(c.abonos)) c.abonos = [];
        c.abonos.push({
            fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
            monto: aplicar, cuenta: 'Devolución de mercancía'
        });
        if (c.saldoPendiente <= 0.01) { c.saldoPendiente = 0; c.estatus = 'Liquidado'; c.estado = 'Liquidado'; c.liquidado = true; c.pagado = true; }
        restante -= aplicar;
        aplicadoCxp += aplicar;
    });
    if (aplicadoCxp > 0) StorageService.set('cuentasPorPagar', cxpArr);

    // 3. Lo que sobre (o el 100% si ya no había deuda) es saldo a favor
    let saldoFavorGenerado = 0;
    if (restante > 0.005) {
        const saldos = StorageService.get('saldosFavorProveedores', []);
        saldos.push({
            id: Date.now(),
            proveedorId: compra.proveedorId || null,
            proveedorNombre: compra.proveedor || 'Proveedor',
            montoOriginal: restante,
            montoDisponible: restante,
            fecha: window.obtenerHoyInputMX ? window.obtenerHoyInputMX() : new Date().toISOString().slice(0, 10),
            referencia: `Devolución compra ${compra.folio}`
        });
        StorageService.set('saldosFavorProveedores', saldos);
        saldoFavorGenerado = restante;
    }

    // 4. Dejar rastro en la compra original
    if (!Array.isArray(compra.devolucionesCompra)) compra.devolucionesCompra = [];
    compra.devolucionesCompra.push({
        id: Date.now(),
        fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
        items: items.map(it => ({ idxOrigen: it.idxOrigen, productoId: it.productoId, nombre: it.nombre, cantidad: it.cantidad, costoUnitario: it.costoUnitario, importe: it.importe })),
        totalDevuelto: totalImporte, aplicadoCxp, saldoFavorGenerado, nota
    });
    compras[idx] = compra;
    StorageService.set('compras', compras);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'DEVOLUCION_COMPRA',
            modulo: 'Compras',
            entidad: 'compra',
            entidadId: compra.id,
            detalle: `Devolución a ${compra.proveedor || 'proveedor'} (folio ${compra.folio})${fallosInventario.length ? ` — ⚠️ ${fallosInventario.length} SIN DESCUENTO DE INVENTARIO` : ''}`,
            monto: totalImporte,
            severidad: fallosInventario.length ? 'critico' : 'riesgo',
            datos: { items, aplicadoCxp, saldoFavorGenerado, nota, fallosInventario, avisosVariante }
        });
    }

    document.querySelector('[data-modal="devolucion-compra-items"]')?.remove();

    let mensaje = `✅ Devolución registrada: ${items.reduce((s, i) => s + i.cantidad, 0)} pieza(s) por ${dinero(totalImporte)}.\n\n`;
    if (aplicadoCxp > 0) mensaje += `Se abonaron ${dinero(aplicadoCxp)} a la deuda pendiente con ${compra.proveedor}.\n`;
    if (saldoFavorGenerado > 0) mensaje += `Se generó un saldo a favor de ${dinero(saldoFavorGenerado)} con ${compra.proveedor}. Se aplica automáticamente al registrar tu próxima Compra Directa a este proveedor, o puedes aplicarlo manualmente a cualquier cuenta por pagar suya desde "Cuentas por Pagar", o pedir su reembolso.\n`;
    if (fallosInventario.length) mensaje += `\n🚨 ATENCIÓN — no se descontó inventario para:\n- ${fallosInventario.join('\n- ')}\n\nRevisa y corrige el stock manualmente en Inventario.`;
    if (avisosVariante.length) mensaje += `\n⚠️ Se descontó del stock general pero no se encontró la ubicación/color exacto para:\n- ${avisosVariante.join('\n- ')}`;
    alert(mensaje);

    if (typeof renderCuentasPorPagar === 'function') renderCuentasPorPagar();
}

// ============================================================
// DEVOLUCIÓN SIN COMPRA REGISTRADA (mercancía comprada antes de
// tener el sistema, o cuyo folio de compra ya no existe). Genera
// saldo a favor real con el proveedor y descuenta stock, SIN tocar
// Cuentas por Pagar ni caja — no hay compra ni pago que revertir.
// ============================================================
window._articulosDevolucionSinCompra = [];

function abrirDevolucionSinCompra() {
    if (!_comprasRequireAdmin('Registrar devolución sin compra')) return;
    document.querySelector('[data-modal="devolucion-sin-compra"]')?.remove();
    window._articulosDevolucionSinCompra = [];

    const provs = StorageService.get('proveedores', []);
    const selProvs = provs.map(p => `<option value="${p.id}">${_comprasEscHTML(p.nombre)}</option>`).join('');

    const html = `
    <div data-modal="devolucion-sin-compra" style="position:fixed;inset:0;background:rgba(15,23,42,0.75);z-index:9600;display:flex;align-items:flex-start;justify-content:center;padding:18px;overflow-y:auto;">
        <div style="background:white;padding:24px;border-radius:12px;width:100%;max-width:680px;margin-top:20px;box-shadow:0 10px 25px rgba(0,0,0,0.15);">
            <h2 style="margin-top:0;color:#b91c1c;">↩️ Devolución sin compra registrada</h2>
            <p style="color:#64748b;font-size:13px;margin-bottom:16px;">Para mercancía comprada antes de tener el sistema. Descuenta el stock real y genera un saldo a favor con el proveedor (aplicable en tu próxima compra o cuenta por pagar) — no crea ninguna compra, deuda ni movimiento de caja.</p>

            <label style="font-weight:bold;font-size:12px;color:#374151;display:block;margin-bottom:5px;">PROVEEDOR</label>
            <select id="dscProveedor" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;margin-bottom:14px;">
                <option value="">-- Selecciona proveedor --</option>${selProvs}
            </select>

            <button onclick="_dscAbrirPicker()" style="width:100%;padding:11px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;margin-bottom:12px;">🔍 Agregar producto</button>

            <div id="tablaDevolucionSinCompra"></div>

            <div style="margin:16px 0;">
                <label style="font-weight:bold;font-size:12px;color:#374151;display:block;margin-bottom:5px;">MOTIVO / NOTA</label>
                <input type="text" id="dscNota" placeholder="Ej. compra hecha antes de usar el sistema, sin folio disponible..." style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
            </div>

            <div style="display:flex;gap:10px;">
                <button onclick="_dscGenerarPrevia()" style="flex:1;padding:12px;background:#b91c1c;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">📄 Generar acta y registrar</button>
                <button onclick="document.querySelector('[data-modal=&quot;devolucion-sin-compra&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;">✕ Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
    _dscRenderTabla();
}

function _dscAbrirPicker() {
    if (typeof window.abrirSelectorProducto !== 'function') return alert('El selector de productos no está disponible.');
    window.abrirSelectorProducto({
        titulo: '🔍 Producto a devolver',
        campoPrecio: 'costo',
        incluirInactivos: true,
        onSeleccion: (prod) => {
            window._articulosDevolucionSinCompra.push({
                productoId: prod.id, nombre: prod.nombre,
                color: 'General', ubicacion: 'General',
                costo: Number(prod.costo || 0), cantidad: 1
            });
            _dscRenderTabla();
        }
    });
}

function _dscRenderTabla() {
    const cont = document.getElementById('tablaDevolucionSinCompra');
    if (!cont) return;
    const arts = window._articulosDevolucionSinCompra || [];
    if (!arts.length) {
        cont.innerHTML = '<p style="color:#9ca3af;text-align:center;padding:12px;border:1px dashed #cbd5e1;border-radius:8px;">Aún no agregas productos.</p>';
        return;
    }
    const ubicaciones = StorageService.get('ubicacionesConfig', [{ id: 'General', nombre: 'General' }]);
    const optsUbi = ubicaciones.map(u => `<option value="${_comprasEscHTML(u.nombre)}">${_comprasEscHTML(u.nombre)}</option>`).join('');

    let total = 0;
    const filas = arts.map((a, i) => {
        total += a.costo * a.cantidad;
        return `<tr>
            <td style="padding:8px;">${_comprasEscHTML(a.nombre)}</td>
            <td style="padding:8px;text-align:center;"><input type="text" value="${_comprasEscHTML(a.color)}" placeholder="Color" onchange="window._articulosDevolucionSinCompra[${i}].color=this.value;" style="width:80px;padding:5px;border:1px solid #cbd5e1;border-radius:4px;"></td>
            <td style="padding:8px;text-align:center;">
                <select onchange="window._articulosDevolucionSinCompra[${i}].ubicacion=this.value;" style="width:100px;padding:5px;border:1px solid #cbd5e1;border-radius:4px;">
                    ${optsUbi.replace(`value="${_comprasEscHTML(a.ubicacion)}"`, `value="${_comprasEscHTML(a.ubicacion)}" selected`)}
                </select>
            </td>
            <td style="padding:8px;text-align:center;"><input type="number" min="0" step="0.01" value="${a.costo}" style="width:85px;text-align:right;padding:5px;border:1px solid #cbd5e1;border-radius:4px;" onchange="window._articulosDevolucionSinCompra[${i}].costo=parseFloat(this.value)||0;_dscRenderTabla();"></td>
            <td style="padding:8px;text-align:center;"><input type="number" min="1" value="${a.cantidad}" style="width:60px;text-align:center;padding:5px;border:1px solid #cbd5e1;border-radius:4px;" onchange="window._articulosDevolucionSinCompra[${i}].cantidad=parseInt(this.value)||1;_dscRenderTabla();"></td>
            <td style="padding:8px;text-align:right;font-weight:bold;">${dinero(a.costo * a.cantidad)}</td>
            <td style="padding:8px;text-align:center;"><button onclick="window._articulosDevolucionSinCompra.splice(${i},1);_dscRenderTabla();" style="background:none;border:none;cursor:pointer;font-size:16px;">🗑️</button></td>
        </tr>`;
    }).join('');

    cont.innerHTML = `<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead><tr style="background:#f3f4f6;"><th style="padding:8px;text-align:left;">Producto</th><th style="padding:8px;">Color</th><th style="padding:8px;">Bodega</th><th style="padding:8px;">Costo unit. <small style="font-weight:normal;color:#9ca3af;">(editable)</small></th><th style="padding:8px;">Cant.</th><th style="padding:8px;text-align:right;">Importe</th><th></th></tr></thead>
        <tbody>${filas}</tbody>
    </table></div>
    <div style="text-align:right;margin-top:10px;font-weight:900;font-size:15px;color:#b91c1c;">Total: ${dinero(total)}</div>`;
}

function _dscGenerarPrevia() {
    const provId = document.getElementById('dscProveedor')?.value;
    if (!provId) return alert('Selecciona el proveedor.');
    const provs = StorageService.get('proveedores', []);
    const prov = provs.find(p => String(p.id) === String(provId));
    if (!prov) return alert('Proveedor no encontrado.');

    const arts = window._articulosDevolucionSinCompra || [];
    if (!arts.length) return alert('Agrega al menos un producto.');
    for (const a of arts) {
        if (!a.cantidad || a.cantidad <= 0) return alert(`Cantidad inválida para "${a.nombre}".`);
        if (a.costo < 0) return alert(`Costo inválido para "${a.nombre}".`);
    }

    const nota = document.getElementById('dscNota')?.value.trim() || '';
    const totalImporte = arts.reduce((s, a) => s + a.costo * a.cantidad, 0);
    const totalPiezas = arts.reduce((s, a) => s + a.cantidad, 0);

    const cfgEmpresa = StorageService.get('configEmpresa', {}) || {};
    const nombreEmpresa = cfgEmpresa.nombre || 'Mueblería Mi Pueblito';
    const ahoraActa = new Date();
    const fechaHoyTexto = window.formatearFechaCortaMX ? window.formatearFechaCortaMX(ahoraActa) : ahoraActa.toLocaleDateString('es-MX');
    const actaFolio = `ACTA-DEV-HIST-${ahoraActa.getFullYear()}${String(ahoraActa.getMonth() + 1).padStart(2, '0')}${String(ahoraActa.getDate()).padStart(2, '0')}-${String(ahoraActa.getHours()).padStart(2, '0')}${String(ahoraActa.getMinutes()).padStart(2, '0')}${String(ahoraActa.getSeconds()).padStart(2, '0')}`;

    const filas = arts.map(a => `
        <tr style="border-bottom:1px solid #e2e8f0;">
            <td style="padding:4px 8px;">${_comprasEscHTML(a.nombre)}<br><small style="color:#64748b;">${_comprasEscHTML(a.color || 'General')}</small></td>
            <td style="padding:4px 8px;text-align:center;">${a.cantidad}</td>
            <td style="padding:4px 8px;text-align:right;">${dinero(a.costo)}</td>
            <td style="padding:4px 8px;text-align:right;font-weight:bold;">${dinero(a.costo * a.cantidad)}</td>
        </tr>`).join('');

    const payload = encodeURIComponent(JSON.stringify({ proveedorId: prov.id, proveedorNombre: prov.nombre, arts, nota, actaFolio }));

    document.querySelector('[data-modal="devolucion-sin-compra"]')?.remove();
    const html = `
    <div data-modal="previa-devolucion-sin-compra" style="position:fixed;inset:0;background:rgba(15,23,42,0.75);z-index:9700;display:flex;align-items:center;justify-content:center;padding:18px;">
        <div style="background:white;border-radius:12px;max-width:640px;width:100%;padding:22px;max-height:90vh;overflow:auto;">
            <div id="doc-devolucion-sin-compra">
                <div data-pdf-header>
                    <div style="text-align:center;margin-bottom:14px;">
                        <img src="img/Logo.svg" style="height:56px;" onerror="this.outerHTML='<span style=\\'font-size:28px;\\'>🏛️</span>'">
                        <h2 style="margin:6px 0 0;font-size:17px;color:#0f172a;">${_comprasEscHTML(nombreEmpresa)}</h2>
                    </div>
                    <hr style="border:none;border-top:1px solid #e2e8f0;margin:0 0 10px;">
                    <div style="text-align:center;margin-bottom:12px;">
                        <div style="font-weight:900;font-size:15px;color:#0f172a;letter-spacing:0.3px;">ACTA DE DEVOLUCIÓN DE MERCANCÍA A PROVEEDOR</div>
                        <div style="font-size:11px;color:#64748b;margin-top:2px;">Folio de acta: <strong>${_comprasEscHTML(actaFolio)}</strong></div>
                    </div>
                </div>
                <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
                    <div style="font-size:12px;color:#64748b;">Proveedor: <strong>${_comprasEscHTML(prov.nombre)}</strong></div>
                    <div style="text-align:right;font-size:12px;color:#64748b;">Fecha: <strong>${_comprasEscHTML(fechaHoyTexto)}</strong></div>
                </div>
                <div style="font-size:12px;color:#334155;text-align:justify;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;margin-bottom:12px;line-height:1.5;">
                    Por medio del presente documento, <strong>${_comprasEscHTML(nombreEmpresa)}</strong> hace constar la devolución al proveedor <strong>${_comprasEscHTML(prov.nombre)}</strong> de la mercancía que se detalla a continuación, correspondiente a una compra anterior a la implementación del sistema de control interno. El importe total de esta devolución queda registrado como <strong>saldo a favor</strong> de ${_comprasEscHTML(nombreEmpresa)} con dicho proveedor, aplicable a su próxima compra o cuenta por pagar.
                </div>
                <div style="overflow:visible;">
                    <table style="width:100%;border-collapse:collapse;font-size:12px;">
                        <thead style="background:#f8fafc;color:#475569;"><tr><th style="padding:8px;text-align:left;">Producto</th><th style="padding:8px;text-align:center;">Cantidad</th><th style="padding:8px;text-align:right;">Costo unit.</th><th style="padding:8px;text-align:right;">Importe</th></tr></thead>
                        <tbody>${filas}</tbody>
                    </table>
                </div>
                <div style="display:flex;justify-content:space-between;margin-top:14px;padding-top:12px;border-top:2px solid #e2e8f0;font-weight:900;font-size:15px;">
                    <span>Total a devolver: ${totalPiezas} pieza(s)</span>
                    <span style="color:#b91c1c;">${dinero(totalImporte)}</span>
                </div>
                <div style="margin-top:10px;font-size:13px;color:#334155;display:flex;justify-content:space-between;padding-top:8px;border-top:1px dashed #cbd5e1;">
                    <span>Saldo a favor generado con ${_comprasEscHTML(prov.nombre)}:</span>
                    <strong style="color:#b45309;">${dinero(totalImporte)}</strong>
                </div>
                <div id="docObsSlotSinCompra" style="font-size:12px;color:#334155;margin-top:10px;">${nota ? `<strong>Nota:</strong> ${_comprasEscHTML(nota)}` : ''}</div>
                <div style="display:flex;justify-content:space-between;gap:24px;margin-top:38px;">
                    <div style="flex:1;text-align:center;">
                        <div style="border-top:1px solid #334155;margin:0 10px 6px;"></div>
                        <div style="font-size:12px;font-weight:bold;color:#0f172a;">Entrega — ${_comprasEscHTML(nombreEmpresa)}</div>
                        <div style="font-size:11px;color:#64748b;">Nombre y firma</div>
                    </div>
                    <div style="flex:1;text-align:center;">
                        <div style="border-top:1px solid #334155;margin:0 10px 6px;"></div>
                        <div style="font-size:12px;font-weight:bold;color:#0f172a;">Recibe — ${_comprasEscHTML(prov.nombre)}</div>
                        <div style="font-size:11px;color:#64748b;">Nombre y firma</div>
                    </div>
                </div>
            </div>
            <div style="display:flex;gap:10px;margin-top:18px;flex-wrap:wrap;">
                <button onclick="_dscImprimirActa()" style="flex:1;min-width:140px;padding:11px;background:#1e40af;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">🖨️ Emitir documento (PDF / Imagen / Ticket)</button>
            </div>
            <div style="display:flex;gap:10px;margin-top:10px;">
                <button onclick="document.querySelector('[data-modal=&quot;previa-devolucion-sin-compra&quot;]')?.remove();" style="flex:1;padding:11px;background:#e2e8f0;color:#334155;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Cancelar</button>
                <button onclick="ejecutarDevolucionSinCompra('${payload}')" style="flex:1;padding:11px;background:#b91c1c;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Ejecutar devolución</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

function _dscImprimirActa() {
    const original = document.getElementById('doc-devolucion-sin-compra');
    if (!original) return alert('Abre primero la vista previa de la devolución para imprimirla.');
    const clone = original.cloneNode(true);
    clone.style.width = '700px';
    clone.style.maxWidth = '700px';
    clone.style.margin = '0 auto';
    clone.style.boxSizing = 'border-box';
    clone.style.padding = '40px 40px 50px 40px';
    clone.style.backgroundColor = '#ffffff';

    if (window.TicketService?.elegirFormato) {
        window.TicketService.elegirFormato({ html: clone.outerHTML, title: 'Acta de devolución a proveedor', filename: `acta_devolucion_historica_${Date.now()}`, pageSize: 'letter' });
        return;
    }
    if (window.TicketService?.openDocument) {
        window.TicketService.openDocument(clone.outerHTML, { title: 'Acta de devolución a proveedor', filename: `acta_devolucion_historica_${Date.now()}`, pageSize: 'letter', autoPrint: true });
        return;
    }
    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w) return alert('Habilita las ventanas emergentes para imprimir la devolución.');
    w.document.write(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
        <title>Acta de devolución a proveedor</title>
        <style>
            *{box-sizing:border-box}
            body{font-family:Arial,sans-serif;background:#f1f5f9;margin:0;padding:22px;color:#0f172a}
            .toolbar{display:flex;justify-content:center;gap:10px;margin-bottom:16px}
            .toolbar button{padding:10px 18px;border:0;border-radius:7px;background:#1e40af;color:white;font-weight:bold;cursor:pointer}
            @media print{body{background:white;padding:0}.toolbar{display:none!important}@page{margin:12mm}}
        </style></head><body>
        <div class="toolbar"><button onclick="window.print()">Imprimir / Guardar PDF</button></div>
        ${clone.outerHTML}
        <script>setTimeout(function(){ window.focus(); }, 200);<\/script>
    </body></html>`);
    w.document.close();
}

function ejecutarDevolucionSinCompra(payload) {
    if (!_comprasRequireAdmin('Ejecutar devolución sin compra')) return;
    let data = {};
    try { data = JSON.parse(decodeURIComponent(payload || '')); } catch (e) { data = {}; }
    const { proveedorId, proveedorNombre, arts, nota, actaFolio } = data;
    if (!Array.isArray(arts) || !arts.length) return alert('No hay productos para devolver.');

    const totalImporte = arts.reduce((s, a) => s + Number(a.costo || 0) * Number(a.cantidad || 0), 0);
    if (!confirm(`¿CONFIRMAR DEVOLUCIÓN A ${proveedorNombre}?\n\nTotal: ${dinero(totalImporte)}\n\nEsto descuenta el stock y genera un saldo a favor con ${proveedorNombre} por ese importe. No se crea ninguna compra, deuda ni movimiento de caja.`)) return;

    // 1. Descontar stock real (misma función que usa la devolución de compra normal)
    const productos = StorageService.get('productos', []);
    const fallosInventario = [];
    const avisosVariante = [];
    arts.forEach(a => {
        if (!a.productoId) { fallosInventario.push(`${a.nombre} (sin productoId)`); return; }
        const resultado = ajustarStockVariante(productos, a.productoId, a.cantidad, {
            color: a.color, ubicacion: a.ubicacion, modo: 'salida', concepto: `Devolución a proveedor ${proveedorNombre} (compra previa al sistema)`
        });
        if (!resultado.ok) fallosInventario.push(`${a.nombre} (${resultado.motivo || 'error'})`);
        else if (!resultado.varianteEncontrada) avisosVariante.push(a.nombre);
    });
    StorageService.set('productos', productos);

    // 2. Registrar movimiento de inventario para trazabilidad
    const movs = StorageService.get('movimientosInventario', []);
    arts.forEach(a => {
        movs.push({
            id: Date.now() + Math.random(),
            productoId: a.productoId,
            productoNombre: a.nombre,
            tipo: 'salida',
            cantidad: a.cantidad,
            costoUnitario: Number(a.costo || 0),
            costo: Number(a.costo || 0),
            valor: Number(a.cantidad || 0) * Number(a.costo || 0),
            proveedor: proveedorNombre || '',
            referencia: actaFolio,
            ubicacion: a.ubicacion,
            color: a.color,
            concepto: `Devolución a proveedor (compra previa al sistema) — ${actaFolio}`,
            fecha: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : new Date().toLocaleDateString(),
            fechaISO: window.localISO ? window.localISO(new Date()) : new Date().toISOString()
        });
    });
    StorageService.set('movimientosInventario', movs);

    // 3. Generar saldo a favor real con el proveedor (mismo mecanismo que
    // cualquier devolución de compra: se aplica solo en la próxima compra
    // directa a este proveedor, o manualmente a cualquier CxP suya).
    if (totalImporte > 0) {
        const saldos = StorageService.get('saldosFavorProveedores', []);
        saldos.push({
            id: Date.now(),
            proveedorId: proveedorId || null,
            proveedorNombre: proveedorNombre || '',
            montoDisponible: totalImporte,
            montoOriginal: totalImporte,
            fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
            nota: nota || 'Devolución de mercancía comprada antes de tener el sistema',
            referencia: actaFolio,
            origen: 'devolucionSinCompra'
        });
        StorageService.set('saldosFavorProveedores', saldos);
    }

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'DEVOLUCION_SIN_COMPRA_REGISTRADA',
            modulo: 'Compras',
            entidad: 'proveedor',
            entidadId: proveedorId,
            detalle: `Devolución a ${proveedorNombre} sin compra en sistema (folio ${actaFolio})${fallosInventario.length ? ` — ⚠️ ${fallosInventario.length} SIN DESCUENTO DE INVENTARIO` : ''}`,
            monto: totalImporte,
            severidad: fallosInventario.length ? 'critico' : 'riesgo',
            datos: { arts, nota, actaFolio, saldoFavorGenerado: totalImporte, fallosInventario, avisosVariante }
        });
    }

    document.querySelector('[data-modal="previa-devolucion-sin-compra"]')?.remove();

    let mensaje = `✅ Devolución registrada: ${arts.reduce((s, a) => s + Number(a.cantidad || 0), 0)} pieza(s) por ${dinero(totalImporte)}.\n\n`;
    mensaje += `Se generó un saldo a favor de ${dinero(totalImporte)} con ${proveedorNombre}. Se aplica automáticamente en tu próxima Compra Directa a este proveedor, o puedes aplicarlo manualmente a cualquier cuenta por pagar suya desde "Cuentas por Pagar".\n`;
    if (fallosInventario.length) mensaje += `\n🚨 ATENCIÓN — no se descontó inventario para:\n- ${fallosInventario.join('\n- ')}\n\nRevisa y corrige el stock manualmente en Inventario.`;
    if (avisosVariante.length) mensaje += `\n⚠️ Se descontó del stock general pero no se encontró la ubicación/color exacto para:\n- ${avisosVariante.join('\n- ')}`;
    alert(mensaje);

    if (typeof renderInventario === 'function') renderInventario();
    if (typeof renderConsultaInventario === 'function') renderConsultaInventario();
}

// Aplica manualmente el saldo a favor de un proveedor a CUALQUIER cuenta
// por pagar abierta suya (no solo a la compra de origen de la devolución).
// No mueve caja: es una compensación interna, igual que el resto de
// "netting" del sistema (anticipos de comisión, etc.).
function aplicarSaldoFavorACxp(idCuenta) {
    if (!_comprasRequireAdmin('Aplicar saldo a favor a cuenta por pagar')) return;
    const cuentas = StorageService.get('cuentasPorPagar', []);
    const idx = cuentas.findIndex(c => String(c.id) === String(idCuenta));
    if (idx === -1) return alert('No se encontró la cuenta por pagar.');
    const cuenta = cuentas[idx];
    if (Number(cuenta.saldoPendiente || 0) <= 0) return alert('Esta cuenta ya no tiene saldo pendiente.');

    const saldos = StorageService.get('saldosFavorProveedores', []);
    const disponibles = saldos
        .map((s, i) => ({ s, i }))
        .filter(({ s }) => Number(s.montoDisponible || 0) > 0 && (
            (cuenta.proveedorId && String(s.proveedorId) === String(cuenta.proveedorId)) ||
            (String(s.proveedorNombre || '').trim().toLowerCase() === String(cuenta.proveedor || '').trim().toLowerCase())
        ))
        .sort((a, b) => new Date(a.s.fecha || 0) - new Date(b.s.fecha || 0));

    const totalDisponible = disponibles.reduce((sum, { s }) => sum + Number(s.montoDisponible || 0), 0);
    if (totalDisponible <= 0) return alert(`${cuenta.proveedor || 'Este proveedor'} no tiene saldo a favor disponible.`);

    const aplicar = Math.min(totalDisponible, Number(cuenta.saldoPendiente || 0));
    if (!confirm(`¿Aplicar ${dinero(aplicar)} de saldo a favor de ${cuenta.proveedor} a esta cuenta por pagar?\n\nSaldo a favor disponible: ${dinero(totalDisponible)}\nSaldo pendiente de esta cuenta: ${dinero(cuenta.saldoPendiente)}\n\nNo se mueve dinero de ninguna caja — es solo una compensación contable.`)) return;

    let restante = aplicar;
    disponibles.forEach(({ s, i }) => {
        if (restante <= 0.005) return;
        const usar = Math.min(restante, Number(s.montoDisponible || 0));
        saldos[i] = { ...s, montoDisponible: Number(s.montoDisponible || 0) - usar };
        restante -= usar;
    });
    StorageService.set('saldosFavorProveedores', saldos);

    cuenta.saldoPendiente = Math.max(0, Number(cuenta.saldoPendiente || 0) - aplicar);
    if (!Array.isArray(cuenta.abonos)) cuenta.abonos = [];
    cuenta.abonos.push({
        fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
        monto: aplicar, cuenta: 'Saldo a favor de proveedor'
    });
    if (cuenta.saldoPendiente <= 0.01) { cuenta.saldoPendiente = 0; cuenta.estatus = 'Liquidado'; cuenta.estado = 'Liquidado'; cuenta.liquidado = true; cuenta.pagado = true; }
    cuentas[idx] = cuenta;
    StorageService.set('cuentasPorPagar', cuentas);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'SALDO_FAVOR_APLICADO_CXP',
            modulo: 'Compras',
            entidad: 'cuentasPorPagar',
            entidadId: idCuenta,
            detalle: `Saldo a favor aplicado a cuenta por pagar de ${cuenta.proveedor || ''}`.trim(),
            monto: aplicar,
            severidad: 'riesgo',
            datos: { proveedor: cuenta.proveedor, proveedorId: cuenta.proveedorId, saldoRestanteCxp: cuenta.saldoPendiente }
        });
    }

    alert(`✅ Se aplicaron ${dinero(aplicar)} de saldo a favor a la cuenta de ${cuenta.proveedor}.`);
    renderCuentasPorPagar();
}

// Anticipo de consignacion disponible para un proveedor (mismo pool global
// que se ofrece al reportar una venta en marcarConsignacionVendida), para
// poder aplicarlo tambien a una CxP de consignacion YA generada, desde los
// modales de pago (abrirModalPagoConsignacion / abrirModalPagoConsignacionGrupo).
function _consigAnticipoDisponibleProveedor(proveedor, proveedorId) {
    const resumenGlobal = typeof _consigResumenGlobal === 'function' ? _consigResumenGlobal() : { grupos: [] };
    const provKey = typeof _consigProveedorKey === 'function' ? _consigProveedorKey({ proveedor, proveedorId }) : (proveedorId ? `id:${proveedorId}` : `nom:${String(proveedor || '').toUpperCase()}`);
    const grupo = resumenGlobal.grupos.find(g => g.key === provKey);
    if (!grupo) return 0;
    return Math.max(0, Number(grupo.anticiposTotal || 0) - Number(grupo.anticiposAplicados || 0));
}

// Registra, a nivel de la consignacion origen, que se aplico este monto de
// anticipo (mismo campo montoAbonosAplicados que usa el flujo de reporte de
// venta) para que el pool global disponible del proveedor baje correctamente.
function _consigRegistrarAnticipoAplicado(consignacionId, monto) {
    if (!(Number(monto) > 0.01)) return;
    let consigArr = StorageService.get("consignacionesActivas", []) || [];
    const idx = consigArr.findIndex(x => String(x.id || x.consignacionId || '') === String(consignacionId));
    if (idx === -1) return;
    consigArr[idx].montoAbonosAplicados = Number(consigArr[idx].montoAbonosAplicados || 0) + Number(monto);
    StorageService.set("consignacionesActivas", consigArr);
}

// ============================================================

window.renderRequisiciones = renderRequisiciones;
window.renderProveedores = renderProveedores;
window.guardarProveedor = guardarProveedor;
window.eliminarProveedor = eliminarProveedor;

window.prepararVistaCompras = prepararVistaCompras;
window.gestionarCamposPago = gestionarCamposPago;

window.abrirNuevaOrdenCompra = abrirNuevaOrdenCompra;
window.agregarArticuloOC = agregarArticuloOC;
window._renderTablaArticulosOC = _renderTablaArticulosOC;
window.guardarOrdenCompra = guardarOrdenCompra;
window.imprimirOrdenCompra = imprimirOrdenCompra;
window.recibirOrdenCompra = recibirOrdenCompra;
window.confirmarRecepcionOC = confirmarRecepcionOC;
window.imprimirRecepcionCompra = imprimirRecepcionCompra;
window.renderListaOrdenesCompra = renderListaOrdenesCompra;
window.editarOrdenCompra = editarOrdenCompra;
window.agregarArticuloEditOC = agregarArticuloEditOC;
window._renderEditTablaOC = _renderEditTablaOC;
window.guardarEdicionOC = guardarEdicionOC;
window.renderCuentasPorPagar = renderCuentasPorPagar;
window.registrarAbonoProveedor = registrarAbonoProveedor;
window.confirmarAbonoProveedor = confirmarAbonoProveedor;
window.verDetalleCompra = verDetalleCompra;
window.renderRecepciones = renderRecepciones;
window.procesarRecepcionFisica = procesarRecepcionFisica;
window.cancelarRecepcionPendiente = cancelarRecepcionPendiente;
window.iniciarOrdenDesdeRequisiciones = iniciarOrdenDesdeRequisiciones;
window.iniciarCompraDirectaDesdeRequisiciones = iniciarCompraDirectaDesdeRequisiciones;
window.abrirModalCompraDirectaMulti = abrirModalCompraDirectaMulti;
window.agregarArticuloCompraDirecta = agregarArticuloCompraDirecta;
window._cdToggleModoGasto = _cdToggleModoGasto;
window.guardarCompraDirectaFinal = guardarCompraDirectaFinal;
window.abrirModalAbonoOC = abrirModalAbonoOC;
window.confirmarAbonoOC = confirmarAbonoOC;
window.abrirModalDevolucionCompra = abrirModalDevolucionCompra;
window.buscarCompraDevolucion = buscarCompraDevolucion;
window._filtrarListaDevolucionCompra = _filtrarListaDevolucionCompra;
window.abrirDevolucionSinCompra = abrirDevolucionSinCompra;
window._dscAbrirPicker = _dscAbrirPicker;
window._dscRenderTabla = _dscRenderTabla;
window._dscGenerarPrevia = _dscGenerarPrevia;
window._dscImprimirActa = _dscImprimirActa;
window.ejecutarDevolucionSinCompra = ejecutarDevolucionSinCompra;
window.ejecutarDevolucionCompra = ejecutarDevolucionCompra;
window.aplicarSaldoFavorACxp = aplicarSaldoFavorACxp;

console.log('✅ compras.js cargado correctamente');
