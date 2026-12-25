// ===== VENDEDORES Y COMISIONES =====

function _vendEsc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[ch]));
}

// 🗂️ Estado de UI de la sección de Comisiones (qué pestaña está activa y
// qué filtros tiene el historial). Vive en `window`, NO en el DOM, para que
// sobreviva a los renderGestionVendedores() completos que se disparan tras
// cada acción (registrar/editar/liquidar anticipo, liquidar comisiones,
// alta/edición/baja de vendedor). Antes, cada una de esas acciones llamaba
// renderGestionVendedores() y esto SÍ reconstruía todo el HTML del panel de
// comisiones, pero el resumen por vendedor ("reporteComisionesArea") nunca
// se volvía a llenar automáticamente — solo se llenaba al apretar el botón
// "Calcular" a mano. Por eso, al editar el monto de un anticipo, la tabla
// resumen por vendedor se quedaba en blanco/desactualizada aunque el dato
// en `anticiposComisionVendedor` sí se había corregido correctamente.
window._comisionesVendedoresState = window._comisionesVendedoresState || {
    tabActiva: 'pendientes',
    historialFiltros: {}
};

function renderGestionVendedores() {
    const cont = document.getElementById('contenidoVendedores');
    if (!cont) return;
    const vendedores = StorageService.get('vendedores', []);
    const comisiones = StorageService.get('comisionesRegistradas', []);
    const pendTotal = comisiones.filter(c => c.estado === 'Pendiente').reduce((s, c) => s + c.montoComision, 0);

    const rows = vendedores.map(v => {
        const comisVend = comisiones.filter(c => c.vendedorId === v.id);
        const pendVend = comisVend.filter(c => c.estado === 'Pendiente').reduce((s, c) => s + c.montoComision, 0);
        const baseLabels = { venta_total: 'Venta total', precio_base: 'Precio base', utilidad: 'Utilidad' };
        const baseLabel = baseLabels[v.baseComision] || 'Precio base';
        return `<tr>
          <td style="padding:10px;">${v.nombre}</td>
          <td style="padding:10px;text-align:center;">${v.telefono || '-'}</td>
          <td style="padding:10px;text-align:center;">${v.porcentajeComision || 0}%</td>
          <td style="padding:10px;text-align:center;font-size:12px;color:#7c3aed;">${baseLabel}</td>
          <td style="padding:10px;text-align:right;">${dinero(pendVend)}</td>
          <td style="padding:10px;text-align:center;"><span style="color:${v.activo ? '#16a34a' : '#9ca3af'};font-weight:bold;">${v.activo ? '✅ Activo' : '⛔ Inactivo'}</span></td>
          <td style="padding:10px;text-align:center;display:flex;gap:6px;justify-content:center;">
            <button onclick="abrirModalAnticipoComision(${v.id})" style="background:none;border:none;cursor:pointer;font-size:17px;" title="Registrar anticipo">💵</button>
            <button onclick="editarVendedor(${v.id})" style="background:none;border:none;cursor:pointer;font-size:17px;" title="Editar">✏️</button>
            <button onclick="eliminarVendedor(${v.id})" style="background:none;border:none;cursor:pointer;font-size:17px;" title="Eliminar">🗑️</button>
          </td>
        </tr>`;
    }).join('');

    cont.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:20px;">
        <div style="background:#eff6ff;padding:20px;border-radius:10px;text-align:center;">
          <small style="color:#1e40af;">VENDEDORES ACTIVOS</small><br>
          <strong style="font-size:28px;color:#1e40af;">${vendedores.filter(v => v.activo).length}</strong>
        </div>
        <div style="background:#fef3c7;padding:20px;border-radius:10px;text-align:center;">
          <small style="color:#d97706;">COMISIONES PENDIENTES</small><br>
          <strong style="font-size:28px;color:#d97706;">${dinero(pendTotal)}</strong>
        </div>
        <div style="background:#f0fdf4;padding:20px;border-radius:10px;text-align:center;">
          <small style="color:#16a34a;">TOTAL COMISIONES</small><br>
          <strong style="font-size:28px;color:#16a34a;">${comisiones.length}</strong>
        </div>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
        <h3 style="margin:0;color:#1e40af;">👤 Vendedores</h3>
        <button onclick="abrirFormVendedor()" style="padding:10px 18px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">➕ Nuevo Vendedor</button>
      </div>
      <div style="background:white;padding:20px;border-radius:10px;box-shadow:0 2px 8px rgba(0,0,0,0.06);margin-bottom:20px;">
        ${vendedores.length === 0 ? '<p style="color:#9ca3af;text-align:center;padding:20px;">No hay vendedores registrados.</p>' : `
        <div style="overflow-x:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:14px;">
            <thead><tr style="background:#f3f4f6;">
              <th style="padding:10px;text-align:left;">Nombre</th>
              <th style="padding:10px;text-align:center;">Teléfono</th>
              <th style="padding:10px;text-align:center;">% Comisión</th>
              <th style="padding:10px;text-align:center;">Base de comisión</th>
              <th style="padding:10px;text-align:right;">Comisión Pendiente</th>
              <th style="padding:10px;text-align:center;">Estado</th>
              <th style="padding:10px;text-align:center;">Acciones</th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`}
      </div>
      <div style="background:white;padding:20px;border-radius:10px;box-shadow:0 2px 8px rgba(0,0,0,0.06);margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;flex-wrap:wrap;gap:10px;">
          <h3 style="margin:0;color:#0f172a;">💰 Comisiones</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button id="tabComision_pendientes" onclick="_cambiarTabComisiones('pendientes')" style="padding:8px 14px;border:none;border-radius:6px;cursor:pointer;font-weight:bold;font-size:13px;">📌 Ventas no pagadas</button>
            <button id="tabComision_anticipos" onclick="_cambiarTabComisiones('anticipos')" style="padding:8px 14px;border:none;border-radius:6px;cursor:pointer;font-weight:bold;font-size:13px;">💵 Anticipos</button>
            <button id="tabComision_bono" onclick="_cambiarTabComisiones('bono')" style="padding:8px 14px;border:none;border-radius:6px;cursor:pointer;font-weight:bold;font-size:13px;">🏁 Bono saldadas</button>
            <button id="tabComision_historial" onclick="_cambiarTabComisiones('historial')" style="padding:8px 14px;border:none;border-radius:6px;cursor:pointer;font-weight:bold;font-size:13px;">🕓 Historial</button>
            ${(typeof _esAdmin === 'function' && _esAdmin()) ? `<button onclick="_ejecutarCorreccionPisoUtilidadUI()" title="Sube al piso del 10% de utilidad las comisiones PENDIENTES que quedaron por debajo (registradas antes de esta regla). Lo Pagado no se toca." style="padding:8px 14px;border:none;border-radius:6px;cursor:pointer;font-weight:bold;font-size:13px;background:#fef3c7;color:#92400e;">🛠️ Corregir piso 10%</button>` : ''}
          </div>
        </div>

        <div id="panelComision_pendientes">
          <p style="margin:0 0 12px;font-size:12px;color:#6b7280;">Comisiones de ventas ya cerradas que aún no se han pagado, menos anticipos de comisión sin liquidar (saldo vigente del vendedor, sin importar su fecha). Esto es "lo actual": no depende de un período fijo.</p>
          <div id="comisionesPendientesArea"></div>
        </div>

        <div id="panelComision_anticipos" style="display:none;">
          <div style="display:flex;gap:8px;justify-content:flex-end;margin-bottom:14px;flex-wrap:wrap;">
            <select id="anticipoNuevoVendedor" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;">
              ${vendedores.filter(v => v.activo).map(v => `<option value="${v.id}">${_vendEsc(v.nombre)}</option>`).join('') || '<option value="">Sin vendedores activos</option>'}
            </select>
            <button onclick="_abrirAnticipoDesdeSelector()" style="padding:8px 14px;background:#dc2626;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;font-size:13px;">➕ Nuevo Anticipo</button>
          </div>
          <div id="anticiposComisionArea"></div>
        </div>

        <div id="panelComision_bono" style="display:none;">
          <div id="bonoSaldadaArea"></div>
        </div>

        <div id="panelComision_historial" style="display:none;">
          <div id="historialComisionesFiltros" style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap;margin-bottom:16px;"></div>
          <div id="historialComisionesArea"></div>
        </div>
      </div>`;
    _pintarFiltrosHistorialComisiones();
    _renderTabComisionActiva();
}

// ===== PESTAÑAS DE LA SECCIÓN DE COMISIONES =====
// "Ventas no pagadas" y "Anticipos" son las dos vistas de "lo actual"; el
// "Historial" es una bitácora aparte con sus propios filtros de estado y
// fecha. Antes todo vivía mezclado en un solo panel ("Reporte de Comisiones
// por Período"): un resumen que dependía de un rango de fechas Y una lista
// completa de todas las comisiones, lo cual confundía "cuánto debo pagar
// hoy" con "qué ha pasado históricamente".
function _cambiarTabComisiones(tab) {
    window._comisionesVendedoresState.tabActiva = tab;
    _renderTabComisionActiva();
}

function _renderTabComisionActiva() {
    const tab = window._comisionesVendedoresState.tabActiva || 'pendientes';
    ['pendientes', 'anticipos', 'bono', 'historial'].forEach(t => {
        const btn = document.getElementById('tabComision_' + t);
        const panel = document.getElementById('panelComision_' + t);
        const activo = t === tab;
        if (btn) { btn.style.background = activo ? '#7c3aed' : '#e5e7eb'; btn.style.color = activo ? 'white' : '#374151'; }
        if (panel) panel.style.display = activo ? 'block' : 'none';
    });
    if (tab === 'pendientes') renderComisionesPendientes();
    else if (tab === 'anticipos') renderAnticiposComision();
    else if (tab === 'bono') renderBonoCuentaSaldada();
    else renderHistorialComisiones();
}

function _abrirAnticipoDesdeSelector() {
    const sel = document.getElementById('anticipoNuevoVendedor');
    const vendedorId = sel?.value;
    if (!vendedorId) return alert('No hay vendedores activos para registrar un anticipo.');
    abrirModalAnticipoComision(Number(vendedorId));
}

// 📌 "LO ACTUAL": ventas ya cerradas cuya comisión no se ha pagado, netas de
// cualquier anticipo de comisión sin liquidar. A propósito NO se restringe
// por un rango de fechas por defecto — el reporte viejo solo mostraba el mes
// en curso de entrada, así que una comisión pendiente de un mes anterior
// podía quedar fuera de la vista sin que nadie se diera cuenta. Aquí se ve
// TODO lo pendiente hasta hoy; el "corte" es opcional, solo para acotar qué
// se marca como pagado al liquidar.
function renderComisionesPendientes() {
    const cont = document.getElementById('comisionesPendientesArea');
    if (!cont) return;
    const vendedores = StorageService.get('vendedores', []);
    const filtroHasta = document.getElementById('pendHastaFecha')?.value || '';

    const filas = vendedores.map(v => {
        const liq = calcularLiquidacionVendedor(v.id, null, filtroHasta || null);
        if (liq.pendiente <= 0 && liq.anticipoPendiente <= 0) return '';
        const numPendientes = liq.comisiones.filter(c => c.estado === 'Pendiente').length;
        const fHastaEsc = _vendEsc(filtroHasta);
        return `<tr>
          <td style="padding:10px;">${_vendEsc(v.nombre)}</td>
          <td style="padding:10px;text-align:center;">${numPendientes}</td>
          <td style="padding:10px;text-align:right;color:#d97706;">${dinero(liq.pendiente)}</td>
          <td style="padding:10px;text-align:right;color:#dc2626;">${liq.anticipoPendiente > 0 ? '- ' + dinero(liq.anticipoPendiente) : dinero(0)}</td>
          <td style="padding:10px;text-align:right;font-weight:bold;color:${liq.porPagar > 0 ? '#7c3aed' : '#16a34a'};">${dinero(liq.porPagar)}</td>
          <td style="padding:10px;text-align:center;">
            <button onclick="abrirModalLiquidacionComisiones(${v.id}, '', '${fHastaEsc}')" style="padding:6px 12px;background:#7c3aed;color:white;border:none;border-radius:4px;cursor:pointer;font-size:13px;">🧮 Liquidar</button>
          </td>
        </tr>`;
    }).filter(r => r !== '').join('');

    cont.innerHTML = `
      <div style="display:flex;gap:10px;align-items:flex-end;margin-bottom:14px;flex-wrap:wrap;">
        <div>
          <label style="font-size:12px;font-weight:bold;color:#374151;">CORTE HASTA (opcional)</label><br>
          <input type="date" id="pendHastaFecha" value="${_vendEsc(filtroHasta)}" onchange="renderComisionesPendientes()" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
        </div>
        ${filtroHasta ? `<button onclick="document.getElementById('pendHastaFecha').value='';renderComisionesPendientes()" style="padding:8px 14px;background:#e5e7eb;color:#374151;border:none;border-radius:6px;cursor:pointer;font-size:13px;">✕ Quitar corte</button>` : ''}
      </div>
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <thead><tr style="background:#f3f4f6;">
            <th style="padding:10px;text-align:left;">Vendedor</th>
            <th style="padding:10px;text-align:center;">Ventas sin pagar</th>
            <th style="padding:10px;text-align:right;">Comisión pendiente</th>
            <th style="padding:10px;text-align:right;">Anticipo pendiente</th>
            <th style="padding:10px;text-align:right;">Por pagar (neto)</th>
            <th style="padding:10px;text-align:center;">Acción</th>
          </tr></thead>
          <tbody>${filas || '<tr><td colspan="6" style="padding:16px;text-align:center;color:#9ca3af;">Todos los vendedores están al día.</td></tr>'}</tbody>
        </table>
      </div>`;
}

// ===== HISTORIAL DE COMISIONES (bitácora, con filtros de estado/vendedor/fecha) =====
function _pintarFiltrosHistorialComisiones() {
    const cont = document.getElementById('historialComisionesFiltros');
    if (!cont) return;
    const vendedores = StorageService.get('vendedores', []);
    const f = window._comisionesVendedoresState.historialFiltros || {};
    cont.innerHTML = `
      <div>
        <label style="font-size:12px;font-weight:bold;color:#374151;">VENDEDOR</label><br>
        <select id="histComVendedor" onchange="_actualizarFiltroHistorialComisiones()" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
          <option value="">Todos</option>
          ${vendedores.map(v => `<option value="${v.id}" ${String(f.vendedorId || '') === String(v.id) ? 'selected' : ''}>${_vendEsc(v.nombre)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label style="font-size:12px;font-weight:bold;color:#374151;">ESTADO</label><br>
        <select id="histComEstado" onchange="_actualizarFiltroHistorialComisiones()" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
          <option value="" ${!f.estado ? 'selected' : ''}>Todas</option>
          <option value="Pendiente" ${f.estado === 'Pendiente' ? 'selected' : ''}>Pendiente</option>
          <option value="Pagada" ${f.estado === 'Pagada' ? 'selected' : ''}>Pagada</option>
        </select>
      </div>
      <div>
        <label style="font-size:12px;font-weight:bold;color:#374151;">DESDE</label><br>
        <input type="date" id="histComDesde" value="${_vendEsc(f.desde || '')}" onchange="_actualizarFiltroHistorialComisiones()" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
      </div>
      <div>
        <label style="font-size:12px;font-weight:bold;color:#374151;">HASTA</label><br>
        <input type="date" id="histComHasta" value="${_vendEsc(f.hasta || '')}" onchange="_actualizarFiltroHistorialComisiones()" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
      </div>
      ${(f.vendedorId || f.estado || f.desde || f.hasta) ? `<button onclick="_limpiarFiltroHistorialComisiones()" style="padding:8px 14px;background:#e5e7eb;color:#374151;border:none;border-radius:6px;cursor:pointer;font-size:13px;">✕ Limpiar filtros</button>` : ''}`;
}

function _actualizarFiltroHistorialComisiones() {
    window._comisionesVendedoresState.historialFiltros = {
        vendedorId: document.getElementById('histComVendedor')?.value || '',
        estado: document.getElementById('histComEstado')?.value || '',
        desde: document.getElementById('histComDesde')?.value || '',
        hasta: document.getElementById('histComHasta')?.value || ''
    };
    renderHistorialComisiones();
}

function _limpiarFiltroHistorialComisiones() {
    window._comisionesVendedoresState.historialFiltros = {};
    _pintarFiltrosHistorialComisiones();
    renderHistorialComisiones();
}

// Compatibilidad con registros de comisión anteriores a que se guardara
// clienteNombre/productos directo en el registro: si faltan, se busca la
// venta original por folio en ventasRegistradas (cubre contado, crédito y
// apartado, ya que todas pasan por ahí).
function _comisionClienteYProductos(c) {
    if (c.clienteNombre || (Array.isArray(c.productos) && c.productos.length)) {
        return { cliente: c.clienteNombre || '-', productos: c.productos || [] };
    }
    const ventas = StorageService.get('ventasRegistradas', []);
    const venta = ventas.find(v => String(v.folio) === String(c.folio));
    if (venta) {
        return {
            cliente: venta.clienteNombre || venta.cliente?.nombre || '-',
            productos: (venta.articulos || []).map(a => a.nombre).filter(Boolean)
        };
    }
    return { cliente: '-', productos: [] };
}

// Compatibilidad con registros de comisión de antes de que se guardara la
// utilidad directo en el registro: si falta, se recalcula con el costo
// ACTUAL de los productos (no histórico, mismo criterio que ya usa el
// cálculo en vivo al registrar la comisión) contra la venta original.
function _comisionUtilidad(c) {
    if (typeof c.utilidad === 'number') return c.utilidad;
    const ventas = StorageService.get('ventasRegistradas', []);
    const venta = ventas.find(v => String(v.folio) === String(c.folio));
    if (!venta) return null;
    const costo = calcularCostoMercanciaVenta(venta.articulos, null);
    return Math.max(0, Number(venta.total || venta.totalMercancia || 0) - costo);
}

function renderHistorialComisiones() {
    const cont = document.getElementById('historialComisionesArea');
    if (!cont) return;
    const comisiones = StorageService.get('comisionesRegistradas', []);
    if (comisiones.length === 0) {
        cont.innerHTML = '<p style="color:#9ca3af;text-align:center;padding:20px;">No hay comisiones registradas.</p>';
        return;
    }

    const f = window._comisionesVendedoresState.historialFiltros || {};
    const desde = f.desde ? new Date(f.desde + 'T00:00:00') : null;
    const hasta = f.hasta ? new Date(f.hasta + 'T23:59:59') : null;

    const filtradas = comisiones.filter(c => {
        if (f.vendedorId && String(c.vendedorId) !== String(f.vendedorId)) return false;
        if (f.estado && c.estado !== f.estado) return false;
        const fc = window.parseFechaMX ? window.parseFechaMX(c.fecha) : new Date(c.fecha);
        if (desde && fc < desde) return false;
        if (hasta && fc > hasta) return false;
        return true;
    }).slice().reverse();

    const rows = filtradas.map(c => {
        const { cliente, productos } = _comisionClienteYProductos(c);
        const productosTexto = productos.length ? productos.join(', ') : '-';
        const utilidad = _comisionUtilidad(c);
        const pctUtilidad = (utilidad && utilidad > 0) ? (c.montoComision / utilidad * 100) : null;
        const pctVenta = (c.totalVenta && c.totalVenta > 0) ? (c.montoComision / c.totalVenta * 100) : null;
        return `<tr>
      <td style="padding:8px;">${_vendEsc(c.vendedorNombre)}</td>
      <td style="padding:8px;" title="Folio ${_vendEsc(c.folio)}">${_vendEsc(cliente)}</td>
      <td style="padding:8px;max-width:220px;" title="${_vendEsc(productosTexto)}">${_vendEsc(productos.length > 2 ? productos.slice(0, 2).join(', ') + ` +${productos.length - 2}` : productosTexto)}</td>
      <td style="padding:8px;text-align:right;">${dinero(c.totalVenta)}</td>
      <td style="padding:8px;text-align:right;">${utilidad === null ? '-' : dinero(utilidad)}</td>
      <td style="padding:8px;text-align:right;font-weight:bold;">${dinero(c.montoComision)}</td>
      <td style="padding:8px;text-align:right;font-size:12px;color:#6b7280;">${pctUtilidad === null ? '-' : pctUtilidad.toFixed(1) + '%'}</td>
      <td style="padding:8px;text-align:right;font-size:12px;color:#6b7280;">${pctVenta === null ? '-' : pctVenta.toFixed(1) + '%'}</td>
      <td style="padding:8px;">${(window.parseFechaMX ? window.parseFechaMX(c.fecha) : new Date(c.fecha)).toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Mexico_City'})}</td>
      <td style="padding:8px;text-align:center;font-size:12px;color:#6b7280;">${c.tipo === 'recuperacion_cartera' ? '💡 Recuperación' : (c.tipo === 'por_abono' ? 'Por abono' : 'Al cierre')}</td>
      <td style="padding:8px;text-align:center;"><span style="color:${c.estado === 'Pendiente' ? '#d97706' : '#16a34a'};font-weight:bold;">${c.estado === 'Pendiente' ? 'Pendiente' : 'Pagada'}</span></td>
    </tr>`;
    }).join('');

    cont.innerHTML = `
      <p style="margin:0 0 10px;font-size:12px;color:#6b7280;">${filtradas.length} registro(s)</p>
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead><tr style="background:#f3f4f6;">
            <th style="padding:8px;text-align:left;">Vendedor</th>
            <th style="padding:8px;text-align:left;">Cliente</th>
            <th style="padding:8px;text-align:left;">Productos</th>
            <th style="padding:8px;text-align:right;">Venta/Abono</th>
            <th style="padding:8px;text-align:right;">Utilidad</th>
            <th style="padding:8px;text-align:right;">Comisión</th>
            <th style="padding:8px;text-align:right;">% Utilidad</th>
            <th style="padding:8px;text-align:right;">% Venta</th>
            <th style="padding:8px;text-align:left;">Fecha</th>
            <th style="padding:8px;text-align:center;">Tipo</th>
            <th style="padding:8px;text-align:center;">Estado</th>
          </tr></thead>
          <tbody>${rows || '<tr><td colspan="11" style="padding:16px;text-align:center;color:#9ca3af;">Sin registros con estos filtros.</td></tr>'}</tbody>
        </table>
      </div>`;
}
function abrirFormVendedor(id) {
    const vendedores = StorageService.get('vendedores', []);
    const v = id ? vendedores.find(x => x.id === id) : null;
    const comisionApartado = v ? (v.porcentajeComisionApartado ?? v.porcentajeComisionCredito ?? v.porcentajeComision ?? 0) : 0;
    const baseActual = v ? (v.baseComision || 'precio_base') : 'precio_base';
    const html = `
    <div data-modal="form-vendedor" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;">
      <div style="background:white;border-radius:12px;width:100%;max-width:480px;padding:28px;">
        <h2 style="margin:0 0 20px;color:#1e40af;">${v ? '✏️ Editar Vendedor' : '➕ Nuevo Vendedor'}</h2>
        <input type="hidden" id="vndId" value="${v ? v.id : ''}">
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">NOMBRE</label>
            <input type="text" id="vndNombre" value="${v ? v.nombre : ''}" placeholder="Nombre completo" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
          </div>
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">TELÉFONO</label>
            <input type="text" id="vndTelefono" value="${v ? (v.telefono || '') : ''}" placeholder="10 dígitos" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
          </div>
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">% Comisión contado</label>
            <input type="number" id="vndComisionContado" value="${v ? (v.porcentajeComisionContado ?? v.porcentajeComision ?? 0) : 0}" min="0" max="100" step="0.1" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
          </div>
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">% Comisión crédito</label>
            <input type="number" id="vndComisionCredito" value="${v ? (v.porcentajeComisionCredito ?? v.porcentajeComision ?? 0) : 0}" min="0" max="100" step="0.1" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
          </div>
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">% Comisión apartado</label>
            <input type="number" id="vndComisionApartado" value="${comisionApartado}" min="0" max="100" step="0.1" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
          </div>
          <div>
            <label style="font-size:12px;font-weight:bold;color:#374151;">BASE DE CÁLCULO DE COMISIÓN</label>
            <select id="vndBaseComision" style="width:100%;padding:9px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
              <option value="venta_total" ${baseActual === 'venta_total' ? 'selected' : ''}>% de la venta total (incluye intereses de crédito)</option>
              <option value="precio_base" ${baseActual === 'precio_base' ? 'selected' : ''}>% del precio base (contado)</option>
              <option value="utilidad" ${baseActual === 'utilidad' ? 'selected' : ''}>% de la utilidad (venta - costo)</option>
            </select>
          </div>
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
            <input type="checkbox" id="vndActivo" ${v ? (v.activo ? 'checked' : '') : 'checked'} style="width:18px;height:18px;">
            <span style="font-size:14px;font-weight:bold;">Activo</span>
          </label>
        </div>
        <div style="display:flex;gap:10px;margin-top:20px;">
          <button onclick="guardarVendedor()" style="flex:1;padding:12px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">💾 Guardar</button>
          <button onclick="document.querySelector('[data-modal=form-vendedor]')?.remove()" style="padding:12px 20px;background:#6b7280;color:white;border:none;border-radius:6px;cursor:pointer;">✕ Cancelar</button>
        </div>
      </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

function guardarVendedor() {
    const id = document.getElementById('vndId')?.value;
    const nombre = document.getElementById('vndNombre')?.value.trim();
    const telefono = document.getElementById('vndTelefono')?.value.trim();
    const porcentajeComisionContado = parseFloat(document.getElementById('vndComisionContado')?.value) || 0;
    const porcentajeComisionCredito = parseFloat(document.getElementById('vndComisionCredito')?.value) || 0;
    const porcentajeComisionApartado = parseFloat(document.getElementById('vndComisionApartado')?.value) || 0;
    const porcentajeComisionAbono = 0; // la comisión por abono se eliminó
    const baseComision = document.getElementById('vndBaseComision')?.value || 'precio_base';
    const activo = document.getElementById('vndActivo')?.checked ?? true;
    if (!nombre) return alert('⚠️ El nombre es obligatorio.');
    const vendedores = StorageService.get('vendedores', []);
    if (id) {
      const idx = vendedores.findIndex(v => String(v.id) === String(id));
      if (idx !== -1) {
        vendedores[idx] = {
          ...vendedores[idx],
          nombre,
          telefono,
          porcentajeComisionContado,
          porcentajeComisionCredito,
          porcentajeComisionApartado,
          porcentajeComisionAbono,
          baseComision,
          activo
        };
      }
    } else {
      vendedores.push({
        id: Date.now(),
        nombre,
        telefono,
        porcentajeComisionContado,
        porcentajeComisionCredito,
        porcentajeComisionApartado,
        porcentajeComisionAbono,
        baseComision,
        activo
      });
    }
    StorageService.set('vendedores', vendedores);
    document.querySelector('[data-modal="form-vendedor"]')?.remove();
    renderGestionVendedores();
}

function editarVendedor(id) { abrirFormVendedor(id); }

function eliminarVendedor(id) {
    if (!confirm('¿Eliminar este vendedor?')) return;
    let vendedores = StorageService.get('vendedores', []);
    vendedores = vendedores.filter(v => v.id !== id);
    StorageService.set('vendedores', vendedores);
    renderGestionVendedores();
}

// Redondea el monto de comisión SIEMPRE hacia arriba al siguiente múltiplo de 10.
// Ej: 123.40 -> 130, 120.00 -> 120, 0.5 -> 10
function _redondearComisionSiguienteDiez(monto) {
    const n = Number(monto) || 0;
    if (n <= 0) return 0;
    return Math.ceil(n / 10) * 10;
}

// Redondeo hacia abajo al múltiplo de 10 anterior — usado solo para no
// rebasar el tope del 12% de utilidad cuando el redondeo normal (hacia
// arriba) sí lo rebasaría.
function _redondearComisionAnteriorDiez(monto) {
    const n = Number(monto) || 0;
    if (n <= 0) return 0;
    return Math.floor(n / 10) * 10;
}

// Suma el costo de mercancía de una lista de artículos vendidos, buscando el
// costo unitario en el catálogo de productos. Prioridad: producto.costo —
// este campo solo sube nunca baja (ver compras.js: "if (costoNuevo <=
// costoAnteriorNum) return"), así que en teoría siempre es el costo MÁS ALTO
// con el que se ha comprado ese producto, no un promedio ni el costo de la
// última compra. Se usa || en vez de ?? a propósito: si costo llegara a estar
// en 0 (producto nunca comprado con costo capturado) se cae a los respaldos
// en vez de tomar ese 0 como bueno.
function calcularCostoMercanciaVenta(articulos, listaProductos) {
    if (!Array.isArray(articulos) || articulos.length === 0) return 0;
    const productos = Array.isArray(listaProductos) ? listaProductos : (window.productos || []);
    return articulos.reduce((sum, art) => {
        const prodId = art.productoId ?? art.id;
        const prod = productos.find(p => String(p.id) === String(prodId));
        const costoUnit = Number(prod?.costo) || Number(prod?.costoPromedio) || Number(prod?.precioCompra) || 0;
        return sum + costoUnit * Number(art.cantidad || 1);
    }, 0);
}

// Determina el monto base sobre el cual se calcula el % de comisión, según la
// configuración del vendedor (baseComision): venta_total, precio_base o utilidad.
function _montoBaseComision(v, { totalVenta = 0, totalContado = 0, costoMercancia = 0 } = {}) {
    const base = v.baseComision || 'precio_base';
    if (base === 'venta_total') return Number(totalVenta) || Number(totalContado) || 0;
    if (base === 'utilidad') return Math.max(0, (Number(totalContado) || Number(totalVenta) || 0) - (Number(costoMercancia) || 0));
    // precio_base (default)
    return Number(totalContado) || Number(totalVenta) || 0;
}

// Cálculo PURO (no escribe nada) de la comisión de una venta. Lo usan el registro
// real de la comisión (registrarComisionVenta) y la proyección que se le muestra
// al vendedor al capturar la venta, para que lo prometido sea lo que se paga.
function _calcularComisionVentaDetalle(v, datos, tipoVenta) {
    const esObjeto = datos && typeof datos === 'object';
    const totalContado = esObjeto ? Number(datos.totalContado || 0) : Number(datos || 0);
    const totalVenta = esObjeto ? Number(datos.totalVenta || datos.totalContado || 0) : Number(datos || 0);
    const costoMercancia = esObjeto ? calcularCostoMercanciaVenta(datos.articulos, datos.listaProductos) : 0;
    const utilidad = esObjeto ? Math.max(0, totalContado - costoMercancia) : 0;

    let porcentaje = 0;
    if (tipoVenta === 'credito') {
      porcentaje = v.porcentajeComisionCredito ?? v.porcentajeComision ?? 0;
    } else if (tipoVenta === 'apartado') {
      porcentaje = v.porcentajeComisionApartado ?? v.porcentajeComisionCredito ?? v.porcentajeComision ?? 0;
    } else {
      porcentaje = v.porcentajeComisionContado ?? v.porcentajeComision ?? 0;
    }

    const montoBase = _montoBaseComision(v, { totalVenta, totalContado, costoMercancia });
    const montoComisionCalculado = montoBase * (porcentaje / 100);
    let montoComision = _redondearComisionSiguienteDiez(montoComisionCalculado);

    // Piso/tope ligados a la utilidad REAL de la venta, sin importar qué base
    // de comisión tenga configurada el vendedor: si lo que le tocaría por su
    // % normal cae por debajo del 10% de la utilidad, se sube forzosamente a
    // ese piso (mismo redondeo al siguiente 10 de siempre); pero ese ajuste
    // nunca debe rebasar el 12% de la utilidad — si redondear hacia arriba se
    // pasa del tope, se redondea hacia abajo en su lugar para no excederlo.
    let pisoUtilidadAplicado = false;
    if (utilidad > 0) {
        const pisoUtilidad = utilidad * 0.10;
        const topeUtilidad = utilidad * 0.12;
        if (montoComision < pisoUtilidad) {
            const pisoRedondeado = _redondearComisionSiguienteDiez(pisoUtilidad);
            montoComision = pisoRedondeado <= topeUtilidad ? pisoRedondeado : _redondearComisionAnteriorDiez(topeUtilidad);
            pisoUtilidadAplicado = true;
        }
    }
    return { esObjeto, totalContado, totalVenta, costoMercancia, utilidad, porcentaje, montoBase, montoComisionCalculado, montoComision, pisoUtilidadAplicado };
}

// datos puede ser un número (compatibilidad: totalContado plano) o un objeto:
// { totalContado, totalVenta, articulos, listaProductos }
function registrarComisionVenta(folio, datos, vendedorId) {
    const vendedores = StorageService.get('vendedores', []);
    const v = vendedores.find(x => String(x.id) === String(vendedorId));
    if (!v) return;

    // Detectar tipo de venta: contado, transferencia, credito, apartado
    let tipoVenta = 'contado';
    if (window._ultimaVentaMetodo) tipoVenta = window._ultimaVentaMetodo;
    // Si no está definido, buscar en la venta por folio
    if (!tipoVenta && typeof buscarMetodoPorFolio === 'function') {
      tipoVenta = buscarMetodoPorFolio(folio);
    }

    const det = _calcularComisionVentaDetalle(v, datos, tipoVenta);
    const { esObjeto, totalContado, costoMercancia, utilidad, montoBase, montoComisionCalculado, montoComision, pisoUtilidadAplicado } = det;

    if (montoComision <= 0) return;
    // clienteNombre y productos se guardan directo en el registro para que el
    // historial de comisiones muestre algo útil (a quién y qué se le vendió)
    // sin depender de que el folio siga existiendo/legible en ventasRegistradas.
    const clienteNombre = esObjeto ? (datos.clienteNombre || '') : '';
    const productos = esObjeto ? (datos.articulos || []).map(a => a.nombre).filter(Boolean) : [];
    const comisiones = StorageService.get('comisionesRegistradas', []);
    comisiones.push({
        id: Date.now(),
        vendedorId: v.id,
        vendedorNombre: v.nombre,
        folio,
        clienteNombre,
        productos,
        totalVenta: totalContado,
        costoMercancia,
        utilidad,
        baseComision: v.baseComision || 'precio_base',
        montoBaseComision: montoBase,
        montoComisionSinRedondeo: montoComisionCalculado,
        montoComision,
        pisoUtilidadAplicado,
        // 🛡️ CORREGIDO: antes siempre Date.now() -- si ventas.js manda
        // datos.fechaVenta (la fecha real, posiblemente personalizada, de la
        // venta que generó esta comisión), se usa esa; solo cae a "ahora"
        // cuando no viene (otros llamadores, como recuperación de cartera,
        // donde "ahora" SÍ es la fecha correcta del hecho económico).
        fecha: (esObjeto && datos.fechaVenta) ? datos.fechaVenta : Date.now(),
        tipo: 'al_cierre',
        estado: 'Pendiente'
    });
    StorageService.set('comisionesRegistradas', comisiones);
}

// 🛠️ Corrección puntual, de un solo uso: sube al piso del 10% de utilidad
// las comisiones PENDIENTES que quedaron por debajo de ese piso porque se
// registraron antes de que existiera esta regla en registrarComisionVenta().
// Las comisiones ya Pagadas NO se tocan (son historia). Se corre a mano desde
// la consola del navegador: corregirComisionesPendientesPisoUtilidad()
// Deja rastro en cada registro ajustado: montoComisionAnteriorPisoUtilidad
// (el monto que tenía antes), pisoUtilidadAplicado=true y
// pisoUtilidadCorreccionManual con la fecha del ajuste.
function corregirComisionesPendientesPisoUtilidad() {
    const comisiones = StorageService.get('comisionesRegistradas', []);
    const ajustados = [];
    comisiones.forEach(c => {
        if (c.estado !== 'Pendiente') return;
        const utilidad = typeof c.utilidad === 'number' ? c.utilidad : _comisionUtilidad(c);
        if (!utilidad || utilidad <= 0) return;
        const pisoUtilidad = utilidad * 0.10;
        if (Number(c.montoComision) >= pisoUtilidad) return; // ya cumple, no se toca
        const topeUtilidad = utilidad * 0.12;
        const pisoRedondeado = _redondearComisionSiguienteDiez(pisoUtilidad);
        const montoNuevo = pisoRedondeado <= topeUtilidad ? pisoRedondeado : _redondearComisionAnteriorDiez(topeUtilidad);
        if (montoNuevo <= Number(c.montoComision)) return; // por seguridad, nunca bajar
        ajustados.push({ folio: c.folio, cliente: c.clienteNombre || '', vendedor: c.vendedorNombre, montoAnterior: c.montoComision, montoNuevo, utilidad });
        c.utilidad = utilidad; // por si se obtuvo del fallback, ya queda guardado
        c.montoComisionAnteriorPisoUtilidad = c.montoComision;
        c.montoComision = montoNuevo;
        c.pisoUtilidadAplicado = true;
        c.pisoUtilidadCorreccionManual = new Date().toISOString();
    });

    if (ajustados.length === 0) {
        console.log('No hay comisiones Pendientes por debajo del piso del 10% de utilidad.');
        return ajustados;
    }
    StorageService.set('comisionesRegistradas', comisiones);
    console.table(ajustados);
    console.log(`${ajustados.length} comisión(es) Pendiente(s) ajustada(s) al piso del 10% de utilidad.`);
    if (typeof renderGestionVendedores === 'function' && document.getElementById('contenidoVendedores')) {
        renderGestionVendedores();
    }
    return ajustados;
}

// Wrapper con confirm()/alert() (en vez de consola) para poder correr la
// corrección desde el botón "🛠️ Corregir piso 10%" — pensado para usarse
// desde el celular, donde no hay consola de desarrollador a mano.
function _ejecutarCorreccionPisoUtilidadUI() {
    if (!confirm('Esto revisa las comisiones PENDIENTES (no toca las Pagadas) y sube al piso del 10% de utilidad las que quedaron por debajo. ¿Continuar?')) return;
    const ajustados = corregirComisionesPendientesPisoUtilidad();
    if (ajustados.length === 0) {
        alert('✅ No había comisiones pendientes por debajo del piso del 10% de utilidad. Nada que corregir.');
        return;
    }
    const detalle = ajustados.map(a => `• ${a.vendedor} — ${a.cliente || a.folio}: ${dinero(a.montoAnterior)} → ${dinero(a.montoNuevo)}`).join('\n');
    alert(`✅ Se ajustaron ${ajustados.length} comisión(es):\n\n${detalle}`);
}

function calcularComisionesVendedor(vendedorId, fechaDesde, fechaHasta) {
    const vendedores = StorageService.get('vendedores', []);
    const v = vendedores.find(x => String(x.id) === String(vendedorId));
    if (!v) return { totalVendido: 0, totalComision: 0, numVentas: 0, comisiones: [] };

    const desde = fechaDesde ? new Date(fechaDesde + 'T00:00:00') : null;
    const hasta = fechaHasta ? new Date(fechaHasta + 'T23:59:59') : null;

    const comisiones = StorageService.get('comisionesRegistradas', []);
    const filtradas = comisiones.filter(c => {
        if (String(c.vendedorId) !== String(vendedorId)) return false;
        const fechaC = window.parseFechaMX ? window.parseFechaMX(c.fecha) : new Date(c.fecha);
        if (desde && fechaC < desde) return false;
        if (hasta && fechaC > hasta) return false;
        return true;
    });

    const totalVendido = filtradas.reduce((s, c) => s + (c.totalVenta || 0), 0);
    const totalComision = filtradas.reduce((s, c) => s + (c.montoComision || 0), 0);
    const pendiente = filtradas.filter(c => c.estado === 'Pendiente').reduce((s, c) => s + c.montoComision, 0);
    const pagada = filtradas.filter(c => c.estado === 'Pagada').reduce((s, c) => s + c.montoComision, 0);

    return { totalVendido, totalComision, numVentas: filtradas.length, pendiente, pagada, comisiones: filtradas };
}

// Herramienta de liquidación: comisiones no pagadas (del período) menos
// anticipos de comisión sin liquidar (saldo vigente, sin importar su fecha)
// es igual a lo que realmente hay que desembolsar en efectivo/transferencia.
// El anticipo pendiente NUNCA se limita al período del reporte: es un saldo
// vivo del vendedor hasta que se liquida.
function calcularLiquidacionVendedor(vendedorId, fechaDesde, fechaHasta) {
    const res = calcularComisionesVendedor(vendedorId, fechaDesde, fechaHasta);
    const anticipos = StorageService.get('anticiposComisionVendedor', [])
        .filter(a => String(a.vendedorId) === String(vendedorId));
    const anticipoPendiente = anticipos.reduce((s, a) => s + _anticipoSaldoPendiente(a), 0);
    const anticipoAplicado = Math.min(res.pendiente, anticipoPendiente);
    const porPagar = Math.max(0, res.pendiente - anticipoPendiente);
    const anticipoSobrante = Math.max(0, anticipoPendiente - res.pendiente);
    return { ...res, anticipoPendiente, anticipoAplicado, anticipoSobrante, porPagar };
}

// ===== LIQUIDACIÓN DE COMISIONES (comisiones no pagadas - anticipos = por pagar) =====
// Sustituye al viejo "pagar comisión" registro por registro: aquí se liquida
// TODO el pendiente del vendedor en el período de una sola vez, aplicando
// primero cualquier anticipo de comisión que tenga sin liquidar. Solo el
// remanente neto (si lo hay) mueve caja de verdad.
function abrirModalLiquidacionComisiones(vendedorId, fechaDesde, fechaHasta) {
    const v = StorageService.get('vendedores', []).find(x => String(x.id) === String(vendedorId));
    if (!v) return alert('Vendedor no encontrado.');
    const liq = calcularLiquidacionVendedor(vendedorId, fechaDesde, fechaHasta);
    if (liq.pendiente <= 0 && liq.anticipoPendiente <= 0) return alert('⚠️ No hay nada que liquidar para este vendedor.');

    const fDesdeAttr = _vendEsc(fechaDesde || '');
    const fHastaAttr = _vendEsc(fechaHasta || '');

    const modalHTML = `
    <div data-modal="liquidacion-comisiones" style="position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:8000;display:flex;justify-content:center;align-items:center;padding:16px;">
        <div style="background:white;padding:30px;border-radius:12px;width:100%;max-width:440px;box-shadow:0 10px 25px rgba(0,0,0,0.1);">
            <h2 style="margin-top:0;color:#7c3aed;">🧮 Liquidar comisiones</h2>
            <p style="color:#4b5563;margin-bottom:16px;">Vendedor: <strong>${_vendEsc(v.nombre)}</strong>${fechaDesde || fechaHasta ? `<br><span style="font-size:12px;color:#9ca3af;">Período: ${_vendEsc(fechaDesde || '...')} a ${_vendEsc(fechaHasta || '...')}</span>` : ''}</p>
            <div style="background:#f9fafb;border-radius:8px;padding:14px;margin-bottom:16px;font-size:14px;">
                <div style="display:flex;justify-content:space-between;padding:4px 0;">
                    <span style="color:#374151;">Comisiones no pagadas</span>
                    <strong style="color:#d97706;">${dinero(liq.pendiente)}</strong>
                </div>
                <div style="display:flex;justify-content:space-between;padding:4px 0;">
                    <span style="color:#374151;">Anticipos aplicados</span>
                    <strong style="color:#dc2626;">- ${dinero(liq.anticipoAplicado)}</strong>
                </div>
                <div style="display:flex;justify-content:space-between;padding:8px 0 0;border-top:1px solid #e5e7eb;margin-top:6px;">
                    <span style="color:#0f172a;font-weight:bold;">Por pagar (neto)</span>
                    <strong style="color:#7c3aed;font-size:17px;">${dinero(liq.porPagar)}</strong>
                </div>
                ${liq.anticipoSobrante > 0 ? `<p style="margin:10px 0 0;font-size:12px;color:#6b7280;">El anticipo cubre todo lo pendiente y le sobran ${dinero(liq.anticipoSobrante)}, que quedan como saldo de anticipo para el vendedor.</p>` : ''}
            </div>
            <div style="margin-bottom:14px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">MONTO NETO A DESEMBOLSAR</label>
                <input type="number" id="liqComisionMonto" min="0" step="0.01" value="${liq.porPagar.toFixed(2)}" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
                <p style="margin:4px 0 0;font-size:11px;color:#9ca3af;">Puedes ajustarlo si acordaste pagar un monto distinto.</p>
            </div>
            ${liq.porPagar > 0 ? `<div style="margin-bottom:20px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">¿DE QUÉ CAJA/CUENTA SALE?</label>
                ${window._buildSelectorCuentas('liqComisionCuenta', false)}
            </div>` : '<p style="margin:0 0 20px;font-size:12px;color:#16a34a;">No hay salida de caja: el anticipo cubre todo lo pendiente.</p>'}
            <div style="display:flex;gap:10px;">
                <button onclick="ejecutarLiquidacionComisiones(${v.id}, '${fDesdeAttr}', '${fHastaAttr}')" style="flex:1;padding:12px;background:#7c3aed;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✅ Confirmar Liquidación</button>
                <button onclick="document.querySelector('[data-modal=&quot;liquidacion-comisiones&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✕ Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
}

function ejecutarLiquidacionComisiones(vendedorId, fechaDesde, fechaHasta) {
    const v = StorageService.get('vendedores', []).find(x => String(x.id) === String(vendedorId));
    if (!v) return alert('Vendedor no encontrado.');
    const desde = fechaDesde && fechaDesde !== 'null' && fechaDesde !== '' ? fechaDesde : null;
    const hasta = fechaHasta && fechaHasta !== 'null' && fechaHasta !== '' ? fechaHasta : null;
    const liq = calcularLiquidacionVendedor(vendedorId, desde, hasta);
    if (liq.pendiente <= 0 && liq.anticipoPendiente <= 0) return alert('⚠️ No hay nada que liquidar.');

    const montoInput = document.getElementById('liqComisionMonto');
    const montoNeto = Math.max(0, Number(montoInput?.value) || 0);

    // 1. Si hay monto neto a desembolsar, el egreso de caja se confirma
    //    ANTES de tocar comisiones o anticipos: si falla, nada se aplica.
    let cuentaId = '', etiqueta = '';
    if (montoNeto > 0) {
        const sel = document.getElementById('liqComisionCuenta');
        if (!sel) { alert('No se pudo leer la cuenta seleccionada.'); return; }
        cuentaId = sel.value;
        etiqueta = sel.options[sel.selectedIndex]?.text || cuentaId;
        if (typeof window._egresarCuenta !== 'function') {
            alert('No se pudo registrar el pago: el módulo de caja no está disponible. Nada se aplicó.');
            return;
        }
        const egresoOk = window._egresarCuenta({
            monto: montoNeto, cuentaId, etiqueta,
            concepto: `Liquidación de comisiones - ${v.nombre}`,
            referencia: `LIQ-COMISION-${v.id}-${Date.now()}`
        });
        if (!egresoOk) {
            alert(`No se pudo registrar el egreso de caja para "${etiqueta || cuentaId}". La liquidación NO se aplicó.`);
            return;
        }
    }

    // 2. Marcar como pagadas todas las comisiones pendientes del período.
    const comisiones = StorageService.get('comisionesRegistradas', []);
    const desdeD = desde ? new Date(desde + 'T00:00:00') : null;
    const hastaD = hasta ? new Date(hasta + 'T23:59:59') : null;
    comisiones.forEach((c, idx) => {
        if (String(c.vendedorId) === String(vendedorId) && c.estado === 'Pendiente') {
            const f = window.parseFechaMX ? window.parseFechaMX(c.fecha) : new Date(c.fecha);
            let entra = true;
            if (desdeD && f < desdeD) entra = false;
            if (hastaD && f > hastaD) entra = false;
            if (entra) comisiones[idx] = { ...c, estado: 'Pagada', fechaPago: window.localISO(new Date()) };
        }
    });
    StorageService.set('comisionesRegistradas', comisiones);

    // 3. Consumir anticipos pendientes (FIFO por fecha) hasta cubrir
    //    liq.anticipoAplicado — esto es una compensación interna, no mueve caja.
    if (liq.anticipoAplicado > 0) {
        const anticipos = StorageService.get('anticiposComisionVendedor', []);
        let restante = liq.anticipoAplicado;
        const ordenados = anticipos
            .map((a, idx) => ({ a, idx }))
            .filter(x => String(x.a.vendedorId) === String(vendedorId) && _anticipoSaldoPendiente(x.a) > 0)
            .sort((x, y) => (window.parseFechaMX ? window.parseFechaMX(x.a.fecha) : new Date(x.a.fecha)) - (window.parseFechaMX ? window.parseFechaMX(y.a.fecha) : new Date(y.a.fecha)));
        for (const { a, idx } of ordenados) {
            if (restante <= 0.005) break;
            const saldo = _anticipoSaldoPendiente(a);
            const aplicar = Math.min(saldo, restante);
            const nuevoSaldo = Math.max(0, saldo - aplicar);
            const liquidaciones = Array.isArray(a.liquidaciones) ? a.liquidaciones.slice() : [];
            liquidaciones.push({
                monto: aplicar, metodo: 'aplicado_a_comision',
                fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString()
            });
            anticipos[idx] = { ...a, saldoPendiente: nuevoSaldo, liquidaciones, estado: nuevoSaldo <= 0.01 ? 'Liquidado' : 'Pendiente' };
            restante -= aplicar;
        }
        StorageService.set('anticiposComisionVendedor', anticipos);
    }

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'COMISIONES_LIQUIDADAS',
            modulo: 'Vendedores',
            entidad: 'comisionesRegistradas',
            entidadId: vendedorId,
            detalle: `Liquidación de comisiones - ${v.nombre}`,
            monto: montoNeto,
            severidad: 'info',
            datos: { comisionesNoPagadas: liq.pendiente, anticipoAplicado: liq.anticipoAplicado, montoNeto, periodo: { desde, hasta } }
        });
    }

    document.querySelector('[data-modal="liquidacion-comisiones"]')?.remove();
    alert(`✅ Liquidación completada para ${v.nombre}.\n\nComisiones no pagadas: ${dinero(liq.pendiente)}\nAnticipos aplicados: ${dinero(liq.anticipoAplicado)}\nNeto desembolsado: ${dinero(montoNeto)}`);

    renderGestionVendedores();
    _miscomRefrescar();
}

