import React from 'react';
import { AlertCircle, AlertTriangle, CalendarClock, CheckCircle2, Coffee, Construction, Info, LifeBuoy, PackageCheck, Play, Route, Siren, Wrench } from 'lucide-react';
import type { EventoSistema } from '../../api/simulacionApi';
import { MAX_EVENTOS } from '../../hooks/useEventosSistema';

// Ícono y color por tipo de evento (los tipos los registra el backend en RegistroEventos)
const ESTILO: Record<string, { Icono: React.ElementType; clase: string }> = {
  AVERIA: { Icono: Wrench, clase: 'border-red-200 bg-red-50 text-red-700' },
  RESCATE: { Icono: LifeBuoy, clase: 'border-amber-200 bg-amber-50 text-amber-800' },
  REINCORPORACION: { Icono: CheckCircle2, clase: 'border-green-200 bg-green-50 text-green-700' },
  BLOQUEO: { Icono: Construction, clase: 'border-orange-200 bg-orange-50 text-orange-700' },
  PLANIFICACION: { Icono: Route, clase: 'border-blue-100 bg-blue-50 text-blue-700' },
  PLAZO: { Icono: AlertTriangle, clase: 'border-red-200 bg-red-50 text-red-700' },
  RECARGA: { Icono: PackageCheck, clase: 'border-green-200 bg-green-50 text-green-700' },
  MANTENIMIENTO: { Icono: CalendarClock, clase: 'border-amber-200 bg-amber-50 text-amber-800' },
  REFRIGERIO: { Icono: Coffee, clase: 'border-sky-200 bg-sky-50 text-sky-800' },
  COLAPSO: { Icono: Siren, clase: 'border-red-300 bg-red-100 text-red-800' },
  INICIO: { Icono: Play, clase: 'border-gray-200 bg-gray-50 text-(--color-ink-700)' },
};
const POR_DEFECTO = { Icono: Info, clase: 'border-gray-200 bg-gray-50 text-(--color-ink-700)' };

/** Tarjeta del panel donde está el detalle de cada tipo de evento */
export type DestinoEvento = 'averias' | 'refrigerio' | 'riesgo';
const DESTINO: Record<string, DestinoEvento> = {
  AVERIA: 'averias',
  RESCATE: 'averias',
  REINCORPORACION: 'averias',
  REFRIGERIO: 'refrigerio',
  PLAZO: 'riesgo',
  COLAPSO: 'riesgo',
};

const horaDe = (instante: string | null) => {
  if (!instante) return '';
  const d = new Date(instante);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
};

const CLASE_CODIGO = 'font-bold underline decoration-dotted underline-offset-2 cursor-pointer hover:opacity-70';

/**
 * Muestra el mensaje del evento y convierte en clicables los códigos de vehículo y de pedido que reconoce
 * dentro del texto ("Vehículo A012 sufrió una avería" → A012 resalta la unidad en el mapa).
 */
const Mensaje: React.FC<{
  texto: string;
  unidades?: ReadonlySet<string>;
  pedidos?: ReadonlySet<string>;
  onUnidad?: (codigo: string) => void;
  onPedido?: (codigo: string) => void;
}> = ({ texto, unidades, pedidos, onUnidad, onPedido }) => {
  if (!onUnidad && !onPedido) return <>{texto}</>;
  // Al partir con un grupo de captura, las posiciones impares son las "palabras" (posibles códigos)
  const partes = texto.split(/([A-Za-z0-9][A-Za-z0-9_-]*)/);
  return (
    <>
      {partes.map((parte, i) => {
        if (i % 2 === 1) {
          if (onUnidad && unidades?.has(parte)) {
            return (
              <button key={i} type="button" onClick={() => onUnidad(parte)} title={`Resaltar ${parte} en el mapa`} className={CLASE_CODIGO}>
                {parte}
              </button>
            );
          }
          if (onPedido && pedidos?.has(parte)) {
            return (
              <button key={i} type="button" onClick={() => onPedido(parte)} title={`Resaltar ${parte} en el mapa`} className={CLASE_CODIGO}>
                {parte}
              </button>
            );
          }
        }
        return <React.Fragment key={i}>{parte}</React.Fragment>;
      })}
    </>
  );
};

interface Props {
  /** Más reciente primero, como máximo 5 */
  eventos: EventoSistema[];
  bloqueosOcurridos: number;
  averiasOcurridas: number;
  /** Códigos conocidos: si llegan, los que aparezcan en el mensaje se vuelven clicables */
  unidadesConocidas?: ReadonlySet<string>;
  pedidosConocidos?: ReadonlySet<string>;
  onSelectUnidad?: (codigo: string) => void;
  onSelectPedido?: (codigo: string) => void;
  /** Lleva a la tarjeta con el detalle de ese tipo de evento */
  onIrA?: (destino: DestinoEvento) => void;
}

/**
 * Cuadro "Eventos" del panel lateral: los contadores de bloqueos y averías y los 5 últimos eventos
 * del sistema. Cada evento se queda hasta que lo desplaza uno nuevo (sale el más antiguo).
 */
export const EventosPanel: React.FC<Props> = ({
  eventos,
  bloqueosOcurridos,
  averiasOcurridas,
  unidadesConocidas,
  pedidosConocidos,
  onSelectUnidad,
  onSelectPedido,
  onIrA,
}) => (
  <div className="space-y-2.5 text-[13px]">
    {/* Contadores compactos, en una sola fila */}
    <div className="grid grid-cols-2 gap-1.5">
      <div className="flex items-center justify-between rounded-lg bg-gray-50 px-2 py-1.5">
        <span className="flex items-center gap-1.5 font-medium text-red-600"><AlertCircle size={14} /> Bloqueos</span>
        <span className="font-bold text-(--color-ink-900)">{bloqueosOcurridos}</span>
      </div>
      <div className="flex items-center justify-between rounded-lg bg-gray-50 px-2 py-1.5">
        <span className="flex items-center gap-1.5 font-medium text-(--color-ink-700)"><Wrench size={14} /> Averías</span>
        <span className="font-bold text-(--color-ink-900)">{averiasOcurridas}</span>
      </div>
    </div>

    {/* role="log": los lectores de pantalla anuncian cada evento nuevo sin interrumpir */}
    <ol className="space-y-1.5" role="log" aria-live="polite" aria-label={`Últimos ${MAX_EVENTOS} eventos`}>
      {eventos.length === 0 && (
        <li className="rounded-lg border border-dashed border-gray-200 px-2.5 py-2 text-center text-xs text-(--color-ink-500)">
          Aún no hay eventos.
        </li>
      )}
      {eventos.map((e) => {
        const { Icono, clase } = ESTILO[e.tipo] ?? POR_DEFECTO;
        const hora = horaDe(e.instante);
        const destino = DESTINO[e.tipo];
        return (
          <li key={e.id} className={`aviso-evento flex items-start gap-2 rounded-lg border px-2.5 py-1.5 ${clase}`}>
            <Icono size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 leading-snug">
              <Mensaje
                texto={e.mensaje}
                unidades={unidadesConocidas}
                pedidos={pedidosConocidos}
                onUnidad={onSelectUnidad}
                onPedido={onSelectPedido}
              />
            </span>
            {onIrA && destino && (
              <button
                type="button"
                onClick={() => onIrA(destino)}
                className="shrink-0 text-[11px] font-semibold underline opacity-80 hover:opacity-100"
                title="Ver el detalle de este evento"
              >
                Ver
              </button>
            )}
            {hora && <span className="shrink-0 text-[11px] font-semibold opacity-70">{hora}</span>}
          </li>
        );
      })}
    </ol>
  </div>
);
