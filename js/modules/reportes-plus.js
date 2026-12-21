// Reportes ejecutivos de ventas y compras.
// Capa de presentacion: sobreescribe los renderizadores legacy sin tocar la captura operativa.

(function() {
    const money = (v) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(v) || 0);
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[ch]));
    const supplierKey = (v) => String(v || '').trim().toLowerCase();

    function supplierLabel(v) {
        const txt = String(v || '').trim();
        return txt || 'Sin proveedor';
    }

    function supplierOptions(selected, labels) {
        const unique = [...new Set([...catalogSupplierLabels(), ...(labels || [])].map(supplierLabel))]
            .filter(Boolean)
            .sort((a, b) => a.localeCompare(b, 'es'));
        return ['<option value="">Todos</option>']
            .concat(unique.map(label => `<option value="${esc(label)}" ${supplierKey(selected) === supplierKey(label) ? 'selected' : ''}>${esc(label)}</option>`))
            .join('');
    }

    function optionList(selected, labels, emptyLabel = 'Todos') {
        const unique = [...new Set((labels || []).map(v => String(v || '').trim()))]
            .filter(Boolean)
            .sort((a, b) => a.localeCompare(b, 'es'));
        return [`<option value="">${esc(emptyLabel)}</option>`]
            .concat(unique.map(label => `<option value="${esc(label)}" ${supplierKey(selected) === supplierKey(label) ? 'selected' : ''}>${esc(label)}</option>`))
            .join('');
    }

    function catalogSupplierLabels() {
        return arr('proveedores')
            .map(p => p.nombre || p.razonSocial || p.proveedor || p.alias || p.id || '')
            .map(v => String(v || '').trim())
            .filter(Boolean);
    }

    function supplierNameFromValue(value, maps = null) {
        const raw = String(value || '').trim();
        if (!raw) return '';
        const providerMaps = maps || productProviderMaps();
        return providerMaps.suppliersById.get(raw)
            || providerMaps.suppliersByKey.get(supplierKey(raw))
            || raw;
    }

    function productProviderMaps() {
        const products = arr('productos');
        const byId = new Map(products.map(p => [String(p.id), p]));
        const byName = new Map(products.map(p => [String(p.nombre || '').trim().toLowerCase(), p]).filter(([name]) => name));
        const suppliersById = new Map();
        const suppliersByKey = new Map();
        arr('proveedores').forEach(p => {
            const label = p.nombre || p.razonSocial || p.proveedor || p.alias || '';
            if (!label) return;
            if (p.id !== undefined && p.id !== null) suppliersById.set(String(p.id), label);
            [p.nombre, p.razonSocial, p.proveedor, p.alias].forEach(v => {
                if (v) suppliersByKey.set(supplierKey(v), label);
            });
        });
        const latest = new Map();
        arr('historialCostos').forEach(h => {
            const id = String(h.productoId || h.idProducto || '').trim();
            if (!id) return;
            const date = parseDate(h.fecha || h.fechaISO || h.createdAt || 0).getTime() || 0;
            const prev = latest.get(id);
            if (!prev || date >= prev.date) {
                latest.set(id, {
                    date,
                    label: supplierNameFromValue(h.proveedorNombre || h.proveedor || h.proveedorId || '', { suppliersById, suppliersByKey })
                });
            }
        });
        return { byId, byName, latest, suppliersById, suppliersByKey };
    }

    function itemSupplierLabel(item = {}, maps = productProviderMaps()) {
        const direct = item.proveedorNombre || item.proveedor || item.supplier || item.nombreProveedor;
        if (direct) return supplierLabel(supplierNameFromValue(direct, maps));
        const id = String(item.productoId || item.idProducto || item.id || '').trim();
        const name = String(item.nombre || item.productoNombre || '').trim().toLowerCase();
        const product = (id && maps.byId.get(id)) || (name && maps.byName.get(name));
        const fromProduct = product?.proveedorNombre || product?.proveedor || product?.proveedorId;
        if (fromProduct) return supplierLabel(supplierNameFromValue(fromProduct, maps));
        const historyId = id || (product?.id ? String(product.id) : '');
        const fromHistory = historyId ? maps.latest.get(historyId)?.label : '';
        return supplierLabel(supplierNameFromValue(fromHistory, maps));
    }

    function itemProduct(item = {}, maps = productProviderMaps()) {
        const id = String(item.productoId || item.idProducto || item.id || '').trim();
        const name = String(item.nombre || item.productoNombre || item.producto || '').trim().toLowerCase();
        return (id && maps.byId.get(id)) || (name && maps.byName.get(name)) || null;
    }

    // Costo de un articulo de venta, en cascada:
    // 1) costo registrado directamente en el articulo de la venta
    // 2) costo del producto en catalogo
    // 3) el mas alto del historial de costos del producto
    // 4) el de la compra/recepcion mas reciente (via _invCostoHistoricoProducto en inventario.js)
    function resolverCostoItem(item = {}, maps = productProviderMaps()) {
        const directo = Number(item.costoUnitario || item.costo || item.precioCompra || 0) || 0;
        if (directo > 0) return { costo: directo, estimado: false, fuente: 'registrado' };

        const producto = itemProduct(item, maps) || {};
        const costoProducto = Number(producto.costo || producto.precioCompra || producto.costoPromedio || 0) || 0;
        if (costoProducto > 0) return { costo: costoProducto, estimado: true, fuente: 'catalogo' };

        const productoId = String(item.productoId || item.idProducto || item.id || producto.id || '').trim();
        if (productoId) {
            const historicos = arr('historialCostos')
                .filter(h => String(h.productoId || h.idProducto || '') === productoId)
                .map(h => Number(h.precioCompra || h.costoNuevo || h.costo || h.nuevo || 0))
                .filter(c => Number.isFinite(c) && c > 0);
            if (historicos.length) return { costo: Math.max(...historicos), estimado: true, fuente: 'historial' };

            if (typeof window._invCostoHistoricoProducto === 'function') {
                const reciente = Number(window._invCostoHistoricoProducto(productoId)) || 0;
                if (reciente > 0) return { costo: reciente, estimado: true, fuente: 'compra_reciente' };
            }
        }
        return { costo: 0, estimado: false, fuente: null };
    }

    const FUENTE_COSTO_LABEL = {
        catalogo: 'Costo de catalogo',
        historial: 'Maximo del historial',
        compra_reciente: 'Ultima compra'
    };

    function itemCategoryLabel(item = {}, maps = productProviderMaps()) {
        const product = itemProduct(item, maps);
        return String(item.categoria || item.category || product?.categoria || product?.category || '').trim();
    }

    function itemSubcategoryLabel(item = {}, maps = productProviderMaps()) {
        const product = itemProduct(item, maps);
        return String(item.subcategoria || item.subcategory || product?.subcategoria || product?.subcategory || '').trim();
    }

    function productCategoryLabels() {
        return arr('productos').map(p => p.categoria || p.category || '').filter(Boolean);
    }

    function productSubcategoryLabels(category = '') {
        return arr('productos')
            .filter(p => !category || supplierKey(p.categoria || p.category) === supplierKey(category))
            .map(p => p.subcategoria || p.subcategory || '')
            .filter(Boolean);
    }

    function rowsForCategoryOptions(rows, category = '') {
        const rowSource = rows || [];
        const categories = rowSource.flatMap(r => r.categories || []);
        const subcategories = rowSource
            .filter(r => !category || (r.categories || []).some(c => supplierKey(c) === supplierKey(category)))
            .flatMap(r => r.subcategories || []);
        return {
            categories: [...productCategoryLabels(), ...categories],
            subcategories: [...productSubcategoryLabels(category), ...subcategories]
        };
    }

    function saleSuppliers(items = [], maps = productProviderMaps()) {
        const labels = items.map(item => itemSupplierLabel(item, maps)).filter(label => supplierKey(label) && supplierKey(label) !== 'sin proveedor');
        return [...new Set(labels)].sort((a, b) => a.localeCompare(b, 'es'));
    }

    function arr(key) {
        const val = StorageService.get(key, []);
        let lista = Array.isArray(val) ? val : (Array.isArray(window[key]) ? window[key] : []);
        
        if (key === 'cuentasPorPagar') {
            return lista.map(cxp => {
                if (cxp.origenConsignacion || String(cxp.folioOrigen).startsWith('RCON-')) {
                    let clonDeuda = { ...cxp };
                    if (clonDeuda.vencimientoIso) {
                        clonDeuda.vencimiento = clonDeuda.vencimientoIso.substring(0, 10);
                    }
                    return clonDeuda;
                }
                return cxp;
            });
        }
        return lista;
    }

    function parseDate(value) {
        if (!value) return new Date(0);
        if (value instanceof Date) return isNaN(value.getTime()) ? new Date(0) : value;
        if (typeof value === 'number') return new Date(value);
        const raw = String(value).trim();
        if (!raw) return new Date(0);
        if (window.parseFechaMXOrNull) {
            try {
                const d = window.parseFechaMXOrNull(raw);
                if (d instanceof Date && !isNaN(d.getTime())) return d;
            } catch (e) {}
        }
        if (window.parseFechaMX) {
            try {
                const d = window.parseFechaMX(raw);
                if (d instanceof Date && !isNaN(d.getTime())) return d;
            } catch (e) {}
        }
        const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), 12);
        const mx = raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
        if (mx) return new Date(Number(mx[3]), Number(mx[2]) - 1, Number(mx[1]), 12);
        const d = new Date(raw);
        return isNaN(d.getTime()) ? new Date(0) : d;
    }

    function dateLabel(d, fallback) {
        if (!(d instanceof Date) || isNaN(d.getTime()) || d.getFullYear() < 2000) return fallback || '-';
        if (window.formatearFechaVistaMX) return window.formatearFechaVistaMX(d, { fallback: fallback || '-' });
        return window.formatearFechaCortaMX ? window.formatearFechaCortaMX(d) : d.toLocaleDateString('es-MX');
    }

    function kpi(title, value, color, foot = '') {
        return `<div style="background:white;border:1px solid #e2e8f0;border-left:4px solid ${color};border-radius:8px;padding:15px;min-width:0;">
            <div style="font-size:11px;font-weight:900;color:#64748b;text-transform:uppercase;">${title}</div>
            <div style="font-size:23px;font-weight:900;color:${color};margin-top:5px;overflow-wrap:anywhere;">${value}</div>
            ${foot ? `<div style="font-size:12px;color:#64748b;margin-top:4px;">${foot}</div>` : ''}
        </div>`;
    }

    function reportTarget(appId, viewId) {
        const app = document.getElementById(appId);
        const view = document.getElementById(viewId);
        const visible = view && view.style.display !== 'none' && !view.classList.contains('oculto');
        if (visible) return app || view;
        return document.getElementById('contenidoReporte') || app || view;
    }

    function badge(text, bg, color) {
        return `<span style="display:inline-flex;padding:4px 9px;border-radius:999px;background:${bg};color:${color};font-size:11px;font-weight:900;">${esc(text)}</span>`;
    }

    function bars(items, total, color, onClick = null) {
        if (!items.length) return `<div style="padding:16px;text-align:center;color:#94a3b8;">Sin datos suficientes.</div>`;
        return items.map((it, idx) => {
            const pct = total > 0 ? Math.max(4, (it.value / total) * 100) : 0;
            const events = onClick
                ? ` onclick="${onClick}('${esc(it.name).replace(/'/g, "\\'")}')" onmouseover="this.style.background='#f8fafc'" onmouseout="this.style.background='transparent'"`
                : '';
            return `<div style="display:grid;grid-template-columns:24px 1fr auto;gap:10px;align-items:center;padding:8px 10px;border-bottom:1px solid #f1f5f9;${onClick ? 'cursor:pointer;border-radius:6px;transition:background .12s;' : ''}"${events} title="${onClick ? 'Clic para filtrar por ' + esc(it.name) : ''}">
                <div style="font-weight:900;color:#94a3b8;">${idx + 1}</div>
                <div>
                    <div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;font-weight:800;color:#0f172a;">
                        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.name)}</span>
                        <span style="color:#64748b;">${esc(it.meta || '')}</span>
                    </div>
                    <div style="height:7px;background:#e2e8f0;border-radius:999px;overflow:hidden;margin-top:5px;">
                        <div style="height:100%;width:${pct}%;background:${color};border-radius:999px;"></div>
                    </div>
                </div>
                <div style="font-size:13px;font-weight:900;color:${color};">${money(it.value)}</div>
            </div>`;
        }).join('');
    }

    function statBars(items, formatFn, color) {
        if (!items.length) return `<div style="padding:16px;text-align:center;color:#94a3b8;">Sin datos suficientes.</div>`;
        const max = Math.max(...items.map(i => i.value), 1);
        return items.map((it, idx) => {
            const pct = Math.max(4, (it.value / max) * 100);
            return `<div style="display:grid;grid-template-columns:24px 1fr auto;gap:10px;align-items:center;padding:8px 10px;border-bottom:1px solid #f1f5f9;">
                <div style="font-weight:900;color:#94a3b8;">${idx + 1}</div>
                <div>
                    <div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;font-weight:800;color:#0f172a;">
                        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.name)}</span>
                        <span style="color:#64748b;">${esc(it.meta || '')}</span>
                    </div>
                    <div style="height:7px;background:#e2e8f0;border-radius:999px;overflow:hidden;margin-top:5px;">
                        <div style="height:100%;width:${pct}%;background:${color};border-radius:999px;"></div>
                    </div>
                </div>
                <div style="font-size:13px;font-weight:900;color:${color};">${formatFn(it.value)}</div>
            </div>`;
        }).join('');
    }

    function activeFilterChips(filters, specs, rendererName) {
        const chips = specs
            .filter(spec => String(filters[spec.key] || '').trim())
            .map(spec => {
                const raw = String(filters[spec.key] || '').trim();
                const label = spec.options?.[raw] || raw;
                return `<button type="button" onclick="window._rplusClearFilter('${esc(spec.id)}','${esc(rendererName)}')" title="Quitar filtro" style="display:inline-flex;align-items:center;gap:6px;border:1px solid #cbd5e1;background:#f8fafc;color:#334155;border-radius:999px;padding:6px 10px;font-size:12px;font-weight:800;cursor:pointer;"><span>${esc(spec.label)}: ${esc(label)}</span><span style="color:#64748b;">x</span></button>`;
            });
        if (!chips.length) return '';
        return `<div style="display:flex;gap:8px;flex-wrap:wrap;margin:-6px 0 16px;">${chips.join('')}</div>`;
    }

    window._rvFiltrarPorMes = function(key) {
        const [y, m] = String(key).split('-').map(Number);
        if (!y || !m) return;
        const desde = `${y}-${String(m).padStart(2, '0')}-01`;
        const ultimoDia = new Date(y, m, 0).getDate();
        const hasta = `${y}-${String(m).padStart(2, '0')}-${String(ultimoDia).padStart(2, '0')}`;
        if (document.getElementById('rvFechaDesde')) document.getElementById('rvFechaDesde').value = desde;
        if (document.getElementById('rvFechaHasta')) document.getElementById('rvFechaHasta').value = hasta;
        window.renderReporteVentas();
    };

    window._rvFiltrarPorTexto = function(texto) {
        if (document.getElementById('rvBusqueda')) document.getElementById('rvBusqueda').value = texto;
        window.renderReporteVentas();
    };

    window._rvFiltrarPorMetodo = function(metodo) {
        if (document.getElementById('rvMetodo')) document.getElementById('rvMetodo').value = metodo;
        window.renderReporteVentas();
    };

    window._rplusClearFilter = function(id, rendererName) {
        const el = document.getElementById(id);
        if (el) el.value = '';
        if (rendererName && typeof window[rendererName] === 'function') window[rendererName]();
    };

    function groupTop(list, keyFn, valueFn, metaFn) {
        const map = new Map();
        list.forEach(item => {
            const key = keyFn(item) || 'Sin dato';
            const row = map.get(key) || { name: key, value: 0, count: 0, metaRaw: 0 };
            row.value += Number(valueFn(item) || 0);
            row.count += 1;
            row.metaRaw += metaFn ? Number(metaFn(item) || 0) : 0;
            map.set(key, row);
        });
        return [...map.values()].sort((a, b) => b.value - a.value).slice(0, 5);
    }

    function chartByMonth(rows, valueFn, colorA, colorB, options = {}) {
        const { onClick = null, extraFn = null, extraLabel = '' } = options;
        const byMonth = new Map();
        rows.forEach(row => {
            if (!(row.date instanceof Date) || isNaN(row.date.getTime()) || row.date.getFullYear() < 2000) return;
            const key = `${row.date.getFullYear()}-${String(row.date.getMonth() + 1).padStart(2, '0')}`;
            const current = byMonth.get(key) || { total: 0, extra: 0, label: new Intl.DateTimeFormat('es-MX', { month: 'short' }).format(row.date) };
            current.total += Number(valueFn(row) || 0);
            if (extraFn) current.extra += Number(extraFn(row) || 0);
            byMonth.set(key, current);
        });
        const months = [...byMonth.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-8);
        const max = Math.max(1, ...months.map(([, m]) => m.total));
        const barsHtml = months.length ? months.map(([key, m]) => {
            const tooltip = extraFn ? `${key}: ${money(m.total)} | ${extraLabel}: ${money(m.extra)}` : `${key}: ${money(m.total)}`;
            const clickable = onClick ? `cursor:pointer;` : '';
            const events = onClick
                ? ` onclick="${onClick}('${key}')" onmouseover="this.style.filter='brightness(1.15)'" onmouseout="this.style.filter='none'"`
                : '';
            return `<div title="${esc(tooltip)}" style="flex:1;min-width:36px;height:${Math.max(10, (m.total / max) * 160)}px;background:linear-gradient(180deg,${colorA},${colorB});border-radius:6px 6px 2px 2px;color:white;font-size:10px;font-weight:900;display:flex;align-items:flex-start;justify-content:center;padding-top:5px;transition:filter .12s;${clickable}"${events}>${money(m.total).replace('.00','')}</div>`;
        }).join('') : `<div style="width:100%;align-self:center;text-align:center;color:#94a3b8;">Sin datos en el rango seleccionado.</div>`;
        const labels = months.map(([, m]) => `<div style="flex:1;min-width:36px;text-align:center;font-size:11px;color:#64748b;text-transform:uppercase;">${m.label}</div>`).join('');
        return `<div style="display:flex;align-items:flex-end;gap:6px;height:180px;padding:0 10px;">${barsHtml}</div><div style="display:flex;gap:6px;padding:4px 10px;margin-top:4px;">${labels}</div>`;
    }

    function saleItems(v) {
        const items = v.articulos || v.datosVenta?.articulos || [];
        return Array.isArray(items) ? items : (Array.isArray(items?.data) ? items.data : []);
    }

    function saleLiveBalance(folio, method, v, source) {
        const fallback = method === 'credito'
            ? Number(v.saldoAFinanciar || v.saldoActual || v.datosVenta?.saldoPendiente || v.args?.[3] || 0) || 0
            : method === 'apartado'
                ? Number(v.saldoAFinanciar || v.saldoPendiente || v.datosVenta?.saldoPendiente || v.args?.[3] || 0) || 0
                : 0;
        if (source !== 'registrada') return fallback;
        if (method === 'credito') {
            if (typeof window._calcularEstadoCuenta === 'function') {
                const estado = window._calcularEstadoCuenta(folio);
                if (estado) return Number(estado.saldoTotal || 0) || 0;
            }
            const cxc = arr('cuentasPorCobrar').find(c => String(c.folio || '') === String(folio));
            return Number(cxc?.saldoActual ?? fallback) || 0;
        }
        if (method === 'apartado') {
            const ap = arr('apartados').find(a => String(a.folio || '') === String(folio));
            return Number(ap?.saldoPendiente ?? fallback) || 0;
        }
        return fallback;
    }

    function normalizeSale(v, source, index = null, providerMaps = productProviderMaps()) {
        const items = saleItems(v);
        const dateRaw = v.fechaVenta || v.fechaIso || v.fecha || v.datosVenta?.fechaIso || v.args?.[7] || '';
        const date = parseDate(dateRaw);
        const itemTotal = items.reduce((s, a) => s + ((Number(a.precioContado || a.precio || 0) || 0) * (Number(a.cantidad || 1) || 1)), 0);
        // 🛡️ totalMerch/totalDoc: se resuelven con el motor compartido
        // (window._rrcTotalesVenta) para que nunca puedan divergir de lo que
        // calculan el Reporte de Ventas y el Cubo de Ventas.
        const totalesCompartidos = (typeof window._rrcTotalesVenta === 'function') ? window._rrcTotalesVenta(v) : null;
        const totalMerch = totalesCompartidos ? totalesCompartidos.totalMercancia
            : Number(v.totalMercancia || v.totalContadoOriginal || v.importeApartado || itemTotal || v.totalVenta || v.total || v.args?.[1] || 0) || 0;
        const costoResuelto = items.map(a => resolverCostoItem(a, providerMaps));
        const cost = items.reduce((s, a, i) => s + costoResuelto[i].costo * (Number(a.cantidad || 1) || 1), 0);
        const costEstimated = costoResuelto.some(r => r.estimado);
        const costSources = [...new Set(costoResuelto.filter(r => r.estimado && r.fuente).map(r => r.fuente))];
        const method = String(v.metodoPago || v.metodo || v.datosVenta?.metodo || v.args?.[0] || 'contado').toLowerCase();
        const folio = v.folio || v.datosVenta?.folio || v.args?.[5] || '-';
        const suppliers = saleSuppliers(items, providerMaps);
        const categories = [...new Set(items.map(item => itemCategoryLabel(item, providerMaps)).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'es'));
        const subcategories = [...new Set(items.map(item => itemSubcategoryLabel(item, providerMaps)).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'es'));
        const totalDoc = totalesCompartidos ? totalesCompartidos.totalDocumento
            : Number(v.total || v.totalVenta || v.datosVenta?.total || v.args?.[1] || totalMerch || 0) || 0;
        const profit = cost > 0 ? Math.max(0, totalMerch - cost) : 0;
        // 🛡️ Interés/recargo por crédito: se resuelve con el motor
        // compartido (window._rrcInteres, en reportes-rentabilidad-cartera.js)
        // — la misma fórmula que usan el Reporte de Ventas y el Cubo de
        // Ventas, para que el número nunca pueda desviarse entre reportes.
        const financialInterest = (typeof window._rrcInteres === 'function')
            ? window._rrcInteres(totalDoc, totalMerch)
            : Math.max(0, totalDoc - totalMerch);
        const financialProfit = (typeof window._rrcUtilidadTotal === 'function')
            ? window._rrcUtilidadTotal(profit, financialInterest)
            : profit + financialInterest;
        return {
            raw: v,
            index,
            source,
            folio,
            date,
            dateText: dateLabel(date, v.fecha || v.datosVenta?.fecha || '-'),
            customer: typeof window.resolverNombreCliente === 'function'
                ? window.resolverNombreCliente(v, v.clienteNombre || v.cliente?.nombre || v.datosVenta?.cliente?.nombre || 'Publico general')
                : (v.clienteNombre || v.cliente?.nombre || v.datosVenta?.cliente?.nombre || 'Publico general'),
            method,
            totalMerch,
            totalDoc,
            downPayment: Number(v.enganche || v.engancheRecibido || v.datosVenta?.enganche || v.args?.[2] || 0) || 0,
            initialCollected: Number(v.montoIngresoInicial ?? 0) || 0,
            account: v.cuentaReceptora || v.cuentaId || v.etiquetaCuenta || v.datosVenta?.cuentaReceptora || '',
            balance: saleLiveBalance(folio, method, v, source),
            items,
            units: items.reduce((s, a) => s + (Number(a.cantidad || 1) || 1), 0),
            cost,
            costEstimated,
            costSources,
            profit,
            financialInterest,
            financialProfit,
            seller: v.vendedor || v.vendedorNombre || v.vendedorSeleccionado?.nombre || '',
            suppliers,
            categories,
            subcategories,
            status: source === 'cuarentena' ? 'En boveda' : (v.estado || v.estatus || 'Registrada')
        };
    }

    function filteredSales() {
        const filters = {
            q: String(document.getElementById('rvBusqueda')?.value || '').trim().toLowerCase(),
            from: document.getElementById('rvFechaDesde')?.value || '',
            to: document.getElementById('rvFechaHasta')?.value || '',
            method: document.getElementById('rvMetodo')?.value || '',
            supplier: document.getElementById('rvProveedor')?.value || '',
            category: document.getElementById('rvCategoria')?.value || '',
            subcategory: document.getElementById('rvSubcategoria')?.value || '',
            status: document.getElementById('rvEstado')?.value || 'activas',
            order: document.getElementById('rvOrden')?.value || 'fecha_desc'
        };
        window._rplusVentaFiltros = filters;
        const fromD = filters.from ? (window.fechaInicioDiaMX ? window.fechaInicioDiaMX(filters.from) : new Date(filters.from + 'T00:00:00')) : null;
        const toD = filters.to ? (window.fechaFinDiaMX ? window.fechaFinDiaMX(filters.to) : new Date(filters.to + 'T23:59:59')) : null;
        const providerMaps = productProviderMaps();
        const rows = [
            ...arr('ventasRegistradas').map(v => normalizeSale(v, 'registrada', null, providerMaps)),
            ...arr('ventasPendientes').filter(_esSolicitudBovedaPendiente).map((v, i) => normalizeSale(v, 'cuarentena', i, providerMaps))
        ];
        return rows
            .filter(v => !filters.method || v.method === filters.method)
            .filter(v => !filters.supplier || v.suppliers.some(s => supplierKey(s) === supplierKey(filters.supplier)))
            .filter(v => !filters.category || v.categories.some(c => supplierKey(c) === supplierKey(filters.category)))
            .filter(v => !filters.subcategory || v.subcategories.some(s => supplierKey(s) === supplierKey(filters.subcategory)))
            .filter(v => {
                const canceled = String(v.status || '').toLowerCase().includes('cancel');
                if (filters.status === 'todas') return true;
                if (filters.status === 'canceladas') return canceled;
                if (filters.status === 'boveda') return v.source === 'cuarentena';
                if (filters.status === 'registradas') return v.source === 'registrada' && !canceled;
                return v.source === 'registrada' && !canceled;
            })
            .filter(v => v.date instanceof Date && !isNaN(v.date.getTime()) && v.date.getFullYear() >= 1990)
            .filter(v => !fromD || v.date >= fromD)
            .filter(v => !toD || v.date <= toD)
            .filter(v => !filters.q || `${v.folio} ${v.customer} ${v.seller} ${v.suppliers.join(' ')} ${v.categories.join(' ')} ${v.subcategories.join(' ')} ${v.method} ${v.status} ${v.items.map(a => a.nombre || a.productoNombre || '').join(' ')}`.toLowerCase().includes(filters.q))
            .sort((a, b) => {
                if (filters.order === 'fecha_asc') return a.date - b.date;
                if (filters.order === 'total_desc') return b.totalMerch - a.totalMerch;
                if (filters.order === 'total_asc') return a.totalMerch - b.totalMerch;
                if (filters.order === 'cliente') return a.customer.localeCompare(b.customer, 'es');
                if (filters.order === 'metodo') return a.method.localeCompare(b.method, 'es');
                return b.date - a.date;
            });
    }

    function detalleItemRow(item, maps) {
        const cantidad = Number(item.cantidad || item.cant || 1) || 1;
        const precioUnit = Number(item.precioContado || item.precio || 0) || 0;
        const subtotal = precioUnit * cantidad;
        const { costo: costoUnit, estimado, fuente } = resolverCostoItem(item, maps);
        const costoTotal = costoUnit * cantidad;
        const utilidad = costoUnit > 0 ? Math.max(0, subtotal - costoTotal) : null;
        const nombre = item.nombre || item.productoNombre || 'Producto';
        const proveedor = itemSupplierLabel(item, maps);
        const categoria = itemCategoryLabel(item, maps);
        return `<tr style="border-bottom:1px solid #f1f5f9;">
            <td style="padding:9px;">${esc(nombre)}${(proveedor && proveedor !== 'Sin proveedor') || categoria ? `<br><small style="color:#64748b;">${[proveedor !== 'Sin proveedor' ? proveedor : '', categoria].filter(Boolean).map(esc).join(' · ')}</small>` : ''}</td>
            <td style="padding:9px;text-align:center;">${cantidad}</td>
            <td style="padding:9px;text-align:right;">${money(precioUnit)}</td>
            <td style="padding:9px;text-align:right;font-weight:800;">${money(subtotal)}</td>
            <td style="padding:9px;text-align:right;color:#64748b;">${costoUnit > 0 ? `${money(costoTotal)}${estimado ? `<br><small style="color:#b45309;">${esc(FUENTE_COSTO_LABEL[fuente] || 'Estimado')}</small>` : ''}` : '-'}</td>
            <td style="padding:9px;text-align:right;color:#0f766e;font-weight:800;">${utilidad !== null ? money(utilidad) : '-'}</td>
        </tr>`;
    }

    window._rvAbrirDetalle = function(source, folio, index) {
        const providerMaps = productProviderMaps();
        let raw = null;
        let v = null;
        if (source === 'cuarentena') {
            const pendientes = arr('ventasPendientes');
            raw = index !== null && index !== undefined && index >= 0 ? pendientes[index] : null;
            v = raw ? normalizeSale(raw, 'cuarentena', index, providerMaps) : null;
        } else {
            raw = arr('ventasRegistradas').find(x => String(x.folio || '') === String(folio));
            v = raw ? normalizeSale(raw, 'registrada', null, providerMaps) : null;
        }
        if (!v) return;

        document.querySelector('[data-modal="detalle-venta"]')?.remove();
        const estadoBadge = String(v.status).toLowerCase().includes('cancel') ? badge(v.status, '#fee2e2', '#991b1b') : badge(v.status, '#e0f2fe', '#075985');
        const origenBadge = v.source === 'cuarentena' ? badge('Boveda', '#fff7ed', '#c2410c') : badge('Registrada', '#ecfdf5', '#047857');
        const itemsHtml = v.items.length
            ? v.items.map(a => detalleItemRow(a, providerMaps)).join('')
            : `<tr><td colspan="6" style="padding:14px;text-align:center;color:#94a3b8;">Sin articulos registrados.</td></tr>`;
        const margenTxt = v.cost > 0 && v.totalMerch > 0 ? `${money(v.profit)} (${((v.profit / v.totalMerch) * 100).toFixed(1)}%)` : 'Sin costo registrado';
        const fuentesTxt = v.costSources.map(f => FUENTE_COSTO_LABEL[f] || f).join(', ');
        const margenFoot = v.cost > 0 && v.costEstimated ? `Costo estimado: ${fuentesTxt}` : '';
        const financieraFoot = v.financialInterest > 0 ? `Mercancia ${money(v.profit)} + interes ${money(v.financialInterest)}` : 'Sin interes de credito en esta venta';
        const cobradoLabel = v.method === 'credito' || v.method === 'apartado' ? 'Enganche/anticipo' : 'Cobrado';
        const cobradoValor = v.initialCollected || (['contado', 'transferencia'].includes(v.method) ? v.totalMerch : v.downPayment);

        const html = `
        <div data-modal="detalle-venta" style="position:fixed;inset:0;background:rgba(15,23,42,0.82);z-index:10000;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:24px;">
            <div style="background:white;border-radius:14px;width:100%;max-width:760px;padding:24px;box-shadow:0 25px 60px rgba(0,0,0,0.35);">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:14px;">
                    <div>
                        <h2 style="margin:0;color:#0f172a;">Venta ${esc(v.folio)}</h2>
                        <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">${origenBadge}${estadoBadge}${badge(v.method, '#f1f5f9', '#334155')}</div>
                    </div>
                    <button onclick="document.querySelector('[data-modal=&quot;detalle-venta&quot;]')?.remove()" style="border:none;background:#f1f5f9;color:#334155;border-radius:8px;padding:8px 12px;font-weight:900;cursor:pointer;">Cerrar</button>
                </div>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px;margin-bottom:16px;font-size:13px;color:#334155;">
                    <div><strong style="display:block;color:#64748b;font-size:11px;text-transform:uppercase;">Cliente</strong>${esc(v.customer)}</div>
                    <div><strong style="display:block;color:#64748b;font-size:11px;text-transform:uppercase;">Fecha</strong>${esc(v.dateText)}</div>
                    <div><strong style="display:block;color:#64748b;font-size:11px;text-transform:uppercase;">Vendedor</strong>${esc(v.seller || '-')}</div>
                    <div><strong style="display:block;color:#64748b;font-size:11px;text-transform:uppercase;">Cuenta</strong>${esc(v.account || '-')}</div>
                </div>
                <h3 style="margin:0 0 8px;font-size:14px;color:#0f172a;">Articulos</h3>
                <div style="overflow-x:auto;margin-bottom:16px;">
                    <table style="width:100%;border-collapse:collapse;min-width:520px;font-size:13px;">
                        <thead><tr style="background:#f8fafc;text-align:left;color:#334155;">
                            <th style="padding:9px;">Producto</th><th style="padding:9px;text-align:center;">Cant.</th><th style="padding:9px;text-align:right;">Precio</th><th style="padding:9px;text-align:right;">Subtotal</th><th style="padding:9px;text-align:right;">Costo</th><th style="padding:9px;text-align:right;">Utilidad</th>
                        </tr></thead>
                        <tbody>${itemsHtml}</tbody>
                    </table>
                </div>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;">
                    ${kpi('Total mercancia', money(v.totalMerch), '#2563eb')}
                    ${kpi('Total documento', money(v.totalDoc), '#0f172a')}
                    ${kpi('Costo', v.cost > 0 ? money(v.cost) : 'Sin costo', '#64748b')}
                    ${kpi('Utilidad bruta', margenTxt, '#0f766e', margenFoot)}
                    ${kpi('Interes de credito', v.financialInterest > 0 ? money(v.financialInterest) : '$0.00', '#f59e0b')}
                    ${kpi('Utilidad financiera', money(v.financialProfit), '#7c3aed', financieraFoot)}
                    ${kpi(cobradoLabel, money(cobradoValor), '#16a34a')}
                    ${kpi('Saldo', v.balance > 0 ? money(v.balance) : 'Liquidada', v.balance > 0 ? '#dc2626' : '#94a3b8')}
                </div>
            </div>
        </div>`;
        document.body.insertAdjacentHTML('beforeend', html);
    };

    window.renderReporteVentas = function() {
        const app = reportTarget('reporteVentasApp', 'reporte-ventas');
        if (!app) return;
        const rows = filteredSales();
        const active = rows.filter(v => v.source === 'registrada' && !String(v.status).toLowerCase().includes('cancel'));
        const total = active.reduce((s, v) => s + v.totalMerch, 0);
        const docTotal = active.reduce((s, v) => s + v.totalDoc, 0);
        const collected = active.reduce((s, v) => s + (v.initialCollected || (['contado', 'transferencia'].includes(v.method) ? v.totalMerch : v.downPayment)), 0);
        const credit = active.filter(v => v.method === 'credito').reduce((s, v) => s + v.balance, 0);
        const cost = active.reduce((s, v) => s + v.cost, 0);
        const profit = active.reduce((s, v) => s + v.profit, 0);
        const financialInterest = active.reduce((s, v) => s + v.financialInterest, 0);
        const financialProfit = active.reduce((s, v) => s + v.financialProfit, 0);
        const units = active.reduce((s, v) => s + v.units, 0);
        const avg = active.length ? total / active.length : 0;
        const margin = cost > 0 && total > 0 ? (profit / total) * 100 : 0;
        const financialMargin = docTotal > 0 ? (financialProfit / docTotal) * 100 : 0;
        const inVault = arr('ventasPendientes')
            .filter(_esSolicitudBovedaPendiente)
            .filter(v => !String(v.estado || v.estatus || '').toLowerCase().includes('cancel')).length;
        const canceled = arr('ventasRegistradas')
            .filter(v => String(v.estado || v.estatus || '').toLowerCase().includes('cancel')).length;

        const topCustomers = groupTop(active, v => v.customer, v => v.totalMerch).map(x => ({ name: x.name, value: x.value, meta: `${x.count} venta(s)` }));
        const topSellers = groupTop(active, v => v.seller || 'Sin vendedor', v => v.totalMerch).map(x => ({ name: x.name, value: x.value, meta: `${x.count} venta(s)` }));
        const saleProviderMaps = productProviderMaps();
        const allSaleRows = [
            ...arr('ventasRegistradas').map(v => normalizeSale(v, 'registrada', null, saleProviderMaps)),
            ...arr('ventasPendientes').filter(_esSolicitudBovedaPendiente).map((v, i) => normalizeSale(v, 'cuarentena', i, saleProviderMaps))
        ];
        const saleFilterState = window._rplusVentaFiltros || {};
        const supplierSelectVentas = supplierOptions(saleFilterState.supplier || '', allSaleRows.flatMap(v => v.suppliers || []));
        const saleCategoryOptions = rowsForCategoryOptions(allSaleRows, saleFilterState.category || '');
        const categorySelectVentas = optionList(saleFilterState.category || '', saleCategoryOptions.categories, 'Todas');
        const subcategorySelectVentas = optionList(saleFilterState.subcategory || '', saleCategoryOptions.subcategories, 'Todas');
        const ventaChips = activeFilterChips(saleFilterState, [
            { key: 'q', id: 'rvBusqueda', label: 'Buscar' },
            { key: 'from', id: 'rvFechaDesde', label: 'Desde' },
            { key: 'to', id: 'rvFechaHasta', label: 'Hasta' },
            { key: 'supplier', id: 'rvProveedor', label: 'Proveedor' },
            { key: 'category', id: 'rvCategoria', label: 'Categoria' },
            { key: 'subcategory', id: 'rvSubcategoria', label: 'Subcategoria' },
            { key: 'method', id: 'rvMetodo', label: 'Metodo', options: { contado: 'Contado', transferencia: 'Transferencia', credito: 'Credito', apartado: 'Apartado' } }
        ], 'renderReporteVentas');
        const productMap = new Map();
        active.forEach(v => v.items.forEach(a => {
            const name = a.nombre || a.productoNombre || 'Producto';
            const qty = Number(a.cantidad || 1) || 1;
            const value = (Number(a.precioContado || a.precio || 0) || 0) * qty;
            const cur = productMap.get(name) || { name, value: 0, qty: 0 };
            cur.value += value; cur.qty += qty; productMap.set(name, cur);
        }));
        const topProducts = [...productMap.values()].sort((a, b) => b.value - a.value).slice(0, 5).map(x => ({ name: x.name, value: x.value, meta: `${x.qty} pza(s)` }));

        const methodBars = ['contado', 'transferencia', 'credito', 'apartado'].map(m => {
            const value = active.filter(v => v.method === m).reduce((s, v) => s + v.totalMerch, 0);
            const pct = total > 0 ? Math.round(value / total * 100) : 0;
            return `<div style="padding:9px 6px;border-bottom:1px solid #f1f5f9;cursor:pointer;border-radius:6px;transition:background .12s;" onclick="window._rvFiltrarPorMetodo('${m}')" onmouseover="this.style.background='#f8fafc'" onmouseout="this.style.background='transparent'" title="Clic para filtrar por ${esc(m)}">
                <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:800;color:#334155;"><span>${badge(m, '#f1f5f9', '#334155')}</span><span>${money(value)} (${pct}%)</span></div>
                <div style="height:8px;background:#e2e8f0;border-radius:999px;overflow:hidden;margin-top:7px;"><div style="width:${pct}%;height:100%;background:#0f766e;"></div></div>
            </div>`;
        }).join('');

        const table = rows.length ? `<table style="width:100%;border-collapse:collapse;min-width:1180px;">
            <thead><tr style="background:#f8fafc;color:#334155;text-align:left;">
                <th style="padding:12px;">Cliente</th><th style="padding:12px;">Estado</th><th style="padding:12px;">Fecha</th><th style="padding:12px;">Proveedor</th><th style="padding:12px;">Metodo</th><th style="padding:12px;">Articulos</th><th style="padding:12px;text-align:center;">Pzas</th><th style="padding:12px;text-align:right;">Venta</th><th style="padding:12px;text-align:right;">Utilidad</th><th style="padding:12px;text-align:right;">Cobrado</th><th style="padding:12px;text-align:right;">Saldo</th>
            </tr></thead><tbody>${rows.map(v => {
                const itemText = v.items.length ? v.items.slice(0, 3).map(a => `${a.cantidad || 1}x ${esc(a.nombre || a.productoNombre || '-')}`).join('<br>') : '<span style="color:#94a3b8;">Sin detalle</span>';
                const source = v.source === 'cuarentena' ? badge('Boveda', '#fff7ed', '#c2410c') : badge('Registrada', '#ecfdf5', '#047857');
                const status = String(v.status).toLowerCase().includes('cancel') ? badge(v.status, '#fee2e2', '#991b1b') : badge(v.status, '#e0f2fe', '#075985');
                const detalleArg = v.source === 'cuarentena' ? String(v.index) : 'null';
                const folioArg = esc(v.folio).replace(/'/g, "\\'");
                return `<tr style="border-bottom:1px solid #e2e8f0;cursor:pointer;transition:background .12s;" onclick="window._rvAbrirDetalle('${v.source}','${folioArg}',${detalleArg})" onmouseover="this.style.background='#f8fafc'" onmouseout="this.style.background='transparent'" title="Clic para ver el detalle de la venta">
                    <td style="padding:12px;vertical-align:top;"><strong>${esc(v.customer)}</strong>${v.seller ? `<br><small style="color:#64748b;">Vendedor: ${esc(v.seller)}</small>` : ''}<br><small style="color:#94a3b8;">${esc(v.folio)}</small></td>
                    <td style="padding:12px;vertical-align:top;">${source}<br>${status}</td>
                    <td style="padding:12px;vertical-align:top;white-space:nowrap;">${esc(v.dateText)}</td>
                    <td style="padding:12px;vertical-align:top;">${v.suppliers.length ? v.suppliers.map(s => `<span style="display:inline-block;margin:0 4px 4px 0;padding:3px 7px;border-radius:999px;background:#eef2ff;color:#3730a3;font-size:11px;font-weight:800;">${esc(s)}</span>`).join('') : '<span style="color:#94a3b8;">Sin proveedor</span>'}</td>
                    <td style="padding:12px;vertical-align:top;">${badge(v.method, '#f1f5f9', '#334155')}</td>
                    <td style="padding:12px;vertical-align:top;font-size:12px;">${itemText}${v.items.length > 3 ? `<br><small style="color:#64748b;">+${v.items.length - 3} mas</small>` : ''}</td>
                    <td style="padding:12px;vertical-align:top;text-align:center;font-weight:900;">${v.units}</td>
                    <td style="padding:12px;vertical-align:top;text-align:right;"><strong style="color:#1d4ed8;">${money(v.totalMerch)}</strong><br><small style="color:#64748b;">Doc: ${money(v.totalDoc)}</small></td>
                    <td style="padding:12px;vertical-align:top;text-align:right;">${v.cost > 0 ? `<strong style="color:#0f766e;">${money(v.profit)}</strong><br><small style="color:#64748b;">Costo: ${money(v.cost)}</small>${v.costEstimated ? `<br><small style="color:#b45309;">Estimado: ${esc(v.costSources.map(f => FUENTE_COSTO_LABEL[f] || f).join(', '))}</small>` : ''}` : '<span style="color:#94a3b8;">Sin costo</span>'}${v.financialInterest > 0 ? `<br><small style="color:#7c3aed;">+ interes ${money(v.financialInterest)}</small>` : ''}</td>
                    <td style="padding:12px;vertical-align:top;text-align:right;color:#16a34a;font-weight:900;">${money(v.initialCollected || v.downPayment)}</td>
                    <td style="padding:12px;vertical-align:top;text-align:right;color:${v.balance > 0 ? '#dc2626' : '#94a3b8'};font-weight:900;">${v.balance > 0 ? money(v.balance) : '-'}</td>
                </tr>`;
            }).join('')}</tbody></table>` : `<div style="padding:34px;text-align:center;color:#64748b;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;">No hay ventas para mostrar con los filtros actuales.</div>`;

        app.innerHTML = `
            <div class="vista-header" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;gap:14px;flex-wrap:wrap;">
                <div><h2 style="margin:0;color:#0f172a;">Reporte de Ventas</h2><p style="color:#64748b;margin:4px 0 0;">Venta, cobranza inicial, cartera generada, utilidad estimada y comportamiento comercial.</p></div>
                <div style="display:flex;gap:10px;flex-wrap:wrap;"><button onclick="exportarReporteVentas()" style="padding:10px 18px;background:#16a34a;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Exportar CSV</button><button onclick="renderReporteVentas()" style="padding:10px 18px;background:#2563eb;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Actualizar</button></div>
            </div>
            <div style="background:white;border:1px solid #e2e8f0;padding:16px;border-radius:10px;margin-bottom:18px;display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:12px;align-items:end;">
                <div style="grid-column:span 2;"><label style="font-size:11px;font-weight:800;color:#475569;display:block;margin-bottom:5px;">BUSCAR</label><input type="search" id="rvBusqueda" value="${esc(document.getElementById('rvBusqueda')?.value || '')}" placeholder="Cliente, folio, vendedor o producto" onkeydown="if(event.key==='Enter')renderReporteVentas()" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;box-sizing:border-box;"></div>
                <div><label style="font-size:11px;font-weight:800;color:#475569;display:block;margin-bottom:5px;">DESDE</label><input type="date" id="rvFechaDesde" value="${esc(document.getElementById('rvFechaDesde')?.value || '')}" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;box-sizing:border-box;"></div>
                <div><label style="font-size:11px;font-weight:800;color:#475569;display:block;margin-bottom:5px;">HASTA</label><input type="date" id="rvFechaHasta" value="${esc(document.getElementById('rvFechaHasta')?.value || '')}" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;box-sizing:border-box;"></div>
                <div><label style="font-size:11px;font-weight:800;color:#475569;display:block;margin-bottom:5px;">PROVEEDOR</label><select id="rvProveedor" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;">${supplierSelectVentas}</select></div>
                <button onclick="renderReporteVentas()" style="padding:10px 18px;background:#0f172a;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Filtrar</button>
                <details ${saleFilterState.method || saleFilterState.category || saleFilterState.subcategory || (saleFilterState.status && saleFilterState.status !== 'activas') || (saleFilterState.order && saleFilterState.order !== 'fecha_desc') ? 'open' : ''} style="grid-column:1/-1;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px;">
                    <summary style="cursor:pointer;font-size:12px;font-weight:900;color:#334155;text-transform:uppercase;">Filtros avanzados</summary>
                    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:12px;align-items:end;margin-top:12px;">
                        <div><label style="font-size:11px;font-weight:800;color:#475569;display:block;margin-bottom:5px;">METODO</label><select id="rvMetodo" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;"><option value="">Todos</option><option value="contado">Contado</option><option value="transferencia">Transferencia</option><option value="credito">Credito</option><option value="apartado">Apartado</option></select></div>
                        <div><label style="font-size:11px;font-weight:800;color:#475569;display:block;margin-bottom:5px;">CATEGORIA</label><select id="rvCategoria" onchange="document.getElementById('rvSubcategoria').value='';renderReporteVentas()" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;">${categorySelectVentas}</select></div>
                        <div><label style="font-size:11px;font-weight:800;color:#475569;display:block;margin-bottom:5px;">SUBCATEGORIA</label><select id="rvSubcategoria" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;">${subcategorySelectVentas}</select></div>
                        <div><label style="font-size:11px;font-weight:800;color:#475569;display:block;margin-bottom:5px;">ESTADO</label><select id="rvEstado" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;"><option value="activas">Activas</option><option value="todas">Todas</option><option value="registradas">Registradas</option><option value="boveda">Boveda</option><option value="canceladas">Canceladas</option></select></div>
                        <div><label style="font-size:11px;font-weight:800;color:#475569;display:block;margin-bottom:5px;">ORDEN</label><select id="rvOrden" style="width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;"><option value="fecha_desc">Mas recientes</option><option value="fecha_asc">Mas antiguas</option><option value="total_desc">Mayor importe</option><option value="total_asc">Menor importe</option><option value="cliente">Cliente A-Z</option><option value="metodo">Metodo</option></select></div>
                    </div>
                </details>
            </div>
            ${ventaChips}
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:15px;margin-bottom:20px;">${kpi('Ventas registradas', active.length, '#0f172a')}${kpi('Mercancia vendida', money(total), '#2563eb')}${kpi('Cobro inicial', money(collected), '#16a34a')}${kpi('Cartera originada', money(credit), '#7c3aed')}${kpi('Ticket promedio', money(avg), '#0f766e')}${kpi('Utilidad estimada', cost > 0 ? `${money(profit)} (${margin.toFixed(1)}%)` : 'Sin costo', '#dc2626', active.some(v => v.costEstimated) ? 'Incluye costos estimados (historial/compras)' : '')}${kpi('Interes de credito', money(financialInterest), '#f59e0b')}${kpi('Utilidad financiera', `${money(financialProfit)} (${financialMargin.toFixed(1)}%)`, '#7c3aed', 'Utilidad de mercancia + interes de credito, sobre el total documentado')}</div>
            ${active.some(v => v.costEstimated) ? '<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:10px 14px;margin:-8px 0 18px;font-size:12px;color:#92400e;">Algunas ventas no tenian costo registrado: se estimo usando el costo mas alto del historial del producto, o el de su compra mas reciente cuando no hay historial.</div>' : ''}
            <div style="display:grid;grid-template-columns:minmax(0,1.2fr) minmax(280px,.8fr);gap:16px;margin-bottom:20px;"><div style="background:white;border:1px solid #e2e8f0;padding:18px;border-radius:10px;"><h3 style="margin:0 0 15px;color:#0f172a;font-size:16px;">Lectura rapida</h3><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;color:#334155;font-size:13px;"><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;"><strong style="display:block;color:#0f172a;">Piezas vendidas</strong>${units}</div><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;"><strong style="display:block;color:#0f172a;">Venta documental</strong>${money(docTotal)}</div><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;"><strong style="display:block;color:#0f172a;">En boveda</strong>${inVault}</div><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;"><strong style="display:block;color:#0f172a;">Canceladas visibles</strong>${canceled}</div></div></div><div style="background:white;border:1px solid #e2e8f0;padding:18px;border-radius:10px;"><h3 style="margin:0 0 12px;color:#0f172a;font-size:16px;">Mix de venta</h3>${methodBars}</div></div>
            <div style="background:white;border:1px solid #e2e8f0;padding:18px;border-radius:10px;margin-bottom:20px;"><h3 style="margin:0 0 6px;color:#0f172a;font-size:16px;">Ventas registradas por mes</h3><p style="margin:0 0 12px;color:#94a3b8;font-size:12px;">Clic en una barra para filtrar ese mes.</p>${chartByMonth(active, v => v.totalMerch, '#2563eb', '#0f766e', { onClick: '_rvFiltrarPorMes', extraFn: v => (v.cost > 0 ? v.profit : 0), extraLabel: 'Utilidad' })}</div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-bottom:20px;"><div style="background:white;border:1px solid #e2e8f0;border-radius:10px;padding:18px;"><h3 style="margin:0 0 12px;font-size:16px;color:#0f172a;">Top clientes</h3>${bars(topCustomers, total, '#2563eb', '_rvFiltrarPorTexto')}</div><div style="background:white;border:1px solid #e2e8f0;border-radius:10px;padding:18px;"><h3 style="margin:0 0 12px;font-size:16px;color:#0f172a;">Top productos</h3>${bars(topProducts, total, '#0f766e', '_rvFiltrarPorTexto')}</div><div style="background:white;border:1px solid #e2e8f0;border-radius:10px;padding:18px;"><h3 style="margin:0 0 12px;font-size:16px;color:#0f172a;">Top vendedores</h3>${bars(topSellers, total, '#7c3aed', '_rvFiltrarPorTexto')}</div></div>
            <div style="background:white;border:1px solid #e2e8f0;padding:18px;border-radius:10px;"><h3 style="margin:0 0 6px;color:#0f172a;font-size:16px;">Detalle de Ventas</h3><p style="margin:0 0 12px;color:#94a3b8;font-size:12px;">Clic en una fila para ver el detalle completo de la venta.</p><div style="overflow-x:auto;">${table}</div></div>`;
        const sf = window._rplusVentaFiltros || {};
        if (document.getElementById('rvMetodo')) document.getElementById('rvMetodo').value = sf.method || '';
        if (document.getElementById('rvProveedor')) document.getElementById('rvProveedor').value = sf.supplier || '';
        if (document.getElementById('rvCategoria')) document.getElementById('rvCategoria').value = sf.category || '';
        if (document.getElementById('rvSubcategoria')) document.getElementById('rvSubcategoria').value = sf.subcategory || '';
        if (document.getElementById('rvEstado')) document.getElementById('rvEstado').value = sf.status || 'activas';
        if (document.getElementById('rvOrden')) document.getElementById('rvOrden').value = sf.order || 'fecha_desc';
    };

    window.exportarReporteVentas = function() {
        const rows = filteredSales();
        let csv = 'Origen,Folio,Fecha,Cliente,Proveedor,Categoria,Subcategoria,Metodo,Articulos,Unidades,TotalMercancia,TotalDocumento,Costo,CostoFuente,UtilidadMercancia,InteresCredito,UtilidadFinanciera,EngancheCobrado,Saldo,Vendedor,Estado\n';
        rows.forEach(v => {
            const items = v.items.map(a => `${a.cantidad || 1}x ${a.nombre || a.productoNombre || ''}`).join(' | ');
            const fuente = v.costEstimated ? v.costSources.map(f => FUENTE_COSTO_LABEL[f] || f).join(' / ') : 'Registrado';
            csv += `"${v.source}","${v.folio}","${v.dateText}","${v.customer}","${(v.suppliers || []).join(' | ')}","${(v.categories || []).join(' | ')}","${(v.subcategories || []).join(' | ')}","${v.method}","${items}",${v.units},${v.totalMerch},${v.totalDoc},${v.cost},"${fuente}",${v.profit},${v.financialInterest},${v.financialProfit},${v.initialCollected || v.downPayment},${v.balance},"${v.seller}","${v.status}"\n`;
        });
        downloadCsv('reporte_ventas', csv);
    };

    // ═══════════════════════════════════════════════════════════════════
    // REPORTE DE COMPRAS · motor por renglón (artículo por artículo)
    // ───────────────────────────────────────────────────────────────────
    // Antes el reporte filtraba por DOCUMENTO: al elegir una categoría o un
    // producto salía la compra completa (con todos sus artículos y su total),
    // así que los totales, las tarjetas y el detalle no correspondían a lo
    // filtrado. Ahora cada compra se descompone en renglones (artículo,
    // cantidad, costo, categoría) y los filtros de PRODUCTO / CATEGORÍA /
    // SUBCATEGORÍA se aplican al renglón: el documento se "proyecta" a lo que
    // coincide, y TODO lo demás (tarjetas, gráficas, tablas, CSV) se calcula
    // sobre esa proyección. Para cada renglón se sabe además con qué otros
    // artículos se compró (solo / junto con).
    // ═══════════════════════════════════════════════════════════════════
    const RC_SIN_CAT = '__sin__';
    const rcNorm = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
    const rcUnique = (list) => [...new Set(list.filter(Boolean))];

    function rcLineQtyCost(item) {
        const qty = Number(item.cantidadRec ?? item.cantidad ?? item.cant ?? 1) || 1;
        const subtotalRaw = Number(item.subtotal || 0) || 0;
        let costo = Number(item.costo ?? item.costoUnitario ?? item.precioCompra ?? 0) || 0;
        if (costo <= 0 && subtotalRaw > 0 && qty > 0) costo = subtotalRaw / qty;
        const subtotal = subtotalRaw > 0 ? subtotalRaw : qty * costo;
        const unit = costo > 0 ? costo : (qty > 0 ? subtotal / qty : 0);
        return { qty, unit, subtotal };
    }

    // Clave canónica del producto: primero el producto del catálogo (así "con id" y
    // "solo con nombre" se juntan), luego el id del renglón, luego el nombre normalizado.
    function rcProductKey(item, maps) {
        const p = itemProduct(item, maps);
        if (p && p.id !== undefined && p.id !== null) return 'p:' + String(p.id);
        const id = String(item.productoId || item.idProducto || '').trim();
        if (id) return 'p:' + id;
        return 'n:' + rcNorm(item.nombre || item.productoNombre || item.producto || 'producto sin nombre');
    }

    function rcBuildLines(items, maps) {
        return items.map((item, idx) => {
            const { qty, unit, subtotal } = rcLineQtyCost(item);
            const name = String(item.nombre || item.productoNombre || item.producto || 'Producto sin nombre').trim() || 'Producto sin nombre';
            const feat = String(item.caracteristicas || item.color || item.colorRec || '').replace(/^[,\s]+/, '').trim();
            return {
                idx, name, feat, key: rcProductKey(item, maps),
                category: itemCategoryLabel(item, maps),
                subcategory: itemSubcategoryLabel(item, maps),
                qty, unit, subtotal, item
            };
        });
    }

    // Aplica los filtros de producto/categoría/subcategoría al RENGLÓN y devuelve el documento
    // "proyectado" a lo que coincide (o null si ningún renglón coincide).
    function rcProjectItems(d, f) {
        const hasProduct = f.productTokens.length > 0, hasCat = !!f.category, hasSub = !!f.subcategory;
        const all = d.allLines || d.lines || [];
        if (!hasProduct && !hasCat && !hasSub) return { ...d, allLines: all, projected: false };
        const matched = all.filter(l => {
            if (hasProduct) {
                const hay = rcNorm(`${l.name} ${l.feat}`);
                if (!f.productTokens.every(t => hay.includes(t))) return false;
            }
            if (hasCat) {
                if (f.category === RC_SIN_CAT ? !!l.category : rcNorm(l.category) !== rcNorm(f.category)) return false;
            }
            if (hasSub) {
                if (f.subcategory === RC_SIN_CAT ? !!l.subcategory : rcNorm(l.subcategory) !== rcNorm(f.subcategory)) return false;
            }
            return true;
        });
        if (!matched.length) return null;
        if (matched.length === all.length) return { ...d, allLines: all, projected: false };
        const sum = matched.reduce((s, l) => s + l.subtotal, 0);
        const docSum = all.reduce((s, l) => s + l.subtotal, 0);
        const share = docSum > 0 ? Math.min(1, sum / docSum) : matched.length / all.length;
        return {
            ...d,
            allLines: all,
            lines: matched,
            items: matched.map(l => l.item),
            units: matched.reduce((s, l) => s + l.qty, 0),
            total: sum,
            paid: d.paid * share,
            balance: d.balance * share,
            categories: rcUnique(matched.map(l => l.category)).sort((a, b) => a.localeCompare(b, 'es')),
            subcategories: rcUnique(matched.map(l => l.subcategory)).sort((a, b) => a.localeCompare(b, 'es')),
            projected: true,
            share,
            docTotal: d.total
        };
    }

    function rcFiltrosActuales() {
        const f = window._rplusCompraFiltros || {};
        return {
            product: f.product || '', category: f.category || '', subcategory: f.subcategory || '',
            supplier: f.supplier || '', from: f.from || '', to: f.to || ''
        };
    }

    // Texto que describe lo que se está viendo (para que encabezados y títulos cambien con el filtro).
    function rcContextoTexto(f, nDocs, nLineas) {
        const partes = [];
        if (f.product) partes.push(`Producto: “${f.product}”`);
        if (f.category) partes.push(`Categoría: ${f.category === RC_SIN_CAT ? '(sin categoría)' : f.category}`);
        if (f.subcategory) partes.push(`Subcategoría: ${f.subcategory === RC_SIN_CAT ? '(sin subcategoría)' : f.subcategory}`);
        if (f.supplier) partes.push(`Proveedor: ${f.supplier}`);
        if (f.from || f.to) {
            const fmt = (v) => v ? v.split('-').reverse().join('/') : '…';
            partes.push(`Periodo: ${fmt(f.from)} – ${fmt(f.to)}`);
        }
        const base = partes.length ? partes.join(' · ') : 'Todas las compras';
        return `${base} — ${nDocs} documento(s), ${nLineas} renglón(es)`;
    }

    // Aplana los documentos a renglones con todo el contexto de la compra.
    function rcFlattenLines(rows) {
        const out = [];
        rows.forEach(d => (d.lines || []).forEach(l => {
            const others = (d.allLines || d.lines || []).filter(o => o.key !== l.key);
            const otherNames = [...new Map(others.map(o => [o.key, o.name])).values()];
            out.push({
                ...l,
                date: d.date, dateText: d.dateText, folio: d.folio, supplier: d.supplier,
                source: d.source, docType: d.type, status: d.status, consignment: d.consignment, method: d.method,
                others: otherNames, solo: otherNames.length === 0
            });
        }));
        return out;
    }

    // Estadísticas del historial (solo renglones realmente recibidos/comprados).
    function rcHistorialStats(lines) {
        const ordered = [...lines].sort((a, b) => a.date - b.date);
        const docs = new Set(ordered.map(l => l.folio));
        const units = ordered.reduce((s, l) => s + l.qty, 0);
        const spent = ordered.reduce((s, l) => s + l.subtotal, 0);
        const withCost = ordered.filter(l => l.unit > 0);
        const last = ordered[ordered.length - 1] || null;
        const first = ordered[0] || null;
        let prev = null;
        for (let i = ordered.length - 2; i >= 0; i--) { if (last && ordered[i].key === last.key) { prev = ordered[i]; break; } }
        const days = [...new Set(ordered.map(l => l.date.toDateString()))].map(s => new Date(s)).sort((a, b) => a - b);
        let avgGap = null;
        if (days.length > 1) avgGap = Math.round((days[days.length - 1] - days[0]) / 86400000 / (days.length - 1));
        const porDoc = new Map();
        ordered.forEach(l => { const k = l.folio; if (!porDoc.has(k)) porDoc.set(k, l.solo); });
        const solas = [...porDoc.values()].filter(Boolean).length;
        return {
            n: docs.size, units, spent,
            avgCost: units > 0 ? spent / units : 0,
            lastCost: last ? last.unit : 0,
            prevCost: prev ? prev.unit : 0,
            minCost: withCost.length ? Math.min(...withCost.map(l => l.unit)) : 0,
            maxCost: withCost.length ? Math.max(...withCost.map(l => l.unit)) : 0,
            first, last,
            daysSinceLast: last ? Math.max(0, Math.round((Date.now() - last.date.getTime()) / 86400000)) : null,
            avgGap, solas, juntas: porDoc.size - solas
        };
    }

    function rcSparkline(lines) {
        const pts = [...lines].filter(l => l.unit > 0).sort((a, b) => a.date - b.date);
        if (pts.length < 2) return '';
        const w = 280, h = 64, pad = 6;
        const ys = pts.map(p => p.unit), minY = Math.min(...ys), maxY = Math.max(...ys);
        const x0 = pts[0].date.getTime(), x1 = pts[pts.length - 1].date.getTime();
        const X = (t) => x1 === x0 ? w / 2 : pad + ((t - x0) / (x1 - x0)) * (w - pad * 2);
        const Y = (v) => maxY === minY ? h / 2 : h - pad - ((v - minY) / (maxY - minY)) * (h - pad * 2);
        const path = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.date.getTime()).toFixed(1)},${Y(p.unit).toFixed(1)}`).join(' ');
        const dots = pts.map(p => `<circle cx="${X(p.date.getTime()).toFixed(1)}" cy="${Y(p.unit).toFixed(1)}" r="3" fill="#1e40af"><title>${esc(p.dateText)}: ${money(p.unit)}</title></circle>`).join('');
        return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" role="img" aria-label="Evolución del costo unitario"><path d="${path}" fill="none" stroke="#1e40af" stroke-width="2"/>${dots}</svg>`;
    }

    const rcFmtDelta = (cur, prev) => {
        if (!(prev > 0) || !(cur > 0)) return '<span style="color:#94a3b8;">–</span>';
        const pct = ((cur - prev) / prev) * 100;
        if (Math.abs(pct) < 0.05) return '<span style="color:#64748b;">= igual</span>';
        const up = pct > 0;
        return `<span style="font-weight:800;color:${up ? '#dc2626' : '#16a34a'};">${up ? '▲' : '▼'} ${Math.abs(pct).toFixed(1)}%</span>`;
    };

    // Encabezado de tabla ordenable por clic.
    const rcTh = (tableId, col, label, tipo = 't', align = 'left', extra = '') =>
        `<th onclick="_rcSortTable('${tableId}',${col},'${tipo}')" title="Clic para ordenar" style="padding:10px;text-align:${align};cursor:pointer;user-select:none;white-space:nowrap;${extra}">${label} <span class="rc-arrow" style="color:#94a3b8;font-size:10px;"></span></th>`;

    window._rcSortTable = function(tableId, col, tipo) {
        const t = document.getElementById(tableId);
        if (!t || !t.tBodies[0]) return;
        const head = t.tHead.rows[0].cells;
        const th = head[col];
        const asc = th.dataset.dir !== 'asc';
        [...head].forEach(c => { c.dataset.dir = ''; const a = c.querySelector('.rc-arrow'); if (a) a.textContent = ''; });
        th.dataset.dir = asc ? 'asc' : 'desc';
        const arrow = th.querySelector('.rc-arrow'); if (arrow) arrow.textContent = asc ? '▲' : '▼';
        const val = (r) => { const td = r.cells[col]; const v = td && td.dataset.v !== undefined ? td.dataset.v : (td ? td.textContent.trim() : ''); return tipo === 'n' ? (Number(v) || 0) : String(v); };
        const rows = [...t.tBodies[0].rows].filter(r => !r.classList.contains('rcDetRow'));
        rows.sort((a, b) => {
            const x = val(a), y = val(b);
            const c = tipo === 'n' ? (x - y) : String(x).localeCompare(String(y), 'es');
            return asc ? c : -c;
        });
        rows.forEach(r => {
            t.tBodies[0].appendChild(r);
            const det = r.dataset.det ? document.getElementById(r.dataset.det) : null;
            if (det) t.tBodies[0].appendChild(det);
        });
    };

    // ===== Detalle desplegable de una compra (clic en la fila de "Detalle de Compras") =====
    // Solo usa datos ya cargados (StorageService.get lee la copia local): sin lecturas ni listeners nuevos.
    const RC_FORMA_PAGO = { contado: 'Contado', credito_proveedor: 'Crédito proveedor', credito: 'Crédito proveedor', msi: 'Meses sin intereses', consignacion: 'Consignación', transferencia: 'Transferencia', efectivo: 'Efectivo', debito: 'Débito', tarjeta: 'Tarjeta' };
    function rcFormaPagoLabel(m) {
        const k = String(m || '').toLowerCase().trim();
        if (!k) return '—';
        if (RC_FORMA_PAGO[k]) return RC_FORMA_PAGO[k];
        const hit = Object.keys(RC_FORMA_PAGO).find(x => k.includes(x));
        return hit ? RC_FORMA_PAGO[hit] : esc(m);
    }
    function rcCxpDeCompra(d) {
        const lista = arr('cuentasPorPagar');
        const mismo = (a, b) => a !== null && a !== undefined && a !== '' && String(a) === String(b);
        let exacto = lista.filter(cp => mismo(d.docId, cp.compraId) || mismo(d.docId, cp.id));
        if (exacto.length) return { cxps: exacto, porOC: false };
        const ids = [d.ocId, d.raw?.compraId].filter(v => v !== null && v !== undefined && v !== '');
        const viaOC = lista.filter(cp => ids.some(i => mismo(i, cp.compraId) || mismo(i, cp.id)));
        return { cxps: viaOC, porOC: viaOC.length > 0 };
    }
    function rcDiasEntre(a, b) { return Math.max(0, Math.round((b - a) / 86400000)); }
    function rcDetalleCompraHtml(d) {
        const hoy = new Date();
        const todas = d.allLines || d.lines || [];
        const visibles = new Set(d.lines || []);
        const sumaLineas = todas.reduce((s, l) => s + (Number(l.subtotal) || 0), 0);
        const filas = todas.map(l => {
            const apagada = d.projected && !visibles.has(l);
            return `<tr style="border-bottom:1px solid #e2e8f0;${apagada ? 'opacity:.45;' : ''}"><td style="padding:7px 10px;"><strong>${esc(l.name)}</strong>${l.feat ? `<br><small style="color:#64748b;">${esc(l.feat)}</small>` : ''}</td><td style="padding:7px 10px;color:#64748b;">${esc(l.category || '—')}${l.subcategory ? `<br><small>${esc(l.subcategory)}</small>` : ''}</td><td style="padding:7px 10px;text-align:center;font-weight:800;">${l.qty}</td><td style="padding:7px 10px;text-align:right;">${money(l.unit)}</td><td style="padding:7px 10px;text-align:right;font-weight:800;color:#1e40af;">${money(l.subtotal)}</td></tr>`;
        }).join('');
        const tablaLineas = todas.length
            ? `<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:12.5px;min-width:520px;"><thead><tr style="background:#eef2f7;color:#334155;text-align:left;"><th style="padding:7px 10px;">Producto</th><th style="padding:7px 10px;">Categoría</th><th style="padding:7px 10px;text-align:center;">Cant.</th><th style="padding:7px 10px;text-align:right;">Costo unit.</th><th style="padding:7px 10px;text-align:right;">Importe</th></tr></thead><tbody>${filas}</tbody><tfoot><tr style="background:#f1f5f9;"><td colspan="4" style="padding:7px 10px;text-align:right;font-weight:800;">Suma de renglones</td><td style="padding:7px 10px;text-align:right;font-weight:900;">${money(sumaLineas)}</td></tr></tfoot></table></div>${Math.abs(sumaLineas - d.docTotal) > 0.5 ? `<div style="font-size:11px;color:#92400e;margin-top:4px;">El total del documento (${money(d.docTotal)}) difiere de la suma de renglones; puede incluir descuentos, flete o ajustes.</div>` : ''}${d.projected ? `<div style="font-size:11px;color:#7c3aed;margin-top:4px;">Los renglones atenuados no coinciden con el filtro de producto/categoría.</div>` : ''}`
            : `<div style="color:#94a3b8;font-size:13px;">Este documento no trae detalle de artículos.</div>`;

        const { cxps, porOC } = rcCxpDeCompra(d);
        const cc = d.raw?.condicionesComerciales || {};
        let pagoHtml = '';
        const celdas = [];
        celdas.push(['Forma de pago', rcFormaPagoLabel(cc.metodoPago || d.method) + (cc.metodoPago === 'msi' && cc.meses ? ` · ${esc(cc.meses)} meses` : '')]);
        celdas.push(['Total', money(d.total)]);
        celdas.push(['Pagado', money(d.paid)]);
        celdas.push(['Saldo', `<span style="color:${d.balance > 0.01 ? '#dc2626' : '#16a34a'};font-weight:900;">${money(d.balance)}</span>`]);
        if (d.leadDays !== null && d.leadDays !== undefined) celdas.push(['Entrega', `${d.leadDays} d desde la OC${d.lateDays > 0 ? ` (+${d.lateDays} d vs estimado)` : ''}`]);
        else if (d.diasAbierta !== null && d.diasAbierta !== undefined) celdas.push(['Orden abierta', `${d.diasAbierta} d`]);

        if (cxps.length) {
            const cp = cxps[0];
            const fCxp = cp.fecha ? parseDate(cp.fecha) : d.date;
            const venc = parseDate(cp.vencimientoIso || cp.vencimiento);
            const vencValido = venc instanceof Date && venc.getFullYear() >= 2000;
            const plazo = Number(cp.plazo || 0) || (vencValido && fCxp.getFullYear() >= 2000 ? rcDiasEntre(fCxp, venc) : 0);
            if (plazo > 0) celdas.push(['Plazo de pago', `${plazo} días`]);
            if (vencValido) {
                let est = '';
                if (d.balance > 0.01) {
                    const dd = Math.round((venc - hoy) / 86400000);
                    est = dd >= 0 ? ` <small style="color:#0f766e;">(vence en ${dd} d)</small>` : ` <small style="color:#dc2626;font-weight:800;">(vencida hace ${Math.abs(dd)} d)</small>`;
                }
                celdas.push(['Vence', `${esc(dateLabel(venc, ''))}${est}`]);
            }
            const abonos = cxps.flatMap(c => (c.abonos || []).map(a => ({ a, c })));
            const filasAb = abonos.map(({ a }) => {
                const fa = parseDate(a.fecha);
                const ok = fa instanceof Date && fa.getFullYear() >= 2000 && d.date.getFullYear() >= 2000;
                return `<tr style="border-bottom:1px solid #e2e8f0;"><td style="padding:6px 10px;white-space:nowrap;">${esc(ok ? dateLabel(fa, String(a.fecha || '')) : String(a.fecha || '—'))}</td><td style="padding:6px 10px;text-align:right;font-weight:800;">${money(a.monto)}</td><td style="padding:6px 10px;">${esc(a.cuenta || a.metodo || '—')}</td><td style="padding:6px 10px;text-align:center;">${ok ? `${rcDiasEntre(d.date, fa)} d` : '—'}</td><td style="padding:6px 10px;color:#64748b;">${esc(a.nota || '')}</td></tr>`;
            }).join('');
            pagoHtml = `${abonos.length ? `<div style="overflow-x:auto;margin-top:10px;"><table style="width:100%;border-collapse:collapse;font-size:12.5px;min-width:480px;"><thead><tr style="background:#eef2f7;color:#334155;text-align:left;"><th style="padding:6px 10px;">Fecha de pago</th><th style="padding:6px 10px;text-align:right;">Monto</th><th style="padding:6px 10px;">Cuenta / forma</th><th style="padding:6px 10px;text-align:center;">Días desde la compra</th><th style="padding:6px 10px;">Nota</th></tr></thead><tbody>${filasAb}</tbody></table></div>` : `<div style="font-size:12.5px;color:#94a3b8;margin-top:8px;">Sin pagos registrados todavía.</div>`}${porOC ? `<div style="font-size:11px;color:#92400e;margin-top:4px;">Cuenta por pagar ligada a la orden de compra; si hubo varias recepciones, los pagos pueden incluir otras.</div>` : ''}`;
        } else if (/contado|efectivo|transfer|debito|tarjeta/.test(String(cc.metodoPago || d.method || '').toLowerCase()) && !d.consignment) {
            pagoHtml = `<div style="font-size:12.5px;color:#64748b;margin-top:8px;">Pago de contado: sin plazo (0 días).</div>`;
        } else if (d.consignment) {
            pagoHtml = `<div style="font-size:12.5px;color:#6d28d9;margin-top:8px;">Consignación: se paga conforme se vende cada pieza, no tiene plazo fijo.</div>`;
        } else {
            pagoHtml = `<div style="font-size:12.5px;color:#94a3b8;margin-top:8px;">No se encontró cuenta por pagar ligada a este documento.</div>`;
        }
        const grid = celdas.map(([k, v]) => `<div style="background:white;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;"><div style="font-size:10.5px;color:#64748b;text-transform:uppercase;font-weight:700;">${k}</div><div style="font-size:13px;color:#0f172a;margin-top:2px;">${v}</div></div>`).join('');
        return `<div style="padding:14px 16px;border-left:4px solid #2563eb;">
            <div style="font-size:12px;font-weight:800;color:#334155;margin-bottom:6px;">Productos, costos e importes</div>${tablaLineas}
            <div style="font-size:12px;font-weight:800;color:#334155;margin:14px 0 6px;">Forma y días de pago</div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;">${grid}</div>${pagoHtml}</div>`;
    }
    window.rcToggleDetalleCompra = function(i) {
        const fila = document.querySelector(`#rcTablaDocs tr.rcDocRow[data-i="${i}"]`);
        const d = (window._rcDocsRows || [])[i];
        if (!fila || !d) return;
        const existente = document.getElementById(`rcDet_${i}`);
        const flecha = fila.querySelector('.rc-caret');
        if (existente) { existente.remove(); if (flecha) flecha.textContent = '▸'; return; }
        const cols = fila.cells.length;
        fila.insertAdjacentHTML('afterend', `<tr class="rcDetRow" id="rcDet_${i}"><td colspan="${cols}" style="padding:0;background:#f8fafc;">${rcDetalleCompraHtml(d)}</td></tr>`);
        if (flecha) flecha.textContent = '▾';
    };

    // Panel de HISTORIAL (producto / categoría / subcategoría / búsqueda).
    function rcHistorialHtml(rows, f) {
        const hayFiltroItem = !!(f.product || f.category || f.subcategory);
        if (!hayFiltroItem) {
            return `<div style="background:#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a;border-radius:10px;padding:14px 16px;margin-bottom:20px;font-size:13px;">
                <b>🔎 Historial por producto o categoría.</b> Escribe un producto en <b>PRODUCTO</b> o elige una <b>CATEGORÍA</b> arriba para ver cuándo lo compraste, a qué costo, con qué proveedor y si fue solo o junto con otros artículos.
            </div>`;
        }
        const all = rcFlattenLines(rows).filter(l => !String(l.status).toLowerCase().includes('cancel'));
        const recibidas = all.filter(l => l.source === 'compra');
        const abiertas = all.filter(l => l.source === 'orden' && !String(l.status).toLowerCase().includes('recib'));
        const claves = rcUnique(all.map(l => l.key));
        const modo = f.product ? (claves.length === 1 ? 'producto' : 'busqueda') : (f.subcategory ? 'subcategoria' : 'categoria');
        const nombreUnico = claves.length === 1 && all[0] ? all[0].name : '';
        const titulo = modo === 'producto' ? `Historial de compra: ${esc(nombreUnico)}`
            : modo === 'busqueda' ? `Historial de compra: “${esc(f.product)}” (${claves.length} productos)`
            : modo === 'subcategoria' ? `Historial de la subcategoría: ${esc(f.subcategory === RC_SIN_CAT ? '(sin subcategoría)' : f.subcategory)}`
            : `Historial de la categoría: ${esc(f.category === RC_SIN_CAT ? '(sin categoría)' : f.category)}`;
        if (!all.length) {
            return `<div style="background:white;border:1px solid #e2e8f0;border-radius:10px;padding:22px;margin-bottom:20px;"><h3 style="margin:0 0 6px;font-size:16px;color:#0f172a;">${titulo}</h3><div style="color:#64748b;">No hay compras que coincidan con ese filtro en el periodo y estado elegidos.</div></div>`;
        }
        const st = rcHistorialStats(recibidas);
        const orden = [...all].sort((a, b) => b.date - a.date);
        // Δ de costo contra la compra anterior del MISMO producto.
        const prevPorLinea = new Map();
        const porProducto = new Map();
        [...recibidas].sort((a, b) => a.date - b.date).forEach(l => {
            const p = porProducto.get(l.key);
            prevPorLinea.set(l, p ? p.unit : 0);
            porProducto.set(l.key, l);
        });
        const mostrarProducto = modo !== 'producto';
        const tid = 'rcHistTabla';
        const filas = orden.map(l => {
            const esAbierta = l.source === 'orden' && !String(l.status).toLowerCase().includes('recib');
            const tipoBadge = esAbierta ? badge('Pedido abierto', '#dbeafe', '#1d4ed8')
                : (l.consignment ? badge('Consignación', '#ede9fe', '#6d28d9') : badge(l.docType, '#ecfdf5', '#047857'));
            const forma = l.solo
                ? badge('Solo', '#dcfce7', '#166534')
                : `<span title="${esc(l.others.join(' · '))}">${badge(`Junto con ${l.others.length} más`, '#fef3c7', '#92400e')}</span><br><small style="color:#64748b;">${esc(l.others.slice(0, 2).join(', '))}${l.others.length > 2 ? '…' : ''}</small>`;
            return `<tr style="border-bottom:1px solid #f1f5f9;${esAbierta ? 'background:#f8fafc;' : ''}">
                <td data-v="${l.date.getTime()}" style="padding:9px 10px;white-space:nowrap;">${esc(l.dateText)}</td>
                <td data-v="${esc(l.folio)}" style="padding:9px 10px;"><strong>${esc(l.folio)}</strong><br>${tipoBadge}</td>
                <td data-v="${esc(l.supplier)}" style="padding:9px 10px;">${esc(l.supplier)}</td>
                ${mostrarProducto ? `<td data-v="${esc(l.name)}" style="padding:9px 10px;font-weight:700;color:#0f172a;">${esc(l.name)}${l.feat ? `<br><small style="font-weight:400;color:#64748b;">${esc(l.feat)}</small>` : ''}</td><td data-v="${esc(l.category)}" style="padding:9px 10px;font-size:12px;color:#475569;">${esc(l.category || '(sin categoría)')}${l.subcategory ? `<br><small>${esc(l.subcategory)}</small>` : ''}</td>` : (l.feat ? `<td data-v="${esc(l.feat)}" style="padding:9px 10px;font-size:12px;color:#475569;">${esc(l.feat)}</td>` : `<td data-v="" style="padding:9px 10px;color:#94a3b8;">–</td>`)}
                <td data-v="${l.qty}" style="padding:9px 10px;text-align:right;">${l.qty}</td>
                <td data-v="${l.unit}" style="padding:9px 10px;text-align:right;">${money(l.unit)}</td>
                <td data-v="${prevPorLinea.get(l) > 0 && l.unit > 0 ? ((l.unit - prevPorLinea.get(l)) / prevPorLinea.get(l)) * 100 : -9999}" style="padding:9px 10px;text-align:right;">${esAbierta ? '<span style="color:#94a3b8;">–</span>' : rcFmtDelta(l.unit, prevPorLinea.get(l))}</td>
                <td data-v="${l.subtotal}" style="padding:9px 10px;text-align:right;font-weight:800;color:#1e40af;">${money(l.subtotal)}</td>
                <td data-v="${l.solo ? 0 : l.others.length}" style="padding:9px 10px;font-size:12px;">${forma}</td>
            </tr>`;
        }).join('');
        // Con qué se compra junto (por producto distinto, contado por documento).
        const juntoMap = new Map();
        const vistos = new Set();
        recibidas.forEach(l => l.others.forEach(nm => {
            const k = `${l.folio}|${nm}`;
            if (vistos.has(k)) return;
            vistos.add(k);
            const r = juntoMap.get(nm) || { nm, veces: 0, ultima: null };
            r.veces += 1;
            if (!r.ultima || l.date > r.ultima) r.ultima = l.date;
            juntoMap.set(nm, r);
        }));
        const junto = [...juntoMap.values()].sort((a, b) => b.veces - a.veces || b.ultima - a.ultima).slice(0, 8);
        const juntoHtml = junto.length
            ? `<div style="display:grid;gap:6px;">${junto.map(j => `<div style="display:flex;justify-content:space-between;gap:10px;font-size:13px;border-bottom:1px solid #f1f5f9;padding:5px 0;"><span style="color:#0f172a;">${esc(j.nm)}</span><span style="color:#64748b;white-space:nowrap;">${j.veces}× · última ${esc(dateLabel(j.ultima, '-'))}</span></div>`).join('')}</div>`
            : `<div style="color:#64748b;font-size:13px;">Siempre se compró solo, nunca junto con otros artículos.</div>`;
        const spark = (modo === 'producto') ? rcSparkline(recibidas) : '';
        const deltaUlt = st.prevCost > 0 ? rcFmtDelta(st.lastCost, st.prevCost) : '';
        const tarjetas = [
            kpi('Veces comprado', st.n, '#0f766e', `${recibidas.length} renglón(es)`),
            kpi('Piezas compradas', st.units, '#334155', abiertas.length ? `+${abiertas.reduce((s, l) => s + l.qty, 0)} en pedidos abiertos` : ''),
            kpi('Gasto total', money(st.spent), '#1e40af'),
            kpi('Costo promedio', money(st.avgCost), '#d97706', st.minCost > 0 ? `mín ${money(st.minCost)} · máx ${money(st.maxCost)}` : ''),
            kpi('Último costo', money(st.lastCost), '#7c3aed', deltaUlt ? `${deltaUlt} vs. compra anterior` : ''),
            kpi('Última compra', st.last ? esc(dateLabel(st.last.date, '-')) : '–', '#0891b2', st.daysSinceLast !== null ? (st.daysSinceLast === 0 ? 'hoy' : `hace ${st.daysSinceLast} día(s)`) : ''),
            kpi('Primera compra', st.first ? esc(dateLabel(st.first.date, '-')) : '–', '#475569', st.avgGap !== null ? `se compra cada ~${st.avgGap} día(s)` : 'una sola compra'),
            kpi('Forma de compra', `${st.solas} sola(s) / ${st.juntas} junto con otros`, '#92400e', 'por documento de compra')
        ].join('');
        const cabeceraProducto = mostrarProducto
            ? `${rcTh(tid, 3, 'Producto')}${rcTh(tid, 4, 'Categoría')}`
            : rcTh(tid, 3, 'Característica');
        const off = mostrarProducto ? 5 : 4;
        return `<div style="background:white;border:1px solid #e2e8f0;border-radius:10px;padding:18px;margin-bottom:20px;">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:6px;">
                <h3 style="margin:0;font-size:17px;color:#0f172a;">📜 ${titulo}</h3>
                <button onclick="exportarHistorialCompras()" style="padding:9px 16px;background:#16a34a;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Exportar historial CSV</button>
            </div>
            <p style="margin:0 0 14px;font-size:12px;color:#64748b;">Solo cuentan las compras ya recibidas para costos y totales; los pedidos abiertos aparecen en gris, sin afectar los promedios. Cada columna se ordena con un clic.</p>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:16px;">${tarjetas}</div>
            ${spark ? `<div style="margin-bottom:16px;"><div style="font-size:11px;font-weight:900;color:#64748b;text-transform:uppercase;margin-bottom:4px;">Evolución del costo unitario</div>${spark}</div>` : ''}
            <div style="overflow-x:auto;"><table id="${tid}" style="width:100%;border-collapse:collapse;font-size:13px;min-width:${mostrarProducto ? 1050 : 880}px;">
                <thead><tr style="background:#f8fafc;color:#334155;">${rcTh(tid, 0, 'Fecha')}${rcTh(tid, 1, 'Folio / tipo')}${rcTh(tid, 2, 'Proveedor')}${cabeceraProducto}${rcTh(tid, off, 'Cant.', 'n', 'right')}${rcTh(tid, off + 1, 'Costo unit.', 'n', 'right')}${rcTh(tid, off + 2, 'Δ vs. anterior', 'n', 'right')}${rcTh(tid, off + 3, 'Subtotal', 'n', 'right')}${rcTh(tid, off + 4, '¿Solo o junto?', 'n')}</tr></thead>
                <tbody>${filas}</tbody></table></div>
            <div style="margin-top:16px;padding-top:14px;border-top:1px dashed #cbd5e1;">
                <div style="font-size:12px;font-weight:900;color:#334155;text-transform:uppercase;margin-bottom:8px;">Lo que se compró junto con ${modo === 'producto' ? 'este producto' : 'esta selección'}</div>
                ${juntoHtml}
            </div>
        </div>`;
    }

    window.exportarHistorialCompras = function() {
        const rows = filteredPurchases().filter(d => !String(d.status).toLowerCase().includes('cancel'));
        const lines = rcFlattenLines(rows).sort((a, b) => b.date - a.date);
        const prevPorLinea = new Map(), porProducto = new Map();
        [...lines].filter(l => l.source === 'compra').sort((a, b) => a.date - b.date).forEach(l => {
            const p = porProducto.get(l.key);
            prevPorLinea.set(l, p ? p.unit : 0);
            porProducto.set(l.key, l);
        });
        const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        let csv = 'Fecha,Folio,Tipo,Estado,Proveedor,Producto,Caracteristicas,Categoria,Subcategoria,Cantidad,CostoUnitario,VariacionVsAnteriorPct,Subtotal,FormaDeCompra,OtrosArticulosEnLaCompra,Consignacion\n';
        lines.forEach(l => {
            const pv = prevPorLinea.get(l);
            const var_ = pv > 0 && l.unit > 0 ? (((l.unit - pv) / pv) * 100).toFixed(1) : '';
            csv += [q(l.dateText), q(l.folio), q(l.docType), q(l.status), q(l.supplier), q(l.name), q(l.feat), q(l.category), q(l.subcategory), l.qty, l.unit.toFixed(2), var_, l.subtotal.toFixed(2), q(l.solo ? 'Solo' : 'Junto con otros'), q(l.others.join(' | ')), q(l.consignment ? 'Si' : 'No')].join(',') + '\n';
        });
        downloadCsv('historial_compras', csv);
    };

    // Filtros rápidos de periodo (zona horaria de México, nunca toISOString()).
    function rcHoyMX() {
        return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    }
    window._rcPeriodo = function(tipo) {
        const hoy = rcHoyMX();
        const [y, m] = hoy.split('-').map(Number);
        const resta = (dias) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - dias * 86400000));
        let desde = '', hasta = '';
        if (tipo === 'mes') { desde = `${y}-${String(m).padStart(2, '0')}-01`; hasta = hoy; }
        else if (tipo === '30') { desde = resta(30); hasta = hoy; }
        else if (tipo === '90') { desde = resta(90); hasta = hoy; }
        else if (tipo === 'anio') { desde = `${y}-01-01`; hasta = hoy; }
        const d = document.getElementById('rcFechaDesde'), h = document.getElementById('rcFechaHasta');
        if (d) d.value = desde;
        if (h) h.value = hasta;
        window.renderReporteCompras();
    };
    window._rcLimpiarFiltros = function() {
        ['rcProveedor', 'rcProducto', 'rcProveedorFiltro', 'rcConsignacion', 'rcCategoria', 'rcSubcategoria', 'rcFechaDesde', 'rcFechaHasta'].forEach(id => {
            const el = document.getElementById(id); if (el) el.value = '';
        });
        const t = document.getElementById('rcTipo'); if (t) t.value = 'todos';
        const e = document.getElementById('rcEstado'); if (e) e.value = 'operativas';
        const o = document.getElementById('rcOrden'); if (o) o.value = 'fecha_desc';
        window._rplusCompraFiltros = {};
        window.renderReporteCompras();
    };

    function purchaseItems(doc) {
        const items = doc.articulos || doc.items || doc.productos || [];
        if (Array.isArray(items) && items.length) return items;
        if (doc.productoNombre || doc.producto) {
            const qty = Number(doc.cantidad || doc.cantidadTotal || 1) || 1;
            const total = Number(doc.total || 0) || 0;
            return [{ nombre: doc.productoNombre || doc.producto, cantidad: qty, costo: qty > 0 ? total / qty : total, subtotal: total }];
        }
        return [];
    }

    // Detalle de compras por producto: aplana los articulos de cada compra
    // (ya filtrada por el reporte) y los agrupa por producto para poder ver
    // el historial de precios pagados, fechas y unidades por producto.
    // Detalle de compras por producto: agrupa los renglones (ya filtrados por el reporte) por
    // producto canónico para ver historial de costos, fechas, unidades y si se compró solo o junto con otros.
    function buildProductPurchaseDetail(purchases) {
        const map = new Map();
        purchases.forEach(d => {
            (d.lines || []).forEach(l => {
                const others = [...new Map((d.allLines || d.lines || []).filter(o => o.key !== l.key).map(o => [o.key, o.name])).values()];
                const row = map.get(l.key) || { key: l.key, name: l.name, category: l.category, units: 0, totalSpent: 0, purchases: [], minCost: Infinity, maxCost: -Infinity, soloCount: 0 };
                row.units += l.qty;
                row.totalSpent += l.subtotal;
                if (l.unit > 0) {
                    row.minCost = Math.min(row.minCost, l.unit);
                    row.maxCost = Math.max(row.maxCost, l.unit);
                }
                if (!others.length) row.soloCount += 1;
                row.purchases.push({
                    date: d.date, dateText: d.dateText, folio: d.folio, supplier: d.supplier,
                    qty: l.qty, costo: l.unit, subtotal: l.subtotal, consignment: d.consignment,
                    feat: l.feat, others
                });
                map.set(l.key, row);
            });
        });
        return [...map.values()].map(r => {
            r.purchases.sort((a, b) => b.date - a.date);
            r.avgCost = r.units > 0 ? r.totalSpent / r.units : 0;
            r.lastPurchase = r.purchases[0] || null;
            r.name = (r.lastPurchase && r.name) || r.name;
            if (r.minCost === Infinity) r.minCost = 0;
            if (r.maxCost === -Infinity) r.maxCost = 0;
            return r;
        }).sort((a, b) => b.totalSpent - a.totalSpent);
    }

    function renderProductoDetalleHtml(productRows) {
        if (!productRows.length) return `<div style="padding:34px;text-align:center;color:#64748b;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;">No hay compras para mostrar con los filtros actuales.</div>`;
        return `<div id="rcpListaProductos" style="display:grid;gap:8px;">${productRows.map(r => {
            const purchaseRows = r.purchases.map((p, i) => {
                const prev = r.purchases[i + 1];
                const forma = p.others.length
                    ? `<span title="${esc(p.others.join(' · '))}">${badge(`Junto con ${p.others.length} más`, '#fef3c7', '#92400e')}</span>`
                    : badge('Solo', '#dcfce7', '#166534');
                return `<tr>
                <td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">${esc(p.dateText)}</td>
                <td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;">${esc(p.folio)}</td>
                <td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;">${esc(p.supplier)}</td>
                <td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;font-size:12px;color:#475569;">${p.feat ? esc(p.feat) : '–'}</td>
                <td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;text-align:right;">${p.qty}</td>
                <td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;text-align:right;">${money(p.costo)}</td>
                <td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;text-align:right;">${prev ? rcFmtDelta(p.costo, prev.costo) : '<span style="color:#94a3b8;">–</span>'}</td>
                <td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;text-align:right;">${money(p.subtotal)}</td>
                <td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;">${forma}${p.consignment ? ' ' + badge('Consignacion', '#ede9fe', '#7c3aed') : ''}</td>
            </tr>`;
            }).join('');
            const ult = r.lastPurchase ? `última ${esc(r.lastPurchase.dateText)}` : '';
            return `<details data-nombre="${esc(rcNorm(r.name))}" style="background:white;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
                <summary style="cursor:pointer;padding:12px 16px;display:grid;grid-template-columns:minmax(160px,2fr) repeat(4,minmax(90px,1fr));gap:10px;align-items:center;list-style:none;">
                    <span style="font-weight:900;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.name)}${r.category ? `<br><small style="font-weight:600;color:#94a3b8;">${esc(r.category)}</small>` : ''}</span>
                    <span style="font-size:12px;color:#64748b;">${r.units} pza(s) &middot; ${r.purchases.length} compra(s)<br>${ult}</span>
                    <span style="font-size:13px;font-weight:800;color:#0f766e;">${money(r.avgCost)} prom.</span>
                    <span style="font-size:13px;color:#334155;">${money(r.minCost)} - ${money(r.maxCost)}</span>
                    <span style="font-size:13px;font-weight:800;color:#1e40af;">${money(r.totalSpent)}</span>
                </summary>
                <div style="overflow-x:auto;border-top:1px solid #e2e8f0;">
                    <table style="width:100%;border-collapse:collapse;font-size:12.5px;min-width:820px;">
                        <thead><tr style="background:#f8fafc;">
                            <th style="text-align:left;padding:7px 10px;">Fecha</th>
                            <th style="text-align:left;padding:7px 10px;">Folio</th>
                            <th style="text-align:left;padding:7px 10px;">Proveedor</th>
                            <th style="text-align:left;padding:7px 10px;">Característica</th>
                            <th style="text-align:right;padding:7px 10px;">Unidades</th>
                            <th style="text-align:right;padding:7px 10px;">Costo unitario</th>
                            <th style="text-align:right;padding:7px 10px;">Δ vs. anterior</th>
                            <th style="text-align:right;padding:7px 10px;">Subtotal</th>
                            <th style="text-align:left;padding:7px 10px;">¿Solo o junto?</th>
                        </tr></thead>
                        <tbody>${purchaseRows}</tbody>
                    </table>
                </div>
            </details>`;
        }).join('')}</div>`;
    }

    window.filtrarDetalleProductoCompras = function(q) {
        const query = rcNorm(q);
        document.querySelectorAll('#rcpListaProductos > details').forEach(det => {
            const name = det.getAttribute('data-nombre') || '';
            det.style.display = !query || query.split(' ').every(t => name.includes(t)) ? '' : 'none';
        });
    };

    window.exportarDetalleProductoCompras = function() {
        const rows = filteredPurchases().filter(d => d.source === 'compra' && !String(d.status).toLowerCase().includes('cancel'));
        const productRows = buildProductPurchaseDetail(rows);
        const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        let csv = 'Producto,Categoria,Fecha,Folio,Proveedor,Caracteristicas,Unidades,CostoUnitario,Subtotal,FormaDeCompra,Consignacion\n';
        productRows.forEach(r => {
            r.purchases.forEach(p => {
                csv += `${q(r.name)},${q(r.category)},${q(p.dateText)},${q(p.folio)},${q(p.supplier)},${q(p.feat)},${p.qty},${p.costo.toFixed(2)},${p.subtotal.toFixed(2)},${q(p.others.length ? 'Junto con otros' : 'Solo')},${q(p.consignment ? 'Si' : 'No')}\n`;
            });
        });
        downloadCsv('reporte_compras_por_producto', csv);
    };

    function ordersById() {
        const map = new Map();
        arr('ordenesCompra').forEach(o => map.set(String(o.id), o));
        return map;
    }

    function categoryStockMap() {
        const map = new Map();
        arr('productos').forEach(p => {
            const cat = String(p.categoria || p.category || '').trim() || 'Sin categoria';
            const stock = Number(p.stock) || 0;
            map.set(cat, (map.get(cat) || 0) + stock);
        });
        return map;
    }

    function categorySalesUnits(days = 90, providerMaps = productProviderMaps()) {
        const since = new Date();
        since.setDate(since.getDate() - days);
        const map = new Map();
        arr('ventasRegistradas').forEach(v => {
            const dateRaw = v.fechaVenta || v.fechaIso || v.fecha || v.datosVenta?.fechaIso || '';
            const date = parseDate(dateRaw);
            if (!(date instanceof Date) || isNaN(date.getTime()) || date < since) return;
            saleItems(v).forEach(item => {
                const cat = itemCategoryLabel(item, providerMaps) || 'Sin categoria';
                const qty = Number(item.cantidad || 1) || 1;
                map.set(cat, (map.get(cat) || 0) + qty);
            });
        });
        return map;
    }

    // Resumen global de consignación (compras.js). Se usa para saber, por
    // folio de recepción, cuanto de lo recibido ya es pasivo real (se vendio
    // y genero CxP) vs. cuanto sigue siendo inventario en resguardo del
    // proveedor (nunca es deuda hasta que se vende).
    function consigResumenSeguro() {
        try {
            return typeof _consigResumenGlobal === 'function' ? _consigResumenGlobal() : null;
        } catch (e) {
            return null;
        }
    }

    function consigFolioMapFrom(resumen) {
        const map = new Map();
        if (resumen && Array.isArray(resumen.folios)) {
            resumen.folios.forEach(f => map.set(f.key, f));
        }
        return map;
    }

    function normalizePurchase(doc, source, providerMaps = productProviderMaps(), ocMap = null, consigFolioMap = null) {
        const items = purchaseItems(doc);
        const dateRaw = doc.fechaISO || doc.fechaIso || doc.fechaRecepcion || doc.fechaEmision || doc.fecha || doc.fechaPedido || '';
        const date = parseDate(dateRaw);
        const itemTotal = items.reduce((s, a) => {
            const qty = Number(a.cantidadRec ?? a.cantidad ?? a.cant ?? 1) || 1;
            const cost = Number(a.costo ?? a.costoUnitario ?? a.precioCompra ?? 0) || 0;
            return s + (Number(a.subtotal || 0) || qty * cost);
        }, 0);
        const method = String(doc.metodo || doc.metodoPago || doc.condicionesComerciales?.metodoPago || doc.formaPagoTexto || '').toLowerCase();
        const total = Number(doc.total || doc.totalCompra || itemTotal || 0) || 0;
        const categories = [...new Set(items.map(item => itemCategoryLabel(item, providerMaps)).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'es'));
        const subcategories = [...new Set(items.map(item => itemSubcategoryLabel(item, providerMaps)).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'es'));
        const consignment = doc.esConsignacion === true || method === 'consignacion';

        // Pasivo real de consignación: buscamos el folio correspondiente en
        // el resumen de compras.js (que ya cruza ventas de la pieza, CxP
        // generadas y anticipos aplicados). Si no lo encontramos (p.ej. dato
        // muy viejo sin folio), caemos al saldoPendiente crudo del doc.
        //
        // OJO: cuando esta compra viene de recibir una OC (confirmarRecepcionOC
        // en compras.js), el registro en 'compras' se guarda con folio
        // "<folioOC>-REC", pero el ledger de consignación (consignacionesActivas,
        // que es lo que alimenta consigFolioMap) se guarda con folioOrigen =
        // "<folioOC>" SIN el sufijo "-REC". Si solo buscamos con doc.folio,
        // esa búsqueda nunca coincide para recepciones de OC a consignación:
        // consignReal se queda null y el reporte cae al saldoPendiente crudo
        // del doc, que para consignación es básicamente el valor total
        // recibido (no el saldo neto real ya descontando ventas/anticipos) —
        // esto es lo que inflaba las cifras. Por eso probamos primero con el
        // folio de la OC original (sin "-REC") y solo si no hay match caemos
        // al folio del propio doc, para no romper otros orígenes (compra
        // directa múltiple a consignación) que sí guardan el folio igual en
        // ambos lados.
        let consignReal = null;
        if (consignment && source === 'compra' && consigFolioMap && consigFolioMap.size
            && typeof _consigProveedorKey === 'function' && typeof _consigFolioKeyFromParts === 'function') {
            const proveedorKey = _consigProveedorKey({ proveedor: doc.proveedor || doc.proveedorNombre || '', proveedorId: doc.proveedorId });
            const ocOrigen = doc.ordenCompraId && ocMap ? ocMap.get(String(doc.ordenCompraId)) : null;
            const folioCandidatos = [];
            if (ocOrigen && ocOrigen.folio) folioCandidatos.push(String(ocOrigen.folio).trim());
            folioCandidatos.push(String(doc.folio || doc.id || '').trim() || 'SIN FOLIO');
            let f = null;
            for (const folioLabel of folioCandidatos) {
                const folioKey = _consigFolioKeyFromParts(proveedorKey, folioLabel || 'SIN FOLIO');
                f = consigFolioMap.get(folioKey);
                if (f) break;
            }
            if (f) {
                consignReal = {
                    compraOriginal: Number(f.compraOriginal || 0),
                    montoDevuelto: Number(f.montoDevuelto || 0),
                    inventarioPendiente: Number(f.inventarioPendiente || 0),
                    vendidoReportado: Number(f.vendidoReportado || 0),
                    pagadoPorVentas: Number(f.pagadoPorVentas || 0),
                    anticiposTotal: Number(f.anticiposTotal || 0),
                    anticiposAplicados: Number(f.anticiposAplicados || 0),
                    anticiposDisponibles: Number(f.anticiposDisponibles || 0),
                    creditoAnticipos: Number(f.creditoAnticipos || 0),
                    saldoNeto: Number(f.saldoNeto || 0)
                };
            }
        }

        let paid = Number(doc.totalPagado ?? doc.montoPagadoTotal ?? doc.pagado ?? doc.montoPagado ?? doc.anticipo_pagado ?? doc.anticipo ?? doc.pago?.monto ?? 0) || 0;
        if (doc.anticipoEsTransferido) paid = 0;
        if (paid <= 0 && (method === 'contado' || method.includes('contado')) && !doc.esConsignacion) {
            paid = Math.max(0, total - (Number(doc.saldoFavorAplicado || 0) || 0));
        }
        if (consignReal) {
            // "Pagado" en consignacion = lo que ya dejo de ser pasivo:
            // ventas ya liquidadas al proveedor + anticipos aplicados.
            paid = Math.max(0, (consignReal.compraOriginal - consignReal.montoDevuelto) - consignReal.saldoNeto);
        }

        // Tiempos: dias de entrega (emision de OC -> recepcion) y dias de
        // atraso vs la fecha de entrega estimada, cuando hay datos.
        let leadDays = null, lateDays = null, diasAbierta = null;
        if (source === 'compra') {
            const oc = doc.ordenCompraId && ocMap ? ocMap.get(String(doc.ordenCompraId)) : null;
            if (oc && oc.fechaEmision) {
                const emision = parseDate(oc.fechaEmision);
                if (emision instanceof Date && !isNaN(emision.getTime()) && emision.getFullYear() >= 2000 && date.getFullYear() >= 2000) {
                    leadDays = Math.max(0, Math.round((date - emision) / 86400000));
                }
                if (oc.fechaEntregaEstimada) {
                    const est = parseDate(oc.fechaEntregaEstimada);
                    if (est instanceof Date && !isNaN(est.getTime()) && est.getFullYear() >= 2000) {
                        lateDays = Math.round((date - est) / 86400000);
                    }
                }
            }
        } else if (source === 'orden') {
            const estadoLower = String(doc.estado || doc.estatus || '').toLowerCase();
            if (!estadoLower.includes('recib') && !estadoLower.includes('cancel')) {
                const hoy = new Date();
                if (date.getFullYear() >= 2000) diasAbierta = Math.max(0, Math.round((hoy - date) / 86400000));
                if (doc.fechaEntregaEstimada) {
                    const est = parseDate(doc.fechaEntregaEstimada);
                    if (est instanceof Date && !isNaN(est.getTime()) && est.getFullYear() >= 2000) {
                        lateDays = Math.round((hoy - est) / 86400000);
                    }
                }
            }
        }

        const _lines = rcBuildLines(items, providerMaps);
        return {
            lines: _lines,
            allLines: _lines,
            docTotal: total,
            source,
            folio: doc.folio || doc.id || '-',
            date,
            dateText: dateLabel(date, String(dateRaw || '-')),
            supplier: supplierNameFromValue(doc.proveedorNombre || doc.proveedor || doc.proveedorId || '', providerMaps) || 'Proveedor',
            type: source === 'orden' ? 'Orden de compra' : (doc.ordenCompraId ? 'Recepcion OC' : 'Compra directa'),
            method: method || (doc.esConsignacion ? 'consignacion' : 'contado'),
            status: doc.estado || doc.estatus || (source === 'compra' ? 'Recibido' : 'Pendiente'),
            total,
            paid: Math.min(total, paid),
            balance: consignReal ? consignReal.saldoNeto : Math.max(0, Number(doc.saldoPendiente ?? doc.saldo ?? 0) || 0),
            items,
            categories,
            subcategories,
            units: items.reduce((s, a) => s + (Number(a.cantidadRec ?? a.cantidad ?? a.cant ?? 1) || 1), 0),
            consignment,
            consignReal,
            ref: doc.ordenCompraId || doc.compraId || doc.id || '',
            docId: doc.id ?? null,
            ocId: doc.ordenCompraId ?? null,
            raw: doc,
            leadDays,
            lateDays,
            diasAbierta
        };
    }

    function filteredPurchases() {
        const q = String(document.getElementById('rcProveedor')?.value || '').trim();
        const supplier = document.getElementById('rcProveedorFiltro')?.value || '';
        const from = document.getElementById('rcFechaDesde')?.value || '';
        const to = document.getElementById('rcFechaHasta')?.value || '';
        const category = document.getElementById('rcCategoria')?.value || '';
        const subcategory = document.getElementById('rcSubcategoria')?.value || '';
        const product = String(document.getElementById('rcProducto')?.value || '').trim();
        const type = document.getElementById('rcTipo')?.value || 'todos';
        const status = document.getElementById('rcEstado')?.value || 'operativas';
        const order = document.getElementById('rcOrden')?.value || 'fecha_desc';
        const consignacion = document.getElementById('rcConsignacion')?.value || '';
        window._rplusCompraFiltros = { q, supplier, from, to, category, subcategory, product, type, status, order, consignacion };
        const fromD = from ? (window.fechaInicioDiaMX ? window.fechaInicioDiaMX(from) : new Date(from + 'T00:00:00')) : null;
        const toD = to ? (window.fechaFinDiaMX ? window.fechaFinDiaMX(to) : new Date(to + 'T23:59:59')) : null;
        const providerMaps = productProviderMaps();
        const ocMap = ordersById();
        const consigFolioMap = consigFolioMapFrom(consigResumenSeguro());
        // Filtros por RENGLÓN (producto / categoría / subcategoría): ver rcProjectItems.
        const itemFilter = { productTokens: rcNorm(product).split(' ').filter(Boolean), category, subcategory };
        // Deduplicacion OC <-> Recepcion: al recibir una OC (confirmarRecepcionOC
        // en compras.js), la OC NO se borra ni se cierra: se queda en
        // ordenesCompra (estado Recibida/Recibida Parcial, con su
        // saldoPendiente ORIGINAL congelado desde que se creo, nunca
        // actualizado) y ademas se crea un registro nuevo en compras
        // (folio "-REC") con los montos reales de esa recepcion. Sin este
        // filtro cada OC recibida aparece dos veces en el reporte -una con
        // saldo fantasma, otra con el saldo real- e infla "Saldo pendiente".
        // Solo mostramos la OC como documento independiente mientras NO
        // tenga ninguna recepcion registrada; en cuanto existe la "-REC",
        // esa es la fuente de verdad.
        const ocIdsConRecepcion = new Set(
            arr('compras').map(c => c.ordenCompraId).filter(id => id !== undefined && id !== null).map(String)
        );
        return [
            ...arr('ordenesCompra').filter(o => !ocIdsConRecepcion.has(String(o.id))).map(o => normalizePurchase(o, 'orden', providerMaps, ocMap, consigFolioMap)),
            ...arr('compras').map(c => normalizePurchase(c, 'compra', providerMaps, ocMap, consigFolioMap))
        ].filter(d => d.date instanceof Date && !isNaN(d.date.getTime()) && d.date.getFullYear() >= 1990)
            .filter(d => !supplier || supplierKey(d.supplier) === supplierKey(supplier))
            .filter(d => !fromD || d.date >= fromD)
            .filter(d => !toD || d.date <= toD)
            .filter(d => !consignacion ? true : (consignacion === 'sin' ? !d.consignment : d.consignment))
            .filter(d => !q || rcNorm(`${d.supplier} ${d.folio} ${d.status} ${d.categories.join(' ')} ${d.subcategories.join(' ')} ${d.items.map(a => `${a.nombre || a.productoNombre || ''} ${a.caracteristicas || ''}`).join(' ')}`).includes(rcNorm(q)))
            .filter(d => {
                if (type === 'todos') return true;
                if (type === 'orden') return d.source === 'orden';
                if (type === 'compra') return d.source === 'compra';
                if (type === 'consignacion') return d.consignment;
                if (type === 'credito') return d.method.includes('credito') || d.balance > 0;
                if (type === 'contado') return d.method.includes('contado') || d.method.includes('efectivo') || d.method.includes('debito');
                return true;
            })
            .filter(d => {
                const canceled = String(d.status).toLowerCase().includes('cancel');
                const received = String(d.status).toLowerCase().includes('recib') || String(d.status).toLowerCase().includes('complet');
                if (status === 'todas') return true;
                if (status === 'canceladas') return canceled;
                if (status === 'pendientes') return !canceled && !received;
                if (status === 'recibidas') return !canceled && received;
                return !canceled;
            })
            .map(d => rcProjectItems(d, itemFilter))
            .filter(Boolean)
            .sort((a, b) => {
                if (order === 'fecha_asc') return a.date - b.date;
                if (order === 'total_desc') return b.total - a.total;
                if (order === 'total_asc') return a.total - b.total;
                if (order === 'saldo_desc') return b.balance - a.balance;
                if (order === 'proveedor') return a.supplier.localeCompare(b.supplier, 'es');
                return b.date - a.date;
            });
    }

    // Barra de filtros del reporte de compras. Todos los selectores aplican al cambiar;
    // el producto aplica con Enter o al elegir de la lista.
    function rcFiltrosHtml(o) {
        const lbl = (t) => `<label style="font-size:11px;font-weight:800;color:#475569;display:block;margin-bottom:5px;">${t}</label>`;
        const inp = 'width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;box-sizing:border-box;';
        const sel = 'width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px;';
        const chip = (txt, arg) => `<button type="button" onclick="_rcPeriodo('${arg}')" style="padding:6px 12px;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:999px;font-size:12px;font-weight:700;color:#334155;cursor:pointer;">${txt}</button>`;
        const st = o.state || {};
        const abierto = (st.type && st.type !== 'todos') || (st.status && st.status !== 'operativas') || (st.order && st.order !== 'fecha_desc') || st.consignacion;
        return `<div style="background:white;border:1px solid #e2e8f0;padding:16px;border-radius:10px;margin-bottom:18px;display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;align-items:end;">
            <div style="grid-column:span 2;">${lbl('PRODUCTO (historial)')}<input type="search" id="rcProducto" list="rcProductosLista" value="${esc(o.product)}" placeholder="Escribe o elige un producto…" onchange="renderReporteCompras()" onkeydown="if(event.key==='Enter')renderReporteCompras()" style="${inp}"><datalist id="rcProductosLista">${o.productOptions}</datalist></div>
            <div>${lbl('CATEGORIA')}<select id="rcCategoria" onchange="document.getElementById('rcSubcategoria').value='';renderReporteCompras()" style="${sel}">${o.categorySelect}</select></div>
            <div>${lbl('SUBCATEGORIA')}<select id="rcSubcategoria" onchange="renderReporteCompras()" style="${sel}">${o.subcategorySelect}</select></div>
            <div>${lbl('PROVEEDOR')}<select id="rcProveedorFiltro" onchange="renderReporteCompras()" style="${sel}">${o.supplierSelect}</select></div>
            <div>${lbl('DESDE')}<input type="date" id="rcFechaDesde" value="${esc(o.from)}" onchange="renderReporteCompras()" style="${inp}"></div>
            <div>${lbl('HASTA')}<input type="date" id="rcFechaHasta" value="${esc(o.to)}" onchange="renderReporteCompras()" style="${inp}"></div>
            <div style="grid-column:span 2;">${lbl('BUSCAR EN DOCUMENTOS')}<input type="search" id="rcProveedor" value="${esc(o.q)}" placeholder="Folio, proveedor, estado o texto libre" onchange="renderReporteCompras()" onkeydown="if(event.key==='Enter')renderReporteCompras()" style="${inp}"></div>
            <div style="display:flex;gap:8px;"><button onclick="renderReporteCompras()" style="flex:1;padding:10px 14px;background:#0f172a;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Filtrar</button><button onclick="_rcLimpiarFiltros()" style="padding:10px 14px;background:white;color:#334155;border:1px solid #cbd5e1;border-radius:7px;cursor:pointer;font-weight:bold;">Limpiar</button></div>
            <div style="grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap;align-items:center;"><span style="font-size:11px;font-weight:800;color:#64748b;text-transform:uppercase;">Periodo rápido:</span>${chip('Este mes', 'mes')}${chip('Últimos 30 días', '30')}${chip('Últimos 90 días', '90')}${chip('Este año', 'anio')}${chip('Todo', 'todo')}</div>
            <details ${abierto ? 'open' : ''} style="grid-column:1/-1;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px;"><summary style="cursor:pointer;font-size:12px;font-weight:900;color:#334155;text-transform:uppercase;">Más filtros</summary><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;align-items:end;margin-top:12px;">
                <div>${lbl('CONSIGNACION')}<select id="rcConsignacion" onchange="renderReporteCompras()" style="${sel}"><option value="">Con y sin consignacion</option><option value="sin">Solo compra propia</option><option value="solo">Solo consignacion</option></select></div>
                <div>${lbl('TIPO')}<select id="rcTipo" onchange="renderReporteCompras()" style="${sel}"><option value="todos">Todos</option><option value="compra">Compras/recepciones</option><option value="orden">Ordenes</option><option value="consignacion">Consignacion</option><option value="credito">Credito proveedor</option><option value="contado">Contado/debito</option></select></div>
                <div>${lbl('ESTADO')}<select id="rcEstado" onchange="renderReporteCompras()" style="${sel}"><option value="operativas">Operativas</option><option value="todas">Todas</option><option value="pendientes">Pendientes</option><option value="recibidas">Recibidas</option><option value="canceladas">Canceladas</option></select></div>
                <div>${lbl('ORDEN')}<select id="rcOrden" onchange="renderReporteCompras()" style="${sel}"><option value="fecha_desc">Mas recientes</option><option value="fecha_asc">Mas antiguas</option><option value="total_desc">Mayor importe</option><option value="total_asc">Menor importe</option><option value="saldo_desc">Mayor saldo</option><option value="proveedor">Proveedor A-Z</option></select></div>
            </div></details>
        </div>`;
    }

    window.renderReporteCompras = function() {
        const app = reportTarget('reporteComprasApp', 'reporte-compras');
        if (!app) return;
        const rows = filteredPurchases();
        const operationalRows = rows.filter(d => !String(d.status).toLowerCase().includes('cancel'));
        const real = operationalRows.filter(d => d.source === 'compra');
        // Contexto de lo que se está viendo (los encabezados cambian con los filtros).
        const rcF = rcFiltrosActuales();
        const rcFiltroItem = !!(rcF.product || rcF.category || rcF.subcategory);
        const rcCtxTxt = rcContextoTexto(rcF, rows.length, rows.reduce((sum, d) => sum + (d.lines || []).length, 0));
        const rcHayProyeccion = rows.some(d => d.projected);
        const openOrders = operationalRows.filter(d => d.source === 'orden' && !String(d.status).toLowerCase().includes('recib'));
        const receivedTotal = real.reduce((s, d) => s + d.total, 0);
        const pending = operationalRows.reduce((s, d) => s + d.balance, 0);
        const consignment = operationalRows.filter(d => d.consignment).reduce((s, d) => s + d.total, 0);
        const units = real.reduce((s, d) => s + d.units, 0);
        const avg = real.length ? receivedTotal / real.length : 0;
        const topSuppliers = groupTop(real, d => d.supplier, d => d.total).map(x => ({ name: x.name, value: x.value, meta: `${x.count} doc(s)` }));
        const topMethods = groupTop(real, d => d.consignment ? 'Consignacion' : d.method, d => d.total).map(x => ({ name: x.name, value: x.value, meta: `${x.count} doc(s)` }));

        // ── Tiempos: entrega, atrasos, ordenes abiertas ──
        const leadSamples = real.filter(d => d.leadDays !== null && d.leadDays !== undefined);
        const avgLeadDays = leadSamples.length ? leadSamples.reduce((s, d) => s + d.leadDays, 0) / leadSamples.length : null;
        const lateOrders = openOrders.filter(d => d.lateDays !== null && d.lateDays !== undefined && d.lateDays > 0);
        const pendingUnits = openOrders.reduce((s, d) => s + d.units, 0);
        const unitCost = units > 0 ? receivedTotal / units : 0;
        const supplierLeadMap = new Map();
        leadSamples.forEach(d => {
            const row = supplierLeadMap.get(d.supplier) || { name: d.supplier, sum: 0, count: 0 };
            row.sum += d.leadDays; row.count += 1;
            supplierLeadMap.set(d.supplier, row);
        });
        const supplierLead = [...supplierLeadMap.values()]
            .map(r => ({ name: r.name, value: Math.round((r.sum / r.count) * 10) / 10, meta: `${r.count} recepcion(es)` }))
            .sort((a, b) => a.value - b.value).slice(0, 5);

        // ── Cobertura y desplazamiento por categoria (ventana de 90 dias) ──
        const coverageWindowDays = 90;
        const stockByCat = categoryStockMap();
        const soldByCat = categorySalesUnits(coverageWindowDays);
        const purchasedByCat = new Map();
        real.forEach(d => (d.lines || []).forEach(l => {
            const cat = l.category || 'Sin categoria';
            purchasedByCat.set(cat, (purchasedByCat.get(cat) || 0) + l.qty);
        }));
        const coverageRows = [...new Set([...stockByCat.keys(), ...soldByCat.keys(), ...purchasedByCat.keys()])]
            .map(cat => {
                const stock = stockByCat.get(cat) || 0;
                const sold = soldByCat.get(cat) || 0;
                const purchased = purchasedByCat.get(cat) || 0;
                const dailyRate = sold / coverageWindowDays;
                const coverageDays = dailyRate > 0 ? stock / dailyRate : null;
                const rotation = (stock + purchased) > 0 ? (sold / (stock + purchased)) * 100 : 0;
                return { cat, stock, sold, purchased, coverageDays, rotation };
            })
            .filter(r => r.stock > 0.01 || r.sold > 0.01 || r.purchased > 0.01)
            // Con filtro de producto/categoría/subcategoría la cobertura solo muestra las categorías de lo filtrado.
            .filter(r => !rcFiltroItem || purchasedByCat.has(r.cat))
            .sort((a, b) => (a.coverageDays === null ? Infinity : a.coverageDays) - (b.coverageDays === null ? Infinity : b.coverageDays))
            .slice(0, 12);
        const coverageTable = coverageRows.length ? `<table style="width:100%;border-collapse:collapse;font-size:13px;"><thead><tr style="background:#f8fafc;color:#334155;text-align:left;"><th style="padding:10px;">Categoria</th><th style="padding:10px;text-align:right;">Stock actual</th><th style="padding:10px;text-align:right;">Vendido (90d)</th><th style="padding:10px;text-align:right;">Comprado (90d)</th><th style="padding:10px;text-align:right;">Cobertura</th><th style="padding:10px;text-align:right;">Desplazamiento</th></tr></thead><tbody>${coverageRows.map(r => {
            const coverageTxt = r.coverageDays === null ? (r.stock > 0 ? 'Sin venta' : '-') : (r.coverageDays > 365 ? '>365 d' : `${r.coverageDays.toFixed(0)} d`);
            const coverageColor = r.coverageDays === null ? '#64748b' : (r.coverageDays < 15 ? '#dc2626' : (r.coverageDays > 120 ? '#d97706' : '#16a34a'));
            return `<tr style="border-bottom:1px solid #f1f5f9;"><td style="padding:10px;font-weight:700;color:#0f172a;">${esc(r.cat)}</td><td style="padding:10px;text-align:right;">${r.stock.toFixed(0)}</td><td style="padding:10px;text-align:right;">${r.sold.toFixed(0)}</td><td style="padding:10px;text-align:right;">${r.purchased.toFixed(0)}</td><td style="padding:10px;text-align:right;font-weight:900;color:${coverageColor};">${coverageTxt}</td><td style="padding:10px;text-align:right;">${r.rotation.toFixed(0)}%</td></tr>`;
        }).join('')}</tbody></table>` : `<div style="padding:24px;text-align:center;color:#94a3b8;">Sin datos de existencias o ventas para calcular cobertura.</div>`;

        // ── Consignacion: pasivo real por proveedor ──
        // La recepcion a consignacion NUNCA es deuda formal por si sola: el
        // pasivo real solo nace cuando la pieza se vende (se genera una CxP
        // con origenConsignacion) y se reduce con abonos y anticipos ya
        // aplicados. Esta tabla usa el mismo motor de compras.js
        // (_consigResumenGlobal) que alimenta el modulo de Consignaciones,
        // para no duplicar ni desalinear la logica de negocio.
        const consigResumenPanel = consigResumenSeguro();
        const consigSupplierFiltro = document.getElementById('rcProveedorFiltro')?.value || '';
        const consigGrupos = (consigResumenPanel?.grupos || [])
            .filter(g => g.compraOriginal > 0.01 || g.anticiposTotal > 0.01 || g.inventarioPendiente > 0.01)
            .filter(g => !consigSupplierFiltro || supplierKey(g.proveedor) === supplierKey(consigSupplierFiltro))
            .sort((a, b) => b.saldoNeto - a.saldoNeto);
        const consigLiabilityTotal = consigGrupos.reduce((s, g) => s + (g.saldoNeto || 0), 0);
        const consigPendingStockTotal = consigGrupos.reduce((s, g) => s + (g.inventarioPendiente || 0), 0);
        const consigAdvanceAvailableTotal = consigGrupos.reduce((s, g) => s + (g.anticiposDisponibles || 0), 0);
        const consigPanelRows = consigGrupos.map(g => {
            const inventarioNota = g.inventarioPendiente > 0.01
                ? `<br><small style="color:#94a3b8;">+${money(g.inventarioPendiente)} en inventario sin vender (no es deuda aun)</small>` : '';
            const anticipoNota = g.anticiposDisponibles > 0.01
                ? `<br><small style="color:#0f766e;">disp: ${money(g.anticiposDisponibles)}</small>` : '';
            return `<tr style="border-bottom:1px solid #f1f5f9;">
                <td style="padding:10px;vertical-align:top;font-weight:700;color:#0f172a;">${esc(g.proveedor)}<br><small style="color:#94a3b8;font-weight:600;">${g.folios.length} folio(s)</small></td>
                <td style="padding:10px;text-align:right;vertical-align:top;">${money(g.compraOriginal)}</td>
                <td style="padding:10px;text-align:right;vertical-align:top;color:#64748b;">${g.montoDevuelto > 0.01 ? money(g.montoDevuelto) : '-'}</td>
                <td style="padding:10px;text-align:right;vertical-align:top;">${money(g.pagadoPorVentas || 0)}</td>
                <td style="padding:10px;text-align:right;vertical-align:top;">${money(g.creditoAnticipos || 0)}${anticipoNota}</td>
                <td style="padding:10px;text-align:right;vertical-align:top;font-weight:900;color:${g.saldoNeto > 0.01 ? '#dc2626' : '#16a34a'};">${money(g.saldoNeto)}${inventarioNota}</td>
            </tr>`;
        }).join('');
        const consigPanel = consigGrupos.length
            ? `<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:13px;min-width:640px;"><thead><tr style="background:#f8fafc;color:#334155;text-align:left;"><th style="padding:10px;">Proveedor</th><th style="padding:10px;text-align:right;">Recibido</th><th style="padding:10px;text-align:right;">Devuelto</th><th style="padding:10px;text-align:right;">Pagado (por venta)</th><th style="padding:10px;text-align:right;">Anticipos</th><th style="padding:10px;text-align:right;">Saldo real hoy</th></tr></thead><tbody>${consigPanelRows}</tbody></table></div>
                <div style="margin-top:12px;padding:10px 12px;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:8px;font-size:12px;color:#475569;">La deuda real con el proveedor nace hasta que la pieza se vende (se genera una CxP) y se reduce con pagos y anticipos ya aplicados. El inventario recibido y aun sin vender no cuenta como pasivo.</div>`
            : `<div style="padding:24px;text-align:center;color:#94a3b8;">Sin consignaciones activas para el filtro actual.</div>`;

        const compraFilterState = window._rplusCompraFiltros || {};
        const purchaseProviderMaps = productProviderMaps();
        const purchaseOcMap = ordersById();
        const allPurchaseRows = [
            ...arr('ordenesCompra').map(o => normalizePurchase(o, 'orden', purchaseProviderMaps, purchaseOcMap)),
            ...arr('compras').map(c => normalizePurchase(c, 'compra', purchaseProviderMaps, purchaseOcMap))
        ];
        const supplierSelectCompras = supplierOptions(compraFilterState.supplier || '', allPurchaseRows.map(d => d.supplier));
        const purchaseCategoryOptions = rowsForCategoryOptions(allPurchaseRows, compraFilterState.category || '');
        let categorySelectCompras = optionList(compraFilterState.category === RC_SIN_CAT ? '' : (compraFilterState.category || ''), purchaseCategoryOptions.categories, 'Todas');
        if (allPurchaseRows.some(r => (r.lines || []).some(l => !l.category))) {
            categorySelectCompras = categorySelectCompras.replace('</option>', `</option><option value="${RC_SIN_CAT}" ${compraFilterState.category === RC_SIN_CAT ? 'selected' : ''}>(Sin categoría)</option>`);
        }
        const rcProductNames = [...new Map(allPurchaseRows.flatMap(r => (r.lines || []).map(l => [rcNorm(l.name), l.name]))).values()]
            .sort((a, b) => a.localeCompare(b, 'es')).slice(0, 1200);
        const rcProductOptions = rcProductNames.map(n => `<option value="${esc(n)}"></option>`).join('');
        const subcategorySelectCompras = optionList(compraFilterState.subcategory || '', purchaseCategoryOptions.subcategories, 'Todas');
        const compraChips = activeFilterChips(compraFilterState, [
            { key: 'q', id: 'rcProveedor', label: 'Buscar' },
            { key: 'from', id: 'rcFechaDesde', label: 'Desde' },
            { key: 'to', id: 'rcFechaHasta', label: 'Hasta' },
            { key: 'supplier', id: 'rcProveedorFiltro', label: 'Proveedor' },
            { key: 'consignacion', id: 'rcConsignacion', label: 'Consignacion', options: { sin: 'Solo compra propia', solo: 'Solo consignacion' } },
            { key: 'product', id: 'rcProducto', label: 'Producto' },
            { key: 'category', id: 'rcCategoria', label: 'Categoria', options: { [RC_SIN_CAT]: '(Sin categoría)' } },
            { key: 'subcategory', id: 'rcSubcategoria', label: 'Subcategoria' },
            { key: 'type', id: 'rcTipo', label: 'Tipo', options: { compra: 'Compras/recepciones', orden: 'Ordenes', consignacion: 'Consignacion', credito: 'Credito proveedor', contado: 'Contado/debito' } }
        ], 'renderReporteCompras');

        const table = rows.length ? `<table id="rcTablaDocs" style="width:100%;border-collapse:collapse;min-width:1280px;"><thead><tr style="background:#f8fafc;color:#334155;text-align:left;">${rcTh('rcTablaDocs', 0, 'Folio', 't', 'left', 'padding:12px;')}${rcTh('rcTablaDocs', 1, 'Fecha', 'n', 'left', 'padding:12px;')}${rcTh('rcTablaDocs', 2, 'Proveedor', 't', 'left', 'padding:12px;')}<th style="padding:12px;">${rcFiltroItem ? 'Artículos filtrados' : 'Articulos'}</th>${rcTh('rcTablaDocs', 4, '¿Solo o mixta?', 'n', 'left', 'padding:12px;')}${rcTh('rcTablaDocs', 5, 'Pzas', 'n', 'center', 'padding:12px;')}${rcTh('rcTablaDocs', 6, 'Total / Pagado', 'n', 'right', 'padding:12px;')}${rcTh('rcTablaDocs', 7, 'Saldo', 'n', 'right', 'padding:12px;')}${rcTh('rcTablaDocs', 8, 'Estado', 't', 'left', 'padding:12px;')}<th style="padding:12px;">Tiempos</th></tr></thead><tbody>${rows.map((d, _ri) => {
            const items = d.items.length ? d.items.slice(0, 3).map(a => `${a.cantidadRec ?? a.cantidad ?? 1}x ${esc(a.nombre || a.productoNombre || a.producto || '-')}`).join('<br>') : '<span style="color:#94a3b8;">Sin detalle</span>';
            const type = d.consignment ? badge('Consignacion', '#ede9fe', '#6d28d9') : badge(d.type, d.source === 'orden' ? '#dbeafe' : '#ecfdf5', d.source === 'orden' ? '#1d4ed8' : '#047857');
            const sLower = String(d.status).toLowerCase();
            const statusBadge = sLower.includes('cancel') ? badge(d.status, '#fee2e2', '#991b1b') : (sLower.includes('recib') || sLower.includes('complet') ? badge(d.status, '#dcfce7', '#166534') : badge(d.status, '#fef3c7', '#92400e'));
            let tiempoTxt = '<span style="color:#94a3b8;">-</span>';
            if (d.leadDays !== null && d.leadDays !== undefined) {
                const retraso = d.lateDays !== null && d.lateDays !== undefined && d.lateDays > 0;
                tiempoTxt = `<span style="font-weight:800;color:#0891b2;">${d.leadDays} d entrega</span>${retraso ? `<br><small style="color:#dc2626;">+${d.lateDays} d vs estimado</small>` : ''}`;
            } else if (d.diasAbierta !== null && d.diasAbierta !== undefined) {
                const retraso = d.lateDays !== null && d.lateDays !== undefined && d.lateDays > 0;
                tiempoTxt = `<span style="font-weight:800;color:${retraso ? '#dc2626' : '#334155'};">${d.diasAbierta} d abierta</span>${retraso ? `<br><small style="color:#dc2626;">+${d.lateDays} d de retraso</small>` : ''}`;
            }
            let saldoCell = `${money(d.balance)}`;
            if (d.consignReal) {
                const cr = d.consignReal;
                saldoCell += `<br><small style="font-weight:700;color:#7c3aed;">Pasivo real</small>`;
                if (cr.inventarioPendiente > 0.01) {
                    saldoCell += `<br><small style="color:#94a3b8;font-weight:600;">+${money(cr.inventarioPendiente)} sin vender (no es deuda)</small>`;
                }
                if (cr.anticiposDisponibles > 0.01) {
                    saldoCell += `<br><small style="color:#0f766e;font-weight:600;">Anticipo disp.: ${money(cr.anticiposDisponibles)}</small>`;
                }
            }
            const _tipos = new Set((d.allLines || d.lines || []).map(l => l.key));
            const _formaDoc = _tipos.size <= 1
                ? badge('Solo 1 artículo', '#dcfce7', '#166534')
                : badge(`Mixta: ${_tipos.size} artículos`, '#fef3c7', '#92400e');
            const _notaProy = d.projected ? `<br><small style="color:#7c3aed;font-weight:700;">filtrado: ${d.lines.length} de ${(d.allLines || []).length} renglón(es) · documento completo ${money(d.docTotal)}</small>` : '';
            return `<tr class="rcDocRow" data-i="${_ri}" data-det="rcDet_${_ri}" onclick="rcToggleDetalleCompra(${_ri})" title="Clic para ver productos, costos y forma de pago" style="border-bottom:1px solid #e2e8f0;cursor:pointer;"><td data-v="${esc(d.folio)}" style="padding:12px;vertical-align:top;"><strong><span class="rc-caret" style="color:#2563eb;">▸</span> ${esc(d.folio)}</strong><br>${type}</td><td data-v="${d.date.getTime()}" style="padding:12px;vertical-align:top;white-space:nowrap;">${esc(d.dateText)}</td><td data-v="${esc(d.supplier)}" style="padding:12px;vertical-align:top;"><strong>${esc(d.supplier)}</strong><br><small style="color:#64748b;">${esc(d.method || '-')}</small></td><td style="padding:12px;vertical-align:top;font-size:12px;">${items}${d.items.length > 3 ? `<br><small style="color:#64748b;">+${d.items.length - 3} mas</small>` : ''}${_notaProy}</td><td data-v="${_tipos.size}" style="padding:12px;vertical-align:top;font-size:12px;">${_formaDoc}</td><td data-v="${d.units}" style="padding:12px;vertical-align:top;text-align:center;font-weight:900;">${d.units}</td><td data-v="${d.total}" style="padding:12px;vertical-align:top;text-align:right;"><strong style="color:#1e40af;">${money(d.total)}</strong><br><small style="color:#64748b;">Pagado: ${money(d.paid)}</small></td><td data-v="${d.balance}" style="padding:12px;vertical-align:top;text-align:right;color:${d.balance > 0 ? '#dc2626' : '#64748b'};font-weight:900;">${saldoCell}</td><td data-v="${esc(d.status)}" style="padding:12px;vertical-align:top;">${statusBadge}</td><td style="padding:12px;vertical-align:top;font-size:12px;">${tiempoTxt}</td></tr>`;
        }).join('')}</tbody></table>` : `<div style="padding:34px;text-align:center;color:#64748b;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;">No hay compras para mostrar con los filtros actuales.</div>`;

        window._rcDocsRows = rows;
        const productDetailRows = buildProductPurchaseDetail(real);
        const productDetailHtml = renderProductoDetalleHtml(productDetailRows);

        app.innerHTML = `<div class="vista-header" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;gap:14px;flex-wrap:wrap;"><div><h2 style="margin:0;color:#0f172a;">Reporte de Compras</h2><p style="color:#64748b;margin:4px 0 0;">${esc(rcCtxTxt)}</p></div><div style="display:flex;gap:10px;flex-wrap:wrap;"><button onclick="exportarReporteCompras()" style="padding:10px 18px;background:#16a34a;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Exportar CSV</button><button onclick="renderReporteCompras()" style="padding:10px 18px;background:#2563eb;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Actualizar</button></div></div>
        ${rcFiltrosHtml({ state: compraFilterState, product: compraFilterState.product || '', q: compraFilterState.q || '', from: compraFilterState.from || '', to: compraFilterState.to || '', productOptions: rcProductOptions, categorySelect: categorySelectCompras, subcategorySelect: subcategorySelectCompras, supplierSelect: supplierSelectCompras })}
        ${compraChips}
        ${rcHayProyeccion ? `<div style="background:#faf5ff;border:1px solid #e9d5ff;color:#581c87;border-radius:10px;padding:10px 14px;margin-bottom:16px;font-size:12.5px;">ℹ️ Con el filtro de producto/categoría, los importes (total, piezas) son <b>solo de los artículos filtrados</b>. Pagado y saldo se prorratean según el peso de esos artículos dentro de cada compra.</div>` : ''}
        ${rcHistorialHtml(rows, rcF)}
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:15px;margin-bottom:20px;">${kpi('Compras recibidas', money(receivedTotal), '#0f766e', `${real.length} documento(s)${rcFiltroItem ? ' · solo lo filtrado' : ''}`)}${kpi('Ordenes abiertas', `${openOrders.length} (${money(openOrders.reduce((s, d) => s + d.total, 0))})`, '#1e40af')}${kpi('Saldo pendiente', money(pending), '#dc2626', rcHayProyeccion ? 'Prorrateado por artículo filtrado' : 'Consignacion ya cuenta solo el pasivo real')}${kpi('Consignacion recibida', money(consignment), '#7c3aed', 'Mercancia en resguardo, aun no es deuda')}${kpi('Pasivo real consignacion', money(consigLiabilityTotal), consigLiabilityTotal > 0 ? '#dc2626' : '#16a34a', `${money(consigPendingStockTotal)} en inventario sin vender`)}${kpi('Piezas recibidas', units, '#334155', `${real.reduce((sum, d) => sum + (d.lines || []).length, 0)} renglón(es)`)}${kpi('Ticket promedio', money(avg), '#d97706', 'por documento recibido')}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:15px;margin-bottom:20px;">${kpi('Tiempo promedio de entrega', avgLeadDays !== null ? `${avgLeadDays.toFixed(1)} dias` : 'Sin datos', '#0891b2', leadSamples.length ? `${leadSamples.length} recepcion(es) vinculada(s) a OC` : 'Requiere recepciones ligadas a una OC')}${kpi('OC retrasadas', `${lateOrders.length}`, lateOrders.length ? '#dc2626' : '#16a34a', lateOrders.length ? 'vs. fecha de entrega estimada' : 'Ninguna fuera de tiempo')}${kpi('Costo promedio por unidad', money(unitCost), '#0f766e', `${units} pza(s) recibidas`)}${kpi('Piezas en ordenes abiertas', pendingUnits, '#1e40af', `${openOrders.length} orden(es) pendiente(s)`)}</div>
        <div style="display:grid;grid-template-columns:minmax(0,1.2fr) minmax(280px,.8fr);gap:16px;margin-bottom:20px;"><div style="background:white;border:1px solid #e2e8f0;padding:18px;border-radius:10px;"><h3 style="margin:0 0 15px;color:#0f172a;font-size:16px;">Compras recibidas por mes${rcFiltroItem ? ' — solo lo filtrado' : ''}</h3>${chartByMonth(real, d => d.total, '#0f766e', '#1e40af')}</div><div style="background:white;border:1px solid #e2e8f0;padding:18px;border-radius:10px;"><h3 style="margin:0 0 12px;color:#0f172a;font-size:16px;">Por metodo / politica</h3>${bars(topMethods, receivedTotal, '#0f766e')}</div></div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-bottom:20px;"><div style="background:white;border:1px solid #e2e8f0;border-radius:10px;padding:18px;"><h3 style="margin:0 0 12px;font-size:16px;color:#0f172a;">Top proveedores${rcFiltroItem ? ' — de lo filtrado' : ''}</h3>${bars(topSuppliers, receivedTotal, '#1e40af')}</div><div style="background:white;border:1px solid #e2e8f0;border-radius:10px;padding:18px;"><h3 style="margin:0 0 12px;font-size:16px;color:#0f172a;">Lectura de control</h3><div style="display:grid;gap:10px;font-size:13px;color:#334155;"><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;"><strong style="display:block;color:#0f172a;">Documentos mostrados</strong>${rows.length}</div><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;"><strong style="display:block;color:#0f172a;">Recepciones / directas</strong>${real.length}</div><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;"><strong style="display:block;color:#0f172a;">Saldo vs recibido</strong>${receivedTotal > 0 ? ((pending / receivedTotal) * 100).toFixed(1) : '0.0'}%</div></div></div></div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-bottom:20px;"><div style="background:white;border:1px solid #e2e8f0;border-radius:10px;padding:18px;"><h3 style="margin:0 0 4px;font-size:16px;color:#0f172a;">Tiempos de entrega por proveedor</h3><p style="margin:0 0 10px;font-size:12px;color:#64748b;">Dias promedio entre emision de OC y recepcion.</p>${statBars(supplierLead, v => `${v} d`, '#0891b2')}</div><div style="background:white;border:1px solid #e2e8f0;border-radius:10px;padding:18px;"><h3 style="margin:0 0 4px;font-size:16px;color:#0f172a;">Cobertura y desplazamiento por categoria${rcFiltroItem ? ' — solo categorías de lo filtrado' : ''}</h3><p style="margin:0 0 10px;font-size:12px;color:#64748b;">Stock actual vs. ventas de los ultimos 90 dias.</p><div style="overflow-x:auto;">${coverageTable}</div></div></div>
        <div style="background:white;border:1px solid #e2e8f0;padding:18px;border-radius:10px;margin-bottom:20px;"><h3 style="margin:0 0 4px;color:#0f172a;font-size:16px;">Consignacion: pasivo real por proveedor${rcFiltroItem ? ' <small style="font-weight:600;color:#94a3b8;">(es por proveedor; no cambia con producto/categoría)</small>' : ''}</h3><p style="margin:0 0 12px;font-size:12px;color:#64748b;">Independiente de los filtros de fecha: refleja el saldo vigente hoy, no el movimiento del periodo.${consigAdvanceAvailableTotal > 0.01 ? ` Anticipos disponibles sin aplicar: ${money(consigAdvanceAvailableTotal)}.` : ''}</p>${consigPanel}</div>
        <div style="background:white;border:1px solid #e2e8f0;padding:18px;border-radius:10px;margin-bottom:20px;"><h3 style="margin:0 0 4px;color:#0f172a;font-size:16px;">Detalle de Compras (${rows.length})${rcFiltroItem ? ' — solo los artículos filtrados' : ''}</h3><p style="margin:0 0 12px;font-size:12px;color:#64748b;">Da clic en una compra para ver sus productos, costos, importes, forma de pago, plazo y pagos realizados.</p><div style="overflow-x:auto;">${table}</div></div>
        <div style="background:white;border:1px solid #e2e8f0;padding:18px;border-radius:10px;"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:15px;"><div><h3 style="margin:0;color:#0f172a;font-size:16px;">Detalle por Producto (${productDetailRows.length})</h3><p style="margin:4px 0 0;font-size:12px;color:#64748b;">Precios pagados, fechas, unidades y si se compró solo o junto con otros, según los filtros de arriba. Da clic en un producto para ver su historial.</p></div><div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;"><input type="search" id="rcpBuscarProducto" placeholder="Buscar producto..." oninput="filtrarDetalleProductoCompras(this.value)" style="padding:9px;border:1px solid #cbd5e1;border-radius:6px;min-width:200px;"><button onclick="exportarDetalleProductoCompras()" style="padding:10px 18px;background:#16a34a;color:white;border:none;border-radius:7px;cursor:pointer;font-weight:bold;">Exportar CSV</button></div></div>${productDetailHtml}</div>`;
        const cf = window._rplusCompraFiltros || {};
        if (document.getElementById('rcProveedorFiltro')) document.getElementById('rcProveedorFiltro').value = cf.supplier || '';
        if (document.getElementById('rcConsignacion')) document.getElementById('rcConsignacion').value = cf.consignacion || '';
        if (document.getElementById('rcCategoria')) document.getElementById('rcCategoria').value = cf.category || '';
        if (document.getElementById('rcSubcategoria')) document.getElementById('rcSubcategoria').value = cf.subcategory || '';
        if (document.getElementById('rcTipo')) document.getElementById('rcTipo').value = cf.type || 'todos';
        if (document.getElementById('rcEstado')) document.getElementById('rcEstado').value = cf.status || 'operativas';
        if (document.getElementById('rcOrden')) document.getElementById('rcOrden').value = cf.order || 'fecha_desc';
    };

    window.exportarReporteCompras = function() {
        const rows = filteredPurchases();
        const unitCostRow = d => d.units > 0 ? (d.total / d.units) : 0;
        let csv = 'Folio,Fecha,Proveedor,Categoria,Subcategoria,Tipo,Metodo,Articulos,Unidades,CostoPorUnidad,Total,Pagado,Saldo,Estatus,Consignacion,Referencia,DiasEntrega,DiasAbierta,DiasDeRetraso\n';
        rows.forEach(d => {
            const items = d.items.map(a => `${a.cantidadRec ?? a.cantidad ?? 1}x ${a.nombre || a.productoNombre || a.producto || ''}`).join(' | ');
            csv += `"${d.folio}","${d.dateText}","${d.supplier}","${(d.categories || []).join(' | ')}","${(d.subcategories || []).join(' | ')}","${d.type}","${d.method}","${items}",${d.units},${unitCostRow(d).toFixed(2)},${d.total},${d.paid},${d.balance},"${d.status}","${d.consignment ? 'Si' : 'No'}","${d.ref}",${d.leadDays ?? ''},${d.diasAbierta ?? ''},${d.lateDays ?? ''}\n`;
        });
        downloadCsv('reporte_compras', csv);
    };

    window.renderReporteLiquidezCortoPlazo = function() {
        const container = document.getElementById('runway-liquidez-contenido') || document.getElementById('reportes') || document.getElementById('dashboardContenido');
        if (!container) return;

        const today = new Date();
        const balances = {};
        const cashAccounts = arr('cuentasEfectivo');
        const cashList = cashAccounts.length ? cashAccounts : [{ id: 'efectivo', nombre: 'Efectivo Principal', saldo: 0 }];
        const debitAccounts = arr('tarjetasConfig').filter(t => String(t.tipo || '').toLowerCase() === 'debito');
        const defaultCashId = cashList[0]?.id || 'efectivo';

        cashList.forEach(c => { balances[String(c.id || 'efectivo')] = 0; });
        debitAccounts.forEach(t => {
            const id = String(t.banco || t.id || '');
            if (id) balances[id] = Number(t.saldoInicial || 0) || 0;
        });

        arr('movimientosCaja').forEach(m => {
            const type = String(m.tipo || '').toLowerCase();
            const amount = Number(m.monto || 0) || 0;
            // 🛡️ Regla compartida con Bancos/Corte de Caja (movimientoPerteneceACuenta + aliases).
            const account = window.claveLiquidezMovimiento(m, cashList, debitAccounts);
            if (account !== null && balances[account] !== undefined) balances[account] += type === 'ingreso' ? amount : -amount;
        });

        const initialLiquidity = Object.values(balances).reduce((s, v) => s + (Number(v) || 0), 0);
        const months = [];
        for (let i = 0; i < 6; i++) {
            const d = new Date(today.getFullYear(), today.getMonth() + i, 1);
            months.push({
                key: `${d.getFullYear()}-${d.getMonth()}`,
                label: new Intl.DateTimeFormat('es-MX', { month: 'long', year: 'numeric' }).format(d).toUpperCase(),
                out: { cards: 0, suppliers: 0 },
                detail: { cards: {}, suppliers: {} },
                initial: 0,
                totalOut: 0,
                final: 0
            });
        }

        const findMonth = (date) => {
            if (!(date instanceof Date) || isNaN(date.getTime())) return months[0];
            const found = months.find(m => m.key === `${date.getFullYear()}-${date.getMonth()}`);
            if (found) return found;
            return date < today ? months[0] : months[months.length - 1];
        };

        arr('cuentasMSI').forEach(msi => {
            (Array.isArray(msi.calendario) ? msi.calendario : []).forEach(payment => {
                if (payment.estado === 'Pagado' || payment.estado === 'Cancelado') return;
                const amount = Math.max(0, (Number(payment.monto || 0) || 0) - (Number(payment.montoAbonado || 0) || 0));
                if (amount <= 0) return;
                const dest = findMonth(parseDate(payment.fecha));
                dest.out.cards += amount;
                const label = msi.banco || msi.concepto || 'Tarjeta';
                dest.detail.cards[label] = (dest.detail.cards[label] || 0) + amount;
            });
        });

        arr('cuentasPorPagar').forEach(cp => {
            const amount = Number(cp.saldoPendiente || 0) || 0;
            if (amount <= 0 || cp.esConsignacion) return;
            const dest = findMonth(parseDate(cp.vencimientoIso || cp.vencimiento || cp.fecha));
            dest.out.suppliers += amount;
            const label = cp.proveedor || cp.proveedorNombre || 'Proveedor';
            dest.detail.suppliers[label] = (dest.detail.suppliers[label] || 0) + amount;
        });

        months.forEach(m => { m.totalOut = m.out.cards + m.out.suppliers; });
        const visibleMonths = months.filter(m => m.totalOut > 0.009);

        let running = initialLiquidity;
        let covered = 0;
        visibleMonths.forEach(m => {
            m.initial = running;
            m.final = m.initial - m.totalOut;
            if (m.final >= 0) covered += 1;
            else if (m.initial > 0 && m.totalOut > 0) covered += m.initial / m.totalOut;
            running = m.final;
        });

        const tooltip = (obj) => Object.entries(obj)
            .filter(([, v]) => Math.abs(Number(v) || 0) > 0)
            .map(([k, v]) => `${k}: ${money(v)}`)
            .join('\n') || 'Sin desglose';
        const firstCommitment = visibleMonths[0];
        const colSpan = Math.max(2, visibleMonths.length + 1);
        const table = visibleMonths.length ? `
            <div style="overflow-x:auto;">
                <table style="width:100%;min-width:850px;border-collapse:collapse;font-size:13px;">
                    <thead><tr>
                        <th style="padding:15px;background:#f1f5f9;text-align:left;border-bottom:2px solid #cbd5e1;width:260px;">Cascada de amortizacion</th>
                        ${visibleMonths.map(m => `<th style="padding:15px;background:#f8fafc;text-align:center;border-bottom:2px solid #cbd5e1;font-weight:bold;">${m.label}</th>`).join('')}
                    </tr></thead>
                    <tbody>
                        <tr style="background:#f0fdf4;">
                            <td style="padding:12px 15px;font-weight:bold;color:#16a34a;">LIQUIDEZ INICIAL DISPONIBLE</td>
                            ${visibleMonths.map((m, i) => `<td title="${i === 0 ? tooltip(balances) : `Remanente anterior aplicado a ${m.label}`}" style="padding:12px;text-align:center;color:#16a34a;font-weight:bold;cursor:help;border-bottom:1px dotted #86efac;">${money(m.initial)}</td>`).join('')}
                        </tr>
                        <tr><td colspan="${colSpan}" style="background:#fff1f2;color:#be123c;font-weight:bold;padding:8px 15px;font-size:12px;border-top:1px solid #fda4af;">(-) Egresos ineludibles</td></tr>
                        <tr style="border-bottom:1px solid #f1f5f9;">
                            <td style="padding:10px 15px;color:#475569;">Tarjetas bancarias (MSI real)</td>
                            ${visibleMonths.map(m => `<td title="${tooltip(m.detail.cards)}" style="padding:10px;text-align:center;color:#dc2626;cursor:help;">${money(m.out.cards)}</td>`).join('')}
                        </tr>
                        <tr style="border-bottom:2px solid #cbd5e1;">
                            <td style="padding:10px 15px;color:#475569;">Proveedores CXP</td>
                            ${visibleMonths.map(m => `<td title="${tooltip(m.detail.suppliers)}" style="padding:10px;text-align:center;color:#dc2626;cursor:help;">${money(m.out.suppliers)}</td>`).join('')}
                        </tr>
                        <tr style="background:#eff6ff;border-bottom:2px solid #cbd5e1;">
                            <td style="padding:14px 15px;font-weight:900;color:#1e40af;">(=) LIQUIDEZ FINAL AL CIERRE</td>
                            ${visibleMonths.map(m => `<td style="padding:14px;text-align:center;font-weight:900;color:${m.final < 0 ? '#dc2626' : '#1e40af'};background:${m.final < 0 ? '#fef2f2' : 'transparent'};">${money(m.final)}</td>`).join('')}
                        </tr>
                    </tbody>
                </table>
            </div>`
            : `<div style="padding:34px;text-align:center;color:#64748b;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;">No hay compromisos por cubrir en los proximos meses proyectados. La liquidez permanece disponible.</div>`;

        container.innerHTML = `
            <div style="background:white;padding:20px;border-radius:12px;box-shadow:0 10px 25px rgba(0,0,0,0.05);margin-top:15px;margin-bottom:30px;">
                <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #e2e8f0;padding-bottom:15px;margin-bottom:20px;gap:12px;flex-wrap:wrap;">
                    <div>
                        <h2 style="margin:0;color:#065f46;font-size:24px;">Valuacion de Liquidez (Runway Financiero)</h2>
                        <p style="margin:0;color:#64748b;font-size:14px;">Meses sin compromisos se ocultan; la liquidez se arrastra al siguiente mes con obligaciones.</p>
                    </div>
                </div>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:15px;margin-bottom:20px;">
                    ${kpi('Efectivo + debito disponible', money(initialLiquidity), '#059669')}
                    ${kpi('Pista con compromisos', visibleMonths.length ? `${covered.toFixed(1)} Meses` : 'Sin compromisos', '#2563eb', `${visibleMonths.length} mes(es) con obligaciones`)}
                    ${kpi('Proximo mes con compromisos', money(firstCommitment?.totalOut || 0), '#be123c', firstCommitment ? firstCommitment.label : 'Sin compromisos')}
                </div>
                ${table}
            </div>`;
    };

    function downloadCsv(prefix, csv) {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        const today = window.obtenerHoyInputMX ? window.obtenerHoyInputMX() : (() => {
            const d = new Date();
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        })();
        link.setAttribute('download', `${prefix}_${today}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }
})();
