# Monitoring

Monitoring stack from Chapter 3 of the University of Helsinki DevOps with Kubernetes course:

- **Prometheus** (`prom`) collects and stores cluster metrics.
- **Loki** (`loki`) stores container logs.
- **Alloy** (`k8smon`, chart `k8s-monitoring`) reads pod logs from the node filesystem and sends them to Loki.
- **Grafana** (`grafana`) shows metrics and logs. Prometheus and Loki are already configured as data sources.

All four Helm releases are in the `monitoring` namespace. The values files are the ones given in the course material:

| File | Chart |
| --- | --- |
| `prom-values.yaml` | `prometheus-community/prometheus`: no Alertmanager, no Pushgateway, no remote write |
| `loki-values.yaml` | `grafana/loki`: one SingleBinary instance, filesystem storage, test schema, chunks cache turned off (see below) |
| `k8smon-values.yaml` | `grafana/k8s-monitoring`: pod logs to `loki-gateway`, tenant `1`, cluster name `my-cluster` |
| `grafana-values.yaml` | `grafana/grafana`: admin password `admin`, data sources Prometheus and Loki |

## Install

Helm must be installed, see https://helm.sh/docs/intro/install/ (on macOS: `brew install helm`).

Add the chart repositories:

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo add grafana https://grafana.github.io/helm-charts
helm repo update
```

Install the charts in this order (from the repository root). Alloy needs Loki, and Grafana needs Prometheus and Loki:

```bash
kubectl create namespace monitoring

helm upgrade --install prom prometheus-community/prometheus \
  --namespace monitoring \
  --create-namespace \
  --values monitoring/prom-values.yaml

helm upgrade --install loki grafana/loki \
  --namespace monitoring \
  --values monitoring/loki-values.yaml

helm upgrade --install k8smon grafana/k8s-monitoring \
  --namespace monitoring \
  --values monitoring/k8smon-values.yaml

helm upgrade --install grafana grafana/grafana \
  --namespace monitoring \
  --values monitoring/grafana-values.yaml
```

Wait until the pods of all four releases are `Running`:

```bash
helm list --namespace monitoring
kubectl get svc --namespace monitoring
kubectl get pods --namespace monitoring
```

## Grafana

```bash
kubectl port-forward --namespace monitoring svc/grafana 3000:80
```

Open http://localhost:3000 and log in with `admin` / `admin`. In **Explore**, choose the data source **Prometheus** or **Loki** and switch to **Code** mode.

Prometheus examples:

```promql
count(kube_pod_info)
count by (namespace) (kube_pod_info)
```

Loki example, all logs of the project:

```logql
{namespace="project"}
```

The label names come from the collector. Before writing queries, check which labels really exist: open the **Label browser** in Explore, or ask Loki directly:

```bash
kubectl port-forward --namespace monitoring svc/loki-gateway 3100:80
curl -s -H 'X-Scope-OrgID: 1' http://localhost:3100/loki/api/v1/labels
curl -s -H 'X-Scope-OrgID: 1' http://localhost:3100/loki/api/v1/label/namespace/values
```

How to find the todo-backend logs is described in [todo_backend/README.md](../todo_backend/README.md#logging).

## Notes

- **Difference from the course values:** `loki-values.yaml` also has `chunksCache.enabled: false`. By default the Loki chart starts a memcached chunks cache (`loki-chunks-cache-0`) that requests about 9.8 GB of memory. In a small k3d cluster that pod stays `Pending`. Loki works without this cache; it is only for performance.

- The charts are installed in their latest versions. The values files were checked against the current `k8s-monitoring` chart (4.x): the keys `destinations`, `podLogsViaLoki.collector`, `collectors` and the preset `filesystem-log-reader` exist there. If a later chart version changes its values, `helm upgrade --install` fails with a schema error. Then install a version that matches the course with `--version`.
- The stack adds many pods (Prometheus server, node exporter on every node, kube-state-metrics, Loki, Alloy, Grafana). Docker Desktop needs enough memory for the k3d cluster, about 6–8 GB.
- `useTestSchema: true`, filesystem storage, one replica and the password `admin` are only for learning, not for production.
- The installation adds custom resource definitions. `helm delete <release> --namespace monitoring` removes a release, but the custom resource definitions stay. They do no harm.

## Exercise 4.3 — Prometheus query

Prometheus is installed with Helm as above, in the namespace `monitoring` of the local k3d cluster. The GUI is opened with a port-forward through the Service `prom-prometheus-server` (port 80 of the Service, 9090 in the pod):

```bash
kubectl -n monitoring get svc
kubectl port-forward svc/prom-prometheus-server -n monitoring 9090:80
```

Then http://localhost:9090 → **Query**. The number of pods created by StatefulSets in the namespace of the monitoring stack:

```promql
count(kube_pod_info{namespace="monitoring", created_by_kind="StatefulSet"})
```

In the setup of the exercise text, where the namespace is called `prometheus`, the same query is:

```promql
count(kube_pod_info{namespace="prometheus", created_by_kind="StatefulSet"})
```

`kube_pod_info` comes from kube-state-metrics and has one series per pod, with the labels `namespace` and `created_by_kind` (the kind of the pod's owner: `ReplicaSet`, `DaemonSet`, `StatefulSet`, `Job` ...). The filter keeps the StatefulSet pods of the namespace, and `count` counts the series. Without `count`, the query lists the pods themselves.

Result here: **2**, the StatefulSet pods of Loki. The course example gets 3, because its stack is a little different: `prom-values.yaml` turns off the Alertmanager (a StatefulSet in the Prometheus chart) and `loki-values.yaml` turns off the Loki chunks cache (see [Notes](#notes)).

![Prometheus: count of the StatefulSet pods in the namespace monitoring is 2](images/exercise-4.3-prometheus.png)
