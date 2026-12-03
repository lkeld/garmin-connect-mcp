import os
from pathlib import Path
from types import SimpleNamespace

from garmin_connect_mcp_app import background, clientapps, config, main, models
from garmin_connect_mcp_app.background import TIMER, BackgroundAgent


class FakeSystemctl:
    """`systemctl --user …` with an enabled flag; `manager=False` means no user manager in this session."""

    def __init__(self, enabled=False, manager=True):
        self.enabled = enabled
        self.manager = manager
        self.calls = []

    def __call__(self, command, **kwargs):
        args = command[2:]
        self.calls.append(args)
        if not self.manager:
            return SimpleNamespace(returncode=1, stdout='', stderr='Failed to connect to bus')
        if args[0] == 'show-environment':
            return SimpleNamespace(returncode=0, stdout='HOME=/home/a\n', stderr='')
        if args[0] == 'is-enabled':
            state = 'enabled' if self.enabled else 'disabled'
            return SimpleNamespace(returncode=0 if self.enabled else 1, stdout=f'{state}\n', stderr='')
        if args[0] in ('enable', 'disable'):
            assert args[1:] == ['--now', TIMER]
            self.enabled = args[0] == 'enable'
            return SimpleNamespace(returncode=0, stdout='', stderr='')
        raise AssertionError(args)


def agent(tmp_path, systemctl, installed=True, have_systemctl=True):
    units = tmp_path / 'units'
    units.mkdir(exist_ok=True)
    if installed:
        (units / TIMER).write_text('[Timer]\n')
    return BackgroundAgent(run=systemctl, which=lambda name: '/usr/bin/systemctl' if have_systemctl else None,
                           state_dir=tmp_path / 'state', unit_dirs=(str(units),))


def test_turned_on_when_setup_finishes_and_on_every_launch(tmp_path):
    systemctl = FakeSystemctl()
    a = agent(tmp_path, systemctl)
    assert a.available() and not a.is_on()
    assert a.ensure_registered() is True
    assert ['enable', '--now', TIMER] in systemctl.calls
    calls = len(systemctl.calls)
    assert a.ensure_registered() is True   # already on: nothing to do
    assert ['enable', '--now', TIMER] not in systemctl.calls[calls:]


def test_switching_it_off_sticks(tmp_path):
    systemctl = FakeSystemctl(enabled=True)
    a = agent(tmp_path, systemctl)
    assert a.set_on(False) is False
    assert (tmp_path / 'state' / background.OFF_MARKER).exists()
    assert a.ensure_registered() is False and not systemctl.enabled   # a later launch leaves it off
    assert a.set_on(True) is True
    assert not (tmp_path / 'state' / background.OFF_MARKER).exists() and systemctl.enabled


def test_unregister_does_not_record_a_choice(tmp_path):
    systemctl = FakeSystemctl(enabled=True)
    a = agent(tmp_path, systemctl)
    a.unregister()
    assert not systemctl.enabled and not a.turned_off


def test_unavailable_without_units_systemctl_or_user_manager(tmp_path):
    for kwargs, manager in (({'installed': False}, True), ({'have_systemctl': False}, True), ({}, False)):
        systemctl = FakeSystemctl(manager=manager)
        a = agent(tmp_path, systemctl, **kwargs)
        assert not a.available() and a.ensure_registered() is False and a.set_on(True) is False
        assert not any(call[0] in ('enable', 'disable') for call in systemctl.calls)


def test_systemctl_failures_are_not_fatal(tmp_path):
    def broken(command, **kwargs):
        raise OSError('no')

    a = agent(tmp_path, broken)
    assert not a.available() and not a.is_on() and a.ensure_registered() is False


def test_register_flags_exit_quietly_without_systemd():
    assert main.main(['--register-background-agent']) == 0
    assert main.main(['--unregister-background-agent']) == 0


def test_app_state_dir():
    assert config.app_state_dir({'GARMIN_MCP_HOME': '/tmp/g'}) == Path('/tmp/g/app')
    assert config.app_state_dir({'XDG_STATE_HOME': '/x/state'}) == Path('/x/state/garmin-connect-mcp')
    assert config.app_state_dir({}, home=Path('/home/a')) == Path('/home/a/.local/state/garmin-connect-mcp')


def make_proc(root, pid, argv, exe):
    directory = root / str(pid)
    directory.mkdir()
    (directory / 'cmdline').write_bytes(b'\0'.join(part.encode() for part in argv) + b'\0')
    os.symlink(exe, directory / 'exe')


def test_stale_engines_are_helpers_whose_binary_was_replaced(tmp_path):
    engine = '/usr/lib/garmin-connect-mcp/garmin-connect-mcp'
    root = tmp_path / 'proc'
    root.mkdir()
    make_proc(root, 300, [engine, 'serve'], f'{engine} (deleted)')          # started before the update
    make_proc(root, 301, [engine, 'serve'], engine)                         # already the new version
    make_proc(root, 302, [engine, 'app', 'status'], f'{engine} (deleted)')  # not an AI app's helper
    make_proc(root, 303, ['/other/tool', 'serve'], '/other/tool (deleted)')
    assert clientapps.stale_engines(engine, root) == [300]
    assert clientapps.stale_engines(engine, root, uid=os.getuid() + 1) == []
    assert clientapps.stale_engines(engine, root / 'missing') == []


def test_finish_update_copy():
    assert models.finish_update_body('1.1.0') == ('Garmin Connect MCP 1.1.0 is installed, but your AI app is still '
                                                  'using the previous version until it restarts.')
    assert models.finish_update_body(None).startswith('The update is installed')
