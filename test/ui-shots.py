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
GB = 1024**3; MB = 1024**2
now0 = int(time.time()*1000)
def node(n, s, kids=None, f=False):
    d = {'n': n, 's': s}
    if f: d['f'] = 1
    else: d.update(d=1, c=kids or [])
    return d
users = node('Users', int(60*GB), [node('ASUS', int(59.8*GB), [
  node('Downloads', int(22.5*GB), [node('Roboco Movie (U-NEXT 1080p).mkv', int(1.9*GB), f=True), node('TransferNow.zip', int(1.9*GB), f=True), node('Chainsaw Man Trailer.mkv', int(1.7*GB), f=True), node('Pompo-san.mkv', int(1.7*GB), f=True), node('Burn the Witch.mkv', int(1.6*GB), f=True), {'n': '…', 's': int(13.7*GB), 'o': 48}]),
  node('.cache', int(11.5*GB), [node('huggingface', int(7.4*GB)), node('whisper', int(3.9*GB)), node('rea-video', 214*MB)]),
  node('AppData', int(9.8*GB)), node('iCloudPhotos', int(6.1*GB)), node('AI-Projects', int(4.2*GB)), node('Documents', int(3.0*GB)), {'n': '…', 's': int(2.7*GB), 'o': 31}])])
ctree = node('C:', int(974*GB), [users, node('Windows', int(38*GB)), node('Program Files', int(31*GB)), node('ProgramData', int(12*GB)), node('Games', int(520*GB)), node('Video Projects', int(260*GB)), {'n': '…', 's': int(53*GB), 'o': 12}])
drives = [dict(root='C:\\', total=1022*GB, free=26*GB, tree=ctree), dict(root='D:\\', total=2000*GB, free=900*GB, tree=node('D:', 1100*GB, [node('Backup', 800*GB), node('Anime', 300*GB)]))]
P = lambda *a: '\\'.join(a)
deep_items = [
  dict(id='dup:1', cat='dup', title='Roboco Movie (U-NEXT 1080p).mkv', note='2 עותקים זהים. נשאר: D:\\Anime\\Roboco.mkv', size=int(1.9*GB), count=1, safe=False, checked=False, targets=['C:\\Users\\ASUS\\Downloads\\Roboco Movie (U-NEXT 1080p).mkv'], shown=['D:\\Anime\\Roboco.mkv'], kind='paths'),
  dict(id='inst:1', cat='inst', title='iTunes64Setup.exe', note='התוכנה כבר מותקנת: iTunes', size=265*MB, count=1, safe=True, checked=True, targets=['x'], shown=['C:\\Users\\ASUS\\Downloads\\iTunes64Setup.exe'], kind='paths'),
  dict(id='adobe:1', cat='adobe', title='מטמון Adobe - Media Cache Files', note='Premiere / After Effects יבנו אותו מחדש כשצריך', size=int(4.3*GB), count=900, safe=True, checked=True, targets=['x'], shown=['C:\\Users\\ASUS\\AppData\\Roaming\\Adobe\\Common\\Media Cache Files'], kind='paths'),
  dict(id='ai:1', cat='ai', title='Whisper large-v3', note='בשימוש ע״י Retitle, Resub · Whisper', users=['Retitle'], size=int(2.9*GB), count=1, safe=False, checked=False, targets=['x'], shown=['C:\\Users\\ASUS\\.cache\\whisper\\large-v3.pt'], kind='paths'),
  dict(id='ai:2', cat='ai', title='Qwen/Qwen2.5-7B', note='לא מצאתי כלי שלך שמשתמש בו · HuggingFace', users=[], size=int(5.1*GB), count=3, safe=False, checked=False, targets=['x'], shown=['C:\\Users\\ASUS\\.cache\\huggingface\\hub\\models--Qwen--Qwen2.5-7B'], kind='paths'),
  dict(id='thumbs', cat='thumbs', title='מטמון תמונות ממוזערות', note='', size=310*MB, count=8, safe=True, checked=True, targets=['x'], shown=['x'], kind='paths'),
  dict(id='admin:wu', cat='winupd', kind='admin', action='wu', title='קבצי עדכון של Windows שכבר הותקנו', note='דורש אישור מנהל · מחיקה סופית', size=int(3.2*GB), count=40, safe=False, checked=False, targets=[], shown=['C:\\Windows\\SoftwareDistribution\\Download']),
]
DEFSTATE = dict(busy=None, status=dict(ok=True, on=True, rt=True, svc=True, tamper=True, sigVersion='1.443.512.0', sigAge=0, sigUpdated='2026-12-17T06:10:00Z', quickEnd='2026-12-16T18:00:00Z', fullEnd='2026-11-30T10:00:00Z', products=['Windows Defender']), threats=[dict(id='1', name='Trojan:Win32/Wacatac.B!ml', sev=5, active=False, fixed=True, at='2026-11-02T12:00:00Z', files=['file:_C:\\Users\\ASUS\\Downloads\\crack.exe'])])
DEEPSTATE = dict(at=now0-600000, items=deep_items, drives=[{k: v for k, v in d.items() if k != 'tree'} for d in drives])
now = int(time.time()*1000)
state = dict(settings=dict(protected=[r'C:\Users\ASUS\AI-Projects'], weekly=True, weeklyDay=0, weeklyHour=10, lowOn=True, lowGB=20, ntfy='reclaim-3fa9c1d2e4b5', login=True, remote=True),
  last=dict(at=now-3600e3, items=items), history=[dict(at=now-86400e3, moved=int(9.4*GB), failed=3, emptied=False, freed=0)], disk=dict(root='C:\\', free=86*GB, total=476*GB),
  scanning=False, cleaning=False, next=now+4*86400e3, version='1.4.0', deep=None, deepRunning=False, remote=dict(on=True, url='http://192.168.1.20:18095/#t=abc', tailscale='http://100.88.1.5:18095/#t=abc', qr='', err=''))
