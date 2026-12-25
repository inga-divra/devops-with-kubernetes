# Log output

Log output application for the University of Helsinki DevOps with Kubernetes course.

The application runs as one Pod with two containers:

- **writer** (`writer.js`, image `ingadivra/log-output-writer:1.10`) generates a random UUID on startup. Every 5 seconds it writes the current timestamp together with the same UUID to `/usr/src/app/files/output.txt`.
- **reader** (`reader.js`, image `ingadivra/log-output-reader:2.5`) is an HTTP server. `GET /` returns plain text: the content of `information.txt` and the `MESSAGE` environment variable from a ConfigMap, the line from `output.txt` and the number of pongs from the Ping-pong application, for example:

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
