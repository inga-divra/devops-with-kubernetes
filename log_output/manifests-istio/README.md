# Log output in the service mesh (exercise 5.3)

Exercise 5.3 of the University of Helsinki DevOps with Kubernetes course: Log output and Ping-pong run in the Istio **ambient** mesh of the local k3d cluster `istio-lab` (from [exercise 5.2](../../service_mesh)). Log output uses a new service, the [greeter](../../greeter), and shows its greeting:

```text
file content: this text is from file (exercise 5.3, service mesh)
env variable: MESSAGE=hello world
2026-12-31T10:00:00.000Z: 1b0c...
Ping / Pongs: 3
greetings: Hello from version 1
Deployed by Argo CD (exercise 4.7)
```

(The last line is a fixed text in `reader.js` from exercise 4.7.)

There are two versions of the greeter. **75 %** of the requests go to version 1 and **25 %** to version 2.

## How it works

```text
browser ─▶ log-gateway-istio ─▶ log-output-svc ─▶ log-output (reader + writer)
                                                     │
                                                     ├─▶ ping-pong-svc ─▶ ping-pong ─▶ postgres-svc ─▶ postgres
                                                     │
                                                     └─▶ greeter-svc ──HTTPRoute greeter (waypoint)──┬─ 75 % ─▶ greeter-svc-1 ─▶ greeter v1
                                                                                                    └─ 25 % ─▶ greeter-svc-2 ─▶ greeter v2
```

- The reader asks `GREETER_URL` (`http://greeter-svc:80/`) for a greeting. This variable is new in `reader.js`. Without it the reader works exactly as before, so the other exercises are not changed.
- `greeter-svc` selects both versions. The HTTPRoute `greeter` is attached to it (`parentRefs`) and sends the requests to `greeter-svc-1` (version v1) or `greeter-svc-2` (version v2).
- In ambient mode an HTTPRoute for a Service needs a **waypoint** proxy. The namespace has the label `istio.io/use-waypoint=waypoint`, and [waypoint.yaml](waypoint.yaml) creates the waypoint (the same Gateway that `istioctl waypoint apply` creates).
- `ztunnel` encrypts all traffic between the pods with mTLS (label `istio.io/dataplane-mode=ambient`).
- Only the Kubernetes **Gateway API** is used (`Gateway` and `HTTPRoute`), like the `hello` canary example in the course material. There is no Istio `VirtualService` and no Istio ingress gateway: `VirtualService` is only alpha in ambient mode, and mixing it with the Gateway API is not supported.
- Every application has its own ServiceAccount, which is its identity in the mesh. No token is mounted, because the applications do not use the Kubernetes API.

## Files

| File | What it creates |
| --- | --- |
| [namespace.yaml](namespace.yaml) | namespace `exercises` with the ambient and waypoint labels |
| [serviceaccounts.yaml](serviceaccounts.yaml) | ServiceAccounts `log-output`, `ping-pong`, `greeter`, `postgres` |
| [waypoint.yaml](waypoint.yaml) | Gateway `waypoint` (class `istio-waypoint`) |
| [configmap.yaml](configmap.yaml) | `information.txt` and `MESSAGE` for the reader |
| [postgres.yaml](postgres.yaml) | PostgreSQL StatefulSet and headless Service `postgres-svc` |
| [ping-pong.yaml](ping-pong.yaml) | Ping-pong Deployment (image `ingadivra/ping-pong:4.1`) and `ping-pong-svc` |
| [log-output.yaml](log-output.yaml) | Log output Deployment (reader `5.3`, writer of exercise 4.7) and `log-output-svc` |
| [greeter.yaml](greeter.yaml) | Deployments `greeter-v1`, `greeter-v2` and Services `greeter-svc`, `greeter-svc-1`, `greeter-svc-2` |
| [greeter-route.yaml](greeter-route.yaml) | HTTPRoute `greeter`: weights 75 and 25 |
| [gateway.yaml](gateway.yaml) | Gateway `log-gateway` (class `istio`) and HTTPRoute `log-output`: `/pingpong` to Ping-pong, `/` to Log output |
| [kustomization.yaml](kustomization.yaml) | all files above |

These manifests are applied by hand. Argo CD of exercise 4.7 only watches `log_output/manifests`, so it does not see this folder.

## Requirements

- The k3d cluster `istio-lab` with Istio 1.32.2 (ambient profile), the Gateway API CRDs, Prometheus and Kiali, see [service_mesh/README.md](../../service_mesh/README.md).
- Every command uses `--context k3d-istio-lab`, so nothing goes to another cluster by accident.

## Docker images

