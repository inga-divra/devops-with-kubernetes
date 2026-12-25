# The project in Google Kubernetes Engine with Kustomize (exercise 3.5)

The whole project (Todo app) is deployed with one command, `kubectl apply -k project`, from [kustomization.yaml](kustomization.yaml):

| Part | Resources | Image |
| --- | --- | --- |
| Frontend ([../the_project](../the_project)) | Deployment `the-project`, LoadBalancer Service `the-project-svc` (port `80` → `3000`), ConfigMap `the-project-config`, PersistentVolumeClaim `the-project-claim` | `ingadivra/the-project:3.5` |
| Backend ([../todo_backend](../todo_backend)) | Deployment `todo-backend`, ClusterIP Service `todo-backend-svc` (port `2347` → `3000`) | `ingadivra/todo-backend:3.5` |
| Database | StatefulSet `todo-postgres`, headless Service `todo-postgres-svc` | `postgres:17` |
| Wikipedia todos ([../todo_cronjob](../todo_cronjob)) | CronJob `todo-cronjob`, every hour | `ingadivra/todo-cronjob:3.5` |

Kustomize sets the namespace `project` for every resource and the image tags (`images:` in `kustomization.yaml`). The manifests in [manifests](manifests) have no namespace and no image tag of their own.

The Secret `todo-postgres-secret` is not in the repository, because the repository is public. It is created by hand (step 3).

## Differences from the local k3d setup

The k3d manifests (`../the_project/manifests`, `../todo_backend/manifests`, `../todo_cronjob/manifests`, `../persistent_volume`) are not changed and are still applied with `kubectl apply -f` in k3d.

| | k3d | GKE (this directory) |
| --- | --- | --- |
| Images | `the-project:2.6`, `todo-backend:2.10`, `todo-cronjob:2.9` (only `linux/arm64`) | `3.5` tags, built for `linux/amd64` and `linux/arm64` |
| Public access | Traefik Ingress `the-project-ingress` | LoadBalancer Service `the-project-svc`, port `80` |
| Image cache volume | local PersistentVolume `the-project-pv` on a k3d node, StorageClass `the-project-storage` | PersistentVolumeClaim without `storageClassName`: GKE creates a Persistent Disk |
| PostgreSQL volume | StorageClass `local-path`, `100Mi` | no `storageClassName`, `1Gi`: GKE creates a Persistent Disk |
| Frontend update strategy | RollingUpdate | `Recreate`: the disk is ReadWriteOnce, so the old pod must stop before the new one can use it |
| Namespace | in every manifest | set by Kustomize |

The application code is the same.

## Kustomize

Show what would be applied, without changing anything in the cluster:

```bash
kubectl kustomize project
```

The output has 9 resources, all in namespace `project`, with the image tags `3.5` and no `storageClassName`.

## 1. Images

GKE nodes are `linux/amd64`, the old images are only `linux/arm64`. Build all three for both architectures.

```bash
cd the_project
docker buildx build --platform linux/amd64,linux/arm64 -t ingadivra/the-project:3.5 --push .
cd ../todo_backend
docker buildx build --platform linux/amd64,linux/arm64 -t ingadivra/todo-backend:3.5 --push .
cd ../todo_cronjob
docker buildx build --platform linux/amd64,linux/arm64 -t ingadivra/todo-cronjob:3.5 --push .
cd ..

docker buildx imagetools inspect ingadivra/the-project:3.5
docker buildx imagetools inspect ingadivra/todo-backend:3.5
docker buildx imagetools inspect ingadivra/todo-cronjob:3.5
```

Every image must list `linux/amd64`.

## 2. Cluster and kubectl context

The project uses the cluster `dwk-cluster` (see [../ping_pong/manifests-gke/README.md](../ping_pong/manifests-gke/README.md) for how to create it). It is separate from the exercises: the namespace is `project`, the exercises use `exercises`, so no names collide.

Run the commands from the repository root, all in the same terminal window:

```bash
GKE_CTX=$(kubectl config get-contexts -o name | grep '^gke_.*_europe-north1-b_dwk-cluster$')
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" get nodes
kubectl --context "$GKE_CTX" get namespaces
```

`echo` must print one name that starts with `gke_`. Every `kubectl` command below has `--context "$GKE_CTX"`, so nothing goes to the local k3d cluster.

The cluster has two small nodes (`e2-small`, 2 GB memory each). The project adds four pods (frontend, backend, PostgreSQL and the hourly CronJob pod). If the exercise resources of 3.4 are still running and the project pods stay `Pending` with `Insufficient cpu` or `Insufficient memory`, add a node:

```bash
gcloud container clusters resize dwk-cluster --zone=europe-north1-b --num-nodes=3
```

## 3. Namespace and Secret

```bash
kubectl --context "$GKE_CTX" apply -f namespaces/project.yaml

kubectl --context "$GKE_CTX" create secret generic todo-postgres-secret -n project \
  --from-literal=POSTGRES_DB=todos \
  --from-literal=POSTGRES_USER=todo \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)"

kubectl --context "$GKE_CTX" describe secret todo-postgres-secret -n project
```

The password is generated randomly and is not printed. `describe` shows only the sizes of the values.

