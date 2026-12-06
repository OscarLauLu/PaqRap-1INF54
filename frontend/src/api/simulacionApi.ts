import { apiClient } from './client';
import { MetricasSimulacion, ParametrosSimulacionRequest, RelojSimuladoData, ResultadoSimulacion, SemaforoCriticidad } from '../types';
import { INITIAL_RELOJ } from './mockData';

const METRICAS_VACIAS: MetricasSimulacion = {
  totalPedidosIngresados: 0,
  pedidosEnPlazo: 0,
  pedidosTarde: 0,
  costoAcumuladoTotal: 0,
  costoAuto: 0,
  costoMoto: 0,
  costoBici: 0,
  entregasAuto: 0,
  entregasMoto: 0,
  entregasBici: 0,
  bloqueosOcurridos: 0,
  averiasOcurridas: 0,
  instanteColapso: null,
  volumenPedidosColapso: null,
};

/** Aviso breve del sistema (GET /api/simulacion/eventos) */
export interface EventoSistema {
  id: number;
  instante: string | null;
  tipo: string;
  mensaje: string;
}

/** Pedido que llevaba una unidad al averiarse (GET /api/simulacion/averias) */
export interface PedidoAveria {
  codigo: string;
  estado: string | null;
  unidad: string | null;
  plazoLimite: string | null;
  llegadaEstimada: string | null;
  /** Minutos que faltan para su plazo límite (null si ya se entregó) */
  holguraMin: number | null;
  /** Plazo − llegada estimada en minutos: negativo = llegaría tarde */
  margenMin: number | null;
}

/** Avería ocurrida, con la holgura de su carga */
export interface AveriaHistorial {
  codigo: string;
  unidad: string | null;
  tipo: 'TIPO_1' | 'TIPO_2' | 'TIPO_3' | null;
  instante: string;
  horaReincorporacion: string | null;
  finEnElLugar: string | null;
  resuelta: boolean;
  estado: string;
  socorro: string | null;
  holguraMinimaMin: number | null;
  margenMinimoMin: number | null;
  decision: string;
  pedidos: PedidoAveria[];
}

/** Conductor comiendo ahora (GET /api/simulacion/refrigerios) */
export interface RefrigerioEnCurso {
  unidad: string;
  tipo: string | null;
  almacen: string | null;
  inicio: string;
  fin: string;
  /** Minutos simulados que le quedan */
  restanteMin: number;
}

export const simulacionApi = {
  /** Historial de averías de la corrida (más reciente primero) */
  /** Conductores en su hora de refrigerio (en el almacén) */
  async refrigerios(): Promise<RefrigerioEnCurso[]> {
    const response = await apiClient.get<RefrigerioEnCurso[]>('/api/simulacion/refrigerios');
    return Array.isArray(response.data) ? response.data : [];
  },

  async historialAverias(): Promise<AveriaHistorial[]> {
    const response = await apiClient.get<AveriaHistorial[]>('/api/simulacion/averias');
    return Array.isArray(response.data) ? response.data : [];
  },

  /** Avisos con id mayor que "desde"; "ultimoId" es el id más reciente que tiene el backend */
  async consultarEventos(desde: number | null): Promise<{ ultimoId: number; eventos: EventoSistema[] }> {
    const response = await apiClient.get<{ ultimoId: number; eventos: EventoSistema[] }>('/api/simulacion/eventos', {
      params: desde !== null ? { desde } : {},
    });
    return { ultimoId: response.data?.ultimoId ?? 0, eventos: Array.isArray(response.data?.eventos) ? response.data.eventos : [] };
  },

  async consultarReloj(): Promise<RelojSimuladoData> {
    try {
      const response = await apiClient.get<RelojSimuladoData>('/api/simulacion/reloj');
      return {
        ...INITIAL_RELOJ,
        ...response.data,
      };
    } catch {
      return INITIAL_RELOJ;
    }
  },

  async consultarMetricas(): Promise<MetricasSimulacion> {
    try {
      const response = await apiClient.get<MetricasSimulacion>('/api/simulacion/metricas');
      return { ...METRICAS_VACIAS, ...response.data };
    } catch {
      return METRICAS_VACIAS;
    }
  },

  async iniciarSimulacion(escenario: string = 'DIA_A_DIA') {
    return apiClient.post<ResultadoSimulacion>('/api/simulacion/iniciar', null, {
      params: { escenario },
    });
  },

  async detenerSimulacion() {
    return apiClient.post('/api/simulacion/detener');
  },

  // Pausa la simulación sin finalizarla: el reloj se congela en el backend.
  async pausarSimulacion() {
    return apiClient.post('/api/simulacion/pausar');
  },

  // Reanuda una simulación pausada desde el mismo instante simulado.
  async reanudarSimulacion() {
    return apiClient.post('/api/simulacion/reanudar');
  },

  async cambiarVelocidad(factor: number) {
    try {
      return await apiClient.post('/api/simulacion/velocidad', null, { params: { factor } });
    } catch {
      return null;
    }
  },

  async configurar(params: ParametrosSimulacionRequest) {
    return apiClient.post('/api/simulacion/configurar', params);
  },

  async listarResultados(): Promise<ResultadoSimulacion[]> {
    const response = await apiClient.get<ResultadoSimulacion[]>('/api/simulacion/resultados');
    return response.data;
  },

  async obtenerSemaforo(): Promise<SemaforoCriticidad> {
    try {
      const response = await apiClient.get<SemaforoCriticidad>('/api/mapa/semaforo');
      return response.data;
    } catch {
      // Valores por defecto reales del backend (ConfiguracionSemaforo.java).
      return { horasVerde: 12, horasAmbar: 4 };
    }
  },

  async actualizarSemaforo(horasVerde: number, horasAmbar: number) {
    return apiClient.put('/api/mapa/semaforo', null, { params: { horasVerde, horasAmbar } });
  },
};