mock = "const ST=" + json.dumps(state) + ";const DRIVES=" + json.dumps(drives) + ";const DEEP=" + json.dumps(DEEPSTATE) + ";const DEF=" + json.dumps(DEFSTATE) + """;
window.rc={state:async()=>ST,scan:async()=>ST.last,clean:async()=>({ok:true,moved:9e9,failed:2}),settings:async p=>({settings:Object.assign(ST.settings,p),next:ST.next,remote:ST.remote}),
pickFolder:async()=>null,reveal:()=>{},testPush:async()=>true,newTopic:async()=>'x',installUpdate:()=>{},onScanDone(){},onScanBusy(){},onScanError(){},onCleanBusy(){},onCleanProgress(){},onDisk(){},onUpdate(){},onDeepBusy(){},onDeepProgress(){},onDeepDone(){},deepStart(){},deepCancel(){},mapGet:async()=>window.GEN(),filesQuery:async q=>({total:window.LIST.length,bytes:window.LIST.reduce((a,f)=>a+f.s,0),rows:window.LIST.filter(f=>!q.text||f.p.toLowerCase().includes(q.text.toLowerCase())).slice(0,40)}),fsOpen(){},fsReveal(){},fsCopy:async()=>true,fsTrash:async()=>({ok:false}),scanFolder:async()=>null,exportCsv:async()=>true,defStatus:async()=>DEF,defRun:async()=>({ok:true,res:'ok'}),defOffline:async()=>({ok:false}),defOpen(){},onDefBusy(){},mapDir:async()=>null,open(){}};
if(location.search==='?deep')ST.deep=DEEP; if(location.search==='?run'){ST.deepRunning=true}"""
out = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    for scheme in ['dark', 'light']:
        pg = b.new_page(viewport={'width': 1400, 'height': 900}, color_scheme=scheme)
        pg.add_init_script(mock); pg.add_init_script(path='/home/claude/reclaim/test/ui-map-sample.js')
        pg.goto('file:///home/claude/reclaim/app/index.html'); pg.wait_for_timeout(700)
        pg.screenshot(path=f'{out}/d-cards-{scheme}.png')
        if scheme == 'dark':
            pg.goto('file:///home/claude/reclaim/app/index.html?run'); pg.wait_for_timeout(600)
            pg.evaluate("deepProg={phase:'duplicates',i:420,of:1300,files:812345,bytes:640*1024**3,ms:184000};render()"); pg.wait_for_timeout(300)
            pg.screenshot(path=f'{out}/d-progress.png')
            pg.goto('file:///home/claude/reclaim/app/index.html?clean'); pg.wait_for_timeout(600)
            pg.evaluate("S.cleaning=true;cleanProg={done:312,of:1644,bytes:3.1*GB,failed:1,at:'C:\\\\Users\\\\Public\\\\Documents\\\\Media Cache Files\\\\Fireworks.mp4 48000_1.cfa',wait:18};S.nobin=[{p:'C:\\\\Users\\\\Public\\\\Documents\\\\Media Cache Files\\\\Fireworks.mp4 48000_1.cfa',size:5.8*GB}];S.log=[{at:Date.now(),why:'nobin',text:'Windows לא הצליח להעביר לסל המחזור, כנראה כי הפריט גדול מדי בשבילו',p:'C:\\\\Users\\\\x.cfa',code:'',msg:'Operation was aborted'}];render()"); pg.wait_for_timeout(300)
            pg.screenshot(path=f'{out}/d-clean.png')
            pg.evaluate("S.cleaning=false;tab='settings';render()"); pg.screenshot(path=f'{out}/d-log.png', full_page=True)
            pg.goto('file:///home/claude/reclaim/app/index.html?deep'); pg.wait_for_timeout(700)
            pg.screenshot(path=f'{out}/d-deep.png', full_page=True)
            pg.click('nav button[data-tab=map]'); pg.wait_for_timeout(700); pg.screenshot(path=f'{out}/d-map.png')
            pg.set_viewport_size({'width': 960, 'height': 650}); pg.wait_for_timeout(500); pg.screenshot(path=f'{out}/d-map-small.png'); pg.set_viewport_size({'width': 1400, 'height': 900}); pg.wait_for_timeout(500)
            pg.mouse.click(700, 560); pg.wait_for_timeout(400); pg.screenshot(path=f'{out}/d-map-sel.png')
            pg.mouse.click(700, 560, button='right'); pg.wait_for_timeout(300); pg.screenshot(path=f'{out}/d-map-menu.png')
            pg.keyboard.press('Escape'); pg.click('text=הקבצים הכי גדולים'); pg.wait_for_timeout(500); pg.screenshot(path=f'{out}/d-files.png')
            pg.click('nav button[data-tab=protect]'); pg.wait_for_timeout(700); pg.screenshot(path=f'{out}/d-protect.png', full_page=True)
            pg.click('nav button[data-tab=clean]'); pg.wait_for_timeout(300)
            pg.click('text=כל מה שנמצא'); pg.wait_for_timeout(300); pg.screenshot(path=f'{out}/d-list.png', full_page=True)
            for t in ['sched', 'phone', 'settings']:
                pg.click(f'nav button[data-tab={t}]'); pg.wait_for_timeout(300); pg.screenshot(path=f'{out}/d-{t}.png')
    ph = b.new_page(viewport={'width': 390, 'height': 844}, device_scale_factor=2, color_scheme='dark')
    ph.route('**/api/state', lambda r: r.fulfill(content_type='application/json', body=json.dumps(dict(ok=True, deep=DEEPSTATE, nobin=[dict(p='C:\\x\\Fireworks.mp4 48000_1.cfa', size=int(5.8*GB))], **dict({k: state[k] for k in ['last', 'disk', 'scanning', 'next']}, cleaning=True)))))
    ph.route('**/api/progress', lambda r: r.fulfill(content_type='application/json', body=json.dumps(dict(ok=True, cleaning=True, prog=dict(done=312, of=1644, bytes=int(3.1*GB), failed=1, at='x', wait=18)))))
    ph.route('http://phone.test/', lambda r: r.fulfill(content_type='text/html', body=open('/home/claude/reclaim/app/phone.html', encoding='utf-8').read()))
    ph.goto('http://phone.test/#t=abc'); ph.wait_for_timeout(800)
    ph.screenshot(path=f'{out}/phone.png', full_page=True)
    b.close()
