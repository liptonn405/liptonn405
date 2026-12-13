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


def change_mode(mode):
    # Use the native select's keyboard interaction, including its real change event.
    button("lab-mode")
    key("Home" if mode == "physics" else "End")
    key("Enter")
    assert js("return document.querySelector('#lab-mode').value") == mode


def key(name):
    for event_type in ("keyDown", "keyUp"):
        cdp("Input.dispatchKeyEvent", type=event_type, key=name)


def bounds(selector):
    point = js("""
        const r = document.querySelector(arguments[0]).getBoundingClientRect();
        return r.width && r.height ? [r.x+r.width/2,r.y+r.height/2] : null;
    """, selector)
    assert point, selector
    return point


def drag(start, end):
    move(*start)
    move(*start, "mousePressed", 1)
    for step in range(1,13):
        move(*[a+(b-a)*step/12 for a,b in zip(start,end)], buttons=1)
    move(*end, "mouseReleased")


def expose_workspace():
    assert asyncjs("""
        const done=arguments[arguments.length-1];
        import('/static/js/magic/workspace.mjs').then(({Workspace})=>{
            const render=Workspace.prototype.render;
            Workspace.prototype.render=function(...args) {
                window.ws=this;
                return render.apply(this,args);
            };
            done(true);
        }).catch(e=>done(e.message));
    """) is True


def check_laptop():
    expose_workspace()
    button("help")
    assert js("return Array.from(document.querySelectorAll('[data-mode-only=physics]')).every(el=>!el.getBoundingClientRect().width)")
    button("dismiss-help")
    button("tools")
    menu_is_open = "return !document.querySelector('#tool-menu').hidden"
    assert js(menu_is_open)
    time.sleep(1.2)
    move(*bounds('[data-tool="more"]'))
    key("Tab")
    time.sleep(.2)
    assert js(menu_is_open)
    key("Escape")
    assert not js(menu_is_open)
    assert js("return document.activeElement.id") == "tools"
    button("tools")
    move(*bounds('[data-tool="more"]'))
    time.sleep(1.1)
    click(*bounds('[data-tool="more"]'))
    time.sleep(.35)
    assert js(menu_is_open)
    click(*bounds('[data-tool="explode"]'))
    assert not js(menu_is_open)
    move(*bounds("#spread"))
    time.sleep(1.1)
    assert js("return !document.querySelector('#tool-hud').hidden && !document.querySelector('[data-panel=explode]').hidden")
    click(*bounds("#spread"))
    assert js("return !document.querySelector('#tool-hud').hidden")
    button("tool-back")
    assert js("return document.querySelector('#tool-hud').hidden")
    button("tools")
    click(90,350)
    assert not js(menu_is_open)
    button("lab-reset")

    def at(part_id):
        point = js("""
            const id=arguments[0], s=ws.scene, v=ws.inspection;
            const part=ws.bench.parts.find(p=>p.id===id);
            const {x,y}=s.screenPoint(part.body.getWorldPosition(s.focus.clone()));
            for(const d of [0,.025,.045,.076,.11,.15,.20,.25]) {
                for(const [dx,dy] of [[0,0],[0,1],[1,0],[0,-1],[-1,0],[1,1],[-1,1],[1,-1],[-1,-1]]) {
                    const p={x:x+dx*d,y:y+dy*d};
                    if(p.x>.05 && p.x<.95 && p.y>.10 && p.y<.83 && v.hit(p)?.id===id)
                        return [p.x*innerWidth,p.y*innerHeight];
                }
            }
            return null;
        """, part_id)
        assert point, part_id
        return point

    def pull(part_id, dx, dy):
        x,y = at(part_id)
        drag([x,y], [x+dx,y+dy])
        time.sleep(1)

    def mode(name):
        button("tools")
        click(*bounds(f'[data-tool="lab-{name}"]'))
        time.sleep(1)

    def returned(part_id):
        assert js("return ![...ws.inspection.service.removed.keys()].some(p=>p.id===arguments[0])", part_id)

    def seat(part_id):
        target = js("""
            const part=ws.bench.parts.find(p=>p.id===arguments[0]), s=ws.scene;
            const q=s.screenPoint(part.node.parent.localToWorld(part.home.clone()));
            return [q.x*innerWidth,q.y*innerHeight];
        """, part_id)
        drag(at(part_id), target)
        time.sleep(1)
        returned(part_id)

    time.sleep(1)
    drag([550,325], [650,337])
    time.sleep(1)
    assert js("return ws.inspection.service.side")== "bottom"
    pull("cover",160,8)
    assert js("return ws.inspection.service.side")== "inside"
    pull("cooler",-130,-100)
    mode("study")
    click(*at("cooler"))
    assert js("return ws.inspection.service.links.visible")
    pull("pcb",0,-66)
    assert js("return ws.inspection.level.id") == "pcb"
    pull("cpu",27,-60)
    assert js("return ws.inspection.level.id") == "cpu"
    pull("die",25,-60)
    assert js("return ws.inspection.level.id") == "die"
    click(*at("metal"))
    assert js("return ws.inspection.selection.id") == "metal"
    snap("laptop-mouse-die")
    for _ in range(3):
        button("step-back")
        time.sleep(.6)
    for fault, part in (("heat","cooler"),("power","plug")):
        mode(fault)
        button("verify-fault")
        assert not js("return ws.inspection.service.fault.checked")
        seat(part)
        button("verify-fault")
        assert js("return ws.inspection.service.fault.checked")
    mode("seat")
    seat("cover")
    assert js("return ws.inspection.level")==None
    snap("laptop-mouse-assembled")
    print("PASS menu/advanced panel, ordinary clicks, CPU, both faults, assembly", flush=True)


