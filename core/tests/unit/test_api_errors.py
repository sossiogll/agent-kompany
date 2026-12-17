import logging

from kompany.api.errors import STATUTE_STATUS, _statute_error
from kompany.org import ErrorCode, StatuteError


def test_every_statute_error_code_has_an_http_status():
    assert set(STATUTE_STATUS) == set(ErrorCode)


def test_a_failure_of_the_core_logs_its_code_and_nothing_else(caplog):
    error = StatuteError(ErrorCode.SNAPSHOT_MISMATCH, "contains a secret document", path="mission")
    with caplog.at_level(logging.ERROR):
        response = _statute_error(None, error)
    assert response.status_code == 500
    assert [record.getMessage() for record in caplog.records] == ["statute failure snapshot_mismatch"]
