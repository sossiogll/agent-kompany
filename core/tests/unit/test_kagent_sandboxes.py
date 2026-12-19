from kompany.kagent import Destination, DestinationCredential, TemplateSpec, render_policy, render_template

API = "https://api.example.com"


def spec(*destinations, env=None) -> TemplateSpec:
    return TemplateSpec(
        name="ka-0123456789abcdef0123",
        labels={"app.kubernetes.io/managed-by": "kompany"},
        annotations={"kompany/extension": "files"},
        image="registry.example/files@sha256:" + "a" * 64,
        env=env or {},
        destinations=destinations,
        secret_name="ka-secret",
    )


def policy(*destinations) -> dict:
    return render_policy(spec(*destinations), "agents")


def test_the_policy_has_the_name_of_its_template_and_one_entry_per_destination():
    obj = policy(Destination(API, None), Destination("http://radarr.arr.svc.cluster.local:7878", None))
    assert (obj["apiVersion"], obj["kind"]) == ("api.kagent.dev/v1alpha3", "EgressPolicy")
    assert obj["metadata"] == {
        "name": "ka-0123456789abcdef0123",
        "namespace": "agents",
        "labels": {"app.kubernetes.io/managed-by": "kompany"},
        "annotations": {"kompany/extension": "files"},
    }
    assert obj["spec"] == {
        "destinations": [{"origin": API}, {"origin": "http://radarr.arr.svc.cluster.local:7878"}]
    }


def test_a_credential_becomes_a_reference_to_a_key_of_the_secret_and_never_a_value():
    obj = policy(Destination(API, DestinationCredential("token", "Authorization", "Bearer ")))
    assert obj["spec"]["destinations"] == [
        {
            "origin": API,
            "authentication": {
                "header": "Authorization",
                "prefix": "Bearer ",
                "secretKeyRef": {"name": "ka-secret", "key": "token"},
            },
        }
    ]


def test_an_empty_prefix_is_not_written():
    obj = policy(Destination(API, DestinationCredential("token", "X-Api-Key", "")))
    assert obj["spec"]["destinations"][0]["authentication"] == {
        "header": "X-Api-Key",
        "secretKeyRef": {"name": "ka-secret", "key": "token"},
    }


def render(*destinations, env=None) -> dict:
    return render_template(spec(*destinations, env=env), "agents", "pool", "s3://snapshots/kompany")


def test_the_template_has_the_image_the_sorted_environment_the_pool_and_the_snapshot_place():
    obj = render(Destination(API, None), env={"B": "2", "A": "1"})
    assert (obj["apiVersion"], obj["kind"]) == ("api.kagent.dev/v1alpha3", "SandboxTemplate")
    assert obj["metadata"]["name"] == "ka-0123456789abcdef0123"
    assert obj["spec"] == {
        "workload": {"image": "registry.example/files@sha256:" + "a" * 64},
        "env": [{"name": "A", "value": "1"}, {"name": "B", "value": "2"}],
        "substrate": {"workerPoolRef": {"name": "pool"}, "snapshotPolicy": {"location": "s3://snapshots/kompany"}},
        "egressPolicyRefs": [{"name": "ka-0123456789abcdef0123"}],
    }


def test_a_template_without_destinations_refers_to_no_policy_because_kagent_refuses_an_empty_one():
    assert "egressPolicyRefs" not in render()["spec"]
