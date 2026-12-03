import subprocess
from types import SimpleNamespace

from garmin_connect_mcp_app import updates
from garmin_connect_mcp_app.engine import EngineError

ALL_TOOLS = {'pkexec': '/usr/bin/pkexec', 'apt-get': '/usr/bin/apt-get', 'dnf': '/usr/bin/dnf',
             'zypper': '/usr/bin/zypper'}


def which_from(tools):
    return lambda name: tools.get(name)


def check(available=True, kind='deb', asset=True, version='1.1.0', notes='- Faster sign-in'):
    return {'currentVersion': '1.0.0', 'latestVersion': version if available else '1.0.0', 'available': available,
            'installKind': kind, 'notes': notes, 'howToUpdate': 'Run `garmin-connect-mcp update`.',
            'asset': {'key': 'linux-x64-deb', 'name': 'x.deb'} if asset else None}


def test_installer_commands():
    which = which_from(ALL_TOOLS)
    assert updates.installer_command('/home/a/x.deb', which) == [
        '/usr/bin/pkexec', '/usr/bin/apt-get', '-o', 'DPkg::Lock::Timeout=120', 'install', '-y', '/home/a/x.deb']
    assert updates.installer_command('/home/a/x.rpm', which) == ['/usr/bin/pkexec', '/usr/bin/dnf', 'install', '-y',
                                                                 '/home/a/x.rpm']
    zypper_only = which_from({'pkexec': '/usr/bin/pkexec', 'zypper': '/usr/bin/zypper'})
    assert updates.installer_command('/x.rpm', zypper_only) == [
        '/usr/bin/pkexec', '/usr/bin/zypper', '--non-interactive', 'install', '--allow-unsigned-rpm', '/x.rpm']
    assert updates.installer_command('/x.deb', which_from({'apt-get': '/usr/bin/apt-get'})) is None  # no pkexec
    assert updates.installer_command('/x.rpm', which_from({'pkexec': '/usr/bin/pkexec'})) is None
    assert updates.installer_command('/x.tar.gz', which) is None


def test_install_failures():
    assert updates.install_failure(0) is None
    assert updates.install_failure(126) is None   # the user closed the password prompt
    assert 'administrator' in updates.install_failure(127)
    assert updates.install_failure(100, 'Reading package lists...\nE: Unable to locate package\n') == \
        "The package manager couldn't install the update (E: Unable to locate package)."


def test_banners():
    which = which_from(ALL_TOOLS)
    assert updates.available_banner(None) is None
    assert updates.available_banner(check(available=False), which=which) is None
    banner = updates.available_banner(check(), which=which)
    assert (banner.title, banner.button, banner.action, banner.notes, banner.version) == \
        ('Version 1.1.0 is available', 'Install Update', 'install', '- Faster sign-in', '1.1.0')
    assert updates.available_banner(check(), ready=True, which=which).title == 'Version 1.1.0 is ready to install'
    for not_in_app in (check(kind='standalone'), check(asset=False), check(kind='development')):
        assert updates.available_banner(not_in_app, which=which).action == 'how'
    assert updates.available_banner(check(), which=which_from({})).action == 'how'   # no pkexec
    installed = updates.installed_banner('1.1.0')
    assert (installed.button, installed.action) == ('Restart App', 'restart')
    assert 'Restart Claude' in installed.title
    assert updates.check_summary({'error': 'offline'}) == "Couldn't check for updates: offline"
    assert updates.check_summary(check()) == 'Version 1.1.0 is available'
    assert updates.check_summary(check(available=False)) == "You're up to date (1.0.0)"


def test_restart_argv_waits_for_this_process():
    argv = updates.restart_argv(4242, launcher='/usr/bin/garmin-connect-mcp-app', exists=lambda path: True)
    assert argv[:2] == ['/bin/sh', '-c'] and argv[3:] == ['4242', '/usr/bin/garmin-connect-mcp-app']
    argv = updates.restart_argv(1, exists=lambda path: False, python='/usr/bin/python3')
    assert argv[-3:] == ['/usr/bin/python3', '-m', 'garmin_connect_mcp_app']
    completed = subprocess.run(['/bin/sh', '-c', argv[2], '999999999', 'echo', 'restarted'], capture_output=True,
                               text=True, timeout=10)
    assert completed.stdout.strip() == 'restarted'


class FakeEngine:
    def __init__(self, responses):
        self.responses = responses
        self.calls = []

    def call(self, action, payload=None, callback=None):
        self.calls.append((action, payload))
        response = self.responses[action]
        if callable(response):
            response = response()
        if callback is not None:
            if isinstance(response, EngineError):
                callback(None, response)
            else:
                callback(response, None)


class Harness:
    def __init__(self, responses, returncode=0, output='', tools=ALL_TOOLS):
        self.engine = FakeEngine(responses)
        self.states = []
        self.notes = []
        self.commands = []

        def run(command, **kwargs):
            self.commands.append(command)
            return SimpleNamespace(returncode=returncode, stdout=output, stderr='')

        def background(work, done):
            try:
                result, error = work(), None
            except Exception as exc:  # noqa: BLE001 - mirrors run_in_background
                result, error = None, exc
            done(result, error)

        self.flow = updates.UpdateFlow(self.engine, background=background, on_change=self.states.append,
                                       notify=lambda kind, title, text: self.notes.append((kind, title, text)),
                                       which=which_from(tools), run=run)

    @property
    def banner(self):
        return self.flow.state


