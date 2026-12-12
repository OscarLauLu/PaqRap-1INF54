package com.paqrap.logistics.planificacion.model;

import com.paqrap.logistics.almacen.model.Almacen;
import com.paqrap.logistics.almacen.model.AlmacenIntermedio;
import com.paqrap.logistics.flota.model.Averia;
import com.paqrap.logistics.flota.model.EstadoOperativo;
import com.paqrap.logistics.flota.model.UnidadTransporte;
import com.paqrap.logistics.pedidos.model.EstadoPedido;
import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.pedidos.model.TipoEntrega;
import com.paqrap.logistics.redvial.model.Ubicacion;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;

/**
 * Rescate de la carga de una unidad averiada mediante un trasvase (diagrama de clases: Trasvase,
 * 30 min en el punto de la avería). Decisión del equipo: el ACO solo arma rutas que salen de un
 * almacén, así que el rescate se arma con esta regla simple, aparte del ACO:
 * <ol>
 *   <li>Candidatas prioritarias: unidades libres (DISPONIBLE) o que regresan al almacén sin carga pendiente.</li>
 *   <li>Respaldo con espacio libre: si ninguna unidad libre/vacía puede rescatar, una unidad EN_RUTA que
 *       todavía no está llena y tiene espacio suficiente para al menos un pedido de la averiada se desvía
 *       directamente a trasvasarlo sin soltar su propia carga (siempre que sus entregas propias sigan en plazo).</li>
 *   <li>Respaldo por alta holgura (solo si todos los demás vehículos están llenos): si nadie libre ni con
 *       espacio libre pudo rescatar y la averiada lleva pedidos urgentes (&lt; 36 h de holgura), una unidad
 *       EN_RUTA llena cuyos pedidos pendientes tengan alta holgura (&ge; 36 h) deja primero su carga en el
 *       almacén más cercano (los pedidos vuelven a planificarse) y luego acude al rescate.</li>
 *   <li>Deben llegar y terminar el trasvase antes de que la averiada deje el lugar (tipo 2 y 3: a las
 *       4 h) o se reincorpore (tipo 1: a las 2 h).</li>
 *   <li>Tipo 1 solo se rescata si esperar las 2 h haría llegar tarde algún pedido.</li>
 *   <li>Gana la que llega primero; se lleva los pedidos que le caben, por orden de plazo. Lo que no cabe
 *       se queda en la averiada (tipo 2 y 3: viaja con ella al central y vuelve a planificarse).</li>
 *   <li>Desde el punto de la avería entrega yendo siempre a la parada más cercana.</li>
 * </ol>
 */
public final class PlanificadorTrasvase {

    /** Holgura mínima restante (h) para considerar seguro devolver un pedido REGULAR_36H al almacén. */
    public static final long HOLGURA_MIN_DESCARGA_HORAS = 12;
    /** Umbral de holgura restante (h) por debajo del cual un pedido está en riesgo (ÁMBAR o ROJO). */
    public static final long HOLGURA_EN_RIESGO_HORAS = 12;
    /** Umbral de holgura restante (h) para pedidos sin TipoEntrega explícito (pruebas). */
    public static final long HOLGURA_ALTA_HORAS = 24;

    private PlanificadorTrasvase() {
    }

    /** Sobrecarga conveniente sin captura de paradas liberadas ni división parcial (pruebas heredadas). */
    public static Ruta planificar(Averia a, Ruta rutaAveriada, Collection<UnidadTransporte> flota,
                                  Map<String, Ruta> enCurso, LocalDateTime instante,
                                  Collection<? extends Almacen> almacenes, String codigoRuta) {
        return planificar(a, rutaAveriada, flota, enCurso, instante, almacenes, codigoRuta, null, null);
    }

    /** Sobrecarga sin división parcial (compatibilidad con llamadas de 8 argumentos). */
    public static Ruta planificar(Averia a, Ruta rutaAveriada, Collection<UnidadTransporte> flota,
                                  Map<String, Ruta> enCurso, LocalDateTime instante,
                                  Collection<? extends Almacen> almacenes, String codigoRuta,
                                  List<ParadaRuta> paradasLiberadas) {
        return planificar(a, rutaAveriada, flota, enCurso, instante, almacenes, codigoRuta, paradasLiberadas, null);
    }

