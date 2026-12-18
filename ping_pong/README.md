# Ping-pong

Ping-pong application for the University of Helsinki DevOps with Kubernetes course.

`GET /pingpong` responds with `pong 0`, then `pong 1`, `pong 2` and so on. Other paths return `404`.

The counter is stored in a file, `/usr/src/app/files/pingpong.txt` by default (set with the `FILE_PATH` environment variable). If the file does not exist, the counter starts from `0`. In Kubernetes the file lives on a persistent volume, so the counter survives pod restarts. The Log output application reads the same file and shows the number of ping-pongs.

The server uses the `PORT` environment variable to choose the port. If `PORT` is not set, port `3000` is used.

## Docker

Run these commands from the `ping_pong` directory.

Build the image:

```bash
docker build -t ingadivra/ping-pong:1.11 .
```

Push the image to Docker Hub:

```bash
docker push ingadivra/ping-pong:1.11
```

## Kubernetes

### Persistent volume

The PersistentVolume (`ping-pong-pv`) and the PersistentVolumeClaim (`ping-pong-claim`) are in `../persistent_volume`. They are shared by Ping-pong and Log output.

The volume is a local directory `/tmp/kube` on the node `k3d-k3s-default-agent-0`. On a local k3d cluster, create the directory before creating the PersistentVolume:

```bash
docker exec k3d-k3s-default-agent-0 mkdir -p /tmp/kube
```

Then, from the repository root:

```bash
kubectl apply -f persistent_volume
kubectl get pv,pvc
```

### Application

Run these commands from the `ping_pong` directory.

The `manifests` directory contains a Deployment and a ClusterIP Service (`ping-pong-svc`). The Deployment mounts `ping-pong-claim` at `/usr/src/app/files`. The application has no Ingress of its own: the Ingress of the `log_output` application routes `/pingpong` to `ping-pong-svc`, so apply the `log_output` manifests too.

Deploy the Deployment and the Service:

```bash
kubectl apply -f manifests
```

Check the pod and the service:

```bash
kubectl get pods,svc,ing
```

Send requests through the shared Ingress:

```bash
curl http://localhost:8081/pingpong
```

The counter is kept when the pod is replaced:

```bash
kubectl delete pod -l app=ping-pong
curl http://localhost:8081/pingpong
```
