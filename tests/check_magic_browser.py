# Browser regression. Run from the repository root with:
# .venv/bin/python tests/check_magic_browser.py /tmp/magic-browser
# Uses a local Flask test session, Chromium's fake camera and synthetic landmarks.
# No physical camera or real OAuth credentials are used.
import base64
import logging
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import closing
from pathlib import Path

import pytest
import requests
from werkzeug.serving import make_server

sys.path[:0] = [os.getcwd(), os.path.abspath("tests")]
from test_app import app, provider, sign_in

base = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.mkdtemp(prefix="magic-browser-"))
base.mkdir(parents=True, exist_ok=True)
logging.getLogger("werkzeug").setLevel(logging.ERROR)

# Authentication uses the same isolated test fixture as the Flask test suite.
sandbox = tempfile.TemporaryDirectory(dir=base)
flask = app.__wrapped__(Path(sandbox.name))
with pytest.MonkeyPatch.context() as monkeypatch:
    provider.__wrapped__(monkeypatch)
    client = flask.test_client()
    sign_in(client)
cookie = client.get_cookie("portfolio_session", domain="127.0.0.1")
server = make_server("127.0.0.1", 0, flask, threaded=True)
threading.Thread(target=server.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{server.server_port}"
with closing(socket.socket()) as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
driver = subprocess.Popen(["chromedriver", f"--port={port}"], stdout=subprocess.DEVNULL)
api = f"http://127.0.0.1:{port}"


def call(path, data=None):
    method = "GET" if data is None else "POST"
    response = requests.request(method, f"{api}/{path}", json=data, timeout=25)
    result = response.json()["value"]
    if response.status_code >= 400:
        raise RuntimeError(str(result)[:500])
    return result


def js(script, *args):
    return call("execute/sync", dict(script=script, args=list(args)))


def cdp(command, **params):
    return call("goog/cdp/execute", dict(cmd=command, params=params))


def snap(name):
    time.sleep(1.1)
    (base / f"{name}.png").write_bytes(base64.b64decode(call("screenshot")))
    print("Screenshot", name, flush=True)


def move(x, y, kind="mouseMoved", buttons=0):
    button_name = "left" if buttons or kind == "mouseReleased" else "none"
    cdp("Input.dispatchMouseEvent", type=kind, x=x, y=y, button=button_name,
        buttons=buttons, clickCount=1)


def click(x, y):
    move(x, y)
    move(x, y, "mousePressed", 1)
    move(x, y, "mouseReleased")


def button(element_id):
    point = js("""
        const {x,y,width,height} = document.getElementById(arguments[0]).getBoundingClientRect();
        return width ? [x+width/2,y+height/2] : null;
    """, element_id)
    assert point, element_id
    click(*point)


def touch(kind, *points):
    cdp("Input.dispatchTouchEvent", type=kind, touchPoints=[
        dict(x=x, y=y, id=i + 1) for i, (x, y) in enumerate(points)
    ])


def tap(x, y):
    touch("touchStart", (x, y))
    touch("touchEnd")


def report_browser_errors():
    log = call("se/log", {"type": "browser"})
    errors = [entry["message"] for entry in log if entry["level"] == "SEVERE"
              and "INFO: Created TensorFlow Lite XNNPACK delegate" not in entry["message"]]
    print("Browser errors:", errors)
    return errors


def asyncjs(script, *args):
    return call("execute/async", dict(script=script, args=list(args)))


def check_fallbacks():
    def visible(id):
        return js("return document.getElementById(arguments[0]).getBoundingClientRect().width>0",id)
    def select_value():
        return js("return document.getElementById('part-choice').value")
    def camera_off():
        assert js("return !document.querySelector('video').srcObject")
    def key(k):
        for kind in ('keyDown','keyUp'):
            cdp('Input.dispatchKeyEvent',type=kind,key=k)
    def drag(start,end):
        move(*start,'mousePressed',1)
        for step in range(1,11):
            p=[a+(b-a)*step/10 for a,b in zip(start,end)]
            move(*p,buttons=1)
        move(*end,'mouseReleased')
    camera_off()
    time.sleep(.8)
    drag([550,325],[651,338])
    time.sleep(1.25)
    assert select_value()=='cover'
    drag([550,355],[690,357])
    time.sleep(1.25)
    assert js("return Array.from(document.getElementById('part-choice').options).some(p=>p.value==='plug')")
    button('lab-reset')
    time.sleep(1)
    key('Enter')
    time.sleep(1)
    key('ArrowRight')
    assert select_value()=='pcb'
    key('Enter')
    time.sleep(1)
    assert visible('step-back')
    key('Escape')
    assert select_value()=='pcb'
    key('r')
    assert not visible('step-back')
    cdp('Emulation.setDeviceMetricsOverride',width=390,height=844,deviceScaleFactor=1,mobile=True)
    cdp('Emulation.setTouchEmulationEnabled',enabled=True)
    cdp('Emulation.setEmulatedMedia',features=[{'name':'prefers-reduced-motion','value':'reduce'}])
    time.sleep(.8)
    def touch_button(id):
        tap(*js("const r=document.getElementById(arguments[0]).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]",id))
    touch_button('open-part')
    time.sleep(.6)
    assert visible('step-back')
    touch_button('step-back')
    assert not visible('step-back')
    assert js("return [...document.querySelectorAll('#gesture-strip>span, .lab-toolbar>*')].every(el=>{const r=el.getBoundingClientRect();return !r.width || r.left >=0 && r.right<=innerWidth && r.bottom<=innerHeight})")
    snap('service-mobile')
    camera_off()
    cdp('Emulation.clearDeviceMetricsOverride')
    cdp('Emulation.setTouchEmulationEnabled',enabled=False)
    cdp('Emulation.setEmulatedMedia',features=[])
    time.sleep(.8)
    print('PASS mouse direct cover removal, keyboard fallback, touch and mobile',flush=True)


def check_mediapipe():
    assert asyncjs("""
    const done=arguments[arguments.length-1];
    import('/static/js/magic/tracking.mjs').then(({CameraTracking})=>{
        const original=CameraTracking.prototype.publish;
        CameraTracking.prototype.publish=function(...args){
            window.media=[this.backend,this.workerDelegate,(window.media?.[2]??0)+1,args[0].landmarks.length];
            return original.apply(this,args);
        };
        done(true);
    }).catch(e=>done(e.message));
    """) is True
    button('lab-start')
    for _ in range(85):
        if js('return window.media?.[2]>3'):break
        time.sleep(.15)
    media=js('return window.media')
    print('MediaPipe on Chromium fake video:',media,flush=True)
    assert media and media[2]>=4 and media[3]==0
    button('lab-stop')
    assert js("return !document.querySelector('video').srcObject")


def check_direct_gestures():
    assert js("return !document.querySelector('#lab-reset').disabled && !document.querySelector('video').srcObject")
    print(asyncjs("""
    const done=arguments[arguments.length-1];
    Promise.all(['tracking','workspace','scene'].map(m=>import('/static/js/magic/'+m+'.mjs'))).then(([t,w,s])=>{
        t.CameraTracking.prototype.prepare=async function(){window.tracker=this};
        const original=w.Workspace.prototype.input;
        w.Workspace.prototype.input=function(...args){window.ws=this;return original.apply(this,args)};
        window.motionFrames=[];
        const render=s.LabScene.prototype.render;
        s.LabScene.prototype.render=function(...args){
            const result=render.apply(this,args);
            const grip=window.ws?.inspection.service.grip;
            if(grip?.position && !grip.paused) {
                const info=this.renderer.info.render;
                const anchor=grip.part.node.getWorldPosition(this.focus.clone()).sub(grip.offset);
                const point=this.screenPoint(anchor);
                const error=Math.hypot((point.x-grip.marker.x)*innerWidth,(point.y-grip.marker.y)*innerHeight);
                motionFrames.push([args[5],info.calls,info.triangles,error]);
            }
            return result;
        };
        window.send=(x,y,r=.65)=>{
            const aspect=tracker.video.videoWidth/tracker.video.videoHeight;
            const pts=Array.from({length:21},()=>({x:1-x,y,z:0}));
            pts[0].y+=.12;pts[9].y-=.08;
            pts[5].x-=.1/aspect;pts[17].x+=.1/aspect;
            pts[4].x-=r*.1/aspect;pts[8].x+=r*.1/aspect;
            const time=performance.now();
            tracker.publish({landmarks:x===null?[]:[pts],handedness:[[{categoryName:"Left",score:.98}]]},{timestamp:time,capturedAt:time},0);
            return ws.control.state;
        };
        done('landmark fixture instrumented');
    }).catch(e=>done(e.message));
    """))
    button('lab-start')
    for _ in range(45):
        if js("return !!window.tracker && tracker.video.videoWidth>0"):break
        time.sleep(.12)
    def stream(samples):
        return asyncjs("""const [seq,done]=arguments,out=[];
        function run(){if(!seq.length)return done(out);out.push(send(...seq.shift()));setTimeout(run,40)}
        run();""",samples)
    def controls(id):
        p=js("""const r=document.getElementById(arguments[0]).getBoundingClientRect();
        return r.width?[((r.x+r.width/2)/innerWidth),(r.y+r.height/2)/innerHeight]:null""",id)
        assert p,id
        return p
    def at(id):
        p=js("""const id=arguments[0],s=ws.scene,v=ws.inspection,part=ws.bench.parts.find(p=>p.id===id);
        const {x,y} = s.screenPoint(part.body.getWorldPosition(s.focus.clone()));
        for(const offset of [0,.023,.045,.076,.11,.15,.20]) {
            for(const [dx,dy] of [[0,0],[0,1],[1,0],[0,-1],[-1,0],[1,1],[-1,1],[1,-1],[-1,-1]]) {
                const p={x:x+dx*offset,y:y+dy*offset};
                if(p.x<.055||p.y<.10||p.x>.945||p.y>.84)continue;
                if(v.hit(p)?.id===id) return [p.x,p.y];
            }
        }
        return {x,y,owner:v.hit({x,y})?.id};
        """,id)
        assert isinstance(p,list),(id,p)
        return p
    def report():
        return js("""return {level:ws.inspection.level?.id,selection:ws.inspection.selection?.id,side:ws.inspection.service.side,
        removed:[...ws.inspection.service.removed.keys()].map(p=>p.id),mode:ws.inspection.service.mode,
        grip:ws.inspection.service.grip?.action,checked:ws.inspection.service.fault?.checked,state:ws.control.state}""")
    def squeeze(p, dest=None, loss=False):
        p=list(p)
        stream([p+[.71]]*9)
        stream([p+[.095]]*4)
        if dest:
            assert js("return !!ws.inspection.service.grip"),report()
            path=[[p[0]+(dest[0]-p[0])*i/12,p[1]+(dest[1]-p[1])*i/12,.095] for i in range(1,13)]
            stream(path[:6])
            if loss:
                before=js("return ws.inspection.service.grip.part.node.position.toArray()")
                stream([[None,None,None]]*3)
                assert js('return ws.control.state')=='tracking_lost'
                stream([path[5]]*3)
                after=js("return ws.inspection.service.grip.part.node.position.toArray()")
                assert max(abs(a-b) for a,b in zip(before,after))<.02,(before,after)
            stream(path[6:])
            p=list(dest)
            stream([p+[.095]]*3)
        stream([p+[.72]]*4)
    def wait():
        time.sleep(1.25)
    def pull(id,dx,dy,loss=False):
        x,y=at(id)
        squeeze([x,y],[x+dx,y+dy],loss)
        wait()
        print('pulled',id,report(),flush=True)
    def menu(mode):
        squeeze(controls('tools'))
        point=js("const r=document.querySelector('[data-tool=lab-'+arguments[0]+']').getBoundingClientRect();return r.width?[r.x/innerWidth+r.width/innerWidth/2,r.y/innerHeight+r.height/innerHeight/2]:null",mode)
        assert point,(mode,report())
        squeeze(point)
        wait()
    def seat(id):
        p=at(id)
        dest=js("""const p=ws.bench.parts.find(p=>p.id===arguments[0]),s=ws.scene;const q=s.screenPoint(p.node.parent.localToWorld(p.home.clone()));
        return [q.x,q.y];""",id)
        squeeze(p,dest)
        wait()
        print('seated',id,report(),flush=True)
        assert id not in report()['removed']
    wait()
    squeeze([.50,.46],[.59,.48])
    wait()
    assert report()['side']=='bottom',report()
    snap('service-bottom')
    pull('cover',.15,.01,True)
    assert report()['side']=='inside',report()
    frames=js("return motionFrames")
    intervals=sorted(b[0]-a[0] for a,b in zip(frames,frames[1:]) if 0 < b[0]-a[0] < 190)
    max_error=max(row[3] for row in frames)
    assert len(frames) >= 10 and max_error < .5,(len(frames),max_error)
    print("Cover drag",len(frames),"samples, max contact error",round(max_error,4),"CSS pixels,",
          "median frame interval",round(intervals[len(intervals)//2],1),"ms, peak draw calls",max(row[1] for row in frames),
          "peak triangles",max(row[2] for row in frames),flush=True)
    pull('cooler',-.13,-.17)
    assert 'cooler' in report()['removed']
    pull('pcb',.0,-.11)
    assert report()['level']=='pcb',report()
    pull('cpu',.03,-.07)
    assert report()['level']=='cpu',report()
    snap('service-fcbga')
    pull('die',.025,-.075)
    assert report()['level']=='die',report()
    squeeze(at('metal'))
    assert report()['selection']=='metal'
    snap('service-die')
    for i in range(3):squeeze(controls('step-back'));wait()
    assert report()['level']=='tray',report()
    for mode,id in [('heat','cooler'),('power','plug')]:
        menu(mode)
        assert report()['mode']==mode and id in report()['removed'],report()
        snap('service-'+mode)
        squeeze(controls('verify-fault'))
        assert not report()['checked']
        seat(id)
        squeeze(controls('verify-fault'))
        assert report()['checked'],report()
    menu('seat')
    seat('cover')
    assert report().get('level') is None,report()
    snap('service-assembled')
    print('PASS direct gesture service, two faults, reassembly',flush=True)


try:
    for _ in range(50):
        try: call('status');break
        except requests.ConnectionError: time.sleep(.1)
    caps={'browserName':'chrome','goog:chromeOptions':{'binary':'/usr/bin/chromium','args':['--headless=new','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--window-size=1100,850','--enable-unsafe-swiftshader','--use-angle=swiftshader','--disable-dev-shm-usage','--disable-background-networking','--no-first-run']}}
    api+='/session/'+call('session',{'capabilities':{'alwaysMatch':caps}})['sessionId']
    call('url',{'url':url+'/'})
    call('cookie',{'cookie':{'name':cookie.key,'value':cookie.value,'path':'/','httpOnly':True}})
    call('se/log',{'type':'browser'})
    call('url',{'url':url+'/magic'})
    for _ in range(45):
        if js('return document.querySelector("#lab-reset")?.disabled===false'):break
        time.sleep(.12)
    try:
        check_fallbacks()
        check_mediapipe()
        check_direct_gestures()
        print("Screenshots", base.resolve())
    except Exception:
        report_browser_errors()
        raise
    else:
        assert not report_browser_errors()
finally:
    if '/session/' in api: requests.delete(api,timeout=10)
    driver.terminate()
    driver.wait()
    server.shutdown()
    sandbox.cleanup()
