import { useEffect, useState } from 'react';
import { simulacionApi, type AveriaHistorial } from '../api/simulacionApi';

/**
 * Historial de averías de la corrida, con la holgura de los pedidos de cada unidad (para decidir si una
 * avería tipo 1 puede esperar sus 2 h o necesita socorro).
 *
 * @param activo false = no consulta (otra pantalla o sin datos)
 * @param clave  cambia al pasar de un backend a otro: se empieza de cero
 */
export function useHistorialAverias(activo: boolean, clave: string, pollMs = 3000) {
  const [averias, setAverias] = useState<AveriaHistorial[]>([]);

  useEffect(() => {
    if (!activo) return;
    let vivo = true;
    const cargar = () =>
      simulacionApi
        .historialAverias()
        .then((lista) => { if (vivo) setAverias(lista); })
        .catch(() => { /* se reintenta en la próxima consulta */ });
    cargar();
    const t = setInterval(cargar, pollMs);
    return () => {
      vivo = false;
      clearInterval(t);
      setAverias([]);
    };
  }, [activo, clave, pollMs]);

  return averias;
}

/** true si la avería deja algún pedido llegando tarde y nadie fue a socorrerla */
export const requiereAtencion = (a: AveriaHistorial) =>
  !a.resuelta && a.socorro === null && a.margenMinimoMin !== null && a.margenMinimoMin < 0;
