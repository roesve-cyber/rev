// ===== ESTADOS FINANCIEROS (Estado de Resultados + Balance General) =====
// Nuevo módulo. Reglas de origen de datos, para que quede documentado por qué
// cada cifra sale de donde sale:
//
// - Ingresos por ventas: ventasRegistradas (fechaVenta/fecha), menos
//   historialDevoluciones dentro del mismo rango.
// - Costo de ventas: movimientosInventario (kardex), tipo 'salida' con
//   folioVenta (venta real, no ajustes/mermas) menos tipo 'entrada' con
//   folioVenta (reingresos por cancelación/devolución) dentro del rango.
//   Si un folio no tiene salida real en el kardex, se estima con el costo
//   actual del producto; si el producto tampoco tiene costo capturado, se
//   asume un margen del 25% sobre el precio de venta como último recurso
//   (ver productosSinCostoDetectados, siempre marcado explícito, nunca
//   mezclado en silencio).
// - Comisiones a vendedores: comisionesRegistradas (vendedores.js), por la
//   fecha en que se generó la comisión (misma venta que genera el ingreso),
//   excluyendo comisiones de ventas canceladas. Antes NO se leía en ningún
//   lado de este archivo — el pago (_egresarCuenta) solo mueve caja, nunca
//   gastosOperativos, así que las comisiones eran invisibles en este reporte
//   aunque sí bajaban el efectivo real.
// - Mermas y ajustes de inventario: movimientosInventario con
//   origen:'ajusteInventario' (botón "⚖️ Ajuste" en inventario.js), por
//   fecha. Valuadas al costo actual del producto (el movimiento no guarda
//   costo histórico). Antes bajaban el stock/Inventario del Balance en
//   silencio sin aparecer nunca como gasto aquí.
// - Gastos operativos: gastosOperativos, por fecha.
// - Préstamos incobrables: prestamosOtorgados con estado 'Incobrable',
//   por fecha de marcado.
// - Capital (aportaciones/retiros del dueño): NUEVO — capitalMovimientos,
//   ligado a caja real vía _ingresarCuenta/_egresarCuenta (referencia
//   CAPITAL-{id}), igual que el resto del sistema.
// - Balance General: el efectivo/bancos SÍ se reconstruye histórico a la
//   fecha de corte elegida (recorriendo movimientosCaja hacia atrás desde el
//   saldo actual). CxC, CxP, préstamos por cobrar e inventario se muestran
//   con su saldo/pendiente ACTUAL (hoy) — reconstruir esos históricos exigiría
//   rehacer todo su historial de abonos/kardex, que no está indexado por
//   fecha de forma barata. Si el corte es distinto de hoy, se avisa en el
//   propio reporte.

function _efDinero(v) {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(v) || 0);
}

function _efEsc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[ch]));
}

// % de una cifra sobre las ventas netas (análisis vertical / common-size).
// Estándar en el Estado de Resultados: cada renglón se lee como "% de ventas".
function _efPct(valor, base) {
    if (!base) return '—';
    return (Number(valor) / base * 100).toFixed(1) + '%';
}

// Convierte cualquier formato de fecha usado en el sistema (epoch ms, ISO,
// 'YYYY-MM-DD') a un objeto Date válido, o null si no se puede.
function _efParseFecha(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') {
        const d = new Date(v);
        return isNaN(d.getTime()) ? null : d;
    }
    const s = String(v).trim();
    if (/^\d+$/.test(s)) {
        const d = new Date(Number(s));
        return isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(s.includes('T') ? s : s + 'T12:00:00');
    return isNaN(d.getTime()) ? null : d;
}

function _efEnRango(fechaValor, desdeDate, hastaDate) {
    const d = _efParseFecha(fechaValor);
    if (!d) return false;
    return d >= desdeDate && d <= hastaDate;
}

function _efHoyInput() {
    return typeof window.obtenerHoyInputMX === 'function' ? window.obtenerHoyInputMX() : new Date().toISOString().slice(0, 10);
}

// ---------------------------------------------------------------
// CAPITAL (aportaciones y retiros del dueño)
// ---------------------------------------------------------------

