package com.paqrap.logistics.almacen.controller;

import com.paqrap.logistics.simulacion.model.EstadoEjecucion;
import com.paqrap.logistics.simulacion.model.SimulacionSession;
import com.paqrap.logistics.simulacion.service.SimulacionSessionManager;
import org.springframework.web.bind.annotation.RequestHeader;

import com.paqrap.logistics.almacen.dto.AlmacenDTO;
import com.paqrap.logistics.almacen.dto.MovimientoInventarioDTO;
import com.paqrap.logistics.almacen.service.AlmacenService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDateTime;
import java.util.List;

@RestController
@RequestMapping({"/api/almacenes", "/almacenes"})
@RequiredArgsConstructor
@Tag(name = "Almacenes e Inventario", description = "Endpoints para stock de almacenes, recarga diaria y movimientos (RF-17 a RF-25)")
public class AlmacenController {

    private final AlmacenService almacenService;
    private final SimulacionSessionManager sessionManager;
    private final com.paqrap.logistics.simulacion.model.MotorSimulacion motor;

    @GetMapping
    @Operation(summary = "Listar almacenes con porcentaje de ocupación y alertas (RF-17, RF-18, RF-24, RF-25)")
    public ResponseEntity<List<AlmacenDTO>> listarAlmacenes(
            @RequestHeader(value = "X-Simulation-Session-Id", required = false) String sessionId) {
        // En una simulación (5D o colapso) el stock vive en la sesión del operario: baja con sus rutas
        SimulacionSession sesion = sessionManager.obtenerSesion(sessionId);
        if (sesion != null && sesion.getEstado() != EstadoEjecucion.CONFIGURADA && !sesion.getAlmacenesSesion().isEmpty()) {
            return ResponseEntity.ok(sesion.obtenerAlmacenesDTO());
        }
        // Operación: el planificador descuenta al confirmar la ruta; se muestra el stock físico, que baja
        // cuando el vehículo sale del almacén
        List<AlmacenDTO> lista = almacenService.listarAlmacenes();
        java.util.Map<String, Integer> pendientes = motor.getReservasSalida().pendientes(motor.getReloj().getInstanteActual());
        for (AlmacenDTO a : lista) {
            Integer extra = pendientes.get(a.getCodigo());
            if (extra == null || a.getStockActual() == null) continue;
            int stock = a.getStockActual() + extra;
            if (a.getCapacidadMaxima() != null && a.getCapacidadMaxima() > 0) {
                stock = Math.min(stock, a.getCapacidadMaxima());
                a.setPorcentajeOcupacion(Math.round(stock * 1000.0 / a.getCapacidadMaxima()) / 10.0);
            }
            a.setStockActual(stock);
        }
        return ResponseEntity.ok(lista);
    }

    @GetMapping("/{id}")
    @Operation(summary = "Consultar detalle de un almacén por código")
    public ResponseEntity<AlmacenDTO> obtenerAlmacen(@PathVariable String id) {
        return ResponseEntity.ok(almacenService.obtenerAlmacen(id));
    }

    @GetMapping("/{id}/historial")
    @Operation(summary = "Consultar historial de movimientos (últimos 5 días simulados por defecto, RF-23)")
    public ResponseEntity<List<MovimientoInventarioDTO>> obtenerHistorial(
            @PathVariable String id,
            @RequestParam(defaultValue = "5") int dias) {
        return ResponseEntity.ok(almacenService.obtenerHistorial(id, dias));
    }

    @PostMapping("/{id}/carga")
    @Operation(summary = "Carga manual de inventario validando no superar 1,000 unidades (RF-19)")
    public ResponseEntity<MovimientoInventarioDTO> cargarInventario(
            @PathVariable String id,
            @RequestParam int cantidad) {
        return ResponseEntity.ok(almacenService.cargarInventario(id, cantidad));
    }

    @PostMapping("/recarga-diaria")
    @Operation(summary = "Ejecutar recarga diaria de almacenes intermedios a 1,000 unidades (RF-20)")
    public ResponseEntity<Void> ejecutarRecargaDiaria(
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) LocalDateTime instante) {
        almacenService.ejecutarRecargaDiaria(instante);
        return ResponseEntity.ok().build();
    }
}
