// ===== ESTADO DE PAGO persiste entre vistas =====
// Se guarda aquí para no depender del DOM del carrito cuando
// confirmarVentaFinal() se llama desde la vista seleccionarcliente
window._estadoPago = window._estadoPago || {
    metodo: "contado",
    enganche: 0,
    periodicidad: "semanal",
    modoEnganche: "efectivo",
    cuentaReceptora: "efectivo",
    planIndex: null,
    plan: null,          // objeto completo del plan elegido
    apartadoFechaCompromiso: "",
    apartadoCondiciones: "",
    condicionNegociada: null   // 🔒 solo admin: { sinCupon, precioFijo } -- precio negociado
};
var plazoSeleccionado = window.plazoSeleccionado ?? null;

function _ventaCuentaEfectivoDefault() {
    const cajas = StorageService.get("cuentasEfectivo", []);
    const primera = Array.isArray(cajas) && cajas.length ? cajas[0] : null;
    return {
        cuentaId: primera?.id || "efectivo",
        etiqueta: primera?.nombre || "Efectivo"
    };
}

function _ventaFechaAhoraIso() {
    return window.localISO ? window.localISO(new Date()) : new Date().toISOString();
}

function _ventaFechaVisible(valor) {
    if (!valor) return '-';
    const d = window.parseFechaMX ? window.parseFechaMX(valor) : new Date(valor);
    if (!d || isNaN(d.getTime())) return String(valor);
    return window.formatearFechaCortaMX ? window.formatearFechaCortaMX(d) : d.toLocaleDateString('es-MX');
}

async function _normalizarFechasPendientesAutorizacion() {
    // 🛡️ IMPORTANTE: antes esta función subía el ARREGLO COMPLETO de
    // ventasPendientes/abonosPendientes con StorageService.set() apenas
    // detectaba que a CUALQUIER registro le faltaba normalizar su fecha.
    // Como esta función corre cada vez que se abre el Panel de
    // Autorizaciones (docenas de puntos en el sistema), si el dispositivo
    // tenía una copia local un poco vieja, ese .set() masivo podía pisar
    // -en la nube- una aprobación/rechazo que OTRO dispositivo acababa de
    // aplicar de forma atómica un instante antes, resucitando ese abono/venta
    // como "Pendiente" aunque ya estuviera aplicado. Ahora se corrige SOLO el
    // registro que de verdad cambió, con actualizarAtomo (transacción real
    // contra Firestore), nunca el arreglo completo.
    const ventasPend = StorageService.get("ventasPendientes", []);
    for (const v of ventasPend) {
        const iso = v.fechaCapturaIso || v.datosVenta?.fechaIso || v.args?.[7] || null;
        const visible = _ventaFechaVisible(iso || v.fechaCaptura);
        if (v.fechaCapturaIso === iso && v.fechaCaptura === visible) continue;
        const idVal = v.idCuarentena || v.id;
        if (!idVal) continue;
        const corregida = _normalizarVentaPendienteFirestore({ ...v, fechaCapturaIso: iso, fechaCaptura: visible });
        await StorageService.actualizarAtomo("ventasPendientes", idVal, corregida);
    }

    const abonosPend = StorageService.get("abonosPendientes", []);
    for (const a of abonosPend) {
        const iso = a.fechaCapturaIso || a.fechaAbonoIso || null;
        const visible = _ventaFechaVisible(iso || a.fechaCaptura || a.fechaAbonoStr);
        if (a.fechaCapturaIso === iso && a.fechaCaptura === visible) continue;
        const idVal = a.idCuarentena || a.id;
        if (!idVal) continue;
        await StorageService.actualizarAtomo("abonosPendientes", idVal, { fechaCapturaIso: iso, fechaCaptura: visible });
    }
}

function _resolverEstadoBoveda(item, fallback = 'Pendiente') {
    const raw = String(item?.estado ?? item?.status ?? item?.estatus ?? '').trim();
    if (!raw) return fallback;
    const normalizado = raw.toLowerCase();
    if (['pendiente','pending','en boveda','en_boveda','en cuarentena','en_cuarentena','provisional','activo','activa','en espera','espera'].includes(normalizado)) return 'Pendiente';
    if (['aprobado','autorizado','aprobada','autorizada','procesado','procesada','registrado','registrada','aplicado','aplicada','cerrado','cerrada'].includes(normalizado)) return 'Aprobado';
    if (['rechazado','rechazada','cancelado','cancelada','anulado','anulada','descartado','descartada'].includes(normalizado)) return 'Rechazado';
    return raw;
}

function _esSolicitudBovedaPendiente(item) {
    return _resolverEstadoBoveda(item, 'Pendiente') === 'Pendiente';
}

function _escapeHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function _authGrupoConciliacionDesdeReferencia(referencia) {
    const limpia = String(referencia || '').trim();
    return limpia
        ? `TRANSF-${limpia.toUpperCase().replace(/\s+/g, '-').replace(/[^A-Z0-9_-]/g, '')}`
        : '';
}

function _ventaProductoActivo(p) {
    if (typeof window.productoEstaActivo === 'function') return window.productoEstaActivo(p);
    return !!p && p.activo !== false && p.Activo !== 0 && p.Activo !== false;
}

function _fechaInputDesdeHoy(dias = 30) {
    const d = new Date();
    d.setDate(d.getDate() + dias);
    return window.getFechaLocalMX ? window.getFechaLocalMX(d) : (window.localISO ? window.localISO(d).slice(0, 10) : d.toISOString().slice(0, 10));
}

function _condicionesApartadoDefault() {
    return [
        "Liquidar el saldo dentro del plazo comprometido.",
        "La mercancía se entrega únicamente cuando el apartado esté liquidado al 100%.",
        "Presentar este recibo e identificación para recoger la mercancía.",
        "La cancelación por causa del cliente puede generar cargo administrativo y/o almacenaje.",
        "Colores, medidas y piezas quedan sujetos al detalle descrito en este comprobante."
    ].join("\n");
}

// 💼 COMISIÓN DEL VENDEDOR NO BAJA POR NEGOCIACIÓN (dic 2026, decisión de Roberto): aunque el admin
// baje el precio de un artículo en el carrito, la comisión se calcula como el sistema la calculaba
// antes de esa modificación. Devuelve los totales que se usan SOLO para comisión:
//   · totalContado: suma con el precio original (nunca menor al cobrado; si el admin SUBIÓ el precio, se respeta el nuevo).
//   · totalVenta: en crédito, enganche + total del MISMO plazo recalculado sobre el capital original
//     (solo si hubo ajuste; si no, null y se usa el que ya venía).
function _ventaTotalesParaComision(articulos, totalContado, metodoPago, enganche, plan, periodicidad) {
    const lista = Array.isArray(articulos) ? articulos : [];
    const ajuste = lista.reduce((sum, a) => {
        const orig = Number(a.precioOriginal || 0), act = Number(a.precioContado || 0);
        return orig > act + 0.001 ? sum + (orig - act) * Number(a.cantidad || 1) : sum;
    }, 0);
    const totalContadoCom = Number(totalContado || 0) + ajuste;
    let totalVenta = null;
    if (ajuste > 0.001) {
        totalVenta = totalContadoCom;
        if (metodoPago === 'credito' && plan?.meses && typeof CalculatorService !== 'undefined' && CalculatorService.calcularCreditoConPeriodicidad) {
            const eng = Number(enganche || 0);
            const pl = CalculatorService.calcularCreditoConPeriodicidad(Math.max(0, totalContadoCom - eng), periodicidad || 'semanal')
                .find(x => Number(x.meses) === Number(plan.meses));
            totalVenta = pl ? eng + Number(pl.total) : null;
        }
    }
    return { totalContado: totalContadoCom, totalVenta, ajuste };
}

function _ventaArticuloPlano(item = {}) {
    return {
        id: item.id ?? item.productoId ?? null,
        productoId: item.productoId ?? item.id ?? null,
        nombre: item.nombre || item.productoNombre || "",
        cantidad: Number(item.cantidad || 1),
        precio: Number(item.precio || item.precioContado || 0),
        precioContado: Number(item.precioContado || item.precio || 0),
        // 💼 Precio con el que entró al carrito, antes de que el admin lo bajara (ver cambiarPrecioCarrito):
        // la comisión del vendedor se calcula sobre este, no sobre el precio negociado.
        ...(Number(item.precioOriginal) > 0 ? { precioOriginal: Number(item.precioOriginal) } : {}),
        colorElegido: item.colorElegido || "",
        ubicacionElegida: item.ubicacionElegida || "",
        salidaOperativaAplicada: item.salidaOperativaAplicada === true,
        esSegunda: item.esSegunda === true
    };
}

function _ventaProductoPendientePlano(x = {}) {
    const item = _ventaArticuloPlano(x.item || x);
    const prod = x.prod || {};
    return {
        item,
        prod: {
            id: prod.id ?? item.productoId,
            nombre: prod.nombre || item.nombre,
            stock: Number(prod.stock || 0)
        },
        requiereCompra: x.requiereCompra !== false,
        generarEntregaPendiente: x.generarEntregaPendiente !== false,
        motivo: x.motivo || "",
        // 🏬 'almacen_despues' = pieza del almacén que se vende ahora pero se entrega después
        // (queda reservada). reservaCreada evita duplicar la reserva al autorizar en Bóveda.
        modoEntrega: x.modoEntrega || "",
        reservaCreada: x.reservaCreada === true,
        entregaCreada: x.entregaCreada === true,
        salidaOperativaAplicada: x.salidaOperativaAplicada === true || item.salidaOperativaAplicada === true
    };
}

function _envolverListaVentaPendiente(lista = []) {
    return { items: (lista || []).map(_ventaProductoPendientePlano) };
}

function _desenvolverListaVentaPendiente(valor) {
    if (Array.isArray(valor)) return valor;
    if (valor && Array.isArray(valor.items)) return valor.items;
    return [];
}

function _normalizarVentaPendienteFirestore(v = {}) {
    const copia = { ...v };
    if (Array.isArray(copia.args)) {
        copia.args = [...copia.args];
        copia.args[8] = _envolverListaVentaPendiente(_desenvolverListaVentaPendiente(copia.args[8]));
        copia.args[9] = _envolverListaVentaPendiente(_desenvolverListaVentaPendiente(copia.args[9]));
    }
    if (copia.datosVenta) {
        copia.datosVenta = {
            ...copia.datosVenta,
            articulos: (copia.datosVenta.articulos || []).map(_ventaArticuloPlano)
        };
    }
    return copia;
}

window._normalizarVentaPendienteFirestore = _normalizarVentaPendienteFirestore;

function _generarPagaresPreviewVentaCredito({ folio, cliente, fechaBaseIso, plan, periodicidad }) {
    if (!plan) return [];
    const diasIntervalo = periodicidad === "quincenal" ? 14 : periodicidad === "mensual" ? 30 : 7;
    const pagos = Number(plan.pagos || plan.plazo || Math.round((plan.semanas || (Number(plan.meses || 0) * 4)) / (diasIntervalo / 7)) || 0);
    if (!pagos || pagos <= 0) return [];

    const totalPlan = Number(plan.total || 0);
    const monto = Number(plan.abono || (totalPlan / pagos) || 0);
    if (!monto || monto <= 0) return [];

    const fechaPago = new Date(fechaBaseIso || Date.now());
    const pagares = [];
    let acumulado = 0;
    for (let i = 1; i <= pagos; i++) {
        fechaPago.setDate(fechaPago.getDate() + diasIntervalo);
        const montoPagare = i === pagos && totalPlan > 0
            ? Math.max(0, Number((totalPlan - acumulado).toFixed(2)))
            : Number(monto.toFixed(2));
        acumulado = Number((acumulado + montoPagare).toFixed(2));
        pagares.push({
            id: Date.now() + i,
            folio,
            numeroPagere: `${folio}-${i}/${pagos}`,
            clienteNombre: cliente?.nombre || "",
            clienteId: cliente?.id || null,
            fechaEmision: fechaBaseIso || window.localISO?.(new Date()) || new Date().toISOString(),
            fechaVencimiento: fechaPago.getTime(),
            monto: montoPagare,
            estado: "Pendiente",
            diasAtrasoActual: 0
        });
    }
    return pagares;
}

function _normalizarPlanCreditoVenta(plan, capital, periodicidad = "semanal", planIndex = 0) {
    const multiplicador = periodicidad === "quincenal" ? 2 : periodicidad === "mensual" ? 4 : 1;
    const pagosBase = Number(plan?.pagos || plan?.plazo || Math.round(Number(plan?.semanas || 0) / multiplicador) || Math.round((Number(plan?.meses || 0) * 4) / multiplicador) || 0);
    const abonoBase = Number(plan?.abono || 0);
    const totalBase = Number(plan?.total || (pagosBase > 0 && abonoBase > 0 ? pagosBase * abonoBase : 0));

    if (pagosBase > 0 && abonoBase > 0 && totalBase > 0) {
        return {
            ...plan,
            pagos: pagosBase,
            plazo: plan?.plazo || pagosBase,
            abono: abonoBase,
            total: totalBase,
            semanas: plan?.semanas || pagosBase * multiplicador
        };
    }

    const capitalSeguro = Number(capital || 0);
    if (capitalSeguro <= 0 || !CalculatorService?.calcularCreditoConPeriodicidad) return null;

    const planes = CalculatorService.calcularCreditoConPeriodicidad(capitalSeguro, periodicidad);
    if (!planes || planes.length === 0) return null;
    const idx = Number(planIndex);
    const elegido = planes[idx >= 0 && idx < planes.length ? idx : 0] || planes.find(p => Number(p.abono || 0) > 0) || planes[0];
    return elegido && Number(elegido.abono || 0) > 0 && Number(elegido.total || 0) > 0 ? elegido : null;
}

function _aplicarSalidaInventarioOperativa(folioVenta, productosConStock) {
    const productosActuales = StorageService.get("productos", []);
    const entregados = [];

    (productosConStock || []).forEach(x => {
        if (x.salidaOperativaAplicada || x.item?.salidaOperativaAplicada) return;
        const item = x.item || {};
        const prod = productosActuales.find(p => String(p.id) === String(x.prod?.id || item.id || item.productoId));
        if (!prod) return;

        const cant = Number(item.cantidad || 1);
        const colorElegido = item.colorElegido || '';
        const ubicacionElegida = item.ubicacionElegida || '';
        const esSegunda = item.esSegunda === true;

        // 🏷️ Segunda: se descuenta con ajustarStockVariante (misma función
        // que usa el reingreso por cancelación) contra stockSegunda — nunca
        // toca prod.stock/variante.stock de producto nuevo. Es un camino
        // aparte y más simple que el de abajo (que resuelve variantes de
        // stock nuevo), porque segunda no tiene esa complejidad.
        if (esSegunda) {
            if ((Number(prod.stockSegunda) || 0) < cant) return;
            const resultado = ajustarStockVariante(productosActuales, prod.id, cant, {
                color: colorElegido || 'General',
                ubicacion: ubicacionElegida || 'General',
                modo: 'salida',
                condicion: 'segunda',
                concepto: `Venta (segunda) - Folio ${folioVenta}`
            });
            if (!resultado.ok) return;
            if (typeof window.registrarMovimiento === 'function') {
                window.registrarMovimiento(prod.id, `Venta (SEGUNDA) - Folio ${folioVenta}`, cant, "salida", { folioVenta, destinoStock: 'segunda' });
            }
            x.salidaOperativaAplicada = true;
            if (x.item) x.item.salidaOperativaAplicada = true;
            entregados.push({ productoId: prod.id, nombre: prod.nombre, colorElegido, ubicacionElegida, cantidad: cant, esSegunda: true });
            return;
        }

        const validacionOrigen = _validarOrigenEntregaVenta(prod, item, { color: colorElegido, ubicacion: ubicacionElegida });
        if (!validacionOrigen.ok || (Number(prod.stock) || 0) < cant) return;

        if (
            Array.isArray(prod.variantes) &&
            prod.variantes.length > 0 &&
            ubicacionElegida &&
            _normalizarClaveInventario(ubicacionElegida) !== 'STOCK GENERAL'
        ) {
            let restante = cant;
            prod.variantes.forEach(v => {
                const coincideColor = !colorElegido || String(v.color || '').toUpperCase() === String(colorElegido).toUpperCase();
                const coincideUbicacion = !ubicacionElegida || String(v.ubicacion || '').toUpperCase() === String(ubicacionElegida).toUpperCase();
                if (restante > 0 && coincideColor && coincideUbicacion && Number(v.stock) > 0) {
                    const deducir = Math.min(Number(v.stock), restante);
                    v.stock -= deducir;
                    restante -= deducir;
                }
            });
            if (restante > 0) return;
        }

        const _stockCrudoSalidaOp = (Number(prod.stock) || 0) - cant;
        if (_stockCrudoSalidaOp < 0 && typeof window.reportarDescuadreInventario === 'function') {
            window.reportarDescuadreInventario(prod, {
                campo: 'stock general',
                valorCrudo: _stockCrudoSalidaOp,
                productoId: prod.id,
                origen: `Salida operativa por venta en cuarentena - Folio ${folioVenta}`
            });
        }
        prod.stock = Math.max(0, _stockCrudoSalidaOp);
        if (typeof window.registrarMovimiento === 'function') {
            window.registrarMovimiento(prod.id, `Salida operativa por venta en cuarentena - Folio ${folioVenta}`, cant, "salida", { folioVenta });
        }
        x.salidaOperativaAplicada = true;
        if (x.item) x.item.salidaOperativaAplicada = true;
        entregados.push({ productoId: prod.id, nombre: prod.nombre, colorElegido, ubicacionElegida, cantidad: cant });
    });

    if (entregados.length > 0) {
        StorageService.set("productos", productosActuales);
        productos = productosActuales;
        window.productos = productosActuales;
    }
    return entregados;
}

function _esAdmin() {
    try {
        const sesion = sessionStorage.getItem('sesionActiva');
        const usuario = sesion ? JSON.parse(sesion) : null;
        return usuario && usuario.rol === 'admin';
    } catch {
        return false;
    }
}

// 🔒 Igual patrón que _comprasRequireAdmin: bloquea la acción y deja rastro
// en auditoría si quien la intenta no es administrador.
function _ventasRequireAdmin(accion) {
    if (_esAdmin()) return true;
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'ACCESO_DENEGADO',
            modulo: 'Ventas',
            entidad: accion,
            detalle: `Intento sin permisos: ${accion}`,
            severidad: 'alerta'
        });
    }
    alert('Operación restringida. Solo un administrador puede continuar.');
    return false;
}

function _ventaSesionActual() {
    try { return JSON.parse(sessionStorage.getItem('sesionActiva') || 'null'); } catch { return null; }
}

function _ventaVendedorAsignadoSesion() {
    const sesion = _ventaSesionActual();
    if (!sesion || sesion.rol !== 'vendedor') return null;
    if (typeof window.obtenerVendedorDeUsuario === 'function') {
        return window.obtenerVendedorDeUsuario(sesion);
    }
    const vendedores = StorageService.get("vendedores", []).filter(v => v.activo !== false);
    if (sesion.vendedorId) {
        const directo = vendedores.find(v => String(v.id) === String(sesion.vendedorId));
        if (directo) return directo;
    }
    return vendedores.length === 1 ? vendedores[0] : null;
}

function _ventaResolverVendedorSeleccionado() {
    const sesion = _ventaSesionActual();
    if (sesion?.rol === 'vendedor') return _ventaVendedorAsignadoSesion();

    const selVnd = document.getElementById("selVendedor");
    if (selVnd && selVnd.value) {
        const vendedores = StorageService.get("vendedores", []);
        return vendedores.find(v => String(v.id) === String(selVnd.value)) || null;
    }
    return null;
}

function agregarAlCarritoDesdeModal() {
    if (!productoActualId) return;
    const p = productos.find(prod => String(prod.id) === String(productoActualId) && _ventaProductoActivo(prod));
    if (!p) {
        alert("Error: Producto no encontrado o inactivo.");
        return;
    }

    // 🏷️ Bandera transitoria puesta por agregarAlCarrito(id, esSegunda) — se
    // consume y limpia de inmediato para que nunca "se quede pegada" en la
    // siguiente llamada (ej. si el usuario cancela el diálogo de duplicado).
    const esSegunda = !!window._ventaAgregarComoSegunda;
    window._ventaAgregarComoSegunda = false;

    if (esSegunda && Number(p.stockSegunda || 0) <= 0) {
        alert(`"${p.nombre}" no tiene existencia de segunda registrada.`);
        return;
    }

    const indiceExistente = carrito.findIndex(item => String(item.id) === String(productoActualId) && !!item.esSegunda === esSegunda);
    
    if (indiceExistente !== -1) {
        const mensaje = `"${p.nombre}"${esSegunda ? ' (segunda)' : ''} ya está en el carrito.\n\n¿Aumentar la cantidad en 1?`;
        
        if (confirm(mensaje)) {
            carrito[indiceExistente].cantidad = (carrito[indiceExistente].cantidad || 1) + 1;
            if (!StorageService.set("carrito", carrito)) {
                console.error("Error actualizando carrito");
                return;
            }
            actualizarContadorCarrito();
            alert(`Cantidad aumentada a ${carrito[indiceExistente].cantidad}`);
        }
    } else {
        // 🏷️ De segunda: precio de segunda (con respaldo al normal si no se
        // capturó) y planes de crédito calculados sobre ESE precio, no el de
        // producto nuevo.
        const precioBase = esSegunda ? Number(p.precioSegunda ?? p.precio ?? 0) : (parseFloat(p.precio) || 0);
        const planes = CalculatorService.calcularCredito(precioBase);
        const plan = planes[5] || planes[0];

        carrito.push({
            id: p.id,
            nombre: p.nombre,
            precioContado: precioBase,
            plazo: plan.meses,
            totalCredito: plan.total,
            abonoSemanal: plan.abono,
            imagen: p.imagen,
            cantidad: 1,
            esSegunda
        });

        if (!StorageService.set("carrito", carrito)) {
            console.error("Error guardando carrito");
            return;
        }
        actualizarContadorCarrito();
        
        alert(`"${p.nombre}"${esSegunda ? ' (SEGUNDA)' : ''} agregado al carrito`);
    }
    
    cerrarProducto();
}

function agregarAlCarrito(id, esSegunda = false) {
    const p = productos.find(x => String(x.id) === String(id) && _ventaProductoActivo(x));
    if (!p) return;
    productoActualId = id;
    window._ventaAgregarComoSegunda = !!esSegunda;
    agregarAlCarritoDesdeModal();
}

function actualizarContadorCarrito() {
    const contador = document.getElementById("contadorCarrito");
    if (contador) {
        const total = carrito.length;
        contador.innerText = total;
        contador.style.display = total > 0 ? "flex" : "none";
    }
}

// Permite agregar productos al carrito sin depender del catalogo: reutiliza
// el mismo selector universal con buscador/categorias que ya usan Compras y
// Cotizaciones, y al elegir un producto lo agrega con la misma logica que
// usa el catalogo (agregarAlCarrito), luego refresca la tabla del carrito.
function agregarProductoDesdeCarrito() {
    if (typeof window.abrirSelectorProducto !== 'function') {
        alert('El selector de productos no esta disponible.');
        return;
    }
    window.abrirSelectorProducto({
        titulo: '🔍 Agregar producto al carrito',
        incluirSegunda: true,
        onSeleccion: function (p, opcion) {
            agregarAlCarrito(p.id, !!(opcion && opcion.esSegunda));
            _carritoTrasCambio();
        }
    });
}

// ===== ESTADO DE SESIÓN DE PAGO =====
// window._ventaSesionPagoActiva controla cuándo se reinician método de
// pago/enganche/plan a sus valores por defecto. Solo debe pasar UNA vez por
// venta (cuando el carrito arranca de cero), nunca cada vez que se toca una
// cantidad, un precio o se agrega un producto más — antes cualquiera de esos
// cambios volvía a poner "Contado" y borraba el plan de crédito que el
// vendedor ya había armado, que era la principal fuente de fricción.
function _ventaResetEstadoPago() {
    const cuentaDefaultVenta = _ventaCuentaEfectivoDefault();
    window._estadoPago = {
        metodo: "contado",
        enganche: 0,
        periodicidad: "semanal",
        modoEnganche: "efectivo",
        cuentaReceptora: cuentaDefaultVenta.cuentaId,
        etiquetaCuenta: cuentaDefaultVenta.etiqueta,
        planIndex: null,
        plan: null,
        apartadoFechaCompromiso: _fechaInputDesdeHoy(30),
        apartadoCondiciones: _condicionesApartadoDefault(),
        condicionNegociada: null
    };
    plazoSeleccionado = null;
    window._ventaSesionPagoActiva = true;
}

// Segmented control táctil: pinta el botón activo de un grupo de pastillas.
function _ventaResaltarSegmento(contId, valorActivo) {
    const cont = document.getElementById(contId);
    if (!cont) return;
    cont.querySelectorAll('[data-val]').forEach(btn => {
        const activo = btn.getAttribute('data-val') === String(valorActivo);
        btn.style.background = activo ? btn.getAttribute('data-color') : '#f1f5f9';
        btn.style.color = activo ? '#ffffff' : '#475569';
        btn.style.boxShadow = activo ? '0 3px 8px rgba(0,0,0,.18)' : 'none';
        btn.style.transform = activo ? 'translateY(-1px)' : 'none';
    });
}

window._ventaSetMetodoPago = function(valor) {
    const sel = document.getElementById('selMetodoPago');
    if (sel) sel.value = valor;
    _ventaResaltarSegmento('segMetodoPago', valor);
    actualizarInterfazPago();
};

window._ventaSetPeriodicidad = function(valor) {
    const sel = document.getElementById('selPeriodicidad');
    if (sel) sel.value = valor;
    _ventaResaltarSegmento('segPeriodicidad', valor);
    actualizarInterfazPago();
};

// Refresca SOLO la lista de productos y el total tras agregar/quitar/editar
// un artículo — sin tocar el panel de pago ni el cliente ya elegidos.
function _refrescarListaCarrito() {
    const cont = document.getElementById('listaProductosCarrito');
    if (cont) cont.innerHTML = _renderListaProductosCarrito();
    const totalContado = carrito.reduce((sum, p) => sum + (p.precioContado || 0) * (p.cantidad || 1), 0);
    const totalEl = document.getElementById('totalMercanciaCarrito');
    if (totalEl) totalEl.textContent = dinero(totalContado);
    const badge = document.getElementById('badgeItemsCarrito');
    if (badge) badge.textContent = `${carrito.reduce((s, p) => s + (p.cantidad || 1), 0)} pza(s)`;
    if (typeof actualizarInterfazPago === 'function') actualizarInterfazPago();
}

// Punto único tras cualquier cambio al carrito: si el panel completo todavía
// no existe (carrito estaba vacío) hace un render completo; si el carrito
// se vació, reinicia la sesión de pago; si no, solo refresca la lista.
function _carritoTrasCambio() {
    if (!document.getElementById('listaProductosCarrito')) {
        renderCarrito();
    } else if (carrito.length === 0) {
        window._ventaSesionPagoActiva = false;
        renderCarrito();
    } else {
        _refrescarListaCarrito();
    }
}

function _carritoEliminarItem(index) {
    eliminarDelCarrito(index);
    _carritoTrasCambio();
}

// Tarjetas táctiles de producto (reemplaza la tabla apretada de antes):
// stepper grande de cantidad, color como campo con sugerencias, y precio
// editable solo para admin.
function _renderListaProductosCarrito() {
    const esAdmin = _esAdmin();
    return carrito.map((p, index) => {
        const cantidad = p.cantidad || 1;
        const prod = productos.find(prod => prod.id === p.id);
        const esSegunda = p.esSegunda === true;
        const stock = prod ? Number(esSegunda ? (prod.stockSegunda || 0) : (prod.stock || 0)) : 0;
        const colorStock = stock > 0 ? "#16a34a" : "#dc2626";
        const textoStock = esSegunda
            ? (stock > 0 ? `${stock} de segunda disponibles` : "Sin existencia de segunda")
            : (stock > 0 ? `${stock} en stock` : "Sin stock");

        const coloresDisp = obtenerColoresDisponibles(p.id);
        const colorSeleccionado = p.colorElegido || '';
        const opcionesDatalist = coloresDisp.map(c => `<option value="${_escapeHtml(c.color)}">`).join('');

        const subtotal = (p.precioContado || 0) * cantidad;

        return `
        <div style="background:white;border:1px solid ${esSegunda ? '#f59e0b' : '#e2e8f0'};border-radius:14px;padding:14px 16px;margin-bottom:10px;box-shadow:0 1px 4px rgba(15,23,42,.05);">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
                <div style="min-width:0;">
                    <strong style="font-size:15px;color:#0f172a;display:block;word-break:break-word;">${_escapeHtml(p.nombre)}${esSegunda ? ' <span style="background:#fef3c7;color:#92400e;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:800;vertical-align:middle;">🏷️ SEGUNDA</span>' : ''}</strong>
                    <span style="font-size:12px;font-weight:bold;color:${colorStock};">${textoStock}</span>
                </div>
                <button onclick="_carritoEliminarItem(${index})" title="Quitar"
                    style="flex-shrink:0;width:40px;height:40px;background:#fef2f2;color:#dc2626;border:none;border-radius:10px;cursor:pointer;font-size:18px;line-height:1;">🗑️</button>
            </div>

            <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:12px;">
                <div style="flex:1;min-width:130px;">
                    <label style="font-size:10px;font-weight:800;color:#94a3b8;text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:4px;">Color</label>
                    <input type="text" list="colores-${index}" value="${_escapeHtml(colorSeleccionado)}"
                        onchange="actualizarColorCarrito(${index}, this.value)"
                        placeholder="Ej. Blanco"
                        style="width:100%;padding:10px 12px;border:1px solid #d1d5db;border-radius:10px;font-size:14px;box-sizing:border-box;">
                    <datalist id="colores-${index}">${opcionesDatalist}</datalist>
                </div>

                <div>
                    <label style="font-size:10px;font-weight:800;color:#94a3b8;text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:4px;text-align:center;">Piezas</label>
                    <div style="display:flex;align-items:center;gap:6px;">
                        <button onclick="actualizarCantidadCarrito(${index}, ${Math.max(1, cantidad - 1)})"
                            style="width:40px;height:40px;border:none;border-radius:10px;background:#f1f5f9;color:#334155;font-size:20px;font-weight:900;cursor:pointer;">−</button>
                        <input type="number" min="1" max="99" value="${cantidad}"
                            onchange="actualizarCantidadCarrito(${index}, this.value)"
                            style="width:46px;height:40px;text-align:center;border:1px solid #d1d5db;border-radius:10px;font-size:15px;font-weight:bold;box-sizing:border-box;">
                        <button onclick="actualizarCantidadCarrito(${index}, ${cantidad + 1})"
                            style="width:40px;height:40px;border:none;border-radius:10px;background:#f1f5f9;color:#334155;font-size:20px;font-weight:900;cursor:pointer;">+</button>
                    </div>
                </div>

                <div style="text-align:right;min-width:100px;">
                    <label style="font-size:10px;font-weight:800;color:#94a3b8;text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:4px;">Subtotal</label>
                    ${esAdmin ? `
                        <input type="number" value="${p.precioContado || 0}"
                            onchange="cambiarPrecioCarrito(${index}, this.value)"
                            style="width:100px;padding:8px;text-align:right;border:1px solid #d1d5db;border-radius:8px;font-size:13px;box-sizing:border-box;">
                        <div style="font-size:15px;font-weight:900;color:#16a34a;margin-top:3px;">${dinero(subtotal)}</div>
                    ` : `<div style="font-size:16px;font-weight:900;color:#16a34a;">${dinero(subtotal)}</div>`}
                </div>
            </div>
        </div>`;
    }).join('');
}

// Panel de cliente embebido — nada de navegar a otra pantalla. Se reutiliza
// tal cual desde clientes.js (_actualizarPanelClienteCarrito) cada vez que
// se elige o crea un cliente, así que #infoCliente y mostrarInfoCliente()
// deben seguir funcionando exactamente igual que antes.
// 🎟️ CUPONES DE SALDO A FAVOR (beneficio por pago anticipado, convertido en
// cupón en vez de condonarse -- ver cxc.js:_cxcEmitirCuponBeneficio). Se
// puede aplicar como parte de contado, crédito (enganche) o apartado
// (enganche). El monto aplicado NUNCA se cuenta como efectivo real -- se
// resta del ingreso a caja en ejecutarVentaAutorizadaReal, no aquí.
function _cuponVentaHtml() {
    const c = window.clienteSeleccionado;
    if (!c || typeof window._cxcCuponesDisponiblesCliente !== 'function') return '';
    const disponibles = window._cxcCuponesDisponiblesCliente(c.id);
    const aplicado = window._estadoPago?.cuponAplicado;

    if (aplicado) {
        return `
            <div style="margin-bottom:16px; padding:12px; background:#f0fdf4; border:1px solid #bbf7d0; border-radius:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                    <div>
                        <div style="font-size:11px;font-weight:800;color:#166534;text-transform:uppercase;">🎟️ Cupón aplicado</div>
                        <div style="font-size:14px;color:#14532d;font-weight:bold;">${aplicado.codigo} — ${dinero(aplicado.monto)}</div>
                    </div>
                    <button onclick="quitarCuponVenta()" style="padding:6px 12px;background:white;color:#166534;border:1px solid #bbf7d0;border-radius:8px;font-size:12px;cursor:pointer;">Quitar</button>
                </div>
            </div>`;
    }

    if (disponibles.length === 0) return '';

    return `
        <div style="margin-bottom:16px; padding:12px; background:#faf5ff; border:1px solid #e9d5ff; border-radius:12px;">
            <div style="font-size:11px;font-weight:800;color:#7e22ce;text-transform:uppercase;margin-bottom:8px;">🎟️ ${c.nombre} tiene ${disponibles.length} cupón(es) disponible(s)</div>
            <select id="selCuponVenta" onchange="_actualizarMontoCuponVenta()" style="width:100%;padding:9px;border:1px solid #e9d5ff;border-radius:8px;font-size:13px;margin-bottom:8px;">
                <option value="">-- Elegir cupón --</option>
                ${disponibles.map(cup => `<option value="${cup.id}">${cup.codigo} — disponible ${dinero(cup.montoDisponible)}${cup.fechaVencimiento ? ` (vence ${new Date(cup.fechaVencimiento).toLocaleDateString('es-MX')})` : ''}</option>`).join('')}
            </select>
            <div id="divMontoCuponVenta" class="oculto" style="display:flex;gap:8px;">
                <input type="number" id="numMontoCuponVenta" min="0" step="10" placeholder="Monto a aplicar" style="flex:1;padding:9px;border:1px solid #e9d5ff;border-radius:8px;font-size:13px;">
                <button onclick="aplicarCuponSeleccionadoVenta()" style="padding:9px 14px;background:#7e22ce;color:white;border:none;border-radius:8px;font-weight:bold;font-size:13px;cursor:pointer;">Aplicar</button>
            </div>
        </div>`;
}

function _actualizarMontoCuponVenta() {
    const sel = document.getElementById('selCuponVenta');
    const div = document.getElementById('divMontoCuponVenta');
    const input = document.getElementById('numMontoCuponVenta');
    if (!sel || !div || !input) return;
    if (!sel.value) { div.classList.add('oculto'); return; }
    div.classList.remove('oculto');
    const c = window.clienteSeleccionado;
    const disponibles = window._cxcCuponesDisponiblesCliente(c.id);
    const cup = disponibles.find(x => x.id === sel.value);
    const totalContado = carrito.reduce((sum, p) => sum + (p.precioContado || 0) * (p.cantidad || 1), 0);
    const engancheActual = parseFloat(document.getElementById('numEnganche')?.value) || 0;
    const metodo = document.getElementById('selMetodoPago')?.value;
    const montoAPagarHoy = (metodo === 'credito' || metodo === 'apartado') ? engancheActual : totalContado;
    input.value = Math.min(Number(cup?.montoDisponible || 0), montoAPagarHoy).toFixed(2);
}

window.aplicarCuponSeleccionadoVenta = function() {
    const sel = document.getElementById('selCuponVenta');
    const input = document.getElementById('numMontoCuponVenta');
    if (!sel?.value) return alert('Elige un cupón primero.');
    const c = window.clienteSeleccionado;
    const disponibles = window._cxcCuponesDisponiblesCliente(c.id);
    const cup = disponibles.find(x => x.id === sel.value);
    if (!cup) return alert('Ese cupón ya no está disponible.');
    const monto = parseFloat(input.value) || 0;
    if (monto <= 0) return alert('Ingresa un monto válido.');
    if (monto > cup.montoDisponible + 0.01) return alert(`Ese cupón solo tiene ${dinero(cup.montoDisponible)} disponibles.`);

    // 🛡️ Si el cupón vale más que lo que se debe cobrar hoy, la diferencia
    // se PIERDE (no se guarda para después) -- por eso se avisa ANTES de
    // aplicar, para que el vendedor pueda cancelar y agregar productos por
    // esa diferencia en vez de desperdiciarla.
    const totalContado = carrito.reduce((sum, p) => sum + (p.precioContado || 0) * (p.cantidad || 1), 0);
    const engancheActual = parseFloat(document.getElementById('numEnganche')?.value) || 0;
    const metodo = document.getElementById('selMetodoPago')?.value;
    const montoAPagarHoy = (metodo === 'credito' || metodo === 'apartado') ? engancheActual : totalContado;
    if (monto > montoAPagarHoy + 0.01) {
        const excedente = monto - montoAPagarHoy;
        const continuar = confirm(`⚠️ Este cupón vale ${dinero(monto)}, pero esta venta solo es de ${dinero(montoAPagarHoy)}.\n\nSi continúas, se PIERDEN ${dinero(excedente)} del cupón -- no se guardan para otra compra.\n\nDile al cliente que agregue productos por esa diferencia antes de cobrar, o cancela y ajusta el carrito.\n\n¿Aplicar de todos modos y perder el excedente?`);
        if (!continuar) return;
    }

    window._estadoPago = window._estadoPago || {};
    // 🛡️ Solo se guarda la INTENCIÓN aquí -- el cupón se consume de verdad
    // hasta que la venta se ejecuta (ejecutarVentaAutorizadaReal), para no
    // gastarlo en una venta que se cancele antes de confirmarse.
    window._estadoPago.cuponAplicado = { id: cup.id, codigo: cup.codigo, monto };
    document.getElementById('panelCuponVenta').innerHTML = _cuponVentaHtml();
    if (typeof actualizarInterfazPago === 'function') actualizarInterfazPago();
};

window.quitarCuponVenta = function() {
    if (window._estadoPago) window._estadoPago.cuponAplicado = null;
    document.getElementById('panelCuponVenta').innerHTML = _cuponVentaHtml();
    if (typeof actualizarInterfazPago === 'function') actualizarInterfazPago();
};

function _clienteCardHtml() {
    const c = window.clienteSeleccionado || null;
    return `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:${c ? '10px' : '0'};">
            <span style="font-size:11px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.05em;">👤 Cliente</span>
            ${c ? `<button onclick="abrirPickerClienteVenta()" style="padding:6px 12px;background:#eff6ff;color:#1e40af;border:none;border-radius:8px;font-size:12px;font-weight:bold;cursor:pointer;">Cambiar</button>` : ''}
        </div>
        ${c ? `<div id="infoCliente"></div>` : `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                <button onclick="abrirPickerClienteVenta()" style="padding:14px 8px;background:#2563eb;color:white;border:none;border-radius:10px;font-weight:bold;font-size:13px;cursor:pointer;">🔍 Buscar</button>
                <button onclick="abrirModalNuevoCliente({seleccionar:true})" style="padding:14px 8px;background:#0f766e;color:white;border:none;border-radius:10px;font-weight:bold;font-size:13px;cursor:pointer;">➕ Nuevo</button>
            </div>`}
    `;
}

// Botón grande e inferior (sticky): si falta cliente, invita a elegirlo; si
// ya hay uno, cobra directo — un solo botón, un solo significado a la vez.
function _botonCobrarHtml() {
    const c = window.clienteSeleccionado;
    const totalContado = carrito.reduce((sum, p) => sum + (p.precioContado || 0) * (p.cantidad || 1), 0);
    if (!c) {
        return `<button onclick="abrirPickerClienteVenta()" style="width:100%;padding:17px;background:#94a3b8;color:white;border:none;border-radius:12px;cursor:pointer;font-weight:900;font-size:15px;">👤 Selecciona un cliente para cobrar</button>`;
    }
    return `<button onclick="confirmarVentaFinal()" style="width:100%;padding:17px;background:#16a34a;color:white;border:none;border-radius:12px;cursor:pointer;font-weight:900;font-size:16px;letter-spacing:.02em;box-shadow:0 4px 10px rgba(22,163,74,.3);">💰 Cobrar ${dinero(totalContado)}</button>`;
}

function _actualizarBotonCobrar() {
    const cont = document.getElementById('botonCobrarCarrito');
    if (cont) cont.innerHTML = _botonCobrarHtml();
}

// Llamado por clientes.js cada vez que se elige/crea un cliente para la
// venta: actualiza SOLO la tarjeta de cliente y el botón de cobrar, sin
// reconstruir el resto del panel (que ya tiene método de pago, enganche,
// plan, etc. configurados por el vendedor).
function _actualizarPanelClienteCarrito() {
    const cont = document.getElementById('panelClienteCarrito');
    if (cont) cont.innerHTML = _clienteCardHtml();
    // 🎟️ Cliente nuevo = cupones distintos; limpiar cualquier cupón que
    // hubiera quedado aplicado del cliente anterior.
    if (window._estadoPago) window._estadoPago.cuponAplicado = null;
    const cuponCont = document.getElementById('panelCuponVenta');
    if (cuponCont) cuponCont.innerHTML = _cuponVentaHtml();
    if (window.clienteSeleccionado && typeof mostrarInfoCliente === 'function') mostrarInfoCliente();
    _actualizarBotonCobrar();
}
window._actualizarPanelClienteCarrito = _actualizarPanelClienteCarrito;

// ===== CARRITO =====
function renderCarrito() {
    const vistaCarrito = document.getElementById("carrito");
    if (!vistaCarrito) return;

    const esAdmin = _esAdmin();

    if (carrito.length === 0) {
        window._ventaSesionPagoActiva = false;
        vistaCarrito.innerHTML = `
            <div class="header-seccion"><h2>Carrito de Ventas</h2></div>
            <div style="text-align:center; padding:50px 20px; color:#64748b; background:white; border-radius:14px;">
                <div style="font-size:38px;margin-bottom:8px;">🛒</div>
                <p style="margin:0 0 18px;">El carrito está vacío.</p>
                <button onclick="agregarProductoDesdeCarrito()" style="padding:14px 24px; background:#1e40af; color:white; border:none; border-radius:12px; cursor:pointer; font-weight:bold; font-size:15px;">🔍 Agregar producto</button>
            </div>`;
        actualizarContadorCarrito();
        return;
    }

    carrito = carrito.filter(item => {
        const prod = productos.find(p => String(p.id) === String(item.id) && _ventaProductoActivo(p));
        if (!prod) {
            console.warn("Producto no disponible eliminado del carrito:", item.id);
            return false;
        }
        return true;
    });

    StorageService.set("carrito", carrito);

    const totalContado = carrito.reduce((sum, p) => sum + (p.precioContado || 0) * (p.cantidad || 1), 0);
    const piezasTotales = carrito.reduce((s, p) => s + (p.cantidad || 1), 0);

    const vendedorSesion = _ventaVendedorAsignadoSesion();
    const vendedoresActivos = StorageService.get("vendedores", []).filter(v => v.activo !== false);
    const vendedorControlHtml = esAdmin
        ? `
                <div style="margin-bottom:14px;">
                    <label style="font-size:11px; font-weight:800; color:#64748b; text-transform:uppercase; letter-spacing:.05em; display:block; margin-bottom:5px;">Vendedor</label>
                    <select id="selVendedor" style="width:100%; padding:11px; border:1px solid #d1d5db; border-radius:10px; font-size:14px;">
                        <option value="">-- Sin vendedor asignado --</option>
                        ${vendedoresActivos.map(v => `<option value="${v.id}" ${window._vendedorSeleccionado && String(window._vendedorSeleccionado.id) === String(v.id) ? 'selected' : ''}>${_escapeHtml(v.nombre)}</option>`).join('')}
                    </select>
                </div>`
        : `
                <div style="margin-bottom:14px; padding:12px 14px; background:${vendedorSesion ? '#f0fdf4' : '#fff7ed'}; border:1px solid ${vendedorSesion ? '#bbf7d0' : '#fed7aa'}; border-radius:12px;">
                    <div style="font-size:11px; font-weight:800; color:${vendedorSesion ? '#166534' : '#92400e'};">VENDEDOR ASIGNADO</div>
                    <div style="font-size:15px; font-weight:800; color:${vendedorSesion ? '#14532d' : '#9a3412'};">${vendedorSesion ? _escapeHtml(vendedorSesion.nombre) : 'Sin vínculo de vendedor'}</div>
                    ${vendedorSesion ? '' : '<div style="font-size:11px;color:#92400e;margin-top:4px;">Pide al administrador vincular tu usuario con un vendedor.</div>'}
                </div>`;

    const segMetodo = [
        { val: 'contado', label: '💵 Contado', color: '#16a34a' },
        { val: 'transferencia', label: '🏦 Transferencia', color: '#2563eb' },
        { val: 'credito', label: '💳 Crédito', color: '#7c3aed' },
        { val: 'apartado', label: '📦 Apartado', color: '#d97706' }
    ];
    const metodoActual = window._estadoPago?.metodo || 'contado';
    const segMetodoHtml = `
        <div id="segMetodoPago" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            ${segMetodo.map(m => `<button type="button" data-val="${m.val}" data-color="${m.color}" onclick="_ventaSetMetodoPago('${m.val}')"
                style="padding:13px 6px;border:none;border-radius:11px;font-weight:800;font-size:13px;cursor:pointer;background:${metodoActual === m.val ? m.color : '#f1f5f9'};color:${metodoActual === m.val ? '#fff' : '#475569'};box-shadow:${metodoActual === m.val ? '0 3px 8px rgba(0,0,0,.18)' : 'none'};">${m.label}</button>`).join('')}
        </div>
        <select id="selMetodoPago" style="display:none;">
            <option value="contado">Contado</option>
            <option value="transferencia">Transferencia / Depósito</option>
            <option value="credito">Crédito</option>
            <option value="apartado">Apartado</option>
        </select>`;

    const segPeriodo = [
        { val: 'semanal', label: 'Semanal' },
        { val: 'quincenal', label: 'Quincenal' },
        { val: 'mensual', label: 'Mensual' }
    ];
    const periodoActual = window._estadoPago?.periodicidad || 'semanal';
    const segPeriodoHtml = `
        <div id="segPeriodicidad" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
            ${segPeriodo.map(p => `<button type="button" data-val="${p.val}" data-color="#7c3aed" onclick="_ventaSetPeriodicidad('${p.val}')"
                style="padding:11px 4px;border:none;border-radius:10px;font-weight:800;font-size:12px;cursor:pointer;background:${periodoActual === p.val ? '#7c3aed' : '#f1f5f9'};color:${periodoActual === p.val ? '#fff' : '#475569'};">${p.label}</button>`).join('')}
        </div>
        <select id="selPeriodicidad" style="display:none;">
            <option value="semanal">Semanal</option>
            <option value="quincenal">Quincenal</option>
            <option value="mensual">Mensual</option>
        </select>`;

    const html = `
        <div class="header-seccion" style="margin-bottom: 16px;">
            <h2>🛒 Punto de Venta</h2>
        </div>

        <div style="display:grid; grid-template-columns: 1.6fr 1fr; gap: 18px; align-items: start;">

            <!-- COLUMNA IZQUIERDA: PRODUCTOS -->
            <div>
                <div style="background:white; padding:16px; border-radius:14px; margin-bottom:14px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; flex-wrap:wrap; gap:10px;">
                        <h3 style="margin:0;font-size:15px;">Productos <span id="badgeItemsCarrito" style="font-weight:normal;color:#64748b;font-size:13px;">${piezasTotales} pza(s)</span></h3>
                        <button onclick="agregarProductoDesdeCarrito()" style="padding:11px 16px; background:#1e40af; color:white; border:none; border-radius:11px; cursor:pointer; font-weight:bold; font-size:13px;">🔍 Agregar producto</button>
                    </div>
                    <div id="listaProductosCarrito">${_renderListaProductosCarrito()}</div>
                </div>
            </div>

            <!-- COLUMNA DERECHA: PAGO Y CLIENTE -->
            <div style="position:sticky; top:10px;">
                <div style="background:white; padding:18px; border-radius:14px; margin-bottom:14px;">
                    <div style="text-align:center; margin-bottom:16px; padding-bottom:16px; border-bottom:1px solid #f1f5f9;">
                        <div style="font-size:11px; color:#94a3b8; text-transform:uppercase; letter-spacing:.06em; margin-bottom:4px;">Total mercancía</div>
                        <strong id="totalMercanciaCarrito" style="font-size:30px; color:#0f172a;">${dinero(totalContado)}</strong>
                    </div>

                    <div id="panelClienteCarrito" style="margin-bottom:16px; padding:14px; background:#f8fafc; border-radius:12px; border:1px solid #e2e8f0;">
                        ${_clienteCardHtml()}
                    </div>

                    <div id="panelCuponVenta">${_cuponVentaHtml()}</div>

                    ${vendedorControlHtml}

                    <div style="margin-bottom:14px;">
                        <label style="font-size:11px; font-weight:800; color:#64748b; text-transform:uppercase; letter-spacing:.05em; display:block; margin-bottom:6px;">Método de pago</label>
                        ${segMetodoHtml}
                    </div>

                    <div id="divEnganche" class="oculto" style="margin-bottom:14px;">
                        <label style="font-size:11px; font-weight:800; color:#92400e; text-transform:uppercase; letter-spacing:.05em; display:block; margin-bottom:5px;">Enganche inicial</label>
                        <input type="number" id="numEnganche" min="0" step="50" value="0"
                               onchange="actualizarInterfazPago()"
                               oninput="actualizarInterfazPago()"
                               placeholder="0.00"
                               style="width:100%; padding:13px; border:2px solid #f59e0b; border-radius:11px; font-size:18px; font-weight:bold; color:#92400e; box-sizing:border-box; text-align:right;">
                        <div style="font-size:11px; color:#92400e; margin-top:4px;">Monto que paga el cliente hoy</div>
                    </div>

                    <div id="divCondicionesApartado" class="oculto" style="margin-bottom:14px; padding:14px; background:#fffbeb; border:1px solid #fcd34d; border-radius:12px;">
                        <label style="font-size:11px; font-weight:800; color:#92400e; text-transform:uppercase; letter-spacing:.05em; display:block; margin-bottom:5px;">Fecha compromiso de liquidación</label>
                        <input type="date" id="fechaCompromisoApartado"
                               onchange="actualizarInterfazPago()"
                               style="width:100%; padding:11px; border:1px solid #f59e0b; border-radius:10px; font-size:14px; box-sizing:border-box; margin-bottom:10px;">
                        <label style="font-size:11px; font-weight:800; color:#92400e; text-transform:uppercase; letter-spacing:.05em; display:block; margin-bottom:5px;">Condiciones que acepta el cliente</label>
                        <textarea id="condicionesApartado"
                                  oninput="actualizarInterfazPago()"
                                  style="width:100%; min-height:100px; padding:11px; border:1px solid #f59e0b; border-radius:10px; font-size:12px; box-sizing:border-box; resize:vertical;"></textarea>
                    </div>

                    <div id="divPeriodicidad" class="oculto" style="margin-bottom:14px;">
                        <label style="font-size:11px; font-weight:800; color:#64748b; text-transform:uppercase; letter-spacing:.05em; display:block; margin-bottom:6px;">Periodicidad de abonos</label>
                        ${segPeriodoHtml}
                    </div>

                    <div id="divSelectorUniversal" class="oculto" style="margin-bottom:14px; padding:14px; background:#f0fdf4; border:1px solid #bbf7d0; border-radius:12px;">
                        <label style="font-size:12px; font-weight:800; color:#166534; display:block; margin-bottom:7px;">¿A qué caja o cuenta ingresa el dinero hoy?</label>
                        ${window._buildSelectorCuentas ? window._buildSelectorCuentas('cuentaReceptora_venta', false) : '<select id="cuentaReceptora_venta" style="width:100%;padding:11px;border:1px solid #d1d5db;border-radius:10px;font-size:14px;"><option value="efectivo">Efectivo Principal</option></select>'}
                    </div>

                    <div id="resultadosPago" style="margin-bottom:14px;"></div>

                    <div style="margin-bottom:14px;">
                        <label style="font-size:11px; font-weight:800; color:#64748b; text-transform:uppercase; letter-spacing:.05em; display:block; margin-bottom:5px;">Fecha de venta</label>
                        <input type="date" id="inputFechaVenta"
                               style="width:100%; padding:11px; border:1px solid #d1d5db; border-radius:10px; font-size:14px; font-weight:bold; box-sizing:border-box;"
                               value="${window.obtenerHoyInputMX()}">
                    </div>

                    <div id="botonCobrarCarrito">${_botonCobrarHtml()}</div>
                </div>
            </div>
        </div>
    `;

    vistaCarrito.innerHTML = html;

    if (!window._ventaSesionPagoActiva) {
        _ventaResetEstadoPago();
    }

    const fechaCompromisoEl = document.getElementById("fechaCompromisoApartado");
    if (fechaCompromisoEl) fechaCompromisoEl.value = window._estadoPago.apartadoFechaCompromiso;
    const condicionesEl = document.getElementById("condicionesApartado");
    if (condicionesEl) condicionesEl.value = window._estadoPago.apartadoCondiciones;
    const selMetodoEl = document.getElementById("selMetodoPago");
    if (selMetodoEl) selMetodoEl.value = window._estadoPago.metodo || 'contado';
    const selPeriodoEl = document.getElementById("selPeriodicidad");
    if (selPeriodoEl) selPeriodoEl.value = window._estadoPago.periodicidad || 'semanal';
    const numEngancheEl = document.getElementById("numEnganche");
    if (numEngancheEl) numEngancheEl.value = window._estadoPago.enganche || 0;

    if (window.clienteSeleccionado && typeof mostrarInfoCliente === 'function') mostrarInfoCliente();

    setTimeout(() => actualizarInterfazPago(), 30);
}

function cambiarPrecioCarrito(index, nuevoPrecio) {
    if (!_esAdmin()) {
        alert("No autorizado");
        return;
    }
    nuevoPrecio = parseFloat(nuevoPrecio);
    if (isNaN(nuevoPrecio) || nuevoPrecio <= 0) return;
    // 💼 Se guarda el precio original (solo la primera vez) para que la comisión del vendedor
    // no baje cuando el admin negocia un precio menor.
    if (!(Number(carrito[index].precioOriginal) > 0)) carrito[index].precioOriginal = Number(carrito[index].precioContado || 0);
    carrito[index].precioContado = nuevoPrecio;
    StorageService.set("carrito", carrito);
    _carritoTrasCambio();
}

function actualizarCantidadCarrito(index, nuevaCantidad) {
    const cantidad = parseInt(nuevaCantidad);
    if (isNaN(cantidad) || cantidad < 1) {
        alert("La cantidad debe ser mayor a 0");
        return;
    }
    if (index >= 0 && index < carrito.length) {
        carrito[index].cantidad = cantidad;
        if (!StorageService.set("carrito", carrito)) {
            console.error("Error actualizando cantidad");
        }
        _carritoTrasCambio();
    }
}

// ===== HELPERS DE VARIANTES (COLOR Y UBICACIN) =====

// 1. Obtiene los colores sumando el stock de todas las ubicaciones
function obtenerColoresDisponibles(productoId) {
    const prod = productos.find(p => String(p.id) === String(productoId));
    if (!prod || !prod.variantes || prod.variantes.length === 0) return [];
    
    const mapaColores = {};
    prod.variantes.forEach(v => {
        if (v.color) {
            // Sumamos el stock de este color, sin importar la ubicación
            mapaColores[v.color] = (mapaColores[v.color] || 0) + (Number(v.stock) || 0);
        }
    });
    
    return Object.entries(mapaColores).map(([color, stock]) => ({ color, stock }));
}

function _normalizarClaveInventario(valor) {
    return String(valor || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .replace(/\s+/g, ' ')
        .toUpperCase();
}

// Nota: "reservado" = piezas prometidas a apartados activos (ver
// inventario.js:calcularStockReservado). Se resta de la disponibilidad
// para que un apartado no pueda venderse dos veces mientras se liquida.
function _stockReservadoSeguro(prod, colorElegido, ubicacionElegida) {
    return (typeof window.calcularStockReservado === 'function')
        ? Number(window.calcularStockReservado(prod?.id, colorElegido, ubicacionElegida) || 0)
        : 0;
}

function _stockDisponibleEnOrigen(prod, colorElegido, ubicacionElegida) {
    if (!prod || !ubicacionElegida) return 0;

    const cantidadTotal = Number(prod.stock || 0);
    const variantes = Array.isArray(prod.variantes) ? prod.variantes : [];
    const ubicNorm = _normalizarClaveInventario(ubicacionElegida);
    const colorNorm = _normalizarClaveInventario(colorElegido);
    const reservado = _stockReservadoSeguro(prod, colorElegido, ubicacionElegida);

    if (ubicNorm === 'STOCK GENERAL') {
        const asignadoAVariantes = variantes.reduce((s, v) => s + (Number(v.stock) || 0), 0);
        return Math.max(0, cantidadTotal - asignadoAVariantes - reservado);
    }

    if (variantes.length === 0) {
        return ubicNorm === 'GENERAL' ? Math.max(0, cantidadTotal - reservado) : 0;
    }

    const disponibleVariante = variantes
        .filter(v => _normalizarClaveInventario(v.ubicacion || 'General') === ubicNorm)
        .filter(v => !colorNorm || _normalizarClaveInventario(v.color || 'General') === colorNorm)
        .reduce((s, v) => s + (Number(v.stock) || 0), 0);

    return Math.max(0, disponibleVariante - reservado);
}

function _stockDisponibleEnUbicacionVenta(prod, ubicacionElegida) {
    if (!prod || !ubicacionElegida) return 0;
    const variantes = Array.isArray(prod.variantes) ? prod.variantes : [];
    const ubicNorm = _normalizarClaveInventario(ubicacionElegida);
    const cantidadTotal = Number(prod.stock || 0);
    const reservado = _stockReservadoSeguro(prod, '', ubicacionElegida);

    if (ubicNorm === 'STOCK GENERAL') {
        const asignadoAVariantes = variantes.reduce((s, v) => s + (Number(v.stock) || 0), 0);
        return Math.max(0, cantidadTotal - asignadoAVariantes - reservado);
    }

    if (variantes.length === 0) {
        return ubicNorm === 'GENERAL' ? Math.max(0, cantidadTotal - reservado) : 0;
    }

    const disponibleUbicacion = variantes
        .filter(v => _normalizarClaveInventario(v.ubicacion || 'General') === ubicNorm)
        .reduce((s, v) => s + (Number(v.stock) || 0), 0);

    return Math.max(0, disponibleUbicacion - reservado);
}

function _resolverOrigenEntregaVenta(prod, item, decision) {
    const cantidad = Number(item?.cantidad || 1);
    const colorElegido = decision?.color !== undefined ? decision.color : (item?.colorElegido || '');
    const ubicacionElegida = decision?.ubicacion !== undefined ? decision.ubicacion : (item?.ubicacionElegida || '');

    if (!ubicacionElegida) {
        return {
            ok: false,
            mensaje: `Selecciona la ubicacion de salida para "${prod?.nombre || item?.nombre || 'producto'}".`
        };
    }

    const disponibleExacto = _stockDisponibleEnOrigen(prod, colorElegido, ubicacionElegida);
    if (disponibleExacto >= cantidad) {
        return { ok: true, disponible: disponibleExacto, requiereAjusteColor: false };
    }

    const disponibleUbicacion = _stockDisponibleEnUbicacionVenta(prod, ubicacionElegida);
    if (colorElegido && disponibleUbicacion >= cantidad) {
        return {
            ok: true,
            disponible: disponibleUbicacion,
            disponibleExacto,
            requiereAjusteColor: true,
            mensaje: `El color vendido "${colorElegido}" no coincide con el color registrado en inventario para ${ubicacionElegida}. Se descontara stock fisico de esa ubicacion y quedara trazado en Kardex.`
        };
    }

    return {
        ok: false,
        disponible: disponibleExacto,
        disponibleUbicacion,
        mensaje: `"${prod?.nombre || item?.nombre || 'Producto'}" no tiene inventario suficiente en ${ubicacionElegida}.\n\nSolicitado: ${cantidad}\nDisponible exacto: ${disponibleExacto}${colorElegido ? `\nColor vendido: ${colorElegido}` : ''}${disponibleUbicacion !== disponibleExacto ? `\nDisponible total en ubicacion: ${disponibleUbicacion}` : ''}`
    };
}

function _stockDisponibleParaSolicitudVenta(prod, item) {
    if (!prod) return 0;
    // 🏷️ Segunda vive en su propio bucket, totalmente aparte de stock/
    // variantes/reservas de apartado (esas reservas solo aplican a producto
    // nuevo). No tiene sentido restar "reservado" aquí: una pieza de
    // segunda nunca se aparta a futuro, se vende de contado/crédito directo.
    if (item?.esSegunda) return Number(prod.stockSegunda || 0);
    const cantidadTotal = Number(prod.stock || 0);
    const colorNorm = _normalizarClaveInventario(item?.colorElegido || '');
    const reservadoTotal = _stockReservadoSeguro(prod, item?.colorElegido || '', '');
    if (!colorNorm) return Math.max(0, cantidadTotal - reservadoTotal);

    const variantes = Array.isArray(prod.variantes) ? prod.variantes : [];
    const stockEnVariantes = variantes.reduce((s, v) => s + (Number(v.stock) || 0), 0);
    const stockGeneralSinAsignar = Math.max(0, cantidadTotal - stockEnVariantes);
    const stockColor = variantes
        .filter(v => _normalizarClaveInventario(v.color || 'General') === colorNorm)
        .reduce((s, v) => s + (Number(v.stock) || 0), 0);

    return Math.max(0, stockGeneralSinAsignar + stockColor - reservadoTotal);
}

function _validarOrigenEntregaVenta(prod, item, decision) {
    // 🏷️ Segunda no pasa por la resolución de ubicación/color de producto
    // nuevo (esa lógica asume variantes de stock nuevo). Siempre sale de
    // "General" y se valida contra stockSegunda directamente.
    if (item?.esSegunda) {
        const cantidad = Number(item?.cantidad || 1);
        const disponible = Number(prod?.stockSegunda || 0);
        if (disponible < cantidad) {
            return { ok: false, disponible, mensaje: `"${prod?.nombre || item?.nombre || 'Producto'}" no tiene suficiente existencia de segunda.\n\nSolicitado: ${cantidad}\nDisponible: ${disponible}` };
        }
        return { ok: true, disponible, requiereAjusteColor: false };
    }
    return _resolverOrigenEntregaVenta(prod, item, decision);
}

function _opcionesUbicacionSalidaVenta(prod, colorElegido = '', seleccionActual = '') {
    if (!prod) return '<option value="">Producto no encontrado</option>';

    const stockActual = Number(prod.stock || 0);
    const variantes = Array.isArray(prod.variantes) ? prod.variantes : [];
    const stockEnVariantes = variantes.reduce((s, v) => s + (Number(v.stock) || 0), 0);
    const stockGeneralSinAsignar = Math.max(0, stockActual - stockEnVariantes);
    const colorNorm = _normalizarClaveInventario(colorElegido);
    const seleccionNorm = _normalizarClaveInventario(seleccionActual);
    let opciones = '<option value="">Selecciona salida...</option>';

    if (stockGeneralSinAsignar > 0) {
        opciones += `<option value="Stock General" ${seleccionNorm === 'STOCK GENERAL' ? 'selected' : ''}>Stock General (${stockGeneralSinAsignar} disp.)</option>`;
    }

    const ubicacionesStock = {};
    const ubicacionesTotales = {};
    variantes.forEach(v => {
        const nombreUbi = v.ubicacion || 'General';
        ubicacionesTotales[nombreUbi] = (ubicacionesTotales[nombreUbi] || 0) + (Number(v.stock) || 0);
        const coincideColor = !colorNorm || _normalizarClaveInventario(v.color || 'General') === colorNorm;
        if (!coincideColor) return;
        ubicacionesStock[nombreUbi] = (ubicacionesStock[nombreUbi] || 0) + (Number(v.stock) || 0);
    });

    const ubicacionesRenderizadas = new Set();
    Object.entries(ubicacionesStock).forEach(([ubicacion, stockUbi]) => {
        if (stockUbi <= 0) return;
        const selected = seleccionNorm === _normalizarClaveInventario(ubicacion) ? 'selected' : '';
        opciones += `<option value="${_escapeHtml(ubicacion)}" ${selected}>${_escapeHtml(ubicacion)} (${stockUbi} disp.)</option>`;
        ubicacionesRenderizadas.add(_normalizarClaveInventario(ubicacion));
    });

    if (colorNorm) {
        Object.entries(ubicacionesTotales).forEach(([ubicacion, stockUbi]) => {
            if (stockUbi <= 0) return;
            if (ubicacionesRenderizadas.has(_normalizarClaveInventario(ubicacion))) return;
            const selected = seleccionNorm === _normalizarClaveInventario(ubicacion) ? 'selected' : '';
            opciones += `<option value="${_escapeHtml(ubicacion)}" ${selected}>${_escapeHtml(ubicacion)} (${stockUbi} disp. en otro color registrado)</option>`;
        });
    }

    return opciones;
}

function _ubicacionesSalidaVentaDetalle(prod, colorElegido = '') {
    if (!prod) return [];

    const stockActual = Number(prod.stock || 0);
    const variantes = Array.isArray(prod.variantes) ? prod.variantes : [];
    const stockEnVariantes = variantes.reduce((s, v) => s + (Number(v.stock) || 0), 0);
    const stockGeneralSinAsignar = Math.max(0, stockActual - stockEnVariantes);
    const colorNorm = _normalizarClaveInventario(colorElegido);
    const mapa = new Map();

    const agregar = (ubicacion, stock, nota = '', prioridad = 1) => {
        const cantidad = Number(stock || 0);
        if (cantidad <= 0) return;
        const nombre = ubicacion || 'General';
        const key = _normalizarClaveInventario(nombre);
        const actual = mapa.get(key);
        if (!actual || prioridad < actual.prioridad) {
            mapa.set(key, { ubicacion: nombre, stock: cantidad, nota, prioridad });
        }
    };

    if (stockGeneralSinAsignar > 0) {
        agregar('Stock General', stockGeneralSinAsignar, 'Sin ubicacion/variante asignada', 0);
    }

    const porUbicacionColor = {};
    const porUbicacionTotal = {};
    variantes.forEach(v => {
        const ubicacion = v.ubicacion || 'General';
        const stock = Number(v.stock || 0);
        if (stock <= 0) return;
        porUbicacionTotal[ubicacion] = (porUbicacionTotal[ubicacion] || 0) + stock;
        const coincideColor = !colorNorm || _normalizarClaveInventario(v.color || 'General') === colorNorm;
        if (coincideColor) porUbicacionColor[ubicacion] = (porUbicacionColor[ubicacion] || 0) + stock;
    });

    Object.entries(porUbicacionColor).forEach(([ubicacion, stock]) => {
        agregar(ubicacion, stock, colorNorm ? 'Coincide con el color vendido' : 'Salida posible desde esta ubicacion', 1);
    });

    if (colorNorm) {
        Object.entries(porUbicacionTotal).forEach(([ubicacion, stock]) => {
            if (porUbicacionColor[ubicacion]) return;
            agregar(ubicacion, stock, 'Existe aqui, pero con otro color registrado', 2);
        });
    }

    return Array.from(mapa.values()).sort((a, b) => a.prioridad - b.prioridad || a.ubicacion.localeCompare(b.ubicacion));
}

function _ventaDomId(valor) {
    return String(valor || '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function _ventaJsArg(valor) {
    return _escapeHtml(String(valor ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\r?\n/g, ' '));
}

function _renderOpcionesOrigenVenta(prod, item) {
    const colorElegido = item?.colorElegido || '';
    const idProd = String(prod?.id ?? item?.id ?? item?.productoId ?? '');
    const idProdArg = _ventaJsArg(idProd);
    const idDom = _ventaDomId(idProd);
    const opciones = _ubicacionesSalidaVentaDetalle(prod, colorElegido);
    if (!opciones.length) {
        return `<div style="background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:8px;padding:10px;font-size:12px;">No hay ubicaciones con existencia disponible. Se ira directo a sobre pedido.</div>`;
    }
    if (opciones.length === 1) {
        // Una sola ubicación: no hay nada que elegir. Se deja la tarjeta oculta (el flujo la usa
        // para preseleccionar) y solo se muestra de dónde sale.
        const unica = opciones[0];
        return `
        <div style="margin-top:8px;font-size:12px;color:#475569;">📍 Sale de <b>${_escapeHtml(unica.ubicacion)}</b> · ${Number(unica.stock || 0)} pza.
            <button type="button" id="btn-origen-${idDom}-${_ventaDomId(unica.ubicacion)}" data-origen-producto="${_escapeHtml(idDom)}"
                onclick="seleccionarOrigenInventario('${idProdArg}', '${_ventaJsArg(unica.ubicacion)}')" style="display:none;"></button>
            <div id="origen-seleccionado-${idDom}" style="display:none;"></div>
        </div>`;
    }
    return `
        <div style="margin-top:10px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:10px;">
            <div style="font-size:12px;color:#1e40af;font-weight:900;margin-bottom:8px;">Elige la ubicacion fisica de salida: <span style="background:#dcfce7;color:#166534;border-radius:999px;padding:2px 8px;font-size:11px;">⭐ Se sugiere tomar de inventario</span></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;">
                ${opciones.map((op, idx) => `
                    <button type="button"
                        id="btn-origen-${idDom}-${_ventaDomId(op.ubicacion)}"
                        data-origen-producto="${_escapeHtml(idDom)}"
                        onclick="seleccionarOrigenInventario('${idProdArg}', '${_ventaJsArg(op.ubicacion)}')"
                        style="text-align:left;padding:12px;border:2px solid #93c5fd;background:white;color:#0f172a;border-radius:8px;cursor:pointer;transition:all .15s ease;box-shadow:0 1px 2px rgba(15,23,42,.08);">
                        <span style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
                            <strong style="font-size:14px;">${_escapeHtml(op.ubicacion)}${idx === 0 ? ' <small style="color:#16a34a;font-weight:900;">(sugerida)</small>' : ''}</strong>
                            <span style="background:#dbeafe;color:#1d4ed8;border-radius:999px;padding:3px 8px;font-size:12px;font-weight:900;">${Number(op.stock || 0)} pza.</span>
                        </span>
                        ${op.nota ? `<br><small style="color:#64748b;">${_escapeHtml(op.nota)}</small>` : ''}
                    </button>
                `).join('')}
            </div>
            <div id="origen-seleccionado-${idDom}" style="margin-top:8px;font-size:12px;color:#92400e;font-weight:bold;background:#fffbeb;border:1px solid #fde68a;border-radius:7px;padding:8px;">Falta elegir ubicacion de salida.</div>
        </div>`;
}

// 🏷️ Clave para decisionesInventario: normalmente el id de producto basta,
// pero si el carrito tiene DOS líneas del mismo producto (una nueva y una
// de segunda — ej. cliente compra una pieza nueva y otra de segunda del
// mismo modelo), usar solo el id las haría compartir la misma decisión y
// una pisaría a la otra. Se distingue con un sufijo.
function _decisionInvKey(item) {
    return item?.esSegunda ? `${item.id}::segunda` : String(item?.id);
}

function _ventaDecisionesStockCompletas() {
    if (!Array.isArray(carrito) || !Array.isArray(productos)) return true;
    return carrito.every(item => {
        const prod = productos.find(p => String(p.id) === String(item.id));
        if (!prod) return true;
        const tieneStock = _stockDisponibleParaSolicitudVenta(prod, item) >= Number(item?.cantidad || 1);
        if (!tieneStock) return true;
        const decision = decisionesInventario[_decisionInvKey(item)];
        if (!decision || typeof decision.entregar !== 'boolean') return false;
        if (decision.entregar === true) return !!(decision.ubicacion || item.ubicacionElegida);
        if (decision.diferida === true) return !!(decision.ubicacion || item.ubicacionElegida);
        return decision.confirmadoSobrePedido === true;
    });
}

function _actualizarBotonProcesarInventario() {
    const btn = document.getElementById('btnProcesarVentaInventario');
    const aviso = document.getElementById('avisoDecisionesInventario');
    if (!btn) return;
    const completas = _ventaDecisionesStockCompletas();
    btn.disabled = !completas;
    btn.style.background = completas ? '#27ae60' : '#94a3b8';
    btn.style.cursor = completas ? 'pointer' : 'not-allowed';
    btn.style.opacity = completas ? '1' : '.72';
    if (aviso) aviso.style.display = completas ? 'none' : 'block';
}

function _descontarInventarioDesdeOrigenVenta(prod, cantidad, colorElegido = '', ubicacionElegida = '', esSegunda = false) {
    const cant = Number(cantidad || 0);
    if (!prod || cant <= 0) return false;

    // 🏷️ Segunda: mismo camino simple que en _aplicarSalidaInventarioOperativa
    // — ajustarStockVariante contra stockSegunda, sin la resolución de
    // variantes de stock nuevo (que no aplica aquí).
    if (esSegunda) {
        if ((Number(prod.stockSegunda) || 0) < cant) return false;
        const resultado = ajustarStockVariante([prod], prod.id, cant, {
            color: colorElegido || 'General',
            ubicacion: ubicacionElegida || 'General',
            modo: 'salida',
            condicion: 'segunda',
            concepto: `Venta (segunda) — entrega diferida (${colorElegido || 'General'}/${ubicacionElegida || 'General'})`
        });
        window._ultimaSalidaInventarioVenta = { requiereAjusteColor: false, colorVendido: colorElegido || '', ubicacion: ubicacionElegida || '', coloresFisicos: [] };
        return !!resultado.ok;
    }

    const validacion = _validarOrigenEntregaVenta(prod, { cantidad: cant, nombre: prod.nombre }, { color: colorElegido, ubicacion: ubicacionElegida });
    if (!validacion.ok) return false;
    window._ultimaSalidaInventarioVenta = {
        requiereAjusteColor: !!validacion.requiereAjusteColor,
        colorVendido: colorElegido || '',
        ubicacion: ubicacionElegida || '',
        coloresFisicos: []
    };

    if (
        Array.isArray(prod.variantes) &&
        prod.variantes.length > 0 &&
        ubicacionElegida &&
        _normalizarClaveInventario(ubicacionElegida) !== 'STOCK GENERAL'
    ) {
        let restante = cant;
        const descontarDeVariante = (v) => {
            if (restante <= 0 || Number(v.stock) <= 0) return;
            const deducir = Math.min(Number(v.stock), restante);
            v.stock -= deducir;
            restante -= deducir;
            window._ultimaSalidaInventarioVenta.coloresFisicos.push({
                color: v.color || 'General',
                ubicacion: v.ubicacion || 'General',
                cantidad: deducir
            });
        };

        prod.variantes.forEach(v => {
            const coincideColor = !colorElegido || _normalizarClaveInventario(v.color || 'General') === _normalizarClaveInventario(colorElegido);
            const coincideUbicacion = _normalizarClaveInventario(v.ubicacion || 'General') === _normalizarClaveInventario(ubicacionElegida);
            if (coincideColor && coincideUbicacion) descontarDeVariante(v);
        });

        if (restante > 0 && validacion.requiereAjusteColor) {
            prod.variantes.forEach(v => {
                const coincideUbicacion = _normalizarClaveInventario(v.ubicacion || 'General') === _normalizarClaveInventario(ubicacionElegida);
                if (coincideUbicacion) descontarDeVariante(v);
            });
        }

        if (restante > 0) return false;
    }

    const _stockCrudoDescuentoVenta = (Number(prod.stock) || 0) - cant;
    if (_stockCrudoDescuentoVenta < 0 && typeof window.reportarDescuadreInventario === 'function') {
        window.reportarDescuadreInventario(prod, {
            campo: 'stock general',
            valorCrudo: _stockCrudoDescuentoVenta,
            productoId: prod.id,
            origen: `Venta — descuento desde origen (${colorElegido || 'General'}/${ubicacionElegida || 'General'})`
        });
    }
    prod.stock = Math.max(0, _stockCrudoDescuentoVenta);
    return true;
}

function actualizarColorCarrito(index, color) {
    if (index >= 0 && index < carrito.length) {
        carrito[index].colorElegido = color;
        // Al cambiar de color, reseteamos la ubicación elegida porque podría no estar ahí
        carrito[index].ubicacionElegida = ""; 
        StorageService.set("carrito", carrito);
    }
}

// Esta es la "libreta" donde anotamos los datos
function capturarDatosCredito() {
    const inputEnganche = document.getElementById("numEnganche");
    const selPeriodicidad = document.getElementById("selPeriodicidad");

    if (inputEnganche) {
        window._estadoPago.enganche = parseFloat(inputEnganche.value) || 0;
    }
    if (selPeriodicidad) {
        window._estadoPago.periodicidad = selPeriodicidad.value;
    }
}

function actualizarInterfazPago() {
    const metodo = document.getElementById("selMetodoPago")?.value;
    const divEnganche = document.getElementById("divEnganche");
    const divPeriodicidad = document.getElementById("divPeriodicidad");
    const divCondicionesApartado = document.getElementById("divCondicionesApartado");
    const resultados = document.getElementById("resultadosPago");

    if (!metodo || !resultados) return;

    let totalContado = carrito.reduce((sum, p) => sum + (p.precioContado || 0) * (p.cantidad || 1), 0);
    let enganche = parseFloat(document.getElementById("numEnganche")?.value) || 0;

    if (metodo === "credito" || metodo === "apartado") {
        divEnganche?.classList.remove("oculto");
    } else {
        divEnganche?.classList.add("oculto");
        enganche = 0;
    }

    if (metodo === "credito") {
        divPeriodicidad?.classList.remove("oculto");
    } else {
        divPeriodicidad?.classList.add("oculto");
    }

    if (metodo === "apartado") {
        divCondicionesApartado?.classList.remove("oculto");
        const fechaCompromisoEl = document.getElementById("fechaCompromisoApartado");
        const condicionesEl = document.getElementById("condicionesApartado");
        if (fechaCompromisoEl && !fechaCompromisoEl.value) fechaCompromisoEl.value = window._estadoPago.apartadoFechaCompromiso || _fechaInputDesdeHoy(30);
        if (condicionesEl && !condicionesEl.value) condicionesEl.value = window._estadoPago.apartadoCondiciones || _condicionesApartadoDefault();
    } else {
        divCondicionesApartado?.classList.add("oculto");
    }

    // CUENTA RECEPTORA / MODO DE COBRO
    const divUniversal = document.getElementById("divSelectorUniversal");
    const engancheVal = parseFloat(document.getElementById("numEnganche")?.value) || 0;

    if (divUniversal) {
        // ¿Realmente está entrando dinero en este momento? 
        if (metodo === "contado" || metodo === "transferencia" || engancheVal > 0) {
            divUniversal.classList.remove("oculto");
            
            // Le agregamos un evento al selector para que se guarde al cambiar
            const selNode = document.getElementById("cuentaReceptora_venta");
            if (selNode && !selNode.hasAttribute('data-bound')) {
                selNode.addEventListener('change', actualizarInterfazPago);
                selNode.setAttribute('data-bound', 'true');
            }
        } else {
            divUniversal.classList.add("oculto");
        }
    }

    let saldo = totalContado - enganche;
    if (saldo < 0) saldo = 0;

    if (metodo !== "credito") {
        plazoSeleccionado = null;
    }

    let html = "";
    // 🎟️ Desglose del cupón aplicado -- muestra "de los $1000: $450 con
    // cupón, $550 en efectivo/tarjeta" en vez de solo el total.
    const cuponMonto = Number(window._estadoPago?.cuponAplicado?.monto || 0);
    function _cuponBreakdownHtml(montoHoy) {
        if (cuponMonto <= 0.01) return '';
        const efectivoNecesario = Math.max(0, montoHoy - cuponMonto);
        return `<div style="margin-top:8px;padding-top:8px;border-top:1px dashed currentColor;font-size:12px;display:flex;justify-content:space-around;">
            <span>🎟️ Cupón: <strong>${dinero(Math.min(cuponMonto, montoHoy))}</strong></span>
            <span>💵 Efectivo/otro: <strong>${dinero(efectivoNecesario)}</strong></span>
        </div>`;
    }

    if (metodo === "contado" || metodo === "transferencia") {
        html = `<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;padding:14px;text-align:center;">
            <div style="font-size:11px;color:#166534;font-weight:800;text-transform:uppercase;">Total a pagar</div>
            <strong style="font-size:22px;color:#14532d;">${dinero(totalContado)}</strong>
            ${_cuponBreakdownHtml(totalContado)}
        </div>`;
    }

    if (metodo === "apartado") {
        html = `
            <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:12px;padding:14px;text-align:center;">
                <div style="display:flex;justify-content:space-around;">
                    <div><div style="font-size:11px;color:#92400e;font-weight:800;">ENGANCHE</div><strong style="font-size:17px;color:#78350f;">${dinero(enganche)}</strong></div>
                    <div><div style="font-size:11px;color:#92400e;font-weight:800;">SALDO PENDIENTE</div><strong style="font-size:17px;color:#78350f;">${dinero(saldo)}</strong></div>
                </div>
                ${_cuponBreakdownHtml(enganche)}
            </div>
        `;
    }

    if (metodo === "credito") {
        const periodicidad = document.getElementById("selPeriodicidad")?.value || "semanal";
        const planes = CalculatorService.calcularCreditoConPeriodicidad(saldo, periodicidad);
        
        if (plazoSeleccionado === null || plazoSeleccionado < 0 || plazoSeleccionado >= planes.length) {
            plazoSeleccionado = 0;
        }

        html = `
        <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:12px;padding:14px;text-align:center;margin-bottom:12px;">
            <div style="display:flex;justify-content:space-around;">
                <div><div style="font-size:11px;color:#1e40af;font-weight:800;">ENGANCHE</div><strong style="font-size:16px;color:#1e3a8a;">${dinero(enganche)}</strong></div>
                <div><div style="font-size:11px;color:#1e40af;font-weight:800;">A FINANCIAR</div><strong style="font-size:16px;color:#1e3a8a;">${dinero(saldo)}</strong></div>
            </div>
            ${_cuponBreakdownHtml(enganche)}
        </div>
        <label style="font-size:11px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.05em;display:block;margin-bottom:6px;">Elige un plazo</label>
    `;
        planes.forEach((plan, i) => {
            const activo = (plazoSeleccionado === i);
            const textoPeriodicidad = periodicidad === "semanal" ? "/sem" : periodicidad === "quincenal" ? "/quin" : "/mes";
            html += `
            <label onclick="seleccionarPlan(${i})" style="display:flex;align-items:center;justify-content:space-between;gap:10px;border:2px solid ${activo ? '#7c3aed' : '#e2e8f0'};background:${activo ? '#f5f3ff' : 'white'};padding:12px 14px;border-radius:12px;margin-bottom:8px;cursor:pointer;">
                <input type="radio" name="planCredito" value="${i}" ${activo ? 'checked' : ''} onchange="seleccionarPlan(${i})" style="width:18px;height:18px;flex-shrink:0;">
                <div style="flex:1;">
                    <div style="font-weight:900;font-size:14px;color:#0f172a;">${plan.meses} meses — ${plan.pagos} pagos</div>
                    <div style="font-size:12px;color:#64748b;">Total: ${dinero(plan.total)}</div>
                </div>
                <strong style="font-size:16px;color:#7c3aed;white-space:nowrap;">${dinero(plan.abono)}${textoPeriodicidad}</strong>
            </label>`;
        });
        html += _ventaCondNegociadaHtml(planes[plazoSeleccionado]?.meses);
    }

    resultados.innerHTML = html;
    capturarDatosCredito();

    // GUARDAR ESTADO DE PAGO para no depender del DOM después window._estadoPago.metodo      = metodo;
    window._estadoPago.metodo      = metodo;
    window._estadoPago.enganche    = enganche;
    window._estadoPago.periodicidad = metodo === "credito"
        ? (document.getElementById("selPeriodicidad")?.value || "semanal")
        : "semanal";
    window._estadoPago.modoEnganche = metodo === "contado"
        ? "efectivo"
        : (document.querySelector('input[name="modoEnganche"]:checked')?.value || "efectivo");
    const cuentaDefaultEstado = _ventaCuentaEfectivoDefault();
    window._estadoPago.cuentaReceptora = metodo === "contado"
        ? cuentaDefaultEstado.cuentaId
        : (document.getElementById("selCuentaReceptora")?.value || cuentaDefaultEstado.cuentaId);
    const inputFechaDOM = document.getElementById("inputFechaVenta");
    if (inputFechaDOM && inputFechaDOM.value) {
        window._estadoPago.fechaVenta = inputFechaDOM.value;
    }
    
    // Guardamos la caja seleccionada en nuestra libreta de estado temporal
    const selCaja = document.getElementById("cuentaReceptora_venta");
    window._estadoPago.cuentaReceptora = selCaja ? selCaja.value : cuentaDefaultEstado.cuentaId;
    window._estadoPago.etiquetaCuenta = selCaja && selCaja.selectedIndex >= 0 ? selCaja.options[selCaja.selectedIndex].text : cuentaDefaultEstado.etiqueta;
    window._estadoPago.apartadoFechaCompromiso = document.getElementById("fechaCompromisoApartado")?.value || window._estadoPago.apartadoFechaCompromiso || "";
    window._estadoPago.apartadoCondiciones = document.getElementById("condicionesApartado")?.value || window._estadoPago.apartadoCondiciones || "";
}

// 🔒 PRECIO NEGOCIADO (dic 2026, decisión de Roberto): cuando el dueño negocia un
// precio a un plazo sacrificando margen, el ADMIN puede marcar la venta para que
// no dé cupón y/o no baje el precio por pago anticipado. Solo se muestra y solo
// se guarda si quien captura es admin; solo aplica a crédito. Aquí solo se guardan
// las banderas -- el plazo (meses) se agrega al crear la cuenta, porque la marca
// rige únicamente mientras la cuenta siga en ese plazo (ver
// _cxcCondicionNegociadaVigente en cxc.js).
function _ventaSetCondNegociada() {
    window._estadoPago = window._estadoPago || {};
    if (!_esAdmin()) { window._estadoPago.condicionNegociada = null; return; }
    const sinCupon = !!document.getElementById('chkNegSinCupon')?.checked;
    const precioFijo = !!document.getElementById('chkNegPrecioFijo')?.checked;
    window._estadoPago.condicionNegociada = (sinCupon || precioFijo) ? { sinCupon, precioFijo } : null;
}
window._ventaSetCondNegociada = _ventaSetCondNegociada;

function _ventaCondNegociadaHtml(mesesPlan) {
    if (!_esAdmin()) return '';
    const n = window._estadoPago?.condicionNegociada || {};
    return `
        <div style="margin-top:12px;background:#fff7ed;border:1px solid #fdba74;border-radius:12px;padding:12px;">
            <div style="font-size:11px;font-weight:800;color:#9a3412;text-transform:uppercase;letter-spacing:.05em;">🔒 Precio negociado (solo admin)</div>
            <label style="display:flex;gap:10px;align-items:flex-start;margin-top:10px;cursor:pointer;">
                <input type="checkbox" id="chkNegSinCupon" ${n.sinCupon ? 'checked' : ''} onchange="_ventaSetCondNegociada()" style="width:20px;height:20px;flex-shrink:0;margin-top:1px;">
                <span style="font-size:13px;color:#0f172a;"><b>Sin cupón de pronto pago</b></span>
            </label>
            <label style="display:flex;gap:10px;align-items:flex-start;margin-top:10px;cursor:pointer;">
                <input type="checkbox" id="chkNegPrecioFijo" ${n.precioFijo ? 'checked' : ''} onchange="_ventaSetCondNegociada()" style="width:20px;height:20px;flex-shrink:0;margin-top:1px;">
                <span style="font-size:13px;color:#0f172a;"><b>Sin precio menor por pago anticipado</b><br><small style="color:#64748b;">Liquidar antes no baja el monto (ni contado ni escalera).</small></span>
            </label>
            <div style="font-size:11px;color:#9a3412;margin-top:8px;">Rige solo en el plazo elegido${mesesPlan ? ` (${mesesPlan} meses)` : ''}. Si la cuenta pasa a un plazo mayor, aplican las tasas normales.</div>
        </div>`;
}

// 🎟️ Ventana emergente al elegir plazo: le recuerda al vendedor la regla
// vigente de cupón por pago anticipado. Reemplazó la escalera mes-a-mes en
// agosto 2026 (decisión de Roberto tras su análisis de margen con el
// simulador de tasas): si el cliente liquida DENTRO de su plazo pactado,
// paga el saldo nominal completo (sin descuento) y recibe un cupón de saldo
// a favor -- ya no importa en qué mes exacto liquide.
// 🛡️ CORREGIDO (sep 2026, auditoría): esto llamaba a
// window._cxcPorcentajeCuponPorPlazo, una función que NUNCA se definió en
// ningún archivo del repo -- el typeof siempre daba falso y esto caía
// siempre al % fijo (porcentajeCuponProntoPago), ignorando la tasaBaseCupon
// por plazo. Resultado real: este popup, en el momento mismo de la venta,
// le mostraba al vendedor/cliente un cupón distinto al que cxc.js de verdad
// iba a emitir al liquidar. Ahora se llama directo a _cxcCuponTopadoParaPlazo
// (cxc.js) -- la MISMA función que usa _cxcEvaluarPoliticaPagoAnticipado al
// liquidar de verdad -- que ya incluye tasa base por plazo, redondeo, y el
// tope monótono entre plazos.
function _mostrarPopupBeneficioPlan(planes, index, capitalContado, periodicidad) {
    const planElegido = planes[index];
    if (!planElegido) return;

    // 🔒 Precio negociado: si el admin ya marcó la venta, no se le promete al cliente lo que no va a recibir.
    const _neg = (typeof _esAdmin === 'function' && _esAdmin()) ? window._estadoPago?.condicionNegociada : null;
    if (_neg && ((planElegido.meses === 1 && _neg.precioFijo) || (planElegido.meses !== 1 && _neg.sinCupon))) return;

    document.getElementById('popupBeneficioPlan')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'popupBeneficioPlan';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';

    // 🛡️ EXCEPCIÓN plan de 1 mes (decisión de Roberto): el plan de 1 mes ya
    // es el escalón más corto -- no genera cupón. Si liquida a tiempo se le
    // cobra el precio de contado real (capitalContado, sin el interés de ese
    // plan) en vez de dar cupón. Mismo criterio que
    // _cxcEvaluarPoliticaPagoAnticipado (tipo 'contado_1_mes') en cxc.js.
    if (planElegido.meses === 1) {
        if (capitalContado >= planElegido.total - 0.01) return; // sin diferencia real que mostrar
        overlay.innerHTML = `
            <div style="background:white;border-radius:16px;max-width:420px;width:100%;padding:20px;max-height:85vh;overflow-y:auto;">
                <h3 style="margin:0 0 4px;font-size:16px;">💵 Precio de contado (plan de 1 mes)</h3>
                <p style="margin:0 0 14px;font-size:12px;color:#64748b;">Plan elegido: 1 mes (${dinero(planElegido.total)} total con interés).</p>
                <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;padding:16px;text-align:center;">
                    <div style="font-size:11px;font-weight:800;color:#166534;text-transform:uppercase;">Si liquida dentro del mes</div>
                    <div style="font-size:24px;font-weight:900;color:#14532d;margin:6px 0;">${dinero(capitalContado)}</div>
                    <div style="font-size:11px;color:#166534;">Precio de contado real, sin el interés del plan -- no genera cupón</div>
                </div>
                <p style="margin:12px 0 0;font-size:11px;color:#64748b;">El plan de 1 mes ya es el más corto disponible, así que no da cupón -- en vez de eso, si liquida a tiempo se le respeta el precio de contado.</p>
                <button onclick="document.getElementById('popupBeneficioPlan')?.remove()" style="width:100%;margin-top:14px;padding:10px;background:#0f172a;color:white;border:none;border-radius:10px;font-weight:bold;cursor:pointer;">Entendido</button>
            </div>`;
        document.body.appendChild(overlay);
        return;
    }

    const montoCupon = (typeof window._cxcCuponTopadoParaPlazo === 'function')
        ? window._cxcCuponTopadoParaPlazo(planElegido.meses, capitalContado, periodicidad || 'semanal', planElegido.total)
        : 0;
    if (montoCupon <= 0.01) return;
    const porcentajeCupon = planElegido.total > 0 ? Math.round((montoCupon / planElegido.total) * 1000) / 10 : 0;

    overlay.innerHTML = `
        <div style="background:white;border-radius:16px;max-width:420px;width:100%;padding:20px;max-height:85vh;overflow-y:auto;">
            <h3 style="margin:0 0 4px;font-size:16px;">🎟️ Cupón por pago anticipado</h3>
            <p style="margin:0 0 14px;font-size:12px;color:#64748b;">Plan elegido: ${planElegido.meses} meses (${dinero(planElegido.total)} total financiado).</p>
            <div style="background:#faf5ff;border:1px solid #e9d5ff;border-radius:12px;padding:16px;text-align:center;">
                <div style="font-size:11px;font-weight:800;color:#7e22ce;text-transform:uppercase;">${_neg?.precioFijo ? 'Si liquida dentro de su plazo pactado' : 'Si liquida después del primer mes, dentro de su plazo'}</div>
                <div style="font-size:24px;font-weight:900;color:#581c87;margin:6px 0;">${dinero(montoCupon)}</div>
                <div style="font-size:11px;color:#7e22ce;">${porcentajeCupon}% del total financiado, como cupón</div>
            </div>
            <p style="margin:12px 0 0;font-size:11px;color:#64748b;">${_neg?.precioFijo ? '' : `Si liquida dentro del <b>primer mes (30 días)</b> se le respeta el <b>precio de contado</b>: ${dinero(capitalContado)}. `}Después del primer mes paga el saldo completo (sin descuento en el monto) y recibe este cupón de saldo a favor, vigente 3 meses, aplicable en su próxima compra (contado, crédito o apartado). No es reembolsable en efectivo.</p>
            <button onclick="document.getElementById('popupBeneficioPlan')?.remove()" style="width:100%;margin-top:14px;padding:10px;background:#0f172a;color:white;border:none;border-radius:10px;font-weight:bold;cursor:pointer;">Entendido</button>
        </div>`;
    document.body.appendChild(overlay);
}

function seleccionarPlan(index) {
    plazoSeleccionado = index;
    window._estadoPago.planIndex = index;

    try {
        const totalCarrito = carrito.reduce((sum, p) => sum + (p.precioContado || 0) * (p.cantidad || 1), 0);
        const enganche = parseFloat(document.getElementById("numEnganche")?.value) || 0;
        const periodicidad = document.getElementById("selPeriodicidad")?.value || "semanal";
        const saldo = totalCarrito - enganche;
        const planes = CalculatorService.calcularCreditoConPeriodicidad(saldo > 0 ? saldo : totalCarrito, periodicidad);
        
        if (planes && planes[index]) {
            window._estadoPago.plan = planes[index];
            console.log("Plan guardado con éxito:", window._estadoPago.plan);
            _mostrarPopupBeneficioPlan(planes, index, saldo > 0 ? saldo : totalCarrito, periodicidad);
        }
    } catch(e) {
        console.error("Error al guardar el plan:", e);
    }
    actualizarInterfazPago();
}

function eliminarDelCarrito(index) {
    if (index >= 0 && index < carrito.length) {
        carrito.splice(index, 1);
        if (!StorageService.set("carrito", carrito)) {
            console.error("Error guardando carrito");
        }
        actualizarContadorCarrito();
    }
}

// ===== VENTA FINAL =====
function confirmarVentaFinal() {
    console.log("Iniciando confirmarVentaFinal()...");

    if (!clienteSeleccionado) {
        alert("Por favor selecciona un cliente antes de continuar.");
        return;
    }

    if (carrito.length === 0) {
        alert("El carrito está vacío.");
        return;
    }

    const metodoPago = window._estadoPago?.metodo || document.getElementById("selMetodoPago")?.value;

    if (!metodoPago) {
        alert("Regresa al carrito y selecciona un método de pago.");
        return;
    }

    window._vendedorSeleccionado = _ventaResolverVendedorSeleccionado();
    const sesionVenta = _ventaSesionActual();
    if (sesionVenta?.rol === 'vendedor' && !window._vendedorSeleccionado) {
        alert("Tu usuario no está vinculado a un vendedor activo. Pide al administrador vincularlo en Configuración > Usuarios del sistema.");
        return;
    }

    let descuentoAplicado = 0;
    let listaDescuentos = [];
    
    // Extraemos correctamente el monto del objeto que devuelve descuentos.js
    if (typeof aplicarDescuentosAlCarrito === "function") {
        const resultadoDesc = aplicarDescuentosAlCarrito(carrito, clienteSeleccionado.id);
        if (resultadoDesc) {
            descuentoAplicado = resultadoDesc.montoDescuento || 0;
            listaDescuentos = resultadoDesc.descuentosAplicados || [];
        }
    }

    const totalContado = carrito.reduce((sum, p) => sum + (p.precioContado || 0) * (p.cantidad || 1), 0);
    const totalConDescuento = Math.max(0, totalContado - descuentoAplicado);

    let enganche = window._estadoPago?.enganche ?? parseFloat(document.getElementById("numEnganche")?.value) ?? 0;
    if (enganche < 0) enganche = 0;

    if (enganche > totalConDescuento) {
        alert("El enganche no puede ser mayor al total.");
        return;
    }

    const saldoAFinanciar = totalConDescuento - enganche;
    let planElegido = null;

    if (metodoPago === "apartado") {
        const fechaCompromiso = window._estadoPago?.apartadoFechaCompromiso || document.getElementById("fechaCompromisoApartado")?.value;
        const condicionesApartado = (window._estadoPago?.apartadoCondiciones || document.getElementById("condicionesApartado")?.value || "").trim();

        if (enganche <= 0) {
            alert("Para registrar un apartado debes capturar un anticipo.");
            return;
        }
        if (!fechaCompromiso) {
            alert("Captura la fecha compromiso de liquidación del apartado.");
            return;
        }
        if (!condicionesApartado) {
            alert("Captura las condiciones del apartado para que aparezcan en el recibo.");
            return;
        }

        window._estadoPago.apartadoFechaCompromiso = fechaCompromiso;
        window._estadoPago.apartadoCondiciones = condicionesApartado;
    }

    if (metodoPago === "credito") {
        const periodicidad = window._estadoPago?.periodicidad || document.getElementById("selPeriodicidad")?.value || "semanal";
        const planes = CalculatorService.calcularCreditoConPeriodicidad(saldoAFinanciar, periodicidad);
        const planIdx = window._estadoPago?.planIndex ?? plazoSeleccionado ?? 0;

        if (planIdx === null || planIdx === undefined || planIdx < 0 || planIdx >= planes.length) {
            alert("Selecciona un plazo de crédito en el carrito antes de continuar.");
            return;
        }

        planElegido = planes[planIdx];
        plazoSeleccionado = planIdx;

        if (!planElegido || planElegido.abono === 0) {
            alert("Plan de crédito inválido. Regresa al carrito y vuelve a seleccionar el plazo.");
            return;
        }

        window._estadoPago.plan = planElegido;
        window._estadoPago.periodicidad = periodicidad;
    }

    window._vendedorSeleccionado = _ventaResolverVendedorSeleccionado();

    mostrarResumenVenta(metodoPago, totalContado, enganche, saldoAFinanciar, planElegido, descuentoAplicado, totalConDescuento);
}

function mostrarResumenVenta(metodoPago, totalContado, enganche, saldoAFinanciar, planElegido, descuentoAplicado = 0, totalConDescuento = null) {
    const periodicidad = document.getElementById("selPeriodicidad")?.value || "semanal";
    let detalleMetodo = "";

    if (metodoPago === "contado") {
        detalleMetodo = `<p style="color:#27ae60;"><strong>CONTADO</strong></p>`;
    } else if (metodoPago === "transferencia") {
        detalleMetodo = `<p style="color:#2b6cb0;"><strong>TRANSFERENCIA / DEPSITO</strong></p>`;
    } else if (metodoPago === "apartado") {
        const fechaCompromiso = window._estadoPago?.apartadoFechaCompromiso || document.getElementById("fechaCompromisoApartado")?.value || "";
        const condicionesApartado = window._estadoPago?.apartadoCondiciones || document.getElementById("condicionesApartado")?.value || "";
        detalleMetodo = `
            <p><strong>APARTADO</strong></p>
            <div style="background:#fffbeb; padding:10px; border-radius:5px;">
                <p style="margin:5px 0;">Enganche: <strong>${dinero(enganche)}</strong></p>
                <p style="margin:5px 0;">Pendiente: <strong>${dinero(saldoAFinanciar)}</strong></p>
                <p style="margin:5px 0;">Liquidar antes de: <strong>${fechaCompromiso || 'Sin fecha'}</strong></p>
                <div style="margin-top:8px; font-size:12px; color:#78350f; white-space:pre-line;">${_escapeHtml(condicionesApartado)}</div>
            </div>
        `;
    } else if (metodoPago === "credito") {
        const totalCarrito = carrito.reduce((sum, p) => sum + (p.precioContado || 0) * (p.cantidad || 1), 0);
        const engancheReal = window._estadoPago?.enganche || enganche || 0;
        const periodicidadResumen = window._estadoPago?.periodicidad || "semanal";
        
        let saldo = totalCarrito - engancheReal;
        let saldoBase = saldo > 0 ? saldo : totalCarrito;

        const planes = CalculatorService.calcularCreditoConPeriodicidad(saldoBase, periodicidadResumen);
        
        let idx = window._estadoPago?.planIndex ?? plazoSeleccionado ?? 0;
        if (idx < 0 || idx >= planes.length) idx = 0;
        
        let plan = planes[idx];

        if (!plan || !plan.abono || plan.abono === 0) {
            plan = planes.find(p => p.abono > 0) || planes[0];
        }

        const textoFreq = periodicidadResumen === "semanal" ? "Semanales" : periodicidadResumen === "quincenal" ? "Quincenales" : "Mensuales";
        
        detalleMetodo = `
            <p style="color:#2b6cb0; margin-bottom:5px;"><strong>CRÉDITO CONFIGURADO</strong></p>
            <div style="background:#ebf8ff; padding:12px; border-radius:8px; border: 1px solid #bee3f8;">
                <p style="margin:3px 0;">Enganche inicial: <strong>${dinero(engancheReal)}</strong></p>
                <p style="margin:3px 0;">Plazo: <strong>${plan.meses} meses</strong></p>
                <p style="margin:3px 0;">${plan.pagos} pagos <strong>${textoFreq}</strong></p>
                <p style="margin:3px 0;">Importe de cada pagaré: <strong>${dinero(plan.abono)}</strong></p>
                <p style="margin:8px 0 0 0; border-top:1px solid #bee3f8; padding-top:8px; font-size:1.1em; color: #2c5282;">
                    <strong>Suma total de pagos: ${dinero(plan.total)}</strong>
                </p>
            </div>
            <div style="margin-top:12px;">
                <label style="display:block; font-size:12px; font-weight:bold; color:#1e3a5c; margin-bottom:4px;">📝 Observación de cartera (opcional)</label>
                <textarea id="obsCarteraCreditoInput" placeholder="Ej. El cliente pagará el 10 de octubre y el resto la 2da semana de noviembre." oninput="window._estadoPago = window._estadoPago || {}; window._estadoPago.observacionCartera = this.value;" style="width:100%; min-height:55px; padding:8px; border:1px solid #bee3f8; border-radius:6px; box-sizing:border-box; font-size:13px; font-family:inherit;">${_escapeHtml(window._estadoPago?.observacionCartera || "")}</textarea>
                <small style="color:#64748b;">Se mostrará en el estado de cuenta y en los reportes de cartera de este cliente.</small>
            </div>
        `;
        
        _planElegidoPendiente = plan;
        planElegido = plan;
    }

    const resumenProductos = carrito.map(p => {
        const cantidad = p.cantidad || 1;
        const subtotal = (p.precioContado || 0) * cantidad;
        return `<tr>
            <td>${p.nombre}</td>
            <td style="text-align:center;">${cantidad}</td>
            <td style="text-align:right;">${dinero(p.precioContado)}</td>
            <td style="text-align:right; font-weight:bold;">${dinero(subtotal)}</td>
        </tr>`;
    }).join('');

    _planElegidoPendiente = planElegido;
    document.querySelector('[data-modal="resumen-venta"]')?.remove();

    // REPARACIN: Empaquetar el plan para pasarlo por HTML sin que se rompa
    const planSafeStr = planElegido ? JSON.stringify(planElegido).replace(/'/g, "\\'").replace(/"/g, '&quot;') : 'null';

    const resumenFinanciero = `
        <div style="background:#f8f9fa; padding:15px; border-radius:8px; margin-bottom:20px;">
            <p style="margin:8px 0; display:flex; justify-content:space-between;">
                <span>Subtotal:</span>
                <strong>${dinero(totalContado)}</strong>
            </p>
            ${descuentoAplicado > 0 ? `
            <p style="margin:8px 0; display:flex; justify-content:space-between;">
                <span style="color:#16a34a;">Descuento aplicado:</span>
                <strong style="color:#16a34a;">- ${dinero(descuentoAplicado)}</strong>
            </p>
            <p style="margin:8px 0; display:flex; justify-content:space-between;">
                <span><strong>Total (con descuento):</strong></span>
                <strong>${dinero(totalConDescuento)}</strong>
            </p>
            ` : ''}
        </div>
    `;

    const modalHTML = `
    <div class="modal" data-modal="resumen-venta" style="position:fixed; inset:0; background:rgba(0,0,0,0.8); z-index:7000; display:flex; justify-content:center; align-items:flex-start; overflow-y:auto; padding:20px;">
        <div style="background:white; padding:26px; border-radius:16px; width:100%; max-width:700px; margin:0 auto;">
            <h2 style="margin-top:0; color:#2c3e50;">🧾 Resumen antes de cobrar</h2>
            <div style="background:#f0fdf4; padding:15px; border-radius:12px; margin-bottom:18px;">
                <h4 style="margin:0 0 10px 0; color:#166534;">Cliente</h4>
                <p style="margin:5px 0;"><strong>${clienteSeleccionado.nombre}</strong></p>
                ${clienteSeleccionado.telefono ? `<p style="margin:5px 0;">📞 ${clienteSeleccionado.telefono}</p>` : ''}
                ${clienteSeleccionado.direccion ? `<p style="margin:5px 0;">${clienteSeleccionado.direccion}</p>` : ''}
            </div>
            <div style="margin-bottom:18px;">
                <h4 style="color:#2c3e50; margin:0 0 10px 0;">Productos</h4>
                <table class="tabla-admin" style="width:100%; font-size:14px;">
                    <thead>
                        <tr>
                            <th>Producto</th>
                            <th style="text-align:center;">Cant.</th>
                            <th style="text-align:right;">Precio Unit.</th>
                            <th style="text-align:right;">Subtotal</th>
                        </tr>
                    </thead>
                    <tbody>${resumenProductos}</tbody>
                </table>
            </div>

            ${resumenFinanciero}

            <div style="margin-bottom:20px;">
                <h4 style="color:#2c3e50; margin:0 0 10px 0;">Forma de Pago</h4>
                ${detalleMetodo}
            </div>

            <div style="display:flex; gap:10px;">
                <button onclick="mostrarDialogoInventario('${metodoPago}', ${totalConDescuento ?? totalContado}, ${enganche}, ${saldoAFinanciar}, ${planSafeStr})"
                    style="flex:1.4; padding:17px; background:#16a34a; color:white; border:none; border-radius:12px; cursor:pointer; font-weight:900; font-size:16px;">
                    ✅ Confirmar y continuar
                </button>
                <button onclick="cancelarYVolverAlCarrito()"
                    style="flex:1; padding:17px; background:#f1f5f9; color:#475569; border:none; border-radius:12px; cursor:pointer; font-weight:800; font-size:14px;">
                    ✕ Cancelar
                </button>
            </div>
        </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
}

function cancelarYVolverAlCarrito() {
    document.querySelectorAll('.modal').forEach(modal => {
        modal.classList.add('oculto');
        modal.style.display = 'none';
    });
    document.querySelectorAll('[data-modal]').forEach(modal => modal.remove());
    navA('carrito');
}

/**
 * Dialogo interactivo de gestión de inventario
 */
function mostrarDialogoInventario(metodoPago, totalContado, enganche, saldoAFinanciar, planElegidoRecibido) {
    // 🏷️ Segunda es mercancía que ya está físicamente en la tienda — se
    // vende de contado o a crédito directo, nunca se aparta para entrega
    // futura (no tiene sentido reservar algo que ya se tiene en mano).
    if (metodoPago === "apartado" && carrito.some(item => item.esSegunda)) {
        alert('No se puede apartar mercancía de SEGUNDA — es producto que ya está en tienda. Véndela de contado o a crédito directo.');
        return;
    }

    let planElegido = planElegidoRecibido || _planElegidoPendiente;
    let productosConStock = [];
    let productosSinStock = [];

    decisionesInventario = {};

    carrito.forEach(item => {
        const prod = productos.find(p => String(p.id) === String(item.id));
        if (prod) {
            if (_stockDisponibleParaSolicitudVenta(prod, item) >= (item.cantidad || 1)) {
                productosConStock.push({ item, prod });
            } else {
                productosSinStock.push({ item, prod });
            }
        }
    });

    // Sin stock: siempre pasa a requisición/entrega pendiente, nunca hay
    // nada que decidir aquí — se deja resuelto de una vez.
    productosSinStock.forEach(x => {
        decisionesInventario[_decisionInvKey(x.item)] = { entregar: false, sinStock: true, confirmadoSobrePedido: true };
    });

    // Resolución automática: si un producto con existencia SOLO puede
    // salir de un lugar (una única ubicación con stock), no hay decisión
    // real que tomar — se autoasigna. "Apartado" tampoco decide nada aquí
    // (queda en resguardo hasta liquidar). Solo cuando de verdad hay 2+
    // ubicaciones posibles se le pregunta al vendedor.
    let productosAmbiguos = [];
    {
        productosConStock.forEach(x => {
            // 🏷️ Segunda siempre sale de "General" — no tiene el concepto de
            // múltiples ubicaciones de stock nuevo, así que nunca entra a la
            // pregunta de ambigüedad.
            if (x.item.esSegunda) {
                decisionesInventario[_decisionInvKey(x.item)] = { entregar: true, ubicacion: 'General', confirmadoSobrePedido: false };
                const idxCarritoSeg = carrito.findIndex(i => String(i.id) === String(x.prod.id) && i.esSegunda);
                if (idxCarritoSeg !== -1) carrito[idxCarritoSeg].ubicacionElegida = 'General';
                return;
            }
            const colorElegido = x.item.colorElegido || '';
            const opciones = _ubicacionesSalidaVentaDetalle(x.prod, colorElegido);
            // Ojo: solo se autoasigna cuando hay EXACTAMENTE una ubicación
            // posible. Si hay 0 (inconsistencia rara entre stock total y
            // ubicaciones registradas) se trata como caso a revisar, no se
            // asume nada solo.
            // 🏬 Venta normal (no apartado): SIEMPRE se le pregunta al vendedor cómo sale la
            // pieza (entregar ahora / del almacén y entregar después / sobre pedido), aunque
            // haya una sola ubicación. La ubicación única sí queda preseleccionada.
            if (opciones.length === 1 && metodoPago === "apartado") {
                const ubicacion = opciones[0].ubicacion;
                decisionesInventario[_decisionInvKey(x.item)] = { entregar: true, ubicacion, confirmadoSobrePedido: false };
                const idxCarrito = carrito.findIndex(i => String(i.id) === String(x.prod.id) && !i.esSegunda);
                if (idxCarrito !== -1) {
                    carrito[idxCarrito].ubicacionElegida = ubicacion;
                }
            } else {
                productosAmbiguos.push(x);
            }
        });
        StorageService.set("carrito", carrito);
    }

    // Nada que preguntar: se procesa directo, sin abrir el modal. Cubre la
    // inmensa mayoría de las ventas (un solo almacén, o ya resuelto solo).
    // 🔒 Los apartados YA NO se saltan esta pregunta cuando son ambiguos: si
    // el producto existe en 2+ ubicaciones hace falta decidir de cuál se
    // reserva, o la reserva de inventario termina apuntando a un lugar sin
    // existencia real (ver 'STOCK GENERAL' hardcodeado que causaba
    // desfases entre lo reservado y el stock físico real).
    if (productosAmbiguos.length === 0) {
        confirmarDecisionesInventario(metodoPago, totalContado, enganche, saldoAFinanciar, planElegido);
        return;
    }

    const autoResueltos = productosConStock.length - productosAmbiguos.length;
    let htmlProductos = '';

    if (autoResueltos > 0) {
        htmlProductos += `
            <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:12px 14px;margin-bottom:16px;font-size:12px;color:#166534;font-weight:700;">
                ✅ ${autoResueltos} producto(s) ya se resolvieron solos (única ubicación con existencia). Solo falta decidir lo de abajo.
            </div>`;
    }

    if (productosAmbiguos.length > 0) {
        htmlProductos += `
            <div style="background:#f0fdf4; padding:15px; border-radius:8px; margin-bottom:20px; border-left:5px solid #27ae60;">
                <h4 style="margin:0 0 15px 0; color:#166534;">¿DE DÓNDE SALE CADA PRODUCTO?</h4>
        `;
        
        productosAmbiguos.forEach(x => {
            const idProd = x.prod.id;
            const idProdArg = _ventaJsArg(idProd);
            const cantRequerida = x.item.cantidad || 1;

            const colorElegido = x.item.colorElegido || '';
            const ubicacionElegida = x.item.ubicacionElegida || '';

            // El color ya se eligió al agregar el producto al carrito — aquí
            // solo se muestra como referencia, no se vuelve a capturar.
            const colorSelectorHtml = `
                <div style="margin-top:8px;display:flex;align-items:center;gap:6px;">
                    <span style="font-size:11px;color:#64748b;font-weight:700;">Color:</span>
                    <span style="background:#f1f5f9;color:#334155;border-radius:999px;padding:4px 12px;font-size:12px;font-weight:800;">${colorElegido ? _escapeHtml(colorElegido) : 'Sin especificar'}</span>
                </div>`;

            // 1. Armar las opciones del Combo Box con INVENTARIO DINAMICO
            const stockActual = parseFloat(x.prod.stock) || 0;
            const stockEnVariantes = (x.prod.variantes || []).reduce((s, v) => s + (parseFloat(v.stock) || 0), 0);
            const stockGeneralSinAsignar = Math.max(0, stockActual - stockEnVariantes);

            const opcionesUbi = _opcionesUbicacionSalidaVenta(x.prod, colorElegido, ubicacionElegida);
            const opcionesDisponibles = _ubicacionesSalidaVentaDetalle(x.prod, colorElegido);

            // 2. Selector de ubicación de salida (grid táctil de tarjetas)
            const ubicacionSelectorHtml = _renderOpcionesOrigenVenta(x.prod, x.item);

            // Cuando SÍ hay ubicaciones para elegir, elegir una ya completa
            // la decisión (seleccionarOrigenInventario marca "Tomar
            // inventario" automáticamente) — solo se ofrece un enlace chico
            // para mandar sobre pedido en su lugar, en vez de duplicar la
            // decisión con un segundo par de botones grandes.
            let accionesInventario;
            if (metodoPago === "apartado") {
                // 🔒 Para apartado no existe "mandar sobre pedido": la pieza ya
                // existe físicamente y hay que decidir de cuál ubicación se
                // reserva (los botones de arriba, en ubicacionSelectorHtml).
                // No se ofrece bypass porque sin ubicación elegida la reserva
                // no se puede crear correctamente.
                accionesInventario = `<div style="padding:10px 12px; background:#fffbeb; color:#92400e; border:1px solid #fcd34d; border-radius:10px; font-size:12px; max-width:220px;">
                        📌 Elige de qué ubicación se reserva esta pieza para el cliente. No se descuenta inventario ni se entrega hasta liquidar el apartado.
                   </div>`;
            } else if (opcionesDisponibles.length > 0) {
                const _dm = _ventaDomId(idProd);
                const _btnModo = 'flex:1 1 0; min-width:110px; padding:12px 8px; text-align:center; background:white; color:#334155; border:2px solid #cbd5e1; border-radius:10px; cursor:pointer; font-weight:800; font-size:13px; transition:all .15s ease;';
                accionesInventario = `
                   <div style="flex:1 1 100%; display:flex; flex-wrap:wrap; gap:6px; margin-top:4px;">
                        <button type="button" id="modo-ahora-${_dm}" onclick="setModoEntregaInventario('${idProdArg}', 'ahora')" style="${_btnModo}">🚚 Entregar hoy</button>
                        <button type="button" id="modo-despues-${_dm}" onclick="setModoEntregaInventario('${idProdArg}', 'despues')" style="${_btnModo}">🏬 Entregar después</button>
                        <button type="button" id="modo-pedido-${_dm}" onclick="setModoEntregaInventario('${idProdArg}', 'pedido')" style="${_btnModo}">📦 Sobre pedido</button>
                        <small id="estado-decision-${idProd}" style="flex:1 1 100%; display:block; color:#92400e; line-height:1.3; font-weight:bold;">Elige cómo sale →</small>
                        <button onclick="setDecisionInventario('${idProdArg}', true)" id="btn-si-${idProd}" style="display:none;"></button>
                        <button onclick="setDecisionInventario('${idProdArg}', false)" id="btn-no-${idProd}" style="display:none;"></button>
                   </div>`;
            } else {
                accionesInventario = `
                   <div style="display:flex; flex-direction:column; gap:8px; min-width:180px;">
                        <button onclick="setDecisionInventario('${idProdArg}', true)"
                                id="btn-si-${idProd}"
                                style="padding:13px 12px; background:#94a3b8; color:white; border:none; border-radius:10px; cursor:pointer; font-weight:900; font-size:13px;">
                            ✅ Tomar de inventario
                        </button>
                        <button onclick="setDecisionInventario('${idProdArg}', false)"
                                id="btn-no-${idProd}"
                                style="padding:13px 12px; background:#f59e0b; color:white; border:none; border-radius:10px; cursor:pointer; font-weight:900; font-size:13px;">
                            📦 Mandar sobre pedido
                        </button>
                        <small id="estado-decision-${idProd}" style="color:#92400e; line-height:1.3; font-weight:bold;">Decisión pendiente.</small>
                   </div>`;
            }

            htmlProductos += `
                <div style="background:white; padding:16px; border-radius:12px; margin-bottom:12px; border:1px solid #bbf7d0; box-shadow:0 1px 4px rgba(15,23,42,.06);">
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:14px; flex-wrap:wrap;">
                    <div style="flex:1; min-width:270px;">
                        <strong style="font-size:15px;">${x.prod.nombre}</strong><br>
                        <small style="color:#718096;">Stock disponible: ${_stockDisponibleParaSolicitudVenta(x.prod, x.item)} | Solicitado: ${cantRequerida}</small>
                        ${colorSelectorHtml}
                        ${ubicacionSelectorHtml}
                    </div>
                    ${accionesInventario}
                    </div>
                </div>
            `;
        });
        
        htmlProductos += `</div>`;
    }

    if (productosSinStock.length > 0) {
        htmlProductos += `
            <div style="background:#fee2e2; padding:15px; border-radius:8px; border-left:5px solid #dc2626;">
                <h4 style="margin:0 0 15px 0; color:#7f1d1d;">PRODUCTOS SIN STOCK</h4>
        `;
        
        productosSinStock.forEach(x => {
            const idProd = x.prod.id;
            decisionesInventario[idProd] = { entregar: false, sinStock: true, confirmadoSobrePedido: true }; 
            const colorElegido = x.item.colorElegido || 'Sin especificar';
            
            htmlProductos += `
                <div style="background:white; padding:12px; border-radius:6px; margin-bottom:10px;">
                    <strong>${x.prod.nombre}</strong><br>
                    <small style="color:#991b1b;">Se creará REQUISICIN DE COMPRA automáticamente</small><br>
                    <small style="color:#7f1d1d;">Stock disponible para solicitud: ${_stockDisponibleParaSolicitudVenta(x.prod, x.item)} | Solicitado: ${x.item.cantidad || 1}</small><br>
                    <small style="color:#374151;">Color solicitado: <b>${_escapeHtml(colorElegido)}</b></small>
                </div>
            `;
        });
        
        htmlProductos += `</div>`;
    }

    document.querySelector('[data-modal="dialogo-inventario"]')?.remove();

    // REPARACIN: Volver a empaquetar el plan para el último botón
    const planSafeStr2 = planElegido ? JSON.stringify(planElegido).replace(/'/g, "\\'").replace(/"/g, '&quot;') : 'null';

    const modalHTML = `
        <div class="modal" data-modal="dialogo-inventario" style="position:fixed; inset:0; background:rgba(0,0,0,0.8); z-index:7000; display:flex; justify-content:center; align-items:flex-start; overflow-y:auto; padding:20px;">
            <div style="background:white; padding:26px; border-radius:16px; width:100%; max-width:700px; margin:0 auto;">
                
                <h2 style="margin-top:0; color:#2c3e50;">📦 Gestión de Inventario</h2>
                <p style="color:#718096; margin:0 0 20px 0;">Confirma de dónde sale cada producto antes de cobrar</p>
                
                ${htmlProductos}
                
                <div style="display:flex; gap:10px; margin-top:20px;">
                    <button id="btnProcesarVentaInventario" disabled onclick="confirmarDecisionesInventario('${metodoPago}', ${totalContado}, ${enganche}, ${saldoAFinanciar}, ${planSafeStr2})" 
                            style="flex:1.4; padding:17px; background:#94a3b8; color:white; border:none; border-radius:12px; cursor:not-allowed; font-weight:900; font-size:16px; opacity:.72;">
                        ✅ Procesar Venta
                    </button>
                    <button onclick="cancelarYVolverAlCarrito()" 
                            style="flex:1; padding:17px; background:#f1f5f9; color:#475569; border:none; border-radius:12px; cursor:pointer; font-weight:800; font-size:14px;">
                        ✕ Cancelar
                    </button>
                </div>
                <div id="avisoDecisionesInventario" style="display:block;margin-top:10px;background:#fffbeb;border:1px solid #f59e0b;color:#92400e;border-radius:10px;padding:10px;font-size:13px;font-weight:bold;">
                    Falta decidir la salida de inventario o confirmar sobre pedido para los productos con existencia.
                </div>
            </div>
        </div>`;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
    _actualizarBotonProcesarInventario();

    // Sugerencia automatica: si hay existencia se preselecciona tomarla de la
    // ubicacion de mayor prioridad (o la que el usuario ya tenia elegida si
    // reabrio este dialogo). "Mandar sobre pedido" sigue disponible para
    // que el usuario decida vender sobre pedido en su lugar.
    productosAmbiguos.forEach(x => {
        const idProd = x.prod.id;
        const colorElegido = x.item.colorElegido || '';
        const opciones = _ubicacionesSalidaVentaDetalle(x.prod, colorElegido);
        if (!opciones.length) return;
        const ubicacionSugerida = x.item.ubicacionElegida || opciones[0].ubicacion;
        const idDom = _ventaDomId(idProd);
        if (document.getElementById(`btn-origen-${idDom}-${_ventaDomId(ubicacionSugerida)}`)) {
            seleccionarOrigenInventario(idProd, ubicacionSugerida);
        }
    });
}

function seleccionarOrigenInventario(productoId, ubicacion) {
    if (!decisionesInventario[productoId]) decisionesInventario[productoId] = {};
    const _modoPrevio = decisionesInventario[productoId].modo;
    decisionesInventario[productoId].ubicacion = ubicacion;
    decisionesInventario[productoId].confirmadoSobrePedido = false;
    if (_modoPrevio === 'despues') {
        // Sigue siendo "del almacén, entregar después": solo cambia la ubicación reservada.
        decisionesInventario[productoId].entregar = false;
        decisionesInventario[productoId].diferida = true;
    } else {
        decisionesInventario[productoId].entregar = true;
        decisionesInventario[productoId].diferida = false;
        decisionesInventario[productoId].modo = 'ahora';
    }

    const idx = carrito.findIndex(item => String(item.id) === String(productoId));
    if (idx !== -1) {
        carrito[idx].ubicacionElegida = ubicacion;
        StorageService.set("carrito", carrito);
    }

    if (_modoPrevio !== 'despues') setDecisionInventario(productoId, true, { saltarValidacionUbicacion: true });
    const idDom = _ventaDomId(productoId);
    document.querySelectorAll(`[data-origen-producto="${idDom}"]`).forEach(btn => {
        btn.style.background = '#f8fafc';
        btn.style.borderColor = '#cbd5e1';
        btn.style.boxShadow = 'none';
        btn.style.opacity = '0.42';
        btn.style.transform = 'scale(.98)';
    });
    const btnOrigen = document.getElementById(`btn-origen-${idDom}-${_ventaDomId(ubicacion)}`);
    if (btnOrigen) {
        btnOrigen.style.background = '#dcfce7';
        btnOrigen.style.borderColor = '#16a34a';
        btnOrigen.style.boxShadow = '0 0 0 3px rgba(22,163,74,.18)';
        btnOrigen.style.opacity = '1';
        btnOrigen.style.transform = 'scale(1)';
    }
    const nota = document.getElementById(`origen-seleccionado-${idDom}`);
    if (nota) {
        nota.style.background = '#dcfce7';
        nota.style.borderColor = '#86efac';
        nota.style.color = '#166534';
        nota.innerHTML = `<strong>Seleccionado para salida:</strong> ${_escapeHtml(ubicacion)}`;
    }
    const estado = document.getElementById(`estado-decision-${productoId}`);
    if (estado) {
        estado.style.color = '#166534';
        estado.innerHTML = `Tomaras inventario de ${_escapeHtml(ubicacion)}.`;
    }
    _pintarModoEntrega(productoId);
    _actualizarBotonProcesarInventario();
}

// 🏬 Cómo sale cada pieza con existencia: 'ahora' (se entrega hoy), 'despues' (sale del almacén
// pero se entrega después: queda reservada) o 'pedido' (sobre pedido: requisición de compra).
function setModoEntregaInventario(productoId, modo) {
    if (!decisionesInventario[productoId]) decisionesInventario[productoId] = {};
    const decision = decisionesInventario[productoId];
    const item = carrito.find(i => String(i.id) === String(productoId));
    const prod = productos.find(p => String(p.id) === String(productoId));

    if (modo === 'pedido') {
        decision.confirmadoSobrePedido = false;
        setDecisionInventario(productoId, false, { sinConfirmar: true });
        if (decision.confirmadoSobrePedido !== true) return; // canceló el aviso
        decision.modo = 'pedido';
        decision.diferida = false;
        decision.entregar = false;
        _pintarModoEntrega(productoId);
        _actualizarBotonProcesarInventario();
        return;
    }

    const ubic = decision.ubicacion || item?.ubicacionElegida || '';
    if (!ubic) {
        alert(`Selecciona primero la ubicacion de salida para "${prod?.nombre || item?.nombre || 'producto'}".`);
        return;
    }
    decision.modo = modo === 'despues' ? 'despues' : 'ahora';
    decision.confirmadoSobrePedido = false;
    // seleccionarOrigenInventario reacomoda entregar/diferida según el modo y repinta.
    seleccionarOrigenInventario(productoId, ubic);
}

function _pintarModoEntrega(productoId) {
    const decision = decisionesInventario[productoId] || {};
    const idDom = _ventaDomId(productoId);
    const modo = decision.modo || '';
    const colores = { ahora: '#16a34a', despues: '#2563eb', pedido: '#f59e0b' };
    ['ahora', 'despues', 'pedido'].forEach(m => {
        const b = document.getElementById(`modo-${m}-${idDom}`);
        if (!b) return;
        const activo = modo === m;
        b.style.background = activo ? colores[m] : 'white';
        b.style.color = activo ? 'white' : '#334155';
        b.style.borderColor = activo ? colores[m] : '#cbd5e1';
        b.style.boxShadow = activo ? '0 0 0 3px rgba(15,23,42,.10)' : 'none';
    });
    const ubic = decision.ubicacion || '';
    const estado = document.getElementById(`estado-decision-${productoId}`);
    const nota = document.getElementById(`origen-seleccionado-${idDom}`);
    if (modo === 'ahora') {
        if (estado) { estado.style.color = '#166534'; estado.innerHTML = `Sale de ${_escapeHtml(ubic)} y se entrega hoy.`; }
    } else if (modo === 'despues') {
        if (estado) { estado.style.color = '#1d4ed8'; estado.innerHTML = `Apartada en ${_escapeHtml(ubic)}; se entrega después desde Entregas.`; }
        if (nota) {
            nota.style.background = '#dbeafe';
            nota.style.borderColor = '#93c5fd';
            nota.style.color = '#1e40af';
            nota.innerHTML = `<strong>Reservada en almacén:</strong> ${_escapeHtml(ubic)} — entrega posterior`;
        }
    } else if (modo === 'pedido') {
        if (estado) { estado.style.color = '#92400e'; estado.innerHTML = 'Sobre pedido: se genera requisición de compra.'; }
    }
}

function setDecisionInventario(productoId, entregar, opciones) {
    if (!decisionesInventario[productoId]) decisionesInventario[productoId] = {};
    const decision = decisionesInventario[productoId];
    const prod = productos.find(p => String(p.id) === String(productoId));
    const item = carrito.find(i => String(i.id) === String(productoId));

    if (entregar && !decision.ubicacion && !item?.ubicacionElegida) {
        alert(`Selecciona primero la ubicacion de salida para "${prod?.nombre || item?.nombre || 'producto'}".`);
        return;
    }

    if (!entregar) {
        const tieneStock = prod && _stockDisponibleParaSolicitudVenta(prod, item || {}) >= Number(item?.cantidad || 1);
        if (tieneStock && !(opciones && opciones.sinConfirmar) && !confirm(`"${prod?.nombre || item?.nombre || 'Producto'}" tiene inventario disponible.\n\nConfirma que NO lo tomaras de inventario y que quedara SOBRE PEDIDO (se generara una requisicion de compra y la entrega queda pendiente).`)) {
            return;
        }
        decision.confirmadoSobrePedido = true;
    }

    decisionesInventario[productoId].entregar = entregar;
    
    const btnSi = document.getElementById(`btn-si-${productoId}`);
    const btnNo = document.getElementById(`btn-no-${productoId}`);
    if (!btnSi || !btnNo) return;
    
    if (entregar) {
        btnSi.style.background = '#27ae60';
        btnSi.style.opacity = '1';
        btnSi.style.boxShadow = '0 0 0 3px rgba(39,174,96,.18)';
        btnNo.style.background = '#cbd5e0';
        btnNo.style.opacity = '0.5';
        btnNo.style.boxShadow = 'none';
    } else {
        btnNo.style.background = '#f59e0b';
        btnNo.style.opacity = '1';
        btnNo.style.boxShadow = '0 0 0 3px rgba(245,158,11,.20)';
        btnSi.style.background = '#cbd5e0';
        btnSi.style.opacity = '0.5';
        btnSi.style.boxShadow = 'none';
        const idDom = _ventaDomId(productoId);
        document.querySelectorAll(`[data-origen-producto="${idDom}"]`).forEach(btn => {
            btn.style.background = '#f8fafc';
            btn.style.borderColor = '#e2e8f0';
            btn.style.boxShadow = 'none';
            btn.style.opacity = '0.28';
            btn.style.transform = 'scale(.98)';
        });
        const nota = document.getElementById(`origen-seleccionado-${idDom}`);
        if (nota) {
            nota.style.background = '#fffbeb';
            nota.style.borderColor = '#f59e0b';
            nota.style.color = '#92400e';
            nota.innerHTML = '<strong>Sobre pedido confirmado:</strong> no se descontara inventario en esta venta.';
        }
        const estado = document.getElementById(`estado-decision-${productoId}`);
        if (estado) {
            estado.style.color = '#92400e';
            estado.innerHTML = 'Quedara como sobre pedido/pendiente.';
        }
    }
    _actualizarBotonProcesarInventario();
}

window.confirmarDecisionesInventario = function(metodoPago, totalContado, enganche, saldoAFinanciar, planElegidoRecibido) {
    let planElegido = planElegidoRecibido || window._planElegidoPendiente;
    if (metodoPago === "credito") {
        if (!planElegido || !planElegido.abono || planElegido.abono === 0) {
            const periodicidad = window._estadoPago?.periodicidad || document.getElementById("selPeriodicidad")?.value || "semanal";
            const planes = CalculatorService.calcularCreditoConPeriodicidad(saldoAFinanciar, periodicidad);
            const planIdx = window._estadoPago?.planIndex ?? plazoSeleccionado ?? 0;
            const safeIdx = (planIdx >= 0 && planIdx < planes.length) ? planIdx : 0;
            planElegido = planes[safeIdx];
            if (!planElegido || !planElegido.abono || planElegido.abono === 0) {
                planElegido = planes.find(p => p.abono > 0) || planes[0];
            }
        }
    }

    let montoVentaFinal = totalContado;
    if (metodoPago === "credito" && planElegido) {
        montoVentaFinal = enganche + (planElegido.total || 0);
    }

    const folioVenta = window.generarFolioSistema ? window.generarFolioSistema("VTA") : "VTA-TMP-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7).toUpperCase();

    // --- CORRECCIN DE FECHA ---
    const inputFechaEl = document.getElementById("inputFechaVenta");
    const fechaGuardada = window._estadoPago?.fechaVenta;
    let fechaVentaStr = (inputFechaEl && inputFechaEl.value) ? inputFechaEl.value : fechaGuardada;
    
    let fechaVentaDate;
    if (fechaVentaStr) {
        const [anio, mes, dia] = fechaVentaStr.split("-").map(Number);
        fechaVentaDate = new Date(anio, mes - 1, dia, 12, 0, 0); // Fija a las 12pm para evitar saltos de día por zona horaria
    } else {
        fechaVentaDate = new Date();
    }

    const fechaHoy = window.formatearFechaCortaMX ? window.formatearFechaCortaMX(fechaVentaDate) : fechaVentaDate.toLocaleDateString("es-MX");
    const fechaVentaIso = window.localISO ? window.localISO(fechaVentaDate) : fechaVentaDate.toISOString();
    // --- FIN CORRECCIN DE FECHA ---

    let productosAEntregar = [];
    let productosAPendiente = [];
    let errorInventario = "";

    carrito.forEach(item => {
        const prod = productos.find(prod => String(prod.id) === String(item.id)); 
        if (!prod || errorInventario) return;
        const decision = decisionesInventario[_decisionInvKey(item)];
        const tieneStock = _stockDisponibleParaSolicitudVenta(prod, item) >= (item.cantidad || 1);

        if (tieneStock && metodoPago === "apartado") {
            // 🔒 No hay "sobre pedido" para apartado: el producto SÍ existe
            // físicamente, así que hace falta saber de qué ubicación se va a
            // reservar (si no, la reserva de inventario queda sin origen real
            // y deja de bloquear correctamente esa pieza para otras ventas).
            const ubicacionResuelta = (decision && decision.ubicacion) || item.ubicacionElegida || '';
            if (!ubicacionResuelta) {
                errorInventario = `Hay existencia de "${prod.nombre || item.nombre}". Elige de qué ubicación se reserva para este apartado antes de continuar.`;
                return;
            }
        }

        if (metodoPago !== "apartado" && tieneStock && (!decision || typeof decision.entregar !== "boolean")) {
            errorInventario = `Hay inventario disponible para "${prod.nombre || item.nombre}". Debes elegir la ubicacion de salida o confirmar que quedara sobre pedido.`;
            return;
        }

        if (metodoPago !== "apartado" && tieneStock && decision && decision.entregar === false && decision.diferida !== true && decision.confirmadoSobrePedido !== true) {
            errorInventario = `Confirma sobre pedido para "${prod.nombre || item.nombre}" antes de procesar la venta.`;
            return;
        }
        
        // 🏬 Del almacén, entrega posterior: la pieza queda RESERVADA para este cliente (no se
        // descuenta del stock físico hasta entregarla) y aparece en Entregas pendientes.
        if (metodoPago !== "apartado" && tieneStock && decision && decision.diferida === true) {
            const colorDif = (decision.color !== undefined) ? decision.color : (item.colorElegido || '');
            const ubicacionDif = (decision.ubicacion !== undefined) ? decision.ubicacion : (item.ubicacionElegida || '');
            const validacionDif = _validarOrigenEntregaVenta(prod, item, { color: colorDif, ubicacion: ubicacionDif });
            if (!validacionDif.ok) {
                errorInventario = validacionDif.mensaje;
                return;
            }
            productosAPendiente.push({
                item: { ...item, colorElegido: colorDif, ubicacionElegida: ubicacionDif },
                prod,
                requiereCompra: false,
                generarEntregaPendiente: true,
                modoEntrega: 'almacen_despues',
                motivo: 'Reservada en almacén — entrega posterior'
            });
            return;
        }

        const puedeEntregarAhora = metodoPago !== "apartado" && tieneStock && decision && decision.entregar;

        if (puedeEntregarAhora) {
            const colorFinal = (decision.color !== undefined) ? decision.color : (item.colorElegido || '');
            const ubicacionFinal = (decision.ubicacion !== undefined) ? decision.ubicacion : (item.ubicacionElegida || '');
            const validacionOrigen = _validarOrigenEntregaVenta(prod, item, {
                color: colorFinal,
                ubicacion: ubicacionFinal
            });
            if (!validacionOrigen.ok) {
                errorInventario = validacionOrigen.mensaje;
                return;
            }
            productosAEntregar.push({ item: { ...item, colorElegido: colorFinal, ubicacionElegida: ubicacionFinal }, prod });
        } else {
            productosAPendiente.push({
                item,
                prod,
                // Sobre pedido (por decisión o por falta de stock) siempre genera requisición de
                // compra. "Tengo la pieza pero la entrego después" ya NO cae aquí: es el modo
                // 'almacen_despues' (reserva), que no genera compra.
                requiereCompra: metodoPago === "apartado" ? !tieneStock : true,
                generarEntregaPendiente: metodoPago !== "apartado",
                motivo: metodoPago === "apartado"
                    ? "Apartado en resguardo hasta liquidación"
                    : (tieneStock ? "Sobre pedido por decisión de venta" : "Sin stock en almacén")
            });
        }
    });

    if (errorInventario) {
        alert(`No se puede entregar la mercancia todavia.\n\n${errorInventario}\n\nSelecciona una ubicacion con inventario suficiente o deja el producto como pendiente.`);
        return;
    }

    procesarVentaFinal(
        metodoPago, 
        montoVentaFinal, 
        enganche, 
        saldoAFinanciar, 
        planElegido,
        folioVenta, 
        fechaHoy, 
        fechaVentaIso, 
        productosAEntregar, 
        productosAPendiente
    );
};

// 💬 Aviso enfático al vendedor al mandar la venta a la bóveda: reemplaza el alert simple
// y agrega cuánto le toca de comisión por la venta y de bono al liquidar el cliente.
function _mostrarResumenVentaCuarentena(folioVenta, proy) {
    const textoBase = `Folio: ${folioVenta}. La nota fue emitida y el proceso en caja finalizó. Si marcaste mercancía para entrega, también se generó su comprobante operativo. El registro financiero e inventario oficial quedan pendientes de autorización del Administrador.`;
    try {
        const din = (n) => (typeof window.dinero === "function" ? window.dinero(n) : "$" + Number(n || 0).toFixed(2));
        let bloque = "";
        if (proy && (proy.comisionCierre > 0 || proy.bono > 0)) {
            const bono = proy.esCredito ? `
                <div style="background:#f5f3ff;border:3px solid #7c3aed;border-radius:12px;padding:16px;margin-top:12px;text-align:center;">
                    <div style="font-size:13px;font-weight:bold;color:#5b21b6;letter-spacing:.5px;">🏁 TU BONO CUANDO EL CLIENTE LIQUIDE</div>
                    <div style="font-size:38px;font-weight:900;color:#5b21b6;line-height:1.2;">${din(proy.bono)}</div>
                    <div style="font-size:12px;color:#6b21a8;">Se te paga cuando el cliente <strong>salde toda su cuenta</strong>.</div>
                </div>
                <div style="margin-top:12px;background:#ecfdf5;border-radius:10px;padding:10px;text-align:center;font-size:14px;color:#065f46;">
                    Total que puedes ganar con esta venta: <strong style="font-size:20px;">${din(proy.totalComision)}</strong>
                </div>
                <p style="margin:10px 0 0;font-size:11px;color:#6b7280;text-align:center;">Si el cliente liquida con descuento o no termina de pagar, el bono baja o no se paga. ${proy.sinCosto ? '<strong style="color:#b45309;">Algún producto no tiene costo capturado: avisa al administrador para poder calcular tu bono.</strong>' : ''}</p>` : "";
            bloque = `
                <div style="background:#fffbeb;border:3px solid #f59e0b;border-radius:12px;padding:16px;margin-top:14px;text-align:center;">
                    <div style="font-size:13px;font-weight:bold;color:#92400e;letter-spacing:.5px;">💰 TU COMISIÓN POR ESTA VENTA</div>
                    <div style="font-size:38px;font-weight:900;color:#b45309;line-height:1.2;">${din(proy.comisionCierre)}</div>
                    <div style="font-size:12px;color:#92400e;">Se te paga al cerrarse la venta.</div>
                </div>${bono}`;
        }
        document.querySelectorAll('[data-modal="resumen-venta-cuarentena"]').forEach(m => m.remove());
        document.body.insertAdjacentHTML("beforeend", `
            <div data-modal="resumen-venta-cuarentena" style="position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:99999;display:flex;justify-content:center;align-items:center;padding:16px;">
                <div style="background:white;border-radius:14px;padding:24px;width:100%;max-width:460px;max-height:94vh;overflow-y:auto;">
                    <h2 style="margin:0 0 6px;color:#1e3a8a;text-align:center;">⏳ VENTA EN CUARENTENA</h2>
                    <p style="margin:0;font-size:12px;color:#6b7280;text-align:center;">${textoBase}</p>
                    ${bloque}
                    <button onclick="this.closest('[data-modal]').remove()" style="width:100%;margin-top:16px;padding:14px;background:#1e3a8a;color:white;border:none;border-radius:10px;font-weight:bold;font-size:16px;cursor:pointer;">ENTENDIDO</button>
                </div>
            </div>`);
    } catch (e) {
        console.error("Resumen de venta en cuarentena:", e);
        alert("⏳ VENTA EN CUARENTENA\n\n" + textoBase);
    }
}

// INTERCEPTOR MAKER-CHECKER: Pone la venta en cuarentena y emite ticket provisional
function procesarVentaFinal(metodoPago, totalContado, enganche, saldoAFinanciar, planElegido,
                            folioVenta, fechaHoy, fechaVentaIso, productosConStock, productosSinStock) {

    if (!totalContado || isNaN(totalContado) || totalContado <= 0) {
        totalContado = carrito.reduce((sum, p) => sum + (p.precioContado || 0) * (p.cantidad || 1), 0);
    }

    const totalMercanciaContado = (carrito || []).reduce((sum, p) => sum + (Number(p.precioContado || p.precio || 0) * Number(p.cantidad || 1)), 0);
    const periodicidadVenta = document.getElementById("selPeriodicidad")?.value || window._estadoPago?.periodicidad || "semanal";
    const pagaresPreview = metodoPago === "credito"
        ? _generarPagaresPreviewVentaCredito({
            folio: folioVenta,
            cliente: clienteSeleccionado,
            fechaBaseIso: fechaVentaIso,
            plan: planElegido,
            periodicidad: periodicidadVenta
        })
        : [];

    // 🏬 Piezas del almacén que se entregan después: se RESERVAN desde el momento de la venta
    // (aunque la venta esté en Bóveda) para que nadie más pueda venderlas. No tocan stock ni kardex.
    (productosSinStock || []).forEach(x => {
        if (x.modoEntrega !== 'almacen_despues' || x.reservaCreada === true) return;
        if (typeof window.crearReservaInventario !== 'function') return;
        const rDif = window.crearReservaInventario({
            folio: folioVenta,
            clienteNombre: clienteSeleccionado?.nombre || '',
            productoId: x.prod?.id ?? x.item?.productoId ?? x.item?.id,
            nombreProducto: x.item?.nombre || x.prod?.nombre || '',
            color: x.item?.colorElegido || '',
            ubicacion: x.item?.ubicacionElegida || '',
            cantidad: x.item?.cantidad || 1,
            tipo: 'venta'
        });
        if (rDif.ok) x.reservaCreada = true;
        else console.error('No se pudo reservar la pieza de la venta', folioVenta, x.item?.nombre, rDif.mensaje);
    });

    // 🏬 La entrega diferida se ve en "Entregas pendientes" desde la captura. Queda marcada
    // "en revisión de Bóveda" (no se puede entregar) hasta que el admin autorice la venta;
    // si la rechazan, esta entrega se cancela junto con la reserva.
    const _difListos = (productosSinStock || []).filter(x => x.modoEntrega === 'almacen_despues' && x.reservaCreada === true && x.entregaCreada !== true);
    if (_difListos.length > 0) {
        const _salidasProv = StorageService.get("salidasPendientesVenta", []);
        _salidasProv.push({
            id: Date.now() + Math.floor(Math.random() * 1000),
            folioVenta,
            fecha: fechaHoy,
            fechaIso: fechaVentaIso,
            clienteId: clienteSeleccionado?.id,
            clienteNombre: clienteSeleccionado?.nombre || '',
            clienteDireccion: clienteSeleccionado?.direccion || '',
            clienteTelefono: clienteSeleccionado?.telefono || '',
            metodoPago,
            items: _difListos.map(x => {
                const col = x.item?.colorElegido || '';
                return {
                    id: Date.now() + Math.random(),
                    folioVenta,
                    productoId: x.prod.id,
                    nombre: col ? `${x.prod.nombre} (Color: ${col})` : x.prod.nombre,
                    cantidad: x.item?.cantidad || 1,
                    colorElegido: col,
                    ubicacionElegida: x.item?.ubicacionElegida || '',
                    origenAlmacen: true,
                    motivo: x.motivo || 'Reservada en almacén — entrega posterior'
                };
            }),
            estatus: "Pendiente",
            enRevisionBoveda: true
        });
        StorageService.set("salidasPendientesVenta", _salidasProv);
        _difListos.forEach(x => { x.entregaCreada = true; });
    }

    let articulosEntregaOperativa = [];
    if (productosConStock && productosConStock.length > 0 && metodoPago !== "apartado") {
        articulosEntregaOperativa = _aplicarSalidaInventarioOperativa(folioVenta, productosConStock);
    }

    // 1. Armar los datos para el Ticket Provisional
    const datosVenta = {
        folio: folioVenta,
        fecha: fechaHoy,
        fechaIso: fechaVentaIso,
        cliente: clienteSeleccionado,
        metodo: metodoPago,
        total: totalContado,
        totalMercancia: totalMercanciaContado || totalContado,
        enganche: enganche,
        saldoPendiente: metodoPago === "credito" ? planElegido.total : (metodoPago === "apartado" ? saldoAFinanciar : 0),
        plan: planElegido,
        pagaresPreview,
        articulos: (carrito || []).map(_ventaArticuloPlano),
        tipoComprobante: "Ticket Provisional (Requiere Autorización)",
        periodicidad: periodicidadVenta,
        apartadoFechaCompromiso: window._estadoPago?.apartadoFechaCompromiso || null,
        apartadoCondiciones: window._estadoPago?.apartadoCondiciones || null,
        vendedorSeleccionado: window._vendedorSeleccionado || null,
        vendedor: window._vendedorSeleccionado?.nombre || null,
        vendedorId: window._vendedorSeleccionado?.id || null,
        vendedorNombre: window._vendedorSeleccionado?.nombre || null,
        acreedor: "Roberto Escobedo Vega",
        lugar: "Santiago Cuaula, Tlaxcala",
        tasaMorosidad: 2,
        // 🛡️ Se guarda la cuenta destino elegida al capturar, para que la
        // autorización en la Bóveda (potencialmente en otro dispositivo/momento)
        // use la cuenta real de esta venta y no la variable global _estadoPago,
        // que para ese momento puede reflejar la venta de otra persona.
        cuentaReceptora: window._estadoPago?.cuentaReceptora || null,
        etiquetaCuenta: window._estadoPago?.etiquetaCuenta || null,
        // 🎟️ Cupón de saldo a favor aplicado en la captura (si lo hay). Se
        // CONSUME hasta que la venta se ejecuta de verdad (ejecutarVentaAutorizadaReal),
        // no aquí, para no gastar el cupón de una venta que termine cancelada.
        cuponAplicado: window._estadoPago?.cuponAplicado || null,
        // 🔒 Precio negociado (solo admin y solo crédito): se arrastra por la Bóveda hasta crear la cuenta.
        condicionNegociada: (metodoPago === "credito" && _esAdmin() && window._estadoPago?.condicionNegociada
            && (window._estadoPago.condicionNegociada.sinCupon || window._estadoPago.condicionNegociada.precioFijo))
            ? { sinCupon: !!window._estadoPago.condicionNegociada.sinCupon, precioFijo: !!window._estadoPago.condicionNegociada.precioFijo }
            : null
    };

    // 2. Empaquetar todo en la Bóveda de Cuarentena
    const cuarentena = {
        idCuarentena: Date.now(),
        fechaCaptura: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : new Date().toLocaleDateString('es-MX'),
        fechaCapturaIso: _ventaFechaAhoraIso(),
        clienteNombre: clienteSeleccionado.nombre,
        totalVenta: totalContado,
        estado: 'Pendiente',
        status: 'Pendiente',
        estatus: 'Pendiente',
        args: [
            metodoPago,
            totalContado,
            enganche,
            saldoAFinanciar,
            planElegido,
            folioVenta,
            fechaHoy,
            fechaVentaIso,
            _envolverListaVentaPendiente(productosConStock),
            _envolverListaVentaPendiente(productosSinStock)
        ],
        datosVenta: datosVenta,
        vendedorSeleccionado: window._vendedorSeleccionado
    };

    // 🛡️ Igual que con abonosPendientes: se agrega con pushAtomo (transacción
    // real contra Firestore, solo APPEND) en vez de bajar el arreglo completo,
    // normalizarlo entero y volver a subirlo — eso arriesgaba pisar la
    // aprobación/rechazo de OTRA venta que otro dispositivo acababa de resolver
    // justo en ese instante.
    StorageService.pushAtomo("ventasPendientes", _normalizarVentaPendienteFirestore(cuarentena));
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'BOVEDA_VENTA_PENDIENTE',
            modulo: 'Ventas',
            entidad: 'venta',
            entidadId: folioVenta,
            detalle: `Venta enviada a la bóveda de autorizaciones`,
            monto: totalContado,
            severidad: 'riesgo',
            datos: {
                clienteId: clienteSeleccionado?.id || null,
                clienteNombre: clienteSeleccionado?.nombre || null,
                metodoPago,
                enganche,
                estatus: 'Pendiente'
            }
        });
    }
    if (typeof window.notificarBovedaAutorizacion === 'function') {
        window.notificarBovedaAutorizacion({
            tipo: 'venta',
            id: `venta-${folioVenta}`,
            titulo: 'Venta pendiente en Boveda',
            cuerpo: `${clienteSeleccionado.nombre || 'Cliente'} - ${typeof dinero === 'function' ? dinero(totalContado) : totalContado}`,
            folio: folioVenta,
            cliente: clienteSeleccionado.nombre,
            total: totalContado
        });
    }

    // 3. Emitir documentos operativos aunque la venta quede en cuarentena.
    // La cuarentena es administrativa; no debe detener caja ni entrega.
    generarTicketMediaHoja(datosVenta);

    // Recibo de enganche/anticipo — se imprime automáticamente cuando la venta
    // es a crédito o apartado y el cliente entregó un enganche mayor a $0.
    if ((datosVenta.metodo === 'credito' || datosVenta.metodo === 'apartado') &&
        Number(datosVenta.enganche || 0) > 0) {
        generarTicketEnganche(
            datosVenta,
            window._estadoPago?.modoEnganche,
            window._estadoPago?.etiquetaCuenta
        );
    }

    if (articulosEntregaOperativa.length > 0 && typeof window.generarValeEntrega === "function") {
        const clienteEntrega = { ...(clienteSeleccionado || {}) };
        window.generarValeEntrega({
            folio: folioVenta,
            fecha: fechaHoy,
            fechaIso: fechaVentaIso,
            metodoPago,
            cliente: clienteEntrega,
            estatusEntrega: productosSinStock && productosSinStock.some(x => x.generarEntregaPendiente !== false) ? "Parcial" : "Total"
        }, articulosEntregaOperativa, {
            origen: "salida_operativa_venta_cuarentena",
            registrar: true,
            estatusEntrega: productosSinStock && productosSinStock.some(x => x.generarEntregaPendiente !== false) ? "Parcial" : "Total",
            observaciones: "Documento operativo emitido al ejecutar la venta. Su registro administrativo queda sujeto a autorización."
        });
    }

    // 4. Limpiar interfaz (sin afectar DB real)
    carrito = [];
    clienteSeleccionado = null;
    plazoSeleccionado = null;
    window._vendedorSeleccionado = null;
    window._ventaSesionPagoActiva = false;
    if (!StorageService.set("carrito", carrito)) console.error("Error limpiando carrito");
    actualizarContadorCarrito();

    document.querySelectorAll('[data-modal]').forEach(m => m.remove());
    document.querySelectorAll('.modal').forEach(m => { m.classList.add('oculto'); m.style.display = 'none'; });

    // 💬 Se le dice al vendedor, de forma enfática, cuánto le toca de comisión por esta
    // venta y cuánto de bono cuando el cliente liquide (vendedores.js, mismas fórmulas
    // que el pago real). Se calcula con el vendedor guardado en la venta, no con el global.
    let proyComision = null;
    try {
        if (typeof window.calcularProyeccionComisionVenta === "function") {
            const _tc = _ventaTotalesParaComision(datosVenta.articulos, totalContado, metodoPago, enganche, planElegido, datosVenta.periodicidad);
            proyComision = window.calcularProyeccionComisionVenta({
                vendedorId: datosVenta.vendedorId, metodoPago, totalContado: _tc.totalContado, enganche,
                plan: (_tc.ajuste > 0.001 && metodoPago === 'credito' && _tc.totalVenta != null)
                    ? { ...planElegido, total: _tc.totalVenta - Number(enganche || 0) } : planElegido,
                articulos: datosVenta.articulos
            });
        }
    } catch (e) { console.error("Proyección de comisión:", e); }
    _mostrarResumenVentaCuarentena(folioVenta, proyComision);
    navA('tienda');
}

// aEJECUTOR REAL: Esta es la función original que escribe a la Base de Datos
window.ejecutarVentaAutorizadaReal = async function(metodoPago, totalContado, enganche, saldoAFinanciar, planElegido,
                            folioVenta, fechaHoy, fechaVentaIso, productosConStock, productosSinStock, datosVentaP) {

    productosConStock = _desenvolverListaVentaPendiente(productosConStock);
    productosSinStock = _desenvolverListaVentaPendiente(productosSinStock);

    const folioNormalizado = String(folioVenta || '').trim();

    // ── CAPA 0: Lista local de folios ya autorizados ───────────────────────
    // Clave con prefijo "_": nunca sube ni baja de Firebase.
    // Sobrevive a cualquier syncAll() con datos viejos de la nube.
    //
    // 🩹 AUTO-SANACIÓN (mismo criterio que en cxc.js y compras.js): esta lista
    // es local al dispositivo y por lo tanto NO se revierte cuando se restaura
    // un backup (que solo toca las colecciones sincronizadas). Si el folio
    // quedó marcado como aprobado aquí pero la venta real NO existe en
    // ventasRegistradas —por ejemplo, tras restaurar un backup anterior a esa
    // autorización—, la marca local quedó obsoleta y bloquearía para siempre
    // la reautorización de una venta pendiente legítima. En ese caso la
    // depuramos y dejamos continuar en vez de bloquear con un falso
    // "ya autorizada".
    const _ventasAprobadas = StorageService.get('_idsAprobadosLocal', []);
    const _claveVenta = `venta-${folioNormalizado}`;
    if (folioNormalizado && _ventasAprobadas.includes(_claveVenta)) {
        const _ventaYaAplicadaReal = StorageService.get('ventasRegistradas', [])
            .some(v => String(v.folio || '').trim() === folioNormalizado);
        if (_ventaYaAplicadaReal) {
            alert(`⚠️ La venta ${folioNormalizado} ya fue autorizada en este dispositivo.\n\nNo se duplicará.`);
            return false;
        }
        console.warn(`[Ventas] _idsAprobadosLocal tenía "${_claveVenta}" marcada como aprobada, pero la venta no está en ventasRegistradas (probablemente por un restore de backup). Se depura la marca local y se permite continuar.`);
        StorageService.set('_idsAprobadosLocal', _ventasAprobadas.filter(id => id !== _claveVenta));
    }
    // ──────────────────────────────────────────────────────────────────────

    const esConversionApartado = !!datosVentaP?.origenApartadoFolio &&
        String(datosVentaP.origenApartadoFolio || '').trim() === folioNormalizado;
    const ventaExistente = StorageService.get('ventasRegistradas', [])
        .find(v => String(v.folio || '').trim() === folioNormalizado);
    const ventaExistenteEsApartadoOrigen = ventaExistente &&
        esConversionApartado &&
        String(ventaExistente.metodoPago || '').toLowerCase() === 'apartado';
    if (ventaExistente && !ventaExistenteEsApartadoOrigen) {
        alert(`La venta ${folioNormalizado} ya existe en registros. No se volvera a procesar para evitar duplicar caja, cartera o inventario.`);
        return false;
    }
    const canceladaAntes = StorageService.get("historialCancelaciones", [])
        .some(h => h.tipo === 'venta' && String(h.folio || '').trim() === folioNormalizado);
    if (canceladaAntes) {
        alert(`La venta ${folioNormalizado} ya fue cancelada. No puede autorizarse desde la boveda.`);
        return false;
    }

    let requisicionesCompra = StorageService.get("requisicionesCompra", []);
    let movimientosCaja = StorageService.get("movimientosCaja", []);
    let cuentasPorCobrar = StorageService.get("cuentasPorCobrar", []);
    let salidasPendientesVenta = StorageService.get("salidasPendientesVenta", []);
    let pagaresSistema = StorageService.get("pagaresSistema", []);
    let entregasPendientes = [];
    let entregadosAhora = [];
    let productosActuales = StorageService.get("productos", []);
    let inventarioVentaActualizado = false;

    // PASO 1: ACTUALIZAR STOCK 
    // 🛡️ Condición de carrera multi-caja: antes esto era un simple
    // "leer stock local -> validar -> restar -> guardar" sin ningún tipo de
    // lock. Con Firebase sincronizando entre dispositivos y un debounce de
    // 1.5s antes de subir cada cambio, dos ventas del mismo artículo en dos
    // cajas podían pasar la validación local en ambas y sobrevender (el
    // stock quedaba negativo y otros puntos del sistema lo clampeaban a 0,
    // escondiendo el problema en vez de mostrarlo).
    //
    // Ahora el descuento pasa por decrementarStockVentaAtomico() (storage2.js),
    // que -cuando hay Firebase activo- valida y descuenta dentro de una
    // transacción de Firestore contra el documento real del servidor, no
    // contra la copia local. Si esta venta pierde la carrera contra otra
    // caja, se trata como si nunca hubiera habido stock disponible: se
    // manda a entrega pendiente / requisición de compra en vez de vender
    // lo que ya no existe.
    for (const x of productosConStock) {
        if (x.salidaOperativaAplicada || x.item?.salidaOperativaAplicada) continue;
        const cantRequerida = x.item.cantidad || 1;
        const prodPersistente = productosActuales.find(p => String(p.id) === String(x.prod?.id || x.item?.id || x.item?.productoId));
        const prodVenta = prodPersistente || x.prod;
        if (!prodVenta) continue;
        const colorElegido = x.item.colorElegido || '';
        const ubicacionElegida = x.item.ubicacionElegida || '';

        const validacionOrigen = _validarOrigenEntregaVenta(prodVenta, x.item, { color: colorElegido, ubicacion: ubicacionElegida });
        if (!validacionOrigen.ok) continue;

        const resultadoStock = await StorageService.decrementarStockVentaAtomico({
            productoId: prodVenta.id,
            cantidad: cantRequerida,
            color: colorElegido,
            ubicacion: ubicacionElegida
        });

        if (!resultadoStock.ok) {
            console.warn(`Venta ${folioVenta}: se perdio la carrera de stock para "${prodVenta.nombre}" (${resultadoStock.motivo}). Se pasa a pendiente en vez de sobrevender.`, resultadoStock);
            if (window.AuditService?.log) {
                window.AuditService.log({
                    accion: 'Venta pierde carrera de stock multi-caja',
                    modulo: 'Ventas',
                    entidad: prodVenta.nombre,
                    entidadId: prodVenta.id,
                    detalle: `Folio ${folioVenta}: se intento vender ${cantRequerida} de "${prodVenta.nombre}" pero el stock ya no alcanzaba al momento de autorizar (motivo: ${resultadoStock.motivo}). Se genero entrega pendiente / requisicion en su lugar.`,
                    severidad: 'advertencia',
                    datos: { folioVenta, productoId: prodVenta.id, cantidad: cantRequerida, resultadoStock }
                });
            }
            productosSinStock.push({
                item: x.item,
                prod: prodVenta,
                requiereCompra: true,
                generarEntregaPendiente: metodoPago !== 'apartado',
                motivo: 'Otra caja vendio esta pieza antes de que se autorizara esta venta'
            });
            continue;
        }

        prodVenta.stock = resultadoStock.stockRestante;
        if (prodPersistente) {
            x.prod = prodPersistente;
            inventarioVentaActualizado = true;
        }
        const concepto = colorElegido ? `Venta - ${folioVenta} (${colorElegido} - ${ubicacionElegida || 'General'})` : `Venta - ${folioVenta}`;
        if (typeof registrarMovimiento === 'function') registrarMovimiento(prodVenta.id, concepto, cantRequerida, "salida", { folioVenta });
        entregadosAhora.push({
            productoId: prodVenta.id,
            nombre: prodVenta.nombre,
            colorElegido,
            ubicacionElegida,
            cantidad: cantRequerida
        });
    }

    if (inventarioVentaActualizado) {
        // El descuento real ya se aplicó y persistió de forma atómica dentro
        // de decrementarStockVentaAtomico(); este StorageService.set() solo
        // sincroniza la copia en memoria (`productos`) usada por el resto de
        // la pantalla, no vuelve a escribir el stock desde cero.
        StorageService.set("productos", productosActuales);
        productos = productosActuales;
        window.productos = productosActuales;
    }

    // PASO 2: CREAR ENTREGAS PENDIENTES Y REQUISICIONES
    // Las entregas diferidas (almacén) ya existen desde la captura: aquí solo se les quita la
    // marca "en revisión de Bóveda" para que ya se puedan entregar.
    const hayProvisionales = salidasPendientesVenta.some(sp => sp.folioVenta === folioVenta && sp.enRevisionBoveda === true);
    if (hayProvisionales) {
        salidasPendientesVenta = salidasPendientesVenta.map(sp =>
            (sp.folioVenta === folioVenta && sp.enRevisionBoveda === true) ? { ...sp, enRevisionBoveda: false } : sp);
        StorageService.set("salidasPendientesVenta", salidasPendientesVenta);
    }
    productosSinStock.forEach(x => {
        const cantidadSolicitada = x.item.cantidad || 1;
        const colorElegido = x.item.colorElegido || '';
        const nombreConColor = colorElegido ? `${x.prod.nombre} (Color: ${colorElegido})` : x.prod.nombre;

        const esAlmacenDespues = x.modoEntrega === 'almacen_despues';
        if (esAlmacenDespues && typeof window.obtenerReservasActivasPorFolio === 'function' && typeof window.crearReservaInventario === 'function') {
            // Respaldo: si por algo la reserva no existe (p. ej. se liberó a mano), se recrea.
            const yaReservada = window.obtenerReservasActivasPorFolio(folioVenta)
                .some(r => String(r.productoId) === String(x.prod.id));
            if (!yaReservada) {
                window.crearReservaInventario({
                    folio: folioVenta,
                    clienteNombre: datosVentaP?.cliente?.nombre || '',
                    productoId: x.prod.id,
                    nombreProducto: x.prod.nombre || '',
                    color: colorElegido,
                    ubicacion: x.item?.ubicacionElegida || '',
                    cantidad: cantidadSolicitada,
                    tipo: 'venta'
                });
            }
        }

        const yaTieneEntrega = esAlmacenDespues && x.entregaCreada === true && hayProvisionales;
        if (x.generarEntregaPendiente !== false && !yaTieneEntrega) {
            entregasPendientes.push({
                id: Date.now() + Math.random(),
                folioVenta,
                productoId: x.prod.id,
                nombre: nombreConColor,
                cantidad: cantidadSolicitada,
                colorElegido,
                ubicacionElegida: esAlmacenDespues ? (x.item?.ubicacionElegida || '') : '',
                // true = pieza del almacén ya reservada; false = sobre pedido / sin stock
                origenAlmacen: esAlmacenDespues,
                motivo: x.motivo || "Entrega pendiente"
            });
        }

        if (x.requiereCompra !== false) {
            requisicionesCompra.push({ id: Date.now() + Math.random(), fecha: fechaHoy, producto: nombreConColor, folioVenta, cantidad: cantidadSolicitada, motivo: "Venta sin stock disponible", estatus: "Pendiente" });
        }
    });

    // PASO 3: REGISTRAR MOVIMIENTOS DE CAJA
    let montoIngresoHoy = (metodoPago === "contado" || metodoPago === "transferencia") ? totalContado : enganche;
    if (datosVentaP.engancheYaRegistrado) montoIngresoHoy = 0;
    let tituloConcepto = (metodoPago === "contado" || metodoPago === "transferencia") ? "Venta" : "Enganche";

    // 🎟️ Cupón de saldo a favor: reduce lo que realmente entra en
    // efectivo/banco, PERO el enganche/total pactado con el cliente (lo que
    // ve en su ticket, lo que financia el crédito o queda pendiente en el
    // apartado) NO cambia -- solo cambia de dónde sale el dinero.
    // 🛡️ Si el monto SELECCIONADO del cupón excede lo que se debe cobrar hoy
    // (el vendedor ya fue advertido y confirmó en la pantalla de captura),
    // se descuenta el cupón COMPLETO de todos modos -- el excedente se
    // pierde, no se preserva para otra compra.
    let montoCuponAplicadoVenta = 0;
    let etiquetaCuponVenta = '';
    let montoCuponExcedentePerdido = 0;
    if (datosVentaP.cuponAplicado && datosVentaP.cuponAplicado.id && Number(datosVentaP.cuponAplicado.monto) > 0.01) {
        const montoSeleccionado = Number(datosVentaP.cuponAplicado.monto);
        const montoUsadoEnVenta = Math.min(montoSeleccionado, montoIngresoHoy);
        const excedente = Math.max(0, montoSeleccionado - montoIngresoHoy);
        if (typeof window._cxcAplicarCupon === 'function') {
            const resultadoCupon = await window._cxcAplicarCupon(datosVentaP.cuponAplicado.id, montoSeleccionado, {
                folioDestino: folioVenta,
                tipoVentaDestino: metodoPago,
                nota: `Aplicado a la venta ${folioVenta}${excedente > 0.01 ? ` -- incluye ${dinero(excedente)} de excedente PERDIDO por superar el valor de la venta` : ''}`
            });
            if (resultadoCupon?.ok) {
                montoCuponAplicadoVenta = montoUsadoEnVenta;
                montoCuponExcedentePerdido = excedente;
                etiquetaCuponVenta = resultadoCupon.codigo || '';
                montoIngresoHoy = Math.max(0, montoIngresoHoy - montoCuponAplicadoVenta);
                if (montoCuponExcedentePerdido > 0.01 && typeof notificarBovedaAutorizacion === 'function') {
                    notificarBovedaAutorizacion({
                        tipo: 'cuponExcedentePerdido',
                        titulo: '🎟️ Excedente de cupón perdido',
                        cuerpo: `Folio ${folioVenta} (${datosVentaP.cliente?.nombre || ''}): el cupón ${etiquetaCuponVenta} valía más que la venta. Se perdieron ${dinero(montoCuponExcedentePerdido)}.`
                    }).catch(() => {});
                }
            } else {
                alert(`⚠️ No se pudo aplicar el cupón (${resultadoCupon?.motivo || 'motivo desconocido'}). La venta continúa cobrando el monto completo.`);
            }
        }
    }

    if (montoIngresoHoy > 0) {
        const cuentaDefaultIngreso = _ventaCuentaEfectivoDefault();
        // 🛡️ Prioridad: cuenta guardada en ESTA venta (elegida al capturar, o
        // corregida por el admin en la Bóveda) > variable global _estadoPago
        // (solo aplica cuando se vende de corrido, sin pasar por cuarentena) >
        // cuenta por defecto del sistema.
        const cuentaId = datosVentaP.cuentaReceptora || window._estadoPago?.cuentaReceptora || cuentaDefaultIngreso.cuentaId;
        const etiqueta = datosVentaP.etiquetaCuenta || window._estadoPago?.etiquetaCuenta || cuentaDefaultIngreso.etiqueta;

        if (typeof window._ingresarCuenta === 'function') {
            // 🛡️ A este punto PASO 1 (stock) y PASO 2 (entregas/requisiciones) ya se
            // aplicaron, así que abortar aquí dejaría la venta en un estado peor
            // (inventario descontado sin folio, sin caja y sin CxC/apartado). Igual
            // que en compras.js con las compras de contado: si el ingreso a caja
            // falla, la venta se registra de todas formas y se avisa con claridad
            // para que se corrija el ingreso manualmente en Finanzas.
            const _ventaIngresoOk = window._ingresarCuenta({ monto: montoIngresoHoy, cuentaId: cuentaId, etiqueta: etiqueta, concepto: `${tituloConcepto} ${metodoPago} - ${datosVentaP.cliente.nombre} (Folio: ${folioVenta})${montoCuponAplicadoVenta > 0 ? ` [cupón ${etiquetaCuponVenta} aplicó ${dinero(montoCuponAplicadoVenta)}]` : ''}`, referencia: `VENTA-${folioVenta}`, fecha: fechaVentaIso });
            if (!_ventaIngresoOk) {
                alert(`⚠️ La venta ${folioVenta} SÍ se registrará (mercancía y entregas ya se aplicaron), pero NO se pudo ingresar ${dinero(montoIngresoHoy)} a "${etiqueta || cuentaId}" porque esa cuenta no existe.\n\nRegistra el ingreso manualmente en Finanzas para que caja cuadre.`);
            }
        } else {
            movimientosCaja.push({ id: Date.now(), folio: folioVenta, fecha: fechaVentaIso, tipo: "ingreso", monto: montoIngresoHoy, concepto: `${tituloConcepto} ${metodoPago} - ${datosVentaP.cliente.nombre}`, referencia: `VENTA-${folioVenta}`, cuenta: cuentaId, etiquetaCuenta: etiqueta });
            StorageService.set("movimientosCaja", movimientosCaja);
        }
    }

    // PASO 4: CREAR CUENTAS POR COBRAR O APARTADOS
    if (metodoPago === "credito") {
        const totalMercanciaCredito = Number(datosVentaP.totalMercancia || totalContado || 0);
        const capitalCredito = Math.max(0, totalMercanciaCredito - Number(enganche || 0));
        planElegido = _normalizarPlanCreditoVenta(planElegido, capitalCredito, datosVentaP.periodicidad || "semanal", window._estadoPago?.planIndex || 0);
        if (!planElegido) {
            alert(`No se pudo autorizar la venta ${folioVenta}: el plan de credito no tiene pagos validos. Revisa la configuracion de credito antes de intentarlo de nuevo.`);
            return false;
        }
        let diasIntervalo = datosVentaP.periodicidad === "quincenal" ? 14 : datosVentaP.periodicidad === "mensual" ? 30 : 7;
        let fechaPago = new Date(fechaVentaIso);
        const totalPagos = Math.max(1, Number(planElegido.pagos || Math.round(planElegido.semanas / (diasIntervalo / 7))) || 1);
        const totalCreditoPlan = Math.max(0, Number(planElegido.total || 0));
        const abonoBasePlan = Math.max(0, Number(planElegido.abono || 0));
        const pagaresNuevos = [];
        let acumuladoPagares = 0;

        for (let i = 1; i <= totalPagos; i++) {
            fechaPago.setDate(fechaPago.getDate() + diasIntervalo);
            const montoPagare = i === totalPagos
                ? Math.max(0, Number((totalCreditoPlan - acumuladoPagares).toFixed(2)))
                : Number(abonoBasePlan.toFixed(2));
            acumuladoPagares = Number((acumuladoPagares + montoPagare).toFixed(2));
            pagaresNuevos.push({ id: Date.now() + i, folio: folioVenta, numeroPagere: `${folioVenta}-${i}/${totalPagos}`, clienteNombre: datosVentaP.cliente.nombre, clienteId: datosVentaP.cliente.id, fechaEmision: fechaVentaIso, fechaVencimiento: fechaPago.getTime(), monto: montoPagare, estado: "Pendiente", diasAtrasoActual: 0 });
        }

        const saldoCreditoPagares = Number(pagaresNuevos.reduce((sum, p) => sum + Number(p.monto || 0), 0).toFixed(2));
        const planCreditoFinal = { ...planElegido, total: saldoCreditoPagares, pagos: totalPagos };
        let saldosPorMes = CalculatorService.calcularCreditoConPeriodicidad ? CalculatorService.calcularCreditoConPeriodicidad((totalMercanciaCredito - enganche), datosVentaP.periodicidad).map(p => ({ meses: p.meses, total: p.total })) : [];
        const observacionCarteraInicial = String(datosVentaP.observacionCartera || window._estadoPago?.observacionCartera || "").trim();
        // 🔒 Precio negociado "sin precio menor": en la escalera guardada de la cuenta, los plazos hasta el negociado
        // valen lo mismo que el negociado (nunca un importe menor).
        if (datosVentaP.condicionNegociada?.precioFijo && Array.isArray(saldosPorMes)) {
            saldosPorMes = saldosPorMes.map(x => Number(x.meses) <= Number(planElegido.meses) ? { ...x, total: Number(planCreditoFinal.total) } : x);
        }
        // 🔒 Precio negociado: se guarda junto con el plazo en el que se negoció (la marca solo rige en ese plazo).
        const _cnv = datosVentaP.condicionNegociada;
        const condNegociada = (_cnv && (_cnv.sinCupon || _cnv.precioFijo))
            ? { sinCupon: !!_cnv.sinCupon, precioFijo: !!_cnv.precioFijo, meses: Number(planElegido.meses || 0), fecha: fechaVentaIso, autorizadoPor: window.usuarioActivo?.nombre || window._usuarioActual?.nombre || "" }
            : null;
        cuentasPorCobrar.push({ folio: folioVenta, nombre: datosVentaP.cliente.nombre, clienteId: datosVentaP.cliente.id, direccion: datosVentaP.cliente.direccion || "", telefono: datosVentaP.cliente.telefono || "", fechaVenta: fechaVentaIso, totalContadoOriginal: totalMercanciaCredito, engancheRecibido: enganche, saldoActual: saldoCreditoPagares, saldoOriginal: saldoCreditoPagares, metodo: metodoPago, plan: planCreditoFinal, estado: "Pendiente", abonos: [], articulos: datosVentaP.articulos, totalMercancia: totalMercanciaCredito, periodicidad: datosVentaP.periodicidad, vendedorId: window._vendedorSeleccionado?.id || null, vendedorNombre: window._vendedorSeleccionado?.nombre || null, saldosPorMes, ...(condNegociada ? { condicionNegociada: condNegociada } : {}), origenApartadoFolio: datosVentaP.origenApartadoFolio || null, engancheOrigenApartado: datosVentaP.origenApartadoFolio ? enganche : 0, observacionCartera: observacionCarteraInicial, observacionCarteraFecha: observacionCarteraInicial ? fechaVentaIso : null, observacionCarteraUsuario: observacionCarteraInicial ? (window.usuarioActivo?.nombre || window._usuarioActual?.nombre || "") : "" });
        if (observacionCarteraInicial && typeof window.CxcNotas?.agregarComentario === "function") {
            window.CxcNotas.agregarComentario(folioVenta, `Observación registrada al crear la venta a crédito: ${observacionCarteraInicial}`, { clienteId: datosVentaP.cliente.id });
        }
        pagaresSistema.push(...pagaresNuevos);
        // 🛡️ setInmediato en vez de set(): la cuenta y los pagarés de una
        // venta a crédito son justo el caso que puede perderse si el
        // dispositivo se cierra/pierde conexión dentro de los 1.5s de
        // debounce normales (ver auditoría de Firebase) -- aquí sí esperamos
        // la confirmación real de Firestore antes de seguir. Si falla, la
        // venta ya se registró localmente (mercancía y caja ya se aplicaron,
        // igual que el resto de este flujo), así que solo se avisa para que
        // se revise manualmente en vez de abortar a medio camino.
        const _cxcGuardadoOk = await StorageService.setInmediato("cuentasPorCobrar", cuentasPorCobrar);
        const _pagaresGuardadoOk = await StorageService.setInmediato("pagaresSistema", pagaresSistema);
        if (_cxcGuardadoOk?.subioANube === false || _pagaresGuardadoOk?.subioANube === false) {
            console.warn(`⚠️ Venta ${folioVenta}: la cuenta y/o los pagarés no confirmaron subida a Firebase de inmediato (quedan en local para sincronizar después).`, { _cxcGuardadoOk, _pagaresGuardadoOk });
        }
        // 🏁 Reserva del bono por cuenta saldada (vendedores.js): % del interés pactado,
        // aparte de la comisión de venta. Nunca debe estorbar la venta.
        if (typeof window.registrarReservaBonoSaldada === "function") {
            window.registrarReservaBonoSaldada(cuentasPorCobrar.find(c => c.folio === folioVenta));
        }

    } else if (metodoPago === "apartado") {
        // 🛡️ Se centraliza en registrarApartado() (apartados.js) en vez de
        // construir el registro aquí en línea. Antes había dos esquemas
        // paralelos para crear un apartado y solo este (el inline) era el
        // que realmente se ejecutaba; registrarApartado() estaba muerta.
        // Unificar en una sola función evita que ambos esquemas diverjan
        // otra vez sin que nadie lo note.
        window.registrarApartado({
            folio: folioVenta,
            clienteId: datosVentaP.cliente.id,
            clienteNombre: datosVentaP.cliente.nombre,
            fechaApartado: fechaVentaIso,
            fechaCompromiso: datosVentaP.apartadoFechaCompromiso || window._estadoPago?.apartadoFechaCompromiso || null,
            condiciones: datosVentaP.apartadoCondiciones || window._estadoPago?.apartadoCondiciones || _condicionesApartadoDefault(),
            importeApartado: totalContado,
            saldoPendiente: saldoAFinanciar,
            enganche: enganche,
            articulos: datosVentaP.articulos,
            vendedorId: window._vendedorSeleccionado?.id || null,
            vendedorNombre: window._vendedorSeleccionado?.nombre || null
        });

        // 🔒 Reservar el stock de cada artículo del apartado para que no se
        // pueda vender a alguien más mientras el cliente lo está liquidando.
        // No descontamos stock real: el apartado sigue físicamente en la
        // tienda hasta que se entrega (ver entregarMercanciaApartado en
        // apartados.js). Solo bloqueamos su disponibilidad para nuevas ventas.
        //
        // 🩹 Antes se reservaba SIEMPRE contra el literal "STOCK GENERAL" en
        // cuanto art.ubicacionElegida venía vacío. Si el producto en realidad
        // vivía todo en una bodega/variante específica (Stock General sin
        // asignar = 0), la reserva no bloqueaba nada real: alguien más podía
        // vender esa misma pieza desde su ubicación física, y al liquidar el
        // apartado la entrega fallaba ("stock insuficiente en STOCK GENERAL")
        // aunque la pieza SÍ existiera en la tienda. Ahora: si el vendedor ya
        // resolvió la ubicación (única existencia, o eligió entre varias),
        // se usa esa. Si no llegó resuelta por algún motivo, se recalcula
        // aquí mismo con la misma regla (autoasignar si hay una sola
        // ubicación con existencia); si de verdad no hay stock en ningún
        // lado, NO se crea una reserva falsa — queda igual que cualquier
        // producto sin existencia (requerimiento de inventario) y
        // entregarMercanciaApartado avisará que falta reserva al liquidar.
        if (typeof window.crearReservaInventario === 'function') {
            (datosVentaP.articulos || []).forEach(art => {
                let ubicacionResuelta = art.ubicacionElegida || '';
                if (!ubicacionResuelta) {
                    const prodArt = productos.find(p => String(p.id) === String(art.productoId ?? art.id));
                    const opcionesArt = _ubicacionesSalidaVentaDetalle(prodArt, art.colorElegido || '');
                    if (opcionesArt.length === 1) {
                        ubicacionResuelta = opcionesArt[0].ubicacion;
                    } else if (opcionesArt.length === 0) {
                        console.warn(`Apartado ${folioVenta}: "${art.nombre}" no tiene existencia en ninguna ubicación — no se creó reserva de inventario. Requiere compra antes de poder entregarse.`);
                        return;
                    } else {
                        console.warn(`Apartado ${folioVenta}: "${art.nombre}" tiene existencia en ${opcionesArt.length} ubicaciones y no llegó una decisión del vendedor — se reserva de la sugerida (${opcionesArt[0].ubicacion}). Revisa este apartado.`);
                        ubicacionResuelta = opcionesArt[0].ubicacion;
                    }
                }
                const r = window.crearReservaInventario({
                    folio: folioVenta,
                    clienteNombre: datosVentaP.cliente?.nombre || '',
                    productoId: art.productoId ?? art.id,
                    nombreProducto: art.nombre || '',
                    color: art.colorElegido || '',
                    ubicacion: ubicacionResuelta,
                    cantidad: art.cantidad || 1
                });
                if (!r.ok) console.error('No se pudo reservar inventario del apartado', folioVenta, art, r.mensaje);
            });
        }
    }

    if (metodoPago === "credito" && datosVentaP.origenApartadoFolio) {
        const apartadosBD = StorageService.get("apartados", []);
        const idxApartado = apartadosBD.findIndex(a => a.folio === datosVentaP.origenApartadoFolio);
        if (idxApartado !== -1) {
            apartadosBD[idxApartado] = {
                ...apartadosBD[idxApartado],
                estado: "Migrado a Crédito",
                folioCredito: folioVenta,
                fechaConversionCredito: fechaVentaIso,
                saldoPendiente: 0
            };
            StorageService.set("apartados", apartadosBD);
        }
    }

    StorageService.set("productos", productos);
    StorageService.set("requisicionesCompra", requisicionesCompra);

    if (entregasPendientes.length > 0) {
        salidasPendientesVenta.push({
            id: Date.now(),
            folioVenta,
            fecha: fechaHoy,
            fechaIso: fechaVentaIso,
            clienteId: datosVentaP.cliente.id,
            clienteNombre: datosVentaP.cliente.nombre,
            clienteDireccion: datosVentaP.cliente.direccion || "",
            clienteTelefono: datosVentaP.cliente.telefono || "",
            metodoPago,
            items: entregasPendientes,
            estatus: "Pendiente"
        });
        StorageService.set("salidasPendientesVenta", salidasPendientesVenta);
    }

    const ventasRegistradas = StorageService.get('ventasRegistradas', []);
    const registroVentaAutorizada = {
        folio: folioVenta,
        fechaVenta: fechaVentaIso,
        fecha: fechaHoy,
        clienteId: datosVentaP.cliente.id,
        clienteNombre: datosVentaP.cliente.nombre,
        cliente: datosVentaP.cliente,
        total: totalContado,
        totalMercancia: datosVentaP.totalMercancia || totalContado,
        enganche: enganche,
        cuentaReceptora: datosVentaP.cuentaReceptora || window._estadoPago?.cuentaReceptora || null,
        etiquetaCuenta: datosVentaP.etiquetaCuenta || window._estadoPago?.etiquetaCuenta || null,
        montoIngresoInicial: montoIngresoHoy,
        saldoAFinanciar: metodoPago === "credito" && planElegido?.total ? planElegido.total : saldoAFinanciar,
        metodoPago: metodoPago,
        plan: planElegido,
        periodicidad: datosVentaP.periodicidad,
        articulos: datosVentaP.articulos,
        apartadoFechaCompromiso: datosVentaP.apartadoFechaCompromiso || null,
        apartadoCondiciones: datosVentaP.apartadoCondiciones || null,
        vendedor: window._vendedorSeleccionado?.nombre || null,
        vendedorId: window._vendedorSeleccionado?.id || null,
        vendedorNombre: window._vendedorSeleccionado?.nombre || null
    };
    const idxVentaApartadoOrigen = ventasRegistradas.findIndex(v =>
        String(v.folio || '').trim() === folioNormalizado &&
        esConversionApartado &&
        String(v.metodoPago || '').toLowerCase() === 'apartado'
    );
    if (idxVentaApartadoOrigen !== -1) {
        ventasRegistradas[idxVentaApartadoOrigen] = {
            ...ventasRegistradas[idxVentaApartadoOrigen],
            ...registroVentaAutorizada,
            folioApartadoOrigen: datosVentaP.origenApartadoFolio,
            estadoAnteriorApartado: "Migrado a Credito",
            fechaConversionCredito: fechaVentaIso
        };
    } else {
        ventasRegistradas.push(registroVentaAutorizada);
    }
    StorageService.set('ventasRegistradas', ventasRegistradas);
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: esConversionApartado ? 'CONVERSION_APARTADO_CREDITO' : 'VENTA_REGISTRADA',
            modulo: 'Ventas',
            entidad: 'venta',
            entidadId: folioVenta,
            detalle: `${metodoPago} - ${datosVentaP.cliente?.nombre || 'Cliente'}`,
            monto: totalContado,
            severidad: metodoPago === 'credito' || metodoPago === 'apartado' ? 'riesgo' : 'info',
            datos: {
                clienteId: datosVentaP.cliente?.id || null,
                clienteNombre: datosVentaP.cliente?.nombre || null,
                metodoPago,
                enganche,
                montoIngresoHoy,
                vendedorId: window._vendedorSeleccionado?.id || null,
                vendedorNombre: window._vendedorSeleccionado?.nombre || null
            }
        });
    }

    if (typeof window.registrarComisionVenta === "function" && window._vendedorSeleccionado?.id) {
        window._ultimaVentaMetodo = metodoPago;
        // "totalVenta" = lo que realmente se cobra (incluye intereses de crédito);
        // "totalContado" = precio base sin intereses; los artículos se usan para
        // calcular el costo de mercancía cuando la base de comisión es "utilidad".
        const totalVentaReal = metodoPago === "credito"
            ? Number(enganche || 0) + Number(registroVentaAutorizada.saldoAFinanciar || 0)
            : totalContado;
        // 💼 La comisión NO baja si el admin negoció un precio menor (ver _ventaTotalesParaComision).
        const _tcCom = _ventaTotalesParaComision(datosVentaP.articulos, totalContado, metodoPago, enganche, planElegido, datosVentaP.periodicidad);
        window.registrarComisionVenta(folioVenta, {
            totalContado: _tcCom.totalContado,
            totalVenta: _tcCom.totalVenta != null ? _tcCom.totalVenta : totalVentaReal,
            articulos: datosVentaP.articulos,
            listaProductos: productosActuales,
            clienteNombre: datosVentaP.cliente?.nombre || null,
            clienteId: datosVentaP.cliente?.id || null,
            // 🛡️ CORREGIDO: sin esto, la comisión siempre se fechaba con
            // Date.now() (hoy) aunque la venta se haya registrado con fecha
            // personalizada (campo #inputFechaVenta, "CORRECCIÓN DE FECHA"
            // arriba) -- el Estado de Resultados (finanzas-estados.js) cuenta
            // el ingreso de la venta en el periodo de fechaVenta pero la
            // comisión quedaba en el periodo de hoy: dos periodos distintos
            // para el mismo hecho económico.
            fechaVenta: fechaVentaIso
        }, window._vendedorSeleccionado.id);
    }

    const entregaYaDocumentada = StorageService.get("documentosEntrega", [])
        .some(d => d.folioVenta === folioVenta && d.origen === "salida_operativa_venta_cuarentena");

    if (entregadosAhora.length > 0 && !entregaYaDocumentada && typeof window.generarValeEntrega === 'function') {
        window.generarValeEntrega({
            folio: folioVenta,
            fecha: fechaHoy,
            fechaIso: fechaVentaIso,
            metodoPago,
            cliente: datosVentaP.cliente,
            estatusEntrega: entregasPendientes.length > 0 ? "Parcial" : "Total"
        }, entregadosAhora, {
            origen: "salida_inventario_venta",
            registrar: true,
            estatusEntrega: entregasPendientes.length > 0 ? "Parcial" : "Total"
        });
    }

    // 🛡️ GARANTÍAS: al autorizar la venta se registra la garantía de cada producto
    // NUEVO (12 meses). Los de segunda no llevan garantía de fábrica y los
    // apartados no se registran aquí (la garantía corre desde la entrega/venta
    // real, no desde el apartado). Va en try/catch: un fallo de garantías nunca
    // debe frenar la autorización de la venta. No duplica por folio + producto.
    if (metodoPago !== "apartado" && typeof window.registrarGarantia === 'function') {
        try {
            (datosVentaP.articulos || []).forEach(art => {
                if (art.esSegunda === true) return;
                const idProdGarantia = art.productoId ?? art.id;
                if (idProdGarantia === null || idProdGarantia === undefined) return;
                const yaRegistrada = StorageService.get('garantiasProductos', [])
                    .some(g => String(g.folio) === String(folioVenta) && String(g.productoId) === String(idProdGarantia));
                if (yaRegistrada) return;
                window.registrarGarantia({
                    folio: folioVenta,
                    productoId: idProdGarantia,
                    clienteId: datosVentaP.cliente?.id || null,
                    mesesGarantia: 12,
                    fechaCompra: fechaVentaIso
                });
            });
        } catch (errGarantia) {
            console.warn('[Ventas] No se pudo registrar la garantía de ' + folioVenta + ':', errGarantia);
        }
    }

    if (typeof window.acumularPuntosCliente === "function" && montoIngresoHoy > 0) {
        window.acumularPuntosCliente(datosVentaP.cliente.id, montoIngresoHoy);
    }

    // ── Marcar folio como autorizado en lista local persistente ───────────
    if (folioNormalizado) {
        const listaAprobados = StorageService.get('_idsAprobadosLocal', []);
        if (!listaAprobados.includes(_claveVenta)) {
            listaAprobados.push(_claveVenta);
            StorageService.set('_idsAprobadosLocal', listaAprobados.slice(-2000));
        }
    }
    // ──────────────────────────────────────────────────────────────────────

    return true;
};

function generarLeyendaPagare(datosVenta, totalAPagar, esCompacta = false) {
    const cliente = datosVenta.cliente.nombre || "________________";
    const fecha = datosVenta.fecha;

    // 🎟️ Política de pago anticipado: si el cliente liquida su cuenta
    // dentro del plazo aquí pactado, tiene un beneficio -- en el plan de 1
    // mes se le respeta el precio de contado real (sin el interés de ese
    // plan); en plazos mayores recibe un cupón de saldo a favor. No se
    // fija aquí el porcentaje exacto (se calcula con la política vigente
    // al momento de liquidar, ver Simulador de Tasa y Pronto Pago) para no
    // dejar en el contrato impreso una cifra que pueda quedar desactualizada.
    const _negC = datosVenta.condicionNegociada || null;
    const _mesesC = Number(datosVenta.plan?.meses || 0);
    // 💵 Política (Roberto): dentro del primer mes (30 días) se respeta el precio de contado, sea cual sea el plazo;
    // después del primer mes y dentro del plazo, cupón. El plan de 1 mes nunca da cupón.
    // 🔒 Precio negociado: solo se menciona lo que de verdad aplica; si no aplica nada, no se escribe nada.
    const _hayContadoC = !(_negC && _negC.precioFijo);
    const _hayCuponC = _mesesC > 1 && !(_negC && _negC.sinCupon);
    const _partesC = [];
    if (_hayContadoC) _partesC.push(_mesesC === 1
        ? 'si liquida su cuenta dentro del plazo aquí pactado, se le respeta el precio de contado real de la mercancía (sin el interés de este plan)'
        : 'si liquida su cuenta dentro del primer mes (30 días), se le respeta el precio de contado real de la mercancía (sin intereses)');
    if (_hayCuponC) _partesC.push((_hayContadoC ? 'después del primer mes y dentro del plazo aquí pactado' : 'si liquida su cuenta dentro del plazo aquí pactado')
        + ', recibe un cupón de saldo a favor -- vigente 3 meses, aplicable en su siguiente compra -- calculado conforme a las reglas vigentes al momento de liquidar');
    const clausulaCupon = _partesC.length
        ? ` El cliente podrá acceder a la Política de Pago Anticipado vigente: ${_partesC.join('; ')}.${_hayCuponC ? ' Consulte el detalle y el monto estimado de su cupón en este mismo comprobante.' : ''}`
        : '';

    if (esCompacta) {
        return `PAGARÉ: Yo ${cliente} me obligo a pagar a la orden de Roberto Escobedo Vega la cantidad de ${dinero(totalAPagar)} conforme al calendario de pagos; incumplimiento genera interés moratorio del 2% mensual; firmado  en Santiago Cuaula Tlaxcala el ${fecha}.${clausulaCupon}`;
    }

    return `PAGARÉ: Yo ${cliente} reconozco deber y me obligo incondicionalmente a pagar a la orden de Roberto Escobedo Vega la cantidad de ${dinero(totalAPagar)}, correspondiente al crédito otorgado, misma que cubriré en las fechas y montos establecidos en el calendario de pagos adjunto; en caso de incumplimiento total o parcial, se generarán intereses moratorios del 2% mensual sobre saldos insolutos; este pagaré se suscribe en Santiago Cuaula Tlaxcala con fecha ${fecha}, obligándome a cumplir en el domicilio del acreedor y sometiéndome para su interpretación y cumplimiento a la jurisdicción de los tribunales del domicilio del acreedor, renunciando a cualquier otro fuero que pudiera corresponderme.${clausulaCupon}`;
}


// 🛡️ Pagarés que SÍ forman el calendario vigente de un folio. Excluye los Cancelados
// (p. ej. los que reemplazó una reestructura de plazo), pero conserva los marcados
// "liquidado por ..." (cuenta saldada por política) igual que _cxcRecalcularCuentaPorAbonos.
// Sin este filtro, tras reestructurar el contrato/ticket listaba el calendario viejo
// MÁS el nuevo y sumaba ambos en el gran total.
function _pagaresVigentesDeFolio(pagares, folio) {
    return (pagares || [])
        .filter(p => p && p.folio === folio)
        .filter(p => String(p.estado || '').toLowerCase() !== 'cancelado' || String(p.nota || '').toLowerCase().includes('liquidado por'))
        .sort((a, b) => new Date(a.fechaVencimiento) - new Date(b.fechaVencimiento));
}

// ===== GENERADOR DE TICKET TÉRMICO (80MM) CON CALENDARIO LIMPIO =====
function generarTicketMediaHoja(datosVenta) {
    const folio = datosVenta.folio;
    const fechaActual = datosVenta.fecha;
    const subtotalMercancia = Number(datosVenta.totalMercancia || (datosVenta.articulos || []).reduce((sum, a) => sum + (Number(a.precioContado || a.precio || 0) * Number(a.cantidad || 1)), 0) || datosVenta.total || 0);
    
    // 1. Cálculos de Pagarés y Saldo
    let totalAPagar = 0;
    let tablaPagares = '';
    const pagares = StorageService.get("pagaresSistema", []);
    const pagaresOficiales = _pagaresVigentesDeFolio(pagares, folio);
    let pagaresDelFolio = pagaresOficiales.length > 0 ? pagaresOficiales : (datosVenta.pagaresPreview || []);
    if (datosVenta.metodo === "credito" && pagaresDelFolio.length === 0 && datosVenta.plan) {
        pagaresDelFolio = _generarPagaresPreviewVentaCredito({
            folio,
            cliente: datosVenta.cliente,
            fechaBaseIso: datosVenta.fechaIso,
            plan: datosVenta.plan,
            periodicidad: datosVenta.periodicidad || "semanal"
        });
    }

    if (datosVenta.metodo === "credito") {
        pagaresDelFolio.forEach((pagar, index) => {
            const fechaPago = new Date(pagar.fechaVencimiento);
            const fechaFmt = window.formatearFechaCortaMX(fechaPago);
            totalAPagar += Number(pagar.monto) || 0;
            
            // SOLO NMERO, FECHA Y MONTO
            tablaPagares += `
                <tr>
                    <td align="left" style="padding: 3px 0;">${index + 1}</td>
                    <td align="center" style="padding: 3px 0;">${fechaFmt}</td>
                    <td align="right" style="padding: 3px 0; font-weight: bold;">${dinero(Number(pagar.monto) || 0)}</td>
                </tr>`;
        });
    }

    // 2. Tabla de Productos
    let listaProductos = '';
    datosVenta.articulos.forEach(art => {
        const subtotal = (art.precioContado || 0) * (art.cantidad || 1);
        listaProductos += `
            <div style="margin-bottom: 4px; font-size: 11px;">
                <div style="display:flex; justify-content:space-between;">
                    <span><b>${art.cantidad || 1}x</b> ${art.nombre}${art.esSegunda ? ' <b style="color:#92400e;">(SEGUNDA)</b>' : ''}</span>
                    <b>${dinero(subtotal)}</b>
                </div>
                ${art.colorElegido ? `<small style="display:block; color:#555;">}Color: ${art.colorElegido}</small>` : ''}
                ${art.esSegunda ? `<small style="display:block; color:#92400e;">Producto de segunda — sin garantía de fábrica</small>` : ''}
            </div>`;
    });

    // 3. Política de Liquidación Anticipada (TODOS LOS PLAZOS)
    let planesHTML = '';
    let cuponAvisoHTML = '';
    if (datosVenta.metodo === "credito") {
        let saldoParaPlanes = (datosVenta.articulos || []).reduce(
            (sum, a) => sum + (a.precioContado || 0) * (a.cantidad || 1), 0
        ) - (datosVenta.enganche || 0);
        
        const periodicidad = datosVenta.periodicidad || "semanal";
        const todosLosPlanes = CalculatorService.calcularCreditoConPeriodicidad
            ? CalculatorService.calcularCreditoConPeriodicidad(saldoParaPlanes, periodicidad)
            : CalculatorService.calcularCredito(saldoParaPlanes);

        // 🔒 Precio negociado "sin precio menor": liquidar a un plazo menor cuesta lo mismo que el negociado.
        const _negTabla = datosVenta.condicionNegociada;
        const _mesesNeg = Number(datosVenta.plan?.meses || 0);
        const _totalNeg = Number(datosVenta.plan?.total || 0);
        todosLosPlanes.forEach(p => {
            const totalFila = (_negTabla && _negTabla.precioFijo && _totalNeg > 0 && Number(p.meses) <= _mesesNeg) ? _totalNeg : p.total;
            planesHTML += `
                <div style="display:flex; justify-content:space-between; border-bottom:1px dotted #ccc; padding:4px 0;">
                    <span style="font-size:10px;">${p.meses} Meses ${p.pagos || ''} pagos:</span>
                    <strong style="font-size:11px;">${dinero(totalFila)}</strong>
                </div>`;
        });

        // 🎟️ Aviso del beneficio por pago anticipado, para el plan que
        // realmente compró (no para todos los plazos de arriba). Usa el
        // mismo motor que calcula el cupón real al momento de liquidar
        // (_cxcCuponTopadoParaPlazo, cxc.js) para no duplicar la fórmula --
        // si ese módulo no cargó por cualquier razón, se muestra el texto
        // sin el monto estimado en vez de romper la impresión del ticket.
        const mesesPlanElegido = Number(datosVenta.plan?.meses || 0);
        // 🔒 Precio negociado: el ticket no promete cupón/precio de contado que no aplica.
        const negT = datosVenta.condicionNegociada || null;
        const negPrecioFijoT = !!(negT && negT.precioFijo);
        const negSinCuponT = !!(negT && negT.sinCupon);
        // 💵 Primer mes: precio de contado en cualquier plazo (decisión de Roberto). Si la venta es negociada
        // "sin precio menor", no se menciona; si es "sin cupón", no se menciona el cupón. Sin nada que mencionar, no se imprime nada.
        if (mesesPlanElegido === 1) {
            cuponAvisoHTML = negPrecioFijoT ? '' : `
                <div style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:6px; padding:8px; margin:8px 0; font-size:10px; color:#065f46;">
                    💵 <b>Plan de 1 mes:</b> si liquida su cuenta dentro del plazo pactado, se le respeta el precio de contado real de la mercancía (sin el interés de este plan) -- no genera cupón.
                </div>`;
        } else if (mesesPlanElegido > 1) {
            const avisoContadoT = negPrecioFijoT ? '' : `
                <div style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:6px; padding:8px; margin:8px 0; font-size:10px; color:#065f46;">
                    💵 <b>Primer mes:</b> si liquida su cuenta dentro de los primeros 30 días, se le respeta el precio de contado real de la mercancía (sin intereses).
                </div>`;
            let avisoCuponT = '';
            if (!negSinCuponT) {
                const beneficioEstimado = (typeof window._cxcCuponTopadoParaPlazo === 'function')
                    ? window._cxcCuponTopadoParaPlazo(mesesPlanElegido, saldoParaPlanes, periodicidad, totalAPagar)
                    : 0;
                const pctEstimado = (beneficioEstimado > 0.01 && totalAPagar > 0) ? Math.round((beneficioEstimado / totalAPagar) * 1000) / 10 : null;
                avisoCuponT = `
                <div style="background:#faf5ff; border:1px solid #e9d5ff; border-radius:6px; padding:8px; margin:8px 0; font-size:10px; color:#581c87;">
                    🎟️ <b>Si paga a tiempo, le conviene:</b> si liquida su cuenta ${negPrecioFijoT ? '' : 'después del primer mes y '}antes de que termine su plazo pactado (${mesesPlanElegido} meses), recibe un cupón de saldo a favor${pctEstimado ? ` estimado en ${dinero(beneficioEstimado)} (${pctEstimado}% del total financiado)` : ''}, aplicable en su siguiente compra. Vigente 3 meses -- no reembolsable en efectivo salvo autorización.
                </div>`;
            }
            cuponAvisoHTML = avisoContadoT + avisoCuponT;
        }
    }

    // LEYENDAS LEGALES DINÁMICAS (Como las grandes cadenas)
    let textoLegal = '';
    const tituloTicketBase = datosVenta.metodo === 'apartado' ? 'RECIBO DE APARTADO' : (datosVenta.metodo === 'credito' ? 'CONTRATO DE CRÉDITO' : 'COMPROBANTE DE VENTA');
    const tituloTicket = datosVenta.tipoComprobante || tituloTicketBase;
    const condicionesApartado = datosVenta.apartadoCondiciones || datosVenta.condiciones || _condicionesApartadoDefault();
    const fechaCompromisoApartado = datosVenta.apartadoFechaCompromiso || datosVenta.fechaCompromiso || "";
    const condicionesApartadoHtml = String(condicionesApartado || "")
        .split(/\r?\n/)
        .filter(Boolean)
        .map(c => `<li>${_escapeHtml(c)}</li>`)
        .join("");

    if (datosVenta.metodo === "credito") {
        textoLegal = generarLeyendaPagare(datosVenta, totalAPagar, false);
    } else if (datosVenta.metodo === "apartado") {
        textoLegal = `<b>TÉRMINOS DE APARTADO:</b><br>El cliente ${_escapeHtml(datosVenta.cliente.nombre)} entrega ${dinero(datosVenta.enganche)} como anticipo para apartar la mercancía descrita. El saldo pendiente es ${dinero(datosVenta.saldoPendiente)}${fechaCompromisoApartado ? ` y deberá liquidarse a más tardar el ${_escapeHtml(fechaCompromisoApartado)}` : ""}. La mercancía queda bajo resguardo de Mueblería Mi Pueblito y se entrega únicamente tras liquidación total. El cliente acepta las condiciones impresas en este comprobante.`;
    } else {
        textoLegal = `<b>TÉRMINOS DE VENTA:</b><br>El cliente ${datosVenta.cliente.nombre} recibe la mercancía a su entera satisfacción, liquidada en su totalidad. Toda aclaración o garantía deberá tramitarse en tienda presentando este comprobante original.`;
    }

    // 4. Estructura HTML del Ticket de 80mm
    const ticketHTML = `
    <!DOCTYPE html>
    <html lang="es">
    <head>
    <meta charset="UTF-8">
    <style>
        @page { size: 80mm auto; margin: 0; }
        body { 
            font-family: 'Courier New', Courier, monospace; 
            width: 72mm; margin: 4mm auto; color: #000; background: #fff;
            line-height: 1.2; font-size: 12px;
        }
        .centro { text-align: center; }
        .negrita { font-weight: bold; }
        .separador { border-top: 1px dashed #000; margin: 8px 0; }
        table { width: 100%; border-collapse: collapse; font-size: 11px; }
        .total-box { border: 2px solid #000; padding: 10px; margin: 10px 0; text-align: center; }
        .legal { font-size: 9.5px; text-align: justify; margin: 10px 0; line-height: 1.3; }
        .no-print { background: #eee; padding: 10px; text-align: center; margin-bottom: 10px; }
        @media print { .no-print { display: none; } }
    </style>
    </head>
    <body>
    <div id="ticket-contenido">
        <div class="no-print"><button onclick="window.print()" style="padding:10px 20px; cursor:pointer;">IMPRIMIR TICKET</button></div>

        <div class="centro">
            <img src="img/Logo.svg" style="width:50px; height:50px; object-fit:contain;" onerror="this.style.display='none'">
            <div class="negrita" style="font-size:16px;">MUEBLERIA MI PUEBLITO</div>
            <div style="font-size:10px;">Lo mejor a los mejores precios<br>Santiago Cuaula, Tlaxcala</div>
            <div class="negrita" style="font-size:13px; margin-top:6px; padding:3px; border:1px solid #000;">${tituloTicket}</div>
        </div>

        <div class="separador"></div>

        <div>
            <b>FOLIO: ${folio}</b><br>
            FECHA: ${fechaActual}<br>
            CLIENTE: ${datosVenta.cliente.nombre}<br>
            ${datosVenta.vendedorNombre || datosVenta.vendedor ? `VENDEDOR: ${_escapeHtml(datosVenta.vendedorNombre || datosVenta.vendedor)}<br>` : ''}
            ${datosVenta.cliente.telefono ? 'TEL: ' + datosVenta.cliente.telefono : ''}
        </div>

        <div class="separador"></div>
        <div class="centro negrita" style="font-size:10px;">DETALLE DE MERCANCÍA</div>
        <div style="margin-top:5px;">${listaProductos}</div>

        <div class="separador"></div>

        <div style="display:flex; justify-content:space-between;">
            <span>Subtotal Mercancía:</span>
            <span>${dinero(subtotalMercancia)}</span>
        </div>
        <div style="display:flex; justify-content:space-between;">
            <span>Anticipo / Enganche:</span>
            <span>${dinero(datosVenta.enganche || 0)}</span>
        </div>
        ${datosVenta.metodo === 'apartado' && fechaCompromisoApartado ? `
        <div style="display:flex; justify-content:space-between;">
            <span>Fecha límite:</span>
            <span>${_escapeHtml(fechaCompromisoApartado)}</span>
        </div>` : ''}
        
        <div class="total-box">
            <div style="font-size:10px;">${datosVenta.metodo === 'credito' ? 'GRAN TOTAL A PAGAR' : (datosVenta.metodo === 'apartado' ? 'SALDO PENDIENTE' : 'TOTAL PAGADO')}</div>
            <div style="font-size:24px;" class="negrita">${dinero(datosVenta.metodo === 'credito' ? totalAPagar + (datosVenta.enganche || 0) : (datosVenta.metodo === 'apartado' ? datosVenta.saldoPendiente : datosVenta.total))}</div>
            ${datosVenta.metodo === 'credito' ? `<div style="font-size:9px;">(${dinero(totalAPagar)} en pagarés + enganche)</div>` : ''}
        </div>

        ${datosVenta.metodo === "credito" ? `
            <div class="centro negrita" style="background:#000; color:#fff; padding:4px; font-size:10px; margin-bottom:5px;">POLÍTICA DE LIQUIDACIÓN</div>
            <div style="font-size:9px; text-align:center; margin-bottom:5px;">Total de pagarés si liquida en:</div>
            ${planesHTML}
            ${cuponAvisoHTML}

            <div class="separador"></div>
            <div style="font-size:10px; padding:4px 0;">
                <div style="display:flex; justify-content:space-between; margin-bottom:3px;"><span>Forma de pago:</span><strong>Crédito</strong></div>
                <div style="display:flex; justify-content:space-between; margin-bottom:3px;"><span>Plazo:</span><strong>${datosVenta.plan?.meses || pagaresDelFolio.length} meses</strong></div>
                <div style="display:flex; justify-content:space-between; margin-bottom:3px;"><span>Periodicidad:</span><strong>${{'semanal':'Semanal','quincenal':'Quincenal','mensual':'Mensual'}[datosVenta.periodicidad || 'semanal'] || 'Semanal'}</strong></div>
                <div style="display:flex; justify-content:space-between;"><span>No. de pagos:</span><strong>${pagaresDelFolio.length}</strong></div>
            </div>
            <div class="separador"></div>
            <div class="centro negrita" style="font-size:10px; margin-bottom:5px;">CALENDARIO DE PAGOS</div>
            <table style="margin-bottom: 10px;">
                <thead>
                    <tr style="border-bottom:1px solid #000;">
                        <th align="left" style="padding-bottom:3px;">#</th>
                        <th align="center" style="padding-bottom:3px;">VENCIMIENTO</th>
                        <th align="right" style="padding-bottom:3px;">MONTO</th>
                    </tr>
                </thead>
                <tbody>${tablaPagares}</tbody>
            </table>
        ` : ''}

        ${datosVenta.metodo === "apartado" ? `
            <div class="separador"></div>
            <div class="centro negrita" style="background:#000; color:#fff; padding:4px; font-size:10px; margin-bottom:5px;">CONDICIONES DEL APARTADO</div>
            <ol style="font-size:9.5px; margin:0 0 8px 16px; padding:0; line-height:1.35;">${condicionesApartadoHtml}</ol>
        ` : ''}

        <div class="separador"></div>

        <div class="legal">
            ${textoLegal}
        </div>

        <div style="margin-top:30px; text-align:center;">
            <div style="border-top: 1px solid #000; width: 80%; margin: 0 auto;"></div>
            <div class="negrita" style="font-size:10px; margin-top:5px;">FIRMA DE CONFORMIDAD</div>
        </div>

        <div class="centro" style="margin-top:20px; font-size:9px;">
            *** Gracias por su preferencia ***<br>
            Mueblería Mi Pueblito
        </div>
    </div>
    </body>
    </html>`;

    if (window.TicketService?.openHtml) {
        window.TicketService.openHtml(ticketHTML, { title: `${tituloTicket} ${folio}`, filename: `ticket_${folio}` });
        return;
    }
    const win = window.open('', '_blank');
    if (!win) {
        alert("Habilita las ventanas emergentes para ver el ticket.");
        return;
    }
    win.document.write(ticketHTML);
    win.document.close();
    win.focus();
    
    // Desactivado para unificar la fuente de verdad en ventasRegistradas
    // guardarTicketEnRegistro(datosVenta, folio);
}

function guardarTicketEnRegistro(datosVenta, folio) {
    let registroTickets = StorageService.get("registroTickets", []);
    const pagares = StorageService.get("pagaresSistema", []);
    const pagaresDelFolio = _pagaresVigentesDeFolio(pagares, folio);

    const ticketRegistro = {
        id: Date.now(),
        folio: folio,
        fechaEmision: datosVenta.fechaIso || window.localISO(new Date()),
        cliente: {
            id: datosVenta.cliente.id,
            nombre: datosVenta.cliente.nombre,
            telefono: datosVenta.cliente.telefono,
            direccion: datosVenta.cliente.direccion,
            referencia: datosVenta.cliente.referencia
        },
        venta: {
            total: datosVenta.total,
            enganche: datosVenta.enganche,
            saldoPendiente: datosVenta.saldoPendiente,
            metodoPago: datosVenta.metodo,
            plan: datosVenta.plan,
            articulos: datosVenta.articulos,
            periodicidad: datosVenta.periodicidad || 'semanal',
            apartadoFechaCompromiso: datosVenta.apartadoFechaCompromiso || null,
            apartadoCondiciones: datosVenta.apartadoCondiciones || null
        },
        pagares: pagaresDelFolio.map(p => ({
            numeroPagere: p.numeroPagere,
            fechaVencimiento: p.fechaVencimiento,
            monto: p.monto,
            estado: p.estado,
            fechaAbonada: null,
            montoAbonado: 0,
            saldoRestante: p.monto
        })),
        planesDisponibles: CalculatorService.calcularCredito(datosVenta.total),
        estado: "Activo",
        abonos: [],
        vendedorId: window._vendedorSeleccionado ? window._vendedorSeleccionado.id : null,
        vendedorNombre: window._vendedorSeleccionado ? window._vendedorSeleccionado.nombre : null,
        ultimaActualizacion: window.localISO(new Date())
    };

    // BLINDAJE ANTI-DUPLICADOS
    const indexExistente = registroTickets.findIndex(t => t.folio === folio);
    
    if (indexExistente !== -1) {
        // Si ya existe (ej. es una reimpresión), mantenemos su ID original y solo actualizamos
        ticketRegistro.id = registroTickets[indexExistente].id;
        registroTickets[indexExistente] = ticketRegistro;
    } else {
        // Si es totalmente nuevo, lo agregamos a la lista
        registroTickets.push(ticketRegistro);
    }

    if (!StorageService.set("registroTickets", registroTickets)) {
        console.error("Error guardando ticket en registro");
    }
}

// ===== ENTREGAS =====
function renderEntregas() {
    const contenedor = document.getElementById("panel-entregas-pendientes");
    if (!contenedor) return;

    salidasPendientesVenta = StorageService.get("salidasPendientesVenta", []);
    const pendientes = salidasPendientesVenta.filter(s => s.estatus === "Pendiente" || s.estatus === "Parcial");

    if (pendientes.length === 0) {
        contenedor.innerHTML = "<p style='color:#718096; padding:20px; background:white; border-radius:8px;'>No hay entregas pendientes.</p>";
        return;
    }

    let html = `
        <table class="tabla-admin">
            <thead><tr>
                <th>Cliente</th>
                <th>Producto(s)</th>
                <th>Fecha</th>
                <th>Método Pago</th>
                <th style="text-align:center;">Acciones</th>
            </tr></thead>
            <tbody>`;

    pendientes.forEach(s => {
        html += `<tr>
            <td><strong style="cursor:pointer; color:#2980b9; text-decoration:underline;" onclick="abrirDetalleEntrega(${s.id})">${s.clienteNombre || ''}</strong><br><small style="color:#94a3b8;">${s.folioVenta || ''}</small></td>
            <td style="max-width:220px;">${window.resumenProductosVenta(s.items)}${(() => {
                const vivos = (s.items || []).filter(i => Number(i.cantidad) > 0);
                const nAlm = vivos.filter(i => i.origenAlmacen === true).length;
                const nPed = vivos.filter(i => i.origenAlmacen === false).length;
                return (nAlm ? '<br><small style="color:#1d4ed8;font-weight:700;">🏬 ' + nAlm + ' reservada(s) en almacén</small>' : '')
                     + (nPed ? '<br><small style="color:#b45309;font-weight:700;">📦 ' + nPed + ' sobre pedido</small>' : '');
            })()}</td>
            <td>${s.fecha || ''}${s.enRevisionBoveda === true ? '<br><small style="color:#92400e;font-weight:700;">⏳ En Bóveda</small>' : ''}</td>
            <td><small>${s.metodoPago || ''}</small></td>
            <td style="text-align:center;">
                <button onclick="abrirDetalleEntrega(${s.id})" style="background:#3498db; color:white; border:none; padding:6px 10px; border-radius:4px; cursor:pointer; margin-right:4px;">Detalle</button>
            </td>
        </tr>`;
    });

    contenedor.innerHTML = html + "</tbody></table>";
}

// ===== DETALLE DE ENTREGA (CON SOPORTE PARCIAL) =====
function abrirDetalleEntrega(idSalida) {
    salidasPendientesVenta = StorageService.get("salidasPendientesVenta", []);
    const s = salidasPendientesVenta.find(x => String(x.id) === String(idSalida));
    if (!s) return;
    if (s.enRevisionBoveda === true) {
        alert('⏳ Esta venta aún está en revisión en la Bóveda.\n\nLa pieza ya está apartada para el cliente; podrás entregarla en cuanto el administrador autorice la venta.');
        return;
    }

    let clientes = StorageService.get("clientes", []);
    const clienteObj = clientes.find(c => String(c.id) === String(s.clienteId));
    const direccion = clienteObj ? (clienteObj.direccion || '') : (s.clienteDireccion || '');
    const telefono = clienteObj ? (clienteObj.telefono || '') : '';

    // Generamos los inputs para que el vendedor decida cuánto entregar hoy
    // La reserva de ESTE folio no debe restar disponibilidad al mostrar de dónde sale.
    window._reservasExcluirFolio = s.folioVenta;
    let itemsHtml = '';
    try { itemsHtml = (s.items || []).map((i, index) => {
        if (i.cantidad <= 0) return ''; // Si ya se entregó todo este item, lo omitimos
        const prodActual = StorageService.get("productos", []).find(p => String(p.id) === String(i.productoId));
        // 🏷️ Misma regla que en la venta: si el stock actual solo puede
        // salir de UN lugar, se autoasigna y ya no se pregunta nada — el
        // selector solo aparece cuando de verdad hay 2+ ubicaciones con
        // existencia. Si no hay ninguna, el renglón queda bloqueado (sigue
        // como requerimiento de inventario, no se puede entregar hoy).
        const opcionesDetalle = _ubicacionesSalidaVentaDetalle(prodActual, i.colorElegido || '');
        let selectorUbicacionHtml;
        let cantidadInputHtml;
        if (opcionesDetalle.length === 1) {
            const unica = opcionesDetalle[0].ubicacion;
            selectorUbicacionHtml = `
                <input type="hidden" id="entregaUbi-${s.id}-${index}" value="${_escapeHtml(unica)}">
                <div style="margin-top:6px;padding:8px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;font-size:12px;color:#166534;font-weight:700;">
                    ✅ Sale de: ${_escapeHtml(unica)} (${opcionesDetalle[0].stock} disp.)
                </div>`;
            cantidadInputHtml = `<input type="number" id="entregar-${s.id}-${index}" min="0" max="${i.cantidad}" value="${i.cantidad}" 
                    style="width:60px; padding:6px; text-align:center; border:2px solid #3b82f6; border-radius:6px; font-weight:bold;">`;
        } else if (opcionesDetalle.length === 0) {
            selectorUbicacionHtml = `
                <input type="hidden" id="entregaUbi-${s.id}-${index}" value="">
                <div style="margin-top:6px;padding:8px;background:#fef2f2;border:1px solid #fecaca;border-radius:6px;font-size:12px;color:#991b1b;font-weight:700;">
                    ⏳ Sin existencia en ninguna ubicación todavía — sigue como requerimiento de inventario.
                </div>`;
            cantidadInputHtml = `<input type="number" id="entregar-${s.id}-${index}" min="0" max="0" value="0" disabled
                    style="width:60px; padding:6px; text-align:center; border:2px solid #cbd5e1; border-radius:6px; font-weight:bold; background:#f1f5f9; color:#94a3b8;">`;
        } else {
            const opcionesUbicacion = _opcionesUbicacionSalidaVenta(prodActual, i.colorElegido || '', i.ubicacionElegida || '');
            selectorUbicacionHtml = `
                <label style="font-size:11px; color:#475569; display:block; margin-top:6px;">Hay existencia en varias ubicaciones — elige de dónde sale</label>
                <select id="entregaUbi-${s.id}-${index}" style="width:100%; max-width:230px; padding:6px; border:1px solid #cbd5e1; border-radius:6px; background:white;">
                    ${opcionesUbicacion}
                </select>`;
            cantidadInputHtml = `<input type="number" id="entregar-${s.id}-${index}" min="0" max="${i.cantidad}" value="${i.cantidad}" 
                    style="width:60px; padding:6px; text-align:center; border:2px solid #3b82f6; border-radius:6px; font-weight:bold;">`;
        }
        const avisoColorFlexible = i.colorElegido && prodActual && opcionesDetalle.length > 1
            ? `<div style="margin-top:6px; font-size:11px; color:#92400e; background:#fffbeb; border:1px solid #fcd34d; border-radius:6px; padding:6px;">
                Si el color vendido fue capturado diferente al inventario, puedes elegir una ubicacion con stock en otro color registrado. El sistema lo dejara trazado.
               </div>`
            : '';

        return `
        <tr>
            <td style="padding:8px; border-bottom:1px solid #f3f4f6;">
                <strong>${i.nombre || ''}</strong>
                ${i.colorElegido ? `<br><small style="color:#64748b;">Color: ${i.colorElegido}</small>` : ''}
                ${i.origenAlmacen === true ? `<br><small style="color:#1d4ed8;font-weight:700;">🏬 Reservada en almacén${i.ubicacionElegida ? ' (' + _escapeHtml(i.ubicacionElegida) + ')' : ''}</small>` : (i.origenAlmacen === false ? `<br><small style="color:#b45309;font-weight:700;">📦 Sobre pedido</small>` : '')}
                ${selectorUbicacionHtml}
                ${avisoColorFlexible}
            </td>
            <td style="padding:8px; text-align:center; border-bottom:1px solid #f3f4f6; color:#b91c1c; font-weight:bold;">
                ${i.cantidad}
            </td>
            <td style="padding:8px; text-align:center; border-bottom:1px solid #f3f4f6;">
                ${cantidadInputHtml}
            </td>
        </tr>`;
    }).join(''); } finally { window._reservasExcluirFolio = null; }

    const modalHTML = `
        <div data-modal="detalle-entrega" style="position:fixed; inset:0; background:rgba(0,0,0,0.8); z-index:6000; display:flex; justify-content:center; align-items:center;">
            <div style="background:white; padding:30px; border-radius:15px; width:90%; max-width:600px; max-height:90vh; overflow-y:auto;">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:20px;">
                    <h2 style="margin:0; color:#1e3a8a;">aa Gestión de Entrega</h2>
                    <button onclick="document.querySelector('[data-modal=&quot;detalle-entrega&quot;]')?.remove();" style="background:none; border:none; font-size:22px; cursor:pointer; color:#6b7280;">S"</button>
                </div>
                
                <div style="display:grid; gap:8px; margin-bottom:20px; background:#f8fafc; padding:15px; border-radius:8px; border: 1px solid #e2e8f0; font-size:13px;">
                    <div style="display:flex; justify-content:space-between;"><span style="color:#718096;">Folio:</span><strong>${s.folioVenta}</strong></div>
                    <div style="display:flex; justify-content:space-between;"><span style="color:#718096;">Cliente:</span><strong>${s.clienteNombre || ''}</strong></div>
                    <div style="display:flex; justify-content:space-between;"><span style="color:#718096;">Dirección:</span><span>${direccion}</span></div>
                    <div style="display:flex; justify-content:space-between;"><span style="color:#718096;">Teléfono:</span><span>${telefono}</span></div>
                </div>

                <div style="background:#fffbeb; color:#92400e; padding:10px; border-radius:6px; margin-bottom:15px; font-size:12px; border:1px solid #fcd34d;">
                    <strong>Entregas Parciales:</strong> Modifica la cantidad en la columna "A entregar hoy". Si el cliente se lleva solo una parte, el resto seguirá quedando pendiente en el sistema.
                </div>

                <table style="width:100%; border-collapse:collapse; font-size:14px; margin-bottom:20px;">
                    <thead><tr style="background:#f1f5f9;">
                        <th style="padding:10px; text-align:left;">Producto</th>
                        <th style="padding:10px; text-align:center;">Pendiente</th>
                        <th style="padding:10px; text-align:center; color:#1d4ed8;">A entregar hoy</th>
                    </tr></thead>
                    <tbody>${itemsHtml}</tbody>
                </table>

                <div style="display:grid; gap:10px; margin-bottom:18px; background:#f8fafc; padding:12px; border-radius:8px; border:1px solid #e2e8f0;">
                    <div>
                        <label style="font-size:11px; font-weight:bold; color:#475569;">RECIBE MERCANCÍA</label>
                        <input id="entregaReceptor-${s.id}" type="text" value="${_escapeHtml(s.clienteNombre || '')}" style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; box-sizing:border-box;">
                    </div>
                    <div>
                        <label style="font-size:11px; font-weight:bold; color:#475569;">IDENTIFICACIN / REFERENCIA</label>
                        <input id="entregaIdentificacion-${s.id}" type="text" placeholder="INE, familiar autorizado, teléfono, etc." style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; box-sizing:border-box;">
                    </div>
                    <div>
                        <label style="font-size:11px; font-weight:bold; color:#475569;">OBSERVACIONES DE ENTREGA</label>
                        <textarea id="entregaObservaciones-${s.id}" placeholder="Sin observaciones" style="width:100%; min-height:58px; padding:8px; border:1px solid #cbd5e1; border-radius:6px; box-sizing:border-box;"></textarea>
                    </div>
                </div>
                
                <div style="display:flex; gap:10px;">
                    <button onclick="aplicarSalidaPendienteVentas('${s.id}')"
                            style="flex:2; padding:14px; background:#27ae60; color:white; border:none; border-radius:8px; cursor:pointer; font-weight:bold; font-size:14px;">
                        Registrar Entrega e Imprimir Vale
                    </button>
                    <button onclick="document.querySelector('[data-modal=&quot;detalle-entrega&quot;]')?.remove();"
                            style="flex:1; padding:14px; background:#e2e8f0; color:#475569; border:none; border-radius:8px; cursor:pointer; font-weight:bold;">
                        Cancelar
                    </button>
                </div>
            </div>
        </div>`;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
}

// 🏬 Mientras se valida/descuenta una entrega, la reserva del propio folio no debe restar
// disponibilidad (si no, la pieza reservada para este cliente se bloquearía a sí misma).
function aplicarSalidaPendienteVentas(idSalida) {
    const salidaRef = StorageService.get("salidasPendientesVenta", []).find(x => String(x.id) === String(idSalida));
    window._reservasExcluirFolio = salidaRef ? salidaRef.folioVenta : null;
    try {
        return _aplicarSalidaPendienteVentasInterno(idSalida);
    } finally {
        window._reservasExcluirFolio = null;
    }
}

function _aplicarSalidaPendienteVentasInterno(idSalida) {
    let salidas = StorageService.get("salidasPendientesVenta", []);
    const idx = salidas.findIndex(s => String(s.id) === String(idSalida));
    if (idx === -1) return;

    const s = salidas[idx];
    if (s.enRevisionBoveda === true) {
        alert('⏳ Esta venta aún está en revisión en la Bóveda. Se podrá entregar cuando se autorice.');
        return;
    }
    const productosActuales = StorageService.get("productos", []);
    
    // ========================================================
    // 1. VALIDACIN DE STOCK (Revisar antes de descontar)
    // ========================================================
    let validacionPasada = true;
    let mensajeError = "";
    let advertenciasColor = [];

    (s.items || []).forEach((item, index) => {
        const inputEl = document.getElementById(`entregar-${s.id}-${index}`);
        let cantAEntregar = inputEl ? parseInt(inputEl.value) : 0;
        
        if (cantAEntregar > 0) {
            if (cantAEntregar > Number(item.cantidad || 0)) {
                validacionPasada = false;
                mensajeError = `La cantidad a entregar de ${item.nombre} excede lo pendiente.`;
                return;
            }
            const prod = productosActuales.find(p => String(p.id) === String(item.productoId));
            const ubicacionSeleccionada = document.getElementById(`entregaUbi-${s.id}-${index}`)?.value || '';
            if (!prod) {
                validacionPasada = false;
                mensajeError = `Error: Producto no encontrado en el inventario: ${item.nombre}`;
            } else {
                const validacionOrigen = _validarOrigenEntregaVenta(prod, { ...item, cantidad: cantAEntregar }, {
                    color: item.colorElegido || '',
                    ubicacion: ubicacionSeleccionada
                });
                if (!validacionOrigen.ok) {
                    validacionPasada = false;
                    mensajeError = validacionOrigen.mensaje;
                } else if (validacionOrigen.requiereAjusteColor) {
                    advertenciasColor.push(validacionOrigen.mensaje);
                }
            }
            if (validacionPasada) {
                const stockDisponibleCampo = item.esSegunda ? Number(prod.stockSegunda || 0) : Number(prod.stock || 0);
                if (stockDisponibleCampo < cantAEntregar) {
                    validacionPasada = false;
                    mensajeError = `STOCK INSUFICIENTE para: ${item.nombre}${item.esSegunda ? ' (segunda)' : ''}\n\n- Cantidad solicitada: ${cantAEntregar}\n- Piezas disponibles: ${stockDisponibleCampo}\n\nPor favor ajusta la cantidad a entregar.`;
                }
            }
        }
    });

    if (!validacionPasada) return alert(mensajeError);
    if (advertenciasColor.length > 0) {
        const mensajesUnicos = [...new Set(advertenciasColor)];
        if (!confirm(`${mensajesUnicos.join('\n\n')}\n\nDeseas continuar con la entrega?`)) return;
    }

    // ========================================================
    // 2. DESCONTAR INVENTARIO Y AFECTAR KARDEX
    // ========================================================
    let entregadosHoy = [];
    let quedanPendientes = false;

    (s.items || []).forEach((item, index) => {
        const inputEl = document.getElementById(`entregar-${s.id}-${index}`);
        let cantAEntregar = inputEl ? parseInt(inputEl.value) : 0;
        
        if (cantAEntregar > 0) {
            const prod = productosActuales.find(p => String(p.id) === String(item.productoId));
            const ubicacionSeleccionada = document.getElementById(`entregaUbi-${s.id}-${index}`)?.value || '';
            if (prod) {
                const salidaOk = _descontarInventarioDesdeOrigenVenta(prod, cantAEntregar, item.colorElegido || '', ubicacionSeleccionada, item.esSegunda === true);
                if (!salidaOk) return;
                const metaSalida = window._ultimaSalidaInventarioVenta || {};
                const coloresFisicos = (metaSalida.coloresFisicos || [])
                    .map(x => `${x.color} x${x.cantidad}`)
                    .join(', ');
                const notaColor = metaSalida.requiereAjusteColor && coloresFisicos
                    ? ` | color fisico descontado: ${coloresFisicos}; color vendido: ${item.colorElegido || '-'}`
                    : '';
                
                // Afectar el Kardex
                if (typeof window.registrarMovimiento === 'function') {
                    window.registrarMovimiento(item.productoId, `Entrega diferida - Folio ${s.folioVenta} (${ubicacionSeleccionada})${notaColor}`, cantAEntregar, "salida", { folioVenta: s.folioVenta });
                }

                entregadosHoy.push({
                    nombre: item.nombre,
                    colorElegido: item.colorElegido || '',
                    colorFisicoEntregado: coloresFisicos || '',
                    ubicacionElegida: ubicacionSeleccionada,
                    cantidad: cantAEntregar
                });
                item.ubicacionElegida = ubicacionSeleccionada;
                item.cantidad -= cantAEntregar;
                // La pieza ya salió físicamente: la reserva (si la había) se consume.
                if (item.origenAlmacen === true && typeof window.consumirReservaParcial === 'function') {
                    window.consumirReservaParcial(s.folioVenta, item.productoId, cantAEntregar, item.colorElegido || '');
                }
            }
        }
        if (item.cantidad > 0) quedanPendientes = true;
    });

    if (entregadosHoy.length === 0) return alert("No indicaste ninguna cantidad para entregar.");

    // ========================================================
    // 3. ACTUALIZAR ESTADOS Y GUARDAR
    // ========================================================
    s.estatus = quedanPendientes ? "Parcial" : "Entregado";
    s.fechaUltimaEntrega = window.formatearFechaCortaMX(new Date());
    const receptorEntrega = document.getElementById(`entregaReceptor-${s.id}`)?.value || s.clienteNombre || "";
    const identificacionEntrega = document.getElementById(`entregaIdentificacion-${s.id}`)?.value || "";
    const observacionesEntrega = document.getElementById(`entregaObservaciones-${s.id}`)?.value || "";

    StorageService.set("salidasPendientesVenta", salidas);
    StorageService.set("productos", productosActuales);

    document.querySelector('[data-modal="detalle-entrega"]')?.remove();
    renderEntregas();

    // ========================================================
    // 4. EMITIR VALE DE ENTREGA (Solo lo entregado hoy)
    // ========================================================
    const datosParaVale = {
        cliente: {
            id: s.clienteId || null,
            nombre: s.clienteNombre || 'Público General',
            direccion: s.clienteDireccion || '',
            telefono: s.clienteTelefono || ''
        },
        folio: s.folioVenta || s.folioSalida,
        fecha: window.formatearFechaCortaMX(new Date()),
        metodoPago: s.metodoPago || "",
        estatusEntrega: quedanPendientes ? "Parcial" : "Total"
    };

    window.generarValeEntrega(datosParaVale, entregadosHoy, {
        origen: "salida_inventario_venta",
        registrar: true,
        estatusEntrega: quedanPendientes ? "Parcial" : "Total",
        receptorNombre: receptorEntrega,
        identificacionReceptor: identificacionEntrega,
        observaciones: observacionesEntrega
    });
}

// Función auxiliar para mantener limpio el historial

window.aplicarSalidaPendienteVentas = aplicarSalidaPendienteVentas;

function reimprimirTicketVenta(folio) {
    const ventas = StorageService.get("ventasRegistradas", []);
    let ticket = ventas.find(t => t.folio === folio);

    let datosVenta;

    if (ticket) {
        // Re-mapeo del plan y la periodicidad desde CxC en caso de ventas históricas sin datos cruzados
        if (ticket.metodoPago === 'credito' && !ticket.plan) {
            const cxc = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === ticket.folio);
            if (cxc) {
                ticket.plan = cxc.plan;
                ticket.periodicidad = cxc.periodicidad;
                ticket.cliente = ticket.cliente || { nombre: cxc.nombre, direccion: cxc.direccion, telefono: cxc.telefono };
            }
        }

        datosVenta = {
            folio: ticket.folio,
            fecha: ticket.fecha || window.formatearFechaCortaMX(new Date(ticket.fechaVenta || Date.now())),
            fechaIso: ticket.fechaVenta || ticket.fechaIso || window.localISO(new Date()),
            cliente: ticket.cliente || { nombre: ticket.clienteNombre || 'Público General' },
            metodo: ticket.metodoPago || 'contado',
            total: ticket.total || 0,
            enganche: ticket.enganche || 0,
            saldoPendiente: ticket.saldoAFinanciar || 0,
            plan: ticket.plan || null,
            articulos: ticket.articulos || [],
            periodicidad: ticket.periodicidad || 'semanal',
            apartadoFechaCompromiso: ticket.apartadoFechaCompromiso || null,
            apartadoCondiciones: ticket.apartadoCondiciones || null
        };
    } else {
        // Fallback: Si la venta es muy antigua y no está en la tabla nueva, lee el nodo histórico para no quebrar el pasado
        const registrosViejos = StorageService.get("registroTickets", []);
        const ticketViejo = registrosViejos.find(t => t.folio === folio);
        
        if (!ticketViejo) {
            alert(`No se encontró el ticket con folio: ${folio}`);
            return;
        }
        
        datosVenta = {
            folio: ticketViejo.folio,
            fecha: ticketViejo.fechaEmision ? window.formatearFechaCortaMX(typeof ticketViejo.fechaEmision === 'number' ? new Date(ticketViejo.fechaEmision) : ticketViejo.fechaEmision) : window.formatearFechaCortaMX(new Date()),
            fechaIso: typeof ticketViejo.fechaEmision === 'number' ? window.localISO(new Date(ticketViejo.fechaEmision)) : ticketViejo.fechaEmision,
            cliente: ticketViejo.cliente || {},
            metodo: ticketViejo.venta?.metodoPago || 'contado',
            total: ticketViejo.venta?.total || 0,
            enganche: ticketViejo.venta?.enganche || 0,
            saldoPendiente: ticketViejo.venta?.saldoPendiente || 0,
            plan: ticketViejo.venta?.plan || null,
            articulos: ticketViejo.venta?.articulos || [],
            periodicidad: ticketViejo.venta?.periodicidad || 'semanal',
            apartadoFechaCompromiso: ticketViejo.venta?.apartadoFechaCompromiso || null,
            apartadoCondiciones: ticketViejo.venta?.apartadoCondiciones || null
        };
    }

    generarTicketMediaHoja(datosVenta);
}

// =====================================================================
// MDULO DE AUDITORÍA CXC (MODIFICACIN DE VENTAS Y PAGARÉS)
// SOLO ADMINISTRADORES
// =====================================================================

function abrirAuditoriaCxC() {
    const usuarioActual = (() => { try { return JSON.parse(sessionStorage.getItem('sesionActiva') || 'null'); } catch { return null; } })();
    
    if (usuarioActual?.rol !== "admin" && usuarioActual?.rol !== "Administrador") {
        if (window.AuditService?.log) {
            window.AuditService.log({ accion: 'ACCESO_DENEGADO', modulo: 'Seguridad', entidad: 'Auditoria CxC', detalle: 'Intento de modificar ventas CxC sin rol admin', severidad: 'alerta' });
        }
        alert(": ACCESO DENEGADO: Esta función es exclusiva para Administradores.");
        return;
    }

    const modalHTML = `
    <div data-modal="auditoria-cxc" style="position:fixed; inset:0; background:rgba(15,23,42,0.9); z-index:9999; display:flex; justify-content:center; align-items:flex-start; overflow-y:auto; padding:20px; backdrop-filter: blur(5px);">
        <div style="background:white; padding:30px; border-radius:12px; width:100%; max-width:900px; margin-top:20px; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.25);">
            
            <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:2px solid #ef4444; padding-bottom:15px; margin-bottom:20px;">
                <div>
                    <h2 style="margin:0; color:#b91c1c; font-size:24px;">Auditoría: Ventas CxC y Apartados</h2>
                    <p style="margin:0; color:#64748b; font-size:14px;">Modificación profunda de fechas, pagarés, enganches y abonos con impacto en Caja</p>
                </div>
                <button onclick="document.querySelector('[data-modal=\\'auditoria-cxc\\']').remove()" style="background:#f1f5f9; border:none; padding:8px 15px; border-radius:6px; cursor:pointer; font-weight:bold; color:#475569;">S" Cerrar</button>
            </div>

            <div style="display:flex; gap:10px; margin-bottom:25px; background:#f8fafc; padding:15px; border-radius:8px; border:1px solid #e2e8f0;">
                <input type="text" id="auditFolioInput" placeholder="Ej. V-123456" style="flex:1; padding:10px; border:1px solid #cbd5e1; border-radius:6px; font-size:16px;">
                <button id="btnHiddenBuscarAudit" onclick="buscarVentaAuditoria()" style="display:none;"></button>
                <button onclick="abrirBuscadorVentasCxC('auditFolioInput')" style="background:#2563eb; color:white; border:none; padding:10px 20px; border-radius:6px; cursor:pointer; font-weight:bold;">Buscar Venta</button>
            </div>

            <div id="auditContenedorDatos">
                <div style="text-align:center; padding:40px; color:#94a3b8;">Haz clic en "Buscar Venta" para seleccionar un cliente o folio.</div>
            </div>

        </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
}

function buscarVentaAuditoria() {
    const folio = document.getElementById("auditFolioInput").value.trim().toUpperCase();
    if (!folio) return alert("Por favor ingresa un folio.");

    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const pagares = StorageService.get("pagaresSistema", []);

    const cuenta = cuentas.find(c => String(c.folio).toUpperCase() === folio);
    if (cuenta) {
        // Buscar pagarés asociados al folio o al clienteId si no tienen folio explícito
        let pagaresVenta = pagares.filter(p => String(p.folio).toUpperCase() === folio);

        // Ordenar pagarés por fecha
        pagaresVenta.sort((a, b) => new Date(a.fechaVencimiento) - new Date(b.fechaVencimiento));

        // Guardar temporalmente en memoria para poder agregar/quitar antes de guardar definitivamente
        window._auditEsApartado = false;
        window._auditCuentaActual = JSON.parse(JSON.stringify(cuenta));
        window._auditPagaresActuales = JSON.parse(JSON.stringify(pagaresVenta));

        dibujarFormularioAuditoria();
        return;
    }

    const apartados = StorageService.get("apartados", []);
    const apartado = apartados.find(a => String(a.folio).toUpperCase() === folio);
    if (apartado) {
        window._auditEsApartado = true;
        window._auditCuentaActual = JSON.parse(JSON.stringify(apartado));
        window._auditPagaresActuales = [];

        dibujarFormularioAuditoria();
        return;
    }

    document.getElementById("auditContenedorDatos").innerHTML = `<div style="padding:20px; background:#fef2f2; color:#b91c1c; border-radius:8px; border:1px solid #fecaca;">No se encontró ninguna cuenta ni apartado con el folio: ${folio}</div>`;
}

function _auditFechaAbonoBase(abono) {
    return abono?.fechaAbonoIso || abono?.fechaIso || abono?.fechaAbonoRaw || abono?.fechaAbono || abono?.fecha;
}

function _auditFechaCorta(valor) {
    if (!valor) return '-';
    const d = window.parseFechaMX ? window.parseFechaMX(valor) : new Date(valor);
    if (!d || isNaN(d.getTime())) return String(valor);
    const dia = String(d.getDate()).padStart(2, '0');
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const anio = d.getFullYear();
    return `${dia}-${mes}-${anio}`;
}

function dibujarFormularioAuditoria() {
    const cuenta = window._auditCuentaActual;
    const pagares = window._auditPagaresActuales;
    const esApartado = !!window._auditEsApartado;

    const nombreClienteAudit = esApartado
        ? ((typeof _apartadoNombreCliente === 'function') ? _apartadoNombreCliente(cuenta) : (cuenta.clienteNombre || 'Cliente'))
        : (cuenta.nombre || cuenta.cliente || 'Cliente');

    let fechaVentaDate = "";
    const fechaBaseCuenta = esApartado ? cuenta.fechaApartado : cuenta.fechaVenta;
    if(fechaBaseCuenta) {
        try { fechaVentaDate = window.getFechaLocalMX ? window.getFechaLocalMX(fechaBaseCuenta) : fechaBaseCuenta.split('T')[0]; } catch(e) {}
    }

    const engancheActual = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    const movEngancheAudit = (typeof _cxcMovimientoEngancheFolio === 'function') ? _cxcMovimientoEngancheFolio(cuenta.folio) : null;
    const etiquetaEngancheAudit = movEngancheAudit?.etiquetaCuenta || movEngancheAudit?.cuenta || 'Efectivo';
    const abrirEditorEngancheFn = esApartado ? 'abrirEditorEngancheApartado' : 'abrirEditorEnganche';

    let pagaresHTML = esApartado ? '' : pagares.map((p, index) => {
        let fechaVencDate = "";
        if(p.fechaVencimiento) {
            try { fechaVencDate = window.getFechaLocalMX ? window.getFechaLocalMX(p.fechaVencimiento) : new Date(p.fechaVencimiento).toISOString().split('T')[0]; } catch(e) {}
        }

        return `
        <tr style="background:${p.estado === 'Pagado' ? '#f0fdf4' : '#fff'}; border-bottom:1px solid #e2e8f0;">
            <td style="padding:8px;"><input type="text" value="${p.numeroPagere || ''}" onchange="window._auditPagaresActuales[${index}].numeroPagere = this.value" style="width:100px; padding:6px; border:1px solid #cbd5e1; border-radius:4px;"></td>
            <td style="padding:8px;"><input type="date" value="${fechaVencDate}" onchange="window._auditPagaresActuales[${index}].fechaVencimiento = window.localISO ? window.localISO(this.value + 'T12:00:00') : new Date(this.value + 'T12:00:00').toISOString()" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px;"></td>
            <td style="padding:8px;"><input type="number" step="0.01" value="${p.monto || 0}" onchange="window._auditPagaresActuales[${index}].monto = Number(this.value)" style="width:100px; padding:6px; border:1px solid #cbd5e1; border-radius:4px;"></td>
            <td style="padding:8px;">
                <select id="auditSelEstatus_${index}" onchange="auditarCambioPagareEnMemoria(${index}, this.value, '${p.estado}')" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px; font-weight:bold; color:${p.estado==='Pagado'?'#16a34a':p.estado==='Pendiente'?'#d97706':'#dc2626'};">
                    <option value="Pendiente" ${p.estado === 'Pendiente' ? 'selected' : ''}>Pendiente</option>
                    <option value="Pagado" ${p.estado === 'Pagado' ? 'selected' : ''}>Pagado</option>
                    <option value="Cancelado" ${p.estado === 'Cancelado' ? 'selected' : ''}>Cancelado</option>
                </select>
            </td>
            <td style="padding:8px; text-align:center;">
                <button onclick="eliminarPagareAuditoria(${index})" style="background:#ef4444; color:white; border:none; padding:6px 10px; border-radius:4px; cursor:pointer;" title="Eliminar Pagaré"></button>
            </td>
        </tr>`;
    }).join('');

    const abonosActivos = (cuenta.abonos || [])
        .map((ab, originalIndex) => ({ ab, originalIndex }))
        .filter(x => !x.ab.cancelado && !x.ab.canceladoPorVenta && !x.ab.canceladoPorApartado);
    const totalAbonosAudit = abonosActivos.reduce((s, x) => s + Number(x.ab.monto || x.ab.montoAbonado || 0), 0);
    const abonosHTML = abonosActivos.map(({ ab, originalIndex }, idx) => `
        <tr style="border-bottom:1px solid #e2e8f0;">
            <td style="padding:8px; color:#64748b;">${idx + 1}</td>
            <td style="padding:8px;">${_auditFechaCorta(_auditFechaAbonoBase(ab))}</td>
            <td style="padding:8px; font-weight:bold; color:#15803d;">${dinero(Number(ab.monto || ab.montoAbonado || 0))}</td>
            <td style="padding:8px; font-size:12px; color:#475569;">${_escapeHtml(ab.etiquetaCuenta || ab.medioPago || ab.cuentaId || 'Efectivo')}</td>
            <td style="padding:8px; text-align:right;">
                <button onclick="if (typeof ${esApartado ? 'abrirEditorAbonoApartado' : 'abrirEditorAbono'} === 'function') ${esApartado ? 'abrirEditorAbonoApartado' : 'abrirEditorAbono'}('${cuenta.folio}', ${originalIndex}); else alert('Editor de abonos no disponible.');"
                    style="background:#1e40af; color:white; border:none; padding:7px 10px; border-radius:6px; cursor:pointer; font-weight:bold; font-size:12px;">Corregir</button>
                <button onclick="if (typeof ${esApartado ? 'eliminarAbonoApartadoAuditoria' : 'eliminarAbonoAuditoriaCxC'} === 'function') ${esApartado ? 'eliminarAbonoApartadoAuditoria' : 'eliminarAbonoAuditoriaCxC'}('${cuenta.folio}', ${originalIndex}); else alert('Eliminador de abonos no disponible.');"
                    style="background:#b91c1c; color:white; border:none; padding:7px 10px; border-radius:6px; cursor:pointer; font-weight:bold; font-size:12px; margin-left:5px;">Eliminar</button>
            </td>
        </tr>
    `).join('');

    const html = `
    <div style="background:#f8fafc; padding:20px; border-radius:8px; margin-bottom:20px; border:1px solid #e2e8f0;">
        <h3 style="margin-top:0; color:#334155; font-size:16px;">Datos Generales de la ${esApartado ? 'Apartado' : 'Cuenta'}</h3>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:15px;">
            <div>
                <label style="display:block; font-size:12px; color:#64748b; font-weight:bold; margin-bottom:4px;">Cliente</label>
                <input type="text" value="${nombreClienteAudit}" disabled style="width:100%; padding:8px; background:#e2e8f0; border:1px solid #cbd5e1; border-radius:4px;">
            </div>
            <div>
                <label style="display:block; font-size:12px; color:#64748b; font-weight:bold; margin-bottom:4px;">Fecha de ${esApartado ? 'Apartado' : 'Venta'}</label>
                <input type="date" id="auditFechaVenta" value="${fechaVentaDate}" ${esApartado ? 'disabled' : ''} style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:4px; ${esApartado ? 'background:#e2e8f0;' : 'background:#fffbdd; border-color:#fde047;'}">
                ${esApartado ? '' : '<small style="color:#d97706;">* Modificar esta fecha afecta el cálculo de antiguedad.</small>'}
            </div>
        </div>
    </div>

    <div style="background:#fff; padding:20px; border-radius:8px; border:1px solid #bbf7d0; margin-bottom:20px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:14px;">
            <div>
                <h3 style="margin:0; color:#166534; font-size:16px;">Enganche recibido</h3>
                <p style="margin:4px 0 0; color:#64748b; font-size:12px;">Corrige importe o cuenta receptora, o elimínalo por completo. Al guardar se recalcula el saldo pendiente y caja/banco.</p>
            </div>
            ${engancheActual > 0 ? `
            <div style="display:flex; align-items:center; gap:12px;">
                <div style="text-align:right;">
                    <div style="font-size:18px; font-weight:bold; color:#15803d;">${dinero(engancheActual)}</div>
                    <div style="font-size:11px; color:#475569;">${_escapeHtml(etiquetaEngancheAudit)}</div>
                </div>
                <button onclick="if (typeof ${abrirEditorEngancheFn} === 'function') ${abrirEditorEngancheFn}('${cuenta.folio}'); else alert('Editor de enganche no disponible.');"
                    style="background:#1e40af; color:white; border:none; padding:9px 14px; border-radius:6px; cursor:pointer; font-weight:bold; font-size:12px;">Corregir</button>
            </div>` : `<div style="color:#94a3b8; font-size:13px;">Esta venta no registró enganche.</div>`}
        </div>
    </div>

    <div style="background:#fff; padding:20px; border-radius:8px; border:1px solid #bae6fd; margin-bottom:20px;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:14px; margin-bottom:15px;">
            <div>
                <h3 style="margin:0; color:#075985; font-size:16px;">Abonos registrados</h3>
                <p style="margin:4px 0 0; color:#64748b; font-size:12px;">Corrige fecha, importe o cuenta receptora. Al guardar se recalculan caja/banco, el saldo pendiente${esApartado ? '' : ' y los pagarés'}.</p>
            </div>
            <div style="background:#ecfdf5; border:1px solid #bbf7d0; color:#166534; padding:9px 12px; border-radius:8px; text-align:right;">
                <div style="font-size:10px; font-weight:bold;">TOTAL ABONADO</div>
                <strong>${dinero(totalAbonosAudit)}</strong>
            </div>
        </div>
        <table style="width:100%; border-collapse:collapse; text-align:left;">
            <thead>
                <tr style="background:#f0f9ff; color:#075985; font-size:12px;">
                    <th style="padding:9px; border-bottom:2px solid #bae6fd;">#</th>
                    <th style="padding:9px; border-bottom:2px solid #bae6fd;">Fecha</th>
                    <th style="padding:9px; border-bottom:2px solid #bae6fd;">Importe</th>
                    <th style="padding:9px; border-bottom:2px solid #bae6fd;">Cuenta</th>
                    <th style="padding:9px; border-bottom:2px solid #bae6fd; text-align:right;">Accion</th>
                </tr>
            </thead>
            <tbody>
                ${abonosHTML || '<tr><td colspan="5" style="text-align:center; padding:15px; color:#94a3b8;">Esta venta no tiene abonos registrados.</td></tr>'}
            </tbody>
        </table>
    </div>

    ${esApartado ? '' : `
    <div style="background:#fff; padding:20px; border-radius:8px; border:1px solid #e2e8f0;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px;">
            <h3 style="margin:0; color:#334155; font-size:16px;">Tabla de Amortización (Pagarés)</h3>
            <button onclick="agregarPagareAuditoria()" style="background:#10b981; color:white; border:none; padding:8px 15px; border-radius:6px; cursor:pointer; font-weight:bold;">+ Nuevo Pagaré</button>
        </div>
        
        <table style="width:100%; border-collapse:collapse; text-align:left;">
            <thead>
                <tr style="background:#f1f5f9; color:#475569; font-size:13px;">
                    <th style="padding:10px; border-bottom:2px solid #cbd5e1;">N° Pagaré</th>
                    <th style="padding:10px; border-bottom:2px solid #cbd5e1;">Fecha Vencimiento</th>
                    <th style="padding:10px; border-bottom:2px solid #cbd5e1;">Monto ($)</th>
                    <th style="padding:10px; border-bottom:2px solid #cbd5e1;">Estado</th>
                    <th style="padding:10px; border-bottom:2px solid #cbd5e1; text-align:center;">Acción</th>
                </tr>
            </thead>
            <tbody>
                ${pagaresHTML || '<tr><td colspan="5" style="text-align:center; padding:15px; color:#94a3b8;">No hay pagarés. Haz clic en "+ Nuevo Pagaré" para agregar.</td></tr>'}
            </tbody>
        </table>
    </div>

    <div style="margin-top:25px; text-align:right;">
        <button onclick="guardarAuditoriaDefinitiva()" style="background:#b91c1c; color:white; border:none; padding:12px 25px; border-radius:8px; font-size:16px; font-weight:bold; cursor:pointer; box-shadow:0 4px 6px rgba(220, 38, 38, 0.2);">
            Guardar Cambios en Base de Datos
        </button>
    </div>
    `}
    ${esApartado ? `
    <div style="margin-top:15px; padding:12px 16px; background:#f0f9ff; border:1px solid #bae6fd; border-radius:8px; color:#075985; font-size:12px;">
        ℹ️ Los apartados no tienen tabla de pagarés. Las correcciones de enganche y abonos de arriba se guardan de inmediato al confirmarlas, no requieren un botón adicional.
    </div>
    ` : ''}
    `;

    document.getElementById("auditContenedorDatos").innerHTML = html;
}

function agregarPagareAuditoria() {
    const cuenta = window._auditCuentaActual;
    const nuevoIndex = window._auditPagaresActuales.length + 1;
    
    // Crear un pagaré vacío asociado a la cuenta actual
    window._auditPagaresActuales.push({
        id: Date.now() + Math.floor(Math.random() * 1000), // Generar ID único
        folio: cuenta.folio,
        clienteId: cuenta.clienteId || cuenta.id,
        numeroPagere: `${cuenta.folio}-${nuevoIndex}/${nuevoIndex}`,
        fechaVencimiento: window.localISO(new Date()),
        monto: 0,
        estado: "Pendiente"
    });
    
    dibujarFormularioAuditoria();
}

function eliminarPagareAuditoria(index) {
    if(!confirm("¿Estás seguro de eliminar este pagaré? Esta acción no se puede deshacer si guardas los cambios.")) return;
    window._auditPagaresActuales.splice(index, 1);
    dibujarFormularioAuditoria();
}

function guardarAuditoriaDefinitiva() {
    if(!confirm("ADVERTENCIA: Estás a punto de reescribir los datos de esta venta y sus pagarés. ¿Continuar?")) return;

    const folio = window._auditCuentaActual.folio;
    
    let cuentas = StorageService.get("cuentasPorCobrar", []);
    let pagaresSistema = StorageService.get("pagaresSistema", []);

    // 1. RECALCULAR EL SALDO Y ESTADO DE LA CUENTA
    let saldoPendienteReal = window._auditPagaresActuales.reduce((sum, p) => {
        if (p.estado === 'Pendiente') return sum + Number(p.monto || 0);
        if (p.estado === 'Parcial') return sum + Math.max(0, Number(p.monto || 0) - Number(p.montoAbonado || 0));
        return sum;
    }, 0);

    const indexCuenta = cuentas.findIndex(c => String(c.folio).toUpperCase() === String(folio).toUpperCase());
    if(indexCuenta !== -1) {
        const nuevaFechaVenta = document.getElementById("auditFechaVenta").value;
        if(nuevaFechaVenta) {
            cuentas[indexCuenta].fechaVenta = window.localISO ? window.localISO(nuevaFechaVenta + "T12:00:00") : new Date(nuevaFechaVenta + "T12:00:00").toISOString();
        }
        cuentas[indexCuenta].saldoActual = saldoPendienteReal;
        if (saldoPendienteReal <= 0.01) {
            cuentas[indexCuenta].estado = "Saldado";
        } else if (cuentas[indexCuenta].estado === "Saldado") {
            cuentas[indexCuenta].estado = "Pendiente"; // Revivir si le agregaron deuda
        }
    }

    // 2. REESCRIBIR PAGARÉS
    pagaresSistema = pagaresSistema.filter(p => String(p.folio).toUpperCase() !== String(folio).toUpperCase());
    pagaresSistema = pagaresSistema.concat(window._auditPagaresActuales);

    StorageService.set("cuentasPorCobrar", cuentas);
    StorageService.set("pagaresSistema", pagaresSistema);

    alert("Cambios de auditoría guardados exitosamente. El Estado de Cuenta ha sido actualizado.");
    
    document.querySelector('[data-modal="auditoria-cxc"]').remove();
    if(typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
}
// ===== GENERADOR DE DOCUMENTO DE ENTREGA (SOLO CON SALIDA REAL DE INVENTARIO) =====
function generarValeEntrega(datosVenta, articulosAEntregar, opciones = {}) {
    if (!articulosAEntregar || articulosAEntregar.length === 0) {
        alert("No hay mercancía para documentar en esta entrega.");
        return null;
    }

    const folioVenta = datosVenta.folio || datosVenta.folioVenta || datosVenta.folioSalida || "S/F";
    const fechaIso = opciones.fechaIso || datosVenta.fechaIso || window.localISO?.(new Date()) || new Date().toISOString();
    const fechaEntrega = opciones.fechaEntrega || datosVenta.fecha || (window.formatearFechaMX ? window.formatearFechaMX(new Date(fechaIso)) : new Date(fechaIso).toLocaleString("es-MX"));
    const folioDocumento = opciones.folioDocumento || datosVenta.folioDocumento || (window.generarFolioSistema ? window.generarFolioSistema("ENT") : `ENT-TMP-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`);
    const cliente = datosVenta.cliente || {};
    const receptorNombre = opciones.receptorNombre || datosVenta.receptorNombre || cliente.nombre || "";
    const identificacionReceptor = opciones.identificacionReceptor || datosVenta.identificacionReceptor || "";
    const observaciones = opciones.observaciones || datosVenta.observaciones || "";
    const entregadoPor = opciones.entregadoPor || datosVenta.entregadoPor || window._vendedorSeleccionado?.nombre || "";
    const estatusEntrega = opciones.estatusEntrega || datosVenta.estatusEntrega || "Entrega";

    const articulosDoc = articulosAEntregar.map(art => ({
        productoId: art.productoId || art.id || null,
        nombre: art.nombre || "Producto",
        colorElegido: art.colorElegido || art.color || "",
        ubicacionElegida: art.ubicacionElegida || art.ubicacion || "",
        cantidad: Number(art.cantidad || 1)
    }));

    const documento = {
        id: opciones.id || Date.now(),
        tipoDocumento: "entrega_mcia",
        origen: opciones.origen || "salida_inventario_venta",
        folioDocumento,
        folioVenta,
        fechaEmision: fechaIso,
        fecha: fechaEntrega,
        cliente: {
            id: cliente.id || datosVenta.clienteId || null,
            nombre: cliente.nombre || datosVenta.clienteNombre || "Público General",
            telefono: cliente.telefono || datosVenta.clienteTelefono || "",
            direccion: cliente.direccion || datosVenta.clienteDireccion || "Entrega en tienda"
        },
        metodoPago: datosVenta.metodoPago || datosVenta.metodo || "",
        estatusEntrega,
        receptorNombre,
        identificacionReceptor,
        observaciones,
        entregadoPor,
        articulos: articulosDoc
    };

    if (opciones.registrar !== false) {
        const documentos = StorageService.get("documentosEntrega", []);
        const idx = documentos.findIndex(d => d.folioDocumento === documento.folioDocumento);
        if (idx >= 0) documentos[idx] = documento;
        else documentos.push(documento);
        StorageService.set("documentosEntrega", documentos);
    }

    let listaEntregada = '';
    articulosDoc.forEach(art => {
        listaEntregada += `
            <div style="border-bottom: 1px solid #eee; padding: 5px 0;">
                <div style="display:flex; justify-content:space-between; font-size: 13px;">
                    <span><b>${art.cantidad}x</b> ${_escapeHtml(art.nombre)}</span>
                </div>
                ${art.colorElegido ? `<small style="color:#555;">Color: ${_escapeHtml(art.colorElegido)}</small>` : ''}
                ${art.ubicacionElegida ? `<small style="color:#555; display:block;">Ubicación salida: ${_escapeHtml(art.ubicacionElegida)}</small>` : ''}
            </div>`;
    });

    const htmlVale = `
    <!DOCTYPE html>
    <html lang="es">
    <head>
    <meta charset="UTF-8">
    <style>
        @page { size: 80mm auto; margin: 0; }
        body { 
            font-family: 'Courier New', monospace; 
            width: 72mm; margin: 4mm auto; color: #000; background: #fff;
            line-height: 1.3; font-size: 12px;
        }
        .centro { text-align: center; }
        .negrita { font-weight: bold; }
        .separador { border-top: 1px dashed #000; margin: 10px 0; }
        .caja-conformidad { border: 1px solid #000; padding: 8px; margin: 15px 0; font-size: 10px; text-align: justify; }
        .bloque { font-size: 10.5px; line-height: 1.35; }
        .no-print { background: #f0f0f0; padding: 10px; text-align: center; margin-bottom: 10px; }
        @media print { .no-print { display: none; } }
    </style>
    </head>
    <body>
    <div id="ticket-contenido">
        <div class="no-print">
            <button onclick="window.print()" style="padding:10px 20px; font-weight:bold; cursor:pointer;">IMPRIMIR COMPROBANTE</button>
        </div>

        <div class="centro">
            <img src="img/Logo.svg" style="width:60px; height:60px; object-fit:contain;" onerror="this.outerHTML='<span style=\\'font-size:32px;\\'></span>'">
            <div class="negrita" style="font-size:16px;">MI PUEBLITO</div>
            <div class="negrita">COMPROBANTE DE ENTREGA DE MERCANCÍA</div>
            <div style="font-size:10px;">Doc: ${_escapeHtml(folioDocumento)}</div>
            <div style="font-size:10px;">${_escapeHtml(fechaEntrega)}</div>
        </div>

        <div class="separador"></div>

        <div>
            <b>VENTA REF: ${_escapeHtml(folioVenta)}</b><br>
            TIPO: ${_escapeHtml(estatusEntrega)}<br>
            CLIENTE: ${_escapeHtml(documento.cliente.nombre)}<br>
            ${documento.cliente.telefono ? `TEL: ${_escapeHtml(documento.cliente.telefono)}<br>` : ''}
            DIRECCIN: ${_escapeHtml(documento.cliente.direccion)}
        </div>

        <div class="separador"></div>
        <div class="centro negrita" style="font-size:11px;">MERCANCÍA QUE RECIBE:</div>
        <div style="margin-top:10px;">
            ${listaEntregada}
        </div>

        <div class="caja-conformidad">
            <b>DECLARACIN DE CONFORMIDAD:</b><br>
            Recibí de entera conformidad la mercancía arriba descrita. Manifiesto que fue revisada al momento de la entrega, que corresponde a la venta referida y que se entrega en condiciones físicas aceptadas. A partir de esta recepción asumo la custodia, uso y cuidado ordinario del mueble. Las garantías aplican conforme a política de tienda y no cubren mal uso, humedad, golpes, maniobras ajenas o traslados posteriores realizados por terceros.
        </div>

        <div class="bloque">
            <b>Receptor:</b> ${_escapeHtml(receptorNombre || "________________________")}<br>
            <b>Identificación:</b> ${_escapeHtml(identificacionReceptor || "________________________")}<br>
            <b>Entregó:</b> ${_escapeHtml(entregadoPor || "________________________")}<br>
            ${observaciones ? `<b>Observaciones:</b> ${_escapeHtml(observaciones)}<br>` : ''}
        </div>

        <div style="margin-top:40px; text-align:center;">
            <div style="border-top: 1px solid #000; width: 80%; margin: 0 auto;"></div>
            <div class="negrita" style="font-size:10px; margin-top:5px;">FIRMA DEL CLIENTE</div>
            <div style="font-size:9px;">DNI/Identificación: ________________</div>
        </div>

        <div style="margin-top:30px; text-align:center;">
            <div style="border-top: 1px solid #000; width: 60%; margin: 0 auto;"></div>
            <div style="font-size:9px; margin-top:5px;">ENTREGADO POR (Personal)</div>
        </div>

        <div class="centro" style="margin-top:30px; font-size:9px;">
            *** Documento generado únicamente por salida de inventario ***<br>
            Mueblería Mi Pueblito
        </div>
    </div>
    </body>
    </html>`;

    if (window.TicketService?.openHtml) {
        window.TicketService.openHtml(htmlVale, { title: `Entrega ${documento.folioDocumento || folio}`, filename: `entrega_${documento.folioDocumento || folio}` });
        return documento;
    }
    const win = window.open('', '_blank');
    if (!win) {
        alert("El comprobante de entrega se registró, pero el navegador bloqueó la ventana emergente.");
        return documento;
    }
    win.document.write(htmlVale);
    win.document.close();
    win.focus();
    return documento;
}

// ============================================================
// MOTOR DE AUDITORÍA FINANCIERA Y BUSCADOR CXC
// ============================================================

window.abrirBuscadorVentasCxC = function(inputIdDestino) {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const apartados = StorageService.get("apartados", []);

    const filas = cuentas.map(c => {
        // Formateamos la fecha
        const fechaFmt = c.fechaVenta ? (window.formatearFechaCortaMX ? window.formatearFechaCortaMX(c.fechaVenta) : c.fechaVenta) : '-';
        
        // Creamos un resumen de los artículos vendidos
        const resumenArticulos = (c.articulos || []).map(a => a.nombre).join(', ');

        return `
        <tr style="border-bottom:1px solid #e5e7eb; cursor:pointer;" onclick="seleccionarFolioAuditoria('${c.folio}', '${inputIdDestino}')" class="fila-busqueda-audit">
            <td style="padding:12px; font-weight:bold; color:#1e40af;">${c.folio}</td>
            <td style="padding:12px;">
                <div style="font-weight:bold;">${c.nombre}</div>
                <div style="font-size:11px; color:#64748b;">${fechaFmt}</div>
            </td>
            <td style="padding:12px; max-width:250px;">
                <div style="font-size:12px; color:#4b5563; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${resumenArticulos}">
                    ${resumenArticulos || '<span style="color:#9ca3af; font-style:italic;">Sin detalle</span>'}
                </div>
            </td>
            <td style="padding:12px; text-align:right; font-weight:bold; color:#16a34a;">
                ${_cxcDinero(c.totalContadoOriginal)}
            </td>
        </tr>`;
    }).join('');

    const filasApartados = apartados.map(a => {
        const fechaFmt = a.fechaApartado ? (window.formatearFechaCortaMX ? window.formatearFechaCortaMX(a.fechaApartado) : a.fechaApartado) : '-';
        const nombreCliente = (typeof _apartadoNombreCliente === 'function') ? _apartadoNombreCliente(a) : (a.clienteNombre || 'Cliente');
        const resumenArticulos = (a.articulos || []).map(x => x.nombre).join(', ');

        return `
        <tr style="border-bottom:1px solid #e5e7eb; cursor:pointer;" onclick="seleccionarFolioAuditoria('${a.folio}', '${inputIdDestino}')" class="fila-busqueda-audit">
            <td style="padding:12px; font-weight:bold; color:#1e40af;">${a.folio}
                <span style="display:inline-block; margin-left:6px; padding:1px 6px; background:#fef3c7; color:#92400e; border-radius:4px; font-size:10px; font-weight:bold; vertical-align:middle;">APARTADO</span>
            </td>
            <td style="padding:12px;">
                <div style="font-weight:bold;">${nombreCliente}</div>
                <div style="font-size:11px; color:#64748b;">${fechaFmt}</div>
            </td>
            <td style="padding:12px; max-width:250px;">
                <div style="font-size:12px; color:#4b5563; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${resumenArticulos}">
                    ${resumenArticulos || '<span style="color:#9ca3af; font-style:italic;">Sin detalle</span>'}
                </div>
            </td>
            <td style="padding:12px; text-align:right; font-weight:bold; color:#16a34a;">
                ${dinero(a.importeApartado || a.total || 0)}
            </td>
        </tr>`;
    }).join('');

    const filasCombinadas = filas + filasApartados;

    const html = `
    <div data-modal="buscador-folios" style="position:fixed; inset:0; background:rgba(15,23,42,0.8); z-index:10000; display:flex; justify-content:center; align-items:flex-start; padding-top:50px; backdrop-filter:blur(4px);">
        <div style="background:white; padding:25px; border-radius:12px; width:100%; max-width:850px; box-shadow:0 25px 50px -12px rgba(0,0,0,0.4);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px;">
                <h3 style="margin:0; color:#1e40af; font-size:20px;">Seleccionar Venta para Auditoría</h3>
                <button onclick="document.querySelector('[data-modal=\\'buscador-folios\\']').remove()" style="background:none; border:none; font-size:24px; cursor:pointer; color:#9ca3af;">S"</button>
            </div>
            
            <input type="text" id="inputFiltroAudit" onkeyup="filtrarTablaAuditoria()" placeholder="} Escribe nombre, folio o artículo..." style="width:100%; padding:14px; border:2px solid #3b82f6; border-radius:8px; font-size:16px; margin-bottom:15px; box-sizing:border-box; outline:none; box-shadow:0 2px 4px rgba(59,130,246,0.1);">
            
            <div style="max-height:500px; overflow-y:auto; border:1px solid #e5e7eb; border-radius:8px;">
                <table style="width:100%; border-collapse:collapse; font-size:14px;">
                    <thead style="position:sticky; top:0; background:#f8fafc; z-index:2; box-shadow:0 1px 2px rgba(0,0,0,0.1);">
                        <tr>
                            <th style="padding:12px; text-align:left; color:#475569;">Folio</th>
                            <th style="padding:12px; text-align:left; color:#475569;">Cliente / Fecha</th>
                            <th style="padding:12px; text-align:left; color:#475569;">Artículos Vendidos</th>
                            <th style="padding:12px; text-align:right; color:#475569;">Importe</th>
                        </tr>
                    </thead>
                    <tbody id="tablaBuscadorAudit">
                        ${filasCombinadas || '<tr><td colspan="4" style="text-align:center; padding:30px; color:#94a3b8;">No se encontraron cuentas ni apartados registrados.</td></tr>'}
                    </tbody>
                </table>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
    setTimeout(() => document.getElementById('inputFiltroAudit').focus(), 100);
};

window.seleccionarFolioAuditoria = function(folio, inputIdDestino) {
    const input = document.getElementById(inputIdDestino);
    if(input) {
        input.value = folio;
        const btnOculto = document.getElementById('btnHiddenBuscarAudit');
        if(btnOculto) btnOculto.click();
    }
    document.querySelector('[data-modal="buscador-folios"]').remove();
};

window.filtrarTablaAuditoria = function() {
    const texto = document.getElementById('inputFiltroAudit').value.toLowerCase();
    const filas = document.querySelectorAll('.fila-busqueda-audit');
    filas.forEach(f => {
        const contenido = f.textContent.toLowerCase();
        f.style.display = contenido.includes(texto) ? '' : 'none';
    });
};

window.auditarCambioPagareEnMemoria = function(index, nuevoEstado, estadoAnterior) {
    const p = window._auditPagaresActuales[index];
    if (estadoAnterior === nuevoEstado) return;

    if ((estadoAnterior === "Pagado" || estadoAnterior === "Parcial") && (nuevoEstado === "Pendiente" || nuevoEstado === "Cancelado")) {
        const montoDevolver = p.montoAbonado || p.monto || 0;
        
        const html = `
        <div data-modal="auditoria-finanzas" style="position:fixed; inset:0; background:rgba(0,0,0,0.7); z-index:10000; display:flex; justify-content:center; align-items:center;">
            <div style="background:white; padding:25px; border-radius:12px; width:450px;">
                <h3 style="color:#dc2626; margin-top:0;">Reverso de Cobranza</h3>
                <p style="color:#4b5563; font-size:14px; margin-bottom:10px;">Estás cancelando el pago de <b>${_cxcDinero(montoDevolver)}</b> del pagaré <b>${p.numeroPagere || p.folio}</b>.</p>
                <p style="color:#dc2626; font-weight:bold; font-size:13px; margin-bottom:15px;">Este dinero se RESTARÁ de tu flujo de caja de inmediato.</p>
                
                <label style="display:block; margin-bottom:8px; font-size:12px; font-weight:bold; color:#374151;">¿DE QU0 CUENTA SE DESCUENTA ESTE DINERO?</label>
                ${window._buildSelectorCuentas ? window._buildSelectorCuentas('auditoriaCuentaSelect', false) : '<select id="auditoriaCuentaSelect" style="width:100%; padding:10px; border-radius:6px;"><option value="efectivo">Efectivo</option></select>'}
                
                <div style="display:flex; gap:10px; margin-top:25px;">
                    <button onclick="ejecutarCambioFinancieroEnMemoria(${index}, '${nuevoEstado}', ${montoDevolver}, 'egreso')" style="flex:2; padding:12px; background:#dc2626; color:white; border:none; border-radius:6px; font-weight:bold; cursor:pointer;">Confirmar Reverso</button>
                    <button onclick="cancelarAuditoriaCxC(${index}, '${estadoAnterior}')" style="flex:1; padding:12px; background:#6b7280; color:white; border:none; border-radius:6px; cursor:pointer;">Cancelar</button>
                </div>
            </div>
        </div>`;
        document.body.insertAdjacentHTML('beforeend', html);
    }
    else if ((estadoAnterior === "Pendiente" || estadoAnterior === "Cancelado") && nuevoEstado === "Pagado") {
        const montoCobrar = p.monto || 0;
        
        const html = `
        <div data-modal="auditoria-finanzas" style="position:fixed; inset:0; background:rgba(0,0,0,0.7); z-index:10000; display:flex; justify-content:center; align-items:center;">
            <div style="background:white; padding:25px; border-radius:12px; width:450px;">
                <h3 style="color:#059669; margin-top:0;">Ingreso de Cobranza</h3>
                <p style="color:#4b5563; font-size:14px; margin-bottom:10px;">Estás marcando como pagado el pagaré <b>${p.numeroPagere || p.folio}</b>.</p>
                <p style="color:#059669; font-weight:bold; font-size:13px; margin-bottom:15px;">Se SUMARÁN <b>${_cxcDinero(montoCobrar)}</b> a tu flujo de caja de inmediato.</p>
                
                <label style="display:block; margin-bottom:8px; font-size:12px; font-weight:bold; color:#374151;">¿A QU0 CUENTA INGRESA ESTE DINERO?</label>
                ${window._buildSelectorCuentas ? window._buildSelectorCuentas('auditoriaCuentaSelect', false) : '<select id="auditoriaCuentaSelect" style="width:100%; padding:10px; border-radius:6px;"><option value="efectivo">Efectivo</option></select>'}
                
                <div style="display:flex; gap:10px; margin-top:25px;">
                    <button onclick="ejecutarCambioFinancieroEnMemoria(${index}, '${nuevoEstado}', ${montoCobrar}, 'ingreso')" style="flex:2; padding:12px; background:#059669; color:white; border:none; border-radius:6px; font-weight:bold; cursor:pointer;">Confirmar Ingreso</button>
                    <button onclick="cancelarAuditoriaCxC(${index}, '${estadoAnterior}')" style="flex:1; padding:12px; background:#6b7280; color:white; border:none; border-radius:6px; cursor:pointer;">Cancelar</button>
                </div>
            </div>
        </div>`;
        document.body.insertAdjacentHTML('beforeend', html);
    }
    else {
        p.estado = nuevoEstado;
        dibujarFormularioAuditoria();
    }
};

window.ejecutarCambioFinancieroEnMemoria = function(index, nuevoEstado, monto, tipo) {
    const p = window._auditPagaresActuales[index];
    const selCuenta = document.getElementById("auditoriaCuentaSelect");
    const cuentaId = selCuenta ? selCuenta.value : 'efectivo';
    const etiquetaCuenta = selCuenta && selCuenta.selectedIndex >= 0 ? selCuenta.options[selCuenta.selectedIndex].text : 'Efectivo';

    // 🛡️ Nada de esto se persiste todavía (el pagaré queda editado solo en
    // memoria hasta que se presiona "GUARDAR CAMBIOS"), así que si el
    // movimiento de caja falla no tiene sentido continuar: abortamos ANTES
    // de tocar p.estado/montoAbonado/fechaAbono. Antes, si _egresarCuenta o
    // _ingresarCuenta fallaban (o ni siquiera existían como función),
    // p.estado igual se sobrescribía al final —la propia herramienta
    // pensada para corregir descuadres de caja terminaba causando uno—.
    if (tipo === 'egreso') {
        if (typeof window._egresarCuenta !== 'function') {
            alert("No se pudo registrar el reverso: el módulo de caja no está disponible. Nada se aplicó.");
            return;
        }
        const _egresoOkAudit = window._egresarCuenta({
            monto: monto, cuentaId: cuentaId, etiqueta: etiquetaCuenta,
            concepto: `Reverso por Auditoría - Pagaré ${p.numeroPagere || p.folio}`,
            referencia: `REV-AUDIT-${p.folio}`
        });
        if (!_egresoOkAudit) {
            alert(`No se pudo registrar el egreso de caja para "${etiquetaCuenta || cuentaId}".\n\nEl reverso NO se aplicó al pagaré. Verifica que esa cuenta exista.`);
            return;
        }
        p.montoAbonado = 0;
        p.fechaAbono = null;
    }
    else if (tipo === 'ingreso') {
        if (typeof window._ingresarCuenta !== 'function') {
            alert("No se pudo registrar el cobro: el módulo de caja no está disponible. Nada se aplicó.");
            return;
        }
        const _ingresoOkAudit = window._ingresarCuenta({
            monto: monto, cuentaId: cuentaId, etiqueta: etiquetaCuenta,
            concepto: `Cobro por Auditoría - Pagaré ${p.numeroPagere || p.folio}`,
            referencia: `COB-AUDIT-${p.folio}`
        });
        if (!_ingresoOkAudit) {
            alert(`No se pudo registrar el ingreso a caja para "${etiquetaCuenta || cuentaId}".\n\nEl cobro NO se aplicó al pagaré. Verifica que esa cuenta exista.`);
            return;
        }
        p.montoAbonado = monto;
        p.fechaAbono = window.localISO ? window.localISO(new Date()) : new Date().toISOString();
    }

    p.estado = nuevoEstado;
    document.querySelector('[data-modal="auditoria-finanzas"]')?.remove();
    alert(`Operación financiera (${tipo.toUpperCase()}) aplicada a ${etiquetaCuenta}.\\n¡NO OLVIDES HACER CLIC EN "GUARDAR CAMBIOS" AL FINAL!`);
    dibujarFormularioAuditoria();
};

window.cancelarAuditoriaCxC = function(index, estadoAnterior) {
    document.querySelector('[data-modal="auditoria-finanzas"]')?.remove();
    window._auditPagaresActuales[index].estado = estadoAnterior;
    dibujarFormularioAuditoria();
};

// =====================================================================
// BUSCADOR UNIFICADO DE REIMPRESIN (CONTADO, CRÉDITO Y APARTADOS)
// =====================================================================

window.renderReimprimirVenta = function() {
    const folioBuscado = document.getElementById('rvFolio').value.toLowerCase().trim();
    const clienteBuscado = document.getElementById('rvCliente').value.toLowerCase().trim();
    const fechaDesde = document.getElementById('rvFechaDesde').value;
    const fechaHasta = document.getElementById('rvFechaHasta').value;
    const montoMin = parseFloat(document.getElementById('rvMontoMin').value) || 0;
    const montoMax = parseFloat(document.getElementById('rvMontoMax').value) || Infinity;
    const tipoDoc = document.getElementById('rvTipoDoc')?.value || 'todos';
    const escJs = v => String(v ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");

    // 1. Extraer documentos reimprimibles.
    const ventas = StorageService.get("ventasRegistradas", [])
        .filter(v => !['credito', 'apartado'].includes(String(v.metodoPago || '').toLowerCase()))
        .map(v => ({...v, _origen: 'contado'}));
    const cuentasCxc = StorageService.get("cuentasPorCobrar", []);
    const apartadosBase = StorageService.get("apartados", []);
    const cxc = cuentasCxc.map(c => ({...c, _origen: 'credito'}));
    const apartados = apartadosBase.map(a => ({...a, _origen: 'apartado'}));
    const abonosCredito = cuentasCxc.flatMap(c => (c.abonos || [])
        .map((ab, index) => ({ ab, index }))
        .filter(({ ab }) => !ab.cancelado && !ab.canceladoPorVenta && !ab.canceladoPorApartado)
        .map(({ ab, index }, consecutivo) => ({
            ...ab,
            _origen: 'abono_credito',
            _reimpresionFolio: `${c.folio}||${index}`,
            folio: `ABONO-${c.folio}-${consecutivo + 1}`,
            folioVenta: c.folio,
            clienteNombre: c.nombre || c.clienteNombre || '',
            fecha: ab.fechaAbonoIso || ab.fechaAbono || ab.fecha || ab.fechaIso || '',
            total: Number(ab.monto || ab.montoAbonado || 0)
        })));
    const abonosApartado = apartadosBase.flatMap(a => (a.abonos || [])
        .map((ab, index) => ({ ab, index }))
        .filter(({ ab }) => !ab.cancelado && !ab.anulado)
        .map(({ ab, index }, consecutivo) => ({
            ...ab,
            _origen: 'abono_apartado',
            _reimpresionFolio: `${a.folio}||${index}`,
            folio: `ABONO-${a.folio}-${consecutivo + 1}`,
            folioVenta: a.folio,
            clienteNombre: a.clienteNombre || '',
            fecha: ab.fechaAbono || ab.fecha || ab.fechaAbonoIso || '',
            total: Number(ab.monto || ab.montoAbonado || 0)
        })));
    const entregas = StorageService.get("documentosEntrega", []).map(d => ({
        ...d,
        _origen: 'entrega_mcia',
        folio: d.folioDocumento,
        clienteNombre: d.cliente?.nombre || d.clienteNombre || '',
        fecha: d.fechaEmision || d.fecha,
        total: 0
    }));
    const devoluciones = StorageService.get("documentosCancelacion", []).map(d => ({
        ...d,
        _origen: 'devolucion_cancelacion',
        folio: d.folioDocumento,
        clienteNombre: d.clienteNombre || '',
        fecha: d.fechaEmision || d.fecha,
        total: d.monto || 0
    }));

    // 2. Unificar todo en una sola lista maestra
    let todo = [...ventas, ...cxc, ...apartados, ...abonosCredito, ...abonosApartado, ...entregas, ...devoluciones];

    // 3. Aplicar Filtros de Búsqueda
    let filtrados = todo.filter(item => {
        const folio = String(item.folio || '').toLowerCase();
        const folioVenta = String(item.folioVenta || '').toLowerCase();
        const cliente = String(item.cliente?.nombre || item.clienteNombre || item.nombre || '').toLowerCase();
        const fecha = String(item.fechaVenta || item.fechaApartado || item.fechaEmision || item.fecha || '');
        const total = item.total || item.totalContadoOriginal || item.importeApartado || 0;

        if (tipoDoc !== 'todos' && item._origen !== tipoDoc) return false;
        if (folioBuscado && !folio.includes(folioBuscado) && !folioVenta.includes(folioBuscado)) return false;
        if (clienteBuscado && !cliente.includes(clienteBuscado)) return false;
        if (fechaDesde && fecha.split('T')[0] < fechaDesde) return false;
        if (fechaHasta && fecha.split('T')[0] > fechaHasta) return false;
        if (total < montoMin) return false;
        if (montoMax !== Infinity && total > montoMax) return false;

        return true;
    });

    // 4. Ordenar de lo más reciente a lo más viejo
    filtrados.sort((a, b) => {
        const fa = new Date(a.fechaVenta || a.fechaApartado || a.fechaEmision || a.fecha || 0);
        const fb = new Date(b.fechaVenta || b.fechaApartado || b.fechaEmision || b.fecha || 0);
        return fa - fb;
    });

    // 5. Dibujar la Tabla
    const cont = document.getElementById('contenidoReimprimirVenta');
    if (filtrados.length === 0) {
        cont.innerHTML = '<div style="padding:20px; text-align:center; color:#6b7280; background:white; border-radius:8px;">No se encontraron registros con esos filtros en ninguna categoría.</div>';
        return;
    }

    const fmtDinero = (m) => '$' + Number(m || 0).toLocaleString('es-MX', {minimumFractionDigits:2});
    let html = '<table class="tabla-admin" style="width:100%;"><thead><tr><th>Folio</th><th>Fecha</th><th>Cliente</th><th>Tipo</th><th>Total</th><th style="text-align:center;">Acción</th></tr></thead><tbody>';
    
    filtrados.forEach(item => {
        const folio = item.folio || 'S/F';
        let fechaLimpia = String(item.fechaVenta || item.fechaApartado || item.fechaEmision || item.fecha || '');
        if(fechaLimpia.includes('T')) fechaLimpia = fechaLimpia.split('T')[0];
        
        const cliente = item.cliente?.nombre || item.clienteNombre || item.nombre || 'Desconocido';
        const total = item.total || item.totalContadoOriginal || item.importeApartado || 0;
        const etiquetas = { contado: 'CONTADO', credito: 'CRÉDITO', apartado: 'APARTADO', abono_credito: 'ABONO CREDITO', abono_apartado: 'ABONO APARTADO', entrega_mcia: 'ENTREGA MCIA', devolucion_cancelacion: 'DEVOLUCION' };
        const tipo = etiquetas[item._origen] || item._origen.toUpperCase();
        
        let colorTipo = '#6b7280';
        if (item._origen === 'contado') colorTipo = '#16a34a'; // Verde
        if (item._origen === 'credito') colorTipo = '#2563eb'; // Azul
        if (item._origen === 'apartado') colorTipo = '#7c3aed'; // Morado
        if (item._origen === 'abono_credito' || item._origen === 'abono_apartado') colorTipo = '#0f766e'; // Teal
        if (item._origen === 'entrega_mcia') colorTipo = '#0f766e'; // Teal

        const tieneEnganche = (item._origen === 'credito' || item._origen === 'apartado');
        const folioReimpresion = item._reimpresionFolio || folio;
        const botonesAccion = `
            <button onclick="reimprimirConAutorizacion('${escJs(folioReimpresion)}', '${escJs(item._origen)}')"
                    style="background:#475569; color:white; border:none; padding:7px 11px; border-radius:6px; cursor:pointer; font-weight:bold; box-shadow:0 2px 4px rgba(0,0,0,0.1); font-size:12px;">
                🖨️ Ticket
            </button>
            ${tieneEnganche ? `
            <button onclick="reimprimirConAutorizacion('${escJs(folio)}', 'enganche')"
                    style="background:#0f766e; color:white; border:none; padding:7px 11px; border-radius:6px; cursor:pointer; font-weight:bold; box-shadow:0 2px 4px rgba(0,0,0,0.1); font-size:12px; margin-left:4px;">
                🖨️ Enganche
            </button>` : ''}`;

        html += `<tr>
            <td><strong>${folio}</strong>${item.folioVenta ? `<br><small style="color:#64748b;">Venta: ${item.folioVenta}</small>` : ''}</td>
            <td>${fechaLimpia}</td>
            <td>${cliente}</td>
            <td><span style="background:${colorTipo}; color:white; padding:4px 8px; border-radius:6px; font-size:11px; font-weight:bold;">${tipo}</span></td>
            <td>${fmtDinero(total)}</td>
            <td style="text-align:center;">${botonesAccion}</td>
        </tr>`;
    });
    
    html += '</tbody></table>';
    cont.innerHTML = html;
};

window.limpiarFiltrosReimpresion = function() {
    document.getElementById('rvFolio').value = '';
    document.getElementById('rvCliente').value = '';
    document.getElementById('rvFechaDesde').value = '';
    document.getElementById('rvFechaHasta').value = '';
    document.getElementById('rvMontoMin').value = '';
    document.getElementById('rvMontoMax').value = '';
    const tipoDoc = document.getElementById('rvTipoDoc');
    if (tipoDoc) tipoDoc.value = 'todos';
    renderReimprimirVenta();
};

window.reimprimirFolioUnificado = function(folio, origen) {
    const parseAbonoKey = () => {
        const partes = String(folio || '').split('||');
        return { folioBase: partes[0] || '', index: Number(partes[1] || 0) };
    };

    if (origen === 'abono_credito') {
        const { folioBase, index } = parseAbonoKey();
        if (typeof window.reimprimirTicketAbono !== 'function') {
            return alert("No esta disponible la reimpresion de abonos de credito.");
        }
        window.reimprimirTicketAbono(folioBase, index);
        return;
    }

    if (origen === 'abono_apartado') {
        const { folioBase, index } = parseAbonoKey();
        const apartados = StorageService.get("apartados", []);
        const ap = apartados.find(a => a.folio === folioBase);
        if (!ap) return alert("No se encontro el apartado del abono.");
        const abono = (ap.abonos || [])[index];
        if (!abono) return alert("No se encontro el abono del apartado.");
        if (typeof window.imprimirTicketAbonoApartado !== 'function') {
            return alert("No esta disponible la reimpresion de abonos de apartado.");
        }
        // 🛡️ El recibo debe mostrar el saldo que quedó JUSTO DESPUÉS de este abono (no el saldo de
        // hoy), más el abono anterior y el número de pago, igual que al imprimirlo por primera vez.
        // El orden es por fecha real (no por posición del arreglo). Si el abono está cancelado (no
        // entra en los vigentes) se conserva el comportamiento anterior.
        let apReimp = ap;
        let opcionesReimp = {};
        if (typeof window._apartadoAbonosVigentesOrdenados === 'function') {
            const ordenados = window._apartadoAbonosVigentesOrdenados(ap);
            const pos = ordenados.indexOf(abono);
            if (pos >= 0) {
                const pagadoHastaAqui = (Number(ap.enganche || 0) || 0) +
                    ordenados.slice(0, pos + 1).reduce((t, x) => t + (Number(x.monto) || 0), 0);
                const saldoDespues = Math.max(0, (Number(ap.importeApartado || ap.total || 0) || 0) - pagadoHastaAqui);
                apReimp = { ...ap, saldoPendiente: saldoDespues };
                const ant = pos > 0 ? ordenados[pos - 1] : null;
                opcionesReimp = {
                    abonoAnterior: ant ? { monto: Number(ant.monto || 0), fecha: ant.fechaAbono || ant.fecha || '' } : null,
                    numeroDePago: pos + 1
                };
            }
        }
        window.imprimirTicketAbonoApartado(
            apReimp,
            Number(abono.monto || abono.montoAbonado || 0),
            abono.etiquetaCuenta || abono.cuentaId || 'Caja',
            abono.fechaAbono || abono.fecha || abono.fechaAbonoIso,
            opcionesReimp
        );
        return;
    }

    if (origen === 'devolucion_cancelacion') {
        const docs = StorageService.get("documentosCancelacion", []);
        const doc = docs.find(d => d.folioDocumento === folio);
        if (!doc) return alert("No se encontro el comprobante de devolucion.");
        generarComprobanteDevolucionCancelacion({
            tipo: doc.tipo,
            referencia: doc.referencia,
            clienteNombre: doc.clienteNombre,
            monto: doc.monto,
            cuenta: doc.cuenta,
            motivo: doc.motivo,
            folioDoc: doc.folioDocumento,
            fechaIso: doc.fechaEmision,
            registrar: false
        });
        return;
    }

    if (origen === 'entrega_mcia') {
        const docs = StorageService.get("documentosEntrega", []);
        const doc = docs.find(d => d.folioDocumento === folio);
        if (!doc) return alert("No se encontró el documento de entrega.");
        if (typeof generarValeEntrega === 'function') {
            generarValeEntrega(doc, doc.articulos || [], {
                registrar: false,
                id: doc.id,
                folioDocumento: doc.folioDocumento,
                fechaIso: doc.fechaEmision,
                fechaEntrega: doc.fecha,
                estatusEntrega: doc.estatusEntrega,
                receptorNombre: doc.receptorNombre,
                identificacionReceptor: doc.identificacionReceptor,
                observaciones: doc.observaciones,
                entregadoPor: doc.entregadoPor
            });
        }
        return;
    }

    if (origen === 'apartado') {
        const apartados = StorageService.get("apartados", []);
        const ap = apartados.find(a => a.folio === folio);
        if (!ap) return alert("No se encontró el apartado en la base de datos.");
        
        // Reconstruimos el paquete de datos para engañar y alimentar a tu generador de tickets térmicos
        const datosVenta = {
            folio: ap.folio,
            fecha: ap.fechaApartado,
            cliente: { nombre: ap.clienteNombre, id: ap.clienteId },
            articulos: ap.articulos || [],
            total: ap.importeApartado,
            enganche: ap.enganche,
            saldoPendiente: ap.saldoPendiente,
            apartadoFechaCompromiso: ap.fechaCompromiso || null,
            apartadoCondiciones: ap.condiciones || null,
            metodo: 'apartado', // Esto asegura que salga la leyenda legal de almacenaje
            vendedorNombre: ap.vendedorNombre || 'N/A'
        };
        
        if (typeof generarTicketMediaHoja === 'function') generarTicketMediaHoja(datosVenta);
        else alert("La función de impresión de tickets no está disponible.");

    } else if (origen === 'credito') {
        const cxc = StorageService.get("cuentasPorCobrar", []);
        const c = cxc.find(x => x.folio === folio);
        if (!c) return alert("No se encontró el crédito.");
        
        const datosVenta = {
            folio: c.folio,
            fecha: c.fechaVenta,
            cliente: { nombre: c.nombre, direccion: c.direccion, telefono: c.telefono, id: c.clienteId },
            articulos: c.articulos || [],
            total: c.totalContadoOriginal,
            enganche: c.engancheRecibido,
            saldoPendiente: c.saldoActual,
            plan: c.plan,
            periodicidad: c.periodicidad,
            metodo: 'credito',
            vendedorNombre: c.vendedorNombre || 'N/A'
        };
        if (typeof generarTicketMediaHoja === 'function') generarTicketMediaHoja(datosVenta);

    } else { // Venta de contado / transferencia
        const ventas = StorageService.get("ventasRegistradas", []);
        const v = ventas.find(x => x.folio === folio);
        if (!v) return alert("No se encontró la venta de contado.");
        if (typeof generarTicketMediaHoja === 'function') generarTicketMediaHoja(v);
    }
};

// ===============================================================
// BVEDA DE AUTORIZACIONES (MAKER-CHECKER) - MOTOR REPARADO V2
// ===============================================================

// 1. PANEL PRINCIPAL DE LA VISTA (Mantiene tu estructura limpia)
// Total de pendientes en la Bóveda (ventas + abonos + cambios de cliente). Lo usa el botón de celular.
// Registros que quedaron truncados (sin cliente, importe ni folio): no se pueden autorizar y se
// apartan de los pendientes reales. Se descartan con limpiarRegistrosIncompletosBoveda().
function _bovedaEsObjetoValido(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
function _bovedaEsVentaIncompleta(v) {
    if (!_bovedaEsObjetoValido(v)) return true;
    const tieneArgs = Array.isArray(v.args) && v.args.length > 0;
    return !v.datosVenta && !tieneArgs && !v.clienteNombre && !(Number(v.totalVenta) > 0) && !v.idCuarentena && !v.folio;
}
function _bovedaEsAbonoIncompleto(a) {
    if (!_bovedaEsObjetoValido(a)) return true;
    return !a.folioCXC && !a.folioApartado && !(Number(a.montoAbonado) > 0) && !a.clienteNombre;
}
function _bovedaEsSolicitudIncompleta(s) {
    if (!_bovedaEsObjetoValido(s)) return true;
    return !s.clienteId && !s.clienteNombre && !s.antes && !s.despues && !(Array.isArray(s.cambios) && s.cambios.length);
}
// Descartables = incompletos Y todavía pendientes (los ya resueltos no se tocan).
function _bovedaVentaDescartable(v) { return !_bovedaEsObjetoValido(v) || (_bovedaEsVentaIncompleta(v) && _esSolicitudBovedaPendiente(v)); }
function _bovedaAbonoDescartable(a) { return !_bovedaEsObjetoValido(a) || (_bovedaEsAbonoIncompleto(a) && _esSolicitudBovedaPendiente(a)); }

function _bovedaContarIncompletos() {
    const lista = k => { const l = StorageService.get(k, []); return Array.isArray(l) ? l : []; };
    return lista("ventasPendientes").filter(_bovedaVentaDescartable).length
        + lista("abonosPendientes").filter(_bovedaAbonoDescartable).length
        + lista("solicitudesClientesPendientes").filter(_bovedaEsSolicitudIncompleta).length;
}

window.contarPendientesBoveda = function() {
    const lista = k => { const l = StorageService.get(k, []); return Array.isArray(l) ? l : []; };
    const v = lista("ventasPendientes").filter(x => _bovedaEsObjetoValido(x) && _esSolicitudBovedaPendiente(x) && !_bovedaEsVentaIncompleta(x)).length;
    const a = lista("abonosPendientes").filter(x => _bovedaEsObjetoValido(x) && _esSolicitudBovedaPendiente(x) && !_bovedaEsAbonoIncompleto(x)).length;
    const s = lista("solicitudesClientesPendientes").filter(x => !_bovedaEsSolicitudIncompleta(x)).length;
    return v + a + s;
};

function _authAvisoIncompletosHTML(n, celular) {
    if (!n) return '';
    const esAdminAct = (typeof _esAdmin === 'function' && _esAdmin());
    const boton = esAdminAct ? `<button type="button" class="${celular ? 'aut-aviso-btn' : ''}" onclick="limpiarRegistrosIncompletosBoveda()" style="${celular ? '' : 'margin-top:8px;background:#b45309;color:#fff;border:0;padding:8px 14px;border-radius:6px;font-weight:bold;cursor:pointer;'}">🗑️ Descartar registro${n === 1 ? '' : 's'} incompleto${n === 1 ? '' : 's'}</button>` : '';
    return `<div class="${celular ? 'aut-aviso' : ''}" style="${celular ? '' : 'background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:12px 14px;margin:14px 0;color:#92400e;'}">
        ⚠️ <b>${n} registro${n === 1 ? '' : 's'} incompleto${n === 1 ? '' : 's'}</b> (sin cliente, importe ni folio; seguramente quedaron truncados). No se pueden autorizar y no cuentan como pendientes.
        ${boton ? `<div>${boton}</div>` : ''}
    </div>`;
}

// Descarta de la Bóveda los registros truncados (local + Firebase) y deja copia en la bitácora.
window.limpiarRegistrosIncompletosBoveda = async function() {
    if (!(typeof _esAdmin === 'function' && _esAdmin())) return alert("Solo el administrador puede descartar registros de la Bóveda.");
    const lista = k => { const l = StorageService.get(k, []); return Array.isArray(l) ? l : []; };
    const dv = lista("ventasPendientes").filter(_bovedaVentaDescartable);
    const da = lista("abonosPendientes").filter(_bovedaAbonoDescartable);
    const ds = lista("solicitudesClientesPendientes").filter(_bovedaEsSolicitudIncompleta);
    const total = dv.length + da.length + ds.length;
    if (!total) { alert("No hay registros incompletos por descartar."); return window.renderPanelAutorizaciones && window.renderPanelAutorizaciones(); }

    const detalle = [dv.length ? `• Ventas provisionales: ${dv.length}` : '', da.length ? `• Abonos provisionales: ${da.length}` : '', ds.length ? `• Cambios de cliente: ${ds.length}` : ''].filter(Boolean).join('\n');
    if (!confirm(`Se descartarán ${total} registro(s) incompleto(s):\n\n${detalle}\n\nNo tienen cliente, importe ni folio, así que no hay nada que autorizar con ellos. Se guarda una copia en la bitácora.\n\n¿Continuar?`)) return;

    const resultados = [];
    if (dv.length) resultados.push(await StorageService.removerPorPredicado("ventasPendientes", _bovedaVentaDescartable));
    if (da.length) resultados.push(await StorageService.removerPorPredicado("abonosPendientes", _bovedaAbonoDescartable));
    if (ds.length) resultados.push(await StorageService.removerPorPredicado("solicitudesClientesPendientes", _bovedaEsSolicitudIncompleta));

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'BOVEDA_INCOMPLETOS_DESCARTADOS', modulo: 'Autorizaciones', entidad: 'boveda', entidadId: 'incompletos',
            detalle: `Se descartaron ${total} registro(s) incompleto(s) de la Bóveda (ventas ${dv.length}, abonos ${da.length}, cambios de cliente ${ds.length}).`,
            severidad: 'riesgo', datos: { ventas: dv, abonos: da, solicitudesCliente: ds }
        });
    }
    if (typeof window.renderPanelAutorizaciones === 'function') window.renderPanelAutorizaciones();
    if (typeof window.actualizarAccesoAbonoMovil === 'function') window.actualizarAccesoAbonoMovil();
    const sinNube = resultados.some(r => r && r.subioANube === false);
    alert(`✅ Se descartaron ${total} registro(s) incompleto(s).` + (sinNube ? "\n\n⚠️ No se pudo confirmar en la nube; revisa tu conexión y vuelve a abrir la Bóveda." : ""));
};

// 📱 Bóveda en celular (<= 600px): tarjetas grandes en lugar de tablas. Mismas acciones de siempre.
function _authPanelCelularHTML(ventasP, abonosP, solicitudesP, nIncompletos = 0) {
    const money = n => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n || 0);
    const total = ventasP.length + abonosP.length + solicitudesP.length;
    const seccion = (titulo, color, cuerpo) => cuerpo ? `<div class="aut-seccion" style="color:${color};">${titulo}</div>${cuerpo}` : '';

    const ventasHTML = ventasP.map(v => `
        <div class="aut-card">
            <div class="aut-card-top">
                <div class="aut-card-id">
                    <div class="aut-nombre">${_escapeHtml(v.clienteNombre || 'Público General')}</div>
                    <div class="aut-sub">${_ventaFechaVisible(v.fechaCapturaIso || v.fechaCaptura || v.datosVenta?.fechaIso || v.args?.[7])}</div>
                </div>
                <div class="aut-monto venta">${money(v.totalVenta)}</div>
            </div>
            <button type="button" class="aut-btn venta" onclick="revisarVentaPendiente(${v._indiceBoveda})">Revisar y autorizar</button>
        </div>`).join('');

    const abonosHTML = abonosP.map(a => {
        const esApartado = a.tipo === 'apartado' || a.origen === 'apartados' || a.folioApartado;
        const folioRef = a.folioApartado || a.folioCXC || '-';
        return `
        <div class="aut-card">
            <div class="aut-card-top">
                <div class="aut-card-id">
                    <div class="aut-nombre">${_escapeHtml(a.clienteNombre || `Folio ${folioRef}`)}</div>
                    <div class="aut-sub">${a.clienteNombre ? `${_escapeHtml(folioRef)} · ` : ''}${esApartado ? 'Apartado' : 'Crédito'}</div>
                    <div class="aut-sub">${_ventaFechaVisible(a.fechaCapturaIso || a.fechaAbonoIso || a.fechaCaptura || a.fechaAbonoStr)}${a.capturaOffline ? ' <span class="aut-chip">📴 Sin señal</span>' : ''}</div>
                </div>
                <div class="aut-monto abono">${money(a.montoAbonado)}</div>
            </div>
            <button type="button" class="aut-btn abono" onclick="revisarAbonoPendiente(${a._indiceBoveda})">Revisar y autorizar</button>
        </div>`;
    }).join('');

    const solicitudesHTML = solicitudesP.map(({ s, i }) => `
        <div class="aut-card">
            <div class="aut-card-top">
                <div class="aut-card-id">
                    <div class="aut-nombre">${_escapeHtml(s.clienteNombre || s.antes?.nombre || 'Cliente')}</div>
                    <div class="aut-sub">${_escapeHtml(s.fechaVisible || s.fechaSolicitud || '-')}</div>
                    <div class="aut-sub">${_escapeHtml((s.cambios || []).join(', ') || '-')}</div>
                </div>
            </div>
            <button type="button" class="aut-btn cliente" onclick="revisarSolicitudCliente(${i})">Revisar y autorizar</button>
        </div>`).join('');

    return `
    <div class="aut-panel">
        <div class="aut-titulo">🛡️ Bóveda de Autorizaciones</div>
        <div class="aut-resumen">${total > 0 ? `${total} pendiente(s)` : 'Todo al día ✅'}</div>
        ${_authAvisoIncompletosHTML(nIncompletos, true)}
        ${total === 0 && !nIncompletos ? '<div class="aut-vacio">No hay ventas, abonos ni cambios de cliente por autorizar.</div>' : ''}
        ${seccion(`Ventas provisionales (${ventasP.length})`, '#d97706', ventasHTML)}
        ${seccion(`Abonos provisionales (${abonosP.length})`, '#059669', abonosHTML)}
        ${seccion(`Cambios de cliente (${solicitudesP.length})`, '#7c3aed', solicitudesHTML)}
    </div>`;
}

if (window.matchMedia) {
    const _mqCelularBoveda = window.matchMedia('(max-width: 600px)');
    const _alCambiarAnchoBoveda = () => {
        const v = document.getElementById('autorizaciones');
        if (v && !v.classList.contains('oculto') && typeof window.renderPanelAutorizaciones === 'function') window.renderPanelAutorizaciones();
    };
    if (_mqCelularBoveda.addEventListener) _mqCelularBoveda.addEventListener('change', _alCambiarAnchoBoveda);
}

window.renderPanelAutorizaciones = function() {
    const cont = document.getElementById("autorizaciones"); 
    if (!cont) return;
    _normalizarFechasPendientesAutorizacion();
    
    const ventasPendientesGlobal = StorageService.get("ventasPendientes", []);
    const ventasP = ventasPendientesGlobal
        .map((v, index) => ({
            ...v,
            _indiceBoveda: index,
            fechaCapturaIso: v.fechaCapturaIso || v.datosVenta?.fechaIso || v.args?.[7] || null
        }))
        .filter(v => _bovedaEsObjetoValido(v) && _esSolicitudBovedaPendiente(v) && !_bovedaEsVentaIncompleta(v));
    const abonosPendientesGlobal = StorageService.get("abonosPendientes", []);
    const abonosP = abonosPendientesGlobal
        .map((a, index) => ({
            ...a,
            _indiceBoveda: index,
            fechaCapturaIso: a.fechaCapturaIso || a.fechaAbonoIso || null
        }))
        .filter(a => _bovedaEsObjetoValido(a) && _esSolicitudBovedaPendiente(a) && !_bovedaEsAbonoIncompleto(a));
    const solicitudesTodas = StorageService.get("solicitudesClientesPendientes", []);
    const solicitudesClientesP = (Array.isArray(solicitudesTodas) ? solicitudesTodas : [])
        .map((s, i) => ({ s, i }))
        .filter(({ s }) => !_bovedaEsSolicitudIncompleta(s));
    const nIncompletos = _bovedaContarIncompletos();

    if (window.matchMedia && window.matchMedia('(max-width: 600px)').matches) {
        cont.innerHTML = _authPanelCelularHTML(ventasP, abonosP, solicitudesClientesP, nIncompletos);
        return;
    }

    let html = `
    <div style="padding: 20px;">
        <h2 style="color: #1e3a8a; border-bottom: 2px solid #3b82f6; padding-bottom: 10px; margin-top:0;">Bóveda de Autorizaciones (Pendientes)</h2>
        ${_authAvisoIncompletosHTML(nIncompletos, false)}
        
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(330px, 1fr)); gap: 20px; margin-top: 20px;">
            
            <div style="background: white; padding: 15px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
                <h3 style="color: #d97706; margin-top: 0;">Ventas Provisionales (${ventasP.length})</h3>
                <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
                    <tr style="background: #fef3c7; text-align: left;">
                        <th style="padding: 8px; border-bottom: 2px solid #fde68a;">Fecha Captura</th>
                        <th style="padding: 8px; border-bottom: 2px solid #fde68a;">Cliente</th>
                        <th style="padding: 8px; border-bottom: 2px solid #fde68a;">Total</th>
                        <th style="padding: 8px; border-bottom: 2px solid #fde68a;">Acción</th>
                    </tr>
                    ${ventasP.length === 0 ? '<tr><td colspan="4" style="text-align:center; padding:20px; color:#9ca3af;">Todo al día. No hay ventas pendientes.</td></tr>' : ''}
                    ${ventasP.map((v, i) => `
                    <tr style="border-bottom: 1px solid #f3f4f6;">
                        <td style="padding: 8px;">${_ventaFechaVisible(v.fechaCapturaIso || v.fechaCaptura || v.datosVenta?.fechaIso || v.args?.[7])}</td>
                        <td style="padding: 8px;">${v.clienteNombre || 'Público General'}</td>
                        <td style="padding: 8px; font-weight: bold;">${new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(v.totalVenta || 0)}</td>
                        <td style="padding: 8px;">
                            <button onclick="revisarVentaPendiente(${v._indiceBoveda})" style="background: #3b82f6; color: white; border: none; padding: 6px 12px; border-radius: 4px; cursor: pointer; font-weight: bold;">Revisar </button>
                        </td>
                    </tr>
                    `).join('')}
                </table>
            </div>

            <div style="background: white; padding: 15px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
                <h3 style="color: #059669; margin-top: 0;">Abonos Provisionales (${abonosP.length})</h3>
                <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
                    <tr style="background: #d1fae5; text-align: left;">
                        <th style="padding: 8px; border-bottom: 2px solid #a7f3d0;">Fecha Captura</th>
                        <th style="padding: 8px; border-bottom: 2px solid #a7f3d0;">Folio Deuda</th>
                        <th style="padding: 8px; border-bottom: 2px solid #a7f3d0;">Monto</th>
                        <th style="padding: 8px; border-bottom: 2px solid #a7f3d0;">Acción</th>
                    </tr>
                    ${abonosP.length === 0 ? '<tr><td colspan="4" style="text-align:center; padding:20px; color:#9ca3af;">Todo al día. No hay abonos pendientes.</td></tr>' : ''}
                    ${abonosP.map((a, i) => {
                        const esApartado = a.tipo === 'apartado' || a.origen === 'apartados' || a.folioApartado;
                        const folioRef = a.folioApartado || a.folioCXC || '-';
                        return `
                    <tr style="border-bottom: 1px solid #f3f4f6;">
                        <td style="padding: 8px;">${_ventaFechaVisible(a.fechaCapturaIso || a.fechaAbonoIso || a.fechaCaptura || a.fechaAbonoStr)}${a.capturaOffline ? '<br><span style="font-size:11px; background:#fef3c7; color:#92400e; padding:1px 6px; border-radius:999px; font-weight:bold;">📴 Sin señal</span>' : ''}</td>
                        <td style="padding: 8px; color: #475569;"><strong>${folioRef}</strong><br><span style="font-size:11px; color:#64748b;">${esApartado ? 'Apartado' : 'Crédito'}</span></td>
                        <td style="padding: 8px; font-weight: bold; color: #059669;">${new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(a.montoAbonado || 0)}</td>
                        <td style="padding: 8px;">
                            <button onclick="revisarAbonoPendiente(${a._indiceBoveda})" style="background: #10b981; color: white; border: none; padding: 6px 12px; border-radius: 4px; cursor: pointer; font-weight: bold;">Revisar </button>
                        </td>
                    </tr>
                    `}).join('')}
                </table>
            </div>

            ${typeof renderSolicitudesClienteAutorizacion === 'function'
                ? renderSolicitudesClienteAutorizacion(solicitudesClientesP)
                : `<div style="background:white;padding:15px;border-radius:8px;box-shadow:0 4px 6px rgba(0,0,0,0.1);"><h3 style="color:#7c3aed;margin-top:0;">Cambios de Cliente (${solicitudesClientesP.length})</h3><p style="color:#64748b;">Modulo de clientes cargando...</p></div>`}

        </div>
    </div>`;
    cont.innerHTML = html;
    _bovedaDespuesDeDibujar(cont);
};

// ===================== LIMPIEZA DE LA BÓVEDA: resueltas con más de 5 días =====================
// ventasPendientes y abonosPendientes son UN solo documento cada uno y lo aprobado/rechazado nunca se
// borraba: con el tiempo cada acción de la Bóveda movía cientos de KB de registros que ya no sirven
// (y el documento se acercaba al límite de 1 MiB de Firestore). Aquí se deja a la vista solo lo
// resuelto de los últimos BOVEDA_DIAS_RESUELTAS días; lo demás se ELIMINA (sin archivo: archivarlo
// habría costado lecturas/escrituras recurrentes en cada dispositivo).
//  - Las ventas y abonos aprobados siguen en ventasRegistradas y en los abonos de cada cuenta.
//  - La primera limpieza la confirma el admin con un botón y descarga un respaldo en SU dispositivo
//    (sin costo en Firebase). Después se repite sola, una vez al día, al abrir el panel.
//  - Solo se tocan registros Aprobado/Rechazado: nunca Pendiente, Procesando ni Bloqueada.
const BOVEDA_DIAS_RESUELTAS = 5;
const BOVEDA_TABLAS_LIMPIEZA = ['ventasPendientes', 'abonosPendientes'];

function _bovedaEsAdmin() {
    try { return (JSON.parse(sessionStorage.getItem('sesionActiva') || '{}').rol) === 'admin'; } catch (e) { return false; }
}
function _bovedaIdDe(x) { return String((x && (x.idCuarentena || x.id)) || ''); }
function _bovedaEstaResuelta(x) {
    const e = String((x && (x.estado || x.status || x.estatus)) || '').trim().toLowerCase();
    return e === 'aprobado' || e === 'rechazado';
}
function _bovedaFechaMs(v) {
    if (v === null || v === undefined || v === '') return null;
    if (v instanceof Date) return isNaN(v) ? null : v.getTime();
    if (typeof v === 'number') return (v > 1e12 && v < 4e12) ? v : null;   // solo marcas de tiempo en milisegundos
    const s = String(v).trim();
    const dmy = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
    if (dmy) { const d = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])); return isNaN(d) ? null : d.getTime(); }
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : t;
}
// Fecha para decidir si ya es vieja: la de resolución si existe; si no, la MÁS RECIENTE entre las fechas
// de captura (y la marca de creación del registro), para no borrar algo reciente que se resolvió por una ruta sin fecha.
function _bovedaFechaReferenciaMs(x) {
    const res = _bovedaFechaMs(x.fechaResolucionIso);
    if (res !== null) return res;
    const fechas = [x.fechaCapturaIso, x.fechaAbonoIso, x.fechaAbonoRaw, x.fechaIso, x.datosVenta?.fechaIso,
        Array.isArray(x.args) ? x.args[7] : null, x.fecha, x.fechaCaptura, x.fechaAbonoStr, x.idCuarentena, x.id]
        .map(_bovedaFechaMs).filter(n => n !== null);
    return fechas.length ? Math.max(...fechas) : null;
}
function _bovedaEsVieja(x, ahoraMs) {
    const ref = _bovedaFechaReferenciaMs(x);
    if (ref === null) return true;   // resuelto y sin ninguna fecha: no es reciente
    return ref < (ahoraMs - BOVEDA_DIAS_RESUELTAS * 86400000);
}
function _bovedaCandidatosLimpieza() {
    const ahora = Date.now();
    const out = {};
    BOVEDA_TABLAS_LIMPIEZA.forEach(key => {
        const lista = StorageService.get(key, []);
        out[key] = (Array.isArray(lista) ? lista : [])
            .filter(x => x && typeof x === 'object' && _bovedaIdDe(x) && _bovedaEstaResuelta(x) && _bovedaEsVieja(x, ahora));
    });
    return out;
}
function _bovedaDescargarRespaldo(cands) {
    try {
        const hoy = new Date();
        const stamp = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
        const blob = new Blob([JSON.stringify({ generado: hoy.toISOString(), diasConservados: BOVEDA_DIAS_RESUELTAS, ...cands }, null, 1)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `respaldo-boveda-${stamp}.json`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        return true;
    } catch (e) { console.warn('No se pudo descargar el respaldo de la Bóveda:', e); return false; }
}

let _bovedaLimpiando = false;
// desdeBoton = true solo cuando el admin toca el botón del aviso (primera vez: confirma y descarga el respaldo).
window.limpiarBovedaResuelta = async function (desdeBoton) {
    if (_bovedaLimpiando) return { ok: false, motivo: 'en curso' };
    if (!_bovedaEsAdmin() || !window._firebaseActivo || !window._db) return { ok: false, motivo: 'sin permiso o sin nube' };
    const cands = _bovedaCandidatosLimpieza();
    const total = BOVEDA_TABLAS_LIMPIEZA.reduce((t, k) => t + cands[k].length, 0);
    if (!total) return { ok: true, total: 0, resumen: {} };
    const aprobada = localStorage.getItem('bovedaLimpiezaAprobada') === '1';
    if (!aprobada && desdeBoton !== true) return { ok: false, motivo: 'requiere aprobación del admin' };
    _bovedaLimpiando = true;
    try {
        if (!aprobada) {
            _bovedaDescargarRespaldo(cands);                       // respaldo ANTES de borrar
            localStorage.setItem('bovedaLimpiezaAprobada', '1');
        }
        const ahora = Date.now();
        const resumen = {};
        let fallo = false;
        for (const key of BOVEDA_TABLAS_LIMPIEZA) {
            const ids = cands[key].map(_bovedaIdDe).filter(Boolean);
            if (!ids.length) { resumen[key] = 0; continue; }
            // Se vuelve a comprobar con el dato del servidor: solo se quita lo que sigue resuelto y viejo
            const r = await StorageService.removeVariosAtomo(key, ids, x => _bovedaEstaResuelta(x) && _bovedaEsVieja(x, ahora));
            resumen[key] = r.ok ? r.removidos.length : 0;
            if (!r.ok) fallo = true;
        }
        if (window.AuditService?.log) {
            const folios = [];
            cands.ventasPendientes.forEach(v => folios.push(_authFolioVentaPendiente(v)));
            window.AuditService.log({
                accion: 'BOVEDA_LIMPIEZA_RESUELTAS', modulo: 'Bóveda', entidad: 'boveda', entidadId: 'limpieza',
                detalle: `Se eliminaron ${resumen.ventasPendientes || 0} venta(s) y ${resumen.abonosPendientes || 0} abono(s) resueltos de hace más de ${BOVEDA_DIAS_RESUELTAS} días de la Bóveda.`,
                severidad: 'info', datos: { resumen, foliosVentas: folios.filter(Boolean).slice(0, 200) }
            });
        }
        return { ok: !fallo, total, resumen };
    } finally {
        _bovedaLimpiando = false;
    }
};

async function _bovedaLimpiezaDesdeBoton() {
    const btn = document.getElementById('btnLimpiarBoveda');
    if (btn) { btn.disabled = true; btn.textContent = 'Limpiando...'; }
    const r = await window.limpiarBovedaResuelta(true);
    if (r && r.ok) {
        alert(`🧹 Listo. Se eliminaron ${r.resumen.ventasPendientes || 0} venta(s) y ${r.resumen.abonosPendientes || 0} abono(s) resueltos.\n\nSe descargó un respaldo en este dispositivo. En adelante la limpieza se hará sola, una vez al día.`);
    } else {
        alert('No se pudo completar la limpieza (sin conexión o sin permiso). Se reintentará al volver a abrir la Bóveda.');
    }
    if (typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
}
window._bovedaLimpiezaDesdeBoton = _bovedaLimpiezaDesdeBoton;

// Después de dibujar el panel: o muestra el aviso (primera vez) o limpia sola una vez al día.
function _bovedaDespuesDeDibujar(cont) {
    try {
        if (!_bovedaEsAdmin()) return;
        const cands = _bovedaCandidatosLimpieza();
        const nV = cands.ventasPendientes.length, nA = cands.abonosPendientes.length;
        if (!nV && !nA) return;
        if (localStorage.getItem('bovedaLimpiezaAprobada') === '1') {
            const hoy = new Date().toISOString().slice(0, 10);
            if (localStorage.getItem('bovedaLimpiezaUltima') === hoy) return;
            localStorage.setItem('bovedaLimpiezaUltima', hoy);
            setTimeout(async () => {
                const r = await window.limpiarBovedaResuelta(false);
                const hayModal = !!document.querySelector('[data-modal]');
                if (r && r.ok && r.total && cont.isConnected && !hayModal && typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
            }, 1500);
            return;
        }
        cont.insertAdjacentHTML('afterbegin', `
            <div style="margin:0 0 14px;padding:14px;background:#fef9c3;border:1px solid #fde047;border-radius:10px;">
                <b>🧹 La Bóveda tiene ${nV} venta(s) y ${nA} abono(s) ya resueltos de hace más de ${BOVEDA_DIAS_RESUELTAS} días.</b>
                <p style="margin:6px 0 10px;font-size:13px;color:#713f12;">Limpiarlos hace la Bóveda más rápida. Las ventas y abonos aprobados siguen en sus cuentas y reportes.
                Se descargará un respaldo en este dispositivo antes de borrar, y en adelante se limpiará sola una vez al día.</p>
                <button id="btnLimpiarBoveda" onclick="_bovedaLimpiezaDesdeBoton()" style="background:#ca8a04;color:white;border:none;padding:9px 16px;border-radius:8px;font-weight:bold;cursor:pointer;">Limpiar y descargar respaldo</button>
            </div>`);
    } catch (e) { console.warn('Aviso de limpieza de la Bóveda:', e); }
}

// 2. VENTANA DE REVISIN AVANZADA Y EDICIN DE VENTAS
function _authFolioVentaPendiente(v) {
    return String(v?.datosVenta?.folio || v?.args?.[5] || v?.folio || '').trim();
}

function _authResolverVentaPendiente(index) {
    const ventasP = StorageService.get("ventasPendientes", []);
    const ctx = window._authVentaPendienteCtx;
    if (ctx) {
        // 🎯 Mismo criterio que _authResolverAbonoPendiente: prioridad estricta
        // por idCuarentena. Si dos ventas provisionales llegaran a compartir
        // folio (p. ej. un reintento que generó un duplicado), buscar "por id
        // O por folio" en una sola condición puede resolver a la venta
        // equivocada. Primero intentamos id exacto; solo si no hay match
        // caemos a folio.
        if (ctx.idCuarentena) {
            const idxPorId = ventasP.findIndex(v => String(v.idCuarentena || '') === String(ctx.idCuarentena));
            if (idxPorId !== -1) return { ventasP, index: idxPorId, venta: ventasP[idxPorId] };
        }
        const idxPorFolio = ventasP.findIndex(v => _authFolioVentaPendiente(v) && _authFolioVentaPendiente(v) === ctx.folio);
        if (idxPorFolio !== -1) return { ventasP, index: idxPorFolio, venta: ventasP[idxPorFolio] };
    }
    return { ventasP, index, venta: ventasP[index] };
}

function _authVentaBloqueadaPorEstado(v) {
    const folio = _authFolioVentaPendiente(v);
    if (!folio) return { bloqueada: true, motivo: "La venta pendiente no tiene folio valido." };
    const esConversionApartado = !!(v?.tipo === "conversion_apartado_credito" || v?.origenApartadoFolio || v?.datosVenta?.origenApartadoFolio);
    const yaRegistrada = StorageService.get("ventasRegistradas", [])
        .some(x => {
            if (String(x.folio || '').trim() !== folio) return false;
            if (esConversionApartado && String(x.metodoPago || '').toLowerCase() === 'apartado') return false;
            return true;
        });
    if (yaRegistrada) return { bloqueada: true, motivo: `La venta ${folio} ya existe en registros.` };
    const cancelada = StorageService.get("historialCancelaciones", [])
        .some(h => h.tipo === 'venta' && String(h.folio || '').trim() === folio);
    if (cancelada) return { bloqueada: true, motivo: `La venta ${folio} ya fue cancelada.` };

    // 🎟️ Si la venta trae un cupón seleccionado, hay que revalidarlo AQUÍ --
    // igual que ya se hace del lado de abonos (_authAbonoBloqueadoPorEstado)
    // -- porque pudo haber pasado tiempo entre que se encoló a Bóveda y que
    // se aprueba: el cupón pudo vencer, o gastarse en otra venta que sí pasó
    // directo mientras esta esperaba. Si eso pasó, mejor bloquear la
    // aprobación con un mensaje claro que dejar que se cobre el monto
    // completo sin que nadie se dé cuenta de que el cliente ya entregó menos
    // efectivo del que ahora se necesitaría.
    const cuponAplicado = v?.datosVenta?.cuponAplicado;
    if (cuponAplicado?.id) {
        const cupon = StorageService.get("cuponesCliente", []).find(c => c.id === cuponAplicado.id);
        if (!cupon) {
            return { bloqueada: true, motivo: `El cupón ${cuponAplicado.codigo || cuponAplicado.id} de la venta ${folio} ya no existe.` };
        }
        const vencido = cupon.estado === 'Activo' && cupon.fechaVencimiento && new Date(cupon.fechaVencimiento) < new Date();
        const estadoReal = vencido ? 'Vencido' : cupon.estado;
        if (estadoReal !== 'Activo') {
            return { bloqueada: true, motivo: `El cupón ${cupon.codigo} de la venta ${folio} ya está ${estadoReal.toLowerCase()} -- no se puede aprobar así. Revisa con el cliente antes de continuar (el monto en efectivo que ya entregó puede no alcanzar).` };
        }
        if (Number(cupon.montoDisponible || 0) < Number(cuponAplicado.monto || 0) - 0.01) {
            return { bloqueada: true, motivo: `El cupón ${cupon.codigo} de la venta ${folio} ya solo tiene ${_cancelDinero(cupon.montoDisponible)} disponibles (se necesitaban ${_cancelDinero(cuponAplicado.monto)}). Alguien ya lo usó en otra compra mientras esta esperaba aprobación.` };
        }
    }

    return { bloqueada: false, motivo: "" };
}

// Alterna la fila de inventario del modal de auth-venta entre "se entrega"
// (muestra selector de ubicación) y "pendiente" (muestra motivo).
window._authInvToggleFila = function(rowId) {
    const chk = document.querySelector(`.authInvEntregaChk[data-row="${rowId}"]`);
    const ubiDiv = document.getElementById(`${rowId}_ubicacion`);
    const motivoDiv = document.getElementById(`${rowId}_motivo`);
    if (!chk || !ubiDiv || !motivoDiv) return;
    ubiDiv.style.display = chk.checked ? '' : 'none';
    motivoDiv.style.display = chk.checked ? 'none' : '';
};

window.revisarVentaPendiente = function(index) {
    // 🛡️ Cada clic en "Revisar" desde la lista de la Bóveda es una intención
    // NUEVA y explícita del admin — debe abrir la venta que pidió, no la que
    // quedó en el contexto de una revisión anterior sin cerrar. Si no se
    // limpia aquí, _authResolverVentaPendiente prioriza el contexto viejo
    // (idCuarentena/folio) sobre el índice recién solicitado, y siempre
    // termina resolviendo a la primera venta revisada en la sesión, sin
    // importar en cuál se haya dado clic después. (Bug reportado: al pasar
    // de una venta a otra en la Bóveda, se quedaban los datos de la primera.)
    window._authVentaPendienteCtx = null;
    const resPendiente = _authResolverVentaPendiente(index);
    const ventasP = resPendiente.ventasP;
    index = resPendiente.index;
    const v = resPendiente.venta;
    if (!v) return;
    // 🛡️ Nunca dejar dos modales de auth-venta apilados: si uno quedó abierto
    // (p. ej. porque no se cerró correctamente), lo quitamos antes de abrir el
    // nuevo. Evita que existan dos elementos con los mismos ids en el DOM y que
    // getElementById() lea por accidente los datos de la venta anterior.
    document.querySelectorAll('[data-modal="auth-venta"]').forEach(m => m.remove());
    window._authVentaPendienteCtx = { index, idCuarentena: v.idCuarentena, folio: _authFolioVentaPendiente(v) };

    const fechaActualIso = v.args[7] || new Date().toISOString();
    const fechaCorta = fechaActualIso.split('T')[0];

    // Extraer condiciones de venta desde el paquete de datos
    const metodoPago = v.args[0];
    const totalVenta = parseFloat(v.totalVenta || v.args[1] || 0);
    const engancheActual = parseFloat(v.args[2] || 0);
    const saldoFinanciado = parseFloat(v.args[3] || 0);
    const plan = v.args[4] || {};
    
    // Lógica para mostrar detalles de crédito si existen (EDITABLES)
    let detalleCreditoHTML = "";
    if (metodoPago === "credito") {
        // Extraer plazo del plan o usar fallback
        let plazo = 0;
        let abonoSemanal = 0;
        let periodicidad = 'semanal';
        let valorPagareDisplay = 0;
        
        if (plan && (plan.plazo || plan.pagos)) {
            plazo = plan.plazo || plan.pagos || 0;
            abonoSemanal = plan.abono || (saldoFinanciado / plazo) || 0;
            periodicidad = plan.periodicidad || 'semanal';
            valorPagareDisplay = plan.valorPagare || (abonoSemanal * plazo + engancheActual);
        } else {
            // Si no hay plan, mostrar campos vacíos pero editables
            plazo = 0;
            abonoSemanal = 0;
            valorPagareDisplay = engancheActual;
        }
        
        if (plazo > 0 || saldoFinanciado > 0) {
            detalleCreditoHTML = `
                <div style="background:#fffbeb; border:1px solid #fcd34d; padding:12px; border-radius:8px; margin-bottom:15px; font-size:12px;">
                    <label style="font-weight:bold; display:block; margin-bottom:8px; color:#92400e;">" AJUSTAR TÉRMINOS DEL CRÉDITO (Editable):</label>
                    <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:10px;">
                        <div>
                            <label style="font-size:11px; color:#92400e;">Plazo (Pagos):</label>
                            <input type="number" id="authPlazoCreditoAjuste" value="${plazo || 0}" min="1" max="52" step="1" style="width:100%; padding:6px; border:1px solid #fde68a; border-radius:4px; font-weight:bold;">
                        </div>
                        <div>
                            <label style="font-size:11px; color:#92400e;">Abono por Período ($):</label>
                            <input type="number" id="authAbonoPeriodoAjuste" value="${abonoSemanal.toFixed(2)}" min="0" step="0.01" style="width:100%; padding:6px; border:1px solid #fde68a; border-radius:4px; font-weight:bold;">
                        </div>
                    </div>
                    <div style="display:flex; justify-content:space-between; background:#fef3c7; padding:8px; border-radius:4px; font-weight:bold; color:#92400e;">
                        <span>Período:</span>
                        <span>${periodicidad}</span>
                    </div>
                    <div style="display:flex; justify-content:space-between; background:#fef3c7; padding:8px; border-radius:4px; margin-top:4px; font-weight:bold; color:#92400e;">
                        <span>Valor Pagaré:</span>
                        <span id="authValorPagareRecalc">${new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(valorPagareDisplay)}</span>
                    </div>
                </div>`;
        }
    }

    // Determinar cuánto efectivo real entrará a caja/banco hoy
    const engancheYaRegistrado = v.datosVenta?.engancheYaRegistrado === true;
    const importeEfectivoCaja = engancheYaRegistrado ? 0 : ((metodoPago === "contado" || metodoPago === "transferencia") ? totalVenta : engancheActual);

    // Selector de cuenta destino del ingreso/enganche, editable. Se preselecciona
    // con la cuenta que se guardó al capturar la venta (ver _pushAuthConfig...
    // datosVenta.cuentaReceptora); si no existe (ventas viejas antes de este fix)
    // cae al selector con su propio default.
    const cuentaGuardadaVenta = v.datosVenta?.cuentaReceptora || '';
    const selectorCuentaEngancheHTML = window._buildSelectorCuentas
        ? window._buildSelectorCuentas('authCuentaReceptora', false)
        : '<select id="authCuentaReceptora" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;"><option value="efectivo">Efectivo Principal</option></select>';

    // Construir tabla de productos del carrito provisional
    const articulos = v.datosVenta?.articulos || [];
    let tablaProductosHTML = "";
    articulos.forEach(art => {
        tablaProductosHTML += `
            <tr style="border-bottom: 1px solid #e2e8f0;">
                <td style="padding:6px 0;">⬢ ${art.nombre} ${art.colorElegido ? `(${art.colorElegido})` : ''}${art.esSegunda ? ' <b style="color:#92400e;">(SEGUNDA)</b>' : ''}</td>
                <td style="padding:6px 0; text-align:center;">${art.cantidad || 1}</td>
                <td style="padding:6px 0; text-align:right;">${new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(art.precioContado || art.precio || 0)}</td>
            </tr>`;
    });

    // Info de inventario: qué se entrega ahora (y de dónde sale) y qué queda
    // pendiente. EDITABLE: el admin puede cambiar la ubicación de origen y
    // mover un artículo entre "se entrega" y "pendiente" antes de autorizar.
    // Los artículos que YA tuvieron salida operativa (mercancía físicamente
    // entregada al capturar la venta) se muestran fijos, sin editar: el stock
    // de esos ya se descontó de verdad y cambiarlos aquí no lo revertiría.
    const productosConStockInfo = _desenvolverListaVentaPendiente(v.args?.[8]);
    const productosSinStockInfo = _desenvolverListaVentaPendiente(v.args?.[9]);
    const _authInvProductosMaestro = StorageService.get('productos', []);
    const _authInvProductoCompleto = (x) => {
        const id = x.prod?.id ?? x.item?.productoId ?? x.item?.id;
        return _authInvProductosMaestro.find(p => String(p.id) === String(id)) || x.prod || null;
    };

    // Working list que se reconstruye al autorizar (ver aprobarVentaCuarentena).
    // Solo contiene los artículos EDITABLES (sin salida operativa ya aplicada).
    const _authInvFilasEditables = [];
    let inventarioInfoHTML = "";

    const _authInvRenderFila = (x, origenInicial, idx) => {
        const nombre = x.item?.nombre || x.prod?.nombre || 'Producto';
        const colorTxt = x.item?.colorElegido ? ` (${x.item.colorElegido})` : '';
        const cantidad = x.item?.cantidad || 1;
        const yaSalio = x.salidaOperativaAplicada === true;

        if (x.modoEntrega === 'almacen_despues') {
            const ubicacionRes = x.item?.ubicacionElegida || 'Sin ubicación asignada';
            return `<div style="display:flex; justify-content:space-between; gap:8px; padding:5px 0; border-bottom:1px dashed #e2e8f0; font-size:12px;">
                <span>⬢ ${nombre}${colorTxt} <b>×${cantidad}</b></span>
                <span style="text-align:right; color:#1d4ed8; font-weight:bold;">🏬 Reservada en almacén — ${ubicacionRes} <br><small style="font-weight:normal;">(se entrega después, desde Entregas pendientes)</small></span>
            </div>`;
        }

        if (yaSalio) {
            const ubicacion = x.item?.ubicacionElegida || 'Sin ubicación asignada';
            return `<div style="display:flex; justify-content:space-between; gap:8px; padding:5px 0; border-bottom:1px dashed #e2e8f0; font-size:12px;">
                <span>⬢ ${nombre}${colorTxt} <b>×${cantidad}</b></span>
                <span style="text-align:right; color:#0369a1; font-weight:bold;">🚚 Ya salió — ${ubicacion} <br><small style="font-weight:normal;">(entregado al capturar, no editable)</small></span>
            </div>`;
        }

        const rowId = `authInv_${origenInicial}_${idx}`;
        const prodCompleto = _authInvProductoCompleto(x);
        const marcadoEntrega = origenInicial === 'con';
        const opcionesUbicacion = _opcionesUbicacionSalidaVenta(prodCompleto, x.item?.colorElegido || '', x.item?.ubicacionElegida || '');
        _authInvFilasEditables.push({ rowId, x, origenInicial });

        return `<div class="auth-inv-fila" style="padding:6px 0; border-bottom:1px dashed #e2e8f0; font-size:12px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                <span>⬢ ${nombre}${colorTxt} <b>×${cantidad}</b></span>
                <label style="display:flex; align-items:center; gap:4px; font-weight:bold; color:#334155; cursor:pointer; white-space:nowrap;">
                    <input type="checkbox" data-row="${rowId}" class="authInvEntregaChk" ${marcadoEntrega ? 'checked' : ''} onchange="_authInvToggleFila('${rowId}')">
                    Se entrega
                </label>
            </div>
            <div id="${rowId}_ubicacion" style="margin-top:4px; ${marcadoEntrega ? '' : 'display:none;'}">
                <select data-row="${rowId}" class="authInvUbicacionSel" style="width:100%; padding:5px; border:1px solid #cbd5e1; border-radius:4px; font-size:12px;">
                    ${opcionesUbicacion}
                </select>
            </div>
            <div id="${rowId}_motivo" style="margin-top:4px; color:#b45309; ${marcadoEntrega ? 'display:none;' : ''}">
                ${x.motivo ? `Motivo original: ${_escapeHtml(x.motivo)}` : 'Se enviará a pendiente de entrega / requisición.'}
            </div>
        </div>`;
    };

    productosConStockInfo.forEach((x, idx) => { inventarioInfoHTML += _authInvRenderFila(x, 'con', idx); });
    productosSinStockInfo.forEach((x, idx) => { inventarioInfoHTML += _authInvRenderFila(x, 'sin', idx); });

    if (!inventarioInfoHTML) {
        inventarioInfoHTML = '<div style="font-size:12px; color:#64748b; padding:5px 0;">Sin artículos de inventario asociados (venta de apartado sin mercancía a descontar, u otro caso especial).</div>';
    }
    // Se guarda para que aprobarVentaCuarentena reconstruya args[8]/args[9]
    // con lo que el admin haya decidido en pantalla.
    window._authVentaInventarioEditableCtx = { filas: _authInvFilasEditables };

    const html = `
    <div data-modal="auth-venta" style="position:fixed; inset:0; background:rgba(0,0,0,0.8); z-index:9999; display:flex; justify-content:center; align-items:center; padding:20px;">
        <div style="background:white; padding:25px; border-radius:12px; width:100%; max-width:500px; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.3); max-height:90vh; overflow-y:auto;">
            <h3 style="color:#d97706; margin-top:0; border-bottom:2px solid #fde68a; padding-bottom:8px;">Auditoría de Venta Provisional</h3>
            
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; font-size:13px; margin-bottom:15px; background:#f8fafc; padding:10px; border-radius:8px;">
                <div><strong>Folio:</strong> ${v.args[5]}</div>
                <div><strong>Método:</strong> <span style="text-transform:uppercase; font-weight:bold; color:#1e3a8a;">${metodoPago}</span></div>
                <div style="grid-column: span 2;"><strong>Cliente:</strong> ${v.clienteNombre}</div>
            </div>
            
            ${detalleCreditoHTML}

            <label style="font-weight:bold; font-size:12px; color:#475569; text-transform:uppercase;">Productos en la Nota:</label>
            <div style="margin-bottom:15px; border-bottom:1px dashed #cbd5e1; padding-bottom:10px;">
                <table style="width:100%; font-size:12px; border-collapse:collapse;">
                    <thead>
                        <tr style="color:#64748b; text-align:left; border-bottom:1px solid #e2e8f0;">
                            <th>Descripción</th>
                            <th style="text-align:center;">Cant</th>
                            <th style="text-align:right;">Precio</th>
                        </tr>
                    </thead>
                    <tbody>${tablaProductosHTML}</tbody>
                </table>
            </div>

            <label style="font-weight:bold; font-size:12px; color:#475569; text-transform:uppercase;">Inventario: Entrega y Origen</label>
            <div style="margin:6px 0 15px; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px; background:#f8fafc;">
                ${inventarioInfoHTML}
            </div>

            <label style="font-weight:bold; font-size:12px; color:#475569; text-transform:uppercase;">Condiciones de Venta (Editables):</label>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-top:5px; margin-bottom:15px;">
                <div>
                    <label style="font-size:11px; color:#64748b;">Total de la Venta ($):</label>
                    <input type="number" id="authTotalVenta" value="${totalVenta}" style="width:100%; padding:6px; border:1px solid #cbd5e1; border-radius:6px;">
                </div>
                <div>
                    <label style="font-size:11px; color:#64748b;">Enganche / Anticipo ($):</label>
                    <input type="number" id="authEngancheVenta" value="${engancheActual}" ${metodoPago === 'contado' ? 'disabled style="background:#f1f5f9; width:100%; padding:6px; border:1px solid #cbd5e1; border-radius:6px;"' : 'style="width:100%; padding:6px; border:1px solid #cbd5e1; border-radius:6px;"'}>
                </div>
            </div>

            <div style="margin-bottom:15px;">
                <label style="font-size:11px; color:#64748b; font-weight:bold;">Cuenta destino del ${engancheYaRegistrado ? 'enganche (ya registrado, solo referencia)' : 'ingreso'}:</label>
                ${selectorCuentaEngancheHTML}
                ${importeEfectivoCaja <= 0 ? '<div style="font-size:11px; color:#64748b; margin-top:4px;">No entra dinero a caja al autorizar esta venta, esta cuenta no se usará.</div>' : ''}
            </div>

            <div style="background:#f0fdf4; border:1px solid #bbf7d0; padding:10px; border-radius:8px; margin-bottom:15px; font-size:13px; display:flex; justify-content:space-between; align-items:center;">
                <span style="color:#166534; font-weight:bold;">${engancheYaRegistrado ? 'Importe a caja al autorizar:' : 'Importe neto que ingresa a Caja:'}</span>
                <strong style="color:#15803d; font-size:15px;">${new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(importeEfectivoCaja)}</strong>
            </div>
            ${engancheYaRegistrado ? '<div style="margin-top:-8px; margin-bottom:15px; font-size:12px; color:#64748b;">Los anticipos ya fueron registrados durante el apartado; aquí sólo se formaliza la cartera.</div>' : ''}
            
            <label style="display:block; font-weight:bold; font-size:12px; color:#475569;">Fecha de Aplicación Oficial:</label>
            <input type="date" id="authFechaVenta" value="${fechaCorta}" style="width:100%; padding:8px; border-radius:6px; border:1px solid #cbd5e1; margin-top:5px; box-sizing:border-box; margin-bottom:20px;">

            <div style="display:flex; gap:10px;">
                <button id="btnAutorizarVentaCuarentena" onclick="aprobarVentaCuarentena(${index})" style="flex:1; background:#22c55e; color:white; border:none; padding:12px; border-radius:6px; font-weight:bold; cursor:pointer; font-size:13px;">Autorizar a DB</button>
                <button id="btnRechazarVentaCuarentena" onclick="rechazarVentaCuarentena(${index})" style="flex:1; background:#ef4444; color:white; border:none; padding:12px; border-radius:6px; font-weight:bold; cursor:pointer; font-size:13px;">Anular Movimiento</button>
                <button onclick="document.querySelector('[data-modal=auth-venta]').remove()" style="padding:12px; background:#e2e8f0; color:#475569; border:none; border-radius:6px; cursor:pointer; font-size:13px;">Regresar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);

    // Preseleccionar la cuenta destino guardada en la venta, si el selector
    // tiene esa opción disponible (si no, se queda con el default del selector).
    setTimeout(() => {
        const selCuenta = document.getElementById('authCuentaReceptora');
        if (selCuenta && cuentaGuardadaVenta && [...selCuenta.options].some(o => o.value === cuentaGuardadaVenta)) {
            selCuenta.value = cuentaGuardadaVenta;
        }
    }, 0);

    // Agregar listener para recalcular Valor Pagaré cuando se edite plazo o abono (CRÉDITO)
    if (metodoPago === "credito") {
        setTimeout(() => {
            const plazoInput = document.getElementById('authPlazoCreditoAjuste');
            const abonoInput = document.getElementById('authAbonoPeriodoAjuste');
            const valorPagareDisplay = document.getElementById('authValorPagareRecalc');
            
            if (plazoInput && abonoInput && valorPagareDisplay) {
                const recalcularValorPagare = () => {
                    const plazo = parseInt(plazoInput.value) || 1;
                    const abono = parseFloat(abonoInput.value) || 0;
                    const enganche = engancheActual;
                    const valorPagare = (abono * plazo) + enganche;
                    valorPagareDisplay.textContent = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(valorPagare);
                };
                plazoInput.addEventListener('input', recalcularValorPagare);
                abonoInput.addEventListener('input', recalcularValorPagare);
            }
        }, 100);
    }
};

// 3. PROCESADOR DE APROBACIONES (MODO SILENCIOSO)
window.aprobarVentaCuarentena = function(index) {
    return window.bloquearBotonDurante('btnAutorizarVentaCuarentena', _aprobarVentaCuarentenaAsync(index));
};
async function _aprobarVentaCuarentenaAsync(index) {
    const resPendiente = _authResolverVentaPendiente(index);
    const ventasP = resPendiente.ventasP;
    index = resPendiente.index;
    const v = resPendiente.venta;
    if (!v) return;
    const bloqueo = _authVentaBloqueadaPorEstado(v);
    if (bloqueo.bloqueada) {
        alert(`${bloqueo.motivo} Se retirara de la boveda para evitar duplicidad.`);
        const resSyncBloqueo = await StorageService.actualizarAtomo("ventasPendientes", v.idCuarentena, {
            estado: 'Rechazado', status: 'Rechazado', estatus: 'Rechazado',
            fechaResolucionIso: _ventaFechaAhoraIso(),
            fechaResolucion: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : null,
            motivoResolucion: 'Bloqueada por estado'
        });
        if (resSyncBloqueo.subioANube === false) {
            alert("⚠️ Se marcó localmente, pero no se pudo confirmar en la nube (sin conexión). No cierres esta pantalla todavía — reintenta cuando tengas señal.");
        }
        document.querySelector('[data-modal=auth-venta]')?.remove();
        if (typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
        return;
    }
    
    // 1. Capturar las correcciones hechas por el Admin en la ventana
    const nuevoTotal = parseFloat(document.getElementById('authTotalVenta').value) || 0;
    const nuevoEnganche = parseFloat(document.getElementById('authEngancheVenta').value) || 0;
    const nuevaFechaCorta = document.getElementById('authFechaVenta').value;
    const nuevaFechaIso = window.localISO ? window.localISO(nuevaFechaCorta + 'T12:00:00') : new Date(nuevaFechaCorta + 'T12:00:00').toISOString();

    // Cuenta destino del ingreso/enganche, editable en este modal (ver Bug 3:
    // antes se usaba window._estadoPago global, que podía traer la cuenta de
    // otra venta). Se sobreescribe aquí lo que se guardó al capturar.
    const selCuentaReceptora = document.getElementById('authCuentaReceptora');
    if (selCuentaReceptora && selCuentaReceptora.value) {
        v.datosVenta.cuentaReceptora = selCuentaReceptora.value;
        v.datosVenta.etiquetaCuenta = selCuentaReceptora.options[selCuentaReceptora.selectedIndex]?.text || selCuentaReceptora.value;
    }

    // Reconstruir productosConStock/productosSinStock según lo que el admin
    // decidió en el bloque "Inventario: Entrega y Origen" (ubicación de
    // origen y si se entrega ahora o pasa a pendiente). Los artículos con
    // salida operativa ya aplicada (mercancía ya entregada al capturar) nunca
    // entran a esta lista editable y se preservan tal cual.
    const _invCtx = window._authVentaInventarioEditableCtx;
    if (_invCtx && Array.isArray(_invCtx.filas) && _invCtx.filas.length > 0) {
        const nuevosConStock = [];
        const nuevosSinStock = [];
        _desenvolverListaVentaPendiente(v.args[8]).forEach(x => {
            if (x.salidaOperativaAplicada === true) nuevosConStock.push(x);
        });
        // Las piezas reservadas para entrega posterior no se editan aquí: se conservan.
        _desenvolverListaVentaPendiente(v.args[9]).forEach(x => {
            if (x.modoEntrega === 'almacen_despues') nuevosSinStock.push(x);
        });
        for (const fila of _invCtx.filas) {
            const chk = document.querySelector(`.authInvEntregaChk[data-row="${fila.rowId}"]`);
            const sel = document.querySelector(`.authInvUbicacionSel[data-row="${fila.rowId}"]`);
            const seEntrega = chk ? chk.checked : false;
            const nombreArt = fila.x.item?.nombre || fila.x.prod?.nombre || 'un producto';
            if (seEntrega) {
                const ubicacionElegida = sel ? sel.value : '';
                if (!ubicacionElegida) {
                    return alert(`Selecciona la ubicación de origen para "${nombreArt}" antes de autorizar, o desmárcalo de "Se entrega".`);
                }
                nuevosConStock.push({
                    ...fila.x,
                    item: { ...fila.x.item, ubicacionElegida },
                    requiereCompra: false,
                    generarEntregaPendiente: false,
                    motivo: ''
                });
            } else if (fila.origenInicial === 'con') {
                // Recién retenido por el admin: sí hay stock, solo no se entrega hoy.
                nuevosSinStock.push({
                    ...fila.x,
                    requiereCompra: false,
                    generarEntregaPendiente: true,
                    motivo: 'Retenido por decisión de auditoría en la Bóveda'
                });
            } else {
                // No se tocó: se conserva tal cual llegó (incluye su requiereCompra
                // y motivo reales, p. ej. "sin stock disponible" — no cancelar la
                // requisición de compra solo porque no se editó esta fila).
                nuevosSinStock.push({ ...fila.x });
            }
        }
        v.args[8] = _envolverListaVentaPendiente(nuevosConStock);
        v.args[9] = _envolverListaVentaPendiente(nuevosSinStock);
    }
    window._authVentaInventarioEditableCtx = null;
    
    // NUEVOS CAMPOS: Capturar ajustes de crédito si aplica
    const nuevoPlazoCreditoInput = document.getElementById('authPlazoCreditoAjuste');
    const nuevoAbonoPeriodoInput = document.getElementById('authAbonoPeriodoAjuste');
    
    if (nuevoTotal <= 0) return alert("El total de la venta debe ser mayor a 0.");

    // 2. Modificar dinámicamente los argumentos antes de inyectar a la base de datos real
    v.totalVenta = nuevoTotal;
    v.args[1] = nuevoTotal; // totalContado original
    v.args[2] = nuevoEnganche; // enganche original
    
    // Si es crédito, recalcular el saldo pendiente financiero CON LA MATEMÁTICA CORRECTA
    if (v.args[0] === "credito" && v.args[4]) {
        const saldoFinanciado = nuevoTotal - nuevoEnganche;
        v.args[3] = saldoFinanciado; 
        
        // AJUSTAR PLAZO Y ABONO SI SE MODIFICARON
        if (nuevoPlazoCreditoInput) {
            const nuevoPlazoCreditoValor = parseInt(nuevoPlazoCreditoInput.value) || (v.args[4].plazo || v.args[4].pagos || 1);
            const nuevoAbonoPeriodo = parseFloat(nuevoAbonoPeriodoInput.value) || (saldoFinanciado / nuevoPlazoCreditoValor);
            
            // CORRECCIN: La deuda real en el sistema es la suma de los pagarés.
            const totalDeudaFinanciera = parseFloat((nuevoAbonoPeriodo * nuevoPlazoCreditoValor).toFixed(2));

            v.args[4].plazo = nuevoPlazoCreditoValor;
            v.args[4].pagos = nuevoPlazoCreditoValor;
            v.args[4].abono = parseFloat(nuevoAbonoPeriodo.toFixed(2));
            v.args[4].total = totalDeudaFinanciera; // Matemática blindada
            
            // Recalcular valor pagaré visual 
            v.args[4].valorPagare = parseFloat((totalDeudaFinanciera + nuevoEnganche).toFixed(2));
        } else {
            v.args[4].total = saldoFinanciado;
        }
    } 
    // Si es un apartado, actualizar el saldo que resta liquidar
    else if (v.args[0] === "apartado") {
        v.args[3] = nuevoTotal - nuevoEnganche; 
    }

    // Actualizar las marcas de tiempo oficiales de auditoría
    v.args[6] = window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date(nuevaFechaIso)) : nuevaFechaCorta; 
    v.args[7] = nuevaFechaIso; 

    // Actualizar el espejo del objeto de impresión para futuras reimpresiones
    v.datosVenta.total = nuevoTotal;
    v.datosVenta.enganche = nuevoEnganche;
    v.datosVenta.fecha = v.args[6];
    v.datosVenta.fechaIso = nuevaFechaIso;
    v.datosVenta.saldoPendiente = v.args[3];
    v.datosVenta.tipoComprobante = "Ticket de Venta Oficial (Autorizado)";
    if (v.args[0] === "credito" && v.args[4]) {
        v.datosVenta.planCredito = v.args[4];
        v.datosVenta.plan = v.args[4];
        v.datosVenta.pagaresPreview = _generarPagaresPreviewVentaCredito({
            folio: v.args[5],
            cliente: v.datosVenta.cliente,
            fechaBaseIso: nuevaFechaIso,
            plan: v.args[4],
            periodicidad: v.datosVenta.periodicidad || "semanal"
        });
    }

    if (v.args[0] === "credito") {
        const periodicidadCredito = v.datosVenta.periodicidad || "semanal";
        const capitalBase = Math.max(0, Number(v.datosVenta.totalMercancia || nuevoTotal || 0) - nuevoEnganche);
        const planNormalizado = _normalizarPlanCreditoVenta(v.args[4], capitalBase, periodicidadCredito, window._estadoPago?.planIndex || 0);
        if (!planNormalizado) return alert("No se puede autorizar: el plan de credito no genera pagos validos. Revisa la configuracion global de credito.");
        v.args[4] = planNormalizado;
        v.datosVenta.planCredito = planNormalizado;
        v.datosVenta.plan = planNormalizado;
        v.datosVenta.saldoPendiente = planNormalizado.total;
        v.datosVenta.pagaresPreview = _generarPagaresPreviewVentaCredito({
            folio: v.args[5],
            cliente: v.datosVenta.cliente,
            fechaBaseIso: nuevaFechaIso,
            plan: planNormalizado,
            periodicidad: periodicidadCredito
        });
    }

    // 3. Ejecutar el motor de transacciones del POS original (GUARDA SILENCIOSAMENTE EN DB)
    window._vendedorSeleccionado = v.vendedorSeleccionado;
    const autorizada = await window.ejecutarVentaAutorizadaReal(...v.args, v.datosVenta);
    if (autorizada === false) return;

    // 🔒 Si esta venta autorizada era una conversión de apartado a crédito,
    // la mercancía deja de depender de la reserva del apartado: a partir de
    // aquí el seguimiento lo hace el mecanismo normal de entrega de venta a
    // crédito (documentosEntrega / decisión de entrega), igual que cualquier
    // otra venta a crédito.
    const esConversionApartadoAutorizada = !!(v.tipo === "conversion_apartado_credito" || v.origenApartadoFolio || v.datosVenta?.origenApartadoFolio);
    if (esConversionApartadoAutorizada && typeof window.liberarReservasPorFolio === 'function') {
        const folioApartadoOrigen = v.origenApartadoFolio || v.datosVenta?.origenApartadoFolio || v.args?.[5];
        window.liberarReservasPorFolio(folioApartadoOrigen, 'Convertido a crédito y autorizado en Bóveda');
    }

    // 4. Marcar como aprobada y conservar el registro en la bóveda
    const resSyncAprobada = await StorageService.actualizarAtomo("ventasPendientes", v.idCuarentena, {
        estado: 'Aprobado', status: 'Aprobado', estatus: 'Aprobado',
        fechaResolucionIso: _ventaFechaAhoraIso(),
        fechaResolucion: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : null,
        motivoResolucion: 'Autorizado por auditoría'
    });
    if (resSyncAprobada.subioANube === false) {
        alert("⚠️ La venta se autorizó localmente, pero no se pudo confirmar en la nube (sin conexión). No cierres esta pantalla todavía — reintenta cuando tengas señal, o otras cajas podrían seguir viéndola como pendiente.");
    }
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'BOVEDA_VENTA_APROBADA',
            modulo: 'Ventas',
            entidad: 'venta',
            entidadId: _authFolioVentaPendiente(v) || v?.args?.[5] || '',
            detalle: 'Venta aprobada desde la bóveda de autorizaciones',
            monto: Number(v?.totalVenta || v?.datosVenta?.total || 0),
            severidad: 'info',
            datos: {
                folio: _authFolioVentaPendiente(v) || v?.args?.[5] || '',
                metodoPago: v?.args?.[0] || null,
                estado: 'Aprobado'
            }
        });
    }
    document.querySelector('[data-modal=auth-venta]').remove();
    
    alert("Venta corregida y autorizada de forma silenciosa.\n\nEl sistema financiero ha sido actualizado. El cajero podrá generar el ticket definitivo desde la opción 'Reimprimir Ticket' si el cliente lo requiere.");
    if (typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
    // Antes se redibujaban estas 3 pantallas completas aunque no estuvieran a la vista; navA ya las
    // vuelve a dibujar cuando se abren, así que solo se redibuja la que está visible.
    const _visible = (id) => { const el = document.getElementById(id); return !!el && !el.classList.contains('oculto'); };
    if (_visible('apartados') && typeof renderApartados === 'function') renderApartados();
    if (_visible('cuentasxcobrar') && typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
    if (_visible('abonosdirectos') && typeof renderAbonosDirectos === 'function') renderAbonosDirectos();
}

window.rechazarVentaCuarentena = function(index) {
    return window.bloquearBotonDurante('btnRechazarVentaCuarentena', _rechazarVentaCuarentenaAsync(index));
};
async function _rechazarVentaCuarentenaAsync(index) {
    const resPendiente = _authResolverVentaPendiente(index);
    const ventasP = resPendiente.ventasP;
    index = resPendiente.index;
    const v = resPendiente.venta;
    if (!v) return;
    const folio = _authFolioVentaPendiente(v);
    const docsEntregaActivos = StorageService.get("documentosEntrega", [])
        .filter(d => d.folioVenta === folio && d.estado !== 'Cancelado');
    const tieneSalidaOperativa = docsEntregaActivos.length > 0 || _desenvolverListaVentaPendiente(v.args?.[8]).some(x => x.salidaOperativaAplicada || x.item?.salidaOperativaAplicada);
    const mensaje = tieneSalidaOperativa
        ? `Esta venta provisional tiene mercancía entregada/documentada.\n\nAl rechazarla se reingresará inventario, se cancelará el vale de entrega y se retirará de la Bóveda.\n\n¿Deseas continuar?`
        : "¿Deseas eliminar permanentemente esta venta provisional sin afectar inventario ni caja?";
    if (!confirm(mensaje)) return;

    // 📋 Si hay mercancía entregada, un admin debe capturar la condición de
    // cada pieza antes de reingresarla (nuevo vs segunda). El resto del
    // flujo continúa dentro del callback una vez capturada (o de inmediato
    // si no había nada entregado / no hay permisos, el callback simplemente
    // no se llama).
    _cancelCapturarCondicionYContinuar(folio, (condicionesArticulos) => {
        _continuarRechazoVentaCuarentena({ v, folio, tieneSalidaOperativa, condicionesArticulos });
    });
}

async function _continuarRechazoVentaCuarentena({ v, folio, tieneSalidaOperativa, condicionesArticulos }) {
    if (v && (v.tipo === "conversion_apartado_credito" || v.origenApartadoFolio || v.datosVenta?.origenApartadoFolio)) {
        const folioApartado = v.origenApartadoFolio || v.datosVenta?.origenApartadoFolio || v.args?.[5];
        const apartados = StorageService.get("apartados", []);
        const idxApartado = apartados.findIndex(a => a.folio === folioApartado);
        if (idxApartado !== -1 && String(apartados[idxApartado].estado || '').toLowerCase().includes('pendiente')) {
            apartados[idxApartado].estado = "Pendiente";
            StorageService.set("apartados", apartados);
        }
    }
    if (tieneSalidaOperativa && folio) {
        _cancelReingresarInventarioPorVenta(folio, 'Rechazo de venta provisional en Boveda', condicionesArticulos || null);
    }
    if (folio && typeof window.liberarReservasPorFolio === 'function') {
        window.liberarReservasPorFolio(folio, 'Rechazo de venta provisional en Boveda');
    }
    if (folio) {
        const _spRech = StorageService.get("salidasPendientesVenta", []);
        if (_spRech.some(sp => sp.folioVenta === folio && sp.enRevisionBoveda === true)) {
            StorageService.set("salidasPendientesVenta", _spRech.map(sp =>
                (sp.folioVenta === folio && sp.enRevisionBoveda === true)
                    ? { ...sp, estatus: 'Cancelada', enRevisionBoveda: false, motivoCancelacion: 'Rechazo de venta provisional en Boveda' }
                    : sp));
        }
    }
    const resSyncRechazo = await StorageService.actualizarAtomo("ventasPendientes", v.idCuarentena, {
        estado: 'Rechazado', status: 'Rechazado', estatus: 'Rechazado',
        fechaResolucionIso: _ventaFechaAhoraIso(),
        fechaResolucion: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : null,
        motivoResolucion: 'Rechazado por auditoría'
    });
    if (resSyncRechazo.subioANube === false) {
        alert("⚠️ Se rechazó localmente, pero no se pudo confirmar en la nube (sin conexión). No cierres esta pantalla todavía — reintenta cuando tengas señal.");
    }
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'BOVEDA_VENTA_RECHAZADA',
            modulo: 'Ventas',
            entidad: 'venta',
            entidadId: folio || '',
            detalle: 'Venta rechazada desde la bóveda de autorizaciones',
            monto: Number(v?.totalVenta || v?.datosVenta?.total || 0),
            severidad: 'alerta',
            datos: {
                folio: folio || '',
                motivo: 'Rechazado por auditoría',
                estado: 'Rechazado'
            }
        });
    }
    document.querySelector('[data-modal=auth-venta]').remove();
    if (typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
    if (typeof renderApartados === 'function') renderApartados();
}

// =====================================================================
// : CENTRO DE CANCELACIONES
// =====================================================================
window._cancelacionTipo = window._cancelacionTipo || 'venta';

function _cancelEsc(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function _cancelDinero(v) {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(v) || 0);
}

function _cancelIsoAhora() {
    return window.localISO ? window.localISO(new Date()) : new Date().toISOString();
}

function _cancelSelectorCuenta(id) {
    return window._buildSelectorCuentas
        ? window._buildSelectorCuentas(id, false)
        : `<select id="${id}" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;"><option value="efectivo">Efectivo</option></select>`;
}

function _cancelCuentaSeleccionada(id) {
    const sel = document.getElementById(id);
    return {
        cuentaId: sel?.value || 'efectivo',
        etiqueta: sel && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex].text : 'Efectivo'
    };
}

// 🎟️ Suma cuánto de un folio se cubrió con cupón (no efectivo real) --
// se usa para que la cancelación NUNCA reembolse la parte de cupón como si
// fuera dinero recibido. Solo cuenta usos que no hayan sido ya anulados por
// una cancelación anterior (evita restar dos veces si algo se reintenta).
function _cancelMontoCuponEnFolio(folio) {
    if (!folio) return 0;
    const cupones = StorageService.get("cuponesCliente", []);
    let total = 0;
    cupones.forEach(c => {
        (c.historialUso || []).forEach(u => {
            if (u.folioDestino === folio && !u.anuladoPorCancelacion) total += Number(u.monto || 0);
        });
    });
    return total;
}

function _cancelTotalPagadoVenta(folio, venta = null, pendiente = null) {
    const montoCupon = _cancelMontoCuponEnFolio(folio);
    const cxc = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folio);
    const ap = StorageService.get("apartados", []).find(a => a.folio === folio);
    if (cxc) return Math.max(0, (Number(cxc.engancheRecibido || cxc.enganche || 0) + (cxc.abonos || []).reduce((s, a) => s + Number(a.monto || 0), 0)) - montoCupon);
    if (ap) return Math.max(0, (Number(ap.enganche || 0) + (ap.abonos || []).reduce((s, a) => s + Number(a.monto || 0), 0)) - montoCupon);
    if (pendiente) {
        const metodo = pendiente.args?.[0] || pendiente.datosVenta?.metodo;
        const total = Number(pendiente.args?.[1] || pendiente.totalVenta || pendiente.datosVenta?.total || 0);
        const enganche = Number(pendiente.args?.[2] || pendiente.datosVenta?.enganche || 0);
        return Math.max(0, ((metodo === 'contado' || metodo === 'transferencia') ? total : enganche) - montoCupon);
    }
    const metodo = venta?.metodoPago || venta?.metodo;
    const base = (metodo === 'contado' || metodo === 'transferencia') ? Number(venta?.total || 0) : Number(venta?.enganche || 0);
    return Math.max(0, base - montoCupon);
}

function _cancelInfoDineroVenta(folio, venta = null, pendiente = null) {
    const movimientos = StorageService.get("movimientosCaja", [])
        .filter(m => String(m.tipo || '').toLowerCase() === 'ingreso')
        .filter(m => String(m.referencia || '').includes(folio) || String(m.folio || '') === String(folio));
    if (movimientos.length > 0) {
        return {
            monto: movimientos.reduce((s, m) => s + Number(m.monto || 0), 0),
            cuentas: [...new Set(movimientos.map(m => m.etiquetaCuenta || m.cuenta || 'Sin cuenta'))],
            fuente: 'Movimientos de caja'
        };
    }

    const cxc = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folio);
    if (cxc) {
        const partes = [];
        if (Number(cxc.engancheRecibido || cxc.enganche || 0) > 0) partes.push({ monto: Number(cxc.engancheRecibido || cxc.enganche || 0), cuenta: 'Cuenta de venta/enganche' });
        (cxc.abonos || []).forEach(a => partes.push({ monto: Number(a.monto || 0), cuenta: a.etiquetaCuenta || a.cuentaId || a.medioPago || 'Sin cuenta' }));
        return {
            monto: partes.reduce((s, p) => s + p.monto, 0),
            cuentas: [...new Set(partes.map(p => p.cuenta))],
            fuente: 'Crédito / abonos'
        };
    }

    const ap = StorageService.get("apartados", []).find(a => a.folio === folio);
    if (ap) {
        const partes = [];
        if (Number(ap.enganche || 0) > 0) partes.push({ monto: Number(ap.enganche || 0), cuenta: 'Cuenta de apartado inicial' });
        (ap.abonos || []).forEach(a => partes.push({ monto: Number(a.monto || 0), cuenta: a.etiquetaCuenta || a.cuentaId || 'Sin cuenta' }));
        return {
            monto: partes.reduce((s, p) => s + p.monto, 0),
            cuentas: [...new Set(partes.map(p => p.cuenta))],
            fuente: 'Apartado / abonos'
        };
    }

    const metodo = pendiente?.args?.[0] || pendiente?.datosVenta?.metodo || venta?.metodoPago || venta?.metodo;
    const total = Number(pendiente?.args?.[1] || pendiente?.totalVenta || pendiente?.datosVenta?.total || venta?.total || 0);
    const enganche = Number(pendiente?.args?.[2] || pendiente?.datosVenta?.enganche || venta?.enganche || 0);
    const monto = (metodo === 'contado' || metodo === 'transferencia') ? total : enganche;
    return {
        monto,
        cuentas: [pendiente?.datosVenta?.etiquetaCuenta || window._estadoPago?.etiquetaCuenta || 'Pendiente de autorización / caja no oficial'],
        fuente: pendiente ? 'Venta en cuarentena' : 'Venta'
    };
}

function _cancelContextoVentaHTML(folio, venta = null, pendiente = null) {
    const cxc = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folio);
    const ap = StorageService.get("apartados", []).find(a => a.folio === folio);
    const datos = pendiente?.datosVenta || {};
    const metodo = venta?.metodoPago || venta?.metodo || cxc?.metodo || (ap ? 'apartado' : '') || pendiente?.args?.[0] || datos.metodo || '-';
    const total = Number(venta?.total || cxc?.totalContadoOriginal || ap?.importeApartado || pendiente?.totalVenta || pendiente?.args?.[1] || datos.total || 0);
    const enganche = Number(venta?.enganche || cxc?.engancheRecibido || ap?.enganche || pendiente?.args?.[2] || datos.enganche || 0);
    const saldo = Number(venta?.saldoAFinanciar || cxc?.saldoActual || ap?.saldoPendiente || pendiente?.args?.[3] || datos.saldoPendiente || 0);
    const plan = venta?.plan || cxc?.plan || pendiente?.args?.[4] || datos.plan || null;
    const periodicidad = venta?.periodicidad || cxc?.periodicidad || datos.periodicidad || 'semanal';
    const articulos = venta?.articulos || cxc?.articulos || ap?.articulos || datos.articulos || [];
    const dinero = _cancelInfoDineroVenta(folio, venta, pendiente);
    const docsEntrega = StorageService.get("documentosEntrega", []).filter(d => d.folioVenta === folio && d.estado !== 'Cancelado');

    const plazoTexto = metodo === 'credito'
        ? `${plan?.meses || plan?.plazo || '-'} meses / ${plan?.pagos || '-'} pagos ${periodicidad}${plan?.abono ? ` de ${_cancelDinero(plan.abono)}` : ''}`
        : (metodo === 'apartado' ? `Apartado. Saldo pendiente: ${_cancelDinero(saldo)}` : 'No aplica');

    const productosHTML = articulos.length
        ? `<table style="width:100%;border-collapse:collapse;margin-top:6px;font-size:12px;">
            <thead><tr style="background:#f1f5f9;"><th style="text-align:left;padding:6px;">Producto</th><th style="text-align:center;padding:6px;">Cant.</th><th style="text-align:right;padding:6px;">Importe</th></tr></thead>
            <tbody>${articulos.map(a => {
                const cant = Number(a.cantidad || 1);
                const precio = Number(a.precioContado || a.precio || 0);
                return `<tr><td style="padding:6px;border-bottom:1px solid #e5e7eb;">${_cancelEsc(a.nombre || '-')} ${a.colorElegido ? `<br><small>Color: ${_cancelEsc(a.colorElegido)}</small>` : ''}</td><td style="padding:6px;text-align:center;border-bottom:1px solid #e5e7eb;">${cant}</td><td style="padding:6px;text-align:right;border-bottom:1px solid #e5e7eb;">${_cancelDinero(precio * cant)}</td></tr>`;
            }).join('')}</tbody>
        </table>`
        : '<div style="color:#94a3b8;font-size:12px;">Sin detalle de productos.</div>';

    return `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
            <div><span style="color:#64748b;">Importe total venta:</span><br><b>${_cancelDinero(total)}</b></div>
            <div><span style="color:#64748b;">Método:</span><br><b>${_cancelEsc(metodo)}</b></div>
            <div><span style="color:#64748b;">Dinero recibido:</span><br><b style="color:#059669;">${_cancelDinero(dinero.monto)}</b></div>
            <div><span style="color:#64748b;">Recibido en:</span><br><b>${_cancelEsc(dinero.cuentas.join(', ') || '-')}</b><br><small>${_cancelEsc(dinero.fuente)}</small></div>
            <div><span style="color:#64748b;">Enganche/anticipo:</span><br><b>${_cancelDinero(enganche)}</b></div>
            <div><span style="color:#64748b;">Plazo:</span><br><b>${_cancelEsc(plazoTexto)}</b></div>
        </div>
        <div style="margin-top:10px;"><b>Producto vendido</b>${productosHTML}</div>
        <div style="margin-top:10px;color:${docsEntrega.length ? '#b91c1c' : '#64748b'};"><b>Entregas emitidas:</b> ${docsEntrega.length}</div>
    `;
}

function _cancelRegistrarHistorial(registro) {
    const historial = StorageService.get("historialCancelaciones", []);
    historial.push({
        id: Date.now() + Math.random(),
        fecha: _cancelIsoAhora(),
        usuario: (() => {
            try { return JSON.parse(sessionStorage.getItem('sesionActiva') || '{}')?.nombre || ''; }
            catch { return ''; }
        })(),
        ...registro
    });
    StorageService.set("historialCancelaciones", historial);
}

function _cancelTieneIngresoCaja(folio) {
    return StorageService.get("movimientosCaja", []).some(m =>
        String(m.tipo || '').toLowerCase() === 'ingreso' &&
        (String(m.referencia || '').includes(folio) || String(m.folio || '') === String(folio))
    );
}

function _cancelFechaKey(valor) {
    if (!valor) return '';
    const d = window.parseFechaMX ? window.parseFechaMX(valor) : new Date(valor);
    if (!d || isNaN(d.getTime())) return String(valor).slice(0, 10);
    return window.getFechaLocalMX ? window.getFechaLocalMX(d) : d.toISOString().slice(0, 10);
}

function _cancelMarcarMovimientosOrigen({ folio, referenciaBase, motivo, tipoCancelacion, monto, fecha, cuentaId, idOperacion }) {
    let movimientos = StorageService.get("movimientosCaja", []);
    let marcados = 0;
    const refNorm = String(referenciaBase || folio || '').toUpperCase();
    const folioNorm = String(folio || '').toUpperCase();
    const montoObjetivo = Number(monto || 0);
    const fechaObjetivo = _cancelFechaKey(fecha);
    const cuentaObjetivo = String(cuentaId || '').trim();
    const idObjetivo = String(idOperacion || '').trim();

    movimientos = movimientos.map(m => {
        const texto = `${m.folio || ''} ${m.referencia || ''} ${m.concepto || ''}`.toUpperCase();
        const esIngreso = String(m.tipo || '').toLowerCase() === 'ingreso';
        const coincideReferencia = refNorm && texto.includes(refNorm);
        const coincideFolioSeguro = !refNorm && folioNorm && texto.includes(folioNorm);
        const coincideAbonoLegacy = tipoCancelacion === 'abono' && folioNorm && texto.includes(folioNorm) && (texto.includes('ABONO') || texto.includes('ABN') || texto.includes('APARTADO'));
        if (!esIngreso || m.reversadoCancelacion || (!coincideReferencia && !coincideFolioSeguro && !coincideAbonoLegacy)) return m;
        if (idObjetivo && String(m.idOperacion || '') !== idObjetivo) return m;
        if (tipoCancelacion === 'abono' && !idObjetivo) {
            if (montoObjetivo > 0 && Math.abs(Number(m.monto || 0) - montoObjetivo) > 0.01) return m;
            if (fechaObjetivo && _cancelFechaKey(m.fecha || m.fechaISO || m.createdAt) !== fechaObjetivo) return m;
            if (cuentaObjetivo && String(window.claveBancoVisible ? window.claveBancoVisible(m.cuenta || m.cuentaId || '') : (m.cuenta || m.cuentaId || '')) !== String(window.claveBancoVisible ? window.claveBancoVisible(cuentaObjetivo) : cuentaObjetivo)) return m;
            if (marcados > 0) return m;
        }
        marcados++;
        return {
            ...m,
            reversadoCancelacion: true,
            fechaReversaCancelacion: _cancelIsoAhora(),
            motivoReversaCancelacion: motivo,
            tipoCancelacion: tipoCancelacion || 'cancelacion'
        };
    });

    if (marcados > 0) StorageService.set("movimientosCaja", movimientos);
    return marcados;
}

async function _cancelLimpiarPendientesRelacionados(folio, motivo) {
    // 🛡️ Igual que en _normalizarFechasPendientesAutorizacion: se corrige
    // registro por registro con removeAtomo/actualizarAtomo (transacción real
    // contra Firestore), nunca subiendo el arreglo completo con .set() — para
    // no arriesgarnos a pisar una aprobación/rechazo hecha en otro dispositivo
    // justo en ese instante.
    const folioNorm = String(folio || '').toUpperCase();

    const ventasPendientes = StorageService.get("ventasPendientes", []);
    for (const v of ventasPendientes) {
        const ref = String(v.datosVenta?.folio || v.folio || v.args?.[5] || v.origenApartadoFolio || v.datosVenta?.origenApartadoFolio || '').toUpperCase();
        if (ref !== folioNorm) continue;
        const idVal = v.idCuarentena || v.id;
        if (!idVal) continue;
        await StorageService.removeAtomo("ventasPendientes", idVal);
    }

    const abonosPendientes = StorageService.get("abonosPendientes", []);
    for (const a of abonosPendientes) {
        const ref = String(a.folioCXC || a.folioApartado || '').toUpperCase();
        if (ref !== folioNorm || a.estado === 'Cancelado') continue;
        const idVal = a.idCuarentena || a.id;
        if (!idVal) continue;
        await StorageService.actualizarAtomo("abonosPendientes", idVal, {
            estado: 'Cancelado',
            status: 'Cancelado',
            estatus: 'Cancelado',
            canceladoPor: 'cancelacion_relacionada',
            fechaCancelacion: _cancelIsoAhora(),
            motivoCancelacion: motivo
        });
    }
}

function _cancelRegistrarReembolso({ monto, cuentaId, etiqueta, concepto, referencia, clienteNombre, tipo, motivo, emitirComprobante, registrarMovimiento = true }) {
    if (Number(monto || 0) <= 0) return;

    let movimientoOk = true;
    if (registrarMovimiento) {
        if (typeof window._egresarCuenta === 'function') {
            movimientoOk = window._egresarCuenta({ monto, cuentaId, etiqueta, concepto, referencia, fecha: _cancelIsoAhora() }) !== false;
        } else {
            const movs = StorageService.get("movimientosCaja", []);
            movs.push({
                id: Date.now() + Math.random(),
                tipo: "egreso",
                concepto,
                monto,
                fecha: _cancelIsoAhora(),
                cuenta: cuentaId,
                etiquetaCuenta: etiqueta,
                medioPago: String(cuentaId).startsWith('caja_') || cuentaId === 'efectivo' ? 'efectivo' : 'transferencia',
                referencia
            });
            StorageService.set("movimientosCaja", movs);
        }
    }

    // 🐛 CORREGIDO: `movimientoOk` arrancaba en `true` y solo se reescribía
    // dentro del `if (registrarMovimiento)` — si no había devolución de
    // dinero, ese bloque se saltaba y `movimientoOk` se quedaba en `true`
    // "por default", así que el comprobante se emitía igual aunque no
    // hubiera pasado ningún movimiento de caja real. Ahora también se exige
    // `registrarMovimiento` explícitamente.
    if (registrarMovimiento && emitirComprobante && movimientoOk) {
        generarComprobanteDevolucionCancelacion({ tipo, referencia, clienteNombre, monto, cuenta: etiqueta, motivo });
    }

    return movimientoOk;
}

// =====================================================================
// 📋 CONDICIÓN DE MERCANCÍA DEVUELTA (cancelación de venta con entrega)
// ---------------------------------------------------------------------
// Cuando el cliente ya tenía la mercancía en su poder (hubo documento de
// entrega activo), NO se reingresa como stock nuevo automáticamente.
// Un admin debe capturar, artículo por artículo, el estado en que
// regresa y a dónde se destina: Nuevo (solo si está en perfecto estado,
// ej. cliente se arrepintió sin abrir) o Segunda (dañado/incompleto,
// siempre forzado a segunda). Requiere nota obligatoria.
// =====================================================================

// Junta los artículos candidatos a devolución física para uno o varios
// folios relacionados. Antes esta función decidía "califica o no" por su
// cuenta (documentosEntrega, o salidaOperativaAplicada === true) y si nada
// calificaba, la pregunta ni aparecía — que fue exactamente el problema
// reportado: una venta cuya bandera interna no quedó bien puesta se
// canceló sin preguntar nunca. Ahora la función solo JUNTA información
// (qué se sabe de la venta), no decide nada: se listan TODOS los artículos
// de la venta, y es el operador quien marca/desmarca cuáles regresan
// realmente. Fuentes:
// 1) documentosEntrega activos del folio (si existen, se usan como fuente
//    primaria por artículo — ya traen su propio color/ubicación de entrega).
// 2) Los articulos de la venta en ventasRegistradas — TODOS, sin filtrar
//    por salidaOperativaAplicada. Esa bandera se conserva solo como pista
//    visual ("el sistema registró que esto salió de tienda"), nunca como
//    filtro que oculte un artículo de la lista.
function _cancelArticulosEntregadosPorFolio(folioOFolios) {
    const folios = new Set((Array.isArray(folioOFolios) ? folioOFolios : [folioOFolios]).filter(Boolean).map(String));
    const vistos = new Set(); // dedup por productoId+color+ubicacion, evita listar 2 veces lo mismo si ya vino de documentosEntrega
    const candidatos = [];

    StorageService.get("documentosEntrega", [])
        .filter(d => folios.has(String(d.folioVenta)) && d.estado !== 'Cancelado')
        .forEach(d => {
            (d.articulos || []).forEach(a => {
                const productoId = a.productoId || a.id;
                if (!productoId) return;
                const color = a.colorElegido || a.color || 'General';
                const ubicacion = a.ubicacionElegida || a.ubicacion || 'General';
                vistos.add(`${productoId}|${color}|${ubicacion}`);
                candidatos.push({
                    productoId,
                    nombre: a.nombre || 'Artículo',
                    cantidad: Number(a.cantidad || 1),
                    color, ubicacion,
                    salidaConfirmadaPorSistema: true
                });
            });
        });

    StorageService.get("ventasRegistradas", [])
        .filter(v => folios.has(String(v.folio)))
        .forEach(v => {
            (v.articulos || []).forEach(a => {
                const productoId = a.productoId || a.id;
                const cantidad = Number(a.cantidad || 0);
                if (!productoId || cantidad <= 0) return;
                const color = a.colorElegido || a.color || 'General';
                const ubicacion = a.ubicacionElegida || a.ubicacion || 'General';
                const clave = `${productoId}|${color}|${ubicacion}`;
                if (vistos.has(clave)) return; // ya vino de documentosEntrega, no duplicar
                vistos.add(clave);
                candidatos.push({
                    productoId,
                    nombre: a.nombre || 'Artículo',
                    cantidad,
                    color, ubicacion,
                    salidaConfirmadaPorSistema: a.salidaOperativaAplicada === true
                });
            });
        });

    return candidatos;
}

// Punto de entrada: SIEMPRE pregunta SÍ/NO ("¿el cliente te va a entregar
// el producto?") en cuanto la venta tenga al menos un artículo — ya no
// depende de que el sistema haya "calificado" algo como candidato. Si es
// sí, muestra el detalle (con todos los artículos de la venta) para que el
// operador marque cuáles y cuántos regresan de verdad. `callback` recibe:
//   - null                    → la venta no tiene artículos que capturar
//                                (caso degenerado) o sin permisos/cancelado.
//   - { tipo: 'sin-devolucion' } → confirmado explícitamente: el cliente NO
//                                regresa el producto.
//   - [ {...} , ... ]          → artículos confirmados que sí regresan,
//                                todos con destino:'segunda' o 'nuevo' según
//                                lo que haya elegido el operador.
function _cancelCapturarCondicionYContinuar(folioOFolios, callback) {
    const candidatos = _cancelArticulosEntregadosPorFolio(folioOFolios);
    if (candidatos.length === 0) { callback(null); return; }
    if (!_ventasRequireAdmin('Registrar devolución de mercancía')) return;
    _cancelAbrirModalDevolucion(folioOFolios, candidatos, callback);
}

function _cancelAbrirModalDevolucion(folioOFolios, candidatos, callback) {
    document.querySelector('[data-modal="cancel-devolucion"]')?.remove();
    window._cancelDevolucionCallback = callback;
    window._cancelDevolucionCandidatos = candidatos;
    window._cancelDevolucionFolios = folioOFolios;

    // ¿Hay evidencia de que algo salió de tienda (documento de entrega o salida aplicada)?
    // Si no la hay, lo más probable es que la mercancía solo esté reservada: el texto lo dice
    // para no afirmar una entrega que el sistema no registró.
    const hayEvidenciaSalida = candidatos.some(a => a.salidaConfirmadaPorSistema);

    const filas = candidatos.map((a, i) => `
        <div style="border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;margin-bottom:8px;">
            <div style="display:flex;align-items:center;gap:10px;">
                <input type="checkbox" id="devChk_${i}" ${a.salidaConfirmadaPorSistema ? 'checked' : ''} style="width:18px;height:18px;flex-shrink:0;">
                <div style="flex:1;min-width:0;">
                    <div style="font-weight:bold;color:#0f172a;">${_cancelEsc(a.nombre)}</div>
                    <div style="color:#64748b;font-size:12px;">${_cancelEsc(a.color)} / ${_cancelEsc(a.ubicacion)}${a.salidaConfirmadaPorSistema ? ' · <span style="color:#16a34a;">✓ el sistema registró que esto salió de tienda</span>' : ' · <span style="color:#b45309;">el sistema no tiene registro de salida — revisa tú si de verdad se entregó</span>'}</div>
                </div>
                <label style="font-size:11px;color:#475569;">Cant.
                    <input type="number" id="devCant_${i}" value="${a.cantidad}" min="1" max="${a.cantidad}" step="1" style="width:60px;padding:6px;border:1px solid #cbd5e1;border-radius:6px;margin-left:4px;">
                </label>
            </div>
            <div style="margin-top:8px;">
                <select id="devDestino_${i}" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;">
                    <option value="" selected>— Elige: ¿en qué estado regresa la pieza? —</option>
                    <option value="segunda">🏷️ Reingresa como Segunda (dañada, usada o incompleta)</option>
                    <option value="nuevo">✨ Reingresa como Nuevo (perfecto estado, sin abrir/usar)</option>
                </select>
            </div>
        </div>`).join('');


    const html = `
    <div data-modal="cancel-devolucion" style="position:fixed;inset:0;background:rgba(15,23,42,0.82);z-index:10001;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:24px;">
        <div style="background:white;border-radius:14px;width:100%;max-width:560px;padding:24px;box-shadow:0 25px 60px rgba(0,0,0,0.35);">

            <div id="devPasoPregunta">
                ${hayEvidenciaSalida ? `
                <h2 style="margin:0 0 8px;color:#b91c1c;">📦 ¿El cliente te va a entregar de vuelta el producto?</h2>
                <p style="color:#64748b;font-size:13px;margin-bottom:18px;">Esta venta tiene mercancía que ya salió de la tienda. Antes de cancelar, indica si el cliente la va a regresar.</p>
                <div style="display:flex;gap:10px;">
                    <button onclick="_cancelDevolucionResponder(true)" style="flex:1;padding:16px;background:#059669;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">✅ Sí, me la entrega</button>
                    <button onclick="_cancelDevolucionResponder(false)" style="flex:1;padding:16px;background:#dc2626;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">🚫 No, se la queda</button>
                </div>` : `
                <h2 style="margin:0 0 8px;color:#b45309;">📦 ¿Esta mercancía ya se entregó al cliente?</h2>
                <p style="color:#64748b;font-size:13px;margin-bottom:10px;">El sistema <b>no tiene registro de que algo haya salido de la tienda</b> en esta venta; lo más probable es que solo esté <b>reservada</b>. Si es así, al cancelar se libera la reserva y no se reingresa nada al inventario.</p>
                <div style="display:flex;gap:10px;">
                    <button onclick="_cancelDevolucionResponder(false)" style="flex:1;padding:16px;background:#0f766e;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">🏬 No se entregó<br><small style="font-weight:normal;">(solo reservada)</small></button>
                    <button onclick="_cancelDevolucionResponder(true)" style="flex:1;padding:16px;background:#059669;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">↩️ Sí se entregó<br><small style="font-weight:normal;">y el cliente la regresa</small></button>
                </div>
                <p style="color:#94a3b8;font-size:12px;margin:10px 0 0;">Si sí se entregó y el cliente se la queda, tampoco se reingresa nada: elige la primera opción.</p>`}
                <button onclick="document.querySelector('[data-modal=&quot;cancel-devolucion&quot;]')?.remove()" style="width:100%;margin-top:12px;padding:11px;background:#e2e8f0;color:#475569;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Cerrar</button>
            </div>

            <div id="devPasoArticulos" style="display:none;">
                <h2 style="margin:0 0 8px;color:#059669;">📋 ¿Qué está regresando?</h2>
                <p style="color:#64748b;font-size:13px;margin-bottom:14px;">Desmarca lo que el cliente NO regresa. Para cada pieza, indica si reingresa como <b>Segunda</b> (ya se usó, se abrió o tiene algún detalle) o como <b>Nuevo</b> (perfecto estado, ej. el cliente se arrepintió sin abrirlo).</p>
                <div>${filas}</div>
                <label style="display:block;font-size:11px;font-weight:bold;color:#475569;margin-top:10px;">Observaciones (opcional)</label>
                <input type="text" id="devNota" placeholder="Ej. caja abierta, golpe en una esquina, sin control remoto..." style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;box-sizing:border-box;margin-top:4px;">
                <div style="display:flex;gap:10px;margin-top:16px;">
                    <button onclick="_cancelDevolucionEmitirActa()" style="flex:1;padding:12px;background:#1e40af;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">🖨️ Emitir acta para firma</button>
                </div>
                <div style="display:flex;gap:10px;margin-top:10px;">
                    <button onclick="document.getElementById('devPasoPregunta').style.display='block';document.getElementById('devPasoArticulos').style.display='none';" style="flex:1;padding:12px;background:#e2e8f0;color:#475569;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">← Regresar</button>
                    <button onclick="_cancelDevolucionConfirmarArticulos()" style="flex:2;padding:12px;background:#059669;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Continuar con la cancelación</button>
                </div>
            </div>

        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

window._cancelDevolucionResponder = function(seRegresa) {
    if (!seRegresa) {
        const callback = window._cancelDevolucionCallback;
        document.querySelector('[data-modal="cancel-devolucion"]')?.remove();
        window._cancelDevolucionCallback = null;
        window._cancelDevolucionCandidatos = null;
        if (typeof callback === 'function') callback({ tipo: 'sin-devolucion' });
        return;
    }
    document.getElementById('devPasoPregunta').style.display = 'none';
    document.getElementById('devPasoArticulos').style.display = 'block';
};

function _cancelDevolucionArticulosMarcados() {
    const candidatos = window._cancelDevolucionCandidatos || [];
    const nota = document.getElementById('devNota')?.value.trim() || '';
    const resultado = [];
    for (let i = 0; i < candidatos.length; i++) {
        const chk = document.getElementById(`devChk_${i}`);
        if (!chk || !chk.checked) continue;
        const cantidad = Math.max(1, Math.min(Number(document.getElementById(`devCant_${i}`)?.value) || candidatos[i].cantidad, candidatos[i].cantidad));
        // Sin opción preseleccionada: si no se elige, destino queda vacío y la confirmación se bloquea
        // (antes "Segunda" venía marcada y una pieza nueva podía reingresar como segunda por descuido).
        const destinoSel = document.getElementById(`devDestino_${i}`)?.value;
        const destino = destinoSel === 'nuevo' ? 'nuevo' : (destinoSel === 'segunda' ? 'segunda' : '');
        const estadoDevolucion = destino === 'nuevo' ? 'Nuevo (cancelación)' : (destino === 'segunda' ? 'Segunda (cancelación)' : '');
        resultado.push({ ...candidatos[i], cantidad, destino, estadoDevolucion, notaDevolucion: nota });
    }
    return resultado;
}

window._cancelDevolucionConfirmarArticulos = function() {
    const resultado = _cancelDevolucionArticulosMarcados();
    const sinDestino = resultado.filter(a => !a.destino);
    if (sinDestino.length) {
        return alert(`Elige en qué estado regresa cada pieza marcada (Nuevo o Segunda):\n\n- ${sinDestino.map(a => a.nombre).join('\n- ')}`);
    }
    const callback = window._cancelDevolucionCallback;
    document.querySelector('[data-modal="cancel-devolucion"]')?.remove();
    window._cancelDevolucionCallback = null;
    window._cancelDevolucionCandidatos = null;
    if (typeof callback === 'function') callback(resultado);
};

// 📄 Acta de entrega que el cliente firma al devolver la mercancía de una
// venta cancelada — mismo patrón que usan las "actas de devolución" de
// compras.js (window.TicketService.elegirFormato/openDocument), con línea
// de firma para el cliente y para la tienda.
window._cancelDevolucionEmitirActa = function() {
    const resultado = _cancelDevolucionArticulosMarcados();
    if (resultado.length === 0) return alert('Marca al menos un artículo para emitir el acta.');

    const folioOFolios = window._cancelDevolucionFolios;
    const folios = Array.isArray(folioOFolios) ? folioOFolios : [folioOFolios];
    const ventas = StorageService.get('ventasRegistradas', []);
    const venta = ventas.find(v => folios.map(String).includes(String(v.folio)));
    const cliente = venta?.clienteNombre || venta?.cliente?.nombre || 'Cliente';
    const folioTexto = folios.filter(Boolean).join(' / ');
    const nota = document.getElementById('devNota')?.value.trim() || '';

    const cfgEmpresa = StorageService.get('configEmpresa', {}) || {};
    const nombreEmpresa = cfgEmpresa.nombre || 'Mueblería Mi Pueblito';
    const fechaTexto = (typeof formatearFechaCortaMX === 'function') ? formatearFechaCortaMX(new Date()) : new Date().toLocaleDateString('es-MX');

    const filasArticulos = resultado.map(a => `
        <tr>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">${_cancelEsc(a.nombre)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">${_cancelEsc(a.color)} / ${_cancelEsc(a.ubicacion)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;">${a.cantidad}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">${a.destino === 'nuevo' ? 'Nuevo' : 'Segunda'}</td>
        </tr>`).join('');
    const hayNuevo = resultado.some(a => a.destino === 'nuevo');
    const haySegunda = resultado.some(a => a.destino !== 'nuevo');
    const textoDestino = hayNuevo && haySegunda
        ? 'según se indica en la tabla, cada artículo ingresa a inventario como <strong>Nuevo</strong> o <strong>Segunda</strong>'
        : hayNuevo
            ? 'la mercancía ingresa a inventario como <strong>Nuevo</strong>'
            : 'la mercancía ingresa a inventario como <strong>producto de Segunda</strong>';

    const html = `
    <div style="font-family:Arial,sans-serif;color:#0f172a;padding:10px;">
        <div style="text-align:center;margin-bottom:18px;">
            <h1 style="margin:0;font-size:18px;">${_cancelEsc(nombreEmpresa)}</h1>
            <h2 style="margin:6px 0 0;font-size:15px;color:#334155;">ACTA DE ENTREGA DE MERCANCÍA POR CANCELACIÓN DE VENTA</h2>
        </div>
        <div style="font-size:13px;margin-bottom:14px;">
            <div><strong>Folio de venta:</strong> ${_cancelEsc(folioTexto)}</div>
            <div><strong>Cliente:</strong> ${_cancelEsc(cliente)}</div>
            <div><strong>Fecha:</strong> ${_cancelEsc(fechaTexto)}</div>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:14px;">
            <thead>
                <tr style="background:#f1f5f9;">
                    <th style="padding:6px 8px;text-align:left;">Artículo</th>
                    <th style="padding:6px 8px;text-align:left;">Color / Ubicación</th>
                    <th style="padding:6px 8px;text-align:right;">Cantidad</th>
                    <th style="padding:6px 8px;text-align:left;">Reingresa como</th>
                </tr>
            </thead>
            <tbody>${filasArticulos}</tbody>
        </table>
        <div style="font-size:12px;color:#334155;margin-bottom:10px;">
            <strong>Observaciones:</strong> ${nota ? _cancelEsc(nota) : 'Ninguna. La mercancía se entregó sin observaciones.'}
        </div>
        <p style="font-size:12px;color:#475569;">Con esta firma, el cliente hace constar que entrega físicamente a ${_cancelEsc(nombreEmpresa)} la mercancía arriba descrita, como consecuencia de la cancelación de la venta con folio ${_cancelEsc(folioTexto)}; ${textoDestino}.</p>
        <div style="display:flex;justify-content:space-between;gap:24px;margin-top:44px;">
            <div style="flex:1;text-align:center;">
                <div style="border-top:1px solid #334155;margin:0 10px 6px;"></div>
                <div style="font-size:12px;font-weight:bold;">Entrega — ${_cancelEsc(cliente)}</div>
                <div style="font-size:11px;color:#64748b;">Nombre y firma del cliente</div>
            </div>
            <div style="flex:1;text-align:center;">
                <div style="border-top:1px solid #334155;margin:0 10px 6px;"></div>
                <div style="font-size:12px;font-weight:bold;">Recibe — ${_cancelEsc(nombreEmpresa)}</div>
                <div style="font-size:11px;color:#64748b;">Nombre y firma</div>
            </div>
        </div>
    </div>`;

    if (window.TicketService?.elegirFormato) {
        window.TicketService.elegirFormato({ html, title: 'Acta de entrega por cancelación', filename: `acta_cancelacion_${folioTexto}`, pageSize: 'letter' });
        return;
    }
    if (window.TicketService?.openDocument) {
        window.TicketService.openDocument(html, { title: 'Acta de entrega por cancelación', filename: `acta_cancelacion_${folioTexto}`, pageSize: 'letter', autoPrint: true });
        return;
    }
    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w) return alert('Habilita las ventanas emergentes para imprimir el acta.');
    w.document.write(`<!DOCTYPE html><html><head><title>Acta de entrega</title></head><body>${html}</body></html>`);
};

function _cancelReingresarInventarioPorVenta(folioOFolios, motivo, condicionesArticulos = null) {
    const folios = new Set((Array.isArray(folioOFolios) ? folioOFolios : [folioOFolios]).filter(Boolean).map(String));
    const folioPrincipal = Array.isArray(folioOFolios) ? folioOFolios[0] : folioOFolios;
    const productosActuales = StorageService.get("productos", []);
    // Sincronizar el global YA — registrarMovimiento() busca el costo del
    // producto en window.productos, y queremos que use estos mismos objetos
    // (los que este función va a mutar), no una copia vieja.
    window.productos = productosActuales;
    const movimientosInv = StorageService.get("movimientosInventario", []);
    const docs = StorageService.get("documentosEntrega", []);
    const docsActivos = docs.filter(d => folios.has(String(d.folioVenta)) && d.estado !== 'Cancelado');

    // Los documentos de entrega activos SIEMPRE se marcan Cancelado al
    // cancelarse la venta, haya o no devolución física — es solo el
    // registro de que ese vale de entrega ya no es válido.
    docsActivos.forEach(d => {
        d.estado = 'Cancelado';
        d.fechaCancelacion = _cancelIsoAhora();
        d.motivoCancelacion = motivo || 'Cancelación de venta';
    });

    let articulos = [];

    if (Array.isArray(condicionesArticulos)) {
        // 🛡️ Flujo nuevo (_cancelAbrirModalDevolucion): el operador ya
        // confirmó explícitamente qué piezas regresan y cuántas — vienen
        // completas (productoId/cantidad/color/ubicacion/destino='segunda'),
        // así que se usan tal cual, sin adivinar nada de documentosEntrega
        // ni de kardex.
        if (condicionesArticulos.some(a => !a.destino)) return alert('Elige en qué estado regresa cada pieza (Nuevo o Segunda) antes de emitir el acta.');
        articulos = condicionesArticulos;
    } else if (condicionesArticulos && condicionesArticulos.tipo === 'sin-devolucion') {
        // 🛡️ Confirmado explícitamente: el cliente NO regresa el producto.
        // No se reingresa nada — la mercancía se queda con el cliente.
        articulos = [];
    } else {
        // condicionesArticulos === null: comportamiento heredado, para
        // llamadas que no pasaron por el modal nuevo. Se intenta reconstruir
        // desde documentosEntrega y, si no hay, desde kardex (mejor
        // esfuerzo — no hubo forma de preguntarle al operador).
        docsActivos.forEach(d => {
            (d.articulos || []).forEach(a => {
                articulos.push({
                    productoId: a.productoId || a.id,
                    nombre: a.nombre,
                    cantidad: Number(a.cantidad || 1),
                    color: a.colorElegido || a.color || 'General',
                    ubicacion: a.ubicacionElegida || a.ubicacion || 'General',
                    estadoDevolucion: null,
                    destino: 'nuevo',
                    notaDevolucion: ''
                });
            });
        });

        if (articulos.length === 0) {
            // Preferimos el campo estructurado folioVenta (ver registrarMovimiento).
            // Solo para movimientos viejos que no lo tengan (de antes de esta
            // reparación) caemos a un match por texto, acotado con límites de
            // palabra para no confundir "VTA-100" con "VTA-1005". Se revisa
            // contra CADA folio relacionado (folio original + folio de crédito
            // si el apartado fue migrado), no solo el principal.
            const foliosNorm = [...folios].map(f => String(f).trim().toUpperCase());
            const patronesPalabra = foliosNorm.map(f => {
                const escapado = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                return new RegExp(`(^|[^A-Z0-9])${escapado}([^A-Z0-9]|$)`);
            });
            movimientosInv
                .filter(m => {
                    if (m.tipo !== 'salida' || m.reversadoCancelacion) return false;
                    if (m.folioVenta !== undefined && m.folioVenta !== null && m.folioVenta !== '') {
                        return foliosNorm.includes(String(m.folioVenta).trim().toUpperCase());
                    }
                    const texto = String(m.concepto || '').toUpperCase();
                    return patronesPalabra.some(p => p.test(texto));
                })
                .forEach(m => {
                    const prod = productosActuales.find(p => String(p.id) === String(m.productoId));
                    articulos.push({
                        productoId: m.productoId,
                        nombre: prod?.nombre || m.productoId,
                        cantidad: Number(m.cantidad || 0),
                        color: 'General',
                        ubicacion: 'General'
                    });
                    m.reversadoCancelacion = true;
                });
            // Persistimos las banderas reversadoCancelacion AHORA, antes de que el
            // ciclo de abajo empiece a llamar a registrarMovimiento() — esa
            // función hace su propio get/push/set de movimientosInventario en
            // cada llamada, así que si no guardamos primero, sus escrituras
            // pisarían estas banderas con una copia vieja leída de storage.
            StorageService.set("movimientosInventario", movimientosInv);
        }
    }

    articulos.forEach(a => {
        if (!a.productoId || !a.cantidad) return;
        const esSegunda = a.destino === 'segunda';
        const etiquetaCond = a.estadoDevolucion ? ` [${a.estadoDevolucion}${a.notaDevolucion ? ': ' + a.notaDevolucion : ''}]` : '';

        // Fuente única: suma stock general + variante (color/ubicación).
        // Si la devolución quedó marcada como "segunda", va a un bucket de
        // stock totalmente separado del nuevo (ver ajustarStockVariante).
        const resultado = ajustarStockVariante(productosActuales, a.productoId, a.cantidad, {
            color: a.color || 'General',
            ubicacion: a.ubicacion || 'General',
            modo: 'entrada',
            condicion: esSegunda ? 'segunda' : 'nuevo',
            concepto: `Reingreso por cancelación - Folio ${folioPrincipal}${esSegunda ? ' (SEGUNDA)' : ''}`
        });
        if (!resultado.ok) return;

        // Misma función que usa el resto del sistema para el kardex: así
        // el movimiento trae costoUnitario/costo/precioCompra/valor igual
        // que cualquier otra entrada, en vez de quedar con huecos.
        registrarMovimiento(a.productoId, `Reingreso por cancelación - Folio ${folioPrincipal}${etiquetaCond}${esSegunda ? ' → SEGUNDA' : ''}`, a.cantidad, "entrada", {
            folioVenta: folioPrincipal,
            referencia: `CANCEL-${folioPrincipal}`,
            condicionDevolucion: a.estadoDevolucion || null,
            destinoStock: esSegunda ? 'segunda' : 'nuevo',
            notaDevolucion: a.notaDevolucion || ''
        });
    });

    StorageService.set("productos", productosActuales);
    productos = productosActuales;
    window.productos = productosActuales;
    if (docsActivos.length) StorageService.set("documentosEntrega", docs);
    return articulos;
}

// 💵 Antes, si la venta ya tenía dinero recibido, el modal daba por hecho
// que había que devolverlo — no existía forma de decir "este cliente no
// se lleva el dinero de regreso" (igual que con el producto: puede o no
// haber devolución física, aquí puede o no haber devolución de efectivo,
// de forma independiente). Ahora es una casilla; si se destilda, no se
// pide cuenta ni se registra ningún egreso de caja al confirmar.
window._cancelToggleReembolso = function() {
    const chk = document.getElementById('cancelDevolverDinero');
    const detalle = document.getElementById('cancelReembolsoDetalle');
    if (detalle) detalle.style.display = (chk && !chk.checked) ? 'none' : 'block';
};

function _cancelEsAbonoAnticipoConsignacion(abono) {
    const txt = `${abono?.cuenta || ''} ${abono?.nota || ''} ${abono?.concepto || ''}`.toUpperCase();
    return txt.includes('ANTICIPO CONSIGNACION') || txt.includes('ANTICIPO CONSIGNACI');
}

function _cancelReversarConsignacionPorVenta(folio, motivo) {
    const folioNorm = String(folio || '').trim().toUpperCase();
    if (!folioNorm) return { reversadas: 0, revision: 0, detalles: [] };

    const consignaciones = StorageService.get("consignacionesActivas", []);
    const cxp = StorageService.get("cuentasPorPagar", []);
    const detalles = [];
    let reversadas = 0;
    let revision = 0;
    let huboCambioConsig = false;
    let huboCambioCxp = false;

    consignaciones.forEach(c => {
        const ventasReportadas = Array.isArray(c.ventasReportadas) ? c.ventasReportadas : [];
        ventasReportadas.forEach(vr => {
            if (String(vr.folioVentaOrigen || '').trim().toUpperCase() !== folioNorm || vr.estado === 'Cancelado') return;

            const cuenta = cxp.find(cp =>
                cp.origenConsignacion &&
                cp.estado !== 'Cancelado' &&
                (
                    String(cp.folioReporteConsignacion || '') === String(vr.folioReporteConsignacion || vr.id || '') ||
                    (String(cp.consignacionId || '') === String(c.consignacionId || c.id) && String(cp.folioVentaOrigen || '').trim().toUpperCase() === folioNorm)
                )
            );
            const pagosReales = cuenta
                ? (cuenta.abonos || []).filter(a => !_cancelEsAbonoAnticipoConsignacion(a)).reduce((s, a) => s + Number(a.monto || 0), 0)
                : 0;

            if (pagosReales > 0.01) {
                revision++;
                if (cuenta) {
                    cuenta.requiereRevisionCancelacion = true;
                    cuenta.motivoRevisionCancelacion = `Venta ${folio} cancelada despues de pagar proveedor`;
                    cuenta.fechaRevisionCancelacion = _cancelIsoAhora();
                    huboCambioCxp = true;
                }
                detalles.push(`Revision proveedor ${c.proveedor || ''}: ya se pagaron ${_cancelDinero(pagosReales)}.`);
                return;
            }

            const cantidad = Number(vr.cantidad || 0);
            const montoDeuda = Number(vr.montoDeuda || (cantidad * Number(c.costoUnitario || 0)));
            const montoCxp = Number(vr.montoCxp || 0);
            const montoAnticipo = Number(vr.montoAnticipoAplicado || vr.montoCubiertoConAnticipos || 0);

            c.cantidadPendiente = Number(c.cantidadPendiente || 0) + cantidad;
            c.cantidadVendida = Math.max(0, Number(c.cantidadVendida || 0) - cantidad);
            c.montoTransferido = Math.max(0, Number(c.montoTransferido || 0) - montoCxp);
            c.montoVendidoReportado = Math.max(0, Number(c.montoVendidoReportado || 0) - montoDeuda);
            c.montoAbonosAplicados = Math.max(0, Number(c.montoAbonosAplicados || 0) - montoAnticipo);
            vr.estado = 'Cancelado';
            vr.fechaCancelacion = _cancelIsoAhora();
            vr.motivoCancelacion = motivo;
            huboCambioConsig = true;

            if (cuenta) {
                cuenta.estado = 'Cancelado';
                cuenta.saldoPendiente = 0;
                cuenta.fechaCancelacion = _cancelIsoAhora();
                cuenta.motivoCancelacion = `Cancelacion de venta ${folio}: ${motivo}`;
                cuenta.canceladoPorVenta = folio;
                cuenta.abonos = (cuenta.abonos || []).map(a => _cancelEsAbonoAnticipoConsignacion(a) ? { ...a, canceladoPorVenta: folio } : a);
                huboCambioCxp = true;
            }

            reversadas++;
            detalles.push(`${cantidad} pza(s) de ${c.producto || 'producto'} regresan a saldo de consignacion.`);
        });
    });

    if (huboCambioConsig) StorageService.set("consignacionesActivas", consignaciones);
    if (huboCambioCxp) StorageService.set("cuentasPorPagar", cxp);
    return { reversadas, revision, detalles };
}

function _cancelRecalcularCredito(cuenta) {
    let pagares = StorageService.get("pagaresSistema", []);
    const totalAbonado = (cuenta.abonos || []).reduce((sum, a) => sum + Number(a.monto || 0), 0);
    const enganche = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    let deudaTotal = Number(cuenta.totalContadoOriginal || 0) - enganche;
    if (cuenta.plan && cuenta.plan.total) deudaTotal = Number(cuenta.plan.total);
    else if (cuenta.saldoOriginal) deudaTotal = Number(cuenta.saldoOriginal);

    // 🛡️ CORREGIDO: solo restaba abonos del total del plan -- nunca sumaba
    // los moratorios pendientes, que sí forman parte de la definición real de
    // saldoActual (ver _calcularEstadoCuenta: saldoTotal = saldo de pagarés +
    // saldoMoratorios). Una cuenta con moratorios pendientes en el momento en
    // que se recalcula aquí (reversión de cancelación) quedaba con
    // saldoActual desalineado del que muestra Mis Cuentas para esa misma cuenta.
    const saldoMoratoriosRecalc = (typeof window._cxcMoratoriosPendientes === 'function')
        ? window._cxcMoratoriosPendientes(cuenta).reduce((sum, m) => sum + Number(m.pendiente || 0), 0)
        : 0;
    cuenta.saldoActual = Math.max(0, deudaTotal - totalAbonado) + saldoMoratoriosRecalc;
    cuenta.estado = cuenta.saldoActual <= 0.01 ? "Saldado" : "Pendiente";
    if (cuenta.saldoActual <= 0.01) cuenta.saldoActual = 0;

    const pagaresFolio = pagares.filter(p => p.folio === cuenta.folio).sort((a,b) => new Date(a.fechaVencimiento) - new Date(b.fechaVencimiento));
    let bolsa = totalAbonado;
    pagaresFolio.forEach(p => {
        const canceladoPorPolitica = p.estado === 'Cancelado' && String(p.nota || '').toLowerCase().includes('liquidado por');
        if (p.estado === 'Cancelado' && !canceladoPorPolitica) return;
        p.montoAbonado = 0;
        p.fechaAbono = null;
        if (canceladoPorPolitica) p.nota = '';
        p.estado = "Pendiente";
        if (bolsa >= Number(p.monto || 0) - 0.01) {
            p.estado = "Pagado";
            p.montoAbonado = Number(p.monto || 0);
            p.fechaAbono = cuenta.abonos[cuenta.abonos.length - 1]?.fecha || _cancelIsoAhora();
            bolsa -= Number(p.monto || 0);
        } else if (bolsa > 0.01) {
            p.estado = "Parcial";
            p.montoAbonado = bolsa;
            p.fechaAbono = cuenta.abonos[cuenta.abonos.length - 1]?.fecha || _cancelIsoAhora();
            bolsa = 0;
        }
    });
    pagares = pagares.map(p => pagaresFolio.find(pf => pf.id === p.id) || p);
    StorageService.set("pagaresSistema", pagares);
}

function generarComprobanteDevolucionCancelacion({ tipo, referencia, clienteNombre, monto, cuenta, motivo, folioDoc: folioDocExistente, fechaIso, registrar = true }) {
    const folioDoc = folioDocExistente || (window.generarFolioSistema ? window.generarFolioSistema("DEV") : `DEV-TMP-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`);
    const fechaRegistro = fechaIso || _cancelIsoAhora();
    const fecha = window.formatearFechaMX ? window.formatearFechaMX(new Date(fechaRegistro)) : new Date(fechaRegistro).toLocaleString('es-MX');
    const html = `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><style>
        @page { size: 80mm auto; margin: 0; }
        body { font-family:'Courier New', monospace; width:72mm; margin:4mm auto; color:#000; font-size:12px; line-height:1.3; }
        .centro{text-align:center}.negrita{font-weight:bold}.sep{border-top:1px dashed #000;margin:8px 0}.no-print{background:#eee;padding:10px;text-align:center;margin-bottom:10px}
        @media print{.no-print{display:none}}
    </style></head><body>
    <div id="ticket-contenido">
        <div class="no-print"><button onclick="window.print()" style="padding:10px 18px;font-weight:bold;">Imprimir comprobante</button></div>
        <div class="centro">
            <img src="img/Logo.svg" style="width:50px;height:50px;object-fit:contain;" onerror="this.style.display='none'">
            <div class="negrita" style="font-size:15px;">MUEBLERÍA MI PUEBLITO</div>
            <div class="negrita">COMPROBANTE DE DEVOLUCIN</div>
            <div>${_cancelEsc(folioDoc)}</div>
        </div>
        <div class="sep"></div>
        <div>Fecha: <b>${_cancelEsc(fecha)}</b></div>
        <div>Tipo: <b>${_cancelEsc(tipo)}</b></div>
        <div>Referencia: <b>${_cancelEsc(referencia)}</b></div>
        <div>Cliente: <b>${_cancelEsc(clienteNombre || 'Público General')}</b></div>
        <div class="sep"></div>
        <div class="centro">
            <div>MONTO DEVUELTO</div>
            <div class="negrita" style="font-size:24px;">${_cancelDinero(monto)}</div>
            <div style="font-size:10px;">Cuenta: ${_cancelEsc(cuenta)}</div>
        </div>
        <div class="sep"></div>
        <div style="font-size:10px;text-align:justify;">Motivo: ${_cancelEsc(motivo || 'Cancelación autorizada')}</div>
        <div style="margin-top:32px;text-align:center;">
            <div style="border-top:1px solid #000;width:80%;margin:0 auto;"></div>
            <div class="negrita" style="font-size:10px;">FIRMA DE RECIBIDO DEL CLIENTE</div>
        </div>
        <div class="centro" style="margin-top:18px;font-size:9px;">Documento de reversa administrativa</div>
    </div>
    </body></html>`;
    if (registrar) {
        const documentos = StorageService.get("documentosCancelacion", []);
        documentos.push({
            id: Date.now() + Math.random(),
            tipoDocumento: "devolucion_cancelacion",
            folioDocumento: folioDoc,
            fechaEmision: fechaRegistro,
            fecha,
            tipo,
            referencia,
            clienteNombre,
            monto,
            cuenta,
            motivo
        });
        StorageService.set("documentosCancelacion", documentos);
    }
    if (window.TicketService?.openHtml) {
        window.TicketService.openHtml(html, { title: `Comprobante ${folioDoc}`, filename: `comprobante_${folioDoc}` });
        return;
    }
    const win = window.open('', '_blank');
    if (!win) return alert("El comprobante se generó, pero el navegador bloqueó la ventana emergente.");
    win.document.write(html);
    win.document.close();
    win.focus();
}

function renderCancelaciones(tipo = window._cancelacionTipo || 'venta') {
    const usuarioActual = (() => { try { return JSON.parse(sessionStorage.getItem('sesionActiva') || 'null'); } catch { return null; } })();
    if (usuarioActual?.rol !== 'admin') {
        if (window.AuditService?.log) {
            window.AuditService.log({ accion: 'ACCESO_DENEGADO', modulo: 'Seguridad', entidad: 'Cancelaciones', detalle: 'Intento de abrir cancelaciones sin rol admin', severidad: 'alerta' });
        }
        alert("Acceso restringido. Solo administrador puede cancelar ventas, abonos o apartados.");
        return;
    }
    window._cancelacionTipo = tipo;
    const cont = document.getElementById('contenidoCancelaciones');
    if (!cont) return;
    const filtro = (document.getElementById('cancelFiltro')?.value || '').trim().toLowerCase();
    const btn = (id, label, color) => `<button onclick="renderCancelaciones('${id}')" style="padding:12px 16px;border:none;border-radius:8px;font-weight:bold;cursor:pointer;background:${tipo === id ? color : '#f1f5f9'};color:${tipo === id ? 'white' : '#475569'};">${label}</button>`;

    cont.innerHTML = `
        <div style="background:white;border:1px solid #e2e8f0;border-radius:12px;padding:18px;box-shadow:0 4px 12px rgba(15,23,42,0.05);">
            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px;">
                ${btn('venta', 'Cancelar venta', '#dc2626')}
                ${btn('abono', 'Cancelar abono', '#b45309')}
                ${btn('apartado', 'Cancelar apartado', '#7c3aed')}
            </div>
            <input id="cancelFiltro" value="${_cancelEsc(filtro)}" oninput="_cancelActualizarResultados()" placeholder="Buscar por folio o cliente..." style="width:100%;padding:12px;border:1px solid #cbd5e1;border-radius:8px;box-sizing:border-box;margin-bottom:16px;">
            <div id="cancelResultados">${_renderCancelacionesResultados(tipo, filtro)}</div>
        </div>`;
}

// 🔎 REPARACIÓN: el buscador llamaba renderCancelaciones() en cada tecla,
// lo que reconstruye TODO el contenedor (incluido el propio <input>) con
// innerHTML — eso destruye y vuelve a crear el campo de texto en cada
// pulsación, y el campo recreado pierde el foco/cursor. Por eso había que
// teclear letra por letra y volver a dar clic en el campo cada vez.
// Ahora solo se refresca la tabla de resultados (#cancelResultados); el
// input nunca se toca mientras se escribe, así que conserva el foco.
function _cancelActualizarResultados() {
    const tipo = window._cancelacionTipo || 'venta';
    const filtro = (document.getElementById('cancelFiltro')?.value || '').trim().toLowerCase();
    const cont = document.getElementById('cancelResultados');
    if (cont) cont.innerHTML = _renderCancelacionesResultados(tipo, filtro);
}

function _renderCancelacionesResultados(tipo, filtro) {
    if (tipo === 'venta') return _renderCancelacionesVentas(filtro);
    if (tipo === 'abono') return _renderCancelacionesAbonos(filtro);
    return _renderCancelacionesApartados(filtro);
}

function _renderCancelacionesVentas(filtro) {
    const ventas = StorageService.get("ventasRegistradas", []).filter(v => v.estado !== 'Cancelada' && v.estatus !== 'Cancelada').map(v => ({ ...v, _origenCancel: 'registrada' }));
    const pendientes = StorageService.get("ventasPendientes", []).map((v, idx) => ({
        folio: v.datosVenta?.folio || v.args?.[5],
        clienteNombre: v.clienteNombre || v.datosVenta?.cliente?.nombre,
        fechaVenta: v.datosVenta?.fechaIso || v.args?.[7],
        total: v.totalVenta || v.args?.[1],
        metodoPago: v.args?.[0] || v.datosVenta?.metodo,
        articulos: v.datosVenta?.articulos,
        _origenCancel: 'cuarentena',
        _pendienteIndex: idx
    }));
    const filas = [...ventas, ...pendientes]
        .filter(v => {
            const txt = `${v.folio || ''} ${v.clienteNombre || v.cliente?.nombre || ''}`.toLowerCase();
            return !filtro || txt.includes(filtro);
        })
        .slice()
        // 📅 Más reciente primero -- lo normal es cancelar algo que se
        // acaba de registrar, no algo de hace tiempo.
        .sort((a,b) => new Date(b.fechaVenta || b.fechaIso || 0) - new Date(a.fechaVenta || a.fechaIso || 0));
    if (!filas.length) return '<div style="padding:22px;text-align:center;color:#64748b;background:#f8fafc;border-radius:8px;">Sin ventas para cancelar.</div>';
    return `<div style="overflow-x:auto;"><table class="tabla-admin"><thead><tr><th>Cliente</th><th>Producto(s)</th><th>Tipo</th><th>Total</th><th>Origen</th><th>Acción</th></tr></thead><tbody>${filas.map(v => `
        <tr>
            <td>${_cancelEsc(v.clienteNombre || v.cliente?.nombre || 'Público General')}<br><small style="color:#94a3b8;">${_cancelEsc(v.folio)}</small></td>
            <td style="max-width:220px;">${window.resumenProductosVenta(v.articulos)}</td>
            <td>${_cancelEsc(v.metodoPago || v.metodo || '-')}</td>
            <td>${_cancelDinero(v.total || v.totalVenta || 0)}</td>
            <td>${v._origenCancel === 'cuarentena' ? 'Cuarentena' : 'Registrada'}</td>
            <td><button onclick="abrirModalCancelarVenta('${_cancelEsc(v.folio)}', '${v._origenCancel}', ${v._pendienteIndex ?? -1})" style="padding:7px 12px;background:#dc2626;color:white;border:none;border-radius:6px;font-weight:bold;cursor:pointer;">Cancelar</button></td>
        </tr>`).join('')}</tbody></table></div>`;
}

function _renderCancelacionesAbonos(filtro) {
    const cxc = StorageService.get("cuentasPorCobrar", []);
    const apartados = StorageService.get("apartados", []);
    const filas = [];
    cxc.forEach(c => (c.abonos || []).forEach((ab, idx) => {
        if (String(c.estado || '').toLowerCase().includes('cancel') || ab.cancelado || ab.canceladoPorVenta || ab.canceladoPorApartado) return;
        filas.push({ origen: 'credito', folio: c.folio, cliente: c.nombre || c.clienteNombre, articulos: c.articulos, fecha: ab.fecha || ab.fechaAbono, monto: ab.monto, cuenta: ab.etiquetaCuenta || ab.medioPago, idx });
    }));
    apartados.forEach(a => (a.abonos || []).forEach((ab, idx) => {
        if (String(a.estado || '').toLowerCase().includes('cancel') || ab.cancelado || ab.canceladoPorVenta || ab.canceladoPorApartado) return;
        filas.push({ origen: 'apartado', folio: a.folio, cliente: a.clienteNombre, articulos: a.articulos, fecha: ab.fechaAbono || ab.fecha, monto: ab.monto, cuenta: ab.etiquetaCuenta || ab.cuentaId, idx });
    }));
    // 📅 Más reciente primero, mismo criterio que el resto de cancelaciones.
    const filtradas = filas.filter(a => !filtro || `${a.folio} ${a.cliente}`.toLowerCase().includes(filtro)).sort((a,b) => new Date(b.fecha || 0) - new Date(a.fecha || 0));
    if (!filtradas.length) return '<div style="padding:22px;text-align:center;color:#64748b;background:#f8fafc;border-radius:8px;">Sin abonos para cancelar.</div>';
    return `<div style="overflow-x:auto;"><table class="tabla-admin"><thead><tr><th>Cliente</th><th>Producto(s)</th><th>Origen</th><th>Fecha</th><th>Monto</th><th>Cuenta</th><th>Acción</th></tr></thead><tbody>${filtradas.map(a => `
        <tr>
            <td>${_cancelEsc(a.cliente)}<br><small style="color:#94a3b8;">${_cancelEsc(a.folio)}</small></td>
            <td style="max-width:220px;">${window.resumenProductosVenta(a.articulos)}</td>
            <td>${a.origen === 'credito' ? 'Crédito' : 'Apartado'}</td>
            <td>${a.fecha ? (window.formatearFechaCortaMX ? window.formatearFechaCortaMX(a.fecha) : String(a.fecha).slice(0,10)) : '-'}</td>
            <td>${_cancelDinero(a.monto)}</td>
            <td>${_cancelEsc(a.cuenta || '-')}</td>
            <td><button onclick="abrirModalCancelarAbono('${a.origen}', '${_cancelEsc(a.folio)}', ${a.idx})" style="padding:7px 12px;background:#b45309;color:white;border:none;border-radius:6px;font-weight:bold;cursor:pointer;">Cancelar</button></td>
        </tr>`).join('')}</tbody></table></div>`;
}

function _renderCancelacionesApartados(filtro) {
    const apartados = StorageService.get("apartados", []).filter(a => a.estado !== 'Cancelado');
    // 📅 Más reciente primero, mismo criterio que el resto de cancelaciones.
    const filas = apartados.filter(a => !filtro || `${a.folio} ${a.clienteNombre}`.toLowerCase().includes(filtro)).sort((a,b) => new Date(b.fechaApartado || 0) - new Date(a.fechaApartado || 0));
    if (!filas.length) return '<div style="padding:22px;text-align:center;color:#64748b;background:#f8fafc;border-radius:8px;">Sin apartados para cancelar.</div>';
    return `<div style="overflow-x:auto;"><table class="tabla-admin"><thead><tr><th>Cliente</th><th>Producto(s)</th><th>Total</th><th>Pagado</th><th>Estado</th><th>Acción</th></tr></thead><tbody>${filas.map(a => {
        const pagado = Number(a.enganche || 0) + (a.abonos || []).reduce((s, ab) => s + Number(ab.monto || 0), 0);
        return `<tr>
            <td>${_cancelEsc(a.clienteNombre)}<br><small style="color:#94a3b8;">${_cancelEsc(a.folio)}</small></td>
            <td style="max-width:220px;">${window.resumenProductosVenta(a.articulos)}</td>
            <td>${_cancelDinero(a.importeApartado || a.total || 0)}</td>
            <td>${_cancelDinero(pagado)}</td>
            <td>${_cancelEsc(a.estado || 'Pendiente')}</td>
            <td><button onclick="abrirModalCancelarApartado('${_cancelEsc(a.folio)}')" style="padding:7px 12px;background:#7c3aed;color:white;border:none;border-radius:6px;font-weight:bold;cursor:pointer;">Cancelar</button></td>
        </tr>`;
    }).join('')}</tbody></table></div>`;
}

function _modalCancelacion({ titulo, resumen, monto, onConfirm }) {
    document.querySelector('[data-modal="cancelacion-modal"]')?.remove();
    const html = `
    <div data-modal="cancelacion-modal" style="position:fixed;inset:0;background:rgba(15,23,42,0.82);z-index:10000;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:24px;">
        <div style="background:white;border-radius:14px;width:100%;max-width:560px;padding:24px;box-shadow:0 25px 60px rgba(0,0,0,0.35);">
            <h2 style="margin:0 0 8px;color:#b91c1c;">${titulo}</h2>
            <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px;margin:14px 0;font-size:13px;">${resumen}</div>
            ${monto > 0 ? `
                <div style="background:#fff1f2;border:1px solid #fecaca;border-radius:10px;padding:14px;margin-bottom:14px;">
                    <label style="display:flex;gap:8px;align-items:center;font-size:13px;color:#7f1d1d;font-weight:bold;">
                        <input type="checkbox" id="cancelDevolverDinero" checked onchange="_cancelToggleReembolso()">
                        Devolver dinero al cliente (${_cancelDinero(monto)})
                    </label>
                    <div id="cancelReembolsoDetalle" style="margin-top:12px;">
                        <label style="display:block;font-size:11px;font-weight:bold;color:#7f1d1d;">Cuenta de donde saldrá la devolución</label>
                        ${_cancelSelectorCuenta('cancelCuentaReembolso')}
                        <label style="display:flex;gap:8px;align-items:center;margin-top:12px;font-size:13px;color:#7f1d1d;">
                            <input type="checkbox" id="cancelEmitirComprobante" checked>
                            Emitir comprobante de devolución
                        </label>
                    </div>
                </div>` : ''}
            <label style="font-size:12px;font-weight:bold;color:#475569;">Motivo de cancelación</label>
            <textarea id="cancelMotivo" style="width:100%;min-height:74px;padding:10px;border:1px solid #cbd5e1;border-radius:8px;box-sizing:border-box;margin-top:5px;"></textarea>
            <div style="display:flex;gap:10px;margin-top:18px;">
                <button onclick="${onConfirm}" style="flex:2;padding:13px;background:#dc2626;color:white;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Confirmar cancelación</button>
                <button onclick="document.querySelector('[data-modal=&quot;cancelacion-modal&quot;]')?.remove()" style="flex:1;padding:13px;background:#e2e8f0;color:#475569;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Cerrar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

window.abrirModalCancelarVenta = function(folio, origen, pendienteIndex = -1) {
    // 📋 Si hay mercancía entregada, primero se captura su condición
    // (admin-only) y solo entonces se abre el modal de motivo/reembolso.
    _cancelCapturarCondicionYContinuar(folio, (condicionesArticulos) => {
        const ventas = StorageService.get("ventasRegistradas", []);
        const pendientes = StorageService.get("ventasPendientes", []);
        const venta = origen === 'cuarentena' ? null : ventas.find(v => v.folio === folio);
        const pendiente = origen === 'cuarentena' ? pendientes[pendienteIndex] : null;
        const cliente = venta?.clienteNombre || venta?.cliente?.nombre || pendiente?.clienteNombre || pendiente?.datosVenta?.cliente?.nombre || 'Público General';
        const monto = _cancelTotalPagadoVenta(folio, venta, pendiente);
        const montoCuponEnEsteFolio = _cancelMontoCuponEnFolio(folio);
        const docsEntrega = StorageService.get("documentosEntrega", []).filter(d => d.folioVenta === folio && d.estado !== 'Cancelado').length;
        window._cancelacionActual = { tipo: 'venta', folio, origen, pendienteIndex, monto, cliente, condicionesArticulos };
        _modalCancelacion({
            titulo: `Cancelar venta ${_cancelEsc(folio)}`,
            monto,
            resumen: `<b>Cliente:</b> ${_cancelEsc(cliente)}<br><b>Origen:</b> ${origen === 'cuarentena' ? 'Bóveda de autorizaciones' : 'Venta registrada'}<br><b>Documentos de entrega activos:</b> ${docsEntrega}<hr style="border:none;border-top:1px solid #e2e8f0;margin:10px 0;">${_cancelContextoVentaHTML(folio, venta, pendiente)}${montoCuponEnEsteFolio > 0.01 ? `<div style="margin-top:10px;padding:8px;background:#faf5ff;border:1px dashed #d8b4fe;border-radius:8px;color:#6b21a8;">🎟️ Esta venta usó ${dinero(montoCuponEnEsteFolio)} de cupón. El monto a reembolsar de arriba ya lo excluye (solo es efectivo real). El cupón se anulará -- no se restaura ni se devuelve en dinero.</div>` : ''}<div style="margin-top:10px;color:#991b1b;font-weight:bold;">${_cancelArticulosEntregadosPorFolio(folio).some(a => a.salidaConfirmadaPorSistema) ? 'Se revertirá cartera, pagarés, caja y mercancía entregada.' : 'Se revertirá cartera, pagarés y caja, y se liberarán las reservas de mercancía.'}</div>`,
            onConfirm: "ejecutarCancelacionVenta()"
        });
    });
};

// 🎟️ Al cancelar una venta, el cupón que se haya usado en ella se ANULA --
// no se restaura su montoDisponible (no vuelve a estar disponible para
// otra compra) y tampoco se convierte en efectivo. Deja el historial de uso
// marcado para que quede claro por qué ese monto ya no cuenta como
// "aplicado a una venta viva".
function _cancelAnularCuponesEnFolio(folio, motivo) {
    if (!folio) return { cuponesAfectados: 0, montoAnulado: 0, codigos: [] };
    const cupones = StorageService.get("cuponesCliente", []);
    let cambios = false;
    let cuponesAfectados = 0;
    let montoAnulado = 0;
    const codigos = [];
    cupones.forEach(c => {
        (c.historialUso || []).forEach(u => {
            if (u.folioDestino === folio && !u.anuladoPorCancelacion) {
                u.anuladoPorCancelacion = true;
                u.fechaAnulacionCancelacion = new Date().toISOString();
                u.motivoAnulacionCancelacion = motivo || 'Cancelación de venta';
                if (c.esSobrante) {
                    // 💰 Saldo a favor por SOBRANTE: es dinero del cliente que ya entró a caja, no un beneficio.
                    // Si la venta donde se usó se cancela, el saldo VUELVE al cliente (no se anula).
                    c.montoDisponible = Math.round((Number(c.montoDisponible || 0) + Number(u.monto || 0)) * 100) / 100;
                    if (c.estado === 'Agotado') c.estado = 'Activo';
                    u.restauradoPorSobrante = true;
                    cambios = true;
                    return;
                }
                montoAnulado += Number(u.monto || 0);
                cuponesAfectados++;
                codigos.push(c.codigo);
                cambios = true;
            }
        });
    });
    if (cambios) StorageService.set("cuponesCliente", cupones);
    return { cuponesAfectados, montoAnulado, codigos };
}

// 🔒 CANCELACIÓN DE VENTA -- orden de operaciones
//  1) Candados: la venta no debe estar ya cancelada y el monto a devolver debe
//     seguir siendo el que se vio al abrir el modal (si cambió, se reabre).
//  2) El reembolso va PRIMERO (sin comprobante). Si falla, no se toca nada.
//  3) Se aplican las reversas. Si algo truena a media operación, se compensa el
//     reembolso con el movimiento contrario y se avisa que revisen el folio.
//  4) Comprobante, comisiones, historial y auditoría.
function _cancelVentaCerrarYRefrescar() {
    document.querySelector('[data-modal="cancelacion-modal"]')?.remove();
    if (typeof renderCancelaciones === 'function') renderCancelaciones('venta');
}

window.ejecutarCancelacionVenta = function() {
    const ctx = window._cancelacionActual;
    if (!ctx || ctx.tipo !== 'venta') return;
    if (window._cancelVentaEnCurso) return;
    window._cancelVentaEnCurso = true;
    try { _cancelEjecutarVentaSegura(ctx); }
    finally { window._cancelVentaEnCurso = false; }
};

function _cancelEjecutarVentaSegura(ctx) {
    const motivo = document.getElementById('cancelMotivo')?.value || 'Cancelación de venta';
    const devolverDinero = document.getElementById('cancelDevolverDinero')?.checked !== false;
    const cuenta = _cancelCuentaSeleccionada('cancelCuentaReembolso');
    const emitir = devolverDinero && (document.getElementById('cancelEmitirComprobante')?.checked || false);

    // 1) Candados (todo contra la copia local más reciente)
    const venta0 = StorageService.get("ventasRegistradas", []).find(v => v.folio === ctx.folio) || null;
    const cxc0 = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === ctx.folio) || null;
    const ap0 = StorageService.get("apartados", []).find(a => a.folio === ctx.folio) || null;
    const yaCancelado = x => !!x && /cancel/i.test(String(x.estado || x.estatus || ''));
    if ([venta0, cxc0, ap0].some(yaCancelado)) {
        alert(`La venta ${ctx.folio} ya está cancelada. No se registró ninguna devolución adicional.`);
        window._cancelacionActual = null;
        _cancelVentaCerrarYRefrescar();
        return;
    }
    const pendiente0 = ctx.origen === 'cuarentena' ? (StorageService.get("ventasPendientes", [])[ctx.pendienteIndex] || null) : null;
    const montoActual = _cancelTotalPagadoVenta(ctx.folio, venta0, pendiente0);
    if (Math.abs(montoActual - Number(ctx.monto || 0)) > 0.01) {
        alert(`El monto cobrado de esta venta cambió desde que abriste la cancelación (antes ${dinero(ctx.monto)}, ahora ${dinero(montoActual)}).\n\nNo se canceló nada. Vuelve a abrir la cancelación para ver el monto correcto.`);
        window._cancelacionActual = null;
        _cancelVentaCerrarYRefrescar();
        return;
    }

    // 2) Reembolso primero: si falla, la venta queda intacta
    const registrarMovimientoReembolso = devolverDinero && Number(ctx.monto || 0) > 0 && (ctx.origen !== 'cuarentena' || _cancelTieneIngresoCaja(ctx.folio));
    let reembolsoOk = null;
    if (registrarMovimientoReembolso) {
        reembolsoOk = _cancelRegistrarReembolso({
            monto: ctx.monto,
            cuentaId: cuenta.cuentaId,
            etiqueta: cuenta.etiqueta,
            concepto: `Devolución por cancelación de venta ${ctx.folio}`,
            referencia: `CANCEL-VENTA-${ctx.folio}`,
            clienteNombre: ctx.cliente,
            tipo: 'Cancelación de venta',
            motivo,
            emitirComprobante: false,
            registrarMovimiento: true
        });
        if (reembolsoOk === false) {
            if (window.AuditService?.log) {
                window.AuditService.log({ accion: 'VENTA_CANCELACION_ABORTADA', modulo: 'Ventas', entidad: 'venta', entidadId: ctx.folio, detalle: `No se pudo registrar la devolución (${dinero(ctx.monto)}). La venta NO se canceló.`, monto: ctx.monto, severidad: 'alerta', datos: { cuenta: cuenta.etiqueta, cliente: ctx.cliente } });
            }
            alert(`⚠️ No se pudo registrar la devolución de ${dinero(ctx.monto)} desde "${cuenta.etiqueta || cuenta.cuentaId}".\n\nLa venta NO se canceló y no se modificó nada. Revisa la cuenta elegida e inténtalo de nuevo.`);
            return;
        }
    }

    // 3) Reversas (con compensación del reembolso si algo falla a medias)
    let reversas;
    try {
        reversas = (() => {
            const ventas = StorageService.get("ventasRegistradas", []);
            const vIdx = ventas.findIndex(v => v.folio === ctx.folio);
            if (vIdx >= 0) {
                ventas[vIdx].estado = 'Cancelada';
                ventas[vIdx].estatus = 'Cancelada';
                ventas[vIdx].fechaCancelacion = _cancelIsoAhora();
                ventas[vIdx].motivoCancelacion = motivo;
                StorageService.set("ventasRegistradas", ventas);
            }

            // 🛡️ Igual patrón que en los puntos anteriores: se elimina por id con
            // removeAtomo (transacción real), nunca subiendo el arreglo filtrado
            // completo. _cancelLimpiarPendientesRelacionados ya cubre el match por
            // folio; aquí solo hace falta cubrir además el caso de venir señalada por
            // índice (pendienteIndex), que puede no traer folio identificable.
            const pendientes = StorageService.get("ventasPendientes", []);
            pendientes.forEach((p, idx) => {
                const coincide = idx === ctx.pendienteIndex || p.datosVenta?.folio === ctx.folio || p.args?.[5] === ctx.folio;
                if (!coincide) return;
                const idVal = p.idCuarentena || p.id;
                if (idVal) StorageService.removeAtomo("ventasPendientes", idVal);
            });
            _cancelLimpiarPendientesRelacionados(ctx.folio, motivo);

            const cuentas = StorageService.get("cuentasPorCobrar", []);
            const cIdx = cuentas.findIndex(c => c.folio === ctx.folio);
            if (cIdx >= 0) {
                cuentas[cIdx].estado = 'Cancelado';
                cuentas[cIdx].saldoActual = 0;
                cuentas[cIdx].fechaCancelacion = _cancelIsoAhora();
                cuentas[cIdx].motivoCancelacion = motivo;
                (cuentas[cIdx].abonos || []).forEach(a => a.canceladoPorVenta = true);
                StorageService.set("cuentasPorCobrar", cuentas);
            }

            const apartados = StorageService.get("apartados", []);
            const aIdx = apartados.findIndex(a => a.folio === ctx.folio);
            if (aIdx >= 0) {
                apartados[aIdx].estado = 'Cancelado';
                apartados[aIdx].fechaCancelacion = _cancelIsoAhora();
                apartados[aIdx].motivoCancelacion = motivo;
                StorageService.set("apartados", apartados);
            }

            let pagares = StorageService.get("pagaresSistema", []);
            // Solo se guarda si el folio tiene pagarés (contado/apartado no): un set() sin
            // cambios igual escribe el documento-meta de la tabla y avisa a los demás equipos.
            if (pagares.some(p => p.folio === ctx.folio)) {
                pagares = pagares.map(p => p.folio === ctx.folio ? { ...p, estado: 'Cancelado', nota: 'Cancelado por cancelación de venta' } : p);
                StorageService.set("pagaresSistema", pagares);
            }

            const salidasAntes = StorageService.get("salidasPendientesVenta", []);
            if (salidasAntes.some(s => s.folioVenta === ctx.folio)) {
                const salidas = salidasAntes.map(s => s.folioVenta === ctx.folio ? { ...s, estatus: 'Cancelado', motivoCancelacion: motivo, fechaCancelacion: _cancelIsoAhora() } : s);
                StorageService.set("salidasPendientesVenta", salidas);
            }
            if (typeof window.liberarReservasPorFolio === 'function') {
                window.liberarReservasPorFolio(ctx.folio, `Cancelación de venta: ${motivo}`);
            }
            const reqsAntes = StorageService.get("requisicionesCompra", []);
            if (reqsAntes.some(r => r.folioVenta === ctx.folio)) {
                const reqs = reqsAntes.map(r => r.folioVenta === ctx.folio ? { ...r, estatus: 'Cancelada', motivoCancelacion: motivo } : r);
                StorageService.set("requisicionesCompra", reqs);
            }

            const articulosReingresados = _cancelReingresarInventarioPorVenta(ctx.folio, motivo, ctx.condicionesArticulos || null);
            const reversaConsignacion = _cancelReversarConsignacionPorVenta(ctx.folio, motivo);
            const cuponesAnulados = _cancelAnularCuponesEnFolio(ctx.folio, motivo);
            if (cuponesAnulados.cuponesAfectados > 0 && typeof notificarBovedaAutorizacion === 'function') {
                notificarBovedaAutorizacion({
                    tipo: 'cuponAnuladoPorCancelacion',
                    titulo: '🎟️ Cupón anulado por cancelación de venta',
                    cuerpo: `Folio ${ctx.folio} (${ctx.cliente}): se anuló ${dinero(cuponesAnulados.montoAnulado)} de cupón (${cuponesAnulados.codigos.join(', ')}) al cancelar la venta. No se restauró ni se devolvió en efectivo.`
                }).catch(() => {});
            }
            // Se marcan los ingresos de TODAS las referencias del folio: el de la venta
            // (enganche/contado, VENTA-), los abonos de crédito (ABONO-) y los de apartado
            // (ABN-APT-). Antes solo se marcaba VENTA-, y los abonos seguían viéndose como
            // ingresos vigentes en reportes de crédito y en la auditoría de abonos.
            const movimientosOrigenMarcados = ['VENTA-', 'ABONO-', 'ABN-APT-'].reduce((total, pref) => total + (_cancelMarcarMovimientosOrigen({
                folio: ctx.folio,
                referenciaBase: `${pref}${ctx.folio}`,
                motivo,
                tipoCancelacion: 'venta'
            }) || 0), 0);
            return { articulosReingresados, reversaConsignacion, cuponesAnulados, movimientosOrigenMarcados };
        })();
    } catch (err) {
        console.error('[cancelación de venta] falló a media operación:', err);
        let compensado = false;
        if (registrarMovimientoReembolso && typeof window._ingresarCuenta === 'function') {
            compensado = window._ingresarCuenta({
                monto: ctx.monto,
                cuentaId: cuenta.cuentaId,
                etiqueta: cuenta.etiqueta,
                concepto: `Reversa de devolución por cancelación fallida de venta ${ctx.folio}`,
                referencia: `REVERSA-CANCEL-VENTA-${ctx.folio}`,
                fecha: _cancelIsoAhora()
            }) !== false;
        }
        if (window.AuditService?.log) {
            window.AuditService.log({ accion: 'VENTA_CANCELACION_FALLIDA', modulo: 'Ventas', entidad: 'venta', entidadId: ctx.folio, detalle: `Falló a media cancelación: ${err?.message || err}. ${registrarMovimientoReembolso ? (compensado ? 'Se reversó la devolución con un ingreso.' : 'NO se pudo reversar la devolución: revisar caja.') : ''}`.trim(), monto: ctx.monto, severidad: 'riesgo', datos: { compensado, cuenta: cuenta.etiqueta } });
        }
        alert(`⚠️ La cancelación de ${ctx.folio} falló a media operación.\n${registrarMovimientoReembolso ? (compensado ? 'La devolución de dinero se reversó con un ingreso en la misma cuenta.' : 'No se pudo reversar la devolución de dinero: revisa la caja.') : ''}\n\nRevisa el estado de ese folio antes de volver a intentarlo.`);
        _cancelVentaCerrarYRefrescar();
        return;
    }
    const { articulosReingresados, reversaConsignacion, cuponesAnulados, movimientosOrigenMarcados } = reversas;

    // 4) Comprobante, comisiones, historial y auditoría
    if (registrarMovimientoReembolso && emitir) {
        try {
            generarComprobanteDevolucionCancelacion({ tipo: 'Cancelación de venta', referencia: `CANCEL-VENTA-${ctx.folio}`, clienteNombre: ctx.cliente, monto: ctx.monto, cuenta: cuenta.etiqueta, motivo });
        } catch (e) { console.error('No se pudo emitir el comprobante de devolución:', e); }
    }
    const comisiones = typeof window.anularComisionesDeVenta === 'function'
        ? window.anularComisionesDeVenta(ctx.folio, motivo)
        : { anuladas: 0, montoAnulado: 0, yaPagadas: 0, montoPagado: 0 };
    _cancelRegistrarHistorial({ tipo: 'venta', folio: ctx.folio, origen: ctx.origen, clienteNombre: ctx.cliente, montoDevuelto: devolverDinero ? ctx.monto : 0, movimientoCajaRegistrado: registrarMovimientoReembolso && reembolsoOk === true, movimientosOrigenMarcados, motivo, articulosReingresados, reversaConsignacion, cuponesAnulados, comisiones });
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'VENTA_CANCELADA',
            modulo: 'Ventas',
            entidad: 'venta',
            entidadId: ctx.folio,
            detalle: `${motivo}${cuponesAnulados.cuponesAfectados > 0 ? ` -- se anuló ${dinero(cuponesAnulados.montoAnulado)} de cupón (${cuponesAnulados.codigos.join(', ')}), no se devolvió en efectivo ni se restauró.` : ''}`,
            monto: ctx.monto,
            severidad: 'alerta',
            datos: {
                origen: ctx.origen,
                cliente: ctx.cliente,
                reembolsoRegistrado: registrarMovimientoReembolso && reembolsoOk === true,
                movimientosOrigenMarcados,
                articulosReingresados,
                reversaConsignacion,
                cuponesAnulados,
                comisiones
            }
        });
    }

    window._cancelacionActual = null;
    document.querySelector('[data-modal="cancelacion-modal"]')?.remove();
    const partes = ['Venta cancelada.'];
    if (registrarMovimientoReembolso) partes.push(`Devolución de ${dinero(ctx.monto)} registrada desde ${cuenta.etiqueta || cuenta.cuentaId}.`);
    else if (Number(ctx.monto || 0) > 0) partes.push(`No se registró devolución de dinero (${dinero(ctx.monto)} cobrados).`);
    partes.push(articulosReingresados.length > 0 ? 'Se revirtieron cartera, pagarés e inventario entregado.' : 'Se revirtieron cartera y pagarés, y se liberaron las reservas de mercancía.');
    if (cuponesAnulados.cuponesAfectados > 0) partes.push(`\n🎟️ Se anuló ${dinero(cuponesAnulados.montoAnulado)} de cupón (${cuponesAnulados.codigos.join(', ')}) -- no se restauró ni se devolvió en efectivo.`);
    if (comisiones.anuladas > 0) partes.push(`\n💼 Se anuló la comisión pendiente del vendedor (${dinero(comisiones.montoAnulado)}).`);
    if (comisiones.yaPagadas > 0) partes.push(`\n⚠️ La comisión (${dinero(comisiones.montoPagado)}) ya se había pagado al vendedor: quedó marcada para revisión.`);
    alert(partes.join(' '));
    if (reversaConsignacion.reversadas || reversaConsignacion.revision) {
        alert(`Consignacion: ${reversaConsignacion.reversadas} reversa(s) aplicada(s). ${reversaConsignacion.revision ? reversaConsignacion.revision + ' queda(n) para revision porque ya hubo pago real al proveedor.' : ''}`);
    }
    renderCancelaciones('venta');
}

window.abrirModalCancelarAbono = function(origen, folio, index) {
    const cuenta = origen === 'credito'
        ? StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folio)
        : StorageService.get("apartados", []).find(a => a.folio === folio);
    const abono = cuenta?.abonos?.[index];
    if (!cuenta || !abono) return alert("No se encontró el abono.");
    if (String(cuenta.estado || '').toLowerCase().includes('cancel') || abono.cancelado || abono.canceladoPorVenta || abono.canceladoPorApartado) {
        return alert("Este abono ya pertenece a una cuenta cancelada o ya fue reversado.");
    }
    const cliente = cuenta.nombre || cuenta.clienteNombre || 'Cliente';
    const monto = Number(abono.monto || 0);
    window._cancelacionActual = { tipo: 'abono', origen, folio, index, monto, cliente, abonoSnapshot: { ...abono } };
    _modalCancelacion({
        titulo: `Cancelar abono ${_cancelEsc(folio)}`,
        monto,
        resumen: `<b>Cliente:</b> ${_cancelEsc(cliente)}<br><b>Origen:</b> ${origen === 'credito' ? 'Crédito' : 'Apartado'}<br><b>Importe:</b> ${_cancelDinero(monto)}<br>Se retirará del historial del cliente y se recalcularán saldos.`,
        onConfirm: "ejecutarCancelacionAbono()"
    });
};

window.ejecutarCancelacionAbono = function() {
    const ctx = window._cancelacionActual;
    if (!ctx || ctx.tipo !== 'abono') return;
    const motivo = document.getElementById('cancelMotivo')?.value || 'Cancelación de abono';
    const devolverDinero = document.getElementById('cancelDevolverDinero')?.checked !== false;
    const cuentaReembolso = _cancelCuentaSeleccionada('cancelCuentaReembolso');
    const emitir = devolverDinero && (document.getElementById('cancelEmitirComprobante')?.checked || false);

    if (ctx.origen === 'credito') {
        const cuentas = StorageService.get("cuentasPorCobrar", []);
        const cuenta = cuentas.find(c => c.folio === ctx.folio);
        if (!cuenta || !cuenta.abonos?.[ctx.index]) return alert("El abono ya no existe.");
        const abono = cuenta.abonos.splice(ctx.index, 1)[0];
        cuenta.abonosCancelados = cuenta.abonosCancelados || [];
        cuenta.abonosCancelados.push({ ...abono, cancelado: true, fechaCancelacion: _cancelIsoAhora(), motivoCancelacion: motivo });
        _cancelRecalcularCredito(cuenta);
        StorageService.set("cuentasPorCobrar", cuentas);
        ctx.monto = Number(abono.monto || ctx.monto || 0);
        ctx.cliente = cuenta.nombre || cuenta.clienteNombre || ctx.cliente;
    } else {
        const apartados = StorageService.get("apartados", []);
        const ap = apartados.find(a => a.folio === ctx.folio);
        if (!ap || !ap.abonos?.[ctx.index]) return alert("El abono ya no existe.");
        const abono = ap.abonos.splice(ctx.index, 1)[0];
        ap.abonosCancelados = ap.abonosCancelados || [];
        ap.abonosCancelados.push({ ...abono, cancelado: true, fechaCancelacion: _cancelIsoAhora(), motivoCancelacion: motivo });
        ctx.monto = Number(abono.monto || ctx.monto || 0);
        ap.saldoPendiente = Number(ap.saldoPendiente || 0) + ctx.monto;
        if (ap.estado === 'Liquidado') ap.estado = 'Pendiente';
        ctx.cliente = ap.clienteNombre || ctx.cliente;
        StorageService.set("apartados", apartados);
    }

    const refOriginal = ctx.origen === 'credito' ? `ABONO-${ctx.folio}` : `ABN-APT-${ctx.folio}`;
    const movimientosOrigenMarcados = _cancelMarcarMovimientosOrigen({
        folio: ctx.folio,
        referenciaBase: refOriginal,
        motivo,
        tipoCancelacion: 'abono',
        monto: ctx.abonoSnapshot?.monto || ctx.monto,
        fecha: ctx.abonoSnapshot?.fechaAbonoIso || ctx.abonoSnapshot?.fechaAbono || ctx.abonoSnapshot?.fecha,
        cuentaId: ctx.abonoSnapshot?.cuentaId,
        idOperacion: ctx.abonoSnapshot?.idOperacion || ctx.abonoSnapshot?.idCuarentena || ctx.abonoSnapshot?.id
    });
    const reembolsoOk = _cancelRegistrarReembolso({
        monto: ctx.monto,
        cuentaId: cuentaReembolso.cuentaId,
        etiqueta: cuentaReembolso.etiqueta,
        concepto: `Devolución por cancelación de abono ${ctx.folio}`,
        referencia: `CANCEL-ABONO-${ctx.folio}`,
        clienteNombre: ctx.cliente,
        tipo: 'Cancelación de abono',
        motivo,
        emitirComprobante: emitir,
        registrarMovimiento: devolverDinero
    });
    _cancelRegistrarHistorial({ tipo: 'abono', origen: ctx.origen, folio: ctx.folio, clienteNombre: ctx.cliente, montoDevuelto: devolverDinero ? ctx.monto : 0, movimientoCajaRegistrado: devolverDinero && reembolsoOk, movimientosOrigenMarcados, motivo, abono: ctx.abonoSnapshot });
    document.querySelector('[data-modal="cancelacion-modal"]')?.remove();
    alert("Abono cancelado y saldos recalculados.");
    renderCancelaciones('abono');
};

window.abrirModalCancelarApartado = function(folio) {
    const apPrevio = StorageService.get("apartados", []).find(a => a.folio === folio);
    if (!apPrevio) return alert("No se encontró el apartado.");
    // 📋 Revisamos AMBOS folios: si el apartado fue migrado a crédito
    // (ap.folioCredito), la entrega física quedó documentada bajo el folio
    // de esa venta de crédito nueva, NO bajo el folio original del
    // apartado — si solo revisáramos el folio del apartado, la mercancía
    // entregada nunca aparecería para capturar su condición ni reingresar.
    const foliosRelacionados = [folio, apPrevio.folioCredito].filter(Boolean);
    _cancelCapturarCondicionYContinuar(foliosRelacionados, (condicionesArticulos) => {
        const ap = StorageService.get("apartados", []).find(a => a.folio === folio);
        if (!ap) return alert("No se encontro el apartado.");
        const cxc = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folio);
        const pagadoApartado = Number(ap.enganche || 0) + (ap.abonos || []).reduce((s, a) => s + Number(a.monto || 0), 0);
        const abonosCreditoPosteriores = (cxc?.abonos || []).reduce((s, a) => s + Number(a.monto || 0), 0);
        const monto = pagadoApartado + abonosCreditoPosteriores;
        window._cancelacionActual = { tipo: 'apartado', folio, foliosRelacionados, monto, cliente: ap.clienteNombre || 'Cliente', condicionesArticulos };
        _modalCancelacion({
            titulo: `Cancelar apartado ${_cancelEsc(folio)}`,
            monto,
            resumen: `<b>Cliente:</b> ${_cancelEsc(ap.clienteNombre)}<br><b>Total apartado:</b> ${_cancelDinero(ap.importeApartado || ap.total || 0)}<br><b>Anticipos del apartado:</b> ${_cancelDinero(pagadoApartado)}<br><b>Abonos posteriores al credito:</b> ${_cancelDinero(abonosCreditoPosteriores)}<br><b>Pagado a devolver:</b> ${_cancelDinero(monto)}<br>Se cancelara el apartado y cualquier credito generado desde el.`,
            onConfirm: "ejecutarCancelacionApartado()"
        });
    });
};

window.ejecutarCancelacionApartado = function() {
    const ctx = window._cancelacionActual;
    if (!ctx || ctx.tipo !== 'apartado') return;
    const motivo = document.getElementById('cancelMotivo')?.value || 'Cancelación de apartado';
    const devolverDinero = document.getElementById('cancelDevolverDinero')?.checked !== false;
    const cuenta = _cancelCuentaSeleccionada('cancelCuentaReembolso');
    const emitir = devolverDinero && (document.getElementById('cancelEmitirComprobante')?.checked || false);

    const apartados = StorageService.get("apartados", []);
    const idx = apartados.findIndex(a => a.folio === ctx.folio);
    if (idx === -1) return alert("El apartado ya no existe.");
    const ap = apartados[idx];
    const foliosRelacionados = new Set([ctx.folio, ap.folioCredito].filter(Boolean).map(String));
    const esFolioRelacionado = folio => foliosRelacionados.has(String(folio || ''));
    ap.estado = 'Cancelado';
    ap.fechaCancelacion = _cancelIsoAhora();
    ap.motivoCancelacion = motivo;
    (ap.abonos || []).forEach(a => a.canceladoPorApartado = true);
    StorageService.set("apartados", apartados);
    foliosRelacionados.forEach(folioRel => _cancelLimpiarPendientesRelacionados(folioRel, motivo));

    const ventas = StorageService.get("ventasRegistradas", []).map(v => (esFolioRelacionado(v.folio) || v.folioApartadoOrigen === ctx.folio || v.origenApartadoFolio === ctx.folio || v.datosVenta?.origenApartadoFolio === ctx.folio) ? { ...v, estado: 'Cancelada', estatus: 'Cancelada', motivoCancelacion: motivo, fechaCancelacion: _cancelIsoAhora() } : v);
    StorageService.set("ventasRegistradas", ventas);
    const cuentas = StorageService.get("cuentasPorCobrar", []).map(c => (esFolioRelacionado(c.folio) || c.origenApartadoFolio === ctx.folio) ? { ...c, estado: 'Cancelado', saldoActual: 0, motivoCancelacion: motivo, fechaCancelacion: _cancelIsoAhora() } : c);
    StorageService.set("cuentasPorCobrar", cuentas);
    const pagares = StorageService.get("pagaresSistema", []).map(p => esFolioRelacionado(p.folio) ? { ...p, estado: 'Cancelado', nota: 'Cancelado por cancelación de apartado' } : p);
    StorageService.set("pagaresSistema", pagares);
    const salidas = StorageService.get("salidasPendientesVenta", []).map(s => esFolioRelacionado(s.folioVenta) ? { ...s, estatus: 'Cancelado', motivoCancelacion: motivo, fechaCancelacion: _cancelIsoAhora() } : s);
    StorageService.set("salidasPendientesVenta", salidas);
    const reqs = StorageService.get("requisicionesCompra", []).map(r => esFolioRelacionado(r.folioVenta) ? { ...r, estatus: 'Cancelada', motivoCancelacion: motivo } : r);
    StorageService.set("requisicionesCompra", reqs);
    const articulosReingresados = _cancelReingresarInventarioPorVenta([...foliosRelacionados], motivo, ctx.condicionesArticulos || null);
    const reversaConsignacion = _cancelReversarConsignacionPorVenta(ctx.folio, motivo);

    // 🔒 Liberar la reserva de stock del apartado (y de un posible folio de
    // crédito relacionado, por si la reserva sobrevivió a una conversión
    // rechazada) para que la mercancía vuelva a estar disponible para venta.
    let reservasLiberadas = 0;
    if (typeof window.liberarReservasPorFolio === 'function') {
        foliosRelacionados.forEach(folioRel => {
            reservasLiberadas += window.liberarReservasPorFolio(folioRel, `Cancelación de apartado: ${motivo}`);
        });
    }

    // 🛡️ Igual que con inventario: si el apartado fue migrado a crédito, el
    // ingreso de caja original quedó con referencia VENTA-{folioCredito},
    // no VENTA-{folio del apartado} — hay que revisar todos los folios
    // relacionados, no solo el de origen.
    let movimientosOrigenMarcados = 0;
    foliosRelacionados.forEach(folioRel => {
        movimientosOrigenMarcados += _cancelMarcarMovimientosOrigen({
            folio: folioRel,
            referenciaBase: `VENTA-${folioRel}`,
            motivo,
            tipoCancelacion: 'apartado'
        });
        movimientosOrigenMarcados += _cancelMarcarMovimientosOrigen({
            folio: folioRel,
            referenciaBase: `ABN-APT-${folioRel}`,
            motivo,
            tipoCancelacion: 'apartado'
        });
        movimientosOrigenMarcados += _cancelMarcarMovimientosOrigen({
            folio: folioRel,
            referenciaBase: `ABONO-${folioRel}`,
            motivo,
            tipoCancelacion: 'apartado'
        });
    });
    const reembolsoOk = _cancelRegistrarReembolso({
        monto: ctx.monto,
        cuentaId: cuenta.cuentaId,
        etiqueta: cuenta.etiqueta,
        concepto: `Devolución por cancelación de apartado ${ctx.folio}`,
        referencia: `CANCEL-APARTADO-${ctx.folio}`,
        clienteNombre: ctx.cliente,
        tipo: 'Cancelación de apartado',
        motivo,
        emitirComprobante: emitir,
        registrarMovimiento: devolverDinero
    });
    _cancelRegistrarHistorial({ tipo: 'apartado', folio: ctx.folio, clienteNombre: ctx.cliente, montoDevuelto: devolverDinero ? ctx.monto : 0, movimientoCajaRegistrado: devolverDinero && reembolsoOk, movimientosOrigenMarcados, motivo, articulosReingresados, reversaConsignacion, reservasLiberadas });
    document.querySelector('[data-modal="cancelacion-modal"]')?.remove();
    alert("Apartado cancelado y reversado.");
    if (reversaConsignacion.reversadas || reversaConsignacion.revision) {
        alert(`Consignacion: ${reversaConsignacion.reversadas} reversa(s) aplicada(s). ${reversaConsignacion.revision ? reversaConsignacion.revision + ' queda(n) para revision porque ya hubo pago real al proveedor.' : ''}`);
    }
    renderCancelaciones('apartado');
};

// 3. DETALLE DE ABONOS PENDIENTES (MODAL)
function _authFolioAbonoPendiente(a) {
    return String(a?.folioApartado || a?.folioCXC || '').trim();
}

function _authResolverAbonoPendiente(index) {
    const abonosP = StorageService.get("abonosPendientes", []);
    const ctx = window._authAbonoPendienteCtx;
    if (ctx) {
        // 🎯 Prioridad 1: match exacto por id/idCuarentena. Esto es lo único
        // que distingue de forma confiable a dos abonos con el MISMO folio y
        // el MISMO monto (p. ej. dos pagos idénticos de $190 en fechas
        // distintas) — antes se buscaba por id "O" por folio+monto en una
        // sola condición, y como el match por folio+monto siempre encuentra
        // primero al abono más antiguo del arreglo, terminaba resolviendo
        // siempre al abono equivocado cuando había un duplicado de importe.
        if (ctx.id) {
            const idxPorId = abonosP.findIndex(a => String(a.idCuarentena || a.id || '') === String(ctx.id));
            if (idxPorId !== -1) return { abonosP, index: idxPorId, abono: abonosP[idxPorId] };
        }
        // Prioridad 2 (solo si no hubo id o no se encontró): folio + monto.
        const idxPorFolioMonto = abonosP.findIndex(a =>
            _authFolioAbonoPendiente(a) === ctx.folio && Number(a.montoAbonado || a.monto || 0) === Number(ctx.monto || 0)
        );
        if (idxPorFolioMonto !== -1) return { abonosP, index: idxPorFolioMonto, abono: abonosP[idxPorFolioMonto] };
    }
    return { abonosP, index, abono: abonosP[index] };
}

function _authAbonoBloqueadoPorEstado(a) {
    if (!a) return { bloqueado: true, motivo: "El abono pendiente ya no existe." };
    if (String(a.estado || '').toLowerCase().includes('cancel')) return { bloqueado: true, motivo: "El abono pendiente fue cancelado." };
    if (a.aprobado || a.procesado || a.estado === 'Aprobado') return { bloqueado: true, motivo: "El abono pendiente ya fue procesado." };
    const folio = _authFolioAbonoPendiente(a);
    const monto = Number(a.montoAbonado || a.monto || 0);
    const idOperacion = String(a.idCuarentena || a.id || a.idOperacion || '');
    const esApartado = a.tipo === 'apartado' || a.origen === 'apartados' || a.folioApartado;
    const cuenta = esApartado
        ? StorageService.get("apartados", []).find(x => x.folio === folio)
        : StorageService.get("cuentasPorCobrar", []).find(x => x.folio === folio);
    if (!cuenta || String(cuenta.estado || '').toLowerCase().includes('cancel')) {
        return { bloqueado: true, motivo: `La cuenta ${folio || ''} no existe o esta cancelada.` };
    }
    const saldoActual = esApartado
        ? Number(cuenta.saldoPendiente || 0)
        : (typeof window._calcularEstadoCuenta === 'function'
            ? Number(window._calcularEstadoCuenta(folio)?.saldoTotal || 0)
            : Number(cuenta.saldoActual || 0));
    const politicaAbono = !esApartado && a.liquidacionPorPolitica && typeof window._cxcEvaluarPoliticaPagoAnticipado === 'function'
        ? window._cxcEvaluarPoliticaPagoAnticipado(folio, monto)
        : null;
    const maximoPermitido = Math.max(saldoActual, Number(politicaAbono?.montoLiquidacion || 0));
    if (monto > maximoPermitido + 0.01) {
        return { bloqueado: true, motivo: `El abono (${_cancelDinero(monto)}) excede el saldo vigente o el monto correcto por politica de ${folio}. Saldo: ${_cancelDinero(saldoActual)}. Politica: ${_cancelDinero(politicaAbono?.montoLiquidacion || saldoActual)}.` };
    }
    const yaAplicado = idOperacion && (cuenta.abonos || []).some(ab =>
        String(ab.idOperacion || ab.idCuarentena || ab.id || '') === idOperacion
    );
    if (yaAplicado) return { bloqueado: true, motivo: `Ya existe un abono igual aplicado en ${folio}.` };
    return { bloqueado: false, motivo: "" };
}

window.revisarAbonoPendiente = function(index) {
    const abonosP = StorageService.get("abonosPendientes", []);
    const a = abonosP[index];
    if (!a) return;
    // 🛡️ Mismo criterio que en revisarVentaPendiente: nunca dos modales
    // auth-abono apilados con ids duplicados en el DOM.
    document.querySelectorAll('[data-modal="auth-abono"]').forEach(m => m.remove());
    window._authAbonoPendienteCtx = { index, id: a.idCuarentena || a.id, folio: _authFolioAbonoPendiente(a), monto: a.montoAbonado || a.monto || 0 };

    const fechaAbonoBase = a.fechaAbonoIso || a.fechaIso || a.fecha || (window.localISO ? window.localISO(new Date()) : new Date().toISOString());
    const fechaCorta = String(fechaAbonoBase).split('T')[0];
    const esApartado = a.tipo === 'apartado' || a.origen === 'apartados' || a.folioApartado;
    const folioRef = a.folioApartado || a.folioCXC || '-';
    const cuentaRef = esApartado
        ? StorageService.get("apartados", []).find(ap => ap.folio === folioRef)
        : StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folioRef);
    const clienteNombre = a.clienteNombre || cuentaRef?.nombre || cuentaRef?.clienteNombre || cuentaRef?.cliente?.nombre || '-';
    if (!a.clienteNombre && clienteNombre !== '-') {
        a.clienteNombre = clienteNombre;
        // 🛡️ Igual que en los otros dos puntos: se corrige SOLO este registro
        // con actualizarAtomo (transacción real), nunca el arreglo completo —
        // este backfill corre cada vez que alguien abre el modal de revisión,
        // así que con .set() del arreglo completo se arriesgaba a pisar una
        // aprobación hecha en otro dispositivo justo en ese momento.
        const idVal = a.idCuarentena || a.id;
        if (idVal) StorageService.actualizarAtomo("abonosPendientes", idVal, { clienteNombre });
    }

    const html = `
    <div data-modal="auth-abono" style="position:fixed; inset:0; background:rgba(0,0,0,0.8); z-index:9999; display:flex; justify-content:center; align-items:center;">
        <div style="background:white; padding:25px; border-radius:12px; width:100%; max-width:460px; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.3);">
            <h3 style="color:#059669; margin-top:0;">Autorizar Abono Provisional ${esApartado ? 'de Apartado' : 'de Crédito'}</h3>
            <p style="font-size:14px; margin: 6px 0;"><strong>Folio ${esApartado ? 'Apartado' : 'Crédito'}:</strong> ${folioRef}</p>
            <p style="font-size:14px; margin: 6px 0;"><strong>Cliente:</strong> ${clienteNombre}</p>
            <p style="font-size:14px; margin: 6px 0;"><strong>Monto Abono:</strong> ${new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(a.montoAbonado)}</p>
            <p style="font-size:14px; margin: 6px 0;"><strong>Cuenta Receptora:</strong> ${a.etiquetaCuenta}</p>
            ${a.capturaOffline ? `<p style="font-size:13px; margin:10px 0; background:#fffbeb; color:#92400e; padding:8px 10px; border-radius:8px; line-height:1.4;">📴 <strong>Capturado sin señal</strong>${a.capturadoPorNombre ? ' por ' + _escapeHtml(a.capturadoPorNombre) : ''} el ${_ventaFechaVisible(a.fechaCapturaIso || a.fechaCaptura)}${a.fechaEnvioIso ? ' · llegó a la bóveda el ' + _ventaFechaVisible(a.fechaEnvioIso) : ''}. Verifica el saldo vigente de la cuenta antes de autorizar.</p>` : ''}
            
            <label style="display:block; margin-top:15px; font-weight:bold; font-size:12px; color:#475569;">Fecha de Ingreso Oficial (Auditoría):</label>
            <input type="date" id="authFechaAbono" value="${fechaCorta}" style="width:100%; padding:10px; border-radius:6px; border:1px solid #cbd5e1; margin-top:5px; box-sizing:border-box;">

            <label style="display:block; margin-top:15px; font-weight:bold; font-size:12px; color:#475569;">Agrupar transferencia para conciliacion:</label>
            <input type="text" id="authReferenciaTransferenciaAbono" placeholder="Ej. SPEI 123456, deposito 29-may"
                value="${_escapeHtml(a.referenciaBancaria || window._ultimaReferenciaTransferenciaAbono || '')}"
                style="width:100%; padding:10px; border-radius:6px; border:1px solid #cbd5e1; margin-top:5px; box-sizing:border-box;">
            <small style="display:block; color:#64748b; margin-top:6px; line-height:1.35;">
                Usa la misma referencia al autorizar varios abonos de una sola transferencia. Si no aplica, dejalo vacio.
            </small>

            <div style="display:flex; gap:10px; margin-top:20px;">
                <button id="btnAprobarAbonoCuarentena" onclick="aprobarAbonoCuarentena(${index})" style="flex:1; background:#22c55e; color:white; border:none; padding:12px; border-radius:6px; font-weight:bold; cursor:pointer;">Ingresar a Caja</button>
                <button id="btnRechazarAbonoCuarentena" onclick="rechazarAbonoCuarentena(${index})" style="flex:1; background:#ef4444; color:white; border:none; padding:12px; border-radius:6px; font-weight:bold; cursor:pointer;">Eliminar</button>
                <button onclick="document.querySelector('[data-modal=auth-abono]').remove()" style="padding:12px; background:#e2e8f0; color:#475569; border:none; border-radius:6px; cursor:pointer;">Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
};

window.aprobarAbonoCuarentena = function(index) {
    return window.bloquearBotonDurante('btnAprobarAbonoCuarentena', _aprobarAbonoCuarentenaAsync(index));
};
async function _aprobarAbonoCuarentenaAsync(index) {
    const resAbono = _authResolverAbonoPendiente(index);
    const abonosP = resAbono.abonosP;
    index = resAbono.index;
    const a = resAbono.abono;
    if (!a) return;
    const bloqueo = _authAbonoBloqueadoPorEstado(a);
    if (bloqueo.bloqueado) {
        alert(`${bloqueo.motivo} Se retirara de la boveda para evitar duplicidad.`);
        const resSyncBloqueoAbono = await StorageService.actualizarAtomo("abonosPendientes", a.idCuarentena || a.id, {
            estado: 'Rechazado', status: 'Rechazado', estatus: 'Rechazado',
            fechaResolucionIso: _ventaFechaAhoraIso(),
            fechaResolucion: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : null,
            motivoResolucion: 'Bloqueado por estado'
        });
        if (resSyncBloqueoAbono.subioANube === false) {
            alert("⚠️ Se marcó localmente, pero no se pudo confirmar en la nube (sin conexión). No cierres esta pantalla todavía — reintenta cuando tengas señal.");
        }
        document.querySelector('[data-modal=auth-abono]')?.remove();
        if (typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
        return;
    }
    
    const nuevaFechaCorta = document.getElementById('authFechaAbono').value;
    const nuevaFechaIso = window.localISO ? window.localISO(nuevaFechaCorta + 'T12:00:00') : new Date(nuevaFechaCorta + 'T12:00:00').toISOString();
    
    a.fechaAbonoIso = nuevaFechaIso;
    a.fechaAbonoStr = window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date(nuevaFechaIso)) : nuevaFechaCorta;
    const referenciaTransferencia = String(document.getElementById('authReferenciaTransferenciaAbono')?.value || '').trim();
    a.referenciaBancaria = referenciaTransferencia;
    a.grupoConciliacion = _authGrupoConciliacionDesdeReferencia(referenciaTransferencia);
    window._ultimaReferenciaTransferenciaAbono = referenciaTransferencia;

    const aplicado = await window.ejecutarAbonoAutorizadoReal(a);
    if (aplicado === false) return;
    
    const resSyncAbonoAprobado = await StorageService.actualizarAtomo("abonosPendientes", a.idCuarentena || a.id, {
        estado: 'Aprobado', status: 'Aprobado', estatus: 'Aprobado',
        fechaResolucionIso: _ventaFechaAhoraIso(),
        fechaResolucion: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : null,
        motivoResolucion: 'Autorizado por auditoría'
    });
    if (resSyncAbonoAprobado.subioANube === false) {
        alert("⚠️ El abono se autorizó localmente, pero no se pudo confirmar en la nube (sin conexión). No cierres esta pantalla todavía — reintenta cuando tengas señal, o otras cajas podrían seguir viéndolo como pendiente.");
    }
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'BOVEDA_ABONO_APROBADO',
            modulo: 'CxC',
            entidad: 'abono',
            entidadId: _authFolioAbonoPendiente(a) || a?.folioCXC || a?.folioApartado || '',
            detalle: 'Abono aprobado desde la bóveda de autorizaciones',
            monto: Number(a?.montoAbonado || a?.monto || 0),
            severidad: 'info',
            datos: {
                folio: _authFolioAbonoPendiente(a) || a?.folioCXC || a?.folioApartado || '',
                estado: 'Aprobado'
            }
        });
    }
    document.querySelector('[data-modal=auth-abono]').remove();
    alert("Abono aprobado y registrado en flujo de caja.");
    if (typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
}

window.rechazarAbonoCuarentena = function(index) {
    return window.bloquearBotonDurante('btnRechazarAbonoCuarentena', _rechazarAbonoCuarentenaAsync(index));
};
async function _rechazarAbonoCuarentenaAsync(index) {
    if (!confirm("¿Deseas eliminar permanentemente este abono sin ingresarlo a caja?")) return;
    const resAbono = _authResolverAbonoPendiente(index);
    const abonosP = resAbono.abonosP;
    index = resAbono.index;
    if (!resAbono.abono) return;
    const resSyncAbonoRechazo = await StorageService.actualizarAtomo("abonosPendientes", resAbono.abono.idCuarentena || resAbono.abono.id, {
        estado: 'Rechazado', status: 'Rechazado', estatus: 'Rechazado',
        fechaResolucionIso: _ventaFechaAhoraIso(),
        fechaResolucion: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : null,
        motivoResolucion: 'Rechazado por auditoría'
    });
    if (resSyncAbonoRechazo.subioANube === false) {
        alert("⚠️ Se rechazó localmente, pero no se pudo confirmar en la nube (sin conexión). No cierres esta pantalla todavía — reintenta cuando tengas señal.");
    }
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'BOVEDA_ABONO_RECHAZADO',
            modulo: 'CxC',
            entidad: 'abono',
            entidadId: _authFolioAbonoPendiente(resAbono.abono || a) || (resAbono.abono || a)?.folioCXC || (resAbono.abono || a)?.folioApartado || '',
            detalle: 'Abono rechazado desde la bóveda de autorizaciones',
            monto: Number((resAbono.abono || a)?.montoAbonado || (resAbono.abono || a)?.monto || 0),
            severidad: 'alerta',
            datos: {
                folio: _authFolioAbonoPendiente(resAbono.abono || a) || (resAbono.abono || a)?.folioCXC || (resAbono.abono || a)?.folioApartado || '',
                estado: 'Rechazado'
            }
        });
    }
    document.querySelector('[data-modal=auth-abono]').remove();
    if (typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
}

// Exponer la función globalmente para poder llamarla desde un botón
window.abrirAuditoriaCxC = abrirAuditoriaCxC;

// ============================================================
// EXPOSICIN GLOBAL PARA QUE HTML Y EL MENENCUENTREN LAS FUNCIONES
// ============================================================
window.renderCarrito = renderCarrito;
window.agregarAlCarrito = agregarAlCarrito;
window.agregarAlCarritoDesdeModal = agregarAlCarritoDesdeModal;
window.eliminarDelCarrito = eliminarDelCarrito;
window.actualizarCantidadCarrito = actualizarCantidadCarrito;
window.cambiarPrecioCarrito = cambiarPrecioCarrito;
window.actualizarColorCarrito = actualizarColorCarrito;
// ═══════════════════════════════════════════════════════════════════════════
// RECIBO DE ENGANCHE / ANTICIPO
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Genera e imprime un recibo térmico (80mm) para el enganche o anticipo
 * entregado al momento de una venta a crédito o apartado.
 * @param {object} datosVenta  – objeto datosVenta completo de la venta
 * @param {string} modoEnganche – forma de pago del enganche (p.ej. "efectivo", "transferencia")
 * @param {string} etiquetaCuenta – texto legible de la cuenta receptora
 */
function generarTicketEnganche(datosVenta, modoEnganche, etiquetaCuenta) {
    const enganche = Number(datosVenta?.enganche || 0);
    if (enganche <= 0) return;

    const esc      = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    const fmt      = v => '$' + Number(v).toLocaleString('es-MX', {minimumFractionDigits:2, maximumFractionDigits:2});
    const folio    = datosVenta.folio    || 'S/F';
    const fecha    = datosVenta.fecha    || new Date().toLocaleDateString('es-MX');
    const cliente  = datosVenta.cliente  || {};
    const metodo   = String(datosVenta.metodo || '');
    const saldo    = Number(datosVenta.saldoPendiente || 0);
    const arts     = Array.isArray(datosVenta.articulos) ? datosVenta.articulos : [];

    const esApartado  = metodo === 'apartado';
    const tipoRecibo  = esApartado ? 'RECIBO DE ANTICIPO' : 'RECIBO DE ENGANCHE';
    const labelMonto  = esApartado ? 'ANTICIPO RECIBIDO:' : 'ENGANCHE RECIBIDO:';

    const articulosHTML = arts.length ? `
        <div class="seccion-titulo">ARTÍCULOS</div>
        <table>
            <tbody>
                ${arts.map(a => `
                <tr>
                    <td style="font-size:10px;">${esc(a.nombre || '-')}</td>
                    <td style="text-align:right;font-size:10px;white-space:nowrap;">x${a.cantidad || 1}</td>
                    <td style="text-align:right;font-size:10px;white-space:nowrap;">${fmt((a.precioContado || 0) * (a.cantidad || 1))}</td>
                </tr>`).join('')}
            </tbody>
        </table>` : '';

    const baseUrl = window.location.href.split('?')[0].split('#')[0];

    const ticketHTML = `<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <title>${tipoRecibo} – ${folio}</title>
    <base href="${baseUrl}">
    <style>
        @page { size: 80mm auto; margin: 0; }
        body { font-family: 'Courier New', monospace; font-size: 11px; width: 72mm; margin: 4mm auto; color: #000; background: #f3f4f6; }
        .centro { text-align: center; }
        .negrita { font-weight: bold; }
        hr { border: none; border-top: 1px dashed #333; margin: 6px 0; }
        .monto-grande { font-size: 20px; font-weight: bold; text-align: center; margin: 8px 0; }
        table { width: 100%; border-collapse: collapse; font-size: 10px; }
        .seccion-titulo { background: #000; color: #fff; padding: 3px 6px; font-weight: bold; font-size: 10px; margin: 5px 0 3px 0; }
        .fila { display: flex; justify-content: space-between; font-size: 11px; margin: 2px 0; }
        #ticket-contenido { background: #ffffff; padding: 10px; padding-bottom: 20px; box-sizing: border-box; }
        .firma-linea { border-top: 1px solid #333; width: 70%; margin: 14px auto 3px; }
        @media print { .no-print { display: none !important; } body { background: white; margin: 0; } #ticket-contenido { padding: 0; } }
    </style>
</head>
<body>
<div id="ticket-contenido">
    <div class="centro">
        <img src="img/Logo.svg" style="width:60px; height:60px; object-fit:contain;"
             onerror="this.outerHTML='<span style=\\'font-size:32px;\\'>🏛️</span>'">
        <div class="negrita" style="font-size:14px; margin-top:4px;">MUEBLERÍA MI PUEBLITO</div>
        <div>Santiago Cuaula, Tlaxcala</div>
    </div>
    <hr>
    <div class="centro negrita" style="font-size:13px;">── ${tipoRecibo} ──</div>
    <div class="fila"><span>Folio Venta:</span><span class="negrita">${esc(folio)}</span></div>
    <div class="fila"><span>Fecha:</span><span>${esc(fecha)}</span></div>
    <hr>
    <div class="negrita">CLIENTE</div>
    <div>${esc(cliente.nombre || '—')}</div>
    ${cliente.telefono ? `<div style="font-size:10px;">Tel: ${esc(cliente.telefono)}</div>` : ''}
    ${arts.length ? `<hr>${articulosHTML}` : ''}
    <hr>
    <div class="seccion-titulo">${labelMonto}</div>
    <div class="monto-grande">${fmt(enganche)}</div>
    <div class="fila"><span>Saldo pendiente:</span><span class="negrita">${fmt(saldo)}</span></div>
    <div class="fila"><span>Forma de pago:</span><span>${esc(etiquetaCuenta || modoEnganche || 'Efectivo')}</span></div>
    <hr>
    <div class="centro" style="margin-top:10px;">
        <div class="firma-linea"></div>
        <div class="negrita" style="font-size:10px;">FIRMA DEL CLIENTE</div>
    </div>
    <div class="centro" style="margin-top:10px; font-size:10px;">★ Gracias por su preferencia ★</div>
</div>
<div class="no-print" style="text-align:center; padding:14px; margin-top:8px;">
    <button onclick="window.print()"
            style="padding:10px 18px; background:#2563eb; color:white; border:none; border-radius:6px; cursor:pointer; font-weight:bold; font-size:13px;">
        🖨️ Imprimir recibo
    </button>
</div>
</body>
</html>`;

    if (window.TicketService?.openHtml) {
        window.TicketService.openHtml(ticketHTML, { title: `${tipoRecibo} ${folio}` });
        return;
    }
    const w = window.open('', '_blank', 'width=440,height=620');
    if (!w) { alert('Habilita las ventanas emergentes para imprimir el recibo de enganche.'); return; }
    w.document.write(ticketHTML);
    w.document.close();
    w.focus();
    setTimeout(() => { try { w.print(); } catch(e) {} }, 350);
}

/**
 * Reimprime el recibo de enganche de una venta ya registrada,
 * leyendo los datos desde cuentasPorCobrar o apartados según el tipo.
 * @param {string} folio  – folio de la venta
 */
function reimprimirTicketEnganche(folio) {
    const folioStr = String(folio || '').trim();
    let datosVenta = null, modoEnganche = 'Efectivo', etiquetaCuenta = 'Efectivo';

    // Intentar desde cuentasPorCobrar (ventas a crédito)
    const cuentas = StorageService.get('cuentasPorCobrar', []);
    const cuenta  = cuentas.find(c => String(c.folio || c.folioVenta || '') === folioStr);
    if (cuenta) {
        datosVenta = {
            folio:          cuenta.folio || cuenta.folioVenta || folioStr,
            fecha:          cuenta.fechaVenta || cuenta.fecha || '',
            cliente:        { nombre: cuenta.nombre || cuenta.clienteNombre || '—', telefono: cuenta.telefono || '' },
            metodo:         'credito',
            enganche:       Number(cuenta.engancheRecibido || cuenta.enganche || cuenta.anticipo || 0),
            saldoPendiente: Number(cuenta.saldoActual ?? cuenta.saldoPendiente ?? cuenta.importeTotal ?? 0),
            articulos:      cuenta.articulos || []
        };
        modoEnganche  = cuenta.modoEnganche || 'Efectivo';
        etiquetaCuenta = cuenta.etiquetaCuentaEnganche || cuenta.etiquetaCuenta || 'Efectivo';
    }

    // Intentar desde apartados
    if (!datosVenta) {
        const apartados = StorageService.get('apartados', []);
        const apt = apartados.find(a => String(a.folio || '') === folioStr);
        if (apt) {
            datosVenta = {
                folio:          apt.folio || folioStr,
                fecha:          apt.fechaApartado || apt.fecha || '',
                cliente:        { nombre: apt.clienteNombre || apt.cliente?.nombre || '—', telefono: apt.clienteTelefono || '' },
                metodo:         'apartado',
                enganche:       Number(apt.anticipo || apt.enganche || apt.importeApartado || 0),
                saldoPendiente: Number(apt.saldoPendiente ?? apt.saldo ?? 0),
                articulos:      apt.articulos || []
            };
            modoEnganche  = apt.modoEnganche  || 'Efectivo';
            etiquetaCuenta = apt.etiquetaCuentaEnganche || 'Efectivo';
        }
    }

    if (!datosVenta || Number(datosVenta.enganche || 0) <= 0) {
        alert(`No se encontró información de enganche/anticipo para el folio ${folioStr}.\n\nVerifica que la venta sea a crédito o apartado y que haya tenido enganche.`);
        return;
    }

    generarTicketEnganche(datosVenta, modoEnganche, etiquetaCuenta);
}

/**
 * Punto de entrada unificado para reimpresiones desde el panel de Operación.
 * Si el usuario no es admin, solicita PIN de autorización antes de proceder.
 * @param {string} folio   – folio del documento a reimprimir
 * @param {string} origen  – tipo: 'contado' | 'credito' | 'apartado' | 'entrega_mcia' |
 *                           'devolucion_cancelacion' | 'enganche'
 */
window.reimprimirConAutorizacion = function(folio, origen) {
    const _ejecutar = () => {
        if (origen === 'enganche') {
            reimprimirTicketEnganche(folio);
        } else if (typeof reimprimirFolioUnificado === 'function') {
            reimprimirFolioUnificado(folio, origen);
        } else {
            reimprimirTicketVenta(folio);
        }
    };

    // Admin directo: sin PIN
    if (typeof _esAdmin === 'function' && _esAdmin()) {
        _ejecutar();
        return;
    }

    // No admin: pedir autorización
    if (typeof window.requireAdmin === 'function') {
        window.requireAdmin(_ejecutar);
    } else {
        // Fallback: ejecutar de todas formas (requireAdmin no disponible)
        _ejecutar();
    }
};

window.reimprimirTicketEnganche = reimprimirTicketEnganche;
window.generarTicketEnganche    = generarTicketEnganche;

window.actualizarInterfazPago = actualizarInterfazPago;
window.seleccionarPlan = seleccionarPlan;
window.confirmarVentaFinal = confirmarVentaFinal;
window.cancelarYVolverAlCarrito = cancelarYVolverAlCarrito;
window.seleccionarOrigenInventario = seleccionarOrigenInventario;
window.setDecisionInventario = setDecisionInventario;
window.mostrarDialogoInventario = mostrarDialogoInventario;
window.abrirDetalleEntrega = abrirDetalleEntrega;
window.renderEntregas = renderEntregas;
window.generarValeEntrega = generarValeEntrega;
window.renderCancelaciones = renderCancelaciones;
window._cancelActualizarResultados = _cancelActualizarResultados;
window.renderReimprimirVenta = window.renderReimprimirVenta || renderReimprimirVenta;
window.reimprimirTicketVenta = reimprimirTicketVenta;
window.limpiarFiltrosReimpresion = window.limpiarFiltrosReimpresion || limpiarFiltrosReimpresion;

