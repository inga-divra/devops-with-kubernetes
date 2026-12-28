# Ping-pong

Ping-pong application for the University of Helsinki DevOps with Kubernetes course.

The current code (image `4.1`, exercise 4.1):

- `GET /` responds with `pong 0`, then `pong 1`, `pong 2` and so on. In GKE, clients use `/pingpong` and the HTTPRoute rewrites it to `/`. `GET /pingpong` gives the same answer, for the local k3d Ingress, which does not rewrite.
- `GET /ready` responds with `200 ready` only when the database is set up and answers `SELECT 1` within 2 seconds, otherwise `503`. It is the readinessProbe of the Deployment and does not change the counter.
- `GET /healthz` responds with `200 ok`. It is the health check of the GKE load balancer. It does not use the database and does not change the counter.
- `GET /pings` responds with the current number of pongs as plain text, for example `3`. It does not change the counter. The Log output application uses this endpoint.
- Other paths return `404`.

Older images, used by the manifests of earlier exercises:

| Image | Counter | Health check path | Used by |
| --- | --- | --- | --- |
| `2.7` | `GET /pingpong` | none | k3d (`manifests`) until exercise 4.1 |
| `3.1` | `GET /pingpong` | none | exercise 3.1 (`manifests-gke`) |
| `3.2` | `GET /pingpong` | `GET /` → `200 ok` | exercises 3.2 and 3.3 (`manifests-gke-ingress`) |
| `3.4` | `GET /` | `GET /healthz` → `200 ok` | exercise 3.4 (`manifests-gke-rewrite`) |
| `4.1` | `GET /` and `GET /pingpong` | `GET /healthz` → `200 ok`, readiness `GET /ready` | k3d (`manifests`) from exercise 4.1 |

## PostgreSQL counter

The counter is saved in a PostgreSQL database, so it continues from the same number after the ping-pong pod or the database pod restarts.

PostgreSQL (`postgres:17`) runs as a StatefulSet with one replica. Its data is on a volume created from `volumeClaimTemplates` with the K3s `local-path` storage class. The PersistentVolumeClaim `postgres-data-postgres-0` stays when the pod is deleted, so the data is kept.

When the application connects to the database, it creates the table and the counter row if they do not exist. Existing data is never overwritten:

```sql
CREATE TABLE IF NOT EXISTS pingpong_counter (id INTEGER PRIMARY KEY, value INTEGER NOT NULL);
INSERT INTO pingpong_counter (id, value) VALUES ($1, 0) ON CONFLICT (id) DO NOTHING;
```

`GET /pingpong` increases the counter with one atomic statement. It returns the value before the increase, so parallel requests never get the same number:

```sql
UPDATE pingpong_counter SET value = value + 1 WHERE id = $1 RETURNING value - 1 AS pong;
```

`GET /pings` reads the value:

```sql
SELECT value FROM pingpong_counter WHERE id = $1;
```

All queries use parameters (`$1`).

If the database is not ready yet, the application keeps trying to connect every 3 seconds. While the database is not available, `/pingpong` and `/pings` return `503`. The counter is never shown as `0` because of a database problem. Log output then shows `Ping / Pongs: unavailable`.

## Configuration

The source code has no hard-coded ports, hosts or credentials. All settings are environment variables without default values. If one is missing, the application prints `Environment variable ... is not set` and stops.

| Variable | Value in Kubernetes | Where it is set |
| --- | --- | --- |
| `PORT` | `3000` | `manifests/deployment.yaml` |
| `PGHOST` | `postgres-svc` | `manifests/deployment.yaml` |
| `PGPORT` | `5432` | `manifests/deployment.yaml` |
| `PGDATABASE` | key `POSTGRES_DB` | Secret `postgres-secret` |
| `PGUSER` | key `POSTGRES_USER` | Secret `postgres-secret` |
| `PGPASSWORD` | key `POSTGRES_PASSWORD` | Secret `postgres-secret` |

The PostgreSQL StatefulSet reads the same Secret with `envFrom`, so the database is created with the same database name, user and password.

## Database Secret

