import subprocess
import sys
from pathlib import Path

from garmin_connect_mcp_app import APP_ID, config, main


def test_app_id_and_paths():
    assert APP_ID == 'io.github.lkeld.GarminConnectMCP'
    assert config.PACKAGED_ENGINE == '/usr/lib/garmin-connect-mcp/garmin-connect-mcp'
    assert config.PACKAGED_LAUNCHER == '/usr/bin/garmin-connect-mcp-app'
    for name in ('style.css', 'style-dark.css', 'style-hc.css'):
        assert (config.PACKAGE_DIR / name).is_file()
    icons = sorted(path.name for path in (config.ICONS_DIR / 'hicolor' / 'scalable' / 'actions').glob('*.svg'))
    assert icons == ['gcm-chat-symbolic.svg', 'gcm-check-round-symbolic.svg', 'gcm-shield-symbolic.svg',
                     'gcm-watch-symbolic.svg']


def test_version_is_stamped_or_from_package_json():
    version = config.app_version()
    assert version and version[0].isdigit()


def test_web_data_dirs(tmp_path):
    data, cache = config.web_data_dirs({'GARMIN_MCP_HOME': str(tmp_path)})
    assert (data, cache) == (tmp_path / 'app' / 'webkit-data', tmp_path / 'app' / 'webkit-cache')
    data, cache = config.web_data_dirs({'XDG_DATA_HOME': '/x/data', 'XDG_CACHE_HOME': '/x/cache'}, home=Path('/home/a'))
    assert (data, cache) == (Path('/x/data/garmin-connect-mcp/webkit'), Path('/x/cache/garmin-connect-mcp/webkit'))
    data, cache = config.web_data_dirs({}, home=Path('/home/a'))
    assert data == Path('/home/a/.local/share/garmin-connect-mcp/webkit')
    assert cache == Path('/home/a/.cache/garmin-connect-mcp/webkit')


def test_autotest_mode():
    assert config.autotest_mode({'GARMIN_MCP_UI_AUTOTEST': ' SignIn '}) == 'signin'
    assert config.autotest_mode({}) is None


def test_cli_without_gtk():
    assert main.main(['--background-update']) == 0
    args = main.parse_args(['--screenshot', '/tmp/shots', '--debug'])
    assert args.screenshot == '/tmp/shots' and args.debug
    app_path = str(config.PACKAGE_DIR.parent)
    out = subprocess.run([sys.executable, '-c', 'import sys; sys.path.insert(0, sys.argv[1]); '
                          'from garmin_connect_mcp_app.main import main; sys.exit(main(sys.argv[2:]))',
                          app_path, '--version'], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0 and out.stdout.startswith('garmin-connect-mcp-app ')
    out = subprocess.run([sys.executable, '-m', 'garmin_connect_mcp_app', '--help'], capture_output=True, text=True,
                         timeout=30, cwd=app_path)
    assert out.returncode == 0 and 'GARMIN_MCP_UI_AUTOTEST' in out.stdout and '--screenshot' in out.stdout
    assert '--background-update' not in out.stdout
