"""Read-only public checks. No dispatcher or receipt endpoint is invoked."""
import concurrent.futures
import datetime
import hashlib
import json
import urllib.request


def get(url):
    with urllib.request.urlopen(url, timeout=15) as response:
        return response.status, response.read()


def dns(host):
    status, data = get('https://dns.google/resolve?name=' + host + '&type=A')
    value = json.loads(data)
    return {'http_status': status, 'status': value['Status'],
            'answers': len(value.get('Answer', []))}


def page(path):
    status, data = get('https://fiches.ecurie-initial.com' + path)
    return {'status': status, 'sha256': hashlib.sha256(data).hexdigest(),
            'git_blob_sha': hashlib.sha1(b'blob ' + str(len(data)).encode() + b'\0' + data).hexdigest()}


jobs = [('dns', h, lambda h=h: dns(h)) for h in
        ['fiches.ecurie-initial.com', 'yeecwaaizmvrhwobukfa.supabase.co']]
jobs += [('http', p, lambda p=p: page(p)) for p in ['/application/', '/application/sw.js']]
result = {'observed_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
          'dns': {}, 'http': {}, 'errors': {}}
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
    futures = [(kind, key, executor.submit(fn)) for kind, key, fn in jobs]
    for kind, key, future in futures:
        try:
            result[kind][key] = future.result()
        except Exception as error:
            result['errors'][kind + ':' + key] = type(error).__name__ + ': ' + str(error)
print(json.dumps(result))
