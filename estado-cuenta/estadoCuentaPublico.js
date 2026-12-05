// ================================================================
// 🔗 ESTADO DE CUENTA EN LÍNEA PARA EL CLIENTE (solo consulta)
// Carpeta estado-cuenta/:  index.html = página pública del cliente · estadoCuentaPublico.js = este servicio (lo carga el POS)
//
// Cada cliente puede tener UN enlace  /estado-cuenta/?t=<código>  que abre una página de solo
// lectura con SUS cuentas. El código es aleatorio (192 bits) y es lo único que da acceso.
//
// Cómo funciona:
//   1. Tabla local/sincronizada `enlacesEstadoCuenta`: qué clientes tienen enlace activo.
//   2. Por cada enlace activo se mantiene un documento espejo en Firestore:
//        estadosCuentaPublicos/{código}
//      con una copia SANEADA (lista blanca de campos) de las cuentas, pagarés y abonos del cliente.
//      NUNCA se copian riesgo, notas de cobranza, promesas, costos, cuentas bancarias, usuarios,
//      referencias de pago, teléfono ni dirección.
//   3. Los saldos, vencidos, "liquidar hoy" y posibles moratorios NO se guardan calculados: la
//      página los calcula al abrirse con la misma lógica de cobranza/motor.js, para que siempre
//      sean los de HOY.
//   4. El espejo se refresca solo cuando se escribe cuentasPorCobrar o pagaresSistema en este
//      dispositivo (registrar, corregir o eliminar un abono), con una pausa de 4 s.
//
// Revocar un enlace = borrar su espejo (y quitarlo de la tabla): la página deja de funcionar.
// ================================================================
const EstadoCuentaPublico = (function () {
    'use strict';

    const TABLA = 'enlacesEstadoCuenta';
    const COLECCION = 'estadosCuentaPublicos';
    const ESPERA_MS = 4000;
    const _huellas = {};          // último contenido subido por código (evita escrituras repetidas)
    let _timer = null;
    let _enCurso = false;
    let _pendiente = false;

    // ---------------------------------------------------------------- utilidades
    function _norm(v) {
        return String(v || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }
    function _esc(v) {
        return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function _claveCliente(clienteId, nombre) {
        const id = String(clienteId || '').trim();
        return id ? 'id:' + id : 'n:' + _norm(nombre);
    }
    function _enlaces() {
        const l = StorageService.get(TABLA, []);
        return Array.isArray(l) ? l : [];
    }
    function _sesion() {
        try { return JSON.parse(sessionStorage.getItem('sesionActiva') || 'null') || {}; } catch (e) { return {}; }
    }
    function _firebaseListo() {
        return !!(window._firebaseActivo && window._db);
    }
    // 24 bytes aleatorios del navegador en base64url (32 caracteres, 192 bits)
    function _generarCodigo() {
        const b = new Uint8Array(24);
        crypto.getRandomValues(b);
        let s = '';
        b.forEach(x => { s += String.fromCharCode(x); });
        return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    function urlDe(enlace) {
        return location.origin + '/estado-cuenta/?t=' + enlace.token;
    }

    // ---------------------------------------------------------------- saneado (lista blanca)
    function _pick(o, claves) {
        const r = {};
        if (!o || typeof o !== 'object') return r;
        claves.forEach(k => {
            const v = o[k];
            if (v !== undefined && v !== null && typeof v !== 'function') r[k] = v;
        });
        return r;
    }

    // Campos que lee cobranza/motor.js + los que necesita la página para mostrar.
    function _cuentaPublica(c) {
        const out = _pick(c, [
            'folio', 'estado', 'estatus', 'fecha', 'fechaIso', 'fechaVenta', 'fechaVentaIso',
            'meses', 'plazoMeses', 'periodicidad', 'saldoActual', 'totalContadoOriginal', 'totalMercancia',
            'enganche', 'engancheRecibido',
            'fechaFinalPago', 'fechaFinalCredito', 'fechaFinCredito', 'fechaLiquidacionLimite'
        ]);
        out.nombre = c.nombre || c.clienteNombre || '';
        if (c.plan && typeof c.plan === 'object') out.plan = _pick(c.plan, ['meses', 'total', 'pagos']);
        out.articulos = (Array.isArray(c.articulos) ? c.articulos : [])
            .map(a => _pick(a, ['nombre', 'cantidad', 'precio', 'precioContado']));
        // Escalera de precios congelada: solo valores simples de cada renglón
        if (Array.isArray(c.saldosPorMes)) {
            out.saldosPorMes = c.saldosPorMes.map(x => {
                if (!x || typeof x !== 'object') return x;
                const r = {};
                Object.keys(x).forEach(k => { if (x[k] === null || typeof x[k] !== 'object') r[k] = x[k]; });
                return r;
            });
        }
        // Historial COMPLETO de abonos, sin cuenta bancaria, referencia, usuario ni notas
        out.abonos = (Array.isArray(c.abonos) ? c.abonos : []).map(a => _pick(a, [
            'monto', 'montoAbonado', 'fecha', 'fechaAbonoIso', 'fechaIso', 'fechaAbonoStr', 'fechaAbono',
            'fechaCaptura', 'cancelado', 'canceladoPorVenta', 'canceladoPorApartado', 'tipo'
        ]));
        out.cargosMoratorios = (Array.isArray(c.cargosMoratorios) ? c.cargosMoratorios : [])
            .map(m => _pick(m, ['monto', 'montoAbonado', 'tipo', 'cancelado', 'anulado', 'fecha', 'fechaIso', 'mesesCubiertos']));
        return out;
    }
    function _pagarePublico(p) {
        return _pick(p, ['folio', 'numeroPagere', 'estado', 'monto', 'montoAbonado', 'fechaVencimiento']);
    }

    function _cuentasDelCliente(clienteId, nombre) {
        const idBuscado = String(clienteId || '').trim();
        const nombreBuscado = _norm(nombre);
        return StorageService.get('cuentasPorCobrar', []).filter(c => {
            if (!c) return false;
            const est = String(c.estado || c.estatus || '').toLowerCase();
            if (est.includes('cancel') || c.incobrable === true) return false;
            const idCuenta = String(c.clienteId ?? c.cliente?.id ?? c.idCliente ?? c.cliente?.clienteId ?? '').trim();
            const nombreCuenta = _norm(c.clienteNombre || c.nombre || c.cliente?.nombre || c.datosVenta?.cliente?.nombre || '');
            return (idBuscado && idCuenta && idCuenta === idBuscado) ||
                   (nombreBuscado && nombreCuenta && nombreCuenta === nombreBuscado);
        });
    }

    function _construirEspejo(enlace) {
        const cuentas = _cuentasDelCliente(enlace.clienteId, enlace.clienteNombre);
        const porFolio = {};
        StorageService.get('pagaresSistema', []).forEach(p => {
            if (!p) return;
            (porFolio[String(p.folio)] = porFolio[String(p.folio)] || []).push(_pagarePublico(p));
        });
        const doc = {
            v: 1,
            nombre: enlace.clienteNombre || '',
            actualizado: Date.now(),
            cuentas: cuentas.map(c => ({ cuenta: _cuentaPublica(c), pagares: porFolio[String(c.folio)] || [] }))
        };
        // Quita undefined y funciones (Firestore no los admite)
        return JSON.parse(JSON.stringify(doc));
    }

    // ---------------------------------------------------------------- subida del espejo
    async function _subir(enlace, forzar) {
        if (!_firebaseListo()) return false;
        const doc = _construirEspejo(enlace);
        const huella = JSON.stringify({ ...doc, actualizado: 0 });
        if (!forzar && _huellas[enlace.token] === huella) return true;
        await window._db.collection(COLECCION).doc(enlace.token).set(doc);
        _huellas[enlace.token] = huella;
        return true;
    }

    async function refrescarTodos(forzar) {
        if (_enCurso) { _pendiente = true; return; }
        _enCurso = true;
        try {
            const activos = _enlaces().filter(e => e && e.token && e.activo !== false);
            for (const e of activos) {
                try { await _subir(e, !!forzar); }
                catch (err) { console.warn('No se pudo actualizar el estado de cuenta en línea de', e.clienteNombre, err); }
            }
        } finally {
            _enCurso = false;
            if (_pendiente) { _pendiente = false; programarRefresco(); }
        }
    }

    function programarRefresco() {
        if (!_enlaces().some(e => e && e.activo !== false)) return;   // nadie tiene enlace: nada que hacer
        clearTimeout(_timer);
        _timer = setTimeout(() => { refrescarTodos(false); }, ESPERA_MS);
    }

    // ---------------------------------------------------------------- altas y bajas
    function buscarDeCliente(clienteId, nombre) {
        const clave = _claveCliente(clienteId, nombre);
        return _enlaces().find(e => e && e.clave === clave && e.activo !== false) || null;
    }

    async function generar(clienteId, nombre) {
        if (!_firebaseListo()) throw new Error('Sin conexión con la nube: el enlace necesita Firebase activo.');
        const existente = buscarDeCliente(clienteId, nombre);
        if (existente) return existente;
        if (_cuentasDelCliente(clienteId, nombre).length === 0) throw new Error('Este cliente no tiene cuentas a crédito.');
        const ses = _sesion();
        const enlace = {
            token: _generarCodigo(),
            clave: _claveCliente(clienteId, nombre),
            clienteId: clienteId || '',
            clienteNombre: nombre || '',
            creado: new Date().toISOString(),
            creadoPor: ses.nombre || ses.usuario || '',
            activo: true
        };
        await _subir(enlace, true);                                   // primero el espejo: el enlace nace funcionando
        await StorageService.setInmediato(TABLA, [..._enlaces(), enlace]);
        window.AuditService?.log?.({
            accion: 'ESTADO_CUENTA_ENLACE_GENERADO', modulo: 'Estado de cuenta', entidad: enlace.clienteNombre,
            entidadId: enlace.clave, detalle: 'Se generó el enlace de consulta en línea para el cliente.', severidad: 'info'
        });
        return enlace;
    }

    async function desactivar(token) {
        const enlace = _enlaces().find(e => e && e.token === token);
        if (!enlace) return false;
        if (_firebaseListo()) await window._db.collection(COLECCION).doc(token).delete();   // si falla, NO se quita de la tabla
        delete _huellas[token];
        await StorageService.setInmediato(TABLA, _enlaces().filter(e => e && e.token !== token));
        window.AuditService?.log?.({
            accion: 'ESTADO_CUENTA_ENLACE_DESACTIVADO', modulo: 'Estado de cuenta', entidad: enlace.clienteNombre,
            entidadId: enlace.clave, detalle: 'Se desactivó el enlace de consulta en línea del cliente.', severidad: 'info'
        });
        return true;
    }

    // ---------------------------------------------------------------- panel (ventana)
    function _telefono10(clienteId, nombre) {
        const c = _cuentasDelCliente(clienteId, nombre).find(x => String(x.telefono || x.clienteTelefono || '').replace(/\D/g, '').length >= 10);
        const d = String(c ? (c.telefono || c.clienteTelefono) : '').replace(/\D/g, '');
        return d.length >= 10 ? d.slice(-10) : '';
    }

    function _cerrarPanel() {
        const el = document.getElementById('ecpOverlay');
        if (el) el.remove();
    }

    async function _copiar(texto) {
        try { await navigator.clipboard.writeText(texto); return true; }
        catch (e) {
            const t = document.createElement('textarea');
            t.value = texto; t.style.position = 'fixed'; t.style.opacity = '0';
            document.body.appendChild(t); t.select();
            let ok = false; try { ok = document.execCommand('copy'); } catch (e2) {}
            t.remove(); return ok;
        }
    }

    function abrirPanel(clienteId, nombre) {
        if (!String(clienteId || '').trim() && !String(nombre || '').trim()) {
            alert('Primero selecciona un cliente y genera su reporte.');
            return;
        }
        _cerrarPanel();
        const overlay = document.createElement('div');
        overlay.id = 'ecpOverlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px;';
        overlay.addEventListener('click', ev => { if (ev.target === overlay) _cerrarPanel(); });
        const caja = document.createElement('div');
        caja.style.cssText = 'background:#fff;border-radius:14px;max-width:480px;width:100%;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,.35);max-height:90vh;overflow:auto;';
        overlay.appendChild(caja);
        document.body.appendChild(overlay);

        const btn = (id, txt, color) => `<button id="${id}" style="padding:11px 14px;background:${color};color:#fff;border:none;border-radius:8px;font-weight:bold;cursor:pointer;font-size:14px;">${txt}</button>`;

        const pintar = (mensaje) => {
            const enlace = buscarDeCliente(clienteId, nombre);
            let cuerpo;
            if (!enlace) {
                cuerpo = `
                    <p style="color:#475569;font-size:14px;line-height:1.5;margin:0 0 14px;">
                        Genera un enlace personal para que <b>${_esc(nombre)}</b> consulte en línea, solo lectura, el estado de sus cuentas:
                        saldo, plan de pagos, historial de abonos y cuánto liquidaría hoy. Se actualiza solo cuando se registra un abono.
                    </p>
                    <div style="display:flex;gap:10px;flex-wrap:wrap;">${btn('ecpGenerar', '🔗 Generar enlace', '#1e40af')}${btn('ecpCerrar', 'Cerrar', '#64748b')}</div>`;
            } else {
                const url = urlDe(enlace);
                cuerpo = `
                    <p style="color:#475569;font-size:13px;margin:0 0 8px;">Cualquiera que tenga este enlace verá las cuentas de <b>${_esc(nombre)}</b>. Envíalo solo a él.</p>
                    <input id="ecpUrl" readonly value="${_esc(url)}" style="width:100%;padding:11px;border:2px solid #cbd5e1;border-radius:8px;font-size:13px;margin-bottom:12px;">
                    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
                        ${btn('ecpCopiar', '📋 Copiar', '#1e40af')}${btn('ecpWhats', '💬 WhatsApp', '#16a34a')}${btn('ecpActualizar', '🔄 Actualizar ahora', '#d97706')}
                    </div>
                    <div style="display:flex;gap:10px;flex-wrap:wrap;">${btn('ecpDesactivar', '⛔ Desactivar enlace', '#dc2626')}${btn('ecpCerrar', 'Cerrar', '#64748b')}</div>
                    <div id="ecpMsg" style="margin-top:10px;font-size:13px;color:#16a34a;min-height:18px;">${_esc(mensaje || '')}</div>`;
            }
            caja.innerHTML = `<h3 style="margin:0 0 10px;color:#0f172a;">🔗 Estado de cuenta en línea</h3>${cuerpo}`;
            const $ = id => document.getElementById(id);
            const msg = t => { const m = $('ecpMsg'); if (m) m.textContent = t; };
            $('ecpCerrar')?.addEventListener('click', _cerrarPanel);
            $('ecpGenerar')?.addEventListener('click', async () => {
                const b = $('ecpGenerar'); b.disabled = true; b.textContent = 'Generando...';
                try { await generar(clienteId, nombre); pintar('Enlace generado.'); }
                catch (e) { alert('No se pudo generar el enlace: ' + (e.message || e)); pintar(); }
            });
            $('ecpCopiar')?.addEventListener('click', async () => { msg((await _copiar(urlDe(enlace))) ? 'Enlace copiado.' : 'No se pudo copiar; selecciónalo y cópialo a mano.'); });
            $('ecpWhats')?.addEventListener('click', () => {
                const tel = _telefono10(clienteId, nombre);
                const primer = String(nombre || '').trim().split(/\s+/)[0] || '';
                const texto = `Hola ${primer}, aquí puedes consultar el estado de tu cuenta en Mueblería Mi Pueblito: ${urlDe(enlace)}`;
                window.open((tel ? 'https://wa.me/52' + tel : 'https://wa.me/') + '?text=' + encodeURIComponent(texto), '_blank');
            });
            $('ecpActualizar')?.addEventListener('click', async () => {
                msg('Actualizando...');
                try { await _subir(enlace, true); msg('Actualizado.'); } catch (e) { msg('No se pudo actualizar: ' + (e.message || e)); }
            });
            $('ecpDesactivar')?.addEventListener('click', async () => {
                if (!confirm('El enlace dejará de funcionar de inmediato. ¿Desactivarlo?')) return;
                try { await desactivar(enlace.token); pintar('Enlace desactivado.'); }
                catch (e) { alert('No se pudo desactivar: ' + (e.message || e)); }
            });
        };
        pintar();
    }

    // ---------------------------------------------------------------- arranque
    // Refresca los espejos cuando ESTE dispositivo escribe cuentas o pagarés (abono nuevo, corrección, etc.)
    window.__storageObservadores = window.__storageObservadores || {};
    ['cuentasPorCobrar', 'pagaresSistema'].forEach(tabla => {
        const previo = window.__storageObservadores[tabla];
        window.__storageObservadores[tabla] = function (k) {
            if (typeof previo === 'function') previo(k);
            programarRefresco();
        };
    });

    return { abrirPanel, generar, desactivar, buscarDeCliente, refrescarTodos, programarRefresco, urlDe, _construirEspejo, _cuentaPublica };
})();
window.EstadoCuentaPublico = EstadoCuentaPublico;