def check_mediapipe():
    change_mode("physics")
    assert asyncjs("""
        const done=arguments[arguments.length-1];
        import('/static/js/magic/tracking.mjs').then(({CameraTracking})=>{
            const original=CameraTracking.prototype.publish;
            window.videoFrames=[];
            window.videoAttempts=0;
            CameraTracking.prototype.publish=function(result,frame,inference){
                window.tracker=this;
                videoAttempts++;
                const accepted=original.call(this,result,frame,inference);
                if(accepted) videoFrames.push({age:performance.now()-frame.capturedAt,inference,
                    count:result.landmarks.length,at:performance.now()});
                return accepted;
            };
            done(true);
        }).catch(e=>done(e.message));
    """) is True
    button("lab-start")
    for _ in range(95):
        if js("return window.videoFrames.length >= 32"):break
        time.sleep(.15)
    metrics = js("""
        const rows=videoFrames.slice(3,32);
        const q=(a,p)=>a.sort((x,y)=>x-y)[Math.floor((a.length-1)*p)];
        return {delegate:window.tracker?.workerDelegate,count:rows.length,p50Inference:q(rows.map(r=>r.inference),.5),
            p95Age:q(rows.map(r=>r.age),.95),p50Interval:q(rows.slice(1).map((r,i)=>r.at-rows[i].at),.5),
            blank:rows.every(r=>r.count===0),preview:document.querySelector('#lab-preview-toggle').checked};
    """)
    print("Chromium virtual video, real worker:", metrics, flush=True)
    assert metrics["count"] >= 25 and metrics["blank"] and metrics["delegate"]
    js("videoFrames.length=0;videoAttempts=0")
    for i in range(22):
        cdp("Input.dispatchMouseEvent", type="mouseWheel", x=660, y=390, deltaX=0,
            deltaY=90 if i % 2 else -90)
        time.sleep(.042)
    load = js("""
        return {accepted:videoFrames.length,attempts:videoAttempts,maxAge:Math.max(0,...videoFrames.map(r=>r.age)),
            draws:ws.scene.renderer.info.render.calls};
    """)
    print("Real worker while zooming and rendering:",load,flush=True)
    assert load["maxAge"] < 200
    for _ in range(40):
        if js("return videoFrames.length >= 5"):break
        time.sleep(.09)
    assert js("return videoFrames.length >= 5")
    assert js("""
        window.activeTrack=tracker.stream.getVideoTracks()[0];
        return activeTrack.readyState==='live';
    """)
    change_mode("engineering")
    assert js("""
        return activeTrack.readyState==='ended' && !tracker.enabled && !tracker.worker &&
            !tracker.frameId && !tracker.video.srcObject &&
            !document.querySelector('#gesture-strip').getBoundingClientRect().width;
    """)
    button("tools")
    initial = js("return [ws.inspection.level?.id,ws.inspection.selection?.id,ws.inspection.service.side]")
    js("""
        const time=performance.now();
        tracker.onFrame({landmarks:[Array.from({length:21},()=>({x:.5,y:.5,z:0}))]},time);
        ws.input([{id:1,edge:'pinch',reliable:true,closed:true,point:{x:.5,y:.55}}],time,true);
        ws.input([],time+2000,true);
    """)
    time.sleep(1.1)
    assert js("return !document.querySelector('#tool-menu').hidden")
    assert initial == js("return [ws.inspection.level?.id,ws.inspection.selection?.id,ws.inspection.service.side]")
    key("Escape")
    change_mode("physics")
    assert js("return !tracker.enabled && !tracker.video.srcObject && !document.querySelector('#lab-start').hidden")
    print("PASS active camera teardown, late input isolation, sandbox returns idle", flush=True)


