import React, { useEffect, useState } from 'react';
import { Truck, CalendarDays, AlertTriangle, Info, Rocket, Loader2, CalendarClock, Layers, Gauge } from 'lucide-react';
import { Card } from '../ui/Card';
import { SelectorFecha } from '../ui/SelectorFecha';
import { SelectorHora } from '../ui/SelectorHora';
import { simulacionApi } from '../../api/simulacionApi';
import { flotaApi } from '../../api/flotaApi';
import { setBackend } from '../../api/client';
import type { TipoEscenario } from '../../types';

interface Props {
  onSimulacionIniciada: (escenario: TipoEscenario) => void;
}

const ESCENARIOS: { id: TipoEscenario; titulo: string; detalle: string; Icono: React.ElementType }[] = [
  { id: 'DIA_A_DIA', titulo: 'Operación día a día', detalle: 'Operación en tiempo real de las entregas, sin duración fija.', Icono: Truck },
  { id: 'SIMULACION_5D', titulo: 'Simulación 5D', detalle: '5 días simulados de operación logística (30–60 min de ejecución real).', Icono: CalendarDays },
  { id: 'COLAPSO_LOGISTICO', titulo: 'Simulación de colapso', detalle: 'Corre hasta que un solo pedido incumpla su plazo límite.', Icono: AlertTriangle },
];

// Flota fijada por el docente (autos 28, motos 52, bicicletas 64) y capacidad de almacenes intermedios
const FLOTA_POR_DEFECTO = {
  numAutos: 28,
  numMotos: 52,
  numBicicletas: 64,
  capacidadAlmacenIntermedio: 1000,
  tasaIncrementoPedidos: 1.0,
};

const inputUmbral =
  'w-12 rounded-md border border-ink-300 bg-white px-1 py-0.5 text-center text-sm font-bold text-ink-900 outline-none focus:border-brand-500';

const dos = (n: number) => String(n).padStart(2, '0');

