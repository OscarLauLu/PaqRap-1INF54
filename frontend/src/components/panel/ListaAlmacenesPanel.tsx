import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bodega } from '../mapa/IconosMapa';
import type { Almacen, Pedido, RelojSimuladoData, UnidadTransporte } from '../../types';
import type { RutaApi } from '../../api/rutasApi';
import { nivelSemaforoAlmacen, type SemaforoAlmacen } from '../../hooks/filtros';
import { parsearFechaLocal } from '../../utils/fechaLocal';
import { ChevronDown, ChevronRight, Infinity as InfinityIcon } from 'lucide-react';

interface ListaAlmacenesPanelProps {
  almacenes: Almacen[];
  pedidos: Pedido[];
  rutas?: RutaApi[];
  reloj?: RelojSimuladoData;
  filtroSemaforo?: SemaforoAlmacen;
  selectedAlmacenCodigo: string | null;
  onSelectAlmacen: (codigo: string) => void;
  selectedPedidoCodigo?: string | null;
  onSelectPedido?: (codigo: string) => void;
  /** Para contar cuántos vehículos hay ahora en cada almacén (disponibles / en refrigerio) */
  unidades?: UnidadTransporte[];
  /** Clic en el código de un vehículo: lo resalta en el mapa */
  onSelectUnidad?: (codigo: string) => void;
}

const datosAlmacen = (a: Almacen) => {
  if (a.tipo === 'CENTRAL') return { nombre: 'Central', letra: 'C', color: '#EA580C' };
  const esNorte = /n[-\s]?o/i.test(a.nombre) || a.nombre.toLowerCase().includes('norte');
  return esNorte ? { nombre: 'Norte', letra: 'N', color: '#0891B2' } : { nombre: 'Este', letra: 'E', color: '#4F46E5' };
};

const SEMAFORO_CONFIG: Record<
  'VACIO' | 'VERDE' | 'AMBAR' | 'ROJO',
  { etiqueta: string; badgeClase: string; dotColor: string }
> = {
  VACIO: { etiqueta: 'Vacío', badgeClase: 'bg-gray-100 text-gray-700 border-gray-300', dotColor: '#9CA3AF' },
  VERDE: { etiqueta: 'Óptimo', badgeClase: 'bg-green-50 text-green-700 border-green-300', dotColor: '#22C55E' },
  AMBAR: { etiqueta: 'Medio', badgeClase: 'bg-amber-50 text-amber-700 border-amber-300', dotColor: '#F59E0B' },
  ROJO: { etiqueta: 'Crítico', badgeClase: 'bg-red-50 text-red-700 border-red-300', dotColor: '#EF4444' },
};

type PestañaAlmacen = 'transito' | 'proximas4h' | 'ultimas4h';

/** "2026-09-01T08:30:00" → "08:30" (la hora tal como la manda el simulador) */
const horaCorta = (iso?: string | null) => (iso && iso.length >= 16 ? iso.slice(11, 16) : '');

/** Datos de la ruta que lleva un pedido: de qué almacén sale, quién lo lleva y a qué horas */
interface InfoRuta {
  almacenCodigo: string;
  unidadCodigo: string;
  salidaMs: number | null;
  llegadaMs: number | null;
  salidaTxt: string;
  llegadaTxt: string;
}

/** Código de vehículo clicable (resalta la unidad en el mapa) */
const ChipUnidad: React.FC<{ codigo: string; onSelectUnidad?: (codigo: string) => void }> = ({ codigo, onSelectUnidad }) => {
  if (!onSelectUnidad) return <span className="font-bold text-(--color-ink-900)">{codigo}</span>;
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={(e) => {
        e.stopPropagation();
        onSelectUnidad(codigo);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.stopPropagation();
          onSelectUnidad(codigo);
        }
      }}
      title={`Clic para resaltar ${codigo} en el mapa`}
      className="font-bold text-(--color-ink-900) underline decoration-dotted underline-offset-2 cursor-pointer hover:text-(--color-brand-500)"
    >
      {codigo}
    </span>
  );
};

type Variante = 'transito' | 'proximas' | 'ultimas';

