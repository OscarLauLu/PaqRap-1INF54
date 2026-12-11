package com.paqrap.logistics.planificacion.model;

import com.paqrap.logistics.almacen.model.Almacen;
import com.paqrap.logistics.almacen.model.AlmacenCentral;
import com.paqrap.logistics.almacen.repository.AlmacenRepository;
import com.paqrap.logistics.flota.model.Averia;
import com.paqrap.logistics.flota.model.ControlRefrigerios;
import com.paqrap.logistics.flota.model.EstadoOperativo;
import com.paqrap.logistics.flota.model.UnidadTransporte;
import com.paqrap.logistics.flota.repository.UnidadTransporteRepository;
import com.paqrap.logistics.flota.service.PlanMantenimientoService;
import com.paqrap.logistics.pedidos.model.EstadoPedido;
import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.pedidos.repository.PedidoRepository;
import com.paqrap.logistics.planificacion.algoritmo.AlgoritmoRuteo;
import com.paqrap.logistics.planificacion.repository.RutaRepository;
import com.paqrap.logistics.redvial.model.Bloqueo;
import com.paqrap.logistics.redvial.model.RedVial;
import com.paqrap.logistics.redvial.model.Ubicacion;
import lombok.Getter;
import lombok.Setter;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Componente central del Planificador de Rutas (RF-01 a RF-16, RF-55).
 * Coordina la optimización de rutas, selección de almacenes, ordenamiento por holgura
 * y replanificación reactiva por bloqueos y averías.
 */
@Slf4j
@Component
public class Planificador {

    @Getter
    @Setter
    private int intervaloCicloMin = 60;

    @Getter
    @Setter
    private AlgoritmoRuteo algoritmoRuteo;

    private final RedVial redVial;
    private final PedidoRepository pedidoRepository;
    private final UnidadTransporteRepository unidadRepository;
    private final AlmacenRepository almacenRepository;
    private final RutaRepository rutaRepository;

    /** Opcional (por setter) para no romper a quienes construyen el Planificador a mano. */
    private PlanMantenimientoService planMantenimiento;

    @Autowired(required = false)
    public void setPlanMantenimiento(PlanMantenimientoService planMantenimiento) {
        this.planMantenimiento = planMantenimiento;
    }

    /** Opcionales: para adjuntar los tramos de rescate y para eliminar paradas en un intercambio. */
    private com.paqrap.logistics.planificacion.service.RegistroRescates registroRescates;
    private jakarta.persistence.EntityManager em;
    /** Desvíos de unidades en ruta hechos en el último ciclo (el motor registra su costo y los avisa). */
    private volatile List<DesvioRutas.Desvio> ultimosDesvios = List.of();

    @Autowired(required = false)
    public void setRegistroRescates(com.paqrap.logistics.planificacion.service.RegistroRescates registroRescates) {
        this.registroRescates = registroRescates;
    }

    @jakarta.persistence.PersistenceContext
    public void setEntityManager(jakarta.persistence.EntityManager em) {
        this.em = em;
    }

    /** Desvíos de unidades en ruta del último ciclo de planificación. */
    public List<DesvioRutas.Desvio> getUltimosDesvios() {
        return ultimosDesvios;
    }

    public Planificador(@Qualifier("algoritmoACO") AlgoritmoRuteo algoritmoRuteo,
                        RedVial redVial,
                        PedidoRepository pedidoRepository,
                        UnidadTransporteRepository unidadRepository,
                        AlmacenRepository almacenRepository,
                        RutaRepository rutaRepository) {
        this.algoritmoRuteo = algoritmoRuteo;
        this.redVial = redVial;
        this.pedidoRepository = pedidoRepository;
        this.unidadRepository = unidadRepository;
        this.almacenRepository = almacenRepository;
        this.rutaRepository = rutaRepository;
    }

    /**
     * Ejecuta el ciclo de planificación de rutas en el instante simulado (RF-01 a RF-09).
     * 1. Consulta pedidos pendientes y los ordena por holgura (RF-04).
     * 2. Selecciona almacén origen conveniente por pedido (RF-02).
     * 3. Ejecuta el algoritmo de ruteo configurado (ACO o ALNS).
     * 4. Valida capacidades (RF-07) y plazos comprometidos (RF-08).
     * 5. Confirma y persiste las rutas factibles generadas.
     */
    public List<Ruta> ejecutarCicloPlanificacion(LocalDateTime instante) {
        return ejecutarCicloPlanificacion(instante, null);
    }

