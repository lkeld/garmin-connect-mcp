from garmin_connect_mcp_app import signin_policy as policy

ALLOWED = ['sso.garmin.com', 'static.garmin.com', 'www.google.com', '127.0.0.1:4567']
SERVICE = 'https://mobile.integration.garmin.com/gcm/ios'


def classify(uri, **kwargs):
    return policy.classify(uri, allowed_hosts=ALLOWED, service_url=SERVICE, **kwargs)


def test_ticket_fallback_from_service_url():
    assert policy.ticket_from(f'{SERVICE}?ticket=ST-0424242-fakeTicket-cas', SERVICE) == 'ST-0424242-fakeTicket-cas'
    assert policy.ticket_from(f'{SERVICE}/?ticket=ST-0424242-abc', SERVICE) == 'ST-0424242-abc'
    # Different host, scheme or path, or not a service ticket: ignored.
    assert policy.ticket_from('https://evil.example/gcm/ios?ticket=ST-0424242-abc', SERVICE) is None
    assert policy.ticket_from('http://mobile.integration.garmin.com/gcm/ios?ticket=ST-0424242-abc', SERVICE) is None
    assert policy.ticket_from(f'{SERVICE}/other?ticket=ST-0424242-abc', SERVICE) is None
    assert policy.ticket_from(f'{SERVICE}?ticket=TGT-123456', SERVICE) is None
    verdict = classify(f'{SERVICE}?ticket=ST-0424242-abc')
    assert verdict == policy.Verdict('ticket', 'ST-0424242-abc', SERVICE)


def test_allowed_hosts_load_in_the_window():
    assert classify('https://sso.garmin.com/mobile/sso/en_US/sign-in').kind == 'allow'
    assert classify('https://static.garmin.com/x.js').kind == 'allow'
    # Test mode: plain http only for the loopback fake Garmin.
    assert classify('http://127.0.0.1:4567/__garmin/sso.garmin.com/sign-in').kind == 'allow'
    assert not policy.host_allowed('http://sso.garmin.com/', ALLOWED)
    assert not policy.host_allowed('https://127.0.0.1:4568/', ALLOWED)
    assert classify('about:blank').kind == 'allow'


def test_links_elsewhere_open_in_the_browser():
    assert classify('https://www.garmin.com/privacy', user_initiated=True).kind == 'external'
    assert classify('mailto:help@garmin.com', user_initiated=True).kind == 'external'
    assert classify('https://support.garmin.com', new_window=True).kind == 'external'
    assert classify('javascript:alert(1)', user_initiated=True).kind == 'block'
    assert classify('file:///etc/passwd').kind == 'block'
    # A new window for an allowed host loads here instead.
    assert classify('https://sso.garmin.com/forgot', new_window=True).kind == 'load-here'
    assert classify('about:blank', new_window=True).kind == 'block'


def test_main_frame_guard():
    assert policy.main_frame_allowed('https://sso.garmin.com/x', ALLOWED)
    assert policy.main_frame_allowed(None, ALLOWED)
    assert not policy.main_frame_allowed('https://evil.example/', ALLOWED)
    assert not policy.main_frame_allowed('http://127.0.0.1:9999/', ALLOWED)


def test_events():
    assert policy.parse_event('{"eventType":"PAGE_LOAD","data":null}') == {'eventType': 'PAGE_LOAD', 'data': {}}
    assert policy.parse_event({'eventType': 'USER_EXIT'})['data'] == {}
    assert policy.parse_event('not json') is None
    assert policy.parse_event({'data': {}}) is None
    event = policy.parse_event({'eventType': 'COMMUNICATION', 'data': {'communication': {
        'type': 'ERROR', 'message': ' Invalid sign in. ', 'confirmationText': 'OK'}}})
    assert policy.communication_of(event) == ('Invalid sign in.', 'OK')
    event = policy.parse_event({'eventType': 'COMMUNICATION', 'data': {'communication': {'message': 'Hi'}}})
    assert policy.communication_of(event) == ('Hi', 'OK')
    assert policy.communication_of({'data': {'communication': {'message': ''}}}) is None
    assert policy.valid_ticket('ST-0424242-fakeTicket-cas')
    assert not policy.valid_ticket('ST-1') and not policy.valid_ticket(None) and not policy.valid_ticket('ST-12 34')
