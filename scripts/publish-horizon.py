"""Publish public discovery metadata to one fixed data branch. No app or default-branch writes."""
import datetime, json, os, pathlib, re, sys, urllib.request, urllib.error, base64
REPOSITORY='alanscott1uk-dev/regpilot-ai.'
BRANCH='regpilot-public-feed'
PUBLISHERS={'mhra','home-office','hmrc','companies-house','business-trade','cma','environment-agency','defra','dwp','product-safety','dsit','dhsc'}
PREVIOUS_PUBLISHERS=PUBLISHERS|{'ukhsa','vmd','hse','us-fda'}
INSTRUMENTS={'uksi','ssi','wsi','nisr'}
UK_AND_FDA_PUBLISHERS=PREVIOUS_PUBLISHERS|INSTRUMENTS
ALL_PUBLISHERS=UK_AND_FDA_PUBLISHERS|{'eu-ema'}
PUBLISHER_GENERATIONS=(PUBLISHERS,PREVIOUS_PUBLISHERS,UK_AND_FDA_PUBLISHERS,ALL_PUBLISHERS)
def validate(data, expected_commit=None, max_age_hours=2):
    assert set(data)-{'pipeline'}=={'format','generatedAt','windowStart','codeCommit','runId','previousAvailable','feeds','items','limitations'}
    assert data['format']=='regpilot-horizon-v1'
    now=datetime.datetime.now(datetime.timezone.utc)
    def date(v):
        assert isinstance(v,str) and len(v)<=30
        d=datetime.datetime.fromisoformat(v.replace('Z','+00:00'))
        assert d.tzinfo and d<=now+datetime.timedelta(minutes=5)
        return d
    generated=date(data['generatedAt']);assert now-generated<datetime.timedelta(hours=max_age_hours)
    assert date(data['windowStart'])<=generated
    assert isinstance(data['previousAvailable'],bool)
    assert data['codeCommit'] is None or re.fullmatch('[a-f0-9]{40}',data['codeCommit'])
    if expected_commit: assert data['codeCommit']==expected_commit
    assert data['runId'] is None or re.fullmatch('[0-9]{1,30}',data['runId'])
    assert isinstance(data['limitations'],list) and len(data['limitations'])<=8 and all(isinstance(v,str) and len(v)<=400 for v in data['limitations'])
    feeds=data['feeds'];manifest={f['id'] for f in feeds};assert len(feeds)==len(manifest) and manifest in PUBLISHER_GENERATIONS
    for f in feeds:
        assert set(f)-{'retryAt','failureCount'}=={'id','state','checkedAt','total','retrieved','reason'}
        if 'failureCount' in f:assert type(f['failureCount']) is int and 0<=f['failureCount']<=100
        if f.get('retryAt') is not None:
            retry=datetime.datetime.fromisoformat(f['retryAt'].replace('Z','+00:00'));assert retry.tzinfo and generated<=retry<=generated+datetime.timedelta(days=7)
        assert f['state'] in ('available','limited','unavailable') and date(f['checkedAt'])<=generated
        assert isinstance(f['retrieved'],int) and 0<=f['retrieved']<=2000
        assert f['total'] is None or isinstance(f['total'],int) and f['total']>=0
        assert f['reason'] is None or isinstance(f['reason'],str) and len(f['reason'])<=100
    assert isinstance(data['items'],list) and len(data['items'])<=10000
    ids=set()
    for item in data['items']:
        assert set(item)-{'asMadeApplication'}=={'id','revision','path','url','title','summary','documentType','kind','publisherIds','updatedAt','firstSeenAt','observedAt','discovery'}
        assert re.fullmatch('[a-f0-9]{32}',item['id']) and item['id'] not in ids;ids.add(item['id'])
        assert re.fullmatch('[a-f0-9]{32}',item['revision'])
        path=item['path'];assert isinstance(path,str) and len(path)<=450 and re.fullmatch('/[a-z0-9][a-z0-9/-]*',path) and '//' not in path and not path.endswith('/') and not path.startswith('/api/')
        if 'us-fda' in item['publisherIds']:
            number=re.fullmatch('/us-fda/drug-recalls/(d-[0-9]{1,6}-[0-9]{4})',path)
            event=re.fullmatch('/us-fda/drug-events/([1-9][0-9]{0,11})',path)
            assert item['publisherIds']==['us-fda'] and (number or event)
            expected='recall_number:%22'+number[1].upper()+'%22' if number else 'event_id:'+event[1]
            assert item['url']=='https://api.fda.gov/drug/enforcement.json?search='+expected
        elif 'eu-ema' in item['publisherIds']:
            match=re.fullmatch(r'/eu-ema/shortages/([a-z0-9]+(?:-[a-z0-9]+)*)',path)
            assert item['publisherIds']==['eu-ema'] and match
            assert item['url']=='https://www.ema.europa.eu/en/medicines/human/shortages/'+match[1]
            assert item['kind']=='Medicine shortage' and item['documentType']=='medicine_shortage_notice'
        elif INSTRUMENTS.intersection(item['publisherIds']):
            parts=re.fullmatch(r'/legislation/(uksi|ssi|wsi|nisr)/(\d{4})/([1-9]\d{0,5})(?:/corrections/(en|we|cy|mi)/(\d{3}))?',path)
            assert parts and item['publisherIds']==[parts[1]]
            code,year,number,language,seq=parts.groups()
            base=f'https://www.legislation.gov.uk/{code}/{year}/{number}'
            expected=f'{base}/pdfs/{code}cs_{year}{number.zfill(4)}_{language}_{seq}.pdf' if seq else base+'/made'
            assert item['url']==expected
        else:assert not path.startswith(('/us-fda/','/eu-ema/','/legislation/')) and item['url']=='https://www.gov.uk'+path
        if 'asMadeApplication' in item:
            clause=item['asMadeApplication']
            assert item['publisherIds']==['uksi'] and re.fullmatch(r'/legislation/uksi/\d{4}/[1-9]\d{0,5}',path) and item['documentType']=='statutory_instrument'
            assert isinstance(clause,dict) and set(clause)=={'wording','provision'} and clause['provision'] in ('article','rule','regulation')
            assert isinstance(clause['wording'],str) and len(clause['wording'])<=240
            extent=r'(?:England and Wales|Scotland|Northern Ireland|England, Wales and Scotland|the United Kingdom)'
            assert re.fullmatch(r'(?:These (?:Regulations|Rules) (?:extend to '+extent+r' and )?apply|This Order (?:extends to '+extent+r' and )?applies) (?:in relation to |in |to )(?:England|Wales|Scotland|Northern Ireland) only\.',clause['wording'])
        for key,limit in [('title',240),('summary',360),('documentType',100)]:assert isinstance(item[key],str) and len(item[key])<=limit
        assert item['title'] and item['kind'] in ('Safety alert','Medicine shortage','Consultation','Regulation or decision','Guidance','Policy','News','Other publication')
        assert isinstance(item['publisherIds'],list) and 1<=len(item['publisherIds'])<=len(manifest) and set(item['publisherIds'])<=manifest
        assert date(item['firstSeenAt'])<=date(item['observedAt'])<=generated;date(item['updatedAt'])
        assert item['discovery'] in ('BASELINE','FIRST_SEEN','METADATA_UPDATED','UNCHANGED')
    if 'pipeline' in data:
        p=data['pipeline'];assert set(p)=={'cadenceMinutes','durationMs','requests','retries','retentionLimited','history'}
        assert p['cadenceMinutes']==60 and isinstance(p['retentionLimited'],bool)
        for key,limit in [('durationMs',720000),('requests',720),('retries',720)]:assert type(p[key]) is int and 0<=p[key]<=limit
        assert isinstance(p['history'],list) and len(p['history'])<=48
        seen=set()
        for h in p['history']:
            assert set(h)=={'generatedAt','runId','publications','available','limited','unavailable'}
            assert date(h['generatedAt'])<=generated and h['generatedAt'] not in seen;seen.add(h['generatedAt'])
            assert h['runId'] is None or re.fullmatch('[0-9]{1,30}',h['runId'])
            assert type(h['publications']) is int and 0<=h['publications']<=10000
            for k in ['available','limited','unavailable']:assert type(h[k]) is int and 0<=h[k]<=len(ALL_PUBLISHERS)
            assert h['available']+h['limited']+h['unavailable'] in tuple(map(len,PUBLISHER_GENERATIONS))
    return data

