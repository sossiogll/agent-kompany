#!/bin/sh
# Prepares a disposable Ubuntu machine for the trial: k3s, helm and kagent. Run as root inside the machine, with
# kagent.yaml beside this file. Every download is checked against the checksum its project publishes.
set -eu
K3S_VERSION='v1.37.3+k3s1' # kagent's runtime needs the pod certificates Kubernetes has from 1.37
HELM_VERSION=v4.3.3
KAGENT_VERSION=v1.1.1

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
arch=$(dpkg --print-architecture)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fetch() { curl -fsSL --max-time 300 -o "$2" "$1"; }
# The checksum files name the file by the path it had when it was built, so only the digest is compared.
check() { [ "$(sha256sum "$1" | cut -d' ' -f1)" = "$(cut -d' ' -f1 "$2")" ] || { echo "wrong checksum: $1" >&2; exit 1; }; }

command -v curl >/dev/null || { apt-get update -q && apt-get install -yq curl ca-certificates; } >/dev/null

if ! command -v k3s >/dev/null; then
    # The installer of k3s checks the binary it downloads.
    fetch https://get.k3s.io "$work/k3s.sh"
    INSTALL_K3S_VERSION=$K3S_VERSION sh "$work/k3s.sh" server \
        --disable traefik --disable servicelb --write-kubeconfig-mode 0600 --secrets-encryption
fi
if ! command -v helm >/dev/null; then
    name=helm-$HELM_VERSION-linux-$arch.tar.gz
    fetch "https://get.helm.sh/$name" "$work/helm.tgz"
    fetch "https://get.helm.sh/$name.sha256sum" "$work/helm.sum"
    check "$work/helm.tgz" "$work/helm.sum"
    tar xzf "$work/helm.tgz" -C "$work"
    install "$work/linux-$arch/helm" /usr/local/bin/helm
fi
if ! command -v kagent >/dev/null; then
    base=https://github.com/kagent-dev/kagent/releases/download/$KAGENT_VERSION/kagent-linux-$arch
    fetch "$base" "$work/kagent"
    fetch "$base.sha256" "$work/kagent.sum"
    check "$work/kagent" "$work/kagent.sum"
    install "$work/kagent" /usr/local/bin/kagent
fi

export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
until kubectl wait --for=condition=Ready node --all --timeout=60s 2>/dev/null; do sleep 2; done
kagent --config "$here/kagent.yaml" config validate
# The installer wants a value for the key of its default model, which nothing here calls.
OLLAMA_API_KEY=not-a-key kagent --config "$here/kagent.yaml" install --profile minimal
