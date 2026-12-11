import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, AlertTriangle, CheckCircle2, ClipboardList, Car as CarIcon, Siren, Wrench, Save, Loader2, Package, PackagePlus } from 'lucide-react';
import { RelojSimuladoData, Almacen, UnidadTransporte, Pedido, MetricasSimulacion, ESTADO_PEDIDO_LABEL, type Ubicacion } from '../../types';
import type { TipoAveria } from '../../types/registro';
import { averiasApi } from '../../api/averiasApi';
import { formatFechaHora, parseUbicacion } from '../registro/utils';
import { Eye, EyeOff, Layers } from 'lucide-react';
import { Bodega, VehiculoRealista } from '../mapa/IconosMapa';
import { FILTROS_VACIOS, alternarCapa, capaAlmacen, nivelSemaforoAlmacen, type CapaMapa, type FiltrosPanel } from '../../hooks/filtros';
import { ListaUnidadesPanel } from './ListaUnidadesPanel';
import { ListaAlmacenesPanel } from './ListaAlmacenesPanel';
import { ListaEnviosPanel } from './ListaEnviosPanel';
import { rutasApi, type RutaApi } from '../../api/rutasApi';
import { parsearFechaLocal } from '../../utils/fechaLocal';
import { EventosPanel } from './EventosPanel';
import { HistorialAveriasPanel } from './HistorialAveriasPanel';
import type { AveriaHistorial, EventoSistema, RefrigerioEnCurso } from '../../api/simulacionApi';
import { requiereAtencion } from '../../hooks/useHistorialAverias';
import { Coffee, History, Radio } from 'lucide-react';
import { RefrigeriosPanel } from './RefrigeriosPanel';
import { RegistrarPedidoPanel } from './RegistrarPedidoPanel';

const TIPOS_AVERIA: { valor: TipoAveria; etiqueta: string }[] = [
  { valor: 'TIPO_1', etiqueta: 'Tipo 1 — 2 h en el lugar' },
  { valor: 'TIPO_2', etiqueta: 'Tipo 2 — hasta cambio de turno' },
  { valor: 'TIPO_3', etiqueta: 'Tipo 3 — ≥ 2 días' },
];

const selectBase =
  'w-full rounded-lg border border-(--color-ink-300) bg-white px-3 py-2 text-sm text-(--color-ink-900) outline-none focus:border-(--color-brand-500) focus:ring-2 focus:ring-(--color-brand-100) disabled:bg-gray-100';

/** Pestañas del panel: cada tarjeta vive en una sola */
type Pestana = 'ahora' | 'pedidos' | 'flota' | 'almacenes' | 'mas';

const TABS: { id: Pestana; etiqueta: string }[] = [
  { id: 'ahora', etiqueta: 'Ahora' },
  { id: 'pedidos', etiqueta: 'Pedidos' },
  { id: 'flota', etiqueta: 'Flota' },
  { id: 'almacenes', etiqueta: 'Almacenes' },
  { id: 'mas', etiqueta: 'Más' },
];

/** A qué pestaña pertenece cada tarjeta (sirve para los KPIs y para saltar desde el mapa) */
const PESTANA_DE: Record<string, Pestana> = {
  riesgo: 'ahora',
  averias: 'ahora',
  eventos: 'ahora',
  'nuevo-pedido': 'pedidos',
  resumen: 'pedidos',
  envios: 'pedidos',
  vehiculos: 'flota',
  refrigerio: 'flota',
  almacenes: 'almacenes',
  mapa: 'mas',
  costo: 'mas',
};

interface RightPanelProps {
  // Se mantiene en la interfaz por compatibilidad con App.tsx; la fecha simulada ya se muestra
  // en la barra superior de la pantalla, por eso el panel ya no la repite.
  reloj: RelojSimuladoData;
  almacenes: Almacen[];
  unidades: UnidadTransporte[];
  pedidos: Pedido[];
  metricas: MetricasSimulacion;
  selectedUnidadCodigo: string | null;
  selectedAlmacenCodigo?: string | null;
  selectedPedidoCodigo?: string | null;
  selectedProductoId?: string | null;
  onSelectUnidad?: (codigo: string) => void;
  onSelectAlmacen?: (codigo: string) => void;
  onSelectPedido?: (codigo: string) => void;
  onSelectProducto?: (codigoPedido: string, productoId: string, unidadCodigo?: string) => void;
  rutas?: Array<{ unidadCodigo: string; codigosPedidos?: string[] }>;
  /** Rutas completas del backend (paradas y cantidades) para la tarjeta de envíos */
  rutasDetalle?: RutaApi[];
  filtros?: FiltrosPanel;
  onCambiarFiltros?: (filtros: FiltrosPanel) => void;
  /**
   * 'operacion': panel de la Operación día a día (incluye "Agregar pedido").
   * 'simulacion' (por defecto): sin la tarjeta de agregar pedido.
   */
  modo?: 'operacion' | 'simulacion';
  /** Últimos 5 eventos del sistema, más reciente primero (cuadro "Eventos") */
  eventos?: EventoSistema[];
  /** Averías ocurridas con la holgura de su carga */
  historialAverias?: AveriaHistorial[];
  /** Conductores en refrigerio ahora */
  refrigerios?: RefrigerioEnCurso[];
  /** Solo en operación diaria: pestaña/tarjeta rápida para agregar pedidos desde el mapa */
  solicitudAbrirPedido?: number;
  ubicacionNuevoPedido?: Ubicacion | null;
  eligiendoUbicacionPedido?: boolean;
  onAlternarElegirUbicacionPedido?: () => void;
  onPedidoRegistrado?: (codigoPedido?: string) => void;
}

/** Tipos de vehículo que se pueden mostrar u ocultar en el mapa */
// Mismos colores e íconos que usa el mapa, para que panel y mapa se lean igual
const CAPAS_VEHICULO: { capa: CapaMapa; etiqueta: string; tipo: string; color: string }[] = [
  { capa: 'Auto', etiqueta: 'Autos', tipo: 'Auto', color: '#2563EB' },
  { capa: 'Moto', etiqueta: 'Motos', tipo: 'Moto', color: '#9333EA' },
  { capa: 'Bicicleta', etiqueta: 'Bicicletas', tipo: 'Bicicleta', color: '#EC4899' },
];

/** Datos del almacén igual que en el mapa: nombre corto, letra y color */
const datosAlmacen = (a: Almacen) => {
  if (a.tipo === 'CENTRAL') return { nombre: 'Central', letra: 'C', color: '#EA580C' };
  const esNorte = /n[-\s]?o/i.test(a.nombre) || a.nombre.toLowerCase().includes('norte');
  return esNorte ? { nombre: 'Norte', letra: 'N', color: '#0891B2' } : { nombre: 'Este', letra: 'E', color: '#4F46E5' };
};

/** Ícono del vehículo tal como se dibuja en el mapa (visto desde arriba) */
const MiniVehiculo: React.FC<{ tipo: string; color: string }> = ({ tipo, color }) => (
  <svg viewBox="-20 -20 40 40" className="w-5 h-5 shrink-0" aria-hidden="true">
    <VehiculoRealista tipo={tipo} color={color} />
  </svg>
);

