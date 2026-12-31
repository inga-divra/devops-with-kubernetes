# Service mesh with Istio ambient mode

Exercise 5.2 of the University of Helsinki DevOps with Kubernetes course: install Istio in **ambient mode** in a local k3d cluster, deploy the Bookinfo sample app and follow the official [ambient getting started guide](https://istio.io/latest/docs/ambient/getting-started/) until *Clean up*.

Ambient mode has no sidecar proxies. A **ztunnel** on every node encrypts the traffic between pods with mTLS and enforces L4 (connection level) policies. A **waypoint** proxy is added only when L7 (HTTP level) features are needed, such as HTTP authorization policies and traffic splitting.

## Files

| File | What it does |
| --- | --- |
| [manifests/productpage-viewer.yaml](manifests/productpage-viewer.yaml) | L4 `AuthorizationPolicy` (ztunnel): only the Bookinfo gateway and the waypoint may connect to `productpage` |
| [manifests/productpage-waypoint.yaml](manifests/productpage-waypoint.yaml) | L7 `AuthorizationPolicy` (waypoint): only the service account `curl` may call `productpage`, and only with `GET` |
| [manifests/reviews-route.yaml](manifests/reviews-route.yaml) | `HTTPRoute`: 90 % of the `reviews` traffic to `reviews-v1`, 10 % to `reviews-v2` |
| [images](images) | Screenshot of the Kiali traffic graph |

These are the resources that I wrote myself, exported from the cluster without the fields that Kubernetes adds (`uid`, `resourceVersion`, `status`, ...). Bookinfo, its gateway, the `curl` client, Prometheus and Kiali come unchanged from the `samples` folder of the Istio 1.32.2 release.

## Components

| Component | Version |
| --- | --- |
| k3d cluster `istio-lab` | 1 server and 2 agents, k3s v1.35.5, Traefik disabled |
| Istio, profile `ambient` | 1.32.2: `istiod`, `istio-cni`, `ztunnel` |
| Gateway API CRDs | v1.7.0, experimental channel |
| Bookinfo | `samples/bookinfo` of Istio 1.32.2 |
| Prometheus and Kiali | `samples/addons` of Istio 1.32.2, namespace `istio-system` |
| Waypoint | `istioctl waypoint apply`, Gateway `waypoint` in the namespace `default` |

Every `kubectl` and `istioctl` command below uses `--context k3d-istio-lab`, so nothing is applied to another cluster by accident.

## Setup

### 1. Cluster

Istio's [k3d page](https://istio.io/latest/docs/ambient/install/platform-prerequisites/#k3d) asks for a cluster without Traefik:

```bash
k3d cluster create istio-lab --agents 2 --k3s-arg '--disable=traefik@server:*'
```

### 2. Istio CLI

```bash
cd ~
curl -L https://istio.io/downloadIstio | ISTIO_VERSION=1.32.2 sh -
cd istio-1.32.2
export PATH="$PWD/bin:$PATH"
istioctl version --remote=false    # 1.32.2
```

All later commands run in the folder `~/istio-1.32.2`, because they use its `samples` folder.

### 3. Install Istio (and the Istio CNI problem)

The command from the Istio k3d page did not finish:

```bash
istioctl install --context k3d-istio-lab --set profile=ambient --set values.global.platform=k3d --skip-confirmation
```

```text
✔ Istio core installed
✔ CNI installed
✔ Istiod installed
✘ Ztunnel encountered an error: failed to wait for resource: resources not ready after 5m0s: context deadline exceeded
```

**Reason:** with `platform=k3d`, `istio-cni` copies its CNI plugin `istio-cni` to `/bin` on the node. This k3s version (v1.35) does not look for CNI plugins there, it uses `/var/lib/rancher/k3s/data/cni`. So the pods could not be added to the mesh, and ztunnel never became ready. The CNI configuration directory (`/var/lib/rancher/k3s/agent/etc/cni/net.d`) was already correct for k3s.

**What I did:** inside each of the three nodes (k3d runs every node as a Docker container) I created a symbolic link from the k3s plugin directory to the plugin in `/bin`:

```bash
for node in k3d-istio-lab-server-0 k3d-istio-lab-agent-0 k3d-istio-lab-agent-1; do
  docker exec "$node" sh -c '
    test -x /bin/istio-cni &&
    test -d /var/lib/rancher/k3s/data/cni &&
    ln -sfn /bin/istio-cni /var/lib/rancher/k3s/data/cni/istio-cni
  '
done
```

The two `test` commands make sure that the plugin and the k3s directory exist before the link is created.

Istio was also installed again with the k3s plugin directory, so that `istio-cni` itself copies the plugin there. The history of the DaemonSet `istio-cni-node` shows this change: revision 1 used `/bin`, revision 2 uses `/var/lib/rancher/k3s/data/cni`.

```bash
istioctl install --context k3d-istio-lab --set profile=ambient --set values.global.platform=k3d \
  --set values.cni.cniBinDir=/var/lib/rancher/k3s/data/cni --skip-confirmation
kubectl --context k3d-istio-lab get pods -n istio-system    # istiod, istio-cni-node x3, ztunnel x3: Running
```

The symbolic link is a quick fix inside the running containers: a new node, or a node that is created again, does not have it. The `cniBinDir` setting is the lasting fix, because it is part of the Istio installation.

### 4. Gateway API CRDs

```bash
kubectl --context k3d-istio-lab apply --server-side \
  -f https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.7.0/experimental-install.yaml
```

### 5. Bookinfo ([Deploy the sample application](https://istio.io/latest/docs/ambient/getting-started/deploy-sample-app/))

```bash
kubectl --context k3d-istio-lab apply -f samples/bookinfo/platform/kube/bookinfo.yaml
kubectl --context k3d-istio-lab apply -f samples/bookinfo/platform/kube/bookinfo-versions.yaml
kubectl --context k3d-istio-lab apply -f samples/bookinfo/gateway-api/bookinfo-gateway.yaml
kubectl --context k3d-istio-lab annotate gateway bookinfo-gateway networking.istio.io/service-type=ClusterIP --namespace=default
kubectl --context k3d-istio-lab port-forward svc/bookinfo-gateway-istio 8080:80    # keep it running
```

The app is at http://localhost:8080/productpage.

### 6. Ambient mode, Prometheus and Kiali ([Secure and visualize](https://istio.io/latest/docs/ambient/getting-started/secure-and-visualize/))

```bash
kubectl --context k3d-istio-lab label namespace default istio.io/dataplane-mode=ambient
kubectl --context k3d-istio-lab apply -f samples/addons/prometheus.yaml
kubectl --context k3d-istio-lab apply -f samples/addons/kiali.yaml
istioctl --context k3d-istio-lab dashboard kiali    # keep it running
```

Some traffic for the graph (in another terminal):

```bash
for i in $(seq 1 100); do curl -sSI -o /dev/null http://localhost:8080/productpage; done
```

**Prometheus:** the course material says that Kiali must find Prometheus, for example with `url: http://prom-prometheus-server.monitoring:80` in `kiali.yaml`. This new cluster has no Prometheus in the namespace `monitoring`, so I installed the Prometheus addon of Istio instead. The Kiali addon looks for Prometheus at `http://prometheus.istio-system:9090` by default, so `kiali.yaml` did not need a change.

### 7. L4 authorization policy ([Enforce authorization policies](https://istio.io/latest/docs/ambient/getting-started/enforce-auth-policies/))

```bash
kubectl --context k3d-istio-lab apply -f samples/curl/curl.yaml
kubectl --context k3d-istio-lab apply -f <path to this folder>/manifests/productpage-viewer.yaml
kubectl --context k3d-istio-lab exec deploy/curl -- curl -s "http://productpage:9080/productpage"     # blocked by ztunnel
```

### 8. Waypoint and L7 authorization policy

```bash
istioctl --context k3d-istio-lab waypoint apply --enroll-namespace --wait
kubectl --context k3d-istio-lab apply -f <path to this folder>/manifests/productpage-waypoint.yaml
kubectl --context k3d-istio-lab apply -f <path to this folder>/manifests/productpage-viewer.yaml     # the version that also allows the waypoint

kubectl --context k3d-istio-lab exec deploy/curl -- curl -s "http://productpage:9080/productpage" -X DELETE    # RBAC: access denied
kubectl --context k3d-istio-lab exec deploy/reviews-v1 -- curl -s http://productpage:9080/productpage          # RBAC: access denied
kubectl --context k3d-istio-lab exec deploy/curl -- curl -s http://productpage:9080/productpage | grep -o "<title>.*</title>"    # allowed
```

`--enroll-namespace` adds the label `istio.io/use-waypoint=waypoint` to the namespace `default`.

### 9. Traffic split ([Manage traffic](https://istio.io/latest/docs/ambient/getting-started/manage-traffic/))

```bash
kubectl --context k3d-istio-lab apply -f <path to this folder>/manifests/reviews-route.yaml
kubectl --context k3d-istio-lab get httproute reviews -n default \
  -o jsonpath='{range .status.parents[*].conditions[*]}{.type}={.status} {end}{"\n"}'
kubectl --context k3d-istio-lab exec deploy/curl -- sh -c \
  "for i in \$(seq 1 200); do curl -s http://productpage:9080/productpage | grep -o 'reviews-v.-[a-z0-9]*' | head -n 1; done" | sed 's/-[a-z0-9]*$//' | sort | uniq -c
```

The last command sends 200 requests and counts which version of reviews answered each of them (the page shows the name of the reviews pod twice, so `head -n 1` takes it only once).

The guide stops with *Clean up*. I did **not** run it: the cluster and all resources are still there.

## Results

| Check | Result |
| --- | --- |
| Istio control plane and data plane | `istiod`, 3 × `istio-cni-node`, 3 × `ztunnel` Running; `istioctl version`: client, control plane and data plane 1.32.2 |
| Ambient mode and mTLS | Kiali shows the namespace `default` in ambient mode; every edge in the traffic graph has the mTLS lock |
| Traffic graph | gateway → productpage → details and reviews v1, v2, v3 → ratings; HTTP 100 % success, 0 % errors |
| L4 policy | through the gateway (http://localhost:8080/productpage) HTTP 200; a direct call from `curl` to productpage is blocked |
| L7 policy | `DELETE` from `curl` denied, `GET` from `reviews-v1` denied, `GET` from `curl` allowed |
| Traffic split | 200 requests: **178** answered by `reviews-v1`, **22** by `reviews-v2` (about 90/10) |
| `HTTPRoute reviews` | `Accepted=True`, `ResolvedRefs=True`, `ResolvedWaypoints=True` |

## Kiali traffic graph

![Kiali traffic graph of Bookinfo in ambient mode with mTLS locks](images/kiali-traffic-graph.png)

## Documentation

- [What is Istio?](https://istio.io/latest/docs/overview/what-is-istio/)
- [Sidecar or ambient?](https://istio.io/latest/docs/overview/dataplane-modes/)
- [Ambient mode overview](https://istio.io/latest/docs/ambient/overview/)
- [Getting started with ambient mode](https://istio.io/latest/docs/ambient/getting-started/)
- [Platform prerequisites: k3d](https://istio.io/latest/docs/ambient/install/platform-prerequisites/#k3d)
