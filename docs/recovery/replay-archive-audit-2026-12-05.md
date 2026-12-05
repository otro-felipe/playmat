# Auditoría de reintentos de archivo de Playmat

## Evidencia de producción del 5 de diciembre de 2026

| Despliegue | Ventana UTC consultada | Avisos | UUID distintos |
| --- | --- | --- | --- |
| `b7366dda` | `18:04:09.656423236Z` a `18:04:59.658022049Z` | 101 | 10 |
| `af2aadd4` | `18:49:08.471500235Z` a `18:49:58.292944111Z` | 101 | 10 |

Las ventanas contienen el mismo conjunto exacto de diez UUID, con reintentos aproximadamente cada cinco segundos. Los extremos corresponden al recorte de las consultas. El inicio y el fin del incidente siguen sin establecerse.

- Para `ef8419ff-febf-47fb-af86-aae26378127d`, la consulta autorizada `archiveOnly` devolvió `not_found` como `gameId` y como `matchId`. La consulta de fork quedó sin clasificación usable. El prefijo habitual de juego se había observado vacío.
- El control autorizado `986d6bec-a49f-426a-9aab-2649a968926a` devolvió `completed` en `archiveOnly`. La verificación previa lo encontró `ready`, con checksum presente y HEAD 200.
- Una consulta de PostgreSQL en una transacción de solo lectura comprobó el conjunto de diez UUID. Ninguno coincidió con identificadores de juegos o series, mesas físicas, forks o sus segmentos, resultados del motor, vínculos de mesas, pairings ni tombstones de retención. La búsqueda incluyó referencias de juego, serie, mesa y pairing además de las claves primarias.
- PostgreSQL sí devolvió el juego de control en estado `completed` y archivo `ready`, con checksum y objeto presentes, y su resultado quedó vinculado a una mesa vigente. La consulta devolvió indicadores de presencia. El sandbox temporal de red privada se destruyó al terminar.
- Una inspección posterior de solo lectura con acceso SSH temporal autorizado clasificó los diez UUID. Cada uno correspondía a un archivo regular `.match.json` de 272 bytes en staging, fechado el 24 de noviembre. En todos el JSON era válido, `matchId` coincidía con el nombre del archivo y `endedAt` era entero. Los diez incluían referencias de pairing y mesa y ambos campos de asiento. En todos faltaban `winsA` y `winsB`, `draws` era el entero `0` y no había `disqualified`. Se retiraron las llaves temporales y se verificó su ausencia.
- Una búsqueda distinta por los identificadores de pairing y mesa dentro de los marcadores encontró diez pairings y diez vínculos físicos. No encontró vínculos retirados, pairings cancelados, resultados del motor para esas mesas o sus alternativas, ni series o juegos de esas mesas. Sus prefijos habituales de captura estaban vacíos. El control no tenía archivos en staging.

La ausencia de ambos contadores causa `tournament_score_invalid` durante `record_match_score`, antes de registrar un resultado o llegar al almacenamiento remoto. El escáner retomaba los mismos archivos a cada pasada. XMage obtiene ambos contadores de `Match.getPlayers()`. La cancelación de una mesa aún vacía puede llamar a `removeTableByStaff`, que cierra la mesa y escribe un marcador con esta forma. Los rastros establecen el fallo de archivo. La acción concreta que originó los diez marcadores sigue sin confirmarse.

## Reproducción y cambios locales

Al arrancar, el producto escanea con `markInterrupted`. Después solicita un escaneo cada cinco segundos y comparte la promesa del escaneo en curso. La instrumentación añade etapa, código fijo y UUID relacionados de juego, serie, mesa o fork, además del segmento si corresponde.

El escáner emite `Playmat replay archive marker rejected` para un score de serie inválido y recuerda la identidad del archivo durante la vida del proceso. Mientras sus metadatos se mantengan iguales, omite leer y validar el marcador y conserva su protección de retención. Si se modifica, reemplaza o desaparece el archivo, el escáner invalida el rechazo. Los errores transitorios y la falta de un vínculo elegible siguen usando el aviso y el reintento habituales. El rechazo conserva los bytes originales y evita crear o finalizar series, publicar objetos o registrar un resultado a partir de un score inválido.

| Caso inyectado en local | Resultado observado |
| --- | --- |
| Metadato de juego inválido | Repite el aviso `record_metadata/invalid_metadata`, deja la captura en staging y devuelve 404. Al corregir el metadato, publica y abre el replay autorizado. |
| Manifiesto válido y captura ausente | La lectura autorizada del replay devuelve 409. El almacén de pruebas queda sin objeto para ese juego. |
| Fallo de carga o de verificación | El juego queda pendiente. Al recuperar el almacenamiento, publica un artefacto verificado y permite leerlo a su dueño. |
| Marcador de serie malformado o sin vínculo físico | El aviso identifica la serie y diferencia JSON inválido de `tournament_score_unbound`. |
| Marcador de torneo vinculado sin ambos contadores de victorias | El arranque emite un rechazo y los escaneos siguientes conservan el archivo sin nuevos avisos, filas de serie o score ni objetos. Otro juego se publica y abre con autorización. Al reemplazar el marcador con un score válido, se incorpora únicamente el resultado provisto. |
| Lectura dañada de un fork | Correlaciona juego, serie, mesa, fork y segmento. Retiene staging y publica el segmento al corregir la lectura. El fork sigue fuera del historial ordinario. |

Pasaron siete escenarios focalizados `PM-AC-11`, `PM-AC-11a` y `PM-AC-11b` en Node 24 y PostgreSQL 17 dentro de una red Docker interna. El caso de marcador sin victorias falló antes de aplicar la corrección. La suite completa del producto terminó con código 0 y registró 268 pruebas aprobadas, 9 omitidas y ninguna falla en 113 segundos. La revisión del writer identificó además una interrupción posible entre el renombrado del gzip y la publicación del manifiesto final. La captura ausente en esa rama genera un `ENOENT` que el escáner silencia.

Desde la raíz del worktree, con las dependencias Node del checkout disponibles, se puede repetir en una red Docker interna con datos desechables.

```sh
audit_net="playmat-archive-check-$$"
audit_db="$audit_net-db"
audit_volume="$audit_net-data"
docker network create --internal "$audit_net"
docker run -d --name "$audit_db" --network "$audit_net" --shm-size 256m \
  -e POSTGRES_HOST_AUTH_METHOD=trust -v "$audit_volume:/var/lib/postgresql/data" \
  postgres:17-alpine -c max_wal_size=512MB
until docker exec "$audit_db" pg_isready -q -U postgres; do sleep 1; done
docker run --rm --network "$audit_net" \
  -e "PLAYMAT_TEST_DATABASE_URL=postgresql://postgres@$audit_db:5432/postgres" \
  --mount "type=bind,src=$PWD,dst=/repo,readonly" -w /repo/ops/playtesting/product \
  node:24-bookworm-slim node --test --test-concurrency=2 --test-reporter=tap
docker stop "$audit_db"
docker rm "$audit_db"
docker volume rm "$audit_volume"
docker network rm "$audit_net"
```

La corrección y su validación quedaron en una rama local. La auditoría no publicó, fusionó ni desplegó cambios.