/** Ícono del almacén tal como se dibuja en el mapa (bodega con su letra) */
const MiniBodega: React.FC<{ letra: string; color: string }> = ({ letra, color }) => (
  <svg viewBox="-19 -19 46 46" className="w-5 h-5 shrink-0" aria-hidden="true">
    <Bodega color={color} letra={letra} />
  </svg>
);

/**
 * Fila de una capa. El ojito es el control:
 * - visible: ojo gris suave (no distrae)
 * - oculto: ojo tachado en color, y la fila se atenúa, así se nota de un vistazo qué se apagó
 */
const FilaCapa: React.FC<{ etiqueta: string; detalle?: string; icono: React.ReactNode; visible: boolean; onAlternar: () => void }> = ({
  etiqueta, detalle, icono, visible, onAlternar,
}) => (
  <div className="group flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-gray-50 transition-colors">
    <span className={`transition-opacity ${visible ? '' : 'opacity-35 grayscale'}`}>{icono}</span>
    <span className={`flex-1 min-w-0 truncate text-[13px] font-semibold ${visible ? 'text-(--color-ink-900)' : 'text-(--color-ink-500)'}`}>
      {etiqueta}
    </span>
    {detalle && <span className="text-[11px] text-(--color-ink-500) shrink-0">{detalle}</span>}
    <button
      type="button"
      onClick={onAlternar}
      aria-pressed={visible}
      aria-label={visible ? `Ocultar ${etiqueta} del mapa` : `Mostrar ${etiqueta} en el mapa`}
      title={visible ? `Ocultar ${etiqueta} del mapa` : `Mostrar ${etiqueta} en el mapa`}
      className={`shrink-0 rounded p-0.5 transition-colors ${
        visible
          ? 'text-(--color-ink-400) group-hover:text-(--color-ink-500) hover:bg-gray-100'
          : 'text-(--color-brand-500) bg-(--color-brand-50) hover:bg-(--color-brand-100)'
      }`}
    >
      {visible ? <Eye size={14} /> : <EyeOff size={14} />}
    </button>
  </div>
);

/** Título de una columna */
const TituloGrupo: React.FC<{ titulo: string }> = ({ titulo }) => (
  <div className="px-1.5 pb-1 border-b border-gray-100 text-xs font-bold uppercase tracking-wide text-(--color-ink-500)">{titulo}</div>
);

/**
 * Tarjeta del panel: todas comparten el mismo encabezado (ícono azul + título en negrita + flecha).
 * Abierta: borde azul suave y encabezado celeste, para saber cuál estás viendo.
 * "extra" se muestra a la derecha del título (por ejemplo, el enlace "Ver todo").
 */
type TonoInsignia = 'rojo' | 'ambar' | 'verde' | 'gris';
const CLASE_INSIGNIA: Record<TonoInsignia, string> = {
  rojo: 'bg-red-100 text-red-700',
  ambar: 'bg-amber-100 text-amber-700',
  verde: 'bg-green-100 text-green-700',
  gris: 'bg-gray-100 text-gray-600',
};

