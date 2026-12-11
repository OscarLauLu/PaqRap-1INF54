import React, { useEffect, useRef, useState } from 'react';
import { Sidebar } from './components/layout/Sidebar';
import { Header } from './components/layout/Header';
import { MapaOperaciones } from './components/mapa/MapaOperaciones';
import { RightPanel } from './components/panel/RightPanel';
import { RegistroPage } from './components/registro/RegistroPage';
import { ConfiguracionPage } from './components/configuracion/ConfiguracionPage';
import { ReportePage } from './components/reportes/ReportePage';
import { AlertaColapso } from './components/simulacion/AlertaColapso';
import { useEventosSistema } from './hooks/useEventosSistema';
import { useHistorialAverias } from './hooks/useHistorialAverias';
import { useRefrigerios } from './hooks/useRefrigerios';
import { Play, Pause, Square, ChevronLeft, ChevronRight, ChevronUp, ChevronDown } from 'lucide-react';
import { setBackend } from './api/client';
import { simulacionApi } from './api/simulacionApi';
import { FILTROS_VACIOS, type FiltrosPanel } from './hooks/filtros';

import { useAlmacenes } from './hooks/useAlmacenes';
import { useSimulacion } from './hooks/useSimulacion';
import { useFlota } from './hooks/useFlota';
import { useMapaOperaciones } from './hooks/useMapaOperaciones';
import { useMetricas } from './hooks/useMetricas';
import { usePersistente } from './hooks/usePersistente';
import { NOMBRE_ESCENARIO, esEscenario } from './types/escenarios';
import type { Escenario } from './types/escenarios';
import type { BloqueoVial, RelojSimuladoData, Ubicacion } from './types';
import { bloqueosApi } from './api/bloqueosApi';
import { rutasApi } from './api/rutasApi';
import type { RutaApi } from './api/rutasApi';
import type { RutaMapa } from './components/mapa/MapaOperaciones';
import { parsearFechaLocal } from './utils/fechaLocal';
import { generarReporteDiario } from './utils/reportesDiarios';

type Seccion = 'registro' | 'configuracion' | 'simulacion' | 'reportes';

// Estilo de los botones de control de la simulación (▶ ⏸ ■)
const botonControl =
  'w-11 h-9 flex items-center justify-center rounded-md border border-brand-500 bg-white text-ink-900 hover:bg-brand-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed';

