# Log output

Log output application for the University of Helsinki DevOps with Kubernetes course.

The application generates a random UUID on startup and prints the current timestamp together with the same UUID every 5 seconds.

## Docker

Build the image:

```bash
docker build -t log-output:1.1 .
```

Run locally:

```bash
docker run -it --rm log-output:1.1
```

The image used in Kubernetes is:

```text
ingadivra/log-output:1.1
```

## Kubernetes

Run these commands from the `log_output` directory.

Deploy with the manifests:

```bash
kubectl apply -f manifests
```

Check the pod:

```bash
kubectl get pods
```

Check the application logs:

```bash
kubectl logs -f deployment/log-output
```
