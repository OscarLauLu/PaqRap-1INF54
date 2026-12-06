package com.paqrap.logistics.planificacion.model;

import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.redvial.model.RedVial;
import com.paqrap.logistics.redvial.model.Ubicacion;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.function.Function;

/**
 * Replanificación de unidades que ya van en ruta (prueba de Operación día a día: "las unidades en ruta
 * cambian de destino según prioridad y plazo").
 * <p>
 * Un pedido nuevo (p. ej. uno priorizado de 4 h) puede incorporarse a la ruta de una unidad que ya salió:
 * <ul>
 *   <li><b>Inserción:</b> si a la unidad le sobra capacidad, el pedido entra como una parada más, en la
 *   posición que menos km agrega.</li>
 *   <li><b>Intercambio:</b> si va llena, el pedido toma el lugar de otro pendiente con mucho más plazo, que
 *   vuelve a la cola de planificación para otra unidad.</li>
 * </ul>
 * Reglas que nunca se rompen: ninguna parada pendiente de esa ruta pasa de su plazo límite, la unidad no se
 * desvía de la parada a la que ya viaja (solo cambian las siguientes, o todas si aún no sale de su punto), y su
 * conductor sigue pudiendo volver al almacén a tiempo para comer.
 */
public final class DesvioRutas {

    /** Minutos de acondicionamiento en cada entrega (RF-09). */
    private static final int SERVICIO_MIN = 60;
    /** Margen por desvíos en el regreso al almacén (igual que en el algoritmo ACO). */
    private static final int MARGEN_RETORNO_MIN = 15;
    /** Un pedido solo se saca de una ruta para dejar paso a otro si le sobran al menos estas horas de plazo. */
    public static final int HOLGURA_MIN_PARA_CEDER_H = 6;
    /** …y su plazo debe ser al menos tantas horas posterior al del pedido que lo reemplaza. */
    public static final int VENTAJA_PLAZO_H = 4;

    private DesvioRutas() {
    }

    /** Resultado de evaluar (o aplicar) un desvío. {@code cedido} es el pedido que sale de la ruta, si hubo intercambio. */
    public record Desvio(Ruta ruta, Pedido pedido, Pedido cedido, int posicion, double kmExtra, double costoExtra) {
    }

    /** Plan de una ruta editada: su recorrido pendiente con la hora de llegada de cada parada. */
    private record Plan(List<Pedido> paradas, List<LocalDateTime> llegadas, int primeraCambiada, double kmExtra) {
    }

    /**
     * Mejor desvío (el que menos km agrega) para incorporar {@code pedido} a alguna de las rutas en curso,
     * o null si ninguna puede sin romper un plazo.
     *
     * @param kmExtraMax máximo de km que se acepta agregar a la ruta (usar Double.MAX_VALUE para no limitar)
     * @param permitirIntercambio si es false, solo se intenta insertar en unidades con capacidad libre
     * @param limiteRetorno hora máxima a la que la unidad debe estar de vuelta en el almacén (null = sin límite)
     */
    public static Desvio mejorDesvio(Pedido pedido, Collection<Ruta> rutasEnCurso, RedVial red, LocalDateTime ahora,
                                     double kmExtraMax, boolean permitirIntercambio,
                                     Function<Ruta, LocalDateTime> limiteRetorno) {
        if (pedido == null || pedido.getDestino() == null || pedido.getPlazoLimiteEntrega() == null) return null;
        Desvio mejor = null;
        for (Ruta ruta : rutasEnCurso) {
            Desvio d = evaluar(pedido, ruta, red, ahora, kmExtraMax, permitirIntercambio, limiteRetorno);
            if (d != null && (mejor == null || d.kmExtra() < mejor.kmExtra())) mejor = d;
        }
        return mejor;
    }

