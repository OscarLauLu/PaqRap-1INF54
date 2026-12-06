package com.paqrap.logistics.simulacion.model;

import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.pedidos.model.TipoEntrega;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Carga de pedidos para la prueba de Operación día a día (OpeDiaDia, 28-nov): pedidos de 90 y 70 unidades,
 * plazos de 36 h y 4 h, y archivo de la 2.ª ronda sin fecha (se registra al subirlo).
 */
class CargaPedidosOperacionTest {

    private static final LocalDateTime AHORA = LocalDateTime.of(2026, 12, 6, 15, 0);

    @TempDir
    Path dir;

    @Test
    void pedidoDe90SeDivideEnPartesQueUnaUnidadPuedeLlevar() {
        // 1.ª ronda: "Ubicación 69,49. Cliente c9999. Cantidad 90. Plazo 36"
        List<Pedido> partes = CargadorArchivos.crearPedidos("PED-1", null, 69, 49, 90, TipoEntrega.REGULAR_36H, AHORA);
        assertEquals(List.of(24, 24, 24, 18), partes.stream().map(Pedido::getCantidadUnidades).toList());
        assertEquals(List.of("PED-1-SUB1", "PED-1-SUB2", "PED-1-SUB3", "PED-1-SUB4"),
                partes.stream().map(Pedido::getCodigo).toList());
        assertTrue(partes.stream().allMatch(p -> "PED-1".equals(p.getCodigoPadre())));
        assertTrue(partes.stream().allMatch(p -> AHORA.plusHours(36).equals(p.getPlazoLimiteEntrega())));
    }

    @Test
    void pedidoQueCabeEnUnaUnidadNoSeDivide() {
        List<Pedido> partes = CargadorArchivos.crearPedidos("PED-2", null, 5, 5, 24, TipoEntrega.PRIORIZADA_4H, AHORA);
        assertEquals(1, partes.size());
        assertEquals("PED-2", partes.get(0).getCodigo());
        assertNull(partes.get(0).getCodigoPadre());
    }

    @Test
    void archivoSinFechaSeRegistraALaHoraDeLaCarga() throws Exception {
        // 2.ª ronda: "Ubicación 01,49. Cliente c9999. Cantidad 70. Plazo 4" → 24 + 24 + 22, vence 4 h después
        Path archivo = dir.resolve("opediadia.ronda2.txt");
        Files.writeString(archivo, "01,49,c9999,70,4\n02,49,c9998,70,4\n");
        List<Pedido> pedidos = new CargadorArchivos().cargarPedidos(archivo.toString(), AHORA);
        assertEquals(6, pedidos.size());
        assertEquals(List.of(24, 24, 22), pedidos.subList(0, 3).stream().map(Pedido::getCantidadUnidades).toList());
        assertTrue(pedidos.stream().allMatch(p -> AHORA.equals(p.getFechaHoraRegistro())));
        assertTrue(pedidos.stream().allMatch(p -> AHORA.plusHours(4).equals(p.getPlazoLimiteEntrega())));
        assertEquals(TipoEntrega.PRIORIZADA_4H, pedidos.get(0).getTipoEntrega());
    }

    @Test
    void archivoConFechaUsaElMesDelNombreYMezclaLineasSinFecha() throws Exception {
        Path archivo = dir.resolve("ventas.202612.txt");
        Files.writeString(archivo, "01d00h01m:55,19,c5946,03,36\n07d10h30m:12,14,c5104,06,08\n03,49,c9997,5,4\n");
        List<Pedido> pedidos = new CargadorArchivos().cargarPedidos(archivo.toString(), AHORA);
        assertEquals(3, pedidos.size());
        assertEquals(LocalDateTime.of(2026, 12, 1, 0, 1), pedidos.get(0).getFechaHoraRegistro());
        assertEquals(LocalDateTime.of(2026, 12, 7, 10, 30), pedidos.get(1).getFechaHoraRegistro());
        assertEquals(AHORA, pedidos.get(2).getFechaHoraRegistro());
    }

    @Test
    void sinHoraDeCargaLasLineasSinFechaSeOmiten() throws Exception {
        // Las simulaciones leen el archivo sin "hora de carga": una línea sin fecha no tiene cuándo entrar
        Path archivo = dir.resolve("ventas.202612.txt");
        Files.writeString(archivo, "01d00h01m:55,19,c5946,03,36\n03,49,c9997,5,4\n");
        assertEquals(1, new CargadorArchivos().cargarPedidos(archivo.toString()).size());
    }
}
