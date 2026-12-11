import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Almacen, BloqueoVial, Pedido, Ubicacion, UnidadTransporte } from '../../types';
import { Expand, Gauge, Info, Maximize2, Minus, PackagePlus, Plus, Shrink, X } from 'lucide-react';
import { usePersistente } from '../../hooks/usePersistente';
import { LeyendaMapa } from './LeyendaMapa';
import { AnclaBorde, esAnclaje, haciaDentro, type Anclaje } from './AnclaBorde';
import { Bodega, PinPedido, VehiculoRealista } from './IconosMapa';
import { pasaFiltroAlmacen, pasaFiltroUnidad, nivelSemaforoAlmacen, nivelSemaforoUT, type FiltrosPanel } from '../../hooks/filtros';
import { parsearFechaLocal } from '../../utils/fechaLocal';
import { averiasApi } from '../../api/averiasApi';
import { crearHorario, distanciaEn, suavizarReloj, type Horario, type HorarioRuta } from './movimiento';

/** Recorrido planificado de un vehículo: sus paradas en orden (empezando por su origen). */
export interface RutaMapa {
  unidadCodigo: string;
  puntos: Ubicacion[];
  /** Códigos de los pedidos que aún faltan entregar en esta ruta */
  codigosPedidos?: string[];
  /** Indica que "puntos" ya es el camino calle por calle, así que se dibuja sin calcular nada */
  esCamino?: boolean;
  /** Camino completo de la ruta (desde el almacén): el vehículo se anima sobre él, siguiendo las calles */
  caminoCompleto?: Ubicacion[];
  /**
   * Horario de la ruta (ms en hora local del simulador): salida del almacén y, por parada, su índice
   * en caminoCompleto, la llegada y el fin del acondicionamiento. Con esto el mapa calcula la posición
   * del vehículo en cada cuadro, sin esperar a la siguiente consulta al backend.
   */
  horario?: HorarioRuta;
  /** Ruta de rescate: código de la unidad averiada cuya carga va a trasvasar */
  rescataA?: string;
}

/** Reloj simulado que recibe el mapa: con él se estima la hora simulada entre consultas */
export interface RelojMapa {
  instanteActual?: string;
  factorAceleracion?: number;
  /** false en pausa o sin simulación: los vehículos se quedan quietos */
  corriendo: boolean;
}

interface MapaOperacionesProps {
  almacenes: Almacen[];
  unidades: UnidadTransporte[];
  pedidos: Pedido[];
  bloqueos?: BloqueoVial[];
  rutas?: RutaMapa[];
  selectedUnidadCodigo: string | null;
  /** null = quitar la selección (clic en el mapa vacío, en el mismo ícono otra vez o Esc) */
  onSelectUnidad: (codigo: string | null) => void;
  selectedAlmacenCodigo?: string | null;
  onSelectAlmacen?: (codigo: string | null) => void;
  selectedPedidoCodigo?: string | null;
  onSelectPedido?: (codigo: string | null) => void;
  /** Nombre del escenario para el título de la leyenda (opcional) */
  escenario?: string;
  /** Si la simulación está en pausa, los vehículos se congelan donde están */
  pausado?: boolean;
  /** Reloj simulado: si llega, los vehículos con horario se mueven de forma continua */
  reloj?: RelojMapa;
  /** Filtros del panel derecho: lo filtrado allí también se oculta en el mapa */
  filtros?: FiltrosPanel;
  /** En la operación diaria muestra pedidos por atender */
  mostrarPorAtender?: boolean;
  /** Averías registradas (opcional): sirve para saber el tipo de avería de cada vehículo */
  averias?: Array<{ idUnidad?: string; unidadCodigo?: string; tipo?: string; tipoAveria?: string; activa?: boolean }>;
  /** Indicadores globales de ocupación (flota y almacenes), con su color de semáforo */
  ocupacionGlobal?: {
    flota: { pct: number; color: string; detalle?: string };
    almacenes: { pct: number; color: string; detalle?: string };
  };
  /** En operación diaria: botón de acceso directo para abrir el formulario de agregar pedido */
  onAbrirAgregarPedido?: () => void;
  agregarPedidoAbierto?: boolean;
  /** Modo de selección de coordenada haciendo clic en el mapa para un nuevo pedido */
  eligiendoUbicacion?: boolean;
  onElegirUbicacion?: (ubic: Ubicacion) => void;
  onCancelarElegirUbicacion?: () => void;
}

/** Extrae los pares "x,y" de un texto como "(30,15) → (35,15)" o "30,15,35,15". */
const parsePuntos = (texto: string): Array<[number, number]> =>
  Array.from(
    (texto || '').matchAll(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g),
    (m) => [Number(m[1]), Number(m[2])] as [number, number],
  );

// Área total: la ciudad mide 70 × 50 km, con 1 km de margen alrededor
const BASE = { x: -1, y: -1, w: 72, h: 52 };
// C10: arrancar con zoom = 1 muestra toda la ciudad (70 × 50 km) y todos sus elementos de una sola vez
const ESCALA = 1; // zoom con el que arranca el mapa
// Zoom: el usuario puede acercar o alejar de forma continua (rueda del mouse o botones + / −)
const ZOOM_MIN = 1;
const ZOOM_MAX = 8;
const anchoVista = (zoom: number) => BASE.w / zoom;
const altoVista = (zoom: number) => BASE.h / zoom;


// ===== Orientación de los vehículos (estilo GPS) =====
// ===== Paleta del mapa: colores vibrantes y distintos para cada elemento =====
// Pedidos (semáforo): verde, ámbar y rojo · Vehículos: azul, morado y rosa
// Almacenes: naranja, cian e índigo · Avería: amarillo con negro (como señal de peligro)
const COLOR_TIPO: Record<string, string> = { Auto: '#2563EB', Moto: '#9333EA', Bicicleta: '#EC4899' };
const COLOR_ALMACEN = { central: '#EA580C', norte: '#0891B2', este: '#4F46E5' };
// Avería por tipo (enunciado). Escala de riesgo: amarillo (bajo) → naranja (medio) → rojo oscuro (alto),
// más el número del tipo, para distinguirlas sin depender solo del color
const AVERIA_TIPO: Record<string, { color: string; texto: string; nombre: string; detalle: string; riesgo: string }> = {
  '1': { color: '#FDE047', texto: '#713F12', nombre: 'Tipo 1 · leve', detalle: '2 h en el lugar y sigue su ruta', riesgo: 'Riesgo bajo' },
  '2': { color: '#F97316', texto: '#FFFFFF', nombre: 'Tipo 2 · moderada', detalle: '4 h en el lugar; vuelve al final del turno siguiente', riesgo: 'Riesgo medio' },
  '3': { color: '#B91C1C', texto: '#FFFFFF', nombre: 'Tipo 3 · grave', detalle: '4 h en el lugar; 2 días o más en taller', riesgo: 'Riesgo alto' },
};
/** Normaliza "TIPO_2", "2", "tipo 2"… a "1" | "2" | "3" (o null si no se sabe) */
const numeroTipoAveria = (valor: unknown): string | null => {
  const m = /([123])/.exec(String(valor ?? ''));
  return m ? m[1] : null;
};
// Color del pin de cada pedido según su criticidad (mismos colores del semáforo)
const COLOR_CRITICIDAD: Record<string, string> = { VERDE: '#22B957', AMBAR: '#F5B900', ROJO: '#E53935' };
// Todos los íconos (pedidos, vehículos y almacenes) miden lo mismo en el mapa: un tamaño mediano,
// para que ninguno tape a los demás ni llame más la atención que el resto.
const TAMANO_ICONO = 1.5; // km
const ESCALA_VEHICULO = TAMANO_ICONO / 36; // el auto mide 36 unidades de largo en su dibujo
const ESCALA_PIN = TAMANO_ICONO / 32;      // el pin mide 32 de alto
// Los almacenes van un poco más grandes (+30 %) porque son puntos de referencia fijos del mapa
const ESCALA_BODEGA = (TAMANO_ICONO * 1.3) / 34; // la bodega mide 34 de lado
// Debe coincidir con cada cuánto se consulta la flota (useFlota(4000) en App.tsx):
// así el vehículo se desliza justo hasta que llega la siguiente posición.
const DURACION_MOVIMIENTO_MS = 4000;
// true: solo se dibujan los vehículos con trabajo (con ruta, en ruta, en movimiento o averiados).
// false: se dibujan TODOS. Sirve para revisar si un vehículo "no aparece" por este filtro.
const SOLO_VEHICULOS_CON_TRABAJO = true;

/** Ángulo de marcha en grados (0° = este, 90° = norte) a partir de un desplazamiento */
const anguloDe = (dx: number, dy: number): number | null =>
  dx === 0 && dy === 0 ? null : (Math.atan2(dy, dx) * 180) / Math.PI;

/** Ángulo hacia el siguiente punto de su ruta: sirve cuando el vehículo aún no se ha movido */
const anguloPorRuta = (u: UnidadTransporte, r?: RutaMapa): number | null => {
  if (!r) return null;
  for (let i = 1; i < r.puntos.length; i++) {
    const desde = r.esCamino ? r.puntos[i - 1] : u.ubicacionActual;
    const ang = anguloDe(r.puntos[i].posX - desde.posX, r.puntos[i].posY - desde.posY);
    if (ang !== null) return ang;
  }
  return null;
};

/** Elige el giro más corto (por ejemplo, de 350° a 10° gira 20° y no 340°) */
const giroMasCorto = (anterior: number, nuevo: number) => anterior + ((((nuevo - anterior) % 360) + 540) % 360) - 180;

// ===== Movimiento sobre la ruta =====
// El backend solo envía la posición cada pocos segundos (en la 5D, unos 10 minutos simulados).
// Si el vehículo se deslizara en línea recta entre dos posiciones, cruzaría las manzanas "flotando".
// Por eso, cuando tiene ruta, se proyecta su posición sobre el camino y se anima recorriendo
// ese camino calle por calle, hasta llegar a la nueva posición.
type Trazado = { pts: Array<[number, number]>; acum: number[]; total: number; clave: string };

/** Prepara un camino para recorrerlo por distancia (km acumulados en cada esquina) */
const crearTrazado = (puntos: Ubicacion[], clave: string): Trazado | null => {
  const pts = puntos.map((p) => [p.posX, p.posY] as [number, number]);
  if (pts.length < 2) return null;
  const acum = [0];
  for (let i = 1; i < pts.length; i++) {
    acum.push(acum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const total = acum[acum.length - 1];
  return total > 0 ? { pts, acum, total, clave } : null;
};

/** Distancia sobre el camino del punto más cercano a (x, y), sin retroceder más allá de "minimo" */
const proyectar = (t: Trazado, x: number, y: number, minimo = 0): number => {
  let mejor = Infinity;
  let mejorS = Math.min(minimo, t.total);
  for (let i = 1; i < t.pts.length; i++) {
    const [ax, ay] = t.pts[i - 1];
    const [bx, by] = t.pts[i];
    const largo = t.acum[i] - t.acum[i - 1];
    if (largo === 0) continue;
    const u = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / (largo * largo)));
    const sCand = t.acum[i - 1] + u * largo;
    if (sCand < minimo - 0.5) continue; // un vehículo no retrocede en su ruta
    const d = Math.hypot(ax + u * (bx - ax) - x, ay + u * (by - ay) - y);
    if (d < mejor) { mejor = d; mejorS = sCand; }
  }
  return mejorS;
};

