package com.paqrap.logistics.flota.model;

import java.time.LocalDateTime;
import java.time.LocalTime;

/**
 * Ventana de alimentación de un turno (RF-44): 60 min dentro de la jornada de 8 h, al menos 1 h después del
 * inicio del turno y terminando al menos 1 h antes del cambio. Para los turnos 07:00, 15:00 y 23:00 el
 * refrigerio puede empezar entre inicio + 1 h e inicio + 6 h (termina como tarde a inicio + 7 h).
 * <p>
 * La hora exacta no es fija: el conductor come cuando su unidad está en el almacén sin entregas pendientes
 * (ver {@link ControlRefrigerios}). Mientras reparte no hay pausa.
 * <p>
 * Escalonado: para que no coma toda la flota a la vez, cada unidad pertenece a uno de {@link #GRUPOS} grupos
 * (según el número de su código: TA01 → grupo 1, TA02 → grupo 2…, TA06 → grupo 1) y su conductor puede
 * empezar a comer recién desde la hora de su grupo: inicio + 1 h, + 2 h, + 3 h, + 4 h o + 5 h (turno 07:00:
 * 08:00, 09:00, 10:00, 11:00 o 12:00). El límite es el mismo para todos (inicio + 6 h), así el último grupo
 * aún tiene una hora de margen si a su hora está repartiendo.
 */
public final class VentanaRefrigerio {

    public static final int DURACION_MIN = 60;
    private static final int HORAS_TURNO = 8;
    /** Grupos de refrigerio por turno: uno por hora entre inicio + 1 h e inicio + 5 h. */
    public static final int GRUPOS = 5;
    private static final java.util.regex.Pattern NUMERO_FINAL = java.util.regex.Pattern.compile("(\\d+)$");
    private static final LocalTime[] INICIOS = {LocalTime.of(7, 0), LocalTime.of(15, 0), LocalTime.of(23, 0)};

    private VentanaRefrigerio() {
    }

    /** Inicio del turno al que pertenece el instante (07:00, 15:00 o 23:00; el de 23:00 puede ser del día anterior). */
    public static LocalDateTime inicioTurno(LocalDateTime t) {
        LocalTime h = t.toLocalTime();
        if (h.isBefore(INICIOS[0])) return t.toLocalDate().minusDays(1).atTime(INICIOS[2]);
        if (h.isBefore(INICIOS[1])) return t.toLocalDate().atTime(INICIOS[0]);
        if (h.isBefore(INICIOS[2])) return t.toLocalDate().atTime(INICIOS[1]);
        return t.toLocalDate().atTime(INICIOS[2]);
    }

    /** Identifica el turno (y por tanto el conductor de turno) al que pertenece el instante. */
    public static String claveTurno(LocalDateTime t) {
        return inicioTurno(t).toString();
    }

    /** Primer instante en que el conductor puede empezar su refrigerio. */
    public static LocalDateTime inicioVentana(LocalDateTime t) {
        return inicioTurno(t).plusHours(1);
    }

    /** Grupo de refrigerio de la unidad (0 … GRUPOS-1), estable: depende solo de su código. */
    public static int grupo(String codigoUnidad) {
        if (codigoUnidad == null) return 0;
        java.util.regex.Matcher m = NUMERO_FINAL.matcher(codigoUnidad);
        if (m.find()) {
            try {
                return Math.floorMod(Integer.parseInt(m.group(1)) - 1, GRUPOS);
            } catch (NumberFormatException ignored) {
                // número demasiado largo: se usa el hash
            }
        }
        return Math.floorMod(codigoUnidad.hashCode(), GRUPOS);
    }

    /** Primer instante en que el conductor de esa unidad puede empezar su refrigerio (según su grupo). */
    public static LocalDateTime inicioVentana(String codigoUnidad, LocalDateTime t) {
        return inicioVentana(t).plusHours(grupo(codigoUnidad));
    }

    /** true si a esa hora le toca (o ya le tocó) comer al conductor de esa unidad y aún está a tiempo. */
    public static boolean puedeIniciar(String codigoUnidad, LocalDateTime t) {
        return !t.isBefore(inicioVentana(codigoUnidad, t)) && !t.isAfter(limiteInicio(t));
    }

    /** Último instante en que puede empezar su refrigerio y aún terminarlo 1 h antes del cambio de turno. */
    public static LocalDateTime limiteInicio(LocalDateTime t) {
        return inicioTurno(t).plusHours(HORAS_TURNO - 1).minusMinutes(DURACION_MIN);
    }

    /** true si a esa hora el conductor puede empezar su refrigerio. */
    public static boolean puedeIniciar(LocalDateTime t) {
        return !t.isBefore(inicioVentana(t)) && !t.isAfter(limiteInicio(t));
    }

    /**
     * Hora máxima a la que una unidad que sale en {@code salida} debe estar de vuelta en el almacén, para
     * que su conductor alcance a comer dentro de su ventana. Si ya comió en este turno (o su ventana ya
     * pasó), el límite es la ventana del conductor del turno siguiente.
     */
    public static LocalDateTime limiteRetorno(LocalDateTime salida, boolean yaComioEnEsteTurno) {
        if (!yaComioEnEsteTurno && !salida.isAfter(limiteInicio(salida))) {
            return limiteInicio(salida);
        }
        LocalDateTime siguiente = inicioTurno(salida).plusHours(HORAS_TURNO);
        return limiteInicio(siguiente);
    }
}
