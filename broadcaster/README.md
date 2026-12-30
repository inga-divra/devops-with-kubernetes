# Broadcaster

Exercise 4.6 of the University of Helsinki DevOps with Kubernetes course. The broadcaster sends status messages about the todos of the [project](../project) to an external chat or HTTP service.

```text
the-project ──HTTP──> todo-backend ──publish todos.<namespace>──> NATS ──queue group "broadcaster"──> 1 of 6 broadcasters ──POST──> BROADCASTER_URL
```

1. [todo-backend](../todo_backend) saves a todo in PostgreSQL and publishes one event to NATS (see [Todo events to NATS](../todo_backend/README.md#todo-events-to-nats-exercise-46)).
2. All replicas of the broadcaster subscribe to the subject `todos.<namespace>` in the same **queue group** `broadcaster`. NATS gives every message of a queue group to only **one** of its members, so with 6 replicas an event is still sent once.
3. That replica sends it to `BROADCASTER_URL` in the "Generic" format of the exercise:

```json
{"user": "bot", "message": "A todo was created: Buy milk"}
```

| Event | `message` |
| --- | --- |
| `created` | `A todo was created: <text>` |
| `done` | `A todo was marked as done: <text>` |
| `undone` | `A todo was marked as not done: <text>` |

The request is a `POST` with `Content-Type: application/json` and the header `X-Event-Id` (the id of the event, so a receiver can recognise a duplicate). The body is exactly the Generic format above.

## No duplicates, a lost message is allowed

The exercise says: a randomly missing message is not an issue, but a duplicate is. So everything is **at most once**:

| Where a duplicate could come from | Why it does not happen |
| --- | --- |
| 6 replicas each with its own subscription | One queue group: NATS delivers each message to one member |
| An update, old and new pods at the same time | The queue name `broadcaster` and the subject are the same in every version, so they are still one group. On `SIGTERM` a pod calls `drain()`: it leaves the group and finishes the messages it already has |
| A retry after a timeout | There is no retry. After a timeout (5 s) the service may already have the message, so it is only logged (`NOTIFICATION_FAILED`) |
| NATS redelivering | Only Core NATS, no JetStream: a message is never delivered again |
| A NATS cluster | One NATS server |
| Another environment (a branch) | Its own subject, `todos.<branch>` |
| The same `PUT` twice | todo-backend sends an event only when `done` really changed |

A message is lost when no broadcaster is connected (NATS or all replicas down), or when the external service does not answer. That is allowed.

## Configuration

| Variable | Value in Kubernetes | Notes |
| --- | --- | --- |
| `PORT` | `3000` | `/healthz` and `/readyz` |
| `NATS_URL` | `nats://nats.nats.svc.cluster.local:4222` | required |
| `NATS_SUBJECT` | `todos.<namespace>` (from `POD_NAMESPACE`) | required, the same as in todo-backend |
| `NATS_QUEUE` | `broadcaster` | required. Never change it while replicas run, or old and new pods would be two groups and send every message twice |
| `BROADCASTER_URL` | key `BROADCASTER_URL` of the Secret `broadcaster-secret` | optional. `https://` or `http://`, otherwise the app stops with `CONFIG_ERROR`. Without it, every event is only logged as `NOTIFICATION_SKIPPED` |

`BROADCASTER_URL` is treated as a credential: a Discord, Slack or webhook.site URL contains a token. It is never in git and never logged; the logs show only its host (`target`, `host`). It is read at start, so after a change of the Secret: `kubectl rollout restart deployment/broadcaster -n <namespace>`.

- `/healthz`: `200` while the process works (`livenessProbe`).
- `/readyz`: `200` when it is connected to NATS and in the queue group, otherwise `503` (`readinessProbe`). A NATS outage does not restart it; the client reconnects by itself and joins the group again.

## Logs

One JSON object per line, with `time`, `event`, `outcome` and `replica` (the pod name):

| `event` | When |
| --- | --- |
| `NATS_CONNECTED`, `NATS_DISCONNECTED`, `NATS_UNAVAILABLE` | the NATS connection |
| `NATS_SUBSCRIBED` | in the queue group: `subject`, `queue`, `target` (the host of the URL, or `not set`) |
| `NOTIFICATION_SENT` | the service answered `2xx`: `event_id`, `type`, `todo_id`, `status`, `host`, `duration_ms` |
| `NOTIFICATION_FAILED` | an error answer, a timeout or no connection. Not retried |
| `NOTIFICATION_SKIPPED` | no `BROADCASTER_URL` |
| `EVENT_IGNORED` | a message that is not a todo event |
| `SHUTDOWN` | `SIGTERM`, the replica drains and stops |

Which replica sent how many notifications:

```bash
kubectl logs -l app=broadcaster -n <namespace> --prefix --tail=-1 \
  | grep NOTIFICATION_SENT | cut -d' ' -f1 | sort | uniq -c
```

`--tail=-1` is needed: with `-l`, kubectl shows only the last 10 lines of each pod by default.

## The test receiver

[receiver.js](receiver.js) is a small Generic HTTP receiver for tests, in the same image (`node receiver.js`). The deployment workflow runs it only in branch environments, as the Deployment and Service `notification-receiver` ([../project/manifests-test](https://github.com/inga-divra/dwk-project-config/blob/main/project/manifests-test/notification-receiver.yaml)). It is not reachable from the internet and needs no credentials. It logs `NOTIFICATION_RECEIVED` for every notification and `DUPLICATE_NOTIFICATION` when an `X-Event-Id` comes a second time.

The real external service is set with `BROADCASTER_URL`; see [project/README.md](../project/README.md#broadcaster-exercise-46) for the test with webhook.site.

## Run locally

```bash
npm ci
nats-server -p 4222 &
PORT=3100 node receiver.js &
PORT=3001 NATS_URL=nats://127.0.0.1:4222 NATS_SUBJECT=todos NATS_QUEUE=broadcaster \
  BROADCASTER_URL=http://127.0.0.1:3100/notify node index.js
```

Then start [todo_backend](../todo_backend) with `NATS_URL=nats://127.0.0.1:4222` and create a todo.

## Docker

The deployment workflow builds the image for Artifact Registry. By hand, for GKE nodes (`linux/amd64`):

```bash
docker build --platform linux/amd64 -t broadcaster .
```
