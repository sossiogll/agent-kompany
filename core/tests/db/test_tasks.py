"""The tasks and their runs, on a statute with three phases of which the first waits for a person."""
import random
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from support import NOW, agent, approve_next, events, minimal_with, record, rows

from kompany.ledger.chain import canonical_hash
from kompany.org import StatuteError, create_organization
from kompany.tasks import (
    ErrorCode,
    Limits,
    Outcome,
    PlanChanges,
    PlanConfirmation,
    TaskDraft,
    TaskError,
    ask_changes,
    confirm_plan,
    create_task,
    finish_run,
    get_task,
    resume_task,
    retry_task,
    start_next,
    start_task,
    stop_task,
)

pytestmark = pytest.mark.db

ROOMY = Limits(concurrent_runs=50, waiting_plans=50)
PHASES = [
    {"id": "plan", "name": "Plan", "plan_confirmation": True},
    {"id": "build", "name": "Build", "plan_confirmation": False},
    {"id": "ship", "name": "Ship", "plan_confirmation": False},
]
AGENTS = [agent(name) for name in ("ann", "bob", "cat", "dan", "eve", "fay")]


def document(**changes) -> dict:
    return minimal_with(phases=PHASES, agents=AGENTS, actions={}, extensions={}) | changes


class Board:
    """One organization with its statute in force, and a clock that moves a second at every use."""

    def __init__(self, engine, org, owner) -> None:
        self.engine, self.org, self.owner, self.now = engine, org, owner, NOW

    def at(self):
        self.now += timedelta(seconds=1)
        return self.now

    def person(self, move, task_id, *said):
        with self.engine.begin() as connection:
            return move(connection, self.org, task_id, *said, self.owner, self.at())

    def create(self, agent_id="ann", title="t"):
        with self.engine.begin() as connection:
            draft = TaskDraft(title=title, agent_id=agent_id)
            return create_task(connection, self.org, draft, self.owner, self.at()).id

    def queue(self, agent_id="ann", title="t"):
        task_id = self.create(agent_id, title)
        self.person(start_task, task_id)
        return task_id

    def next(self, limits=ROOMY):
        with self.engine.begin() as connection:
            return start_next(connection, limits, self.at())

    def finish(self, run, outcome=Outcome.COMPLETED, **values):
        if outcome is Outcome.COMPLETED:
            values = {"result": "done"} | values
        with self.engine.begin() as connection:
            return finish_run(connection, run.id, outcome, self.at(), **values)

    def read(self, task_id):
        with self.engine.connect() as connection:
            return get_task(connection, self.org, task_id)

    def state(self, task_id) -> tuple:
        found = self.read(task_id)
        return found.state, found.phase_id, found.request, found.code

    def approve(self, changed, in_force=True) -> int:
        version = approve_next(self.engine, self.org, self.owner, changed)
        if in_force:
            record(self.engine, self.org, version, free=(), agent_id="ann", revision=f"r{version}")
        return version

    def plan(self, agent_id="ann"):
        """A task whose plan waits for a person, and the run that wrote it."""
        task_id = self.queue(agent_id)
        run = self.next()
        assert run.task_id == task_id and self.finish(run, result="the plan")
        return task_id, run


@pytest.fixture
def board(engine, org, owner) -> Board:
    made = Board(engine, org, owner)
    made.approve(document())
    return made


def refused(move, *args) -> str:
    with pytest.raises(TaskError) as error:
        move(*args)
    return error.value.code


# A task from the backlog to the end


def test_a_task_goes_from_the_backlog_to_the_end(board):
    task_id = board.create()
    assert board.state(task_id) == ("backlog", None, "begin", None)
    assert board.next() is None
    board.person(start_task, task_id)
    assert board.state(task_id) == ("queued", "plan", "begin", None)

    first = board.next()
    assert (first.task_id, first.agent_id, first.phase_id, first.statute_version) == (task_id, "ann", "plan", 1)
    assert (first.request, first.note) == ("begin", None)
    assert board.state(task_id) == ("working", "plan", "begin", None)

    assert board.finish(first, result="the plan")
    assert board.state(task_id) == ("awaiting_confirmation", "plan", None, None)
    assert board.read(task_id).plan_run_id == first.id
    assert board.next() is None

    board.person(confirm_plan, task_id, PlanConfirmation(run_id=first.id, note="only the first two"))
    assert board.state(task_id) == ("queued", "build", "proceed", None)
    second = board.next()
    assert (second.phase_id, second.request, second.note) == ("build", "proceed", "only the first two")

    board.finish(second)
    third = board.next()
    assert (third.phase_id, third.request, third.note) == ("ship", "proceed", None)
    board.finish(third)
    assert board.state(task_id) == ("done", "ship", None, None)
    assert board.next() is None


