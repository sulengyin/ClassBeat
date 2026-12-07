/* 花谷背景性能回归测试（2026-12-07 一体机下拉卡顿）
   node tools/test_flower_perf.js

   背景是 51000 粒子 + MSAA 的全屏 WebGL，旧实现每帧全量重绘，
   关掉「动效」后 renderer.render 仍无条件执行，把一体机主线程占满，
   触摸下拉要等 1-2 秒。本测试同时做静态断言和真实代码块运行时验证：
   1. 抗锯齿已关、帧率上限 24fps、静态模式跳过渲染
   2. 从源码抽出真实 animate 代码，在 mock 里数 render 调用次数：
      - 60fps rAF 下 100 帧的渲染次数被压到约 40 次（24fps 上限）
      - reduced=true 时 100 帧渲染次数为 0
      - 静态模式下按需 renderOnce 仍能画一帧（主题切换不空白）*/
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");

let pass = 0, fail = 0;
function check(ok, title, detail) {
  console.log((ok ? "PASS  " : "FAIL  ") + title + (detail ? "  · " + detail : ""));
  ok ? pass++ : fail++;
}

const src = fs.readFileSync(
  path.join(ROOT, "app/vendor/flower-valley/classbeat-flower-valley.js"), "utf8");

/* ---------- 静态断言 ---------- */
check(src.includes("antialias: false"), "关闭 MSAA 抗锯齿（省掉逐像素开销）");
check(src.includes("var FRAME_MS = 1000 / 24;"), "设置 24fps 帧率上限");
check(/if\(reduced\) return;/.test(src), "静态模式直接跳过渲染，而非只停动画");
check(/setMotion: function\(on\)/.test(src) && src.includes("if(reduced && !was)"),
  "关闭动效时切换到静态帧，不再逐帧 render");
check(src.includes("if(reduced) renderOnce();"),
  "主题/尺寸变化后静态帧补画，避免画布空白");

/* ---------- 运行时：抽出真实 animate 代码块 ---------- */
const start = src.indexOf("var FRAME_MS = 1000 / 24;");
const end = src.indexOf("function dispose()", start);
if (start < 0 || end < 0) {
  console.error("FAIL  无法从花谷源码抽出 animate 代码块");
  process.exit(1);
}
const block = src.slice(start, end);

function makeCtx(reduced) {
  let renders = 0;
  const state = {
    theme: "day", progress: 0.12, last: 0, mouse: { x: 0, y: 0 },
    mouseS: { lerp: function () {} }, points: null, particles: null,
    windTime: { value: 0 }
  };
  const THEMES = { day: { speed: 0.0016 }, night: { speed: 0.0016 } };
  const curve = { getPointAt: function () { return { x: 0, y: 0, z: 0 }; } };
  const camera = {
    position: { copy: function () {} }, lookAt: function () {},
    rotateY: function () {}, rotateX: function () {}, updateMatrixWorld: function () {}
  };
  const renderer = { render: function () { renders++; } };
  const scene = {};
  const global = { requestAnimationFrame: function () { return 1; } };
  const factory = new Function(
    "disposed", "reduced", "state", "THEMES", "curve", "camera", "scene", "renderer", "global",
    block + "\nreturn { animate: animate, renderOnce: renderOnce };"
  );
  const api = factory(false, reduced, state, THEMES, curve, camera, scene, renderer, global);
  return { api: api, renders: function () { return renders; } };
}

/* 用例 1：60fps 的 rAF 下，100 帧的渲染次数被压到约 24fps 的量级 */
let c = makeCtx(false);
for (let i = 0; i < 100; i++) c.api.animate(i * 16.67);
const n = c.renders();
check(n >= 30 && n <= 42, "60fps rAF 下渲染被限制到约 20-24fps（原为每帧全渲染）", n + " 次 / 100 帧");

/* 用例 2：关闭动效后渲染循环零开销 */
c = makeCtx(true);
for (let i = 0; i < 100; i++) c.api.animate(i * 16.67);
check(c.renders() === 0, "关闭动效后 100 帧零渲染", c.renders() + " 次");

/* 用例 3：静态模式下按需仍能画一帧 */
c = makeCtx(true);
c.api.renderOnce();
check(c.renders() === 1, "静态模式下主题切换可补画一帧", c.renders() + " 次");

console.log("\n" + pass + "/" + (pass + fail) + " 通过");
process.exit(fail ? 1 : 0);