Two new images, built for `linux/amd64` and `linux/arm64` (k3d on an Apple Silicon Mac uses arm64). Run from the repository root:

```bash
docker login
# once, only if the default builder cannot build for two platforms:
docker buildx create --name multiarch --use

docker buildx build --platform linux/amd64,linux/arm64 \
  -t ingadivra/greeter:5.3 --push greeter
docker buildx build --platform linux/amd64,linux/arm64 \
  -f log_output/Dockerfile.reader -t ingadivra/log-output-reader:5.3 --push log_output

docker buildx imagetools inspect ingadivra/greeter:5.3             # linux/amd64 and linux/arm64
docker buildx imagetools inspect ingadivra/log-output-reader:5.3   # linux/amd64 and linux/arm64
```

The writer and Ping-pong images did not change: `ingadivra/log-output-writer:fcda4b6...` (exercise 4.7) and `ingadivra/ping-pong:4.1`.

## Deploy

The namespace first, then the database Secret (it is not in git; the password is random and is never shown), then everything else:

```bash
kubectl --context k3d-istio-lab apply -f log_output/manifests-istio/namespace.yaml
kubectl --context k3d-istio-lab -n exercises create secret generic postgres-secret \
  --from-literal=POSTGRES_DB=pingpong \
  --from-literal=POSTGRES_USER=pingpong \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -base64 24)"

kubectl --context k3d-istio-lab apply -k log_output/manifests-istio
kubectl --context k3d-istio-lab get pods -n exercises
```

All pods are `Running`: `log-output` (2/2), `ping-pong`, `postgres-0`, `greeter-v1`, `greeter-v2`, `waypoint` and `log-gateway-istio`.

Open the app (keep this terminal running):

```bash
kubectl --context k3d-istio-lab port-forward -n exercises svc/log-gateway-istio 8080:80
```

http://localhost:8080/ shows the output above, and http://localhost:8080/pingpong counts a pong.

## Check the 75/25 split

The HTTPRoute must be accepted and bound to the waypoint:

```bash
kubectl --context k3d-istio-lab get httproute greeter -n exercises \
  -o jsonpath='{range .status.parents[*].conditions[*]}{.type}={.status} {end}{"\n"}'
# Accepted=True ResolvedRefs=True ResolvedWaypoints=True
```

200 requests, counted by version:

```bash
for i in $(seq 1 200); do curl -s http://localhost:8080/ | grep -o 'version [12]'; done | sort | uniq -c
```

The result is about 150 for `version 1` and 50 for `version 2`. The numbers change a little every time, because each request is routed separately.

In Kiali (`istioctl --context k3d-istio-lab dashboard kiali`): **Traffic Graph**, namespace `exercises`, **Versioned app graph**, and in **Display** the edge label **Traffic Distribution**. The graph shows both greeter Deployments (`greeter` `v1` and `v2`).

Kiali reads the request counters from Prometheus, which collects them every 15 seconds. The 200 requests above take only a few seconds, so a new counter can appear with its final value and Kiali shows no traffic for it. For the graph, send slow traffic for a few minutes and use **Last 5m**:

```bash
for i in $(seq 1 300); do curl -s -o /dev/null http://localhost:8080/; sleep 1; done
```

The percentages on the edges from Log output are parts of **all** its outgoing requests (greeter and Ping-pong together). Ping-pong gets the most, because the reader also calls it for the readiness check `/ready`. For the greeter split compare the two greeter edges with each other.

## Results

| Check | Result |
| --- | --- |
| Pods | all 7 pods in `exercises` are `Running`, including `waypoint` and `log-gateway-istio` |
| Output | Log output shows `greetings: Hello from version 1` and `greetings: Hello from version 2` |
| 200 requests: version 1 / version 2 | 155 / 45 (77.5 % / 22.5 %) |
| HTTPRoute `greeter` | `Accepted=True`, `ResolvedRefs=True`, `ResolvedWaypoints=True` |
| Kiali | both greeter versions are in the graph, all edges use mTLS (lock icon) |
| Kiali edges from Log output | `greeter-svc-1` 21.7 %, `greeter-svc-2` 6.2 %, `ping-pong-svc` 72.1 %; between the two greeters this is 77.8 % / 22.2 % |
| Errors | HTTP success 100 %, errors 0 % |

![Kiali traffic graph of the namespace exercises with greeter v1 and v2](images/kiali-traffic-graph.png)

## Clean up

Only this exercise, the rest of the cluster stays:

```bash
kubectl --context k3d-istio-lab delete -k log_output/manifests-istio
kubectl --context k3d-istio-lab -n exercises delete secret postgres-secret   # if the namespace still exists
```
