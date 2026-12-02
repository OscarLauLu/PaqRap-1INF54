# BD de operación en MySQL (VM del equipo)

El backend de **Operación** (servicio `app` del `docker-compose.yml`, puerto 8082) puede usar
H2 en memoria (perfil `default`, valor por defecto) o el MySQL 8.4 instalado en la VM
(perfil `mysql`). El backend de **Simulación** (`app-simulacion`, puerto 8081) **siempre** usa H2:
las simulaciones 5D y de colapso no se guardan en MySQL.

| Pieza | Valor |
|---|---|
| Servidor | MySQL 8.4 en la VM, puerto 3306 (no accesible desde fuera: firewall de la red) |
| Base de datos | `paqrap_operacion` |
| Usuario de la app | `paqrap`, con `ALL PRIVILEGES` solo sobre `paqrap_operacion` |
| Hosts de `paqrap` | `172.%` (contenedores Docker) y `localhost` (Workbench / túnel SSH) |
| Administración | `root@localhost`, solo desde Workbench por túnel SSH |
| Esquema | `V1__schema_paqrap_mysql.sql` (este directorio), creado a mano una vez |
| Datos base | `backend/src/main/resources/data-mysql.sql`, se ejecuta en cada arranque (idempotente) |

Las contraseñas **nunca** van en el repo: solo en el `.env` de la VM (está en `.gitignore`).

## Activar MySQL en la VM

En la carpeta del despliegue (`~/PaqRap-1INF54`), crear `.env` con permisos `600`:

```
PAQRAP_PERFIL_OPERACION=mysql
APP_DB_HOST=host.docker.internal
APP_DB_PORT=3306
APP_DB_NAME=paqrap_operacion
APP_DB_USER=paqrap
APP_DB_PASSWORD=<contraseña de paqrap>
APP_DB_SSL=false
```

y recrear solo el backend de operación:

```bash
sudo docker compose build app
sudo docker compose up -d --no-deps app
```

**Volver a H2 (1 minuto):** cambiar en `.env` `PAQRAP_PERFIL_OPERACION=default` y repetir el
`up -d --no-deps app`. Los datos de MySQL quedan intactos.

## Conectarse con Workbench

Método *mysql + SSH tunnel*: SSH `1inf54.983.9i@1inf54-983-9i.inf.pucp.edu.pe:22` (contraseña de
la VM), MySQL en `127.0.0.1:3306`, usuario `paqrap` o `root`, esquema `paqrap_operacion`.

## Reglas para el equipo (importante)

1. **Semillas duplicadas.** `data.sql` (H2) y `data-mysql.sql` (MySQL) deben tener los mismos
   datos base. Si cambia la flota, los almacenes, los turnos o los clientes en uno, cambiar el
   otro (y `ParametrosSimulacion` si es la flota). Hoy: 144 unidades (28 autos, 52 motos,
   64 bicicletas), según el correo del coordinador.
2. **Cambios de entidades.** Hibernate (`ddl-auto: update`) agrega columnas o tablas nuevas solo,
   pero **no** modifica ni borra columnas. Actualizar también `V1__schema_paqrap_mysql.sql`.
3. **Enums persistidos.** Las tablas tienen `CHECK` con los valores de cada enum
   (`EstadoPedido`, `TipoEntrega`, `EstadoRuta`, ...). Si se agrega un valor, ampliar el `CHECK`
   en el script y en la BD (`ALTER TABLE ... DROP CHECK ...; ADD CONSTRAINT ...`), o los INSERT
   con el valor nuevo fallarán.
4. **Archivos de mantenimiento nuevos.** `PlanMantenimientoService` solo **agrega** a
   `mantenimiento_programado` lo que falta: no borra lo viejo. Al recibir un archivo corregido
   del docente, antes de reiniciar `app`:
   ```sql
   DELETE FROM paqrap_operacion.mantenimiento_programado;
   ```
   La tabla se vuelve a llenar sola desde `datos/mantenimiento/` al arrancar.
5. **Una sola instancia de operación por BD.** No levantar dos backends con perfil `mysql` contra
   la misma base al mismo tiempo (duplican ciclos de planificación y escrituras).
6. **Pruebas personales con H2.** La BD de MySQL es compartida: lo que cargue uno lo ven todos.
   Para pruebas locales usar el perfil `default`.

## Empezar de cero (borra todos los datos de operación)

Desde Workbench como root, sentencia por sentencia:

```sql
DROP DATABASE paqrap_operacion;
CREATE DATABASE paqrap_operacion CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

Luego abrir y ejecutar completo `V1__schema_paqrap_mysql.sql` (con `USE paqrap_operacion;`).
Los permisos de `paqrap` sobre `paqrap_operacion.*` se conservan tras el `DROP`.
