# Ping-pong in Google Kubernetes Engine (exercise 3.1)

These manifests run Ping-pong and its PostgreSQL database in a GKE cluster. The application is exposed with a `LoadBalancer` Service instead of an Ingress.

The local k3d manifests in [../manifests](../manifests) are not changed. The differences:

| | k3d ([../manifests](../manifests)) | GKE (this directory) |
| --- | --- | --- |
| Image | `ingadivra/ping-pong:2.7` (only `linux/arm64`) | `ingadivra/ping-pong:3.1` (`linux/amd64` and `linux/arm64`) |
| Ping-pong Service | `ClusterIP`, port `2346`, behind the Ingress of `log_output` | `LoadBalancer`, port `80` → container port `3000` |
| PostgreSQL volume | `storageClassName: local-path`, `100Mi` | no `storageClassName`, `1Gi`: GKE uses its default StorageClass and creates a Persistent Disk |

Everything else is the same: namespace `exercises`, Secret `postgres-secret`, headless Service `postgres-svc`, StatefulSet `postgres` with `PGDATA=/var/lib/postgresql/data/pgdata`. The subdirectory matters on GKE: a new Persistent Disk has a `lost+found` directory, and PostgreSQL refuses to initialize a directory that is not empty.

Files:

- `postgres.yaml`: the headless Service `postgres-svc` and the StatefulSet `postgres`
- `deployment.yaml`: the ping-pong Deployment
- `service.yaml`: the LoadBalancer Service `ping-pong-svc`

The namespace manifest is [../../namespaces/exercises.yaml](../../namespaces/exercises.yaml), the same as for k3d.

## 1. Image

GKE nodes (`e2-small`) use the `linux/amd64` architecture. An image built on an Apple Silicon Mac with `docker build` is only `linux/arm64`, and it does not start on GKE (`exec format error`). Build the image for both architectures.

Run these commands from the `ping_pong` directory:

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t ingadivra/ping-pong:3.1 --push .
docker buildx imagetools inspect ingadivra/ping-pong:3.1
```

The output must list `linux/amd64`.

If the build fails with `Multi-platform build is not supported for the docker driver`, create a builder first:

```bash
docker buildx create --name multiarch --use
```

## 2. Cluster

Run the rest of the commands from the repository root.

```bash
gcloud container clusters create dwk-cluster \
  --zone=europe-north1-b \
  --cluster-version=1.36 \
  --disk-size=32 \
  --num-nodes=2 \
  --machine-type=e2-small
```

The course uses `--num-nodes=4`. Two nodes are enough for Ping-pong and PostgreSQL. If pods stay `Pending` with `Insufficient cpu` or `Insufficient memory`, add a node:

```bash
gcloud container clusters resize dwk-cluster --zone=europe-north1-b --num-nodes=3
```

## 3. kubectl context

`gcloud container clusters create` adds a kubeconfig context for the new cluster and makes it the current context. The local k3d cluster has its own context, `k3d-k3s-default`.

```bash
kubectl config get-contexts
kubectl config current-context
```

If the GKE context is missing (for example, on another computer), create it:

```bash
gcloud container clusters get-credentials dwk-cluster --zone=europe-north1-b
```

To be sure that no command goes to the local cluster by mistake, save the GKE context name in a variable and pass it with `--context` to every command below:

```bash
GKE_CTX=$(kubectl config get-contexts -o name | grep '^gke_.*_europe-north1-b_dwk-cluster$')
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" cluster-info
```

`echo` must print one name that starts with `gke_`. The `cluster-info` output must show a public IP address, not `https://0.0.0.0:...`. Run all the commands in the same terminal window, so that the variable stays set.

## 4. Namespace and Secret

```bash
kubectl --context "$GKE_CTX" apply -f namespaces/exercises.yaml
```

The Secret is not in the repository, because the repository is public. Create it by hand. The password is generated randomly and is not printed:

```bash
kubectl --context "$GKE_CTX" create secret generic postgres-secret -n exercises \
  --from-literal=POSTGRES_DB=pingpong \
  --from-literal=POSTGRES_USER=pingpong \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)"

kubectl --context "$GKE_CTX" describe secret postgres-secret -n exercises
```