DOWNLOADED = {'path': '/home/a/.config/garmin-connect-mcp/updates/x.deb', 'version': '1.1.0', 'asset': 'linux-x64-deb',
              'verified': True}


def test_update_is_downloaded_in_the_background_then_installed_with_one_click():
    h = Harness({'check-update': check(), 'download-update': DOWNLOADED})
    h.flow.check_now()
    assert [call[0] for call in h.engine.calls] == ['check-update', 'download-update']
    assert h.engine.calls[0][1] == {'force': False}
    assert h.banner.title == 'Version 1.1.0 is ready to install' and h.banner.action == 'install'
    h.flow.on_banner_button()   # the one click
    assert h.commands == [['/usr/bin/pkexec', '/usr/bin/apt-get', '-o', 'DPkg::Lock::Timeout=120', 'install', '-y',
                           DOWNLOADED['path']]]
    assert h.banner.action == 'restart' and h.flow.installed_version == '1.1.0'
    assert [state.title.split(' ')[0] for state in h.states if state][-2:] == ['Installing', 'Version']
    h.flow.on_banner_button()
    assert h.notes[-1] == ('restart', '', '')
    h.flow.check_now(manual=True)
    assert h.notes[-1] == ('toast', '', 'Restart the app to finish updating')


def test_click_before_the_download_finishes_installs_when_it_arrives():
    pending = []
    h = Harness({'check-update': check(), 'download-update': DOWNLOADED})
    original = h.engine.call

    def deferred(action, payload=None, callback=None):
        if action == 'download-update':
            h.engine.calls.append((action, payload))
            pending.append(callback)
            return
        original(action, payload, callback)

    h.engine.call = deferred
    h.flow.check_now()
    assert h.banner.title == 'Version 1.1.0 is available'
    h.flow.on_banner_button()
    assert h.banner.title == 'Downloading version 1.1.0…' and h.banner.button is None
    assert len(pending) == 1   # no second download was started
    pending[0](DOWNLOADED, None)
    assert len(h.commands) == 1 and h.banner.action == 'restart'


def test_cancelled_password_prompt_keeps_the_update_ready():
    h = Harness({'check-update': check(), 'download-update': DOWNLOADED}, returncode=126)
    h.flow.check_now()
    h.flow.install()
    assert h.banner.title == 'Version 1.1.0 is ready to install'
    assert h.notes[-1] == ('toast', '', 'Update cancelled')
    assert h.flow.installed_version is None


def test_failed_install_shows_the_package_manager_error():
    h = Harness({'check-update': check(kind='rpm'), 'download-update': {**DOWNLOADED, 'path': '/tmp/x.rpm'}},
                returncode=1, output='Error: Transaction test error\n')
    h.flow.check_now()
    h.flow.install()
    kind, title, text = h.notes[-1]
    assert (kind, title) == ('error', "Couldn't install the update") and 'Transaction test error' in text
    assert h.commands[0][1] == '/usr/bin/dnf'
    assert h.banner.action == 'install'


def test_failed_background_download_retries_on_click():
    attempts = []

    def download():
        attempts.append(1)
        return EngineError('network', 'Download failed') if len(attempts) == 1 else DOWNLOADED

    h = Harness({'check-update': check(), 'download-update': download})
    h.flow.check_now()
    assert h.banner.title == 'Version 1.1.0 is available' and not h.notes   # silent in the background
    h.flow.install()
    assert len(attempts) == 2 and h.banner.action == 'restart'


def test_failed_download_after_click_is_reported():
    h = Harness({'check-update': check(), 'download-update': EngineError('checksum', 'The download is corrupted')})
    h.flow.check_now()
    h.flow.install()
    assert h.notes[-1] == ('error', "Couldn't download the update", 'The download is corrupted')
    assert h.banner.action == 'install'


def test_installs_the_app_cannot_update_get_instructions():
    h = Harness({'check-update': check(kind='standalone'), 'download-update': DOWNLOADED})
    h.flow.check_now()
    assert [call[0] for call in h.engine.calls] == ['check-update']   # nothing downloaded
    assert h.banner.action == 'how'
    h.flow.on_banner_button()
    assert h.notes[-1] == ('info', 'Version 1.1.0 is available', 'Run `garmin-connect-mcp update`.')


def test_no_update_hides_the_banner_and_manual_checks_report():
    h = Harness({'check-update': check(available=False), 'download-update': DOWNLOADED})
    h.flow.check_now(force=True, manual=True)
    assert h.engine.calls[0][1] == {'force': True}
    assert h.banner is None and h.notes[-1] == ('toast', '', "You're up to date (1.0.0)")
    h = Harness({'check-update': EngineError('network', 'offline'), 'download-update': DOWNLOADED})
    h.flow.check_now(manual=True)
    assert h.notes[-1] == ('toast', '', "Couldn't check for updates: offline")
    h.flow.check_now()   # automatic checks stay silent
    assert len(h.notes) == 1


def test_a_newer_release_replaces_a_downloaded_one():
    responses = {'check-update': check(), 'download-update': DOWNLOADED}
    h = Harness(responses)
    h.flow.check_now()
    responses['check-update'] = check(version='1.2.0')
    responses['download-update'] = {**DOWNLOADED, 'version': '1.2.0', 'path': '/tmp/y.deb'}
    h.flow.check_now(force=True)
    assert h.flow.download['version'] == '1.2.0'
    h.flow.install()
    assert h.commands[-1][-1] == '/tmp/y.deb'