// ===== ANTICIPOS DE COMISIÓN PARA VENDEDORES =====
// Saldo llevado APARTE de comisionesRegistradas — no se descuenta automáticamente
// de comisiones futuras, se liquida a mano cuando el admin decide. El dinero
// que sale/entra siempre pasa por los movimientos de caja canónicos
// (_egresarCuenta / _ingresarCuenta), nunca por escritura directa.

function _anticipoSaldoPendiente(a) {
    return Math.max(0, Number(a.saldoPendiente ?? a.monto) || 0);
}

function abrirModalAnticipoComision(vendedorId) {
    const v = StorageService.get('vendedores', []).find(x => String(x.id) === String(vendedorId));
    if (!v) return alert('Vendedor no encontrado.');
    const modalHTML = `
    <div data-modal="anticipo-comision" style="position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:8000;display:flex;justify-content:center;align-items:center;">
        <div style="background:white;padding:30px;border-radius:12px;width:90%;max-width:420px;box-shadow:0 10px 25px rgba(0,0,0,0.1);">
            <h2 style="margin-top:0;color:#0f172a;">💵 Anticipo de comisión</h2>
            <p style="color:#4b5563;margin-bottom:16px;">Vendedor: <strong>${_vendEsc(v.nombre)}</strong></p>
            <div style="margin-bottom:14px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">MONTO</label>
                <input type="number" id="anticipoMonto" min="1" step="0.01" placeholder="Ej. 1000" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
            </div>
            <div style="margin-bottom:14px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">¿DE QUÉ CAJA/CUENTA SALE?</label>
                ${window._buildSelectorCuentas('anticipoCuenta', false)}
            </div>
            <div style="margin-bottom:20px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">NOTA (opcional)</label>
                <input type="text" id="anticipoNota" placeholder="Motivo del anticipo" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
            </div>
            <div style="display:flex;gap:10px;">
                <button onclick="registrarAnticipoComision(${v.id})" style="flex:1;padding:12px;background:#dc2626;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✅ Registrar Anticipo</button>
                <button onclick="document.querySelector('[data-modal=&quot;anticipo-comision&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✕ Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
}

function registrarAnticipoComision(vendedorId) {
    const v = StorageService.get('vendedores', []).find(x => String(x.id) === String(vendedorId));
    if (!v) return alert('Vendedor no encontrado.');
    const montoInput = document.getElementById('anticipoMonto');
    const monto = Number(montoInput?.value);
    if (!Number.isFinite(monto) || monto <= 0) {
        alert('Ingresa un monto válido.');
        return;
    }
    const sel = document.getElementById('anticipoCuenta');
    if (!sel) { alert('No se pudo leer la cuenta seleccionada.'); return; }
    const cuentaId = sel.value;
    const etiqueta = sel.options[sel.selectedIndex]?.text || cuentaId;
    const nota = document.getElementById('anticipoNota')?.value || '';
    const id = Date.now();

    if (typeof window._egresarCuenta !== 'function') {
        alert('No se pudo registrar el anticipo: el módulo de caja no está disponible. Nada se aplicó.');
        return;
    }
    const egresoOk = window._egresarCuenta({
        monto, cuentaId, etiqueta,
        concepto: `Anticipo de comisión - ${v.nombre}${nota ? ' (' + nota + ')' : ''}`,
        referencia: `ANTICIPO-COM-${id}`,
        idOperacion: `anticipo-comision-${id}`
    });
    if (!egresoOk) {
        alert(`No se pudo registrar el egreso de caja para "${etiqueta || cuentaId}". El anticipo NO se guardó.`);
        return;
    }

    const anticipos = StorageService.get('anticiposComisionVendedor', []);
    anticipos.push({
        id,
        vendedorId: v.id,
        vendedorNombre: v.nombre,
        monto,
        saldoPendiente: monto,
        fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString(),
        cuentaId, cuentaEtiqueta: etiqueta,
        nota,
        estado: 'Pendiente',
        liquidaciones: []
    });
    StorageService.set('anticiposComisionVendedor', anticipos);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'ANTICIPO_COMISION_REGISTRADO',
            modulo: 'Vendedores',
            entidad: 'anticiposComisionVendedor',
            entidadId: id,
            detalle: `Anticipo de comisión a ${v.nombre}`,
            monto,
            severidad: 'riesgo',
            datos: { vendedorId: v.id, cuentaId, etiqueta, nota }
        });
    }

    document.querySelector('[data-modal="anticipo-comision"]')?.remove();
    alert(`✅ Anticipo de ${dinero(monto)} registrado para ${v.nombre}, pagado desde ${etiqueta}.\n\nEste saldo NO se descuenta automáticamente de sus comisiones — lo liquidas tú manualmente cuando corresponda.`);
    renderGestionVendedores();
}

function abrirModalLiquidarAnticipo(anticipoId) {
    const anticipos = StorageService.get('anticiposComisionVendedor', []);
    const a = anticipos.find(x => x.id === anticipoId);
    if (!a) return alert('Anticipo no encontrado.');
    const saldo = _anticipoSaldoPendiente(a);
    if (saldo <= 0) return alert('Este anticipo ya está liquidado.');

    const modalHTML = `
    <div data-modal="liquidar-anticipo" style="position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:8000;display:flex;justify-content:center;align-items:center;">
        <div style="background:white;padding:30px;border-radius:12px;width:90%;max-width:420px;box-shadow:0 10px 25px rgba(0,0,0,0.1);">
            <h2 style="margin-top:0;color:#0f172a;">💵 Liquidar anticipo</h2>
            <p style="color:#4b5563;margin-bottom:16px;">Vendedor: <strong>${_vendEsc(a.vendedorNombre)}</strong><br>Saldo pendiente: <strong style="color:#dc2626;">${dinero(saldo)}</strong></p>
            <div style="margin-bottom:14px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">MONTO A LIQUIDAR</label>
                <input type="number" id="liquidarMonto" min="0.01" max="${saldo}" step="0.01" value="${saldo}" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
            </div>
            <div style="margin-bottom:14px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">¿CÓMO SE LIQUIDA?</label>
                <select id="liquidarMetodo" onchange="document.getElementById('liquidarCuentaWrap').style.display=this.value==='efectivo'?'block':'none'" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;">
                    <option value="efectivo">El vendedor devuelve efectivo (entra a caja)</option>
                    <option value="manual">Se aplica de otra forma (sin movimiento de caja aquí)</option>
                </select>
            </div>
            <div id="liquidarCuentaWrap" style="margin-bottom:14px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">¿A QUÉ CAJA/CUENTA ENTRA?</label>
                ${window._buildSelectorCuentas('liquidarCuenta', false)}
            </div>
            <div style="display:flex;gap:10px;">
                <button onclick="liquidarAnticipoComision(${a.id})" style="flex:1;padding:12px;background:#16a34a;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✅ Confirmar</button>
                <button onclick="document.querySelector('[data-modal=&quot;liquidar-anticipo&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✕ Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
}

