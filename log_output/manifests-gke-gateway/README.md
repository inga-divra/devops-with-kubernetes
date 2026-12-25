# Log output and Ping-pong behind a GKE Gateway (exercise 3.3)

The Ingress of exercise 3.2 is replaced with the Gateway API:

- `Gateway` `log-output-gateway` (class `gke-l7-global-external-managed`) listens for HTTP on port `80`. GKE creates a global external Application Load Balancer for it.
- `HTTPRoute` `log-output-route` sends `/pingpong` to `ping-pong-svc` and `/` to `log-output-svc`.
- Both Services are `ClusterIP`. The load balancer sends traffic straight to the pods through network endpoint groups (NEGs), so `NodePort` is not needed.

The application code and the images are the same as in exercise 3.2. The k3d manifests and the exercise 3.1 and 3.2 manifests are not changed.

## Files

New in this exercise:

| File | Contents |
| --- | --- |
| [gateway.yaml](gateway.yaml) | Gateway `log-output-gateway`, HTTP listener on port `80` |
| [httproute.yaml](httproute.yaml) | HTTPRoute `log-output-route`: `/pingpong` → `ping-pong-svc:2346`, `/` → `log-output-svc:2345` |
| [service.yaml](service.yaml) | ClusterIP Service `log-output-svc`, port `2345` → `3000` |
| [../../ping_pong/manifests-gke-gateway/service.yaml](../../ping_pong/manifests-gke-gateway/service.yaml) | ClusterIP Service `ping-pong-svc`, port `2346` → `3000` |

Reused without changes:

| File | Contents |
| --- | --- |
| [../../ping_pong/manifests-gke/postgres.yaml](../../ping_pong/manifests-gke/postgres.yaml) | PostgreSQL headless Service and StatefulSet (exercise 3.1) |
| [../../ping_pong/manifests-gke-ingress/deployment.yaml](../../ping_pong/manifests-gke-ingress/deployment.yaml) | Ping-pong Deployment, image `ingadivra/ping-pong:3.2` (exercise 3.2) |
| [../manifests-gke/configmap.yaml](../manifests-gke/configmap.yaml) | ConfigMap `log-output-config` (exercise 3.2) |
| [../manifests-gke/deployment.yaml](../manifests-gke/deployment.yaml) | Log output Deployment, images `ingadivra/log-output-writer:3.2` and `ingadivra/log-output-reader:3.2` (exercise 3.2) |

Do not apply the `service.yaml` or `ingress.yaml` files of exercises 3.1 and 3.2. They define the same Service names with `LoadBalancer` or `NodePort`, and an Ingress that is not used any more. Apply only the files listed in the steps below.

## Images

The images of exercise 3.2 are used. They are already built for `linux/amd64` and `linux/arm64`, so nothing has to be built. To check:

```bash
docker buildx imagetools inspect ingadivra/ping-pong:3.2
docker buildx imagetools inspect ingadivra/log-output-writer:3.2
docker buildx imagetools inspect ingadivra/log-output-reader:3.2
```

Every image must list `linux/amd64`.

## Health checks

The GKE Gateway controller checks every backend with HTTP `GET /` on the serving port. Unlike the GKE Ingress, it does not read the path from readiness probes.

- Ping-pong: `GET /` returns `200 ok` (since image 3.2). It does not use the database and does not change the counter.
- Log output: `GET /` is the main page and returns `200`. Only in the first seconds after the pod starts, before the writer has written the first line, it returns `503`.

Because both answer `200` on `/`, no `HealthCheckPolicy` is needed.

## 1. Cluster with the Gateway API

Run the commands from the repository root, all in the same terminal window.

Create the cluster with the Gateway API enabled:

```bash
gcloud container clusters create dwk-cluster \
  --zone=europe-north1-b \
  --cluster-version=1.36 \
  --disk-size=32 \
  --num-nodes=2 \
  --machine-type=e2-small \
  --gateway-api=standard
```

The course enables the Gateway API on an existing cluster instead. That also works, but it takes some more minutes:

```bash
gcloud container clusters update dwk-cluster --location=europe-north1-b --gateway-api=standard
```

Set the kubectl context:

```bash
GKE_CTX=$(kubectl config get-contexts -o name | grep '^gke_.*_europe-north1-b_dwk-cluster$')
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" cluster-info
```

`echo` must print one name that starts with `gke_`. Every `kubectl` command below has `--context "$GKE_CTX"`, so nothing goes to the local k3d cluster.

Check that the GatewayClass exists:

```bash
kubectl --context "$GKE_CTX" get gatewayclass
```

The list must contain `gke-l7-global-external-managed`. If the command says that the resource type is unknown, the Gateway API is not enabled yet.

## 2. Namespace and Secret

