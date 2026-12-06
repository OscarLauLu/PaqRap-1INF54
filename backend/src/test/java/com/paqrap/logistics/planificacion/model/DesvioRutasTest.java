package com.paqrap.logistics.planificacion.model;

import com.paqrap.logistics.almacen.model.AlmacenCentral;
import com.paqrap.logistics.flota.model.EstadoOperativo;
import com.paqrap.logistics.flota.model.TipoVehiculo;
import com.paqrap.logistics.flota.model.UnidadTransporte;
import com.paqrap.logistics.pedidos.model.EstadoPedido;
import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.pedidos.model.TipoEntrega;
import com.paqrap.logistics.redvial.model.RedVial;
import com.paqrap.logistics.redvial.model.Ubicacion;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Prueba OpeDiaDia: unidades en ruta que cambian de destino por un pedido más urgente.
 * Auto: 24 paquetes, 40 km/h, S/8 por km. Almacén central en (27,14).
 */
class DesvioRutasTest {

    private static final LocalDateTime T0 = LocalDateTime.of(2026, 12, 6, 8, 0);
    private RedVial red;
    private Ruta ruta;
    private Pedido a;
    private Pedido b;

    @BeforeEach
    void setUp() {
        red = new RedVial();
        red.inicializarRed();
    }

    private Pedido pedido(String codigo, int x, int y, int cantidad, TipoEntrega tipo) {
        return Pedido.builder().codigo(codigo).cantidadUnidades(cantidad).tipoEntrega(tipo)
                .destino(new Ubicacion(x, y)).estado(EstadoPedido.PLANIFICADO)
                .fechaHoraRegistro(T0).plazoLimiteEntrega(T0.plusHours(tipo.getHorasPlazo())).build();
    }

    /** Unidad que salió a las 08:00 con A en (40,14) y B en (60,14), cada una con la carga indicada. */
    private void rutaConCargas(int cargaA, int cargaB) {
        TipoVehiculo auto = new TipoVehiculo("TA", "Auto", 24, 40.0, 8.0);
        UnidadTransporte u = UnidadTransporte.builder().codigo("TA01").tipo(auto)
                .estadoOperativo(EstadoOperativo.EN_RUTA).ubicacionActual(new Ubicacion(27, 14)).build();
        a = pedido("A", 40, 14, cargaA, TipoEntrega.REGULAR_36H);
        b = pedido("B", 60, 14, cargaB, TipoEntrega.REGULAR_36H);
        ruta = Ruta.builder().codigo("R1").fechaHoraGeneracion(T0).estado(EstadoRuta.EN_EJECUCION)
                .unidadTransporte(u).almacenOrigen(new AlmacenCentral("AC", "Central", new Ubicacion(27, 14)))
                .distanciaTotalKm(13 + 20 + 33).build();
        ruta.agregarParada(ParadaRuta.builder().pedido(a).horaEstimadaLlegada(T0.plusMinutes(20)).build());
        ruta.agregarParada(ParadaRuta.builder().pedido(b).horaEstimadaLlegada(T0.plusMinutes(20 + 60 + 30)).build());
    }

    @Test
    void conCapacidadLibreElPedidoUrgenteEntraEnLaRutaSinDesviarElDestinoActual() {
        rutaConCargas(5, 5);
        Pedido urgente = pedido("U", 45, 14, 10, TipoEntrega.PRIORIZADA_4H);
        LocalDateTime ahora = T0.plusMinutes(10);   // ya viaja hacia A

        DesvioRutas.Desvio d = DesvioRutas.mejorDesvio(urgente, List.of(ruta), red, ahora, Double.MAX_VALUE, false, null);
        assertNotNull(d);
        assertEquals(1, d.posicion(), "la unidad ya va hacia A: el pedido entra después");
        assertNull(d.cedido());
        assertEquals(0.0, d.kmExtra(), 0.01, "(45,14) queda en el camino de A a B");

        DesvioRutas.aplicar(d, red, ahora, null);
        List<String> orden = ruta.getParadas().stream().map(p -> p.getPedido().getCodigo()).toList();
        assertEquals(List.of("A", "U", "B"), orden);
        assertEquals(List.of(1, 2, 3), ruta.getParadas().stream().map(ParadaRuta::getOrden).toList());
        assertEquals(T0.plusMinutes(20), ruta.getParadas().get(0).getHoraEstimadaLlegada(), "A no cambia");
        // A termina 09:20; (40,14)→(45,14) = 5 km a 40 km/h = 8 min (redondeado hacia arriba)
        assertEquals(T0.plusMinutes(20 + 60 + 8), ruta.getParadas().get(1).getHoraEstimadaLlegada());
        assertTrue(ruta.cumplePlazos());
    }

