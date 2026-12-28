# Log output

Log output application for the University of Helsinki DevOps with Kubernetes course.

The application runs as one Pod with two containers:

- **writer** (`writer.js`, image `ingadivra/log-output-writer:1.10`) generates a random UUID on startup. Every 5 seconds it writes the current timestamp together with the same UUID to `/usr/src/app/files/output.txt`.
- **reader** (`reader.js`, image `ingadivra/log-output-reader:4.1`) is an HTTP server. `GET /` returns plain text: the content of `information.txt` and the `MESSAGE` environment variable from a ConfigMap, the line from `output.txt` and the number of pongs from the Ping-pong application, for example:

```text
file content: this text is from file
env variable: MESSAGE=hello world
2026-12-18T10:10:14.298Z: 89e22a5c-c930-4154-87ac-9ad7d4f3b439
Ping / Pongs: 3
```

The reader gets the number of pongs from `http://ping-pong-svc:2346/pings`. `ping-pong-svc` is the Kubernetes Service of the Ping-pong application, and the cluster DNS resolves this name to the Service. The address can be changed with the `PINGPONG_URL` environment variable. If Ping-pong does not answer, the reader shows `Ping / Pongs: unavailable` and keeps running.

The ConfigMap `log-output-config` (`manifests/configmap.yaml`) contains:

- `information.txt` with the text `this text is from file`. It is mounted as a file at `/usr/src/app/config/information.txt` in the reader (path can be changed with `INFO_FILE_PATH`). The reader reads the file on every request.
- `MESSAGE` with the value `hello world`. It is set as the `MESSAGE` environment variable in the reader.

The Pod uses two volumes:

- `shared-log`: an `emptyDir` mounted at `/usr/src/app/files` in both containers. The writer writes `output.txt` there and the reader reads it.
- `config`: the ConfigMap `log-output-config`, mounted read-only at `/usr/src/app/config` in the reader.

Log output and Ping-pong no longer share a persistent volume. The files in `../persistent_volume` for `ping-pong-pv` and `ping-pong-claim` are not used by these applications any more.

The reader uses the `PORT` environment variable to choose the port. If `PORT` is not set, port `3000` is used.

## Docker

Run these commands from the `log_output` directory.

Build the images:

```bash
docker build -f Dockerfile.writer -t ingadivra/log-output-writer:1.10 .
docker build -f Dockerfile.reader -t ingadivra/log-output-reader:2.5 .
```

Push the images to Docker Hub:

```bash
docker push ingadivra/log-output-writer:1.10
docker push ingadivra/log-output-reader:2.5
```

## Kubernetes

Run these commands from the `log_output` directory.

All resources of the application are in the `exercises` namespace (`namespace: exercises` in every manifest). The Ping-pong application is in the same namespace, so the reader reaches it with the short Service name `ping-pong-svc`.

Create the namespace first (from the repository root):

```bash
kubectl apply -f namespaces/exercises.yaml
```

The `manifests` directory contains a ConfigMap (`log-output-config`), a Deployment (one Pod with the writer and reader containers), a ClusterIP Service (`log-output-svc`) and an Ingress (`log-output-ingress`).

The Ingress is shared with the `ping_pong` application:

- `/` → `log-output-svc` (Log output)
- `/pingpong` → `ping-pong-svc` (Ping-pong, see `../ping_pong`)

The k3d cluster must be created with the load balancer port mapping `-p 8081:80@loadbalancer`, for example:

```bash
k3d cluster create -p 8081:80@loadbalancer --agents 2
```

Deploy the ConfigMap, the Deployment, the Service and the Ingress. `kubectl apply -f manifests` applies the files in alphabetical order, so `configmap.yaml` is created before the Deployment that uses it:

```bash
kubectl apply -f manifests
```

Check the pod, the service and the ingress. The pod should show `2/2` ready containers:

```bash
kubectl get pods,svc,ing -n exercises
```

Send a few requests to Ping-pong, then open Log output:

```bash
curl http://localhost:8081/pingpong
curl http://localhost:8081/pingpong
curl http://localhost:8081/pingpong
curl http://localhost:8081/
```

The last response ends with `Ping / Pongs: 3`.

Check the connection between the pods with a temporary BusyBox pod:

```bash
kubectl run -it --rm debug -n exercises --image=busybox --restart=Never -- wget -qO- http://ping-pong-svc:2346/pings
```

Check the logs of each container:

```bash
kubectl logs -n exercises deployment/log-output -c log-output-writer
kubectl logs -n exercises deployment/log-output -c log-output-reader
```

## Google Kubernetes Engine (exercise 3.2)

Log output and Ping-pong also run in GKE behind one GKE Ingress: `/` goes to Log output and `/pingpong` to Ping-pong. The manifests and step-by-step instructions are in [manifests-gke](manifests-gke/README.md).

The code is the same. The differences from the k3d setup above:

- The images `ingadivra/log-output-writer:3.2` and `ingadivra/log-output-reader:3.2` are built for `linux/amd64` and `linux/arm64` with `docker buildx`, because GKE nodes are amd64.
- The Service `log-output-svc` is `NodePort`, as the GKE Ingress needs.
- The Ingress has no Traefik-specific settings. Its load balancer checks the backends with `GET /`, and the reader already answers `200` there.

## GKE Gateway API (exercise 3.3)

In exercise 3.3, the Ingress is replaced with the Gateway API. The manifests and step-by-step instructions are in [manifests-gke-gateway](manifests-gke-gateway/README.md).

