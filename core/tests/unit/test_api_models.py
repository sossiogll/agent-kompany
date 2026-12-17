import inspect

import pytest
from pydantic import ValidationError

from kompany.api import models
from kompany.api.models import Request


class Probe(Request):
    count: int
    flag: bool


def test_a_request_takes_no_conversion_of_types():
    assert Probe(count=1, flag=True)
    for body in ({"count": "5", "flag": True}, {"count": 5, "flag": "true"}, {"count": 5, "flag": 1}):
        with pytest.raises(ValidationError):
            Probe.model_validate(body)


def test_a_request_takes_no_unknown_key():
    with pytest.raises(ValidationError):
        Probe.model_validate({"count": 1, "flag": True, "other": 1})


def test_every_model_that_reads_input_derives_from_request():
    named = [
        cls for _, cls in inspect.getmembers(models, inspect.isclass) if cls.__module__ == models.__name__
    ]
    inputs = [cls for cls in named if cls.__name__.endswith("Request")]
    assert inputs and all(issubclass(cls, Request) for cls in inputs)