The Secret is **not** in the repository, because the repository is public. Create it by hand before PostgreSQL is deployed. The password is generated randomly and is not printed:

```bash
kubectl create secret generic postgres-secret -n exercises \
  --from-literal=POSTGRES_DB=pingpong \
  --from-literal=POSTGRES_USER=pingpong \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)"
```

Check that it exists (the values are not shown):

```bash
kubectl describe secret postgres-secret -n exercises
```

PostgreSQL uses these values only the first time, when the data volume is empty. If the Secret is created again later with another password, the database still has the old password. Then ping-pong cannot connect.

## Docker

Run these commands from the `ping_pong` directory.

Build the image:

```bash
docker build -t ingadivra/ping-pong:2.7 .
```

Push the image to Docker Hub:

```bash
docker push ingadivra/ping-pong:2.7
```

The Dockerfile installs the `pg` package with `npm ci --omit=dev` from `package-lock.json`.

## Kubernetes

All resources are in the `exercises` namespace, together with the Log output application.

The `manifests` directory contains:

- `postgres.yaml`: the headless Service `postgres-svc` (port `5432`, `clusterIP: None`) and the StatefulSet `postgres`
- `deployment.yaml`: the ping-pong Deployment
- `service.yaml`: the ClusterIP Service `ping-pong-svc` (port `2346` → container port `3000`)

The application has no Ingress of its own: the Ingress of the `log_output` application routes `/pingpong` to `ping-pong-svc`. `/pings` is used only inside the cluster, for example `http://ping-pong-svc:2346/pings`.

Run these commands from the repository root.

1. Create the namespace and the Secret (see above):

   ```bash
   kubectl apply -f namespaces/exercises.yaml
   ```

2. Deploy PostgreSQL and wait until it is ready:

   ```bash
   kubectl apply -f ping_pong/manifests/postgres.yaml
   kubectl rollout status statefulset/postgres -n exercises
   kubectl get statefulset,pods,pvc -n exercises
   ```

3. Check the SQL connection inside the database pod:

   ```bash
   kubectl exec -n exercises postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT version();"'
   ```

4. Deploy ping-pong and Log output:

   ```bash
   kubectl apply -f ping_pong/manifests
   kubectl apply -f log_output/manifests
   kubectl get pods,svc,ing -n exercises
   kubectl logs -n exercises deployment/ping-pong
   ```

   The log shows `Connected to PostgreSQL at postgres-svc:5432, database pingpong`.

5. Send requests:

   ```bash
   curl http://localhost:8081/pingpong
   curl http://localhost:8081/pingpong
   curl http://localhost:8081/
   kubectl run -it --rm debug -n exercises --image=busybox --restart=Never -- wget -qO- http://ping-pong-svc:2346/pings
   ```

6. See the counter in the database:

   ```bash
   kubectl exec -n exercises postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT * FROM pingpong_counter;"'
   ```

## Check that the counter is kept

Delete the ping-pong pod. The Deployment creates a new one, and the counter continues:

```bash
kubectl delete pod -n exercises -l app=ping-pong
kubectl rollout status deployment/ping-pong -n exercises
curl http://localhost:8081/pingpong
```

Delete the PostgreSQL pod. The StatefulSet creates `postgres-0` again with the same PersistentVolumeClaim, and the counter continues:

```bash
kubectl delete pod -n exercises postgres-0
kubectl rollout status statefulset/postgres -n exercises
curl http://localhost:8081/pingpong
```

While the database pod is starting, `/pingpong` can return `503` for a few seconds.

## Google Kubernetes Engine (exercise 3.1)

The same application also runs in a GKE cluster. The manifests and step-by-step instructions are in [manifests-gke](manifests-gke/README.md).

The application code is the same. The differences from the k3d setup above:

- The image `ingadivra/ping-pong:3.1` is built for `linux/amd64` and `linux/arm64` with `docker buildx`, because GKE nodes are amd64.
- The Service `ping-pong-svc` is a `LoadBalancer` on port `80`, so there is no Ingress. The application is at `http://EXTERNAL-IP/pingpong`.
- The PostgreSQL volume has no `storageClassName`, so GKE creates a Persistent Disk with its default StorageClass.
- The Secret `postgres-secret` is created by hand in the GKE cluster, with the same command as above.

