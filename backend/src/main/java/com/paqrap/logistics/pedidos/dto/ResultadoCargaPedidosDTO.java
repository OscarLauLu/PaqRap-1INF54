package com.paqrap.logistics.pedidos.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.List;

/**
 * Resultado de cargar un archivo de pedidos desde Registro. En la operación diaria un pedido solo existe
 * entre su hora de registro y su plazo límite, así que el archivo se reparte en tres grupos:
 * los que ya están en su ventana (se registran ahora), los futuros (entran a su hora) y los vencidos (se omiten).
 * Cantidades en líneas del archivo (un pedido grande dividido en partes cuenta una vez).
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ResultadoCargaPedidosDTO {

    /** Pedidos registrados ahora (partes incluidas). */
    private List<PedidoDTO> registrados;
    /** Líneas del archivo registradas ahora. */
    private int registradosAhora;
    /** Líneas que entrarán a su hora de registro. */
    private int programados;
    /** Líneas omitidas porque su plazo límite ya pasó. */
    private int omitidosVencidos;
    /** Hora de registro del próximo pedido programado (null si no hay). */
    private LocalDateTime proximoProgramado;
    /** Hora de registro del último pedido programado (null si no hay). */
    private LocalDateTime ultimoProgramado;
}
