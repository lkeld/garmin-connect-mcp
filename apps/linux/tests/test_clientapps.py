import os
import signal

import pytest

from garmin_connect_mcp_app import clientapps
from garmin_connect_mcp_app.clientapps import AppProcess


def make_proc(root, pid, comm, argv, exe=None):
    directory = root / str(pid)
    directory.mkdir()
    (directory / 'comm').write_text(f'{comm}\n')
    (directory / 'cmdline').write_bytes(b'\0'.join(part.encode() for part in argv) + b'\0')
    if exe:
        os.symlink(exe, directory / 'exe')
    return directory


@pytest.fixture()
def proc(tmp_path):
    root = tmp_path / 'proc'
    root.mkdir()
    (root / 'self').mkdir()          # non-numeric entries are skipped
    make_proc(root, 4100, 'claude-desktop', ['/usr/lib/claude-desktop/claude-desktop', '--ozone-platform-hint=auto'],
              '/usr/lib/claude-desktop/claude-desktop')
    make_proc(root, 4101, 'claude-desktop', ['/usr/lib/claude-desktop/claude-desktop', '--type=zygote'])
    make_proc(root, 4102, 'claude-desktop', ['/usr/lib/claude-desktop/claude-desktop', '--type=renderer'])
    make_proc(root, 4200, 'bash', ['bash'])
    make_proc(root, 4300, 'sh', ['/bin/sh', '/usr/bin/claude-desktop'])   # not matched by argv[1]
    return root


def test_find_processes_matches_name_and_spots_the_main_process(proc):
    found = clientapps.find_processes('claude-desktop', proc)
    assert [process.pid for process in found] == [4100, 4101, 4102]
    assert [process.is_main for process in found] == [True, False, False]
    assert found[0].exe == '/usr/lib/claude-desktop/claude-desktop'
    assert clientapps.is_running('claude-desktop', proc)
    assert not clientapps.is_running('cursor', proc)
    assert clientapps.find_processes('claude-desktop', proc, uid=os.getuid() + 1) == []
    assert clientapps.find_processes('x', proc / 'missing') == []


def test_matches_by_argv0_or_executable(tmp_path):
    root = tmp_path / 'proc'
    root.mkdir()
    make_proc(root, 10, 'MainThread', ['/opt/Claude/claude-desktop'])
    make_proc(root, 11, 'electron', ['electron', 'app.asar'], '/usr/lib/claude-desktop/claude-desktop')
    assert [p.pid for p in clientapps.find_processes('claude-desktop', root)] == [10, 11]


def test_matches_electron_started_from_the_app_folder(tmp_path):
    root = tmp_path / 'proc'
    root.mkdir()
    make_proc(root, 20, 'electron', ['/usr/lib/claude-desktop/electron', '/usr/lib/claude-desktop/app.asar'],
              '/usr/lib/claude-desktop/electron')
    make_proc(root, 21, 'electron', ['/opt/Other/electron'], '/opt/Other/electron')
    make_proc(root, 22, 'garmin-connect-m', ['/usr/lib/garmin-connect-mcp/garmin-connect-mcp', 'serve'])
    assert [p.pid for p in clientapps.find_processes('claude-desktop', root)] == [20]


def test_quit_asks_only_the_main_process_politely(proc):
    killed = []

    def kill(pid, sig):
        killed.append((pid, sig))
        for child in list(proc.iterdir()):   # the app exits with its helpers
            if child.name.startswith('41'):
                for item in child.iterdir():
                    item.unlink()
                child.rmdir()

    main = clientapps.quit_app('claude-desktop', proc, timeout=2, kill=kill, sleep=lambda _s: None)
    assert killed == [(4100, signal.SIGTERM)]
    assert main.pid == 4100 and main.argv[1] == '--ozone-platform-hint=auto'
    assert clientapps.quit_app('claude-desktop', proc, timeout=1, kill=kill) is None   # not running


def test_quit_gives_up_without_force(proc):
    killed = []
    with pytest.raises(clientapps.RestartError) as info:
        clientapps.quit_app('claude-desktop', proc, timeout=0.3, kill=lambda pid, sig: killed.append(sig),
                            sleep=lambda _s: None)
    assert killed == [signal.SIGTERM]   # never SIGKILL
    assert 'Quit Claude from its menu' in str(info.value)


def test_request_quit_ignores_vanished_processes():
    def kill(pid, sig):
        raise ProcessLookupError

    assert clientapps.request_quit([AppProcess(1, 'claude-desktop', ('claude-desktop',), None)], kill) == []


def test_launch_command():
    seen = AppProcess(1, 'claude-desktop', ('/opt/Claude/claude-desktop', '--flag'), '/opt/Claude/claude-desktop')
    assert clientapps.launch_command('claude-desktop', seen, exists=lambda path: path == '/usr/bin/claude-desktop') == \
        ['/usr/bin/claude-desktop']
    assert clientapps.launch_command('claude-desktop', seen, exists=lambda path: path == '/opt/Claude/claude-desktop') == \
        ['/opt/Claude/claude-desktop', '--flag']
    assert clientapps.launch_command('claude-desktop', AppProcess(1, 'x', ('a', 'b'), None), exists=lambda p: False) == \
        ['a', 'b']
    assert clientapps.launch_command('claude-desktop', None, exists=lambda p: False) is None
    assert clientapps.launch_command('cursor') is None
    assert clientapps.can_restart('claude-desktop') and not clientapps.can_restart('cursor')


def test_clean_environment_drops_test_hooks():
    env = clientapps.clean_environment({'HOME': '/home/a', 'GARMIN_MCP_UI_AUTOTEST': 'full', 'PYTHONPATH': '/x',
                                        'GARMIN_MCP_ENGINE': '/e', 'GARMIN_MCP_HOME': '/h', 'DISPLAY': ':0'})
    assert env == {'HOME': '/home/a', 'GARMIN_MCP_HOME': '/h', 'DISPLAY': ':0'}


def test_spawn_detached(tmp_path):
    marker = tmp_path / 'started'
    assert clientapps.spawn_detached(['/bin/sh', '-c', f'touch {marker}'])
    assert not clientapps.spawn_detached([str(tmp_path / 'missing-binary')])
    for _ in range(100):
        if marker.exists():
            break
        import time
        time.sleep(0.05)
    assert marker.exists()
