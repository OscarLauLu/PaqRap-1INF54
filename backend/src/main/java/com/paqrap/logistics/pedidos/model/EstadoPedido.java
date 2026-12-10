package com.paqrap.logistics.pedidos.model;

import lombok.Getter;

/**
 * Estados del ciclo de vida de un pedido (RF-33).
 */
@Getter
public enum EstadoPedido {
    /**
     * Operación diaria: pedido cargado desde un archivo para más tarde. Existe en la BD (sobrevive a un reinicio)
     * pero aún no "ocurre": no se ve en el mapa ni se planifica hasta su hora de registro, cuando pasa a REGISTRADO.
     */
    PROGRAMADO("Programado"),
    REGISTRADO("Registrado"),
    PLANIFICADO("Planificado en Ruta"),
    EN_RUTA("En Ruta de Entrega"),
    ENTREGADO("Entregado con Éxito"),
    CANCELADO("Cancelado");

    private final String descripcion;

    EstadoPedido(String descripcion) {
        this.descripcion = descripcion;
    }

    public boolean esModificable() {
        return this == REGISTRADO || this == PROGRAMADO;
    }

    public boolean esFinal() {
        return this == ENTREGADO || this == CANCELADO;
    }

    /** Pedido que el sistema ya tiene en curso: ni terminado ni todavía programado para más tarde. */
    public boolean esVigente() {
        return !esFinal() && this != PROGRAMADO;
    }
}
