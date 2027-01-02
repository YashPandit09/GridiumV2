import { useEffect, useRef, useState } from 'react'
import * as T from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { Reading } from '../../tour.mjs'

type Props = {
    readings: Reading[], selected: number, select: (id:number)=>void,
    held: boolean, flow: number | null, delivery?:string, focus: boolean, reset: number, motion: boolean,
    fallback: ()=>void, interval?:number
}
const lots = [9,0,1,2,3,4,5,6,7,8,10,11,12,13,15].map(i=>({
    x:(i%4-1.5)*4.05, z:(Math.floor(i/4)-1.5)*3.35
}))
const mint = 0x53f7c7, blue = 0x6caaff, amber = 0xffb758

function build(root:HTMLDivElement, update:()=>Props) {
    const scene=new T.Scene()
    const renderer=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'high-performance'})
    renderer.setPixelRatio(Math.min(devicePixelRatio,1.6))
    const canvas=renderer.domElement
    root.prepend(canvas)
    const camera=new T.OrthographicCamera(-10,10,7,-7,.1,120)
    camera.position.set(11,16,22)
    const controls=new OrbitControls(camera,canvas)
    controls.enablePan=false
    controls.minZoom=.65
    controls.maxZoom=2.7
    controls.minPolarAngle=.18
    controls.maxPolarAngle=1.35
    controls.update()
    controls.saveState()
    const sun=new T.DirectionalLight(0xffefd5,2.25)
    sun.position.set(-8,14,7)
    const ambient=new T.HemisphereLight(0xcce3ff,0x6288b0,1.85)
    scene.add(sun,ambient)
    const cube=new T.BoxGeometry()
    const pine=new T.ConeGeometry(.5,1,7)
    const cylinder=new T.CylinderGeometry(.5,.5,1,24)
    const groups=new Map<T.BufferGeometry,{matrices:T.Matrix4[],colors:T.Color[]}>()
    const dummy=new T.Object3D()
    let contextOnly=false
    const shape=(geo:T.BufferGeometry,c:number,x:number,y:number,z:number,w:number,h:number,d:number,rz=0,ry=0)=>{
        let group=groups.get(geo)
        if(!group){group={matrices:[],colors:[]};groups.set(geo,group)}
        dummy.position.set(x,y,z)
        dummy.rotation.set(0,ry,rz)
        dummy.scale.set(w,h,d)
        dummy.updateMatrix()
        group.matrices.push(dummy.matrix.clone())
        group.colors.push(contextOnly?new T.Color(0x394c64):new T.Color(c))
    }
    const box=(...a:Parameters<typeof shape> extends [unknown,...infer R]?R:never)=>shape(cube,...a)
    // A cutaway base, street grid and sidewalks.
    box(0x101d35,0,-.48,0,16.7,.65,13.9)
    box(0x3b9fa6,0,-.27,0,16.77,.06,13.97)
    box(0x334965,0,-.12,0,16.8,.22,14)
    box(0x1b2b43,0,0,0,16.6,.04,13.8)
    for(const sign of [-1,1]){
        for(let i=-8;i<=8;i++) box(0x6892aa,i,.026,sign*3.35,.41,.012,.034)
        for(let i=-6;i<=6;i++) box(0x6892aa,sign*4.05,.026,i,.034,.012,.4)
        for(let i=0;i<24;i++) box(0x294663,-7.9+i*.69,-.55,sign*6.96,.36,.23,.035)
    }
    const green=[0x226c64,0x278577,0x38987a,0x207164]
    function tree(x:number,z:number,size:number,i:number){
        box(0x634436,x,.32,z,.085,.5,.085)
        for(let k=0;k<2;k++)shape(pine,green[(i+k)%4],x,.4+size*(.36+k*.32),z,
            size*(.7-k*.2),size*.9,size*(.7-k*.2))
    }
    function car(x:number,z:number,color:number){
        box(0x132339,x,.12,z,.62,.2,.29)
        box(color,x,.21,z,.63,.16,.31)
        box(0x394b64,x,.32,z,.36,.1,.29)
        box(color,x,.39,z,.24,.05,.29)
        for(const dz of [-.1,.1])box(0xffefbf,x+.32,.22,z+dz,.02,.055,.065)
    }
    car(-5,3.15,0xff9e53);car(2.5,-3.58,0xe7efff);car(6.3,.24,0x13aca8)
    const panels=new T.InstancedMesh(cube,new T.MeshStandardMaterial({roughness:.28,metalness:.26}),15)
    const gauges=new T.InstancedMesh(cube,new T.MeshBasicMaterial(),15)
    scene.add(panels,gauges)
    const positions:T.Vector3[]=[]
    const ring=(radius:number,color:number)=>{
        const obj=new T.Mesh(new T.RingGeometry(radius-.045,radius,64),new T.MeshBasicMaterial({color,side:T.DoubleSide}))
        obj.rotation.x=-Math.PI/2
        scene.add(obj)
        return obj
    }
    const selection=ring(1.42,mint)
    const paths:T.Mesh<T.BufferGeometry,T.MeshBasicMaterial>[]=[]
    lots.forEach(({x,z},i)=>{
        contextOnly=update().interval===undefined && i!==update().selected
        const h=.82+(i%3)*.075
        positions.push(new T.Vector3(x,h+1.02,z))
        box(0x859eaa,x,.065,z,3.42,.095,2.77)
        box(0x468579,x,.135,z,3.25,.065,2.62)
        box(0x2a625e,x+.16,.174,z-.08,2.42,.02,1.88)
        box(0xb1bdc4,x,.19,z+.96,.63,.045,.77)
        box(0xcbd5d8,x,h/2+.18,z,1.78,h,1.55)
        box([0xeaab77,0x70acae,0x91a4c6][i%3],x-.64,.57,z+.79,.47,.78,.04)
        box(0x243751,x-.27,.54,z+.795,.32,.69,.05)
        for(let j=0;j<3;j++){
            box(0x243952,x+.12+j*.26,.67,z+.8,.25,.42,.05)
            box(0xffd89a,x+.12+j*.26,.67,z+.831,.19,.33,.02)
            box(0x34536a,x+.9,.68,z-.49+j*.44,.04,.39,.32)
            box(0xffdba8,x+.923,.68,z-.49+j*.44,.015,.29,.24)
        }
        for(const s of [-1,1]){
            box(0x263c5c,x+s*.48,h+.37,z,1.14,.13,1.85,-s*.415)
            for(let k=0;k<5;k++)box(0xdee5e0,x,h+.219+k*.073,z,1.68-k*.34,.08,1.53)
        }
        // The panel tilts with the roof. Its color follows accepted solar output.
        dummy.position.set(x+.49,h+.458,z)
        dummy.rotation.set(0,0,-.415);dummy.scale.set(.91,.055,1.55);dummy.updateMatrix()
        panels.setMatrixAt(i,dummy.matrix)
        for(let j=-2;j<=2;j++)box(0x96b7e2,x+.5,h+.495,z+j*.385,.93,.018,.022,-.415)
        for(let j=-1;j<=1;j++)box(0x96b7e2,x+.5+j*.411,h+.495-j*.18,z,.02,.024,1.55,-.415)
        box(0x263b4f,x+1.22,.53,z+.55,.32,.74,.33)
        tree(x-1.26,z-.6,1.04+i%4*.1,i)
        tree(x-1.32,z+.41,.71+i%3*.13,i+1)
        tree(x+1.29,z-.67,.75+i%5*.12,i)
        contextOnly=false
        const point=new T.Vector3(x,.19,z+1.25)
        const bend=new T.Vector3(x,.19,z+1.61)
        const corner=new T.Vector3(0,.19,bend.z)
        const line=new T.CurvePath<T.Vector3>()
        line.add(new T.LineCurve3(point,bend));line.add(new T.LineCurve3(bend,corner))
        const path=new T.Mesh(new T.TubeGeometry(line,100,.022,4,false),new T.MeshBasicMaterial())
        scene.add(path);paths.push(path)
    })
    // A pocket park on the remaining lot.
    box(0x377d70,2.025,.08,5.025,3.39,.14,2.7)
    for(let i=0;i<9;i++)tree(.83+(i%3)*1.06,4.2+Math.floor(i/3)*.82,.92+(i*7%5)*.17,i)
    for(let i=0;i<3;i++)shape(cylinder,i===1?0x57e7ce:0x244a61,0,.24+i*.18,0,2.18-i*.24,.18,2.18-i*.24)
    const hub=ring(.91,mint);hub.position.y=.72
    const core=new T.Mesh(new T.OctahedronGeometry(.57),new T.MeshStandardMaterial({color:0x39ebcd,emissive:0x087a78,flatShading:true}))
    core.position.y=1.42
    scene.add(core)
    for(const [geo,{matrices,colors}] of groups){
        const mesh=new T.InstancedMesh(geo,new T.MeshStandardMaterial({roughness:.86}),matrices.length)
        matrices.forEach((m,i)=>{mesh.setMatrixAt(i,m);mesh.setColorAt(i,colors[i])})
        scene.add(mesh)
    }
    const dot=new T.Mesh(new T.SphereGeometry(.13,10,8),new T.MeshBasicMaterial({color:0xffda81}))
    const arc=new T.Line(new T.BufferGeometry(),new T.LineDashedMaterial({color:0xffda81,dashSize:.18,gapSize:.1}))
    scene.add(dot,arc)
    const arrows=paths.map(path=>{
        const arrow=new T.Mesh(new T.ConeGeometry(.105,.32,5),path.material)
        path.add(arrow)
        return arrow
    })
    const labels=Array.from(root.querySelectorAll<HTMLButtonElement>('[data-pin]'))
    let changed=true, frame=0, last=0, reset=-1, target=-1, width=1,height=1
    let previous:Props | undefined
    let started=0
    let curve:T.QuadraticBezierCurve3 | undefined
    const resize=new ResizeObserver(()=>{
        width=root.clientWidth;height=root.clientHeight
        if(!width||!height)return
        const scale=Math.max(21.7/width,13.45/height)
        camera.left=-width*scale/2;camera.right=-camera.left
        camera.top=height*scale/2;camera.bottom=-camera.top
        camera.updateProjectionMatrix()
        renderer.setSize(width,height)
        changed=true
    })
    resize.observe(root)
    controls.addEventListener('change',()=>{changed=true})
    const lost=(e:Event)=>{e.preventDefault();update().fallback()}
    canvas.addEventListener('webglcontextlost',lost)
    const draw=(now:number)=>{
        frame=requestAnimationFrame(draw)
        const props=update()
        const {readings,selected,held,motion,flow,focus}=props
        if(document.hidden || !width || !height)return
        if(previous!==props){
            const lookup=new Map(readings.map(n=>[n.nodeId,n]))
            lots.forEach(({x,z},i)=>{
                const n=lookup.get(i)
                paths[i].visible=!!n && n.generationKW!==n.loadKW
                const direction=Math.sign(x)*(n&&n.generationKW>n.loadKW?-1:1)
                arrows[i].position.set(x-Math.sign(x)*.65,.23,z+1.61)
                arrows[i].rotation.z=-direction*Math.PI/2
                paths[i].material.color.set(n&&n.generationKW>n.loadKW?mint:blue)
                const charge=(n?.socPct??0)/100*.59
                dummy.position.set(x+1.22,.23+charge/2,z+.722)
                dummy.rotation.set(0,0,0);dummy.scale.set(.21,Math.max(charge,.001),.02);dummy.updateMatrix()
                gauges.setMatrixAt(i,dummy.matrix);gauges.setColorAt(i,new T.Color(mint))
                panels.setColorAt(i,new T.Color(n?0x19346c:0x48576a).lerp(new T.Color(0x39bcff),Math.min(1,(n?.generationKW??0)/6)))
            })
            gauges.instanceMatrix.needsUpdate=true
            if(gauges.instanceColor)gauges.instanceColor.needsUpdate=true
            if(panels.instanceColor)panels.instanceColor.needsUpdate=true
            selection.visible=lookup.has(selected)
            selection.position.set(lots[selected].x,.205,lots[selected].z)
            selection.material.color.set(held&&selected===0?amber:mint)
            sun.position.x=-12*Math.cos(Math.PI*(props.interval??12)/24)
            if(flow!==null && previous?.delivery!==props.delivery){
                started=now
                const {x,z}=lots[flow]
                curve=new T.QuadraticBezierCurve3(new T.Vector3(x,1.8,z),new T.Vector3(x/2,4.6,z/2),core.position)
                arc.geometry.dispose()
                arc.geometry=new T.BufferGeometry().setFromPoints(curve.getPoints(50))
                arc.computeLineDistances()
            }
            dot.visible=arc.visible=flow!==null
            if(props.reset!==reset || target!==(focus?selected:-1)){
                reset=props.reset;target=focus?selected:-1
                controls.reset()
                if(focus){
                    const {x,z}=lots[selected]
                    controls.target.set(x*.64,0,z*.64)
                    camera.position.add(controls.target)
                    camera.zoom=1.55
                    camera.updateProjectionMatrix()
                }
                controls.update()
            }
            previous=props;changed=true
        }
        // Keep the live workspace idle between telemetry updates and actual deliveries.
        const animate=motion && (props.interval!==undefined || (flow!==null && now-started<2300))
        if(!changed && (!animate || now-last<20))return
        if(animate)core.rotation.y=now*.0004
        if(curve && flow!==null)dot.position.copy(curve.getPoint(motion?Math.min(1,(now-started)/2200):.5))
        if(changed)labels.forEach((label,i)=>{
            const p=positions[i].clone().project(camera)
            label.style.transform='translate(-50%,-50%) translate('+((p.x+1)*width/2)+'px,'+((1-p.y)*height/2)+'px)'
        })
        renderer.render(scene,camera)
        last=now;changed=false
    }
    frame=requestAnimationFrame(draw)
    return ()=>{
        cancelAnimationFrame(frame)
        resize.disconnect();controls.dispose()
        canvas.removeEventListener('webglcontextlost',lost)
        scene.traverse(obj=>{
            if(obj instanceof T.Mesh || obj instanceof T.Line){obj.geometry.dispose();obj.material.dispose()}
            if(obj instanceof T.InstancedMesh)obj.dispose()
        })
        renderer.dispose();canvas.remove()
    }
}
export default function District(props:Props) {
    const root=useRef<HTMLDivElement>(null)
    const current=useRef(props)
    const [failed,setFailed]=useState(false)
    useEffect(()=>{current.current=props})
    useEffect(()=>{
        if(failed || !root.current)return
        try{return build(root.current,()=>current.current)}
        catch {queueMicrotask(()=>setFailed(true))}
    },[failed])
    useEffect(()=>{if(failed)props.fallback()},[failed,props])
    const active=props.readings.find(n=>n.nodeId===props.selected)
    const net=active?active.generationKW-active.loadKW:0
    return <div className="district" ref={root}>
        {lots.map((_,id)=><button type="button" data-pin={id} key={id}
            aria-label={'Inspect household '+id} aria-pressed={id===props.selected}
            disabled={!props.readings.some(n=>n.nodeId===id)}
            onClick={()=>props.select(id)}>
            {id===0&&props.held?'🔒 ':''}{String(id).padStart(2,'0')}
            {id===props.selected&&active&&<span>{net>0?'↗':net<0?'↙':'='} {Math.abs(net).toFixed(2)} kW</span>}
        </button>)}
    </div>
}