function liquidarAnticipoComision(anticipoId) {
    const anticipos = StorageService.get('anticiposComisionVendedor', []);
    const idx = anticipos.findIndex(x => x.id === anticipoId);
    if (idx === -1) return alert('Anticipo no encontrado.');
    const a = anticipos[idx];
    const saldo = _anticipoSaldoPendiente(a);

    const montoInput = document.getElementById('liquidarMonto');
    const monto = Number(montoInput?.value);
    if (!Number.isFinite(monto) || monto <= 0 || monto > saldo + 0.01) {
        alert(`Ingresa un monto válido (máximo ${dinero(saldo)}).`);
        return;
    }
    const metodo = document.getElementById('liquidarMetodo')?.value || 'manual';

    if (metodo === 'efectivo') {
        const sel = document.getElementById('liquidarCuenta');
        if (!sel) { alert('No se pudo leer la cuenta seleccionada.'); return; }
        const cuentaId = sel.value;
        const etiqueta = sel.options[sel.selectedIndex]?.text || cuentaId;
        if (typeof window._ingresarCuenta !== 'function') {
            alert('No se pudo registrar el ingreso: el módulo de caja no está disponible. Nada se aplicó.');
            return;
        }
        const ingresoOk = window._ingresarCuenta({
            monto, cuentaId, etiqueta,
            concepto: `Liquidación anticipo de comisión - ${a.vendedorNombre}`,
            referencia: `LIQ-ANTICIPO-COM-${a.id}`,
            idOperacion: `liquidacion-anticipo-comision-${a.id}-${Date.now()}`
        });
        if (!ingresoOk) {
            alert(`No se pudo registrar el ingreso de caja para "${etiqueta || cuentaId}". La liquidación NO se aplicó.`);
            return;
        }
    }

    const nuevoSaldo = Math.max(0, saldo - monto);
    const liquidaciones = Array.isArray(a.liquidaciones) ? a.liquidaciones.slice() : [];
    liquidaciones.push({
        monto, metodo,
        fecha: window.localISO ? window.localISO(new Date()) : new Date().toISOString()
    });
    anticipos[idx] = {
        ...a,
        saldoPendiente: nuevoSaldo,
        liquidaciones,
        estado: nuevoSaldo <= 0.01 ? 'Liquidado' : 'Pendiente'
    };
    StorageService.set('anticiposComisionVendedor', anticipos);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'ANTICIPO_COMISION_LIQUIDADO',
            modulo: 'Vendedores',
            entidad: 'anticiposComisionVendedor',
            entidadId: a.id,
            detalle: `Liquidación de anticipo - ${a.vendedorNombre}`,
            monto,
            severidad: 'info',
            datos: { metodo, saldoRestante: nuevoSaldo }
        });
    }

    document.querySelector('[data-modal="liquidar-anticipo"]')?.remove();
    renderGestionVendedores();
}