`describe` shows only the sizes of the values, not the values.

## 5. PostgreSQL

```bash
kubectl --context "$GKE_CTX" apply -f ping_pong/manifests-gke/postgres.yaml
kubectl --context "$GKE_CTX" rollout status statefulset/postgres -n exercises
kubectl --context "$GKE_CTX" get statefulset,pods,pvc -n exercises
```

The PersistentVolumeClaim `postgres-data-postgres-0` must be `Bound`. GKE creates the disk automatically; this takes up to a minute. Google Cloud may create a disk bigger than `1Gi`, because Persistent Disks have a minimum size.

Check the SQL connection:

```bash
kubectl --context "$GKE_CTX" exec -n exercises postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT version();"'
```

## 6. Ping-pong

```bash
kubectl --context "$GKE_CTX" apply -f ping_pong/manifests-gke/deployment.yaml
kubectl --context "$GKE_CTX" apply -f ping_pong/manifests-gke/service.yaml
kubectl --context "$GKE_CTX" rollout status deployment/ping-pong -n exercises
kubectl --context "$GKE_CTX" logs -n exercises deployment/ping-pong
```

The log shows `Connected to PostgreSQL at postgres-svc:5432, database pingpong`.

Wait until the Service gets an external IP address (press `Ctrl+C` when `EXTERNAL-IP` is not `<pending>`):

```bash
kubectl --context "$GKE_CTX" get svc ping-pong-svc -n exercises --watch
```

## 7. Test

```bash
EXTERNAL_IP=$(kubectl --context "$GKE_CTX" get svc ping-pong-svc -n exercises -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
echo "$EXTERNAL_IP"

curl "http://$EXTERNAL_IP/pingpong"
curl "http://$EXTERNAL_IP/pingpong"
curl "http://$EXTERNAL_IP/pings"
curl -i "http://$EXTERNAL_IP/"
```

Expected: `pong 0`, `pong 1`, then `2`, then `404 Not Found` for `/`. The application answers on `/pingpong`, not on `/`. The address is plain HTTP on port 80; HTTPS does not work.

The counter in the database:

```bash
kubectl --context "$GKE_CTX" exec -n exercises postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT * FROM pingpong_counter;"'
```

Check that the counter is kept when the pods restart:

```bash
kubectl --context "$GKE_CTX" delete pod -n exercises -l app=ping-pong
kubectl --context "$GKE_CTX" rollout status deployment/ping-pong -n exercises
curl "http://$EXTERNAL_IP/pingpong"

kubectl --context "$GKE_CTX" delete pod -n exercises postgres-0
kubectl --context "$GKE_CTX" rollout status statefulset/postgres -n exercises
curl "http://$EXTERNAL_IP/pingpong"
```

The counter continues from the previous number. While `postgres-0` is starting, `/pingpong` can return `503` for a few seconds.

## 8. Back to the local cluster

```bash
kubectl config use-context k3d-k3s-default
kubectl config current-context
```

## 9. Delete the cloud resources

The cluster, the load balancer and the disk use the free credits while they exist. Delete them when testing is done.

First delete the namespace in GKE. Kubernetes then removes the Google Cloud load balancer of the Service and the Persistent Disk of the PersistentVolumeClaim. Use `--context "$GKE_CTX"`: the local k3d cluster also has a namespace `exercises`, and it must not be deleted.

```bash
echo "$GKE_CTX"
kubectl --context "$GKE_CTX" delete namespace exercises
```

Then delete the cluster:

```bash
gcloud container clusters delete dwk-cluster --zone=europe-north1-b
```

Check that nothing is left. All three lists must be empty:

```bash
gcloud container clusters list
gcloud compute disks list
gcloud compute forwarding-rules list
```

If a disk is still listed, delete it with `gcloud compute disks delete NAME --zone=europe-north1-b`.

Deleting the cluster deletes everything deployed to it, including the counter. To continue later, create the cluster again and repeat steps 2–7.
