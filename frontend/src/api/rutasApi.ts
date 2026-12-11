import { apiClient } from './client';
import type { Ubicacion } from '../types';

// Coincide con la respuesta de GET /api/planificacion/rutas (PlanificacionController)
export interface ParadaRutaApi {
  id: number;
  orden: number;
  pedidoId: number;
  codigoPedido: string;
  /** Productos de ese pedido que lleva esta parada (un pedido puede repartirse en varias unidades) */
  cantidadUnidades?: number;
  destino: Ubicacion;
  horaEstimadaLlegada: string;
  /** Acondicionamiento en el cliente (1 h por entrega, FAQ 14) */
  tiempoServicioMin?: number;
  entregada: boolean;
}

export interface RutaApi {
  id: number;
  codigo: string;
  unidadCodigo: string;
  almacenOrigenCodigo?: string | null;
  almacenOrigenNombre?: string | null;
  estado: 'PLANIFICADA' | 'EN_EJECUCION' | 'COMPLETADA' | 'REPLANIFICADA' | string;
  /** Hora simulada en que el vehículo sale del almacén */
  fechaHoraGeneracion?: string;
  paradas: ParadaRutaApi[];
  // Esquinas del recorrido calculado en el backend; permiten dibujar la ruta real y no una aproximación
  camino?: Ubicacion[];
  /** Regreso al terminar: almacén con stock más cercano y hora de llegada (el camino ya lo incluye) */
  almacenRetornoCodigo?: string | null;
  horaLlegadaAlmacen?: string | null;
  /** Solo rutas de rescate: va al punto de la avería (dejando carga de alta holgura en almacén si llevaba), trasvasa 30 min y luego entrega */
  rescataA?: string | null;
  partida?: Ubicacion | null;
  puntoDescarga?: Ubicacion | null;
  llegadaDescarga?: string | null;
  almacenDescarga?: string | null;
  puntoTrasvase?: Ubicacion | null;
  llegadaTrasvase?: string | null;
  finTrasvase?: string | null;
  /** Replanificación: esquina donde la unidad en marcha cambió de destino, y a qué hora */
  puntoDesvio?: Ubicacion | null;
  horaDesvio?: string | null;
}

export const rutasApi = {
  async listar(): Promise<RutaApi[]> {
    try {
      const response = await apiClient.get<RutaApi[]>('/api/planificacion/rutas');
      return Array.isArray(response.data) ? response.data : [];
    } catch {
      return [];
    }
  },
};