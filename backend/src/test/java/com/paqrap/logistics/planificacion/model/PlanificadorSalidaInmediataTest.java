package com.paqrap.logistics.planificacion.model;

import com.paqrap.logistics.almacen.model.Almacen;
import com.paqrap.logistics.almacen.model.AlmacenCentral;
import com.paqrap.logistics.almacen.repository.AlmacenRepository;
import com.paqrap.logistics.flota.model.ControlRefrigerios;
import com.paqrap.logistics.flota.model.EstadoOperativo;
import com.paqrap.logistics.flota.model.TipoVehiculo;
import com.paqrap.logistics.flota.model.UnidadTransporte;
import com.paqrap.logistics.flota.repository.UnidadTransporteRepository;
import com.paqrap.logistics.pedidos.model.EstadoPedido;
import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.pedidos.model.TipoEntrega;
import com.paqrap.logistics.pedidos.repository.PedidoRepository;
import com.paqrap.logistics.planificacion.algoritmo.AlgoritmoACO;
import com.paqrap.logistics.planificacion.repository.RutaRepository;
import com.paqrap.logistics.redvial.model.RedVial;
import com.paqrap.logistics.redvial.model.Ubicacion;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Operación día a día: apenas se registra un pedido salen las unidades libres. Caso de la evaluación del
 * 09/12/2026: a las 16:15 ningún auto libre podía volver antes de las 21:00 (límite de refrigerio) desde
 * destinos a 75 km, y todos los pedidos quedaban en cola de los autos que estaban comiendo.
 */
class PlanificadorSalidaInmediataTest {

    private static final LocalDateTime AHORA = LocalDateTime.of(2026, 12, 9, 16, 15);
    private static final TipoVehiculo AUTO = TipoVehiculo.builder()
            .codigo("TA").nombre("Auto").capacidadMaxima(24).velocidadPromedioKmH(40).costoPorKm(8).build();
    private static final TipoVehiculo MOTO = TipoVehiculo.builder()
            .codigo("TM").nombre("Moto").capacidadMaxima(8).velocidadPromedioKmH(25).costoPorKm(6).build();

    private final List<UnidadTransporte> flota = new ArrayList<>();
    private final List<Pedido> pedidos = new ArrayList<>();
    private final List<Ruta> guardadas = new ArrayList<>();
    private final ControlRefrigerios refrigerios = new ControlRefrigerios();
    private Planificador planificador;

    @BeforeEach
    void preparar() {
        PedidoRepository pedidoRepo = mock(PedidoRepository.class);
        UnidadTransporteRepository unidadRepo = mock(UnidadTransporteRepository.class);
        AlmacenRepository almacenRepo = mock(AlmacenRepository.class);
        RutaRepository rutaRepo = mock(RutaRepository.class);

        when(pedidoRepo.findByEstado(EstadoPedido.REGISTRADO)).thenAnswer(i -> pedidos.stream()
                .filter(p -> p.getEstado() == EstadoPedido.REGISTRADO).collect(Collectors.toList()));
        when(pedidoRepo.save(any(Pedido.class))).thenAnswer(i -> {
            Pedido p = i.getArgument(0);
            if (!pedidos.contains(p)) pedidos.add(p);
            return p;
        });
        when(unidadRepo.findByDadaDeBajaFalseAndEstadoOperativo(any())).thenAnswer(i -> flota.stream()
                .filter(u -> u.getEstadoOperativo() == i.getArgument(0)).collect(Collectors.toList()));
        List<Almacen> almacenes = List.of(new AlmacenCentral("ALM-CEN-01", "Central", new Ubicacion(27, 14)));
        when(almacenRepo.findAll()).thenReturn(almacenes);
        when(rutaRepo.save(any(Ruta.class))).thenAnswer(i -> {
            guardadas.add(i.getArgument(0));
            return i.getArgument(0);
        });
        when(rutaRepo.findAll()).thenAnswer(i -> new ArrayList<>(guardadas));

        RedVial red = new RedVial();
        red.inicializarRed();
        planificador = new Planificador(new AlgoritmoACO(), red, pedidoRepo, unidadRepo, almacenRepo, rutaRepo);
        // Con EntityManager el planificador puede ceder paradas (intercambio de pedidos); aquí no hace nada
        planificador.setEntityManager((jakarta.persistence.EntityManager) java.lang.reflect.Proxy.newProxyInstance(
                getClass().getClassLoader(), new Class<?>[]{jakarta.persistence.EntityManager.class}, (p, m, a) -> null));
        refrigerios.setSalidaInmediata(true);
    }

