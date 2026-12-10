package com.paqrap.logistics.flota.model;

import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Refrigerio escalonado de los 28 autos (turno 07:00-15:00): comen por grupos de una hora desde las 08:00 y
 * nunca hay más de 6 comiendo a la vez, ni siquiera si la operación arranca a mitad del turno.
 */
class RefrigerioEscalonadoTest {

    private static final TipoVehiculo AUTO = TipoVehiculo.builder()
            .codigo("TA").nombre("Auto").capacidadMaxima(24).velocidadPromedioKmH(40).costoPorKm(8).build();

    private static List<UnidadTransporte> autos() {
        List<UnidadTransporte> flota = new ArrayList<>();
        for (int i = 1; i <= 28; i++) {
            flota.add(UnidadTransporte.builder().codigo(String.format("TA%02d", i)).tipo(AUTO)
                    .estadoOperativo(EstadoOperativo.DISPONIBLE).build());
        }
        return flota;
    }

    private static long comiendo(List<UnidadTransporte> flota) {
        return flota.stream().filter(u -> u.getEstadoOperativo() == EstadoOperativo.EN_REFRIGERIO).count();
    }

    @Test
    void enLaMananaComenPorGruposYQuedanAlMenos22AutosDisponibles() {
        List<UnidadTransporte> flota = autos();
        ControlRefrigerios control = new ControlRefrigerios();
        List<String> primerGrupo = new ArrayList<>();
        for (LocalDateTime t = LocalDateTime.of(2026, 12, 10, 7, 0); t.getHour() < 15; t = t.plusMinutes(1)) {
            control.avanzar(flota, u -> null, t);
            assertTrue(comiendo(flota) <= 6, "a las " + t.toLocalTime() + " comen " + comiendo(flota));
            if (t.getHour() == 8 && t.getMinute() == 0) {
                primerGrupo = flota.stream().filter(u -> u.getEstadoOperativo() == EstadoOperativo.EN_REFRIGERIO)
                        .map(UnidadTransporte::getCodigo).collect(Collectors.toList());
            }
            if (t.getHour() == 7) assertEquals(0, comiendo(flota), "nadie come en la primera hora del turno");
        }
        assertEquals(List.of("TA01", "TA06", "TA11", "TA16", "TA21", "TA26"), primerGrupo);
        // Al terminar el turno los 28 conductores comieron
        LocalDateTime cualquiera = LocalDateTime.of(2026, 12, 10, 14, 0);
        assertTrue(flota.stream().allMatch(u -> control.comioEnTurno(u.getCodigo(), cualquiera)));
    }

    @Test
    void siLaOperacionArrancaAMitadDeTurnoNoSeJuntanLosGrupos() {
        List<UnidadTransporte> flota = autos();
        ControlRefrigerios control = new ControlRefrigerios();
        // A las 10:30 ya pasaron las horas de los grupos de 08:00, 09:00 y 10:00 (17 autos): solo 6 comen a la vez
        control.avanzar(flota, u -> null, LocalDateTime.of(2026, 12, 10, 10, 30));
        assertEquals(6, comiendo(flota));
    }
}