/** Punto y ángulo de marcha (0° = este, 90° = norte) a una distancia dada del camino */
const puntoEn = (t: Trazado, s: number): { x: number; y: number; ang: number } => {
  const sc = Math.max(0, Math.min(t.total, s));
  let i = 1;
  while (i < t.pts.length - 1 && t.acum[i] < sc) i++;
  const [ax, ay] = t.pts[i - 1];
  const [bx, by] = t.pts[i];
  const largo = t.acum[i] - t.acum[i - 1] || 1;
  const u = (sc - t.acum[i - 1]) / largo;
  return { x: ax + u * (bx - ax), y: ay + u * (by - ay), ang: (Math.atan2(by - ay, bx - ax) * 180) / Math.PI };
};

// Si el reloj deja de llegar, no se adelanta más que esto (en tiempo real) para no inventar posiciones
const MAX_EXTRAPOLACION_MS = 10_000;

const limitar = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Código corto del pedido para la etiqueta del mapa: "PED-573-162fbe" → "573" (el completo está en el popup) */
const codigoCorto = (codigo: string) => {
  const m = /^[A-Za-z]+-(\d+)/.exec(codigo);
  return m ? m[1] : codigo.length > 8 ? codigo.slice(0, 8) : codigo;
};

// ===== Popup de detalle (clic en un vehículo, almacén o pedido) =====
type Seleccion = { tipo: 'vehiculo' | 'almacen' | 'pedido'; codigo: string };
const claveSel = (s: Seleccion) => `${s.tipo}:${s.codigo}`;

// Datos del enunciado por tipo de vehículo (se usan si el backend no manda el dato)
const DATOS_TIPO: Record<string, { velocidad: number; costoKm: number; capacidad: number }> = {
  Auto: { velocidad: 40, costoKm: 8, capacidad: 24 },
  Moto: { velocidad: 25, costoKm: 6, capacidad: 8 },
  Bicicleta: { velocidad: 12, costoKm: 3, capacidad: 4 },
};
const ESTADO_UNIDAD: Record<string, { texto: string; clase: string }> = {
  DISPONIBLE: { texto: 'Disponible', clase: 'bg-green-50 text-green-700 border-green-200' },
  EN_RUTA: { texto: 'En ruta', clase: 'bg-blue-50 text-blue-700 border-blue-200' },
  AVERIADA: { texto: 'Averiado', clase: 'bg-red-50 text-red-700 border-red-200' },
  EN_MANTENIMIENTO: { texto: 'Mantenimiento', clase: 'bg-amber-50 text-amber-700 border-amber-200' },
  EN_REFRIGERIO: { texto: 'En refrigerio', clase: 'bg-sky-50 text-sky-700 border-sky-200' },
};
const CRITICIDAD: Record<string, { texto: string; clase: string }> = {
  VERDE: { texto: 'A tiempo', clase: 'bg-green-50 text-green-700 border-green-200' },
  AMBAR: { texto: 'En riesgo', clase: 'bg-amber-50 text-amber-700 border-amber-200' },
  ROJO: { texto: 'Crítico', clase: 'bg-red-50 text-red-700 border-red-200' },
};
const ESTADO_PEDIDO: Record<string, string> = {
  REGISTRADO: 'Por atender',
  PLANIFICADO: 'Planificado',
  EN_RUTA: 'En ruta',
  ENTREGADO: 'Entregado',
  REASIGNADO: 'Reasignado',
};

const InsigniaPopup: React.FC<{ texto: string; clase: string }> = ({ texto, clase }) => (
  <span className={`rounded-full border px-1.5 py-px text-[10px] font-semibold whitespace-nowrap ${clase}`}>{texto}</span>
);
const BarraPopup: React.FC<{ valor: number; total: number; color: string }> = ({ valor, total, color }) => (
  <div className="w-full h-1.5 rounded-full bg-gray-100 overflow-hidden">
    <div className="h-1.5 rounded-full" style={{ width: total > 0 ? `${Math.min(100, (valor / total) * 100)}%` : 0, backgroundColor: color }} />
  </div>
);
const FilaPopup: React.FC<{ etiqueta: string; children: React.ReactNode }> = ({ etiqueta, children }) => (
  <div className="flex items-center justify-between gap-3">
    <span className="text-gray-400">{etiqueta}</span>
    <span className="font-semibold text-gray-800 text-right">{children}</span>
  </div>
);

/** Lee el primer campo con valor entre varios nombres posibles (el backend puede llamarlos distinto) */
const campo = (obj: object, nombres: string[]): unknown => {
  const o = obj as Record<string, unknown>;
  for (const n of nombres) if (o[n] !== undefined && o[n] !== null && o[n] !== '') return o[n];
  return undefined;
};


