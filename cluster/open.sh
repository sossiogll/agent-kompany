#!/bin/sh
# Opens the API of the kagent of the trial, sees that `runs` and `mcp` refuse to start, and closes it again.
# Run it from the host after run.sh.
set -eu
machine=${1:?usage: open.sh <OrbStack machine>}
inside() { orb -m "$machine" -u root env KUBECONFIG=/etc/rancher/k3s/k3s.yaml kubectl "$@"; }
restart() {
    inside -n "$1" rollout restart "deployment/$2" >/dev/null
}
set_mode() {
    inside -n kagent get configmap kagent-controller -o yaml | sed "s/mode: $1/mode: $2/" | inside apply -f - >/dev/null 2>&1
    inside -n kagent get configmap kagent-controller -o yaml | grep -q "mode: $2"
    restart kagent kagent-controller
    inside -n kagent rollout status deployment/kagent-controller --timeout=60s >/dev/null
}
# The code a process ended with, now or the time before: Kubernetes starts it again.
exits() {
    inside -n kompany get pod -l "app=$1" \
        -o jsonpath='{.items[0].status.containerStatuses[0].state.terminated.exitCode} {.items[0].status.containerStatuses[0].lastState.terminated.exitCode}' | awk '{print $1}'
}
close() {
    set_mode insecure trusted-proxy
    for name in runs mcp; do restart kompany "$name"; done
    for name in runs mcp; do inside -n kompany rollout status "deployment/$name" --timeout=60s; done
}

trap close EXIT
set_mode trusted-proxy insecure
# Without the old pods, whose logs would say nothing.
for name in runs mcp; do inside -n kompany scale "deployment/$name" --replicas=0 >/dev/null; done
for name in runs mcp; do
    inside -n kompany wait --for=delete pod -l "app=$name" --timeout=60s >/dev/null
    inside -n kompany scale "deployment/$name" --replicas=1 >/dev/null
done
for name in runs mcp; do
    left=30
    until inside -n kompany logs "deployment/$name" 2>/dev/null | grep -q kagent_open && [ -n "$(exits "$name")" ]; do
        left=$((left - 1))
        [ "$left" -gt 0 ] || { echo "$name did not refuse an open kagent" >&2; exit 1; }
        sleep 1
    done
    echo "$name refused an open kagent and ended with $(exits "$name")"
done
