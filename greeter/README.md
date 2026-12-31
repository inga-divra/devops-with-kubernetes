# Greeter

A very small HTTP service for exercise 5.3 (Log output in the Istio service mesh).

- `GET /` returns `Hello from version <VERSION>`, for example `Hello from version 1`.
- `GET /healthz` returns `ok` (readinessProbe).
- Anything else returns `404`.

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `VERSION` | `1` | the version in the greeting |

The two versions of the greeter in Kubernetes use **the same image**: the Deployment `greeter-v1` sets `VERSION=1` and `greeter-v2` sets `VERSION=2`. See [log_output/manifests-istio](../log_output/manifests-istio) for the manifests and the 75/25 traffic split.

## Run locally

Node.js 22, no dependencies:

```bash
cd greeter
PORT=3000 VERSION=2 node index.js
curl http://localhost:3000/     # Hello from version 2
```

## Docker image

The image `ingadivra/greeter:5.3` is built for `linux/amd64` and `linux/arm64` (k3d on an Apple Silicon Mac uses arm64), from the repository root:

```bash
docker buildx build --platform linux/amd64,linux/arm64 \
  -t ingadivra/greeter:5.3 --push greeter
```
