# Todo app

Course project application for the University of Helsinki DevOps with Kubernetes course.

The server responds to `GET /` with a simple HTML page. The page shows a random image from [Lorem Picsum](https://picsum.photos/) with `<img src="/image">`.

## Configuration

The source code has no hard-coded ports, URLs or file paths. All settings are environment variables, and they have no default values in the code. If one of them is missing, the application prints `Environment variable ... is not set` and stops.

| Variable | Value in Kubernetes | Where it is set |
| --- | --- | --- |
| `PORT` | `3000` | `manifests/deployment.yaml` (must match `targetPort` of `the-project-svc`) |
| `IMAGE_PATH` | `/usr/src/app/files/image.jpg` | `manifests/deployment.yaml` (must be inside the volume mount) |
| `TODO_BACKEND_URL` | `http://todo-backend-svc:2347/todos` | ConfigMap `the-project-config` (`manifests/configmap.yaml`) |
| `IMAGE_URL` | `https://picsum.photos/1200` | ConfigMap `the-project-config` |
| `IMAGE_CACHE_MINUTES` | `10` | ConfigMap `the-project-config` |

The Deployment loads all keys of the ConfigMap as environment variables with `envFrom`.

Pods read environment variables only when they start. After the ConfigMap is changed, restart the pod:

```bash
kubectl rollout restart deployment/the-project -n project
```

Run the application locally (from the `the_project` directory), with todo-backend running on port 3002:

```bash
PORT=3001 IMAGE_PATH=./files/image.jpg IMAGE_URL=https://picsum.photos/1200 IMAGE_CACHE_MINUTES=10 TODO_BACKEND_URL=http://localhost:3002/todos node index.js
```

## Todos

The todos are stored in the separate [todo-backend](../todo_backend) application. This application does not store todos itself.

Below the image the page has:

- a form with an input field for a new todo and a `Send` button. The input accepts at most 140 characters (`maxlength="140"`) and must not be empty (`required`).
- the list of todos from todo-backend.

How the parts work together:

1. On `GET /` the server gets the list from todo-backend with `GET http://todo-backend-svc:2347/todos` and renders it into the HTML page. Todo text is HTML-escaped.
2. The form sends `POST /todos` to this server. The server forwards the todo to todo-backend as JSON (`POST http://todo-backend-svc:2347/todos` with `{"text": "..."}`) and redirects the browser back to `/`.
3. The browser loads `/` again and shows the new list.

`todo-backend-svc` is the Kubernetes Service of todo-backend. The cluster DNS resolves this name, so the browser never talks to todo-backend directly. The address comes from the `TODO_BACKEND_URL` environment variable (ConfigMap `the-project-config`).

If todo-backend does not answer, the page still opens and shows `Could not load todos, try again later.`

## Image cache

`GET /image` returns the saved image file. The image is downloaded from `IMAGE_URL` (`https://picsum.photos/1200`). The cache time is `IMAGE_CACHE_MINUTES` (`10`).

- If there is no image yet, or the image is older than 10 minutes, a new image is downloaded and saved, and then returned.
- During those 10 minutes the same image is returned and nothing is downloaded.
- The age of the image is the modification time of the file, so no separate timestamp file is needed.
- If a download fails, the old image is returned.

The image is saved to the path in the `IMAGE_PATH` environment variable (`/usr/src/app/files/image.jpg` in Kubernetes).

In Kubernetes, `/usr/src/app/files` is a PersistentVolume (`the-project-pv`, claim `the-project-claim`). The image stays the same after the container or the pod restarts, so it is not downloaded again.

## Docker

Run these commands from the `the_project` directory.

Build the image:

```bash
docker build -t ingadivra/the-project:2.6 .
```

Push the image to Docker Hub:

```bash
docker push ingadivra/the-project:2.6
```

The image used in Kubernetes is:

```text
ingadivra/the-project:2.6
```

## Kubernetes

All resources of the project are in the `project` namespace: the Deployment, the Service and the Ingress of this application, the PersistentVolumeClaim `the-project-claim` and todo-backend. The PersistentVolume `the-project-pv` is cluster-scoped, so it has no namespace. todo-backend is in the same namespace, so the short Service name `todo-backend-svc` works.

Create the namespace first (from the repository root):

```bash
kubectl apply -f namespaces/project.yaml
```

The `manifests` directory contains a ConfigMap (`the-project-config`), a Deployment, a ClusterIP Service (`the-project-svc`) and an Ingress (`the-project-ingress`). `kubectl apply -f manifests` applies the files in alphabetical order, so `configmap.yaml` is created before the Deployment that uses it.

The PersistentVolume and the PersistentVolumeClaim are in the `persistent_volume` directory at the repository root:

- `the_project_persistentvolume.yaml`: local PersistentVolume `the-project-pv`, path `/tmp/kube-project` on node `k3d-k3s-default-agent-0`
- `the_project_persistentvolumeclaim.yaml`: PersistentVolumeClaim `the-project-claim` in the `project` namespace

The k3d cluster must be created with the load balancer port mapping `-p 8081:80@loadbalancer` and two agents, for example:

```bash
k3d cluster create -p 8081:80@loadbalancer --agents 2
```

Create the directory for the PersistentVolume on the node:

```bash
docker exec k3d-k3s-default-agent-0 mkdir -p /tmp/kube-project
```

Create the PersistentVolume and the PersistentVolumeClaim (from the repository root):

```bash
kubectl apply -f persistent_volume/the_project_persistentvolume.yaml
kubectl apply -f persistent_volume/the_project_persistentvolumeclaim.yaml
kubectl get pv
kubectl get pvc -n project
```

Deploy todo-backend first (from the repository root), see [todo_backend/README.md](../todo_backend/README.md):

```bash
kubectl apply -f todo_backend/manifests
```

Deploy the ConfigMap, the Deployment, the Service and the Ingress (from the `the_project` directory):

```bash
kubectl apply -f manifests
```

Check the resources:

```bash
kubectl get configmap,pods,svc,ing -n project
```

Check the environment variables inside the container:

```bash
kubectl exec -n project deploy/the-project -- printenv PORT IMAGE_PATH TODO_BACKEND_URL IMAGE_URL IMAGE_CACHE_MINUTES
```

The Ingress uses the path `/`. The Ingress of Log output (`log-output-ingress` in the `exercises` namespace) also uses `/`, so only one of them should exist at a time. Delete the other one first:

```bash
kubectl delete ingress log-output-ingress -n exercises
```

It can be created again later with `kubectl apply -f log_output/manifests/ingress.yaml` (from the repository root).

Open http://localhost:8081/ in a browser. The page shows the image and the todo list. Write a todo and press `Send`: the page reloads and the new todo is in the list.

Check the application logs:

```bash
kubectl logs -f -n project deployment/the-project
```

## Check that the image survives a restart

Reload http://localhost:8081/ a few times. The image stays the same for 10 minutes.

Delete the pod. The Deployment creates a new pod:

```bash
kubectl delete pod -n project -l app=the-project
kubectl get pods -n project -w
```

Open http://localhost:8081/ again. The image is the same as before, because it is read from the PersistentVolume.

The saved file can also be checked on the node:

```bash
docker exec k3d-k3s-default-agent-0 ls -l /tmp/kube-project
```

After 10 minutes, reload the page. A new image is downloaded and shown, and the time of `image.jpg` changes.

## Google Kubernetes Engine with Kustomize (exercise 3.5)

The whole project (this frontend, `todo_backend`, its PostgreSQL and `todo_cronjob`) is also deployed to GKE with Kustomize, from the [project](../project) directory:

```bash
kubectl kustomize project
kubectl apply -k project
```

The step-by-step instructions are in [../project/README.md](../project/README.md). The code is the same; the GKE images are `ingadivra/the-project:3.5`, `ingadivra/todo-backend:3.5` and `ingadivra/todo-cronjob:3.5`, built for `linux/amd64` and `linux/arm64`. In GKE the frontend is public through the LoadBalancer Service `the-project-svc`, and its image cache is on a Persistent Disk instead of the local k3d volume. The k3d manifests above are not changed.
