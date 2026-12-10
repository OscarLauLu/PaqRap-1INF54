-- Deja la operación día a día en cero para la evaluación: borra pedidos, rutas, clientes, bloqueos, averías,
-- mantenimientos programados, alertas y movimientos de inventario. Deja la flota libre en el almacén central
-- y repone el stock de los intermedios. Conserva los catálogos: tipos de vehículo, unidades, almacenes,
-- conductores y turnos.
-- No se puede deshacer. Ejecutar con el backend de operación detenido y volver a levantarlo después.
USE paqrap_operacion;

START TRANSACTION;

DELETE FROM paradas_ruta;
DELETE FROM rutas;
DELETE FROM pedidos;
DELETE FROM cliente;
DELETE FROM bloqueos;
DELETE FROM averias;
DELETE FROM mantenimiento_programado;
DELETE FROM alertas;
DELETE FROM movimiento_inventario;
DELETE FROM resultados_simulacion;

UPDATE unidad_transporte
   SET estado_operativo   = 'DISPONIBLE',
       carga_actual       = 0,
       ubicacion_actual_x = 27,
       ubicacion_actual_y = 14;

UPDATE almacen SET stock_actual = capacidad_maxima WHERE tipo_almacen = 'INTERMEDIO';

COMMIT;

SELECT (SELECT COUNT(*) FROM pedidos)                  AS pedidos,
       (SELECT COUNT(*) FROM rutas)                    AS rutas,
       (SELECT COUNT(*) FROM cliente)                  AS clientes,
       (SELECT COUNT(*) FROM bloqueos)                 AS bloqueos,
       (SELECT COUNT(*) FROM averias)                  AS averias,
       (SELECT COUNT(*) FROM mantenimiento_programado) AS mantenimientos;
