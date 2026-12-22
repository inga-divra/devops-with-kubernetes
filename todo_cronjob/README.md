# Todo CronJob

A Kubernetes CronJob for the course project ([the_project](../the_project)) of the University of Helsinki DevOps with Kubernetes course.

Once per hour it creates a todo `Read <URL>`, where `<URL>` is a random Wikipedia article, for example:

```text
Read https://en.wikipedia.org/wiki/Karen_Leigh_King
```

## How it works

1. The script requests `https://en.wikipedia.org/wiki/Special:Random` without following the redirect.
2. Wikipedia answers with a redirect. The `Location` header has the address of a random article. It can be relative (`//en.wikipedia.org/wiki/...`), so it is resolved against the requested address.
3. The script checks that the address is an `https` article on the same Wikipedia host (`/wiki/...`, not a `Special:` page).
4. The todo `Read <URL>` is sent to todo-backend: `POST http://todo-backend-svc:2347/todos` with the JSON body `{"text": "Read <URL>"}`. todo-backend saves it in its PostgreSQL database.

todo-backend accepts at most 140 characters. The URL is never cut, because a cut URL would not work. If the todo would be too long, the script asks for another random article (at most 5 times).

The script exits with code `1` and logs the reason if Wikipedia or todo-backend cannot be reached, if the redirect is not a Wikipedia article, or if todo-backend does not create the todo. Then the Job is marked as failed.

The script has no npm dependencies. It uses the `fetch` built into Node.js.

## Configuration

| Variable | Value in Kubernetes | Where it is set |
| --- | --- | --- |
| `RANDOM_ARTICLE_URL` | `https://en.wikipedia.org/wiki/Special:Random` | `manifests/cronjob.yaml` |
| `TODO_BACKEND_URL` | `http://todo-backend-svc:2347/todos` | `manifests/cronjob.yaml` |

There are no default values in the code. If a variable is missing, the script prints `Environment variable ... is not set` and exits with code `1`.

Run it locally (from the `todo_cronjob` directory), with todo-backend running on port 3002:

```bash
RANDOM_ARTICLE_URL=https://en.wikipedia.org/wiki/Special:Random TODO_BACKEND_URL=http://localhost:3002/todos node index.js
```

## CronJob

`manifests/cronjob.yaml` defines the CronJob `todo-cronjob` in the `project` namespace:

- `schedule: "0 * * * *"`: at minute 0 of every hour
- `concurrencyPolicy: Forbid`: a new run does not start while the previous one is still running
- `restartPolicy: Never`, `backoffLimit: 2`: a failed run is retried at most twice with a new pod
- `activeDeadlineSeconds: 300`: a run that hangs is stopped after 5 minutes
- the last 3 successful and 3 failed Jobs are kept, so their logs can be read

## Docker

Run these commands from the `todo_cronjob` directory.

```bash
docker build -t ingadivra/todo-cronjob:2.9 .
docker push ingadivra/todo-cronjob:2.9
```

## Kubernetes

todo-backend and its database must be running, see [todo_backend/README.md](../todo_backend/README.md).

Run these commands from the repository root.

Deploy the CronJob and check the schedule:

```bash
kubectl apply -f todo_cronjob/manifests/cronjob.yaml
kubectl get cronjob todo-cronjob -n project
```

The `SCHEDULE` column shows `0 * * * *`.

To test it without waiting for the next hour, create one Job from the CronJob by hand. This does not change the schedule:

```bash
kubectl create job todo-cronjob-test-1 --from=cronjob/todo-cronjob -n project
kubectl wait --for=condition=complete job/todo-cronjob-test-1 -n project --timeout=120s
kubectl logs -n project job/todo-cronjob-test-1
```

The log shows the article and the created todo:

```text
Random article: https://en.wikipedia.org/wiki/...
Created todo 4: Read https://en.wikipedia.org/wiki/...
```

Check the todo in todo-backend and in the database:

```bash
kubectl run -it --rm debug -n project --image=busybox --restart=Never -- wget -qO- http://todo-backend-svc:2347/todos
kubectl exec -n project todo-postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT * FROM todos ORDER BY id;"'
```

Open http://localhost:8081/. The new todo is at the end of the list, and the old todos are still there.

See the Jobs created by the CronJob every hour:

```bash
kubectl get jobs -n project
```