def test_a_plan_sent_back_is_written_again_in_the_same_phase(board):
    task_id, first = board.plan()
    board.person(ask_changes, task_id, PlanChanges(run_id=first.id, note="shorter"))
    assert board.state(task_id) == ("queued", "plan", "revise", None)
    second = board.next()
    assert (second.phase_id, second.request, second.note) == ("plan", "revise", "shorter")
    board.finish(second)
    assert board.read(task_id).plan_run_id == second.id


def test_a_person_confirms_only_the_plan_that_was_read(board):
    task_id, first = board.plan()
    board.person(ask_changes, task_id, PlanChanges(run_id=first.id, note="shorter"))
    second = board.next()
    board.finish(second)
    old = {"run_id": first.id, "note": "go"}
    assert refused(board.person, confirm_plan, task_id, PlanConfirmation(**old)) == ErrorCode.STALE_PLAN
    assert refused(board.person, ask_changes, task_id, PlanChanges(**old)) == ErrorCode.STALE_PLAN
    assert board.read(task_id).plan_run_id == second.id


def test_the_last_phase_can_wait_for_a_person_too(board):
    board.approve(document(phases=PHASES[:1]))
    task_id, run = board.plan()
    # Nothing follows, so the note has nobody to go to.
    board.person(confirm_plan, task_id, PlanConfirmation(run_id=run.id, note="thanks"))
    assert board.state(task_id) == ("done", "plan", None, None)


@pytest.mark.parametrize(
    ("outcome", "values", "code"),
    [(Outcome.FAILED, {"code": "result_too_large"}, "result_too_large"), (Outcome.TIMED_OUT, {}, "timed_out")],
)
def test_a_run_that_fails_leaves_the_task_to_be_tried_again(board, outcome, values, code):
    task_id = board.queue()
    board.finish(board.next(), outcome, **values)
    assert board.state(task_id) == ("failed", "plan", "retry", code)
    assert board.next() is None
    board.person(retry_task, task_id)
    assert board.next().request == "retry"


def test_every_move_is_refused_from_the_other_states(board):
    task_id, run = board.plan()
    in_backlog, queued = board.create("bob"), board.queue("bob")
    said = {"run_id": run.id, "note": "x"}
    for move, *said_ in (
        (start_task,), (resume_task,), (retry_task,), (confirm_plan, PlanConfirmation(**said)), (ask_changes, PlanChanges(**said)),
    ):
        assert refused(board.person, move, queued, *said_) == ErrorCode.WRONG_STATE
        if move is not start_task:
            assert refused(board.person, move, in_backlog, *said_) == ErrorCode.WRONG_STATE
    for idle in (task_id, in_backlog):
        assert refused(board.person, stop_task, idle) == ErrorCode.WRONG_STATE
    assert [board.state(each)[0] for each in (task_id, in_backlog, queued)] == ["awaiting_confirmation", "backlog", "queued"]


def test_a_task_belongs_to_its_organization(engine, board):
    task_id = board.create()
    with engine.begin() as connection:
        other = create_organization(connection, "Other", NOW)
    stranger = Board(engine, other, board.owner)
    for move in (start_task, stop_task, resume_task, retry_task):
        assert refused(board.person, move, uuid4()) == ErrorCode.UNKNOWN_TASK
    for move in (stop_task, resume_task):
        assert refused(stranger.person, move, task_id) == ErrorCode.UNKNOWN_TASK
    assert refused(stranger.create) == ErrorCode.UNKNOWN_AGENT
    assert refused(stranger.person, start_task, task_id) == ErrorCode.NO_PHASE
    with pytest.raises(StatuteError):
        Board(engine, uuid4(), board.owner).create()


# Stopping


def test_a_task_stopped_in_the_queue_goes_on_with_what_it_was_asked(board):
    task_id, run = board.plan()
    board.person(ask_changes, task_id, PlanChanges(run_id=run.id, note="shorter"))
    board.person(stop_task, task_id)
    assert board.state(task_id) == ("stopped", "plan", "revise", "stopped_by_person")
    assert board.next() is None
    board.person(resume_task, task_id)
    resumed = board.next()
    assert (resumed.request, resumed.note) == ("revise", "shorter")