    /**
     * Arma la ruta de rescate para la avería, o devuelve null si hoy no hace falta o no hay quién llegue a
     * tiempo. Si la arma, mueve las paradas rescatadas desde la ruta averiada a la nueva ruta. Si recurre a
     * una unidad con carga de alta holgura (REGULAR_36H / &ge; 24 h), agrega sus paradas liberadas a
     * {@code paradasLiberadas}. Si ninguna unidad puede llevar un pedido entero y se pasa {@code dividirPedido},
     * separa una parte del pedido más urgente del tamaño que quepa en una moto/bicicleta.
     *
     * @param rutaAveriada     ruta en curso de la unidad averiada
     * @param enCurso          ruta en curso de cada unidad (para saber quién está regresando o con alta holgura)
     * @param codigoRuta       código para la nueva ruta
     * @param paradasLiberadas lista opcional donde se registran las paradas devueltas al almacén (para borrar en BD)
     * @param dividirPedido    función opcional {@code (pedidoOriginal, cantidad) -> pedidoPartePersistido} para rescate parcial
     */
    public static Ruta planificar(Averia a, Ruta rutaAveriada, Collection<UnidadTransporte> flota,
                                  Map<String, Ruta> enCurso, LocalDateTime instante,
                                  Collection<? extends Almacen> almacenes, String codigoRuta,
                                  List<ParadaRuta> paradasLiberadas,
                                  BiFunction<Pedido, Integer, Pedido> dividirPedido) {
        if (a == null || a.isResuelta() || a.getUnidad() == null || rutaAveriada == null || instante == null) return null;
        UnidadTransporte averiada = a.getUnidad();
        Ubicacion punto = a.getUbicacionFalla() != null ? a.getUbicacionFalla() : averiada.getUbicacionActual();
        if (punto == null) return null;

        List<ParadaRuta> pendientes = new ArrayList<>(rutaAveriada.getParadas().stream()
                .filter(p -> !p.isEntregada() && p.getPedido() != null)
                .sorted(Comparator.comparing(p -> p.getPedido().getPlazoLimiteEntrega(),
                        Comparator.nullsLast(Comparator.naturalOrder())))
                .toList());
        if (pendientes.isEmpty()) return null;

        LocalDateTime limite = a.seTrasladaAlCentral()
                ? a.getFechaHoraEvento().plusHours(a.horasEnElLugar())
                : a.getHoraReincorporacion();
        if (limite == null || !limite.isAfter(instante)) return null;
        if (!a.seTrasladaAlCentral() && !esperarHariaLlegarTarde(pendientes, a)) return null;

        // 1. Candidatas directas: DISPONIBLE o EN_RUTA regresando sin carga pendiente
        record Candidata(UnidadTransporte u, Ruta rutaAnterior, Almacen almacenDescarga,
                         LocalDateTime llegadaDescarga, int cargaDescargada,
                         LocalDateTime llegada, LocalDateTime fin, int km) {}
        List<Candidata> candidatas = new ArrayList<>();
        for (UnidadTransporte u : flota) {
            if (u == averiada || u.isDadaDeBaja() || u.getTipo() == null || u.getUbicacionActual() == null) continue;
            Ruta regreso = null;
            if (u.getEstadoOperativo() == EstadoOperativo.EN_RUTA) {
                regreso = enCurso.get(u.getCodigo());
                if (regreso == null || regreso.getRescate() != null || regreso.cargaPendiente() > 0) continue;
            } else if (u.getEstadoOperativo() != EstadoOperativo.DISPONIBLE) {
                continue;
            }
            int km = distancia(u.getUbicacionActual(), punto);
            LocalDateTime llegada = instante.plusSeconds(segundos(km, u));
            LocalDateTime fin = llegada.plusMinutes(TramoRescate.DURACION_TRASVASE_MIN);
            if (fin.isAfter(limite)) continue;
            candidatas.add(new Candidata(u, regreso, null, null, 0, llegada, fin, km));
        }
        candidatas.sort(Comparator.comparing(Candidata::llegada)
                .thenComparing(c -> -c.u().getTipo().getCapacidadMaxima())
                .thenComparing(c -> c.u().getCodigo()));

        for (Candidata c : candidatas) {
            List<ParadaRuta> rescatadas = seleccionarParadas(pendientes, c.u().getTipo().getCapacidadMaxima());
            if (rescatadas.isEmpty()) continue;   // no le cabe ni un pedido: se prueba la siguiente
            int carga = rescatadas.stream().mapToInt(p -> p.getPedido().getCantidadUnidades()).sum();
            return armarRuta(a, averiada, rutaAveriada, c.u(), c.rutaAnterior(), null, null, 0, 0,
                    List.of(), punto, instante, c.llegada(), c.fin(), c.km(), rescatadas, carga, almacenes, codigoRuta);
        }
        if (dividirPedido != null) {
            for (Candidata c : candidatas) {
                int cap = c.u().getTipo().getCapacidadMaxima();
                ParadaRuta parcial = crearParadaParcialSiCumple(pendientes, cap, punto, c.fin(), c.u(), dividirPedido);
                if (parcial == null) continue;
                int carga = parcial.getPedido().getCantidadUnidades();
                return armarRuta(a, averiada, rutaAveriada, c.u(), c.rutaAnterior(), null, null, 0, 0,
                        List.of(), punto, instante, c.llegada(), c.fin(), c.km(), List.of(parcial), carga, almacenes, codigoRuta);
            }
        }

        // 2. Respaldo con espacio libre: unidades EN_RUTA que NO están llenas y pueden llevar al menos un pedido
        //    de la averiada en su espacio restante sin soltar su propia carga (ni atrasar sus propias entregas).
        List<Candidata> conEspacio = new ArrayList<>();
        for (UnidadTransporte u : flota) {
            if (u == averiada || u.isDadaDeBaja() || u.getTipo() == null || u.getUbicacionActual() == null) continue;
            if (u.getEstadoOperativo() != EstadoOperativo.EN_RUTA) continue;
            Ruta rutaActual = enCurso.get(u.getCodigo());
            if (rutaActual == null || rutaActual.getRescate() != null) continue;
            int cargaActual = rutaActual.cargaPendiente();
            int espacioLibre = u.getTipo().getCapacidadMaxima() - cargaActual;
            if (cargaActual <= 0 || espacioLibre <= 0) continue;

            int km = distancia(u.getUbicacionActual(), punto);
            LocalDateTime llegada = instante.plusSeconds(segundos(km, u));
            LocalDateTime fin = llegada.plusMinutes(TramoRescate.DURACION_TRASVASE_MIN);
            if (fin.isAfter(limite)) continue;
            conEspacio.add(new Candidata(u, rutaActual, null, null, cargaActual, llegada, fin, km));
        }
        conEspacio.sort(Comparator.comparing(Candidata::llegada)
                .thenComparing(c -> -(c.u().getTipo().getCapacidadMaxima() - c.cargaDescargada()))
                .thenComparing(c -> c.u().getCodigo()));

        for (Candidata c : conEspacio) {
            int espacioLibre = c.u().getTipo().getCapacidadMaxima() - c.cargaDescargada();
            List<ParadaRuta> rescatadas = seleccionarParadas(pendientes, espacioLibre);
            if (rescatadas.isEmpty()) continue;
            List<ParadaRuta> propias = c.rutaAnterior().getParadas().stream()
                    .filter(p -> !p.isEntregada() && p.getPedido() != null)
                    .toList();
            if (!propiasCumplenPlazo(propias, rescatadas, punto, c.fin(), c.u())) continue;
            int cargaRescatada = rescatadas.stream().mapToInt(p -> p.getPedido().getCantidadUnidades()).sum();
            return armarRuta(a, averiada, rutaAveriada, c.u(), c.rutaAnterior(), null, null, 0, c.cargaDescargada(),
                    propias, punto, instante, c.llegada(), c.fin(), c.km(), rescatadas, cargaRescatada, almacenes, codigoRuta);
        }
        if (dividirPedido != null) {
            for (Candidata c : conEspacio) {
                int espacioLibre = c.u().getTipo().getCapacidadMaxima() - c.cargaDescargada();
                if (!puedeEntregarParcialEnPlazo(pendientes, espacioLibre, punto, c.fin(), c.u())) continue;
                List<ParadaRuta> propias = c.rutaAnterior().getParadas().stream()
                        .filter(p -> !p.isEntregada() && p.getPedido() != null)
                        .toList();
                // Simular con la parada original (mismo destino) antes de dividir el pedido
                if (!propiasCumplenPlazo(propias, List.of(pendientes.get(0)), punto, c.fin(), c.u())) continue;
                ParadaRuta parcial = crearParadaParcialSiCumple(pendientes, espacioLibre, punto, c.fin(), c.u(), dividirPedido);
                if (parcial == null) continue;
                int cargaRescatada = parcial.getPedido().getCantidadUnidades();
                return armarRuta(a, averiada, rutaAveriada, c.u(), c.rutaAnterior(), null, null, 0, c.cargaDescargada(),
                        propias, punto, instante, c.llegada(), c.fin(), c.km(), List.of(parcial), cargaRescatada, almacenes, codigoRuta);
            }
        }

        // 3. Respaldo por alta holgura (REGULAR_36H / >= 24 h): solo se llega aquí si ningún vehículo libre/vacío
        //    (paso 1) ni ningún vehículo en ruta con espacio libre suficiente (paso 2) pudo rescatar la avería.
        boolean averiadaTieneUrgentes = pendientes.stream().anyMatch(p -> esUrgente(p.getPedido(), instante));
        if (!averiadaTieneUrgentes || almacenes == null || almacenes.isEmpty()) return null;

        List<Candidata> conDescarga = new ArrayList<>();
        for (UnidadTransporte u : flota) {
            if (u == averiada || u.isDadaDeBaja() || u.getTipo() == null || u.getUbicacionActual() == null) continue;
            if (u.getEstadoOperativo() != EstadoOperativo.EN_RUTA) continue;
            Ruta rutaActual = enCurso.get(u.getCodigo());
            if (rutaActual == null || rutaActual.getRescate() != null) continue;
            int cargaActual = rutaActual.cargaPendiente();
            if (cargaActual <= 0 || !todosConAltaHolgura(rutaActual, instante)) continue;

            Almacen alm = almacenParaDescarga(u.getUbicacionActual(), cargaActual, almacenes);
            if (alm == null || alm.getUbicacion() == null) continue;
            int kmADescarga = distancia(u.getUbicacionActual(), alm.getUbicacion());
            LocalDateTime llegadaDesc = instante.plusSeconds(segundos(kmADescarga, u));
            int kmARescate = distancia(alm.getUbicacion(), punto);
            LocalDateTime llegada = llegadaDesc.plusSeconds(segundos(kmARescate, u));
            LocalDateTime fin = llegada.plusMinutes(TramoRescate.DURACION_TRASVASE_MIN);
            if (fin.isAfter(limite)) continue;
            conDescarga.add(new Candidata(u, rutaActual, alm, llegadaDesc, cargaActual, llegada, fin, kmADescarga + kmARescate));
        }
        conDescarga.sort(Comparator.comparing(Candidata::llegada)
                .thenComparing(c -> -c.u().getTipo().getCapacidadMaxima())
                .thenComparing(c -> c.u().getCodigo()));

        for (Candidata c : conDescarga) {
            List<ParadaRuta> rescatadas = seleccionarParadas(pendientes, c.u().getTipo().getCapacidadMaxima());
            if (rescatadas.isEmpty()) continue;
            int carga = rescatadas.stream().mapToInt(p -> p.getPedido().getCantidadUnidades()).sum();
            liberarPedidosDeAltaHolgura(c.rutaAnterior(), paradasLiberadas);
            if (c.almacenDescarga() instanceof AlmacenIntermedio inter && inter.getStockActual() != null) {
                inter.setStockActual(Math.min(inter.getCapacidadMaxima(), inter.getStockActual() + c.cargaDescargada()));
            }
            return armarRuta(a, averiada, rutaAveriada, c.u(), c.rutaAnterior(), c.almacenDescarga(),
                    c.llegadaDescarga(), c.cargaDescargada(), 0, List.of(), punto, instante, c.llegada(), c.fin(),
                    c.km(), rescatadas, carga, almacenes, codigoRuta);
        }
        if (dividirPedido != null) {
            for (Candidata c : conDescarga) {
                int cap = c.u().getTipo().getCapacidadMaxima();
                ParadaRuta parcial = crearParadaParcialSiCumple(pendientes, cap, punto, c.fin(), c.u(), dividirPedido);
                if (parcial == null) continue;
                int carga = parcial.getPedido().getCantidadUnidades();
                liberarPedidosDeAltaHolgura(c.rutaAnterior(), paradasLiberadas);
                if (c.almacenDescarga() instanceof AlmacenIntermedio inter && inter.getStockActual() != null) {
                    inter.setStockActual(Math.min(inter.getCapacidadMaxima(), inter.getStockActual() + c.cargaDescargada()));
                }
                return armarRuta(a, averiada, rutaAveriada, c.u(), c.rutaAnterior(), c.almacenDescarga(),
                        c.llegadaDescarga(), c.cargaDescargada(), 0, List.of(), punto, instante, c.llegada(), c.fin(),
                        c.km(), List.of(parcial), carga, almacenes, codigoRuta);
            }
        }

        // 4. Último recurso: si hay pedidos en riesgo (< 12 h, ÁMBAR o ROJO) y no hay nadie libre, con espacio
        //    ni con carga de alta holgura que pueda socorrerlos, se llama a una unidad EN_REFRIGERIO.
        List<ParadaRuta> enRiesgo = pendientes.stream()
                .filter(p -> esEnRiesgo(p.getPedido(), instante))
                .toList();
        if (enRiesgo.isEmpty()) return null;

        List<Candidata> enRefrigerio = new ArrayList<>();
        for (UnidadTransporte u : flota) {
            if (u == averiada || u.isDadaDeBaja() || u.getTipo() == null || u.getUbicacionActual() == null) continue;
            if (u.getEstadoOperativo() != EstadoOperativo.EN_REFRIGERIO) continue;
            int km = distancia(u.getUbicacionActual(), punto);
            LocalDateTime llegada = instante.plusSeconds(segundos(km, u));
            LocalDateTime fin = llegada.plusMinutes(TramoRescate.DURACION_TRASVASE_MIN);
            if (fin.isAfter(limite)) continue;
            enRefrigerio.add(new Candidata(u, null, null, null, 0, llegada, fin, km));
        }
        enRefrigerio.sort(Comparator.comparing(Candidata::llegada)
                .thenComparing(c -> -c.u().getTipo().getCapacidadMaxima())
                .thenComparing(c -> c.u().getCodigo()));

        for (Candidata c : enRefrigerio) {
            List<ParadaRuta> rescatadas = seleccionarParadas(enRiesgo, c.u().getTipo().getCapacidadMaxima());
            if (rescatadas.isEmpty()) continue;
            int carga = rescatadas.stream().mapToInt(p -> p.getPedido().getCantidadUnidades()).sum();
            return armarRuta(a, averiada, rutaAveriada, c.u(), null, null, null, 0, 0,
                    List.of(), punto, instante, c.llegada(), c.fin(), c.km(), rescatadas, carga, almacenes, codigoRuta);
        }
        if (dividirPedido != null) {
            for (Candidata c : enRefrigerio) {
                int cap = c.u().getTipo().getCapacidadMaxima();
                ParadaRuta parcial = crearParadaParcialSiCumple(enRiesgo, cap, punto, c.fin(), c.u(), dividirPedido);
                if (parcial == null) continue;
                int carga = parcial.getPedido().getCantidadUnidades();
                return armarRuta(a, averiada, rutaAveriada, c.u(), null, null, null, 0, 0,
                        List.of(), punto, instante, c.llegada(), c.fin(), c.km(), List.of(parcial), carga, almacenes, codigoRuta);
            }
        }
        return null;
    }

