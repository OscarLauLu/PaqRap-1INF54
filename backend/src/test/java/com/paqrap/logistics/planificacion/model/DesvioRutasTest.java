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
    void antesDeSalirElPedidoUrgenteSeInsertaEnLaRuta() {
        rutaConCargas(5, 5);
        LocalDateTime ahora = T0.minusMinutes(10);   // aún no sale
        Pedido urgente = pedido("U", 45, 14, 10, TipoEntrega.PRIORIZADA_4H);

        DesvioRutas.Desvio d = DesvioRutas.mejorDesvio(urgente, List.of(ruta), red, ahora, Double.MAX_VALUE, false, null);
        assertNotNull(d);
        assertNull(d.cedido());
        DesvioRutas.aplicar(d, red, ahora, null);
        assertEquals(3, ruta.getParadas().size());
        assertNull(ruta.getDesvioHora(), "no estaba en camino: no hay giro que registrar");
        assertTrue(ruta.cumplePlazos());
    }

    @Test
    void unaUnidadEnCaminoCambiaElDestinoAlQueViajaParaAtenderElUrgente() {
        // Caso de la prueba: auto lleno con un solo pedido holgado, ya a 4 km o más del almacén
        TipoVehiculo auto = new TipoVehiculo("TA", "Auto", 24, 40.0, 8.0);
        UnidadTransporte u = UnidadTransporte.builder().codigo("TA01").tipo(auto)
                .estadoOperativo(EstadoOperativo.EN_RUTA).ubicacionActual(new Ubicacion(27, 14)).build();
        a = pedido("VERDE", 47, 14, 24, TipoEntrega.REGULAR_36H);   // 20 km al este: 30 min
        ruta = Ruta.builder().codigo("R1").fechaHoraGeneracion(T0).estado(EstadoRuta.EN_EJECUCION)
                .unidadTransporte(u).almacenOrigen(new AlmacenCentral("AC", "Central", new Ubicacion(27, 14)))
                .distanciaTotalKm(40).build();
        ruta.agregarParada(ParadaRuta.builder().pedido(a).horaEstimadaLlegada(T0.plusMinutes(30)).build());
        Pedido rojo = pedido("ROJO", 5, 14, 22, TipoEntrega.PRIORIZADA_4H);
        LocalDateTime ahora = T0.plusMinutes(9);   // lleva 6 km

        DesvioRutas.Desvio d = DesvioRutas.mejorDesvio(rojo, List.of(ruta), red, ahora, Double.MAX_VALUE, true, null);
        assertNotNull(d);
        assertSame(a, d.cedido());
        assertEquals(0, d.posicion(), "va directo al urgente");
        DesvioRutas.aplicar(d, red, ahora, null);

        assertEquals("ROJO", ruta.getParadas().get(0).getPedido().getCodigo());
        assertEquals(new Ubicacion(33, 14).getPosX(), ruta.getDesvioX(), "gira donde va, a 6 km del almacén");
        assertEquals(T0.plusMinutes(9), ruta.getDesvioHora());
        assertTrue(ruta.desvioVigente());
        // De (33,14) a (5,14) son 28 km: 42 min
        assertEquals(T0.plusMinutes(9 + 42), ruta.getParadas().get(0).getHoraEstimadaLlegada());
    }

    @Test
    void enCaminoNoEntregaMasProductoDelQueLleva() {
        rutaConCargas(12, 6);
        Pedido grande = pedido("U", 45, 14, 20, TipoEntrega.PRIORIZADA_4H);
        assertNull(DesvioRutas.mejorDesvio(grande, List.of(ruta), red, T0.plusMinutes(10), Double.MAX_VALUE, true, null));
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
        assertNotNull(d.cedido());
        ParadaRuta quitada = DesvioRutas.aplicar(d, red, ahora, null);
        assertSame(d.cedido(), quitada.getPedido());
        assertEquals(2, ruta.getParadas().size());
        assertEquals(22, ruta.cargaPendiente());
        assertTrue(ruta.cumplePlazos());
    }

    @Test
    void unPedidoQueNoLlegariaATiempoNoDesvia() {
        rutaConCargas(5, 5);
        // A (1,49) hay más de 55 km: a 40 km/h no se llega en 1 h ni girando de inmediato
        Pedido imposible = Pedido.builder().codigo("X").cantidadUnidades(1).tipoEntrega(TipoEntrega.PRIORIZADA_4H)
                .destino(new Ubicacion(1, 49)).estado(EstadoPedido.REGISTRADO)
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
