"""CMS publish hook: standard library only. Never sends social posts directly."""
import argparse, hashlib, hmac, json, os, time, urllib.request, urllib.error
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None
parser = argparse.ArgumentParser()
parser.add_argument('url', help='Public article URL')
parser.add_argument('--event-id', required=True, help='Stable CMS publication ID; reuse on retry')
args = parser.parse_args()
body = json.dumps({'eventId': args.event_id, 'sourceId': os.environ['PRESSPELL_SOURCE_ID'], 'url': args.url}, separators=(',', ':'), ensure_ascii=False).encode()
timestamp = str(int(time.time()))
signature = hmac.new(os.environ['PRESSPELL_WEBHOOK_SECRET'].encode(), timestamp.encode() + b'.' + body, hashlib.sha256).hexdigest()
request = urllib.request.Request(os.environ['PRESSPELL_WEBHOOK_URL'], data=body, headers={'Content-Type': 'application/json', 'X-Presspell-Timestamp': timestamp, 'X-Presspell-Signature': 'sha256=' + signature}, method='POST')
try:
    with urllib.request.build_opener(NoRedirect).open(request, timeout=15) as response:
        print(response.status, response.read(16384).decode())
except urllib.error.HTTPError as error:
    print('Webhook rejected:', error.code)
    raise SystemExit(1)
