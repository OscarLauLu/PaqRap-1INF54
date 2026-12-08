package com.paqrap.logistics.planificacion.model;

import com.paqrap.logistics.flota.model.TipoVehiculo;
import com.paqrap.logistics.flota.model.UnidadTransporte;
import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.pedidos.model.TipoEntrega;
import com.paqrap.logistics.redvial.model.RedVial;
import com.paqrap.logistics.redvial.model.Ubicacion;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/** Pedido de 24 sin autos libres: motos (8 u, 25 km/h) y bicicletas (4 u, 12 km/h). Central (27,14). */
class EntregasParcialesTest {

    private static final LocalDateTime T0 = LocalDateTime.of(2026, 12, 7, 21, 30);

    private static UnidadTransporte unidad(String codigo, int capacidad, double velocidad) {
        return UnidadTransporte.builder().codigo(codigo)
                .tipo(new TipoVehiculo(codigo.substring(0, 2), codigo, capacidad, velocidad, 6.0))
                .ubicacionActual(new Ubicacion(27, 14)).build();
    }

    @Test
    void reparteEnMotosYDejaFueraLasBicisQueNoLlegan() {
        RedVial red = new RedVial();
        red.inicializarRed();
        // (1,49) está a 61 km: moto 2 h 27 min (llega), bicicleta más de 5 h (no llega en 4 h)
        Pedido pedido = Pedido.builder().codigo("P").cantidadUnidades(22).tipoEntrega(TipoEntrega.PRIORIZADA_4H)
                .destino(new Ubicacion(1, 49)).fechaHoraRegistro(T0).plazoLimiteEntrega(T0.plusHours(4)).build();
        List<UnidadTransporte> libres = new ArrayList<>(List.of(unidad("TB01", 4, 12), unidad("TM01", 8, 25),
                unidad("TM02", 8, 25), unidad("TM03", 8, 25), unidad("TM04", 8, 25)));

        List<EntregasParciales.Parte> partes = EntregasParciales.repartir(pedido, libres, red, u -> T0, null);

        assertEquals(List.of(8, 8, 6), partes.stream().map(EntregasParciales.Parte::cantidad).toList());
        assertTrue(partes.stream().allMatch(p -> p.unidad().getCodigo().startsWith("TM")));
        assertEquals(2, libres.size(), "las motos usadas dejan de estar libres");
    }
}
