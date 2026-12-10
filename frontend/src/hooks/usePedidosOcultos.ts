import { useCallback, useMemo } from 'react';
import { usePersistente } from './usePersistente';

const esListaDeTextos = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * Pedidos que el operador "eliminó" de la lista de Registro. Es solo visual: se recuerda en este navegador y
 * no se borra nada de la base de datos (los pedidos siguen existiendo para el mapa y el planificador).
 * Se guarda el código (único) y no el id, que en una BD en memoria se repite al reiniciar.
 */
export function usePedidosOcultos() {
  const [lista, guardar] = usePersistente<string[]>('paqrap.pedidosOcultos', [], esListaDeTextos);
  const ocultos = useMemo(() => new Set(lista), [lista]);

  const ocultar = useCallback(
    (codigos: string[]) => {
      if (codigos.length === 0) return;
      guardar(Array.from(new Set([...lista, ...codigos])));
    },
    [lista, guardar],
  );

  const mostrarTodos = useCallback(() => guardar([]), [guardar]);

  return { ocultos, ocultar, mostrarTodos };
}