    /** true si el pedido está en riesgo (holgura restante < 12 h: semáforo ÁMBAR o ROJO). */
    private static boolean esEnRiesgo(Pedido p, LocalDateTime instante) {
        return p != null && p.getPlazoLimiteEntrega() != null
                && p.getPlazoLimiteEntrega().isBefore(instante.plusHours(HOLGURA_EN_RIESGO_HORAS));
    }

    /** Verifica si la unidad puede llevar parte del pedido más urgente y entregarla dentro de su plazo. */
    private static boolean puedeEntregarParcialEnPlazo(List<ParadaRuta> pendientes, int cap,
                                                       Ubicacion desde, LocalDateTime finTrasvase, UnidadTransporte u) {
        if (cap <= 0 || pendientes.isEmpty()) return false;
        Pedido orig = pendientes.get(0).getPedido();
        if (orig == null || orig.getCantidadUnidades() <= cap || orig.getDestino() == null) return false;
        int tramo = distancia(desde, orig.getDestino());
        LocalDateTime llegadaEntrega = finTrasvase.plusSeconds(segundos(tramo, u));
        return orig.getPlazoLimiteEntrega() == null || !llegadaEntrega.isAfter(orig.getPlazoLimiteEntrega());
    }

    /**
     * Si el pedido más urgente de la unidad averiada supera {@code cap}, divide una parte de tamaño {@code cap}
     * usando {@code dividirPedido} (siempre que la unidad llegue a entregarlo antes de su plazo).
     */
    private static ParadaRuta crearParadaParcialSiCumple(List<ParadaRuta> pendientes, int cap,
                                                         Ubicacion desde, LocalDateTime finTrasvase,
                                                         UnidadTransporte u,
                                                         BiFunction<Pedido, Integer, Pedido> dividirPedido) {
        if (!puedeEntregarParcialEnPlazo(pendientes, cap, desde, finTrasvase, u)) return null;
        ParadaRuta origParada = pendientes.get(0);
        Pedido parte = dividirPedido.apply(origParada.getPedido(), cap);
        if (parte == null) return null;
        return ParadaRuta.builder()
                .pedido(parte)
                .tiempoServicioMin(origParada.getTiempoServicioMin())
                .entregada(false)
                .build();
    }

