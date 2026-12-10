package com.paqrap.logistics.planificacion.model;

import com.paqrap.logistics.flota.model.UnidadTransporte;
import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.redvial.model.RedVial;
import com.paqrap.logistics.redvial.model.Ubicacion;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.function.BiFunction;
import java.util.function.Function;

/**
 * Entregas parciales (permitidas por el caso): un pedido que no cabe en ninguna unidad libre (p. ej. 24
 * paquetes y solo quedan motos de 8) se reparte entre varias unidades libres, usando solo las que llegan
 * dentro del plazo.
 */
public final class EntregasParciales {

    /** Margen por desvíos en el regreso al almacén (igual que en el algoritmo ACO). */
    private static final int MARGEN_RETORNO_MIN = 15;

    private EntregasParciales() {
    }

    /** Una parte del pedido que lleva una unidad. */
    public record Parte(UnidadTransporte unidad, int cantidad, LocalDateTime salida, LocalDateTime llegada,
                        double distanciaKm) {
    }

    /**
     * Reparte hasta donde se pueda las unidades del pedido: primero las unidades libres que más cargan y, entre
     * iguales, las que llegan antes. Las unidades usadas se quitan de {@code libres}.
     *
     * @param disponibleDesde hora desde la que cada unidad puede salir (fin de su refrigerio, o ahora)
     * @param limiteRetorno   hora máxima de vuelta al almacén para que su conductor coma (null = sin límite)
     */
    public static List<Parte> repartir(Pedido pedido, List<UnidadTransporte> libres, RedVial red,
                                       Function<UnidadTransporte, LocalDateTime> disponibleDesde,
                                       BiFunction<UnidadTransporte, LocalDateTime, LocalDateTime> limiteRetorno) {
        List<Parte> partes = new ArrayList<>();
        if (pedido == null || pedido.getDestino() == null || pedido.getPlazoLimiteEntrega() == null) return partes;
        List<Parte> candidatas = new ArrayList<>();
        for (UnidadTransporte u : libres) {
            if (u.getTipo() == null || u.getTipo().getVelocidadPromedioKmH() <= 0) continue;
            Ubicacion desde = u.getUbicacionActual() != null ? u.getUbicacionActual() : new Ubicacion(27, 14);
            LocalDateTime salida = disponibleDesde.apply(u);
            double ida = red.distanciaMinima(desde, pedido.getDestino(), salida);
            if (ida >= Double.MAX_VALUE) continue;
            double velocidad = u.getTipo().getVelocidadPromedioKmH();
            LocalDateTime llegada = salida.plusMinutes((long) Math.ceil(ida / velocidad * 60.0));
            if (llegada.isAfter(pedido.getPlazoLimiteEntrega())) continue;
            LocalDateTime fin = llegada.plusMinutes(60);   // acondicionamiento en el cliente
            double vuelta = red.distanciaMinima(pedido.getDestino(), desde, fin);
            if (vuelta >= Double.MAX_VALUE) continue;
            LocalDateTime limite = limiteRetorno != null ? limiteRetorno.apply(u, salida) : null;
            if (limite != null && fin.plusMinutes((long) Math.ceil(vuelta / velocidad * 60.0) + MARGEN_RETORNO_MIN)
                    .isAfter(limite)) continue;
            candidatas.add(new Parte(u, u.getTipo().getCapacidadMaxima(), salida, llegada, ida + vuelta));
        }
        candidatas.sort(Comparator.<Parte>comparingInt(Parte::cantidad).reversed().thenComparing(Parte::llegada));
        int faltan = pedido.getCantidadUnidades();
        for (Parte c : candidatas) {
            if (faltan <= 0) break;
            int cantidad = Math.min(c.cantidad(), faltan);
            partes.add(new Parte(c.unidad(), cantidad, c.salida(), c.llegada(), c.distanciaKm()));
            libres.remove(c.unidad());
            faltan -= cantidad;
        }
        return partes;
    }
}