    /** true si la ruta puede recibir cambios: salió o está por salir (incluso si su conductor está comiendo), sin avería ni rescate. */
    public static boolean admiteDesvio(Ruta r) {
        if (r == null || r.getUnidadTransporte() == null || r.getUnidadTransporte().getTipo() == null) return false;
        if (r.getRescate() != null) return false;
        if (r.getEstado() != EstadoRuta.PLANIFICADA && r.getEstado() != EstadoRuta.EN_EJECUCION) return false;
        // EN_REFRIGERIO: la ruta ya está asignada pero la unidad sale recién al terminar de comer
        var estado = r.getUnidadTransporte().getEstadoOperativo();
        return estado == com.paqrap.logistics.flota.model.EstadoOperativo.EN_RUTA
                || estado == com.paqrap.logistics.flota.model.EstadoOperativo.EN_REFRIGERIO;
    }

    private static Desvio evaluar(Pedido pedido, Ruta ruta, RedVial red, LocalDateTime ahora, double kmExtraMax,
                                  boolean permitirIntercambio, Function<Ruta, LocalDateTime> limiteRetorno) {
        if (!admiteDesvio(ruta)) return null;
        List<ParadaRuta> pendientes = pendientes(ruta);
        if (pendientes.isEmpty()) return null;
        int capacidad = ruta.getUnidadTransporte().getTipo().getCapacidadMaxima();
        int carga = ruta.cargaPendiente();
        int minPos = enMovimiento(ruta, ahora) ? 1 : 0;
        List<Pedido> base = new ArrayList<>();
        for (ParadaRuta p : pendientes) base.add(p.getPedido());

        Desvio mejor = null;
        // 1) Inserción, si sobra capacidad
        if (carga + pedido.getCantidadUnidades() <= capacidad) {
            for (int k = minPos; k <= base.size(); k++) {
                List<Pedido> editada = new ArrayList<>(base);
                editada.add(k, pedido);
                Plan plan = simular(ruta, pendientes, base, editada, Math.min(k, base.size()), red, ahora, limiteRetorno);
                if (plan != null && plan.kmExtra() <= kmExtraMax
                        && (mejor == null || plan.kmExtra() < mejor.kmExtra())) {
                    mejor = new Desvio(ruta, pedido, null, k, plan.kmExtra(), costo(ruta, plan.kmExtra()));
                }
            }
        }
        if (mejor != null || !permitirIntercambio) return mejor;

        // 2) Intercambio: el pedido toma el lugar de otro con mucho más plazo
        for (int j = minPos; j < base.size(); j++) {
            Pedido cedido = base.get(j);
            if (cedido == null || cedido.getPlazoLimiteEntrega() == null) continue;
            if (cedido.getPlazoLimiteEntrega().isBefore(ahora.plusHours(HOLGURA_MIN_PARA_CEDER_H))) continue;
            if (cedido.getPlazoLimiteEntrega().isBefore(pedido.getPlazoLimiteEntrega().plusHours(VENTAJA_PLAZO_H))) continue;
            if (carga - cedido.getCantidadUnidades() + pedido.getCantidadUnidades() > capacidad) continue;
            List<Pedido> sinCedido = new ArrayList<>(base);
            sinCedido.remove(j);
            for (int k = minPos; k <= sinCedido.size(); k++) {
                List<Pedido> editada = new ArrayList<>(sinCedido);
                editada.add(k, pedido);
                Plan plan = simular(ruta, pendientes, base, editada, Math.min(k, j), red, ahora, limiteRetorno);
                if (plan != null && plan.kmExtra() <= kmExtraMax
                        && (mejor == null || plan.kmExtra() < mejor.kmExtra())) {
                    mejor = new Desvio(ruta, pedido, cedido, k, plan.kmExtra(), costo(ruta, plan.kmExtra()));
                }
            }
        }
        return mejor;
    }

