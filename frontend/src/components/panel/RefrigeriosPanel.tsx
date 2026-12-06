import React from 'react';
import { Coffee } from 'lucide-react';
import type { RefrigerioEnCurso } from '../../api/simulacionApi';

const hora = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
};

interface Props {
  refrigerios: RefrigerioEnCurso[];
}

/**
 * Conductores en su hora de refrigerio: código del vehículo, dónde come y cuánto le queda. Come solo en el
 * almacén y sin entregas pendientes; mientras tanto no se le asignan pedidos.
 */
export const RefrigeriosPanel: React.FC<Props> = ({ refrigerios }) => {
  if (refrigerios.length === 0) {
    return <p className="text-center text-xs text-(--color-ink-500)">Ningún conductor está en refrigerio ahora.</p>;
  }
  return (
    <ul className="max-h-56 space-y-1 overflow-y-auto -mx-1 px-1 text-[13px]">
      {refrigerios.map((r) => {
        const pct = Math.min(100, Math.max(0, ((60 - r.restanteMin) / 60) * 100));
        return (
          <li key={r.unidad} className="rounded-md border border-sky-100 bg-sky-50/60 px-2 py-1.5">
            <div className="flex items-center gap-2">
              <Coffee size={14} className="shrink-0 text-sky-700" aria-hidden="true" />
              <span className="font-bold text-(--color-ink-900)">{r.unidad}</span>
              {r.almacen && <span className="truncate text-[11px] text-(--color-ink-500)" title={r.almacen}>{r.almacen}</span>}
              <span className="ml-auto shrink-0 text-[11px] font-semibold text-sky-800" title={`Termina a las ${hora(r.fin)}`}>
                {r.restanteMin} min
              </span>
            </div>
            <div className="mt-1 flex items-center gap-2 text-[11px] text-(--color-ink-500)">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-sky-100" aria-hidden="true">
                <div className="h-full rounded-full bg-sky-500" style={{ width: `${pct}%` }} />
              </div>
              <span className="shrink-0">{hora(r.inicio)} – {hora(r.fin)}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
};
