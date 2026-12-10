package com.paqrap.logistics.pedidos.service;

import com.paqrap.logistics.common.exception.BusinessException;
import com.paqrap.logistics.common.exception.ResourceNotFoundException;
import com.paqrap.logistics.pedidos.dto.ActualizarPedidoDTO;
import com.paqrap.logistics.pedidos.dto.CrearPedidoDTO;
import com.paqrap.logistics.pedidos.dto.PedidoDTO;
import com.paqrap.logistics.pedidos.dto.ResultadoCargaPedidosDTO;
import com.paqrap.logistics.pedidos.model.Cliente;
import com.paqrap.logistics.pedidos.model.ConfiguracionSemaforo;
import com.paqrap.logistics.pedidos.model.EstadoPedido;
import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.pedidos.repository.ClienteRepository;
import com.paqrap.logistics.pedidos.repository.PedidoRepository;
import com.paqrap.logistics.redvial.model.Ubicacion;
import com.paqrap.logistics.simulacion.model.CargadorArchivos;
import com.paqrap.logistics.simulacion.model.EstadoEjecucion;
import com.paqrap.logistics.simulacion.model.MotorSimulacion;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Servicio de negocio para la Gestión de Pedidos (RF-26 a RF-38).
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class PedidoService {

    private final PedidoRepository pedidoRepository;
    private final ClienteRepository clienteRepository;
    private final ConfiguracionSemaforo configuracionSemaforo;
    private final CargadorArchivos cargadorArchivos;
    private final MotorSimulacion motorSimulacion;

    /** Ids por consulta IN al cargar clientes (Postgres admite hasta 32 767 parámetros). */
    private static final int LOTE_CLIENTES = 1000;

    /** Avisa al motor cuando el pedido ya está confirmado en la BD, para que las unidades salgan de inmediato. */
    private void planificarAlConfirmar() {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            motorSimulacion.solicitarPlanificacion();
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                motorSimulacion.solicitarPlanificacion();
            }
        });
    }

    @PersistenceContext
    private EntityManager em;

    /**
     * Carga y persiste pedidos desde un archivo plano (RF-26, RF-64).
     */
    @Transactional
    public ResultadoCargaPedidosDTO cargarArchivoPedidos(String rutaArchivo) {
        LocalDateTime ahora = instanteActual();
        List<Pedido> leidos = cargadorArchivos.cargarPedidos(rutaArchivo, ahora);
        if (!motorSimulacion.esModoOperacion()) {
            List<PedidoDTO> registrados = guardarCargados(leidos, rutaArchivo).stream()
                    .map(this::mapearADTO).collect(Collectors.toList());
            return ResultadoCargaPedidosDTO.builder()
                    .registrados(registrados).registradosAhora(contarLineas(leidos)).build();
        }
        // Operación diaria: un pedido solo existe entre su registro y su plazo límite
        List<Pedido> vencidos = new ArrayList<>();
        List<Pedido> futuros = new ArrayList<>();
        List<Pedido> actuales = new ArrayList<>();
        for (Pedido p : leidos) {
            if (p.getPlazoLimiteEntrega() != null && !p.getPlazoLimiteEntrega().isAfter(ahora)) vencidos.add(p);
            else if (p.getFechaHoraRegistro() != null && p.getFechaHoraRegistro().isAfter(ahora)) futuros.add(p);
            else actuales.add(p);
        }
        List<PedidoDTO> registrados = guardarCargados(actuales, rutaArchivo).stream()
                .map(this::mapearADTO).collect(Collectors.toList());
        if (!actuales.isEmpty()) planificarAlConfirmar();
        // Los futuros se guardan ya en la BD como PROGRAMADO (sobreviven a un reinicio del backend) y el motor
        // los pasa a REGISTRADO a su hora de registro
        futuros.forEach(p -> p.setEstado(EstadoPedido.PROGRAMADO));
        motorSimulacion.programarPedidos(guardarCargados(futuros, rutaArchivo));
        log.info("Archivo {}: {} pedidos registrados ahora, {} programados a su hora, {} omitidos por vencidos",
                rutaArchivo, contarLineas(actuales), contarLineas(futuros), contarLineas(vencidos));
        return ResultadoCargaPedidosDTO.builder()
                .registrados(registrados)
                .registradosAhora(contarLineas(actuales))
                .programados(contarLineas(futuros))
                .omitidosVencidos(contarLineas(vencidos))
                .proximoProgramado(futuros.stream().map(Pedido::getFechaHoraRegistro).min(LocalDateTime::compareTo).orElse(null))
                .ultimoProgramado(futuros.stream().map(Pedido::getFechaHoraRegistro).max(LocalDateTime::compareTo).orElse(null))
                .build();
    }

    /** Líneas del archivo: las partes de un pedido dividido cuentan una vez. */
    private static int contarLineas(List<Pedido> pedidos) {
        return (int) pedidos.stream().map(p -> p.getCodigoPadre() != null ? p.getCodigoPadre() : p.getCodigo()).distinct().count();
    }

    /** Persiste pedidos leídos de un archivo (clientes por lote, criticidad evaluada) y devuelve los guardados. */
    private List<Pedido> guardarCargados(List<Pedido> cargados, String rutaArchivo) {
        if (cargados.isEmpty()) return new ArrayList<>();

        // Clientes: una consulta por lote de ids (no una por línea) y un único objeto por cliente.
        // Un archivo grande (miles de líneas) hacía una consulta + un save por pedido, lo que
        // tardaba minutos y se degradaba al crecer la sesión de Hibernate.
        List<String> idsClientes = cargados.stream()
                .map(Pedido::getCliente).filter(Objects::nonNull)
                .map(Cliente::getIdCliente).distinct().collect(Collectors.toList());
        Map<String, Cliente> clientes = new HashMap<>();
        for (int i = 0; i < idsClientes.size(); i += LOTE_CLIENTES) {
            List<String> lote = idsClientes.subList(i, Math.min(i + LOTE_CLIENTES, idsClientes.size()));
            clienteRepository.findAllById(lote).forEach(c -> clientes.put(c.getIdCliente(), c));
        }
        for (Pedido p : cargados) {
            Cliente c = p.getCliente();
            if (c != null) {
                Cliente conocido = clientes.get(c.getIdCliente());
                if (conocido == null) {
                    em.persist(c);
                    clientes.put(c.getIdCliente(), c);
                    conocido = c;
                }
                p.setCliente(conocido);
            }
            p.evaluarCriticidad(configuracionSemaforo, instanteActual());
        }
        List<Pedido> guardados = pedidoRepository.saveAll(cargados);
        log.info("Persistidos y procesados {} pedidos desde {}", guardados.size(), rutaArchivo);
        return guardados;
    }

    /**
     * Registra un nuevo pedido con validación exhaustiva y generación automática de metadatos (RF-26 a RF-32).
     */
    @Transactional
    public PedidoDTO registrarPedido(CrearPedidoDTO dto) {
        log.info("Registrando nuevo pedido para cliente: {}", dto.getIdCliente());

        // Validación de campos obligatorios (RF-26, RF-27, RF-28, RF-32)
        if (dto.getCantidadUnidades() <= 0) {
            throw new BusinessException("La cantidad solicitada debe ser un valor entero positivo mayor a cero");
        }
        if (dto.getDestinoX() < 0 || dto.getDestinoX() > 70 || dto.getDestinoY() < 0 || dto.getDestinoY() > 50) {
            throw new BusinessException("Las coordenadas de entrega deben estar dentro de la retícula vial (0 a 70 km, 0 a 50 km)");
        }

        // Obtener o registrar cliente
        Cliente cliente = clienteRepository.findByIdCliente(dto.getIdCliente())
                .orElseGet(() -> {
                    Cliente nuevo = Cliente.builder()
                            .idCliente(dto.getIdCliente())
                            .nombre(dto.getNombreCliente())
                            .ubicacionEntrega(new Ubicacion(dto.getDestinoX(), dto.getDestinoY()))
                            .build();
                    return clienteRepository.save(nuevo);
                });

        // Generar identificador único e irrepetible (RF-31)
        String codigo = "PED-" + System.currentTimeMillis() + "-" + UUID.randomUUID().toString().substring(0, 4).toUpperCase();
        LocalDateTime fechaRegistro = instanteActual(); // RF-29
        LocalDateTime plazoLimite = fechaRegistro.plusHours(dto.getTipoEntrega().getHorasPlazo()); // RF-30

        // Un pedido más grande que lo que lleva una unidad (24) se divide en partes, igual que al cargar un
        // archivo: si no, ningún vehículo podría llevarlo y nunca se planificaría (p. ej. 90 unidades)
        List<Pedido> partes = CargadorArchivos.crearPedidos(codigo, cliente, dto.getDestinoX(), dto.getDestinoY(),
                dto.getCantidadUnidades(), dto.getTipoEntrega(), fechaRegistro);
        partes.forEach(p -> p.evaluarCriticidad(configuracionSemaforo, fechaRegistro));
        List<Pedido> guardados = pedidoRepository.saveAll(partes);
        log.info("Pedido registrado con éxito con código: {} ({} parte(s))", codigo, guardados.size());
        planificarAlConfirmar();

        // Se responde con el pedido completo (código base y cantidad total), no con cada parte
        PedidoDTO respuesta = mapearADTO(guardados.get(0));
        respuesta.setCodigo(codigo);
        respuesta.setCantidadUnidades(dto.getCantidadUnidades());
        respuesta.setPlazoLimiteEntrega(plazoLimite);
        return respuesta;
    }

    @Transactional(readOnly = true)
    public PedidoDTO obtenerPedido(Long id) {
        Pedido pedido = pedidoRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Pedido", "id", id));
        return mapearADTO(pedido);
    }

    @Transactional(readOnly = true)
    public List<PedidoDTO> listarPedidos(String idCliente, EstadoPedido estado, LocalDate desde, LocalDate hasta) {
        return pedidoRepository.findAll().stream()
                .filter(p -> idCliente == null || (p.getCliente() != null && idCliente.equalsIgnoreCase(p.getCliente().getIdCliente())))
                .filter(p -> estado == null || p.getEstado() == estado)
                .filter(p -> {
                    if (p.getFechaHoraRegistro() == null) return true;
                    LocalDate f = p.getFechaHoraRegistro().toLocalDate();
                    boolean despues = (desde == null) || !f.isBefore(desde);
                    boolean antes = (hasta == null) || !f.isAfter(hasta);
                    return despues && antes;
                })
                .map(this::mapearADTO)
                .collect(Collectors.toList());
    }

    /**
     * Modifica cantidad, destino o tipo de entrega únicamente si el estado es REGISTRADO (RF-35).
     */
    @Transactional
    public PedidoDTO modificarPedido(Long id, ActualizarPedidoDTO dto) {
        Pedido pedido = pedidoRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Pedido", "id", id));

        if (!pedido.esModificable()) {
            throw new BusinessException("No se puede modificar un pedido posterior a su asignación a una ruta (Estado actual: "
                    + pedido.getEstado() + ")");
        }

        if (dto.getCantidadUnidades() != null) {
            if (dto.getCantidadUnidades() <= 0) {
                throw new BusinessException("La cantidad debe ser mayor a cero");
            }
            pedido.setCantidadUnidades(dto.getCantidadUnidades());
        }

        if (dto.getDestinoX() != null && dto.getDestinoY() != null) {
            pedido.setDestino(new Ubicacion(dto.getDestinoX(), dto.getDestinoY()));
        }

        if (dto.getTipoEntrega() != null) {
            pedido.setTipoEntrega(dto.getTipoEntrega());
            pedido.setPlazoLimiteEntrega(pedido.getFechaHoraRegistro().plusHours(dto.getTipoEntrega().getHorasPlazo()));
        }

        pedido.evaluarCriticidad(configuracionSemaforo);
        return mapearADTO(pedidoRepository.save(pedido));
    }

    /**
     * Cancela un pedido únicamente si está en estado REGISTRADO (RF-36).
     */
    @Transactional
    public void cancelarPedido(Long id) {
        Pedido pedido = pedidoRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Pedido", "id", id));

        if (!pedido.esModificable()) {
            throw new BusinessException("No se puede cancelar un pedido posterior a su asignación a una ruta (Estado: "
                    + pedido.getEstado() + ")");
        }

        pedido.cancelar();
        pedidoRepository.save(pedido);
        log.info("Pedido {} cancelado exitosamente.", pedido.getCodigo());
    }

    /**
     * Retorna el resumen del pedido antes de confirmar su registro (RF-38).
     */
    @Transactional(readOnly = true)
    public PedidoDTO obtenerResumenPedido(Long id) {
        return obtenerPedido(id);
    }

    /**
     * Obtiene pedidos pendientes ordenados de menor a mayor holgura (RF-04).
     */
    @Transactional(readOnly = true)
    public List<PedidoDTO> obtenerPedidosPendientesOrdenadosPorHolgura() {
        LocalDateTime ahora = instanteActual();
        return pedidoRepository.findByEstado(EstadoPedido.REGISTRADO).stream()
                .sorted(Comparator.comparing(p -> p.calcularHolgura(ahora)))
                .map(this::mapearADTO)
                .collect(Collectors.toList());
    }

    /**
     * Hora de la operación: la del reloj del motor si la operación diaria está en marcha; si no, la
     * hora actual de Lima. Antes se usaba la hora del servidor, que en Docker es UTC (5 h adelantada):
     * el pedido quedaba registrado "en el futuro" respecto del reloj del motor y su ruta no salía.
     */
    private LocalDateTime instanteActual() {
        EstadoEjecucion estado = motorSimulacion.getEstado();
        if (motorSimulacion.esModoOperacion()
                && (estado == EstadoEjecucion.EN_EJECUCION || estado == EstadoEjecucion.PAUSADA)
                && motorSimulacion.getReloj().getInstanteActual() != null) {
            return motorSimulacion.getReloj().getInstanteActual().truncatedTo(ChronoUnit.SECONDS);
        }
        return LocalDateTime.now(ZONA_LIMA).truncatedTo(ChronoUnit.SECONDS);
    }

    private static final ZoneId ZONA_LIMA = ZoneId.of("America/Lima");

    private PedidoDTO mapearADTO(Pedido p) {
        LocalDateTime ahora = instanteActual();
        Duration holgura = p.calcularHolgura(ahora);
        double holguraHoras = Math.round((holgura.toMinutes() / 60.0) * 10.0) / 10.0;

        return PedidoDTO.builder()
                .id(p.getId())
                .codigo(p.getCodigo())
                .clienteId(p.getCliente() != null ? p.getCliente().getIdCliente() : null)
                .nombreCliente(p.getCliente() != null ? p.getCliente().getNombre() : null)
                .destino(p.getDestino())
                .cantidadUnidades(p.getCantidadUnidades())
                .tipoEntrega(p.getTipoEntrega())
                .estado(p.getEstado())
                .nivelCriticidad(p.getNivelCriticidad())
                .fechaHoraRegistro(p.getFechaHoraRegistro())
                .plazoLimiteEntrega(p.getPlazoLimiteEntrega())
                .fechaHoraEntrega(p.getFechaHoraEntrega())
                .holguraHoras(holguraHoras)
                .unidadAsignadaId(p.getUnidadAsignadaId())
                .rutaAsignadaId(p.getRutaAsignadaId())
                .build();
    }
}