// Corrige el monto original de un anticipo ya registrado (p. ej. el banco
// depositó un monto distinto al capturado). Solo ajusta el registro del
// anticipo y su saldo pendiente — NO modifica el movimiento de caja que ya
// se generó al registrarlo; si ese egreso también está mal, se corrige aparte
// en Bancos/Corte de Caja.
function abrirModalEditarMontoAnticipo(anticipoId) {
    const anticipos = StorageService.get('anticiposComisionVendedor', []);
    const a = anticipos.find(x => x.id === anticipoId);
    if (!a) return alert('Anticipo no encontrado.');
    const totalLiquidado = (Array.isArray(a.liquidaciones) ? a.liquidaciones : []).reduce((s, l) => s + (Number(l.monto) || 0), 0);

    const modalHTML = `
    <div data-modal="editar-anticipo" style="position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:8000;display:flex;justify-content:center;align-items:center;padding:16px;">
        <div style="background:white;padding:30px;border-radius:12px;width:100%;max-width:400px;box-shadow:0 10px 25px rgba(0,0,0,0.1);">
            <h2 style="margin-top:0;color:#0f172a;">✏️ Corregir monto de anticipo</h2>
            <p style="color:#4b5563;margin-bottom:16px;">Vendedor: <strong>${_vendEsc(a.vendedorNombre)}</strong><br>Monto actual: <strong>${dinero(a.monto)}</strong>${totalLiquidado > 0 ? `<br><span style="font-size:12px;color:#6b7280;">Ya liquidado/aplicado: ${dinero(totalLiquidado)}</span>` : ''}</p>
            <div style="margin-bottom:16px;">
                <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">MONTO CORRECTO</label>
                <input type="number" id="editarAnticipoMonto" min="0.01" step="0.01" value="${a.monto}" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
                <p style="margin:4px 0 0;font-size:11px;color:#9ca3af;">Esto solo corrige el registro del anticipo, no el movimiento de caja ya generado.</p>
            </div>
            <div style="display:flex;gap:10px;">
                <button onclick="guardarEdicionMontoAnticipo(${a.id})" style="flex:1;padding:12px;background:#1e40af;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">💾 Guardar</button>
                <button onclick="document.querySelector('[data-modal=&quot;editar-anticipo&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✕ Cancelar</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
}

function guardarEdicionMontoAnticipo(anticipoId) {
    const anticipos = StorageService.get('anticiposComisionVendedor', []);
    const idx = anticipos.findIndex(x => x.id === anticipoId);
    if (idx === -1) return alert('Anticipo no encontrado.');
    const a = anticipos[idx];

    const montoInput = document.getElementById('editarAnticipoMonto');
    const nuevoMonto = Number(montoInput?.value);
    if (!Number.isFinite(nuevoMonto) || nuevoMonto <= 0) {
        alert('Ingresa un monto válido.');
        return;
    }

    const totalLiquidado = (Array.isArray(a.liquidaciones) ? a.liquidaciones : []).reduce((s, l) => s + (Number(l.monto) || 0), 0);
    if (nuevoMonto < totalLiquidado) {
        if (!confirm(`Ya se liquidaron/aplicaron ${dinero(totalLiquidado)} de este anticipo, más que el nuevo monto (${dinero(nuevoMonto)}). El saldo pendiente quedará en $0. ¿Continuar?`)) return;
    }
    const nuevoSaldo = Math.max(0, nuevoMonto - totalLiquidado);
    const montoAnterior = a.monto;

    anticipos[idx] = {
        ...a,
        monto: nuevoMonto,
        saldoPendiente: nuevoSaldo,
        estado: nuevoSaldo <= 0.01 ? 'Liquidado' : 'Pendiente',
        montoOriginalHistorico: a.montoOriginalHistorico ?? montoAnterior
    };
    StorageService.set('anticiposComisionVendedor', anticipos);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'ANTICIPO_COMISION_MONTO_CORREGIDO',
            modulo: 'Vendedores',
            entidad: 'anticiposComisionVendedor',
            entidadId: a.id,
            detalle: `Corrección de monto de anticipo - ${a.vendedorNombre}: ${dinero(montoAnterior)} -> ${dinero(nuevoMonto)}`,
            monto: nuevoMonto,
            severidad: 'riesgo',
            datos: { montoAnterior, montoNuevo: nuevoMonto, saldoPendiente: nuevoSaldo }
        });
    }

    document.querySelector('[data-modal="editar-anticipo"]')?.remove();
    renderGestionVendedores();
}

function renderAnticiposComision() {
    const cont = document.getElementById('anticiposComisionArea');
    if (!cont) return;
    const anticipos = StorageService.get('anticiposComisionVendedor', []);
    if (anticipos.length === 0) {
        cont.innerHTML = '<p style="color:#9ca3af;text-align:center;padding:16px;">No hay anticipos registrados.</p>';
        return;
    }
    const totalPendiente = anticipos.reduce((s, a) => s + _anticipoSaldoPendiente(a), 0);
    const rows = anticipos.slice().sort((x, y) => (window.parseFechaMX ? window.parseFechaMX(y.fecha) : new Date(y.fecha)) - (window.parseFechaMX ? window.parseFechaMX(x.fecha) : new Date(x.fecha))).map(a => {
        const saldo = _anticipoSaldoPendiente(a);
        return `<tr>
          <td style="padding:8px;">${_vendEsc(a.vendedorNombre)}</td>
          <td style="padding:8px;text-align:right;">${dinero(a.monto)}</td>
          <td style="padding:8px;text-align:right;font-weight:bold;color:${saldo > 0 ? '#dc2626' : '#16a34a'};">${dinero(saldo)}</td>
          <td style="padding:8px;">${a.fecha ? (window.parseFechaMX ? window.parseFechaMX(a.fecha) : new Date(a.fecha)).toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Mexico_City' }) : '-'}</td>
          <td style="padding:8px;color:#6b7280;">${_vendEsc(a.cuentaEtiqueta || '-')}</td>
          <td style="padding:8px;color:#374151;max-width:220px;white-space:normal;word-break:break-word;">${a.nota ? _vendEsc(a.nota) : '<span style="color:#9ca3af;">—</span>'}</td>
          <td style="padding:8px;text-align:center;"><span style="color:${saldo > 0 ? '#d97706' : '#16a34a'};font-weight:bold;">${saldo > 0 ? 'Pendiente' : 'Liquidado'}</span></td>
          <td style="padding:8px;text-align:center;">
            <div style="display:flex;gap:6px;justify-content:center;">
              ${saldo > 0 ? `<button onclick="abrirModalLiquidarAnticipo(${a.id})" style="padding:4px 10px;background:#16a34a;color:white;border:none;border-radius:4px;cursor:pointer;font-size:12px;">Liquidar</button>` : ''}
              <button onclick="abrirModalEditarMontoAnticipo(${a.id})" style="padding:4px 8px;background:none;border:1px solid #d1d5db;border-radius:4px;cursor:pointer;font-size:12px;" title="Corregir monto">✏️</button>
            </div>
          </td>
        </tr>`;
    }).join('');

    cont.innerHTML = `
      <div style="background:#fef2f2;padding:14px 18px;border-radius:8px;margin-bottom:14px;display:inline-block;">
        <small style="color:#991b1b;">SALDO TOTAL DE ANTICIPOS SIN LIQUIDAR</small><br>
        <strong style="font-size:22px;color:#991b1b;">${dinero(totalPendiente)}</strong>
      </div>
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead><tr style="background:#f3f4f6;">
            <th style="padding:8px;text-align:left;">Vendedor</th>
            <th style="padding:8px;text-align:right;">Anticipo</th>
            <th style="padding:8px;text-align:right;">Saldo</th>
            <th style="padding:8px;text-align:left;">Fecha</th>
            <th style="padding:8px;text-align:left;">Cuenta</th>
            <th style="padding:8px;text-align:left;">Nota</th>
            <th style="padding:8px;text-align:center;">Estado</th>
            <th style="padding:8px;text-align:center;">Acción</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
}

window.renderGestionVendedores = renderGestionVendedores;
window.abrirFormVendedor = abrirFormVendedor;
window.guardarVendedor = guardarVendedor;
window.editarVendedor = editarVendedor;
window.eliminarVendedor = eliminarVendedor;
window.calcularCostoMercanciaVenta = calcularCostoMercanciaVenta;
window.registrarComisionVenta = registrarComisionVenta;
window.corregirComisionesPendientesPisoUtilidad = corregirComisionesPendientesPisoUtilidad;
window._ejecutarCorreccionPisoUtilidadUI = _ejecutarCorreccionPisoUtilidadUI;
window.calcularComisionesVendedor = calcularComisionesVendedor;
window.calcularLiquidacionVendedor = calcularLiquidacionVendedor;
window._cambiarTabComisiones = _cambiarTabComisiones;
window._abrirAnticipoDesdeSelector = _abrirAnticipoDesdeSelector;

// ============================================================================
// 📥 COMISIÓN POR ABONO — separada de la comisión de venta
//
// Una comisión por cada ABONO de crédito cobrado, para el vendedor que hizo la
// venta (cuenta.vendedorId). Vive en su PROPIA tabla (comisionesAbono) y se
// liquida por separado: no se mezcla con comisionesRegistradas, no se netea con
// anticipos de comisión y tiene su propia pestaña en Comisiones.
//
// - El % es por vendedor (porcentajeComisionAbono, se edita en el formulario del
//   vendedor). 0 = no genera comisión.
// - Base: el monto del abono cobrado (el enganche no cuenta: no es abono).
// - Se registra desde cxc.js justo después de aplicar el abono (idempotente:
//   un mismo abono nunca genera dos comisiones) y se anula/ajusta si el abono
//   se elimina o se corrige en Auditoría.
// ============================================================================
function _comAbonoPct(v) {
    const n = Number(v && v.porcentajeComisionAbono);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

function _comAbonoLista() {
    const l = StorageService.get('comisionesAbono', []);
    return Array.isArray(l) ? l : [];
}

function _comAbonoFechaISO(valor) {
    const t = valor ? String(valor) : '';
    if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
    return (window.localISO ? window.localISO(new Date()) : new Date().toISOString()).slice(0, 10);
}

function _comAbonoFechaCorta(iso) {
    const t = String(iso || '').slice(0, 10).split('-');
    return t.length === 3 ? `${t[2]}/${t[1]}/${t[0]}` : '-';
}

window.registrarComisionAbono = function (folioCXC, montoAbonado, vendedorId, extra) {
    return null; // 🚫 Comisión por abono eliminada: ya no se genera (solo comisión de venta + bono por cuenta saldada).
    try {
        const datos = extra || {};
        const monto = Number(montoAbonado) || 0;
        if (monto <= 0 || !folioCXC || vendedorId == null || vendedorId === '') return null;
        const v = StorageService.get('vendedores', []).find(x => String(x.id) === String(vendedorId));
        if (!v) return null;
        const pct = _comAbonoPct(v);
        if (pct <= 0) return null;
        const montoComision = Math.round(monto * pct) / 100;   // a centavos
        if (montoComision <= 0) return null;

        const idOperacion = String(datos.idOperacion || '');
        const claveUnica = `${folioCXC}|${idOperacion || ('sinid-' + monto + '-' + _comAbonoFechaISO(datos.fechaIso))}`;
        const lista = _comAbonoLista();
        if (lista.some(c => c.claveUnica === claveUnica)) return null;   // ya se registró este abono

        const registro = {
            id: `CA-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            claveUnica,
            tipo: 'abono',
            folioCXC,
            idOperacion,
            vendedorId: v.id,
            vendedorNombre: v.nombre,
            clienteNombre: datos.clienteNombre || '',
            fecha: _comAbonoFechaISO(datos.fechaIso),
            montoAbono: monto,
            porcentaje: pct,
            montoComision,
            estado: 'Pendiente'
        };
        lista.push(registro);
        StorageService.set('comisionesAbono', lista);
        return registro;
    } catch (e) {
        // Nunca debe estorbar el cobro del abono: el dinero ya entró a caja.
        console.error('No se pudo registrar la comisión por abono:', e);
        return null;
    }
};

// Abono eliminado en Auditoría: si su comisión sigue pendiente se anula; si ya
// se había pagado se conserva y se marca para revisión (no se reescribe historia).
window.anularComisionAbono = function (folioCXC, idOperacion, motivo) {
    try {
        if (!folioCXC || !idOperacion) return 0;
        const lista = _comAbonoLista();
        let n = 0;
        const hoy = _comAbonoFechaISO('');
        const nueva = lista.map(c => {
            if (c.estado === 'Anulada' || c.abonoAnulado) return c;
            if (String(c.folioCXC) !== String(folioCXC) || String(c.idOperacion) !== String(idOperacion)) return c;
            n++;
            if (c.estado === 'Pagada') {
                return { ...c, abonoAnulado: true, notaRevision: `El abono se eliminó después de pagar esta comisión. ${motivo || ''}`.trim() };
            }
            return { ...c, estado: 'Anulada', fechaAnulacion: hoy, motivoAnulacion: motivo || 'Abono eliminado' };
        });
        if (n > 0) {
            StorageService.set('comisionesAbono', nueva);
            if (window.AuditService?.log) {
                window.AuditService.log({
                    accion: 'COMISION_ABONO_ANULADA', modulo: 'Vendedores', entidad: 'comisionesAbono',
                    entidadId: folioCXC, detalle: `Comisión por abono anulada/revisar (folio ${folioCXC}). ${motivo || ''}`.trim(),
                    severidad: 'riesgo', datos: { folioCXC, idOperacion, motivo }
                });
            }
        }
        return n;
    } catch (e) {
        console.error('No se pudo anular la comisión por abono:', e);
        return 0;
    }
};

// Venta cancelada: las comisiones de esa venta (comisionesRegistradas por folio y
// comisionesAbono por folioCXC) que sigan pendientes se ANULAN; las que ya se
// pagaron se conservan y se marcan para revisión (no se reescribe historia).
// Devuelve de inmediato los conteos; la escritura va registro por registro con
// actualizarAtomo (1 escritura por comisión afectada, sin pisar otros cambios).
window.anularComisionesDeVenta = function (folio, motivo) {
    const res = { anuladas: 0, montoAnulado: 0, yaPagadas: 0, montoPagado: 0 };
    try {
        if (folio === undefined || folio === null || folio === '') return res;
        const hoy = window.localISO ? window.localISO(new Date()) : new Date().toISOString();
        const texto = String(motivo || '').trim();
        const grupos = [
            { tabla: 'comisionesRegistradas', lista: StorageService.get('comisionesRegistradas', []), esDeLaVenta: c => String(c.folio) === String(folio) },
            { tabla: 'comisionesAbono', lista: _comAbonoLista(), esDeLaVenta: c => String(c.folioCXC) === String(folio) }
        ];
        const pendientes = [];
        grupos.forEach(g => {
            (Array.isArray(g.lista) ? g.lista : []).forEach(c => {
                if (!c || !g.esDeLaVenta(c) || c.estado === 'Anulada' || c.ventaCancelada) return;
                if (c.id === undefined || c.id === null) return;
                const monto = Number(c.montoComision) || 0;
                if (c.estado === 'Pagada') {
                    res.yaPagadas++; res.montoPagado += monto;
                    pendientes.push({ tabla: g.tabla, id: c.id, cambios: { ventaCancelada: true, notaRevision: `La venta se canceló después de pagar esta comisión. ${texto}`.trim() } });
                } else {
                    res.anuladas++; res.montoAnulado += monto;
                    pendientes.push({ tabla: g.tabla, id: c.id, cambios: { estado: 'Anulada', fechaAnulacion: hoy, motivoAnulacion: `Venta cancelada. ${texto}`.trim() } });
                }
            });
        });
        if (!pendientes.length) return res;
        (async () => {
            for (const u of pendientes) {
                try { await StorageService.actualizarAtomo(u.tabla, u.id, u.cambios); }
                catch (e) { console.error('No se pudo actualizar la comisión', u.tabla, u.id, e); }
            }
        })();
        if (window.AuditService?.log) {
            window.AuditService.log({
                accion: 'COMISIONES_VENTA_CANCELADA', modulo: 'Vendedores', entidad: 'comisiones',
                entidadId: folio, detalle: `Venta ${folio} cancelada: ${res.anuladas} comisión(es) anulada(s), ${res.yaPagadas} ya pagada(s) marcada(s) para revisión. ${texto}`.trim(),
                monto: res.montoAnulado + res.montoPagado, severidad: 'riesgo', datos: { folio, ...res }
            });
        }
    } catch (e) {
        console.error('No se pudieron anular las comisiones de la venta:', e);
    }
    return res;
};

// Abono corregido (monto/fecha): si la comisión sigue pendiente se recalcula con
// el MISMO % con que se generó; si ya se pagó, se deja y se marca para revisión.
window.ajustarComisionAbono = function (folioCXC, idOperacion, nuevoMonto, nuevaFechaIso) {
    try {
        if (!folioCXC || !idOperacion) return 0;
        const monto = Number(nuevoMonto) || 0;
        if (monto <= 0) return 0;
        const lista = _comAbonoLista();
        let n = 0;
        const nueva = lista.map(c => {
            if (c.estado === 'Anulada' || c.abonoAnulado) return c;
            if (String(c.folioCXC) !== String(folioCXC) || String(c.idOperacion) !== String(idOperacion)) return c;
            const nuevaComision = Math.round(monto * Number(c.porcentaje || 0)) / 100;
            if (Math.abs(monto - c.montoAbono) < 0.005 && Math.abs(nuevaComision - c.montoComision) < 0.005) return c;
            n++;
            if (c.estado === 'Pagada') {
                return { ...c, notaRevision: `El abono se corrigió de ${dinero(c.montoAbono)} a ${dinero(monto)} después de pagar la comisión (diferencia en comisión: ${dinero(nuevaComision - c.montoComision)}).` };
            }
            return { ...c, montoAbono: monto, montoComision: nuevaComision, fecha: nuevaFechaIso ? _comAbonoFechaISO(nuevaFechaIso) : c.fecha };
        });
        if (n > 0) {
            StorageService.set('comisionesAbono', nueva);
            if (window.AuditService?.log) {
                window.AuditService.log({
                    accion: 'COMISION_ABONO_AJUSTADA', modulo: 'Vendedores', entidad: 'comisionesAbono',
                    entidadId: folioCXC, detalle: `Comisión por abono recalculada por corrección del abono (folio ${folioCXC}).`,
                    severidad: 'info', datos: { folioCXC, idOperacion, nuevoMonto: monto }
                });
            }
        }
        return n;
    } catch (e) {
        console.error('No se pudo ajustar la comisión por abono:', e);
        return 0;
    }
};

function calcularLiquidacionComisionAbono(vendedorId, hastaISO) {
    const pendientes = _comAbonoLista().filter(c =>
        String(c.vendedorId) === String(vendedorId) &&
        c.estado === 'Pendiente' && !c.abonoAnulado &&
        (!hastaISO || String(c.fecha).slice(0, 10) <= hastaISO));
    const total = pendientes.reduce((s, c) => s + (Number(c.montoComision) || 0), 0);
    return { pendientes, total: Math.round(total * 100) / 100, n: pendientes.length };
}

function _comAbonoSetFiltro(campo, valor) {
    const st = window._comisionesVendedoresState;
    st.abonoFiltros = { ...(st.abonoFiltros || {}), [campo]: valor };
    renderComisionesAbono();
}

function renderComisionesAbono() {
    const cont = document.getElementById('comisionesAbonoArea');
    if (!cont) return;
    const st = window._comisionesVendedoresState;
    const f = st.abonoFiltros || {};
    const fEstado = f.estado || 'Pendiente';
    const fVend = f.vendedor || '';
    const corte = f.corte || '';
    const vendedores = StorageService.get('vendedores', []);
    const lista = _comAbonoLista();

    const pendTotal = lista.filter(c => c.estado === 'Pendiente' && !c.abonoAnulado).reduce((s, c) => s + (Number(c.montoComision) || 0), 0);
    const pagadoTotal = lista.filter(c => c.estado === 'Pagada').reduce((s, c) => s + (Number(c.montoComision) || 0), 0);
    const porRevisar = lista.filter(c => c.notaRevision).length;

    const filas = vendedores.map(v => {
        const liq = calcularLiquidacionComisionAbono(v.id, corte || null);
        const pct = _comAbonoPct(v);
        if (pct <= 0 && liq.n === 0) return '';
        return `<tr>
          <td style="padding:10px;">${_vendEsc(v.nombre)}</td>
          <td style="padding:10px;text-align:center;">${pct > 0 ? pct + '%' : '<span style="color:#9ca3af;">sin %</span>'}</td>
          <td style="padding:10px;text-align:center;">${liq.n}</td>
          <td style="padding:10px;text-align:right;font-weight:bold;color:${liq.total > 0 ? '#7c3aed' : '#16a34a'};">${dinero(liq.total)}</td>
          <td style="padding:10px;text-align:center;">
            ${liq.total > 0 ? `<button onclick="abrirModalLiquidacionComisionAbono(${v.id}, '${_vendEsc(corte)}')" style="padding:6px 12px;background:#7c3aed;color:white;border:none;border-radius:4px;cursor:pointer;font-size:13px;">🧮 Liquidar</button>` : '<span style="color:#9ca3af;font-size:12px;">al día</span>'}
          </td>
        </tr>`;
    }).filter(Boolean).join('');

    const hay = vendedores.some(v => _comAbonoPct(v) > 0);

    const historial = lista
        .filter(c => (fEstado === 'todas' || (fEstado === 'Revisar' ? !!c.notaRevision : c.estado === fEstado)) &&
                     (!fVend || String(c.vendedorId) === String(fVend)))
        .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)))
        .slice(0, 200);
    const colorEstado = { Pendiente: '#d97706', Pagada: '#16a34a', Anulada: '#9ca3af' };
    const filasHist = historial.map(c => `<tr style="border-bottom:1px solid #f3f4f6;">
        <td style="padding:8px;">${_comAbonoFechaCorta(c.fecha)}</td>
        <td style="padding:8px;">${_vendEsc(c.vendedorNombre)}</td>
        <td style="padding:8px;">${_vendEsc(c.folioCXC)}<br><small style="color:#6b7280;">${_vendEsc(c.clienteNombre)}</small></td>
        <td style="padding:8px;text-align:right;">${dinero(c.montoAbono)}</td>
        <td style="padding:8px;text-align:center;">${Number(c.porcentaje)}%</td>
        <td style="padding:8px;text-align:right;font-weight:bold;">${dinero(c.montoComision)}</td>
        <td style="padding:8px;text-align:center;color:${colorEstado[c.estado] || '#374151'};font-weight:bold;">${_vendEsc(c.estado)}${c.fechaPago ? `<br><small style="font-weight:normal;">${_comAbonoFechaCorta(c.fechaPago)}</small>` : ''}${c.notaRevision ? `<br><small title="${_vendEsc(c.notaRevision)}" style="color:#dc2626;cursor:help;">⚠ revisar</small>` : ''}</td>
      </tr>`).join('');

    cont.innerHTML = `
      <p style="margin:0 0 12px;font-size:12px;color:#6b7280;">Comisión que se genera por cada <strong>abono de crédito</strong> cobrado en las cuentas de cada vendedor. Se maneja <strong>aparte</strong> de la comisión de venta: tiene su propio saldo, su propia liquidación y no se compensa con anticipos. El % se define por vendedor (✏️ Editar vendedor).</p>
      ${hay ? '' : '<div style="background:#fffbeb;border:1px solid #fde68a;color:#92400e;padding:10px 14px;border-radius:8px;margin-bottom:14px;font-size:13px;">Ningún vendedor tiene % por abono. Entra a <strong>✏️ Editar</strong> en la tabla de vendedores y captura el <strong>% Comisión por ABONO</strong>: desde ese momento cada abono nuevo genera su comisión.</div>'}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:16px;">
        <div style="background:#f5f3ff;padding:14px;border-radius:10px;text-align:center;"><small style="color:#5b21b6;">POR PAGAR (ABONOS)</small><br><strong style="font-size:22px;color:#5b21b6;">${dinero(pendTotal)}</strong></div>
        <div style="background:#f0fdf4;padding:14px;border-radius:10px;text-align:center;"><small style="color:#16a34a;">PAGADO (ABONOS)</small><br><strong style="font-size:22px;color:#16a34a;">${dinero(pagadoTotal)}</strong></div>
        ${porRevisar ? `<div style="background:#fef2f2;padding:14px;border-radius:10px;text-align:center;"><small style="color:#dc2626;">POR REVISAR</small><br><strong style="font-size:22px;color:#dc2626;">${porRevisar}</strong></div>` : ''}
      </div>
      <div style="display:flex;gap:10px;align-items:flex-end;margin-bottom:12px;flex-wrap:wrap;">
        <div>
          <label style="font-size:12px;font-weight:bold;color:#374151;">CORTE HASTA (opcional)</label><br>
          <input type="date" value="${_vendEsc(corte)}" onchange="_comAbonoSetFiltro('corte', this.value)" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
        </div>
      </div>
      <div style="overflow-x:auto;margin-bottom:22px;">
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <thead><tr style="background:#f3f4f6;">
            <th style="padding:10px;text-align:left;">Vendedor</th>
            <th style="padding:10px;text-align:center;">% por abono</th>
            <th style="padding:10px;text-align:center;">Abonos sin pagar</th>
            <th style="padding:10px;text-align:right;">Comisión por pagar</th>
            <th style="padding:10px;text-align:center;">Acción</th>
          </tr></thead>
          <tbody>${filas || '<tr><td colspan="5" style="padding:16px;text-align:center;color:#9ca3af;">Sin comisiones por abono pendientes.</td></tr>'}</tbody>
        </table>
      </div>
      <h4 style="margin:0 0 10px;color:#0f172a;">Detalle por abono</h4>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
        <select onchange="_comAbonoSetFiltro('estado', this.value)" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;">
          ${[['Pendiente', 'Pendientes'], ['Pagada', 'Pagadas'], ['Anulada', 'Anuladas'], ['Revisar', 'Por revisar'], ['todas', 'Todas']].map(([val, et]) => `<option value="${val}" ${fEstado === val ? 'selected' : ''}>${et}</option>`).join('')}
        </select>
        <select onchange="_comAbonoSetFiltro('vendedor', this.value)" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;">
          <option value="">Todos los vendedores</option>
          ${vendedores.map(v => `<option value="${v.id}" ${String(fVend) === String(v.id) ? 'selected' : ''}>${_vendEsc(v.nombre)}</option>`).join('')}
        </select>
      </div>
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead><tr style="background:#f3f4f6;">
            <th style="padding:8px;text-align:left;">Fecha</th>
            <th style="padding:8px;text-align:left;">Vendedor</th>
            <th style="padding:8px;text-align:left;">Cuenta / Cliente</th>
            <th style="padding:8px;text-align:right;">Abono</th>
            <th style="padding:8px;text-align:center;">%</th>
            <th style="padding:8px;text-align:right;">Comisión</th>
            <th style="padding:8px;text-align:center;">Estado</th>
          </tr></thead>
          <tbody>${filasHist || '<tr><td colspan="7" style="padding:16px;text-align:center;color:#9ca3af;">No hay registros con este filtro.</td></tr>'}</tbody>
        </table>
      </div>
      ${historial.length === 200 ? '<p style="font-size:12px;color:#9ca3af;margin:8px 0 0;">Se muestran los 200 más recientes.</p>' : ''}`;
}

function abrirModalLiquidacionComisionAbono(vendedorId, hastaISO) {
    const v = StorageService.get('vendedores', []).find(x => String(x.id) === String(vendedorId));
    if (!v) return alert('Vendedor no encontrado.');
    const liq = calcularLiquidacionComisionAbono(vendedorId, hastaISO || null);
    if (liq.total <= 0) return alert('⚠️ No hay comisiones por abono pendientes para este vendedor.');
    const html = `
    <div data-modal="liquidacion-comision-abono" style="position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:8000;display:flex;justify-content:center;align-items:center;padding:20px;">
      <div style="background:white;padding:30px;border-radius:12px;width:100%;max-width:440px;">
        <h2 style="margin-top:0;color:#7c3aed;">🧮 Liquidar comisión por abono</h2>
        <p style="color:#4b5563;margin-bottom:16px;">Vendedor: <strong>${_vendEsc(v.nombre)}</strong>${hastaISO ? `<br><span style="font-size:12px;color:#9ca3af;">Abonos hasta ${_comAbonoFechaCorta(hastaISO)}</span>` : ''}</p>
        <div style="background:#f9fafb;border-radius:8px;padding:14px;margin-bottom:16px;font-size:14px;">
          <div style="display:flex;justify-content:space-between;padding:4px 0;"><span>Abonos sin pagar</span><strong>${liq.n}</strong></div>
          <div style="display:flex;justify-content:space-between;padding:8px 0 0;border-top:1px solid #e5e7eb;margin-top:6px;"><span style="font-weight:bold;">Comisión por pagar</span><strong style="color:#7c3aed;font-size:17px;">${dinero(liq.total)}</strong></div>
        </div>
        <div style="margin-bottom:14px;">
          <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">MONTO A DESEMBOLSAR</label>
          <input type="number" id="liqComAbonoMonto" min="0" step="0.01" value="${liq.total.toFixed(2)}" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;">
          <p style="margin:4px 0 0;font-size:11px;color:#9ca3af;">Se marcan como pagados todos los abonos de la lista. Puedes ajustar el monto si acordaste pagar otra cantidad.</p>
        </div>
        <div style="margin-bottom:20px;">
          <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">¿DE QUÉ CAJA/CUENTA SALE?</label>
          ${window._buildSelectorCuentas('liqComAbonoCuenta', false)}
        </div>
        <div style="display:flex;gap:10px;">
          <button onclick="ejecutarLiquidacionComisionAbono(${v.id}, '${_vendEsc(hastaISO || '')}')" style="flex:1;padding:12px;background:#7c3aed;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✅ Confirmar pago</button>
          <button onclick="document.querySelector('[data-modal=&quot;liquidacion-comision-abono&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;">Cancelar</button>
        </div>
      </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

function ejecutarLiquidacionComisionAbono(vendedorId, hastaISO) {
    const v = StorageService.get('vendedores', []).find(x => String(x.id) === String(vendedorId));
    if (!v) return alert('Vendedor no encontrado.');
    const hasta = hastaISO && hastaISO !== 'null' ? hastaISO : null;
    const liq = calcularLiquidacionComisionAbono(vendedorId, hasta);
    if (liq.total <= 0) return alert('⚠️ No hay nada que liquidar.');

    const monto = Math.max(0, Number(document.getElementById('liqComAbonoMonto')?.value) || 0);
    const sel = document.getElementById('liqComAbonoCuenta');
    if (monto > 0) {
        if (!sel) return alert('No se pudo leer la cuenta seleccionada.');
        if (typeof window._egresarCuenta !== 'function') return alert('No se pudo registrar el pago: el módulo de caja no está disponible. Nada se aplicó.');
        const cuentaId = sel.value;
        const etiqueta = sel.options[sel.selectedIndex]?.text || cuentaId;
        // El egreso de caja se confirma ANTES de marcar nada como pagado.
        const ok = window._egresarCuenta({
            monto, cuentaId, etiqueta,
            concepto: `Comisión por abonos - ${v.nombre}`,
            referencia: `LIQ-COMISION-ABONO-${v.id}-${Date.now()}`
        });
        if (!ok) return alert(`No se pudo registrar el egreso de caja para "${etiqueta || cuentaId}". La liquidación NO se aplicó.`);
    }

    const ids = new Set(liq.pendientes.map(c => c.id));
    const hoy = _comAbonoFechaISO('');
    const nueva = _comAbonoLista().map(c => ids.has(c.id) ? { ...c, estado: 'Pagada', fechaPago: hoy } : c);
    StorageService.set('comisionesAbono', nueva);

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'COMISIONES_ABONO_LIQUIDADAS', modulo: 'Vendedores', entidad: 'comisionesAbono',
            entidadId: vendedorId, detalle: `Liquidación de comisión por abonos - ${v.nombre}`,
            monto, severidad: 'info',
            datos: { abonos: liq.n, comisionPorPagar: liq.total, montoPagado: monto, hasta }
        });
    }
    document.querySelector('[data-modal="liquidacion-comision-abono"]')?.remove();
    alert(`✅ Comisión por abonos liquidada para ${v.nombre}.\n\nAbonos: ${liq.n}\nComisión: ${dinero(liq.total)}\nDesembolsado: ${dinero(monto)}`);
    renderGestionVendedores();
    window._comisionesVendedoresState.tabActiva = 'abonos';
    _renderTabComisionActiva();
}

// ============================================================================
// 🏁 BONO POR CUENTA SALDADA (pestaña "Bono saldadas")
//
// La comisión TOTAL de una venta a crédito es el X% (15 de entrada, configurable)
// de su UTILIDAD (total de la venta con interés − costo de la mercancía),
// redondeada al siguiente $10 como el resto de comisiones. Al vender se paga la
// comisión de siempre (registrarComisionVenta) y lo que falta para llegar a ese
// total es el BONO, que se paga cuando la cuenta se salda:
//     bono = máx(0, redondeo↑10(X% × utilidad) − comisión de venta ya registrada)
//
// Ciclo de cada bono (tabla propia bonosCuentaSaldada, un registro por cuenta,
// id fijo BONO-<folio>, así una cuenta jamás se bonifica dos veces):
//   Reservada → al vender a crédito con vendedor se crea la RESERVA (pasivo, se
//               devenga con la fecha de la venta). Sigue al plan si este cambia.
//   Pendiente → la cuenta se saldó: la utilidad se toma sobre lo realmente
//               cobrado (si se liquidó con descuento/cupón, el bono baja).
//   Pagada    → lo liquidas tú, eligiendo cuáles cuentas: egreso de caja
//               confirmado ANTES de marcar nada y AuditService.
//   Anulada   → venta cancelada, cuenta incobrable o sin bono que pagar.
// - El % queda fijo en cada reserva; cambiarlo solo aplica a ventas nuevas.
// - Ventas ANTERIORES: cualquier cuenta saldada que tenga comisión de venta
//   registrada y aún no tenga bono aparece en el rango de fechas ("sin reserva
//   previa") y puedes elegir si la bonificas, con el % vigente.
// - Un bono pagado cuya cuenta cambia después no se reescribe: "⚠ revisar".
// ============================================================================
const BONO_SALDADA_PCT_DEFECTO = 15;

// 📦 Cuentas MIG (historial migrado de otro sistema): no tienen costo capturado ni comisión
// de venta registrada, así que NO se les puede calcular utilidad. Su bono es aparte:
// MIG_PCT % de la venta (precio de contado), con tope de MIG_TOPE pesos por cuenta, y se
// ofrece cuando la cuenta está saldada. Las demás cuentas siguen con la regla de utilidad.
const BONO_MIG_PREFIJO = 'MIG-';
const BONO_MIG_PCT = 2;
const BONO_MIG_TOPE = 100;

function _bonoEsMig(c) {
    return !!c && String(c.folio || '').toUpperCase().startsWith(BONO_MIG_PREFIJO);
}

function _bonoMigCalcular(c) {
    const venta = Number(c.totalContadoOriginal) || _bonoTotalVenta(c) || 0;
    const exacto = Math.round(venta * BONO_MIG_PCT) / 100;
    return { venta, topeAplicado: exacto > BONO_MIG_TOPE, monto: _bonoRound2(Math.min(exacto, BONO_MIG_TOPE)) };
}

function _bonoConfig() {
    const c = StorageService.get('configBonoCuentaSaldada', null);
    const n = (c && c.porcentajeUtilidad != null) ? Number(c.porcentajeUtilidad) : NaN;
    return {
        porcentaje: Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : BONO_SALDADA_PCT_DEFECTO,
        vendedorMigId: (c && c.vendedorMigId != null && c.vendedorMigId !== '') ? c.vendedorMigId : null
    };
}

// Vendedor al que se le atribuyen las cuentas MIG que no tienen vendedor (sin escribir en cada cuenta):
// el elegido en "Vendedor de las MIG"; si no hay uno elegido y solo existe UN vendedor activo, ese.
function _bonoVendedorMigId() {
    const activos = StorageService.get('vendedores', []).filter(v => v.activo !== false);
    const elegido = _bonoConfig().vendedorMigId;
    if (elegido != null && activos.some(v => String(v.id) === String(elegido))) return elegido;
    return activos.length === 1 ? activos[0].id : null;
}

function _bonoGuardarPct(valor) {
    const n = parseFloat(valor);
    const pct = Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : BONO_SALDADA_PCT_DEFECTO;
    StorageService.set('configBonoCuentaSaldada', { ...(StorageService.get('configBonoCuentaSaldada', null) || {}), porcentajeUtilidad: pct });
    renderBonoCuentaSaldada();
}

function _bonoLista() {
    const l = StorageService.get('bonosCuentaSaldada', []);
    return Array.isArray(l) ? l : [];
}

function _bonoFiltros() {
    const st = window._comisionesVendedoresState;
    if (!st.bonoFiltros) {
        const hoy = _comAbonoFechaISO('');
        // Sin fecha inicial: un bono pendiente de pagar no debe desaparecer de la vista al cambiar el mes.
        // El filtro "Saldadas desde" sigue disponible para acotar.
        st.bonoFiltros = { desde: '', hasta: hoy, vendedor: '' };
    }
    return st.bonoFiltros;
}

function _bonoSetFiltro(campo, valor) {
    _bonoFiltros()[campo] = valor;
    renderBonoCuentaSaldada();
}

function _bonoRound2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function _bonoFechaDe(valor) {
    if (valor == null || valor === '') return '';
    const t = String(valor);
    if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
    let d = null;
    if (typeof valor === 'number') d = new Date(valor);
    else if (typeof window.parseFechaMXOrNull === 'function') d = window.parseFechaMXOrNull(valor);
    if (d && !isNaN(d.getTime())) return (window.localISO ? window.localISO(d) : d.toISOString()).slice(0, 10);
    return '';
}

function _bonoAbonoVigente(a) {
    return a && !a.cancelado && !a.canceladoPorVenta && !a.canceladoPorApartado && !a.eliminadoAuditoria;
}

// Fecha en que se saldó la cuenta = fecha de su último abono vigente.
function _bonoFechaSaldada(cuenta) {
    let mejor = '';
    (cuenta.abonos || []).filter(_bonoAbonoVigente).forEach(a => {
        const iso = _bonoFechaDe(a.fechaAbonoIso || a.fecha);
        if (iso && iso > mejor) mejor = iso;
    });
    return mejor;
}

function _bonoCuentaCancelada(c) {
    const _e = String(c?.estado || c?.estatus || '').toLowerCase();
    return _e.includes('cancel') || _e === 'fusionada' || c?.incobrable === true;
}

function _bonoCuentasMapa() {
    const m = {};
    StorageService.get('cuentasPorCobrar', []).forEach(c => { if (c && c.folio != null) m[String(c.folio)] = c; });
    return m;
}

// Dinero aplicado a los pagarés de cada cuenta (capital + interés, sin moratorios).
// Misma lectura que _cxcTotalPagadoPolitica (cxc.js): los pagarés pagan aunque
// cuenta.abonos quede incompleto.
function _bonoPagadoPagaresMap() {
    const m = {};
    StorageService.get('pagaresSistema', []).forEach(p => {
        const estado = String(p.estado || '').toLowerCase();
        let v = 0;
        if (estado === 'pagado') v = Number(p.montoAbonado || p.monto || 0);
        else if (estado === 'parcial') v = Number(p.montoAbonado || 0);
        if (v > 0) m[String(p.folio)] = (m[String(p.folio)] || 0) + v;
    });
    return m;
}

// Comisión de venta ya registrada por folio (Pendiente o Pagada) y su costo si se guardó.
function _bonoComisionesMapa() {
    const m = {};
    StorageService.get('comisionesRegistradas', []).forEach(c => {
        if (!c || c.folio == null) return;
        const k = String(c.folio);
        const x = m[k] || (m[k] = { monto: 0, costo: 0 });
        x.monto += Number(c.montoComision) || 0;
        if (!(x.costo > 0) && Number(c.costoMercancia) > 0) x.costo = Number(c.costoMercancia);
    });
    return m;
}

function _bonoProductosCatalogo() {
    const p = StorageService.get('productos', []);
    return Array.isArray(p) ? p : [];
}

function _bonoCtx() {
    return {
        mapa: _bonoCuentasMapa(), pag: _bonoPagadoPagaresMap(), com: _bonoComisionesMapa(),
        productos: _bonoProductosCatalogo(), pct: _bonoConfig().porcentaje
    };
}

// Total de la venta con interés = enganche + total del plan (igual que ventasRegistradas.total).
function _bonoTotalVenta(c) {
    const t = Number(c.engancheRecibido || c.enganche || 0) + Number(c.plan?.total || c.saldoOriginal || 0);
    // MIG: el plan migrado trae totalTeorico (no total); sin esto la venta salía en $0.
    if (t <= 0 && _bonoEsMig(c)) return Number(c.totalContadoOriginal) || 0;
    return t;
}

// Dinero realmente cobrado de la cuenta: enganche + lo pagado al plan (el mayor entre
// pagarés y abonos, sin moratorios realmente cobrados; los CONDONADOS no son dinero).
function _bonoCobradoReal(c, pagMap) {
    const enganche = Number(c.engancheRecibido || c.enganche || 0);
    const abonado = (c.abonos || []).filter(_bonoAbonoVigente)
        .reduce((s, a) => s + (Number(a.monto || a.montoAbonado || 0)), 0);
    const moratorios = (c.cargosMoratorios || [])
        .filter(m => !m.cancelado && !m.anulado && String(m.tipo || 'cargo') !== 'exencion' && !/condonad/i.test(String(m.nota || '')))
        .reduce((s, m) => s + Number(m.montoAbonado || 0), 0);
    const desdeAbonos = Math.max(0, abonado - moratorios);
    const desdePagares = (pagMap || {})[String(c.folio)] || 0;
    return { enganche, plan: Math.max(desdePagares, desdeAbonos) };
}

// Comisión total = pct% de la utilidad redondeada al siguiente 10; bono = lo que falta
// sobre lo ya pagado.
function _bonoCalcular(pct, utilidad, comisionPagada) {
    const exacto = Math.round(Math.max(0, Number(utilidad) || 0) * (Number(pct) || 0)) / 100;
    const totalComision = _redondearComisionSiguienteDiez(Math.round(exacto * 1e6) / 1e6);
    return { totalComision, bono: _bonoRound2(Math.max(0, totalComision - (Number(comisionPagada) || 0))) };
}

function _bonoCalcularCuenta(c, b, ctx, pct) {
    const folio = String(c.folio);
    const cm = ctx.com[folio];
    const costoReg = Number(b && b.costoMercancia) || 0;
    const costo = costoReg > 0 ? costoReg
        : (cm && cm.costo > 0 ? cm.costo : calcularCostoMercanciaVenta(c.articulos, ctx.productos));
    const totalVenta = _bonoTotalVenta(c);
    const utilPactada = Math.max(0, totalVenta - costo);
    const cob = _bonoCobradoReal(c, ctx.pag);
    const cobrado = cob.enganche + cob.plan;
    const utilReal = Math.max(0, Math.min(utilPactada, cobrado - costo));
    const comisionPagada = cm ? cm.monto : (Number(b && b.comisionVenta) || 0);
    const real = _bonoCalcular(pct, utilReal, comisionPagada);
    const reserva = _bonoCalcular(pct, utilPactada, comisionPagada);
    return {
        costo, totalVenta, utilPactada, utilReal, cobrado: _bonoRound2(cobrado), comisionPagada,
        totalComisionReal: real.totalComision, bonoReal: real.bono,
        totalComisionReserva: reserva.totalComision, bonoReserva: reserva.bono
    };
}

// Estado "vivo" de un bono según la cuenta de hoy (no escribe nada).
function _bonoVista(b, ctx) {
    if (b.estado === 'Anulada') return { ...b, estadoVivo: 'Anulada', montoVivo: 0 };
    const nuevo = b.esquema === 'utilidad';
    const esMigPct = b.esquema === 'mig_pct_tope';
    const pct = nuevo ? (Number(b.porcentaje) || 0) : ctx.pct;
    const c = ctx.mapa[String(b.folioCXC)];
    if (b.estado === 'Pagada') {
        const monto = Number(b.montoBono) || 0;
        let nota = b.notaRevision || '';
        if (c && (nuevo || esMigPct) && !nota) {
            if (_bonoCuentaCancelada(c)) nota = 'La cuenta se canceló o quedó incobrable después de pagar este bono.';
            else if (c.estado !== 'Saldado') nota = 'La cuenta ya no está saldada (se eliminó o corrigió un abono) después de pagar este bono.';
            else if (nuevo) {
                const k = _bonoCalcularCuenta(c, b, ctx, pct);
                if (k.costo > 0 && Math.abs(k.bonoReal - monto) > 0.01) nota = `Lo cobrado o la comisión cambiaron después de pagar: el bono ahora sería ${dinero(k.bonoReal)} (se pagó ${dinero(monto)}).`;
            }
        }
        return { ...b, estadoVivo: 'Pagada', montoVivo: monto, notaVivo: nota };
    }
    if (!c) return { ...b, estadoVivo: b.estado, montoVivo: Number(b.montoBono ?? b.montoReserva) || 0 };
    if (_bonoCuentaCancelada(c)) return { ...b, estadoVivo: 'Anulada', montoVivo: 0, motivoVivo: 'La venta se canceló o la cuenta quedó incobrable.' };
    const k = _bonoCalcularCuenta(c, b, ctx, pct);
    if (k.costo <= 0) return { ...b, estadoVivo: 'SinCosto', montoVivo: 0 };
    const comunes = { porcentaje: pct, totalVentaVivo: k.totalVenta, costoVivo: k.costo, comisionPagadaVivo: k.comisionPagada };
    if (c.estado === 'Saldado') {
        const fecha = _bonoFechaSaldada(c);
        if (k.bonoReal <= 0.005 || !fecha) return { ...b, estadoVivo: 'Anulada', montoVivo: 0, motivoVivo: 'Cuenta saldada sin bono: la comisión ya pagada cubre el % de la utilidad cobrada.' };
        return { ...b, ...comunes, estadoVivo: 'Pendiente', montoVivo: k.bonoReal, utilidadVivo: k.utilReal, cobradoVivo: k.cobrado, totalComisionVivo: k.totalComisionReal, fechaSaldadaVivo: fecha };
    }
    return { ...b, ...comunes, estadoVivo: 'Reservada', montoVivo: k.bonoReserva, utilidadVivo: k.utilPactada, totalComisionVivo: k.totalComisionReserva };
}

function _bonoVistaLista() {
    const ctx = _bonoCtx();
    return _bonoLista().map(b => _bonoVista(b, ctx));
}

// Lleva la tabla al estado vivo: Reservada → Pendiente al saldarse, montos al día,
// registros del esquema anterior (sobre intereses) migrados, y Anulada cuando
// corresponde. Solo escribe si algo cambió. Los bonos Pagados no se tocan.
function sincronizarBonosCuentaSaldada() {
    try {
        const lista = _bonoLista();
        if (!lista.length) return 0;
        const ctx = _bonoCtx();
        const hoy = _comAbonoFechaISO('');
        let n = 0, anuladas = 0;
        const dif = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) >= 0.005;
        const nueva = lista.map(b => {
            if (b.estado === 'Pagada' || b.estado === 'Anulada') return b;
            const x = _bonoVista(b, ctx);
            if (x.estadoVivo === 'Reservada') {
                if (b.estado === 'Reservada' && b.esquema === 'utilidad' && !dif(b.montoReserva, x.montoVivo) && !dif(b.costoMercancia, x.costoVivo) && !dif(b.comisionVenta, x.comisionPagadaVivo)) return b;
                n++;
                return { ...b, esquema: 'utilidad', estado: 'Reservada', porcentaje: x.porcentaje, totalVenta: x.totalVentaVivo, costoMercancia: x.costoVivo, utilidad: x.utilidadVivo, comisionVenta: x.comisionPagadaVivo, montoReserva: x.montoVivo, montoBono: x.montoVivo, fechaSaldada: '' };
            }
            if (x.estadoVivo === 'Pendiente') {
                if (b.estado === 'Pendiente' && b.esquema === 'utilidad' && !dif(b.montoBono, x.montoVivo) && b.fechaSaldada === x.fechaSaldadaVivo) return b;
                n++;
                return { ...b, esquema: 'utilidad', estado: 'Pendiente', porcentaje: x.porcentaje, fechaSaldada: x.fechaSaldadaVivo, totalVenta: x.totalVentaVivo, costoMercancia: x.costoVivo, utilidad: x.utilidadVivo, cobrado: x.cobradoVivo, comisionVenta: x.comisionPagadaVivo, totalComision: x.totalComisionVivo, montoBono: x.montoVivo };
            }
            if (x.estadoVivo === 'Anulada') {
                n++; anuladas++;
                return { ...b, estado: 'Anulada', fechaAnulacion: hoy, motivoAnulacion: x.motivoVivo || 'Cuenta no vigente' };
            }
            return b;
        });
        if (n > 0) {
            StorageService.set('bonosCuentaSaldada', nueva);
            if (anuladas > 0 && window.AuditService?.log) {
                window.AuditService.log({
                    accion: 'BONOS_CUENTA_SALDADA_ANULADOS', modulo: 'Vendedores', entidad: 'bonosCuentaSaldada',
                    entidadId: 'sync', detalle: `${anuladas} reserva(s)/bono(s) de cuenta saldada anulados por cancelación, incobrable o sin bono.`,
                    severidad: 'info', datos: { anuladas }
                });
            }
        }
        return n;
    } catch (e) {
        console.error('No se pudieron sincronizar los bonos por cuenta saldada:', e);
        return 0;
    }
}

// Arma (sin guardar) la reserva de una cuenta a crédito.
function _bonoConstruirReserva(cuenta, extra, aux) {
    if (!cuenta || cuenta.folio == null || cuenta.vendedorId == null || cuenta.vendedorId === '') return null;
    if (_bonoEsMig(cuenta)) return null; // las MIG usan su propia regla (2% con tope), sin reserva
    const v = aux.vendedores.find(x => String(x.id) === String(cuenta.vendedorId));
    if (!v || !(aux.pct > 0)) return null;
    const total = _bonoTotalVenta(cuenta);
    if (total <= 0) return null;
    const cm = aux.com[String(cuenta.folio)];
    const costo = cm && cm.costo > 0 ? cm.costo : calcularCostoMercanciaVenta(cuenta.articulos, aux.productos);
    if (costo <= 0) return null; // sin costo no se puede calcular la utilidad
    const comisionVenta = cm ? cm.monto
        : _calcularComisionVentaDetalle(v, { totalContado: total, totalVenta: total, articulos: cuenta.articulos, listaProductos: aux.productos }, 'credito').montoComision;
    const utilidad = Math.max(0, total - costo);
    const k = _bonoCalcular(aux.pct, utilidad, comisionVenta);
    const o = extra || {};
    return {
        id: `BONO-${cuenta.folio}`, tipo: 'cuentaSaldada', esquema: 'utilidad', folioCXC: cuenta.folio,
        vendedorId: v.id, vendedorNombre: v.nombre,
        clienteNombre: cuenta.nombre || cuenta.clienteNombre || '',
        articulos: (cuenta.articulos || []).map(a => ({ nombre: a.nombre, cantidad: a.cantidad })),
        fecha: o.fecha || _bonoFechaDe(cuenta.fechaVenta) || _comAbonoFechaISO(''),
        origen: o.origen || 'venta',
        porcentaje: aux.pct, totalVenta: total, costoMercancia: _bonoRound2(costo), utilidad: _bonoRound2(utilidad),
        comisionVenta, montoReserva: k.bono, montoBono: k.bono, estado: 'Reservada'
    };
}

function _bonoAux() {
    return { vendedores: StorageService.get('vendedores', []), productos: _bonoProductosCatalogo(), com: _bonoComisionesMapa(), pct: _bonoConfig().porcentaje };
}

// 🧾 Reserva al hacer una venta a crédito (la llama ventas.js). Idempotente y
// nunca debe estorbar la venta.
window.registrarReservaBonoSaldada = function (cuenta, extra) {
    try {
        const lista = _bonoLista();
        if (!cuenta || lista.some(b => b.id === `BONO-${cuenta.folio}`)) return null;
        const registro = _bonoConstruirReserva(cuenta, extra, _bonoAux());
        if (!registro) return null;
        lista.push(registro);
        StorageService.set('bonosCuentaSaldada', lista);
        return registro;
    } catch (e) {
        console.error('No se pudo registrar la reserva del bono por cuenta saldada:', e);
        return null;
    }
};

// 🧾 Reservas para la cartera a crédito que ya estaba vigente antes de existir
// esta función. Se devengan con la fecha de HOY (no reescribe periodos pasados).
function generarReservasCarteraVigente() {
    const aux = _bonoAux();
    if (aux.pct <= 0) return alert('El % del bono está en 0: no hay nada que reservar.');
    const existentes = new Set(_bonoLista().map(b => String(b.folioCXC)));
    const hoy = _comAbonoFechaISO('');
    const nuevos = StorageService.get('cuentasPorCobrar', [])
        .filter(c => c && c.estado !== 'Saldado' && !_bonoCuentaCancelada(c) && !existentes.has(String(c.folio)))
        .map(c => _bonoConstruirReserva(c, { fecha: hoy, origen: 'cartera_vigente' }, aux))
        .filter(r => r && r.montoReserva > 0.005);
    if (!nuevos.length) return alert('No hay cuentas vigentes sin reserva (o su comisión ya cubre el % de la utilidad).');
    const total = _bonoRound2(nuevos.reduce((s, r) => s + r.montoReserva, 0));
    if (!confirm(`Se crearán ${nuevos.length} reserva(s) por ${dinero(total)} (${aux.pct}% de la utilidad menos la comisión de venta ya registrada) para cuentas a crédito vigentes. Se devengan con la fecha de hoy. ¿Continuar?`)) return;
    const lista = _bonoLista();
    nuevos.forEach(r => lista.push(r));
    StorageService.set('bonosCuentaSaldada', lista);
    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'BONOS_CUENTA_SALDADA_RESERVAS_CARTERA', modulo: 'Vendedores', entidad: 'bonosCuentaSaldada',
            entidadId: 'cartera', detalle: `Reservas creadas para cartera vigente: ${nuevos.length}`, monto: total, severidad: 'info',
            datos: { creadas: nuevos.length, porcentaje: aux.pct }
        });
    }
    alert(`✅ ${nuevos.length} reserva(s) creada(s).`);
    renderBonoCuentaSaldada();
}