@pytest.mark.parametrize(
    ("outcome", "values"),
    [
        (Outcome.STOPPED, {}), (Outcome.COMPLETED, {"result": "late"}), (Outcome.FAILED, {"code": "boom"}), (Outcome.TIMED_OUT, {}),
    ],
)
def test_a_task_stopped_while_it_works_waits_for_its_run_and_never_goes_on(engine, board, outcome, values):
    task_id = board.queue()
    run = board.next()
    assert board.person(stop_task, task_id).state == "working"
    assert refused(board.person, stop_task, task_id) == ErrorCode.WRONG_STATE
    assert board.finish(run, outcome, **values)
    assert board.state(task_id) == ("stopped", "plan", "resume", "stopped_by_person")
    assert rows(engine, "SELECT outcome, code, result FROM kompany.run") == [
        ("stopped", "stopped_by_person", values.get("result"))
    ]
    board.person(resume_task, task_id)
    assert board.next().request == "resume"


def test_a_run_nobody_asked_to_stop_does_not_end_as_stopped(board):
    task_id = board.queue()
    run = board.next()
    with pytest.raises(ValueError, match="asked"):
        board.finish(run, Outcome.STOPPED)
    assert board.state(task_id)[0] == "working"


def test_a_closed_run_stays_as_it_was_closed(engine, board):
    task_id, run = board.plan()
    board.person(confirm_plan, task_id, PlanConfirmation(run_id=run.id))
    before = rows(engine, "SELECT * FROM kompany.run"), board.read(task_id), len(events(engine))
    assert not board.finish(run, Outcome.FAILED, code="boom")
    assert (rows(engine, "SELECT * FROM kompany.run"), board.read(task_id), len(events(engine))) == before


# The queue


def test_what_was_begun_goes_before_what_is_new_and_the_oldest_first(board):
    revised, plan = board.plan("ann")
    newer, older = board.create("cat"), board.queue("bob")
    board.person(start_task, newer)
    board.person(ask_changes, revised, PlanChanges(run_id=plan.id, note="shorter"))
    assert [board.next().task_id for _ in range(3)] == [revised, older, newer]


def test_an_agent_has_one_run_at_a_time_and_does_not_hold_the_others(board):
    first, second, other = board.queue("ann"), board.queue("ann"), board.queue("bob")
    run = board.next()
    assert (run.task_id, board.next().task_id, board.next()) == (first, other, None)
    # Its turn has not come, which is not a reason to be blocked.
    assert board.state(second) == ("queued", "plan", "begin", None)
    board.finish(run)
    assert board.next().task_id == second


def test_the_installation_has_a_cap_on_the_runs_of_all_the_organizations(engine, board):
    with engine.begin() as connection:
        other = Board(engine, create_organization(connection, "Other", NOW), board.owner)
    other.approve(document())
    limits = Limits(concurrent_runs=2, waiting_plans=9)
    board.queue("ann"), other.queue("ann")
    # The same agent id in two organizations is two agents.
    runs = [board.next(limits), board.next(limits)]
    assert {run.organization_id for run in runs} == {board.org, other.org}
    board.queue("bob")
    assert board.next(limits) is None
    board.finish(runs[0])
    assert board.next(limits).agent_id == "bob"


def test_an_agent_with_enough_plans_waiting_begins_no_other_but_goes_on_with_them(board):
    limits = Limits(concurrent_runs=9, waiting_plans=2)
    (first, plan), _ = board.plan("ann"), board.plan("ann")
    third, other = board.queue("ann"), board.queue("bob")
    assert board.next(limits).task_id == other
    assert board.next(limits) is None
    assert board.state(third) == ("queued", "plan", "begin", "plans_waiting")
    board.person(confirm_plan, first, PlanConfirmation(run_id=plan.id))
    confirmed = board.next(limits)
    assert confirmed.task_id == first
    board.finish(confirmed, Outcome.FAILED, code="boom")
    begun = board.next(limits)
    assert begun.task_id == third
    assert board.state(third) == ("working", "plan", "begin", None)
    # Two plans wait again, and the task that failed is not a new one.
    board.finish(begun)
    board.person(retry_task, first)
    assert board.next(limits).task_id == first


