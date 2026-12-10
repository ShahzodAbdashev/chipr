import logging

import pytest


def pytest_configure(config):
    config.addinivalue_line("markers", "logged_errors(*prefixes): the test expects ERROR logs starting with these")


@pytest.fixture(autouse=True)
def no_swallowed_errors(request, caplog):
    """The pipeline catches step failures and logs them (the draft still renders), so a broken step would pass
    every test. Any ERROR log from app code fails the test unless @pytest.mark.logged_errors names it."""
    caplog.set_level(logging.ERROR, logger="app")
    yield
    marker = request.node.get_closest_marker("logged_errors")
    allowed = marker.args if marker else ()
    bad = [r for r in caplog.get_records("call")
           if r.levelno >= logging.ERROR and r.name.startswith("app") and not r.getMessage().startswith(allowed)]
    if bad:
        pytest.fail("unexpected ERROR log: " + "; ".join(f"{r.name}: {r.getMessage()}" for r in bad), pytrace=False)