    /**
     * @param refrigerios refrigerio de cada conductor (RF-44); las unidades que están comiendo también se
     *                    planifican, pero salen recién al terminar (null = sin refrigerio)
     */
    public List<Ruta> ejecutarCicloPlanificacion(LocalDateTime instante, ControlRefrigerios refrigerios) {
        if (instante == null) {
            instante = LocalDateTime.now();
        }
        log.info("Iniciando ciclo de planificación de rutas al instante {} usando {}", instante, algoritmoRuteo.obtenerNombre());

        ultimosDesvios = List.of();
        List<Pedido> pedidosPendientes = pedidoRepository.findByEstado(EstadoPedido.REGISTRADO);
        if (pedidosPendientes.isEmpty()) {
            log.info("No existen pedidos pendientes de planificación.");
            return new ArrayList<>();
        }

        quitarParadasAnteriores(pedidosPendientes);

        // Ordenar pedidos de menor a mayor holgura (RF-04) según el instante simulado
        List<Pedido> pedidosOrdenados = ordenarPorHolgura(pedidosPendientes, instante);

        // Pedidos urgentes: antes de sacar una unidad nueva, se aprovecha una que ya va en ruta y pasa cerca
        List<DesvioRutas.Desvio> desvios = new ArrayList<>();
        pedidosOrdenados = desviarUrgentes(pedidosOrdenados, instante, refrigerios, desvios);

        // Obtener flota disponible
        List<UnidadTransporte> flotaDisponible = new ArrayList<>(unidadRepository.findByDadaDeBajaFalseAndEstadoOperativo(EstadoOperativo.DISPONIBLE));
        // En salida inmediata, quien está comiendo no recibe pedidos: los toma una unidad libre o él al terminar
        if (refrigerios != null && !refrigerios.isSalidaInmediata()) {
            // Quien está comiendo y ya tiene una ruta esperándolo no recibe otra: saldrían superpuestas
            Set<String> conRuta = rutaRepository.findAll().stream()
                    .filter(r -> r.getEstado() != EstadoRuta.COMPLETADA && r.getUnidadTransporte() != null)
                    .map(r -> r.getUnidadTransporte().getCodigo()).collect(Collectors.toSet());
            unidadRepository.findByDadaDeBajaFalseAndEstadoOperativo(EstadoOperativo.EN_REFRIGERIO).stream()
                    .filter(u -> !conRuta.contains(u.getCodigo())).forEach(flotaDisponible::add);
        }
        List<Ruta> rutasGeneradas = new ArrayList<>();
        if (flotaDisponible.isEmpty()) {
            log.warn("No hay unidades de transporte disponibles para planificar rutas.");
        } else if (!pedidosOrdenados.isEmpty()) {
            // Construir solución usando el algoritmo configurado, sin unidades en mantenimiento (FAQ 19)
            rutasGeneradas = construirSolucionRespetandoMantenimiento(pedidosOrdenados, flotaDisponible, instante, refrigerios);
        }

        List<Ruta> rutasConfirmadas = new ArrayList<>();
        Set<String> yaSalen = new HashSet<>();
        for (Ruta ruta : rutasGeneradas) {
            // Salida inmediata: un viaje por unidad. Lo que el algoritmo encadenó para más tarde sigue pendiente,
            // para repartirlo ya entre otras unidades libres o para la primera que regrese
            if (refrigerios != null && refrigerios.isSalidaInmediata() && ruta.getUnidadTransporte() != null
                    && !yaSalen.add(ruta.getUnidadTransporte().getCodigo())) {
                continue;
            }

            // Asignar almacén central por defecto o el más cercano
            Almacen origen = almacenDeSalida(ruta,
                    seleccionarAlmacenOrigen(ruta.getParadas().isEmpty() ? null : ruta.getParadas().get(0).getPedido()),
                    almacenRepository.findAll());
            ruta.setAlmacenOrigen(origen);

            // Validar capacidad (RF-07) y plazos (RF-08)
            if (!ruta.capacidadExcedida() && ruta.cumplePlazos()) {
                // Descontar stock del almacén
                int unidadesTotales = ruta.getParadas().stream()
                        .mapToInt(p -> p.getPedido() != null ? p.getPedido().getCantidadUnidades() : 0)
                        .sum();

                if (origen != null && origen.tieneStockSuficiente(unidadesTotales)) {
                    origen.descontarStock(unidadesTotales, ruta.getCodigo());
                }

                // Actualizar estado de los pedidos a PLANIFICADO
                for (ParadaRuta p : ruta.getParadas()) {
                    if (p.getPedido() != null) {
                        p.getPedido().setEstado(EstadoPedido.PLANIFICADO);
                        p.getPedido().setRutaAsignadaId(ruta.getId());
                        if (ruta.getUnidadTransporte() != null) {
                            p.getPedido().setUnidadAsignadaId(ruta.getUnidadTransporte().getCodigo());
                        }
                        pedidoRepository.save(p.getPedido());
                    }
                }

                // Cambiar estado de la unidad a EN_RUTA (si está comiendo, pasa a EN_RUTA al terminar)
                if (ruta.getUnidadTransporte() != null
                        && ruta.getUnidadTransporte().getEstadoOperativo() != EstadoOperativo.EN_REFRIGERIO) {
                    ruta.getUnidadTransporte().cambiarEstado(EstadoOperativo.EN_RUTA);
                    unidadRepository.save(ruta.getUnidadTransporte());
                }

                rutaRepository.save(ruta);
                rutasConfirmadas.add(ruta);
            } else {
                log.warn("Ruta {} rechazada por incumplir plazos o capacidad.", ruta.getCodigo());
            }
        }

        // Los que la flota libre no pudo atender (ni por partes): se intenta incorporarlos a unidades en ruta (insertando o
        // cediendo el lugar de un pedido con más plazo)
        List<Pedido> sinAtender = pedidosOrdenados.stream()
                .filter(p -> p.getEstado() == EstadoPedido.REGISTRADO).collect(Collectors.toList());
        // Entregas parciales: lo que no cupo en una sola unidad se reparte entre las libres que llegan a tiempo
        sinAtender = repartirEnParciales(sinAtender, instante, refrigerios, rutasConfirmadas);
        if (!sinAtender.isEmpty()) {
            desviarSinAtender(sinAtender, instante, refrigerios, desvios);
        }
        ultimosDesvios = List.copyOf(desvios);

        log.info("Ciclo de planificación completado: {} rutas confirmadas, {} desvíos de unidades en ruta.",
                rutasConfirmadas.size(), desvios.size());
        return rutasConfirmadas;
    }

