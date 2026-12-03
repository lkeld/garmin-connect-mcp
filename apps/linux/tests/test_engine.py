import json
import logging
import os
import stat
import sys
import textwrap

import pytest

from garmin_connect_mcp_app import engine
from garmin_connect_mcp_app.engine import EngineClient, EngineError, locate_engine, parse_response

FAKE_ENGINE = textwrap.dedent('''\
    #!{python}
    # Stands in for `garmin-connect-mcp app <action>` (one JSON object in, one JSON line out).
    import json, sys, time
    action = sys.argv[2]
    raw = sys.stdin.read()
    payload = json.loads(raw) if raw else None
    if action == 'crash':
        sys.stderr.write('Segmentation fault\\n'); sys.exit(139)
    if action == 'slow':
        time.sleep(5)
    if action == 'chatty':
        print('Bun v1.3 warning: something')
    if action == 'login-password':
        print(json.dumps({{'ok': False, 'error': {{'code': 'invalid_credentials', 'message': 'Wrong password.'}}}}))
        sys.exit(0)
    print(json.dumps({{'ok': True, 'result': {{'action': action, 'args': sys.argv[1:], 'payload': payload}}}}))
''')


@pytest.fixture()
def fake_engine(tmp_path):
    path = tmp_path / 'garmin-connect-mcp'
    path.write_text(FAKE_ENGINE.format(python=sys.executable))
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return str(path)


def sync_dispatch(function, *args):
    function(*args)


def test_parse_response():
    assert parse_response(b'{"ok":true,"result":{"a":1}}\n', 0) == {'a': 1}
    assert parse_response('noise\n{"ok":true,"result":[1]}\n', 0) == [1]
    with pytest.raises(EngineError) as info:
        parse_response(b'{"ok":false,"error":{"code":"invalid_mfa","message":"Wrong code"}}', 0)
    assert (info.value.code, info.value.message) == ('invalid_mfa', 'Wrong code')
    with pytest.raises(EngineError) as info:
        parse_response(b'', 1, b'boom')
    assert info.value.code == 'engine_crashed' and info.value.details == 'boom'
    with pytest.raises(EngineError) as info:
        parse_response(b'not json', 0)
    assert info.value.code == 'engine_invalid_output'


def test_locate_engine_order(tmp_path):
    assert locate_engine({'GARMIN_MCP_ENGINE': '/opt/x/engine'}) == '/opt/x/engine'
    assert locate_engine({}, which=lambda name: None, is_executable=lambda path: path == engine.PACKAGED_ENGINE) == \
        '/usr/lib/garmin-connect-mcp/garmin-connect-mcp'
    assert locate_engine({}, which=lambda name: f'/usr/local/bin/{name}', is_executable=lambda path: False) == \
        '/usr/local/bin/garmin-connect-mcp'
    assert locate_engine({}, which=lambda name: None, is_executable=lambda path: False) is None


def test_run_sends_json_on_stdin(fake_engine):
    client = EngineClient(fake_engine, dispatch=sync_dispatch)
    result = client.run('set-settings', {'permissions': 'read'})
    assert result == {'action': 'set-settings', 'args': ['app', 'set-settings'], 'payload': {'permissions': 'read'}}
    assert client.run('status')['payload'] is None
    assert client.run('chatty')['action'] == 'chatty'   # stray output before the JSON line is ignored


def test_errors_are_user_presentable(fake_engine, tmp_path):
    client = EngineClient(fake_engine, dispatch=sync_dispatch)
    with pytest.raises(EngineError) as info:
        client.run('login-password', {'email': 'a@b.c', 'password': 'hunter2'})
    assert info.value.code == 'invalid_credentials'
    with pytest.raises(EngineError) as info:
        client.run('crash')
    assert info.value.code == 'engine_crashed' and info.value.message == engine.GENERIC_MESSAGE
    with pytest.raises(EngineError) as info:
        client.run('slow', timeout=0.5)
    assert info.value.code == 'timeout'
    with pytest.raises(EngineError) as info:
        EngineClient(str(tmp_path / 'missing')).run('status')
    assert info.value.code == 'engine_missing'
    with pytest.raises(EngineError) as info:
        EngineClient('').run('status')
    assert info.value.code == 'engine_missing'
    not_executable = tmp_path / 'not-executable'
    not_executable.write_text('#!/bin/sh\n')
    with pytest.raises(EngineError) as info:
        EngineClient(str(not_executable)).run('status')
    assert info.value.code == 'engine_missing'


def test_passwords_never_reach_the_log(fake_engine, caplog):
    caplog.set_level(logging.DEBUG)
    client = EngineClient(fake_engine, dispatch=sync_dispatch)
    with pytest.raises(EngineError):
        client.run('login-password', {'email': 'runner@example.com', 'password': 'hunter2-secret'})
    client.run('login-mfa', {'challenge': 'c' * 20, 'code': '987654'})
    text = caplog.text
    assert 'hunter2-secret' not in text and 'runner@example.com' not in text and '987654' not in text
    assert repr(EngineError('x', 'y')) == "EngineError('x', 'y')"


def test_call_delivers_on_the_dispatcher(fake_engine):
    results = []
    client = EngineClient(fake_engine, dispatch=sync_dispatch)
    client.call('status', None, lambda result, error: results.append((result, error))).join(10)
    client.call('crash', None, lambda result, error: results.append((result, error))).join(10)
    assert results[0][0]['action'] == 'status' and results[0][1] is None
    assert results[1][0] is None and results[1][1].code == 'engine_crashed'


def test_closed_client_drops_late_results(fake_engine):
    results = []
    client = EngineClient(fake_engine, dispatch=sync_dispatch)
    thread = client.call('slow', None, lambda result, error: results.append(error))
    client.close()
    thread.join(10)
    assert results == []


def test_run_in_background_reports_exceptions():
    seen = []

    def work():
        raise ValueError('bad')

    engine.run_in_background(work, lambda result, error: seen.append((result, type(error))), sync_dispatch).join(5)
    assert seen == [(None, ValueError)]


def test_engine_env_override(fake_engine, monkeypatch):
    monkeypatch.setenv('GARMIN_MCP_ENGINE', fake_engine)
    assert EngineClient(dispatch=sync_dispatch).run('status')['action'] == 'status'
    assert os.access(fake_engine, os.X_OK)
    assert json.dumps(EngineClient(dispatch=sync_dispatch).run('status', {'x': 1})['payload']) == '{"x": 1}'
