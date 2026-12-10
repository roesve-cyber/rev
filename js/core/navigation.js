// ===== CONTROL DE NAVEGACIÓN Y BOTÓN "ATRÁS" (PWA) =====

// ===== CONTROL DE NAVEGACIÓN Y BOTÓN "ATRÁS" (PWA) =====

// ===== PILA DE NAVEGACIÓN PROPIA (independiente de history.pushState) =====
// Por qué: dentro de una PWA instalada o un WebView de celular,
// history.pushState/popstate del navegador es notoriamente poco confiable —
// en muchos casos el primer "atrás" cierra la app entera en vez de regresar
// a la vista anterior, aunque técnicamente se hayan hecho pushState (que es
// justo lo que le pasaba a Roberto: entrar a una opción y que un solo
// "atrás" saliera del sistema). Para no depender del comportamiento nativo,
// se lleva una pila propia en memoria (window._navPila) con el registro real
// de qué vistas visitó el usuario y en qué orden. El evento popstate del
// navegador se usa solo como "disparador": cada vez que se consume, se
// vuelve a anclar un history.state extra para que SIEMPRE quede algo qué
// consumir antes de poder salir de verdad de la app -- salvo cuando ya se
// llegó de nuevo a "inicio" sin nada detrás, donde SÍ se deja salir (como
// cualquier app: un "atrás" desde la pantalla principal, sale).
window._navPila = ['inicio'];

function _navApilar(vistaId) {
    // No apilar si es la misma vista que ya está arriba (evita que
    // re-renders repetidos de la misma pantalla inflen la pila).
    if (window._navPila[window._navPila.length - 1] === vistaId) return;
    window._navPila.push(vistaId);
    // Límite razonable para no crecer sin fin en una sesión muy larga.
    if (window._navPila.length > 50) window._navPila.shift();
}

function _navAnclarHistorial(vistaId) {
    try {
        history.replaceState({ vista: vistaId, _ancla: true }, '', `#${vistaId}`);
        history.pushState({ vista: vistaId, _ancla: true }, '', `#${vistaId}`);
    } catch (e) { /* noop */ }
}

function _navGrupoVista(vistaId) {
    const operacion = new Set([
    'tienda', 'carrito', 'seleccionarcliente', 'apartados', 'entregas',
    'cotizaciones', 'listaprecios', 'garantias',
    'cuentasxcobrar', 'gestion-datos-cliente', 'estadoCuentaCliente', 'abonosdirectos',
    'mi-cartera-dia', 'cupones-activos'
]);
    if (operacion.has(vistaId)) return 'operacion';
    return 'otro';
}

// Vistas a las que un vendedor puede llegar, sin importar por dónde llegue
// (menú, hash de la URL escrito a mano, botón "atrás", etc). Debe reflejar
// exactamente lo que hay dentro del submenú OPERACION (sub-ventas) en
// index.html, más las vistas de flujo que no tienen botón propio.
const _NAV_VISTAS_PERMITIDAS_VENDEDOR = new Set([
    'inicio', 'tienda', 'carrito', 'seleccionarcliente',
    'cotizaciones', 'listaprecios',
    'apartados', 'entregas',
    'cuentasxcobrar', 'estadoCuentaCliente', 'gestion-datos-cliente', 'reporte-abonos-enganches',
    'reimprimir-venta', 'garantias',
    'mi-cartera-dia', 'cupones-activos'
]);

function _navPermitidoParaVendedor(vistaId) {
    return _NAV_VISTAS_PERMITIDAS_VENDEDOR.has(vistaId);
}

function _navLimpiarFiltrosOperacion() {
    if (typeof window.resetFiltrosCatalogo === 'function') window.resetFiltrosCatalogo();
    [
        'buscarCliente',
        'filtroClienteCobranza',
        'filtroEstadoCobranza',
        'filtroClienteAbonoDirecto',
        'filtroVisorCreditos',
        'filtroEstadoVisorCreditos'
    ].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        if (el.tagName === 'SELECT') el.selectedIndex = 0;
        else el.value = '';
    });
    window._clienteGestionSeleccionado = null;
}