function calcularBonosCuentaSaldada(filtros) {
    const f = filtros || _bonoFiltros();
    const ctx = _bonoCtx();
    const lista = _bonoLista();
    const conRegistro = new Set(lista.map(b => String(b.folioCXC)));
    const vendedores = StorageService.get('vendedores', []);
    const enVend = (vid) => !f.vendedor || String(vid) === String(f.vendedor);
    const enRango = (fs) => !!fs && !(f.desde && fs < f.desde) && !(f.hasta && fs > f.hasta);
    const pendientes = [], reservadas = [];
    let sinBono = 0, sinCosto = 0, sinComision = 0, migSinVendedor = 0;

    lista.map(b => _bonoVista(b, ctx)).forEach(x => {
        if (!enVend(x.vendedorId)) return;
        if (x.estadoVivo === 'Reservada') reservadas.push(x);
        else if (x.estadoVivo === 'SinCosto') sinCosto++;
        else if (x.estadoVivo === 'Pendiente' && enRango(x.fechaSaldadaVivo)) {
            pendientes.push({
                id: x.id, folioCXC: x.folioCXC, vendedorId: x.vendedorId, vendedorNombre: x.vendedorNombre,
                clienteNombre: x.clienteNombre, articulos: x.articulos || [], fechaSaldada: x.fechaSaldadaVivo,
                costo: x.costoVivo, utilidad: x.utilidadVivo, cobrado: x.cobradoVivo, comisionPagada: x.comisionPagadaVivo,
                totalComision: x.totalComisionVivo, porcentaje: Number(x.porcentaje) || 0, monto: x.montoVivo, sinReserva: false
            });
        }
    });

    // Ventas anteriores a la reserva: cuentas saldadas con comisión de venta registrada y sin bono.
    Object.values(ctx.mapa).forEach(c => {
        if (c.estado !== 'Saldado' || _bonoCuentaCancelada(c) || conRegistro.has(String(c.folio))) return;
        // Cuentas MIG: 2% de la venta con tope, sin costo ni comisión de venta.
        if (_bonoEsMig(c)) {
            const fsMig = _bonoFechaSaldada(c);
            const vidMig = (c.vendedorId != null && c.vendedorId !== '') ? c.vendedorId : _bonoVendedorMigId();
            if (vidMig == null) { if (enRango(fsMig)) migSinVendedor++; return; }
            if (!enVend(vidMig) || !enRango(fsMig)) return;
            const mm = _bonoMigCalcular(c);
            if (mm.monto <= 0.005) { sinBono++; return; }
            const vm = vendedores.find(x => String(x.id) === String(vidMig));
            pendientes.push({
                id: `BONO-${c.folio}`, folioCXC: c.folio, vendedorId: vidMig, vendedorNombre: vm ? vm.nombre : (c.vendedorNombre || 'Vendedor'),
                clienteNombre: (typeof window._cxcNombreClienteVigente === 'function' ? window._cxcNombreClienteVigente(c) : '') || c.nombre || c.clienteNombre || '',
                articulos: c.articulos || [], fechaSaldada: fsMig, costo: 0, utilidad: 0, cobrado: 0,
                comisionPagada: 0, totalComision: mm.monto, porcentaje: BONO_MIG_PCT, monto: mm.monto, sinReserva: true,
                esquemaMig: true, ventaBase: mm.venta, topeAplicado: mm.topeAplicado
            });
            return;
        }
        if (!(ctx.pct > 0)) return;
        if (c.vendedorId == null || c.vendedorId === '' || !enVend(c.vendedorId)) return;
        const fs = _bonoFechaSaldada(c);
        if (!enRango(fs)) return;
        if (!ctx.com[String(c.folio)]) { sinComision++; return; }
        const k = _bonoCalcularCuenta(c, { esquema: 'utilidad', porcentaje: ctx.pct }, ctx, ctx.pct);
        if (k.costo <= 0) { sinCosto++; return; }
        if (k.bonoReal <= 0.005) { sinBono++; return; }
        const v = vendedores.find(x => String(x.id) === String(c.vendedorId));
        pendientes.push({
            id: `BONO-${c.folio}`, folioCXC: c.folio, vendedorId: c.vendedorId, vendedorNombre: v ? v.nombre : (c.vendedorNombre || 'Vendedor'),
            clienteNombre: (typeof window._cxcNombreClienteVigente === 'function' ? window._cxcNombreClienteVigente(c) : '') || c.nombre || c.clienteNombre || '',
            articulos: c.articulos || [], fechaSaldada: fs, costo: k.costo, utilidad: k.utilReal, cobrado: k.cobrado,
            comisionPagada: k.comisionPagada, totalComision: k.totalComisionReal, porcentaje: ctx.pct, monto: k.bonoReal, sinReserva: true
        });
    });

    pendientes.sort((a, b) => String(b.fechaSaldada).localeCompare(String(a.fechaSaldada)));
    return { pendientes, reservadas, sinBono, sinCosto, sinComision, migSinVendedor, pct: ctx.pct };
}

