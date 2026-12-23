# Log output and Ping-pong behind a GKE Ingress (exercise 3.2)

Log output and Ping-pong run in Google Kubernetes Engine (GKE) and are exposed with one Ingress:

- `/pingpong` → `ping-pong-svc` (Ping-pong)
- `/` → `log-output-svc` (Log output)

Both Services are `NodePort`. There is no `LoadBalancer` Service: the GKE Ingress controller creates one external HTTP load balancer for the Ingress.

The local k3d manifests (`../manifests`, `../../ping_pong/manifests`) and the exercise 3.1 manifests (`../../ping_pong/manifests-gke`) are not changed.

## Files

| File | Contents |
| --- | --- |
| [../../ping_pong/manifests-gke/postgres.yaml](../../ping_pong/manifests-gke/postgres.yaml) | PostgreSQL headless Service and StatefulSet, the same file as in exercise 3.1 |
| [../../ping_pong/manifests-gke-ingress/deployment.yaml](../../ping_pong/manifests-gke-ingress/deployment.yaml) | Ping-pong Deployment, image `ingadivra/ping-pong:3.2` |
| [../../ping_pong/manifests-gke-ingress/service.yaml](../../ping_pong/manifests-gke-ingress/service.yaml) | NodePort Service `ping-pong-svc`, port `2346` → `3000` |
| [configmap.yaml](configmap.yaml) | ConfigMap `log-output-config`, the same as for k3d |
| [deployment.yaml](deployment.yaml) | Log output Deployment, images `ingadivra/log-output-writer:3.2` and `ingadivra/log-output-reader:3.2` |
| [service.yaml](service.yaml) | NodePort Service `log-output-svc`, port `2345` → `3000` |
| [ingress.yaml](ingress.yaml) | Ingress `log-output-ingress` with `Prefix` paths `/pingpong` and `/` |

Do not apply `../../ping_pong/manifests-gke/deployment.yaml` or `service.yaml` (exercise 3.1) in this exercise: they have the old image and a `LoadBalancer` Service with the same name `ping-pong-svc`.

## Health checks

The load balancer of a GKE Ingress sends `GET /` to every backend and uses it only if the answer is `200`. This happens also for Ping-pong, even though the Ingress sends only `/pingpong` to it.

- Ping-pong: `GET /` returns `200 ok` (added in version 3.2). It does not use the database and does not change the counter. `GET /pingpong` still increases the PostgreSQL counter.
- Log output: `GET /` is the main page and returns `200`. Only in the first seconds after the pod starts, before the writer has written the first line, it returns `503`.

## 1. Images

The old images (`ping-pong:2.7`, `log-output-writer:1.10`, `log-output-reader:2.5`) are only `linux/arm64`. GKE nodes are `linux/amd64`. Build all three images for both architectures.

From the `ping_pong` directory:

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t ingadivra/ping-pong:3.2 --push .
```

From the `log_output` directory:

```bash
docker buildx build --platform linux/amd64,linux/arm64 -f Dockerfile.writer -t ingadivra/log-output-writer:3.2 --push .
docker buildx build --platform linux/amd64,linux/arm64 -f Dockerfile.reader -t ingadivra/log-output-reader:3.2 --push .
```

Check that every image lists `linux/amd64`:

```bash
docker buildx imagetools inspect ingadivra/ping-pong:3.2
docker buildx imagetools inspect ingadivra/log-output-writer:3.2
docker buildx imagetools inspect ingadivra/log-output-reader:3.2
```

If the build fails with `Multi-platform build is not supported for the docker driver`, run `docker buildx create --name multiarch --use` first.

## 2. Cluster and kubectl context

Run the rest of the commands from the repository root, all in the same terminal window.

```bash
gcloud container clusters create dwk-cluster \
  --zone=europe-north1-b \
  --cluster-version=1.36 \
  --disk-size=32 \
  --num-nodes=2 \
  --machine-type=e2-small

GKE_CTX=$(kubectl config get-contexts -o name | grep '^gke_.*_europe-north1-b_dwk-cluster$')
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" cluster-info
```

`echo` must print one name that starts with `gke_`. Every `kubectl` command below has `--context "$GKE_CTX"`, so nothing goes to the local k3d cluster.

If pods stay `Pending` with `Insufficient cpu` or `Insufficient memory`, add a node:

```bash
gcloud container clusters resize dwk-cluster --zone=europe-north1-b --num-nodes=3
```

## 3. Namespace and Secret

```bash
kubectl --context "$GKE_CTX" apply -f namespaces/exercises.yaml

