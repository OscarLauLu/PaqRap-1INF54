import React, { useState } from 'react';
import { ChevronDown, ChevronUp, LifeBuoy } from 'lucide-react';
import type { AveriaHistorial } from '../../api/simulacionApi';
import { requiereAtencion } from '../../hooks/useHistorialAverias';

const TIPO: Record<string, { nombre: string; color: string }> = {
  TIPO_1: { nombre: 'Tipo 1', color: '#F5B900' },
  TIPO_2: { nombre: 'Tipo 2', color: '#F97316' },
  TIPO_3: { nombre: 'Tipo 3', color: '#DC2626' },
};

const hora = (iso: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleString('es-PE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

/** "3 h 20 min", "45 min" o "vencido hace 1 h 5 min" */
const formatoMinutos = (min: number | null) => {
  if (min === null || min === undefined) return '—';
  const abs = Math.abs(min);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  const texto = h > 0 ? (m > 0 ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
  return min < 0 ? `vencido hace ${texto}` : texto;
};

/** Rojo: llegaría tarde o ya venció · ámbar: menos de 2 h (lo que dura una avería tipo 1) · verde: holgado */
const tonoHolgura = (holgura: number | null, margen: number | null) => {
  if ((margen !== null && margen < 0) || (holgura !== null && holgura < 0)) return 'text-red-700 bg-red-50 border-red-200';
  if (holgura !== null && holgura < 120) return 'text-amber-800 bg-amber-50 border-amber-200';
  return 'text-green-700 bg-green-50 border-green-200';
};

const CLASE_CODIGO = 'underline decoration-dotted underline-offset-2 cursor-pointer hover:text-(--color-brand-500)';

interface Props {
  averias: AveriaHistorial[];
  /** Clic en el código de una unidad: la resalta en el mapa */
  onSelectUnidad?: (codigo: string) => void;
  /** Clic en el código de un pedido: lo resalta en el mapa */
  onSelectPedido?: (codigo: string) => void;
}

/**
 * Historial de averías ocurridas con la holgura de los pedidos que llevaba cada unidad. Así el operador ve
 * si una avería tipo 1 (2 h detenida) puede esperar, o si hace falta que otra unidad vaya a socorrerla.
 */
export const HistorialAveriasPanel: React.FC<Props> = ({ averias, onSelectUnidad, onSelectPedido }) => {
  const [abierta, setAbierta] = useState<string | null>(null);

  if (averias.length === 0) {
    return <p className="text-center text-xs text-(--color-ink-500)">Aún no ocurrieron averías en esta corrida.</p>;
  }

  return (
    <ul className="space-y-2 text-[13px]">
      {averias.map((a) => {
        const tipo = TIPO[a.tipo ?? ''] ?? { nombre: 'Avería', color: '#6B7280' };
        const expandida = abierta === a.codigo;
        const pendientes = a.pedidos.filter((p) => p.estado !== 'ENTREGADO');
        return (
          <li key={a.codigo} className={`rounded-lg border ${requiereAtencion(a) ? 'border-red-300' : 'border-gray-200'} bg-white`}>
            <button
              type="button"
              onClick={() => setAbierta(expandida ? null : a.codigo)}
              aria-expanded={expandida}
              className="w-full px-2.5 py-2 text-left"
            >
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: tipo.color }} aria-hidden="true" />
                {onSelectUnidad && a.unidad ? (
                  <span
                    role="link"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectUnidad(a.unidad as string);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.stopPropagation();
                        onSelectUnidad(a.unidad as string);
                      }
                    }}
                    title={`Clic para resaltar ${a.unidad} en el mapa`}
                    className={`font-bold text-(--color-ink-900) ${CLASE_CODIGO}`}
                  >
                    {a.unidad}
                  </span>
                ) : (
                  <span className="font-bold text-(--color-ink-900)">{a.unidad ?? '—'}</span>
                )}
                <span className="text-[11px] font-semibold text-(--color-ink-500)">{tipo.nombre}</span>
                <span className="ml-auto text-[11px] text-(--color-ink-500)">{hora(a.instante)}</span>
                {expandida ? <ChevronUp size={14} className="text-(--color-ink-500)" /> : <ChevronDown size={14} className="text-(--color-ink-500)" />}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="rounded-full bg-gray-100 px-2 py-0.5 font-semibold text-(--color-ink-700)">{a.estado}</span>
                {pendientes.length > 0 && (
                  <span className={`rounded-full border px-2 py-0.5 font-bold ${tonoHolgura(a.holguraMinimaMin, a.margenMinimoMin)}`}>
                    Holgura: {formatoMinutos(a.holguraMinimaMin)}
                  </span>
                )}
                {a.socorro && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                    <LifeBuoy size={11} /> {a.socorro}
                  </span>
                )}
              </div>
              {/* Pedidos en juego: se ven sin abrir la avería */}
              {pendientes.length > 0 && (
                <p className="mt-1 text-[11px] text-(--color-ink-500)">
                  Pedidos en juego: <b className="text-(--color-ink-900)">{pendientes.map((p) => p.codigo).join(', ')}</b>
                </p>
              )}
              <p className={`mt-1 text-[12px] leading-snug ${requiereAtencion(a) ? 'font-semibold text-red-700' : 'text-(--color-ink-700)'}`}>
                {a.decision}
              </p>
            </button>

            {expandida && (
              <div className="space-y-1.5 border-t border-gray-100 px-2.5 py-2 text-[12px]">
                <div className="grid grid-cols-2 gap-x-2 text-(--color-ink-500)">
                  <span>Deja el lugar: <b className="text-(--color-ink-900)">{hora(a.finEnElLugar)}</b></span>
                  <span>Reincorpora: <b className="text-(--color-ink-900)">{hora(a.horaReincorporacion)}</b></span>
                </div>
                {a.pedidos.length === 0 && <p className="text-(--color-ink-500)">La unidad no llevaba pedidos.</p>}
                {a.pedidos.map((p) => (
                  <div key={p.codigo} className="rounded-md bg-gray-50 px-2 py-1.5">
                    <div className="flex items-center gap-2">
                      {onSelectPedido ? (
                        <button
                          type="button"
                          onClick={() => onSelectPedido(p.codigo)}
                          title="Clic para resaltar este pedido en el mapa"
                          className={`font-semibold text-(--color-ink-900) ${CLASE_CODIGO}`}
                        >
                          {p.codigo}
                        </button>
                      ) : (
                        <span className="font-semibold text-(--color-ink-900)">{p.codigo}</span>
                      )}
                      <span className="ml-auto text-[11px] text-(--color-ink-500)">
                        {p.estado === 'ENTREGADO' ? (
                          'Entregado'
                        ) : p.unidad ? (
                          <>
                            en{' '}
                            {onSelectUnidad ? (
                              <button
                                type="button"
                                onClick={() => onSelectUnidad(p.unidad as string)}
                                title={`Clic para resaltar ${p.unidad} en el mapa`}
                                className={`font-semibold ${CLASE_CODIGO}`}
                              >
                                {p.unidad}
                              </button>
                            ) : (
                              p.unidad
                            )}
                          </>
                        ) : (
                          'por reasignar'
                        )}
                      </span>
                    </div>
                    {p.estado !== 'ENTREGADO' && (
                      <div className="mt-0.5 grid grid-cols-2 gap-x-2 text-[11px] text-(--color-ink-500)">
                        <span>Plazo: <b className="text-(--color-ink-900)">{hora(p.plazoLimite)}</b></span>
                        <span>Llega: <b className="text-(--color-ink-900)">{hora(p.llegadaEstimada)}</b></span>
                        <span>Holgura: <b className={p.holguraMin !== null && p.holguraMin < 120 ? 'text-amber-700' : 'text-(--color-ink-900)'}>{formatoMinutos(p.holguraMin)}</b></span>
                        <span>
                          Margen:{' '}
                          <b className={p.margenMin !== null && p.margenMin < 0 ? 'text-red-700' : 'text-(--color-ink-900)'}>
                            {p.margenMin === null ? '—' : p.margenMin < 0 ? `tarde ${formatoMinutos(-p.margenMin)}` : formatoMinutos(p.margenMin)}
                          </b>
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
};