    private void unidad(String codigo, TipoVehiculo tipo, EstadoOperativo estado) {
        flota.add(UnidadTransporte.builder().codigo(codigo).tipo(tipo).estadoOperativo(estado)
                .ubicacionActual(new Ubicacion(27, 14)).build());
    }

    private void pedidos(int cuantos, int cantidad, int x, int y) {
        for (int i = 0; i < cuantos; i++) {
            pedidos.add(Pedido.builder().codigo("PED-" + pedidos.size()).cantidadUnidades(cantidad)
                    .destino(new Ubicacion(x, y)).tipoEntrega(TipoEntrega.REGULAR_36H)
                    .fechaHoraRegistro(AHORA).plazoLimiteEntrega(AHORA.plusHours(36))
                    .estado(EstadoPedido.REGISTRADO).build());
        }
    }

    private Set<String> unidadesDe(List<Ruta> rutas) {
        return rutas.stream().map(r -> r.getUnidadTransporte().getCodigo()).collect(Collectors.toSet());
    }

    @Test
    void losAutosLibresSalenDeInmediatoAunqueNoVuelvanAntesDelRefrigerio() {
        for (int i = 2; i <= 5; i++) unidad("TA0" + i, AUTO, EstadoOperativo.DISPONIBLE);
        unidad("TA01", AUTO, EstadoOperativo.EN_REFRIGERIO);
        pedidos(4, 24, 69, 47);   // 75 km desde el central

        List<Ruta> rutas = planificador.ejecutarCicloPlanificacion(AHORA, refrigerios);

        assertEquals(Set.of("TA02", "TA03", "TA04", "TA05"), unidadesDe(rutas));
        assertEquals(4, rutas.size());
        assertTrue(rutas.stream().allMatch(r -> r.getFechaHoraGeneracion().equals(AHORA)), "salen ya, no a las 17:00");
    }

    @Test
    void loQueNoCabeEnLosAutosLibresSaleEnPartesEnLasMotos() {
        unidad("TA02", AUTO, EstadoOperativo.DISPONIBLE);
        unidad("TA01", AUTO, EstadoOperativo.EN_REFRIGERIO);
        for (int i = 2; i <= 5; i++) unidad("TM0" + i, MOTO, EstadoOperativo.DISPONIBLE);
        pedidos(2, 24, 69, 47);

        List<Ruta> rutas = planificador.ejecutarCicloPlanificacion(AHORA, refrigerios);

        // 24 u en el auto libre y las otras 24 en 3 motos de 8
        assertEquals(4, rutas.size());
        assertEquals(4, unidadesDe(rutas).size(), "un viaje por unidad: nada queda encolado");
        assertFalse(unidadesDe(rutas).contains("TA01"), "el que está comiendo no retiene pedidos");
        assertTrue(rutas.stream().allMatch(r -> r.getFechaHoraGeneracion().equals(AHORA)));
        assertEquals(48, rutas.stream().flatMap(r -> r.getParadas().stream())
                .mapToInt(p -> p.getPedido().getCantidadUnidades()).sum());
    }

    @Test
    void sinUnidadesLibresElPedidoQuedaPendienteHastaQueUnaVuelva() {
        unidad("TA02", AUTO, EstadoOperativo.DISPONIBLE);
        pedidos(3, 24, 69, 47);

        List<Ruta> rutas = planificador.ejecutarCicloPlanificacion(AHORA, refrigerios);

        assertEquals(1, rutas.size());
        assertEquals(2, pedidos.stream().filter(p -> p.getEstado() == EstadoPedido.REGISTRADO).count());
    }

