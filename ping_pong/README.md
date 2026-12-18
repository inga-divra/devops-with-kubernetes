# Ping-pong

Ping-pong application for the University of Helsinki DevOps with Kubernetes course.

`GET /pingpong` responds with `pong 0`, then `pong 1`, `pong 2` and so on. The counter is kept only in memory, so it resets when the application restarts. Other paths return `404`.

The server uses the `PORT` environment variable to choose the port. If `PORT` is not set, port `3000` is used.

## Docker

Run these commands from the `ping_pong` directory.

Build the image:

```bash
docker build -t ingadivra/ping-pong:1.9 .
```

Push the image to Docker Hub:

```bash
docker push ingadivra/ping-pong:1.9
```

## Kubernetes

Run these commands from the `ping_pong` directory.

The `manifests` directory contains a Deployment and a ClusterIP Service (`ping-pong-svc`). The application has no Ingress of its own: the Ingress of the `log_output` application routes `/pingpong` to `ping-pong-svc`, so apply the `log_output` manifests too.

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
