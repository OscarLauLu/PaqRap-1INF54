import React, { useMemo, useRef, useState } from 'react';
import { Car, ClipboardList, Construction, Loader2, RotateCcw, Trash2, Upload, Wrench } from 'lucide-react';
import { usePedidosRegistro } from '../../hooks/usePedidosRegistro';
import { usePedidosOcultos } from '../../hooks/usePedidosOcultos';
import type { NuevoPedidoDatos } from '../../types/registro';
import { archivosApi } from '../../api/archivosApi';
import { pedidosApi } from '../../api/pedidosApi';
import { FormularioPedido } from './FormularioPedido';
import { TablaPedidos } from './TablaPedidos';
import { PestanaAverias } from './PestanaAverias';
import { PestanaBloqueos } from './PestanaBloqueos';
import { Aviso } from './ui';
import { formatFechaHora } from './utils';

type Pestana = 'pedidos' | 'bloqueos' | 'averias';

const PESTANAS: { id: Pestana; titulo: string; detalle: string; Icono: React.ElementType }[] = [
  { id: 'pedidos', titulo: 'Pedidos de P', detalle: 'Entrega de producto', Icono: Car },
  { id: 'bloqueos', titulo: 'Bloqueos', detalle: 'Calle cerrada', Icono: Construction },
  { id: 'averias', titulo: 'Averías', detalle: 'Vehículos dañados', Icono: Wrench },
];