def test_nothing_starts_until_the_approved_statute_is_in_force(engine, board):
    task_id = board.queue()
    version = board.approve(document(mission="other"), in_force=False)
    assert board.next() is None
    assert board.state(task_id) == ("queued", "plan", "begin", "statute_not_in_force")
    record(engine, board.org, version, free=(), agent_id="ann", revision="r2")
    assert board.next().statute_version == version


def test_a_full_installation_still_says_what_blocks_a_task(board):
    task_id = board.queue()
    board.approve(document(mission="other"), in_force=False)
    assert board.next(Limits(concurrent_runs=0, waiting_plans=1)) is None
    assert board.state(task_id)[3] == "statute_not_in_force"


@pytest.mark.parametrize(
    ("changed", "code"),
    [(document(agents=AGENTS[1:]), "agent_removed"), (document(phases=PHASES[1:]), "phase_removed")],
)
def test_a_task_without_its_agent_or_phase_fails_and_leaves_the_others(board, changed, code):
    task_id, other = board.queue("ann"), board.create("bob")
    version = approve_next(board.engine, board.org, board.owner, changed)
    # Not before the version is in force: a statute that kagent refuses takes no task down.
    assert board.next() is None
    assert board.state(task_id) == ("queued", "plan", "begin", "statute_not_in_force")
    record(board.engine, board.org, version, free=(), agent_id="bob", revision="r2")
    board.person(start_task, other)
    assert board.next().task_id == other
    assert board.state(task_id) == ("failed", "plan", "begin", code)


@pytest.mark.parametrize("phases", [PHASES[1:], [PHASES[0], PHASES[2]]])
def test_a_phase_removed_while_a_run_works_in_it_fails_the_task(board, phases):
    task_id, run = board.plan()
    board.person(confirm_plan, task_id, PlanConfirmation(run_id=run.id))
    build = board.next()
    board.approve(document(phases=phases))
    board.finish(build)
    expected = ("queued", "ship", "proceed", None) if phases == PHASES[1:] else ("failed", "build", "retry", "phase_removed")
    assert board.state(task_id) == expected


def test_a_plan_confirmed_in_a_phase_that_is_gone_fails_the_task(board):
    task_id, run = board.plan()
    board.approve(document(phases=PHASES[1:]))
    board.person(confirm_plan, task_id, PlanConfirmation(run_id=run.id, note="go"))
    assert board.state(task_id) == ("failed", "plan", "retry", "phase_removed")


# What the ledger says


def test_the_ledger_says_who_decided_and_holds_no_text(board):
    task_id, run = board.plan()
    board.person(confirm_plan, task_id, PlanConfirmation(run_id=run.id, note="secret note"))
    board.person(stop_task, task_id)
    board.person(resume_task, task_id)
    said = [(kind, data) for kind, data in events(board.engine) if kind.startswith("tasks.")]
    about = {"organization_id": str(board.org), "task_id": str(task_id)}
    by, of_run = about | {"by": str(board.owner)}, about | {"run_id": str(run.id)}
    assert said == [
        ("tasks.task_created", by | {"agent_id": "ann", "text_hash": canonical_hash({"title": "t", "description": ""})}),
        ("tasks.task_started", by),
        ("tasks.run_started", of_run | {"agent_id": "ann", "phase_id": "plan", "statute_version": 1, "request": "begin"}),
        (
            "tasks.run_finished",
            of_run | {"outcome": "completed", "code": None, "result_hash": canonical_hash({"result": "the plan"})},
        ),
        ("tasks.plan_confirmed", by | {"run_id": str(run.id), "note_hash": canonical_hash({"note": "secret note"})}),
        ("tasks.task_stopped", by),
        ("tasks.task_resumed", by),
    ]


def test_a_move_that_is_refused_leaves_no_trace(board):
    task_id = board.create()
    before = events(board.engine)
    for move in (stop_task, resume_task, retry_task):
        refused(board.person, move, task_id)
    assert events(board.engine) == before


# Races


def together(count, act) -> list:
    """What `count` threads get from `act(number)` when they set off at once; a refusal counts as its code."""
    ready = Barrier(count)

    def one(number):
        ready.wait()
        try:
            return act(number)
        except TaskError as error:
            return error.code

    with ThreadPoolExecutor(count) as pool:
        return list(pool.map(one, range(count)))


