# The project in Google Kubernetes Engine with Kustomize (exercise 3.5)

> **Exercise 4.10:** the Kubernetes and GitOps configuration of the project (`kustomization.yaml`, `manifests/`, `manifests-test/`, `argocd/`, `cluster-setup/` and `gitops/`) moved to its own repository, [inga-divra/dwk-project-config](https://github.com/inga-divra/dwk-project-config), with the same paths. Links to those files below point there. This README stays the documentation of every step; see [Separate code and configuration repositories (exercise 4.10)](#separate-code-and-configuration-repositories-exercise-410).

The whole project (Todo app) is deployed with one command, `kubectl apply -k project`, from [kustomization.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/kustomization.yaml):

| Part | Resources | Image |
| --- | --- | --- |
| Frontend ([../the_project](../the_project)) | Deployment `the-project`, LoadBalancer Service `the-project-svc` (port `80` → `3000`), ConfigMap `the-project-config`, PersistentVolumeClaim `the-project-claim` | `ingadivra/the-project:3.5` |
| Backend ([../todo_backend](../todo_backend)) | Deployment `todo-backend`, ClusterIP Service `todo-backend-svc` (port `2347` → `3000`) | `ingadivra/todo-backend:3.5` |
| Database | StatefulSet `todo-postgres`, headless Service `todo-postgres-svc` | `postgres:17` |
| Wikipedia todos ([../todo_cronjob](../todo_cronjob)) | CronJob `todo-cronjob`, every hour | `ingadivra/todo-cronjob:3.5` |

Kustomize sets the namespace `project` for every resource and the image tags (`images:` in `kustomization.yaml`). The manifests in [manifests](https://github.com/inga-divra/dwk-project-config/tree/main/project/manifests) have no namespace and no image tag of their own.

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

The only workflow in the repository is this one. It deploys nothing but the `project` directory. In exercise 3.6 its Kubernetes permissions were limited to the namespace `project`; exercise 3.7 adds branch namespaces, see [Separate environment for each branch](#separate-environment-for-each-branch-exercise-37).

### Permissions

| Who | Role | Scope | Why |
| --- | --- | --- | --- |
| Service account `github-project-deployer` | `roles/artifactregistry.writer` | Artifact Registry repository `dwk-project` | push the images |
| Service account `github-project-deployer` | `roles/container.clusterViewer` | project | find the cluster and get its credentials |
| Service account `github-project-deployer` | Kubernetes ClusterRole `edit` (RoleBinding) | namespace `project` only | apply the manifests, wait for the rollout |
| GitHub Actions of `inga-divra/devops-with-kubernetes` (`main` only in 3.6, every branch from 3.7) | `roles/iam.workloadIdentityUser` | the service account | use the service account without a key |
| GKE node service account | `roles/artifactregistry.reader` | Artifact Registry repository `dwk-project` | pull the images |

In exercise 3.6 the Workload Identity provider accepts only tokens of this repository (`assertion.repository`) from the `main` branch (`assertion.ref`). Other repositories, forks and other branches are rejected. Exercise 3.7 allows every branch of this repository, see below.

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

- **Deployment branches and tags**: choose **Selected branches and tags** and add `main` (exercise 3.7 adds `*`).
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

The ClusterRole, the ClusterRoleBinding and the admission policies of exercise 3.7 are part of the cluster too: apply them again after the cluster is created again (step 1 of the next section).

## Separate environment for each branch (exercise 3.7)

The same workflow, [../.github/workflows/project.yaml](../.github/workflows/project.yaml), now runs on a push to any branch (and by hand for any branch). Every branch gets its own environment in its own namespace:

| Branch | Namespace | Image tag |
| --- | --- | --- |
| `main` | `project` (the same as in exercise 3.6) | `main-COMMIT_SHA` |
| any other branch, for example `test-branch` | the name of the branch, `test-branch` | `test-branch-COMMIT_SHA` |

Every commit has its own image tag, so Kustomize always deploys exactly the images built in that run. `kustomize edit set namespace` and `kustomize edit set image` change `kustomization.yaml` only in the runner. The manifests have no namespace of their own, and the apps reach each other by short Service names (`todo-backend-svc`, `todo-postgres-svc`), so the same manifests work in every namespace.

For a branch other than `main`, the step **Prepare the namespace of the branch** creates what is missing (and only what is missing, so the next push to the same branch keeps the data):

1. the namespace, with the label `dwk-environment=branch`;
2. a RoleBinding `github-project-deployer` that gives the service account the ClusterRole `edit` in this namespace only;
3. the Secret `todo-postgres-secret` with a new random password (`openssl rand -hex 24`). The password is masked in the log and is never printed or stored anywhere else. Every branch has its own database and its own password.

For `main` this step is skipped: the namespace `project`, its Secret, its RoleBinding, the StatefulSet `todo-postgres` and both PersistentVolumeClaims stay as they are, and only the images change. The frontend keeps `strategy: Recreate` in every namespace, because its disk is ReadWriteOnce.

A branch environment has all parts of the project: the frontend with its own LoadBalancer and public IP address, todo-backend, PostgreSQL with its own disk, the ConfigMap and the hourly CronJob.

**Capacity and cost.** The cluster has two `e2-small` nodes (2 GB of memory each, a big part of it used by GKE itself). The manifests have no resource requests, so Kubernetes does not refuse new pods, but every branch adds three running pods (about 150–250 MB together) and the CronJob pod once an hour. Every branch also gets one more Google Cloud load balancer and two 1 GiB disks, which use trial credit for as long as they exist. Test one branch at a time and delete its namespace when the test is done (step 6).

### Permissions added in exercise 3.7

| Who | Role | Scope | Why |
| --- | --- | --- | --- |
| Service account `github-project-deployer` | ClusterRole `github-project-deployer-branches`: `get`, `create` namespaces; `get`, `create` RoleBindings; `bind` the ClusterRole `edit` | cluster (limited by the admission policies) | create the namespace of a new branch and its RoleBinding |
| Service account `github-project-deployer` | ClusterRole `edit` (RoleBinding made by the workflow) | each branch namespace only | deploy the project there |
| GitHub Actions of `inga-divra/devops-with-kubernetes` on any branch (`refs/heads/*`) | Workload Identity provider condition | the provider `github-provider` | log in from every branch, not only from `main` |

The service account does not get `cluster-admin` and does not get `edit` in all namespaces. It cannot change namespaces (from exercise 3.8 it can delete only branch namespaces, see below). Two ValidatingAdmissionPolicies in [cluster-setup/github-deployer-branches.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/cluster-setup/github-deployer-branches.yaml) close the remaining gaps: a namespace created by the service account must have the label `dwk-environment=branch`, and a RoleBinding created by the service account must be in such a namespace, must point to `edit` and must name only the service account itself. So it can never give itself rights in `kube-system`, `default` or any namespace it did not create for a branch.

Do steps 1–3 before the first push of a branch other than `main`. A push to `main` works without them.

### 1. Kubernetes: cluster permissions (once per cluster, by the cluster owner)

```bash
GKE_CTX=$(kubectl config get-contexts -o name | grep '^gke_.*_europe-north1-b_dwk-cluster$')
PROJECT_ID=$(gcloud config get-value project)
SA_EMAIL="github-project-deployer@$PROJECT_ID.iam.gserviceaccount.com"

kubectl --context "$GKE_CTX" apply --dry-run=server -f project/cluster-setup/github-deployer-branches.yaml
kubectl --context "$GKE_CTX" apply -f project/cluster-setup/github-deployer-branches.yaml

kubectl --context "$GKE_CTX" create clusterrolebinding github-project-deployer-branches \
  --clusterrole=github-project-deployer-branches --user="$SA_EMAIL"
```

The service account e-mail is used only on the command line, so the project ID stays out of the repository.

Check that the policies have no type errors (an empty output is good):

```bash
kubectl --context "$GKE_CTX" get validatingadmissionpolicy \
  github-project-deployer-namespaces github-project-deployer-rolebindings \
  -o jsonpath='{range .items[*]}{.metadata.name}: {.status.typeChecking}{"\n"}{end}'
```

Check the RBAC rights of the service account:

```bash
kubectl --context "$GKE_CTX" auth can-i create namespaces --as="$SA_EMAIL"               # yes
kubectl --context "$GKE_CTX" auth can-i delete namespaces --as="$SA_EMAIL"               # no (yes after exercise 3.8)
kubectl --context "$GKE_CTX" auth can-i patch namespaces --as="$SA_EMAIL"                # no
kubectl --context "$GKE_CTX" auth can-i bind clusterroles/edit --as="$SA_EMAIL"          # yes
kubectl --context "$GKE_CTX" auth can-i bind clusterroles/cluster-admin --as="$SA_EMAIL" # no
kubectl --context "$GKE_CTX" auth can-i create deployments -n kube-system --as="$SA_EMAIL" # no
kubectl --context "$GKE_CTX" auth can-i patch deployments -n project --as="$SA_EMAIL"    # yes
```

Check the admission policies with server dry runs (nothing is created):

```bash
# Denied: a namespace without the label
kubectl --context "$GKE_CTX" create namespace vap-test --as="$SA_EMAIL" --dry-run=server

# Allowed: a namespace with the label -> "namespace/vap-test created (server dry run)"
kubectl create namespace vap-test --dry-run=client -o yaml \
  | kubectl label --local -f - dwk-environment=branch -o yaml \
  | kubectl --context "$GKE_CTX" create --as="$SA_EMAIL" --dry-run=server -f -

# Denied: a RoleBinding in a namespace that is not a branch namespace
kubectl --context "$GKE_CTX" create rolebinding vap-test -n default \
  --clusterrole=edit --user="$SA_EMAIL" --as="$SA_EMAIL" --dry-run=server
```

The denied commands end with `denied request: ValidatingAdmissionPolicy 'github-project-deployer-...'` and the message of the policy.

### 2. Google Cloud: Workload Identity provider

In exercise 3.6 the provider accepts only `main`. Show the current condition:

```bash
gcloud iam workload-identity-pools providers describe github-provider \
  --location=global --workload-identity-pool=github-pool \
  --format='value(attributeCondition)'
```

It is `assertion.repository=='inga-divra/devops-with-kubernetes' && assertion.ref=='refs/heads/main'`. Change only the branch part:

```bash
gcloud iam workload-identity-pools providers update-oidc github-provider \
  --location=global --workload-identity-pool=github-pool \
  --attribute-condition="assertion.repository=='inga-divra/devops-with-kubernetes' && assertion.ref.startsWith('refs/heads/')"
```

Run the `describe` command again to see the new condition.

What changes: tokens from every branch of this repository are accepted. What stays: tokens of other repositories and forks are still rejected (`assertion.repository`), and so are tags (`refs/tags/...`) and pull request refs (`refs/pull/...`). The `roles/iam.workloadIdentityUser` binding on the service account is not changed: it is still given only to `principalSet://.../github-pool/attribute.repository/inga-divra/devops-with-kubernetes`. Only people with write access to the repository can push a branch.

To go back to the exercise 3.6 setup, run `update-oidc` with the old condition.

### 3. GitHub: environment `GKE_PROJECT`

**Settings → Environments → GKE_PROJECT → Deployment branches and tags**: keep **Selected branches and tags**, click **Add deployment branch or tag rule**, choose **Ref type: Branch**, type the name pattern `*` and click **Add rule**. Keep the rule `main`.

`*` matches every branch name without `/`. A valid namespace name never contains `/`, so every branch that this workflow can deploy is allowed. The secrets do not change.

### 4. Push to main

After the push of the new workflow to `main`, the run deploys to the namespace `project` as before; only the image tag is now `main-COMMIT_SHA`:

```bash
git rev-parse HEAD
kubectl --context "$GKE_CTX" get deployment,cronjob -n project -o wide
kubectl --context "$GKE_CTX" get pods,pvc -n project
```

The PersistentVolumeClaims have the same `VOLUME` names as before, and the todos at `http://PROJECT_IP/` are still there.

### 5. Test a branch

1. In GitHub Desktop: **Current branch → New branch** `test-branch`, based on `main`.
2. Change the heading in [../the_project/index.js](../the_project/index.js) from `<h1>Todo App</h1>` to `<h1>Todo App (test-branch)</h1>`, commit to `test-branch` and click **Publish branch**.
3. On GitHub, **Actions → Deploy the project to GKE**: the run for `test-branch` must be green. The last step, **Show the address**, prints `Branch test-branch, namespace test-branch: http://IP/`.
4. Check that the environment is separate:

   ```bash
   kubectl --context "$GKE_CTX" get namespace test-branch --show-labels
   kubectl --context "$GKE_CTX" get deployment,cronjob -n test-branch -o wide
   kubectl --context "$GKE_CTX" get pods,svc,pvc,secret,rolebinding -n test-branch
   kubectl --context "$GKE_CTX" describe secret todo-postgres-secret -n test-branch
   kubectl --context "$GKE_CTX" get deployment -n project -o wide
   kubectl --context "$GKE_CTX" get pvc -n project
   ```

   - The namespace `test-branch` has the label `dwk-environment=branch`.
   - Its images have the tag `test-branch-COMMIT_SHA`, and `the-project-svc` has its own EXTERNAL-IP.
   - It has its own two PersistentVolumeClaims with new `VOLUME` names.
   - `describe secret` shows only the sizes of the values, not the password.
   - The namespace `project` still uses the `main-...` images and the same volumes as before.

5. Open the IP of `test-branch`. The heading is `Todo App (test-branch)` and the todo list is empty (a new database). Add a todo there. It must not appear at the IP of `main`, and the todos of `main` must not appear in `test-branch`.
6. In GitHub Desktop, switch back to **Current branch → main** before working on anything else.

### 6. Delete a branch environment

Delete the namespace first. This deletes everything in it: the LoadBalancer with its public IP, the PersistentVolumeClaims and their Google Cloud disks (the StorageClass `standard-rwo` deletes the disk with the claim), the Secret and the RoleBinding.

```bash
kubectl --context "$GKE_CTX" delete namespace test-branch --wait=true
kubectl --context "$GKE_CTX" get namespace test-branch      # NotFound
kubectl --context "$GKE_CTX" get pv                         # only the two volumes of project
gcloud compute forwarding-rules list                        # only the one of project
gcloud compute disks list                                   # the node disks and the two of project
```

Never delete the namespace `project`: it holds the data of `main`.

Then delete the branch: on GitHub **Code → branches → test-branch → Delete**, and in GitHub Desktop (on `main`) **Branch → Delete** `test-branch`. In exercise 3.7 deleting the branch does not delete the namespace by itself, so delete the namespace first; a new push to the branch would create the environment again. From exercise 3.8, deleting the branch on GitHub deletes the namespace automatically, see the next section.

The images of the branch stay in Artifact Registry. They use very little storage; to delete them:

```bash
gcloud artifacts docker images list europe-north1-docker.pkg.dev/$PROJECT_ID/dwk-project --include-tags | grep test-branch
gcloud artifacts docker images delete "europe-north1-docker.pkg.dev/$PROJECT_ID/dwk-project/the-project:test-branch-COMMIT_SHA" --delete-tags
```

(the same for `todo-backend` and `todo-cronjob`).

## Deleting a branch deletes its environment (exercise 3.8)

A second workflow, [../.github/workflows/project-delete.yaml](../.github/workflows/project-delete.yaml), runs on the GitHub `delete` event. When a branch is deleted on GitHub, it deletes the namespace of that branch. Kubernetes then deletes everything in the namespace: the Deployments, the StatefulSet `todo-postgres`, the CronJob, the Secret, the RoleBinding, the LoadBalancer Service with its public IP, and the PersistentVolumeClaims with their Google Cloud disks.

How it works:

- GitHub runs a `delete` workflow from the default branch, so the file must be on `main`. In this run `github.ref` is `refs/heads/main`; the name of the deleted branch is `github.event.ref`. Deleted tags are ignored (`github.event.ref_type == 'branch'`).
- Because the run is on `main`, the Workload Identity provider (`refs/heads/...`) and the environment `GKE_PROJECT` (branch rule `main`) accept it. Nothing changes in Google Cloud or GitHub.
- It uses the same `concurrency` group as the deployment of that branch, so a deployment that is still running finishes first and the namespace is deleted after it.
- It can run again safely: if the namespace does not exist, the run is green and says `Nothing to delete`.
- It starts the deletion with `kubectl delete namespace --wait=false` and then checks the namespace with `kubectl get namespace NAME` every 10 seconds, for at most 15 minutes. `kubectl delete --wait` is not used: it waits with a LIST/WATCH of all namespaces, and the service account may only GET a namespace by name (`Forbidden: cannot list namespaces`). The service account gets no `list` right. A failed GET is retried and never counted as "deleted".

| Deleted branch | What happens |
| --- | --- |
| `test-branch` (namespace with the label `dwk-environment=branch`) | the namespace `test-branch` is deleted |
| a branch whose namespace does not exist | nothing, green run |
| `main`, `project`, `default`, `kube-*`, `gke-*`, `gmp-*` | never deleted, the run is skipped with a warning |
| a name that is not a valid namespace name | nothing (it could not have an environment) |
| a branch whose namespace exists without the label | not deleted, the run fails with an error |

The namespace `project`, the environment of `main`, is protected three times: the workflow skips the name, Kubernetes RBAC alone would allow the delete but the admission policy rejects the name `project` (and `main`, `default`, `kube-*`, `gke-*`, `gmp-*`) whatever its labels are, and the policy also requires the label `dwk-environment=branch`, which `project` does not have.

### Permissions changed in exercise 3.8

| Who | Change | Limited by |
| --- | --- | --- |
| Service account `github-project-deployer` | ClusterRole `github-project-deployer-branches`: namespaces `get`, `create` and now `delete` | ValidatingAdmissionPolicy `github-project-deployer-namespace-deletes`: only namespaces labelled `dwk-environment=branch`, never `project`, `main`, `default`, `kube-*`, `gke-*`, `gmp-*` |

The service account still cannot change namespaces (`patch`, `update`) or labels, and cannot delete all namespaces at once (`deletecollection`). The two policies of exercise 3.7 are not changed.

### 1. Kubernetes: update the cluster setup (once per cluster, by the cluster owner)

Apply the updated file. Only the ClusterRole changes and the new policy with its binding are created; the rest stays `unchanged`:

```bash
GKE_CTX=$(kubectl config get-contexts -o name | grep '^gke_.*_europe-north1-b_dwk-cluster$')
PROJECT_ID=$(gcloud config get-value project)
SA_EMAIL="github-project-deployer@$PROJECT_ID.iam.gserviceaccount.com"

kubectl --context "$GKE_CTX" apply --dry-run=server -f project/cluster-setup/github-deployer-branches.yaml
kubectl --context "$GKE_CTX" apply -f project/cluster-setup/github-deployer-branches.yaml
```

Check that the policy has no type errors (an empty value after the name is good) and the new right:

```bash
kubectl --context "$GKE_CTX" get validatingadmissionpolicy github-project-deployer-namespace-deletes \
  -o jsonpath='{.metadata.name}: {.status.typeChecking}{"\n"}'
kubectl --context "$GKE_CTX" auth can-i delete namespaces --as="$SA_EMAIL"            # yes
kubectl --context "$GKE_CTX" auth can-i deletecollection namespaces --as="$SA_EMAIL"  # no
kubectl --context "$GKE_CTX" auth can-i patch namespaces --as="$SA_EMAIL"             # no
```

Check the policy with server dry runs (nothing is deleted):

```bash
# Denied: project, default and kube-system
kubectl --context "$GKE_CTX" delete namespace project --as="$SA_EMAIL" --dry-run=server
kubectl --context "$GKE_CTX" delete namespace default --as="$SA_EMAIL" --dry-run=server
kubectl --context "$GKE_CTX" delete namespace kube-system --as="$SA_EMAIL" --dry-run=server
```

Each ends with `denied request: ValidatingAdmissionPolicy 'github-project-deployer-namespace-deletes'` and the message of the policy.

Allowed: an empty test namespace with the label. Create it as the owner, try the delete as the service account with a dry run, then delete it as the owner:

```bash
kubectl create namespace vap-delete-test --dry-run=client -o yaml \
  | kubectl label --local -f - dwk-environment=branch -o yaml \
  | kubectl --context "$GKE_CTX" create -f -
kubectl --context "$GKE_CTX" delete namespace vap-delete-test --as="$SA_EMAIL" --dry-run=server
#   namespace "vap-delete-test" deleted (server dry run)
kubectl --context "$GKE_CTX" delete namespace vap-delete-test
```

### 2. Push to main

The `delete` workflow runs only if it is on `main`, so push it before deleting any branch. The push also starts the deployment workflow for `main` (the file in `project/cluster-setup` changed): it deploys to `project` as before, with the images `main-COMMIT_SHA`, and keeps the data.

### 3. Test

1. Create the environment of `test-branch` again: **Actions → Deploy the project to GKE → Run workflow → Branch: test-branch → Run workflow**. When the run is green:

   ```bash
   kubectl --context "$GKE_CTX" get namespace test-branch --show-labels
   kubectl --context "$GKE_CTX" get pods,svc,pvc -n test-branch
   ```

2. Delete the branch on GitHub: **Code → branches → test-branch → Delete** (the trash icon).
3. **Actions → Delete the environment of a branch**: a new run for the deleted branch must be green. The step **Delete the namespace** lists what is deleted and ends with `Branch test-branch deleted: namespace test-branch deleted after about N s.` (usually a few minutes, most of it for the load balancer)
4. Check that the environment is gone and `main` is not touched:

   ```bash
   kubectl --context "$GKE_CTX" get namespace test-branch        # NotFound
   kubectl --context "$GKE_CTX" get pv                           # only the two volumes of project
   kubectl --context "$GKE_CTX" get pods,pvc -n project          # running, the same volumes
   gcloud compute forwarding-rules list                          # only the one of project
   gcloud compute disks list                                     # the node disks and the two of project
   ```

   A Google Cloud disk can take a minute longer to disappear than its PersistentVolume.

5. Run it again: open the same run and click **Re-run all jobs**. It is green and says `Namespace test-branch does not exist. Nothing to delete.`
6. In GitHub Desktop (on `main`): **Branch → Delete** `test-branch`, to delete the local copy too. Deleting a local branch does not start anything; only deleting the branch on GitHub does.

## Exercise 3.9 — DBaaS vs DIY

The Todo backend needs PostgreSQL. There are two common ways to run it next to a GKE cluster:

- **DBaaS:** Google Cloud SQL for PostgreSQL, a database managed by Google outside the cluster.
- **DIY (do it yourself):** what this project uses now. A `postgres:17` StatefulSet in the cluster ([manifests/todo-postgres.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/manifests/todo-postgres.yaml)) whose data lives on a PersistentVolumeClaim, for which GKE creates a Persistent Disk (StorageClass `standard-rwo`).

### Comparison

| | Cloud SQL (DBaaS) | StatefulSet + PVC (DIY) |
| --- | --- | --- |
| **Initial work** | Enable the Cloud SQL Admin API, create an instance (choose edition, machine size, region, storage), create the database and user, and connect the cluster to it: the Cloud SQL Auth Proxy as a sidecar with Workload Identity, or a private IP with VPC peering. The manifests change: no StatefulSet, the backend connects to the proxy or the private IP. | Write a StatefulSet, a headless Service and a Secret, and use a `volumeClaimTemplate`. Already done for this project, and the same manifests also run in the local k3d cluster. |
| **Cost to start** | A separate billed resource from the first hour: the instance (vCPU and memory, or a small shared-core tier), its storage, backup storage and network. High availability and replicas cost extra (an HA instance is billed for the standby as well). | No new service. A 1 GiB Persistent Disk plus a share of the nodes that already run the cluster. |
| **Running cost** | Pay for the instance even when it is idle (it can be stopped by hand). Easy to predict, but always on top of the cluster. | Cheap in money while it fits on the existing nodes, but it takes node CPU and memory (with two `e2-small` nodes that matters) and, above all, **people's time** for everything in the maintenance row. DIY is not automatically cheaper once the operating work and the GKE nodes it needs are counted. |
| **Maintenance** | Google patches the operating system and PostgreSQL minor versions in a maintenance window you choose (a short restart). Major version upgrades are started by you, but are a supported in-place operation. Encryption at rest, TLS, IAM database login and audit logs are built in. Metrics, logs and Query Insights are in Cloud Monitoring without setup. | Everything is ours: choosing image versions (`postgres:17` floats to the newest 17.x on the next image pull), testing them, planning a major upgrade (`pg_upgrade` or dump and restore, because PostgreSQL data directories are not compatible across major versions), PostgreSQL configuration and tuning, password rotation, network policies, and monitoring (for example `postgres_exporter` and Prometheus). |
| **Backups** | Automated daily backups with a configurable retention, on-demand backups, and optional point-in-time recovery (PITR) from write-ahead logs. Switched on with a setting, stored by Google outside the instance. | None by default. A PVC keeps the data when the pod restarts or moves, but **persistence is not a backup** (see below). Backups must be built: `pg_dump` CronJob, WAL archiving, or disk snapshots. |
| **Restore** | From the console or one `gcloud` command: restore a backup to an instance, or clone a new instance to a point in time. Still needs a plan: restoring overwrites the target instance, and it has to be checked what happens to the backups when the instance itself is deleted. | Manual and needs practice: create a new volume from a snapshot or an empty database, run `psql` / `pg_restore`, or replay WAL with the backup tool, then point the app at it. |
| **Availability** | Optional regional HA: a standby in another zone with automatic failover. Read replicas and cross-region replicas with a few settings. | One pod on one zonal disk. If its node fails, Kubernetes starts the pod on another node in the same zone after a few minutes; a zone outage stops the database. Replication and failover need an operator (for example CloudNativePG) and the knowledge to run it. |
| **Scaling** | Change the machine type (restart), automatic storage increase, read replicas. | Bounded by the nodes; storage can be expanded through the PVC. Bigger or more nodes cost money too. |
| **Control** | Limited: no real superuser, only supported extensions and configuration flags, versions as Google offers them. | Full control of the version, configuration, extensions and the data files. |
| **Lock-in and portability** | The data is standard PostgreSQL (`pg_dump` works), but the proxy, IAM login, backups, HA and monitoring are Google Cloud specific. Moving away means rebuilding those. | Portable: the same manifests run in k3d, GKE or any Kubernetes cluster. Disk snapshots are still provider specific. |

### Pros and cons in short

**Cloud SQL (DBaaS)**

- Pros: little setup and little operating work; backups, PITR, patches, encryption and monitoring are ready to use; HA and replicas are settings, not projects; Google is responsible for the database server.
- Cons: a separate monthly cost that grows with HA, replicas and backups; less control over PostgreSQL; extra connection setup from Kubernetes (proxy or private networking); tied to Google Cloud; the database lives outside the cluster, so it is not created or deleted together with the rest of the environment.

**StatefulSet + PVC (DIY)**

- Pros: no extra service to pay for; already working; one set of manifests for every environment (k3d, GKE, every branch namespace of exercise 3.7); full control; no vendor lock-in for the database itself.
- Cons: we are the database administrators: upgrades, security, monitoring and tuning are our job; no backups until we build them; restores are manual; one replica in one zone; it uses the limited node capacity.

### Persistence is not backup

The PersistentVolumeClaim protects the data from pod restarts and rescheduling: the todos survived deleting the pods in exercise 3.5. It does not protect from:

- deleting the PVC or its namespace: the StorageClass `standard-rwo` has `reclaimPolicy: Delete`, so the Google Cloud disk is deleted too. Exercise 3.8 does exactly this, on purpose, for branch namespaces;
- a wrong `DELETE` or `DROP TABLE`, a broken migration or an application bug, which is written to the disk at once;
- losing the zone or the cluster.

A backup must be a separate copy, kept outside the thing it protects.

### Backup methods

| Method | Cloud SQL | DIY | Ease of use |
| --- | --- | --- | --- |
| Daily full backups | Automated, a setting | `pg_dump` in a Kubernetes CronJob, uploading to a Cloud Storage bucket (with a service account, retention and maybe encryption to set up) | Cloud SQL: easiest. DIY: simple to write, but monitoring that it really runs is our job |
| On-demand backup | One command or button | Start the CronJob by hand (`kubectl create job --from=cronjob/...`) | Both easy |
| Point-in-time recovery | A setting, uses write-ahead logs | WAL archiving with pgBackRest, WAL-G or an operator such as CloudNativePG, to Cloud Storage | Cloud SQL: easy. DIY: the hardest part to build and to run correctly |
| Disk snapshots | Not needed (the backups are managed) | Kubernetes `VolumeSnapshot` with the GKE Persistent Disk CSI driver, or scheduled Persistent Disk snapshots in Google Cloud | Easy to take, but a snapshot of a running database is only crash-consistent; restoring means a new PVC from the snapshot |

With both options, **a backup is only as good as the last restore test**. A backup that was never restored may be empty, incomplete or unreadable. Restoring into a separate instance or namespace from time to time, and checking the data, is part of the backup work. Cloud SQL makes this cheap (clone or restore to a new instance). In DIY it is manual work that has to be written down and practised.

### Conclusion

**Cloud SQL makes sense** when the data is valuable and losing it or a long outage is not acceptable, when there is no time or knowledge to be a database administrator, and when HA, point-in-time recovery, encryption and audit logs are needed. The higher bill buys back a lot of operating work and risk.

**DIY with a PVC makes sense** when cost must stay low, when the same setup has to run everywhere (local k3d, GKE, every branch environment), when full control over PostgreSQL is needed, or when the team already knows how to run databases on Kubernetes (often with an operator).

**For this course project, DIY with a PVC is a reasonable choice.** It already works and survives pod restarts, it costs only a small disk on nodes that run anyway, the same manifests work in k3d and GKE, and each branch environment gets its own throwaway database without creating and paying for one Cloud SQL instance per branch. The data is test data, so losing it is not a disaster. If the todos became important, the first step would be a `pg_dump` CronJob to Cloud Storage and a tested restore; if availability or point-in-time recovery started to matter, moving the `main` environment to Cloud SQL would be the simpler path than building replication ourselves.

## Daily database backup to Cloud Storage (exercise 3.10)

The CronJob `todo-backup` ([manifests/todo-backup-cronjob.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/manifests/todo-backup-cronjob.yaml)) backs up the todo database once every 24 hours, at 02:00 UTC (`schedule: "0 2 * * *"`, `timeZone: Etc/UTC`), to the Cloud Storage bucket `gs://PROJECT_ID-todo-backups`. It runs as the Kubernetes ServiceAccount `todo-backup` ([manifests/todo-backup-serviceaccount.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/manifests/todo-backup-serviceaccount.yaml)). Both are part of the Kustomization, so the deployment workflow creates them. The hourly CronJob `todo-cronjob` is not changed.

Each run is one pod with two steps:

1. **Init container `pg-dump`** (`postgres:17`, the same major version as the server). It reads the database name, user and password from the existing Secret `todo-postgres-secret` as environment variables (never printed) and runs `pg_dump --format=custom` into a shared `emptyDir`. It writes `todos.dump.partial` first and renames it to `todos.dump` only when `pg_dump` succeeded, then checks the file with `pg_restore --list`.
2. **Container `upload`** (`curlimages/curl`). It starts only if the first step succeeded. It asks the GKE metadata server for the project ID and for a short-lived access token of the pod's Kubernetes ServiceAccount (Workload Identity Federation for GKE; the metadata server is also where Application Default Credentials come from in GKE). Then it uploads the file with the Cloud Storage JSON API to `NAMESPACE/todos-YYYYMMDDTHHMMSSZ.dump`, with `ifGenerationMatch=0`, so an existing object is never overwritten. Anything but HTTP 200 fails the container.

`postgres:17` has `pg_dump` but no Google Cloud tools, and the Google Cloud CLI images have an older `pg_dump`; two containers with a shared directory avoid building a custom image. A failed dump or upload fails the pod, and the Job tries again at most twice (`backoffLimit: 2`), each time in a new pod with an empty directory, so a half-written file is never uploaded. `concurrencyPolicy: Forbid` and `activeDeadlineSeconds: 900` keep two runs from overlapping. The last 3 successful and 3 failed Jobs are kept for their logs.

No key and no Google service account are used: Cloud Storage IAM gives `roles/storage.objectCreator` on this bucket only to the Kubernetes ServiceAccount `project/todo-backup`. That role can create objects but not read, overwrite or delete them, so the backup job cannot damage older backups.

The bucket name is built from the project ID the metadata server reports, so the project ID is not in the repository. Another bucket can be set with the environment variable `BACKUP_BUCKET` of the `upload` container.

**Branch environments.** The same Kustomization is deployed to every branch namespace (exercise 3.7). There the deployment workflow adds a patch that suspends `todo-backup` (`suspend: true`), so branch databases are not backed up. Even if a branch job were started, its ServiceAccount (`BRANCH/todo-backup`) has no role on the bucket, and its objects would be under its own `BRANCH/` prefix, never next to or over the backups of `main` under `project/`.

### 1. Google Cloud setup (once, by the project owner)

Workload Identity Federation for GKE on the cluster and the GKE metadata server on the node pool. The node pool update recreates the nodes one by one, so the project is unavailable for a few minutes; its disks and data are kept.

```bash
PROJECT_ID=$(gcloud config get-value project)
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')

gcloud container clusters update dwk-cluster --zone=europe-north1-b \
  --workload-pool="$PROJECT_ID.svc.id.goog"
gcloud container node-pools update default-pool --cluster=dwk-cluster --zone=europe-north1-b \
  --workload-metadata=GKE_METADATA
```

The bucket, private, in the same region as the cluster:

```bash
gcloud storage buckets create "gs://$PROJECT_ID-todo-backups" \
  --location=europe-north1 --uniform-bucket-level-access --public-access-prevention
```

Let only the Kubernetes ServiceAccount `todo-backup` in the namespace `project` create objects in it:

```bash
gcloud storage buckets add-iam-policy-binding "gs://$PROJECT_ID-todo-backups" \
  --role=roles/storage.objectCreator \
  --member="principal://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$PROJECT_ID.svc.id.goog/subject/ns/project/sa/todo-backup"
```

Optional, to keep the storage cost low: delete backups older than 30 days automatically.

```bash
printf '{"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}' > lifecycle.json
gcloud storage buckets update "gs://$PROJECT_ID-todo-backups" --lifecycle-file=lifecycle.json
rm lifecycle.json
```

### 2. Deploy

Push to `main`. The deployment workflow applies the Kustomization, which now also contains the ServiceAccount and the CronJob. Check:

```bash
kubectl --context "$GKE_CTX" get serviceaccount todo-backup -n project
kubectl --context "$GKE_CTX" get cronjob -n project
```

`todo-backup` has the schedule `0 2 * * *`, the time zone `Etc/UTC` and `SUSPEND False`; `todo-cronjob` is unchanged.

### 3. Test without waiting a day

Start one run from the CronJob by hand and read the logs of both steps:

```bash
kubectl --context "$GKE_CTX" create job todo-backup-manual-1 --from=cronjob/todo-backup -n project
kubectl --context "$GKE_CTX" wait --for=condition=complete job/todo-backup-manual-1 -n project --timeout=300s
kubectl --context "$GKE_CTX" logs job/todo-backup-manual-1 -n project -c pg-dump
kubectl --context "$GKE_CTX" logs job/todo-backup-manual-1 -n project -c upload
```

The logs end with `pg_dump OK: N bytes` and `Uploaded gs://PROJECT_ID-todo-backups/project/todos-...dump (N bytes)`. If the `wait` times out, `kubectl describe job todo-backup-manual-1 -n project` and the logs show which step failed (for example HTTP 403 if the IAM binding is missing).

Check the bucket (also visible in the Google Cloud console under **Cloud Storage → Buckets**, where a backup can be downloaded):

```bash
gcloud storage ls -l "gs://$PROJECT_ID-todo-backups/project/"
```

Delete the manual Job when done (the backup in the bucket stays):

```bash
kubectl --context "$GKE_CTX" delete job todo-backup-manual-1 -n project
```

### 4. Restore test

A backup is only useful if it can be restored. Restore it into a separate test database next to the real one, and compare:

```bash
BACKUP=$(gcloud storage ls "gs://$PROJECT_ID-todo-backups/project/" | sort | tail -1)
gcloud storage cp "$BACKUP" todos.dump

kubectl --context "$GKE_CTX" exec -i -n project todo-postgres-0 -c postgres -- \
  sh -c 'cat > /tmp/todos.dump' < todos.dump
kubectl --context "$GKE_CTX" exec -n project todo-postgres-0 -c postgres -- sh -c '
  createdb -U "$POSTGRES_USER" todos_restore_test &&
  pg_restore -U "$POSTGRES_USER" -d todos_restore_test --no-owner /tmp/todos.dump &&
  psql -U "$POSTGRES_USER" -d todos_restore_test -c "SELECT count(*) FROM todos" &&
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM todos"'
```

Both counts are the same (unless a todo was added after the backup). Then remove the test database and the copies:

```bash
kubectl --context "$GKE_CTX" exec -n project todo-postgres-0 -c postgres -- sh -c '
  dropdb -U "$POSTGRES_USER" todos_restore_test && rm /tmp/todos.dump'
rm todos.dump
```

To really restore `main` from a backup (this replaces the current todos), use the same steps with `pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner /tmp/todos.dump`.

### When the cluster is deleted

The bucket and its backups are not part of the cluster and stay. A new cluster needs Workload Identity again (step 1, the first two commands) and gets the ServiceAccount and the CronJob from the deployment workflow. The IAM binding names the namespace and the ServiceAccount, not the cluster, so it keeps working. To delete the backups at the end of the course: `gcloud storage rm --recursive "gs://$PROJECT_ID-todo-backups"`.

## Resource requests and limits (exercise 3.11)

Every container of the project now has CPU and memory `requests` and `limits`. They are in the manifests in [manifests](https://github.com/inga-divra/dwk-project-config/tree/main/project/manifests), so they are the same in `project` and in every branch namespace. The k3d manifests of the earlier exercises are not changed.

- **Request:** what the scheduler reserves for the container on a node. A pod is only started on a node that still has this much unreserved.
- **Limit:** the most the container may use. Above the CPU limit it is slowed down (throttled); above the memory limit it is killed (`OOMKilled`) and restarted.

### Measured usage

`kubectl top pods -n project --containers` before the change (idle, a few todos):

| Container | CPU | Memory |
| --- | --- | --- |
| `the-project` | 1m | 18Mi |
| `todo-backend` | 1m | 13Mi |
| `postgres` | 12m | 40Mi |

`kubectl top nodes` and `kubectl describe nodes` (two `e2-small` nodes, about 940m CPU and 1360Mi memory allocatable each). The requests here are almost all GKE system pods, because the project had no requests yet:

| Node | Used CPU / memory | Requested CPU | Requested memory | Memory still free for requests |
| --- | --- | --- | --- | --- |
| 1 | 14% / 83% | 702m (74%) | 92% | about 110Mi |
| 2 | 12% / 79% | 568m (60%) | 84% | about 215Mi |

CPU is not a problem. Memory is: requests can only use the roughly 325Mi left, and no more than about 110Mi or 215Mi on one node.

### Chosen values

| Workload | Container | Request CPU / memory | Limit CPU / memory |
| --- | --- | --- | --- |
| Deployment `the-project` | `the-project` | 10m / 32Mi | 250m / 128Mi |
| Deployment `todo-backend` | `todo-backend` | 10m / 32Mi | 250m / 128Mi |
| StatefulSet `todo-postgres` | `postgres` | 25m / 64Mi | 500m / 256Mi |
| CronJob `todo-cronjob` (hourly) | `todo-cronjob` | 10m / 32Mi | 200m / 128Mi |
| CronJob `todo-backup` (daily) | `pg-dump` (init) | 10m / 32Mi | 500m / 128Mi |
| CronJob `todo-backup` (daily) | `upload` | 10m / 16Mi | 200m / 64Mi |

Why these values:

- **Requests a little above the idle use**, rounded up: the Node.js apps use 13–18Mi and get 32Mi, PostgreSQL uses 40Mi and gets 64Mi. Higher requests would not fit on the nodes. The three always running pods together request **45m CPU and 128Mi memory**.
- **Memory limits 3–8 times the idle use**, for peaks: Node.js grows while handling requests and garbage collects late, and PostgreSQL uses `shared_buffers` (128MB by default) plus memory for each connection, for example the backup's `pg_dump`. A memory limit that is too tight would kill the database, which is worse than a slow one, so PostgreSQL gets the largest limit (256Mi).
- **CPU limits generous** (200m–500m): CPU is plentiful, and a throttled Node.js or PostgreSQL only gets slow (startup, `pg_dump`), never killed. The limits only stop one container from taking a whole node.
- **CronJob pods** run for seconds and get small requests. The init container `pg-dump` and the container `upload` run one after the other, so the backup pod reserves the larger of the two, 32Mi.

### Scheduling, honestly

The measurements say the pods should fit, but they do not guarantee it:

- The values must fit on **one** node per pod. With about 110Mi and 215Mi free, PostgreSQL (64Mi) fits on either node.
- **Updates need extra room for a moment.** `todo-backend` uses `RollingUpdate`, so its new pod (32Mi) starts before the old one stops. `the-project` (`Recreate`) and `todo-postgres` (StatefulSet, one replica) stop the old pod first, so their data disks are never used by two pods.
- **CronJobs overlap at 02:00 UTC**: `todo-cronjob` runs every hour at minute 0 and `todo-backup` at 02:00, together 64Mi for some seconds.
- **A branch environment** (exercise 3.7) requests another 128Mi. Main, its jobs and one branch come close to the free memory, so a second branch, or GKE system pods growing, may leave pods `Pending`. Then delete the branch, or give the cluster more room (cluster autoscaling or larger nodes).
- If memory runs out, Kubernetes evicts pods without requests first. The project pods now have requests, so they are safer than before.

The deployment workflow now also waits for `kubectl rollout status statefulset/todo-postgres`, so a pod stuck in `Pending` makes the run fail instead of passing silently.

### Test after deployment

After the push to `main` and a green **Deploy the project to GKE** run:

```bash
kubectl --context "$GKE_CTX" get pods -n project -o wide
kubectl --context "$GKE_CTX" get pods -n project \
  -o custom-columns='POD:.metadata.name,QOS:.status.qosClass,STATUS:.status.phase'
kubectl --context "$GKE_CTX" describe nodes | grep -A 8 "Allocated resources"
kubectl --context "$GKE_CTX" top pods -n project --containers
kubectl --context "$GKE_CTX" get pvc -n project
```

- All pods are `Running`, none `Pending`, with QoS class `Burstable` (they have requests and limits) instead of `BestEffort`.
- The node requests are higher by the project's requests, and below 100%.
- The PersistentVolumeClaims have the same `VOLUME` names as before.
- `http://PROJECT_IP/` shows the same todos, and a new todo can be added.

Both CronJobs, started by hand:

```bash
kubectl --context "$GKE_CTX" create job todo-cronjob-test-311 --from=cronjob/todo-cronjob -n project
kubectl --context "$GKE_CTX" create job todo-backup-test-311 --from=cronjob/todo-backup -n project
kubectl --context "$GKE_CTX" wait --for=condition=complete job/todo-cronjob-test-311 job/todo-backup-test-311 -n project --timeout=300s
kubectl --context "$GKE_CTX" logs job/todo-backup-test-311 -n project -c pg-dump
kubectl --context "$GKE_CTX" logs job/todo-backup-test-311 -n project -c upload
gcloud storage ls -l "gs://$PROJECT_ID-todo-backups/project/"
kubectl --context "$GKE_CTX" delete job todo-cronjob-test-311 todo-backup-test-311 -n project
```

Both Jobs complete, a new "Read https://en.wikipedia.org/..." todo appears, and a new backup is in the bucket. A container that was killed for memory shows `OOMKilled` in `kubectl describe pod`; then raise its memory limit.

### Rollback

The resource values are only in the manifests, so a normal revert is enough: in GitHub Desktop, **History → the commit of exercise 3.11 → Revert changes in commit**, then push to `main`. The workflow deploys the old manifests again. The PersistentVolumeClaims, the Secret and the backups are not touched by this.

To get the database or the frontend back at once, before the revert has run:

```bash
kubectl --context "$GKE_CTX" rollout undo statefulset/todo-postgres -n project
kubectl --context "$GKE_CTX" rollout undo deployment/the-project -n project
kubectl --context "$GKE_CTX" rollout undo deployment/todo-backend -n project
```

## Exercise 3.12 — GKE application logs

GKE sends the logs of the cluster to Cloud Logging. Logging of workloads is enabled for `dwk-cluster` (the default for new clusters), so everything the containers write to stdout and stderr is collected without any agent of our own. The setting can be checked with the command below; the list of components must contain `WORKLOADS`:

```bash
gcloud container clusters describe dwk-cluster --zone=europe-north1-b \
  --format="yaml(loggingConfig)"
```

`todo-backend` writes one JSON object per line. Cloud Logging turns such a line into the structured field `jsonPayload`, so the log entries can be searched by their fields. When a todo is created, the backend logs the event `TODO_CREATED` with the id, the text and the HTTP status.

To find these logs: **Google Cloud Console → Logging → Logs Explorer**, and run this query:

```text
resource.type="k8s_container"
resource.labels.cluster_name="dwk-cluster"
resource.labels.namespace_name="project"
resource.labels.container_name="todo-backend"
jsonPayload.event="TODO_CREATED"
```

Without the last line it shows all logs of `todo-backend`; with `container_name="the-project"` it shows the frontend. The logs of the cluster can also be opened from **Kubernetes Engine → Workloads → todo-backend → Logs**.

The todo `Exercise 3.12 logs in GKE` was created at `http://PROJECT_IP/`, and its log entry appeared in Logs Explorer within seconds: event `TODO_CREATED`, outcome `created`, status `201` and the text of the todo, from the container `todo-backend` in the namespace `project` of `dwk-cluster`.

![Logs Explorer: the TODO_CREATED log entry of todo-backend in GKE](images/exercise-3.12-logs.png)

## Health checks and the break button (exercise 4.2)

The frontend and the backend now have their own health endpoints, and both Deployments have a `readinessProbe` and a `livenessProbe`. The two kinds of probes check different things on purpose:

- **Readiness** asks "can this pod serve todos right now?" It checks the database. A pod that is not Ready is only taken out of its Service; it is **not** restarted, and it comes back by itself.
- **Liveness** asks "does this process still work?" It never checks the database. If it fails, the kubelet restarts the container. A database outage therefore never causes a restart loop: restarting the apps cannot repair PostgreSQL.

| Deployment | Probe | Path | Checks | Period, failures |
| --- | --- | --- | --- | --- |
| `todo-backend` | readiness | `/readyz` | PostgreSQL answers `SELECT 1` (2 s timeout) | 5 s, 2 |
| `todo-backend` | liveness | `/healthz` | the process answers | 10 s, 3 |
| `the-project` | readiness | `/readyz` | not broken, and `todo-backend` `/readyz` is `200` | 5 s, 2 |
| `the-project` | liveness | `/healthz` | the process answers and is not broken | 10 s, 2 |
| `todo-postgres` | readiness | `pg_isready` | PostgreSQL accepts connections (not changed) | 5 s, 3 |

Readiness is a chain, the same idea as in exercise 4.1: when PostgreSQL does not answer, `todo-backend` is not Ready, so its Service has no endpoints, so `the-project` is not Ready either. When the database is back, both become Ready again without a restart. Liveness is not a chain: each app checks only itself.

The probes are in [manifests/todo-backend-deployment.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/manifests/todo-backend-deployment.yaml) and [manifests/the-project-deployment.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/manifests/the-project-deployment.yaml). PostgreSQL, the CronJobs, the backup, the resources, the Services and both PersistentVolumeClaims are not changed. Successful probe requests are not logged by `todo-backend`, so the logs of exercise 3.12 do not fill up with them.

### The break button

The page has a red **break the app** button when `BREAK_ENABLED` is `"true"` (where it is on, see [Where the button is on](#where-the-button-is-on)). How it works, in detail in [../the_project/README.md](../the_project/README.md#health-checks-and-the-break-button-exercise-42):

1. The button sends `POST /break`. The frontend process marks itself `broken` in memory. From now on it answers every request with `500` and the **System Failure** page.
2. `/readyz` answers `503`: after 5–10 seconds the pod is taken out of `the-project-svc`.
3. `/healthz` answers `500`: after 2 failed checks, 10–20 seconds, the kubelet restarts the container (`Liveness probe failed ... statuscode: 500`, then `Container the-project failed liveness probe, will be restarted`).
4. The new process is not broken. When its `/readyz` answers `200`, the pod gets traffic again. The pod, its Persistent Disk and `RESTARTS` + 1 show that it was a restart of the container, not a new pod.
5. The System Failure page in the browser asks `/readyz` every 3 seconds and shows the todos again by itself.

Nothing is deleted: the todos, PostgreSQL, the PersistentVolumeClaims and the backups are not touched. The frontend now also stops at once on `SIGTERM` (node is process 1 in the container), so the restart does not wait 30 seconds.

### Where the button is on

The button has **no authentication**: whoever can open the page can press it, or send `POST /break` with curl. The cooldown below only limits how often; it is not an authorization. A password inside the page or its JavaScript would not help either, because every visitor can read it. So the button is not protected by a secret, it is switched **off where it must not be used**:

| Environment | `BREAK_ENABLED` | Why |
| --- | --- | --- |
| `main`, namespace `project` (the public Todo app), on every push | `"false"`: no button, `POST /break` answers `404` | the value in [manifests/the-project-configmap.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/manifests/the-project-configmap.yaml) |
| a branch environment (exercise 3.7), namespace = branch name | `"true"` | the workflow adds `BREAK_ENABLED=true` to the env of the `the-project` Deployment |
| `main`, run by hand with **enable_break** ticked (exercises 4.2–4.7 only, removed in [4.8](#gitops-with-argo-cd-exercise-48)) | `"true"` until the next push or run without the box | for a controlled demonstration only |

How the workflow does it, in [../.github/workflows/project.yaml](../.github/workflows/project.yaml): the variable `BREAK_ENABLED` of the workflow is `true` for every branch except `main`, and for `main` only when the run was started by hand with the box `enable_break`. Then the Deploy step adds one more Kustomize patch, the same way as the suspend patch of the backup CronJob (exercise 3.10):

```bash
kustomize edit add patch --kind Deployment --name the-project \
  --patch '[{"op": "add", "path": "/spec/template/spec/containers/0/env/-", "value": {"name": "BREAK_ENABLED", "value": "true"}}]'
```

A variable in `env` wins over the same name from `envFrom` (the ConfigMap). The patch changes the pod template, so the pod is restarted with the button, and a later deployment without the patch removes it again the same way. The run summary shows `break button: true` or `false`.

A branch environment also has a public IP address, but everything in it is separate from `main`: its own namespace, pods, PostgreSQL, Secret and disks, with test data only. A break there cannot stop the public Todo app. The address is temporary: deleting the branch deletes the whole namespace (exercise 3.8).

The other limits stay:

- `POST /break` answers `429` until the container has run `BREAK_COOLDOWN_SECONDS` (`300`). Because a break restarts the container, the app can be broken at most once in about 5.5 minutes. This also means: **after a deployment, wait 5 minutes before testing the button.**
- It is a `POST` form, so link previews, crawlers and browser prefetching never trigger it.
- There is only one replica, so a break stops the whole app for a moment. With 2 replicas, the Service would send the traffic to the other pod; with one it shows the effect of the exercise.

**Controlled demonstration in `main`** (exercises 4.2–4.7; from exercise 4.8 this is gone, because Argo CD deploys `main` from git and would undo it): **Actions → Deploy the project to GKE → Run workflow**, branch `main`, tick **enable_break**, **Run workflow**. Afterwards run it again without the box (or push), and check that `curl -i -X POST http://PROJECT_IP/break` answers `404`.

### Deploy and test

A push of the changed files deploys automatically (workflow of exercise 3.6). The button is tested only in a branch environment (exercise 3.7), so the public app in `main` is never broken:

1. In GitHub Desktop create the branch `ex-4-2`, commit and **Publish branch**. Wait for a green **Deploy the project to GKE** run; its summary shows `http://BRANCH_IP/ (break button: true)`.
2. Test as below with `NS=ex-4-2`.
3. Merge `ex-4-2` into `main` and push `main`. The run summary shows `break button: false`. Check `main` with step 1 below and `NS=project`, and that the button is off:

   ```bash
   curl -s "http://$IP/" | grep -c "break the app"     # 0
   curl -i -X POST "http://$IP/break"                  # 404
   ```

4. Delete the branch `ex-4-2` on GitHub: the workflow of exercise 3.8 deletes its namespace.

```bash
GKE_CTX=gke_dwk-gke-518609_europe-north1-b_dwk-cluster
NS=ex-4-2        # project for the check of main in step 3
IP=$(kubectl --context "$GKE_CTX" get svc the-project-svc -n "$NS" -o jsonpath='{.status.loadBalancer.ingress[0].ip}')

# 1. Everything is Ready, the probes are there
kubectl --context "$GKE_CTX" get pods -n "$NS"
kubectl --context "$GKE_CTX" describe deployment the-project todo-backend -n "$NS" | grep -E "Liveness|Readiness"
curl -i "http://$IP/healthz"
curl -i "http://$IP/readyz"
```

All pods are `1/1` and both answers are `200`.

**2. Break the app (branch only).** Wait 5 minutes after the deployment (otherwise the button answers `429`). Watch the pods in one terminal:

```bash
kubectl --context "$GKE_CTX" get pods -n "$NS" -l app=the-project -w
```

Open `http://$IP/` in the browser and press **break the app**. Expected:

- The browser shows **System Failure**; `curl -i http://$IP/healthz` gives `500 broken` (or no answer once the pod is not Ready).
- The pod goes `1/1` → `0/1`, then `RESTARTS` becomes `1`, then `1/1` again, within about 30–40 seconds.
- The browser goes back to the todo list by itself; all todos are still there.

```bash
kubectl --context "$GKE_CTX" get events -n "$NS" --sort-by=.lastTimestamp | grep -iE "probe|restart|kill"
kubectl --context "$GKE_CTX" logs deployment/the-project -n "$NS" --previous | tail -5
```

The events show `Liveness probe failed: HTTP probe failed with statuscode: 500` and `Container the-project failed liveness probe, will be restarted`. The log of the previous container ends with `APP_BROKEN` and `SIGTERM received`.

**3. Database outage (optional, only in the branch namespace).** This stops the branch's own PostgreSQL. Its PersistentVolumeClaim stays, so no data is lost:

```bash
kubectl --context "$GKE_CTX" scale statefulset todo-postgres -n "$NS" --replicas=0
kubectl --context "$GKE_CTX" get pods -n "$NS" -w
```

After about 10–20 seconds `todo-backend` and `the-project` are `0/1`, with `RESTARTS` unchanged (only readiness fails). Then:

```bash
kubectl --context "$GKE_CTX" scale statefulset todo-postgres -n "$NS" --replicas=1
```

When PostgreSQL is `1/1`, both apps become `1/1` again by themselves, still without restarts, and the old todos are shown.

### Rollback

In GitHub Desktop: **History → the commit of exercise 4.2 → Revert changes in commit**, then push `main`. The workflow deploys the old images and manifests. Quick rollback before that:

```bash
kubectl --context "$GKE_CTX" rollout undo deployment/the-project -n project
kubectl --context "$GKE_CTX" rollout undo deployment/todo-backend -n project
```

The database, its Secret, the PersistentVolumeClaims and the backups are not affected by a rollback.

## The done field (exercise 4.5)

A todo can now be marked as done. Every todo has a `done` field (`false` for a new todo), and `PUT /todos/<id>` sets it:

- **todo-backend**: `PUT /todos/<id>` with `{"done": true}` saves the field in PostgreSQL and answers `200` with the todo. Repeating the request gives the same result. A wrong id or body gives `400`, an unknown id `404`. `GET /todos` and `POST /todos` also return `done`. Details in [../todo_backend/README.md](../todo_backend/README.md#the-done-field-exercise-45).
- **the-project**: a todo that is not done has a **Mark done** button; a done todo is crossed out and shows **Done**. The button sends `PUT /todos/<id>` to the frontend, which forwards it to todo-backend; after a `200` only that todo changes on the page. Details in [../the_project/README.md](../the_project/README.md#todos).
- **Database**: on start todo-backend adds the column to the existing table: `ALTER TABLE todos ADD COLUMN IF NOT EXISTS done BOOLEAN NOT NULL DEFAULT FALSE`, with a 5-second `lock_timeout`. Existing todos are kept and are not done.

Not changed: the manifests, the Kustomization, the workflow, PostgreSQL and its Secret, both PersistentVolumeClaims, the CronJobs and the backup, the resources and the health probes of exercise 4.2. The break button stays off in `main`.

### Migration risks

| Risk | Why it is safe |
| --- | --- |
| Existing todos are lost or changed | The migration only adds a column. `IF NOT EXISTS` makes it do nothing on later starts. |
| A long lock on the table | PostgreSQL 17 adds a column with a constant default without rewriting the table. `ALTER TABLE` waits for its lock at most 5 seconds (`lock_timeout`), so other queries are not stuck behind it; then todo-backend stays not Ready and tries again in 3 seconds. The daily backup (`pg_dump`, 02:00 UTC) is the only other long reader: do not deploy at that time. |
| Old and new pods at the same time | During the rolling update of todo-backend the old pod keeps working with the new column (it does not read it). For a moment a new frontend can talk to the old backend: the todos are shown without **Done**, and **Mark done** answers an error until the new backend is Ready. |
| Rollback | The old images work with the new column, so a rollback needs no database change. The column stays; it can be removed later by hand if really needed. |
| Backup and restore | `pg_dump` includes the new column. An older dump without it can still be restored: todo-backend adds the column again on start. |
| PUT from other websites | `PUT` is not a "simple" request, so a browser on another site must first ask with a CORS preflight, and the app allows none. |

### Deploy and test

The change is tested first in a branch environment (exercise 3.7). To test the migration on a table **with old data**, the branch is first deployed with the old code, then with the new one:

1. In GitHub Desktop create the branch `ex-4-5` from `main` (bring the changes along, do not commit yet) and **Publish branch**. The branch has no new commit yet, so it runs the old code. If no **Deploy the project to GKE** run starts by itself, start it by hand: **Actions → Deploy the project to GKE → Run workflow**, branch `ex-4-5`. Its summary shows `http://BRANCH_IP/`.
2. Open `http://BRANCH_IP/` and add two todos, for example `old todo 1` and `old todo 2`.
3. Commit the exercise 4.5 changes to `ex-4-5` and push. The workflow deploys the new images into the same namespace with the same database.
4. Test with `NS=ex-4-5` as below.
5. Merge `ex-4-5` into `main` and push `main` (not at 02:00 UTC). Check `main` with `NS=project`: the old todos are there, not done, and **Mark done** works. Then delete the branch `ex-4-5` on GitHub; the workflow of exercise 3.8 deletes its namespace.

```bash
GKE_CTX=gke_dwk-gke-518609_europe-north1-b_dwk-cluster
NS=ex-4-5        # project for the check of main
IP=$(kubectl --context "$GKE_CTX" get svc the-project-svc -n "$NS" -o jsonpath='{.status.loadBalancer.ingress[0].ip}')

# 1. Everything is Ready, the migration ran
kubectl --context "$GKE_CTX" get pods,pvc -n "$NS"
kubectl --context "$GKE_CTX" logs deployment/todo-backend -n "$NS" | grep -E "DB_CONNECTED|DB_UNAVAILABLE"
kubectl --context "$GKE_CTX" exec -n "$NS" todo-postgres-0 -- sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\d todos" -c "SELECT id, text, done FROM todos ORDER BY id;"'
curl -i "http://$IP/healthz"
curl -i "http://$IP/readyz"
```

`\d todos` shows `done | boolean | not null | false`, and the old todos have `done = f`.

```bash
# 2. Mark a todo as done through the frontend, twice (the same answer), and the errors
ID=$(kubectl --context "$GKE_CTX" exec -n "$NS" todo-postgres-0 -- sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT min(id) FROM todos WHERE NOT done;"')
curl -i -X PUT -H 'Content-Type: application/json' -d '{"done": true}' "http://$IP/todos/$ID"     # 200, "done":true
curl -i -X PUT -H 'Content-Type: application/json' -d '{"done": true}' "http://$IP/todos/$ID"     # 200 again
curl -i -X PUT -H 'Content-Type: application/json' -d '{"done": true}' "http://$IP/todos/999999"  # 404
curl -i -X PUT -H 'Content-Type: application/json' -d '{"done": true}' "http://$IP/todos/abc"     # 400

# 3. The log of todo-backend
kubectl --context "$GKE_CTX" logs deployment/todo-backend -n "$NS" | grep -E "TODO_UPDATE"
```

In the browser: a new todo has **Mark done**; after a click it is crossed out with **Done**, without a reload, and the other todos stay. After a reload it is still done.

In `main` also check that the break button is still off:

```bash
curl -s "http://$IP/" | grep -c "break the app"     # 0
curl -i -X POST "http://$IP/break"                  # 404
```

### Rollback

In GitHub Desktop: **History → the commit of exercise 4.5 → Revert changes in commit**, then push `main`. Quick rollback before that:

```bash
kubectl --context "$GKE_CTX" rollout undo deployment/the-project -n project
kubectl --context "$GKE_CTX" rollout undo deployment/todo-backend -n project
```

The old images work with the new column, so the database is not changed back. The `done` values stay in the table and are shown again after a new deployment of exercise 4.5.

## Broadcaster (exercise 4.6)

A new service, the [broadcaster](../broadcaster), sends a status message to an external service every time a todo is created or marked as done (or not done):

```text
the-project ──> todo-backend ──todos.<namespace>──> NATS (namespace nats) ──queue group──> 1 of 6 broadcasters ──POST──> BROADCASTER_URL
```

- **todo-backend** publishes one event to NATS after the change is saved in PostgreSQL. A repeated `PUT` that changes nothing sends no event. NATS is not needed for the todos: without it only the event is lost. Details in [../todo_backend/README.md](../todo_backend/README.md#todo-events-to-nats-exercise-46).
- **broadcaster** (Deployment, **6 replicas**) subscribes in the NATS **queue group** `broadcaster`, so NATS gives each event to only one replica, and sends `{"user": "bot", "message": "A todo was created: Buy milk"}` to `BROADCASTER_URL` (the "Generic" service of the exercise). No retries: a message can be lost, but is never sent twice. Details in [../broadcaster/README.md](../broadcaster/README.md).
- **NATS** (one server, Core NATS only, no JetStream, no PersistentVolumeClaim) runs once for the whole cluster in the namespace `nats`, installed by hand with Helm ([cluster-setup/nats-values.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/cluster-setup/nats-values.yaml)). The deployment workflow cannot install it: it may only edit `project` and the branch namespaces. The subject has the namespace in it (`todos.project`, `todos.ex-4-6`), so a branch and `main` never get each other's events.
- **`BROADCASTER_URL`** is the external service. It is a credential (a webhook URL contains a token), so it is only in the Secret `broadcaster-secret`, made by hand, never in git and never logged. Without the Secret the broadcaster runs and only logs `NOTIFICATION_SKIPPED`.
- **notification-receiver**, for tests only: a small receiver inside the cluster ([manifests-test](https://github.com/inga-divra/dwk-project-config/blob/main/project/manifests-test/notification-receiver.yaml)). The workflow adds it **only to branch environments**, never to `project`, and points the broadcaster of a new branch to it (`http://notification-receiver-svc/notify`), so a branch sends nothing out of the cluster until a test URL is put in by hand. It logs `DUPLICATE_NOTIFICATION` when the same event comes twice.

Changes in the workflow: it builds and pushes a fourth image (`broadcaster`), deploys it, waits for `rollout status deployment/broadcaster` (and the receiver in branches), and in a branch creates the receiver Secret if it is missing. Not changed: PostgreSQL and its Secret, both PersistentVolumeClaims, both CronJobs and the backup, the frontend, the health probes of exercise 4.2, and the break button (off in `main`).

### Resources

The cluster has two `e2-small` nodes, and memory for requests is short (see [exercise 3.11](#resource-requests-and-limits-exercise-311)), so every new container is small:

| Workload | Pods | Request CPU / memory (each) | Limit CPU / memory |
| --- | --- | --- | --- |
| NATS `nats-0` (namespace `nats`, whole cluster) | 1 | 10m / 16Mi | 200m / 64Mi (`GOMEMLIMIT` 48MiB) |
| Deployment `broadcaster` | 6 | 5m / 16Mi | 100m / 96Mi |
| Deployment `notification-receiver` (branches only) | 1 | 5m / 16Mi | 100m / 64Mi |

The chart's reloader sidecar, nats-box and the Prometheus exporter are turned off. `main` needs **112Mi** more memory requests (NATS 16Mi, broadcasters 96Mi). A branch environment now requests **240Mi** (the app 128Mi, broadcasters 96Mi, receiver 16Mi), almost twice as much as before. Check the free room **before** the branch is pushed (step 0); after the merge, delete the branch at once, so `main` and the branch do not both run 6 broadcasters.

### 0. Check the free room (read only)

```bash
GKE_CTX=gke_dwk-gke-518609_europe-north1-b_dwk-cluster
kubectl --context "$GKE_CTX" get namespaces
kubectl --context "$GKE_CTX" describe nodes | grep -A 8 "Allocated resources"
kubectl --context "$GKE_CTX" top nodes
```

For each node: memory still free for requests = allocatable (about 1360Mi) − requested. The branch test needs about **260Mi** in total (NATS + the branch environment), and the largest pod (PostgreSQL, 64Mi) must fit on one node. If there is not enough room, a pod stays `Pending` (`Insufficient memory`), and the workflow fails at `rollout status`; nothing else breaks. Then either delete other test namespaces or, only for the test and from the trial credit, add a third node and remove it afterwards (`gcloud container clusters resize dwk-cluster --zone=europe-north1-b --num-nodes=3`, later `--num-nodes=2`).

### 1. Install NATS (once, by hand)

```bash
helm repo add nats https://nats-io.github.io/k8s/helm/charts/
helm repo update
helm upgrade --install nats nats/nats --version 2.15.4 \
  --kube-context "$GKE_CTX" \
  --namespace nats --create-namespace -f project/cluster-setup/nats-values.yaml

kubectl --context "$GKE_CTX" get pods,svc,pvc -n nats
kubectl --context "$GKE_CTX" logs nats-0 -n nats | tail -5
```

`nats-0` is `1/1 Running` (one container, no reloader), the Service `nats` is a `ClusterIP` with port 4222, and there is **no** PersistentVolumeClaim. The log ends with `Server is ready`.

### 2. Test in the branch `ex-4-6`

1. In GitHub Desktop create the branch `ex-4-6` from `main` (bring the changes along), commit `Complete exercise 4.6` and **Publish branch**. The workflow creates the namespace `ex-4-6`, the receiver Secret and the environment; its summary shows `http://BRANCH_IP/`.
2. Test with the receiver (nothing leaves the cluster):

```bash
NS=ex-4-6
IP=$(kubectl --context "$GKE_CTX" get svc the-project-svc -n "$NS" -o jsonpath='{.status.loadBalancer.ingress[0].ip}')

# All Ready: 6 broadcasters, each in the queue group
kubectl --context "$GKE_CTX" get deploy,pods -n "$NS" -o wide
kubectl --context "$GKE_CTX" logs -l app=broadcaster -n "$NS" --prefix --tail=-1 | grep -c NATS_SUBSCRIBED   # 6
kubectl --context "$GKE_CTX" logs deploy/todo-backend -n "$NS" | grep NATS_CONNECTED

# 20 todos through the public frontend (invented texts)
for i in $(seq 1 20); do
  curl -s -o /dev/null --data-urlencode "todo=nats test $i" "http://$IP/todos"
done
sleep 3

# 20 received, 0 duplicates, the work shared by several replicas
kubectl --context "$GKE_CTX" logs deploy/notification-receiver -n "$NS" --tail=-1 | grep -c NOTIFICATION_RECEIVED    # 20
kubectl --context "$GKE_CTX" logs deploy/notification-receiver -n "$NS" --tail=-1 | grep -c DUPLICATE_NOTIFICATION   # 0
kubectl --context "$GKE_CTX" logs -l app=broadcaster -n "$NS" --prefix --tail=-1 \
  | grep NOTIFICATION_SENT | cut -d' ' -f1 | sort | uniq -c                                                         # 6 lines, total 20
```

`--tail=-1` matters: with `-l`, kubectl shows only the last 10 lines of each pod.

3. In the browser `http://BRANCH_IP/`: the old todos are there; **Mark done** on one todo gives exactly one more `NOTIFICATION_RECEIVED` with `A todo was marked as done: ...`. A second `PUT` on the same todo (`curl -X PUT -H 'Content-Type: application/json' -d '{"done": true}' "http://$IP/todos/<id>"`) answers `200` but gives no new notification.

4. Test with the external service, webhook.site. It is a public third-party service: whoever knows the URL can read what is sent to it. So use **only invented todos**, never put the URL into git, a screenshot or a chat, and delete it after the test:

   - Open `https://webhook.site` in a private browser window. It shows "Your unique URL", `https://webhook.site/<uuid>`.
   - Put it into the Secret of the branch without it being shown or kept in the shell history, and restart the broadcasters:

```bash
read -rs WEBHOOK_URL    # paste the URL, press Enter (nothing is shown)
kubectl --context "$GKE_CTX" create secret generic broadcaster-secret -n "$NS" \
  --from-literal=BROADCASTER_URL="$WEBHOOK_URL" --dry-run=client -o yaml \
  | kubectl --context "$GKE_CTX" apply -f -
unset WEBHOOK_URL
kubectl --context "$GKE_CTX" rollout restart deployment/broadcaster -n "$NS"
kubectl --context "$GKE_CTX" rollout status deployment/broadcaster -n "$NS"
kubectl --context "$GKE_CTX" logs -l app=broadcaster -n "$NS" --prefix --tail=-1 | grep NATS_SUBSCRIBED          # target "webhook.site", 6 lines

for i in 1 2 3; do curl -s -o /dev/null --data-urlencode "todo=webhook test $i" "http://$IP/todos"; done
```

   webhook.site shows exactly **3** `POST` requests, each with the body `{"user":"bot","message":"A todo was created: webhook test N"}` and a different `X-Event-Id` header. The broadcaster logs show 3 `NOTIFICATION_SENT` with `"host":"webhook.site"` and `"status":200`, and no part of the URL path.

5. Optional, an update without duplicates: run `kubectl rollout restart deployment/broadcaster -n "$NS"` and, while it runs, create 5 more todos. Each one arrives at most once.

### 3. Main

1. Before the merge, put the external URL into the Secret of `project` the same way (step 2.4 with `NS=project`; no restart is needed, the broadcasters do not exist yet). Without it, `main` runs and only logs `NOTIFICATION_SKIPPED`.
2. Merge the pull request `ex-4-6` into `main` (not at 02:00 UTC), and **at once delete the branch** on GitHub; the workflow of exercise 3.8 deletes the namespace `ex-4-6` and its receiver, so the 6 broadcasters of `main` have room.
3. Check `main`:

```bash
NS=project
IP=$(kubectl --context "$GKE_CTX" get svc the-project-svc -n "$NS" -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
kubectl --context "$GKE_CTX" get deploy,pods,pvc -n "$NS"                 # broadcaster 6/6, the same PVCs
kubectl --context "$GKE_CTX" get deploy notification-receiver -n "$NS"     # NotFound: no test receiver in main
kubectl --context "$GKE_CTX" get namespace ex-4-6                          # NotFound after the branch is deleted
curl -s "http://$IP/" | grep -c "break the app"                          # 0
curl -i -X POST "http://$IP/break"                                       # 404
curl -s -o /dev/null --data-urlencode "todo=4.6 main check" "http://$IP/todos"
kubectl --context "$GKE_CTX" logs -l app=broadcaster -n "$NS" --prefix --tail=-1 | grep NOTIFICATION_SENT
kubectl --context "$GKE_CTX" describe nodes | grep -A 8 "Allocated resources"
kubectl --context "$GKE_CTX" top pods -n "$NS"
```

The old todos are on the page, **Mark done** works, and webhook.site gets exactly one request for `4.6 main check`. The hourly `todo-cronjob` also creates a todo, so webhook.site gets one notification per hour as well.

### Cleanup

- **After the test** (or when the free webhook.site URL expires), stop sending todos to a third party: delete the URL on webhook.site, and either put another service into `broadcaster-secret` or delete the Secret, then `kubectl rollout restart deployment/broadcaster -n project`. The broadcasters keep running and log `NOTIFICATION_SKIPPED`.
- **At the end of the course**, before the cluster is deleted: `helm uninstall nats -n nats --kube-context "$GKE_CTX"` and `kubectl --context "$GKE_CTX" delete namespace nats`. NATS has no disks, so nothing else stays. The `broadcaster` images in Artifact Registry are deleted with the repository `dwk-project`.

### Risks

| Risk | What happens / what is done |
| --- | --- |
| Not enough memory for the branch test | Pods `Pending`, the workflow fails at `rollout status`. Check first (step 0) |
| NATS is not installed before the push | The broadcasters stay not Ready and the workflow fails at `rollout status`; the todos still work |
| NATS has no authentication | Only a `ClusterIP` Service, no public address. Any pod in the cluster could publish; acceptable for the course cluster |
| NATS pod restarts | The clients reconnect by themselves; events in that moment can be lost, never doubled |
| The queue name or the subject is changed later | During the update old and new pods would be two groups and send twice. They are fixed in the manifest; change them only with all replicas stopped |
| The webhook URL leaks | It is only in the Secret, never logged (only the host). Delete it on webhook.site after the test |
| Todo texts go to a third party | Only invented todos while webhook.site is used; clean up afterwards (above) |

### Rollback

In GitHub Desktop: **History → the commit of exercise 4.6 → Revert changes in commit**, then push `main`. The Deployment `broadcaster` is not deleted by a revert (the workflow only applies); delete it by hand if needed: `kubectl --context "$GKE_CTX" delete deployment broadcaster -n project`. Quick rollback of the backend only: `kubectl --context "$GKE_CTX" rollout undo deployment/todo-backend -n project`. The database is not changed by exercise 4.6.

## GitOps with Argo CD (exercise 4.8)

> Exercise 4.9 replaced `gitops/project-main` and the Application `project-main` with production and staging, see [Production and staging (exercise 4.9)](#production-and-staging-exercise-49). This section describes the state of exercise 4.8; its files are in the tag [4.8](https://github.com/inga-divra/devops-with-kubernetes/tree/4.8).

From exercise 4.8 the branch `main` is deployed with GitOps: a commit to the repository updates the project in GKE, and only Argo CD changes the namespace `project`.

```text
push to main (the_project, todo_backend, todo_cronjob, broadcaster, project/…)
  └─> GitHub Actions (project.yaml): build 4 images → Artifact Registry, tag main-<SHA>
        → kustomize edit set image in gitops/project-main → commit to main (github-actions[bot], [skip ci])
Argo CD Core in GKE (namespace argocd) polls gitops/project-main on main (about every 3 minutes)
  └─> applies it to the namespace project
```

| Who | `main` → namespace `project` | Branches → their own namespace |
| --- | --- | --- |
| GitHub Actions | builds images and commits their tags; **no GKE credentials, no kubectl** | builds and deploys, as since exercise 3.7 |
| Argo CD | **the only one that applies** (`selfHeal`) | never touches them |

Files:

| File | Purpose |
| --- | --- |
| [gitops/project-main/kustomization.yaml](https://github.com/inga-divra/devops-with-kubernetes/blob/4.8/gitops/project-main/kustomization.yaml) | The overlay Argo CD deploys: the base `project/` plus the Artifact Registry images of `main`. The only file the workflow commits (four `newTag` lines). Outside `project/`, because kustomize does not allow a base to contain its own overlay |
| [argocd/application.yaml](https://github.com/inga-divra/devops-with-kubernetes/blob/4.8/project/argocd/application.yaml) | The Application `project-main`: `gitops/project-main` on `main` → namespace `project`, `selfHeal: true`, **`prune: false`**, retries, no finalizer |
| [cluster-setup/argocd](https://github.com/inga-divra/dwk-project-config/tree/main/project/cluster-setup/argocd) | Argo CD Core v3.6.7 with resource requests and limits, and the AppProject `default` ([appproject-default.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/cluster-setup/argocd/appproject-default.yaml)) |
| [../.github/workflows/project.yaml](../.github/workflows/project.yaml) | For `main`: build, push, commit the tags. For branches: unchanged |

The branch environments (exercises 3.7, 3.8, 4.2, 4.6) work as before, from the same base `project/`.

**The break button in `main`.** The workflow input `enable_break` (exercise 4.2) is removed: Argo CD would undo the button in `main` at once. `main` never has the button; branch environments always have it.

### Data safety

- **Secrets** (`todo-postgres-secret`, `broadcaster-secret`) are not in git, so Argo CD does not manage, change or delete them.
- **`prune: false`** for the whole Application: a manifest removed from git is never deleted from the cluster, only shown as `OutOfSync`. In addition, the PVC `the-project-claim` and the StatefulSet `todo-postgres` have `argocd.argoproj.io/sync-options: Prune=false,Delete=false`. The database claim comes from `volumeClaimTemplates`; Argo CD does not track it at all.
- **No finalizer**: deleting the Application leaves everything running.
- **The AppProject `default` allows little:** only this repository as the source, only the namespace `project` in this cluster as the destination, and no cluster-scoped resources (`clusterResourceWhitelist: []`). The project has none. A wrong path or a wrong namespace in the Application is refused, not applied. Argo CD Core does not create this project by itself (only the API server of the full install does), so it is in [cluster-setup/argocd/appproject-default.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/project/cluster-setup/argocd/appproject-default.yaml).
- **The same manifests as before.** `kubectl kustomize gitops/project-main` is identical to what the workflow applied for `main`, except for the two annotations above (metadata only, no pod restart). Argo CD applies with `kubectl apply` too, so it takes over the existing resources without recreating them.
- **Disks**: both PersistentVolumes were switched to `reclaimPolicy: Retain` by hand before the migration (the GKE default `Delete` would delete the disk with its claim). The daily backup to Cloud Storage keeps running (`todo-backup`, 02:00 UTC).

### No endless loop of commits

1. The commit of the tags is pushed with `GITHUB_TOKEN`; GitHub starts no workflow for it.
2. It changes only `gitops/project-main/kustomization.yaml`, and `gitops/` is not in the `paths` of the workflow (`project/argocd/**` and `project/cluster-setup/**` are excluded too).
3. Its message ends with `[skip ci]`.

The Log output workflow (exercise 4.7) also commits to `main`; both rebase onto the newest `main` before they push. After such a commit your local `main` is behind: **Fetch origin** and **Pull origin** in GitHub Desktop before the next change.

### Migration from push deployment to GitOps

Free memory is short (three `e2-small` nodes), so a branch environment (~240Mi) and Argo CD (~210Mi requested) never run at the same time.

```bash
GKE_CTX=gke_dwk-gke-518609_europe-north1-b_dwk-cluster
```

1. **Read only, before:** the images now running (`main-d4d930c…` from the deployment of exercise 4.6), the PersistentVolumes and the number of todos.

   ```bash
   kubectl --context "$GKE_CTX" get deploy -n project -o custom-columns='NAME:.metadata.name,IMAGE:.spec.template.spec.containers[0].image'
   kubectl --context "$GKE_CTX" get pv,pvc -n project
   kubectl --context "$GKE_CTX" exec -n project todo-postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT count(*), count(*) FILTER (WHERE done) FROM todos;"'
   ```

2. **The branch `ex-4-8`:** commit and **Publish branch**. Its environment is deployed the old way, which also checks that branch environments still work (pods `Running`, the break button there). Open a pull request.
3. **Merge into `main`** (not at 02:00 UTC) and **delete the branch at once** (its namespace is deleted). The run on `main` builds the images and commits `Update project images to … [skip ci]`; it does not deploy. Until step 5 the cluster keeps the old images.
4. **Install Argo CD Core:**

   ```bash
   kubectl --context "$GKE_CTX" apply -k project/cluster-setup/argocd --server-side --force-conflicts
   kubectl --context "$GKE_CTX" rollout status statefulset/argocd-application-controller -n argocd --timeout=300s
   kubectl --context "$GKE_CTX" rollout status deployment/argocd-repo-server -n argocd --timeout=300s
   kubectl --context "$GKE_CTX" get pods -n argocd -o wide
   kubectl --context "$GKE_CTX" top pods -n argocd
   kubectl --context "$GKE_CTX" describe nodes | grep -A 8 "Allocated resources"
   ```

   Three pods `Running` (controller, repo server, Redis); the applicationset controller has 0 replicas. The same command also creates the AppProject `default`:

   ```bash
   kubectl --context "$GKE_CTX" get appproject default -n argocd \
     -o jsonpath='{.spec.sourceRepos}{"  "}{.spec.destinations}{"  "}{.spec.clusterResourceWhitelist}{"\n"}'
   ```
5. **The Application:**

   ```bash
   kubectl --context "$GKE_CTX" apply -f project/argocd/application.yaml
   kubectl --context "$GKE_CTX" get application project-main -n argocd -w     # Synced, Healthy
   ```

   Argo CD takes over the resources and deploys the tags of step 3 (the pods are replaced once; `the-project` is `Recreate`, so the page is away for a few seconds). Then repeat the commands of step 1: the same PersistentVolumes, the same number of todos.

   **If it stays `Unknown / Unknown`:** look at the conditions. `InvalidSpecError: Application referencing project default which does not exist` means the AppProject is missing (this happened in the first migration, Argo CD Core had been installed before the file existed). Nothing is applied in that state. Create only the project; Argo CD notices it and syncs at once:

   ```bash
   kubectl --context "$GKE_CTX" get application project-main -n argocd \
     -o jsonpath='{range .status.conditions[*]}{.type}: {.message}{"\n"}{end}'
   kubectl --context "$GKE_CTX" apply -f project/cluster-setup/argocd/appproject-default.yaml
   ```

### Test: a commit deploys main

Change one visible line in `the_project` (for example a line "Deployed by Argo CD (exercise 4.8)" on the page), commit it to `main` and push. Do not use kubectl apply, Sync or Refresh. After the workflow run (about 3 minutes) and the Argo CD poll (up to about 5 more):

```bash
IP=$(kubectl --context "$GKE_CTX" get svc the-project-svc -n project -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
kubectl --context "$GKE_CTX" get application project-main -n argocd \
  -o jsonpath='{.status.sync.revision}{"  "}{.status.sync.status}{"  "}{.status.health.status}{"\n"}'
git ls-remote origin refs/heads/main                                    # the same commit
kubectl --context "$GKE_CTX" get deploy -n project -o custom-columns='NAME:.metadata.name,IMAGE:.spec.template.spec.containers[0].image'   # main-<SHA of your commit>
curl -s "http://$IP/" | grep "exercise 4.8"                             # the new line
curl -s -o /dev/null -w '%{http_code}\n' -X POST "http://$IP/break"     # 404
kubectl --context "$GKE_CTX" get pv,pvc,cronjob -n project               # unchanged
```

In the run on GitHub, the steps Deploy, Wait for the rollout and Get GKE credentials are skipped for `main`.

### Rollback

- **One change:** **Revert** its commit in GitHub Desktop and push; the workflow builds the old code and Argo CD deploys it.
- **Back to push deployment:** `kubectl --context "$GKE_CTX" delete application project-main -n argocd` (everything keeps running, no finalizer), then revert the commit of exercise 4.8; the workflow deploys `main` itself again.
- **Remove Argo CD:** `kubectl --context "$GKE_CTX" delete -k project/cluster-setup/argocd` (deletes the namespace `argocd` with it; the namespace `project` is not touched).
- The PersistentVolumes stay `Retain`, and the backups are in Cloud Storage.

## Production and staging (exercise 4.9)

The project has two environments in GKE, each in its own namespace, both deployed by Argo CD Core from `main`:

| | Production | Staging |
| --- | --- | --- |
| Namespace | `project` (the same as in exercises 3.5–4.8: its PostgreSQL, data, disks and public IP stay) | `staging` (new, test data only) |
| Updated by | **a Git tag** (any tag, for example a release `4.9`) | **every commit to `main`** that changes the project |
| What Argo CD deploys | [../gitops/production/manifests.yaml](https://github.com/inga-divra/dwk-project-config/blob/main/gitops/production/manifests.yaml): fully rendered manifests of the tagged commit | [../gitops/staging](https://github.com/inga-divra/dwk-project-config/tree/main/gitops/staging): the base `project/` of `main` plus staging patches |
| Application, AppProject | `todo-production`, `default` (only the namespace `project`) | `todo-staging`, `staging` (only the namespace `staging`) |
| Broadcaster | 6 replicas, sends to `BROADCASTER_URL` from the Secret `broadcaster-secret` (if it exists) | 1 replica, `BROADCASTER_MODE=log`: logs every message and **sends nothing**; `BROADCASTER_URL` is removed |
| Database backup | `todo-backup`, daily to Cloud Storage | **none** (CronJob and its ServiceAccount removed) |
| Frontend Service | `LoadBalancer`, public | `ClusterIP`, only through `kubectl port-forward` |
| Break button | off | off |
| Secrets | made by hand, outside Argo CD | made by hand, outside Argo CD (`todo-postgres-secret` only) |

Branch environments (exercises 3.7, 3.8) are unchanged: a push to another branch is still deployed by the workflow itself to a namespace with the branch name. The names `staging`, `production`, `project`, `argocd` and `nats` are refused as branch environments, and [project-delete.yaml](../.github/workflows/project-delete.yaml) never deletes them.

### How main and tags are told apart

[../.github/workflows/project.yaml](../.github/workflows/project.yaml) runs for pushes to branches (with the `paths` filter) and for **pushes of Git tags** (GitHub does not check `paths` for tags). From `github.ref_type` and `github.ref_name` it sets `ENVIRONMENT`:

| Push | ENVIRONMENT | What the run does |
| --- | --- | --- |
| a commit to `main` | `staging` | builds the 4 images `main-<SHA>`, writes their tags to `gitops/staging/kustomization.yaml` (only the four `newTag` lines change) and commits it to `main` |
| a Git tag `X` | `production` | checks out **the tagged commit**, builds the 4 images `X-<SHA>`, renders `gitops/production-template` with them (`kustomize build`, the base `project/` exactly as in the tag), switches to the newest `main` and commits the result as `gitops/production/manifests.yaml` |
| another branch | `branch` | deploys to the namespace of the branch, as in exercise 3.7 |

Runs for `main` and tags get no GKE credentials and never run kubectl; only Argo CD changes `staging` and `project`.

**Why production is a rendered snapshot:** an overlay with `resources: ../../project` on `main` would let every change of the base manifests in `main` reach production without a tag. `manifests.yaml` refers to nothing else in git, so production changes only when a tag run writes a new snapshot. Before it commits, the run checks that every object is in the namespace `project` and that there is no Secret. The template [../gitops/production-template](https://github.com/inga-divra/dwk-project-config/tree/main/gitops/production-template) is never read by Argo CD.

A tag older than exercise 4.9 (without `gitops/production-template`) fails the run with a clear error and changes nothing. Running the workflow by hand for a tag (**Run workflow**, choose the tag) deploys that tag again.

### No endless loop

1. The GitOps commits are pushed with `GITHUB_TOKEN`; GitHub starts no workflow for them.
2. They change only `gitops/`, which is not in the `paths` of the workflow (nor are `project/argocd/**` and `project/cluster-setup/**`).
3. A tag is pushed by a person, not by the workflow, so the tag runs cannot start each other either.

The messages are `Update staging images to <sha>` and `Deploy <tag> to production (<sha>)`, **without `[skip ci]`** (unlike exercise 4.8): a release tag is usually put on the newest commit of `main`, which is such a bot commit, and `[skip ci]` in it could stop the production run of the tag.

### Data safety and isolation

- Production keeps everything of exercise 4.8: the same namespace, PostgreSQL, PersistentVolumes (`Retain`), Secrets, backups and public IP. Its first snapshot is byte for byte the manifests Argo CD applied in exercise 4.8 (main at `844db33`, images `main-ff7a712`), so switching the Application replaces no pod.
- `todo-production`: `prune: false`, no finalizer; the PVC and the StatefulSet `todo-postgres` keep `Prune=false,Delete=false`.
- Two AppProjects: staging can never deploy into `project`, production never into `staging`; neither may create cluster-scoped objects.
- NATS is shared, but the subjects are per namespace (`todos.project`, `todos.staging`), so staging events never reach the production broadcaster and the other way round.
- The ServiceAccount `todo-backup` is not in staging; the bucket role is given only to `ns/project/sa/todo-backup` anyway.

### Memory

Requests of staging, always running: PostgreSQL 64Mi, todo-backend 32Mi, frontend 32Mi, broadcaster 16Mi = **144Mi** (plus `todo-cronjob` 32Mi for a few seconds every hour). Production stays at 224Mi. The three `e2-small` nodes are nearly full, so check before creating staging, and do not create branch environments (about 240Mi each) while staging runs:

```bash
kubectl --context "$GKE_CTX" describe nodes | grep -A 8 "Allocated resources"
kubectl --context "$GKE_CTX" top nodes
```

### One-time setup

```bash
GKE_CTX=gke_dwk-gke-518609_europe-north1-b_dwk-cluster
```

1. **Google Cloud: allow tags in the Workload Identity provider.** Since exercise 3.7 it accepts only branches (`refs/heads/`), so a tag run could not push its images. Add tags of this repository (pull request refs and other repositories stay rejected):

   ```bash
   gcloud iam workload-identity-pools providers update-oidc github-provider \
     --location=global --workload-identity-pool=github-pool \
     --attribute-condition="assertion.repository=='inga-divra/devops-with-kubernetes' && (assertion.ref.startsWith('refs/heads/') || assertion.ref.startsWith('refs/tags/'))"
   ```

2. **GitHub: environment `GKE_PROJECT`.** **Settings → Environments → GKE_PROJECT → Deployment branches and tags → Add deployment branch or tag rule**, **Ref type: Tag**, name pattern `*`, **Add rule**. Keep the branch rules.
3. **The namespace `staging` and its Secret** (outside Argo CD; the password is random and never printed; there is no `broadcaster-secret` in staging):

   ```bash
   kubectl --context "$GKE_CTX" create namespace staging
   kubectl --context "$GKE_CTX" label namespace staging environment=staging
   kubectl --context "$GKE_CTX" create secret generic todo-postgres-secret -n staging \
     --from-literal=POSTGRES_DB=todos --from-literal=POSTGRES_USER=todo \
     --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)"
   ```

4. **Switch production** from `project-main` to `todo-production`. Delete the old Application first; it has no finalizer, so nothing in `project` is deleted, and nothing manages it for the few minutes until step 6:

   ```bash
   kubectl --context "$GKE_CTX" delete application project-main -n argocd
   ```

5. **Merge** the branch `ex-4-9` into `main`. The run on `main` updates only `gitops/staging`.
6. **AppProjects and Applications:**

   ```bash
   kubectl --context "$GKE_CTX" apply -f project/cluster-setup/argocd/appproject-default.yaml
   kubectl --context "$GKE_CTX" apply -f project/cluster-setup/argocd/appproject-staging.yaml
   kubectl --context "$GKE_CTX" apply -f project/argocd/production.yaml
   kubectl --context "$GKE_CTX" get application todo-production -n argocd -w      # Synced, Healthy
   kubectl --context "$GKE_CTX" get pods -n project                               # the same pods, the same ages
   kubectl --context "$GKE_CTX" apply -f project/argocd/staging.yaml
   kubectl --context "$GKE_CTX" get application todo-staging -n argocd -w         # Synced, Healthy
   kubectl --context "$GKE_CTX" get pods,svc,pvc,cronjob -n staging
   ```

### Tests

**A commit to main deploys staging only.** Change something visible in `the_project`, commit to `main`, push. Without kubectl apply or a manual sync:

```bash
kubectl --context "$GKE_CTX" get deploy -n staging -o custom-columns='NAME:.metadata.name,IMAGE:.spec.template.spec.containers[0].image'   # main-<SHA>
kubectl --context "$GKE_CTX" get deploy -n project -o custom-columns='NAME:.metadata.name,IMAGE:.spec.template.spec.containers[0].image'   # unchanged
kubectl --context "$GKE_CTX" port-forward -n staging svc/the-project-svc 8080:80      # then http://localhost:8080/
```

**The staging broadcaster only logs.** Add a made-up todo on `http://localhost:8080/` and mark it done, then:

```bash
kubectl --context "$GKE_CTX" logs -n staging deployment/broadcaster | grep -E 'SUBSCRIBED|NOTIFICATION'
```

`NATS_SUBSCRIBED` shows `"mode":"log"`, every event is a `NOTIFICATION_LOGGED` line with the message, and there is no `NOTIFICATION_SENT`.

**No backup in staging:** `kubectl --context "$GKE_CTX" get cronjob -n staging` lists only `todo-cronjob`; `project` still has `todo-backup`.

**A Git tag deploys production.** Check the newest backup and count the todos first, then create a tag on `main` (a test tag such as `4.9-rc1`, or the release `4.9`). The run commits `Deploy <tag> to production`, which changes only `gitops/production/manifests.yaml`, and Argo CD deploys it:

```bash
git ls-remote origin refs/heads/main 'refs/tags/*'
kubectl --context "$GKE_CTX" get deploy -n project -o custom-columns='NAME:.metadata.name,IMAGE:.spec.template.spec.containers[0].image'   # <tag>-<SHA>
kubectl --context "$GKE_CTX" get pv,pvc,cronjob -n project                       # unchanged
kubectl --context "$GKE_CTX" exec -n project todo-postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT count(*) FROM todos;"'
curl -s -o /dev/null -w '%{http_code}\n' -X POST "http://$(kubectl --context "$GKE_CTX" get svc the-project-svc -n project -o jsonpath='{.status.loadBalancer.ingress[0].ip}')/break"   # 404
```

### Rollback

- **Production to an earlier release:** run the workflow by hand for the earlier tag (**Actions → Deploy the project to GKE → Run workflow**, choose the tag), or revert the `Deploy … to production` commit.
- **Remove staging:** `kubectl --context "$GKE_CTX" delete application todo-staging -n argocd`, then `kubectl --context "$GKE_CTX" delete namespace staging` (its disks are deleted with it; test data only).
- The production PersistentVolumes stay `Retain`, and the backups are in Cloud Storage.

## Separate code and configuration repositories (exercise 4.10)

| Repository | Contents |
| --- | --- |
| **inga-divra/devops-with-kubernetes** (this one) | the code of the project (`the_project`, `todo_backend`, `todo_cronjob`, `broadcaster`), the workflow [project.yaml](../.github/workflows/project.yaml) that builds the images, this documentation, all other exercises |
| [inga-divra/dwk-project-config](https://github.com/inga-divra/dwk-project-config) | what runs in GKE: the base `project/`, `gitops/staging`, `gitops/production-template`, `gitops/production/manifests.yaml`, the Argo CD Applications and AppProjects, the cluster setup. Same paths as here before. Public, no Secrets, no workflows |

```text
push to main  ─> job build-publish-deploy: 4 images main-<SHA> ─> job gitops: commit gitops/staging ──────────────> Argo CD: staging
push tag X    ─> job build-publish-deploy: 4 images X-<SHA> ────> job gitops: commit gitops/production/manifests ─> Argo CD: project
other branch  ─> job build-publish-deploy: images + kubectl apply of the base project/ of dwk-project-config ──────> its own namespace
```

The rules of exercise 4.9 stay: every commit to `main` updates staging, every Git tag updates production, production is a fully rendered snapshot. Only the place of the configuration changed.

### Security

- The workflow has `contents: read`: it never pushes to this repository.
- The job **gitops** runs only for `main` and tags, after the images are pushed. It has no Google Cloud or GKE access. Its only credential is an SSH **deploy key** of `dwk-project-config` with write access, which can change nothing else (not this repository, not GKE, not Google Cloud).
- The private key is the secret `CONFIG_REPO_DEPLOY_KEY` of the GitHub environment **`CONFIG_REPO`**, which allows only the branch `main` and tags. Runs of other branches cannot read it.
- `dwk-project-config` has no workflows, so its commits start nothing: no loop. This repository gets no bot commits any more, so your local `main` is never behind after a deployment.
- Branch environments check out `dwk-project-config` read-only (public, no credentials).

### One-time setup

1. **Deploy key.** Make a new key pair in a temporary folder, never in the repository:

   ```bash
   KEY_DIR=$(mktemp -d)
   ssh-keygen -t ed25519 -N "" -C "dwk-project-config deploy key" -f "$KEY_DIR/deploy_key"
   pbcopy < "$KEY_DIR/deploy_key.pub"      # the public key
   ```

   In **dwk-project-config → Settings → Deploy keys → Add deploy key**: title `devops-with-kubernetes workflow`, paste the key, tick **Allow write access**, **Add key**.
2. **Environment and secret.** In **devops-with-kubernetes → Settings → Environments → New environment** `CONFIG_REPO`. **Deployment branches and tags → Selected branches and tags**, add the branch rule `main` and the tag rule (**Ref type: Tag**) `*`. Then **Environment secrets → Add environment secret**, name `CONFIG_REPO_DEPLOY_KEY`, value: the private key.

   ```bash
   pbcopy < "$KEY_DIR/deploy_key"          # the private key, paste it as the secret
   rm -r "$KEY_DIR"; pbcopy < /dev/null    # delete both files and empty the clipboard
   ```

3. **Publish `dwk-project-config`** (GitHub Desktop: **Add local repository**, commit, **Publish**/**Push origin**).

### Migration of Argo CD

The Applications keep their names and paths; only `spec.source.repoURL` changes. The manifests in `dwk-project-config` are the same objects as before, so Argo CD finds nothing to change: no pod, PVC or StatefulSet is recreated. Do it **before** the merge of this exercise into `main` (the merge deletes `gitops/` here). In the folder of `dwk-project-config`:

```bash
GKE_CTX=gke_dwk-gke-518609_europe-north1-b_dwk-cluster
kubectl --context "$GKE_CTX" get pods -n project; kubectl --context "$GKE_CTX" get pods -n staging     # note the ages
kubectl --context "$GKE_CTX" apply -f project/cluster-setup/argocd/appproject-default.yaml -f project/cluster-setup/argocd/appproject-staging.yaml
kubectl --context "$GKE_CTX" apply -f project/argocd/production.yaml -f project/argocd/staging.yaml
kubectl --context "$GKE_CTX" get applications -n argocd \
  -o custom-columns='NAME:.metadata.name,REPO:.spec.source.repoURL,REVISION:.status.sync.revision,SYNC:.status.sync.status,HEALTH:.status.health.status'
kubectl --context "$GKE_CTX" get pods -n project; kubectl --context "$GKE_CTX" get pods -n staging     # the same ages
```

For the migration the AppProjects allow **both** repositories in `spec.sourceRepos`, so the Applications stay valid between the two `apply` commands (they still name the old repository until the second one). Destinations and `clusterResourceWhitelist: []` are unchanged.

**After the migration, remove the old repository.** When both Applications show the new `REPO`, `Synced / Healthy` and the same pod ages, delete the line `https://github.com/inga-divra/devops-with-kubernetes.git` (and its comment) from both AppProjects in `dwk-project-config`, commit, and apply them again. The AppProjects are not managed by Argo CD, so only this `apply` changes them:

```bash
kubectl --context "$GKE_CTX" apply -f project/cluster-setup/argocd/appproject-default.yaml -f project/cluster-setup/argocd/appproject-staging.yaml
kubectl --context "$GKE_CTX" get appprojects -n argocd -o custom-columns='NAME:.metadata.name,REPOS:.spec.sourceRepos'   # only dwk-project-config
```

### Tests

1. **main → staging:** merge this exercise into `main`. The run has the jobs **Build, publish and deploy** and **Update the configuration repository**; `dwk-project-config` gets `Update staging images to inga-divra/devops-with-kubernetes@<sha>`, which changes only `gitops/staging/kustomization.yaml`, and staging gets the images `main-<sha>`. Production is unchanged.
2. **tag → production:** the release `4.10` of this repository. `dwk-project-config` gets `Deploy 4.10 to production (…)`, which changes only `gitops/production/manifests.yaml`, and production gets the images `4.10-<sha>`. Check that the number of todos and the PVCs are unchanged and that `POST /break` answers `404`.
3. Then make the release `4.10` in `dwk-project-config` too, so that it has the configuration of this exercise.

### Rollback

Apply the Applications and AppProjects of the tag [4.9](https://github.com/inga-divra/devops-with-kubernetes/tree/4.9/project) again (they name this repository, whose tag 4.9 still has every file), and revert the merge of this exercise. As before, `prune: false`, `Prune=false,Delete=false` and the `Retain` PersistentVolumes protect the data.