    /** Verifica que, tras desviarse y trasvasar, todas las paradas propias sigan llegando dentro de su plazo. */
    private static boolean propiasCumplenPlazo(List<ParadaRuta> propias, List<ParadaRuta> rescatadas,
                                               Ubicacion desde, LocalDateTime salida, UnidadTransporte u) {
        List<ParadaRuta> porVisitar = new ArrayList<>(propias.size() + rescatadas.size());
        porVisitar.addAll(propias);
        porVisitar.addAll(rescatadas);
        Ubicacion actual = desde;
        LocalDateTime t = salida;
        while (!porVisitar.isEmpty()) {
            final Ubicacion pos = actual;
            ParadaRuta sig = porVisitar.stream()
                    .min(Comparator.comparingInt((ParadaRuta p) -> distancia(pos, p.getPedido().getDestino()))
                            .thenComparing(p -> p.getPedido().getCodigo()))
                    .orElseThrow();
            porVisitar.remove(sig);
            int tramo = distancia(actual, sig.getPedido().getDestino());
            t = t.plusSeconds(segundos(tramo, u));
            if (propias.contains(sig) && sig.getPedido().getPlazoLimiteEntrega() != null
                    && t.isAfter(sig.getPedido().getPlazoLimiteEntrega())) {
                return false;
            }
            t = t.plusMinutes(sig.getTiempoServicioMin());
            actual = sig.getPedido().getDestino();
        }
        return true;
    }