/** Fila de un envío dentro de las ventanas "En camino", "Próx. 4h" y "Últ. 4h" */
const FilaEnvio: React.FC<{
  p: Pedido;
  info?: InfoRuta;
  variante: Variante;
  seleccionado: boolean;
  onSelectPedido?: (codigo: string) => void;
  onSelectUnidad?: (codigo: string) => void;
}> = ({ p, info, variante, seleccionado, onSelectPedido, onSelectUnidad }) => {
  const claseCantidad =
    variante === 'transito' ? 'text-(--color-brand-500)' : variante === 'proximas' ? 'text-amber-600' : 'text-green-700';
  const seleccionar = () => onSelectPedido?.(p.codigo);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => {
        e.stopPropagation();
        seleccionar();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.stopPropagation();
          seleccionar();
        }
      }}
      title={variante === 'ultimas' ? 'Clic para ubicar este pedido en el mapa' : 'Clic para resaltar este pedido en el mapa'}
      className={`w-full px-2 py-1 rounded border cursor-pointer transition-colors ${
        seleccionado
          ? 'border-(--color-brand-500) bg-(--color-brand-50) ring-1 ring-(--color-brand-500)'
          : 'bg-white border-gray-200 hover:border-(--color-brand-500)/50 hover:bg-gray-50'
      }`}
    >
      <div className="flex justify-between items-center">
        <span className="font-bold text-(--color-ink-900)">{p.codigo}</span>
        {variante === 'transito' && <span className="text-gray-500 text-[10px]">({p.destino.posX},{p.destino.posY})</span>}
        {variante === 'proximas' && <span className="text-gray-500 text-[10px]">Por salir</span>}
        {variante === 'ultimas' && <span className="text-green-700 text-[10px] font-semibold">Entregado</span>}
        <span className={`font-semibold ${claseCantidad}`}>{p.cantidad} u</span>
      </div>

      {/* Quién lo lleva y cuándo */}
      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[10px] text-gray-500">
        {info ? (
          <>
            <ChipUnidad codigo={info.unidadCodigo} onSelectUnidad={onSelectUnidad} />
            {variante === 'transito' && (
              <span>
                {info.salidaTxt && <>salió {info.salidaTxt}</>}
                {info.llegadaTxt && <> · llega {info.llegadaTxt}</>}
              </span>
            )}
            {variante === 'proximas' && info.salidaTxt && <span>sale {info.salidaTxt}</span>}
            {variante === 'ultimas' && info.llegadaTxt && <span>entregado ~{info.llegadaTxt}</span>}
          </>
        ) : variante === 'proximas' ? (
          <span className="font-bold text-red-600">sin vehículo asignado</span>
        ) : null}
      </div>
    </div>
  );
};

