# Rewritten routing with the GKE Gateway (exercise 3.4)

Ping-pong now serves the counter at `/` instead of `/pingpong`. For clients the address stays the same: the HTTPRoute rewrites `/pingpong` to `/` before the request reaches Ping-pong.

| Public URL | HTTPRoute | Ping-pong receives | Answer |
| --- | --- | --- | --- |
| `http://GATEWAY_IP/pingpong` | `PathPrefix /pingpong` + `URLRewrite` `ReplacePrefixMatch: /` | `GET /` | `pong N`, the counter grows by one |
| `http://GATEWAY_IP/` | `PathPrefix /` | (Log output) | Log output page |

The rest is the same as in exercise 3.3: Gateway `log-output-gateway`, ClusterIP Services, PostgreSQL, Log output.

## Ping-pong 3.4

| Path | Answer | Counter |
| --- | --- | --- |
| `GET /` | `pong N` | grows by one |
| `GET /healthz` | `200 ok`, no database | not changed |
| `GET /pings` | number of pongs (used by Log output inside the cluster) | not changed |
| `GET /pingpong` | `404`: the path exists only outside, the HTTPRoute rewrites it | not changed |

## Health check: HealthCheckPolicy is needed

The load balancer of the Gateway checks every backend with `GET /` by default, every few seconds and from several probers. With image 3.4, `GET /` increases the counter, so every health check would add pongs.

[../../ping_pong/manifests-gke-rewrite/healthcheckpolicy.yaml](../../ping_pong/manifests-gke-rewrite/healthcheckpolicy.yaml) makes the load balancer check Ping-pong with `GET /healthz` instead. `/healthz` returns `200 ok` and does not use the database.

Log output keeps the default health check `GET /`. Its main page only reads the counter (`/pings`), so it does not change it.

## Files

New in this exercise:

| File | Contents |
| --- | --- |
| [httproute.yaml](httproute.yaml) | HTTPRoute `log-output-route` with the `URLRewrite` filter. The same name as in exercise 3.3, so it replaces that route. |
| [../../ping_pong/manifests-gke-rewrite/deployment.yaml](../../ping_pong/manifests-gke-rewrite/deployment.yaml) | Ping-pong Deployment, image `ingadivra/ping-pong:3.4` |
| [../../ping_pong/manifests-gke-rewrite/healthcheckpolicy.yaml](../../ping_pong/manifests-gke-rewrite/healthcheckpolicy.yaml) | HealthCheckPolicy `ping-pong-healthcheck`: health check `GET /healthz` for `ping-pong-svc` |

Reused without changes:

| File | Contents |
| --- | --- |
| [../../ping_pong/manifests-gke/postgres.yaml](../../ping_pong/manifests-gke/postgres.yaml) | PostgreSQL (exercise 3.1) |
| [../../ping_pong/manifests-gke-gateway/service.yaml](../../ping_pong/manifests-gke-gateway/service.yaml) | ClusterIP Service `ping-pong-svc` (exercise 3.3) |
| [../manifests-gke/configmap.yaml](../manifests-gke/configmap.yaml), [../manifests-gke/deployment.yaml](../manifests-gke/deployment.yaml) | Log output ConfigMap and Deployment, images `3.2` (exercise 3.2) |
| [../manifests-gke-gateway/service.yaml](../manifests-gke-gateway/service.yaml) | ClusterIP Service `log-output-svc` (exercise 3.3) |
| [../manifests-gke-gateway/gateway.yaml](../manifests-gke-gateway/gateway.yaml) | Gateway `log-output-gateway` (exercise 3.3) |

Do not apply `../manifests-gke-gateway/httproute.yaml` (exercise 3.3) any more: it has the same name and would remove the rewrite.

## 1. Image

Only Ping-pong changes. Build it for both architectures from the `ping_pong` directory:

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t ingadivra/ping-pong:3.4 --push .
docker buildx imagetools inspect ingadivra/ping-pong:3.4
```

The output must list `linux/amd64` and `linux/arm64`. The Log output images stay `3.2`.

## 2. Update the running cluster from exercise 3.3

Use this when the cluster of exercise 3.3 is still running (Gateway, image `ping-pong:3.2`, route without rewrite). Run the commands from the repository root, all in the same terminal window.

```bash
GKE_CTX=$(kubectl config get-contexts -o name | grep '^gke_.*_europe-north1-b_dwk-cluster$')
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" get gateway,httproute,pods -n exercises
```

### Why this order

- If the image 3.4 were deployed first, the health checks on `GET /` would increase the counter until the HealthCheckPolicy is active.
- So the HealthCheckPolicy goes first. The running image 3.2 has no `/healthz` and answers `404`, so for a few minutes the Ping-pong backend is `UNHEALTHY` and public `/pingpong` can fail. Log output on `/` keeps working. The counter is never changed by health checks.
- Then the image 3.4 and the new route are applied together, so the time between "the app serves `/`" and "the route rewrites to `/`" is as short as possible.

Do not test `/pingpong` in steps 2.1–2.2. Test only in step 4.

### 2.1 HealthCheckPolicy

Note the current counter:

```bash
kubectl --context "$GKE_CTX" exec -n exercises postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT * FROM pingpong_counter;"'
```

Apply the policy and check that it is attached:

```bash
kubectl --context "$GKE_CTX" apply -f ping_pong/manifests-gke-rewrite/healthcheckpolicy.yaml
kubectl --context "$GKE_CTX" describe healthcheckpolicy ping-pong-healthcheck -n exercises
```

Wait until Google Cloud uses the new path (usually 1–3 minutes). The health check of `ping-pong-svc` must show `/healthz`; the one of `log-output-svc` stays `/`:

```bash
gcloud compute health-checks list --format="table(name,httpHealthCheck.requestPath)"
```

### 2.2 Image 3.4 and the rewritten route

```bash
kubectl --context "$GKE_CTX" apply \
  -f ping_pong/manifests-gke-rewrite/deployment.yaml \
  -f log_output/manifests-gke-rewrite/httproute.yaml