    /** Holgura (h) por debajo de la cual un pedido se considera urgente para desviar una unidad en ruta. */
    private static final double URGENTE_HOLGURA_H = 12.0;

    /** Rutas que cada unidad lleva en curso y que admiten cambios. */
    private List<Ruta> rutasEnCurso() {
        List<Ruta> todas = rutaRepository.findAll();
        if (registroRescates != null) registroRescates.adjuntar(todas);
        return new ArrayList<>(Ruta.rutaEnCursoPorUnidad(todas).values().stream()
                .filter(DesvioRutas::admiteDesvio).collect(Collectors.toList()));
    }

    private java.util.function.Function<Ruta, LocalDateTime> limiteRetorno(ControlRefrigerios refrigerios) {
        if (refrigerios == null || refrigerios.isSalidaInmediata()) return null;
        return r -> {
            LocalDateTime salida = r.getFechaHoraGeneracion();
            if (salida == null) return null;
            return com.paqrap.logistics.flota.model.VentanaRefrigerio.limiteRetorno(salida,
                    refrigerios.comioEnTurno(r.getUnidadTransporte().getCodigo(), salida));
        };
    }

    /**
     * Prioridad por plazo: cada pedido urgente toma, si llega a tiempo, el lugar de uno holgado en una unidad que
     * ya va en ruta. Devuelve los que quedan por planificar con la flota libre,
     * incluidos los desplazados.
     */
    private List<Pedido> desviarUrgentes(List<Pedido> ordenados, LocalDateTime instante, ControlRefrigerios refrigerios,
                                         List<DesvioRutas.Desvio> desvios) {
        List<Pedido> urgentes = ordenados.stream()
                .filter(p -> p.calcularHolgura(instante).toMinutes() / 60.0 <= URGENTE_HOLGURA_H)
                .collect(Collectors.toList());
        if (urgentes.isEmpty()) return ordenados;
        // Solo unidades que ya salieron: una que aún está en el almacén (comiendo o con su siguiente viaje) no
        // mejora la entrega frente a otra libre que puede partir de inmediato
        List<Ruta> rutas = rutasEnCurso().stream()
                .filter(r -> r.getFechaHoraGeneracion() != null && r.getFechaHoraGeneracion().isBefore(instante))
                .collect(Collectors.toList());
        if (rutas.isEmpty()) return ordenados;
        List<Pedido> restantes = new ArrayList<>(ordenados);
        List<Pedido> desplazados = new ArrayList<>();
        for (Pedido p : urgentes) {
            if (aplicarDesvio(p, rutas, instante, refrigerios, Double.MAX_VALUE, em != null, desvios)) {
                restantes.removeIf(q -> q == p);
                Pedido cedido = desvios.get(desvios.size() - 1).cedido();
                if (cedido != null) desplazados.add(cedido);
            }
        }
        restantes.addAll(desplazados);
        return restantes;
    }

    /**
     * Un pedido pendiente puede conservar la parada de una ruta anterior (operación reiniciada o unidad
     * averiada). Cada pedido admite una sola parada, así que hay que quitarla antes de planificarlo de nuevo;
     * de lo contrario falla el ciclo completo y ninguna unidad sale.
     */
    private void quitarParadasAnteriores(List<Pedido> pendientes) {
        if (em == null) return;
        List<Long> ids = pendientes.stream().map(Pedido::getId).filter(java.util.Objects::nonNull)
                .collect(Collectors.toList());
        if (ids.isEmpty()) return;
        em.createQuery("delete from ParadaRuta p where p.pedido.id in :ids").setParameter("ids", ids).executeUpdate();
    }

