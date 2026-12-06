package com.paqrap.logistics.simulacion.model;

import com.paqrap.logistics.almacen.model.Almacen;
import com.paqrap.logistics.almacen.model.AlmacenIntermedio;
import com.paqrap.logistics.planificacion.model.Ruta;

import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Stock que el operador ve en un almacén intermedio: el planificador descuenta la carga al confirmar la ruta
 * (así dos rutas no se reparten las mismas unidades), pero físicamente los productos salen del almacén cuando
 * el vehículo parte. Aquí se guarda lo reservado por rutas que aún no salen, para mostrar el stock como baja
 * en la realidad: en el instante de la salida.
 */
public class ReservasSalida {

    private record Reserva(Ruta ruta, String almacen, int cantidad) {}

    private final List<Reserva> reservas = new CopyOnWriteArrayList<>();

    public void limpiar() {
        reservas.clear();
    }

    /** Anota la carga que la ruta tomará de un almacén intermedio (el central tiene stock infinito). */
    public void reservar(Ruta ruta, Almacen origen, int cantidad) {
        if (ruta == null || !(origen instanceof AlmacenIntermedio) || cantidad <= 0) return;
        reservas.add(new Reserva(ruta, origen.getCodigo(), cantidad));
    }

    /** Unidades aún dentro del almacén por rutas que no salen; descarta las que ya salieron. */
    public Map<String, Integer> pendientes(LocalDateTime ahora) {
        Map<String, Integer> porAlmacen = new HashMap<>();
        if (ahora == null) return porAlmacen;
        for (Reserva r : reservas) {
            LocalDateTime salida = MotorSimulacion.salidaDe(r.ruta(), ahora);
            if (salida == null || !salida.isAfter(ahora)) {
                reservas.remove(r);
            } else {
                porAlmacen.merge(r.almacen(), r.cantidad(), Integer::sum);
            }
        }
        return porAlmacen;
    }

    /** Stock físico del almacén: el contable más lo que aún no salió (sin pasar su capacidad). */
    public static Integer stockFisico(Almacen a, Map<String, Integer> pendientes) {
        if (a == null || a.getStockActual() == null) return a != null ? a.getStockActual() : null;
        int stock = a.getStockActual() + pendientes.getOrDefault(a.getCodigo(), 0);
        if (a instanceof AlmacenIntermedio i && i.getCapacidadMaxima() > 0) stock = Math.min(stock, i.getCapacidadMaxima());
        return stock;
    }
}
