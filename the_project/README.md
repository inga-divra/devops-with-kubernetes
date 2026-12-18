# Todo app

Course project application for the University of Helsinki DevOps with Kubernetes course.

The server uses the `PORT` environment variable to choose the port. If `PORT` is not set, port `3000` is used.

## Docker

Build the image:

```bash
docker build -t the-project:1.2 .
```

Run locally:

```bash
docker run -it --rm -e PORT=3123 the-project:1.2
```

The image used in Kubernetes is:

```text
ingadivra/the-project:1.2
```

## Kubernetes

Run these commands from the `the_project` directory.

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
kubectl logs -f deployment/the-project
```
