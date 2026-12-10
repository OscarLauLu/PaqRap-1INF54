import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, Loader2, Save, Upload } from 'lucide-react';
import type { Ubicacion } from '../../types';
import { PLAZOS_POR_TIPO, TIPOS_ENTREGA, type TipoEntregaRegistro } from '../../types/registro';
import { pedidosApi } from '../../api/pedidosApi';
import { formatFechaHora, formatUbicacion, parseUbicacion } from '../registro/utils';

interface RegistrarPedidoPanelProps {
  /** Coordenada elegida al hacer clic en el mapa (rellena automáticamente el campo Ubicación) */
  ubicacionElegida?: Ubicacion | null;
  /** true mientras el usuario está en modo "elegir ubicación haciendo clic en el mapa" */
  eligiendoUbicacion?: boolean;
  onAlternarElegirUbicacion?: () => void;
  /** Se invoca tras registrar uno o varios pedidos para refrescar el mapa (y opcionalmente resaltar el nuevo) */
  onPedidoRegistrado?: (codigoPedido?: string) => void;
}

const inputBase =
  'w-full rounded-lg border border-(--color-ink-300) bg-white px-3 py-1.5 text-sm text-(--color-ink-900) outline-none focus:border-(--color-brand-500) focus:ring-2 focus:ring-(--color-brand-100) disabled:bg-gray-100';