    private static List<ParadaRuta> seleccionarParadas(List<ParadaRuta> pendientes, int capacidadMaxima) {
        List<ParadaRuta> rescatadas = new ArrayList<>();
        int carga = 0;
        for (ParadaRuta p : pendientes) {
            int q = p.getPedido().getCantidadUnidades();
            if (carga + q <= capacidadMaxima) {
                rescatadas.add(p);
                carga += q;
            }
        }
        return rescatadas;
    }

    /**
     * true si el pedido es de alta holgura: entrega regular (36 h) con al menos 12 h restantes,
     * o cualquier pedido con al menos 24 h de holgura restante.
     */
    private static boolean esAltaHolgura(Pedido p, LocalDateTime instante) {
        if (p == null || p.getPlazoLimiteEntrega() == null) return false;
        if (p.getPlazoLimiteEntrega().isBefore(instante.plusHours(HOLGURA_MIN_DESCARGA_HORAS))) return false;
        if (p.getTipoEntrega() == TipoEntrega.REGULAR_36H) return true;
        return !p.getPlazoLimiteEntrega().isBefore(instante.plusHours(HOLGURA_ALTA_HORAS));
    }

    /** true si el pedido de la unidad averiada es priorizado (< 36 h) o tiene menos de 24 h de holgura. */
    private static boolean esUrgente(Pedido p, LocalDateTime instante) {
        if (p == null || p.getPlazoLimiteEntrega() == null) return false;
        if (p.getTipoEntrega() != null && p.getTipoEntrega().esPriorizada()) return true;
        return p.getPlazoLimiteEntrega().isBefore(instante.plusHours(HOLGURA_ALTA_HORAS));
    }

