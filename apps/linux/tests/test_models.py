from garmin_connect_mcp_app import models


def client(**overrides):
    base = {'id': 'cursor', 'name': 'Cursor', 'tier': 1, 'installed': True, 'configured': False, 'upToDate': False,
            'restart': 'automatic', 'restartHint': 'Cursor picks up the change.', 'error': None}
    base.update(overrides)
    return base


def status(connected=True, reauth=False, onboarded=True, region='global', overridden=()):
    return {
        'version': '1.0.0',
        'account': {'connected': connected, 'needsReauth': reauth, 'reauthReason': 'Expired' if reauth else None,
                    'account': {'fullName': 'Test Runner', 'displayName': 'runner42', 'region': region} if connected else None},
        'settings': {'permissions': 'full', 'region': region, 'onboardingCompleted': onboarded},
        'overriddenSettings': list(overridden),
    }


def test_spec_copy_is_exact():
    assert models.WELCOME_TITLE == 'Bring your Garmin data to your AI'
    assert models.SIGN_IN_BODY == "You'll sign in on Garmin's own page. Two-step verification works as usual."
    assert models.FOOTNOTE == 'Unofficial app · not affiliated with Garmin'
    assert [p.title for p in models.PERMISSIONS] == ['View only', 'View and make changes', 'Full access']
    assert [p.level for p in models.PERMISSIONS if p.recommended] == ['write'] == [models.DEFAULT_PERMISSION]
    assert models.TRY_ASKING == ('How did I sleep last night?', "How's my training load this week?",
                                 'Create a 5 × 1 km interval run for Thursday', 'Log 500 ml of water')
    assert models.CLAUDE_RESTART_HEADING == 'Restart Claude now?'
    assert models.CLAUDE_RESTART_BODY.startswith('Claude needs to restart to load Garmin.')


def test_account_helpers():
    s = status()
    assert models.is_connected(s) and not models.needs_reauth(s)
    assert models.account_name(models.account_info(s)) == 'Test Runner'
    assert models.account_name({'displayName': 'runner42'}) == 'runner42'
    assert models.account_name(None) == 'Garmin user'
    assert models.signed_in_text(models.account_info(s)) == 'Signed in as Test Runner'
    assert models.account_subtitle({'region': 'china'}) == 'Garmin Connect · China'
    assert models.account_subtitle(None, 'global') == 'Garmin Connect · International'
    assert models.initials('Test Runner') == 'TR'
    assert models.initials('Ana María de la Cruz') == 'AC'
    assert models.initials('') == 'G'
    assert models.account_region(status(region='china')) == 'china'
    assert models.account_region({'settings': {'region': 'china'}}) == 'china'
    assert models.account_region(None) == 'global'
    assert models.reauth_reason(status(reauth=True)) == 'Expired'


def test_onboarding_routing():
    assert not models.onboarding_needed(status())
    assert models.onboarding_needed(status(connected=False))
    assert models.onboarding_needed(status(onboarded=False))
    assert models.onboarding_start(status(connected=False, onboarded=False)) == 'welcome'
    # Returning user whose account is gone: straight to sign-in.
    assert models.onboarding_start(status(connected=False, onboarded=True)) == 'sign-in'
    # Signed in but never finished the wizard: continue at Permissions.
    assert models.onboarding_start(status(connected=True, onboarded=False)) == 'permissions'


def test_permissions_and_regions():
    assert models.permission_level(status()) == 'full'
    assert models.permission_level({'permissions': 'read'}) == 'read'
    assert models.permission_level({'permissions': 'bogus'}) == 'write'
    assert models.permissions_locked(status(overridden=['permissions']))
    assert not models.permissions_locked(status())
    assert models.permission_title('read') == 'View only'
    assert [models.region_at(i) for i in range(3)] == ['global', 'china', 'global']
    assert models.region_index('china') == 1 and models.region_index(None) == 0
    assert models.region_label('china') == 'China' and models.region_label(None) == 'International'


def test_mfa_prompt_and_error_actions():
    assert models.mfa_prompt('email') == 'Enter the code Garmin sent you (email)'
    assert models.mfa_prompt('sms') == 'Enter the code Garmin sent you (SMS)'
    assert models.mfa_prompt('totp') == 'Enter the code Garmin sent you (app)'
    assert models.mfa_prompt(None) == 'Enter the code Garmin sent you'
    assert models.sign_in_error_action('captcha_required', 'password') == models.ErrorAction('web', 'Sign in with Garmin')
    assert models.sign_in_error_action('invalid_ticket', 'web').kind == 'web'
    assert models.sign_in_error_action('invalid_mfa', 'password').kind == 'mfa'
    assert models.sign_in_error_action('mfa_expired', 'password').kind == 'password'
    assert models.sign_in_error_action('invalid_credentials', 'password').kind == 'password'
    assert models.sign_in_error_action('network', 'web').kind == 'retry'


