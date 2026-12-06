import { useEffect, useRef, useState } from 'react';
import { simulacionApi, type EventoSistema } from '../api/simulacionApi';

/** Cuántos eventos caben en el cuadro "Eventos": al llegar uno nuevo, sale el más antiguo */
export const MAX_EVENTOS = 5;

/**
 * Últimos eventos del sistema para el cuadro "Eventos" del panel lateral ("Vehículo A012 sufrió una
 * avería", "Bloqueo vial activo hasta las 18:57", ...). Es una cola de 5: cada evento se queda hasta que
 * lo desplaza uno nuevo. Al entrar a la pantalla se muestran los 5 más recientes que tenga el backend.
 *
 * @param activo  false = no consulta (otra pantalla o sin datos)
 * @param clave   cambia al pasar de un backend a otro (operación / simulación): se empieza de cero
 */
export function useEventosSistema(activo: boolean, clave: string, pollMs = 1500) {
  const [eventos, setEventos] = useState<EventoSistema[]>([]);
  const ultimoId = useRef<number | null>(null);

  useEffect(() => {
    if (!activo) return;
    let vivo = true;
    const consultar = async () => {
      try {
        const { ultimoId: idBackend, eventos: nuevos } = await simulacionApi.consultarEventos(ultimoId.current);
        if (!vivo) return;
        // El backend se reinició (otra corrida): se descarta lo anterior y se pide todo de nuevo
        if (ultimoId.current !== null && idBackend < ultimoId.current) {
          ultimoId.current = null;
          setEventos([]);
          return;
        }
        ultimoId.current = Math.max(ultimoId.current ?? 0, idBackend);
        if (nuevos.length > 0) {
          // Más reciente primero; solo los 5 últimos
          setEventos((previos) => [...[...nuevos].reverse(), ...previos].slice(0, MAX_EVENTOS));
        }
      } catch {
        // Sin conexión: se reintenta en la próxima consulta
      }
    };
    consultar();
    const t = setInterval(consultar, pollMs);
    return () => {
      // Al salir de la pantalla o cambiar de backend se empieza de cero
      vivo = false;
      clearInterval(t);
      ultimoId.current = null;
      setEventos([]);
    };
  }, [activo, clave, pollMs]);

  return eventos;
}
