# renders the desktop page and the phone page with sample data (no Electron needed) - for checking the look
import json, sys
from playwright.sync_api import sync_playwright
GB = 1024**3; MB = 1024**2
items = [
  dict(id='temp:0', cat='temp', title='קבצים זמניים של Windows', sub=r'C:\Users\ASUS\AppData\Local\Temp', shown=[r'C:\Users\ASUS\AppData\Local\Temp'], size=int(7.7*GB), count=152, safe=True, checked=True, targets=['x'], kind='paths', note=''),
  dict(id='stuck', cat='temp', title='הורדה שנתקעה', sub=r'C:\Users\ASUS\Downloads\eec0d4ec-b7f1.tmp', shown=[r'C:\Users\ASUS\Downloads\eec0d4ec-b7f1.tmp'], size=int(1.5*GB), count=1, safe=True, checked=True, targets=['x'], kind='paths', note=''),
  dict(id='cache:npm', cat='temp', title='מטמון npm', shown=[r'C:\Users\ASUS\AppData\Local\npm-cache'], size=363*MB, count=900, safe=True, checked=True, targets=['x'], kind='paths', note=''),
  dict(id='crash', cat='crash', title='דוחות קריסה', shown=[r'C:\Users\ASUS\AppData\Local\CrashDumps'], size=227*MB, count=12, safe=True, checked=True, targets=['x'], kind='paths', note=''),
  dict(id='left:LM Studio', cat='left', title='LM Studio', sub='התוכנה לא מותקנת', note='נמצאו 2 תיקיות של תוכנה שלא מותקנת', shown=[r'C:\Users\ASUS\.lmstudio', r'C:\Users\ASUS\AppData\Local\lm-studio-updater'], size=int(11.4*GB), count=40, safe=False, checked=False, targets=['x'], kind='paths'),
  dict(id='bin', cat='temp', kind='bin', title='סל המחזור', sub='ריקון סופי - אי אפשר לשחזר', size=int(2.1*GB), count=30, safe=False, checked=False, targets=[], note=''),
]
import time
now = int(time.time()*1000)
state = dict(settings=dict(protected=[r'C:\Users\ASUS\AI-Projects'], weekly=True, weeklyDay=0, weeklyHour=10, lowOn=True, lowGB=20, ntfy='reclaim-3fa9c1d2e4b5', login=True, remote=True),
  last=dict(at=now-3600e3, items=items), history=[dict(at=now-86400e3, moved=int(9.4*GB), failed=3, emptied=False, freed=0)], disk=dict(root='C:\\', free=86*GB, total=476*GB),
  scanning=False, cleaning=False, next=now+4*86400e3, version='1.1.0', remote=dict(on=True, url='http://192.168.1.20:18095/#t=abc', tailscale='http://100.88.1.5:18095/#t=abc', qr='', err=''))
mock = "const ST=" + json.dumps(state) + """;
window.rc={state:async()=>ST,scan:async()=>ST.last,clean:async()=>({ok:true,moved:9e9,failed:2}),settings:async p=>({settings:Object.assign(ST.settings,p),next:ST.next,remote:ST.remote}),
pickFolder:async()=>null,reveal:()=>{},testPush:async()=>true,newTopic:async()=>'x',installUpdate:()=>{},onScanDone(){},onScanBusy(){},onScanError(){},onCleanBusy(){},onCleanProgress(){},onDisk(){},onUpdate(){}};"""
out = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    for scheme in ['dark', 'light']:
        pg = b.new_page(viewport={'width': 1180, 'height': 780}, color_scheme=scheme)
        pg.add_init_script(mock)
        pg.goto('file:///home/claude/reclaim/app/index.html'); pg.wait_for_timeout(700)
        pg.screenshot(path=f'{out}/d-cards-{scheme}.png')
        if scheme == 'dark':
            pg.click('text=פתח רשימה וסמן'); pg.wait_for_timeout(300); pg.screenshot(path=f'{out}/d-list.png', full_page=True)
            for t in ['sched', 'phone', 'settings']:
                pg.click(f'nav button[data-tab={t}]'); pg.wait_for_timeout(300); pg.screenshot(path=f'{out}/d-{t}.png')
    ph = b.new_page(viewport={'width': 390, 'height': 844}, device_scale_factor=2, color_scheme='dark')
    ph.route('**/api/state', lambda r: r.fulfill(content_type='application/json', body=json.dumps(dict(ok=True, **{k: state[k] for k in ['last', 'disk', 'scanning', 'cleaning', 'next']}))))
    ph.route('http://phone.test/', lambda r: r.fulfill(content_type='text/html', body=open('/home/claude/reclaim/app/phone.html', encoding='utf-8').read()))
    ph.goto('http://phone.test/#t=abc'); ph.wait_for_timeout(800)
    ph.screenshot(path=f'{out}/phone.png', full_page=True)
    b.close()
