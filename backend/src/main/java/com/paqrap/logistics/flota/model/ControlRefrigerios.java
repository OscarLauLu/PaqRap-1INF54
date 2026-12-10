package com.paqrap.logistics.flota.model;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;

/**
 * Refrigerio de los conductores, unidad por unidad (RF-44). Reglas acordadas con el profesor:
 * <ul>
 *   <li>Solo se come cuando la unidad está en el almacén y sin entregas pendientes; mientras reparte no hay pausa.</li>
 *   <li>Desde ese momento corren sus 60 min; mientras tanto la unidad está EN_REFRIGERIO y no sale.</li>
 *   <li>Debe caer dentro de la ventana del turno ({@link VentanaRefrigerio}), desde la hora del grupo de la unidad
 *   (escalonado: no come toda la flota a la vez); cada conductor (turno) come una vez.</li>
 * </ul>
 * El planificador consulta este control para no armar rutas que dejen a un conductor sin comer y para no
 * hacer salir a una unidad antes de que termine su refrigerio.
 */
public class ControlRefrigerios {

    /** Cambio de estado de una unidad, para avisarlo en pantalla. */
    public record Cambio(UnidadTransporte unidad, boolean inicio, LocalDateTime fin) {
    }

    /** Turnos (unidad|turno) en los que el conductor ya comió o está comiendo. */
    private final Set<String> comidas = ConcurrentHashMap.newKeySet();
    /** Fin del refrigerio en curso, por unidad. */
    private final Map<String, LocalDateTime> finPorUnidad = new ConcurrentHashMap<>();
    /**
     * Operación día a día: un pedido registrado sale de inmediato. El límite de refrigerio no retiene a una unidad
     * libre, aunque su viaje termine fuera de la ventana de su conductor, y no se encolan viajes a futuro.
     */
    private volatile boolean salidaInmediata;

    public boolean isSalidaInmediata() {
        return salidaInmediata;
    }

    public void setSalidaInmediata(boolean salidaInmediata) {
        this.salidaInmediata = salidaInmediata;
    }

    /** Máximo de unidades de un mismo tipo comiendo a la vez: una por grupo (28 autos → 6). */
    public static int maxComiendoALaVez(int unidadesDelTipo) {
        return Math.max(1, (unidadesDelTipo + VentanaRefrigerio.GRUPOS - 1) / VentanaRefrigerio.GRUPOS);
    }

    private static String tipoDe(UnidadTransporte u) {
        if (u.getTipo() != null && u.getTipo().getCodigo() != null) return u.getTipo().getCodigo();
        String c = u.getCodigo();
        return c.length() >= 2 ? c.substring(0, 2) : c;
    }

    public void limpiar() {
        comidas.clear();
        finPorUnidad.clear();
    }

    public boolean comioEnTurno(String unidad, LocalDateTime t) {
        return unidad != null && t != null && comidas.contains(unidad + "|" + VentanaRefrigerio.claveTurno(t));
    }

    /** Fin del refrigerio en curso de la unidad, o null si no está comiendo. */
    public LocalDateTime finRefrigerio(String unidad) {
        return unidad == null ? null : finPorUnidad.get(unidad);
    }

    /** Copia de los turnos ya cubiertos, para que el planificador simule refrigerios futuros sin tocar este control. */
    /** Unidades que están comiendo ahora y a qué hora terminan. */
    public Map<String, LocalDateTime> enCurso() {
        return Map.copyOf(finPorUnidad);
    }

    public Set<String> copiaComidas() {
        return new java.util.HashSet<>(comidas);
    }

    /**
     * Avanza los refrigerios al instante {@code ahora}: termina los que cumplieron 60 min y hace comer a las
     * unidades libres en el almacén que aún no comieron en su turno.
     *
     * @param proximaSalida para cada unidad, la hora de salida de su siguiente ruta pendiente (o null si no tiene)
     * @return las unidades que empezaron o terminaron su refrigerio en este paso
     */
    public List<Cambio> avanzar(Collection<UnidadTransporte> unidades, Function<String, LocalDateTime> proximaSalida,
                                LocalDateTime ahora) {
        return avanzar(unidades, proximaSalida, u -> true, ahora);
    }

