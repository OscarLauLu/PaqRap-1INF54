package com.paqrap.logistics.simulacion.model;

import com.paqrap.logistics.flota.model.Averia;
import com.paqrap.logistics.pedidos.model.EstadoPedido;
import com.paqrap.logistics.pedidos.model.Pedido;
import com.paqrap.logistics.planificacion.model.EstadoRuta;
import com.paqrap.logistics.planificacion.model.ParadaRuta;
import com.paqrap.logistics.planificacion.model.Ruta;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;

/**
 * Historial de averías para el operador: qué pasó, qué pedidos llevaba la unidad y cuánta holgura les queda.
 * Con la holgura el operador ve si una avería tipo 1 (2 h detenida) puede esperar o si hace falta socorrerla
 * (por ejemplo, si la unidad estaba por entregar un pedido con poco margen).
 * <p>
 * Guarda, por avería, los pedidos que la unidad tenía pendientes al momento de la falla; el estado actual
 * de cada pedido se consulta al armar la respuesta.
 */
public class HistorialAverias {

    /** Pedidos pendientes de la unidad al momento de cada avería (código de avería → códigos de pedido). */
    private final Map<String, List<String>> pedidosPorAveria = new ConcurrentHashMap<>();

    public void limpiar() {
        pedidosPorAveria.clear();
    }

    /** Anota los pedidos que la unidad llevaba al averiarse (una vez por avería). */
    public void registrar(Averia a, Ruta rutaEnCurso) {
        if (a == null || a.getCodigo() == null || pedidosPorAveria.containsKey(a.getCodigo())) return;
        List<String> codigos = new ArrayList<>();
        if (rutaEnCurso != null) {
            for (ParadaRuta p : rutaEnCurso.getParadas()) {
                if (!p.isEntregada() && p.getPedido() != null && p.getPedido().getCodigo() != null) {
                    codigos.add(p.getPedido().getCodigo());
                }
            }
        }
        pedidosPorAveria.put(a.getCodigo(), codigos);
    }

    /**
     * Arma el historial, de la avería más reciente a la más antigua.
     *
     * @param pedido busca un pedido por su código (null si ya no existe)
     * @param rutas  rutas de la operación o de la sesión (para la llegada estimada y el socorro)
     */
    public List<Map<String, Object>> construir(Collection<Averia> averias, Function<String, Pedido> pedido,
                                               Collection<Ruta> rutas, LocalDateTime ahora) {
        List<Map<String, Object>> lista = new ArrayList<>();
        if (averias == null || ahora == null) return lista;
        List<Averia> ordenadas = averias.stream()
                .filter(a -> a.getFechaHoraEvento() != null && !a.getFechaHoraEvento().isAfter(ahora))
                .sorted(Comparator.comparing(Averia::getFechaHoraEvento).reversed())
                .toList();
        for (Averia a : ordenadas) {
            lista.add(fila(a, pedido, rutas, ahora));
        }
        return lista;
    }

