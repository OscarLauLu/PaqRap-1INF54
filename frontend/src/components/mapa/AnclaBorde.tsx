import React, { useRef, useState } from 'react';

export type Borde = 'arriba' | 'abajo' | 'izquierda' | 'derecha';

/** Sitio de un control sobre el mapa: en qué borde está y qué tan avanzado a lo largo de él (0 a 1). */
export interface Anclaje {
  borde: Borde;
  pos: number;
}

export const esAnclaje = (v: unknown): boolean => {
  const a = v as Partial<Anclaje> | null;
  return !!a && ['arriba', 'abajo', 'izquierda', 'derecha'].includes(a.borde as string) && typeof a.pos === 'number';
};

const MARGEN = 8;
/** Movimiento mínimo (px) para considerar que se está arrastrando y no haciendo clic */
const UMBRAL = 5;

const limitar = (v: number) => Math.min(1, Math.max(0, v));

const estiloDe = ({ borde, pos }: Anclaje): React.CSSProperties => {
  const p = limitar(pos);
  const aLoLargo = `calc(${MARGEN}px + (100% - ${2 * MARGEN}px) * ${p})`;
  if (borde === 'arriba' || borde === 'abajo') {
    return { [borde === 'arriba' ? 'top' : 'bottom']: MARGEN, left: aLoLargo, transform: `translateX(${-p * 100}%)` };
  }
  return { [borde === 'izquierda' ? 'left' : 'right']: MARGEN, top: aLoLargo, transform: `translateY(${-p * 100}%)` };
};

interface AnclaBordeProps {
  anclaje: Anclaje;
  onMover: (nuevo: Anclaje) => void;
  className?: string;
  children: (borde: Borde) => React.ReactNode;
}

/**
 * Control flotante del mapa que se puede arrastrar, pero solo por sus bordes: al moverlo se pega al borde más
 * cercano al puntero, así nunca queda en el interior tapando pedidos. Un clic sin arrastre funciona igual.
 */
export const AnclaBorde: React.FC<AnclaBordeProps> = ({ anclaje, onMover, className = '', children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [arrastre, setArrastre] = useState<Anclaje | null>(null);
  const seArrastro = useRef(false);
  const actual = arrastre ?? anclaje;

  const alPresionar = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    seArrastro.current = false;
    const inicio = { x: e.clientX, y: e.clientY };
    let ultimo: Anclaje | null = null;

    const mover = (ev: PointerEvent) => {
      const el = ref.current;
      const mapa = el?.parentElement;
      if (!el || !mapa) return;
      if (!seArrastro.current && Math.hypot(ev.clientX - inicio.x, ev.clientY - inicio.y) < UMBRAL) return;
      seArrastro.current = true;
      const caja = mapa.getBoundingClientRect();
      const x = ev.clientX - caja.left;
      const y = ev.clientY - caja.top;
      const distancias: [Borde, number][] = [
        ['izquierda', x], ['derecha', caja.width - x], ['arriba', y], ['abajo', caja.height - y],
      ];
      const borde = distancias.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
      const horizontal = borde === 'arriba' || borde === 'abajo';
      const largo = horizontal ? caja.width : caja.height;
      const propio = horizontal ? el.offsetWidth : el.offsetHeight;
      const libre = Math.max(1, largo - 2 * MARGEN - propio);
      ultimo = { borde, pos: limitar(((horizontal ? x : y) - propio / 2 - MARGEN) / libre) };
      setArrastre(ultimo);
    };
    const soltar = () => {
      window.removeEventListener('pointermove', mover);
      window.removeEventListener('pointerup', soltar);
      window.removeEventListener('pointercancel', soltar);
      if (ultimo) onMover(ultimo);
      setArrastre(null);
    };
    window.addEventListener('pointermove', mover);
    window.addEventListener('pointerup', soltar);
    window.addEventListener('pointercancel', soltar);
  };

  return (
    <div
      ref={ref}
      style={estiloDe(actual)}
      onPointerDown={alPresionar}
      // Al soltar tras arrastrar no se debe activar el botón
      onClickCapture={(e) => {
        if (seArrastro.current) {
          e.preventDefault();
          e.stopPropagation();
          seArrastro.current = false;
        }
      }}
      className={`absolute z-10 w-max touch-none select-none ${arrastre ? 'cursor-grabbing' : 'cursor-grab'} ${className}`}
    >
      {children(actual.borde)}
    </div>
  );
};

/** Posición de un cuadro desplegable junto a su botón, abriéndose hacia el interior del mapa. */
export const haciaDentro = ({ borde, pos }: Anclaje): string => {
  if (borde === 'arriba' || borde === 'abajo') {
    return `${borde === 'arriba' ? 'top-full mt-2' : 'bottom-full mb-2'} ${pos < 0.5 ? 'left-0' : 'right-0'}`;
  }
  return `${borde === 'izquierda' ? 'left-full ml-2' : 'right-full mr-2'} ${pos < 0.5 ? 'top-0' : 'bottom-0'}`;
};