- Gateway `log-output-gateway` with the GKE class `gke-l7-global-external-managed`, HTTP on port `80`.
- HTTPRoute `log-output-route`: `/pingpong` → `ping-pong-svc`, `/` → `log-output-svc`.
- The Service `log-output-svc` is `ClusterIP` again.
- The code, the images (`3.2`), the ConfigMap and the Deployment are the same as in exercise 3.2.

## Rewritten routing (exercise 3.4)

In exercise 3.4, Ping-pong serves its counter at `/`, and the HTTPRoute rewrites the public path `/pingpong` to `/`. The manifests and step-by-step instructions are in [manifests-gke-rewrite](manifests-gke-rewrite/README.md).

Log output itself does not change: the same code, images (`3.2`), ConfigMap, Deployment and Service as in exercise 3.3. `/` still goes to Log output, and it still reads the counter from `http://ping-pong-svc:2346/pings`.

## Readiness probe (exercise 4.1)

Log output is Ready only when it can get data from Ping-pong. Of its two containers only the **reader** uses Ping-pong (it asks `PINGPONG_URL` for the number of pongs), so only the reader has a readinessProbe ([manifests/deployment.yaml](manifests/deployment.yaml), image `ingadivra/log-output-reader:4.1`):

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

`GET /ready` asks `http://ping-pong-svc:2346/pings` and returns `200` only if Ping-pong answers with `200`, otherwise `503`. `/pings` does not change the counter. `ping-pong-svc` only sends traffic to Ready Ping-pong pods, and Ping-pong is Ready only with a working database (see [../ping_pong/README.md](../ping_pong/README.md#readiness-probe-exercise-41)), so the chain is: no database → Ping-pong `0/1` → reader not Ready → Log output `1/2`. The writer has no dependency and no probe, so it is always Ready.

### Test (local k3d cluster)

The test uses the `exercises` namespace of the local k3d cluster. It does not touch the `project` namespace, and the PostgreSQL data is kept: the StatefulSet is only scaled to 0, which keeps its PersistentVolumeClaim `postgres-data-postgres-0`.

1. Start the cluster and look at what is there:

   ```bash
   k3d cluster start k3s-default
   K3D=k3d-k3s-default
   kubectl --context "$K3D" get pods,statefulset,pvc,secret -n exercises
   ```

2. Build and push the two new images (the writer is not changed):

   ```bash
   docker buildx build --platform linux/amd64,linux/arm64 \
     -t ingadivra/ping-pong:4.1 --push ping_pong
   docker buildx build --platform linux/amd64,linux/arm64 \
     -f log_output/Dockerfile.reader -t ingadivra/log-output-reader:4.1 --push log_output
   ```

3. Deploy the new versions while the database is running, and wait until the old pods are replaced. (If they were deployed without the database, the Deployments would keep the old pods, which have no probe, until the new ones become Ready.)

   ```bash
   kubectl --context "$K3D" apply -f ping_pong/manifests/deployment.yaml -f ping_pong/manifests/service.yaml
   kubectl --context "$K3D" apply -f log_output/manifests/configmap.yaml \
     -f log_output/manifests/deployment.yaml -f log_output/manifests/service.yaml
   kubectl --context "$K3D" rollout status deployment/ping-pong -n exercises
   kubectl --context "$K3D" rollout status deployment/log-output -n exercises
   kubectl --context "$K3D" get po -n exercises     # ping-pong 1/1, log-output 2/2
   ```

   If the StatefulSet `postgres` does not exist in the cluster yet, skip the database here: apply only the two applications, as the exercise says, and continue at step 4.

4. Everything but the database: stop PostgreSQL. The data stays on its volume.

   ```bash
   kubectl --context "$K3D" scale statefulset postgres -n exercises --replicas=0
   kubectl --context "$K3D" get po -n exercises -w
   ```

   After about 10 seconds:

   ```text
   NAME                          READY   STATUS    RESTARTS   AGE
   log-output-...                1/2     Running   0          ...
   ping-pong-...                 0/1     Running   0          ...
   ```

   The reason is shown in the events (stop `-w` with Ctrl+C first):

   ```bash
   kubectl --context "$K3D" describe pod -l app=ping-pong -n exercises | grep -i readiness
   kubectl --context "$K3D" describe pod -l app=log-output -n exercises | grep -i readiness
   ```

   To also see a fresh start without a database, delete the two pods; the new ones start `0/1` and `1/2` and stay so:

   ```bash
   kubectl --context "$K3D" delete pod -l 'app in (ping-pong,log-output)' -n exercises
   ```

5. Add the database:

   ```bash
   kubectl --context "$K3D" scale statefulset postgres -n exercises --replicas=1
   # or, if it was never created (the Secret postgres-secret must exist, see ../ping_pong/README.md):
   # kubectl --context "$K3D" apply -f ping_pong/manifests/postgres.yaml
   kubectl --context "$K3D" get po -n exercises -w
   ```

   Without any restart, Ping-pong becomes `1/1` and Log output `2/2` (and `postgres-0` `1/1`).

6. Check the applications and that the counter continues from the old value:

   ```bash
   kubectl --context "$K3D" port-forward -n exercises svc/log-output-svc 2345:2345
   # in another terminal:
   curl http://localhost:2345/
   ```

### Rollback

To go back to the previous versions (no probes):

```bash
kubectl --context "$K3D" rollout undo deployment/ping-pong -n exercises
kubectl --context "$K3D" rollout undo deployment/log-output -n exercises
kubectl --context "$K3D" scale statefulset postgres -n exercises --replicas=1
```

The database volume is never deleted by these steps, so the counter is kept.
