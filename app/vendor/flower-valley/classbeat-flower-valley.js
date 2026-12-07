
/*
 * ClassBeat · Flower Valley 背景模块
 *
 * 依赖：Three.js r128（本地 three.min.js，MIT）
 * 用法：
 *   canvas#valley + 本地 three.min.js + 本文件
 *   <script>
 *     var bg = ClassBeatFlowerValley.create({ canvas: document.getElementById('valley') });
 *     // bg.setTheme('night'); bg.toggleTheme(); bg.resize(); bg.dispose();
 *   </script>
 *
 * 说明：本模块只负责背景层；文字、卡片、时钟由宿主页面自行绘制。
 */
(function(global){
  'use strict';

  function create(options){
    options = options || {};
    var canvas = options.canvas || document.getElementById('valley');
    if(!canvas){ throw new Error('ClassBeatFlowerValley: 需要提供 canvas 元素'); }
    if(!global.THREE){ canvas.style.display='none'; return null; }

    function viewW(){ return options.width || canvas.clientWidth || global.innerWidth || 1280; }
    function viewH(){ return options.height || canvas.clientHeight || global.innerHeight || 720; }
    function nowMs(){ return global.performance && global.performance.now ? global.performance.now() : Date.now(); }
    var rafId = 0;
    var disposed = false;

    var renderer;
    try{
      /* 抗锯齿关掉：画布本身只有 .6 不透明度还叠了径向遮罩，边缘锯齿被柔化，
         肉眼看不出差别，但省掉了 MSAA 的逐像素开销（2026-12-07 一体机卡顿排查）。 */
      renderer = new THREE.WebGLRenderer({
        canvas: canvas, antialias: false, alpha: false,
        powerPreference: 'high-performance'
      });
    }catch(e){ canvas.style.display='none'; return null; }

    renderer.setPixelRatio(Math.min(1.25, global.devicePixelRatio || 1));
    renderer.setSize(viewW(), viewH(), false);
    renderer.setClearColor(0xF8EFDF, 1);

  var scene  = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(55, viewW()/viewH(), 0.1, 140);

  /* 教室一体机常把系统动画关掉，不能直接听 prefers-reduced-motion。
     宿主（ClassBeat）显式传 motion 时以老师自己的开关为准；
     独立示例没传时才退回系统设置。 */
  var reduced = options.motion === undefined
    ? !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches)
    : !options.motion;

  var THEMES = {
    day: {
      sky:'#F8EFDF', ground:'#CFC3A4', fogNear:11, fogFar:38,
      leaf:['#6F8F66','#5F7F5A','#8AA27C'],
      petals:['#E4849C','#F0A96B','#A695D2','#E6C460','#D98FB4'],
      ambient:0.85, direct:0.62, speed:0.0016, wind:0.13, particle:'#C586A6'
    },
    night: {
      sky:'#000000', ground:'#07110D', fogNear:8, fogFar:40,
      leaf:['#18322C','#122720','#204036'],
      petals:['#E895AB','#DDA36D','#AE9AD8','#D9C171','#DDA0BE'],
      ambient:0.58, direct:0.32, speed:0.0016, wind:0.20, particle:'#F1CDEB'
    }
  };

  var state = {
    theme:'day', progress:0.12, last:nowMs(),
    mouse:new THREE.Vector2(), mouseS:new THREE.Vector2(),
    points:null, inst:null, particles:null, windTime:{value:0}, bloom:{value:0}
  };

  function rnd(a,b){ return a + Math.random()*(b-a); }
  function pick(a){ return a[Math.floor(Math.random()*a.length)]; }

  // 环形花谷：相机沿起伏的闭合曲线飞行，而不是屏幕平移
  function ringRadius(th){
    return 24 + 3*Math.sin(3*th) + 1.5*Math.sin(5*th + 1.2);
  }
  function ringDistance(x,z){
    var th = Math.atan2(z,x);
    return Math.abs(Math.hypot(x,z) - ringRadius(th));
  }
  function terrainHeight(x,z){
    var d = ringDistance(x,z);
    var wall = Math.max(0, d - 7);
    return Math.pow(wall,1.35)*0.14 + Math.sin(x*0.31)*Math.sin(z*0.27)*0.10;
  }

  var pathPoints = [];
  for(var i=0;i<240;i++){
    var th = i/240*Math.PI*2;
    var R  = ringRadius(th);
    var x  = Math.cos(th)*R, z = Math.sin(th)*R;
    pathPoints.push(new THREE.Vector3(x, terrainHeight(x,z), z));
  }
  var curve = new THREE.CatmullRomCurve3(pathPoints, true, 'centripetal');
  curve.arcLengthDivisions = 2400;

  // 地形
  var terrainGeo = new THREE.PlaneGeometry(140,140,110,110);
  terrainGeo.rotateX(-Math.PI/2);
  var tp = terrainGeo.attributes.position;
  for(var ti=0;ti<tp.count;ti++){
    tp.setY(ti, terrainHeight(tp.getX(ti), tp.getZ(ti)) - 0.05);
  }
  terrainGeo.computeVertexNormals();
  var terrainMat = new THREE.MeshLambertMaterial({ color:THEMES.day.ground });
  var terrain = new THREE.Mesh(terrainGeo, terrainMat);
  scene.add(terrain);

  var ambient = new THREE.AmbientLight(0xffffff, THEMES.day.ambient);
  var sun = new THREE.DirectionalLight(0xffffff, THEMES.day.direct);
  sun.position.set(-9,16,7);
  scene.add(ambient); scene.add(sun);

  var pointVert = [
    'attribute vec3 aColor;',
    'attribute float aSize, aSeed, aKind, aStage;',
    'uniform float uTime, uHeight, uMaxSize, uFogNear, uFogFar, uScale;',
    'varying vec3 vColor;',
    'varying float vSeed, vKind, vFog, vClose, vStage;',
    'void main(){',
    '  vec3 p = position;',
    '  float sway = aKind < 0.5 ? 0.048 : 0.024;',
    '  p.x += sin(uTime*0.85 + aSeed*31.0 + p.z*0.22) * sway;',
    '  p.z += cos(uTime*0.67 + aSeed*27.0 + p.x*0.18) * sway * 0.8;',
    '  vec4 mv = modelViewMatrix * vec4(p,1.0);',
    '  float dist = max(-mv.z, 0.001);',
    '  float close = 1.0 - smoothstep(2.0, 9.0, dist);',
    '  float grow = aKind < 0.5 ? mix(0.42,1.0,close) : mix(0.45,1.0,close);',
    '  gl_Position = projectionMatrix * mv;',
    '  gl_PointSize = min(aSize*grow*uScale*uHeight*projectionMatrix[1][1]/dist, uMaxSize);',
    '  vFog = smoothstep(uFogNear, uFogFar, dist);',
    '  vClose = close; vColor = aColor; vSeed = aSeed; vKind = aKind; vStage = aStage;',
    '}'
  ].join('\n');

  var pointFrag = [
    'precision mediump float;',
    'uniform vec3 uFogColor;',
    'varying vec3 vColor;',
    'varying float vSeed, vKind, vFog, vClose, vStage;',
    'void main(){',
    '  if(vFog > 0.995) discard;',
    '  vec2 uv = gl_PointCoord*2.0 - 1.0;',
    '  float r = length(uv);',
    '  vec3 col;',
    '  if(vKind < 0.5){',
    '    float y = 1.0 - gl_PointCoord.y;',
    '    float x = uv.x;',
    '    float s = clamp(vStage,0.0,2.0);',
    '    float w = (0.05 + 0.42*sin(3.1415926*pow(clamp(y,0.0,1.0),0.88))*(1.0-0.34*y))*(1.0+0.30*s);',
    '    w += smoothstep(0.65,0.95,y)*0.10*smoothstep(0.5,1.5,s);',
    '    if(y < 0.0 || y > 1.0 || abs(x) > w) discard;',
    '    float edge = 1.0 - abs(x)/w;',
    '    float phase = vSeed*6.28318;',
    '    float seam = exp(-pow((x-0.13*sin(y*2.4+phase))*11.0,2.0)) + exp(-pow((x+0.11*sin(y*2.1+phase))*12.0,2.0));',
    '    col = vColor * (0.66 + 0.34*y + 0.13*edge - 0.15*seam);',
    '    col *= 1.0 + 0.18*smoothstep(0.76,1.0,y);',
    '    float bract = 1.0 - smoothstep(0.20,0.31,y);',
    '    col = mix(col, vec3(0.34,0.52,0.31)*(0.85+0.2*edge), bract);',
    '    if(s > 1.5){',
    '      float core = 1.0 - smoothstep(0.06,0.23,length(vec2(x, y-0.76)));',
    '      col = mix(col, vec3(0.82,0.76,0.56), core*0.45);',
    '    }',
    '    col *= 0.86 + 0.22*vClose;',
    '  } else {',
    '    float a = vSeed*6.28318;',
    '    float q = -1.0;',
    '    for(int k=0;k<3;k++){',
    '      float ak = a + float(k)*2.094;',
    '      mat2 m = mat2(cos(ak), sin(ak), -sin(ak), cos(ak));',
    '      vec2 p = m*uv;',
    '      vec2 e = (p - vec2(0.42,0.0))/vec2(0.44,0.20);',
    '      q = max(q, 1.0 - dot(e,e));',
    '    }',
    '    if(q < 0.0) discard;',
    '    col = vColor * (0.50 + 0.60*q);',
    '  }',
    '  col = mix(col, uFogColor, vFog*0.92);',
    '  gl_FragColor = vec4(col,1.0);',
    '}'
  ].join('\n');

  function buildMeadow(cfg){
    var NL = 34000, NF = 17000, N = NL + NF;
    var pos = new Float32Array(N*3), col = new Float32Array(N*3);
    var size = new Float32Array(N), seed = new Float32Array(N), kind = new Float32Array(N), stage = new Float32Array(N);

    function rgb(hex){
      var v = new THREE.Color(hex);
      return [v.r, v.g, v.b];
    }
    for(var i=0;i<N;i++){
      var isLeaf = i < NL;
      var th = Math.random()*Math.PI*2;
      var off = (Math.random()*2-1)*13;
      var R = ringRadius(th) + off;
      var x = Math.cos(th)*R, z = Math.sin(th)*R;
      var y = terrainHeight(x,z) + rnd(0, isLeaf?0.30:0.46);
      pos[i*3]=x; pos[i*3+1]=y; pos[i*3+2]=z;
      var c = isLeaf ? rgb(pick(cfg.leaf)) : rgb(pick(cfg.petals));
      // 轻微随机明暗，避免大片同色
      var k = rnd(0.86,1.10);
      col[i*3]=c[0]*k; col[i*3+1]=c[1]*k; col[i*3+2]=c[2]*k;
      size[i] = isLeaf ? rnd(0.16,0.34) : rnd(0.42,0.88);
      seed[i] = Math.random();
      kind[i] = isLeaf ? 1 : 0;
      var sr = Math.random();
      stage[i] = isLeaf ? 0 : (sr<0.14 ? 0 : (sr<0.40 ? 1 : 2));
    }

    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos,3));
    g.setAttribute('aColor',   new THREE.BufferAttribute(col,3));
    g.setAttribute('aSize',    new THREE.BufferAttribute(size,1));
    g.setAttribute('aSeed',    new THREE.BufferAttribute(seed,1));
    g.setAttribute('aKind',    new THREE.BufferAttribute(kind,1));
    g.setAttribute('aStage',   new THREE.BufferAttribute(stage,1));

    var mat = new THREE.ShaderMaterial({
      vertexShader:pointVert, fragmentShader:pointFrag,
      uniforms:{
        uTime:{value:0},
        uHeight:{value:viewH()},
        uMaxSize:{value:96},
        uFogNear:{value:cfg.fogNear},
        uFogFar:{value:cfg.fogFar},
        uFogColor:{value:new THREE.Color(cfg.sky)},
        uScale:{value:0.11}
      }
    });
    var pts = new THREE.Points(g, mat);
    pts.frustumCulled = false;
    scene.add(pts);
    return pts;
  }

  // 近景实例化 3D 花：参照包覆型花苞照片重建
  // 每片花瓣是一段沿高度收尖、向内卷曲的曲面，多层错位形成螺旋包裹
  function petalSurface(o){
    var su=8, sv=4, pos=[], idx=[];
    for(var iu=0;iu<=su;iu++){
      var u=iu/su;
      var width=Math.max(0.004, o.w*Math.pow(Math.sin(Math.PI*Math.pow(u,0.88)),0.72)*(1-0.28*u));
      var rad=o.r0 + o.r1*Math.sin(Math.PI*Math.pow(u,0.92))*(1-0.35*u) + (o.flare||0)*u*u;
      for(var iv=0;iv<=sv;iv++){
        var v=(iv/sv)*2-1;
        var a=o.ang + v*o.curl;
        var rr=rad*(1-0.10*v*v);
        var y=o.y0 + u*o.len + o.tip*u*u*(1-v*v) - (o.flareY||0)*u*u;
        var bend=o.bend*u*u;
        pos.push(Math.cos(a)*rr + bend, y, Math.sin(a)*rr + bend*0.35);
      }
    }
    for(var i=0;i<su;i++){
      for(var j=0;j<sv;j++){
        var a0=i*(sv+1)+j, b0=a0+sv+1;
        idx.push(a0,b0,a0+1, b0,b0+1,a0+1);
      }
    }
    var g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  // 平展披针叶：从茎向外伸出，叶片在一个平面内展开，叶尖渐收，不环抱花杆
  function leafSurface(o){
    var su=10, sv=5, pos=[], idx=[], tone=[];
    var ca=Math.cos(o.ang), sa=Math.sin(o.ang);
    var r0=o.r0===undefined ? 0.010 : o.r0;
    var rise=o.rise===undefined ? 0 : o.rise;
    var droop=o.droop===undefined ? 0 : o.droop;
    var fold=o.fold===undefined ? 0 : o.fold;
    var twist=o.twist===undefined ? 0 : o.twist;
    for(var iu=0;iu<=su;iu++){
      var u=iu/su;
      // 剑形叶：基部窄、中段最宽、顶端渐收成尖
      var halfW=Math.max(0.0012, o.w*Math.pow(Math.sin(Math.PI*Math.pow(u,0.72)),0.62)*(1-0.16*u));
      var reach=r0+o.len*u;
      var y=o.y0 + rise*u - droop*u*u;
      for(var iv=0;iv<=sv;iv++){
        var v=(iv/sv)*2-1;
        var lateral=v*halfW;
        var x=ca*reach - sa*lateral;
        var z=sa*reach + ca*lateral;
        // 中脊微凸、叶缘略低，沿叶轴轻微扭转
        var ridge = fold*v*v*u*(1-u) + twist*lateral*u;
        pos.push(x, y + ridge, z);
        // 叶基深、叶尖亮，中脉略亮，形成柔和明暗过渡
        tone.push(0.82 + 0.24*u + 0.07*(1-Math.abs(v)));
      }
    }
    for(var i=0;i<su;i++){
      for(var j=0;j<sv;j++){
        var a0=i*(sv+1)+j, b0=a0+sv+1;
        idx.push(a0,b0,a0+1, b0,b0+1,a0+1);
      }
    }
    var g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    g.setAttribute('aLeafShade',new THREE.Float32BufferAttribute(tone,1));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  function mergeParts(parts){
    var pos=[], nor=[], col=[], green=[], shade=[], wind=[];
    parts.forEach(function(part){
      var g = part.geo.index ? part.geo.toNonIndexed() : part.geo;
      var p = g.attributes.position.array;
      var n = g.attributes.normal.array;
      var ls = g.attributes.aLeafShade ? g.attributes.aLeafShade.array : null;
      var baseShade = part.shade===undefined ? 1 : part.shade;
      for(var i=0;i<p.length;i+=3){
        pos.push(p[i],p[i+1],p[i+2]);
        nor.push(n[i],n[i+1],n[i+2]);
        col.push(1,1,1);
        green.push(part.green ? 1 : 0);
        shade.push(baseShade * (ls ? ls[i/3] : 1));
        var w = Math.max(0, Math.min(1, p[i+1]/1.65));
        wind.push(w*w);
      }
    });
    var out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos,3));
    out.setAttribute('normal',   new THREE.Float32BufferAttribute(nor,3));
    out.setAttribute('color',    new THREE.Float32BufferAttribute(col,3));
    out.setAttribute('aGreen',   new THREE.Float32BufferAttribute(green,1));
    out.setAttribute('aShade',   new THREE.Float32BufferAttribute(shade,1));
    out.setAttribute('aWind',    new THREE.Float32BufferAttribute(wind,1));
    out.computeBoundingSphere();
    return out;
  }

  function buildFlowerGeometry(stage){
    var parts=[];

    // 细长微弯的茎与贴茎披针叶：三种开放阶段共用
    var stem=new THREE.CylinderGeometry(0.0075,0.013,1.05,5,4);
    stem.translate(0,0.525,0);
    parts.push({geo:stem, green:true, shade:0.86});
    // 鸢尾式剑形叶：3 片直立、2 片外弯，从基部成扇形长到花附近
    [
      {ang:-0.28, len:0.20, rise:1.02, droop:0.03, w:0.058, fold:-0.014, twist: 0.12, y0:0.03, shade:0.94},
      {ang: 2.90, len:0.24, rise:0.94, droop:0.04, w:0.055, fold:-0.012, twist:-0.10, y0:0.03, shade:1.02},
      {ang: 1.30, len:0.30, rise:0.80, droop:0.07, w:0.060, fold:-0.010, twist: 0.09, y0:0.04, shade:0.98},
      {ang:-1.80, len:0.38, rise:0.62, droop:0.11, w:0.064, fold:-0.016, twist:-0.13, y0:0.04, shade:0.90},
      {ang: 0.70, len:0.48, rise:0.46, droop:0.13, w:0.068, fold:-0.018, twist: 0.16, y0:0.05, shade:0.86}
    ].forEach(function(o){
      parts.push({geo:leafSurface(o), green:true, shade:o.shade});
    });

    if(stage===0){
      // 花苞：花瓣纵向紧包，顶端收尖（参考照片）
      [0,1].forEach(function(k){
        parts.push({geo:petalSurface({
          ang:(k?2.05:0.30), w:0.044, r0:0.030, r1:0.084,
          curl:0.58, y0:0.93, len:0.35, tip:0.032, bend:0.014
        }), green:true, shade:(k?0.78:0.90)});
      });
      for(var i=0;i<3;i++){
        parts.push({geo:petalSurface({
          ang:i*Math.PI*2/3+0.20, w:0.112, r0:0.028, r1:0.086,
          curl:0.62, y0:1.02, len:0.48, tip:0.030, bend:0.034
        }), green:false, shade:0.90});
      }
      for(var j=0;j<3;j++){
        parts.push({geo:petalSurface({
          ang:j*Math.PI*2/3+0.20+Math.PI/3, w:0.080, r0:0.018, r1:0.060,
          curl:0.46, y0:1.06, len:0.45, tip:0.042, bend:0.042
        }), green:false, shade:1.03});
      }
      parts.push({geo:petalSurface({
        ang:0.85, w:0.048, r0:0.012, r1:0.031,
        curl:0.40, y0:1.10, len:0.43, tip:0.055, bend:0.048
      }), green:false, shade:1.12});
    } else if(stage===1){
      // 半开：外瓣已外翻、内瓣仍包覆，花心微露（参考玫瑰中期）
      [0,1].forEach(function(k){
        parts.push({geo:petalSurface({
          ang:(k?2.05:0.30), w:0.040, r0:0.030, r1:0.075,
          curl:0.52, y0:0.93, len:0.30, tip:0.020, bend:0.012
        }), green:true, shade:(k?0.78:0.90)});
      });
      for(var a=0;a<5;a++){
        parts.push({geo:petalSurface({
          ang:a*Math.PI*2/5+0.15, w:0.118, r0:0.030, r1:0.083,
          curl:0.50, y0:1.00, len:0.34, tip:0.018, bend:0.018,
          flare:0.052, flareY:0.030
        }), green:false, shade:0.90});
      }
      for(var b=0;b<4;b++){
        parts.push({geo:petalSurface({
          ang:b*Math.PI*2/4+0.15+Math.PI/4, w:0.078, r0:0.018, r1:0.052,
          curl:0.42, y0:1.04, len:0.32, tip:0.030, bend:0.022,
          flare:0.012, flareY:0.008
        }), green:false, shade:1.05});
      }
      var core1=new THREE.SphereGeometry(0.028,8,5);
      core1.scale(1,0.55,1); core1.translate(0,1.18,0);
      parts.push({geo:core1, green:false, shade:1.28});
    } else {
      // 盛开：三层花瓣向外翻成碗状，花心与雄蕊露出（参考牡丹末期）
      for(var c=0;c<8;c++){
        parts.push({geo:petalSurface({
          ang:c*Math.PI*2/8+0.10, w:0.140, r0:0.026, r1:0.070,
          curl:0.32, y0:0.99, len:0.28, tip:0.010, bend:0.010,
          flare:0.130, flareY:0.090
        }), green:false, shade:0.88});
      }
      for(var d=0;d<7;d++){
        parts.push({geo:petalSurface({
          ang:d*Math.PI*2/7+0.10+Math.PI/7, w:0.115, r0:0.020, r1:0.050,
          curl:0.28, y0:1.02, len:0.25, tip:0.014, bend:0.012,
          flare:0.090, flareY:0.065
        }), green:false, shade:1.00});
      }
      for(var e=0;e<6;e++){
        parts.push({geo:petalSurface({
          ang:e*Math.PI*2/6+0.10, w:0.088, r0:0.015, r1:0.034,
          curl:0.24, y0:1.06, len:0.22, tip:0.018, bend:0.010,
          flare:0.052, flareY:0.040
        }), green:false, shade:1.10});
      }
      var core2=new THREE.SphereGeometry(0.040,8,5);
      core2.scale(1,0.52,1); core2.translate(0,1.11,0);
      parts.push({geo:core2, green:false, shade:1.34});
      for(var s=0;s<5;s++){
        var stamen=new THREE.CylinderGeometry(0.003,0.003,0.075,3);
        var sa=s*Math.PI*2/5+0.3;
        stamen.translate(Math.cos(sa)*0.040,1.17,Math.sin(sa)*0.040);
        stamen.rotateZ(Math.cos(sa)*0.22);
        parts.push({geo:stamen, green:false, shade:1.36});
      }
    }

    return mergeParts(parts);
  }

  var flowerGeos = [buildFlowerGeometry(0), buildFlowerGeometry(1), buildFlowerGeometry(2)];

  function buildInstanced(cfg){
    var counts = [110,200,430];
    var mat = new THREE.MeshLambertMaterial({ color:0xffffff, vertexColors:true, side:THREE.DoubleSide });
    mat.onBeforeCompile = function(sh){
      sh.uniforms.uWindTime = state.windTime;
      sh.uniforms.uBloom = state.bloom;
      sh.vertexShader =
        'attribute float aWind; attribute float aGreen; attribute float aShade;\n' +
        'uniform float uWindTime;\n' +
        'varying float vGreen; varying float vShade;\n' + sh.vertexShader;
      sh.vertexShader = sh.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n' +
        'vGreen = aGreen; vShade = aShade;\n' +
        'vec4 root = instanceMatrix * vec4(0.0,0.0,0.0,1.0);\n' +
        'float bend = sin(uWindTime*1.35 + root.x*0.6 + root.z*0.42) * 0.055 * aWind;\n' +
        'transformed.x += bend;\n' +
        'transformed.z += bend*0.55;'
      );
      sh.fragmentShader = 'uniform float uBloom; varying float vGreen; varying float vShade;\n' + sh.fragmentShader;
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n' +
        'if(vGreen > 0.5){ diffuseColor.rgb = vec3(0.34,0.52,0.31) * vShade; }\n' +
        'float glow = smoothstep(1.18,1.36,vShade) * uBloom;\n' +
        'diffuseColor.rgb += diffuseColor.rgb * glow * 0.55 + vec3(0.22,0.16,0.10) * glow;'
      );
    };
    mat.customProgramCacheKey = function(){ return 'classbeat-bud-v2'; };

    var plants=[];
    for(var t=0;t<3;t++){
      var mesh = new THREE.InstancedMesh(flowerGeos[t], mat, counts[t]);
      var dummy = new THREE.Object3D();
      for(var i=0;i<counts[t];i++){
        var th = Math.random()*Math.PI*2;
        var off = (Math.random()*2-1)*4.8;
        var R = ringRadius(th) + off;
        var x = Math.cos(th)*R, z = Math.sin(th)*R;
        dummy.position.set(x, terrainHeight(x,z), z);
        dummy.rotation.set(0, Math.random()*Math.PI*2, 0);
        var s = rnd(0.85,1.55);
        dummy.scale.set(s,s,s);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, new THREE.Color(pick(cfg.petals)));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if(mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      scene.add(mesh);
      plants.push(mesh);
    }
    return plants;
  }

  // 粒子勾勒的百合花：白天为低对比线稿，夜间加色发光
  function buildParticleFlowers(cfg){
    var F=48, PER=230, N=F*PER;
    var pos=new Float32Array(N*3), cen=new Float32Array(N*3);
    var col=new Float32Array(N*3), size=new Float32Array(N);
    var seed=new Float32Array(N), phase=new Float32Array(N);
    var base=new THREE.Color(cfg.particle);
    var ptr=0;
    for(var f=0;f<F;f++){
      var th=Math.random()*Math.PI*2;
      var side=Math.random()<0.5?-1:1;
      var R=ringRadius(th)+side*rnd(3.2,9.0);
      var cx=Math.cos(th)*R, cz=Math.sin(th)*R;
      var cy=terrainHeight(cx,cz)+rnd(1.6,3.4);
      var petals=6+Math.floor(Math.random()*2);
      var perPetal=Math.floor((PER-20)/petals);
      for(var p=0;p<petals;p++){
        var ang=p*Math.PI*2/petals + f*0.53;
        var len=rnd(0.65,0.95);
        for(var k=0;k<perPetal;k++){
          var u=Math.random();
          var t=Math.random();
          var edge = t<0.34 ? 1 : (t<0.68 ? -1 : rnd(-0.9,0.9));
          var w=0.22*Math.sin(Math.PI*Math.pow(u,0.68))*(1-0.22*u);
          var rr=0.05+0.45*u*u;
          var a=ang + edge*w*2.7;
          var y=cy + len*u - 0.13*u*u;
          pos[ptr*3]=cx+Math.cos(a)*rr + rnd(-0.012,0.012);
          pos[ptr*3+1]=y+rnd(-0.010,0.010);
          pos[ptr*3+2]=cz+Math.sin(a)*rr + rnd(-0.012,0.012);
          cen[ptr*3]=cx; cen[ptr*3+1]=cy; cen[ptr*3+2]=cz;
          var bright=(t<0.68)?1.0:0.66;
          col[ptr*3]=base.r*bright; col[ptr*3+1]=base.g*bright; col[ptr*3+2]=base.b*bright;
          size[ptr]=rnd(0.8,2.0);
          seed[ptr]=Math.random(); phase[ptr]=Math.random()*6.28318;
          ptr++;
        }
      }
      while(ptr < (f+1)*PER){
        var a2=Math.random()*6.28318, r2=Math.random()*0.07;
        pos[ptr*3]=cx+Math.cos(a2)*r2;
        pos[ptr*3+1]=cy+rnd(-0.03,0.05);
        pos[ptr*3+2]=cz+Math.sin(a2)*r2;
        cen[ptr*3]=cx; cen[ptr*3+1]=cy; cen[ptr*3+2]=cz;
        col[ptr*3]=1; col[ptr*3+1]=0.92; col[ptr*3+2]=0.72;
        size[ptr]=rnd(1.4,2.6); seed[ptr]=Math.random(); phase[ptr]=Math.random()*6.28318;
        ptr++;
      }
    }
    var g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.BufferAttribute(pos,3));
    g.setAttribute('aCenter', new THREE.BufferAttribute(cen,3));
    g.setAttribute('aColor',  new THREE.BufferAttribute(col,3));
    g.setAttribute('aSize',   new THREE.BufferAttribute(size,1));
    g.setAttribute('aSeed',   new THREE.BufferAttribute(seed,1));
    g.setAttribute('aPhase',  new THREE.BufferAttribute(phase,1));

    var night = state.theme==='night';
    var mat=new THREE.ShaderMaterial({
      uniforms:{
        uTime:{value:0}, uHeight:{value:viewH()}, uScale:{value:0.11},
        uGlow:{value:night?0.82:0.28},
        uFogNear:{value:cfg.fogNear+4}, uFogFar:{value:cfg.fogFar+8}
      },
      vertexShader:[
        'attribute vec3 aCenter; attribute vec3 aColor;',
        'attribute float aSize, aSeed, aPhase;',
        'uniform float uTime, uHeight, uScale, uGlow, uFogNear, uFogFar;',
        'varying vec3 vColor; varying float vAlpha;',
        'void main(){',
        '  vec3 local = position - aCenter;',
        '  float pulse = 0.95 + 0.05*sin(uTime*1.3 + aPhase);',
        '  local.xz *= pulse;',
        '  vec4 mv = modelViewMatrix * vec4(aCenter + local,1.0);',
        '  float dist = max(-mv.z,0.001);',
        '  float flick = 0.72 + 0.28*sin(uTime*2.0 + aSeed*18.0);',
        '  gl_PointSize = min(aSize*uHeight*uScale*projectionMatrix[1][1]/dist, 11.0);',
        '  vAlpha = uGlow*flick*(1.0-smoothstep(uFogNear,uFogFar,dist));',
        '  vColor = aColor;',
        '  gl_Position = projectionMatrix * mv;',
        '}'
      ].join('\n'),
      fragmentShader:[
        'precision mediump float;',
        'varying vec3 vColor; varying float vAlpha;',
        'void main(){',
        '  vec2 uv = gl_PointCoord*2.0 - 1.0;',
        '  float r = length(uv);',
        '  if(r > 1.0) discard;',
        '  float a = pow(1.0-r, 2.2) * vAlpha;',
        '  gl_FragColor = vec4(vColor, a);',
        '}'
      ].join('\n'),
      transparent:true, depthWrite:false,
      blending: night ? THREE.AdditiveBlending : THREE.NormalBlending
    });
    var pts=new THREE.Points(g,mat);
    pts.frustumCulled=false;
    scene.add(pts);
    return pts;
  }

  function clearMeadow(){
    if(state.points){
      scene.remove(state.points);
      state.points.geometry.dispose();
      state.points.material.dispose();
      state.points = null;
    }
    if(state.inst){
      state.inst.forEach(function(mesh){ scene.remove(mesh); });
      state.inst[0].material.dispose();
      state.inst = null;
    }
    if(state.particles){
      scene.remove(state.particles);
      state.particles.geometry.dispose();
      state.particles.material.dispose();
      state.particles = null;
    }
  }

  function applyTheme(name){
    state.theme = name;
    if(options.onThemeChange) options.onThemeChange(name);

    var cfg = THEMES[name];
    var sky = new THREE.Color(cfg.sky);
    scene.background = sky;
    scene.fog = new THREE.Fog(sky, cfg.fogNear, cfg.fogFar);
    terrainMat.color.set(cfg.ground);
    ambient.intensity = cfg.ambient;
    sun.intensity = cfg.direct;
    renderer.setClearColor(sky, 1);

    state.bloom.value = name==='night' ? 0.36 : 0.0;
    clearMeadow();
    state.points = buildMeadow(cfg);
    state.inst = buildInstanced(cfg);
    state.particles = buildParticleFlowers(cfg);
    if(reduced) renderOnce(); // 静态模式下场景重建了，补画一帧，否则画布会空白
  }

  function onPointerMove(e){
    var rect = canvas.getBoundingClientRect();
    state.mouse.set(
      ((e.clientX-rect.left)/rect.width)*2 - 1,
      -(((e.clientY-rect.top)/rect.height)*2 - 1)
    );
  }
  function onResize(){
    renderer.setSize(viewW(), viewH(), false);
    camera.aspect = viewW()/viewH();
    camera.updateProjectionMatrix();
    if(state.points){ state.points.material.uniforms.uHeight.value = viewH(); }
    if(state.particles){ state.particles.material.uniforms.uHeight.value = viewH(); }
    if(reduced) renderOnce();
    if(options.onResize) options.onResize();
  }
  function onVisibility(){ state.last = nowMs(); }

  global.addEventListener('pointermove', onPointerMove, { passive:true });
  global.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onVisibility);

  /* 教室一体机 GPU/CPU 偏弱，51000 粒子逐帧全量重绘曾把主线程长期占满，
     触摸下拉要等 1-2 秒（2026-12-07 真机反馈）。背景流动 24fps 肉眼无差，
     却能把渲染开销砍掉六成；关掉动效时干脆停渲染，只在主题/尺寸变化时按需画一帧。 */
  var FRAME_MS = 1000 / 24;
  var lastRender = 0;
  function renderOnce(){
    if(!disposed) renderer.render(scene, camera);
  }
  function animate(now){
    if(disposed) return;
    rafId = global.requestAnimationFrame(animate);
    if(reduced) return;                      // 静态模式：完全不渲染，零开销
    if(now - lastRender < FRAME_MS) return;  // 帧率上限，避免占满主线程
    lastRender = now;
    var dt = Math.min(0.05, (now - state.last)/1000);
    state.last = now;
    var cfg = THEMES[state.theme];
    var speed = cfg.speed;

    state.progress = (state.progress + speed*dt) % 1;
    var p = curve.getPointAt(state.progress);
    var look = curve.getPointAt((state.progress + 0.052) % 1);
    p.y += 4.4;
    look.y += 0.28;
    camera.position.copy(p);
    camera.lookAt(look);
    state.mouseS.lerp(state.mouse, 1 - Math.exp(-dt*3));
    camera.rotateY(-state.mouseS.x*0.05);
    camera.rotateX(state.mouseS.y*0.032);
    camera.updateMatrixWorld();

    var sec = now/1000;
    state.windTime.value = sec;
    if(state.points) state.points.material.uniforms.uTime.value = sec;
    if(state.particles) state.particles.material.uniforms.uTime.value = sec;

    renderer.render(scene, camera);
  }

  function dispose(){
    if(disposed) return;
    disposed = true;
    if(rafId) global.cancelAnimationFrame(rafId);
    global.removeEventListener('pointermove', onPointerMove);
    global.removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVisibility);
    clearMeadow();
    terrainGeo.dispose();
    terrainMat.dispose();
    flowerGeos.forEach(function(g){ g.dispose(); });
    renderer.dispose();
  }

  var api = {
    setTheme: applyTheme,
    setMotion: function(on){
      var was = reduced;
      reduced = !on;
      if(reduced && !was){
        renderOnce();          // 刚关动效：留一张静态画面，之后循环里不再渲染
      }else if(!reduced && was){
        state.last = nowMs();  // 刚开动效：重置时间基准，避免第一帧跳一大步
        lastRender = 0;
      }
    },
    toggleTheme: function(){ applyTheme(state.theme==='day' ? 'night' : 'day'); return state.theme; },
    resize: onResize,
    dispose: dispose,
    get theme(){ return state.theme; },
    get motion(){ return !reduced; }
  };

  applyTheme(options.theme === 'night' ? 'night' : 'day');
  rafId = global.requestAnimationFrame(animate);
  return api;
  }

  global.ClassBeatFlowerValley = { create: create };
})(typeof window !== 'undefined' ? window : this);

