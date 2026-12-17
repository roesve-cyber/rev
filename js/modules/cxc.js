// ================================================================
// 🧠 MÓDULO MAESTRO: CUENTAS POR COBRAR (CXC) Y AUDITORÍA
// Consolidado: Motor de saldos, abonos avanzados, promesas y WhatsApp.
// ================================================================

// 🎟️ Decisión de Roberto: los cupones de saldo a favor SOLO se emiten para
// ventas hechas a partir de esta fecha en adelante. Las cuentas vigentes
// (vendidas antes) ya traen una tasa más baja pactada -- si además se les
// emitiera cupón por liquidar a tiempo, el margen de esas ventas viejas se
// vería doblemente afectado. Las cuentas viejas SIGUEN recibiendo el
// descuento de pago anticipado en el monto a cobrar (eso es la tasa/política
// de precio, no cambia) -- lo único que se detiene es la conversión de ese
// beneficio en cupón; para ellas, simplemente no se emite nada.
// 🛡️ Fecha FIJA (no "new Date()") -- si se recalculara en cada carga de
// página, el corte se movería solo y nunca habría ventas "nuevas" que
// califiquen.
// 🛡️ OBSOLETO desde el cambio a folio consecutivo (VTA-00001...): el corte
// de "venta nueva" ya NO usa esta fecha, usa el formato del folio (ver
// _cxcFolioEsConsecutivoNuevo abajo). Se deja esta constante sin borrar
// solo para no perder el rastro histórico de la decisión original.
const CUPONES_FECHA_INICIO = "2026-08-31T00:00:00.000Z";

// 🎟️ Reemplaza el corte por fecha: una "venta nueva" (elegible para cupón
// de pronto pago) es aquella cuyo folio ya sigue el formato consecutivo
// nuevo (ej. "VTA-00001"). Las ventas con el folio viejo (con timestamp,
// dispositivo y sufijo aleatorio) o con un folio de emergencia ("-TMP-",
// ver folio-service.js) quedan fuera, igual que antes quedaban las
// vendidas antes de CUPONES_FECHA_INICIO.
function _cxcFolioEsConsecutivoNuevo(folio) {
    return /^VTA-\d{5}$/.test(String(folio || ''));
}

// 🔒 CONDICIÓN NEGOCIADA (dic 2026, decisión de Roberto): cuando como dueño
// negocia un precio a un plazo específico (ej. 2 meses) está sacrificando
// margen, así que el admin puede marcar esa venta para que NO dé beneficios
// por pronto pago. La marca vive en la cuenta (`cuenta.condicionNegociada`):
//   · sinCupon   -> no se promete ni se emite cupón de pronto pago.
//   · precioFijo -> liquidar antes NO baja el precio: ni el precio de contado
//                   del plan de 1 mes, ni la escalera de ventas anteriores a
//                   cupones. Se liquida con el saldo vigente.
//   · meses      -> plazo en el que se negoció. La marca SOLO rige mientras la
//                   cuenta siga en ese plazo: si el plazo cambia (salto de
//                   plazo, reestructura/ampliar plazo), la cuenta ya está en
//                   otra tarifa y vuelve a regir la regla normal.
// Devuelve null si no hay marca o ya no está vigente; si no, { sinCupon, precioFijo, meses }.
function _cxcCondicionNegociadaVigente(cuenta) {
    const n = cuenta && cuenta.condicionNegociada;
    if (!n || (!n.sinCupon && !n.precioFijo)) return null;
    const mesesActual = Number(cuenta?.plan?.meses || cuenta?.plazoMeses || cuenta?.meses || 0);
    const mesesNegociado = Number(n.meses || 0);
    if (mesesNegociado > 0 && mesesActual !== mesesNegociado) return null;
    return { sinCupon: !!n.sinCupon, precioFijo: !!n.precioFijo, meses: mesesNegociado || mesesActual };
}
window._cxcCondicionNegociadaVigente = _cxcCondicionNegociadaVigente;

// Venta de la era previa a cupones (folio con timestamp "V-AAAAMMDD-..."). No genera cupon; en su lugar
// rige la ESCALERA de pago adelantado (ver _cxcPrecioEscaleraVigente). Los folios de emergencia (-TMP-)
// tampoco generan cupon, pero NO son de la era vieja, por eso no entran.
function _cxcVentaEraPreCupones(folio) {
    const f = String(folio || '');
    return !_cxcFolioEsConsecutivoNuevo(f) && !/-TMP-/i.test(f);
}

// Precio de liquidacion anticipada de una venta previa a cupones. Misma regla que el cotizador
// (cxc-cotizar-liquidacion.js) y que la app de cobranza (cobranza/motor.js):
//   - Primer mes (hasta el dia 30): precio de CONTADO real (capital de contado - lo ya pagado).
//   - Despues: el plazo en el que va = 1 + meses completos transcurridos despues de los 30 dias de
//     contado (dia 31-60 = plan de 1 mes, 61-91 = 2 meses...), nunca mas que su plazo pactado.
//   - Importe = total de ese plazo en la escalera de la cuenta - lo ya cubierto, sin pasar del saldo.
// Escalera: la `saldosPorMes` congelada en la cuenta; si no es confiable, las tarifas actuales (origen 'actual').
function _cxcPrecioEscaleraVigente(cuenta, ctx) {
    const DIAS_MES = 30.44;
    const { saldoActual, totalPagado, capitalContado, diasDesdeVenta, mesesPlan, periodicidad, fechaVenta } = ctx;
    const fechaDia = n => new Date(fechaVenta.getTime() + n * 86400000);
    if (diasDesdeVenta <= 30) {
        const monto = Math.min(saldoActual, Math.max(0, capitalContado - totalPagado));
        return { etapa: 'contado', mesesTarifa: 0, totalTarifa: capitalContado, monto, vigenteHasta: fechaDia(30), siguienteMonto: null, origen: 'contado' };
    }
    const mesPostContado = Math.max(1, Math.floor((diasDesdeVenta - 30) / DIAS_MES) + 1);
    const congelada = Array.isArray(cuenta?.saldosPorMes)
        ? cuenta.saldosPorMes.map(p => ({ meses: Number(p.meses), total: Number(p.total) })).filter(p => p.meses > 0 && p.total > 0).sort((a, b) => a.meses - b.meses)
        : [];
    const sana = congelada.length > 0 && congelada.every((p, i, arr) => i === 0 || p.total >= arr[i - 1].total - 0.01);
    let planes = sana ? congelada : [];
    if (!sana && typeof CalculatorService !== 'undefined' && CalculatorService.calcularCreditoConPeriodicidad && capitalContado > 0) {
        planes = CalculatorService.calcularCreditoConPeriodicidad(capitalContado, periodicidad || 'semanal')
            .map(p => ({ meses: Number(p.meses), total: Number(p.total) })).sort((a, b) => a.meses - b.meses);
    }
    const idx = planes.findIndex(p => p.meses >= mesPostContado && p.meses <= mesesPlan);
    if (idx < 0) return null;
    const plan = planes[idx];
    const totalPlan = Number(cuenta?.plan?.total || 0);
    const cubierto = totalPlan > 0 ? Math.max(0, totalPlan - saldoActual) : totalPagado;
    const montoDe = pl => Math.min(saldoActual, Math.max(0, pl.total - cubierto));
    const sig = planes.slice(idx + 1).find(p => p.meses <= mesesPlan);
    return {
        etapa: 'escalera', mesesTarifa: plan.meses, totalTarifa: plan.total, monto: montoDe(plan),
        vigenteHasta: fechaDia(Math.ceil(30 + plan.meses * DIAS_MES) - 1),
        siguienteMonto: sig ? montoDe(sig) : null, siguienteMeses: sig ? sig.meses : null,
        origen: sana ? 'cuenta' : 'actual'
    };
}

// 🎟️ Monto EXACTO del cupón de pronto pago para UN plazo específico (sep
// 2026, decisión de Roberto -- corrige un error mío anterior). NO es un %
// de puntos restado y aplicado sobre el total (eso estaba mal: tasa=3% menos
// tasaBase=2% = 1%, aplicado sobre $3500 = $35, un numero que no tiene
// relacion real con el interes de verdad cobrado). La regla correcta,
// explicada por Roberto: se corre la MISMA fórmula de venta
// (CalculatorService.calcularCredito) DOS VECES sobre el mismo capital y los
// mismos meses -- una con la tasa normal del plazo (lo que ya se cobró,
// cuenta.plan.total) y otra con la "tasa base para cupón" -- y el cupón es
// la DIFERENCIA entre esos dos totales. Ejemplo suyo: 4 meses al 3% da
// $3500; los mismos 4 meses al 2% dan $3200; cupón = $300. Si el plazo no
// tiene "tasaBaseCupon" configurada (Configuración > Regla Global de
// Crédito), cae al % fijo de siempre (porcentajeCuponProntoPago,
// Configuración > Cupones de Saldo a Favor) aplicado sobre el total
// financiado -- para no romper cuentas ya usando ese default.
// Devuelve {monto, porcentajeEfectivo} -- monto ya redondeado según
// Configuración (_cxcRedondearMontoCupon); porcentajeEfectivo es solo
// informativo, para los textos que ya dicen "X% del total financiado".
function _cxcCalcularCuponPronto(mesesPlan, capitalContado, totalConTasaNormal) {
    const config = StorageService.get('configCreditoGlobal', {});
    const plazoConfig = (config.plazos || []).find(p => Number(p.meses) === Number(mesesPlan));
    const tieneTasaBase = plazoConfig && plazoConfig.tasaBaseCupon !== undefined && plazoConfig.tasaBaseCupon !== null && plazoConfig.tasaBaseCupon !== '';

    let monto;
    if (tieneTasaBase && Number(capitalContado) > 0 && typeof CalculatorService !== 'undefined' && CalculatorService.calcularCredito) {
        // Config "aislada" con un solo plazo -- para que calcularCredito no
        // aplique su ajuste de progresividad entre varios escalones, y para
        // que la tasa usada sea EXACTAMENTE la tasa base para cupón, no la
        // tasa normal del plazo.
        const resultado = CalculatorService.calcularCredito(capitalContado, {
            plazos: [{ meses: Number(mesesPlan), tasa: Number(plazoConfig.tasaBaseCupon) }]
        });
        const totalConTasaBase = Number(resultado?.[0]?.total || 0);
        monto = totalConTasaBase > 0 ? Math.max(0, Number(totalConTasaNormal || 0) - totalConTasaBase) : 0;
    } else {
        const porcentajeFijo = Number(config.porcentajeCuponProntoPago ?? 3);
        monto = Math.max(0, Number(totalConTasaNormal || 0)) * Math.max(0, porcentajeFijo) / 100;
    }

    monto = (typeof _cxcRedondearMontoCupon === 'function') ? _cxcRedondearMontoCupon(monto) : monto;
    const porcentajeEfectivo = Number(totalConTasaNormal) > 0 ? Math.round((monto / Number(totalConTasaNormal)) * 1000) / 10 : 0;
    return { monto, porcentajeEfectivo };
}
window._cxcCalcularCuponPronto = _cxcCalcularCuponPronto;

// ============================================================================
// 🎟️ TOPE MONOTÓNICO DE CUPÓN ENTRE PLAZOS
// ============================================================================
// _cxcCalcularCuponPronto calcula el cupón de CADA plazo de forma
// independiente (con su propia tasa base), así que nada garantiza que crezca
// junto con el plazo -- un plazo corto podría dar más cupón en pesos que uno
// largo si el "colchón" entre tasa normal y tasa base no crece parejo. Para
// que la promesa en venta y el cupón real que se emite al cobrar NUNCA le
// den más a un plazo corto que a uno largo (sin tocar la configuración ni
// regalar un peso extra en ningún plazo), se recorta hacia ABAJO: de mayor a
// menor plazo, cada plazo corto queda topado al cupón del siguiente plazo
// más largo (nunca al revés). El plazo más largo siempre se queda
// exactamente en lo que dicta la configuración. MISMA lógica que
// _cuponesMonotonosPorPlazo en cotizador-movil.html / cotizaciones.js -- esta
// es la versión que de verdad se promete en venta y se paga al cobrar.
function _cxcPlanesConCuponTopado(capitalContado, periodicidad) {
    if (!(Number(capitalContado) > 0) || typeof CalculatorService === 'undefined' || typeof CalculatorService.calcularCreditoConPeriodicidad !== 'function') return [];
    const planes = CalculatorService.calcularCreditoConPeriodicidad(Number(capitalContado), periodicidad || 'semanal')
        .slice()
        .sort((a, b) => a.meses - b.meses);
    const crudos = planes.map(p => _cxcCalcularCuponPronto(p.meses, capitalContado, p.total).monto);
    const finales = new Array(crudos.length);
    let techo = Infinity;
    for (let i = crudos.length - 1; i >= 0; i--) {
        techo = Math.min(crudos[i], techo);
        finales[i] = techo;
    }
    return planes.map((p, i) => ({ meses: p.meses, total: p.total, cuponTopado: finales[i] }));
}
window._cxcPlanesConCuponTopado = _cxcPlanesConCuponTopado;

// Cupón topado para UN plazo específico -- usa el tope de arriba si ese
// plazo coincide con uno de los planes estándar generados para ese capital y
// periodicidad. Si es un plazo personalizado (cotizador avanzado/auditoría)
// que no aparece entre los planes estándar, no hay con qué compararlo y se
// regresa el monto crudo (sin tope), igual que antes.
function _cxcCuponTopadoParaPlazo(mesesPlan, capitalContado, periodicidad, totalConTasaNormalFallback) {
    const planesTopados = _cxcPlanesConCuponTopado(capitalContado, periodicidad);
    const encontrado = planesTopados.find(p => Number(p.meses) === Number(mesesPlan));
    if (encontrado) return encontrado.cuponTopado;
    return _cxcCalcularCuponPronto(mesesPlan, capitalContado, totalConTasaNormalFallback).monto;
}
window._cxcCuponTopadoParaPlazo = _cxcCuponTopadoParaPlazo;

// 🎟️ Redondeo del monto final de cupón (config: redondeoCuponMultiplo/
// redondeoCuponDireccion en Configuración > Cupones de Saldo a Favor). Sin
// múltiplo definido (0, vacío o 1) se regresa el monto exacto tal cual. Con
// múltiplo > 1, redondea hacia arriba o abajo a cifras de ese múltiplo según
// la dirección configurada (default 'abajo' si nunca se ha tocado). Se aplica
// aquí adentro, dentro de _cxcCalcularCuponPronto -- por eso ventas.js y
// cotizaciones.js ya NO necesitan replicarlo por su cuenta: llaman directo a
// _cxcCuponTopadoParaPlazo y reciben el monto ya redondeado y topado.
// cotizador-movil.html sigue siendo la única excepción -- corre standalone
// sin cxc.js cargado, así que ahí sí replica esta misma lógica de redondeo.
function _cxcRedondearMontoCupon(monto) {
    const m = Math.max(0, Number(monto) || 0);
    const config = StorageService.get('configCreditoGlobal', {});
    const multiplo = Number(config?.redondeoCuponMultiplo || 0);
    if (!(multiplo > 1)) return m;
    const factor = (config?.redondeoCuponDireccion || 'abajo') === 'arriba' ? Math.ceil : Math.floor;
    return Math.max(0, factor(m / multiplo) * multiplo);
}
window._cxcRedondearMontoCupon = _cxcRedondearMontoCupon;

// 🚦 Estado de plazo/cupón de una cuenta -- calculo compartido para "Mi
// cartera del día", el indicador en la ficha del cliente, y la campanita.
// Un solo lugar para esta cuenta: días restantes, semáforo, y cuánto cupón
// ganaría si liquida HOY (mismo % y redondeo que aplicará cxc al cobrar de
// verdad, para que nunca se contradigan).
function _cxcEstadoPlazoCuenta(cuenta) {
    if (!cuenta) return null;
    const estadoCta = (typeof window._calcularEstadoCuenta === 'function') ? window._calcularEstadoCuenta(cuenta.folio) : null;
    const saldoActual = Number(estadoCta?.saldoTotal ?? cuenta.saldoActual ?? 0) - Number(estadoCta?.saldoMoratorios || 0);
    const mesesPlan = Number(cuenta?.plan?.meses || cuenta?.plazoMeses || cuenta?.meses || 0);
    if (saldoActual <= 0.01 || mesesPlan <= 0 || cuenta.estado === 'Cancelado' || cuenta.incobrable) return null;

    const fechaVenta = _cxcFechaVentaDate(cuenta);
    const diasDesdeVenta = Math.max(0, Math.floor((new Date() - fechaVenta) / 86400000));
    const diasPlazo = mesesPlan * 30.44;
    const diasRestantes = Math.ceil(diasPlazo - diasDesdeVenta);
    const aunEnPlazo = diasRestantes > 0;

    let semaforo = 'gris'; // ya paso su plazo (fuera de ventana de cupon)
    if (aunEnPlazo) {
        if (diasRestantes <= 3) semaforo = 'rojo';
        else if (diasRestantes <= 7) semaforo = 'amarillo';
        else semaforo = 'verde';
    }

    const totalFinanciado = Number(cuenta?.plan?.total || 0);
    const enganche = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    const totalContado = (typeof _cxcImporteContadoCuenta === 'function') ? _cxcImporteContadoCuenta(cuenta) : 0;
    const capitalContado = Math.max(0, totalContado - enganche);
    // 🛡️ Misma regla que aplica cxc.js al emitir de verdad (_procesarAbonoAvanzadoAsync):
    // solo ventas hechas a partir de CUPONES_FECHA_INICIO generan cupón. Sin
    // este candado, todas las herramientas que leen este helper (Mi Cartera
    // del Día, la ficha del cliente, la campanita) le seguían sugiriendo
    // cupón al vendedor hasta en cuentas vigentes de antes del cambio --
    // aunque nunca se fuera a emitir nada al cobrar de verdad.
    // 🛡️ CORREGIDO: usaba new Date(cuenta.fechaVenta) crudo -- si la fecha
    // viene en formato "DD-MM-YYYY" (formato mexicano), new Date() la lee al
    // revés (mes/día invertidos), pudiendo clasificar mal una venta vieja
    // como nueva o viceversa. _cxcFechaVentaDate ya sabe parsear esto bien
    // (usa parseFechaMX/parseFechaMXOrNull).
    const ventaEsNueva = _cxcFolioEsConsecutivoNuevo(cuenta.folio);
    // 🛡️ EXCEPCIÓN plan de 1 mes: no genera cupón (ver _cxcEvaluarPoliticaPagoAnticipado,
    // tipo 'contado_1_mes') -- se le respeta precio de contado en su lugar.
    // 🔒 Condición negociada: sin cupón y/o sin precio menor por pago anticipado.
    const negociada = _cxcCondicionNegociadaVigente(cuenta);
    // 💵 REGLA (Roberto, dic 2026 -- "eso nunca ha cambiado"): si el cliente liquida DENTRO DEL PRIMER MES
    // (30 días) se le respeta el precio de CONTADO, sea cual sea su plazo; después del primer mes, dentro
    // de su plazo, entra el cupón. Las ventas anteriores a cupones siguen con su escalera propia.
    // `esPlan1Mes` significa ahora "precio de contado vigente" (plan de 1 mes, o cualquier plan dentro del primer mes).
    const enPrimerMes = diasDesdeVenta <= 30;
    const contadoPrimerMes = enPrimerMes && mesesPlan > 1 && !_cxcVentaEraPreCupones(cuenta.folio);
    const esPlan1Mes = (mesesPlan === 1 || contadoPrimerMes) && !(negociada && negociada.precioFijo);
    const diasContadoRestantes = Math.max(0, 30 - diasDesdeVenta);
    // 🛡️ Corregido: antes esto aplicaba un % (mal calculado) sobre
    // totalFinanciado directo. Ahora usa _cxcCalcularCuponPronto, el MISMO
    // motor que usa la emisión real -- corre la fórmula de venta dos veces
    // (tasa normal vs tasa base para cupón) y saca la diferencia en pesos.
    const periodicidadCuenta = cuenta.periodicidad || 'semanal';
    const montoCuponCalculado = (aunEnPlazo && ventaEsNueva && mesesPlan !== 1 && !esPlan1Mes && !(negociada && negociada.sinCupon))
        ? _cxcCuponTopadoParaPlazo(mesesPlan, capitalContado, periodicidadCuenta, totalFinanciado)
        : 0;
    const porcentajeCupon = totalFinanciado > 0 ? Math.round((montoCuponCalculado / totalFinanciado) * 1000) / 10 : 0;
    const cuponSiLiquidaHoy = montoCuponCalculado;

    return {
        folio: cuenta.folio,
        clienteNombre: (typeof _cxcNombreClienteVigente === 'function') ? _cxcNombreClienteVigente(cuenta) : (cuenta.nombreCliente || cuenta.cliente?.nombre || 'Cliente'),
        clienteId: cuenta.clienteId || cuenta.cliente?.id || null,
        saldoActual, mesesPlan, diasDesdeVenta, diasRestantes, aunEnPlazo, semaforo, ventaEsNueva, esPlan1Mes,
        contadoPrimerMes: esPlan1Mes && mesesPlan > 1, diasContadoRestantes,
        negociada,
        totalFinanciado, porcentajeCupon, cuponSiLiquidaHoy,
        mesesNuevoSiBrinca: mesesPlan < 6 ? mesesPlan + 1 : null
    };
}


// Helper local de formato de moneda
// Etiqueta del contado: "Plan de 1 mes" o "Primer mes" (pago dentro de los primeros 30 días de un plan más largo).
function _cxcEtqContado(P) {
    return (P && (P.primerMes || Number(P.cuenta?.plan?.meses || 0) > 1)) ? 'Primer mes' : 'Plan de 1 mes';
}
function _cxcDinero(v) {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(v) || 0);
}

function _cxcEscHTML(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// 🔐 Nombre de cliente VIGENTE para mostrar (tabla "clientes"), nunca
// la copia congelada que quedó guardada en la cuenta al crearla.
function _cxcNombreClienteVigente(cuenta = {}) {
    const snapshot = cuenta.nombre || cuenta.clienteNombre || 'Cliente';
    if (typeof window.obtenerClienteCanonico !== 'function') return snapshot;
    const canonico = window.obtenerClienteCanonico(cuenta.clienteId, snapshot, cuenta.telefono);
    return canonico?.nombre || snapshot;
}

function _cxcProductoCuenta(cuenta = {}) {
    const articulos = Array.isArray(cuenta.articulos) ? cuenta.articulos : [];
    const nombres = articulos.map(a => a.nombre).filter(Boolean);
    return nombres.length ? nombres.join(', ') : 'Venta General';
}

function _cxcFechaClave(fecha) {
    if (window.fechaClaveMX) return window.fechaClaveMX(fecha, '');
    if (!fecha) return '';
    if (fecha instanceof Date && !isNaN(fecha.getTime())) {
        const y = fecha.getFullYear();
        const m = String(fecha.getMonth() + 1).padStart(2, '0');
        const d = String(fecha.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    const raw = String(fecha).trim();
    if (!raw) return '';
    const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

    const mx = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (mx) return `${mx[3]}-${String(mx[2]).padStart(2, '0')}-${String(mx[1]).padStart(2, '0')}`;

    const d = new Date(raw);
    if (isNaN(d.getTime())) return '';
    return _cxcFechaClave(d);
}

function _cxcFechaCorta(fecha) {
    if (!fecha) return '-';
    const d = window.parseFechaMX ? window.parseFechaMX(fecha) : (fecha instanceof Date ? fecha : new Date(fecha));
    if (!d || isNaN(d.getTime())) return String(fecha);
    const dia = String(d.getDate()).padStart(2, '0');
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const anio = d.getFullYear();
    return `${dia}-${mes}-${anio}`;
}

function _cxcFechaVista(fecha) {
    if (window.formatearFechaVistaMX) return window.formatearFechaVistaMX(fecha, { fallback: _cxcFechaCorta(fecha) });
    return _cxcFechaCorta(fecha);
}

function _cxcFechaAbonoBase(abono) {
    return abono?.fechaAbonoIso || abono?.fechaIso || abono?.fechaAbonoRaw || abono?.fechaAbono || abono?.fecha;
}

function _cxcCuentaCancelada(cuenta) {
    return String(cuenta?.estado || cuenta?.estatus || '').toLowerCase().includes('cancel');
}

// Devuelve true si la cuenta esta marcada como incobrable.
// Las cuentas incobrables se excluyen de proyecciones y cobranza automatica
// pero conservan su saldo e historial completo.
function _cxcEsIncobrable(cuenta) {
    return cuenta?.incobrable === true;
}

function _cxcTotalCreditoCuenta(cuenta, estadoCta = null) {
    const estado = estadoCta || (cuenta?.folio ? window._calcularEstadoCuenta?.(cuenta.folio) : null);
    const pagares = estado?.pagares || [];
    const totalPagares = pagares
        .filter(p => String(p.estado || '').toLowerCase() !== 'cancelado')
        .reduce((s, p) => s + Number(p.monto || 0), 0);
    const saldoMasAbonos = Number(estado?.saldoTotal || 0) + Number(estado?.totalAbonado || 0);
    return Math.max(
        totalPagares,
        saldoMasAbonos,
        Number(cuenta?.totalCredito || cuenta?.totalFinanciado || cuenta?.saldoOriginal || cuenta?.saldoActual || 0)
    );
}

function _cxcFechaVentaDate(cuenta) {
    const raw = cuenta?.fechaVenta || cuenta?.fecha || cuenta?.fechaIso || cuenta?.fechaVentaIso || '';
    let d = null;
    if (raw && window.parseFechaMXOrNull) d = window.parseFechaMXOrNull(raw);
    if (!d && raw && window.parseFechaMX) d = window.parseFechaMX(raw);
    if (!d || isNaN(d.getTime())) {
        const s = String(raw || '').trim();
        if (s.includes('T')) d = new Date(s);
        else if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(s)) {
            const p = s.split('/');
            d = new Date(Number(p[2]), Number(p[1]) - 1, Number(p[0]), 12, 0, 0);
        } else if (s) d = new Date(s);
    }
    return d && !isNaN(d.getTime()) ? d : new Date();
}

function _cxcFechaFinalCredito(cuenta, estadoCta = null) {
    const raw = cuenta?.fechaFinalPago || cuenta?.fechaFinalCredito || cuenta?.fechaFinCredito || cuenta?.fechaLiquidacionLimite || '';
    let d = null;
    if (raw && window.parseFechaMXOrNull) d = window.parseFechaMXOrNull(raw);
    if (!d && raw && window.parseFechaMX) d = window.parseFechaMX(raw);
    if ((!d || isNaN(d.getTime())) && raw) d = new Date(raw);
    if (d && !isNaN(d.getTime())) return d;

    const mesesPlan = Number(cuenta?.plan?.meses || cuenta?.plazoMeses || cuenta?.meses || 0);
    if (mesesPlan > 0) {
        const base = _cxcFechaVentaDate(cuenta);
        const fin = new Date(base.getFullYear(), base.getMonth() + mesesPlan, base.getDate(), 23, 59, 59);
        if (!isNaN(fin.getTime())) return fin;
    }

    const pagares = estadoCta?.pagares || StorageService.get("pagaresSistema", []).filter(p => p.folio === cuenta?.folio);
    const fechas = pagares
        .map(p => new Date(p.fechaVencimiento))
        .filter(f => !isNaN(f.getTime()))
        .sort((a, b) => b - a);
    return fechas[0] || null;
}

function _cxcRedondearMoratorio(monto) {
    const n = Number(monto || 0);
    if (n <= 0) return 0;
    return Math.ceil(n / 10) * 10;
}

function _cxcMoratoriosVigentes(cuenta) {
    return (cuenta?.cargosMoratorios || []).filter(m => !m.cancelado && !m.anulado);
}

function _cxcMoratoriosPendientes(cuenta) {
    return _cxcMoratoriosVigentes(cuenta)
        .filter(m => String(m.tipo || 'cargo') !== 'exencion')
        .map(m => {
            const monto = Number(m.monto || 0);
            const abonado = Number(m.montoAbonado || 0);
            return { ...m, pendiente: Math.max(0, monto - abonado) };
        })
        .filter(m => m.pendiente > 0.01);
}

function _cxcTotalMoratoriosPendientes(cuenta) {
    return _cxcMoratoriosPendientes(cuenta).reduce((s, m) => s + Number(m.pendiente || 0), 0);
}

function _cxcMesesMoratorioRegistrados(cuenta) {
    return _cxcMoratoriosVigentes(cuenta).reduce((s, m) => s + Math.max(1, Number(m.mesesCubiertos || 1)), 0);
}

function _cxcEvaluarMoratorio(cuenta, estadoCta = null) {
    if (!cuenta || _cxcCuentaCancelada(cuenta) || _cxcEsIncobrable(cuenta)) return null;
    const estado = estadoCta || (cuenta.folio ? window._calcularEstadoCuenta?.(cuenta.folio) : null);
    const saldo = Number(estado?.saldoTotal ?? cuenta.saldoActual ?? 0);
    const fechaFinal = _cxcFechaFinalCredito(cuenta, estado);
    if (!fechaFinal || isNaN(fechaFinal.getTime()) || saldo <= 0.01) {
        return { aplica: false, saldo, fechaFinal, diasVencidos: 0, mesesVencidos: 0, mesesPendientes: 0, montoSugerido: 0 };
    }

    const hoy = new Date();
    const diasVencidos = Math.floor((hoy - fechaFinal) / 86400000);
    if (diasVencidos <= 0) {
        return { aplica: false, saldo, fechaFinal, diasVencidos: 0, mesesVencidos: 0, mesesPendientes: 0, montoSugerido: 0 };
    }

    const mesesVencidos = Math.max(1, Math.ceil(diasVencidos / 30.44));
    const mesesRegistrados = _cxcMesesMoratorioRegistrados(cuenta);
    const mesesPendientes = Math.max(0, mesesVencidos - mesesRegistrados);
    const montoSugerido = _cxcRedondearMoratorio(saldo * 0.02 * mesesPendientes);
    return {
        aplica: mesesPendientes > 0 && montoSugerido > 0,
        saldo,
        fechaFinal,
        diasVencidos,
        mesesVencidos,
        mesesRegistrados,
        mesesPendientes,
        montoSugerido,
        tasaMensual: 2
    };
}

function _cxcAplicarPagoAMoratorios(cuenta, montoDisponible) {
    let restante = Number(montoDisponible || 0);
    if (!cuenta || restante <= 0.01) return restante;
    cuenta.cargosMoratorios = cuenta.cargosMoratorios || [];
    cuenta.cargosMoratorios = cuenta.cargosMoratorios.map(m => {
        if (restante <= 0.01 || m.cancelado || m.anulado || String(m.tipo || 'cargo') === 'exencion') return m;
        const pendiente = Math.max(0, Number(m.monto || 0) - Number(m.montoAbonado || 0));
        if (pendiente <= 0.01) return m;
        const aplicado = Math.min(restante, pendiente);
        restante -= aplicado;
        const nuevoAbonado = Number(m.montoAbonado || 0) + aplicado;
        return {
            ...m,
            montoAbonado: nuevoAbonado,
            estado: nuevoAbonado >= Number(m.monto || 0) - 0.01 ? "Pagado" : "Parcial"
        };
    });
    return restante;
}

function _cxcImporteContadoCuenta(cuenta) {
    const articulos = Array.isArray(cuenta?.articulos) ? cuenta.articulos : [];
    const desdeArticulos = articulos.reduce((s, a) => {
        const precio = Number(a.precioContado || a.precio || 0);
        const cantidad = Number(a.cantidad || 1);
        return s + (precio * cantidad);
    }, 0);
    if (desdeArticulos > 0) return desdeArticulos;
    if (Number(cuenta?.totalContadoOriginal || 0) > 0) return Number(cuenta.totalContadoOriginal);
    if (Number(cuenta?.totalMercancia || 0) > 0) return Number(cuenta.totalMercancia);
    return 0;
}

function _cxcTotalPagadoPolitica(folio, cuenta = null) {
    const pagares = StorageService.get("pagaresSistema", []).filter(p => p.folio === folio);
    const desdePagares = pagares.reduce((s, p) => {
        const estado = String(p.estado || '').toLowerCase();
        if (estado === 'cancelado') return s;
        if (estado === 'pagado') return s + Number(p.montoAbonado || p.monto || 0);
        if (estado === 'parcial') return s + Number(p.montoAbonado || 0);
        return s;
    }, 0);
    const desdeAbonos = (cuenta?.abonos || [])
        .filter(a => !a.cancelado && !a.canceladoPorVenta && !a.canceladoPorApartado)
        .reduce((s, a) => s + Number(a.monto || a.montoAbonado || 0), 0);
    return Math.max(desdePagares, desdeAbonos);
}

// ===================================================================
// CUPONES DE BENEFICIO POR PRONTO PAGO
// ===================================================================
// Decisión de Roberto: el "beneficio" de la política de pago anticipado ya
// NO se condona sin más -- se convierte en saldo a favor (cupón) que el
// cliente puede aplicar en OTRA compra futura (contado, crédito o
// apartado), incluso como parte de un enganche mixto (ej. enganche $1000 =
// $450 cupón + $550 efectivo). Nunca se devuelve en efectivo salvo
// autorización expresa de admin -- ESO se implementa después, aquí solo se
// deja la estructura (estado 'Cancelado' queda libre para ese flujo).
function _cxcGenerarCodigoCupon() {
    return 'CUP-' + Math.random().toString(36).slice(2, 6).toUpperCase() + Date.now().toString().slice(-4);
}

function _cxcEmitirCuponBeneficio(cuenta, folio, montoBeneficio, motivo) {
    if (!cuenta || Number(montoBeneficio || 0) <= 0.01) return null;
    const cupones = StorageService.get("cuponesCliente", []);
    const fechaVencimiento = new Date();
    fechaVencimiento.setMonth(fechaVencimiento.getMonth() + 3); // 🛡️ vigencia: 3 meses, decisión de Roberto
    const cupon = {
        id: `cupon_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        codigo: _cxcGenerarCodigoCupon(),
        clienteId: cuenta.clienteId || cuenta.cliente?.id || null,
        clienteNombre: _cxcNombreClienteVigente(cuenta),
        folioOrigen: folio,
        montoOriginal: Number(montoBeneficio),
        montoDisponible: Number(montoBeneficio),
        estado: 'Activo', // Activo | Agotado | Cancelado | Vencido
        motivoOrigen: motivo || 'Beneficio por pago anticipado',
        fechaEmision: new Date().toISOString(),
        fechaVencimiento: fechaVencimiento.toISOString(),
        historialUso: []
    };
    cupones.push(cupon);
    StorageService.set("cuponesCliente", cupones);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'EMISION_CUPON_BENEFICIO',
            modulo: 'CxC',
            entidad: 'Cupon',
            entidadId: cupon.id,
            detalle: `Cupón ${cupon.codigo} emitido a ${cupon.clienteNombre} por ${_cxcDinero(montoBeneficio)}. Origen: folio ${folio} (${cupon.motivoOrigen}). Vigente hasta ${fechaVencimiento.toLocaleDateString('es-MX')}.`,
            monto: Number(montoBeneficio),
            severidad: 'normal',
            datos: { cupon }
        });
    }
    if (typeof notificarBovedaAutorizacion === 'function') {
        notificarBovedaAutorizacion({
            tipo: 'cuponEmitido',
            titulo: '🎟️ Cupón de beneficio emitido',
            cuerpo: `${cupon.clienteNombre}: cupón ${cupon.codigo} por ${_cxcDinero(montoBeneficio)} (saldo a favor, no reembolsable en efectivo salvo autorización de admin). Vigente hasta ${fechaVencimiento.toLocaleDateString('es-MX')}. Folio origen: ${folio}.`
        }).catch(() => {});
    }
    return cupon;
}

// 💰 SALDO A FAVOR POR SOBRANTE (dic 2026, decisión de Roberto): cuando el cliente paga de MÁS en una
// liquidación por política (caso Lucero: mandó $5,200 y se liquidaba con $4,240), el abono se aplica por el
// monto de política y la diferencia queda como saldo a favor del cliente, canjeable en su próxima compra
// (contado, crédito o apartado). A diferencia del cupón de pronto pago:
//   · es DINERO RECIBIDO: entra completo a caja (el abono por el monto de política + un ingreso por el sobrante);
//   · NO vence (el dinero es del cliente) y NO pega al Estado de Resultados: ni al emitirse, ni al cancelarse, ni
//     al vencer. En el Balance es un PASIVO ("Saldos a favor de clientes (sobrantes)").
// Se registra hasta que el abono se aplica de verdad (no al capturarlo), para no dejar registros huérfanos si la
// Bóveda lo rechaza. Es idempotente: el id del cupón sale del id de la operación del abono.
function _cxcRegistrarSobranteSaldoFavor(a, cuenta, idOperacionAbono) {
    const monto = Math.round(Number(a?.montoSobrante || 0) * 100) / 100;
    if (monto <= 0.01) return null;
    const cuponId = `cupon_sobrante_${idOperacionAbono}`;
    const cupones = StorageService.get("cuponesCliente", []);
    const yaExiste = cupones.find(c => c.id === cuponId);
    if (yaExiste) return yaExiste;
    if (typeof window._ingresarCuenta !== 'function') {
        alert(`⚠️ El abono se aplicó, pero NO se pudo registrar el sobrante de ${_cxcDinero(monto)} (módulo de caja no disponible). Regístralo a mano como ingreso y como saldo a favor del cliente.`);
        return null;
    }
    const ingresoOk = window._ingresarCuenta({
        monto, cuentaId: a.cuentaId, etiqueta: a.etiquetaCuenta,
        concepto: `Saldo a favor (sobrante de abono) - ${a.clienteNombre || ''} - ${a.folioCXC}`,
        referencia: `SOBRANTE-${a.folioCXC}`, fecha: a.fechaAbonoIso,
        idOperacion: `sobrante-${idOperacionAbono}`,
        grupoConciliacion: a.grupoConciliacion || '', referenciaBancaria: a.referenciaBancaria || '',
        foliosGrupo: a.grupoConciliacion ? [a.folioCXC] : []
    });
    if (!ingresoOk) {
        alert(`⚠️ El abono se aplicó, pero NO se pudo registrar el ingreso a caja del sobrante de ${_cxcDinero(monto)}. Regístralo a mano (Movimiento Manual) y deja ese monto como saldo a favor del cliente.`);
        return null;
    }
    const lejano = new Date(); lejano.setFullYear(lejano.getFullYear() + 10);
    const cupon = {
        id: cuponId,
        codigo: _cxcGenerarCodigoCupon(),
        clienteId: cuenta?.clienteId || cuenta?.cliente?.id || null,
        clienteNombre: a.clienteNombre || _cxcNombreClienteVigente(cuenta || {}),
        folioOrigen: a.folioCXC,
        montoOriginal: monto,
        montoDisponible: monto,
        estado: 'Activo',
        esSobrante: true, // 💰 no vence y no afecta el Estado de Resultados (ver _cxcCuponVencido y finanzas-estados.js)
        idOperacionOrigen: idOperacionAbono,
        motivoOrigen: `Saldo a favor por sobrante de abono (el cliente pagó ${_cxcDinero(Number(a.montoAbonado || 0) + monto)}, la cuenta se liquidó con ${_cxcDinero(a.montoAbonado || 0)})`,
        fechaEmision: new Date().toISOString(),
        fechaVencimiento: lejano.toISOString(), // respaldo: _cxcCuponVencido ya ignora este campo para sobrantes
        historialUso: []
    };
    cupones.push(cupon);
    StorageService.set("cuponesCliente", cupones);
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'SALDO_FAVOR_SOBRANTE', modulo: 'CxC', entidad: 'Cupon', entidadId: cupon.id,
            detalle: `Sobrante de ${_cxcDinero(monto)} de ${cupon.clienteNombre} (folio ${a.folioCXC}) registrado como saldo a favor (cupón ${cupon.codigo}) e ingresado a caja.`,
            monto, severidad: 'normal', datos: { cupon }
        });
    }
    if (typeof notificarBovedaAutorizacion === 'function') {
        notificarBovedaAutorizacion({
            tipo: 'saldoFavorSobrante',
            titulo: '💰 Saldo a favor por sobrante',
            cuerpo: `${cupon.clienteNombre}: ${_cxcDinero(monto)} de más en el folio ${a.folioCXC} quedaron como saldo a favor (cupón ${cupon.codigo}, no vence).`
        }).catch(() => {});
    }
    return cupon;
}

// 🆕 Registro explícito de condonaciones por política de pago anticipado
// SIN cupón (plan de 1 mes, o ventas vigentes de antes del cambio a
// cupones). Antes esto no dejaba ningún rastro: _cxcEvaluarPoliticaPagoAnticipado
// calculaba el monto correcto y la cuenta se liquidaba, pero el ingreso
// financiero de la venta ya se había contado completo en el Estado de
// Resultados desde el día de la venta -- sin este registro, no había forma
// de restar ese ingreso nunca reconocido de verdad. Mismo patrón que
// _cxcEmitirCuponBeneficio, pero sin cupón: es dinero que simplemente nunca
// se va a cobrar, no saldo a favor.
function _cxcRegistrarCondonacionPolitica(cuenta, folio, montoCondonado, motivo, fechaIso) {
    if (!cuenta || Number(montoCondonado || 0) <= 0.01) return null;
    const condonaciones = StorageService.get("condonacionesPolitica", []);
    const registro = {
        id: `condona_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        folioOrigen: folio,
        clienteId: cuenta.clienteId || cuenta.cliente?.id || null,
        clienteNombre: _cxcNombreClienteVigente(cuenta),
        monto: Number(montoCondonado),
        motivo: motivo || 'Condonación por política de pago anticipado (sin cupón)',
        fecha: fechaIso || (window.localISO ? window.localISO(new Date()) : new Date().toISOString())
    };
    condonaciones.push(registro);
    StorageService.set("condonacionesPolitica", condonaciones);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'CONDONACION_POLITICA_PAGO',
            modulo: 'CxC',
            entidad: 'Condonacion',
            entidadId: registro.id,
            detalle: `Se condonó ${_cxcDinero(montoCondonado)} a ${registro.clienteNombre} por liquidación anticipada (${registro.motivo}). Folio ${folio}.`,
            monto: Number(montoCondonado),
            severidad: 'normal',
            datos: { registro }
        });
    }
    return registro;
}

// API de consulta/aplicación -- pensada para que el flujo de venta
// (contado/crédito/apartado) la use al capturar enganche o pago. La
// aplicación de un cupón NUNCA mueve movimientosCaja ni cuentasEfectivo/
// cuentas-bancarias -- es saldo a favor, no efectivo, así que jamás debe
// contarse como ingreso de caja real.
function _cxcCuponVencido(cupon) {
    if (cupon && cupon.esSobrante) return false; // 💰 saldo a favor por sobrante: dinero del cliente, no vence
    return !!cupon.fechaVencimiento && new Date(cupon.fechaVencimiento) < new Date();
}

// Recorre los cupones y marca 'Vencido' los que ya pasaron su fecha -- se
// llama de forma perezosa (al consultar disponibles) en vez de con un timer,
// para no depender de que la app esté abierta en el momento exacto en que
// vence.
function _cxcMarcarCuponesVencidos() {
    const cupones = StorageService.get("cuponesCliente", []);
    let cambios = false;
    cupones.forEach(c => {
        if (c.estado === 'Activo' && _cxcCuponVencido(c)) {
            c.estado = 'Vencido';
            c.fechaMarcadoVencido = new Date().toISOString();
            cambios = true;
        }
    });
    if (cambios) StorageService.set("cuponesCliente", cupones);
    return cupones;
}

window._cxcCuponesDisponiblesCliente = function(clienteId) {
    if (!clienteId) return [];
    return _cxcMarcarCuponesVencidos()
        .filter(c => String(c.clienteId) === String(clienteId) && c.estado === 'Activo' && Number(c.montoDisponible || 0) > 0.01);
};

window._cxcAplicarCupon = async function(cuponId, montoAAplicar, contexto = {}) {
    // 🛡️ Antes esto era lectura -> resta -> StorageService.set() sobre el
    // arreglo completo -- si el mismo cupón se aplicaba casi al mismo tiempo
    // desde dos dispositivos, el que guardaba al final pisaba el descuento
    // del otro (doble gasto del mismo cupón). Ahora usa transaccionRegistros,
    // que lee el dato FRESCO del servidor dentro de la transacción y
    // reintenta solo si alguien más lo tocó de por medio -- mismo mecanismo
    // que ya protege abonos/pagarés contra condiciones de carrera.
    if (typeof StorageService.transaccionRegistros !== 'function') {
        return _cxcAplicarCuponNoAtomico(cuponId, montoAAplicar, contexto);
    }

    const salida = await StorageService.transaccionRegistros(
        [{ tabla: 'cuponesCliente', clave: cuponId }],
        (frescos) => {
            const cupon = frescos[`cuponesCliente:${cuponId}`];
            if (!cupon) return { escrituras: [], resultado: { ok: false, motivo: 'Cupón no encontrado.' } };
            if (cupon.estado === 'Activo' && _cxcCuponVencido(cupon)) cupon.estado = 'Vencido';
            if (cupon.estado !== 'Activo') {
                return {
                    escrituras: [], resultado: {
                        ok: false,
                        motivo: cupon.estado === 'Vencido'
                            ? `Este cupón venció el ${new Date(cupon.fechaVencimiento).toLocaleDateString('es-MX')}.`
                            : `El cupón ya está ${cupon.estado.toLowerCase()}.`
                    }
                };
            }
            const monto = Math.min(Number(montoAAplicar || 0), Number(cupon.montoDisponible || 0));
            if (monto <= 0.01) return { escrituras: [], resultado: { ok: false, motivo: 'El cupón no tiene saldo disponible.' } };

            cupon.montoDisponible = Number((Number(cupon.montoDisponible) - monto).toFixed(2));
            cupon.historialUso = cupon.historialUso || [];
            cupon.historialUso.push({
                fecha: new Date().toISOString(),
                monto,
                folioDestino: contexto.folioDestino || null,
                tipoVentaDestino: contexto.tipoVentaDestino || null, // 'contado' | 'credito' | 'apartado'
                nota: contexto.nota || ''
            });
            if (cupon.montoDisponible <= 0.01) {
                cupon.estado = 'Agotado';
                cupon.montoDisponible = 0;
            }
            return {
                escrituras: [{ tabla: 'cuponesCliente', clave: cuponId, data: cupon }],
                resultado: { ok: true, montoAplicado: monto, cuponRestante: cupon.montoDisponible, codigo: cupon.codigo, cuponAuditoria: cupon }
            };
        }
    );

    const resultado = salida || { ok: false, motivo: 'No se pudo procesar el cupón (sin conexión con datos frescos).' };
    if (resultado.ok && window.AuditService?.log) {
        window.AuditService.log({
            accion: 'APLICACION_CUPON',
            modulo: 'Ventas',
            entidad: 'Cupon',
            entidadId: cuponId,
            detalle: `Se aplicaron ${_cxcDinero(resultado.montoAplicado)} del cupón ${resultado.codigo} a ${contexto.tipoVentaDestino || 'una venta'} folio ${contexto.folioDestino || '(pendiente)'}.`,
            monto: resultado.montoAplicado,
            severidad: 'normal',
            datos: { cupon: resultado.cuponAuditoria, contexto }
        });
    }
    return resultado;
};

// Respaldo NO atómico -- solo se usa si el build de storage2.js en el
// dispositivo todavía no trae transaccionRegistros (versión vieja en caché).
// Mismo riesgo de doble gasto que existía antes; se deja documentado a
// propósito y no como el camino normal.
function _cxcAplicarCuponNoAtomico(cuponId, montoAAplicar, contexto = {}) {
    const cupones = _cxcMarcarCuponesVencidos();
    const cupon = cupones.find(c => c.id === cuponId);
    if (!cupon) return { ok: false, motivo: 'Cupón no encontrado.' };
    if (cupon.estado !== 'Activo') return { ok: false, motivo: cupon.estado === 'Vencido' ? `Este cupón venció el ${new Date(cupon.fechaVencimiento).toLocaleDateString('es-MX')}.` : `El cupón ya está ${cupon.estado.toLowerCase()}.` };
    const monto = Math.min(Number(montoAAplicar || 0), Number(cupon.montoDisponible || 0));
    if (monto <= 0.01) return { ok: false, motivo: 'El cupón no tiene saldo disponible.' };

    cupon.montoDisponible = Number((Number(cupon.montoDisponible) - monto).toFixed(2));
    cupon.historialUso = cupon.historialUso || [];
    cupon.historialUso.push({
        fecha: new Date().toISOString(),
        monto,
        folioDestino: contexto.folioDestino || null,
        tipoVentaDestino: contexto.tipoVentaDestino || null,
        nota: contexto.nota || ''
    });
    if (cupon.montoDisponible <= 0.01) {
        cupon.estado = 'Agotado';
        cupon.montoDisponible = 0;
    }
    StorageService.set("cuponesCliente", cupones);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'APLICACION_CUPON',
            modulo: 'Ventas',
            entidad: 'Cupon',
            entidadId: cupon.id,
            detalle: `Se aplicaron ${_cxcDinero(monto)} del cupón ${cupon.codigo} (${cupon.clienteNombre}) a ${contexto.tipoVentaDestino || 'una venta'} folio ${contexto.folioDestino || '(pendiente)'}. [modo no atómico]`,
            monto,
            severidad: 'normal',
            datos: { cupon, contexto }
        });
    }
    return { ok: true, montoAplicado: monto, cuponRestante: cupon.montoDisponible, codigo: cupon.codigo };
}

function _cxcEvaluarPoliticaPagoAnticipado(folio, montoAbono = 0) {
    const cuenta = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folio);
    if (!cuenta) return null;

    const estado = typeof window._calcularEstadoCuenta === 'function' ? window._calcularEstadoCuenta(folio) : null;
    // 🛡️ estado.saldoTotal INCLUYE moratorios pendientes (ver _calcularEstadoCuenta).
    // El "Saldo Crédito" que se muestra en pantalla en Registrar Abono es SOLO
    // pagares (sin moratorios). Si aqui se usara saldoTotal tal cual, la politica
    // podria mostrar un monto mayor al saldo visible aunque el calculo de plan
    // este perfecto -- solo porque trae moratorios escondidos adentro sin avisar.
    // Por eso se resta el moratorio para dejar el mismo saldo nominal de pantalla,
    // y el moratorio se reporta aparte (campo moratoriosPendientes en el resultado).
    const moratoriosPendientesMonto = Number(estado?.saldoMoratorios || 0);
    const saldoActual = Number(estado?.saldoTotal ?? cuenta.saldoActual ?? 0) - moratoriosPendientesMonto;
    const enganche = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    const totalContado = _cxcImporteContadoCuenta(cuenta);
    const capitalContado = Math.max(0, totalContado - enganche);
    const totalPagado = _cxcTotalPagadoPolitica(folio, cuenta);
    const fechaVentaDate = _cxcFechaVentaDate(cuenta);
    const diasDesdeVenta = Math.max(0, Math.floor((new Date() - fechaVentaDate) / 86400000));
    const mesActualVenta = Math.max(1, Math.floor(diasDesdeVenta / 30.44) + 1);
    // Meses transcurridos DESPUES de que vencio el periodo de contado (30 dias).
    // El plan aplicable se busca contra esto, no contra mesActualVenta: si apenas
    // se vencieron los 30 dias de contado, el plan aplicable es el de 1 mes, no
    // el de 2 (antes se brincaba un escalon de mas y se cobraba de mas).
    const mesPostContado = Math.max(1, Math.floor(Math.max(0, diasDesdeVenta - 30) / 30.44) + 1);
    const periodicidad = cuenta.periodicidad || "semanal";

    const base = {
        cuenta,
        saldoActual,
        moratoriosPendientesMonto,
        enganche,
        totalContado,
        capitalContado,
        totalPagado,
        diasDesdeVenta,
        mesActualVenta,
        periodicidad,
        montoAbono: Number(montoAbono || 0),
        aplica: false,
        liquidaria: false,
        beneficio: 0,
        montoLiquidacion: Math.max(0, saldoActual),
        faltante: Math.max(0, saldoActual - Number(montoAbono || 0)),
        tipo: 'saldo',
        mensaje: 'Debe liquidar el saldo total vigente.'
    };

    if (saldoActual <= 0.01) return { ...base, liquidaria: true, faltante: 0, mensaje: 'La cuenta ya esta liquidada.' };

    // 🛡️ REGLA NUEVA (reemplaza por completo la escalera mes-a-mes anterior
    // -- decisión de Roberto, basada en su análisis de margen con el
    // simulador de tasas): si el cliente liquida DENTRO de su plazo pactado,
    // paga el saldo nominal completo -- SIN descuento en el monto a cobrar
    // hoy -- y recibe un cupón sobre el TOTAL FINANCIADO del plan
    // (cuenta.plan.total, con intereses). Ya no importa en que mes exacto
    // liquide dentro de su plazo. El monto en sí lo calcula
    // _cxcCalcularCuponPronto(mesesPlanOriginal, capitalContado,
    // totalFinanciado): si el plazo tiene "tasa base para cupón" definida
    // (Configuración > Regla Global de Crédito), corre la fórmula de venta
    // dos veces (tasa normal vs tasa base, mismo capital y meses) y el cupón
    // es la diferencia entre esos dos totales -- si no, cae al % fijo de
    // Configuración > Cupones de Saldo a Favor (default 3%). Si ya pasó su
    // plazo pactado, no hay cupón (ver _cxcDetectarSaltoPlazo, mecanismo
    // aparte para migrar el plazo por atraso).
    const mesesPlanOriginal = Number(cuenta?.plan?.meses || cuenta?.plazoMeses || cuenta?.meses || 0);
    const diasPlazoOriginal = mesesPlanOriginal > 0 ? mesesPlanOriginal * 30.44 : Infinity;
    const aunEnPlazo = diasDesdeVenta < diasPlazoOriginal;
    const liquidaria = base.montoAbono >= saldoActual - 0.01;
    // 🔒 Condición negociada (ver _cxcCondicionNegociadaVigente).
    const negociada = _cxcCondicionNegociadaVigente(cuenta);
    const negPrecioFijo = !!(negociada && negociada.precioFijo);
    const negSinCupon = !!(negociada && negociada.sinCupon);

    if (!aunEnPlazo) {
        return {
            ...base,
            liquidaria,
            faltante: Math.max(0, saldoActual - base.montoAbono),
            mensaje: 'Ya paso su plazo pactado; se liquida con el saldo nominal vigente, sin cupon (ver salto de plazo si aplica).'
        };
    }

    // 🛡️ EXCEPCIÓN plan de 1 mes (decisión de Roberto): el plan de 1 mes ya
    // es el escalón más corto -- no tiene sentido darle cupón encima de eso
    // (el cupón premia pagar antes de un plazo más largo al que se
    // comprometió). En vez de cupón, se le cobra el precio de CONTADO REAL
    // (capitalContado, SIN el interés del plan de 1 mes) -- un monto MENOR
    // al total nominal de ese plan.
    // 💵 Contado también en el PRIMER MES de cualquier plazo (ventas con cupones; las anteriores usan su escalera).
    const contadoPrimerMes = mesesPlanOriginal > 1 && diasDesdeVenta <= 30 && !_cxcVentaEraPreCupones(cuenta.folio);
    if ((mesesPlanOriginal === 1 || contadoPrimerMes) && !negPrecioFijo) {
        const montoContado = Math.max(0, capitalContado - totalPagado);
        const montoLiquidacion = Math.min(montoContado, saldoActual); // nunca mas caro que el saldo nominal
        const liquidariaContado = base.montoAbono >= montoLiquidacion - 0.01;
        return {
            ...base,
            aplica: montoLiquidacion < saldoActual - 0.01,
            liquidaria: liquidariaContado,
            beneficio: 0,
            montoLiquidacion,
            faltante: Math.max(0, montoLiquidacion - base.montoAbono),
            tipo: 'contado_1_mes',
            primerMes: contadoPrimerMes,
            porcentajeCupon: 0,
            mensaje: `${contadoPrimerMes ? 'Primer mes' : 'Plan de 1 mes'}: no genera cupón -- se cobra precio de contado real: ${_cxcDinero(montoLiquidacion)} (sin intereses).`
        };
    }

    // 📜 Venta anterior a cupones: rige la ESCALERA (precio del plazo en el que va), sin cupón.
    if (_cxcVentaEraPreCupones(cuenta.folio) && !negPrecioFijo) {
        const esc = _cxcPrecioEscaleraVigente(cuenta, {
            saldoActual, totalPagado, capitalContado, diasDesdeVenta, mesesPlan: mesesPlanOriginal, periodicidad, fechaVenta: fechaVentaDate
        });
        if (esc) {
            return {
                ...base,
                aplica: esc.monto < saldoActual - 0.01,
                liquidaria: base.montoAbono >= esc.monto - 0.01,
                beneficio: 0,
                montoLiquidacion: esc.monto,
                faltante: Math.max(0, esc.monto - base.montoAbono),
                tipo: 'escalera_vigente',
                porcentajeCupon: 0,
                escalera: esc,
                mensaje: esc.etapa === 'contado'
                    ? `Primer mes: se cobra el precio de contado real (${_cxcDinero(esc.monto)}); sin cupón.`
                    : `Se cobra el precio del plazo en el que va (${esc.mesesTarifa} mes(es)): ${_cxcDinero(esc.monto)}; sin cupón.`
            };
        }
    }

    const totalFinanciado = Number(cuenta?.plan?.total || 0);
    // 🎟️ Topado contra los demás plazos disponibles para este mismo capital y
    // periodicidad (ver _cxcCuponTopadoParaPlazo) -- así lo que se emite de
    // verdad nunca le da más a un plazo corto que a uno largo.
    // 🔒 El plan de 1 mes nunca da cupón; una venta negociada "sin cupón" tampoco.
    // (y una venta anterior a cupones marcada "precio fijo" tampoco: no emite cupón de todos modos)
    const beneficio = (negSinCupon || mesesPlanOriginal === 1 || (negPrecioFijo && _cxcVentaEraPreCupones(cuenta.folio)))
        ? 0
        : _cxcCuponTopadoParaPlazo(mesesPlanOriginal, capitalContado, periodicidad, totalFinanciado);
    const porcentajeCupon = totalFinanciado > 0 ? Math.round((beneficio / totalFinanciado) * 1000) / 10 : 0;

    if (negociada && beneficio <= 0.01) {
        const quita = [negSinCupon ? 'sin cupón de pronto pago' : '', negPrecioFijo ? 'sin precio menor por pago anticipado' : ''].filter(Boolean).join(' y ');
        return {
            ...base,
            aplica: false,
            liquidaria,
            beneficio: 0,
            montoLiquidacion: saldoActual,
            faltante: Math.max(0, saldoActual - base.montoAbono),
            tipo: 'negociada',
            porcentajeCupon: 0,
            negociada,
            mensaje: `Precio negociado (${quita}): se liquida con el saldo vigente ${_cxcDinero(saldoActual)}.`
        };
    }

    return {
        ...base,
        aplica: liquidaria && beneficio > 0.01,
        liquidaria,
        beneficio,
        montoLiquidacion: saldoActual,
        faltante: Math.max(0, saldoActual - base.montoAbono),
        tipo: 'pronto_pago_flat',
        porcentajeCupon,
        mensaje: `Dentro del plazo pactado: al liquidar recibe ${porcentajeCupon}% del total financiado (${_cxcDinero(totalFinanciado)}) como cupon.`
    };
}

// ===================================================================
// SALTO DE PLAZO POR ANTIGUEDAD (pieza opuesta a la politica de pago
// anticipado): un cliente que compro a "mesesPlanOriginal" meses y ya paso
// esa fecha limite sin liquidar debe recotizarse al SIGUIENTE escalon de la
// MISMA escalera (cuenta.saldosPorMes / CalculatorService), tomando el total
// de esa casilla sobre el capital ORIGINAL de la venta -- no un prestamo
// nuevo sobre el saldo restante. Nunca automatico: se detecta, se manda
// aviso push (misma tuberia de la Boveda), y Roberto confirma o rechaza
// cada caso desde saltosPlazoPendientes antes de que se toque un peso.
// Tope: nunca sube mas alla de 6 meses (arriba de eso son "otras
// herramientas" fuera de este mecanismo).
// ===================================================================
function _cxcDetectarSaltoPlazo(cuenta) {
    if (!cuenta || cuenta.estado === 'Cancelado' || cuenta.incobrable) return null;
    const estado = typeof window._calcularEstadoCuenta === 'function' ? window._calcularEstadoCuenta(cuenta.folio) : null;
    const moratoriosPendientesMonto = Number(estado?.saldoMoratorios || 0);
    const saldoActual = Number(estado?.saldoTotal ?? cuenta.saldoActual ?? 0) - moratoriosPendientesMonto;
    if (saldoActual <= 0.01) return null; // ya liquidada

    const mesesPlanOriginal = Number(cuenta?.plan?.meses || cuenta?.plazoMeses || cuenta?.meses || 0);
    if (mesesPlanOriginal <= 0 || mesesPlanOriginal >= 6) return null; // sin plan definido o ya en el tope

    const fechaVentaDate = _cxcFechaVentaDate(cuenta);
    const diasDesdeVenta = Math.max(0, Math.floor((new Date() - fechaVentaDate) / 86400000));
    const diasPlazoOriginal = mesesPlanOriginal * 30.44;
    if (diasDesdeVenta < diasPlazoOriginal) return null; // aun dentro de su plazo pactado, no dispara

    const mesesNuevo = mesesPlanOriginal + 1;
    const enganche = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    const totalContado = _cxcImporteContadoCuenta(cuenta);
    const capitalContado = Math.max(0, totalContado - enganche);
    const periodicidad = cuenta.periodicidad || "semanal";

    // Misma logica de "tabla congelada primero, en vivo solo si no es sana"
    // que ya usa _cxcEvaluarPoliticaPagoAnticipado, para no inventar un
    // segundo criterio de que escalera usar.
    const tablaCongelada = Array.isArray(cuenta?.saldosPorMes) ? cuenta.saldosPorMes.slice() : [];
    const tablaCongeladaEsSana = tablaCongelada.length > 0 && tablaCongelada
        .slice().sort((a, b) => Number(a.meses || 0) - Number(b.meses || 0))
        .every((p, i, arr) => i === 0 || Number(p.total || 0) >= Number(arr[i - 1].total || 0) - 0.01);
    const planes = tablaCongeladaEsSana
        ? tablaCongelada
        : ((typeof CalculatorService !== 'undefined' && CalculatorService.calcularCreditoConPeriodicidad)
            ? CalculatorService.calcularCreditoConPeriodicidad(capitalContado, periodicidad)
            : []);
    const planNuevo = planes.find(p => Number(p.meses || 0) === mesesNuevo);
    if (!planNuevo) return null;

    const totalActualPlan = Number(cuenta?.plan?.total || 0);
    const totalNuevo = Number(planNuevo.total || 0);
    const diferencia = totalNuevo - totalActualPlan;
    if (diferencia <= 0.01) return null; // por seguridad, jamas reduce el total

    return {
        folio: cuenta.folio,
        clienteNombre: _cxcNombreClienteVigente(cuenta),
        mesesActual: mesesPlanOriginal,
        mesesNuevo,
        totalActual: totalActualPlan,
        totalNuevo,
        diferencia,
        saldoActual,
        diasDesdeVenta
    };
}

// Recorre toda la cartera activa y encola (sin duplicar) los saltos de
// plazo nuevos que detecte, avisando por push. Se puede llamar manualmente
// desde consola (_cxcEscanearSaltosPlazoPendientes()) o desde un boton.
function _cxcEscanearSaltosPlazoPendientes() {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const pendientes = StorageService.get("saltosPlazoPendientes", []);
    let nuevos = 0;
    cuentas.forEach(cuenta => {
        const deteccion = _cxcDetectarSaltoPlazo(cuenta);
        if (!deteccion) return;
        const yaExiste = pendientes.some(p =>
            p.folio === deteccion.folio && p.mesesNuevo === deteccion.mesesNuevo && p.estado === 'Pendiente'
        );
        if (yaExiste) return;
        const registro = {
            id: `salto_${deteccion.folio}_${deteccion.mesesNuevo}_${Date.now()}`,
            ...deteccion,
            estado: 'Pendiente',
            fechaDeteccion: new Date().toISOString()
        };
        pendientes.push(registro);
        nuevos++;
        if (typeof notificarBovedaAutorizacion === 'function') {
            notificarBovedaAutorizacion({
                tipo: 'saltoPlazoPendiente',
                titulo: '📆 Cliente pasó su plazo pactado',
                cuerpo: `Folio ${deteccion.folio} (${deteccion.clienteNombre}): pasó de ${deteccion.mesesActual} a ${deteccion.mesesNuevo} meses. Total actual ${_cxcDinero(deteccion.totalActual)} → propuesto ${_cxcDinero(deteccion.totalNuevo)} (+${_cxcDinero(deteccion.diferencia)}). Requiere tu confirmación.`
            }).catch(() => {});
        }
    });
    StorageService.set("saltosPlazoPendientes", pendientes);
    return { revisadas: cuentas.length, nuevosEncontrados: nuevos };
}

// Aplica un salto de plazo ya confirmado por Roberto: sube cuenta.plan a la
// casilla nueva y agrega UN pagare extra al final por la diferencia -- los
// pagares pendientes existentes NO se tocan (decision explicita de Roberto).
window._cxcAplicarSaltoPlazo = function(idPendiente) {
    if (window.AuditService?.requireAdmin) {
        if (!window.AuditService.requireAdmin('aplicar salto de plazo CxC')) return;
    }
    const pendientes = StorageService.get("saltosPlazoPendientes", []);
    const pendiente = pendientes.find(p => p.id === idPendiente);
    if (!pendiente) return alert("No se encontro ese salto de plazo pendiente.");
    if (pendiente.estado !== 'Pendiente') return alert(`Este salto ya fue ${pendiente.estado.toLowerCase()}.`);
    const motivoObsoleto = _cxcSaltoPendienteObsoleto(pendiente);
    if (motivoObsoleto) {
        pendiente.estado = 'Obsoleto';
        pendiente.motivoObsoleto = motivoObsoleto;
        pendiente.fechaResolucion = new Date().toISOString();
        StorageService.set("saltosPlazoPendientes", pendientes);
        alert(`No se aplicó: ${motivoObsoleto}. El pendiente se cerró como obsoleto.`);
        if (typeof renderSaltosPlazoPendientes === 'function') renderSaltosPlazoPendientes();
        return;
    }

    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const cuenta = cuentas.find(c => c.folio === pendiente.folio);
    if (!cuenta) return alert("No se encontro la cuenta de ese folio.");

    if (!confirm(`Confirmas subir el folio ${pendiente.folio} (${pendiente.clienteNombre}) de ${pendiente.mesesActual} a ${pendiente.mesesNuevo} meses?\n\nTotal actual: ${_cxcDinero(pendiente.totalActual)}\nTotal nuevo: ${_cxcDinero(pendiente.totalNuevo)}\nSe agregara un pagare nuevo por: ${_cxcDinero(pendiente.diferencia)}\n\nLos pagares ya pendientes NO se modifican.`)) return;

    const planAnteriorSnapshot = cuenta.plan ? { ...cuenta.plan } : null;
    cuenta.plan = { ...(cuenta.plan || {}), meses: pendiente.mesesNuevo, total: pendiente.totalNuevo };

    const pagaresSistema = StorageService.get("pagaresSistema", []);
    const numeroExtra = pagaresSistema.filter(p => p.folio === cuenta.folio).length + 1;
    const fechaVencimientoExtra = new Date();
    fechaVencimientoExtra.setDate(fechaVencimientoExtra.getDate() + 30); // un periodo mas, igual que el resto de la escalera

    pagaresSistema.push({
        id: Date.now(),
        folio: cuenta.folio,
        numeroPagere: `${cuenta.folio}-EXT${pendiente.mesesNuevo}`,
        clienteNombre: pendiente.clienteNombre,
        clienteId: cuenta.clienteId || cuenta.cliente?.id || null,
        fechaEmision: new Date().toISOString(),
        fechaVencimiento: fechaVencimientoExtra.getTime(),
        monto: pendiente.diferencia,
        estado: "Pendiente",
        diasAtrasoActual: 0,
        origenSaltoPlazo: true
    });
    StorageService.set("pagaresSistema", pagaresSistema);

    // 🛡️ Decisión de Roberto: el salto de plazo REEMPLAZA los moratorios de
    // esa cuenta -- el interés del plazo nuevo ya cubre el atraso, así que
    // no debe quedar recargo por atraso encima. Solo se cancela la parte
    // PENDIENTE de cada moratorio vigente (lo ya cobrado se queda como
    // historial, no se revierte dinero ya recibido).
    let moratoriosCancelados = 0;
    let montoMoratoriosCancelados = 0;
    (cuenta.cargosMoratorios || []).forEach(m => {
        if (m.cancelado || m.anulado) return;
        const pendienteMoratorio = Math.max(0, Number(m.monto || 0) - Number(m.montoAbonado || 0));
        if (pendienteMoratorio <= 0.01) return;
        m.cancelado = true;
        m.fechaCancelacion = new Date().toISOString();
        m.motivoCancelacion = `Absorbido por salto de plazo a ${pendiente.mesesNuevo} meses`;
        moratoriosCancelados++;
        montoMoratoriosCancelados += pendienteMoratorio;
    });

    // 🛡️ CORREGIDO: sumaba pendiente.diferencia (el pagaré nuevo) pero nunca
    // restaba montoMoratoriosCancelados -- los moratorios pendientes que este
    // mismo flujo acaba de cancelar arriba. cuenta.saldoActual SÍ incluye
    // moratorios pendientes en su definición real (ver
    // _cxcRecalcularCuentaPorAbonos: saldoPagares + saldoMoratorios), así que
    // sin esto, saldoActual quedaba sobreestimado por el monto exacto de los
    // moratorios recién cancelados -- desalineado de lo que _calcularEstadoCuenta
    // (la fuente real que se muestra en Mis Cuentas) mostraría para el mismo folio.
    cuenta.saldoActual = Math.max(0, Number(cuenta.saldoActual || 0) + pendiente.diferencia - montoMoratoriosCancelados);
    StorageService.set("cuentasPorCobrar", cuentas);

    pendiente.estado = 'Aplicado';
    pendiente.fechaResolucion = new Date().toISOString();
    StorageService.set("saltosPlazoPendientes", pendientes);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'SALTO_PLAZO_CXC',
            modulo: 'CxC',
            entidad: 'Cuenta',
            entidadId: cuenta.folio,
            detalle: `Salto de plazo de ${pendiente.mesesActual} a ${pendiente.mesesNuevo} meses. Diferencia agregada como pagare: ${_cxcDinero(pendiente.diferencia)}.${moratoriosCancelados > 0 ? ` Se cancelaron ${moratoriosCancelados} moratorio(s) pendiente(s) por ${_cxcDinero(montoMoratoriosCancelados)} (absorbidos por el nuevo plazo).` : ''}`,
            monto: pendiente.diferencia,
            severidad: 'riesgo',
            datos: { planAnterior: planAnteriorSnapshot, planNuevo: cuenta.plan, pendiente, moratoriosCancelados, montoMoratoriosCancelados }
        });
    }

    alert(`Listo. Folio ${cuenta.folio} ahora a ${pendiente.mesesNuevo} meses. Se agrego un pagare por ${_cxcDinero(pendiente.diferencia)}.${moratoriosCancelados > 0 ? `\n\nSe cancelaron ${moratoriosCancelados} moratorio(s) pendiente(s) por ${_cxcDinero(montoMoratoriosCancelados)} (absorbidos por el nuevo plazo).` : ''}`);
    if (typeof renderSaltosPlazoPendientes === 'function' && document.getElementById('contenidoReporte')?.innerText.includes('Saltos de plazo pendientes')) renderSaltosPlazoPendientes();
    else if (typeof _cxcRefrescarVistaArcActiva === 'function') _cxcRefrescarVistaArcActiva();
};

window._cxcRechazarSaltoPlazo = function(idPendiente, motivo = '') {
    const pendientes = StorageService.get("saltosPlazoPendientes", []);
    const pendiente = pendientes.find(p => p.id === idPendiente);
    if (!pendiente) return alert("No se encontro ese salto de plazo pendiente.");
    pendiente.estado = 'Rechazado';
    pendiente.fechaResolucion = new Date().toISOString();
    pendiente.motivoRechazo = motivo || '';
    StorageService.set("saltosPlazoPendientes", pendientes);
    alert(`Salto de plazo del folio ${pendiente.folio} marcado como rechazado.`);
    if (typeof renderSaltosPlazoPendientes === 'function' && document.getElementById('contenidoReporte')?.innerText.includes('Saltos de plazo pendientes')) renderSaltosPlazoPendientes();
};

// Un abono de abonosPendientes solo está "en autorización" mientras su estado
// siga siendo Pendiente. Los Aprobados ya viven en cuenta.abonos y los
// Rechazados nunca se aplicaron: ambos se quedan en la tabla como historial.
function _cxcAbonoEnAutorizacion(a) {
    if (typeof window._esSolicitudBovedaPendiente === 'function') return window._esSolicitudBovedaPendiente(a);
    const e = String(a?.estado ?? a?.status ?? a?.estatus ?? '').trim().toLowerCase();
    return !e || ['pendiente','pending','en boveda','en_boveda','en cuarentena','en_cuarentena','provisional','activo','activa','en espera','espera'].includes(e);
}
window._cxcAbonoBovedaPendiente = window._cxcAbonoBovedaPendiente || _cxcAbonoEnAutorizacion;

// Un salto pendiente deja de tener sentido si la cuenta ya se liquidó/canceló
// (o ya está en el plazo propuesto) después de detectarse. Se detecta aquí y
// se cierra como 'Obsoleto' sin tocar ningún peso.
function _cxcSaltoPendienteObsoleto(p) {
    const cuenta = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === p.folio);
    if (!cuenta) return 'La cuenta ya no existe';
    if (cuenta.estado === 'Cancelado' || cuenta.incobrable) return 'La cuenta fue cancelada o marcada incobrable';
    const estado = typeof window._calcularEstadoCuenta === 'function' ? window._calcularEstadoCuenta(cuenta.folio) : null;
    const moratorios = Number(estado?.saldoMoratorios || 0);
    const saldo = Number(estado?.saldoTotal ?? cuenta.saldoActual ?? 0) - moratorios;
    if (cuenta.estado === 'Saldado' || saldo <= 0.01) return 'La cuenta ya fue liquidada';
    if (Number(cuenta?.plan?.meses || 0) >= Number(p.mesesNuevo || 0)) return 'La cuenta ya está en el plazo propuesto';
    return null;
}
function _cxcLimpiarSaltosObsoletos() {
    const todos = StorageService.get("saltosPlazoPendientes", []);
    let cambios = 0;
    todos.forEach(p => {
        if (p.estado !== 'Pendiente') return;
        const motivo = _cxcSaltoPendienteObsoleto(p);
        if (!motivo) return;
        p.estado = 'Obsoleto';
        p.motivoObsoleto = motivo;
        p.fechaResolucion = new Date().toISOString();
        cambios++;
    });
    if (cambios) StorageService.set("saltosPlazoPendientes", todos);
    return cambios;
}
window._cxcLimpiarSaltosObsoletos = _cxcLimpiarSaltosObsoletos;

function renderSaltosPlazoPendientes() {
    _cxcLimpiarSaltosObsoletos();
    const pendientes = StorageService.get("saltosPlazoPendientes", []).filter(p => p.estado === 'Pendiente');
    const cont = document.getElementById('contenidoReporte') || document.getElementById('reportes');
    if (!cont) return;
    cont.innerHTML = `
        <div style="padding:20px;max-width:900px;margin:0 auto;">
            <button onclick="navA('arc-v3'); renderARC_v3();" style="margin-bottom:12px;padding:8px 16px;border-radius:8px;border:1px solid #cbd5e1;background:white;cursor:pointer;font-size:12px;">⬅️ Volver</button>
            <h2 style="margin:0 0 16px;">📆 Saltos de plazo pendientes</h2>
            <button onclick="_cxcEscanearSaltosPlazoPendientes(); renderSaltosPlazoPendientes();" style="margin-bottom:16px;padding:8px 16px;border-radius:8px;border:1px solid #cbd5e1;background:white;cursor:pointer;">🔍 Buscar nuevos</button>
            ${pendientes.length === 0 ? '<p style="color:#64748b;">No hay saltos de plazo pendientes de revisión.</p>' : pendientes.map(p => `
                <div style="background:white;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:12px;">
                    <div style="font-weight:bold;margin-bottom:6px;cursor:pointer;color:#1d4ed8;" onclick="_cxcVerHistorialVentaSalto('${p.folio}')">Folio ${p.folio} — ${p.clienteNombre} <span style="font-size:11px;font-weight:normal;">(ver historial de venta)</span></div>
                    <div style="font-size:13px;color:#64748b;margin-bottom:10px;">De ${p.mesesActual} a ${p.mesesNuevo} meses · Total actual ${_cxcDinero(p.totalActual)} → propuesto ${_cxcDinero(p.totalNuevo)} (+${_cxcDinero(p.diferencia)})</div>
                    <button onclick="_cxcAplicarSaltoPlazo('${p.id}')" style="padding:8px 14px;border-radius:8px;border:none;background:#166534;color:white;font-weight:bold;cursor:pointer;margin-right:8px;">✅ Confirmar</button>
                    <button onclick="_cxcRechazarSaltoPlazo('${p.id}')" style="padding:8px 14px;border-radius:8px;border:1px solid #cbd5e1;background:white;cursor:pointer;">✖️ Rechazar</button>
                </div>
            `).join('')}
        </div>`;
}
window.renderSaltosPlazoPendientes = renderSaltosPlazoPendientes;
window._cxcEscanearSaltosPlazoPendientes = _cxcEscanearSaltosPlazoPendientes;

// 🔍 Historial de venta al hacer clic en el nombre del cliente -- para
// tomar mejor decisión de migración (salto de plazo): qué compró, cuánto
// fue la venta original, y cuánto lleva abonado hasta hoy.
window._cxcVerHistorialVentaSalto = function(folio) {
    const cuenta = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folio);
    if (!cuenta) return alert("No se encontró la cuenta de ese folio.");

    const articulos = Array.isArray(cuenta.articulos) ? cuenta.articulos : [];
    const articulosHTML = articulos.length
        ? articulos.map(a => `<tr><td style="padding:6px 4px;font-size:12px;">${a.nombre || a.productoNombre || 'Producto'}</td><td style="padding:6px 4px;font-size:12px;text-align:center;">x${Number(a.cantidad || 1)}</td><td style="padding:6px 4px;font-size:12px;text-align:right;font-weight:bold;">${_cxcDinero(Number(a.precioContado || a.precio || 0))}</td></tr>`).join('')
        : '<tr><td colspan="3" style="padding:8px 4px;font-size:12px;color:#94a3b8;">Sin artículos registrados.</td></tr>';

    const totalAbonado = (cuenta.abonos || []).filter(a => !a.cancelado && !a.canceladoPorVenta && !a.canceladoPorApartado).reduce((s, a) => s + Number(a.monto || a.montoAbonado || 0), 0);
    const enganche = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    const fechaVenta = _cxcFechaVentaDate(cuenta);

    document.getElementById('modalHistorialVentaSalto')?.remove();
    const modal = document.createElement('div');
    modal.id = 'modalHistorialVentaSalto';
    modal.style = 'position:fixed;inset:0;background:rgba(15,23,42,0.6);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
    modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
    modal.innerHTML = `
        <div style="background:white;border-radius:14px;max-width:480px;width:100%;max-height:85vh;overflow-y:auto;">
            <div style="background:#0f172a;color:white;padding:16px 20px;border-radius:14px 14px 0 0;display:flex;justify-content:space-between;align-items:start;">
                <div>
                    <div style="font-size:15px;font-weight:900;">${_cxcNombreClienteVigente(cuenta)}</div>
                    <div style="font-size:11px;opacity:.85;">${folio} · Comprado el ${fechaVenta.toLocaleDateString('es-MX')}</div>
                </div>
                <button onclick="document.getElementById('modalHistorialVentaSalto').remove()" style="background:rgba(255,255,255,0.2);border:none;color:white;width:26px;height:26px;border-radius:50%;cursor:pointer;">✕</button>
            </div>
            <div style="padding:18px 20px;">
                <div style="font-size:10px;color:#64748b;font-weight:bold;margin-bottom:6px;">ARTÍCULOS COMPRADOS</div>
                <table style="width:100%;border-collapse:collapse;margin-bottom:14px;">${articulosHTML}</table>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                    <div style="background:#f8fafc;padding:10px;border-radius:8px;"><div style="font-size:10px;color:#64748b;font-weight:bold;">ENGANCHE</div><div style="font-size:14px;font-weight:900;">${_cxcDinero(enganche)}</div></div>
                    <div style="background:#f8fafc;padding:10px;border-radius:8px;"><div style="font-size:10px;color:#64748b;font-weight:bold;">TOTAL ABONADO</div><div style="font-size:14px;font-weight:900;">${_cxcDinero(totalAbonado)}</div></div>
                    <div style="background:#f8fafc;padding:10px;border-radius:8px;grid-column:1/-1;"><div style="font-size:10px;color:#64748b;font-weight:bold;">PLAN ORIGINAL</div><div style="font-size:14px;font-weight:900;">${cuenta.plan?.meses || '-'} meses · ${_cxcDinero(cuenta.plan?.total || 0)}</div></div>
                </div>
            </div>
        </div>`;
    document.body.appendChild(modal);
};

// 🚦 "Mi cartera del día" -- lista de cuentas activas ordenada por urgencia
// (menos días primero), semaforizada. Para que el vendedor la revise al
// empezar su turno en vez de depender de que le llegue un aviso.
function renderCarteraDelDia() {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const filas = cuentas
        .map(c => _cxcEstadoPlazoCuenta(c))
        .filter(e => e && e.aunEnPlazo)
        .sort((a, b) => a.diasRestantes - b.diasRestantes);

    const coloresPorSemaforo = { rojo: '#dc2626', amarillo: '#d97706', verde: '#166534' };
    const fondosPorSemaforo = { rojo: '#fef2f2', amarillo: '#fffbeb', verde: '#f0fdf4' };

    const cont = document.getElementById('mi-cartera-dia-contenido') || document.getElementById('mi-cartera-dia');
    if (!cont) return;
    cont.innerHTML = `
        <div style="padding:20px;max-width:900px;margin:0 auto;">
            <button onclick="navA('tienda'); mostrarProductos();" style="margin-bottom:12px;padding:8px 16px;border-radius:8px;border:1px solid #cbd5e1;background:white;cursor:pointer;font-size:12px;">⬅️ Volver</button>
            <h2 style="margin:0 0 4px;">🚦 Mi cartera del día</h2>
            <p style="font-size:13px;color:#64748b;margin:0 0 16px;">Cuentas activas ordenadas por urgencia -- 🔴 3 días o menos, 🟡 7 días o menos, 🟢 más tiempo. Solo se listan las que aún están dentro de su plazo pactado (elegibles para cupón).</p>
            ${filas.length === 0 ? '<p style="color:#64748b;">No hay cuentas activas dentro de su plazo en este momento.</p>' : filas.map(f => `
                <div style="background:${fondosPorSemaforo[f.semaforo]};border:1px solid ${coloresPorSemaforo[f.semaforo]}33;border-left:4px solid ${coloresPorSemaforo[f.semaforo]};border-radius:10px;padding:14px;margin-bottom:10px;">
                    <div style="display:flex;justify-content:space-between;align-items:start;">
                        <div>
                            <div style="font-weight:bold;cursor:pointer;" onclick="_cxcVerHistorialVentaSalto('${f.folio}')">${f.semaforo === 'rojo' ? '🔴' : f.semaforo === 'amarillo' ? '🟡' : '🟢'} Folio ${f.folio} — ${f.clienteNombre}</div>
                            <div style="font-size:12px;color:#64748b;margin-top:3px;">Plan ${f.mesesPlan} meses · Saldo ${_cxcDinero(f.saldoActual)}${f.mesesNuevoSiBrinca ? ` · Si no liquida, brinca a ${f.mesesNuevoSiBrinca} meses` : ''}</div>
                        </div>
                        <div style="text-align:right;">
                            <div style="font-weight:900;color:${coloresPorSemaforo[f.semaforo]};">${f.diasRestantes} dia(s)</div>
                            ${f.esPlan1Mes ? `<div style="font-size:10.5px;color:#166534;">💵 contado, sin cupón</div>` : ((f.negociada && !(f.cuponSiLiquidaHoy > 0.01)) ? `<div style="font-size:10.5px;color:#9a3412;">🔒 precio negociado, sin cupón</div>` : f.ventaEsNueva ? `<div style="font-size:11px;color:#7e22ce;">🎟️ ${_cxcDinero(f.cuponSiLiquidaHoy)}</div>` : `<div style="font-size:10.5px;color:#94a3b8;">venta vigente, sin cupón</div>`)}
                        </div>
                    </div>
                </div>
            `).join('')}
        </div>`;
}
window.renderCarteraDelDia = renderCarteraDelDia;

// 📋 Cupones Activos -- todos los cupones vigentes de toda la cartera, sin
// necesidad de conocer al cliente/folio de antemano. Buscable por nombre.
function renderCuponesActivos() {
    const cupones = (typeof _cxcMarcarCuponesVencidos === 'function' ? _cxcMarcarCuponesVencidos() : StorageService.get('cuponesCliente', []))
        .filter(c => c.estado === 'Activo' && Number(c.montoDisponible || 0) > 0.01)
        .sort((a, b) => new Date(a.fechaVencimiento) - new Date(b.fechaVencimiento));

    const cont = document.getElementById('cupones-activos-contenido') || document.getElementById('cupones-activos');
    if (!cont) return;
    cont.innerHTML = `
        <div style="padding:20px;max-width:700px;margin:0 auto;">
            <button onclick="navA('tienda'); mostrarProductos();" style="margin-bottom:12px;padding:8px 16px;border-radius:8px;border:1px solid #cbd5e1;background:white;cursor:pointer;font-size:12px;">⬅️ Volver</button>
            <h2 style="margin:0 0 4px;">📋 Cupones Activos</h2>
            <p style="font-size:13px;color:#64748b;margin:0 0 14px;">${cupones.length} cupón(es) vigente(s) sin canjear.</p>
            <input type="text" id="buscarCuponInput" placeholder="Buscar por nombre de cliente..." oninput="_cxcFiltrarCuponesActivos()" style="width:100%;padding:10px;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:14px;font-size:14px;box-sizing:border-box;">
            <div id="listaCuponesActivos">${_cxcRenderListaCupones(cupones)}</div>
        </div>`;
    window._cxcTodosCuponesActivos = cupones;
}

function _cxcRenderListaCupones(cupones) {
    if (!cupones.length) return '<p style="color:#64748b;">No hay cupones activos.</p>';
    return cupones.map(c => `
        <div style="background:#faf5ff;border:1px solid #e9d5ff;border-radius:10px;padding:14px;margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;align-items:start;">
                <div>
                    <div style="font-weight:bold;">${c.clienteNombre}</div>
                    <div style="font-size:12px;color:#64748b;margin-top:2px;">${c.codigo} · Folio origen ${c.folioOrigen}</div>
                </div>
                <div style="text-align:right;">
                    <div style="font-weight:900;color:#7e22ce;">${_cxcDinero(c.montoDisponible)}</div>
                    <div style="font-size:11px;color:#94a3b8;">vence ${new Date(c.fechaVencimiento).toLocaleDateString('es-MX')}</div>
                </div>
            </div>
        </div>`).join('');
}

window._cxcFiltrarCuponesActivos = function() {
    const q = (document.getElementById('buscarCuponInput')?.value || '').toLowerCase().trim();
    const filtrados = (window._cxcTodosCuponesActivos || []).filter(c => (c.clienteNombre || '').toLowerCase().includes(q));
    const cont = document.getElementById('listaCuponesActivos');
    if (cont) cont.innerHTML = _cxcRenderListaCupones(filtrados);
};
window.renderCuponesActivos = renderCuponesActivos;

function _cxcResumenPoliticaPagoAnticipado(politica, esDirecto = false) {
    if (!politica) {
        return {
            titulo: "Politica de pago anticipado",
            detalle: "No se pudo evaluar la politica para esta cuenta.",
            nota: ""
        };
    }

    const modoTxt = esDirecto
        ? "Aplica tambien en Abono Directo: si el monto captura una liquidacion por politica, se ingresara a caja el monto correcto de politica."
        : "Aplica tambien al enviar a Boveda: Auditoria autorizara el monto correcto de politica, no solo el saldo visible.";
    const beneficioTxt = politica.beneficio > 0.01
        ? ` Beneficio para el cliente: ${_cxcDinero(politica.beneficio)}.`
        : "";
    // Los moratorios son un mecanismo APARTE (plazo total pactado vs hoy, ya
    // correcto). El monto de politica de aqui es solo pagares/financiamiento;
    // si hay moratorios pendientes se avisan por separado para que no parezca
    // que la politica "invento" un cargo extra sin explicacion.
    const moratorioTxt = politica.moratoriosPendientesMonto > 0.01
        ? ` Ademas tiene ${_cxcDinero(politica.moratoriosPendientesMonto)} de moratorios pendientes (se cobran aparte, no estan incluidos en este monto). Total real a liquidar: ${_cxcDinero(politica.montoLiquidacion + politica.moratoriosPendientesMonto)}.`
        : "";

    if (politica.tipo === "pronto_pago_flat") {
        return {
            titulo: `Politica de pago anticipado: liquidacion dentro de plazo`,
            detalle: `Aun dentro de su plazo pactado. Se cobra el saldo nominal completo: ${_cxcDinero(politica.montoLiquidacion)}.${beneficioTxt}${politica.beneficio > 0.01 ? ` (${politica.porcentajeCupon}% del total financiado, como cupon.)` : ''}${moratorioTxt}`,
            nota: modoTxt
        };
    }

    if (politica.tipo === "escalera_vigente") {
        const e = politica.escalera || {};
        const fVence = e.vigenteHasta ? new Date(e.vigenteHasta).toLocaleDateString('es-MX') : '';
        const que = e.etapa === 'contado' ? 'precio de contado real (primer mes)' : `precio del plazo en el que va (${e.mesesTarifa} mes(es))`;
        const sig = (e.siguienteMonto != null && e.siguienteMonto > politica.montoLiquidacion + 0.01) ? ` Despues sube a ${_cxcDinero(e.siguienteMonto)} (plazo de ${e.siguienteMeses} meses).` : '';
        const aviso = e.origen === 'actual' ? ' ATENCION: la cuenta no tiene escalera propia guardada; monto estimado con tarifas actuales, verificalo.' : '';
        return {
            titulo: `Politica de pago anticipado: ${e.etapa === 'contado' ? 'precio de contado' : 'precio del plazo vigente'} (venta anterior a cupones)`,
            detalle: politica.aplica
                ? `Se cobra el ${que}: ${_cxcDinero(politica.montoLiquidacion)} (saldo nominal ${_cxcDinero(politica.saldoActual)}). Sin cupon. Rige hasta el ${fVence}.${sig}${aviso}${moratorioTxt}`
                : `Ya esta en el precio de su plazo: se liquida con el saldo vigente ${_cxcDinero(politica.saldoActual)}. Sin cupon.${moratorioTxt}`,
            nota: modoTxt
        };
    }

    if (politica.tipo === "contado_1_mes") {
        return {
            titulo: `Politica de pago anticipado: precio de contado (${_cxcEtqContado(politica).toLowerCase()})`,
            detalle: `${_cxcEtqContado(politica)} -- no genera cupon. Se cobra el precio de contado real, sin el interes del plan: ${_cxcDinero(politica.montoLiquidacion)}.${moratorioTxt}`,
            nota: modoTxt
        };
    }

    return {
        titulo: "Politica de pago anticipado: saldo vigente",
        detalle: `No hay descuento anticipado disponible para esta cuenta. Para liquidar debe cubrir el saldo vigente: ${_cxcDinero(politica.saldoActual)}.${moratorioTxt}`,
        nota: modoTxt
    };
}

// ==========================================
// 1. MOTOR CENTRAL DE SALDOS
// ==========================================
window._calcularEstadoCuenta = function(folio) {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const pagares = StorageService.get("pagaresSistema", []);
    const cuenta = cuentas.find(c => c.folio === folio);
    
    if (!cuenta) return null;
    if (_cxcCuentaCancelada(cuenta)) {
        const totalAbonadoCancelado = (cuenta.abonos || []).reduce((sum, a) => sum + (a.monto || 0), 0);
        return {
            cuenta,
            pagares: [],
            pagaresPendientes: [],
            pagaresVencidos: [],
            saldoTotal: 0,
            montoVencido: 0,
            diasMaxAtraso: 0,
            estadoGeneral: "Cancelado",
            promesaVigente: false,
            totalAbonado: totalAbonadoCancelado
        };
    }

    const hoy = new Date();
    const pagaresDelFolio = pagares.filter(p => p.folio === folio).sort((a, b) => new Date(a.fechaVencimiento) - new Date(b.fechaVencimiento));
    
    let saldoTotal = 0;
    let pagaresPendientes = [];
    let pagaresVencidos = [];
    let montoVencido = 0;
    let diasMaxAtraso = 0;

    pagaresDelFolio.forEach(p => {
        if (p.estado === "Pendiente" || p.estado === "Parcial") {
            pagaresPendientes.push(p);
            const restante = (p.estado === "Parcial") ? Math.max(0, (p.monto || 0) - (p.montoAbonado || 0)) : (p.monto || 0);
            saldoTotal += restante;

            const fechaVenc = new Date(p.fechaVencimiento);
            if (fechaVenc < hoy) {
                pagaresVencidos.push(p);
                montoVencido += restante;
                const atraso = Math.floor((hoy - fechaVenc) / (1000 * 60 * 60 * 24));
                if (atraso > diasMaxAtraso) diasMaxAtraso = atraso;
            }
        }
    });

    const abonos = (cuenta.abonos || []).filter(a => !a.cancelado && !a.canceladoPorVenta && !a.canceladoPorApartado);
    const totalAbonado = abonos.reduce((sum, a) => sum + (a.monto || 0), 0);
    const moratoriosPendientes = _cxcMoratoriosPendientes(cuenta);
    const saldoMoratorios = moratoriosPendientes.reduce((sum, m) => sum + Number(m.pendiente || 0), 0);
    if (saldoMoratorios > 0.01) saldoTotal += saldoMoratorios;

    let estadoGeneral = "Activo";
    let promesaVigente = false;

    if (cuenta.estado === "Saldado" || saldoTotal <= 0.01) {
        estadoGeneral = "Saldado";
        saldoTotal = 0;
    } else {
        // Clasificación delegada a CobranzaRiskService (días desde el último abono +
        // promesa vigente) — el mismo motor que ya usan Cash Flow y ARC v3. Reemplaza
        // el conteo de pagarés vencidos por fecha, que sobre-clasificaba como "Crítico"
        // a clientes de ritmo irregular (se atrasan en pagarés puntuales concretos
        // aunque su cobranza real, medida por último abono, esté al corriente).
        const analisis = typeof window.CobranzaRiskService?.analizarCuenta === 'function'
            ? window.CobranzaRiskService.analizarCuenta(cuenta, { hoy, pagaresSistema: pagares, saldoPreferente: saldoTotal })
            : null;

        if (analisis) {
            promesaVigente = !!analisis.promesa?.vigente;
            if (promesaVigente) estadoGeneral = "Promesa";
            else if (analisis.key === 'bajo') estadoGeneral = "Al corriente";
            else if (analisis.key === 'riesgo') estadoGeneral = "Atrasado";
            else estadoGeneral = "Crítico"; // agrupa 'alto' (61-120d) y 'alerta' (121+d)
        } else {
            // Respaldo si el servicio no está cargado en la página: conserva la lógica
            // anterior (conteo de pagarés vencidos) para que el reporte no truene.
            if (cuenta.promesaPago && cuenta.promesaPago.fecha) {
                const fechaPromObj = new Date(cuenta.promesaPago.fecha + "T23:59:59");
                if (fechaPromObj >= hoy) promesaVigente = true;
            }
            if (promesaVigente) estadoGeneral = "Promesa";
            else if (pagaresVencidos.length === 0) estadoGeneral = "Al corriente";
            else if (pagaresVencidos.length <= 2) estadoGeneral = "Atrasado";
            else estadoGeneral = "Crítico";
        }
    }

    return { cuenta, pagares: pagaresDelFolio, pagaresPendientes, pagaresVencidos, saldoTotal, montoVencido, diasMaxAtraso, estadoGeneral, promesaVigente, totalAbonado, moratoriosPendientes, saldoMoratorios };
};

// ==========================================
// 2. RENDERIZADO DE TABLA (CON PESTAÑAS)
// ==========================================
window._pestanaCobranzaActiva = 'todas';

function renderCuentasXCobrar(filtroCliente = "") {
    const contenedor = document.getElementById("tablaCuentasXCobrar");
    if (!contenedor) return;
    if (!['todas', 'al_corriente', 'morosos', 'promesas'].includes(window._pestanaCobranzaActiva)) {
        window._pestanaCobranzaActiva = 'todas';
    }

    filtroCliente = (filtroCliente || document.getElementById("filtroClienteCobranza")?.value || "").trim().toLowerCase();
    
    // Las incobrables no estorban en la lista normal de cobranza, pero SÍ aparecen cuando se busca
    // un cliente/folio: así se les puede registrar un abono (al aplicarse, la cuenta sale de incobrable).
    const cuentas = StorageService.get("cuentasPorCobrar", []).filter(c => !_cxcCuentaCancelada(c) && (!!filtroCliente || !_cxcEsIncobrable(c)));

    if (cuentas.length === 0) {
        contenedor.innerHTML = `<div style="background:#f0fdf4; padding:40px; text-align:center; border-radius:10px;"><p style="font-size:18px; color:#27ae60; font-weight:bold;">✅ ¡No hay cuentas registradas!</p></div>`;
        return;
    }
    let htmlTabs = `
    <div style="display: flex; gap: 10px; margin-bottom: 20px; overflow-x: auto; padding-bottom: 5px;">
        ${['todas', 'al_corriente', 'morosos', 'promesas'].map(p => {
            const labels = {todas:'🏠 Todas', al_corriente:'✅ Al Corriente', morosos:'🔴 Morosos', promesas:'📝 Promesas'};
            const bg = window._pestanaCobranzaActiva === p ? '#1e40af' : '#f3f4f6';
            const col = window._pestanaCobranzaActiva === p ? 'white' : '#4b5563';
            return `<button onclick="cambiarPestanaCobranza('${p}')" style="flex:1; min-width:120px; padding:12px; border-radius:8px; font-weight:bold; cursor:pointer; border:none; background:${bg}; color:${col};">${labels[p]}</button>`;
        }).join('')}
    </div>`;

    let htmlTabla = `<div style="overflow-x:auto;"><table class="tabla-admin">
        <thead><tr><th>Cliente</th><th>Producto(s)</th><th>Fecha Venta</th><th>Total Venta</th><th>Saldo Actual</th><th>Pagarés</th><th>Estatus</th><th>Acciones</th></tr></thead>
        <tbody>`;

    let cuentasMostradas = 0;

    cuentas.forEach(c => {
        const estadoCta = window._calcularEstadoCuenta(c.folio);
        if(!estadoCta) return;
        if (estadoCta.estadoGeneral === "Saldado") return;

        const esIncob = _cxcEsIncobrable(c);
        let mostrar = false;
        switch (window._pestanaCobranzaActiva) {
            case 'todas': mostrar = estadoCta.estadoGeneral !== "Saldado"; break;
            case 'al_corriente': mostrar = estadoCta.estadoGeneral === "Al corriente"; break;
            case 'morosos': mostrar = (estadoCta.estadoGeneral === "Atrasado" || estadoCta.estadoGeneral === "Crítico"); break;
            case 'promesas': mostrar = estadoCta.estadoGeneral === "Promesa"; break;
        }

        if (esIncob) mostrar = true; // solo llega aquí si hay búsqueda por cliente/folio
        if (!mostrar) return;
        const filtroEstado = document.getElementById("filtroEstadoCobranza")?.value || "";
        if (filtroEstado && (esIncob || estadoCta.estadoGeneral !== filtroEstado)) return;
        const nombreCliente = _cxcNombreClienteVigente(c);
        const stringBusqueda = `${nombreCliente} ${c.folio || ''}`.toLowerCase();
        if (filtroCliente && !stringBusqueda.includes(filtroCliente)) return;

        cuentasMostradas++;
        const textoPromesa = estadoCta.promesaVigente ? `<br><span style="color:#d97706; font-size:11px; font-weight:bold;">📝 Promesa: ${_cxcFechaVista(c.promesaPago.fecha)}</span>` : '';
        const moratorio = _cxcEvaluarMoratorio(c, estadoCta);
        const textoMoratorio = estadoCta.saldoMoratorios > 0.01
            ? `<br><small style="color:#7f1d1d; font-weight:800;">Moratorios pendientes: ${_cxcDinero(estadoCta.saldoMoratorios)}</small>`
            : (moratorio?.aplica ? `<br><small style="color:#b45309; font-weight:800;">Moratorio sugerido: ${_cxcDinero(moratorio.montoSugerido)}</small>` : '');

        htmlTabla += `<tr>
            <td><strong>${nombreCliente}${window.CxcNotas ? window.CxcNotas.badgeHtml(c.folio) : ''}</strong>${esIncob ? ' <span title="Al aplicarle un abono vuelve a cobranza normal" style="display:inline-block;padding:2px 8px;border-radius:999px;background:#fee2e2;color:#991b1b;font-size:11px;font-weight:800;">⛔ INCOBRABLE</span>' : ''}<br><small style="color:#94a3b8;">${c.folio}</small></td>
            <td style="max-width:220px;">${window.resumenProductosVenta(c.articulos)}</td>
            <td>${c.fechaVenta ? _cxcFechaVista(c.fechaVenta) : '-'}</td>
            <td>${_cxcDinero(c.totalContadoOriginal ?? 0)}</td>
            <td style="font-weight:bold; color:${estadoCta.saldoTotal > 0 ? '#dc2626' : '#9ca3af'};">${_cxcDinero(estadoCta.saldoTotal)}${textoMoratorio}</td>
            <td>${estadoCta.pagaresPendientes.length} pendiente(s)${textoPromesa}</td>
            <td>${c.metodo === "apartado" ? "📦 Apartado" : "💳 Crédito"}</td>
            <td>
                <div style="display:flex; gap:5px; flex-wrap:wrap;">
                    <button onclick="abrirModalAbonoAvanzado('${c.folio}')" style="padding:6px 9px; background:#27ae60; color:white; border:none; border-radius:4px; cursor:pointer; font-size:12px; font-weight:700;" title="Registrar abono">💰 Abonar</button>
                    <button onclick="CxcNotas.abrirModal('${_cxcEscHTML(c.folio)}', '${String(nombreCliente).replace(/'/g, "\\'")}')" style="padding:6px 9px; background:#eab308; color:#422006; border:none; border-radius:4px; cursor:pointer; font-size:12px; font-weight:700;" title="Observación y notas de cobranza">🗒️ Notas</button>
                </div>
            </td>
        </tr>`;
    });

    contenedor.innerHTML = htmlTabs + (cuentasMostradas === 0 ? `<p style="text-align:center; padding:20px;">Sin resultados.</p>` : htmlTabla + `</tbody></table></div>`);
}

// ===== 📱 ABONO DIRECTO EN CELULAR =====
// Celular = pantalla angosta (<= 600px). Tablet y escritorio NO entran aquí y se ven igual que siempre.
function _cxcEsCelular() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 600px)').matches);
}

// Acceso grande en la pantalla de inicio: solo celular (por CSS) y solo administrador (aquí).
function actualizarAccesoAbonoMovil() {
    const el = document.getElementById('accesoAbonoMovil');
    if (!el) return;
    const admin = (typeof _esAdmin === 'function' && _esAdmin()) || (typeof esAdmin === 'function' && esAdmin());
    el.classList.toggle('visible', !!admin);
    // Contador de pendientes en el botón de la Bóveda
    const badge = document.getElementById('bovedaBadgeMovil');
    if (badge && admin && typeof window.contarPendientesBoveda === 'function') {
        let n = 0;
        try { n = window.contarPendientesBoveda(); } catch (e) {}
        badge.textContent = n > 0 ? `${n} pendiente${n === 1 ? '' : 's'}` : 'Todo al día';
        badge.classList.toggle('hay', n > 0);
    }
}
window.actualizarAccesoAbonoMovil = actualizarAccesoAbonoMovil;

// Si se gira el teléfono o cambia el ancho, vuelve a dibujar la lista en el formato correcto.
if (window.matchMedia) {
    const _mqCelularAbono = window.matchMedia('(max-width: 600px)');
    const _alCambiarAncho = () => {
        const v = document.getElementById('abonosdirectos');
        if (v && !v.classList.contains('oculto') && typeof renderAbonosDirectos === 'function') renderAbonosDirectos();
    };
    if (_mqCelularAbono.addEventListener) _mqCelularAbono.addEventListener('change', _alCambiarAncho);
}

function _cxcAbonosDirectosCelularHTML(filas, filtroCliente) {
    const esAdminAct = (typeof _esAdmin === 'function' && _esAdmin());
    if (!window._abonoDirectoLimite) window._abonoDirectoLimite = 20;
    const limite = filtroCliente ? filas.length : window._abonoDirectoLimite;
    const visibles = filas.slice(0, limite);

    if (!filas.length) {
        return `<div class="abn-vacio">${filtroCliente ? 'No encontré ese cliente o folio.' : 'No hay cuentas con saldo.'}<br><small>Prueba con otra parte del nombre o con el folio.</small></div>`;
    }

    const tarjetas = visibles.map(({ cuenta, estado }) => {
        const folio = _cxcEscHTML(cuenta.folio);
        const esIncob = _cxcEsIncobrable(cuenta);
        const moratorio = _cxcEvaluarMoratorio(cuenta, estado);
        const verde = !esIncob && estado.estadoGeneral === 'Al corriente';
        const chipEstado = `<span class="abn-chip ${verde ? 'ok' : 'mal'}">${esIncob ? '⛔ Incobrable' : _cxcEscHTML(estado.estadoGeneral)}</span>`;
        const chipPagares = `<span class="abn-chip">${estado.pagaresPendientes.length} pagaré(s)</span>`;
        const chipMora = estado.saldoMoratorios > 0.01
            ? `<span class="abn-chip mora">Moratorios ${_cxcDinero(estado.saldoMoratorios)}</span>`
            : (moratorio?.aplica ? `<span class="abn-chip aviso">Moratorio sugerido ${_cxcDinero(moratorio.montoSugerido)}</span>` : '');
        const secundarios = esIncob ? '' : `
            <div class="abn-sec">
                ${moratorio?.aplica ? `<button type="button" class="abn-btn-sec mora" onclick="abrirModalMoratorio('${folio}')">Moratorio</button>
                <button type="button" class="abn-btn-sec" onclick="exentarMoratorio('${folio}')">Exentar</button>` : ''}
                <button type="button" class="abn-btn-sec prom" onclick="abrirModalPromesaPago('${folio}')">📝 Promesa</button>
                <button type="button" class="abn-btn-sec wa" onclick="enviarRecordatorioWhatsApp('${folio}')">💬 WhatsApp</button>
            </div>`;
        return `
        <div class="abn-card${esIncob ? ' incob' : ''}">
            <div class="abn-card-top">
                <div class="abn-card-id">
                    <div class="abn-nombre">${_cxcEscHTML(_cxcNombreClienteVigente(cuenta))}</div>
                    <div class="abn-folio">${folio}</div>
                </div>
                <div class="abn-saldo-grande">${_cxcDinero(estado.saldoTotal)}<small>saldo</small></div>
            </div>
            <div class="abn-chips">${chipEstado}${chipPagares}${chipMora}</div>
            <button type="button" class="abn-btn-principal" onclick="abrirModalAbonoAvanzado('${folio}', { modo: ${esAdminAct ? "'directo'" : "'pendiente'"} })">${esAdminAct ? '💵 Aplicar abono' : '💵 Registrar abono'}</button>
            ${secundarios}
        </div>`;
    }).join('');

    const faltan = filas.length - visibles.length;
    const verMas = faltan > 0
        ? `<button type="button" class="abn-ver-mas" onclick="window._abonoDirectoLimite += 20; renderAbonosDirectos();">Mostrar más (${faltan} restantes)</button>`
        : '';
    const resumen = filtroCliente
        ? `${filas.length} resultado(s)`
        : `${filas.length} cuenta(s) con saldo · escribe arriba para buscar`;
    return `<div class="abn-resumen-lista">${resumen}</div>${tarjetas}${verMas}`;
}

function renderAbonosDirectos(filtroCliente = "") {
    const contenedor = document.getElementById("tablaAbonosDirectos");
    if (!contenedor) return;

    filtroCliente = (filtroCliente || document.getElementById("filtroClienteAbonoDirecto")?.value || "").trim().toLowerCase();
    // Igual que en cobranza: las incobrables salen al buscar un cliente/folio para poder abonarles.
    const cuentas = StorageService.get("cuentasPorCobrar", []).filter(c => !_cxcCuentaCancelada(c) && (!!filtroCliente || !_cxcEsIncobrable(c)));
    const filas = cuentas
        .map(cuenta => ({ cuenta, estado: window._calcularEstadoCuenta(cuenta.folio) }))
        .filter(x => x.estado && x.estado.saldoTotal > 0.01)
        .filter(x => {
            const texto = `${_cxcNombreClienteVigente(x.cuenta)} ${x.cuenta.folio || ''}`.toLowerCase();
            return !filtroCliente || texto.includes(filtroCliente);
        })
        .sort((a, b) => _cxcNombreClienteVigente(a.cuenta).localeCompare(_cxcNombreClienteVigente(b.cuenta), 'es'));

    // 📱 En celular se muestra como tarjetas grandes (una por cuenta). Tablet y escritorio siguen con la tabla.
    if (_cxcEsCelular()) {
        contenedor.innerHTML = _cxcAbonosDirectosCelularHTML(filas, filtroCliente);
        return;
    }

    contenedor.innerHTML = `
        ${filas.length === 0 ? `<div style="background:#f8fafc; border:1px solid #e2e8f0; padding:28px; border-radius:10px; text-align:center; color:#64748b; margin-bottom:16px;">Sin cuentas con saldo para abono directo.${filtroCliente ? '' : '<br><small>Las cuentas incobrables aparecen al buscar por cliente o folio.</small>'}</div>` : `
        <div style="overflow-x:auto; background:white; border:1px solid #e5e7eb; border-radius:10px; margin-bottom:18px;">
            <table class="tabla-admin" style="margin:0;">
                <thead>
                    <tr>
                        <th>Cliente / Folio</th>
                        <th>Saldo</th>
                        <th>Pagares</th>
                        <th>Estado</th>
                        <th style="text-align:right;">Acciones</th>
                    </tr>
                </thead>
                <tbody>
                    ${filas.map(({ cuenta, estado }) => {
                        const esIncob = _cxcEsIncobrable(cuenta);
                        const moratorio = _cxcEvaluarMoratorio(cuenta, estado);
                        const avisoMoratorio = estado.saldoMoratorios > 0.01
                            ? `<br><small style="display:inline-block; margin-top:4px; color:#7f1d1d; font-weight:800;">Moratorios pendientes: ${_cxcDinero(estado.saldoMoratorios)}</small>`
                            : (moratorio?.aplica ? `<br><small style="display:inline-block; margin-top:4px; color:#b45309; font-weight:800;">Moratorio sugerido: ${_cxcDinero(moratorio.montoSugerido)}</small>` : '');
                        const accionesMoratorio = moratorio?.aplica ? `
                                    <button onclick="abrirModalMoratorio('${_cxcEscHTML(cuenta.folio)}')" style="padding:9px 13px; border:none; border-radius:7px; background:#7f1d1d; color:white; font-weight:bold; cursor:pointer;">Moratorio</button>
                                    <button onclick="exentarMoratorio('${_cxcEscHTML(cuenta.folio)}')" style="padding:9px 13px; border:none; border-radius:7px; background:#64748b; color:white; font-weight:bold; cursor:pointer;">Exentar</button>` : '';
                        return `
                        <tr>
                            <td><strong>${_cxcEscHTML(_cxcNombreClienteVigente(cuenta))}</strong>${esIncob ? ' <span title="Al aplicarle un abono vuelve a cobranza normal" style="display:inline-block;padding:2px 8px;border-radius:999px;background:#fee2e2;color:#991b1b;font-size:11px;font-weight:800;">⛔ INCOBRABLE</span>' : ''}<br><small style="color:#64748b;">${_cxcEscHTML(cuenta.folio)}</small></td>
                            <td style="font-weight:800; color:#dc2626;">${_cxcDinero(estado.saldoTotal)}${avisoMoratorio}</td>
                            <td>${estado.pagaresPendientes.length} pendiente(s)</td>
                            <td><span style="display:inline-block; padding:4px 9px; border-radius:999px; background:${esIncob ? '#fee2e2' : (estado.estadoGeneral === 'Al corriente' ? '#dcfce7' : '#fee2e2')}; color:${esIncob ? '#991b1b' : (estado.estadoGeneral === 'Al corriente' ? '#166534' : '#991b1b')}; font-weight:bold; font-size:12px;">${esIncob ? 'Incobrable' : _cxcEscHTML(estado.estadoGeneral)}</span></td>
                            <td style="text-align:right;">
                                <div style="display:flex; justify-content:flex-end; gap:6px; flex-wrap:wrap;">
                                    ${esIncob ? '' : accionesMoratorio}
                                    ${esIncob ? '' : `<button onclick="abrirModalPromesaPago('${_cxcEscHTML(cuenta.folio)}')" style="padding:9px 13px; border:none; border-radius:7px; background:#f59e0b; color:white; font-weight:bold; cursor:pointer;" title="Registrar promesa de pago">📝 Promesa</button>
                                    <button onclick="enviarRecordatorioWhatsApp('${_cxcEscHTML(cuenta.folio)}')" style="padding:9px 13px; border:none; border-radius:7px; background:#25D366; color:white; font-weight:bold; cursor:pointer;" title="Enviar recordatorio por WhatsApp">💬 WhatsApp</button>`}
                                    <button onclick="abrirModalAbonoAvanzado('${_cxcEscHTML(cuenta.folio)}', { modo: (typeof _esAdmin === 'function' && _esAdmin()) ? 'directo' : 'pendiente' })" style="padding:9px 13px; border:none; border-radius:7px; background:#0f766e; color:white; font-weight:bold; cursor:pointer;">${(typeof _esAdmin === 'function' && _esAdmin()) ? 'Aplicar' : 'Registrar'}</button>
                                </div>
                            </td>
                        </tr>
                    `;
                    }).join('')}
                </tbody>
            </table>
        </div>`}
        <div style="margin-top:18px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
                <h3 style="margin:0; color:#991b1b; font-size:18px;">Cuentas incobrables</h3>
                <button onclick="renderAbonosDirectos()" style="padding:8px 12px; border:none; border-radius:7px; background:#e2e8f0; color:#334155; font-weight:bold; cursor:pointer;">Actualizar lista</button>
            </div>
            <div id="tablaIncobrables"></div>
        </div>`;
    renderCuentasIncobrables();
}

function abrirModalMoratorio(folio) {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const cuenta = cuentas.find(c => c.folio === folio);
    if (!cuenta) return alert("Cuenta no encontrada.");
    const estado = window._calcularEstadoCuenta(folio);
    const moratorio = _cxcEvaluarMoratorio(cuenta, estado);
    if (!moratorio?.aplica) return alert("Esta cuenta no tiene moratorio pendiente de aplicar.");

    document.querySelector('[data-modal="moratorio-manual"]')?.remove();
    const html = `
        <div data-modal="moratorio-manual" style="position:fixed; inset:0; background:rgba(15,23,42,0.72); z-index:7000; display:flex; align-items:center; justify-content:center; padding:18px;">
            <div style="background:white; width:100%; max-width:460px; border-radius:12px; overflow:hidden; box-shadow:0 24px 60px rgba(15,23,42,0.35);">
                <div style="padding:18px 22px; border-bottom:1px solid #e5e7eb; display:flex; justify-content:space-between; align-items:center;">
                    <h3 style="margin:0; color:#7f1d1d;">Aplicar moratorio</h3>
                    <button onclick="document.querySelector('[data-modal=&quot;moratorio-manual&quot;]')?.remove()" style="border:none; background:white; color:#64748b; font-size:22px; cursor:pointer;">x</button>
                </div>
                <div style="padding:22px;">
                    <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:14px;">
                        <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px;">
                            <small style="color:#64748b; font-weight:800;">Saldo base</small>
                            <div style="font-size:20px; font-weight:900; color:#0f172a;">${_cxcDinero(moratorio.saldo)}</div>
                        </div>
                        <div style="background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:10px;">
                            <small style="color:#991b1b; font-weight:800;">Sugerido</small>
                            <div style="font-size:20px; font-weight:900; color:#7f1d1d;">${_cxcDinero(moratorio.montoSugerido)}</div>
                        </div>
                    </div>
                    <div style="font-size:13px; color:#334155; line-height:1.45; margin-bottom:16px;">
                        Fecha final: <b>${_cxcFechaVista(moratorio.fechaFinal)}</b><br>
                        Vencimiento: <b>${moratorio.diasVencidos}</b> dia(s), <b>${moratorio.mesesPendientes}</b> mes(es) pendiente(s).<br>
                        Regla: <b>2% mensual sobre saldo</b>, redondeado a multiplos de 10.
                    </div>
                    <label style="display:block; font-size:12px; color:#475569; font-weight:800; margin-bottom:5px;">Monto a cargar</label>
                    <input id="moratorioMontoInput" type="number" min="0" step="10" value="${moratorio.montoSugerido}" style="width:100%; box-sizing:border-box; padding:12px; border:2px solid #dc2626; border-radius:8px; font-size:18px; font-weight:800; margin-bottom:12px;">
                    <label style="display:block; font-size:12px; color:#475569; font-weight:800; margin-bottom:5px;">Nota obligatoria</label>
                    <textarea id="moratorioNotaInput" rows="3" placeholder="Ej. Se aplica moratorio por vencimiento final del credito." style="width:100%; box-sizing:border-box; padding:10px; border:1px solid #cbd5e1; border-radius:8px; resize:vertical; margin-bottom:18px;"></textarea>
                    <div style="display:flex; gap:10px;">
                        <button onclick="aplicarMoratorioManual('${_cxcEscHTML(folio)}')" style="flex:2; padding:12px; border:none; border-radius:8px; background:#7f1d1d; color:white; font-weight:900; cursor:pointer;">Aplicar cargo</button>
                        <button onclick="document.querySelector('[data-modal=&quot;moratorio-manual&quot;]')?.remove()" style="flex:1; padding:12px; border:none; border-radius:8px; background:#e2e8f0; color:#334155; font-weight:800; cursor:pointer;">Cancelar</button>
                    </div>
                </div>
            </div>
        </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

function aplicarMoratorioManual(folio) {
    const monto = Number(document.getElementById("moratorioMontoInput")?.value || 0);
    const nota = String(document.getElementById("moratorioNotaInput")?.value || '').trim();
    if (monto <= 0) return alert("Ingresa un monto de moratorio mayor a cero.");
    if (!nota) return alert("La nota es obligatoria para aplicar un moratorio.");

    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const idx = cuentas.findIndex(c => c.folio === folio);
    if (idx === -1) return alert("Cuenta no encontrada.");
    const estado = window._calcularEstadoCuenta(folio);
    const moratorio = _cxcEvaluarMoratorio(cuentas[idx], estado);
    if (!moratorio?.aplica) return alert("Esta cuenta ya no tiene moratorio pendiente de aplicar.");

    cuentas[idx].cargosMoratorios = cuentas[idx].cargosMoratorios || [];
    cuentas[idx].cargosMoratorios.push({
        id: `MOR-${Date.now()}`,
        tipo: "cargo",
        estado: "Pendiente",
        fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
        monto,
        montoAbonado: 0,
        tasaMensual: 2,
        saldoBase: moratorio.saldo,
        fechaFinalCredito: window.localISO ? window.localISO(moratorio.fechaFinal) : moratorio.fechaFinal.toISOString(),
        diasVencidos: moratorio.diasVencidos,
        mesesCubiertos: moratorio.mesesPendientes,
        nota
    });
    StorageService.set("cuentasPorCobrar", cuentas);

    const actualizadas = StorageService.get("cuentasPorCobrar", []);
    const idxAct = actualizadas.findIndex(c => c.folio === folio);
    if (idxAct !== -1) {
        const estadoAct = window._calcularEstadoCuenta(folio);
        actualizadas[idxAct].saldoActual = Number(estadoAct?.saldoTotal || actualizadas[idxAct].saldoActual || 0);
        StorageService.set("cuentasPorCobrar", actualizadas);
    }

    document.querySelector('[data-modal="moratorio-manual"]')?.remove();
    if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
    if (typeof renderAbonosDirectos === 'function') renderAbonosDirectos();
    if (typeof renderCuentasIncobrables === 'function') renderCuentasIncobrables();
    alert("Moratorio aplicado al saldo de la cuenta.");
}

function exentarMoratorio(folio) {
    const nota = prompt("Motivo de exencion del moratorio:");
    if (nota === null) return;
    if (!String(nota).trim()) return alert("La nota es obligatoria para exentar un moratorio.");

    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const idx = cuentas.findIndex(c => c.folio === folio);
    if (idx === -1) return alert("Cuenta no encontrada.");
    const estado = window._calcularEstadoCuenta(folio);
    const moratorio = _cxcEvaluarMoratorio(cuentas[idx], estado);
    if (!moratorio?.aplica) return alert("Esta cuenta no tiene moratorio pendiente de exentar.");

    cuentas[idx].cargosMoratorios = cuentas[idx].cargosMoratorios || [];
    cuentas[idx].cargosMoratorios.push({
        id: `MOR-EX-${Date.now()}`,
        tipo: "exencion",
        estado: "Exentado",
        fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
        monto: 0,
        montoAbonado: 0,
        tasaMensual: 2,
        saldoBase: moratorio.saldo,
        fechaFinalCredito: window.localISO ? window.localISO(moratorio.fechaFinal) : moratorio.fechaFinal.toISOString(),
        diasVencidos: moratorio.diasVencidos,
        mesesCubiertos: moratorio.mesesPendientes,
        nota: String(nota).trim()
    });
    StorageService.set("cuentasPorCobrar", cuentas);

    if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
    if (typeof renderAbonosDirectos === 'function') renderAbonosDirectos();
    if (typeof renderCuentasIncobrables === 'function') renderCuentasIncobrables();
    alert("Moratorio exentado para el periodo pendiente.");
}

function renderVisorCreditosCobranza() {
    const contenedor = document.getElementById("tablaVisorCreditos");
    if (!contenedor) return;

    const filtroTexto = (document.getElementById("filtroVisorCreditos")?.value || "").trim().toLowerCase();
    const filtroEstado = document.getElementById("filtroEstadoVisorCreditos")?.value || "";
    const cuentas = StorageService.get("cuentasPorCobrar", [])
        .filter(c => !_cxcCuentaCancelada(c))
        .map(cuenta => ({ cuenta, estado: window._calcularEstadoCuenta(cuenta.folio) }))
        .filter(x => x.estado)
        .filter(x => {
            const texto = `${_cxcNombreClienteVigente(x.cuenta)} ${x.cuenta.folio || ''}`.toLowerCase();
            return !filtroTexto || texto.includes(filtroTexto);
        })
        .filter(x => !filtroEstado || x.estado.estadoGeneral === filtroEstado)
        .sort((a, b) => {
            const saldoDiff = Number(b.estado.saldoTotal || 0) - Number(a.estado.saldoTotal || 0);
            if (Math.abs(saldoDiff) > 0.01) return saldoDiff;
            return _cxcNombreClienteVigente(a.cuenta).localeCompare(_cxcNombreClienteVigente(b.cuenta), 'es');
        });

    const totalSaldo = cuentas.reduce((s, x) => s + Number(x.estado.saldoTotal || 0), 0);
    const totalVencido = cuentas.reduce((s, x) => s + Number(x.estado.montoVencido || 0), 0);
    const saldadas = cuentas.filter(x => x.estado.estadoGeneral === 'Saldado').length;
    const activas = cuentas.length - saldadas;

    const badge = (estado) => {
        const map = {
            'Saldado': ['#dcfce7', '#166534'],
            'Al corriente': ['#dbeafe', '#1e40af'],
            'Promesa': ['#fef3c7', '#92400e'],
            'Atrasado': ['#ffedd5', '#c2410c'],
            'Crítico': ['#fee2e2', '#991b1b']
        };
        const [bg, color] = map[estado] || ['#f1f5f9', '#475569'];
        return `<span style="display:inline-block;padding:4px 9px;border-radius:999px;background:${bg};color:${color};font-weight:800;font-size:12px;">${_cxcEscHTML(estado)}</span>`;
    };

    contenedor.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:16px;">
            <div style="background:#eff6ff;border-left:5px solid #1e40af;padding:15px;border-radius:10px;"><small style="font-weight:800;color:#1e3a8a;">CUENTAS ACTIVAS</small><br><strong style="font-size:22px;color:#1e40af;">${activas}</strong></div>
            <div style="background:#f0fdf4;border-left:5px solid #16a34a;padding:15px;border-radius:10px;"><small style="font-weight:800;color:#166534;">SALDADAS</small><br><strong style="font-size:22px;color:#15803d;">${saldadas}</strong></div>
            <div style="background:#fff1f2;border-left:5px solid #e11d48;padding:15px;border-radius:10px;"><small style="font-weight:800;color:#9f1239;">SALDO ACTUAL</small><br><strong style="font-size:22px;color:#be123c;">${_cxcDinero(totalSaldo)}</strong></div>
            <div style="background:#fffbeb;border-left:5px solid #f59e0b;padding:15px;border-radius:10px;"><small style="font-weight:800;color:#92400e;">VENCIDO</small><br><strong style="font-size:22px;color:#b45309;">${_cxcDinero(totalVencido)}</strong></div>
        </div>
        <div style="overflow:auto;max-height:68vh;background:white;border:1px solid #e5e7eb;border-radius:10px;">
            <table class="tabla-admin" style="margin:0;width:100%;">
                <thead style="position:sticky;top:0;background:#f8fafc;z-index:1;">
                    <tr>
                        <th>Cliente / Folio</th>
                        <th>Fecha venta</th>
                        <th>Total credito</th>
                        <th>Abonado</th>
                        <th>Saldo</th>
                        <th>Vencido</th>
                        <th>Pagares</th>
                        <th>Estado</th>
                    </tr>
                </thead>
                <tbody>
                    ${cuentas.map(({ cuenta, estado }) => {
                        const totalCredito = _cxcTotalCreditoCuenta(cuenta, estado);
                        return `
                            <tr>
                                <td><strong>${_cxcEscHTML(_cxcNombreClienteVigente(cuenta))}</strong><br><small style="color:#64748b;">${_cxcEscHTML(cuenta.folio || '-')}</small></td>
                                <td>${cuenta.fechaVenta ? _cxcFechaVista(cuenta.fechaVenta) : '-'}</td>
                                <td style="font-weight:800;">${_cxcDinero(totalCredito)}</td>
                                <td style="font-weight:800;color:#15803d;">${_cxcDinero(estado.totalAbonado)}</td>
                                <td style="font-weight:900;color:${estado.saldoTotal > 0 ? '#be123c' : '#64748b'};">${_cxcDinero(estado.saldoTotal)}</td>
                                <td style="font-weight:800;color:${estado.montoVencido > 0 ? '#c2410c' : '#64748b'};">${_cxcDinero(estado.montoVencido)}</td>
                                <td>${estado.pagaresPendientes.length} pend. / ${estado.pagares.length} total</td>
                                <td>${badge(estado.estadoGeneral)}</td>
                            </tr>`;
                    }).join('') || '<tr><td colspan="8" style="padding:24px;text-align:center;color:#94a3b8;">Sin créditos con estos filtros.</td></tr>'}
                </tbody>
            </table>
        </div>`;
}

window.cambiarPestanaCobranza = function(pestana) {
    window._pestanaCobranzaActiva = pestana;
    renderCuentasXCobrar();
};

// ===================================================================
// 🧭 GUÍA DE ABONO (pago anticipado + salto de plazo)
// ===================================================================
// El vendedor veía el monto de liquidación solo hasta que tecleaba el
// saldo completo, y en ventas anteriores a cupones el modal decía solo
// "no genera cupón" sin mencionar el precio escalonado que sí aplica.
// Esta guía muestra, ANTES de capturar el monto y mientras lo captura,
// lo mismo que muestra el visor de la app de cobranza (cobranza/index.html,
// bloqueVisor): plazo, "liquidar hoy", incremento de plazo.
// No contiene reglas nuevas: todo sale de _cxcEvaluarPoliticaPagoAnticipado
// y de _cxcProyectarSaltoPlazo (espejo de proyectarSaltoPlazo de cobranza/motor.js).
function _cxcMesesTxt(n) {
    n = Number(n) || 0;
    return `${n} mes${n === 1 ? '' : 'es'}`;
}

// Escalera de la cuenta: tabla congelada si es sana, si no tarifas actuales
// (mismo criterio que _cxcDetectarSaltoPlazo / cobranza escaleraPlanes).
function _cxcEscaleraPlanesCuenta(cuenta) {
    const enganche = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    const capitalContado = Math.max(0, _cxcImporteContadoCuenta(cuenta) - enganche);
    const periodicidad = cuenta.periodicidad || 'semanal';
    const congelada = Array.isArray(cuenta?.saldosPorMes) ? cuenta.saldosPorMes.slice() : [];
    const sana = congelada.length > 0 && congelada.slice()
        .sort((a, b) => Number(a.meses || 0) - Number(b.meses || 0))
        .every((p, i, arr) => i === 0 || Number(p.total || 0) >= Number(arr[i - 1].total || 0) - 0.01);
    const planes = sana ? congelada
        : ((typeof CalculatorService !== 'undefined' && CalculatorService.calcularCreditoConPeriodicidad)
            ? CalculatorService.calcularCreditoConPeriodicidad(capitalContado, periodicidad) : []);
    return planes.slice().sort((a, b) => Number(a.meses || 0) - Number(b.meses || 0));
}

// Salto de plazo "proyectado": calcula el escalón siguiente aunque el plazo
// todavía no venza (para avisar), y marca yaPaso cuando de verdad ya pasó.
// Espejo de proyectarSaltoPlazo() en cobranza/motor.js para que ambas pantallas
// muestren exactamente el mismo cargo.
function _cxcProyectarSaltoPlazo(cuenta) {
    if (!cuenta || cuenta.estado === 'Cancelado' || cuenta.incobrable) return null;
    const estado = typeof window._calcularEstadoCuenta === 'function' ? window._calcularEstadoCuenta(cuenta.folio) : null;
    const saldoActual = Number(estado?.saldoTotal ?? cuenta.saldoActual ?? 0) - Number(estado?.saldoMoratorios || 0);
    if (saldoActual <= 0.01) return null;
    const meses = Number(cuenta?.plan?.meses || cuenta?.plazoMeses || cuenta?.meses || 0);
    if (meses <= 0 || meses >= 6) return null;

    const fechaVenta = _cxcFechaVentaDate(cuenta);
    const diasDesdeVenta = Math.max(0, Math.floor((new Date() - fechaVenta) / 86400000));
    const yaPaso = diasDesdeVenta >= meses * 30.44;
    const mesesNuevo = meses + 1;
    const planNuevo = _cxcEscaleraPlanesCuenta(cuenta).find(p => Number(p.meses || 0) === mesesNuevo);
    if (!planNuevo) return null;

    // En cuentas migradas plan.total no existe: el total que debe el cliente es el de la venta migrada
    // (totalContadoOriginal menos enganche), igual que la app de cobranza. plan.totalTeorico ya no se usa.
    const totalSistema = Number(cuenta?.plan?.total || 0);
    const totalMigrado = Math.max(0, Number(cuenta?.totalContadoOriginal || 0) - Number(cuenta?.engancheRecibido ?? cuenta?.enganche ?? 0));
    const totalActual = totalSistema || totalMigrado;
    const totalNuevo = Number(planNuevo.total || 0);
    const diferencia = totalNuevo - totalActual;
    if (totalNuevo - totalSistema <= 0.01 || diferencia <= 0.01) return null;

    return {
        folio: cuenta.folio, mesesActual: meses, mesesNuevo, totalActual, totalNuevo, diferencia,
        estimadoDesdeTeorico: !totalSistema, saldoActual, nuevoSaldoEstimado: saldoActual + diferencia,
        diasDesdeVenta, yaPaso,
        fechaLimite: new Date(fechaVenta.getTime() + Math.round(meses * 30.44) * 86400000)
    };
}

// Todo lo que la guía necesita saber de una cuenta, en un solo lugar.
function _cxcGuiaAbonoModelo(folio, monto = 0) {
    const cuenta = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folio);
    if (!cuenta) return null;
    const politica = _cxcEvaluarPoliticaPagoAnticipado(folio, monto);
    if (!politica) return null;
    const meses = Number(cuenta?.plan?.meses || cuenta?.plazoMeses || cuenta?.meses || 0);
    const fechaVenta = _cxcFechaVentaDate(cuenta);
    const diasDesdeVenta = Math.max(0, Math.floor((new Date() - fechaVenta) / 86400000));
    const diasRestantes = meses > 0 ? Math.ceil(meses * 30.44 - diasDesdeVenta) : null;
    const estadoPlazo = _cxcEstadoPlazoCuenta(cuenta);
    const enAut = StorageService.get("abonosPendientes", [])
        .filter(a => (a.folioCXC || a.folioApartado) === folio && _cxcAbonoEnAutorizacion(a));
    const saltoEnCola = StorageService.get("saltosPlazoPendientes", [])
        .find(p => p.folio === folio && p.estado === 'Pendiente') || null;
    return {
        cuenta, politica, meses, fechaVenta, diasRestantes,
        semaforo: estadoPlazo?.semaforo || 'gris',
        fechaLimite: meses > 0 ? new Date(fechaVenta.getTime() + Math.round(meses * 30.44) * 86400000) : null,
        cuponDisponible: politica.tipo === 'pronto_pago_flat' && politica.beneficio > 0.01 && _cxcFolioEsConsecutivoNuevo(cuenta.folio),
        salto: _cxcProyectarSaltoPlazo(cuenta),
        saltoEnCola,
        enAutorizacion: { n: enAut.length, monto: enAut.reduce((s, a) => s + Number(a.montoAbonado || a.monto || 0), 0) }
    };
}

// Bloque fijo (antes de capturar el monto): plazo, liquidar hoy, incremento de plazo.
function _cxcGuiaAbonoVisorHTML(folio) {
    const G = _cxcGuiaAbonoModelo(folio, 0);
    if (!G) return '';
    const P = G.politica;
    const d = _cxcDinero;
    const col = { verde: '#166534', amarillo: '#d97706', rojo: '#dc2626', gris: '#64748b' };
    const fondo = { verde: '#f0fdf4', amarillo: '#fffbeb', rojo: '#fef2f2', gris: '#f8fafc' };
    const tarjeta = (tono, titulo, grande, cuerpo, boton = '') => `
        <div style="background:${fondo[tono]};border:1px solid ${col[tono]}33;border-left:4px solid ${col[tono]};border-radius:8px;padding:11px 14px;margin-bottom:10px;">
            <div style="font-size:11px;font-weight:800;color:${col[tono]};text-transform:uppercase;letter-spacing:.03em;">${titulo}</div>
            ${grande ? `<div style="font-size:20px;font-weight:900;color:${col[tono]};margin-top:2px;">${grande}</div>` : ''}
            <div style="font-size:12.5px;color:#374151;margin-top:4px;line-height:1.45;">${cuerpo}</div>
            ${boton}
        </div>`;
    const partes = [];
    const morTxt = P.moratoriosPendientesMonto > 0.01
        ? `<br>Los moratorios (${d(P.moratoriosPendientesMonto)}) se cobran aparte.` : '';

    // 1) Plazo pactado
    if (G.meses > 0 && G.diasRestantes !== null && P.saldoActual > 0.01) {
        const aun = G.diasRestantes > 0;
        partes.push(tarjeta(G.semaforo, `⏱️ Plazo pactado · ${_cxcMesesTxt(G.meses)}`,
            aun ? `${G.diasRestantes} días restantes` : `Venció hace ${Math.abs(G.diasRestantes)} días`,
            `Fecha límite: <b>${_cxcFechaVista(G.fechaLimite)}</b> (venta del ${_cxcFechaVista(G.fechaVenta)}).`));
    }

    // 2) Liquidar hoy
    if (P.saldoActual > 0.01) {
        const usar = `<button type="button" onclick="_cxcUsarMontoLiquidacion('${folio}', ${Number(P.montoLiquidacion).toFixed(2)})"
            style="margin-top:8px;padding:8px 12px;border-radius:7px;border:1px solid #16a34a;background:white;color:#166534;font-weight:800;font-size:12.5px;cursor:pointer;">Usar este monto (${d(P.montoLiquidacion)})</button>`;
        let t = 'gris', titulo = '💸 Pago adelantado · liquidar hoy', cuerpo = '';
        if (P.tipo === 'pronto_pago_flat' && G.cuponDisponible) {
            t = 'verde';
            cuerpo = `Saldo vigente sin descuento. Además recibe un <b>cupón de ${d(P.beneficio)}</b> (${P.porcentajeCupon}% del total financiado) para su próxima compra.${morTxt}`;
        } else if (P.tipo === 'escalera_vigente') {
            const E = P.escalera || {};
            const ahorro = P.saldoActual - P.montoLiquidacion;
            const que = E.etapa === 'contado' ? 'el <b>precio de contado real</b> (primer mes)' : `el <b>precio del plazo en el que va (${_cxcMesesTxt(E.mesesTarifa)})</b>`;
            const sig = (E.siguienteMonto != null && E.siguienteMonto > P.montoLiquidacion + 0.01)
                ? `<br>Después pasa a <b>${d(E.siguienteMonto)}</b> (plazo de ${_cxcMesesTxt(E.siguienteMeses)}).` : '';
            t = P.aplica ? 'verde' : 'gris';
            cuerpo = (P.aplica
                ? `Se cobra ${que}: <b>${d(ahorro)} menos</b> que su saldo (${d(P.saldoActual)}). Sin cupón.<br>Este precio rige hasta el <b>${_cxcFechaVista(E.vigenteHasta)}</b>.${sig}`
                : `Ya está en el precio de su plazo: se liquida con el saldo vigente. Sin cupón.`)
                + (E.origen === 'actual' ? '<br>⚠️ Esta cuenta no tiene escalera propia guardada; el monto se estimó con las tarifas actuales. Confírmalo con administración antes de prometerlo.' : '') + morTxt;
        } else if (P.tipo === 'contado_1_mes') {
            t = 'verde';
            cuerpo = `${_cxcEtqContado(P)}: se cobra el <b>precio de contado real</b>${P.aplica ? `, ${d(P.saldoActual - P.montoLiquidacion)} menos que el saldo` : ''}. No genera cupón.${morTxt}`;
        } else if (P.tipo === 'negociada') {
            cuerpo = `Precio negociado: se liquida con el saldo vigente, sin descuento por pago anticipado${P.negociada?.sinCupon ? ' y <b>sin cupón</b>' : ''}.${morTxt}`;
        } else if (P.tipo === 'pronto_pago_flat') {
            cuerpo = `Dentro de su plazo, se liquida con el saldo vigente. Esta venta <b>no genera cupón</b>.${morTxt}`;
        } else {
            titulo = '💸 Liquidar hoy';
            cuerpo = `Ya pasó su plazo pactado: se liquida el saldo vigente, sin cupón.${morTxt}`;
        }
        partes.push(tarjeta(t, titulo, d(P.montoLiquidacion), cuerpo, usar));
    }

    // 3) Incremento de plazo (salto)
    const S = G.salto;
    if (S) {
        const est = S.estimadoDesdeTeorico ? ' (estimado)' : '';
        if (S.yaPaso) {
            const cola = G.saltoEnCola
                ? `Ya está en la cola de confirmación del administrador.`
                : `Aún no está en la cola de confirmación del administrador.`;
            partes.push(tarjeta('rojo', '📈 Incremento de plazo · ya aplica', `+${d(S.diferencia)}${est}`,
                `Ya pasó su plazo de ${_cxcMesesTxt(S.mesesActual)}: pasaría a <b>${_cxcMesesTxt(S.mesesNuevo)}</b> (total ${d(S.totalActual)} → ${d(S.totalNuevo)}). Saldo ${d(S.saldoActual)} → <b>${d(S.nuevoSaldoEstimado)}</b>.<br>${cola} Administración confirma cada cambio; este abono no lo aplica.`));
        } else {
            partes.push(tarjeta('amarillo', '📈 Si no liquida a tiempo', `+${d(S.diferencia)}${est}`,
                `Después del <b>${_cxcFechaVista(S.fechaLimite)}</b> pasaría de ${_cxcMesesTxt(S.mesesActual)} a <b>${_cxcMesesTxt(S.mesesNuevo)}</b>: total ${d(S.totalActual)} → ${d(S.totalNuevo)}, saldo ${d(S.saldoActual)} → ${d(S.nuevoSaldoEstimado)}.`));
        }
    } else if (G.meses >= 6 && P.saldoActual > 0.01) {
        partes.push(tarjeta('gris', '📈 Incremento de plazo', '', 'Ya está en el plazo máximo (6 meses): no tiene otro escalón.'));
    }
    // 🔒 Condición negociada: solo la ve y la edita el administrador.
    if (_cxcPuedeGestionarIncobrables() && G.cuenta) {
        const neg = G.cuenta.condicionNegociada || null;
        const vigente = _cxcCondicionNegociadaVigente(G.cuenta);
        const resumen = !neg ? 'Sin condición negociada: aplica la regla normal de cupón y pronto pago.'
            : [neg.sinCupon ? 'sin cupón' : '', neg.precioFijo ? 'sin precio menor por pago anticipado' : ''].filter(Boolean).join(' + ')
              + ` (negociada a ${_cxcMesesTxt(neg.meses)})${vigente ? '' : ' — ya NO vigente: la cuenta cambió de plazo'}`;
        partes.push(tarjeta(neg && vigente ? 'amarillo' : 'gris', '🔒 Precio negociado (admin)', '', _cxcEscHTML(resumen),
            `<button type="button" onclick="_cxcEditarCondicionNegociada('${_cxcEscHTML(folio)}')" style="margin-top:8px;padding:8px 12px;border-radius:7px;border:1px solid #9a3412;background:white;color:#9a3412;font-weight:800;font-size:12.5px;cursor:pointer;">Editar condición</button>`));
    }
    return partes.join('');
}

// 🔒 Editor (solo admin) de la condición negociada de una cuenta YA creada.
// Sirve para ventas hechas antes de existir la marca, o para quitarla/cambiarla.
// Escribe con transacción sobre el registro individual (lectura fresca), igual
// que reestructura-plazo.js, y deja rastro en la bitácora.
window._cxcEditarCondicionNegociada = function(folio) {
    if (!_cxcPuedeGestionarIncobrables()) {
        return alert('Acceso restringido. Solo el administrador puede editar la condición negociada.');
    }
    const cuenta = StorageService.get('cuentasPorCobrar', []).find(c => c.folio === folio);
    if (!cuenta) return alert('No se encontró la cuenta.');
    const mesesPlan = Number(cuenta?.plan?.meses || cuenta?.plazoMeses || cuenta?.meses || 0);
    const actual = cuenta.condicionNegociada || {};

    document.getElementById('modalCondNegociada')?.remove();
    const ov = document.createElement('div');
    ov.id = 'modalCondNegociada';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;';
    ov.innerHTML = `
        <div style="background:white;border-radius:16px;max-width:430px;width:100%;padding:20px;max-height:88vh;overflow-y:auto;">
            <h3 style="margin:0 0 4px;font-size:16px;">🔒 Precio negociado</h3>
            <p style="margin:0 0 12px;font-size:12px;color:#64748b;">${_cxcEscHTML(_cxcNombreClienteVigente(cuenta))} · folio ${_cxcEscHTML(folio)} · plazo actual ${_cxcMesesTxt(mesesPlan)}</p>
            <label style="display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid #e2e8f0;border-radius:10px;margin-bottom:8px;cursor:pointer;">
                <input type="checkbox" id="chkCondSinCupon" ${actual.sinCupon ? 'checked' : ''} style="width:20px;height:20px;margin-top:2px;">
                <span><b>Sin cupón de pronto pago</b><br><small style="color:#64748b;">No se promete ni se emite cupón al liquidar.</small></span>
            </label>
            <label style="display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid #e2e8f0;border-radius:10px;margin-bottom:8px;cursor:pointer;">
                <input type="checkbox" id="chkCondPrecioFijo" ${actual.precioFijo ? 'checked' : ''} style="width:20px;height:20px;margin-top:2px;">
                <span><b>Sin precio menor por pago anticipado</b><br><small style="color:#64748b;">Liquidar antes no baja el monto: ni precio de contado (primer mes / plan de 1 mes) ni escalera.</small></span>
            </label>
            <p style="margin:8px 0 0;font-size:11px;color:#64748b;">Rige solo mientras la cuenta siga en ${_cxcMesesTxt(mesesPlan)}. Si pasa a un plazo mayor, aplican las tasas y reglas normales.</p>
            <div style="display:flex;gap:8px;margin-top:14px;">
                <button type="button" onclick="document.getElementById('modalCondNegociada')?.remove()" style="flex:1;padding:11px;background:#e2e8f0;color:#0f172a;border:none;border-radius:10px;font-weight:bold;cursor:pointer;">Cancelar</button>
                <button type="button" id="btnGuardarCondNeg" style="flex:1;padding:11px;background:#9a3412;color:white;border:none;border-radius:10px;font-weight:bold;cursor:pointer;">Guardar</button>
            </div>
        </div>`;
    document.body.appendChild(ov);

    document.getElementById('btnGuardarCondNeg').onclick = async function() {
        const sinCupon = !!document.getElementById('chkCondSinCupon')?.checked;
        const precioFijo = !!document.getElementById('chkCondPrecioFijo')?.checked;
        this.disabled = true;
        const sesion = _cxcSesionActual() || {};
        const quien = sesion.nombre || sesion.usuario || window.usuarioActivo?.nombre || 'admin';
        try {
            const res = await StorageService.transaccionRegistros(
                [{ tabla: 'cuentasPorCobrar', clave: folio }],
                (frescos) => {
                    const fresca = frescos[`cuentasPorCobrar:${folio}`];
                    if (!fresca) return null;
                    const mesesFresco = Number(fresca?.plan?.meses || fresca?.plazoMeses || fresca?.meses || 0);
                    const nueva = { ...fresca };
                    if (sinCupon || precioFijo) {
                        nueva.condicionNegociada = {
                            sinCupon, precioFijo, meses: mesesFresco,
                            fecha: new Date().toISOString(), autorizadoPor: quien
                        };
                    } else {
                        delete nueva.condicionNegociada;
                    }
                    return { escrituras: [{ tabla: 'cuentasPorCobrar', clave: folio, data: nueva }], resultado: { ok: true } };
                }
            );
            if (!res || !res.ok) throw new Error('No se pudo guardar (cuenta no encontrada o cambio simultáneo).');
            if (window.AuditService?.log) window.AuditService.log({
                accion: 'CONDICION_NEGOCIADA', modulo: 'CxC', entidad: 'cuenta', entidadId: folio,
                detalle: `Condición negociada de ${folio}: ${sinCupon ? 'sin cupón' : 'con cupón'}, ${precioFijo ? 'sin precio menor por pago anticipado' : 'precio anticipado normal'}`,
                severidad: 'info', datos: { sinCupon, precioFijo, meses: mesesPlan }
            });
            document.getElementById('modalCondNegociada')?.remove();
            alert('Condición guardada.');
            if (typeof renderAbonosDirectos === 'function') { try { renderAbonosDirectos(); } catch (e) {} }
        } catch (e) {
            console.error('Condición negociada:', e);
            alert('No se pudo guardar: ' + (e.message || e));
            this.disabled = false;
        }
    };
};

// Texto corto del tipo de política (para el aviso de sobrante).
function _cxcEsc_Html_Tipo(P) {
    if (P.tipo === 'contado_1_mes') return `precio de contado, ${_cxcEtqContado(P).toLowerCase()}`;
    if (P.tipo === 'escalera_vigente') {
        const E = P.escalera || {};
        return E.etapa === 'contado' ? 'precio de contado, primer mes' : `precio del plazo vigente, ${_cxcMesesTxt(E.mesesTarifa)}`;
    }
    return 'liquidación dentro de plazo';
}

// Estado dinámico: qué pasa con el monto que el vendedor va tecleando.
function _cxcGuiaAbonoEstadoHTML(folio, monto) {
    const m = Number(monto) || 0;
    if (m <= 0) return '';
    const G = _cxcGuiaAbonoModelo(folio, m);
    if (!G) return '';
    const P = G.politica, d = _cxcDinero;
    const caja = (fg, bg, borde, html) => `<div style="background:${bg};color:${fg};padding:10px 12px;border-radius:6px;margin-bottom:12px;font-size:13px;border-left:4px solid ${borde};line-height:1.45;">${html}</div>`;
    const notas = [];
    if (G.enAutorizacion.n > 0) notas.push(`⏳ Hay ${G.enAutorizacion.n} abono(s) por ${d(G.enAutorizacion.monto)} en autorización de este folio que todavía <b>no</b> se descuentan del saldo mostrado.`);
    if (P.moratoriosPendientesMonto > 0.01) notas.push(`Moratorios pendientes ${d(P.moratoriosPendientesMonto)}: se cobran aparte, no están en este monto.`);
    const fechaCap = document.getElementById('fechaAbonoInput')?.value;
    const hoyInput = window.obtenerHoyInputMX ? window.obtenerHoyInputMX() : '';
    if (fechaCap && hoyInput && fechaCap !== hoyInput) notas.push(`📅 La política se calcula con la fecha de <b>hoy</b>, no con la fecha de pago capturada (${_cxcFechaCorta(fechaCap)}).`);
    const notasHTML = notas.length ? `<br><span style="font-size:12px;">${notas.join('<br>')}</span>` : '';

    const maximo = Math.max(P.saldoActual, P.montoLiquidacion);
    if (m > maximo + 0.01) {
        return caja('#991b1b', '#fee2e2', '#dc2626', `<b>MONTO MAYOR AL PERMITIDO</b><br>El máximo que se puede cobrar es <b>${d(maximo)}</b>. El sistema no dejará aplicar este abono.${notasHTML}`);
    }

    // 💰 SOBRANTE (caso Lucero, 15-dic-2026): el cliente mandó $5,200 y la política cobraba $4,240; antes el sistema
    // aplicaba $4,240 y los $960 se perdían sin aviso claro. Ahora se muestra bien visible y, si se confirma, la
    // diferencia queda como saldo a favor del cliente (y entra a caja completa).
    if (P.aplica && P.liquidaria && m > P.montoLiquidacion + 0.01) {
        const sobra = m - P.montoLiquidacion;
        const hayCliente = !!(G.cuenta && (G.cuenta.clienteId || G.cuenta.cliente?.id));
        const botonUsar = `<button type="button" onclick="_cxcUsarMontoLiquidacion('${_cxcEscHTML(folio)}', ${Number(P.montoLiquidacion).toFixed(2)})" style="margin-top:8px;padding:8px 12px;border-radius:7px;border:1px solid ${hayCliente ? '#92400e' : '#991b1b'};background:white;color:${hayCliente ? '#92400e' : '#991b1b'};font-weight:800;font-size:12.5px;cursor:pointer;">Cobrar solo ${d(P.montoLiquidacion)}</button>`;
        if (hayCliente) {
            return caja('#92400e', '#fef3c7', '#d97706', `<b>⚠️ ESTE MONTO ES MAYOR AL QUE SE DEBE COBRAR</b><br>Por política (${_cxcEsc_Html_Tipo(P)}) esta cuenta se liquida con <b>${d(P.montoLiquidacion)}</b>. Capturaste <b>${d(m)}</b>: <b>sobran ${d(sobra)}</b>.<br>Si continúas, el abono se aplica por ${d(P.montoLiquidacion)} y los <b>${d(sobra)}</b> quedan como <b>saldo a favor del cliente</b> (no vence; lo usa en su próxima compra). A caja entran los ${d(m)} completos.<br>${botonUsar}${notasHTML}`);
        }
        return caja('#991b1b', '#fee2e2', '#dc2626', `<b>⚠️ EL CLIENTE NO DEBE PAGAR ESTE MONTO</b><br>Por política (${_cxcEsc_Html_Tipo(P)}) esta cuenta se liquida con <b>${d(P.montoLiquidacion)}</b>. Capturaste <b>${d(m)}</b>: sobrarían <b>${d(sobra)}</b>, y esta cuenta no tiene cliente ligado para dejarle saldo a favor. El sistema no dejará aplicar este abono con ese monto.<br>${botonUsar}${notasHTML}`);
    }

    if (P.liquidaria) {
        const exceso = m > P.montoLiquidacion + 0.01
            ? `<br>Capturaste <b>${d(m)}</b>; se aplicará el monto de política (<b>${d(P.montoLiquidacion)}</b>).` : '';
        const ahorro = P.saldoActual - P.montoLiquidacion;
        let titulo, detalle;
        if (P.tipo === 'contado_1_mes') {
            titulo = `LIQUIDA A PRECIO DE CONTADO (${_cxcEtqContado(P).toUpperCase()})`;
            detalle = `Se cobran <b>${d(P.montoLiquidacion)}</b>${ahorro > 0.01 ? `, ${d(ahorro)} menos que su saldo` : ''}. Sin cupón.`;
        } else if (P.tipo === 'escalera_vigente') {
            const E = P.escalera || {};
            titulo = E.etapa === 'contado' ? 'LIQUIDA A PRECIO DE CONTADO (PRIMER MES)' : `LIQUIDA A PRECIO DEL PLAZO VIGENTE (${_cxcMesesTxt(E.mesesTarifa)})`;
            detalle = `Se cobran <b>${d(P.montoLiquidacion)}</b>${ahorro > 0.01 ? `, ${d(ahorro)} menos que su saldo (${d(P.saldoActual)})` : ''}. Sin cupón.`
                + (E.vigenteHasta ? `<br>Este precio rige hasta el <b>${_cxcFechaVista(E.vigenteHasta)}</b>.` : '');
        } else if (P.tipo === 'pronto_pago_flat') {
            titulo = 'LIQUIDA DENTRO DE PLAZO';
            detalle = `Se cobra el saldo nominal <b>${d(P.montoLiquidacion)}</b>, sin descuento. `
                + (G.cuponDisponible ? `El cliente recibe un <b>cupón de ${d(P.beneficio)}</b> (${P.porcentajeCupon}% del total financiado).` : `Esta venta no genera cupón.`);
        } else {
            titulo = 'LIQUIDACIÓN DE SALDO';
            detalle = `Este abono liquida el saldo vigente de la cuenta (<b>${d(P.montoLiquidacion)}</b>).`;
        }
        return caja('#166534', '#dcfce7', '#15803d', `<b>${titulo}</b><br>${detalle}${exceso}<br><span style="font-weight:700;">Se aplica igual en abono directo y en Bóveda.</span>${notasHTML}`);
    }

    // Abono parcial: ¿cuánto falta y qué ganaría al liquidar?
    const restante = Math.max(0, P.saldoActual - m);
    const hayBeneficio = (P.tipo === 'escalera_vigente' && P.aplica) || (P.tipo === 'contado_1_mes' && P.aplica) || (P.tipo === 'pronto_pago_flat' && G.cuponDisponible);
    if (hayBeneficio) {
        const premio = P.tipo === 'pronto_pago_flat' ? ` y recibir un cupón de <b>${d(P.beneficio)}</b>` : ` (ahorra ${d(P.saldoActual - P.montoLiquidacion)})`;
        return caja('#92400e', '#fef3c7', '#d97706', `<b>Abono parcial.</b> Para liquidar hoy${premio} faltan <b>${d(P.faltante)}</b> (monto de liquidación ${d(P.montoLiquidacion)}).<br>Si queda así, el saldo pendiente será ${d(restante)}.${G.salto && G.salto.yaPaso ? `<br>⚠️ Su plazo ya venció: sigue pendiente el incremento a ${_cxcMesesTxt(G.salto.mesesNuevo)} (+${d(G.salto.diferencia)}).` : ''}${notasHTML}`);
    }
    return caja('#334155', '#f1f5f9', '#94a3b8', `<b>Abono parcial.</b> Saldo pendiente después de este abono: <b>${d(restante)}</b>.${G.salto && G.salto.yaPaso ? `<br>⚠️ Su plazo ya venció: sigue pendiente el incremento a ${_cxcMesesTxt(G.salto.mesesNuevo)} (+${d(G.salto.diferencia)}).` : ''}${notasHTML}`);
}

window._cxcUsarMontoLiquidacion = function(folio, monto) {
    const inp = document.getElementById('montoAbono');
    if (!inp) return;
    inp.value = Number(monto).toFixed(2);
    actualizarAvisoPoliticaAbono(folio);
    inp.focus();
};
window._cxcProyectarSaltoPlazo = _cxcProyectarSaltoPlazo;
window._cxcGuiaAbonoModelo = _cxcGuiaAbonoModelo;
window._cxcGuiaAbonoVisorHTML = _cxcGuiaAbonoVisorHTML;
window._cxcGuiaAbonoEstadoHTML = _cxcGuiaAbonoEstadoHTML;

// ==========================================
// 3. LOGICA DE ABONOS Y POLÍTICAS
// ==========================================
function abrirModalAbonoAvanzado(folio, opciones = {}) {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const pagares = StorageService.get("pagaresSistema", []);
    const cuenta = cuentas.find(c => c.folio === folio);
    
    if (!cuenta) return alert("Cuenta no encontrada.");

    // 🛡️ "Abono Directo" existe precisamente para SALTARSE la Bóveda de
    // Autorizaciones (maker-checker) — por diseño solo debe poder usarlo un
    // admin. El botón ya está oculto para vendedor en el menú, pero eso es
    // solo cosmético: sin este candado, cualquiera que llegara a esta pantalla
    // (ej. escribiendo #abonosdirectos en la URL) podría aplicar dinero
    // directo a cualquier cuenta sin que nadie lo autorizara. Si no es admin,
    // se fuerza el modo "pendiente" (pasa por la Bóveda como cualquier abono
    // normal), sin importar qué se haya pedido al abrir el modal.
    const esAdminActual = typeof _esAdmin === 'function' && _esAdmin();
    if (opciones.modo === 'directo' && !esAdminActual) {
        alert("⚠️ Solo un administrador puede aplicar abonos directos (sin autorización). Este abono se enviará a la Bóveda de Autorizaciones como cualquier otro.");
    }
    const modoAplicacion = (opciones.modo === 'directo' && esAdminActual) ? 'directo' : 'pendiente';
    const esDirecto = modoAplicacion === 'directo';

    const hoy = new Date();
    const todosPagares = pagares
        .filter(p => p.folio === folio)
        .sort((a, b) => new Date(a.fechaVencimiento) - new Date(b.fechaVencimiento));
    
    const pagaresCliente = todosPagares.filter(p => p.estado === 'Pendiente' || p.estado === 'Parcial');
    const saldo = pagaresCliente.reduce((s, p) => {
        if (p.estado === "Parcial") return s + Math.max(0, (p.monto || 0) - (p.montoAbonado || 0));
        return s + (p.monto || 0);
    }, 0);
    
    let precioContadoReal = 0;
    if (cuenta.articulos && cuenta.articulos.length > 0) {
        precioContadoReal = cuenta.articulos.reduce((sum, art) => sum + (Number(art.precioContado || art.precio || 0) * Number(art.cantidad || 1)), 0);
    }
    let original = precioContadoReal > 0 ? precioContadoReal : (Number(cuenta.totalContadoOriginal || cuenta.totalMercancia || 0));
    const enganche = Number(cuenta.engancheRecibido || cuenta.enganche || 0);

    const totalAbonosRegistrados = todosPagares.reduce((s, p) => {
        if (p.estado === 'Parcial') return s + (p.montoAbonado || 0);
        if (p.estado === 'Pagado') return s + (p.montoAbonado || p.monto || 0);
        return s;
    }, 0);

    // --- NUEVO: LECTURA SEGURA DE FECHAS PARA EL MENSAJE AMARILLO ---
   // --- LECTURA SEGURA DE FECHAS ---
    const fStr = cuenta.fechaVenta || cuenta.fecha; // SE AGREGÓ ESTA LÍNEA
    let fechaVentaDate = window.parseFechaMX(fStr);

    if (fStr) {
        if (fStr.includes('T')) fechaVentaDate = new Date(fStr);
        else if (fStr.includes('/')) {
            const p = fStr.split('/');
            if (p.length === 3) fechaVentaDate = new Date(p[2], p[1]-1, p[0], 12, 0, 0);
        } else {
            fechaVentaDate = new Date(fStr);
        }
    }
    if (isNaN(fechaVentaDate.getTime())) fechaVentaDate = new Date();

    const diasDesdeVenta = Math.floor((hoy - fechaVentaDate) / (1000 * 60 * 60 * 24));
    const aplicaPoliticaContado = diasDesdeVenta <= 30; 
    const plazoMesesPactado = Number(cuenta?.plan?.meses || cuenta?.plazoMeses || cuenta?.meses || 0);

    const articulosHTML = (cuenta.articulos || []).length > 0 ? `
        <div class="abn-detalle" style="margin-bottom:20px;">
            <strong style="color:#374151;">🛒 Artículos:</strong>
            <table style="width:100%; border-collapse:collapse; margin-top:8px; font-size:13px;">
                ${cuenta.articulos.map(a => `<tr><td style="padding:4px; border-bottom:1px solid #eee;">${a.nombre}</td><td style="text-align:right; padding:4px; border-bottom:1px solid #eee;">x${a.cantidad}</td></tr>`).join('')}
            </table>
        </div>` : '';

    const pagaresHTML = todosPagares.length > 0 ? `
        <div class="abn-detalle" style="margin-bottom:20px;">
            <strong style="color:#374151;">📋 Pagarés:</strong>
            <table style="width:100%; border-collapse:collapse; margin-top:8px; font-size:12px;">
                <thead><tr style="background:#f8fafc;"><th style="padding:5px; text-align:left;">#</th><th>Vencimiento</th><th style="text-align:right;">Saldo</th><th style="text-align:center;">Estado</th></tr></thead>
                <tbody>
                    ${todosPagares.map((p, i) => {
                        const esPagado = p.estado === 'Pagado' || p.estado === 'Cancelado';
                        const fechaVenc = new Date(p.fechaVencimiento);
                        const diasAtraso = !esPagado && fechaVenc < hoy ? Math.floor((hoy - fechaVenc) / (1000 * 60 * 60 * 24)) : 0;
                        const esVencido = !esPagado && diasAtraso > 0;
                        
                        let montoDisp = esPagado ? 0 : (p.estado === 'Parcial' ? (p.monto - p.montoAbonado) : p.monto);
                        
                        const rowStyle = esPagado ? 'color:#9ca3af; background:#f9fafb;' : (esVencido ? 'background:#fff1f2;' : '');
                        let badge = `<span style="padding:2px 6px; border-radius:4px; font-size:10px; font-weight:bold; ${
                            esPagado ? 'background:#e5e7eb; color:#4b5563;' : 
                            (esVencido ? 'background:#fee2e2; color:#b91c1c;' : 'background:#fef3c7; color:#92400e;')
                        }">${esVencido ? 'VENCIDO' : p.estado.toUpperCase()}</span>`;

                        return `<tr style="${rowStyle}">
                            <td style="padding:7px 5px; border-bottom:1px solid #f1f5f9;">${i + 1}</td>
                            <td style="padding:7px 5px; border-bottom:1px solid #f1f5f9;">${_cxcFechaVista(p.fechaVencimiento)} ${esVencido ? `<br><small style="color:#dc2626;">(${diasAtraso} días)</small>` : ''}</td>
                            <td style="padding:7px 5px; border-bottom:1px solid #f1f5f9; text-align:right;">${_cxcDinero(montoDisp)}</td>
                            <td style="padding:7px 5px; border-bottom:1px solid #f1f5f9; text-align:center;">${badge}</td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>` : '';

    const abonosRegistrados = Array.isArray(cuenta.abonos) ? cuenta.abonos : [];
    const totalAbonosLista = abonosRegistrados.reduce((s, a) => s + Number(a.monto || a.montoAbonado || 0), 0);
    const abonosPendientesFolio = StorageService.get("abonosPendientes", [])
        .filter(a => (a.folioCXC || a.folioApartado) === folio && _cxcAbonoEnAutorizacion(a));
    const totalPendienteAutorizar = abonosPendientesFolio.reduce((s, a) => s + Number(a.montoAbonado || a.monto || 0), 0);
    const pagaresCubiertos = todosPagares.filter(p => p.estado === 'Pagado' || p.estado === 'Cancelado').length;
    const pagaresPendientes = todosPagares.filter(p => p.estado === 'Pendiente' || p.estado === 'Parcial').length;

    const resumenCobranzaHTML = `
        <div class="abn-detalle" style="display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; margin-bottom:16px;">
            <div style="background:#ecfdf5; border:1px solid #bbf7d0; border-radius:10px; padding:12px;">
                <small style="color:#047857; font-weight:800;">Saldo pendiente</small>
                <div style="font-size:22px; font-weight:900; color:#065f46; margin-top:4px;">${_cxcDinero(saldo)}</div>
            </div>
            <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:10px; padding:12px;">
                <small style="color:#1d4ed8; font-weight:800;">Abonos registrados</small>
                <div style="font-size:22px; font-weight:900; color:#1e3a8a; margin-top:4px;">${_cxcDinero(totalAbonosLista)}</div>
                <div style="font-size:12px; color:#475569;">${abonosRegistrados.length} movimiento(s)</div>
            </div>
            <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:12px;">
                <small style="color:#475569; font-weight:800;">Pagares cubiertos</small>
                <div style="font-size:20px; font-weight:900; color:#0f172a; margin-top:4px;">${pagaresCubiertos}</div>
            </div>
            <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:10px; padding:12px;">
                <small style="color:#c2410c; font-weight:800;">Pagares pendientes</small>
                <div style="font-size:20px; font-weight:900; color:#9a3412; margin-top:4px;">${pagaresPendientes}</div>
            </div>
        </div>
        ${abonosPendientesFolio.length ? `
            <div style="background:#fffbeb; border:1px solid #fde68a; color:#92400e; padding:10px 12px; border-radius:9px; margin-bottom:16px; font-size:13px;">
                Hay ${abonosPendientesFolio.length} abono(s) en autorizacion por ${_cxcDinero(totalPendienteAutorizar)}.
            </div>` : ''}`;

    const abonosRegistradosHTML = `
        <div class="abn-detalle" style="margin-bottom:18px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:8px;">
                <div style="font-size:12px; font-weight:800; color:#475569; text-transform:uppercase; letter-spacing:.04em;">Historial de abonos</div>
                <span style="font-size:12px; color:#64748b;">Ultimos registros</span>
            </div>
            <div style="border:1px solid #e5e7eb; border-radius:10px; overflow:hidden; max-height:190px; overflow-y:auto;">
                ${abonosRegistrados.length ? abonosRegistrados.slice().reverse().map(ab => `
                    <div style="display:grid; grid-template-columns:90px 1fr auto; gap:10px; align-items:center; padding:10px 12px; border-bottom:1px solid #f1f5f9; font-size:13px;">
                        <span style="color:#64748b;">${_cxcFechaVista(ab.fecha || ab.fechaAbono || ab.fechaAbonoIso)}</span>
                        <span style="color:#334155; overflow:hidden; text-overflow:ellipsis;">${_cxcEscHTML(ab.etiquetaCuenta || ab.cuentaId || ab.medioPago || 'Caja')}</span>
                        <strong style="color:#15803d; white-space:nowrap;">${_cxcDinero(ab.monto || ab.montoAbonado || 0)}</strong>
                    </div>`).join('') : `
                    <div style="padding:16px; text-align:center; color:#64748b; font-size:13px;">Sin abonos registrados todavia.</div>`}
            </div>
        </div>`;

    let selectorCuentasHTML = '';
    if (typeof window._buildSelectorCuentas === 'function') {
        selectorCuentasHTML = window._buildSelectorCuentas('cuentaOrigen_abono', false);
    } else {
        selectorCuentasHTML = `<select id="cuentaOrigen_abono" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;font-size:14px;"><option value="efectivo">💵 Efectivo Principal</option></select>`;
    }
    const modalHTML = `
        <div data-modal="abono-avanzado" style="position:fixed; inset:0; background:rgba(0,0,0,0.8); z-index:6000; display:flex; justify-content:center; align-items:flex-start; overflow-y:auto; padding:20px;">
            <div style="background:white; border-radius:15px; width:100%; max-width:600px; overflow:hidden;">
                <div style="display:flex; justify-content:space-between; align-items:center; padding:18px 24px; border-bottom:1px solid #e5e7eb; position:sticky; top:0; background:white; z-index:2;">
                    <h2 style="margin:0;">${esDirecto ? 'Abono Directo' : 'Registrar Abono'} - ${_cxcNombreClienteVigente(cuenta)}</h2>
                    <button onclick="document.querySelector('[data-modal=abono-avanzado]')?.remove()" style="background:none; border:none; font-size:24px; cursor:pointer; color:#9ca3af;">✕</button>
                </div>
                <div class="abn-contenido" style="padding:24px;">
                
                <div class="abn-saldo" style="background:#f0fdf4; padding:15px; border-radius:8px; margin-bottom:20px;">
                    <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(110px, 1fr)); gap:10px; text-align:center;">
                        <div><small style="color:#4b5563;">Saldo Crédito</small><br><strong style="font-size:17px; color:#16a34a;">${_cxcDinero(saldo)}</strong></div>
                        <div><small style="color:#4b5563;">Días Venta</small><br><strong style="font-size:17px; color:#2563eb;">${diasDesdeVenta}</strong></div>
                        <div><small style="color:#4b5563;">Plazo Pactado</small><br><strong style="font-size:17px; color:#7c3aed;">${plazoMesesPactado > 0 ? plazoMesesPactado + ' mes' + (plazoMesesPactado === 1 ? '' : 'es') : '-'}</strong></div>
                        <div><small style="color:#4b5563;">Fecha Venta</small><br><strong style="font-size:15px; color:#0f172a;">${_cxcFechaVista(fechaVentaDate)}</strong></div>
                    </div>
                </div>

                <div class="abn-plazo" id="guiaAbonoVisor">${_cxcGuiaAbonoVisorHTML(folio)}</div>

                ${(() => {
                    const clienteId = cuenta.clienteId || cuenta.cliente?.id;
                    const cupones = typeof window._cxcCuponesDisponiblesCliente === 'function' ? window._cxcCuponesDisponiblesCliente(clienteId) : [];
                    if (!cupones.length) return '';
                    return `
                    <div class="abn-cupones" style="background:#faf5ff;border:1px solid #e9d5ff;border-radius:8px;padding:12px 15px;margin-bottom:16px;">
                        <div style="font-weight:bold;color:#7e22ce;font-size:13px;">🎟️ Cupones disponibles de este cliente</div>
                        ${cupones.map(c => `<div style="font-size:12.5px;color:#581c87;margin-top:4px;">${c.codigo} — ${_cxcDinero(c.montoDisponible)} (vence ${new Date(c.fechaVencimiento).toLocaleDateString('es-MX')})</div>`).join('')}
                    </div>`;
                })()}

                ${resumenCobranzaHTML}
                ${articulosHTML}
                ${abonosRegistradosHTML}

                <div class="abn-nota" style="background:${esDirecto ? '#ecfdf5' : '#fffbeb'}; padding:14px 15px; border-radius:8px; border-left:5px solid ${esDirecto ? '#10b981' : '#f59e0b'}; margin-bottom:18px;">
                    <strong style="color:${esDirecto ? '#065f46' : '#92400e'};">${esDirecto ? 'Aplicacion directa' : 'Pendiente de autorizacion'}</strong>
                    <p style="margin:6px 0 0 0; font-size:13px; color:${esDirecto ? '#047857' : '#78350f'};">
                        ${esDirecto
                            ? 'El abono se ingresara a caja y cartera al confirmar. Se emitira ticket al momento.'
                            : 'El abono quedara en auditoria para aprobacion de un administrador. Se emitira ticket provisional.'}
                    </p>
                </div>

                <div class="abn-captura" style="display:grid; grid-template-columns: 1fr 1.5fr; gap:10px; margin-bottom:15px;">
                    <div>
                        <label style="display:block; margin-bottom:5px; font-weight:bold; color:#374151;">📅 Fecha de pago:</label>
                        <input type="date" id="fechaAbonoInput" onchange="actualizarAvisoPoliticaAbono('${folio}')" value="${window.obtenerHoyInputMX ? window.obtenerHoyInputMX() : (window.getFechaLocalMX ? window.getFechaLocalMX(new Date()) : new Date().toISOString().split('T')[0])}" 
                            style="padding:12px; font-size:16px; border:2px solid #e2e8f0; border-radius:8px; width:100%; box-sizing:border-box;">
                    </div>
                    <div>
                        <label style="display:block; margin-bottom:5px; font-weight:bold; color:#374151;">Monto a abonar:</label>
                        <input type="number" id="montoAbono" placeholder="0.00" inputmode="decimal" step="0.01" enterkeyhint="done" 
                            oninput="actualizarAvisoPoliticaAbono('${folio}')"
                            style="padding:12px; font-size:18px; border:2px solid #3b82f6; border-radius:8px; width:100%; box-sizing:border-box;">
                    </div>
                </div>

                <div id="avisoPoliticaAbono"></div>

                <div class="abn-cuenta" style="background:#f8fafc; padding:15px; border-radius:8px; border:1px solid #e2e8f0; margin-bottom:20px;">
                    <label style="display:block; margin-bottom:5px; font-weight:bold; color:#374151;">💳 ¿A qué caja/cuenta ingresa el dinero?</label>
                    ${selectorCuentasHTML}
                </div>

                ${esDirecto ? `
                <div class="abn-ref" style="background:#f8fafc; padding:15px; border-radius:8px; border:1px solid #e2e8f0; margin-bottom:20px;">
                    <label style="display:block; margin-bottom:5px; font-weight:bold; color:#374151;">Referencia de transferencia / lote</label>
                    <input type="text" id="referenciaTransferenciaAbono" placeholder="Ej. SPEI 123456, deposito 29-may, transferencia cliente X"
                        value="${_cxcEscHTML(window._ultimaReferenciaTransferenciaAbono || '')}"
                        style="width:100%; padding:10px; border:1px solid #cbd5e1; border-radius:8px; box-sizing:border-box;">
                    <small style="display:block; color:#64748b; margin-top:6px; line-height:1.35;">
                        Si una sola transferencia cubre varios folios, usa exactamente la misma referencia en cada abono. En Flujo Real se vera agrupada como un solo deposito.
                    </small>
                </div>
                ` : ''}

                <div class="abn-botones" style="display:flex; gap:10px;">
                    <button id="btnConfirmarAbonoAvanzado" onclick="procesarAbonoAvanzado('${folio}', ${original}, ${saldo}, ${aplicaPoliticaContado}, '${modoAplicacion}')" 
                            style="flex:2; padding:15px; background:${esDirecto ? '#0f766e' : '#22c55e'}; color:white; border:none; border-radius:8px; cursor:pointer; font-weight:bold; font-size:16px;">
                        ${esDirecto ? 'Aplicar Abono Directo' : 'Enviar a Autorizacion'}
                    </button>
                    <button onclick="document.querySelector('[data-modal=&quot;abono-avanzado&quot;]')?.remove();" 
                            style="flex:1; padding:15px; background:#ef4444; color:white; border:none; border-radius:8px; cursor:pointer;">
                        Cancelar
                    </button>
                </div>
                </div>
            </div>
        </div>`;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
}

function actualizarAvisoPoliticaAbono(folio) {
    const avisoDiv = document.getElementById("avisoPoliticaAbono");
    if (!avisoDiv) return;
    const montoAbono = parseFloat(document.getElementById("montoAbono")?.value) || 0;
    try {
        avisoDiv.innerHTML = _cxcGuiaAbonoEstadoHTML(folio, montoAbono);
    } catch (e) {
        console.error('Guía de abono:', e);
        avisoDiv.innerHTML = "";
    }
}

// 🛡️ INTERCEPTOR MAKER-CHECKER ABONOS: Pone el Abono en cuarentena y emite ticket
function procesarAbonoAvanzado(folio, montoOriginal, saldoActual, aplicaPoliticaContado, modoAplicacion = 'pendiente') {
    // 🛡️ CANDADO ANTI-DOBLE-TOQUE: en móvil la escritura atómica a Firestore
    // tarda ~1-2s y el modal no se cerraba hasta que terminaba todo el proceso.
    // Si el usuario tocaba "Aplicar" otra vez durante esa espera (sin ver
    // ninguna señal de que ya se estaba procesando), se disparaba una segunda
    // captura completa con un cuarentena.id distinto, generando dos abonos.
    // Aquí se deshabilita el botón de inmediato al primer toque, antes de
    // cualquier confirm(), y se reactiva solo cuando la operación completa
    // (éxito, validación fallida, cancelación o error) — nunca durante la espera.
    const btnAbono = document.getElementById('btnConfirmarAbonoAvanzado');
    if (btnAbono && btnAbono.disabled) return; // ya se está procesando: ignora el toque repetido
    if (btnAbono) {
        btnAbono.disabled = true;
        btnAbono.dataset.textoOriginal = btnAbono.textContent;
        btnAbono.textContent = 'Procesando…';
        btnAbono.style.opacity = '0.6';
        btnAbono.style.cursor = 'not-allowed';
    }
    // 🛡️ AVISO DE TARDANZA: la escritura a Firebase puede tardar varios
    // segundos con señal lenta, y en ese lapso el botón solo dice
    // "Procesando…" sin ningún otro mensaje -- eso se puede sentir igual que
    // si el sistema se hubiera quedado mudo (nunca truena, pero tampoco
    // avisa que sigue vivo). Este aviso NO cancela ni toca la operación real
    // -- solo, si tras 15s sigue sin resolver, le dice al operador que siga
    // esperando en vez de cerrar el modal o reintentar capturando de nuevo.
    let timeoutTardanza = setTimeout(() => {
        timeoutTardanza = null;
        alert("⏳ El abono sigue procesándose (puede ser señal lenta).\n\nNO cierres esta pantalla ni reintentes -- espera el aviso de \"aplicado correctamente\" o de error. Si tarda demasiado, revisa tu conexión y verifica el estado de la cuenta antes de volver a capturar el abono.");
    }, 15000);

    return _procesarAbonoAvanzadoAsync(folio, montoOriginal, saldoActual, aplicaPoliticaContado, modoAplicacion)
        .finally(() => {
            if (timeoutTardanza) clearTimeout(timeoutTardanza);
            // Si el modal ya se cerró (abono aplicado con éxito), el botón ya no
            // existe en el DOM y no hay nada que reactivar.
            const btnFinal = document.getElementById('btnConfirmarAbonoAvanzado');
            if (btnFinal) {
                btnFinal.disabled = false;
                btnFinal.textContent = btnFinal.dataset.textoOriginal || btnFinal.textContent;
                btnFinal.style.opacity = '';
                btnFinal.style.cursor = 'pointer';
            }
        });
}
async function _procesarAbonoAvanzadoAsync(folio, montoOriginal, saldoActual, aplicaPoliticaContado, modoAplicacion = 'pendiente') {
    // 🛡️ Defensa adicional (además del candado al abrir el modal): si por
    // cualquier vía se llega aquí pidiendo modo "directo" sin ser admin, se
    // fuerza "pendiente" — nunca se salta la Bóveda de Autorizaciones para
    // alguien que no sea admin.
    if (modoAplicacion === 'directo' && !(typeof _esAdmin === 'function' && _esAdmin())) {
        modoAplicacion = 'pendiente';
    }
    const esDirecto = modoAplicacion === 'directo';
    const montoAbonoInput = parseFloat(document.getElementById("montoAbono").value);
    const fechaAbonoRaw = document.getElementById("fechaAbonoInput")?.value;
    const fechaObj = fechaAbonoRaw ? new Date(fechaAbonoRaw + "T12:00:00") : new Date();
    const fechaAbonoStr = window.formatearFechaCortaMX ? window.formatearFechaCortaMX(fechaObj) : fechaObj.toLocaleDateString();
    const fechaAbonoIso = window.localISO ? window.localISO(fechaObj) : fechaObj.toISOString();
    
    const selCaja = document.getElementById("cuentaOrigen_abono");
    const cuentaId = selCaja ? selCaja.value : 'efectivo';
    const etiqueta = selCaja ? selCaja.options[selCaja.selectedIndex].text : 'Efectivo';
    const isCaja = String(cuentaId).startsWith('caja_') || cuentaId === 'efectivo';
    const medioPago = isCaja ? 'efectivo' : 'transferencia';
    const referenciaTransferencia = esDirecto
        ? String(document.getElementById("referenciaTransferenciaAbono")?.value || '').trim()
        : '';
    const grupoConciliacion = referenciaTransferencia
        ? `TRANSF-${referenciaTransferencia.toUpperCase().replace(/\s+/g, '-').replace(/[^A-Z0-9_-]/g, '')}`
        : '';
    if (esDirecto) window._ultimaReferenciaTransferenciaAbono = referenciaTransferencia;

    if (isNaN(montoAbonoInput) || montoAbonoInput <= 0) return alert("Ingresa un monto válido.");
    const politicaValidacion = _cxcEvaluarPoliticaPagoAnticipado(folio, montoAbonoInput);
    const maximoPermitido = Math.max(
        Number(saldoActual || 0),
        Number(politicaValidacion?.montoLiquidacion || 0)
    );
    if (montoAbonoInput > (maximoPermitido + 0.01)) {
        // 🔔 AVISO PUSH: el cajero/cliente intentó abonar más de lo que
        // corresponde por política de pago anticipado. Si el dinero ya
        // cambió de manos físicamente, Roberto necesita saberlo aunque él
        // no sea quien esté frente a la pantalla en este momento.
        if (typeof notificarBovedaAutorizacion === 'function') {
            notificarBovedaAutorizacion({
                tipo: 'prontoPagoSobrepago',
                titulo: '💸 Posible cambio a favor del cliente',
                cuerpo: `Folio ${folio}${politicaValidacion?.cuenta ? ` (${_cxcNombreClienteVigente(politicaValidacion.cuenta)})` : ''}: se intentó abonar ${_cxcDinero(montoAbonoInput)}, pero el máximo por política de pronto pago es ${_cxcDinero(maximoPermitido)}. Si ya se recibió el dinero de más, hay que regresar ${_cxcDinero(montoAbonoInput - maximoPermitido)}.`
            }).catch(() => {});
        }
        return alert(`El abono no puede ser mayor al saldo o al monto correcto por politica.\n\nSaldo visible: ${_cxcDinero(saldoActual)}\nMonto por politica: ${_cxcDinero(politicaValidacion?.montoLiquidacion || saldoActual)}`);
    }

    // 💰 SOBRANTE: si el abono liquida por política pero lo capturado es MAYOR al monto de política, el abono se
    // aplica por el monto de política y la diferencia queda como SALDO A FAVOR del cliente (ver
    // _cxcRegistrarSobranteSaldoFavor). Antes se aplicaba el monto de política y el resto se perdía en silencio
    // (caso Lucero, 15-dic-2026). Se confirma explícitamente más abajo, en la ventana de liquidación.
    // Sin cliente ligado a la cuenta no hay a quién dejarle el saldo a favor: ahí sí se bloquea.
    let montoSobranteSaldoFavor = 0;
    if (politicaValidacion?.aplica && politicaValidacion.liquidaria
        && montoAbonoInput > Number(politicaValidacion.montoLiquidacion || 0) + 0.01) {
        const sobraPol = montoAbonoInput - Number(politicaValidacion.montoLiquidacion || 0);
        const _cuSob = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folio);
        if (!(_cuSob && (_cuSob.clienteId || _cuSob.cliente?.id))) {
            return alert(`EL CLIENTE NO DEBE PAGAR ESTE MONTO\n\nPor política esta cuenta se liquida con ${_cxcDinero(politicaValidacion.montoLiquidacion)}.\nCapturaste ${_cxcDinero(montoAbonoInput)}: sobrarían ${_cxcDinero(sobraPol)}, y esta cuenta no tiene un cliente ligado para dejarle saldo a favor.\n\nEl abono NO se aplicó. Captura ${_cxcDinero(politicaValidacion.montoLiquidacion)} y devuelve la diferencia.`);
        }
        montoSobranteSaldoFavor = Math.round(sobraPol * 100) / 100;
    }

    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const cuenta = cuentas.find(c => c.folio === folio) || {};
    let montoFinal = montoAbonoInput;
    let liquidacionPorPolitica = false;
    let cuponEmitido = null; // 🎟️ se llena si el beneficio de esta liquidación se convierte en cupón
    let montoCondonadoPolitica = 0; // 🆕 monto que nunca se va a cobrar, cuando no hay cupón
    let motivoCondonacionPolitica = '';

    const fechaClaveAbono = _cxcFechaClave(fechaAbonoRaw || fechaObj);
    const abonosRegistradosDia = (cuenta.abonos || []).filter(ab =>
        _cxcFechaClave(ab.fecha || ab.fechaAbono || ab.fechaAbonoIso) === fechaClaveAbono
    );
    const abonosPendientesDia = StorageService.get("abonosPendientes", []).filter(ab =>
        _cxcAbonoEnAutorizacion(ab) &&
        (ab.folioCXC || ab.folioApartado) === folio &&
        _cxcFechaClave(ab.fechaAbonoRaw || ab.fechaAbonoIso || ab.fechaAbonoStr || ab.fecha) === fechaClaveAbono
    );

    if (abonosRegistradosDia.length || abonosPendientesDia.length) {
        const totalMismoDia = [...abonosRegistradosDia, ...abonosPendientesDia]
            .reduce((s, ab) => s + Number(ab.monto || ab.montoAbonado || 0), 0);
        const msg = `CANDADO DE ABONOS\n\nYa existe ${abonosRegistradosDia.length + abonosPendientesDia.length} abono(s) registrado(s) para esta cuenta en la fecha seleccionada (${_cxcFechaCorta(fechaObj)}), por un total de ${_cxcDinero(totalMismoDia)}.\n\nSi continuas se registrara otro abono el mismo dia.\n\nEstas seguro de aplicar este abono?`;
        if (!confirm(msg)) return;
    }

    const pagares = StorageService.get("pagaresSistema", []);
    const precioContadoReal = _cxcImporteContadoCuenta(cuenta) || Number(montoOriginal);
    const politicaAbono = politicaValidacion || _cxcEvaluarPoliticaPagoAnticipado(folio, montoAbonoInput);

    // 🛡️ CANDADO DE POLITICA: si este abono alcanza para cubrir el saldo NOMINAL
    // visible (y por lo tanto cerraria la cuenta), pero existe una politica de
    // pago anticipado vigente que exige un monto mayor (porque ya vencio el
    // periodo de contado y aplica el plan correspondiente a la antiguedad de la
    // venta), no se permite cerrar la cuenta por el monto nominal. El operador
    // debe capturar el monto de politica para liquidar, o un monto menor que
    // deje la cuenta como abono parcial (sin liquidar).
    if (
        politicaAbono?.aplica &&
        !politicaAbono.liquidaria &&
        montoAbonoInput >= Number(saldoActual || 0) - 0.01 &&
        montoAbonoInput < Number(politicaAbono.montoLiquidacion || 0) - 0.01
    ) {
        // 🔔 AVISO PUSH: el cliente va llegando a su último pago, pero
        // capturaron el saldo nominal (viejo) en vez del monto correcto por
        // política. Roberto necesita saber el monto real ANTES de que se
        // vuelva a intentar cobrar mal.
        if (typeof notificarBovedaAutorizacion === 'function') {
            notificarBovedaAutorizacion({
                tipo: 'prontoPagoMontoCorrecto',
                titulo: '🏁 Último pago — usar el monto con descuento',
                cuerpo: `Folio ${folio} (${_cxcNombreClienteVigente(cuenta)}): el saldo nominal es ${_cxcDinero(saldoActual)}, pero por política de pronto pago debe cobrarse ${_cxcDinero(politicaAbono.montoLiquidacion)}.`
            }).catch(() => {});
        }
        alert(`POLITICA DE PAGO ANTICIPADO\n\nEste abono cerraria el saldo visible de la cuenta (${_cxcDinero(saldoActual)}), pero ya vencio el periodo de contado: la politica exige ${_cxcDinero(politicaAbono.montoLiquidacion)} para liquidar anticipadamente.\n\nCaptura ${_cxcDinero(politicaAbono.montoLiquidacion)} para liquidar la cuenta, o un monto menor que NO la liquide (quedara como abono parcial).`);
        return;
    }

    if (politicaAbono?.aplica && politicaAbono.liquidaria) {
        const esContado1Mes = politicaAbono.tipo === 'contado_1_mes';
        const esEscalera = politicaAbono.tipo === 'escalera_vigente';
        // 🎟️ El beneficio se convierte en cupón SOLO para ventas nuevas (ver
        // CUPONES_FECHA_INICIO) -- las cuentas vigentes (vendidas antes) ya
        // traen una tasa más baja pactada; emitirles cupón encima afectaría
        // el margen de esas ventas viejas. Para esas, no hay cupón.
        // El % ya viene calculado DENTRO de politicaAbono.beneficio (ver
        // _cxcEvaluarPoliticaPagoAnticipado, regla flat) -- no se vuelve a
        // multiplicar aquí para no aplicar el porcentaje dos veces.
        // 🛡️ CORREGIDO: usaba new Date(cuenta.fechaVenta) crudo -- si la
        // fecha viene en formato "DD-MM-YYYY" (formato mexicano), new Date()
        // la lee al revés (mes/día invertidos). Este es el punto real donde
        // se decide si se emite el cupón -- un error aquí podía emitir
        // cupón a una cuenta vieja, o negarlo a una nueva, según cómo
        // cayera la fecha mal interpretada.
        const ventaEsNueva = _cxcFolioEsConsecutivoNuevo(cuenta.folio);
        const beneficioTxt = esContado1Mes
            ? `\n${_cxcEtqContado(politicaAbono)}: no genera cupón -- se cobra precio de contado real (sin intereses).`
            : esEscalera
            ? `\nVenta anterior a cupones: se cobra ${politicaAbono.escalera?.etapa === 'contado' ? 'el precio de contado real (primer mes)' : `el precio del plazo en el que va (${politicaAbono.escalera?.mesesTarifa} mes(es))`}. Saldo nominal: ${_cxcDinero(politicaAbono.saldoActual)}. Sin cupón.${politicaAbono.escalera?.origen === 'actual' ? '\n⚠️ Sin escalera propia guardada: monto estimado con tarifas actuales.' : ''}`
            : (politicaAbono.beneficio > 0.01
                ? (ventaEsNueva
                    ? `\nCupón por pago anticipado (${politicaAbono.porcentajeCupon}% del total financiado): ${_cxcDinero(politicaAbono.beneficio)}`
                    : `\nCuenta vigente (vendida antes del cambio a cupones) -- no genera cupón.`)
                : "");
        const excesoTxt = montoSobranteSaldoFavor > 0.01
            ? `\n\n⚠️ SOBRANTE: capturaste ${_cxcDinero(montoAbonoInput)}. La cuenta se liquida con ${_cxcDinero(politicaAbono.montoLiquidacion)} y los ${_cxcDinero(montoSobranteSaldoFavor)} restantes quedarán como SALDO A FAVOR de ${_cxcNombreClienteVigente(cuenta)} (no vence; lo puede usar en su próxima compra). A caja entran los ${_cxcDinero(montoAbonoInput)} completos.`
            : (montoAbonoInput > politicaAbono.montoLiquidacion + 0.01
                ? `\n\nCapturaste ${_cxcDinero(montoAbonoInput)}, pero se aplicara el monto correcto por politica.`
                : "");
        const encabezado = esContado1Mes
            ? `LIQUIDACION A PRECIO DE CONTADO (${_cxcEtqContado(politicaAbono).toUpperCase()})\n\nMonto a cobrar: ${_cxcDinero(politicaAbono.montoLiquidacion)}`
            : esEscalera
            ? `LIQUIDACION A PRECIO DEL PLAZO VIGENTE\n\nMonto a cobrar: ${_cxcDinero(politicaAbono.montoLiquidacion)}`
            : `LIQUIDACION DENTRO DEL PLAZO PACTADO\n\nMonto a cobrar (saldo nominal, sin descuento): ${_cxcDinero(politicaAbono.montoLiquidacion)}`;
        if (confirm(`${encabezado}${beneficioTxt}${excesoTxt}\n\nConfirmas liquidar la cuenta?`)) {
            montoFinal = politicaAbono.montoLiquidacion;
            liquidacionPorPolitica = true;
            cuponEmitido = (politicaAbono.beneficio > 0.01 && ventaEsNueva)
                ? _cxcEmitirCuponBeneficio(cuenta, folio, politicaAbono.beneficio, `Pago anticipado dentro de plazo (${politicaAbono.porcentajeCupon}% del total financiado)`)
                : null;
            // 🛡️ CORREGIDO: tipoPolitica se usaba más abajo sin declarar --
            // se declara aquí, junto con el resto del bloque que la usa.
            const tipoPolitica = esContado1Mes ? `${_cxcEtqContado(politicaAbono)} (precio de contado, sin cupón)` : (esEscalera ? 'Precio del plazo vigente (venta anterior a cupones, sin cupón)' : 'Pago dentro del plazo pactado');
            // 🆕 Monto condonado (sin cupón) para el Estado de Resultados:
            // el ingreso financiero de esta venta ya se contó completo desde
            // el día de la venta -- si no hay cupón, esta diferencia nunca
            // se va a cobrar y hay que dejar rastro para poder restarla.
            montoCondonadoPolitica = (!cuponEmitido) ? Math.max(0, Number(saldoActual || 0) - Number(politicaAbono.montoLiquidacion || 0)) : 0;
            motivoCondonacionPolitica = esContado1Mes
                ? `${_cxcEtqContado(politicaAbono)} liquidado a precio de contado (sin cupón)`
                : esEscalera
                ? `Venta anterior a cupones liquidada a ${politicaAbono.escalera?.etapa === 'contado' ? 'precio de contado (primer mes)' : `precio del plazo vigente (${politicaAbono.escalera?.mesesTarifa} mes(es))`}, sin cupón`
                : 'Cuenta vigente (de antes del cambio a cupones) liquidada dentro de plazo (sin cupón)';
            // 🔔 AVISO PUSH: confirma que el último pago quedó liquidado con
            // el descuento de pronto pago aplicado.
            if (typeof notificarBovedaAutorizacion === 'function') {
                notificarBovedaAutorizacion({
                    tipo: 'prontoPagoLiquidado',
                    titulo: '✅ Cuenta liquidada con descuento por pronto pago',
                    cuerpo: `Folio ${folio} (${_cxcNombreClienteVigente(cuenta)}): ${tipoPolitica}. Se aplicó ${_cxcDinero(politicaAbono.montoLiquidacion)}.${cuponEmitido ? ` Cupón ${cuponEmitido.codigo} emitido por ${_cxcDinero(cuponEmitido.montoOriginal)}.` : ''}`
                }).catch(() => {});
            }
            if (cuponEmitido) {
                alert(`Cuenta liquidada. Se emitió el cupón ${cuponEmitido.codigo} por ${_cxcDinero(cuponEmitido.montoOriginal)} a favor de ${cuponEmitido.clienteNombre}. Es saldo a favor aplicable en su próxima compra (contado, crédito o apartado) -- no es reembolsable en efectivo salvo autorización de admin. Vigente hasta el ${new Date(cuponEmitido.fechaVencimiento).toLocaleDateString('es-MX')}.`);
            }
        }
    }

    if (!liquidacionPorPolitica && politicaAbono?.liquidaria && montoAbonoInput >= Number(politicaAbono.saldoActual || saldoActual) - 0.01) {
        if (!confirm(`LIQUIDACION DE SALDO\n\nEste abono liquida el saldo vigente de la cuenta.\nCliente: ${_cxcNombreClienteVigente(cuenta)}\nFolio: ${folio}\nMonto: ${_cxcDinero(montoFinal)}\nDestino: ${etiqueta}\n\nConfirmas el abono?`)) return;
    } else if (!liquidacionPorPolitica) {
        if (!confirm(`RESUMEN DE ABONO\n\nCliente: ${_cxcNombreClienteVigente(cuenta)}\nFolio: ${folio}\nMonto: ${_cxcDinero(montoFinal)}\nDestino: ${etiqueta}\n\nConfirmas el abono?`)) return;
    }
    // 🚀 BÓVEDA DE CUARENTENA PARA ABONO
    const cuarentena = {
        id: Date.now() + Math.random(),
        folioCXC: folio,
        fechaCaptura: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : new Date().toLocaleDateString('es-MX'),
        fechaCapturaIso: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
        clienteNombre: _cxcNombreClienteVigente(cuenta),
        montoAbonado: montoFinal,
        estado: 'Pendiente',
        status: 'Pendiente',
        estatus: 'Pendiente',
        montoAbonoInput: montoAbonoInput,
        fechaAbonoRaw: fechaAbonoRaw,
        cuentaId: cuentaId,
        etiquetaCuenta: etiqueta,
        medioPago: medioPago,
        referenciaBancaria: referenciaTransferencia,
        grupoConciliacion,
        liquidacionPorPolitica: liquidacionPorPolitica,
        fechaAbonoIso: fechaAbonoIso,
        fechaAbonoStr: fechaAbonoStr,
        vendedorId: cuenta.vendedorId || null,
        // 🎟️ Si este abono liquidó la cuenta y generó un cupón, se guarda su
        // id aquí -- si el abono se corrige o se elimina después por
        // auditoría, hay que poder encontrar y anular ese cupón también.
        cuponEmitidoId: cuponEmitido?.id || null,
        // 🆕 Igual para la condonación sin cupón -- el monto y motivo viajan
        // hasta ejecutarAbonoAutorizadoReal, que es donde se registra de
        // verdad (solo si el abono realmente se aplica, no si se rechaza).
        montoCondonadoPolitica: montoCondonadoPolitica,
        motivoCondonacionPolitica: motivoCondonacionPolitica,
        // 💰 Sobrante que queda como saldo a favor (solo si la liquidación por política se confirmó).
        montoSobrante: liquidacionPorPolitica ? montoSobranteSaldoFavor : 0
    };

    // 🛡️ Se ESPERA a que la nube confirme el envío (o a que el abono quede en la cola de salida
    // del dispositivo, que se reintenta sola). Antes pushAtomo se disparaba sin esperar ni revisar
    // el resultado: si la subida fallaba, la bitácora igual decía "enviado a la bóveda", se
    // imprimía el recibo y el abono se perdía (caso Hiali, 24-nov-2026).
    let bloquearTicketPorNube = false;
    if (!esDirecto) {
        if (window._enviandoAbonoBoveda) return; // doble toque mientras se confirma el envío
        window._enviandoAbonoBoveda = true;
        const _clienteAviso = _cxcNombreClienteVigente(cuenta);
        const _avisoBoveda = {
            tipo: 'abono',
            id: `abono-${cuarentena.id}`,
            titulo: 'Abono pendiente en Boveda',
            cuerpo: `${_clienteAviso} - ${_cxcDinero(montoFinal)}`,
            folio,
            cliente: _clienteAviso,
            monto: montoFinal
        };
        let envioBoveda;
        try {
            envioBoveda = await StorageService.pushAtomo("abonosPendientes", cuarentena, { aviso: _avisoBoveda });
        } catch (errEnvio) {
            console.error('Error al enviar el abono a la bóveda:', errEnvio);
            envioBoveda = { subioANube: false, error: errEnvio };
        } finally {
            window._enviandoAbonoBoveda = false;
        }
        const llegoABoveda = !!(envioBoveda?.subioANube || envioBoveda?.soloLocal);
        bloquearTicketPorNube = !llegoABoveda;
        if (window.AuditService?.log) {
            window.AuditService.log({
                accion: llegoABoveda ? 'BOVEDA_ABONO_PENDIENTE' : 'BOVEDA_ABONO_EN_COLA',
                modulo: 'CxC',
                entidad: 'abono',
                entidadId: folio,
                detalle: llegoABoveda
                    ? `Abono enviado a la bóveda de autorizaciones`
                    : `Abono capturado pero NO llegó a la nube: quedó en la cola de este dispositivo`,
                monto: montoFinal,
                severidad: 'riesgo',
                datos: {
                    clienteNombre: _clienteAviso,
                    cuentaId: cuentaId,
                    etiquetaCuenta: etiqueta,
                    medioPago,
                    estatus: 'Pendiente',
                    subioANube: llegoABoveda,
                    ...(llegoABoveda ? {} : {
                        encoladoEnDispositivo: !!envioBoveda?.encolado,
                        motivoFalla: String(envioBoveda?.error?.message || '')
                    })
                }
            });
        }
        // Si no llegó, el aviso a Auditoría se retiene: la cola lo dispara cuando el abono por fin llegue.
        if (llegoABoveda && typeof window.notificarBovedaAutorizacion === 'function') {
            window.notificarBovedaAutorizacion(_avisoBoveda);
        }
    }

    // SIMULAMOS EN MEMORIA PARA EL TICKET PROVISIONAL
    let _pagaresDelFolio = pagares.filter(p => p.folio === folio && (p.estado === "Pendiente" || p.estado === "Parcial")).sort((a, b) => new Date(a.fechaVencimiento) - new Date(b.fechaVencimiento));
    let _montoRestante = montoFinal;
    const _pagaresCubiertos = [];
    let _pagareParcial = null;

    for (const pag of _pagaresDelFolio) {
        const _n = (pag.estado === 'Parcial') ? Math.max(0, pag.monto - (pag.montoAbonado || 0)) : pag.monto;
        if (_montoRestante >= _n - 0.01) { _pagaresCubiertos.push({ ...pag }); _montoRestante -= _n; } 
        else { if (_montoRestante > 0.01) { _pagareParcial = { ...pag, montoAplicado: _montoRestante }; } break; }
    }
    const saldoPagaresAntes = pagares.filter(p => p.folio === folio && (p.estado === 'Pendiente' || p.estado === 'Parcial')).reduce((s, p) => s + (p.estado === 'Parcial' ? Math.max(0, p.monto - (p.montoAbonado||0)) : p.monto), 0);
    const saldoMoratoriosAntes = _cxcTotalMoratoriosPendientes(cuenta);
    const excedenteParaMoratorios = Math.max(0, montoFinal - saldoPagaresAntes);
    let nuevoSaldoReal = Math.max(0, saldoPagaresAntes - montoFinal) + Math.max(0, saldoMoratoriosAntes - excedenteParaMoratorios);
    if (liquidacionPorPolitica) nuevoSaldoReal = 0;

    const _pagaresRestantes = pagares.filter(p => p.folio === folio && (p.estado === "Pendiente" || p.estado === "Parcial")).map(p => {
        if (_pagaresCubiertos.find(pc => pc.id === p.id) || liquidacionPorPolitica) return { ...p, estado: "Pagado" };
        if (_pagareParcial && p.id === _pagareParcial.id) return { ...p, estado: "Parcial" };
        return p;
    }).filter(p => p.estado !== "Pagado");

    const _pagaresCubiertosTicket = [..._pagaresCubiertos];
    if (_pagareParcial) _pagaresCubiertosTicket.push({ ..._pagareParcial, parcial: true });

    let procesoOk = true;
    let ticketEmitido = false;
    try {
        if (esDirecto) {
            const aplicado = await window.ejecutarAbonoAutorizadoReal(cuarentena);
            if (aplicado === false) throw new Error("El abono directo no fue aplicado por el ejecutor.");
        }

        // 'cuenta' es la versión pre-abono (todavía no se le hizo push a este abono),
        // así que su .abonos refleja el historial ANTES de este pago.
        // 🛡️ CORRECCIÓN: se usa orden cronológico real (_cxcAbonoAnteriorYNumero),
        // no la posición en el arreglo — ver comentario junto a esa función.
        const _abonosPreviosVigentes = (cuenta.abonos || []).filter(_cxcAbonoVigente);
        const { abonoAnterior: _abonoAnterior, numeroDePago: _numeroDePago } =
            _cxcAbonoAnteriorYNumero(_abonosPreviosVigentes, fechaAbonoIso);

        // 🛡️ CORRECCIÓN: "deuda inicial" NO es precioContadoReal - enganche.
        // precioContadoReal es el precio DE CONTADO (sin intereses), útil para
        // la política de pago anticipado, pero NO es lo que realmente se
        // financió a crédito. El monto real financiado (con intereses si el
        // plan los aplica) es cuenta.plan.total o, si no hay plan, saldoOriginal
        // — mismo criterio que ya usa _cancelRecalcularCredito() en ventas.js.
        const deudaInicialReal = Number(
            cuenta.plan?.total || cuenta.saldoOriginal || (precioContadoReal - Number(cuenta.engancheRecibido || cuenta.enganche || 0))
        );

        ticketEmitido = bloquearTicketPorNube ? false : generarTicketAbonoTermico({
        folio,
        cliente: { nombre: _cxcNombreClienteVigente(cuenta), telefono: cuenta.telefono || '', direccion: cuenta.direccion || '' },
        montoAbono: montoFinal,
        saldoAnterior: saldoPagaresAntes + saldoMoratoriosAntes,
        nuevoSaldo: Math.max(0, nuevoSaldoReal),
        fecha: fechaAbonoStr, 
        metodoCobro: medioPago,
        cuentaDestino: esDirecto ? etiqueta : etiqueta + " (Pendiente Aut.)",
        pagaresCubiertos: _pagaresCubiertosTicket,
        pagaresRestantes: _pagaresRestantes,
        articulos: cuenta.articulos || [],
        totalVenta: precioContadoReal,
        enganche: Number(cuenta.engancheRecibido || cuenta.enganche || 0),
        deudaInicial: deudaInicialReal,
        abonoAnterior: _abonoAnterior ? { monto: Number(_abonoAnterior.monto || 0), fecha: _abonoAnterior.fecha || '' } : null,
        numeroDePago: _numeroDePago,
        cuponEmitido,
        liquidacionPorPolitica,
        montoCondonadoPolitica
        });
    } catch (err) {
        procesoOk = false;
        console.error("Error procesando/ticket de abono:", err);
        alert("Hubo un problema durante el proceso del abono o al emitir el ticket. Revisa el estado de cuenta antes de repetirlo.");
    }

    document.querySelector('[data-modal="abono-avanzado"]')?.remove();
    if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
    if (typeof renderAbonosDirectos === 'function') renderAbonosDirectos();
    if (typeof renderCuentasIncobrables === 'function') renderCuentasIncobrables();
    if (typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
    if (!procesoOk) return;
    if (bloquearTicketPorNube) {
        alert(`⚠️ ABONO SIN CONFIRMAR EN LA NUBE\n\nEl abono de ${_cxcDinero(montoFinal)} (folio ${folio}) quedó guardado SOLO en este dispositivo. Se enviará solo a la bóveda de autorizaciones en cuanto haya conexión.\n\nNO se imprimió el ticket. NO entregues recibo hasta que el abono aparezca en la bóveda de autorizaciones.`);
        return;
    }
    if (!ticketEmitido) {
        alert(esDirecto
            ? "Abono directo aplicado correctamente, pero el navegador bloqueo el ticket. Habilita ventanas emergentes y reimprimelo desde el estado de cuenta."
            : "Abono enviado a autorizacion, pero el navegador bloqueo el ticket provisional. Habilita ventanas emergentes y reimprimelo desde el estado de cuenta.");
        return;
    }
    if (esDirecto) {
        if (procesoOk) alert("Abono directo aplicado correctamente. El ticket fue emitido.");
        return;
    }
    alert(`⏳ ABONO EN CUARENTENA\\n\\nEl ticket provisional se emitió, pero el ingreso a caja requiere Autorización de un Administrador.`);
}

// 🚀 EJECUTOR REAL: Llamado desde el Panel de Autorizaciones
window.ejecutarAbonoAutorizadoReal = async function(a) {
    if (!a || String(a.estado || '').toLowerCase().includes('cancel')) {
        alert("Este abono pendiente fue cancelado o ya no es valido.");
        return false;
    }

    const _folioGuard = a.folioApartado || a.folioCXC || '';
    const _montoGuard = Number(a.montoAbonado || a.monto || 0);
    const _fechaGuard = String(a.fechaAbonoIso || a.fecha || '').slice(0, 10);

    // ── CAPA 0: Lista local de IDs ya aprobados ────────────────────────────
    // Esta lista empieza con "_" → StorageService NUNCA la sube ni la baja de
    // Firebase. Sobrevive a cualquier syncAll() con datos viejos de la nube.
    // Es la barrera definitiva contra dobles autorizaciones por conflicto de sync.
    //
    // 🩹 AUTO-SANACIÓN: esta lista es local al dispositivo y por lo tanto NO
    // se revierte cuando se restaura un backup (que solo toca las colecciones
    // sincronizadas). Si el ID quedó marcado como aprobado aquí pero los datos
    // reales (cuentasPorCobrar / apartados) NO tienen ese abono aplicado —por
    // ejemplo, tras restaurar un backup anterior a esa aprobación—, la marca
    // local quedó obsoleta. En ese caso la depuramos y dejamos continuar en
    // vez de bloquear con un falso "ya autorizado".
    const _idsAprobados = StorageService.get('_idsAprobadosLocal', []);
    const _idOp = String(a.idCuarentena || a.id || a.idOperacion || '');
    if (_idOp && _idsAprobados.includes(_idOp)) {
        const _yaAplicadoReal = (() => {
            if (a && (a.tipo === 'apartado' || a.origen === 'apartados' || a.folioApartado)) {
                const _ap = StorageService.get("apartados", []).find(ap => ap.folio === _folioGuard);
                return !!(_ap && (_ap.abonos || []).some(ab =>
                    String(ab.idOperacion || ab.idCuarentena || ab.id || '') === _idOp
                ));
            }
            const _cta = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === _folioGuard);
            return !!(_cta && (_cta.abonos || []).some(ab =>
                String(ab.idOperacion || ab.idCuarentena || ab.id || '') === _idOp
            ));
        })();

        if (_yaAplicadoReal) {
            alert("⚠️ Este abono ya fue autorizado anteriormente en este dispositivo.\n\nNo se duplicará.");
            return false;
        }

        // Falso positivo: la marca local quedó huérfana (probablemente por un
        // restore de backup). La limpiamos y dejamos que el flujo continúe.
        console.warn(`[CxC] _idsAprobadosLocal tenía el ID ${_idOp} marcado como aprobado, pero no está aplicado en los datos reales (folio ${_folioGuard}). Se depura la marca local y se permite la autorización.`);
        StorageService.set('_idsAprobadosLocal', _idsAprobados.filter(id => id !== _idOp));
    }
    // ──────────────────────────────────────────────────────────────────────
    if (a && (a.tipo === 'apartado' || a.origen === 'apartados' || a.folioApartado)) {
        const folioApartado = a.folioApartado || a.folioCXC;
        const apartadoGuard = StorageService.get("apartados", []).find(ap => ap.folio === folioApartado);
        if (!apartadoGuard || String(apartadoGuard.estado || '').toLowerCase().includes('cancel')) {
            alert("No se puede aplicar el abono porque el apartado no existe o esta cancelado.");
            return false;
        }
        const _idGuard = String(a.idCuarentena || a.id || a.idOperacion || '');
        const yaExisteApartado = _idGuard && (apartadoGuard.abonos || []).some(ab =>
            String(ab.idOperacion || ab.idCuarentena || ab.id || '') === _idGuard
        );
        if (yaExisteApartado) {
            alert("Este abono ya aparece aplicado en el apartado. No se duplicara.");
            return false;
        }
        if (typeof window.registrarAbonoApartado === 'function') {
            const aplicado = await window.registrarAbonoApartado(
                folioApartado,
                a.montoAbonado,
                a.fechaAbonoIso,
                a.cuentaId,
                a.etiquetaCuenta,
                { imprimir: false, silencioso: true, idOperacion: a.idCuarentena || a.id || a.idOperacion }
            );
            if (!aplicado) {
                alert("No se pudo aplicar el abono del apartado. Revisa que el apartado exista y que el monto no exceda el saldo pendiente.");
                return false;
            }
            return true;
        }

        alert("No está disponible el módulo de Apartados para aplicar este abono.");
        return false;
    }

    const cuentaGuard = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === _folioGuard);
    if (!cuentaGuard || String(cuentaGuard.estado || '').toLowerCase().includes('cancel')) {
        alert("No se puede aplicar el abono porque la cuenta por cobrar no existe o esta cancelada.");
        return false;
    }
    const estadoCuentaGuard = typeof window._calcularEstadoCuenta === 'function' ? window._calcularEstadoCuenta(_folioGuard) : null;
    const saldoVigenteGuard = Number(estadoCuentaGuard?.saldoTotal ?? cuentaGuard.saldoActual ?? 0);
    const politicaGuardSiempre = typeof _cxcEvaluarPoliticaPagoAnticipado === 'function'
        ? _cxcEvaluarPoliticaPagoAnticipado(_folioGuard, _montoGuard)
        : null;
    const politicaGuard = a.liquidacionPorPolitica ? politicaGuardSiempre : null;

    // 🛡️ CANDADO DE POLITICA (Boveda): aunque el abono en cuarentena no haya
    // sido marcado como "liquidacion por politica" al capturarse, si al
    // autorizarlo cierra el saldo vigente y existe una politica de pago
    // anticipado vigente que exige un monto mayor, Auditoria no debe
    // aprobarlo por el monto nominal.
    if (
        !a.liquidacionPorPolitica &&
        politicaGuardSiempre?.aplica &&
        !politicaGuardSiempre.liquidaria &&
        _montoGuard >= saldoVigenteGuard - 0.01 &&
        _montoGuard < Number(politicaGuardSiempre.montoLiquidacion || 0) - 0.01
    ) {
        alert(`No se puede autorizar este abono por el monto nominal.\n\nEste abono (${_cxcDinero(_montoGuard)}) cerraria el saldo visible (${_cxcDinero(saldoVigenteGuard)}), pero la politica de pago anticipado exige ${_cxcDinero(politicaGuardSiempre.montoLiquidacion)} para liquidar esta cuenta.\n\nRechaza este abono y solicita que se capture de nuevo por el monto correcto de politica.`);
        return false;
    }
    const maximoPermitidoGuard = Math.max(
        saldoVigenteGuard,
        Number(politicaGuard?.montoLiquidacion || 0)
    );
    if (_montoGuard > maximoPermitidoGuard + 0.01) {
        alert(`No se puede aplicar el abono porque excede el saldo vigente o el monto correcto por politica.\n\nAbono: ${_cxcDinero(_montoGuard)}\nSaldo vigente: ${_cxcDinero(saldoVigenteGuard)}\nPolitica: ${_cxcDinero(politicaGuard?.montoLiquidacion || saldoVigenteGuard)}`);
        return false;
    }
    const _idGuardCredito = String(a.idCuarentena || a.id || a.idOperacion || '');
    const yaExisteCredito = _idGuardCredito && (cuentaGuard.abonos || []).some(ab =>
        String(ab.idOperacion || ab.idCuarentena || ab.id || '') === _idGuardCredito
    );
    if (yaExisteCredito) {
        alert("Este abono ya aparece aplicado en el credito. No se duplicara.");
        return false;
    }

    // 🛡️ Antes esta función leía pagarés/cuenta LOCALES, calculaba el nuevo
    // estado, y subía los arreglos completos con StorageService.set(). Eso
    // es seguro entre CLIENTES distintos (cada folio ya es su propio
    // documento), pero si dos dispositivos aplicaban un abono a la MISMA
    // cuenta casi al mismo tiempo, el que terminaba de subir su .set() al
    // final podía pisar por completo el documento de esa cuenta, perdiendo
    // el abono que el otro dispositivo acababa de aplicar. Ahora los
    // pagarés y la cuenta se leen FRESCOS (desde el servidor, dentro de una
    // transacción real) justo antes de escribir, así que sin importar qué
    // tan vieja sea la copia local de este dispositivo, nunca se pisa un
    // cambio que otro dispositivo ya aplicó.
    const _idsPagaresCandidatos = StorageService.get("pagaresSistema", [])
        .filter(p => p.folio === a.folioCXC)
        .map(p => p.id);

    const cuentaLocalFallback = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === a.folioCXC);
    if (!cuentaLocalFallback) {
        alert("No se encontro la cuenta por cobrar para aplicar el abono.");
        return false;
    }
    // 🛡️ Respaldo local por si el documento individual de algún pagaré nunca
    // se creó en Firestore (mismo hueco de sincronización que en la cuenta,
    // ver más abajo) — así ese pagaré no se cae silenciosamente de la lista
    // que procesa el abono.
    const _pagaresLocalesPorId = {};
    StorageService.get("pagaresSistema", []).forEach(p => { if (p && p.id !== undefined) _pagaresLocalesPorId[String(p.id)] = p; });

    // 🛡️ Confirmamos el ingreso a caja ANTES de dar por aplicado el abono.
    // Si _ingresarCuenta falla (p. ej. cuentaId inexistente), el abono NUNCA
    // se marca en la cuenta ni se descuenta el saldo — nada queda escrito.
    if (typeof window._ingresarCuenta !== 'function') {
        alert("No se pudo registrar el abono: el módulo de caja no está disponible. Nada se aplicó.");
        return false;
    }
    const _ingresoOk = window._ingresarCuenta({ monto: a.montoAbonado, cuentaId: a.cuentaId, etiqueta: a.etiquetaCuenta, concepto: `Abono a ${a.clienteNombre || ''} - ${a.folioCXC}`, referencia: `ABONO-${a.folioCXC}`, fecha: a.fechaAbonoIso, idOperacion: a.idCuarentena || a.id || a.idOperacion || null, grupoConciliacion: a.grupoConciliacion || '', referenciaBancaria: a.referenciaBancaria || '', foliosGrupo: a.grupoConciliacion ? [a.folioCXC] : [] });
    if (!_ingresoOk) {
        alert(`No se pudo registrar el ingreso a caja para la cuenta "${a.etiquetaCuenta || a.cuentaId || 'destino'}".\n\nEl abono NO se aplicó a la cuenta por cobrar (nada se guardó). Verifica que esa cuenta de efectivo/banco exista y vuelve a intentar.`);
        return false;
    }

    const _idOperacionAbono = String(a.idCuarentena || a.id || a.idOperacion || '');
    const lecturas = [
        { tabla: 'cuentasPorCobrar', clave: a.folioCXC },
        ..._idsPagaresCandidatos.map(id => ({ tabla: 'pagaresSistema', clave: id }))
    ];

    let resultadoTx;
    try {
        resultadoTx = await StorageService.transaccionRegistros(lecturas, (frescos) => {
            // 🛡️ Si el documento individual de esta cuenta nunca se creó en
            // Firestore (cuentas capturadas sin conexión, o cualquier otro
            // hueco de sincronización — NO es un caso "rarísimo" de carrera,
            // ya se confirmó en producción para el equivalente de apartados),
            // frescos[...] viene null aunque la cuenta sí exista de verdad.
            // Antes esto abortaba con `return null`, y como esta función NO
            // vuelve a leer resultadoTx.cuentaAct más abajo (solo revisa
            // resultadoTx?.yaAplicado, que con null da undefined/falsy), el
            // resultado era el peor de los dos: sin ningún error visible, la
            // función seguía de largo, marcaba el abono como aprobado y
            // devolvía true — el dinero entraba a caja pero el saldo del
            // cliente JAMÁS se actualizaba, sin ninguna alerta que lo
            // delatara. Usamos la cuenta local ya validada arriba como base
            // en vez de abortar.
            const cuentaFresca = frescos[`cuentasPorCobrar:${a.folioCXC}`] || cuentaLocalFallback;

            // Idempotencia final, con el dato más fresco posible: si este
            // idOperacion ya está aplicado en el servidor (otro dispositivo
            // ganó la carrera), no lo volvemos a aplicar.
            const yaAplicadoFresco = _idOperacionAbono && (cuentaFresca.abonos || []).some(ab =>
                String(ab.idOperacion || ab.idCuarentena || ab.id || '') === _idOperacionAbono
            );
            if (yaAplicadoFresco) return { escrituras: [], resultado: { yaAplicado: true } };

            const pagaresDelFolioFrescos = _idsPagaresCandidatos
                .map(id => frescos[`pagaresSistema:${id}`] || _pagaresLocalesPorId[String(id)])
                .filter(p => p && p.folio === a.folioCXC);

            const pendientesOrdenados = pagaresDelFolioFrescos
                .filter(p => p.estado === "Pendiente" || p.estado === "Parcial")
                .sort((x, y) => new Date(x.fechaVencimiento) - new Date(y.fechaVencimiento));

            let montoRestante = a.montoAbonado;
            const cubiertos = [];
            let parcial = null;
            // 🛡️ Si esta es una liquidación por política (precio de contado
            // real / liquidación dentro de plazo), el monto del abono ya fue
            // calculado para CERRAR la cuenta -- no se reparte contra pagarés
            // nominales, porque casi nunca cuadra exacto contra ellos (la
            // política cobra MENOS que la suma nominal de pagarés restantes).
            // Repartir aquí dejaba el último pagaré como "Parcial" con un
            // residuo (el descuadre entre el monto de política y el nominal),
            // en vez de cerrarse por completo -- ver bug histórico: dejó
            // $220 sueltos en la cuenta de un cliente que sí liquidó.
            if (!a.liquidacionPorPolitica) {
                for (const pag of pendientesOrdenados) {
                    const montoNecesario = (pag.estado === 'Parcial') ? Math.max(0, pag.monto - (pag.montoAbonado || 0)) : pag.monto;
                    if (montoRestante >= montoNecesario - 0.01) { cubiertos.push(pag); montoRestante -= montoNecesario; }
                    else { if (montoRestante > 0.01) { parcial = { ...pag, montoAplicado: montoRestante }; montoRestante = 0; } break; }
                }
            }

            const pagaresEscritura = [];
            pagaresDelFolioFrescos.forEach(p => {
                // 🛡️ La liquidación por política tiene PRIORIDAD sobre el
                // reparto nominal -- cualquier pagaré que siga pendiente o
                // parcial se cancela de golpe, sin importar si el monto del
                // abono lo hubiera dejado "a medias" en el reparto normal.
                if (a.liquidacionPorPolitica && (p.estado === "Pendiente" || p.estado === "Parcial")) {
                    pagaresEscritura.push({ tabla: 'pagaresSistema', clave: p.id, data: { ...p, estado: "Cancelado", nota: "Liquidado por política" } });
                } else if (cubiertos.find(pc => pc.id === p.id)) {
                    pagaresEscritura.push({ tabla: 'pagaresSistema', clave: p.id, data: { ...p, estado: "Pagado", fechaAbono: a.fechaAbonoStr, montoAbonado: p.monto } });
                } else if (parcial && p.id === parcial.id) {
                    pagaresEscritura.push({ tabla: 'pagaresSistema', clave: p.id, data: { ...p, estado: "Parcial", fechaAbono: a.fechaAbonoStr, montoAbonado: (p.montoAbonado || 0) + parcial.montoAplicado } });
                }
            });

            // Copia mutable de la cuenta fresca para aplicar el abono y los moratorios.
            const cuentaAct = { ...cuentaFresca, abonos: [...(cuentaFresca.abonos || [])] };
            cuentaAct.abonos.push({ ...(Number(a.montoSobrante || 0) > 0.01 ? { cuponSobranteId: `cupon_sobrante_${_idOperacionAbono}`, montoSobrante: Number(a.montoSobrante) } : {}), idOperacion: _idOperacionAbono || null, fecha: a.fechaAbonoStr, fechaAbonoIso: a.fechaAbonoIso, monto: a.montoAbonado, cuentaId: a.cuentaId, medioPago: a.medioPago, etiquetaCuenta: a.etiquetaCuenta, referenciaBancaria: a.referenciaBancaria || '', grupoConciliacion: a.grupoConciliacion || '', vendedorId: a.vendedorId || null, cuponEmitidoId: a.cuponEmitidoId || null });
            _cxcAplicarPagoAMoratorios(cuentaAct, montoRestante);

            // ⛔➡️✅ Un abono aplicado saca la cuenta de "incobrable": vuelve a cobranza normal
            // (proyecciones, moratorios, recordatorios). Pasa por aquí tanto el abono directo del
            // admin como el que se autoriza desde la Bóveda, así que cubre a todos los flujos.
            let infoIncobrable = null;
            if (cuentaAct.incobrable === true) {
                infoIncobrable = { motivo: cuentaAct.incobrableMotivo || '', fecha: cuentaAct.incobrableFecha || null, por: cuentaAct.incobrablePor || '' };
                delete cuentaAct.incobrable;
                delete cuentaAct.incobrableFecha;
                delete cuentaAct.incobrableMotivo;
                delete cuentaAct.incobrablePor;
            }

            // Saldo pendiente tras esta escritura: pagarés que sigan
            // pendientes/parciales DESPUÉS de aplicar los cambios de arriba,
            // más los pagarés del folio que ya venían así y no se tocaron.
            const estadoPorId = {};
            pagaresEscritura.forEach(e => { estadoPorId[e.data.id] = e.data; });
            const pagaresFinales = pagaresDelFolioFrescos.map(p => estadoPorId[p.id] || p);
            let nuevoSaldoReal = pagaresFinales
                .filter(p => p.estado === 'Pendiente' || p.estado === 'Parcial')
                .reduce((s, p) => s + (p.estado === 'Parcial' ? Math.max(0, (p.monto || 0) - (p.montoAbonado || 0)) : (p.monto || 0)), 0);
            nuevoSaldoReal += _cxcTotalMoratoriosPendientes(cuentaAct);

            cuentaAct.saldoActual = nuevoSaldoReal;
            if (nuevoSaldoReal <= 0.01) { cuentaAct.estado = "Saldado"; cuentaAct.saldoActual = 0; }

            return {
                escrituras: [{ tabla: 'cuentasPorCobrar', clave: a.folioCXC, data: cuentaAct }, ...pagaresEscritura],
                resultado: { yaAplicado: false, cuentaAct, reactivadaDeIncobrable: !!infoIncobrable, infoIncobrable }
            };
        });
        // El pago más reciente del cliente cambió: el semáforo de sus demás folios debe recalcularse ya, no esperar la caché.
        try { window.CobranzaRiskService?.invalidarCacheClientes?.(); } catch (_) { /* no bloquea el abono */ }
    } catch (e) {
        // 🛡️ El dinero YA entró a caja (_ingresarCuenta arriba tuvo éxito),
        // pero la actualización de la cuenta por cobrar / pagarés falló al
        // subir a Firebase (p. ej. sin conexión en el momento exacto). Esto
        // deja el abono aplicado en caja pero NO reflejado en el saldo del
        // cliente — se avisa explícitamente para que se revise a mano en vez
        // de fallar en silencio.
        console.error('Error al aplicar abono (cuenta/pagarés):', e);
        alert(`⚠️ El dinero SÍ se registró en caja, pero no se pudo actualizar el saldo de la cuenta por cobrar (falló la sincronización). Revisa manualmente la cuenta "${a.folioCXC}" y reintenta si el saldo no bajó.`);
        return false;
    }

    if (!resultadoTx) {
        // 🛡️ Red de seguridad adicional: con el fallback de arriba esto ya
        // no debería pasar, pero si por cualquier otra razón no prevista
        // transaccionRegistros no devolviera resultado, antes esto pasaba
        // COMPLETAMENTE INADVERTIDO (ver comentario arriba: sin este chequeo,
        // la función seguía de largo y devolvía true sin haber actualizado
        // el saldo del cliente). Ahora se avisa explícitamente en vez de
        // fallar en silencio.
        console.error('transaccionRegistros no devolvió resultado al aplicar abono de cuenta por cobrar, folio:', a.folioCXC);
        alert(`⚠️ El dinero SÍ se registró en caja, pero no se pudo confirmar la actualización de la cuenta "${a.folioCXC}". Revisa manualmente antes de reintentar — no vuelvas a autorizar este mismo abono.`);
        return false;
    }

    if (resultadoTx.yaAplicado) {
        // Otro dispositivo ya había aplicado este mismo abono a la cuenta.
        // El dinero de ESTE intento ya entró a caja arriba: se avisa para
        // que se concilie manualmente (no se descontará dos veces del saldo
        // del cliente, pero puede haber un ingreso de caja duplicado).
        alert("Este abono ya fue aplicado a la cuenta por otro dispositivo justo antes. El dinero de este intento sí quedó registrado en caja — revisa que no haya quedado un ingreso duplicado.");
        return false;
    }

    if (resultadoTx.reactivadaDeIncobrable) {
        const _inf = resultadoTx.infoIncobrable || {};
        if (window.AuditService?.log) {
            window.AuditService.log({
                accion: 'INCOBRABLE_REVERTIDO', modulo: 'CxC', entidad: 'cuenta', entidadId: a.folioCXC,
                detalle: `Cuenta ${a.folioCXC} salió de incobrable al aplicarse un abono de ${_cxcDinero(a.montoAbonado)}.`,
                severidad: 'info', datos: { motivoOriginal: _inf.motivo, marcadaEl: _inf.fecha, marcadaPor: _inf.por, idOperacion: _idOperacionAbono, monto: a.montoAbonado }
            });
        }
        ['renderCuentasIncobrables', 'renderCuentasXCobrar', 'renderAbonosDirectos'].forEach(fn => {
            try { if (typeof window[fn] === 'function') window[fn](); } catch (e) {}
        });
        alert(`ℹ️ La cuenta ${a.folioCXC} estaba marcada como incobrable.\nCon este abono volvió a cobranza normal.`);
    }

    if (typeof window.registrarComisionAbono === 'function' && a.vendedorId) {
        // 📥 Comisión por abono (vendedores.js): tabla propia, aparte de la comisión de venta.
        window.registrarComisionAbono(a.folioCXC, a.montoAbonado, a.vendedorId, {
            idOperacion: _idOperacionAbono,
            fechaIso: a.fechaAbonoIso,
            clienteNombre: a.clienteNombre
        });
    }

    // 🆕 Registrar la condonación (si la hay) SOLO ahora que el abono ya se
    // aplicó de verdad -- no en el momento de capturarlo, para no dejar un
    // registro huérfano si el abono se llega a rechazar en la Bóveda.
    if (a.liquidacionPorPolitica && Number(a.montoCondonadoPolitica || 0) > 0.01) {
        _cxcRegistrarCondonacionPolitica(
            resultadoTx.cuentaAct || resultadoTx.resultado?.cuentaAct || { clienteId: null, clienteNombre: a.clienteNombre },
            a.folioCXC,
            a.montoCondonadoPolitica,
            a.motivoCondonacionPolitica,
            a.fechaAbonoIso
        );
    }

    // 💰 Sobrante: el abono ya se aplicó por el monto de política; la diferencia entra a caja y queda como saldo a favor.
    if (Number(a.montoSobrante || 0) > 0.01) {
        _cxcRegistrarSobranteSaldoFavor(a, resultadoTx.cuentaAct || resultadoTx.resultado?.cuentaAct || null, _idOperacionAbono);
    }

    // ── Marcar como aprobado en la lista local persistente ────────────────
    if (_idOp) {
        const lista = StorageService.get('_idsAprobadosLocal', []);
        if (!lista.includes(_idOp)) {
            lista.push(_idOp);
            // Mantener solo los últimos 2000 IDs para no crecer indefinidamente
            StorageService.set('_idsAprobadosLocal', lista.slice(-2000));
        }
    }
    // ──────────────────────────────────────────────────────────────────────

    return true;
};

function generarTicketAbonoTermico(datosAbono) {
    const { folio, folioAbono, fecha, cliente, montoAbono, saldoAnterior, nuevoSaldo,
        pagaresRestantes, etiquetaCuenta, cuentaDestino, empresa, articulos, totalVenta, enganche, metodoCobro,
        abonoAnterior, numeroDePago, deudaInicial, cuponEmitido, liquidacionPorPolitica, montoCondonadoPolitica } = datosAbono;

    // Fallback (totalVenta - enganche) solo para llamadas viejas que no pasen
    // deudaInicial explícito: es incorrecto si la cuenta tiene intereses,
    // porque totalVenta ahí es el precio de CONTADO, no el monto financiado.
    const deudaInicialFinal = deudaInicial != null ? Number(deudaInicial) : Math.max(0, Number(totalVenta || 0) - Number(enganche || 0));

    const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    const dineroFmt = v => '$' + Number(v).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const restantes = pagaresRestantes || [];
    const hoy = new Date();
    const vencidos = restantes.filter(p => new Date(p.fechaVencimiento) < hoy);
    
    let mensajeEstado = '';
    let mensajeClase = 'mensaje-ok';
    if (nuevoSaldo <= 0.01) {
        const provisional = /pendiente aut/i.test(String(cuentaDestino || etiquetaCuenta || ''))
            ? '<small>Recibo provisional: sujeto a autorización</small>' : '';
        mensajeEstado = `✔ CUENTA LIQUIDADA<small>Gracias por su compromiso, ${esc(cliente.nombre)}. ¡Hasta pronto!</small>${provisional}`;
        mensajeClase = 'liquidada';
    } else if (vencidos.length > 0) {
        const montoVencido = vencidos.reduce((s, p) => s + p.monto, 0);
        mensajeEstado = `Le recordamos amablemente que tiene ${vencidos.length} pago(s) con fecha vencida por un total de ${dineroFmt(montoVencido)}. Le agradecemos su pronta atención. 🙏`;
        mensajeClase = 'mensaje-atraso';
    } else {
        mensajeEstado = `¡Gracias por su pago puntual! Está al corriente con sus pagos. ✅`;
        mensajeClase = 'mensaje-ok';
    }

    // 🏆 Beneficio por pago anticipado: cuando se liquida con precio de política (sin cupón)
    // el cliente debe ver claramente cuánto ahorró.
    const ahorroPolitica = Number(montoCondonadoPolitica || 0);
    const beneficioLiquidacionHTML = (nuevoSaldo <= 0.01 && liquidacionPorPolitica && ahorroPolitica > 0.01 && !cuponEmitido) ? `
        <div class="beneficio">
            <div class="negrita">💸 PAGO ANTICIPADO</div>
            <div>Su saldo era <b>${dineroFmt(Number(montoAbono || 0) + ahorroPolitica)}</b></div>
            <div>Usted pagó <b>${dineroFmt(montoAbono)}</b></div>
            <div class="ahorro">¡AHORRÓ ${dineroFmt(ahorroPolitica)}!</div>
        </div>` : '';

    const cuponHTML = cuponEmitido ? `
        <div class="seccion-titulo" style="font-size:12px;">🎟️ CUPÓN DE SALDO A FAVOR</div>
        <div style="border:3px double #000;padding:8px;font-size:11px;text-align:center;margin:6px 0;">
            <div style="font-size:20px;font-weight:bold;">${dineroFmt(cuponEmitido.montoOriginal)}</div>
            <div style="font-size:13px;font-weight:bold;">${esc(cuponEmitido.codigo)}</div>
            <div>Por su pago anticipado. Aplíquelo en su próxima compra (contado, crédito o apartado).</div>
            <div style="font-weight:bold;">Vigente hasta el ${new Date(cuponEmitido.fechaVencimiento).toLocaleDateString('es-MX')}</div>
            <div>No es reembolsable en efectivo.</div>
        </div>` : '';

    // 🎟️ Recordatorio del beneficio por pago anticipado cuando este abono NO
    // acaba de generar un cupón (abono parcial normal, cuenta sigue con
    // saldo): usa el mismo helper canónico que ya muestra este dato en el
    // modal de Registrar Abono (_cxcEstadoPlazoCuenta) para no duplicar la
    // fórmula ni desalinearse de la política real. Se lee la cuenta fresca
    // por folio -- para abono directo ya viene post-abono (saldo/plazo
    // actualizados); para uno pendiente de Bóveda aún no se aplicó, así que
    // el recordatorio se basa en el estado oficial vigente de la cuenta.
    let avisoCuponHTML = '';
    if (!cuponEmitido && Number(nuevoSaldo || 0) > 0.01 && folio) {
        const cuentaFrescaParaAviso = StorageService.get("cuentasPorCobrar", []).find(c => c.folio === folio);
        const estadoPlazo = (cuentaFrescaParaAviso && typeof _cxcEstadoPlazoCuenta === 'function')
            ? _cxcEstadoPlazoCuenta(cuentaFrescaParaAviso) : null;
        if (estadoPlazo?.aunEnPlazo) {
            avisoCuponHTML = estadoPlazo.esPlan1Mes
                ? `<div class="mensaje-ok" style="margin:6px 0;">💵 Recuerde: si liquida su cuenta ${estadoPlazo.contadoPrimerMes ? `dentro del primer mes (le quedan ${estadoPlazo.diasContadoRestantes} día(s))` : `dentro de su plazo pactado (le quedan ${estadoPlazo.diasRestantes} día(s))`}, se le respeta el precio de contado real de su mercancía, sin intereses.</div>`
                : (estadoPlazo.ventaEsNueva && estadoPlazo.cuponSiLiquidaHoy > 0.01
                    ? `<div class="mensaje-ok" style="margin:6px 0;">🎟️ Recuerde: si liquida su cuenta dentro de su plazo pactado (le quedan ${estadoPlazo.diasRestantes} día(s)), recibe un cupón de saldo a favor de aprox. ${dineroFmt(estadoPlazo.cuponSiLiquidaHoy)} (${estadoPlazo.porcentajeCupon}% del total financiado), aplicable en su siguiente compra.</div>`
                    : '');
        }
        // 💸 Ventas anteriores a cupones: no hay cupón, pero sí precio escalonado de
        // liquidación (contado el primer mes, luego el precio del plazo en el que va).
        // Mismo cálculo que el modal de abono y la app de cobranza.
        if (!avisoCuponHTML && typeof _cxcEvaluarPoliticaPagoAnticipado === 'function') {
            const pol = _cxcEvaluarPoliticaPagoAnticipado(folio, 0);
            if (pol && pol.tipo === 'escalera_vigente' && pol.aplica) {
                const E = pol.escalera || {};
                const ahorro = pol.saldoActual - pol.montoLiquidacion;
                const sube = (E.siguienteMonto != null && E.siguienteMonto > pol.montoLiquidacion + 0.01)
                    ? ` Después de esa fecha el precio sube a ${dineroFmt(E.siguienteMonto)}.` : '';
                const hasta = E.vigenteHasta ? ` Este precio es válido hasta el ${_cxcFechaVista(E.vigenteHasta)}.` : '';
                avisoCuponHTML = `<div class="mensaje-ok" style="margin:6px 0;">💸 Recuerde: si liquida su cuenta hoy paga solo ${dineroFmt(pol.montoLiquidacion)} (ahorra ${dineroFmt(ahorro)} contra su saldo de ${dineroFmt(pol.saldoActual)}).${hasta}${sube}</div>`;
            }
        }
    }

    const articulosHTML = (articulos || []).length > 0 ? `
        <div class="seccion-titulo">ARTÍCULOS DE LA VENTA</div>
        <table>
            <thead><tr><th>Producto</th><th style="text-align:right;">Cant.</th><th style="text-align:right;">Precio</th></tr></thead>
            <tbody>
                ${articulos.map(a => `
                <tr>
                    <td>${esc(a.nombre || '-')}</td>
                    <td style="text-align:right;">${esc(String(a.cantidad || 1))}</td>
                    <td style="text-align:right;">${dineroFmt((a.precioContado || 0) * (a.cantidad || 1))}</td>
                </tr>`).join('')}
            </tbody>
        </table>` : '';

    // 🛡️ CORRECCIÓN 1: Extraer la URL base actual para que las imágenes relativas (el Logo) funcionen en la ventana emergente.
    const baseUrl = window.location.href.split('?')[0].split('#')[0];

    const ticketHTML = `<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <title>Recibo de Abono ${esc(folioAbono || folio)}</title>
    <base href="${baseUrl}">
    
    <style>
        @page { size: 80mm auto; margin: 0; }
        body { font-family: 'Courier New', monospace; font-size: 11px; width: 72mm; margin: 4mm auto; color: #000; background: #f3f4f6; }
        .centro { text-align: center; }
        .negrita { font-weight: bold; }
        hr { border: none; border-top: 1px dashed #333; margin: 6px 0; }
        .monto-grande { font-size: 20px; font-weight: bold; text-align: center; margin: 8px 0; }
        table { width: 100%; border-collapse: collapse; font-size: 10px; }
        th { background: #e8e8e8; padding: 3px 5px; text-align: left; }
        .seccion-titulo { background: #000; color: #fff; padding: 3px 6px; font-weight: bold; font-size: 10px; margin: 5px 0 3px 0; }
        .liquidada { background: #000; color: #fff; padding: 12px 6px; font-size: 20px; font-weight: bold; text-align: center; letter-spacing: 1px; margin: 8px 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .liquidada small { display: block; font-size: 10px; font-weight: normal; letter-spacing: 0; margin-top: 4px; }
        .beneficio { border: 3px double #000; padding: 8px; font-size: 12px; text-align: center; margin: 8px 0; }
        .beneficio .ahorro { font-size: 22px; font-weight: bold; margin-top: 4px; }
        .mensaje-ok { border: 1px dashed #000; padding: 6px; font-size: 10px; text-align: center; margin: 6px 0; }
        .mensaje-atraso { background: #000; color: #fff; padding: 6px; font-size: 10px; text-align: center; margin: 6px 0; }
        #ticket-contenido { background: #ffffff; padding: 10px; padding-bottom: 20px; box-sizing: border-box; }
        @media print { .no-print { display: none !important; } body { background: white; margin: 0; } #ticket-contenido { padding: 0; } }
    </style>
</head>
<body>
<div id="ticket-contenido">
    <div class="centro">
        <img src="img/Logo.svg" style="width:60px; height:60px; object-fit:contain;" onerror="this.outerHTML='<span style=\\'font-size:32px;\\'>🏛️</span>'">
        <div class="negrita" style="font-size:14px; margin-top:4px;">MUEBLERÍA MI PUEBLITO</div>
        <div>Santiago Cuaula, Tlaxcala</div>
    </div>
    <hr>
    <div class="centro negrita" style="font-size:13px;">── RECIBO DE PAGO ──</div>
    <div>Folio Venta: <span class="negrita">${esc(folio)}</span></div>
    <div>Fecha: <span class="negrita">${esc(fecha)}</span></div>
    <hr>
    <div class="negrita">CLIENTE</div>
    <div>${esc(cliente.nombre)}</div>
    ${cliente.telefono ? `<div>Tel: ${esc(cliente.telefono)}</div>` : ''}
    <hr>
    ${articulosHTML}
    <hr>
    <div class="seccion-titulo">MOVIMIENTO DE CUENTA</div>
    <div style="display:flex; justify-content:space-between;">
        <span>Deuda inicial:</span><span>${dineroFmt(deudaInicialFinal)}</span>
    </div>
    <div style="display:flex; justify-content:space-between;">
        <span>Saldo antes de este abono:</span><span>${dineroFmt(saldoAnterior != null ? saldoAnterior : (nuevoSaldo + montoAbono))}</span>
    </div>
    <div class="negrita" style="margin-top:4px;">ABONO RECIBIDO:</div>
    <div class="monto-grande">${dineroFmt(montoAbono)}</div>
    <div style="display:flex; justify-content:space-between;">
        <span>Nuevo saldo:</span><span class="negrita">${dineroFmt(nuevoSaldo)}</span>
    </div>
    <div style="display:flex; justify-content:space-between;">
        <span>Forma de pago:</span><span>${esc(cuentaDestino || etiquetaCuenta)}</span>
    </div>
    ${numeroDePago ? `<div style="font-size:10px; color:#444; margin-top:4px;">Pago n.º ${esc(String(numeroDePago))}${abonoAnterior ? ` &nbsp;·&nbsp; Abono anterior: ${dineroFmt(abonoAnterior.monto)}${abonoAnterior.fecha ? ' (' + esc(abonoAnterior.fecha) + ')' : ''}` : ''}</div>` : ''}
    <hr>
    <div class="${mensajeClase}">${mensajeEstado}</div>
    ${beneficioLiquidacionHTML}
    ${cuponHTML}
    ${avisoCuponHTML}
    <hr>
    <div style="text-align:center; margin-top:10px;">
        <div style="border-top:1px solid #333; width:70%; margin:0 auto 4px auto;"></div>
        <div class="negrita">FIRMA DEL CLIENTE</div>
    </div>
    <div class="centro" style="margin-top:12px;">Gracias por su preferencia</div>
</div>
</body>
</html>`;

    if (window.TicketService?.openHtml) {
        return window.TicketService.openHtml(ticketHTML, { title: `Recibo de Abono ${folioAbono || folio}`, filename: `abono_${folioAbono || folio}` });
    }
    const ventana = window.open('', '_blank');
    if (!ventana) {
        alert("Habilita las ventanas emergentes en tu navegador para ver el ticket.");
        return false;
    }
    ventana.document.write(ticketHTML);
    ventana.document.close();
    ventana.focus();
    return true;
}

function reimprimirTicketAbono(folio, indexAbono) {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const pagaresSistema = StorageService.get("pagaresSistema", []);
    const cuenta = cuentas.find(c => c.folio === folio);
    if (!cuenta) return alert("Cuenta no encontrada.");

    const abonos = cuenta.abonos || [];
    if (indexAbono < 0 || indexAbono >= abonos.length) return alert("Abono no encontrado.");

    const abono = abonos[indexAbono];
    // 🛡️ CORRECCIÓN: antes se usaba abonos.slice(0, indexAbono) — "todo lo
    // que está antes en el arreglo". Eso deja de ser "todo lo cronológicamente
    // anterior" en cuanto hay una corrección de abono (que cambia la fecha
    // in-place sin mover su posición) o una eliminación (que hace splice y
    // recorre las posiciones). Ahora se calcula por fecha real sobre TODOS
    // los abonos vigentes de la cuenta, no solo los de índice menor.
    const _todosMenosEste = abonos.filter((a, i) => i !== indexAbono).filter(_cxcAbonoVigente);
    const { abonoAnterior: _abonoAnteriorReimpresion, numeroDePago: _numeroDePagoReimpresion } =
        _cxcAbonoAnteriorYNumero(_todosMenosEste, _cxcFechaAbonoBase(abono));
    const pagaresDelFolio = pagaresSistema.filter(p => p.folio === folio);
    const pagaresPendientes = pagaresDelFolio.filter(p => p.estado !== "Pagado" && p.estado !== "Cancelado");
    const estadoCta = typeof window._calcularEstadoCuenta === 'function' ? window._calcularEstadoCuenta(folio) : null;
    const saldoActual = Number(estadoCta?.saldoTotal ?? pagaresPendientes.reduce((s, p) => s + (p.monto - (p.montoAbonado || 0)), 0));

    generarTicketAbonoTermico({
        folio: folio,
        cliente: { nombre: _cxcNombreClienteVigente(cuenta), telefono: cuenta.telefono || '', direccion: cuenta.direccion || '' },
        montoAbono: abono.monto || 0,
        nuevoSaldo: saldoActual,
        // 🛡️ CORRECCIÓN: abono.fecha ya es un string formateado ("10-08-2026").
        // Volver a pasarlo por formatearFechaCortaMX() lo re-parsea con
        // new Date(), que interpreta ese formato como MES-DÍA-AÑO y invierte
        // día/mes (10-08-2026 → "08-10-2026"). Hay que partir del ISO.
        fecha: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(abono.fechaAbonoIso || abono.fecha) : new Date(abono.fechaAbonoIso || abono.fecha).toLocaleDateString(),
        metodoCobro: abono.etiquetaCuenta || abono.medioPago || 'Efectivo',
        cuentaDestino: abono.cuentaId || abono.etiquetaCuenta || '',
        pagaresCubiertos: pagaresDelFolio.filter(p => p.estado === "Pagado"),
        pagaresRestantes: pagaresPendientes,
        articulos: cuenta.articulos || [],
        totalVenta: Number(cuenta.totalContadoOriginal || cuenta.saldoOriginal || 0),
        enganche: Number(cuenta.engancheRecibido || 0),
        // 🛡️ Mismo criterio que en procesarAbonoAvanzado: la deuda real
        // financiada (con intereses si el plan los tiene) es plan.total o
        // saldoOriginal, NO el precio de contado menos el enganche.
        deudaInicial: Number(cuenta.plan?.total || cuenta.saldoOriginal || (Number(cuenta.totalContadoOriginal || 0) - Number(cuenta.engancheRecibido || 0))),
        abonoAnterior: _abonoAnteriorReimpresion ? { monto: Number(_abonoAnteriorReimpresion.monto || 0), fecha: _abonoAnteriorReimpresion.fecha || '' } : null,
        numeroDePago: _numeroDePagoReimpresion,
        liquidacionPorPolitica: !!abono.liquidacionPorPolitica,
        montoCondonadoPolitica: Number(abono.montoCondonadoPolitica || 0)
        // Nota: "saldo antes de este abono" no se reconstruye aquí porque una
        // reimpresión puede pedirse mucho después, con abonos posteriores ya
        // aplicados; el ticket usa su fallback (nuevoSaldo + monto) que es
        // aproximado en ese caso. Si se necesita exacto, habría que guardar
        // el saldo snapshot en el propio registro del abono al crearlo.
    });
}

// ==========================================
// 5. AUDITORÍA Y CORRECCIÓN DE ABONOS
// ==========================================
window.renderAuditoriaAbonos = function() {
    const cont = document.getElementById('auditoria-abonos');
    if (!cont) return;

    cont.innerHTML = ""; 

    const filtroCliente = (window._filtroAbnCliente || "").toLowerCase();
    const filtroStatus = window._filtroAbnStatus || "todas";
    const segmentar = window._filtroAbnSegmentar === undefined ? true : window._filtroAbnSegmentar;

    const cuentas = StorageService.get("cuentasPorCobrar", []);

    let cuentasFiltradas = cuentas.filter(c => {
        const matchCliente = (c.nombre || "").toLowerCase().includes(filtroCliente);
        const matchStatus = filtroStatus === "todas" || c.estado === filtroStatus;
        return matchCliente && matchStatus && c.abonos && c.abonos.length > 0;
    });

    let htmlControles = `
        <div style="background:white; padding:20px; border-radius:12px; box-shadow:0 2px 10px rgba(0,0,0,0.05); margin-bottom:20px; display:flex; flex-wrap:wrap; gap:20px; align-items:flex-end;">
            <div style="flex:1; min-width:250px;">
                <label style="font-size:11px; font-weight:bold; color:#64748b; display:block; margin-bottom:5px;">🔍 BUSCAR CLIENTE:</label>
                <input type="text" id="searchClienteAbn" value="${window._filtroAbnCliente || ''}" 
                    oninput="window._filtroAbnCliente=this.value; renderAuditoriaAbonos();" 
                    placeholder="Nombre del cliente..." 
                    style="width:100%; padding:10px; border:1px solid #cbd5e1; border-radius:8px;">
            </div>
            <div>
                <label style="font-size:11px; font-weight:bold; color:#64748b; display:block; margin-bottom:5px;">📉 STATUS:</label>
                <select onchange="window._filtroAbnStatus=this.value; renderAuditoriaAbonos();" style="padding:10px; border-radius:8px; border:1px solid #cbd5e1; background:white;">
                    <option value="todas" ${filtroStatus==='todas'?'selected':''}>Todas</option>
                    <option value="Saldado" ${filtroStatus==='Saldado'?'selected':''}>Saldadas</option>
                    <option value="Pendiente" ${filtroStatus==='Pendiente'?'selected':''}>Pendientes</option>
                </select>
            </div>
            <div style="display:flex; align-items:center; gap:10px; padding-bottom:10px; border-left:1px solid #e2e8f0; padding-left:20px;">
                <input type="checkbox" ${segmentar ? 'checked' : ''} onchange="window._filtroAbnSegmentar=this.checked; renderAuditoriaAbonos();">
                <span style="font-size:12px; font-weight:bold; color:#475569;">Segmentar por Venta</span>
            </div>
        </div>
    `;

    let htmlCuerpo = "";
    if (segmentar) {
        htmlCuerpo = cuentasFiltradas.map(c => {
            let filas = c.abonos.map((ab, idx) => `
                <tr style="border-bottom:1px solid #f1f5f9;">
                    <td style="padding:10px; font-size:12px;">${window.formatearFechaCortaMX ? window.formatearFechaCortaMX(ab.fecha) : new Date(ab.fecha).toLocaleDateString()}</td>
                    <td style="padding:10px; font-weight:bold; color:#16a34a;">${_cxcDinero(ab.monto)}</td>
                    <td style="padding:10px; font-size:11px; color:#64748b;">${ab.etiquetaCuenta || ab.medioPago || 'Efectivo'}</td>
                    <td style="padding:10px; text-align:right;">
                        <button onclick="abrirEditorAbono('${c.folio}', ${idx})" style="padding:6px 10px; background:#1e3a8a; color:white; border:none; border-radius:6px; cursor:pointer; font-size:11px;">Corregir</button>
                        <button onclick="eliminarAbonoAuditoriaCxC('${c.folio}', ${idx})" style="padding:6px 10px; background:#b91c1c; color:white; border:none; border-radius:6px; cursor:pointer; font-size:11px; margin-left:5px;">Eliminar</button>
                    </td>
                </tr>
            `).join('');

            return `
                <div style="background:white; border-radius:12px; box-shadow:0 4px 12px rgba(0,0,0,0.05); margin-bottom:20px; overflow:hidden; border:1px solid #e2e8f0;">
                    <div style="background:#0f172a; color:white; padding:12px 20px; display:flex; justify-content:space-between; align-items:center;">
                        <span style="font-size:14px; font-weight:bold;">${c.nombre} (Folio: ${c.folio})</span>
                        <span style="font-size:11px;">Fecha Venta: ${c.fecha || '—'} | Status: ${c.estado}</span>
                    </div>
                    <table style="width:100%; border-collapse:collapse;">
                        <thead style="background:#f8fafc; font-size:10px; color:#64748b; text-transform:uppercase;">
                            <tr><th style="padding:10px; text-align:left;">Fecha Pago</th><th style="padding:10px; text-align:left;">Importe</th><th style="padding:10px; text-align:left;">Cuenta</th><th style="padding:10px; text-align:right;">Acción</th></tr>
                        </thead>
                        <tbody>${filas}</tbody>
                    </table>
                </div>`;
        }).join('');
    } else {
        let todos = [];
        cuentasFiltradas.forEach(c => c.abonos.forEach((ab, idx) => {
            todos.push({ folio: c.folio, cliente: c.nombre, abonoIdx: idx, fecha: ab.fecha, monto: ab.monto, cuenta: ab.etiquetaCuenta || ab.medioPago || 'Efectivo' });
        }));
        
        // 🛡️ REPARACIÓN: Ordenamiento seguro para evitar 'Invalid Date' y NaN
        todos.sort((a,b) => {
            const parseD = (f) => {
                if (typeof f === 'string' && f.includes('/')) {
                    const p = f.split('/');
                    return new Date(parseInt(p[2]), parseInt(p[1]) - 1, parseInt(p[0]), 12, 0, 0).getTime();
                }
                return new Date(f).getTime() || 0;
            };
            return parseD(b.fecha) - parseD(a.fecha);
        });
        
        let filasPlanos = todos.map(a => `
            <tr style="border-bottom:1px solid #f1f5f9;">
                <td style="padding:12px; font-size:12px;">${window.formatearFechaCortaMX ? window.formatearFechaCortaMX(a.fecha) : new Date(a.fecha).toLocaleDateString()}</td>
                <td style="padding:12px;"><b>${a.cliente}</b> <small>(Folio: ${a.folio})</small></td>
                <td style="padding:12px; font-weight:bold; color:#16a34a;">${_cxcDinero(a.monto)}</td>
                <td style="padding:12px; font-size:11px;">${a.cuenta}</td>
                <td style="padding:12px; text-align:right;">
                    <button onclick="abrirEditorAbono('${a.folio}', ${a.abonoIdx})" style="padding:6px 10px; background:#1e3a8a; color:white; border:none; border-radius:6px; cursor:pointer; font-size:11px;">Corregir</button>
                    <button onclick="eliminarAbonoAuditoriaCxC('${a.folio}', ${a.abonoIdx})" style="padding:6px 10px; background:#b91c1c; color:white; border:none; border-radius:6px; cursor:pointer; font-size:11px; margin-left:5px;">Eliminar</button>
                </td>
            </tr>`).join('');
        htmlCuerpo = `<div style="background:white; border-radius:12px; box-shadow:0 4px 15px rgba(0,0,0,0.05); overflow:hidden;"><table style="width:100%; border-collapse:collapse;"><thead style="background:#0f172a; color:white; font-size:11px;"><tr><th style="padding:15px; text-align:left;">Fecha Abono</th><th style="padding:15px; text-align:left;">Cliente</th><th style="padding:15px; text-align:left;">Importe</th><th style="padding:15px; text-align:left;">Cuenta</th><th style="padding:15px; text-align:right;">Acción</th></tr></thead><tbody>${filasPlanos}</tbody></table></div>`;
    }

    cont.innerHTML = `<div style="max-width:1200px; margin:0 auto;">${htmlControles}${htmlCuerpo}</div>`;
};

window.abrirEditorAbono = function(folio, abonoIndex) {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const cuenta = cuentas.find(c => c.folio === folio);
    if (!cuenta) return;
    
    const abono = cuenta.abonos[abonoIndex];
    if (!abono) return;

    const cuentaActualId = abono.cuentaId || abono.medioPago || 'efectivo';
    const opcionesCuentas = _cxcOpcionesCuentasReceptoras(cuentaActualId, abono.etiquetaCuenta || '');

    const fechaBaseEditor = _cxcFechaAbonoBase(abono) || abono.fecha;
    const fechaEditorObj = window.parseFechaMX ? window.parseFechaMX(fechaBaseEditor) : new Date(fechaBaseEditor);
    let valorFechaFormato = window.fechaParaInput
        ? window.fechaParaInput(fechaEditorObj)
        : (isNaN(fechaEditorObj.getTime()) ? new Date() : fechaEditorObj).toISOString().slice(0, 16);

    const html = `
    <div id="modalCorreccionAbono" style="position:fixed; inset:0; background:rgba(15,23,42,0.8); z-index:10000; display:flex; justify-content:center; align-items:center; backdrop-filter:blur(4px);">
        <div style="background:white; padding:30px; border-radius:16px; width:90%; max-width:450px; box-shadow:0 25px 50px -12px rgba(0,0,0,0.5);">
            <h3 style="margin:0 0 5px 0; color:#1e40af;">✏️ Corrección de Abono</h3>
            <p style="font-size:13px; color:#64748b; margin-top:0;">Venta: <b>${folio}</b> | Cliente: <b>${_cxcNombreClienteVigente(cuenta)}</b></p>
            
            <div style="margin-top:20px;">
                <label style="display:block; font-size:11px; font-weight:bold; color:#475569;">FECHA DEL MOVIMIENTO:</label>
                <input type="datetime-local" id="editFechaAbn" value="${valorFechaFormato}" style="width:100%; padding:10px; border-radius:8px; border:1px solid #cbd5e1; margin-top:5px; box-sizing:border-box;">
            </div>

            <div style="margin-top:15px;">
                <label style="display:block; font-size:11px; font-weight:bold; color:#475569;">IMPORTE DEL ABONO ($):</label>
                <input type="number" id="editMontoAbn" value="${abono.monto}" style="width:100%; padding:12px; border-radius:8px; border:2px solid #3b82f6; margin-top:5px; font-size:18px; font-weight:bold; box-sizing:border-box; color:#1e40af;">
            </div>

            <div style="margin-top:15px;">
                <label style="display:block; font-size:11px; font-weight:bold; color:#475569;">CUENTA RECEPTORA:</label>
                <select id="editCuentaAbn" style="width:100%; padding:10px; border-radius:8px; border:1px solid #cbd5e1; margin-top:5px; font-size:14px;">
                    ${opcionesCuentas}
                </select>
            </div>

            <div style="background:#fffbeb; padding:12px; border-radius:8px; margin-top:20px; border:1px solid #fcd34d;">
                <p style="margin:0; font-size:12px; color:#92400e;">⚠️ <b>Atención:</b> Los pagarés se resetearán y se volverán a cubrir desde el #1 con el nuevo saldo total. El movimiento en "Flujo de Caja" se corregirá automáticamente.</p>
            </div>

            <div style="display:flex; gap:10px; margin-top:25px;">
                <button onclick="procesarCorreccionAbono('${folio}', ${abonoIndex})" 
                        style="flex:2; padding:14px; background:#2563eb; color:white; border:none; border-radius:8px; font-weight:bold; cursor:pointer; font-size:15px;">
                    💾 Guardar Cambios
                </button>
                <button onclick="document.getElementById('modalCorreccionAbono').remove()" 
                        style="flex:1; padding:14px; background:#f1f5f9; color:#475569; border:none; border-radius:8px; cursor:pointer; font-weight:bold;">
                    Cancelar
                </button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
};

function _cxcAjustarSaldoCuentaPorCorreccion(cuentaId, delta) {
    const monto = Number(delta || 0);
    if (!Number.isFinite(monto) || Math.abs(monto) <= 0.009) return true;

    const cuentaRealId = (cuentaId === 'caja') ? 'efectivo' : (cuentaId || 'efectivo');
    const isCaja = String(cuentaRealId).startsWith('caja_') || cuentaRealId === 'efectivo';

    if (isCaja) {
        const cuentasEfectivo = StorageService.get('cuentasEfectivo', [{ id: 'efectivo', nombre: 'Efectivo Principal', saldo: 0 }]);
        let idx = cuentasEfectivo.findIndex(c => String(c.id) === String(cuentaRealId));
        if (idx === -1 && cuentaRealId === 'efectivo' && cuentasEfectivo.length > 0) idx = 0;
        if (idx === -1) return false;

        cuentasEfectivo[idx].saldo = (Number(cuentasEfectivo[idx].saldo) || 0) + monto;
        StorageService.set('cuentasEfectivo', cuentasEfectivo);
        return true;
    }

    const cuentasBanco = StorageService.get('cuentas-bancarias', []);
    // 🛡️ Acepta cualquier forma de identificar el banco: id del registro, idCuenta permanente
    // (lo que se guarda en movimiento.cuenta), nombre actual o un nombre anterior.
    let idx = cuentasBanco.findIndex(c => String(c.id) === String(cuentaRealId)
        || (c.idCuenta && String(c.idCuenta) === String(cuentaRealId))
        || String(c.banco) === String(cuentaRealId));
    if (idx === -1 && typeof window.buscarBancoPorValor === 'function') {
        const e = window.buscarBancoPorValor(cuentaRealId, 'debito');
        if (e) idx = cuentasBanco.findIndex(c => (e.idCuenta && String(c.idCuenta || '') === String(e.idCuenta)) || String(c.banco) === String(e.banco));
    }
    if (idx === -1) return false;

    cuentasBanco[idx].saldo = (Number(cuentasBanco[idx].saldo) || 0) + monto;
    StorageService.set('cuentas-bancarias', cuentasBanco);
    return true;
}

function _cxcOpcionesCuentasReceptoras(seleccionId = '', seleccionEtiqueta = '') {
    const esc = _cxcEscHTML;
    const cajas = StorageService.get('cuentasEfectivo', [
        { id: 'efectivo', nombre: 'Efectivo Principal', saldo: 0 }
    ]);

    const tarjetas = StorageService.get('tarjetasConfig', []);
    const debitoMaestro = tarjetas.filter(t => String(t.tipo || '').toLowerCase() === 'debito');
    let bancarias = StorageService.get('cuentas-bancarias', []);

    if (bancarias.length < debitoMaestro.length) {
        const reconstruidas = debitoMaestro.map((t, idx) => {
            const previa = bancarias.find(c => (t.idCuenta && c.idCuenta === t.idCuenta) || String(c.banco || c.id) === String(t.banco));
            return {
                id: previa?.id || t.idCuenta || `debito_${idx}_${t.banco}`,
                idCuenta: t.idCuenta,
                nombre: previa?.nombre || `🏦 ${t.banco}${t.ultimos4 ? ' ••••' + t.ultimos4 : ''}`,
                tipo: 'debito',
                banco: t.banco,
                ultimos4: t.ultimos4 || previa?.ultimos4 || '',
                saldo: Number(previa?.saldo || t.saldoInicial || 0),
                saldoInicial: Number(previa?.saldoInicial || t.saldoInicial || 0)
            };
        });
        bancarias = reconstruidas;
        StorageService.set('cuentas-bancarias', bancarias);
    }

    const normal = v => String(v || '').replace(/[^\wÁÉÍÓÚÜÑáéíóúüñ]+/g, '').toLowerCase();
    const seleccionado = normal(seleccionId);
    const etiquetaSel = normal(seleccionEtiqueta);
    const esSel = (value, label, extra = '') => {
        const v = normal(value);
        const l = normal(label);
        const extras = (Array.isArray(extra) ? extra : [extra]).map(normal).filter(Boolean);
        return !!seleccionado && (seleccionado === v || extras.includes(seleccionado) || seleccionado === l)
            || !!etiquetaSel && (etiquetaSel === l || extras.includes(etiquetaSel) || etiquetaSel.includes(l) || l.includes(etiquetaSel));
    };

    const optsCajas = cajas.map(c => {
        const value = c.id || 'efectivo';
        const label = c.nombre || 'Efectivo Principal';
        return `<option value="${esc(value)}" data-nombre="${esc(label)}" ${esSel(value, label) ? 'selected' : ''}>${esc(label)}</option>`;
    });

    const optsDebito = bancarias
        .filter(c => String(c.tipo || '').toLowerCase().includes('debito') || c.banco)
        .map(c => {
            const value = window._valorCuentaSelector ? window._valorCuentaSelector(c) : (c.banco || c.id);
            const label = c.nombre || `🏦 ${c.banco || c.id}`;
            const alias = [c.id, c.banco].concat(window.aliasesExtraBanco ? window.aliasesExtraBanco(c) : []);
            return `<option value="${esc(value)}" data-nombre="${esc(label)}" ${esSel(value, label, alias) ? 'selected' : ''}>${esc(label)}</option>`;
        });

    return [...optsCajas, ...optsDebito].join('') || '<option value="efectivo" data-nombre="Efectivo Principal">Efectivo Principal</option>';
}

function _cxcAbonoVigente(a) {
    return a && !a.cancelado && !a.canceladoPorVenta && !a.canceladoPorApartado && !a.eliminadoAuditoria;
}

// 🛡️ CORRECCIÓN: "abono anterior" y "número de pago" NUNCA deben calcularse
// por POSICIÓN en cuenta.abonos (ej. abonos.slice(0, indexAbono)) — el
// arreglo deja de estar ordenado cronológicamente en cuanto:
//   (a) procesarCorreccionAbono() cambia la fecha de un abono in-place, sin
//       reordenar el arreglo, o
//   (b) eliminarAbonoAuditoriaCxC() hace splice() de un abono de en medio.
// Cualquiera de las dos deja "huecos" o fechas fuera de orden respecto a la
// posición, y un ticket que reimprime usando índice va a mostrar el abono
// anterior equivocado. Esta función siempre ordena por fecha real
// (_cxcFechaAbonoBase), nunca por índice.
// vigentesSinReferencia: abonos vigentes que NO incluyen el abono de referencia.
// fechaReferenciaIso: fecha (ISO o el string que use el sistema) del abono de referencia.
function _cxcAbonoAnteriorYNumero(vigentesSinReferencia, fechaReferenciaIso) {
    const fechaRef = new Date(fechaReferenciaIso).getTime();
    const ordenados = (vigentesSinReferencia || [])
        .map(a => ({ abono: a, t: new Date(_cxcFechaAbonoBase(a)).getTime() }))
        .filter(x => !isNaN(x.t))
        .sort((a, b) => a.t - b.t);
    const anteriores = !isNaN(fechaRef) ? ordenados.filter(x => x.t <= fechaRef) : ordenados;
    const abonoAnterior = anteriores.length ? anteriores[anteriores.length - 1].abono : null;
    const numeroDePago = anteriores.length + 1;
    return { abonoAnterior, numeroDePago };
}

function _cxcMovimientosAbonoFolio(folio) {
    return StorageService.get("movimientosCaja", []).filter(m => String(m.referencia || '') === `ABONO-${folio}`);
}

function _cxcSnapshotSaldosAbonos(cuenta, movimientosPrevios = null) {
    const movs = Array.isArray(movimientosPrevios) ? movimientosPrevios : _cxcMovimientosAbonoFolio(cuenta.folio);
    if (movs.length) {
        return movs.map(m => ({
            cuentaId: m.cuenta || m.cuentaId || m.medioPago || 'efectivo',
            monto: Number(m.monto || 0)
        }));
    }
    return (cuenta.abonos || [])
        .filter(_cxcAbonoVigente)
        .map(a => ({
            cuentaId: a.cuentaId || a.medioPago || 'efectivo',
            monto: Number(a.monto || 0)
        }));
}

// 🛡️ Borra movimientos de caja DIRECTO en Firestore (documento por registro).
// Antes la recreación solo filtraba el arreglo local y confiaba en que
// StorageService.set() detectara el borrado comparando contra un caché en
// memoria (_ultimoSyncPorRegistro_movimientosCaja); si ese caché estaba vacío
// el borrado nunca llegaba a Firestore y el movimiento viejo reaparecía en la
// siguiente descarga (abono duplicado en la cuenta equivocada).
function _cxcBorrarMovimientosCajaFirestore(ids) {
    try {
        if (!ids || !ids.length) return Promise.resolve();
        if (!window._firebaseActivo || !window._db) return Promise.resolve();
        const coleccion = window._db.collection('posData').doc('movimientosCaja').collection('registros');
        return Promise.all(ids.map(id => {
            const clave = String(id).replace(/\//g, '-').slice(0, 400);
            return coleccion.doc(clave).delete().catch(e => console.warn('No se pudo borrar movimientoCaja en Firestore:', clave, e));
        }));
    } catch (e) {
        console.warn('Borrado directo de movimientosCaja falló:', e);
        return Promise.resolve();
    }
}

function _cxcRecrearMovimientosAbonos(cuenta) {
    let movimientosCaja = StorageService.get("movimientosCaja", []);
    const refAbono = `ABONO-${cuenta.folio}`;
    const idsViejos = movimientosCaja.filter(m => String(m.referencia || '') === refAbono).map(m => m.id);
    movimientosCaja = movimientosCaja.filter(m => String(m.referencia || '') !== refAbono);
    (cuenta.abonos || []).filter(_cxcAbonoVigente).forEach((ab) => {
        movimientosCaja.push({
            id: Date.now() + Math.random(),
            folio: cuenta.folio,
            fecha: _cxcFechaAbonoBase(ab) || ab.fecha,
            monto: Number(ab.monto || 0),
            tipo: "ingreso",
            concepto: `Abono a ${_cxcNombreClienteVigente(cuenta)} - ${cuenta.folio}`,
            referencia: refAbono,
            cuenta: ab.cuentaId || ab.medioPago || 'efectivo',
            medioPago: ab.medioPago || 'efectivo',
            etiquetaCuenta: ab.etiquetaCuenta || ab.medioPago || 'Efectivo',
            idOperacion: ab.idOperacion || ab.idCuarentena || ab.id || null,
            grupoConciliacion: ab.grupoConciliacion || '',
            referenciaBancaria: ab.referenciaBancaria || '',
            foliosGrupo: ab.grupoConciliacion ? [cuenta.folio] : []
        });
    });
    StorageService.set("movimientosCaja", movimientosCaja);
    // Borrado explícito en Firestore de los movimientos reemplazados.
    _cxcBorrarMovimientosCajaFirestore(idsViejos);
}

// 🔎 Detector/limpiador de movimientos de abono duplicados o huérfanos
// (consola: limpiarMovimientosAbonoDuplicados() solo reporta;
//  limpiarMovimientosAbonoDuplicados(true) los elimina).
// Solo revisa folios con idOperacion (VTA-...), nunca las cuentas MIG
// migradas (sus movimientos no tienen idOperacion).
window.limpiarMovimientosAbonoDuplicados = async function(aplicar = false) {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const movs = StorageService.get("movimientosCaja", []);
    const sobrantes = [];
    cuentas.forEach(c => {
        if (!c || !c.folio || String(c.folio).startsWith('MIG-')) return;
        const ref = `ABONO-${c.folio}`;
        const delFolio = movs.filter(m => String(m.referencia || '') === ref && m.idOperacion);
        if (!delFolio.length) return;
        const abonos = (c.abonos || []).filter(_cxcAbonoVigente);
        const usados = new Set();
        abonos.forEach(ab => {
            const idOp = String(ab.idOperacion || ab.idCuarentena || ab.id || '');
            if (!idOp) return;
            const cand = delFolio.filter(m => String(m.idOperacion) === idOp);
            const buenos = cand.filter(m => String(m.cuenta) === String(ab.cuentaId || ab.medioPago || 'efectivo') && Math.abs(Number(m.monto) - Number(ab.monto)) < 0.01);
            const conservar = buenos.find(m => m.folio) || buenos[0];
            if (conservar) usados.add(conservar.id);
        });
        delFolio.forEach(m => {
            if (!usados.has(m.id)) sobrantes.push({ folio: c.folio, id: m.id, cuenta: m.cuenta, monto: m.monto, fecha: m.fecha });
        });
    });
    console.table(sobrantes);
    if (!aplicar || !sobrantes.length) {
        console.log(`Movimientos de abono sobrantes: ${sobrantes.length}. Para eliminarlos: limpiarMovimientosAbonoDuplicados(true)`);
        return sobrantes;
    }
    if (!confirm(`Se eliminarán ${sobrantes.length} movimientos de caja sobrantes (ingresos de abono duplicados o de cuenta equivocada). ¿Continuar?`)) return sobrantes;
    const ids = new Set(sobrantes.map(x => String(x.id)));
    StorageService.set("movimientosCaja", movs.filter(m => !ids.has(String(m.id))));
    await _cxcBorrarMovimientosCajaFirestore(sobrantes.map(x => x.id));
    if (window.AuditService?.log) {
        window.AuditService.log({ accion: 'LIMPIEZA_MOV_ABONO_DUPLICADOS', modulo: 'CxC', entidad: 'MovimientoCaja', entidadId: 'varios', detalle: `Eliminados ${sobrantes.length} movimientos de abono sobrantes`, severidad: 'riesgo', datos: { sobrantes } });
    }
    alert(`Listo: ${sobrantes.length} movimiento(s) eliminados. Recarga la app para ver los saldos actualizados.`);
    return sobrantes;
};

function _cxcRecalcularCuentaPorAbonos(cuenta, pagares) {
    cuenta.abonos = Array.isArray(cuenta.abonos) ? cuenta.abonos : [];
    const abonosVigentes = cuenta.abonos.filter(_cxcAbonoVigente);
    let bolsa = abonosVigentes.reduce((sum, a) => sum + Number(a.monto || 0), 0);
    const fechaUltimoAbono = _cxcFechaAbonoBase(abonosVigentes[abonosVigentes.length - 1]) || null;

    let pagaresFolio = pagares
        .filter(p => p.folio === cuenta.folio && (String(p.estado || '').toLowerCase() !== 'cancelado' || String(p.nota || '').toLowerCase().includes('liquidado por')))
        .sort((a,b) => new Date(a.fechaVencimiento) - new Date(b.fechaVencimiento));

    pagaresFolio.forEach(p => {
        p.montoAbonado = 0;
        p.fechaAbono = null;
        p.estado = "Pendiente";
        if (String(p.nota || '').toLowerCase().includes('liquidado por')) p.nota = '';

        const montoPagare = Number(p.monto || 0);
        if (bolsa >= montoPagare - 0.01) {
            p.estado = "Pagado";
            p.montoAbonado = montoPagare;
            p.fechaAbono = fechaUltimoAbono;
            bolsa -= montoPagare;
        } else if (bolsa > 0.01) {
            p.estado = "Parcial";
            p.montoAbonado = bolsa;
            p.fechaAbono = fechaUltimoAbono;
            bolsa = 0;
        }
    });

    cuenta.cargosMoratorios = (cuenta.cargosMoratorios || []).map(m => {
        if (m.cancelado || m.anulado || String(m.tipo || 'cargo') === 'exencion') return m;
        return { ...m, montoAbonado: 0, estado: Number(m.monto || 0) > 0.01 ? "Pendiente" : (m.estado || "Pendiente") };
    });
    _cxcAplicarPagoAMoratorios(cuenta, bolsa);

    const pagaresActualizados = pagares.map(p => {
        const mod = pagaresFolio.find(pf => pf.id === p.id);
        return mod ? mod : p;
    });

    const saldoPagares = pagaresActualizados
        .filter(p => p.folio === cuenta.folio && (p.estado === 'Pendiente' || p.estado === 'Parcial'))
        .reduce((s, p) => s + (p.estado === 'Parcial' ? Math.max(0, Number(p.monto || 0) - Number(p.montoAbonado || 0)) : Number(p.monto || 0)), 0);
    const saldoMoratorios = _cxcTotalMoratoriosPendientes(cuenta);
    cuenta.saldoActual = Math.max(0, saldoPagares + saldoMoratorios);
    if (cuenta.saldoActual <= 0.01) {
        cuenta.estado = "Saldado";
        cuenta.saldoActual = 0;
    } else if (cuenta.estado === "Saldado") {
        cuenta.estado = "Pendiente";
    }

    return pagaresActualizados;
}

// 🎟️ Si el abono que había emitido un cupón se corrige o se elimina por
// auditoría, el cupón queda sin fundamento -- se anula (no se restaura
// saldo, no se convierte en efectivo, igual que en cancelación de venta).
// Es una acción rara y admin-gated (ver requireAdmin en los llamadores), así
// que se deja como lectura/escritura simple en vez de transacción atómica --
// esa protección es para el camino de alta frecuencia (aplicar en venta),
// no para esta corrección ocasional.
function _cxcAnularCuponPorAbono(cuponId, motivo) {
    if (!cuponId) return null;
    const cupones = StorageService.get("cuponesCliente", []);
    const cupon = cupones.find(c => c.id === cuponId);
    if (!cupon || cupon.estado === 'Cancelado') return cupon || null;
    const montoDisponiblePrevio = Number(cupon.montoDisponible || 0);
    cupon.estado = 'Cancelado';
    cupon.montoDisponible = 0;
    // 🛡️ Se guarda aparte de montoDisponible (que se resetea a 0 arriba) para
    // que _efCalcularEstadoResultados (finanzas-estados.js) pueda recuperar,
    // por periodo, cuánto quedaba disponible al cancelarse -- ver Estado de
    // Resultados: NIF D-1 (pasivo por reembolso) exige remedir el pasivo a $0
    // cuando cambia la circunstancia (aquí, cancelación), y esa remedición se
    // reconoce como ingreso financiero recuperado en el periodo que ocurre.
    cupon.montoAlCancelar = montoDisponiblePrevio;
    cupon.fechaCancelacion = new Date().toISOString();
    cupon.motivoCancelacion = motivo || 'Abono de origen corregido/eliminado en auditoría';
    StorageService.set("cuponesCliente", cupones);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'CUPON_ANULADO_POR_ABONO',
            modulo: 'CxC',
            entidad: 'Cupon',
            entidadId: cupon.id,
            detalle: `Cupón ${cupon.codigo} anulado: ${cupon.motivoCancelacion}. Tenía ${_cxcDinero(montoDisponiblePrevio)} disponibles al momento de anularse.`,
            monto: montoDisponiblePrevio,
            severidad: 'riesgo',
            datos: { cupon }
        });
    }
    if (typeof notificarBovedaAutorizacion === 'function') {
        notificarBovedaAutorizacion({
            tipo: 'cuponAnuladoPorCorreccionAbono',
            titulo: '🎟️ Cupón anulado (abono de origen corregido/eliminado)',
            cuerpo: `Cupón ${cupon.codigo} (${cupon.clienteNombre}) quedó anulado -- tenía ${_cxcDinero(montoDisponiblePrevio)} disponibles.`
        }).catch(() => {});
    }
    return cupon;
}

window.eliminarAbonoAuditoriaCxC = function(folio, abonoIndex) {
    if (window.AuditService?.requireAdmin) {
        if (!window.AuditService.requireAdmin('eliminar abono CxC')) return;
    } else {
        const sesion = (() => { try { return JSON.parse(sessionStorage.getItem('sesionActiva') || 'null'); } catch { return null; } })();
        if (!sesion || (sesion.rol !== 'admin' && sesion.rol !== 'Administrador')) return alert("Acceso denegado: solo administradores.");
    }

    let cuentas = StorageService.get("cuentasPorCobrar", []);
    let pagares = StorageService.get("pagaresSistema", []);
    const idxCuenta = cuentas.findIndex(c => c.folio === folio);
    if (idxCuenta === -1) return alert("Cuenta no encontrada.");

    const cuenta = cuentas[idxCuenta];
    cuenta.abonos = Array.isArray(cuenta.abonos) ? cuenta.abonos : [];
    const abono = cuenta.abonos[abonoIndex];
    if (!abono || !_cxcAbonoVigente(abono)) return alert("El abono no existe o ya fue eliminado.");
    if (abono.cuponSobranteId) return alert(`Este abono generó un saldo a favor por sobrante (${_cxcDinero(abono.montoSobrante || 0)}) que ya entró a caja. No se puede eliminar desde aquí: primero resuelve ese saldo a favor con administración (cancelarlo o devolverlo) y luego corrige el abono.`);

    const monto = Number(abono.monto || 0);
    const msg = `ELIMINAR ABONO\n\nFolio: ${folio}\nCliente: ${_cxcNombreClienteVigente(cuenta)}\nMonto: ${_cxcDinero(monto)}\n\nEsto quitara el abono del estado de cuenta, recalculara saldos/pagares y retirara el ingreso de caja/banco.\n\nDeseas continuar?`;
    if (!confirm(msg)) return;

    const motivo = prompt("Motivo de eliminacion del abono:");
    if (motivo === null) return;
    if (!String(motivo).trim()) return alert("El motivo es obligatorio para eliminar un abono.");

    const movimientosPrevios = _cxcMovimientosAbonoFolio(folio);
    const saldosPrevios = _cxcSnapshotSaldosAbonos(cuenta, movimientosPrevios);
    const abonoEliminado = cuenta.abonos.splice(abonoIndex, 1)[0];
    // 📥 La comisión por abono de este abono se anula (o se marca para revisión si ya se pagó).
    if (typeof window.anularComisionAbono === 'function') {
        window.anularComisionAbono(folio, abonoEliminado.idOperacion, `Abono eliminado: ${String(motivo).trim()}`);
    }
    cuenta.abonosEliminados = cuenta.abonosEliminados || [];
    cuenta.abonosEliminados.push({
        ...abonoEliminado,
        eliminadoAuditoria: true,
        fechaEliminacion: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
        motivoEliminacion: String(motivo).trim()
    });

    // 🎟️ Si este abono había liquidado la cuenta y emitido un cupón, ese
    // cupón se anula -- ya no hay abono que lo sustente.
    if (abonoEliminado.cuponEmitidoId) {
        _cxcAnularCuponPorAbono(abonoEliminado.cuponEmitidoId, `Abono que lo generó fue eliminado en folio ${folio}: ${String(motivo).trim()}`);
    }

    pagares = _cxcRecalcularCuentaPorAbonos(cuenta, pagares);
    cuentas[idxCuenta] = cuenta;
    StorageService.set("cuentasPorCobrar", cuentas);
    StorageService.set("pagaresSistema", pagares);

    _cxcRecrearMovimientosAbonos(cuenta);

    let saldosActualizados = true;
    saldosPrevios.forEach(m => {
        if (!_cxcAjustarSaldoCuentaPorCorreccion(m.cuentaId, -Number(m.monto || 0))) saldosActualizados = false;
    });
    cuenta.abonos.filter(_cxcAbonoVigente).forEach(a => {
        if (!_cxcAjustarSaldoCuentaPorCorreccion(a.cuentaId || a.medioPago || 'efectivo', Number(a.monto || 0))) saldosActualizados = false;
    });

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'ELIMINACION_ABONO_CXC',
            modulo: 'CxC',
            entidad: 'Abono',
            entidadId: `${folio}#${abonoIndex + 1}`,
            detalle: `Eliminacion de abono por ${_cxcDinero(monto)}. Motivo: ${String(motivo).trim()}`,
            monto,
            severidad: 'critica',
            datos: { abono: abonoEliminado, motivo: String(motivo).trim() }
        });
    }

    alert(saldosActualizados
        ? "Abono eliminado. Se reversaron saldo, estado de cuenta, pagares y flujo de caja."
        : "Abono eliminado, pero alguna cuenta de caja/banco no se encontro para ajustar saldo. Revisa Mis Cuentas.");
    if (typeof renderAuditoriaAbonos === 'function') renderAuditoriaAbonos();
    if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
    if (typeof renderAbonosDirectos === 'function') renderAbonosDirectos();
    if (typeof renderCuentasIncobrables === 'function') renderCuentasIncobrables();
    if (document.querySelector('[data-modal="auditoria-cxc"]') && window._auditCuentaActual?.folio === folio && typeof buscarVentaAuditoria === 'function') {
        const inputAudit = document.getElementById('auditFolioInput');
        if (inputAudit) inputAudit.value = folio;
        buscarVentaAuditoria();
    }
};

window.procesarCorreccionAbono = function(folio, abonoIndex) {
    if (window.AuditService?.requireAdmin) {
        if (!window.AuditService.requireAdmin('corregir abono CxC')) return;
    } else {
        const sesion = (() => { try { return JSON.parse(sessionStorage.getItem('sesionActiva') || 'null'); } catch { return null; } })();
        if (!sesion || (sesion.rol !== 'admin' && sesion.rol !== 'Administrador')) return alert("Acceso denegado: solo administradores.");
    }

    const nuevaFecha = document.getElementById('editFechaAbn').value;
    const nuevoMonto = parseFloat(document.getElementById('editMontoAbn').value);
    const selCuenta = document.getElementById('editCuentaAbn');
    
    if (isNaN(nuevoMonto) || nuevoMonto <= 0) return alert("Importe inválido.");

    const cuentaId = selCuenta.value;
    const etiqueta = selCuenta.options[selCuenta.selectedIndex].getAttribute('data-nombre') || selCuenta.options[selCuenta.selectedIndex].text || cuentaId;
    const isCajaDestino = String(cuentaId).startsWith('caja_') || cuentaId === 'efectivo';
    const medioPago = isCajaDestino ? 'efectivo' : 'transferencia';

    let cuentas = StorageService.get("cuentasPorCobrar", []);
    let pagares = StorageService.get("pagaresSistema", []);
    let movimientosCaja = StorageService.get("movimientosCaja", []);

    let cuenta = cuentas.find(c => c.folio === folio);
    if (!cuenta) return;
    cuenta.abonos = Array.isArray(cuenta.abonos) ? cuenta.abonos : [];
    if (!cuenta.abonos[abonoIndex]) return alert("No se encontro el abono a corregir.");
    const abonoAnterior = { ...cuenta.abonos[abonoIndex] };
    if (abonoAnterior.cuponSobranteId) return alert(`Este abono generó un saldo a favor por sobrante (${_cxcDinero(abonoAnterior.montoSobrante || 0)}) que ya entró a caja. No se puede corregir desde aquí: primero resuelve ese saldo a favor con administración (cancelarlo o devolverlo).`);

    const fechaObj = nuevaFecha
        ? new Date(nuevaFecha.includes('T') ? nuevaFecha : `${nuevaFecha}T12:00:00`)
        : new Date();
    if (isNaN(fechaObj.getTime())) return alert("Fecha invalida.");
    const nuevaFechaIso = window.localISO ? window.localISO(fechaObj) : fechaObj.toISOString();
    const nuevaFechaVisible = _cxcFechaCorta(fechaObj);

    const movimientosAbonoPrevios = _cxcMovimientosAbonoFolio(folio);
    const saldosPrevios = _cxcSnapshotSaldosAbonos(cuenta, movimientosAbonoPrevios);

    cuenta.abonos[abonoIndex].fecha = nuevaFechaVisible;
    cuenta.abonos[abonoIndex].fechaAbonoIso = nuevaFechaIso;
    cuenta.abonos[abonoIndex].fechaAbonoStr = nuevaFechaVisible;
    cuenta.abonos[abonoIndex].monto = nuevoMonto;
    cuenta.abonos[abonoIndex].cuentaId = cuentaId;
    cuenta.abonos[abonoIndex].medioPago = medioPago;
    cuenta.abonos[abonoIndex].etiquetaCuenta = etiqueta;

    // 📥 Si el abono cambió de monto/fecha, su comisión por abono pendiente se recalcula.
    if (typeof window.ajustarComisionAbono === 'function') {
        window.ajustarComisionAbono(folio, abonoAnterior.idOperacion, nuevoMonto, nuevaFechaIso);
    }

    // 🎟️ Si este abono había emitido un cupón, cualquier corrección a su
    // fecha/monto invalida la base de ese cupón -- se anula. Si de verdad
    // sigue aplicando el beneficio, hay que volver a liquidar la cuenta para
    // que se emita uno nuevo con los datos correctos.
    if (abonoAnterior.cuponEmitidoId) {
        _cxcAnularCuponPorAbono(abonoAnterior.cuponEmitidoId, `Abono que lo generó fue corregido en folio ${folio} (monto ${_cxcDinero(abonoAnterior.monto || 0)} -> ${_cxcDinero(nuevoMonto)})`);
    }

    pagares = _cxcRecalcularCuentaPorAbonos(cuenta, pagares);

    StorageService.set("cuentasPorCobrar", cuentas);
    StorageService.set("pagaresSistema", pagares);
    _cxcRecrearMovimientosAbonos(cuenta);

    let saldosActualizados = true;
    saldosPrevios.forEach(m => {
        if (!_cxcAjustarSaldoCuentaPorCorreccion(m.cuentaId, -Number(m.monto || 0))) saldosActualizados = false;
    });
    cuenta.abonos.filter(_cxcAbonoVigente).forEach(ab => {
        if (!_cxcAjustarSaldoCuentaPorCorreccion(ab.cuentaId || ab.medioPago || 'efectivo', Number(ab.monto || 0))) saldosActualizados = false;
    });

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'CORRECCION_ABONO_CXC',
            modulo: 'CxC',
            entidad: 'Abono',
            entidadId: `${folio}#${abonoIndex + 1}`,
            detalle: `Correccion de abono: monto ${_cxcDinero(abonoAnterior.monto || 0)} -> ${_cxcDinero(nuevoMonto)}; fecha ${abonoAnterior.fechaAbonoStr || abonoAnterior.fecha || '-'} -> ${nuevaFechaVisible}; cuenta ${abonoAnterior.etiquetaCuenta || abonoAnterior.cuentaId || '-'} -> ${etiqueta}`,
            monto: nuevoMonto,
            severidad: 'riesgo',
            datos: { antes: abonoAnterior, despues: cuenta.abonos[abonoIndex] }
        });
    }

    document.getElementById('modalCorreccionAbono').remove();
    alert(saldosActualizados
        ? "Abono modificado con exito. Saldos, pagares, flujo de caja y cuentas fueron recalculados."
        : "Abono modificado, pero alguna cuenta destino no se encontro para ajustar su saldo. Revisa Mis Cuentas.");
    if (typeof renderAuditoriaAbonos === 'function') renderAuditoriaAbonos();
    if (document.querySelector('[data-modal="auditoria-cxc"]') && window._auditCuentaActual?.folio === folio && typeof buscarVentaAuditoria === 'function') {
        const inputAudit = document.getElementById('auditFolioInput');
        if (inputAudit) inputAudit.value = folio;
        buscarVentaAuditoria();
    }
};

// ==========================================
// CORRECCION / ELIMINACION DE ENGANCHE (Auditoria CxC)
// ==========================================
function _cxcMovimientoEngancheFolio(folio) {
    const movs = StorageService.get("movimientosCaja", []);
    const candidatos = movs.filter(m => String(m.referencia || '') === `VENTA-${folio}` && String(m.tipo || '').toLowerCase() === 'ingreso');
    if (!candidatos.length) return null;
    const conEtiqueta = candidatos.find(m => /enganche/i.test(String(m.concepto || '')));
    return conEtiqueta || candidatos[0];
}

window.abrirEditorEnganche = function(folio) {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const cuenta = cuentas.find(c => c.folio === folio);
    if (!cuenta) return alert("Cuenta no encontrada.");

    const engancheActual = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    const movimiento = _cxcMovimientoEngancheFolio(folio);
    const cuentaActualId = movimiento?.cuenta || movimiento?.cuentaId || 'efectivo';
    const etiquetaActual = movimiento?.etiquetaCuenta || '';
    const opcionesCuentas = _cxcOpcionesCuentasReceptoras(cuentaActualId, etiquetaActual);

    const html = `
    <div id="modalCorreccionEnganche" style="position:fixed; inset:0; background:rgba(15,23,42,0.8); z-index:10000; display:flex; justify-content:center; align-items:center; backdrop-filter:blur(4px);">
        <div style="background:white; padding:30px; border-radius:16px; width:90%; max-width:450px; box-shadow:0 25px 50px -12px rgba(0,0,0,0.5);">
            <h3 style="margin:0 0 5px 0; color:#1e40af;">✏️ Corrección de Enganche</h3>
            <p style="font-size:13px; color:#64748b; margin-top:0;">Venta: <b>${folio}</b> | Cliente: <b>${_cxcNombreClienteVigente(cuenta)}</b></p>

            <div style="margin-top:20px;">
                <label style="display:block; font-size:11px; font-weight:bold; color:#475569;">IMPORTE DEL ENGANCHE ($):</label>
                <input type="number" id="editMontoEng" value="${engancheActual}" style="width:100%; padding:12px; border-radius:8px; border:2px solid #3b82f6; margin-top:5px; font-size:18px; font-weight:bold; box-sizing:border-box; color:#1e40af;">
            </div>

            <div style="margin-top:15px;">
                <label style="display:block; font-size:11px; font-weight:bold; color:#475569;">CUENTA RECEPTORA:</label>
                <select id="editCuentaEng" style="width:100%; padding:10px; border-radius:8px; border:1px solid #cbd5e1; margin-top:5px; font-size:14px;">
                    ${opcionesCuentas}
                </select>
            </div>

            <div style="background:#fffbeb; padding:12px; border-radius:8px; margin-top:20px; border:1px solid #fcd34d;">
                <p style="margin:0; font-size:12px; color:#92400e;">⚠️ <b>Atención:</b> El saldo pendiente de la cuenta CxC y el saldo de caja/banco se recalculan automáticamente al guardar (si bajas el enganche, sube el saldo por cobrar; si lo subes, baja).</p>
            </div>

            <div style="display:flex; gap:10px; margin-top:25px;">
                <button onclick="procesarCorreccionEnganche('${folio}')"
                        style="flex:2; padding:14px; background:#2563eb; color:white; border:none; border-radius:8px; font-weight:bold; cursor:pointer; font-size:15px;">
                    💾 Guardar Cambios
                </button>
                <button onclick="document.getElementById('modalCorreccionEnganche').remove()"
                        style="flex:1; padding:14px; background:#f1f5f9; color:#475569; border:none; border-radius:8px; cursor:pointer; font-weight:bold;">
                    Cancelar
                </button>
            </div>
            <div style="margin-top:12px; text-align:center;">
                <button onclick="eliminarEngancheAuditoria('${folio}')"
                        style="background:none; border:none; color:#b91c1c; font-size:12px; font-weight:bold; cursor:pointer; text-decoration:underline;">
                    🗑️ Eliminar enganche por completo
                </button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
};

function _cxcAjustarPagaresPorEnganche(folio, cuenta, delta) {
    // El "Saldo actual" que se muestra en Mis Cuentas y en el Estado de Cuenta NO sale de
    // cuenta.saldoActual: sale de _calcularEstadoCuenta(folio), que sólo suma los pagarés
    // Pendiente/Parcial de pagaresSistema. Por eso una corrección de enganche que solo toque
    // cuenta.saldoActual es invisible para el usuario. Aquí sí tocamos los pagarés:
    // delta > 0 (subió el enganche)   -> el cliente debe MENOS: se recorta el total de pagarés
    //                                    desde el último hacia atrás (cancela/reduce), sin tocar
    //                                    los ya marcados como Pagado.
    // delta < 0 (bajó/se eliminó el enganche) -> el cliente debe MÁS: se agrega un pagaré de
    //                                    ajuste al final del plan, con nota explícita.
    if (!delta || Math.abs(delta) < 0.01) return;

    let pagares = StorageService.get("pagaresSistema", []);
    const pagaresFolio = pagares
        .filter(p => p.folio === folio && String(p.estado || '').toLowerCase() !== 'cancelado')
        .sort((a, b) => new Date(a.fechaVencimiento) - new Date(b.fechaVencimiento));

    if (delta > 0) {
        let restante = delta;
        for (let i = pagaresFolio.length - 1; i >= 0 && restante > 0.01; i--) {
            const p = pagaresFolio[i];
            if (String(p.estado || '').toLowerCase() === 'pagado') continue;
            const montoPagare = Number(p.monto || 0);
            if (montoPagare <= restante + 0.01) {
                restante = Number((restante - montoPagare).toFixed(2));
                p.estado = 'Cancelado';
                p.montoAbonado = 0;
                p.nota = `${p.nota ? p.nota + ' | ' : ''}Cancelado por corrección de enganche`;
            } else {
                p.monto = Number((montoPagare - restante).toFixed(2));
                p.nota = `${p.nota ? p.nota + ' | ' : ''}Monto ajustado por corrección de enganche`;
                restante = 0;
            }
        }
    } else {
        const extra = Number(Math.abs(delta).toFixed(2));
        const ultimo = pagaresFolio[pagaresFolio.length - 1];
        const fechaBase = ultimo ? new Date(ultimo.fechaVencimiento) : new Date();
        const per = String(cuenta.periodicidad || cuenta.plan?.periodicidad || 'semanal').toLowerCase();
        const diasPeriodo = per.includes('quincen') ? 15 : (per.includes('mensual') ? 30 : 7);
        const fechaNueva = new Date(fechaBase.getTime() + diasPeriodo * 24 * 60 * 60 * 1000);
        pagares.push({
            id: `pg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            folio,
            monto: extra,
            montoAbonado: 0,
            fechaVencimiento: window.localISO ? window.localISO(fechaNueva) : fechaNueva.toISOString(),
            estado: 'Pendiente',
            nota: 'Ajuste por corrección de enganche'
        });
    }

    StorageService.set("pagaresSistema", pagares);
}

window.procesarCorreccionEnganche = function(folio) {
    if (window.AuditService?.requireAdmin) {
        if (!window.AuditService.requireAdmin('corregir enganche CxC')) return;
    } else {
        const sesion = (() => { try { return JSON.parse(sessionStorage.getItem('sesionActiva') || 'null'); } catch { return null; } })();
        if (!sesion || (sesion.rol !== 'admin' && sesion.rol !== 'Administrador')) return alert("Acceso denegado: solo administradores.");
    }

    const nuevoMonto = parseFloat(document.getElementById('editMontoEng').value);
    const selCuenta = document.getElementById('editCuentaEng');
    if (isNaN(nuevoMonto) || nuevoMonto < 0) return alert("Importe inválido.");

    if (nuevoMonto === 0) {
        document.getElementById('modalCorreccionEnganche')?.remove();
        return window.eliminarEngancheAuditoria(folio);
    }

    const cuentaId = selCuenta.value;
    const etiqueta = selCuenta.options[selCuenta.selectedIndex].getAttribute('data-nombre') || selCuenta.options[selCuenta.selectedIndex].text || cuentaId;
    const isCajaDestino = String(cuentaId).startsWith('caja_') || cuentaId === 'efectivo';
    const medioPago = isCajaDestino ? 'efectivo' : 'transferencia';

    let cuentas = StorageService.get("cuentasPorCobrar", []);
    const idxCuenta = cuentas.findIndex(c => c.folio === folio);
    if (idxCuenta === -1) return alert("Cuenta no encontrada.");
    const cuenta = cuentas[idxCuenta];

    const engancheAnterior = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    const movimientoAnterior = _cxcMovimientoEngancheFolio(folio);
    const cuentaAnteriorId = movimientoAnterior?.cuenta || movimientoAnterior?.cuentaId || 'efectivo';

    let saldosActualizados = true;
    if (engancheAnterior > 0) {
        if (!_cxcAjustarSaldoCuentaPorCorreccion(cuentaAnteriorId, -engancheAnterior)) saldosActualizados = false;
    }
    if (!_cxcAjustarSaldoCuentaPorCorreccion(cuentaId, nuevoMonto)) saldosActualizados = false;

    let movimientosCaja = StorageService.get("movimientosCaja", []);
    const idxMov = movimientoAnterior ? movimientosCaja.findIndex(m => m.id === movimientoAnterior.id) : -1;
    if (idxMov !== -1) {
        movimientosCaja[idxMov].monto = nuevoMonto;
        movimientosCaja[idxMov].cuenta = cuentaId;
        movimientosCaja[idxMov].etiquetaCuenta = etiqueta;
        movimientosCaja[idxMov].medioPago = medioPago;
    } else {
        movimientosCaja.push({
            id: Date.now() + Math.random(),
            folio,
            fecha: cuenta.fechaVenta || (window.localISO ? window.localISO(new Date()) : new Date().toISOString()),
            tipo: "ingreso",
            monto: nuevoMonto,
            concepto: `Enganche credito - ${_cxcNombreClienteVigente(cuenta)} (Folio: ${folio})`,
            referencia: `VENTA-${folio}`,
            cuenta: cuentaId,
            medioPago,
            etiquetaCuenta: etiqueta
        });
    }
    StorageService.set("movimientosCaja", movimientosCaja);

    const delta = nuevoMonto - engancheAnterior; // positivo = mas enganche = menos saldo por cobrar
    cuenta.engancheRecibido = nuevoMonto;
    if (cuenta.enganche !== undefined) cuenta.enganche = nuevoMonto;

    _cxcAjustarPagaresPorEnganche(folio, cuenta, delta);

    cuentas[idxCuenta] = cuenta;
    StorageService.set("cuentasPorCobrar", cuentas);

    // El saldo real que se muestra en todo el sistema sale de _calcularEstadoCuenta (pagarés),
    // no de cuenta.saldoActual. Recalculamos aqui para mantener ese campo (usado como respaldo
    // en algunos lugares) sincronizado con la realidad ya reflejada en los pagarés.
    const estadoCtaTrasAjuste = window._calcularEstadoCuenta(folio);
    if (estadoCtaTrasAjuste) {
        cuenta.saldoActual = Number(estadoCtaTrasAjuste.saldoTotal || 0);
        cuenta.estado = estadoCtaTrasAjuste.estadoGeneral === 'Saldado' ? 'Saldado' : (cuenta.estado === 'Saldado' ? 'Pendiente' : cuenta.estado);
        cuentas[idxCuenta] = cuenta;
        StorageService.set("cuentasPorCobrar", cuentas);
    }

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'CORRECCION_ENGANCHE_CXC',
            modulo: 'CxC',
            entidad: 'Enganche',
            entidadId: folio,
            detalle: `Correccion de enganche: monto ${_cxcDinero(engancheAnterior)} -> ${_cxcDinero(nuevoMonto)}; cuenta ${cuentaAnteriorId} -> ${etiqueta}`,
            monto: nuevoMonto,
            severidad: 'riesgo',
            datos: { antes: { monto: engancheAnterior, cuenta: cuentaAnteriorId }, despues: { monto: nuevoMonto, cuenta: cuentaId } }
        });
    }

    document.getElementById('modalCorreccionEnganche')?.remove();
    alert(saldosActualizados
        ? "Enganche corregido con exito. Saldo CxC, caja/banco y estado de cuenta fueron actualizados."
        : "Enganche corregido, pero alguna cuenta destino no se encontro para ajustar su saldo. Revisa Mis Cuentas.");

    if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
    if (document.querySelector('[data-modal="auditoria-cxc"]') && window._auditCuentaActual?.folio === folio && typeof buscarVentaAuditoria === 'function') {
        const inputAudit = document.getElementById('auditFolioInput');
        if (inputAudit) inputAudit.value = folio;
        buscarVentaAuditoria();
    }
};

window.eliminarEngancheAuditoria = function(folio) {
    if (window.AuditService?.requireAdmin) {
        if (!window.AuditService.requireAdmin('eliminar enganche CxC')) return;
    } else {
        const sesion = (() => { try { return JSON.parse(sessionStorage.getItem('sesionActiva') || 'null'); } catch { return null; } })();
        if (!sesion || (sesion.rol !== 'admin' && sesion.rol !== 'Administrador')) return alert("Acceso denegado: solo administradores.");
    }

    let cuentas = StorageService.get("cuentasPorCobrar", []);
    const idxCuenta = cuentas.findIndex(c => c.folio === folio);
    if (idxCuenta === -1) return alert("Cuenta no encontrada.");
    const cuenta = cuentas[idxCuenta];

    const engancheAnterior = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    if (engancheAnterior <= 0) return alert("Esta cuenta no tiene enganche registrado para eliminar.");

    const msg = `ELIMINAR ENGANCHE\n\nFolio: ${folio}\nCliente: ${_cxcNombreClienteVigente(cuenta)}\nMonto: ${_cxcDinero(engancheAnterior)}\n\nEsto quitara el enganche de la cuenta, sumara ese monto al saldo pendiente por cobrar y retirara el ingreso de caja/banco.\n\nDeseas continuar?`;
    if (!confirm(msg)) return;

    const motivo = prompt("Motivo de eliminacion del enganche:");
    if (motivo === null) return;
    if (!String(motivo).trim()) return alert("El motivo es obligatorio para eliminar el enganche.");

    const movimiento = _cxcMovimientoEngancheFolio(folio);
    const cuentaAnteriorId = movimiento?.cuenta || movimiento?.cuentaId || 'efectivo';

    let saldosActualizados = true;
    if (!_cxcAjustarSaldoCuentaPorCorreccion(cuentaAnteriorId, -engancheAnterior)) saldosActualizados = false;

    let movimientosCaja = StorageService.get("movimientosCaja", []);
    if (movimiento) {
        movimientosCaja = movimientosCaja.filter(m => m.id !== movimiento.id);
        StorageService.set("movimientosCaja", movimientosCaja);
    }

    cuenta.enganchesEliminados = cuenta.enganchesEliminados || [];
    cuenta.enganchesEliminados.push({
        monto: engancheAnterior,
        cuenta: cuentaAnteriorId,
        fechaEliminacion: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
        motivoEliminacion: String(motivo).trim()
    });

    cuenta.engancheRecibido = 0;
    if (cuenta.enganche !== undefined) cuenta.enganche = 0;

    _cxcAjustarPagaresPorEnganche(folio, cuenta, -engancheAnterior);

    cuentas[idxCuenta] = cuenta;
    StorageService.set("cuentasPorCobrar", cuentas);

    const estadoCtaTrasAjuste = window._calcularEstadoCuenta(folio);
    if (estadoCtaTrasAjuste) {
        cuenta.saldoActual = Number(estadoCtaTrasAjuste.saldoTotal || 0);
        cuenta.estado = estadoCtaTrasAjuste.estadoGeneral === 'Saldado' ? 'Saldado' : (cuenta.estado === 'Saldado' ? 'Pendiente' : cuenta.estado);
        cuentas[idxCuenta] = cuenta;
        StorageService.set("cuentasPorCobrar", cuentas);
    }

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'ELIMINACION_ENGANCHE_CXC',
            modulo: 'CxC',
            entidad: 'Enganche',
            entidadId: folio,
            detalle: `Eliminacion de enganche por ${_cxcDinero(engancheAnterior)}. Motivo: ${String(motivo).trim()}`,
            monto: engancheAnterior,
            severidad: 'critica',
            datos: { motivo: String(motivo).trim(), cuentaOrigen: cuentaAnteriorId }
        });
    }

    document.getElementById('modalCorreccionEnganche')?.remove();
    alert(saldosActualizados
        ? "Enganche eliminado. Se reverso el ingreso de caja/banco y se sumo el monto al saldo pendiente de la cuenta."
        : "Enganche eliminado, pero alguna cuenta de caja/banco no se encontro para ajustar saldo. Revisa Mis Cuentas.");

    if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
    if (document.querySelector('[data-modal="auditoria-cxc"]') && window._auditCuentaActual?.folio === folio && typeof buscarVentaAuditoria === 'function') {
        const inputAudit = document.getElementById('auditFolioInput');
        if (inputAudit) inputAudit.value = folio;
        buscarVentaAuditoria();
    }
};

// ==========================================
// ESTADO DE CUENTA PROFESIONAL / TICKET
// ==========================================
function _cxcEstadoCuentaFecha(valor) {
    return _cxcFechaVista(valor);
}

function _cxcEstadoCuentaAbonos(cuenta) {
    return (cuenta?.abonos || [])
        .filter(a => !a.cancelado && !a.canceladoPorVenta && !a.canceladoPorApartado)
        .slice()
        .sort((a, b) => {
            const fa = new Date(_cxcFechaClave(_cxcFechaAbonoBase(a)) || _cxcFechaAbonoBase(a) || 0).getTime() || 0;
            const fb = new Date(_cxcFechaClave(_cxcFechaAbonoBase(b)) || _cxcFechaAbonoBase(b) || 0).getTime() || 0;
            return fa - fb;
        });
}

function _cxcEstadoCuentaModelo(folio) {
    const estadoCta = window._calcularEstadoCuenta(folio);
    if (!estadoCta) return null;

    const cuenta = estadoCta.cuenta;
    const abonos = _cxcEstadoCuentaAbonos(cuenta);
    const articulos = Array.isArray(cuenta.articulos) ? cuenta.articulos : [];
    const precioContado = _cxcImporteContadoCuenta(cuenta);
    const enganche = Number(cuenta.engancheRecibido || cuenta.enganche || 0);
    const plan = cuenta.plan || cuenta.planCredito || {};
    const pagaresContrato = (estadoCta.pagares || []).filter(p => String(p.estado || '').toLowerCase() !== 'cancelado');
    const totalPagaresContrato = pagaresContrato.reduce((s, p) => s + Number(p.monto || 0), 0);
    const totalCredito = totalPagaresContrato > 0
        ? totalPagaresContrato
        : Math.max(
            Number(plan.total || 0),
            Number(cuenta.saldoOriginal || 0),
            Number(cuenta.totalCredito || cuenta.totalFinanciado || 0),
            Number(estadoCta.saldoTotal || 0)
        );
    const totalAbonos = abonos.reduce((s, a) => s + Number(a.monto || a.montoAbonado || 0), 0);
    // 🛡️ Condonaciones de política de pago anticipado ligadas a este folio
    // (_cxcRegistrarCondonacionPolitica). Sin esto, totalCredito - totalAbonos
    // no coincide con el saldo real cuando parte del saldo se perdonó en vez
    // de cobrarse -- el estado de cuenta debe dejarlo explícito, no solo
    // "absorberlo" en silencio al topar el saldo en $0.
    const condonaciones = StorageService.get('condonacionesPolitica', []).filter(c => c.folioOrigen === folio);
    const totalCondonado = condonaciones.reduce((s, c) => s + Number(c.monto || 0), 0);
    const totalPagadoCliente = enganche + totalAbonos;
    const periodicidad = cuenta.periodicidad || plan.periodicidad || 'semanal';
    const pagosPlan = Number(plan.pagos || plan.plazo || plan.semanas || pagaresContrato.length || 0);
    const abonoPeriodo = Number(plan.abono || (pagosPlan ? totalCredito / pagosPlan : 0));
    const fechaVenta = cuenta.fechaVenta || cuenta.fecha || cuenta.fechaIso || '';
    const saldoActual = Number(estadoCta.saldoTotal || 0);
    const estatus = estadoCta.estadoGeneral || cuenta.estado || 'Activo';

    // 🔐 Nombre/teléfono/dirección a MOSTRAR siempre vigentes desde la
    // tabla "clientes" (no la copia congelada guardada en la cuenta).
    const clienteCanonico = (typeof window.obtenerClienteCanonico === 'function')
        ? window.obtenerClienteCanonico(cuenta.clienteId, cuenta.nombre || cuenta.clienteNombre, cuenta.telefono)
        : null;
    const clienteNombreVigente = clienteCanonico?.nombre || cuenta.nombre || cuenta.clienteNombre || 'Cliente';
    const clienteTelefonoVigente = clienteCanonico?.telefono || cuenta.telefono || '';
    const clienteDireccionVigente = clienteCanonico?.direccion || cuenta.direccion || '';

    return {
        folio,
        cuenta,
        estadoCta,
        abonos,
        condonaciones,
        totalCondonado,
        articulos,
        precioContado,
        totalCredito,
        enganche,
        totalAbonos,
        totalPagadoCliente,
        saldoActual,
        fechaVenta,
        estatus,
        periodicidad,
        pagosPlan,
        abonoPeriodo,
        montoVencido: Number(estadoCta.montoVencido || 0),
        diasMaxAtraso: Number(estadoCta.diasMaxAtraso || 0),
        clienteNombreVigente,
        clienteTelefonoVigente,
        clienteDireccionVigente
    };
}

function _cxcEstadoCuentaCondiciones(m) {
    const plazo = m.pagosPlan > 0
        ? `${m.pagosPlan} pago(s) con periodicidad ${m.periodicidad}`
        : `Periodicidad ${m.periodicidad}`;
    return [
        `Venta registrada el ${_cxcEstadoCuentaFecha(m.fechaVenta)} bajo folio ${m.folio}.`,
        `Plazo contratado: ${plazo}.`,
        `El saldo se determina con base en el total de credito, menos los abonos autorizados y registrados en sistema.`,
        `Los precios de contado corresponden a la venta original; cambios posteriores del catalogo no modifican este estado de cuenta.`,
        `Conserve este documento como referencia informativa. Cualquier aclaracion debe validarse contra recibos de pago y autorizaciones del sistema.`
    ];
}

function _cxcEstadoCuentaCss() {
    return `<style>
        .mmp-edo-wrap{font-family:Arial,Helvetica,sans-serif;color:#172033;background:#fff;max-width:860px;margin:0 auto;line-height:1.35;}
        .mmp-edo-head{background:#0f172a;color:white;padding:22px 26px;border-radius:14px 14px 0 0;display:flex;justify-content:space-between;gap:18px;align-items:flex-start;}
        .mmp-edo-brandbox{display:flex;align-items:center;gap:13px;}
        .mmp-edo-logo{width:56px;height:56px;object-fit:contain;background:white;border-radius:8px;padding:5px;flex:0 0 auto;}
        .mmp-edo-brand{font-size:22px;font-weight:900;letter-spacing:.03em;text-transform:uppercase;}
        .mmp-edo-sub{font-size:12px;color:#cbd5e1;margin-top:4px;}
        .mmp-edo-folio{text-align:right;font-size:13px;color:#dbeafe;}
        .mmp-edo-folio b{display:block;color:white;font-size:20px;margin-top:3px;}
        .mmp-edo-band{border:1px solid #dbe2ea;border-top:0;border-radius:0 0 14px 14px;padding:22px 26px;}
        .mmp-edo-row{display:grid;grid-template-columns:1.25fr .75fr;gap:18px;margin-bottom:18px;}
        .mmp-edo-box{border:1px solid #dbe2ea;background:#f8fafc;border-radius:10px;padding:14px;}
        .mmp-edo-label{font-size:10px;text-transform:uppercase;color:#64748b;font-weight:900;letter-spacing:.04em;margin-bottom:5px;}
        .mmp-edo-value{font-size:16px;font-weight:900;color:#0f172a;}
        .mmp-edo-status{display:inline-block;border-radius:999px;padding:6px 12px;font-size:11px;font-weight:900;text-transform:uppercase;}
        .mmp-edo-status.ok{background:#dcfce7;color:#166534;}.mmp-edo-status.warn{background:#fef3c7;color:#92400e;}.mmp-edo-status.bad{background:#fee2e2;color:#991b1b;}.mmp-edo-status.info{background:#dbeafe;color:#1e40af;}
        .mmp-edo-metrics{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin:18px 0;}
        .mmp-edo-metric{border:1px solid #dbe2ea;border-radius:10px;padding:12px;background:white;min-height:78px;}
        .mmp-edo-metric strong{display:block;font-size:18px;color:#0f172a;margin-top:5px;}
        .mmp-edo-metric.primary{background:#eff6ff;border-color:#bfdbfe;}.mmp-edo-metric.green{background:#f0fdf4;border-color:#bbf7d0;}.mmp-edo-metric.red{background:#fff1f2;border-color:#fecdd3;}
        .mmp-edo-section{margin-top:20px;}.mmp-edo-title{font-size:14px;font-weight:900;color:#0f172a;text-transform:uppercase;letter-spacing:.03em;border-bottom:2px solid #0f172a;padding-bottom:7px;margin-bottom:10px;}
        .mmp-edo-table{width:100%;border-collapse:collapse;font-size:12px;}.mmp-edo-table th{background:#f1f5f9;color:#475569;text-align:left;padding:8px;border-bottom:1px solid #cbd5e1;text-transform:uppercase;font-size:10px;}.mmp-edo-table td{padding:9px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top;}
        .mmp-edo-right{text-align:right;}.mmp-edo-center{text-align:center;}.mmp-edo-muted{color:#64748b;font-size:11px;}.mmp-edo-total{font-weight:900;color:#15803d;}.mmp-edo-saldo{font-weight:900;color:#be123c;}
        .mmp-edo-conditions{background:#f8fafc;border:1px solid #dbe2ea;border-radius:10px;padding:14px 16px;font-size:11px;color:#334155;}.mmp-edo-conditions ol{margin:0;padding-left:18px;}.mmp-edo-conditions li{margin:5px 0;}
        .mmp-edo-footer{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:28px;font-size:11px;color:#64748b;}.mmp-edo-sign{border-top:1px solid #0f172a;text-align:center;padding-top:8px;color:#0f172a;font-weight:900;}
        .mmp-edo-actions{position:sticky;top:0;z-index:5;background:#e2e8f0;padding:12px;border-radius:12px;margin-bottom:12px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;}.mmp-edo-actions button{border:0;border-radius:8px;padding:10px 15px;font-weight:900;cursor:pointer;}.mmp-edo-blue{background:#1e40af;color:white;}.mmp-edo-green{background:#047857;color:white;}.mmp-edo-gray{background:#f8fafc;color:#475569;}
        @media(max-width:760px){.mmp-edo-head,.mmp-edo-row{grid-template-columns:1fr;display:block}.mmp-edo-folio{text-align:left;margin-top:12px}.mmp-edo-metrics{grid-template-columns:repeat(2,minmax(0,1fr));}.mmp-edo-band{padding:16px}.mmp-edo-table{font-size:11px;}}
        @media print{.no-print,.mmp-edo-actions{display:none!important}.mmp-edo-wrap{max-width:none}.mmp-edo-head{border-radius:0}.mmp-edo-band{border-radius:0}}
    </style>`;
}

function _cxcEstadoCuentaStatusClass(estatus) {
    const e = String(estatus || '').toLowerCase();
    if (e.includes('sald')) return 'ok';
    if (e.includes('corriente')) return 'info';
    if (e.includes('promesa')) return 'warn';
    if (e.includes('atras') || e.includes('crit') || e.includes('venc')) return 'bad';
    return 'warn';
}

function _cxcEstadoCuentaProductosRows(m) {
    if (!m.articulos.length) {
        return `<tr><td colspan="4" class="mmp-edo-center mmp-edo-muted">Sin detalle de productos en esta venta.</td></tr>`;
    }
    return m.articulos.map(a => {
        const cantidad = Number(a.cantidad || 1);
        const precio = Number(a.precioContado || a.precio || 0);
        const contadoLinea = precio * cantidad;
        const totalVentaCredito = Number(m.totalCredito || 0) + Number(m.enganche || 0);
        const importeVenta = m.articulos.length === 1
            ? totalVentaCredito
            : (m.precioContado > 0 ? (contadoLinea / m.precioContado) * totalVentaCredito : contadoLinea);
        const color = a.colorElegido ? `<div class="mmp-edo-muted">Color: ${_cxcEscHTML(a.colorElegido)}</div>` : '';
        return `<tr><td><strong>${_cxcEscHTML(a.nombre || a.productoNombre || 'Producto')}</strong>${color}</td><td class="mmp-edo-center">${cantidad}</td><td class="mmp-edo-right">${_cxcDinero(precio)}</td><td class="mmp-edo-right"><strong>${_cxcDinero(importeVenta)}</strong></td></tr>`;
    }).join('');
}

function _cxcEstadoCuentaAbonosRows(m) {
    // 🛡️ El enganche va en un renglón PROPIO, fijo arriba de los abonos
    // (no se intercala por fecha como el resto) -- así el cliente ve de
    // entrada cuánto dio al momento de la compra, antes de ver sus abonos
    // posteriores. Para que el saldo siga cuadrando: m.totalCredito YA es
    // el crédito financiado SIN el enganche (así lo calcula
    // _cxcEstadoCuentaModelo), así que el renglón de enganche arranca
    // desde totalCredito + enganche (el total real de la venta) y baja a
    // totalCredito -- justo el punto de partida que ya usaban los abonos.
    // El saldo final sigue siendo el mismo de siempre (m.saldoActual).
    const enganche = Number(m.enganche || 0);
    const filaEnganche = enganche > 0.01
        ? `<tr style="background:#f8fafc;"><td>—</td><td>${_cxcEstadoCuentaFecha(m.fechaVenta)}</td><td><strong>Enganche (al momento de la compra)</strong></td><td class="mmp-edo-right mmp-edo-total">${_cxcDinero(enganche)}</td><td class="mmp-edo-right mmp-edo-saldo">${_cxcDinero(Number(m.totalCredito || 0))}</td></tr>`
        : '';

    const eventos = _cxcEstadoCuentaEventos(m);
    if (!eventos.length) {
        return filaEnganche || `<tr><td colspan="5" class="mmp-edo-center mmp-edo-muted">Sin abonos registrados.</td></tr>`;
    }
    // 🛡️ Este documento va del más antiguo al más reciente (como un estado
    // de cuenta bancario), a diferencia de otros listados del sistema. El
    // saldo corrido está anclado al enganche (fijo arriba): si se mostrara
    // más-reciente-primero, el saldo brincaría de forma ilógica al leer de
    // arriba a abajo (baja a $0 y luego "sube"). Así SIEMPRE baja leyendo
    // hacia abajo. Los eventos (abonos + condonaciones intercaladas por
    // fecha) ya vienen ascendentes de _cxcEstadoCuentaEventos.
    //
    // 🛡️ Las condonaciones (saldo perdonado por política de pago
    // anticipado) NO son un pago del cliente: no llevan número de abono,
    // pero SÍ reducen el saldo en su punto de la línea de tiempo. Sin esto,
    // totalCredito menos la suma de abonos no cuadraba con el saldo real.
    let saldo = Number(m.totalCredito || 0);
    const filas = eventos.map(ev => {
        saldo = Math.max(0, saldo - ev.monto);
        if (ev.tipo === 'condonacion') {
            return `<tr style="background:#fef2f2;"><td>—</td><td>${_cxcEstadoCuentaFecha(ev.fecha)}</td><td><strong>Condonado</strong> -- ${_cxcEscHTML(ev.medio)}</td><td class="mmp-edo-right mmp-edo-total" style="color:#b91c1c;">${_cxcDinero(ev.monto)}</td><td class="mmp-edo-right mmp-edo-saldo">${_cxcDinero(saldo)}</td></tr>`;
        }
        return `<tr><td>${ev.num}</td><td>${_cxcEstadoCuentaFecha(ev.fecha)}</td><td>${_cxcEscHTML(ev.medio)}</td><td class="mmp-edo-right mmp-edo-total">${_cxcDinero(ev.monto)}</td><td class="mmp-edo-right mmp-edo-saldo">${_cxcDinero(saldo)}</td></tr>`;
    });
    return filaEnganche + filas.join('');
}

// 🛡️ Línea de tiempo del estado de cuenta: abonos (en el orden en que ya
// vienen del modelo, ascendente) con las condonaciones de política
// intercaladas por fecha real. Cada abono lleva su número cronológico
// (`num`); las condonaciones no. Ante fecha igual, el abono va primero.
function _cxcEstadoCuentaEventos(m) {
    const ms = (f) => {
        const d = (window.parseFechaMX ? window.parseFechaMX(f) : new Date(f || 0));
        const t = d instanceof Date ? d.getTime() : Number(d);
        return Number.isFinite(t) ? t : 0;
    };
    let num = 0;
    const abonos = (Array.isArray(m.abonos) ? m.abonos : []).map(a => {
        const fecha = _cxcFechaAbonoBase(a);
        return { tipo: 'abono', num: ++num, fecha, ms: ms(fecha), monto: Number(a.monto || a.montoAbonado || 0), medio: a.etiquetaCuenta || a.medioPago || a.cuentaId || 'Efectivo' };
    });
    const conds = (Array.isArray(m.condonaciones) ? m.condonaciones : [])
        .map(c => ({ tipo: 'condonacion', fecha: c.fecha, ms: ms(c.fecha), monto: Number(c.monto || 0), medio: c.motivo || 'Condonación por política de pago anticipado' }))
        .sort((x, y) => x.ms - y.ms);
    const out = [];
    let ci = 0;
    abonos.forEach(ev => {
        while (ci < conds.length && conds[ci].ms < ev.ms) out.push(conds[ci++]);
        out.push(ev);
    });
    while (ci < conds.length) out.push(conds[ci++]);
    return out;
}

function _cxcEstadoCuentaHtml(m, opts = {}) {
    const condiciones = _cxcEstadoCuentaCondiciones(m).map(x => `<li>${_cxcEscHTML(x)}</li>`).join('');
    const statusClass = _cxcEstadoCuentaStatusClass(m.estatus);
    const alerta = m.montoVencido > 0
        ? `<div class="mmp-edo-box" style="background:#fef2f2;border-color:#fecaca;color:#991b1b;margin-top:12px;"><strong>Atencion:</strong> existe monto vencido por ${_cxcDinero(m.montoVencido)}${m.diasMaxAtraso ? `, con atraso maximo de ${m.diasMaxAtraso} dia(s)` : ''}.</div>`
        : '';
    return `${_cxcEstadoCuentaCss()}
    <div class="mmp-edo-wrap">
        <header class="mmp-edo-head">
            <div class="mmp-edo-brandbox">
                <img class="mmp-edo-logo" src="img/Logo.svg" alt="Mi Pueblito" onerror="this.style.display='none'">
                <div><div class="mmp-edo-brand">Muebleria Mi Pueblito</div><div class="mmp-edo-sub">Estado de cuenta de cliente</div></div>
            </div>
            <div class="mmp-edo-folio">Folio de venta<b>${_cxcEscHTML(m.folio)}</b><div>Emision: ${_cxcEstadoCuentaFecha(new Date())}</div></div>
        </header>
        <section class="mmp-edo-band">
            <div class="mmp-edo-row">
                <div class="mmp-edo-box"><div class="mmp-edo-label">Cliente</div><div class="mmp-edo-value">${_cxcEscHTML(m.clienteNombreVigente)}</div><div class="mmp-edo-muted">${_cxcEscHTML(m.clienteTelefonoVigente)}${m.clienteDireccionVigente ? ` | ${_cxcEscHTML(m.clienteDireccionVigente)}` : ''}</div></div>
                <div class="mmp-edo-box"><div class="mmp-edo-label">Estatus de cuenta</div><span class="mmp-edo-status ${statusClass}">${_cxcEscHTML(m.estatus)}</span><div class="mmp-edo-muted" style="margin-top:8px;">Fecha de venta: <strong>${_cxcEstadoCuentaFecha(m.fechaVenta)}</strong></div></div>
            </div>

            <div class="mmp-edo-metrics">
                <div class="mmp-edo-metric"><div class="mmp-edo-label">Precio contado</div><strong>${_cxcDinero(m.precioContado)}</strong></div>
                <div class="mmp-edo-metric primary"><div class="mmp-edo-label">Total credito</div><strong>${_cxcDinero(m.totalCredito)}</strong></div>
                <div class="mmp-edo-metric"><div class="mmp-edo-label">Enganche</div><strong>${_cxcDinero(m.enganche)}</strong></div>
                <div class="mmp-edo-metric green"><div class="mmp-edo-label">Abonos recibidos</div><strong>${_cxcDinero(m.totalAbonos)}</strong></div>
                ${m.totalCondonado > 0.01 ? `<div class="mmp-edo-metric" style="background:#fef2f2;"><div class="mmp-edo-label" style="color:#b91c1c;">Condonado</div><strong style="color:#b91c1c;">${_cxcDinero(m.totalCondonado)}</strong></div>` : ''}
                <div class="mmp-edo-metric ${m.saldoActual > 0 ? 'red' : 'green'}"><div class="mmp-edo-label">Saldo actual</div><strong>${_cxcDinero(m.saldoActual)}</strong></div>
            </div>

            <div class="mmp-edo-row">
                <div class="mmp-edo-box"><div class="mmp-edo-label">Condiciones de credito</div><div class="mmp-edo-value">${m.pagosPlan || '-'} pago(s) ${_cxcEscHTML(m.periodicidad)}</div><div class="mmp-edo-muted">Abono por periodo: ${m.abonoPeriodo ? _cxcDinero(m.abonoPeriodo) : '-'}</div></div>
                <div class="mmp-edo-box"><div class="mmp-edo-label">Total pagado por cliente</div><div class="mmp-edo-value">${_cxcDinero(m.totalPagadoCliente)}</div><div class="mmp-edo-muted">Enganche + abonos autorizados${m.totalCondonado > 0.01 ? ` (más ${_cxcDinero(m.totalCondonado)} condonado)` : ''}</div></div>
            </div>
            ${alerta}

            <div class="mmp-edo-section"><div class="mmp-edo-title">Productos de la venta</div><table class="mmp-edo-table"><thead><tr><th>Producto</th><th class="mmp-edo-center">Cant.</th><th class="mmp-edo-right">Precio contado</th><th class="mmp-edo-right">Importe venta</th></tr></thead><tbody>${_cxcEstadoCuentaProductosRows(m)}</tbody></table></div>
            <div class="mmp-edo-section"><div class="mmp-edo-title">Historial de abonos</div><table class="mmp-edo-table"><thead><tr><th>#</th><th>Fecha</th><th>Medio / cuenta</th><th class="mmp-edo-right">Importe</th><th class="mmp-edo-right">Saldo despues</th></tr></thead><tbody>${_cxcEstadoCuentaAbonosRows(m)}</tbody></table></div>
            <div class="mmp-edo-section"><div class="mmp-edo-title">Condiciones generales</div><div class="mmp-edo-conditions"><ol>${condiciones}</ol></div></div>
            <div class="mmp-edo-footer"><div>Documento informativo generado desde el sistema. No sustituye recibos individuales de abono.</div><div class="mmp-edo-sign">Cliente / Recibe</div></div>
        </section>
    </div>`;
}

function _cxcEstadoCuentaTicketBody(m) {
    const linea = '--------------------------------';
    const productos = m.articulos.length
        ? m.articulos.map(a => `${a.nombre || a.productoNombre || 'Producto'} x${a.cantidad || 1}\n  ${_cxcDinero(Number(a.precioContado || a.precio || 0))}`).join('\n')
        : 'Sin detalle de productos';
    // 📅 Más antiguo primero (igual que la tabla del documento de
    // pagarés -- ver nota en _cxcEstadoCuentaAbonosRows): el enganche va
    // fijo arriba y los abonos lo siguen en orden cronológico real, para
    // que lea como una sola línea de tiempo.
    const engancheLinea = Number(m.enganche || 0) > 0.01
        ? `Enganche. ${_cxcEstadoCuentaFecha(m.fechaVenta)}  ${_cxcDinero(m.enganche)}\n`
        : '';
    // Condonaciones intercaladas por fecha con los abonos (ver
    // _cxcEstadoCuentaEventos).
    const eventosTicket = _cxcEstadoCuentaEventos(m);
    const abonos = eventosTicket.length
        ? engancheLinea + eventosTicket.map(ev => ev.tipo === 'condonacion'
            ? `Condonado. ${_cxcEstadoCuentaFecha(ev.fecha)}  ${_cxcDinero(ev.monto)}`
            : `${ev.num}. ${_cxcEstadoCuentaFecha(ev.fecha)}  ${_cxcDinero(ev.monto)}`).join('\n')
        : (engancheLinea || 'Sin abonos registrados');
    return `<div style="font-family:'Courier New',monospace;font-size:11px;line-height:1.25;color:#000;">
        <div style="text-align:center;"><img src="img/Logo.svg" alt="Mi Pueblito" style="width:48px;height:48px;object-fit:contain;" onerror="this.style.display='none'"></div>
        <div style="text-align:center;font-weight:bold;">MUEBLERIA MI PUEBLITO</div>
        <div style="text-align:center;">ESTADO DE CUENTA</div>
        <div>${linea}</div>
        <div>Folio: ${_cxcEscHTML(m.folio)}</div>
        <div>Cliente: ${_cxcEscHTML(m.clienteNombreVigente)}</div>
        <div>Fecha venta: ${_cxcEstadoCuentaFecha(m.fechaVenta)}</div>
        <div>Estatus: ${_cxcEscHTML(m.estatus)}</div>
        <div>${linea}</div>
        <div>Precio contado: ${_cxcDinero(m.precioContado)}</div>
        <div>Total credito : ${_cxcDinero(m.totalCredito)}</div>
        <div>Enganche      : ${_cxcDinero(m.enganche)}</div>
        <div>Abonos        : ${_cxcDinero(m.totalAbonos)}</div>
        <div>Saldo actual  : ${_cxcDinero(m.saldoActual)}</div>
        <div>Plazo         : ${m.pagosPlan || '-'} pago(s) ${_cxcEscHTML(m.periodicidad)}</div>
        <div>Abono periodo : ${m.abonoPeriodo ? _cxcDinero(m.abonoPeriodo) : '-'}</div>
        <div>${linea}</div>
        <div><b>PRODUCTOS</b></div>
        <pre style="font-family:'Courier New',monospace;white-space:pre-wrap;margin:3px 0;">${_cxcEscHTML(productos)}</pre>
        <div>${linea}</div>
        <div><b>ABONOS</b></div>
        <pre style="font-family:'Courier New',monospace;white-space:pre-wrap;margin:3px 0;">${_cxcEscHTML(abonos)}</pre>
        <div>${linea}</div>
        <div style="font-size:10px;">Los precios corresponden a la venta original. Documento informativo; conserve sus recibos de abono.</div>
    </div>`;
}

// ================================================================
// ESTADO DE CUENTA POR ANTIGÜEDAD DE ABONOS
// Misma informacion de venta/abonos que el estado de cuenta por
// pagares, pero la clasificacion de riesgo viene del mismo motor
// que ya usan los reportes y alertas (CobranzaRiskService), es
// decir: dias desde el ultimo abono, no fechas de pagare.
// ================================================================
function _cxcEstadoCuentaModeloAntiguedad(folio) {
    const base = _cxcEstadoCuentaModelo(folio);
    if (!base) return null;
    if (typeof window.CobranzaRiskService?.analizarCuenta !== 'function') {
        return { ...base, antiguedad: null };
    }
    const analisis = window.CobranzaRiskService.analizarCuenta(base.cuenta, {
        estadoCuenta: base.estadoCta,
        pagaresSistema: StorageService.get('pagaresSistema', [])
    });
    return { ...base, antiguedad: analisis };
}

function _cxcEstadoCuentaStatusClassAntiguedad(key) {
    if (key === 'saldado') return 'ok';
    if (key === 'bajo') return 'info';
    if (key === 'riesgo') return 'warn';
    return 'bad'; // alto, alerta
}

function _cxcEstadoCuentaHtmlAntiguedad(m, opts = {}) {
    const a = m.antiguedad || {};
    const condiciones = _cxcEstadoCuentaCondiciones(m).map(x => `<li>${_cxcEscHTML(x)}</li>`).join('');
    const statusClass = _cxcEstadoCuentaStatusClassAntiguedad(a.key);
    const promesaTxt = a.promesa?.vigente
        ? `<div class="mmp-edo-muted" style="margin-top:8px;">Promesa de pago vigente: <strong>${_cxcEstadoCuentaFecha(a.promesa.fecha)}</strong></div>`
        : '';
    const alerta = (Number(a.diasSinPago || 0) > 30)
        ? `<div class="mmp-edo-box" style="background:${a.bg || '#fef2f2'};border-color:${a.borde || '#fecaca'};color:${a.color || '#991b1b'};margin-top:12px;">
               <strong>Atencion:</strong> sin abonos desde hace <strong>${a.diasSinPago} dia(s)</strong> (ultimo abono: ${a.fechaUltimoPago ? _cxcEstadoCuentaFecha(a.fechaUltimoPago) : 'sin registro'}).
               ${a.accion ? ` Accion sugerida: ${_cxcEscHTML(a.accion)}.` : ''}
           </div>`
        : '';
    return `${_cxcEstadoCuentaCss()}
    <div class="mmp-edo-wrap">
        <header class="mmp-edo-head">
            <div class="mmp-edo-brandbox">
                <img class="mmp-edo-logo" src="img/Logo.svg" alt="Mi Pueblito" onerror="this.style.display='none'">
                <div><div class="mmp-edo-brand">Muebleria Mi Pueblito</div><div class="mmp-edo-sub">Estado de cuenta - antiguedad de abonos</div></div>
            </div>
            <div class="mmp-edo-folio">Folio de venta<b>${_cxcEscHTML(m.folio)}</b><div>Emision: ${_cxcEstadoCuentaFecha(new Date())}</div></div>
        </header>
        <section class="mmp-edo-band">
            <div class="mmp-edo-row">
                <div class="mmp-edo-box"><div class="mmp-edo-label">Cliente</div><div class="mmp-edo-value">${_cxcEscHTML(m.clienteNombreVigente)}</div><div class="mmp-edo-muted">${_cxcEscHTML(m.clienteTelefonoVigente)}${m.clienteDireccionVigente ? ` | ${_cxcEscHTML(m.clienteDireccionVigente)}` : ''}</div></div>
                <div class="mmp-edo-box"><div class="mmp-edo-label">Clasificacion por antiguedad</div><span class="mmp-edo-status ${statusClass}">${_cxcEscHTML(a.estadoGeneral || a.nivelRiesgo || '-')}</span><div class="mmp-edo-muted" style="margin-top:8px;">Ultimo abono: <strong>${a.fechaUltimoPago ? _cxcEstadoCuentaFecha(a.fechaUltimoPago) : 'Sin registro'}</strong> (${a.diasSinPago ?? 0} dia(s))</div>${promesaTxt}</div>
            </div>

            <div class="mmp-edo-metrics">
                <div class="mmp-edo-metric"><div class="mmp-edo-label">Precio contado</div><strong>${_cxcDinero(m.precioContado)}</strong></div>
                <div class="mmp-edo-metric primary"><div class="mmp-edo-label">Total credito</div><strong>${_cxcDinero(m.totalCredito)}</strong></div>
                <div class="mmp-edo-metric"><div class="mmp-edo-label">Enganche</div><strong>${_cxcDinero(m.enganche)}</strong></div>
                <div class="mmp-edo-metric green"><div class="mmp-edo-label">Abonos recibidos</div><strong>${_cxcDinero(m.totalAbonos)}</strong></div>
                ${m.totalCondonado > 0.01 ? `<div class="mmp-edo-metric" style="background:#fef2f2;"><div class="mmp-edo-label" style="color:#b91c1c;">Condonado</div><strong style="color:#b91c1c;">${_cxcDinero(m.totalCondonado)}</strong></div>` : ''}
                <div class="mmp-edo-metric ${m.saldoActual > 0 ? 'red' : 'green'}"><div class="mmp-edo-label">Saldo actual</div><strong>${_cxcDinero(m.saldoActual)}</strong></div>
            </div>

            <div class="mmp-edo-row">
                <div class="mmp-edo-box"><div class="mmp-edo-label">Condiciones de credito</div><div class="mmp-edo-value">${m.pagosPlan || '-'} pago(s) ${_cxcEscHTML(m.periodicidad)}</div><div class="mmp-edo-muted">Abono por periodo: ${m.abonoPeriodo ? _cxcDinero(m.abonoPeriodo) : '-'}</div></div>
                <div class="mmp-edo-box"><div class="mmp-edo-label">Total pagado por cliente</div><div class="mmp-edo-value">${_cxcDinero(m.totalPagadoCliente)}</div><div class="mmp-edo-muted">Enganche + abonos autorizados${m.totalCondonado > 0.01 ? ` (más ${_cxcDinero(m.totalCondonado)} condonado)` : ''}</div></div>
            </div>
            ${alerta}

            <div class="mmp-edo-section"><div class="mmp-edo-title">Productos de la venta</div><table class="mmp-edo-table"><thead><tr><th>Producto</th><th class="mmp-edo-center">Cant.</th><th class="mmp-edo-right">Precio contado</th><th class="mmp-edo-right">Importe venta</th></tr></thead><tbody>${_cxcEstadoCuentaProductosRows(m)}</tbody></table></div>
            <div class="mmp-edo-section"><div class="mmp-edo-title">Historial de abonos</div><table class="mmp-edo-table"><thead><tr><th>#</th><th>Fecha</th><th>Medio / cuenta</th><th class="mmp-edo-right">Importe</th><th class="mmp-edo-right">Saldo despues</th></tr></thead><tbody>${_cxcEstadoCuentaAbonosRows(m)}</tbody></table></div>
            <div class="mmp-edo-section"><div class="mmp-edo-title">Condiciones generales</div><div class="mmp-edo-conditions"><ol>${condiciones}</ol></div></div>
            <div class="mmp-edo-footer"><div>Documento informativo basado en antiguedad de abonos (no en fechas de pagare). No sustituye recibos individuales de abono.</div><div class="mmp-edo-sign">Cliente / Recibe</div></div>
        </section>
    </div>`;
}

function _cxcEstadoCuentaTicketBodyAntiguedad(m) {
    const a = m.antiguedad || {};
    const linea = '--------------------------------';
    const productos = m.articulos.length
        ? m.articulos.map(art => `${art.nombre || art.productoNombre || 'Producto'} x${art.cantidad || 1}\n  ${_cxcDinero(Number(art.precioContado || art.precio || 0))}`).join('\n')
        : 'Sin detalle de productos';
    // 📅 Más antiguo primero, mismo criterio que la versión por pagarés
    // (ver nota en _cxcEstadoCuentaAbonosRows). El enganche va fijo arriba.
    const engancheLinea = Number(m.enganche || 0) > 0.01
        ? `Enganche. ${_cxcEstadoCuentaFecha(m.fechaVenta)}  ${_cxcDinero(m.enganche)}\n`
        : '';
    const eventosTicket = _cxcEstadoCuentaEventos(m);
    const abonos = eventosTicket.length
        ? engancheLinea + eventosTicket.map(ev => ev.tipo === 'condonacion'
            ? `Condonado. ${_cxcEstadoCuentaFecha(ev.fecha)}  ${_cxcDinero(ev.monto)}`
            : `${ev.num}. ${_cxcEstadoCuentaFecha(ev.fecha)}  ${_cxcDinero(ev.monto)}`).join('\n')
        : (engancheLinea || 'Sin abonos registrados');
    return `<div style="font-family:'Courier New',monospace;font-size:11px;line-height:1.25;color:#000;">
        <div style="text-align:center;"><img src="img/Logo.svg" alt="Mi Pueblito" style="width:48px;height:48px;object-fit:contain;" onerror="this.style.display='none'"></div>
        <div style="text-align:center;font-weight:bold;">MUEBLERIA MI PUEBLITO</div>
        <div style="text-align:center;">ESTADO DE CUENTA (ANTIGUEDAD)</div>
        <div>${linea}</div>
        <div>Folio: ${_cxcEscHTML(m.folio)}</div>
        <div>Cliente: ${_cxcEscHTML(m.clienteNombreVigente)}</div>
        <div>Fecha venta: ${_cxcEstadoCuentaFecha(m.fechaVenta)}</div>
        <div>Clasificacion: ${_cxcEscHTML(a.estadoGeneral || a.nivelRiesgo || '-')}</div>
        <div>Ultimo abono: ${a.fechaUltimoPago ? _cxcEstadoCuentaFecha(a.fechaUltimoPago) : 'Sin registro'} (${a.diasSinPago ?? 0} dia(s))</div>
        <div>${linea}</div>
        <div>Precio contado: ${_cxcDinero(m.precioContado)}</div>
        <div>Total credito : ${_cxcDinero(m.totalCredito)}</div>
        <div>Enganche      : ${_cxcDinero(m.enganche)}</div>
        <div>Abonos        : ${_cxcDinero(m.totalAbonos)}</div>
        <div>Saldo actual  : ${_cxcDinero(m.saldoActual)}</div>
        <div>Plazo         : ${m.pagosPlan || '-'} pago(s) ${_cxcEscHTML(m.periodicidad)}</div>
        <div>Abono periodo : ${m.abonoPeriodo ? _cxcDinero(m.abonoPeriodo) : '-'}</div>
        <div>${linea}</div>
        <div><b>PRODUCTOS</b></div>
        <pre style="font-family:'Courier New',monospace;white-space:pre-wrap;margin:3px 0;">${_cxcEscHTML(productos)}</pre>
        <div>${linea}</div>
        <div><b>ABONOS</b></div>
        <pre style="font-family:'Courier New',monospace;white-space:pre-wrap;margin:3px 0;">${_cxcEscHTML(abonos)}</pre>
        <div>${linea}</div>
        <div style="font-size:10px;">Clasificacion basada en antiguedad de abonos. Documento informativo; conserve sus recibos de abono.</div>
    </div>`;
}

function abrirEstadoCuentaFolio(folio) {
    const modelo = _cxcEstadoCuentaModelo(folio);
    if (!modelo) return alert("No se encontro informacion de este folio.");
    window._cxcEstadoCuentaVistaActiva = 'pagares';
    const htmlDoc = _cxcEstadoCuentaHtml(modelo);
    const safeFolioId = String(folio).replace(/[^a-zA-Z0-9_-]/g, '-');
    const modalHTML = `
        <div data-modal="estado-cuenta-folio" style="position:fixed; inset:0; background:rgba(15,23,42,0.86); z-index:7000; display:flex; justify-content:center; align-items:flex-start; overflow-y:auto; padding:18px;">
            <div style="width:100%; max-width:930px; margin:auto;">
                <div class="mmp-edo-actions no-print" style="flex-direction:column;">
                    <div style="display:flex; gap:8px; justify-content:center; margin-bottom:8px;">
                        <button id="tabEdoPagares-${safeFolioId}" class="mmp-edo-blue" onclick="cambiarVistaEstadoCuentaFolio('${_cxcEscHTML(folio)}','pagares')">📄 Por Pagarés</button>
                        <button id="tabEdoAntiguedad-${safeFolioId}" class="mmp-edo-gray" onclick="cambiarVistaEstadoCuentaFolio('${_cxcEscHTML(folio)}','antiguedad')">📊 Por Antigüedad de Abonos</button>
                    </div>
                    <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">
                        <button class="mmp-edo-blue" onclick="emitirEstadoCuentaFolioTicket('${_cxcEscHTML(folio)}')">Imprimir ticket</button>
                        <button class="mmp-edo-blue" onclick="emitirEstadoCuentaFolioPdf('${_cxcEscHTML(folio)}')">PDF / A4</button>
                        <button id="btn-img-estado-folio-${safeFolioId}" class="mmp-edo-green" onclick="descargarImagenEstadoCuentaFolio('${_cxcEscHTML(folio)}')">Guardar imagen</button>
                        <button class="mmp-edo-gray" onclick="document.querySelector('[data-modal=estado-cuenta-folio]')?.remove()">Cerrar</button>
                    </div>
                </div>
                <div id="estadoCuentaFolioDoc">${htmlDoc}</div>
            </div>
        </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
}

function cambiarVistaEstadoCuentaFolio(folio, vista) {
    const doc = document.getElementById('estadoCuentaFolioDoc');
    if (!doc) return;
    window._cxcEstadoCuentaVistaActiva = vista;

    if (vista === 'antiguedad') {
        const modeloA = _cxcEstadoCuentaModeloAntiguedad(folio);
        if (!modeloA) return alert("No se encontro informacion de este folio.");
        doc.innerHTML = _cxcEstadoCuentaHtmlAntiguedad(modeloA);
    } else {
        const modelo = _cxcEstadoCuentaModelo(folio);
        if (!modelo) return alert("No se encontro informacion de este folio.");
        doc.innerHTML = _cxcEstadoCuentaHtml(modelo);
    }

    const safeFolioId = String(folio).replace(/[^a-zA-Z0-9_-]/g, '-');
    const tabPagares = document.getElementById(`tabEdoPagares-${safeFolioId}`);
    const tabAntiguedad = document.getElementById(`tabEdoAntiguedad-${safeFolioId}`);
    if (tabPagares && tabAntiguedad) {
        tabPagares.className = vista === 'antiguedad' ? 'mmp-edo-gray' : 'mmp-edo-blue';
        tabAntiguedad.className = vista === 'antiguedad' ? 'mmp-edo-blue' : 'mmp-edo-gray';
    }
}

function emitirEstadoCuentaFolioTicket(folio) {
    const vista = window._cxcEstadoCuentaVistaActiva || 'pagares';
    const modelo = vista === 'antiguedad' ? _cxcEstadoCuentaModeloAntiguedad(folio) : _cxcEstadoCuentaModelo(folio);
    if (!modelo) return alert("No se encontro informacion de este folio.");
    const body = vista === 'antiguedad' ? _cxcEstadoCuentaTicketBodyAntiguedad(modelo) : _cxcEstadoCuentaTicketBody(modelo);
    if (window.TicketService?.openThermal) {
        return window.TicketService.openThermal({ title: `Estado de Cuenta ${folio}`, filename: `estado_cuenta_${folio}`, body });
    }
    const w = window.open('', '_blank');
    if (!w) return alert('Habilita ventanas emergentes para imprimir el ticket.');
    w.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Estado de Cuenta ${_cxcEscHTML(folio)}</title></head><body>${body}</body></html>`);
    w.document.close();
    w.focus();
}

function _cxcClonarDocEstadoCuentaFolio(folio) {
    const docEl = document.getElementById('estadoCuentaFolioDoc');
    if (docEl?.querySelector('.mmp-edo-wrap')) {
        const clone = docEl.cloneNode(true);
        clone.removeAttribute('id');
        // 📱 720px activa el @media(max-width:760px) ya definido en
        // _cxcEstadoCuentaCss (encabezado y métricas se apilan a 1-2
        // columnas), igual que el formato de Estado de Cuenta Cliente.
        clone.style.width = '720px';
        clone.style.maxWidth = '720px';
        clone.style.background = '#ffffff';
        clone.style.boxSizing = 'border-box';
        return clone;
    }
    const vista = window._cxcEstadoCuentaVistaActiva || 'pagares';
    const modelo = vista === 'antiguedad' ? _cxcEstadoCuentaModeloAntiguedad(folio) : _cxcEstadoCuentaModelo(folio);
    if (!modelo) return null;
    const wrap = document.createElement('div');
    wrap.innerHTML = vista === 'antiguedad' ? _cxcEstadoCuentaHtmlAntiguedad(modelo) : _cxcEstadoCuentaHtml(modelo);
    wrap.style.width = '720px';
    wrap.style.maxWidth = '720px';
    wrap.style.background = '#ffffff';
    wrap.style.boxSizing = 'border-box';
    return wrap;
}

function _cxcCargarHtml2CanvasEstadoFolio(cb) {
    if (typeof html2canvas !== 'undefined') return cb();
    const existente = document.getElementById('html2canvas-estado-folio-cxc');
    if (existente) {
        existente.addEventListener('load', cb, { once: true });
        return;
    }
    const script = document.createElement('script');
    script.id = 'html2canvas-estado-folio-cxc';
    script.src = new URL('js/vendor/html2canvas.min.js', document.baseURI).href;
    script.onload = cb;
    script.onerror = () => alert('No se pudo cargar el motor de imagen. Revisa tu conexion o usa PDF / A4.');
    document.head.appendChild(script);
}

function emitirEstadoCuentaFolioPdf(folio) {
    const vista = window._cxcEstadoCuentaVistaActiva || 'pagares';
    const modelo = vista === 'antiguedad' ? _cxcEstadoCuentaModeloAntiguedad(folio) : _cxcEstadoCuentaModelo(folio);
    if (!modelo) return alert("No se encontro informacion de este folio.");
    const htmlDoc = vista === 'antiguedad' ? _cxcEstadoCuentaHtmlAntiguedad(modelo) : _cxcEstadoCuentaHtml(modelo);
    const opts = {
        title: `Estado de Cuenta ${folio}`,
        filename: `estado_cuenta_${folio}`,
        pageSize: 'letter',
        autoPrint: true
    };
    if (window.TicketService?.openDocument) {
        return window.TicketService.openDocument(htmlDoc, opts);
    }
    const w = window.open('', '_blank');
    if (!w) return alert('Habilita ventanas emergentes para generar el PDF.');
    w.document.write(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>Estado de Cuenta ${_cxcEscHTML(folio)}</title>
        <style>@page{size:letter portrait;margin:12mm}body{font-family:Arial,sans-serif;margin:0;padding:18px;color:#0f172a;background:#fff}</style>
        </head><body>${htmlDoc}<script>window.addEventListener('load',function(){setTimeout(function(){window.focus();window.print();},450);});<\/script></body></html>`);
    w.document.close();
    w.focus();
}

function descargarImagenEstadoCuentaFolio(folio) {
    const clone = _cxcClonarDocEstadoCuentaFolio(folio);
    if (!clone) return alert("No se encontro informacion de este folio.");
    const safeFolio = String(folio).replace(/[^a-zA-Z0-9_-]/g, '-');
    const btn = document.getElementById(`btn-img-estado-folio-${safeFolio}`);
    const textoOriginal = btn ? btn.textContent : '';
    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Generando...';
    }

    // 📱 Motor único (ImagenService): mismo documento que el PDF, reacomodado a
    // una columna de 390px y entregado por WhatsApp / carpeta / descarga.
    if (window.ImagenService) {
        const vistaImg = window._cxcEstadoCuentaVistaActiva || 'pagares';
        const modeloImg = vistaImg === 'antiguedad' ? _cxcEstadoCuentaModeloAntiguedad(folio) : _cxcEstadoCuentaModelo(folio);
        if (modeloImg) {
            const htmlImg = vistaImg === 'antiguedad' ? _cxcEstadoCuentaHtmlAntiguedad(modeloImg) : _cxcEstadoCuentaHtml(modeloImg);
            window.ImagenService.renderDocumento(htmlImg, { titulo: `Estado de Cuenta ${folio}` })
                .then(lienzo => window.ImagenService.entregar(lienzo, `estado_cuenta_${safeFolio}`, {
                    titulo: `Estado de Cuenta ${folio}`,
                    categoria: 'Estado de cuenta'
                }))
                .catch(err => {
                    console.error('Error generando imagen estado de cuenta folio:', err);
                    alert('No se pudo generar la imagen. Intenta con PDF / A4.');
                })
                .finally(() => {
                    if (btn) { btn.disabled = false; btn.textContent = textoOriginal || 'Guardar imagen'; }
                });
            return;
        }
    }

    _cxcCargarHtml2CanvasEstadoFolio(() => {
        const host = document.createElement('div');
        host.style.position = 'fixed';
        host.style.left = '-10000px';
        host.style.top = '0';
        host.style.background = '#ffffff';
        host.style.padding = '0';
        host.appendChild(clone);
        document.body.appendChild(host);

        html2canvas(clone, {
            scale: 2,
            useCORS: true,
            allowTaint: false,
            backgroundColor: '#ffffff',
            logging: false
        }).then(canvas => {
            const link = document.createElement('a');
            link.download = `estado_cuenta_${safeFolio}.png`;
            link.href = canvas.toDataURL('image/png');
            link.click();
        }).catch(err => {
            console.error('Error generando imagen estado de cuenta folio:', err);
            alert('No se pudo generar la imagen. Intenta con PDF / A4.');
        }).finally(() => {
            host.remove();
            if (btn) {
                btn.disabled = false;
                btn.textContent = textoOriginal || 'Guardar imagen';
            }
        });
    });
}

function abrirEstadoCuentaCliente(clienteId) {
    const cuentas = StorageService.get("cuentasPorCobrar", []);
    const cuenta = cuentas.find(c => (String(c.clienteId) === String(clienteId) || String(c.id) === String(clienteId)) && c.estado !== 'Saldado' && !_cxcCuentaCancelada(c)) ||
                   cuentas.find(c => (String(c.clienteId) === String(clienteId) || String(c.id) === String(clienteId)) && !_cxcCuentaCancelada(c));

    if (cuenta) abrirEstadoCuentaFolio(cuenta.folio);
    else alert("Este cliente no tiene cuentas activas.");
}
window.enviarRecordatorioWhatsApp = function(folio) {
    const est = window._calcularEstadoCuenta(folio);
    if (!est || !est.cuenta) return alert("No se encontro informacion de este folio.");

    const cli = (typeof window.obtenerClienteCanonico === 'function')
        ? window.obtenerClienteCanonico(est.cuenta.clienteId, est.cuenta.nombre || est.cuenta.clienteNombre, est.cuenta.telefono)
        : null;
    const nombre = cli?.nombre || est.cuenta.nombre || est.cuenta.clienteNombre || 'cliente';
    const telefonoRaw = cli?.telefono || est.cuenta.telefono || '';
    const telefono = String(telefonoRaw).replace(/\D/g, '');
    if (!telefono) return alert("El cliente no tiene telefono registrado.");

    const phoneParam = telefono.startsWith('52') ? telefono : `52${telefono}`;
    const saldo = _cxcDinero(est.saldoTotal);
    const vencido = _cxcDinero(est.montoVencido || 0);
    const pagosVencidos = est.pagaresVencidos?.length || 0;
    const atrasoTxt = est.diasMaxAtraso > 0 ? `, con atraso de hasta ${est.diasMaxAtraso} dia(s)` : '';

    let msj = `Hola ${nombre}, le saludamos de Muebleria Mi Pueblito.\n\n`;
    msj += `Le compartimos el estado de su cuenta del folio ${folio}: saldo pendiente ${saldo}.`;
    if (est.montoVencido > 0) {
        msj += `\nActualmente registra ${pagosVencidos} pago(s) vencido(s) por ${vencido}${atrasoTxt}.`;
        msj += `\nLe agradecemos que pueda apoyarnos regularizando el pago o confirmandonos una fecha de abono.`;
    } else {
        msj += `\nAgradecemos nos apoye manteniendo sus pagos al corriente o confirmandonos su proxima fecha de abono.`;
    }
    msj += `\n\nGracias por su atencion.`;

    window.open(`https://api.whatsapp.com/send?phone=${phoneParam}&text=${encodeURIComponent(msj)}`, '_blank');
};

window.abrirModalPromesaPago = function(folio) {
    const fechaHoy = window.obtenerHoyInputMX ? window.obtenerHoyInputMX() : (window.getFechaLocalMX ? window.getFechaLocalMX(new Date()) : new Date().toISOString().split('T')[0]);
    const html = `
    <div data-modal="promesa" style="position:fixed; inset:0; background:rgba(0,0,0,0.8); z-index:7000; display:flex; justify-content:center; align-items:center;">
        <div style="background:white; padding:30px; border-radius:12px; width:350px;">
            <h3 style="margin:0 0 15px 0;">📝 Registrar Promesa</h3>
            <label style="font-weight:bold; font-size:12px;">Fecha de promesa de pago:</label>
            <input type="date" id="fechaPromesa" value="${fechaHoy}" style="width:100%; padding:10px; margin:10px 0; border:1px solid #ccc; border-radius:6px; box-sizing:border-box;">
            <button onclick="guardarPromesaPago('${folio}')" style="width:100%; padding:12px; background:#d97706; color:white; border:none; border-radius:8px; font-weight:bold; cursor:pointer;">Guardar Promesa</button>
            <button onclick="this.parentElement.parentElement.remove()" style="width:100%; margin-top:10px; background:#f1f5f9; border:none; padding:10px; border-radius:8px; cursor:pointer; color:#475569; font-weight:bold;">Cancelar</button>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
};

window.guardarPromesaPago = function(folio) {
    const fecha = document.getElementById('fechaPromesa').value;
    let cuentas = StorageService.get("cuentasPorCobrar", []);
    const idx = cuentas.findIndex(c => c.folio === folio);
    if (idx === -1) return;

    cuentas[idx].promesaPago = { fecha, fechaRegistro: window.localISO ? window.localISO(new Date()) : new Date().toISOString() };
    StorageService.set("cuentasPorCobrar", cuentas);
    document.querySelector('[data-modal=promesa]').remove();
    // 🛡️ El botón de Promesa ahora también vive en Abono Directo -- se
    // refresca cualquiera de las dos pantallas que esté visible (cada
    // render función ya se sale sola si su contenedor no existe en el DOM).
    if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
    if (typeof renderAbonosDirectos === 'function') renderAbonosDirectos();
    if (typeof renderCuentasIncobrables === 'function') renderCuentasIncobrables();
};

window.filtrarCuentasCobranza = function() {
    const texto = document.getElementById("filtroClienteCobranza")?.value || "";
    if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar(texto);
};
// =====================================================================
// 🔄 CONVERSIÓN DE APARTADOS A CRÉDITO (CXC)
// =====================================================================
function _planesConversionApartado(saldoRestante, periodicidad = "semanal") {
    if (typeof CalculatorService === 'undefined' || !CalculatorService.calcularCreditoConPeriodicidad) return [];
    return CalculatorService.calcularCreditoConPeriodicidad(Number(saldoRestante) || 0, periodicidad)
        .filter(p => Number(p.total || 0) > 0 && Number(p.abono || 0) > 0);
}

function _pagaresPreviewConversion(folio, cliente, fechaBaseIso, plan, periodicidad) {
    const diasIntervalo = periodicidad === "quincenal" ? 14 : periodicidad === "mensual" ? 30 : 7;
    const totalPagos = Number(plan.pagos || Math.round((plan.semanas || (plan.meses * 4)) / (diasIntervalo / 7)) || 0);
    const totalPlan = Number(plan.total || 0);
    const abonoBase = Number(plan.abono || (totalPlan / totalPagos) || 0);
    const fechaPago = new Date(fechaBaseIso);
    const pagares = [];
    let acumulado = 0;
    for (let i = 1; i <= totalPagos; i++) {
        fechaPago.setDate(fechaPago.getDate() + diasIntervalo);
        const montoPagare = i === totalPagos && totalPlan > 0
            ? Math.max(0, Number((totalPlan - acumulado).toFixed(2)))
            : Number(abonoBase.toFixed(2));
        acumulado = Number((acumulado + montoPagare).toFixed(2));
        pagares.push({
            id: Date.now() + i,
            folio,
            numeroPagere: `${folio}-${i}/${totalPagos}`,
            clienteNombre: cliente.nombre,
            clienteId: cliente.id || null,
            fechaEmision: fechaBaseIso,
            fechaVencimiento: fechaPago.getTime(),
            monto: montoPagare,
            estado: "Pendiente",
            diasAtrasoActual: 0
        });
    }
    return pagares;
}

function actualizarPlanesConvertir(saldoRestante) {
    const periodicidad = document.getElementById("convPeriodicidadSelect")?.value || "semanal";
    const planes = _planesConversionApartado(saldoRestante, periodicidad);
    const selPlan = document.getElementById("convPlazoSelect");
    if (!selPlan) return;

    window._planesDisponiblesConversion = planes;
    window._periodicidadConversion = periodicidad;

    selPlan.innerHTML = planes.length === 0
        ? '<option value="">Sin planes disponibles</option>'
        : planes.map((p, index) => `<option value="${index}">${p.meses} meses - ${p.pagos} pagos de ${_cxcDinero(p.abono)}</option>`).join('');

    calcularSimulacionConvertir(saldoRestante);
}

window.abrirModalConvertirApartado = function(folioApartado) {
    // 1. Buscar el apartado en las bases de datos
    const apartados = StorageService.get("apartados", []);
    const ventas = StorageService.get("ventasRegistradas", []);
    
    let apartado = apartados.find(a => a.folio === folioApartado) || ventas.find(v => v.folio === folioApartado);
    if (!apartado) return alert("❌ No se encontró el folio del apartado.");
    const estadoApartado = String(apartado.estado || apartado.estatus || '').toLowerCase();
    if (estadoApartado.includes('cancel')) return alert("Este apartado esta cancelado. No puede convertirse a credito.");
    if (estadoApartado.includes('conversion') || estadoApartado.includes('migrado')) return alert("Este apartado ya esta en proceso de conversion o ya fue migrado a credito.");

    const abonosPendientesApartado = StorageService.get("abonosPendientes", []).filter(a =>
        _cxcAbonoEnAutorizacion(a) &&
        (a.tipo === 'apartado' || a.origen === 'apartados' || a.folioApartado) &&
        String(a.folioApartado || a.folioCXC || '') === String(folioApartado)
    );
    if (abonosPendientesApartado.length) {
        const totalPendiente = abonosPendientesApartado.reduce((s, a) => s + Number(a.montoAbonado || a.monto || 0), 0);
        return alert(`Este apartado tiene ${abonosPendientesApartado.length} abono(s) pendiente(s) de autorizacion por ${_cxcDinero(totalPendiente)}. Resuelve esos abonos antes de convertirlo a credito.`);
    }

    // 2. Calcular los saldos reales
    const totalVenta = parseFloat(apartado.importeApartado || apartado.total || apartado.totalContadoOriginal || 0);
    const engancheInicial = parseFloat(apartado.enganche) || 0;
    
    let totalAbonado = engancheInicial;
    if (apartado.abonos && Array.isArray(apartado.abonos)) {
        totalAbonado += apartado.abonos
            .filter(abono => !abono.cancelado && !abono.canceladoPorVenta && !abono.canceladoPorApartado)
            .reduce((suma, abono) => suma + (parseFloat(abono.monto) || 0), 0);
    }

    const saldoRestante = totalVenta - totalAbonado;
    if (saldoRestante <= 0) return alert("✅ Este apartado ya está liquidado en su totalidad.");

    const periodicidadInicial = "semanal";
    const planes = _planesConversionApartado(saldoRestante, periodicidadInicial);
    if (planes.length === 0) return alert("⚠️ No tienes planes de crédito disponibles para este saldo. Revisa la configuración global de crédito.");

    let opcionesPlazosHTML = planes.map((p, index) => `<option value="${index}">${p.meses} meses - ${p.pagos} pagos de ${_cxcDinero(p.abono)}</option>`).join('');

    const modalHTML = `
    <div id="modalConvertirCredito" style="position:fixed; inset:0; background:rgba(15,23,42,0.85); z-index:99999; display:flex; justify-content:center; align-items:center; backdrop-filter:blur(4px);">
        <div style="background:white; padding:30px; border-radius:12px; width:90%; max-width:450px; box-shadow:0 25px 50px -12px rgba(0,0,0,0.5);">
            <h2 style="color:#1e40af; margin-top:0; border-bottom:2px solid #f1f5f9; padding-bottom:10px;">💳 Convertir a Crédito</h2>
            
            <div style="display:flex; justify-content:space-between; margin-bottom:10px; font-size:13px; color:#475569;">
                <span>Total pagado hasta hoy:</span>
                <strong style="color:#10b981;">${_cxcDinero(totalAbonado)}</strong>
            </div>
            <div style="display:flex; justify-content:space-between; margin-bottom:20px; font-size:15px;">
                <span style="font-weight:bold; color:#0f172a;">Saldo por financiar:</span>
                <strong style="color:#dc2626;">${_cxcDinero(saldoRestante)}</strong>
            </div>

            <div style="margin-bottom:15px; background:#f8fafc; padding:15px; border-radius:8px; border:1px solid #e2e8f0;">
                <label style="font-weight:bold; font-size:12px; color:#475569; display:block; margin-bottom:8px;">Periodicidad:</label>
                <select id="convPeriodicidadSelect" onchange="actualizarPlanesConvertir(${saldoRestante})" style="width:100%; padding:12px; border-radius:6px; border:1px solid #cbd5e1; font-weight:bold; color:#1e40af; cursor:pointer; margin-bottom:10px;">
                    <option value="semanal">Semanal</option>
                    <option value="quincenal">Quincenal</option>
                    <option value="mensual">Mensual</option>
                </select>
                <label style="font-weight:bold; font-size:12px; color:#475569; display:block; margin-bottom:8px;">Plazo de financiamiento:</label>
                <select id="convPlazoSelect" onchange="calcularSimulacionConvertir(${saldoRestante})" style="width:100%; padding:12px; border-radius:6px; border:1px solid #cbd5e1; font-weight:bold; color:#1e40af; cursor:pointer;">
                    ${opcionesPlazosHTML}
                </select>
            </div>

            <div id="convResumenMatematico" style="margin-bottom:25px;"></div>

            <div style="display:flex; gap:10px;">
                <button onclick="ejecutarConversionCredito('${folioApartado}', ${saldoRestante}, ${totalAbonado})" style="flex:2; padding:14px; background:#2563eb; color:white; border:none; border-radius:6px; font-weight:bold; cursor:pointer; font-size:14px;">✅ Confirmar y Generar Pagarés</button>
                <button onclick="document.getElementById('modalConvertirCredito').remove()" style="flex:1; padding:14px; background:#e2e8f0; color:#475569; border:none; border-radius:6px; font-weight:bold; cursor:pointer; font-size:14px;">Cancelar</button>
            </div>
        </div>
    </div>`;
    
    document.body.insertAdjacentHTML('beforeend', modalHTML);
    window._planesDisponiblesConversion = planes;
    window._periodicidadConversion = periodicidadInicial;
    calcularSimulacionConvertir(saldoRestante);
};

window.calcularSimulacionConvertir = function(saldoRestante) {
    const resumen = document.getElementById("convResumenMatematico");
    const index = document.getElementById("convPlazoSelect")?.value;
    const plan = (window._planesDisponiblesConversion || [])[index];
    if (!resumen || !plan) {
        if (resumen) resumen.innerHTML = `<div style="color:#991b1b; background:#fee2e2; padding:12px; border-radius:8px;">No hay plan seleccionado.</div>`;
        return;
    }

    const totalFinanciado = Number(plan.total) || 0;
    const interes = Math.max(0, totalFinanciado - (Number(saldoRestante) || 0));
    const totalPagos = Number(plan.pagos || 0);
    const pagoPeriodo = Number(plan.abono || 0);
    const periodicidadTxt = { semanal: "semanales", quincenal: "quincenales", mensual: "mensuales" }[window._periodicidadConversion || "semanal"] || "semanales";

    resumen.innerHTML = `
        <div style="display:flex; justify-content:space-between; margin-bottom:8px; font-size:13px;">
            <span style="color:#64748b;">Interés total según reglas vigentes:</span>
            <strong style="color:#ea580c;">+ ${_cxcDinero(interes)}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; margin-bottom:15px; font-size:15px; border-bottom:1px dashed #cbd5e1; padding-bottom:12px;">
            <span style="font-weight:bold; color:#0f172a;">Total Nueva Deuda:</span>
            <strong style="color:#1e40af; font-size:18px;">${_cxcDinero(totalFinanciado)}</strong>
        </div>
        <div style="text-align:center; background:#eff6ff; padding:15px; border-radius:8px; border:2px solid #bfdbfe;">
            <div style="font-size:11px; font-weight:bold; text-transform:uppercase; color:#1d4ed8; margin-bottom:4px;">Plan de Pagos Oficial</div>
            <div style="font-size:20px; font-weight:900; color:#1e40af;">${totalPagos} pagos ${periodicidadTxt} de ${_cxcDinero(pagoPeriodo)}</div>
            <div style="font-size:10px; color:#60a5fa; margin-top:4px;">Misma regla de crédito tradicional</div>
        </div>
    `;
};

window.ejecutarConversionCredito = function(folio, saldoRestante, totalAbonado) {
    const index = document.getElementById("convPlazoSelect")?.value;
    const periodicidad = document.getElementById("convPeriodicidadSelect")?.value || window._periodicidadConversion || "semanal";
    const planElegido = (window._planesDisponiblesConversion || [])[index];
    if (!planElegido) return alert("Selecciona un plan de crédito válido.");

    const totalFinanciado = Number(planElegido.total) || 0;
    const totalPagos = Number(planElegido.pagos || 0);
    const pagoPeriodo = Number(planElegido.abono || 0);

    // Ventana de confirmación estricta de seguridad
    if (!confirm(`⚠️ RESUMEN DE CONVERSIÓN A CRÉDITO\n\nFolio: ${folio}\nAnticipos que quedan como enganche: ${_cxcDinero(totalAbonado)}\nCapital a financiar: ${_cxcDinero(saldoRestante)}\nNuevo total financiado: ${_cxcDinero(totalFinanciado)}\nSe generarán ${totalPagos} pagarés de ${_cxcDinero(pagoPeriodo)}.\n\nLa conversión quedará en Bóveda de Autorizaciones y se emitirá ticket provisional de crédito.\n\n¿Deseas continuar?`)) {
        return;
    }

    const apartados = StorageService.get("apartados", []);
    const ventas = StorageService.get("ventasRegistradas", []);

    let ap = apartados.find(a => a.folio === folio);
    let vnt = ventas.find(v => v.folio === folio);
    const origen = ap || vnt;
    if (!origen) return alert("❌ No se encontró el folio origen para convertir.");

    const clientes = StorageService.get("clientes", []);
    const clienteId = origen.clienteId || origen.cliente?.id || null;
    const clienteBase = (clienteId ? clientes.find(c => String(c.id) === String(clienteId)) : null) || origen.cliente || {};
    const cliente = {
        id: clienteId,
        nombre: origen.clienteNombre || clienteBase.nombre || "Cliente Genérico",
        telefono: clienteBase.telefono || origen.telefono || "",
        direccion: clienteBase.direccion || origen.direccion || "",
        referencia: clienteBase.referencia || ""
    };

    const fechaObj = new Date();
    const fechaVentaIso = window.localISO ? window.localISO(fechaObj) : fechaObj.toISOString();
    const fechaHoy = window.formatearFechaCortaMX ? window.formatearFechaCortaMX(fechaObj) : fechaObj.toLocaleDateString("es-MX");
    const totalContado = Number(origen.importeApartado || origen.total || origen.totalContadoOriginal || (Number(saldoRestante) + Number(totalAbonado))) || 0;
    const articulos = (origen.articulos || []).map(a => {
        const cantidad = Number(a.cantidad || 1) || 1;
        const precioUnitario = Number(a.precioContado || a.precio || 0) || (Number(a.subtotal || 0) / cantidad) || 0;
        return { ...a, precioContado: precioUnitario, cantidad };
    });
    const pagaresPreview = _pagaresPreviewConversion(folio, cliente, fechaVentaIso, planElegido, periodicidad);

    const datosVenta = {
        folio,
        fecha: fechaHoy,
        fechaIso: fechaVentaIso,
        cliente,
        metodo: "credito",
        total: totalContado,
        enganche: Number(totalAbonado) || 0,
        saldoPendiente: totalFinanciado,
        plan: planElegido,
        planCredito: planElegido,
        articulos,
        tipoComprobante: "CRÉDITO PROVISIONAL POR APARTADO",
        periodicidad,
        pagaresPreview,
        origenApartadoFolio: folio,
        engancheYaRegistrado: true,
        acreedor: "Roberto Escobedo Vega",
        lugar: "Santiago Cuaula, Tlaxcala",
        tasaMorosidad: 2
    };

    const cuarentena = {
        idCuarentena: Date.now(),
        tipo: "conversion_apartado_credito",
        origenApartadoFolio: folio,
        fechaCaptura: window.formatearFechaCortaMX ? window.formatearFechaCortaMX(new Date()) : new Date().toLocaleDateString('es-MX'),
        fechaCapturaIso: fechaVentaIso,
        clienteNombre: cliente.nombre,
        totalVenta: totalContado,
        args: ["credito", totalContado, Number(totalAbonado) || 0, Number(saldoRestante) || 0, planElegido, folio, fechaHoy, fechaVentaIso, { items: [] }, { items: [] }],
        datosVenta,
        vendedorSeleccionado: origen.vendedorId ? { id: origen.vendedorId, nombre: origen.vendedorNombre || "" } : null
    };

    const pendientesRaw = StorageService.get("ventasPendientes", []);
    const pendientes = typeof window._normalizarVentaPendienteFirestore === "function"
        ? pendientesRaw.map(window._normalizarVentaPendienteFirestore)
        : pendientesRaw;
    if (pendientes.some(p => p.origenApartadoFolio === folio || p.args?.[5] === folio)) {
        return alert("⚠️ Ya existe una conversión/venta pendiente para este folio en la Bóveda de Autorizaciones.");
    }
    // 🛡️ Mismo patrón que en ventas.js: pushAtomo (transacción real, solo
    // APPEND) en vez de bajar+normalizar+resubir el arreglo completo, para no
    // arriesgar pisar una aprobación/rechazo resuelta en otro dispositivo.
    const cuarentenaNormalizada = typeof window._normalizarVentaPendienteFirestore === "function"
        ? window._normalizarVentaPendienteFirestore(cuarentena)
        : cuarentena;
    // 📮 pushAtomo ahora devuelve si realmente subió; si no, queda en la cola de salida y se
    // reintenta solo. Aquí no se bloquea el ticket (no hay reimpresión de ventas pendientes y la
    // conversión ya no se pierde), pero sí se deja constancia en bitácora y se avisa.
    const _folioConversion = folio;
    const _clienteConversion = cliente.nombre;
    const _totalConversion = totalContado;
    StorageService.pushAtomo("ventasPendientes", cuarentenaNormalizada)
        .catch(err => ({ subioANube: false, error: err }))
        .then(envio => {
            const llego = !!(envio?.subioANube || envio?.soloLocal);
            if (llego) return;
            try {
                window.AuditService?.log?.({
                    accion: 'BOVEDA_VENTA_EN_COLA',
                    modulo: 'CxC',
                    entidad: 'venta',
                    entidadId: _folioConversion,
                    detalle: 'Conversión a crédito capturada pero NO llegó a la nube: quedó en la cola de este dispositivo',
                    monto: _totalConversion,
                    severidad: 'riesgo',
                    datos: { clienteNombre: _clienteConversion, subioANube: false, encoladoEnDispositivo: !!envio?.encolado, motivoFalla: String(envio?.error?.message || '') }
                });
            } catch (e) { console.warn('Bitácora conversión en cola:', e); }
            alert(`⚠️ CONVERSIÓN SIN CONFIRMAR EN LA NUBE\n\nLa conversión a crédito del folio ${_folioConversion} quedó guardada SOLO en este dispositivo y se enviará sola a la bóveda en cuanto haya conexión.\n\nNo cierres sesión ni limpies este navegador hasta que aparezca en la bóveda de autorizaciones.`);
        });

    if (ap) ap.estado = "Conversión a Crédito Pendiente";
    if (vnt) vnt.estado = "Conversión a Crédito Pendiente";
    StorageService.set("apartados", apartados);
    StorageService.set("ventasRegistradas", ventas);

    if (typeof generarTicketMediaHoja === 'function') generarTicketMediaHoja(datosVenta);

    document.getElementById('modalConvertirCredito').remove();
    alert("⏳ Conversión enviada a Bóveda de Autorizaciones.\n\nSe emitió el ticket provisional de venta a crédito con los anticipos como enganche. CxC y pagarés se crearán cuando Auditoría autorice la operación.");

    // Actualizar pantalla activa
    if (typeof renderApartados === 'function') renderApartados();
    if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
    if (typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
};

// =====================================================================
// 🕰️ AUDITORÍA DE FECHAS RELACIONALES (VERSIÓN MULTI-CAJA Y DÉBITO V2)
// =====================================================================
window.abrirAuditoriaFechas = function() {
    if (window.AuditService?.requireAdmin) {
        if (!window.AuditService.requireAdmin('auditoria de fechas de ingreso')) return;
    } else {
        const usuarioActual = (() => { try { return JSON.parse(sessionStorage.getItem('sesionActiva') || 'null'); } catch { return null; } })();
        if (!usuarioActual || (usuarioActual.rol !== "admin" && usuarioActual.rol !== "Administrador")) {
            return alert("⛔ ACCESO DENEGADO: Solo Administradores.");
        }
    }

    const modalHTML = `
    <div data-modal="auditoria-fechas" style="position:fixed; inset:0; background:rgba(15,23,42,0.9); z-index:9999; display:flex; justify-content:center; align-items:flex-start; overflow-y:auto; padding:20px; backdrop-filter: blur(5px);">
        <div style="background:white; padding:30px; border-radius:12px; width:100%; max-width:700px; margin-top:20px; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.25);">
            <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:2px solid #f59e0b; padding-bottom:15px; margin-bottom:20px;">
                <div>
                    <h2 style="margin:0; color:#b45309; font-size:24px;">🕰️ Corrección de Fechas de Ingreso</h2>
                    <p style="margin:0; color:#64748b; font-size:14px;">Ajusta la fecha real en que recibiste el dinero (Sincroniza todas las Cajas y Débito)</p>
                </div>
                <button onclick="document.querySelector('[data-modal=\\'auditoria-fechas\\']').remove()" style="background:#f1f5f9; border:none; padding:8px 15px; border-radius:6px; cursor:pointer; font-weight:bold; color:#475569;">✕ Cerrar</button>
            </div>

            <div style="display:flex; gap:10px; margin-bottom:25px; background:#f8fafc; padding:15px; border-radius:8px; border:1px solid #e2e8f0;">
                <input type="text" id="auditFechaFolio" placeholder="Ingresa el Folio (Ej. V-123456)" style="flex:1; padding:10px; border:1px solid #cbd5e1; border-radius:6px; font-size:16px; text-transform:uppercase;">
                <button onclick="buscarPagosAuditoria()" style="background:#2563eb; color:white; border:none; padding:10px 20px; border-radius:6px; cursor:pointer; font-weight:bold;">🔍 Buscar Pagos</button>
            </div>

            <div id="auditContenedorFechas">
                <div style="text-align:center; padding:40px; color:#94a3b8;">Ingresa un folio de Crédito o Apartado para auditar sus movimientos financieros.</div>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
};

window.buscarPagosAuditoria = function() {
    const folio = document.getElementById("auditFechaFolio").value.trim().toUpperCase();
    if (!folio) return alert("Por favor ingresa un folio válido.");

    const cxc = StorageService.get("cuentasPorCobrar", []);
    const apartados = StorageService.get("apartados", []);

    let cuenta = cxc.find(c => String(c.folio).toUpperCase() === folio) || apartados.find(a => String(a.folio).toUpperCase() === folio);

    if (!cuenta) {
        document.getElementById("auditContenedorFechas").innerHTML = `<div style="padding:20px; background:#fef2f2; color:#b91c1c; border-radius:8px; border:1px solid #fecaca;">❌ No se encontró el folio ${folio} en Créditos ni en Apartados.</div>`;
        return;
    }

    const esApartado = !!cuenta.importeApartado; 
    let registrosHtml = '';
    window._auditRegistrosFechas = []; 

    // 1. Analizar Enganche / Anticipo Inicial
    let enganche = esApartado ? cuenta.enganche : cuenta.engancheRecibido;
    if (enganche > 0) {
        let fechaEnganche = cuenta.fechaVenta || cuenta.fechaApartado;
        let fechaCorta = "";
        try { fechaCorta = fechaEnganche.split('T')[0]; } catch(e) { fechaCorta = fechaEnganche; }
        
        window._auditRegistrosFechas.push({ tipo: 'enganche', montoOriginal: enganche, fechaOriginal: fechaCorta, nuevaFecha: fechaCorta });

        registrosHtml += `
        <div style="display:flex; justify-content:space-between; align-items:center; background:#fff; padding:15px; margin-bottom:10px; border:1px solid #cbd5e1; border-radius:8px;">
            <div>
                <strong style="color:#1e40af; font-size:15px;">Enganche / Anticipo Inicial</strong><br>
                <span style="color:#16a34a; font-weight:900; font-size:18px;">${_cxcDinero(enganche)}</span>
            </div>
            <div>
                <label style="font-size:11px; color:#64748b; display:block; margin-bottom:4px;">📅 Fecha Real de Cobro:</label>
                <input type="date" value="${fechaCorta}" onchange="window._auditRegistrosFechas[0].nuevaFecha = this.value" style="padding:10px; border:2px solid #94a3b8; border-radius:6px; font-weight:bold; cursor:pointer;">
            </div>
        </div>`;
    }

    // 2. Analizar Historial de Abonos
    if (cuenta.abonos && cuenta.abonos.length > 0) {
        cuenta.abonos.forEach((ab, i) => {
            let fechaAb = ab.fechaAbono || ab.fecha;
            let fechaCorta = "";
            try { fechaCorta = fechaAb.split('T')[0]; } catch(e) { fechaCorta = fechaAb; }

            let indexMemoria = window._auditRegistrosFechas.length;
            window._auditRegistrosFechas.push({ tipo: 'abono', indexAbono: i, montoOriginal: ab.monto, fechaOriginal: fechaCorta, nuevaFecha: fechaCorta });

            registrosHtml += `
            <div style="display:flex; justify-content:space-between; align-items:center; background:#fff; padding:15px; margin-bottom:10px; border:1px solid #cbd5e1; border-radius:8px;">
                <div>
                    <strong style="color:#0f766e; font-size:15px;">Abono #${i + 1}</strong><br>
                    <span style="color:#16a34a; font-weight:900; font-size:18px;">${_cxcDinero(ab.monto)}</span>
                </div>
                <div>
                    <label style="font-size:11px; color:#64748b; display:block; margin-bottom:4px;">📅 Fecha Real de Cobro:</label>
                    <input type="date" value="${fechaCorta}" onchange="window._auditRegistrosFechas[${indexMemoria}].nuevaFecha = this.value" style="padding:10px; border:2px solid #94a3b8; border-radius:6px; font-weight:bold; cursor:pointer;">
                </div>
            </div>`;
        });
    }

    if (window._auditRegistrosFechas.length === 0) {
        registrosHtml = `<div style="padding:20px; color:#64748b; text-align:center;">Esta cuenta no tiene ingresos de dinero registrados para modificar.</div>`;
    } else {
        registrosHtml += `
        <div style="margin-top:20px; padding:15px; background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; font-size:12px; color:#166534;">
            ✨ <b>Rastreador Inteligente Multi-Caja Activo:</b> Al guardar, el sistema buscará de forma cruzada este folio en tus cuentas de efectivo, cajas secundarias o registros de terminales de débito para corregir el Flujo.
        </div>
        <div style="text-align:right; margin-top:20px;">
            <button onclick="guardarCorreccionFechasDinero('${folio}', ${esApartado})" style="background:#059669; color:white; border:none; padding:14px 25px; border-radius:8px; font-size:16px; font-weight:bold; cursor:pointer; box-shadow:0 4px 6px rgba(5, 150, 105, 0.2);">
                💾 Guardar Cambios en Flujo y Cuenta
            </button>
        </div>`;
    }

    document.getElementById("auditContenedorFechas").innerHTML = `
        <h3 style="margin-top:0; color:#334155; border-bottom:1px solid #e2e8f0; padding-bottom:10px;">Cliente: <span style="color:#2563eb;">${_cxcNombreClienteVigente(cuenta)}</span></h3>
        ${registrosHtml}
    `;
};

window.guardarCorreccionFechasDinero = function(folio, esApartado) {
    if (!confirm("¿Confirmas la corrección relacional? Los días financieros afectados se recalcularán en tu Flujo de Caja.")) return;

    let cxc = StorageService.get("cuentasPorCobrar", []);
    let apartados = StorageService.get("apartados", []);
    let caja = StorageService.get("movimientosCaja", []);

    let cuenta = esApartado ? apartados.find(a => String(a.folio).toUpperCase() === folio) : cxc.find(c => String(c.folio).toUpperCase() === folio);
    let cambiosRealizados = 0;
    let movimientosCajaCorregidos = 0;

    window._auditRegistrosFechas.forEach(reg => {
        if (reg.fechaOriginal !== reg.nuevaFecha) {
            // Generar fecha ISO limpia al mediodía para evitar desfases horarios
            const nuevaFechaIso = window.localISO ? window.localISO(reg.nuevaFecha + 'T12:00:00') : new Date(reg.nuevaFecha + 'T12:00:00').toISOString();

            // 1. Modificar la libreta del cliente
            if (reg.tipo === 'enganche') {
                if (esApartado) cuenta.fechaApartado = nuevaFechaIso;
                else cuenta.fechaVenta = nuevaFechaIso;
            } else if (reg.tipo === 'abono') {
                cuenta.abonos[reg.indexAbono].fechaAbono = nuevaFechaIso;
                if (cuenta.abonos[reg.indexAbono].fecha) cuenta.abonos[reg.indexAbono].fecha = nuevaFechaIso;
            }

            // 2. Modificar la Caja (Búsqueda Multi-Caja de Espectro Completo)
            let movCaja = caja.find(m => {
                // Coincidencia por Folio directo, Referencia (Cajas/Débito) o Concepto descritos en la transacción
                const coincideIdentificador = 
                    (m.folio && String(m.folio).toUpperCase() === folio) ||
                    (m.referencia && String(m.referencia).toUpperCase().includes(folio)) ||
                    (m.concepto && String(m.concepto).toUpperCase().includes(folio));
                
                const mismoMonto = Number(m.monto || m.importe || 0) === Number(reg.montoOriginal);
                
                let fechaM = m.fecha || m.fechaMovimiento || "";
                let fechaM_corta = typeof fechaM === 'string' ? fechaM.split('T')[0] : "";
                const mismaFechaOriginal = fechaM_corta === reg.fechaOriginal;

                return coincideIdentificador && mismoMonto && mismaFechaOriginal;
            });

            // Si por alguna extraña razón no coincide la fecha exacta debido a diferencias horarias de guardado, hacemos un fallback de rescate por Folio + Monto
            if (!movCaja) {
                movCaja = caja.find(m => {
                    const coincideIdentificador = 
                        (m.folio && String(m.folio).toUpperCase() === folio) ||
                        (m.referencia && String(m.referencia).toUpperCase().includes(folio)) ||
                        (m.concepto && String(m.concepto).toUpperCase().includes(folio));
                    const mismoMonto = Number(m.monto || m.importe || 0) === Number(reg.montoOriginal);
                    return coincideIdentificador && mismoMonto;
                });
            }

            if (movCaja) {
                movCaja.fecha = nuevaFechaIso;
                movimientosCajaCorregidos++;
            }

            cambiosRealizados++;
        }
    });

    if (cambiosRealizados > 0) {
        // Guardar de forma persistente y disparar sincronización en tiempo real a Firebase
        StorageService.set("movimientosCaja", caja);
        if (esApartado) {
            StorageService.set("apartados", apartados);
            if(typeof renderApartados === 'function') renderApartados();
        } else {
            StorageService.set("cuentasPorCobrar", cxc);
            if(typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
        }
        
        alert(`✅ ¡Sincronización Exitosa!\n\nSe cambiaron las fechas en el perfil del cliente.\nEn el Flujo de Caja (Multi-cuentas/Débito) se localizaron y corrigieron exitosamente: ${movimientosCajaCorregidos} movimiento(s).`);
        location.reload(); // Recargar para forzar el redibujado de la gráfica del flujo
    } else {
        alert("ℹ️ No se detectó ningún cambio en las fechas.");
    }

    if(document.querySelector('[data-modal="auditoria-fechas"]')) {
        document.querySelector('[data-modal="auditoria-fechas"]').remove();
    }
};
// =====================================================================
// 💳 MODAL DE MIGRACIÓN/REGISTRO DE COMPRAS A MESES SIN INTERESES
// =====================================================================
window.abrirMigracionMSITarjeta = function() {
    const tarjetasConfig = StorageService.get("tarjetasConfig", []);
    const tarjetasCredito = tarjetasConfig.filter(t => !t.tipo || t.tipo === "credito");

    if (tarjetasCredito.length === 0) {
        return alert("⚠️ Primero debes registrar al menos una Tarjeta de Crédito en Configuración > Bancos.");
    }

    // Dibujar las opciones leyendo directamente tu base de datos de tarjetas
    let opcionesTarjetas = tarjetasCredito.map(t => 
        `<option value="${t.banco}" data-corte="${t.diaCorte || 1}" data-pago="${t.diaLimite || 1}">💳 ${t.banco}</option>`
    ).join('');

    const fechaHoy = window.localISO ? window.localISO(new Date()).split('T')[0] : new Date().toISOString().split('T')[0];

    // Limpiar si existía uno anterior
    document.querySelector('[data-modal="migracion-msi-tarjeta"]')?.remove();

    const modalHTML = `
    <div data-modal="migracion-msi-tarjeta" style="position:fixed; inset:0; background:rgba(15,23,42,0.8); z-index:99999; display:flex; justify-content:center; align-items:center; backdrop-filter:blur(4px);">
        <div style="background:white; padding:30px; border-radius:12px; width:90%; max-width:450px; box-shadow:0 25px 50px -12px rgba(0,0,0,0.5);">
            <h2 style="color:#1e40af; margin-top:0; border-bottom:2px solid #f1f5f9; padding-bottom:10px;">💳 Registrar Deuda MSI</h2>
            <p style="font-size:13px; color:#64748b; margin-bottom:20px;">Registra una compra a Meses Sin Intereses nueva o antigua.</p>

            <div style="margin-bottom:15px;">
                <label style="font-weight:bold; font-size:12px; color:#475569; display:block; margin-bottom:5px;">1. Selecciona la Tarjeta:</label>
                <select id="migTdcSeleccion" style="width:100%; padding:10px; border-radius:6px; border:1px solid #cbd5e1; font-weight:bold; color:#1e40af;">
                    ${opcionesTarjetas}
                </select>
            </div>

            <div style="margin-bottom:15px;">
                <label style="font-weight:bold; font-size:12px; color:#475569; display:block; margin-bottom:5px;">2. Fecha de Compra Original:</label>
                <input type="date" id="migTdcFecha" value="${fechaHoy}" style="width:100%; padding:10px; border-radius:6px; border:1px solid #cbd5e1; box-sizing:border-box;">
            </div>

            <div style="margin-bottom:15px;">
                <label style="font-weight:bold; font-size:12px; color:#475569; display:block; margin-bottom:5px;">3. Concepto / Producto:</label>
                <input type="text" id="migTdcConcepto" placeholder="Ej. Refrigerador LG Mabe" style="width:100%; padding:10px; border-radius:6px; border:1px solid #cbd5e1; box-sizing:border-box;">
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:15px; margin-bottom:15px;">
                <div>
                    <label style="font-weight:bold; font-size:12px; color:#475569; display:block; margin-bottom:5px;">Monto Total ($):</label>
                    <input type="number" id="migTdcMonto" placeholder="0.00" min="0.01" step="0.01" style="width:100%; padding:10px; border-radius:6px; border:2px solid #3b82f6; font-weight:bold; box-sizing:border-box;">
                </div>
                <div>
                    <label style="font-weight:bold; font-size:12px; color:#475569; display:block; margin-bottom:5px;">Plazo (Meses):</label>
                    <input type="number" id="migTdcPlazo" placeholder="Ej. 12" min="1" step="1" style="width:100%; padding:10px; border-radius:6px; border:1px solid #cbd5e1; box-sizing:border-box;">
                </div>
            </div>

            <div style="margin-bottom:25px; background:#f8fafc; padding:15px; border-radius:8px; border:1px solid #e2e8f0;">
                <label style="font-weight:bold; font-size:12px; color:#d97706; display:block; margin-bottom:5px;">Mensualidades YA PAGADAS (Migración):</label>
                <input type="number" id="migTdcPagadas" value="0" min="0" step="1" style="width:100%; padding:10px; border-radius:6px; border:1px solid #cbd5e1; box-sizing:border-box; font-weight:bold;">
                <small style="color:#64748b; font-size:11px; display:block; margin-top:4px;">Deja en 0 si es una compra que acabas de hacer.</small>
            </div>

            <div style="margin-bottom:25px;">
                <label style="font-weight:bold; font-size:12px; color:#475569; display:block; margin-bottom:5px;">4. ¿Corresponde a una recepción pendiente de mercancía?</label>
                <select id="migTdcRecepcion" style="width:100%; padding:10px; border-radius:6px; border:1px solid #cbd5e1; box-sizing:border-box;">
                    ${_cxcOpcionesRecepcionesPendientesMSI()}
                </select>
                <small style="color:#64748b; font-size:11px; display:block; margin-top:4px;">Si la eliges, un futuro reembolso de proveedor en esta deuda cancelará esa recepción sola, automático.</small>
            </div>

            <div style="display:flex; gap:10px;">
                <button onclick="ejecutarMigracionTdcMSI()" style="flex:2; padding:12px; background:#2563eb; color:white; border:none; border-radius:6px; font-weight:bold; cursor:pointer; font-size:14px;">💾 Procesar Deuda</button>
                <button onclick="document.querySelector('[data-modal=\\'migracion-msi-tarjeta\\']').remove()" style="flex:1; padding:12px; background:#e2e8f0; color:#475569; border:none; border-radius:6px; font-weight:bold; cursor:pointer; font-size:14px;">Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
};
function _cxcOpcionesRecepcionesPendientesMSI() {
    const recs = StorageService.get("recepciones", []).filter(r => r.estatus === "Pendiente");
    let opciones = '<option value="">— Ninguna / no corresponde a inventario —</option>';
    recs.forEach(r => {
        opciones += `<option value="${r.id}">${r.productoNombre} · ${r.proveedor} · ${r.cantidadPendiente} pza(s) · ${r.fechaPedido}</option>`;
    });
    return opciones;
}

window.ejecutarMigracionTdcMSI = function() {
    const selector = document.getElementById("migTdcSeleccion");
    const tarjetaNombre = selector.value;
    const diaCorte = parseInt(selector.options[selector.selectedIndex].getAttribute("data-corte"));
    const diaPago = parseInt(selector.options[selector.selectedIndex].getAttribute("data-pago"));
    
    const fechaCompra = document.getElementById("migTdcFecha").value;
    const concepto = document.getElementById("migTdcConcepto").value.trim();
    const montoTotal = parseFloat(document.getElementById("migTdcMonto").value);
    const plazo = parseInt(document.getElementById("migTdcPlazo").value);
    const yaPagadas = parseInt(document.getElementById("migTdcPagadas").value) || 0;

    if (!fechaCompra || !concepto || isNaN(montoTotal) || montoTotal <= 0) {
        return alert("❌ Llena todos los campos obligatorios correctamente.");
    }
    if (yaPagadas >= plazo) {
        return alert("❌ Si ya pagaste todas las mensualidades, la deuda ya está liquidada.");
    }

    if (!confirm(`¿Confirmas registrar la compra de ${_cxcDinero(montoTotal)} a ${plazo} MSI en la tarjeta ${tarjetaNombre}?`)) return;

    // 🚀 ECUACIÓN MAESTRA UNIVERSAL Y BLINDADA 🚀
    let fechaPartes = fechaCompra.split('-');
    let anioCompra = parseInt(fechaPartes[0]);
    let mesCompra = parseInt(fechaPartes[1]) - 1; // Enero es 0 en JavaScript
    let diaCompra = parseInt(fechaPartes[2]);

    // Evaluación de los "Brincos"
    let brincoCorte = (diaCompra > diaCorte) ? 1 : 0;
    let brincoPago = (diaCorte > diaPago) ? 1 : 0;
    let mesPrimerPago = mesCompra + brincoCorte + brincoPago;

    const abonoMensual = parseFloat((montoTotal / plazo).toFixed(2));
    const montoYaPagado = yaPagadas * abonoMensual;
    let calendarioPagos = [];

    for (let i = 1; i <= plazo; i++) {
        // Generamos la fecha forzando la matemática independiente de los meses, evitando bugs del día 31
        let fechaPagoLimite = new Date(anioCompra, mesPrimerPago + (i - 1), diaPago, 12, 0, 0);
        
        let yyyy = fechaPagoLimite.getFullYear();
        let mm = String(fechaPagoLimite.getMonth() + 1).padStart(2, '0');
        let dd = String(fechaPagoLimite.getDate()).padStart(2, '0');

        calendarioPagos.push({
            n: i,
            numero: i,
            fecha: `${yyyy}-${mm}-${dd}`,
            monto: abonoMensual,
            estado: i <= yaPagadas ? "Pagado" : "Pendiente",
            montoAbonado: i <= yaPagadas ? abonoMensual : 0,
            conciliado: i <= yaPagadas
        });
    }

    // 🛡️ ESTRUCTURA HOMOLOGADA
    let fechaBaseStr = new Date(anioCompra, mesCompra, diaCompra, 12, 0, 0);
    const recepcionSel = document.getElementById("migTdcRecepcion")?.value || null;
    const nuevaDeudaMSI = {
        id: Date.now(),
        banco: tarjetaNombre,
        producto: concepto,
        total: montoTotal,
        meses: plazo,
        cuotaMensual: abonoMensual,
        fechaCompra: window.localISO ? window.localISO(fechaBaseStr).split('T')[0] : fechaBaseStr.toISOString().split('T')[0],
        calendario: calendarioPagos,
        pagosRealizados: yaPagadas,
        montoPagado: montoYaPagado,
        recepcionId: recepcionSel || null
    };

    let cuentasMSI = StorageService.get("cuentasMSI", []);
    cuentasMSI.push(nuevaDeudaMSI);
    StorageService.set("cuentasMSI", cuentasMSI);

    alert(`✅ Compra MSI registrada en ${tarjetaNombre}.\n\nSe estructuraron ${plazo} mensualidades. El sistema marcó como "Pagadas" las primeras ${yaPagadas}.`);
    document.querySelector('[data-modal="migracion-msi-tarjeta"]').remove();

    if (typeof renderCuentasMSI === 'function') renderCuentasMSI();
    if (typeof renderDashboardMSI === 'function') renderDashboardMSI();
};

// ==========================================
// EXPORTACIONES GLOBALES (CONEXIÓN CON EL HTML)
// ==========================================
window.renderCuentasXCobrar = renderCuentasXCobrar;
window.renderVisorCreditosCobranza = renderVisorCreditosCobranza;
window.renderAbonosDirectos = renderAbonosDirectos;
window.actualizarPlanesConvertir = actualizarPlanesConvertir;
window.abrirModalAbonoAvanzado = abrirModalAbonoAvanzado;
window.abrirModalMoratorio = abrirModalMoratorio;
window.aplicarMoratorioManual = aplicarMoratorioManual;
window.exentarMoratorio = exentarMoratorio;
window.actualizarAvisoPoliticaAbono = actualizarAvisoPoliticaAbono;
window._cxcEvaluarPoliticaPagoAnticipado = _cxcEvaluarPoliticaPagoAnticipado;
window._cxcFolioEsConsecutivoNuevo = _cxcFolioEsConsecutivoNuevo;
window._cxcVentaEraPreCupones = _cxcVentaEraPreCupones;
window.procesarAbonoAvanzado = procesarAbonoAvanzado;
window.generarTicketAbonoTermico = generarTicketAbonoTermico;
window.reimprimirTicketAbono = reimprimirTicketAbono;
window.abrirEstadoCuentaFolio = abrirEstadoCuentaFolio;
window.emitirEstadoCuentaFolioTicket = emitirEstadoCuentaFolioTicket;
window.emitirEstadoCuentaFolioPdf = emitirEstadoCuentaFolioPdf;
window.descargarImagenEstadoCuentaFolio = descargarImagenEstadoCuentaFolio;
window.abrirEstadoCuentaCliente = abrirEstadoCuentaCliente;


// ═══════════════════════════════════════════════════════════════════
// GESTIÓN DE CUENTAS INCOBRABLES
// ═══════════════════════════════════════════════════════════════════

function _cxcSesionActual() {
    if (typeof getSesion === 'function') return getSesion();
    try { return JSON.parse(sessionStorage.getItem('sesionActiva') || 'null'); } catch { return null; }
}

function _cxcPuedeGestionarIncobrables() {
    if (typeof esAdmin === 'function') return esAdmin();
    return _cxcSesionActual()?.rol === 'admin';
}

window.marcarIncobrable = function(folio) {
    if (!folio) return;
    if (!_cxcPuedeGestionarIncobrables()) {
        if (typeof requireAdmin === 'function') {
            return requireAdmin(() => window.marcarIncobrable(folio));
        }
        return alert('Acceso restringido. Solo administrador puede gestionar cuentas incobrables.');
    }

    const cuentas = StorageService.get('cuentasPorCobrar', []);
    const idx = cuentas.findIndex(c => c.folio === folio);
    if (idx === -1) return alert('No se encontró la cuenta.');

    const cuenta = cuentas[idx];
    const sesion = _cxcSesionActual() || {};

    if (cuenta.incobrable) {
        // Revertir
        if (!confirm(`¿Reactivar la cuenta de ${_cxcNombreClienteVigente(cuenta)} (${_cxcProductoCuenta(cuenta)})?\nVolverá a aparecer en proyecciones y cobranza.`)) return;
        delete cuentas[idx].incobrable;
        delete cuentas[idx].incobrableFecha;
        delete cuentas[idx].incobrableMotivo;
        delete cuentas[idx].incobrablePor;
        StorageService.set('cuentasPorCobrar', cuentas);
        if (window.AuditService?.log) window.AuditService.log({
            accion: 'INCOBRABLE_REVERTIDO', modulo: 'CxC', entidad: 'cuenta', entidadId: folio,
            detalle: `Cuenta ${folio} reactivada`, severidad: 'info'
        });
        alert('Cuenta reactivada. Ya aparecerá en proyecciones.');
        if (typeof renderAbonosDirectos === 'function') renderAbonosDirectos();
    if (typeof renderCuentasIncobrables === 'function') renderCuentasIncobrables();
        _cxcRefrescarVistaArcActiva();
        renderCuentasIncobrables();
        return;
    }

    const motivo = prompt(`Motivo para marcar como incobrable a ${_cxcNombreClienteVigente(cuenta)} (${_cxcProductoCuenta(cuenta)}):\n(Ej: "Sin contacto 3 meses", "Domicilio cambiado", "Acuerdo verbal")`, '');
    if (motivo === null) return;
    if (!motivo.trim()) return alert('El motivo es obligatorio.');

    cuentas[idx].incobrable = true;
    cuentas[idx].incobrableFecha = new Date().toISOString();
    cuentas[idx].incobrableMotivo = motivo.trim();
    cuentas[idx].incobrablePor = sesion.nombre || sesion.usuario || 'admin';
    StorageService.set('cuentasPorCobrar', cuentas);

    if (window.AuditService?.log) window.AuditService.log({
        accion: 'CUENTA_INCOBRABLE', modulo: 'CxC', entidad: 'cuenta', entidadId: folio,
        detalle: `Cuenta ${folio} marcada como incobrable. Motivo: ${motivo}`,
        severidad: 'riesgo', datos: { motivo, marcadoPor: cuentas[idx].incobrablePor }
    });

    alert(`Cuenta marcada como incobrable.\nYa no aparecerá en proyecciones de efectivo.`);
    // Refrescar vistas
    if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
    if (typeof renderAbonosDirectos === 'function') renderAbonosDirectos();
    if (typeof renderCuentasIncobrables === 'function') renderCuentasIncobrables();
    _cxcRefrescarVistaArcActiva();
    renderCuentasIncobrables();
};

// ARC v3 (tarjetas) y Matriz de Cobranza (Excel) pintan sobre el mismo
// contenedor (#arc-v3-contenido, con fallback a #reportes/#dashboardContenido).
// Si al marcar/reactivar una cuenta como incobrable refrescamos las dos sin
// distinguir cuál está abierta, la segunda llamada le pisa la vista al
// usuario sin que la haya pedido. Se detecta la vista activa por una marca
// de DOM exclusiva de la tabla Excel (.ex-wrapper) y solo se repinta esa.
function _cxcRefrescarVistaArcActiva() {
    if (document.querySelector('.ex-wrapper') && typeof renderARCTablaExcel === 'function') {
        renderARCTablaExcel();
    } else if (typeof renderARC_v3 === 'function' && document.getElementById('arc-v3-contenido')) {
        renderARC_v3();
    }
}

window.renderCuentasIncobrables = function() {
    const contenedor = document.getElementById('tablaIncobrables');
    if (!contenedor) return;

    const cuentas = StorageService.get('cuentasPorCobrar', [])
        .filter(c => c.incobrable === true && !_cxcCuentaCancelada(c));

    if (cuentas.length === 0) {
        contenedor.innerHTML = `<div style="background:#f8fafc; border:1px solid #e2e8f0; padding:40px; border-radius:10px; text-align:center; color:#64748b; font-size:15px;">
            Sin cuentas marcadas como incobrables.</div>`;
        return;
    }

    const totalSaldo = cuentas.reduce((s, c) => {
        const est = window._calcularEstadoCuenta?.(c.folio);
        return s + Number(est?.saldoTotal || c.saldoActual || 0);
    }, 0);

    let html = `
    <div style="background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:14px 18px; margin-bottom:16px; display:flex; justify-content:space-between; align-items:center;">
        <span style="font-weight:bold; color:#991b1b;">📋 ${cuentas.length} cuenta(s) incobrable(s)</span>
        <span style="font-weight:800; color:#dc2626; font-size:16px;">Saldo total: ${_cxcDinero(totalSaldo)}</span>
    </div>
    <div style="overflow-x:auto; background:white; border:1px solid #e5e7eb; border-radius:10px;">
    <table class="tabla-admin" style="margin:0;">
        <thead><tr>
            <th>Cliente / Folio</th>
            <th>Saldo</th>
            <th>Motivo</th>
            <th>Marcado</th>
            <th>Por</th>
            <th style="text-align:right;">Acción</th>
        </tr></thead>
        <tbody>`;

    cuentas.forEach(c => {
        const est = window._calcularEstadoCuenta?.(c.folio);
        const saldoNum = Number(est?.saldoTotal ?? c.saldoActual ?? 0);
        const liquidada = saldoNum <= 0.01;
        const saldo = _cxcDinero(saldoNum);
        const fecha = c.incobrableFecha ? new Date(c.incobrableFecha).toLocaleDateString('es-MX') : '-';
        html += `<tr>
            <td><strong>${_cxcEscHTML(_cxcNombreClienteVigente(c))}</strong><br>
                <small style="color:#64748b;">${_cxcEscHTML(c.folio)}</small></td>
            <td style="font-weight:800; color:#dc2626;">${saldo}</td>
            <td style="max-width:200px; font-size:12px; color:#6b7280;">${_cxcEscHTML(c.incobrableMotivo || '-')}</td>
            <td style="font-size:12px;">${fecha}</td>
            <td style="font-size:12px;">${_cxcEscHTML(c.incobrablePor || '-')}</td>
            <td style="text-align:right;">
                <button onclick="abrirEstadoCuentaFolio('${_cxcEscHTML(c.folio)}')"
                    style="padding:6px 9px; background:#1e40af; color:white; border:none; border-radius:4px; cursor:pointer; font-size:12px; font-weight:700; margin-right:4px;">
                    👁 Ver</button>
                ${liquidada ? `<span style="padding:6px 9px; background:#dcfce7; color:#166534; border-radius:4px; font-size:12px; font-weight:700; margin-right:4px;">✅ Liquidada</span>` : `<button onclick="abrirModalAbonoAvanzado('${_cxcEscHTML(c.folio)}', {modo:'directo'})"
                    title="Aplicar un pago a esta cuenta aunque esté como incobrable"
                    style="padding:6px 9px; background:#16a34a; color:white; border:none; border-radius:4px; cursor:pointer; font-size:12px; font-weight:700; margin-right:4px;">
                    💵 Abonar</button>`}
                <button onclick="marcarIncobrable('${_cxcEscHTML(c.folio)}')"
                    style="padding:6px 9px; background:#059669; color:white; border:none; border-radius:4px; cursor:pointer; font-size:12px; font-weight:700;">
                    ↩ Reactivar</button>
            </td>
        </tr>`;
    });

    html += '</tbody></table></div>';
    contenedor.innerHTML = html;
};
