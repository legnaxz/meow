// 첫 화면이 그려지기 전에 테마를 정한다. 고른 적이 없으면 기기의 밝기 설정을 따른다.
(() => {
  const NAMES = ['auto', 'ink', 'paper', 'catppuccin', 'tokyo-night', 'gruvbox', 'catppuccin-latte'];
  const light = matchMedia('(prefers-color-scheme: light)');
  const saved = () => (NAMES.includes(localStorage.getItem('meow-theme')) ? localStorage.getItem('meow-theme') : 'auto');
  const apply = () => { document.documentElement.dataset.theme = saved() === 'auto' ? (light.matches ? 'paper' : 'ink') : saved(); };
  /** 이름을 주면 바꾸고, 고른 이름을 돌려준다. */
  window.meowTheme = (name) => { if (name) { localStorage.setItem('meow-theme', name); apply(); } return saved(); };
  light.addEventListener('change', apply);
  apply();
})();