    private Map<String, Object> fila(Averia a, Function<String, Pedido> buscar, Collection<Ruta> rutas, LocalDateTime ahora) {
        String unidad = a.getUnidad() != null ? a.getUnidad().getCodigo() : null;
        // Mientras una tipo 1 está detenida, su ruta aún no tiene corridas las 2 h (se corren completas al
        // reincorporarse, AtencionAverias#correrHorario): se suman aquí
        Duration demora = (!a.isResuelta() && !a.seTrasladaAlCentral() && a.getHoraReincorporacion() != null)
                ? Duration.between(a.getFechaHoraEvento(), a.getHoraReincorporacion())
                : Duration.ZERO;
        if (demora.isNegative()) demora = Duration.ZERO;

        String socorro = null;
        List<Map<String, Object>> pedidos = new ArrayList<>();
        Long holguraMin = null;
        Long margenMin = null;
        for (String codigo : pedidosPorAveria.getOrDefault(a.getCodigo(), List.of())) {
            Pedido p = buscar.apply(codigo);
            if (p == null) continue;
            ParadaRuta parada = paradaPendiente(rutas, codigo);
            Ruta ruta = parada != null ? parada.getRuta() : null;
            boolean entregado = p.getEstado() == EstadoPedido.ENTREGADO;
            String lleva = p.getUnidadAsignadaId();
            if (ruta != null && ruta.getRescate() != null && a.getCodigo().equals(ruta.getRescate().getCodigoAveria())) {
                socorro = ruta.getUnidadTransporte() != null ? ruta.getUnidadTransporte().getCodigo() : socorro;
            }
            LocalDateTime llegada = null;
            if (!entregado && parada != null && parada.getHoraEstimadaLlegada() != null) {
                boolean enLaAveriada = ruta.getUnidadTransporte() != null && unidad != null
                        && unidad.equals(ruta.getUnidadTransporte().getCodigo());
                llegada = enLaAveriada ? parada.getHoraEstimadaLlegada().plus(demora) : parada.getHoraEstimadaLlegada();
            }
            Long holgura = null;
            Long margen = null;
            if (!entregado && p.getPlazoLimiteEntrega() != null) {
                holgura = Duration.between(ahora, p.getPlazoLimiteEntrega()).toMinutes();
                holguraMin = holguraMin == null ? holgura : Math.min(holguraMin, holgura);
                if (llegada != null) {
                    margen = Duration.between(llegada, p.getPlazoLimiteEntrega()).toMinutes();
                    margenMin = margenMin == null ? margen : Math.min(margenMin, margen);
                }
            }
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("codigo", codigo);
            m.put("estado", p.getEstado() != null ? p.getEstado().name() : null);
            m.put("unidad", lleva);
            m.put("plazoLimite", p.getPlazoLimiteEntrega());
            m.put("llegadaEstimada", llegada);
            m.put("holguraMin", holgura);
            m.put("margenMin", margen);
            pedidos.add(m);
        }
        // También se reconoce el socorro si ya entregó todo (su ruta pudo completarse)
        if (socorro == null && rutas != null) {
            socorro = rutas.stream()
                    .filter(r -> r.getRescate() != null && a.getCodigo().equals(r.getRescate().getCodigoAveria()))
                    .map(r -> r.getUnidadTransporte() != null ? r.getUnidadTransporte().getCodigo() : null)
                    .findFirst().orElse(null);
        }

        Map<String, Object> f = new LinkedHashMap<>();
        f.put("codigo", a.getCodigo());
        f.put("unidad", unidad);
        f.put("tipo", a.getTipo() != null ? a.getTipo().name() : null);
        f.put("instante", a.getFechaHoraEvento());
        f.put("horaReincorporacion", a.getHoraReincorporacion());
        f.put("finEnElLugar", a.getFechaHoraEvento().plusHours(a.horasEnElLugar()));
        f.put("resuelta", a.isResuelta());
        f.put("estado", estado(a, ahora));
        f.put("socorro", socorro);
        f.put("holguraMinimaMin", holguraMin);
        f.put("margenMinimoMin", margenMin);
        f.put("decision", decision(a, socorro, margenMin, pedidos));
        f.put("pedidos", pedidos);
        return f;
    }

    private static String estado(Averia a, LocalDateTime ahora) {
        if (a.isResuelta()) return "Reincorporada";
        if (a.seTrasladaAlCentral() && !ahora.isBefore(a.getFechaHoraEvento().plusHours(a.horasEnElLugar()))) {
            return "En el almacén central";
        }
        return "Detenida en el lugar";
    }

    /** Qué hizo (o hará) el sistema con la carga, en palabras del operador. */
    private static String decision(Averia a, String socorro, Long margenMin, List<Map<String, Object>> pedidos) {
        boolean pendientes = pedidos.stream().anyMatch(p -> !"ENTREGADO".equals(p.get("estado")));
        if (socorro != null) return "Socorrida por " + socorro + " (trasvase de la carga).";
        if (pedidos.isEmpty()) return "Sin carga al averiarse: no requiere socorro.";
        if (!pendientes) return "Todos sus pedidos ya se entregaron.";
        if (a.seTrasladaAlCentral()) {
            return "Sin socorro disponible a tiempo: la carga vuelve a planificarse desde el central.";
        }
        if (margenMin != null && margenMin < 0) {
            return "Esperar las 2 h hace llegar tarde un pedido: requiere socorro.";
        }
        return "Puede esperar las 2 h: sus pedidos siguen llegando a tiempo.";
    }

    /** Parada aún sin entregar de ese pedido en una ruta vigente (o la última conocida). */
    private static ParadaRuta paradaPendiente(Collection<Ruta> rutas, String codigoPedido) {
        if (rutas == null) return null;
        ParadaRuta encontrada = null;
        for (Ruta r : rutas) {
            for (ParadaRuta p : r.getParadas()) {
                if (p.getPedido() == null || !codigoPedido.equals(p.getPedido().getCodigo())) continue;
                if (p.getRuta() == null) p.setRuta(r);
                if (!p.isEntregada() && r.getEstado() != EstadoRuta.COMPLETADA) return p;
                encontrada = p;
            }
        }
        return encontrada;
    }
}