function abrirModalCapital(tipo) {
    const esAportacion = tipo === 'aportacion';
    const html = `
    <div data-modal="capital-mov" style="position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:9000;display:flex;justify-content:center;align-items:center;padding:16px;">
        <div style="background:white;padding:28px;border-radius:12px;width:100%;max-width:420px;">
            <h2 style="margin-top:0;color:${esAportacion ? '#059669' : '#dc2626'};">${esAportacion ? '➕ Aportación de capital' : '➖ Retiro de capital'}</h2>
            <p style="color:#6b7280;font-size:13px;margin-top:-8px;">${esAportacion ? 'Dinero que el dueño mete al negocio.' : 'Dinero que el dueño saca del negocio (no es un gasto operativo).'}</p>
            <input type="hidden" id="capitalTipo" value="${tipo}">
            <div style="margin-bottom:12px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">MONTO ($)</label>
                <input type="number" id="capitalMonto" min="0.01" step="0.01" placeholder="0.00" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
            </div>
            <div style="margin-bottom:12px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">FECHA</label>
                <input type="date" id="capitalFecha" value="${_efHoyInput()}" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
            </div>
            <div style="margin-bottom:12px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">${esAportacion ? '¿A QUÉ CUENTA ENTRA?' : '¿DE QUÉ CUENTA SALE?'}</label>
                ${window._buildSelectorCuentas('capitalCuenta', false)}
            </div>
            <div style="margin-bottom:16px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">NOTA (opcional)</label>
                <input type="text" id="capitalNota" placeholder="Motivo" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
            </div>
            <div style="display:flex;gap:10px;">
                <button onclick="guardarMovimientoCapital()" style="flex:1;padding:12px;background:${esAportacion ? '#059669' : '#dc2626'};color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">💾 Guardar</button>
                <button onclick="document.querySelector('[data-modal=&quot;capital-mov&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✕ Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

function guardarMovimientoCapital() {
    const tipo = document.getElementById('capitalTipo')?.value;
    const monto = Number(document.getElementById('capitalMonto')?.value);
    const fecha = document.getElementById('capitalFecha')?.value || _efHoyInput();
    const nota = document.getElementById('capitalNota')?.value.trim() || '';
    const sel = document.getElementById('capitalCuenta');

    if (!Number.isFinite(monto) || monto <= 0) return alert('⚠️ Ingresa un monto válido.');
    if (!sel) return alert('No se pudo leer la cuenta seleccionada.');
    const cuentaId = sel.value;
    const etiqueta = sel.options[sel.selectedIndex]?.text || cuentaId;
    const esAportacion = tipo === 'aportacion';

    if (!confirm(`⚠️ ${esAportacion ? 'APORTACIÓN' : 'RETIRO'} DE CAPITAL\n\nMonto: ${_efDinero(monto)}\n${esAportacion ? 'Entra a' : 'Sale de'}: ${etiqueta}\n\n¿Confirmar?`)) return;

    if (typeof window._ingresarCuenta !== 'function' || typeof window._egresarCuenta !== 'function') {
        alert('No se pudo registrar el movimiento: el módulo de caja no está disponible. Nada se guardó.');
        return;
    }

    const id = Date.now();
    const fn = esAportacion ? window._ingresarCuenta : window._egresarCuenta;
    const ok = fn({
        monto, cuentaId, etiqueta,
        concepto: `${esAportacion ? 'Aportación' : 'Retiro'} de capital${nota ? ' — ' + nota : ''}`,
        referencia: `CAPITAL-${id}`,
        idOperacion: `capital-${id}`,
        fecha: fecha ? `${fecha}T12:00:00` : undefined
    });
    if (!ok) {
        alert(`No se pudo registrar el movimiento en "${etiqueta}". Nada se guardó.`);
        return;
    }

    const movs = StorageService.get('capitalMovimientos', []);
    movs.push({
        id, tipo, monto, fecha,
        fechaIso: window.localISO ? window.localISO(new Date(fecha + 'T12:00:00')) : new Date(fecha).toISOString(),
        cuentaId, etiquetaCuenta: etiqueta, nota
    });
    StorageService.set('capitalMovimientos', movs);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: esAportacion ? 'CAPITAL_APORTACION' : 'CAPITAL_RETIRO',
            modulo: 'Finanzas', entidad: 'capitalMovimientos', entidadId: id,
            detalle: `${esAportacion ? 'Aportación' : 'Retiro'} de capital - ${_efDinero(monto)} (${etiqueta})`,
            monto, severidad: 'riesgo', datos: { cuentaId, etiqueta, nota }
        });
    }

    document.querySelector('[data-modal="capital-mov"]')?.remove();
    renderEstadosFinancieros();
}

function _efTotalesCapital() {
    const movs = StorageService.get('capitalMovimientos', []);
    const aportado = movs.filter(m => m.tipo === 'aportacion').reduce((s, m) => s + (Number(m.monto) || 0), 0);
    const retirado = movs.filter(m => m.tipo === 'retiro').reduce((s, m) => s + (Number(m.monto) || 0), 0);
    return { aportado, retirado, neto: aportado - retirado, movs };
}

// ---------------------------------------------------------------
// ESTADO DE RESULTADOS
// ---------------------------------------------------------------

// Categorías de gasto que se tratan como GASTO FINANCIERO (RIF) en vez de
// gasto operativo — según NIF B-3, intereses/comisiones bancarias no son
// parte de la operación del negocio. Detecta por palabras clave en la
// categoría del gasto (el usuario no tiene que hacer nada especial, solo
// nombrar la categoría de forma reconocible, p.ej. "Intereses bancarios").
const _EF_PALABRAS_GASTO_FINANCIERO = ['interes', 'interés', 'financiero', 'financiera', 'comision bancaria', 'comisión bancaria'];
function _efEsGastoFinanciero(categoria) {
    const c = String(categoria || '').toLowerCase();
    return _EF_PALABRAS_GASTO_FINANCIERO.some(p => c.includes(p));
}

function _efCalcularEstadoResultados(desdeStr, hastaStr) {
    const desde = _efParseFecha(desdeStr + 'T00:00:00');
    const hasta = _efParseFecha(hastaStr + 'T23:59:59');

    // 🛡️ NIF B-3 / NIF C-19 / NIF C-20: el interés que paga un cliente por
    // financiar su compra a crédito NO es venta de mercancía, es ingreso
    // financiero (RIF) — no debe mezclarse con "Ingresos por ventas" ni con
    // el Costo de Ventas (que se compara contra el precio de mercancía).
    // Reutilizamos el motor de interés ya existente en el sistema
    // (_rrcTotalesVenta/_rrcInteres de reportes-rentabilidad-cartera.js) en
    // vez de recalcular la resta nosotros mismos, para no volver a duplicar
    // esa fórmula por cuarta vez.
    // 🛡️ Ventas canceladas (Centro de Cancelaciones en ventas.js) se marcan
    // con estado/estatus 'Cancelada' pero NO generan un registro en
    // historialDevoluciones (van a historialCancelaciones, un array aparte).
    // Si no se excluyen aquí, su ingreso completo se queda contado como
    // venta real sin nada que lo reste — el costo de ventas sí se reversa
    // bien vía kardex (ver reingresosVenta abajo), pero el ingreso no.
    const ventas = StorageService.get('ventasRegistradas', []);
    const ventasEnRango = ventas.filter(v =>
        _efEnRango(v.fechaVenta || v.fecha, desde, hasta) &&
        v.estado !== 'Cancelada' && v.estatus !== 'Cancelada'
    );
    let ingresosVentas = 0;
    let ingresosFinancieros = 0;
    ventasEnRango.forEach(v => {
        if (typeof window._rrcTotalesVenta === 'function' && typeof window._rrcInteres === 'function') {
            const { totalMercancia, totalDocumento } = window._rrcTotalesVenta(v);
            ingresosVentas += totalMercancia;
            ingresosFinancieros += window._rrcInteres(totalDocumento, totalMercancia);
        } else {
            // Sin el motor compartido disponible: no hay forma segura de
            // separar interés de mercancía, se cuenta todo como venta.
            ingresosVentas += Number(v.totalMercancia || v.total) || 0;
        }
    });

    const devoluciones = StorageService.get('historialDevoluciones', []);
    const totalDevoluciones = devoluciones
        .filter(d => _efEnRango(d.fecha, desde, hasta))
        .reduce((s, d) => s + (Number(d.monto) || 0), 0);

    const kardex = StorageService.get('movimientosInventario', []);
    const salidasVentaMovs = kardex.filter(m => m.tipo === 'salida' && m.folioVenta && _efEnRango(m.fecha, desde, hasta));
    const reingresosVentaMovs = kardex.filter(m => m.tipo === 'entrada' && m.folioVenta && _efEnRango(m.fecha, desde, hasta));
    const salidasVenta = salidasVentaMovs.reduce((s, m) => s + (Number(m.valor) || 0), 0);
    const reingresosVenta = reingresosVentaMovs.reduce((s, m) => s + (Number(m.valor) || 0), 0);
    const costoVentasReal = Math.max(0, salidasVenta - reingresosVenta);

    // 🛡️ REPARACIÓN: si el kardex no tiene NINGUNA salida para el folio de una
    // venta del periodo (p.ej. porque se perdió historial, como pasó con el
    // vaciado accidental de movimientosInventario), el costo de esa venta se
    // estimaba en $0 — inflando la Utilidad Bruta sin ningún aviso. Para esos
    // folios (solo esos: si el kardex ya trae AL MENOS una salida real para el
    // folio, se confía en el kardex y no se toca nada, para no duplicar costo)
    // se estima el costo con el costo ACTUAL del producto × cantidad vendida.
    // Es una aproximación (el costo pudo cambiar desde la venta), así que se
    // reporta aparte y el reporte lo marca explícitamente en vez de mezclarlo
    // en silencio con el costo real del kardex.
    const foliosConKardexSalida = new Set(salidasVentaMovs.map(m => String(m.folioVenta)));
    const productosMap = new Map(StorageService.get('productos', []).map(p => [String(p.id), p]));

    // 🛡️ NUEVO: mermas/ajustes de inventario (botón "⚖️ Ajuste" en
    // inventario.js:2992-3057, ejecutarAjusteInv) escriben en
    // movimientosInventario con origen:'ajusteInventario' y
    // tipo:'Egreso (Merma/Ajuste)' o 'Ingreso (Sobrante/Ajuste)' — SIN
    // folioVenta, así que ya quedaban correctamente fuera de "Costo de
    // ventas" (no son una venta). Pero el registro tampoco guarda ningún
    // valor monetario (solo cantidad), y hasta ahora NINGÚN gasto operativo
    // los leía: la merma bajaba el stock (y por lo tanto el Inventario del
    // Balance, en silencio) pero nunca aparecía como pérdida en el Estado de
    // Resultados — mismo patrón que las comisiones. Se valúan aquí al costo
    // ACTUAL del producto (el movimiento no guarda el costo histórico de esa
    // fecha) y, si el producto no tiene costo capturado, NO se usa el
    // fallback de margen 25% (no hay precio de venta del que partir en una
    // merma) — simplemente se marca en productosMermaSinCosto para que se
    // vea, en vez de inventar un número.
    // 🛡️ REPARACIÓN: además del "⚖️ Ajuste" (ejecutarAjusteInv,
    // origen:'ajusteInventario'), la Toma de Inventario física
    // (toma-inventario.js) también da de baja/alta stock por diferencias de
    // conteo, y ese movimiento NO trae origen:'ajusteInventario' (usa
    // motivo:"Ajuste por toma fisica..." y tomaInventarioId) — con el filtro
    // anterior por origen, esas mermas por conteo físico quedaban fuera del
    // aviso sin que nadie se diera cuenta. En vez de listar cada origen a
    // mano (y volver a quedarme corto si aparece un cuarto mecanismo), se usa
    // el clasificador canónico que ya existe en inventario.js —
    // _kardexTipoBase/_kardexCantidadFirmada, el mismo que usa el propio
    // Kardex para saber qué es entrada/salida/ajuste/transferencia/
    // cancelación por patrón de texto — así cualquier movimiento nuevo que
    // clasifique como "ajuste" aquí también.
    const ajustesMovs = kardex.filter(m =>
        typeof window._kardexTipoBase === 'function' && window._kardexTipoBase(m) === 'ajuste' &&
        _efEnRango(m.fecha, desde, hasta)
    );
    const productosMermaSinCosto = new Map(); // productoId -> {productoId, nombre, ocurrencias}
    function _efEsAjusteEgreso(m) {
        if (typeof window._kardexCantidadFirmada === 'function') {
            return window._kardexCantidadFirmada(m, 'ajuste') < 0;
        }
        return /egreso|merma|salida/i.test(`${m.tipo || ''} ${m.concepto || ''} ${m.motivo || ''}`);
    }
    function _efValorAjuste(m) {
        const prod = productosMap.get(String(m.productoId ?? ''));
        const costo = Number(prod?.costo || prod?.precioCompra) || 0;
        const cant = Number(m.cantidad) || 0;
        if (costo <= 0 && cant > 0) {
            const pid = String(m.productoId ?? '');
            const nombre = m.productoNombre || prod?.nombre || '(sin nombre)';
            const entry = productosMermaSinCosto.get(pid) || { productoId: pid, nombre, ocurrencias: 0 };
            entry.ocurrencias += 1;
            productosMermaSinCosto.set(pid, entry);
        }
        return costo * cant;
    }
    const totalMermasBruto = ajustesMovs
        .filter(m => _efEsAjusteEgreso(m))
        .reduce((s, m) => s + _efValorAjuste(m), 0);
    const totalSobrantesAjuste = ajustesMovs
        .filter(m => !_efEsAjusteEgreso(m))
        .reduce((s, m) => s + _efValorAjuste(m), 0);
    const totalMermasNetas = Math.max(0, totalMermasBruto - totalSobrantesAjuste);

    // 🛡️ NUEVO: Modificación de Inventario (corrección de identidad de
    // producto — botón "🔁 Modificación" en inventario.js,
    // ejecutarModificacionInv). No es una merma (la pieza física sigue en
    // el negocio, nunca salió) ni una compra/venta: es cuando se capturó o
    // vendió bajo el producto equivocado del catálogo (ej. se dio de alta
    // una estufa Whirlpool que en realidad es Mabe). Se registran 2
    // movimientos (salida del producto origen + entrada del producto
    // destino) con origen:'modificacionProducto' y costoUnitario ya
    // congelado al momento del movimiento (no se recalcula con el costo
    // actual del producto, que pudo cambiar después). La diferencia de
    // costo entre ambos productos es una ganancia o pérdida real para el
    // Estado de Resultados -- nunca se mezcla con "Mermas y ajustes" ni se
    // recorta a cero si sale positiva (a diferencia de totalMermasNetas,
    // aquí SÍ puede ser ganancia neta del periodo).
    const modificacionesProductoMovs = kardex.filter(m =>
        m.origen === 'modificacionProducto' && _efEnRango(m.fecha, desde, hasta)
    );
    const totalGananciaPerdidaModificacionInventario = modificacionesProductoMovs.reduce((s, m) => {
        const costo = Number(m.costoUnitario) || 0;
        const cant = Number(m.cantidad) || 0;
        const esEntrada = typeof window._kardexTipoBase === 'function' && window._kardexTipoBase(m) === 'entrada';
        return s + (esEntrada ? 1 : -1) * costo * cant;
    }, 0);

    // 🛡️ REPARACIÓN: cuando ni el kardex NI el producto traen un costo
    // utilizable (costo=0 o vacío, precioCompra=0 o vacío — típicamente un
    // hueco de captura, no una compra gratis), la estimación de arriba
    // aportaba $0 SIN avisar, inflando el margen en silencio. Como último
    // recurso — y SOLO cuando de verdad no hay ningún dato de costo del que
    // partir — se asume un margen bruto del 25% sobre el precio de venta
    // registrado en la propia venta (costo = precio × 0.75). Es una
    // suposición, no un dato real, así que cada producto que cae en este
    // caso se registra en productosSinCostoDetectados para que Roberto lo
    // corrija de forma permanente en el catálogo (ver script de consola).
    const MARGEN_ASUMIDO_SIN_COSTO = 0.25;
    const productosSinCostoDetectados = new Map(); // productoId -> {productoId, nombre, ocurrencias, montoConMargenAsumido}
    function _efCostoUnitConFallback(a, prod) {
        const costoReal = Number(prod?.costo || prod?.precioCompra) || 0;
        if (costoReal > 0) return { costoUnit: costoReal, fueFallback: false };
        const precioUnit = Number(a.precio || a.precioContado) || 0;
        const costoUnit = precioUnit * (1 - MARGEN_ASUMIDO_SIN_COSTO);
        if (costoUnit > 0) {
            const pid = String(a.productoId ?? a.id ?? '');
            const nombre = a.nombre || prod?.nombre || '(sin nombre)';
            const cant = Number(a.cantidad) || 1;
            const entry = productosSinCostoDetectados.get(pid) || { productoId: pid, nombre, ocurrencias: 0, montoConMargenAsumido: 0 };
            entry.ocurrencias += 1;
            entry.montoConMargenAsumido += costoUnit * cant;
            productosSinCostoDetectados.set(pid, entry);
        }
        return { costoUnit, fueFallback: true };
    }

    let costoVentasEstimado = 0;
    let costoVentasPorMargenAsumido = 0;
    const foliosCostoEstimado = [];
    ventasEnRango.forEach(v => {
        const folio = String(v.folio || '');
        if (!folio || foliosConKardexSalida.has(folio)) return;
        const arts = Array.isArray(v.articulos) ? v.articulos : [];
        let costoEstimVenta = 0;
        arts.forEach(a => {
            const prod = productosMap.get(String(a.productoId ?? a.id ?? ''));
            const { costoUnit, fueFallback } = _efCostoUnitConFallback(a, prod);
            const cant = Number(a.cantidad) || 1;
            costoEstimVenta += costoUnit * cant;
            if (fueFallback) costoVentasPorMargenAsumido += costoUnit * cant;
        });
        if (costoEstimVenta > 0) {
            costoVentasEstimado += costoEstimVenta;
            foliosCostoEstimado.push(folio);
        }
    });
    const costoVentas = costoVentasReal + costoVentasEstimado;

    // 🛡️ REPARACIÓN (misma causa, lado inverso): una venta CANCELADA debe
    // regresar su costo vía kardex 'entrada' con folioVenta — eso es justo lo
    // que resta reingresosVenta arriba. Pero si esa 'entrada' tampoco quedó
    // en el kardex (mismo vaciado), el crédito se pierde. Se estima igual que
    // arriba: costo actual del producto × cantidad de
    // historialCancelaciones.articulosReingresados — pero SOLO cuando de
    // verdad se contó algún costo para esa venta en este periodo (ver guard
    // abajo: si la venta es de este mismo periodo y ni siquiera tiene salida
    // real en kardex, ventasEnRango ya la excluyó por completo y no hay nada
    // que reversar; estimarlo ahí duplicaría el crédito).
    const historialCancelaciones = StorageService.get('historialCancelaciones', []);
    const cancelacionesEnRango = historialCancelaciones.filter(c => _efEnRango(c.fecha, desde, hasta));
    const foliosConKardexEntrada = new Set(reingresosVentaMovs.map(m => String(m.folioVenta)));
    let reingresosEstimado = 0;
    const foliosReingresoEstimado = [];
    cancelacionesEnRango.forEach(c => {
        const folio = String(c.folio || '');
        if (!folio || foliosConKardexEntrada.has(folio)) return;
        const ventaOriginal = ventas.find(v => String(v.folio) === folio);
        const ventaEnEstePeriodo = !!ventaOriginal && _efEnRango(ventaOriginal.fechaVenta || ventaOriginal.fecha, desde, hasta);
        // Si la venta es de este mismo periodo Y tampoco tiene salida real en
        // kardex, de verdad no se contó ningún costo para ella en este
        // periodo (quedó fuera de ventasEnRango por estar cancelada, así que
        // ni siquiera entró a la estimación de arriba) — ahí sí no hay nada
        // que reversar. Pero si SÍ tiene una salida real en kardex (el bug
        // solo se comió la 'entrada' de reversa, no la 'salida' original),
        // ese costo real ya está adentro de salidasVenta pese a que la venta
        // esté cancelada — kardex no filtra por estado de venta — y si no se
        // credita aquí, se queda inflando el Costo de Ventas de una venta que
        // no debería aportar nada. Por eso el guard es sobre si el folio
        // tiene salida real, no sobre si la venta cayó en este periodo.
        if (ventaEnEstePeriodo && !foliosConKardexSalida.has(folio)) return;
        // articulosReingresados no siempre trae "precio" (algunos vienen del
        // modal de condiciones, solo con productoId/cantidad/color/destino),
        // así que para el fallback de margen se busca el precio en los
        // artículos de la venta original por productoId.
        const preciosVentaOriginal = new Map(
            (Array.isArray(ventaOriginal?.articulos) ? ventaOriginal.articulos : [])
                .map(a => [String(a.productoId ?? a.id ?? ''), Number(a.precio || a.precioContado) || 0])
        );
        const arts = Array.isArray(c.articulosReingresados) ? c.articulosReingresados : [];
        let creditoCancelacion = 0;
        arts.forEach(a => {
            const pid = String(a.productoId ?? a.id ?? '');
            const prod = productosMap.get(pid);
            const aConPrecio = { ...a, precio: a.precio ?? preciosVentaOriginal.get(pid) ?? 0 };
            const { costoUnit, fueFallback } = _efCostoUnitConFallback(aConPrecio, prod);
            const cant = Number(a.cantidad) || 1;
            creditoCancelacion += costoUnit * cant;
            if (fueFallback) costoVentasPorMargenAsumido -= costoUnit * cant; // es crédito: reduce lo ya marcado, no duplica el aviso
        });
        if (creditoCancelacion > 0) {
            reingresosEstimado += creditoCancelacion;
            foliosReingresoEstimado.push(folio);
        }
    });
    const costoVentasFinal = Math.max(0, costoVentas - reingresosEstimado);

    const gastos = StorageService.get('gastosOperativos', []);
    const gastosPorCategoria = {};
    let totalGastos = 0;
    let gastosFinancieros = 0;
    gastos.filter(g => _efEnRango(g.fecha, desde, hasta)).forEach(g => {
        const monto = Number(g.monto) || 0;
        if (_efEsGastoFinanciero(g.categoria)) {
            gastosFinancieros += monto;
            return; // no entra al desglose de gastos operativos
        }
        const cat = g.categoria || 'Sin categoría';
        gastosPorCategoria[cat] = (gastosPorCategoria[cat] || 0) + monto;
        totalGastos += monto;
    });

    // 🏷️ Comisiones bancarias de tarjetas de crédito (conciliacion.js, botón
    // "🏷️ + Comisión Bancaria" en Conciliación MSI) -- se guardan como una
    // cuentaMSI de 1 sola mensualidad con esComisionBancaria:true (así
    // reusan el motor de deuda/pago de tarjetas sin tocarlo). NIF B-3: es
    // gasto financiero (RIF), no gasto de operación -- mismo criterio que
    // los gastos categorizados "interés"/"comisión bancaria" arriba. Se
    // reconoce en base acumulada (fecha en que se causó la comisión, no la
    // fecha en que se cubre el corte mensual de la tarjeta).
    const cuentasMSIParaComisiones = StorageService.get('cuentasMSI', []);
    const comisionesBancariasTarjeta = cuentasMSIParaComisiones
        .filter(c => c.esComisionBancaria === true && _efEnRango(c.fechaCompra || c.fecha, desde, hasta))
        .reduce((s, c) => s + (Number(c.total) || 0), 0);
    gastosFinancieros += comisionesBancariasTarjeta;

    // 💸 "Otros ingresos y gastos" (NIF B-3): partidas ajenas a la operación
    // normal del negocio y que no encajan ni en Ventas ni en RIF -- el botón
    // "💸 Movimiento Manual" del Reporte de Flujo (reportes.js,
    // guardarMovManual) es exactamente para esto ("Gasto/Salida" o "Ingreso
    // Extra" de propósito genérico, sin categoría). Antes ese botón NUNCA
    // tocaba movimientosCaja (solo escribía en una tabla aislada,
    // movimientosManuales, que ni el Balance ni este Estado de Resultados
    // leían) -- se corrigió para que sí use _egresarCuenta/_ingresarCuenta
    // como cualquier otro movimiento real, así que ahora vive en
    // movimientosCaja con referencia "MOV-MANUAL-...", identificable aquí.
    const movimientosCajaParaManuales = StorageService.get('movimientosCaja', []);
    const movimientosManualesEnRango = movimientosCajaParaManuales.filter(m =>
        String(m.referencia || '').startsWith('MOV-MANUAL-') && _efEnRango(m.fecha, desde, hasta)
    );
    const otrosIngresos = movimientosManualesEnRango
        .filter(m => m.tipo === 'ingreso')
        .reduce((s, m) => s + (Number(m.monto) || 0), 0);
    const otrosGastos = movimientosManualesEnRango
        .filter(m => m.tipo === 'egreso')
        .reduce((s, m) => s + (Number(m.monto) || 0), 0);
    const otrosIngresosYGastos = otrosIngresos - otrosGastos;

    const prestamos = StorageService.get('prestamosOtorgados', []);
    const incobrablesPrestamos = prestamos
        .filter(p => p.estado === 'Incobrable' && _efEnRango(p.fechaIncobrable || p.fecha, desde, hasta))
        .reduce((s, p) => s + (Number(p.saldoPendiente) || 0), 0);

    // 🛡️ CORREGIDO: esta línea solo leía prestamosOtorgados (préstamos de
    // efectivo) -- nunca cuentasPorCobrar (las ventas a crédito, el producto
    // principal del negocio). El Balance (_efCalcularBalanceGeneral) ya
    // resta reservaCxCIncobrable del activo cuando se marca una cuenta
    // incobrable (marcarIncobrable, cxc.js) -- pero esa resta nunca pasaba
    // por aquí como gasto en ningún periodo, así que la utilidad neta
    // reportada no bajaba aunque el Balance sí, exactamente el mismo
    // desfase que ya corregimos con cupones/comisiones/anticipos. Esto
    // importa más aquí que en cualquier otro rubro: el 100% del interés de
    // una venta a crédito se reconoce de golpe en el mes de la venta (ver
    // ingresosFinancieros arriba), así que si la cuenta después resulta
    // incobrable, ese interés (más la utilidad de mercancía) ya se había
    // contado como ganancia y necesita revertirse en algún lado.
    const cuentasPorCobrarParaIncobrables = StorageService.get('cuentasPorCobrar', []);
    const incobrablesCxC = cuentasPorCobrarParaIncobrables
        .filter(c => c.incobrable === true && _efEnRango(c.incobrableFecha, desde, hasta))
        .reduce((s, c) => s + ((typeof window._calcularEstadoCuenta === 'function'
            ? Number(window._calcularEstadoCuenta(c.folio)?.saldoTotal)
            : Number(c.saldoActual)) || 0), 0);
    const incobrables = incobrablesPrestamos + incobrablesCxC;

    // 🎟️ Cupones de saldo a favor por pronto pago (cxc.js): NIF D-1 los trata
    // como contraprestación variable de la venta original -- el mecanismo es
    // un "pasivo por reembolso" que se remide cada vez que cambia la
    // circunstancia, y esa remedición SIEMPRE pasa por resultados (nunca es
    // "gratis" para el Estado de Resultados, aunque tampoco es un gasto
    // operativo nuevo -- es Ingreso Financiero, porque el monto del cupón se
    // calculó exactamente como el interés que se le regresa al cliente, ver
    // _cxcCalcularCuponPronto).
    // - Emisión (liquida a tiempo): la circunstancia pasa de "incierta" a
    //   "cierta y conocida" -- se resta de RIF en el periodo de emisión.
    // - Vencimiento o cancelación sin canjear (breakage): la circunstancia
    //   pasa a "ya no se debe" -- se recupera como RIF en el periodo que
    //   ocurre. El vencimiento conserva montoDisponible tal cual estaba al
    //   marcarse 'Vencido' (_cxcMarcarCuponesVencidos no lo toca); la
    //   cancelación usa montoAlCancelar porque _cxcAnularCuponPorAbono sí
    //   resetea montoDisponible a 0 al cancelar.
    // - Canje (se usa como forma de pago en una compra futura): SIN efecto
    //   aquí -- el descuento ya se reconoció al emitir; volver a restarlo en
    //   la venta donde se canjea sería doble conteo, y además rompería la
    //   asociación de ingresos y gastos (NIF A-2): esa venta futura puede no
    //   tener ninguna relación con el crédito que originó el cupón.
    const cuponesCliente = StorageService.get('cuponesCliente', []);
    // 💰 Los saldos a favor por SOBRANTE de abono (esSobrante) son dinero recibido del cliente, no un beneficio
    // otorgado: no se restan al emitirse ni se recuperan al cancelarse. Solo viven en el Balance (pasivo).
    const cuponesEmitidosEnPeriodo = cuponesCliente
        .filter(c => !c.esSobrante && _efEnRango(c.fechaEmision, desde, hasta))
        .reduce((s, c) => s + (Number(c.montoOriginal) || 0), 0);
    const cuponesVencidosEnPeriodo = cuponesCliente
        .filter(c => !c.esSobrante && c.estado === 'Vencido' && _efEnRango(c.fechaMarcadoVencido, desde, hasta))
        .reduce((s, c) => s + (Number(c.montoDisponible) || 0), 0);
    const cuponesCanceladosEnPeriodo = cuponesCliente
        .filter(c => !c.esSobrante && c.estado === 'Cancelado' && _efEnRango(c.fechaCancelacion, desde, hasta))
        .reduce((s, c) => s + (Number(c.montoAlCancelar) || 0), 0);
    const cuponesRecuperadosEnPeriodo = cuponesVencidosEnPeriodo + cuponesCanceladosEnPeriodo;

    // 🆕 Condonaciones por política de pago anticipado SIN cupón (plan de
    // 1 mes, o cuentas vigentes de antes del cambio a cupones -- ver
    // _cxcRegistrarCondonacionPolitica en cxc.js). El ingreso financiero de
    // esa venta ya se contó completo arriba desde el día de la venta
    // (ingresosFinancieros usa el total nominal del documento) -- si al
    // final se condonó parte de ese interés porque el cliente liquidó
    // dentro de su plazo, ese ingreso nunca se cobró de verdad y hay que
    // restarlo aquí, igual que se resta un cupón emitido.
    const condonacionesPolitica = StorageService.get('condonacionesPolitica', []);
    const condonacionesPoliticaEnPeriodo = condonacionesPolitica
        .filter(c => _efEnRango(c.fecha, desde, hasta))
        .reduce((s, c) => s + (Number(c.monto) || 0), 0);

    // 🛡️ REPARACIÓN: las comisiones de vendedores se acumulan en
    // comisionesRegistradas (vendedores.js) al cerrar la venta, y su pago se
    // hace vía _egresarCuenta (mueve caja, ver bancos/vendedores) — pero
    // NINGUNO de los dos toca gastosOperativos, así que nunca aparecían como
    // gasto en el Estado de Resultados aunque sí bajan el efectivo real.
    // Se reconocen aquí en base acumulada (fecha de la venta que las generó,
    // no fecha de pago) para que casen con el ingreso de esa misma venta —
    // igual que ya se hace para el resto del Estado de Resultados. Se
    // excluyen las comisiones de ventas que terminaron canceladas (mismo
    // criterio que ventasEnRango arriba) porque esa venta ya no aporta
    // ingreso en este reporte y no debería aportar su comisión tampoco.
    const foliosCancelados = new Set(
        ventas.filter(v => v.estado === 'Cancelada' || v.estatus === 'Cancelada').map(v => String(v.folio))
    );
    const comisionesRegistradas = StorageService.get('comisionesRegistradas', []);
    // 📥 Comisión por abono (comisionesAbono, vendedores.js): se devenga con la
    // fecha del abono; las anuladas no cuentan.
    const totalComisionesAbono = StorageService.get('comisionesAbono', [])
        .filter(c => c.estado !== 'Anulada' && !c.abonoAnulado && _efEnRango(c.fecha, desde, hasta))
        .reduce((s, c) => s + (Number(c.montoComision) || 0), 0);
    // 🏁 Bono por cuenta saldada (bonosCuentaSaldada, vendedores.js): igual que la
    // comisión de venta, se devenga con la fecha de la venta que generó la reserva
    // (monto vivo: reserva mientras la cuenta está vigente, interés real al saldarse)
    // y se excluyen anulados y ventas canceladas.
    const totalBonosCuentaSaldada = (typeof window.bonosCuentaSaldadaVista === 'function' ? window.bonosCuentaSaldadaVista() : [])
        .filter(b => ['Reservada', 'Pendiente', 'Pagada'].includes(b.estadoVivo)
            && !foliosCancelados.has(String(b.folioCXC))
            && _efEnRango(b.fecha || b.fechaPago, desde, hasta))
        .reduce((s, b) => s + (Number(b.montoVivo) || 0), 0);
    const totalComisiones = comisionesRegistradas
        .filter(c => _efEnRango(c.fecha, desde, hasta) && !foliosCancelados.has(String(c.folio)))
        .reduce((s, c) => s + (Number(c.montoComision) || 0), 0) + totalComisionesAbono + totalBonosCuentaSaldada;

    const ingresosNetos = ingresosVentas - totalDevoluciones;
    const utilidadBruta = ingresosNetos - costoVentasFinal;
    // Cuentas incobrables: NIF las clasifica como gasto de operación (venta/
    // administración), NO como parte del RIF.
    const utilidadOperacion = utilidadBruta - totalComisiones - totalMermasNetas - totalGastos - incobrables + totalGananciaPerdidaModificacionInventario;
    const rif = ingresosFinancieros - gastosFinancieros - cuponesEmitidosEnPeriodo + cuponesRecuperadosEnPeriodo - condonacionesPoliticaEnPeriodo;
    const utilidadNeta = utilidadOperacion + otrosIngresosYGastos + rif;

    return {
        desde: desdeStr, hasta: hastaStr,
        ingresosVentas, totalDevoluciones, ingresosNetos,
        costoVentas: costoVentasFinal, costoVentasReal,
        costoVentasEstimado, foliosCostoEstimado,
        costoVentasPorMargenAsumido: Math.max(0, costoVentasPorMargenAsumido),
        margenAsumidoSinCostoPct: MARGEN_ASUMIDO_SIN_COSTO * 100,
        productosSinCostoDetectados: Array.from(productosSinCostoDetectados.values())
            .sort((a, b) => b.montoConMargenAsumido - a.montoConMargenAsumido),
        reingresosEstimado, foliosReingresoEstimado,
        utilidadBruta,
        totalComisiones,
        totalMermasNetas, totalMermasBruto, totalSobrantesAjuste,
        productosMermaSinCosto: Array.from(productosMermaSinCosto.values())
            .sort((a, b) => b.ocurrencias - a.ocurrencias),
        totalGananciaPerdidaModificacionInventario,
        gastosPorCategoria, totalGastos, incobrables, incobrablesPrestamos, incobrablesCxC, utilidadOperacion,
        otrosIngresos, otrosGastos, otrosIngresosYGastos,
        ingresosFinancieros, gastosFinancieros, comisionesBancariasTarjeta,
        cuponesEmitidosEnPeriodo, cuponesRecuperadosEnPeriodo,
        cuponesVencidosEnPeriodo, cuponesCanceladosEnPeriodo,
        condonacionesPoliticaEnPeriodo,
        rif,
        utilidadNeta
    };
}

// ---------------------------------------------------------------
// BALANCE GENERAL
// ---------------------------------------------------------------

// Reconstruye el saldo de una lista de cuentas (efectivo o bancarias) a una
// fecha de corte. Parte del saldo YA RECALCULADO EN VIVO desde
// movimientosCaja (saldosCalculados, vía _bancosCalcularSaldosDesdeMovimientos
// en bancos.js) en vez del campo c.saldo guardado en el registro -- ver nota
// abajo sobre por qué c.saldo no es confiable por sí solo -- y deshace los
// movimientos posteriores a esa fecha (ingreso posterior se resta, egreso
// posterior se suma de vuelta) para reconstruir el saldo histórico.
function _efSaldoCuentasAFecha(cuentas, tipoCuenta, hastaDate, movimientosCaja, saldosCalculados) {
    return cuentas.map((c, index) => {
        const key = tipoCuenta === 'banco' ? (c.banco || c.id) : c.id;
        const saldoBase = (saldosCalculados && saldosCalculados[key] !== undefined)
            ? Number(saldosCalculados[key]) || 0
            : Number(c.saldo) || 0; // respaldo si bancos.js no está cargado, o la cuenta no matcheó ningún movimiento
        // 🛡️ CORREGIDO: filtraba con String(m.cuenta) === String(c.id) -- una
        // comparación simple que validator.js documenta explícitamente como
        // INCORRECTA: "ÚNICA función de verdad para '¿este movimiento es de
        // esta cuenta?'" es movimientoPerteneceACuenta (revisa etiquetaCuenta/
        // cuenta/cuentaId/origen contra id/nombre/banco, normalizados) --
        // exactamente la que ya usa _bancosCalcularSaldosDesdeMovimientos para
        // armar saldosCalculados arriba. Sin esto, un movimiento identificado
        // por cuentaId o etiquetaCuenta (en vez de cuenta) se colaba sin
        // deshacerse en un corte histórico, aunque sí contara en el saldo
        // actual -- desalineando el saldo reconstruido a una fecha pasada.
        const aliases = (typeof window.movimientoPerteneceACuenta === 'function')
            ? (tipoCuenta === 'banco'
                ? (typeof window._bancosAliasesDebito === 'function' ? window._bancosAliasesDebito({ banco: key, id: c.id, nombre: c.nombre }) : [c.id])
                : (typeof window._bancosAliasesCaja === 'function' ? window._bancosAliasesCaja(c, index) : [c.id]))
            : null;
        const efectoPosterior = movimientosCaja
            .filter(m => (aliases ? window.movimientoPerteneceACuenta(m, aliases) : String(m.cuenta) === String(c.id))
                && _efParseFecha(m.fecha) > hastaDate)
            .reduce((s, m) => s + (m.tipo === 'ingreso' ? Number(m.monto) || 0 : -(Number(m.monto) || 0)), 0);
        return { ...c, saldoAFecha: saldoBase - efectoPosterior };
    });
}

function _efCalcularBalanceGeneral(hastaStr) {
    const hasta = _efParseFecha(hastaStr + 'T23:59:59');
    const hoyStr = _efHoyInput();
    const esHistorico = hastaStr !== hoyStr;

    // 🛡️ CORREGIDO: antes se partía de c.saldo (el campo guardado en
    // cuentasEfectivo/cuentas-bancarias) -- pero el propio bancos.js
    // (renderCuentasBancarias) ya sabe que ese campo puede desincronizarse
    // de lo que dicen los movimientos reales: calcula AMBOS valores
    // ("guardado" vs "calculado" desde movimientosCaja) y muestra una
    // advertencia visible cuando difieren. finanzas-estados.js leía el
    // "guardado" sin ninguna de esas comprobaciones, así que un desface ahí
    // (detectable en Mis Cuentas Bancarias) se colaba silenciosamente al
    // Balance. Ahora se usa _bancosCalcularSaldosDesdeMovimientos (la misma
    // función que arma esa comparación) como fuente principal.
    const movimientosCaja = StorageService.get('movimientosCaja', []);
    const saldosDesdeMov = (typeof window._bancosCalcularSaldosDesdeMovimientos === 'function')
        ? window._bancosCalcularSaldosDesdeMovimientos()
        : null;
    const efectivo = _efSaldoCuentasAFecha(StorageService.get('cuentasEfectivo', []), 'efectivo', hasta, movimientosCaja, saldosDesdeMov?.saldosCajas);
    const bancos = _efSaldoCuentasAFecha(StorageService.get('cuentas-bancarias', []), 'banco', hasta, movimientosCaja, saldosDesdeMov?.saldosDebito);
    const totalEfectivoBancos = [...efectivo, ...bancos].reduce((s, c) => s + (Number(c.saldoAFecha) || 0), 0);

    // 🛡️ CORREGIDO: leía c.saldoActual directo del registro -- pero ese campo
    // NO es la fuente de verdad del saldo real. Lo confirmé contra el propio
    // comentario de cxc.js (_cxcAjustarPagaresPorEnganche): "el 'Saldo
    // actual' que se muestra en Mis Cuentas y en el Estado de Cuenta NO sale
    // de cuenta.saldoActual: sale de _calcularEstadoCuenta(folio), que solo
    // suma los pagarés Pendiente/Parcial". TODOS los demás módulos que
    // muestran cartera (dashboard, dashboard.js, dos reportes de crédito,
    // ARC v3, Mis Cuentas, condonar-deuda.js) ya usan _calcularEstadoCuenta
    // -- finanzas-estados.js era el único que leía el campo crudo, así que
    // en cuanto una cuenta tuviera un ajuste de enganche (u otro caso que
    // solo toque pagarés sin tocar cuenta.saldoActual) el Balance quedaba
    // desalineado de la cartera real que ves en cualquier otro reporte.
    // Además, _calcularEstadoCuenta incluye los moratorios pendientes en
    // saldoTotal (cuenta.saldoActual nunca los cargaba), así que de paso
    // esto también agrega ese saldo que antes no aparecía en ningún lado.
    const cxc = StorageService.get('cuentasPorCobrar', []).filter(c => c.estado !== 'Cancelado');
    const _efSaldoRealCuenta = (c) => (typeof window._calcularEstadoCuenta === 'function')
        ? Number(window._calcularEstadoCuenta(c.folio)?.saldoTotal) || 0
        : Number(c.saldoActual) || 0; // respaldo si cxc.js no está cargado en la página
    const totalCxCCreditoBruto = cxc.reduce((s, c) => s + _efSaldoRealCuenta(c), 0);
    const reservaCxCIncobrable = cxc.filter(c => c.incobrable === true).reduce((s, c) => s + _efSaldoRealCuenta(c), 0);
    const totalCxCCredito = Math.max(0, totalCxCCreditoBruto - reservaCxCIncobrable);

    // 🛡️ Apartados (layaway) son una cuenta por cobrar aparte de
    // cuentasPorCobrar: el cliente debe el saldoPendiente pero la mercancía
    // sigue en tienda (no se entrega hasta liquidar, ver ventas.js). Sin
    // esto, ese saldo por cobrar no existía en ningún lado del Balance.
    // Solo 'Pendiente' tiene saldo real: 'Liquidado'/'Entregado' ya están en
    // 0, 'Cancelado' se revierte aparte, 'Migrado a Crédito' ya vive en
    // cuentasPorCobrar.
    const apartados = StorageService.get('apartados', []).filter(a => a.estado === 'Pendiente');
    const totalApartadosPorCobrar = apartados.reduce((s, a) => s + (Number(a.saldoPendiente) || 0), 0);
    const totalCxC = totalCxCCredito + totalApartadosPorCobrar;

    // 🛡️ REPARACIÓN: antes se excluían los préstamos incobrables en silencio
    // (filter previo a sumar) — el activo bajaba pero no había ningún
    // renglón que mostrara esa reserva, igual que pedías. Ahora se calcula
    // bruto y la reserva aparte, para juntarla con la de CxC en un solo
    // renglón explícito "Reserva para cuentas incobrables".
    const prestamosTodos = StorageService.get('prestamosOtorgados', []);
    const totalPrestamosBruto = prestamosTodos.reduce((s, p) => s + (Number(p.saldoPendiente) || 0), 0);
    const reservaPrestamosIncobrable = prestamosTodos.filter(p => p.estado === 'Incobrable').reduce((s, p) => s + (Number(p.saldoPendiente) || 0), 0);
    const totalPrestamosPorCobrar = Math.max(0, totalPrestamosBruto - reservaPrestamosIncobrable);

    const totalReservaIncobrables = reservaCxCIncobrable + reservaPrestamosIncobrable;

    // 🛡️ Inventario: stock nuevo + stockSegunda (mercancía devuelta/dañada,
    // vive en un campo aparte — ver inventario.js línea ~1908 — y antes no
    // se sumaba, así que ese valor desaparecía del Balance). Se resta la
    // mercancía en consignación activa (consignacionesActivas.cantidadPendiente):
    // esa mercancía SÍ está físicamente en tienda y cuenta en p.stock, pero
    // todavía es propiedad del proveedor (se recibió "sin CxP" a propósito,
    // ver compras.js), así que no debe contarse como activo propio hasta que
    // se venda o se marque "Ya es mía" (liquidarConsignacionComoPropia).
    const productos = StorageService.get('productos', []);
    const totalInventarioBruto = productos.reduce((s, p) => {
        const costo = Number(p.costo || p.precioCompra) || 0;
        const stockNuevo = Number(p.stock) || 0;
        const stockSegunda = Number(p.stockSegunda) || 0;
        return s + (stockNuevo + stockSegunda) * costo;
    }, 0);
    const consignaciones = StorageService.get('consignacionesActivas', []);
    const totalConsignacionNoPropia = consignaciones.reduce((s, c) => s + (Number(c.cantidadPendiente) || 0) * (Number(c.costoUnitario) || 0), 0);
    const totalInventario = Math.max(0, totalInventarioBruto - totalConsignacionNoPropia);

    // 🛡️ Se excluyen registros marcados liquidados por flag (pagado/liquidado/
    // estado) aunque su campo de saldo no se haya quedado en exactamente 0 --
    // mismo criterio que ya usa compras.js (_consigCxpLiquidada) en los flujos
    // de CxP por consignación, donde depender solo del campo de saldo no es
    // suficiente porque hay casos que marcan el flag sin dejar el saldo en
    // cero exacto.
    const cxp = StorageService.get('cuentasPorPagar', []).filter(c => {
        if (typeof window._consigCxpLiquidada === 'function') return !window._consigCxpLiquidada(c);
        return true; // respaldo si compras.js no está cargado en la página
    });
    const totalCxP = cxp.reduce((s, c) => s + Math.max(0, Number(c.saldoPendiente ?? c.saldo) || 0), 0);

    // Deuda con el banco por compras a Tarjeta de Crédito a Meses Sin
    // Intereses (bancos.js / cuentasMSI). Mismo cálculo que usa
    // renderDashboardMSI: total de la compra menos lo ya pagado, por cada
    // cuenta MSI. Sin esto el pasivo queda incompleto y las "Utilidades
    // acumuladas" (que se calculan como residual) se inflan de más.
    // 🛡️ CORREGIDO (y vuelto a corregir): mi versión anterior usaba
    // deuda.calendario como fuente principal por ser más granular -- pero
    // encontré que el propio dashboard de MSI que Roberto ve todos los días
    // (_msiCalcularResumen, usado por renderCuentasMSI en "Seguimiento de
    // Compras MSI") NO usa calendario -- usa exactamente el criterio de dos
    // niveles (montoPagado si existe, si no pagosRealizados × cuotaMensual).
    // Si aquí uso una fórmula más precisa pero DISTINTA a la que ve todos los
    // días, el Balance vuelve a desalinearse de "la cartera del sistema" --
    // el mismo problema que ya arreglamos con cuentasPorCobrar. Mejor llamar
    // directo a la función canónica del dashboard: así quedan garantizados
    // idénticos para siempre, sea cual sea la fórmula que se use ahí.
    const cuentasMSI = StorageService.get('cuentasMSI', []);
    const totalDeudaMSI = cuentasMSI.reduce((s, d) => {
        if (typeof window._msiCalcularResumen === 'function') {
            return s + (Number(window._msiCalcularResumen(d)?.saldo) || 0);
        }
        // respaldo si bancos.js no está cargado en la página
        const total = parseFloat(String(d.total || 0).replace(/[$,]/g, '')) || 0;
        const cuota = parseFloat(String(d.cuotaMensual || 0).replace(/[$,]/g, '')) || 0;
        const pagado = d.montoPagado !== undefined ? Number(d.montoPagado) || 0 : (Number(d.pagosRealizados) || 0) * cuota;
        return s + Math.max(0, total - pagado);
    }, 0);

    // 🛡️ Saldo a favor de proveedores (compras.js / saldosFavorProveedores):
    // crédito real que un proveedor nos debe (p. ej. por "Devolución sin
    // compra"), aplicable a compras futuras. Es un activo — antes no se
    // mostraba en ningún lado del Balance.
    const saldosFavorProveedores = StorageService.get('saldosFavorProveedores', []);
    const totalSaldoFavorProveedores = saldosFavorProveedores.reduce((s, x) => s + Math.max(0, Number(x.montoDisponible) || 0), 0);

    // 🎟️ Cupones de saldo a favor emitidos a clientes (beneficio por pago
    // anticipado, convertido en cupón en vez de condonarse): es dinero/valor
    // que le debemos a los clientes hasta que lo canjeen o venza -- un
    // pasivo real que hasta ahora no aparecía en ningún lado del Balance.
    // Se excluyen los ya vencidos: aunque el barrido perezoso
    // (_cxcMarcarCuponesVencidos, cxc.js) no haya corrido todavía sobre
    // ellos, ya no representan una obligación real de canje.
    const cuponesCliente = StorageService.get('cuponesCliente', []);
    const totalCuponesPorCanjear = cuponesCliente
        .filter(c => !c.esSobrante && c.estado === 'Activo' && !(typeof window._cxcCuponVencido === 'function'
            ? window._cxcCuponVencido(c)
            : (c.fechaVencimiento && new Date(c.fechaVencimiento) < new Date()))) // respaldo si cxc.js no está cargado
        .reduce((s, c) => s + Math.max(0, Number(c.montoDisponible) || 0), 0);

    // 💰 Saldos a favor de clientes por SOBRANTE de abono (cxc.js, _cxcRegistrarSobranteSaldoFavor): el cliente
    // pagó de más, el dinero ya está en caja/bancos (activo) y se le debe -- es un PASIVO, no una cuenta por
    // cobrar. No vence y no pasa por el Estado de Resultados.
    const totalSaldosFavorClientes = cuponesCliente
        .filter(c => c.esSobrante && c.estado === 'Activo')
        .reduce((s, c) => s + Math.max(0, Number(c.montoDisponible) || 0), 0);

    // 💵 Anticipos de comisión a vendedores (vendedores.js): cuando se
    // registra un anticipo, _egresarCuenta SÍ baja el efectivo real, pero ese
    // dinero no se perdió -- se convirtió en un derecho de cobro contra el
    // vendedor (se descuenta de su próxima comisión, o él lo regresa en
    // efectivo). Es un activo -- antes no aparecía en ningún lado del
    // Balance, así que cada anticipo hacía bajar las utilidades acumuladas
    // (residual) como si fuera una pérdida, cuando en realidad solo cambió
    // efectivo por una cuenta por cobrar.
    const anticiposComision = StorageService.get('anticiposComisionVendedor', []);
    const totalAnticiposComisionPorCobrar = anticiposComision.reduce((s, a) => {
        if (typeof window._anticipoSaldoPendiente === 'function') return s + window._anticipoSaldoPendiente(a);
        return s + Math.max(0, Number(a.saldoPendiente ?? a.monto) || 0); // respaldo si vendedores.js no está cargado
    }, 0);

    // 💼 Comisiones devengadas y aún no pagadas (comisionesRegistradas,
    // estado 'Pendiente'): _efCalcularEstadoResultados ya las gasta en base
    // devengada (al momento de la venta que las generó), no hasta que se
    // pagan -- así que mientras sigan sin pagarse, son un pasivo real (se le
    // deben al vendedor) que antes no aparecía en el Balance. Sin este
    // pasivo, las utilidades acumuladas quedaban sobreestimadas por el monto
    // pendiente de pago.
    const comisionesRegistradasParaPasivo = StorageService.get('comisionesRegistradas', []);
    const totalComisionesPorPagar = comisionesRegistradasParaPasivo
        .filter(c => c.estado === 'Pendiente')
        .reduce((s, c) => s + (Number(c.montoComision) || 0), 0)
        // 📥 más las comisiones por abono aún sin pagar (tabla propia)
        + StorageService.get('comisionesAbono', [])
            .filter(c => c.estado === 'Pendiente' && !c.abonoAnulado)
            .reduce((s, c) => s + (Number(c.montoComision) || 0), 0)
        // 🏁 más los bonos por cuenta saldada reservados o por pagar
        + (typeof window.bonosCuentaSaldadaVista === 'function' ? window.bonosCuentaSaldadaVista() : [])
            .filter(b => b.estadoVivo === 'Reservada' || b.estadoVivo === 'Pendiente')
            .reduce((s, b) => s + (Number(b.montoVivo) || 0), 0);

    const totalActivo = totalEfectivoBancos + totalCxC + totalPrestamosPorCobrar + totalInventario + totalSaldoFavorProveedores + totalAnticiposComisionPorCobrar;
    const totalPasivo = totalCxP + totalDeudaMSI + totalCuponesPorCanjear + totalSaldosFavorClientes + totalComisionesPorPagar;

    const { neto: capitalAportadoNeto, aportado, retirado } = _efTotalesCapital();
    const utilidadesAcumuladas = totalActivo - totalPasivo - capitalAportadoNeto;
    const totalCapital = capitalAportadoNeto + utilidadesAcumuladas;

    return {
        hasta: hastaStr, esHistorico,
        efectivo, bancos, totalEfectivoBancos,
        totalCxC, totalCxCCreditoBruto, totalCxCCredito, totalApartadosPorCobrar,
        totalPrestamosBruto, totalPrestamosPorCobrar,
        reservaCxCIncobrable, reservaPrestamosIncobrable, totalReservaIncobrables,
        totalInventario,
        totalSaldoFavorProveedores,
        totalCuponesPorCanjear,
        totalSaldosFavorClientes,
        totalAnticiposComisionPorCobrar,
        totalActivo,
        totalCxP, totalDeudaMSI, totalComisionesPorPagar, totalPasivo,
        capitalAportado: aportado, capitalRetirado: retirado, capitalAportadoNeto,
        utilidadesAcumuladas, totalCapital
    };
}

// ---------------------------------------------------------------
// ESTADO DE FLUJO DE EFECTIVO (NIF B-2, método directo)
// ---------------------------------------------------------------
// La NIF B-2 permite método directo o indirecto para la actividad de
// operación. Se eligió DIRECTO aquí porque el sistema reconstruye el saldo
// histórico de Efectivo y Bancos movimiento por movimiento (ver
// _efSaldoCuentasAFecha) pero NO reconstruye CxC/Inventario/CxP a fechas
// pasadas (solo su saldo ACTUAL, ver nota al inicio del archivo) -- el
// método indirecto necesitaría esos históricos para conciliar la Utilidad
// Neta contra el cambio en Efectivo, y hoy no existen. El método directo
// solo necesita clasificar cada movimiento de movimientosCaja por su
// actividad (operación/inversión/financiamiento), que sí se puede hacer con
// el patrón de "referencia" que cada módulo ya usa de forma consistente.
function _efClasificarFlujoCaja(m) {
    const ref = String(m.referencia || '');
    // Transferencia entre cuentas propias del negocio (bancos.js,
    // transferirEntreCuentas): no es una entrada/salida de efectivo del
    // negocio como entidad, es efectivo moviéndose de un bolsillo a otro.
    // Siempre debe sumar ~0 en el periodo -- si no, algo quedó descuadrado
    // (transferencia a medias) y se muestra aparte para que se note.
    if (/^TR-/.test(ref)) return 'transferencia';
    // Aportaciones/retiros del dueño (finanzas-estados.js, guardarMovimientoCapital).
    if (/^CAPITAL-/.test(ref)) return 'financiamiento';
    // Reembolso de proveedor por compra a MSI no entregada (bancos.js): se
    // liga a la deuda bancaria de MSI (pasivo de financiamiento), no a la
    // operación normal de venta de mercancía.
    if (/^MSI-/.test(ref)) return 'financiamiento';
    // Préstamos otorgados a terceros y su cobro (prestamos.js): no es la
    // actividad principal del negocio (venta de mercancía a crédito/contado),
    // es una inversión de excedentes de efectivo.
    if (/^PRESTAMO-/.test(ref) || /^ABONO-PRESTAMO-/.test(ref)) return 'inversion';
    // Todo lo demás es operación: ventas de contado (VENTA-), abonos de
    // CxC/apartados (ABONO-, ABN-APT-), compras y pagos a proveedores
    // (COMPRA-, ABONO-PROV-, anticipos/recepciones OC, consignación),
    // gastos (GASTO-), comisiones y anticipos a vendedores, devoluciones,
    // ajustes de corte de caja, movimientos manuales (MOV-MANUAL-).
    return 'operacion';
}

function _efDiaAnteriorStr(fechaStr) {
    const d = new Date(fechaStr + 'T12:00:00');
    d.setDate(d.getDate() - 1);
    return d.toISOString().slice(0, 10);
}

function _efCalcularFlujoEfectivo(desdeStr, hastaStr) {
    const desde = _efParseFecha(desdeStr + 'T00:00:00');
    const hasta = _efParseFecha(hastaStr + 'T23:59:59');
    const movs = StorageService.get('movimientosCaja', []).filter(m => _efEnRango(m.fecha, desde, hasta));

    const grupos = { operacion: [], inversion: [], financiamiento: [], transferencia: [] };
    movs.forEach(m => grupos[_efClasificarFlujoCaja(m)].push(m));

    const cobros = lista => lista.filter(m => m.tipo === 'ingreso').reduce((s, m) => s + (Number(m.monto) || 0), 0);
    const pagos = lista => lista.filter(m => m.tipo === 'egreso').reduce((s, m) => s + (Number(m.monto) || 0), 0);
    const neto = lista => cobros(lista) - pagos(lista);

    const flujoOperacion = neto(grupos.operacion);
    const flujoInversion = neto(grupos.inversion);
    const flujoFinanciamiento = neto(grupos.financiamiento);
    const flujoNetoPeriodo = flujoOperacion + flujoInversion + flujoFinanciamiento;
    const netoTransferencias = neto(grupos.transferencia); // debe dar ~0; si no, hay una transferencia a medias

    // Efectivo inicial/final vía el mismo motor que usa el Balance General
    // (reconstrucción real desde movimientosCaja, no un cálculo aparte) --
    // así el Flujo de Efectivo y el Balance siempre parten de la misma
    // fuente de verdad para "cuánto efectivo/bancos hay".
    const efectivoInicial = _efCalcularBalanceGeneral(_efDiaAnteriorStr(desdeStr)).totalEfectivoBancos;
    const efectivoFinal = _efCalcularBalanceGeneral(hastaStr).totalEfectivoBancos;
    const cuadra = Math.abs((efectivoFinal - efectivoInicial) - flujoNetoPeriodo) < 1;

    return {
        desde: desdeStr, hasta: hastaStr,
        cobrosOperacion: cobros(grupos.operacion), pagosOperacion: pagos(grupos.operacion), flujoOperacion,
        cobrosInversion: cobros(grupos.inversion), pagosInversion: pagos(grupos.inversion), flujoInversion,
        cobrosFinanciamiento: cobros(grupos.financiamiento), pagosFinanciamiento: pagos(grupos.financiamiento), flujoFinanciamiento,
        flujoNetoPeriodo, efectivoInicial, efectivoFinal, cuadra, netoTransferencias
    };
}

// ---------------------------------------------------------------
// ESTADO DE VARIACIONES EN EL CAPITAL CONTABLE (NIF B-4)
// ---------------------------------------------------------------
// Negocio simple (una sola clase de capital, sin ORI ni participación de
// terceros), así que solo tiene 2 columnas: Capital Aportado y Utilidades
// Acumuladas. "Capital Aportado" sí tiene historial real por fecha
// (capitalMovimientos), pero "Utilidades Acumuladas" NUNCA se guardó como
// saldo propio -- siempre se derivó como residuo del Balance (Activo -
// Pasivo - Capital Aportado, ver _efCalcularBalanceGeneral). Por eso aquí
// el saldo INICIAL de Utilidades Acumuladas se obtiene restándole la
// Utilidad Neta del periodo al saldo FINAL (que sí sale del Balance a
// "hasta") -- no es un dato capturado aparte, es despejar la incógnita para
// que el estado cuadre siempre por construcción, igual que ya hace el
// Balance con su propio residuo.
function _efCalcularVariacionesCapital(desdeStr, hastaStr, utilidadNetaPeriodo, utilidadesAcumuladasFinal) {
    const desde = _efParseFecha(desdeStr + 'T00:00:00');
    const hasta = _efParseFecha(hastaStr + 'T23:59:59');
    const movs = StorageService.get('capitalMovimientos', []);

    const fechaMov = m => m.fechaIso || m.fecha;
    const antesDelPeriodo = movs.filter(m => {
        const d = _efParseFecha(fechaMov(m));
        return d && d < desde;
    });
    const enElPeriodo = movs.filter(m => _efEnRango(fechaMov(m), desde, hasta));

    const netoDe = lista => lista.reduce((s, m) => s + (m.tipo === 'aportacion' ? Number(m.monto) || 0 : -(Number(m.monto) || 0)), 0);
    const capitalAportadoInicial = netoDe(antesDelPeriodo);
    const aportacionesPeriodo = enElPeriodo.filter(m => m.tipo === 'aportacion').reduce((s, m) => s + (Number(m.monto) || 0), 0);
    const retirosPeriodo = enElPeriodo.filter(m => m.tipo === 'retiro').reduce((s, m) => s + (Number(m.monto) || 0), 0);
    const capitalAportadoFinal = capitalAportadoInicial + aportacionesPeriodo - retirosPeriodo;

    const utilidadesAcumuladasInicial = utilidadesAcumuladasFinal - utilidadNetaPeriodo;

    return {
        capitalAportadoInicial, aportacionesPeriodo, retirosPeriodo, capitalAportadoFinal,
        utilidadesAcumuladasInicial, utilidadNetaPeriodo, utilidadesAcumuladasFinal,
        totalInicial: capitalAportadoInicial + utilidadesAcumuladasInicial,
        totalFinal: capitalAportadoFinal + utilidadesAcumuladasFinal
    };
}

// ---------------------------------------------------------------
// RENDER
// ---------------------------------------------------------------

function renderEstadosFinancieros() {
    const cont = document.getElementById('contenidoEstadosFinancieros');
    if (!cont) return;

    const hoy = _efHoyInput();
    // Default ANUAL (del 1 de enero del año en curso a hoy), no mensual --
    // pedido explícito para que el reporte abra mostrando el año completo
    // en vez de solo el mes. Sigue siendo editable con los inputs DESDE/HASTA.
    const desde = window._efRangoDesde || (hoy.slice(0, 4) + '-01-01');
    const hasta = window._efRangoHasta || hoy;
    window._efRangoDesde = desde;
    window._efRangoHasta = hasta;

    const er = _efCalcularEstadoResultados(desde, hasta);
    const bg = _efCalcularBalanceGeneral(hasta);
    const fe = _efCalcularFlujoEfectivo(desde, hasta);
    const vc = _efCalcularVariacionesCapital(desde, hasta, er.utilidadNeta, bg.utilidadesAcumuladas);
    const { movs: capitalMovs } = _efTotalesCapital();

    const filasGastos = Object.entries(er.gastosPorCategoria)
        .sort((a, b) => b[1] - a[1])
        .map(([cat, monto]) => `<tr><td style="padding:4px 8px;color:#4b5563;">${_efEsc(cat)}</td><td style="padding:4px 8px;text-align:right;">${_efDinero(monto)}</td></tr>`)
        .join('') || '<tr><td colspan="2" style="padding:4px 8px;color:#9ca3af;">Sin gastos en el periodo.</td></tr>';

    const filasCapital = capitalMovs
        .slice().sort((a, b) => new Date(b.fechaIso) - new Date(a.fechaIso))
        .slice(0, 20)
        .map(m => `<tr>
            <td style="padding:6px 8px;">${_efEsc(m.fecha)}</td>
            <td style="padding:6px 8px;">${m.tipo === 'aportacion' ? '➕ Aportación' : '➖ Retiro'}</td>
            <td style="padding:6px 8px;text-align:right;font-weight:bold;color:${m.tipo === 'aportacion' ? '#059669' : '#dc2626'};">${_efDinero(m.monto)}</td>
            <td style="padding:6px 8px;">${_efEsc(m.etiquetaCuenta)}</td>
            <td style="padding:6px 8px;color:#6b7280;">${_efEsc(m.nota)}</td>
        </tr>`).join('') || '<tr><td colspan="5" style="padding:8px;color:#9ca3af;">Sin movimientos de capital todavía.</td></tr>';

    cont.innerHTML = `
    <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:end;margin-bottom:20px;background:#f9fafb;padding:14px;border-radius:8px;">
        <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;display:block;margin-bottom:4px;">DESDE</label>
            <input type="date" id="efRangoDesde" value="${desde}" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;">
        </div>
        <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;display:block;margin-bottom:4px;">HASTA</label>
            <input type="date" id="efRangoHasta" value="${hasta}" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;">
        </div>
        <button onclick="window._efRangoDesde=document.getElementById('efRangoDesde').value;window._efRangoHasta=document.getElementById('efRangoHasta').value;renderEstadosFinancieros();" style="padding:9px 18px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">🔄 Generar</button>
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;color:#0f172a;">📈 Estado de Resultados <span style="font-weight:normal;color:#6b7280;font-size:13px;">(${_efEsc(desde)} a ${_efEsc(hasta)})</span></h3>
    </div>
    <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:12px;">
        <thead><tr style="background:#f9fafb;font-size:11px;color:#6b7280;text-align:right;"><th style="text-align:left;padding:6px 8px;">Concepto</th><th style="padding:6px 8px;">Monto</th><th style="padding:6px 8px;width:70px;">% Ventas</th></tr></thead>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Ingresos por ventas (mercancía, sin intereses)</td><td style="padding:8px;text-align:right;">${_efDinero(er.ingresosVentas)}</td><td style="padding:8px;text-align:right;color:#6b7280;">${_efPct(er.ingresosVentas, er.ingresosVentas)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">(–) Devoluciones</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(er.totalDevoluciones)}</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efPct(er.totalDevoluciones, er.ingresosVentas)}</td></tr>
        <tr style="border-bottom:2px solid #cbd5e1;font-weight:bold;"><td style="padding:8px;">= Ventas netas</td><td style="padding:8px;text-align:right;">${_efDinero(er.ingresosNetos)}</td><td style="padding:8px;text-align:right;">${_efPct(er.ingresosNetos, er.ingresosVentas)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">(–) Costo de ventas${(er.costoVentasEstimado > 0 || er.reingresosEstimado > 0) ? ' <span title="Incluye ajustes estimados — ver aviso abajo" style="cursor:help;">⚠️</span>' : ''}</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(er.costoVentas)}</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efPct(er.costoVentas, er.ingresosVentas)}</td></tr>
        <tr style="border-bottom:2px solid #cbd5e1;font-weight:bold;background:#f0fdf4;"><td style="padding:8px;">= Utilidad bruta</td><td style="padding:8px;text-align:right;">${_efDinero(er.utilidadBruta)}</td><td style="padding:8px;text-align:right;color:#059669;font-weight:bold;">${_efPct(er.utilidadBruta, er.ingresosVentas)}</td></tr>
    </table>
    ${(er.costoVentasEstimado > 0 || er.reingresosEstimado > 0 || er.productosSinCostoDetectados.length > 0) ? `<details style="margin-bottom:12px;">
        <summary style="cursor:pointer;color:#92400e;font-weight:bold;font-size:12px;">⚠️ Ver ${er.productosSinCostoDetectados.length > 0 ? er.productosSinCostoDetectados.length + ' incidencia(s) en' : ''} el costo de ventas de este periodo</summary>
        <p style="background:#fffbeb;color:#92400e;padding:8px 12px;border-radius:6px;font-size:12px;margin:8px 0 0;">El costo de ventas de este periodo incluye ajustes <strong>estimados</strong> (costo actual del producto × cantidad), no tomados del kardex:${er.costoVentasEstimado > 0 ? ` +${_efDinero(er.costoVentasEstimado)} por ${er.foliosCostoEstimado.length === 1 ? 'la venta' : 'las ventas'} sin salida en movimientosInventario (${_efEsc(er.foliosCostoEstimado.join(', '))})` : ''}${er.reingresosEstimado > 0 ? `${er.costoVentasEstimado > 0 ? ';' : ''} −${_efDinero(er.reingresosEstimado)} por ${er.foliosReingresoEstimado.length === 1 ? 'la cancelación' : 'las cancelaciones'} sin reingreso en movimientosInventario (${_efEsc(er.foliosReingresoEstimado.join(', '))})` : ''}. Costo real de kardex neto: ${_efDinero(er.costoVentasReal)}.</p>
        ${er.productosSinCostoDetectados.length > 0 ? `<div style="background:#fef2f2;color:#991b1b;padding:10px 12px;border-radius:6px;font-size:12px;margin-top:8px;">
            <strong>🚨 ${er.productosSinCostoDetectados.length} producto(s) SIN costo capturado</strong> (ni "costo" ni "precioCompra") — de los ${_efDinero(er.costoVentasEstimado)} estimados arriba, ${_efDinero(er.costoVentasPorMargenAsumido)} NO vienen del costo real del producto sino de asumir un margen del ${er.margenAsumidoSinCostoPct}% sobre su precio de venta. Corrige el campo "Costo" de estos productos en el catálogo para que deje de ser una suposición:
            <table style="width:100%;border-collapse:collapse;margin-top:6px;background:white;border-radius:4px;overflow:hidden;">
                <thead><tr style="background:#fee2e2;text-align:left;"><th style="padding:4px 8px;">Producto (ID)</th><th style="padding:4px 8px;text-align:right;">Veces vendido en el periodo</th><th style="padding:4px 8px;text-align:right;">Monto estimado con margen asumido</th></tr></thead>
                <tbody>${er.productosSinCostoDetectados.map(p => `<tr><td style="padding:4px 8px;">${_efEsc(p.nombre)} <span style="color:#9ca3af;">(${_efEsc(p.productoId)})</span></td><td style="padding:4px 8px;text-align:right;">${p.ocurrencias}</td><td style="padding:4px 8px;text-align:right;">${_efDinero(p.montoConMargenAsumido)}</td></tr>`).join('')}</tbody>
            </table>
        </div>` : ''}
    </details>` : ''}
    <details style="margin-bottom:12px;">
        <summary style="cursor:pointer;color:#1e40af;font-weight:bold;font-size:13px;">Ver desglose de gastos operativos (${_efDinero(er.totalGastos)})</summary>
        <table style="width:100%;border-collapse:collapse;margin-top:6px;">${filasGastos}</table>
    </details>
    <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:12px;">
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">(–) Comisiones a vendedores</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(er.totalComisiones)}</td><td style="padding:8px;text-align:right;color:#dc2626;width:70px;">${_efPct(er.totalComisiones, er.ingresosVentas)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">(–) Mermas y ajustes de inventario${er.productosMermaSinCosto.length > 0 ? ` <span title="${er.productosMermaSinCosto.length} producto(s) con merma en el periodo sin costo capturado — no incluidos en este monto: ${_efEsc(er.productosMermaSinCosto.map(p => p.nombre + ' (' + p.ocurrencias + ')').join(', '))}" style="cursor:help;">⚠️</span>` : ''}</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(er.totalMermasNetas)}</td><td style="padding:8px;text-align:right;color:#dc2626;width:70px;">${_efPct(er.totalMermasNetas, er.ingresosVentas)}</td></tr>
        ${er.totalGananciaPerdidaModificacionInventario !== 0 ? `<tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:${er.totalGananciaPerdidaModificacionInventario >= 0 ? '#059669' : '#dc2626'};">${er.totalGananciaPerdidaModificacionInventario >= 0 ? '(+) Ganancia' : '(–) Pérdida'} por corrección de identidad de inventario<span title="Producto capturado o vendido bajo el catálogo equivocado (ej. Whirlpool en vez de Mabe), corregido con el botón 🔁 Modificación. Es la diferencia de costo entre el producto correcto y el que se había registrado -- la pieza física nunca salió del negocio." style="cursor:help;"> ℹ️</span></td><td style="padding:8px;text-align:right;color:${er.totalGananciaPerdidaModificacionInventario >= 0 ? '#059669' : '#dc2626'};">${_efDinero(Math.abs(er.totalGananciaPerdidaModificacionInventario))}</td><td style="padding:8px;text-align:right;color:${er.totalGananciaPerdidaModificacionInventario >= 0 ? '#059669' : '#dc2626'};width:70px;">${_efPct(Math.abs(er.totalGananciaPerdidaModificacionInventario), er.ingresosVentas)}</td></tr>` : ''}
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">(–) Gastos operativos</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(er.totalGastos)}</td><td style="padding:8px;text-align:right;color:#dc2626;width:70px;">${_efPct(er.totalGastos, er.ingresosVentas)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">(–) Cuentas incobrables<span title="Ventas a crédito (${_efDinero(er.incobrablesCxC)}) + préstamos otorgados (${_efDinero(er.incobrablesPrestamos)}) marcados incobrables en el periodo. Se revierte aquí porque su interés y utilidad de mercancía ya se habían reconocido de golpe al momento de la venta." style="cursor:help;"> ℹ️</span></td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(er.incobrables)}</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efPct(er.incobrables, er.ingresosVentas)}</td></tr>
        <tr style="border-bottom:2px solid #cbd5e1;font-weight:bold;"><td style="padding:8px;">= Utilidad de operación</td><td style="padding:8px;text-align:right;">${_efDinero(er.utilidadOperacion)}</td><td style="padding:8px;text-align:right;color:#059669;font-weight:bold;">${_efPct(er.utilidadOperacion, er.ingresosVentas)}</td></tr>
    </table>
    <details style="margin-bottom:12px;">
        <summary style="cursor:pointer;color:#1e40af;font-weight:bold;font-size:13px;">Ver Otros ingresos y gastos (${_efDinero(er.otrosIngresosYGastos)})</summary>
        <p style="font-size:12px;color:#6b7280;margin:6px 0;">Partidas ajenas a la operación normal del negocio (NIF B-3) — lo que registras con el botón "💸 Movimiento Manual" en Reportes → Flujo de Caja, sin categoría específica de gasto operativo ni relación con intereses.</p>
        <table style="width:100%;border-collapse:collapse;">
            <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:6px 8px;">+ Otros ingresos</td><td style="padding:6px 8px;text-align:right;">${_efDinero(er.otrosIngresos)}</td></tr>
            <tr><td style="padding:6px 8px;color:#dc2626;">– Otros gastos</td><td style="padding:6px 8px;text-align:right;color:#dc2626;">${_efDinero(er.otrosGastos)}</td></tr>
        </table>
    </details>
    <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:12px;">
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">± Otros ingresos y gastos</td><td style="padding:8px;text-align:right;color:${er.otrosIngresosYGastos >= 0 ? '#059669' : '#dc2626'};">${_efDinero(er.otrosIngresosYGastos)}</td><td style="padding:8px;text-align:right;color:#6b7280;width:70px;">${_efPct(er.otrosIngresosYGastos, er.ingresosVentas)}</td></tr>
    </table>
    <details style="margin-bottom:12px;">
        <summary style="cursor:pointer;color:#1e40af;font-weight:bold;font-size:13px;">Ver Resultado Integral de Financiamiento — RIF (${_efDinero(er.rif)})</summary>
        <p style="font-size:12px;color:#6b7280;margin:6px 0;">Intereses cobrados por vender a crédito, menos intereses/comisiones pagados (si categorizas un gasto con "interés", "financiero" o "comisión bancaria" en Gastos Operativos, se cuenta aquí en vez de en gastos operativos). Así lo separa la NIF B-3: no es parte de la operación del negocio.</p>
        <table style="width:100%;border-collapse:collapse;">
            <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:6px 8px;">+ Ingresos financieros (intereses cobrados)</td><td style="padding:6px 8px;text-align:right;">${_efDinero(er.ingresosFinancieros)}</td></tr>
            <tr><td style="padding:6px 8px;color:#dc2626;">– Gastos financieros (intereses pagados, incluye comisiones bancarias de tarjetas de crédito${er.comisionesBancariasTarjeta > 0 ? `: ${_efDinero(er.comisionesBancariasTarjeta)}` : ''})<span title="Incluye lo capturado en Gastos con categoría 'interés'/'financiero'/'comisión bancaria', más las comisiones agregadas desde Bancos → Conciliación MSI → 🏷️ Comisión Bancaria." style="cursor:help;"> ℹ️</span></td><td style="padding:6px 8px;text-align:right;color:#dc2626;">${_efDinero(er.gastosFinancieros)}</td></tr>
            <tr><td style="padding:6px 8px;color:#dc2626;">– Cupones de pronto pago emitidos<span title="NIF D-1: contraprestación variable de la venta a crédito original. Se reconoce como pasivo por reembolso al momento en que el monto se vuelve cierto y conocido (liquidación anticipada)." style="cursor:help;"> ℹ️</span></td><td style="padding:6px 8px;text-align:right;color:#dc2626;">${_efDinero(er.cuponesEmitidosEnPeriodo)}</td></tr>
            <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:6px 8px;color:#059669;">+ Cupones recuperados (vencidos/cancelados sin canjear)<span title="NIF D-1: remedición del pasivo por reembolso a $0 cuando ya no se debe (breakage) -- vencimiento natural o cancelación administrativa." style="cursor:help;"> ℹ️</span></td><td style="padding:6px 8px;text-align:right;color:#059669;">${_efDinero(er.cuponesRecuperadosEnPeriodo)}</td></tr>
            <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:6px 8px;color:#dc2626;">– Condonado por política de pago anticipado (sin cupón)<span title="Plan de 1 mes liquidado a precio de contado, o cuenta vigente de antes del cambio a cupones liquidada dentro de plazo: el interés nominal de esa venta ya se contó como ingreso financiero arriba, pero se condonó y nunca se cobró." style="cursor:help;"> ℹ️</span></td><td style="padding:6px 8px;text-align:right;color:#dc2626;">${_efDinero(er.condonacionesPoliticaEnPeriodo)}</td></tr>
        </table>
    </details>
    <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:12px;">
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">± Resultado Integral de Financiamiento (RIF)</td><td style="padding:8px;text-align:right;color:${er.rif >= 0 ? '#059669' : '#dc2626'};">${_efDinero(er.rif)}</td><td style="padding:8px;text-align:right;color:#6b7280;width:70px;">${_efPct(er.rif, er.ingresosVentas)}</td></tr>
        <tr style="font-weight:bold;font-size:16px;background:${er.utilidadNeta >= 0 ? '#f0fdf4' : '#fef2f2'};"><td style="padding:10px 8px;">= UTILIDAD NETA</td><td style="padding:10px 8px;text-align:right;color:${er.utilidadNeta >= 0 ? '#059669' : '#dc2626'};">${_efDinero(er.utilidadNeta)}</td><td style="padding:10px 8px;text-align:right;color:${er.utilidadNeta >= 0 ? '#059669' : '#dc2626'};">${_efPct(er.utilidadNeta, er.ingresosVentas)}</td></tr>
    </table>

    <div style="display:flex;justify-content:space-between;align-items:center;margin:24px 0 10px;">
        <h3 style="margin:0;color:#0f172a;">⚖️ Balance General <span style="font-weight:normal;color:#6b7280;font-size:13px;">(al ${_efEsc(hasta)})</span></h3>
    </div>
    ${bg.esHistorico ? `<p style="background:#fffbeb;color:#92400e;padding:8px 12px;border-radius:6px;font-size:12px;margin-bottom:10px;">⚠️ Corte histórico: el efectivo/bancos se reconstruyó a esta fecha. Cuentas por cobrar, cuentas por pagar, préstamos por cobrar e inventario se muestran con su saldo <strong>actual</strong> (de hoy), no reconstruido a esa fecha.</p>` : ''}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;">
        <div>
            <h4 style="color:#1e40af;margin-bottom:6px;">ACTIVO</h4>
            <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Efectivo y bancos</td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalEfectivoBancos)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Cuentas por cobrar (crédito, bruto)</td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalCxCCreditoBruto)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Cuentas por cobrar (apartados)</td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalApartadosPorCobrar)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Préstamos por cobrar (bruto)</td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalPrestamosBruto)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">(–) Reserva para cuentas incobrables<span title="Cuentas marcadas 'incobrable' en CxC y Préstamos otorgados — antes se excluían en silencio (Préstamos) o ni siquiera se filtraban (CxC); ahora se restan aquí de forma explícita." style="cursor:help;"> ℹ️</span></td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(bg.totalReservaIncobrables)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Inventario (incl. segunda, sin consignación)</td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalInventario)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Saldo a favor de proveedores</td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalSaldoFavorProveedores)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Anticipos de comisión por cobrar (vendedores)<span title="Efectivo entregado a vendedores como anticipo de comisión, aún sin descontar ni devolver. Es un derecho de cobro, no un gasto." style="cursor:help;"> ℹ️</span></td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalAnticiposComisionPorCobrar)}</td></tr>
                <tr style="font-weight:bold;background:#eff6ff;"><td style="padding:8px;">TOTAL ACTIVO</td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalActivo)}</td></tr>
            </table>
        </div>
        <div>
            <h4 style="color:#b45309;margin-bottom:6px;">PASIVO + CAPITAL</h4>
            <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Cuentas por pagar (proveedores)</td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalCxP)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Deuda TDC a MSI</td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalDeudaMSI)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Cupones por canjear<span title="Cupones de saldo a favor activos y no vencidos (beneficio por pago anticipado). Es dinero/valor que se le debe a los clientes hasta que lo canjeen o venza." style="cursor:help;"> ℹ️</span></td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalCuponesPorCanjear)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Saldos a favor de clientes (sobrantes)<span title="Dinero que el cliente pagó de más en una liquidación y que ya está en caja/bancos. Se le debe hasta que lo use en una compra, por eso es un pasivo (no una cuenta por cobrar). No vence y no afecta el Estado de Resultados." style="cursor:help;color:#6b7280;margin-left:4px;">ⓘ</span></td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalSaldosFavorClientes)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Comisiones devengadas por pagar<span title="Comisiones de vendedores ya reconocidas como gasto (al momento de la venta) pero aún no pagadas ni cubiertas con anticipo." style="cursor:help;"> ℹ️</span></td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalComisionesPorPagar)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Capital aportado (neto)</td><td style="padding:8px;text-align:right;">${_efDinero(bg.capitalAportadoNeto)}</td></tr>
                <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Utilidades acumuladas</td><td style="padding:8px;text-align:right;">${_efDinero(bg.utilidadesAcumuladas)}</td></tr>
                <tr style="font-weight:bold;background:#fffbeb;"><td style="padding:8px;">TOTAL PASIVO + CAPITAL</td><td style="padding:8px;text-align:right;">${_efDinero(bg.totalPasivo + bg.totalCapital)}</td></tr>
            </table>
        </div>
    </div>

    <div style="margin:24px 0 10px;">
        <h3 style="margin:0;color:#0f172a;">🔄 Estado de Variaciones en el Capital Contable <span style="font-weight:normal;color:#6b7280;font-size:13px;">(${_efEsc(desde)} a ${_efEsc(hasta)})</span></h3>
    </div>
    ${bg.esHistorico ? `<p style="background:#fffbeb;color:#92400e;padding:8px 12px;border-radius:6px;font-size:12px;margin-bottom:10px;">⚠️ El corte (HASTA) es distinto de hoy: el saldo final de Utilidades Acumuladas hereda la misma limitación que el Balance General de arriba (CxC/Inventario/CxP actuales, no reconstruidos a esa fecha), así que este estado es más confiable cuando HASTA es la fecha de hoy.</p>` : ''}
    <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:20px;">
        <thead><tr style="background:#f9fafb;font-size:12px;color:#6b7280;text-align:right;">
            <th style="text-align:left;padding:6px 8px;">Concepto</th><th style="padding:6px 8px;">Capital Aportado</th><th style="padding:6px 8px;">Utilidades Acumuladas</th><th style="padding:6px 8px;">Total</th>
        </tr></thead>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">Saldo al inicio del periodo</td><td style="padding:8px;text-align:right;">${_efDinero(vc.capitalAportadoInicial)}</td><td style="padding:8px;text-align:right;">${_efDinero(vc.utilidadesAcumuladasInicial)}</td><td style="padding:8px;text-align:right;font-weight:bold;">${_efDinero(vc.totalInicial)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#059669;">+ Aportaciones de capital</td><td style="padding:8px;text-align:right;color:#059669;">${_efDinero(vc.aportacionesPeriodo)}</td><td style="padding:8px;text-align:right;color:#9ca3af;">—</td><td style="padding:8px;text-align:right;color:#059669;">${_efDinero(vc.aportacionesPeriodo)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">– Retiros de capital</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(vc.retirosPeriodo)}</td><td style="padding:8px;text-align:right;color:#9ca3af;">—</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(vc.retirosPeriodo)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">+ Utilidad neta del periodo</td><td style="padding:8px;text-align:right;color:#9ca3af;">—</td><td style="padding:8px;text-align:right;color:${vc.utilidadNetaPeriodo >= 0 ? '#059669' : '#dc2626'};">${_efDinero(vc.utilidadNetaPeriodo)}</td><td style="padding:8px;text-align:right;color:${vc.utilidadNetaPeriodo >= 0 ? '#059669' : '#dc2626'};">${_efDinero(vc.utilidadNetaPeriodo)}</td></tr>
        <tr style="font-weight:bold;background:#eff6ff;"><td style="padding:8px;">= Saldo al final del periodo</td><td style="padding:8px;text-align:right;">${_efDinero(vc.capitalAportadoFinal)}</td><td style="padding:8px;text-align:right;">${_efDinero(vc.utilidadesAcumuladasFinal)}</td><td style="padding:8px;text-align:right;">${_efDinero(vc.totalFinal)}</td></tr>
    </table>

    <div style="margin:24px 0 10px;">
        <h3 style="margin:0;color:#0f172a;">💵 Estado de Flujo de Efectivo <span style="font-weight:normal;color:#6b7280;font-size:13px;">(${_efEsc(desde)} a ${_efEsc(hasta)}, método directo)</span></h3>
    </div>
    <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:12px;">
        <thead><tr style="background:#f9fafb;font-size:12px;color:#6b7280;text-align:right;"><th style="text-align:left;padding:6px 8px;">Actividades de operación</th><th style="padding:6px 8px;">Monto</th></tr></thead>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">+ Cobros de clientes y otros cobros de operación</td><td style="padding:8px;text-align:right;">${_efDinero(fe.cobrosOperacion)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">– Pagos a proveedores, gastos, comisiones y otros pagos de operación</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(fe.pagosOperacion)}</td></tr>
        <tr style="border-bottom:2px solid #cbd5e1;font-weight:bold;background:#f0fdf4;"><td style="padding:8px;">= Flujo neto de actividades de operación</td><td style="padding:8px;text-align:right;color:${fe.flujoOperacion >= 0 ? '#059669' : '#dc2626'};">${_efDinero(fe.flujoOperacion)}</td></tr>
    </table>
    <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:12px;">
        <thead><tr style="background:#f9fafb;font-size:12px;color:#6b7280;text-align:right;"><th style="text-align:left;padding:6px 8px;">Actividades de inversión</th><th style="padding:6px 8px;">Monto</th></tr></thead>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">+ Cobro de préstamos otorgados</td><td style="padding:8px;text-align:right;">${_efDinero(fe.cobrosInversion)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">– Préstamos otorgados a terceros</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(fe.pagosInversion)}</td></tr>
        <tr style="border-bottom:2px solid #cbd5e1;font-weight:bold;background:#f0fdf4;"><td style="padding:8px;">= Flujo neto de actividades de inversión</td><td style="padding:8px;text-align:right;color:${fe.flujoInversion >= 0 ? '#059669' : '#dc2626'};">${_efDinero(fe.flujoInversion)}</td></tr>
    </table>
    <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:12px;">
        <thead><tr style="background:#f9fafb;font-size:12px;color:#6b7280;text-align:right;"><th style="text-align:left;padding:6px 8px;">Actividades de financiamiento</th><th style="padding:6px 8px;">Monto</th></tr></thead>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">+ Aportaciones de capital y reembolsos de proveedor por MSI</td><td style="padding:8px;text-align:right;">${_efDinero(fe.cobrosFinanciamiento)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;color:#dc2626;">– Retiros de capital</td><td style="padding:8px;text-align:right;color:#dc2626;">${_efDinero(fe.pagosFinanciamiento)}</td></tr>
        <tr style="border-bottom:2px solid #cbd5e1;font-weight:bold;background:#f0fdf4;"><td style="padding:8px;">= Flujo neto de actividades de financiamiento</td><td style="padding:8px;text-align:right;color:${fe.flujoFinanciamiento >= 0 ? '#059669' : '#dc2626'};">${_efDinero(fe.flujoFinanciamiento)}</td></tr>
    </table>
    <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:12px;">
        <tr style="border-bottom:1px solid #e5e7eb;font-weight:bold;"><td style="padding:8px;">= Incremento (disminución) neto de efectivo</td><td style="padding:8px;text-align:right;color:${fe.flujoNetoPeriodo >= 0 ? '#059669' : '#dc2626'};">${_efDinero(fe.flujoNetoPeriodo)}</td></tr>
        <tr style="border-bottom:1px solid #e5e7eb;"><td style="padding:8px;">+ Efectivo y bancos al inicio del periodo</td><td style="padding:8px;text-align:right;">${_efDinero(fe.efectivoInicial)}</td></tr>
        <tr style="font-weight:bold;background:${fe.efectivoFinal >= 0 ? '#eff6ff' : '#fef2f2'};"><td style="padding:10px 8px;">= Efectivo y bancos al final del periodo</td><td style="padding:10px 8px;text-align:right;">${_efDinero(fe.efectivoFinal)}</td></tr>
    </table>
    ${!fe.cuadra ? `<p style="background:#fef2f2;color:#991b1b;padding:8px 12px;border-radius:6px;font-size:12px;margin-bottom:12px;">🚨 El Flujo de Efectivo no cuadra contra el Balance: la suma de las 3 actividades (${_efDinero(fe.flujoNetoPeriodo)}) no coincide con el cambio real de Efectivo y Bancos (${_efDinero(fe.efectivoFinal - fe.efectivoInicial)}). Revisa si hay movimientos de caja con referencia atípica que no se estén clasificando bien.</p>` : ''}
    ${Math.abs(fe.netoTransferencias) >= 1 ? `<p style="background:#fffbeb;color:#92400e;padding:8px 12px;border-radius:6px;font-size:12px;margin-bottom:12px;">⚠️ Hay transferencias entre cuentas propias que no cuadran entre sí en el periodo (diferencia de ${_efDinero(fe.netoTransferencias)}) — probablemente una transferencia quedó a medias (revisa Bancos → Movimientos).</p>` : ''}

    <div style="display:flex;justify-content:space-between;align-items:center;margin:24px 0 10px;">
        <h3 style="margin:0;color:#0f172a;">💼 Capital (aportaciones y retiros del dueño)</h3>
        <div style="display:flex;gap:8px;">
            <button onclick="abrirModalCapital('aportacion')" style="padding:8px 14px;background:#059669;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">➕ Aportación</button>
            <button onclick="abrirModalCapital('retiro')" style="padding:8px 14px;background:#dc2626;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">➖ Retiro</button>
        </div>
    </div>
    <p style="color:#6b7280;font-size:13px;">Aportado: <strong style="color:#059669;">${_efDinero(bg.capitalAportado)}</strong> · Retirado: <strong style="color:#dc2626;">${_efDinero(bg.capitalRetirado)}</strong> · Neto: <strong>${_efDinero(bg.capitalAportadoNeto)}</strong></p>
    <table style="width:100%;border-collapse:collapse;background:white;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
        <thead><tr style="background:#f9fafb;font-size:12px;color:#6b7280;text-align:left;">
            <th style="padding:6px 8px;">Fecha</th><th style="padding:6px 8px;">Tipo</th><th style="padding:6px 8px;text-align:right;">Monto</th><th style="padding:6px 8px;">Cuenta</th><th style="padding:6px 8px;">Nota</th>
        </tr></thead>
        <tbody>${filasCapital}</tbody>
    </table>
    `;
}

window.renderEstadosFinancieros = renderEstadosFinancieros;
window.abrirModalCapital = abrirModalCapital;
window.guardarMovimientoCapital = guardarMovimientoCapital;

console.log('✅ finanzas-estados.js cargado correctamente');