    /**
     * Igual que {@link #avanzar(Collection, Function, LocalDateTime)}, pero solo hace comer a las unidades que
     * están en un almacén: nunca en la calle (p. ej. una avería tipo 1 reincorporada sin carga).
     */
    public List<Cambio> avanzar(Collection<UnidadTransporte> unidades, Function<String, LocalDateTime> proximaSalida,
                                java.util.function.Predicate<UnidadTransporte> enAlmacen, LocalDateTime ahora) {
        List<Cambio> cambios = new ArrayList<>();
        if (unidades == null || ahora == null) return cambios;
        // Tope por tipo: a lo más una quinta parte de los autos (o motos, o bicis) come a la vez. Así, si la
        // operación arranca a mitad de turno o varias unidades vuelven juntas, no se juntan dos grupos y la
        // mayoría sigue disponible; las que esperan comen cuando otra termina.
        Map<String, Integer> totalPorTipo = new java.util.HashMap<>();
        Map<String, Integer> comiendoPorTipo = new java.util.HashMap<>();
        for (UnidadTransporte u : unidades) {
            if (u == null || u.getCodigo() == null || u.isDadaDeBaja()) continue;
            totalPorTipo.merge(tipoDe(u), 1, Integer::sum);
            LocalDateTime fin = finPorUnidad.get(u.getCodigo());
            if (u.getEstadoOperativo() == EstadoOperativo.EN_REFRIGERIO && fin != null && ahora.isBefore(fin)) {
                comiendoPorTipo.merge(tipoDe(u), 1, Integer::sum);
            }
        }
        for (UnidadTransporte u : unidades) {
            if (u == null || u.getCodigo() == null) continue;
            String codigo = u.getCodigo();
            LocalDateTime fin = finPorUnidad.get(codigo);

            if (u.getEstadoOperativo() == EstadoOperativo.EN_REFRIGERIO) {
                if (fin == null || !ahora.isBefore(fin)) {
                    finPorUnidad.remove(codigo);
                    u.setEstadoOperativo(proximaSalida.apply(codigo) != null ? EstadoOperativo.EN_RUTA : EstadoOperativo.DISPONIBLE);
                    cambios.add(new Cambio(u, false, fin));
                }
                continue;
            }
            // Una avería o un cambio manual interrumpen el refrigerio
            if (fin != null) finPorUnidad.remove(codigo);

            if (u.getEstadoOperativo() != EstadoOperativo.DISPONIBLE || u.isDadaDeBaja() || !enAlmacen.test(u)) continue;
            if (comioEnTurno(codigo, ahora) || !VentanaRefrigerio.puedeIniciar(codigo, ahora)) continue;
            LocalDateTime finNuevo = ahora.plusMinutes(VentanaRefrigerio.DURACION_MIN);
            LocalDateTime salida = proximaSalida.apply(codigo);
            if (salida != null && salida.isBefore(finNuevo)) continue;   // sale antes: come a su regreso
            String tipo = tipoDe(u);
            int tope = maxComiendoALaVez(totalPorTipo.getOrDefault(tipo, 0));
            if (comiendoPorTipo.getOrDefault(tipo, 0) >= tope) continue;   // espera a que otro termine
            comiendoPorTipo.merge(tipo, 1, Integer::sum);

            comidas.add(codigo + "|" + VentanaRefrigerio.claveTurno(ahora));
            finPorUnidad.put(codigo, finNuevo);
            u.setEstadoOperativo(EstadoOperativo.EN_REFRIGERIO);
            cambios.add(new Cambio(u, true, finNuevo));
        }
        return cambios;
    }
}