kubectl --context "$GKE_CTX" rollout status deployment/ping-pong -n exercises
kubectl --context "$GKE_CTX" get pods -n exercises -o custom-columns=NAME:.metadata.name,IMAGE:.spec.containers[*].image
```

The ping-pong pod must use `ingadivra/ping-pong:3.4`. Go on to step 4.

## 3. Fresh cluster

Use this instead of step 2 when there is no cluster. The HealthCheckPolicy is created before the Gateway, so the load balancer uses `/healthz` from the start.

```bash
gcloud container clusters create dwk-cluster \
  --zone=europe-north1-b \
  --cluster-version=1.36 \
  --disk-size=32 \
  --num-nodes=2 \
  --machine-type=e2-small \
  --gateway-api=standard

GKE_CTX=$(kubectl config get-contexts -o name | grep '^gke_.*_europe-north1-b_dwk-cluster$')
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" get gatewayclass

kubectl --context "$GKE_CTX" apply -f namespaces/exercises.yaml
kubectl --context "$GKE_CTX" create secret generic postgres-secret -n exercises \
  --from-literal=POSTGRES_DB=pingpong \
  --from-literal=POSTGRES_USER=pingpong \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)"

kubectl --context "$GKE_CTX" apply -f ping_pong/manifests-gke/postgres.yaml
kubectl --context "$GKE_CTX" rollout status statefulset/postgres -n exercises

kubectl --context "$GKE_CTX" apply \
  -f ping_pong/manifests-gke-rewrite/deployment.yaml \
  -f ping_pong/manifests-gke-gateway/service.yaml \
  -f ping_pong/manifests-gke-rewrite/healthcheckpolicy.yaml \
  -f log_output/manifests-gke/configmap.yaml \
  -f log_output/manifests-gke/deployment.yaml \
  -f log_output/manifests-gke-gateway/service.yaml
kubectl --context "$GKE_CTX" rollout status deployment/ping-pong -n exercises
kubectl --context "$GKE_CTX" rollout status deployment/log-output -n exercises

kubectl --context "$GKE_CTX" apply \
  -f log_output/manifests-gke-gateway/gateway.yaml \
  -f log_output/manifests-gke-rewrite/httproute.yaml
kubectl --context "$GKE_CTX" get gateway -n exercises --watch
```

`get gatewayclass` must list `gke-l7-global-external-managed`. Press `Ctrl+C` when the Gateway has an `ADDRESS` and `PROGRAMMED` is `True`. The Secret is not in the repository; the password is generated randomly and is not printed.

## 4. Checks

The route must be accepted, with the rewrite filter:

```bash
kubectl --context "$GKE_CTX" describe httproute log-output-route -n exercises
```

`Accepted`, `ResolvedRefs` and `Reconciled` must be `True`, and the `/pingpong` rule must show `Type: URLRewrite`.

Both backends must be healthy, and the Ping-pong health check must use `/healthz`:

```bash
gcloud compute health-checks list --format="table(name,httpHealthCheck.requestPath)"
gcloud compute backend-services list
gcloud compute backend-services get-health NAME --global
```

Use the names of the `log-output-svc` and `ping-pong-svc` backend services. `healthState` must be `HEALTHY`.

The health checks must not change the counter. Read it twice, one minute apart, without sending requests. The value must be the same:

```bash
kubectl --context "$GKE_CTX" exec -n exercises postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT value FROM pingpong_counter;"'
sleep 60
kubectl --context "$GKE_CTX" exec -n exercises postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT value FROM pingpong_counter;"'
```

## 5. Test

```bash
GATEWAY_IP=$(kubectl --context "$GKE_CTX" get gateway log-output-gateway -n exercises -o jsonpath='{.status.addresses[0].value}')
echo "$GATEWAY_IP"

curl -i "http://$GATEWAY_IP/pingpong"
curl -i "http://$GATEWAY_IP/pingpong"
curl -i "http://$GATEWAY_IP/"
```

Expected:

- `/pingpong` returns `200` with `pong N`, then `pong N+1`. N continues from the counter of exercise 3.3 (or starts at `0` on a fresh cluster).
- `/` returns `200` with the Log output page; its last line `Ping / Pongs:` shows the current counter.

If the address answers `404`, `502` or `Connection reset` right after the changes, wait a few minutes: Google Cloud is still updating the load balancer.

## 6. Delete the cloud resources

Delete everything when testing and submitting are done. The Gateway is deleted first, then the namespace, and the cluster only at the end. Otherwise Google Cloud resources can be left behind.

`kubectl delete` with `--wait=true` keeps waiting until the cleanup is done. Do not type other commands while it waits.

```bash
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" delete gateway log-output-gateway -n exercises --wait=true --timeout=600s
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

If something is still listed a few minutes after the cluster was deleted, delete it by name, for example `gcloud compute forwarding-rules delete NAME --global`.

Finally, switch kubectl back to the local cluster:

```bash
kubectl config use-context k3d-k3s-default
```
