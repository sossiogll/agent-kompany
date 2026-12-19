import json
import logging

from kompany.api.errors import CATALOG_STATUS, STATUTE_STATUS, _catalog_error, _statute_error
from kompany.catalog import CatalogError
from kompany.catalog import ErrorCode as CatalogCode
from kompany.org import ErrorCode, StatuteError


def test_every_statute_error_code_has_an_http_status():
    assert set(STATUTE_STATUS) == set(ErrorCode)


def test_a_failure_of_the_core_logs_its_code_and_nothing_else(caplog):
    error = StatuteError(ErrorCode.SNAPSHOT_MISMATCH, "contains a secret document", path="mission")
    with caplog.at_level(logging.ERROR):
        response = _statute_error(None, error)
    assert response.status_code == 500
    assert [record.getMessage() for record in caplog.records] == ["statute failure snapshot_mismatch"]


def test_every_catalog_error_code_has_an_http_status():
    assert set(CATALOG_STATUS) == set(CatalogCode)


def test_a_catalog_error_is_answered_with_its_code_and_its_status():
    for code, status in CATALOG_STATUS.items():
        response = _catalog_error(None, CatalogError(code, "a message"))
        assert response.status_code == status
        assert json.loads(response.body) == {"error": {"code": code.value, "message": "a message"}}


def test_the_refusals_of_the_content_are_422_and_the_other_two_say_what_they_are():
    assert {code for code, status in CATALOG_STATUS.items() if status != 422} == {
        CatalogCode.VERSION_CONFLICT,
        CatalogCode.UNKNOWN_VERSION,
    }
    assert CATALOG_STATUS[CatalogCode.VERSION_CONFLICT] == 409 and CATALOG_STATUS[CatalogCode.UNKNOWN_VERSION] == 404
