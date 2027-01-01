# Wikipedia with init and sidecar (exercise 5.4)

Exercise 5.4 of the University of Helsinki DevOps with Kubernetes course. One pod serves Wikipedia pages with nginx. The pages are downloaded by an init container and a sidecar container.

## How it works

```text
Pod wikipedia (namespace wikipedia)
 │
 ├─ 1. init container  download-kubernetes-page  (curl, runs once)
 │        saves https://en.wikipedia.org/wiki/Kubernetes as index.html
 │
 ├─ 2. sidecar         random-wikipedia-page     (curl, keeps running)
 │        loop: wait 5-15 minutes (random),
 │              save https://en.wikipedia.org/wiki/Special:Random as random/<time>-<title>.html
 │
 └─ 3. main container  nginx                     (serves the files)
          /          -> index.html (the Kubernetes article)
          /random/   -> list of the random articles

 all three share the volume "www" (emptyDir on the node's disk) at /usr/share/nginx/html
```

- **Init container**: it runs before the other containers. nginx starts only after the Kubernetes article is saved, so the first page is never empty.
- **Sidecar**: it is in `initContainers` with `restartPolicy: Always`. This is the Kubernetes way to write a sidecar: it starts before nginx, runs as long as the pod runs and is restarted if it stops. The wait is `300 + random % 601` seconds, so 5 to 15 minutes. `Special:Random` redirects to a random article; `curl --location` follows the redirect, and the article title comes from the final URL.
- The sidecar saves every article into the folder `random/` with the time in the name. It never writes `index.html`, so the Kubernetes article stays on `/`. Each file is downloaded under a temporary name first and then renamed, so nginx never serves half a page.
- **nginx** uses the official image without changes. Only its config (ConfigMap) is new: `autoindex on` for `/random/`, so the random articles can be found. nginx mounts the volume read-only.
- **emptyDir**: all files live as long as the pod. A new pod starts again with only the Kubernetes article.
- Both curl containers send a `User-Agent` header that names the course, as Wikipedia asks from automated clients.
- The pages are saved as HTML only. The Wikipedia styles and images use relative links, so the pages look plain, but the text is there.
- The namespace `wikipedia` has no Istio labels, so it is not in the service mesh.

## Files

| File | What it creates |
| --- | --- |
| [manifests/namespace.yaml](manifests/namespace.yaml) | namespace `wikipedia` |
| [manifests/configmap.yaml](manifests/configmap.yaml) | nginx config `default.conf` |
| [manifests/deployment.yaml](manifests/deployment.yaml) | Deployment `wikipedia`: init container, sidecar, nginx, volume `www` |
| [manifests/service.yaml](manifests/service.yaml) | ClusterIP Service `wikipedia-svc`, port 80 |
| [manifests/kustomization.yaml](manifests/kustomization.yaml) | all files above |

Images: `nginx:1.30-alpine` and `curlimages/curl:8.24.0` (both have `linux/amd64` and `linux/arm64`). No own image is needed.

## Deploy

Local k3d cluster, always with an explicit context:

```bash
kubectl --context k3d-k3s-default apply -k wikipedia/manifests
kubectl --context k3d-k3s-default -n wikipedia rollout status deploy/wikipedia
kubectl --context k3d-k3s-default -n wikipedia get pods
```

The pod shows `2/2 Running` (nginx and the sidecar; the init container has finished).

## Check

Open the app (keep this terminal running):

```bash
kubectl --context k3d-k3s-default -n wikipedia port-forward svc/wikipedia-svc 8080:80
```

- http://localhost:8080/ shows the Kubernetes article.
- http://localhost:8080/random/ lists the random articles. The first one comes 5-15 minutes after the pod starts.

In the terminal:

```bash
curl -s http://localhost:8080/ | grep -o '<title>[^<]*</title>'    # <title>Kubernetes - Wikipedia</title>

kubectl --context k3d-k3s-default -n wikipedia logs deploy/wikipedia -c random-wikipedia-page
# waiting 688 seconds
# saved random/<time>-<title>.html from https://en.wikipedia.org/wiki/<title>

kubectl --context k3d-k3s-default -n wikipedia exec deploy/wikipedia -c nginx -- \
  ls -l /usr/share/nginx/html /usr/share/nginx/html/random
```

## Results

Tested in the local cluster `k3d-k3s-default` (Kubernetes v1.35):

| Check | Result |
| --- | --- |
| Pod | `2/2 Running`, 0 restarts; init container `Completed` with exit code 0 |
| Order | init container 14:33:44-14:33:45, sidecar started 14:33:45, nginx started 14:33:55 |
| `/` | `200 text/html`, `<title>Kubernetes - Wikipedia</title>` (607 KB) |
| Sidecar log | `waiting 688 seconds`, then `saved random/20270101-144515-Welton__Northamptonshire.html from https://en.wikipedia.org/wiki/Welton,_Northamptonshire`, then `waiting 765 seconds` |
| `/random/` | the list shows the new file |
| `/random/20270101-144515-Welton__Northamptonshire.html` | `200 text/html`, `<title>Welton, Northamptonshire - Wikipedia</title>` |
| `index.html` after the download | not changed (same size and time) |
| Namespace `wikipedia` | no Istio labels |

## Clean up

```bash
kubectl --context k3d-k3s-default delete -k wikipedia/manifests
```
