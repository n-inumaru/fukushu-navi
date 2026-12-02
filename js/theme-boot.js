// 画面が出る前に、設定のテーマ（ライト／ダーク）を当てる（モジュールより先に読むので、一瞬白くなるのを防ぐ）。
// キーは js/settings.js の SETTINGS_KEY と同じ。初期値（設定がないとき）はダーク＝settings.js の DEFAULT_SETTINGS と同じ。
// テーマの切り替え本体は js/app.js の applyTheme
(function () {
  var theme = 'dark';
  try {
    var s = JSON.parse(localStorage.getItem('study-navi:settings') || 'null');
    if (s && (s.theme === 'system' || s.theme === 'light' || s.theme === 'dark')) theme = s.theme;
  } catch (e) {
    /* 読めなければ初期値のダーク */
  }
  if (theme !== 'system') document.documentElement.setAttribute('data-theme', theme);
})();
