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

The `manifests` directory contains a Deployment, a ClusterIP Service (`the-project-svc`) and an Ingress (`the-project-ingress`).

The k3d cluster must be created with the load balancer port mapping `-p 8081:80@loadbalancer`, for example:

```bash
k3d cluster create -p 8081:80@loadbalancer --agents 2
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
kubectl logs -f deployment/the-project
```

Forward a local port to the application:

```bash
kubectl port-forward deployment/the-project 3003:3000
```

Then open http://localhost:3003 in a browser.
