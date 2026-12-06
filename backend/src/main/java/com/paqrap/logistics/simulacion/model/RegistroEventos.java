package com.paqrap.logistics.simulacion.model;

import java.time.LocalDateTime;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Bitácora corta, en memoria, de los eventos del sistema que el Visualizador muestra como avisos
 * breves sobre el mapa ("Vehículo A012 sufrió una avería", "M003 va a socorrerlo", ...).
 * No es una tabla: guarda solo los últimos {@value #MAXIMO} eventos de la corrida y se pierde al
 * reiniciar. Cada evento tiene un id creciente para que la pantalla pida solo los nuevos.
 * Es seguro para hilos: escribe el ciclo del motor y leen las peticiones HTTP.
 */
public class RegistroEventos {

    static final int MAXIMO = 200;

    private final Deque<Map<String, Object>> eventos = new ArrayDeque<>();
    private long ultimoId = 0;

    /**
     * @param tipo AVERIA, RESCATE, REINCORPORACION, BLOQUEO, PLANIFICACION, PLAZO, ENTREGA, RECARGA, MANTENIMIENTO, COLAPSO
     */
    public synchronized void registrar(LocalDateTime instante, String tipo, String mensaje) {
        Map<String, Object> e = new HashMap<>();
        e.put("id", ++ultimoId);
        e.put("instante", instante);
        e.put("tipo", tipo);
        e.put("mensaje", mensaje);
        eventos.addLast(e);
        while (eventos.size() > MAXIMO) {
            eventos.removeFirst();
        }
    }

    /** Eventos con id mayor que {@code desdeId} (todos los guardados si es null o 0), del más antiguo al más nuevo. */
    public synchronized List<Map<String, Object>> desde(Long desdeId) {
        long d = desdeId != null ? desdeId : 0L;
        List<Map<String, Object>> lista = new ArrayList<>();
        for (Map<String, Object> e : eventos) {
            if ((long) e.get("id") > d) {
                lista.add(e);
            }
        }
        return lista;
    }

    public synchronized long getUltimoId() {
        return ultimoId;
    }

    /** Vacía la bitácora al iniciar una corrida; los ids siguen creciendo para no confundir a la pantalla. */
    public synchronized void limpiar() {
        eventos.clear();
    }
}
