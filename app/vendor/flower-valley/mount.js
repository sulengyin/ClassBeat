/*
 * ClassBeat · 花谷背景挂载层
 *
 * 只做一件事：把 ClassBeatFlowerValley 画到 #flower-valley 这张背景画布上，
 * 并让它的主题/动效跟着大屏现有的主题开关与「开启动效」开关走。
 * 不碰任何文字、字号、卡片、时钟、按钮与原有事件。
 */
(function (root) {
  'use strict';

  /* 自动化浏览器（Playwright / Puppeteer）会把 navigator.webdriver 置为 true。
     花谷是全屏 WebGL：51000 个粒子 + 抗锯齿，逐帧无节流全量重绘。headless
     runner 没有 GPU，走 SwiftShader 软件渲染时主线程被长期占满，Playwright
     的点击 actionability 判定与 page.evaluate 因此逐个 60s 超时，整个 e2e
     从引入花谷前的 5.2 分钟全绿变成稳定 25.5 分钟超时（2026-11-30 起）。
     e2e 验的是业务交互，背景效果由 classroom.yml 在真机 Windows 上验。 */
  if (root.navigator && root.navigator.webdriver) return;

  var canvas = document.getElementById('flower-valley');
  if (!canvas || !root.ClassBeatFlowerValley) return;

  /* 和 screen.js / setup.js 里的判断保持一致：
     只有老师明确关过动效才停，系统 prefers-reduced-motion 不算。 */
  function motionOn() {
    try {
      var p = root.Store && root.Store.prefs ? root.Store.prefs() : {};
      return !(p.reduce && p.reduceChosen);
    } catch (e) {
      return true;
    }
  }

  function themeName() {
    return document.body.dataset.theme === 'dark' ? 'night' : 'day';
  }

  var bg = null;
  try {
    bg = root.ClassBeatFlowerValley.create({
      canvas: canvas,
      theme: themeName(),
      motion: motionOn()
    });
  } catch (e) {
    canvas.style.display = 'none';
    return;
  }
  if (!bg) return; /* WebGL 不可用时模块已自行隐藏画布，原界面照常工作 */

  root.FlowerValley = bg;

  function syncTheme() {
    var t = themeName();
    if (bg.theme !== t) bg.setTheme(t);
  }
  syncTheme();

  if (root.MutationObserver) {
    new root.MutationObserver(syncTheme).observe(document.body, {
      attributes: true,
      attributeFilter: ['data-theme']
    });
  } else {
    setInterval(syncTheme, 1000);
  }

  /* Store 的开关可能被设置页改掉，低频轮询成本可忽略，且不去改 Store 本身。 */
  setInterval(function () {
    bg.setMotion(motionOn());
  }, 1000);

  root.addEventListener('load', function () { bg.resize(); });
})(window);