    @Test
    void unPedidoUrgenteCambiaElDestinoDeUnAutoQueYaSalio() {
        for (int i = 2; i <= 3; i++) unidad("TA0" + i, AUTO, EstadoOperativo.DISPONIBLE);
        pedidos(2, 24, 69, 47);
        planificador.ejecutarCicloPlanificacion(AHORA, refrigerios);

        Pedido urgente = Pedido.builder().codigo("URG").cantidadUnidades(4).destino(new Ubicacion(45, 20))
                .tipoEntrega(TipoEntrega.PRIORIZADA_4H).fechaHoraRegistro(AHORA.plusMinutes(10))
                .plazoLimiteEntrega(AHORA.plusMinutes(10).plusHours(4)).estado(EstadoPedido.REGISTRADO).build();
        pedidos.add(urgente);
        // Con un bloqueo de por medio las rutas quedan REPLANIFICADA y deben seguir admitiendo desvíos
        guardadas.forEach(r -> r.setEstado(EstadoRuta.REPLANIFICADA));
        planificador.ejecutarCicloPlanificacion(AHORA.plusMinutes(10), refrigerios);

        assertEquals(1, planificador.getUltimosDesvios().size(), "un auto en camino debe cambiar de destino");
        assertEquals(EstadoPedido.PLANIFICADO, urgente.getEstado());
    }

    @Test
    void elPedidoCriticoSeAtiendePrimeroAunqueElAutoLleveVariosVerdes() {
        // TA02 salió hace 20 min hacia dos clientes en verde (36 h), en la esquina superior derecha
        flota.add(UnidadTransporte.builder().codigo("TA02").tipo(AUTO).estadoOperativo(EstadoOperativo.EN_RUTA)
                .ubicacionActual(new Ubicacion(27, 14)).build());
        pedidos(1, 12, 60, 40);
        pedidos(1, 12, 69, 47);
        Ruta ruta = Ruta.builder().id(1L).codigo("R-VERDE").unidadTransporte(flota.get(0)).fechaHoraGeneracion(AHORA)
                .estado(EstadoRuta.EN_EJECUCION).almacenOrigen(new AlmacenCentral("ALM-CEN-01", "Central", new Ubicacion(27, 14)))
                .paradas(new ArrayList<>()).build();
        ruta.agregarParada(ParadaRuta.builder().pedido(pedidos.get(0)).horaEstimadaLlegada(AHORA.plusMinutes(98)).build());
        ruta.agregarParada(ParadaRuta.builder().pedido(pedidos.get(1)).horaEstimadaLlegada(AHORA.plusMinutes(182)).build());
        pedidos.forEach(p -> p.setEstado(EstadoPedido.PLANIFICADO));
        guardadas.add(ruta);

        Pedido critico = Pedido.builder().codigo("CRIT").cantidadUnidades(10).destino(new Ubicacion(5, 45))
                .tipoEntrega(TipoEntrega.PRIORIZADA_4H).fechaHoraRegistro(AHORA.plusMinutes(20))
                .plazoLimiteEntrega(AHORA.plusMinutes(20).plusHours(4)).estado(EstadoPedido.REGISTRADO).build();
        pedidos.add(critico);
        planificador.ejecutarCicloPlanificacion(AHORA.plusMinutes(20), refrigerios);

        assertEquals(1, planificador.getUltimosDesvios().size(), "el auto en camino cambia de destino");
        Pedido siguiente = ruta.getParadas().stream().filter(p -> !p.isEntregada())
                .min(java.util.Comparator.comparing(ParadaRuta::getHoraEstimadaLlegada)).orElseThrow().getPedido();
        assertEquals("CRIT", siguiente.getCodigo(), "va primero al crítico, al otro lado del mapa");
        assertFalse(ruta.getParadas().stream().anyMatch(p -> p.getHoraEstimadaLlegada().isAfter(p.getPedido().getPlazoLimiteEntrega())));
    }
}