def while_held(engine, holder, waiter):
    """Run `waiter` in another thread while `holder(connection)` is done but not committed; its answer.

    The commit comes only once the other is seen waiting for a lock, so the order is certain and not a matter of luck.
    """
    with ThreadPoolExecutor(1) as pool:
        with engine.begin() as connection:
            holder(connection)
            answer = pool.submit(waiter)
            deadline = time.monotonic() + 10
            while not rows(engine, "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"):
                assert not answer.done(), "the second did not wait for the first"
                assert time.monotonic() < deadline
                time.sleep(0.01)
        return answer.result(timeout=10)


def test_workers_that_start_together_do_not_pass_the_cap(board):
    for each in AGENTS:
        board.queue(each["id"])
    started = together(6, lambda _: board.next(Limits(concurrent_runs=2, waiting_plans=9)))
    assert len([run for run in started if run]) == 2
    assert rows(board.engine, "SELECT count(*) FROM kompany.run") == [(2,)]


def test_workers_that_start_together_give_an_agent_one_run(board):
    for _ in range(4):
        board.queue("ann")
    assert len([run for run in together(4, lambda _: board.next()) if run]) == 1


def test_of_two_decisions_on_a_plan_one_passes(board):
    task_id, run = board.plan()
    confirmation, changes = PlanConfirmation(run_id=run.id), PlanChanges(run_id=run.id, note="shorter")

    def decide(number):
        if number % 2:
            return board.person(confirm_plan, task_id, confirmation).request
        return board.person(ask_changes, task_id, changes).request

    answers = Counter(together(6, decide))
    assert answers.pop(ErrorCode.WRONG_STATE) == 5
    assert list(answers) == [board.read(task_id).request]


def test_of_two_that_close_a_run_one_does(board):
    task_id = board.queue()
    run = board.next()
    assert sorted(together(4, lambda _: board.finish(run))) == [False, False, False, True]
    assert board.state(task_id)[0] == "awaiting_confirmation"
    assert [kind for kind, _ in events(board.engine)].count("tasks.run_finished") == 1


def test_a_stop_asked_just_before_the_run_ends_is_kept(board):
    task_id = board.queue()
    run = board.next()
    assert while_held(
        board.engine,
        lambda connection: stop_task(connection, board.org, task_id, board.owner, NOW),
        lambda: board.finish(run),
    )
    assert board.state(task_id) == ("stopped", "plan", "resume", "stopped_by_person")


def test_a_stop_asked_just_after_the_run_ends_stops_what_would_follow(board):
    task_id, plan = board.plan()
    board.person(confirm_plan, task_id, PlanConfirmation(run_id=plan.id))
    build = board.next()
    while_held(
        board.engine,
        lambda connection: finish_run(connection, build.id, Outcome.COMPLETED, NOW, result="built"),
        lambda: board.person(stop_task, task_id),
    )
    assert board.state(task_id) == ("stopped", "ship", "proceed", "stopped_by_person")


def test_a_stop_asked_while_the_run_starts_reaches_the_run(board):
    task_id = board.queue()
    while_held(
        board.engine, lambda connection: start_next(connection, ROOMY, NOW), lambda: board.person(stop_task, task_id)
    )
    assert rows(board.engine, "SELECT stop_code, outcome FROM kompany.run") == [("stopped_by_person", None)]


def test_a_task_stopped_while_the_queue_is_read_gives_its_place_to_the_next(board):
    stopped, following = board.queue("ann"), board.queue("bob")
    started = while_held(
        board.engine, lambda connection: stop_task(connection, board.org, stopped, board.owner, NOW), board.next
    )
    assert started.task_id == following
    assert board.state(stopped)[0] == "stopped"