window.navA = function(vistaId, isPopState = false) {
    // 📱 En celular no hay Dashboard: se aterriza en Inicio (ahí está el acceso grande a
    // "Aplicar abono directo"). Cubre login por correo, login por PIN, hash viejo (#dashboard) y menú.
    if (vistaId === 'dashboard' && window.matchMedia && window.matchMedia('(max-width: 600px)').matches) {
        vistaId = 'inicio';
    }
    const rutasRetiradas = {
        cobranzaesperada: { vista: 'reportes', render: 'compromisos' },
        agendacobros: { vista: 'reportes', render: 'cartera' },
        clientesmorosos: { vista: 'reportes', render: 'cartera' },
        flujocaja: { vista: 'reporte-flujo', render: 'flujo' },
        proyeccion: { vista: 'reportes', render: 'compromisos' },
        'reporte-rentabilidad': { vista: 'reporte-ventas', render: 'ventas' },
        // id anterior de Publicidad: los bloqueadores de anuncios ocultan #publicidad
        publicidad: { vista: 'mkt-productos' }
    };
    const redireccionRetirada = rutasRetiradas[vistaId] || null;
    if (redireccionRetirada) vistaId = redireccionRetirada.vista;

    // CONTROL DE ACCESO REAL: hasta ahora el sidebar solo ocultaba botones,
    // pero cualquier vista se podía alcanzar escribiendo el hash a mano o con
    // el botón "atrás". Si la sesión activa es de vendedor, se bloquea aquí
    // cualquier vista fuera de su lista permitida, sin importar cómo se haya
    // invocado navA().
    const _sesionNav = typeof getSesion === 'function' ? getSesion() : null;
    if (_sesionNav?.rol === 'vendedor' && !_navPermitidoParaVendedor(vistaId)) {
        console.warn('[nav] Acceso bloqueado a vista no autorizada para vendedor:', vistaId);
        if (vistaId !== 'tienda') {
            navA('tienda', isPopState);
        }
        return;
    }

    const vistaAnterior = window._vistaActualSistema || '';
    const grupoAnterior = _navGrupoVista(vistaAnterior);
    const grupoDestino = _navGrupoVista(vistaId);
    if (vistaAnterior && grupoAnterior === 'operacion' && grupoDestino !== 'operacion') {
        _navLimpiarFiltrosOperacion();
    }

    // 1. Ocultar todas las vistas
    document.querySelectorAll('.vista').forEach(v => {
        v.classList.add('oculto');
        v.style.display = 'none';
    });

    // 2. Mostrar la vista solicitada
    const vistaDestino = document.getElementById(vistaId);
    if (vistaDestino) {
        vistaDestino.classList.remove('oculto');
        vistaDestino.style.display = 'block';
    }

    // 3. AUTO-RENDERIZAR
    try {
        if (vistaId === 'inventario' && typeof renderInventario === 'function') renderInventario();
        if (vistaId === 'toma-inventario' && typeof renderTomaInventario === 'function') renderTomaInventario();
        if (vistaId === 'kardex-inventario' && typeof renderKardexInventario === 'function') renderKardexInventario();
        if (vistaId === 'auditoria-productos' && typeof renderHistorialCostosAuditoria === 'function') renderHistorialCostosAuditoria();
        if (vistaId === 'productos-visor' && window._visorProductoIdActual && typeof mostrarDetalleProductoMaestro === 'function') mostrarDetalleProductoMaestro(window._visorProductoIdActual);
        if (vistaId === 'tienda' && typeof mostrarProductos === 'function') mostrarProductos();
        else if (vistaId === 'tienda' && typeof renderTienda === 'function') renderTienda();
        if (vistaId === 'clientes' && typeof renderClientes === 'function') renderClientes();
        if (vistaId === 'proveedores' && typeof renderProveedores === 'function') renderProveedores();
        if (vistaId === 'cuentasxcobrar' && typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
        if (vistaId === 'estadoCuentaCliente' && typeof window.renderEstadoCuentaClienteConsolidado === 'function') window.renderEstadoCuentaClienteConsolidado();
        if (vistaId === 'abonosdirectos' && typeof renderAbonosDirectos === 'function') renderAbonosDirectos();
        if (vistaId === 'inicio' && typeof actualizarAccesoAbonoMovil === 'function') actualizarAccesoAbonoMovil();
        if (vistaId === 'visor-creditos' && typeof renderVisorCreditosCobranza === 'function') renderVisorCreditosCobranza();
        if (vistaId === 'listaprecios' && typeof renderListaPrecios === 'function') renderListaPrecios();
        if (vistaId === 'seleccionarcliente' && typeof renderSeleccionClienteVenta === 'function') {
            renderSeleccionClienteVenta();
            if (typeof renderResumenVentaCliente === 'function') renderResumenVentaCliente();
            if (typeof mostrarInfoCliente === 'function') mostrarInfoCliente();
        }
        if (vistaId === 'entregas' && typeof renderEntregas === 'function') renderEntregas();
        if (vistaId === 'apartados' && typeof renderApartados === 'function') renderApartados();
        if (vistaId === 'carrito' && typeof renderCarrito === 'function') renderCarrito();
        if (vistaId === 'garantias' && typeof renderControlGarantias === 'function') renderControlGarantias();
        if (vistaId === 'cuentas-bancarias' && typeof renderCuentasBancarias === 'function') renderCuentasBancarias();
        if (vistaId === 'bancos' && typeof renderBancosConfig === 'function') renderBancosConfig();
        if (vistaId === 'flujo-msi' && typeof renderDashboardMSI === 'function') renderDashboardMSI('Todos');
        if (vistaId === 'seguimiento-msi' && typeof renderCuentasMSI === 'function') renderCuentasMSI();
        if (vistaId === 'dashboard' && typeof renderDashboard === 'function') renderDashboard();
        if (vistaId === 'ordenescompra' && typeof renderListaOrdenesCompra === 'function') renderListaOrdenesCompra();
        if (vistaId === 'requisiciones' && typeof renderRequisiciones === 'function') renderRequisiciones();
        if (vistaId === 'radar-compras' && typeof renderRadarCompras === 'function') renderRadarCompras();
        if (vistaId === 'cuentasporpagar' && typeof renderCuentasPorPagar === 'function') renderCuentasPorPagar();
        if (vistaId === 'consignaciones' && typeof abrirGestorConsignaciones === 'function') abrirGestorConsignaciones();
        if (vistaId === 'compras' && typeof prepararVistaCompras === 'function') prepararVistaCompras();
        if (vistaId === 'cotizaciones' && typeof renderCotizaciones === 'function') renderCotizaciones();
        if (vistaId === 'cancelaciones' && typeof renderCancelaciones === 'function') renderCancelaciones();
        if (vistaId === 'corte-caja' && typeof renderCorteCaja === 'function') renderCorteCaja();
        if (vistaId === 'gestion-datos-cliente' && typeof renderGestionDatosCliente === 'function') renderGestionDatosCliente();
        if (vistaId === 'reporte-ventas' && typeof renderReporteVentas === 'function') renderReporteVentas();
        if (vistaId === 'reporte-compras' && typeof renderReporteCompras === 'function') renderReporteCompras();
        if (vistaId === 'reporte-flujo' && typeof renderReporteFlujo === 'function') renderReporteFlujo();
        if (vistaId === 'reimprimir-venta' && typeof renderReimprimirVenta === 'function') renderReimprimirVenta();
        if (vistaId === 'gastos' && typeof renderGestionGastos === 'function') renderGestionGastos();
        if (vistaId === 'estados-financieros' && typeof renderEstadosFinancieros === 'function') renderEstadosFinancieros();
        if (vistaId === 'reestructura-plazo' && typeof renderReestructuraPlazo === 'function') renderReestructuraPlazo();
        if (vistaId === 'vendedores' && typeof renderGestionVendedores === 'function') renderGestionVendedores();
        if (vistaId === 'mis-comisiones' && typeof renderMisComisiones === 'function') renderMisComisiones();
        if (vistaId === 'descuentos' && typeof renderGestionDescuentos === 'function') renderGestionDescuentos();
        if (vistaId === 'ubicaciones' && typeof renderUbicaciones === 'function') renderUbicaciones();
        if (vistaId === 'usuarios' && typeof renderGestionUsuarios === 'function') renderGestionUsuarios();
        if (vistaId === 'notificaciones-push' && typeof renderPushAutorizacionesConfig === 'function') renderPushAutorizacionesConfig();
        if (vistaId === 'puntos' && typeof renderPanelPuntos === 'function') renderPanelPuntos();
        if (vistaId === 'mkt-productos' && typeof renderPublicidad === 'function') renderPublicidad();
        if (redireccionRetirada?.render === 'compromisos' && typeof renderReporteCompromisos === 'function') renderReporteCompromisos();
        if (redireccionRetirada?.render === 'cartera' && typeof renderARC_v3 === 'function') renderARC_v3();
        if (redireccionRetirada?.render === 'flujo' && typeof renderReporteFlujo === 'function') renderReporteFlujo();
        if (redireccionRetirada?.render === 'ventas' && typeof renderReporteVentas === 'function') renderReporteVentas();
        if (vistaId === 'autorizaciones' && typeof renderPanelAutorizaciones === 'function') renderPanelAutorizaciones();
        
        // REPARACION: liga que faltaba para las categorias
        if (vistaId === 'configcategorias' && typeof renderCategorias === 'function') renderCategorias();
        
        // REPARACION: liga para cargar la tabla de Recepciones Pendientes
        if (vistaId === 'recepcion' && typeof renderRecepciones === 'function') renderRecepciones();
    } catch(e) { console.warn("Aviso renderizando vista:", e); }

    if (typeof window.cerrarSubmenusSidebar === 'function') {
        window.cerrarSubmenusSidebar();
    }

    // 4. RETRAER EL MENÚ AL SELECCIONAR ALGO Y QUITAR EL FONDO OSCURO (OVERLAY)
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('overlay');
    const appContainer = document.getElementById('app-container');
    
    if (window.innerWidth < 1024) {
        if (sidebar) sidebar.classList.remove('active');
        if (overlay) overlay.classList.remove('active');
    } else {
        if (sidebar && !sidebar.classList.contains('oculto-desktop')) {
            sidebar.classList.add('oculto-desktop');
            if (appContainer) appContainer.classList.add('full-width');
            if (overlay) overlay.classList.remove('active'); // <-- Apagamos el overlay al seleccionar
        }
    }

    // 5. GUARDAR EN EL HISTORIAL (pila propia + ancla del navegador -- ver
    // arriba por qué no basta con un pushState suelto).
    if (!isPopState) {
        _navApilar(vistaId);
        _navAnclarHistorial(vistaId);
    }
    window._vistaActualSistema = vistaId;
};

// ===== INTELIGENCIA DEL BOTÓN "ATRÁS" =====
window.addEventListener('popstate', (event) => {
    const sidebar = document.getElementById('sidebar');
    if (sidebar && sidebar.classList.contains('active')) {
        window.toggleMenu();
        _navAnclarHistorial(window._vistaActualSistema || 'inicio');
        return;
    }

    const modalAbierto = document.querySelector('.modal:not(.oculto), [data-modal]');
    if (modalAbierto) {
        if (modalAbierto.id) {
            modalAbierto.classList.add('oculto');
            modalAbierto.style.display = 'none';
        } else {
            modalAbierto.remove();
        }
        _navAnclarHistorial(window._vistaActualSistema || 'inicio');
        return;
    }

    // Quitar de la pila la vista actual (si sigue arriba) y pasar a la
    // anterior -- esta es la vista real a la que regresa el usuario, no lo
    // que diga event.state (que en PWA/WebView puede venir vacío o desfasado).
    if (window._navPila.length > 1 && window._navPila[window._navPila.length - 1] === window._vistaActualSistema) {
        window._navPila.pop();
    }
    const vistaPrevia = window._navPila[window._navPila.length - 1] || 'inicio';

    navA(vistaPrevia, true);

    // Si todavía queda algo en la pila detrás de esta vista, se vuelve a
    // anclar el historial para que el SIGUIENTE "atrás" lo siga
    // interceptando este mismo sistema. Si ya se llegó a "inicio" sin nada
    // detrás, se deja el historial tal cual -- el próximo "atrás" sale de la
    // app con normalidad, como cualquier otra.
    if (window._navPila.length > 1 || vistaPrevia !== 'inicio') {
        _navAnclarHistorial(vistaPrevia);
    }
});

// Guardar la vista inicial cuando el sistema arranca
document.addEventListener('DOMContentLoaded', () => {
    if (!window.location.pathname.includes("catalogo.html")) {
        window._navPila = ['inicio'];
        try { history.replaceState({ vista: 'inicio' }, '', '#inicio'); } catch(e) {}
    }
});

window.toggleMenu = function() {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('overlay');
    const appContainer = document.getElementById('app-container');

    if (!sidebar) return;

    if (window.innerWidth >= 1024) {
        sidebar.classList.toggle('oculto-desktop');
        if (appContainer) appContainer.classList.toggle('full-width');
        
        // 👇 MAGIA: Activar el "clic afuera" también en Computadora
        if (overlay) {
            if (!sidebar.classList.contains('oculto-desktop')) {
                overlay.classList.add('active'); // Prende el fondo oscuro
            } else {
                overlay.classList.remove('active'); // Apaga el fondo oscuro
            }
        }
    } else {
        sidebar.classList.toggle('active');
        if (overlay) overlay.classList.toggle('active');
    }
};
// ===== CONTROL DE SUBMENÚS =====
window.cerrarSubmenusSidebar = function() {
    document.querySelectorAll('#sidebar .submenu').forEach(submenu => {
        submenu.classList.add('oculto-submenu');
    });
    document.querySelectorAll('#sidebar .btn-desplegable').forEach(btn => {
        btn.classList.remove('open', 'active-menu');
    });
};

window.toggleSubmenu = function(submenuId) {
    const submenu = document.getElementById(submenuId);
    if (submenu) {
        // Alterna la clase que oculta/muestra el submenú
        const debeAbrir = submenu.classList.contains('oculto-submenu');
        if (typeof window.cerrarSubmenusSidebar === 'function') window.cerrarSubmenusSidebar();
        submenu.classList.toggle('oculto-submenu', !debeAbrir);
        const boton = document.querySelector(`.btn-desplegable[onclick*="${submenuId}"]`);
        if (boton) boton.classList.toggle('open', debeAbrir);
    }
};

// 👇 ESTE ES EL "CABLE" QUE FALTA PARA EL CLIC AFUERA
document.addEventListener('DOMContentLoaded', () => {
    const overlayEl = document.getElementById('overlay');
    if (overlayEl) {
        overlayEl.addEventListener('click', () => {
            const sidebar = document.getElementById('sidebar');
            // Si el menú está abierto en PC, lo cerramos
            if (window.innerWidth >= 1024 && sidebar && !sidebar.classList.contains('oculto-desktop')) {
                window.toggleMenu();
            } 
            // Si el menú está abierto en celular, lo cerramos
            else if (window.innerWidth < 1024 && sidebar && sidebar.classList.contains('active')) {
                window.toggleMenu();
            }
        });
    }

    document.querySelectorAll('#sidebar .submenu button, #sidebar .submenu li').forEach(opcion => {
        opcion.addEventListener('click', () => {
            setTimeout(() => {
                if (typeof window.cerrarSubmenusSidebar === 'function') window.cerrarSubmenusSidebar();
            }, 0);
        });
    });
});