    /** true si todas las paradas pendientes de la ruta son de alta holgura. */
    private static boolean todosConAltaHolgura(Ruta ruta, LocalDateTime instante) {
        boolean hayPendientes = false;
        for (ParadaRuta p : ruta.getParadas()) {
            if (p.isEntregada()) continue;
            hayPendientes = true;
            if (!esAltaHolgura(p.getPedido(), instante)) return false;
        }
        return hayPendientes;
    }

    /**
     * Libera las paradas pendientes de la unidad de alta holgura que dejará su carga en un almacén
     * antes de acudir al rescate: sus pedidos vuelven a REGISTRADO para reasignarse.
     */
    private static void liberarPedidosDeAltaHolgura(Ruta ruta, List<ParadaRuta> paradasLiberadas) {
        Iterator<ParadaRuta> it = ruta.getParadas().iterator();
        while (it.hasNext()) {
            ParadaRuta p = it.next();
            if (p.isEntregada()) continue;
            if (p.getPedido() != null) {
                p.getPedido().setEstado(EstadoPedido.REGISTRADO);
                p.getPedido().setRutaAsignadaId(null);
                p.getPedido().setUnidadAsignadaId(null);
            }
            it.remove();
            p.setRuta(null);
            if (paradasLiberadas != null) paradasLiberadas.add(p);
        }
        ruta.setEstado(EstadoRuta.COMPLETADA);
    }

