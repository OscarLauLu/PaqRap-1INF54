package com.paqrap.logistics.flota.model;

import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Refrigerio por unidad (RF-44): 60 min, al menos 1 h después del inicio del turno y terminando al menos
 * 1 h antes del cambio (turnos de 8 h a las 07:00, 15:00 y 23:00). Solo en el almacén y sin entregas pendientes.
 */
class RefrigerioTest {

    private static final LocalDateTime DIA = LocalDateTime.of(2026, 12, 12, 0, 0);

    private static UnidadTransporte unidad(String codigo, EstadoOperativo estado) {
        return UnidadTransporte.builder().codigo(codigo).estadoOperativo(estado).build();
    }

    @Test
    void ventanaDelTurnoMananaVaDe0800a1300() {
        LocalDateTime t = DIA.withHour(10);
        assertEquals(DIA.withHour(7), VentanaRefrigerio.inicioTurno(t));
        assertEquals(DIA.withHour(8), VentanaRefrigerio.inicioVentana(t));
        assertEquals(DIA.withHour(13), VentanaRefrigerio.limiteInicio(t));   // termina 14:00, 1 h antes de las 15:00
        assertFalse(VentanaRefrigerio.puedeIniciar(DIA.withHour(7).withMinute(59)));
        assertTrue(VentanaRefrigerio.puedeIniciar(DIA.withHour(8)));
        assertTrue(VentanaRefrigerio.puedeIniciar(DIA.withHour(13)));
        assertFalse(VentanaRefrigerio.puedeIniciar(DIA.withHour(13).withMinute(1)));
    }

    @Test
    void turnoNocheCruzaLaMedianoche() {
        LocalDateTime madrugada = DIA.withHour(2);
        assertEquals(DIA.minusDays(1).withHour(23), VentanaRefrigerio.inicioTurno(madrugada));
        assertEquals(DIA.withHour(0), VentanaRefrigerio.inicioVentana(madrugada));
        assertEquals(DIA.withHour(5), VentanaRefrigerio.limiteInicio(madrugada));
        assertEquals(VentanaRefrigerio.claveTurno(DIA.minusDays(1).withHour(23).withMinute(30)),
                VentanaRefrigerio.claveTurno(madrugada), "23:30 y 02:00 son el mismo turno");
    }

    @Test
    void limiteDeRetornoObligaAVolverAComer() {
        // Sale 09:00 sin haber comido: debe volver a más tardar a las 13:00
        assertEquals(DIA.withHour(13), VentanaRefrigerio.limiteRetorno(DIA.withHour(9), false));
        // Ya comió: el límite es la ventana del conductor de la tarde (15:00 + 6 h = 21:00)
        assertEquals(DIA.withHour(21), VentanaRefrigerio.limiteRetorno(DIA.withHour(9), true));
    }

    @Test
    void unidadLibreEnElAlmacenComeUnaVezPorTurno() {
        ControlRefrigerios control = new ControlRefrigerios();
        UnidadTransporte u = unidad("A001", EstadoOperativo.DISPONIBLE);

        // 07:30: aún no se abre su ventana
        assertTrue(control.avanzar(List.of(u), c -> null, DIA.withHour(7).withMinute(30)).isEmpty());
        assertEquals(EstadoOperativo.DISPONIBLE, u.getEstadoOperativo());

        // 08:00: libre en el almacén, come 60 min
        List<ControlRefrigerios.Cambio> cambios = control.avanzar(List.of(u), c -> null, DIA.withHour(8));
        assertEquals(1, cambios.size());
        assertEquals(EstadoOperativo.EN_REFRIGERIO, u.getEstadoOperativo());
        assertEquals(DIA.withHour(9), control.finRefrigerio("A001"));

        // 09:00: termina y queda libre; no vuelve a comer en el mismo turno
        control.avanzar(List.of(u), c -> null, DIA.withHour(9));
        assertEquals(EstadoOperativo.DISPONIBLE, u.getEstadoOperativo());
        assertTrue(control.avanzar(List.of(u), c -> null, DIA.withHour(11)).isEmpty());

        // 16:00: el conductor de la tarde también come
        control.avanzar(List.of(u), c -> null, DIA.withHour(16));
        assertEquals(EstadoOperativo.EN_REFRIGERIO, u.getEstadoOperativo());
    }