```bash
kubectl --context "$GKE_CTX" apply -f namespaces/exercises.yaml

kubectl --context "$GKE_CTX" create secret generic postgres-secret -n exercises \
  --from-literal=POSTGRES_DB=pingpong \
  --from-literal=POSTGRES_USER=pingpong \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)"
```

The Secret is not in the repository. The password is generated randomly and is not printed.

## 3. PostgreSQL

```bash
kubectl --context "$GKE_CTX" apply -f ping_pong/manifests-gke/postgres.yaml
kubectl --context "$GKE_CTX" rollout status statefulset/postgres -n exercises
kubectl --context "$GKE_CTX" get pvc -n exercises
```

The PersistentVolumeClaim `postgres-data-postgres-0` must be `Bound`.

## 4. Ping-pong and Log output

```bash
kubectl --context "$GKE_CTX" apply -f ping_pong/manifests-gke-ingress/deployment.yaml
kubectl --context "$GKE_CTX" apply -f ping_pong/manifests-gke-gateway/service.yaml

kubectl --context "$GKE_CTX" apply -f log_output/manifests-gke/configmap.yaml
kubectl --context "$GKE_CTX" apply -f log_output/manifests-gke/deployment.yaml
kubectl --context "$GKE_CTX" apply -f log_output/manifests-gke-gateway/service.yaml

kubectl --context "$GKE_CTX" rollout status deployment/ping-pong -n exercises
kubectl --context "$GKE_CTX" rollout status deployment/log-output -n exercises
kubectl --context "$GKE_CTX" get pods,svc -n exercises
```

Both Services must be `ClusterIP`.

## 5. Gateway and HTTPRoute

```bash
kubectl --context "$GKE_CTX" apply -f log_output/manifests-gke-gateway/gateway.yaml
kubectl --context "$GKE_CTX" apply -f log_output/manifests-gke-gateway/httproute.yaml
kubectl --context "$GKE_CTX" get gateway -n exercises --watch
```

Press `Ctrl+C` when `ADDRESS` has an IP address and `PROGRAMMED` is `True`. Even after that, Google Cloud can need several minutes before the address answers; until then it can return `404` or `502`.

Check that the route is attached and both Services were found:

```bash
kubectl --context "$GKE_CTX" describe httproute log-output-route -n exercises
```

Under `Status`, the conditions `Accepted` and `ResolvedRefs` must be `True`.

Check the health of the backends in Google Cloud:

```bash
gcloud compute backend-services list
gcloud compute backend-services get-health NAME --global
```

Use each `NAME` from the first command. `healthState` must be `HEALTHY`.

## 6. Test

```bash
GATEWAY_IP=$(kubectl --context "$GKE_CTX" get gateway log-output-gateway -n exercises -o jsonpath='{.status.addresses[0].value}')
echo "$GATEWAY_IP"

curl -i "http://$GATEWAY_IP/pingpong"
curl -i "http://$GATEWAY_IP/pingpong"
curl -i "http://$GATEWAY_IP/"
```

Expected:

- `/pingpong` returns `200` with `pong 0`, then `pong 1`.
- `/` returns `200` with the Log output page, and its last line `Ping / Pongs: 2` shows the counter from Ping-pong.

The counter in the database:

```bash
kubectl --context "$GKE_CTX" exec -n exercises postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT * FROM pingpong_counter;"'
```

## 7. Delete the cloud resources

The cluster, the load balancer and the disk use the free credits. Delete them when testing is done.

First delete the namespace in GKE. The Gateway controller then removes the load balancer (forwarding rule, target proxy, URL map, backend services, health checks, NEGs), and Kubernetes removes the Persistent Disk of the PostgreSQL claim.

`kubectl delete` prints `namespace "exercises" deleted` at once, but keeps waiting until the cleanup is done. Do not type other commands while it waits. If it stops with a timeout, check the namespace again until it is gone:

```bash
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" delete namespace exercises --wait=true --timeout=600s
kubectl --context "$GKE_CTX" get namespace exercises
kubectl --context "$GKE_CTX" get pv
```

The namespace check must answer `NotFound` (not `Terminating`), and `get pv` must show `No resources found`. Only then delete the cluster:

```bash
gcloud container clusters delete dwk-cluster --zone=europe-north1-b
```

Check that nothing is left. All lists must be empty (`Listed 0 items.` or no output):

```bash
gcloud container clusters list
gcloud compute forwarding-rules list
gcloud compute target-http-proxies list
gcloud compute url-maps list
gcloud compute backend-services list
gcloud compute health-checks list
gcloud compute network-endpoint-groups list
gcloud compute addresses list
gcloud compute disks list
```

`forwarding-rules list` shows both global and regional forwarding rules. If something is still listed a few minutes after the cluster was deleted, delete it by name, for example `gcloud compute forwarding-rules delete NAME --global`.

Finally, switch kubectl back to the local cluster:

```bash
kubectl config use-context k3d-k3s-default
```