export const App: React.FC = () => {
  const [activeSection, setActiveSection] = useState<Seccion>('configuracion');
  const [speed, setSpeed] = useState('1');

  useEffect(() => {
    try {
      localStorage.removeItem('paqrap.activeSection');
    } catch {
      // ignorar
    }
  }, []);

  const [filtros, setFiltros] = useState<FiltrosPanel>(FILTROS_VACIOS);

  // Cada 2 s: el stock baja en cuanto sale un vehículo y el semáforo del almacén debe verse al momento
  const { almacenes } = useAlmacenes(2000);
  const {
    reloj,
    iniciar,
    detener,
    finalizarSimulacion,
    estaPausada,
    cambiandoPausa,
    reanudar,
    alternarPausa,
  } = useSimulacion(1000);
  const { unidades, selectedUnidadCodigo, setSelectedUnidadCodigo } = useFlota(4000);
  const { pedidos, refresh: refrescarPedidos } = useMapaOperaciones(4000);
  const { metricas } = useMetricas(5000);
  const [selectedAlmacenCodigo, setSelectedAlmacenCodigo] = useState<string | null>(null);
  const [selectedPedidoCodigo, setSelectedPedidoCodigo] = useState<string | null>(null);
  const [selectedProductoId, setSelectedProductoId] = useState<string | null>(null);

  // Selección coordinada entre mapa y panel: al elegir un elemento se limpia el anterior,
  // y al volver a hacer clic en el mismo se quita la selección.
  const seleccionarUnidad = (codigo: string | null) => {
    if (!codigo || (selectedUnidadCodigo === codigo && !selectedPedidoCodigo)) {
      setSelectedUnidadCodigo(null);
      return;
    }
    setSelectedUnidadCodigo(codigo);
    setSelectedAlmacenCodigo(null);
    setSelectedPedidoCodigo(null);
    setSelectedProductoId(null);
    setPanelAbierto(true);
  };

  const seleccionarAlmacen = (codigo: string | null) => {
    if (!codigo || selectedAlmacenCodigo === codigo) {
      setSelectedAlmacenCodigo(null);
      return;
    }
    setSelectedAlmacenCodigo(codigo);
    setSelectedUnidadCodigo(null);
    setSelectedPedidoCodigo(null);
    setSelectedProductoId(null);
    setPanelAbierto(true);
  };

  const seleccionarPedido = (codigo: string | null) => {
    if (!codigo || (selectedPedidoCodigo === codigo && !selectedProductoId)) {
      setSelectedPedidoCodigo(null);
      setSelectedProductoId(null);
      return;
    }
    setSelectedPedidoCodigo(codigo);
    setSelectedProductoId(null);
    setSelectedUnidadCodigo(null);
    setSelectedAlmacenCodigo(null);
    setPanelAbierto(true);
  };

  const seleccionarProducto = (codPed: string, prodId: string, uCod?: string) => {
    if (selectedProductoId === prodId) {
      setSelectedPedidoCodigo(null);
      setSelectedProductoId(null);
      setSelectedUnidadCodigo(null);
      return;
    }
    setSelectedPedidoCodigo(codPed);
    setSelectedProductoId(prodId);
    setSelectedUnidadCodigo(uCod ?? null);
    setSelectedAlmacenCodigo(null);
  };

  // Reloj en tiempo real presente y tiempo transcurrido real (reloj de pared, C14-C15)
  const [relojReal, setRelojReal] = useState<Date>(() => new Date());
  const [tiempoInicioReal, setTiempoInicioReal] = useState<number>(() => Date.now());
  const [tiempoFinReal, setTiempoFinReal] = useState<number | null>(null);
  useEffect(() => {
    const t = setInterval(() => setRelojReal(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  // Reinicia el cronómetro real al arrancar una nueva simulación y lo congela al finalizar
  const inicioSimRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const inicio = reloj.instanteInicio;
    if (inicio && inicio !== inicioSimRef.current) {
      inicioSimRef.current = inicio;
      setTiempoInicioReal(Date.now());
      setTiempoFinReal(null);
    }
    const terminada =
      reloj.estadoEjecucion === 'FINALIZADA' ||
      reloj.estadoEjecucion === 'DETENIDA_POR_COLAPSO';
    if (terminada) {
      setTiempoFinReal((prev) => prev ?? Date.now());
    } else if (reloj.estadoEjecucion === 'EN_EJECUCION') {
      setTiempoFinReal(null);
    }
  }, [reloj.instanteInicio, reloj.estadoEjecucion]);

  const getTranscurridoReal = () => {
    const refFin = tiempoFinReal ?? relojReal.getTime();
    const seg = Math.max(0, Math.floor((refFin - tiempoInicioReal) / 1000));
    const h = Math.floor(seg / 3600);
    const min = Math.floor((seg % 3600) / 60);
    const s = seg % 60;
    if (h > 0) return `${h} h ${min} min`;
    return min > 0 ? `${min} min ${s} s` : `${s} s`;
  };

  // Indicadores Globales de Ocupación de Flota y Almacenes (Sí3)
  const totalCargaFlota = unidades.reduce((acc, u) => acc + (u.cargaActual || 0), 0);
  const totalCapacidadFlota = unidades.reduce((acc, u) => acc + (u.capacidadMaxima || 0), 0);
  const pctOcupacionFlota = totalCapacidadFlota > 0 ? Math.round((totalCargaFlota / totalCapacidadFlota) * 100) : 0;
  const semFlota = pctOcupacionFlota === 0 ? 'VACIO' : pctOcupacionFlota <= 50 ? 'VERDE' : pctOcupacionFlota <= 85 ? 'AMBAR' : 'ROJO';
  const semFlotaColor = semFlota === 'ROJO' ? '#EF4444' : semFlota === 'AMBAR' ? '#F59E0B' : semFlota === 'VERDE' ? '#22C55E' : '#9CA3AF';

  const almsIntermedios = almacenes.filter((a) => a.tipo !== 'CENTRAL');
  const stockTotalAlms = almsIntermedios.reduce((acc, a) => acc + (a.stockActual || 0), 0);
  const capTotalAlms = almsIntermedios.reduce((acc, a) => acc + (a.capacidadMaxima || 1000), 0);
  const pctOcupacionAlms = capTotalAlms > 0 ? Math.round((stockTotalAlms / capTotalAlms) * 100) : 0;
  const semAlms = pctOcupacionAlms === 0 ? 'VACIO' : pctOcupacionAlms <= 15 ? 'ROJO' : pctOcupacionAlms <= 50 ? 'AMBAR' : 'VERDE';
  const semAlmsColor = semAlms === 'ROJO' ? '#EF4444' : semAlms === 'AMBAR' ? '#F59E0B' : semAlms === 'VERDE' ? '#22C55E' : '#9CA3AF';

  // Bloqueos para dibujarlos en el mapa (el mapa solo muestra los que están activos ahora)
  const [bloqueos, setBloqueos] = useState<BloqueoVial[]>([]);
  useEffect(() => {
    let vivo = true;
    const cargar = () =>
      bloqueosApi
        .listar()
        .then((lista) => { if (vivo) setBloqueos(lista); })
        .catch(() => { /* si falla, se reintenta en la próxima consulta */ });
    cargar();
    const t = setInterval(cargar, 5000);
    return () => { vivo = false; clearInterval(t); };
  }, []);

  // Rutas planificadas para dibujarlas en el mapa
  const [rutasApiData, setRutasApiData] = useState<RutaApi[]>([]);
  useEffect(() => {
    let vivo = true;
    const cargar = () => rutasApi.listar().then((lista) => { if (vivo) setRutasApiData(lista); });
    cargar();
    const t = setInterval(cargar, 5000);
    return () => { vivo = false; clearInterval(t); };
  }, []);

  // Rutas vigentes = todas las que no están COMPLETADAS (incluye las REPLANIFICADAS, que son la misma
  // ruta con otra etiqueta). Si el planificador le encadenó varias a un vehículo, se dibuja la que está
  // en curso: la que sale primero. Es la que el motor está moviendo y la que define su carga actual.
  const salidaDe = (r: RutaApi) => parsearFechaLocal(r.fechaHoraGeneracion) ?? Number.MAX_SAFE_INTEGER;
  const rutaVigentePorUnidad = new Map<string, RutaApi>();
  for (const r of rutasApiData) {
    if (r.estado === 'COMPLETADA') continue;   // una ruta con todo entregado sigue vigente mientras regresa
    const actual = rutaVigentePorUnidad.get(r.unidadCodigo);
    const antes = actual && (salidaDe(r) < salidaDe(actual) || (salidaDe(r) === salidaDe(actual) && r.id < actual.id));
    if (!actual || antes) rutaVigentePorUnidad.set(r.unidadCodigo, r);
  }

  // Solo el tramo que falta recorrer de cada ruta.
  const mismaUbicacion = (a: Ubicacion, b: Ubicacion) => a.posX === b.posX && a.posY === b.posY;
  const rutasMapa: RutaMapa[] = Array.from(rutaVigentePorUnidad.values())
    .map((r): RutaMapa | null => {
      const unidad = unidades.find((u) => u.codigo === r.unidadCodigo);
      if (unidad?.estadoOperativo === 'AVERIADA') return null;

      const paradas = [...(r.paradas || [])].filter((p) => p.destino).sort((a, b) => a.orden - b.orden);
      const paradasPendientes = paradas.filter((p) => !p.entregada);
      const codigosPedidos: string[] = paradasPendientes
        .map((p) => p.codigoPedido)
        .filter((c): c is string => c !== undefined && c !== null);
      // Sin paradas pendientes el vehículo está regresando al almacén: su ruta se sigue mostrando
      const regresando = paradasPendientes.length === 0;

      // Si el backend envía el camino real se usa ese, porque refleja las calles que de verdad recorre
      const camino = r.camino ?? [];
      if (camino.length >= 2) {
        // Se ubica cada parada en el camino para separar lo ya recorrido de lo que falta
        let desde = 0;       // índice de la última parada ya entregada (o el almacén)
        let hasta = -1;      // índice de la próxima parada pendiente
        let buscarDesde = 0;
        // Horario de la ruta sobre el camino: el mapa calcula con él dónde va el vehículo en cada cuadro
        const salida = parsearFechaLocal(r.fechaHoraGeneracion);
        const horarioParadas: NonNullable<RutaMapa['horario']>['paradas'] = [];
        let horarioCompleto = salida !== null;
        // Ruta de rescate: si venía con alta holgura primero pasa por un almacén a dejar su carga,
        // luego va al punto de la avería y trasvasa (30 min)
        if (r.puntoDescarga) {
          const puntoDesc = r.puntoDescarga;
          const d = camino.findIndex((c, k) => k >= buscarDesde && mismaUbicacion(c, puntoDesc));
          const llegadaDesc = parsearFechaLocal(r.llegadaDescarga);
          if (d === -1 || llegadaDesc === null) horarioCompleto = false;
          else {
            horarioParadas.push({ idx: d, llegada: llegadaDesc, salida: llegadaDesc });
            buscarDesde = d;
          }
        }
        if (r.puntoTrasvase) {
          const punto = r.puntoTrasvase;
          const i = camino.findIndex((c, k) => k >= (r.puntoDescarga ? buscarDesde : 1) && mismaUbicacion(c, punto));
          const llegada = parsearFechaLocal(r.llegadaTrasvase);
          const fin = parsearFechaLocal(r.finTrasvase);
          if (i === -1 || llegada === null || fin === null) horarioCompleto = false;
          else {
            horarioParadas.push({ idx: i, llegada, salida: fin });
            buscarDesde = i;
          }
        }
        let giroPendiente = r.puntoDesvio;
        for (const p of paradas) {
          // Unidad replanificada en marcha: antes del nuevo destino pasa por la esquina donde giró
          if (giroPendiente && !p.entregada) {
            const giro = giroPendiente;
            giroPendiente = null;
            const g = camino.findIndex((c, k) => k >= buscarDesde && mismaUbicacion(c, giro));
            const hora = parsearFechaLocal(r.horaDesvio);
            if (g === -1 || hora === null) horarioCompleto = false;
            else {
              horarioParadas.push({ idx: g, llegada: hora, salida: hora });
              buscarDesde = g;
              desde = g;
            }
          }
          const i = camino.findIndex((c, k) => k >= buscarDesde && mismaUbicacion(c, p.destino));
          if (i === -1) { horarioCompleto = false; continue; }
          buscarDesde = i;
          if (p.entregada) desde = i;
          else if (hasta === -1) hasta = i;
          const llegada = parsearFechaLocal(p.horaEstimadaLlegada);
          if (llegada === null) { horarioCompleto = false; continue; }
          horarioParadas.push({ idx: i, llegada, salida: llegada + (p.tiempoServicioMin ?? 60) * 60_000 });
        }
        const retorno = parsearFechaLocal(r.horaLlegadaAlmacen) ?? undefined;
        const horario = horarioCompleto && salida !== null ? { salida, paradas: horarioParadas, retorno } : undefined;
        // Se arranca en la esquina más cercana al vehículo para no dibujar el tramo que ya pasó
        let inicio = desde;
        const tope = hasta === -1 ? camino.length - 1 : hasta;   // regresando: hasta el almacén
        if (unidad?.ubicacionActual && tope > desde) {
          let mejor = Infinity;
          for (let k = desde; k <= tope; k++) {
            const d = Math.abs(camino[k].posX - unidad.ubicacionActual.posX) + Math.abs(camino[k].posY - unidad.ubicacionActual.posY);
            if (d < mejor) { mejor = d; inicio = k; }
          }
        }
        const puntos = camino.slice(inicio);
        // caminoCompleto: el mapa anima al vehículo recorriendo este camino, para que no cruce manzanas en diagonal
        return puntos.length >= 2
          ? { unidadCodigo: r.unidadCodigo, puntos, codigosPedidos, esCamino: true, caminoCompleto: camino, horario, rescataA: r.rescataA ?? undefined }
          : null;
      }

      // Sin camino no se puede dibujar el regreso; el vehículo se ve en la posición que informa el backend
      if (regresando) return null;

      // Si no llegó camino, se une el vehículo con sus paradas pendientes para no perder la ruta
      const pendientes = paradasPendientes.map((p) => p.destino);
      const puntos = unidad?.ubicacionActual ? [unidad.ubicacionActual, ...pendientes] : pendientes;
      return puntos.length >= 2 ? { unidadCodigo: r.unidadCodigo, puntos, codigosPedidos } : null;
    })
    .filter((r): r is RutaMapa => r !== null);

  // Configuración elegida (se recuerda al recargar la página)
  const [escenarioSel, setEscenarioSel] = usePersistente<Escenario>('paqrap.escenarioSel', 'DIA_A_DIA', esEscenario);

  // Cada pantalla le habla a su propio backend: Registro y Operación día a día al de operación;
  // Configuración, Simulación 5D, Colapso y Reportes al de simulación
  const backend =
    activeSection === 'registro' || (activeSection === 'simulacion' && escenarioSel === 'DIA_A_DIA')
      ? 'operacion'
      : 'simulacion';
  setBackend(backend);

  // La Operación día a día usa la misma pantalla y los mismos controles que las simulaciones.
  // Diferencias: no tiene botón rojo Finalizar, su ■ solo la detiene (no lleva a Reportes,
  // que muestran las simulaciones) y su panel tiene menos tarjetas
  const esOperacion = escenarioSel === 'DIA_A_DIA';

  // Panel derecho de la simulación: se puede ocultar para que el mapa ocupe más espacio
  // Siempre arranca cerrado al entrar a la pantalla (el mapa se ve completo)
  const [panelAbierto, setPanelAbierto] = useState(false);

  // Solo en Operación día a día: pestaña rápida para agregar pedidos directo desde el mapa
  const [solicitudAbrirPedido, setSolicitudAbrirPedido] = useState(0);
  const [eligiendoUbicacionPedido, setEligiendoUbicacionPedido] = useState(false);
  const [ubicacionNuevoPedido, setUbicacionNuevoPedido] = useState<Ubicacion | null>(null);

  useEffect(() => {
    if (!esOperacion) setEligiendoUbicacionPedido(false);
  }, [esOperacion]);

  const abrirAgregarPedido = () => {
    setPanelAbierto(true);
    setSolicitudAbrirPedido((n) => n + 1);
  };

  const onPedidoRegistradoEnMapa = async (codigoPedido?: string) => {
    setEligiendoUbicacionPedido(false);
    setUbicacionNuevoPedido(null);
    await refrescarPedidos();
    if (codigoPedido) {
      setSelectedPedidoCodigo(codigoPedido);
      setSelectedProductoId(null);
      setSelectedUnidadCodigo(null);
      setSelectedAlmacenCodigo(null);
    }
  };

  // El backend de simulación tiene UN solo motor y sus datos pertenecen al ÚLTIMO escenario
  // que lo inició (5D o colapso). Recordamos cuál fue.
  const [escenarioMotor, setEscenarioMotor] = usePersistente<Escenario | null>(
    'paqrap.escenarioMotor',
    null,
    (v) => v === null || esEscenario(v),
  );

  const motorCorriendo = reloj.estadoEjecucion === 'EN_EJECUCION';
  // "Activo" = corriendo o en pausa: la simulación sigue viva y se puede reanudar o finalizar.
  const motorActivo = motorCorriendo || estaPausada;

  // Si el backend informa el escenario (campo "escenario" de /api/simulacion/reloj) se usa ese;
  // si no, se usa el que recordó este navegador.
  const escenarioBackend = (reloj as RelojSimuladoData & { escenario?: string | null }).escenario;
  const duenoDatos: Escenario | null = esEscenario(escenarioBackend) ? escenarioBackend : escenarioMotor;

  // Una pantalla de simulación solo muestra datos si son de SU escenario (5D o colapso).
  // La operación tiene su propio backend, así que nunca está "ocupada" por otro escenario.
  const sinDatos = backend !== 'operacion' && ((duenoDatos !== null && duenoDatos !== escenarioSel) || (motorActivo && duenoDatos === null));
  const ocupadoPor = duenoDatos ? NOMBRE_ESCENARIO[duenoDatos] : null;

  // Últimos 5 eventos del sistema (averías, rescates, bloqueos...) para el cuadro "Eventos" del panel,
  // y el historial de averías con la holgura de su carga
  const pantallaConDatos = activeSection === 'simulacion' && !sinDatos;
  const eventos = useEventosSistema(pantallaConDatos, `${backend}:${escenarioSel}`);
  const historialAverias = useHistorialAverias(pantallaConDatos, `${backend}:${escenarioSel}`);
  const refrigerios = useRefrigerios(pantallaConDatos, `${backend}:${escenarioSel}`);

  // Barra superior (tiempos, ▶ ⏸ ■ y velocidad): se puede ocultar, igual que los paneles laterales
  const [barraVisible, setBarraVisible] = usePersistente<boolean>('paqrap.barraSuperiorVisible', true, (v) => typeof v === 'boolean');

  // ---- Reporte diario automático de la Operación día a día (G09) ----
  // Cuando el día de la operación cambia, se genera solo el reporte del día que terminó.
  // Al detener la operación (■) se genera el del día en curso.
  const fechaOperacion = esOperacion && !sinDatos && reloj.instanteActual ? reloj.instanteActual.slice(0, 10) : '';
  const datosReporteRef = useRef({ metricas, rutas: rutasApiData });
  datosReporteRef.current = { metricas, rutas: rutasApiData };
  const ultimoDiaRef = useRef<string | null>(null);
  useEffect(() => {
    if (!fechaOperacion) return;
    const anterior = ultimoDiaRef.current;
    ultimoDiaRef.current = fechaOperacion;
    if (anterior && anterior !== fechaOperacion) {
      generarReporteDiario({ fecha: anterior, motivo: 'CAMBIO_DE_DIA', ...datosReporteRef.current });
    }
  }, [fechaOperacion]);

  const arrancar = async (escenario: Escenario) => {
    setEscenarioMotor(escenario);
    try {
      await iniciar(escenario);
      if (speed !== '1') {
        simulacionApi.cambiarVelocidad(Number(speed)).catch(() => {});
      }
    } catch {
      // El motor puede tardar en responder; el reloj se sigue consultando solo.
    }
  };

  // ⏸: corriendo → pausa; en pausa → reanuda (no finaliza la simulación).
  const pausarOReanudar = async () => {
    await alternarPausa();
  };

  const play = async () => {
    if (estaPausada) {
      await reanudar();
    } else {
      await arrancar(escenarioSel);
    }
  };

  // Finalizar: termina la simulación y lleva a la página de Reportes.
  const terminar = async () => {
    // Se espera como máximo 3 segundos a que el backend confirme que terminó;
    // pase lo que pase, después se va a Reportes para que el botón nunca parezca no responder
    await Promise.race([finalizarSimulacion(), new Promise((resolver) => setTimeout(resolver, 3000))]);
    setActiveSection('reportes');
  };

  // ■ en la operación diaria: la detiene y se queda en la pantalla (▶ la vuelve a iniciar)
  const detenerOperacion = async () => {
    // Reporte del día en curso al cerrar la operación
    if (fechaOperacion) generarReporteDiario({ fecha: fechaOperacion, motivo: 'CIERRE', ...datosReporteRef.current });
    try {
      await detener();
    } catch {
      // Si falla, el estado real lo trae el reloj en la próxima consulta.
    }
  };

  const irASimulacion = (escenario: Escenario) => {
    setEscenarioSel(escenario);
    setActiveSection('simulacion');
  };

  const formatFecha = (isoString: string) => {
    if (!isoString) return '';
    const date = new Date(isoString);
    return date.toLocaleString('es-PE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  // Tiempo transcurrido = instante actual − instante en que inició la simulación
  // Muestra segundos, minutos y horas para dar visibilidad inmediata del avance.
  const getTranscurrido = () => {
    if (!reloj.instanteActual || !reloj.instanteInicio) return '0 s';
    const ms = new Date(reloj.instanteActual).getTime() - new Date(reloj.instanteInicio).getTime();
    if (!Number.isFinite(ms) || ms < 0) return '0 s';
    const totalSeg = Math.floor(ms / 1000);
    const totalMin = Math.floor(totalSeg / 60);
    const horas = Math.floor(totalMin / 60);
    const minutos = totalMin % 60;
    const segundos = totalSeg % 60;
    if (horas > 0) {
      return minutos > 0 ? `${horas} h ${minutos} min` : `${horas} h`;
    }
    if (minutos > 0) {
      return segundos > 0 ? `${minutos} min ${segundos} s` : `${minutos} min`;
    }
    return `${segundos} s`;
  };

  const diaActual = reloj.diaSimulado || 1;

  const titulos: Record<Seccion, { title: string; subtitle?: string }> = {
    registro: { title: 'Registro', subtitle: 'Gestiona la información de pedidos, avería y bloqueos para la simulación' },
    configuracion: { title: 'Configuración de la simulación', subtitle: 'Parámetros previos a ejecutar la simulación' },
    simulacion: { title: NOMBRE_ESCENARIO[escenarioSel] },
    reportes: { title: 'Reporte de la simulación', subtitle: 'Resumen de desempeño de la última corrida ejecutada' },
  };

  return (
    <div className="flex min-h-screen bg-surface-50 text-ink-900">
      <Sidebar activeSection={activeSection} onSelectSection={(s) => setActiveSection(s as Seccion)} />

      <div className="flex-1 flex flex-col min-w-0">
        <Header
          onFinalizarSimulacion={terminar}
          totalAlertas={0}
          isSimulating={motorActivo && !sinDatos}
          userName="Operador PaqRap"
          title={titulos[activeSection]?.title ?? 'PAQRAP'}
          subtitle={titulos[activeSection]?.subtitle}
          showFinalizar={activeSection === 'simulacion' && !esOperacion}
        />

        {activeSection === 'registro' && <RegistroPage />}

        {activeSection === 'configuracion' && (
          <ConfiguracionPage
            onSimulacionIniciada={(e) => irASimulacion(e as Escenario)}
            // Si el branch de Figma eliminó las props viejas de ConfiguracionPage, solo pasamos esta.
            // Si TypeScript se queja luego por props faltantes, las agregaremos, pero usaremos la firma de Figma.
          />
        )}

        {activeSection === 'reportes' && <ReportePage />}

        {/* Una sola pantalla para la Operación día a día y para las simulaciones (5D y colapso) */}
        {activeSection === 'simulacion' && (
          <main className="flex-1 p-6 md:p-8 flex flex-col w-full h-[calc(100vh-72px)] overflow-hidden">
            {/* Barra oculta: solo queda la pestaña para volver a mostrarla */}
            {!barraVisible && (
              <div className="flex justify-end mb-2 -mt-3">
                <button
                  type="button"
                  onClick={() => setBarraVisible(true)}
                  title="Mostrar la barra de tiempos y controles"
                  aria-label="Mostrar la barra de tiempos y controles"
                  aria-expanded={false}
                  className="inline-flex items-center gap-1 rounded-b-md border border-t-0 border-line-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-ink-400 shadow-sm hover:text-brand-500"
                >
                  <ChevronDown size={14} /> Mostrar barra
                  {estaPausada && !sinDatos && <span className="ml-1 text-amber-600">· En pausa</span>}
                </button>
              </div>
            )}

            {/* Barra superior con los tiempos y los controles (los indicadores globales están sobre el mapa) */}
            {barraVisible && (
            <div className="flex flex-wrap justify-between items-center gap-3 mb-4 px-1 text-xs md:text-sm">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                {!esOperacion && (
                  <>
                    {/* Simulaciones (5D y Colapso): inicio elegido + 4 datos de tiempo (C12-C16).
                        No se presentan en Operación día a día según C12-C15. */}
                    <div className="text-ink-500 font-semibold" title="Fecha y hora de inicio elegidas al configurar la simulación">
                      Inicio: <span className="text-ink-900 font-bold ml-1">{sinDatos || !reloj.instanteInicio ? '--' : new Date(reloj.instanteInicio).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                    </div>

                    {/* 1. Momento simulado (C12) */}
                    <div className="text-ink-500 font-semibold">
                      Simulado: <span className="text-ink-900 font-bold ml-1">{sinDatos ? '--' : formatFecha(reloj.instanteActual)}</span>
                    </div>

                    {/* 2. Tiempo transcurrido simulado (C13) */}
                    <div className="flex items-center text-ink-500 font-semibold">
                      <ClockIcon className="w-4 h-4 mr-1 text-brand-500" /> Transc. sim.:
                      <span className="text-ink-900 font-bold ml-1">{sinDatos ? '--' : getTranscurrido()}</span>
                    </div>

                    <div className="text-ink-500 font-semibold">
                      Día: <span className="text-ink-900 font-bold ml-1">{diaActual}</span>
                    </div>

                    {/* 3. Momento actual real fecha-hora (C14) y 4. Tiempo transcurrido real (C15) */}
                    <div className="text-ink-500 font-semibold border-l border-gray-300 pl-4">
                      Actual: <span className="text-ink-900 font-bold ml-1">{relojReal.toLocaleDateString('es-PE')} {relojReal.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>

                    <div className="text-ink-500 font-semibold">
                      Transc. real: <span className="text-ink-900 font-bold ml-1">{getTranscurridoReal()}</span>
                    </div>
                  </>
                )}

                {/* Estados */}
                {esOperacion && motorCorriendo && (
                  <span className="flex items-center gap-1.5 rounded-full bg-green-50 border border-green-200 px-2.5 py-0.5 text-xs font-bold text-green-700">
                    <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse" aria-hidden="true" />
                    En vivo
                  </span>
                )}
                {estaPausada && !sinDatos && (
                  <span className="rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-xs font-bold text-amber-700">
                    En pausa
                  </span>
                )}
              </div>

              {/* Controles: ▶ ■ en operación y simulaciones; ⏸ y velocidad solo en simulaciones */}
              {(
                <div className="flex items-center gap-2">
                  {sinDatos && (
                    <span className="text-xs font-semibold text-amber-600 mr-2">
                      {motorActivo
                        ? `El motor de simulación está ocupado con ${ocupadoPor ?? 'otro escenario'}, por eso aquí no se muestran datos.`
                        : `Los datos actuales son de ${ocupadoPor ?? 'otra simulación'}, por eso aquí no se muestran. Presiona ▶ para iniciar.`}
                    </span>
                  )}
                  {/* ▶ Iniciar (sin simulación) o continuar (en pausa) */}
                  <button
                    onClick={play}
                    disabled={motorCorriendo || cambiandoPausa}
                    title={estaPausada ? 'Continuar simulación' : 'Iniciar simulación'}
                    aria-label={estaPausada ? 'Continuar simulación' : 'Iniciar simulación'}
                    className={botonControl}
                  >
                    <Play size={16} fill="currentColor" />
                  </button>

                  {/* ⏸ Pausa: solo en simulaciones; la operación día a día es en tiempo real y no se detiene */}
                  {!esOperacion && (
                    <button
                      onClick={pausarOReanudar}
                      disabled={!motorActivo || cambiandoPausa}
                      title={estaPausada ? 'En pausa: clic para continuar' : 'Pausar simulación'}
                      aria-label={estaPausada ? 'Continuar simulación' : 'Pausar simulación'}
                      aria-pressed={estaPausada}
                      className={`${botonControl} ${estaPausada ? 'bg-brand-100' : ''}`}
                    >
                      <Pause size={16} fill="currentColor" />
                    </button>
                  )}

                  {/* ■ Simulación: finaliza y lleva a Reportes · Operación diaria: solo la detiene */}
                  <button
                    onClick={esOperacion ? detenerOperacion : terminar}
                    disabled={!motorActivo}
                    title={esOperacion ? 'Detener la operación diaria' : 'Finalizar simulación'}
                    aria-label={esOperacion ? 'Detener la operación diaria' : 'Finalizar simulación'}
                    className={botonControl}
                  >
                    <Square size={16} fill="currentColor" />
                  </button>

                  {/* Velocidad: solo en simulaciones (la operación es en tiempo real, sin aceleración) */}
                  {!esOperacion && (() => {
                    const factorBase = escenarioSel === 'SIMULACION_5D' ? 150 : escenarioSel === 'COLAPSO_LOGISTICO' ? 50 : 1;
                    const factorEff = Math.round(factorBase * Number(speed));
                    const eqTexto = factorEff >= 60 ? `${(factorEff / 60).toFixed(1)} min` : `${factorEff} s`;
                    return (
                      <select
                        value={speed}
                        onChange={(e) => {
                          setSpeed(e.target.value);
                          // Multiplica la velocidad propia del escenario (5D base: 150×, Colapso base: 50×)
                          simulacionApi.cambiarVelocidad(Number(e.target.value)).catch(() => {});
                        }}
                        aria-label="Velocidad de la simulación"
                        title={`Velocidad: ${speed}× · Aceleración real: ${factorEff}× (1s real = ${eqTexto} sim)`}
                        className="h-9 bg-white border border-brand-500 text-ink-900 rounded-md px-2 text-sm font-bold outline-none"
                      >
                        <option value="0.5">0.5×</option>
                        <option value="1">1.0×</option>
                        <option value="2">2.0×</option>
                        <option value="5">5.0×</option>
                        <option value="10">10.0×</option>
                      </select>
                    );
                  })()}

                  {/* Ocultar la barra para que el mapa gane espacio */}
                  <button
                    type="button"
                    onClick={() => setBarraVisible(false)}
                    title="Ocultar la barra"
                    aria-label="Ocultar la barra de tiempos y controles"
                    aria-expanded={true}
                    className="w-7 h-9 flex items-center justify-center rounded-md text-ink-400 hover:text-brand-500 hover:bg-brand-50 transition-colors"
                  >
                    <ChevronUp size={16} />
                  </button>
                </div>
              )}
            </div>
            )}

            {/* El mapa mantiene su alto. Al abrir el panel, el mapa se achica (ya no se esconde
                detrás del panel), así siempre se puede recorrer toda la ciudad. */}
            <div className="flex-1 min-h-0">
              <div className="relative h-full overflow-hidden rounded-xl">
                <div className="absolute inset-0 flex">
                  {/* Mapa: se achica cuando el panel está abierto */}
                  <div
                    className={`h-full shrink-0 transition-[width] duration-300 ease-in-out ${
                      panelAbierto ? 'w-[calc(100%-21rem)] 2xl:w-[calc(100%-24rem)]' : 'w-full'
                    }`}
                  >
                    <MapaOperaciones
                      almacenes={almacenes}
                      unidades={sinDatos ? [] : unidades}
                      pedidos={sinDatos ? [] : pedidos}
                      bloqueos={sinDatos ? [] : bloqueos}
                      rutas={sinDatos ? [] : rutasMapa}
                      selectedUnidadCodigo={selectedUnidadCodigo}
                      onSelectUnidad={seleccionarUnidad}
                      selectedAlmacenCodigo={selectedAlmacenCodigo}
                      onSelectAlmacen={seleccionarAlmacen}
                      selectedPedidoCodigo={selectedPedidoCodigo}
                      onSelectPedido={seleccionarPedido}
                      escenario={NOMBRE_ESCENARIO[escenarioSel]}
                      pausado={estaPausada}
                      reloj={{
                        instanteActual: reloj.instanteActual,
                        factorAceleracion: reloj.factorAceleracion,
                        corriendo: reloj.estadoEjecucion === 'EN_EJECUCION',
                      }}
                      mostrarPorAtender={esOperacion}
                      filtros={filtros}
                      onAbrirAgregarPedido={esOperacion ? abrirAgregarPedido : undefined}
                      agregarPedidoAbierto={esOperacion && panelAbierto}
                      eligiendoUbicacion={esOperacion && eligiendoUbicacionPedido}
                      onElegirUbicacion={(ubic) => {
                        setUbicacionNuevoPedido(ubic);
                        setEligiendoUbicacionPedido(false);
                      }}
                      onCancelarElegirUbicacion={() => setEligiendoUbicacionPedido(false)}
                      ocupacionGlobal={{
                        flota: {
                          pct: pctOcupacionFlota,
                          color: semFlotaColor,
                          detalle: `Carga total de la flota: ${totalCargaFlota}/${totalCapacidadFlota} paquetes (${pctOcupacionFlota}%)`,
                        },
                        almacenes: {
                          pct: pctOcupacionAlms,
                          color: semAlmsColor,
                          detalle: `Stock total en almacenes intermedios: ${stockTotalAlms}/${capTotalAlms} u (${pctOcupacionAlms}%)`,
                        },
                      }}
                    />
                  </div>

                  {/* Panel derecho: 320 px; en pantallas grandes (≥ 1536 px) 368 px para que se lea mejor */}
                  <div className="w-80 2xl:w-[23rem] h-full shrink-0 ml-4" aria-hidden={!panelAbierto}>
                    <RightPanel
                      reloj={reloj}
                      almacenes={sinDatos ? [] : almacenes}
                      unidades={sinDatos ? [] : unidades}
                      pedidos={sinDatos ? [] : pedidos}
                      metricas={metricas}
                      selectedUnidadCodigo={selectedUnidadCodigo}
                      selectedAlmacenCodigo={selectedAlmacenCodigo}
                      selectedPedidoCodigo={selectedPedidoCodigo}
                      selectedProductoId={selectedProductoId}
                      onSelectUnidad={seleccionarUnidad}
                      onSelectAlmacen={seleccionarAlmacen}
                      onSelectPedido={seleccionarPedido}
                      onSelectProducto={seleccionarProducto}
                      rutas={rutasMapa}
                      rutasDetalle={sinDatos ? [] : rutasApiData}
                      modo={esOperacion ? 'operacion' : 'simulacion'}
                      filtros={filtros}
                      onCambiarFiltros={setFiltros}
                      eventos={sinDatos ? [] : eventos}
                      historialAverias={sinDatos ? [] : historialAverias}
                      refrigerios={sinDatos ? [] : refrigerios}
                      solicitudAbrirPedido={solicitudAbrirPedido}
                      ubicacionNuevoPedido={ubicacionNuevoPedido}
                      eligiendoUbicacionPedido={eligiendoUbicacionPedido}
                      onAlternarElegirUbicacionPedido={() => setEligiendoUbicacionPedido((v) => !v)}
                      onPedidoRegistrado={onPedidoRegistradoEnMapa}
                    />
                  </div>
                </div>

                {/* Pestaña discreta: entre el mapa y el panel (abierto) o en el borde derecho (cerrado) */}
                <button
                  onClick={() => setPanelAbierto(!panelAbierto)}
                  title={panelAbierto ? 'Ocultar panel' : 'Mostrar panel'}
                  aria-label={panelAbierto ? 'Ocultar panel lateral' : 'Mostrar panel lateral'}
                  aria-expanded={panelAbierto}
                  className={`absolute top-1/2 -translate-y-1/2 z-30 w-4 h-14 flex items-center justify-center rounded-l-md bg-white border border-r-0 border-line-200 text-ink-400 hover:text-brand-500 shadow-sm transition-[right,color] duration-300 ease-in-out ${
                    panelAbierto ? 'right-80 2xl:right-[23rem]' : 'right-0'
                  }`}
                >
                  {panelAbierto ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
                </button>
              </div>
            </div>
          </main>
        )}

        {/* Ventana de emergencia de colapso logístico: modal rojo al centro, solo en la simulación de colapso */}
        <AlertaColapso
          metricas={metricas}
          detenidaPorColapso={reloj.estadoEjecucion === 'DETENIDA_POR_COLAPSO'}
          visible={activeSection === 'simulacion' && escenarioSel === 'COLAPSO_LOGISTICO'}
          onVerReporte={() => setActiveSection('reportes')}
        />
      </div>
    </div>
  );
};

const ClockIcon = ({ className }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>
);

export default App;
