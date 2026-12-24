#!/bin/sh
# Builds the images, puts Kompany beside kagent in the machine and runs the suite there. Run from anywhere on the host;
# the machine is the one machine.sh prepared.
set -eu
machine=${1:?usage: run.sh <OrbStack machine>}
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
registry=10.43.0.50:5000
inside() { orb -m "$machine" -u root env KUBECONFIG=/etc/rancher/k3s/k3s.yaml "$@"; }
apply() { inside kubectl apply -f - >/dev/null; }
# Puts an image in the registry of the machine and says its name with the digest, as a manifest wants it.
push() {
    inside k3s ctr images tag --force "docker.io/library/kompany-$1:trial" "$registry/$1:trial" >/dev/null
    inside k3s ctr images push --plain-http "$registry/$1:trial" >/dev/null
    digest=$(inside curl -fsSI -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
        "http://$registry/v2/$1/manifests/trial" | tr -d '\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: //p')
    echo "$registry/$1@${digest:?no digest for $1}"
}

docker build -q -t kompany:trial "$root/core"
docker build -q -t kompany-bridge:trial "$root/bridge"
for target in fakes extension suite; do
    docker build -q -t "kompany-$target:trial" --target "$target" \
        --build-context core=docker-image://kompany:trial --build-context bridge=docker-image://kompany-bridge:trial \
        "$root/cluster"
done
docker build -q -t kompany-github:trial --build-context bridge=docker-image://kompany-bridge:trial "$root/cluster/github"
docker save kompany:trial kompany-fakes:trial kompany-extension:trial kompany-github:trial kompany-suite:trial | inside k3s ctr images import - >/dev/null

apply < "$root/cluster/trial.yaml"
inside kubectl -n trial rollout restart deployment/model deployment/origin >/dev/null
for name in registry model origin; do inside kubectl -n trial rollout status "deployment/$name" --timeout=180s; done
extension=$(push extension)
github=$(push github)

apply < "$root/cluster/kompany.yaml"
inside kubectl -n kompany rollout status deployment/postgres --timeout=180s
# The settings and the images may have changed under the same names.
inside kubectl -n kompany rollout restart deployment/api deployment/runs deployment/mcp >/dev/null
for name in api runs mcp; do inside kubectl -n kompany rollout status "deployment/$name" --timeout=180s; done

inside kubectl -n kompany delete job suite --ignore-not-found >/dev/null
sed "s|@EXTENSION_IMAGE@|$extension|; s|@GITHUB_IMAGE@|$github|" "$root/cluster/suite.yaml" | apply
inside kubectl -n kompany wait --for=condition=Ready pod -l job-name=suite --timeout=120s >/dev/null || true
inside kubectl -n kompany logs -f job/suite
inside kubectl -n kompany wait --for=jsonpath='{.status.containerStatuses[0].state.terminated}' pod -l job-name=suite --timeout=60s >/dev/null
exit "$(inside kubectl -n kompany get pod -l job-name=suite -o jsonpath='{.items[0].status.containerStatuses[0].state.terminated.exitCode}')"