    /** Tipo 1: con la demora de 2 h, ¿algún pedido pendiente llegaría después de su plazo? */
    private static boolean esperarHariaLlegarTarde(List<ParadaRuta> pendientes, Averia a) {
        Duration demora = Duration.between(a.getFechaHoraEvento(), a.getHoraReincorporacion());
        return pendientes.stream().anyMatch(p -> p.getHoraEstimadaLlegada() != null
                && p.getPedido().getPlazoLimiteEntrega() != null
                && p.getHoraEstimadaLlegada().plus(demora).isAfter(p.getPedido().getPlazoLimiteEntrega()));
    }

    private static Ruta armarRuta(Averia a, UnidadTransporte averiada, Ruta rutaAveriada, UnidadTransporte rescata,
                                  Ruta rutaAnterior, Almacen almacenDescarga, LocalDateTime llegadaDescarga,
                                  int cargaDescargada, int cargaPropiaPrevia, List<ParadaRuta> paradasPropias,
                                  Ubicacion punto, LocalDateTime salida, LocalDateTime llegada,
                                  LocalDateTime fin, int kmIda, List<ParadaRuta> rescatadas, int carga,
                                  Collection<? extends Almacen> almacenes, String codigoRuta) {
        Ubicacion puntoDesc = almacenDescarga != null && almacenDescarga.getUbicacion() != null
                ? new Ubicacion(almacenDescarga.getUbicacion().getPosX(), almacenDescarga.getUbicacion().getPosY())
                : null;
        String nombreAlmacenDesc = almacenDescarga != null
                ? (almacenDescarga.getNombre() != null ? almacenDescarga.getNombre() : almacenDescarga.getCodigo())
                : null;
        Ruta ruta = Ruta.builder()
                .codigo(codigoRuta)
                .unidadTransporte(rescata)
                .almacenOrigen(almacenDescarga != null ? almacenDescarga : almacenMasCercano(rescata.getUbicacionActual(), almacenes))
                .fechaHoraGeneracion(salida)
                .estado(EstadoRuta.EN_EJECUCION)
                .rescate(TramoRescate.builder()
                        .codigoAveria(a.getCodigo())
                        .unidadAveriada(averiada.getCodigo())
                        .partida(new Ubicacion(rescata.getUbicacionActual().getPosX(), rescata.getUbicacionActual().getPosY()))
                        .puntoDescarga(puntoDesc)
                        .llegadaDescarga(llegadaDescarga)
                        .almacenDescarga(nombreAlmacenDesc)
                        .cantidadDescargada(cargaDescargada)
                        .cantidadPropiaPrevia(cargaPropiaPrevia)
                        .puntoTrasvase(new Ubicacion(punto.getPosX(), punto.getPosY()))
                        .salida(salida)
                        .llegada(llegada)
                        .fin(fin)
                        .cantidadProductos(carga)
                        .build())
                .build();

        // Entregas desde el punto de la avería: siempre a la parada pendiente más cercana
        List<ParadaRuta> porVisitar = new ArrayList<>(rescatadas.size() + paradasPropias.size());
        porVisitar.addAll(rescatadas);
        porVisitar.addAll(paradasPropias);
        Ubicacion actual = punto;
        LocalDateTime t = fin;
        int km = kmIda;
        int orden = 1;
        while (!porVisitar.isEmpty()) {
            final Ubicacion desde = actual;
            ParadaRuta siguiente = porVisitar.stream()
                    .min(Comparator.comparingInt((ParadaRuta p) -> distancia(desde, p.getPedido().getDestino()))
                            .thenComparing(p -> p.getPedido().getCodigo()))
                    .orElseThrow();
            porVisitar.remove(siguiente);
            int tramo = distancia(actual, siguiente.getPedido().getDestino());
            km += tramo;
            t = t.plusSeconds(segundos(tramo, rescata));
            if (paradasPropias.contains(siguiente) && rutaAnterior != null) {
                rutaAnterior.getParadas().remove(siguiente);
            } else {
                rutaAveriada.getParadas().remove(siguiente);
            }
            siguiente.setRuta(ruta);
            siguiente.setOrden(orden++);
            siguiente.setEntregada(false);
            siguiente.setHoraEstimadaLlegada(t);
            ruta.getParadas().add(siguiente);
            siguiente.getPedido().setEstado(EstadoPedido.PLANIFICADO);
            siguiente.getPedido().setUnidadAsignadaId(rescata.getCodigo());
            t = t.plusMinutes(siguiente.getTiempoServicioMin());
            actual = siguiente.getPedido().getDestino();
        }
        ruta.setDistanciaTotalKm(km);
        ruta.setCostoTotal(km * rescata.getTipo().getCostoPorKm());
        ruta.setTiempoEstimadoMin((int) Duration.between(salida, t).toMinutes());

        // La unidad que regresaba o dejó su carga de alta holgura se desvía: su ruta anterior termina aquí
        if (rutaAnterior != null) rutaAnterior.setEstado(EstadoRuta.COMPLETADA);
        rescata.setEstadoOperativo(EstadoOperativo.EN_RUTA);
        return ruta;
    }

