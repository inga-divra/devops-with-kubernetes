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

## Automatic deployment (exercise 3.6)

The GitHub Actions workflow [../.github/workflows/project.yaml](../.github/workflows/project.yaml) deploys the project to GKE on every push to `main` that changes `the_project`, `todo_backend`, `todo_cronjob`, `project` or the workflow itself (changes to `.md` files only do not start it). It can also be started by hand from the Actions tab (`workflow_dispatch`).

What the workflow does:

1. Logs in to Google Cloud with Workload Identity Federation. GitHub gives the job a short-lived OIDC token, and Google Cloud exchanges it for a token of the service account `github-project-deployer`. There is no service account JSON key anywhere.
2. Builds `the-project`, `todo-backend` and `todo-cronjob` from their directories and pushes them to Artifact Registry, tagged with the commit SHA:
   `europe-north1-docker.pkg.dev/PROJECT_ID/dwk-project/the-project:COMMIT_SHA` (the same for the other two). PostgreSQL uses the public `postgres:17` image and is not built.
3. Runs `kustomize edit set image` in the runner, so `kustomization.yaml` uses exactly these images (the file in the repository is not changed), and applies `kustomize build . | kubectl apply -f -`.
4. Waits for `kubectl rollout status` of `todo-backend` and `the-project`.