export const MapaOperaciones: React.FC<MapaOperacionesProps> = ({
  almacenes,
  unidades,
  pedidos,
  bloqueos = [],
  rutas = [],
  selectedUnidadCodigo,
  onSelectUnidad,
  selectedAlmacenCodigo,
  onSelectAlmacen,
  selectedPedidoCodigo,
  onSelectPedido,
  escenario,
  pausado = false,
  reloj,
  filtros,
  averias = [],
  ocupacionGlobal,
  mostrarPorAtender = false,
  onAbrirAgregarPedido,
  agregarPedidoAbierto = false,
  eligiendoUbicacion = false,
  onElegirUbicacion,
  onCancelarElegirUbicacion,
}) => {
  const [showLeyenda, setShowLeyenda] = useState(false);
  // Ocupación global: oculta por defecto para no tapar los pedidos de la esquina; el operador la abre con su botón
  const [showOcupacion, setShowOcupacion] = usePersistente<boolean>('paqrap.mapa.ocupacion', false, (v) => typeof v === 'boolean');
  // Sitio de cada control flotante: se arrastran por los bordes del mapa y se recuerda dónde quedaron
  const [anclaOcupacion, setAnclaOcupacion] = usePersistente<Anclaje>('paqrap.mapa.ancla.ocupacion', { borde: 'arriba', pos: 0 }, esAnclaje);
  const [anclaPedido, setAnclaPedido] = usePersistente<Anclaje>('paqrap.mapa.ancla.pedido', { borde: 'arriba', pos: 0.1 }, esAnclaje);
  const [anclaZoom, setAnclaZoom] = usePersistente<Anclaje>('paqrap.mapa.ancla.zoom', { borde: 'derecha', pos: 0.05 }, esAnclaje);
  const [anclaLeyenda, setAnclaLeyenda] = usePersistente<Anclaje>('paqrap.mapa.ancla.leyenda', { borde: 'abajo', pos: 1 }, esAnclaje);
  // Pantalla completa del mapa (API Fullscreen del navegador sobre el contenedor: conserva popups y leyenda)
  const [pantallaCompleta, setPantallaCompleta] = useState(false);

  // --- Popup de detalle: clic en un ícono lo abre; clic en el mismo, en la ✕, en el mapa vacío o Esc lo cierra ---
  const [seleccion, setSeleccion] = useState<Seleccion | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const contenedorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const alCambiar = () => setPantallaCompleta(document.fullscreenElement === contenedorRef.current);
    document.addEventListener('fullscreenchange', alCambiar);
    return () => document.removeEventListener('fullscreenchange', alCambiar);
  }, []);
  const alternarPantallaCompleta = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void contenedorRef.current?.requestFullscreen?.();
  };
  const huboArrastre = useRef(false); // un arrastre del mapa no debe abrir ni cerrar el popup
  const alternarSeleccion = (s: Seleccion) =>
    setSeleccion((prev) => (prev && claveSel(prev) === claveSel(s) ? null : s));
  const clicIcono = (e: React.MouseEvent, s: Seleccion) => {
    e.stopPropagation();
    if (huboArrastre.current) return;
    alternarSeleccion(s);
  };

  // Clic en el mapa vacío (o Esc): vuelve a la vista normal, con todas las rutas igual de visibles.
  // Quita también el resaltado del pedido, almacén o vehículo elegido, no solo el popup.
  const limpiarSeleccion = () => {
    setSeleccion(null);
    onSelectUnidad(null);
    onSelectAlmacen?.(null);
    onSelectPedido?.(null);
  };
  const hayResaltado = !!seleccion || !!selectedUnidadCodigo || !!selectedAlmacenCodigo || !!selectedPedidoCodigo;
  const limpiarRef = useRef(limpiarSeleccion);
  limpiarRef.current = limpiarSeleccion;

  // Última posición y ángulo de cada vehículo: con eso se calcula hacia dónde se movió
  // y se mantiene su orientación cuando se detiene (como un auto estacionado).
  const memoriaMov = useRef(new Map<string, { x: number; y: number; ang: number }>());
  // Última posición vista de TODOS los vehículos (también los ocultos) y cuándo se movieron por última vez.
  // Sirve para mostrar en el mapa a los que se están moviendo aunque el backend no les marque ruta.
  const ultimoMovimiento = useRef(new Map<string, { x: number; y: number; t: number }>());

  // --- Animación sobre la ruta (se mueve el DOM directamente, sin volver a dibujar con React) ---
  const nodoVehiculo = useRef(new Map<string, SVGGElement>());   // grupo que se desplaza
  const giroVehiculo = useRef(new Map<string, SVGGElement>());   // grupo que gira
  const lineaRuta = useRef(new Map<string, SVGPathElement>());    // línea punteada de lo que le falta recorrer
  const recorrido = useRef(new Map<string, { clave: string; s: number }>()); // dónde se dibujó por última vez
  const animaciones = useRef(new Map<string, { t: Trazado; s0: number; s1: number; t0: number }>());
  const cuadro = useRef<number | null>(null);
  // Última posición que envió el backend de cada vehículo: si no cambió, el vehículo no se anima
  const ultimaPosBackend = useRef(new Map<string, string>());

  // Trazado de la ruta completa de cada vehículo (o, si no llegó el camino, la ruta aproximada)
  const trazados = useMemo(() => {
    const m = new Map<string, Trazado>();
    rutas.forEach((r) => {
      // Sin camino real, se arma la ruta aproximada en L (primero en X, luego en Y), igual que la línea dibujada
      const enL = (pts: Ubicacion[]) =>
        pts.flatMap((p, i) => (i === 0 ? [p] : [{ posX: p.posX, posY: pts[i - 1].posY }, p]));
      const base =
        r.caminoCompleto && r.caminoCompleto.length >= 2 ? r.caminoCompleto : r.esCamino ? r.puntos : enL(r.puntos);
      const clave = `${r.unidadCodigo}|${base.length}|${base[0]?.posX},${base[0]?.posY}|${base[base.length - 1]?.posX},${base[base.length - 1]?.posY}`;
      const t = crearTrazado(base, clave);
      if (t) m.set(r.unidadCodigo, t);
    });
    return m;
  }, [rutas]);

  // --- Desplazamiento arrastrando y zoom continuo, como en Google Maps ---
  const CENTRO_INICIAL = { x: BASE.x + BASE.w / 2, y: BASE.y + BASE.h / 2 };
  const [vista, setVista] = useState({ zoom: ESCALA, ...CENTRO_INICIAL });
  const vistaRef = useRef(vista);
  vistaRef.current = vista;
  const centro = vista;
  const svgRef = useRef<SVGSVGElement>(null);
  const arrastre = useRef<{ px: number; py: number; cx: number; cy: number; movido: boolean } | null>(null);
  const [arrastrando, setArrastrando] = useState(false);
  const animZoom = useRef<number | null>(null);

  // Unidades del mapa (km) por píxel de pantalla. Con preserveAspectRatio "meet" se garantiza ver
  // la ciudad completa (70 × 50 km) sin recortes al iniciar (C10).
  const kmPorPixel = (zoom = vistaRef.current.zoom) => {
    const el = svgRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return Math.max(anchoVista(zoom) / r.width, altoVista(zoom) / r.height);
  };

  /** Mantiene la vista dentro de la ciudad usando lo que realmente se ve en pantalla
   *  (así se puede llegar a todos los bordes al arrastrar con zoom) */
  const ajustarCentro = (x: number, y: number, zoom: number) => {
    const r = svgRef.current?.getBoundingClientRect();
    const k = kmPorPixel(zoom);
    const visibleAncho = r && k ? r.width * k : anchoVista(zoom);
    const visibleAlto = r && k ? r.height * k : altoVista(zoom);
    return {
      x: visibleAncho >= BASE.w ? BASE.x + BASE.w / 2 : limitar(x, BASE.x + visibleAncho / 2, BASE.x + BASE.w - visibleAncho / 2),
      y: visibleAlto >= BASE.h ? BASE.y + BASE.h / 2 : limitar(y, BASE.y + visibleAlto / 2, BASE.y + BASE.h - visibleAlto / 2),
    };
  };

  /** Cambia el zoom dejando fijo el punto del mapa que está bajo el cursor (px, py) */
  const zoomEn = (nuevoZoom: number, px?: number, py?: number) => {
    const el = svgRef.current;
    if (!el) return;
    const v = vistaRef.current;
    const z = limitar(nuevoZoom, ZOOM_MIN, ZOOM_MAX);
    const r = el.getBoundingClientRect();
    const ox = (px ?? r.left + r.width / 2) - (r.left + r.width / 2);
    const oy = (py ?? r.top + r.height / 2) - (r.top + r.height / 2);
    const dk = kmPorPixel(v.zoom) - kmPorPixel(z);
    setVista({ zoom: z, ...ajustarCentro(v.x + ox * dk, v.y + oy * dk, z) });
  };

  /** Zoom de los botones: avanza poco a poco durante 250 ms, sin saltos */
  const zoomAnimado = (objetivo: number) => {
    if (animZoom.current !== null) cancelAnimationFrame(animZoom.current);
    const inicio = performance.now();
    const z0 = vistaRef.current.zoom;
    const z1 = limitar(objetivo, ZOOM_MIN, ZOOM_MAX);
    const paso = (t: number) => {
      const f = Math.min(1, (t - inicio) / 250);
      zoomEn(z0 * Math.pow(z1 / z0, 1 - Math.pow(1 - f, 3)));
      animZoom.current = f < 1 ? requestAnimationFrame(paso) : null;
    };
    animZoom.current = requestAnimationFrame(paso);
  };

  /** Vuelve a la vista inicial */
  const vistaInicial = () => {
    if (animZoom.current !== null) cancelAnimationFrame(animZoom.current);
    setVista({ zoom: ESCALA, ...CENTRO_INICIAL });
  };

  // Al abrir o cerrar el panel cambia el tamaño del mapa: se reacomoda la vista
  useEffect(() => {
    const el = svgRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observador = new ResizeObserver(() => {
      const v = vistaRef.current;
      setVista({ zoom: v.zoom, ...ajustarCentro(v.x, v.y, v.zoom) });
    });
    observador.observe(el);
    return () => observador.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Rueda del mouse: se registra a mano (passive: false) para que la página no haga scroll
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const alGirar = (e: WheelEvent) => {
      e.preventDefault();
      // Continuo: el zoom cambia en proporción a cuánto gira la rueda
      zoomEn(vistaRef.current.zoom * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', alGirar, { passive: false });
    return () => el.removeEventListener('wheel', alGirar);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const alPresionar = (e: React.PointerEvent<SVGSVGElement>) => {
    huboArrastre.current = false;
    arrastre.current = { px: e.clientX, py: e.clientY, cx: centro.x, cy: centro.y, movido: false };
  };

  const alMover = (e: React.PointerEvent<SVGSVGElement>) => {
    const a = arrastre.current;
    if (!a) return;
    const dx = e.clientX - a.px;
    const dy = e.clientY - a.py;
    if (!a.movido && Math.hypot(dx, dy) < 4) return; // pequeño umbral: un clic no mueve el mapa
    if (!a.movido) {
      a.movido = true;
      huboArrastre.current = true;
      setArrastrando(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const k = kmPorPixel();
    const z = vistaRef.current.zoom;
    setVista({ zoom: z, ...ajustarCentro(a.cx - dx * k, a.cy - dy * k, z) });
  };

  const alSoltar = () => {
    arrastre.current = null;
    setArrastrando(false);
  };

  const ANCHO_VISTA = anchoVista(vista.zoom);
  const ALTO_VISTA = altoVista(vista.zoom);
  const viewBox = `${centro.x - ANCHO_VISTA / 2} ${centro.y - ALTO_VISTA / 2} ${ANCHO_VISTA} ${ALTO_VISTA}`;

  // En el mapa se dibujan los pedidos ya asignados a un vehículo: planificados, en ruta, o que
  // figuran como parada pendiente de alguna ruta. Así toda línea de ruta termina en un punto.
  // Si el usuario selecciona explícitamente un pedido desde el panel (aunque esté REGISTRADO o ENTREGADO),
  // también se muestra para que pueda ubicarlo en el mapa.
  const listaRutas = Array.isArray(rutas) ? rutas : [];
  const listaPedidos = Array.isArray(pedidos) ? pedidos : [];
  const codigosEnRuta = new Set(listaRutas.flatMap((r) => r.codigosPedidos ?? []));
  const pedidoSelCodigo = seleccion?.tipo === 'pedido' ? seleccion.codigo : (selectedPedidoCodigo ?? null);
  const unidadesConPedidoSel = new Set(
    pedidoSelCodigo
      ? listaRutas
          .filter(
            (r) =>
              (r.codigosPedidos ?? []).includes(pedidoSelCodigo) &&
              (!selectedUnidadCodigo || r.unidadCodigo === selectedUnidadCodigo),
          )
          .map((r) => r.unidadCodigo)
      : [],
  );
  // En la operación diaria también se ven los pedidos "por atender" (REGISTRADO): recién ingresados por
  // Registro, aún sin vehículo. Si no, un pedido nuevo no aparecía hasta la siguiente planificación.
  // Operación diaria: un pedido solo se ve entre su registro y su plazo límite; entregado o vencido, sale del
  // mapa (en las simulaciones un pedido vencido sigue visible: es el incumplimiento que se evalúa)
  const pedidosVisibles = listaPedidos.filter(
    (p) =>
      p &&
      p.destino &&
      (p.codigo === pedidoSelCodigo ||
        (p.estado !== 'ENTREGADO' &&
          !(mostrarPorAtender && typeof p.holguraMin === 'number' && p.holguraMin < 0) &&
          (p.estado === 'PLANIFICADO' ||
            p.estado === 'EN_RUTA' ||
            codigosEnRuta.has(p.codigo) ||
            (mostrarPorAtender && p.estado === 'REGISTRADO')))),
  );
  // El pedido seleccionado se dibuja al final para quedar siempre al frente de otros pines
  const pedidosOrdenados = pedidoSelCodigo
    ? [
        ...pedidosVisibles.filter((p) => p.codigo !== pedidoSelCodigo),
        ...pedidosVisibles.filter((p) => p.codigo === pedidoSelCodigo),
      ]
    : pedidosVisibles;

  // La matriz tiene 70 de ancho por 50 de alto: 1 unidad SVG = 1 km.
  // El origen del backend está abajo a la izquierda y el de SVG arriba a la izquierda:
  const toSvgX = (x: number) => x;
  const toSvgY = (y: number) => 50 - y;

  // ---- Movimiento continuo: horario de cada ruta + reloj simulado estimado entre consultas ----
  const horarios = useMemo(() => {
    const m = new Map<string, Horario>();
    rutas.forEach((r) => {
      const tr = trazados.get(r.unidadCodigo);
      // Los índices del horario apuntan a caminoCompleto, que es el camino del trazado
      if (!tr || !r.horario || !r.caminoCompleto || r.caminoCompleto.length < 2) return;
      const h = crearHorario(tr, r.horario);
      if (h) m.set(r.unidadCodigo, h);
    });
    return m;
  }, [rutas, trazados]);

  const instanteMs = parsearFechaLocal(reloj?.instanteActual);
  const factorReloj = reloj?.factorAceleracion && reloj.factorAceleracion > 0 ? reloj.factorAceleracion : 1;
  const relojCorriendo = !!reloj?.corriendo && !pausado;
  const relojDisponible = instanteMs !== null;

  // Última hora simulada recibida y en qué momento (real) llegó; entre consultas se extrapola
  const relojRef = useRef<{ ms: number; recibido: number; factor: number; corriendo: boolean } | null>(null);
  const mostradoRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (instanteMs === null) {
      relojRef.current = null;
      mostradoRef.current = null;
      return;
    }
    relojRef.current = { ms: instanteMs, recibido: performance.now(), factor: factorReloj, corriendo: relojCorriendo };
  }, [instanteMs, factorReloj, relojCorriendo]);

  /** Hora simulada que se muestra ahora: estimada entre consultas y corregida con suavidad (sin congelarse) */
  const ultimoCuadroRef = useRef<number | null>(null);
  const simAhora = (ahora: number): number | null => {
    const r = relojRef.current;
    if (!r) return null;
    const objetivo = r.ms + (r.corriendo ? Math.min(ahora - r.recibido, MAX_EXTRAPOLACION_MS) * r.factor : 0);
    const dt = ultimoCuadroRef.current === null ? 0 : ahora - ultimoCuadroRef.current;
    ultimoCuadroRef.current = ahora;
    const ms = suavizarReloj(mostradoRef.current, objetivo, dt, r.corriendo, r.factor);
    mostradoRef.current = ms;
    return ms;
  };

  const horariosRef = useRef(horarios);
  horariosRef.current = horarios;
  const trazadosRef = useRef(trazados);
  trazadosRef.current = trazados;
  const averiadosRef = useRef(new Set<string>());
  averiadosRef.current = new Set(
    (Array.isArray(unidades) ? unidades : []).filter((u) => u.estadoOperativo === 'AVERIADA').map((u) => u.codigo),
  );

  const rutaDe = useMemo(() => new Map(rutas.map((r) => [r.unidadCodigo, r])), [rutas]);
  const rutaDeRef = useRef(rutaDe);
  rutaDeRef.current = rutaDe;
  const almacenesRef = useRef(almacenes);
  almacenesRef.current = almacenes;

  /** Determina si una coordenada (x, y) coincide con la ubicación de algún almacén */
  const esPosicionAlmacen = (x: number, y: number): boolean =>
    almacenes.some(
      (alm) =>
        alm.ubicacion &&
        Math.abs(alm.ubicacion.posX - x) < 0.1 &&
        Math.abs(alm.ubicacion.posY - y) < 0.1,
    );

  /** Determina si un vehículo se encuentra en ruta activa */
  const estaEnRuta = (u: UnidadTransporte): boolean => {
    if (u.estadoOperativo !== 'EN_RUTA') return false;
    const r = rutaDe.get(u.codigo);
    if (!r) return false;
    const ms = mostradoRef.current;
    if (ms !== null && r.horario) {
      if (ms < r.horario.salida) return false;
      if (r.horario.retorno !== undefined && ms >= r.horario.retorno) return false;
    }
    const tienePendientes = (r.codigosPedidos?.length ?? 0) > 0;
    if (!tienePendientes && esPosicionAlmacen(u.ubicacionActual.posX, u.ubicacionActual.posY)) {
      return false;
    }
    return true;
  };

  /** Línea de lo que le falta recorrer: desde donde está dibujado el vehículo hasta el final del camino */
  const caminoRestante = (tr: Trazado, s: number, x: number, y: number): string => {
    const partes = [`M ${toSvgX(x)} ${toSvgY(y)}`];
    for (let i = 0; i < tr.pts.length; i++) {
      if (tr.acum[i] > s + 1e-6) partes.push(`L ${toSvgX(tr.pts[i][0])} ${toSvgY(tr.pts[i][1])}`);
    }
    return partes.join(' ');
  };

  /** Ubica cada vehículo con horario en su posición para la hora simulada actual */
  const dibujarContinuo = (ahora: number) => {
    const ms = simAhora(ahora);
    if (ms === null) return;
    horariosRef.current.forEach((h, codigo) => {
      if (averiadosRef.current.has(codigo)) return;
      const tr = trazadosRef.current.get(codigo);
      const nodo = nodoVehiculo.current.get(codigo);
      if (!tr || !nodo) return;
      const s = distanciaEn(h, ms);
      const { x, y, ang } = puntoEn(tr, s);

      // Si el vehículo está en la misma posición que el almacén y no está en ruta activa, desaparece del mapa
      const enAlm = almacenesRef.current.some(
        (alm) =>
          alm.ubicacion &&
          Math.abs(alm.ubicacion.posX - x) < 0.1 &&
          Math.abs(alm.ubicacion.posY - y) < 0.1,
      );
      const r = rutaDeRef.current.get(codigo);
      const antesDeSalida = r?.horario ? ms < r.horario.salida : ms < h.t[0];
      const despuesDeRetorno = r?.horario?.retorno !== undefined && ms >= r.horario.retorno;

      if (enAlm && (antesDeSalida || despuesDeRetorno)) {
        nodo.style.display = 'none';
        lineaRuta.current.get(codigo)?.setAttribute('d', '');
        return;
      }
      nodo.style.display = '';

      nodo.setAttribute('transform', `translate(${toSvgX(x)} ${toSvgY(y)})`);
      giroVehiculo.current.get(codigo)?.setAttribute('transform', `rotate(${-ang})`);
      lineaRuta.current.get(codigo)?.setAttribute('d', caminoRestante(tr, s, x, y));
      recorrido.current.set(codigo, { clave: tr.clave, s });
    });
  };
  const dibujarContinuoRef = useRef(dibujarContinuo);
  dibujarContinuoRef.current = dibujarContinuo;

  // Un cuadro por refresco de pantalla mientras el mapa esté abierto
  useEffect(() => {
    let id = 0;
    const paso = (momento: number) => {
      dibujarContinuoRef.current(momento);
      id = requestAnimationFrame(paso);
    };
    id = requestAnimationFrame(paso);
    return () => cancelAnimationFrame(id);
  }, []);

  // Tras cada render se ubican de inmediato, para que nadie aparezca un instante en otro lugar
  useLayoutEffect(() => {
    dibujarContinuoRef.current(performance.now());
  });

  // Respaldo para vehículos sin horario (o sin reloj): cada vez que llegan posiciones nuevas, recorre
  // su camino desde donde está dibujado hasta su nueva posición, en lo que tarda la siguiente consulta.
  useLayoutEffect(() => {
    const ahora = performance.now();
    (Array.isArray(unidades) ? unidades : []).forEach((u) => {
      const t = trazados.get(u.codigo);
      if (!t || u.estadoOperativo === 'AVERIADA') {
        animaciones.current.delete(u.codigo);
        recorrido.current.delete(u.codigo);
        ultimaPosBackend.current.delete(u.codigo);
        return;
      }
      if (relojDisponible && horarios.has(u.codigo)) {
        // Lo mueve el movimiento continuo
        animaciones.current.delete(u.codigo);
        ultimaPosBackend.current.delete(u.codigo);
        return;
      }
      const previo = recorrido.current.get(u.codigo);
      const mismaRuta = previo?.clave === t.clave;

      // Posición enviada por el backend: si es la misma que la vez anterior (por ejemplo, en pausa),
      // el vehículo se queda quieto donde está dibujado en vez de seguir avanzando
      const posBackend = `${u.ubicacionActual.posX},${u.ubicacionActual.posY}`;
      const sinCambio = ultimaPosBackend.current.get(u.codigo) === posBackend;
      ultimaPosBackend.current.set(u.codigo, posBackend);

      if (mismaRuta && (pausado || sinCambio)) {
        animaciones.current.set(u.codigo, { t, s0: previo!.s, s1: previo!.s, t0: ahora });
        return;
      }
      const sDestino = proyectar(t, u.ubicacionActual.posX, u.ubicacionActual.posY, mismaRuta ? previo!.s : 0);
      const sInicio = mismaRuta ? previo!.s : sDestino; // ruta nueva: aparece directamente en su lugar
      animaciones.current.set(u.codigo, { t, s0: sInicio, s1: Math.max(sInicio, sDestino), t0: ahora });
    });

    const dibujar = (momento: number) => {
      animaciones.current.forEach((a, codigo) => {
        const f = Math.min(1, (momento - a.t0) / DURACION_MOVIMIENTO_MS);
        const s = a.s0 + (a.s1 - a.s0) * f;
        const { x, y, ang } = puntoEn(a.t, s);
        nodoVehiculo.current.get(codigo)?.setAttribute('transform', `translate(${toSvgX(x)} ${toSvgY(y)})`);
        giroVehiculo.current.get(codigo)?.setAttribute('transform', `rotate(${-ang})`);
        lineaRuta.current.get(codigo)?.setAttribute('d', caminoRestante(a.t, s, x, y));
        recorrido.current.set(codigo, { clave: a.t.clave, s });
        if (f >= 1) animaciones.current.delete(codigo);
      });
      cuadro.current = animaciones.current.size > 0 ? requestAnimationFrame(dibujar) : null;
    };

    // Primer cuadro inmediato (antes de pintar) para que nadie aparezca en la esquina del mapa
    dibujar(ahora);
    if (cuadro.current === null && animaciones.current.size > 0) cuadro.current = requestAnimationFrame(dibujar);
    return () => {
      if (cuadro.current !== null) cancelAnimationFrame(cuadro.current);
      cuadro.current = null;
    };
  }, [unidades, trazados, pausado, horarios, relojDisponible]);

  // ---- Qué vehículos se dibujan ----
  // Cuando los vehículos estén en la misma posición que el almacén y no estén en ruta, desaparecen del mapa.
  // Solo se dibujan los que tienen trabajo y no están inactivos en el almacén.
  const ahoraMs = Date.now();
  const VENTANA_MOVIMIENTO_MS = 60000; // sigue visible un rato tras moverse (p. ej. mientras entrega)
  const conTrabajo = new Set<string>();
  unidades.forEach((u) => {
    const ult = ultimoMovimiento.current.get(u.codigo);
    const cambio = !!ult && (ult.x !== u.ubicacionActual.posX || ult.y !== u.ubicacionActual.posY);
    const t = cambio ? ahoraMs : ult?.t ?? 0;
    ultimoMovimiento.current.set(u.codigo, { x: u.ubicacionActual.posX, y: u.ubicacionActual.posY, t });

    const enAlm = esPosicionAlmacen(u.ubicacionActual.posX, u.ubicacionActual.posY);
    const enRuta = estaEnRuta(u);
    // Si está en el almacén y no está en ruta, no debe considerarse como activo en el mapa
    if (enAlm && !enRuta) return;

    if (
      rutaDe.has(u.codigo) ||
      u.estadoOperativo === 'EN_RUTA' ||
      u.estadoOperativo === 'AVERIADA' ||
      ahoraMs - t < VENTANA_MOVIMIENTO_MS ||
      u.codigo === selectedUnidadCodigo
    ) {
      conTrabajo.add(u.codigo);
    }
  });

  const visibles = (SOLO_VEHICULOS_CON_TRABAJO ? unidades.filter((u) => conTrabajo.has(u.codigo)) : unidades).filter(
    (u) => {
      const enAlm = esPosicionAlmacen(u.ubicacionActual.posX, u.ubicacionActual.posY);
      const enRuta = estaEnRuta(u);
      return !(enAlm && !enRuta);
    },
  );

  // Tipo de avería de cada vehículo: del propio vehículo si el backend lo manda; si no, de la lista de averías
  const tipoAveriaDe = (u: UnidadTransporte): string => tipoAveriaInformado(u) ?? '1';
  const tipoAveriaInformado = (u: UnidadTransporte): string | null => {
    const propio = numeroTipoAveria(campo(u, ['tipoAveria', 'tipoAveriaActual', 'averiaTipo', 'tipoAveriaActiva']));
    if (propio) return propio;
    const registrada = [...averias]
      .reverse()
      .find((a) => (a.idUnidad ?? a.unidadCodigo) === u.codigo && a.activa !== false);
    return registrada ? numeroTipoAveria(registrada.tipo ?? registrada.tipoAveria) : null;
  };

  /** Desplaza suavemente el mapa si el punto elegido queda fuera (o muy cerca del borde) de la vista actual */
  const enfocarPunto = (mapX: number, mapY: number) => {
    const el = svgRef.current;
    if (!el) return;
    const v = vistaRef.current;
    const sx = toSvgX(mapX);
    const sy = toSvgY(mapY);
    const r = el.getBoundingClientRect();
    const k = kmPorPixel(v.zoom);
    const visW = r && k ? r.width * k : anchoVista(v.zoom);
    const visH = r && k ? r.height * k : altoVista(v.zoom);
    if (Math.abs(sx - v.x) <= visW * 0.38 && Math.abs(sy - v.y) <= visH * 0.38) return;
    const destino = ajustarCentro(sx, sy, v.zoom);
    if (animZoom.current !== null) cancelAnimationFrame(animZoom.current);
    const inicio = performance.now();
    const x0 = v.x;
    const y0 = v.y;
    const z = v.zoom;
    const paso = (t: number) => {
      const f = Math.min(1, (t - inicio) / 260);
      const ease = 1 - Math.pow(1 - f, 3);
      setVista({ zoom: z, x: x0 + (destino.x - x0) * ease, y: y0 + (destino.y - y0) * ease });
      animZoom.current = f < 1 ? requestAnimationFrame(paso) : null;
    };
    animZoom.current = requestAnimationFrame(paso);
  };

  // Sincroniza el popup y la vista cuando se selecciona un pedido, vehículo o almacén desde el panel lateral
  const prevPropsSelRef = useRef<{ pedido: string | null; unidad: string | null; almacen: string | null }>({
    pedido: selectedPedidoCodigo ?? null,
    unidad: selectedUnidadCodigo ?? null,
    almacen: selectedAlmacenCodigo ?? null,
  });
  useEffect(() => {
    const ped = selectedPedidoCodigo ?? null;
    const uni = selectedUnidadCodigo ?? null;
    const alm = selectedAlmacenCodigo ?? null;
    const prev = prevPropsSelRef.current;
    prevPropsSelRef.current = { pedido: ped, unidad: uni, almacen: alm };

    if (ped !== prev.pedido) {
      if (ped) {
        setSeleccion({ tipo: 'pedido', codigo: ped });
        const p = listaPedidos.find((x) => x.codigo === ped);
        if (p?.destino) enfocarPunto(p.destino.posX, p.destino.posY);
        return;
      }
      if (!uni && !alm) {
        setSeleccion((curr) => (curr?.tipo === 'pedido' ? null : curr));
      }
    }
    if (uni !== prev.unidad) {
      if (uni && !ped) {
        const u = unidades.find((x) => x.codigo === uni);
        const ocultoEnAlm = u && esPosicionAlmacen(u.ubicacionActual.posX, u.ubicacionActual.posY) && !estaEnRuta(u);
        if (u && !ocultoEnAlm) {
          setSeleccion({ tipo: 'vehiculo', codigo: uni });
          const pos = posicionDibujada(u);
          enfocarPunto(pos.posX, pos.posY);
        } else {
          setSeleccion(null);
        }
        return;
      }
      if (!uni && !ped && !alm) {
        setSeleccion((curr) => (curr?.tipo === 'vehiculo' ? null : curr));
      }
    }
    if (alm !== prev.almacen) {
      if (alm) {
        setSeleccion({ tipo: 'almacen', codigo: alm });
        const a = almacenes.find((x) => x.codigo === alm);
        if (a?.ubicacion) enfocarPunto(a.ubicacion.posX, a.ubicacion.posY);
        return;
      }
      if (!uni && !ped) {
        setSeleccion((curr) => (curr?.tipo === 'almacen' ? null : curr));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPedidoCodigo, selectedUnidadCodigo, selectedAlmacenCodigo]);

  // Esc cierra el popup o cancela el modo "elegir ubicación en el mapa"
  useEffect(() => {
    if (!hayResaltado && !eligiendoUbicacion) return;
    const alTeclear = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (eligiendoUbicacion) onCancelarElegirUbicacion?.();
      else limpiarRef.current();
    };
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [hayResaltado, eligiendoUbicacion, onCancelarElegirUbicacion]);

  // Si el vehículo seleccionado está en el almacén y no está en ruta, cerrar el popup
  useEffect(() => {
    if (seleccion?.tipo === 'vehiculo') {
      const u = unidades.find((x) => x.codigo === seleccion.codigo);
      if (u && esPosicionAlmacen(u.ubicacionActual.posX, u.ubicacionActual.posY) && !estaEnRuta(u)) {
        setSeleccion(null);
      }
    }
  }, [seleccion, unidades, almacenes]);

  // El popup sigue a su ícono en cada cuadro (el vehículo se mueve, y el mapa se arrastra o hace zoom)
  useEffect(() => {
    if (!seleccion) return;
    let cuadroPopup = 0;
    const seguir = () => {
      const svg = svgRef.current;
      const cont = contenedorRef.current;
      const pop = popupRef.current;
      const el = svg?.querySelector(`[data-sel="${claveSel(seleccion)}"]`) as SVGGraphicsElement | null;
      if (cont && pop) {
        if (!el) {
          pop.style.visibility = 'hidden'; // por ejemplo, si se ocultó con los filtros
        } else {
          const rc = cont.getBoundingClientRect();
          const ri = el.getBoundingClientRect();
          const ancho = pop.offsetWidth;
          const alto = pop.offsetHeight;
          // A la derecha del ícono; si no entra, a la izquierda. Siempre dentro del mapa.
          let x = ri.right - rc.left + 10;
          if (x + ancho > rc.width - 8) x = ri.left - rc.left - ancho - 10;
          const y = limitar(ri.top - rc.top + ri.height / 2 - alto / 2, 8, rc.height - alto - 8);
          pop.style.transform = `translate(${Math.max(8, x)}px, ${y}px)`;
          pop.style.visibility = 'visible';
        }
      }
      cuadroPopup = requestAnimationFrame(seguir);
    };
    cuadroPopup = requestAnimationFrame(seguir);
    return () => cancelAnimationFrame(cuadroPopup);
  }, [seleccion]);

  // ---- Registrar una avería desde el mapa (FAQ 3: las averías se registran en el visualizador) ----
  const [registrandoAveria, setRegistrandoAveria] = useState(false);
  const [avisoAveria, setAvisoAveria] = useState<{ codigo: string; texto: string; error: boolean } | null>(null);

  /** Esquina en la que el operario ve al vehículo: ahí queda detenido por la avería */
  const posicionDibujada = (u: UnidadTransporte): Ubicacion => {
    const tr = trazados.get(u.codigo);
    const rec = recorrido.current.get(u.codigo);
    if (tr && rec && rec.clave === tr.clave) {
      const { x, y } = puntoEn(tr, rec.s);
      return { posX: Math.round(x), posY: Math.round(y) };
    }
    return u.ubicacionActual;
  };

  const registrarAveria = async (u: UnidadTransporte, n: '1' | '2' | '3') => {
    setRegistrandoAveria(true);
    try {
      await averiasApi.registrar({ idUnidad: u.codigo, tipo: `TIPO_${n}`, ubicacion: posicionDibujada(u) });
      setAvisoAveria({ codigo: u.codigo, texto: `Avería tipo ${n} registrada. ${AVERIA_TIPO[n].detalle}.`, error: false });
    } catch (err: unknown) {
      const resp = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      setAvisoAveria({ codigo: u.codigo, texto: resp ?? 'No se pudo registrar la avería.', error: true });
    } finally {
      setRegistrandoAveria(false);
    }
  };

  /**
   * Si el vehículo está detenido en una parada según su horario: la hora de acondicionamiento en el
   * cliente (FAQ 14) o el trasvase de una ruta de rescate. Usa la misma hora simulada que se dibuja.
   */
  const actividadEnParada = (r?: RutaMapa): string | null => {
    const ms = mostradoRef.current;
    const h = r?.horario;
    if (ms === null || !h) return null;
    for (let i = 0; i < h.paradas.length; i++) {
      const p = h.paradas[i];
      if (ms >= p.llegada && ms < p.salida) {
        return i === 0 && r?.rescataA ? `Trasvasando la carga de ${r.rescataA}` : 'Entregando producto';
      }
    }
    return null;
  };

  // ---- Contenido del popup según lo seleccionado ----
  const contenidoPopup = (() => {
    if (!seleccion) return null;
    if (seleccion.tipo === 'vehiculo') {
      const u = unidades.find((x) => x.codigo === seleccion.codigo);
      if (!u) return null;
      const d = DATOS_TIPO[u.tipoNombre];
      const capacidad = u.capacidadMaxima || d?.capacidad || 0;
      const pendientes = rutaDe.get(u.codigo)?.codigosPedidos ?? [];
      const est = ESTADO_UNIDAD[u.estadoOperativo] ?? { texto: u.estadoOperativo, clase: 'bg-gray-50 text-gray-700 border-gray-200' };
      return {
        color: COLOR_TIPO[u.tipoNombre] ?? COLOR_TIPO.Bicicleta,
        titulo: `${u.tipoNombre} ${u.codigo}`,
        insignia: <InsigniaPopup texto={est.texto} clase={est.clase} />,
        cuerpo: (
          <>
            <div>
              <div className="flex justify-between mb-1">
                <span className="text-gray-400">Carga</span>
                <span className="font-semibold text-gray-800">{u.cargaActual}/{capacidad} paquetes</span>
              </div>
              <BarraPopup valor={u.cargaActual} total={capacidad} color={COLOR_TIPO[u.tipoNombre] ?? '#3B82F6'} />
            </div>
            <FilaPopup etiqueta="Pendientes">
              {(() => {
                const actividad = actividadEnParada(rutaDe.get(u.codigo));
                if (actividad) return pendientes.length > 0 ? `${actividad} · quedan ${pendientes.length}` : actividad;
                if (pendientes.length > 0) return `${pendientes.length} · sigue ${pendientes[0]}`;
                const rescatadores = rutas.filter((r) => r.rescataA === u.codigo).map((r) => r.unidadCodigo);
                if (rescatadores.length > 0) return `En rescate por ${rescatadores.join(', ')}`;
                return rutaDe.has(u.codigo) ? 'Regresando al almacén' : 'Sin ruta asignada';
              })()}
            </FilaPopup>
            {rutaDe.get(u.codigo)?.rescataA && (
              <FilaPopup etiqueta="Rescate">
                <span className="font-semibold text-red-700">Trasvase de la carga de {rutaDe.get(u.codigo)?.rescataA}</span>
              </FilaPopup>
            )}
            {(() => {
              const rescatadores = rutas.filter((r) => r.rescataA === u.codigo).map((r) => r.unidadCodigo);
              if (rescatadores.length === 0) return null;
              return (
                <FilaPopup etiqueta="Socorro">
                  <span className="font-semibold text-emerald-700">En camino / trasvase: {rescatadores.join(', ')}</span>
                </FilaPopup>
              );
            })()}
            {u.estadoOperativo === 'AVERIADA' && (() => {
              const info = AVERIA_TIPO[tipoAveriaDe(u)];
              return (
                <FilaPopup etiqueta="Avería">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: info.color }} />
                    {info.nombre} · {info.riesgo}
                  </span>
                </FilaPopup>
              );
            })()}
            {u.estadoOperativo === 'EN_REFRIGERIO' && (
              <FilaPopup etiqueta="Refrigerio">
                <span className="font-semibold text-sky-700">Conductor comiendo en el almacén (60 min): no se le puede asignar</span>
              </FilaPopup>
            )}
            <FilaPopup etiqueta="Ubicación">({u.ubicacionActual.posX}, {u.ubicacionActual.posY})</FilaPopup>
            {u.estadoOperativo !== 'AVERIADA' && u.estadoOperativo !== 'EN_MANTENIMIENTO' && (
              <div className="pt-1">
                <div className="text-gray-400 mb-1">Registrar avería</div>
                <div className="flex gap-1.5">
                  {(['1', '2', '3'] as const).map((n) => (
                    <button
                      key={n}
                      type="button"
                      disabled={registrandoAveria}
                      title={`${AVERIA_TIPO[n].nombre}: ${AVERIA_TIPO[n].detalle}`}
                      onClick={(e) => { e.stopPropagation(); void registrarAveria(u, n); }}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded-md border border-gray-200 px-2 py-1 font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      <svg viewBox="-0.6 -0.6 1.2 1.05" className="w-3.5 h-3.5" aria-hidden="true">
                        <polygon points="0,-0.55 0.5,0.36 -0.5,0.36" fill={AVERIA_TIPO[n].color} stroke="#111827" strokeWidth="0.07" />
                      </svg>
                      Tipo {n}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {avisoAveria?.codigo === u.codigo && (
              <p className={`text-[11px] ${avisoAveria.error ? 'text-red-600' : 'text-green-700'}`}>{avisoAveria.texto}</p>
            )}
            <FilaPopup etiqueta="Velocidad · costo">
              {u.velocidadPromedioKmH || d?.velocidad} km/h · S/ {u.costoPorKm || d?.costoKm}/km
            </FilaPopup>
          </>
        ),
      };
    }
    if (seleccion.tipo === 'almacen') {
      const a = almacenes.find((x) => x.codigo === seleccion.codigo);
      if (!a) return null;
      const esNorte = /n[-\s]?o/i.test(a.nombre) || a.nombre.toLowerCase().includes('norte');
      const color = a.tipo === 'CENTRAL' ? COLOR_ALMACEN.central : esNorte ? COLOR_ALMACEN.norte : COLOR_ALMACEN.este;
      const ilimitado = a.tipo === 'CENTRAL' || a.stockActual === null || a.stockActual === undefined;
      const capacidad = a.capacidadMaxima ?? 1000;
      return {
        color,
        titulo: a.nombre,
        insignia: <InsigniaPopup texto={a.tipo === 'CENTRAL' ? 'Central' : 'Intermedio'} clase="bg-gray-50 text-gray-700 border-gray-200" />,
        cuerpo: ilimitado ? (
          <FilaPopup etiqueta="Stock">∞ Ilimitado</FilaPopup>
        ) : (
          <>
            <div>
              <div className="flex justify-between mb-1">
                <span className="text-gray-400">Stock</span>
                <span className="font-semibold text-gray-800">{a.stockActual}/{capacidad}</span>
              </div>
              <BarraPopup valor={a.stockActual ?? 0} total={capacidad} color={color} />
            </div>
            <FilaPopup etiqueta="Recarga">Diaria, 23:59</FilaPopup>
          </>
        ),
      };
    }
    // Pedido
    const p = pedidos.find((x) => x.codigo === seleccion.codigo);
    if (!p) return null;
    const cri = CRITICIDAD[p.criticidad] ?? { texto: p.criticidad, clase: 'bg-gray-50 text-gray-700 border-gray-200' };
    const asignados = listaRutas.filter((r) => (r.codigosPedidos ?? []).includes(p.codigo)).map((r) => r.unidadCodigo);
    const cantidad = campo(p, ['cantidad', 'cantidadPaquetes', 'cantidadProductos', 'numPaquetes']);
    const limite = campo(p, ['fechaHoraLimite', 'fechaLimite', 'plazoLimite', 'horaLimite', 'fechaEntregaLimite']);
    const cliente = campo(p, ['clienteNombre', 'cliente', 'idCliente', 'codigoCliente']);
    return {
      color: COLOR_CRITICIDAD[p.criticidad] ?? '#2563EB',
      titulo: `Pedido ${p.codigo}`,
      insignia: <InsigniaPopup texto={cri.texto} clase={cri.clase} />,
      cuerpo: (
        <>
          <FilaPopup etiqueta="Estado">{ESTADO_PEDIDO[p.estado] ?? p.estado}</FilaPopup>
          {cantidad !== undefined && <FilaPopup etiqueta="Cantidad">{String(cantidad)} paquetes</FilaPopup>}
          {limite !== undefined && (
            <FilaPopup etiqueta="Plazo límite">
              {new Date(String(limite)).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
            </FilaPopup>
          )}
          {cliente !== undefined && <FilaPopup etiqueta="Cliente">{String(cliente)}</FilaPopup>}
          <FilaPopup etiqueta="Destino">({p.destino.posX}, {p.destino.posY})</FilaPopup>
          <FilaPopup etiqueta="Asignado a">{asignados.length > 0 ? asignados.join(', ') : 'Sin asignar'}</FilaPopup>
        </>
      ),
    };
  })();

  return (
    <div ref={contenedorRef} className="relative w-full h-full min-h-[480px] bg-[#f8fafc] rounded-xl border border-gray-200 overflow-hidden">
      <svg
        ref={svgRef}
        className={`w-full h-full bg-[#f8fafc] touch-none ${
          arrastrando ? 'cursor-grabbing' : eligiendoUbicacion ? 'cursor-crosshair' : 'cursor-grab'
        }`}
        viewBox={viewBox}
        preserveAspectRatio="xMidYMid meet"
        onPointerDown={alPresionar}
        onPointerMove={alMover}
        onPointerUp={alSoltar}
        onPointerLeave={alSoltar}
        onClickCapture={(e) => {
          if (!eligiendoUbicacion || !onElegirUbicacion) return;
          e.stopPropagation();
          if (huboArrastre.current) return;
          const svg = svgRef.current;
          const ctm = svg?.getScreenCTM();
          if (!svg || !ctm) return;
          const pt = svg.createSVGPoint();
          pt.x = e.clientX;
          pt.y = e.clientY;
          const local = pt.matrixTransform(ctm.inverse());
          onElegirUbicacion({
            posX: Math.round(limitar(local.x, 0, 70)),
            posY: Math.round(limitar(50 - local.y, 0, 50)),
          });
        }}
        onClick={() => { if (!huboArrastre.current) limpiarSeleccion(); }}
      >
        {/* Sombra suave para que pines, vehículos y almacenes resalten sobre la cuadrícula */}
        <defs>
          {/* En proporción al tamaño de cada ícono, así sirve igual para pines, vehículos y almacenes */}
          <filter id="sombraIcono" x="-60%" y="-60%" width="220%" height="220%" primitiveUnits="objectBoundingBox">
            <feDropShadow dx="0" dy="0.05" stdDeviation="0.04" floodColor="#0F172A" floodOpacity="0.35" />
          </filter>
        </defs>

        {/* Cuadros de relleno fuera de la ciudad, más tenues, para que los bordes no queden
            en blanco y aun así se distinga dónde termina el área de 70 × 50 km */}
        <g stroke="#E2E8F0" strokeWidth="0.05">
          {Array.from({ length: 111 }).map((_, i) => (
            <line key={`ev-${i}`} x1={i - 20} y1={-20} x2={i - 20} y2={70} />
          ))}
          {Array.from({ length: 91 }).map((_, i) => (
            <line key={`eh-${i}`} x1={-20} y1={i - 20} x2={90} y2={i - 20} />
          ))}
        </g>

        {/* Cuadrícula de la ciudad: una línea cada 1 km */}
        <g stroke="#CBD5E1" strokeWidth="0.05">
          {Array.from({ length: 71 }).map((_, i) => (
            <line key={`v-${i}`} x1={i} y1={0} x2={i} y2={50} />
          ))}
          {Array.from({ length: 51 }).map((_, i) => (
            <line key={`h-${i}`} x1={0} y1={i} x2={70} y2={i} />
          ))}
        </g>

        {/* Rutas planificadas: punteadas con el color de su vehículo (azul auto, morado moto, rosa bici).
            La del vehículo seleccionado se ve más gruesa y las demás se atenúan. */}
        {rutas.map((r) => {
          if (r.puntos.length < 2) return null;
          const unidadRuta = unidades.find((u) => u.codigo === r.unidadCodigo);
          if (unidadRuta && !pasaFiltroUnidad(unidadRuta, filtros)) return null; // vehículo oculto con los filtros
          const colorRuta = unidadRuta ? COLOR_TIPO[unidadRuta.tipoNombre] ?? '#6B7280' : '#6B7280';
          if (
            unidadRuta &&
            esPosicionAlmacen(unidadRuta.ubicacionActual.posX, unidadRuta.ubicacionActual.posY) &&
            !estaEnRuta(unidadRuta)
          ) {
            return null; // si la unidad está en el almacén y no en ruta, no mostrar trazo residual
          }
          const codigoSel = seleccion?.tipo === 'vehiculo' ? seleccion.codigo : selectedUnidadCodigo;
          const contienePedidoSel =
            !!pedidoSelCodigo &&
            (r.codigosPedidos?.includes(pedidoSelCodigo) ?? false) &&
            (!selectedUnidadCodigo || r.unidadCodigo === selectedUnidadCodigo);
          const esSel = (codigoSel === r.unidadCodigo) || contienePedidoSel;
          const hayOtraSel = (!!codigoSel || !!pedidoSelCodigo) && !esSel;
          let d: string;
          const trazado = trazados.get(r.unidadCodigo);
          const dibujado = recorrido.current.get(r.unidadCodigo);
          if (trazado && dibujado && dibujado.clave === trazado.clave) {
            // Pegada al vehículo: desde donde está dibujado hasta el final de su camino
            const { x, y } = puntoEn(trazado, dibujado.s);
            d = caminoRestante(trazado, dibujado.s, x, y);
          } else if (r.esCamino) {
            // El backend ya entrega esquina por esquina esquivando bloqueos, por eso basta unirlas
            d = r.puntos.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toSvgX(pt.posX)} ${toSvgY(pt.posY)}`).join(' ');
          } else {
            // Si la ruta llega sin camino, se aproxima en forma de L para no dejar de mostrarla
            const tramos: string[] = [];
            r.puntos.forEach((pt, i) => {
              const x = toSvgX(pt.posX);
              const y = toSvgY(pt.posY);
              if (i === 0) {
                tramos.push(`M ${x} ${y}`);
              } else {
                const prevY = toSvgY(r.puntos[i - 1].posY);
                tramos.push(`L ${x} ${prevY} L ${x} ${y}`);
              }
            });
            d = tramos.join(' ');
          }
          return (
            <path
              key={`ruta-${r.unidadCodigo}`}
              ref={(el) => {
                if (el) lineaRuta.current.set(r.unidadCodigo, el);
                else lineaRuta.current.delete(r.unidadCodigo);
              }}
              d={d}
              fill="none"
              stroke={contienePedidoSel ? '#2563EB' : colorRuta}
              strokeOpacity={esSel ? 1 : hayOtraSel ? 0.2 : 0.6}
              strokeWidth={contienePedidoSel ? 0.26 : esSel ? 0.22 : 0.13}
              strokeDasharray={contienePedidoSel ? undefined : '0.45 0.3'}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="pointer-events-none"
            />
          );
        })}

        {/* Bloqueos de calle activos: tramo en negro con una barrera al medio */}
        {(Array.isArray(bloqueos) ? bloqueos : [])
          .filter((b) => b && b.activo)
          .map((b) => {
            const pts = parsePuntos(b.coordenadasNodos);
            if (pts.length < 2) return null;
            const linea = pts.map(([x, y]) => `${toSvgX(x)},${toSvgY(y)}`).join(' ');
            const medio = pts[Math.floor(pts.length / 2)] as [number, number];
            const mx = toSvgX(medio[0]);
            const my = toSvgY(medio[1]);
            return (
              <g key={`bloqueo-${b.codigo ?? b.id}`} className="select-none">
                <polyline points={linea} fill="none" stroke="#111827" strokeWidth="0.2" strokeLinecap="round" strokeLinejoin="round" />
                {/* Barrera de obra: blanca con franjas rojas y borde negro, como las barreras reales */}
                <rect x={mx - 0.45} y={my - 0.28} width="0.9" height="0.56" rx="0.1" fill="white" stroke="#111827" strokeWidth="0.07" />
                <path
                  d={`M ${mx - 0.3} ${my + 0.22} L ${mx - 0.05} ${my - 0.22} M ${mx + 0.05} ${my + 0.22} L ${mx + 0.3} ${my - 0.22}`}
                  stroke="#DC2626"
                  strokeWidth="0.12"
                />
                <text x={mx + 0.65} y={my - 0.35} fontSize="0.5" fontWeight="bold" fill="#111827">Bloqueo</text>
              </g>
            );
          })}

        {/* Pedidos: pin de ubicación con una caja; el color indica su criticidad (semáforo).
            La punta del pin marca el punto exacto de entrega. El seleccionado queda al frente y resalta como los vehículos. */}
        {pedidosOrdenados.map((p) => {
          const px = toSvgX(p.destino.posX);
          const py = toSvgY(p.destino.posY);
          const color = COLOR_CRITICIDAD[p.criticidad] ?? '#2563EB';
          const esPedidoSel = pedidoSelCodigo === p.codigo;
          const atenuarPedido = !!pedidoSelCodigo && !esPedidoSel;
          const escalaPin = esPedidoSel ? ESCALA_PIN * 1.25 : ESCALA_PIN;
          const altoPin = esPedidoSel ? TAMANO_ICONO * 1.25 : TAMANO_ICONO;
          return (
            <g
              key={`pedido-${p.id}`}
              data-sel={`pedido:${p.codigo}`}
              className="cursor-pointer"
              opacity={atenuarPedido ? 0.35 : 1}
              onClick={(e) => {
                if (!huboArrastre.current) onSelectPedido?.(esPedidoSel ? null : p.codigo);
                clicIcono(e, { tipo: 'pedido', codigo: p.codigo });
              }}
            >
              <title>{`Pedido ${p.codigo}`}</title>
              {esPedidoSel && (
                <>
                  <circle
                    cx={px}
                    cy={py - altoPin * 0.62}
                    r={TAMANO_ICONO * 1.2}
                    fill="#3B82F6"
                    fillOpacity="0.16"
                    stroke="#60A5FA"
                    strokeWidth="0.14"
                    className="animate-pulse"
                  />
                  <circle
                    cx={px}
                    cy={py - altoPin * 0.62}
                    r={TAMANO_ICONO * 0.85}
                    fill="none"
                    stroke="#2563EB"
                    strokeWidth="0.2"
                    className="animate-pulse"
                  />
                </>
              )}
              <g transform={`translate(${px}, ${py}) scale(${escalaPin})`} filter="url(#sombraIcono)">
                <PinPedido color={color} />
              </g>
              <text
                x={px}
                y={py - altoPin - 0.18}
                textAnchor="middle"
                fontSize={esPedidoSel ? '0.52' : '0.4'}
                fontWeight="bold"
                fill={esPedidoSel ? '#1D4ED8' : '#334155'}
                stroke="white"
                strokeWidth={esPedidoSel ? '0.16' : '0.12'}
                paintOrder="stroke"
                className="select-none"
              >
                {esPedidoSel || vista.zoom >= 3 ? p.codigo : codigoCorto(p.codigo)}
              </text>
            </g>
          );
        })}

        {/* Almacenes: bodega con su letra, semáforo de ocupación y texto de stock */}
        {almacenes.filter((alm) => pasaFiltroAlmacen(alm, filtros)).map((alm) => {
          const ax = toSvgX(alm.ubicacion.posX);
          const ay = toSvgY(alm.ubicacion.posY);
          const esNoroeste = /n[-\s]?o/i.test(alm.nombre) || alm.nombre.toLowerCase().includes('norte');
          const letra = alm.tipo === 'CENTRAL' ? 'C' : esNoroeste ? 'N' : 'E';
          const color = alm.tipo === 'CENTRAL' ? COLOR_ALMACEN.central : esNoroeste ? COLOR_ALMACEN.norte : COLOR_ALMACEN.este;
          const isCentral = alm.tipo === 'CENTRAL';
          const capAlm = alm.capacidadMaxima || 1000;
          const stockAlm = alm.stockActual ?? (isCentral ? 9999 : 0);
          const pctAlm = isCentral ? 100 : Math.min(100, Math.round((stockAlm / capAlm) * 100));
          const semAlm = nivelSemaforoAlmacen(alm);
          const semAlmColor = isCentral
            ? '#EA580C'
            : semAlm === 'ROJO'
            ? '#EF4444'
            : semAlm === 'AMBAR'
            ? '#F59E0B'
            : semAlm === 'VERDE'
            ? '#22C55E'
            : '#9CA3AF';

          const esSel =
            (seleccion?.tipo === 'almacen' && seleccion.codigo === alm.codigo) ||
            selectedAlmacenCodigo === alm.codigo;

          const semAlmEtq =
            semAlm === 'VACIO' ? 'Vacío' : semAlm === 'ROJO' ? 'Crítico' : semAlm === 'AMBAR' ? 'Medio' : 'Óptimo';
          const tooltip = isCentral
            ? `${alm.nombre} · Stock ilimitado`
            : `${alm.nombre} · Stock: ${stockAlm}/${capAlm} u (${pctAlm}%) · Semáforo: ${semAlmEtq}`;

          return (
            <g
              key={`alm-${alm.codigo}`}
              data-sel={`almacen:${alm.codigo}`}
              transform={`translate(${ax}, ${ay})`}
              className="cursor-pointer"
              onClick={(e) => {
                if (!huboArrastre.current) onSelectAlmacen?.(esSel ? null : alm.codigo);
                clicIcono(e, { tipo: 'almacen', codigo: alm.codigo });
              }}
            >
              <title>{tooltip}</title>
              {/* Anillo de semáforo + vacío visible en el ícono del almacén (C21) */}
              {!isCentral && (
                <circle
                  r={TAMANO_ICONO * 0.92}
                  fill={semAlmColor}
                  fillOpacity="0.18"
                  stroke={semAlmColor}
                  strokeWidth="0.22"
                  className="transition-colors duration-500"
                />
              )}
              {esSel && (
                <circle r={TAMANO_ICONO * 1.2} fill="none" stroke="#60A5FA" strokeWidth="0.18" className="animate-pulse" />
              )}
              <g transform={`scale(${ESCALA_BODEGA})`} filter="url(#sombraIcono)">
                <Bodega color={color} letra={letra} />
              </g>

              {/* Semáforo de stock del almacén: verde > 50 %, ámbar 16-50 %, rojo ≤ 15 %, gris vacío */}
              {!isCentral && (
                <circle
                  cx={TAMANO_ICONO * 0.6}
                  cy={-TAMANO_ICONO * 0.6}
                  r={0.42}
                  fill={semAlmColor}
                  stroke="#FFFFFF"
                  strokeWidth="0.12"
                  className="transition-[fill] duration-500"
                />
              )}

              {/* Etiqueta de stock debajo del almacén */}
              <text
                y={TAMANO_ICONO * 0.8 + 0.35}
                textAnchor="middle"
                fontSize="0.45"
                fontWeight="bold"
                fill={isCentral || semAlm === 'VERDE' ? '#1F2937' : semAlm === 'VACIO' ? '#6B7280' : semAlmColor}
                stroke="white"
                strokeWidth="0.15"
                paintOrder="stroke"
                className="select-none"
              >
                {isCentral ? '∞' : `${stockAlm}u (${pctAlm}%)`}
              </text>
            </g>
          );
        })}

        {/* Vehículos (estilo GPS): vistos desde arriba, giran para que su frente apunte hacia donde avanzan.
            Con ruta, la animación los hace recorrer su camino calle por calle (ver useLayoutEffect). */}
        {(() => {
          // Vehículos detenidos en el mismo punto se separan un poco en círculo para no taparse
          const grupos = new Map<string, UnidadTransporte[]>();
          visibles.filter((u) => pasaFiltroUnidad(u, filtros)).forEach((u) => {
            const k = `${u.ubicacionActual.posX},${u.ubicacionActual.posY}`;
            grupos.set(k, [...(grupos.get(k) ?? []), u]);
          });

          const elementos: React.ReactNode[] = [];
          grupos.forEach((grupo, clave) => {
            const [gx, gy] = clave.split(',').map(Number);
            const detenidos = grupo.filter((u) => !trazados.has(u.codigo));

            grupo.forEach((u) => {
              const iDet = detenidos.indexOf(u);
              const desp = detenidos.length > 1 && iDet >= 0 ? TAMANO_ICONO : 0;
              const a = iDet >= 0 ? (2 * Math.PI * iDet) / Math.max(1, detenidos.length) - Math.PI / 2 : 0;
              const ux = toSvgX(gx) + desp * Math.cos(a);
              const uy = toSvgY(gy) + desp * Math.sin(a);

              const averiado = u.estadoOperativo === 'AVERIADA';
              const llevaPedidoSel = unidadesConPedidoSel.has(u.codigo);
              const isSelected =
                (seleccion?.tipo === 'vehiculo' && seleccion.codigo === u.codigo) ||
                selectedUnidadCodigo === u.codigo;

              const capU = u.capacidadMaxima || 1;
              const pctU = Math.min(100, Math.round((u.cargaActual / capU) * 100));
              const semU = nivelSemaforoUT(u);
              const semUColor =
                semU === 'ROJO'
                  ? '#EF4444'
                  : semU === 'AMBAR'
                  ? '#F59E0B'
                  : semU === 'VERDE'
                  ? '#22C55E'
                  : '#9CA3AF';

              // "En movimiento" si el backend lo marca en ruta, si tiene una ruta pendiente o si se movió
              const prev = memoriaMov.current.get(u.codigo);
              const seMovio = !!prev && (prev.x !== u.ubicacionActual.posX || prev.y !== u.ubicacionActual.posY);
              const enMovimiento = u.estadoOperativo === 'EN_RUTA' || rutaDe.has(u.codigo) || seMovio;
              // Cada vehículo conserva el color de su tipo; detenido o averiado se ve atenuado
              const color = COLOR_TIPO[u.tipoNombre] ?? COLOR_TIPO.Bicicleta;

              // Ángulo para los que no tienen ruta: según su último movimiento o el último conocido
              const angNuevo =
                (prev && anguloDe(u.ubicacionActual.posX - prev.x, u.ubicacionActual.posY - prev.y)) ??
                anguloPorRuta(u, rutaDe.get(u.codigo)) ??
                prev?.ang ??
                0;
              const ang = prev ? giroMasCorto(prev.ang, angNuevo) : angNuevo;
              memoriaMov.current.set(u.codigo, { x: u.ubicacionActual.posX, y: u.ubicacionActual.posY, ang });

              // Con ruta: posición y giro los pone la animación. Sin ruta: se ubica directo.
              const sobreRuta = trazados.has(u.codigo) && !averiado;
              const semUEtq =
                semU === 'VACIO' ? 'Vacío' : semU === 'ROJO' ? 'Lleno' : semU === 'AMBAR' ? 'Medio' : 'Bajo';
              const tooltipU = `${u.tipoNombre} ${u.codigo} · Carga: ${u.cargaActual}/${capU} (${pctU}%) · Semáforo: ${semUEtq}${
                averiado ? ' · averiado' : u.estadoOperativo === 'EN_REFRIGERIO' ? ' · en refrigerio' : enMovimiento ? ' · en ruta' : ' · detenido'
              }`;

              elementos.push(
                // 1) Grupo exterior: se desplaza
                <g
                  key={`vehiculo-${u.codigo}`}
                  ref={(el) => {
                    if (el) nodoVehiculo.current.set(u.codigo, el);
                    else nodoVehiculo.current.delete(u.codigo);
                  }}
                  data-sel={`vehiculo:${u.codigo}`}
                  onClick={(e) => {
                    if (!huboArrastre.current) onSelectUnidad(isSelected ? null : u.codigo);
                    clicIcono(e, { tipo: 'vehiculo', codigo: u.codigo });
                  }}
                  className="cursor-pointer"
                  transform={sobreRuta ? undefined : `translate(${ux} ${uy})`}
                >
                  <title>{tooltipU}</title>
                  {/* Halo de semáforo + vacío según stock/ocupación de la UT (C27) */}
                  <circle
                    r={TAMANO_ICONO * 0.62}
                    fill={semUColor}
                    fillOpacity="0.2"
                    stroke={semUColor}
                    strokeWidth="0.16"
                  />
                  {(isSelected || llevaPedidoSel) && (
                    <circle r={TAMANO_ICONO * 0.9} fill="none" stroke={llevaPedidoSel ? '#2563EB' : '#60A5FA'} strokeWidth="0.16" className="animate-pulse" />
                  )}

                  {/* Badge semáforo de ocupación de la UT */}
                  <circle
                    cx={-TAMANO_ICONO * 0.48}
                    cy={-TAMANO_ICONO * 0.48}
                    r={0.26}
                    fill={semUColor}
                    stroke="#FFFFFF"
                    strokeWidth="0.07"
                  />

                  {/* 2) Grupo interior: gira sobre el centro del vehículo (el eje Y del SVG va hacia abajo,
                      por eso el signo negativo). Sobre ruta, el giro lo pone la animación según la calle */}
                  <g
                    ref={(el) => {
                      if (el) giroVehiculo.current.set(u.codigo, el);
                      else giroVehiculo.current.delete(u.codigo);
                    }}
                    transform={sobreRuta ? undefined : `rotate(${averiado ? 0 : -ang})`}
                  >
                    <g
                      transform={`scale(${ESCALA_VEHICULO})`}
                      filter="url(#sombraIcono)"
                      opacity={averiado ? 0.55 : !enMovimiento ? 0.75 : 1}
                    >
                      <VehiculoRealista tipo={u.tipoNombre} color={color} />
                    </g>
                  </g>

                  {/* En refrigerio: insignia celeste con una taza (el conductor come en el almacén, no sale) */}
                  {u.estadoOperativo === 'EN_REFRIGERIO' && (
                    <g transform={`translate(${TAMANO_ICONO * 0.5}, ${-TAMANO_ICONO * 0.55})`}>
                      <title>En refrigerio: conductor comiendo en el almacén (60 min), no se le puede asignar</title>
                      <circle r="0.48" fill="#0EA5E9" stroke="#FFFFFF" strokeWidth="0.08" />
                      <path d="M-0.24,-0.14 h0.36 v0.22 a0.18,0.18 0 0 1 -0.36,0 z" fill="#FFFFFF" />
                      <path d="M0.12,-0.08 a0.09,0.09 0 0 1 0,0.16" fill="none" stroke="#FFFFFF" strokeWidth="0.06" />
                    </g>
                  )}

                  {/* Averiado: triángulo de advertencia con el color de riesgo y el número de su tipo
                      (1 leve · 2 moderada · 3 grave). Late para llamar la atención. No gira. */}
                  {averiado && (() => {
                    const t = tipoAveriaDe(u);
                    const info = AVERIA_TIPO[t];
                    return (
                      <g transform={`translate(${TAMANO_ICONO * 0.5}, ${-TAMANO_ICONO * 0.55})`}>
                        <title>{`Avería ${info.nombre}: ${info.detalle}`}</title>
                        <polygon points="0,-0.78 0.72,0.5 -0.72,0.5" fill="none" stroke={info.color} strokeWidth="0.12" className="animate-pulse" />
                        <polygon points="0,-0.55 0.5,0.36 -0.5,0.36" fill={info.color} stroke="#111827" strokeWidth="0.07" strokeLinejoin="round" />
                        <text y="0.27" textAnchor="middle" fontSize="0.42" fontWeight="bold" fill={info.texto} className="select-none">
                          {t}
                        </text>
                      </g>
                    );
                  })()}

                  {/* 3) Código del vehículo y ocupación: se desplaza con él pero no gira, así siempre se lee derecho */}
                  <text
                    y={TAMANO_ICONO * 0.75 + 0.35}
                    textAnchor="middle"
                    fontSize="0.42"
                    fontWeight="bold"
                    fill="#1F2937"
                    stroke="white"
                    strokeWidth="0.15"
                    paintOrder="stroke"
                    className="select-none"
                  >
                    {`${u.codigo} (${pctU}%)`}
                  </text>
                </g>,
              );
            });
          });
          return elementos;
        })()}
      </svg>

      {/* Popup de detalle: pequeño, junto al ícono y siguiéndolo */}
      {contenidoPopup && (
        <div
          ref={popupRef}
          role="dialog"
          aria-label={contenidoPopup.titulo}
          className="absolute left-0 top-0 z-20 w-56 rounded-xl border border-gray-200 bg-white shadow-lg text-xs"
          style={{ visibility: 'hidden' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-2 px-3 py-2 border-b border-gray-100">
            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: contenidoPopup.color }} />
            <span className="font-bold text-gray-900 truncate flex-1">{contenidoPopup.titulo}</span>
            {contenidoPopup.insignia}
            <button type="button" onClick={limpiarSeleccion} aria-label="Cerrar" className="text-gray-400 hover:text-gray-700 shrink-0">
              <X size={14} />
            </button>
          </div>
          <div className="px-3 py-2.5 space-y-2">{contenidoPopup.cuerpo}</div>
          <div className="px-3 pb-2 text-[10px] text-gray-400">Clic en el mapa vacío o Esc para quitar la selección</div>
        </div>
      )}

      {/* Indicadores globales de ocupación (G01–G04): botón pequeño en la esquina superior izquierda;
          el cuadro se muestra o se esconde con él para no tapar los pedidos */}
      {ocupacionGlobal && (
        <AnclaBorde anclaje={anclaOcupacion} onMover={setAnclaOcupacion} className={showOcupacion ? 'z-20' : ''}>
          {() => (<>
          <button
            type="button"
            onClick={() => setShowOcupacion(!showOcupacion)}
            title={showOcupacion ? 'Ocultar ocupación global' : 'Ver ocupación global (flota y almacenes)'}
            aria-label="Ocupación global"
            aria-expanded={showOcupacion}
            className={`flex items-center justify-center w-8 h-8 rounded-lg border shadow-sm transition-colors ${
              showOcupacion
                ? 'bg-(--color-brand-500) text-white border-(--color-brand-500)'
                : 'bg-white/90 hover:bg-white text-gray-700 border-gray-300'
            }`}
          >
            <Gauge className="w-4 h-4" />
          </button>
          {showOcupacion && (
            <div className={`absolute ${haciaDentro(anclaOcupacion)} w-48 rounded-lg border border-gray-200 bg-white/60 backdrop-blur-sm shadow-sm px-3 py-2`}>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1.5">Ocupación global</div>
              {([
                ['Flota', ocupacionGlobal.flota],
                ['Almacenes', ocupacionGlobal.almacenes],
              ] as const).map(([etiqueta, ind]) => (
                <div key={etiqueta} className="flex items-center gap-2 py-0.5" title={ind.detalle}>
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: ind.color }} />
                  <span className="w-20 text-xs text-gray-700 truncate">{etiqueta}</span>
                  <div className="flex-1 h-1.5 rounded-full bg-gray-100 overflow-hidden">
                    <div
                      className="h-1.5 rounded-full transition-[width] duration-500"
                      style={{ width: `${Math.min(100, Math.max(0, ind.pct))}%`, backgroundColor: ind.color }}
                    />
                  </div>
                  <span className="w-9 text-right text-xs font-bold text-gray-900">{ind.pct}%</span>
                </div>
              ))}
            </div>
          )}
          </>)}
        </AnclaBorde>
      )}

      {/* Acceso rápido en Operación día a día para abrir la pestaña de agregación de pedidos */}
      {onAbrirAgregarPedido && (
        <AnclaBorde anclaje={anclaPedido} onMover={setAnclaPedido}>
          {() => (
        <button
          type="button"
          onClick={onAbrirAgregarPedido}
          title="Abrir formulario para agregar un nuevo pedido"
          aria-expanded={agregarPedidoAbierto}
          className={`inline-flex whitespace-nowrap items-center gap-1.5 h-8 px-3 rounded-lg border shadow-sm text-xs font-semibold transition-colors ${
            agregarPedidoAbierto
              ? 'bg-(--color-brand-500) text-white border-(--color-brand-500)'
              : 'bg-white/95 hover:bg-white text-(--color-brand-600) border-(--color-brand-500)/40'
          }`}
        >
          <PackagePlus className="w-3.5 h-3.5" />
          Agregar pedido
        </button>
          )}
        </AnclaBorde>
      )}

      {/* Aviso flotante cuando el operador está eligiendo la coordenada de un pedido en el mapa */}
      {eligiendoUbicacion && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded-full border border-(--color-brand-500) bg-white/95 px-3.5 py-1.5 shadow-md text-xs font-semibold text-(--color-ink-900)">
          <span className="w-2 h-2 rounded-full bg-(--color-brand-500) animate-pulse" aria-hidden="true" />
          <span>Haz clic en el mapa para fijar el destino</span>
          {onCancelarElegirUbicacion && (
            <button
              type="button"
              onClick={onCancelarElegirUbicacion}
              className="ml-1 rounded-full bg-gray-100 hover:bg-gray-200 px-2 py-0.5 text-[11px] font-bold text-gray-600"
            >
              Cancelar
            </button>
          )}
        </div>
      )}

      {/* Norte y controles de zoom (acercar, alejar, vista inicial, pantalla completa): en columna si están a un
          costado y en fila si están arriba o abajo */}
      <AnclaBorde anclaje={anclaZoom} onMover={setAnclaZoom}>
        {(borde) => {
          const enFila = borde === 'arriba' || borde === 'abajo';
          const separador = enFila ? 'border-l border-gray-200' : 'border-t border-gray-200';
          const boton = `p-1.5 hover:bg-white text-gray-700 ${separador}`;
          return (
            <div className={`flex ${enFila ? 'flex-row' : 'flex-col'} items-center rounded-lg border border-gray-300 bg-white/90 shadow-sm overflow-hidden`}>
              <div className="flex flex-col items-center px-2 py-1 opacity-80" title="Norte (arrastra para mover)">
                <span className="text-[10px] font-black text-gray-800 leading-none">N</span>
                <svg className="w-2.5 h-3.5 fill-gray-800" viewBox="0 0 24 36"><polygon points="12,0 20,20 12,14 4,20" /></svg>
              </div>
              <button type="button" onClick={() => zoomAnimado(vista.zoom * 1.5)} title="Acercar" className={boton}>
                <Plus className="w-4 h-4" />
              </button>
              <button type="button" onClick={() => zoomAnimado(vista.zoom / 1.5)} title="Alejar" className={boton}>
                <Minus className="w-4 h-4" />
              </button>
              <button type="button" onClick={vistaInicial} title="Vista inicial" className={boton}>
                <Maximize2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={alternarPantallaCompleta}
                title={pantallaCompleta ? 'Salir de pantalla completa' : 'Pantalla completa'}
                aria-pressed={pantallaCompleta}
                className={boton}
              >
                {pantallaCompleta ? <Shrink className="w-4 h-4" /> : <Expand className="w-4 h-4" />}
              </button>
            </div>
          );
        }}
      </AnclaBorde>

      {/* Botón de leyenda, flotando sobre el mapa */}
      <AnclaBorde anclaje={anclaLeyenda} onMover={setAnclaLeyenda}>
        {() => (
      <button
        onClick={() => setShowLeyenda(!showLeyenda)}
        title={showLeyenda ? 'Ocultar leyenda' : 'Ver leyenda'}
        aria-expanded={showLeyenda}
        className={`flex items-center gap-1.5 h-8 px-3 rounded-lg border shadow-sm text-xs font-semibold transition-colors ${
          showLeyenda
            ? 'bg-(--color-brand-500) text-white border-(--color-brand-500)'
            : 'bg-white/90 hover:bg-white text-gray-700 border-gray-300'
        }`}
      >
        <Info className="w-3.5 h-3.5" />
        Leyenda
      </button>
        )}
      </AnclaBorde>

      {/* La leyenda se abre en el mismo lado que su botón */}
      {showLeyenda && (
        // Ocupa como máximo el alto del mapa (de arriba hasta el botón): si no entra, la leyenda hace scroll
        // por dentro en vez de cortarse arriba. El espacio vacío deja pasar los clics al mapa.
        <div
          className={`absolute top-13 bottom-13 z-20 flex flex-col pointer-events-none ${
            anclaLeyenda.borde === 'izquierda' ? 'left-28' : anclaLeyenda.borde === 'derecha' ? 'right-28' : anclaLeyenda.pos < 0.5 ? 'left-3' : 'right-3'
          } ${anclaLeyenda.borde === 'arriba' ? 'justify-start' : 'justify-end'}`}
        >
          <div className="pointer-events-auto min-h-0 flex">
            <LeyendaMapa onClose={() => setShowLeyenda(false)} escenario={escenario} />
          </div>
        </div>
      )}
    </div>
  );
};