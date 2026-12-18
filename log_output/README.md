# Log output

Log output application for the University of Helsinki DevOps with Kubernetes course.

The application generates a random UUID on startup and keeps it in memory. Every 5 seconds it prints the current timestamp together with the same UUID.

`GET /` returns the current status as plain text, for example:

```text
2026-12-18T10:10:14.298Z: 89e22a5c-c930-4154-87ac-9ad7d4f3b439
```

The server uses the `PORT` environment variable to choose the port. If `PORT` is not set, port `3000` is used.

## Docker

Run these commands from the `log_output` directory.

Build the image:

```bash
docker build -t ingadivra/log-output:1.7 .
```

Run locally:

```bash
docker run -it --rm -e PORT=3000 -p 3000:3000 ingadivra/log-output:1.7
```

Then open http://localhost:3000 in a browser.

Push the image to Docker Hub:

```bash
docker push ingadivra/log-output:1.7
```

The image used in Kubernetes is:

```text
ingadivra/log-output:1.7
```

## Kubernetes

Run these commands from the `log_output` directory.

The `manifests` directory contains a Deployment, a ClusterIP Service (`log-output-svc`) and an Ingress (`log-output-ingress`).

The Ingress is shared with the `ping_pong` application:

- `/` → `log-output-svc` (Log output)
- `/pingpong` → `ping-pong-svc` (Ping-pong, see `../ping_pong`)

The k3d cluster must be created with the load balancer port mapping `-p 8081:80@loadbalancer`, for example:

```bash
k3d cluster create --port 8082:30080@agent:0 -p 8081:80@loadbalancer --agents 2
```

Deploy the Deployment, the Service and the Ingress:

```bash
kubectl apply -f manifests
```

Check the pod, the service and the ingress:

```bash
kubectl get pods,svc,ing
```

Open http://localhost:8081/ in a browser, or:

```bash
curl http://localhost:8081/
```

Check the application logs:

```bash
kubectl logs -f deployment/log-output
```