## 4. Deploy

```bash
kubectl --context "$GKE_CTX" apply -k project

kubectl --context "$GKE_CTX" rollout status statefulset/todo-postgres -n project
kubectl --context "$GKE_CTX" rollout status deployment/todo-backend -n project
kubectl --context "$GKE_CTX" rollout status deployment/the-project -n project
kubectl --context "$GKE_CTX" get pods,svc,pvc,cronjob -n project
```

Both PersistentVolumeClaims (`the-project-claim` and `todo-postgres-data-todo-postgres-0`) must be `Bound`, with StorageClass `standard-rwo`.

`kubectl --context "$GKE_CTX" logs -n project deployment/todo-backend` shows the event `DB_CONNECTED`.

Wait until the Service gets an external IP address (press `Ctrl+C` when `EXTERNAL-IP` is not `<pending>`):

```bash
kubectl --context "$GKE_CTX" get svc the-project-svc -n project --watch
```

## 5. Test

```bash
PROJECT_IP=$(kubectl --context "$GKE_CTX" get svc the-project-svc -n project -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
echo "$PROJECT_IP"

curl -i "http://$PROJECT_IP/"
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' "http://$PROJECT_IP/image"
curl -i -X POST --data-urlencode "todo=Deployed with Kustomize to GKE" "http://$PROJECT_IP/todos"
curl -s "http://$PROJECT_IP/" | grep "Deployed with Kustomize"
```

Expected:

- `/` returns `200` with the Todo App page.
- `/image` returns `200 image/jpeg`.
- `POST /todos` returns `302` (redirect to `/`), and the new todo is on the page.

Open `http://PROJECT_IP/` in the browser too. The address is plain HTTP on port 80.

Run the CronJob once by hand instead of waiting for the next full hour:

```bash
kubectl --context "$GKE_CTX" create job todo-cronjob-manual --from=cronjob/todo-cronjob -n project
kubectl --context "$GKE_CTX" wait --for=condition=complete job/todo-cronjob-manual -n project --timeout=120s
kubectl --context "$GKE_CTX" logs -n project job/todo-cronjob-manual
curl -s "http://$PROJECT_IP/" | grep "Read https://en.wikipedia.org/wiki/"
```

The page shows a new todo `Read https://en.wikipedia.org/wiki/...`.

The todos are in the database:

```bash
kubectl --context "$GKE_CTX" exec -n project todo-postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT * FROM todos;"'
```

Check that the data is kept when the pods restart:

```bash
kubectl --context "$GKE_CTX" delete pod -n project -l app=the-project
kubectl --context "$GKE_CTX" delete pod -n project todo-postgres-0
kubectl --context "$GKE_CTX" rollout status deployment/the-project -n project
kubectl --context "$GKE_CTX" rollout status statefulset/todo-postgres -n project
curl -s "http://$PROJECT_IP/" | grep "Deployed with Kustomize"
```

The todo is still there. While `todo-postgres-0` is starting, the page can show `Could not load todos` for a few seconds.

## 6. Delete the cloud resources

The cluster, the load balancer and the two disks use the free credits. Delete them when testing is done.

Delete the namespace `project`. This removes the LoadBalancer of `the-project-svc` and both PersistentVolumeClaims, and with them the Persistent Disks. (`kubectl delete -k project` alone would leave the PostgreSQL claim, because StatefulSets do not delete their claims, and it does not delete the Secret.)

`kubectl delete` with `--wait=true` keeps waiting until the cleanup is done. Do not type other commands while it waits.

```bash
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" delete namespace project --wait=true --timeout=600s
kubectl --context "$GKE_CTX" get namespace project
```

The check must answer `NotFound` (not `Terminating`).

If the exercise resources (namespace `exercises`, exercise 3.4) are still in the cluster, delete them too, the Gateway first. See step 6 of [../log_output/manifests-gke-rewrite/README.md](../log_output/manifests-gke-rewrite/README.md):

```bash
kubectl --context "$GKE_CTX" delete gateway log-output-gateway -n exercises --wait=true --timeout=600s
kubectl --context "$GKE_CTX" delete namespace exercises --wait=true --timeout=600s
kubectl --context "$GKE_CTX" get namespace exercises
```

When no project or exercise namespace is left, `get pv` must show `No resources found`:

```bash
kubectl --context "$GKE_CTX" get pv
```

Only then delete the cluster:

```bash
gcloud container clusters delete dwk-cluster --zone=europe-north1-b
```

Check that nothing is left. All lists must be empty (`Listed 0 items.` or no output):

```bash
gcloud container clusters list
gcloud compute forwarding-rules list
gcloud compute target-pools list
gcloud compute target-http-proxies list
gcloud compute url-maps list
gcloud compute backend-services list
gcloud compute health-checks list
gcloud compute http-health-checks list
gcloud compute network-endpoint-groups list
gcloud compute addresses list
gcloud compute disks list
```

If something is still listed a few minutes after the cluster was deleted, delete it by name, for example `gcloud compute disks delete NAME --zone=europe-north1-b`.

Finally, switch kubectl back to the local cluster:

```bash
kubectl config use-context k3d-k3s-default
```