def test_people_and_workers_that_act_at_random_neither_block_each_other_nor_break_a_rule(board):
    limits = Limits(concurrent_runs=3, waiting_plans=2)
    tasks = [board.queue(each["id"]) for each in AGENTS for _ in range(2)]

    def act(number):
        dice = random.Random(number)
        for _ in range(40):
            task_id = dice.choice(tasks)
            plan = board.read(task_id).plan_run_id or uuid4()
            moves = [
                lambda: board.next(limits),
                lambda: board.next(limits),
                lambda: end_one(dice),
                lambda: end_one(dice),
                lambda: board.person(stop_task, task_id),
                lambda: board.person(resume_task, task_id),
                lambda: board.person(retry_task, task_id),
                lambda: board.person(confirm_plan, task_id, PlanConfirmation(run_id=plan)),
                lambda: board.person(ask_changes, task_id, PlanChanges(run_id=plan, note="again")),
            ]
            try:
                dice.choice(moves)()
            except TaskError:
                pass
            assert rows(board.engine, "SELECT count(*) FROM kompany.run WHERE outcome IS NULL")[0][0] <= 3

    def end_one(dice):
        with board.engine.begin() as connection:
            going = connection.execute(text("SELECT id FROM kompany.run WHERE outcome IS NULL")).scalars().all()
            if going:
                outcome = dice.choice([Outcome.COMPLETED, Outcome.FAILED, Outcome.TIMED_OUT])
                values = {"result": "r"} if outcome is Outcome.COMPLETED else {"code": "boom"}
                finish_run(connection, dice.choice(going), outcome, board.at(), **values)

    together(6, act)
    working = rows(board.engine, "SELECT id FROM kompany.task WHERE state = 'working' ORDER BY id")
    assert working == rows(board.engine, "SELECT task_id FROM kompany.run WHERE outcome IS NULL ORDER BY task_id")
    assert rows(board.engine, "SELECT count(*) FROM kompany.run")[0][0] > len(tasks)


# The database is the last guarantee


@pytest.mark.parametrize(
    ("change", "constraint"),
    [
        ("UPDATE kompany.task SET state = 'done'", "check"),
        ("UPDATE kompany.task SET state = 'stopped'", "check"),
        ("UPDATE kompany.task SET code = 'boom'", "check"),
        ("UPDATE kompany.task SET note = 'x'", "check"),
        ("UPDATE kompany.task SET request = 'revise'", "check"),
        ("UPDATE kompany.task SET agent_id = 'bob'", "fkey"),
        ("UPDATE kompany.run SET outcome = 'completed', finished_at = now()", "check"),
        ("UPDATE kompany.run SET outcome = 'failed', finished_at = now()", "check"),
        ("UPDATE kompany.run SET outcome = 'stopped', code = 'boom', finished_at = now()", "check"),
        ("UPDATE kompany.run SET outcome = 'failed', code = 'boom'", "check"),
        ("UPDATE kompany.run SET result = 'r'", "check"),
        ("INSERT INTO kompany.run SELECT gen_random_uuid(), task_id, organization_id, agent_id, phase_id, "
         "statute_version, request, note, started_at FROM kompany.run", "run_one_per_agent"),
    ],
)
def test_the_database_refuses_what_makes_no_sense(engine, board, change, constraint):
    board.queue()
    board.next()
    with engine.connect() as connection, pytest.raises(IntegrityError) as error:
        connection.execute(text(change))
    assert constraint in error.value.orig.diag.constraint_name


def test_a_note_without_a_request_is_refused_too(engine, board):
    board.plan()
    with engine.connect() as connection, pytest.raises(IntegrityError):
        connection.execute(text("UPDATE kompany.task SET note = 'x'"))


@pytest.mark.parametrize(
    ("model", "field", "last", "beyond"),
    [
        (TaskDraft, "title", "t" * 200, "t" * 201),
        (TaskDraft, "title", "t", ""),
        (TaskDraft, "description", "d" * 20_000, "d" * 20_001),
        (PlanChanges, "note", "n" * 4000, "n" * 4001),
        (PlanChanges, "note", "n", ""),
    ],
)
def test_the_models_and_the_database_have_the_same_limits(engine, board, model, field, last, beyond):
    task_id, run = board.plan()
    board.person(ask_changes, task_id, PlanChanges(run_id=run.id, note="n"))
    others = {"title": "t", "agent_id": "ann"} if model is TaskDraft else {"run_id": run.id, "note": "n"}
    assert getattr(model(**others | {field: last}), field) == last
    with pytest.raises(ValidationError):
        model(**others | {field: beyond})
    write = text(f"UPDATE kompany.task SET {field} = :value")
    with engine.begin() as connection:
        connection.execute(write, {"value": last})
    with engine.connect() as connection, pytest.raises(IntegrityError):
        connection.execute(write, {"value": beyond})


def test_an_organization_that_goes_takes_its_tasks_and_runs(engine, board):
    board.plan()
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM kompany.organization"))
    assert rows(engine, "SELECT (SELECT count(*) FROM kompany.task), (SELECT count(*) FROM kompany.run)") == [(0, 0)]
