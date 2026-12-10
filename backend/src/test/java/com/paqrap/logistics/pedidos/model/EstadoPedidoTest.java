package com.paqrap.logistics.pedidos.model;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

/** PROGRAMADO: pedido de un archivo que aún no llega a su hora de registro (operación diaria). */
class EstadoPedidoTest {

    @Test
    void programadoNoEsVigenteNiFinal() {
        assertFalse(EstadoPedido.PROGRAMADO.esVigente(), "todavía no ocurre: no cuenta como pedido en curso");
        assertFalse(EstadoPedido.PROGRAMADO.esFinal());
    }

    @Test
    void registradoPlanificadoYEnRutaSiSonVigentes() {
        assertTrue(EstadoPedido.REGISTRADO.esVigente());
        assertTrue(EstadoPedido.PLANIFICADO.esVigente());
        assertTrue(EstadoPedido.EN_RUTA.esVigente());
        assertFalse(EstadoPedido.ENTREGADO.esVigente());
        assertFalse(EstadoPedido.CANCELADO.esVigente());
    }

    @Test
    void unPedidoProgramadoSePuedeCancelar() {
        assertTrue(EstadoPedido.PROGRAMADO.esModificable());
        assertTrue(EstadoPedido.REGISTRADO.esModificable());
        assertFalse(EstadoPedido.PLANIFICADO.esModificable());
    }
}
