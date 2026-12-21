# Todo backend

Backend for the course project ([the_project](../the_project)) of the University of Helsinki DevOps with Kubernetes course.

- `GET /todos` returns all todos as JSON, for example `[{"id":1,"text":"Learn Kubernetes"}]`.
- `POST /todos` creates a todo. The body is JSON: `{"text": "Learn Kubernetes"}`. The response is `201` with the new todo.
  - The text is trimmed. It must not be empty and must be at most 140 characters, otherwise the response is `400` with an error message.
- Other paths return `404`.

The todos are kept in memory, so the list is empty when the pod starts. No database or volume is used yet.

The server uses the `PORT` environment variable to choose the port. If `PORT` is not set, port `3000` is used.

## Docker

Run these commands from the `todo_backend` directory.

Build the image:

```bash
docker build -t ingadivra/todo-backend:2.2 .
```

Push the image to Docker Hub:

```bash
docker push ingadivra/todo-backend:2.2
```

## Kubernetes

Run these commands from the `todo_backend` directory.

All resources are in the `project` namespace, together with the_project. Create the namespace first (from the repository root):

```bash
kubectl apply -f namespaces/project.yaml
```

The `manifests` directory contains a Deployment and a ClusterIP Service (`todo-backend-svc`, port `2347` → container port `3000`). There is no Ingress: only the_project calls todo-backend, inside the cluster, at `http://todo-backend-svc:2347/todos`. From another namespace the full name is needed: `http://todo-backend-svc.project:2347/todos`.

Deploy the Deployment and the Service:

```bash
kubectl apply -f manifests
kubectl get pods,svc -n project
```

Check the API from inside the cluster with a temporary BusyBox pod:

```bash
kubectl run -it --rm debug -n project --image=busybox --restart=Never -- wget -qO- http://todo-backend-svc:2347/todos
```

Create a todo from inside the cluster:

```bash
kubectl run -it --rm debug -n project --image=busybox --restart=Never -- wget -qO- --header 'Content-Type: application/json' --post-data '{"text":"Created with wget"}' http://todo-backend-svc:2347/todos
```