`kubectl apply` only updates the resources that changed. The Secret `todo-postgres-secret` is not part of the Kustomization and is never touched. The two PersistentVolumeClaims and the StatefulSet `todo-postgres` keep their specs, so the disks and the todos stay. The frontend keeps `strategy: Recreate` (see [Differences from the local k3d setup](#differences-from-the-local-k3d-setup)): its disk is ReadWriteOnce, so the old pod stops before the new one starts.

The only workflow in the repository is this one. It deploys nothing but the `project` directory, and its Kubernetes permissions are limited to the namespace `project`.

### Permissions

| Who | Role | Scope | Why |
| --- | --- | --- | --- |
| Service account `github-project-deployer` | `roles/artifactregistry.writer` | Artifact Registry repository `dwk-project` | push the images |
| Service account `github-project-deployer` | `roles/container.clusterViewer` | project | find the cluster and get its credentials |
| Service account `github-project-deployer` | Kubernetes ClusterRole `edit` (RoleBinding) | namespace `project` only | apply the manifests, wait for the rollout |
| GitHub Actions of `inga-divra/devops-with-kubernetes` on `refs/heads/main` | `roles/iam.workloadIdentityUser` | the service account | use the service account without a key |
| GKE node service account | `roles/artifactregistry.reader` | Artifact Registry repository `dwk-project` | pull the images |

The Workload Identity provider accepts only tokens of this repository (`assertion.repository`) from the `main` branch (`assertion.ref`). Other repositories, forks and other branches are rejected.

### 1. Google Cloud setup (once)

Run in a terminal where `gcloud` is logged in and the project is set:

```bash
PROJECT_ID=$(gcloud config get-value project)
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
GITHUB_REPO=inga-divra/devops-with-kubernetes
SA_EMAIL="github-project-deployer@$PROJECT_ID.iam.gserviceaccount.com"
echo "$PROJECT_ID $PROJECT_NUMBER $SA_EMAIL"
```

Enable the APIs:

```bash
gcloud services enable \
  artifactregistry.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com
```

Artifact Registry repository for the images:

```bash
gcloud artifacts repositories create dwk-project \
  --repository-format=docker \
  --location=europe-north1 \
  --description="Images of the DevOps with Kubernetes project"
```

Service account and its roles:

```bash
gcloud iam service-accounts create github-project-deployer \
  --display-name="GitHub Actions deployer of the project"

gcloud artifacts repositories add-iam-policy-binding dwk-project \
  --location=europe-north1 \
  --member="serviceAccount:$SA_EMAIL" \
  --role=roles/artifactregistry.writer

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$SA_EMAIL" \
  --role=roles/container.clusterViewer \
  --condition=None
```

Let the GKE nodes pull the images. Check which service account the nodes use; `default` means the Compute Engine default service account:

```bash
gcloud container clusters describe dwk-cluster --zone=europe-north1-b \
  --format='value(nodeConfig.serviceAccount)'

gcloud artifacts repositories add-iam-policy-binding dwk-project \
  --location=europe-north1 \
  --member="serviceAccount:$PROJECT_NUMBER-compute@developer.gserviceaccount.com" \
  --role=roles/artifactregistry.reader
```

If the first command prints another service account than `default`, use that one as the member instead.

Workload Identity pool and provider for GitHub, limited to this repository and its `main` branch:

```bash
gcloud iam workload-identity-pools create github-pool \
  --location=global \
  --display-name="GitHub Actions"

gcloud iam workload-identity-pools providers create-oidc github-provider \
  --location=global \
  --workload-identity-pool=github-pool \
  --display-name="devops-with-kubernetes repo" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
  --attribute-condition="assertion.repository == '$GITHUB_REPO' && assertion.ref == 'refs/heads/main'"
```

Allow only this repository to use the service account:

```bash
gcloud iam service-accounts add-iam-policy-binding "$SA_EMAIL" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github-pool/attribute.repository/$GITHUB_REPO"
```

The full name of the provider, needed for GitHub in step 3:

```bash
gcloud iam workload-identity-pools providers describe github-provider \
  --location=global \
  --workload-identity-pool=github-pool \
  --format='value(name)'
```

It looks like `projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/github-pool/providers/github-provider`.

Check the restriction of the provider and of the service account:

```bash
gcloud iam workload-identity-pools providers describe github-provider \
  --location=global \
  --workload-identity-pool=github-pool \
  --format='value(attributeCondition)'

gcloud iam service-accounts get-iam-policy "$SA_EMAIL" \
  --format='table(bindings.role,bindings.members)'
```

The condition must name `inga-divra/devops-with-kubernetes`, and `roles/iam.workloadIdentityUser` must be given only to `principalSet://.../github-pool/attribute.repository/inga-divra/devops-with-kubernetes`.

### 2. Kubernetes permission (once per cluster)

The namespace `project` and the Secret must already exist (steps 3 and 4 of the manual deployment above). Give the service account the `edit` role in the namespace `project` only:

```bash
GKE_CTX=$(kubectl config get-contexts -o name | grep '^gke_.*_europe-north1-b_dwk-cluster$')
kubectl --context "$GKE_CTX" create rolebinding github-project-deployer \
  -n project --clusterrole=edit --user="$SA_EMAIL"

kubectl --context "$GKE_CTX" auth can-i patch deployments -n project --as="$SA_EMAIL"
kubectl --context "$GKE_CTX" auth can-i patch deployments -n default --as="$SA_EMAIL"
kubectl --context "$GKE_CTX" auth can-i get secrets -n project --as="$SA_EMAIL"
```

Expected: `yes`, `no`, `yes`. (`edit` can read Secrets in its namespace; the workflow does not use them.) The RoleBinding is part of the cluster: if the cluster is created again, create the namespace, the Secret and this RoleBinding again.

### 3. GitHub setup (once)

In the repository on GitHub: **Settings → Environments → New environment**, name `GKE_PROJECT`.

- **Deployment branches and tags**: choose **Selected branches and tags** and add `main`.
- **Environment secrets** → **Add environment secret**:

| Name | Value |
| --- | --- |
| `GKE_PROJECT` | the project ID (`echo "$PROJECT_ID"`) |
| `SERVICE_ACCOUNT` | the service account e-mail (`echo "$SA_EMAIL"`) |
| `WORKLOAD_IDENTITY_PROVIDER` | the full provider name from the last command of step 1 |

None of these values is a password, but they are kept out of the repository. There is no JSON key to store.

### 4. Push and check

Do steps 1–3 before pushing the workflow: the push of `.github/workflows/project.yaml` already starts the first run.

After a push to `main`:

1. On GitHub, open **Actions → Deploy the project to GKE** and the newest run. All steps must be green. The step **Wait for the rollout** shows `successfully rolled out` for `todo-backend` and `the-project`, and the images with the commit SHA.
2. Check the cluster:

   ```bash
   git rev-parse HEAD
   kubectl --context "$GKE_CTX" get deployment,cronjob -n project -o wide
   kubectl --context "$GKE_CTX" get pods,pvc -n project
   gcloud artifacts docker images list europe-north1-docker.pkg.dev/$PROJECT_ID/dwk-project --include-tags
   ```

   The images of `the-project`, `todo-backend` and `todo-cronjob` are `europe-north1-docker.pkg.dev/PROJECT_ID/dwk-project/...:SHA`, where `SHA` is the output of `git rev-parse HEAD`. The PersistentVolumeClaims have the same `VOLUME` names as before, so the disks were kept.

3. Open `http://PROJECT_IP/`. The todos created before are still there.

To see a deployment of a new version, change something small in the project (for example the text of the page in `the_project/index.js`), commit and push to `main`, and repeat the checks. The images get the new commit SHA.

Note: after the workflow has run, the cluster uses the Artifact Registry images. Running `kubectl apply -k project` by hand would switch back to the Docker Hub images `3.5` from `kustomization.yaml`. Let the workflow deploy instead (Actions → **Run workflow**).

### When the cluster is deleted

The workflow cannot reach a deleted cluster, so a push would end with a failed run. To avoid that, disable it in **Actions → Deploy the project to GKE → ⋯ → Disable workflow**, and enable it again after the cluster, the namespace, the Secret and the RoleBinding are created again.

The Workload Identity pool, the service account and the IAM bindings cost nothing. The images in Artifact Registry use a little storage; to delete them at the end of the course:

```bash
gcloud artifacts repositories delete dwk-project --location=europe-north1
```
