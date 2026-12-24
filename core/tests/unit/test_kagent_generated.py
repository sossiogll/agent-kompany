from importlib import resources

import grpc_tools
import pytest
from grpc_tools import protoc

PACKAGE = resources.files("kompany.kagent")
PROTOS = sorted(entry.name for entry in PACKAGE.iterdir() if entry.name.endswith(".proto"))


def test_every_proto_the_core_speaks_is_shipped():
    assert PROTOS == ["agent_identity.proto", "guest.proto", "sandbox_service.proto"]


@pytest.mark.parametrize("name", PROTOS)
def test_the_generated_module_is_what_the_installed_proto_generates(name, tmp_path):
    (tmp_path / name).write_text(PACKAGE.joinpath(name).read_text())
    well_known = resources.files(grpc_tools) / "_proto"
    assert protoc.main(["protoc", f"-I{tmp_path}", f"-I{well_known}", f"--python_out={tmp_path}", name]) == 0
    module = name.replace(".proto", "_pb2.py")
    assert (tmp_path / module).read_text() == PACKAGE.joinpath(module).read_text()
