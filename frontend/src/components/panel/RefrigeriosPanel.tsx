import React from 'react';
import { Coffee } from 'lucide-react';
import type { RefrigerioEnCurso } from '../../api/simulacionApi';

const hora = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
};

interface Props {
  refrigerios: RefrigerioEnCurso[];
  /** Clic en el código de un vehículo: lo resalta en el mapa */
  onSelectUnidad?: (codigo: string) => void;
}

/**
 * Conductores en su hora de refrigerio: código del vehículo, dónde come y cuánto le queda. Come solo en el
 * almacén y sin entregas pendientes; mientras tanto no se le asignan pedidos. Se agrupan por almacén para
 * ver de un vistazo cuántos vuelven y a qué hora.
 */
export const RefrigeriosPanel: React.FC<Props> = ({ refrigerios, onSelectUnidad }) => {
  if (refrigerios.length === 0) {
    return <p className="text-center text-xs text-(--color-ink-500)">Ningún conductor está en refrigerio ahora.</p>;
  }

  const grupos = new Map<string, RefrigerioEnCurso[]>();
  refrigerios.forEach((r) => {
    const clave = r.almacen ?? 'Sin almacén';
    grupos.set(clave, [...(grupos.get(clave) ?? []), r]);
  });

  return (
    <div className="max-h-72 space-y-3 overflow-y-auto -mx-1 px-1 text-[13px]">
      {[...grupos.entries()].map(([almacen, lista]) => {
        const ordenada = [...lista].sort((a, b) => a.restanteMin - b.restanteMin);
        const primera = hora(ordenada[0].fin);
        const ultima = hora(ordenada[ordenada.length - 1].fin);
        return (
          <section key={almacen}>
            <div className="mb-1 flex items-center gap-2 text-[11px] font-bold uppercase tracking-wide text-(--color-ink-500)">
              <span className="truncate">{almacen}</span>
              <span className="rounded-full bg-sky-100 px-1.5 text-sky-800">{ordenada.length}</span>
              <span className="ml-auto shrink-0 font-semibold normal-case">
                {primera === ultima ? `vuelven ${primera}` : `vuelven ${primera} – ${ultima}`}
              </span>
            </div>
            <ul className="space-y-1">
              {ordenada.map((r) => {
                const pct = Math.min(100, Math.max(0, ((60 - r.restanteMin) / 60) * 100));
                return (
                  <li key={r.unidad} className="rounded-md border border-sky-100 bg-sky-50/60 px-2 py-1.5">
                    <div className="flex items-center gap-2">
                      <Coffee size={14} className="shrink-0 text-sky-700" aria-hidden="true" />
                      {onSelectUnidad ? (
                        <button
                          type="button"
                          onClick={() => onSelectUnidad(r.unidad)}
                          title={`Clic para resaltar ${r.unidad} en el mapa`}
                          className="font-bold text-(--color-ink-900) underline decoration-dotted underline-offset-2 hover:text-(--color-brand-500)"
                        >
                          {r.unidad}
                        </button>
                      ) : (
                        <span className="font-bold text-(--color-ink-900)">{r.unidad}</span>
                      )}
                      {r.tipo && <span className="text-[11px] text-(--color-ink-500)">{r.tipo}</span>}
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
          </section>
        );
      })}
    </div>
  );
};
