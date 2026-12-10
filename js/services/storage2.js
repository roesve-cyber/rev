// ===== STORAGE SERVICE (BLINDADO IDB + FIREBASE SYNC) =====
window.productoEstaActivo = function(producto) {
    if (!producto) return false;
    return producto.activo !== false && producto.Activo !== 0 && producto.Activo !== false;
};

window.filtrarProductosActivos = function(lista) {
    return (Array.isArray(lista) ? lista : []).filter(window.productoEstaActivo);
};

const StorageService = {
        _cache: {}, 
    _isReady: false,
    _usandoLocalForage: true,
    _syncStatusUnsubscribe: null,
    _syncRemotoEnCurso: null,
    _syncRemotoTimer: null,
    _syncTimers: {}, // <-- AGREGAR ESTO PARA CONTROLAR EL TRÁFICO A FIREBASE
    // 🛡️ Espejo de qué valor/timestamp está esperando cada _syncTimers[key],
    // para que _flushSyncPendiente() pueda dispararlo de inmediato sin
    // depender de que el setTimeout llegue a cumplirse (ver set()).
    _syncPendienteData: {},

    // Claves que NO deben considerarse tablas de base de datos
    _clavesIgnoradas: new Set([
        '_migradoIDB',
        '_prueba',
        'carrito'
    ]),

    _tablasTipoLista: new Set([
        'abonosPendientes',
        'anticiposConsignacion',
        'apartados',
        'bitacoraAuditoria',
        'categoriasData',
        'categoriasGasto',
        'clientes',
        'clientesSistema',
        'comisionesRegistradas',
        'comisionesAbono',
        'promociones',
        'compras',
        'configuracionPos',
        'consignacionesActivas',
        'cortesCaja',
        'cotizaciones',
        'cuentas-bancarias',
        'cuentasEfectivo',
        'cuentasMSI',
        'cuentasPorCobrar',
        'cuentasPorPagar',
        'deudasMSI',
        'documentosEntrega',
        'gastos',
        'gastosOperativos',
        'historialCancelaciones',
        'historialCobranza',
        'historialCostos',
        'historialSolicitudesClientes',
        'movimientosCaja',
        'movimientosInventario',
        'notificacionesAutorizacion',
        'ordenesCompra',
        'pagaresSistema',
        'productos',
        'proveedores',
        'puntosPorCliente',
        'recepciones',
        'registroTickets',
        'requisicionesCompra',
        'salidasPendientesVenta',
        'solicitudesClientesPendientes',
        'tarjetasConfig',
        'tomasInventario',
        'ubicacionesConfig',
        'usuariosConfig',
        'vendedores',
        'ventasPendientes',
        'ventasRegistradas',
        'anticiposComisionVendedor',
        'prestamosOtorgados'
    ]),

    // Tablas donde "nube vacía" puede ser un estado real (Bóveda de Autorizaciones).
    _tablasNubeVaciaValida: new Set([
        'ventasPendientes',
        'abonosPendientes',
        'solicitudesClientesPendientes'
    ]),

    _tablasCriticasConDatos: new Set([
        'productos',
        'clientes',
        'cuentasPorCobrar',
        'pagaresSistema',
        'ventasRegistradas',
        'movimientosCaja',
        // 🛡️ REPARACIÓN: el kardex (movimientosInventario) no tenía esta
        // protección, así que una lectura vacía de Firestore (glitch de red,
        // falla transitoria, etc.) podía vaciar el historial local completo
        // sin ningún candado que lo detuviera — eso fue lo que dejó el kardex
        // con una sola fila (la salida más reciente) en vez de su historial
        // real, y provocó que el Estado de Resultados mostrara Costo de
        // Ventas $0.00. Se agrega aquí igual que las demás tablas que no
        // deben poder "vaciarse solas".
        'movimientosInventario'
    ]),

    // Tablas que, por su tamaño y crecimiento continuo, se sincronizan como UN DOCUMENTO POR
    // REGISTRO en Firestore (posData/{tabla}/registros/{clave}) en vez de un solo documento
    // gigante con todo el arreglo. Esto elimina el límite de 1 MiB por documento como problema,
    // porque cada registro individual (un pagaré, un corte) pesa un puñado de KB como mucho.
    _tablasRegistroIndividual: {
        pagaresSistema: 'id',
        cortesCaja: 'folio',
        movimientosCaja: 'id',
        ventasRegistradas: 'folio',
        cuentasPorCobrar: 'folio',
        bitacoraAuditoria: 'id',
        compras: 'id',
        movimientosInventario: 'id',
        // Historial de cobranza: cada comentario es su propio documento
        // (posData/historialCobranza/registros/{id}) porque es una bitácora que
        // solo crece con el tiempo. Así nunca compite por espacio con el resto
        // de la cuenta ni corre riesgo de tocar el límite de 1 MiB por documento.
        historialCobranza: 'id',
        // Gastos y cuentas por pagar: igual que cuentasPorCobrar, son
        // bitácoras transaccionales que jamás se "vacían" — se acumulan por
        // años. Antes vivían como un solo arreglo gigante; con esto cada
        // gasto o cada deuda a proveedor es su propio documento.
        gastosOperativos: 'id',
        cuentasPorPagar: 'id',
        // Segunda tanda de migración (misma auditoría): tablas que también
        // crecen para siempre y vivían como un solo documento gigante. Se
        // confirmó que TODOS los puntos donde se agrega un registro nuevo
        // en cada una ya traían un campo único (folio en apartados, igual
        // que cuentasPorCobrar/ventasRegistradas; 'id' en el resto). En
        // historialCostos no existía ningún campo único, así que se agregó
        // 'id' en guardarHistorialCosto() (compras.js) para poder incluirla
        // aquí. registroTickets se dejó fuera a propósito: es código muerto,
        // guardarTicketEnRegistro() está deshabilitado desde hace tiempo
        // (ver comentario en ventas.js) y nadie escribe en esa tabla hoy.
        cotizaciones: 'id',
        apartados: 'folio',
        comisionesRegistradas: 'id',
        comisionesAbono: 'id',
        promociones: 'id',
        ordenesCompra: 'id',
        recepciones: 'id',
        requisicionesCompra: 'id',
        historialCancelaciones: 'id',
        historialCostos: 'id',
        historialSolicitudesClientes: 'id',
        // 🎟️ Cupones de saldo a favor: cada uno es su propio documento para
        // poder usar transaccionRegistros() al aplicar uno (lectura fresca +
        // resta + escritura en una sola transacción), evitando doble gasto
        // si el mismo cupón se intenta usar casi al mismo tiempo desde dos
        // dispositivos.
        cuponesCliente: 'id'
    },

    _claveRegistro(tabla, item) {
        const campo = this._tablasRegistroIndividual[tabla];
        if (!campo || !item || typeof item !== 'object') return null;
        const valor = item[campo];
        return (valor === undefined || valor === null || valor === '') ? null : String(valor);
    },

    // Decide si una clave puede tratarse como tabla real del sistema
    _esTablaValida(key, value) {
        if (!key || typeof key !== 'string') return false;

        // No respaldar claves internas
        if (key.startsWith('_')) return false;

        // No respaldar temporales
        if (this._clavesIgnoradas.has(key)) return false;

        // No respaldar claves técnicas externas
        if (key.startsWith('firebase:')) return false;
        if (key.startsWith('msal.')) return false;
        if (key.includes('msal')) return false;
        if (key.includes('firebase')) return false;
        // 🛡️ REPARACIÓN: el SDK de Firestore guarda su propia coordinación entre
        // pestañas (elección de pestaña líder, detección de pestañas zombie, etc.)
        // directamente en localStorage con claves que empiezan "firestore_" (p.ej.
        // "firestore_clients_firestore/[DEFAULT]/...", "firestore_zombie_...").
        // El filtro de arriba solo buscaba "firebase" y esas claves dicen
        // "firestore", así que se colaban y getTablasDinamicas() las trataba como
        // tablas de negocio, intentando subirlas a posData/ (fallando con "Invalid
        // document reference" por el "/" que traen dentro, o "Missing permissions").
        if (key.startsWith('firestore_')) return false;
        if (key.includes('Auth')) return false;
        if (key.toLowerCase().includes('token')) return false;

        // No respaldar valores inválidos
        if (value === undefined) return false;
        if (typeof value === 'function') return false;

        return true;
    },

    _limpiarParaFirestore(value, dentroDeArray = false) {
        if (value === undefined) return null;
        if (value === null) return null;
        if (value instanceof Date) return value;
        if (typeof value === 'function') return null;

        if (Array.isArray(value)) {
            const limpio = value.map(item => this._limpiarParaFirestore(item, true));
            return dentroDeArray ? { __mmpArray: limpio } : limpio;
        }

        if (typeof value === 'object') {
            const limpio = {};
            Object.entries(value).forEach(([k, v]) => {
                if (v === undefined || typeof v === 'function') return;
                limpio[k] = this._limpiarParaFirestore(v, false);
            });
            return limpio;
        }

        return value;
    },

    _restaurarDesdeFirestore(value) {
        if (value === null || value === undefined) return value;

        if (Array.isArray(value)) {
            return value.map(item => this._restaurarDesdeFirestore(item));
        }

        if (typeof value === 'object') {
            if (
                Object.prototype.hasOwnProperty.call(value, '__mmpArray') &&
                Array.isArray(value.__mmpArray) &&
                Object.keys(value).length === 1
            ) {
                return value.__mmpArray.map(item => this._restaurarDesdeFirestore(item));
            }

            const restaurado = {};
            Object.entries(value).forEach(([k, v]) => {
                restaurado[k] = this._restaurarDesdeFirestore(v);
            });
            return restaurado;
        }

        return value;
    },

    _objetoConIndicesNumericos(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

        const keys = Object.keys(value).filter(key => !key.startsWith('_'));
        if (!keys.length || !keys.every(key => /^\d+$/.test(key))) return null;

        return keys
            .sort((a, b) => Number(a) - Number(b))
            .map(key => this._restaurarDesdeFirestore(value[key]));
    },

    _objetoMapaALista(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

        const keys = Object.keys(value).filter(key => !key.startsWith('_'));
        if (!keys.length) return null;

        const values = keys.map(key => value[key]);
        if (!values.some(item => item && typeof item === 'object')) return null;

        return values.map(item => this._restaurarDesdeFirestore(item));
    },

    _forzarListaFirestore(value, profundidad = 0) {
        if (value === null || value === undefined || profundidad > 6) return null;

        if (Array.isArray(value)) {
            return value.map(item => this._restaurarDesdeFirestore(item));
        }

        if (!value || typeof value !== 'object') return null;

        if (Array.isArray(value.__mmpArray)) {
            return value.__mmpArray.map(item => this._restaurarDesdeFirestore(item));
        }

        let listaVacia = null;
        const camposContenedor = ['data', 'datos', 'items', 'registros', 'records', 'rows', 'lista', 'value', 'valores', 'values'];
        for (const campo of camposContenedor) {
            if (Object.prototype.hasOwnProperty.call(value, campo)) {
                const lista = this._forzarListaFirestore(value[campo], profundidad + 1);
                if (Array.isArray(lista) && lista.length > 0) return lista;
                if (Array.isArray(lista) && !listaVacia) listaVacia = lista;
            }
        }

        const listaNumerica = this._objetoConIndicesNumericos(value);
        if (Array.isArray(listaNumerica) && listaNumerica.length > 0) return listaNumerica;
        if (Array.isArray(listaNumerica) && !listaVacia) listaVacia = listaNumerica;

        const listaMapa = this._objetoMapaALista(value);
        if (Array.isArray(listaMapa) && listaMapa.length > 0) return listaMapa;
        if (Array.isArray(listaMapa) && !listaVacia) listaVacia = listaMapa;

        return listaVacia;
    },

    _extraerListaFirestore(value, profundidad = 0) {
        if (value === null || value === undefined || profundidad > 5) return null;

        if (Array.isArray(value)) {
            return value.map(item => this._restaurarDesdeFirestore(item));
        }

        if (!value || typeof value !== 'object') return null;

        if (Array.isArray(value.__mmpArray)) {
            return value.__mmpArray.map(item => this._restaurarDesdeFirestore(item));
        }

        const listaPorIndice = this._objetoConIndicesNumericos(value);
        if (listaPorIndice) return listaPorIndice;

        let listaVacia = null;
        const camposContenedor = ['data', 'datos', 'items', 'registros', 'records', 'rows', 'lista', 'value', 'valores', 'values'];
        for (const campo of camposContenedor) {
            if (Object.prototype.hasOwnProperty.call(value, campo)) {
                const lista = this._extraerListaFirestore(value[campo], profundidad + 1);
                if (Array.isArray(lista) && lista.length > 0) return lista;
                if (Array.isArray(lista) && !listaVacia) listaVacia = lista;
            }
        }

        return listaVacia;
    },

    _normalizarTablaDesdeFirestore(tabla, payload) {
        const datosNube = payload && Object.prototype.hasOwnProperty.call(payload, 'data')
            ? payload.data
            : payload;

        if (this._tablasTipoLista.has(tabla)) {
            // 🛡️ Formato canónico que escribe set()/removerPorPredicado: { data: [...], _updatedAt }.
            // Si `data` ya es un arreglo, ES la lista (aunque esté vacía). Sin este atajo,
            // {data: []} caía en _objetoConIndicesNumericos(), que toma el valor `[]` como
            // "un registro" y devolvía [[]]: un registro fantasma que reaparecía en cada sync
            // aunque se descartara (Bóveda: "1 registro incompleto").
            if (payload && typeof payload === 'object' && Array.isArray(payload.data)) {
                return payload.data.map(item => this._restaurarDesdeFirestore(item));
            }
            const listaForzada = this._forzarListaFirestore(payload);
            if (Array.isArray(listaForzada) && listaForzada.length > 0) return listaForzada;

            const listaDesdeDatos = this._forzarListaFirestore(datosNube);
            if (Array.isArray(listaDesdeDatos) && listaDesdeDatos.length > 0) return listaDesdeDatos;
            if (Array.isArray(listaForzada)) return listaForzada;
            if (Array.isArray(listaDesdeDatos)) return listaDesdeDatos;
        }

        const lista = this._extraerListaFirestore(payload);
        if (Array.isArray(lista)) return lista;

        return this._restaurarDesdeFirestore(datosNube);
    },

    _asegurarTablaLista(tabla, datos) {
        if (!this._tablasTipoLista.has(tabla)) return datos;
        if (Array.isArray(datos)) return datos;
        if (datos === null || datos === undefined) return [];

        const listaForzada = this._forzarListaFirestore(datos);
        if (Array.isArray(listaForzada)) return listaForzada;

        if (typeof datos === 'object') {
            const entradas = Object.entries(datos).filter(([key]) => !key.startsWith('_'));
            if (!entradas.length) return [];

            const valores = entradas.map(([, value]) => this._restaurarDesdeFirestore(value));
            if (valores.some(value => value && typeof value === 'object')) {
                return valores;
            }

            return [this._restaurarDesdeFirestore(datos)];
        }

        return [];
    },

    async normalizarListasLocales() {
        const tablas = Array.from(this._tablasTipoLista);
        let normalizadas = 0;

        for (const tabla of tablas) {
            const actual = this.get(tabla, null);
            if (Array.isArray(actual)) continue;
            if (actual === null || actual === undefined) continue;

            const lista = this._asegurarTablaLista(tabla, actual);
            if (!Array.isArray(lista)) continue;

            await this._guardarLocalDirecto(tabla, lista);
            normalizadas++;

            if (['productos', 'clientes', 'cuentasPorCobrar', 'pagaresSistema', 'ventasRegistradas', 'movimientosCaja'].includes(tabla)) {
                console.warn(`Tabla ${tabla} normalizada localmente: ${lista.length} registros.`);
            }
        }

        return normalizadas;
    },

    _logTablaFirebase(tabla, datos) {
        const tablasClave = new Set([
            'productos',
            'clientes',
            'cuentasPorCobrar',
            'pagaresSistema',
            'ventasRegistradas',
            'movimientosCaja'
        ]);
        if (!tablasClave.has(tabla)) return;

        const resumen = Array.isArray(datos)
            ? `${datos.length} registros`
            : (datos && typeof datos === 'object' ? `${Object.keys(datos).length} campos` : typeof datos);

        console.log(`Firebase -> ${tabla}: ${resumen}`);
    },

    _logPayloadVacio(tabla, payload) {
        if (!this._tablasTipoLista.has(tabla)) return;
        const camposDoc = payload && typeof payload === 'object' ? Object.keys(payload).slice(0, 12) : [];
        const data = payload && typeof payload === 'object' ? payload.data : null;
        const camposData = data && typeof data === 'object' ? Object.keys(data).slice(0, 12) : [];
        const tiposData = data && typeof data === 'object'
            ? Object.entries(data).slice(0, 6).map(([key, value]) => `${key}:${Array.isArray(value) ? 'array' : typeof value}`)
            : [];
        console.warn(`Firebase -> ${tabla} llego sin registros. camposDoc=${camposDoc.join('|')} camposData=${camposData.join('|')} tiposData=${tiposData.join('|')}`);
    },

    _esTablaCriticaVacia(tabla, datos) {
        return this._tablasCriticasConDatos.has(tabla) && Array.isArray(datos) && datos.length === 0;
    },

    _hayBaseOperativaLocal() {
        return Array.from(this._tablasCriticasConDatos).some(tabla => {
            const datos = this.get(tabla, []);
            return Array.isArray(datos) && datos.length > 0;
        });
    },

    _fechaOrdenValor(item) {
        if (!item || typeof item !== 'object') return null;

        const camposFecha = [
            'fecha',
            'fechaIso',
            'fechaVenta',
            'fechaEmision',
            'fechaRegistro',
            'fechaCreacion',
            'fechaCapturaIso',
            'fechaCaptura',
            'fechaSolicitud',
            'fechaResolucion',
            'fechaVencimiento',
            'fechaApartado',
            'fechaCompromiso',
            'fechaAbonoIso',
            'fechaAbono',
            'fechaPago',
            'fechaCompra',
            'fechaRecepcion',
            'fechaEntrega',
            'fechaCancelacion',
            'createdAt',
            'actualizadoEn',
            'ultimaActualizacion'
        ];

        for (const campo of camposFecha) {
            const valor = item[campo];
            if (valor === null || valor === undefined || valor === '') continue;

            if (typeof valor === 'number' && Number.isFinite(valor)) return valor;

            const fecha = window.parseFechaMXOrNull
                ? window.parseFechaMXOrNull(valor)
                : (valor instanceof Date ? valor : new Date(valor));
            if (fecha && !isNaN(fecha.getTime())) return fecha.getTime();
        }

        return null;
    },

    _ordenarCronologicoSiTieneFechas(key, value) {
        if (!Array.isArray(value) || value.length < 2) return value;
        if (key === 'carrito') return value;

        const conIndice = value.map((item, index) => ({
            item,
            index,
            fecha: this._fechaOrdenValor(item)
        }));

        if (conIndice.filter(row => row.fecha !== null).length < 2) return value;

        return conIndice
            .sort((a, b) => {
                if (a.fecha === null && b.fecha === null) return a.index - b.index;
                if (a.fecha === null) return 1;
                if (b.fecha === null) return -1;
                return a.fecha - b.fecha || a.index - b.index;
            })
            .map(row => row.item);
    },

    // Obtiene dinámicamente todas las tablas reales guardadas
    async getTablasDinamicas() {
        const tablas = new Set();

        // 1. Leer desde caché RAM
        Object.keys(this._cache || {}).forEach(key => {
            const value = this._cache[key];
            if (this._esTablaValida(key, value)) {
                tablas.add(key);
            }
        });

        // 2. Mantener compatibilidad con TABLAS_SISTEMA si todavía existe
        if (Array.isArray(window.TABLAS_SISTEMA)) {
            window.TABLAS_SISTEMA.forEach(key => {
                const value = this.get(key, null);
                if (this._esTablaValida(key, value)) {
                    tablas.add(key);
                }
            });
        }

        // 3. Leer directamente desde IndexedDB/localforage
        if (this._usandoLocalForage && typeof localforage !== 'undefined') {
            try {
                const keys = await localforage.keys();

                for (const key of keys) {
                    const value = this._cache[key] !== undefined
                        ? this._cache[key]
                        : await localforage.getItem(key);

                    if (this._esTablaValida(key, value)) {
                        tablas.add(key);
                    }
                }
            } catch (e) {
                console.warn("⚠️ No se pudieron leer claves dinámicas desde IndexedDB:", e);
            }
        } else {
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                let value = null;

                try {
                    value = JSON.parse(localStorage.getItem(key));
                } catch(e) {
                    value = localStorage.getItem(key);
                }

                if (this._esTablaValida(key, value)) {
                    tablas.add(key);
                }
            }
        }

        return Array.from(tablas).sort();
    },

    // Actualiza cualquier variable global que tenga el mismo nombre de la tabla
    // Observadores de escrituras LOCALES (hechas en este dispositivo): otros módulos se registran en
    // window.__storageObservadores[tabla] sin tener que envolver set()/setInmediato(). No se llama
    // con datos que llegan descargados de otro dispositivo, solo con lo que se escribe aquí.
    _notificarCambioLocal(key) {
        try {
            const fn = window.__storageObservadores && window.__storageObservadores[key];
            if (typeof fn === 'function') fn(key);
        } catch (e) { console.warn('Observador de cambio local falló:', e); }
    },

    _actualizarVariableGlobal(key, value) {
        window[key] = value;
    },

    _idDispositivoSync() {
        let id = this._cache._syncDeviceId;
        try { id = id || localStorage.getItem('_syncDeviceId'); } catch(e) {}
        if (!id) {
            id = `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
            this._cache._syncDeviceId = id;
            try { localStorage.setItem('_syncDeviceId', id); } catch(e) {}
        }
        return id;
    },

    async _marcarCambioRemoto(tabla, ts = Date.now()) {
        if (!window._firebaseActivo || !window._db) return;
        // 💸 Si el aviso ya viajó (y se confirmó) dentro del lote de datos de _sincronizarTablaPorRegistro,
        // no se vuelve a escribir: cada escritura de _syncStatus es 1 escritura + 1 lectura por cada
        // dispositivo conectado. Con esto el costo queda igual que antes de mover el aviso al lote.
        if (this._marcadoresEnLote && this._marcadoresEnLote.delete(String(tabla) + '|' + Number(ts))) return;
        try {
            // Recordamos los timestamps que escribimos NOSOTROS desde esta pestaña: cuando el
            // listener de _syncStatus nos devuelva ese mismo cambio, sabremos que no hace falta
            // volver a descargar la tabla (los datos locales ya son los más recientes).
            this._tsPropiosSync = this._tsPropiosSync || new Set();
            this._tsPropiosSync.add(Number(ts));
            if (this._tsPropiosSync.size > 200) {
                this._tsPropiosSync = new Set(Array.from(this._tsPropiosSync).slice(-100));
            }
            // 🛡️ tablasTs guarda el último ts POR TABLA (merge anidado). _updatedAt/tabla solo
            // guardan "lo último que alguien escribió" y, cuando una sola acción sube varias
            // tablas casi a la vez (p. ej. corregir un abono), terminan en desorden: el otro
            // dispositivo ignoraba el aviso de una tabla porque ya había visto un ts mayor de
            // otra. Con tablasTs cada tabla se compara contra su propio último ts visto.
            const estado = {
                _updatedAt: ts,
                tabla: tabla || '',
                deviceId: this._idDispositivoSync()
            };
            if (tabla) estado.tablasTs = { [tabla]: ts };
            await window._db.collection('posData').doc('_syncStatus').set(estado, { merge: true });
        } catch (e) {
            console.warn('No se pudo marcar estado global de sincronizacion:', e);
        }
    },

    _registrarInteraccionUsuarioSync() {
        if (this._syncInteraccionesRegistradas) return;
        this._syncInteraccionesRegistradas = true;
        this._ultimaInteraccionUsuario = Date.now();

        const marcar = () => { this._ultimaInteraccionUsuario = Date.now(); };
        ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input', 'change', 'scroll'].forEach(evt => {
            window.addEventListener(evt, marcar, { passive: true, capture: true });
        });
    },

    _hayInteraccionActiva() {
        const activo = document.activeElement;
        const tag = String(activo?.tagName || '').toLowerCase();
        const editando = !!activo && (
            ['input', 'textarea', 'select', 'button'].includes(tag) ||
            activo.isContentEditable
        );
        const modalAbierto = !!document.querySelector('[data-modal], .modal, #modalCorreccionAbono, #modalAbonoApartado, #modalHistorialAbonos');
        const interaccionReciente = (Date.now() - Number(this._ultimaInteraccionUsuario || 0)) < 4000;
        return editando || modalAbierto || interaccionReciente;
    },

    _renderVistaActualSuave(actual) {
        const renderers = {
            dashboard: () => typeof renderDashboard === 'function' && renderDashboard(),
            tienda: () => typeof mostrarProductos === 'function' && mostrarProductos(),
            cuentasxcobrar: () => typeof renderCuentasXCobrar === 'function' && renderCuentasXCobrar(),
            clientes: () => typeof renderClientes === 'function' && renderClientes(),
            compras: () => typeof renderCompras === 'function' && renderCompras(),
            abonosdirectos: () => typeof renderAbonosDirectos === 'function' && renderAbonosDirectos(),
            corte: () => typeof renderCorteCaja === 'function' && renderCorteCaja(),
            'corte-caja': () => typeof renderCorteCaja === 'function' && renderCorteCaja(),
            // 🔄 Pantallas de consulta que antes NO se redibujaban al llegar datos de otro dispositivo
            // (se quedaban viejas hasta salir y volver a entrar). Redibujar usa solo datos que ya
            // están descargados: no genera ninguna lectura ni escritura en Firebase. Las funciones
            // leen sus propios filtros/selección del DOM, igual que cuando otros módulos las llaman.
            inventario: () => typeof window.renderInventario === 'function' && window.renderInventario(),
            'consulta-inventario': () => typeof window.renderConsultaInventario === 'function' && window.renderConsultaInventario(),
            apartados: () => typeof window.renderApartados === 'function' && window.renderApartados(),
            entregas: () => typeof window.renderEntregas === 'function' && window.renderEntregas(),
            'cuentas-bancarias': () => typeof window.renderCuentasBancarias === 'function' && window.renderCuentasBancarias(),
            cuentasporpagar: () => typeof window.renderCuentasPorPagar === 'function' && window.renderCuentasPorPagar(),
            // La Bóveda: sus botones usan la posición del registro en el arreglo; si otro dispositivo agrega,
            // cancela o limpia registros, hay que redibujar para que las posiciones vuelvan a ser las correctas.
            autorizaciones: () => typeof window.renderPanelAutorizaciones === 'function' && window.renderPanelAutorizaciones()
        };
        const fn = renderers[actual];
        if (!fn) return false;

        const x = window.scrollX || 0;
        const y = window.scrollY || 0;
        try { fn(); } catch (e) { console.warn('No se pudo redibujar la vista', actual, e); return false; }
        requestAnimationFrame(() => window.scrollTo(x, y));
        return true;
    },

    // 🛡️ Antes, si a los 12 s seguía habiendo interacción el refresco pendiente se descartaba
    // sin reintentar: los datos ya estaban descargados pero la pantalla se quedaba vieja hasta
    // cambiar de vista. Ahora se vuelve a programar mientras haya algo pendiente.
    _programarRefrescoSuave() {
        this._refrescoSuaveTimer = setTimeout(() => {
            this._refrescoSuaveTimer = null;
            const pendiente = this._refrescoSuavePendiente;
            if (!pendiente) return;
            if (this._hayInteraccionActiva()) {
                this._programarRefrescoSuave();
                return;
            }
            this._refrescoSuavePendiente = null;
            this._renderVistaActualSuave(pendiente.actual);
        }, 12000);
    },

    _refrescarVistaActualPostSync(opciones = {}) {
        try {
            if (typeof window._recargarVariablesGlobales === 'function') window._recargarVariablesGlobales();
            const actual = window._vistaActualSistema || (window.location.hash ? window.location.hash.replace('#', '') : '');
            if (typeof renderBadgeNotificaciones === 'function') renderBadgeNotificaciones();

            const forzar = opciones?.forzar === true;
            if (!forzar && this._hayInteraccionActiva()) {
                this._refrescoSuavePendiente = { actual, ts: Date.now() };
                if (!this._refrescoSuaveTimer) this._programarRefrescoSuave();
                return;
            }

            this._renderVistaActualSuave(actual);
        } catch (e) {
            console.warn('No se pudo refrescar vista post-sync:', e);
        }
    },

    // tablasForzar: null/undefined => forzar TODAS las tablas (comportamiento clásico, usado
    // como red de seguridad en focus/visibility/online/intervalo). Un array => forzar solo esas
    // tablas puntuales (usado cuando el listener de _syncStatus ya sabe cuál tabla cambió), y el
    // resto de las tablas siguen protegidas por su comparación normal de timestamp.
    async sincronizarCambiosRemotos(motivo = 'manual', tablasForzar = null) {
        if (!window._firebaseActivo || !window._db || !window._auth?.currentUser) return false;
        if (this._syncRemotoEnCurso) return this._syncRemotoEnCurso;

        this._syncRemotoEnCurso = (async () => {
            console.log(`Sincronizando cambios remotos (${motivo})...`);
            const opciones = { source: 'server' };
            if (tablasForzar) opciones.tablasForzar = tablasForzar;
            else opciones.forzarDescarga = true;
            const ok = await this.syncAll(opciones);
            this._refrescarVistaActualPostSync();
            return ok;
        })();

        try {
            return await this._syncRemotoEnCurso;
        } finally {
            this._syncRemotoEnCurso = null;
        }
    },

    // tabla: si se especifica, solo esa tabla se fuerza a re-descargar en el próximo sync (evita
    // que un cambio remoto en, digamos, cuentasPorCobrar dispare la re-descarga completa de las
    // otras 10 tablas de registro individual). Si se omite (focus/visibility/online/intervalo),
    // se conserva el comportamiento anterior: forzar todo, como red de seguridad periódica.
    // Varias llamadas dentro de la misma ventana de debounce acumulan sus tablas en vez de
    // pisarse; si alguna llamada pide "forzar todo", eso gana sobre las tablas puntuales.
    solicitarSyncRemoto(motivo = 'remoto', delay = 1200, tabla = null) {
        if (!this._forzarTodoProximoSync) {
            if (tabla) {
                this._tablasForzarProximoSync = this._tablasForzarProximoSync || new Set();
                this._tablasForzarProximoSync.add(tabla);
            } else {
                this._forzarTodoProximoSync = true;
                this._tablasForzarProximoSync = null;
            }
        }

        if (this._syncRemotoTimer) clearTimeout(this._syncRemotoTimer);
        this._syncRemotoTimer = setTimeout(() => {
            const forzarTodo = this._forzarTodoProximoSync;
            const tablasForzar = forzarTodo ? null : (this._tablasForzarProximoSync ? Array.from(this._tablasForzarProximoSync) : null);
            this._forzarTodoProximoSync = false;
            this._tablasForzarProximoSync = null;
            this.sincronizarCambiosRemotos(motivo, tablasForzar).catch(e => console.warn('Sync remoto fallido:', e));
        }, delay);
    },

    // Verificación BARATA para focus / visibility / online / intervalo: en lugar de forzar la
    // re-descarga de TODAS las tablas (miles de lecturas), lee UN solo documento (_syncStatus)
    // y solo si hay un cambio que este dispositivo no ha visto dispara la sincronización de
    // esa tabla. Máximo una verificación por minuto.
    // Último ts visto POR TABLA (persistido). null = este dispositivo aún no tiene línea base.
    _vistosPorTabla() {
        if (this._cache._syncVistoPorTabla === undefined) {
            let m = null;
            try { m = JSON.parse(localStorage.getItem('_syncVistoPorTabla') || 'null'); } catch (e) {}
            this._cache._syncVistoPorTabla = (m && typeof m === 'object' && !Array.isArray(m)) ? m : null;
        }
        return this._cache._syncVistoPorTabla;
    },

    _esTsPropio(ts) {
        return !!(this._tsPropiosSync && this._tsPropiosSync.has(Number(ts)));
    },

    // Decide qué tablas hay que re-descargar a partir del documento _syncStatus. Lo comparten el
    // listener en tiempo real y la verificación ligera, para que no puedan divergir.
    _procesarEstadoSync(data, motivo = 'remoto', delay = 800) {
        data = data || {};
        const ts = Number(data._updatedAt || 0);
        const mapa = (data.tablasTs && typeof data.tablasTs === 'object') ? data.tablasTs : null;
        const vistoGlobal = Number(this._cache._syncStatusVisto || 0);
        const solicitadas = new Set();

        if (mapa) {
            const previos = this._vistosPorTabla();
            const nuevos = {};
            Object.keys(mapa).forEach(t => { nuevos[t] = Number(mapa[t]) || 0; });
            this._cache._syncVistoPorTabla = Object.assign({}, previos || {}, nuevos);
            try { localStorage.setItem('_syncVistoPorTabla', JSON.stringify(this._cache._syncVistoPorTabla)); } catch (e) {}

            // Primera vez con este esquema en este dispositivo: sirve de línea base (el
            // arranque ya hace un syncAll completo), no dispara una re-descarga de todo.
            if (previos) {
                Object.keys(nuevos).forEach(t => {
                    if (nuevos[t] > Number(previos[t] || 0) && !this._esTsPropio(nuevos[t])) solicitadas.add(t);
                });
            }
        }

        if (ts && ts > vistoGlobal) {
            this._cache._syncStatusVisto = ts;
            try { localStorage.setItem('_syncStatusVisto', String(ts)); } catch (e) {}
            // Cliente con la versión anterior (no escribe tablasTs): su cambio solo viaja en
            // _updatedAt/tabla. Si el mapa no lo refleja, se atiende por la vía anterior.
            const reflejadoEnMapa = !!(mapa && data.tabla && Number(mapa[data.tabla]) === ts);
            if (!reflejadoEnMapa && !this._esTsPropio(ts)) {
                if (data.tabla) solicitadas.add(data.tabla);
                else if (!mapa) { this.solicitarSyncRemoto(motivo, delay, null); return; }
            }
        }

        solicitadas.forEach(t => this.solicitarSyncRemoto(`${motivo} ${t}`.trim(), delay, t));
    },

    async verificarCambiosRemotosLigero(motivo = 'ligero') {
        if (!window._firebaseActivo || !window._db || !window._auth?.currentUser) return;
        const ahora = Date.now();
        if (this._ultimaVerifLigera && ahora - this._ultimaVerifLigera < 60000) return;
        this._ultimaVerifLigera = ahora;

        try {
            const doc = await window._db.collection('posData').doc('_syncStatus').get({ source: 'server' });
            if (!doc.exists) return;
            this._procesarEstadoSync(doc.data() || {}, `${motivo}: cambio remoto`, 500);
        } catch (e) {
            console.warn('No se pudo verificar cambios remotos (ligero):', e);
        }
    },

    // Guarda localmente sin volver a disparar sincronización Firebase
    async _guardarLocalDirecto(key, value) {
        value = this._ordenarCronologicoSiTieneFechas(key, value);
        this._cache[key] = value;
        this._actualizarVariableGlobal(key, value);

        if (this._usandoLocalForage) {
            await localforage.setItem(key, value);
        } else {
            localStorage.setItem(key, JSON.stringify(value));
        }
    },

    async init() {
        try {
            localforage.config({ name: 'MiPueblitoERP', storeName: 'datos_muebleria' });
            
            await localforage.setItem('_prueba', '1');
            await localforage.removeItem('_prueba');

            const migrado = localStorage.getItem('_migradoIDB');
            if (!migrado) {
                console.log("📦 Migrando datos a base segura...");
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    if (key !== '_migradoIDB') {
                        try { await localforage.setItem(key, JSON.parse(localStorage.getItem(key))); } catch(e) {}
                    }
                }
                localStorage.setItem('_migradoIDB', 'true');
            }

            const keys = await localforage.keys();
            for (let key of keys) {
                this._cache[key] = await localforage.getItem(key);
                this._cache[key] = this._ordenarCronologicoSiTieneFechas(key, this._cache[key]);
            }
            console.log("🚀 Sistema blindado: Base de datos local cargada.");

            // ==========================================
            // BLINDAJE CONTRA CARRERAS DE VELOCIDAD
            // ==========================================
            
            // 1. Unificamos la tabla de clientes de la migración
            if (this._cache["clientesSistema"] && (!this._cache["clientes"] || this._cache["clientes"].length === 0)) {
                this._cache["clientes"] = this._cache["clientesSistema"];
                localforage.setItem("clientes", this._cache["clientes"]);
            }

            // 2. Inyectamos los datos a la memoria global DESPUÉS de abrir el baúl
            window.clientes = this._cache["clientes"] || [];
            window.cuentasPorCobrar = this._cache["cuentasPorCobrar"] || [];
            window.pagaresSistema = this._cache["pagaresSistema"] || [];
            window.productos = this._cache["productos"] || [];
            window.categoriasData = this._cache["categoriasData"] || [];
            window.tarjetasConfig = this._cache["tarjetasConfig"] || [];
            window.movimientosCaja = this._cache["movimientosCaja"] || [];
            window.cuentasMSI = this._cache["cuentasMSI"] || [];
            window.apartados = this._cache["apartados"] || [];

            // 3. Forzamos un redibujado automático para que las tablas no queden vacías
            setTimeout(() => {
                if (typeof renderCuentasXCobrar === 'function') renderCuentasXCobrar();
                if (typeof renderClientes === 'function') renderClientes();
            }, 300);
            // ==========================================

        } catch (error) {
            console.warn("⚠️ Navegador bloqueó IndexedDB. Usando localStorage clásico.");
            this._usandoLocalForage = false; 
            
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                try {
                    this._cache[key] = JSON.parse(localStorage.getItem(key));
                    this._cache[key] = this._ordenarCronologicoSiTieneFechas(key, this._cache[key]);
                } catch(e) {}
            }
        }

        // Asignar variables globales
        window.productos = this.get("productos", []);
        window.categoriasData = this.get("categoriasData", []);
        window.carrito = this.get("carrito", []);
        window.movimientosInventario = this.get("movimientosInventario", []);

        // 🔐 Integridad de clientes: ahora que los datos reales ya están en
        // memoria (no antes), aseguramos IDs en clientes migrados y
        // enlazamos cuentas/apartados históricos sin clienteId.
        try {
            if (typeof window._clientesAsegurarIds === 'function') window._clientesAsegurarIds();
            if (typeof window._clientesVincularRegistrosHistoricos === 'function') window._clientesVincularRegistrosHistoricos();
        } catch (e) {
            console.warn('No se pudo ejecutar la integridad de clientes:', e);
        }

        this._isReady = true;
        return true;
    },

    _avisosSyncMostrados: new Set(),

    // Antes, un fallo al sincronizar con Firebase solo se registraba en la consola (console.warn/
    // console.error) y el usuario nunca se enteraba: la tabla dejaba de respaldarse en la nube en
    // silencio. Esta función centraliza el aviso: muestra una alerta clara (una sola vez por tabla
    // por sesión, para no ser repetitiva) y distingue si el problema parece ser que el documento
    // superó el límite de 1 MiB por documento de Firestore.
    _notificarFalloSync(key, error) {
        const msg = String((error && error.message) || error || '');
        console.warn(`☁️ Fallo al sincronizar "${key}" con Firebase:`, error);
        if (this._avisosSyncMostrados.has(key)) return;
        this._avisosSyncMostrados.add(key);
        const pareceLimiteTamano = /longer than|exceeds|maximum|1048576|too large|invalid-argument/i.test(msg);
        if (pareceLimiteTamano) {
            alert(
                `⚠️ La tabla "${key}" no se pudo sincronizar con la nube: parece haber superado el límite de tamaño de Firestore (1 MB por documento).\n\n` +
                `Tus datos siguen guardados en este dispositivo con seguridad, pero esta tabla dejó de respaldarse en la nube hasta resolver esto. Avisa a soporte/al desarrollador.`
            );
        } else {
            alert(
                `⚠️ No se pudo sincronizar "${key}" con la nube en este momento (sin conexión o error del servidor).\n\n` +
                `Tus datos están guardados en este dispositivo y se reintentará la próxima vez que se guarde algo en esta tabla.`
            );
        }
    },

    get(key, defaultValue = null) {
        if (this._cache[key] !== undefined && this._cache[key] !== null) {
            return this._cache[key];
        }
        return defaultValue;
    },

    set(key, value) {
        value = this._ordenarCronologicoSiTieneFechas(key, value);
        // 1. Guardar en RAM al instante
        this._cache[key] = value;

        // 2. Actualizar variable global dinámica
        this._actualizarVariableGlobal(key, value);
        this._notificarCambioLocal(key);
        
        // 3. Guardado físico local (Inmediato)
        let dbPromise = Promise.resolve();

        if (this._usandoLocalForage) {
            dbPromise = localforage
                .setItem(key, value)
                .catch(err => console.error("Error guardando local:", err));
        } else {
            localStorage.setItem(key, JSON.stringify(value));
        }

        // 4. Auto-guardado en Firebase (CON DEBOUNCE PARA NO SATURAR)
        if (
            window._firebaseActivo &&
            window._db &&
            this._esTablaValida(key, value)
        ) {
            // Registrar el timestamp local INMEDIATAMENTE al guardar,
            // antes de que el debounce dispare.  Así, aunque la subida
            // a Firebase falle o tarde, syncAll() sabe que el local es más nuevo.
            const tsAhora = Date.now();
            this._cache[`_ts_${key}`] = tsAhora;
            localforage.setItem(`_ts_${key}`, tsAhora).catch(() => {});

            // Si ya había un envío programado para esta tabla, lo cancelamos
            if (this._syncTimers[key]) {
                clearTimeout(this._syncTimers[key]);
            }

            // 🛡️ Guardamos qué se va a subir y con qué timestamp, aparte del
            // propio setTimeout -- así _flushSyncPendiente() (ver visibilitychange/
            // pagehide más abajo) puede disparar esta MISMA subida de inmediato,
            // sin duplicar la lógica ni esperar los 1.5s si la pestaña está a
            // punto de cerrarse o pasar a segundo plano.
            this._syncPendienteData[key] = { value, ts: tsAhora };

            // Programamos el nuevo envío con 1.5 segundos de espera
            this._syncTimers[key] = setTimeout(() => {
                this._ejecutarSyncPendiente(key);
            }, 1500); // 1.5 segundos de "respiro"
        }

        return dbPromise;
    },

    // Cuerpo real de la subida a Firestore para una tabla con debounce
    // pendiente -- extraído de set() para que tanto el setTimeout normal
    // como el flush de emergencia (_flushSyncPendiente) llamen exactamente
    // el mismo código, sin duplicar la lógica de registro-individual vs.
    // documento único ni el blindaje de "tabla crítica vacía".
    _ejecutarSyncPendiente(key) {
        const pendiente = this._syncPendienteData[key];
        delete this._syncTimers[key];
        delete this._syncPendienteData[key];
        if (!pendiente) return;
        const { value, ts } = pendiente;

        if (this._esTablaCriticaVacia(key, value)) {
            console.warn(`Firebase protegido: no se sube ${key} vacia.`);
            return;
        }

        // Tablas configuradas como "registro individual" (pagaresSistema, cortesCaja):
        // en vez de reescribir un documento gigante con todo el arreglo, se sube SOLO
        // lo que cambió, un documento por registro, en lotes.
        if (this._tablasRegistroIndividual[key]) {
            this._sincronizarTablaPorRegistro(key, value, ts)
                .then(() => this._marcarCambioRemoto(key, ts))
                .catch(e => this._notificarFalloSync(key, e));
            return;
        }

        try {
            this._subirTablaAFirestore(key, value, ts);
            // 🛡️ Espejo público saneado del catálogo: "productos" trae el
            // costo real embebido (posData/productos ya NO es de lectura
            // pública, ver firestore.rules). catalogo.html es una vitrina
            // sin sesión, así que necesita SU PROPIA copia — sin costo ni
            // ningún otro campo interno — en un documento separado.
            if (key === 'productos') {
                this._subirCatalogoPublico(value, ts);
            }
        } catch (e) {
            console.warn("Firebase rechazó el dato para sincronización. Se conserva localmente.", e);
        }
    },

    // 🛡️ Flush de emergencia: dispara YA MISMO cualquier subida a Firebase que
    // estuviera esperando su debounce de 1.5s, en vez de arriesgarse a perderla
    // si la pestaña se cierra, pasa a segundo plano, o el dispositivo se queda
    // sin batería/conexión antes de que el setTimeout normal dispare. Se llama
    // desde visibilitychange (oculta) y pagehide -- ver el bloque de listeners
    // al fondo de este archivo. Nunca lanza (best-effort): si Firestore ya no
    // responde a estas alturas, el dato de todos modos ya está a salvo en
    // IndexedDB local (paso 3 de set()) para la próxima sincronización.
    _flushSyncPendiente() {
        Object.keys(this._syncTimers).forEach(key => {
            clearTimeout(this._syncTimers[key]);
            this._ejecutarSyncPendiente(key);
        });
    },


    // 🛡️ AUDITORÍA: lista blanca explícita de campos que el catálogo público
    // (catalogo.html, sin sesión) puede ver. Cualquier campo nuevo que se le
    // agregue a "productos" en el futuro (costo, proveedor, márgenes, etc.)
    // queda EXCLUIDO por default a menos que se agregue aquí a propósito —
    // así el catálogo nunca vuelve a filtrar datos internos por accidente.
    _CAMPOS_CATALOGO_PUBLICO: [
        'id', 'nombre', 'precio', 'categoria', 'subcategoria', 'marca', 'modelo',
        'color', 'imagen', 'stock', 'Activo', 'activo', 'destacadoCatalogo',
        'caracteristicas', 'configCredito', 'ubicacion',
        'recolor' // colores bajo pedido: { base, tolerancia, zona, colores:[{nombre,hex}] } -- ver recolor.js
    ],

    _sanearProductoParaCatalogoPublico(p) {
        const limpio = {};
        this._CAMPOS_CATALOGO_PUBLICO.forEach(campo => {
            if (p && p[campo] !== undefined) limpio[campo] = p[campo];
        });
        return limpio;
    },

    _subirCatalogoPublico(productosArr, ts) {
        if (!window._firebaseActivo || !window._db) return;
        const sanitizado = (Array.isArray(productosArr) ? productosArr : [])
            .filter(p => p && p.id !== undefined)
            .map(p => this._sanearProductoParaCatalogoPublico(p));
        const valorFirestore = this._limpiarParaFirestore(sanitizado);
        window._db.collection('posData').doc('productosPublicos').set({
            data: valorFirestore,
            _updatedAt: ts
        }).catch(e => console.warn('No se pudo sincronizar el catálogo público (productosPublicos).', e));
    },

    // Backfill manual de un solo uso: sube el espejo público saneado a partir
    // de lo que ya está cargado en RAM ahora mismo, sin esperar a que se
    // vuelva a guardar "productos". Pensado para correrse UNA vez desde la
    // consola del navegador (sincronizarCatalogoPublicoAhora()) justo después
    // de desplegar este cambio, para no depender de la próxima edición de un
    // producto para que el catálogo público quede poblado.
    sincronizarCatalogoPublicoAhora() {
        const productos = this.get('productos', []);
        if (!Array.isArray(productos) || !productos.length) {
            console.warn('No hay productos en RAM/local todavía. Abre primero Gestión de Productos para que se carguen, y vuelve a intentar.');
            return;
        }
        this._subirCatalogoPublico(productos, Date.now());
        console.log(`Catálogo público sincronizado: ${productos.length} producto(s).`);
    },

    // Escritura real a Firestore para tablas de documento único (config, ventasPendientes,
    // abonosPendientes, etc). Extraído del setTimeout de set() para poder reutilizarlo
    // tanto en el flujo normal con debounce como en setInmediato() (sin debounce).
    // NOTA: no se usa para _tablasRegistroIndividual (pagaresSistema, cortesCaja), esas
    // siguen su propio camino vía _sincronizarTablaPorRegistro.
    _subirTablaAFirestore(key, value, ts) {
        const valorFirestore = this._limpiarParaFirestore(value);
        const docRef = window._db.collection('posData').doc(key);

        // ─── BLINDAJE MULTI-CAJA PARA ARREGLOS CRÍTICOS ───
        if (key === 'abonosPendientes' || key === 'ventasPendientes') {
            // En lugar de sobreescribir todo, usamos transacciones o mezcla inteligente.
            // Para no romper tu lógica local de arreglos, le pedimos a Firebase
            // que guarde el estado actual pero manejado como documento único controlado.
            // NOTA: Si quieres seguridad absoluta entre cajas, lo ideal es usar arrayUnion/arrayRemove
            // al momento del clic. Pero si se prefiere mantener el bloque set(), usamos un merge:
            return docRef.set({
                data: valorFirestore,
                _updatedAt: ts
            }, { merge: true })
                .then(() => this._marcarCambioRemoto(key, ts))
                .catch(e => { this._notificarFalloSync(key, e); throw e; });
        }

        // Comportamiento normal para configuraciones o tablas de un solo autor
        return docRef.set({
            data: valorFirestore,
            _updatedAt: ts
        })
            .then(() => this._marcarCambioRemoto(key, ts))
            .catch(e => { this._notificarFalloSync(key, e); throw e; });
        // ──────────────────────────────────────────────────
    },

    // 🔒 Escritura SIN DEBOUNCE para puntos de resolución de la Bóveda de Autorizaciones
    // (aprobar/rechazar venta o abono). A diferencia de set(), aquí SÍ esperamos a que
    // Firestore confirme antes de devolver el control, para que en móvil (donde la pestaña
    // puede quedar en segundo plano o cerrarse en cualquier momento) el estado "Aprobado"/
    // "Rechazado" no se quede varado solo en el celular sin llegar a la nube.
    // Devuelve { subioANube: true|false, error? }.
    async setInmediato(key, value) {
        value = this._ordenarCronologicoSiTieneFechas(key, value);
        this._cache[key] = value;
        this._actualizarVariableGlobal(key, value);
        this._notificarCambioLocal(key);

        if (this._usandoLocalForage) {
            await localforage.setItem(key, value).catch(err => console.error("Error guardando local:", err));
        } else {
            localStorage.setItem(key, JSON.stringify(value));
        }

        if (!(window._firebaseActivo && window._db && this._esTablaValida(key, value))) {
            return { subioANube: false };
        }

        // Cancelamos cualquier debounce pendiente para esta clave: ya vamos a subir ahora mismo,
        // y no queremos que un setTimeout viejo pise esta escritura después.
        if (this._syncTimers[key]) {
            clearTimeout(this._syncTimers[key]);
            delete this._syncTimers[key];
            delete this._syncPendienteData[key];
        }

        const tsAhora = Date.now();
        this._cache[`_ts_${key}`] = tsAhora;
        localforage.setItem(`_ts_${key}`, tsAhora).catch(() => {});

        if (this._esTablaCriticaVacia(key, value)) {
            console.warn(`Firebase protegido: no se sube ${key} vacia.`);
            return { subioANube: false };
        }

        try {
            // Igual que en el flujo normal de set(): las tablas configuradas como
            // "registro individual" (cuentasPorCobrar, pagaresSistema, gastosOperativos,
            // cuentasPorPagar, etc.) NUNCA deben subirse como un solo documento gigante
            // vía _subirTablaAFirestore — eso reintroduciría el límite de 1 MiB por
            // documento que ese modo existe para evitar. Si algún día se llama
            // setInmediato() con una de esas tablas (hoy no ocurre, pero está listo por
            // si se conecta a la Bóveda de Autorizaciones u otro flujo futuro), la
            // enrutamos por _sincronizarTablaPorRegistro igual que el resto del sistema.
            if (this._tablasRegistroIndividual[key] && Array.isArray(value)) {
                const { errores } = await this._sincronizarTablaPorRegistro(key, value, tsAhora);
                if (errores && errores.length) {
                    return { subioANube: false, error: new Error(`Fallaron ${errores.length} registro(s) de "${key}"`) };
                }
                this._marcarCambioRemoto(key, tsAhora);
                return { subioANube: true };
            }

            await this._subirTablaAFirestore(key, value, tsAhora);
            return { subioANube: true };
        } catch (e) {
            return { subioANube: false, error: e };
        }
    },

    remove(key) {
        delete this._cache[key];
        if (this._usandoLocalForage) {
            // El .catch evita que un rechazo de IndexedDB detenga la importación
            return localforage.removeItem(key).catch(e => console.warn("Aviso al borrar:", e)); 
        } else {
            localStorage.removeItem(key);
            return Promise.resolve();
        }
    },

    // 🚀 MOTOR DE TRANSACCIONES ATÓMICAS PARA LA BÓVEDA
    //
    // 📮 COLA DE SALIDA (outbox) -- por qué existe:
    // Antes, si la transacción de pushAtomo fallaba (sin señal, error del servidor), solo hacía
    // console.warn: el registro quedaba ÚNICAMENTE en el celular, quien llamaba no se enteraba y
    // la bitácora decía "enviado a la bóveda". Después, un syncAll() que bajaba el arreglo de la
    // nube (más nuevo que el local) reemplazaba la copia local completa y el registro se perdía
    // en silencio (caso real: abono de $2,000 de Hiali, 24-nov-2026).
    // Ahora: (1) pushAtomo devuelve si realmente subió; (2) si no subió, el registro queda en una
    // cola local persistente (`_outbox_<tabla>`, prefijo "_" = nunca sube ni baja de Firebase ni
    // entra a respaldos) que se reintenta sola; (3) syncAll nunca descarta lo que sigue en cola.
    _tablasConOutbox: new Set(['abonosPendientes', 'ventasPendientes']),
    _outboxFlushEnCurso: null,

    // Misma regla de identidad que actualizarAtomo/removeAtomo: idCuarentena o, si no hay, id.
    _idRegistroBoveda(item) {
        return String(item?.idCuarentena ?? item?.id ?? '');
    },

    _outboxLeer(key) {
        const lista = this._cache[`_outbox_${key}`];
        return Array.isArray(lista) ? lista : [];
    },

    _outboxTotal() {
        let total = 0;
        this._tablasConOutbox.forEach(key => { total += this._outboxLeer(key).length; });
        return total;
    },

    async _outboxGuardar(key, lista) {
        const k = `_outbox_${key}`;
        this._cache[k] = lista;
        try {
            if (this._usandoLocalForage) await localforage.setItem(k, lista);
            else localStorage.setItem(k, JSON.stringify(lista));
        } catch (e) {
            console.error(`No se pudo guardar la cola de salida de "${key}":`, e);
        }
    },

    async _outboxAgregar(key, item, aviso) {
        const id = this._idRegistroBoveda(item);
        const lista = this._outboxLeer(key).filter(e => this._idRegistroBoveda(e?.item) !== id);
        lista.push({ item, aviso: aviso || null, encoladoEn: Date.now(), intentos: 0 });
        await this._outboxGuardar(key, lista);
    },

    // Si un registro se quita A PROPÓSITO (removeAtomo / removerPorPredicado), también sale de la
    // cola: de lo contrario el reintento lo resucitaría en la nube.
    async _outboxQuitar(key, debeQuitarse) {
        const lista = this._outboxLeer(key);
        if (!lista.length) return;
        const restantes = lista.filter(e => !debeQuitarse(e?.item));
        if (restantes.length !== lista.length) await this._outboxGuardar(key, restantes);
    },

    // Agrega UN registro al arreglo-único de Firestore, de forma IDEMPOTENTE: si el id ya está en
    // el servidor (p. ej. un intento anterior sí llegó aunque se agotó el tiempo de espera) no lo
    // vuelve a insertar. Devuelve { ok: true, estado: 'agregado' | 'yaExistia' } o { ok: false, error }.
    async _subirItemAtomo(key, item, ts) {
        if (navigator.onLine === false) {
            return { ok: false, error: new Error('Sin conexión a internet') };
        }
        const id = this._idRegistroBoveda(item);
        const itemLimpio = this._limpiarParaFirestore(item, true);
        const docRef = window._db.collection('posData').doc(key);
        try {
            const transaccion = window._db.runTransaction(async (transaction) => {
                const doc = await transaction.get(docRef);
                if (!doc.exists) {
                    transaction.set(docRef, { data: [itemLimpio], _updatedAt: ts });
                    return 'agregado';
                }
                const crudo = doc.data().data;
                // Si el documento trae el arreglo en otra forma NO se toca (escribir aquí lo pisaría).
                if (crudo !== undefined && crudo !== null && !Array.isArray(crudo)) {
                    throw new Error(`El documento "${key}" tiene un formato inesperado; no se modificó.`);
                }
                const data = Array.isArray(crudo) ? crudo : [];
                if (data.some(i => this._idRegistroBoveda(i) === id)) return 'yaExistia';
                data.push(itemLimpio);
                transaction.update(docRef, { data: data, _updatedAt: ts });
                return 'agregado';
            });
            // Sin tope, con señal intermitente la espera puede ser larga: a los 20 s se da por no
            // confirmado (y si luego sí llega, el reintento lo detecta como 'yaExistia').
            let temporizador;
            const tiempoAgotado = new Promise((_, rechazar) => {
                temporizador = setTimeout(() => rechazar(new Error('Tiempo de espera agotado al subir a la nube')), 20000);
            });
            let estado;
            try { estado = await Promise.race([transaccion, tiempoAgotado]); }
            finally { clearTimeout(temporizador); }
            await this._marcarCambioRemoto(key, ts);
            return { ok: true, estado };
        } catch (e) {
            return { ok: false, error: e };
        }
    },

    // Agrega un item a una tabla crítica con sincronización inmediata a Firebase.
    // Devuelve { subioANube, encolado?, soloLocal?, yaExistia?, error? }:
    //  - subioANube: true  => ya está en la nube.
    //  - soloLocal:  true  => no hay Firebase en este entorno (pruebas locales); no hay nube a la cual subir.
    //  - encolado:   true  => NO llegó a la nube; quedó en la cola de salida y se reintentará solo.
    // `opciones.aviso`: payload de notificarBovedaAutorizacion que se dispara cuando por fin llegue.
    async pushAtomo(key, item, opciones = {}) {
        // 1. Guardado local instantáneo para que la pantalla del usuario no se congele
        let currentList = this.get(key, []);
        if (!Array.isArray(currentList)) currentList = [];
        currentList.push(item);
        await this._guardarLocalDirecto(key, currentList);

        // 🛡️ Registrar timestamp local INMEDIATAMENTE
        const tsAhora = Date.now();
        this._cache[`_ts_${key}`] = tsAhora;
        await localforage.setItem(`_ts_${key}`, tsAhora).catch(() => {});

        // Entorno local de pruebas (firebase-config.js): no hay nube, no hay nada que reintentar.
        if (!window._firebaseActivo) return { subioANube: false, soloLocal: true };

        // 2. Transacción Quirúrgica en Firebase (SIN DEBOUNCE)
        const res = window._db
            ? await this._subirItemAtomo(key, item, tsAhora)
            : { ok: false, error: new Error('Firestore todavía no está listo en este dispositivo') };

        if (res.ok) {
            console.log(`✅ pushAtomo: ${key} sincronizado INMEDIATAMENTE a Firebase`);
            return { subioANube: true, yaExistia: res.estado === 'yaExistia' };
        }

        console.warn(`⚠️ pushAtomo no pudo subir a ${key}; queda en la cola de salida de este dispositivo:`, res.error);
        const encolar = this._tablasConOutbox.has(key);
        if (encolar) await this._outboxAgregar(key, item, opciones.aviso);
        // No se llama _notificarFalloSync: quien llama recibe { subioANube:false } y avisa al usuario
        // con un mensaje específico (y bloquea el ticket), en vez de la alerta genérica de una sola vez.
        return { subioANube: false, encolado: encolar, error: res.error };
    },

    // Reintenta lo que quedó en la cola de salida. Seguro de llamar muchas veces: no hace nada si no
    // hay sesión, no hay red o ya hay un reintento en curso. Devuelve { enviados, pendientes }.
    async vaciarOutbox(motivo = 'manual') {
        if (!window._firebaseActivo || !window._db || !window._auth?.currentUser) return { enviados: 0, pendientes: this._outboxTotal() };
        if (navigator.onLine === false) return { enviados: 0, pendientes: this._outboxTotal() };
        if (this._outboxTotal() === 0) return { enviados: 0, pendientes: 0 };
        if (this._outboxFlushEnCurso) return this._outboxFlushEnCurso;

        this._outboxFlushEnCurso = (async () => {
            let enviados = 0;
            for (const key of this._tablasConOutbox) {
                const cola = this._outboxLeer(key).slice();
                if (!cola.length) continue;
                const resueltos = new Set();
                const fallidos = new Map();
                for (const entrada of cola) {
                    const id = this._idRegistroBoveda(entrada?.item);
                    const local = this.get(key, []);
                    // Se envía la versión VIGENTE local (pudo resolverse mientras esperaba en cola).
                    const vigente = Array.isArray(local) ? local.find(i => this._idRegistroBoveda(i) === id) : null;
                    if (!vigente) { resueltos.add(id); continue; } // se quitó a propósito: no se resucita
                    const res = await this._subirItemAtomo(key, vigente, Date.now());
                    if (res.ok) {
                        resueltos.add(id);
                        if (res.estado === 'agregado') {
                            enviados++;
                            this._outboxPostEnvio(key, vigente, entrada);
                        }
                    } else {
                        fallidos.set(id, String(res.error?.message || res.error || ''));
                    }
                }
                // Se relee la cola por si se encoló algo mientras se enviaba; solo se quitan los resueltos.
                const actual = this._outboxLeer(key)
                    .filter(e => !resueltos.has(this._idRegistroBoveda(e?.item)))
                    .map(e => {
                        const id = this._idRegistroBoveda(e?.item);
                        return fallidos.has(id)
                            ? { ...e, intentos: Number(e.intentos || 0) + 1, ultimoError: fallidos.get(id), ultimoIntento: Date.now() }
                            : e;
                    });
                await this._outboxGuardar(key, actual);
            }
            if (enviados) {
                console.log(`📮 Cola de salida (${motivo}): ${enviados} registro(s) llegaron a la bóveda.`);
                try { this._refrescarVistaActualPostSync?.(); } catch (e) {}
            }
            return { enviados, pendientes: this._outboxTotal() };
        })();

        try { return await this._outboxFlushEnCurso; }
        finally { this._outboxFlushEnCurso = null; }
    },

    // Lo que corresponde hacer cuando un registro en cola por fin llega: dejar constancia en la
    // bitácora y avisar a Auditoría (la notificación original se había retenido a propósito).
    _outboxPostEnvio(key, item, entrada) {
        try {
            if (window.AuditService?.log) {
                window.AuditService.log({
                    accion: 'BOVEDA_PENDIENTE_REENVIADO',
                    modulo: 'Sincronización',
                    entidad: key === 'abonosPendientes' ? 'abono' : 'venta',
                    entidadId: item?.folioCXC || item?.folioApartado || item?.args?.[5] || this._idRegistroBoveda(item),
                    detalle: 'Registro que había quedado solo en este dispositivo llegó a la bóveda de autorizaciones',
                    monto: Number(item?.montoAbonado ?? item?.totalVenta ?? 0) || 0,
                    severidad: 'info',
                    datos: { tabla: key, intentos: Number(entrada?.intentos || 0), encoladoEn: entrada?.encoladoEn || null }
                });
            }
        } catch (e) { console.warn('Bitácora de reenvío:', e); }
        try {
            if (entrada?.aviso && typeof window.notificarBovedaAutorizacion === 'function') {
                const p = window.notificarBovedaAutorizacion(entrada.aviso);
                if (p && typeof p.catch === 'function') p.catch(() => {});
            }
        } catch (e) { console.warn('Aviso de reenvío:', e); }
    },

    // Al bajar la tabla de la nube (syncAll) NO se descarta lo que este dispositivo aún no logró
    // subir: se vuelve a agregar al arreglo descargado.
    _outboxConservarEnDescarga(key, descargados) {
        const cola = this._outboxLeer(key);
        if (!cola.length || !Array.isArray(descargados)) return descargados;
        const enNube = new Set(descargados.map(i => this._idRegistroBoveda(i)));
        const local = this.get(key, []);
        const resultado = descargados.slice();
        let conservados = 0;
        for (const entrada of cola) {
            const id = this._idRegistroBoveda(entrada?.item);
            if (!id || enNube.has(id)) continue;
            const vigente = (Array.isArray(local) ? local.find(i => this._idRegistroBoveda(i) === id) : null) || entrada.item;
            resultado.push(vigente);
            conservados++;
        }
        if (conservados) console.warn(`📮 ${key}: se conservaron ${conservados} registro(s) local(es) que aún no llegan a la nube.`);
        return resultado;
    },

    // Quita de una tabla crítica TODOS los items que cumplan un criterio (p. ej. registros
    // incompletos sin id), con la misma sincronización inmediata y transaccional de removeAtomo.
    // Se usa cuando un item no tiene un id con el cual identificarlo.
    async removerPorPredicado(key, predicado) {
        // 🛡️ Cancelar cualquier subida con debounce pendiente de esta tabla: llevaría la
        // lista VIEJA (con el registro) y pisaría este borrado en la nube.
        if (this._syncTimers[key]) { clearTimeout(this._syncTimers[key]); delete this._syncTimers[key]; }
        delete this._syncPendienteData[key];

        let lista = this.get(key, []);
        if (!Array.isArray(lista)) lista = [];
        const nueva = lista.filter(i => !predicado(i));
        const quitadosLocal = lista.length - nueva.length;
        await this._guardarLocalDirecto(key, nueva);
        await this._outboxQuitar(key, predicado);

        const tsAhora = Date.now();
        this._cache[`_ts_${key}`] = tsAhora;
        await localforage.setItem(`_ts_${key}`, tsAhora).catch(() => {});

        if (window._firebaseActivo && window._db) {
            const docRef = window._db.collection('posData').doc(key);
            try {
                await window._db.runTransaction(async (transaction) => {
                    const doc = await transaction.get(docRef);
                    if (!doc.exists) return;
                    // El documento puede traer el arreglo en otra forma (mapa/objeto o con
                    // arreglos envueltos): se normaliza igual que al descargar, se evalúa el
                    // predicado sobre el item restaurado y se conserva el item crudo de la nube.
                    const crudo = doc.data().data;
                    const eraArreglo = Array.isArray(crudo);
                    let data = eraArreglo ? crudo : this._forzarListaFirestore(crudo);
                    if (!Array.isArray(data)) data = [];
                    // Arreglo crudo: items sin tocar. Otra forma: ya vienen restaurados, se re-limpian al escribir.
                    const filtrado = data.filter(i => !predicado(eraArreglo ? this._restaurarDesdeFirestore(i) : i));
                    transaction.update(docRef, { data: eraArreglo ? filtrado : this._limpiarParaFirestore(filtrado), _updatedAt: tsAhora });
                });
                await this._marcarCambioRemoto(key, tsAhora);
            } catch (e) {
                console.warn(`⚠️ removerPorPredicado fallo para ${key}, pero datos limpiados localmente:`, e);
                this._notificarFalloSync(key, e);
                return { quitados: quitadosLocal, subioANube: false };
            }
        }
        return { quitados: quitadosLocal, subioANube: true };
    },

    // Elimina un item de una tabla crítica con sincronización inmediata a Firebase
    async removeAtomo(key, idValue) {
        // 1. Limpieza local
        let currentList = this.get(key, []);
        if (!Array.isArray(currentList)) currentList = [];
        currentList = currentList.filter(i => String(i.idCuarentena || i.id) !== String(idValue));
        await this._guardarLocalDirecto(key, currentList);
        await this._outboxQuitar(key, i => String(i?.idCuarentena || i?.id) === String(idValue));

        // 🛡️ Registrar timestamp local INMEDIATAMENTE
        const tsAhora = Date.now();
        this._cache[`_ts_${key}`] = tsAhora;
        await localforage.setItem(`_ts_${key}`, tsAhora).catch(() => {});

        // 2. Transacción Quirúrgica en Firebase (SIN DEBOUNCE)
        if (window._firebaseActivo && window._db) {
            const docRef = window._db.collection('posData').doc(key);
            try {
                await window._db.runTransaction(async (transaction) => {
                    const doc = await transaction.get(docRef);
                    if (!doc.exists) return;
                    let data = doc.data().data || [];
                    const filtrado = data.filter(i => String(i.idCuarentena || i.id) !== String(idValue));
                    transaction.update(docRef, { data: filtrado, _updatedAt: tsAhora });
                });
                await this._marcarCambioRemoto(key, tsAhora);
                console.log(`✅ removeAtomo: ${key} item ${idValue} eliminado INMEDIATAMENTE en Firebase`);
            } catch (e) { 
                console.warn(`⚠️ removeAtomo fallo para ${key}, pero datos limpiados localmente:`, e); 
                this._notificarFalloSync(key, e);
            }
        }
    },
    // -----------------------------------------------------------

    // 🧹 Quita VARIOS registros de una tabla-arreglo-único (ventasPendientes, abonosPendientes) en UNA
    // sola transacción. Mismo patrón que removeAtomo: lee el arreglo desde el SERVIDOR (nunca sube la copia
    // local completa) y escribe de vuelta. Solo quita los ids indicados que ADEMÁS sigan cumpliendo
    // sigueAplicando(registro) con el dato del servidor, así nunca se borra algo que otro dispositivo
    // cambió mientras tanto (p. ej. un registro que volvió a Pendiente).
    // Costo en Firebase: 1 lectura + 1 escritura del documento + 1 escritura del aviso; si no hay nada
    // que quitar no escribe nada. Devuelve { ok, removidos:[registros quitados] }.
    async removeVariosAtomo(key, ids, sigueAplicando) {
        const idsSet = new Set((ids || []).map(String));
        if (!idsSet.size || !window._firebaseActivo || !window._db) return { ok: false, removidos: [] };
        const idDe = (i) => String((i && (i.idCuarentena || i.id)) || '');
        const docRef = window._db.collection('posData').doc(key);
        const tsAhora = Date.now();
        let removidos = [];
        try {
            await window._db.runTransaction(async (transaction) => {
                removidos = [];   // una transacción puede reintentarse: se recalcula desde cero
                const doc = await transaction.get(docRef);
                if (!doc.exists) return;
                const data = Array.isArray(doc.data().data) ? doc.data().data : [];
                const conservar = [];
                data.forEach(item => {
                    const quitar = item && idsSet.has(idDe(item)) && (typeof sigueAplicando !== 'function' || sigueAplicando(item));
                    if (quitar) removidos.push(item); else conservar.push(item);
                });
                if (!removidos.length) return;
                transaction.update(docRef, { data: conservar, _updatedAt: tsAhora });
            });
        } catch (e) {
            console.warn(`⚠️ removeVariosAtomo fallo para ${key}:`, e);
            this._notificarFalloSync(key, e);
            return { ok: false, removidos: [] };
        }
        if (!removidos.length) return { ok: true, removidos: [] };

        // Local: mismo resultado que en la nube
        const quitados = new Set(removidos.map(idDe));
        const local = (this.get(key, []) || []).filter(i => !quitados.has(idDe(i)));
        await this._guardarLocalDirecto(key, local);
        await this._outboxQuitar(key, i => quitados.has(String(i?.idCuarentena || i?.id)));
        this._cache[`_ts_${key}`] = tsAhora;
        await localforage.setItem(`_ts_${key}`, tsAhora).catch(() => {});
        await this._marcarCambioRemoto(key, tsAhora);
        console.log(`✅ removeVariosAtomo: ${key} → ${removidos.length} registro(s) resueltos eliminados`);
        return { ok: true, removidos };
    },

    // 🔒 Actualiza UN solo registro dentro de una tabla-arreglo-único en documento
    // gigante (ventasPendientes, abonosPendientes) de forma atómica, con el mismo
    // patrón de transacción que pushAtomo/removeAtomo de arriba.
    //
    // Por qué existe: aprobar/rechazar algo en la Bóveda de Autorizaciones subía el
    // ARREGLO LOCAL COMPLETO con StorageService.set()/setInmediato(). Eso es seguro si
    // solo hay un dispositivo tocando la cola, pero con multi-caja/multi-celular es una
    // condición de carrera clásica: si mientras tu celular aprobaba algo, CUALQUIER otro
    // dispositivo subía su propia copia local (aunque fuera para agregar una solicitud
    // nueva con pushAtomo), esa subida podía llegar después y pisar tu aprobación entera,
    // regresándola a "Pendiente" en la nube aunque la venta/abono real ya se hubiera
    // aplicado -de ahí el "ya existe" al reintentar.
    //
    // actualizarAtomo() nunca sube la copia local completa: dentro de una transacción,
    // lee el arreglo DESDE EL SERVIDOR, modifica solo el registro identificado por
    // idValue (comparando contra idCuarentena o id, según la tabla) y escribe de vuelta.
    // Si dos dispositivos resuelven registros distintos casi al mismo tiempo, Firestore
    // serializa las dos transacciones y ninguna pisa el cambio de la otra.
    async actualizarAtomo(key, idValue, cambios) {
        // 1. UI local instantánea
        let currentList = this.get(key, []);
        if (!Array.isArray(currentList)) currentList = [];
        const idxLocal = currentList.findIndex(i => String(i?.idCuarentena ?? i?.id ?? '') === String(idValue));
        if (idxLocal === -1) return { encontrado: false, subioANube: false };
        currentList[idxLocal] = { ...currentList[idxLocal], ...cambios };
        await this._guardarLocalDirecto(key, currentList);

        const tsAhora = Date.now();
        this._cache[`_ts_${key}`] = tsAhora;
        await localforage.setItem(`_ts_${key}`, tsAhora).catch(() => {});

        if (!(window._firebaseActivo && window._db)) return { encontrado: true, subioANube: false };

        // Cancelamos cualquier debounce viejo de set() para esta clave: ya no aplica,
        // vamos a escribir por transacción ahora mismo.
        if (this._syncTimers[key]) {
            clearTimeout(this._syncTimers[key]);
            delete this._syncTimers[key];
            delete this._syncPendienteData[key];
        }

        const cambiosLimpios = this._limpiarParaFirestore(cambios, true);
        const docRef = window._db.collection('posData').doc(key);
        try {
            await window._db.runTransaction(async (transaction) => {
                const doc = await transaction.get(docRef);
                let data = doc.exists ? (doc.data().data || []) : [];
                const idx = data.findIndex(i => String(i?.idCuarentena ?? i?.id ?? '') === String(idValue));
                if (idx === -1) {
                    // El registro todavía no llegó al servidor (p. ej. otro dispositivo
                    // sigue offline) — lo agregamos ya resuelto en vez de perder el cambio.
                    data.push(this._limpiarParaFirestore({ ...currentList[idxLocal] }, true));
                } else {
                    data[idx] = { ...data[idx], ...cambiosLimpios };
                }
                if (!doc.exists) {
                    transaction.set(docRef, { data, _updatedAt: tsAhora });
                } else {
                    transaction.update(docRef, { data, _updatedAt: tsAhora });
                }
            });
            await this._marcarCambioRemoto(key, tsAhora);
            console.log(`✅ actualizarAtomo: ${key}/${idValue} actualizado de forma atómica en Firebase`);
            return { encontrado: true, subioANube: true };
        } catch (e) {
            console.warn(`⚠️ actualizarAtomo falló para ${key}/${idValue}, pero quedó guardado localmente:`, e);
            this._notificarFalloSync(key, e);
            return { encontrado: true, subioANube: false, error: e };
        }
    },

    // 🔒 Transacción atómica MULTI-DOCUMENTO para tablas "de registro
    // individual" (cuentasPorCobrar, pagaresSistema, etc. — ver
    // _tablasRegistroIndividual), donde cada registro vive en su propio
    // documento Firestore (posData/{tabla}/registros/{clave}), NO como un
    // arreglo dentro de un solo documento (ese es el esquema de
    // actualizarAtomo/pushAtomo/removeAtomo, para ventasPendientes /
    // abonosPendientes — esquemas distintos, no intercambiables).
    //
    // Por qué existe: aplicar un abono (ejecutarAbonoAutorizadoReal) leía la
    // cuenta y los pagarés LOCALES, calculaba el nuevo estado, y subía los
    // arreglos completos con StorageService.set(). _sincronizarTablaPorRegistro
    // ya evita que eso pise CUENTAS DE OTROS CLIENTES (cada folio es su
    // propio documento) — pero si DOS dispositivos aplicaban un abono a la
    // MISMA cuenta casi al mismo tiempo, cada uno partía de una copia local
    // que no veía el cambio del otro, y el que subía su .set() al final
    // pisaba por completo el documento de esa cuenta, perdiendo el abono del
    // otro dispositivo.
    //
    // Esta función lee TODOS los documentos pedidos (lecturas) DENTRO de una
    // transacción de Firestore (siempre frescos, nunca la copia local),
    // ejecuta fnTransform con esos datos frescos para calcular qué escribir,
    // y escribe todo dentro de la MISMA transacción. Si otro dispositivo
    // modifica cualquiera de esos documentos entre la lectura y la
    // escritura, Firestore reintenta la transacción entera automáticamente
    // con datos frescos otra vez — nunca se pisa un cambio ajeno.
    //
    // lecturas: [{ tabla, clave }, ...]
    // fnTransform(frescos): recibe frescos["tabla:clave"] (dato actual en el
    //   servidor, o null si el documento no existe) para cada lectura
    //   pedida, y debe regresar { escrituras: [{ tabla, clave, data }, ...],
    //   resultado } o null para abortar sin escribir nada.
    async transaccionRegistros(lecturas, fnTransform) {
        const claveDoc = (v) => String(v).replace(/\//g, '-').slice(0, 400);

        // Sin Firebase activo (modo local/offline): no hay riesgo de carrera
        // entre dispositivos, aplicamos directo sobre los datos locales.
        if (!(window._firebaseActivo && window._db)) {
            const frescos = {};
            for (const { tabla, clave } of lecturas) {
                const arr = this.get(tabla, []);
                const campo = this._tablasRegistroIndividual[tabla];
                const item = Array.isArray(arr) ? arr.find(i => String(i?.[campo]) === String(clave)) : null;
                frescos[`${tabla}:${clave}`] = item ? { ...item } : null;
            }
            const salida = fnTransform(frescos);
            if (!salida) return null;
            for (const esc of salida.escrituras) {
                const campo = this._tablasRegistroIndividual[esc.tabla];
                const arr = this.get(esc.tabla, []);
                const idx = Array.isArray(arr) ? arr.findIndex(i => String(i?.[campo]) === String(esc.clave)) : -1;
                if (idx !== -1) arr[idx] = esc.data; else arr.push(esc.data);
                await this._guardarLocalDirecto(esc.tabla, arr);
            }
            return salida.resultado;
        }

        const refsLectura = lecturas.map(({ tabla, clave }) => ({
            tabla, clave,
            ref: window._db.collection('posData').doc(tabla).collection('registros').doc(claveDoc(clave))
        }));

        let resultado = null;
        let salidaFinal = null;
        try {
            await window._db.runTransaction(async (transaction) => {
                const frescos = {};
                for (const r of refsLectura) {
                    const snap = await transaction.get(r.ref);
                    frescos[`${r.tabla}:${r.clave}`] = snap.exists ? snap.data() : null;
                }

                const salida = fnTransform(frescos);
                if (!salida) { resultado = null; salidaFinal = null; return; }

                for (const esc of salida.escrituras) {
                    const ref = window._db.collection('posData').doc(esc.tabla).collection('registros').doc(claveDoc(esc.clave));
                    transaction.set(ref, this._limpiarParaFirestore(esc.data));
                }
                resultado = salida.resultado;
                salidaFinal = salida;
            });
        } catch (e) {
            console.warn('⚠️ transaccionRegistros falló:', e);
            this._notificarFalloSync(lecturas[0]?.tabla || 'registros', e);
            throw e; // el llamador decide cómo avisar al usuario; no hay copia local que aplicar aquí sin datos frescos
        }

        // Reflejamos las escrituras exitosas también en la copia local, para
        // que la pantalla y el resto del sistema (que lee StorageService.get)
        // vean el resultado sin esperar a un syncAll().
        if (salidaFinal) {
            const tsAhora = Date.now();
            for (const esc of salidaFinal.escrituras) {
                const campo = this._tablasRegistroIndividual[esc.tabla];
                const arr = this.get(esc.tabla, []);
                const idx = Array.isArray(arr) ? arr.findIndex(i => String(i?.[campo]) === String(esc.clave)) : -1;
                if (idx !== -1) arr[idx] = esc.data; else arr.push(esc.data);
                this._cache[esc.tabla] = arr;
                this._actualizarVariableGlobal(esc.tabla, arr);
                if (this._usandoLocalForage) await localforage.setItem(esc.tabla, arr);
                else localStorage.setItem(esc.tabla, JSON.stringify(arr));
                this._cache[`_ts_${esc.tabla}`] = tsAhora;
            }
        }

        return resultado;
    },

    // 🚀 DESCUENTO ATÓMICO DE STOCK EN VENTA (multi-caja)
    // Antes: ventas.js leía `productos` LOCAL, validaba disponibilidad y
    // escribía el nuevo stock con un StorageService.set() normal (debounce
    // de 1.5s antes de subir a Firebase). Con dos cajas vendiendo la misma
    // pieza casi al mismo tiempo, cada una valida contra su propia copia
    // local -que todavía no vio el descuento de la otra- y ambas pasan la
    // validación: sobreventa. El clamp a 0 que existe en otros puntos del
    // sistema (ajustarStockVariante, etc.) esconde el negativo en vez de
    // mostrarlo, así que el hueco queda invisible.
    //
    // Esta función usa el mismo patrón de transacción atómica de Firestore
    // que ya usan pushAtomo/removeAtomo arriba: lee el documento 'productos'
    // DESDE EL SERVIDOR dentro de la transacción (no la copia local), valida
    // stock suficiente ahí mismo, y descuenta en la misma operación atómica.
    // Si dos cajas compiten por la última pieza, Firestore serializa ambas
    // transacciones: la segunda relee el documento ya actualizado por la
    // primera y falla la validación en vez de sobrevender.
    //
    // Sin Firebase activo (offline / un solo dispositivo) no hay con quién
    // competir: se hace el mismo check-and-decrement contra el estado local,
    // que es inherentemente seguro porque JS es single-threaded.
    // Misma normalización que _normalizarClaveInventario en ventas.js (no
    // está expuesta en window, así que se replica aquí para que el matching
    // de color/ubicación en el descuento atómico sea idéntico al de la
    // validación de disponibilidad que ya corrió en pantalla).
    _normalizarClaveVenta(valor) {
        return String(valor || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .trim()
            .replace(/\s+/g, ' ')
            .toUpperCase();
    },

    async decrementarStockVentaAtomico({ productoId, cantidad, color = '', ubicacion = '' }) {
        const cant = Number(cantidad) || 0;
        if (!productoId || cant <= 0) return { ok: false, motivo: 'parametros_invalidos' };

        const ubicNorm = this._normalizarClaveVenta(ubicacion);
        const colorNorm = this._normalizarClaveVenta(color);

        // Aplica el descuento sobre una COPIA de trabajo del arreglo de
        // productos; solo se usa/persiste si la validación pasa completa.
        const intentarDescuento = (productosArr) => {
            const idx = productosArr.findIndex(p => String(p.id) === String(productoId));
            if (idx === -1) return { ok: false, motivo: 'producto_no_encontrado' };

            const prod = JSON.parse(JSON.stringify(productosArr[idx]));
            const stockActual = Number(prod.stock) || 0;
            if (stockActual < cant) {
                return { ok: false, motivo: 'stock_insuficiente', disponible: stockActual };
            }

            const tieneVariantes = Array.isArray(prod.variantes) && prod.variantes.length > 0 &&
                ubicNorm && ubicNorm !== 'STOCK GENERAL';

            if (tieneVariantes) {
                let restante = cant;
                prod.variantes.forEach(v => {
                    const coincideColor = !colorNorm || (this._normalizarClaveVenta(v.color || 'General') === colorNorm);
                    const coincideUbicacion = this._normalizarClaveVenta(v.ubicacion || 'General') === ubicNorm;
                    if (restante > 0 && coincideColor && coincideUbicacion && Number(v.stock) > 0) {
                        const deducir = Math.min(Number(v.stock), restante);
                        v.stock = Number(v.stock) - deducir;
                        restante -= deducir;
                    }
                });
                if (restante > 0) {
                    return { ok: false, motivo: 'stock_insuficiente_variante', disponible: cant - restante };
                }
            }

            prod.stock = stockActual - cant;
            if (prod.esUnicaCompra && prod.stock <= 0) {
                prod.activo = false;
                prod.Activo = 0;
            }
            productosArr[idx] = prod;
            return { ok: true, stockRestante: prod.stock, productosArr, productoActualizado: prod };
        };

        if (window._firebaseActivo && window._db) {
            const docRef = window._db.collection('posData').doc('productos');
            let resultado = { ok: false, motivo: 'sin_intentar' };
            try {
                await window._db.runTransaction(async (transaction) => {
                    const doc = await transaction.get(docRef);
                    const data = doc.exists ? (doc.data().data || []) : [];
                    resultado = intentarDescuento(data);
                    if (!resultado.ok) {
                        // No hay forma limpia de "abortar sin error" en runTransaction
                        // entre versiones del SDK, así que usamos un error controlado
                        // y lo interceptamos afuera para no escribir nada.
                        throw new Error('STOCK_INSUFICIENTE');
                    }
                    transaction.update(docRef, { data: resultado.productosArr, _updatedAt: Date.now() });
                });
            } catch (e) {
                if (e && e.message !== 'STOCK_INSUFICIENTE') {
                    console.warn('decrementarStockVentaAtomico: fallo la transaccion Firestore, no se pudo verificar atomicamente', e);
                    resultado = { ok: false, motivo: 'error_transaccion', error: e };
                }
            }

            if (resultado.ok) {
                // Reflejar el resultado autoritativo del servidor en la copia
                // local para que la UI no muestre un stock desfasado.
                const localActual = this.get('productos', []);
                const idxLocal = localActual.findIndex(p => String(p.id) === String(productoId));
                if (idxLocal !== -1) {
                    localActual[idxLocal] = resultado.productoActualizado;
                    await this._guardarLocalDirecto('productos', localActual);
                }
                await this._marcarCambioRemoto('productos', Date.now());
            }
            return resultado;
        }

        // Sin Firebase activo: check-and-decrement local (seguro, un solo hilo).
        const local = this.get('productos', []);
        const resultadoLocal = intentarDescuento(local);
        if (resultadoLocal.ok) {
            await this._guardarLocalDirecto('productos', resultadoLocal.productosArr);
        }
        return resultadoLocal;
    },
    // -----------------------------------------------------------

    // ☁️ FUNCIONES DE NUBE (Ahora sí conectadas a Firestore)

    // Devuelve el timestamp local de la última vez que guardamos una tabla
    _tsLocal(key) {
        return Number(this._cache[`_ts_${key}`] || 0);
    },

    // Sube una tabla configurada como "registro individual" comparando contra el último estado
    // sincronizado (en memoria) para escribir SOLO lo que cambió, en lotes de Firestore, en vez
    // de reescribir un documento gigante con todo el arreglo en cada guardado.
    async _sincronizarTablaPorRegistro(tabla, arreglo, ts = Date.now()) {
        if (!Array.isArray(arreglo)) return { errores: [] };
        const cacheKey = `_ultimoSyncPorRegistro_${tabla}`;
        const anterior = this._cache[cacheKey] || {};
        const actualPorClave = {};
        const cambios = [];

        arreglo.forEach(item => {
            let clave = this._claveRegistro(tabla, item);
            if (!clave) return; // sin clave utilizable: no se puede sincronizar individualmente
            // Firestore no permite "/" en un ID de documento (lo interpreta como una ruta), y
            // limita el ID a 1500 bytes. Sanitizamos para que una clave "rara" (folio con fecha
            // tipo "2024/07/01", etc.) nunca tumbe el guardado de todos los demás registros.
            clave = String(clave).replace(/\//g, '-').slice(0, 400);
            const limpio = this._limpiarParaFirestore(item);
            const json = JSON.stringify(limpio);
            actualPorClave[clave] = { json, data: limpio };
            if (anterior[clave] !== json) cambios.push({ clave, data: limpio });
        });

        const eliminaciones = Object.keys(anterior).filter(clave => !(clave in actualPorClave));

        const docTabla = window._db.collection('posData').doc(tabla);

        if (!cambios.length && !eliminaciones.length) {
            // merge:true a proposito: nunca reemplazar todo el documento (evita borrar
            // un eventual campo "data" viejo si esta rama se dispara antes de migrar).
            await docTabla.set({ _updatedAt: ts, _registroIndividual: true }, { merge: true });
            return { errores: [] };
        }

        // Circuit-breaker: si el arreglo local llega incompleto (p.ej. por una recarga a
        // medio sincronizar, o el bug que ya vivimos con movimientosCaja/cortesCaja), esta
        // sincronizacion por diferencia interpretaria todo lo faltante como "borrado" y
        // eliminaria cientos de registros reales en Firestore. Si se detecta que se
        // borrarian demasiados registros de golpe respecto a lo que ya conocia, nos
        // detenemos y avisamos en vez de ejecutar el borrado.
        const totalAnterior = Object.keys(anterior).length;
        const UMBRAL_ABSOLUTO = 20;
        const UMBRAL_PROPORCION = 0.3; // 30%
        if (totalAnterior >= UMBRAL_ABSOLUTO && eliminaciones.length > totalAnterior * UMBRAL_PROPORCION) {
            const msg = `⚠️ Se detuvo la sincronización de "${tabla}": se iban a borrar ${eliminaciones.length} de ${totalAnterior} registros de golpe, lo que probablemente indica datos locales incompletos (no un borrado real). Revisa antes de continuar.`;
            console.error(msg);
            if (typeof alert === 'function') alert(msg);
            throw new Error(msg);
        }

        const coleccion = docTabla.collection('registros');
        const operaciones = [
            ...cambios.map(c => ({ tipo: 'set', ref: coleccion.doc(c.clave), data: c.data })),
            ...eliminaciones.map(clave => ({ tipo: 'delete', ref: coleccion.doc(clave) }))
        ];

        // 🛡️ El aviso a los demás dispositivos viaja EN EL MISMO LOTE que los datos (atómico).
        // Antes se escribía después, en otra operación (_marcarCambioRemoto): si el celular pasaba
        // a segundo plano o se bloqueaba entre las dos, los datos llegaban a Firestore pero el
        // aviso nunca, y la otra pantalla no se enteraba hasta reabrir la app. Se mantiene también
        // el aviso posterior de _marcarCambioRemoto solo si el del lote NO se confirmó (ver
        // _marcadoresEnLote): así nunca se escribe dos veces.
        let opMarcador = null;
        let marcadorConfirmado = false;
        if (ts && tabla !== '_syncStatus') {
            this._tsPropiosSync = this._tsPropiosSync || new Set();
            this._tsPropiosSync.add(Number(ts));
            opMarcador = {
                tipo: 'merge',
                ref: window._db.collection('posData').doc('_syncStatus'),
                data: { _updatedAt: ts, tabla, deviceId: this._idDispositivoSync(), tablasTs: { [tabla]: ts } }
            };
            operaciones.push(opMarcador);
        }

        const errores = [];
        const TAMANO_LOTE = 400; // margen bajo el limite de 500 operaciones por batch de Firestore
        for (let i = 0; i < operaciones.length; i += TAMANO_LOTE) {
            const grupo = operaciones.slice(i, i + TAMANO_LOTE);
            try {
                const lote = window._db.batch();
                grupo.forEach(op => {
                    if (op.tipo === 'set') lote.set(op.ref, op.data);
                    else if (op.tipo === 'merge') lote.set(op.ref, op.data, { merge: true });
                    else lote.delete(op.ref);
                });
                await lote.commit();
                if (opMarcador && grupo.includes(opMarcador)) marcadorConfirmado = true;
            } catch (e) {
                // Si el lote completo falla (por ejemplo, un solo registro demasiado pesado o con
                // datos invalidos), no perdemos los demas: reintentamos registro por registro para
                // aislar exactamente cual es el problematico y seguir con el resto de la tabla.
                console.warn(`⚠️ Lote de "${tabla}" falló (${i}-${i + grupo.length}); reintentando registro por registro para aislar el problema:`, e);
                for (const op of grupo) {
                    try {
                        if (op.tipo === 'set') await op.ref.set(op.data);
                        else if (op.tipo === 'merge') await op.ref.set(op.data, { merge: true });
                        else await op.ref.delete();
                        if (op === opMarcador) marcadorConfirmado = true;
                    } catch (e2) {
                        errores.push({ clave: op.ref.id, error: e2?.message || String(e2) });
                        console.error(`❌ "${tabla}" registro "${op.ref.id}" no se pudo sincronizar (se omite, el resto continúa):`, e2);
                    }
                }
            }
        }

        // Documento marcador SIN el campo "data": así un cliente viejo que aun espere el formato
        // anterior no encuentra un arreglo gigante, y syncAll() sabe leer la subcoleccion.
        await docTabla.set({ _updatedAt: ts, _registroIndividual: true });

        // El aviso quedó escrito en el lote: _marcarCambioRemoto(tabla, ts) lo reconoce y no repite.
        if (marcadorConfirmado) {
            this._marcadoresEnLote = this._marcadoresEnLote || new Set();
            if (this._marcadoresEnLote.size > 200) this._marcadoresEnLote = new Set();
            this._marcadoresEnLote.add(String(tabla) + '|' + Number(ts));
        }

        const nuevoMapa = {};
        Object.entries(actualPorClave).forEach(([clave, v]) => { nuevoMapa[clave] = v.json; });
        this._cache[cacheKey] = nuevoMapa;

        console.log(`☁️ ${tabla}: ${cambios.length} registro(s) actualizados, ${eliminaciones.length} eliminado(s) (documento individual).${errores.length ? ` ${errores.length} fallaron.` : ''}`);
        return { errores };
    },

    // Descarga una tabla configurada como "registro individual" desde su subcolección.
    async _descargarTablaPorRegistro(tabla, payload, forzarDescarga) {
        const tsFirebase = Number(payload?._updatedAt || 0);
        const tsLocal = this._tsLocal(tabla);
        const datosLocalesAntes = this.get(tabla, null);
        const localTieneDatos = Array.isArray(datosLocalesAntes) && datosLocalesAntes.length > 0;

        if (!forzarDescarga && localTieneDatos && tsLocal > 0 && tsFirebase <= tsLocal) {
            console.log(`⏭️ ${tabla}: local más reciente (documento individual), se conserva.`);
            return false;
        }

        const snap = await window._db.collection('posData').doc(tabla).collection('registros').get();
        const registros = snap.docs.map(d => this._restaurarDesdeFirestore(d.data()));

        if (!registros.length && this._tablasCriticasConDatos.has(tabla)) {
            console.warn(`${tabla}: Firebase (documento individual) está vacío; no se sobreescribe local.`);
            return false;
        }

        await this._guardarLocalDirecto(tabla, registros);
        if (tsFirebase > 0) {
            this._cache[`_ts_${tabla}`] = tsFirebase;
            await localforage.setItem(`_ts_${tabla}`, tsFirebase).catch(() => {});
        }

        // Refrescamos el cache de diffing para que el próximo guardado local no vuelva a
        // resubir todos los registros como si todos hubieran cambiado.
        const mapa = {};
        registros.forEach(r => {
            const clave = this._claveRegistro(tabla, r);
            if (clave) mapa[clave] = JSON.stringify(this._limpiarParaFirestore(r));
        });
        this._cache[`_ultimoSyncPorRegistro_${tabla}`] = mapa;

        this._logTablaFirebase(tabla, registros);
        return true;
    },

    // Migración manual, de una sola vez: convierte una tabla que hoy vive como documento
    // gigante en Firestore al formato de un documento por registro. Llamar desde la consola:
    // StorageService.migrarTablaARegistroIndividual('pagaresSistema')
    async migrarTablaARegistroIndividual(tabla) {
        if (!this._tablasRegistroIndividual[tabla]) {
            alert(`"${tabla}" no está configurada para el modo de documento individual.`);
            return;
        }
        if (!window._firebaseActivo || !window._db) {
            alert('Firebase no está activo en este momento; no se puede migrar.');
            return;
        }
        const datos = this.get(tabla, []);
        if (!Array.isArray(datos) || !datos.length) {
            alert(`No hay datos locales de "${tabla}" para migrar.`);
            return;
        }
        if (!confirm(`Vas a migrar "${tabla}" (${datos.length} registros) al formato de un documento por registro en Firestore.\n\nEsto puede tardar unos segundos y no afecta tus datos locales. ¿Continuar?`)) {
            return;
        }
        try {
            const { errores } = await this._sincronizarTablaPorRegistro(tabla, datos, Date.now());
            if (errores && errores.length) {
                console.error(`"${tabla}": registros que fallaron:`, errores);
                alert(`⚠️ "${tabla}" se migró parcialmente: ${datos.length - errores.length} de ${datos.length} registro(s) quedaron en documentos individuales.\n\n${errores.length} registro(s) NO se pudieron migrar (revisa la consola para ver el detalle de cada uno, clave y error):\n${errores.slice(0, 10).map(e => `• ${e.clave}: ${e.error}`).join('\n')}${errores.length > 10 ? `\n…y ${errores.length - 10} más.` : ''}`);
            } else {
                alert(`✅ "${tabla}" migrada con éxito: ${datos.length} registro(s) ahora viven en documentos individuales en Firestore. El límite de 1 MB por documento ya no aplica a esta tabla.`);
            }
        } catch (e) {
            console.error(e);
            alert(`❌ No se pudo migrar "${tabla}": ${e.message || e}`);
        }
    },

    // Procesa un único documento de posData durante syncAll(). Extraído para poder correr todas
    // las tablas EN PARALELO (Promise.all) en vez de una por una: antes, cada tabla en modo
    // "registro individual" (pagaresSistema, ventasRegistradas, movimientosCaja, etc) hacía un
    // await secuencial de una consulta completa a su subcolección, así que el tiempo total de
    // syncAll era la SUMA de todas esas consultas. En paralelo, el tiempo total es el de la más
    // lenta de todas, no la suma.
    // Devuelve 'descargada' | 'omitida' | null (null = ni se cuenta ni se descuenta, p.ej. tabla
    // ignorada por no ser válida).
    async _procesarDocSyncAll(doc, forzarDescarga) {
        const tabla = doc.id;
        try {
            const payload = doc.data();

            // ── BLINDAJE ANTI-SOBREESCRITURA ──────────────────────────────
            // Solo bajamos si Firebase es MÁS RECIENTE que nuestro local.
            // Esto evita que un syncAll() pise datos que ya teníamos
            // correctos localmente pero que Firebase aún no recibió
            // (por ejemplo, si la red falló justo después de aprobar la bóveda).
            const tsFirebase = Number(payload?._updatedAt || 0);
            const tsLocal    = this._tsLocal(tabla);
            const datosLocalesAntes = this.get(tabla, null);
            const localTieneDatos = Array.isArray(datosLocalesAntes)
                ? datosLocalesAntes.length > 0
                : !!(datosLocalesAntes && typeof datosLocalesAntes === 'object' && Object.keys(datosLocalesAntes).length > 0);
            if (!forzarDescarga && localTieneDatos && tsLocal > 0 && tsFirebase <= tsLocal) {
                console.log(`⏭️ ${tabla}: local más reciente (local=${tsLocal} > nube=${tsFirebase}), se conserva.`);
                return 'omitida';
            }
            // ──────────────────────────────────────────────────────────

            // Tablas configuradas como "registro individual": el documento padre no trae
            // el arreglo (solo _updatedAt y _registroIndividual), así que se descargan
            // aparte desde su subcolección en vez de pasar por la normalización genérica.
            if (payload?._registroIndividual) {
                try {
                    const huboDescarga = await this._descargarTablaPorRegistro(tabla, payload, forzarDescarga);
                    return huboDescarga ? 'descargada' : 'omitida';
                } catch (e) {
                    console.warn(`⚠️ Fallo al descargar "${tabla}" (registro individual):`, e);
                    return 'omitida';
                }
            }

            let datosRestaurados = this._asegurarTablaLista(
                tabla,
                this._normalizarTablaDesdeFirestore(tabla, payload)
            );
            // 📮 Bóveda: lo que este dispositivo aún no logró subir NO se descarta al reemplazar el
            // arreglo local por el de la nube (así se perdió el abono de Hiali el 24-nov-2026).
            if (this._tablasConOutbox.has(tabla) && Array.isArray(datosRestaurados)) {
                datosRestaurados = this._outboxConservarEnDescarga(tabla, datosRestaurados);
            }
            this._logTablaFirebase(tabla, datosRestaurados);
            if (Array.isArray(datosRestaurados) && datosRestaurados.length === 0) {
                this._logPayloadVacio(tabla, payload);
                if (this._tablasCriticasConDatos.has(tabla)) {
                    console.warn(`${tabla}: Firebase esta vacio; no se guarda local ni se marca como descargado.`);
                    return 'omitida';
                }
            }

            if (!this._esTablaValida(tabla, datosRestaurados)) {
                if (!this._clavesIgnoradas.has(tabla)) {
                    console.warn(`⏭️ Tabla ignorada al sincronizar: ${tabla}`);
                }
                return null;
            }

            const datosLocalesActuales = this.get(tabla, null);
            // 🛡️ En las tablas de la Bóveda una nube vacía y MÁS NUEVA que el local (ya se
            // comprobó arriba con tsFirebase > tsLocal) es legítima: significa que se
            // aprobó/rechazó/descartó el último pendiente en otro dispositivo. Conservar el
            // local aquí dejaba una copia vieja que luego se re-subía y resucitaba el registro.
            const nubeVaciaEsValida = this._tablasNubeVaciaValida.has(tabla);
            if (
                !forzarDescarga &&
                !nubeVaciaEsValida &&
                Array.isArray(datosRestaurados) &&
                datosRestaurados.length === 0 &&
                Array.isArray(datosLocalesActuales) &&
                datosLocalesActuales.length > 0
            ) {
                console.warn(`${tabla}: nube vacia y local con ${datosLocalesActuales.length} registros; se conserva local.`);
                return 'omitida';
            }

            await this._guardarLocalDirecto(tabla, datosRestaurados);
            // Guardamos el timestamp de Firebase como referencia local
            if (tsFirebase > 0) {
                this._cache[`_ts_${tabla}`] = tsFirebase;
                await localforage.setItem(`_ts_${tabla}`, tsFirebase).catch(() => {});
            }
            return 'descargada';
        } catch (e) {
            // CRÍTICO: si una sola tabla viene corrupta o falla al procesarse, esto NO debe
            // tumbar la descarga de TODAS las demás tablas (antes sí pasaba: un solo error
            // aquí abortaba syncAll completo, dejando tablas como cuentasPorCobrar o
            // cuentasEfectivo sin descargar en otros dispositivos, aunque nada tuvieran
            // que ver con la tabla que realmente falló).
            console.warn(`⚠️ Fallo al procesar "${tabla}" durante la sincronización; se omite y se continúa con las demás:`, e);
            return 'omitida';
        }
    },

    // opciones.forzarDescarga: fuerza la re-descarga de TODAS las tablas, ignorando timestamps
    // (usado en login/init como red de seguridad).
    // opciones.tablasForzar: array de nombres de tabla; solo ESAS tablas se fuerzan, el resto
    // sigue la comparación normal de timestamp. Se usa cuando ya sabemos, por el listener de
    // _syncStatus, exactamente cuál tabla cambió remotamente — así no hace falta re-descargar
    // las otras 10 tablas de registro individual con cada cambio ajeno.
    async syncAll(opciones = {}) {
        if (!window._firebaseActivo || !window._db) {
            return Promise.reject(new Error("Firebase no está configurado o activo en este entorno."));
        }

        try {
            // 📮 Antes de bajar nada, se intenta subir lo que quedó en la cola de salida.
            try { await this.vaciarOutbox('syncAll'); } catch (e) { console.warn('Cola de salida (syncAll):', e); }
            console.log("⬇️ Descargando datos dinámicos de Firebase...");

            const forzarDescarga = !!(opciones && opciones.forzarDescarga);
            const tablasForzarSet = (!forzarDescarga && opciones && Array.isArray(opciones.tablasForzar))
                ? new Set(opciones.tablasForzar)
                : null;
            const source = opciones && opciones.source ? { source: opciones.source } : undefined;
            const snapshot = source
                ? await window._db.collection('posData').get(source)
                : await window._db.collection('posData').get();

            const docsAProcesar = snapshot.docs.filter(doc => {
                const tabla = doc.id;
                // Ignorar claves de timestamps internos
                return !(tabla.startsWith('_ts_') || tabla === '_syncStatus');
            });

            // Todas las tablas se procesan en paralelo (ver _procesarDocSyncAll): el costo ya no
            // se suma tabla por tabla, sino que queda acotado por la consulta más lenta.
            const resultados = await Promise.all(docsAProcesar.map(doc => {
                const forzarEstaTabla = forzarDescarga || (tablasForzarSet ? tablasForzarSet.has(doc.id) : false);
                return this._procesarDocSyncAll(doc, forzarEstaTabla);
            }));

            const descargadas = resultados.filter(r => r === 'descargada').length;
            const omitidas = resultados.filter(r => r === 'omitida').length;

            console.log(`✅ Sync completada. Descargadas: ${descargadas}, conservadas por ser más recientes: ${omitidas}`);
            return true;

        } catch (error) {
            console.error("❌ Error al descargar de Firebase:", error);
            throw error;
        }
    },

    async uploadAll(opciones = {}) {
        if (!window._firebaseActivo || !window._db) {
            return Promise.reject(new Error("Firebase no está configurado o activo."));
        }

        try {
            console.log("⬆️ Subiendo datos dinámicos a Firebase...");

            const permitirVacio = !!(opciones && opciones.permitirVacio);
            if (!permitirVacio && !this._hayBaseOperativaLocal()) {
                throw new Error("Cancelado: este dispositivo no tiene datos operativos locales. No se suben vacios a Firebase.");
            }

            const tablas = await this.getTablasDinamicas();
            let subidas = 0;
            let omitidasVacias = 0;

            for (let tabla of tablas) {
                try {
                    const datosLocales = this.get(tabla, null);

                    if (!this._esTablaValida(tabla, datosLocales)) {
                        if (!this._clavesIgnoradas.has(tabla)) {
                            console.warn(`⏭️ Tabla ignorada al subir: ${tabla}`);
                        }
                        continue;
                    }

                    if (!permitirVacio && this._esTablaCriticaVacia(tabla, datosLocales)) {
                        console.warn(`Firebase protegido: no se sube ${tabla} vacia.`);
                        omitidasVacias++;
                        continue;
                    }

                    // Tablas configuradas como "registro individual" se suben por su propio
                    // camino (un documento por registro en una subcolección), nunca como un solo
                    // documento gigante: hacerlo aquí volvería a chocar con el límite de 1 MiB
                    // por documento que la migración a registro individual buscaba evitar.
                    if (this._tablasRegistroIndividual[tabla] && Array.isArray(datosLocales)) {
                        await this._sincronizarTablaPorRegistro(tabla, datosLocales, Date.now());
                        subidas++;
                        continue;
                    }

                    const datosFirestore = this._limpiarParaFirestore(datosLocales);

                    const tsSubida = Date.now();
                    await window._db.collection('posData').doc(tabla).set({
                        data: datosFirestore,
                        _updatedAt: tsSubida
                    });
                    await this._marcarCambioRemoto(tabla, tsSubida);

                    subidas++;
                } catch (e) {
                    // CRÍTICO: igual que en syncAll, una tabla que falle al subir (por ejemplo,
                    // por exceder el límite de 1 MiB de Firestore) NO debe impedir que las demás
                    // tablas se suban. Antes, un solo fallo aquí abortaba uploadAll completo.
                    console.warn(`⚠️ Fallo al subir "${tabla}"; se omite y se continúa con las demás:`, e);
                }
            }

            console.log(`✅ Subida dinámica completada. Tablas subidas: ${subidas}`);
            return true;

        } catch (error) {
            console.error("❌ Error al subir a Firebase:", error);
            throw error;
        }
    },

    _logFirebaseLink() {
        if (window._firebaseActivo && window._db) {
            console.log("📡 Módulo de Firebase enlazado correctamente.");
        }
    },
    startRealtimeSync() {
        if (!window._firebaseActivo || !window._db) return;
        if (this._syncStatusUnsubscribe) return;
        this._registrarInteraccionUsuarioSync();

        console.log("Modulo de Firebase enlazado correctamente. Escuchando cambios remotos.");
        const vistoInicial = Number(this._cache._syncStatusVisto || localStorage.getItem('_syncStatusVisto') || 0);
        this._cache._syncStatusVisto = vistoInicial;

        this._syncStatusUnsubscribe = window._db.collection('posData').doc('_syncStatus').onSnapshot((doc) => {
            if (!doc.exists) return;
            // Ecos de escrituras de ESTA pestaña se descartan dentro de _procesarEstadoSync
            // (Chrome y la PWA abiertos a la vez son contextos distintos, así que el otro
            // contexto sí sigue sincronizando el cambio). Solo se re-descargan las tablas que
            // realmente cambiaron, cada una comparada contra su propio último ts visto.
            this._procesarEstadoSync(doc.data() || {}, 'cambio remoto', 800);
        }, (err) => {
            console.warn('No se pudo escuchar cambios remotos de Firebase:', err);
        });

        window.addEventListener('focus', () => { this.vaciarOutbox('focus').catch(() => {}); this.verificarCambiosRemotosLigero('focus'); });
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                this.vaciarOutbox('visibility').catch(() => {});
                this.verificarCambiosRemotosLigero('visibility');
            } else {
                // 🛡️ La pestaña se va a segundo plano (o el usuario cambió de
                // app en el celular) -- es el momento más confiable para
                // disparar cualquier subida a Firebase que seguía esperando
                // su debounce de 1.5s, en vez de arriesgarnos a que el
                // dispositivo nunca vuelva a esta pestaña. 'visibilitychange'
                // es el evento recomendado para esto (a diferencia de
                // 'beforeunload', SÍ dispara de forma confiable en móvil).
                this._flushSyncPendiente();
            }
        });
        // 🛡️ Respaldo para el caso de escritorio/cierre de pestaña directo:
        // 'pagehide' dispara igual con navegación normal y con bfcache (a
        // diferencia de 'unload'), así que es seguro usarlo junto con
        // visibilitychange sin arriesgar duplicar nada -- _ejecutarSyncPendiente
        // ya borra el timer pendiente antes de subir, así que un flush que
        // ya se disparó por visibilitychange simplemente no encuentra nada
        // que hacer aquí.
        window.addEventListener('pagehide', () => this._flushSyncPendiente());
        window.addEventListener('online', () => { this.vaciarOutbox('online').catch(() => {}); this.verificarCambiosRemotosLigero('online'); });
        // 📮 Reintento de la cola de salida: al abrir la app y cada 30 s mientras haya algo pendiente.
        setTimeout(() => this.vaciarOutbox('inicio').catch(() => {}), 3000);
        setInterval(() => { if (this._outboxTotal() > 0) this.vaciarOutbox('intervalo').catch(() => {}); }, 30 * 1000);
        // Red de seguridad: cada 2 min (y solo con la pestaña visible) se lee UN documento.
        // Antes era una descarga completa de todas las tablas cada 60 segundos. La diferencia
        // de costo entre 2 y 10 minutos es insignificante (lectura de 1 documento), así que se
        // deja en 2 min para acotar al máximo la ventana de desfase ante un aviso en tiempo
        // real perdido, sin impacto real en el consumo de Firebase.
        setInterval(() => {
            if (!document.hidden) this.verificarCambiosRemotosLigero('intervalo');
        }, 2 * 60 * 1000);
    }
};

window.StorageService = StorageService;