export const ListaAlmacenesPanel: React.FC<ListaAlmacenesPanelProps> = ({
  almacenes,
  pedidos,
  rutas = [],
  reloj,
  filtroSemaforo = 'TODOS',
  selectedAlmacenCodigo,
  onSelectAlmacen,
  selectedPedidoCodigo = null,
  onSelectPedido,
  unidades = [],
  onSelectUnidad,
}) => {
  const [expandido, setExpandido] = useState<string | null>(null);
  const [pestana, setPestana] = useState<Record<string, PestañaAlmacen>>({});
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  // Auto-scroll al seleccionar un almacén desde el mapa (F05)
  useEffect(() => {
    if (!selectedAlmacenCodigo) return;
    itemRefs.current.get(selectedAlmacenCodigo)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [selectedAlmacenCodigo]);

  // Agrupa envíos por almacén usando el origen real de la ruta (almacenOrigenCodigo)
  // y filtra con el reloj simulado: en camino (E20), por salir en las próx. 4h (E21) y entregados en las últimas 4h (E22).
  const agrupado = useMemo(() => {
    const mapa = new Map<
      string,
      { enTransito: Pedido[]; proximas4h: Pedido[]; ultimas4h: Pedido[] }
    >();

    almacenes.forEach((alm) => {
      mapa.set(alm.codigo, { enTransito: [], proximas4h: [], ultimas4h: [] });
    });

    const infoRutaPorPedido = new Map<string, InfoRuta>();
    rutas.forEach((r) => {
      if (!r.almacenOrigenCodigo) return;
      const salidaMs = parsearFechaLocal(r.fechaHoraGeneracion);
      (r.paradas || []).forEach((par) => {
        if (!par.codigoPedido) return;
        const llegadaMs = parsearFechaLocal(par.horaEstimadaLlegada);
        const prev = infoRutaPorPedido.get(par.codigoPedido);
        if (!prev || (salidaMs ?? 0) >= (prev.salidaMs ?? 0)) {
          infoRutaPorPedido.set(par.codigoPedido, {
            almacenCodigo: r.almacenOrigenCodigo!,
            unidadCodigo: r.unidadCodigo,
            salidaMs,
            llegadaMs,
            salidaTxt: horaCorta(r.fechaHoraGeneracion),
            llegadaTxt: horaCorta(par.horaEstimadaLlegada),
          });
        }
      });
    });

    if (almacenes.length === 0) return { mapa, infoRutaPorPedido };

    const ahoraMs = parsearFechaLocal(reloj?.instanteActual);
    const CUATRO_HORAS_MS = 4 * 60 * 60 * 1000;

    pedidos.forEach((p) => {
      const infoRuta = infoRutaPorPedido.get(p.codigo);
      let almCodigo = infoRuta?.almacenCodigo;

      // Fallback solo para pedidos REGISTRADO sin ruta asignada todavía: almacén más cercano con stock
      if (!almCodigo || !mapa.has(almCodigo)) {
        let mejorDist = Infinity;
        almCodigo = almacenes[0]?.codigo;
        almacenes.forEach((alm) => {
          const sinStock = alm.tipo !== 'CENTRAL' && (alm.stockActual ?? 0) < (p.cantidad || 1);
          if (sinStock) return;
          const d = Math.abs(alm.ubicacion.posX - p.destino.posX) + Math.abs(alm.ubicacion.posY - p.destino.posY);
          if (d < mejorDist) {
            mejorDist = d;
            almCodigo = alm.codigo;
          }
        });
      }

      const entry = mapa.get(almCodigo);
      if (!entry) return;

      if (p.estado === 'EN_RUTA') {
        entry.enTransito.push(p);
      } else if (p.estado === 'PLANIFICADO' || p.estado === 'REGISTRADO') {
        if (ahoraMs === null) {
          entry.proximas4h.push(p);
        } else if (infoRuta?.salidaMs !== null && infoRuta?.salidaMs !== undefined) {
          if (infoRuta.salidaMs >= ahoraMs - 5 * 60 * 1000 && infoRuta.salidaMs <= ahoraMs + CUATRO_HORAS_MS) {
            entry.proximas4h.push(p);
          }
        } else {
          entry.proximas4h.push(p);
        }
      } else if (p.estado === 'ENTREGADO') {
        if (ahoraMs === null) {
          entry.ultimas4h.push(p);
        } else {
          const entregaMs = infoRuta?.llegadaMs ?? null;
          if (entregaMs !== null && entregaMs <= ahoraMs && ahoraMs - entregaMs <= CUATRO_HORAS_MS) {
            entry.ultimas4h.push(p);
          }
        }
      }
    });

    return { mapa, infoRutaPorPedido };
  }, [almacenes, pedidos, rutas, reloj?.instanteActual]);

  const pedidosPorAlmacen = agrupado.mapa;
  const infoRutaPorPedido = agrupado.infoRutaPorPedido;

  const almacenesVisibles = useMemo(
    () =>
      !filtroSemaforo || filtroSemaforo === 'TODOS'
        ? almacenes
        : almacenes.filter((a) => nivelSemaforoAlmacen(a) === filtroSemaforo),
    [almacenes, filtroSemaforo],
  );

  return (
    <div className="space-y-2">
      <div className="text-xs text-gray-500 font-semibold mb-1">
        Capacidad y flujo de carga por almacén
      </div>

      <div className="space-y-2">
        {almacenesVisibles.length === 0 ? (
          <p className="text-center text-xs text-gray-400 py-3">No hay almacenes con este filtro.</p>
        ) : (
        almacenesVisibles.map((alm) => {
          const d = datosAlmacen(alm);
          const isCentral = alm.tipo === 'CENTRAL';
          const cap = alm.capacidadMaxima || 1000;
          const stock = alm.stockActual ?? (isCentral ? 9999 : 0);
          const pct = isCentral ? 100 : Math.min(100, Math.round((stock / cap) * 100));
          const sem = nivelSemaforoAlmacen(alm);
          const semCfg = SEMAFORO_CONFIG[sem];
          const esSeleccionado = selectedAlmacenCodigo === alm.codigo;
          const estaExpandido = expandido === alm.codigo;
          const subPestana = pestana[alm.codigo] ?? 'transito';

          const detalle = pedidosPorAlmacen.get(alm.codigo) ?? { enTransito: [], proximas4h: [], ultimas4h: [] };
          const paqTransito = detalle.enTransito.reduce((s, p) => s + (p.cantidad || 0), 0);
          const paqProx = detalle.proximas4h.reduce((s, p) => s + (p.cantidad || 0), 0);
          const paqUlt = detalle.ultimas4h.reduce((s, p) => s + (p.cantidad || 0), 0);

          // Resumen que se ve sin abrir el almacén: qué sale de aquí y qué le falta vehículo
          const sinVehiculo = detalle.proximas4h.filter((p) => !infoRutaPorPedido.has(p.codigo)).length;
          const proximaSalida = detalle.proximas4h
            .map((p) => infoRutaPorPedido.get(p.codigo))
            .filter((i): i is InfoRuta => !!i && i.salidaMs !== null)
            .sort((a, b) => (a.salidaMs as number) - (b.salidaMs as number))[0];

          // Vehículos que están ahora en este almacén (misma esquina)
          const aqui = unidades.filter(
            (u) =>
              u.ubicacionActual &&
              u.ubicacionActual.posX === alm.ubicacion.posX &&
              u.ubicacionActual.posY === alm.ubicacion.posY,
          );
          const dispAqui = aqui.filter((u) => u.estadoOperativo === 'DISPONIBLE').length;
          const refrigAqui = aqui.filter((u) => u.estadoOperativo === 'EN_REFRIGERIO').length;

          return (
            <div
              key={alm.codigo}
              ref={(el) => {
                if (el) itemRefs.current.set(alm.codigo, el);
                else itemRefs.current.delete(alm.codigo);
              }}
              className={`rounded-lg border transition-all text-xs ${
                esSeleccionado
                  ? 'border-(--color-brand-500) bg-(--color-brand-50)/70 shadow-xs ring-1 ring-(--color-brand-500)'
                  : 'border-gray-200 bg-white hover:border-gray-300'
              }`}
            >
              {/* Cabecera del almacén */}
              <div
                className="p-2.5 flex items-center gap-2 cursor-pointer select-none"
                onClick={() => onSelectAlmacen(alm.codigo)}
              >
                {/* Ícono de bodega */}
                <svg viewBox="-19 -19 46 46" className="w-6 h-6 shrink-0" aria-hidden="true">
                  <Bodega color={d.color} letra={d.letra} />
                </svg>

                {/* Info Almacén */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-(--color-ink-900)">Almacén {d.nombre}</span>
                    {isCentral ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-orange-600">
                        <InfinityIcon size={13} /> Ilimitado
                      </span>
                    ) : (
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded border text-[10px] font-bold ${semCfg.badgeClase}`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: semCfg.dotColor }} />
                        {pct}%
                      </span>
                    )}
                  </div>

                  {/* Stock y barra */}
                  <div className="flex items-center gap-2 mt-1">
                    <div className="flex-1 bg-gray-100 rounded-full h-1.5 overflow-hidden">
                      <div
                        className="h-1.5 rounded-full transition-all"
                        style={{
                          width: `${pct}%`,
                          backgroundColor: isCentral ? '#EA580C' : semCfg.dotColor,
                        }}
                      />
                    </div>
                    <span className="text-[10px] font-bold text-gray-700 shrink-0">
                      {isCentral ? 'Recarga diaria' : `${stock} / ${cap} u`}
                    </span>
                  </div>

                  {/* Resumen: qué sale de este almacén y con qué vehículos cuenta */}
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-gray-500">
                    <span>En camino <b className="text-(--color-ink-900)">{detalle.enTransito.length}</b> ({paqTransito}u)</span>
                    <span>· Por salir <b className="text-(--color-ink-900)">{detalle.proximas4h.length}</b> ({paqProx}u)</span>
                    {sinVehiculo > 0 && <span className="font-bold text-red-600">· {sinVehiculo} sin vehículo</span>}
                    {proximaSalida && (
                      <span>
                        · Próx. salida <b className="text-(--color-ink-900)">{proximaSalida.salidaTxt}</b> (
                        <ChipUnidad codigo={proximaSalida.unidadCodigo} onSelectUnidad={onSelectUnidad} />)
                      </span>
                    )}
                    {unidades.length > 0 && (
                      <span>
                        · Aquí: <b className="text-(--color-ink-900)">{dispAqui}</b> disp.
                        {refrigAqui > 0 && <> · <b className="text-sky-700">{refrigAqui}</b> refrig.</>}
                      </span>
                    )}
                  </div>
                </div>

                {/* Flecha expandir */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandido(estaExpandido ? null : alm.codigo);
                  }}
                  className="p-1 text-gray-400 hover:text-gray-700 rounded transition-colors"
                  title={estaExpandido ? 'Ocultar flujo de envíos' : 'Ver envíos en tránsito y ventanas de 4h'}
                >
                  {estaExpandido ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
              </div>

              {/* Detalle expandido: 3 ventanas requeridas por la rúbrica */}
              {estaExpandido && (
                <div className="border-t border-gray-100 bg-gray-50/70 p-2 space-y-2">
                  {/* Selector de sub-pestaña */}
                  <div className="flex gap-1 border-b border-gray-200 pb-1.5 text-[10px] font-bold">
                    <button
                      type="button"
                      onClick={() => setPestana((prev) => ({ ...prev, [alm.codigo]: 'transito' }))}
                      title={`${detalle.enTransito.length} envíos · ${paqTransito} paquetes`}
                      className={`flex-1 py-1 rounded transition-colors ${
                        subPestana === 'transito'
                          ? 'bg-(--color-brand-500) text-white'
                          : 'text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      En camino ({detalle.enTransito.length} · {paqTransito}u)
                    </button>
                    <button
                      type="button"
                      onClick={() => setPestana((prev) => ({ ...prev, [alm.codigo]: 'proximas4h' }))}
                      title={`${detalle.proximas4h.length} envíos · ${paqProx} paquetes`}
                      className={`flex-1 py-1 rounded transition-colors ${
                        subPestana === 'proximas4h'
                          ? 'bg-(--color-brand-500) text-white'
                          : 'text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      Próx. 4h ({detalle.proximas4h.length} · {paqProx}u)
                    </button>
                    <button
                      type="button"
                      onClick={() => setPestana((prev) => ({ ...prev, [alm.codigo]: 'ultimas4h' }))}
                      title={`${detalle.ultimas4h.length} envíos · ${paqUlt} paquetes`}
                      className={`flex-1 py-1 rounded transition-colors ${
                        subPestana === 'ultimas4h'
                          ? 'bg-(--color-brand-500) text-white'
                          : 'text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      Últ. 4h ({detalle.ultimas4h.length} · {paqUlt}u)
                    </button>
                  </div>

                  {/* Contenido de la sub-pestaña */}
                  <div className="space-y-1 max-h-48 overflow-y-auto pr-1">
                    {subPestana === 'transito' && (
                      detalle.enTransito.length === 0 ? (
                        <p className="text-gray-400 italic text-center py-2 text-[11px]">No hay pedidos en tránsito ahora.</p>
                      ) : (
                        detalle.enTransito.map((p) => (
                          <FilaEnvio
                            key={p.codigo}
                            p={p}
                            info={infoRutaPorPedido.get(p.codigo)}
                            variante="transito"
                            seleccionado={selectedPedidoCodigo === p.codigo}
                            onSelectPedido={onSelectPedido}
                            onSelectUnidad={onSelectUnidad}
                          />
                        ))
                      )
                    )}

                    {subPestana === 'proximas4h' && (
                      detalle.proximas4h.length === 0 ? (
                        <p className="text-gray-400 italic text-center py-2 text-[11px]">Sin despachos programados en las próx. 4h.</p>
                      ) : (
                        detalle.proximas4h.map((p) => (
                          <FilaEnvio
                            key={p.codigo}
                            p={p}
                            info={infoRutaPorPedido.get(p.codigo)}
                            variante="proximas"
                            seleccionado={selectedPedidoCodigo === p.codigo}
                            onSelectPedido={onSelectPedido}
                            onSelectUnidad={onSelectUnidad}
                          />
                        ))
                      )
                    )}

                    {subPestana === 'ultimas4h' && (
                      detalle.ultimas4h.length === 0 ? (
                        <p className="text-gray-400 italic text-center py-2 text-[11px]">Sin entregas registradas en las últimas 4h.</p>
                      ) : (
                        detalle.ultimas4h.map((p) => (
                          <FilaEnvio
                            key={p.codigo}
                            p={p}
                            info={infoRutaPorPedido.get(p.codigo)}
                            variante="ultimas"
                            seleccionado={selectedPedidoCodigo === p.codigo}
                            onSelectPedido={onSelectPedido}
                            onSelectUnidad={onSelectUnidad}
                          />
                        ))
                      )
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })
        )}
      </div>
    </div>
  );
};