def test_client_states():
    view = models.client_view(client())
    assert (view.state, view.subtitle, view.action, view.action_label, view.tone) == \
        ('available', 'Not connected', 'connect', 'Connect', None)
    view = models.client_view(client(configured=True, upToDate=True))
    assert (view.state, view.subtitle, view.action, view.tone) == ('connected', 'Connected', None, 'success')
    assert view.connected
    view = models.client_view(client(configured=True, upToDate=False))
    assert (view.state, view.action, view.tone) == ('repair', 'repair', 'warning')
    view = models.client_view(client(configured=True, error='The settings file has a syntax error'))
    assert (view.state, view.subtitle, view.action, view.tone) == \
        ('error', 'The settings file has a syntax error', None, 'error')


def test_restart_hint_is_always_shown_after_connecting():
    for restart in ('automatic', 'session', 'refresh'):
        view = models.client_view(client(configured=True, upToDate=True, restart=restart, restartHint='Do the thing.'),
                                  just_connected=True)
        assert view.subtitle == 'Connected · Do the thing.'
        assert view.tone == 'success'
    claude = client(id='claude-desktop', name='Claude Desktop', configured=True, upToDate=True, restart='required',
                    restartHint='Quit Claude completely and open it again.')
    view = models.client_view(claude, just_connected=True)
    assert view.subtitle == ('Connected · Restart Claude Desktop to finish. '
                             'Quit Claude completely and open it again.')
    assert view.tone == 'warning'
    view = models.client_view(claude, just_connected=True, restarted=True)
    assert view.subtitle == 'Claude Desktop reopened with Garmin connected'
    assert models.restart_text(client(restartHint='')) == 'Connected'


def test_visible_clients_and_tiers():
    clients = [
        client(id='a', tier=2), client(id='b'), client(id='c', installed=False),
        client(id='d', installed=False, configured=True), client(id='e', tier='x'),
    ]
    assert [c['id'] for c in models.visible_clients(clients, 'onboarding')] == ['b', 'e', 'a']
    # The main window keeps configured apps that are no longer detected, so Garmin can be removed.
    assert [c['id'] for c in models.visible_clients(clients, 'main')] == ['b', 'd', 'e', 'a']
    tier1, tier2 = models.split_tiers(models.visible_clients(clients, 'main'))
    assert [c['id'] for c in tier1] == ['b', 'd', 'e'] and [c['id'] for c in tier2] == ['a']


def test_success_and_continue_copy():
    assert models.join_names(['Claude Desktop']) == 'Claude Desktop'
    assert models.join_names(['A', 'B', 'C']) == 'A, B and C'
    assert models.success_body(['Claude Desktop', 'Cursor']) == 'Garmin is ready in Claude Desktop and Cursor.'
    assert models.success_body([]).startswith('Garmin is ready.')
    assert models.continue_label([client()]) == 'Skip for now'
    assert models.continue_label([client(configured=True)]) == 'Continue'
    assert models.connected_names([client(configured=True), client(name='X')]) == ['Cursor']


def test_manual_config_and_test_summary():
    config = {'config': {'mcpServers': {'garmin': {'command': '/usr/lib/garmin-connect-mcp/garmin-connect-mcp',
                                                   'args': ['serve']}}}}
    text = models.manual_config_text(config)
    assert '"mcpServers"' in text and '"serve"' in text and text.startswith('{\n  ')
    summary = {'latencyMs': 412.7, 'lastActivity': {'name': 'Morning Run', 'distanceKm': 10.01}}
    assert models.test_summary(summary) == 'Garmin responded in 412 ms · Last activity: Morning Run, 10.0 km'
    assert models.test_summary({'latencyMs': 90, 'lastActivity': {'name': 'Yoga', 'distanceKm': 0}}) == \
        'Garmin responded in 90 ms · Last activity: Yoga'
    assert models.test_summary({}) == 'Garmin responded'


def test_notes_markup_escapes_and_formats():
    notes = '- **Mac app**: signed & notarized\n\n- Use `garmin-connect-mcp update` <now>\nPlain line'
    assert models.notes_markup(notes) == (
        '•  <b>Mac app</b>: signed &amp; notarized\n'
        '•  Use <tt>garmin-connect-mcp update</tt> &lt;now&gt;\n'
        'Plain line')
    assert models.notes_markup(None) == ''
