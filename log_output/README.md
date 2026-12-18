# Log output

Log output application for the University of Helsinki DevOps with Kubernetes course.

The application runs as one Pod with two containers:

- **writer** (`writer.js`, image `ingadivra/log-output-writer:1.10`) generates a random UUID on startup. Every 5 seconds it writes the current timestamp together with the same UUID to `/usr/src/app/files/output.txt`.
- **reader** (`reader.js`, image `ingadivra/log-output-reader:1.11`) is an HTTP server. `GET /` reads `output.txt` and the ping-pong counter from `/usr/src/app/files-persistent/pingpong.txt`, and returns them as plain text, for example:

```text
2026-12-18T10:10:14.298Z: 89e22a5c-c930-4154-87ac-9ad7d4f3b439
Ping / Pongs: 3
```

If `pingpong.txt` does not exist yet, the number of ping-pongs is `0`.

The Pod uses two volumes:

- `shared-log`: an `emptyDir` mounted at `/usr/src/app/files` in both containers. The writer writes `output.txt` there and the reader reads it.
- `shared-data`: the PersistentVolumeClaim `ping-pong-claim`, mounted at `/usr/src/app/files-persistent` in the reader. The Ping-pong application writes `pingpong.txt` to the same persistent volume.

The reader uses the `PORT` environment variable to choose the port. If `PORT` is not set, port `3000` is used.

## Docker

Run these commands from the `log_output` directory.

Build the images:

```bash
docker build -f Dockerfile.writer -t ingadivra/log-output-writer:1.10 .
docker build -f Dockerfile.reader -t ingadivra/log-output-reader:1.11 .
```

Push the images to Docker Hub:

```bash
docker push ingadivra/log-output-writer:1.10
docker push ingadivra/log-output-reader:1.11
```

## Kubernetes

### Persistent volume

The PersistentVolume (`ping-pong-pv`) and the PersistentVolumeClaim (`ping-pong-claim`) are in `../persistent_volume`. They are shared by Log output and Ping-pong.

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

Run these commands from the `log_output` directory.

The `manifests` directory contains a Deployment (one Pod with the writer and reader containers), a ClusterIP Service (`log-output-svc`) and an Ingress (`log-output-ingress`).

The Ingress is shared with the `ping_pong` application:

- `/` → `log-output-svc` (Log output)
- `/pingpong` → `ping-pong-svc` (Ping-pong, see `../ping_pong`)

The k3d cluster must be created with the load balancer port mapping `-p 8081:80@loadbalancer`, for example:

```bash
k3d cluster create -p 8081:80@loadbalancer --agents 2
```

Deploy the Deployment, the Service and the Ingress:

```bash
kubectl apply -f manifests
```

Check the pod, the service and the ingress. The pod should show `2/2` ready containers:

```bash
kubectl get pods,svc,ing
```

Open http://localhost:8081/ in a browser, or:

```bash
curl http://localhost:8081/
```

Check the logs of each container:

```bash
kubectl logs <pod-name> -c log-output-writer
kubectl logs <pod-name> -c log-output-reader
```