    /**
     * Aplica el desvío a la ruta: el pedido entra en su posición, el cedido (si hay) sale de ella, y se
     * recalculan las horas de llegada, la distancia y el costo. No toca la base de datos: el llamador guarda
     * y elimina la parada devuelta en {@code paradaQuitada} si hubo intercambio.
     *
     * @return la parada que salió de la ruta (null si fue una inserción)
     */
    public static ParadaRuta aplicar(Desvio d, RedVial red, LocalDateTime ahora,
                                     Function<Ruta, LocalDateTime> limiteRetorno) {
        Ruta ruta = d.ruta();
        List<ParadaRuta> pendientes = pendientes(ruta);
        List<Pedido> base = new ArrayList<>();
        for (ParadaRuta p : pendientes) base.add(p.getPedido());
        List<Pedido> editada = new ArrayList<>(base);
        int j = Integer.MAX_VALUE;
        ParadaRuta quitada = null;
        if (d.cedido() != null) {
            for (int i = 0; i < base.size(); i++) if (base.get(i) == d.cedido()) j = i;
            quitada = pendientes.get(j);
            editada.remove(j);
        }
        editada.add(d.posicion(), d.pedido());
        Plan plan = simular(ruta, pendientes, base, editada, Math.min(d.posicion(), j), red, ahora, limiteRetorno);
        if (plan == null) throw new IllegalStateException("El desvío ya no es factible");

        // Reutiliza las paradas que siguen y crea la del pedido nuevo
        java.util.Map<Pedido, ParadaRuta> porPedido = new java.util.IdentityHashMap<>();
        for (ParadaRuta p : pendientes) if (p != quitada) porPedido.put(p.getPedido(), p);
        List<ParadaRuta> nuevas = new ArrayList<>();
        for (int i = 0; i < plan.paradas().size(); i++) {
            Pedido ped = plan.paradas().get(i);
            ParadaRuta p = porPedido.get(ped);
            if (p == null) p = ParadaRuta.builder().pedido(ped).ruta(ruta).build();
            if (i >= plan.primeraCambiada()) p.setHoraEstimadaLlegada(plan.llegadas().get(i));
            nuevas.add(p);
        }
        List<ParadaRuta> todas = new ArrayList<>();
        for (ParadaRuta p : ruta.getParadas()) if (p.isEntregada()) todas.add(p);
        todas.addAll(nuevas);
        for (int i = 0; i < todas.size(); i++) todas.get(i).setOrden(i + 1);
        ruta.getParadas().clear();
        ruta.getParadas().addAll(todas);

        ruta.setDistanciaTotalKm(Math.max(0, Math.round((ruta.getDistanciaTotalKm() + plan.kmExtra()) * 100.0) / 100.0));
        ruta.calcularCosto(ruta.getUnidadTransporte().getTipo().getCostoPorKm());
        ruta.calcularTiempoEstimado();
        return quitada;
    }

    /** Paradas aún no entregadas, en orden. */
    private static List<ParadaRuta> pendientes(Ruta ruta) {
        List<ParadaRuta> r = new ArrayList<>();
        if (ruta.getParadas() != null) {
            for (ParadaRuta p : ruta.getParadas()) if (!p.isEntregada() && p.getPedido() != null) r.add(p);
        }
        return r;
    }

    /** Instante desde el que la unidad sale hacia la primera parada pendiente (fin del servicio anterior o salida del almacén). */
    private static LocalDateTime inicioTramo(Ruta ruta) {
        LocalDateTime t = ruta.inicioEntregas();
        for (ParadaRuta p : ruta.getParadas()) {
            if (p.isEntregada() && p.getHoraEstimadaLlegada() != null) {
                LocalDateTime fin = p.getHoraEstimadaLlegada().plusMinutes(p.getTiempoServicioMin());
                if (t == null || fin.isAfter(t)) t = fin;
            }
        }
        return t;
    }

    /** Punto desde el que sale hacia la primera parada pendiente. */
    private static Ubicacion puntoInicio(Ruta ruta) {
        Ubicacion u = ruta.origenEntregas();
        for (ParadaRuta p : ruta.getParadas()) {
            if (p.isEntregada() && p.getPedido() != null && p.getPedido().getDestino() != null) u = p.getPedido().getDestino();
        }
        return u;
    }

    /** true si la unidad ya viaja hacia su primera parada pendiente: no se le cambia ese destino. */
    private static boolean enMovimiento(Ruta ruta, LocalDateTime ahora) {
        LocalDateTime inicio = inicioTramo(ruta);
        return inicio == null || !ahora.isBefore(inicio);
    }

    private static double costo(Ruta ruta, double km) {
        return Math.round(km * ruta.getUnidadTransporte().getTipo().getCostoPorKm() * 100.0) / 100.0;
    }

