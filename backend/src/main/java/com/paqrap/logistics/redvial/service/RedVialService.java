package com.paqrap.logistics.redvial.service;

import com.paqrap.logistics.redvial.dto.CrearBloqueoManualDTO;
import com.paqrap.logistics.redvial.model.Bloqueo;
import com.paqrap.logistics.redvial.model.Nodo;
import com.paqrap.logistics.redvial.model.RedVial;
import com.paqrap.logistics.redvial.model.Tramo;
import com.paqrap.logistics.redvial.repository.BloqueoRepository;
import com.paqrap.logistics.simulacion.model.CargadorArchivos;
import com.paqrap.logistics.simulacion.model.MotorSimulacion;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

@Slf4j
@Service
@RequiredArgsConstructor
public class RedVialService {

    private final RedVial redVial;
    private final BloqueoRepository bloqueoRepository;
    private final CargadorArchivos cargadorArchivos;
    private final MotorSimulacion motorSimulacion;

    public Nodo obtenerNodo(int x, int y) {
        if (x < 0 || x > 70 || y < 0 || y > 50) {
            throw new IllegalArgumentException("Coordenadas (" + x + "," + y + ") fuera del rango de la retícula 70x50 km.");
        }
        return redVial.obtenerNodo(x, y);
    }

    public double calcularDistancia(int x1, int y1, int x2, int y2) {
        if (x1 < 0 || x1 > 70 || y1 < 0 || y1 > 50 || x2 < 0 || x2 > 70 || y2 < 0 || y2 > 50) {
            throw new IllegalArgumentException("Coordenadas fuera del rango permitido de la retícula (0..70, 0..50).");
        }
        Nodo o = redVial.obtenerNodo(x1, y1);
        Nodo d = redVial.obtenerNodo(x2, y2);
        return redVial.calcularDistancia(o, d);
    }

    public List<Tramo> calcularRutaMinima(int x1, int y1, int x2, int y2, LocalDateTime instante) {
        if (x1 < 0 || x1 > 70 || y1 < 0 || y1 > 50 || x2 < 0 || x2 > 70 || y2 < 0 || y2 > 50) {
            throw new IllegalArgumentException("Coordenadas fuera del rango permitido de la retícula (0..70, 0..50).");
        }
        Nodo o = redVial.obtenerNodo(x1, y1);
        Nodo d = redVial.obtenerNodo(x2, y2);
        return redVial.calcularRutaMinima(o, d, instante != null ? instante : LocalDateTime.now());
    }

    /**
     * Camino calle por calle entre dos puntos que NUNCA atraviesa un bloqueo vigente en {@code instante}
     * (lista de nodos en orden, desde el origen hasta el destino).
     * <p>
     * A diferencia de {@link #calcularRutaMinima}, no tiene "plan B": si los bloqueos no dejan pasar,
     * devuelve una lista vacía en vez de una ruta recta que cruza el bloqueo. Lo usa el camino que
     * se dibuja en el mapa ({@code CaminoRuta}).
     */
    public List<Nodo> caminoLibre(int x1, int y1, int x2, int y2, LocalDateTime instante) {
        if (x1 < 0 || x1 > 70 || y1 < 0 || y1 > 50 || x2 < 0 || x2 > 70 || y2 < 0 || y2 > 50) {
            throw new IllegalArgumentException("Coordenadas fuera del rango permitido de la retícula (0..70, 0..50).");
        }
        Nodo o = redVial.obtenerNodo(x1, y1);
        Nodo d = redVial.obtenerNodo(x2, y2);
        return redVial.caminoMinimoNodos(o, d, instante != null ? instante : LocalDateTime.now());
    }

    public List<Bloqueo> listarBloqueosActivos() {
        return bloqueoRepository.findByActivoTrue();
    }

    public List<Bloqueo> listarTodosBloqueos() {
        return bloqueoRepository.findAll();
    }

    /**
     * Carga y activa el archivo mensual de bloqueos (aaaamm.bloqueadas) (RF-11).
     */
    @Transactional
    public List<Bloqueo> cargarArchivoBloqueos(String rutaArchivo) {
        List<Bloqueo> cargados = cargadorArchivos.cargarBloqueos(rutaArchivo);
        if (motorSimulacion.esModoOperacion()) {
            return programarEnOperacion(cargados, rutaArchivo);
        }
        for (Bloqueo b : cargados) {
            if (b.estaVigente(LocalDateTime.now())) {
                b.activar();
                redVial.aplicarBloqueo(b);
            }
        }
        bloqueoRepository.saveAll(cargados);
        log.info("Persistidos y procesados {} bloqueos viales desde {}", cargados.size(), rutaArchivo);
        return cargados;
    }

    /**
     * Registra manualmente un bloqueo individual (a diferencia de la carga masiva por
     * archivo mensual). Distinto flujo en el frontend: "Registro manual" vs "Subir archivo".
     */
    @Transactional
    public Bloqueo registrarBloqueoManual(CrearBloqueoManualDTO dto) {
        Bloqueo bloqueo = Bloqueo.builder()
                .codigo("BLOQ-MAN-" + UUID.randomUUID().toString().substring(0, 8))
                .fechaHoraInicio(dto.getFechaHoraInicio())
                .fechaHoraFin(dto.getFechaHoraFin())
                .coordenadasNodos(dto.getCoordenadasNodos())
                .archivoOrigen("MANUAL")
                .activo(false)
                .build();

        if (motorSimulacion.esModoOperacion()) {
            List<Bloqueo> programado = programarEnOperacion(List.of(bloqueo), "MANUAL");
            if (programado.isEmpty()) {
                throw new com.paqrap.logistics.common.exception.BusinessException(
                        "El bloqueo ya terminó (" + bloqueo.getFechaHoraFin() + "): no afecta a la operación.");
            }
            return programado.get(0);
        }
        bloqueoRepository.save(bloqueo);
        if (bloqueo.estaVigente(LocalDateTime.now())) {
            bloqueo.activar();
            redVial.aplicarBloqueo(bloqueo);
            bloqueoRepository.save(bloqueo);
        }
        log.info("Bloqueo manual registrado: {}", bloqueo.getCodigo());
        return bloqueo;
    }

    /**
     * Operación diaria: los bloqueos que ya terminaron se omiten (no afectan a la operación ni deben verse en
     * el mapa). Los demás se guardan inactivos y el motor los activa a su hora de inicio (replanificando las
     * rutas que los cruzan) y los desactiva al terminar; el ruteo respeta su ventana desde ya.
     */
    private List<Bloqueo> programarEnOperacion(List<Bloqueo> cargados, String origen) {
        LocalDateTime ahora = motorSimulacion.instanteOperacion();
        List<Bloqueo> vigentes = cargados.stream()
                .filter(b -> b.getFechaHoraFin() != null && b.getFechaHoraFin().isAfter(ahora))
                .peek(Bloqueo::desactivar)
                .toList();
        List<Bloqueo> guardados = bloqueoRepository.saveAll(vigentes);
        motorSimulacion.programarBloqueos(guardados);
        log.info("Operación diaria: {} bloqueos programados desde {} ({} omitidos porque ya terminaron)",
                guardados.size(), origen, cargados.size() - vigentes.size());
        return guardados;
    }
}
