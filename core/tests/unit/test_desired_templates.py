from datetime import UTC, datetime
from uuid import UUID

from kompany.catalog import ExtensionVersion
from kompany.extensions import desired_templates
from kompany.kagent import Destination, DestinationCredential, object_name, selector

ORG = UUID("11111111-2222-3333-4444-555555555555")
IMAGE = "registry.example/files@sha256:" + "a" * 64


def version(extension="files", number="1.0.0", egress=None, env=None) -> ExtensionVersion:
    runtime = {
        "image": IMAGE,
        "transport": "stdio",
        "command": ["/server"],
        "env": env or {"ROOT": "/data"},
        "egress": egress or [],
        "limits": {"timeout_seconds": 20, "max_response_bytes": 1024},
    }
    return ExtensionVersion(extension, number, "hash", datetime(2026, 12, 19, tzinfo=UTC), 1, runtime, ())


def test_a_template_is_named_for_the_organization_the_extension_and_its_version():
    (spec,) = desired_templates(ORG, [version()])
    assert spec.name == object_name(str(ORG), "files", "1.0.0")
    assert desired_templates(ORG, [version(number="1.0.1")])[0].name != spec.name


def test_the_secret_is_named_for_the_organization_and_the_extension_only():
    first = desired_templates(ORG, [version(number="1.0.0")])[0]
    second = desired_templates(ORG, [version(number="2.0.0")])[0]
    assert first.secret_name == second.secret_name == object_name(str(ORG), "files")
    assert desired_templates(ORG, [version("other")])[0].secret_name != first.secret_name


def test_the_labels_are_the_selector_and_the_annotations_say_which_version():
    (spec,) = desired_templates(ORG, [version()])
    assert spec.labels == selector(ORG)
    assert spec.annotations == {"kompany/extension": "files", "kompany/version": "1.0.0"}
    assert (spec.image, dict(spec.env)) == (IMAGE, {"ROOT": "/data"})


def test_the_destinations_come_from_the_egress_of_the_manifest_ordered_by_origin():
    egress = [
        {"origin": "https://b.example.com", "credential": None},
        {"origin": "https://a.example.com", "credential": {"name": "token", "header": "Authorization", "prefix": "Bearer "}},
    ]
    (spec,) = desired_templates(ORG, [version(egress=egress)])
    assert spec.destinations == (
        Destination("https://a.example.com", DestinationCredential("token", "Authorization", "Bearer ")),
        Destination("https://b.example.com", None),
    )


def test_the_templates_are_ordered_by_name_and_there_are_none_without_extensions():
    found = desired_templates(ORG, [version("zeta"), version("alpha"), version("mid")])
    assert [spec.name for spec in found] == sorted(spec.name for spec in found) and len(found) == 3
    assert desired_templates(ORG, []) == []
