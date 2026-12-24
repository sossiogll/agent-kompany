import time
from concurrent import futures

import grpc
import pytest

from kompany.kagent import GrpcEgressRules, KagentError, KagentErrorCode
from kompany.kagent.kagent_api_pb2 import (
    EgressPolicy,
    GetEgressPolicyRequest,
    GetEgressPolicyResponse,
    ListSandboxTemplatesRequest,
    ListSandboxTemplatesResponse,
    ResourceReference,
    SandboxTemplate,
    StructuredObject,
)

DETAILS = "kagent-private-details"
SPEC = {"destinations": [{"origin": "https://a.example.com", "authentication": {"header": "Authorization"}}]}


def resource(value: dict) -> StructuredObject:
    found = StructuredObject(api_version="api.kagent.dev/v1alpha3")
    found.value.update(value)
    return found


def template(name: str, value: dict) -> SandboxTemplate:
    return SandboxTemplate(ref=ResourceReference(namespace="agents", name=name), resource=resource(value))


class FakeKagent:
    """A gRPC server on localhost: `behaviour[method]` answers, `calls` keeps (method, request, metadata, seconds)."""

    def __init__(self) -> None:
        self.behaviour = {
            "GetEgressPolicy": lambda: GetEgressPolicyResponse(
                egress_policy=EgressPolicy(resource=resource({"spec": SPEC}))
            ),
            "ListSandboxTemplates": lambda: ListSandboxTemplatesResponse(),
        }
        self.calls: list[tuple] = []
        self._server = grpc.server(futures.ThreadPoolExecutor(max_workers=4))
        for service, method, request, response in (
            ("EgressPolicyService", "GetEgressPolicy", GetEgressPolicyRequest, GetEgressPolicyResponse),
            ("SandboxTemplateService", "ListSandboxTemplates", ListSandboxTemplatesRequest, ListSandboxTemplatesResponse),
        ):
            handler = grpc.unary_unary_rpc_method_handler(
                self._handler(method),
                request_deserializer=request.FromString,
                response_serializer=response.SerializeToString,
            )
            self._server.add_generic_rpc_handlers(
                (grpc.method_handlers_generic_handler(f"kagent.api.v1.{service}", {method: handler}),)
            )
        self.address = f"127.0.0.1:{self._server.add_insecure_port('127.0.0.1:0')}"
        self._server.start()

    def _handler(self, method):
        def handle(request, context):
            self.calls.append((method, request, dict(context.invocation_metadata()), context.time_remaining()))
            found = self.behaviour[method]()
            if isinstance(found, grpc.StatusCode):
                context.abort(found, DETAILS)
            return found

        return handle


@pytest.fixture
def kagent():
    server = FakeKagent()
    yield server
    server._server.stop(0).wait(10)


@pytest.fixture
def rules(kagent):
    with GrpcEgressRules(kagent.address, "agents", 7) as found:
        yield found


def listing(kagent, *templates):
    kagent.behaviour["ListSandboxTemplates"] = lambda: ListSandboxTemplatesResponse(sandbox_templates=templates)


def test_the_spec_of_a_policy_is_read_by_its_name_in_the_namespace(kagent, rules):
    assert rules.policy("ka-1") == SPEC
    ((_, request, metadata, remaining),) = kagent.calls
    assert (request.ref.namespace, request.ref.name) == ("agents", "ka-1")
    assert metadata["authorization"].startswith("Bearer ") and "kagent-sandbox-id" not in metadata
    assert 2 < remaining <= 8


def test_a_policy_that_is_not_there_is_none(kagent, rules):
    kagent.behaviour["GetEgressPolicy"] = lambda: grpc.StatusCode.NOT_FOUND
    assert rules.policy("ka-1") is None


def test_the_policies_of_a_template_are_those_of_the_one_with_its_name(kagent, rules):
    listing(
        kagent,
        template("ka-0", {"spec": {"egressPolicyRefs": [{"name": "other"}]}}),
        template("ka-1", {"spec": {"egressPolicyRefs": [{"name": "ka-1"}, {"name": "more"}]}}),
    )
    assert rules.template_policies("ka-1") == ("ka-1", "more")
    assert kagent.calls[0][1].namespace == "agents"


def test_a_template_without_policies_lists_none_and_one_that_is_not_there_is_none(kagent, rules):
    listing(kagent, template("ka-1", {"spec": {"workload": {}}}))
    assert rules.template_policies("ka-1") == ()
    assert rules.template_policies("ka-2") is None


@pytest.mark.parametrize("value", [{}, {"spec": "x"}, {"spec": []}])
def test_an_object_without_a_spec_is_unreachable_never_without_policies(kagent, rules, value):
    listing(kagent, template("ka-1", value))
    kagent.behaviour["GetEgressPolicy"] = lambda: GetEgressPolicyResponse(
        egress_policy=EgressPolicy(resource=resource(value))
    )
    for ask in (rules.template_policies, rules.policy):
        with pytest.raises(KagentError) as raised:
            ask("ka-1")
        assert raised.value.code == KagentErrorCode.UNREACHABLE


@pytest.mark.parametrize("refs", ["x", {"name": "a"}, ["a"], [{}], [{"name": ""}], [{"name": 1}], None])
def test_policies_that_cannot_be_read_are_unreachable(kagent, rules, refs):
    listing(kagent, template("ka-1", {"spec": {"egressPolicyRefs": refs}}))
    with pytest.raises(KagentError) as raised:
        rules.template_policies("ka-1")
    assert raised.value.code == KagentErrorCode.UNREACHABLE


@pytest.mark.parametrize(
    "status, code",
    [
        (grpc.StatusCode.UNAVAILABLE, KagentErrorCode.UNREACHABLE),
        (grpc.StatusCode.ABORTED, KagentErrorCode.UNREACHABLE),
        (grpc.StatusCode.PERMISSION_DENIED, KagentErrorCode.REFUSED),
    ],
)
def test_a_failure_means_what_it_means_for_the_sandboxes_and_is_asked_once(kagent, rules, status, code):
    kagent.behaviour = dict.fromkeys(kagent.behaviour, lambda: status)
    for ask in (rules.template_policies, rules.policy):
        with pytest.raises(KagentError) as raised:
            ask("ka-1")
        assert raised.value.code == code and DETAILS not in str(raised.value)
    assert [call[0] for call in kagent.calls] == ["ListSandboxTemplates", "GetEgressPolicy"]


def test_within_shortens_the_call_and_never_lengthens_it(kagent, rules):
    rules.policy("ka-1", within=3)
    rules.template_policies("ka-1", within=100)
    assert kagent.calls[0][3] <= 4 and 4 < kagent.calls[1][3] <= 8


@pytest.mark.parametrize("within", [0, -1])
def test_with_no_time_left_kagent_is_not_asked(kagent, rules, within):
    for ask in (rules.template_policies, rules.policy):
        with pytest.raises(KagentError) as raised:
            ask("ka-1", within=within)
        assert raised.value.code == KagentErrorCode.UNREACHABLE
    assert kagent.calls == []


def test_a_call_that_outlasts_within_is_unreachable(kagent, rules):
    kagent.behaviour["GetEgressPolicy"] = lambda: time.sleep(1) or GetEgressPolicyResponse()
    with pytest.raises(KagentError, match="DEADLINE_EXCEEDED"):
        rules.policy("ka-1", within=0.3)
