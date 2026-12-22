"""Independent read-only watchdog. No dependency install, credentials or write operations."""
import datetime,importlib.util,json,pathlib,re,sys,urllib.request
spec=importlib.util.spec_from_file_location('publisher',pathlib.Path(__file__).with_name('publish-horizon.py'))
publisher=importlib.util.module_from_spec(spec);spec.loader.exec_module(publisher)
URL='https://raw.githubusercontent.com/alanscott1uk-dev/regpilot-ai./regpilot-public-feed/horizon.json'
# Independent baseline for the pinned public source list. A catalogue change
# requires a reviewed baseline update instead of silently shrinking coverage.
MANIFEST='ba959d11faff20c4ed9dbc03bed637d8ebb88fb6a7a87322cec3bed470ce262f'
MODES='TTTTTTMMTTTTTTTTTTTTTTTTTTMTTTTTTTTTTTTTTTTTTTTTTTT'
def text_health(data):
    receipts=[s.split('|') for s in data['limitations'] if s.startswith('Catalogue coverage v1|')]
    notes=[s for s in data['limitations'] if s.startswith('Catalogue text check · ')]
    if len(receipts)!=1 or len(receipts[0])!=6 or len(notes)!=1 or not data.get('pipeline'):
        return 'unknown'
    _,stamp,run,commit,manifest,codes=receipts[0]
    if (not run or not commit or run!=data['runId'] or commit!=data['codeCommit']
            or manifest!=MANIFEST or codes.replace('D','T').replace('X','T')!=MODES):
        return 'unknown'
    try:
        check=datetime.datetime.fromisoformat(stamp.replace('Z','+00:00'))
        elapsed=(datetime.datetime.fromisoformat(data['generatedAt'].replace('Z','+00:00'))-check).total_seconds()
        age=(datetime.datetime.now(datetime.timezone.utc)-check).total_seconds()
    except (ValueError,TypeError):
        return 'unknown'
    if not 0<=elapsed<=720 or age<0:
        return 'unknown'
    if age>10800:
        return 'stale'
    automatic=len(codes)-codes.count('M')
    title=f"Catalogue text check · {codes.count('T')} of {automatic} automatic texts retrieved · {codes.count('M')} manual."
    if not automatic or not notes[0].startswith(title):
        return 'unknown'
    if 'D' in codes or 'X' in codes:
        return 'partial'
    return 'current' if title==notes[0] else 'unknown'

def inspect(data):
    publisher.validate(data,max_age_hours=3)
    unavailable=sum(f['state']=='unavailable' for f in data['feeds'])
    result={'state':'degraded' if unavailable else 'limited' if any(f['state']=='limited' for f in data['feeds']) or data.get('pipeline',{}).get('retentionLimited') else 'current','generatedAt':data['generatedAt'],'publications':len(data['items']),'unavailable':unavailable}
    result['texts']=text_health(data)
    return result
if __name__=='__main__':
    try:
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self,*args,**kwargs):return None
        with urllib.request.build_opener(NoRedirect).open(URL,timeout=20) as response:
            raw=response.read(4_000_001);assert len(raw)<=4_000_000
        result=inspect(json.loads(raw));print(json.dumps(result));sys.exit(0 if result['state']=='current' and result['texts']=='current' else 1)
    except Exception:
        print('Public horizon watchdog: unavailable, invalid or older than three hours');sys.exit(1)