function _bonoProductosHTML(articulos) {
    if (typeof window.resumenProductosVenta === 'function') return window.resumenProductosVenta(articulos);
    const nombres = (Array.isArray(articulos) ? articulos : []).filter(a => a && a.nombre).map(a => a.nombre);
    return nombres.length ? _vendEsc(nombres.join(', ')) : '<span style="color:#9ca3af;">Sin detalle</span>';
}

function _bonoSel() {
    const st = window._comisionesVendedoresState;
    return st.bonoSel || (st.bonoSel = {});
}

function _bonoToggleSel(id, on) {
    const sel = _bonoSel();
    if (on) sel[id] = true; else delete sel[id];
    renderBonoCuentaSaldada();
}

function _bonoSelTodasVendedor(vendedorId, on) {
    const sel = _bonoSel();
    calcularBonosCuentaSaldada(_bonoFiltros()).pendientes
        .filter(x => String(x.vendedorId) === String(vendedorId))
        .forEach(x => { if (on) sel[x.id] = true; else delete sel[x.id]; });
    renderBonoCuentaSaldada();
}

function _bonoSetHistEstado(valor) {
    window._comisionesVendedoresState.bonoHistEstado = valor;
    renderBonoCuentaSaldada();
}

// Cuentas saldadas que hoy se pueden bonificar para ese vendedor, de entre las ids elegidas.
// Se resuelve sin rango: lo que importa es lo que el usuario seleccionó.
function _bonoResolverSeleccion(vendedorId, ids) {
    const set = new Set(ids);
    return calcularBonosCuentaSaldada({ desde: '', hasta: '', vendedor: String(vendedorId) })
        .pendientes.filter(x => set.has(x.id));
}

function renderBonoCuentaSaldada() {
    const cont = document.getElementById('bonoSaldadaArea');
    if (!cont) return;
    sincronizarBonosCuentaSaldada();
    const st = window._comisionesVendedoresState;
    const f = _bonoFiltros();
    const cfg = _bonoConfig();
    const vendedores = StorageService.get('vendedores', []);
    const r = calcularBonosCuentaSaldada(f);
    const vista = _bonoVistaLista();
    const enVend = (vid) => !f.vendedor || String(vid) === String(f.vendedor);
    const esAdmin = typeof _esAdmin === 'function' && _esAdmin();

    // La selección solo conserva cuentas que siguen por pagar en la lista visible.
    const sel = _bonoSel();
    const visibles = new Set(r.pendientes.map(x => x.id));
    Object.keys(sel).forEach(id => { if (!visibles.has(id)) delete sel[id]; });

    const totalReservado = _bonoRound2(r.reservadas.reduce((s, x) => s + x.montoVivo, 0));
    const totalPorPagar = _bonoRound2(r.pendientes.reduce((s, x) => s + x.monto, 0));
    const totalPagado = _bonoRound2(vista.filter(x => x.estadoVivo === 'Pagada' && enVend(x.vendedorId)).reduce((s, x) => s + x.montoVivo, 0));
    const porRevisar = vista.filter(x => x.notaVivo && enVend(x.vendedorId)).length;

    const celdaCuenta = (x) => `${_bonoProductosHTML(x.articulos)}<br><small style="color:#6b7280;">${_vendEsc(x.clienteNombre)} · <span style="font-size:10px;">${_vendEsc(x.folioCXC)}</span></small>`;
    const grupos = {};
    r.pendientes.forEach(x => { (grupos[String(x.vendedorId)] = grupos[String(x.vendedorId)] || []).push(x); });
    const bloques = Object.keys(grupos).map(vid => {
        const items = grupos[vid];
        const v = vendedores.find(x => String(x.id) === vid);
        const elegidas = items.filter(x => sel[x.id]);
        const totalElegido = _bonoRound2(elegidas.reduce((s, x) => s + x.monto, 0));
        const todas = elegidas.length === items.length;
        const filas = items.map(x => `<tr style="border-bottom:1px solid #f3f4f6;${sel[x.id] ? 'background:#f5f3ff;' : ''}">
            <td style="padding:8px;text-align:center;"><input type="checkbox" ${sel[x.id] ? 'checked' : ''} onchange="_bonoToggleSel('${_vendEsc(x.id)}', this.checked)" style="width:18px;height:18px;"></td>
            <td style="padding:8px;">${celdaCuenta(x)}${x.esquemaMig ? '<br><small style="color:#0f766e;">cuenta MIG · 2% de la venta, tope $100</small>' : (x.sinReserva ? '<br><small style="color:#92400e;">venta anterior (sin reserva)</small>' : '')}</td>
            <td style="padding:8px;text-align:center;">${_comAbonoFechaCorta(x.fechaSaldada)}</td>
            <td style="padding:8px;text-align:right;color:#6b7280;">${x.esquemaMig ? '—' : dinero(x.costo)}</td>
            <td style="padding:8px;text-align:right;">${x.esquemaMig ? `${dinero(x.ventaBase)}<br><small style="color:#9ca3af;">venta</small>` : dinero(x.utilidad)}</td>
            <td style="padding:8px;text-align:right;color:#6b7280;">${x.esquemaMig ? '—' : dinero(x.comisionPagada)}</td>
            <td style="padding:8px;text-align:right;">${dinero(x.totalComision)}<br><small style="color:#9ca3af;">${Number(x.porcentaje)}%${x.esquemaMig ? (x.topeAplicado ? ` · tope ${dinero(BONO_MIG_TOPE)}` : ' de la venta') : ''}</small></td>
            <td style="padding:8px;text-align:right;font-weight:bold;">${dinero(x.monto)}</td>
          </tr>`).join('');
        return `<div style="background:white;border-radius:10px;padding:14px;margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <strong style="color:#0f172a;">${_vendEsc(v ? v.nombre : (items[0].vendedorNombre || 'Vendedor'))} <small style="color:#6b7280;font-weight:normal;">· ${items.length} cuenta(s) saldada(s)</small></strong>
            <button onclick="_bonoSelTodasVendedor(${Number(vid)}, ${todas ? 'false' : 'true'})" style="padding:5px 10px;background:#ede9fe;color:#5b21b6;border:none;border-radius:6px;cursor:pointer;font-size:12px;">${todas ? 'Quitar selección' : 'Seleccionar todas'}</button>
          </div>
          <div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead><tr style="background:#f3f4f6;"><th style="padding:8px;"></th><th style="padding:8px;text-align:left;">Producto / Cliente</th><th style="padding:8px;text-align:center;">Saldada</th><th style="padding:8px;text-align:right;">Costo</th><th style="padding:8px;text-align:right;">Utilidad</th><th style="padding:8px;text-align:right;">Comisión ya pagada</th><th style="padding:8px;text-align:right;">Comisión total</th><th style="padding:8px;text-align:right;">Bono</th></tr></thead>
            <tbody>${filas}</tbody></table></div>
          <div style="display:flex;justify-content:flex-end;margin-top:10px;">
            <button ${elegidas.length ? '' : 'disabled'} onclick="abrirModalLiquidacionBonoSaldada(${Number(vid)})" style="padding:10px 16px;background:${elegidas.length ? '#7c3aed' : '#d1d5db'};color:white;border:none;border-radius:6px;cursor:${elegidas.length ? 'pointer' : 'not-allowed'};font-weight:bold;font-size:13px;">🏁 Dar bono a ${elegidas.length} seleccionada(s) · ${dinero(totalElegido)}</button>
          </div>
        </div>`;
    }).join('');

    const estHist = st.bonoHistEstado || '';
    const color = { Reservada: '#6b7280', Pendiente: '#d97706', Pagada: '#16a34a', Anulada: '#9ca3af' };
    const hist = vista.filter(x => enVend(x.vendedorId) && (!estHist || x.estadoVivo === estHist))
        .sort((a, b) => String(_bonoFechaDe(b.fechaPago || b.fecha)).localeCompare(String(_bonoFechaDe(a.fechaPago || a.fecha)))).slice(0, 200);
    const filasHist = hist.map(x => `<tr style="border-bottom:1px solid #f3f4f6;">
        <td style="padding:8px;">${_vendEsc(x.vendedorNombre)}</td>
        <td style="padding:8px;">${celdaCuenta(x)}</td>
        <td style="padding:8px;text-align:right;">${dinero(x.utilidadVivo ?? x.utilidad ?? 0)}</td>
        <td style="padding:8px;text-align:center;">${Number(x.porcentaje)}%</td>
        <td style="padding:8px;text-align:right;font-weight:bold;">${dinero(x.montoVivo)}</td>
        <td style="padding:8px;text-align:center;">${x.fechaSaldada || x.fechaSaldadaVivo ? _comAbonoFechaCorta(x.fechaSaldada || x.fechaSaldadaVivo) : '-'}</td>
        <td style="padding:8px;text-align:center;color:${color[x.estadoVivo] || '#374151'};font-weight:bold;">${_vendEsc(x.estadoVivo)}${x.fechaPago ? `<br><small style="font-weight:normal;">${_comAbonoFechaCorta(x.fechaPago)}</small>` : ''}${x.notaVivo ? `<br><small title="${_vendEsc(x.notaVivo)}" style="color:#dc2626;cursor:help;font-weight:normal;">⚠ revisar</small>` : ''}${x.estadoVivo === 'Anulada' && (x.motivoAnulacion || x.motivoVivo) ? `<br><small title="${_vendEsc(x.motivoAnulacion || x.motivoVivo)}" style="color:#9ca3af;cursor:help;font-weight:normal;">motivo</small>` : ''}</td>
      </tr>`).join('');

    const avisos = [
        r.sinBono > 0 ? `${r.sinBono} cuenta(s) saldada(s) del rango no dejan bono: la comisión de venta ya cubre el ${cfg.porcentaje}% de la utilidad cobrada.` : '',
        r.sinCosto > 0 ? `${r.sinCosto} cuenta(s) no se pueden calcular porque sus productos no tienen costo capturado.` : '',
        r.sinComision > 0 ? `${r.sinComision} cuenta(s) saldada(s) del rango no tienen comisión de venta registrada, por eso no se ofrecen.` : '',
        r.migSinVendedor > 0 ? `${r.migSinVendedor} cuenta(s) MIG saldada(s) del rango no tienen vendedor y no hay un vendedor de las MIG definido, por eso no se ofrecen. Usa "Vendedor de las MIG".` : ''
    ].filter(Boolean).map(t => `<p style="margin:0 0 8px;font-size:12px;color:#92400e;">${t}</p>`).join('');

    const inp = 'padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;';
    const lbl = 'font-size:12px;font-weight:bold;color:#374151;';
    cont.innerHTML = `
      <p style="margin:0 0 12px;font-size:12px;color:#6b7280;">La comisión <strong>total</strong> de una venta a crédito es el <strong>${cfg.porcentaje}% de su utilidad</strong> (total con interés − costo). Al vender se paga la comisión de siempre y <strong>lo que falta es el bono</strong>, que se paga cuando la cuenta se <strong>salda</strong>. Si el cliente liquida con descuento, la utilidad cobrada baja y el bono también. Tú eliges a qué cuentas saldadas (también ventas anteriores) das el bono.</p>
      <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-bottom:14px;">
        <div><label style="${lbl}">% DE LA UTILIDAD (comisión total)</label><br><input type="number" min="0" max="100" step="0.5" value="${cfg.porcentaje}" onchange="_bonoGuardarPct(this.value)" style="width:90px;${inp}"><br><small style="color:#9ca3af;font-size:10px;">las reservas ya hechas conservan su %</small></div>
        <div><label style="${lbl}">SALDADAS DESDE</label><br><input type="date" value="${_vendEsc(f.desde)}" onchange="_bonoSetFiltro('desde', this.value)" style="${inp}"></div>
        <div><label style="${lbl}">HASTA</label><br><input type="date" value="${_vendEsc(f.hasta)}" onchange="_bonoSetFiltro('hasta', this.value)" style="${inp}"></div>
        <div><label style="${lbl}">VENDEDOR</label><br>
          <select onchange="_bonoSetFiltro('vendedor', this.value)" style="${inp}">
            <option value="">Todos</option>
            ${vendedores.map(v => `<option value="${v.id}" ${String(f.vendedor) === String(v.id) ? 'selected' : ''}>${_vendEsc(v.nombre)}</option>`).join('')}
          </select></div>
        ${esAdmin ? `<button onclick="abrirModalCorteBonosSaldadas()" title="Da por pagados los bonos de todas las cuentas ya saldadas hasta hoy (sin mover dinero)." style="padding:8px 12px;background:#fef3c7;color:#92400e;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">🧾 Dar por pagadas las saldadas a hoy</button>` : ''}
        ${esAdmin ? `<button onclick="abrirModalVendedorMig()" title="Define a quién se atribuye el bono (2% con tope) de las cuentas MIG sin vendedor." style="padding:8px 12px;background:#ccfbf1;color:#0f766e;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">🔗 Vendedor de las MIG</button>` : ''}
        ${esAdmin ? `<button onclick="generarReservasCarteraVigente()" title="Crea la reserva de las cuentas a crédito vigentes que no la tienen (se devenga con la fecha de hoy)." style="padding:8px 12px;background:#ede9fe;color:#5b21b6;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">🧾 Reservar cartera vigente</button>` : ''}
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:16px;">
        <div style="background:#f9fafb;padding:12px;border-radius:10px;text-align:center;"><small style="color:#6b7280;">RESERVADO (CUENTAS VIGENTES)</small><br><strong style="font-size:20px;color:#6b7280;">${dinero(totalReservado)}</strong></div>
        <div style="background:#faf5ff;padding:12px;border-radius:10px;text-align:center;"><small style="color:#5b21b6;">SALDADAS POR BONIFICAR</small><br><strong style="font-size:20px;color:#5b21b6;">${dinero(totalPorPagar)}</strong></div>
        <div style="background:#f0fdf4;padding:12px;border-radius:10px;text-align:center;"><small style="color:#16a34a;">BONOS PAGADOS</small><br><strong style="font-size:20px;color:#16a34a;">${dinero(totalPagado)}</strong></div>
        ${porRevisar ? `<div style="background:#fef2f2;padding:12px;border-radius:10px;text-align:center;"><small style="color:#dc2626;">POR REVISAR</small><br><strong style="font-size:20px;color:#dc2626;">${porRevisar}</strong></div>` : ''}
      </div>
      ${avisos}
      <h4 style="margin:0 0 10px;color:#5b21b6;">Ventas saldadas en el rango</h4>
      ${bloques || '<p style="color:#9ca3af;text-align:center;padding:16px;">No hay ventas saldadas pendientes de bono en este rango.</p>'}
      <h4 style="margin:24px 0 8px;color:#374151;">Historial de bonos</h4>
      <div style="margin-bottom:10px;"><select onchange="_bonoSetHistEstado(this.value)" style="${inp}">
        ${['', 'Reservada', 'Pendiente', 'Pagada', 'Anulada'].map(e => `<option value="${e}" ${estHist === e ? 'selected' : ''}>${e || 'Todos los estados'}</option>`).join('')}
      </select></div>
      <div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead><tr style="background:#f3f4f6;"><th style="padding:8px;text-align:left;">Vendedor</th><th style="padding:8px;text-align:left;">Producto / Cliente</th><th style="padding:8px;text-align:right;">Utilidad</th><th style="padding:8px;text-align:center;">%</th><th style="padding:8px;text-align:right;">Bono</th><th style="padding:8px;text-align:center;">Saldada</th><th style="padding:8px;text-align:center;">Estado</th></tr></thead>
        <tbody>${filasHist || '<tr><td colspan="7" style="padding:16px;text-align:center;color:#9ca3af;">Sin bonos con este filtro.</td></tr>'}</tbody>
      </table></div>`;
}

