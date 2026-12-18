# Todo app

Course project application for the University of Helsinki DevOps with Kubernetes course.

The server responds to `GET /` with a simple HTML page.

The server uses the `PORT` environment variable to choose the port. If `PORT` is not set, port `3000` is used.

## Docker

Run these commands from the `the_project` directory.

Build the image:

```bash
docker build -t ingadivra/the-project:1.5 .
```

Run locally:

```bash
docker run -it --rm -e PORT=3000 -p 3000:3000 ingadivra/the-project:1.5
```

Then open http://localhost:3000 in a browser.

Push the image to Docker Hub:

```bash
docker push ingadivra/the-project:1.5
```

The image used in Kubernetes is:

```text
ingadivra/the-project:1.5
```

## Kubernetes

Run these commands from the `the_project` directory.

The `manifests` directory contains a Deployment and a NodePort Service (`the-project-svc`, node port `30080`).

Create the k3d cluster with the node port mapped to the host:

```bash
k3d cluster create --port 8082:30080@agent:0 -p 8081:80@loadbalancer --agents 2
```

Deploy the Deployment and the Service:

```bash
kubectl apply -f manifests
```

Check the pod:

```bash
kubectl get pods
```

Check the service:

```bash
kubectl get services
```

Open http://localhost:8082 in a browser.

Check the application logs:

```bash
kubectl logs -f deployment/the-project
```

Forward a local port to the application:

```bash
kubectl port-forward deployment/the-project 3003:3000
```

Then open http://localhost:3003 in a browser.
