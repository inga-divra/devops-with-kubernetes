# Todo backend

Backend for the course project ([the_project](../the_project)) of the University of Helsinki DevOps with Kubernetes course.

- `GET /todos` returns all todos as JSON, for example `[{"id":1,"text":"Learn Kubernetes","done":false}]`.
- `POST /todos` creates a todo. The body is JSON: `{"text": "Learn Kubernetes"}`. The response is `201` with the new todo, `done` is `false`.
- `PUT /todos/<id>` (exercise 4.5) sets the `done` field of a todo. The body is `{"done": true}` (or `{"done": false}`); an empty body means `{"done": true}`. The response is `200` with the todo. See [The done field](#the-done-field-exercise-45).
- `GET /healthz` (exercise 4.2) returns `200` while the process works. It does not check the database. Used by the `livenessProbe`.
- `GET /readyz` (exercise 4.2) returns `200` only when the table is set up and PostgreSQL answers `SELECT 1` within 2 seconds, otherwise `503`. Used by the `readinessProbe`. See [Health checks](#health-checks-exercise-42).
- Other paths return `404`.
- From exercise 4.6, every created todo and every changed `done` field is also published to NATS for the [broadcaster](../broadcaster). See [Todo events to NATS](#todo-events-to-nats-exercise-46).

## Validation

The backend checks every todo itself, so a too long todo is blocked even when it is sent directly with curl or Postman, not through the form of the_project:

1. The body must be JSON (`400`, reason `invalid_json`) and at most 10 KB (reason `body_too_large`).
2. It must have a `text` string (`400`, reason `missing_text`).
3. Spaces at the start and at the end are removed (`trim`). Spaces inside the text stay.
4. After that the text must not be empty (`400`, reason `empty_text`).
5. It must be at most 140 characters (`400`, reason `too_long`). The length is JavaScript `text.length`, the same way the browser counts `maxlength="140"` in the form: an emoji outside the basic range counts as 2.

A rejected todo is never inserted into PostgreSQL. The column is also `VARCHAR(140)`, so the database itself would not accept a longer text.

## Logging

Every request and every todo sent to the backend is logged to stdout (errors to stderr), one JSON object per line. Kubernetes keeps these logs, and Alloy sends them to Loki, so they can be searched in Grafana (see [monitoring](../monitoring)).

| `event` | When | Fields |
| --- | --- | --- |
| `TODO_CREATED` | the todo was saved (`201`) | `id`, `text`, `length` |
| `TODO_REJECTED` | the todo was not accepted (`400`), logged before the response is sent | `reason`, `text` and `length` (or `body` for invalid JSON) |
| `TODO_FAILED` | the database did not answer (`503`) | `reason`, `text`, `length` |
| `HTTP_REQUEST` | every request, when the response is sent. Successful `/healthz` and `/readyz` probe requests are not logged, failed ones are | `method`, `path`, `status`, `duration_ms` |
| `READINESS_FAILED` | `/readyz` answered `503` because the database did not answer | `reason` |
| `TODO_UPDATED` | `PUT /todos/<id>` saved the done field (`200`) | `id`, `done`, `changed` (exercise 4.6: `false` when it already had this value) |
| `TODO_UPDATE_REJECTED` | `PUT /todos/<id>` was not accepted: `400` (`invalid_id`, `invalid_json`, `invalid_done`, `body_too_large`) or `404` (`not_found`) | `reason`, `id` |
| `TODO_UPDATE_FAILED` | `PUT /todos/<id>`: the database did not answer (`503`) | `reason`, `id` |
| `TODO_EVENT_PUBLISHED` | exercise 4.6: the event was given to NATS (`buffered: true` while the client reconnects) | `event_id`, `type`, `id`, `subject` |
| `TODO_EVENT_NOT_PUBLISHED` | exercise 4.6: the todo was saved, but NATS is not connected, so its event is lost | `reason`, `event_id`, `type`, `id` |
| `NATS_CONNECTED`, `NATS_DISCONNECTED`, `NATS_UNAVAILABLE`, `NATS_DISABLED` | exercise 4.6: the NATS connection | `server`, `subject`, `reason` |
| `TODOS_LIST_FAILED`, `DB_CONNECTED`, `DB_UNAVAILABLE`, `DB_CONNECTION_ERROR`, `SERVER_STARTED` | database and server state | `reason` and similar |

Every line also has `time` and `outcome` (`ok`, `created`, `updated`, `rejected`, `failed` or `error`). Example of a rejected todo:

```json
{"time":"2026-12-22T09:41:11.579Z","event":"TODO_REJECTED","outcome":"rejected","status":400,"reason":"too_long","text":"TOO-LONG-TODO-2.10 xxxx...","length":165,"max_length":140}
```

Request headers, the database password and other secrets are never logged.

## PostgreSQL

The todos are saved in a PostgreSQL database, so they stay after the backend pod or the database pod restarts.

PostgreSQL (`postgres:17`) runs as the StatefulSet `todo-postgres` with one replica in the `project` namespace. Its data is on a volume created from `volumeClaimTemplates` with the K3s `local-path` storage class. The PersistentVolumeClaim `todo-postgres-data-todo-postgres-0` stays when the pod is deleted, so the data is kept.

This database is separate from the Ping-pong database (`postgres` in the `exercises` namespace). It has its own StatefulSet, Service, Secret and volume.

When the backend connects to the database, it creates the table if it does not exist. Existing todos are never deleted:

```sql
CREATE TABLE IF NOT EXISTS todos (id SERIAL PRIMARY KEY, text VARCHAR(140) NOT NULL);
-- exercise 4.5, in its own transaction with SET LOCAL lock_timeout = '5s'
ALTER TABLE todos ADD COLUMN IF NOT EXISTS done BOOLEAN NOT NULL DEFAULT FALSE;
```

The queries use parameters (`$1`, `$2`), so the todo text is never put into the SQL string:

```sql
SELECT id, text, done FROM todos ORDER BY id;
INSERT INTO todos (text) VALUES ($1) RETURNING id, text, done;
-- exercise 4.6: also returns the value before the update
UPDATE todos AS t SET done = $2
  FROM (SELECT id, done FROM todos WHERE id = $1 FOR UPDATE) AS old
  WHERE t.id = old.id
  RETURNING t.id, t.text, t.done, old.done AS old_done;
```

If the database is not ready yet, the backend keeps trying to connect every 3 seconds. While the database is not available, `GET /todos` and `POST /todos` return `503` (never an empty list). The project page then shows `Could not load todos, try again later.`

## Configuration

The source code has no hard-coded ports, hosts or credentials. All settings are environment variables without default values. If one is missing, the backend prints `Environment variable ... is not set` and stops.

| Variable | Value in Kubernetes | Where it is set |
| --- | --- | --- |
| `PORT` | `3000` | `manifests/deployment.yaml` (must match `targetPort` of `todo-backend-svc`) |
| `PGHOST` | `todo-postgres-svc` | `manifests/deployment.yaml` |
| `PGPORT` | `5432` | `manifests/deployment.yaml` |
| `PGDATABASE` | key `POSTGRES_DB` | Secret `todo-postgres-secret` |
| `PGUSER` | key `POSTGRES_USER` | Secret `todo-postgres-secret` |
| `PGPASSWORD` | key `POSTGRES_PASSWORD` | Secret `todo-postgres-secret` |
| `NATS_URL` (exercise 4.6, optional) | `nats://nats.nats.svc.cluster.local:4222` | `project/manifests/todo-backend-deployment.yaml`. Without it no events are sent (`NATS_DISABLED`) |
| `NATS_SUBJECT` (exercise 4.6, optional, default `todos`) | `todos.<namespace>`, for example `todos.project` | the same file, from `POD_NAMESPACE` (Downward API) |

The PostgreSQL StatefulSet reads the same Secret with `envFrom`, so the database is created with the same database name, user and password.

## Database Secret

The Secret is **not** in the repository, because the repository is public. Create it by hand before PostgreSQL is deployed. The password is generated randomly and is not printed:

```bash
kubectl create secret generic todo-postgres-secret -n project \
  --from-literal=POSTGRES_DB=todos \
  --from-literal=POSTGRES_USER=todo \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)"
```

Check that it exists (the values are not shown):

```bash
kubectl describe secret todo-postgres-secret -n project
```

PostgreSQL uses these values only the first time, when the data volume is empty. If the Secret is created again later with another password, the database still has the old password. Then the backend cannot connect.

## Docker

Run these commands from the `todo_backend` directory.

Build the image:

```bash
docker build -t ingadivra/todo-backend:2.10 .
```

Push the image to Docker Hub:

```bash
docker push ingadivra/todo-backend:2.10
```

The Dockerfile installs the `pg` package with `npm ci --omit=dev` from `package-lock.json`.

Run the backend locally (from the `todo_backend` directory) against a local PostgreSQL:

```bash
npm install
PORT=3002 PGHOST=localhost PGPORT=5432 PGDATABASE=todos PGUSER=todo PGPASSWORD=<password> node index.js
```

## Kubernetes

All resources are in the `project` namespace, together with the_project.

The `manifests` directory contains:

- `postgres.yaml`: the headless Service `todo-postgres-svc` (port `5432`, `clusterIP: None`) and the StatefulSet `todo-postgres`
- `deployment.yaml`: the todo-backend Deployment
- `service.yaml`: the ClusterIP Service `todo-backend-svc` (port `2347` → container port `3000`)

There is no Ingress: only the_project calls todo-backend, inside the cluster, at `http://todo-backend-svc:2347/todos`. From another namespace the full name is needed: `http://todo-backend-svc.project:2347/todos`.

Run these commands from the repository root.

1. Create the namespace and the Secret (see above):

   ```bash
   kubectl apply -f namespaces/project.yaml
   ```

2. Deploy PostgreSQL and wait until it is ready:

   ```bash
   kubectl apply -f todo_backend/manifests/postgres.yaml
   kubectl rollout status statefulset/todo-postgres -n project
   kubectl get statefulset,pods,pvc -n project
   ```

3. Check the SQL connection inside the database pod:

   ```bash
   kubectl exec -n project todo-postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT version();"'
   ```

4. Deploy todo-backend:

   ```bash
   kubectl apply -f todo_backend/manifests
   kubectl rollout status deployment/todo-backend -n project
   kubectl logs -n project deployment/todo-backend
   ```

   The log shows `Connected to PostgreSQL at todo-postgres-svc:5432, database todos`.

5. Check the API from inside the cluster with a temporary BusyBox pod:

   ```bash
   kubectl run -it --rm debug -n project --image=busybox --restart=Never -- wget -qO- http://todo-backend-svc:2347/todos
   ```

   Create a todo from inside the cluster:

   ```bash
   kubectl run -it --rm debug -n project --image=busybox --restart=Never -- wget -qO- --header 'Content-Type: application/json' --post-data '{"text":"Created with wget"}' http://todo-backend-svc:2347/todos
   ```

6. See the todos in the database:

   ```bash
   kubectl exec -n project todo-postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT * FROM todos;"'
   ```

## Check that the todos are kept

Create a few todos at http://localhost:8081/.

Delete the backend pod. The Deployment creates a new one, and the todos are still there:

```bash
kubectl delete pod -n project -l app=todo-backend
kubectl rollout status deployment/todo-backend -n project
```

Delete the PostgreSQL pod. The StatefulSet creates `todo-postgres-0` again with the same PersistentVolumeClaim, and the todos are still there:

```bash
kubectl delete pod -n project todo-postgres-0
kubectl rollout status statefulset/todo-postgres -n project
```

While the database pod is starting, the page can show `Could not load todos, try again later.` for a few seconds.

## Check validation and logs (Exercise 2.10)

The monitoring stack must be running, see [monitoring/README.md](../monitoring/README.md).

todo-backend has no Ingress, so open a port forward to its Service. Keep this command running in its own terminal:

```bash
kubectl port-forward -n project svc/todo-backend-svc 2347:2347
```

In another terminal, send a todo that is longer than 140 characters. It starts with a marker that is easy to search for:

```bash
MSG="TOO-LONG-TODO-2.10-$(date +%s) $(printf 'x%.0s' $(seq 1 140))"
echo "${MSG:0:30}... length ${#MSG}"
curl -s -w '\nHTTP %{http_code}\n' -X POST -H 'Content-Type: application/json' -d "{\"text\":\"$MSG\"}" http://localhost:2347/todos
```

The answer is `{"error":"Todo text must be at most 140 characters"}` and `HTTP 400`.

Check that it was not saved (both commands print `0`):

```bash
curl -s http://localhost:2347/todos | grep -c TOO-LONG-TODO-2.10
kubectl exec -n project todo-postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT count(*) FROM todos WHERE text LIKE '"'"'TOO-LONG-TODO-2.10%'"'"';"'
```

Send a valid todo. The answer is the new todo and `HTTP 201`, and it is in the list:

```bash
curl -s -w '\nHTTP %{http_code}\n' -X POST -H 'Content-Type: application/json' -d '{"text":"Valid todo for exercise 2.10"}' http://localhost:2347/todos
curl -s http://localhost:2347/todos
```

See the log lines with `kubectl`:

```bash
kubectl logs -n project deployment/todo-backend --tail=20
kubectl logs -n project deployment/todo-backend | grep TODO_REJECTED
```

See them in Grafana:

```bash
kubectl port-forward --namespace monitoring svc/grafana 3000:80
```

Open http://localhost:3000 (`admin` / `admin`) → **Explore** → data source **Loki** → **Code** mode. First check in the **Label browser** that the label `namespace` has the value `project`. Then run:

```logql
{namespace="project"} |= "TOO-LONG-TODO-2.10"
```

```logql
{namespace="project"} |= "TODO_REJECTED"
```

The log lines are JSON, so Loki can parse them and filter by field:

```logql
{namespace="project"} | json | event="TODO_REJECTED" | reason="too_long"
```

```logql
{namespace="project"} | json | event=~"TODO_CREATED|TODO_REJECTED"
```

The old todos are still there: open http://localhost:8081/ or run `curl -s http://localhost:2347/todos`. Only the backend image changed. The database, its volume and its Secret are the same.

## Health checks (exercise 4.2)

In GKE ([../project/manifests/todo-backend-deployment.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/manifests/todo-backend-deployment.yaml)) the Deployment has two probes. They check different things on purpose:

| Probe | Path | Checks | When it fails |
| --- | --- | --- | --- |
| `readinessProbe` | `/readyz` | PostgreSQL answers `SELECT 1` (2 s timeout) | after 2 failed checks (every 5 s) the pod is taken out of `todo-backend-svc`; it comes back by itself when the database answers again |
| `livenessProbe` | `/healthz` | the Node.js process answers HTTP | after 3 failed checks (every 10 s) the container is restarted |

The database is checked only by readiness. A PostgreSQL outage makes the backend **not Ready**, but it is not restarted: a restart cannot repair the database, and it would only cause a restart loop. When PostgreSQL is back, the connection pool connects again and the pod becomes Ready without a restart.

The `/readyz` answer is short (`database not available`), without host names or error details. The real error is logged as `READINESS_FAILED`. The frontend's own readiness check also asks this endpoint, see [../the_project/README.md](../the_project/README.md).

The k3d manifests in [manifests](manifests) are not changed; they still use the image `ingadivra/todo-backend:2.10`.

## The done field (exercise 4.5)

A todo has a `done` field, `false` when the todo is created. `PUT /todos/<id>` changes it:

```bash
curl -i -X PUT -H 'Content-Type: application/json' -d '{"done": true}' http://localhost:3002/todos/1
```

```json
{"id":1,"text":"Learn Kubernetes","done":true}
```

| Request | Response |
| --- | --- |
| `{"done": true}`, `{"done": false}` or an empty body (= `true`) | `200` with the todo |
| the same request again | `200` with the same todo: PUT sets the value, so repeating it is safe |
| id not a positive whole number (`0`, `-1`, `abc`, `1.5`, `01`, more than `2147483647`) | `400`, nothing is changed |
| body not JSON, or `done` not `true`/`false` (`"yes"`, `1`) | `400`, nothing is changed |
| no todo with this id | `404` |
| database not available | `503` |
| `GET`, `DELETE` or another method on `/todos/<id>` | `405` with `Allow: PUT` |

The id is checked before the database is asked, and it is sent to PostgreSQL as a parameter. `GET /todos` and `POST /todos` also return `done`.

### Database migration

The backend adds the column on start, after `CREATE TABLE IF NOT EXISTS`:

```sql
ALTER TABLE todos ADD COLUMN IF NOT EXISTS done BOOLEAN NOT NULL DEFAULT FALSE;
```

- It only adds a column. No todo is deleted or changed; existing todos get `done = false`.
- `IF NOT EXISTS`: on every later start nothing happens, so the same code runs in a new and in an existing database.
- In PostgreSQL 11 and newer, a column with a constant default is added without rewriting the table, so it takes a moment even with many rows.
- `ALTER TABLE` needs a short exclusive lock. It runs in its own transaction with `SET LOCAL lock_timeout = '5s'`: if something holds the table, for example a running `pg_dump` of the backup CronJob, the backend gives up after 5 seconds, stays not Ready and tries again 3 seconds later. Other queries are not stuck behind it.
- The older backend (exercise 4.4 and before) still works with the new table: it does not read `done`, and new rows get the default `false`. So going back to the old image needs no database change.

## Todo events to NATS (exercise 4.6)

After a todo is saved in PostgreSQL, the backend publishes one event to NATS. The [broadcaster](../broadcaster) turns it into a notification for an external service.

| Request | Event `type` | Sent when |
| --- | --- | --- |
| `POST /todos` → `201` | `created` | always |
| `PUT /todos/<id>` → `200` | `done` or `undone` | only when `done` really changed. The same request again answers `200` as before (exercise 4.5), but sends no second event |
| any `400`, `404`, `503` | none | nothing was saved |

The event is JSON, for example:

```json
{"event_id":"43875383-f78c-41a7-8d94-d7f044be4fff","type":"created","todo":{"id":12,"text":"Buy milk","done":false},"time":"2026-12-29T06:39:52.170Z"}
```

`event_id` is new for every event, so a receiver can recognise a duplicate.

**NATS is not needed for the todos.** The backend connects to NATS in the background and reconnects by itself. `/readyz` does not check NATS. When NATS is down, `POST` and `PUT` still answer `201` and `200`, and only the event is lost (`TODO_EVENT_NOT_PUBLISHED`). While the client is reconnecting, NATS keeps the event in its buffer and sends it after the reconnect. The exercise allows a lost message, never a duplicate.

**At most once.** The event is published once, after the database answered, and Core NATS never delivers it again. Two `PUT` requests at the same time on the same todo send only one event: the `UPDATE` locks the row (`FOR UPDATE`), so only the first one sees a change.

**Subjects.** All environments use the same NATS (namespace `nats`), so the subject has the namespace in it: `todos.project` for `main`, `todos.ex-4-6` for the branch `ex-4-6`. A branch never sends notifications for `main`, and the other way round.