export const ConfiguracionPage: React.FC<Props> = ({ onSimulacionIniciada }) => {
  const [escenario, setEscenario] = useState<TipoEscenario>('DIA_A_DIA');

  // Sin valores por defecto: el usuario debe elegir la fecha y la hora de inicio de forma explícita
  const [fechaInicio, setFechaInicio] = useState('');
  const [horaInicio, setHoraInicio] = useState('');

  const usarAhora = () => {
    const d = new Date();
    setFechaInicio(`${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`);
    setHoraInicio(`${dos(d.getHours())}:${dos(d.getMinutes())}`);
  };

  // Reloj para el aviso de la operación día a día (se refresca cada 30 s)
  const [ahora, setAhora] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setAhora(new Date()), 30000);
    return () => clearInterval(t);
  }, []);

  const resumenInicio =
    fechaInicio && horaInicio
      ? new Date(`${fechaInicio}T${horaInicio}:00`).toLocaleDateString('es-PE', {
          weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
        }) + ` · ${horaInicio} h`
      : null;

  // Velocidad por tipo de vehículo (km/h). Valores iniciales: los de data.sql
  const [velAuto, setVelAuto] = useState(40);
  const [velMoto, setVelMoto] = useState(25);
  const [velBici, setVelBici] = useState(12);
  const [aplicandoVel, setAplicandoVel] = useState(false);
  const [avisoVel, setAvisoVel] = useState<{ ok: boolean; texto: string } | null>(null);

  const [horasVerde, setHorasVerde] = useState(12);
  const [horasAmbar, setHorasAmbar] = useState(4);

  const [iniciando, setIniciando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    simulacionApi.obtenerSemaforo().then((s) => {
      if (s) {
        if (s.horasVerde !== undefined && s.horasVerde !== null) setHorasVerde(s.horasVerde);
        if (s.horasAmbar !== undefined && s.horasAmbar !== null) setHorasAmbar(s.horasAmbar);
      }
    });
  }, []);

  // Cambio en caliente: rige desde la siguiente iteración de planificación
  const aplicarVelocidades = async () => {
    setAvisoVel(null);
    const valores = [
      ['Auto', velAuto],
      ['Moto', velMoto],
      ['Bicicleta', velBici],
    ] as const;
    if (valores.some(([, v]) => !(v > 0))) {
      setAvisoVel({ ok: false, texto: 'Las velocidades deben ser mayores que 0.' });
      return;
    }
    setAplicandoVel(true);
    try {
      setBackend(escenario === 'DIA_A_DIA' ? 'operacion' : 'simulacion');
      for (const [tipo, v] of valores) {
        await flotaApi.actualizarVelocidadTipo(tipo, v);
      }
      setAvisoVel({ ok: true, texto: 'Velocidades aplicadas. Rigen desde la siguiente planificación.' });
    } catch {
      setAvisoVel({ ok: false, texto: 'No se pudieron aplicar las velocidades. Revisa que el sistema esté en ejecución e inténtalo de nuevo.' });
    } finally {
      setAplicandoVel(false);
    }
  };

  const iniciar = async () => {
    setIniciando(true);
    setError(null);

    // La operación día a día corre en la fecha y hora actuales: solo las simulaciones piden inicio
    if (escenario !== 'DIA_A_DIA' && (!fechaInicio || !horaInicio)) {
      setError('Ingresa la fecha y la hora de inicio.');
      setIniciando(false);
      return;
    }
    if (horasAmbar >= horasVerde) {
      setError('El umbral Ámbar debe ser menor que el umbral Verde.');
      setIniciando(false);
      return;
    }

    if (escenario === 'DIA_A_DIA') {
      try {
        setBackend('operacion');
        try {
          await simulacionApi.actualizarSemaforo(horasVerde, horasAmbar);
        } catch (e) {
          console.warn('Aviso al actualizar semáforo:', e);
        }
        // No se configura ni se reinicia: la operación ya corre en el backend de operación desde que
        // se enciende. Si estuviera detenida, el backend la inicia en la hora actual; si ya corre,
        // entrar no la toca (antes se reiniciaba y se perdían los pedidos registrados).
        try {
          await simulacionApi.iniciarSimulacion('DIA_A_DIA');
        } catch (e) {
          console.warn('No se pudo confirmar la operación día a día:', e);
        }
        onSimulacionIniciada(escenario);
      } catch (err: any) {
        console.error('Error al iniciar operación día a día:', err);
        const url = err?.config?.url || '';
        const method = err?.config?.method?.toUpperCase() || 'POST';
        const status = err?.response?.status || err?.status || '';
        const msg = err?.response?.data?.message || err?.response?.data || err?.message;
        setError(`No se pudo iniciar la operación día a día (${method} ${url} ${status}): ${msg}`);
      } finally {
        setIniciando(false);
      }
      return;
    }

    // Escenarios de simulación (5D o Colapso)
    try {
      setBackend('simulacion');
      try {
        await simulacionApi.actualizarSemaforo(horasVerde, horasAmbar);
      } catch (e) {
        console.warn('Aviso al actualizar semáforo:', e);
      }
      try {
        await simulacionApi.configurar({
          ...FLOTA_POR_DEFECTO,
          archivoPedidos: undefined,
          archivoBloqueos: undefined,
          fechaHoraInicio: `${fechaInicio}T${horaInicio}:00`,
        });
      } catch (e) {
        console.warn('Aviso al configurar simulación (se usarán datos por defecto):', e);
      }
      await simulacionApi.iniciarSimulacion(escenario);
      onSimulacionIniciada(escenario);
    } catch (err: any) {
      console.error('Error al iniciar simulación:', err);
      const url = err?.config?.url || '';
      const method = err?.config?.method?.toUpperCase() || 'POST';
      const status = err?.response?.status || err?.status || '';
      const msg = err?.response?.data?.message || err?.response?.data || err?.message;
      setError(`No se pudo iniciar la simulación (${method} ${url} ${status}): ${msg}`);
    } finally {
      setIniciando(false);
    }
  };

  return (
    <main className="flex-1 p-4 md:p-5 space-y-3 [&>*]:p-4!">
      {/* ===== Selecciona el escenario ===== */}
      <Card icono={Layers} titulo="Selecciona el escenario">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4" role="radiogroup">
          {ESCENARIOS.map(({ id, titulo, detalle, Icono }) => {
            const activo = escenario === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={activo}
                onClick={() => setEscenario(id)}
                className={`rounded-xl border-2 px-4 py-5 flex flex-col items-center gap-3 transition-colors ${
                  activo ? 'border-brand-500 bg-brand-50' : 'border-line-200 bg-white hover:bg-gray-50'
                }`}
              >
                <span className="flex items-center gap-3 self-start">
                  <span
                    className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                      activo ? 'border-brand-500' : 'border-ink-300'
                    }`}
                  >
                    {activo && <span className="w-2.5 h-2.5 rounded-full bg-brand-500" />}
                  </span>
                  <span className={`font-bold ${activo ? 'text-brand-500' : 'text-ink-900'}`}>{titulo}</span>
                </span>

                {/* Ícono: negro sin seleccionar, azul al seleccionar */}
                <Icono className={`w-14 h-14 transition-colors ${activo ? 'text-brand-500' : 'text-ink-900'}`} />

                <span className="text-xs text-ink-400 text-center">{detalle}</span>
              </button>
            );
          })}
        </div>
      </Card>

      {/* ===== Configura el inicio: solo para las simulaciones (5D y colapso) ===== */}
      {escenario !== 'DIA_A_DIA' ? (
      <Card icono={CalendarClock} titulo="Configura el inicio">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start -mt-3">
          <div>
            <span className="block text-sm font-semibold text-ink-700 mb-1.5">
              Fecha de inicio <span className="text-red-500">*</span>
            </span>
            <SelectorFecha value={fechaInicio} onChange={setFechaInicio} ariaLabel="Fecha de inicio" />
          </div>

          <div>
            <span className="block text-sm font-semibold text-ink-700 mb-1.5">
              Hora de inicio <span className="text-red-500">*</span>
            </span>
            <SelectorHora value={horaInicio} onChange={setHoraInicio} ariaLabel="Hora de inicio" />
          </div>

          <div className="flex items-center gap-3 rounded-md bg-brand-50 px-5 py-3 text-sm text-ink-500">
            <Info className="w-5 h-5 text-brand-500 shrink-0" />
            <div className="space-y-1">
              <p>La simulación inicia desde la fecha y hora configuradas.</p>
              {resumenInicio && <p className="font-semibold text-ink-900 first-letter:uppercase">{resumenInicio}</p>}
              <button type="button" onClick={usarAhora} className="text-brand-500 font-semibold hover:underline">
                Usar fecha y hora actual
              </button>
            </div>
          </div>
        </div>
      </Card>
      ) : (
        <div className="flex items-center gap-3 rounded-xl border border-line-200 bg-white px-5 py-3 text-sm text-ink-500">
          <Info className="w-5 h-5 text-brand-500 shrink-0" />
          <p>
            La operación día a día trabaja con la <span className="font-semibold text-ink-900">fecha y hora actuales</span>
            {' '}({ahora.toLocaleDateString('es-PE')} {ahora.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}).
            No necesitas configurar el inicio.
          </p>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">{error}</div>
      )}

      {/* ===== Semáforo (ancho completo) + botón arriba a su derecha ===== */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:items-stretch [&&]:p-0!">
        <div className="min-w-0 md:col-span-2 flex flex-col gap-3">
          <div className="flex-1 flex flex-col [&>*]:flex-1 [&>*]:p-4!">
          <Card icono={Info} titulo="Rangos del semáforo de criticidad">
            <p className="text-xs text-ink-400 mb-3 -mt-2">
              Horas de holgura restante hasta el plazo límite. Cambiarlos aplica en caliente, sin reiniciar el sistema.
            </p>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5">
                <span className="leading-tight">
                  <span className="block text-sm font-bold text-red-600">Crítico</span>
                  <span className="block text-xs text-ink-500">Replanificar inmediatamente</span>
                </span>
                <span className="flex items-center gap-1 text-sm font-bold text-ink-700 shrink-0">
                  &lt;
                  <input type="number" min={0} value={horasAmbar} onChange={(e) => setHorasAmbar(Number(e.target.value))}
                    className={inputUmbral} aria-label="Límite de crítico (horas)" />
                  h
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5">
                <span className="leading-tight">
                  <span className="block text-sm font-bold text-amber-700">En riesgo</span>
                  <span className="block text-xs text-ink-500">Preparar planificación</span>
                </span>
                <span className="text-sm font-bold text-ink-700 shrink-0">
                  {horasAmbar}–{horasVerde} h
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-green-200 bg-green-50 px-4 py-2.5">
                <span className="leading-tight">
                  <span className="block text-sm font-bold text-green-700">Óptimo</span>
                  <span className="block text-xs text-ink-500">Continúa con la ruta</span>
                </span>
                <span className="flex items-center gap-1 text-sm font-bold text-ink-700 shrink-0">
                  ≥
                  <input type="number" min={0} value={horasVerde} onChange={(e) => setHorasVerde(Number(e.target.value))}
                    className={inputUmbral} aria-label="Límite de óptimo (horas)" />
                  h
                </span>
              </div>
            </div>
          </Card>
        </div>
          <div className="flex justify-center p-0!">
        <button
          type="button"
          onClick={iniciar}
          disabled={iniciando}
          className="w-full flex items-center justify-center gap-2 rounded-xl bg-brand-500 hover:bg-brand-600 active:bg-brand-700 disabled:opacity-50 text-white font-bold px-6 py-2.5 text-base transition-colors"
        >
          {iniciando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Rocket className="w-4 h-4" />}
          {escenario === 'DIA_A_DIA' ? 'Ir a la operación' : 'Iniciar Simulación'}
        </button>
      </div>

        </div>

        <div className="flex flex-col gap-3">

          {/* Velocidad por tipo de unidad: cambio en caliente */}
          <div className="flex-1 flex flex-col [&>*]:flex-1 [&>*]:p-4!">
          <Card icono={Gauge} titulo="Velocidad por tipo">
            <div className="space-y-2 -mt-2">
              {[
                { etiqueta: 'Autos', valor: velAuto, cambiar: setVelAuto },
                { etiqueta: 'Motos', valor: velMoto, cambiar: setVelMoto },
                { etiqueta: 'Bicicletas', valor: velBici, cambiar: setVelBici },
              ].map(({ etiqueta, valor, cambiar }) => (
                <label key={etiqueta} className="flex items-center justify-between gap-3">
                  <span className="text-sm font-semibold text-ink-700">{etiqueta}</span>
                  <span className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={valor}
                      onChange={(e) => cambiar(e.target.value === '' ? 0 : Number(e.target.value))}
                      className="w-20 rounded-lg border border-ink-300 bg-white px-2 py-0.5 text-center text-sm font-bold text-ink-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                    />
                    <span className="text-xs text-ink-500">km/h</span>
                  </span>
                </label>
              ))}
              <button
                type="button"
                onClick={aplicarVelocidades}
                disabled={aplicandoVel}
                className="w-full flex items-center justify-center gap-2 rounded-lg bg-gray-200 hover:bg-gray-300 disabled:opacity-50 text-gray-700 font-bold px-4 py-1.5 text-sm transition-colors"
              >
                {aplicandoVel && <Loader2 className="w-4 h-4 animate-spin" />}
                Aplicar velocidades
              </button>
              <p className="text-[11px] leading-tight text-ink-400">
                En caliente: rigen desde la siguiente planificación, en el escenario elegido.
              </p>
              {avisoVel && (
                <p className={`text-xs rounded-md px-2.5 py-2 ${avisoVel.ok ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
                  {avisoVel.texto}
                </p>
              )}
            </div>
          </Card>
          </div>
        </div>
      </div>
    </main>
  );
};