    /** Reparte entre unidades libres los pedidos que no cupieron en una sola; devuelve lo que aún falta atender. */
    private List<Pedido> repartirEnParciales(List<Pedido> sinAtender, LocalDateTime instante,
                                             ControlRefrigerios refrigerios, List<Ruta> confirmadas) {
        if (sinAtender.isEmpty()) return sinAtender;
        List<UnidadTransporte> libres = new ArrayList<>(
                unidadRepository.findByDadaDeBajaFalseAndEstadoOperativo(EstadoOperativo.DISPONIBLE));
        // Una unidad que acaba de recibir ruta en este ciclo ya no está libre
        Set<String> ocupadas = confirmadas.stream().filter(r -> r.getUnidadTransporte() != null)
                .map(r -> r.getUnidadTransporte().getCodigo()).collect(Collectors.toSet());
        libres.removeIf(u -> ocupadas.contains(u.getCodigo()));
        // Sin las que están en mantenimiento o lo empiezan antes de poder volver (FAQ 19)
        if (planMantenimiento != null) {
            libres.removeIf(u -> planMantenimiento.estaEnMantenimiento(u.getCodigo(), instante)
                    || planMantenimiento.mantenimientoQueIniciaEntre(u.getCodigo(), instante, instante.plusHours(12))
                    .isPresent());
        }
        List<Pedido> faltantes = new ArrayList<>();
        List<Almacen> almacenes = almacenRepository.findAll();
        for (Pedido p : sinAtender) {
            List<EntregasParciales.Parte> partes = EntregasParciales.repartir(p, libres, redVial,
                    u -> {
                        LocalDateTime fin = refrigerios != null ? refrigerios.finRefrigerio(u.getCodigo()) : null;
                        return fin != null && fin.isAfter(instante) ? fin : instante;
                    },
                    refrigerios == null || refrigerios.isSalidaInmediata() ? null : (u, salida) -> com.paqrap.logistics.flota.model.VentanaRefrigerio
                            .limiteRetorno(salida, refrigerios.comioEnTurno(u.getCodigo(), salida)));
            for (EntregasParciales.Parte parte : partes) {
                boolean ultima = parte.cantidad() >= p.getCantidadUnidades();
                Pedido entrega = ultima ? p : separarParte(p, parte.cantidad());
                confirmadas.add(despachar(entrega, parte, almacenes));
            }
            if (p.getEstado() == EstadoPedido.REGISTRADO) faltantes.add(p);
        }
        return faltantes;
    }

    /** Separa {@code cantidad} unidades del pedido en una parte propia (mismo destino y plazo). */
    private Pedido separarParte(Pedido p, int cantidad) {
        Pedido parte = Pedido.builder()
                .codigo(p.getCodigo() + "-P" + java.util.UUID.randomUUID().toString().substring(0, 4))
                .codigoPadre(p.getCodigoPadre() != null ? p.getCodigoPadre() : p.getCodigo())
                .cantidadUnidades(cantidad)
                .fechaHoraRegistro(p.getFechaHoraRegistro())
                .plazoLimiteEntrega(p.getPlazoLimiteEntrega())
                .estado(EstadoPedido.REGISTRADO)
                .tipoEntrega(p.getTipoEntrega())
                .nivelCriticidad(p.getNivelCriticidad())
                .destino(new Ubicacion(p.getDestino().getPosX(), p.getDestino().getPosY()))
                .cliente(p.getCliente())
                .build();
        p.setCantidadUnidades(p.getCantidadUnidades() - cantidad);
        pedidoRepository.save(p);
        return pedidoRepository.save(parte);
    }

    /** Confirma y guarda la ruta de una unidad con una sola parada (parte de un pedido). */
    private Ruta despachar(Pedido pedido, EntregasParciales.Parte parte, List<Almacen> almacenes) {
        Ruta ruta = Ruta.builder()
                .codigo("RUT-" + java.util.UUID.randomUUID().toString().substring(0, 8))
                .fechaHoraGeneracion(parte.salida())
                .estado(EstadoRuta.PLANIFICADA)
                .unidadTransporte(parte.unidad())
                .distanciaTotalKm(parte.distanciaKm())
                .build();
        ruta.agregarParada(com.paqrap.logistics.planificacion.model.ParadaRuta.builder()
                .pedido(pedido).horaEstimadaLlegada(parte.llegada()).build());
        ruta.calcularCosto(parte.unidad().getTipo().getCostoPorKm());
        ruta.calcularTiempoEstimado();
        Almacen origen = almacenDeSalida(ruta, seleccionarAlmacenOrigen(pedido), almacenes);
        ruta.setAlmacenOrigen(origen);
        if (origen != null && origen.tieneStockSuficiente(parte.cantidad())) {
            origen.descontarStock(parte.cantidad(), ruta.getCodigo());
        }
        rutaRepository.save(ruta);
        pedido.setEstado(EstadoPedido.PLANIFICADO);
        pedido.setRutaAsignadaId(ruta.getId());
        pedido.setUnidadAsignadaId(parte.unidad().getCodigo());
        pedidoRepository.save(pedido);
        if (parte.unidad().getEstadoOperativo() != EstadoOperativo.EN_REFRIGERIO) {
            parte.unidad().cambiarEstado(EstadoOperativo.EN_RUTA);
            unidadRepository.save(parte.unidad());
        }
        return ruta;
    }

