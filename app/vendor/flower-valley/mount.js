/*
 * ClassBeat · 花谷背景挂载层
 *
 * 只做一件事：把 ClassBeatFlowerValley 画到 #flower-valley 这张背景画布上，
 * 并让它的主题/动效跟着大屏现有的主题开关与「开启动效」开关走。
 * 不碰任何文字、字号、卡片、时钟、按钮与原有事件。
 */
(function (root) {
  'use strict';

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
