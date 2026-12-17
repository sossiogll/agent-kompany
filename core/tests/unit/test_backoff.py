import pytest

from kompany.runs.apply import BACKOFF_BASE_SECONDS, BACKOFF_CAP_SECONDS, MAX_ATTEMPTS, backoff


def at_most(low, high):
    return high


def at_least(low, high):
    return low


@pytest.mark.parametrize(
    ("attempts", "bound"), [(1, 5), (2, 10), (3, 20), (4, 40), (5, 80), (6, 160), (7, 300), (8, 300), (MAX_ATTEMPTS, 300)]
)
def test_the_wait_grows_by_doubling_up_to_the_cap(attempts, bound):
    assert backoff(attempts, at_most) == bound


def test_the_wait_is_spread_over_the_whole_range_from_zero():
    assert backoff(4, at_least) == 0
    assert backoff(4, lambda low, high: (low + high) / 2) == 20


def test_the_constants_are_the_ones_the_design_names():
    assert (BACKOFF_BASE_SECONDS, BACKOFF_CAP_SECONDS, MAX_ATTEMPTS) == (5, 300, 10)


def test_a_wait_from_the_real_random_stays_within_its_bound():
    assert all(0 <= backoff(3) <= 20 for _ in range(200))
