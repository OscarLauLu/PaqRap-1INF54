import { useEffect, useState } from 'react';
import { simulacionApi, type RefrigerioEnCurso } from '../api/simulacionApi';

/**
 * Conductores que están en su hora de refrigerio (siempre en el almacén, sin entregas pendientes).
 *
 * @param activo false = no consulta (otra pantalla o sin datos)
 * @param clave  cambia al pasar de un backend a otro: se empieza de cero
 */
export function useRefrigerios(activo: boolean, clave: string, pollMs = 2000) {
  const [lista, setLista] = useState<RefrigerioEnCurso[]>([]);

  useEffect(() => {
    if (!activo) return;
    let vivo = true;
    const cargar = () =>
      simulacionApi
        .refrigerios()
        .then((r) => { if (vivo) setLista(r); })
        .catch(() => { /* se reintenta en la próxima consulta */ });
    cargar();
    const t = setInterval(cargar, pollMs);
    return () => {
      vivo = false;
      clearInterval(t);
      setLista([]);
    };
  }, [activo, clave, pollMs]);

  return lista;
}
