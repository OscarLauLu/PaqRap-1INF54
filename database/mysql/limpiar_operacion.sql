-- Deja la operación día a día en cero: borra TODOS los pedidos y rutas, libera la flota en el almacén
-- central y repone el stock de los intermedios. No toca clientes, bloqueos, averías ni la flota en sí.
-- No se puede deshacer. Ejecutar con el backend de operación detenido y volver a levantarlo después.
USE paqrap_operacion;

START TRANSACTION;

DELETE FROM paradas_ruta;
DELETE FROM rutas;
DELETE FROM pedidos;

UPDATE unidad_transporte
   SET estado_operativo   = IF(estado_operativo IN ('EN_RUTA', 'EN_REFRIGERIO'), 'DISPONIBLE', estado_operativo),
       carga_actual       = 0,
       ubicacion_actual_x = 27,
       ubicacion_actual_y = 14;

UPDATE almacen SET stock_actual = capacidad_maxima WHERE tipo_almacen = 'INTERMEDIO';

COMMIT;

SELECT (SELECT COUNT(*) FROM pedidos) AS pedidos, (SELECT COUNT(*) FROM rutas) AS rutas;