def check_sandbox_gestures():
    assert asyncjs("""
        const done=arguments[arguments.length-1];
        Promise.all(['tracking','scene'].map(m=>import('/static/js/magic/'+m+'.mjs'))).then(([t,s])=>{
            t.CameraTracking.prototype.prepare=async function(){window.fakeTracker=this};
            const paint=s.LabScene.prototype.paintMarkers;
            s.LabScene.prototype.paintMarkers=function(markers){
                window.drawn=markers.map(m=>({x:m.point.x,y:m.point.y,id:m.id,paused:m.paused}));
                return paint.call(this,markers);
            };
            window.send=(x,y,ratio=.67,age=0)=>{
                const tracker=fakeTracker;
                const aspect=tracker.video.videoWidth/tracker.video.videoHeight;
                const pts=Array.from({length:21},()=>({x:1-x,y,z:0}));
                pts[0].y+=.12; pts[9].y-=.08; pts[5].x-=.1/aspect; pts[17].x+=.1/aspect;
                pts[4].x-=ratio*.1/aspect; pts[8].x+=ratio*.1/aspect;
                const time=performance.now()-age;
                return tracker.publish({landmarks:x===null?[]:[pts],handedness:[[{categoryName:'Left',score:.99}]]},
                    {timestamp:time,capturedAt:time},0);
            };
            done(true);
        }).catch(e=>done(e.message));
    """) is True
    button("lab-start")
    for _ in range(45):
        if js("return window.fakeTracker?.video.videoWidth>0"): break
        time.sleep(.1)

    def stream(samples):
        return asyncjs("""const [seq,done]=arguments;
            function run(){
                if (!seq.length) return done(true);
                send(...seq.shift());setTimeout(run,39);
            }
            run();
        """,samples)

    point = js("""
        const s=ws.scene;
        for(const mesh of s.meshes) {
            const p=s.screenPoint(mesh.position.clone());
            if(p.x>.1 && p.x<.8 && p.y>.18 && p.y<.84 && s.hit(p)) return [p.x,p.y];
        }
        return null;
    """)
    assert point
    stream([point+[.72]]*9)
    x,y = point
    marker = js("return drawn[0]")
    assert abs(marker["x"]-x) < .02 and abs(marker["y"]-y) < .02
    assert js("return send(.95,.15,.12,240)") is False
    stream([point+[.12]]*5)
    assert js("return ws.physical.state") == "grab_one"
    stream([[x+(0.73-x)*i/10,y+(.38-y)*i/10,.12] for i in range(1,11)])
    assert js("return ws.physical.state") == "grab_one"
    error = js("""
        const g=ws.physical.grab, s=ws.scene;
        const mesh=s.meshes[s.items.indexOf(g.item)];
        const p=s.screenPoint(mesh.localToWorld(g.local.clone()));
        return Math.hypot((p.x-drawn[0].x)*innerWidth,(p.y-drawn[0].y)*innerHeight);
    """)
    assert error < .5,error
    print("Rendered cursor to held contact, CSS px:",error,flush=True)
    stream([[None,None,None]]*2)
    assert js("return ws.physical.state") == "tracking_lost"
    stream([[.73,.38,.12]]*5)
    recovered = js("return drawn[0]")
    assert js("return ws.physical.state") == "grab_one" and recovered["id"] == marker["id"]
    stream([[.73,.38,.75]]*5)
    assert js("return !ws.physical.grab")
    button("lab-stop")
    change_mode("engineering")
    assert js("return !document.querySelector('video').srcObject")
    print("PASS mirrored drawn cursor, stale frame, sandbox hold/dropout/release", flush=True)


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
        check_laptop()
        check_mediapipe()
        check_sandbox_gestures()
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