    private void desviarSinAtender(List<Pedido> sinAtender, LocalDateTime instante, ControlRefrigerios refrigerios,
                                   List<DesvioRutas.Desvio> desvios) {
        List<Ruta> rutas = rutasEnCurso();
        log.info("Desvío: {} pedidos sin atender, {} rutas en curso admiten cambios", sinAtender.size(), rutas.size());
        if (rutas.isEmpty()) return;
        for (Pedido p : sinAtender) {
            if (!aplicarDesvio(p, rutas, instante, refrigerios, Double.MAX_VALUE, em != null, desvios)) {
                desviarEnParciales(p, rutas, instante, refrigerios, desvios);
            }
        }
    }

    /**
     * Si un pedido urgente grande (p. ej. 24 u rojo) no cabe entero en ninguna unidad en ruta porque los autos
     * ya llevan rojos pero quedan motos (8 u) o bicicletas (4 u) llevando verdes (36 h), lo divide en partes
     * del tamaño de los pedidos holgados en ruta para que esas unidades se desvíen a atenderlo de inmediato.
     */
    private void desviarEnParciales(Pedido p, List<Ruta> rutas, LocalDateTime instante, ControlRefrigerios refrigerios,
                                    List<DesvioRutas.Desvio> desvios) {
        if (em == null || p == null || p.getEstado() != EstadoPedido.REGISTRADO || p.getCantidadUnidades() <= 1) return;
        if (p.getPlazoLimiteEntrega() == null || p.calcularHolgura(instante).toMinutes() / 60.0 > URGENTE_HOLGURA_H) return;

        java.util.function.Function<Ruta, LocalDateTime> limite = limiteRetorno(refrigerios);
        while (p.getEstado() == EstadoPedido.REGISTRADO && p.getCantidadUnidades() > 0) {
            if (aplicarDesvio(p, rutas, instante, refrigerios, Double.MAX_VALUE, true, desvios)) {
                break;
            }
            // Tamaños distintos de pedidos holgados cedibles menores al saldo de p, de mayor a menor
            int saldo = p.getCantidadUnidades();
            List<Integer> tamanios = rutas.stream()
                    .filter(DesvioRutas::admiteDesvio)
                    .flatMap(r -> r.getParadas().stream())
                    .filter(par -> !par.isEntregada() && par.getPedido() != null)
                    .map(par -> par.getPedido().getCantidadUnidades())
                    .filter(q -> q > 0 && q < saldo)
                    .distinct()
                    .sorted(Comparator.reverseOrder())
                    .collect(Collectors.toList());

            boolean progreso = false;
            for (int tam : tamanios) {
                Pedido sonda = Pedido.builder()
                        .codigo(p.getCodigo())
                        .cantidadUnidades(tam)
                        .fechaHoraRegistro(p.getFechaHoraRegistro())
                        .plazoLimiteEntrega(p.getPlazoLimiteEntrega())
                        .tipoEntrega(p.getTipoEntrega())
                        .destino(p.getDestino())
                        .build();
                DesvioRutas.Desvio d = DesvioRutas.mejorDesvio(sonda, rutas, redVial, instante, Double.MAX_VALUE, true, limite);
                if (d != null) {
                    Pedido parte = separarParte(p, tam);
                    if (aplicarDesvio(parte, List.of(d.ruta()), instante, refrigerios, Double.MAX_VALUE, true, desvios)) {
                        progreso = true;
                        break;
                    }
                }
            }
            if (!progreso) break;
        }
    }

