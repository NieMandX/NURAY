"""Bounded shared offsets for the Greenwich site alternatives."""
import base64
import json
from concurrent.futures import ThreadPoolExecutor
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ORIGIN = 'https://niemandx.github.io'
BASE = 'https://storage.yandexcloud.net/nuray-greenwich-positions-niemandx/v1/'
KEYS = ('b2', 'b21', 'b22', 'b22a')


def reply(status, data):
    return {'statusCode': status, 'body': json.dumps(data), 'headers': {
        'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store',
        'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff'}}


def valid(offset):
    return (isinstance(offset, list) and len(offset) == 2 and
            all(type(n) in (float, int) and -30 <= n <= 30 for n in offset))


def handler(event, context):
    headers = {k.lower(): v for k, v in (event.get('headers') or {}).items()}
    method = event.get('httpMethod')
    if headers.get('origin') != ORIGIN:
        return reply(403, 'origin')
    if method == 'OPTIONS':
        return reply(200, {})
    if method not in ('GET', 'POST'):
        return reply(405, 'method')

    def store(key, offset=None):
        for attempt in range(3):
            try:
                return transfer(key, offset)
            except OSError as exc:
                if attempt == 2 or getattr(exc, 'code', 500) < 500:
                    raise

    def transfer(key, offset):
        auth = 'Bearer ' + context.token['access_token']
        body = None if offset is None else json.dumps(offset).encode()
        req = Request(BASE + key + '.json', data=body, method='GET' if body is None else 'PUT',
                      headers={'Authorization': auth, 'Content-Type': 'application/json'})
        try:
            with urlopen(req, timeout=2) as response:
                if body is not None:
                    return offset
                result = json.loads(response.read(256))
                if not valid(result):
                    raise ValueError('invalid stored offset')
                return result
        except HTTPError as exc:
            if exc.code == 404 and body is None:
                return None
            raise

    if method == 'POST':
        try:
            raw = event.get('body') or ''
            if len(raw) > 512:
                return reply(413, 'size')
            data = json.loads(base64.b64decode(raw) if event.get('isBase64Encoded') else raw)
            if not isinstance(data, dict) or set(data) != {'key', 'offset'}:
                return reply(400, 'fields')
            key, offset = data['key'], data['offset']
            if key not in KEYS or not valid(offset):
                return reply(400, 'offset')
        except (ValueError, TypeError):
            return reply(400, 'json')
    try:
        if method == 'POST':
            return reply(200, {key: store(key, offset)})
        with ThreadPoolExecutor(max_workers=len(KEYS)) as pool:
            return reply(200, dict(zip(KEYS, pool.map(store, KEYS))))
    except (OSError, ValueError, KeyError) as exc:
        print('Storage error', type(exc).__name__, getattr(exc, 'code', None))
        return reply(503, 'storage')
