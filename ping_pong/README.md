# Ping-pong

Ping-pong application for the University of Helsinki DevOps with Kubernetes course.

- `GET /pingpong` responds with `pong 0`, then `pong 1`, `pong 2` and so on.
- `GET /pings` responds with the current number of pongs as plain text, for example `3`. It does not change the counter. The Log output application uses this endpoint.
- Other paths return `404`.

The counter is kept in memory, so it starts from `0` when the pod starts. The application no longer uses a persistent volume: the Log output application gets the number of pongs over HTTP instead of reading a shared file.

The server uses the `PORT` environment variable to choose the port. If `PORT` is not set, port `3000` is used.

## Docker

Run these commands from the `ping_pong` directory.

Build the image:

```bash
docker build -t ingadivra/ping-pong:2.1 .
```

Push the image to Docker Hub:

```bash
docker push ingadivra/ping-pong:2.1
```

## Kubernetes

Run these commands from the `ping_pong` directory.

All resources of the application are in the `exercises` namespace (`namespace: exercises` in every manifest), together with the Log output application.

Create the namespace first (from the repository root):

```bash
kubectl apply -f namespaces/exercises.yaml
```

The `manifests` directory contains a Deployment and a ClusterIP Service (`ping-pong-svc`, port `2346` → container port `3000`).

Inside the cluster, pods in the `exercises` namespace reach the application through the Service DNS name, for example `http://ping-pong-svc:2346/pings`. From another namespace the full name is needed: `http://ping-pong-svc.exercises:2346/pings`.

The application has no Ingress of its own: the Ingress of the `log_output` application routes `/pingpong` to `ping-pong-svc`, so apply the `log_output` manifests too. `/pings` is not routed by the Ingress, it is used only inside the cluster.

Deploy the Deployment and the Service:

```bash
kubectl apply -f manifests
```

Check the pod and the service:

```bash
kubectl get pods,svc,ing -n exercises
```

Send requests through the shared Ingress:

```bash
curl http://localhost:8081/pingpong
```

Check `/pings` from inside the cluster with a temporary BusyBox pod:

```bash
kubectl run -it --rm debug -n exercises --image=busybox --restart=Never -- wget -qO- http://ping-pong-svc:2346/pings
```