    private boolean aplicarDesvio(Pedido p, List<Ruta> rutas, LocalDateTime instante, ControlRefrigerios refrigerios,
                                  double kmExtraMax, boolean permitirIntercambio, List<DesvioRutas.Desvio> desvios) {
        java.util.function.Function<Ruta, LocalDateTime> limite = limiteRetorno(refrigerios);
        DesvioRutas.Desvio d = DesvioRutas.mejorDesvio(p, rutas, redVial, instante, kmExtraMax, permitirIntercambio, limite);
        if (d == null) return false;
        Almacen origen = d.ruta().getAlmacenOrigen();
        int cant = p.getCantidadUnidades();
        int libera = d.cedido() != null ? d.cedido().getCantidadUnidades() : 0;
        if (origen != null && cant > libera && !origen.tieneStockSuficiente(cant - libera)) return false;

        com.paqrap.logistics.planificacion.model.ParadaRuta quitada = DesvioRutas.aplicar(d, redVial, instante, limite);
        if (origen != null && origen.getStockActual() != null) {
            // El pedido que cede devuelve sus unidades al almacén; el nuevo se descuenta
            if (libera > 0 && origen instanceof com.paqrap.logistics.almacen.model.AlmacenIntermedio ai) {
                ai.setStockActual(Math.min(ai.getCapacidadMaxima(), ai.getStockActual() + libera));
            }
            if (cant > 0) origen.descontarStock(cant, d.ruta().getCodigo());
        }
        if (d.cedido() != null) {
            if (quitada != null && em != null) {
                em.remove(quitada);
                em.flush();
            }
            Pedido c = d.cedido();
            c.setEstado(EstadoPedido.REGISTRADO);
            c.setRutaAsignadaId(null);
            c.setUnidadAsignadaId(null);
            pedidoRepository.save(c);
        }
        p.setEstado(EstadoPedido.PLANIFICADO);
        p.setRutaAsignadaId(d.ruta().getId());
        p.setUnidadAsignadaId(d.ruta().getUnidadTransporte().getCodigo());
        pedidoRepository.save(p);
        rutaRepository.save(d.ruta());
        desvios.add(d);
        log.info("Desvío: pedido {} entra en la ruta {} de la unidad {} (+{} km){}", p.getCodigo(), d.ruta().getCodigo(),
                d.ruta().getUnidadTransporte().getCodigo(), d.kmExtra(),
                d.cedido() != null ? ", cede su lugar " + d.cedido().getCodigo() : "");
        return true;
    }

    /**
     * Ejecuta el algoritmo de ruteo respetando el plan de mantenimiento preventivo (FAQ 19):
     * <ol>
     *   <li>No se planifican unidades que están en su día de mantenimiento.</li>
     *   <li>Se rechaza toda ruta que dejaría a su unidad en ruta cuando empieza su mantenimiento
     *       (a las 00:00); sus pedidos se reasignan una vez entre las unidades que quedaron libres.
     *       Los que no se puedan asignar quedan pendientes para el siguiente ciclo.</li>
     * </ol>
     * Sin plan de mantenimiento configurado se comporta igual que el algoritmo directo.
     */
    public List<Ruta> construirSolucionRespetandoMantenimiento(List<Pedido> pedidosOrdenados,
                                                               List<UnidadTransporte> flota,
                                                               LocalDateTime instante) {
        return construirSolucionRespetandoMantenimiento(pedidosOrdenados, flota, instante, null);
    }

    /**
     * Con {@code refrigerios} el algoritmo ya fecha sus rutas desde {@code instante} y respeta el refrigerio
     * de cada conductor; sin él se comporta como antes.
     */
    public List<Ruta> construirSolucionRespetandoMantenimiento(List<Pedido> pedidosOrdenados,
                                                               List<UnidadTransporte> flota,
                                                               LocalDateTime instante,
                                                               ControlRefrigerios refrigerios) {
        if (planMantenimiento == null || instante == null) {
            List<Ruta> directas = resolver(pedidosOrdenados, flota, instante, refrigerios);
            alinearConInstante(directas, inicioDeSolucion(directas), instante);
            return directas;
        }
        List<UnidadTransporte> candidatos = flota.stream()
                .filter(u -> !planMantenimiento.estaEnMantenimiento(u.getCodigo(), instante))
                .collect(Collectors.toList());
        List<Ruta> rutas = resolver(pedidosOrdenados, candidatos, instante, refrigerios);

        List<Ruta> validas = new ArrayList<>();
        List<Pedido> sinAsignar = new ArrayList<>();
        Set<String> usadas = new HashSet<>();
        Set<String> excluidas = new HashSet<>();
        // Con refrigerios las rutas ya vienen fechadas desde el instante (la primera puede salir después)
        LocalDateTime base = refrigerios != null ? instante : inicioDeSolucion(rutas);
        for (Ruta r : rutas) {
            String codigo = r.getUnidadTransporte() != null ? r.getUnidadTransporte().getCodigo() : null;
            if (cruzaMantenimiento(r, base, instante)) {
                excluidas.add(codigo);
                r.getParadas().stream().map(ParadaRuta::getPedido).filter(Objects::nonNull).forEach(sinAsignar::add);
            } else {
                validas.add(r);
                usadas.add(codigo);
            }
        }
        // Las rutas de la primera solución salen en el instante de planificación
        alinearConInstante(validas, base, instante);
        if (sinAsignar.isEmpty()) {
            return validas;
        }
        log.info("{} rutas rechazadas porque su unidad entra a mantenimiento antes de terminarlas ({}). Reasignando {} pedidos.",
                excluidas.size(), excluidas, sinAsignar.size());

        List<UnidadTransporte> restantes = candidatos.stream()
                .filter(u -> !usadas.contains(u.getCodigo()) && !excluidas.contains(u.getCodigo()))
                .collect(Collectors.toList());
        if (!restantes.isEmpty()) {
            List<Ruta> reintento = resolver(ordenarPorHolgura(sinAsignar, instante), restantes, instante, refrigerios);
            LocalDateTime baseReintento = refrigerios != null ? instante : inicioDeSolucion(reintento);
            List<Ruta> reintentoValidas = reintento.stream()
                    .filter(r -> !cruzaMantenimiento(r, baseReintento, instante))
                    .collect(Collectors.toList());
            alinearConInstante(reintentoValidas, baseReintento, instante);
            validas.addAll(reintentoValidas);
        }
        return validas;
    }

