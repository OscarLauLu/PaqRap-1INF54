import React from 'react';
import { Trash2 } from 'lucide-react';
import type { PedidoRegistro } from '../../types/registro';
import { BadgeEstadoPedido } from '../ui/Badge';
import { formatFechaHora, formatUbicacion } from './utils';

interface Props {
  pedidos: PedidoRegistro[];
  cargando: boolean;
  /** Códigos de los pedidos marcados con el selector */
  seleccionados: Set<string>;
  onSeleccionar: (codigo: string) => void;
  /** Marca o desmarca todos los pedidos de la lista */
  onSeleccionarTodos: (marcar: boolean) => void;
  /** Quita un pedido de la lista (solo visual) */
  onEliminar: (codigo: string) => void;
}

const columnas = [
  'ID Cliente',
  'Cliente',
  'Ubicación',
  'Cantidad P',
  'Fecha de registro',
  'Plazo',
  'Fecha de vencimiento',
  'Estado',
];

export const TablaPedidos: React.FC<Props> = ({
  pedidos,
  cargando,
  seleccionados,
  onSeleccionar,
  onSeleccionarTodos,
  onEliminar,
}) => {
  const todos = pedidos.length > 0 && pedidos.every((p) => seleccionados.has(p.codigo));
  const algunos = !todos && pedidos.some((p) => seleccionados.has(p.codigo));
  const totalColumnas = columnas.length + 2;
  return (
  <div className="bg-white rounded-xl border border-line-200 shadow-sm overflow-x-auto">
    <table className="w-full text-sm text-left">
      <thead className="bg-brand-500 text-white">
        <tr>
          <th className="px-4 py-3 w-10">
            <input
              type="checkbox"
              aria-label="Seleccionar todos los pedidos"
              title="Seleccionar todos"
              checked={todos}
              ref={(el) => {
                if (el) el.indeterminate = algunos;
              }}
              onChange={(e) => onSeleccionarTodos(e.target.checked)}
              disabled={pedidos.length === 0}
              className="h-4 w-4 cursor-pointer accent-white"
            />
          </th>
          {columnas.map((c) => (
            <th key={c} className="px-4 py-3 font-semibold whitespace-nowrap">
              {c}
            </th>
          ))}
          <th className="px-4 py-3 w-12" aria-label="Acciones" />
        </tr>
      </thead>
      <tbody className="text-ink-700">
        {cargando && (
          <tr>
            <td colSpan={totalColumnas} className="px-4 py-6 text-center text-ink-400">
              Cargando pedidos...
            </td>
          </tr>
        )}
        {!cargando && pedidos.length === 0 && (
          <tr>
            <td colSpan={totalColumnas} className="px-4 py-6 text-center text-ink-400">
              Aún no hay pedidos registrados.
            </td>
          </tr>
        )}
        {pedidos.map((p) => (
          <tr
            key={p.id}
            className={`border-b border-gray-100 ${
              seleccionados.has(p.codigo) ? 'bg-brand-100/60' : 'odd:bg-white even:bg-brand-50/50'
            }`}
          >
            <td className="px-4 py-3">
              <input
                type="checkbox"
                aria-label={`Seleccionar pedido de ${p.cliente}`}
                checked={seleccionados.has(p.codigo)}
                onChange={() => onSeleccionar(p.codigo)}
                className="h-4 w-4 cursor-pointer accent-brand-500"
              />
            </td>
            <td className="px-4 py-3 whitespace-nowrap">{p.idCliente}</td>
            <td className="px-4 py-3 whitespace-nowrap">{p.cliente}</td>
            <td className="px-4 py-3 whitespace-nowrap">{formatUbicacion(p.ubicacion)}</td>
            <td className="px-4 py-3">{p.cantidad}</td>
            <td className="px-4 py-3 whitespace-nowrap">{formatFechaHora(p.fechaRegistro)}</td>
            <td className="px-4 py-3 whitespace-nowrap">{p.plazoHoras} h</td>
            <td className="px-4 py-3 whitespace-nowrap">
              {p.plazoLimiteEntrega ? formatFechaHora(p.plazoLimiteEntrega) : '—'}
            </td>
            <td className="px-4 py-3 whitespace-nowrap">
              <BadgeEstadoPedido estado={p.estado} />
            </td>
            <td className="px-4 py-3">
              <button
                type="button"
                onClick={() => onEliminar(p.codigo)}
                title="Quitar de la lista (no se borra de la base de datos)"
                aria-label={`Quitar de la lista el pedido de ${p.cliente}`}
                className="rounded-md p-1.5 text-ink-400 hover:bg-red-50 hover:text-red-600 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
  );
};
