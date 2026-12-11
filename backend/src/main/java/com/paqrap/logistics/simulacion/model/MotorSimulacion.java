package com.paqrap.logistics.simulacion.model;

import com.paqrap.logistics.almacen.model.AlmacenIntermedio;
import com.paqrap.logistics.almacen.repository.AlmacenRepository;
import com.paqrap.logistics.flota.model.Averia;
import com.paqrap.logistics.flota.model.EstadoOperativo;
import com.paqrap.logistics.flota.model.UnidadTransporte;
import com.paqrap.logistics.flota.repository.AveriaRepository;
import com.paqrap.logistics.flota.repository.UnidadTransporteRepository;
import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.pedidos.repository.PedidoRepository;
import com.paqrap.logistics.planificacion.model.Planificador;
import com.paqrap.logistics.planificacion.model.Ruta;
import com.paqrap.logistics.planificacion.model.EstadoRuta;
import com.paqrap.logistics.redvial.model.Bloqueo;
import com.paqrap.logistics.redvial.repository.BloqueoRepository;
import com.paqrap.logistics.simulacion.repository.ResultadoSimulacionRepository;
import lombok.Getter;
import lombok.RequiredArgsConstructor;
import lombok.Setter;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Motor central de simulación de operaciones logísticas (RF-64 a RF-75).
 * Gobierna el avance del reloj simulado, procesamiento de eventos programados,
 * ejecución de ciclos de planificación y detección de colapso logístico.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class MotorSimulacion {

    @Getter
    @Setter
    private EstadoEjecucion estado = EstadoEjecucion.CONFIGURADA;

    @Getter
    private final RelojSimulado reloj;
    private final Planificador planificador;
    private final CargadorArchivos cargadorArchivos;
    private final PedidoRepository pedidoRepository;
    private final com.paqrap.logistics.pedidos.repository.ClienteRepository clienteRepository;
    private final UnidadTransporteRepository unidadRepository;
    private final AlmacenRepository almacenRepository;
    private final BloqueoRepository bloqueoRepository;
    private final AveriaRepository averiaRepository;
    private final com.paqrap.logistics.planificacion.repository.RutaRepository rutaRepository;
    private final ResultadoSimulacionRepository resultadoRepository;
    private final org.springframework.transaction.support.TransactionTemplate transactionTemplate;
    private final com.paqrap.logistics.flota.service.PlanMantenimientoService planMantenimiento;
    private final com.paqrap.logistics.planificacion.repository.ParadaRutaRepository paradaRutaRepository;
    private final com.paqrap.logistics.planificacion.service.RegistroRescates registroRescates;
    private final com.paqrap.logistics.redvial.model.RedVial redVial;


    /** Unidades puestas en EN_MANTENIMIENTO por el plan preventivo (para devolverlas a DISPONIBLE). */
    private final java.util.Set<String> enMantenimientoPorPlan = java.util.concurrent.ConcurrentHashMap.newKeySet();

    @Getter
    private ParametrosSimulacion parametros;

    private ScheduledExecutorService executorService;
    @Getter @Setter
    private volatile List<Pedido> pedidosProgramados = new ArrayList<>();
    @Getter @Setter
    private volatile List<Bloqueo> bloqueosProgramados = new ArrayList<>();
    /**
     * Protege las colas de pedidos y bloqueos programados: el ciclo del motor las recorre cada 0,5 s y
     * Registro (otro hilo, una petición HTTP) les agrega lo cargado desde un archivo. Quien agrega arma una
     * lista nueva y cambia la referencia; quien recorre usa la que tenía.
     */
    private final Object lockProgramados = new Object();
    /** Bloqueos registrados desde Registro: sobreviven a un reinicio de la operación (el archivo mensual se recarga). */
    private volatile List<Bloqueo> bloqueosDeRegistro = new ArrayList<>();
    @Getter @Setter
    private List<Averia> averiasProgramadas = new ArrayList<>();

    // Métricas acumuladas en tiempo real
    @Getter
    private int totalPedidosIngresados = 0;
    @Getter
    private int pedidosEnPlazo = 0;
    @Getter
    private int pedidosTarde = 0;
    private double costoAuto = 0.0;
    private double costoMoto = 0.0;
    private double costoBici = 0.0;
    @Getter
    private int entregasAuto = 0;
    @Getter
    private int entregasMoto = 0;
    @Getter
    private int entregasBici = 0;
    @Getter
    private int bloqueosOcurridos = 0;
    @Getter
    private int averiasOcurridas = 0;

    public double getCostoAuto() { return costoAuto; }
    public double getCostoMoto() { return costoMoto; }
    public double getCostoBici() { return costoBici; }
    public double getCostoAcumuladoTotal() { return costoAuto + costoMoto + costoBici; }

    @Getter
    private TipoEscenario escenarioActual;

    @Getter
    private LocalDateTime instanteColapsoDetectado;
    @Getter
    private Integer volumenPedidosColapsoDetectado;

    private LocalDateTime instanteInicioEjecucionReal;

    // Modo de esta instancia del backend: OPERACION (operación día a día, siempre encendida)
    // o SIMULACION (5D y colapso). Se define con la variable PAQRAP_MODO en docker-compose.
    // Por defecto SIMULACION, para que fuera de Docker todo funcione como antes.
    @Value("${paqrap.modo:SIMULACION}")
    private String modo;

    // Último bloque de tiempo simulado en el que se planificó: evita planificar muchas veces dentro
    // del mismo minuto en tiempo real (a 1x, el minuto 0 dura 60 s y el ciclo pasa por él 120 veces)
    private LocalDateTime ultimaHoraPlanificada;
    /** Entró un pedido: se planifica en el siguiente paso, sin esperar al próximo bloque */
    private volatile boolean planificacionPendiente;

    /** Operación diaria: pide planificar apenas se registra un pedido. */
    public void solicitarPlanificacion() {
        planificacionPendiente = true;
    }
    @Getter
    private double factorBase = 1.0;

    /** Día de la última recarga de los almacenes intermedios (la recarga ocurre una vez por día). */
    private java.time.LocalDate ultimaFechaRecarga;

    /** Avisos breves para el mapa (averías, rescates, bloqueos, planificación...). */
    @Getter
    private final RegistroEventos eventos = new RegistroEventos();
    /** Pedidos ya avisados por haber superado su plazo (se avisa una sola vez por pedido). */
    private final java.util.Set<String> pedidosAvisadosFueraDePlazo = java.util.concurrent.ConcurrentHashMap.newKeySet();
    /** Averías ya avisadas en el mapa. */
    private final java.util.Set<String> averiasAvisadas = java.util.concurrent.ConcurrentHashMap.newKeySet();
    /** Refrigerio de cada conductor (RF-44): solo en el almacén, sin entregas pendientes. */
    @Getter
    private final com.paqrap.logistics.flota.model.ControlRefrigerios refrigerios = new com.paqrap.logistics.flota.model.ControlRefrigerios();
    private final HistorialAverias historialAverias = new HistorialAverias();
    /** Carga reservada en intermedios por rutas que aún no salen: el stock visible baja al partir el vehículo */
    @Getter
    private final ReservasSalida reservasSalida = new ReservasSalida();

    public boolean esModoOperacion() {
        return "OPERACION".equalsIgnoreCase(modo);
    }

    /**
     * Operación diaria: deja pedidos cargados desde Registro (archivo) para que entren al sistema
     * exactamente a su hora de registro, como si el cliente los hiciera en ese momento.
     */
    public void programarPedidos(List<Pedido> pedidos) {
        if (pedidos == null || pedidos.isEmpty()) return;
        synchronized (lockProgramados) {
            List<Pedido> cola = new ArrayList<>(pedidosProgramados);
            cola.addAll(pedidos);
            pedidosProgramados = cola;
        }
        log.info("Operación diaria: {} pedidos programados para entrar a su hora de registro", pedidos.size());
    }

    /**
     * Hora de la operación diaria: la del reloj del motor si está corriendo (o en pausa); si no, la del
     * servidor (zona de Lima), que es la misma que tomará el reloj al arrancar.
     */
    public LocalDateTime instanteOperacion() {
        if ((estado == EstadoEjecucion.EN_EJECUCION || estado == EstadoEjecucion.PAUSADA) && reloj.getInstanteActual() != null) {
            return reloj.getInstanteActual();
        }
        return LocalDateTime.now(java.time.ZoneId.of("America/Lima"));
    }

    /**
     * Operación diaria, al arrancar: los pedidos que quedaron PROGRAMADO en la BD (cargados desde un archivo
     * antes de un reinicio) vuelven a la cola para entrar a su hora; los que ya vencieron se cancelan.
     */
    private void recuperarPedidosProgramados(LocalDateTime ahora) {
        try {
            List<Pedido> recuperados = new ArrayList<>();
            transactionTemplate.executeWithoutResult(st -> {
                for (Pedido p : pedidoRepository.findByEstado(com.paqrap.logistics.pedidos.model.EstadoPedido.PROGRAMADO)) {
                    if (p.getPlazoLimiteEntrega() != null && !p.getPlazoLimiteEntrega().isAfter(ahora)) {
                        p.setEstado(com.paqrap.logistics.pedidos.model.EstadoPedido.CANCELADO);
                        pedidoRepository.save(p);
                    } else {
                        recuperados.add(p);
                    }
                }
            });
            synchronized (lockProgramados) {
                java.util.Set<Long> ya = new java.util.HashSet<>();
                pedidosProgramados.forEach(p -> { if (p.getId() != null) ya.add(p.getId()); });
                List<Pedido> cola = new ArrayList<>(pedidosProgramados);
                recuperados.stream().filter(p -> !ya.contains(p.getId())).forEach(cola::add);
                pedidosProgramados = cola;
            }
            log.info("Operación diaria: {} pedidos programados recuperados de la BD", recuperados.size());
        } catch (Exception e) {
            log.warn("No se pudieron recuperar los pedidos programados: {}", e.getMessage());
        }
    }

    /** Identifica un bloqueo por su ventana y sus nodos, para no cargarlo dos veces. */
    private static String claveBloqueo(Bloqueo b) {
        return b.getFechaHoraInicio() + "|" + b.getFechaHoraFin() + "|"
                + (b.getCoordenadasNodos() != null ? b.getCoordenadasNodos().replace(" ", "") : "");
    }

    /** Pedidos cargados para más tarde que aún no llegan a su hora de registro. */
    public List<Pedido> pedidosPorLlegar() {
        return List.copyOf(pedidosProgramados);
    }

    /**
     * Operación diaria: bloqueos registrados desde Registro (archivo o formulario). El motor los activa al
     * empezar (replanificando las rutas que los cruzan) y los desactiva al terminar, igual que los del
     * archivo mensual de la municipalidad.
     */
    public void programarBloqueos(List<Bloqueo> bloqueos) {
        if (bloqueos == null || bloqueos.isEmpty()) return;
        bloqueos.forEach(redVial::aplicarBloqueo);   // el ruteo respeta su ventana de tiempo
        synchronized (lockProgramados) {
            List<Bloqueo> cola = new ArrayList<>(bloqueosProgramados);
            cola.addAll(bloqueos);
            bloqueosProgramados = cola;
            List<Bloqueo> deRegistro = new ArrayList<>(bloqueosDeRegistro);
            deRegistro.addAll(bloqueos);
            bloqueosDeRegistro = deRegistro;
        }
    }

    /**
     * Configura los parámetros iniciales de la simulación (RF-64).
     */
    public void configurar(ParametrosSimulacion params) {
        if (params == null || !params.validar()) {
            throw new IllegalArgumentException("Parámetros de simulación inválidos.");
        }
        this.parametros = params;
        this.estado = EstadoEjecucion.CONFIGURADA;

        if (params.getArchivoPedidos() != null) {
            this.pedidosProgramados = cargadorArchivos.cargarPedidos(params.getArchivoPedidos());
        }
        if (params.getArchivoBloqueos() != null) {
            this.bloqueosProgramados = cargadorArchivos.cargarBloqueos(params.getArchivoBloqueos());
            this.bloqueosProgramados.forEach(redVial::aplicarBloqueo);
        }

        log.info("Motor de simulación configurado exitosamente con {} pedidos y {} bloqueos programados.",
                pedidosProgramados.size(), bloqueosProgramados.size());
    }

    /**
     * Inicia la ejecución de uno de los 3 escenarios soportados (RF-65, RF-66, RF-67).
     */
    public ResultadoSimulacion ejecutar(TipoEscenario escenario) {
        // En modo operación no se cargan los archivos de ejemplo de septiembre: los pedidos
        // entran por el módulo de Registro, como en la operación real de la empresa
        if (!esModoOperacion() && (parametros == null || pedidosProgramados.isEmpty())) {
            // Sin configuración previa: archivos oficiales del mes de inicio (y del siguiente si el
            // horizonte de 5 días cruza de mes), en vez de septiembre fijo
            LocalDateTime fechaElegida = (parametros != null) ? parametros.getFechaHoraInicio() : null;
            LocalDateTime inicio = (fechaElegida != null) ? fechaElegida
                    : java.time.LocalDate.now(java.time.ZoneId.of("America/Lima")).atStartOfDay();
            java.time.YearMonth mesInicio = java.time.YearMonth.from(inicio);
            ParametrosSimulacion defaultParams = ParametrosSimulacion.builder().build();
            defaultParams.setArchivoPedidos(DirectorioDatos.archivoVentas(mesInicio).orElse(null));
            defaultParams.setArchivoBloqueos(DirectorioDatos.archivoBloqueos(mesInicio).orElse(null));
            defaultParams.setFechaHoraInicio(fechaElegida);
            configurar(defaultParams);
            java.time.YearMonth mesFin = java.time.YearMonth.from(inicio.plusDays(5));
            if (mesFin.isAfter(mesInicio)) {
                pedidosProgramados = new ArrayList<>(pedidosProgramados);
                bloqueosProgramados = new ArrayList<>(bloqueosProgramados);
                DirectorioDatos.archivoVentas(mesFin).ifPresent(r -> pedidosProgramados.addAll(cargadorArchivos.cargarPedidos(r)));
                DirectorioDatos.archivoBloqueos(mesFin).ifPresent(r -> bloqueosProgramados.addAll(cargadorArchivos.cargarBloqueos(r)));
            }
            log.info("Auto-configurado con archivos por defecto: {} pedidos, {} bloqueos",
                    pedidosProgramados.size(), bloqueosProgramados.size());
        }

        // Si quedó una corrida anterior activa, se detiene su ciclo antes de empezar la nueva
        if (executorService != null && !executorService.isShutdown()) {
            executorService.shutdownNow();
        }

        // Las rutas de corridas anteriores que quedaron sin completar se cierran, porque si no el
        // ciclo las sigue procesando cada medio segundo y la simulación se vuelve cada vez más lenta
        final boolean operacion = esModoOperacion();
        try {
            transactionTemplate.executeWithoutResult(status -> {
                rutaRepository.findAll().stream()
                        .filter(r -> r.getEstado() != EstadoRuta.COMPLETADA)
                        .forEach(r -> {
                            r.setEstado(EstadoRuta.COMPLETADA);
                            rutaRepository.save(r);
                        });
                pedidoRepository.findAll().stream()
                        .filter(p -> p.getEstado() != null && p.getEstado().esVigente())
                        .forEach(p -> {
                            if (operacion) {
                                // Operación diaria: son pedidos reales de clientes y NO se cancelan al
                                // reiniciar. Los que iban en una ruta recién cerrada vuelven a planificarse.
                                if (p.getEstado() != com.paqrap.logistics.pedidos.model.EstadoPedido.REGISTRADO) {
                                    p.setEstado(com.paqrap.logistics.pedidos.model.EstadoPedido.REGISTRADO);
                                    p.setRutaAsignadaId(null);
                                    p.setUnidadAsignadaId(null);
                                    pedidoRepository.save(p);
                                }
                            } else {
                                // Simulación: se limpian los pedidos de corridas anteriores para evitar un
                                // colapso falso e inmediato en el segundo 0
                                p.setEstado(com.paqrap.logistics.pedidos.model.EstadoPedido.CANCELADO);
                                pedidoRepository.save(p);
                            }
                        });
                if (operacion) {
                    // Sus rutas se cerraron: la flota vuelve a partir del almacén central, como al inicio de
                    // cualquier escenario. Una unidad averiada se queda donde está.
                    com.paqrap.logistics.redvial.model.Ubicacion central = almacenRepository.findAll().stream()
                            .filter(al -> al instanceof com.paqrap.logistics.almacen.model.AlmacenCentral)
                            .map(com.paqrap.logistics.almacen.model.Almacen::getUbicacion)
                            .findFirst().orElse(new com.paqrap.logistics.redvial.model.Ubicacion(27, 14));
                    unidadRepository.findAll().stream()
                            .filter(u -> u.getEstadoOperativo() != EstadoOperativo.AVERIADA)
                            .forEach(u -> {
                                if (u.getEstadoOperativo() == EstadoOperativo.EN_RUTA) {
                                    u.setEstadoOperativo(EstadoOperativo.DISPONIBLE);
                                }
                                u.setUbicacionActual(new com.paqrap.logistics.redvial.model.Ubicacion(central.getPosX(), central.getPosY()));
                                u.setCargaActual(0);
                                unidadRepository.save(u);
                            });
                }
            });
        } catch (Exception e) {
            log.warn("No se pudieron cerrar las rutas o pedidos de corridas anteriores: {}", e.getMessage());
        }

        this.estado = EstadoEjecucion.EN_EJECUCION;
        this.instanteInicioEjecucionReal = LocalDateTime.now();
        this.escenarioActual = escenario;

        // Reset metrics for new run
        this.totalPedidosIngresados = 0;
        this.pedidosEnPlazo = 0;
        this.pedidosTarde = 0;
        this.costoAuto = 0.0;
        this.costoMoto = 0.0;
        this.costoBici = 0.0;
        this.entregasAuto = 0;
        this.entregasMoto = 0;
        this.entregasBici = 0;
        this.bloqueosOcurridos = 0;
        this.averiasOcurridas = 0;
        this.instanteColapsoDetectado = null;
        this.volumenPedidosColapsoDetectado = null;
        this.ultimaHoraPlanificada = null;
        this.ultimaFechaRecarga = null;
        // La operación diaria siempre corre en la hora actual de Lima (no se elige fecha ni hora);
        // las simulaciones arrancan en la fecha configurada
        LocalDateTime inicioSim = operacion
                ? LocalDateTime.now(java.time.ZoneId.of("America/Lima")).truncatedTo(ChronoUnit.SECONDS)
                : (parametros != null && parametros.getFechaHoraInicio() != null)
                ? parametros.getFechaHoraInicio()
                : java.time.LocalDate.now(java.time.ZoneId.of("America/Lima")).atStartOfDay();
        double factorAceleracion;
        if (parametros != null && parametros.getFactorAceleracion() != null && parametros.getFactorAceleracion() > 0) {
            factorAceleracion = parametros.getFactorAceleracion();
        } else {
            switch (escenario) {
                case DIA_A_DIA:
                    factorAceleracion = 1.0;
                    break;
                case SIMULACION_5D:
                    // 5 días = 120 horas = 7200 min simulados. En 30-60 min reales -> ~150x aceleración
                    factorAceleracion = 150.0;
                    break;
                case COLAPSO_LOGISTICO:
                    factorAceleracion = 50.0;
                    break;
                default:
                    factorAceleracion = 1.0;
            }
        }
        this.factorBase = factorAceleracion;
        reloj.inicializar(inicioSim, factorAceleracion);
        eventos.limpiar();
        pedidosAvisadosFueraDePlazo.clear();
        averiasAvisadas.clear();
        refrigerios.limpiar();
        historialAverias.limpiar();
        reservasSalida.limpiar();
        eventos.registrar(inicioSim, "INICIO", operacion
                ? "Operación día a día en marcha."
                : "Simulación iniciada: " + escenario.getDescripcion() + ".");

        // Operación diaria: los pedidos entran por Registro, pero los bloqueos los planifica la
        // municipalidad por mes (FAQ 7): se cargan del archivo del mes en curso y al cambiar de mes
        if (esModoOperacion()) {
            // Se empieza con todos los bloqueos guardados inactivos: los vigentes se vuelven a activar en el
            // primer paso (los de Registro desde su cola, los del mes al recargar su archivo). Si no, los
            // activados en una corrida anterior quedaban "activos" para siempre en el mapa.
            try {
                transactionTemplate.executeWithoutResult(st -> bloqueoRepository.findAll().stream()
                        .filter(Bloqueo::isActivo)
                        .forEach(b -> {
                            b.desactivar();
                            bloqueoRepository.save(b);
                        }));
            } catch (Exception e) {
                log.warn("No se pudieron reiniciar los bloqueos guardados: {}", e.getMessage());
            }
            // Los bloqueos guardados en la BD que aún no terminan (los registrados desde Registro antes de un
            // reinicio del backend) vuelven a la cola: si no, quedaban guardados pero el motor nunca los activaba
            List<Bloqueo> guardadosVigentes = new ArrayList<>();
            try {
                transactionTemplate.executeWithoutResult(st -> bloqueoRepository.findAll().stream()
                        .filter(b -> b.getFechaHoraFin() != null && b.getFechaHoraFin().isAfter(inicioSim))
                        .forEach(guardadosVigentes::add));
            } catch (Exception e) {
                log.warn("No se pudieron leer los bloqueos guardados: {}", e.getMessage());
            }
            synchronized (lockProgramados) {
                bloqueosDeRegistro.forEach(Bloqueo::desactivar);
                List<Bloqueo> cola = new ArrayList<>(bloqueosDeRegistro);
                java.util.Set<String> claves = new java.util.HashSet<>();
                cola.forEach(b -> claves.add(claveBloqueo(b)));
                for (Bloqueo b : guardadosVigentes) {
                    if (claves.add(claveBloqueo(b))) {
                        b.desactivar();
                        redVial.aplicarBloqueo(b);
                        cola.add(b);
                    }
                }
                bloqueosProgramados = cola;
            }
            log.info("Operación diaria: {} bloqueos vigentes o futuros recuperados de la BD", guardadosVigentes.size());
            // Operación diaria: solo cuentan los bloqueos que registra el operador (Registro o archivo
            // subido). Los archivos mensuales oficiales de datos/ no se cargan solos; las simulaciones sí.
        }

        // Solo entran a la simulación los pedidos registrados DESDE la fecha de inicio elegida.
        // Si se inicia, por ejemplo, el 02/09 a las 08:00, los pedidos del 01/09 no son parte de esta
        // corrida: si entraran todos de golpe (y con el plazo vencido), el ACO tendría que planificar
        // cientos de pedidos a la vez y el motor se quedaría trabado sin avanzar el reloj.
        final LocalDateTime desde = inicioSim;
        int totalAntes = pedidosProgramados.size();
        if (operacion) {
            recuperarPedidosProgramados(desde);
        }
        synchronized (lockProgramados) {
            List<Pedido> cola = new ArrayList<>(pedidosProgramados);
            if (operacion) {
                // Operación diaria: los pedidos cargados desde Registro para más tarde siguen en la cola;
                // solo se descartan los que ya vencieron (no se pueden cumplir)
                cola.removeIf(p -> p.getPlazoLimiteEntrega() != null && !p.getPlazoLimiteEntrega().isAfter(desde));
            } else {
                cola.removeIf(p -> p.getFechaHoraRegistro() != null && p.getFechaHoraRegistro().isBefore(desde));
            }
            pedidosProgramados = cola;
        }
        log.info("Pedidos considerados desde {}: {} (se omitieron {} anteriores al inicio)",
                desde, pedidosProgramados.size(), totalAntes - pedidosProgramados.size());

        log.info("Iniciando escenario [{}] con aceleración {}", escenario.getDescripcion(), factorAceleracion);

        // Arrancar ciclo periódico de simulación
        executorService = Executors.newSingleThreadScheduledExecutor();
        executorService.scheduleAtFixedRate(() -> {
            avanzarPasoSimulado(java.time.Duration.ofMillis(500));
        }, 0, 500, TimeUnit.MILLISECONDS);

        ResultadoSimulacion inicial = new ResultadoSimulacion();
        inicial.setEscenario(escenario.name());
        inicial.setFechaHoraInicio(inicioSim);
        inicial.setTotalPedidos(pedidosProgramados.size());
        return inicial;
    }

    /**
     * Ejecuta un paso atómico completo de la simulación para un avance de tiempo real especificado.
     * Permite avanzar el motor tanto en modo en tiempo real continuo como en modo paso a paso sincrónico.
     */
    public void avanzarPasoSimulado(java.time.Duration avanceTiempoReal) {
        if (estado != EstadoEjecucion.EN_EJECUCION) return;

        // Avanza según el tiempo real transcurrido, escalado por el factor de aceleración del escenario.
        if (esModoOperacion()) {
            // La operación diaria no es una simulación: su reloj ES la hora real de Lima. Si se sumaran
            // 0,5 s por ciclo, cada ciclo lento (p. ej. con la BD MySQL remota) la dejaría atrasada
            // respecto al reloj real y los pedidos entrarían a destiempo.
            LocalDateTime real = LocalDateTime.now(java.time.ZoneId.of("America/Lima"));
            if (real.isAfter(reloj.getInstanteActual())) reloj.setInstanteActual(real);
        } else {
            reloj.avanzar(avanceTiempoReal);
        }
        LocalDateTime instanteActual = reloj.getInstanteActual();

        // --- Transacción 1: Procesar eventos (nuevos pedidos, bloqueos, averías) ---
        try {
            transactionTemplate.executeWithoutResult(status -> {
                procesarEventos(instanteActual);
            });
        } catch (Exception e) {
            log.error("Error procesando eventos en instante {}: {}", instanteActual, e.getMessage());
        }

        // --- Mantenimiento preventivo del día (FAQ 19) ---
        try {
            transactionTemplate.executeWithoutResult(status -> aplicarMantenimiento(instanteActual));
        } catch (Exception e) {
            log.error("Error aplicando mantenimiento preventivo en instante {}: {}", instanteActual, e.getMessage());
        }

        // --- Averías activas: traslado al central (tipo 2 y 3) y reincorporación (FAQ 3) ---
        try {
            transactionTemplate.executeWithoutResult(status -> atenderAverias(instanteActual));
        } catch (Exception e) {
            log.error("Error atendiendo averías en instante {}: {}", instanteActual, e.getMessage());
        }

        // --- Refrigerio de los conductores que están libres en el almacén (RF-44) ---
        try {
            transactionTemplate.executeWithoutResult(status -> atenderRefrigerios(instanteActual));
        } catch (Exception e) {
            log.error("Error atendiendo refrigerios en instante {}: {}", instanteActual, e.getMessage());
        }

        if (estado != EstadoEjecucion.EN_EJECUCION) return;

        // --- Transacción 2: Movimientos de flota y entregas ---
        try {
            transactionTemplate.executeWithoutResult(status -> {
                ejecutarMovimientosFlota(instanteActual);
            });
        } catch (Exception e) {
            log.error("Error en movimientos de flota en instante {}: {}", instanteActual, e.getMessage());
        }

        if (estado != EstadoEjecucion.EN_EJECUCION) return;

        // --- Transacción 3: Planificación de rutas, una vez por bloque de tiempo simulado ---
        try {
            LocalDateTime bloqueActual = esModoOperacion()
                    ? instanteActual.truncatedTo(ChronoUnit.MINUTES)   // cada minuto, para quien va volviendo
                    : instanteActual.truncatedTo(ChronoUnit.HOURS);
            if (planificacionPendiente || ultimaHoraPlanificada == null || bloqueActual.isAfter(ultimaHoraPlanificada)) {
                planificacionPendiente = false;
                ultimaHoraPlanificada = bloqueActual;
                refrigerios.setSalidaInmediata(esModoOperacion());
                transactionTemplate.executeWithoutResult(status -> {
                    List<Ruta> nuevasRutas = planificador.ejecutarCicloPlanificacion(instanteActual, refrigerios);
                    for (Ruta r : nuevasRutas) {
                        reservasSalida.reservar(r, r.getAlmacenOrigen(), r.getParadas().stream()
                                .mapToInt(p -> p.getPedido() != null ? p.getPedido().getCantidadUnidades() : 0).sum());
                    }
                    registrarCostosYRutas(nuevasRutas);
                    avisarPlanificacion(instanteActual, nuevasRutas);
                    avisarDesvios(instanteActual, planificador.getUltimosDesvios());
                    avisarPedidosFueraDePlazo(instanteActual);
                });
            }
        } catch (Exception e) {
            log.error("Error en planificación en instante {}: {}", instanteActual, e.getMessage());
        }

        // --- Carga que lleva cada vehículo tras las entregas y las rutas nuevas de este paso ---
        try {
            transactionTemplate.executeWithoutResult(status -> actualizarCargas(instanteActual));
        } catch (Exception e) {
            log.error("Error actualizando la carga de los vehículos en instante {}: {}", instanteActual, e.getMessage());
        }

        // Recarga diaria de almacenes intermedios a las 23:59:59 (RF-20): una sola vez por día, en el
        // primer paso del día siguiente (con aceleración un paso puede saltarse el segundo 23:59:59).
        // Antes se recargaba en cada paso entre 23:50 y 23:59, y el stock no bajaba en esos 10 minutos.
        try {
            java.time.LocalDate hoy = instanteActual.toLocalDate();
            if (ultimaFechaRecarga == null) {
                ultimaFechaRecarga = hoy;
            } else if (hoy.isAfter(ultimaFechaRecarga)) {
                ultimaFechaRecarga = hoy;
                transactionTemplate.executeWithoutResult(status -> {
                    ejecutarRecargaDiaria();
                });
                eventos.registrar(instanteActual, "RECARGA", "Almacenes intermedios recargados a 1,000 unidades (recarga diaria).");
            }
        } catch (Exception e) {
            log.error("Error en recarga diaria: {}", e.getMessage());
        }

        // Finalizar automáticamente SIMULACION_5D al cumplirse los 5 días (120 horas)
        LocalDateTime inicioSim = reloj.getInstanteInicio();
        if (escenarioActual == TipoEscenario.SIMULACION_5D && inicioSim != null) {
            if (!instanteActual.isBefore(inicioSim.plusDays(5))) {
                log.info("Simulación 5D completada exitosamente al alcanzar el horizonte de 5 días ({}).", instanteActual);
                detener();
                this.estado = EstadoEjecucion.FINALIZADA;
                return;
            }
        }

        // Verificar condición de colapso si aplica (RF-73)
        if (escenarioActual == TipoEscenario.COLAPSO_LOGISTICO && detectarColapso()) {
            this.instanteColapsoDetectado = instanteActual;
            this.volumenPedidosColapsoDetectado = contarPedidosActivos();
            eventos.registrar(instanteActual, "COLAPSO", "Colapso logístico: un pedido incumplió su plazo límite.");
            log.warn("¡COLAPSO LOGÍSTICO DETECTADO en el instante {}! Pedidos activos al momento del colapso: {}",
                    instanteActual, volumenPedidosColapsoDetectado);
            detener();
            this.estado = EstadoEjecucion.DETENIDA_POR_COLAPSO;
        }
    }

    /**
     * Procesa los eventos programados en o antes del instante temporal simulado (RF-65).
     */
    public void procesarEventos(LocalDateTime instante) {
        if (instante == null) return;

        // 1. Ingreso de nuevos pedidos según hora simulada
        List<Pedido> entrantes = new ArrayList<>();
        List<Pedido> vencidos = new ArrayList<>();
        for (Pedido p : pedidosProgramados) {
            if (p.getFechaHoraRegistro() != null && !p.getFechaHoraRegistro().isAfter(instante)) {
                // Operación diaria: un pedido programado cuyo plazo ya pasó (p. ej. la operación estuvo
                // detenida) no se registra: no aparecería a tiempo en el mapa ni podría cumplirse
                boolean vencido = esModoOperacion() && p.getPlazoLimiteEntrega() != null
                        && !p.getPlazoLimiteEntrega().isAfter(instante);
                (vencido ? vencidos : entrantes).add(p);
            }
        }
        if (!vencidos.isEmpty()) {
            log.warn("Operación diaria: {} pedidos programados se descartan porque su plazo ya venció", vencidos.size());
        }
        // Los vencidos guardados como PROGRAMADO se cancelan en la BD (no pueden cumplirse)
        for (Pedido p : vencidos) {
            if (p.getId() == null) continue;
            pedidoRepository.findById(p.getId())
                    .filter(g -> g.getEstado() == com.paqrap.logistics.pedidos.model.EstadoPedido.PROGRAMADO)
                    .ifPresent(g -> {
                        g.setEstado(com.paqrap.logistics.pedidos.model.EstadoPedido.CANCELADO);
                        pedidoRepository.save(g);
                    });
        }
        for (Pedido p : entrantes) {
            try {
                if (p.getId() != null) {
                    // Pedido guardado como PROGRAMADO: si el operador lo canceló o borró mientras esperaba, no entra
                    var guardado = pedidoRepository.findById(p.getId());
                    if (guardado.isEmpty() || guardado.get().getEstado() != com.paqrap.logistics.pedidos.model.EstadoPedido.PROGRAMADO) {
                        continue;
                    }
                    p.setEstado(com.paqrap.logistics.pedidos.model.EstadoPedido.REGISTRADO);
                }
                if (p.getCliente() != null && p.getCliente().getIdCliente() != null) {
                    String cId = p.getCliente().getIdCliente();
                    com.paqrap.logistics.pedidos.model.Cliente clienteExistente = clienteRepository.findById(cId).orElse(null);
                    if (clienteExistente != null) {
                        p.setCliente(clienteExistente);
                    } else {
                        com.paqrap.logistics.pedidos.model.Cliente nuevoCliente = com.paqrap.logistics.pedidos.model.Cliente.builder()
                                .idCliente(cId)
                                .nombre(p.getCliente().getNombre() != null ? p.getCliente().getNombre() : "Cliente " + cId)
                                .ubicacionEntrega(p.getDestino())
                                .build();
                        p.setCliente(clienteRepository.save(nuevoCliente));
                    }
                }
                pedidoRepository.save(p);
                totalPedidosIngresados++;
                planificacionPendiente = true;
            } catch (Exception e) {
                log.warn("Error al guardar pedido {}: {}", p.getCodigo(), e.getMessage());
            }
        }
        if (!entrantes.isEmpty() || !vencidos.isEmpty()) {
            synchronized (lockProgramados) {
                List<Pedido> cola = new ArrayList<>(pedidosProgramados);
                cola.removeAll(entrantes);
                cola.removeAll(vencidos);
                pedidosProgramados = cola;
            }
        }

        // 2. Activación / desactivación de bloqueos (RF-11)
        for (Bloqueo b : bloqueosProgramados) {
            if (b.estaVigente(instante) && !b.isActivo()) {
                b.activar();
                bloqueoRepository.save(b);
                bloqueosOcurridos++;
                planificador.replanificarPorBloqueo(b);
                eventos.registrar(instante, "BLOQUEO", textoBloqueo(b));
            } else if (!b.estaVigente(instante) && b.isActivo()) {
                b.desactivar();
                bloqueoRepository.save(b);
            }
        }

        // 3. Activación de averías (RF-14)
        for (Averia a : averiasProgramadas) {
            if (a.getFechaHoraEvento() != null && !a.getFechaHoraEvento().isAfter(instante) && !a.isResuelta()) {
                averiaRepository.save(a);
                averiasOcurridas++;
                planificador.replanificarPorAveria(a);
            }
        }
    }

    /**
     * Avanza las averías sin resolver: a las 4 h en el lugar los tipos 2 y 3 se trasladan al central y
     * sus pedidos pendientes vuelven a planificarse; al llegar la hora de reincorporación la unidad vuelve.
     */
    private void atenderAverias(LocalDateTime instante) {
        List<Averia> activas = averiaRepository.findByResueltaFalse();
        if (activas.isEmpty()) return;
        com.paqrap.logistics.redvial.model.Ubicacion central = almacenRepository.findAll().stream()
                .filter(a -> a instanceof com.paqrap.logistics.almacen.model.AlmacenCentral && a.getUbicacion() != null)
                .map(com.paqrap.logistics.almacen.model.Almacen::getUbicacion)
                .findFirst()
                .orElse(new com.paqrap.logistics.redvial.model.Ubicacion(27, 14));
        List<Ruta> todas = rutaRepository.findAll();
        registroRescates.adjuntar(todas);
        java.util.Map<String, Ruta> enCurso = Ruta.rutaEnCursoPorUnidad(todas);
        List<com.paqrap.logistics.almacen.model.Almacen> almacenes = almacenRepository.findAll();
        for (Averia a : activas) {
            UnidadTransporte u = a.getUnidad();
            if (u == null || a.getFechaHoraEvento() == null) continue;
            if (averiasAvisadas.add(a.getCodigo())) {
                historialAverias.registrar(a, enCurso.get(u.getCodigo()));
                eventos.registrar(instante, "AVERIA", textoAveria(u.getCodigo(), a));
            }
            // Rescate: mientras queden paquetes pendientes en la averiada, pueden acudir una o varias unidades
            // (libres, con espacio libre, o con carga de alta holgura que descargan en almacén; incluso en partes)
            for (int intento = 0; intento < 10; intento++) {
                Ruta rutaAv = enCurso.get(u.getCodigo());
                if (rutaAv == null || rutaAv.cargaPendiente() <= 0) break;
                List<com.paqrap.logistics.planificacion.model.ParadaRuta> liberadasRescate = new ArrayList<>();
                String codRescate = "RES-" + a.getCodigo() + "-" + UUID.randomUUID().toString().substring(0, 4).toUpperCase();
                Ruta rescate = com.paqrap.logistics.planificacion.model.PlanificadorTrasvase.planificar(
                        a, rutaAv, unidadRepository.findAll(), enCurso, instante, almacenes,
                        codRescate, liberadasRescate, (orig, cant) -> {
                            Pedido parte = Pedido.builder()
                                    .codigo(orig.getCodigo() + "-R" + UUID.randomUUID().toString().substring(0, 4).toUpperCase())
                                    .codigoPadre(orig.getCodigoPadre() != null ? orig.getCodigoPadre() : orig.getCodigo())
                                    .cantidadUnidades(cant)
                                    .fechaHoraRegistro(orig.getFechaHoraRegistro())
                                    .plazoLimiteEntrega(orig.getPlazoLimiteEntrega())
                                    .estado(com.paqrap.logistics.pedidos.model.EstadoPedido.PLANIFICADO)
                                    .tipoEntrega(orig.getTipoEntrega())
                                    .nivelCriticidad(orig.getNivelCriticidad())
                                    .destino(new com.paqrap.logistics.redvial.model.Ubicacion(
                                            orig.getDestino().getPosX(), orig.getDestino().getPosY()))
                                    .cliente(orig.getCliente())
                                    .build();
                            orig.setCantidadUnidades(orig.getCantidadUnidades() - cant);
                            pedidoRepository.save(orig);
                            return pedidoRepository.save(parte);
                        });
                if (rescate == null) break;
                for (com.paqrap.logistics.planificacion.model.ParadaRuta p : liberadasRescate) {
                    if (p.getPedido() != null) pedidoRepository.save(p.getPedido());
                    paradaRutaRepository.delete(p);
                }
                if (!liberadasRescate.isEmpty()) {
                    if (rescate.getAlmacenOrigen() != null) almacenRepository.save(rescate.getAlmacenOrigen());
                    planificacionPendiente = true;
                }
                Ruta guardada = rutaRepository.save(rescate);
                guardada.setRescate(rescate.getRescate());
                registroRescates.registrar(guardada.getId(), rescate.getRescate());
                guardada.getParadas().forEach(p -> {
                    if (p.getPedido() != null) {
                        p.getPedido().setRutaAsignadaId(guardada.getId());
                        pedidoRepository.save(p.getPedido());
                    }
                });
                unidadRepository.save(guardada.getUnidadTransporte());
                registrarCostosYRutas(List.of(guardada));
                String avisoRescate = rescate.getRescate().getAlmacenDescarga() != null
                        ? "Vehículo " + guardada.getUnidadTransporte().getCodigo()
                            + " deja " + rescate.getRescate().getCantidadDescargada()
                            + " paquetes de alta holgura en " + rescate.getRescate().getAlmacenDescarga()
                            + " y va a socorrer a " + u.getCodigo() + " (trasvase de "
                            + rescate.getRescate().getCantidadProductos() + " paquetes)."
                        : "Vehículo " + guardada.getUnidadTransporte().getCodigo()
                            + " va a socorrer a " + u.getCodigo() + " (trasvase de "
                            + rescate.getRescate().getCantidadProductos() + " paquetes).";
                eventos.registrar(instante, "RESCATE", avisoRescate);
                log.info("{} va a rescatar {} paquetes de {} (trasvase {} a {})",
                        guardada.getUnidadTransporte().getCodigo(), rescate.getRescate().getCantidadProductos(),
                        u.getCodigo(), rescate.getRescate().getLlegada(), rescate.getRescate().getFin());
                todas = rutaRepository.findAll();
                registroRescates.adjuntar(todas);
                enCurso = Ruta.rutaEnCursoPorUnidad(todas);
            }
            Ruta ruta = enCurso.get(u.getCodigo());
            List<com.paqrap.logistics.planificacion.model.ParadaRuta> liberadas = new ArrayList<>();
            AtencionAverias.Cambio cambio = AtencionAverias.avanzar(a, u, ruta, instante, central, liberadas);
            if (cambio == AtencionAverias.Cambio.NINGUNO) continue;
            eventos.registrar(instante, cambio == AtencionAverias.Cambio.REINCORPORADA ? "REINCORPORACION" : "AVERIA",
                    textoCambioAveria(u.getCodigo(), cambio));
            for (com.paqrap.logistics.planificacion.model.ParadaRuta p : liberadas) {
                if (p.getPedido() != null) pedidoRepository.save(p.getPedido());
                paradaRutaRepository.delete(p);
            }
            if (ruta != null) rutaRepository.save(ruta);
            unidadRepository.save(u);
            averiaRepository.save(a);
            log.info("Avería {} de {}: {}", a.getCodigo(), u.getCodigo(), cambio);
        }
    }

    /**
     * Carga actual de cada vehículo = paquetes aún no entregados de su ruta en curso.
     * Solo se guardan las unidades cuya carga cambió.
     */
    private void actualizarCargas(LocalDateTime instante) {
        List<Ruta> todas = rutaRepository.findAll();
        registroRescates.adjuntar(todas);
        java.util.Map<String, Ruta> enCurso = Ruta.rutaEnCursoPorUnidad(todas);
        // Carga de rescates aún no trasvasada: sigue a bordo de la unidad averiada
        java.util.Map<String, Integer> porTrasvasar = new java.util.HashMap<>();
        for (Ruta r : todas) {
            if (r.getEstado() != EstadoRuta.COMPLETADA && r.trasvasePendiente(instante)) {
                porTrasvasar.merge(r.getRescate().getUnidadAveriada(), r.getRescate().getCantidadProductos(), Integer::sum);
            }
        }
        for (UnidadTransporte u : unidadRepository.findAll()) {
            Ruta r = enCurso.get(u.getCodigo());
            int carga = ((r != null) ? r.cargaABordo(instante) : 0) + porTrasvasar.getOrDefault(u.getCodigo(), 0);
            if (u.getCargaActual() != carga) {
                u.setCargaActual(carga);
                unidadRepository.save(u);
            }
        }
    }

    /**
     * Mantenimiento preventivo (FAQ 19): la unidad no está disponible de 00:00 a 23:59 de su día.
     * Solo se pasa a mantenimiento una unidad libre (el Planificador ya evita rutas que crucen las
     * 00:00 de ese día). Al terminar el día, se devuelve a DISPONIBLE solo si fue el plan quien la
     * puso en mantenimiento, para no pisar un cambio manual de un operario.
     */
    private void aplicarMantenimiento(LocalDateTime instante) {
        if (planMantenimiento == null || instante == null) return;
        planMantenimiento.refrescarDesdeBd();
        for (UnidadTransporte u : unidadRepository.findAll()) {
            boolean enPlan = planMantenimiento.estaEnMantenimiento(u.getCodigo(), instante);
            if (enPlan && u.getEstadoOperativo() == EstadoOperativo.DISPONIBLE) {
                u.setEstadoOperativo(EstadoOperativo.EN_MANTENIMIENTO);
                unidadRepository.save(u);
                enMantenimientoPorPlan.add(u.getCodigo());
                eventos.registrar(instante, "MANTENIMIENTO", "Vehículo " + u.getCodigo() + " entra a mantenimiento preventivo hoy.");
                log.info("Unidad {} en mantenimiento preventivo el {}", u.getCodigo(), instante.toLocalDate());
            } else if (!enPlan && enMantenimientoPorPlan.remove(u.getCodigo())
                    && u.getEstadoOperativo() == EstadoOperativo.EN_MANTENIMIENTO) {
                u.setEstadoOperativo(EstadoOperativo.DISPONIBLE);
                unidadRepository.save(u);
            }
        }
    }

    /**
     * Cuenta los pedidos que el sistema tenía activos (no entregados, no cancelados) en el instante actual.
     * Usado como métrica de carga soportada justo antes de un colapso (RF-73).
     */
    private int contarPedidosActivos() {
        return (int) pedidoRepository.findAll().stream()
                .filter(p -> p.getEstado() != null && p.getEstado().esVigente())
                .count();
    }

    private void ejecutarMovimientosFlota(LocalDateTime instante) {
        // Obtenemos las rutas en ejecución o recién planificadas
        List<Ruta> rutasActivas = rutaRepository.findAll();
        registroRescates.adjuntar(rutasActivas);
        List<com.paqrap.logistics.almacen.model.Almacen> almacenes = null; // se cargan solo si alguien regresa
        for (Ruta r : rutasActivas) {
            if (r.getEstado() == EstadoRuta.COMPLETADA || r.getUnidadTransporte() == null) continue;
            // Una unidad averiada se queda inmóvil donde ocurrió la falla (FAQ 3)
            if (r.getUnidadTransporte().getEstadoOperativo() == com.paqrap.logistics.flota.model.EstadoOperativo.AVERIADA) continue;

            // Ruta de rescate: primero va al punto de la avería y trasvasa (30 min)
            if (r.avanzarTramoRescate(instante)) {
                unidadRepository.save(r.getUnidadTransporte());
                rutaRepository.save(r);
                continue;
            }

            // Marcar como en ejecución si estaba planificada
            if (r.getEstado() == EstadoRuta.PLANIFICADA) {
                r.setEstado(EstadoRuta.EN_EJECUCION);
            }

            boolean todasEntregadas = true;
            for (com.paqrap.logistics.planificacion.model.ParadaRuta p : r.getParadas()) {
                if (!p.isEntregada()) {
                    todasEntregadas = false;
                    // En debug y no en info: se ejecuta por cada ruta cada medio segundo y en info
                    // llenaba los logs de miles de líneas, lo que ralentizaba todo el backend
                    log.debug("Ruta {} Unidad {}: Evaluando parada. Instante={}, HoraEstimadaLlegada={}",
                            r.getId(), r.getUnidadTransporte().getCodigo(), instante, p.getHoraEstimadaLlegada());

                    if (p.getHoraEstimadaLlegada() != null && !instante.isBefore(p.getHoraEstimadaLlegada())) {
                        log.debug("ENTREGANDO pedido {} en instante {}", p.getPedido().getCodigo(), instante);
                        p.registrarEntrega(instante);
                        // Mover el camión a esta posición final
                        if (p.getPedido() != null && p.getPedido().getDestino() != null) {
                            r.getUnidadTransporte().setUbicacionActual(new com.paqrap.logistics.redvial.model.Ubicacion(p.getPedido().getDestino().getPosX(), p.getPedido().getDestino().getPosY()));
                            p.getPedido().setEstado(com.paqrap.logistics.pedidos.model.EstadoPedido.ENTREGADO);
                            pedidoRepository.save(p.getPedido());
                            unidadRepository.save(r.getUnidadTransporte());
                            rutaRepository.save(r);
                        }

                        if (p.getPedido() != null) {
                            if (p.getPedido().getPlazoLimiteEntrega() != null && p.getPedido().getPlazoLimiteEntrega().isBefore(instante)) {
                                pedidosTarde++;
                                eventos.registrar(instante, "PLAZO", "Pedido " + p.getPedido().getCodigo()
                                        + " entregado fuera de plazo por " + r.getUnidadTransporte().getCodigo() + ".");
                            } else {
                                pedidosEnPlazo++;
                            }
                        }
                    } else if (p.getHoraEstimadaLlegada() != null) {
                        // Interpolación visual suave (El vehículo está en tránsito hacia la parada p)
                        int pos = r.getParadas().indexOf(p);
                        LocalDateTime startTime;
                        int startX, startY;
                        if (pos == 0) {
                            // Sale del almacén, o del punto de la avería si es una ruta de rescate
                            startTime = r.inicioEntregas();
                            com.paqrap.logistics.redvial.model.Ubicacion origen = r.origenEntregas();
                            startX = origen != null ? origen.getPosX() : 27;
                            startY = origen != null ? origen.getPosY() : 14;
                        } else {
                            com.paqrap.logistics.planificacion.model.ParadaRuta prev = r.getParadas().get(pos - 1);
                            startTime = prev.getHoraEstimadaLlegada().plusMinutes(prev.getTiempoServicioMin());
                            startX = (prev.getPedido() != null && prev.getPedido().getDestino() != null) ? prev.getPedido().getDestino().getPosX() : 27;
                            startY = (prev.getPedido() != null && prev.getPedido().getDestino() != null) ? prev.getPedido().getDestino().getPosY() : 14;
                        }

                        // Si giró en camino (replanificación), el tramo actual empieza en la esquina del giro
                        if (r.desvioVigente() && startTime != null && r.getDesvioHora().isAfter(startTime)) {
                            startTime = r.getDesvioHora();
                            startX = r.getDesvioX();
                            startY = r.getDesvioY();
                        }

                        if (startTime != null && p.getPedido() != null && p.getPedido().getDestino() != null) {
                            if (!instante.isBefore(startTime)) {
                                long totalMin = java.time.Duration.between(startTime, p.getHoraEstimadaLlegada()).toMinutes();
                                long elapsedMin = java.time.Duration.between(startTime, instante).toMinutes();
                                if (totalMin > 0) {
                                    double factor = (double) elapsedMin / totalMin;
                                    factor = Math.max(0.0, Math.min(1.0, factor));

                                    int endX = p.getPedido().getDestino().getPosX();
                                    int endY = p.getPedido().getDestino().getPosY();

                                    int currentX = (int) Math.round(startX + (endX - startX) * factor);
                                    int currentY = (int) Math.round(startY + (endY - startY) * factor);

                                    r.getUnidadTransporte().setUbicacionActual(new com.paqrap.logistics.redvial.model.Ubicacion(currentX, currentY));
                                    unidadRepository.save(r.getUnidadTransporte());
                                }
                            }
                        }
                    }
                    // Si no está entregada, cortamos para no evaluar las siguientes paradas
                    break;
                }
            }

            // Si todas están entregadas, el vehículo regresa al almacén con stock más cercano (FAQ 10);
            // se ve viajando y queda DISPONIBLE al llegar
            if (todasEntregadas && !r.getParadas().isEmpty()) {
                if (almacenes == null) almacenes = almacenRepository.findAll();
                r.avanzarRetorno(instante, almacenes);
                unidadRepository.save(r.getUnidadTransporte());
            }
            rutaRepository.save(r);
        }
    }

    /**
     * Refrigerio (RF-44): una unidad libre en el almacén cuyo conductor aún no comió en su turno come ahora
     * (60 min, EN_REFRIGERIO); al terminar vuelve a DISPONIBLE, o a EN_RUTA si ya tiene su siguiente ruta.
     */
    private void atenderRefrigerios(LocalDateTime instante) {
        List<UnidadTransporte> unidades = unidadRepository.findAll();
        List<Ruta> todas = rutaRepository.findAll();
        registroRescates.adjuntar(todas);
        java.util.Map<String, Ruta> enCurso = Ruta.rutaEnCursoPorUnidad(todas);
        List<com.paqrap.logistics.almacen.model.Almacen> almacenes = almacenRepository.findAll();
        List<com.paqrap.logistics.flota.model.ControlRefrigerios.Cambio> cambios = refrigerios.avanzar(unidades,
                codigo -> salidaDe(enCurso.get(codigo), instante), u -> estaEnAlmacen(u, almacenes), instante);
        cambios.forEach(c -> unidadRepository.save(c.unidad()));
        avisarRefrigerios(eventos, instante, cambios);
    }

    /** Historial de averías de la operación con la holgura de los pedidos que llevaba cada unidad. */
    public List<java.util.Map<String, Object>> obtenerHistorialAverias() {
        LocalDateTime ahora = reloj.getInstanteActual();
        if (ahora == null) return List.of();
        return transactionTemplate.execute(status -> {
            java.util.Map<String, Pedido> porCodigo = new java.util.HashMap<>();
            for (Pedido p : pedidoRepository.findAll()) {
                if (p.getCodigo() != null) porCodigo.put(p.getCodigo(), p);
            }
            List<Ruta> todas = rutaRepository.findAll();
            registroRescates.adjuntar(todas);
            return historialAverias.construir(averiaRepository.findAll(), porCodigo::get, todas, ahora);
        });
    }

    /** Hora de salida de la ruta pendiente de una unidad (o null si no tiene). */
    /** true si la unidad está parada en la ubicación de algún almacén. */
    static boolean estaEnAlmacen(UnidadTransporte u, java.util.Collection<? extends com.paqrap.logistics.almacen.model.Almacen> almacenes) {
        if (u == null || u.getUbicacionActual() == null || almacenes == null) return false;
        return almacenes.stream().anyMatch(a -> a.getUbicacion() != null
                && a.getUbicacion().getPosX() == u.getUbicacionActual().getPosX()
                && a.getUbicacion().getPosY() == u.getUbicacionActual().getPosY());
    }

    /** Conductores en refrigerio en {@code ahora}, del que termina antes al último. */
    static List<java.util.Map<String, Object>> listarRefrigerios(com.paqrap.logistics.flota.model.ControlRefrigerios control,
            java.util.Collection<UnidadTransporte> unidades,
            java.util.Collection<? extends com.paqrap.logistics.almacen.model.Almacen> almacenes, LocalDateTime ahora) {
        if (ahora == null) return List.of();
        java.util.Map<String, LocalDateTime> fines = control.enCurso();
        List<java.util.Map<String, Object>> lista = new java.util.ArrayList<>();
        for (UnidadTransporte u : unidades) {
            LocalDateTime fin = fines.get(u.getCodigo());
            if (fin == null || u.getEstadoOperativo() != EstadoOperativo.EN_REFRIGERIO || !fin.isAfter(ahora)) continue;
            String almacen = almacenes == null ? null : almacenes.stream()
                    .filter(a -> a.getUbicacion() != null && u.getUbicacionActual() != null
                            && a.getUbicacion().getPosX() == u.getUbicacionActual().getPosX()
                            && a.getUbicacion().getPosY() == u.getUbicacionActual().getPosY())
                    .map(com.paqrap.logistics.almacen.model.Almacen::getNombre).findFirst().orElse(null);
            java.util.Map<String, Object> m = new java.util.LinkedHashMap<>();
            m.put("unidad", u.getCodigo());
            m.put("tipo", u.getTipo() != null ? u.getTipo().getNombre() : null);
            m.put("almacen", almacen);
            m.put("inicio", fin.minusMinutes(com.paqrap.logistics.flota.model.VentanaRefrigerio.DURACION_MIN));
            m.put("fin", fin);
            m.put("restanteMin", Math.max(0, (int) Math.ceil(Duration.between(ahora, fin).getSeconds() / 60.0)));
            lista.add(m);
        }
        lista.sort(java.util.Comparator.comparing(m -> (LocalDateTime) m.get("fin")));
        return lista;
    }

    /** Conductores de la operación en refrigerio ahora. */
    public List<java.util.Map<String, Object>> obtenerRefrigerios() {
        LocalDateTime ahora = reloj.getInstanteActual();
        if (ahora == null) return List.of();
        return transactionTemplate.execute(status ->
                listarRefrigerios(refrigerios, unidadRepository.findAll(), almacenRepository.findAll(), ahora));
    }

    static LocalDateTime salidaDe(Ruta r, LocalDateTime instante) {
        if (r == null) return null;
        LocalDateTime salida = r.inicioEntregas();
        return salida != null ? salida : instante;
    }

    /** Un solo aviso por paso: con muchas unidades libres a la vez, se agrupan para no tapar los demás eventos. */
    static void avisarRefrigerios(RegistroEventos eventos, LocalDateTime instante,
                                  List<com.paqrap.logistics.flota.model.ControlRefrigerios.Cambio> cambios) {
        List<com.paqrap.logistics.flota.model.ControlRefrigerios.Cambio> inicios = cambios.stream()
                .filter(com.paqrap.logistics.flota.model.ControlRefrigerios.Cambio::inicio).toList();
        if (inicios.isEmpty()) return;
        String hasta = inicios.get(0).fin().toLocalTime().truncatedTo(ChronoUnit.MINUTES).toString();
        if (inicios.size() == 1) {
            eventos.registrar(instante, "REFRIGERIO", "Conductor de " + inicios.get(0).unidad().getCodigo()
                    + " en refrigerio hasta las " + hasta + ": no se le asignan entregas.");
        } else {
            eventos.registrar(instante, "REFRIGERIO", inicios.size()
                    + " conductores en refrigerio en el almacén hasta las " + hasta + ".");
        }
    }

    /** Unidades en ruta que cambiaron de destino por un pedido más urgente: cobra el km extra y lo informa. */
    private void avisarDesvios(LocalDateTime instante,
                               List<com.paqrap.logistics.planificacion.model.DesvioRutas.Desvio> desvios) {
        if (desvios == null) return;
        for (var d : desvios) {
            String tipo = d.ruta().getUnidadTransporte().getTipo().getNombre().toUpperCase();
            if (tipo.contains("AUTO")) costoAuto += d.costoExtra();
            else if (tipo.contains("MOTO")) costoMoto += d.costoExtra();
            else costoBici += d.costoExtra();
            String unidad = d.ruta().getUnidadTransporte().getCodigo();
            boolean salio = d.ruta().getFechaHoraGeneracion() == null
                    || d.ruta().getFechaHoraGeneracion().isBefore(instante);
            eventos.registrar(instante, "DESVIO", "Unidad " + unidad
                    + (salio ? " en ruta se desvía" : " (aún en el almacén) cambia su ruta") + " para atender el pedido "
                    + d.pedido().getCodigo() + " (" + d.pedido().getTipoEntrega().getHorasPlazo() + " h)"
                    + (d.cedido() != null ? "; el pedido " + d.cedido().getCodigo() + " pasa a otra unidad." : "."));
        }
    }

    private void avisarPlanificacion(LocalDateTime instante, List<Ruta> nuevas) {
        if (nuevas == null || nuevas.isEmpty()) return;
        int pedidos = nuevas.stream().mapToInt(r -> r.getParadas().size()).sum();
        eventos.registrar(instante, "PLANIFICACION", textoPlanificacion(nuevas.size(), pedidos));
    }

    /** Política 100 % en plazo: un pedido que vence sin entregarse se informa explícitamente (una vez). */
    private void avisarPedidosFueraDePlazo(LocalDateTime instante) {
        pedidoRepository.findAll().stream()
                .filter(p -> p.getEstado() != null && p.getEstado().esVigente())
                .filter(p -> p.getPlazoLimiteEntrega() != null && p.getPlazoLimiteEntrega().isBefore(instante))
                .filter(p -> pedidosAvisadosFueraDePlazo.add(p.getCodigo()))
                .forEach(p -> eventos.registrar(instante, "PLAZO",
                        textoPlazoVencido(p.getCodigo())));
    }

    /** Incumplimiento (no colapso: solo el escenario de colapso se detiene por esto). */
    static String textoPlazoVencido(String pedido) {
        return "Pedido " + pedido + " incumplió su plazo de entrega (sigue pendiente).";
    }

    static String textoPlanificacion(int rutas, int pedidos) {
        return "Planificación: " + rutas + (rutas == 1 ? " ruta nueva" : " rutas nuevas")
                + " para " + pedidos + (pedidos == 1 ? " pedido." : " pedidos.");
    }

    static String textoAveria(String unidad, Averia a) {
        String tipo = a.getTipo() != null ? " (" + a.getTipo().name().replace("TIPO_", "tipo ") + ")" : "";
        return "Vehículo " + unidad + " sufrió una avería" + tipo + ".";
    }

    static String textoCambioAveria(String unidad, AtencionAverias.Cambio cambio) {
        return cambio == AtencionAverias.Cambio.REINCORPORADA
                ? "Vehículo " + unidad + " se reincorporó a la flota."
                : "Vehículo " + unidad + " fue trasladado al almacén central.";
    }

    static String textoBloqueo(Bloqueo b) {
        String hasta = b.getFechaHoraFin() != null
                ? " hasta las " + b.getFechaHoraFin().toLocalTime().truncatedTo(ChronoUnit.MINUTES) : "";
        return "Bloqueo vial activo" + hasta + ": las rutas lo esquivan.";
    }

    /**
     * Detecta si el sistema colapsó en el escenario de colapso logístico (RF-73).
     * Regla de negocio exacta (no admite umbral ni porcentaje): el sistema colapsa en el instante
     * en que UN SOLO pedido (activo o ya entregado con retraso) incumple su plazo límite de entrega.
     */
    public boolean detectarColapso() {
        if (pedidosTarde > 0) {
            return true;
        }
        LocalDateTime ahora = reloj.getInstanteActual();
        return pedidoRepository.findAll().stream()
                .filter(p -> p.getEstado() != null && p.getEstado().esVigente())
                .anyMatch(p -> p.getPlazoLimiteEntrega() != null && p.getPlazoLimiteEntrega().isBefore(ahora));
    }

    /**
     * Pausa la simulación sin perder el estado: el reloj se congela y se retoma al reanudar.
     */
    public void pausar() {
        if (estado == EstadoEjecucion.EN_EJECUCION) {
            estado = EstadoEjecucion.PAUSADA;
            log.info("Simulación pausada en el instante {}", reloj.getInstanteActual());
        }
    }

    /**
     * Reanuda una simulación pausada desde el mismo instante simulado.
     */
    public void reanudar() {
        if (estado == EstadoEjecucion.PAUSADA) {
            estado = EstadoEjecucion.EN_EJECUCION;
            log.info("Simulación reanudada en el instante {}", reloj.getInstanteActual());
        }
    }

    /**
     * Detiene la corrida de la simulación y consolida los resultados (RF-73, RF-74).
     */
    public void detener() {
        EstadoEjecucion estadoPrevio = estado;
        // Se cambia el estado primero: así el ciclo deja de procesar en su siguiente vuelta
        // aunque el sistema esté cargado, y el botón Finalizar responde de inmediato
        if (estado == EstadoEjecucion.EN_EJECUCION || estado == EstadoEjecucion.PAUSADA) {
            estado = EstadoEjecucion.FINALIZADA;
        }
        if (executorService != null && !executorService.isShutdown()) {
            // shutdownNow interrumpe el ciclo en curso en lugar de esperar a que termine
            executorService.shutdownNow();
        }
        if (estadoPrevio == EstadoEjecucion.EN_EJECUCION || estadoPrevio == EstadoEjecucion.PAUSADA) {
            try {
                construirResultado(escenarioActual != null ? escenarioActual : TipoEscenario.DIA_A_DIA);
            } catch (Exception e) {
                // Si falla guardar el resultado, la simulación igual queda detenida
                log.error("No se pudo guardar el resultado de la simulación: {}", e.getMessage());
            }
        }
        log.info("Motor de simulación detenido.");
    }

    public void cambiarVelocidad(double factor) {
        double nuevoFactor = (factor <= 20.0 && factorBase > 0) ? factorBase * factor : factor;
        reloj.setFactorAceleracion(nuevoFactor);
        log.info("Motor global: Velocidad cambiada a {}x (factor aceleración reloj: {})", factor, nuevoFactor);
    }

    private void ejecutarRecargaDiaria() {
        almacenRepository.findAll().forEach(a -> {
            if (a instanceof AlmacenIntermedio) {
                ((AlmacenIntermedio) a).recargarDiario(reloj.getInstanteActual());
                almacenRepository.save(a);
            }
        });
    }

    private void registrarCostosYRutas(List<Ruta> rutas) {
        for (Ruta r : rutas) {
            if (r.getUnidadTransporte() != null && r.getUnidadTransporte().getTipo() != null) {
                String tipo = r.getUnidadTransporte().getTipo().getNombre().toUpperCase();
                if (tipo.contains("AUTO")) {
                    costoAuto += r.getCostoTotal();
                    entregasAuto += r.getParadas().size();
                } else if (tipo.contains("MOTO")) {
                    costoMoto += r.getCostoTotal();
                    entregasMoto += r.getParadas().size();
                } else {
                    costoBici += r.getCostoTotal();
                    entregasBici += r.getParadas().size();
                }
            }
        }
    }

    public ResultadoSimulacion construirResultado(TipoEscenario escenario) {
        int entregadosTotal = pedidosEnPlazo + pedidosTarde;
        double pctCumplimiento = (entregadosTotal > 0)
                ? ((double) pedidosEnPlazo / entregadosTotal) * 100.0 : 100.0;

        ResultadoSimulacion res = ResultadoSimulacion.builder()
                .codigo("SIM-" + UUID.randomUUID().toString().substring(0, 8))
                .escenario(escenario.name())
                .fechaHoraInicio(reloj.getInstanteInicio())
                .fechaHoraFin(reloj.getInstanteActual())
                .totalPedidos(totalPedidosIngresados)
                .pedidosEntregadosEnPlazo(pedidosEnPlazo)
                .pedidosEntregadosTarde(pedidosTarde)
                .porcentajeCumplimiento(Math.round(pctCumplimiento * 10.0) / 10.0)
                .costoTotalOperacion(costoAuto + costoMoto + costoBici)
                .costoTotalAuto(costoAuto)
                .costoTotalMoto(costoMoto)
                .costoTotalBicicleta(costoBici)
                .entregasAuto(entregasAuto)
                .entregasMoto(entregasMoto)
                .entregasBicicleta(entregasBici)
                .totalBloqueosOcurridos(bloqueosOcurridos)
                .totalAveriasOcurridas(averiasOcurridas)
                .instanteColapso(instanteColapsoDetectado)
                .volumenPedidosColapso(volumenPedidosColapsoDetectado)
                .build();
        res.guardar();
        resultadoRepository.save(res);
        return res;
    }
}