    private List<Ruta> resolver(List<Pedido> pedidos, List<UnidadTransporte> flota, LocalDateTime instante,
                                ControlRefrigerios refrigerios) {
        return refrigerios != null
                ? algoritmoRuteo.construirSolucion(pedidos, flota, redVial, instante, refrigerios)
                : algoritmoRuteo.construirSolucion(pedidos, flota, redVial);
    }

    /**
     * El algoritmo fecha sus rutas desde el pedido pendiente más antiguo, no desde ahora: una ruta
     * planificada a las 09:00 salía "a las 08:08", y el motor daba por entregadas al instante las
     * paradas cuya hora estimada ya había pasado (los vehículos aparecían de golpe a mitad de camino).
     * Un vehículo no puede salir en el pasado: se corre toda la solución, con sus rutas encadenadas,
     * para que la primera salga en {@code instante}. Los tiempos entre paradas no cambian.
     *
     * @param base instante en que el algoritmo hizo salir a la primera ruta
     */
    static void alinearConInstante(List<Ruta> rutas, LocalDateTime base, LocalDateTime instante) {
        if (rutas == null || base == null || instante == null || !base.isBefore(instante)) return;
        Duration corrimiento = Duration.between(base, instante);
        for (Ruta r : rutas) {
            if (r.getFechaHoraGeneracion() != null) {
                r.setFechaHoraGeneracion(r.getFechaHoraGeneracion().plus(corrimiento));
            }
            for (ParadaRuta p : r.getParadas()) {
                if (p.getHoraEstimadaLlegada() != null) {
                    p.setHoraEstimadaLlegada(p.getHoraEstimadaLlegada().plus(corrimiento));
                }
            }
        }
    }

    /**
     * true si la unidad de la ruta empieza un mantenimiento antes de terminar la ruta.
     * El algoritmo fecha sus rutas con su propio reloj, así que la hora de fin se calcula relativa
     * al inicio de la solución ({@code base}) y se traslada al instante de planificación.
     */
    boolean cruzaMantenimiento(Ruta ruta, LocalDateTime base, LocalDateTime instante) {
        if (planMantenimiento == null || ruta.getUnidadTransporte() == null || base == null) return false;
        LocalDateTime finRuta = ruta.getParadas().stream()
                .filter(p -> p.getHoraEstimadaLlegada() != null)
                .map(p -> p.getHoraEstimadaLlegada().plusMinutes(p.getTiempoServicioMin()))
                .max(LocalDateTime::compareTo)
                .orElse(null);
        if (finRuta == null) return false;
        LocalDateTime finEstimado = instante.plus(Duration.between(base, finRuta));
        return planMantenimiento
                .mantenimientoQueIniciaEntre(ruta.getUnidadTransporte().getCodigo(), instante, finEstimado)
                .isPresent();
    }

    private static LocalDateTime inicioDeSolucion(List<Ruta> rutas) {
        return rutas.stream()
                .map(Ruta::getFechaHoraGeneracion)
                .filter(Objects::nonNull)
                .min(LocalDateTime::compareTo)
                .orElse(null);
    }

    /**
     * Ordena los pedidos pendientes de menor a mayor holgura (RF-04) según el instante temporal.
     * Los pedidos con holgura por debajo del umbral crítico son priorizados primero.
     */
    public List<Pedido> ordenarPorHolgura(List<Pedido> pedidos, LocalDateTime instante) {
        if (pedidos == null) return new ArrayList<>();
        LocalDateTime ahora = (instante != null) ? instante : LocalDateTime.now();

        return pedidos.stream()
                .sorted(Comparator.comparing(p -> p.calcularHolgura(ahora)))
                .collect(Collectors.toList());
    }

    /**
     * Sobrecarga para mantener compatibilidad con invocaciones que no especifican instante.
     */
    public List<Pedido> ordenarPorHolgura(List<Pedido> pedidos) {
        return ordenarPorHolgura(pedidos, LocalDateTime.now());
    }