    /**
     * Recorrido pendiente de la ruta tal como quedaría con {@code editada}: las paradas antes de
     * {@code primeraCambiada} conservan su hora; desde ahí se recalcula cada llegada. null si alguna parada
     * pasaría de su plazo, el camino está bloqueado, o la unidad no volvería a tiempo a comer.
     */
    private static Plan simular(Ruta ruta, List<ParadaRuta> pendientes, List<Pedido> base, List<Pedido> editada,
                                int primeraCambiada, RedVial red, LocalDateTime ahora,
                                Function<Ruta, LocalDateTime> limiteRetorno) {
        double velocidad = ruta.getUnidadTransporte().getTipo().getVelocidadPromedioKmH() > 0
                ? ruta.getUnidadTransporte().getTipo().getVelocidadPromedioKmH() : 40.0;
        Ubicacion pos = puntoInicio(ruta);
        LocalDateTime t = inicioTramo(ruta);
        if (pos == null || t == null) return null;
        LocalDateTime inicioTramo = t;

        List<LocalDateTime> llegadas = new ArrayList<>();
        int c = Math.min(primeraCambiada, editada.size());
        // Tramo común: hora guardada de cada parada que no cambia
        java.util.Map<Pedido, ParadaRuta> guardadas = new java.util.IdentityHashMap<>();
        for (ParadaRuta p : pendientes) guardadas.put(p.getPedido(), p);
        for (int i = 0; i < c; i++) {
            ParadaRuta p = guardadas.get(editada.get(i));
            if (p == null || p.getHoraEstimadaLlegada() == null) return null;
            llegadas.add(p.getHoraEstimadaLlegada());
            pos = editada.get(i).getDestino();
            t = p.getHoraEstimadaLlegada().plusMinutes(SERVICIO_MIN);
        }
        for (int i = c; i < editada.size(); i++) {
            Pedido ped = editada.get(i);
            double d = red.distanciaMinima(pos, ped.getDestino(), t);
            if (d >= Double.MAX_VALUE) return null;
            LocalDateTime llegada = t.plusMinutes((long) Math.ceil(d / velocidad * 60.0));
            if (ped.getPlazoLimiteEntrega() != null && llegada.isAfter(ped.getPlazoLimiteEntrega())) return null;
            llegadas.add(llegada);
            pos = ped.getDestino();
            t = llegada.plusMinutes(SERVICIO_MIN);
        }

        // Regreso al almacén (el conductor debe poder comer)
        Ubicacion almacen = ruta.getAlmacenOrigen() != null ? ruta.getAlmacenOrigen().getUbicacion() : null;
        double kmNuevo = kmRecorrido(ruta, editada, red, inicioTramo, velocidad, almacen);
        double kmBase = kmRecorrido(ruta, base, red, inicioTramo, velocidad, almacen);
        if (kmNuevo >= Double.MAX_VALUE || kmBase >= Double.MAX_VALUE) return null;
        LocalDateTime limite = limiteRetorno != null ? limiteRetorno.apply(ruta) : null;
        if (limite != null && almacen != null) {
            double dRet = red.distanciaMinima(pos, almacen, t);
            if (dRet >= Double.MAX_VALUE) return null;
            LocalDateTime vuelta = t.plusMinutes((long) Math.ceil(dRet / velocidad * 60.0) + MARGEN_RETORNO_MIN);
            if (vuelta.isAfter(limite)) return null;
        }
        return new Plan(editada, llegadas, c, Math.round((kmNuevo - kmBase) * 100.0) / 100.0);
    }

    /** Km del recorrido pendiente (tramos entre paradas más el regreso al almacén). */
    private static double kmRecorrido(Ruta ruta, List<Pedido> paradas, RedVial red, LocalDateTime t0,
                                      double velocidad, Ubicacion almacen) {
        Ubicacion pos = puntoInicio(ruta);
        double km = 0;
        for (Pedido p : paradas) {
            double d = red.distanciaMinima(pos, p.getDestino(), t0);
            if (d >= Double.MAX_VALUE) return Double.MAX_VALUE;
            km += d;
            pos = p.getDestino();
        }
        if (almacen != null) {
            double d = red.distanciaMinima(pos, almacen, t0);
            if (d >= Double.MAX_VALUE) return Double.MAX_VALUE;
            km += d;
        }
        return km;
    }
}