export const RegistrarPedidoPanel: React.FC<RegistrarPedidoPanelProps> = ({
  ubicacionElegida = null,
  eligiendoUbicacion = false,
  onAlternarElegirUbicacion,
  onPedidoRegistrado,
}) => {
  const [cliente, setCliente] = useState('');
  const [ubicacion, setUbicacion] = useState('');
  const [cantidad, setCantidad] = useState('');
  const [tipoEntrega, setTipoEntrega] = useState<TipoEntregaRegistro>(TIPOS_ENTREGA[1]);
  const [plazoHoras, setPlazoHoras] = useState<number>(PLAZOS_POR_TIPO[TIPOS_ENTREGA[1]][0]);
  const [registrando, setRegistrando] = useState(false);
  const [subiendoArchivo, setSubiendoArchivo] = useState(false);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const inputArchivo = useRef<HTMLInputElement>(null);

  const plazosDisponibles = PLAZOS_POR_TIPO[tipoEntrega];

  useEffect(() => {
    if (!ubicacionElegida) return;
    setUbicacion(formatUbicacion(ubicacionElegida));
    setAviso(null);
  }, [ubicacionElegida]);

  const cambiarTipoEntrega = (nuevo: TipoEntregaRegistro) => {
    setTipoEntrega(nuevo);
    setPlazoHoras(PLAZOS_POR_TIPO[nuevo][0]);
  };

  const registrar = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const ubic = parseUbicacion(ubicacion);
    const cant = Number(cantidad);

    if (!cliente.trim()) {
      setAviso({ ok: false, texto: 'Ingresa el cliente.' });
      return;
    }
    if (!ubic || ubic.posX < 0 || ubic.posX > 70 || ubic.posY < 0 || ubic.posY > 50) {
      setAviso({ ok: false, texto: 'Ubicación inválida. Usa (x,y) dentro del mapa (0–70, 0–50).' });
      return;
    }
    if (!Number.isInteger(cant) || cant < 1) {
      setAviso({ ok: false, texto: 'La cantidad debe ser un entero mayor a 0.' });
      return;
    }

    setRegistrando(true);
    setAviso(null);
    try {
      const nuevo = await pedidosApi.registrar({
        cliente: cliente.trim(),
        ubicacion: ubic,
        cantidad: cant,
        tipoEntrega,
        plazoHoras,
      });
      setAviso({
        ok: true,
        texto: nuevo.plazoLimiteEntrega
          ? `Pedido ${nuevo.codigo} registrado. Vence el ${formatFechaHora(nuevo.plazoLimiteEntrega)}.`
          : `Pedido ${nuevo.codigo} registrado para ${nuevo.cliente}.`,
      });
      setCliente('');
      setUbicacion('');
      setCantidad('');
      cambiarTipoEntrega(TIPOS_ENTREGA[1]);
      onPedidoRegistrado?.(nuevo.codigo);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      setAviso({ ok: false, texto: msg ?? 'No se pudo registrar el pedido. Inténtalo de nuevo.' });
    } finally {
      setRegistrando(false);
    }
  };

  const handleArchivo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    setSubiendoArchivo(true);
    setAviso(null);
    try {
      const r = await pedidosApi.subirArchivo(archivo);
      const partes = [`${r.registradosAhora} registrado(s) ahora`];
      if (r.programados > 0) {
        const desde = r.proximoProgramado ? formatFechaHora(r.proximoProgramado) : '';
        const hasta = r.ultimoProgramado ? formatFechaHora(r.ultimoProgramado) : '';
        partes.push(`${r.programados} programado(s) (${desde === hasta ? desde : `${desde} – ${hasta}`})`);
      }
      if (r.omitidosVencidos > 0) partes.push(`${r.omitidosVencidos} omitido(s) por plazo vencido`);
      setAviso({ ok: true, texto: `Archivo "${archivo.name}": ${partes.join(', ')}.` });
      onPedidoRegistrado?.();
    } catch {
      setAviso({
        ok: false,
        texto: 'No se pudo procesar el archivo. Revisa el formato (##d##h##m:posX,posY,idCliente,cant,plazo o posX,posY,idCliente,cant,plazo).',
      });
    } finally {
      setSubiendoArchivo(false);
    }
  };

  const ocupado = registrando || subiendoArchivo;

  return (
    <form onSubmit={registrar} noValidate className="space-y-2.5">
      <label className="block">
        <span className="block text-xs font-semibold text-(--color-ink-500) mb-1">Cliente</span>
        <input
          type="text"
          value={cliente}
          onChange={(e) => {
            setCliente(e.target.value);
            setAviso(null);
          }}
          placeholder="Ej. Repuestos Sur"
          disabled={ocupado}
          className={inputBase}
        />
      </label>

      <div className="grid grid-cols-[1fr_auto] gap-1.5 items-end">
        <label className="block">
          <span className="block text-xs font-semibold text-(--color-ink-500) mb-1">Ubicación (x,y)</span>
          <input
            type="text"
            value={ubicacion}
            onChange={(e) => {
              setUbicacion(e.target.value);
              setAviso(null);
            }}
            placeholder="(45,43)"
            disabled={ocupado}
            className={inputBase}
          />
        </label>
        {onAlternarElegirUbicacion && (
          <button
            type="button"
            onClick={onAlternarElegirUbicacion}
            disabled={ocupado}
            aria-pressed={eligiendoUbicacion}
            title={eligiendoUbicacion ? 'Cancelar selección en el mapa' : 'Elegir coordenada haciendo clic en el mapa'}
            className={`h-[34px] px-2.5 inline-flex items-center gap-1 rounded-lg border text-xs font-semibold transition-colors ${
              eligiendoUbicacion
                ? 'bg-(--color-brand-500) text-white border-(--color-brand-500)'
                : 'bg-white text-(--color-ink-700) border-(--color-ink-300) hover:bg-gray-50'
            }`}
          >
            <Crosshair size={14} />
            <span>{eligiendoUbicacion ? 'Cancelar' : 'Mapa'}</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2">
        <label className="block">
          <span className="block text-xs font-semibold text-(--color-ink-500) mb-1">Cantidad</span>
          <input
            type="number"
            min={1}
            step={1}
            value={cantidad}
            onChange={(e) => {
              setCantidad(e.target.value);
              setAviso(null);
            }}
            placeholder="5"
            disabled={ocupado}
            className={inputBase}
          />
        </label>

        <label className="block">
          <span className="block text-xs font-semibold text-(--color-ink-500) mb-1">Entrega</span>
          <select
            value={tipoEntrega}
            onChange={(e) => cambiarTipoEntrega(e.target.value as TipoEntregaRegistro)}
            disabled={ocupado}
            className={inputBase}
          >
            {TIPOS_ENTREGA.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="block text-xs font-semibold text-(--color-ink-500) mb-1">Plazo</span>
          <select
            value={plazoHoras}
            onChange={(e) => setPlazoHoras(Number(e.target.value))}
            disabled={ocupado || plazosDisponibles.length === 1}
            className={inputBase}
          >
            {plazosDisponibles.map((h) => (
              <option key={h} value={h}>
                {h}h
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex items-center gap-2 pt-0.5">
        <button
          type="submit"
          disabled={ocupado}
          className="flex-1 flex items-center justify-center gap-1.5 rounded-lg bg-(--color-brand-500) hover:bg-(--color-brand-600) disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold px-3 py-2 text-xs transition-colors"
        >
          {registrando ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          {registrando ? 'Registrando...' : 'Registrar pedido'}
        </button>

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
          disabled={ocupado}
          title="Cargar pedidos desde archivo (.txt o .csv)"
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50 text-(--color-ink-700) font-semibold px-2.5 py-2 text-xs transition-colors shrink-0"
        >
          {subiendoArchivo ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
          <span>Archivo</span>
        </button>
      </div>

      {aviso && (
        <p className={`text-xs rounded-md px-2.5 py-2 ${aviso.ok ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
          {aviso.texto}
        </p>
      )}
    </form>
  );
};