export const RegistroPage: React.FC = () => {
  const [pestana, setPestana] = useState<Pestana>('pedidos');
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [subiendoArchivo, setSubiendoArchivo] = useState(false);
  const { pedidos, cargando, registrar, recargar } = usePedidosRegistro();
  const inputArchivo = useRef<HTMLInputElement>(null);
  const { ocultos, ocultar, mostrarTodos } = usePedidosOcultos();
  const [seleccionados, setSeleccionados] = useState<Set<string>>(new Set());

  // Lista que se ve: sin los pedidos que el operador quitó (solo visual, siguen en la base de datos)
  const visibles = useMemo(() => pedidos.filter((p) => !ocultos.has(p.codigo)), [pedidos, ocultos]);
  const ocultosEnLista = pedidos.length - visibles.length;
  const marcados = useMemo(
    () => visibles.filter((p) => seleccionados.has(p.codigo)).map((p) => p.codigo),
    [visibles, seleccionados],
  );

  const alternarSeleccion = (codigo: string) =>
    setSeleccionados((prev) => {
      const sig = new Set(prev);
      if (!sig.delete(codigo)) sig.add(codigo);
      return sig;
    });
  const seleccionarTodos = (marcar: boolean) =>
    setSeleccionados(marcar ? new Set(visibles.map((p) => p.codigo)) : new Set());
  const quitar = (codigos: string[]) => {
    ocultar(codigos);
    setSeleccionados((prev) => new Set([...prev].filter((c) => !codigos.includes(c))));
  };
  const quitarMarcados = () => {
    const ok = window.confirm(
      `¿Quitar ${marcados.length} pedido(s) de la lista?\n\nSolo se ocultan en esta pantalla: no se borran de la base de datos ni afectan al mapa ni a la planificación.`,
    );
    if (ok) quitar(marcados);
  };

  const handleRegistrar = async (datos: NuevoPedidoDatos) => {
    const nuevo = await registrar(datos);
    setMensaje(
      nuevo.plazoLimiteEntrega
        ? `Pedido ${nuevo.codigo} registrado para ${nuevo.cliente}. Vence el ${formatFechaHora(nuevo.plazoLimiteEntrega)}.`
        : `Pedido ${nuevo.codigo} registrado para ${nuevo.cliente}.`,
    );
  };

  const handleArchivo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    setSubiendoArchivo(true);
    try {
      const r = await pedidosApi.subirArchivo(archivo);
      recargar();
      const partes = [`${r.registradosAhora} registrado(s) ahora`];
      if (r.programados > 0) {
        const desde = r.proximoProgramado ? formatFechaHora(r.proximoProgramado) : '';
        const hasta = r.ultimoProgramado ? formatFechaHora(r.ultimoProgramado) : '';
        partes.push(`${r.programados} entrarán a su hora de registro (${desde === hasta ? desde : `del ${desde} al ${hasta}`})`);
      }
      if (r.omitidosVencidos > 0) partes.push(`${r.omitidosVencidos} omitido(s) porque su plazo ya venció`);
      setMensaje(`Archivo "${archivo.name}" procesado: ${partes.join(', ')}.`);
    } catch {
      setMensaje('No se pudo procesar el archivo de pedidos. Revisa el formato (##d##h##m:posX,posY,idCliente,cant,plazo, o sin fecha: posX,posY,idCliente,cant,plazo).');
    } finally {
      setSubiendoArchivo(false);
    }
  };

  return (
    <main className="flex-1 p-6 md:p-8 space-y-6">
      {/* Pestañas */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {PESTANAS.map(({ id, titulo, detalle, Icono }) => {
          const activa = pestana === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                setPestana(id);
                setMensaje(null);
              }}
              className={`flex items-center gap-4 rounded-xl border px-5 py-4 text-left transition-colors ${
                activa
                  ? 'border-brand-500 bg-brand-50 shadow-sm'
                  : 'border-line-200 bg-white hover:bg-gray-50'
              }`}
            >
              <Icono className={`w-10 h-10 shrink-0 ${activa ? 'text-brand-500' : 'text-ink-900'}`} />
              <span>
                <span className={`block text-lg font-bold ${activa ? 'text-brand-500' : 'text-ink-900'}`}>
                  {titulo}
                </span>
                <span className="block text-sm text-ink-400">{detalle}</span>
              </span>
            </button>
          );
        })}
      </div>

      {pestana === 'pedidos' && (
        <>
          <FormularioPedido onSubmit={handleRegistrar} />

          {/* Botones de acción alineados a la derecha (igual que en Bloqueos) */}
          <div className="flex flex-wrap justify-end gap-4">
            <input
              ref={inputArchivo}
              type="file"
              accept=".txt,.csv"
              onChange={handleArchivo}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => inputArchivo.current?.click()}
              disabled={subiendoArchivo}
              className="flex items-center gap-2 rounded-xl bg-gray-500 hover:bg-gray-600 disabled:opacity-50 text-white font-semibold px-5 py-2.5 text-sm transition-colors"
            >
              {subiendoArchivo ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              Cargar archivo
            </button>
            <button
              type="submit"
              form="form-nuevo-pedido"
              className="rounded-xl bg-brand-500 hover:bg-brand-600 active:bg-brand-700 text-white font-semibold px-6 py-2.5 text-sm transition-colors"
            >
              Registrar pedido
            </button>
          </div>

          {mensaje && <Aviso mensaje={mensaje} onCerrar={() => setMensaje(null)} />}

          {/* Lista de pedidos (título encima de la tabla, igual que "Bloqueos registrados") */}
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold text-ink-900 mb-3">
              <ClipboardList className="w-5 h-5 text-brand-500" />
              Lista de pedidos
            </h2>
            <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
              <button
                type="button"
                onClick={quitarMarcados}
                disabled={marcados.length === 0}
                className="flex items-center gap-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:bg-gray-300 disabled:text-gray-500 text-white font-semibold px-4 py-2 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
                Eliminar seleccionados{marcados.length > 0 ? ` (${marcados.length})` : ''}
              </button>
              <span className="text-ink-400">
                {visibles.length} pedido(s) en la lista
                {ocultosEnLista > 0 && ` · ${ocultosEnLista} oculto(s)`}
              </span>
              {ocultosEnLista > 0 && (
                <button
                  type="button"
                  onClick={mostrarTodos}
                  className="flex items-center gap-1.5 text-brand-600 hover:text-brand-700 font-semibold"
                >
                  <RotateCcw className="w-4 h-4" />
                  Mostrar ocultos
                </button>
              )}
            </div>
            <TablaPedidos
              pedidos={visibles}
              cargando={cargando}
              seleccionados={seleccionados}
              onSeleccionar={alternarSeleccion}
              onSeleccionarTodos={seleccionarTodos}
              onEliminar={(codigo) => quitar([codigo])}
            />
          </div>
        </>
      )}

      {pestana === 'bloqueos' && <PestanaBloqueos />}
      {pestana === 'averias' && <PestanaAverias />}
    </main>
  );
};