## GKE Ingress (exercise 3.2)

In exercise 3.2, Ping-pong and Log output share one GKE Ingress: `/pingpong` goes to Ping-pong and `/` to Log output. The instructions are in [../log_output/manifests-gke](../log_output/manifests-gke/README.md).

- Image `ingadivra/ping-pong:3.2`, built for `linux/amd64` and `linux/arm64`. It adds `GET /` → `200 ok`, because the load balancer of a GKE Ingress checks every backend with `GET /`.
- [manifests-gke-ingress](manifests-gke-ingress): the Deployment and the `NodePort` Service `ping-pong-svc` (port `2346` → `3000`).
- PostgreSQL uses the same file as in exercise 3.1, [manifests-gke/postgres.yaml](manifests-gke/postgres.yaml).

## GKE Gateway API (exercise 3.3)

In exercise 3.3, the Ingress is replaced with the Gateway API. The HTTPRoute sends `/pingpong` to Ping-pong. The instructions are in [../log_output/manifests-gke-gateway](../log_output/manifests-gke-gateway/README.md).

- [manifests-gke-gateway/service.yaml](manifests-gke-gateway/service.yaml): the `ClusterIP` Service `ping-pong-svc` (port `2346` → `3000`).
- The Deployment ([manifests-gke-ingress/deployment.yaml](manifests-gke-ingress/deployment.yaml), image `3.2`) and PostgreSQL ([manifests-gke/postgres.yaml](manifests-gke/postgres.yaml)) are the same as in exercise 3.2. `GET /` → `200 ok` is used by the health check of the Gateway load balancer.

## Rewritten routing (exercise 3.4)

Ping-pong serves the counter at `/`. The public address is still `/pingpong`: the HTTPRoute rewrites `/pingpong` to `/` with a `URLRewrite` filter (`ReplacePrefixMatch: /`). The instructions are in [../log_output/manifests-gke-rewrite](../log_output/manifests-gke-rewrite/README.md).

- Image `ingadivra/ping-pong:3.4`, built for `linux/amd64` and `linux/arm64`: `GET /` → `pong N`, `GET /healthz` → `200 ok`.
- [manifests-gke-rewrite/deployment.yaml](manifests-gke-rewrite/deployment.yaml): the Deployment with image `3.4`.
- [manifests-gke-rewrite/healthcheckpolicy.yaml](manifests-gke-rewrite/healthcheckpolicy.yaml): the load balancer checks Ping-pong with `GET /healthz`. Without it, the default health check `GET /` would increase the counter every few seconds.
- The Service ([manifests-gke-gateway/service.yaml](manifests-gke-gateway/service.yaml)) and PostgreSQL ([manifests-gke/postgres.yaml](manifests-gke/postgres.yaml)) are the same as in exercise 3.3.

## Readiness probe (exercise 4.1)

Ping-pong is Ready only when it has a working connection to PostgreSQL. The Deployment in [manifests/deployment.yaml](manifests/deployment.yaml) (image `4.1`) has:

```yaml
readinessProbe:
  httpGet:
    path: /ready
    port: 3000
  initialDelaySeconds: 3
  periodSeconds: 5
  timeoutSeconds: 4
  failureThreshold: 2
```

`GET /ready` returns `200` only after the table has been created and when `SELECT 1` succeeds right now, so it checks the real database, not only that the process runs. Without the database the pod is `Running` but `0/1` Ready, and `ping-pong-svc` sends it no traffic. When PostgreSQL starts, the next probe succeeds and the pod becomes `1/1` by itself; the app keeps trying to connect, so it does not have to be restarted. If the database goes away later, the pod becomes `0/1` again after two failed probes (about 10 seconds).

`GET /healthz` is not changed: it stays `200` for the GKE load balancer of exercise 3.4.

Log output uses Ping-pong, so it has its own readinessProbe: see [../log_output/README.md](../log_output/README.md#readiness-probe-exercise-41). The test of both applications is described there.