    /**
     * Almacén del que sale una ruta: si el vehículo ya está en un almacén con stock suficiente para toda
     * la ruta, sale de ahí (FAQ 10: puede recargar en cualquier almacén con stock); si no, el sugerido.
     * Evita que un vehículo que volvió a un intermedio "salte" al central al empezar su siguiente ruta.
     */
    public static Almacen almacenDeSalida(Ruta ruta, Almacen sugerido, java.util.Collection<? extends Almacen> almacenes) {
        UnidadTransporte u = ruta.getUnidadTransporte();
        if (u == null || u.getUbicacionActual() == null || almacenes == null) return sugerido;
        int unidades = ruta.getParadas().stream()
                .mapToInt(p -> p.getPedido() != null ? p.getPedido().getCantidadUnidades() : 0)
                .sum();
        for (Almacen a : almacenes) {
            if (a.getUbicacion() != null
                    && a.getUbicacion().getPosX() == u.getUbicacionActual().getPosX()
                    && a.getUbicacion().getPosY() == u.getUbicacionActual().getPosY()
                    && a.tieneStockSuficiente(unidades)) {
                return a;
            }
        }
        return sugerido;
    }

    /**
     * Selecciona el almacén de origen más conveniente para el pedido (RF-02).
     * Prioriza el almacén central como primera salida, evaluando disponibilidad de stock y distancia.
     */
    public Almacen seleccionarAlmacenOrigen(Pedido pedido) {
        List<Almacen> almacenes = almacenRepository.findAll();
        if (almacenes.isEmpty()) return null;

        // Buscar el almacén más cercano que tenga stock suficiente
        if (pedido != null && pedido.getDestino() != null) {
            Ubicacion dest = pedido.getDestino();
            return almacenes.stream()
                    .filter(a -> a.tieneStockSuficiente(pedido.getCantidadUnidades()))
                    .min(Comparator.comparingDouble(a -> a.getUbicacion().distanciaOrtogonalA(dest)))
                    .orElse(almacenes.get(0));
        }

        // Si no hay pedido válido, retornar el primer almacén disponible
        return almacenes.get(0);
    }

    /**
     * Replanifica automáticamente rutas afectadas por un bloqueo vial (RF-12, RF-13).
     */
    public List<Ruta> replanificarPorBloqueo(Bloqueo bloqueo) {
        log.info("Replanificando rutas afectadas por bloqueo {}", bloqueo.getCodigo());
        redVial.aplicarBloqueo(bloqueo);

        List<Ruta> rutasActivas = rutaRepository.findByEstado(EstadoRuta.EN_EJECUCION);
        List<Ruta> replanificadas = new ArrayList<>();

        for (Ruta ruta : rutasActivas) {
            // Verificar si la ruta pasa por algún tramo bloqueado y recalcular
            ruta.setEstado(EstadoRuta.REPLANIFICADA);
            ruta.calcularTiempoEstimado();
            rutaRepository.save(ruta);
            replanificadas.add(ruta);
        }
        return replanificadas;
    }

    /**
     * Replanifica las rutas ante una avería mecánica (RF-14, RF-15, RF-16).
     */
    public List<Ruta> replanificarPorAveria(Averia averia) {
        log.info("Atendiendo avería de unidad {}", averia.getCodigo());
        if (averia.getUnidad() != null) {
            return reasignarPedidosPendientes(averia.getUnidad());
        }
        return new ArrayList<>();
    }

    /**
     * Reasigna pedidos pendientes de una unidad averiada a otras unidades con capacidad disponible (RF-15, RF-16).
     */
    public List<Ruta> reasignarPedidosPendientes(UnidadTransporte unidad) {
        log.info("Reasignando pedidos pendientes de la unidad averiada {}", unidad.getCodigo());

        List<Ruta> rutasDeUnidad = rutaRepository.findByUnidadTransporteCodigo(unidad.getCodigo());
        List<Pedido> pedidosPorReasignar = new ArrayList<>();

        for (Ruta r : rutasDeUnidad) {
            for (ParadaRuta p : r.getParadas()) {
                if (!p.isEntregada() && p.getPedido() != null) {
                    pedidosPorReasignar.add(p.getPedido());
                }
            }
        }

        if (pedidosPorReasignar.isEmpty()) {
            return new ArrayList<>();
        }

        // Ordenar por menor tiempo restante
        pedidosPorReasignar = ordenarPorHolgura(pedidosPorReasignar);

        // Flota de contingencia disponible
        List<UnidadTransporte> candidatos = unidadRepository.findByDadaDeBajaFalseAndEstadoOperativo(EstadoOperativo.DISPONIBLE);
        if (candidatos.isEmpty()) {
            log.error("ALERTA CRÍTICA (RF-16): Imposible reasignar pedidos de unidad {}. No hay unidades disponibles.", unidad.getCodigo());
            return new ArrayList<>();
        }

        return algoritmoRuteo.construirSolucion(pedidosPorReasignar, candidatos, redVial);
    }
}
