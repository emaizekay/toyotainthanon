"""Extract dated vehicle offers from Toyota Thailand's public model index."""
import datetime as dt
import html,json,re,subprocess,sys
from pathlib import Path
BKK=dt.timezone(dt.timedelta(hours=7))
MONTHS='มกราคม กุมภาพันธ์ มีนาคม เมษายน พฤษภาคม มิถุนายน กรกฎาคม สิงหาคม กันยายน ตุลาคม พฤศจิกายน ธันวาคม'.split()
M='('+'|'.join(MONTHS)+')'
DATE=re.compile(r'(\d{1,2})\s*'+M+r'?\s*(\d{4})?\s*(?:[-–—]|ถึง)\s*(\d{1,2})\s*'+M+r'\s*(\d{4})')
def clean(v):
    return ' '.join(html.unescape(re.sub('<[^>]*>',' ',v)).replace('\u200b','').split())
def extract(page,now):
    raw=re.search(r'<script[^>]*id="__NUXT_DATA__"[^>]*>(.*?)</script>',page,re.S)
    data=json.loads(raw[1])
    offers={};models=0
    for row in data:
        if not isinstance(row,dict) or not {'code','grades','title_en','promotions'}<=row.keys():continue
        models+=1
        for i in data[row['promotions']]:
            p={k:data[v] for k,v in data[i].items()}
            link=p.get('link','').lstrip('/')
            title=clean(p.get('title') or '')
            desc=clean(p.get('intro') or '')
            if not title or not re.fullmatch('promotion/[a-zA-Z0-9_-]+',link):continue
            if p.get('promotion_type')=='pro002' or re.search('รถเก่า|เทิร์น|trade[ -]?in|แลกรถ',title+desc+link,re.I):continue
            found=list(DATE.finditer(desc))
            if len(found)!=1:continue
            a,b,c,x,y,z=found[0].groups()
            try:
                end=dt.date(int(z)-(543 if int(z)>2400 else 0),MONTHS.index(y)+1,int(x))
                start=dt.date(int(c)-(543 if int(c)>2400 else 0) if c else end.year-int(MONTHS.index(b or y)>MONTHS.index(y)),MONTHS.index(b or y)+1,int(a))
            except ValueError:continue
            if start>end or end<now.date():continue
            body=re.sub(r'(?:ตั้งแต่วันที่|ตั้งแต่|วันที่|ระหว่างวันที่)?\s*$','',desc[:found[0].start()]).strip()
            extra=desc[found[0].end():].strip()
            if not body:continue
            rec=offers.setdefault(link,dict(title=title,summary=(body+' '+extra).strip(),url='https://www.toyota.co.th/'+link,start=start.isoformat(),end=end.isoformat(),models={}))
            rec['models'][data[row['code']]]=data[row['title_en']]
    if models<10:raise ValueError('Invalid model list')
    return dict(checked=now.isoformat(timespec='seconds'),offers=list(offers.values()))
if __name__=='__main__':
    slugs=['camry','yarisativ','corollacross']
    empty_checks=0
    for slug in slugs:
        try:
            page=subprocess.check_output(['curl','-fsSL','--max-time','35','--retry','1','https://www.toyota.co.th/model/'+slug]).decode()
            result=extract(page,dt.datetime.now(BKK))
            print(f"{slug}: {len(result['offers'])} eligible dated offers")
            if result['offers']:break
            empty_checks+=1
        except Exception as e:print(f'{slug}: {type(e).__name__}: {e}',file=sys.stderr)
    else:
        # An empty feed is valid only after all official model pages parsed
        # successfully. A fetch or model-list failure must not erase it.
        if empty_checks!=len(slugs):
            sys.exit('Unable to verify dated offers from all official model pages. Keeping existing feed.')
        print('All official model pages verified: no eligible dated offers; refreshing empty feed.')
    Path('data/toyota-offers.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
    print(result['checked'],len(result['offers']))
