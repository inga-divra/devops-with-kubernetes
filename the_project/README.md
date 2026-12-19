# Todo app

Course project application for the University of Helsinki DevOps with Kubernetes course.

The server responds to `GET /` with a simple HTML page. The page shows a random image from [Lorem Picsum](https://picsum.photos/) with `<img src="/image">`.

The server uses the `PORT` environment variable to choose the port. If `PORT` is not set, port `3000` is used.

## Todos

Below the image the page has:

- an input field for a new todo. It accepts at most 140 characters (`maxlength="140"`).
- a `Send` button. It does not save the todo yet.
- a list of todos. The todos are hardcoded in `index.js`:
  - Learn Kubernetes basics
  - Deploy application to cluster
  - Configure persistent volumes

## Image cache

`GET /image` returns the saved image file. The image is downloaded from `https://picsum.photos/1200`.

- If there is no image yet, or the image is older than 10 minutes, a new image is downloaded and saved, and then returned.
- During those 10 minutes the same image is returned and nothing is downloaded.
- The age of the image is the modification time of the file, so no separate timestamp file is needed.
- If a download fails, the old image is returned.

The image is saved to the path in the `IMAGE_PATH` environment variable. The default is `/usr/src/app/files/image.jpg`.

In Kubernetes, `/usr/src/app/files` is a PersistentVolume (`the-project-pv`, claim `the-project-claim`). The image stays the same after the container or the pod restarts, so it is not downloaded again.

## Docker

Run these commands from the `the_project` directory.

Build the image:

```bash
docker build -t ingadivra/the-project:1.13 .
```

Run locally:

```bash
docker run -it --rm -e PORT=3000 -p 3000:3000 ingadivra/the-project:1.13
```

Then open http://localhost:3000 in a browser.

Push the image to Docker Hub:

```bash
docker push ingadivra/the-project:1.13
```

The image used in Kubernetes is:

```text
ingadivra/the-project:1.13
```

## Kubernetes

The `manifests` directory contains a Deployment, a ClusterIP Service (`the-project-svc`) and an Ingress (`the-project-ingress`).

The PersistentVolume and the PersistentVolumeClaim are in the `persistent_volume` directory at the repository root:

- `the_project_persistentvolume.yaml`: local PersistentVolume `the-project-pv`, path `/tmp/kube-project` on node `k3d-k3s-default-agent-0`
- `the_project_persistentvolumeclaim.yaml`: PersistentVolumeClaim `the-project-claim`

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
kubectl get pv,pvc
```

Deploy the Deployment, the Service and the Ingress (from the `the_project` directory):

```bash
kubectl apply -f manifests
```

Check the pod, the service and the ingress:

```bash
kubectl get pods,svc,ing
```

The Ingress uses the path `/`. If another Ingress also uses `/` (for example `log-output-ingress`), delete it first:

```bash
kubectl delete ingress log-output-ingress
```

Open http://localhost:8081/ in a browser. The page shows the image.

Check the application logs:

```bash
kubectl logs -f deployment/the-project
```

## Check that the image survives a restart

Reload http://localhost:8081/ a few times. The image stays the same for 10 minutes.

Delete the pod. The Deployment creates a new pod:

```bash
kubectl delete pod -l app=the-project
kubectl get pods -w
```

Open http://localhost:8081/ again. The image is the same as before, because it is read from the PersistentVolume.

The saved file can also be checked on the node:

```bash
docker exec k3d-k3s-default-agent-0 ls -l /tmp/kube-project
```

After 10 minutes, reload the page. A new image is downloaded and shown, and the time of `image.jpg` changes.