    /** Almacén más cercano con espacio para recibir los paquetes dejados (el central siempre acepta). */
    private static Almacen almacenParaDescarga(Ubicacion desde, int carga, Collection<? extends Almacen> almacenes) {
        if (desde == null || almacenes == null) return null;
        Almacen conEspacio = almacenes.stream()
                .filter(x -> x.getUbicacion() != null && cabeEnAlmacen(x, carga))
                .min(Comparator.comparingInt((Almacen x) -> distancia(desde, x.getUbicacion()))
                        .thenComparing(Almacen::getCodigo))
                .orElse(null);
        return conEspacio != null ? conEspacio : almacenMasCercano(desde, almacenes);
    }

    private static boolean cabeEnAlmacen(Almacen a, int carga) {
        if (a instanceof AlmacenIntermedio inter && inter.getStockActual() != null) {
            return inter.getStockActual() + carga <= inter.getCapacidadMaxima();
        }
        return true;
    }

    private static Almacen almacenMasCercano(Ubicacion desde, Collection<? extends Almacen> almacenes) {
        return almacenes.stream()
                .filter(x -> x.getUbicacion() != null)
                .min(Comparator.comparingInt((Almacen x) -> distancia(desde, x.getUbicacion()))
                        .thenComparing(Almacen::getCodigo))
                .orElse(null);
    }

    static int distancia(Ubicacion a, Ubicacion b) {
        return Math.abs(a.getPosX() - b.getPosX()) + Math.abs(a.getPosY() - b.getPosY());
    }

    private static long segundos(int km, UnidadTransporte u) {
        double v = u.getTipo().getVelocidadPromedioKmH() > 0 ? u.getTipo().getVelocidadPromedioKmH() : 25.0;
        return Math.round(km / v * 3600);
    }
}