function abrirModalLiquidacionBonoSaldada(vendedorId) {
    const v = StorageService.get('vendedores', []).find(x => String(x.id) === String(vendedorId));
    if (!v) return alert('Vendedor no encontrado.');
    sincronizarBonosCuentaSaldada();
    const ids = Object.keys(_bonoSel());
    const items = _bonoResolverSeleccion(vendedorId, ids);
    const total = _bonoRound2(items.reduce((s, x) => s + x.monto, 0));
    if (!items.length || total <= 0) return alert('⚠️ Selecciona al menos una cuenta saldada de este vendedor.');
    const utilidad = items.reduce((s, x) => s + x.utilidad, 0);
    const yaPagada = items.reduce((s, x) => s + x.comisionPagada, 0);
    window._bonoLiqSnapshot = { vendedorId: String(vendedorId), ids: items.map(x => x.id), n: items.length, total };
    const html = `
    <div data-modal="liquidacion-bono-saldada" style="position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:8000;display:flex;justify-content:center;align-items:center;padding:16px;">
      <div style="background:white;padding:30px;border-radius:12px;width:100%;max-width:440px;max-height:92vh;overflow-y:auto;">
        <h2 style="margin-top:0;color:#7c3aed;">🏁 Dar bono por cuentas saldadas</h2>
        <p style="color:#4b5563;margin-bottom:16px;">Vendedor: <strong>${_vendEsc(v.nombre)}</strong></p>
        <div style="background:#f9fafb;border-radius:8px;padding:14px;margin-bottom:16px;font-size:14px;">
          <div style="display:flex;justify-content:space-between;padding:4px 0;"><span>Cuentas seleccionadas</span><strong>${items.length}</strong></div>
          <div style="display:flex;justify-content:space-between;padding:4px 0;"><span>Utilidad cobrada</span><strong>${dinero(utilidad)}</strong></div>
          <div style="display:flex;justify-content:space-between;padding:4px 0;"><span>Comisión de venta ya pagada</span><strong>${dinero(yaPagada)}</strong></div>
          <div style="display:flex;justify-content:space-between;padding:8px 0 0;border-top:1px solid #e5e7eb;margin-top:6px;"><span style="font-weight:bold;">Bono total</span><strong style="color:#7c3aed;font-size:17px;">${dinero(total)}</strong></div>
        </div>
        <div style="margin-bottom:14px;">
          <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">MONTO A DESEMBOLSAR</label>
          <input type="number" id="liqBonoSaldadaMonto" min="0" step="0.01" value="${total.toFixed(2)}" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;box-sizing:border-box;">
          <p style="margin:4px 0 0;font-size:11px;color:#9ca3af;">Puedes ajustarlo si acordaste pagar un monto distinto.</p>
        </div>
        <div style="margin-bottom:20px;">
          <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">¿DE QUÉ CAJA/CUENTA SALE?</label>
          ${window._buildSelectorCuentas('liqBonoSaldadaCuenta', false)}
        </div>
        <div style="display:flex;gap:10px;">
          <button onclick="ejecutarLiquidacionBonoSaldada()" style="flex:1;padding:12px;background:#7c3aed;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✅ Confirmar</button>
          <button onclick="document.querySelector('[data-modal=&quot;liquidacion-bono-saldada&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✕ Cancelar</button>
        </div>
      </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

function ejecutarLiquidacionBonoSaldada() {
    const snap = window._bonoLiqSnapshot;
    if (!snap) return alert('No se pudo leer el pago. Cierra y vuelve a abrirlo.');
    const v = StorageService.get('vendedores', []).find(x => String(x.id) === snap.vendedorId);
    if (!v) return alert('Vendedor no encontrado.');
    sincronizarBonosCuentaSaldada();

    // Se recalcula con lo seleccionado: si algo cambió desde que se abrió el modal, no se paga.
    const items = _bonoResolverSeleccion(snap.vendedorId, snap.ids);
    const total = _bonoRound2(items.reduce((s, x) => s + x.monto, 0));
    if (!items.length || total <= 0) return alert('⚠️ No hay nada que pagar.');
    if (items.length !== snap.n || Math.abs(total - snap.total) > 0.005) {
        document.querySelector('[data-modal="liquidacion-bono-saldada"]')?.remove();
        renderBonoCuentaSaldada();
        _miscomRefrescar();
        return alert('Los datos cambiaron desde que abriste el pago. Nada se aplicó: revisa los nuevos montos y vuelve a intentar.');
    }

    const montoNeto = _bonoRound2(Number(document.getElementById('liqBonoSaldadaMonto')?.value) || 0);
    if (montoNeto <= 0) return alert('⚠️ Ingresa un monto a desembolsar mayor a cero.');
    const sel = document.getElementById('liqBonoSaldadaCuenta');
    if (!sel) return alert('No se pudo leer la cuenta seleccionada.');
    if (typeof window._egresarCuenta !== 'function') return alert('No se pudo registrar el pago: el módulo de caja no está disponible. Nada se aplicó.');
    const cuentaId = sel.value;
    const etiqueta = sel.options[sel.selectedIndex]?.text || cuentaId;
    const hoy = _comAbonoFechaISO('');
    const lote = `LIQ-BONO-SALDADA-${v.id}-${Date.now()}`;

    // 1. El egreso de caja se confirma ANTES de marcar nada: si falla, nada se aplica.
    const ok = window._egresarCuenta({
        monto: montoNeto, cuentaId, etiqueta,
        concepto: `Bono por cuentas saldadas - ${v.nombre}`,
        referencia: lote
    });
    if (!ok) return alert(`No se pudo registrar el egreso de caja para "${etiqueta || cuentaId}". El bono NO se aplicó.`);

    // 2. Marcar como pagados (las ventas anteriores sin reserva se crean ya pagadas).
    try {
        const lista = _bonoLista();
        const idx = new Map(lista.map((b, i) => [b.id, i]));
        items.forEach(x => {
            const base = idx.has(x.id) ? lista[idx.get(x.id)] : null;
            const pagado = {
                ...(base || {
                    id: x.id, tipo: 'cuentaSaldada', folioCXC: x.folioCXC, vendedorId: v.id, vendedorNombre: v.nombre,
                    clienteNombre: x.clienteNombre, articulos: (x.articulos || []).map(a => ({ nombre: a.nombre, cantidad: a.cantidad })),
                    fecha: hoy, origen: 'sin_reserva', montoReserva: 0
                }),
                esquema: x.esquemaMig ? 'mig_pct_tope' : 'utilidad', estado: 'Pagada', fechaSaldada: x.fechaSaldada, fechaPago: hoy,
                ...(x.esquemaMig ? { ventaBase: x.ventaBase, topeAplicado: !!x.topeAplicado, topeMonto: BONO_MIG_TOPE } : {}),
                costoMercancia: x.costo, utilidad: x.utilidad, cobrado: x.cobrado, comisionVenta: x.comisionPagada,
                totalComision: x.totalComision, porcentaje: x.porcentaje, montoBono: x.monto,
                lote, montoDesembolsadoLote: montoNeto, cuentaPago: cuentaId, etiquetaCuentaPago: etiqueta
            };
            if (base) lista[idx.get(x.id)] = pagado; else lista.push(pagado);
        });
        StorageService.set('bonosCuentaSaldada', lista);
    } catch (e) {
        console.error('Bono por cuenta saldada: el egreso se hizo pero no se pudieron registrar los bonos', e);
        return alert(`⚠️ El egreso de caja SÍ se registró (${dinero(montoNeto)}, ref. ${lote}) pero no se pudieron guardar los bonos. NO repitas el pago: revisa Finanzas.`);
    }

    if (window.AuditService?.log) {
        window.AuditService.log({
            accion: 'BONOS_CUENTA_SALDADA_PAGADOS', modulo: 'Vendedores', entidad: 'bonosCuentaSaldada',
            entidadId: v.id, detalle: `Bono por cuentas saldadas - ${v.nombre}`,
            monto: montoNeto, severidad: 'info',
            datos: { cuentas: items.map(x => x.folioCXC), bonoCalculado: total, montoDesembolsado: montoNeto, lote }
        });
    }
    const sel2 = _bonoSel();
    items.forEach(x => { delete sel2[x.id]; });
    document.querySelector('[data-modal="liquidacion-bono-saldada"]')?.remove();
    alert(`✅ Bono pagado a ${v.nombre}.\n\nCuentas: ${items.length}\nBono calculado: ${dinero(total)}\nDesembolsado: ${dinero(montoNeto)}`);
    renderBonoCuentaSaldada();
    _miscomRefrescar();
}

// 💬 Lo que se le dice al vendedor al capturar la venta (ventas.js, al mandarla a la
// bóveda): comisión que se le paga por la venta y bono que recibirá cuando el cliente
// liquide. Cálculo puro: usa las MISMAS funciones que el registro real de la comisión
// y que el bono, para que lo prometido sea lo que de verdad se paga.
window.calcularProyeccionComisionVenta = function (p) {
    try {
        const v = StorageService.get('vendedores', []).find(x => String(x.id) === String(p && p.vendedorId));
        if (!v) return null;
        const metodo = p.metodoPago;
        const esCredito = metodo === 'credito';
        const totalContado = Number(p.totalContado) || 0;
        const totalVenta = esCredito ? Number(p.enganche || 0) + Number(p.plan?.total || 0) : totalContado;
        const det = _calcularComisionVentaDetalle(v, { totalContado, totalVenta, articulos: p.articulos, listaProductos: _bonoProductosCatalogo() }, metodo);
        const pct = _bonoConfig().porcentaje;
        const sinCosto = det.costoMercancia <= 0;
        let bono = 0, totalComision = det.montoComision, utilidadCredito = 0;
        if (esCredito && pct > 0 && !sinCosto) {
            utilidadCredito = Math.max(0, totalVenta - det.costoMercancia);
            const k = _bonoCalcular(pct, utilidadCredito, det.montoComision);
            bono = k.bono;
            totalComision = det.montoComision + bono;
        }
        return {
            vendedorNombre: v.nombre, esCredito, comisionCierre: det.montoComision, bono, totalComision,
            porcentajeBono: pct, utilidad: esCredito ? utilidadCredito : det.utilidad, sinCosto
        };
    } catch (e) {
        console.error('No se pudo calcular la proyección de comisión:', e);
        return null;
    }
};

// 🔗 Vendedor de las MIG: a quién se le atribuye el bono de las cuentas MIG que no tienen vendedor.
// Se guarda UNA sola vez en la configuración (no se escribe en cada cuenta). Si solo hay un vendedor
// activo, se usa automáticamente aunque no se haya elegido.
function abrirModalVendedorMig() {
    if (typeof _esAdmin !== 'function' || !_esAdmin()) return alert('⛔ Solo Administradores.');
    const vendedores = StorageService.get('vendedores', []).filter(v => v.activo !== false);
    if (!vendedores.length) return alert('No hay vendedores activos.');
    const actual = _bonoVendedorMigId();
    document.querySelector('[data-modal="vendedor-mig"]')?.remove();
    document.body.insertAdjacentHTML('beforeend', `
    <div data-modal="vendedor-mig" style="position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:8000;display:flex;justify-content:center;align-items:center;padding:16px;">
      <div style="background:white;padding:26px;border-radius:12px;width:100%;max-width:420px;">
        <h2 style="margin-top:0;color:#0f766e;">🔗 Vendedor de las MIG</h2>
        <p style="font-size:14px;color:#4b5563;">Las cuentas MIG sin vendedor cuentan automáticamente como de este vendedor. Su bono es <strong>${BONO_MIG_PCT}% de la venta con tope de ${dinero(BONO_MIG_TOPE)}</strong> por cuenta, al saldarse. Las cuentas normales sin vendedor no entran al bono.</p>
        <label style="font-weight:bold;font-size:13px;color:#374151;display:block;margin-bottom:5px;">VENDEDOR</label>
        <select id="migVendedorSel" style="width:100%;padding:10px;border:1px solid #d1d5db;border-radius:6px;margin-bottom:18px;">
          ${vendedores.map(v => `<option value="${_vendEsc(v.id)}" ${String(v.id) === String(actual) ? 'selected' : ''}>${_vendEsc(v.nombre)}</option>`).join('')}
        </select>
        <div style="display:flex;gap:10px;">
          <button onclick="guardarVendedorMig()" style="flex:1;padding:12px;background:#0f766e;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✅ Guardar</button>
          <button onclick="document.querySelector('[data-modal=&quot;vendedor-mig&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✕ Cancelar</button>
        </div>
      </div>
    </div>`);
}

function guardarVendedorMig() {
    if (typeof _esAdmin !== 'function' || !_esAdmin()) return alert('⛔ Solo Administradores.');
    const id = document.getElementById('migVendedorSel')?.value;
    const v = StorageService.get('vendedores', []).find(x => String(x.id) === String(id));
    if (!v) return alert('Vendedor no encontrado.');
    StorageService.set('configBonoCuentaSaldada', { ...(StorageService.get('configBonoCuentaSaldada', null) || {}), vendedorMigId: v.id });
    if (window.AuditService?.log) {
        window.AuditService.log({ accion: 'MIG_VENDEDOR_DEFINIDO', modulo: 'Vendedores', entidad: 'configBonoCuentaSaldada', entidadId: 'MIG', detalle: `Vendedor de las cuentas MIG: ${v.nombre}.`, severidad: 'info', datos: { vendedorId: v.id } });
    }
    document.querySelector('[data-modal="vendedor-mig"]')?.remove();
    renderBonoCuentaSaldada();
}

// 🧾 CORTE INICIAL: da por pagados los bonos de TODAS las cuentas ya saldadas hasta hoy.
// - NO mueve dinero (sin egreso en caja) y no vuelve a registrar gasto: el que ya estaba reconocido se conserva.
// - Cuentas que ya tenían reserva: pasan a Pagada con el monto vivo que tenían (el Estado de Resultados no cambia;
//   el "por pagar" baja porque se da por liquidado).
// - Cuentas sin registro (MIG, sin comisión, sin costo, sin vendedor, con bono $0, etc.): se crea un registro Pagada
//   con monto $0 y se guarda "montoEquivalente" (lo que se habría ofrecido) solo como referencia.
// - Desde mañana solo aparecen cuentas que se salden después de este corte. Una sola escritura por cuenta afectada.
function _bonoCorteCalcular() {
    const hoy = _comAbonoFechaISO('');
    const ctx = _bonoCtx();
    const lista = _bonoLista();
    const porFolio = new Map(lista.map(b => [String(b.folioCXC), b]));
    const ofrecidas = new Map(calcularBonosCuentaSaldada({ desde: '', hasta: hoy, vendedor: '' }).pendientes.map(x => [String(x.folioCXC), x]));
    const vendedores = StorageService.get('vendedores', []);
    const items = [];
    Object.values(ctx.mapa).forEach(c => {
        if (c.estado !== 'Saldado' || _bonoCuentaCancelada(c)) return;
        const fs = _bonoFechaSaldada(c);
        if (fs && fs > hoy) return;
        const folio = String(c.folio);
        const b = porFolio.get(folio);
        if (b && (b.estado === 'Pagada' || b.estado === 'Anulada')) return;
        const of = ofrecidas.get(folio);
        let vid = (b && b.vendedorId != null && b.vendedorId !== '') ? b.vendedorId : ((c.vendedorId != null && c.vendedorId !== '') ? c.vendedorId : (_bonoEsMig(c) ? _bonoVendedorMigId() : null));
        let montoBono = 0, equivalente = of ? of.monto : 0;
        if (b) {
            const x = _bonoVista(b, ctx);
            montoBono = x.estadoVivo === 'Pendiente' ? _bonoRound2(x.montoVivo) : 0;
            equivalente = montoBono;
        }
        const v = vendedores.find(z => String(z.id) === String(vid));
        items.push({ cuenta: c, folio, previo: b || null, fechaSaldada: fs || hoy, vendedorId: vid, vendedorNombre: v ? v.nombre : (vid == null ? 'Sin vendedor' : 'Vendedor'), montoBono, equivalente, esMig: _bonoEsMig(c) });
    });
    return { hoy, items };
}

function abrirModalCorteBonosSaldadas() {
    if (typeof _esAdmin !== 'function' || !_esAdmin()) return alert('⛔ Solo Administradores.');
    const { hoy, items } = _bonoCorteCalcular();
    if (!items.length) return alert('No hay cuentas saldadas con bono por dar por pagado: todo lo saldado hasta hoy ya está cerrado.');
    const migs = items.filter(x => x.esMig).length;
    const conReserva = items.filter(x => x.previo).length;
    const ofrecidasHoy = items.filter(x => !x.previo && x.equivalente > 0.005);
    const totOfrecido = _bonoRound2(ofrecidasHoy.reduce((s, x) => s + x.equivalente, 0));
    const totReserva = _bonoRound2(items.filter(x => x.previo).reduce((s, x) => s + x.montoBono, 0));
    document.querySelector('[data-modal="corte-bonos"]')?.remove();
    document.body.insertAdjacentHTML('beforeend', `
    <div data-modal="corte-bonos" style="position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:8000;display:flex;justify-content:center;align-items:center;padding:16px;">
      <div style="background:white;padding:26px;border-radius:12px;width:100%;max-width:460px;max-height:92vh;overflow-y:auto;">
        <h2 style="margin-top:0;color:#92400e;">🧾 Dar por pagadas las saldadas a hoy</h2>
        <p style="font-size:14px;color:#4b5563;">Se darán por pagados los bonos de <strong>${items.length}</strong> cuenta(s) saldada(s) hasta el <strong>${_vendEsc(hoy)}</strong> (${migs} MIG, ${items.length - migs} normales), sin excepción.</p>
        <ul style="font-size:13px;color:#374151;padding-left:18px;line-height:1.6;">
          <li><strong>No se mueve dinero</strong> ni se registra ningún gasto nuevo.</li>
          <li>${ofrecidasHoy.length} cuenta(s) que hoy se ofrecen por pagar (${dinero(totOfrecido)}) dejan de aparecer.</li>
          <li>${conReserva} cuenta(s) ya tenían reserva (${dinero(totReserva)}): pasan a Pagada y baja lo "por pagar" en el balance.</li>
          <li>Desde mañana solo aparecen las cuentas que se salden después de hoy.</li>
        </ul>
        <p style="font-size:12px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;padding:8px;border-radius:6px;">Queda registrado en la bitácora con lote CORTE-${_vendEsc(hoy)}. Hazlo solo si de verdad ya están cubiertas.</p>
        <div style="display:flex;gap:10px;margin-top:14px;">
          <button onclick="ejecutarCorteBonosSaldadas()" style="flex:1;padding:12px;background:#d97706;color:white;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✅ Dar por pagadas</button>
          <button onclick="document.querySelector('[data-modal=&quot;corte-bonos&quot;]').remove()" style="flex:1;padding:12px;background:#e5e7eb;color:#4b5563;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">✕ Cancelar</button>
        </div>
      </div>
    </div>`);
}

let _corteBonosEnCurso = false;
function ejecutarCorteBonosSaldadas() {
    if (typeof _esAdmin !== 'function' || !_esAdmin()) return alert('⛔ Solo Administradores.');
    if (_corteBonosEnCurso) return;
    _corteBonosEnCurso = true;
    try {
        const { hoy, items } = _bonoCorteCalcular(); // se recalcula en este momento, con lo más reciente
        if (!items.length) { document.querySelector('[data-modal="corte-bonos"]')?.remove(); return alert('No había nada pendiente por dar por pagado.'); }
        const lote = `CORTE-${hoy}`;
        const nota = `Dado por pagado en el corte inicial del ${hoy} (sin pago en caja).`;
        const comunes = { esquema: 'corte_inicial', estado: 'Pagada', fechaPago: hoy, fechaCorte: hoy, lote, sinMovimientoCaja: true, cuentaPago: '', etiquetaCuentaPago: 'Corte inicial (sin pago en caja)', notaCorte: nota };
        const actualizados = new Map();
        const nuevos = [];
        items.forEach(x => {
            if (x.previo) {
                actualizados.set(x.previo.id, { ...x.previo, ...comunes, fechaSaldada: x.fechaSaldada, montoBono: x.montoBono, montoEquivalente: x.equivalente });
            } else {
                nuevos.push({
                    id: `BONO-${x.folio}`, tipo: 'cuentaSaldada', folioCXC: x.folio, vendedorId: x.vendedorId, vendedorNombre: x.vendedorNombre,
                    clienteNombre: (typeof window._cxcNombreClienteVigente === 'function' ? window._cxcNombreClienteVigente(x.cuenta) : '') || x.cuenta.nombre || x.cuenta.clienteNombre || '',
                    articulos: (x.cuenta.articulos || []).map(a => ({ nombre: a.nombre, cantidad: a.cantidad })),
                    fecha: hoy, origen: 'corte_inicial', montoReserva: 0, ...comunes, fechaSaldada: x.fechaSaldada,
                    costoMercancia: 0, utilidad: 0, cobrado: 0, comisionVenta: 0, totalComision: 0, porcentaje: 0,
                    montoBono: 0, montoEquivalente: x.equivalente
                });
            }
        });
        const lista = _bonoLista().map(b => actualizados.get(b.id) || b).concat(nuevos);
        StorageService.set('bonosCuentaSaldada', lista);
        const totEquiv = _bonoRound2(items.reduce((s, x) => s + x.equivalente, 0));
        if (window.AuditService?.log) {
            window.AuditService.log({
                accion: 'BONOS_SALDADAS_CORTE_INICIAL', modulo: 'Vendedores', entidad: 'bonosCuentaSaldada', entidadId: lote,
                detalle: `Corte inicial: ${items.length} cuenta(s) saldada(s) dadas por pagadas hasta ${hoy} sin mover dinero (equivalente ${dinero(totEquiv)}).`,
                monto: totEquiv, severidad: 'riesgo',
                datos: { lote, cuentas: items.length, nuevos: nuevos.length, conReservaPrevia: actualizados.size, folios: items.map(x => x.folio) }
            });
        }
        document.querySelector('[data-modal="corte-bonos"]')?.remove();
        alert(`✅ Listo: ${items.length} cuenta(s) saldada(s) dadas por pagadas hasta hoy. No se movió dinero.`);
        renderBonoCuentaSaldada();
    } finally { _corteBonosEnCurso = false; }
}

window.abrirModalVendedorMig = abrirModalVendedorMig;
window.abrirModalCorteBonosSaldadas = abrirModalCorteBonosSaldadas;
window.ejecutarCorteBonosSaldadas = ejecutarCorteBonosSaldadas;
window.guardarVendedorMig = guardarVendedorMig;
window.renderComisionesPendientes = renderComisionesPendientes;
window._actualizarFiltroHistorialComisiones = _actualizarFiltroHistorialComisiones;
window._limpiarFiltroHistorialComisiones = _limpiarFiltroHistorialComisiones;
window.renderHistorialComisiones = renderHistorialComisiones;
window.abrirModalLiquidacionComisiones = abrirModalLiquidacionComisiones;
window.ejecutarLiquidacionComisiones = ejecutarLiquidacionComisiones;
window.abrirModalAnticipoComision = abrirModalAnticipoComision;
window.registrarAnticipoComision = registrarAnticipoComision;
window.abrirModalLiquidarAnticipo = abrirModalLiquidarAnticipo;
window.liquidarAnticipoComision = liquidarAnticipoComision;
window.abrirModalEditarMontoAnticipo = abrirModalEditarMontoAnticipo;
window.guardarEdicionMontoAnticipo = guardarEdicionMontoAnticipo;
window.renderAnticiposComision = renderAnticiposComision;
window.calcularLiquidacionComisionAbono = calcularLiquidacionComisionAbono;
window.renderComisionesAbono = renderComisionesAbono;
window.abrirModalLiquidacionComisionAbono = abrirModalLiquidacionComisionAbono;
window.ejecutarLiquidacionComisionAbono = ejecutarLiquidacionComisionAbono;
window._comAbonoSetFiltro = _comAbonoSetFiltro;
window.calcularBonosCuentaSaldada = calcularBonosCuentaSaldada;
window.sincronizarBonosCuentaSaldada = sincronizarBonosCuentaSaldada;
window.bonosCuentaSaldadaVista = _bonoVistaLista;
window.generarReservasCarteraVigente = generarReservasCarteraVigente;
window.renderBonoCuentaSaldada = renderBonoCuentaSaldada;
window.abrirModalLiquidacionBonoSaldada = abrirModalLiquidacionBonoSaldada;
window.ejecutarLiquidacionBonoSaldada = ejecutarLiquidacionBonoSaldada;
window._bonoSetFiltro = _bonoSetFiltro;
window._bonoGuardarPct = _bonoGuardarPct;
window._bonoToggleSel = _bonoToggleSel;
window._bonoSelTodasVendedor = _bonoSelTodasVendedor;
window._bonoSetHistEstado = _bonoSetHistEstado;


// ============================================================================
// 💰 MIS COMISIONES — cuadro claro para el vendedor (y para el admin, por vendedor)
//
// Responde tres preguntas, SOLO con lo que aún se le debe:
//   1) ¿Cuánto me deben hoy?  (comisión de ventas sin pagar − anticipos
//      + bono de cuentas ya saldadas)
//   2) ¿Qué vendí que todavía no me han pagado?  (una fila por venta)
//   3) ¿Qué he cobrado de mis ventas a crédito y qué bono me toca por eso?
//
// No escribe nada: reutiliza las mismas lecturas que la liquidación del admin
// (comisionesRegistradas, anticiposComisionVendedor, bonosCuentaSaldada), así
// que lo que el vendedor ve es lo que el admin le va a pagar. NO muestra costo
// ni utilidad (el vendedor no debe verlos).
//
// Corte: solo cuenta lo vendido desde MISCOM_FECHA_INICIO (fecha de la venta).
// El saldo de anticipos NO se corta por fecha (es un saldo vivo, igual que en
// la liquidación).
// ============================================================================
const MISCOM_FECHA_INICIO = '2026-11-04';

function _miscomR2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function _miscomNombreCliente(cuenta, respaldo) {
    let n = '';
    try { if (cuenta && typeof window._cxcNombreClienteVigente === 'function') n = window._cxcNombreClienteVigente(cuenta) || ''; } catch (e) { /* respaldo */ }
    return n || (cuenta && (cuenta.nombre || cuenta.clienteNombre)) || respaldo || '-';
}

function _miscomCalcular(vendedorId) {
    const idStr = String(vendedorId);
    const inicio = MISCOM_FECHA_INICIO;
    const desdeInicio = (iso) => !iso || iso >= inicio;   // sin fecha legible: no se esconde lo que se le debe
    const ctx = _bonoCtx();
    const cuentas = ctx.mapa;
    const apartados = {};
    (StorageService.get('apartados', []) || []).forEach(a => { if (a && a.folio != null) apartados[String(a.folio)] = a; });

    // 1) Ventas con comisión sin pagar
    const ventas = (StorageService.get('comisionesRegistradas', []) || [])
        .filter(c => c && String(c.vendedorId) === idStr && c.estado === 'Pendiente' && desdeInicio(_bonoFechaDe(c.fecha)))
        .map(c => {
            const { cliente, productos } = _comisionClienteYProductos(c);
            const folio = String(c.folio);
            const cuenta = cuentas[folio];
            let tipo = 'Contado';
            if (c.tipo === 'recuperacion_cartera') tipo = 'Recuperación';
            else if (cuenta) tipo = 'Crédito';
            else if (apartados[folio]) tipo = 'Apartado';
            return {
                folio, fecha: _bonoFechaDe(c.fecha), tipo, productos,
                cliente: cuenta ? _miscomNombreCliente(cuenta, cliente) : cliente,
                venta: cuenta ? _bonoTotalVenta(cuenta) : (Number(c.totalVenta) || 0),
                comision: Number(c.montoComision) || 0,
                cancelada: !!(cuenta && _bonoCuentaCancelada(cuenta))
            };
        })
        .filter(x => x.comision > 0)
        .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));

    // 2) Cobranza de ventas a crédito + bono (por pagar = cuenta ya saldada; al saldar = en camino)
    const r = calcularBonosCuentaSaldada({ desde: '', hasta: '', vendedor: idStr });
    // Valor de los dos ÚLTIMOS pagarés de cada cuenta (para saber si ya está por saldarse).
    const pagaresPorFolio = {};
    (StorageService.get('pagaresSistema', []) || []).forEach(p => {
        if (!p || p.folio == null) return;
        const t = typeof p.fechaVencimiento === 'number' ? p.fechaVencimiento : Date.parse(p.fechaVencimiento);
        (pagaresPorFolio[String(p.folio)] = pagaresPorFolio[String(p.folio)] || []).push({ t: Number.isFinite(t) ? t : 0, monto: Number(p.monto) || 0 });
    });
    const ultimosDos = (folio) => (pagaresPorFolio[String(folio)] || []).sort((a, b) => a.t - b.t).slice(-2).reduce((s, p) => s + p.monto, 0);
    const filaCredito = (folio, articulos, clienteResp, estado, bono, fechaSaldada, id) => {
        const cuenta = cuentas[String(folio)];
        if (!cuenta) return null;
        const fechaVenta = _bonoFechaDe(cuenta.fechaVenta);
        if (!desdeInicio(fechaVenta)) return null;
        const cob = _bonoCobradoReal(cuenta, ctx.pag);
        return {
            id: id || `BONO-${folio}`, folio: String(folio), fecha: fechaVenta, articulos: (articulos && articulos.length ? articulos : cuenta.articulos) || [],
            cliente: _miscomNombreCliente(cuenta, clienteResp),
            total: _miscomR2(_bonoTotalVenta(cuenta)), cobrado: _miscomR2(cob.enganche + cob.plan),
            falta: _miscomR2(Math.max(0, _bonoTotalVenta(cuenta) - (cob.enganche + cob.plan))), ultimosDos: _miscomR2(ultimosDos(folio)),
            estado, bono: _miscomR2(bono), fechaSaldada: fechaSaldada || ''
        };
    };
    const porPagar = r.pendientes.map(x => filaCredito(x.folioCXC, x.articulos, x.clienteNombre, 'porPagar', x.monto, x.fechaSaldada, x.id)).filter(x => x && x.bono > 0);
    // "Por ganar": solo cuentas ya cerca de saldarse = les falta ≤ 3% del total o ≤ el valor de sus 2 últimos pagarés.
    const todasEnCurso = r.reservadas.map(x => filaCredito(x.folioCXC, x.articulos, x.clienteNombre, 'alSaldar', x.montoVivo, '')).filter(x => x && x.bono > 0);
    const casiSaldada = (x) => x.total > 0 && (x.falta <= x.total * 0.03 + 0.005 || (x.ultimosDos > 0 && x.falta <= x.ultimosDos + 0.005));
    const alSaldar = todasEnCurso.filter(casiSaldada);
    const alSaldarOcultas = todasEnCurso.length - alSaldar.length;
    const ordenar = (a, b) => String(b.fecha).localeCompare(String(a.fecha));
    porPagar.sort(ordenar); alSaldar.sort(ordenar);

    // 3) Totales (anticipo solo se netea contra comisión de venta, igual que la liquidación)
    const comisionVentas = _miscomR2(ventas.reduce((s, x) => s + x.comision, 0));
    const anticiposLista = (StorageService.get('anticiposComisionVendedor', []) || [])
        .filter(a => String(a.vendedorId) === idStr && _anticipoSaldoPendiente(a) > 0.005)
        .map(a => ({ fecha: _bonoFechaDe(a.fecha), nota: String(a.nota || '').trim(), cuenta: a.cuentaEtiqueta || '', monto: Number(a.monto) || 0, saldo: _anticipoSaldoPendiente(a) }))
        .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
    const anticipoSaldo = _miscomR2(anticiposLista.reduce((s, a) => s + a.saldo, 0));
    const anticipoAplicado = Math.min(comisionVentas, anticipoSaldo);
    const comisionNeta = _miscomR2(comisionVentas - anticipoAplicado);
    const bonoPorPagar = _miscomR2(porPagar.reduce((s, x) => s + x.bono, 0));
    const porGanar = _miscomR2(alSaldar.reduce((s, x) => s + x.bono, 0));
    return {
        inicio, ventas, porPagar, alSaldar, alSaldarOcultas, anticiposLista,
        comisionVentas, anticipoSaldo, anticipoAplicado, anticipoSobrante: _miscomR2(anticipoSaldo - anticipoAplicado),
        comisionNeta, bonoPorPagar, porGanar, totalDebido: _miscomR2(comisionNeta + bonoPorPagar)
    };
}

// ---- Pago desde el cuadro (reutiliza los mismos modales/egresos de caja de la gestión de vendedores) ----
function _miscomVendedorSel() {
    const id = window._comisionesVendedoresState.misComVendedor;
    return StorageService.get('vendedores', []).find(v => String(v.id) === String(id)) || null;
}
function _miscomRefrescar() {
    if (document.getElementById('misComisionesContenido') && typeof renderMisComisiones === 'function') renderMisComisiones();
}
function _miscomBonoDesel() {
    const st = window._comisionesVendedoresState;
    return st.misComBonoDesel || (st.misComBonoDesel = {});
}
function _miscomToggleBono(id, on) {
    const ds = _miscomBonoDesel();
    if (on) delete ds[id]; else ds[id] = true;
    renderMisComisiones();
}
function _miscomPagarComisiones() {
    if (!(typeof _esAdmin === 'function' && _esAdmin())) return alert('Solo el administrador puede registrar pagos.');
    const v = _miscomVendedorSel();
    if (!v) return alert('Elige un vendedor.');
    // Solo ventas desde la fecha de arranque: lo anterior no se toca.
    abrirModalLiquidacionComisiones(v.id, MISCOM_FECHA_INICIO, '');
}
function _miscomPagarBonos() {
    if (!(typeof _esAdmin === 'function' && _esAdmin())) return alert('Solo el administrador puede registrar pagos.');
    const v = _miscomVendedorSel();
    if (!v) return alert('Elige un vendedor.');
    const d = _miscomCalcular(v.id);
    const ds = _miscomBonoDesel();
    const elegidas = d.porPagar.filter(x => !ds[x.id]);
    if (!elegidas.length) return alert('⚠️ Marca al menos una cuenta para pagar su bono.');
    const sel = _bonoSel();
    Object.keys(sel).forEach(k => delete sel[k]);
    elegidas.forEach(x => { sel[x.id] = true; });
    abrirModalLiquidacionBonoSaldada(v.id);
}

function _miscomSetVendedor(valor) {
    window._comisionesVendedoresState.misComVendedor = valor;
    renderMisComisiones();
}

function _miscomProductosTexto(productos) {
    const p = (Array.isArray(productos) ? productos : []).filter(Boolean);
    if (!p.length) return 'Sin detalle';
    return p.length > 2 ? `${p.slice(0, 2).join(', ')} +${p.length - 2} más` : p.join(', ');
}

function renderMisComisiones() {
    const cont = document.getElementById('misComisionesContenido');
    if (!cont) return;
    const ses = (typeof getSesion === 'function') ? getSesion() : null;
    const esAdmin = ses?.rol === 'admin';
    const vendedores = StorageService.get('vendedores', []);
    // 🔒 Solo administrador: el vendedor no ve este cuadro (ni por menú ni por URL).
    if (!esAdmin) {
        cont.innerHTML = '<p style="color:#9ca3af;text-align:center;padding:24px;">Sección disponible solo para el administrador.</p>';
        return;
    }
    const st = window._comisionesVendedoresState;
    if (!st.misComVendedor) st.misComVendedor = String((vendedores.find(v => v.activo !== false) || vendedores[0] || {}).id ?? '');
    const vendedor = vendedores.find(v => String(v.id) === String(st.misComVendedor)) || null;
    const fechaInicioTxt = _comAbonoFechaCorta(MISCOM_FECHA_INICIO);
    const selector = `<div style="margin-bottom:12px;"><label style="font-size:12px;font-weight:bold;color:#374151;">VENDEDOR</label><br>
        <select onchange="_miscomSetVendedor(this.value)" style="padding:8px;border:1px solid #d1d5db;border-radius:6px;margin-top:4px;">
          ${vendedores.map(v => `<option value="${_vendEsc(v.id)}" ${vendedor && String(v.id) === String(vendedor.id) ? 'selected' : ''}>${_vendEsc(v.nombre)}</option>`).join('')}
        </select></div>`;
    if (!vendedor) {
        cont.innerHTML = `<div style="max-width:980px;">${selector}<p style="color:#9ca3af;text-align:center;padding:24px;">No hay vendedores registrados.</p></div>`;
        return;
    }

    const d = _miscomCalcular(vendedor.id);
    const ds = _miscomBonoDesel();
    const bonosElegidos = d.porPagar.filter(x => !ds[x.id]);
    const totalBonosElegidos = _miscomR2(bonosElegidos.reduce((s, x) => s + x.bono, 0));

    const card = 'background:white;border-radius:12px;padding:16px;margin-bottom:14px;box-shadow:0 1px 4px rgba(0,0,0,0.07);';
    const th = 'padding:7px 10px;text-align:left;font-size:11px;font-weight:700;color:#6b7280;text-transform:uppercase;letter-spacing:.3px;background:#f9fafb;white-space:nowrap;';
    const thR = th.replace('text-align:left', 'text-align:right');
    const td = 'padding:9px 10px;border-bottom:1px solid #f3f4f6;font-size:13px;vertical-align:middle;';
    const tdR = td + 'text-align:right;white-space:nowrap;';
    const chip = (txt, bg, fg) => `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:bold;background:${bg};color:${fg};white-space:nowrap;">${txt}</span>`;
    const colorTipo = { Contado: ['#dcfce7', '#166534'], Crédito: ['#dbeafe', '#1e40af'], Apartado: ['#fef3c7', '#92400e'], Recuperación: ['#f3e8ff', '#6b21a8'] };
    const tabla = (cabeza, filas, pie) => `<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;"><thead><tr>${cabeza}</tr></thead><tbody>${filas}</tbody>${pie || ''}</table></div>`;
    const vacio = (txt) => `<p style="color:#9ca3af;text-align:center;padding:14px 0;margin:0;font-size:13px;">${txt}</p>`;
    const boton = (txt, color, fn) => `<button onclick="${fn}" style="margin-top:12px;padding:11px 18px;background:${color};color:white;border:none;border-radius:8px;cursor:pointer;font-weight:bold;font-size:14px;">${txt}</button>`;
    const h = (txt, sub) => `<h3 style="margin:0;color:#0f172a;font-size:16px;">${txt}</h3>${sub ? `<p style="margin:2px 0 10px;font-size:12px;color:#6b7280;">${sub}</p>` : '<div style="height:10px;"></div>'}`;

    // ---- Resumen: 4 casillas juntas ----
    const casilla = (titulo, monto, color, nota) => `<div style="flex:1 1 150px;background:rgba(255,255,255,.12);border-radius:10px;padding:10px 12px;">
        <div style="font-size:11px;opacity:.85;">${titulo}</div><div style="font-size:20px;font-weight:800;color:${color || 'white'};">${monto}</div>${nota ? `<div style="font-size:11px;opacity:.8;">${nota}</div>` : ''}</div>`;
    const hero = `<div style="background:linear-gradient(135deg,#5b21b6,#7c3aed);color:white;border-radius:14px;padding:16px;margin-bottom:14px;">
        <div style="display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
          <span style="font-size:12px;letter-spacing:.6px;opacity:.9;">💰 TE DEBEMOS HOY</span>
          <span style="font-size:36px;font-weight:900;line-height:1;">${dinero(d.totalDebido)}</span>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          ${casilla(`Comisión · ${d.ventas.length} venta(s)`, dinero(d.comisionVentas))}
          ${casilla('Anticipos recibidos', '− ' + dinero(d.anticipoAplicado), '#fecaca', d.anticiposLista.length ? `${d.anticiposLista.length} por descontar` : '')}
          ${casilla(`Bono · ${d.porPagar.length} cuenta(s) saldada(s)`, dinero(d.bonoPorPagar))}
        </div>
      </div>`;

    // ---- Anticipos por descontar (con su concepto) ----
    const seccionAnticipos = d.anticiposLista.length ? `<div style="${card}">
        ${h('💵 Anticipos por descontar', 'Dinero que ya se le entregó por adelantado; se descuenta de su comisión de ventas.')}
        ${tabla(`<th style="${th}">Fecha</th><th style="${th}">Concepto</th><th style="${th}">Salió de</th><th style="${thR}">Anticipo</th><th style="${thR}">Por descontar</th>`,
            d.anticiposLista.map(a => `<tr><td style="${td}white-space:nowrap;">${a.fecha ? _comAbonoFechaCorta(a.fecha) : '-'}</td><td style="${td}">${a.nota ? _vendEsc(a.nota) : '<span style="color:#9ca3af;">Sin concepto</span>'}</td><td style="${td}color:#6b7280;">${_vendEsc(a.cuenta || '-')}</td><td style="${tdR}">${dinero(a.monto)}</td><td style="${tdR}font-weight:bold;color:#dc2626;">${dinero(a.saldo)}</td></tr>`).join(''),
            `<tfoot><tr><td colspan="4" style="${td}font-weight:bold;">Total por descontar</td><td style="${tdR}font-weight:bold;color:#dc2626;">${dinero(d.anticipoSaldo)}</td></tr></tfoot>`)}
        ${d.anticipoSobrante > 0 ? `<p style="margin:8px 0 0;font-size:12px;color:#6b7280;">Sobran ${dinero(d.anticipoSobrante)} de anticipo: se descontarán de próximas comisiones.</p>` : ''}
      </div>` : '';

    // ---- A) Lo que vendió ----
    const filasVentas = d.ventas.map(x => {
        const [bg, fg] = colorTipo[x.tipo] || ['#e5e7eb', '#374151'];
        return `<tr>
          <td style="${td}white-space:nowrap;color:#6b7280;">${x.fecha ? _comAbonoFechaCorta(x.fecha) : '-'}</td>
          <td style="${td}font-weight:bold;color:#111827;">${_vendEsc(_miscomProductosTexto(x.productos))}${x.cancelada ? '<br>' + chip('⚠️ Venta cancelada', '#fee2e2', '#991b1b') : ''}</td>
          <td style="${td}">${_vendEsc(x.cliente)}</td>
          <td style="${td}">${chip(x.tipo, bg, fg)}</td>
          <td style="${tdR}color:#6b7280;">${dinero(x.venta)}</td>
          <td style="${tdR}font-weight:bold;color:#7c3aed;font-size:14px;">${dinero(x.comision)}</td></tr>`;
    }).join('');
    const seccionVentas = `<div style="${card}">
        ${h('🛒 Lo que vendió', `Ventas desde el ${fechaInicioTxt} cuya comisión aún no se le paga.`)}
        ${d.ventas.length ? tabla(`<th style="${th}">Fecha</th><th style="${th}">Producto</th><th style="${th}">Cliente</th><th style="${th}">Tipo</th><th style="${thR}">Venta</th><th style="${thR}">Comisión</th>`, filasVentas,
            `<tfoot><tr><td colspan="5" style="${td}font-weight:bold;">Total comisión por ventas</td><td style="${tdR}font-weight:bold;color:#7c3aed;font-size:14px;">${dinero(d.comisionVentas)}</td></tr></tfoot>`) : vacio('Sin comisiones pendientes de ventas.')}
        ${d.ventas.some(x => x.cancelada) ? '<p style="margin:8px 0 0;font-size:12px;color:#991b1b;">Hay ventas canceladas cuya comisión sigue pendiente: se incluyen en el pago. Revísalas antes de pagar.</p>' : ''}
        ${d.ventas.length ? boton(`🧮 Pagar comisión de ventas · ${dinero(d.comisionNeta)}${d.anticipoAplicado > 0 ? ' (neto de anticipos)' : ''}`, '#7c3aed', '_miscomPagarComisiones()') : ''}
      </div>`;

    // ---- B) Cuentas ya saldadas: bono por pagar ----
    const barraMini = (cobrado, total) => {
        const pct = total > 0 ? Math.max(0, Math.min(100, Math.round(cobrado / total * 100))) : 0;
        return `<div style="display:flex;align-items:center;gap:6px;"><div style="width:70px;height:6px;background:#e5e7eb;border-radius:4px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:${pct >= 100 ? '#16a34a' : '#7c3aed'};"></div></div><span style="font-size:12px;color:#6b7280;">${pct}%</span></div>`;
    };
    const filasPorPagar = d.porPagar.map(x => `<tr>
          <td style="${td}width:30px;"><input type="checkbox" ${ds[x.id] ? '' : 'checked'} onchange="_miscomToggleBono('${_vendEsc(x.id)}', this.checked)" style="width:18px;height:18px;"></td>
          <td style="${td}font-weight:bold;color:#111827;">${_bonoProductosHTML(x.articulos)}</td>
          <td style="${td}">${_vendEsc(x.cliente)}</td>
          <td style="${tdR}color:#6b7280;">${dinero(x.total)}</td>
          <td style="${td}">${barraMini(x.cobrado, x.total)}</td>
          <td style="${td}white-space:nowrap;color:#6b7280;">${x.fechaSaldada ? _comAbonoFechaCorta(x.fechaSaldada) : '-'}</td>
          <td style="${tdR}font-weight:bold;color:#16a34a;font-size:14px;">${dinero(x.bono)}</td></tr>`).join('');
    const seccionPorPagar = `<div style="${card}">
        ${h('✅ Cuentas ya saldadas · bono por pagar', 'El cliente terminó de pagar: este bono ya es suyo. Marca las que vas a pagar.')}
        ${d.porPagar.length ? tabla(`<th style="${th}"></th><th style="${th}">Producto</th><th style="${th}">Cliente</th><th style="${thR}">Venta</th><th style="${th}">Cobrado</th><th style="${th}">Saldada</th><th style="${thR}">Bono</th>`, filasPorPagar,
            `<tfoot><tr><td colspan="6" style="${td}font-weight:bold;">Total bono por pagar</td><td style="${tdR}font-weight:bold;color:#16a34a;font-size:14px;">${dinero(d.bonoPorPagar)}</td></tr></tfoot>`) : vacio('Ninguna cuenta saldada con bono pendiente.')}
        ${d.porPagar.length ? boton(`🏁 Pagar bono de ${bonosElegidos.length} cuenta(s) marcada(s) · ${dinero(totalBonosElegidos)}`, '#16a34a', '_miscomPagarBonos()') : ''}
      </div>`;

    // ---- C) Por ganar: solo cuentas casi saldadas ----
    const filasAlSaldar = d.alSaldar.map(x => `<tr>
          <td style="${td}font-weight:bold;color:#111827;">${_bonoProductosHTML(x.articulos)}</td>
          <td style="${td}">${_vendEsc(x.cliente)}</td>
          <td style="${tdR}color:#6b7280;">${dinero(x.total)}</td>
          <td style="${td}">${barraMini(x.cobrado, x.total)}</td>
          <td style="${tdR}color:#b45309;font-weight:bold;">${dinero(x.falta)}</td>
          <td style="${tdR}font-weight:bold;color:#6b7280;font-size:14px;">${dinero(x.bono)}</td></tr>`).join('');
    const seccionAlSaldar = `<div style="${card}">
        ${h('⏳ Por ganar · a punto de saldarse', 'Cuentas a las que les falta 3% o menos, o lo que valen sus dos últimos pagarés. Aún no se le debe: se paga al saldarse.')}
        ${d.alSaldar.length ? tabla(`<th style="${th}">Producto</th><th style="${th}">Cliente</th><th style="${thR}">Venta</th><th style="${th}">Cobrado</th><th style="${thR}">Falta</th><th style="${thR}">Bono</th>`, filasAlSaldar,
            `<tfoot><tr><td colspan="5" style="${td}font-weight:bold;">Bono si se saldan</td><td style="${tdR}font-weight:bold;color:#6b7280;font-size:14px;">${dinero(d.porGanar)}</td></tr></tfoot>`) : vacio('Ninguna cuenta está por saldarse todavía.')}
        ${d.alSaldarOcultas > 0 ? `<p style="margin:8px 0 0;font-size:12px;color:#9ca3af;">${d.alSaldarOcultas} cuenta(s) más siguen en etapa temprana de cobro y no se muestran.</p>` : ''}
      </div>`;

    cont.innerHTML = `<div style="max-width:980px;">${selector}${hero}${seccionAnticipos}${seccionVentas}${seccionPorPagar}${seccionAlSaldar}
      <p style="font-size:11px;color:#9ca3af;margin:6px 0 0;">Solo se cuentan ventas desde el ${fechaInicioTxt}. La comisión se paga al cerrar la venta; el bono, cuando el cliente termina de pagar su crédito.</p></div>`;
}

window.renderMisComisiones = renderMisComisiones;
window._miscomSetVendedor = _miscomSetVendedor;
window._miscomPagarComisiones = _miscomPagarComisiones;
window._miscomPagarBonos = _miscomPagarBonos;
window._miscomToggleBono = _miscomToggleBono;
window.calcularMisComisiones = _miscomCalcular;