const Tarjeta: React.FC<{
  titulo: string;
  Icono: React.ElementType;
  abierta: boolean;
  onToggle: () => void;
  extra?: React.ReactNode;
  /** Id para poder llevar al usuario a esta tarjeta desde la franja de alertas */
  id?: string;
  /** Dato clave a la vista aunque la tarjeta esté cerrada (se pone rojo o ámbar si algo va mal) */
  insignia?: { texto: string; tono: TonoInsignia };
  children: React.ReactNode;
}> = ({ titulo, Icono, abierta, onToggle, extra, id, insignia, children }) => (
  <div
    id={id}
    className={`scroll-mt-2 rounded-xl border bg-white shadow-sm overflow-hidden transition-colors ${
      abierta ? 'border-(--color-brand-500)/40' : 'border-(--color-line-200)'
    }`}
  >
    <div className={`flex items-center gap-2 pr-3 transition-colors ${abierta ? 'bg-(--color-brand-50)' : 'hover:bg-gray-50'}`}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={abierta}
        className="flex-1 min-w-0 flex items-center gap-2 pl-4 py-3 text-left"
      >
        <Icono size={16} className="text-(--color-brand-500) shrink-0" />
        <span className="flex-1 min-w-0 truncate text-sm font-bold text-(--color-ink-900)">{titulo}</span>
        {insignia && (
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${CLASE_INSIGNIA[insignia.tono]}`}>
            {insignia.texto}
          </span>
        )}
      </button>
      {extra}
      <button type="button" onClick={onToggle} aria-label={abierta ? `Cerrar ${titulo}` : `Abrir ${titulo}`} className="shrink-0 p-0.5">
        {abierta ? <ChevronUp size={18} className="text-(--color-brand-500)" /> : <ChevronDown size={18} className="text-(--color-ink-500)" />}
      </button>
    </div>
    {abierta && <div className="px-4 pt-3 pb-4">{children}</div>}
  </div>
);

/** Ícono "S/" (la operación es en soles; el ícono de dólar no corresponde) */
const IconoSoles: React.FC<{ size?: number; className?: string }> = ({ size = 16, className = '' }) => (
  <span
    className={`inline-flex items-center justify-center font-extrabold leading-none shrink-0 ${className}`}
    style={{ width: size, height: size, fontSize: size * 0.68 }}
    aria-hidden="true"
  >
    S/
  </span>
);

// Costo por km de cada tipo de vehículo (enunciado): auto S/ 8, moto S/ 6, bicicleta S/ 3
const COSTO_KM: Record<string, number> = { Auto: 8, Moto: 6, Bicicleta: 3 };

// Criticidad de los pedidos (mismos colores que los pines del mapa)
const CRITICIDAD = [
  { valor: 'VERDE', texto: 'A tiempo', color: '#22B957' },
  { valor: 'AMBAR', texto: 'En riesgo', color: '#F5B900' },
  { valor: 'ROJO', texto: 'Crítico', color: '#E53935' },
];

/** Lee el primer campo con valor entre varios nombres posibles (el backend puede llamarlos distinto) */
const campo = (obj: object, nombres: string[]): unknown => {
  const o = obj as Record<string, unknown>;
  for (const n of nombres) if (o[n] !== undefined && o[n] !== null && o[n] !== '') return o[n];
  return undefined;
};

const formatSoles = (valor: number) => `S/ ${valor.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "quedan 2 h 10 min" en corto: "2 h 10 m"; negativo = vencido */
const textoHolgura = (min?: number | null) => {
  if (min === null || min === undefined) return null;
  if (min < 0) return 'vencido';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h} h ${m} m` : `${m} min`;
};

/** "2026-09-01T08:30:00" → "08:30" (la hora tal como la manda el simulador) */
const horaCorta = (iso?: string | null) => (iso && iso.length >= 16 ? iso.slice(11, 16) : '');

/** Quién lleva un pedido pendiente y cuándo llegaría (sale de las paradas aún no entregadas de las rutas) */
interface InfoEnvio {
  unidades: string[];
  salidaTxt: string;
  llegadaMs: number | null;
  llegadaTxt: string;
}

export const RightPanel: React.FC<RightPanelProps> = ({
  reloj,
  almacenes,
  unidades,
  pedidos,
  metricas,
  selectedUnidadCodigo,
  selectedAlmacenCodigo = null,
  selectedPedidoCodigo = null,
  selectedProductoId = null,
  onSelectUnidad = () => {},
  onSelectAlmacen = () => {},
  onSelectPedido = () => {},
  onSelectProducto = () => {},
  rutas = [],
  rutasDetalle,
  filtros: filtrosProp,
  onCambiarFiltros,
  modo = 'simulacion',
  eventos = [],
  historialAverias = [],
  refrigerios = [],
  solicitudAbrirPedido = 0,
  ubicacionNuevoPedido = null,
  eligiendoUbicacionPedido = false,
  onAlternarElegirUbicacionPedido,
  onPedidoRegistrado,
}) => {
  // Pestaña activa y tarjetas abiertas (pueden ser varias dentro de cada pestaña).
  // Al inicio todas cerradas (commit 8452bb9). "Agregar pedido" se abre con el botón del mapa o desde su pestaña.
  const [pestana, setPestana] = useState<Pestana>('ahora');
  const [abiertas, setAbiertas] = useState<Set<string>>(() => new Set());

  // Abre una tarjeta (sin cerrarla si ya estaba abierta)
  const abrir = (clave: string) =>
    setAbiertas((prev) => (prev.has(clave) ? prev : new Set(prev).add(clave)));

  // Abre la tarjeta indicada, cambia a su pestaña y se desplaza hasta ella
  const irATarjeta = (clave: string) => {
    setPestana(PESTANA_DE[clave] ?? 'ahora');
    abrir(clave);
    setTimeout(() => document.getElementById(`tarjeta-${clave}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  };

  // Cuando el usuario hace clic en el botón "Agregar pedido" del mapa, abre la tarjeta y se desplaza a ella
  useEffect(() => {
    if (solicitudAbrirPedido <= 0) return;
    setPestana('pedidos');
    setAbiertas((prev) => new Set(prev).add('nuevo-pedido'));
    const t = window.setTimeout(() => {
      document.getElementById('tarjeta-nuevo-pedido')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(t);
  }, [solicitudAbrirPedido]);

  // Vinculación bi-direccional mapa -> panel (F01 y F05): al seleccionar una UT o almacén en el mapa,
  // se abre su tarjeta. Si estás en "Ahora" (registrando una avería, por ejemplo) no te saca de ahí.
  useEffect(() => {
    if (!selectedUnidadCodigo || selectedPedidoCodigo) return;
    abrir('vehiculos');
    setPestana((p) => (p === 'ahora' ? p : 'flota'));
  }, [selectedUnidadCodigo, selectedPedidoCodigo]);

  useEffect(() => {
    if (!selectedAlmacenCodigo) return;
    setPestana((p) => (p === 'ahora' ? p : 'almacenes'));
  }, [selectedAlmacenCodigo]);

  // Al elegir un pedido solo se abre su tarjeta de envíos; no se cambia de pestaña
  // porque el clic suele venir de una lista del propio panel.
  useEffect(() => {
    if (!selectedPedidoCodigo) return;
    abrir('envios');
  }, [selectedPedidoCodigo]);

  const [filtrosLocal, setFiltrosLocal] = useState<FiltrosPanel>(FILTROS_VACIOS);
  const filtros = filtrosProp ?? filtrosLocal;
  const setFiltros = (f: FiltrosPanel) => (onCambiarFiltros ? onCambiarFiltros(f) : setFiltrosLocal(f));
  const visible = (capa: CapaMapa) => !filtros.ocultos.includes(capa);
  const nOcultos = filtros.ocultos.length;

  // --- Registro de avería durante la simulación ---
  const [unidadAveria, setUnidadAveria] = useState('');
  const [tipoAveria, setTipoAveria] = useState<TipoAveria>('TIPO_1');
  const [registrandoAveria, setRegistrandoAveria] = useState(false);
  const [avisoAveria, setAvisoAveria] = useState<{ ok: boolean; texto: string } | null>(null);
  const [verHistorial, setVerHistorial] = useState(true);

  // Unidades que se pueden averiar: activas y que todavía no estén averiadas
  const unidadesAveriables = unidades
    .filter((u) => u.activo && u.estadoOperativo !== 'AVERIADA')
    .sort((a, b) => a.codigo.localeCompare(b.codigo, undefined, { numeric: true }));

  // Si el usuario selecciona una unidad (en el mapa o en la lista), queda lista para averiar
  useEffect(() => {
    if (!selectedUnidadCodigo) return;
    const u = unidades.find((x) => x.codigo === selectedUnidadCodigo);
    if (u && u.activo && u.estadoOperativo !== 'AVERIADA') {
      setUnidadAveria(u.codigo);
      setAvisoAveria(null);
    }
    // Solo cuando cambia la selección: si dependiera de "unidades" pisaría lo que el usuario eligió en el select
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedUnidadCodigo]);

  // Botón 🔧 de la lista de unidades: abre "Averías" con esa unidad ya elegida
  const averiarUnidad = (codigo: string) => {
    setUnidadAveria(codigo);
    setAvisoAveria(null);
    irATarjeta('averias');
  };

  const registrarAveria = async () => {
    if (!unidadAveria) {
      setAvisoAveria({ ok: false, texto: 'Elige la unidad averiada.' });
      return;
    }
    const unidad = unidades.find((u) => u.codigo === unidadAveria);
    if (!unidad || !unidad.activo) {
      setAvisoAveria({ ok: false, texto: `No existe una unidad activa con el código ${unidadAveria}.` });
      return;
    }
    if (unidad.estadoOperativo === 'AVERIADA') {
      setAvisoAveria({ ok: false, texto: `La unidad ${unidad.codigo} ya está averiada.` });
      return;
    }
    // La avería ocurre donde está la unidad en este momento de la simulación
    const ubic = unidad.ubicacionActual
      ? parseUbicacion(`(${unidad.ubicacionActual.posX},${unidad.ubicacionActual.posY})`)
      : null;
    if (!ubic) {
      setAvisoAveria({ ok: false, texto: 'No se conoce la ubicación actual de la unidad.' });
      return;
    }

    setRegistrandoAveria(true);
    setAvisoAveria(null);
    try {
      const registrada = await averiasApi.registrar({ idUnidad: unidad.codigo, ubicacion: ubic, tipo: tipoAveria });
      setAvisoAveria({
        ok: true,
        texto: registrada.horaReincorporacion
          ? `Avería registrada en ${unidad.codigo}. Vuelve el ${formatFechaHora(registrada.horaReincorporacion)}.`
          : `Avería registrada en ${unidad.codigo}.`,
      });
      setUnidadAveria('');
      setTipoAveria('TIPO_1');
    } catch {
      setAvisoAveria({ ok: false, texto: 'No se pudo registrar la avería. Inténtalo de nuevo.' });
    } finally {
      setRegistrandoAveria(false);
    }
  };

  // Rutas: las que manda el padre o, si no llegan, las consulta el propio panel cada 5 s
  const hayRutasDetalle = !!rutasDetalle && rutasDetalle.length > 0;
  const [rutasPropias, setRutasPropias] = useState<RutaApi[]>([]);
  useEffect(() => {
    if (hayRutasDetalle) return;
    let vivo = true;
    const cargar = () => rutasApi.listar().then((lista) => { if (vivo) setRutasPropias(lista); });
    cargar();
    const t = setInterval(cargar, 5000);
    return () => { vivo = false; clearInterval(t); };
  }, [hayRutasDetalle]);
  const rutasFuente: RutaApi[] = hayRutasDetalle ? (rutasDetalle as RutaApi[]) : rutasPropias;

  // Por pedido pendiente: vehículo(s) que lo llevan, hora de salida y hora de llegada estimada
  const envioDePedido = useMemo(() => {
    const m = new Map<string, InfoEnvio>();
    rutasFuente.forEach((r) => {
      if (r.estado === 'COMPLETADA') return;
      const salidaTxt = horaCorta(r.fechaHoraGeneracion);
      (r.paradas || []).forEach((par) => {
        if (par.entregada || !par.codigoPedido) return;
        const llegadaMs = parsearFechaLocal(par.horaEstimadaLlegada);
        const llegadaTxt = horaCorta(par.horaEstimadaLlegada);
        const prev = m.get(par.codigoPedido);
        if (!prev) {
          m.set(par.codigoPedido, { unidades: [r.unidadCodigo], salidaTxt, llegadaMs, llegadaTxt });
          return;
        }
        if (!prev.unidades.includes(r.unidadCodigo)) prev.unidades.push(r.unidadCodigo);
        // Un pedido repartido en varias unidades queda completo cuando llega la última
        if (llegadaMs !== null && (prev.llegadaMs === null || llegadaMs > prev.llegadaMs)) {
          prev.llegadaMs = llegadaMs;
          prev.llegadaTxt = llegadaTxt;
        }
        if (salidaTxt && (!prev.salidaTxt || salidaTxt < prev.salidaTxt)) prev.salidaTxt = salidaTxt;
      });
    });
    return m;
  }, [rutasFuente]);

  // Códigos conocidos, para volver clicables los que aparecen en los mensajes de eventos
  const unidadPorCodigo = useMemo(() => new Map(unidades.map((u) => [u.codigo, u])), [unidades]);
  const codigosUnidades = useMemo(() => new Set(unidades.map((u) => u.codigo)), [unidades]);
  const codigosPedidos = useMemo(() => new Set(pedidos.map((p) => p.codigo)), [pedidos]);

  const toggleSection = (section: string) => {
    setAbiertas((prev) => {
      const sig = new Set(prev);
      if (sig.has(section)) sig.delete(section);
      else sig.add(section);
      return sig;
    });
  };

  const autos = unidades.filter(u => u.tipoNombre === 'Auto');
  const motos = unidades.filter(u => u.tipoNombre === 'Moto');
  const bicis = unidades.filter(u => u.tipoNombre === 'Bicicleta');

  const getCounts = (list: UnidadTransporte[]) => ({
    disp: list.filter(u => u.estadoOperativo === 'DISPONIBLE').length,
    ruta: list.filter(u => u.estadoOperativo === 'EN_RUTA').length,
    ave: list.filter(u => u.estadoOperativo === 'AVERIADA' || u.estadoOperativo === 'EN_MANTENIMIENTO').length,
    refrigerio: list.filter(u => u.estadoOperativo === 'EN_REFRIGERIO').length,
    tot: list.length,
  });

  const aCount = getCounts(autos);
  const mCount = getCounts(motos);
  const bCount = getCounts(bicis);

  const totalPedidos = pedidos.length;
  const entregados = pedidos.filter(p => p.estado === 'ENTREGADO').length;
  const enRuta = pedidos.filter(p => p.estado === 'EN_RUTA').length;
  const planificados = pedidos.filter(p => p.estado === 'PLANIFICADO').length;
  const porAtender = pedidos.filter(p => p.estado === 'REGISTRADO').length;

  const pctCumplimiento = totalPedidos > 0 ? (entregados / totalPedidos) * 100 : 0;
  const reasignados = pedidos.filter(p => (p.estado as string) === 'REASIGNADO').length;

  // Pedidos aún no entregados, por criticidad (lo más importante del caso: entregar dentro del plazo)
  const activos = pedidos.filter(p => p.estado !== 'ENTREGADO');
  const porCriticidad = (c: string) => activos.filter(p => p.criticidad === c).length;
  // Primero los de menor holgura (los vencidos quedan arriba)
  const enRiesgo = activos
    .filter(p => p.criticidad === 'ROJO' || p.criticidad === 'AMBAR')
    .sort((a, b) => (a.holguraMin ?? Infinity) - (b.holguraMin ?? Infinity)
      || (a.criticidad === b.criticidad ? 0 : a.criticidad === 'ROJO' ? -1 : 1));

  // Costo por tipo, km recorridos (costo ÷ S/ por km) y costo por entrega
  const costos = [
    { tipo: 'Auto', etiqueta: 'Autos', costo: metricas.costoAuto, color: '#2563EB' },
    { tipo: 'Moto', etiqueta: 'Motos', costo: metricas.costoMoto, color: '#9333EA' },
    { tipo: 'Bicicleta', etiqueta: 'Bicicletas', costo: metricas.costoBici, color: '#EC4899' },
  ].map(c => ({ ...c, km: c.costo / COSTO_KM[c.tipo] }));
  const costoTotal = metricas.costoAcumuladoTotal;
  const kmTotal = costos.reduce((s, c) => s + c.km, 0);
  const costoPorEntrega = entregados > 0 ? costoTotal / entregados : 0;

  // --- Datos para la franja de alertas y las insignias de las tarjetas ---
  const nCriticos = porCriticidad('ROJO');
  const nAveriadas = aCount.ave + mCount.ave + bCount.ave;
  const nAveriasSinSocorro = historialAverias.filter(requiereAtencion).length;
  const nEnRutaUT = aCount.ruta + mCount.ruta + bCount.ruta;
  const nAlmCriticos = almacenes.filter((a) => nivelSemaforoAlmacen(a) === 'ROJO').length;
  const nAlmMedios = almacenes.filter((a) => nivelSemaforoAlmacen(a) === 'AMBAR').length;
  const semUT = filtros.semaforoUT ?? 'TODOS';
  const semAlm = filtros.semaforoAlmacen ?? 'TODOS';
  const nFiltros = nOcultos + (semUT !== 'TODOS' ? 1 : 0) + (semAlm !== 'TODOS' ? 1 : 0);

  // Etiquetas de los filtros activos, cada una con su botón para quitarla
  const ETQ_SEM_UT: Record<string, string> = { VACIO: 'Vacío', VERDE: 'Bajo', AMBAR: 'Medio', ROJO: 'Lleno' };
  const ETQ_SEM_ALM: Record<string, string> = { VACIO: 'Vacío', VERDE: 'Óptimo', AMBAR: 'Medio', ROJO: 'Crítico' };
  const chipsFiltros: { clave: string; texto: string; quitar: () => void }[] = [];
  filtros.ocultos.forEach((capa) => {
    const alm = almacenes.find((a) => capaAlmacen(a) === capa);
    const nombre = alm
      ? `Almacén ${datosAlmacen(alm).nombre}`
      : CAPAS_VEHICULO.find((v) => v.capa === capa)?.etiqueta ?? capa;
    chipsFiltros.push({ clave: capa, texto: `${nombre} oculto`, quitar: () => setFiltros(alternarCapa(filtros, capa)) });
  });
  if (semUT !== 'TODOS') {
    chipsFiltros.push({ clave: 'semUT', texto: `Unidades: ${ETQ_SEM_UT[semUT]}`, quitar: () => setFiltros({ ...filtros, semaforoUT: 'TODOS' }) });
  }
  if (semAlm !== 'TODOS') {
    chipsFiltros.push({ clave: 'semAlm', texto: `Almacenes: ${ETQ_SEM_ALM[semAlm]}`, quitar: () => setFiltros({ ...filtros, semaforoAlmacen: 'TODOS' }) });
  }

  const CLASE_KPI: Record<'rojo' | 'ambar' | 'verde' | 'azul' | 'gris', string> = {
    rojo: 'bg-red-50 border-red-200 text-red-700',
    ambar: 'bg-amber-50 border-amber-200 text-amber-700',
    verde: 'bg-green-50 border-green-200 text-green-700',
    azul: 'bg-blue-50 border-blue-200 text-blue-700',
    gris: 'bg-gray-50 border-gray-200 text-gray-500',
  };
  // KPIs de acción: lo que pide una decisión ahora. El % entregado vive en "Resumen de pedidos".
  const kpis: { clave: string; valor: string; etiqueta: string; tono: keyof typeof CLASE_KPI; ayuda: string }[] = [
    { clave: 'riesgo', valor: String(nCriticos), etiqueta: 'Críticos', tono: nCriticos > 0 ? 'rojo' : 'gris', ayuda: 'Pedidos críticos: ver pedidos en riesgo' },
    { clave: 'averias', valor: String(nAveriasSinSocorro), etiqueta: 'Sin socorro', tono: nAveriasSinSocorro > 0 ? 'rojo' : 'gris', ayuda: 'Averías que aún no tienen socorro: ver averías' },
    { clave: 'resumen', valor: String(activos.length), etiqueta: 'Pendientes', tono: 'azul', ayuda: 'Pedidos sin entregar: ver resumen' },
    { clave: 'vehiculos', valor: `${nEnRutaUT}/${unidades.length}`, etiqueta: 'En ruta', tono: 'verde', ayuda: 'Unidades en ruta del total: ver unidades' },
  ];

  // Insignia de cada pestaña: lo urgente se ve aunque no estés en ella
  const insigniasTab: Partial<Record<Pestana, { n: number; tono: TonoInsignia }>> = {
    ahora: { n: nCriticos + nAveriasSinSocorro, tono: 'rojo' },
    pedidos: { n: porAtender, tono: 'gris' },
    almacenes: { n: nAlmCriticos, tono: 'rojo' },
  };

  return (
    <div className="w-full h-full flex flex-col pr-2">
      {/* ===== Cabecera fija: alertas + pestañas ===== */}
      <div className="shrink-0 space-y-2 pb-2">
        {metricas.instanteColapso && (
          <div className="bg-red-50 border border-red-300 rounded-xl p-3 text-center">
            <div className="flex items-center justify-center gap-2 text-red-700 font-bold text-sm">
              <AlertTriangle size={16} /> Colapso logístico
            </div>
            <p className="text-[13px] text-red-600 mt-1">
              Un pedido incumplió su plazo. Simulación detenida
              {typeof metricas.volumenPedidosColapso === 'number' && (
                <> con {metricas.volumenPedidosColapso} pedido(s) activos en ese instante.</>
              )}
            </p>
          </div>
        )}

        {/* Franja de alertas: siempre a la vista, cada dato lleva a su tarjeta */}
        <div className="space-y-2 rounded-xl border border-(--color-line-200) bg-white p-2 shadow-sm">
          <div className="grid grid-cols-4 gap-1.5">
            {kpis.map((k) => (
              <button
                key={k.etiqueta}
                type="button"
                onClick={() => irATarjeta(k.clave)}
                title={k.ayuda}
                className={`rounded-lg border px-1.5 py-1.5 text-center transition-opacity hover:opacity-80 ${CLASE_KPI[k.tono]}`}
              >
                <div className="text-[15px] font-extrabold leading-tight">{k.valor}</div>
                <div className="text-[10px] font-semibold leading-tight">{k.etiqueta}</div>
              </button>
            ))}
          </div>

          {/* Filtros activos: así nadie olvida que dejó uno puesto */}
          {nFiltros > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {chipsFiltros.map((c) => (
                <span
                  key={c.clave}
                  className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700"
                >
                  {c.texto}
                  <button type="button" onClick={c.quitar} aria-label={`Quitar filtro: ${c.texto}`} className="hover:text-blue-900">
                    ✕
                  </button>
                </span>
              ))}
              <button
                type="button"
                onClick={() => setFiltros(FILTROS_VACIOS)}
                className="text-[11px] font-semibold text-(--color-brand-500) hover:underline"
              >
                Limpiar filtros
              </button>
            </div>
          )}
        </div>

        {/* Pestañas */}
        <div role="tablist" className="flex border-b border-(--color-line-200)">
          {TABS.map((t) => {
            const activa = pestana === t.id;
            const ins = insigniasTab[t.id];
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={activa}
                onClick={() => setPestana(t.id)}
                className={`flex-1 flex items-center justify-center gap-1 px-1 py-2 text-[13px] font-bold border-b-2 -mb-px transition-colors ${
                  activa
                    ? 'border-(--color-brand-500) text-(--color-brand-500)'
                    : 'border-transparent text-(--color-ink-500) hover:text-(--color-ink-900)'
                }`}
              >
                {t.etiqueta}
                {ins && ins.n > 0 && (
                  <span className={`rounded-full px-1.5 text-[10px] font-bold leading-4 ${CLASE_INSIGNIA[ins.tono]}`}>{ins.n}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ===== Contenido de la pestaña: el scroll vive solo aquí ===== */}
      <div className="flex-1 min-h-0 overflow-y-auto space-y-3 pt-1 pb-2 scrollbar-thin">
        {/* ---------- AHORA ---------- */}
        {pestana === 'ahora' && (
          <>
            {/* Pedidos en riesgo: los que hay que vigilar para no incumplir el plazo */}
            <Tarjeta
              titulo={`En riesgo (${enRiesgo.length})`}
              Icono={Siren}
              id="tarjeta-riesgo"
              insignia={{ texto: nCriticos > 0 ? `${nCriticos} ${nCriticos === 1 ? 'crítico' : 'críticos'}` : 'sin críticos', tono: nCriticos > 0 ? 'rojo' : 'gris' }}
              abierta={abiertas.has('riesgo')}
              onToggle={() => toggleSection('riesgo')}
            >
              {enRiesgo.length === 0 ? (
                <p className="text-[13px] text-(--color-ink-500) text-center py-2">Ningún pedido en riesgo de incumplir su plazo.</p>
              ) : (
                <div className="space-y-1 max-h-72 overflow-y-auto -mx-1 px-1">
                  {enRiesgo.map(p => {
                    const c = CRITICIDAD.find(x => x.valor === p.criticidad);
                    const limite = campo(p, ['fechaHoraLimite', 'fechaLimite', 'plazoLimite', 'horaLimite', 'fechaEntregaLimite']);
                    const esSel = selectedPedidoCodigo === p.codigo;
                    const envio = envioDePedido.get(p.codigo);
                    // Margen = plazo límite − llegada estimada (negativo: llegaría tarde)
                    const limiteMs = limite !== undefined ? parsearFechaLocal(String(limite)) : null;
                    const margenMin = envio && envio.llegadaMs !== null && limiteMs !== null
                      ? Math.round((limiteMs - envio.llegadaMs) / 60000)
                      : null;
                    return (
                      <div
                        key={p.codigo}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectPedido(p.codigo)}
                        onKeyDown={(e) => { if (e.key === 'Enter') onSelectPedido(p.codigo); }}
                        title="Clic para resaltar este pedido en el mapa"
                        className={`w-full rounded-md border px-1.5 py-1 text-left text-[13px] cursor-pointer transition-colors ${
                          esSel
                            ? 'border-(--color-brand-500) bg-(--color-brand-50)/70 ring-1 ring-(--color-brand-500)'
                            : 'border-transparent hover:bg-gray-50'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: c?.color }} />
                          <span className="font-semibold text-(--color-ink-900) w-20 truncate">{p.codigo}</span>
                          <span className="text-(--color-ink-500) flex-1 truncate">{ESTADO_PEDIDO_LABEL[p.estado] ?? p.estado}</span>
                          {limite !== undefined && (
                            <span className="text-[11px] text-(--color-ink-500) shrink-0" title="Plazo límite de entrega">
                              {new Date(String(limite)).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                            </span>
                          )}
                          <span className="text-[11px] font-semibold shrink-0 w-16 text-right" style={{ color: c?.color }} title="Tiempo que queda hasta el plazo límite">
                            {textoHolgura(p.holguraMin) ?? c?.texto}
                          </span>
                        </div>

                        {/* Quién lo lleva, cuándo llega y cuánto margen queda frente al plazo */}
                        <div className="mt-0.5 pl-4 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-(--color-ink-500)">
                          {envio ? (
                            <>
                              {envio.unidades.map((cod) => (
                                <span
                                  key={cod}
                                  role="button"
                                  tabIndex={0}
                                  onClick={(e) => { e.stopPropagation(); onSelectUnidad(cod); }}
                                  onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); onSelectUnidad(cod); } }}
                                  title={`Clic para resaltar ${cod} en el mapa`}
                                  className="font-bold text-(--color-ink-900) underline decoration-dotted underline-offset-2 cursor-pointer hover:text-(--color-brand-500)"
                                >
                                  {cod}
                                  {unidadPorCodigo.get(cod) && <span className="font-normal text-(--color-ink-500)"> {unidadPorCodigo.get(cod)?.tipoNombre}</span>}
                                </span>
                              ))}
                              {envio.llegadaTxt && <span>llega <b className="text-(--color-ink-900)">{envio.llegadaTxt}</b></span>}
                              {margenMin !== null && (
                                <span className={`font-bold ${margenMin < 0 ? 'text-red-600' : margenMin < 60 ? 'text-amber-600' : 'text-green-700'}`}>
                                  {margenMin < 0 ? `tarde ${textoHolgura(-margenMin)}` : `margen ${textoHolgura(margenMin)}`}
                                </span>
                              )}
                            </>
                          ) : p.estado === 'REGISTRADO' ? (
                            <span className="font-bold text-red-600">sin vehículo asignado</span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Tarjeta>

            {/* Averías: registrar + historial en una sola tarjeta */}
            <Tarjeta
              titulo="Averías"
              Icono={Wrench}
              id="tarjeta-averias"
              insignia={
                nAveriasSinSocorro > 0
                  ? { texto: `${nAveriasSinSocorro} sin socorro`, tono: 'rojo' }
                  : nAveriadas > 0
                    ? { texto: `${nAveriadas} ${nAveriadas === 1 ? 'averiada' : 'averiadas'}`, tono: 'ambar' }
                    : undefined
              }
              abierta={abiertas.has('averias')}
              onToggle={() => toggleSection('averias')}
            >
              <div className="space-y-3">
                <label className="block">
                  <span className="block text-[13px] font-semibold text-(--color-ink-500) mb-1">Unidad</span>
                  <select
                    value={unidadAveria}
                    onChange={(e) => { setUnidadAveria(e.target.value); setAvisoAveria(null); }}
                    disabled={registrandoAveria}
                    className={selectBase}
                  >
                    <option value="">Elige una unidad (o selecciónala en el mapa)</option>
                    {unidadesAveriables.map((u) => (
                      <option key={u.codigo} value={u.codigo}>{u.codigo} ({u.tipoNombre})</option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className="block text-[13px] font-semibold text-(--color-ink-500) mb-1">Tipo de avería</span>
                  <select
                    value={tipoAveria}
                    onChange={(e) => setTipoAveria(e.target.value as TipoAveria)}
                    disabled={registrandoAveria}
                    className={selectBase}
                  >
                    {TIPOS_AVERIA.map(t => (
                      <option key={t.valor} value={t.valor}>{t.etiqueta}</option>
                    ))}
                  </select>
                </label>

                <p className="text-xs text-(--color-ink-500)">
                  Se registra en la ubicación actual de la unidad y con la hora de la simulación.
                </p>

                <button
                  type="button"
                  onClick={registrarAveria}
                  disabled={!unidadAveria || registrandoAveria}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-(--color-brand-500) hover:bg-(--color-brand-600) disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold px-4 py-2 text-sm transition-colors"
                >
                  {registrandoAveria ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                  {registrandoAveria ? 'Registrando...' : 'Registrar avería'}
                </button>

                {avisoAveria && (
                  <p className={`text-[13px] rounded-md px-2.5 py-2 ${avisoAveria.ok ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
                    {avisoAveria.texto}
                  </p>
                )}

                {/* Historial: holgura de la carga de cada unidad averiada */}
                <div className="pt-3 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => setVerHistorial((v) => !v)}
                    aria-expanded={verHistorial}
                    className="w-full flex items-center gap-2 text-left text-[13px] font-bold text-(--color-ink-900)"
                  >
                    <History size={14} className="text-(--color-brand-500) shrink-0" />
                    <span className="flex-1">Historial ({historialAverias.length})</span>
                    {nAveriasSinSocorro > 0 && (
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${CLASE_INSIGNIA.rojo}`}>
                        {nAveriasSinSocorro} sin socorro
                      </span>
                    )}
                    {verHistorial ? <ChevronUp size={16} className="text-(--color-brand-500)" /> : <ChevronDown size={16} className="text-(--color-ink-500)" />}
                  </button>
                  {verHistorial && (
                    <div className="mt-2">
                      <HistorialAveriasPanel averias={historialAverias} onSelectUnidad={onSelectUnidad} onSelectPedido={onSelectPedido} />
                    </div>
                  )}
                </div>
              </div>
            </Tarjeta>

            {/* Eventos: contadores y los 5 últimos eventos del sistema */}
            <Tarjeta
              titulo="Eventos"
              Icono={Radio}
              id="tarjeta-eventos"
              insignia={{ texto: String(metricas.bloqueosOcurridos + metricas.averiasOcurridas), tono: 'gris' }}
              abierta={abiertas.has('eventos')}
              onToggle={() => toggleSection('eventos')}
            >
              <EventosPanel
                eventos={eventos}
                bloqueosOcurridos={metricas.bloqueosOcurridos}
                averiasOcurridas={metricas.averiasOcurridas}
                unidadesConocidas={codigosUnidades}
                pedidosConocidos={codigosPedidos}
                onSelectUnidad={onSelectUnidad}
                onSelectPedido={onSelectPedido}
                onIrA={(destino) => irATarjeta(destino)}
              />
            </Tarjeta>
          </>
        )}

        {/* ---------- PEDIDOS ---------- */}
        {pestana === 'pedidos' && (
          <>
            {modo === 'operacion' && (
              <Tarjeta
                titulo="Agregar pedido"
                Icono={PackagePlus}
                id="tarjeta-nuevo-pedido"
                insignia={porAtender > 0 ? { texto: `${porAtender} por atender`, tono: 'gris' } : undefined}
                abierta={abiertas.has('nuevo-pedido')}
                onToggle={() => toggleSection('nuevo-pedido')}
              >
                <RegistrarPedidoPanel
                  ubicacionElegida={ubicacionNuevoPedido}
                  eligiendoUbicacion={eligiendoUbicacionPedido}
                  onAlternarElegirUbicacion={onAlternarElegirUbicacionPedido}
                  onPedidoRegistrado={onPedidoRegistrado}
                />
              </Tarjeta>
            )}

            {/* Resumen de pedidos: avance, etapas y criticidad de lo que falta entregar */}
            <Tarjeta titulo="Resumen de pedidos" Icono={ClipboardList} id="tarjeta-resumen" insignia={{ texto: `${pctCumplimiento.toFixed(0)} %`, tono: 'verde' }} abierta={abiertas.has('resumen')} onToggle={() => toggleSection('resumen')}>
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <CheckCircle2 size={18} className="text-green-600" />
                  <span className="font-bold text-(--color-ink-900)">Entregados</span>
                  <span className="ml-auto font-bold text-(--color-brand-500) text-lg">{pctCumplimiento.toFixed(1)} %</span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-2">
                  <div className="bg-(--color-brand-500) h-2 rounded-full" style={{ width: `${pctCumplimiento}%` }}></div>
                </div>
                <p className="text-xs text-(--color-ink-500) -mt-1">{entregados} de {totalPedidos} pedidos</p>

                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[13px] text-(--color-ink-500)">
                  <div className="flex justify-between"><span>{ESTADO_PEDIDO_LABEL.REGISTRADO}</span> <span className="font-semibold text-(--color-ink-900)">{porAtender}</span></div>
                  <div className="flex justify-between"><span>{ESTADO_PEDIDO_LABEL.PLANIFICADO}</span> <span className="font-semibold text-(--color-ink-900)">{planificados}</span></div>
                  <div className="flex justify-between"><span>{ESTADO_PEDIDO_LABEL.EN_RUTA}</span> <span className="font-semibold text-(--color-ink-900)">{enRuta}</span></div>
                  <div className="flex justify-between"><span>Reasignados</span> <span className="font-semibold text-(--color-ink-900)">{reasignados}</span></div>
                </div>

                {/* Criticidad de los pedidos que faltan entregar (semáforo, igual que los pines del mapa) */}
                <div className="pt-2 border-t border-gray-100">
                  <span className="block text-xs font-semibold text-(--color-ink-500) mb-1.5">Pendientes por criticidad ({activos.length})</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {CRITICIDAD.map(c => (
                      <div key={c.valor} className="rounded-lg border border-gray-100 px-2 py-1.5 text-center">
                        <div className="text-base font-bold" style={{ color: c.color }}>{porCriticidad(c.valor)}</div>
                        <div className="text-[11px] text-(--color-ink-500)">{c.texto}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </Tarjeta>

            {/* Envíos y productos: UTs, rutas, identificadores de productos y enlace al mapa */}
            <Tarjeta
              titulo={`Envíos y productos (${pedidos.length})`}
              Icono={Package}
              id="tarjeta-envios"
              insignia={{ texto: `${enRuta} en ruta`, tono: 'gris' }}
              abierta={abiertas.has('envios')}
              onToggle={() => toggleSection('envios')}
            >
              <ListaEnviosPanel
                pedidos={pedidos}
                rutas={rutasDetalle}
                selectedPedidoCodigo={selectedPedidoCodigo}
                selectedProductoId={selectedProductoId}
                onSelectEnvio={(cod) => onSelectPedido(cod)}
                onSelectProducto={(codPed, prodId, uCod) => {
                  onSelectProducto(codPed, prodId, uCod);
                }}
              />
            </Tarjeta>
          </>
        )}

        {/* ---------- FLOTA ---------- */}
        {pestana === 'flota' && (
          <>
            <Tarjeta titulo={`Unidades (${unidades.length})`} Icono={CarIcon} id="tarjeta-vehiculos" insignia={{ texto: `${nEnRutaUT} en ruta`, tono: 'gris' }} abierta={abiertas.has('vehiculos')} onToggle={() => toggleSection('vehiculos')}>
              <div className="space-y-3">
                <table className="w-full text-[13px] text-(--color-ink-500) text-center">
                  <thead>
                    <tr className="border-b border-gray-100">
                      <th className="text-left py-1 font-semibold"></th>
                      <th className="py-1 font-semibold">Disp.</th>
                      <th className="py-1 font-semibold">En ruta</th>
                      <th className="py-1 font-semibold" title="Conductor en su hora de alimentación en el almacén: no se le asignan entregas">Refrig.</th>
                      <th className="py-1 font-semibold">Aver.</th>
                      <th className="py-1 font-bold text-(--color-ink-900)">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {([
                      ['Auto', 'Autos', aCount],
                      ['Moto', 'Motos', mCount],
                      ['Bicicleta', 'Bicicletas', bCount],
                    ] as const).map(([tipo, etiqueta, c], i) => (
                      <tr key={tipo} className={i < 2 ? 'border-b border-gray-50' : ''}>
                        <td className="text-left py-1.5" title={etiqueta}>
                          <MiniVehiculo tipo={tipo} color={CAPAS_VEHICULO.find(v => v.tipo === tipo)?.color ?? '#64748B'} />
                        </td>
                        <td>{c.disp}</td><td>{c.ruta}</td><td className={c.refrigerio > 0 ? 'text-sky-700 font-semibold' : ''}>{c.refrigerio}</td><td>{c.ave}</td><td className="font-bold text-(--color-ink-900)">{c.tot}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="pt-2 border-t border-gray-100">
                  <ListaUnidadesPanel
                    unidades={unidades}
                    pedidos={pedidos}
                    rutas={rutas}
                    rutasDetalle={rutasDetalle}
                    selectedUnidadCodigo={selectedUnidadCodigo}
                    onSelectUnidad={onSelectUnidad}
                    selectedPedidoCodigo={selectedPedidoCodigo}
                    onSelectPedido={onSelectPedido}
                    filtroSemaforo={filtros.semaforoUT}
                    onCambiarFiltroSemaforo={(sem) => setFiltros({ ...filtros, semaforoUT: sem })}
                    reloj={reloj}
                    onAveriar={averiarUnidad}
                  />
                </div>
              </div>
            </Tarjeta>

            {/* Solo aparece cuando hay alguien en refrigerio; el resto del tiempo es un estado más de la lista */}
            {refrigerios.length > 0 && (
              <Tarjeta
                titulo={`En refrigerio (${refrigerios.length})`}
                Icono={Coffee}
                id="tarjeta-refrigerio"
                insignia={{ texto: `${refrigerios.length} comiendo`, tono: 'gris' }}
                abierta={abiertas.has('refrigerio')}
                onToggle={() => toggleSection('refrigerio')}
              >
                <RefrigeriosPanel refrigerios={refrigerios} onSelectUnidad={onSelectUnidad} />
              </Tarjeta>
            )}
          </>
        )}

        {/* ---------- ALMACENES ---------- */}
        {pestana === 'almacenes' && (
          <div id="tarjeta-almacenes" className="space-y-3">
            {/* Filtro por semáforo de stock (antes vivía en "Mostrar en el mapa") */}
            <div className="flex items-center gap-1">
              {(['TODOS', 'VACIO', 'VERDE', 'AMBAR', 'ROJO'] as const).map((sem) => {
                const activo = semAlm === sem;
                return (
                  <button
                    key={sem}
                    type="button"
                    onClick={() => setFiltros({ ...filtros, semaforoAlmacen: sem })}
                    className={`flex-1 py-1 rounded text-[11px] font-bold border transition-colors ${
                      activo
                        ? 'bg-(--color-brand-500) text-white border-(--color-brand-500)'
                        : 'bg-white text-(--color-ink-700) border-gray-200 hover:bg-gray-50'
                    }`}
                  >
                    {sem === 'TODOS' ? 'Todos' : sem === 'VACIO' ? 'Vacío' : sem === 'VERDE' ? 'Óptimo' : sem === 'AMBAR' ? 'Medio' : 'Crítico'}
                  </button>
                );
              })}
            </div>
            {/* Misma insignia que tenía la tarjeta "Almacenes e Inventario" */}
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-(--color-ink-900)">Almacenes e Inventario</span>
              {(() => {
                const ins: { texto: string; tono: TonoInsignia } =
                  nAlmCriticos > 0
                    ? { texto: `${nAlmCriticos} ${nAlmCriticos === 1 ? 'crítico' : 'críticos'}`, tono: 'rojo' }
                    : nAlmMedios > 0
                      ? { texto: `${nAlmMedios} en medio`, tono: 'ambar' }
                      : { texto: 'óptimo', tono: 'verde' };
                return (
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${CLASE_INSIGNIA[ins.tono]}`}>{ins.texto}</span>
                );
              })()}
            </div>

            <ListaAlmacenesPanel
              almacenes={almacenes}
              pedidos={pedidos}
              rutas={rutasFuente}
              reloj={reloj}
              filtroSemaforo={filtros.semaforoAlmacen}
              selectedAlmacenCodigo={selectedAlmacenCodigo}
              onSelectAlmacen={onSelectAlmacen}
              selectedPedidoCodigo={selectedPedidoCodigo}
              onSelectPedido={onSelectPedido}
              unidades={unidades}
              onSelectUnidad={onSelectUnidad}
            />
          </div>
        )}

        {/* ---------- MÁS ---------- */}
        {pestana === 'mas' && (
          <>
            {/* Costo acumulado (en soles): total, reparto por tipo, km y costo por entrega */}
            <Tarjeta titulo="Costo acumulado" Icono={IconoSoles} id="tarjeta-costo" insignia={{ texto: formatSoles(costoTotal), tono: 'gris' }} abierta={abiertas.has('costo')} onToggle={() => toggleSection('costo')}>
              <div className="space-y-3 text-[13px]">
                <div className="text-center">
                  <div className="text-2xl font-extrabold text-(--color-ink-900)">{formatSoles(costoTotal)}</div>
                  <div className="text-xs text-(--color-ink-500)">{kmTotal.toLocaleString('es-PE', { maximumFractionDigits: 1 })} km recorridos</div>
                </div>

                <div className="space-y-2">
                  {costos.map(c => (
                    <div key={c.tipo} className="flex items-center gap-2">
                      <MiniVehiculo tipo={c.tipo} color={c.color} />
                      <span className="w-16 text-(--color-ink-700) font-medium">{c.etiqueta}</span>
                      <div className="flex-1 bg-gray-100 rounded-full h-1.5 overflow-hidden">
                        <div className="h-1.5 rounded-full" style={{ width: costoTotal > 0 ? `${(c.costo / costoTotal) * 100}%` : 0, backgroundColor: c.color }} />
                      </div>
                      <span className="w-20 text-right font-semibold text-(--color-ink-900)">{formatSoles(c.costo)}</span>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-gray-100">
                  <div className="rounded-lg bg-gray-50 px-2 py-1.5 text-center">
                    <div className="font-bold text-(--color-ink-900)">{formatSoles(costoPorEntrega)}</div>
                    <div className="text-[11px] text-(--color-ink-500)">por pedido entregado</div>
                  </div>
                  <div className="rounded-lg bg-gray-50 px-2 py-1.5 text-center">
                    <div className="font-bold text-(--color-ink-900)">{kmTotal > 0 ? formatSoles(costoTotal / kmTotal) : formatSoles(0)}</div>
                    <div className="text-[11px] text-(--color-ink-500)">promedio por km</div>
                  </div>
                </div>
                <p className="text-[11px] text-(--color-ink-500)">Tarifa por km: auto S/ 8 · moto S/ 6 · bicicleta S/ 3.</p>
              </div>
            </Tarjeta>

            {/* Mostrar en el mapa: encender o apagar cada tipo de vehículo y cada almacén */}
            <Tarjeta
              titulo="Mostrar en el mapa"
              Icono={Layers}
              id="tarjeta-mapa"
              insignia={nFiltros > 0 ? { texto: `${nFiltros} ${nFiltros === 1 ? 'filtro' : 'filtros'}`, tono: 'ambar' } : undefined}
              abierta={abiertas.has('mapa')}
              onToggle={() => toggleSection('mapa')}
              extra={
                nOcultos > 0 ? (
                  <button
                    type="button"
                    onClick={() => setFiltros(FILTROS_VACIOS)}
                    className="shrink-0 text-xs font-semibold text-(--color-brand-500) hover:underline"
                    title="Volver a mostrar todo"
                  >
                    Ver todo ({nOcultos})
                  </button>
                ) : undefined
              }
            >
              {/* Dos columnas: vehículos a la izquierda y almacenes a la derecha */}
              <div className="grid grid-cols-[1.15fr_1fr] gap-3">
                <div className="space-y-0.5">
                  <TituloGrupo titulo="Vehículos" />
                  {CAPAS_VEHICULO.map(({ capa, etiqueta, tipo, color }) => (
                    <FilaCapa
                      key={capa}
                      etiqueta={etiqueta}
                      detalle={`${unidades.filter((u) => u.tipoNombre === capa).length}`}
                      icono={<MiniVehiculo tipo={tipo} color={color} />}
                      visible={visible(capa)}
                      onAlternar={() => setFiltros(alternarCapa(filtros, capa))}
                    />
                  ))}
                </div>

                <div className="space-y-0.5">
                  <TituloGrupo titulo="Almacenes" />
                  {almacenes.map((alm) => {
                    const d = datosAlmacen(alm);
                    return (
                      <FilaCapa
                        key={alm.codigo}
                        etiqueta={d.nombre}
                        icono={<MiniBodega letra={d.letra} color={d.color} />}
                        visible={visible(capaAlmacen(alm))}
                        onAlternar={() => setFiltros(alternarCapa(filtros, capaAlmacen(alm)))}
                      />
                    );
                  })}
                </div>
              </div>
            </Tarjeta>
          </>
        )}
      </div>
    </div>
  );
};