    @Test
    void siVaLlenaElUrgenteTomaElLugarDeUnPedidoConMuchoPlazo() {
        rutaConCargas(12, 12);   // 24 de 24
        Pedido urgente = pedido("U", 45, 14, 10, TipoEntrega.PRIORIZADA_4H);
        LocalDateTime ahora = T0.plusMinutes(10);

        assertNull(DesvioRutas.mejorDesvio(urgente, List.of(ruta), red, ahora, Double.MAX_VALUE, false, null),
                "sin intercambio no cabe");
        DesvioRutas.Desvio d = DesvioRutas.mejorDesvio(urgente, List.of(ruta), red, ahora, Double.MAX_VALUE, true, null);
        assertNotNull(d);
        assertSame(b, d.cedido(), "B (36 h) cede; A es el destino al que ya viaja");

        ParadaRuta quitada = DesvioRutas.aplicar(d, red, ahora, null);
        assertSame(b, quitada.getPedido());
        assertEquals(List.of("A", "U"), ruta.getParadas().stream().map(p -> p.getPedido().getCodigo()).toList());
        assertEquals(22, ruta.cargaPendiente());
    }

    @Test
    void unPedidoQueNoLlegariaATiempoNoDesvia() {
        rutaConCargas(5, 5);
        // A 08:20 + 60 min de servicio → 09:20: un pedido de 4 h a 40 km de A llega a 10:20 (cumple),
        // pero uno con plazo de 1 h desde las 08:00 (09:00) ya no puede
        Pedido imposible = Pedido.builder().codigo("X").cantidadUnidades(1).tipoEntrega(TipoEntrega.PRIORIZADA_4H)
                .destino(new Ubicacion(45, 14)).estado(EstadoPedido.REGISTRADO)
                .fechaHoraRegistro(T0).plazoLimiteEntrega(T0.plusHours(1)).build();
        assertNull(DesvioRutas.mejorDesvio(imposible, List.of(ruta), red, T0.plusMinutes(10), Double.MAX_VALUE, true, null));
    }

    @Test
    void noRompeElPlazoDeLasParadasQueYaTenia() {
        rutaConCargas(5, 5);
        // B vence a las 10:00 y llega 09:50: cualquier parada extra antes de B lo retrasaría
        b.setPlazoLimiteEntrega(T0.plusMinutes(20 + 60 + 30 + 5));
        Pedido urgente = pedido("U", 40, 50, 1, TipoEntrega.PRIORIZADA_4H);   // 36 km de ida y vuelta
        DesvioRutas.Desvio d = DesvioRutas.mejorDesvio(urgente, List.of(ruta), red, T0.plusMinutes(10), Double.MAX_VALUE, true, null);
        if (d != null) {
            DesvioRutas.aplicar(d, red, T0.plusMinutes(10), null);
            assertTrue(ruta.cumplePlazos(), "un desvío nunca deja una parada fuera de plazo");
        }
    }

    @Test
    void antesDeSalirDelPuntoSePuedeCambiarTambienElPrimerDestino() {
        rutaConCargas(5, 5);
        ruta.setFechaHoraGeneracion(T0.plusMinutes(30));   // aún no sale
        ruta.getParadas().get(0).setHoraEstimadaLlegada(T0.plusMinutes(50));
        ruta.getParadas().get(1).setHoraEstimadaLlegada(T0.plusMinutes(140));
        Pedido urgente = pedido("U", 28, 14, 1, TipoEntrega.PRIORIZADA_4H);   // pegado al almacén
        DesvioRutas.Desvio d = DesvioRutas.mejorDesvio(urgente, List.of(ruta), red, T0.plusMinutes(10), Double.MAX_VALUE, false, null);
        assertNotNull(d);
        assertEquals(0, d.posicion(), "todavía en el almacén: va primero");
    }

    @Test
    void unaUnidadAveriadaODisponibleNoRecibeDesvios() {
        rutaConCargas(5, 5);
        ruta.getUnidadTransporte().setEstadoOperativo(EstadoOperativo.AVERIADA);
        assertFalse(DesvioRutas.admiteDesvio(ruta));
        ruta.getUnidadTransporte().setEstadoOperativo(EstadoOperativo.DISPONIBLE);
        assertFalse(DesvioRutas.admiteDesvio(ruta));
        ruta.getUnidadTransporte().setEstadoOperativo(EstadoOperativo.EN_REFRIGERIO);
        assertTrue(DesvioRutas.admiteDesvio(ruta), "come ahora pero su ruta aún no sale");
    }
}