kubectl --context "$GKE_CTX" create secret generic postgres-secret -n exercises \
  --from-literal=POSTGRES_DB=pingpong \
  --from-literal=POSTGRES_USER=pingpong \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)"
```

The Secret is not in the repository. The password is generated randomly and is not printed.

## 4. PostgreSQL

```bash
kubectl --context "$GKE_CTX" apply -f ping_pong/manifests-gke/postgres.yaml
kubectl --context "$GKE_CTX" rollout status statefulset/postgres -n exercises
kubectl --context "$GKE_CTX" get pvc -n exercises
```

The PersistentVolumeClaim `postgres-data-postgres-0` must be `Bound`. GKE creates a Persistent Disk for it.

## 5. Ping-pong and Log output

```bash
kubectl --context "$GKE_CTX" apply -f ping_pong/manifests-gke-ingress/
kubectl --context "$GKE_CTX" apply -f log_output/manifests-gke/configmap.yaml
kubectl --context "$GKE_CTX" apply -f log_output/manifests-gke/deployment.yaml
kubectl --context "$GKE_CTX" apply -f log_output/manifests-gke/service.yaml

kubectl --context "$GKE_CTX" rollout status deployment/ping-pong -n exercises
kubectl --context "$GKE_CTX" rollout status deployment/log-output -n exercises
kubectl --context "$GKE_CTX" get pods,svc -n exercises
```

Both Services are `NodePort`. `kubectl logs -n exercises deployment/ping-pong` shows `Connected to PostgreSQL at postgres-svc:5432, database pingpong`.

## 6. Ingress

Apply the Ingress after the pods are running:

```bash
kubectl --context "$GKE_CTX" apply -f log_output/manifests-gke/ingress.yaml
kubectl --context "$GKE_CTX" get ingress -n exercises --watch
```

Press `Ctrl+C` when `ADDRESS` has an IP address. Google Cloud needs several minutes (often 5–10) to create the load balancer and its health checks. Until then the address can answer `404` or `502 Server Error`.

Check the health of the backends:

```bash
kubectl --context "$GKE_CTX" describe ingress log-output-ingress -n exercises
```

The `ingress.kubernetes.io/backends` annotation must show `HEALTHY` for every backend. `UNKNOWN` means: wait a little longer.

## 7. Test

```bash
INGRESS_IP=$(kubectl --context "$GKE_CTX" get ingress log-output-ingress -n exercises -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
echo "$INGRESS_IP"

curl "http://$INGRESS_IP/pingpong"
curl "http://$INGRESS_IP/pingpong"
curl "http://$INGRESS_IP/"
```

Expected:

- `/pingpong` returns `pong 0`, then `pong 1`.
- `/` returns the Log output page, and its last line `Ping / Pongs: 2` shows the counter from Ping-pong.

The counter in the database:

```bash
kubectl --context "$GKE_CTX" exec -n exercises postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT * FROM pingpong_counter;"'
```

## 8. Delete the cloud resources

The cluster, the HTTP load balancer and the disk use the free credits. Delete them when testing is done.

First delete the namespace in GKE. The Ingress controller then removes the load balancer (forwarding rule, URL map, proxy, backend services, health checks), and Kubernetes removes the Persistent Disk of the PostgreSQL claim. Wait until the command finishes; do not delete the cluster before it, or Google Cloud resources may be left behind.

```bash
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" delete namespace exercises --wait=true --timeout=600s
kubectl --context "$GKE_CTX" get pv
```

`get pv` must show `No resources found`. Then delete the cluster:

```bash
gcloud container clusters delete dwk-cluster --zone=europe-north1-b
```

Check that nothing is left. `forwarding-rules list` shows both global (Ingress) and regional (LoadBalancer Service) forwarding rules. All lists must be empty:

```bash
gcloud container clusters list
gcloud compute disks list
gcloud compute forwarding-rules list
gcloud compute addresses list
gcloud compute backend-services list
gcloud compute url-maps list
gcloud compute health-checks list
gcloud compute network-endpoint-groups list
```

If something is still listed a few minutes after the cluster was deleted, delete it by name, for example:

```bash
gcloud compute forwarding-rules delete NAME --global
gcloud compute disks delete NAME --zone=europe-north1-b
```

Finally, switch kubectl back to the local cluster:

```bash
kubectl config use-context k3d-k3s-default
```