def main():
    path=pathlib.Path('artifacts/horizon.json');assert path.stat().st_size<=4_000_000
    data=validate(json.loads(path.read_text()),os.environ.get('REGPILOT_VERIFIED_CODE_SHA'))
    if '--validate-only' in sys.argv:print('Public horizon payload validated');return
    assert os.environ.get('GITHUB_REPOSITORY')==REPOSITORY
    token=os.environ.get('GITHUB_TOKEN');assert token
    endpoint='https://api.github.com/repos/'+REPOSITORY+'/contents/horizon.json'
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):return None
    opener=urllib.request.build_opener(NoRedirect)
    def request(url,method='GET',body=None,raw=False):
        r=urllib.request.Request(url,data=json.dumps(body).encode() if body is not None else None,method=method,headers={'Authorization':'Bearer '+token,'Accept':'application/vnd.github.raw+json' if raw else 'application/vnd.github+json','X-GitHub-Api-Version':'2026-03-10','Content-Type':'application/json'})
        with opener.open(r,timeout=20) as response:
            result=response.read(20_000_001);assert len(result)<=20_000_000
            return json.loads(result)
    sha=None
    try:
        sha=request(endpoint+'?ref='+BRANCH)['sha']
        previous=request(endpoint+'?ref='+BRANCH,raw=True)
        assert isinstance(previous.get('generatedAt'),str)
        if len(previous['feeds'])>len(data['feeds']):
            raise RuntimeError('Refusing to publish a narrower feed over an expanded generation')
        if previous['generatedAt']>=data['generatedAt']:
            print('Skipped older or duplicate public horizon publication');return
    except urllib.error.HTTPError as e:
        if e.code!=404:raise RuntimeError('Could not read the public data branch') from None
    payload={'message':'Refresh public regulatory horizon metadata','branch':BRANCH,'content':base64.b64encode((json.dumps(data,separators=(',',':'),ensure_ascii=False)+'\n').encode()).decode()}
    if sha:payload['sha']=sha
    try:result=request(endpoint,'PUT',payload)
    except urllib.error.HTTPError as e:raise RuntimeError('Public data update rejected: '+str(e.code)) from None
    print('Published validated public horizon data; commit '+result['commit']['sha'])
if __name__=='__main__':main()
