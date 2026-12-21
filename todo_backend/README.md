# Todo backend

Backend for the course project ([the_project](../the_project)) of the University of Helsinki DevOps with Kubernetes course.

- `GET /todos` returns all todos as JSON, for example `[{"id":1,"text":"Learn Kubernetes"}]`.
- `POST /todos` creates a todo. The body is JSON: `{"text": "Learn Kubernetes"}`. The response is `201` with the new todo.
  - The text is trimmed. It must not be empty and must be at most 140 characters, otherwise the response is `400` with an error message.
- Other paths return `404`.

## PostgreSQL

The todos are saved in a PostgreSQL database, so they stay after the backend pod or the database pod restarts.

PostgreSQL (`postgres:17`) runs as the StatefulSet `todo-postgres` with one replica in the `project` namespace. Its data is on a volume created from `volumeClaimTemplates` with the K3s `local-path` storage class. The PersistentVolumeClaim `todo-postgres-data-todo-postgres-0` stays when the pod is deleted, so the data is kept.

This database is separate from the Ping-pong database (`postgres` in the `exercises` namespace). It has its own StatefulSet, Service, Secret and volume.

When the backend connects to the database, it creates the table if it does not exist. Existing todos are never deleted:

```sql
CREATE TABLE IF NOT EXISTS todos (id SERIAL PRIMARY KEY, text VARCHAR(140) NOT NULL);
```

The queries use parameters (`$1`), so the todo text is never put into the SQL string:

```sql
SELECT id, text FROM todos ORDER BY id;
INSERT INTO todos (text) VALUES ($1) RETURNING id, text;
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
docker build -t ingadivra/todo-backend:2.8 .
```

Push the image to Docker Hub:

```bash
docker push ingadivra/todo-backend:2.8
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