    @Test
    void mientrasRepartePuedeComerSoloAlVolver() {
        ControlRefrigerios control = new ControlRefrigerios();
        UnidadTransporte u = unidad("M001", EstadoOperativo.EN_RUTA);
        assertTrue(control.avanzar(List.of(u), c -> DIA.withHour(8), DIA.withHour(10)).isEmpty(),
                "en ruta no hay pausa");
        assertEquals(EstadoOperativo.EN_RUTA, u.getEstadoOperativo());

        // Vuelve libre a las 11:00, con su siguiente ruta a las 11:30: no le alcanza la hora, no come aún
        u.setEstadoOperativo(EstadoOperativo.DISPONIBLE);
        assertTrue(control.avanzar(List.of(u), c -> DIA.withHour(11).withMinute(30), DIA.withHour(11)).isEmpty());

        // Siguiente ruta a las 12:00 (el planificador le dejó la hora): come y luego sale EN_RUTA
        control.avanzar(List.of(u), c -> DIA.withHour(12), DIA.withHour(11));
        assertEquals(EstadoOperativo.EN_REFRIGERIO, u.getEstadoOperativo());
        control.avanzar(List.of(u), c -> DIA.withHour(12), DIA.withHour(12));
        assertEquals(EstadoOperativo.EN_RUTA, u.getEstadoOperativo());
    }

    @Test
    void unidadAveriadaNoCome() {
        ControlRefrigerios control = new ControlRefrigerios();
        UnidadTransporte u = unidad("B001", EstadoOperativo.AVERIADA);
        assertTrue(control.avanzar(List.of(u), c -> null, DIA.withHour(9)).isEmpty());
        assertEquals(EstadoOperativo.AVERIADA, u.getEstadoOperativo());
    }

    @Test
    void refrigeriosEscalonadosPorGrupoDeUnidad() {
        // Turno 07:00: grupos a las 08:00, 09:00, 10:00, 11:00 y 12:00; TA06 vuelve al primer grupo
        assertEquals(DIA.withHour(8), VentanaRefrigerio.inicioVentana("TA01", DIA.withHour(10)));
        assertEquals(DIA.withHour(9), VentanaRefrigerio.inicioVentana("TM02", DIA.withHour(10)));
        assertEquals(DIA.withHour(12), VentanaRefrigerio.inicioVentana("TB05", DIA.withHour(10)));
        assertEquals(DIA.withHour(8), VentanaRefrigerio.inicioVentana("TA06", DIA.withHour(10)));
        // Turno 23:00: el grupo 3 come desde las 02:00 del día siguiente
        assertEquals(DIA.withHour(2), VentanaRefrigerio.inicioVentana("TA03", DIA.withHour(1)));
        // El último grupo conserva una hora de margen: puede empezar hasta las 13:00 (termina 14:00)
        assertFalse(VentanaRefrigerio.puedeIniciar("TA05", DIA.withHour(11).withMinute(59)));
        assertTrue(VentanaRefrigerio.puedeIniciar("TA05", DIA.withHour(12)));
        assertTrue(VentanaRefrigerio.puedeIniciar("TA05", DIA.withHour(13)));
        assertFalse(VentanaRefrigerio.puedeIniciar("TA05", DIA.withHour(13).withMinute(1)));
    }

    @Test
    void laFlotaNoComeTodaALaVez() {
        ControlRefrigerios control = new ControlRefrigerios();
        List<UnidadTransporte> flota = new java.util.ArrayList<>();
        for (int i = 1; i <= 10; i++) flota.add(unidad(String.format("TA%02d", i), EstadoOperativo.DISPONIBLE));

        // 08:00: solo el grupo 1 (TA01 y TA06)
        List<ControlRefrigerios.Cambio> a8 = control.avanzar(flota, c -> null, DIA.withHour(8));
        assertEquals(List.of("TA01", "TA06"), a8.stream().map(c -> c.unidad().getCodigo()).toList());
        // 09:00: termina el grupo 1 y empieza el grupo 2 (TA02 y TA07)
        List<ControlRefrigerios.Cambio> a9 = control.avanzar(flota, c -> null, DIA.withHour(9));
        assertEquals(List.of("TA02", "TA07"), a9.stream().filter(ControlRefrigerios.Cambio::inicio)
                .map(c -> c.unidad().getCodigo()).toList());
        assertEquals(2, flota.stream().filter(u -> u.getEstadoOperativo() == EstadoOperativo.EN_REFRIGERIO).count());
    }
}
